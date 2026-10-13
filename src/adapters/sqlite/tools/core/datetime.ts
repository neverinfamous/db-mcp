import {
  buildWhereClause,
} from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError
} from "../../../../utils/errors/index.js";
import { quoteIdentifier } from "../../../../utils/index.js";
import { resolveAliases } from "../../types.js";
import { DateAddSchema, DateDiffSchema } from "../../schemas/core.js";
import { DateMathOutputSchema } from "../../schemas/core.js";
import { validateColumnExists, validateColumnsExist, validateTableExists } from "../column-validation.js";

/**
 * Add time to a date column
 */
export function createDateAddTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_add",
    description: "Add or subtract time from a date column",
    group: "core",
    inputSchema: DateAddSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Add"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        let aliasedParams = resolveAliases(params, {
          tableName: "table",
          columnName: "column",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        input = DateAddSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column, amount, unit, limit, selectColumns } = input;

      const isLiteral = (val: string): boolean => {
        if (!val || val.trim() === "") return false;
        if (val.startsWith("'") && val.endsWith("'")) {
          const inner = val.slice(1, -1);
          const withoutPairs = inner.replace(/''/g, "");
          if (!withoutPairs.includes("'")) return true;
        }
        if (!isNaN(Number(val))) return true;
        const upper = val.toUpperCase();
        if (upper === "CURRENT_TIMESTAMP" || upper === "CURRENT_DATE" || upper === "CURRENT_TIME") return true;
        return false;
      };

      const formatOperand = (val: string): string => {
        if (!val || val.trim() === "") return quoteIdentifier(val);
        if (isLiteral(val)) {
          if (val.startsWith("'") && val.endsWith("'")) {
            return val;
          }
          if (!isNaN(Number(val))) return val;
          const upper = val.toUpperCase();
          if (upper === "CURRENT_TIMESTAMP" || upper === "CURRENT_DATE" || upper === "CURRENT_TIME") {
            return upper;
          }
        }
        return quoteIdentifier(val);
      };

      try {
        await validateTableExists(adapter, table);
        if (!isLiteral(column)) {
          await validateColumnExists(adapter, table, column);
        }
        if (selectColumns && selectColumns.length > 0) {
          const colsToValidate = selectColumns.filter((c: string) => c !== "*");
          if (colsToValidate.length > 0) {
            await validateColumnsExist(adapter, table, colsToValidate);
          }
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const quotedTable = quoteIdentifier(table);
      const formattedColumn = formatOperand(column);

      // Map unit to SQLite modifier
      const modifier = `${amount > 0 ? "+" : ""}${amount} ${unit}`;

      const queryParams: unknown[] = [];
      const selectCols =
        selectColumns && selectColumns.length > 0
          ? selectColumns
              .map((c: string) => (c === "*" ? "*" : quoteIdentifier(c)))
              .join(", ") + ", "
          : "";
      let query = `SELECT ${selectCols}${formattedColumn} as __db_mcp_original_date, datetime(${formattedColumn}, '${modifier}') as date_add_result FROM ${quotedTable}`;

      try {
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          input.conditions,
          input.whereClause
        );
        if (whereSql !== "") {
          query += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (limit !== undefined && limit !== null) {
        query += ` LIMIT ${limit}`;
      }

      try {
        const result = await adapter.executeReadQuery(query, queryParams);

        if (result.rows && result.rows.length > 0) {
          for (const row of result.rows) {
            delete row["__db_mcp_original_date"];
          }
        }

        return {
          success: true,
          rows: result.rows,
          count: result.rows?.length ?? 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/**
 * Calculate the difference between two date columns
 */
export function createDateDiffTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_date_diff",
    description: "Calculate the difference between two date/time columns",
    group: "core",
    inputSchema: DateDiffSchema,
    outputSchema: DateMathOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Date/Time Diff"),
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        let aliasedParams = resolveAliases(params, { tableName: "table" });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        input = DateDiffSchema.parse(aliasedParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column1, column2, unit, limit, selectColumns } = input;

      const isLiteral = (val: string): boolean => {
        if (!val || val.trim() === "") return false;
        if (val.startsWith("'") && val.endsWith("'")) {
          const inner = val.slice(1, -1);
          const withoutPairs = inner.replace(/''/g, "");
          if (!withoutPairs.includes("'")) return true;
        }
        if (!isNaN(Number(val))) return true;
        const upper = val.toUpperCase();
        if (upper === "CURRENT_TIMESTAMP" || upper === "CURRENT_DATE" || upper === "CURRENT_TIME") return true;
        return false;
      };

      try {
        await validateTableExists(adapter, table);
        const colsToValidate: string[] = [];
        if (!isLiteral(column1)) colsToValidate.push(column1);
        if (!isLiteral(column2)) colsToValidate.push(column2);
        if (selectColumns && selectColumns.length > 0) {
          colsToValidate.push(...selectColumns.filter((c: string) => c !== "*"));
        }
        
        if (colsToValidate.length > 0) {
          await validateColumnsExist(adapter, table, colsToValidate);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const formatOperand = (val: string): string => {
        if (!val || val.trim() === "") return quoteIdentifier(val);
        if (isLiteral(val)) {
          if (val.startsWith("'") && val.endsWith("'")) {
            // It's already a string literal, return it as-is
            // SQLite literals are expected to have internal quotes properly escaped (as '') by the caller
            return val;
          }
          if (!isNaN(Number(val))) return val;
          const upper = val.toUpperCase();
          if (upper === "CURRENT_TIMESTAMP" || upper === "CURRENT_DATE" || upper === "CURRENT_TIME") {
            return upper;
          }
        }
        return quoteIdentifier(val);
      };

      const quotedTable = quoteIdentifier(table);
      const quotedCol1 = formatOperand(column1);
      const quotedCol2 = formatOperand(column2);

      // SQLite's julianday() returns days. We convert based on requested unit.
      let multiplier = 1;
      if (unit === "hours") multiplier = 24;
      else if (unit === "minutes") multiplier = 24 * 60;
      else if (unit === "seconds") multiplier = 24 * 60 * 60;

      const diffExpr = `(julianday(${quotedCol1}) - julianday(${quotedCol2})) * ${multiplier}`;

      const queryParams: unknown[] = [];
      const selectCols =
        selectColumns && selectColumns.length > 0
          ? selectColumns
              .map((c: string) => (c === "*" ? "*" : quoteIdentifier(c)))
              .join(", ") + ", "
          : "";
      let query = `SELECT ${selectCols}${quotedCol1} as __db_mcp_original_col1, ${quotedCol2} as __db_mcp_original_col2, ${diffExpr} as date_diff_result FROM ${quotedTable}`;
      try {
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          input.conditions,
          input.whereClause
        );
        if (whereSql !== "") {
          query += ` WHERE ${whereSql}`;
          queryParams.push(...whereParams);
        }
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (limit !== undefined && limit !== null) {
        query += ` LIMIT ${limit}`;
      }

      try {
        const result = await adapter.executeReadQuery(query, queryParams);

        if (result.rows && result.rows.length > 0) {
          for (const row of result.rows) {
            delete row["__db_mcp_original_col1"];
            delete row["__db_mcp_original_col2"];
          }
        }

        return {
          success: true,
          rows: result.rows,
          count: result.rows?.length ?? 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
