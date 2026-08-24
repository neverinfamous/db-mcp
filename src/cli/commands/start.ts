import type { Command } from "commander";
import pc from "picocolors";
import { z, ZodError } from "zod";
import { createServer, DEFAULT_CONFIG } from "../../server/mcp-server.js";
import { logger, type LogLevel } from "../../utils/logger/index.js";
import type { McpServerConfig, DatabaseConfig } from "../../types/index.js";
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
  json: z.boolean().optional(),
  name: z.string().optional(),
  version: z.string().optional(),
  metricsExport: z.string().optional(),
  toolFilter: z.string().optional(),
  allowedIoRoots: z.string().optional(),
});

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
    .option("--json", "Alias for --dump-config (print resolved configuration and exit)")
    .option("--name <name>", "Server name")
    .option("--version <version>", "Server version")
    .option("--metrics-export <type>", "Export metrics at HTTP /metrics")
    .option("--tool-filter <filter>", "Tool filter string")
    .action(async (rawOptions: unknown, command: Command) => {
      try {
        const options = StartOptionsSchema.parse(rawOptions);
        const config: Partial<McpServerConfig> = {};
        const globalOpts = command.parent?.opts() ?? {};

        if (globalOpts["debug"] === true) {
          logger.setLevel("debug");
        } else if (globalOpts["verbose"] === true) {
          logger.setLevel("info");
        } else if (typeof globalOpts["logLevel"] === "string") {
          logger.setLevel(globalOpts["logLevel"] as LogLevel);
        }

        // Reconstruct database array from process.argv to preserve exact interleaving
        const databases: DatabaseConfig[] = [];
        const args = process.argv;
        for (let i = 0; i < args.length; i++) {
          const arg = args[i];
          if (!arg) continue;
          
          if (arg === '--sqlite' || arg.startsWith('--sqlite=')) {
            const val = arg.includes('=') ? arg.split('=')[1] : args[++i];
            if (val) databases.push({ type: "sqlite", connectionString: val });
          } else if (arg === '--sqlite-native' || arg.startsWith('--sqlite-native=')) {
            const val = arg.includes('=') ? arg.split('=')[1] : args[++i];
            if (val) databases.push({ type: "sqlite", connectionString: val, options: { backend: "better-sqlite3" } });
          } else if (arg === '--csv') {
            const lastDb = databases[databases.length - 1];
            if (lastDb?.options && "backend" in lastDb.options) {
              (lastDb.options)["csv"] = true;
            }
          } else if (arg === '--spatialite') {
            const lastDb = databases[databases.length - 1];
            if (lastDb?.options && "backend" in lastDb.options) {
              (lastDb.options)["spatialite"] = true;
            }
          } else if (arg === '--encryption-key' || arg.startsWith('--encryption-key=')) {
            const val = arg.includes('=') ? arg.split('=')[1] : args[++i];
            const lastDb = databases[databases.length - 1];
            if (lastDb?.options && "backend" in lastDb.options && val !== undefined) {
              (lastDb.options)["encryptionKey"] = val;
            } else if (val === undefined) {
              // Missing value
            } else {
              console.error(pc.red("Error: --encryption-key must be specified after --sqlite-native"));
              process.exit(1);
            }
          }
        }

        if (options.transport === "stdio" || options.transport === "http" || options.transport === "sse") {
          config.transport = options.transport;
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
        if (options.metricsExport === "prometheus") config.metricsExport = "prometheus";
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

        const fileConfig = loadConfigFile(options.config);
        const envConfig = loadEnvConfig();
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

        let parsedConfig: McpServerConfig;
        try {
          parsedConfig = McpServerConfigSchema.parse(merged) as unknown as McpServerConfig;
        } catch (error) {
          if (error instanceof ZodError) {
            console.error(pc.red("Configuration Error:"));
            error.issues.forEach(issue => {
              const path = issue.path.join(".");
              console.error(pc.red(`  - ${path ? `'${path}': ` : ""}${issue.message}`));
            });
          } else if (error instanceof Error) {
            console.error(pc.red(`Configuration Error: ${error.message}`));
          }
          process.exit(4);
        }

        if (options.dumpConfig || options.json) {
          const safeConfig: McpServerConfig = structuredClone(parsedConfig);
          if (typeof safeConfig.authToken === "string") {
            safeConfig.authToken = "***REDACTED***";
          }
          if (safeConfig.oauth && typeof safeConfig.oauth.jwksUri === "string") {
            safeConfig.oauth.jwksUri = "***REDACTED***";
          }
          process.stdout.write(JSON.stringify(safeConfig, null, 2) + "\n");
          process.exit(0);
        }

        if (
          process.env["NODE_ENV"] === "production" &&
          parsedConfig.transport === "http" &&
          !parsedConfig.oauth?.enabled &&
          !parsedConfig.authToken &&
          !parsedConfig.noAuthEnforcement
        ) {
          logger.error(
            "FATAL SECURITY ERROR: HTTP transport in production requires authentication (--oauth-enabled or --auth-token). If you intend to run without authentication, you must explicitly pass --no-auth-enforcement.",
            { module: "SERVER" },
          );
          process.exit(2);
        }

        const server = createServer(parsedConfig);

        process.on("SIGINT", () => {
          void server.shutdown().then(() => { process.exit(0); });
        });
        process.on("SIGTERM", () => {
          void server.shutdown().then(() => { process.exit(0); });
        });

        const globalEncryptionKey = process.env["DB_ENCRYPTION_KEY"];
        for (const dbConfig of parsedConfig.databases) {
          if (dbConfig.type === "sqlite") {
            const dbOpts = (dbConfig.options ?? {}) as { backend?: string; encryptionKey?: string; };
            if (globalEncryptionKey && !dbOpts.encryptionKey && dbOpts.backend === "better-sqlite3") {
              dbOpts.encryptionKey = globalEncryptionKey;
            }
            dbConfig.options = dbOpts;

            if (dbOpts.encryptionKey && dbOpts.backend !== "better-sqlite3") {
              logger.error(
                "FATAL: SQLCipher encryption is only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
                { module: "CLI" },
              );
              process.exit(4);
            }

            if (dbOpts.backend === "better-sqlite3") {
              const { NativeSqliteAdapter } = await import("../../adapters/sqlite-native/index.js");
              await server.registerAdapter(new NativeSqliteAdapter(), dbConfig);
            } else {
              const { SqliteAdapter } = await import("../../adapters/sqlite/index.js");
              await server.registerAdapter(new SqliteAdapter(), dbConfig);
            }
          }
        }

        if (parsedConfig.databases.length === 0) {
          logger.warning("Warning: No databases configured. Use --sqlite or --sqlite-native, or set SQLITE_DATABASE");
        }

        await server.start();
      } catch (error: unknown) {
        logger.error("Fatal error", { error: error instanceof Error ? error : new Error(String(error)) });
        process.exit(1);
      }
    });
}
