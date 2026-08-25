import type { Command } from "commander";

import type { McpServerConfig } from "../../types/index.js";
import { bootstrapServer } from "../../server/bootstrap.js";
import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { StartOptionsSchema, resolveServerConfig } from "../core/start.js";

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
