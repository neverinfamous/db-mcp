import {
  formatStatTable,
  buildStatWhereClause,
} from "./helpers.js";
import { assertGroupByDynamicNumericColumn } from "./basic-count-target.js";
import { resolveCorrelationInputAndColumns } from "./correlation-resolution.js";

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const { input, effectiveTable, tableCheck, bareCol1, bareCol2 } =
          await resolveCorrelationInputAndColumns(
            adapter,
            params,
            context.isCodeMode === true,
          );

        const table = formatStatTable(effectiveTable, tableCheck);
        const col1 = quoteSingleIdentifier(bareCol1);
        const col2 = quoteSingleIdentifier(bareCol2);

        let baseWhere = `WHERE ${col1} IS NOT NULL AND typeof(${col1}) IN ('integer', 'real') AND ${col1} > -9e999 AND ${col1} < 9e999 
            AND ${col2} IS NOT NULL AND typeof(${col2}) IN ('integer', 'real') AND ${col2} > -9e999 AND ${col2} < 9e999`;
        const { whereSql, whereParams: queryParams } =
          await buildStatWhereClause(
            adapter,
            effectiveTable,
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
          CAST(MAX(CASE WHEN typeof(${col1}) = 'integer' THEN ${col1} END) AS TEXT) as intMaxX,
          COUNT(CASE WHEN typeof(${col1}) = 'real' THEN 1 END) as realCountX,
          MIN(CAST(${col2} AS REAL)) as minY,
          MAX(CAST(${col2} AS REAL)) as maxY,
          CAST(MIN(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMinY,
          CAST(MAX(CASE WHEN typeof(${col2}) = 'integer' THEN ${col2} END) AS TEXT) as intMaxY,
          COUNT(CASE WHEN typeof(${col2}) = 'real' THEN 1 END) as realCountY
          FROM ${table}
          ${baseWhere}`;

        const avgResult = await adapter.executeReadQuery(avgSql, queryParams);
        const avgRow = avgResult.rows?.[0];

        if (!avgRow || Number(avgRow["n"]) < 2) {
          const sampleCount = avgRow ? Number(avgRow["n"]) : 0;
          if (sampleCount === 0) {
            await assertGroupByDynamicNumericColumn(
              adapter,
              effectiveTable,
              tableCheck,
              bareCol1,
              input.column1,
              table,
              col1,
              whereSql,
              queryParams,
            );
            await assertGroupByDynamicNumericColumn(
              adapter,
              effectiveTable,
              tableCheck,
              bareCol2,
              input.column2,
              table,
              col2,
              whereSql,
              queryParams,
            );
          }
          return {
            success: true,
            column1: bareCol1,
            column2: bareCol2,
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
        const intMaxX =
          typeof avgRow["intMaxX"] === "string" &&
          /^-?\d+$/.test(avgRow["intMaxX"])
            ? avgRow["intMaxX"]
            : null;
        const intMaxY =
          typeof avgRow["intMaxY"] === "string" &&
          /^-?\d+$/.test(avgRow["intMaxY"])
            ? avgRow["intMaxY"]
            : null;
        const realCountX = Number(avgRow["realCountX"] ?? 0);
        const realCountY = Number(avgRow["realCountY"] ?? 0);
        const isConstX =
          (realCountX === 0 && intMinX !== null && intMinX === intMaxX) ||
          (intMinX === null && minX === maxX) ||
          (realCountX > 0 &&
            intMinX !== null &&
            intMinX === intMaxX &&
            minX === maxX &&
            Number.isInteger(minX) &&
            BigInt(minX).toString() === intMinX);
        const isConstY =
          (realCountY === 0 && intMinY !== null && intMinY === intMaxY) ||
          (intMinY === null && minY === maxY) ||
          (realCountY > 0 &&
            intMinY !== null &&
            intMinY === intMaxY &&
            minY === maxY &&
            Number.isInteger(minY) &&
            BigInt(minY).toString() === intMinY);
        if (isConstX || isConstY) {
          return {
            success: true,
            column1: bareCol1,
            column2: bareCol2,
            n,
            sampleSize: n,
            correlation: null,
          };
        }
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
        if (useIntShiftX || useIntShiftY) {
          const exprX = useIntShiftX
            ? `(CASE WHEN typeof(${col1}) = 'integer' THEN CAST(${col1} - CAST(${intMinX} AS INTEGER) AS REAL) WHEN typeof(${col1}) = 'real' AND ${col1} >= -9223372036854774784.0 AND ${col1} <= 9223372036854774784.0 THEN CAST(CAST(${col1} AS INTEGER) - CAST(${intMinX} AS INTEGER) AS REAL) + (${col1} - CAST(CAST(${col1} AS INTEGER) AS REAL)) ELSE CAST(${col1} AS REAL) - CAST(CAST(${intMinX} AS INTEGER) AS REAL) END)`
            : scaleX !== 1
              ? `(CAST(${col1} AS REAL) / ${String(scaleX)})`
              : `CAST(${col1} AS REAL)`;
          const exprY = useIntShiftY
            ? `(CASE WHEN typeof(${col2}) = 'integer' THEN CAST(${col2} - CAST(${intMinY} AS INTEGER) AS REAL) WHEN typeof(${col2}) = 'real' AND ${col2} >= -9223372036854774784.0 AND ${col2} <= 9223372036854774784.0 THEN CAST(CAST(${col2} AS INTEGER) - CAST(${intMinY} AS INTEGER) AS REAL) + (${col2} - CAST(CAST(${col2} AS INTEGER) AS REAL)) ELSE CAST(${col2} AS REAL) - CAST(CAST(${intMinY} AS INTEGER) AS REAL) END)`
            : scaleY !== 1
              ? `(CAST(${col2} AS REAL) / ${String(scaleY)})`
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
          column1: bareCol1,
          column2: bareCol2,
          n,
          sampleSize: n,
          correlation: roundedCorrelation,
          ...(strength !== undefined ? { strength } : {}),
          ...(direction !== undefined ? { direction } : {}),
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
