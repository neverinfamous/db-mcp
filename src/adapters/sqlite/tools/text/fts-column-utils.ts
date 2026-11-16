/**
 * FTS5 Column Resolution & Error Translation Utilities
 *
 * Resolves column references against FTS5 schemas and translates SQLite FTS5
 * query errors into structured DbMcpErrors.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import {
  ResourceNotFoundError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { validateIdentifierReference } from "../column-validation.js";
import { splitUnquotedDots } from "../../schemas/fts/helpers-and-outputs.js";
import { resolveBareColumnName } from "./helpers.js";

/**
 * Resolve and validate a column reference against an FTS5 table's column list.
 * Supports quoted identifiers, case-insensitive matching, literal dotted column names,
 * and `table.column` / `schema.table.column` qualified references.
 */
export function isFtsAllColumnsWildcard(
  col: string,
  tableCols: string[],
  tableName: string,
  tableSchema?: string,
): boolean {
  const trimmed = col.trim();
  const unquoted = unquoteIdentifier(trimmed);
  if (tableCols.includes("*")) {
    return false;
  }
  if (trimmed === "*" || unquoted === "*") {
    return true;
  }
  if (!trimmed.endsWith(".*")) {
    return false;
  }
  try {
    validateIdentifierReference(trimmed.slice(0, -2) + ".__dummy__");
    const existingSet = new Set(["*"]);
    const bare = resolveBareColumnName(
      trimmed,
      unquoteIdentifier(tableName.trim()),
      existingSet,
      tableSchema !== undefined && tableSchema !== "" ? tableSchema : "main",
    );
    return bare === "*";
  } catch {
    return false;
  }
}

export function resolveFtsColumn(
  col: string,
  tableCols: string[],
  tableName: string,
  tableSchema?: string,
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
    tableSchema !== undefined && tableSchema !== "" ? tableSchema : "main",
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
 * invalid column filters, or missing external content tables/columns) into structured DbMcpErrors.
 */
export async function handleFtsQueryError(
  err: unknown,
  adapter: SqliteAdapter,
  tableName: string,
  createSql?: string,
  resolvedTarget?: { schema: string; table: string },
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
      err.message.includes("fts5: phrase queries are not supported") ||
      err.message.includes("fts5: NEAR queries are not supported") ||
      err.message.includes("table does not support scanning")
    ) {
      return new ValidationError(
        `Unsupported FTS5 query for table '${tableName}' configuration: ${err.message}`,
        "FTS_UNSUPPORTED_QUERY",
      );
    }
    const dotParts = splitUnquotedDots(tableName.trim());
    const hasSchemaPrefix =
      resolvedTarget !== undefined
        ? resolvedTarget.schema !== ""
        : dotParts.length === 2 && dotParts[0] !== "" && dotParts[1] !== "";
    const schemaPrefix = resolvedTarget
      ? resolvedTarget.schema !== ""
        ? `${quoteSingleIdentifier(resolvedTarget.schema)}.`
        : ""
      : hasSchemaPrefix
        ? `${quoteSingleIdentifier(unquoteIdentifier(dotParts[0] ?? "main"))}.`
        : "";
    const ftsBaseName = resolvedTarget
      ? resolvedTarget.table
      : hasSchemaPrefix
        ? unquoteIdentifier(dotParts[1] ?? tableName.trim())
        : unquoteIdentifier(tableName.trim());
    // Check if an external content table is missing a column referenced by FTS5 (SQLite aliases the content table as 'T')
    const extColMatch = /(?:no such column:\s*T\.([^\r\n]+?)(?:$|\r?\n|\s+-\s+)|Column 'T\.([^']+)'(?:\s+not found)?)/i.exec(
      err.message,
    );
    const rawMissingCol = (extColMatch?.[1] ?? extColMatch?.[2] ?? "").trim();
    if (rawMissingCol !== "") {
      const missingCol = unquoteIdentifier(rawMissingCol);
      let sqlText = createSql ?? "";
      if (!sqlText) {
        const createSqlRes = await adapter.executeReadQuery(
          `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [ftsBaseName],
        );
        const rawSql = createSqlRes.rows?.[0]?.["sql"];
        sqlText = typeof rawSql === "string" ? rawSql : "";
      }
      const contentMatch =
        /\bcontent\s*=\s*('(?:[^']|'')*'|"(?:[^"]|"")*"|\[[^\]]*\]|`[^`]*`|[a-zA-Z0-9_$.]+)(?=\s*(?:,|\)))/i.exec(
          sqlText,
        );
      const sourceTable = contentMatch?.[1]
        ? unquoteIdentifier(contentMatch[1])
        : "";
      const sourceDesc = sourceTable
        ? `external content table '${sourceTable}' for FTS table '${tableName}'`
        : `external content table for FTS table '${tableName}'`;
      return new ResourceNotFoundError(
        `Column '${missingCol}' not found in ${sourceDesc}`,
        "COLUMN_NOT_FOUND",
        {
          resourceType: "column",
          resourceName: missingCol,
          suggestion: sourceTable
            ? `Ensure column '${missingCol}' exists in source content table '${sourceTable}', or recreate the FTS index '${tableName}'.`
            : `Ensure column '${missingCol}' exists in the source content table, or recreate the FTS index '${tableName}'.`,
        },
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
          `SELECT sql FROM ${schemaPrefix}sqlite_master WHERE type='table' AND LOWER(name)=LOWER(?)`,
          [ftsBaseName],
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
          if (err.message.includes("SQL logic error")) {
            try {
              const srcColsRes = await adapter.executeReadQuery(
                `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(sourceTable)})`,
                [],
              );
              const srcCols = (srcColsRes.rows ?? []).map((r) =>
                String(r["name"]).toLowerCase(),
              );
              if (srcCols.length > 0) {
                const srcColSet = new Set(srcCols);
                const ftsColsRes = await adapter.executeReadQuery(
                  `PRAGMA ${schemaPrefix}table_info(${quoteSingleIdentifier(ftsBaseName)})`,
                  [],
                );
                const ftsCols = (ftsColsRes.rows ?? []).map((r) =>
                  String(r["name"]),
                );
                const missingCol = ftsCols.find(
                  (c) => !srcColSet.has(c.toLowerCase()),
                );
                if (missingCol !== undefined) {
                  return new ResourceNotFoundError(
                    `Column '${missingCol}' not found in external content table '${sourceTable}' for FTS table '${tableName}'`,
                    "COLUMN_NOT_FOUND",
                    {
                      resourceType: "column",
                      resourceName: missingCol,
                      suggestion: `Ensure column '${missingCol}' exists in source content table '${sourceTable}', or recreate the FTS index '${tableName}'.`,
                    },
                  );
                }
              }
            } catch {
              // Fall through to TABLE_NOT_FOUND
            }
          }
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
