/**
 * db-mcp — Prometheus Exposition Format
 *
 * Pure function that renders the full Prometheus text exposition format
 * from a MetricsRegistry snapshot. Includes project-specific metrics,
 * OTel gen_ai.* semantic conventions, cache, Redis, HTTP, server metadata,
 * and Node.js runtime health (31 metric families total).
 */

import type { MetricsRegistry } from "./metrics.js";
import type { MetricSummary } from "./types.js";

/** Escape backslash, double quote, CR, and LF per Prometheus text exposition format. */
function escapePromLabel(value: string): string {
  if (
    !value.includes("\\") &&
    !value.includes('"') &&
    !value.includes("\r") &&
    !value.includes("\n")
  ) {
    return value;
  }
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n");
}

/** Runtime check for Node's private `_getActiveHandles` API */
function hasActiveHandlesApi(
  proc: object,
): proc is { _getActiveHandles: () => unknown[] } {
  return (
    "_getActiveHandles" in proc &&
    typeof proc._getActiveHandles === "function"
  );
}

/** Runtime check for Node's private `_getActiveRequests` API */
function hasActiveRequestsApi(
  proc: object,
): proc is { _getActiveRequests: () => unknown[] } {
  return (
    "_getActiveRequests" in proc &&
    typeof proc._getActiveRequests === "function"
  );
}

/**
 * Collect Node.js process metrics lazily at format-time.
 * No polling interval — sampled only when Prometheus scrapes.
 */
function collectProcessMetrics(): {
  heapUsed: number;
  heapTotal: number;
  rss: number;
  activeHandles: number;
  activeRequests: number;
  uptime: number;
} {
  const mem = process.memoryUsage();
  const activeHandles = hasActiveHandlesApi(process)
    ? process._getActiveHandles().length
    : 0;
  const activeRequests = hasActiveRequestsApi(process)
    ? process._getActiveRequests().length
    : 0;

  return {
    heapUsed: mem.heapUsed,
    heapTotal: mem.heapTotal,
    rss: mem.rss,
    activeHandles,
    activeRequests,
    uptime: Math.round(process.uptime()),
  };
}

interface ToolMetricFamilies {
  calls: string[];
  errors: string[];
  errorCategories: string[];
  durationSeconds: string[];
  tokens: string[];
  p50: string[];
  p95: string[];
  p99: string[];
  inputTokens: string[];
  outputTokens: string[];
  tokensPerCall: string[];
}

function collectSingleToolSeries(
  families: ToolMetricFamilies,
  name: string,
  summary: MetricSummary,
): void {
  const safeTool = escapePromLabel(name);
  const labels = `{tool="${safeTool}"}`;
  const tokensPerCall =
    summary.calls > 0 ? Math.round(summary.outputTokens / summary.calls) : 0;
  const durationSeconds = Number((summary.totalDurationMs / 1000).toFixed(6));

  families.calls.push(`db_mcp_tool_calls_total${labels} ${summary.calls}`);
  families.errors.push(`db_mcp_tool_errors_total${labels} ${summary.errors}`);
  for (const [category, count] of Object.entries(summary.errorCategories)) {
    if (count > 0) {
      families.errorCategories.push(
        `db_mcp_tool_errors_by_category_total{tool="${safeTool}",category="${escapePromLabel(category)}"} ${count}`,
      );
    }
  }
  families.durationSeconds.push(
    `db_mcp_tool_duration_seconds_total${labels} ${durationSeconds}`,
  );
  families.tokens.push(`db_mcp_tool_tokens_total${labels} ${summary.tokens}`);
  families.p50.push(`db_mcp_tool_latency_ms_p50${labels} ${summary.p50}`);
  families.p95.push(`db_mcp_tool_latency_ms_p95${labels} ${summary.p95}`);
  families.p99.push(`db_mcp_tool_latency_ms_p99${labels} ${summary.p99}`);
  families.inputTokens.push(
    `gen_ai_usage_prompt_tokens_total${labels} ${summary.inputTokens}`,
  );
  families.outputTokens.push(
    `gen_ai_usage_completion_tokens_total${labels} ${summary.outputTokens}`,
  );
  families.tokensPerCall.push(
    `gen_ai_usage_completion_tokens_per_call${labels} ${tokensPerCall}`,
  );
}

function appendToolMetrics(lines: string[], registry: MetricsRegistry): void {
  const toolSnapshot = registry.getToolSnapshot();
  const families: ToolMetricFamilies = {
    calls: [],
    errors: [],
    errorCategories: [],
    durationSeconds: [],
    tokens: [],
    p50: [],
    p95: [],
    p99: [],
    inputTokens: [],
    outputTokens: [],
    tokensPerCall: [],
  };

  for (const [name, summary] of toolSnapshot) {
    collectSingleToolSeries(families, name, summary);
  }

  if (families.calls.length === 0) return;

  const sections: [string, string, string[]][] = [
    ["db_mcp_tool_calls_total", "counter Total tool calls", families.calls],
    ["db_mcp_tool_errors_total", "counter Total tool errors", families.errors],
    [
      "db_mcp_tool_duration_seconds_total",
      "counter Cumulative tool execution duration in seconds",
      families.durationSeconds,
    ],
    [
      "db_mcp_tool_tokens_total",
      "counter Total tokens estimated (input + output combined)",
      families.tokens,
    ],
    ["db_mcp_tool_latency_ms_p50", "gauge P50 Latency (ms)", families.p50],
    ["db_mcp_tool_latency_ms_p95", "gauge P95 Latency (ms)", families.p95],
    ["db_mcp_tool_latency_ms_p99", "gauge P99 Latency (ms)", families.p99],
    [
      "gen_ai_usage_prompt_tokens_total",
      "counter Approximate input token count (gen_ai semantic convention)",
      families.inputTokens,
    ],
    [
      "gen_ai_usage_completion_tokens_total",
      "counter Approximate output token count (gen_ai semantic convention)",
      families.outputTokens,
    ],
    [
      "gen_ai_usage_completion_tokens_per_call",
      "gauge Average output tokens per call (derived gauge)",
      families.tokensPerCall,
    ],
  ];

  for (const [metric, spec, rows] of sections) {
    const spaceIdx = spec.indexOf(" ");
    const metricType = spec.slice(0, spaceIdx);
    const help = spec.slice(spaceIdx + 1);
    lines.push(`# HELP ${metric} ${help}`);
    lines.push(`# TYPE ${metric} ${metricType}`);
    lines.push(...rows);
  }

  if (families.errorCategories.length > 0) {
    lines.push(
      "# HELP db_mcp_tool_errors_by_category_total Total tool errors grouped by canonical category",
    );
    lines.push("# TYPE db_mcp_tool_errors_by_category_total counter");
    lines.push(...families.errorCategories);
  }
}

function appendResourceMetrics(
  lines: string[],
  registry: MetricsRegistry,
): void {
  const resourceSnapshot = registry.getResourceSnapshot();
  if (resourceSnapshot.size === 0) return;

  const readLines: string[] = [];
  const byteLines: string[] = [];
  for (const [uri, summary] of resourceSnapshot) {
    const labels = `{resource="${escapePromLabel(uri)}"}`;
    readLines.push(`db_mcp_resource_reads_total${labels} ${summary.reads}`);
    byteLines.push(
      `db_mcp_resource_read_bytes_total${labels} ${summary.readBytes}`,
    );
  }

  lines.push("# HELP db_mcp_resource_reads_total Total resource reads");
  lines.push("# TYPE db_mcp_resource_reads_total counter");
  lines.push(...readLines);

  lines.push(
    "# HELP db_mcp_resource_read_bytes_total Total UTF-8 payload bytes served across resource reads",
  );
  lines.push("# TYPE db_mcp_resource_read_bytes_total counter");
  lines.push(...byteLines);
}

function appendCacheAndRedisMetrics(
  lines: string[],
  registry: MetricsRegistry,
): void {
  const cache = registry.getCacheSnapshot();
  lines.push("# HELP db_mcp_cache_hits_total Total schema cache hits");
  lines.push("# TYPE db_mcp_cache_hits_total counter");
  lines.push(`db_mcp_cache_hits_total ${cache.hits}`);
  lines.push("# HELP db_mcp_cache_misses_total Total schema cache misses");
  lines.push("# TYPE db_mcp_cache_misses_total counter");
  lines.push(`db_mcp_cache_misses_total ${cache.misses}`);
  lines.push("# HELP db_mcp_cache_items Current cached item count");
  lines.push("# TYPE db_mcp_cache_items gauge");
  lines.push(`db_mcp_cache_items ${cache.items}`);
  lines.push(
    "# HELP db_mcp_cache_evictions_total Total schema cache evictions",
  );
  lines.push("# TYPE db_mcp_cache_evictions_total counter");
  lines.push(`db_mcp_cache_evictions_total ${cache.evictions}`);

  const redis = registry.getRedisSnapshot();
  lines.push(
    "# HELP db_mcp_redis_rate_limit_exceeded_total Total Redis-backed rate-limit rejections",
  );
  lines.push("# TYPE db_mcp_redis_rate_limit_exceeded_total counter");
  lines.push(`db_mcp_redis_rate_limit_exceeded_total ${redis.rateLimitExceeded}`);
  lines.push(
    "# HELP db_mcp_redis_fallback_to_memory_total Total fallbacks from Redis to in-memory rate limiting",
  );
  lines.push("# TYPE db_mcp_redis_fallback_to_memory_total counter");
  lines.push(`db_mcp_redis_fallback_to_memory_total ${redis.fallbackToMemory}`);
  lines.push(
    "# HELP db_mcp_redis_connected Redis connection status across active subsystems (1 = connected, 0 = disconnected)",
  );
  lines.push("# TYPE db_mcp_redis_connected gauge");
  lines.push(`db_mcp_redis_connected ${redis.connected ? 1 : 0}`);
  lines.push(
    "# HELP db_mcp_redis_lua_eval_latency_p95_ms P95 Redis Lua rate-limit script evaluation latency in milliseconds",
  );
  lines.push("# TYPE db_mcp_redis_lua_eval_latency_p95_ms gauge");
  lines.push(`db_mcp_redis_lua_eval_latency_p95_ms ${redis.luaEvalP95}`);
}

function appendHttpAndServerInfoMetrics(
  lines: string[],
  registry: MetricsRegistry,
): void {
  const httpErrors = registry.getHttpErrorSnapshot();
  if (httpErrors.size > 0) {
    lines.push("# HELP db_mcp_http_errors_total Total HTTP error responses");
    lines.push("# TYPE db_mcp_http_errors_total counter");
    for (const [statusCode, count] of httpErrors) {
      lines.push(
        `db_mcp_http_errors_total{status_code="${statusCode}"} ${count}`,
      );
    }
  }

  const traffic = registry.getHttpTrafficSnapshot();
  lines.push(
    "# HELP db_mcp_http_rx_bytes_total Cumulative HTTP request payload bytes received",
  );
  lines.push("# TYPE db_mcp_http_rx_bytes_total counter");
  lines.push(`db_mcp_http_rx_bytes_total ${traffic.rxBytes}`);
  lines.push(
    "# HELP db_mcp_http_tx_bytes_total Cumulative HTTP response payload bytes transmitted",
  );
  lines.push("# TYPE db_mcp_http_tx_bytes_total counter");
  lines.push(`db_mcp_http_tx_bytes_total ${traffic.txBytes}`);

  const info = registry.getServerInfoSnapshot();
  const infoLabels =
    `{version="${escapePromLabel(info.version)}",` +
    `adapter="${escapePromLabel(info.adapter)}",` +
    `node_version="${escapePromLabel(info.nodeVersion)}",` +
    `platform="${escapePromLabel(info.platform)}"}`;
  lines.push(
    "# HELP db_mcp_server_info Static server build and runtime metadata",
  );
  lines.push("# TYPE db_mcp_server_info gauge");
  lines.push(`db_mcp_server_info${infoLabels} 1`);
}

function appendProcessMetrics(lines: string[]): void {
  const proc = collectProcessMetrics();
  lines.push("# HELP db_mcp_uptime_seconds Server uptime in seconds");
  lines.push("# TYPE db_mcp_uptime_seconds gauge");
  lines.push(`db_mcp_uptime_seconds ${proc.uptime}`);

  lines.push("# HELP nodejs_heap_size_used_bytes Node.js heap used bytes");
  lines.push("# TYPE nodejs_heap_size_used_bytes gauge");
  lines.push(`nodejs_heap_size_used_bytes ${proc.heapUsed}`);
  lines.push("# HELP nodejs_heap_size_total_bytes Node.js heap total bytes");
  lines.push("# TYPE nodejs_heap_size_total_bytes gauge");
  lines.push(`nodejs_heap_size_total_bytes ${proc.heapTotal}`);
  lines.push("# HELP nodejs_rss_bytes Node.js resident set size bytes");
  lines.push("# TYPE nodejs_rss_bytes gauge");
  lines.push(`nodejs_rss_bytes ${proc.rss}`);
  lines.push(
    "# HELP nodejs_active_handles_total Active Node.js handles count",
  );
  lines.push("# TYPE nodejs_active_handles_total gauge");
  lines.push(`nodejs_active_handles_total ${proc.activeHandles}`);
  lines.push(
    "# HELP nodejs_active_requests_total Active Node.js libuv requests count",
  );
  lines.push("# TYPE nodejs_active_requests_total gauge");
  lines.push(`nodejs_active_requests_total ${proc.activeRequests}`);
}

export function formatPrometheus(registry: MetricsRegistry): string {
  const lines: string[] = [];

  appendToolMetrics(lines, registry);
  appendResourceMetrics(lines, registry);
  appendCacheAndRedisMetrics(lines, registry);
  appendHttpAndServerInfoMetrics(lines, registry);
  appendProcessMetrics(lines);

  return lines.join("\n") + "\n";
}
