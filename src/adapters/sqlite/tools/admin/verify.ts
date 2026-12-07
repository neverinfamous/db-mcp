/**
 * Verification and Index Tools
 *
 * Backup verification and index statistics.
 */

import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type { Database as BetterSqliteDb } from "better-sqlite3";
import { isBetterSqliteDb } from "../../../../utils/sqlite-handle.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { adminFs } from "../../../../utils/annotations.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  PermissionError,
} from "../../../../utils/errors/index.js";
import { rowNumber } from "../../../../utils/row-accessors.js";
import {
  VerifyBackupCodeModeValidationSchema,
  VerifyBackupOutputSchema,
  VerifyBackupSchema,
  VerifyBackupValidationSchema,
} from "../../schemas/admin.js";
import {
  assertNoActiveTransaction,
  runAttachedForeignKeyCheck,
  runAttachedIntegrityCheck,
} from "./backup/attached-check.js";
import {
  isSameFileOrRealpath,
  assertPathNotSameAsAttachedDbs,
} from "./backup/restore-helpers.js";

export { createIndexStatsTool } from "./index-stats.js";

type VerifyPathResolution =
  | {
      ok: true;
      escapedPath: string;
      resolvedPath: string;
      fileStat: fs.Stats | undefined;
    }
  | { ok: false; errorResponse: Record<string, unknown> };

function validateVerifyFileStats(
  resolvedPath: string,
  backupPath: string,
): { ok: true; fileStat: fs.Stats | undefined } | { ok: false; errorResponse: Record<string, unknown> } {
  // [INVARIANT] Single-shot pre-flight checks keep sync `node:fs` (`existsSync`/`statSync`)
  // because `verify.test.ts` mocks `fs.existsSync`/`fs.statSync` directly.
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(`Backup file not found: ${backupPath}`, "FILE_NOT_FOUND"),
        ),
        backupPath,
      },
    };
  }
  const fileStat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
  if (!fileStat) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(`Backup file not found: ${backupPath}`, "FILE_NOT_FOUND"),
        ),
        backupPath,
      },
    };
  }
  if (fileStat.isDirectory()) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(
            `Backup path must be a file, not a directory: ${backupPath}`,
            "FILE_NOT_FOUND",
          ),
        ),
        backupPath,
      },
    };
  }
  if (!fileStat.isFile()) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(
            `Backup path must be a regular file: ${backupPath}`,
            "VALIDATION_ERROR",
          ),
        ),
        backupPath,
      },
    };
  }
  return { ok: true, fileStat };
}

function resolveVerifyAllowedPath(
  adapter: SqliteAdapter,
  backupPath: string,
): { ok: true; resolvedPath: string } | { ok: false; errorResponse: Record<string, unknown> } {
  const allowedIoRoots = adapter.getAllowedIoRoots();
  if (allowedIoRoots !== undefined) {
    try {
      assertSafeIoPath(backupPath, allowedIoRoots);
      return { ok: true, resolvedPath: nodePath.resolve(backupPath) };
    } catch (error: unknown) {
      return {
        ok: false,
        errorResponse: {
          ...formatHandlerError(
            new PermissionError(
              error instanceof Error ? error.message : "Security error",
              "SECURITY_ERROR",
            ),
          ),
          backupPath,
        },
      };
    }
  }

  const unresolvedTarget = nodePath.resolve(backupPath);
  const pathCheck = validateSameDirPath(backupPath, adapter.getConfiguredPath());
  if (!pathCheck.valid) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(new PermissionError(pathCheck.error, "SECURITY_ERROR")),
        backupPath,
      },
    };
  }
  // [INVARIANT] Live `fs.lstatSync` is contractually asserted by restore-verify hardening tests.
  const rawLstats = fs.lstatSync(unresolvedTarget, { throwIfNoEntry: false });
  const realLstats = fs.lstatSync(pathCheck.resolvedPath, {
    throwIfNoEntry: false,
  });
  if (rawLstats?.isSymbolicLink() || realLstats?.isSymbolicLink()) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new PermissionError(
            "Security error: Symbolic links are not permitted as backup paths.",
            "SECURITY_ERROR",
          ),
        ),
        backupPath,
      },
    };
  }
  return { ok: true, resolvedPath: pathCheck.resolvedPath };
}

function resolveVerifyBackupPath(
  adapter: SqliteAdapter,
  backupPath: string,
): VerifyPathResolution {
  const allowedCheck = resolveVerifyAllowedPath(adapter, backupPath);
  if (!allowedCheck.ok) {
    return allowedCheck;
  }
  const { resolvedPath } = allowedCheck;

  const statCheck = validateVerifyFileStats(resolvedPath, backupPath);
  if (!statCheck.ok) {
    return statCheck;
  }

  const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
  if (isSameFileOrRealpath(resolvedPath, configuredPath)) {
    return {
      ok: false,
      errorResponse: {
        ...formatHandlerError(
          new ValidationError(
            "Cannot verify the currently active database file as a backup. Use sqlite_integrity_check instead.",
            "INVALID_SOURCE",
          ),
        ),
        backupPath,
      },
    };
  }

  return {
    ok: true,
    escapedPath: resolvedPath.replace(/'/g, "''"),
    resolvedPath,
    fileStat: statCheck.fileStat,
  };
}

interface NativeBackedAdapter {
  isNativeBackend: () => boolean;
  getDatabase: () => unknown;
}

function isNativeBackedAdapter(
  adapter: SqliteAdapter,
): adapter is SqliteAdapter & NativeBackedAdapter {
  return (
    "isNativeBackend" in adapter &&
    typeof adapter.isNativeBackend === "function" &&
    "getDatabase" in adapter &&
    typeof adapter.getDatabase === "function"
  );
}

function getNativePragmaDb(adapter: SqliteAdapter): BetterSqliteDb | null {
  if (!isNativeBackedAdapter(adapter) || !adapter.isNativeBackend()) {
    return null;
  }
  const db: unknown = adapter.getDatabase();
  return isBetterSqliteDb(db) ? db : null;
}

async function attachAndVerifyBackup(
  adapter: SqliteAdapter,
  backupPath: string,
  escapedPath: string,
): Promise<unknown> {
  const alias = `backup_verify_${crypto.randomUUID().replace(/-/g, "")}`;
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

  let attached = false;
  try {
    try {
      await adapter.rawQuery(`ATTACH DATABASE '${escapedPath}' AS ${alias}`);
      attached = true;
    } catch (error: unknown) {
      return {
        ...formatHandlerError(
          new ValidationError(
            error instanceof Error ? error.message : String(error),
            "ATTACH_FAILED",
          ),
        ),
        backupPath,
      };
    }

    let pageCount = 0;
    let pageSize = 0;
    try {
      const pageCountResult = await adapter.executeQuery(`PRAGMA ${alias}.page_count`);
      const pageSizeResult = await adapter.executeQuery(`PRAGMA ${alias}.page_size`);
      pageCount = rowNumber(pageCountResult.rows?.[0], "page_count");
      pageSize = rowNumber(pageSizeResult.rows?.[0], "page_size");
    } catch {
      // Corrupt page 1 or unreadable header; integrity_check below will capture the error
    }

    const { isOk, messages } = await runAttachedIntegrityCheck(adapter, alias, 10);
    const fkMessages = await runAttachedForeignKeyCheck(adapter, alias, 10);
    const allOk = isOk && fkMessages.length === 0;
    const combinedMessages = [...(isOk ? [] : messages), ...fkMessages];
    return {
      success: true,
      valid: allOk,
      pageCount,
      pageSize,
      integrity: allOk ? "ok" : "errors_found",
      messages: allOk ? undefined : combinedMessages,
      backupPath,
    };
  } finally {
    if (attached) {
      try {
        await adapter.rawQuery(`DETACH DATABASE ${alias}`);
      } catch {
        // Intentionally ignore detach errors
      }
    }
    if (nativeDb !== null && previousTrustedSchema === 1) {
      try {
        nativeDb.pragma("trusted_schema = ON");
      } catch {
        // Best-effort restore
      }
    }
  }
}

async function handleVerifyBackup(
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
      ? VerifyBackupCodeModeValidationSchema.parse(params)
      : VerifyBackupValidationSchema.parse(params);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), backupPath: "" };
  }

  try {
    // WASM mode: backup/restore/verify are not available since file system
    // ATTACH succeeds silently in WASM (creates empty DB), giving false positives.
    if (!adapter.isNativeBackend()) {
      return {
        ...formatHandlerError(
          new ValidationError(
            "Verify backup not available: file system access is not supported in WASM mode.",
          ),
        ),
        wasmLimitation: true,
        backupPath: input.backupPath,
      };
    }

    const resolved = resolveVerifyBackupPath(adapter, input.backupPath);
    if (!resolved.ok) {
      return resolved.errorResponse;
    }

    assertNoActiveTransaction(adapter, "verify");
    await assertPathNotSameAsAttachedDbs(
      adapter,
      resolved.resolvedPath,
      "Cannot verify the currently active database file as a backup. Use sqlite_integrity_check instead.",
    );

    if (resolved.fileStat?.size === 0) {
      return {
        success: true,
        valid: false,
        pageCount: 0,
        pageSize: 0,
        integrity: "errors_found" as const,
        messages: ["Backup database file is empty (0 bytes)"],
        backupPath: input.backupPath,
      };
    }

    return await attachAndVerifyBackup(adapter, input.backupPath, resolved.escapedPath);
  } catch (error: unknown) {
    return { ...formatHandlerError(error), backupPath: input.backupPath };
  }
}

export function createVerifyBackupTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_verify_backup",
    description: "Verify a backup file's integrity without restoring it.",
    group: "admin",
    inputSchema: VerifyBackupSchema,
    outputSchema: VerifyBackupOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Verify Backup"),
    handler: (params: unknown, context: RequestContext): Promise<unknown> =>
      handleVerifyBackup(adapter, params, context),
  };
}
