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
import { redactString } from "../../utils/redaction.js";

interface SqliteVersionRow {
  "sqlite_version()": string;
}

/**
 * Connect to a SQLite database using better-sqlite3
 */
function isSqliteConfig(cfg: DatabaseConfig): cfg is SqliteConfig {
  return cfg.type === "sqlite";
}

function closeNativeDbSafely(db: BetterSqliteDb | undefined): void {
  if (db === undefined) return;
  try {
    db.close();
  } catch {
    // Best-effort cleanup of partially initialized handle
  }
}

function sanitizeNativeError(
  error: unknown,
  encryptionKey: string | undefined,
): string {
  let rawMsg = error instanceof Error ? error.message : String(error);
  if (encryptionKey !== undefined && encryptionKey !== "") {
    const escapedKey = encryptionKey.replace(/"/g, '""');
    rawMsg = rawMsg
      .replaceAll(escapedKey, "[REDACTED]")
      .replaceAll(encryptionKey, "[REDACTED]");
  }
  return redactString(rawMsg);
}

async function openNativeDatabase(
  sqliteConfig: SqliteConfig,
  filePath: string,
  log: ModuleLogger,
): Promise<BetterSqliteDb> {
  const encryptionKey =
    sqliteConfig.options?.encryptionKey ?? sqliteConfig.encryptionKey;
  if (encryptionKey === undefined || encryptionKey === "") {
    const DatabaseDriver = (await import("better-sqlite3")).default;
    const db = new DatabaseDriver(filePath, {
      readonly: false,
      fileMustExist: false,
    });
    log.info(
      `Connected to SQLite database (native): ${redactString(filePath)}`,
      {
        code: "SQLITE_CONNECT",
      },
    );
    return db;
  }

  const DatabaseDriver = (await import("better-sqlite3-multiple-ciphers"))
    .default;
  const db = new DatabaseDriver(filePath, {
    readonly: false,
    fileMustExist: false,
  });
  const escapedKey = encryptionKey.replace(/"/g, '""');
  try {
    db.pragma(`key = "${escapedKey}"`);
  } catch (error: unknown) {
    closeNativeDbSafely(db);
    throw error;
  }
  log.info(
    `Connected to SQLite database (native encrypted): ${redactString(filePath)}`,
    {
      code: "SQLITE_CONNECT_ENCRYPTED",
    },
  );
  return db;
}

function runInitializationSql(
  db: BetterSqliteDb,
  initializationSql: string[] | undefined,
  log: ModuleLogger,
): void {
  if (!initializationSql || !Array.isArray(initializationSql)) {
    return;
  }
  for (const sql of initializationSql) {
    db.exec(sql);
  }
  log.info(
    `Executed ${initializationSql.length} initialization SQL statements`,
    {
      code: "SQLITE_INIT_SQL",
    },
  );
}

function configureNativeDbOptions(
  openedDb: BetterSqliteDb,
  filePath: string,
  options: SqliteOptions | undefined,
  log: ModuleLogger,
): void {
  if (options?.busyTimeout !== undefined) {
    applyCommonPragmas(
      { runPragma: (pragma) => openedDb.pragma(pragma) },
      { busyTimeout: options.busyTimeout },
    );
  }

  autoEnableWal(
    { runPragma: (pragma) => openedDb.pragma(pragma) },
    filePath,
    options,
    log,
  );

  if (!options) return;

  const remainingOptions: SqliteOptions = {
    ...(options.walMode !== undefined ? { walMode: options.walMode } : {}),
    ...(options.foreignKeys !== undefined
      ? { foreignKeys: options.foreignKeys }
      : {}),
    ...(options.cacheSize !== undefined
      ? { cacheSize: options.cacheSize }
      : {}),
  };
  applyCommonPragmas(
    { runPragma: (pragma) => openedDb.pragma(pragma) },
    remainingOptions,
  );
  if (options.spatialite) {
    loadSpatialite(openedDb, log);
  }
  if (options.csv) {
    loadCsvExtension(openedDb, log);
  }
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
  let db: BetterSqliteDb | undefined;
  let connected = false;

  try {
    // SECURITY: operator-controlled only, never from user input
    const filePath =
      sqliteConfig.filePath ?? sqliteConfig.connectionString ?? ":memory:";
    const openedDb = await openNativeDatabase(sqliteConfig, filePath, log);
    db = openedDb;
    openedDb.pragma("trusted_schema = OFF");

    configureNativeDbOptions(openedDb, filePath, sqliteConfig.options, log);

    detectAndSetJsonbSupport(() => {
      const versionResult = openedDb
        .prepare<unknown[], SqliteVersionRow>("SELECT sqlite_version()")
        .get();
      return versionResult?.["sqlite_version()"] ?? "0.0.0";
    }, log);

    runInitializationSql(db, sqliteConfig.initializationSql, log);

    const schemaManager = new SchemaManager(adapter);
    connected = true;
    return { db, schemaManager, sqliteConfig };
  } catch (error: unknown) {
    if (!connected) {
      closeNativeDbSafely(db);
    }
    const encKey =
      sqliteConfig.options?.encryptionKey ?? sqliteConfig.encryptionKey;
    const message = sanitizeNativeError(error, encKey);
    log.error(`Failed to connect to native SQLite: ${message}`, {
      code: ERROR_CODES.DB.CONNECT_FAILED.full,
    });
    throw new ConnectionError(
      `Native SQLite connection failed: ${message}`,
      "DB_CONNECT_FAILED",
    );
  }
}
