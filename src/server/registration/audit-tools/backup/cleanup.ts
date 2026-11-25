import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { scopesGrantToolAccess } from "../../../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
import { AuditCleanupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { toSDK } from "../../../../utils/annotations.js";
import { withToolMetrics } from "../../metrics-wrapper.js";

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
          const authCtx = getAuthContext();
          if (
            authCtx &&
            !scopesGrantToolAccess(authCtx.scopes, "sqlite_audit_cleanup")
          ) {
            throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
          }
          const deleted = await _backupManager.cleanup();
          const result = {
            success: true,
            deletedCount: deleted,
            message:
              deleted > 0
                ? `Cleaned up ${String(deleted)} snapshot(s)`
                : "No snapshots to clean up",
          };
          return {
            content: [
              {
                type: "text" as const,
                text: JSON.stringify(result, null, 2),
              },
            ],
            structuredContent: result,
          };
        },
        auditInterceptor ? () => auditInterceptor : undefined),
      );
}
