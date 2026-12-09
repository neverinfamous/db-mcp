/**
 * db-mcp — Metrics Persistence Helpers
 *
 * SQLite SystemDb read/write helpers for MetricsRegistry historical snapshot
 * restoration, periodic flushing, and cross-process audit_logs delta syncing.
 */

import type { Database, Statement } from "better-sqlite3";
import { z } from "zod";
import type { SystemDb } from "./system-db.js";
import type { ToolMetric } from "./models.js";
import type { MetricSummary } from "./types.js";
import { logger } from "../utils/logger/index.js";

/** Maximum `audit_logs` rows imported per `syncFromDb()` tick. */
export const SYNC_BATCH_LIMIT = 1000;

/** `SELECT MAX(id) as max_id FROM audit_logs` */
const MaxIdRowSchema = z.object({ max_id: z.number().nullable() });

/** Aggregated historical metrics row per tool from `metrics_snapshots` */
const HistoricalMetricRowSchema = z.object({
  tool: z.string(),
  max_calls: z.number(),
  max_errors: z.number(),
  max_tokens: z.number(),
  max_input_tokens: z.number().nullable(),
  max_output_tokens: z.number().nullable(),
  max_total_duration_ms: z.number().nullable().optional(),
});

/** Per-row delta synced from `audit_logs` */
const AuditSyncRowSchema = z.object({
  id: z.number(),
  requestId: z.string(),
  tool: z.string(),
  durationMs: z.number(),
  success: z.number(),
  tokens: z.number(),
});

export type HistoricalMetricRow = z.infer<typeof HistoricalMetricRowSchema>;
export type AuditSyncRow = z.infer<typeof AuditSyncRowSchema>;

/** Read `max_id` from a MAX(id) row, or 0 when absent/empty. */
export function readAuditLogWatermark(systemDb: SystemDb): number {
  const db = systemDb.getDb();
  const raw: unknown = db
    .prepare("SELECT MAX(id) as max_id FROM audit_logs")
    .get();
  const parsed = MaxIdRowSchema.safeParse(raw);
  return parsed.success && parsed.data.max_id !== null
    ? parsed.data.max_id
    : 0;
}

/** Load aggregated historical tool metrics from `metrics_snapshots`. */
export function loadHistoricalSnapshots(
  systemDb: SystemDb,
): HistoricalMetricRow[] {
  const db = systemDb.getDb();
  const rawRows: unknown[] = db
    .prepare(
      `
      SELECT
        tool,
        MAX(calls) as max_calls,
        MAX(errors) as max_errors,
        MAX(tokens) as max_tokens,
        MAX(inputTokens) as max_input_tokens,
        MAX(outputTokens) as max_output_tokens,
        MAX(total_duration_ms) as max_total_duration_ms
      FROM metrics_snapshots
      GROUP BY tool
    `,
    )
    .all();

  const rows: HistoricalMetricRow[] = [];
  for (const raw of rawRows) {
    const parsed = HistoricalMetricRowSchema.safeParse(raw);
    if (parsed.success) {
      rows.push(parsed.data);
    }
  }
  return rows;
}

/** Resolve exact historical input/output token split, falling back only for pre-migration rows. */
export function resolveHistoricalTokenSplit(row: HistoricalMetricRow): {
  inputTokens: number;
  outputTokens: number;
} {
  if (row.max_input_tokens !== null && row.max_output_tokens !== null) {
    return {
      inputTokens: row.max_input_tokens,
      outputTokens: row.max_output_tokens,
    };
  }
  const inputTokens = Math.floor(row.max_tokens * 0.2);
  return {
    inputTokens,
    outputTokens: row.max_tokens - inputTokens,
  };
}

/** Restore historical tool counters from `SystemDb` into a registry tool map. */
export function restoreHistoricalMetrics(
  systemDb: SystemDb,
  getOrCreateTool: (toolName: string) => ToolMetric,
  lastFlushedCalls: Map<string, number>,
): void {
  try {
    const rows = loadHistoricalSnapshots(systemDb);
    for (const row of rows) {
      const metric = getOrCreateTool(row.tool);
      metric.calls += row.max_calls;
      metric.errors += row.max_errors;
      const totalDuration = row.max_total_duration_ms ?? 0;
      if (Number.isFinite(totalDuration) && totalDuration > 0) {
        metric.totalDurationMs += totalDuration;
      }
      const { inputTokens, outputTokens } = resolveHistoricalTokenSplit(row);
      metric.inputTokens += inputTokens;
      metric.outputTokens += outputTokens;
      lastFlushedCalls.set(row.tool, row.max_calls);
    }
    logger.info(`Loaded historical metrics for ${String(rows.length)} tools`, {
      module: "METRICS",
    });
  } catch (err) {
    logger.warning("Failed to load historical metrics", {
      module: "METRICS",
      error: err instanceof Error ? err : new Error(String(err)),
    });
  }
}

/** Track bounded in-process `(requestId, toolName)` ref-counts for `syncFromDb()` dedup. */
export function trackBoundedLocalRequestId(
  localRequestIds: Map<string, number>,
  maxEntries: number,
  requestId: string,
  toolName?: string,
): void {
  const key = toolName !== undefined ? `${requestId}\0${toolName}` : requestId;
  const existing = localRequestIds.get(key);
  if (existing !== undefined) {
    localRequestIds.set(key, existing + 1);
    return;
  }
  if (localRequestIds.size >= maxEntries) {
    const oldest = localRequestIds.keys().next();
    if (!oldest.done) {
      localRequestIds.delete(oldest.value);
    }
  }
  localRequestIds.set(key, 1);
}

/** Decrement or remove a tracked local request key when observed during `syncFromDb()`. */
export function consumeTrackedLocalRequestKey(
  localRequestIds: Map<string, number>,
  key: string,
): boolean {
  const count = localRequestIds.get(key);
  if (count === undefined) return false;
  if (count > 1) {
    localRequestIds.set(key, count - 1);
  } else {
    localRequestIds.delete(key);
  }
  return true;
}

/** Prepare the bounded `audit_logs` sync query for reuse across polling ticks. */
export function prepareAuditSyncStatement(db: Database): Statement {
  return db.prepare(
    `
    SELECT id, requestId, tool, durationMs, success, ifnull(tokenEstimate, 0) as tokens
    FROM audit_logs
    WHERE id > ?
    ORDER BY id ASC
    LIMIT ?
  `,
  );
}

/** Query and validate the next batch of `audit_logs` rows above `afterId`. */
export function readAuditSyncBatch(
  stmt: Statement,
  afterId: number,
  limit: number = SYNC_BATCH_LIMIT,
): { rows: AuditSyncRow[]; maxSeenId: number } {
  const rawRows: unknown[] = stmt.all(afterId, limit);
  const rows: AuditSyncRow[] = [];
  let maxSeenId = afterId;
  for (const rawRow of rawRows) {
    if (
      typeof rawRow === "object" &&
      rawRow !== null &&
      "id" in rawRow &&
      typeof rawRow.id === "number" &&
      Number.isFinite(rawRow.id) &&
      rawRow.id > maxSeenId
    ) {
      maxSeenId = rawRow.id;
    }
    const parsedRow = AuditSyncRowSchema.safeParse(rawRow);
    if (parsedRow.success) {
      rows.push(parsedRow.data);
    }
  }
  return { rows, maxSeenId };
}

/** Persist changed tool metric snapshots inside an immediate transaction. */
export function flushToolSnapshots(
  systemDb: SystemDb,
  changed: readonly { name: string; summary: MetricSummary }[],
): boolean {
  if (changed.length === 0) return true;
  try {
    const db = systemDb.getDb();
    const stmt = db.prepare(`
      INSERT INTO metrics_snapshots (timestamp, tool, calls, errors, p50, p95, p99, tokens, inputTokens, outputTokens, total_duration_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const timestamp = new Date().toISOString();
    const transaction = db.transaction(() => {
      for (const { name, summary } of changed) {
        stmt.run(
          timestamp,
          name,
          summary.calls,
          summary.errors,
          summary.p50,
          summary.p95,
          summary.p99,
          summary.tokens,
          summary.inputTokens,
          summary.outputTokens,
          summary.totalDurationMs,
        );
      }
    });
    transaction.immediate();
    return true;
  } catch (err) {
    logger.warning("Failed to flush metrics to db", {
      module: "METRICS",
      error: err instanceof Error ? err : new Error(String(err)),
    });
    return false;
  }
}

/** Collect tools with new calls since the last flush and persist them to `SystemDb`. */
export function collectAndFlushToolSnapshots(
  systemDb: SystemDb,
  tools: ReadonlyMap<string, ToolMetric>,
  lastFlushedCalls: Map<string, number>,
): void {
  const changed: { name: string; summary: MetricSummary }[] = [];
  for (const [name, metric] of tools.entries()) {
    if (metric.calls > 0 && lastFlushedCalls.get(name) !== metric.calls) {
      changed.push({ name, summary: metric.getSummary() });
    }
  }
  if (changed.length === 0) return;

  if (flushToolSnapshots(systemDb, changed)) {
    for (const { name, summary } of changed) {
      lastFlushedCalls.set(name, summary.calls);
    }
  }
}
