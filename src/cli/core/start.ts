import { z } from "zod";
import { NAME, VERSION } from "../../version.js";
import type {
  McpServerConfig,
  McpServerConfigLayer,
  DatabaseConfig,
  OAuthConfig,
} from "../../types/index.js";

const DEFAULT_SERVER_CONFIG: Partial<McpServerConfig> = {
  name: NAME,
  version: VERSION,
  transport: "stdio",
  databases: [],
};
import { McpServerConfigSchema, type McpServerConfigType } from "../schema.js";
import { parseAllowedIoRoots } from "../../utils/security-utils.js";
import { isRecord } from "../../utils/type-guards.js";
import { redactString } from "../../utils/redaction.js";
import { isSensitiveConfigKey } from "./redaction.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../../audit/types.js";
import type { AuditConfigLayer } from "../../types/server.js";

const nonBlankString = (label: string): z.ZodString =>
  z.string().refine((s) => s.trim().length > 0, `${label} cannot be blank`);

const parseCanonicalInt = (
  label: string,
  min = 1,
  max?: number,
): z.ZodType<number | undefined> =>
  z.unknown().transform((val, ctx): number | undefined => {
    if (val === undefined) return undefined;
    const intRe = min === 0 ? /^(?:0|[1-9]\d*)$/ : /^[1-9]\d*$/;
    let parsed: number;
    if (typeof val === "number") {
      parsed = val;
    } else if (typeof val === "string" && intRe.test(val.trim())) {
      parsed = Number(val.trim());
    } else {
      ctx.addIssue({
        code: "custom",
        message:
          min === 0
            ? `${label} must be a canonical non-negative integer`
            : `${label} must be a canonical positive integer`,
      });
      return z.NEVER;
    }
    if (!Number.isSafeInteger(parsed) || parsed < min || (max !== undefined && parsed > max)) {
      ctx.addIssue({
        code: "custom",
        message:
          max !== undefined
            ? `${label} must be an integer between ${String(min)} and ${String(max)}`
            : `${label} must be an integer >= ${String(min)}`,
      });
      return z.NEVER;
    }
    return parsed;
  });

export const StartOptionsSchema = z.object({
  transport: z.enum(["stdio", "http"]).optional(),
  port: parseCanonicalInt("port", 1, 65535).optional(),
  serverHost: nonBlankString("serverHost").optional(),
  stateless: z.boolean().optional(),
  enableHsts: z.boolean().optional(),
  authEnforcement: z.boolean().optional(),
  oauthEnabled: z.boolean().optional(),
  oauthIssuer: nonBlankString("oauthIssuer").optional(),
  oauthAudience: nonBlankString("oauthAudience").optional(),
  oauthJwksUri: nonBlankString("oauthJwksUri").optional(),
  oauthClockTolerance: parseCanonicalInt("oauthClockTolerance", 0, 86400).optional(),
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
  toolFilter: nonBlankString("toolFilter").optional(),
  allowedIoRoots: nonBlankString("allowedIoRoots").optional(),
  sqlite: z.array(nonBlankString("sqlite path")).optional(),
  sqliteNative: z.array(nonBlankString("sqliteNative path")).optional(),
  csv: z.boolean().optional(),
  spatialite: z.boolean().optional(),
  encryptionKey: nonBlankString("encryptionKey").optional(),
  dryRun: z.boolean().optional(),
});

export type StartOptions = z.infer<typeof StartOptionsSchema>;

function buildCliDatabases(options: StartOptions): DatabaseConfig[] {
  const databases: DatabaseConfig[] = [];
  if (options.sqlite) {
    for (const dbPath of options.sqlite) {
      databases.push({ type: "sqlite", connectionString: dbPath });
    }
  }
  if (options.sqliteNative) {
    for (const dbPath of options.sqliteNative) {
      const dbOpts: Record<string, unknown> = { backend: "better-sqlite3" };
      if (options.csv) dbOpts["csv"] = true;
      if (options.spatialite) dbOpts["spatialite"] = true;
      if (options.encryptionKey) dbOpts["encryptionKey"] = options.encryptionKey;
      databases.push({ type: "sqlite", connectionString: dbPath, options: dbOpts });
    }
  }
  return databases;
}

function buildCliOAuth(options: StartOptions): OAuthConfig | undefined {
  if (
    options.oauthEnabled !== true &&
    options.oauthIssuer === undefined &&
    options.oauthAudience === undefined &&
    options.oauthJwksUri === undefined &&
    options.oauthClockTolerance === undefined
  ) {
    return undefined;
  }
  const oauth: OAuthConfig = { enabled: true };
  if (options.oauthIssuer !== undefined) {
    oauth.authorizationServerUrl = options.oauthIssuer;
    oauth.issuer = options.oauthIssuer;
  }
  if (options.oauthAudience !== undefined) oauth.audience = options.oauthAudience;
  if (options.oauthJwksUri !== undefined) oauth.jwksUri = options.oauthJwksUri;
  if (options.oauthClockTolerance !== undefined) {
    oauth.clockTolerance = options.oauthClockTolerance;
  }
  return oauth;
}

function buildCliAudit(options: StartOptions): AuditConfigLayer | undefined {
  if (
    options.auditLog === undefined &&
    options.auditNoRedact === undefined &&
    options.auditRedact === undefined &&
    options.auditReads === undefined &&
    options.auditBackup === undefined &&
    options.auditBackupData === undefined
  ) {
    return undefined;
  }
  const hasBackupOpts =
    options.auditBackup !== undefined || options.auditBackupData !== undefined;
  return {
    ...(options.auditLog !== undefined && {
      enabled: true,
      logPath: options.auditLog,
    }),
    ...(options.auditNoRedact !== undefined && {
      redact: !options.auditNoRedact,
    }),
    ...(options.auditRedact !== undefined && { redact: options.auditRedact }),
    ...(options.auditReads !== undefined && { auditReads: options.auditReads }),
    ...(hasBackupOpts && {
      backup: {
        ...(options.auditBackup !== undefined && { enabled: options.auditBackup }),
        ...(options.auditBackupData !== undefined && {
          includeData: options.auditBackupData,
        }),
      },
    }),
  };
}

function toExactMcpServerConfig(parsed: McpServerConfigType): McpServerConfig {
  const databases: DatabaseConfig[] = parsed.databases.map((db) => ({
    type: db.type,
    ...(db.connectionString !== undefined && {
      connectionString: db.connectionString,
    }),
    ...(db.options !== undefined && { options: db.options }),
  }));

  const oauth: OAuthConfig | undefined = parsed.oauth
    ? {
        enabled: parsed.oauth.enabled,
        ...(parsed.oauth.authorizationServerUrl !== undefined && {
          authorizationServerUrl: parsed.oauth.authorizationServerUrl,
        }),
        ...(parsed.oauth.tokenEndpoint !== undefined && {
          tokenEndpoint: parsed.oauth.tokenEndpoint,
        }),
        ...(parsed.oauth.jwksUri !== undefined && {
          jwksUri: parsed.oauth.jwksUri,
        }),
        ...(parsed.oauth.audience !== undefined && {
          audience: parsed.oauth.audience,
        }),
        ...(parsed.oauth.issuer !== undefined && { issuer: parsed.oauth.issuer }),
        ...(parsed.oauth.clockTolerance !== undefined && {
          clockTolerance: parsed.oauth.clockTolerance,
        }),
        ...(parsed.oauth.jwksCacheTtl !== undefined && {
          jwksCacheTtl: parsed.oauth.jwksCacheTtl,
        }),
        ...(parsed.oauth.publicPaths !== undefined && {
          publicPaths: parsed.oauth.publicPaths,
        }),
      }
    : undefined;

  return {
    name: parsed.name,
    version: parsed.version,
    transport: parsed.transport,
    databases,
    ...(parsed.port !== undefined && { port: parsed.port }),
    ...(parsed.host !== undefined && { host: parsed.host }),
    ...(oauth !== undefined && { oauth }),
    ...(parsed.authToken !== undefined && { authToken: parsed.authToken }),
    ...(parsed.toolFilter !== undefined && { toolFilter: parsed.toolFilter }),
    ...(parsed.statelessHttp !== undefined && {
      statelessHttp: parsed.statelessHttp,
    }),
    ...(parsed.enableHSTS !== undefined && { enableHSTS: parsed.enableHSTS }),
    ...(parsed.audit !== undefined && { audit: parsed.audit }),
    ...(parsed.noAuthEnforcement !== undefined && {
      noAuthEnforcement: parsed.noAuthEnforcement,
    }),
    ...(parsed.metricsExport !== undefined && {
      metricsExport: parsed.metricsExport,
    }),
    ...(parsed.allowedIoRoots !== undefined && {
      allowedIoRoots: parsed.allowedIoRoots,
    }),
  };
}

interface CliDatabaseOverrides {
  encryptionKey?: string | undefined;
  csv?: boolean | undefined;
  spatialite?: boolean | undefined;
}

function mergeDatabasesWithCliOptions(
  fileDatabases: DatabaseConfig[] | undefined,
  envDatabases: DatabaseConfig[] | undefined,
  cliDatabases: DatabaseConfig[] | undefined,
  overrides: CliDatabaseOverrides,
): DatabaseConfig[] {
  const precedenceDatabases =
    cliDatabases && cliDatabases.length > 0
      ? cliDatabases
      : envDatabases && envDatabases.length > 0
        ? envDatabases
        : (fileDatabases ?? []);
  const merged = precedenceDatabases.map((db) => ({
    ...db,
    ...(db.options ? { options: { ...db.options } } : {}),
  }));

  const wantsNativeOnly =
    overrides.encryptionKey !== undefined ||
    overrides.csv === true ||
    overrides.spatialite === true;
  if (!wantsNativeOnly) return merged;

  let hasNativeSqlite = false;
  for (const db of merged) {
    if (db.type !== "sqlite") continue;
    if (db.options?.["backend"] !== "better-sqlite3") {
      throw new Error(
        "FATAL: --encryption-key, --csv, and --spatialite are only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
      );
    }
    hasNativeSqlite = true;
    db.options = {
      ...db.options,
      ...(overrides.encryptionKey !== undefined && {
        encryptionKey: db.options["encryptionKey"] ?? overrides.encryptionKey,
      }),
      ...(overrides.csv === true && { csv: true }),
      ...(overrides.spatialite === true && { spatialite: true }),
    };
  }
  if (!hasNativeSqlite) {
    throw new Error(
      "FATAL: --encryption-key, --csv, and --spatialite require a native better-sqlite3 database. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
    );
  }
  return merged;
}

function mergeAuditConfig(
  fileAudit: AuditConfigLayer | undefined,
  envAudit: AuditConfigLayer | undefined,
  cliAudit: AuditConfigLayer | undefined,
): Record<string, unknown> | undefined {
  const mergedAuditBackup =
    fileAudit?.backup || envAudit?.backup || cliAudit?.backup
      ? {
          enabled: false,
          includeData: false,
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
          ...(fileAudit?.backup ?? {}),
          ...(envAudit?.backup ?? {}),
          ...(cliAudit?.backup ?? {}),
        }
      : undefined;

  const mergedAudit =
    fileAudit || envAudit || cliAudit
      ? {
          redact: true,
          auditReads: false,
          maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
          ...(fileAudit ?? {}),
          ...(envAudit ?? {}),
          ...(cliAudit ?? {}),
          ...(mergedAuditBackup ? { backup: mergedAuditBackup } : {}),
        }
      : undefined;

  if (mergedAudit?.backup?.enabled === true && mergedAudit.logPath === "stderr") {
    throw new Error(
      "FATAL: --audit-backup requires a file-backed --audit-log path and cannot be used with 'stderr'.",
    );
  }
  return mergedAudit;
}

export function resolveServerConfig(
  rawOptions: unknown,
  fileConfig: McpServerConfigLayer,
  envConfig: McpServerConfigLayer,
): McpServerConfig {
  const options = StartOptionsSchema.parse(rawOptions);
  const databases = buildCliDatabases(options);
  const oauth = buildCliOAuth(options);
  const auditConfig = buildCliAudit(options);

  const config: Partial<McpServerConfig> = {
    ...(options.transport !== undefined && { transport: options.transport }),
    ...(options.port !== undefined && { port: options.port }),
    ...(options.serverHost !== undefined && { host: options.serverHost }),
    ...(options.stateless === true && { statelessHttp: true }),
    ...(options.enableHsts === true && { enableHSTS: true }),
    ...(options.authEnforcement === false && { noAuthEnforcement: true }),
    ...(oauth !== undefined && { oauth }),
    ...(options.serverName !== undefined && { name: options.serverName }),
    ...(options.serverVersion !== undefined && { version: options.serverVersion }),
    ...(options.toolFilter !== undefined && { toolFilter: options.toolFilter }),
    ...(databases.length > 0 && { databases }),
    ...(options.metricsExport !== undefined && {
      metricsExport: options.metricsExport,
    }),
    ...(options.allowedIoRoots !== undefined && {
      allowedIoRoots: parseAllowedIoRoots(options.allowedIoRoots),
    }),
  };

  const mergedOauth =
    fileConfig.oauth || envConfig.oauth || config.oauth
      ? {
          enabled: false,
          ...(fileConfig.oauth ?? {}),
          ...(envConfig.oauth ?? {}),
          ...(config.oauth ?? {}),
        }
      : undefined;

  const mergedAudit = mergeAuditConfig(fileConfig.audit, envConfig.audit, auditConfig);

  const rawDatabases = mergeDatabasesWithCliOptions(
    fileConfig.databases,
    envConfig.databases,
    config.databases,
    {
      encryptionKey: options.encryptionKey,
      csv: options.csv,
      spatialite: options.spatialite,
    },
  );

  const merged = {
    ...DEFAULT_SERVER_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...config,
    ...(mergedOauth ? { oauth: mergedOauth } : {}),
    ...(mergedAudit ? { audit: mergedAudit } : {}),
    databases: rawDatabases,
  };

  return toExactMcpServerConfig(McpServerConfigSchema.parse(merged));
}

function redactSensitiveOptionsValue(
  value: unknown,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return value;
    seen.add(value);
    try {
      return value.map((item) => redactSensitiveOptionsValue(item, seen));
    } finally {
      seen.delete(value);
    }
  }
  if (isRecord(value)) {
    redactSensitiveOptionsRecord(value, seen);
  }
  return value;
}

function redactSensitiveOptionsRecord(
  record: Record<string, unknown>,
  seen: WeakSet<object>,
): void {
  if (seen.has(record)) return;
  seen.add(record);
  try {
    for (const [key, value] of Object.entries(record)) {
      if (isSensitiveConfigKey(key) && value !== undefined && value !== null) {
        record[key] = "***REDACTED***";
      } else if (typeof value === "string") {
        record[key] = redactString(value);
      } else if (Array.isArray(value)) {
        record[key] = redactSensitiveOptionsValue(value, seen);
      } else if (isRecord(value)) {
        redactSensitiveOptionsRecord(value, seen);
      }
    }
  } finally {
    seen.delete(record);
  }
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
  if (safeConfig.oauth) {
    if (typeof safeConfig.oauth.jwksUri === "string") {
      safeConfig.oauth.jwksUri = "***REDACTED***";
    }
    if (typeof safeConfig.oauth.authorizationServerUrl === "string") {
      safeConfig.oauth.authorizationServerUrl = redactString(
        safeConfig.oauth.authorizationServerUrl,
      );
    }
    if (typeof safeConfig.oauth.tokenEndpoint === "string") {
      safeConfig.oauth.tokenEndpoint = redactString(
        safeConfig.oauth.tokenEndpoint,
      );
    }
    if (typeof safeConfig.oauth.issuer === "string") {
      safeConfig.oauth.issuer = redactString(safeConfig.oauth.issuer);
    }
  }
  if (Array.isArray(safeConfig.databases)) {
    const seen = new WeakSet();
    for (const db of safeConfig.databases) {
      if (typeof db.connectionString === "string") {
        db.connectionString = redactString(db.connectionString);
      }
      if (isRecord(db.options)) {
        redactSensitiveOptionsRecord(db.options, seen);
      }
    }
  }
  return safeConfig;
}
