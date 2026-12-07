import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";

import {
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import { assertWriteAllowedInContext } from "../../../../../codemode/readonly-context.js";
import {
  buildProgressContext,
  sendProgress,
} from "../../../../../utils/progress-utils.js";
import {
  RestoreCodeModeValidationSchema,
  RestoreOutputSchema,
  RestoreSchema,
  RestoreValidationSchema,
} from "../../../schemas/admin.js";
import {
  assertNoActiveTransaction,
  runAttachedForeignKeyCheck,
  runAttachedIntegrityCheck,
} from "./attached-check.js";
import { logger } from "../../../../../utils/logger/index.js";
import type { Database as BetterSqliteDb } from "better-sqlite3";
import { isBetterSqliteDb } from "../../../../../utils/sqlite-handle.js";
import {
  setNativeUnsafeMode,
  resolveRestoreSourcePath,
  assertPathNotSameAsAttachedDbs,
  restoreSystemTables,
} from "./restore-helpers.js";
import {
  cleanupRestoreConnection,
  dropExistingMainObjects,
  partitionBackupTables,
  restoreDdlObjects,
  restoreRegularTables,
  restoreVirtualTables,
} from "./restore-steps.js";

type ProgressContext = ReturnType<typeof buildProgressContext>;
type RestoreInput = ReturnType<typeof RestoreValidationSchema.parse>;

async function attachBackupDatabase(
  adapter: SqliteAdapter,
  sourcePath: string,
  escapedPath: string,
  alias: string,
): Promise<unknown> {
  try {
    await adapter.rawQuery(
      `ATTACH DATABASE '${escapedPath}' AS ${alias}`,
      undefined,
    );
    return null;
  } catch (error: unknown) {
    return {
      ...formatHandlerError(
        new ValidationError(
          error instanceof Error ? error.message : String(error),
          "ATTACH_FAILED",
        ),
      ),
      sourcePath,
    };
  }
}

async function executeRestoreTransaction(
  adapter: SqliteAdapter,
  alias: string,
  allowTriggers: boolean,
  progress: ProgressContext,
  skippedTables: string[],
): Promise<void> {
  let transactionActive = false;
  try {
    await adapter.rawQuery("BEGIN IMMEDIATE", undefined);
    transactionActive = true;

    await dropExistingMainObjects(adapter);
    await sendProgress(progress, 4, 5, "Restoring tables from backup...");

    const allBackupTables = await adapter.executeQuery(
      `SELECT name, sql FROM ${alias}.sqlite_master
       WHERE type='table'
       AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
       ORDER BY name`,
    );
    const { regularTables, virtualTables } = await partitionBackupTables(
      adapter,
      alias,
      allBackupTables.rows ?? [],
    );

    await restoreRegularTables(adapter, alias, regularTables, skippedTables);
    await restoreVirtualTables(adapter, alias, virtualTables, skippedTables);
    // Restore user-created indexes before restoring sqlite_stat1/sqlite_sequence
    await restoreDdlObjects(adapter, alias, "index", allowTriggers, skippedTables);
    // Restore system tables (sqlite_sequence, sqlite_stat1, sqlite_stat4)
    await restoreSystemTables(adapter, alias);
    await restoreDdlObjects(adapter, alias, "view", allowTriggers, skippedTables);
    await restoreDdlObjects(
      adapter,
      alias,
      "trigger",
      allowTriggers,
      skippedTables,
    );

    await adapter.rawQuery("COMMIT", undefined);
  } catch (err) {
    if (transactionActive) {
      await adapter.rawQuery("ROLLBACK", undefined).catch(() => {
        /* ignore */
      });
    }
    throw err;
  }
}

function buildRestoreNote(
  skippedTables: string[],
  fkMessages: string[],
): string | undefined {
  const notes: string[] = [];
  if (skippedTables.length > 0) {
    notes.push(
      "Some items could not be restored due to missing modules (e.g., FTS5, R-Tree in WASM mode) or security validation rules.",
    );
  }
  if (fkMessages.length > 0) {
    notes.push(
      `Foreign key check reported ${fkMessages.length} violation(s) in backup: ${fkMessages.join("; ")}`,
    );
  }
  return notes.length > 0 ? notes.join(" ") : undefined;
}

async function runRestoreWorkflow(
  adapter: SqliteAdapter,
  input: RestoreInput,
  alias: string,
  progress: ProgressContext,
  start: number,
): Promise<unknown> {
  try {
    await adapter.rawQuery("PRAGMA trusted_schema = OFF", undefined).catch(() => {
      /* ignore */
    });
    const { isOk, messages } = await runAttachedIntegrityCheck(adapter, alias, 1);
    if (!isOk) {
      return {
        ...formatHandlerError(
          new ValidationError(
            `Backup database integrity check failed: ${messages[0] ?? "unknown error"}`,
            "CORRUPT_BACKUP",
          ),
        ),
        sourcePath: input.sourcePath,
      };
    }

    const fkMessages = await runAttachedForeignKeyCheck(adapter, alias, 10);
    if (fkMessages.length > 0) {
      logger.warning(
        `Backup database has ${fkMessages.length} foreign key violation(s): ${fkMessages[0] ?? ""}`,
        { module: "SQLITE", operation: "restore" },
      );
    }

    await sendProgress(progress, 3, 5, "Cleaning up existing database...");
    await adapter.rawQuery("PRAGMA foreign_keys = OFF", undefined);
    setNativeUnsafeMode(adapter, true);
    await adapter.rawQuery("PRAGMA defensive = OFF", undefined).catch(() => {
      /* ignore */
    });

    const skippedTables: string[] = [];
    await executeRestoreTransaction(
      adapter,
      alias,
      input.allowTriggers,
      progress,
      skippedTables,
    );
    await adapter.rawQuery("PRAGMA foreign_keys = ON", undefined);

    const postRestoreFk = await runAttachedForeignKeyCheck(adapter, "main", 10);
    if (postRestoreFk.length > 0) {
      logger.warning(
        `Restored main database has ${postRestoreFk.length} foreign key violation(s): ${postRestoreFk[0] ?? ""}`,
        { module: "SQLITE", operation: "restore" },
      );
    }
    const allFkMessages = Array.from(new Set([...fkMessages, ...postRestoreFk]));

    const duration = Date.now() - start;
    await sendProgress(progress, 5, 5, "Restore complete");

    const note = buildRestoreNote(skippedTables, allFkMessages);

    return {
      success: true,
      message:
        skippedTables.length > 0
          ? `Database restored from '${input.sourcePath}' with ${skippedTables.length} item(s) skipped.`
          : `Database restored from '${input.sourcePath}'.`,
      sourcePath: input.sourcePath,
      durationMs: duration,
      skippedTables: skippedTables.length > 0 ? skippedTables : undefined,
      note,
    };
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sourcePath: input.sourcePath };
  } finally {
    await cleanupRestoreConnection(adapter, alias);
  }
}

interface NativeBackedAdapter {
  isNativeBackend: () => boolean;
  getDatabase: () => unknown;
}

function getNativePragmaDb(adapter: SqliteAdapter): BetterSqliteDb | null {
  const isNative =
    "isNativeBackend" in adapter &&
    typeof adapter.isNativeBackend === "function" &&
    "getDatabase" in adapter &&
    typeof adapter.getDatabase === "function";
  if (!isNative) return null;
  const typed = adapter as SqliteAdapter & NativeBackedAdapter;
  if (!typed.isNativeBackend()) return null;
  const db: unknown = typed.getDatabase();
  return isBetterSqliteDb(db) ? db : null;
}

async function handleRestore(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input: RestoreInput;
  try {
    // [INVARIANT] Gate Code Mode container/quote/boolean-coercion/snake_case heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? RestoreCodeModeValidationSchema.parse(params)
      : RestoreValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_restore", context.readonly);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sourcePath: "" };
  }

  const progress = buildProgressContext(context);
  const start = Date.now();
  await sendProgress(progress, 1, 5, "Preparing restore...");

  if (!adapter.isNativeBackend()) {
    return {
      ...formatHandlerError(
        new ValidationError(
          "Restore not available: file system access is not supported in WASM mode.",
        ),
      ),
      wasmLimitation: true,
      sourcePath: input.sourcePath,
    };
  }

  let escapedPath: string;
  try {
    const resolved = resolveRestoreSourcePath(input.sourcePath, adapter);
    escapedPath = resolved.escapedPath;
    assertNoActiveTransaction(adapter, "restore");
    await assertPathNotSameAsAttachedDbs(
      adapter,
      resolved.resolvedPath,
      "Source path cannot be the same as an attached database.",
    );
  } catch (error: unknown) {
    return { ...formatHandlerError(error), sourcePath: input.sourcePath };
  }

  await sendProgress(progress, 2, 5, "Attaching backup database...");
  const alias = `backup_source_${crypto.randomUUID().replace(/-/g, "")}`;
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
  try {
    const attachError = await attachBackupDatabase(
      adapter,
      input.sourcePath,
      escapedPath,
      alias,
    );
    if (attachError !== null) {
      return attachError;
    }

    return await runRestoreWorkflow(adapter, input, alias, progress, start);
  } finally {
    if (nativeDb !== null && previousTrustedSchema === 1) {
      try {
        nativeDb.pragma("trusted_schema = ON");
      } catch {
        // Best-effort restore
      }
    }
  }
}

/**
 * Restore database from backup
 */
export function createRestoreTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_restore",
    description:
      "Restore database from a backup file. WARNING: This replaces the current database.",
    group: "admin",
    inputSchema: RestoreSchema,
    outputSchema: RestoreOutputSchema,
    requiredScopes: ["admin"],
    annotations: {
      title: "Restore Backup",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
      sensitiveHint: true,
    },
    handler: (params: unknown, context: RequestContext) =>
      handleRestore(adapter, params, context),
  };
}
