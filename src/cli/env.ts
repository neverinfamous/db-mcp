import { parseAllowedIoRoots } from "../utils/security-utils.js";
import { logger } from "../utils/logger/index.js";
import { z } from "zod";
import type {
  McpServerConfigLayer,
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

const nonBlankEnv = (val: string | undefined): string | undefined =>
  val !== undefined && val.trim() !== "" ? val : undefined;

function parseOAuthEnv(
  env: z.infer<typeof EnvSchema>,
): Partial<OAuthConfig> | undefined {
  const rawEnabled = env.OAUTH_ENABLED;
  const hasExplicitEnabled = rawEnabled === "true" || rawEnabled === "false";
  const issuer = nonBlankEnv(env.OAUTH_ISSUER);
  const audience = nonBlankEnv(env.OAUTH_AUDIENCE);
  const jwksUri = nonBlankEnv(env.OAUTH_JWKS_URI);
  const clockTolerance = nonBlankEnv(env.OAUTH_CLOCK_TOLERANCE);

  if (
    !hasExplicitEnabled &&
    !issuer &&
    !audience &&
    !jwksUri &&
    !clockTolerance
  ) {
    return undefined;
  }

  const oauth: Partial<OAuthConfig> = {};
  if (rawEnabled === "true") {
    oauth.enabled = true;
  } else if (rawEnabled === "false") {
    oauth.enabled = false;
  }
  if (issuer) {
    oauth.authorizationServerUrl = issuer;
    oauth.issuer = issuer;
  }
  if (audience) oauth.audience = audience;
  if (jwksUri) oauth.jwksUri = jwksUri;
  if (clockTolerance) {
    if (/^(?:0|[1-9]\d*)$/.test(clockTolerance.trim())) {
      const parsedTolerance = Number(clockTolerance.trim());
      if (Number.isSafeInteger(parsedTolerance) && parsedTolerance >= 0 && parsedTolerance <= 86400) {
        oauth.clockTolerance = parsedTolerance;
      } else {
        logger.warning(
          `Invalid OAUTH_CLOCK_TOLERANCE value: '${clockTolerance}'. Expected an integer between 0 and 86400.`,
        );
      }
    } else {
      logger.warning(
        `Invalid OAUTH_CLOCK_TOLERANCE value: '${clockTolerance}'. Expected an integer between 0 and 86400.`,
      );
    }
  }
  return oauth;
}

function parseAuditEnv(
  env: z.infer<typeof EnvSchema>,
): Partial<AuditConfig> | undefined {
  const auditLog = nonBlankEnv(env.AUDIT_LOG);
  const auditRedact = env.AUDIT_REDACT;
  const auditReads = env.AUDIT_READS;
  const auditBackup = env.AUDIT_BACKUP;
  const auditBackupData = env.AUDIT_BACKUP_DATA;

  if (
    !auditLog &&
    auditRedact === undefined &&
    auditReads === undefined &&
    auditBackup !== "true" &&
    auditBackupData !== "true"
  ) {
    return undefined;
  }

  return {
    ...(auditLog
      ? {
          enabled: true,
          logPath: auditLog,
          redact: true,
          auditReads: false,
          maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
        }
      : {}),
    ...(auditRedact !== undefined ? { redact: auditRedact !== "false" } : {}),
    ...(auditReads !== undefined
      ? { auditReads: auditReads === "true" }
      : {}),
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
}

/**
 * Load configuration from environment variables
 */
export function loadEnvConfig(): McpServerConfigLayer {
  const parsedEnv = EnvSchema.safeParse(process.env);
  if (!parsedEnv.success) {
    logger.warning("Failed to parse environment variables", {
      error: parsedEnv.error,
    });
    return {};
  }

  const env = parsedEnv.data;
  const config: McpServerConfigLayer = {};
  const databases: DatabaseConfig[] = [];

  const host = env.MCP_HOST ?? env.HOST;
  if (host !== undefined && host.trim() !== "") config.host = host;

  const authToken = env.MCP_AUTH_TOKEN;
  if (authToken !== undefined && authToken.trim() !== "") {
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

  const oauth = parseOAuthEnv(env);
  if (oauth) config.oauth = oauth;

  const toolFilter = env.DB_MCP_TOOL_FILTER ?? env.TOOL_FILTER;
  if (toolFilter !== undefined && toolFilter.trim() !== "") config.toolFilter = toolFilter;

  const auditConfig = parseAuditEnv(env);
  if (auditConfig) config.audit = auditConfig;

  const sqliteUri = env.SQLITE_DATABASE ?? env.SQLITE_PATH;
  if (sqliteUri !== undefined && sqliteUri.trim() !== "") {
    databases.push({ type: "sqlite", connectionString: sqliteUri });
  }

  const metricsExport = env.METRICS_EXPORT;
  if (metricsExport === "prometheus") {
    config.metricsExport = "prometheus";
  } else if (metricsExport !== undefined && metricsExport !== "") {
    logger.warning(
      `Invalid METRICS_EXPORT value: '${metricsExport}'. Expected 'prometheus'.`,
    );
  }

  const allowedIoRoots = env.ALLOWED_IO_ROOTS;
  if (allowedIoRoots !== undefined && allowedIoRoots.trim() !== "") {
    config.allowedIoRoots = parseAllowedIoRoots(allowedIoRoots);
  }

  if (databases.length > 0) {
    config.databases = databases;
  }

  return config;
}
