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
import type { SchemaManager } from "../sqlite/schema-manager.js";
import { getResourceDefinitions } from "../sqlite/resources.js";
import { getPromptDefinitions } from "../sqlite/prompts/index.js";
import { getNativeToolDefinitions } from "./registration/index.js";
import {
  asSqliteAdapter,
  getNativeAdapterHealth,
  NATIVE_ADAPTER_CAPABILITIES,
  NATIVE_SUPPORTED_TOOL_GROUPS,
} from "./adapter-capabilities.js";
import {
  beginTransaction as txnBegin,
  commitTransaction as txnCommit,
  rollbackTransaction as txnRollback,
  savepoint as txnSavepoint,
  releaseSavepoint as txnRelease,
  rollbackToSavepoint as txnRollbackTo,
  executeNativeTransactionBoundary,
} from "./transaction-methods.js";
import { isDDL } from "../sqlite-helpers.js";
import { validateAdapterQuery } from "../query-validation.js";
import { isReadOnlyFromScan } from "../query-validation-lexing.js";
import { scanSqlCommentsAndLiterals } from "../query-validation-scanner.js";
import {
  assertWriteAllowedInContext,
  isReadonlyContextActive,
} from "../../codemode/readonly-context.js";
import {
  clearNativeStatementCache,
  ensureNativeWriteMode,
  isNativeReadQuery,
  nativeExecuteRead,
  nativeExecuteWrite,
} from "./native-query-executor.js";
import { extractDdlTargetTable } from "../query-validation-scanner.js";
import {
  getSchema,
  listTables,
  describeTable,
  getIndexes,
  getAllIndexes,
} from "./schema-methods.js";
import { connectNativeDb } from "./connection.js";

const log = logger.child("NATIVE_SQLITE");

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
  private hasDdlInTransaction = false;

  /**
   * Connect to a SQLite database using better-sqlite3
   */
  override async connect(config: DatabaseConfig): Promise<void> {
    const { db, schemaManager, sqliteConfig } = await connectNativeDb(this, config, log);
    this.config = sqliteConfig;
    this.db = db;
    this.schemaManager = schemaManager;
    this.hasDdlInTransaction = false;
    this.connected = true;
  }

  /**
   * Disconnect from the database
   */
  override disconnect(): Promise<void> {
    if (this.db) {
      const db = this.db;
      try {
        try {
          if (typeof db.pragma === "function") {
            ensureNativeWriteMode(db);
            db.pragma("optimize");
          }
        } catch {
          // Best-effort query-planner statistics update on shutdown
        }
        clearNativeStatementCache(db);
        db.close();
        log.info("Disconnected from native SQLite database", {
          code: "SQLITE_DISCONNECT",
        });
      } finally {
        this.db = null;
        this.schemaManager = null;
        this.hasDdlInTransaction = false;
        this.connected = false;
      }
    }
    return Promise.resolve();
  }

  /**
   * Get health status
   */
  override getHealth(): Promise<HealthStatus> {
    return getNativeAdapterHealth(this, this.db, this.connected);
  }

  /**
   * Execute a read query
   */
  override executeReadQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult> {
    try {
      const db = this.ensureDb();
      validateAdapterQuery(sql, "read", {
        readonlyContextActive: isReadonlyContextActive(),
        onWriteBlocked: () => assertWriteAllowedInContext("write query"),
      });
      return nativeExecuteRead(db, sql, params, log);
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /**
   * Execute a write query
   */
  override async executeWriteQuery(
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult> {
    this.ensureConnected();
    validateAdapterQuery(sql, "write", {
      readonlyContextActive: isReadonlyContextActive(),
      onWriteBlocked: () => assertWriteAllowedInContext("write query"),
      allowDryRunOptimize: true,
    });
    return this.runValidatedWrite(this.ensureDb(), sql, params);
  }

  /**
   * Execute any query
   */
  override async executeQuery(sql: string, params?: unknown[] | Record<string, unknown>): Promise<QueryResult> {
    this.ensureConnected();
    const isRead = validateAdapterQuery(sql, "native_general", {
      readonlyContextActive: isReadonlyContextActive(),
      onWriteBlocked: () => assertWriteAllowedInContext("write query"),
      allowDryRunOptimize: true,
    });
    if (isRead) {
      // [AGENT-HINT]: Only delegate to this.executeReadQuery when overridden/spied on to avoid double SQL validation on the hot path.
      if (
        Reflect.get(this, "executeReadQuery") !==
        Reflect.get(NativeSqliteAdapter.prototype, "executeReadQuery")
      ) {
        return this.executeReadQuery(sql, params);
      }
      return nativeExecuteRead(this.ensureDb(), sql, params, log);
    }
    return this.runValidatedWrite(this.ensureDb(), sql, params);
  }

  private async runValidatedWrite(
    db: BetterSqliteDb,
    sql: string,
    params?: unknown[] | Record<string, unknown>,
  ): Promise<QueryResult> {
    const wasInTransaction = db.inTransaction;
    try {
      const result = await nativeExecuteWrite(db, sql, params, log);
      this.handleWriteSchemaInvalidation(db, sql, wasInTransaction);
      return result;
    } catch (error: unknown) {
      if (wasInTransaction && !db.inTransaction) {
        clearNativeStatementCache(db);
        this.hasDdlInTransaction = false;
        this.clearSchemaCache();
        this.emit("schemaChanged");
      }
      throw error;
    }
  }

  private handleWriteSchemaInvalidation(
    db: BetterSqliteDb,
    sql: string,
    wasInTransaction: boolean,
  ): void {
    const ddlDetected = isDDL(sql);
    if (ddlDetected) {
      clearNativeStatementCache(db);
      if (db.inTransaction) {
        this.hasDdlInTransaction = true;
      }
      const targetTable = extractDdlTargetTable(sql);
      if (targetTable !== null && this.schemaManager !== null) {
        this.schemaManager.clearTableCache(targetTable);
        this.emit("schemaChanged");
      } else {
        this.notifySchemaChanged();
      }
      return;
    }
    if (wasInTransaction && !db.inTransaction) {
      if (this.hasDdlInTransaction) {
        this.notifySchemaChanged();
      }
      this.hasDdlInTransaction = false;
    }
  }

  /** Execute a SQL script containing multiple statements */
  override executeScript(sql: string): Promise<void> {
    try {
      this.ensureConnected();
      assertWriteAllowedInContext("SQL script execution");
      const db = this.ensureDb();
      ensureNativeWriteMode(db);
      db.exec(sql);
      clearNativeStatementCache(db);
      this.hasDdlInTransaction = false;
      this.notifySchemaChanged();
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

  /** List schemas (SQLite only has one) */
  override listSchemas(): Promise<string[]> {
    return Promise.resolve(["main"]);
  }

  /** Get indexes, optionally for a specific table (cached via SchemaManager) */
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

  /** Clear the schema metadata cache (called automatically after DDL operations). */
  clearSchemaCache(): void {
    if (this.schemaManager) {
      this.schemaManager.clearCache();
    }
  }

  /** Get capabilities. */
  override getCapabilities(): AdapterCapabilities {
    return { ...NATIVE_ADAPTER_CAPABILITIES };
  }

  /** Get supported tool groups. */
  override getSupportedToolGroups(): ToolGroup[] {
    return [...NATIVE_SUPPORTED_TOOL_GROUPS];
  }

  /** Get all tool definitions (cached per adapter instance). */
  override getToolDefinitions(): ToolDefinition[] {
    if (this.cachedToolDefinitions) return this.cachedToolDefinitions;

    this.cachedToolDefinitions = getNativeToolDefinitions(this);
    return this.cachedToolDefinitions;
  }

  /** Get resource definitions. */
  override getResourceDefinitions(): ResourceDefinition[] {
    return getResourceDefinitions(asSqliteAdapter(this));
  }

  /** Get prompt definitions. */
  override getPromptDefinitions(): PromptDefinition[] {
    return getPromptDefinitions(asSqliteAdapter(this));
  }

  /** Ensure database is connected. */
  protected override ensureConnected(): void {
    super.ensureConnected();
    if (!this.db) {
      throw new ConnectionError(
        "Not connected to database",
        "DB_NOT_CONNECTED",
      );
    }
  }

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

  /** Get the raw database instance (for tools). */
  getDatabase(): BetterSqliteDb {
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    // [INVARIANT]: Handing out raw db mid-transaction conservatively marks pending DDL so commit/rollback invalidates schema cache.
    if (db.inTransaction) this.hasDdlInTransaction = true;
    return db;
  }

  /** Get the raw database instance for read-only inspection without mutating query_only. */
  peekDatabase(): BetterSqliteDb {
    return this.ensureDb();
  }

  /** Check whether a transaction is currently active without mutating query_only. */
  isInTransaction(): boolean {
    return this.ensureDb().inTransaction;
  }

  /** Execute raw SQL and return results (for tools). */
  async rawQuery(sql: string, params?: unknown[] | Record<string, unknown>): Promise<QueryResult> {
    const db = this.ensureDb();
    const scan = scanSqlCommentsAndLiterals(sql);
    if (isReadOnlyFromScan(scan) && isNativeReadQuery(sql)) {
      return await nativeExecuteRead(db, sql, params, log);
    }
    if (isReadonlyContextActive() && !isReadOnlyFromScan(scan, { allowDryRunOptimize: true })) {
      assertWriteAllowedInContext("write query");
    }
    return this.runValidatedWrite(db, sql, params);
  }

  /** Begin a transaction. */
  beginTransaction(mode?: string): void {
    assertWriteAllowedInContext("transaction management");
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    txnBegin(db, mode);
  }

  private notifySchemaChanged(): void {
    this.clearSchemaCache();
    this.emit("schemaChanged");
  }

  private runTransactionBoundary(op: (db: BetterSqliteDb) => void): void {
    assertWriteAllowedInContext("transaction management");
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    executeNativeTransactionBoundary(
      db,
      op,
      () => {
        if (this.hasDdlInTransaction) this.notifySchemaChanged();
      },
      () => {
        this.hasDdlInTransaction = false;
      },
    );
  }

  /** Commit a transaction. */
  commitTransaction(): void {
    this.runTransactionBoundary(txnCommit);
  }

  /** Rollback a transaction. */
  rollbackTransaction(): void {
    this.runTransactionBoundary(txnRollback);
  }

  /** Create a savepoint. */
  savepoint(name: string): void {
    assertWriteAllowedInContext("transaction management");
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    txnSavepoint(db, name);
  }

  /** Release a savepoint. */
  releaseSavepoint(name: string): void {
    assertWriteAllowedInContext("transaction management");
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    txnRelease(db, name);
    this.notifySchemaChanged();
  }

  /** Rollback to a savepoint. */
  rollbackToSavepoint(name: string): void {
    assertWriteAllowedInContext("transaction management");
    const db = this.ensureDb();
    ensureNativeWriteMode(db);
    txnRollbackTo(db, name);
    this.notifySchemaChanged();
  }
}

export function createNativeSqliteAdapter(): NativeSqliteAdapter {
  return new NativeSqliteAdapter();
}
