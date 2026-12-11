import type * as NodeFs from "node:fs";
import initSqlJs, { type Database } from "sql.js";
import { clearWasmStatementCache } from "../wasm-stmt-cache.js";
import type {
  AdapterCapabilities,
  DatabaseConfig,
  HealthStatus,
  ToolGroup,
} from "../../../types/index.js";
import {
  createModuleLogger,
  ERROR_CODES,
} from "../../../utils/logger/index.js";
import { redactString } from "../../../utils/redaction.js";
import {
  ConnectionError,
  ConfigurationError,
} from "../../../utils/errors/index.js";
import type { SqliteConfig } from "../types.js";
import { SchemaManager } from "../schema-manager.js";
import {
  applyCommonPragmas,
  autoEnableWal,
  detectAndSetJsonbSupport,
} from "../../sqlite-helpers.js";
import type { SqliteAdapter } from "../sqlite-adapter.js";

const log = createModuleLogger("SQLITE");
const fallbackInMemoryDbs = new WeakSet<Database>();

export interface ConnectionResult {
  db: Database;
  sqlJsInstance: Awaited<ReturnType<typeof initSqlJs>>;
  schemaManager: SchemaManager;
}

let _sqlJsPromise: ReturnType<typeof initSqlJs> | null = null;
function getSqlJs(): ReturnType<typeof initSqlJs> {
  _sqlJsPromise ??= initSqlJs().catch((err: unknown) => {
    _sqlJsPromise = null;
    throw err;
  });
  return _sqlJsPromise;
}

function isSqliteConfig(config: DatabaseConfig): config is SqliteConfig {
  return config.type === "sqlite";
}

async function openSqlJsDatabase(
  sqlJsInstance: Awaited<ReturnType<typeof initSqlJs>>,
  filePath: string,
): Promise<Database> {
  if (filePath === ":memory:") {
    const db = new sqlJsInstance.Database();
    log.info("Connected to in-memory SQLite database", {
      code: "SQLITE_CONNECT",
    });
    return db;
  }

  let fs: typeof NodeFs;
  try {
    fs = await import("fs");
  } catch {
    const db = new sqlJsInstance.Database();
    fallbackInMemoryDbs.add(db);
    log.warning("File access unavailable, using in-memory database", {
      code: "SQLITE_FALLBACK",
    });
    return db;
  }

  let buffer: Buffer | undefined;
  try {
    buffer = await fs.promises.readFile(filePath);
  } catch (readErr: unknown) {
    const isEnoent =
      typeof readErr === "object" &&
      readErr !== null &&
      "code" in readErr &&
      readErr.code === "ENOENT";
    if (!isEnoent) {
      const msg = redactString(
        readErr instanceof Error ? readErr.message : String(readErr),
      );
      log.error(`Failed to read SQLite database file: ${msg}`, {
        code: "SQLITE_CONNECT_FAILED",
      });
      throw readErr;
    }
  }
  if (buffer !== undefined) {
    const db = new sqlJsInstance.Database(buffer);
    log.info(`Connected to SQLite database: ${redactString(filePath)}`, {
      code: "SQLITE_CONNECT",
    });
    return db;
  }
  const db = new sqlJsInstance.Database();
  log.info(`Created new SQLite database: ${redactString(filePath)}`, {
    code: "SQLITE_CONNECT",
  });
  return db;
}

function runSqliteInitializationSql(
  db: Database,
  initializationSql: string[] | undefined,
): void {
  if (!initializationSql || !Array.isArray(initializationSql)) {
    return;
  }
  for (const sql of initializationSql) {
    db.run(sql);
  }
  log.info(
    `Executed ${initializationSql.length} initialization SQL statements`,
    {
      code: "SQLITE_INIT_SQL",
    },
  );
}

function closeSqliteDbSafely(db: Database | undefined): void {
  if (db === undefined) return;
  try {
    db.close();
  } catch {
    // Best-effort cleanup of partially initialized handle
  }
}

export async function connectSqliteDatabase(
  adapter: SqliteAdapter,
  config: DatabaseConfig,
): Promise<ConnectionResult> {
  if (!isSqliteConfig(config)) {
    throw new ConfigurationError(
      `Invalid database type: expected 'sqlite', got '${config.type}'`,
      "DB_TYPE_MISMATCH",
    );
  }

  let db: Database | undefined;

  try {
    const sqlJsInstance = await getSqlJs();
    // SECURITY: operator-controlled only, never from user input
    const filePath = config.filePath ?? config.connectionString ?? ":memory:";
    const openedDb = await openSqlJsDatabase(sqlJsInstance, filePath);
    db = openedDb;
    openedDb.run("PRAGMA trusted_schema = OFF");

    if (config.options) {
      applyCommonPragmas(
        { runPragma: (pragma) => openedDb.run(`PRAGMA ${pragma}`) },
        config.options,
      );
    }

    autoEnableWal(
      { runPragma: (pragma) => openedDb.run(`PRAGMA ${pragma}`) },
      filePath,
      config.options,
      log,
    );

    detectAndSetJsonbSupport(() => {
      const versionResult = openedDb.exec("SELECT sqlite_version()");
      const v = versionResult[0]?.values[0]?.[0];
      return typeof v === "string" ? v : "0.0.0";
    }, log);

    runSqliteInitializationSql(db, config.initializationSql);

    const schemaManager = new SchemaManager(adapter);

    return { db, sqlJsInstance, schemaManager };
  } catch (error: unknown) {
    closeSqliteDbSafely(db);
    const message = redactString(
      error instanceof Error ? error.message : String(error),
    );
    log.error(`Failed to connect to SQLite: ${message}`, {
      code: ERROR_CODES.DB.CONNECT_FAILED.full,
    });
    throw new ConnectionError(
      `SQLite connection failed: ${message}`,
      "DB_CONNECT_FAILED",
    );
  }
}

export async function disconnectSqliteDatabase(
  db: Database,
  config: SqliteConfig | null,
): Promise<void> {
  const targetPath = config?.filePath ?? config?.connectionString;
  try {
    if (
      targetPath &&
      targetPath !== ":memory:" &&
      !fallbackInMemoryDbs.has(db)
    ) {
      try {
        const fs = await import("fs");
        const crypto = await import("node:crypto");
        const data = db.export();
        const tmpPath = `${targetPath}.tmp-${String(process.pid)}-${crypto.randomUUID()}`;
        try {
          await fs.promises.writeFile(
            tmpPath,
            Buffer.from(data.buffer, data.byteOffset, data.byteLength),
            {
              flag: "wx",
              mode: 0o600,
            },
          );
          await fs.promises.rename(tmpPath, targetPath);
        } catch (writeErr: unknown) {
          await fs.promises.unlink(tmpPath).catch(() => undefined);
          throw writeErr;
        }
        log.info(`Saved database to: ${redactString(targetPath)}`, {
          code: "SQLITE_DISCONNECT",
        });
      } catch (saveErr: unknown) {
        const saveMsg = redactString(
          saveErr instanceof Error ? saveErr.message : String(saveErr),
        );
        log.error(`Could not save database to file: ${saveMsg}`, {
          code: "SQLITE_SAVE_FAILED",
        });
      }
    }
  } finally {
    clearWasmStatementCache(db);
    db.close();
    fallbackInMemoryDbs.delete(db);
  }
  log.info("Disconnected from SQLite database", {
    code: "SQLITE_DISCONNECT",
  });
}

export const WASM_ADAPTER_CAPABILITIES: AdapterCapabilities = {
  json: true,
  fullTextSearch: false, // FTS5 not available in WASM/sql.js build
  vector: true, // Custom implementation
  geospatial: false, // SpatiaLite not bundled
  transactions: false, // Transactions require Native better-sqlite3 adapter
  preparedStatements: true,
  connectionPooling: true, // Managed by ReadWriteLock for WASM
};

export const WASM_SUPPORTED_TOOL_GROUPS: ToolGroup[] = [
  "core",
  "json",
  "text",
  "stats",
  "performance",
  "schema",
  "vector",
  "admin",
  "geo",
  "introspection",
  "migration",
  "monitoring",
  "codemode",
];

/** Compute health status for a WASM sql.js SqliteAdapter instance. */
export function getWasmAdapterHealth(
  db: Database | null,
  config: SqliteConfig | null,
): Promise<HealthStatus> {
  if (!db) {
    return Promise.resolve({ connected: false, error: "Not connected" });
  }

  try {
    const start = Date.now();
    const result = db.exec("SELECT sqlite_version() as version");
    const latencyMs = Date.now() - start;

    const val = result[0]?.values[0]?.[0];
    const version = typeof val === "string" ? val : "unknown";

    return Promise.resolve({
      connected: true,
      latencyMs,
      version,
      details: {
        filePath:
          (config?.filePath ?? config?.connectionString)
            ? "<redacted>"
            : ":memory:",
        walMode: config?.options?.walMode ?? false,
      },
    });
  } catch (error: unknown) {
    return Promise.resolve({
      connected: false,
      error: redactString(
        error instanceof Error ? error.message : String(error),
      ),
    });
  }
}
