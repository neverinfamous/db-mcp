import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { scopesGrantToolAccess } from "../../../../auth/scopes/enforcement.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
import { z } from "zod";
import { AuditDiffBackupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { toSDK } from "../../../../utils/annotations.js";
import { sanitizePromptInjection } from "../../../../utils/index.js";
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

export function registerDiffBackupTool(_server: McpServer, _backupManager: BackupManager, _adaptersMap: Map<string, DatabaseAdapter>): void {
    _server.registerTool(
        "sqlite_audit_diff_backup",
        {
          title: "Diff Audit Backup",
          description:
            "Compare a pre-mutation DDL snapshot against the live database schema. Shows objects that have been added, removed, or modified since the snapshot was taken.",
          inputSchema: z.object({
            filename: z
              .string()
              .default("")
              .describe(
                "Snapshot filename to compare against the live database schema",
              ),
          }),
          outputSchema: AuditDiffBackupOutputSchema,
          annotations: toSDK({
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            sensitiveHint: true,
          }),
        },
        withToolMetrics("sqlite_audit_diff_backup", async (args: unknown) => {
          const authCtx = getAuthContext();
          if (
            authCtx &&
            !scopesGrantToolAccess(authCtx.scopes, "sqlite_audit_diff_backup")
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

          try {
            // Get live schema objects
            const liveResult = await adapter.executeReadQuery(
              "SELECT name, type, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name",
            );
            const liveObjects = new Map<string, { type: string; sql: string }>();
            for (const row of liveResult.rows ?? []) {
              liveObjects.set(String(row["name"]), {
                type: String(row["type"]),
                sql: String(row["sql"]),
              });
            }

            // Parse snapshot DDL entries
            const snapRec: SnapshotRecord = isSnapshotRecord(snapshot) ? snapshot : { ddl: "" };
            const snapshotDdl: string = snapRec.ddl ?? "";
            const snapshotObjects = new Map<
              string,
              { type: string; sql: string }
            >();
            // Each statement in the snapshot DDL should be a CREATE statement
            const statements = snapshotDdl
              .split(";")
              .map((s: string) => s.trim())
              .filter(Boolean);
            for (const stmt of statements) {
              // Parse CREATE TABLE/INDEX/VIEW/TRIGGER name from DDL
              const match =
                /CREATE\s+(?:VIRTUAL\s+)?(?:TEMP(?:ORARY)?\s+)?(TABLE|INDEX|VIEW|TRIGGER)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"([^"]+)"|(\S+))/i.exec(
                  stmt,
                );
              if (match) {
                const type = (match[1] ?? "").toLowerCase();
                const name = match[2] ?? match[3] ?? "";
                snapshotObjects.set(name, { type, sql: stmt });
              }
            }

            // Compute diffs
            const diffs: {
              object: string;
              type: string;
              status: "added" | "removed" | "modified";
              liveDefinition?: string;
              snapshotDefinition?: string;
            }[] = [];

            const snapshotTarget: string | undefined = snapRec.metadata?.target;

            // Objects in live but not in snapshot → added
            // We only consider the targeted object(s) since pre-mutation snapshots are object-scoped
            for (const [name, live] of liveObjects) {
              if (name === snapshotTarget || snapshotObjects.has(name)) {
                if (!snapshotObjects.has(name)) {
                  diffs.push({
                    object: name,
                    type: live.type,
                    status: "added",
                    liveDefinition: live.sql,
                  });
                }
              }
            }

            // Objects in snapshot but not in live → removed
            for (const [name, snap] of snapshotObjects) {
              if (!liveObjects.has(name)) {
                diffs.push({
                  object: name,
                  type: snap.type,
                  status: "removed",
                  snapshotDefinition: snap.sql,
                });
              }
            }

            // Objects in both but with different DDL → modified
            for (const [name, snap] of snapshotObjects) {
              const live = liveObjects.get(name);
              if (live && live.sql !== snap.sql) {
                diffs.push({
                  object: name,
                  type: live.type,
                  status: "modified",
                  liveDefinition: live.sql,
                  snapshotDefinition: snap.sql,
                });
              }
            }

            const result = {
              success: true,
              diffs,
              snapshotTimestamp: snapRec.metadata?.timestamp ?? "",
              snapshotTarget: snapRec.metadata?.target ?? "",
            };

            const sanitizedResult = sanitizePromptInjection(result);

            return {
              content: [
                {
                  type: "text" as const,
                  text: JSON.stringify(sanitizedResult, null, 2),
                },
              ],
              structuredContent: typeof sanitizedResult === "object" && sanitizedResult !== null ? { ...sanitizedResult } : {},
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
