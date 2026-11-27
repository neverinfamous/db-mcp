/**
 * db-mcp — MCP Server Types
 *
 * Configuration types for the MCP server: transport, port, host,
 * database config references, and server-level options.
 */

import type { DatabaseConfig } from "./database.js";
import type { OAuthConfig } from "./auth.js";
import type { AuditConfig } from "../audit/types.js";

// =============================================================================
// MCP Server Types
// =============================================================================

/**
 * Transport type for MCP communication
 */
export type TransportType = "stdio" | "http" | "sse";

/**
 * MCP Server configuration
 */
export interface McpServerConfig {
  /** Server name */
  name: string;

  /** Server version */
  version: string;

  /** Transport configuration */
  transport: TransportType;

  /** HTTP port (for http/sse transports) */
  port?: number;

  /** Host/IP to bind to (for http/sse transports, default: 127.0.0.1) */
  host?: string;

  /** Database configurations */
  databases: DatabaseConfig[];

  /** OAuth 2.1 configuration */
  oauth?: OAuthConfig;

  /** Simple bearer token for HTTP authentication (non-OAuth) */
  authToken?: string;

  /** Tool filtering configuration */
  toolFilter?: string;

  /**
   * Enable stateless HTTP mode (no session management, no SSE streaming).
   * Ideal for serverless deployments (Lambda, Workers, Vercel).
   * Default: false (stateful mode with session management and SSE support)
   */
  statelessHttp?: boolean;
  enableHSTS?: boolean;

  /** Audit logging configuration */
  audit?: AuditConfig;

  /** Explicitly bypass auth requirement for HTTP transport */
  noAuthEnforcement?: boolean;

  /** Enable Prometheus metrics export at /metrics */
  metricsExport?: "prometheus";

  /** Allowlisted filesystem roots for IO operations (backup, dump, attach, CSV).
   *  Empty array = NO filesystem access. Undefined = legacy mode (same-dir validation). */
  allowedIoRoots?: string[] | undefined;
}

/**
 * A partial configuration layer (env vars, config file, CLI flags).
 *
 * Layers may carry an incomplete `audit` block (e.g. only `redact`), which is
 * merged with defaults and validated by `resolveServerConfig`.
 */
export type AuditConfigLayer = Omit<Partial<AuditConfig>, "backup"> & {
  backup?: Partial<NonNullable<AuditConfig["backup"]>> | undefined;
};

export type McpServerConfigLayer = Omit<
  Partial<McpServerConfig>,
  "audit" | "oauth"
> & {
  audit?: AuditConfigLayer;
  oauth?: Partial<OAuthConfig>;
};
