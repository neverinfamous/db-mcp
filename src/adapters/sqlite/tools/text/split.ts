/**
 * Text Split Tool
 *
 * Splits a text column by delimiter into array results.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/identifiers.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  TextSplitOutputSchema,
  TextSplitSchema,
} from "../../schemas/text.js";
import {
  validateColumnExists,
  resolveTextValidateTableExists,
  preprocessSplitParams,
  getTableColumnSet,
  formatRegexTable,
  resolveBareColumnName,
  extractRowId,
  buildRegexSelectSql,
  buildRegexWhereClause,
  truncateSurrogateSafe,
} from "./helpers.js";

/**
 * Split text into array
 */
export function createTextSplitTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_split",
    description: "Split a text column by delimiter into array results.",
    group: "text",
    inputSchema: TextSplitSchema,
    outputSchema: TextSplitOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Text Split"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextSplitSchema.parse(preprocessSplitParams(params));
        const queryParams: unknown[] = [];
        // Validate and quote identifiers, then verify column exists
        const tableCheck = await resolveTextValidateTableExists(adapter, input);
        const resolvedCol = await validateColumnExists(
          adapter,
          input.table,
          input.column,
        );

        const table = formatRegexTable(input.table, tableCheck);
        const existingColumns = await getTableColumnSet(adapter, tableCheck);
        const colName = resolveBareColumnName(
          resolvedCol,
          tableCheck.table,
          existingColumns,
          tableCheck.schema,
        );
        const quotedCol =
          !existingColumns.has(colName.toLowerCase()) &&
          ["rowid", "_rowid_", "oid"].includes(colName.toLowerCase())
            ? colName.toLowerCase()
            : quoteSingleIdentifier(colName);
        const colExpr = `CASE WHEN typeof(${quotedCol}) = 'blob' AND COALESCE(json_valid(${quotedCol}, 8), 0) = 1 THEN json(${quotedCol}) WHEN typeof(${quotedCol}) = 'integer' AND (${quotedCol} > 9007199254740991 OR ${quotedCol} < -9007199254740991) THEN CAST(${quotedCol} AS TEXT) ELSE ${quotedCol} END as __col__`;
        let sql = await buildRegexSelectSql(
          adapter,
          table,
          tableCheck,
          colExpr,
        );
        if (input.conditions || input.whereClause) {
          const { whereSql, whereParams } = await buildRegexWhereClause(
            adapter,
            input.table,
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

        // Split in JavaScript - return per-row results for traceability
        const rawRows = result.rows ?? [];
        const n = rawRows.length;
        const rows: { rowid: number | string; parts: string[] }[] = [];
        for (let i = 0; i < n; i++) {
          if (rows.length >= (input.limit ?? 100)) break;
          const row = rawRows[i];
          if (row) {
            const rowid = extractRowId(row, i);
            const expectedCol = colName;
            const colKey =
              Object.keys(row).find(
                (k) => k.toLowerCase() === expectedCol.toLowerCase(),
              ) ?? expectedCol;
            const rawValue =
              row["__col__"] !== undefined ? row["__col__"] : row[colKey];
            let original: string;
            let parts: string[];
            if (rawValue === null || rawValue === undefined) {
              parts = [];
            } else {
              if (typeof rawValue === "string") {
                original = rawValue;
              } else if (
                rawValue instanceof Uint8Array ||
                (typeof Buffer !== "undefined" && Buffer.isBuffer(rawValue))
              ) {
                const slice =
                  rawValue.length > 30000
                    ? rawValue.subarray(0, 30000)
                    : rawValue;
                original = new TextDecoder().decode(slice);
              } else if (typeof rawValue === "object") {
                try {
                  original = JSON.stringify(
                    rawValue,
                    (_: string, v: unknown) =>
                      typeof v === "bigint" ? v.toString() : v,
                    2,
                  );
                } catch {
                  original = "[unserializable]";
                }
              } else {
                original =
                  typeof rawValue === "number" || typeof rawValue === "boolean"
                    ? String(rawValue)
                    : typeof rawValue === "bigint"
                      ? rawValue.toString()
                      : "";
              }
              if (original.length > 500000) {
                original = truncateSurrogateSafe(original, 500000);
              }
              const maxSplits = input.maxSplits ?? 100;
              if (input.delimiter === "") {
                parts = Array.from(truncateSurrogateSafe(original, 402)).slice(
                  0,
                  Math.min(200, maxSplits),
                );
              } else {
                parts = original.split(input.delimiter, maxSplits);
              }
              if (input.trim || (input.trimParts ?? false)) {
                parts = parts.map((p) => p.trim());
              }
              parts = parts.map((p) =>
                p.length > 1000 ? truncateSurrogateSafe(p, 1000) : p,
              );
            }
            rows.push({
              rowid,
              parts,
            });
          }
        }

        return {
          success: true,
          rowCount: rows.length,
          rows,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
