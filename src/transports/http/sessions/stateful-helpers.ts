import { randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import type { McpServer } from "@modelcontextprotocol/server";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { isInitializeRequest } from "@modelcontextprotocol/server";
import { createModuleLogger } from "../../../utils/logger/index.js";
import type { HttpTransportState } from "../types.js";
import {
  JSONRPC_SERVER_ERROR,
  SESSION_ABSOLUTE_TTL_MS,
  SESSION_TIMEOUT_MS,
  SESSION_SWEEP_INTERVAL_MS,
} from "../types.js";
import { asIncoming, asServerResponse } from "../type-adapters.js";
import { Mutex } from "./mutex.js";

const logger = createModuleLogger("HTTP");
const connectionMutex = new Mutex();

interface SubServer {
  subscriptionManager: {
    unsubscribeSession: (id: string) => void;
  };
}

function hasSubMgr(obj: unknown): obj is SubServer {
  if (typeof obj !== "object" || obj === null) return false;
  const sm = Reflect.get(obj, "subscriptionManager") as unknown;
  if (typeof sm !== "object" || sm === null) return false;
  return typeof Reflect.get(sm, "unsubscribeSession") === "function";
}

/** Validate UUIDv4 session ID format to prevent hash-collision or memory DoS. */
export function isValidSessionId(id: string | undefined): id is string {
  if (!id) return false;
  if (id.length !== 36) return false;
  return /^[0-9a-fA-F-]{36}$/.test(id);
}

/** Extract single string `mcp-session-id` header value. */
export function extractSessionIdHeader(req: Request): string | undefined {
  const header = req.headers["mcp-session-id"];
  return Array.isArray(header) ? header[0] : header;
}

/** Emit a JSON-RPC formatted error response. */
export function sendJsonRpcError(
  res: Response,
  status: number,
  code: number,
  message: string,
): void {
  res.status(status).json({
    jsonrpc: "2.0",
    error: { code, message },
    id: null,
  });
}

/** Determine whether a POST body starts a new MCP initialize session. */
export function isNewSessionRequest(body: unknown): boolean {
  if (isInitializeRequest(body)) {
    return true;
  }
  if (Array.isArray(body) && body.length > 0) {
    return isInitializeRequest(body[0]);
  }
  return false;
}

/** Execute a transport request while holding an in-flight session lock. */
export async function runWithSessionLock(
  state: HttpTransportState,
  transport: NodeStreamableHTTPServerTransport,
  sessionId: string | undefined,
  req: Request,
  res: Response,
  touchFn: (s: HttpTransportState, sid: string) => void,
  body?: unknown,
  holdLock = true,
): Promise<void> {
  try {
    if (sessionId && holdLock) {
      const count = state.sessionLocks.get(sessionId) ?? 0;
      state.sessionLocks.set(sessionId, count + 1);
    }
    if (body !== undefined) {
      await transport.handleRequest(asIncoming(req), asServerResponse(res), body);
    } else {
      await transport.handleRequest(asIncoming(req), asServerResponse(res));
    }
  } finally {
    if (sessionId) {
      if (holdLock) {
        const count = state.sessionLocks.get(sessionId) ?? 0;
        if (count > 1) {
          state.sessionLocks.set(sessionId, count - 1);
        } else {
          state.sessionLocks.delete(sessionId);
        }
      }
      if (state.transports.has(sessionId)) {
        touchFn(state, sessionId);
      }
    }
  }
}

interface PendingSessionReservations {
  total: number;
  byPrincipal: Map<string, number>;
}

const pendingSessionReservations = new WeakMap<
  HttpTransportState,
  PendingSessionReservations
>();
const activePrincipalCounts = new WeakMap<
  HttpTransportState,
  Map<string, number>
>();

function adjustActivePrincipalCount(
  state: HttpTransportState,
  ownerSub: string | undefined,
  delta: 1 | -1,
): void {
  if (ownerSub === undefined) return;
  let counts = activePrincipalCounts.get(state);
  if (!counts) {
    if (delta < 0) return;
    counts = new Map();
    activePrincipalCounts.set(state, counts);
  }
  const next = (counts.get(ownerSub) ?? 0) + delta;
  if (next <= 0) {
    counts.delete(ownerSub);
  } else {
    counts.set(ownerSub, next);
  }
}

function getPendingReservations(
  state: HttpTransportState,
): PendingSessionReservations {
  let entry = pendingSessionReservations.get(state);
  if (!entry) {
    entry = { total: 0, byPrincipal: new Map() };
    pendingSessionReservations.set(state, entry);
  }
  return entry;
}

/** Enforce per-principal and global session capacity limits before initialization. */
export function checkNewSessionCapacity(
  state: HttpTransportState,
  res: Response,
  principalSub: string | undefined,
): boolean {
  const MAX_SESSIONS_PER_PRINCIPAL = 50;
  const pending = pendingSessionReservations.get(state);
  if (principalSub !== undefined) {
    const activeCount =
      activePrincipalCounts.get(state)?.get(principalSub) ?? 0;
    const principalSessionCount =
      activeCount + (pending?.byPrincipal.get(principalSub) ?? 0);
    if (principalSessionCount >= MAX_SESSIONS_PER_PRINCIPAL) {
      sendJsonRpcError(
        res,
        429,
        JSONRPC_SERVER_ERROR,
        "Too Many Requests: Maximum number of concurrent sessions per principal reached",
      );
      return false;
    }
  }

  const maxSessions = state.config.maxSessions ?? 1000;
  const activePlusPending = state.transports.size + (pending?.total ?? 0);
  if (activePlusPending >= maxSessions) {
    sendJsonRpcError(
      res,
      429,
      JSONRPC_SERVER_ERROR,
      "Too Many Requests: Maximum number of concurrent sessions reached",
    );
    return false;
  }
  return true;
}

/** Synchronously reserve a session slot across concurrent initialize requests. */
export function reserveNewSessionSlot(
  state: HttpTransportState,
  res: Response,
  principalSub: string | undefined,
): (() => void) | null {
  if (!checkNewSessionCapacity(state, res, principalSub)) {
    return null;
  }

  const pending = getPendingReservations(state);
  pending.total += 1;
  if (principalSub !== undefined) {
    pending.byPrincipal.set(
      principalSub,
      (pending.byPrincipal.get(principalSub) ?? 0) + 1,
    );
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    pending.total = Math.max(0, pending.total - 1);
    if (principalSub !== undefined) {
      const next = (pending.byPrincipal.get(principalSub) ?? 1) - 1;
      if (next <= 0) {
        pending.byPrincipal.delete(principalSub);
      } else {
        pending.byPrincipal.set(principalSub, next);
      }
    }
  };
}

/** Create a new NodeStreamableHTTPServerTransport wired to state cleanup maps. */
export function createSessionTransport(
  state: HttpTransportState,
  server: McpServer,
  ownerSub: string | undefined,
  touchFn: (s: HttpTransportState, sid: string) => void,
  isolatedServer = false,
  onInitialized?: () => void,
): NodeStreamableHTTPServerTransport {
  const newTransport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (sid: string) => {
      logger.info("HTTP session initialized", {
        code: "HTTP_SESSION_INIT",
        sessionId: sid,
      });
      state.transports.set(sid, newTransport);
      if (isolatedServer) {
        state.sessionServers?.set(sid, server);
      }
      touchFn(state, sid);
      state.sessionCreatedAt.set(sid, Date.now());
      state.sessionOwners.set(sid, ownerSub);
      adjustActivePrincipalCount(state, ownerSub, 1);
      onInitialized?.();
    },
  });

  newTransport.onclose = () => {
    const sid = newTransport.sessionId;
    if (sid !== undefined && state.transports.has(sid)) {
      logger.info("HTTP transport closed", {
        code: "HTTP_SESSION_CLOSE",
        sessionId: sid,
      });
      state.transports.delete(sid);
      const prevOwner = state.sessionOwners.get(sid);
      state.sessionOwners.delete(sid);
      adjustActivePrincipalCount(state, prevOwner, -1);
      state.sessionLastActivity.delete(sid);
      state.sessionCreatedAt.delete(sid);
      state.sessionLocks.delete(sid);

      if (hasSubMgr(server)) {
        server.subscriptionManager.unsubscribeSession(sid);
      }
      if (isolatedServer) {
        state.sessionServers?.delete(sid);
        void server.close().catch(() => undefined);
      }
    }
  };

  return newTransport;
}

/** Connect a newly created transport to the shared McpServer under the connection mutex. */
export async function connectSessionTransport(
  server: McpServer,
  newTransport: NodeStreamableHTTPServerTransport,
): Promise<void> {
  const release = await connectionMutex.acquire();
  try {
    if (server.server.transport) {
      const oldTransport = server.server.transport;
      logger.info("Captured oldTransport in /mcp", {
        hasOldTransport: oldTransport !== undefined,
        hasOnclose: oldTransport.onclose !== undefined,
      });

      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const closePromise = server.close();
        closePromise.catch(() => undefined);
        await Promise.race([
          closePromise,
          new Promise((_, reject) => {
            closeTimer = setTimeout(
              () => reject(new Error("server.close timeout")),
              2000,
            );
            closeTimer.unref();
          }),
        ]);
        logger.info("server.close() succeeded in /mcp");
      } catch (closeErr) {
        logger.error("server.close() failed or timed out in /mcp", {
          error:
            closeErr instanceof Error ? closeErr : new Error(String(closeErr)),
        });
      } finally {
        if (closeTimer !== undefined) {
          clearTimeout(closeTimer);
        }
      }

      if (
        server.server.transport === oldTransport &&
        oldTransport.onclose !== undefined
      ) {
        logger.info(
          "Manually invoking oldTransport.onclose() to clear Protocol state in /mcp",
        );
        oldTransport.onclose();
      }

      delete oldTransport.onclose;
    }

    logger.info("Attempting server.connect(newTransport)");
    await server.connect(newTransport);
    logger.info("server.connect succeeded in /mcp");
  } finally {
    release();
  }
}

/** Close transport and remove a session from all tracking maps. */
export function evictExpiredSession(
  state: HttpTransportState,
  sid: string,
  transport: NodeStreamableHTTPServerTransport | undefined,
): void {
  const sessionServer = state.sessionServers?.get(sid);
  if (transport && typeof transport.close === "function") {
    void Promise.resolve(transport.close()).catch(() => undefined);
  }
  if (sessionServer && typeof sessionServer.close === "function") {
    void Promise.resolve(sessionServer.close()).catch(() => undefined);
  } else if (hasSubMgr(state.mcpServer)) {
    state.mcpServer.subscriptionManager.unsubscribeSession(sid);
  }
  state.transports.delete(sid);
  const prevOwner = state.sessionOwners.get(sid);
  state.sessionOwners.delete(sid);
  adjustActivePrincipalCount(state, prevOwner, -1);
  state.sessionLastActivity.delete(sid);
  state.sessionCreatedAt.delete(sid);
  state.sessionLocks.delete(sid);
  state.sessionServers?.delete(sid);
}

/** Start background timer that expires idle or absolute-TTL-exceeded HTTP sessions. */
export function startSessionSweepTimer(
  state: HttpTransportState,
): ReturnType<typeof setInterval> {
  const sessionSweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [sid, lastActivity] of state.sessionLastActivity) {
      const idleMs = now - lastActivity;
      const createdAt = state.sessionCreatedAt.get(sid) ?? lastActivity;
      const ageMs = now - createdAt;
      const isAbsExpired = ageMs > SESSION_ABSOLUTE_TTL_MS;
      const isIdleExpired = idleMs > SESSION_TIMEOUT_MS;
      if (!isAbsExpired && !isIdleExpired) continue;
      if (!isAbsExpired && (state.sessionLocks.get(sid) ?? 0) > 0) continue;

      if (state.transports.has(sid)) {
        logger.info(
          isAbsExpired
            ? "Expiring HTTP session exceeding absolute TTL"
            : "Expiring idle HTTP session",
          {
            code: "HTTP_SESSION_EXPIRE",
            sessionId: sid,
            idleMinutes: Math.round(idleMs / 60_000),
          },
        );
        evictExpiredSession(state, sid, state.transports.get(sid));
      }
    }
  }, SESSION_SWEEP_INTERVAL_MS);
  sessionSweepTimer.unref();
  return sessionSweepTimer;
}
