import {
  validateColumnsExist,
  validateNumericColumn,
  validateTableExists,
  formatStatTable,
  buildStatWhereClause,
  resolveStatWhereAliases,
  extractBareColumnName,
} from "../helpers.js";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { readOnly } from "../../../../../utils/annotations.js";
import { quoteSingleIdentifier } from "../../../../../utils/index.js";
import { resolveAliases } from "../../../types.js";
import {
  formatHandlerError,
  DbMcpError,
  ErrorCategory,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import {
  RegressionSchema,
  StatsRegressionOutputSchema,
} from "../../../schemas/stats.js";
import { matrixMultiply, matrixInverse } from "../math-helpers.js";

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

function computeSpreadPowerOf2Scale(spread: number): number {
  if (!Number.isFinite(spread) || spread <= 0) {
    return 1;
  }
  const exp = Math.max(-1022, Math.min(1023, Math.floor(Math.log2(spread))));
  return Math.pow(2, exp);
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
              xColumn: rec["xColumn"] ?? rec["columns"][0],
              yColumn: rec["yColumn"] ?? rec["columns"][1],
            };
          }
        }
        let aliasedParams = resolveAliases(rawParams, {
          tableName: "table",
          name: "table",
          xColumnName: "xColumn",
          x: "xColumn",
          column1: "xColumn",
          col1: "xColumn",
          columnName1: "xColumn",
          yColumnName: "yColumn",
          y: "yColumn",
          column2: "yColumn",
          col2: "yColumn",
          columnName2: "yColumn",
        });
        aliasedParams = resolveStatWhereAliases(aliasedParams);
        const input = RegressionSchema.parse(aliasedParams);

        if (input.degree < 1 || input.degree > 3) {
          throw new ValidationError(
            `'degree' must be between 1 and 3 (got ${input.degree})`,
            "VALIDATION_ERROR",
          );
        }

        const tableCheck = await validateTableExists(adapter, input.table);
        const [resolvedXCol, resolvedYCol] = await validateColumnsExist(
          adapter,
          input.table,
          [input.xColumn, input.yColumn],
        );
        const xColumnName =
          resolvedXCol ?? extractBareColumnName(input.xColumn, tableCheck.table);
        const yColumnName =
          resolvedYCol ?? extractBareColumnName(input.yColumn, tableCheck.table);

        await validateNumericColumn(adapter, input.table, xColumnName);
        await validateNumericColumn(adapter, input.table, yColumnName);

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

        // Pass 1: Compute sample count, means, and ranges for centering and power-of-2 scaling
        const pass1Sql = `
          SELECT COUNT(*) as n,
                 AVG(CAST(${safeXColumn} AS REAL)) as mean_x,
                 MIN(CAST(${safeXColumn} AS REAL)) as min_x,
                 MAX(CAST(${safeXColumn} AS REAL)) as max_x,
                 MAX(ABS(CAST(${safeXColumn} AS REAL))) as max_abs_x,
                 AVG(CAST(${safeYColumn} AS REAL)) as mean_y,
                 MIN(CAST(${safeYColumn} AS REAL)) as min_y,
                 MAX(CAST(${safeYColumn} AS REAL)) as max_y,
                 MAX(ABS(CAST(${safeYColumn} AS REAL))) as max_abs_y
          FROM ${safeTable}
          ${baseWhere}
        `;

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

        if (minX === maxX) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const rawScaleX = computePowerOf2Scale(maxAbsX);
        const rawScaleY = computePowerOf2Scale(maxAbsY);

        let x0: number;
        let y0: number;
        const rawMeanX = pass1Row["mean_x"];
        const rawMeanY = pass1Row["mean_y"];
        if (
          rawMeanX !== null &&
          rawMeanX !== undefined &&
          Number.isFinite(Number(rawMeanX)) &&
          rawMeanY !== null &&
          rawMeanY !== undefined &&
          Number.isFinite(Number(rawMeanY))
        ) {
          x0 = Number(rawMeanX);
          y0 = Number(rawMeanY);
        } else {
          const fbRes = await adapter.executeReadQuery(
            `SELECT AVG(CAST(${safeXColumn} AS REAL) / ?) as smx,
                    AVG(CAST(${safeYColumn} AS REAL) / ?) as smy
             FROM ${safeTable}
             ${baseWhere}`,
            [rawScaleX, rawScaleY, ...whereParams],
          );
          const fbRow = fbRes.rows?.[0];
          x0 = Number(fbRow?.["smx"] ?? 0) * rawScaleX;
          y0 = Number(fbRow?.["smy"] ?? 0) * rawScaleY;
          if (!Number.isFinite(x0) || !Number.isFinite(y0)) {
            throw new DbMcpError(
              "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.",
              "MATH_INVALID_RESULT",
              ErrorCategory.VALIDATION,
            );
          }
        }

        const deltaXScaled = Math.max(
          Math.abs(maxX / rawScaleX - x0 / rawScaleX),
          Math.abs(minX / rawScaleX - x0 / rawScaleX),
        );
        const deltaX = deltaXScaled * rawScaleX;
        if (deltaXScaled === 0 || !Number.isFinite(deltaX) || deltaX === 0) {
          throw new DbMcpError(
            "Matrix is singular, cannot compute inverse",
            "MATH_SINGULAR",
            ErrorCategory.VALIDATION,
          );
        }

        const deltaYScaled = Math.max(
          Math.abs(maxY / rawScaleY - y0 / rawScaleY),
          Math.abs(minY / rawScaleY - y0 / rawScaleY),
        );
        const deltaY = deltaYScaled * rawScaleY;

        const scaleX = computeSpreadPowerOf2Scale(deltaX);
        const scaleY =
          deltaYScaled === 0 || !Number.isFinite(deltaY) || deltaY === 0
            ? 1
            : computeSpreadPowerOf2Scale(deltaY);

        // Pass 2: Compute centered and scaled moments in [-2, 2]
        const uExpr =
          maxAbsX > 1e150
            ? `((CAST(${safeXColumn} AS REAL) / ${scaleX}) - ${x0 / scaleX})`
            : `((CAST(${safeXColumn} AS REAL) - ${x0}) / ${scaleX})`;
        const vExpr =
          maxAbsY > 1e150
            ? `((CAST(${safeYColumn} AS REAL) / ${scaleY}) - ${y0 / scaleY})`
            : `((CAST(${safeYColumn} AS REAL) - ${y0}) / ${scaleY})`;

        const sumCols: string[] = [];
        sumCols.push(`SUM(${vExpr}) as sum_v`);
        sumCols.push(`SUM(${vExpr} * ${vExpr}) as sum_v2`);

        for (let p = 1; p <= degree * 2; p++) {
          const uPower = Array(p).fill(uExpr).join(" * ");
          sumCols.push(`SUM(${uPower}) as sum_u${p}`);
        }

        for (let p = 1; p <= degree; p++) {
          const uPower = Array(p).fill(uExpr).join(" * ");
          sumCols.push(`SUM(${uPower} * ${vExpr}) as sum_u${p}v`);
        }

        const pass2Sql = `
          SELECT ${sumCols.join(", ")}
          FROM ${safeTable}
          ${baseWhere}
        `;

        const result = await adapter.executeReadQuery(pass2Sql, whereParams);
        const row = result.rows?.[0];
        if (!row) {
          throw new DbMcpError(
            "Failed to compute regression aggregates",
            "INTERNAL_ERROR",
            ErrorCategory.INTERNAL,
          );
        }

        const sum_v = Number(row["sum_v"] ?? 0);
        const sum_v2 = Number(row["sum_v2"] ?? 0);

        const sumU = (p: number): number =>
          p === 0 ? n : Number(row[`sum_u${p}`] ?? 0);
        const sumUV = (p: number): number =>
          p === 0 ? sum_v : Number(row[`sum_u${p}v`] ?? 0);

        const UtU: number[][] = [];
        const UtV: number[][] = [];

        for (let i = 0; i <= degree; i++) {
          const rowU: number[] = [];
          for (let j = 0; j <= degree; j++) {
            rowU.push(sumU(i + j));
          }
          UtU.push(rowU);
          UtV.push([sumUV(i)]);
        }

        const UtUInv = matrixInverse(UtU);
        const rawTildeGamma = matrixMultiply(UtUInv, UtV).map(
          (r: number[]) => r[0] ?? 0,
        );
        const maxGamma = Math.max(0, ...rawTildeGamma.map(Math.abs));
        const tildeGamma = rawTildeGamma.map((val) =>
          maxGamma > 0 && Math.abs(val) <= maxGamma * 1e-12 ? 0 : val,
        );

        const meanV = sum_v / n;
        const ssTot = Math.max(0, sum_v2 - n * meanV * meanV);

        let gammaUtV = 0;
        for (let i = 0; i <= degree; i++) {
          gammaUtV += (tildeGamma[i] ?? 0) * sumUV(i);
        }

        const ssRes = Math.max(0, sum_v2 - gammaUtV);
        const rSquared = ssTot <= 1e-12 ? 1 : Math.min(1, Math.max(0, 1 - ssRes / ssTot));

        // Transform centered/scaled coefficients tildeGamma back to uncentered beta
        // u = (x - x0) / scaleX = a * x + b, where a = 1 / scaleX, b = -x0 / scaleX
        const g0 = tildeGamma[0] ?? 0;
        const g1 = tildeGamma[1] ?? 0;
        const g2 = tildeGamma[2] ?? 0;
        const g3 = tildeGamma[3] ?? 0;
        const b = -x0 / scaleX;

        const c1 = g1 + b * (2 * g2 + 3 * b * g3);
        const c2 = g2 + 3 * b * g3;
        const c3 = g3;
        const scaleRatio = scaleY / scaleX;

        const beta0 =
          y0 + scaleY * (g0 + b * (g1 + b * (g2 + b * g3)));
        const beta1 = c1 === 0 ? 0 : c1 * scaleRatio;
        const beta2 =
          degree >= 2
            ? c2 === 0
              ? 0
              : (c2 * scaleRatio) / scaleX
            : 0;
        const beta3 =
          degree >= 3
            ? c3 === 0
              ? 0
              : ((c3 * scaleRatio) / scaleX) / scaleX
            : 0;

        const beta: number[] = [beta0, beta1, beta2, beta3];

        const coefficients: {
          intercept: number;
          linear?: number;
          quadratic?: number;
          cubic?: number;
        } = {
          intercept: beta0,
        };

        if (degree >= 1) coefficients.linear = beta1;
        if (degree >= 2) coefficients.quadratic = beta2;
        if (degree >= 3) coefficients.cubic = beta3;

        // Prevent NaN/Infinity or IEEE-754 underflow to zero from returning invalid coefficients
        if (
          !Number.isFinite(coefficients.intercept) ||
          (coefficients.linear !== undefined &&
            !Number.isFinite(coefficients.linear)) ||
          (coefficients.quadratic !== undefined &&
            !Number.isFinite(coefficients.quadratic)) ||
          (coefficients.cubic !== undefined &&
            !Number.isFinite(coefficients.cubic)) ||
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
          if (terms.length === 0) {
            return `${coef.toFixed(4)}${powerStr}`;
          }
          const sign = coef >= 0 ? " + " : " - ";
          return `${sign}${Math.abs(coef).toFixed(4)}${powerStr}`;
        };

        if (degree >= 3 && beta[3] !== undefined) {
          terms.push(formatTerm(beta[3], "x³"));
        }
        if (degree >= 2 && beta[2] !== undefined) {
          terms.push(formatTerm(beta[2], "x²"));
        }
        if (degree >= 1 && beta[1] !== undefined) {
          terms.push(formatTerm(beta[1], "x"));
        }
        terms.push(formatTerm(beta[0] ?? 0, ""));

        const equation = `y = ${terms.join("")}`;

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
