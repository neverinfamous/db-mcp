/**
 * db-mcp — Server Tool Metrics Wrapper
 *
 * Wraps server-level MCP tools (built-in, admin, and audit tools that bypass
 * database adapter registration) so they record call counts, errors, latency,
 * and token estimates in MetricsRegistry.
 */

import { randomUUID } from "node:crypto";
import {
  executeWithToolMetrics,
  type AuditInterceptor,
} from "../../audit/interceptor.js";
import { metrics } from "../../observability/metrics.js";

/** Wrap a sync or async MCP tool handler with MetricsRegistry (and optional audit) tracking. */
export function withToolMetrics<TArgs extends unknown[], TResult>(
  toolName: string,
  handler: (...args: TArgs) => TResult | Promise<TResult>,
  getAuditInterceptor?: () => AuditInterceptor | null,
): (...args: TArgs) => Promise<TResult> {
  metrics.preRegisterTools([toolName]);
  return (...args: TArgs): Promise<TResult> => {
    const rawArgs = args.length >= 2 ? args[0] : undefined;
    const interceptor = getAuditInterceptor?.() ?? null;
    if (interceptor !== null) {
      return interceptor.around(
        toolName,
        rawArgs,
        randomUUID(),
        () => Promise.resolve(handler(...args)),
        { skipSnapshot: true },
      );
    }
    return executeWithToolMetrics(toolName, rawArgs, () =>
      Promise.resolve(handler(...args)),
    );
  };
}
