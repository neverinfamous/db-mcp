/**
 * HTTP Transport Types
 *
 * Shared interfaces and constants for the HTTP transport module.
 */

import type { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OAuthResourceServer } from "../../auth/oauth-resource-server.js";
import type { AuthorizationServerDiscovery } from "../../auth/authorization-server-discovery.js";
import type { TokenValidator } from "../../auth/token-validator.js";
import type http from "node:http";
import type { Express } from "express";

// =============================================================================
// Rate Limiting
// =============================================================================

export const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
export const DEFAULT_RATE_LIMIT_MAX = 100;
export const DEFAULT_MAX_BODY_BYTES = 1_048_576; // 1 MB
export const DEFAULT_HSTS_MAX_AGE = 31_536_000; // 1 year

/** JSON-RPC standard error codes */
export const JSONRPC_SERVER_ERROR = -32000;
export const JSONRPC_INTERNAL_ERROR = -32603;

/** HTTP request timeout (ms) — prevents slowloris-style DoS */
export const HTTP_REQUEST_TIMEOUT_MS = 120_000;
/** Keep-alive timeout (ms) — slightly above common LB idle timeout */
export const HTTP_KEEP_ALIVE_TIMEOUT_MS = 65_000;
/** Headers timeout (ms) — must be > keepAliveTimeout per Node.js docs */
export const HTTP_HEADERS_TIMEOUT_MS = 66_000;

/** Session idle timeout for stateful HTTP mode (30 minutes) */
export const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
/** Session timeout sweep interval (1 minute) */
export const SESSION_SWEEP_INTERVAL_MS = 1 * 60 * 1000;
/** Session absolute TTL (24 hours) — hard cap regardless of activity */
export const SESSION_ABSOLUTE_TTL_MS = 24 * 60 * 60 * 1000;

// =============================================================================
// Configuration
// =============================================================================

/**
 * HTTP transport configuration
 */
export interface HttpTransportConfig {
  /** Port to listen on */
  port: number;

  /** Host to bind to (default: '127.0.0.1') */
  host?: string;

  /**
   * Enable stateless HTTP mode (no session management, no SSE streaming).
   * Ideal for serverless deployments (Lambda, Workers, Vercel).
   * Default: false (stateful mode with session management and SSE support)
   */
  stateless?: boolean;

  /** Explicitly bypass auth requirement */
  noAuthEnforcement?: boolean;

  /** Static bearer token for simple HTTP authentication */
  authToken?: string;

  /** Enable Prometheus metrics export at /metrics */
  metricsExport?: "prometheus";

  /** OAuth 2.1 configuration */
  oauth: {
    /** Enable OAuth authentication */
    enabled: boolean;

    /** Authorization server URL */
    authorizationServerUrl: string;

    /** Expected audience in tokens */
    audience: string;

    /** Expected issuer (defaults to authorizationServerUrl) */
    issuer?: string;

    /** JWKS URI (auto-discovered if not provided) */
    jwksUri?: string;

    /** Clock tolerance in seconds (default: 30) */
    clockTolerance?: number;

    /** JWKS cache TTL in seconds */
    jwksCacheTtl?: number;

    /** Paths that bypass authentication */
    publicPaths?: string[];
  };

  /** CORS configuration */
  cors?: {
    /** Allowed origins */
    origin?: string | string[] | boolean;

    /** Allowed methods */
    methods?: string[];

    /** Allowed headers */
    allowedHeaders?: string[];

    /** Exposed headers */
    exposedHeaders?: string[];

    /** Allow credentials */
    credentials?: boolean;
  };

  /**
   * Allowed CORS origins. Defaults to [] (deny-all).
   * Supports wildcard subdomains (e.g., "*.example.com" matches "app.example.com").
   * Must be explicitly configured for production deployments.
   */
  corsOrigins?: string[];

  /** Maximum request body size in bytes (default: 1 MB) */
  maxBodyBytes?: number;

  /**
   * Trust proxy headers for client IP extraction.
   * Provide a list of trusted reverse proxy IPs or CIDR blocks.
   * If running behind a proxy, this MUST be explicitly configured to prevent
   * IP spoofing via X-Forwarded-For headers.
   */
  trustedProxyIps?: string | string[];

  /**
   * Enable HTTP Strict Transport Security header (default: false).
   * Should only be enabled when running behind HTTPS.
   */
  enableHSTS?: boolean;

  /**
   * HSTS max-age in seconds (default: 31536000 = 1 year).
   * Only used when enableHSTS is true.
   */
  hstsMaxAge?: number;

  /** Resource URI (defaults to http://localhost:{port}) */
  resourceUri?: string;

  /** Maximum number of concurrent stateful sessions (default: 1000) */
  maxSessions?: number;

  /** Optional factory to create an isolated McpServer per stateful HTTP session */
  serverFactory?: (() => McpServer) | undefined;
}

// =============================================================================
// Internal State
// =============================================================================

/**
 * Internal state shared across HTTP transport modules.
 * Passed to setup functions so they can access and modify transport state.
 */
export interface HttpTransportState {
  readonly config: HttpTransportConfig;
  app: Express | null;
  httpServer: http.Server | null;

  // Streamable HTTP session storage (stateful mode)
  transports: Map<string, StreamableHTTPServerTransport>;
  sessionServers?: Map<string, McpServer>;

  // Single transport for stateless mode
  statelessTransport: StreamableHTTPServerTransport | null;

  // Session ownership — maps sessionId → authenticated subject (req.auth.sub).
  // Used to verify that only the client that created a session can use it (H-2).
  // When auth is disabled, owner is undefined and binding is not enforced.
  sessionOwners: Map<string, string | undefined>;

  // Session activity tracking
  sessionLastActivity: Map<string, number>;
  sessionCreatedAt: Map<string, number>;
  sessionLocks: Map<string, number>;

  // OAuth components
  resourceServer: OAuthResourceServer | null;
  authServerDiscovery: AuthorizationServerDiscovery | null;
  tokenValidator: TokenValidator | null;

  // Reference to the MCP server for stateful connections
  mcpServer: McpServer | null;

  // Optional rate-limit store cleanup (e.g., closing lazy Redis connection)
  cleanupRateLimitStore?: (() => Promise<void>) | undefined;
}
