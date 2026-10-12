import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { validateColumnExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import {
  formatHandlerError, isDbMcpError, ValidationError
} from "../../../../utils/errors/index.js";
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
        const input = TextSubstringSchema.parse(params);
        const queryParams: unknown[] = [];

        // start is strictly required by the schema

        // Validate and quote identifiers, then verify column exists
        const tableStr = input.table || input.tableName || "";
        const columnStr = input.column || input.columnName || "";
        if (!tableStr || !columnStr) throw new ValidationError("Table and column are required");
        const table = quoteIdentifier(tableStr);
        const column = quoteIdentifier(columnStr);
        await validateColumnExists(adapter, tableStr, columnStr);

        const valExpr = `CASE WHEN json_valid(${column}, 9) THEN json(${column}) ELSE ${column} END`;
        let substrExpr = "";
        if (input.length !== undefined) {
          let safeLength = input.length;
          if (safeLength > 10000) safeLength = 10000;
          if (safeLength < -10000) safeLength = -10000;
          substrExpr = `substr(${valExpr}, ?, ?)`;
          queryParams.push(input.start, safeLength);
        } else {
          substrExpr = `substr(${valExpr}, ?, 10000)`;
          queryParams.push(input.start);
        }

        let sql = `SELECT rowid as __rowid, ${substrExpr} as substring FROM ${table}`;
        if (input.conditions || input.whereClause) {
          const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
          if (whereSql !== "") {
            sql += ` WHERE ${whereSql}`;
            queryParams.push(...whereParams);
          }
        }
        sql += ` LIMIT ${input.limit}`;

        let result;
        try {
          result = await adapter.executeReadQuery(sql, queryParams);
        } catch (error: unknown) {
          let isRowidError = false;
          if (error instanceof Error && (error.message.includes("no such column: rowid") || error.message.includes("Column 'rowid' not found"))) {
            isRowidError = true;
          } else if (isDbMcpError(error) && error.code === "COLUMN_NOT_FOUND" && error.details !== undefined && error.details !== null && "resourceName" in error.details && error.details["resourceName"] === "rowid") {
            isRowidError = true;
          }
          if (isRowidError) {
            const parsedRef = parseTableReference(tableStr);
            const pragmaTable = quoteIdentifier(parsedRef.table);
            const pragmaSchema = parsedRef.schema ? quoteIdentifier(parsedRef.schema) + "." : "";
            const tableInfo = await adapter.executeReadQuery(`PRAGMA ${pragmaSchema}table_info(${pragmaTable})`);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
              fallbackSql = sql.replace("rowid as id, ", `${pkExpr} as id, `).replace("rowid as __rowid, ", `${pkExpr} as __rowid, `);
            } else {
              fallbackSql = sql.replace("rowid as id, ", "").replace("rowid as __rowid, ", "");
            }
            result = await adapter.executeReadQuery(fallbackSql, queryParams);
          } else {
            throw error;
          }
        }

        const rows = result.rows ?? [];
        const n = rows.length;
        const results: { rowid: number | string; substring: unknown }[] = [];
        for (let i = 0; i < n; i++) {
          const row = rows[i];
          if (row) {
            const rawRowid = row["__rowid"];
            const rowid =
              typeof rawRowid === "number"
                ? rawRowid
                : typeof rawRowid === "bigint" ? (rawRowid > BigInt(Number.MAX_SAFE_INTEGER) || rawRowid < BigInt(Number.MIN_SAFE_INTEGER) ? rawRowid.toString() : Number(rawRowid))
                  : typeof rawRowid === "string"
                    ? rawRowid
                    : i;
            let substring = row["substring"];
            if (substring instanceof Uint8Array) {
              const slice = substring.length > 300000 ? substring.subarray(0, 300000) : substring;
              substring = new TextDecoder().decode(slice);
            }
            if (typeof substring === "string" && substring.length > 10000) {
              substring = substring.substring(0, 10000);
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
