import type { McpServer } from "@modelcontextprotocol/server";
import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import type { BackupManager } from "../../../audit/backup-manager.js";
import type { AuditLogger } from "../../../audit/logger.js";
import { metrics } from "../../../observability/metrics.js";
import { redactPayloadStrings } from "./helpers.js";
import { getAuthContext } from "../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../auth/errors.js";
import { hasAdminScope } from "../../../auth/scopes/validation.js";
import { sanitizePromptInjection } from "../../../utils/index.js";
import { sanitizeErrorMessage } from "../../../utils/errors/format.js";
import { redactString } from "../../../utils/redaction.js";
import {
  ASSISTANT_FOCUSED,
  formatResourceYaml,
} from "../../../utils/resource-annotations.js";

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
        if (authCtx && !hasAdminScope(authCtx.scopes)) {
          throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
        }

        metrics.recordResourceRead("sqlite://audit");
        const [recent, backupStats] = await Promise.all([
          auditLogger.recent(50),
          backupManager ? backupManager.getStats() : Promise.resolve(undefined),
        ]);

        const payload: Record<string, unknown> = {
          entries: recent,
          stats: {
            totalEntries: recent.length,
            ...(backupStats && { backups: backupStats }),
          },
        };

        const redactedPayload = redactPayloadStrings(payload);
        const sanitizedPayload = sanitizePromptInjection(redactedPayload);
        const finalYamlStr = formatResourceYaml(sanitizedPayload);
        metrics.recordResourceReadBytes(
          "sqlite://audit",
          Buffer.byteLength(finalYamlStr, "utf8"),
        );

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
          error instanceof ProtocolError ||
          error instanceof InsufficientScopeError
        ) {
          throw error;
        }
        const rawMsg = error instanceof Error ? error.message : String(error);
        const cleaned = sanitizeErrorMessage(redactString(rawMsg));
        const sanitized = sanitizePromptInjection(cleaned);
        const safeMsg = typeof sanitized === "string" ? sanitized : cleaned;
        throw new ProtocolError(
          ProtocolErrorCode.InternalError,
          `Failed to read audit resource: ${safeMsg}`,
        );
      }
    },
  );
  metrics.preRegisterResources(["sqlite://audit"]);
}
