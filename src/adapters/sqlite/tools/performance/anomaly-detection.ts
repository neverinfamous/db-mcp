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
  ValidationError,
} from "../../../../utils/errors/index.js";
import {
  PerformanceDetectAnomaliesOutputSchema,
  DetectAnomaliesSchema,
  DetectAnomaliesValidationSchema,
  DetectAnomaliesCodeModeValidationSchema,
} from "../../schemas/performance.js";
import { buildWhereClause } from "../../../../utils/where-clause.js";
import {
  resolveAnomalyTableInfo,
  resolveAnomalyTargetInput,
  resolveAnomalyTargets,
} from "./anomaly-helpers.js";
import { analyzeColumns } from "./anomaly-analyzer.js";

export type { RiskLevel } from "./anomaly-analyzer.js";
export { toNum, riskFromScore, analyzeColumns } from "./anomaly-analyzer.js";
export { createDetectBloatRiskTool } from "./bloat.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      try {
        const isCodeMode = context.isCodeMode === true;
        const input = isCodeMode
          ? DetectAnomaliesCodeModeValidationSchema.parse(params)
          : DetectAnomaliesValidationSchema.parse(params);

        const targetRes = await resolveAnomalyTargetInput(
          adapter,
          input.table,
          input.column,
          input.schema,
          isCodeMode,
        );
        if (
          targetRes.error !== undefined ||
          targetRes.resolvedTarget === undefined
        ) {
          return (
            targetRes.error ??
            formatHandlerError(new ValidationError("Invalid table target"))
          );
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
            isCodeMode,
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
