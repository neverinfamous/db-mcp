import {
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import { resolveRegressionInputAndColumns } from "./regression-resolution.js";
import {
  buildShiftedIntExpr,
  computePowerOf2Scale,
  computeSpreadPowerOf2Scale,
  solvePolynomialRegression,
} from "./regression-math.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
} from "../../../../../utils/errors/index.js";
import {
  RegressionSchema,
  StatsRegressionOutputSchema,
} from "../../../schemas/stats.js";

/**
 * Linear/polynomial regression analysis
 */
export function createRegressionTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_stats_regression",
    description:
      "Perform linear or polynomial regression analysis between two columns.",
    group: "stats",
    inputSchema: RegressionSchema,
    outputSchema: StatsRegressionOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Regression Analysis"),
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const { input, effectiveTable, tableCheck, xColumnName, yColumnName } =
          await resolveRegressionInputAndColumns(
            adapter,
            params,
            context.isCodeMode === true,
          );

        const safeTable = formatStatTable(effectiveTable, tableCheck);
        const safeXColumn = quoteSingleIdentifier(xColumnName);
        const safeYColumn = quoteSingleIdentifier(yColumnName);

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          effectiveTable,
          tableCheck.table,
          input,
        );

        const andClause = whereSql !== "" ? ` AND (${whereSql})` : "";
        const degree = input.degree ?? 1;
        const baseWhere = `WHERE ${safeXColumn} IS NOT NULL AND typeof(${safeXColumn}) IN ('integer', 'real') AND ${safeXColumn} > -9e999 AND ${safeXColumn} < 9e999
            AND ${safeYColumn} IS NOT NULL AND typeof(${safeYColumn}) IN ('integer', 'real') AND ${safeYColumn} > -9e999 AND ${safeYColumn} < 9e999${andClause}`;

        const pass1Sql = `
          SELECT COUNT(*) as n,
                 AVG(CAST(${safeXColumn} AS REAL)) as mean_x, MIN(CAST(${safeXColumn} AS REAL)) as min_x, MAX(CAST(${safeXColumn} AS REAL)) as max_x, MAX(ABS(CAST(${safeXColumn} AS REAL))) as max_abs_x,
                 CAST(MIN(CASE WHEN typeof(${safeXColumn}) = 'integer' THEN ${safeXColumn} END) AS TEXT) as int_min_x,
                 CAST(MAX(CASE WHEN typeof(${safeXColumn}) = 'integer' THEN ${safeXColumn} END) AS TEXT) as int_max_x,
                 COUNT(CASE WHEN typeof(${safeXColumn}) = 'real' THEN 1 END) as real_count_x,
                 AVG(CAST(${safeYColumn} AS REAL)) as mean_y, MIN(CAST(${safeYColumn} AS REAL)) as min_y, MAX(CAST(${safeYColumn} AS REAL)) as max_y, MAX(ABS(CAST(${safeYColumn} AS REAL))) as max_abs_y,
                 CAST(MIN(CASE WHEN typeof(${safeYColumn}) = 'integer' THEN ${safeYColumn} END) AS TEXT) as int_min_y,
                 CAST(MAX(CASE WHEN typeof(${safeYColumn}) = 'integer' THEN ${safeYColumn} END) AS TEXT) as int_max_y
          FROM ${safeTable} ${baseWhere}`;

        const pass1Result = await adapter.executeReadQuery(
          pass1Sql,
          whereParams,
        );
        const pass1Row = pass1Result.rows?.[0];
        if (!pass1Row) {
          throw new DbMcpError(
            "Failed to compute regression aggregates",
            "INTERNAL_ERROR",
            ErrorCategory.INTERNAL,
          );
        }

        const n = Number(pass1Row["n"] ?? 0);
        if (n < degree + 1) {
          if (n === 0) {
            await assertGroupByDynamicNumericColumn(
              adapter,
              effectiveTable,
              tableCheck,
              xColumnName,
              input.xColumn,
              safeTable,
              safeXColumn,
              whereSql,
              whereParams,
            );
            await assertGroupByDynamicNumericColumn(
              adapter,
              effectiveTable,
              tableCheck,
              yColumnName,
              input.yColumn,
              safeTable,
              safeYColumn,
              whereSql,
              whereParams,
            );
          }
          throw new DbMcpError(
            `Insufficient data in table '${effectiveTable}' for degree ${degree} regression (need at least ${degree + 1} points, got ${n})`,
            "STATS_INSUFFICIENT_SAMPLE",
            ErrorCategory.VALIDATION,
          );
        }

        const minX = Number(pass1Row["min_x"] ?? 0);
        const maxX = Number(pass1Row["max_x"] ?? 0);
        const maxAbsX = Number(pass1Row["max_abs_x"] ?? 0);
        const minY = Number(pass1Row["min_y"] ?? 0);
        const maxY = Number(pass1Row["max_y"] ?? 0);
        const maxAbsY = Number(pass1Row["max_abs_y"] ?? 0);

        if (
          !Number.isFinite(minX) ||
          !Number.isFinite(maxX) ||
          !Number.isFinite(maxAbsX) ||
          !Number.isFinite(minY) ||
          !Number.isFinite(maxY) ||
          !Number.isFinite(maxAbsY)
        ) {
          throw new DbMcpError(
            "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const intMinX =
          typeof pass1Row["int_min_x"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min_x"])
            ? pass1Row["int_min_x"]
            : null;
        const intMaxX =
          typeof pass1Row["int_max_x"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_max_x"])
            ? pass1Row["int_max_x"]
            : null;
        const intMinY =
          typeof pass1Row["int_min_y"] === "string" &&
          /^-?\d+$/.test(pass1Row["int_min_y"])
            ? pass1Row["int_min_y"]
            : null;

        const realCountX = Number(pass1Row["real_count_x"] ?? 0);
        const isConstantX =
          (realCountX === 0 && intMinX !== null && intMinX === intMaxX) ||
          (intMinX === null && minX === maxX) ||
          (realCountX > 0 &&
            intMinX !== null &&
            intMinX === intMaxX &&
            minX === maxX &&
            Number.isInteger(minX) &&
            BigInt(minX).toString() === intMinX);
        if (isConstantX) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const useIntShiftX =
          intMinX !== null &&
          maxAbsX >= 4503599627370496 &&
          maxAbsX <= 9223372036854775808 &&
          maxX - minX <= 4503599627370496 &&
          (minX >= 0 || maxX < 0);
        const useIntShiftY =
          intMinY !== null &&
          maxAbsY >= 4503599627370496 &&
          maxAbsY <= 9223372036854775808 &&
          maxY - minY <= 4503599627370496 &&
          (minY >= 0 || maxY < 0);

        const rawXExpr =
          useIntShiftX && intMinX !== null
            ? buildShiftedIntExpr(safeXColumn, intMinX)
            : `CAST(${safeXColumn} AS REAL)`;
        const rawYExpr =
          useIntShiftY && intMinY !== null
            ? buildShiftedIntExpr(safeYColumn, intMinY)
            : `CAST(${safeYColumn} AS REAL)`;
        const addShiftedBase = (
          intMin: string | null,
          useShift: boolean,
          exprVal: number,
        ): number => {
          if (!useShift || intMin === null || !Number.isFinite(exprVal))
            return exprVal;
          const intPart = Math.trunc(exprVal);
          if (!Number.isSafeInteger(intPart)) return Number(intMin) + exprVal;
          return (
            Number(BigInt(intMin) + BigInt(intPart)) + (exprVal - intPart)
          );
        };

        let sMinX = minX;
        let sMaxX = maxX;
        let sMaxAbsX = maxAbsX;
        let rawMeanX: unknown = pass1Row["mean_x"];
        let sMinY = minY;
        let sMaxY = maxY;
        let sMaxAbsY = maxAbsY;
        let rawMeanY: unknown = pass1Row["mean_y"];

        if (useIntShiftX || useIntShiftY) {
          const shiftPass1 = await adapter.executeReadQuery(
            `SELECT AVG(${rawXExpr}) as mean_x, MIN(${rawXExpr}) as min_x, MAX(${rawXExpr}) as max_x, MAX(ABS(${rawXExpr})) as max_abs_x,
                    AVG(${rawYExpr}) as mean_y, MIN(${rawYExpr}) as min_y, MAX(${rawYExpr}) as max_y, MAX(ABS(${rawYExpr})) as max_abs_y
             FROM ${safeTable} ${baseWhere}`,
            whereParams,
          );
          const spRow = shiftPass1.rows?.[0];
          if (spRow) {
            sMinX = Number(spRow["min_x"] ?? 0);
            sMaxX = Number(spRow["max_x"] ?? 0);
            sMaxAbsX = Number(spRow["max_abs_x"] ?? 0);
            rawMeanX = spRow["mean_x"];
            sMinY = Number(spRow["min_y"] ?? 0);
            sMaxY = Number(spRow["max_y"] ?? 0);
            sMaxAbsY = Number(spRow["max_abs_y"] ?? 0);
            rawMeanY = spRow["mean_y"];
          }
        }

        if (sMinX === sMaxX) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const rawScaleX = computePowerOf2Scale(sMaxAbsX);
        const rawScaleY = computePowerOf2Scale(sMaxAbsY);

        let sx0: number;
        let sy0: number;
        if (
          rawMeanX !== null &&
          rawMeanX !== undefined &&
          Number.isFinite(Number(rawMeanX)) &&
          rawMeanY !== null &&
          rawMeanY !== undefined &&
          Number.isFinite(Number(rawMeanY))
        ) {
          sx0 = Number(rawMeanX);
          sy0 = sMinY === sMaxY ? sMinY : Number(rawMeanY);
        } else {
          const fbRes = await adapter.executeReadQuery(
            `SELECT AVG(${rawXExpr} / ?) as smx, AVG(${rawYExpr} / ?) as smy FROM ${safeTable} ${baseWhere}`,
            [rawScaleX, rawScaleY, ...whereParams],
          );
          const fbRow = fbRes.rows?.[0];
          sx0 = Number(fbRow?.["smx"] ?? 0) * rawScaleX;
          sy0 =
            sMinY === sMaxY ? sMinY : Number(fbRow?.["smy"] ?? 0) * rawScaleY;
          if (!Number.isFinite(sx0) || !Number.isFinite(sy0)) {
            throw new DbMcpError(
              "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }
        }

        const x0 = addShiftedBase(intMinX, useIntShiftX, sx0);
        const y0 = addShiftedBase(intMinY, useIntShiftY, sy0);

        const deltaXScaled = Math.max(
          Math.abs(sMaxX / rawScaleX - sx0 / rawScaleX),
          Math.abs(sMinX / rawScaleX - sx0 / rawScaleX),
        );
        const deltaX = deltaXScaled * rawScaleX;
        if (deltaXScaled === 0 || !Number.isFinite(deltaX) || deltaX === 0) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const deltaYScaled =
          sMinY === sMaxY
            ? 0
            : Math.max(
                Math.abs(sMaxY / rawScaleY - sy0 / rawScaleY),
                Math.abs(sMinY / rawScaleY - sy0 / rawScaleY),
              );
        const deltaY = deltaYScaled * rawScaleY;

        const scaleX = computeSpreadPowerOf2Scale(deltaX);
        const scaleY =
          deltaYScaled === 0 || !Number.isFinite(deltaY) || deltaY === 0
            ? 1
            : computeSpreadPowerOf2Scale(deltaY);

        const uExpr =
          sMaxAbsX > 1e150
            ? `((${rawXExpr} / ${scaleX}) - ${sx0 / scaleX})`
            : `((${rawXExpr} - ${sx0}) / ${scaleX})`;
        const vExpr =
          sMinY === sMaxY
            ? "0.0"
            : sMaxAbsY > 1e150
              ? `((${rawYExpr} / ${scaleY}) - ${sy0 / scaleY})`
              : `((${rawYExpr} - ${sy0}) / ${scaleY})`;

        const sumCols = [
          `SUM(${vExpr}) as sum_v`,
          `SUM(${vExpr} * ${vExpr}) as sum_v2`,
        ];
        for (let p = 1; p <= degree * 2; p++)
          sumCols.push(`SUM(${Array(p).fill(uExpr).join(" * ")}) as sum_u${p}`);
        for (let p = 1; p <= degree; p++)
          sumCols.push(
            `SUM(${Array(p).fill(uExpr).join(" * ")} * ${vExpr}) as sum_u${p}v`,
          );

        const result = await adapter.executeReadQuery(
          `SELECT ${sumCols.join(", ")} FROM ${safeTable} ${baseWhere}`,
          whereParams,
        );
        const row = result.rows?.[0];
        if (!row) {
          throw new DbMcpError(
            "Failed to compute regression aggregates",
            "INTERNAL_ERROR",
            ErrorCategory.INTERNAL,
          );
        }

        const { coefficients, rSquared, equation } = solvePolynomialRegression(
          n,
          degree,
          row,
          x0,
          y0,
          scaleX,
          scaleY,
        );
        const roundedRSq = Math.round(rSquared * 10000) / 10000;

        return {
          success: true,
          type: degree === 1 ? "linear" : `polynomial_${degree}`,
          sampleSize: n,
          coefficients,
          rSquared: Object.is(roundedRSq, -0) ? 0 : roundedRSq,
          equation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
