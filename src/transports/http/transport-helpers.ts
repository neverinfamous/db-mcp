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

/** Configure Express trust proxy, security headers, CORS, rate limits, and JSON body parsing. */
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

  app.use((_req, res, next) => {
    res.on("finish", () => {
      if (res.statusCode >= 400) {
        metrics.recordHttpError(res.statusCode);
      }
    });
    next();
  });

  setupHostValidation(state);
  setupCors(state);
  setupRateLimiting(state);

  const maxBodyBytes = state.config.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const jsonMiddleware = express.json({ limit: maxBodyBytes });
  app.use((req, res, next) => jsonMiddleware(req, res, next));
}

/** Register public `/health` and `/` endpoints on the Express app. */
export function registerPublicStatusEndpoints(state: HttpTransportState): void {
  const app = state.app;
  if (!app) return;

  app.get("/health", (req, res) => {
    const response: Record<string, unknown> = {
      status: "healthy",
      timestamp: new Date().toISOString(),
    };

    if (req.auth) {
      response["oauth"] = state.config.oauth.enabled;
      response["mode"] = state.config.stateless ? "stateless" : "stateful";
      response["activeSessions"] = state.transports.size;
    }

    res.json(response);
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
