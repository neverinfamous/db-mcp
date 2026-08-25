import type { Command } from "commander";

import { z } from "zod";
import { DEFAULT_CONFIG } from "../../server/mcp-server.js";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
import { bootstrapServer } from "../../server/bootstrap.js";
import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { McpServerConfigSchema } from "../schema.js";
import { parseAllowedIoRoots } from "../../utils/security-utils.js";
import {
  DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
  DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
  DEFAULT_AUDIT_BACKUP_MAX_COUNT,
} from "../../audit/types.js";

const StartOptionsSchema = z.object({
  transport: z.string().optional(),
  port: z.string().optional(),
  serverHost: z.string().optional(),
  stateless: z.boolean().optional(),
  enableHsts: z.boolean().optional(),
  authEnforcement: z.boolean().optional(),
  oauthEnabled: z.boolean().optional(),
  oauthIssuer: z.string().optional(),
  oauthAudience: z.string().optional(),
  oauthJwksUri: z.string().optional(),
  oauthClockTolerance: z.string().optional(),
  auditLog: z.string().optional(),
  auditRedact: z.boolean().optional(),
  auditNoRedact: z.boolean().optional(),
  auditReads: z.boolean().optional(),
  auditBackup: z.boolean().optional(),
  auditBackupData: z.boolean().optional(),
  config: z.string().optional(),
  dumpConfig: z.boolean().optional(),
  dryRun: z.boolean().optional(),
  name: z.string().optional(),
  version: z.string().optional(),
  metricsExport: z.string().optional(),
  toolFilter: z.string().optional(),
  allowedIoRoots: z.string().optional(),
  sqlite: z.array(z.string()).optional(),
  sqliteNative: z.array(z.string()).optional(),
  csv: z.boolean().optional(),
  spatialite: z.boolean().optional(),
  encryptionKey: z.string().optional(),
});

export function resolveServerConfig(
  rawOptions: unknown,
  fileConfig: Partial<McpServerConfig>,
  envConfig: Partial<McpServerConfig>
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
    config.transport = options.transport as "stdio" | "http" | "sse";
  }
  if (options.port !== undefined) config.port = parseInt(options.port, 10);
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
    if (options.oauthClockTolerance !== undefined) config.oauth.clockTolerance = parseInt(options.oauthClockTolerance, 10);
  }

  if (options.name !== undefined) config.name = options.name;
  if (options.version !== undefined) config.version = options.version;
  if (options.toolFilter !== undefined) config.toolFilter = options.toolFilter;
  if (databases.length > 0) config.databases = databases;
  if (options.metricsExport !== undefined) config.metricsExport = options.metricsExport as "prometheus";
  if (options.allowedIoRoots !== undefined) config.allowedIoRoots = parseAllowedIoRoots(options.allowedIoRoots);

  if (options.auditLog !== undefined) {
    const auditBackup = options.auditBackup === true;
    config.audit = {
      enabled: true,
      logPath: options.auditLog,
      redact: options.auditNoRedact !== true,
      auditReads: options.auditReads === true,
      maxSizeBytes: DEFAULT_AUDIT_LOG_MAX_SIZE_BYTES,
      ...(auditBackup && {
        backup: {
          enabled: true,
          includeData: options.auditBackupData === true,
          maxAgeDays: DEFAULT_AUDIT_BACKUP_MAX_AGE_DAYS,
          maxCount: DEFAULT_AUDIT_BACKUP_MAX_COUNT,
          maxDataSizeBytes: DEFAULT_AUDIT_BACKUP_MAX_DATA_SIZE_BYTES,
        },
      }),
    };
  }

  const merged = {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...envConfig,
    ...config,
    databases: [
      ...(fileConfig.databases ?? []),
      ...(envConfig.databases ?? []),
      ...(config.databases ?? []),
    ],
  };

  return McpServerConfigSchema.parse(merged) as McpServerConfig;
}

export function registerStartCommand(program: Command): void {
  program
    .command("start", { isDefault: true })
    .description("Start the db-mcp server (default command)")
    // Transport Options
    .option("-t, --transport <type>", "Transport type: stdio (default), http, sse")
    .option("-p, --port <port>", "HTTP port (default: 3000)")
    .option("--server-host <host>", "Host/IP to bind to (default: 127.0.0.1)")
    .option("--stateless", "Use stateless HTTP mode")
    .option("--enable-hsts", "Enable HSTS header")
    // Authentication Options
    .option("--no-auth-enforcement", "Explicitly bypass auth enforcement for HTTP")
    .option("-o, --oauth-enabled", "Enable OAuth 2.1 authentication")
    .option("--oauth-issuer <url>", "Authorization server URL (issuer)")
    .option("--oauth-audience <aud>", "Expected token audience")
    .option("--oauth-jwks-uri <url>", "JWKS URI")
    .option("--oauth-clock-tolerance <seconds>", "Clock tolerance in seconds")
    // Database Options
    .option("--sqlite <path>", "Add SQLite database (WASM/sql.js)", (v, prev: string[]) => prev.concat([v]), [])
    .option("--sqlite-native <path>", "Add SQLite database (native/better-sqlite3)", (v, prev: string[]) => prev.concat([v]), [])
    .option("--csv", "Load CSV extension for CSV virtual tables")
    .option("--spatialite", "Load SpatiaLite extension for GIS capabilities")
    .option("--encryption-key <key>", "Set SQLCipher encryption key for the database")
    // Audit Options
    .option("--audit-log <path>", "Enable audit logging (JSONL file path, or \"stderr\")")
    .option("--audit-redact", "Redact tool arguments in audit entries (default)")
    .option("--audit-no-redact", "Include tool arguments in audit entries")
    .option("--audit-reads", "Also log read-scoped tool invocations")
    .option("--audit-backup", "Enable pre-mutation DDL snapshots")
    .option("--audit-backup-data", "Include sample data rows in snapshots")
    // Security Options
    .option("--allowed-io-roots <paths>", "Allowlisted filesystem roots for IO operations")
    // Server Options
    .option("-c, --config <path>", "Load configuration from YAML/JSON file")
    .option("--dump-config", "Print the resolved configuration and exit")
    .option("--dry-run", "Alias for --dump-config (print resolved configuration and exit)")
    .option("--name <name>", "Server name")
    .option("--version <version>", "Server version")
    .option("--metrics-export <type>", "Export metrics at HTTP /metrics")
    .option("--tool-filter <filter>", "Tool filter string")
    .action(async (rawOptions: unknown, command: Command) => {
      const { isJson } = getEnvironmentState(command);
      
      let parsedOptions;
      try {
        parsedOptions = StartOptionsSchema.parse(rawOptions);
      } catch (error) {
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return;
      }
      
      const fileConfig = loadConfigFile(parsedOptions.config) ?? {};
      const envConfig = loadEnvConfig();
      
      let parsedConfig: McpServerConfig;
      try {
        parsedConfig = resolveServerConfig(rawOptions, fileConfig, envConfig);
      } catch (error) {
        handleCliError(error, isJson, ExitCode.VALIDATION);
        return; // handleCliError calls process.exit, but TS doesn't strictly know if it throws
      }

      if (parsedOptions.dumpConfig || parsedOptions.dryRun) {
        const safeConfig: McpServerConfig = structuredClone(parsedConfig);
        if (typeof safeConfig.authToken === "string") {
          safeConfig.authToken = "***REDACTED***";
        }
        if (safeConfig.oauth && typeof safeConfig.oauth.jwksUri === "string") {
          safeConfig.oauth.jwksUri = "***REDACTED***";
        }
        outputJson(safeConfig);
        process.exit(ExitCode.SUCCESS);
      }

      try {
        const server = await bootstrapServer(parsedConfig);

        process.on("SIGINT", () => {
          void server.shutdown().then(() => { process.exit(ExitCode.SUCCESS); });
        });
        process.on("SIGTERM", () => {
          void server.shutdown().then(() => { process.exit(ExitCode.SUCCESS); });
        });

        await server.start();
        
        if (isJson && parsedConfig.transport !== "stdio") {
          outputJson({
            success: true,
            status: "started",
            transport: parsedConfig.transport,
            port: parsedConfig.port
          });
        }
      } catch (error) {
        handleCliError(error, isJson, ExitCode.ERROR);
      }
    });
}
