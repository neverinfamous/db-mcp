/**
 * db-mcp — Metrics Registry
 *
 * Central orchestrator for all observability metrics. Coordinates in-memory
 * streaming aggregators, SystemDb persistence, Prometheus exposition, and
 * optional OpenTelemetry API integration.
 */

import type { Database, Statement } from "better-sqlite3";
import type { SystemDb } from "./system-db.js";
import {
  createOtelMetricsBundle,
  type OtelMetricsBundle,
} from "./otel-instruments.js";
import {
  ToolMetric,
  ResourceMetric,
  CacheMetric,
  RedisMetric,
  HttpTrafficMetric,
  HttpErrorMetric,
} from "./models.js";
import type {
  ErrorCategory,
  MetricSummary,
  ResourceMetricSummary,
  CacheMetricSummary,
  RedisConnectionSource,
  RedisMetricSummary,
  HttpTrafficSummary,
  ServerInfoMetadata,
} from "./types.js";
import { formatPrometheus } from "./prometheus.js";
import {
  SYNC_BATCH_LIMIT,
  collectAndFlushToolSnapshots,
  consumeTrackedLocalRequestKey,
  prepareAuditSyncStatement,
  readAuditLogWatermark,
  readAuditSyncBatch,
  restoreHistoricalMetrics,
  trackBoundedLocalRequestId,
} from "./metrics-persistence.js";
import { logger } from "../utils/logger/index.js";
import { VERSION } from "../version.js";

export class MetricsRegistry {
  private static readonly MAX_LOCAL_REQUEST_IDS = 10_000;

  private tools = new Map<string, ToolMetric>();
  private resources = new Map<string, ResourceMetric>();
  private cache = new CacheMetric();
  private redis = new RedisMetric();
  private httpTraffic = new HttpTrafficMetric();
  private httpErrors = new HttpErrorMetric();
  private serverInfo: ServerInfoMetadata = {
    version: VERSION,
    adapter: "none",
    nodeVersion: process.version,
    platform: process.platform,
  };
  private systemDb: SystemDb | null = null;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private localRequestIds = new Map<string, number>();
  private lastFlushedCalls = new Map<string, number>();
  private lastAuditLogId = 0;
  private watermarkInitialized = false;
  private syncStmt: Statement | null = null;
  private syncStmtDb: Database | null = null;

  // ── OTel instruments (no-ops when no MeterProvider is registered) ──
  private readonly otel: OtelMetricsBundle;

  constructor() {
    this.otel = createOtelMetricsBundle();
  }

  // ── SystemDb integration ──

  setSystemDb(systemDb: SystemDb): void {
    this.systemDb = systemDb;
    this.syncStmt = null;
    this.syncStmtDb = null;
    this.lastAuditLogId = 0;
    this.watermarkInitialized = false;
    this.loadHistorical();
    this.tryInitAuditWatermark();
    this.startFlushTimer();
  }

  private tryInitAuditWatermark(): boolean {
    if (!this.systemDb) return false;
    try {
      this.lastAuditLogId = readAuditLogWatermark(this.systemDb);
      this.watermarkInitialized = true;
      return true;
    } catch (err) {
      this.watermarkInitialized = false;
      logger.warning("Failed to initialize audit log watermark", {
        module: "METRICS",
        error: err instanceof Error ? err : new Error(String(err)),
      });
      return false;
    }
  }

  private loadHistorical(): void {
    if (!this.systemDb) return;
    restoreHistoricalMetrics(
      this.systemDb,
      (toolName) => this.getOrCreateTool(toolName),
      this.lastFlushedCalls,
    );
  }

  /**
   * Track request IDs (optionally scoped by tool name) already recorded
   * in-process so periodic audit_logs polling only imports external
   * sibling-process calls.
   */
  trackLocalRequestId(requestId: string, toolName?: string): void {
    trackBoundedLocalRequestId(
      this.localRequestIds,
      MetricsRegistry.MAX_LOCAL_REQUEST_IDS,
      requestId,
      toolName,
    );
  }

  /**
   * Sync incremental tool execution rows written to `audit_logs` by external
   * processes (for example, stdio servers sharing SQLite SystemDb).
   */
  public syncFromDb(): void {
    if (!this.systemDb) return;
    if (!this.watermarkInitialized) {
      this.tryInitAuditWatermark();
      return;
    }
    try {
      const db = this.systemDb.getDb();
      if (this.syncStmt === null || this.syncStmtDb !== db) {
        this.syncStmt = prepareAuditSyncStatement(db);
        this.syncStmtDb = db;
      }
      const { rows, maxSeenId } = readAuditSyncBatch(
        this.syncStmt,
        this.lastAuditLogId,
        SYNC_BATCH_LIMIT,
      );
      if (maxSeenId > this.lastAuditLogId) {
        this.lastAuditLogId = maxSeenId;
      }
      for (const row of rows) {
        if (
          consumeTrackedLocalRequestKey(
            this.localRequestIds,
            `${row.requestId}\0${row.tool}`,
          ) ||
          consumeTrackedLocalRequestKey(this.localRequestIds, row.requestId)
        ) {
          continue;
        }
        const metric = this.getOrCreateTool(row.tool);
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

    this.syncTimer = setInterval(() => this.syncFromDb(), 1000);
    this.syncTimer.unref();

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
    collectAndFlushToolSnapshots(
      this.systemDb,
      this.tools,
      this.lastFlushedCalls,
    );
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
    this.syncStmt = null;
    this.syncStmtDb = null;
    this.watermarkInitialized = false;
    this.localRequestIds.clear();
    this.lastFlushedCalls.clear();
  }

  // ── Pre-registration (Datadog monotonic_diff compatibility) ──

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

  private getOrCreateResource(uri: string): ResourceMetric {
    let metric = this.resources.get(uri);
    if (!metric) {
      metric = new ResourceMetric();
      this.resources.set(uri, metric);
    }
    return metric;
  }

  recordToolCall(
    toolName: string,
    durationMs: number,
    success: boolean,
    inputTokens = 0,
    outputTokens = 0,
    errorCategory?: ErrorCategory,
  ): void {
    const metric = this.getOrCreateTool(toolName);
    metric.record(durationMs, success, inputTokens, outputTokens, errorCategory);
    this.otel.recordToolCall(toolName, durationMs, inputTokens, outputTokens);
  }

  recordResourceRead(uri: string): void {
    this.getOrCreateResource(uri).record();
  }

  recordResourceReadBytes(uri: string, bytes: number): void {
    this.getOrCreateResource(uri).recordBytes(bytes);
  }

  recordCacheHit(): void {
    this.cache.recordHit();
  }

  recordCacheMiss(): void {
    this.cache.recordMiss();
  }

  recordCacheEviction(count = 1): void {
    this.cache.recordEviction(count);
  }

  setCacheItems(count: number): void {
    this.cache.setItems(count);
  }

  recordRedisRateLimitExceeded(): void {
    this.redis.recordRateLimitExceeded();
  }

  recordRedisFallbackToMemory(): void {
    this.redis.recordFallbackToMemory();
  }

  setRedisConnected(source: RedisConnectionSource, connected: boolean): void {
    this.redis.setConnected(source, connected);
  }

  recordRedisLuaEvalLatency(durationMs: number): void {
    this.redis.recordLuaEvalLatency(durationMs);
  }

  recordHttpTraffic(rxBytes: number, txBytes: number): void {
    this.httpTraffic.record(rxBytes, txBytes);
  }

  recordHttpError(statusCode: number): void {
    this.httpErrors.record(statusCode);
  }

  /** Write-once adapter label transition ("none" -> "native" | "wasm") to prevent zombie series. */
  setServerInfo(adapter: "native" | "wasm"): void {
    if (this.serverInfo.adapter === "none") {
      this.serverInfo = {
        ...this.serverInfo,
        adapter,
      };
    }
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

  getRedisSnapshot(): RedisMetricSummary {
    return this.redis.getSummary();
  }

  getHttpTrafficSnapshot(): HttpTrafficSummary {
    return this.httpTraffic.getSummary();
  }

  getHttpErrorSnapshot(): Map<number, number> {
    return this.httpErrors.getSummary().byStatusCode;
  }

  getServerInfoSnapshot(): ServerInfoMetadata {
    return { ...this.serverInfo };
  }

  /** JSON summary for the sqlite://metrics MCP resource. */
  getSummary(): {
    tools: Record<string, MetricSummary>;
    resources: Record<string, ResourceMetricSummary>;
    cache: CacheMetricSummary;
    redis: RedisMetricSummary;
    httpTraffic: HttpTrafficSummary;
    httpErrors: Record<string, number>;
    serverInfo: ServerInfoMetadata;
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

    const httpErrorsSummary: Record<string, number> = {};
    for (const [code, count] of this.getHttpErrorSnapshot().entries()) {
      httpErrorsSummary[String(code)] = count;
    }

    return {
      tools: toolsSummary,
      resources: resourcesSummary,
      cache: this.cache.getSummary(),
      redis: this.redis.getSummary(),
      httpTraffic: this.httpTraffic.getSummary(),
      httpErrors: httpErrorsSummary,
      serverInfo: this.getServerInfoSnapshot(),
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
