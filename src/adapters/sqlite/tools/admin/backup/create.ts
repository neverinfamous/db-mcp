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
import { resolveSafeOutputPath } from "./vacuum-into.js";

export { resolveSafeOutputPath, createVacuumIntoTool } from "./vacuum-into.js";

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
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode container/quote/snake_case heuristics
        // behind context.isCodeMode === true so direct MCP calls validate literally.
        input = isCodeMode
          ? BackupCodeModeValidationSchema.parse(params)
          : BackupValidationSchema.parse(params);
      } catch (error: unknown) {
        return { ...formatHandlerError(error), path: "" };
      }

      if (!adapter.isNativeBackend()) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Backup not available: file system access is not supported in WASM mode.",
            ),
          ),
          wasmLimitation: true,
          path: input.targetPath,
        };
      }

      const pathOutcome = resolveSafeOutputPath(adapter, input.targetPath);
      if ("error" in pathOutcome) {
        return {
          ...pathOutcome.error,
          path: input.targetPath,
        };
      }
      const { resolvedPath } = pathOutcome;

      const configuredPath = nodePath.resolve(adapter.getConfiguredPath());
      const isSamePath =
        process.platform === "win32"
          ? resolvedPath.toLowerCase() === configuredPath.toLowerCase()
          : resolvedPath === configuredPath;
      if (isSamePath) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Cannot backup to the currently active database file.",
            ),
          ),
          path: input.targetPath,
        };
      }

      if (/\.(sql|csv|tsv)$/i.test(resolvedPath)) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Target file must be a SQLite database file (.db, .sqlite, or .sqlite3).",
              "INVALID_DATABASE_FILE",
              {
                suggestion:
                  "Specify a target path ending in .db, .sqlite, or .sqlite3, or use sqlite_dump for SQL text exports.",
              },
            ),
          ),
          path: input.targetPath,
        };
      }

      try {
        const dbListResult = await adapter.executeQuery("PRAGMA database_list");
        for (const row of dbListResult.rows ?? []) {
          const attachedFile = rowString(row, "file");
          if (attachedFile) {
            const resolvedAttached = nodePath.resolve(attachedFile);
            const matchesAttached =
              process.platform === "win32"
                ? resolvedPath.toLowerCase() === resolvedAttached.toLowerCase()
                : resolvedPath === resolvedAttached;
            if (matchesAttached) {
              return {
                ...formatHandlerError(
                  new ValidationError(
                    "Cannot backup to a currently attached database file. Detach it first or specify a different target path.",
                  ),
                ),
                path: input.targetPath,
              };
            }
          }
        }
      } catch {
        // Ignore if PRAGMA database_list is unavailable
      }

      try {
        const fs = await import("node:fs/promises");

        const dir = nodePath.dirname(resolvedPath);
        try {
          const dirStats = await fs.stat(dir);
          if (!dirStats.isDirectory()) {
            throw new Error("Parent is not a directory");
          }
        } catch {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Target parent directory does not exist",
                "DIRECTORY_NOT_FOUND",
                {
                  suggestion:
                    "Create the target directory before initiating the backup.",
                },
              ),
            ),
            path: input.targetPath,
          };
        }

        const stats = await fs.stat(resolvedPath);
        if (stats.isDirectory()) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Target path is a directory. Backup requires a file path.",
                "IS_DIRECTORY",
              ),
            ),
            path: input.targetPath,
          };
        }
      } catch (e: unknown) {
        const errCode = e instanceof Error && "code" in e ? e.code : undefined;
        if (e instanceof Error && errCode !== "ENOENT") {
          return {
            ...formatHandlerError(e),
            path: input.targetPath,
          };
        }
      }

      const escapedPath = resolvedPath.replace(/'/g, "''");

      const start = Date.now();
      try {
        const progress = buildProgressContext(context);
        await sendProgress(
          progress,
          1,
          2,
          `Creating backup at ${nodePath.basename(resolvedPath)}...`,
        );

        const unlinkBackupTargetWithSidecars = async (): Promise<void> => {
          const fs = await import("node:fs/promises");
          for (const candidate of [
            resolvedPath,
            `${resolvedPath}-wal`,
            `${resolvedPath}-shm`,
          ]) {
            try {
              await fs.unlink(candidate);
            } catch (e: unknown) {
              if (
                e instanceof Error &&
                (e as NodeJS.ErrnoException).code !== "ENOENT"
              ) {
                throw e;
              }
            }
          }
        };

        // Use better-sqlite3's native online backup if available
        if (
          "getDatabase" in adapter &&
          typeof adapter.getDatabase === "function"
        ) {
          const db = adapter.getDatabase();
          const isInTx =
            typeof db === "object" &&
            db !== null &&
            "inTransaction" in db &&
            db.inTransaction === true;

          let journalMode = "delete";
          try {
            const modeResult = await adapter.executeQuery(
              "PRAGMA journal_mode",
            );
            journalMode = rowString(
              modeResult.rows?.[0],
              "journal_mode",
              "delete",
            ).toLowerCase();
          } catch {
            // ignore
          }

          if (journalMode === "wal") {
            if (!isInTx) {
              await unlinkBackupTargetWithSidecars();
            }
            const sql = `VACUUM INTO '${escapedPath}'`;
            await adapter.rawQuery(sql);
          } else {
            if (
              typeof db === "object" &&
              db !== null &&
              "backup" in db &&
              typeof db.backup === "function"
            ) {
              const backupFn = (
                db.backup as (path: string) => Promise<void>
              ).bind(db);
              try {
                await backupFn(resolvedPath);
              } catch (backupErr: unknown) {
                if (
                  backupErr instanceof Error &&
                  backupErr.message.includes(
                    "incompatible source and target databases",
                  )
                ) {
                  if (!isInTx) {
                    await unlinkBackupTargetWithSidecars();
                  }
                  const sql = `VACUUM INTO '${escapedPath}'`;
                  await adapter.rawQuery(sql);
                } else {
                  throw backupErr;
                }
              }
            } else {
              if (!isInTx) {
                await unlinkBackupTargetWithSidecars();
              }
              const sql = `VACUUM INTO '${escapedPath}'`;
              await adapter.rawQuery(sql);
            }
          }
        } else {
          await unlinkBackupTargetWithSidecars();
          const sql = `VACUUM INTO '${escapedPath}'`;
          await adapter.rawQuery(sql);
        }

        await sendProgress(progress, 2, 2, "Backup complete");
        const duration = Date.now() - start;

        // Try to get file size
        let sizeBytes: number | undefined;
        try {
          const { stat } = await import("node:fs/promises");
          const stats = await stat(resolvedPath);
          sizeBytes = stats.size;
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
    },
  };
}
