import nodeFs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../../types/index.js";
import { adminFs } from "../../../../../utils/annotations.js";
import {
  formatHandlerError,
  ValidationError,
} from "../../../../../utils/errors/index.js";
import {
  BackupCodeModeValidationSchema,
  BackupOutputSchema,
  BackupSchema,
  BackupValidationSchema,
} from "../../../schemas/admin.js";
import {
  sendProgress,
  buildProgressContext,
} from "../../../../../utils/progress-utils.js";
import { rowString } from "../../../../../utils/row-accessors.js";
import { getErrnoCode } from "../../../../../utils/type-guards.js";
import { assertWriteAllowedInContext } from "../../../../../codemode/readonly-context.js";
import { resolveSafeOutputPath } from "./vacuum-into.js";

export { resolveSafeOutputPath, createVacuumIntoTool } from "./vacuum-into.js";

interface BackupCapableDb {
  inTransaction?: boolean;
  backup: (targetPath: string) => Promise<unknown>;
}

function isBackupCapableDb(db: unknown): db is BackupCapableDb {
  return (
    typeof db === "object" &&
    db !== null &&
    "backup" in db &&
    typeof db.backup === "function"
  );
}

function safeRealpath(p: string): string {
  try {
    return nodeFs.realpathSync(p);
  } catch {
    return nodePath.resolve(p);
  }
}

function isSameFileOrRealpath(a: string, b: string): boolean {
  const norm = (p: string): string =>
    process.platform === "win32" ? nodePath.resolve(p).toLowerCase() : nodePath.resolve(p);
  if (norm(a) === norm(b)) {
    return true;
  }
  return norm(safeRealpath(a)) === norm(safeRealpath(b));
}

function backupValidationError(
  message: string,
  targetPath: string,
  code?: string,
  suggestion?: string,
): Record<string, unknown> {
  const err = new ValidationError(
    message,
    code,
    suggestion !== undefined ? { suggestion } : undefined,
  );
  return { ...formatHandlerError(err), path: targetPath };
}

async function checkBackupNotAttached(
  adapter: SqliteAdapter,
  resolvedPath: string,
  targetPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const dbListResult = await adapter.executeQuery("PRAGMA database_list");
    for (const row of dbListResult.rows ?? []) {
      const attachedFile = rowString(row, "file");
      if (attachedFile && isSameFileOrRealpath(resolvedPath, attachedFile)) {
        return backupValidationError(
          "Cannot backup to a currently attached database file. Detach it first or specify a different target path.",
          targetPath,
        );
      }
    }
  } catch {
    // Ignore if PRAGMA database_list is unavailable
  }
  return undefined;
}

async function checkBackupFilesystemTarget(
  resolvedPath: string,
  targetPath: string,
): Promise<Record<string, unknown> | undefined> {
  try {
    const fs = await import("node:fs/promises");
    const dir = nodePath.dirname(resolvedPath);
    try {
      const dirStats = await fs.stat(dir);
      if (!dirStats.isDirectory()) throw new Error("Parent is not a directory");
    } catch {
      return backupValidationError(
        "Target parent directory does not exist",
        targetPath,
        "DIRECTORY_NOT_FOUND",
        "Create the target directory before initiating the backup.",
      );
    }

    const stats = await fs.stat(resolvedPath);
    if (stats.isDirectory()) {
      return backupValidationError(
        "Target path is a directory. Backup requires a file path.",
        targetPath,
        "IS_DIRECTORY",
      );
    }
  } catch (e: unknown) {
    if (e instanceof Error && getErrnoCode(e) !== "ENOENT") {
      return { ...formatHandlerError(e), path: targetPath };
    }
  }
  return undefined;
}

async function validateBackupTarget(
  adapter: SqliteAdapter,
  targetPath: string,
): Promise<
  | { ok: true; resolvedPath: string; escapedPath: string }
  | { ok: false; errorResponse: Record<string, unknown> }
> {
  const pathOutcome = resolveSafeOutputPath(adapter, targetPath);
  if ("error" in pathOutcome) {
    return {
      ok: false,
      errorResponse: { ...pathOutcome.error, path: targetPath },
    };
  }
  const { resolvedPath } = pathOutcome;

  const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
  if (isSameFileOrRealpath(resolvedPath, configuredPath)) {
    return {
      ok: false,
      errorResponse: backupValidationError(
        "Cannot backup to the currently active database file.",
        targetPath,
      ),
    };
  }

  if (/\.(sql|csv|tsv)$/i.test(resolvedPath)) {
    return {
      ok: false,
      errorResponse: backupValidationError(
        "Target file must be a SQLite database file (.db, .sqlite, or .sqlite3).",
        targetPath,
        "INVALID_DATABASE_FILE",
        "Specify a target path ending in .db, .sqlite, or .sqlite3, or use sqlite_dump for SQL text exports.",
      ),
    };
  }

  const attachedErr = await checkBackupNotAttached(
    adapter,
    resolvedPath,
    targetPath,
  );
  if (attachedErr !== undefined) {
    return { ok: false, errorResponse: attachedErr };
  }

  const fsErr = await checkBackupFilesystemTarget(resolvedPath, targetPath);
  if (fsErr !== undefined) {
    return { ok: false, errorResponse: fsErr };
  }

  return {
    ok: true,
    resolvedPath,
    escapedPath: resolvedPath.replace(/'/g, "''"),
  };
}

async function unlinkBackupTargetWithSidecars(
  resolvedPath: string,
): Promise<void> {
  const fs = await import("node:fs/promises");
  const candidates = [
    resolvedPath,
    `${resolvedPath}-wal`,
    `${resolvedPath}-shm`,
  ];
  await Promise.all(
    candidates.map(async (candidate) => {
      try {
        await fs.unlink(candidate);
      } catch (e: unknown) {
        if (getErrnoCode(e) !== "ENOENT") {
          throw e;
        }
      }
    }),
  );
}

async function performBackupWrite(
  adapter: SqliteAdapter,
  resolvedPath: string,
  escapedPath: string,
): Promise<void> {
  const hasGetDatabase =
    "getDatabase" in adapter && typeof adapter.getDatabase === "function";
  if (!hasGetDatabase) {
    await unlinkBackupTargetWithSidecars(resolvedPath);
    await adapter.rawQuery(`VACUUM INTO '${escapedPath}'`);
    return;
  }

  const db: unknown = adapter.getDatabase();
  const isInTx =
    typeof db === "object" &&
    db !== null &&
    "inTransaction" in db &&
    db.inTransaction === true;

  let journalMode = "delete";
  try {
    const modeResult = await adapter.executeQuery("PRAGMA journal_mode");
    journalMode = rowString(
      modeResult.rows?.[0],
      "journal_mode",
      "delete",
    ).toLowerCase();
  } catch {
    // ignore
  }

  const runVacuumFallback = async (): Promise<void> => {
    if (!isInTx) {
      await unlinkBackupTargetWithSidecars(resolvedPath);
    }
    await adapter.rawQuery(`VACUUM INTO '${escapedPath}'`);
  };

  if (journalMode === "wal" || !isBackupCapableDb(db)) {
    await runVacuumFallback();
    return;
  }

  try {
    await db.backup(resolvedPath);
  } catch (backupErr: unknown) {
    if (
      backupErr instanceof Error &&
      backupErr.message.includes("incompatible source and target databases")
    ) {
      await runVacuumFallback();
      return;
    }
    throw backupErr;
  }
}

async function handleBackup(
  adapter: SqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<unknown> {
  const isCodeMode = context.isCodeMode === true;
  let input;
  try {
    // [INVARIANT] Gate Code Mode container/quote/snake_case heuristics
    // behind context.isCodeMode === true so direct MCP calls validate literally.
    input = isCodeMode
      ? BackupCodeModeValidationSchema.parse(params)
      : BackupValidationSchema.parse(params);
    assertWriteAllowedInContext("sqlite_backup");
  } catch (error: unknown) {
    return { ...formatHandlerError(error), path: "" };
  }

  if (!adapter.isNativeBackend()) {
    return {
      ...backupValidationError(
        "Backup not available: file system access is not supported in WASM mode.",
        input.targetPath,
      ),
      wasmLimitation: true,
    };
  }

  let targetResult: Awaited<ReturnType<typeof validateBackupTarget>>;
  try {
    targetResult = await validateBackupTarget(adapter, input.targetPath);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), path: input.targetPath };
  }
  if (!targetResult.ok) {
    return targetResult.errorResponse;
  }

  const start = Date.now();
  try {
    const progress = buildProgressContext(context);
    await sendProgress(
      progress,
      1,
      2,
      `Creating backup at ${nodePath.basename(targetResult.resolvedPath)}...`,
    );
    await performBackupWrite(
      adapter,
      targetResult.resolvedPath,
      targetResult.escapedPath,
    );
    await sendProgress(progress, 2, 2, "Backup complete");
    const duration = Date.now() - start;

    let sizeBytes: number | undefined;
    try {
      const { stat } = await import("node:fs/promises");
      sizeBytes = (await stat(targetResult.resolvedPath)).size;
    } catch {
      // File size retrieval is best-effort
    }

    return {
      success: true,
      message: `Database backed up to '${input.targetPath}'`,
      path: input.targetPath,
      sizeBytes,
      durationMs: duration,
    };
  } catch (error: unknown) {
    return { ...formatHandlerError(error), path: input.targetPath };
  }
}

/**
 * Backup database
 */
export function createBackupTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_backup",
    description: "Create a backup of the database to a file.",
    group: "admin",
    inputSchema: BackupSchema,
    outputSchema: BackupOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Database Backup"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleBackup(adapter, params, context),
  };
}
