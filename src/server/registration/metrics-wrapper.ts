/**
 * db-mcp — Server Tool Metrics Wrapper
 *
 * Wraps server-level MCP tools (built-in, admin, and audit tools that bypass
 * database adapter registration) so they record call counts, errors, latency,
 * and token estimates in MetricsRegistry.
 */

import { executeWithToolMetrics } from "../../audit/interceptor.js";
import { metrics } from "../../observability/metrics.js";

/** Wrap a sync or async MCP tool handler with MetricsRegistry call/latency/token tracking. */
export function withToolMetrics<TArgs extends unknown[], TResult>(
  toolName: string,
  handler: (...args: TArgs) => TResult | Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  metrics.preRegisterTools([toolName]);
  return (...args: TArgs): Promise<TResult> =>
    executeWithToolMetrics(
      toolName,
      args.length >= 2 ? args[0] : undefined,
      () => Promise.resolve(handler(...args)),
    );
}
