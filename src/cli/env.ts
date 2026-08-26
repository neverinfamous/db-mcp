import { parseAllowedIoRoots } from "../utils/security-utils.js";
import { logger } from "../utils/logger/index.js";
import { z } from "zod";
import type {
  McpServerConfig,
  DatabaseConfig,
  OAuthConfig,
} from "../types/index.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../audit/types.js";
import type { AuditConfig } from "../audit/types.js";

const EnvSchema = z.object({
  MCP_HOST: z.string().optional(),
  HOST: z.string().optional(),
  MCP_AUTH_TOKEN: z.string().optional(),
  NO_AUTH_ENFORCEMENT: z.string().optional(),
  OAUTH_ENABLED: z.string().optional(),
  OAUTH_ISSUER: z.string().optional(),
  OAUTH_AUDIENCE: z.string().optional(),
  OAUTH_JWKS_URI: z.string().optional(),
  OAUTH_CLOCK_TOLERANCE: z.string().optional(),
  DB_MCP_TOOL_FILTER: z.string().optional(),
  TOOL_FILTER: z.string().optional(),
  AUDIT_LOG: z.string().optional(),
  AUDIT_REDACT: z.string().optional(),
  AUDIT_READS: z.string().optional(),
  AUDIT_BACKUP: z.string().optional(),
  AUDIT_BACKUP_DATA: z.string().optional(),
  SQLITE_DATABASE: z.string().optional(),
  SQLITE_PATH: z.string().optional(),
  METRICS_EXPORT: z.string().optional(),
  ALLOWED_IO_ROOTS: z.string().optional(),
}).loose();

/**
 * Load configuration from environment variables
 */
export function loadEnvConfig(): Partial<McpServerConfig> {
  const parsedEnv = EnvSchema.safeParse(process.env);
  if (!parsedEnv.success) {
    // Should never happen with all optional strings, but just in case
    logger.warning("Failed to parse environment variables", { error: parsedEnv.error });
    return {};
  }
  
  const env = parsedEnv.data;
  const config: Partial<McpServerConfig> = {};
  const databases: DatabaseConfig[] = [];

  // Host from environment
  const host = env.MCP_HOST ?? env.HOST;
  if (host) {
    config.host = host;
  }

  // Simple bearer token from environment
  const authToken = env.MCP_AUTH_TOKEN;
  if (authToken) {
    if (authToken.length < 32) {
      logger.warning(
        "MCP_AUTH_TOKEN is too short (< 32 chars). Use a cryptographically random token.",
      );
    }
    config.authToken = authToken;
  }

  if (env.NO_AUTH_ENFORCEMENT === "true") {
    logger.warning(
      "Auth enforcement explicitly disabled via NO_AUTH_ENFORCEMENT. Ensure this is not running in production.",
    );
    config.noAuthEnforcement = true;
  }

  // OAuth from environment
  const oauthEnabled = env.OAUTH_ENABLED === "true";
  const issuer = env.OAUTH_ISSUER;
  const audience = env.OAUTH_AUDIENCE;
  const jwksUri = env.OAUTH_JWKS_URI;
  const clockTolerance = env.OAUTH_CLOCK_TOLERANCE;

  if (oauthEnabled || issuer || audience || jwksUri || clockTolerance) {
    const oauth: OAuthConfig = { enabled: oauthEnabled || false };
    if (issuer) {
      oauth.authorizationServerUrl = issuer;
      oauth.issuer = issuer;
    }
    if (audience) oauth.audience = audience;
    if (jwksUri) oauth.jwksUri = jwksUri;
    if (clockTolerance) {
      const parsedTolerance = parseInt(clockTolerance, 10);
      if (!Number.isNaN(parsedTolerance)) {
        oauth.clockTolerance = parsedTolerance;
      } else {
        logger.warning(`Invalid OAUTH_CLOCK_TOLERANCE value: '${clockTolerance}'. Expected an integer.`);
      }
    }
    config.oauth = oauth;
  }

  // Tool filter from environment
  const toolFilter = env.DB_MCP_TOOL_FILTER ?? env.TOOL_FILTER;
  if (toolFilter) {
    config.toolFilter = toolFilter;
  }

  // Audit from environment
  const auditLog = env.AUDIT_LOG;
  const auditRedact = env.AUDIT_REDACT;
  const auditReads = env.AUDIT_READS;
  const auditBackup = env.AUDIT_BACKUP;
  const auditBackupData = env.AUDIT_BACKUP_DATA;

  let auditConfig: Partial<AuditConfig> | undefined;
  if (auditLog || auditRedact || auditReads || auditBackup || auditBackupData) {
    auditConfig = {
      ...(auditLog ? {
        enabled: true,
        logPath: auditLog,
        redact: true,
        auditReads: false,
        maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
      } : {}),
      ...(auditRedact !== undefined ? { redact: auditRedact !== "false" } : {}),
      ...(auditReads !== undefined ? { auditReads: auditReads === "true" } : {}),
      ...(auditBackup === "true" && {
        backup: {
          enabled: true,
          includeData: auditBackupData === "true",
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
        },
      }),
    };
    
    // @ts-expect-error - Partial<AuditConfig> is valid because resolveServerConfig merges and validates it
    config.audit = auditConfig;
  }

  // SQLite database from environment
  const sqliteUri = env.SQLITE_DATABASE ?? env.SQLITE_PATH;
  if (sqliteUri) {
    databases.push({ type: "sqlite", connectionString: sqliteUri });
  }

  // Metrics from environment
  const metricsExport = env.METRICS_EXPORT;
  if (metricsExport) {
    config.metricsExport = metricsExport as "prometheus";
  }

  // Allowed IO Roots from environment
  const allowedIoRoots = env.ALLOWED_IO_ROOTS;
  if (allowedIoRoots) {
    config.allowedIoRoots = parseAllowedIoRoots(allowedIoRoots);
  }

  if (databases.length > 0) {
    config.databases = databases;
  }

  return config;
}
