import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
  ExtensionNotAvailableError,
} from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { validateIdentifierReference } from "../column-validation.js";
import { resolveBareColumnName } from "./helpers.js";

/**
 * Check if FTS5 is available (native backend only)
 */
export function isFts5Available(adapter: SqliteAdapter): boolean {
  return adapter.isNativeBackend();
}

/**
 * Check if an error is due to FTS5 module being unavailable
 */
export function isFts5UnavailableError(error: unknown): boolean {
  return (
    error instanceof Error &&
    error.message.toLowerCase().includes("no such module: fts5")
  );
}

/**
 * Creates an ExtensionNotAvailableError for FTS5 unavailability in WASM mode.
 */
export function createFts5UnavailableError(): ExtensionNotAvailableError {
  return new ExtensionNotAvailableError("FTS5", {
    wasmLimitation: true,
    suggestion: "FTS5 requires native SQLite backend (--sqlite-native). WASM mode (sql.js) does not include this module."
  });
}

/**
 * Throws an ExtensionNotAvailableError for FTS5 unavailability in WASM mode.
 */
export function throwFts5UnavailableError(): never {
  throw createFts5UnavailableError();
}

/**
 * Verify a table is actually an FTS5 virtual table
 * @throws ValidationError if it is not an FTS5 table
 */
export async function verifyFts5Table(
  adapter: SqliteAdapter,
  tableName: string,
  resolved?: { schema: string; table: string },
): Promise<string> {
  let schema: string | null = null;
  let tableBaseName: string;

  if (resolved) {
    schema = resolved.schema !== "" ? resolved.schema : null;
    tableBaseName = resolved.table;
  } else {
    const { parseTableReference, unquoteIdentifier } = await import("../../../../utils/identifiers.js");
    const parsed = parseTableReference(tableName);
    if (parsed.schema) {
      const dbList = await adapter.executeReadQuery("PRAGMA database_list");
      const isRealSchema = (dbList.rows ?? []).some(
        (r) => String(r["name"]).toLowerCase() === parsed.schema?.toLowerCase(),
      );
      if (isRealSchema) {
        schema = parsed.schema;
        tableBaseName = parsed.table;
      } else {
        tableBaseName = unquoteIdentifier(tableName);
      }
    } else {
      tableBaseName = parsed.schema === "" ? unquoteIdentifier(tableName) : parsed.table;
    }
  }

  const masterTable = schema ? `"${schema.replace(/"/g, '""')}".sqlite_schema` : "sqlite_schema";
  const sql = `SELECT type, sql FROM ${masterTable} WHERE LOWER(name)=LOWER(?)`;
  const result = await adapter.executeReadQuery(sql, [tableBaseName]);
  const rows = result.rows ?? [];
  const row = rows.find((r) => String(r["type"]).toLowerCase() === "table") ?? rows[0];
  if (!row) {
    const isSystemSchemaTable = [
      "sqlite_master",
      "sqlite_schema",
      "sqlite_temp_master",
      "sqlite_temp_schema",
    ].includes(tableBaseName.toLowerCase());
    if (resolved !== undefined || isSystemSchemaTable) {
      throw new ValidationError(`Table '${tableName}' is not an FTS5 virtual table`, "VALIDATION_ERROR", {
        suggestion: "This tool can only be used with FTS5 virtual tables."
      });
    }
    throw new ResourceNotFoundError(`Table '${tableName}' does not exist`, "TABLE_NOT_FOUND", {
      suggestion: "Run sqlite_list_tables to see available tables.",
      resourceType: "table",
      resourceName: tableName
    });
  }
  const rawSql = row["sql"];
  const rawCreateSql = typeof rawSql === "string" ? rawSql : "";
  const tableSql = rawCreateSql.toLowerCase();
  if (
    String(row["type"]).toLowerCase() !== "table" ||
    !/create\s+virtual\s+table\s+(?:[\s\S]+?\s+)?using\s+fts5\b/.test(tableSql)
  ) {
    throw new ValidationError(`Table '${tableName}' is not an FTS5 virtual table`, "VALIDATION_ERROR", {
      suggestion: "This tool can only be used with FTS5 virtual tables."
    });
  }
  return rawCreateSql;
}

/**
 * Resolve and validate a column reference against an FTS5 table's column list.
 * Supports quoted identifiers, case-insensitive matching, literal dotted column names,
 * and `table.column` qualified references.
 */
export function resolveFtsColumn(
  col: string,
  tableCols: string[],
  tableName: string,
): { bareCol: string; colIdx: number } {
  if (col.includes("\x00")) {
    validateIdentifierReference(col);
  }
  const unquoted = unquoteIdentifier(col.trim());
  if (unquoted.length > 0) {
    let idx = tableCols.indexOf(unquoted);
    if (idx === -1) {
      idx = tableCols.findIndex(
        (c) => c.toLowerCase() === unquoted.toLowerCase(),
      );
    }
    if (idx !== -1) {
      return { bareCol: tableCols[idx] ?? unquoted, colIdx: idx };
    }
  }
  validateIdentifierReference(col);
  const existingSet = new Set(tableCols.map((c) => c.toLowerCase()));
  const bare = resolveBareColumnName(
    col,
    unquoteIdentifier(tableName.trim()),
    existingSet,
  );
  let idx = tableCols.indexOf(bare);
  if (idx === -1) {
    idx = tableCols.findIndex((c) => c.toLowerCase() === bare.toLowerCase());
  }
  if (idx === -1) {
    throw new ResourceNotFoundError(
      `Column '${col}' not found in FTS table '${tableName}'`,
      "COLUMN_NOT_FOUND",
      {
        suggestion: "Ensure the column exists in the FTS table schema.",
        resourceType: "column",
        resourceName: col,
      },
    );
  }
  return { bareCol: tableCols[idx] ?? bare, colIdx: idx };
}

/**
 * Translates SQLite FTS5 query errors (syntax, detail=none/column restrictions,
 * invalid column filters, or missing external content tables) into structured DbMcpErrors.
 */
export async function handleFtsQueryError(
  err: unknown,
  adapter: SqliteAdapter,
  tableName: string,
  createSql?: string,
): Promise<unknown> {
  if (err instanceof Error) {
    if (err.message.includes("fts5: syntax error")) {
      return new ValidationError(
        `Invalid FTS5 search query syntax: ${err.message}`,
        "FTS_SYNTAX_ERROR",
      );
    }
    if (
      err.message.includes("fts5: column queries are not supported") ||
      err.message.includes("fts5: phrase queries are not supported")
    ) {
      return new ValidationError(
        `Unsupported FTS5 query for table '${tableName}' configuration: ${err.message}`,
        "FTS_UNSUPPORTED_QUERY",
      );
    }
    if (
      err.message.includes("no such column") ||
      err.message.includes("unknown special query")
    ) {
      return new ValidationError(
        `Invalid column filter or query syntax in FTS5 search: ${err.message}`,
        "FTS_INVALID_FILTER",
      );
    }
    if (
      err.message.includes("SQL logic error") ||
      /no such table|Table '.*' not found/i.test(err.message)
    ) {
      let sqlText = createSql ?? "";
      if (!sqlText) {
        const createSqlRes = await adapter.executeReadQuery(
          `SELECT sql FROM sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [unquoteIdentifier(tableName.trim())],
        );
        const rawSql = createSqlRes.rows?.[0]?.["sql"];
        sqlText = typeof rawSql === "string" ? rawSql : "";
      }
      const contentMatch = /\bcontent\s*=\s*('(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`[^`]*`|[a-zA-Z0-9_$.]+)(?=\s*(?:,|\)))/i.exec(
        sqlText,
      );
      if (contentMatch?.[1]) {
        const sourceTable = unquoteIdentifier(contentMatch[1]);
        if (sourceTable !== "") {
          return new ResourceNotFoundError(
            `Source content table '${sourceTable}' not found for external content FTS table '${tableName}'`,
            "TABLE_NOT_FOUND",
            {
              resourceType: "table",
              resourceName: sourceTable,
              suggestion: `Recreate the missing content table '${sourceTable}' or drop the FTS index '${tableName}'.`,
            },
          );
        }
      }
    }
  }
  return err;
}
