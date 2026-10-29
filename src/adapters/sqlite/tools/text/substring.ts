import {
  resolveTextValidateTableExists,
  validateColumnExists,
  preprocessSubstringParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  TextSubstringOutputSchema,
  TextSubstringSchema,
} from "../../schemas/text.js";

/**
 * Extract substring
 */
export function createTextSubstringTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_text_substring",
    description: "Extract a substring from text column using substr().",
    group: "text",
    inputSchema: TextSubstringSchema,
    outputSchema: TextSubstringOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Substring"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextSubstringSchema.parse(
          preprocessSubstringParams(params),
        );
        const queryParams: unknown[] = [];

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
        let substrExpr = "";
        if (input.length !== undefined) {
          if (input.length < 0 || input.start <= 0) {
            substrExpr = `substr(substr(${valExpr}, ?, ?), 1, 10000) AS __mcp_substring__`;
            queryParams.push(input.start, input.length);
          } else {
            const safeLength = input.length > 10000 ? 10000 : input.length;
            substrExpr = `substr(${valExpr}, ?, ?) AS __mcp_substring__`;
            queryParams.push(input.start, safeLength);
          }
        } else {
          substrExpr = `substr(substr(${valExpr}, ?), 1, 10000) AS __mcp_substring__`;
          queryParams.push(input.start);
        }

        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          substrExpr,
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
        const results: { rowid: number | string; substring: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            let substring =
              row["__mcp_substring__"] !== undefined
                ? row["__mcp_substring__"]
                : row["substring"];
            if (substring instanceof Uint8Array) {
              const slice = substring.length > 300000 ? substring.subarray(0, 300000) : substring;
              substring = new TextDecoder().decode(slice);
            }
            if (typeof substring === "string" && substring.length > 10000) {
              substring = truncateSurrogateSafe(substring, 10000);
            }
            results.push({ rowid, substring });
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

