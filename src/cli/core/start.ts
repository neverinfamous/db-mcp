import { z } from "zod";
import { DEFAULT_CONFIG } from "../../server/mcp-server.js";
import type {
  McpServerConfig,
  McpServerConfigLayer,
  DatabaseConfig,
} from "../../types/index.js";
import { McpServerConfigSchema } from "../schema.js";
import { parseAllowedIoRoots } from "../../utils/security-utils.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../../audit/types.js";
import type { AuditConfig } from "../../audit/types.js";

const nonBlankString = (label: string): z.ZodString =>
  z.string().refine((s) => s.trim().length > 0, `${label} cannot be blank`);

const parseCanonicalPositiveInt = (
  label: string,
  max?: number,
): z.ZodType<number | undefined> =>
  z.unknown().transform((val, ctx): number | undefined => {
    if (val === undefined) return undefined;
    let parsed: number;
    if (typeof val === "number") {
      parsed = val;
    } else if (typeof val === "string" && /^[1-9]\d*$/.test(val.trim())) {
      parsed = Number(val.trim());
    } else {
      ctx.addIssue({
        code: "custom",
        message: `${label} must be a canonical positive integer`,
      });
      return z.NEVER;
    }
    if (!Number.isSafeInteger(parsed) || parsed < 1 || (max !== undefined && parsed > max)) {
      ctx.addIssue({
        code: "custom",
        message:
          max !== undefined
            ? `${label} must be an integer between 1 and ${String(max)}`
            : `${label} must be a positive integer`,
      });
      return z.NEVER;
    }
    return parsed;
  });

export const StartOptionsSchema = z.object({
  transport: z.enum(["stdio", "http", "sse"]).optional(),
  port: parseCanonicalPositiveInt("port", 65535).optional(),
  serverHost: nonBlankString("serverHost").optional(),
  stateless: z.boolean().optional(),
  enableHsts: z.boolean().optional(),
  authEnforcement: z.boolean().optional(),
  oauthEnabled: z.boolean().optional(),
  oauthIssuer: nonBlankString("oauthIssuer").optional(),
  oauthAudience: nonBlankString("oauthAudience").optional(),
  oauthJwksUri: nonBlankString("oauthJwksUri").optional(),
  oauthClockTolerance: parseCanonicalPositiveInt("oauthClockTolerance").optional(),
  auditLog: nonBlankString("auditLog").optional(),
  auditRedact: z.boolean().optional(),
  auditNoRedact: z.boolean().optional(),
  auditReads: z.boolean().optional(),
  auditBackup: z.boolean().optional(),
  auditBackupData: z.boolean().optional(),
  config: nonBlankString("config").optional(),
  serverName: nonBlankString("serverName").optional(),
  serverVersion: nonBlankString("serverVersion").optional(),
  metricsExport: z.literal("prometheus").optional(),
  toolFilter: z.string().optional(),
  allowedIoRoots: z.string().optional(),
  sqlite: z.array(nonBlankString("sqlite path")).optional(),
  sqliteNative: z.array(nonBlankString("sqliteNative path")).optional(),
  csv: z.boolean().optional(),
  spatialite: z.boolean().optional(),
  encryptionKey: z.string().optional(),
  dryRun: z.boolean().optional(),
});

export type StartOptions = z.infer<typeof StartOptionsSchema>;

export function resolveServerConfig(
  rawOptions: unknown,
  fileConfig: McpServerConfigLayer,
  envConfig: McpServerConfigLayer
): McpServerConfig {
  const options = StartOptionsSchema.parse(rawOptions);
  
  const config: Partial<McpServerConfig> = {};

  // Build database array from Commander options
  const databases: DatabaseConfig[] = [];
  
  if (options.sqlite) {
    for (const path of options.sqlite) {
      databases.push({ type: "sqlite", connectionString: path });
    }
  }
  
  if (options.sqliteNative) {
    for (const path of options.sqliteNative) {
      const dbOpts: Record<string, unknown> = { backend: "better-sqlite3" };
      if (options.csv) dbOpts["csv"] = true;
      if (options.spatialite) dbOpts["spatialite"] = true;
      if (options.encryptionKey) dbOpts["encryptionKey"] = options.encryptionKey;
      
      databases.push({ 
        type: "sqlite", 
        connectionString: path, 
        options: dbOpts 
      });
    }
  }

  if (options.transport !== undefined) {
    config.transport = options.transport;
  }
  if (options.port !== undefined) config.port = options.port;
  if (options.serverHost !== undefined) config.host = options.serverHost;
  if (options.stateless === true) config.statelessHttp = true;
  if (options.enableHsts === true) config.enableHSTS = true;
  if (options.authEnforcement === false) config.noAuthEnforcement = true;

  if (options.oauthEnabled === true || options.oauthIssuer !== undefined || options.oauthAudience !== undefined || options.oauthJwksUri !== undefined || options.oauthClockTolerance !== undefined) {
    config.oauth = { enabled: true };
    if (options.oauthIssuer !== undefined) {
      config.oauth.authorizationServerUrl = options.oauthIssuer;
      config.oauth.issuer = options.oauthIssuer;
    }
    if (options.oauthAudience !== undefined) config.oauth.audience = options.oauthAudience;
    if (options.oauthJwksUri !== undefined) config.oauth.jwksUri = options.oauthJwksUri;
    if (options.oauthClockTolerance !== undefined) config.oauth.clockTolerance = options.oauthClockTolerance;
  }

  if (options.serverName !== undefined) config.name = options.serverName;
  if (options.serverVersion !== undefined) config.version = options.serverVersion;
  if (options.toolFilter !== undefined) config.toolFilter = options.toolFilter;
  if (databases.length > 0) config.databases = databases;
  if (options.metricsExport !== undefined) config.metricsExport = options.metricsExport;
  if (options.allowedIoRoots !== undefined) config.allowedIoRoots = parseAllowedIoRoots(options.allowedIoRoots);

  let auditConfig: Partial<AuditConfig> | undefined;
  if (
    options.auditLog !== undefined ||
    options.auditNoRedact !== undefined ||
    options.auditRedact !== undefined ||
    options.auditReads !== undefined ||
    options.auditBackup !== undefined ||
    options.auditBackupData !== undefined
  ) {
    const auditBackup = Boolean(options.auditBackup);
    auditConfig = {
      ...(options.auditLog !== undefined ? {
        enabled: true,
        logPath: options.auditLog,
      } : {}),
      ...(options.auditNoRedact !== undefined ? { redact: !options.auditNoRedact } : {}),
      ...(options.auditRedact !== undefined ? { redact: options.auditRedact } : {}),
      ...(options.auditReads !== undefined ? { auditReads: options.auditReads } : {}),
      ...(auditBackup && {
        backup: {
          enabled: true,
          includeData: Boolean(options.auditBackupData),
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
        },
      }),
    };
  }

  const mergedOauth = (fileConfig.oauth || envConfig.oauth || config.oauth) ? {
    ...(fileConfig.oauth ?? {}),
    ...(envConfig.oauth ?? {}),
    ...(config.oauth ?? {})
  } : undefined;

  const mergedAuditBackup = (fileConfig.audit?.backup || envConfig.audit?.backup || auditConfig?.backup) ? {
    ...(fileConfig.audit?.backup ?? {}),
    ...(envConfig.audit?.backup ?? {}),
    ...(auditConfig?.backup ?? {})
  } : undefined;

  const mergedAudit = (fileConfig.audit || envConfig.audit || auditConfig) ? {
    redact: true,
    auditReads: false,
    maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
    ...(fileConfig.audit ?? {}),
    ...(envConfig.audit ?? {}),
    ...(auditConfig ?? {}),
    ...(mergedAuditBackup ? { backup: mergedAuditBackup } : {})
  } : undefined;

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...config,
    ...(mergedOauth ? { oauth: mergedOauth } : {}),
    ...(mergedAudit ? { audit: mergedAudit } : {}),
    databases: [
      ...(fileConfig.databases ?? []),
      ...(envConfig.databases ?? []),
      ...(config.databases ?? []),
    ],
  };

  return McpServerConfigSchema.parse(merged) as McpServerConfig;
}

/**
 * Returns a deep clone of the configuration with sensitive fields redacted.
 * Useful for --dry-run and config dumping.
 */
export function getSafeConfig<T extends Partial<McpServerConfig>>(config: T): T {
  const safeConfig = structuredClone(config);
  if (typeof safeConfig.authToken === "string") {
    safeConfig.authToken = "***REDACTED***";
  }
  if (safeConfig.oauth && typeof safeConfig.oauth.jwksUri === "string") {
    safeConfig.oauth.jwksUri = "***REDACTED***";
  }
  if (Array.isArray(safeConfig.databases)) {
    for (const db of safeConfig.databases) {
      if (db.options && typeof db.options["encryptionKey"] === "string") {
        db.options["encryptionKey"] = "***REDACTED***";
      }
    }
  }
  return safeConfig;
}
