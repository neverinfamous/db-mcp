import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { AuditCleanupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { toSDK } from "../../../../utils/annotations.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
} from "../helpers.js";

export function registerCleanupTool(
  _server: McpServer,
  _backupManager: BackupManager,
  auditInterceptor?: AuditInterceptor | null,
): void {
    _server.registerTool(
        "sqlite_audit_cleanup",
        {
          title: "Cleanup Audit Backups",
          description:
            "Apply retention policy to audit backup snapshots. Deletes snapshots exceeding age or count limits.",
          outputSchema: AuditCleanupOutputSchema,
          annotations: toSDK({
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: true,
            openWorldHint: false,
            sensitiveHint: true,
          }),
        },
        withToolMetrics("sqlite_audit_cleanup", async () => {
          assertAuditToolScope("sqlite_audit_cleanup");
          try {
            const deleted = await _backupManager.cleanup();
            const result = {
              success: true,
              deletedCount: deleted,
              message:
                deleted > 0
                  ? `Cleaned up ${String(deleted)} snapshot(s)`
                  : "No snapshots to clean up",
            };
            return formatAuditToolSuccess(result);
          } catch (error: unknown) {
            return formatAuditToolError({ ...formatHandlerError(error) });
          }
        },
        auditInterceptor ? () => auditInterceptor : undefined),
      );
}
