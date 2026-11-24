/**
 * SQLite Anomaly Detection Column Analyzer Helpers
 *
 * Batched SQL stat computation, 64-bit integer baseline shifting,
 * variance/z-score filtering, and deviation fetching.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { WhereCondition } from "../../schemas/where.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  computePowerOf2Scale,
  resolveRowidExpr,
  round4,
} from "./anomaly-helpers.js";

export interface ColumnAnomaly {
  column: string;
  mean: number;
  stddev: number;
  anomalyCount: number;
  totalRows: number;
  topDeviations: {
    rowid: number | string | null;
    value: number;
    zScore: number;
  }[];
}

export interface ColumnScaleState {
  colScales: number[];
  colScaledMeans: number[];
  colMeans: number[];
  colBaseExprs: string[];
  colIntBases: number[];
  colConstant: boolean[];
  overflowMeanSelects: string[];
}

export interface AnomalousColumn {
  i: number;
  col: string;
  count: number;
  mean: number;
  stddev: number;
  anomalyCount: number;
  qc: string;
  boundFilter: string;
  zScoreExpr: string;
}

export const toNum = (val: unknown): number =>
  val === null || val === undefined ? 0 : Number(val);

export const validNumericExpr = (qc: string): string =>
  `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real') AND ${qc} > -1e999 AND ${qc} < 1e999`;

export function buildAnomalyExtraWhere(
  conditions?: WhereCondition[],
  whereClause?: string,
): { extraWhere: string; whereParams: unknown[] } {
  if (conditions && conditions.length > 0) {
    const { sql, params } = buildWhereClause(conditions, whereClause);
    if (sql !== "") {
      return { extraWhere: ` AND (${sql})`, whereParams: params };
    }
    return { extraWhere: "", whereParams: [] };
  }
  if (whereClause) {
    const { sql } = buildWhereClause(undefined, whereClause);
    if (sql !== "") {
      return { extraWhere: ` AND (${sql})`, whereParams: [] };
    }
  }
  return { extraWhere: "", whereParams: [] };
}

export function getScaledColValExpr(
  state: ColumnScaleState,
  i: number,
  qc: string,
): string {
  const base = state.colBaseExprs[i] ?? `CAST(${qc} AS REAL)`;
  const scale = state.colScales[i] ?? 1;
  return scale !== 1 ? `(${base} / ${String(scale)})` : base;
}

function populateSingleColumnScale(
  state: ColumnScaleState,
  statsRow: Record<string, unknown>,
  i: number,
  col: string,
): void {
  const qc = quoteSingleIdentifier(col);
  const minVal = toNum(statsRow[`min_${i}`]);
  const maxVal = toNum(statsRow[`max_${i}`]);
  const maxabs = toNum(statsRow[`maxabs_${i}`]);
  const rawIntMin = statsRow[`intmin_${i}`];
  const rawIntMax = statsRow[`intmax_${i}`];
  const intMin =
    typeof rawIntMin === "string" && /^-?\d+$/.test(rawIntMin)
      ? rawIntMin
      : null;
  const intMax =
    typeof rawIntMax === "string" && /^-?\d+$/.test(rawIntMax)
      ? rawIntMax
      : null;
  const isConst = minVal === maxVal && (intMin === null || intMin === intMax);
  state.colConstant[i] = isConst;
  const useIntShift =
    !isConst &&
    intMin !== null &&
    maxabs >= 4503599627370496 &&
    maxabs <= 9223372036854775808 &&
    (minVal >= 0 || maxVal < 0);
  const baseExpr = useIntShift
    ? `(CASE WHEN typeof(${qc}) = 'integer' THEN CAST(${qc} - CAST('${intMin}' AS INTEGER) AS REAL) ELSE CAST(${qc} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`
    : `CAST(${qc} AS REAL)`;
  state.colBaseExprs[i] = baseExpr;
  state.colIntBases[i] = useIntShift ? Number(intMin) : 0;

  const scale = useIntShift ? 1 : computePowerOf2Scale(maxabs);
  state.colScales[i] = scale;
  const rawMean = toNum(statsRow[`mean_${i}`]);
  if (
    useIntShift ||
    (scale !== 1 && (!Number.isFinite(rawMean) || scale < 1))
  ) {
    const valid = validNumericExpr(qc);
    const expr = scale !== 1 ? `(${baseExpr} / ${String(scale)})` : baseExpr;
    state.overflowMeanSelects.push(
      `AVG(CASE WHEN ${valid} THEN ${expr} ELSE NULL END) as smean_${i}`,
    );
    state.colScaledMeans[i] = NaN;
    state.colMeans[i] = NaN;
    return;
  }
  state.colScaledMeans[i] = scale !== 1 ? rawMean / scale : rawMean;
  state.colMeans[i] = rawMean;
}

export async function computeColumnScaleAndMeans(
  adapter: SqliteAdapter,
  qt: string,
  columns: string[],
  statsRow: Record<string, unknown>,
  extraWhere: string,
  whereParams: unknown[],
): Promise<ColumnScaleState> {
  const state: ColumnScaleState = {
    colScales: [],
    colScaledMeans: [],
    colMeans: [],
    colBaseExprs: [],
    colIntBases: [],
    colConstant: [],
    overflowMeanSelects: [],
  };

  for (const [i, col] of columns.entries()) {
    populateSingleColumnScale(state, statsRow, i, col);
  }

  if (state.overflowMeanSelects.length > 0) {
    const smeanRes = await adapter.executeReadQuery(
      `SELECT ${state.overflowMeanSelects.join(", ")} FROM ${qt} WHERE 1=1${extraWhere}`,
      whereParams,
    );
    const smeanRow = smeanRes.rows?.[0] ?? {};
    for (let i = 0; i < columns.length; i++) {
      if (Number.isNaN(state.colScaledMeans[i])) {
        const sm = toNum(smeanRow[`smean_${i}`]);
        const scale = state.colScales[i] ?? 1;
        state.colScaledMeans[i] = sm;
        state.colMeans[i] = (state.colIntBases[i] ?? 0) + sm * scale;
      }
    }
  }
  return state;
}

function buildSingleAnomalousColumn(
  col: string,
  i: number,
  statsRow: Record<string, unknown>,
  varRow: Record<string, unknown>,
  acRow: Record<string, unknown>,
  state: ColumnScaleState,
  threshold: number,
): AnomalousColumn | null {
  const count = toNum(statsRow[`cnt_${i}`]);
  if (count < 2 || state.colConstant[i]) return null;
  const scale = state.colScales[i] ?? 1;
  const smean = state.colScaledMeans[i] ?? 0;
  const mean = state.colMeans[i] ?? 0;
  const svariance = toNum(varRow[`var_${i}`]);
  if (!Number.isFinite(smean) || !Number.isFinite(svariance) || svariance < 0)
    return null;
  const sstddev = Math.sqrt(svariance);
  if (sstddev === 0 || !Number.isFinite(sstddev)) return null;
  const rawStddev = sstddev * scale;
  const stddev = Number.isFinite(rawStddev) ? rawStddev : Number.MAX_VALUE;
  const anomalyCount = toNum(acRow[`ac_${i}`]);
  if (anomalyCount === 0 || !Number.isFinite(anomalyCount)) return null;

  const qc = quoteSingleIdentifier(col);
  const slo = smean - threshold * sstddev;
  const shi = smean + threshold * sstddev;
  if (!Number.isFinite(slo) || !Number.isFinite(shi)) return null;
  const valExpr = getScaledColValExpr(state, i, qc);
  return {
    i,
    col,
    count,
    mean: Number.isFinite(mean) ? mean : 0,
    stddev,
    anomalyCount,
    qc,
    boundFilter: `(${valExpr} < ${String(slo)} OR ${valExpr} > ${String(shi)})`,
    zScoreExpr: `ABS((${valExpr} - ${String(smean)}) / ${String(sstddev)})`,
  };
}

export async function selectAnomalousColumns(
  adapter: SqliteAdapter,
  qt: string,
  columns: string[],
  statsRow: Record<string, unknown>,
  varRow: Record<string, unknown>,
  state: ColumnScaleState,
  threshold: number,
  extraWhere: string,
  whereParams: unknown[],
): Promise<AnomalousColumn[]> {
  const acSelects = columns
    .map((col, i) => {
      const count = toNum(statsRow[`cnt_${i}`]);
      if (count < 2 || state.colConstant[i]) return `0 as ac_${i}`;
      const smean = state.colScaledMeans[i] ?? 0;
      const svariance = toNum(varRow[`var_${i}`]);
      if (!Number.isFinite(smean) || !Number.isFinite(svariance) || svariance < 0)
        return `0 as ac_${i}`;
      const sstddev = Math.sqrt(svariance);
      if (sstddev === 0 || !Number.isFinite(sstddev)) return `0 as ac_${i}`;

      const qc = quoteSingleIdentifier(col);
      const valid = validNumericExpr(qc);
      const slo = smean - threshold * sstddev;
      const shi = smean + threshold * sstddev;
      if (!Number.isFinite(slo) || !Number.isFinite(shi)) return `0 as ac_${i}`;
      const valExpr = getScaledColValExpr(state, i, qc);
      const boundFilter = `(${valExpr} < ${String(slo)} OR ${valExpr} > ${String(shi)})`;
      return `SUM(CASE WHEN ${valid} AND ${boundFilter} THEN 1 ELSE 0 END) as ac_${i}`;
    })
    .join(", ");

  const acResult = await adapter.executeReadQuery(
    `SELECT ${acSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const acRow = acResult.rows?.[0] ?? {};
  const colsToFetch: AnomalousColumn[] = [];

  for (const [i, col] of columns.entries()) {
    const item = buildSingleAnomalousColumn(
      col,
      i,
      statsRow,
      varRow,
      acRow,
      state,
      threshold,
    );
    if (item !== null) colsToFetch.push(item);
  }
  return colsToFetch;
}

function formatTopDeviation(r: Record<string, unknown>): {
  rowid: number | string | null;
  value: number;
  zScore: number;
} {
  const rawRowid = r["rowid"];
  const rowid: number | string | null =
    typeof rawRowid === "number" || typeof rawRowid === "string"
      ? rawRowid
      : typeof rawRowid === "bigint"
        ? rawRowid.toString()
        : rawRowid instanceof Uint8Array ||
            (typeof Buffer !== "undefined" && Buffer.isBuffer(rawRowid))
          ? Buffer.from(rawRowid).toString("hex")
          : rawRowid !== null &&
              rawRowid !== undefined &&
              typeof rawRowid === "object"
            ? JSON.stringify(rawRowid)
            : null;
  return {
    rowid,
    value: toNum(r["value"]),
    zScore: Math.round(toNum(r["z_score"]) * 100) / 100,
  };
}

async function fetchGroupedDeviationsBatch(
  adapter: SqliteAdapter,
  qt: string,
  rowidExpr: string,
  colsToFetch: AnomalousColumn[],
  limit: number,
  extraWhere: string,
  whereParams: unknown[],
): Promise<Map<string, Record<string, unknown>[]> | undefined> {
  const queryParts = colsToFetch.map((c) => {
    const whereBase = validNumericExpr(c.qc);
    return `SELECT * FROM (SELECT '${c.col.replace(/'/g, "''")}' as _col_name, ${rowidExpr} as rowid, ${c.qc} as value, ${c.zScoreExpr} as z_score FROM ${qt} WHERE ${whereBase} AND ${c.boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)})`;
  });

  try {
    const batchedWhereParams: unknown[] = [];
    queryParts.forEach(() => batchedWhereParams.push(...whereParams));
    const batchedResult = await adapter.executeReadQuery(
      queryParts.join(" UNION ALL "),
      batchedWhereParams,
    );
    const batchedRows = batchedResult.rows ?? [];
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const r of batchedRows) {
      const colName = rowString(r, "_col_name");
      if (!colName) continue;
      const list = grouped.get(colName) ?? [];
      list.push(r);
      grouped.set(colName, list);
    }
    for (const list of grouped.values()) {
      list.sort((a, b) => toNum(b["z_score"]) - toNum(a["z_score"]));
    }
    return grouped;
  } catch {
    return undefined;
  }
}

export async function fetchAllColumnDeviations(
  adapter: SqliteAdapter,
  qt: string,
  tableInfo: TableInfo,
  colsToFetch: AnomalousColumn[],
  limit: number,
  extraWhere: string,
  whereParams: unknown[],
): Promise<{
  anomalies: ColumnAnomaly[];
  totalAnomalies: number;
  maxAnomalyPct: number;
}> {
  const rawRowidExpr = await resolveRowidExpr(adapter, qt, tableInfo);
  const rowidExpr =
    rawRowidExpr === "NULL"
      ? "NULL"
      : `CASE WHEN typeof(${rawRowidExpr}) = 'integer' AND (${rawRowidExpr} > 9007199254740991 OR ${rawRowidExpr} < -9007199254740991) THEN CAST(${rawRowidExpr} AS TEXT) ELSE ${rawRowidExpr} END`;

  const batchedRowsGrouped = await fetchGroupedDeviationsBatch(
    adapter,
    qt,
    rowidExpr,
    colsToFetch,
    limit,
    extraWhere,
    whereParams,
  );

  const anomalies: ColumnAnomaly[] = [];
  let totalAnomalies = 0;
  let maxAnomalyPct = 0;

  await colsToFetch.reduce<Promise<void>>(async (prev, c) => {
    await prev;
    let deviations: Record<string, unknown>[];
    if (batchedRowsGrouped) {
      deviations = batchedRowsGrouped.get(c.col) ?? [];
    } else {
      const devResult = await adapter.executeReadQuery(
        `SELECT ${rowidExpr} as rowid, ${c.qc} as value, ${c.zScoreExpr} as z_score FROM ${qt} WHERE ${validNumericExpr(c.qc)} AND ${c.boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)}`,
        whereParams,
      );
      deviations = devResult.rows ?? [];
    }

    totalAnomalies += c.anomalyCount;
    const pct = (c.anomalyCount / c.count) * 100;
    if (pct > maxAnomalyPct) maxAnomalyPct = pct;

    anomalies.push({
      column: c.col,
      mean: round4(c.mean),
      stddev: round4(c.stddev),
      anomalyCount: c.anomalyCount,
      totalRows: c.count,
      topDeviations: deviations.slice(0, limit).map(formatTopDeviation),
    });
  }, Promise.resolve());

  return { anomalies, totalAnomalies, maxAnomalyPct };
}
