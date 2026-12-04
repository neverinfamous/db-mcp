/**
 * Numerical Scaling & Polynomial Normal-Equation Solver for sqlite_stats_regression
 */

import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { matrixMultiply, matrixInverse } from "../math-helpers.js";

export function computePowerOf2Scale(maxAbs: number): number {
  if (
    !Number.isFinite(maxAbs) ||
    maxAbs === 0 ||
    (maxAbs >= 1e-100 && maxAbs <= 1e100)
  ) {
    return 1;
  }
  return Math.pow(
    2,
    Math.max(-1022, Math.min(1023, Math.floor(Math.log2(maxAbs)))),
  );
}

export function computeSpreadPowerOf2Scale(
  spread: number,
  rawScale = 1,
): number {
  if (!Number.isFinite(spread) || spread <= 0) return 1;
  const rawExp =
    Number.isFinite(rawScale) && rawScale > 0
      ? Math.round(Math.log2(rawScale))
      : 0;
  return Math.pow(
    2,
    Math.max(-1022, Math.min(1023, Math.floor(Math.log2(spread)) + rawExp)),
  );
}

export const buildShiftedIntExpr = (safeCol: string, intMin: string): string =>
  `(CASE WHEN typeof(${safeCol}) = 'integer' THEN CAST(${safeCol} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeCol}) = 'real' AND ${safeCol} >= -9223372036854774784.0 AND ${safeCol} <= 9223372036854774784.0 THEN CAST(CAST(${safeCol} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeCol} - CAST(CAST(${safeCol} AS INTEGER) AS REAL)) ELSE CAST(${safeCol} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`;

function formatPolynomialEquation(
  degree: number,
  beta: readonly number[],
): string {
  const terms: string[] = [];
  const formatTerm = (coef: number, powerStr: string): string => {
    const absFixed = Math.abs(coef).toFixed(4);
    if (terms.length === 0) {
      return `${absFixed === "0.0000" ? "0.0000" : coef.toFixed(4)}${powerStr}`;
    }
    const sign = coef >= 0 || absFixed === "0.0000" ? " + " : " - ";
    return `${sign}${absFixed}${powerStr}`;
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
  return `y = ${terms.join("")}`;
}

function solveNormalEquationGamma(
  n: number,
  degree: number,
  row: Record<string, unknown>,
): { tildeGamma: number[]; rSquared: number } {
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
    for (let j = 0; j <= degree; j++) rowU.push(sumU(i + j));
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
  const rSquared =
    ssTot <= 1e-12 ? 1 : Math.min(1, Math.max(0, 1 - ssRes / ssTot));
  return { tildeGamma, rSquared };
}

export function solvePolynomialRegression(
  n: number,
  degree: number,
  row: Record<string, unknown>,
  x0: number,
  y0: number,
  scaleX: number,
  scaleY: number,
): {
  coefficients: {
    intercept: number;
    linear?: number;
    quadratic?: number;
    cubic?: number;
  };
  rSquared: number;
  equation: string;
} {
  const { tildeGamma, rSquared } = solveNormalEquationGamma(n, degree, row);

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
  const beta3 =
    degree >= 3 ? (c3 === 0 ? 0 : (c3 * scaleRatio) / scaleX / scaleX) : 0;

  const normZero = (v: number): number => (Object.is(v, -0) ? 0 : v);
  const beta = [
    normZero(beta0),
    normZero(beta1),
    normZero(beta2),
    normZero(beta3),
  ];

  const coefficients: {
    intercept: number;
    linear?: number;
    quadratic?: number;
    cubic?: number;
  } = {
    intercept: normZero(beta0),
  };
  if (degree >= 1) coefficients.linear = normZero(beta1);
  if (degree >= 2) coefficients.quadratic = normZero(beta2);
  if (degree >= 3) coefficients.cubic = normZero(beta3);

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

  return {
    coefficients,
    rSquared,
    equation: formatPolynomialEquation(degree, beta),
  };
}
