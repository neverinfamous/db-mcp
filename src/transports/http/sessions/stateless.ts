import type { Request, Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  ERROR_CODES,
  createModuleLogger,
} from "../../../utils/logger/index.js";
import type { HttpTransportState } from "../types.js";
import { JSONRPC_INTERNAL_ERROR, JSONRPC_SERVER_ERROR } from "../types.js";
import { asIncoming, asServerResponse } from "../type-adapters.js";
import { DbMcpError } from "../../../utils/errors/base.js";
import { ErrorCategory } from "../../../utils/errors/categories.js";
import { Mutex } from "./mutex.js";

const logger = createModuleLogger("HTTP");
const sharedStatelessServerMutex = new Mutex();

async function handleStatelessPostRequest(
  state: HttpTransportState,
  req: Request,
  res: Response,
): Promise<void> {
  const isolatedServer = typeof state.config.serverFactory === "function";
  if (isolatedServer) {
    await executeStatelessRequest(state, true, req, res);
    return;
  }

  // [INVARIANT] Reuse of a single shared McpServer requires serializing connect/handle/close
  // so concurrent stateless POST requests cannot overwrite server.server.transport.
  const release = await sharedStatelessServerMutex.acquire();
  try {
    await executeStatelessRequest(state, false, req, res);
  } finally {
    release();
  }
}

async function executeStatelessRequest(
  state: HttpTransportState,
  isolatedServer: boolean,
  req: Request,
  res: Response,
): Promise<void> {
  const requestServer = isolatedServer
    ? state.config.serverFactory?.()
    : state.mcpServer;
  if (!requestServer) {
    res.status(500).json({ error: "Transport not initialized" });
    return;
  }

  // [INVARIANT] @modelcontextprotocol/sdk StreamableHTTPServerTransport in stateless mode
  // forbids reuse across requests; instantiate a fresh transport per POST request.
  const transport = new StreamableHTTPServerTransport({
    enableJsonResponse: true,
  });
  transport.onclose ??= () => {
    logger.debug("Stateless transport closed", {
      code: "HTTP_STATELESS_CLOSE",
    });
  };

  try {
    await requestServer.connect(transport);
    await transport.handleRequest(
      asIncoming(req),
      asServerResponse(res),
      req.body as unknown,
    );
  } finally {
    await transport.close().catch(() => undefined);
    if (isolatedServer && typeof requestServer.close === "function") {
      await requestServer.close().catch(() => undefined);
    }
  }
}

/**
 * Set up stateless mode endpoints (serverless-compatible)
 */
export function setupStatelessEndpoints(state: HttpTransportState): Promise<void> {
  if (!state.app || !state.mcpServer) {
    return Promise.reject(
      new DbMcpError(
        "Transport or server not initialized",
        ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
        ErrorCategory.INTERNAL,
      ),
    );
  }

  logger.info("Stateless transport endpoints ready (per-request isolation)", {
    code: "HTTP_STATELESS",
  });

  state.app.post("/mcp", (req: Request, res: Response): void => {
    void handleStatelessPostRequest(state, req, res).catch((error: unknown) => {
      logger.error("Error handling stateless MCP request", {
        code: ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
        error: error instanceof Error ? error : undefined,
      });
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: JSONRPC_INTERNAL_ERROR,
            message: "Internal server error",
          },
          id: null,
        });
      }
    });
  });

  state.app.get("/mcp", (_req: Request, res: Response): void => {
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: JSONRPC_SERVER_ERROR,
        message: "SSE streaming not available in stateless mode",
      },
      id: null,
    });
  });

  state.app.delete("/mcp", (_req: Request, res: Response): void => {
    res.status(204).end();
  });

  return Promise.resolve();
}
