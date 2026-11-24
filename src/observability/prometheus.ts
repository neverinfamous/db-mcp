/**
 * db-mcp — Prometheus Exposition Format
 *
 * Pure function that renders the full Prometheus text exposition format
 * from a MetricsRegistry snapshot. Includes project-specific metrics,
 * OTel gen_ai.* semantic conventions, cache, HTTP, and Node.js runtime health.
 */

import type { MetricsRegistry } from "./metrics.js";

/** Escape backslash, double quote, and newline per Prometheus text exposition format. */
function escapePromLabel(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n");
}

/** Runtime check for Node's private (but long-standing) `_getActiveHandles` API */
function hasActiveHandlesApi(
  proc: object,
): proc is { _getActiveHandles: () => unknown[] } {
  return "_getActiveHandles" in proc && typeof proc._getActiveHandles === "function";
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
  uptime: number;
} {
  const mem = process.memoryUsage();

  // _getActiveHandles is a private Node.js API — extract safely
  const activeHandles = hasActiveHandlesApi(process)
    ? process._getActiveHandles().length
    : 0;

  return {
    heapUsed: mem.heapUsed,
    heapTotal: mem.heapTotal,
    rss: mem.rss,
    activeHandles,
    uptime: Math.round(process.uptime()),
  };
}

/**
 * Generate Prometheus exposition text from a MetricsRegistry.
 *
 * Metric families emitted:
 *
 * **Project-specific (db_mcp_*):**
 * - `db_mcp_tool_calls_total{tool}` — counter
 * - `db_mcp_tool_errors_total{tool}` — counter
 * - `db_mcp_tool_tokens_total{tool}` — counter (input + output combined)
 * - `db_mcp_tool_latency_ms_p50{tool}` — gauge
 * - `db_mcp_tool_latency_ms_p95{tool}` — gauge
 * - `db_mcp_tool_latency_ms_p99{tool}` — gauge
 * - `db_mcp_resource_reads_total{resource}` — counter
 * - `db_mcp_cache_hits_total` — counter
 * - `db_mcp_cache_misses_total` — counter
 * - `db_mcp_cache_items` — gauge
 * - `db_mcp_cache_evictions_total` — counter
 * - `db_mcp_http_errors_total{status_code}` — counter
 * - `db_mcp_uptime_seconds` — gauge
 *
 * **OTel gen_ai.* semantic conventions:**
 * - `gen_ai_usage_prompt_tokens_total{tool}` — counter (approximate input)
 * - `gen_ai_usage_completion_tokens_total{tool}` — counter (approximate output)
 * - `gen_ai_usage_completion_tokens_per_call{tool}` — gauge (derived)
 *
 * **Node.js runtime:**
 * - `nodejs_heap_size_used_bytes` — gauge
 * - `nodejs_heap_size_total_bytes` — gauge
 * - `nodejs_rss_bytes` — gauge
 * - `nodejs_active_handles_total` — gauge
 */
export function formatPrometheus(registry: MetricsRegistry): string {
  const lines: string[] = [];

  const toolSnapshot = registry.getToolSnapshot();
  interface MetricFamilies {
    calls: string[];
    errors: string[];
    tokens: string[];
    p50: string[];
    p95: string[];
    p99: string[];
    inputTokens: string[];
    outputTokens: string[];
    tokensPerCall: string[];
  }

  const metricFamilies: MetricFamilies = {
    calls: [],
    errors: [],
    tokens: [],
    p50: [],
    p95: [],
    p99: [],
    inputTokens: [],
    outputTokens: [],
    tokensPerCall: []
  };

  for (const [name, summary] of toolSnapshot) {
    const labels = `{tool="${escapePromLabel(name)}"}`;
    const tokensPerCall =
      summary.calls > 0
        ? Math.round(summary.outputTokens / summary.calls)
        : 0;

    metricFamilies.calls.push(`db_mcp_tool_calls_total${labels} ${summary.calls}`);
    metricFamilies.errors.push(`db_mcp_tool_errors_total${labels} ${summary.errors}`);
    metricFamilies.tokens.push(`db_mcp_tool_tokens_total${labels} ${summary.tokens}`);
    metricFamilies.p50.push(`db_mcp_tool_latency_ms_p50${labels} ${summary.p50}`);
    metricFamilies.p95.push(`db_mcp_tool_latency_ms_p95${labels} ${summary.p95}`);
    metricFamilies.p99.push(`db_mcp_tool_latency_ms_p99${labels} ${summary.p99}`);
    metricFamilies.inputTokens.push(`gen_ai_usage_prompt_tokens_total${labels} ${summary.inputTokens}`);
    metricFamilies.outputTokens.push(`gen_ai_usage_completion_tokens_total${labels} ${summary.outputTokens}`);
    metricFamilies.tokensPerCall.push(`gen_ai_usage_completion_tokens_per_call${labels} ${tokensPerCall}`);
  }

  if (metricFamilies.calls.length > 0) {
    lines.push("# HELP db_mcp_tool_calls_total Total tool calls");
    lines.push("# TYPE db_mcp_tool_calls_total counter");
    lines.push(...metricFamilies.calls);

    lines.push("# HELP db_mcp_tool_errors_total Total tool errors");
    lines.push("# TYPE db_mcp_tool_errors_total counter");
    lines.push(...metricFamilies.errors);

    lines.push("# HELP db_mcp_tool_tokens_total Total tokens estimated (input + output combined)");
    lines.push("# TYPE db_mcp_tool_tokens_total counter");
    lines.push(...metricFamilies.tokens);

    lines.push("# HELP db_mcp_tool_latency_ms_p50 P50 Latency (ms)");
    lines.push("# TYPE db_mcp_tool_latency_ms_p50 gauge");
    lines.push(...metricFamilies.p50);

    lines.push("# HELP db_mcp_tool_latency_ms_p95 P95 Latency (ms)");
    lines.push("# TYPE db_mcp_tool_latency_ms_p95 gauge");
    lines.push(...metricFamilies.p95);

    lines.push("# HELP db_mcp_tool_latency_ms_p99 P99 Latency (ms)");
    lines.push("# TYPE db_mcp_tool_latency_ms_p99 gauge");
    lines.push(...metricFamilies.p99);

    lines.push("# HELP gen_ai_usage_prompt_tokens_total Approximate input token count (gen_ai semantic convention)");
    lines.push("# TYPE gen_ai_usage_prompt_tokens_total counter");
    lines.push(...metricFamilies.inputTokens);

    lines.push("# HELP gen_ai_usage_completion_tokens_total Approximate output token count (gen_ai semantic convention)");
    lines.push("# TYPE gen_ai_usage_completion_tokens_total counter");
    lines.push(...metricFamilies.outputTokens);

    lines.push("# HELP gen_ai_usage_completion_tokens_per_call Average output tokens per call (derived gauge)");
    lines.push("# TYPE gen_ai_usage_completion_tokens_per_call gauge");
    lines.push(...metricFamilies.tokensPerCall);
  }

  // ── Resource metrics ──
  const resourceSnapshot = registry.getResourceSnapshot();
  if (resourceSnapshot.size > 0) {
    lines.push("# HELP db_mcp_resource_reads_total Total resource reads");
    lines.push("# TYPE db_mcp_resource_reads_total counter");
    for (const [uri, summary] of resourceSnapshot) {
      const labels = `{resource="${escapePromLabel(uri)}"}`;
      lines.push(`db_mcp_resource_reads_total${labels} ${summary.reads}`);
    }
  }

  // ── Cache metrics ──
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

  // ── HTTP error metrics ──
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

  // ── Uptime ──
  const proc = collectProcessMetrics();
  lines.push("# HELP db_mcp_uptime_seconds Server uptime in seconds");
  lines.push("# TYPE db_mcp_uptime_seconds gauge");
  lines.push(`db_mcp_uptime_seconds ${proc.uptime}`);

  // ── Node.js runtime health ──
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

  return lines.join("\n") + "\n";
}
