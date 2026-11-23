/**
 * Verification and Index Tools
 *
 * Backup verification and index statistics.
 */

import fs from "node:fs";
import nodePath from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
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
  runAttachedIntegrityCheck,
} from "./backup/attached-check.js";

export { createIndexStatsTool } from "./index-stats.js";

function isSameResolvedFilePath(a: string, b: string): boolean {
  return process.platform === "win32"
    ? a.toLowerCase() === b.toLowerCase()
    : a === b;
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return targetPath;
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
    handler: async (params: unknown, context: RequestContext) => {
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

        let escapedPath: string;
        let resolvedPath: string;
        let fileStat: fs.Stats | undefined;
        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (allowedIoRoots !== undefined) {
          try {
            assertSafeIoPath(input.backupPath, allowedIoRoots);
            resolvedPath = nodePath.resolve(input.backupPath);
            if (!fs.existsSync(resolvedPath)) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Backup file not found: ${input.backupPath}`,
                    "FILE_NOT_FOUND",
                  ),
                ),
                backupPath: input.backupPath,
              };
            }
            fileStat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
            if (fileStat?.isDirectory()) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    `Backup path must be a file, not a directory: ${input.backupPath}`,
                    "FILE_NOT_FOUND",
                  ),
                ),
                backupPath: input.backupPath,
              };
            }
            escapedPath = resolvedPath.replace(/'/g, "''");
          } catch (error: unknown) {
            return {
              ...formatHandlerError(
                new PermissionError(
                  error instanceof Error ? error.message : "Security error",
                  "SECURITY_ERROR",
                ),
              ),
              backupPath: input.backupPath,
            };
          }
        } else {
          // Pre-validate file exists (ATTACH silently creates empty DB for nonexistent files)
          const unresolvedTarget = nodePath.resolve(input.backupPath);

          // Security: validate backupPath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.backupPath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            return {
              ...formatHandlerError(
                new PermissionError(pathCheck.error, "SECURITY_ERROR"),
              ),
              backupPath: input.backupPath,
            };
          }

          const rawLstats = fs.lstatSync(unresolvedTarget, {
            throwIfNoEntry: false,
          });
          const realLstats = fs.lstatSync(pathCheck.resolvedPath, {
            throwIfNoEntry: false,
          });
          if (rawLstats?.isSymbolicLink() || realLstats?.isSymbolicLink()) {
            return {
              ...formatHandlerError(
                new PermissionError(
                  "Security error: Symbolic links are not permitted as backup paths.",
                  "SECURITY_ERROR",
                ),
              ),
              backupPath: input.backupPath,
            };
          }

          resolvedPath = pathCheck.resolvedPath;

          if (!fs.existsSync(resolvedPath)) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Backup file not found: ${input.backupPath}`,
                  "FILE_NOT_FOUND",
                ),
              ),
              backupPath: input.backupPath,
            };
          }

          fileStat = fs.statSync(resolvedPath, { throwIfNoEntry: false });
          if (fileStat?.isDirectory()) {
            return {
              ...formatHandlerError(
                new ValidationError(
                  `Backup path must be a file, not a directory: ${input.backupPath}`,
                  "FILE_NOT_FOUND",
                ),
              ),
              backupPath: input.backupPath,
            };
          }

          escapedPath = resolvedPath.replace(/'/g, "''");
        }

        const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
        const isSamePath =
          isSameResolvedFilePath(resolvedPath, configuredPath) ||
          isSameResolvedFilePath(
            safeRealpath(resolvedPath),
            safeRealpath(configuredPath),
          );

        if (isSamePath) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Cannot verify the currently active database file as a backup. Use sqlite_integrity_check instead.",
                "INVALID_SOURCE",
              ),
            ),
            backupPath: input.backupPath,
          };
        }

        assertNoActiveTransaction(adapter, "verify");

        if (fileStat?.size === 0) {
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

        const alias = `backup_verify_${crypto.randomUUID().replace(/-/g, "")}`;

        // Attach backup database temporarily
        try {
          await adapter.rawQuery(
            `ATTACH DATABASE '${escapedPath}' AS ${alias}`,
          );
        } catch (error: unknown) {
          return {
            ...formatHandlerError(
              new ValidationError(
                error instanceof Error ? error.message : String(error),
                "ATTACH_FAILED",
              ),
            ),
            backupPath: input.backupPath,
          };
        }

        try {
          // Get page info (guard against corrupt page 1 throwing before integrity_check)
          let pageCount = 0;
          let pageSize = 0;
          try {
            const pageCountResult = await adapter.executeQuery(
              `PRAGMA ${alias}.page_count`,
            );
            const pageSizeResult = await adapter.executeQuery(
              `PRAGMA ${alias}.page_size`,
            );
            pageCount = rowNumber(pageCountResult.rows?.[0], "page_count");
            pageSize = rowNumber(pageSizeResult.rows?.[0], "page_size");
          } catch {
            // Corrupt page 1 or unreadable header; integrity_check below will capture the error
          }

          const { isOk, messages } = await runAttachedIntegrityCheck(
            adapter,
            alias,
            10,
          );

          return {
            success: true,
            valid: isOk,
            pageCount,
            pageSize,
            integrity: isOk ? "ok" : "errors_found",
            messages: isOk ? undefined : messages,
            backupPath: input.backupPath,
          };
        } finally {
          // Always detach; swallow errors to avoid overriding verification result
          try {
            await adapter.rawQuery(`DETACH DATABASE ${alias}`);
          } catch {
            // Intentionally ignore detach errors
          }
        }
      } catch (error: unknown) {
        return { ...formatHandlerError(error), backupPath: input.backupPath };
      }
    },
  };
}
