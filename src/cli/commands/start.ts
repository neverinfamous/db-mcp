import type { Command } from "commander";

import { ExitCode } from "../constants.js";
import { outputJson, handleCliError, getEnvironmentState } from "../utils.js";
import { loadEnvConfig } from "../env.js";
import { loadConfigFile } from "../config-loader.js";
import { StartOptionsSchema, resolveServerConfig, getSafeConfig } from "../core/start.js";

async function executeStartAction(
  rawOptions: unknown,
  command: Command,
): Promise<void> {
  const { isJson } = getEnvironmentState(command);

  try {
    const parsedOptions = StartOptionsSchema.parse(rawOptions);
    const fileConfig = loadConfigFile(parsedOptions.config) ?? {};
    const envConfig = loadEnvConfig();
    const parsedConfig = resolveServerConfig(rawOptions, fileConfig, envConfig);

    if (parsedOptions.dryRun) {
      const safeConfig = getSafeConfig(parsedConfig);

      if (isJson) {
        outputJson({ success: true, dryRun: true, config: safeConfig });
      } else {
        process.stdout.write(JSON.stringify(safeConfig, null, 2) + "\n");
      }
      process.exit(ExitCode.SUCCESS);
    }

    if (
      parsedConfig.transport === "http" &&
      parsedConfig.allowedIoRoots === undefined
    ) {
      throw new Error(
        "FATAL: Refusing to bind HTTP transport without explicit ALLOWED_IO_ROOTS. You MUST specify --allowed-io-roots (or ALLOWED_IO_ROOTS env var) to prevent ambient filesystem authority.",
      );
    }

    const { bootstrapServer } = await import("../../server/bootstrap.js");
    const server = await bootstrapServer(parsedConfig);

    const handleShutdown = (): void => {
      process.off("SIGINT", handleShutdown);
      process.off("SIGTERM", handleShutdown);
      process.stdin.off("end", handleShutdown);
      process.stdin.off("close", handleShutdown);
      void server
        .shutdown()
        .then(() => {
          process.exit(ExitCode.SUCCESS);
        })
        .catch((err: unknown) => {
          handleCliError(err, isJson);
        });
    };

    process.on("SIGINT", handleShutdown);
    process.on("SIGTERM", handleShutdown);
    if (parsedConfig.transport === "stdio") {
      process.stdin.once("end", handleShutdown);
      process.stdin.once("close", handleShutdown);
    }

    try {
      await server.start();
    } catch (error: unknown) {
      process.off("SIGINT", handleShutdown);
      process.off("SIGTERM", handleShutdown);
      process.stdin.off("end", handleShutdown);
      process.stdin.off("close", handleShutdown);
      await server.shutdown().catch(() => undefined);
      throw error;
    }

    if (isJson && parsedConfig.transport !== "stdio") {
      outputJson({
        success: true,
        status: "started",
        transport: parsedConfig.transport,
        port: parsedConfig.port ?? 3000,
      });
    }
  } catch (error) {
    handleCliError(error, isJson);
  }
}

export function registerStartCommand(program: Command): void {
  program
    .command("start", { isDefault: true })
    .description("Start the db-mcp server (default command)")
    // Transport Options
    .option("-t, --transport <type>", "Transport type: stdio (default), http (Streamable HTTP)")
    .option("-p, --port <port>", "HTTP port (default: 3000; stdio /metrics default: 3105)")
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
    .option("--audit-log <path>", "Enable audit logging (SQLite SystemDb path, or \"stderr\")")
    .option("--audit-redact", "Redact tool arguments in audit entries (default)")
    .option("--audit-no-redact", "Include tool arguments in audit entries")
    .option("--audit-reads", "Also log read-scoped tool invocations")
    .option("--audit-backup", "Enable pre-mutation DDL snapshots")
    .option("--audit-backup-data", "Include sample data rows in snapshots")
    // Security Options
    .option("--allowed-io-roots <paths>", "Allowlisted filesystem roots for IO operations")
    // Server Options
    .option("-c, --config <path>", "Load configuration from YAML/JSON file")
    .option("--server-name <name>", "Server name")
    .option("--server-version <version>", "Server version")
    .option("--metrics-export <type>", "Export metrics at HTTP /metrics (stdio defaults to 127.0.0.1:3105)")
    .option("--tool-filter <filter>", "Tool filter string")
    .option("--dry-run", "Preview resolved configuration without starting")
    .action(executeStartAction);
}
