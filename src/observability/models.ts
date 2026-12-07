/**
 * db-mcp — Metric Model Classes
 *
 * In-memory streaming aggregators for tools, resources, cache, and HTTP errors.
 * Uses zero-dependency circular buffers to estimate latency percentiles
 * (p50, p95, p99) without memory bloat.
 */

import type {
  MetricSummary,
  ResourceMetricSummary,
  CacheMetricSummary,
  HttpErrorSummary,
} from "./types.js";

const MAX_SAMPLES = 1000;

/**
 * Per-tool metric aggregator with circular buffer for latency percentiles.
 */
export class ToolMetric {
  public calls = 0;
  public errors = 0;
  public inputTokens = 0;
  public outputTokens = 0;

  // Lazy circular buffer for latency samples (zero idle heap for uncalled tools)
  private samples: number[] | null = null;
  private sampleIndex = 0;
  private sampleCount = 0;
  private percentilesDirty = false;
  private cachedP50 = 0;
  private cachedP95 = 0;
  private cachedP99 = 0;

  record(
    durationMs: number,
    success: boolean,
    inputTokens = 0,
    outputTokens = 0,
  ): void {
    this.calls++;
    if (!success) this.errors++;
    this.inputTokens += inputTokens;
    this.outputTokens += outputTokens;

    this.samples ??= new Array<number>(MAX_SAMPLES).fill(0);
    this.samples[this.sampleIndex] = durationMs;
    this.sampleIndex = (this.sampleIndex + 1) % MAX_SAMPLES;
    if (this.sampleCount < MAX_SAMPLES) {
      this.sampleCount++;
    }
    this.percentilesDirty = true;
  }

  /** Combined input + output tokens (backward-compatible total). */
  get tokens(): number {
    return this.inputTokens + this.outputTokens;
  }

  getSummary(): MetricSummary {
    if (this.sampleCount === 0 || this.samples === null) {
      return {
        calls: this.calls,
        errors: this.errors,
        inputTokens: this.inputTokens,
        outputTokens: this.outputTokens,
        tokens: this.tokens,
        p50: 0,
        p95: 0,
        p99: 0,
      };
    }

    if (this.percentilesDirty) {
      const activeSamples = this.samples
        .slice(0, this.sampleCount)
        .sort((a, b) => a - b);
      this.cachedP50 = this.getPercentile(activeSamples, 0.5);
      this.cachedP95 = this.getPercentile(activeSamples, 0.95);
      this.cachedP99 = this.getPercentile(activeSamples, 0.99);
      this.percentilesDirty = false;
    }

    return {
      calls: this.calls,
      errors: this.errors,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      tokens: this.tokens,
      p50: this.cachedP50,
      p95: this.cachedP95,
      p99: this.cachedP99,
    };
  }

  private getPercentile(sorted: number[], p: number): number {
    if (sorted.length === 0) return 0;
    const idx = (sorted.length - 1) * p;
    const base = Math.floor(idx);
    const rest = idx - base;
    const v0 = sorted[base] ?? 0;
    const v1 = sorted[base + 1];

    if (v1 !== undefined) {
      return Math.round(v0 + rest * (v1 - v0));
    } else {
      return v0;
    }
  }
}

/**
 * Per-resource read counter.
 */
export class ResourceMetric {
  public reads = 0;

  record(): void {
    this.reads++;
  }

  getSummary(): ResourceMetricSummary {
    return { reads: this.reads };
  }
}

/**
 * Schema cache hit/miss/eviction tracker.
 */
export class CacheMetric {
  public hits = 0;
  public misses = 0;
  public items = 0;
  public evictions = 0;

  recordHit(): void {
    this.hits++;
  }

  recordMiss(): void {
    this.misses++;
  }

  recordEviction(count = 1): void {
    this.evictions += count;
  }

  setItems(count: number): void {
    this.items = count;
  }

  getSummary(): CacheMetricSummary {
    return {
      hits: this.hits,
      misses: this.misses,
      items: this.items,
      evictions: this.evictions,
    };
  }
}

/**
 * HTTP error counter by status code.
 */
export class HttpErrorMetric {
  private counts = new Map<number, number>();

  record(statusCode: number): void {
    this.counts.set(statusCode, (this.counts.get(statusCode) ?? 0) + 1);
  }

  getSummary(): HttpErrorSummary {
    return { byStatusCode: new Map(this.counts) };
  }
}
