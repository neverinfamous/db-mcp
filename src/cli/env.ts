import { parseAllowedIoRoots } from "../utils/security-utils.js";
import { logger } from "../utils/logger/index.js";
import { z } from "zod";
import type {
  McpServerConfigLayer,
  DatabaseConfig,
  OAuthConfig,
} from "../types/index.js";
import type { AuditConfigLayer } from "../types/server.js";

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

function parseOptBoolEnv(
  val: string | undefined,
): boolean | undefined {
  if (val === "true") return true;
  if (val === "false") return false;
  return undefined;
}

function parseAuditEnv(
  env: z.infer<typeof EnvSchema>,
): AuditConfigLayer | undefined {
  const auditLog = nonBlankEnv(env.AUDIT_LOG);
  const auditRedact = parseOptBoolEnv(env.AUDIT_REDACT);
  const auditReads = parseOptBoolEnv(env.AUDIT_READS);
  const auditBackup = parseOptBoolEnv(env.AUDIT_BACKUP);
  const auditBackupData = parseOptBoolEnv(env.AUDIT_BACKUP_DATA);

  if (
    !auditLog &&
    auditRedact === undefined &&
    auditReads === undefined &&
    auditBackup === undefined &&
    auditBackupData === undefined
  ) {
    return undefined;
  }

  const hasBackupCfg =
    auditBackup !== undefined || auditBackupData !== undefined;
  return {
    ...(auditLog
      ? {
          enabled: true,
          logPath: auditLog,
        }
      : {}),
    ...(auditRedact !== undefined ? { redact: auditRedact } : {}),
    ...(auditReads !== undefined ? { auditReads } : {}),
    ...(hasBackupCfg && {
      backup: {
        ...(auditBackup !== undefined ? { enabled: auditBackup } : {}),
        ...(auditBackupData !== undefined
          ? { includeData: auditBackupData }
          : {}),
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

  const host = nonBlankEnv(env.MCP_HOST) ?? nonBlankEnv(env.HOST);
  if (host !== undefined) config.host = host;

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

  const toolFilter =
    nonBlankEnv(env.DB_MCP_TOOL_FILTER) ?? nonBlankEnv(env.TOOL_FILTER);
  if (toolFilter !== undefined) config.toolFilter = toolFilter;

  const auditConfig = parseAuditEnv(env);
  if (auditConfig) config.audit = auditConfig;

  const sqliteUri = nonBlankEnv(env.SQLITE_DATABASE) ?? nonBlankEnv(env.SQLITE_PATH);
  if (sqliteUri !== undefined) {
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
