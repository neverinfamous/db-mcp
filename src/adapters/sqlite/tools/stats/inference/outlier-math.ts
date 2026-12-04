/**
 * Pass-1 Analysis & Integer-Shift Math Helpers for sqlite_stats_outliers
 */

import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";

export const normZero = (v: number): number => (Object.is(v, -0) ? 0 : v);

export const OUTLIER_MATH_INVALID_MSG =
  "Outlier calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values.";

export interface AnalyzedOutlierPass1 {
  minVal: number;
  maxAbs: number;
  isConstantColumn: boolean;
  useIntShift: boolean;
  valExpr: string;
  intMin: string | null;
  rawMean: unknown;
}

export function addIntBase(
  exprVal: number,
  useIntShift: boolean,
  intMin: string | null,
): number {
  if (!useIntShift || intMin === null || !Number.isFinite(exprVal)) {
    return exprVal;
  }
  const intPart = Math.trunc(exprVal);
  if (!Number.isSafeInteger(intPart)) {
    return Number(intMin) + exprVal;
  }
  const fracPart = exprVal - intPart;
  return Number(BigInt(intMin) + BigInt(intPart)) + fracPart;
}

export function analyzeOutlierPass1(
  pass1Row: Record<string, unknown> | undefined,
  safeColumn: string,
): AnalyzedOutlierPass1 {
  const minVal = normZero(Number(pass1Row?.["min_val"] ?? 0));
  const maxVal = normZero(Number(pass1Row?.["max_val"] ?? 0));
  const maxAbs = normZero(Number(pass1Row?.["max_abs"] ?? 0));
  if (
    !Number.isFinite(minVal) ||
    !Number.isFinite(maxVal) ||
    !Number.isFinite(maxAbs)
  ) {
    throw new DbMcpError(
      OUTLIER_MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }

  const intMin =
    typeof pass1Row?.["int_min"] === "string" &&
    /^-?\d+$/.test(pass1Row["int_min"])
      ? pass1Row["int_min"]
      : null;
  const intMax =
    typeof pass1Row?.["int_max"] === "string" &&
    /^-?\d+$/.test(pass1Row["int_max"])
      ? pass1Row["int_max"]
      : null;
  const realCount = Number(pass1Row?.["real_count"] ?? 0);
  const isConstantColumn =
    (realCount === 0 && intMin !== null && intMin === intMax) ||
    (intMin === null && minVal === maxVal) ||
    (realCount > 0 &&
      intMin !== null &&
      intMin === intMax &&
      minVal === maxVal &&
      Number.isInteger(minVal) &&
      BigInt(minVal).toString() === intMin);
  const useIntShift =
    intMin !== null &&
    maxAbs >= 4503599627370496 &&
    maxAbs <= 9223372036854775808 &&
    maxVal - minVal <= 4503599627370496 &&
    (minVal >= 0 || maxVal < 0);
  const valExpr = useIntShift
    ? `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeColumn}) = 'real' AND ${safeColumn} >= -9223372036854774784.0 AND ${safeColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeColumn} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeColumn} - CAST(CAST(${safeColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`
    : `CAST(${safeColumn} AS REAL)`;

  return {
    minVal,
    maxAbs,
    isConstantColumn,
    useIntShift,
    valExpr,
    intMin,
    rawMean: pass1Row?.["mean"],
  };
}
