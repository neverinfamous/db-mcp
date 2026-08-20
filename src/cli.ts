#!/usr/bin/env node
/**
 * db-mcp - Command Line Interface
 *
 * Entry point for running the db-mcp server from the command line.
 */

import { createServer, DEFAULT_CONFIG } from "./server/mcp-server.js";
import { logger } from "./utils/logger/index.js";
import type { McpServerConfig } from "./types/index.js";
import { parseArgs } from "./cli/args.js";
import { loadEnvConfig } from "./cli/env.js";
import { loadConfigFile } from "./cli/config-loader.js";

/**
 * Main entry point
 */
async function main(): Promise<void> {
  try {
    // Parse CLI args first to get config path and dump flag
    const { cliConfig, dumpConfig, configPath } = parseArgs();

    // Load config file if specified
    const fileConfig = configPath ? loadConfigFile(configPath) : {};

    // Load configuration from environment
    const envConfig = loadEnvConfig();

    const config: McpServerConfig = {
      ...DEFAULT_CONFIG,
      ...fileConfig,
      ...envConfig,
      ...cliConfig,
      databases: [
        ...(fileConfig.databases ?? []),
        ...(envConfig.databases ?? []),
        ...(cliConfig.databases ?? []),
      ],
    } as McpServerConfig;

    if (dumpConfig) {
      // Redact sensitive values before dumping
      const safeConfig = JSON.parse(JSON.stringify(config)) as unknown;
      if (typeof (safeConfig as { authToken?: unknown }).authToken === "string") {
        (safeConfig as { authToken?: unknown }).authToken = "***REDACTED***";
      }
      if (
        typeof safeConfig === "object" &&
        safeConfig !== null &&
        "oauth" in safeConfig &&
        typeof (safeConfig as { oauth?: unknown }).oauth === "object" &&
        (safeConfig as { oauth?: unknown }).oauth !== null
      ) {
        const oauth = (safeConfig as { oauth?: unknown }).oauth;
        if (oauth && typeof oauth === "object" && "jwksUri" in oauth && typeof (oauth as { jwksUri: unknown }).jwksUri === "string") {
          (oauth as { jwksUri: unknown }).jwksUri = "***REDACTED***";
        }
      }

      process.stdout.write(JSON.stringify(safeConfig, null, 2) + "\n");
      process.exit(0);
    }

    // Security Check: Prevent unauthenticated production access
    if (
      process.env["NODE_ENV"] === "production" &&
      config.transport === "http" &&
      !config.oauth?.enabled &&
      !config.authToken &&
      !config.noAuthEnforcement
    ) {
      logger.error(
        "FATAL SECURITY ERROR: HTTP transport in production requires authentication (--oauth-enabled or --auth-token). If you intend to run without authentication, you must explicitly pass --no-auth-enforcement.",
        { module: "SERVER" },
      );
      process.exit(1);
    }

    // Create server
    const server = createServer(config);

    // Handle shutdown signals
    process.on("SIGINT", () => {
      void server.shutdown().then(() => {
        process.exit(0);
      });
    });

    process.on("SIGTERM", () => {
      void server.shutdown().then(() => {
        process.exit(0);
      });
    });

    // Register database adapters based on config.databases
    const globalEncryptionKey = process.env["DB_ENCRYPTION_KEY"];

    for (const dbConfig of config.databases) {
      if (dbConfig.type === "sqlite") {
        const options = (dbConfig.options ?? {}) as {
          backend?: string;
          encryptionKey?: string;
        };
        if (globalEncryptionKey && !options.encryptionKey) {
          if (options.backend === "better-sqlite3") {
            options.encryptionKey = globalEncryptionKey;
          }
        }
        dbConfig.options = options;

        if (options.encryptionKey && options.backend !== "better-sqlite3") {
          logger.error(
            "FATAL: SQLCipher encryption is only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
            { module: "CLI" },
          );
          process.exit(1);
        }

        if (options.backend === "better-sqlite3") {
          // Use native SQLite adapter with FTS5, window functions, transactions
          const { NativeSqliteAdapter } =
            await import("./adapters/sqlite-native/index.js");
          const adapter = new NativeSqliteAdapter();
          await server.registerAdapter(adapter, dbConfig);
        } else {
          // Use sql.js WASM adapter (default)
          const { SqliteAdapter } = await import("./adapters/sqlite/index.js");
          const adapter = new SqliteAdapter();
          await server.registerAdapter(adapter, dbConfig);
        }
      }
    }

    if (config.databases.length === 0) {
      logger.warning(
        "Warning: No databases configured. Use --sqlite or --sqlite-native, or set SQLITE_DATABASE",
      );
    }

    // Start server
    await server.start();
  } catch (error: unknown) {
    logger.error("Fatal error", {
      error: error instanceof Error ? error : new Error(String(error)),
    });
    process.exit(1);
  }
}

// Run
main().catch((error: unknown) => {
  logger.error("Unhandled fatal error", {
    error: error instanceof Error ? error : new Error(String(error)),
  });
  process.exit(1);
});
