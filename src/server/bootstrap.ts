import { createServer, type DbMcpServer } from "./mcp-server.js";
import { ConfigurationError } from "../utils/errors/classes.js";
import { logger } from "../utils/logger/index.js";
import type { DatabaseConfig, McpServerConfig } from "../types/index.js";

async function registerDatabaseConfig(
  server: DbMcpServer,
  dbConfig: DatabaseConfig,
  globalEncryptionKey: string | undefined,
): Promise<void> {
  if (dbConfig.type !== "sqlite") return;

  const dbOpts: Record<string, unknown> = { ...(dbConfig.options ?? {}) };
  const backend =
    typeof dbOpts["backend"] === "string" ? dbOpts["backend"] : undefined;
  const existingKey = dbOpts["encryptionKey"];
  if (
    globalEncryptionKey &&
    (typeof existingKey !== "string" || existingKey === "")
  ) {
    dbOpts["encryptionKey"] = globalEncryptionKey;
  }
  dbConfig.options = dbOpts;

  const encryptionKey = dbOpts["encryptionKey"];
  if (
    typeof encryptionKey === "string" &&
    encryptionKey !== "" &&
    backend !== "better-sqlite3"
  ) {
    throw new Error(
      "FATAL: SQLCipher encryption is only supported with the native better-sqlite3 backend. Use --sqlite-native or specify backend: 'better-sqlite3' in config.",
    );
  }

  if (backend === "better-sqlite3") {
    const { NativeSqliteAdapter } = await import(
      "../adapters/sqlite-native/index.js"
    );
    await server.registerAdapter(new NativeSqliteAdapter(), dbConfig);
  } else {
    const { SqliteAdapter } = await import("../adapters/sqlite/index.js");
    await server.registerAdapter(new SqliteAdapter(), dbConfig);
  }
}

/**
 * Encapsulates the domain logic of instantiating the DbMcpServer,
 * validating server-level constraints, and dynamically loading database adapters.
 * This separates the core domain orchestration from the CLI presentation layer.
 */
export async function bootstrapServer(
  config: McpServerConfig,
): Promise<DbMcpServer> {
  if (
    process.env["NODE_ENV"] === "production" &&
    config.transport === "http" &&
    !config.oauth?.enabled &&
    !config.authToken &&
    !config.noAuthEnforcement
  ) {
    throw new Error(
      "FATAL SECURITY ERROR: HTTP transport in production requires authentication (--oauth-enabled or MCP_AUTH_TOKEN). If you intend to run without authentication, you must explicitly pass --no-auth-enforcement.",
    );
  }

  if (config.databases.length > 1) {
    throw new ConfigurationError(
      `Multiple databases (${String(config.databases.length)}) are not supported on a single db-mcp server instance; configure one database per server or use SQLite ATTACH DATABASE.`,
    );
  }

  const server = createServer(config);
  const globalEncryptionKey = process.env["DB_ENCRYPTION_KEY"];

  try {
    await config.databases.reduce<Promise<void>>(
      async (prevPromise, dbConfig) => {
        await prevPromise;
        await registerDatabaseConfig(server, dbConfig, globalEncryptionKey);
      },
      Promise.resolve(),
    );
  } catch (error: unknown) {
    await server.shutdown().catch(() => undefined);
    throw error;
  }

  if (config.databases.length === 0) {
    logger.warning(
      "Warning: No databases configured. Use --sqlite or --sqlite-native, or set SQLITE_DATABASE",
    );
  }

  return server;
}
