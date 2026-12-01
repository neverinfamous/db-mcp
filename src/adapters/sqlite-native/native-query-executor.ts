/**
 * Native SQLite Query Executor
 *
 * Core query execution logic extracted from NativeSqliteAdapter for modularity.
 * All functions operate on a better-sqlite3 Database instance passed as an argument.
 */

import type { Database as BetterSqliteDb, Statement } from "better-sqlite3";
import type { QueryResult } from "../../types/index.js";
import type { ModuleLogger } from "../../utils/logger/index.js";
import { normalizeSqliteParams } from "../sqlite-helpers.js";
import { isReadOnlySqlStatement } from "../query-validation.js";
import { translateSqliteError } from "../sqlite/query-executor.js";
import { ValidationError } from "../../utils/errors/index.js";
import { isRecord } from "../../utils/type-guards.js";

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_STATEMENT_CACHE_SIZE = 128;

type CachedStatement = Statement;
interface DbStatementCacheEntry {
  prepareFn: unknown;
  stmts: Map<string, CachedStatement>;
}

const statementCacheByDb = new WeakMap<BetterSqliteDb, DbStatementCacheEntry>();
const knownQueryOnlyOffByDb = new WeakSet<BetterSqliteDb>();

export function clearNativeStatementCache(db: BetterSqliteDb): void {
  statementCacheByDb.delete(db);
}

function getCachedStatement(db: BetterSqliteDb, sql: string): CachedStatement {
  const currentPrepareFn: unknown = Reflect.get(db, "prepare");
  const cached = statementCacheByDb.get(db);
  const entry: DbStatementCacheEntry =
    cached !== undefined && cached.prepareFn === currentPrepareFn
      ? cached
      : { prepareFn: currentPrepareFn, stmts: new Map() };
  if (entry !== cached) {
    statementCacheByDb.set(db, entry);
  }
  const existing = entry.stmts.get(sql);
  if (existing !== undefined) {
    entry.stmts.delete(sql);
    entry.stmts.set(sql, existing);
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
  entry.stmts.set(sql, stmt);
  return stmt;
}

function normalizeSafeIntegerRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  let normalized: Record<string, unknown> | undefined;
  for (const key in row) {
    if (!Object.hasOwn(row, key)) continue;
    const value: unknown = Reflect.get(row, key);
    if (typeof value === "bigint") {
      normalized ??= { ...row };
      normalized[key] =
        value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT
          ? Number(value)
          : value.toString();
    }
  }
  return normalized ?? row;
}

/**
 * Determine whether a SQL string is a read-only query (SELECT, EXPLAIN, VALUES,
 * WITH ... SELECT/EXPLAIN/VALUES, read-only PRAGMA, or dry-run PRAGMA optimize)
 * after stripping leading SQL comments.
 */
export function isNativeReadQuery(sql: string): boolean {
  return isReadOnlySqlStatement(sql);
}

/**
 * Execute a read query against a better-sqlite3 Database.
 *
 * @returns QueryResult containing rows and column metadata
 */
export function nativeExecuteRead(
  db: BetterSqliteDb,
  sql: string,
  params: unknown[] | Record<string, unknown> | undefined,
  log: ModuleLogger,
): Promise<QueryResult> {
  const start = Date.now();
  const supportsPragma = typeof db.pragma === "function";
  let shouldToggleQueryOnly = false;
  if (supportsPragma) {
    if (knownQueryOnlyOffByDb.has(db)) {
      shouldToggleQueryOnly = true;
      db.pragma("query_only = ON");
    } else {
      const prevQueryOnly = db.pragma("query_only", { simple: true });
      if (prevQueryOnly === 0 || prevQueryOnly === "0") {
        shouldToggleQueryOnly = true;
        db.pragma("query_only = ON");
      }
    }
  }

  try {
    const stmt = getCachedStatement(db, sql);
    const normalizedParams = normalizeSqliteParams(params);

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

    const rows: Record<string, unknown>[] = [];
    if (Array.isArray(rawRows)) {
      for (const rawRow of rawRows) {
        if (isRecord(rawRow)) {
          rows.push(normalizeSafeIntegerRow(rawRow));
        }
      }
    }

    return Promise.resolve({
      rows,
      columns: stmt
        .columns()
        .map((c) => ({ name: c.name, type: c.type ?? "unknown" })),
      executionTimeMs: Date.now() - start,
    });
  } catch (error: unknown) {
    return translateSqliteError(error, sql, "Query execution", log);
  } finally {
    if (supportsPragma && shouldToggleQueryOnly) {
      try {
        db.pragma("query_only = OFF");
        knownQueryOnlyOffByDb.add(db);
      } catch {
        knownQueryOnlyOffByDb.delete(db);
      }
    }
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
  if (sql.toLowerCase().includes("query_only")) {
    knownQueryOnlyOffByDb.delete(db);
  }

  try {
    const stmt = getCachedStatement(db, sql);
    const normalizedParams = normalizeSqliteParams(params);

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
          rows.push(normalizeSafeIntegerRow(row));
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
