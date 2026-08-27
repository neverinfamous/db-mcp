import type { Database as BetterSqliteDb } from "better-sqlite3";
import type { DatabaseConfig } from "../../types/index.js";
import { ConfigurationError, ConnectionError } from "../../utils/errors/index.js";
import { ERROR_CODES, type ModuleLogger } from "../../utils/logger/index.js";
import {
  applyCommonPragmas,
  autoEnableWal,
  detectAndSetJsonbSupport,
} from "../sqlite-helpers.js";
import type { SqliteConfig, SqliteOptions } from "../sqlite/types.js";
import { loadCsvExtension, loadSpatialite } from "./extensions.js";
import { SchemaManager } from "../sqlite/schema-manager.js";
import type { NativeSqliteAdapter } from "./native-sqlite-adapter.js";

/**
 * Connect to a SQLite database using better-sqlite3
 */
function isSqliteConfig(cfg: DatabaseConfig): cfg is SqliteConfig {
  return cfg.type === "sqlite";
}

export async function connectNativeDb(
  adapter: NativeSqliteAdapter,
  config: DatabaseConfig,
  log: ModuleLogger,
): Promise<{
  db: BetterSqliteDb;
  schemaManager: SchemaManager;
  sqliteConfig: SqliteConfig;
}> {
  if (!isSqliteConfig(config)) {
    throw new ConfigurationError(
      `Invalid database type: expected 'sqlite', got '${config.type}'`,
      "DB_TYPE_MISMATCH",
    );
  }

  const sqliteConfig = config;

  let db: BetterSqliteDb;

  try {
    // SECURITY: operator-controlled only, never from user input
    const filePath =
      sqliteConfig.filePath ?? sqliteConfig.connectionString ?? ":memory:";

    // Create database connection
    if (sqliteConfig.options?.encryptionKey) {
      // Use SQLCipher driver if encryption key is provided
      const DatabaseDriver = (await import("better-sqlite3-multiple-ciphers"))
        .default;
      db = new DatabaseDriver(filePath, {
        readonly: false,
        fileMustExist: false,
      });

      // Apply the encryption key immediately
      const keyStr = sqliteConfig.options.encryptionKey;
      if (keyStr.toLowerCase().startsWith("x'") && keyStr.endsWith("'")) {
        db.pragma(`key = ${keyStr}`);
      } else {
        const escapedKey = keyStr.replace(/"/g, '""');
        db.pragma(`key = "${escapedKey}"`);
      }

      log.info(`Connected to SQLite database (native encrypted): ${filePath}`, {
        code: "SQLITE_CONNECT_ENCRYPTED",
      });
    } else {
      // Use standard driver
      const DatabaseDriver = (await import("better-sqlite3")).default;
      db = new DatabaseDriver(filePath, {
        readonly: false,
        fileMustExist: false,
      });

      log.info(`Connected to SQLite database (native): ${filePath}`, {
        code: "SQLITE_CONNECT",
      });
    }

    // Apply options
    applyOptions(db, sqliteConfig.options, log);

    autoEnableWal(
      { runPragma: (pragma) => db.pragma(pragma) },
      filePath,
      sqliteConfig.options,
      log,
    );

    // Detect JSONB support based on SQLite version
    detectAndSetJsonbSupport(() => {
      const versionResult = db.prepare("SELECT sqlite_version()").get() as
        | { "sqlite_version()": string }
        | undefined;
      return versionResult?.["sqlite_version()"] ?? "0.0.0";
    }, log);

    if (
      sqliteConfig.initializationSql &&
      Array.isArray(sqliteConfig.initializationSql)
    ) {
      for (const sql of sqliteConfig.initializationSql) {
        db.exec(sql);
      }
      log.info(
        `Executed ${sqliteConfig.initializationSql.length} initialization SQL statements`,
        {
          code: "SQLITE_INIT_SQL",
        },
      );
    }

    // Initialize SchemaManager with the adapter as the executor
    const schemaManager = new SchemaManager(adapter);

    return { db, schemaManager, sqliteConfig };
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`Failed to connect to native SQLite: ${message}`, {
      code: ERROR_CODES.DB.CONNECT_FAILED.full,
    });
    throw new ConnectionError(
      `Native SQLite connection failed: ${message}`,
      "DB_CONNECT_FAILED",
      {
        cause: error instanceof Error ? error : undefined,
      },
    );
  }
}

/**
 * Apply SQLite PRAGMA options and load extensions
 */
function applyOptions(
  db: BetterSqliteDb,
  options: SqliteOptions | undefined,
  log: ModuleLogger,
): void {
  if (!options) return;

  applyCommonPragmas({ runPragma: (pragma) => db.pragma(pragma) }, options);

  // Load native-only extensions
  if (options.spatialite) {
    loadSpatialite(db, log);
  }
  if (options.csv) {
    loadCsvExtension(db, log);
  }
}
