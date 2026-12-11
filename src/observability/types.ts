/**
 * db-mcp — Observability Types
 *
 * Shared types, allowlists, and interfaces for the metrics subsystem.
 */

import { ErrorCategory } from "../utils/errors/categories.js";

export { ErrorCategory };

const ERROR_CATEGORY_MAP = new Map<string, ErrorCategory>(
  Object.values(ErrorCategory).map((cat) => [cat, cat]),
);

/**Bounded allowlist of all 12 canonical error categories for Prometheus labels.*/
export const VALID_ERROR_CATEGORIES: ReadonlySet<string> = new Set<string>(
  ERROR_CATEGORY_MAP.keys(),
);

/** Normalize an arbitrary category candidate to a bounded `ErrorCategory`. */
export function normalizeErrorCategory(value: unknown): ErrorCategory {
  if (typeof value !== "string") {
    return ErrorCategory.INTERNAL;
  }
  return ERROR_CATEGORY_MAP.get(value) ?? ErrorCategory.INTERNAL;
}

export type RedisConnectionSource = "http" | "codemode";

export type ServerAdapterLabel = "native" | "wasm" | "none";

export interface MetricSummary {
  calls: number;
  errors: number;
  errorCategories: Record<string, number>;
  totalDurationMs: number;
  inputTokens: number;
  outputTokens: number;
  tokens: number;
  p50: number;
  p95: number;
  p99: number;
}

export interface ResourceMetricSummary {
  reads: number;
  readBytes: number;
}

export interface CacheMetricSummary {
  hits: number;
  misses: number;
  items: number;
  evictions: number;
}

export interface RedisMetricSummary {
  rateLimitExceeded: number;
  fallbackToMemory: number;
  connected: boolean;
  luaEvalP95: number;
}

export interface HttpTrafficSummary {
  rxBytes: number;
  txBytes: number;
}

export interface ServerInfoMetadata {
  version: string;
  adapter: ServerAdapterLabel;
  nodeVersion: string;
  platform: string;
}

export interface HttpErrorSummary {
  byStatusCode: Map<number, number>;
}

export interface ProcessMetrics {
  heapUsedBytes: number;
  heapTotalBytes: number;
  rssBytes: number;
  activeHandles: number;
  activeRequests: number;
  uptimeSeconds: number;
}
