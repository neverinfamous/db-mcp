import { buildWhereClause } from "../../../../utils/where-clause.js";
import { validateColumnExists } from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { write } from "../../../../utils/annotations.js";
import { sanitizeIdentifier } from "../../../../utils/index.js";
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
        const isObj = typeof params === "object" && params !== null;
        const pTableName = isObj ? (Reflect.get(params, "tableName") as unknown) : undefined;
        const pColumnName = isObj ? (Reflect.get(params, "columnName") as unknown) : undefined;
        const pSearchPattern = isObj ? (Reflect.get(params, "searchPattern") as unknown) : undefined;
        const pReplaceWith = isObj ? (Reflect.get(params, "replaceWith") as unknown) : undefined;
        const queryParams: unknown[] = [];

        const tableStr = input.table || (typeof pTableName === "string" ? pTableName : undefined) || "";
        const columnStr = input.column || (typeof pColumnName === "string" ? pColumnName : undefined) || "";
        const searchStr = input.search || (typeof pSearchPattern === "string" ? pSearchPattern : undefined) || "";
        const replaceStr =
          input.replacement || (typeof pReplaceWith === "string" ? pReplaceWith : undefined) || "";

        if (!tableStr || !columnStr) {
          throw new ValidationError("Table and column are required");
        }
        if (!searchStr) {
          throw new ValidationError("Search string is required");
        }

        // Validate and quote identifiers, then verify column exists
        const table = sanitizeIdentifier(tableStr);
        const column = sanitizeIdentifier(columnStr);
        await validateColumnExists(adapter, tableStr, columnStr);

        const search = searchStr.replace(/'/g, "''");
        const replace = replaceStr.replace(/'/g, "''");

        // validateWhereClause() removed
        const { sql: whereSql, params: whereParams } = buildWhereClause(input.conditions, ('whereClause' in input ? (input as {whereClause?: string}).whereClause : undefined));
        let sql = `UPDATE ${table} SET ${column} = replace(${column}, '${search}', '${replace}')`;

        const matchCondition = `instr(${column}, '${search}') > 0`;
        if (whereSql) {
          sql += ` WHERE (${whereSql}) AND ${matchCondition}`;
        } else {
          sql += ` WHERE ${matchCondition}`;
        }

        queryParams.push(...whereParams);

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
