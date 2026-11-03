import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { tDistPValue } from "../math-helpers.js";

export const cleanZero = (v: number): number => (v === 0 ? 0 : v);

export function computePowerOf2Scale(maxAbs: number): number {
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

export async function runOneSampleTTest(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  rawColumnName: string,
  expectedMean: number,
  rawExpectedMeanInput: unknown,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
  const statsResult = await adapter.executeReadQuery(
    `WITH data AS (
       SELECT CAST(${safeColumn} AS REAL) as val,
              CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END as int_val,
              CASE WHEN typeof(${safeColumn}) = 'real' THEN 1 END as is_real
       FROM ${safeTable}
       WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}
     ),
     stats AS (
       SELECT COUNT(val) as n, AVG(val) as mean, MIN(val) as min_val, MAX(val) as max_val, MAX(ABS(val)) as max_abs,
              CAST(MIN(int_val) AS TEXT) as int_min, CAST(MAX(int_val) AS TEXT) as int_max,
              COUNT(is_real) as real_count
       FROM data
     )
     SELECT stats.n, stats.mean, stats.min_val, stats.max_val, stats.max_abs, stats.int_min, stats.int_max, stats.real_count,
            SUM((data.val - stats.mean) * (data.val - stats.mean)) as sum_sq_diff
     FROM data CROSS JOIN stats`,
    [...whereParams],
  );

  const row0 = statsResult.rows?.[0];
  const n = Number(row0?.["n"] ?? 0);
  if (n < 2) {
    throw new DbMcpError(
      "Insufficient sample size for t-test",
      "STATS_INSUFFICIENT_SAMPLE",
      ErrorCategory.VALIDATION,
    );
  }

  const rawMinVal = row0?.["min_val"];
  const rawMaxVal = row0?.["max_val"];
  const hasMinMax =
    rawMinVal !== undefined &&
    rawMinVal !== null &&
    rawMaxVal !== undefined &&
    rawMaxVal !== null;
  const minVal = Number(rawMinVal ?? 0);
  const maxVal = Number(rawMaxVal ?? 0);
  const intMin =
    typeof row0?.["int_min"] === "string" && /^-?\d+$/.test(row0["int_min"])
      ? row0["int_min"]
      : null;
  const intMax =
    typeof row0?.["int_max"] === "string" && /^-?\d+$/.test(row0["int_max"])
      ? row0["int_max"]
      : null;
  const realCount = Number(row0?.["real_count"] ?? 0);
  const isConst =
    hasMinMax &&
    ((realCount === 0 && intMin !== null && intMin === intMax) ||
      (intMin === null && minVal === maxVal) ||
      (realCount > 0 &&
        intMin !== null &&
        intMin === intMax &&
        minVal === maxVal &&
        Number.isInteger(minVal) &&
        BigInt(minVal).toString() === intMin));

  if (isConst) {
    throw new DbMcpError(
      `Cannot compute t-statistic: stdDev=0.0000, n=${n}. ` +
        `This may indicate zero variance, non-numeric data, or that column "${rawColumnName}" does not exist.`,
      "STATS_COMPUTATION_FAILED",
      ErrorCategory.VALIDATION,
    );
  }

  const df = n - 1;
  const rawMaxAbs = row0?.["max_abs"];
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
    (minVal >= 0 || maxVal < 0);
  let scale = computePowerOf2Scale(maxAbs);

  let mean: number;
  let stdDev: number;
  let tStatistic: number;

  if (useIntShift && intMin !== null) {
    const valExpr = `(CASE WHEN typeof(${safeColumn}) = 'integer' THEN CAST(${safeColumn} - CAST('${intMin}' AS INTEGER) AS REAL) WHEN typeof(${safeColumn}) = 'real' AND ${safeColumn} >= -9223372036854774784.0 AND ${safeColumn} <= 9223372036854774784.0 THEN CAST(CAST(${safeColumn} AS INTEGER) - CAST('${intMin}' AS INTEGER) AS REAL) + (${safeColumn} - CAST(CAST(${safeColumn} AS INTEGER) AS REAL)) ELSE CAST(${safeColumn} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`;
    const intBase = Number(intMin);
    const shiftedStats = await adapter.executeReadQuery(
      `SELECT AVG(${valExpr}) as shifted_mean,
              MAX(ABS(${valExpr})) as shifted_max_abs
       FROM ${safeTable}
       WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
      [...whereParams],
    );
    const sRow = shiftedStats.rows?.[0];
    const sMaxAbs = Number(sRow?.["shifted_max_abs"] ?? 0);
    scale = computePowerOf2Scale(sMaxAbs);
    const scaledMean = Number(sRow?.["shifted_mean"] ?? NaN) / scale;
    const ssFb = await adapter.executeReadQuery(
      `SELECT SUM(((${valExpr} / ?) - ?) * ((${valExpr} / ?) - ?)) as scaled_ss
       FROM ${safeTable}
       WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
      [scale, scaledMean, scale, scaledMean, ...whereParams],
    );
    const rawScaledSs = ssFb.rows?.[0]?.["scaled_ss"];
    if (
      rawScaledSs === null ||
      rawScaledSs === undefined ||
      !Number.isFinite(Number(rawScaledSs)) ||
      !Number.isFinite(scaledMean)
    ) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
          `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    const scaledVar = Math.max(0, Number(rawScaledSs) / df);
    const scaledStdDev = Math.sqrt(scaledVar);
    mean = intBase + scaledMean * scale;
    stdDev = scaledStdDev * scale;
    const scaledDenom = scaledStdDev / Math.sqrt(n);
    if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
          `This may indicate zero variance, non-numeric data, or that column "${rawColumnName}" does not exist.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    let shiftedExpected = expectedMean - intBase;
    if (typeof rawExpectedMeanInput === "bigint") {
      try {
        shiftedExpected = Number(rawExpectedMeanInput - BigInt(intMin));
      } catch {
        /* fallback */
      }
    } else if (
      typeof rawExpectedMeanInput === "string" &&
      /^[+-]?\d+(?:\.\d+)?$/.test(rawExpectedMeanInput.trim())
    ) {
      try {
        const trimmedExp = rawExpectedMeanInput.trim();
        const dotIdx = trimmedExp.indexOf(".");
        const intPart =
          dotIdx === -1 ? trimmedExp : trimmedExp.slice(0, dotIdx);
        const fracPart =
          dotIdx === -1 ? 0 : Number(`0.${trimmedExp.slice(dotIdx + 1)}`);
        const signedFrac = intPart.startsWith("-") ? -fracPart : fracPart;
        shiftedExpected =
          Number(BigInt(intPart) - BigInt(intMin)) + signedFrac;
      } catch {
        /* fallback */
      }
    } else if (Number.isInteger(expectedMean)) {
      try {
        shiftedExpected = Number(BigInt(expectedMean) - BigInt(intMin));
      } catch {
        /* fallback */
      }
    }
    const scaledExpected = shiftedExpected / scale;
    tStatistic = Number.isFinite(scaledExpected)
      ? (scaledMean - scaledExpected) / scaledDenom
      : (mean - expectedMean) / (stdDev / Math.sqrt(n));
  } else if (scale !== 1) {
    const rawMean = row0?.["mean"];
    let scaledMean: number;
    if (
      rawMean !== null &&
      rawMean !== undefined &&
      Number.isFinite(Number(rawMean))
    ) {
      scaledMean = Number(rawMean) / scale;
    } else {
      const meanFb = await adapter.executeReadQuery(
        `SELECT AVG(CAST(${safeColumn} AS REAL) / ?) as sm FROM ${safeTable}
         WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
        [scale, ...whereParams],
      );
      scaledMean = Number(meanFb.rows?.[0]?.["sm"] ?? NaN);
    }
    const ssFb = await adapter.executeReadQuery(
      `SELECT SUM(((CAST(${safeColumn} AS REAL) / ?) - ?) * ((CAST(${safeColumn} AS REAL) / ?) - ?)) as scaled_ss
       FROM ${safeTable}
       WHERE typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999${conditions}`,
      [scale, scaledMean, scale, scaledMean, ...whereParams],
    );
    const rawScaledSs = ssFb.rows?.[0]?.["scaled_ss"];
    if (
      rawScaledSs === null ||
      rawScaledSs === undefined ||
      !Number.isFinite(Number(rawScaledSs)) ||
      !Number.isFinite(scaledMean)
    ) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
          `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    const scaledVar = Math.max(0, Number(rawScaledSs) / df);
    const scaledStdDev = Math.sqrt(scaledVar);
    mean = scaledMean * scale;
    stdDev = scaledStdDev * scale;
    if (!Number.isFinite(mean) || !Number.isFinite(stdDev)) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
          `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    const scaledDenom = scaledStdDev / Math.sqrt(n);
    if (scaledDenom === 0 || !Number.isFinite(scaledDenom)) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
          `This may indicate zero variance, non-numeric data, or that column "${rawColumnName}" does not exist.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    const scaledExpected = expectedMean / scale;
    tStatistic = Number.isFinite(scaledExpected)
      ? (scaledMean - scaledExpected) / scaledDenom
      : (mean - expectedMean) / (stdDev / Math.sqrt(n));
  } else {
    mean = Number(row0?.["mean"] ?? 0);
    const sumSqDiffVal = row0?.["sum_sq_diff"];
    if (sumSqDiffVal === null) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
          `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }
    const sumSqDiff = Number(sumSqDiffVal ?? 0);
    const variance = sumSqDiff / df;
    stdDev = Math.sqrt(variance);

    if (!Number.isFinite(stdDev)) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev is infinite (variance overflow). ` +
          `This indicates the data contains extreme values that overflow standard floating-point calculations.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }

    const denom = stdDev / Math.sqrt(n);
    if (denom === 0 || !Number.isFinite(denom)) {
      throw new DbMcpError(
        `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
          `This may indicate zero variance, non-numeric data, or that column "${rawColumnName}" does not exist.`,
        "STATS_COMPUTATION_FAILED",
        ErrorCategory.VALIDATION,
      );
    }

    tStatistic = (mean - expectedMean) / denom;
  }

  if (!Number.isFinite(tStatistic)) {
    throw new DbMcpError(
      `Cannot compute t-statistic: stdDev=${stdDev.toFixed(4)}, n=${n}. ` +
        `This may indicate zero variance, non-numeric data, or that column "${rawColumnName}" does not exist.`,
      "STATS_COMPUTATION_FAILED",
      ErrorCategory.VALIDATION,
    );
  }

  const pValue = cleanZero(tDistPValue(tStatistic, df));

  return {
    success: true,
    testType: "ttest_one",
    statistic: cleanZero(tStatistic),
    pValue,
    degreesOfFreedom: df,
    significant: pValue < 0.05,
    details: {
      sampleMean: cleanZero(mean),
      sampleStdDev: cleanZero(stdDev),
      sampleSize: n,
      expectedMean: cleanZero(expectedMean),
    },
  };
}
