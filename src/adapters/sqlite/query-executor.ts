/**
 * SQLite Query Executor
 *
 * Core query execution logic extracted from SqliteAdapter for modularity.
 * All functions operate on a sql.js Database instance passed as an argument.
 */

import type { Database } from "sql.js";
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
import { normalizeSqliteParams } from "../sqlite-helpers.js";

const RETURNING_REGEX = /\bRETURNING\b/i;
const INSERT_REGEX = /^\s*INSERT\s/i;

const log = createModuleLogger("SQLITE");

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
  const match = findSuggestion(message);

  // Truncate massive SQL strings to prevent error payload bloat
  const truncatedSql = sql.length > 2000 ? sql.slice(0, 2000) + "... [truncated]" : sql;

  // Extract table/column names if possible for better error messages
  const improvedMessage = `${operation} failed: ${message}`;
  const details: Record<string, unknown> = { sql: truncatedSql };

  if (match?.code === "TABLE_NOT_FOUND" || match?.code === "OBJECT_NOT_FOUND") {
    const tableName = match.match?.[2] ?? "unknown";
    throw new ResourceNotFoundError(
      match?.code === "OBJECT_NOT_FOUND" ? "Object not found" : `Table '${tableName}' not found`,
      match.code,
      {
        resourceType: match?.code === "OBJECT_NOT_FOUND" ? "object" : "table",
        resourceName: tableName,
        details,
        suggestion: match.suggestion,
        cause: error instanceof Error ? error : undefined,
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
        cause: error instanceof Error ? error : undefined,
      },
    );
  }

  if (match?.category === ErrorCategory.RESOURCE) {
    let resourceType = "resource";
    if (match.code?.startsWith("TABLE_")) resourceType = "table";
    else if (match.code?.startsWith("VIEW_")) resourceType = "view";
    else if (match.code?.startsWith("INDEX_")) resourceType = "index";
    else if (match.code?.startsWith("TRIGGER_")) resourceType = "trigger";
    else if (
      match.code?.startsWith("DATABASE_") ||
      match.code === "TOO_MANY_ATTACHED_DATABASES" ||
      match.code === "DB_LOCKED"
    )
      resourceType = "database";

    const rawMatchedName = match.match?.[2] ?? match.match?.[1];
    const quoteChar = match.match?.[1];
    const resourceName =
      rawMatchedName !== undefined
        ? quoteChar === '"'
          ? rawMatchedName.replace(/""/g, '"')
          : quoteChar === "'"
            ? rawMatchedName.replace(/''/g, "'")
            : rawMatchedName
        : "unknown";

    throw new ResourceNotFoundError(
      improvedMessage,
      match?.code ?? "RESOURCE_NOT_FOUND",
      {
        resourceType,
        resourceName,
        details,
        suggestion: match.suggestion,
        cause: error instanceof Error ? error : undefined,
      },
    );
  }

  const loggerToUse = overrideLog ?? log;
  loggerToUse.error(`${operation} failed: ${message}`, {
    code: ERROR_CODES.DB.QUERY_FAILED.full,
  });

  if (match?.category === ErrorCategory.VALIDATION) {
    throw new ValidationError(improvedMessage, match?.code ?? "VALIDATION_ERROR", {
      suggestion: match.suggestion,
      details,
      cause: error instanceof Error ? error : undefined,
    });
  }

  if (match?.category === ErrorCategory.CONNECTION) {
    throw new ConnectionError(improvedMessage, match?.code ?? "CONNECTION_ERROR", {
      suggestion: match.suggestion,
      details,
      cause: error instanceof Error ? error : undefined,
    });
  }

  throw new QueryError(improvedMessage, match?.code ?? "DB_QUERY_FAILED", {
    sql: truncatedSql,
    cause: error instanceof Error ? error : undefined,
    suggestion: match?.suggestion,
  });
}

/** sql.js binding parameter types */
type SqlJsParams = (string | number | null | Uint8Array)[] | Record<string, string | number | null | Uint8Array> | undefined;

/**
 * Convert sql.js query results to row objects.
 * Shared between executeRead and executeGeneral to eliminate duplication.
 */
export function rowsFromSqlJsResult(result: {
  columns: string[];
  values: unknown[][];
}): Record<string, unknown>[] {
  const numRows = result.values.length;
  const rows = new Array<Record<string, unknown>>(numRows);
  const cols = result.columns;
  const numCols = cols.length;

  for (let i = 0; i < numRows; i++) {
    const rowObj: Record<string, unknown> = {};
    const rowValues = result.values[i];
    if (rowValues) {
      for (let j = 0; j < numCols; j++) {
        const col = cols[j];
        if (col !== undefined) {
          const val = rowValues[j];
          if (val instanceof Uint8Array) {
            rowObj[col] = Buffer.from(val);
          } else {
            rowObj[col] = val;
          }
        }
      }
    }
    rows[i] = rowObj;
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
    const normalizedParams = normalizeSqliteParams(params) as SqlJsParams;
    const stmt = db.prepare(sql, normalizedParams);
    
    try {
      if (!stmt.step()) {
        return Promise.resolve({
          rows: [],
          executionTimeMs: Date.now() - start,
        });
      }

      const columns: ColumnInfo[] = stmt.getColumnNames().map((name) => ({
        name,
        type: "unknown",
      }));
      
      const rows: Record<string, unknown>[] = [];
      const colNames = stmt.getColumnNames();
      
      do {
        const row = stmt.get();
        const rowObj: Record<string, unknown> = {};
        for (let j = 0; j < colNames.length; j++) {
          const col = colNames[j];
          if (col !== undefined) {
            const val = row[j];
            if (val instanceof Uint8Array) {
              rowObj[col] = Buffer.from(val);
            } else {
              rowObj[col] = val;
            }
          }
        }
        rows.push(rowObj);
      } while (stmt.step());

      return Promise.resolve({
        rows,
        columns,
        executionTimeMs: Date.now() - start,
      });
    } finally {
      stmt.free();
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
    const normalizedParams = normalizeSqliteParams(params) as SqlJsParams;
    const rows: Record<string, unknown>[] = [];
    let lastInsertId: number | undefined;
    const stmt = db.prepare(sql, normalizedParams);

    try {
      if (RETURNING_REGEX.test(sql)) {
        if (stmt.step()) {
          const colNames = stmt.getColumnNames();
          do {
            if (rows.length < 50) {
              const row = stmt.get();
              const rowObj: Record<string, unknown> = {};
              for (let j = 0; j < colNames.length; j++) {
                const col = colNames[j];
                if (col !== undefined) {
                  const val = row[j];
                  if (val instanceof Uint8Array) {
                    rowObj[col] = Buffer.from(val);
                  } else {
                    rowObj[col] = val;
                  }
                }
              }
              rows.push(rowObj);
            }
          } while (stmt.step());
        }
      } else {
        stmt.step();
      }

      if (INSERT_REGEX.test(sql) && !RETURNING_REGEX.test(sql)) {
        try {
          const rowidResult = db.exec("SELECT last_insert_rowid()");
          if (rowidResult[0]?.values[0]) {
            lastInsertId = Number(rowidResult[0].values[0][0]);
          }
        } catch {
          // Ignore if not supported
        }
      }
    } finally {
      stmt.free();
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
    const normalizedParams = normalizeSqliteParams(params) as SqlJsParams;
    if (normalizedParams !== undefined) {
      const stmt = db.prepare(sql, normalizedParams);
      try {
        if (!stmt.step()) {
          return Promise.resolve({
            rowsAffected: db.getRowsModified(),
            executionTimeMs: Date.now() - start,
          });
        }

        const rows: Record<string, unknown>[] = [];
        const colNames = stmt.getColumnNames();
        do {
          const row = stmt.get();
          const rowObj: Record<string, unknown> = {};
          for (let j = 0; j < colNames.length; j++) {
            const col = colNames[j];
            if (col !== undefined) {
              const val = row[j];
              rowObj[col] = val instanceof Uint8Array ? Buffer.from(val) : val;
            }
          }
          rows.push(rowObj);
        } while (stmt.step());

        return Promise.resolve({
          rows,
          executionTimeMs: Date.now() - start,
        });
      } finally {
        stmt.free();
      }
    }

    const results = db.exec(sql);

    if (results.length === 0) {
      return Promise.resolve({
        rowsAffected: db.getRowsModified(),
        executionTimeMs: Date.now() - start,
      });
    }

    const firstResult = results[0];
    if (!firstResult) {
      return Promise.resolve({
        rowsAffected: db.getRowsModified(),
        executionTimeMs: Date.now() - start,
      });
    }

    const rows = rowsFromSqlJsResult(firstResult);

    return Promise.resolve({
      rows,
      executionTimeMs: Date.now() - start,
    });
  } catch (error: unknown) {
    translateSqliteError(error, sql, "Query");
  }
}
