import { validateColumnExists, validateColumnsExist, isNumericType, validateNumericColumn } from "../stats/helpers.js";
/**
 * SQLite Anomaly Detection Tools
 *
 * Lightweight anomaly detectors adapted for SQLite's embedded architecture.
 * Uses PRAGMA, dbstat, and statistical analysis to provide risk scores
 * and actionable recommendations.
 *
 * Tools:
 *   - sqlite_stats_detect_anomalies: z-score data distribution anomaly detection
 *   - sqlite_stats_detect_bloat: multi-factor fragmentation/bloat risk scoring
 *
 * Shared helpers (exported for schema-risks.ts):
 *   - toNum, riskFromScore, RiskLevel
 */

import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import {
  formatHandlerError,
} from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { quoteIdentifier, quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  PerformanceDetectAnomaliesOutputSchema,
  DetectAnomaliesSchema,
} from "../../schemas/performance.js";
import type { WhereCondition } from "../../schemas/where.js";

import { buildWhereClause } from "../../../../utils/where-clause.js";

// =============================================================================
// Shared Helpers (exported for schema-risks.ts)
// =============================================================================

export type RiskLevel = "low" | "moderate" | "high" | "critical";

export const toNum = (val: unknown): number =>
  val === null || val === undefined ? 0 : Number(val);

export function riskFromScore(score: number): RiskLevel {
  if (score >= 80) return "critical";
  if (score >= 60) return "high";
  if (score >= 40) return "moderate";
  return "low";
}

// =============================================================================
// Input Schema Helpers
// =============================================================================



// =============================================================================
// 1. sqlite_stats_detect_anomalies
// =============================================================================

export function createDetectQueryAnomaliesTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_detect_query_anomalies",
    description:
      "Detects data distribution anomalies in numeric columns using z-score " +
      "analysis. Flags rows where values deviate beyond a configurable threshold " +
      "from the column mean. Returns per-column anomaly counts, top deviations, " +
      "and an overall risk level.",
    group: "performance",
    inputSchema: DetectAnomaliesSchema,
    outputSchema: PerformanceDetectAnomaliesOutputSchema,
    requiredScopes: ["read"],
    annotations: readOnly("Detect Data Anomalies"),
    handler: async (params: unknown, _context: RequestContext) => {
      try {
        const input = DetectAnomaliesSchema.parse(params);

        const threshold = Math.max(0.5, Math.min(100, input.threshold));
        const limit = Math.floor(Math.max(1, Math.min(500, input.limit)));

        // Determine columns to analyze
        const tableInfo = await adapter.describeTable(input.table);
        let columnsToAnalyze: string[];
        if (input.column) {
          await validateColumnExists(adapter, input.table, input.column);
          await validateNumericColumn(adapter, input.table, input.column);
          columnsToAnalyze = [input.column];
        } else if (input.columns && input.columns.length > 0) {
          await validateColumnsExist(adapter, input.table, input.columns);
          for (const col of input.columns) {
            await validateNumericColumn(adapter, input.table, col);
          }
          columnsToAnalyze = [...new Set(input.columns)];
        } else {
          columnsToAnalyze = [];
          for (const c of tableInfo.columns ?? []) {
            if (isNumericType((c.type ?? "").toLowerCase())) {
              columnsToAnalyze.push(c.name);
            }
          }
        }

        if (columnsToAnalyze.length === 0) {
          return {
            success: true,
            anomalies: [],
            riskLevel: "low" as const,
            totalColumnsAnalyzed: 0,
            totalAnomalies: 0,
            summary: "No numeric columns found to analyze.",
          };
        }

        return await analyzeColumns(
          adapter,
          input.table,
          columnsToAnalyze,
          threshold,
          limit,
          input.conditions,
          input.whereClause,
        );
      } catch (error: unknown) {
        return formatHandlerError(error);
      }
    },
  };
}

/** Core anomaly analysis loop — extracted for readability */
async function analyzeColumns(
  adapter: SqliteAdapter,
  table: string,
  columns: string[],
  threshold: number,
  limit: number,
  conditions?: WhereCondition[],
  whereClause?: string,
): Promise<Record<string, unknown>> {
  interface ColumnAnomaly {
    column: string;
    mean: number;
    stddev: number;
    anomalyCount: number;
    totalRows: number;
    topDeviations: { rowid: number | string | null; value: number; zScore: number }[];
  }

  const anomalies: ColumnAnomaly[] = [];
  let totalAnomalies = 0;
  let maxAnomalyPct = 0;
  const qt = quoteIdentifier(table);

  let extraWhere = "";
  let whereParams: unknown[] = [];
  if (conditions && conditions.length > 0) {
    const { sql, params } = buildWhereClause(conditions, whereClause);
    if (sql !== "") {
      extraWhere = ` AND ${sql}`;
      whereParams = params;
    }
  } else if (whereClause) {
    const { sql } = buildWhereClause(undefined, whereClause);
    if (sql !== "") {
      extraWhere = ` AND (${sql})`;
    }
  }

  // 1. Batch Compute Mean and Count
  const countSelects = columns
    .map((col, i) => {
      const qc = quoteSingleIdentifier(col);
      const valid = `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real')`;
      return `SUM(CASE WHEN ${valid} THEN 1 ELSE 0 END) as cnt_${i}, AVG(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as mean_${i}`;
    })
    .join(", ");

  const statsResult = await adapter.executeReadQuery(
    `SELECT ${countSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const statsRow = statsResult.rows?.[0] ?? {};

  // 2. Batch Compute Variance
  const varSelects = columns
    .map((col, i) => {
      const qc = quoteSingleIdentifier(col);
      const valid = `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real')`;
      const mean = toNum(statsRow[`mean_${i}`]);
      if (!Number.isFinite(mean)) return `0 as var_${i}`;
      return `AVG(CASE WHEN ${valid} THEN (CAST(${qc} AS REAL) - ${String(mean)}) * (CAST(${qc} AS REAL) - ${String(mean)}) ELSE NULL END) as var_${i}`;
    })
    .join(", ");

  const varResult = await adapter.executeReadQuery(
    `SELECT ${varSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const varRow = varResult.rows?.[0] ?? {};

  // 3. Batch Compute Anomaly Counts
  const acSelects = columns
    .map((col, i) => {
      const count = toNum(statsRow[`cnt_${i}`]);
      if (count < 2) return `0 as ac_${i}`;
      const mean = toNum(statsRow[`mean_${i}`]);
      const variance = toNum(varRow[`var_${i}`]);
      if (!Number.isFinite(mean) || !Number.isFinite(variance) || variance < 0) return `0 as ac_${i}`;
      const stddev = Math.sqrt(variance);
      if (stddev === 0 || !Number.isFinite(stddev)) return `0 as ac_${i}`;

      const qc = quoteSingleIdentifier(col);
      const valid = `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real')`;
      const lo = mean - threshold * stddev;
      const hi = mean + threshold * stddev;
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return `0 as ac_${i}`;
      const boundFilter = `(CAST(${qc} AS REAL) < ${String(lo)} OR CAST(${qc} AS REAL) > ${String(hi)})`;
      return `SUM(CASE WHEN ${valid} AND ${boundFilter} THEN 1 ELSE 0 END) as ac_${i}`;
    })
    .join(", ");

  const acResult = await adapter.executeReadQuery(
    `SELECT ${acSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const acRow = acResult.rows?.[0] ?? {};

  // 4. Sequentially fetch deviations only for columns with anomalies
  interface AnomalousColumn {
    i: number;
    col: string;
    count: number;
    mean: number;
    stddev: number;
    anomalyCount: number;
    qc: string;
    lo: number;
    hi: number;
  }
  const colsToFetch: AnomalousColumn[] = [];

  for (const [i, col] of columns.entries()) {
    const count = toNum(statsRow[`cnt_${i}`]);
    if (count < 2) continue;

    const mean = toNum(statsRow[`mean_${i}`]);
    const variance = toNum(varRow[`var_${i}`]);
    if (!Number.isFinite(mean) || !Number.isFinite(variance) || variance < 0) continue;
    const stddev = Math.sqrt(variance);
    if (stddev === 0 || !Number.isFinite(stddev)) continue;

    const anomalyCount = toNum(acRow[`ac_${i}`]);
    if (anomalyCount === 0 || !Number.isFinite(anomalyCount)) continue;

    const qc = quoteSingleIdentifier(col);
    const lo = mean - threshold * stddev;
    const hi = mean + threshold * stddev;
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) continue;
    
    colsToFetch.push({ i, col, count, mean, stddev, anomalyCount, qc, lo, hi });
  }
  
  if (colsToFetch.length > 0) {
    let rowidExpr = "rowid";
    try {
      await adapter.executeReadQuery(`SELECT rowid FROM ${qt} LIMIT 0`);
    } catch {
      const tInfo = await adapter.describeTable(table);
      const pkCols = (tInfo.columns ?? []).filter((c) => c.primaryKey).map((c) => c.name);
      if (pkCols.length === 1 && pkCols[0] !== undefined) {
        rowidExpr = quoteSingleIdentifier(pkCols[0]);
      } else if (pkCols.length > 1) {
        rowidExpr = pkCols.map(c => c ? `CAST(${quoteSingleIdentifier(c)} AS TEXT)` : "NULL").join(" || '-' || ");
      } else {
        rowidExpr = "NULL";
      }
    }

    const queryParts = colsToFetch.map((c) => {
      const whereBase = `${c.qc} IS NOT NULL AND typeof(${c.qc}) IN ('integer', 'real')`;
      const boundFilter = `(CAST(${c.qc} AS REAL) < ${String(c.lo)} OR CAST(${c.qc} AS REAL) > ${String(c.hi)})`;
      return `SELECT * FROM (SELECT '${c.col.replace(/'/g, "''")}' as _col_name, ${rowidExpr} as rowid, ${c.qc} as value, ABS((CAST(${c.qc} AS REAL) - ${String(c.mean)}) / ${String(c.stddev)}) as z_score FROM ${qt} WHERE ${whereBase} AND ${boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)})`;
    });
    
    let batchedRows: Record<string, unknown>[] | undefined;
    
    try {
      // Repeat whereParams for each query part
      const batchedWhereParams: unknown[] = [];
      queryParts.forEach(() => batchedWhereParams.push(...whereParams));
      
      const batchedResult = await adapter.executeReadQuery(
        queryParts.join(" UNION ALL "),
        batchedWhereParams
      );
      batchedRows = batchedResult.rows ?? [];
    } catch {
      // Fallback to sequential
    }
    
    let batchedRowsGrouped: Map<string, Record<string, unknown>[]> | undefined;
    if (batchedRows) {
      batchedRowsGrouped = new Map();
      for (const r of batchedRows) {
        const colName = rowString(r, "_col_name");
        if (colName) {
          let list = batchedRowsGrouped.get(colName);
          if (!list) {
            list = [];
            batchedRowsGrouped.set(colName, list);
          }
          list.push(r);
        }
      }
      
      // Sort each list by z_score DESC since UNION ALL loses inner ORDER BY
      for (const list of batchedRowsGrouped.values()) {
        list.sort((a, b) => toNum(b["z_score"]) - toNum(a["z_score"]));
      }
    }

    for (const c of colsToFetch) {
      let deviations: Record<string, unknown>[];
      if (batchedRowsGrouped) {
        deviations = batchedRowsGrouped.get(c.col) ?? [];
      } else {
        const whereBase = `${c.qc} IS NOT NULL AND typeof(${c.qc}) IN ('integer', 'real')`;
        const boundFilter = `(CAST(${c.qc} AS REAL) < ${String(c.lo)} OR CAST(${c.qc} AS REAL) > ${String(c.hi)})`;
        const devResult = await adapter.executeReadQuery(
          `SELECT ${rowidExpr} as rowid, ${c.qc} as value, ABS((CAST(${c.qc} AS REAL) - ${String(c.mean)}) / ${String(c.stddev)}) as z_score FROM ${qt} WHERE ${whereBase} AND ${boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)}`,
          whereParams
        );
        deviations = devResult.rows ?? [];
      }
      
      const topDeviations: { rowid: number | string | null; value: number; zScore: number }[] = [];
      for (const r of deviations.slice(0, limit)) {
        const rawRowid = r["rowid"];
        let rowid: number | string | null = null;
        if (typeof rawRowid === "number" || typeof rawRowid === "string") {
          rowid = rawRowid;
        } else if (typeof rawRowid === "bigint") {
          rowid = rawRowid.toString();
        } else if (rawRowid !== null && rawRowid !== undefined) {
          if (rawRowid instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(rawRowid))) {
            rowid = Buffer.from(rawRowid).toString("hex");
          } else if (typeof rawRowid === "object") {
            rowid = JSON.stringify(rawRowid);
          } else {
            rowid = null; // Unreachable for valid SQLite returns
          }
        }
        
        topDeviations.push({
          rowid,
          value: toNum(r["value"]),
          zScore: Math.round(toNum(r["z_score"]) * 100) / 100,
        });
      }
      
      const cMean = Math.round(c.mean * 10000) / 10000;
      const cStddev = Math.round(c.stddev * 10000) / 10000;

      totalAnomalies += c.anomalyCount;
      const pct = (c.anomalyCount / c.count) * 100;
      if (pct > maxAnomalyPct) maxAnomalyPct = pct;

      anomalies.push({
        column: c.col,
        mean: cMean,
        stddev: cStddev,
        anomalyCount: c.anomalyCount,
        totalRows: c.count,
        topDeviations,
      });
    }
  }

  // Risk scoring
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
      ? `No data anomalies detected across ${String(columns.length)} column(s) (threshold: ${String(threshold)}σ)`
      : `${String(totalAnomalies)} anomalies across ${String(anomalies.length)} of ${String(columns.length)} column(s) (threshold: ${String(threshold)}σ, max rate: ${String(Math.round(maxAnomalyPct * 10) / 10)}%)`;

  return {
    success: true,
    anomalies,
    riskLevel,
    totalColumnsAnalyzed: columns.length,
    totalAnomalies,
    summary,
  };
}

export { createDetectBloatRiskTool } from "./bloat.js";
