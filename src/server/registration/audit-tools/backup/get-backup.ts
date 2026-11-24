import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { scopesGrantToolAccess } from "../../../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
import { z } from "zod";
import { AuditGetBackupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { redactSqlLiterals } from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { sanitizePromptInjection } from "../../../../utils/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";

export function registerGetBackupTool(_server: McpServer, _backupManager: BackupManager): void {
    _server.registerTool(
        "sqlite_audit_get_backup",
        {
          title: "Get Audit Backup",
          description:
            "Retrieve a specific pre-mutation DDL snapshot by filename. Returns the full snapshot content including DDL and optional data.",
          inputSchema: z.object({
            filename: z
              .string()
              .default("")
              .describe("Snapshot filename from sqlite_audit_list_backups results"),
          }),
          outputSchema: AuditGetBackupOutputSchema,
          annotations: toSDK({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            sensitiveHint: true,
          }),
        },
        withToolMetrics("sqlite_audit_get_backup", async (args: unknown) => {
          const authCtx = getAuthContext();
          if (
            authCtx &&
            !scopesGrantToolAccess(authCtx.scopes, "sqlite_audit_get_backup")
          ) {
            throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
          }
          let filename;
          try {
            const parsed = z
              .object({ filename: z.string().min(1, "filename is required") })
              .parse(args);
            filename = parsed.filename;
          } catch (error: unknown) {
            const structured = formatHandlerError(error);
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(structured, null, 2),
                },
              ],
              isError: true,
              structuredContent: { ...structured },
            };
          }
          const snapshot = await _backupManager.getSnapshot(filename);
          if (!snapshot) {
            const errRes = {
              success: false,
              error: `Snapshot not found: ${filename}`,
              code: "NOT_FOUND",
              category: "not_found",
            };
            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(errRes, null, 2),
                },
              ],
              isError: true,
              structuredContent: { ...errRes },
            };
          }
          const result = { success: true, ...snapshot };
          const sanitizedResult = sanitizePromptInjection(result);
          const snapshotStr = JSON.stringify(sanitizedResult, null, 2);
          return {
            content: [
              {
                type: "text" as const,
                text: redactSqlLiterals(snapshotStr),
              },
            ],
            structuredContent: typeof sanitizedResult === "object" && sanitizedResult !== null ? { ...sanitizedResult } : {},
          };
        }),
      );
}
