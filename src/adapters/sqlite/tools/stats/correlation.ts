import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  extractBareColumnName,
  resolveStatWhereAliases,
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
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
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

function parseCorrelationColumns(rawCols: unknown): string[] | null {
  if (Array.isArray(rawCols)) {
    return rawCols.every((c): c is string => typeof c === "string")
      ? rawCols
      : null;
  }
  if (typeof rawCols === "string") {
    const trimmed = rawCols.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every((c): c is string => typeof c === "string")
        ) {
          return parsed;
        }
      } catch {
        /* fall through */
      }
    }
    if (
      trimmed.includes(",") &&
      !trimmed.startsWith('"') &&
      !trimmed.startsWith("'") &&
      !trimmed.startsWith("`")
    ) {
      return trimmed
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== "");
    }
  }
  return null;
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
          // Check columns/cols tuple
          if (rec["columns"] !== undefined || rec["cols"] !== undefined) {
            const parsedCols = parseCorrelationColumns(rec["columns"] ?? rec["cols"]);
            const hasCol1 =
              typeof rec["column1"] === "string" &&
              rec["column1"].trim() !== "";
            const hasCol2 =
              typeof rec["column2"] === "string" &&
              rec["column2"].trim() !== "";
            if (parsedCols !== null && parsedCols.length === 2) {
              rawParams = {
                ...rec,
                column1: hasCol1 ? rec["column1"] : parsedCols[0],
                column2: hasCol2 ? rec["column2"] : parsedCols[1],
              };
            } else if (!hasCol1 && !hasCol2) {
              throw new ValidationError(
                "'columns' must contain exactly 2 column names for correlation",
                "VALIDATION_ERROR",
              );
            }
          }
        }
        let aliasedParams = resolveAliases(rawParams, {
          tableName: "table",
          name: "table",
          tbl: "table",
          col1: "column1",
          columnName1: "column1",
          field1: "column1",
          xColumnName: "column1",
          xColumn: "column1",
          x: "column1",
          col2: "column2",
          columnName2: "column2",
          field2: "column2",
          yColumnName: "column2",
          yColumn: "column2",
          y: "column2",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = CorrelationSchema.parse(aliasedParams);

        const tableCheck = await validateTableExists(adapter, input.table);
        const [resolvedCol1, resolvedCol2] = await validateColumnsExist(
          adapter,
          input.table,
          [input.column1, input.column2],
        );
        const bareCol1 =
          resolvedCol1 ?? extractBareColumnName(input.column1, tableCheck.table);
        await validateNumericColumn(adapter, input.table, bareCol1);
        const bareCol2 =
          resolvedCol2 ?? extractBareColumnName(input.column2, tableCheck.table);
        await validateNumericColumn(adapter, input.table, bareCol2);

        const table = formatStatTable(input.table, tableCheck);
        const col1 = quoteSingleIdentifier(
          resolvedCol1 ?? extractBareColumnName(input.column1, tableCheck.table),
        );
        const col2 = quoteSingleIdentifier(
          resolvedCol2 ?? extractBareColumnName(input.column2, tableCheck.table),
        );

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
          MAX(ABS(CAST(${col2} AS REAL))) as maxAbsY,
          MIN(CAST(${col1} AS REAL)) as minX,
          MAX(CAST(${col1} AS REAL)) as maxX,
          CAST(MIN(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMinX,
          MIN(CAST(${col2} AS REAL)) as minY,
          MAX(CAST(${col2} AS REAL)) as maxY,
          CAST(MIN(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMinY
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

        const rawAvgX = avgRow["avgX"];
        const rawAvgY = avgRow["avgY"];
        const avgX =
          rawAvgX !== null && rawAvgX !== undefined ? Number(rawAvgX) : NaN;
        const avgY =
          rawAvgY !== null && rawAvgY !== undefined ? Number(rawAvgY) : NaN;

        const intMinX =
          typeof avgRow["intMinX"] === "string" &&
          /^-?\d+$/.test(avgRow["intMinX"])
            ? avgRow["intMinX"]
            : null;
        const intMinY =
          typeof avgRow["intMinY"] === "string" &&
          /^-?\d+$/.test(avgRow["intMinY"])
            ? avgRow["intMinY"]
            : null;
        const minX = Number(avgRow["minX"] ?? 0);
        const maxX = Number(avgRow["maxX"] ?? 0);
        const minY = Number(avgRow["minY"] ?? 0);
        const maxY = Number(avgRow["maxY"] ?? 0);
        const useIntShiftX =
          intMinX !== null &&
          maxAbsX >= 4503599627370496 &&
          maxAbsX <= 9223372036854775808 &&
          (minX >= 0 || maxX < 0);
        const useIntShiftY =
          intMinY !== null &&
          maxAbsY >= 4503599627370496 &&
          maxAbsY <= 9223372036854775808 &&
          (minY >= 0 || maxY < 0);

        let varResult;
        if (
          scaleX === 1 &&
          scaleY === 1 &&
          (useIntShiftX || useIntShiftY)
        ) {
          const exprX = useIntShiftX
            ? `(CASE WHEN typeof(${col1}) = 'integer' THEN CAST(${col1} - CAST(${intMinX} AS INTEGER) AS REAL) ELSE CAST(${col1} AS REAL) - CAST(CAST(${intMinX} AS INTEGER) AS REAL) END)`
            : `CAST(${col1} AS REAL)`;
          const exprY = useIntShiftY
            ? `(CASE WHEN typeof(${col2}) = 'integer' THEN CAST(${col2} - CAST(${intMinY} AS INTEGER) AS REAL) ELSE CAST(${col2} AS REAL) - CAST(CAST(${intMinY} AS INTEGER) AS REAL) END)`
            : `CAST(${col2} AS REAL)`;
          const shiftedVarSql = `WITH _mcp_shifted AS (
            SELECT ${exprX} AS sx, ${exprY} AS sy
            FROM ${table}
            ${baseWhere}
          ),
          _mcp_means AS (
            SELECT AVG(sx) AS mx, AVG(sy) AS my FROM _mcp_shifted
          )
          SELECT
            SUM((sx - mx) * (sy - my)) as covXY,
            SUM((sx - mx) * (sx - mx)) as varX,
            SUM((sy - my) * (sy - my)) as varY
          FROM _mcp_shifted, _mcp_means`;
          varResult = await adapter.executeReadQuery(
            shiftedVarSql,
            queryParams,
          );
        } else if (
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
            : Math.round(correlation * 10000) / 10000 + 0;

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

