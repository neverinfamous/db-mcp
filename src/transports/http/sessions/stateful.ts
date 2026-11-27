import type { Request, Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ERROR_CODES,
  createModuleLogger,
} from "../../../utils/logger/index.js";
import type { HttpTransportState } from "../types.js";
import {
  JSONRPC_SERVER_ERROR,
  JSONRPC_INTERNAL_ERROR,
  SESSION_ABSOLUTE_TTL_MS,
} from "../types.js";
import { DbMcpError } from "../../../utils/errors/base.js";
import { ErrorCategory } from "../../../utils/errors/categories.js";
import {
  isValidSessionId,
  extractSessionIdHeader,
  sendJsonRpcError,
  isNewSessionRequest,
  runWithSessionLock,
  reserveNewSessionSlot,
  createSessionTransport,
  connectSessionTransport,
  evictExpiredSession,
  startSessionSweepTimer,
} from "./stateful-helpers.js";

const logger = createModuleLogger("HTTP");

/**
 * H-2: Verify that the requesting client owns the target session.
 * When auth is disabled (owner is undefined), verification is skipped.
 * Returns true if access is allowed, false if denied.
 */
export function verifySessionOwner(
  state: HttpTransportState,
  sessionId: string,
  reqAuthSub: string | undefined,
): boolean {
  const owner = state.sessionOwners.get(sessionId);
  if (owner !== undefined && owner !== reqAuthSub) {
    return false;
  }
  return true;
}

/**
 * Helper to update session activity timestamp
 */
export function touchSession(
  state: HttpTransportState,
  sessionId: string,
): void {
  state.sessionLastActivity.set(sessionId, Date.now());
}

async function handleNewSessionRequest(
  state: HttpTransportState,
  server: McpServer,
  req: Request,
  res: Response,
): Promise<void> {
  const releaseSlot = reserveNewSessionSlot(state, res, req.auth?.sub);
  if (!releaseSlot) {
    return;
  }
  let sessionServer: McpServer | undefined;
  let newTransport: StreamableHTTPServerTransport | undefined;
  try {
    sessionServer = state.config.serverFactory?.();
    const targetServer = sessionServer ?? server;
    newTransport = createSessionTransport(
      state,
      targetServer,
      req.auth?.sub,
      touchSession,
      sessionServer !== undefined,
      releaseSlot,
    );
    if (sessionServer !== undefined) {
      await sessionServer.connect(newTransport);
    } else {
      await connectSessionTransport(server, newTransport);
    }
    await runWithSessionLock(
      state,
      newTransport,
      newTransport.sessionId,
      req,
      res,
      touchSession,
      req.body as unknown,
    );
  } finally {
    releaseSlot();
    if (
      sessionServer !== undefined &&
      (!newTransport?.sessionId || !state.transports.has(newTransport.sessionId))
    ) {
      await sessionServer.close().catch(() => undefined);
    }
  }
}

async function handlePostMcpRequest(
  state: HttpTransportState,
  server: McpServer,
  req: Request,
  res: Response,
  sessionId: string | undefined,
): Promise<void> {
  const existingTransport = sessionId
    ? state.transports.get(sessionId)
    : undefined;

  if (typeof sessionId === "string" && existingTransport !== undefined) {
    if (!verifySessionOwner(state, sessionId, req.auth?.sub)) {
      sendJsonRpcError(
        res,
        403,
        JSONRPC_SERVER_ERROR,
        "Forbidden: session belongs to a different client",
      );
      return;
    }
    const createdAt = state.sessionCreatedAt.get(sessionId) ?? Date.now();
    if (Date.now() - createdAt > SESSION_ABSOLUTE_TTL_MS) {
      evictExpiredSession(state, sessionId, existingTransport);
      sendJsonRpcError(
        res,
        401,
        JSONRPC_SERVER_ERROR,
        "Unauthorized: Session absolute TTL expired",
      );
      return;
    }
    touchSession(state, sessionId);
    await runWithSessionLock(
      state,
      existingTransport,
      sessionId,
      req,
      res,
      touchSession,
      req.body as unknown,
    );
    return;
  }

  if (sessionId === undefined && isNewSessionRequest(req.body)) {
    await handleNewSessionRequest(state, server, req, res);
    return;
  }

  sendJsonRpcError(
    res,
    400,
    JSONRPC_SERVER_ERROR,
    "Bad Request: No valid session ID provided",
  );
}

function validateSessionGetOrDelete(
  state: HttpTransportState,
  req: Request,
  res: Response,
): { sessionId: string; httpTransport: StreamableHTTPServerTransport } | null {
  const sessionId = extractSessionIdHeader(req);
  if (sessionId === undefined || !isValidSessionId(sessionId)) {
    res.status(400).send("Invalid or missing session ID");
    return null;
  }
  const httpTransport = state.transports.get(sessionId);
  if (httpTransport === undefined) {
    res.status(400).send("Invalid or missing session ID");
    return null;
  }
  if (!verifySessionOwner(state, sessionId, req.auth?.sub)) {
    res.status(403).send("Forbidden: session belongs to a different client");
    return null;
  }
  return { sessionId, httpTransport };
}

function handlePostRoute(
  state: HttpTransportState,
  server: McpServer,
  req: Request,
  res: Response,
): void {
  const sessionId = extractSessionIdHeader(req);
  if (sessionId !== undefined && !isValidSessionId(sessionId)) {
    sendJsonRpcError(
      res,
      400,
      JSONRPC_SERVER_ERROR,
      "Bad Request: Invalid session ID format",
    );
    return;
  }

  void handlePostMcpRequest(state, server, req, res, sessionId).catch(
    (error: unknown) => {
      logger.error("Error handling MCP request", {
        code: ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
        error: error instanceof Error ? error : undefined,
      });
      if (!res.headersSent) {
        sendJsonRpcError(
          res,
          500,
          JSONRPC_INTERNAL_ERROR,
          "Internal server error",
        );
      }
    },
  );
}

function handleGetRoute(
  state: HttpTransportState,
  req: Request,
  res: Response,
): void {
  const session = validateSessionGetOrDelete(state, req, res);
  if (!session) return;

  const createdAt = state.sessionCreatedAt.get(session.sessionId) ?? Date.now();
  if (Date.now() - createdAt > SESSION_ABSOLUTE_TTL_MS) {
    evictExpiredSession(state, session.sessionId, session.httpTransport);
    res.status(401).send("Unauthorized: Session absolute TTL expired");
    return;
  }
  touchSession(state, session.sessionId);

  const lastEventId = req.headers["last-event-id"];
  if (lastEventId !== undefined) {
    logger.debug("Client reconnecting with Last-Event-ID", {
      code: "HTTP_SSE_RECONNECT",
      sessionId: session.sessionId,
      lastEventId,
    });
  }

  void runWithSessionLock(
    state,
    session.httpTransport,
    session.sessionId,
    req,
    res,
    touchSession,
    undefined,
    false,
  ).catch((error: unknown) => {
    logger.error("Error handling MCP GET request", {
      code: ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
      error: error instanceof Error ? error : undefined,
    });
    if (!res.headersSent) {
      sendJsonRpcError(
        res,
        500,
        JSONRPC_INTERNAL_ERROR,
        "Internal server error",
      );
    }
  });
}

function handleDeleteRoute(
  state: HttpTransportState,
  req: Request,
  res: Response,
): void {
  const session = validateSessionGetOrDelete(state, req, res);
  if (!session) return;

  logger.info("Session termination requested", {
    code: "HTTP_SESSION_DELETE",
    sessionId: session.sessionId,
  });

  void runWithSessionLock(
    state,
    session.httpTransport,
    session.sessionId,
    req,
    res,
    touchSession,
  ).catch((error: unknown) => {
    logger.error("Error handling MCP DELETE request", {
      code: ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
      error: error instanceof Error ? error : undefined,
    });
    if (!res.headersSent) {
      sendJsonRpcError(
        res,
        500,
        JSONRPC_INTERNAL_ERROR,
        "Internal server error",
      );
    }
  });
}

/**
 * Set up stateful mode endpoints with session management and SSE
 */
export function setupStatefulEndpoints(
  state: HttpTransportState,
): ReturnType<typeof setInterval> {
  if (!state.app || !state.mcpServer) {
    throw new DbMcpError(
      "Transport or server not initialized",
      ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
      ErrorCategory.INTERNAL,
    );
  }

  const server = state.mcpServer;
  const sessionSweepTimer = startSessionSweepTimer(state);

  state.app.post("/mcp", (req: Request, res: Response): void => {
    handlePostRoute(state, server, req, res);
  });
  state.app.get("/mcp", (req: Request, res: Response): void => {
    handleGetRoute(state, req, res);
  });
  state.app.delete("/mcp", (req: Request, res: Response): void => {
    handleDeleteRoute(state, req, res);
  });

  return sessionSweepTimer;
}
