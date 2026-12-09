/**
 * db-mcp — Observability Resources
 *
 * Registers the sqlite://metrics resource.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { metrics } from "../../observability/metrics.js";
import { getAuthContext } from "../../auth/auth-context.js";
import { InsufficientScopeError } from "../../auth/errors.js";
import { hasReadScope } from "../../auth/scopes/index.js";
import {
  ASSISTANT_FOCUSED,
  formatResourceYaml,
} from "../../utils/resource-annotations.js";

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
    "sqlite_metrics",
    "sqlite://metrics",
    {
      description:
        "Returns in-memory streaming metrics including p50/p95/p99 latency percentiles and token usage.",
      mimeType: "text/yaml",
      annotations: ASSISTANT_FOCUSED,
    },
    () => {
      enforceReadScope();
      metrics.recordResourceRead("sqlite://metrics");
      const summary = metrics.getSummary();
      const yamlText = formatResourceYaml(summary);
      metrics.recordResourceReadBytes(
        "sqlite://metrics",
        Buffer.byteLength(yamlText, "utf8"),
      );

      return {
        contents: [
          {
            uri: "sqlite://metrics",
            mimeType: "text/yaml",
            text: yamlText,
          },
        ],
      };
    },
  );
  metrics.preRegisterResources(["sqlite://metrics"]);
}
