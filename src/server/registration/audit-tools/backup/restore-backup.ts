import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import { z } from "zod";
import { AuditRestoreBackupOutputSchema } from "../../../../adapters/sqlite/schemas/admin.js";
import { stripSqlComments } from "../../../../adapters/sqlite-helpers.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  redactSqlLiterals,
  splitSqlStatements,
  validateDdl,
  type AuditToolJsonResponse,
} from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { logger } from "../../../../utils/logger/index.js";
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

async function applyRestoreDdlStatements(
  adapter: DatabaseAdapter,
  ddl: string,
): Promise<AuditToolJsonResponse> {
  const statements = splitSqlStatements(ddl).filter(
    (s: string) => stripSqlComments(s).trim().length > 0,
  );

  if (statements.length === 0) {
    return formatAuditToolSuccess({
      success: true,
      message: "No executable statements found in snapshot (only comments)",
      changesApplied: 0,
    });
  }

  for (const stmt of statements) {
    validateDdl(stmt);
  }

  await adapter.executeQuery("BEGIN IMMEDIATE;");
  try {
    await statements.reduce<Promise<void>>(async (prevPromise, stmt) => {
      await prevPromise;
      await adapter.executeQuery(`${stmt};`);
    }, Promise.resolve());
    await adapter.executeQuery("COMMIT;");
  } catch (e) {
    try {
      await adapter.executeQuery("ROLLBACK;");
    } catch (rollbackErr: unknown) {
      logger.warning("Failed to rollback restore backup transaction", {
        module: "AUDIT",
        error:
          rollbackErr instanceof Error
            ? rollbackErr
            : new Error(String(rollbackErr)),
      });
    }
    throw e;
  }

  return formatAuditToolSuccess({
    success: true,
    message: `Successfully executed ${statements.length} statement(s) from snapshot`,
    changesApplied: statements.length,
  });
}

async function executeRestoreBackup(
  args: unknown,
  backupManager: BackupManager,
  adaptersMap: Map<string, DatabaseAdapter>,
): Promise<AuditToolJsonResponse> {
  assertAuditToolScope("sqlite_audit_restore_backup");

  let filename: string;
  let dryRun: boolean;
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
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  const snapshot = await backupManager.getSnapshot(filename);
  if (!snapshot) {
    return formatAuditToolError({
      success: false,
      error: `Snapshot not found: ${filename}`,
      code: "NOT_FOUND",
      category: "not_found",
    });
  }

  const snapRec: SnapshotRecord = isSnapshotRecord(snapshot)
    ? snapshot
    : { ddl: "" };
  const ddl: string = snapRec.ddl ?? "";
  if (!ddl.trim()) {
    return formatAuditToolError({
      success: false,
      error: "Snapshot contains no DDL statements",
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  }

  const adapter = [...adaptersMap.values()][0];
  if (!adapter) {
    return formatAuditToolError({
      success: false,
      error: "No connected adapter available",
      code: "INTERNAL_ERROR",
      category: "internal",
    });
  }

  if (dryRun) {
    try {
      const statements = splitSqlStatements(ddl).filter(
        (s: string) => stripSqlComments(s).trim().length > 0,
      );
      for (const stmt of statements) {
        validateDdl(stmt);
      }
      const sanitized = sanitizePromptInjection({
        success: true,
        message: "Dry run: no changes applied",
        dryRun: true,
        ddl: redactSqlLiterals(ddl),
      });
      const payload =
        typeof sanitized === "object" && sanitized !== null
          ? { ...sanitized }
          : {};
      return formatAuditToolSuccess(payload);
    } catch (error: unknown) {
      return formatAuditToolError({ ...formatHandlerError(error) });
    }
  }

  try {
    return await applyRestoreDdlStatements(adapter, ddl);
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

export function registerRestoreBackupTool(
  _server: McpServer,
  _backupManager: BackupManager,
  _adaptersMap: Map<string, DatabaseAdapter>,
  auditInterceptor?: AuditInterceptor | null,
): void {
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
    withToolMetrics(
      "sqlite_audit_restore_backup",
      (args: unknown) =>
        executeRestoreBackup(args, _backupManager, _adaptersMap),
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
