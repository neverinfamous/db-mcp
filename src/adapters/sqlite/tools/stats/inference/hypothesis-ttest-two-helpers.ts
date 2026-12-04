/**
 * Two-Sample Welch's t-Test Scaling & Metadata Helpers
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { computePowerOf2Scale } from "./hypothesis-ttest-one.js";

export interface TwoSampleGroupMeta {
  min: number;
  intMin: string | null;
  isConst: boolean;
  useIntShift: boolean;
  scale: number;
}

export interface TwoSampleComputedStats {
  mean1: number;
  mean2: number;
  var1: number;
  var2: number;
  stdDev1: number | undefined;
  stdDev2: number | undefined;
  tStatistic: number;
  df: number;
}

export function throwTwoSampleOverflow(): never {
  throw new DbMcpError(
    `Cannot compute t-statistic: variance is infinite (variance overflow). ` +
      `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
    "STATS_COMPUTATION_FAILED",
    ErrorCategory.VALIDATION,
  );
}

export function throwTwoSampleZeroVar(var1: number, var2: number): never {
  throw new DbMcpError(
    `Cannot compute t-statistic: var1=${Number.isFinite(var1) ? var1.toFixed(4) : "Inf"}, var2=${Number.isFinite(var2) ? var2.toFixed(4) : "Inf"}. ` +
      `This may indicate zero variance or non-numeric data.`,
    "STATS_COMPUTATION_FAILED",
    ErrorCategory.VALIDATION,
  );
}

export function extractTwoSampleGroupMeta(
  row0: Record<string, unknown> | undefined,
  suffix: "1" | "2",
): TwoSampleGroupMeta {
  const rawMin = row0?.[`min${suffix}`];
  const rawMax = row0?.[`max${suffix}`];
  const hasMinMax =
    rawMin !== undefined &&
    rawMin !== null &&
    rawMax !== undefined &&
    rawMax !== null;
  const min = Number(rawMin ?? 0);
  const max = Number(rawMax ?? 0);
  const rawIntMin = row0?.[`int_min${suffix}`];
  const rawIntMax = row0?.[`int_max${suffix}`];
  const intMin =
    typeof rawIntMin === "string" && /^-?\d+$/.test(rawIntMin)
      ? rawIntMin
      : null;
  const intMax =
    typeof rawIntMax === "string" && /^-?\d+$/.test(rawIntMax)
      ? rawIntMax
      : null;
  const realCount = Number(row0?.[`real_count${suffix}`] ?? 0);
  const isConst =
    hasMinMax &&
    ((realCount === 0 && intMin !== null && intMin === intMax) ||
      (intMin === null && min === max) ||
      (realCount > 0 &&
        intMin !== null &&
        intMin === intMax &&
        min === max &&
        Number.isInteger(min) &&
        BigInt(min).toString() === intMin));
  const rawMaxAbs = row0?.[`max_abs${suffix}`];
  const maxAbs =
    rawMaxAbs !== undefined &&
    rawMaxAbs !== null &&
    Number.isFinite(Number(rawMaxAbs))
      ? Number(rawMaxAbs)
      : 0;
  const useIntShift =
    hasMinMax &&
    intMin !== null &&
    maxAbs >= 4503599627370496 &&
    maxAbs <= 9223372036854775808 &&
    (min >= 0 || max < 0);
  return {
    min,
    intMin,
    isConst,
    useIntShift,
    scale: computePowerOf2Scale(maxAbs),
  };
}

export const buildTwoSampleValExpr = (
  safeCol: string,
  baseStr: string | null,
): string =>
  baseStr !== null
    ? `(CASE WHEN typeof(${safeCol}) = 'integer' THEN CAST(${safeCol} - CAST('${baseStr}' AS INTEGER) AS REAL) WHEN typeof(${safeCol}) = 'real' AND ${safeCol} >= -9223372036854774784.0 AND ${safeCol} <= 9223372036854774784.0 THEN CAST(CAST(${safeCol} AS INTEGER) - CAST('${baseStr}' AS INTEGER) AS REAL) + (${safeCol} - CAST(CAST(${safeCol} AS INTEGER) AS REAL)) ELSE CAST(${safeCol} AS REAL) - CAST(CAST('${baseStr}' AS INTEGER) AS REAL) END)`
    : `CAST(${safeCol} AS REAL)`;

export async function resolveScaledTwoSampleMeans(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  row0: Record<string, unknown> | undefined,
  g1: TwoSampleGroupMeta,
  g2: TwoSampleGroupMeta,
  baseStr1: string | null,
  baseStr2: string | null,
  val1Expr: string,
  val2Expr: string,
  conditions: string,
  whereParams: unknown[],
): Promise<{ sm1: number; sm2: number; scale1: number; scale2: number }> {
  let { scale: scale1 } = g1;
  let { scale: scale2 } = g2;
  const rawM1 = row0?.["mean1"];
  const rawM2 = row0?.["mean2"];
  const hasFiniteRawMeans =
    baseStr1 === null &&
    baseStr2 === null &&
    rawM1 !== null &&
    rawM1 !== undefined &&
    Number.isFinite(Number(rawM1)) &&
    rawM2 !== null &&
    rawM2 !== undefined &&
    Number.isFinite(Number(rawM2));
  if (hasFiniteRawMeans) {
    return {
      sm1: g1.isConst ? g1.min / scale1 : Number(rawM1) / scale1,
      sm2: g2.isConst ? g2.min / scale2 : Number(rawM2) / scale2,
      scale1,
      scale2,
    };
  }
  const shiftedStats = await adapter.executeReadQuery(
    `SELECT
       AVG(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN (${val1Expr}) / ? END) as sm1,
       MAX(CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN ABS(${val1Expr}) END) as s_max_abs1,
       AVG(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN (${val2Expr}) / ? END) as sm2,
       MAX(CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN ABS(${val2Expr}) END) as s_max_abs2
     FROM ${safeTable} WHERE 1=1${conditions}`,
    [
      baseStr1 !== null ? 1 : scale1,
      baseStr2 !== null ? 1 : scale2,
      ...whereParams,
    ],
  );
  const sRow = shiftedStats.rows?.[0];
  let sm1: number;
  if (baseStr1 !== null) {
    scale1 = computePowerOf2Scale(Number(sRow?.["s_max_abs1"] ?? 0));
    sm1 = g1.isConst ? 0 : Number(sRow?.["sm1"] ?? NaN) / scale1;
  } else {
    sm1 = g1.isConst ? g1.min / scale1 : Number(sRow?.["sm1"] ?? NaN);
  }
  let sm2: number;
  if (baseStr2 !== null) {
    scale2 = computePowerOf2Scale(Number(sRow?.["s_max_abs2"] ?? 0));
    sm2 = g2.isConst ? 0 : Number(sRow?.["sm2"] ?? NaN) / scale2;
  } else {
    sm2 = g2.isConst ? g2.min / scale2 : Number(sRow?.["sm2"] ?? NaN);
  }
  return { sm1, sm2, scale1, scale2 };
}
