/**
 * Native SQLite Query Executor
 *
 * Core query execution logic extracted from NativeSqliteAdapter for modularity.
 * All functions operate on a better-sqlite3 Database instance passed as an argument.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import type { QueryResult } from "../../types/index.js";
import type { ModuleLogger } from "../../utils/logger/index.js";
import { normalizeSqliteParams } from "../sqlite-helpers.js";
import { translateSqliteError } from "../sqlite/query-executor.js";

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

  try {
    const stmt = db.prepare(sql);
    const normalizedParams = normalizeSqliteParams(params);
    
    // Some PRAGMAs might not return data (reader is false), calling .all() on them throws
    if (!stmt.reader) {
      if (Array.isArray(normalizedParams)) {
        stmt.run(...normalizedParams);
      } else if (normalizedParams) {
        stmt.run(normalizedParams);
      } else {
        stmt.run();
      }
      return Promise.resolve({
        rows: [],
        columns: [],
        executionTimeMs: Date.now() - start,
      });
    }

    let rows;
    if (Array.isArray(normalizedParams)) {
      rows = stmt.all(...normalizedParams);
    } else if (normalizedParams) {
      rows = stmt.all(normalizedParams);
    } else {
      rows = stmt.all();
    }

    return Promise.resolve({
      rows: Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [],
      columns: stmt
        .columns()
        .map((c) => ({ name: c.name, type: c.type ?? "unknown" })),
      executionTimeMs: Date.now() - start,
    });
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Query execution", log);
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

  try {
    const stmt = db.prepare(sql);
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
        if (rowsAffected < 50) {
          rows.push(row as Record<string, unknown>);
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
  const trimmed = sql.trim().toUpperCase();
  if (
    trimmed.startsWith("SELECT") ||
    trimmed.startsWith("PRAGMA") ||
    trimmed.startsWith("EXPLAIN")
  ) {
    return nativeExecuteRead(db, sql, params, log);
  }
  return nativeExecuteWrite(db, sql, params, log);
}
