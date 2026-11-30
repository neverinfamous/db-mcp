import { cosmiconfigSync } from "cosmiconfig";
import yaml from "yaml";
import { z } from "zod";
import type {
  AuditConfigLayer,
  DatabaseConfig,
  McpServerConfigLayer,
  OAuthConfig,
} from "../types/index.js";
import { isRecord } from "../utils/type-guards.js";
import {
  AuditConfigSchema,
  BackupConfigSchema,
  DatabaseConfigSchema,
  McpServerConfigSchema,
  OAuthConfigSchema,
} from "./schema.js";
import path from "node:path";
import fsSync from "node:fs";

const PartialOAuthConfigSchema = OAuthConfigSchema.partial().strict();
const PartialAuditConfigSchema = AuditConfigSchema.omit({ backup: true })
  .extend({
    backup: BackupConfigSchema.partial().strict().optional(),
  })
  .partial()
  .strict();

const FileConfigLayerSchema = McpServerConfigSchema.omit({
  audit: true,
  oauth: true,
  databases: true,
})
  .extend({
    $schema: z.string().optional(),
    databases: z.array(DatabaseConfigSchema).optional(),
    oauth: PartialOAuthConfigSchema.optional(),
    audit: PartialAuditConfigSchema.optional(),
  })
  .partial()
  .strict();

function toExactDatabase(
  db: z.infer<typeof DatabaseConfigSchema>,
  configDir: string,
): DatabaseConfig {
  let connectionString = db.connectionString;
  if (
    connectionString &&
    connectionString !== ":memory:" &&
    !path.isAbsolute(connectionString)
  ) {
    connectionString = path.resolve(configDir, connectionString);
  }
  return {
    type: db.type,
    ...(connectionString !== undefined && { connectionString }),
    ...(db.options !== undefined && { options: db.options }),
  };
}

function toExactPartialOAuth(
  oauth: z.infer<typeof PartialOAuthConfigSchema>,
): Partial<OAuthConfig> {
  return {
    ...(oauth.enabled !== undefined && { enabled: oauth.enabled }),
    ...(oauth.authorizationServerUrl !== undefined && {
      authorizationServerUrl: oauth.authorizationServerUrl,
    }),
    ...(oauth.tokenEndpoint !== undefined && {
      tokenEndpoint: oauth.tokenEndpoint,
    }),
    ...(oauth.jwksUri !== undefined && { jwksUri: oauth.jwksUri }),
    ...(oauth.audience !== undefined && { audience: oauth.audience }),
    ...(oauth.issuer !== undefined && { issuer: oauth.issuer }),
    ...(oauth.clockTolerance !== undefined && {
      clockTolerance: oauth.clockTolerance,
    }),
    ...(oauth.jwksCacheTtl !== undefined && { jwksCacheTtl: oauth.jwksCacheTtl }),
    ...(oauth.publicPaths !== undefined && { publicPaths: oauth.publicPaths }),
  };
}

function toExactPartialBackup(
  backup: NonNullable<z.infer<typeof PartialAuditConfigSchema>["backup"]>,
): NonNullable<AuditConfigLayer["backup"]> {
  return {
    ...(backup.enabled !== undefined && { enabled: backup.enabled }),
    ...(backup.includeData !== undefined && { includeData: backup.includeData }),
    ...(backup.maxAgeDays !== undefined && { maxAgeDays: backup.maxAgeDays }),
    ...(backup.maxCount !== undefined && { maxCount: backup.maxCount }),
    ...(backup.maxDataSizeBytes !== undefined && {
      maxDataSizeBytes: backup.maxDataSizeBytes,
    }),
  };
}

function toExactPartialAudit(
  audit: z.infer<typeof PartialAuditConfigSchema>,
): AuditConfigLayer {
  return {
    ...(audit.enabled !== undefined && { enabled: audit.enabled }),
    ...(audit.logPath !== undefined && { logPath: audit.logPath }),
    ...(audit.redact !== undefined && { redact: audit.redact }),
    ...(audit.auditReads !== undefined && { auditReads: audit.auditReads }),
    ...(audit.maxSizeBytes !== undefined && { maxSizeBytes: audit.maxSizeBytes }),
    ...(audit.backup !== undefined && {
      backup: toExactPartialBackup(audit.backup),
    }),
  };
}

const SAFE_CONFIG_SEARCH_PLACES = [
  "package.json",
  ".db-mcprc.json",
  ".db-mcprc.yaml",
  ".db-mcprc.yml",
  "db-mcp.config.json",
  "db-mcp.config.yaml",
  "db-mcp.config.yml",
];

const SAFE_CONFIG_EXTENSIONS = new Set([".json", ".yaml", ".yml"]);

function assertSafeReadableConfigPath(targetPath: string): void {
  if (!SAFE_CONFIG_EXTENSIONS.has(path.extname(targetPath).toLowerCase())) {
    throw new Error(
      `Unsupported configuration file format '${targetPath}'. Only .json, .yaml, and .yml configuration files are allowed.`,
    );
  }
  const lstat = fsSync.lstatSync(targetPath, { throwIfNoEntry: false });
  if (lstat?.isSymbolicLink()) {
    throw new Error(
      `Refusing to load configuration through symbolic link '${targetPath}'`,
    );
  }
  if (lstat !== undefined) {
    const realTarget = fsSync.realpathSync(targetPath);
    if (!SAFE_CONFIG_EXTENSIONS.has(path.extname(realTarget).toLowerCase())) {
      throw new Error(
        `Unsupported resolved configuration file format '${realTarget}'. Only .json, .yaml, and .yml configuration files are allowed.`,
      );
    }
  }
}

function parseSafeJsonConfig(filepath: string, content: string): unknown {
  assertSafeReadableConfigPath(filepath);
  return JSON.parse(content);
}

function parseSafeYamlConfig(filepath: string, content: string): unknown {
  assertSafeReadableConfigPath(filepath);
  const parsed: unknown = yaml.parse(content);
  return parsed;
}

/**
 * Load configuration from file (auto-discovered or explicit)
 */
export function loadConfigFile(
  configPath?: string,
): McpServerConfigLayer | null {
  if (configPath?.trim() === "") {
    throw new Error("Configuration file path cannot be blank.");
  }
  if (configPath !== undefined) {
    assertSafeReadableConfigPath(configPath);
  }
  try {
    const explorer = cosmiconfigSync("db-mcp", {
      searchPlaces: SAFE_CONFIG_SEARCH_PLACES,
      loaders: {
        ".json": parseSafeJsonConfig,
        ".yaml": parseSafeYamlConfig,
        ".yml": parseSafeYamlConfig,
      },
    });
    const result = configPath
      ? explorer.load(configPath)
      : explorer.search();
    if (result?.filepath) {
      assertSafeReadableConfigPath(result.filepath);
    }

    if (result && !result.isEmpty) {
      if (!isRecord(result.config)) {
        throw new Error("Configuration file must contain a JSON/YAML object");
      }
      const parsed = FileConfigLayerSchema.parse(result.config);
      const configDir = path.dirname(result.filepath);

      return {
        ...(parsed.name !== undefined && { name: parsed.name }),
        ...(parsed.version !== undefined && { version: parsed.version }),
        ...(parsed.transport !== undefined && { transport: parsed.transport }),
        ...(parsed.port !== undefined && { port: parsed.port }),
        ...(parsed.host !== undefined && { host: parsed.host }),
        ...(parsed.databases !== undefined && {
          databases: parsed.databases.map((db) => toExactDatabase(db, configDir)),
        }),
        ...(parsed.oauth !== undefined && {
          oauth: toExactPartialOAuth(parsed.oauth),
        }),
        ...(parsed.authToken !== undefined && { authToken: parsed.authToken }),
        ...(parsed.toolFilter !== undefined && {
          toolFilter: parsed.toolFilter,
        }),
        ...(parsed.statelessHttp !== undefined && {
          statelessHttp: parsed.statelessHttp,
        }),
        ...(parsed.enableHSTS !== undefined && {
          enableHSTS: parsed.enableHSTS,
        }),
        ...(parsed.audit !== undefined && {
          audit: toExactPartialAudit(parsed.audit),
        }),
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
    return null;
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Failed to load config file${configPath ? `: ${configPath}` : ""}. Details: ${msg}`,
      { cause: error },
    );
  }
}
