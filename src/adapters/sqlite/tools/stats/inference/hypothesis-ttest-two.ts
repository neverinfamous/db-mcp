import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import { tDistPValue } from "../math-helpers.js";
import { cleanZero } from "./hypothesis-ttest-one.js";
import {
  buildTwoSampleValExpr,
  extractTwoSampleGroupMeta,
  resolveScaledTwoSampleMeans,
  throwTwoSampleOverflow,
  throwTwoSampleZeroVar,
  type TwoSampleComputedStats,
  type TwoSampleGroupMeta,
} from "./hypothesis-ttest-two-helpers.js";

function finalizeScaledOrShiftedTwoSample(
  g1: TwoSampleGroupMeta,
  g2: TwoSampleGroupMeta,
  n1: number,
  n2: number,
  baseStr1: string | null,
  baseStr2: string | null,
  sm1: number,
  sm2: number,
  scale1: number,
  scale2: number,
  rawSs1: unknown,
  rawSs2: unknown,
): TwoSampleComputedStats {
  if (
    rawSs1 === null ||
    rawSs1 === undefined ||
    rawSs2 === null ||
    rawSs2 === undefined ||
    !Number.isFinite(Number(rawSs1)) ||
    !Number.isFinite(Number(rawSs2)) ||
    !Number.isFinite(sm1) ||
    !Number.isFinite(sm2)
  ) {
    throwTwoSampleOverflow();
  }
  const scaledVar1 = g1.isConst ? 0 : Math.max(0, Number(rawSs1) / (n1 - 1));
  const scaledVar2 = g2.isConst ? 0 : Math.max(0, Number(rawSs2) / (n2 - 1));
  const mean1 = g1.isConst ? g1.min : (baseStr1 !== null ? Number(baseStr1) : 0) + sm1 * scale1;
  const mean2 = g2.isConst ? g2.min : (baseStr2 !== null ? Number(baseStr2) : 0) + sm2 * scale2;
  const stdDev1 = Math.sqrt(scaledVar1) * scale1;
  const stdDev2 = Math.sqrt(scaledVar2) * scale2;
  const var1 = scaledVar1 * scale1 * scale1;
  const var2 = scaledVar2 * scale2 * scale2;
  if (
    !Number.isFinite(mean1) ||
    !Number.isFinite(mean2) ||
    !Number.isFinite(stdDev1) ||
    !Number.isFinite(stdDev2)
  ) {
    throwTwoSampleOverflow();
  }
  const se1 = (Math.sqrt(scaledVar1) / Math.sqrt(n1)) * scale1;
  const se2 = (Math.sqrt(scaledVar2) / Math.sqrt(n2)) * scale2;
  const maxSe = Math.max(se1, se2);
  if (maxSe === 0 || !Number.isFinite(maxSe)) throwTwoSampleZeroVar(var1, var2);
  const r1 = se1 / maxSe;
  const r2 = se2 / maxSe;
  const normDenom = Math.sqrt(r1 * r1 + r2 * r2);
  let tStatistic: number;
  if (baseStr1 !== null && baseStr2 !== null) {
    const baseDiff = Number(BigInt(baseStr1) - BigInt(baseStr2));
    tStatistic =
      (baseDiff / maxSe + (sm1 * (scale1 / maxSe) - sm2 * (scale2 / maxSe))) /
      normDenom;
  } else if (scale1 === scale2 && baseStr1 === null && baseStr2 === null) {
    tStatistic = ((sm1 - sm2) * (scale1 / maxSe)) / normDenom;
  } else {
    const meanDiff = mean1 - mean2;
    tStatistic = Number.isFinite(meanDiff)
      ? meanDiff / maxSe / normDenom
      : (mean1 / maxSe - mean2 / maxSe) / normDenom;
  }
  const dfNum = Math.pow(r1 * r1 + r2 * r2, 2);
  const dfDen = Math.pow(r1, 4) / (n1 - 1) + Math.pow(r2, 4) / (n2 - 1);
  return {
    mean1,
    mean2,
    var1,
    var2,
    stdDev1,
    stdDev2,
    tStatistic,
    df: Number.isFinite(dfNum / dfDen) ? dfNum / dfDen : n1 + n2 - 2,
  };
}

async function computeScaledOrShiftedTwoSample(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  row0: Record<string, unknown> | undefined,
  g1: TwoSampleGroupMeta,
  g2: TwoSampleGroupMeta,
  n1: number,
  n2: number,
  conditions: string,
  whereParams: unknown[],
): Promise<TwoSampleComputedStats> {
  const baseStr1 = g1.useIntShift && g1.intMin !== null ? g1.intMin : null;
  const baseStr2 = g2.useIntShift && g2.intMin !== null ? g2.intMin : null;
  const val1Expr = buildTwoSampleValExpr(safeColumn, baseStr1);
  const val2Expr = buildTwoSampleValExpr(safeColumn2, baseStr2);
  const { sm1, sm2, scale1, scale2 } = await resolveScaledTwoSampleMeans(
    adapter,
    safeTable,
    safeColumn,
    safeColumn2,
    row0,
    g1,
    g2,
    baseStr1,
    baseStr2,
    val1Expr,
    val2Expr,
    conditions,
    whereParams,
  );
  const ssFb = await adapter.executeReadQuery(
    `WITH data AS (
       SELECT
         CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN (${val1Expr} / ?) END as u1,
         CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN (${val2Expr} / ?) END as u2
       FROM ${safeTable} WHERE 1=1${conditions}
     )
     SELECT SUM((u1 - ?) * (u1 - ?)) as ss1, SUM((u2 - ?) * (u2 - ?)) as ss2 FROM data`,
    [scale1, scale2, ...whereParams, sm1, sm1, sm2, sm2],
  );
  return finalizeScaledOrShiftedTwoSample(
    g1,
    g2,
    n1,
    n2,
    baseStr1,
    baseStr2,
    sm1,
    sm2,
    scale1,
    scale2,
    g1.isConst ? 0 : ssFb.rows?.[0]?.["ss1"],
    g2.isConst ? 0 : ssFb.rows?.[0]?.["ss2"],
  );
}

function computeUnscaledTwoSampleStats(
  row0: Record<string, unknown> | undefined,
  g1: TwoSampleGroupMeta,
  g2: TwoSampleGroupMeta,
  n1: number,
  n2: number,
): TwoSampleComputedStats {
  const mean1 = g1.isConst ? g1.min : Number(row0?.["mean1"] ?? 0);
  const mean2 = g2.isConst ? g2.min : Number(row0?.["mean2"] ?? 0);
  const sumSqDiff1Val = g1.isConst ? 0 : row0?.["sum_sq_diff1"];
  const sumSqDiff2Val = g2.isConst ? 0 : row0?.["sum_sq_diff2"];
  if (sumSqDiff1Val === null || sumSqDiff2Val === null) {
    throwTwoSampleOverflow();
  }
  const var1 = g1.isConst ? 0 : Number(sumSqDiff1Val ?? 0) / (n1 - 1);
  const var2 = g2.isConst ? 0 : Number(sumSqDiff2Val ?? 0) / (n2 - 1);
  if (!Number.isFinite(var1) || !Number.isFinite(var2)) {
    throwTwoSampleOverflow();
  }
  const se1 = Math.sqrt(var1 / n1);
  const se2 = Math.sqrt(var2 / n2);
  const maxSe = Math.max(se1, se2);
  if (maxSe === 0 || !Number.isFinite(maxSe)) throwTwoSampleZeroVar(var1, var2);
  const r1 = se1 / maxSe;
  const r2 = se2 / maxSe;
  const tStatistic = (mean1 - mean2) / maxSe / Math.sqrt(r1 * r1 + r2 * r2);
  const dfNum = Math.pow(r1 * r1 + r2 * r2, 2);
  const dfDen = Math.pow(r1, 4) / (n1 - 1) + Math.pow(r2, 4) / (n2 - 1);
  return {
    mean1,
    mean2,
    var1,
    var2,
    stdDev1: undefined,
    stdDev2: undefined,
    tStatistic,
    df: Number.isFinite(dfNum / dfDen) ? dfNum / dfDen : n1 + n2 - 2,
  };
}

async function queryTwoSampleStatsRow(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown> | undefined> {
  const statsResult = await adapter.executeReadQuery(
    `WITH data AS (
       SELECT
         CASE WHEN typeof(${safeColumn}) IN ('integer', 'real') AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN CAST(${safeColumn} AS REAL) END as val1,
         CASE WHEN typeof(${safeColumn}) = 'integer' THEN ${safeColumn} END as int_val1,
         CASE WHEN typeof(${safeColumn}) = 'real' AND ${safeColumn} > -9e999 AND ${safeColumn} < 9e999 THEN 1 END as is_real1,
         CASE WHEN typeof(${safeColumn2}) IN ('integer', 'real') AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN CAST(${safeColumn2} AS REAL) END as val2,
         CASE WHEN typeof(${safeColumn2}) = 'integer' THEN ${safeColumn2} END as int_val2,
         CASE WHEN typeof(${safeColumn2}) = 'real' AND ${safeColumn2} > -9e999 AND ${safeColumn2} < 9e999 THEN 1 END as is_real2
       FROM ${safeTable} WHERE 1=1${conditions}
     ),
     stats AS (
       SELECT
         COUNT(val1) as n1, AVG(val1) as mean1, MIN(val1) as min1, MAX(val1) as max1, MAX(ABS(val1)) as max_abs1,
         CAST(MIN(int_val1) AS TEXT) as int_min1, CAST(MAX(int_val1) AS TEXT) as int_max1,
         COUNT(is_real1) as real_count1,
         COUNT(val2) as n2, AVG(val2) as mean2, MIN(val2) as min2, MAX(val2) as max2, MAX(ABS(val2)) as max_abs2,
         CAST(MIN(int_val2) AS TEXT) as int_min2, CAST(MAX(int_val2) AS TEXT) as int_max2,
         COUNT(is_real2) as real_count2
       FROM data
     )
     SELECT
       stats.n1, stats.mean1, stats.min1, stats.max1, stats.max_abs1, stats.int_min1, stats.int_max1, stats.real_count1,
       SUM((data.val1 - stats.mean1) * (data.val1 - stats.mean1)) as sum_sq_diff1,
       stats.n2, stats.mean2, stats.min2, stats.max2, stats.max_abs2, stats.int_min2, stats.int_max2, stats.real_count2,
       SUM((data.val2 - stats.mean2) * (data.val2 - stats.mean2)) as sum_sq_diff2
     FROM data CROSS JOIN stats`,
    [...whereParams],
  );
  return statsResult.rows?.[0];
}

function buildTwoSampleGroupResult(
  mean: number,
  variance: number,
  stdDev: number | undefined,
  n: number,
): Record<string, unknown> {
  return {
    mean: cleanZero(mean),
    variance: Number.isFinite(variance) ? cleanZero(variance) : null,
    ...(stdDev !== undefined &&
    (!Number.isFinite(variance) || (variance === 0 && stdDev > 0))
      ? { stdDev: cleanZero(stdDev) }
      : {}),
    n,
  };
}

function formatTwoSampleTTestResponse(
  computed: TwoSampleComputedStats,
  n1: number,
  n2: number,
): Record<string, unknown> {
  if (!Number.isFinite(computed.tStatistic)) {
    throwTwoSampleZeroVar(computed.var1, computed.var2);
  }
  const pValue = cleanZero(tDistPValue(computed.tStatistic, computed.df));

  return {
    success: true,
    testType: "ttest_two",
    statistic: cleanZero(computed.tStatistic),
    pValue,
    degreesOfFreedom: computed.df,
    significant: pValue < 0.05,
    details: {
      group1: buildTwoSampleGroupResult(
        computed.mean1,
        computed.var1,
        computed.stdDev1,
        n1,
      ),
      group2: buildTwoSampleGroupResult(
        computed.mean2,
        computed.var2,
        computed.stdDev2,
        n2,
      ),
    },
  };
}

export async function runTwoSampleTTest(
  adapter: SqliteAdapter,
  safeTable: string,
  safeColumn: string,
  safeColumn2: string,
  rawColumn2: string | undefined,
  conditions: string,
  whereParams: unknown[],
): Promise<Record<string, unknown>> {
  if (!rawColumn2) {
    throw new DbMcpError(
      "column2 is required for two-sample t-test",
      "STATS_MISSING_COLUMN",
      ErrorCategory.VALIDATION,
    );
  }

  const row0 = await queryTwoSampleStatsRow(
    adapter,
    safeTable,
    safeColumn,
    safeColumn2,
    conditions,
    whereParams,
  );
  const n1 = Number(row0?.["n1"] ?? 0);
  const n2 = Number(row0?.["n2"] ?? 0);
  if (n1 < 2 || n2 < 2) {
    throw new DbMcpError(
      "Insufficient sample size for t-test",
      "STATS_INSUFFICIENT_SAMPLE",
      ErrorCategory.VALIDATION,
    );
  }

  const g1 = extractTwoSampleGroupMeta(row0, "1");
  const g2 = extractTwoSampleGroupMeta(row0, "2");
  if (g1.isConst && g2.isConst) throwTwoSampleZeroVar(0, 0);

  const needsScaleOrShift =
    (g1.useIntShift && g1.intMin !== null) ||
    (g2.useIntShift && g2.intMin !== null) ||
    g1.scale !== 1 ||
    g2.scale !== 1;
  const computed = needsScaleOrShift
    ? await computeScaledOrShiftedTwoSample(
        adapter,
        safeTable,
        safeColumn,
        safeColumn2,
        row0,
        g1,
        g2,
        n1,
        n2,
        conditions,
        whereParams,
      )
    : computeUnscaledTwoSampleStats(row0, g1, g2, n1, n2);

  return formatTwoSampleTTestResponse(computed, n1, n2);
}
