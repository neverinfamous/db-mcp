/**
 * db-mcp — Metric Model Classes
 *
 * In-memory streaming aggregators for tools, resources, cache, Redis, and HTTP.
 * Uses zero-dependency circular buffers to estimate latency percentiles
 * (p50, p95, p99) without memory bloat.
 */

import {
  normalizeErrorCategory,
  type ErrorCategory,
  type MetricSummary,
  type ResourceMetricSummary,
  type CacheMetricSummary,
  type HttpErrorSummary,
  type HttpTrafficSummary,
  type RedisConnectionSource,
  type RedisMetricSummary,
} from "./types.js";

const MAX_SAMPLES = 1000;

function clampNonNegativeNumber(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function clampNonNegativeInt(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
}

function computePercentile(
  sorted: readonly number[],
  p: number,
  roundToInteger: boolean,
): number {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const base = Math.floor(idx);
  const rest = idx - base;
  const v0 = sorted[base] ?? 0;
  const v1 = sorted[base + 1];
  const raw = v1 !== undefined ? v0 + rest * (v1 - v0) : v0;
  return roundToInteger ? Math.round(raw) : Number(raw.toFixed(3));
}

/**
 * Per-tool metric aggregator with circular buffer for latency percentiles.
 */
export class ToolMetric {
  public calls = 0;
  public errors = 0;
  public totalDurationMs = 0;
  public inputTokens = 0;
  public outputTokens = 0;

  // Lazy allocations preserve zero idle heap for uncalled / error-free tools
  private errorCategories: Map<ErrorCategory, number> | null = null;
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
    errorCategory?: ErrorCategory,
  ): void {
    const safeDuration = clampNonNegativeNumber(durationMs);
    this.calls++;
    this.totalDurationMs += safeDuration;
    if (!success) {
      this.errors++;
      const cat = normalizeErrorCategory(errorCategory);
      this.errorCategories ??= new Map<ErrorCategory, number>();
      this.errorCategories.set(cat, (this.errorCategories.get(cat) ?? 0) + 1);
    }
    this.inputTokens += clampNonNegativeInt(inputTokens);
    this.outputTokens += clampNonNegativeInt(outputTokens);

    this.samples ??= new Array<number>(MAX_SAMPLES).fill(0);
    this.samples[this.sampleIndex] = safeDuration;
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

  private buildErrorCategoriesRecord(): Record<string, number> {
    if (this.errorCategories === null || this.errorCategories.size === 0) {
      return {};
    }
    const out: Record<string, number> = {};
    for (const [cat, count] of this.errorCategories) {
      out[cat] = count;
    }
    return out;
  }

  getSummary(): MetricSummary {
    const errorCategories = this.buildErrorCategoriesRecord();
    if (this.sampleCount === 0 || this.samples === null) {
      return {
        calls: this.calls,
        errors: this.errors,
        errorCategories,
        totalDurationMs: this.totalDurationMs,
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
      this.cachedP50 = computePercentile(activeSamples, 0.5, true);
      this.cachedP95 = computePercentile(activeSamples, 0.95, true);
      this.cachedP99 = computePercentile(activeSamples, 0.99, true);
      this.percentilesDirty = false;
    }

    return {
      calls: this.calls,
      errors: this.errors,
      errorCategories,
      totalDurationMs: this.totalDurationMs,
      inputTokens: this.inputTokens,
      outputTokens: this.outputTokens,
      tokens: this.tokens,
      p50: this.cachedP50,
      p95: this.cachedP95,
      p99: this.cachedP99,
    };
  }
}

/**
 * Per-resource read counter and UTF-8 payload byte accumulator.
 */
export class ResourceMetric {
  public reads = 0;
  public readBytes = 0;

  record(): void {
    this.reads++;
  }

  recordBytes(bytes: number): void {
    this.readBytes += clampNonNegativeInt(bytes);
  }

  getSummary(): ResourceMetricSummary {
    return {
      reads: this.reads,
      readBytes: this.readBytes,
    };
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
    this.evictions += clampNonNegativeInt(count);
  }

  setItems(count: number): void {
    this.items = clampNonNegativeInt(count);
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
 * Redis rate-limiting, fallback, dual-client connection, and Lua eval P95 tracker.
 */
export class RedisMetric {
  public rateLimitExceeded = 0;
  public fallbackToMemory = 0;

  private readonly connectedBySource = new Map<RedisConnectionSource, boolean>();
  private luaEvalSamples: number[] | null = null;
  private sampleIndex = 0;
  private sampleCount = 0;
  private p95Dirty = false;
  private cachedP95 = 0;

  get connected(): boolean {
    for (const isConn of this.connectedBySource.values()) {
      if (isConn) return true;
    }
    return false;
  }

  setConnected(source: RedisConnectionSource, connected: boolean): void {
    this.connectedBySource.set(source, connected);
  }

  recordRateLimitExceeded(): void {
    this.rateLimitExceeded++;
  }

  recordFallbackToMemory(): void {
    this.fallbackToMemory++;
  }

  recordLuaEvalLatency(durationMs: number): void {
    const safeMs = clampNonNegativeNumber(durationMs);
    this.luaEvalSamples ??= new Array<number>(MAX_SAMPLES).fill(0);
    this.luaEvalSamples[this.sampleIndex] = safeMs;
    this.sampleIndex = (this.sampleIndex + 1) % MAX_SAMPLES;
    if (this.sampleCount < MAX_SAMPLES) {
      this.sampleCount++;
    }
    this.p95Dirty = true;
  }

  getLuaEvalP95(): number {
    if (this.sampleCount === 0 || this.luaEvalSamples === null) {
      return 0;
    }
    if (this.p95Dirty) {
      const sorted = this.luaEvalSamples
        .slice(0, this.sampleCount)
        .sort((a, b) => a - b);
      this.cachedP95 = computePercentile(sorted, 0.95, false);
      this.p95Dirty = false;
    }
    return this.cachedP95;
  }

  getSummary(): RedisMetricSummary {
    return {
      rateLimitExceeded: this.rateLimitExceeded,
      fallbackToMemory: this.fallbackToMemory,
      connected: this.connected,
      luaEvalP95: this.getLuaEvalP95(),
    };
  }
}

/**
 * Monotonic HTTP transport RX/TX byte accumulator.
 */
export class HttpTrafficMetric {
  public rxBytes = 0;
  public txBytes = 0;

  record(rxBytes: number, txBytes: number): void {
    this.rxBytes += clampNonNegativeInt(rxBytes);
    this.txBytes += clampNonNegativeInt(txBytes);
  }

  getSummary(): HttpTrafficSummary {
    return {
      rxBytes: this.rxBytes,
      txBytes: this.txBytes,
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
