/**
 * SQLite Query Executor
 *
 * Core query execution logic extracted from SqliteAdapter for modularity.
 * All functions operate on a sql.js Database instance passed as an argument.
 */

import type { Database, Statement } from "sql.js";
import {
  acquireWasmStatement,
  clearWasmStatementCache,
  readCachedLastInsertId,
  releaseWasmStatement,
} from "./wasm-stmt-cache.js";
import type { QueryResult, ColumnInfo } from "../../types/index.js";
import {
  DbMcpError,
  QueryError,
  ResourceNotFoundError,
  ValidationError,
  ConnectionError,
  findSuggestion,
} from "../../utils/errors/index.js";
import { ErrorCategory } from "../../utils/errors/categories.js";
import { createModuleLogger, ERROR_CODES } from "../../utils/logger/index.js";
import type { ModuleLogger } from "../../utils/logger/index.js";
import {
  normalizeSingleParamValue,
  setSafeOwnProp,
} from "../sqlite-helpers.js";
import { redactString } from "../../utils/redaction.js";
import { isRecord } from "../../utils/type-guards.js";

const RETURNING_REGEX = /\bRETURNING\b/i;
const INSERT_REGEX = /^\s*INSERT\s/i;
const DDL_CLEAR_REGEX = /^\s*(?:CREATE|ALTER|DROP|VACUUM|ATTACH|DETACH)\b/i;

const log = createModuleLogger("SQLITE");

function inferResourceType(code: string | undefined): string {
  if (code?.startsWith("TABLE_")) return "table";
  if (code?.startsWith("VIEW_")) return "view";
  if (code?.startsWith("INDEX_")) return "index";
  if (code?.startsWith("TRIGGER_")) return "trigger";
  if (
    code?.startsWith("DATABASE_") ||
    code === "TOO_MANY_ATTACHED_DATABASES" ||
    code === "DB_LOCKED"
  ) {
    return "database";
  }
  return "resource";
}

function unquoteMatchedResourceName(match: RegExpMatchArray | null | undefined): string {
  const rawMatchedName = match?.[2] ?? match?.[1];
  if (rawMatchedName === undefined) return "unknown";
  const quoteChar = match?.[1];
  if (quoteChar === '"') return rawMatchedName.replace(/""/g, '"');
  if (quoteChar === "'") return rawMatchedName.replace(/''/g, "'");
  return rawMatchedName;
}

function throwResourceNotFoundIfMatched(
  match: ReturnType<typeof findSuggestion>,
  improvedMessage: string,
  details: Record<string, unknown>,
  cause: Error | undefined,
): void {
  if (match?.code === "TABLE_NOT_FOUND" || match?.code === "OBJECT_NOT_FOUND") {
    const tableName = match.match?.[2] ?? "unknown";
    throw new ResourceNotFoundError(
      match.code === "OBJECT_NOT_FOUND"
        ? "Object not found"
        : `Table '${tableName}' not found`,
      match.code,
      {
        resourceType: match.code === "OBJECT_NOT_FOUND" ? "object" : "table",
        resourceName: tableName,
        details,
        suggestion: match.suggestion,
        cause,
      },
    );
  }
  if (match?.code === "COLUMN_NOT_FOUND") {
    const colName = match.match?.[2] ?? "unknown";
    throw new ResourceNotFoundError(
      `Column '${colName}' not found`,
      "COLUMN_NOT_FOUND",
      {
        resourceType: "column",
        resourceName: colName,
        details,
        suggestion: match.suggestion,
        cause,
      },
    );
  }
  if (match?.category === ErrorCategory.RESOURCE) {
    throw new ResourceNotFoundError(
      improvedMessage,
      match.code ?? "RESOURCE_NOT_FOUND",
      {
        resourceType: inferResourceType(match.code),
        resourceName: unquoteMatchedResourceName(match.match),
        details,
        suggestion: match.suggestion,
        cause,
      },
    );
  }
}

/**
 * Helper to translate raw SQLite errors into typed db-mcp errors with better messages.
 */
export function translateSqliteError(
  error: unknown,
  sql: string,
  operation: string,
  overrideLog?: ModuleLogger,
): never {
  if (error instanceof DbMcpError) {
    throw error;
  }
  const message = error instanceof Error ? error.message : String(error);
  const safeMessage = redactString(message);
  const match = findSuggestion(message);
  const truncatedSql =
    sql.length > 2000 ? sql.slice(0, 2000) + "... [truncated]" : sql;
  const safeSql = redactString(truncatedSql);
  const improvedMessage = `${operation} failed: ${safeMessage}`;
  const details: Record<string, unknown> = { sql: safeSql };
  const cause = error instanceof Error ? error : undefined;

  throwResourceNotFoundIfMatched(match, improvedMessage, details, cause);

  const loggerToUse = overrideLog ?? log;
  loggerToUse.error(improvedMessage, {
    code: ERROR_CODES.DB.QUERY_FAILED.full,
  });

  if (match?.category === ErrorCategory.VALIDATION) {
    throw new ValidationError(improvedMessage, match.code ?? "VALIDATION_ERROR", {
      suggestion: match.suggestion,
      details,
      cause,
    });
  }

  if (match?.category === ErrorCategory.CONNECTION) {
    throw new ConnectionError(improvedMessage, match.code ?? "CONNECTION_ERROR", {
      suggestion: match.suggestion,
      details,
      cause,
    });
  }

  throw new QueryError(improvedMessage, match?.code ?? "DB_QUERY_FAILED", {
    sql: safeSql,
    cause,
    suggestion: match?.suggestion,
  });
}

/** sql.js binding parameter types */
type SqlJsValue = string | number | null | Uint8Array;
type SqlJsParams = SqlJsValue[] | Record<string, SqlJsValue> | undefined;

function toSqlJsValue(val: unknown): SqlJsValue {
  if (val === null || val === undefined) return null;
  if (
    typeof val === "string" ||
    typeof val === "number" ||
    val instanceof Uint8Array
  ) {
    return val;
  }
  if (typeof val === "bigint") {
    return val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (typeof val === "boolean") return val ? 1 : 0;
  if (typeof val === "symbol") return val.toString();
  if (typeof val === "object") return JSON.stringify(val);
  return "";
}

function normalizeAndConvertToSqlJs(p: unknown): SqlJsValue {
  if (p === null || p === undefined) return null;
  if (typeof p === "string") return p;
  if (typeof p === "boolean") return p ? 1 : 0;
  if (typeof p === "number") {
    return toSqlJsValue(normalizeSingleParamValue(p));
  }
  if (typeof p === "bigint") {
    return toSqlJsValue(normalizeSingleParamValue(p));
  }
  if (p instanceof Uint8Array) return p;
  return toSqlJsValue(normalizeSingleParamValue(p));
}

function toSqlJsParams(
  params?: unknown[] | Record<string, unknown>,
): SqlJsParams {
  if (params === undefined) return undefined;
  if (Array.isArray(params)) {
    const out: SqlJsValue[] = new Array<SqlJsValue>(params.length);
    for (let i = 0; i < params.length; i++) {
      out[i] = normalizeAndConvertToSqlJs(params[i]);
    }
    return out;
  }
  if (isRecord(params)) {
    const out: Record<string, SqlJsValue> = {};
    for (const k in params) {
      if (!Object.hasOwn(params, k)) continue;
      const converted = normalizeAndConvertToSqlJs(params[k]);
      setSafeOwnProp(out, k, converted);
      // sql.js requires :, @, or $ prefixes on bound object keys, unlike better-sqlite3
      if (
        k.length > 0 &&
        !k.startsWith(":") &&
        !k.startsWith("@") &&
        !k.startsWith("$")
      ) {
        if (!Object.hasOwn(params, `:${k}`)) {
          setSafeOwnProp(out, `:${k}`, converted);
        }
        if (!Object.hasOwn(params, `@${k}`)) {
          setSafeOwnProp(out, `@${k}`, converted);
        }
        if (!Object.hasOwn(params, `$${k}`)) {
          setSafeOwnProp(out, `$${k}`, converted);
        }
      }
    }
    return out;
  }
  return undefined;
}

function buildRowFromValues(
  cols: readonly string[],
  values: readonly unknown[],
): Record<string, unknown> {
  const rowObj: Record<string, unknown> = {};
  for (let j = 0; j < cols.length; j++) {
    const col = cols[j];
    if (col === undefined) continue;
    const val = values[j];
    setSafeOwnProp(
      rowObj,
      col,
      val instanceof Uint8Array
        ? Buffer.from(val.buffer, val.byteOffset, val.byteLength)
        : val,
    );
  }
  return rowObj;
}

function collectStatementRows(
  stmt: Statement,
  maxRows?: number,
  precomputedColNames?: readonly string[],
): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = [];
  const colNames = precomputedColNames ?? stmt.getColumnNames();
  do {
    if (maxRows === undefined || rows.length < maxRows) {
      rows.push(buildRowFromValues(colNames, stmt.get()));
    }
  } while (stmt.step());
  return rows;
}

function readLastInsertId(db: Database): number | undefined {
  return readCachedLastInsertId(db);
}

/**
 * Convert sql.js query results to row objects.
 */
export function rowsFromSqlJsResult(result: {
  columns: string[];
  values: unknown[][];
}): Record<string, unknown>[] {
  const numRows = result.values.length;
  const rows = new Array<Record<string, unknown>>(numRows);
  const cols = result.columns;

  for (let i = 0; i < numRows; i++) {
    const rowValues = result.values[i];
    rows[i] = rowValues ? buildRowFromValues(cols, rowValues) : {};
  }
  return rows;
}

/**
 * Execute a read-only query against a sql.js Database.
 */
export function executeRead(
  db: Database,
  sql: string,
  params?: unknown[] | Record<string, unknown>,
): Promise<QueryResult> {
  const start = Date.now();

  try {
    const normalizedParams = toSqlJsParams(params);
    const { stmt, cached } = acquireWasmStatement(db, sql, normalizedParams);
    let threw = false;

    try {
      if (!stmt.step()) {
        return Promise.resolve({
          rows: [],
          executionTimeMs: Date.now() - start,
        });
      }

      const colNames = stmt.getColumnNames();
      const rows = collectStatementRows(stmt, undefined, colNames);
      const columns: ColumnInfo[] = new Array<ColumnInfo>(colNames.length);
      for (let i = 0; i < colNames.length; i++) {
        const name = colNames[i];
        if (name !== undefined) {
          columns[i] = { name, type: "unknown" };
        }
      }

      return Promise.resolve({
        rows,
        columns,
        executionTimeMs: Date.now() - start,
      });
    } catch (err) {
      threw = true;
      throw err;
    } finally {
      releaseWasmStatement(db, sql, stmt, cached, threw);
    }
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Query execution");
  }
}

/**
 * Execute a write query against a sql.js Database.
 *
 * @returns QueryResult with rowsAffected count
 */
export function executeWrite(
  db: Database,
  sql: string,
  params?: unknown[] | Record<string, unknown>,
): Promise<QueryResult> {
  const start = Date.now();

  try {
    const normalizedParams = toSqlJsParams(params);
    let rows: Record<string, unknown>[] = [];
    let lastInsertId: number | undefined;
    const { stmt, cached } = acquireWasmStatement(db, sql, normalizedParams);
    let threw = false;

    try {
      const hasReturning = RETURNING_REGEX.test(sql);
      if (hasReturning) {
        if (stmt.step()) {
          rows = collectStatementRows(stmt, 50);
        }
      } else {
        stmt.step();
      }

      if (!hasReturning && INSERT_REGEX.test(sql)) {
        lastInsertId = readLastInsertId(db);
      }
    } catch (err) {
      threw = true;
      throw err;
    } finally {
      releaseWasmStatement(db, sql, stmt, cached, threw);
      if (DDL_CLEAR_REGEX.test(sql)) {
        clearWasmStatementCache(db);
      }
    }

    const changes = db.getRowsModified();
    const result: QueryResult = {
      rows,
      rowsAffected: changes,
      executionTimeMs: Date.now() - start,
    };
    if (lastInsertId !== undefined) {
      result.lastInsertId = lastInsertId;
    }
    return Promise.resolve(result);
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Write query");
  }
}

/**
 * Execute any query (for admin operations) against a sql.js Database.
 *
 * Returns rows if the statement produces results, otherwise rowsAffected.
 */
export function executeGeneral(
  db: Database,
  sql: string,
  params?: unknown[] | Record<string, unknown>,
): Promise<QueryResult> {
  const start = Date.now();

  try {
    const normalizedParams = toSqlJsParams(params);
    if (normalizedParams !== undefined) {
      const stmt = db.prepare(sql, normalizedParams);
      try {
        if (!stmt.step()) {
          return Promise.resolve({
            rowsAffected: db.getRowsModified(),
            executionTimeMs: Date.now() - start,
          });
        }
        return Promise.resolve({
          rows: collectStatementRows(stmt),
          executionTimeMs: Date.now() - start,
        });
      } finally {
        stmt.free();
      }
    }

    const results = db.exec(sql);
    const firstResult = results[0];
    if (!firstResult) {
      return Promise.resolve({
        rowsAffected: db.getRowsModified(),
        executionTimeMs: Date.now() - start,
      });
    }

    return Promise.resolve({
      rows: rowsFromSqlJsResult(firstResult),
      executionTimeMs: Date.now() - start,
    });
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Query");
  }
}
