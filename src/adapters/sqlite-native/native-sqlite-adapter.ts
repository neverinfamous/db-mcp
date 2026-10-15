/**
 * Native SQLite Adapter using better-sqlite3
 *
 * Provides synchronous, native SQLite access with full FTS5, window functions,
 * and SpatiaLite support.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import { DatabaseAdapter } from "../database-adapter.js";
import type {
  DatabaseConfig,
  DatabaseType,
  HealthStatus,
  IndexInfo,
  QueryResult,
  SchemaInfo,
  TableInfo,
  AdapterCapabilities,
  ToolDefinition,
  ResourceDefinition,
  PromptDefinition,
  ToolGroup,
} from "../../types/index.js";
import { logger } from "../../utils/logger/index.js";
import { VERSION } from "../../version.js";
import { ConnectionError } from "../../utils/errors/index.js";

import type { SqliteAdapter } from "../sqlite/sqlite-adapter.js";
import type { SchemaManager } from "../sqlite/schema-manager.js";

import { getResourceDefinitions } from "../sqlite/resources.js";
function isSqliteAdapter(obj: unknown): obj is SqliteAdapter {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "rawQuery" in obj &&
    "isNativeBackend" in obj
  );
}

function asSqliteAdapter(adapter: unknown): SqliteAdapter {
  if (!isSqliteAdapter(adapter)) {
    throw new Error("Adapter is not structurally compatible with SqliteAdapter");
  }
  return adapter;
}

import { getPromptDefinitions } from "../sqlite/prompts/index.js";
import { getNativeToolDefinitions } from "./registration/index.js";

// Import native-specific tools
import { isSpatialiteLoaded } from "./tools/spatialite/index.js";
import {
  beginTransaction as txnBegin,
  commitTransaction as txnCommit,
  rollbackTransaction as txnRollback,
  savepoint as txnSavepoint,
  releaseSavepoint as txnRelease,
  rollbackToSavepoint as txnRollbackTo,
} from "./transaction-methods.js";

const log = logger.child("NATIVE_SQLITE");

import { isDDL } from "../sqlite-helpers.js";

// Query execution logic (extracted for modularity)
import {
  isNativeReadQuery,
  nativeExecuteRead,
  nativeExecuteWrite,
} from "./native-query-executor.js";

// Schema methods
import {
  getSchema,
  listTables,
  describeTable,
  getIndexes,
  getAllIndexes,
} from "./schema-methods.js";

// Connection logic
import { connectNativeDb } from "./connection.js";

/**
 * Native SQLite Adapter using better-sqlite3
 */
export class NativeSqliteAdapter extends DatabaseAdapter {
  readonly type: DatabaseType = "sqlite";
  readonly name = "Native SQLite Adapter (better-sqlite3)";
  readonly version = VERSION;

  /**
   * Check if this adapter uses native (better-sqlite3) backend.
   * Returns true for native adapter.
   */
  isNativeBackend(): boolean {
    return true;
  }

  /**
   * Get the configured database file path.
   * Returns the user-configured path, not internal WASM virtual filesystem paths.
   */
  getConfiguredPath(): string {
    const config = this.config;
    if (config && "filePath" in config && typeof config.filePath === "string") {
      return config.filePath;
    }
    return config?.connectionString ?? ":memory:";
  }

  private db: BetterSqliteDb | null = null;
  private schemaManager: SchemaManager | null = null;
  private cachedToolDefinitions: ToolDefinition[] | null = null;

  /**
   * Connect to a SQLite database using better-sqlite3
   */
  override async connect(config: DatabaseConfig): Promise<void> {
    const { db, schemaManager, sqliteConfig } = await connectNativeDb(this, config, log);
    this.config = sqliteConfig;
    this.db = db;
    this.schemaManager = schemaManager;
    this.connected = true;
  }

  /**
   * Disconnect from the database
   */
  override disconnect(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
      this.connected = false;
      log.info("Disconnected from native SQLite database", {
        code: "SQLITE_DISCONNECT",
      });
    }
    return Promise.resolve();
  }

  /**
   * Get health status
   */
  override getHealth(): Promise<HealthStatus> {
    if (!this.db || !this.connected) {
      return Promise.resolve({
        connected: false,
        latencyMs: 0,
      });
    }

    const start = Date.now();
    try {
      this.db.prepare("SELECT 1").get();
      const versionResult: unknown = this.db.prepare("SELECT sqlite_version() as v").get();
      const version =
        typeof versionResult === "object" &&
        versionResult !== null &&
        "v" in versionResult &&
        typeof versionResult.v === "string"
          ? versionResult.v
          : "unknown";
      return Promise.resolve({
        connected: true,
        latencyMs: Date.now() - start,
        version,
        details: {
          backend: "better-sqlite3",
          fts5: this.hasFts5(),
          spatialite: isSpatialiteLoaded(this),
        },
      });
    } catch {
      return Promise.resolve({
        connected: false,
        latencyMs: Date.now() - start,
      });
    }
  }

  /**
   * Check if FTS5 is available via compile options.
   * Uses PRAGMA compile_options instead of creating a virtual table probe,
   * which can fail when SpatiaLite extensions are loaded.
   */
  private hasFts5(): boolean {
    if (!this.db) return false;
    try {
      const rawRows = this.db.prepare("PRAGMA compile_options").all();
      const rows = Array.isArray(rawRows) ? rawRows : [];
      return rows.some((r: unknown) => 
        r !== null && typeof r === "object" && "compile_options" in r && typeof r.compile_options === "string" && r.compile_options === "ENABLE_FTS5"
      );
    } catch {
      return false;
    }
  }

  /**
   * Execute a read query
   */
  override async executeReadQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult> {
    this.ensureConnected();
    this.validateQuery(sql, true);
    return nativeExecuteRead(this.ensureDb(), sql, params, log);
  }

  /**
   * Execute a write query
   */
  override async executeWriteQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult> {
    this.ensureConnected();
    this.validateQuery(sql, false);
    const db = this.ensureDb();
    const wasInTransaction = db.inTransaction;
    try {
      const result = await nativeExecuteWrite(db, sql, params, log);

      // Auto-invalidate schema cache on DDL operations or automatic transaction rollback
      if (isDDL(sql) || (wasInTransaction && !db.inTransaction)) {
        this.clearSchemaCache();
        this.emit("schemaChanged");
      }

      return result;
    } catch (error: unknown) {
      if (wasInTransaction && !db.inTransaction) {
        this.clearSchemaCache();
        this.emit("schemaChanged");
      }
      throw error;
    }
  }

  /**
   * Execute any query
   */
  override async executeQuery(sql: string, params?: unknown[] | Record<string, unknown>): Promise<QueryResult> {
    if (isNativeReadQuery(sql)) {
      return this.executeReadQuery(sql, params);
    }
    return this.executeWriteQuery(sql, params);
  }

  /** Execute a SQL script containing multiple statements */
  override executeScript(sql: string): Promise<void> {
    try {
      this.ensureConnected();
      this.ensureDb().exec(sql);
      this.clearSchemaCache();
      this.emit("schemaChanged");
      return Promise.resolve();
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * Get the SchemaManager instance
   */
  getSchemaManager(): SchemaManager | null {
    return this.schemaManager;
  }

  /**
   * Get schema information (cached via SchemaManager)
   */
  override async getSchema(): Promise<SchemaInfo> {
    this.ensureConnected();
    return getSchema(this);
  }

  /**
   * List all tables (cached via SchemaManager)
   */
  override async listTables(): Promise<TableInfo[]> {
    this.ensureConnected();
    return listTables(this);
  }

  /**
   * Describe a table (cached via SchemaManager)
   */
  override async describeTable(tableName: string): Promise<TableInfo> {
    this.ensureConnected();
    return describeTable(this, tableName);
  }

  /**
   * List schemas (SQLite only has one)
   */
  override listSchemas(): Promise<string[]> {
    return Promise.resolve(["main"]);
  }

  /**
   * Get indexes, optionally for a specific table (cached via SchemaManager)
   */
  async getIndexes(table?: string): Promise<IndexInfo[]> {
    this.ensureConnected();
    return getIndexes(this, table);
  }

  /**
   * Get all indexes in the database (cached via SchemaManager)
   * Required by sqlite_indexes resource
   */
  async getAllIndexes(): Promise<IndexInfo[]> {
    this.ensureConnected();
    return getAllIndexes(this);
  }

  /**
   * Clear the schema metadata cache.
   * Called automatically after DDL operations.
   */
  clearSchemaCache(): void {
    if (this.schemaManager) {
      this.schemaManager.clearCache();
    }
  }

  /**
   * Get capabilities
   */
  override getCapabilities(): AdapterCapabilities {
    return {
      json: true,
      fullTextSearch: true,
      vector: true,
      geospatial: true,
      transactions: true,
      preparedStatements: true,
      connectionPooling: false, // better-sqlite3 is single-connection
      windowFunctions: true,
      spatialite: true,
    };
  }

  /**
   * Get supported tool groups
   */
  override getSupportedToolGroups(): ToolGroup[] {
    return [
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
      "transactions",
    ];
  }

  /**
   * Get all tool definitions (cached — immutable per adapter instance)
   */
  override getToolDefinitions(): ToolDefinition[] {
    if (this.cachedToolDefinitions) return this.cachedToolDefinitions;

    this.cachedToolDefinitions = getNativeToolDefinitions(this);
    return this.cachedToolDefinitions;
  }

  /**
   * Get resource definitions
   */
  override getResourceDefinitions(): ResourceDefinition[] {
    return getResourceDefinitions(asSqliteAdapter(this));
  }

  /**
   * Get prompt definitions
   */
  override getPromptDefinitions(): PromptDefinition[] {
    return getPromptDefinitions(asSqliteAdapter(this));
  }

  /**
   * Ensure database is connected
   */
  protected override ensureConnected(): void {
    super.ensureConnected();
    if (!this.db) {
      throw new ConnectionError(
        "Not connected to database",
        "DB_NOT_CONNECTED",
      );
    }
  }

  /**
   * Ensure database is connected and return database instance
   */
  private ensureDb(): BetterSqliteDb {
    this.ensureConnected();
    const db = this.db;
    if (!db) {
      throw new ConnectionError(
        "Not connected to database",
        "DB_NOT_CONNECTED",
      );
    }
    return db;
  }

  /**
   * Get the raw database instance (for tools)
   */
  getDatabase(): BetterSqliteDb {
    return this.ensureDb();
  }

  /**
   * Execute raw SQL and return results (for tools)
   */
  async rawQuery(sql: string, params?: unknown[] | Record<string, unknown>): Promise<QueryResult> {
    const db = this.ensureDb();
    if (isNativeReadQuery(sql)) {
      return await nativeExecuteRead(db, sql, params, log);
    }
    const wasInTransaction = db.inTransaction;
    try {
      const result = await nativeExecuteWrite(db, sql, params, log);
      if (isDDL(sql) || (wasInTransaction && !db.inTransaction)) {
        this.clearSchemaCache();
        this.emit("schemaChanged");
      }
      return result;
    } catch (error: unknown) {
      if (wasInTransaction && !db.inTransaction) {
        this.clearSchemaCache();
        this.emit("schemaChanged");
      }
      throw error;
    }
  }

  /**
   * Begin a transaction
   */
  beginTransaction(mode?: string): void {
    txnBegin(this.ensureDb(), mode);
  }

  /**
   * Commit a transaction
   */
  commitTransaction(): void {
    txnCommit(this.ensureDb());
    this.clearSchemaCache();
    this.emit("schemaChanged");
  }

  /**
   * Rollback a transaction
   */
  rollbackTransaction(): void {
    txnRollback(this.ensureDb());
    this.clearSchemaCache();
    this.emit("schemaChanged");
  }

  /**
   * Create a savepoint
   */
  savepoint(name: string): void {
    txnSavepoint(this.ensureDb(), name);
  }

  /**
   * Release a savepoint
   */
  releaseSavepoint(name: string): void {
    txnRelease(this.ensureDb(), name);
    this.clearSchemaCache();
    this.emit("schemaChanged");
  }

  /**
   * Rollback to a savepoint
   */
  rollbackToSavepoint(name: string): void {
    txnRollbackTo(this.ensureDb(), name);
    this.clearSchemaCache();
    this.emit("schemaChanged");
  }
}

// Factory function
export function createNativeSqliteAdapter(): NativeSqliteAdapter {
  return new NativeSqliteAdapter();
}
