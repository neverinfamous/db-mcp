/**
 * db-mcp — Metrics Registry
 *
 * Central orchestrator for all observability metrics. Coordinates in-memory
 * streaming aggregators, SystemDb persistence, Prometheus exposition, and
 * optional OpenTelemetry API integration.
 */

import * as api from "@opentelemetry/api";
import type { SystemDb } from "./system-db.js";
import {
  ToolMetric,
  ResourceMetric,
  CacheMetric,
  HttpErrorMetric,
} from "./models.js";
import type {
  MetricSummary,
  ResourceMetricSummary,
  CacheMetricSummary,
} from "./types.js";
import { formatPrometheus } from "./prometheus.js";
import { logger } from "../utils/logger/index.js";
import { VERSION } from "../version.js";
import { z } from "zod";

/** `SELECT MAX(id) as max_id FROM audit_logs` */
const MaxIdRowSchema = z.object({ max_id: z.number().nullable() });

/** Per-row delta synced from `audit_logs` */
const AuditSyncRowSchema = z.object({
  id: z.number(),
  requestId: z.string(),
  tool: z.string(),
  durationMs: z.number(),
  success: z.number(),
  tokens: z.number(),
});

/** Read `max_id` from a MAX(id) row, or undefined when absent/empty. */
function parseMaxId(raw: unknown): number | undefined {
  const parsed = MaxIdRowSchema.safeParse(raw);
  return parsed.success && parsed.data.max_id !== null
    ? parsed.data.max_id
    : undefined;
}

export class MetricsRegistry {
  private static readonly MAX_LOCAL_REQUEST_IDS = 10_000;

  private tools = new Map<string, ToolMetric>();
  private resources = new Map<string, ResourceMetric>();
  private cache = new CacheMetric();
  private httpErrors = new HttpErrorMetric();
  private systemDb: SystemDb | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private localRequestIds = new Map<string, number>();
  private lastFlushedCalls = new Map<string, number>();

  // ── OTel instruments (no-ops when no MeterProvider is registered) ──
  private readonly otelMeter: api.Meter;
  private readonly otelRequestDuration: api.Histogram;
  private readonly otelRequestCount: api.Counter;
  private readonly otelTokenUsage: api.Counter;

  constructor() {
    this.otelMeter = api.metrics.getMeter("db-mcp", VERSION);

    this.otelRequestDuration = this.otelMeter.createHistogram(
      "gen_ai.server.request.duration",
      {
        description: "Duration of MCP tool calls in seconds",
        unit: "s",
        advice: {
          explicitBucketBoundaries: [
            0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 5, 10,
          ],
        },
      },
    );

    this.otelRequestCount = this.otelMeter.createCounter(
      "gen_ai.server.request.count",
      {
        description: "Total number of MCP tool calls",
      },
    );

    this.otelTokenUsage = this.otelMeter.createCounter(
      "gen_ai.server.token.usage",
      {
        description: "Total token usage across tool calls",
      },
    );
  }

  // ── SystemDb integration ──

  setSystemDb(systemDb: SystemDb): void {
    this.systemDb = systemDb;
    this.loadHistorical();
    try {
      const db = systemDb.getDb();
      this.lastAuditLogId =
        parseMaxId(db.prepare("SELECT MAX(id) as max_id FROM audit_logs").get()) ??
        0;
    } catch (err) {
      this.lastAuditLogId = 0;
      logger.warning("Failed to initialize audit log watermark", {
        module: "METRICS",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
    this.startFlushTimer();
  }

  private loadHistorical(): void {
    if (!this.systemDb) return;
    try {
      const db = this.systemDb.getDb();
      const rows = db
        .prepare(
          `
        SELECT tool, MAX(calls) as max_calls, MAX(errors) as max_errors, MAX(tokens) as max_tokens
        FROM metrics_snapshots
        GROUP BY tool
      `,
        )
        .all();

      for (const row of rows) {
        if (row === null || row === undefined || typeof row !== "object")
          continue;

        const tool = "tool" in row ? String(row.tool) : "unknown";
        const maxCalls = "max_calls" in row ? Number(row.max_calls) : 0;
        const maxErrors = "max_errors" in row ? Number(row.max_errors) : 0;
        const maxTokens = "max_tokens" in row ? Number(row.max_tokens) : 0;

        const metric = this.getOrCreateTool(tool);
        metric.calls = maxCalls;
        metric.errors = maxErrors;
        // Estimate token split for gen_ai metrics compatibility
        const inputTokens = Math.floor(maxTokens * 0.2);
        metric.inputTokens = inputTokens;
        metric.outputTokens = maxTokens - inputTokens;
        this.lastFlushedCalls.set(tool, maxCalls);
      }
      logger.info(`Loaded historical metrics for ${rows.length} tools`, {
        module: "METRICS",
      });
    } catch (err) {
      logger.warning("Failed to load historical metrics", {
        module: "METRICS",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

  private lastAuditLogId = 0;

  /**
   * Track request IDs (optionally scoped by tool name) already recorded
   * in-process so periodic audit_logs polling only imports external
   * sibling-process calls. Handles shared Code Mode requestIds across multiple
   * tools and repeated invocations of the same tool under one requestId.
   */
  trackLocalRequestId(requestId: string, toolName?: string): void {
    const key =
      toolName !== undefined ? `${requestId}\0${toolName}` : requestId;
    const existing = this.localRequestIds.get(key);
    if (existing !== undefined) {
      this.localRequestIds.set(key, existing + 1);
      return;
    }
    if (this.localRequestIds.size >= MetricsRegistry.MAX_LOCAL_REQUEST_IDS) {
      const oldest = this.localRequestIds.keys().next();
      if (!oldest.done) {
        this.localRequestIds.delete(oldest.value);
      }
    }
    this.localRequestIds.set(key, 1);
  }

  private consumeLocalRequestKey(key: string): boolean {
    const count = this.localRequestIds.get(key);
    if (count === undefined) return false;
    if (count > 1) {
      this.localRequestIds.set(key, count - 1);
    } else {
      this.localRequestIds.delete(key);
    }
    return true;
  }

  /**
   * Sync incremental tool execution rows written to `audit_logs` by external
   * processes (for example, stdio servers sharing SQLite SystemDb).
   */
  public syncFromDb(): void {
    if (!this.systemDb) return;
    try {
      const db = this.systemDb.getDb();
      const rawRows = db
        .prepare(
          `
        SELECT id, requestId, tool, durationMs, success, ifnull(tokenEstimate, 0) as tokens
        FROM audit_logs
        WHERE id > ?
        ORDER BY id ASC
      `,
        )
        .all(this.lastAuditLogId);

      for (const rawRow of rawRows) {
        const parsedRow = AuditSyncRowSchema.safeParse(rawRow);
        if (!parsedRow.success) continue;
        const row = parsedRow.data;
        if (row.id > this.lastAuditLogId) {
          this.lastAuditLogId = row.id;
        }
        // Skip rows already recorded locally via recordToolCall()
        if (
          this.consumeLocalRequestKey(`${row.requestId}\0${row.tool}`) ||
          this.consumeLocalRequestKey(row.requestId)
        ) {
          continue;
        }
        const metric = this.getOrCreateTool(row.tool);
        // audit_logs.tokenEstimate stores output token estimates only
        metric.record(row.durationMs, row.success !== 0, 0, row.tokens);
      }
    } catch (err) {
      logger.warning("Failed to sync metrics from audit_logs", {
        module: "METRICS",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

  private startFlushTimer(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    if (this.syncTimer) clearInterval(this.syncTimer);
    
    // Poll for live deltas every second to support concurrent lazy processes
    this.syncTimer = setInterval(() => this.syncFromDb(), 1000);
    this.syncTimer.unref();

    // Flush metrics every 5 minutes
    this.flushTimer = setInterval(
      () => {
        this.flushToDb();
      },
      5 * 60 * 1000,
    );
    this.flushTimer.unref();
  }

  private flushToDb(): void {
    if (!this.systemDb) return;
    const changed: { name: string; summary: MetricSummary }[] = [];
    for (const [name, metric] of this.tools.entries()) {
      const summary = metric.getSummary();
      if (summary.calls > 0 && this.lastFlushedCalls.get(name) !== summary.calls) {
        changed.push({ name, summary });
      }
    }
    if (changed.length === 0) return;

    try {
      const db = this.systemDb.getDb();
      const stmt = db.prepare(`
        INSERT INTO metrics_snapshots (timestamp, tool, calls, errors, p50, p95, p99, tokens)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
          );
        }
      });
      transaction.immediate();
      for (const { name, summary } of changed) {
        this.lastFlushedCalls.set(name, summary.calls);
      }
    } catch (err) {
      logger.warning("Failed to flush metrics to db", {
        module: "METRICS",
        error: err instanceof Error ? err : new Error(String(err)),
      });
    }
  }

  close(): void {
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    this.flushToDb();
    this.systemDb = null;
    this.localRequestIds.clear();
    this.lastFlushedCalls.clear();
  }

  // ── Pre-registration (Datadog monotonic_diff compatibility) ──

  /**
   * Pre-register all known tool names at value 0.
   * Required for Datadog's `send_monotonic_counter` to correctly calculate
   * the first increment (without pre-registration, the first scrape shows 0
   * and the second shows the real value, losing the initial delta).
   */
  preRegisterTools(toolNames: string[]): void {
    for (const name of toolNames) {
      if (!this.tools.has(name)) {
        this.tools.set(name, new ToolMetric());
      }
    }
    logger.debug(`Pre-registered ${toolNames.length} tools for metrics`, {
      module: "METRICS",
    });
  }

  /** Pre-register all known resource URIs at value 0. */
  preRegisterResources(uris: string[]): void {
    for (const uri of uris) {
      if (!this.resources.has(uri)) {
        this.resources.set(uri, new ResourceMetric());
      }
    }
    logger.debug(`Pre-registered ${uris.length} resources for metrics`, {
      module: "METRICS",
    });
  }

  // ── Recording methods ──

  private getOrCreateTool(toolName: string): ToolMetric {
    let metric = this.tools.get(toolName);
    if (!metric) {
      metric = new ToolMetric();
      this.tools.set(toolName, metric);
    }
    return metric;
  }

  recordToolCall(
    toolName: string,
    durationMs: number,
    success: boolean,
    inputTokens = 0,
    outputTokens = 0,
  ): void {
    const metric = this.getOrCreateTool(toolName);
    metric.record(durationMs, success, inputTokens, outputTokens);

    // OTel dual-write (no-ops without a MeterProvider)
    this.otelRequestDuration.record(durationMs / 1000, { tool: toolName });
    this.otelRequestCount.add(1, { tool: toolName });
    if (inputTokens > 0) {
      this.otelTokenUsage.add(inputTokens, {
        tool: toolName,
        "token.type": "input",
      });
    }
    if (outputTokens > 0) {
      this.otelTokenUsage.add(outputTokens, {
        tool: toolName,
        "token.type": "output",
      });
    }
  }

  recordResourceRead(uri: string): void {
    let metric = this.resources.get(uri);
    if (!metric) {
      metric = new ResourceMetric();
      this.resources.set(uri, metric);
    }
    metric.record();
  }

  recordCacheHit(): void {
    this.cache.recordHit();
  }

  recordCacheMiss(): void {
    this.cache.recordMiss();
  }

  recordCacheEviction(): void {
    this.cache.recordEviction();
  }

  setCacheItems(count: number): void {
    this.cache.setItems(count);
  }

  recordHttpError(statusCode: number): void {
    this.httpErrors.record(statusCode);
  }

  // ── Snapshot methods (used by prometheus.ts and sqlite://metrics resource) ──

  getToolSnapshot(): Map<string, MetricSummary> {
    const snapshot = new Map<string, MetricSummary>();
    for (const [name, metric] of this.tools.entries()) {
      snapshot.set(name, metric.getSummary());
    }
    return snapshot;
  }

  getResourceSnapshot(): Map<string, ResourceMetricSummary> {
    const snapshot = new Map<string, ResourceMetricSummary>();
    for (const [uri, metric] of this.resources.entries()) {
      snapshot.set(uri, metric.getSummary());
    }
    return snapshot;
  }

  getCacheSnapshot(): CacheMetricSummary {
    return this.cache.getSummary();
  }

  getHttpErrorSnapshot(): Map<number, number> {
    return this.httpErrors.getSummary().byStatusCode;
  }

  /** JSON summary for the sqlite://metrics MCP resource. */
  getSummary(): {
    tools: Record<string, MetricSummary>;
    resources: Record<string, ResourceMetricSummary>;
    cache: CacheMetricSummary;
    timestamp: string;
  } {
    const toolsSummary: Record<string, MetricSummary> = {};
    for (const [name, metric] of this.tools.entries()) {
      toolsSummary[name] = metric.getSummary();
    }

    const resourcesSummary: Record<string, ResourceMetricSummary> = {};
    for (const [uri, metric] of this.resources.entries()) {
      resourcesSummary[uri] = metric.getSummary();
    }

    return {
      tools: toolsSummary,
      resources: resourcesSummary,
      cache: this.cache.getSummary(),
      timestamp: new Date().toISOString(),
    };
  }

  /** Prometheus exposition format text. */
  toPrometheus(): string {
    return formatPrometheus(this);
  }
}

// Global singleton
export const metrics = new MetricsRegistry();
