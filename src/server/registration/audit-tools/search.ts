import type {
  McpServer,
  ToolCallback,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { AuditInterceptor } from "../../../audit/interceptor.js";
import type { AuditLogger } from "../../../audit/logger.js";
import { logger } from "../../../utils/logger/index.js";
import { formatHandlerError } from "../../../utils/errors/index.js";
import { registerToolScopes } from "../../../auth/scopes/enforcement.js";
import { registerToolScope } from "../../../auth/scope-map.js";
import {
  AuditSearchSchema,
  AuditSearchValidationSchema,
  AuditSearchOutputSchema,
} from "../../schemas/audit-admin.js";
import { toSDK } from "../../../utils/annotations.js";
import {
  estimateTokens,
  recordPrecomputedTokenEstimate,
  replaceTrailingTokenEstimate,
} from "../../../utils/index.js";
import { withToolMetrics } from "../metrics-wrapper.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  parseSanitizedAuditOutput,
  type AuditToolJsonResponse,
} from "./helpers.js";

type AuditSearchOutput = ToolStructuredContent<typeof AuditSearchOutputSchema>;

async function executeAuditSearch(
  args: unknown,
  auditLogger: AuditLogger,
): Promise<AuditToolJsonResponse<AuditSearchOutput>> {
  assertAuditToolScope("sqlite_audit_search");
  try {
    const parsed = AuditSearchValidationSchema.parse(args ?? {});
    const { entries, totalCount } = await auditLogger.search(parsed);

    const validated = parseSanitizedAuditOutput(AuditSearchOutputSchema, {
      success: true,
      entries,
      count: entries.length,
      totalCount,
    });
    if (!validated.ok) {
      return validated.error;
    }

    const structuredPayload = validated.data;
    const withMeta = JSON.stringify(
      { ...structuredPayload, _meta: { tokenEstimate: 0 } },
      null,
      2,
    );
    const tokenEstimate = estimateTokens(withMeta, "json");
    const textPayload = replaceTrailingTokenEstimate(
      withMeta,
      '"tokenEstimate": 0',
      `"tokenEstimate": ${String(tokenEstimate)}`,
    );

    const response = formatAuditToolSuccess(structuredPayload, textPayload);
    recordPrecomputedTokenEstimate(response, tokenEstimate);
    return response;
  } catch (error: unknown) {
    const structured = formatHandlerError(error);
    return formatAuditToolError({ ...structured });
  }
}

/**
 * Register the sqlite_audit_search tool.
 */
export function registerAuditSearchTool(
  server: McpServer,
  auditLogger: AuditLogger | null,
  auditInterceptor?: AuditInterceptor | null,
): void {
  if (!auditLogger) return;

  const handler: ToolCallback<
    typeof AuditSearchSchema,
    typeof AuditSearchOutputSchema
  > = (args) => executeAuditSearch(args, auditLogger);

  server.registerTool(
    "sqlite_audit_search",
    {
      title: "Search Audit Log",
      description:
        "Search and filter structured audit logs from the System Database. Returns recent tool invocations, outcomes, token estimates, and parameters.",
      inputSchema: AuditSearchSchema,
      outputSchema: AuditSearchOutputSchema,
      annotations: toSDK({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
        sensitiveHint: true,
      }),
    },
    withToolMetrics(
      "sqlite_audit_search",
      handler,
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );

  registerToolScopes(new Map([["sqlite_audit_search", ["admin", "full"]]]));
  registerToolScope("sqlite_audit_search", "admin");

  logger.info("Registered audit search tool: sqlite_audit_search", {
    module: "AUDIT",
  });
}
