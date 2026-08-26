/**
 * db-mcp — Observability Types
 *
 * Shared types and interfaces for the metrics subsystem.
 */

export interface MetricSummary {
  calls: number;
  errors: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface ResourceMetricSummary {
  reads: number;
}

export interface CacheMetricSummary {
  hits: number;
  misses: number;
  items: number;
  evictions: number;
}

export interface HttpErrorSummary {
  byStatusCode: Map<number, number>;
}

export interface ProcessMetrics {
  heapUsedBytes: number;
  heapTotalBytes: number;
  rssBytes: number;
  activeHandles: number;
  uptimeSeconds: number;
}
