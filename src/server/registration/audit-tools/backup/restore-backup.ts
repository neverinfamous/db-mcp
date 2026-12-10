import type {
  McpServer,
  ToolCallback,
  ToolStructuredContent,
} from "@modelcontextprotocol/server";
import type { DatabaseAdapter } from "../../../../adapters/database-adapter.js";
import type { AuditInterceptor } from "../../../../audit/interceptor.js";
import type { BackupManager } from "../../../../audit/backup-manager.js";
import { formatHandlerError } from "../../../../utils/errors/index.js";
import {
  AuditRestoreBackupOutputSchema,
  AuditRestoreBackupSchema,
  AuditRestoreBackupValidationSchema,
} from "../../../schemas/audit-admin.js";
import { stripSqlComments } from "../../../../utils/sql-comments.js";
import {
  assertAuditToolScope,
  formatAuditToolError,
  formatAuditToolSuccess,
  parseSanitizedAuditOutput,
  splitSqlStatements,
  validateDdl,
  type AuditToolJsonResponse,
} from "../helpers.js";
import { toSDK } from "../../../../utils/annotations.js";
import { logger } from "../../../../utils/logger/index.js";
import { withToolMetrics } from "../../metrics-wrapper.js";
import type { Database as BetterSqliteDb } from "better-sqlite3";
import { isBetterSqliteDb } from "../../../../utils/sqlite-handle.js";

type AuditRestoreBackupOutput = ToolStructuredContent<
  typeof AuditRestoreBackupOutputSchema
>;

interface NativeBackedAdapter {
  isNativeBackend: () => boolean;
  getDatabase: () => unknown;
}

function isNativeBackedAdapter(
  adapter: DatabaseAdapter,
): adapter is DatabaseAdapter & NativeBackedAdapter {
  return (
    "isNativeBackend" in adapter &&
    typeof adapter.isNativeBackend === "function" &&
    "getDatabase" in adapter &&
    typeof adapter.getDatabase === "function"
  );
}

function getNativePragmaDb(adapter: DatabaseAdapter): BetterSqliteDb | null {
  if (!isNativeBackedAdapter(adapter) || !adapter.isNativeBackend()) {
    return null;
  }
  const db: unknown = adapter.getDatabase();
  return isBetterSqliteDb(db) ? db : null;
}

interface SnapshotRecord {
  ddl?: string;
  metadata?: {
    target?: string;
    timestamp?: string;
  };
}

function isSnapshotRecord(obj: unknown): obj is SnapshotRecord {
  return Boolean(obj) && typeof obj === "object";
}

async function verifyPostRestoreIntegrity(
  adapter: DatabaseAdapter,
): Promise<void> {
  const integrityRes = await adapter.executeQuery("PRAGMA integrity_check;");
  const integrityVal = integrityRes.rows?.[0]?.["integrity_check"];
  if (integrityRes.rows?.length !== 1 || integrityVal !== "ok") {
    const desc =
      typeof integrityVal === "string"
        ? integrityVal
        : JSON.stringify(integrityVal ?? "unknown");
    throw new Error(`Post-restore integrity_check failed: ${desc}`);
  }
  const fkRes = await adapter.executeQuery("PRAGMA foreign_key_check;");
  if ((fkRes.rows?.length ?? 0) > 0) {
    throw new Error(
      `Post-restore foreign_key_check failed: ${String(fkRes.rows?.length)} violation(s)`,
    );
  }
}

async function applyRestoreDdlStatements(
  adapter: DatabaseAdapter,
  ddl: string,
): Promise<AuditToolJsonResponse<AuditRestoreBackupOutput>> {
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

  const nativeDb = getNativePragmaDb(adapter);
  let previousTrustedSchema: unknown;
  if (nativeDb !== null) {
    try {
      previousTrustedSchema = nativeDb.pragma("trusted_schema", { simple: true });
      nativeDb.pragma("trusted_schema = OFF");
    } catch {
      previousTrustedSchema = undefined;
    }
  }

  const useSavepoint = nativeDb?.inTransaction === true;
  const beginStmt = useSavepoint
    ? "SAVEPOINT mcp_audit_restore;"
    : "BEGIN IMMEDIATE;";
  const commitStmt = useSavepoint
    ? "RELEASE SAVEPOINT mcp_audit_restore;"
    : "COMMIT;";

  try {
    await adapter.executeQuery(beginStmt);
    try {
      await statements.reduce<Promise<void>>(async (prevPromise, stmt) => {
        await prevPromise;
        await adapter.executeQuery(`${stmt};`);
      }, Promise.resolve());
      await verifyPostRestoreIntegrity(adapter);
      await adapter.executeQuery(commitStmt);
    } catch (e) {
      try {
        if (useSavepoint) {
          await adapter.executeQuery("ROLLBACK TO SAVEPOINT mcp_audit_restore;");
          await adapter.executeQuery("RELEASE SAVEPOINT mcp_audit_restore;");
        } else {
          await adapter.executeQuery("ROLLBACK;");
        }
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
  } finally {
    if (nativeDb !== null && previousTrustedSchema === 1) {
      try {
        nativeDb.pragma("trusted_schema = ON");
      } catch {
        // Best-effort restore
      }
    }
  }

  return formatAuditToolSuccess({
    success: true,
    message: `Successfully executed ${statements.length} statement(s) from snapshot`,
    changesApplied: statements.length,
  });
}

function executeRestoreDryRun(
  ddl: string,
): AuditToolJsonResponse<AuditRestoreBackupOutput> {
  try {
    const statements = splitSqlStatements(ddl).filter(
      (s: string) => stripSqlComments(s).trim().length > 0,
    );
    for (const stmt of statements) {
      validateDdl(stmt);
    }
    const validated = parseSanitizedAuditOutput(
      AuditRestoreBackupOutputSchema,
      {
        success: true,
        message: "Dry run: no changes applied",
        dryRun: true,
        ddl,
      },
    );
    return validated.ok ? formatAuditToolSuccess(validated.data) : validated.error;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
}

async function executeRestoreBackup(
  args: unknown,
  backupManager: BackupManager,
  adaptersMap: Map<string, DatabaseAdapter>,
): Promise<AuditToolJsonResponse<AuditRestoreBackupOutput>> {
  assertAuditToolScope("sqlite_audit_restore_backup");

  let filename: string;
  let dryRun: boolean;
  try {
    const parsed = AuditRestoreBackupValidationSchema.parse(args ?? {});
    filename = parsed.filename;
    dryRun = parsed.dryRun;
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }

  let snapshot: Awaited<ReturnType<BackupManager["getSnapshot"]>>;
  try {
    snapshot = await backupManager.getSnapshot(filename);
  } catch (error: unknown) {
    return formatAuditToolError({ ...formatHandlerError(error) });
  }
  if (!snapshot) {
    return formatAuditToolError({
      success: false,
      error: `Snapshot not found: ${filename}`,
      code: "NOT_FOUND",
      category: "resource",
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
    return executeRestoreDryRun(ddl);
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
  const handler: ToolCallback<
    typeof AuditRestoreBackupSchema,
    typeof AuditRestoreBackupOutputSchema
  > = (args) => executeRestoreBackup(args, _backupManager, _adaptersMap);

  _server.registerTool(
    "sqlite_audit_restore_backup",
    {
      title: "Restore Audit Backup",
      description:
        "Restore a pre-mutation DDL snapshot by executing its DDL statements against the live database. Use dryRun=true to preview the DDL without applying changes.",
      inputSchema: AuditRestoreBackupSchema,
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
      handler,
      auditInterceptor ? () => auditInterceptor : undefined,
    ),
  );
}
