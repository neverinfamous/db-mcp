/**
 * SQLite Anomaly Detection Column Analyzer
 *
 * Statistical z-score calculation, scale-safe variance computation,
 * and risk scoring helpers.
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { TableInfo } from "../../../../types/index.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import type { WhereCondition } from "../../schemas/where.js";
import {
  buildAnomalyExtraWhere,
  computeColumnScaleAndMeans,
  fetchAllColumnDeviations,
  getScaledColValExpr,
  selectAnomalousColumns,
  toNum,
  validNumericExpr,
  type ColumnAnomaly,
} from "./anomaly-analyzer-helpers.js";

// =============================================================================
// Shared Helpers (exported for schema-risks.ts and anomaly-detection.ts)
// =============================================================================

export type RiskLevel = "low" | "moderate" | "high" | "critical";

export { toNum };

export function riskFromScore(score: number): RiskLevel {
  if (score >= 80) return "critical";
  if (score >= 60) return "high";
  if (score >= 40) return "moderate";
  return "low";
}

function buildAnomalyResultResponse(
  anomalies: ColumnAnomaly[],
  totalAnomalies: number,
  maxAnomalyPct: number,
  columnCount: number,
  threshold: number,
): Record<string, unknown> {
  let riskScore = 0;
  if (maxAnomalyPct >= 20) riskScore += 50;
  else if (maxAnomalyPct >= 10) riskScore += 30;
  else if (maxAnomalyPct >= 5) riskScore += 15;
  if (totalAnomalies >= 100) riskScore += 40;
  else if (totalAnomalies >= 50) riskScore += 25;
  else if (totalAnomalies >= 10) riskScore += 10;

  const riskLevel = riskFromScore(riskScore);
  const summary =
    totalAnomalies === 0
      ? `No data anomalies detected across ${String(columnCount)} column(s) (threshold: ${String(threshold)}σ)`
      : `${String(totalAnomalies)} anomalies across ${String(anomalies.length)} of ${String(columnCount)} column(s) (threshold: ${String(threshold)}σ, max rate: ${String(Math.round(maxAnomalyPct * 10) / 10)}%)`;

  return {
    success: true,
    anomalies,
    riskLevel,
    totalColumnsAnalyzed: columnCount,
    totalAnomalies,
    summary,
  };
}

/** Core anomaly analysis pipeline */
export async function analyzeColumns(
  adapter: SqliteAdapter,
  qt: string,
  tableInfo: TableInfo,
  columns: string[],
  threshold: number,
  limit: number,
  conditions?: WhereCondition[],
  whereClause?: string,
): Promise<Record<string, unknown>> {
  const { extraWhere, whereParams } = buildAnomalyExtraWhere(
    conditions,
    whereClause,
  );

  const countSelects = columns
    .map((col, i) => {
      const qc = quoteSingleIdentifier(col);
      const valid = validNumericExpr(qc);
      return `SUM(CASE WHEN ${valid} THEN 1 ELSE 0 END) as cnt_${i}, AVG(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as mean_${i}, MIN(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as min_${i}, MAX(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as max_${i}, MAX(CASE WHEN ${valid} THEN ABS(CAST(${qc} AS REAL)) ELSE NULL END) as maxabs_${i}, CAST(MIN(CASE WHEN ${valid} AND typeof(${qc}) = 'integer' THEN ${qc} END) AS TEXT) as intmin_${i}, CAST(MAX(CASE WHEN ${valid} AND typeof(${qc}) = 'integer' THEN ${qc} END) AS TEXT) as intmax_${i}`;
    })
    .join(", ");

  const statsResult = await adapter.executeReadQuery(
    `SELECT ${countSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const statsRow = statsResult.rows?.[0] ?? {};
  const state = await computeColumnScaleAndMeans(
    adapter,
    qt,
    columns,
    statsRow,
    extraWhere,
    whereParams,
  );

  const varSelects = columns
    .map((col, i) => {
      if (state.colConstant[i]) return `0 as var_${i}`;
      const qc = quoteSingleIdentifier(col);
      const valid = validNumericExpr(qc);
      const smean = state.colScaledMeans[i] ?? 0;
      if (!Number.isFinite(smean)) return `0 as var_${i}`;
      const valExpr = getScaledColValExpr(state, i, qc);
      return `AVG(CASE WHEN ${valid} THEN (${valExpr} - ${String(smean)}) * (${valExpr} - ${String(smean)}) ELSE NULL END) as var_${i}`;
    })
    .join(", ");

  const varResult = await adapter.executeReadQuery(
    `SELECT ${varSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const colsToFetch = await selectAnomalousColumns(
    adapter,
    qt,
    columns,
    statsRow,
    varResult.rows?.[0] ?? {},
    state,
    threshold,
    extraWhere,
    whereParams,
  );

  if (colsToFetch.length === 0) {
    return buildAnomalyResultResponse([], 0, 0, columns.length, threshold);
  }
  const fetched = await fetchAllColumnDeviations(
    adapter,
    qt,
    tableInfo,
    colsToFetch,
    limit,
    extraWhere,
    whereParams,
  );
  return buildAnomalyResultResponse(
    fetched.anomalies,
    fetched.totalAnomalies,
    fetched.maxAnomalyPct,
    columns.length,
    threshold,
  );
}
