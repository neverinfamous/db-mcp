import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { scopesGrantToolAccess } from "../../../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
import { z } from "zod";
import { AuditRestoreBackupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { stripSqlComments } from "../../../../adapters/sqlite-helpers.js";
import { redactSqlLiterals, validateDdl } from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { withToolMetrics } from "../../metrics-wrapper.js";

interface SnapshotRecord {
  ddl?: string;
  metadata?: {
    target?: string;
    timestamp?: string;
  };
}

function isSnapshotRecord(obj: unknown): obj is SnapshotRecord {
  return typeof obj === "object" && obj !== null;
}

export function registerRestoreBackupTool(_server: McpServer, _backupManager: BackupManager, _adaptersMap: Map<string, DatabaseAdapter>): void {
    _server.registerTool(
        "sqlite_audit_restore_backup",
        {
          title: "Restore Audit Backup",
          description:
            "Restore a pre-mutation DDL snapshot by executing its DDL statements against the live database. Use dryRun=true to preview the DDL without applying changes.",
          inputSchema: z.object({
            filename: z
              .string()
              .default("")
              .describe("Snapshot filename to restore from"),
            dryRun: z
              .unknown()
              .optional()
              .describe("If true, returns the DDL without executing it (boolean)"),
          }),
          outputSchema: AuditRestoreBackupOutputSchema,
          annotations: toSDK({
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: false,
            sensitiveHint: true,
          }),
        },
        withToolMetrics("sqlite_audit_restore_backup", async (args: unknown) => {
          const authCtx = getAuthContext();
          if (
            authCtx &&
            !scopesGrantToolAccess(authCtx.scopes, "sqlite_audit_restore_backup")
          ) {
            throw new InsufficientScopeError(["admin", "full"], authCtx.scopes);
          }
          let filename;
          let dryRun;
          try {
            const parsed = z
              .object({
                filename: z.string().min(1, "filename is required"),
                dryRun: z.boolean().optional().default(false),
              })
              .parse(args);
            filename = parsed.filename;
            dryRun = parsed.dryRun;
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

          const snapRec: SnapshotRecord = isSnapshotRecord(snapshot) ? snapshot : { ddl: "" };
          const ddl: string = snapRec.ddl ?? "";
          if (!ddl.trim()) {
            const errRes = {
              success: false,
              error: "Snapshot contains no DDL statements",
              code: "VALIDATION_ERROR",
              category: "validation",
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

          const adapter = [..._adaptersMap.values()][0];
          if (!adapter) {
            const errRes = {
              success: false,
              error: "No connected adapter available",
              code: "INTERNAL_ERROR",
              category: "internal",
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

          if (dryRun) {
            const result = {
              success: true,
              message: "Dry run: no changes applied",
              dryRun: true,
              ddl: redactSqlLiterals(ddl),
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
          }

          try {
            const statements = ddl
              .split(";")
              .map((s: string) => s.trim())
              .filter((s: string) => {
                const cleanSql = stripSqlComments(s).trim();
                return cleanSql.length > 0;
              });

            if (statements.length === 0) {
              const result = {
                success: true,
                message:
                  "No executable statements found in snapshot (only comments)",
                changesApplied: 0,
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
            }

            await adapter.executeQuery("BEGIN TRANSACTION;");
            try {
              for (const stmt of statements) {
                validateDdl(stmt);
                await adapter.executeQuery(`${stmt};`);
              }
              await adapter.executeQuery("COMMIT;");
            } catch (e) {
              await adapter.executeQuery("ROLLBACK;");
              throw e;
            }

            const result = {
              success: true,
              message: `Successfully executed ${statements.length} statement(s) from snapshot`,
              changesApplied: statements.length,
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
        }),
      );
}
