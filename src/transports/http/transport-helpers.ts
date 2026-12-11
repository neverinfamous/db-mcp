/**
 * HTTP Transport Helpers
 *
 * Modular setup helpers for Express middleware, public status endpoints,
 * and AsyncLocalStorage auth context binding.
 */

import type { Request, Response } from "express";
import express from "express";
import { createModuleLogger } from "../../utils/logger/index.js";
import { runWithAuthContext } from "../../auth/auth-context.js";
import type { AuthenticatedContext } from "../../auth/middleware/index.js";
import { metrics } from "../../observability/metrics.js";
import { DbMcpError } from "../../utils/errors/base.js";
import { ErrorCategory } from "../../utils/errors/categories.js";
import { DEFAULT_MAX_BODY_BYTES, type HttpTransportState } from "./types.js";
import {
  setupSecurityHeaders,
  setupCors,
  setupRateLimiting,
  setupHostValidation,
} from "./middleware.js";

const logger = createModuleLogger("HTTP");

function parseStrictContentLength(
  header: string | string[] | undefined,
): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string") return 0;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return 0;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

function isBufferEncoding(enc: unknown): enc is BufferEncoding {
  return typeof enc === "string" && Buffer.isEncoding(enc);
}

function measureChunkBytes(chunk: unknown, encoding?: unknown): number {
  if (typeof chunk === "string") {
    return Buffer.byteLength(
      chunk,
      isBufferEncoding(encoding) ? encoding : "utf8",
    );
  }
  if (ArrayBuffer.isView(chunk)) {
    return chunk.byteLength;
  }
  if (chunk instanceof ArrayBuffer) {
    return chunk.byteLength;
  }
  return 0;
}

function installHttpTelemetryHooks(req: Request, res: Response): void {
  const startBytesRead = req.socket?.bytesRead ?? 0;
  const headerContentLength = parseStrictContentLength(
    req.headers["content-length"],
  );
  let txBytes = 0;
  let recorded = false;

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  Reflect.set(
    res,
    "write",
    function wrappedWrite(
      chunk: unknown,
      encodingOrCb?:
        | BufferEncoding
        | ((error: Error | null | undefined) => void),
      cb?: (error: Error | null | undefined) => void,
    ): boolean {
      txBytes += measureChunkBytes(chunk, encodingOrCb);
      if (typeof encodingOrCb === "function") {
        return origWrite(chunk, encodingOrCb);
      }
      if (encodingOrCb !== undefined && cb !== undefined) {
        return origWrite(chunk, encodingOrCb, cb);
      }
      if (encodingOrCb !== undefined) {
        return origWrite(chunk, encodingOrCb);
      }
      return origWrite(chunk);
    },
  );

  Reflect.set(
    res,
    "end",
    function wrappedEnd(
      this: Response,
      chunkOrCb?: unknown,
      encodingOrCb?: BufferEncoding | (() => void),
      cb?: () => void,
    ): Response {
      if (typeof chunkOrCb === "function") {
        return origEnd(() => {
          Reflect.apply(chunkOrCb, this, []);
        });
      }
      txBytes += measureChunkBytes(chunkOrCb, encodingOrCb);
      if (typeof encodingOrCb === "function") {
        return origEnd(chunkOrCb, encodingOrCb);
      }
      if (encodingOrCb !== undefined && cb !== undefined) {
        return origEnd(chunkOrCb, encodingOrCb, cb);
      }
      if (encodingOrCb !== undefined) {
        return origEnd(chunkOrCb, encodingOrCb);
      }
      return origEnd(chunkOrCb);
    },
  );

  res.on("finish", () => {
    if (recorded) return;
    recorded = true;
    const endBytesRead = req.socket?.bytesRead ?? startBytesRead;
    const socketDelta = Math.max(0, endBytesRead - startBytesRead);
    const rxBytes = Math.max(socketDelta, headerContentLength);
    metrics.recordHttpTraffic(rxBytes, txBytes);
    if (res.statusCode >= 400) {
      metrics.recordHttpError(res.statusCode);
    }
  });
}

/** Configure Express trust proxy, security headers, CORS, and rate limits (JSON body parsing mounts later via configureJsonBodyParser). */
export function configureBaseHttpMiddleware(state: HttpTransportState): void {
  const app = state.app;
  if (!app) return;

  if (state.config.trustedProxyIps !== undefined) {
    if (
      Array.isArray(state.config.trustedProxyIps) &&
      state.config.trustedProxyIps.length === 0
    ) {
      throw new DbMcpError(
        "trustedProxyIps cannot be an empty array if specified",
        "CONFIG_ERROR",
        ErrorCategory.CONFIGURATION,
      );
    }
    app.set("trust proxy", state.config.trustedProxyIps);
  } else {
    app.set("trust proxy", false);
  }

  setupSecurityHeaders(state);

  // [INVARIANT] Non-destructive RX/TX & HTTP error telemetry sits ahead of Host/Auth/RateLimit
  // without attaching `req.on("data")` listeners that would consume `express.json()` streams.
  app.use((req, res, next) => {
    installHttpTelemetryHooks(req, res);
    next();
  });

  setupHostValidation(state);
  setupCors(state);
  setupRateLimiting(state);
}

/** Configure bounded JSON body parsing (mount after auth middleware). */
export function configureJsonBodyParser(state: HttpTransportState): void {
  const app = state.app;
  if (!app) return;

  const maxBodyBytes = state.config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  app.use(express.json({ limit: maxBodyBytes }));
}

/** Register public `/health` and `/` endpoints on the Express app. */
export function registerPublicStatusEndpoints(state: HttpTransportState): void {
  const app = state.app;
  if (!app) return;

  app.get("/health", (_req, res) => {
    res.json({
      status: "healthy",
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/", (_req, res) => {
    res.json({
      name: "db-mcp",
      description: "SQLite MCP Server with dual HTTP transport",
      mode: state.config.stateless ? "stateless" : "stateful",
      endpoints: {
        "POST /mcp": "JSON-RPC requests (Streamable HTTP, MCP 2025-03-26)",
        "GET /mcp":
          state.config.stateless === true
            ? "Not available in stateless mode"
            : "SSE stream for server-to-client notifications",
        "DELETE /mcp": "Session termination",
        "GET /health": "Health check",
      },
      documentation: "https://github.com/neverinfamous/db-mcp",
    });
  });
}

/** Bind authenticated context to AsyncLocalStorage for audit identity capture. */
export function registerAuthContextMiddleware(
  state: HttpTransportState,
): void {
  const app = state.app;
  if (!app) return;

  const authEnabled =
    (state.config.oauth?.enabled ?? false) || Boolean(state.config.authToken);
  let lastNoAuthWarning = 0;

  // lgtm[js/missing-rate-limiting]
  app.use((req: Request, _res: Response, next) => {
    const implicitAdmin = !req.auth && !authEnabled;
    if (implicitAdmin) {
      const now = Date.now();
      if (now - lastNoAuthWarning > 60000) {
        logger.warning(
          "No-auth mode is granting implicit 'admin' scope. This is expected for local dev but dangerous in production.",
          { module: "HTTP", ip: req.ip },
        );
        lastNoAuthWarning = now;
      }
    }
    const authCtx: AuthenticatedContext = {
      authenticated: !!req.auth || !authEnabled,
      claims: req.auth,
      scopes: req.auth?.scopes ?? (implicitAdmin ? ["admin"] : []),
      clientIp: req.ip,
    };
    runWithAuthContext(authCtx, () => {
      next();
    });
  });
}
