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
  resolvedSchema?: string | null,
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
  return quoteTableColumn(val, resolvedTableName, resolvedSchema);
}

async function resolveDottedRowidLiterals(
  adapter: SqliteAdapter,
  table: string,
  schema: string,
  candidates: string[],
  resolvedColMap: Map<string, string>,
): Promise<void> {
  if (candidates.length === 0) return;
  const pragmaRes = await adapter.executeReadQuery(
    `SELECT name FROM pragma_table_xinfo(?, ?)`,
    [table, schema],
  );
  const existing = new Map<string, string>();
  for (const row of pragmaRes.rows ?? []) {
    if (typeof row["name"] === "string") {
      existing.set(row["name"].toLowerCase(), row["name"]);
    }
  }
  for (const cand of candidates) {
    const rawUnquoted = unquoteIdentifier(cand.trim());
    const match = existing.get(rawUnquoted.toLowerCase());
    if (match !== undefined) {
      resolvedColMap.set(cand, match);
    }
  }
}

function normalizeJulianDiffValue(
  val: unknown,
  unit: "days" | "hours" | "minutes" | "seconds",
): unknown {
  if (typeof val !== "number" || !Number.isFinite(val)) return val;
  const roundedMs = Math.round(val * 1000) / 1000;
  const tolerance =
    unit === "seconds"
      ? 1e-4
      : unit === "minutes"
        ? 5e-6
        : unit === "hours"
          ? 1e-7
          : 1e-8;
  if (Math.abs(val - roundedMs) <= tolerance) {
    return roundedMs === 0 ? 0 : roundedMs;
  }
  return val === 0 ? 0 : val;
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
        const dottedRowidCandidates: string[] = [];
        if (!isDateLiteral(column)) {
          quoteTableColumn(column, target.table, target.schema);
          colsToValidate.push(column);
        }
        if (selectColumns && selectColumns.length > 0) {
          const extraCols = selectColumns.filter((c: string) => c.trim() !== "*");
          for (const col of extraCols) {
            const quotedSelCol = quoteTableColumn(
              col,
              target.table,
              target.schema,
            );
            const bareSelCol = unquoteIdentifier(quotedSelCol);
            if (!/^(rowid|_rowid_|oid)$/i.test(bareSelCol)) {
              colsToValidate.push(col);
            } else if (unquoteIdentifier(col.trim()).includes(".")) {
              dottedRowidCandidates.push(col);
            }
          }
        }
        if (input.conditions && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(
                cond.column,
                target.table,
                target.schema,
              );
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              } else if (unquoteIdentifier(cond.column.trim()).includes(".")) {
                dottedRowidCandidates.push(cond.column);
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
        await resolveDottedRowidLiterals(
          adapter,
          target.table,
          target.schema,
          dottedRowidCandidates,
          resolvedColMap,
        );
        if (selectColumns && selectColumns.length > 0) {
          selectCols =
            selectColumns
              .map((c: string) => {
                if (c.trim() === "*") return "*";
                const resolvedSel = resolvedColMap.get(c);
                return resolvedSel !== undefined
                  ? quoteSingleIdentifier(resolvedSel)
                  : quoteTableColumn(c, target.table, target.schema);
              })
              .join(", ") + ", ";
        }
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
        const dottedRowidCandidates: string[] = [];
        if (!isDateLiteral(column1)) {
          quoteTableColumn(column1, target.table, target.schema);
          colsToValidate.push(column1);
        }
        if (!isDateLiteral(column2)) {
          quoteTableColumn(column2, target.table, target.schema);
          colsToValidate.push(column2);
        }
        if (selectColumns && selectColumns.length > 0) {
          const extraCols = selectColumns.filter((c: string) => c.trim() !== "*");
          for (const col of extraCols) {
            const quotedSelCol = quoteTableColumn(
              col,
              target.table,
              target.schema,
            );
            const bareSelCol = unquoteIdentifier(quotedSelCol);
            if (!/^(rowid|_rowid_|oid)$/i.test(bareSelCol)) {
              colsToValidate.push(col);
            } else if (unquoteIdentifier(col.trim()).includes(".")) {
              dottedRowidCandidates.push(col);
            }
          }
        }
        if (input.conditions && input.conditions.length > 0) {
          for (const cond of input.conditions) {
            if (!cond.isExpression) {
              const quotedCondCol = quoteTableColumn(
                cond.column,
                target.table,
                target.schema,
              );
              const bareCondCol = unquoteIdentifier(quotedCondCol);
              if (!/^(rowid|_rowid_|oid)$/i.test(bareCondCol)) {
                colsToValidate.push(cond.column);
              } else if (unquoteIdentifier(cond.column.trim()).includes(".")) {
                dottedRowidCandidates.push(cond.column);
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
        await resolveDottedRowidLiterals(
          adapter,
          target.table,
          target.schema,
          dottedRowidCandidates,
          resolvedColMap,
        );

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
        if (selectColumns && selectColumns.length > 0) {
          selectCols =
            selectColumns
              .map((c: string) => {
                if (c.trim() === "*") return "*";
                const resolvedSel = resolvedColMap.get(c);
                return resolvedSel !== undefined
                  ? quoteSingleIdentifier(resolvedSel)
                  : quoteTableColumn(c, target.table, target.schema);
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
