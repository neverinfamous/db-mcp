import { cosmiconfigSync } from "cosmiconfig";
import { z } from "zod";
import type {
  DatabaseConfig,
  McpServerConfigLayer,
  OAuthConfig,
} from "../types/index.js";
import type { AuditConfig } from "../audit/types.js";
import { isRecord } from "../utils/type-guards.js";
import {
  AuditConfigSchema,
  DatabaseConfigSchema,
  McpServerConfigSchema,
  OAuthConfigSchema,
} from "./schema.js";
import path from "node:path";

const PartialOAuthConfigSchema = OAuthConfigSchema.partial();
const PartialAuditConfigSchema = AuditConfigSchema.partial();

const FileConfigLayerSchema = McpServerConfigSchema.omit({
  audit: true,
  oauth: true,
  databases: true,
})
  .extend({
    databases: z.array(DatabaseConfigSchema).optional(),
    oauth: PartialOAuthConfigSchema.optional(),
    audit: PartialAuditConfigSchema.optional(),
  })
  .partial()
  .loose();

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

function toExactPartialAudit(
  audit: z.infer<typeof PartialAuditConfigSchema>,
): Partial<AuditConfig> {
  return {
    ...(audit.enabled !== undefined && { enabled: audit.enabled }),
    ...(audit.logPath !== undefined && { logPath: audit.logPath }),
    ...(audit.redact !== undefined && { redact: audit.redact }),
    ...(audit.auditReads !== undefined && { auditReads: audit.auditReads }),
    ...(audit.maxSizeBytes !== undefined && { maxSizeBytes: audit.maxSizeBytes }),
    ...(audit.backup !== undefined && { backup: audit.backup }),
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

/**
 * Load configuration from file (auto-discovered or explicit)
 */
export function loadConfigFile(
  configPath?: string,
): McpServerConfigLayer | null {
  if (configPath?.trim() === "") {
    throw new Error("Configuration file path cannot be blank.");
  }
  if (
    configPath !== undefined &&
    !SAFE_CONFIG_EXTENSIONS.has(path.extname(configPath).toLowerCase())
  ) {
    throw new Error(
      `Unsupported configuration file format '${configPath}'. Only .json, .yaml, and .yml configuration files are allowed.`,
    );
  }
  try {
    const explorer = cosmiconfigSync("db-mcp", {
      searchPlaces: SAFE_CONFIG_SEARCH_PLACES,
    });
    const result = configPath
      ? explorer.load(configPath)
      : explorer.search();

    if (result && !result.isEmpty && isRecord(result.config)) {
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
