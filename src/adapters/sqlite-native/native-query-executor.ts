/**
 * Native SQLite Query Executor
 *
 * Core query execution logic extracted from NativeSqliteAdapter for modularity.
 * All functions operate on a better-sqlite3 Database instance passed as an argument.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import type { QueryResult } from "../../types/index.js";
import type { ModuleLogger } from "../../utils/logger/index.js";
import { normalizeSqliteParams, stripSqlComments } from "../sqlite-helpers.js";
import { extractMainStatementAfterWith } from "../query-validation.js";
import { translateSqliteError } from "../sqlite/query-executor.js";
import { ValidationError } from "../../utils/errors/index.js";
import { isRecord } from "../../utils/type-guards.js";

const READ_ONLY_PRAGMA_FN_PATTERN =
  /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)\s*\.\s*)?["'`[]?(?:table_info|table_xinfo|table_list|index_list|index_info|index_xinfo|foreign_key_list|foreign_key_check|integrity_check|quick_check|database_list|compile_options|function_list|module_list|pragma_list|collation_list)["'`\]]?\s*\(/i;

const MUTATING_ARG_LESS_PRAGMA_PATTERN =
  /^\s*PRAGMA\s+(?:(?:"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[\w_]+)\s*\.\s*)?["'`[]?(?:wal_checkpoint|optimize|incremental_vacuum|shrink_memory)["'`\]]?(?:\s*;|\s*$)/i;

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

function normalizeSafeIntegerRow(
  row: Record<string, unknown>,
): Record<string, unknown> {
  let normalized: Record<string, unknown> | undefined;
  for (const [key, value] of Object.entries(row)) {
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
 * WITH ... SELECT/VALUES, or read-only PRAGMA) after stripping leading SQL comments.
 */
export function isNativeReadQuery(sql: string): boolean {
  const cleanSql = stripSqlComments(sql).replace(/^[;\s]+/, "").trim();
  const cleanUpper = cleanSql.toUpperCase();

  if (cleanUpper.startsWith("PRAGMA")) {
    if (cleanSql.includes("=") || cleanSql.includes("(")) {
      return READ_ONLY_PRAGMA_FN_PATTERN.test(cleanSql);
    }
    return !MUTATING_ARG_LESS_PRAGMA_PATTERN.test(cleanSql);
  }

  if (
    cleanUpper.startsWith("SELECT") ||
    cleanUpper.startsWith("EXPLAIN") ||
    cleanUpper.startsWith("VALUES")
  ) {
    return true;
  }

  if (cleanUpper.startsWith("WITH")) {
    const mainStmt = extractMainStatementAfterWith(cleanSql);
    return mainStmt !== null && /^\s*(?:SELECT|VALUES)\b/i.test(mainStmt);
  }

  return false;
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

  try {
    const stmt = db.prepare(sql);
    const normalizedParams = normalizeSqliteParams(params);
    
    // Some PRAGMAs might not return data (reader is false). Executing them in a read context is a violation.
    if (!stmt.reader) {
      throw new ValidationError(
        "Read-only mode: Statement does not return data",
        "DB_READ_ONLY_VIOLATION"
      );
    }

    if (typeof stmt.safeIntegers === "function") {
      stmt.safeIntegers(true);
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
      rows: Array.isArray(rows)
        ? rows.filter(isRecord).map(normalizeSafeIntegerRow)
        : [],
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
      if (typeof stmt.safeIntegers === "function") {
        stmt.safeIntegers(true);
      }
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
