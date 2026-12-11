/**
 * db-mcp — OpenTelemetry Instrument Helpers
 *
 * Encapsulates @opentelemetry/api meter instruments and bounded per-tool
 * attribute caching for MetricsRegistry. All recordings are zero-overhead
 * no-ops when no global MeterProvider is registered.
 */

import * as api from "@opentelemetry/api";
import { VERSION } from "../version.js";

const MAX_CACHED_TOOL_ATTRS = 512;

export interface CachedOtelToolAttrs {
  readonly base: { readonly tool: string };
  readonly input: { readonly tool: string; readonly "token.type": "input" };
  readonly output: { readonly tool: string; readonly "token.type": "output" };
}

export interface OtelMetricsBundle {
  recordToolCall(
    toolName: string,
    durationMs: number,
    inputTokens: number,
    outputTokens: number,
  ): void;
}

export function createOtelMetricsBundle(): OtelMetricsBundle {
  const meter = api.metrics.getMeter("db-mcp", VERSION);

  const requestDuration = meter.createHistogram(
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

  const requestCount = meter.createCounter("gen_ai.server.request.count", {
    description: "Total number of MCP tool calls",
  });

  const tokenUsage = meter.createCounter("gen_ai.server.token.usage", {
    description: "Total token usage across tool calls",
  });

  const attrsByTool = new Map<string, CachedOtelToolAttrs>();

  const getAttrs = (toolName: string): CachedOtelToolAttrs => {
    let entry = attrsByTool.get(toolName);
    if (entry === undefined) {
      entry = {
        base: { tool: toolName },
        input: { tool: toolName, "token.type": "input" },
        output: { tool: toolName, "token.type": "output" },
      };
      if (attrsByTool.size < MAX_CACHED_TOOL_ATTRS) {
        attrsByTool.set(toolName, entry);
      }
    }
    return entry;
  };

  return {
    recordToolCall(
      toolName: string,
      durationMs: number,
      inputTokens: number,
      outputTokens: number,
    ): void {
      const attrs = getAttrs(toolName);
      requestDuration.record(Math.max(0, durationMs) / 1000, attrs.base);
      requestCount.add(1, attrs.base);
      if (inputTokens > 0) {
        tokenUsage.add(inputTokens, attrs.input);
      }
      if (outputTokens > 0) {
        tokenUsage.add(outputTokens, attrs.output);
      }
    },
  };
}
