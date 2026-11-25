import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { BackupManager } from "../../../audit/backup-manager.js";
import type { AuditLogger } from "../../../audit/logger.js";
import { metrics } from "../../../observability/metrics.js";
import { redactPayloadStrings } from "./helpers.js";
import { getAuthContext } from "../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../auth/errors.js";
import { sanitizePromptInjection } from "../../../utils/index.js";
import { redactString } from "../../../utils/redaction.js";
import { isRecord } from "../../../utils/type-guards.js";
import { ASSISTANT_FOCUSED } from "../../../utils/resource-annotations.js";
import * as yaml from "yaml";

/**
 * Register the sqlite://audit resource for agent access to audit log.
 */
export function registerAuditResource(
  server: McpServer,
  auditLogger: AuditLogger | null,
  backupManager: BackupManager | null,
): void {
  if (!auditLogger) return;

  server.registerResource(
    "sqlite_audit",
    "sqlite://audit",
    {
      description:
        "Recent audit log entries and backup statistics. Shows the last 50 tool invocations with timing, outcomes, and token estimates.",
      mimeType: "text/yaml",
      annotations: ASSISTANT_FOCUSED,
    },
    async () => {
      try {
        const authCtx = getAuthContext();
        if (
          authCtx &&
          !authCtx.scopes.includes("admin") &&
          !authCtx.scopes.includes("full")
        ) {
          throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
        }

        metrics.recordResourceRead("sqlite://audit");
        const recent = await auditLogger.recent(50);
        const backupStats = backupManager
          ? await backupManager.getStats()
          : undefined;

        const payload: Record<string, unknown> = {
          entries: recent,
          stats: {
            totalEntries: recent.length,
            ...(backupStats && { backups: backupStats }),
          },
        };

        const redactedPayload = redactPayloadStrings(payload);
        const sanitizedPayload = sanitizePromptInjection(redactedPayload);
        const yamlStr = yaml.stringify(sanitizedPayload);
        const tokenEstimate = Math.ceil(yamlStr.length / 3);
        if (isRecord(sanitizedPayload)) {
          sanitizedPayload["_meta"] = { tokenEstimate };
        }

        const finalYamlStr = yaml.stringify(sanitizedPayload);

        return {
          contents: [
            {
              uri: "sqlite://audit",
              mimeType: "text/yaml",
              text: finalYamlStr,
            },
          ],
        };
      } catch (error) {
        if (
          error instanceof McpError ||
          error instanceof InsufficientScopeError
        ) {
          throw error;
        }
        throw new McpError(
          ErrorCode.InternalError,
          `Failed to read audit resource: ${redactString(error instanceof Error ? error.message : String(error))}`,
        );
      }
    },
  );
  metrics.preRegisterResources(["sqlite://audit"]);
}
