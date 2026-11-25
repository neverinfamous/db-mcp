/**
 * db-mcp — Observability Resources
 *
 * Registers the sqlite://metrics resource.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { stringify } from "yaml";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { hasReadScope } from "../../auth/scopes/index.js";
import { ASSISTANT_FOCUSED, withTimestamp } from "../../utils/resource-annotations.js";
import { estimateTokens } from "../../utils/tokens.js";

function enforceReadScope(): void {
  const authCtx = getAuthContext();
  if (authCtx && !hasReadScope(authCtx.scopes)) {
    throw new InsufficientScopeError("read", authCtx.scopes);
  }
}

/**
 * Register the metrics resource
 */
export function registerObservabilityResources(server: McpServer): void {
  server.registerResource(
    "sqlite://metrics",
    "sqlite://metrics",
    {
      description:
        "Returns in-memory streaming metrics including p50/p95/p99 latency percentiles and token usage.",
      mimeType: "application/yaml",
      annotations: withTimestamp(ASSISTANT_FOCUSED),
    },
    () => {
      enforceReadScope();
      metrics.recordResourceRead("sqlite://metrics");
      const summary = metrics.getSummary();
      const yamlText = stringify(summary);
      
      return {
        contents: [
          {
            uri: "sqlite://metrics",
            mimeType: "application/yaml",
            text: yamlText,
          },
        ],
        _meta: { tokenEstimate: estimateTokens(yamlText, "text") },
      };
    },
  );
  metrics.preRegisterResources(["sqlite://metrics"]);
}
