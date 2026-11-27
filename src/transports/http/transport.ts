/**
 * HTTP Transport
 *
 * HTTP transport with OAuth 2.1 integration.
 * Supports Streamable HTTP (MCP 2025-03-26), with security headers,
 * CORS, rate limiting, and body size enforcement.
 *
 * Modes:
 * - Stateful (default): Multi-session management with SSE streaming
 * - Stateless (opt-in): Lightweight serverless-compatible mode
 */

import express from "express";
import type { NextFunction, Request, Response } from "express";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { oauthErrorHandler } from "../../auth/middleware/index.js";
import { createModuleLogger, ERROR_CODES } from "../../utils/logger/index.js";
import { DbMcpError } from "../../utils/errors/base.js";
import { ErrorCategory } from "../../utils/errors/categories.js";
import {
  HTTP_REQUEST_TIMEOUT_MS,
  HTTP_KEEP_ALIVE_TIMEOUT_MS,
  HTTP_HEADERS_TIMEOUT_MS,
  type HttpTransportConfig,
  type HttpTransportState,
} from "./types.js";
import {
  configureBaseHttpMiddleware,
  configureJsonBodyParser,
  registerPublicStatusEndpoints,
  registerAuthContextMiddleware,
} from "./transport-helpers.js";
import {
  setupStatelessEndpoints,
  setupStatefulEndpoints,
} from "./session.js";
import {
  applyAuthMiddleware,
  setupOAuth,
  applyScopeEnforcementMiddleware,
} from "./oauth.js";
import type { OAuthResourceServer } from "../../auth/oauth-resource-server.js";
import { hasReadScope } from "../../auth/scopes/index.js";
import { isLoopbackHost } from "../../auth/jwks-ssrf-guard.js";
import { metrics } from "../../observability/metrics.js";

const logger = createModuleLogger("HTTP");

/**
 * Fail closed when attempting to bind an unauthenticated HTTP transport
 * to a non-loopback interface unless explicitly opted in.
 */
export function assertHttpBindIsSafe(host: string, hasAuth: boolean): void {
  if (
    !isLoopbackHost(host) &&
    !hasAuth &&
    process.env["MCP_ALLOW_INSECURE_NON_LOOPBACK"] !== "true"
  ) {
    throw new DbMcpError(
      `Security: Refusing to bind unauthenticated HTTP transport to non-loopback address '${host}'. ` +
        `Configure OAuth (--oauth-enabled), set MCP_AUTH_TOKEN, bind to 127.0.0.1, or set MCP_ALLOW_INSECURE_NON_LOOPBACK=true to explicitly allow.`,
      "AUTH_REQUIRED",
      ErrorCategory.CONFIGURATION,
    );
  }
}

/**
 * Register the Prometheus `/metrics` endpoint on the Express app, enforcing
 * `read` scope when OAuth/auth context is attached.
 */
export function registerPrometheusMetricsEndpoint(
  state: HttpTransportState,
): void {
  if (!state.app || state.config.metricsExport !== "prometheus") return;
  state.app.get("/metrics", (req, res) => {
    if (req.auth !== undefined && !hasReadScope(req.auth.scopes)) {
      res.setHeader(
        "WWW-Authenticate",
        'Bearer error="insufficient_scope", scope="read"',
      );
      res.status(403).json({
        error: "insufficient_scope",
        error_description: "Access to '/metrics' requires 'read' scope",
      });
      return;
    }
    res.set("Content-Type", "text/plain; version=0.0.4; charset=utf-8");
    res.send(metrics.toPrometheus());
  });
}

// =============================================================================
// HTTP Transport
// =============================================================================

function handleTerminalHttpError(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (res.headersSent) return;
  const errType =
    typeof err === "object" && err !== null && "type" in err
      ? err.type
      : undefined;
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? err.status
      : undefined;
  if (
    errType === "entity.parse.failed" ||
    (err instanceof SyntaxError && status === 400)
  ) {
    res.status(400).json({
      error: "invalid_request",
      error_description: "Malformed JSON request body",
    });
    return;
  }
  if (errType === "entity.too.large" || status === 413) {
    res.status(413).json({
      error: "payload_too_large",
      error_description: "Request body exceeds maximum allowed size",
    });
    return;
  }
  logger.error("Unhandled HTTP transport error", {
    code: ERROR_CODES.SERVER.TRANSPORT_ERROR.full,
    error: err instanceof Error ? err : new Error(String(err)),
  });
  res.status(500).json({
    error: "internal_error",
    error_description: "Internal server error",
  });
}

/**
 * HTTP Transport for MCP with OAuth 2.1 integration.
 *
 * Supports Streamable HTTP (MCP 2025-03-26).
 *
 * Modes:
 * - Stateful (default): Multi-session management with SSE streaming for notifications
 * - Stateless: Single transport, no session management - ideal for serverless
 */
export class HttpTransport {
  /** Internal state shared with session/middleware/oauth modules */
  private readonly state: HttpTransportState;

  /** Sweep timer for session timeout cleanup */
  private sweepTimer: ReturnType<typeof setInterval> | null = null;

  /** In-flight stop promise so concurrent shutdown signals are idempotent */
  private stopPromise: Promise<void> | null = null;

  constructor(config: HttpTransportConfig) {
    this.state = {
      config: {
        ...config,
        host: config.host ?? "127.0.0.1",
        stateless: config.stateless ?? false,
        enableHSTS:
          config.enableHSTS ?? process.env["MCP_ENABLE_HSTS"] === "true",
      },
      app: null,
      httpServer: null,
      transports: new Map(),
      sessionServers: new Map(),
      sessionOwners: new Map(),
      sessionLastActivity: new Map(),
      sessionCreatedAt: new Map(),
      sessionLocks: new Map(),
      statelessTransport: null,
      resourceServer: null,
      authServerDiscovery: null,
      tokenValidator: null,
      mcpServer: null,
    };
  }

  /**
   * Initialize the transport with the MCP server.
   *
   * For stateful mode, the server reference is stored to connect new sessions.
   * For stateless mode, a single transport is created and connected.
   *
   * @param server - The MCP server instance
   */
  async initialize(server: McpServer): Promise<void> {
    logger.info("Initializing HTTP transport...", {
      code: "HTTP_INIT",
      stateless: this.state.config.stateless,
    });

    try {
      this.state.mcpServer = server;
      this.state.app = express();

      configureBaseHttpMiddleware(this.state);

      const resourceUri =
        this.state.config.resourceUri ??
        `http://localhost:${String(this.state.config.port)}`;

      if (
        !this.state.config.oauth.enabled &&
        !this.state.config.authToken &&
        !this.state.config.noAuthEnforcement
      ) {
        throw new DbMcpError(
          "HTTP transport is enabled without authentication. You must configure OAuth (--oauth-enabled), set MCP_AUTH_TOKEN, or explicitly bypass this check with --no-auth-enforcement.",
          "AUTH_REQUIRED",
          ErrorCategory.CONFIGURATION,
        );
      }

      assertHttpBindIsSafe(
        this.state.config.host ?? "127.0.0.1",
        this.state.config.oauth.enabled || Boolean(this.state.config.authToken),
      );

      if (this.state.config.oauth.enabled) {
        let isNonLoopbackHttp: boolean;
        try {
          const parsedUri = new URL(resourceUri);
          isNonLoopbackHttp =
            parsedUri.protocol === "http:" &&
            !isLoopbackHost(parsedUri.hostname);
        } catch {
          isNonLoopbackHttp = resourceUri.startsWith("http://");
        }
        if (isNonLoopbackHttp) {
          logger.warning(
            "Security Warning (F09): OAuth is enabled but resource URI is not using HTTPS. A TLS-terminating reverse proxy is required in production.",
          );
        }
        await setupOAuth(this.state, resourceUri);
      }

      registerPublicStatusEndpoints(this.state);
      applyAuthMiddleware(this.state);
      configureJsonBodyParser(this.state);
      applyScopeEnforcementMiddleware(this.state);
      registerPrometheusMetricsEndpoint(this.state);
      registerAuthContextMiddleware(this.state);

      if (this.state.config.stateless) {
        await setupStatelessEndpoints(this.state);
      } else {
        this.sweepTimer = setupStatefulEndpoints(this.state);
      }

      this.state.app.use(oauthErrorHandler);
      this.state.app.use(handleTerminalHttpError);
      this.state.app.use((_req: Request, res: Response) => {
        res.status(404).json({ error: "Not found" });
      });

      logger.info("HTTP transport initialized", {
        code: "HTTP_INIT_COMPLETE",
        port: this.state.config.port,
        oauth: this.state.config.oauth.enabled,
        mode: this.state.config.stateless ? "stateless" : "stateful",
        resourceUri,
      });
    } catch (error: unknown) {
      await this.stop().catch(() => undefined);
      throw error;
    }
  }

  /**
   * Start listening on the configured port
   */
  async start(): Promise<void> {
    if (!this.state.app) {
      throw new DbMcpError(
        "Transport not initialized. Call initialize() first.",
        ERROR_CODES.SERVER.START_FAILED.full,
        ErrorCategory.INTERNAL,
      );
    }

    this.stopPromise = null;
    try {
      await new Promise<void>((resolve, reject) => {
        const httpServer =
          this.state.app?.listen(
            this.state.config.port,
            this.state.config.host ?? "127.0.0.1",
            () => {
              httpServer?.off("error", onStartError);
              httpServer?.on("error", (error: Error) => {
                logger.error("HTTP server runtime error", {
                  code: "HTTP_SERVER_ERROR",
                  error,
                });
              });
              // Set HTTP server timeouts to prevent slowloris-style DoS attacks
              if (this.state.httpServer) {
                this.state.httpServer.setTimeout(HTTP_REQUEST_TIMEOUT_MS);
                this.state.httpServer.requestTimeout = HTTP_REQUEST_TIMEOUT_MS;
                this.state.httpServer.keepAliveTimeout =
                  HTTP_KEEP_ALIVE_TIMEOUT_MS;
                this.state.httpServer.headersTimeout = HTTP_HEADERS_TIMEOUT_MS;
              }

              logger.info(
                `HTTP server listening on ${this.state.config.host ?? "127.0.0.1"}:${String(this.state.config.port)}`,
                {
                  code: "HTTP_SERVER_STARTED",
                  mode: this.state.config.stateless ? "stateless" : "stateful",
                },
              );
              resolve();
            },
          ) ?? null;

        this.state.httpServer = httpServer;

        const onStartError = (error: Error): void => {
          logger.error("Failed to start HTTP server", {
            code: ERROR_CODES.SERVER.START_FAILED.full,
            error,
          });
          reject(error);
        };

        httpServer?.once("error", onStartError);
      });
    } catch (error: unknown) {
      await this.stop().catch(() => undefined);
      throw error instanceof Error ? error : new Error(String(error));
    }
  }

  /**
   * Stop the server and close all active sessions (idempotent for concurrent signals)
   */
  async stop(): Promise<void> {
    this.stopPromise ??= this.performStop();
    return this.stopPromise;
  }

  private clearSessionState(): void {
    this.state.transports.clear();
    this.state.sessionOwners.clear();
    this.state.sessionLastActivity.clear();
    this.state.sessionCreatedAt.clear();
    this.state.sessionLocks.clear();
    this.state.app = null;
    this.state.mcpServer = null;
  }

  private async performStop(): Promise<void> {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }

    // Close all active Streamable HTTP transports
    await Promise.allSettled(
      [...this.state.transports.entries()].map(
        async ([sessionId, transport]) => {
          try {
            logger.debug("Closing transport", {
              code: "HTTP_SESSION_CLEANUP",
              sessionId,
            });
            await transport.close();
          } catch (error: unknown) {
            logger.error("Error closing transport", {
              code: ERROR_CODES.SERVER.SHUTDOWN_FAILED.full,
              sessionId,
              error: error instanceof Error ? error : undefined,
            });
          }
        },
      ),
    );
    if (this.state.sessionServers && this.state.sessionServers.size > 0) {
      await Promise.allSettled(
        [...this.state.sessionServers.values()].map((s) => s.close()),
      );
      this.state.sessionServers.clear();
    }
    this.clearSessionState();

    // Close stateless transport if in use
    if (this.state.statelessTransport) {
      try {
        await this.state.statelessTransport.close();
      } catch (error: unknown) {
        logger.error("Error closing stateless transport", {
          code: ERROR_CODES.SERVER.SHUTDOWN_FAILED.full,
          error: error instanceof Error ? error : undefined,
        });
      }
    }

    if (this.state.cleanupRateLimitStore) {
      try {
        await this.state.cleanupRateLimitStore();
      } catch (error: unknown) {
        logger.error("Error cleaning up rate limit store", {
          code: ERROR_CODES.SERVER.SHUTDOWN_FAILED.full,
          error: error instanceof Error ? error : undefined,
        });
      } finally {
        this.state.cleanupRateLimitStore = undefined;
      }
    }

    return new Promise((resolve, reject) => {
      const server = this.state.httpServer;
      if (!server?.listening) {
        this.state.httpServer = null;
        resolve();
        return;
      }

      this.state.httpServer = null;
      server.close((error) => {
        if (error) {
          logger.error("Error stopping HTTP server", {
            code: ERROR_CODES.SERVER.SHUTDOWN_FAILED.full,
            error,
          });
          reject(error);
        } else {
          logger.info("HTTP server stopped", { code: "HTTP_SERVER_STOPPED" });
          resolve();
        }
      });
      server.closeIdleConnections();
    });
  }

  /**
   * Get the underlying Express app
   */
  getApp(): express.Express | null {
    return this.state.app;
  }

  /**
   * Get the number of active sessions (stateful mode only)
   */
  getActiveSessionCount(): number {
    return this.state.transports.size;
  }

  /**
   * Get the OAuth Resource Server
   */
  getResourceServer(): OAuthResourceServer | null {
    return this.state.resourceServer;
  }
}

// =============================================================================
// Factory Function
// =============================================================================

/**
 * Create an HTTP transport instance
 */
export function createHttpTransport(
  config: HttpTransportConfig,
): HttpTransport {
  return new HttpTransport(config);
}
