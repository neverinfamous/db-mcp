import { buildWhereClause } from "../../../../utils/where-clause.js";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import type { z } from "zod";
import {
  DateAddCodeModeValidationSchema,
  DateAddSchema,
  DateAddValidationSchema,
  DateDiffCodeModeValidationSchema,
  DateDiffSchema,
  DateDiffValidationSchema,
  DateMathOutputSchema,
  type DateAddDirectPostPreprocessSchema,
  type DateDiffDirectPostPreprocessSchema,
} from "../../schemas/core.js";
import { validateConvenienceTableExists } from "./convenience-schemas.js";
import { normalizeConvenienceConditions } from "./convenience.js";
import {
  preprocessDateMathParams,
  formatDateOperand,
} from "./datetime-preprocess.js";
import {
  prepareDateMathContext,
  normalizeJulianDiffValue,
} from "./datetime-context.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: z.infer<typeof DateAddDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/scalar
        // coercions behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await preprocessDateMathParams(adapter, params)
          : params;
        input = isCodeMode
          ? DateAddCodeModeValidationSchema.parse(candidateParams)
          : DateAddValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column, amount, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(
        adapter,
        table,
        isCodeMode,
      );
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let formattedColumn: string;
      let selectCols: string;
      let resolvedColMap: Map<string, string>;
      try {
        const ctx = await prepareDateMathContext(
          adapter,
          table,
          [column],
          selectColumns,
          input.conditions,
          isCodeMode,
        );
        target = ctx.target;
        selectCols = ctx.selectCols;
        resolvedColMap = ctx.resolvedColMap;
        formattedColumn = formatDateOperand(
          column,
          target.table,
          resolvedColMap,
          target.schema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // Map unit to SQLite modifier
      const modifier = `${amount > 0 ? "+" : ""}${amount} ${unit}`;

      const queryParams: unknown[] = [];
      let query = `SELECT ${selectCols}datetime(${formattedColumn}, 'auto', '${modifier}') as date_add_result FROM ${target.safeTable}`;

      try {
        const normalizedConditions =
          input.conditions !== undefined
            ? normalizeConvenienceConditions(
                input.conditions,
                target.table,
                resolvedColMap,
                target.schema,
              )
            : undefined;
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          normalizedConditions,
          input.whereClause,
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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input: z.infer<typeof DateDiffDirectPostPreprocessSchema>;
      try {
        // [INVARIANT] Gate Code Mode container/swapped-schema/omitted-table/scalar
        // coercions behind context.isCodeMode === true so Direct MCP validates literally.
        const candidateParams = isCodeMode
          ? await preprocessDateMathParams(adapter, params)
          : params;
        input = isCodeMode
          ? DateDiffCodeModeValidationSchema.parse(candidateParams)
          : DateDiffValidationSchema.parse(candidateParams);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column1, column2, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(
        adapter,
        table,
        isCodeMode,
      );
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let quotedCol1: string;
      let quotedCol2: string;
      let selectCols: string;
      let resolvedColMap: Map<string, string>;
      try {
        const ctx = await prepareDateMathContext(
          adapter,
          table,
          [column1, column2],
          selectColumns,
          input.conditions,
          isCodeMode,
        );
        target = ctx.target;
        selectCols = ctx.selectCols;
        resolvedColMap = ctx.resolvedColMap;
        quotedCol1 = formatDateOperand(
          column1,
          target.table,
          resolvedColMap,
          target.schema,
        );
        quotedCol2 = formatDateOperand(
          column2,
          target.table,
          resolvedColMap,
          target.schema,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      // SQLite's julianday() returns days. We convert based on requested unit.
      let multiplier = 1;
      if (unit === "hours") multiplier = 24;
      else if (unit === "minutes") multiplier = 24 * 60;
      else if (unit === "seconds") multiplier = 24 * 60 * 60;

      const diffExpr = `(julianday(${quotedCol1}, 'auto') - julianday(${quotedCol2}, 'auto')) * ${multiplier}`;

      const queryParams: unknown[] = [];
      let query = `SELECT ${selectCols}${diffExpr} as date_diff_result FROM ${target.safeTable}`;
      try {
        const normalizedConditions =
          input.conditions !== undefined
            ? normalizeConvenienceConditions(
                input.conditions,
                target.table,
                resolvedColMap,
                target.schema,
              )
            : undefined;
        const { sql: whereSql, params: whereParams } = buildWhereClause(
          normalizedConditions,
          input.whereClause,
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
        const normalizedRows = result.rows?.map((row) => ({
          ...row,
          date_diff_result: normalizeJulianDiffValue(
            row["date_diff_result"],
            unit,
          ),
        }));

        return {
          success: true,
          rows: normalizedRows,
          count: normalizedRows?.length ?? 0,
          executionTimeMs: result.executionTimeMs,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
