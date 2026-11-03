/**
 * Text Case Tool
 *
 * Converts text column values to uppercase or lowercase.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  TextCaseOutputSchema,
  TextCaseSchema,
} from "../../schemas/text.js";
import {
  VALID_TEXT_CASE_MODES,
  resolveTextValidateTableExists,
  validateColumnExists,
  preprocessCaseParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";

/**
 * Change text case
 */
export function createTextCaseTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_case",
    description: "Convert text to uppercase or lowercase.",
    group: "text",
    inputSchema: TextCaseSchema,
    outputSchema: TextCaseOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Case"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextCaseSchema.parse(preprocessCaseParams(params));
        const queryParams: unknown[] = [];

        const rawMode = input.mode
          ? input.mode
              .trim()
              .replace(/^["'`]|["'`]$/g, "")
              .trim()
              .toLowerCase()
          : "";
        const normalizedMode =
          rawMode === "uppercase" ||
          rawMode === "touppercase" ||
          rawMode === "to_upper"
            ? "upper"
            : rawMode === "lowercase" ||
                rawMode === "tolowercase" ||
                rawMode === "to_lower"
              ? "lower"
              : rawMode;

        // Handler-side enum validation (schema uses z.string() to provide friendly error messages)
        if (
          !normalizedMode ||
          !VALID_TEXT_CASE_MODES.includes(
            normalizedMode as (typeof VALID_TEXT_CASE_MODES)[number],
          )
        ) {
          throw new ValidationError(
            `Invalid mode '${input.mode ?? ""}'. Must be one of: ${VALID_TEXT_CASE_MODES.join(", ")}`,
          );
        }

        // Validate and quote identifiers, then verify column exists
        const resolvedTarget = {
          table: input.table,
          column: input.column,
        };
        const tableCheck = await resolveTextValidateTableExists(
          adapter,
          resolvedTarget,
        );
        const effectiveTable = resolvedTarget.table;
        const effectiveColumn = resolvedTarget.column;
        const resolvedCol = await validateColumnExists(
          adapter,
          effectiveTable,
          effectiveColumn,
        );

        const table = formatRegexTable(effectiveTable, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns,
          tableCheck.schema,
        );
        const column =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);

        const valExpr = `CASE WHEN typeof(${column}) = 'blob' THEN CASE WHEN COALESCE(json_valid(${column}, 8), 0) = 1 THEN json(${column}) ELSE CAST(${column} AS TEXT) END ELSE ${column} END`;
        const sqlFunc = normalizedMode === "upper" ? "upper" : "lower";
        const caseExpr = `${sqlFunc}(substr(${valExpr}, 1, 10000)) AS __mcp_transformed__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          caseExpr,
        );
        if (input.conditions || input.whereClause) {
          const { whereSql, whereParams } = await buildRegexWhereClause(
            adapter,
            effectiveTable,
            table,
            tableCheck.table,
            input,
            existingColumns,
          );
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${String(input.limit)}`;
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${String(input.offset)}`;
        }

        const result = await adapter.executeReadQuery(sql, queryParams);

        const rows = result.rows ?? [];
        const n = rows.length;
        const results: { rowid: number | string; transformed: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            let transformed =
              row["__mcp_transformed__"] !== undefined
                ? row["__mcp_transformed__"]
                : row["transformed"];
            if (transformed !== null && transformed !== undefined) {
              if (transformed instanceof Uint8Array) {
                const slice = transformed.length > 300000 ? transformed.subarray(0, 300000) : transformed;
                transformed = new TextDecoder().decode(slice);
              } else if (typeof transformed !== "string") {
                if (typeof transformed === "object") {
                  try {
                    transformed = JSON.stringify(transformed, (_: string, v: unknown) => typeof v === 'bigint' ? v.toString() : v);
                  } catch {
                    transformed = "[unserializable]";
                  }
                } else {
                  transformed = typeof transformed === "string" ? transformed : (typeof transformed === "number" || typeof transformed === "boolean") ? String(transformed) : (typeof transformed === "bigint" ? transformed.toString() : "");
                }
              }

              if (typeof transformed === "string") {
                let strValue: string = transformed;
                strValue = normalizedMode === "upper" ? strValue.toUpperCase() : strValue.toLowerCase();
                if (strValue.length > 10000) {
                  strValue = truncateSurrogateSafe(strValue, 10000);
                }
                transformed = strValue;
              }
            }
            results.push({ rowid, transformed });
          }
        }

        return {
          success: true,
          rowCount: results.length,
          results,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
