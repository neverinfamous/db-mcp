/**
 * Variance Calculation & Formatting Helpers for sqlite_stats_correlation
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";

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

const parseIntegerText = (val: unknown): string | null =>
  typeof val === "string" && /^-?\d+$/.test(val) ? val : null;

function isConstantColumn(
  realCount: number,
  intMin: string | null,
  intMax: string | null,
  min: number,
  max: number,
): boolean {
  return (
    (realCount === 0 && intMin !== null && intMin === intMax) ||
    (intMin === null && min === max) ||
    (realCount > 0 &&
      intMin !== null &&
      intMin === intMax &&
      min === max &&
      Number.isInteger(min) &&
      BigInt(min).toString() === intMin)
  );
}

function shouldUseIntShift(
  intMin: string | null,
  min: number,
  max: number,
  maxAbs: number,
): boolean {
  if (
    intMin === null ||
    maxAbs < 4503599627370496 ||
    maxAbs > 9223372036854775808
  ) {
    return false;
  }
  if (min >= 0) {
    return true;
  }
  // Guard INT64_MIN against REAL values in (-1, 0) where CAST(val AS INTEGER) === 0 overflows (0 - INT64_MIN).
  return max < 0 && (intMin !== "-9223372036854775808" || max <= -1);
}

function buildShiftedOrScaledExpr(
  col: string,
  useIntShift: boolean,
  intMin: string | null,
  scale: number,
): string {
  if (useIntShift && intMin !== null) {
    return `(CASE WHEN typeof(${col}) = 'integer' THEN CAST(${col} - CAST(${intMin} AS INTEGER) AS REAL) WHEN typeof(${col}) = 'real' AND ${col} >= -9223372036854774784.0 AND ${col} <= 9223372036854774784.0 THEN CAST(CAST(${col} AS INTEGER) - CAST(${intMin} AS INTEGER) AS REAL) + (${col} - CAST(CAST(${col} AS INTEGER) AS REAL)) ELSE CAST(${col} AS REAL) - CAST(CAST(${intMin} AS INTEGER) AS REAL) END)`;
  }
  return scale !== 1
    ? `(CAST(${col} AS REAL) / ${String(scale)})`
    : `CAST(${col} AS REAL)`;
}

export function hasConstantCorrelationColumn(
  avgRow: Record<string, unknown>,
): boolean {
  const isConstX = isConstantColumn(
    Number(avgRow["realCountX"] ?? 0),
    parseIntegerText(avgRow["intMinX"]),
    parseIntegerText(avgRow["intMaxX"]),
    Number(avgRow["minX"] ?? 0),
    Number(avgRow["maxX"] ?? 0),
  );
  const isConstY = isConstantColumn(
    Number(avgRow["realCountY"] ?? 0),
    parseIntegerText(avgRow["intMinY"]),
    parseIntegerText(avgRow["intMaxY"]),
    Number(avgRow["minY"] ?? 0),
    Number(avgRow["maxY"] ?? 0),
  );
  return isConstX || isConstY;
}

async function computeScaledCorrelationVariances(
  adapter: SqliteAdapter,
  table: string,
  baseWhere: string,
  col1: string,
  col2: string,
  scaleX: number,
  scaleY: number,
  avgX: number,
  avgY: number,
  queryParams: unknown[],
): Promise<Record<string, unknown> | undefined> {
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

  const varResult = await adapter.executeReadQuery(scaledVarSql, [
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
  return varResult.rows?.[0];
}

async function computeShiftedCorrelationVarRow(
  adapter: SqliteAdapter,
  table: string,
  baseWhere: string,
  col1: string,
  col2: string,
  useIntShiftX: boolean,
  useIntShiftY: boolean,
  intMinX: string | null,
  intMinY: string | null,
  scaleX: number,
  scaleY: number,
  queryParams: unknown[],
): Promise<Record<string, unknown> | undefined> {
  const exprX = buildShiftedOrScaledExpr(col1, useIntShiftX, intMinX, scaleX);
  const exprY = buildShiftedOrScaledExpr(col2, useIntShiftY, intMinY, scaleY);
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
  const varResult = await adapter.executeReadQuery(shiftedVarSql, queryParams);
  return varResult.rows?.[0];
}

async function computeUnscaledCorrelationVarRow(
  adapter: SqliteAdapter,
  table: string,
  baseWhere: string,
  col1: string,
  col2: string,
  avgX: number,
  avgY: number,
  queryParams: unknown[],
): Promise<Record<string, unknown> | undefined> {
  // Second pass: Calculate covariance and variance using the mean (two-pass algorithm)
  const varSql = `SELECT 
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as covXY,
            SUM((CAST(${col1} AS REAL) - (?)) * (CAST(${col1} AS REAL) - (?))) as varX,
            SUM((CAST(${col2} AS REAL) - (?)) * (CAST(${col2} AS REAL) - (?))) as varY
            FROM ${table}
            ${baseWhere}`;
  const varResult = await adapter.executeReadQuery(varSql, [
    avgX,
    avgY,
    avgX,
    avgX,
    avgY,
    avgY,
    ...queryParams,
  ]);
  return varResult.rows?.[0];
}

function extractCorrelationAxisParams(
  avgRow: Record<string, unknown>,
  suffix: "X" | "Y",
): { scale: number; avg: number; intMin: string | null; useIntShift: boolean } {
  const maxAbs = Number(avgRow[`maxAbs${suffix}`] ?? 0);
  const rawAvg = avgRow[`avg${suffix}`];
  const avg =
    rawAvg !== null && rawAvg !== undefined ? Number(rawAvg) : NaN;
  const intMin = parseIntegerText(avgRow[`intMin${suffix}`]);
  const useIntShift = shouldUseIntShift(
    intMin,
    Number(avgRow[`min${suffix}`] ?? 0),
    Number(avgRow[`max${suffix}`] ?? 0),
    maxAbs,
  );
  return { scale: computePowerOf2Scale(maxAbs), avg, intMin, useIntShift };
}

export async function computeCorrelationVarRow(
  adapter: SqliteAdapter,
  table: string,
  baseWhere: string,
  col1: string,
  col2: string,
  avgRow: Record<string, unknown>,
  queryParams: unknown[],
): Promise<Record<string, unknown> | undefined> {
  const x = extractCorrelationAxisParams(avgRow, "X");
  const y = extractCorrelationAxisParams(avgRow, "Y");

  if (x.useIntShift || y.useIntShift) {
    return computeShiftedCorrelationVarRow(
      adapter,
      table,
      baseWhere,
      col1,
      col2,
      x.useIntShift,
      y.useIntShift,
      x.intMin,
      y.intMin,
      x.scale,
      y.scale,
      queryParams,
    );
  }
  if (
    x.scale === 1 &&
    y.scale === 1 &&
    Number.isFinite(x.avg) &&
    Number.isFinite(y.avg)
  ) {
    return computeUnscaledCorrelationVarRow(
      adapter,
      table,
      baseWhere,
      col1,
      col2,
      x.avg,
      y.avg,
      queryParams,
    );
  }
  return computeScaledCorrelationVariances(
    adapter,
    table,
    baseWhere,
    col1,
    col2,
    x.scale,
    y.scale,
    x.avg,
    y.avg,
    queryParams,
  );
}

export function buildCorrelationResponse(
  bareCol1: string,
  bareCol2: string,
  n: number,
  varRow: Record<string, unknown> | undefined,
): Record<string, unknown> {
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
}
