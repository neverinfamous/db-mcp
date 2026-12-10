/**
 * Native SQLite Query Executor
 *
 * Core query execution logic extracted from NativeSqliteAdapter for modularity.
 * All functions operate on a better-sqlite3 Database instance passed as an argument.
 */

import type { Database as BetterSqliteDb, Statement } from "better-sqlite3";
import type { ColumnInfo, QueryResult } from "../../types/index.js";
import type { ModuleLogger } from "../../utils/logger/index.js";
import { normalizeNativeSqliteParams } from "../sqlite-helpers.js";
import { isReadOnlySqlStatement } from "../query-validation.js";
import { translateSqliteError } from "../sqlite/query-executor.js";
import { ValidationError } from "../../utils/errors/index.js";
import { stripSqlComments } from "../../utils/sql-comments.js";
import { isRecord } from "../../utils/type-guards.js";

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_STATEMENT_CACHE_SIZE = 128;

interface CachedStatementEntry {
  readonly stmt: Statement;
  columns?: ColumnInfo[];
}

interface DbStatementCacheEntry {
  prepareFn: unknown;
  stmts: Map<string, CachedStatementEntry>;
  lastKey: string | undefined;
  pragmaOnStmt?: Statement | undefined;
  pragmaOffStmt?: Statement | undefined;
}

const statementCacheByDb = new WeakMap<BetterSqliteDb, DbStatementCacheEntry>();
const knownQueryOnlyOnByDb = new WeakSet<BetterSqliteDb>();

export function clearNativeStatementCache(db: BetterSqliteDb): void {
  statementCacheByDb.delete(db);
}

function getOrCreateDbCacheEntry(db: BetterSqliteDb): DbStatementCacheEntry {
  const currentPrepareFn: unknown = Object.hasOwn(db, "prepare") ? Reflect.get(db, "prepare") : undefined;
  const cached = statementCacheByDb.get(db);
  if (cached !== undefined && cached.prepareFn === currentPrepareFn) {
    return cached;
  }
  const fresh: DbStatementCacheEntry = {
    prepareFn: currentPrepareFn,
    stmts: new Map(),
    lastKey: undefined,
  };
  statementCacheByDb.set(db, fresh);
  return fresh;
}

function getCachedStatementEntry(
  db: BetterSqliteDb,
  sql: string,
): CachedStatementEntry {
  const entry = getOrCreateDbCacheEntry(db);
  const existing = entry.stmts.get(sql);
  if (existing !== undefined) {
    if (entry.lastKey !== sql) {
      entry.stmts.delete(sql);
      entry.stmts.set(sql, existing);
      entry.lastKey = sql;
    }
    return existing;
  }
  const stmt = db.prepare(sql);
  if (stmt.reader && typeof stmt.safeIntegers === "function") {
    stmt.safeIntegers(true);
  }
  if (entry.stmts.size >= MAX_STATEMENT_CACHE_SIZE) {
    const oldest = entry.stmts.keys().next();
    if (!oldest.done) {
      entry.stmts.delete(oldest.value);
    }
  }
  const created: CachedStatementEntry = { stmt };
  entry.stmts.set(sql, created);
  entry.lastKey = sql;
  return created;
}

function setQueryOnlyFlag(db: BetterSqliteDb, enable: boolean): void {
  const entry = getOrCreateDbCacheEntry(db);
  if (typeof db.prepare === "function") {
    try {
      const pragmaStmt = enable
        ? (entry.pragmaOnStmt ??= db.prepare("PRAGMA query_only = ON"))
        : (entry.pragmaOffStmt ??= db.prepare("PRAGMA query_only = OFF"));
      pragmaStmt.run();
      return;
    } catch {
      // Fallback for mocked db instances without PRAGMA prepare().run()
    }
  }
  if (typeof db.pragma === "function") {
    db.pragma(enable ? "query_only = ON" : "query_only = OFF");
  }
}

/**
 * Restore writable state when this executor previously enabled sticky `query_only = ON`.
 * Must be invoked before write queries, transaction boundaries, or raw `getDatabase()` use.
 */
export function ensureNativeWriteMode(db: BetterSqliteDb): void {
  if (!knownQueryOnlyOnByDb.has(db)) {
    return;
  }
  knownQueryOnlyOnByDb.delete(db);
  try {
    setQueryOnlyFlag(db, false);
  } catch {
    // Ignore errors when connection is already closed/mocked
  }
}

function normalizeSafeIntegerRowInPlace(row: Record<string, unknown>): void {
  for (const key in row) {
    if (!Object.hasOwn(row, key)) continue;
    const value: unknown = row[key];
    if (typeof value === "bigint") {
      row[key] =
        value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT
          ? Number(value)
          : value.toString();
    }
  }
}

/**
 * Determine whether a SQL string is a read-only query (SELECT, EXPLAIN, VALUES,
 * WITH ... SELECT/EXPLAIN/VALUES, or read-only PRAGMA) after stripping leading
 * SQL comments.
 */
export function isNativeReadQuery(sql: string): boolean {
  return isReadOnlySqlStatement(sql);
}

const QUERY_ONLY_READ_PRAGMA_RE =
  /^\s*PRAGMA\s+(?:(?:"[^"]+"|`[^`]+`|\[[^\]]+\]|'[^']+'|[A-Za-z_]\w*)\s*\.\s*)?(?:"query_only"|`query_only`|\[query_only\]|'query_only'|query_only)\s*;?\s*$/i;

/**
 * Execute a read query against a better-sqlite3 Database.
 *
 * @returns QueryResult containing rows and column metadata
 */
function normalizeRawRows(rawRows: unknown): Record<string, unknown>[] {
  if (!Array.isArray(rawRows)) return [];
  if (
    rawRows.every((rawRow): rawRow is Record<string, unknown> => {
      if (!isRecord(rawRow)) return false;
      normalizeSafeIntegerRowInPlace(rawRow);
      return true;
    })
  ) {
    return rawRows;
  }
  const rows: Record<string, unknown>[] = [];
  for (const rawRow of rawRows) {
    if (isRecord(rawRow)) {
      normalizeSafeIntegerRowInPlace(rawRow);
      rows.push(rawRow);
    }
  }
  return rows;
}

/**
 * Execute a read query against a better-sqlite3 Database.
 */
export function nativeExecuteRead(
  db: BetterSqliteDb,
  sql: string,
  params: unknown[] | Record<string, unknown> | undefined,
  log: ModuleLogger,
): Promise<QueryResult> {
  const start = Date.now();
  const supportsPragma = typeof db.pragma === "function";
  if (
    /query_only/i.test(sql) &&
    QUERY_ONLY_READ_PRAGMA_RE.test(stripSqlComments(sql))
  ) {
    ensureNativeWriteMode(db);
  } else if (supportsPragma && !knownQueryOnlyOnByDb.has(db)) {
    const prevQueryOnly = db.pragma("query_only", { simple: true });
    if (prevQueryOnly === 0 || prevQueryOnly === "0") {
      setQueryOnlyFlag(db, true);
      knownQueryOnlyOnByDb.add(db);
    }
  }

  try {
    const cachedEntry = getCachedStatementEntry(db, sql);
    const { stmt } = cachedEntry;
    const normalizedParams =
      params !== undefined &&
      Array.isArray(params) &&
      params.every(
        (v) =>
          v === null ||
          typeof v === "number" ||
          typeof v === "string" ||
          typeof v === "bigint",
      )
        ? params
        : normalizeNativeSqliteParams(params);

    // Some PRAGMAs might not return data (reader is false). Executing them in a read context is a violation.
    if (!stmt.reader) {
      throw new ValidationError(
        "Read-only mode: Statement does not return data",
        "DB_READ_ONLY_VIOLATION",
      );
    }

    let rawRows;
    if (Array.isArray(normalizedParams)) {
      rawRows = stmt.all(...normalizedParams);
    } else if (normalizedParams) {
      rawRows = stmt.all(normalizedParams);
    } else {
      rawRows = stmt.all();
    }

    const rows = normalizeRawRows(rawRows);

    let columns = cachedEntry.columns;
    if (columns === undefined) {
      columns = stmt
        .columns()
        .map((c) => ({ name: c.name, type: c.type ?? "unknown" }));
      cachedEntry.columns = columns;
    }

    return Promise.resolve({
      rows,
      columns: columns.slice(),
      executionTimeMs: Date.now() - start,
    });
  } catch (error: unknown) {
    return translateSqliteError(error, sql, "Query execution", log);
  }
}

/**
 * Execute a write query against a better-sqlite3 Database.
 *
 * @returns QueryResult with rowsAffected count
 */
export function nativeExecuteWrite(
  db: BetterSqliteDb,
  sql: string,
  params: unknown[] | Record<string, unknown> | undefined,
  log: ModuleLogger,
): Promise<QueryResult> {
  const start = Date.now();
  if (/query_only/i.test(sql)) {
    knownQueryOnlyOnByDb.delete(db);
  } else {
    ensureNativeWriteMode(db);
  }

  try {
    const { stmt } = getCachedStatementEntry(db, sql);
    const normalizedParams =
      params !== undefined &&
      Array.isArray(params) &&
      params.every(
        (v) =>
          v === null ||
          typeof v === "number" ||
          typeof v === "string" ||
          typeof v === "bigint",
      )
        ? params
        : normalizeNativeSqliteParams(params);

    if (stmt.reader) {
      // If the query returns data (e.g., INSERT ... RETURNING)
      let iterator;
      if (Array.isArray(normalizedParams)) {
        iterator = stmt.iterate(...normalizedParams);
      } else if (normalizedParams) {
        iterator = stmt.iterate(normalizedParams);
      } else {
        iterator = stmt.iterate();
      }
      const rows: Record<string, unknown>[] = [];
      let rowsAffected = 0;
      for (const row of iterator) {
        if (rowsAffected < 50 && isRecord(row)) {
          normalizeSafeIntegerRowInPlace(row);
          rows.push(row);
        }
        rowsAffected++;
      }
      return Promise.resolve({
        rows,
        rowsAffected,
        executionTimeMs: Date.now() - start,
      });
    }

    let info;
    if (Array.isArray(normalizedParams)) {
      info = stmt.run(...normalizedParams);
    } else if (normalizedParams) {
      info = stmt.run(normalizedParams);
    } else {
      info = stmt.run();
    }

    const result: QueryResult = {
      rows: [],
      rowsAffected: info.changes,
      executionTimeMs: Date.now() - start,
    };
    if (info.lastInsertRowid !== undefined) {
      result.lastInsertId = Number(info.lastInsertRowid);
    }
    return Promise.resolve(result);
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Write query", log);
  }
}

/**
 * Execute any query (routing SELECT/PRAGMA/EXPLAIN to read, rest to write).
 */
export function nativeExecuteGeneral(
  db: BetterSqliteDb,
  sql: string,
  params: unknown[] | Record<string, unknown> | undefined,
  log: ModuleLogger,
): Promise<QueryResult> {
  if (isNativeReadQuery(sql)) {
    return nativeExecuteRead(db, sql, params, log);
  }
  return nativeExecuteWrite(db, sql, params, log);
}
