import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { BackupManager } from "../../../audit/backup-manager.js";
import type { AuditLogger } from "../../../audit/logger.js";
import { metrics } from "../../../observability/metrics.js";
import { redactSqlLiterals } from "./helpers.js";
import { sanitizePromptInjection } from "../../../utils/index.js";
import { isRecord } from "../../../utils/type-guards.js";
import { ASSISTANT_FOCUSED } from "../../../utils/resource-annotations.js";
import * as yaml from "yaml";

function redactPayloadStrings(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") return redactSqlLiterals(value);
  if (Array.isArray(value)) {
    return value.map((item) => redactPayloadStrings(item, depth + 1));
  }
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactPayloadStrings(v, depth + 1);
    }
    return out;
  }
  return value;
}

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
        if (error instanceof McpError) throw error;
        throw new McpError(
          ErrorCode.InternalError,
          `Failed to read audit resource: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    },
  );
  metrics.preRegisterResources(["sqlite://audit"]);
}
