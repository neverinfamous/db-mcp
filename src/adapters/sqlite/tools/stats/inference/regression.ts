import {
  formatStatTable,
  buildStatWhereClause,
} from "../helpers.js";
import { resolveRegressionInputAndColumns } from "./regression-resolution.js";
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
import { matrixMultiply, matrixInverse } from "../math-helpers.js";

function computePowerOf2Scale(maxAbs: number): number {
  if (!Number.isFinite(maxAbs) || maxAbs === 0 || (maxAbs >= 1e-100 && maxAbs <= 1e100)) {
    return 1;
  }
  return Math.pow(2, Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs)))));
}

function computeSpreadPowerOf2Scale(spread: number): number {
  if (!Number.isFinite(spread) || spread <= 0) return 1;
  return Math.pow(2, Math.max(-1022, Math.min(1023, Math.floor(Math.log2(spread)))));
}

const buildShiftedIntExpr = (safeCol: string, intMin: string): string =>
  `(CASE WHEN typeof(${safeCol}) = 'integer' THEN CAST(${safeCol} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeCol}) = 'real' AND ${safeCol} >= -9223372036854774784.0 AND ${safeCol} <= 9223372036854774784.0 THEN CAST(CAST(${safeCol} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeCol} - CAST(CAST(${safeCol} AS INTEGER) AS REAL)) ELSE CAST(${safeCol} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`;

function solvePolynomialRegression(
  n: number,
  degree: number,
  row: Record<string, unknown>,
  x0: number,
  y0: number,
  scaleX: number,
  scaleY: number,
): {
  coefficients: { intercept: number; linear?: number; quadratic?: number; cubic?: number };
  rSquared: number;
  equation: string;
} {
  const sum_v = Number(row["sum_v"] ?? 0);
  const sum_v2 = Number(row["sum_v2"] ?? 0);
  const sumU = (p: number): number => (p === 0 ? n : Number(row[`sum_u${p}`] ?? 0));
  const sumUV = (p: number): number => (p === 0 ? sum_v : Number(row[`sum_u${p}v`] ?? 0));

  const UtU: number[][] = [];
  const UtV: number[][] = [];
  for (let i = 0; i <= degree; i++) {
    const rowU: number[] = [];
    for (let j = 0; j <= degree; j++) rowU.push(sumU(i + j));
    UtU.push(rowU);
    UtV.push([sumUV(i)]);
  }

  const UtUInv = matrixInverse(UtU);
  const rawTildeGamma = matrixMultiply(UtUInv, UtV).map((r: number[]) => r[0] ?? 0);
  const maxGamma = Math.max(0, ...rawTildeGamma.map(Math.abs));
  const tildeGamma = rawTildeGamma.map((val) =>
    maxGamma > 0 && Math.abs(val) <= maxGamma * 1e-12 ? 0 : val,
  );

  const meanV = sum_v / n;
  const ssTot = Math.max(0, sum_v2 - n * meanV * meanV);
  let gammaUtV = 0;
  for (let i = 0; i <= degree; i++) gammaUtV += (tildeGamma[i] ?? 0) * sumUV(i);

  const ssRes = Math.max(0, sum_v2 - gammaUtV);
  const rSquared = ssTot <= 1e-12 ? 1 : Math.min(1, Math.max(0, 1 - ssRes / ssTot));

  // Transform centered/scaled coefficients tildeGamma back to uncentered beta
  const g0 = tildeGamma[0] ?? 0;
  const g1 = tildeGamma[1] ?? 0;
  const g2 = tildeGamma[2] ?? 0;
  const g3 = tildeGamma[3] ?? 0;
  const b = -x0 / scaleX;

  const c1 = g1 + b * (2 * g2 + 3 * b * g3);
  const c2 = g2 + 3 * b * g3;
  const c3 = g3;
  const scaleRatio = scaleY / scaleX;

  const beta0 = y0 + scaleY * (g0 + b * (g1 + b * (g2 + b * g3)));
  const beta1 = c1 === 0 ? 0 : c1 * scaleRatio;
  const beta2 = degree >= 2 ? (c2 === 0 ? 0 : (c2 * scaleRatio) / scaleX) : 0;
  const beta3 = degree >= 3 ? (c3 === 0 ? 0 : (c3 * scaleRatio) / scaleX / scaleX) : 0;

  const normZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
  const beta = [normZero(beta0), normZero(beta1), normZero(beta2), normZero(beta3)];

  const coefficients: { intercept: number; linear?: number; quadratic?: number; cubic?: number } = {
    intercept: normZero(beta0),
  };
  if (degree >= 1) coefficients.linear = normZero(beta1);
  if (degree >= 2) coefficients.quadratic = normZero(beta2);
  if (degree >= 3) coefficients.cubic = normZero(beta3);

  if (
    !Number.isFinite(coefficients.intercept) ||
    (coefficients.linear !== undefined && !Number.isFinite(coefficients.linear)) ||
    (coefficients.quadratic !== undefined && !Number.isFinite(coefficients.quadratic)) ||
    (coefficients.cubic !== undefined && !Number.isFinite(coefficients.cubic)) ||
    (c1 !== 0 && beta1 === 0) ||
    (degree >= 2 && c2 !== 0 && beta2 === 0) ||
    (degree >= 3 && c3 !== 0 && beta3 === 0) ||
    !Number.isFinite(rSquared)
  ) {
    throw new DbMcpError(
      "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }

  const terms: string[] = [];
  const formatTerm = (coef: number, powerStr: string): string => {
    const absFixed = Math.abs(coef).toFixed(4);
    if (terms.length === 0) {
      return `${absFixed === "0.0000" ? "0.0000" : coef.toFixed(4)}${powerStr}`;
    }
    const sign = coef >= 0 || absFixed === "0.0000" ? " + " : " - ";
    return `${sign}${absFixed}${powerStr}`;
  };

  if (degree >= 3 && beta[3] !== undefined) terms.push(formatTerm(beta[3], "x³"));
  if (degree >= 2 && beta[2] !== undefined) terms.push(formatTerm(beta[2], "x²"));
  if (degree >= 1 && beta[1] !== undefined) terms.push(formatTerm(beta[1], "x"));
  terms.push(formatTerm(beta[0] ?? 0, ""));

  return { coefficients, rSquared, equation: `y = ${terms.join("")}` };
}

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
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const { input, tableCheck, xColumnName, yColumnName } =
          await resolveRegressionInputAndColumns(adapter, params);

        const safeTable = formatStatTable(input.table, tableCheck);
        const safeXColumn = quoteSingleIdentifier(xColumnName);
        const safeYColumn = quoteSingleIdentifier(yColumnName);

        const { whereSql, whereParams } = await buildStatWhereClause(
          adapter,
          input.table,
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

        const pass1Result = await adapter.executeReadQuery(pass1Sql, whereParams);
        const pass1Row = pass1Result.rows?.[0];
        if (!pass1Row) {
          throw new DbMcpError("Failed to compute regression aggregates", "INTERNAL_ERROR", ErrorCategory.INTERNAL);
        }

        const n = Number(pass1Row["n"] ?? 0);
        if (n < degree + 1) {
          throw new DbMcpError(
            `Insufficient data in table '${input.table}' for degree ${degree} regression (need at least ${degree + 1} points, got ${n})`,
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
          !Number.isFinite(minX) || !Number.isFinite(maxX) || !Number.isFinite(maxAbsX) ||
          !Number.isFinite(minY) || !Number.isFinite(maxY) || !Number.isFinite(maxAbsY)
        ) {
          throw new DbMcpError(
            "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
            "MATH_INVALID_RESULT",
            ErrorCategory.VALIDATION,
          );
        }

        const intMinX = typeof pass1Row["int_min_x"] === "string" && /^-?\d+$/.test(pass1Row["int_min_x"]) ? pass1Row["int_min_x"] : null;
        const intMaxX = typeof pass1Row["int_max_x"] === "string" && /^-?\d+$/.test(pass1Row["int_max_x"]) ? pass1Row["int_max_x"] : null;
        const intMinY = typeof pass1Row["int_min_y"] === "string" && /^-?\d+$/.test(pass1Row["int_min_y"]) ? pass1Row["int_min_y"] : null;

        const realCountX = Number(pass1Row["real_count_x"] ?? 0);
        const isConstantX =
          (realCountX === 0 && intMinX !== null && intMinX === intMaxX) ||
          (intMinX === null && minX === maxX) ||
          (realCountX > 0 && intMinX !== null && intMinX === intMaxX && minX === maxX && Number.isInteger(minX) && BigInt(minX).toString() === intMinX);
        if (isConstantX) {
          throw new DbMcpError("Matrix is singular, cannot compute inverse", "MATH_SINGULAR", ErrorCategory.VALIDATION);
        }

        const useIntShiftX = intMinX !== null && maxAbsX >= 4503599627370496 && maxAbsX <= 9223372036854775808 && maxX - minX <= 4503599627370496 && (minX >= 0 || maxX < 0);
        const useIntShiftY = intMinY !== null && maxAbsY >= 4503599627370496 && maxAbsY <= 9223372036854775808 && maxY - minY <= 4503599627370496 && (minY >= 0 || maxY < 0);

        const rawXExpr = useIntShiftX && intMinX !== null ? buildShiftedIntExpr(safeXColumn, intMinX) : `CAST(${safeXColumn} AS REAL)`;
        const rawYExpr = useIntShiftY && intMinY !== null ? buildShiftedIntExpr(safeYColumn, intMinY) : `CAST(${safeYColumn} AS REAL)`;
        const addShiftedBase = (intMin: string | null, useShift: boolean, exprVal: number): number => {
          if (!useShift || intMin === null || !Number.isFinite(exprVal)) return exprVal;
          const intPart = Math.trunc(exprVal);
          if (!Number.isSafeInteger(intPart)) return Number(intMin) + exprVal;
          return Number(BigInt(intMin) + BigInt(intPart)) + (exprVal - intPart);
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
          throw new DbMcpError("Matrix is singular, cannot compute inverse", "MATH_SINGULAR", ErrorCategory.VALIDATION);
        }

        const rawScaleX = computePowerOf2Scale(sMaxAbsX);
        const rawScaleY = computePowerOf2Scale(sMaxAbsY);

        let sx0: number;
        let sy0: number;
        if (
          rawMeanX !== null && rawMeanX !== undefined && Number.isFinite(Number(rawMeanX)) &&
          rawMeanY !== null && rawMeanY !== undefined && Number.isFinite(Number(rawMeanY))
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
          sy0 = sMinY === sMaxY ? sMinY : Number(fbRow?.["smy"] ?? 0) * rawScaleY;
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

        const deltaXScaled = Math.max(Math.abs(sMaxX / rawScaleX - sx0 / rawScaleX), Math.abs(sMinX / rawScaleX - sx0 / rawScaleX));
        const deltaX = deltaXScaled * rawScaleX;
        if (deltaXScaled === 0 || !Number.isFinite(deltaX) || deltaX === 0) {
          throw new DbMcpError("Matrix is singular, cannot compute inverse", "MATH_SINGULAR", ErrorCategory.VALIDATION);
        }

        const deltaYScaled = sMinY === sMaxY ? 0 : Math.max(Math.abs(sMaxY / rawScaleY - sy0 / rawScaleY), Math.abs(sMinY / rawScaleY - sy0 / rawScaleY));
        const deltaY = deltaYScaled * rawScaleY;

        const scaleX = computeSpreadPowerOf2Scale(deltaX);
        const scaleY = deltaYScaled === 0 || !Number.isFinite(deltaY) || deltaY === 0 ? 1 : computeSpreadPowerOf2Scale(deltaY);

        const uExpr = sMaxAbsX > 1e150 ? `((${rawXExpr} / ${scaleX}) - ${sx0 / scaleX})` : `((${rawXExpr} - ${sx0}) / ${scaleX})`;
        const vExpr = sMinY === sMaxY ? "0.0" : sMaxAbsY > 1e150 ? `((${rawYExpr} / ${scaleY}) - ${sy0 / scaleY})` : `((${rawYExpr} - ${sy0}) / ${scaleY})`;

        const sumCols = [`SUM(${vExpr}) as sum_v`, `SUM(${vExpr} * ${vExpr}) as sum_v2`];
        for (let p = 1; p <= degree * 2; p++) sumCols.push(`SUM(${Array(p).fill(uExpr).join(" * ")}) as sum_u${p}`);
        for (let p = 1; p <= degree; p++) sumCols.push(`SUM(${Array(p).fill(uExpr).join(" * ")} * ${vExpr}) as sum_u${p}v`);

        const result = await adapter.executeReadQuery(`SELECT ${sumCols.join(", ")} FROM ${safeTable} ${baseWhere}`, whereParams);
        const row = result.rows?.[0];
        if (!row) {
          throw new DbMcpError("Failed to compute regression aggregates", "INTERNAL_ERROR", ErrorCategory.INTERNAL);
        }

        const { coefficients, rSquared, equation } = solvePolynomialRegression(n, degree, row, x0, y0, scaleX, scaleY);

        return {
          success: true,
          type: degree === 1 ? "linear" : `polynomial_${degree}`,
          sampleSize: n,
          coefficients,
          rSquared: Math.round(rSquared * 10000) / 10000,
          equation,
        };
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}
