import { buildWhereClause, getWhereClause } from "../../../../utils/where-clause.js";
import { validateTableExists, validateColumnExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier, unquoteIdentifier, parseTableReference } from "../../../../utils/identifiers.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  RegexReplaceOutputSchema,
  TextReplaceSchema,
} from "../../schemas/text.js";

/**
 * Replace text in column
 */
export function createTextReplaceTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_text_replace",
    description: "Replace text in a column using SQLite replace() function.",
    group: "text",
    inputSchema: TextReplaceSchema,
    outputSchema: RegexReplaceOutputSchema,
    requiredScopes: ["write"],
    annotations: write("Text Replace"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = TextReplaceSchema.parse(params);
        const queryParams: unknown[] = [];

        const tableStr = input.table || input.tableName || "";
        const columnStr = input.column || input.columnName || "";
        const searchStr = input.search || input.searchPattern || "";
        const replaceStr = input.replacement ?? input.replaceWith ?? "";

        if (!tableStr || !columnStr) {
          throw new ValidationError("Table and column are required");
        }
        if (!searchStr) {
          throw new ValidationError("Search string is required");
        }

        // Validate and quote identifiers, then verify column exists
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

        const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, getWhereClause(input));
        let sql = `UPDATE ${table} SET ${column} = replace(${column}, ?, ?)`;
        
        queryParams.push(searchStr, replaceStr);

        const matchCondition = `instr(${column}, ?) > 0`;
        if (whereSql) {
          sql += ` WHERE (${whereSql}) AND ${matchCondition}`;
          queryParams.push(...whereParams, searchStr);
        } else {
          sql += ` WHERE ${matchCondition}`;
          queryParams.push(searchStr);
        }

        const result = await adapter.executeWriteQuery(sql, queryParams);

        return {
          success: true,
          rowsAffected: result.rowsAffected,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
