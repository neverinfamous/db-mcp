import { describe, it, expect, beforeEach } from "vitest";
import { MetricsRegistry } from "../metrics.js";

describe("MetricsRegistry", () => {
  let metrics: MetricsRegistry;

  beforeEach(() => {
    metrics = new MetricsRegistry();
  });

  it("should record tool calls and calculate percentiles correctly", () => {
    // Record 100 samples from 1 to 100 ms (outputTokens = 10 each)
    for (let i = 1; i <= 100; i++) {
      metrics.recordToolCall("test_tool", i, true, 0, 10);
    }

    const summary = metrics.getSummary();
    const toolSummary = summary.tools["test_tool"];

    expect(toolSummary).toBeDefined();
    expect(toolSummary.calls).toBe(100);
    expect(toolSummary.errors).toBe(0);
    expect(toolSummary.tokens).toBe(1000);
    expect(toolSummary.outputTokens).toBe(1000);
    expect(toolSummary.inputTokens).toBe(0);

    // Percentiles for 1..100
    expect(toolSummary.p50).toBeGreaterThanOrEqual(49);
    expect(toolSummary.p50).toBeLessThanOrEqual(51);

    expect(toolSummary.p95).toBeGreaterThanOrEqual(94);
    expect(toolSummary.p95).toBeLessThanOrEqual(96);

    expect(toolSummary.p99).toBeGreaterThanOrEqual(98);
    expect(toolSummary.p99).toBeLessThanOrEqual(100);
  });

  it("should track input and output tokens separately", () => {
    metrics.recordToolCall("tool_a", 10, true, 5, 20);
    metrics.recordToolCall("tool_a", 15, true, 8, 30);

    const summary = metrics.getSummary();
    const tool = summary.tools["tool_a"];

    expect(tool.inputTokens).toBe(13);
    expect(tool.outputTokens).toBe(50);
    expect(tool.tokens).toBe(63); // combined
  });

  it("should format to prometheus exposition format", () => {
    metrics.recordToolCall("query", 50, true, 5, 20);
    metrics.recordToolCall("query", 150, false, 5, 20);
    metrics.recordResourceRead("sqlite://schema");

    const prom = metrics.toPrometheus();

    expect(prom).toContain('db_mcp_tool_calls_total{tool="query"} 2');
    expect(prom).toContain('db_mcp_tool_errors_total{tool="query"} 1');
    expect(prom).toContain('db_mcp_tool_tokens_total{tool="query"} 50');
    expect(prom).toContain(
      'db_mcp_resource_reads_total{resource="sqlite://schema"} 1',
    );

    // gen_ai.* semantic conventions
    expect(prom).toContain(
      'gen_ai_usage_prompt_tokens_total{tool="query"} 10',
    );
    expect(prom).toContain(
      'gen_ai_usage_completion_tokens_total{tool="query"} 40',
    );

    // Cache metrics
    expect(prom).toContain("db_mcp_cache_hits_total 0");
    expect(prom).toContain("db_mcp_cache_misses_total 0");

    // Node.js runtime
    expect(prom).toContain("nodejs_heap_size_used_bytes");
    expect(prom).toContain("nodejs_rss_bytes");
    expect(prom).toContain("db_mcp_uptime_seconds");
  });

  it("should pre-register tools at zero", () => {
    metrics.preRegisterTools(["tool_a", "tool_b", "tool_c"]);

    const prom = metrics.toPrometheus();

    expect(prom).toContain('db_mcp_tool_calls_total{tool="tool_a"} 0');
    expect(prom).toContain('db_mcp_tool_calls_total{tool="tool_b"} 0');
    expect(prom).toContain('db_mcp_tool_calls_total{tool="tool_c"} 0');
  });

  it("should not overwrite existing metrics on pre-registration", () => {
    metrics.recordToolCall("existing", 10, true, 0, 5);
    metrics.preRegisterTools(["existing", "new_tool"]);

    const summary = metrics.getSummary();
    expect(summary.tools["existing"].calls).toBe(1);
    expect(summary.tools["new_tool"].calls).toBe(0);
  });

  it("should track cache metrics", () => {
    metrics.recordCacheHit();
    metrics.recordCacheHit();
    metrics.recordCacheMiss();
    metrics.recordCacheEviction();
    metrics.setCacheItems(5);

    const cache = metrics.getCacheSnapshot();
    expect(cache.hits).toBe(2);
    expect(cache.misses).toBe(1);
    expect(cache.evictions).toBe(1);
    expect(cache.items).toBe(5);
  });

  it("should track HTTP errors by status code", () => {
    metrics.recordHttpError(404);
    metrics.recordHttpError(500);
    metrics.recordHttpError(404);

    const errors = metrics.getHttpErrorSnapshot();
    expect(errors.get(404)).toBe(2);
    expect(errors.get(500)).toBe(1);

    const prom = metrics.toPrometheus();
    expect(prom).toContain('db_mcp_http_errors_total{status_code="404"} 2');
    expect(prom).toContain('db_mcp_http_errors_total{status_code="500"} 1');
  });

  it("should include cache in JSON summary", () => {
    metrics.recordCacheHit();
    const summary = metrics.getSummary();
    expect(summary.cache).toBeDefined();
    expect(summary.cache.hits).toBe(1);
  });
});
