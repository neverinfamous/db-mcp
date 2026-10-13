import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { validateTableExists, validateColumnExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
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
        const tableCheck = await validateTableExists(adapter, tableStr);
        await validateColumnExists(adapter, tableStr, columnStr);

        const table = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
          ? `${quoteSingleIdentifier(tableCheck.schema)}.${quoteSingleIdentifier(tableCheck.table)}`
          : quoteSingleIdentifier(tableCheck.table);

        const colParsed = parseTableReference(columnStr);
        const colName = colParsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()
          ? colParsed.table
          : unquoteIdentifier(columnStr);
        const column = quoteSingleIdentifier(colName);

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
        if (input.offset !== undefined && input.offset > 0) {
          sql += ` OFFSET ${input.offset}`;
        }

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
            const pragmaQuery = tableCheck.schema && tableCheck.schema.toLowerCase() !== "main" && tableCheck.schema.toLowerCase() !== "temp"
              ? `PRAGMA ${quoteSingleIdentifier(tableCheck.schema)}.table_info(${quoteSingleIdentifier(tableCheck.table)})`
              : `PRAGMA table_info(${quoteSingleIdentifier(tableCheck.table)})`;
            const tableInfo = await adapter.executeReadQuery(pragmaQuery);
            const pkCols = tableInfo.rows?.filter((r) => "pk" in r && Number(r['pk']) > 0).sort((a, b) => Number(a['pk']) - Number(b['pk'])) ?? [];
            let fallbackSql;
            if (pkCols.length > 0) {
              const pkExpr = pkCols.length === 1
                ? quoteSingleIdentifier(typeof pkCols[0]?.["name"] === "string" ? pkCols[0]["name"] : "")
                : `json_array(${pkCols.map(c => `quote(${quoteSingleIdentifier(typeof c["name"] === "string" ? c["name"] : "")})`).join(", ")})`;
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
