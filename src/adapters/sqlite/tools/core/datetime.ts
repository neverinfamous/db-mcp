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
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import { DateAddSchema, DateDiffSchema } from "../../schemas/core.js";
import { DateMathOutputSchema } from "../../schemas/core.js";
import {
  validateColumnsExist,
} from "../column-validation.js";
import {
  resolveConvenienceTableTarget,
  validateConvenienceTableExists,
} from "./convenience-schemas.js";
import {
  normalizeConvenienceConditions,
  quoteTableColumn,
} from "./convenience.js";
import {
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";

const ISO_DATE_LITERAL_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isDateLiteral(val: string): boolean {
  if (!val || val.trim() === "") return false;
  const trimmed = val.trim();
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    const inner = trimmed.slice(1, -1);
    if (inner.includes("\x00")) return false;
    const withoutPairs = inner.replace(/''/g, "");
    if (!withoutPairs.includes("'")) return true;
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return true;
  if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return true;
  const upper = trimmed.toUpperCase();
  if (
    upper === "CURRENT_TIMESTAMP" ||
    upper === "CURRENT_DATE" ||
    upper === "CURRENT_TIME"
  ) {
    return true;
  }
  return false;
}

function formatDateOperand(
  val: string,
  resolvedTableName: string,
  resolvedColMap?: ReadonlyMap<string, string>,
): string {
  const trimmed = val.trim();
  if (isDateLiteral(val)) {
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed;
    }
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return trimmed;
    if (ISO_DATE_LITERAL_REGEX.test(trimmed)) return `'${trimmed}'`;
    const upper = trimmed.toUpperCase();
    if (
      upper === "CURRENT_TIMESTAMP" ||
      upper === "CURRENT_DATE" ||
      upper === "CURRENT_TIME"
    ) {
      return upper;
    }
  }
  const resolved = resolvedColMap?.get(val);
  if (resolved !== undefined) {
    return quoteSingleIdentifier(resolved);
  }
  return quoteTableColumn(val, resolvedTableName);
}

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
        input = DateAddSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column, amount, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(adapter, table);
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let formattedColumn: string;
      let selectCols = "";
      const resolvedColMap = new Map<string, string>();
      try {
        target = await resolveConvenienceTableTarget(adapter, table);
        const colsToValidate: string[] = [];
        if (!isDateLiteral(column)) {
          quoteTableColumn(column, target.table);
          colsToValidate.push(column);
        }
        if (selectColumns && selectColumns.length > 0) {
          const extraCols = selectColumns.filter((c: string) => c.trim() !== "*");
          for (const col of extraCols) {
            const quotedSelCol = quoteTableColumn(col, target.table);
            const bareSelCol = unquoteIdentifier(quotedSelCol);
            if (!/^(rowid|_rowid_|oid)$/i.test(bareSelCol)) {
              colsToValidate.push(col);
            }
          }
        }
        if (input.conditions && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(cond.column, target.table);
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              }
            }
          }
        }
        if (colsToValidate.length > 0) {
          const resolvedCols = await validateColumnsExist(
            adapter,
            table,
            colsToValidate,
          );
          for (let i = 0; i < colsToValidate.length; i++) {
            const orig = colsToValidate[i];
            const resolved = resolvedCols[i];
            if (orig !== undefined && resolved !== undefined) {
              resolvedColMap.set(orig, resolved);
            }
          }
        }
        if (selectColumns && selectColumns.length > 0) {
          selectCols =
            selectColumns
              .map((c: string) => {
                if (c.trim() === "*") return "*";
                const resolvedSel = resolvedColMap.get(c);
                return resolvedSel !== undefined
                  ? quoteSingleIdentifier(resolvedSel)
                  : quoteTableColumn(c, target.table);
              })
              .join(", ") + ", ";
        }
        formattedColumn = formatDateOperand(
          column,
          target.table,
          resolvedColMap,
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
    handler: async (params: unknown, _context: RequestContext) => {
      let input;
      try {
        input = DateDiffSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      const { table, column1, column2, unit, limit, selectColumns } = input;

      const tableError = await validateConvenienceTableExists(adapter, table);
      if (tableError) return tableError;

      let target: { safeTable: string; schema: string; table: string };
      let quotedCol1: string;
      let quotedCol2: string;
      let selectCols = "";
      const resolvedColMap = new Map<string, string>();
      try {
        target = await resolveConvenienceTableTarget(adapter, table);
        const colsToValidate: string[] = [];
        if (!isDateLiteral(column1)) {
          quoteTableColumn(column1, target.table);
          colsToValidate.push(column1);
        }
        if (!isDateLiteral(column2)) {
          quoteTableColumn(column2, target.table);
          colsToValidate.push(column2);
        }
        if (selectColumns && selectColumns.length > 0) {
          const extraCols = selectColumns.filter((c: string) => c.trim() !== "*");
          for (const col of extraCols) {
            const quotedSelCol = quoteTableColumn(col, target.table);
            const bareSelCol = unquoteIdentifier(quotedSelCol);
            if (!/^(rowid|_rowid_|oid)$/i.test(bareSelCol)) {
              colsToValidate.push(col);
            }
          }
        }
        if (input.conditions && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(cond.column, target.table);
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              }
            }
          }
        }

        if (colsToValidate.length > 0) {
          const resolvedCols = await validateColumnsExist(
            adapter,
            table,
            colsToValidate,
          );
          for (let i = 0; i < colsToValidate.length; i++) {
            const orig = colsToValidate[i];
            const resolved = resolvedCols[i];
            if (orig !== undefined && resolved !== undefined) {
              resolvedColMap.set(orig, resolved);
            }
          }
        }

        quotedCol1 = formatDateOperand(column1, target.table, resolvedColMap);
        quotedCol2 = formatDateOperand(column2, target.table, resolvedColMap);
        if (selectColumns && selectColumns.length > 0) {
          selectCols =
            selectColumns
              .map((c: string) => {
                if (c.trim() === "*") return "*";
                const resolvedSel = resolvedColMap.get(c);
                return resolvedSel !== undefined
                  ? quoteSingleIdentifier(resolvedSel)
                  : quoteTableColumn(c, target.table);
              })
              .join(", ") + ", ";
        }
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
