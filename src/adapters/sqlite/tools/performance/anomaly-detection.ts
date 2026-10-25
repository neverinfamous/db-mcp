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
  TableInfo,
} from "../../../../types/index.js";
import { readOnly } from "../../../../utils/annotations.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { rowString } from "../../../../utils/row-accessors.js";
import { quoteSingleIdentifier } from "../../../../utils/index.js";
import {
  PerformanceDetectAnomaliesOutputSchema,
  DetectAnomaliesSchema,
} from "../../schemas/performance.js";
import type { WhereCondition } from "../../schemas/where.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  computePowerOf2Scale,
  preprocessDetectAnomaliesInput,
  resolveAnomalyTableInfo,
  resolveAnomalyTargetInput,
  resolveAnomalyTargets,
  resolveRowidExpr,
  round4,
} from "./anomaly-helpers.js";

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
        const input = DetectAnomaliesSchema.parse(
          preprocessDetectAnomaliesInput(params),
        );

        const targetRes = await resolveAnomalyTargetInput(
          adapter,
          input.table,
          input.column,
          input.schema,
        );
        if (
          targetRes.error !== undefined ||
          targetRes.resolvedTarget === undefined
        ) {
          return targetRes.error;
        }
        const { effectiveTable, effectiveColumn, resolvedTarget } = targetRes;

        const threshold = Math.max(0.5, Math.min(100, input.threshold));
        const limit = Math.floor(Math.max(1, Math.min(500, input.limit)));

        const tableInfo = await resolveAnomalyTableInfo(
          adapter,
          effectiveTable,
          resolvedTarget,
        );
        const { columnsToAnalyze, normalizedConditions } =
          await resolveAnomalyTargets(
            adapter,
            effectiveTable,
            resolvedTarget.table,
            tableInfo,
            effectiveColumn,
            input.columns,
            input.conditions,
            resolvedTarget.schema,
          );

        if (columnsToAnalyze.length === 0) {
          if (
            (normalizedConditions && normalizedConditions.length > 0) ||
            input.whereClause !== undefined
          ) {
            const { sql, params: wParams } = buildWhereClause(
              normalizedConditions,
              input.whereClause,
            );
            if (sql !== "") {
              await adapter.executeReadQuery(
                `SELECT 1 FROM ${resolvedTarget.safeTable} WHERE ${sql} LIMIT 0`,
                wParams,
              );
            }
          }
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
          resolvedTarget.safeTable,
          tableInfo,
          columnsToAnalyze,
          threshold,
          limit,
          normalizedConditions,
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
  qt: string,
  tableInfo: TableInfo,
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

  let extraWhere = "";
  let whereParams: unknown[] = [];
  if (conditions && conditions.length > 0) {
    const { sql, params } = buildWhereClause(conditions, whereClause);
    if (sql !== "") {
      extraWhere = ` AND (${sql})`;
      whereParams = params;
    }
  } else if (whereClause) {
    const { sql } = buildWhereClause(undefined, whereClause);
    if (sql !== "") {
      extraWhere = ` AND (${sql})`;
    }
  }

  const validExpr = (qc: string): string =>
    `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real') AND ${qc} > -1e999 AND ${qc} < 1e999`;

  // 1. Batch Compute Mean, Count, Bounds, and 64-bit Integer Bounds
  const countSelects = columns
    .map((col, i) => {
      const qc = quoteSingleIdentifier(col);
      const valid = validExpr(qc);
      return `SUM(CASE WHEN ${valid} THEN 1 ELSE 0 END) as cnt_${i}, AVG(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as mean_${i}, MIN(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as min_${i}, MAX(CASE WHEN ${valid} THEN CAST(${qc} AS REAL) ELSE NULL END) as max_${i}, MAX(CASE WHEN ${valid} THEN ABS(CAST(${qc} AS REAL)) ELSE NULL END) as maxabs_${i}, CAST(MIN(CASE WHEN ${valid} AND typeof(${qc}) = 'integer' THEN ${qc} END) AS TEXT) as intmin_${i}, CAST(MAX(CASE WHEN ${valid} AND typeof(${qc}) = 'integer' THEN ${qc} END) AS TEXT) as intmax_${i}`;
    })
    .join(", ");

  const statsResult = await adapter.executeReadQuery(
    `SELECT ${countSelects} FROM ${qt} WHERE 1=1${extraWhere}`,
    whereParams,
  );
  const statsRow = statsResult.rows?.[0] ?? {};

  // Compute per-column scale factor and 64-bit integer baseline shift
  const colScales: number[] = [];
  const colScaledMeans: number[] = [];
  const colMeans: number[] = [];
  const colBaseExprs: string[] = [];
  const colIntBases: number[] = [];
  const colConstant: boolean[] = [];
  const overflowMeanSelects: string[] = [];

  for (const [i, col] of columns.entries()) {
    const qc = quoteSingleIdentifier(col);
    const minVal = toNum(statsRow[`min_${i}`]);
    const maxVal = toNum(statsRow[`max_${i}`]);
    const maxabs = toNum(statsRow[`maxabs_${i}`]);
    const rawIntMin = statsRow[`intmin_${i}`];
    const rawIntMax = statsRow[`intmax_${i}`];
    const intMin =
      typeof rawIntMin === "string" && /^-?\d+$/.test(rawIntMin) ? rawIntMin : null;
    const intMax =
      typeof rawIntMax === "string" && /^-?\d+$/.test(rawIntMax) ? rawIntMax : null;
    const isConst = minVal === maxVal && (intMin === null || intMin === intMax);
    colConstant[i] = isConst;
    const useIntShift =
      !isConst &&
      intMin !== null &&
      maxabs >= 4503599627370496 &&
      maxabs <= 9223372036854775808 &&
      (minVal >= 0 || maxVal < 0);
    const baseExpr = useIntShift
      ? `(CASE WHEN typeof(${qc}) = 'integer' THEN CAST(${qc} - CAST('${intMin}' AS INTEGER) AS REAL) ELSE CAST(${qc} AS REAL) - CAST(CAST('${intMin}' AS INTEGER) AS REAL) END)`
      : `CAST(${qc} AS REAL)`;
    colBaseExprs[i] = baseExpr;
    colIntBases[i] = useIntShift ? Number(intMin) : 0;

    const scale = useIntShift ? 1 : computePowerOf2Scale(maxabs);
    colScales[i] = scale;
    const rawMean = toNum(statsRow[`mean_${i}`]);
    if (useIntShift || (scale !== 1 && (!Number.isFinite(rawMean) || scale < 1))) {
      const valid = validExpr(qc);
      const expr =
        scale !== 1 ? `(${baseExpr} / ${String(scale)})` : baseExpr;
      overflowMeanSelects.push(
        `AVG(CASE WHEN ${valid} THEN ${expr} ELSE NULL END) as smean_${i}`,
      );
      colScaledMeans[i] = NaN;
      colMeans[i] = NaN;
    } else {
      colScaledMeans[i] = scale !== 1 ? rawMean / scale : rawMean;
      colMeans[i] = rawMean;
    }
  }

  if (overflowMeanSelects.length > 0) {
    const smeanRes = await adapter.executeReadQuery(
      `SELECT ${overflowMeanSelects.join(", ")} FROM ${qt} WHERE 1=1${extraWhere}`,
      whereParams,
    );
    const smeanRow = smeanRes.rows?.[0] ?? {};
    for (let i = 0; i < columns.length; i++) {
      if (Number.isNaN(colScaledMeans[i])) {
        const sm = toNum(smeanRow[`smean_${i}`]);
        const scale = colScales[i] ?? 1;
        colScaledMeans[i] = sm;
        colMeans[i] = (colIntBases[i] ?? 0) + sm * scale;
      }
    }
  }

  const getColValExpr = (i: number, qc: string): string => {
    const base = colBaseExprs[i] ?? `CAST(${qc} AS REAL)`;
    const scale = colScales[i] ?? 1;
    return scale !== 1 ? `(${base} / ${String(scale)})` : base;
  };

  // 2. Batch Compute Variance
  const varSelects = columns
    .map((col, i) => {
      if (colConstant[i]) return `0 as var_${i}`;
      const qc = quoteSingleIdentifier(col);
      const valid = validExpr(qc);
      const smean = colScaledMeans[i] ?? 0;
      if (!Number.isFinite(smean)) return `0 as var_${i}`;
      const valExpr = getColValExpr(i, qc);
      return `AVG(CASE WHEN ${valid} THEN (${valExpr} - ${String(smean)}) * (${valExpr} - ${String(smean)}) ELSE NULL END) as var_${i}`;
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
      if (count < 2 || colConstant[i]) return `0 as ac_${i}`;
      const smean = colScaledMeans[i] ?? 0;
      const svariance = toNum(varRow[`var_${i}`]);
      if (!Number.isFinite(smean) || !Number.isFinite(svariance) || svariance < 0) return `0 as ac_${i}`;
      const sstddev = Math.sqrt(svariance);
      if (sstddev === 0 || !Number.isFinite(sstddev)) return `0 as ac_${i}`;

      const qc = quoteSingleIdentifier(col);
      const valid = validExpr(qc);
      const slo = smean - threshold * sstddev;
      const shi = smean + threshold * sstddev;
      if (!Number.isFinite(slo) || !Number.isFinite(shi)) return `0 as ac_${i}`;
      const valExpr = getColValExpr(i, qc);
      const boundFilter = `(${valExpr} < ${String(slo)} OR ${valExpr} > ${String(shi)})`;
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
    boundFilter: string;
    zScoreExpr: string;
  }
  const colsToFetch: AnomalousColumn[] = [];

  for (const [i, col] of columns.entries()) {
    const count = toNum(statsRow[`cnt_${i}`]);
    if (count < 2 || colConstant[i]) continue;

    const scale = colScales[i] ?? 1;
    const smean = colScaledMeans[i] ?? 0;
    const mean = colMeans[i] ?? 0;
    const svariance = toNum(varRow[`var_${i}`]);
    if (!Number.isFinite(smean) || !Number.isFinite(svariance) || svariance < 0) continue;
    const sstddev = Math.sqrt(svariance);
    if (sstddev === 0 || !Number.isFinite(sstddev)) continue;
    const rawStddev = sstddev * scale;
    const stddev = Number.isFinite(rawStddev) ? rawStddev : Number.MAX_VALUE;

    const anomalyCount = toNum(acRow[`ac_${i}`]);
    if (anomalyCount === 0 || !Number.isFinite(anomalyCount)) continue;

    const qc = quoteSingleIdentifier(col);
    const slo = smean - threshold * sstddev;
    const shi = smean + threshold * sstddev;
    if (!Number.isFinite(slo) || !Number.isFinite(shi)) continue;

    const valExpr = getColValExpr(i, qc);
    const boundFilter = `(${valExpr} < ${String(slo)} OR ${valExpr} > ${String(shi)})`;
    const zScoreExpr = `ABS((${valExpr} - ${String(smean)}) / ${String(sstddev)})`;

    colsToFetch.push({
      i,
      col,
      count,
      mean: Number.isFinite(mean) ? mean : 0,
      stddev,
      anomalyCount,
      qc,
      boundFilter,
      zScoreExpr,
    });
  }
  
  if (colsToFetch.length > 0) {
    const rawRowidExpr = await resolveRowidExpr(adapter, qt, tableInfo);
    const rowidExpr =
      rawRowidExpr === "NULL"
        ? "NULL"
        : `CASE WHEN typeof(${rawRowidExpr}) = 'integer' AND (${rawRowidExpr} > 9007199254740991 OR ${rawRowidExpr} < -9007199254740991) THEN CAST(${rawRowidExpr} AS TEXT) ELSE ${rawRowidExpr} END`;

    const queryParts = colsToFetch.map((c) => {
      const whereBase = validExpr(c.qc);
      return `SELECT * FROM (SELECT '${c.col.replace(/'/g, "''")}' as _col_name, ${rowidExpr} as rowid, ${c.qc} as value, ${c.zScoreExpr} as z_score FROM ${qt} WHERE ${whereBase} AND ${c.boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)})`;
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
        if (!colName) continue;
        const list = batchedRowsGrouped.get(colName) ?? [];
        list.push(r);
        batchedRowsGrouped.set(colName, list);
      }
      for (const list of batchedRowsGrouped.values()) {
        list.sort((a, b) => toNum(b["z_score"]) - toNum(a["z_score"]));
      }
    }

    for (const c of colsToFetch) {
      let deviations: Record<string, unknown>[];
      if (batchedRowsGrouped) {
        deviations = batchedRowsGrouped.get(c.col) ?? [];
      } else {
        const devResult = await adapter.executeReadQuery(
          `SELECT ${rowidExpr} as rowid, ${c.qc} as value, ${c.zScoreExpr} as z_score FROM ${qt} WHERE ${validExpr(c.qc)} AND ${c.boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)}`,
          whereParams,
        );
        deviations = devResult.rows ?? [];
      }

      const topDeviations = deviations.slice(0, limit).map((r) => {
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
      });

      totalAnomalies += c.anomalyCount;
      const pct = (c.anomalyCount / c.count) * 100;
      if (pct > maxAnomalyPct) maxAnomalyPct = pct;

      anomalies.push({
        column: c.col,
        mean: round4(c.mean),
        stddev: round4(c.stddev),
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
