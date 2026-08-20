import { validateColumnExists, isNumericType } from "../stats/helpers.js";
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
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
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
        const limit = Math.max(1, Math.min(500, input.limit));

        // Validate table exists
        const tableCheck = await adapter.executeReadQuery(
          `SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name='${input.table.replace(/'/g, "''")}'`,
        );
        if (!tableCheck.rows || tableCheck.rows.length === 0) {
          throw new ResourceNotFoundError(
            `Table '${input.table}' does not exist`,
            "TABLE_NOT_FOUND",
            {
              suggestion: "Run sqlite_list_tables to see available tables.",
              resourceType: "table",
              resourceName: input.table,
            },
          );
        }

        // Determine columns to analyze
        const tableInfo = await adapter.describeTable(input.table);
        let columnsToAnalyze: string[];
        if (input.column) {
          await validateColumnExists(adapter, input.table, input.column);
          columnsToAnalyze = [input.column];
        } else if (input.columns && input.columns.length > 0) {
          for (const col of input.columns) {
            await validateColumnExists(adapter, input.table, col);
          }
          columnsToAnalyze = input.columns;
        } else {
          columnsToAnalyze = (tableInfo.columns ?? [])
            .filter((c) => isNumericType((c.type ?? "").toLowerCase()))
            .map((c) => c.name);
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
): Promise<Record<string, unknown>> {
  interface ColumnAnomaly {
    column: string;
    mean: number;
    stddev: number;
    anomalyCount: number;
    totalRows: number;
    topDeviations: { rowid: number; value: number; zScore: number }[];
  }

  const anomalies: ColumnAnomaly[] = [];
  let totalAnomalies = 0;
  let maxAnomalyPct = 0;
  const qt = `"${table.replace(/"/g, '""')}"`;

  let extraWhere = "";
  let whereParams: unknown[] = [];
  if (conditions) {
    const { sql, params } = buildWhereClause(conditions);
    if (sql !== "") {
      extraWhere = ` AND ${sql}`;
      whereParams = params;
    }
  }

  for (const col of columns) {
    const qc = `"${col.replace(/"/g, '""')}"`;
    const whereBase = `${qc} IS NOT NULL AND typeof(${qc}) IN ('integer', 'real')`;

    // Compute mean
    const statsResult = await adapter.executeReadQuery(
      `SELECT COUNT(${qc}) as cnt, AVG(CAST(${qc} AS REAL)) as mean_val FROM ${qt} WHERE ${whereBase}${extraWhere}`,
      whereParams,
    );
    const count = toNum(statsResult.rows?.[0]?.["cnt"]);
    const mean = toNum(statsResult.rows?.[0]?.["mean_val"]);
    if (count < 2) continue;

    // Compute stddev (SQLite has no built-in STDDEV)
    const varResult = await adapter.executeReadQuery(
      `SELECT AVG((CAST(${qc} AS REAL) - ${String(mean)}) * (CAST(${qc} AS REAL) - ${String(mean)})) as variance FROM ${qt} WHERE ${whereBase}${extraWhere}`,
      whereParams,
    );
    const stddev = Math.sqrt(toNum(varResult.rows?.[0]?.["variance"]));
    if (stddev === 0) continue;

    const lo = mean - threshold * stddev;
    const hi = mean + threshold * stddev;
    const boundFilter = `(CAST(${qc} AS REAL) < ${String(lo)} OR CAST(${qc} AS REAL) > ${String(hi)})`;

    // Count anomalies
    const cntResult = await adapter.executeReadQuery(
      `SELECT COUNT(*) as ac FROM ${qt} WHERE ${whereBase} AND ${boundFilter}${extraWhere}`,
      whereParams,
    );
    const anomalyCount = toNum(cntResult.rows?.[0]?.["ac"]);
    if (anomalyCount === 0) continue;

    // Top deviations
    const deviations = await adapter.executeReadQuery(
      `SELECT rowid, ${qc} as value, ABS((CAST(${qc} AS REAL) - ${String(mean)}) / ${String(stddev)}) as z_score FROM ${qt} WHERE ${whereBase} AND ${boundFilter}${extraWhere} ORDER BY z_score DESC LIMIT ${String(limit)}`,
      whereParams,
    );

    totalAnomalies += anomalyCount;
    const pct = (anomalyCount / count) * 100;
    if (pct > maxAnomalyPct) maxAnomalyPct = pct;

    anomalies.push({
      column: col,
      mean: Math.round(mean * 10000) / 10000,
      stddev: Math.round(stddev * 10000) / 10000,
      anomalyCount,
      totalRows: count,
      topDeviations: (deviations.rows ?? []).map(
        (r: Record<string, unknown>) => ({
          rowid: toNum(r["rowid"]),
          value: toNum(r["value"]),
          zScore: Math.round(toNum(r["z_score"]) * 100) / 100,
        }),
      ),
    });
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
