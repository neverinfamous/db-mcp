/**
 * Pass-1 Query & Centered Coordinate Helpers for sqlite_stats_regression
 */

import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import { DbMcpError, ErrorCategory } from "../../../../../utils/errors/index.js";
import type { RegressionInput } from "../../../schemas/stats.js";
import { assertGroupByDynamicNumericColumn } from "../basic-count-target.js";
import {
  buildShiftedIntExpr,
  computePowerOf2Scale,
  computeSpreadPowerOf2Scale,
} from "./regression-math.js";

const REG_MATH_INVALID_MSG =
  "Regression calculation produced invalid numeric values (NaN or Infinity). The data may contain extreme values or lack variance.";

const parseRegIntText = (v: unknown): string | null =>
  typeof v === "string" && /^-?\d+$/.test(v) ? v : null;

function addShiftedBase(
  intMin: string | null,
  useShift: boolean,
  exprVal: number,
): number {
  if (!useShift || intMin === null || !Number.isFinite(exprVal)) {
    return exprVal;
  }
  const intPart = Math.trunc(exprVal);
  if (!Number.isSafeInteger(intPart)) return Number(intMin) + exprVal;
  return Number(BigInt(intMin) + BigInt(intPart)) + (exprVal - intPart);
}

export interface RegressionPass1Meta {
  n: number;
  minX: number;
  maxX: number;
  maxAbsX: number;
  minY: number;
  maxY: number;
  maxAbsY: number;
  intMinX: string | null;
  intMinY: string | null;
  useIntShiftX: boolean;
  useIntShiftY: boolean;
  rawXExpr: string;
  rawYExpr: string;
  rawMeanX: unknown;
  rawMeanY: unknown;
}

function parseFiniteRegressionBounds(pass1Row: Record<string, unknown>): {
  minX: number;
  maxX: number;
  maxAbsX: number;
  minY: number;
  maxY: number;
  maxAbsY: number;
} {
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
      REG_MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }
  return { minX, maxX, maxAbsX, minY, maxY, maxAbsY };
}

function analyzeRegressionPass1Row(
  pass1Row: Record<string, unknown>,
  n: number,
  safeXColumn: string,
  safeYColumn: string,
): RegressionPass1Meta {
  const { minX, maxX, maxAbsX, minY, maxY, maxAbsY } =
    parseFiniteRegressionBounds(pass1Row);

  const intMinX = parseRegIntText(pass1Row["int_min_x"]);
  const intMaxX = parseRegIntText(pass1Row["int_max_x"]);
  const intMinY = parseRegIntText(pass1Row["int_min_y"]);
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

  return {
    n,
    minX,
    maxX,
    maxAbsX,
    minY,
    maxY,
    maxAbsY,
    intMinX,
    intMinY,
    useIntShiftX,
    useIntShiftY,
    rawXExpr:
      useIntShiftX && intMinX !== null
        ? buildShiftedIntExpr(safeXColumn, intMinX)
        : `CAST(${safeXColumn} AS REAL)`,
    rawYExpr:
      useIntShiftY && intMinY !== null
        ? buildShiftedIntExpr(safeYColumn, intMinY)
        : `CAST(${safeYColumn} AS REAL)`,
    rawMeanX: pass1Row["mean_x"],
    rawMeanY: pass1Row["mean_y"],
  };
}

export async function queryRegressionPass1Meta(
  adapter: SqliteAdapter,
  effectiveTable: string,
  tableCheck: { schema: string; table: string },
  safeTable: string,
  safeXColumn: string,
  safeYColumn: string,
  xColumnName: string,
  yColumnName: string,
  input: RegressionInput,
  whereSql: string,
  baseWhere: string,
  whereParams: unknown[],
  degree: number,
): Promise<RegressionPass1Meta> {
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
  return analyzeRegressionPass1Row(pass1Row, n, safeXColumn, safeYColumn);
}

async function resolveRegressionRawMeans(
  adapter: SqliteAdapter,
  safeTable: string,
  baseWhere: string,
  whereParams: unknown[],
  rawXExpr: string,
  rawYExpr: string,
  rawScaleX: number,
  rawScaleY: number,
  rawMeanX: unknown,
  rawMeanY: unknown,
  sMinY: number,
  sMaxY: number,
): Promise<{ sx0: number; sy0: number }> {
  if (
    rawMeanX !== null &&
    rawMeanX !== undefined &&
    Number.isFinite(Number(rawMeanX)) &&
    rawMeanY !== null &&
    rawMeanY !== undefined &&
    Number.isFinite(Number(rawMeanY))
  ) {
    return {
      sx0: Number(rawMeanX),
      sy0: sMinY === sMaxY ? sMinY : Number(rawMeanY),
    };
  }
  const fbRes = await adapter.executeReadQuery(
    `SELECT AVG(${rawXExpr} / ?) as smx, AVG(${rawYExpr} / ?) as smy FROM ${safeTable} ${baseWhere}`,
    [rawScaleX, rawScaleY, ...whereParams],
  );
  const fbRow = fbRes.rows?.[0];
  const sx0 = Number(fbRow?.["smx"] ?? 0) * rawScaleX;
  const sy0 = sMinY === sMaxY ? sMinY : Number(fbRow?.["smy"] ?? 0) * rawScaleY;
  if (!Number.isFinite(sx0) || !Number.isFinite(sy0)) {
    throw new DbMcpError(
      REG_MATH_INVALID_MSG,
      "MATH_INVALID_RESULT",
      ErrorCategory.VALIDATION,
    );
  }
  return { sx0, sy0 };
}

async function queryShiftedRegressionBounds(
  adapter: SqliteAdapter,
  safeTable: string,
  baseWhere: string,
  whereParams: unknown[],
  meta: RegressionPass1Meta,
): Promise<{
  sMinX: number;
  sMaxX: number;
  sMaxAbsX: number;
  rawMeanX: unknown;
  sMinY: number;
  sMaxY: number;
  sMaxAbsY: number;
  rawMeanY: unknown;
}> {
  const initial = {
    sMinX: meta.minX,
    sMaxX: meta.maxX,
    sMaxAbsX: meta.maxAbsX,
    rawMeanX: meta.rawMeanX,
    sMinY: meta.minY,
    sMaxY: meta.maxY,
    sMaxAbsY: meta.maxAbsY,
    rawMeanY: meta.rawMeanY,
  };
  if (!meta.useIntShiftX && !meta.useIntShiftY) {
    return initial;
  }
  const shiftPass1 = await adapter.executeReadQuery(
    `SELECT AVG(${meta.rawXExpr}) as mean_x, MIN(${meta.rawXExpr}) as min_x, MAX(${meta.rawXExpr}) as max_x, MAX(ABS(${meta.rawXExpr})) as max_abs_x,
            AVG(${meta.rawYExpr}) as mean_y, MIN(${meta.rawYExpr}) as min_y, MAX(${meta.rawYExpr}) as max_y, MAX(ABS(${meta.rawYExpr})) as max_abs_y
     FROM ${safeTable} ${baseWhere}`,
    whereParams,
  );
  const spRow = shiftPass1.rows?.[0];
  if (!spRow) return initial;
  return {
    sMinX: Number(spRow["min_x"] ?? 0),
    sMaxX: Number(spRow["max_x"] ?? 0),
    sMaxAbsX: Number(spRow["max_abs_x"] ?? 0),
    rawMeanX: spRow["mean_x"],
    sMinY: Number(spRow["min_y"] ?? 0),
    sMaxY: Number(spRow["max_y"] ?? 0),
    sMaxAbsY: Number(spRow["max_abs_y"] ?? 0),
    rawMeanY: spRow["mean_y"],
  };
}

function buildCenteredCoordResult(
  meta: RegressionPass1Meta,
  sMinX: number,
  sMaxX: number,
  sMaxAbsX: number,
  sMinY: number,
  sMaxY: number,
  sMaxAbsY: number,
  rawScaleX: number,
  rawScaleY: number,
  sx0: number,
  sy0: number,
): {
  x0: number;
  y0: number;
  scaleX: number;
  scaleY: number;
  uExpr: string;
  vExpr: string;
} {
  const deltaXScaled = Math.max(
    Math.abs(sMaxX / rawScaleX - sx0 / rawScaleX),
    Math.abs(sMinX / rawScaleX - sx0 / rawScaleX),
  );
  if (deltaXScaled === 0 || !Number.isFinite(deltaXScaled)) {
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

  const scaleX = computeSpreadPowerOf2Scale(deltaXScaled, rawScaleX);
  const scaleY =
    deltaYScaled === 0 || !Number.isFinite(deltaYScaled)
      ? 1
      : computeSpreadPowerOf2Scale(deltaYScaled, rawScaleY);

  return {
    x0: addShiftedBase(meta.intMinX, meta.useIntShiftX, sx0),
    y0: addShiftedBase(meta.intMinY, meta.useIntShiftY, sy0),
    scaleX,
    scaleY,
    uExpr:
      sMaxAbsX > 1e150
        ? `((${meta.rawXExpr} / ${scaleX}) - ${sx0 / scaleX})`
        : `((${meta.rawXExpr} - ${sx0}) / ${scaleX})`,
    vExpr:
      sMinY === sMaxY
        ? "0.0"
        : sMaxAbsY > 1e150
          ? `((${meta.rawYExpr} / ${scaleY}) - ${sy0 / scaleY})`
          : `((${meta.rawYExpr} - ${sy0}) / ${scaleY})`,
  };
}

export async function computeRegressionCenteredCoords(
  adapter: SqliteAdapter,
  safeTable: string,
  baseWhere: string,
  whereParams: unknown[],
  meta: RegressionPass1Meta,
): Promise<{
  x0: number;
  y0: number;
  scaleX: number;
  scaleY: number;
  uExpr: string;
  vExpr: string;
}> {
  const {
    sMinX,
    sMaxX,
    sMaxAbsX,
    rawMeanX,
    sMinY,
    sMaxY,
    sMaxAbsY,
    rawMeanY,
  } = await queryShiftedRegressionBounds(
    adapter,
    safeTable,
    baseWhere,
    whereParams,
    meta,
  );

  if (sMinX === sMaxX) {
    throw new DbMcpError(
      "Matrix is singular, cannot compute inverse",
      "MATH_SINGULAR",
      ErrorCategory.VALIDATION,
    );
  }

  const rawScaleX = computePowerOf2Scale(sMaxAbsX);
  const rawScaleY = computePowerOf2Scale(sMaxAbsY);
  const { sx0, sy0 } = await resolveRegressionRawMeans(
    adapter,
    safeTable,
    baseWhere,
    whereParams,
    meta.rawXExpr,
    meta.rawYExpr,
    rawScaleX,
    rawScaleY,
    rawMeanX,
    rawMeanY,
    sMinY,
    sMaxY,
  );

  return buildCenteredCoordResult(
    meta,
    sMinX,
    sMaxX,
    sMaxAbsX,
    sMinY,
    sMaxY,
    sMaxAbsY,
    rawScaleX,
    rawScaleY,
    sx0,
    sy0,
  );
}
