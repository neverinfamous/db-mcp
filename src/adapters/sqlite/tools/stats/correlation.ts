import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { resolveAliases } from "../../types.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  quoteSingleIdentifier,
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import {
  StatsCorrelationOutputSchema,
  CorrelationSchema,
} from "../../schemas/stats.js";

function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs))));
  return Math.pow(2, exp);
}

/**
 * Correlation between two columns
 */
export function createCorrelationTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_correlation",
    description:
      "Calculate Pearson correlation coefficient between two numeric columns.",
    group: "stats",
    inputSchema: CorrelationSchema,
    outputSchema: StatsCorrelationOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Correlation"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        let rawParams = params;
        if (
          typeof rawParams === "object" &&
          rawParams !== null &&
          !Array.isArray(rawParams)
        ) {
          const rec = rawParams as Record<string, unknown>;
          if (
            Array.isArray(rec["columns"]) &&
            rec["columns"].length === 2 &&
            typeof rec["columns"][0] === "string" &&
            typeof rec["columns"][1] === "string"
          ) {
            rawParams = {
              ...rec,
              column1: rec["column1"] ?? rec["columns"][0],
              column2: rec["column2"] ?? rec["columns"][1],
            };
          }
        }
        let aliasedParams = resolveAliases(rawParams, {
          tableName: "table",
          name: "table",
          col1: "column1",
          columnName1: "column1",
          xColumn: "column1",
          x: "column1",
          col2: "column2",
          columnName2: "column2",
          yColumn: "column2",
          y: "column2",
        });
        aliasedParams = resolveAliases(aliasedParams, {
          condition: "conditions",
          filter: "conditions",
          where: "whereClause",
        });
        const input = CorrelationSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        await validateColumnsExist(adapter, input.table, [
          input.column1,
          input.column2,
        ]);
        await validateNumericColumn(adapter, input.table, input.column1);
        await validateNumericColumn(adapter, input.table, input.column2);

        const table = formatStatTable(input.table, tableCheck);
        const formatCol = (colStr: string): string => {
          const parsed = parseTableReference(colStr);
          if (parsed.schema?.toLowerCase() === tableCheck.table.toLowerCase()) {
            return quoteSingleIdentifier(parsed.table);
          }
          return quoteSingleIdentifier(unquoteIdentifier(colStr));
        };
        const col1 = formatCol(input.column1);
        const col2 = formatCol(input.column2);

        let baseWhere = `WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            input.table,
            tableCheck.table,
            input,
          );
        if (whereSql !== "") {
          baseWhere += ` AND (${whereSql})`;
        }

        const avgSql = `SELECT 
          COUNT(*) as n,
          AVG(CAST(${col1} AS REAL)) as avgX,
          AVG(CAST(${col2} AS REAL)) as avgY,
          MAX(ABS(CAST(${col1} AS REAL))) as maxAbsX,
          MAX(ABS(CAST(${col2} AS REAL))) as maxAbsY
          FROM ${table}
          ${baseWhere}`;

        const avgResult = await adapter.executeReadQuery(avgSql, queryParams);
        const avgRow = avgResult.rows?.[0];

        if (!avgRow || Number(avgRow["n"]) < 2) {
          const sampleCount = avgRow ? Number(avgRow["n"]) : 0;
          return {
            success: true,
            column1: input.column1,
            column2: input.column2,
            n: sampleCount,
            sampleSize: sampleCount,
            correlation: null,
            message: "Need at least 2 data points",
          };
        }

        const n = Number(avgRow["n"]);
        const maxAbsX = Number(avgRow["maxAbsX"] ?? 0);
        const maxAbsY = Number(avgRow["maxAbsY"] ?? 0);
        const scaleX = computePowerOf2Scale(maxAbsX);
        const scaleY = computePowerOf2Scale(maxAbsY);

        const avgX = Number(avgRow["avgX"]);
        const avgY = Number(avgRow["avgY"]);

        let varResult;
        if (
          scaleX === 1 &&
          scaleY === 1 &&
          Number.isFinite(avgX) &&
          Number.isFinite(avgY)
        ) {
          // Second pass: Calculate covariance and variance using the mean (two-pass algorithm)
          // This completely eliminates catastrophic cancellation for large values with small variances
          const varSql = `SELECT 
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as covXY,
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col1} AS REAL) - (?))) as varX,
            SUM((CAST(${col2} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as varY
            FROM ${table}
            ${baseWhere}`;

          varResult = await adapter.executeReadQuery(varSql, [
            avgX,
            avgY,
            avgX,
            avgX,
            avgY,
            avgY,
            ...queryParams,
          ]);
        } else {
          let scaledAvgX = Number.isFinite(avgX) ? avgX / scaleX : NaN;
          let scaledAvgY = Number.isFinite(avgY) ? avgY / scaleY : NaN;
          if (!Number.isFinite(scaledAvgX) || !Number.isFinite(scaledAvgY)) {
            const scaledAvgSql = `SELECT 
              AVG(CAST(${col1} AS REAL) / (?)) as avgX,
              AVG(CAST(${col2} AS REAL) / (?)) as avgY
              FROM ${table}
              ${baseWhere}`;
            const scaledAvgRes = await adapter.executeReadQuery(scaledAvgSql, [
              scaleX,
              scaleY,
              ...queryParams,
            ]);
            const sRow = scaledAvgRes.rows?.[0];
            scaledAvgX = Number(sRow?.["avgX"] ?? 0);
            scaledAvgY = Number(sRow?.["avgY"] ?? 0);
            if (!Number.isFinite(scaledAvgX)) scaledAvgX = 0;
            if (!Number.isFinite(scaledAvgY)) scaledAvgY = 0;
          }

          const scaledVarSql = `SELECT 
            SUM(((CAST(${col1} AS REAL) / (?)) - (?)) * ((CAST(${col2} AS REAL) / (?)) - (?))) as covXY,
            SUM(((CAST(${col1} AS REAL) / (?)) - (?)) * ((CAST(${col1} AS REAL) / (?)) - (?))) as varX,
            SUM(((CAST(${col2} AS REAL) / (?)) - (?)) * ((CAST(${col2} AS REAL) / (?)) - (?))) as varY
            FROM ${table}
            ${baseWhere}`;

          varResult = await adapter.executeReadQuery(scaledVarSql, [
            scaleX,
            scaledAvgX,
            scaleY,
            scaledAvgY,
            scaleX,
            scaledAvgX,
            scaleX,
            scaledAvgX,
            scaleY,
            scaledAvgY,
            scaleY,
            scaledAvgY,
            ...queryParams,
          ]);
        }

        const varRow = varResult.rows?.[0];

        const covXY = Number(varRow?.["covXY"] ?? 0);
        const varX = Math.max(0, Number(varRow?.["varX"] ?? 0));
        const varY = Math.max(0, Number(varRow?.["varY"] ?? 0));

        // Apply Math.sqrt independently to prevent varX * varY from overflowing Number.MAX_VALUE
        const denominator = Math.sqrt(varX) * Math.sqrt(varY);

        let correlation = denominator === 0 ? null : covXY / denominator;

        if (correlation !== null && !Number.isNaN(correlation)) {
          // Clamp to [-1, 1] to correct for floating-point inaccuracies
          correlation = Math.max(-1, Math.min(1, correlation));
        }

        const roundedCorrelation =
          correlation === null || Number.isNaN(correlation)
            ? null
            : Math.round(correlation * 10000) / 10000;

        let strength: string | undefined;
        let direction: string | undefined;
        if (roundedCorrelation !== null) {
          const abs = Math.abs(roundedCorrelation);
          if (abs >= 0.8) strength = "very strong";
          else if (abs >= 0.6) strength = "strong";
          else if (abs >= 0.4) strength = "moderate";
          else if (abs >= 0.2) strength = "weak";
          else strength = "very weak";

          if (roundedCorrelation > 0) direction = "positive";
          else if (roundedCorrelation < 0) direction = "negative";
          else direction = "none";
        }

        return {
          success: true,
          column1: input.column1,
          column2: input.column2,
          n,
          sampleSize: n,
          correlation: roundedCorrelation,
          strength,
          direction,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

