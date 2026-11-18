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
  PermissionError,
} from "../../../../../utils/errors/index.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../../../utils/index.js";
import {
  VacuumIntoCopyCodeModeValidationSchema,
  VacuumIntoCopySchema,
  VacuumIntoCopyValidationSchema,
  VacuumIntoCopyOutputSchema,
} from "../../../schemas/admin.js";
import { rowString } from "../../../../../utils/row-accessors.js";

export function resolveSafeOutputPath(
  adapter: SqliteAdapter,
  targetPath: string,
): { resolvedPath: string } | { error: ReturnType<typeof formatHandlerError> } {
  const allowedIoRoots = adapter.getAllowedIoRoots();
  if (allowedIoRoots !== undefined) {
    try {
      assertSafeIoPath(targetPath, allowedIoRoots);
      return { resolvedPath: nodePath.resolve(targetPath) };
    } catch (error: unknown) {
      return {
        error: formatHandlerError(
          new PermissionError(
            error instanceof Error ? error.message : "Security error",
            "SECURITY_ERROR",
          ),
        ),
      };
    }
  }
  const pathCheck = validateSameDirPath(
    targetPath,
    adapter.getConfiguredPath(),
  );
  if (!pathCheck.valid) {
    return {
      error: formatHandlerError(
        new PermissionError(pathCheck.error, "SECURITY_ERROR"),
      ),
    };
  }
  return { resolvedPath: pathCheck.resolvedPath };
}

/**
 * VACUUM INTO — create a compacted copy of the database
 */
export function createVacuumIntoTool(adapter: SqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_vacuum_into",
    description:
      "Create a compacted, defragmented copy of the database at the specified path using VACUUM INTO. Does not modify the original database. The output path must be within the same directory as the primary database.",
    group: "admin",
    inputSchema: VacuumIntoCopySchema,
    outputSchema: VacuumIntoCopyOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("VACUUM INTO"),
    handler: async (params: unknown, context: RequestContext) => {
      const isCodeMode = context.isCodeMode === true;
      let input;
      try {
        // [INVARIANT] Gate Code Mode container/quote/snake_case/blank-canonical
        // heuristics behind context.isCodeMode === true so direct MCP calls
        // validate literally.
        input = isCodeMode
          ? VacuumIntoCopyCodeModeValidationSchema.parse(params)
          : VacuumIntoCopyValidationSchema.parse(params);
      } catch (error: unknown) {
        return formatHandlerError(error);
      }

      if (!adapter.isNativeBackend()) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "VACUUM INTO is not available in WASM mode (no file system access).",
            ),
          ),
          success: false,
          wasmLimitation: true,
          outputPath: input.outputPath,
        };
      }

      const pathOutcome = resolveSafeOutputPath(adapter, input.outputPath);
      if ("error" in pathOutcome) {
        return {
          ...pathOutcome.error,
          outputPath: input.outputPath,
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
              "Cannot vacuum into the currently active database file.",
            ),
          ),
          outputPath: input.outputPath,
        };
      }

      if (/\.(sql|csv|tsv)$/i.test(resolvedPath)) {
        return {
          ...formatHandlerError(
            new ValidationError(
              "Output file must be a SQLite database file (.db, .sqlite, or .sqlite3).",
              "INVALID_DATABASE_FILE",
              {
                suggestion:
                  "Specify an output path ending in .db, .sqlite, or .sqlite3, or use sqlite_dump for SQL text exports.",
              },
            ),
          ),
          outputPath: input.outputPath,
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
                    "Cannot vacuum into a currently attached database file. Detach it first or specify a different output path.",
                  ),
                ),
                outputPath: input.outputPath,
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
                    "Create the target directory before initiating VACUUM INTO.",
                },
              ),
            ),
            outputPath: input.outputPath,
          };
        }

        const stats = await fs.stat(resolvedPath);
        if (stats.isDirectory()) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Output path is a directory. VACUUM INTO requires a file path.",
              ),
            ),
            outputPath: input.outputPath,
          };
        }
        return {
          ...formatHandlerError(
            new ValidationError(
              "Output file already exists",
              "FILE_ALREADY_EXISTS",
              {
                suggestion:
                  "The specified output file already exists. Specify a different file path or remove the existing file.",
              },
            ),
          ),
          outputPath: input.outputPath,
        };
      } catch (e: unknown) {
        if (
          e instanceof Error &&
          (e as NodeJS.ErrnoException).code !== "ENOENT"
        ) {
          return {
            ...formatHandlerError(e),
            outputPath: input.outputPath,
          };
        }
      }

      const escapedPath = resolvedPath.replace(/'/g, "''");

      let cleanSchema: string | undefined;
      if (input.schema !== undefined) {
        const rawTrimmed = input.schema.trim();
        cleanSchema = unquoteIdentifier(rawTrimmed).trim();
        if (cleanSchema === rawTrimmed && rawTrimmed.includes(".")) {
          return {
            ...formatHandlerError(
              new ValidationError(
                `Invalid schema identifier '${input.schema}': unquoted dot is not allowed.`,
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Specify a valid schema name (e.g., 'main' or an attached database name).",
                },
              ),
            ),
            outputPath: input.outputPath,
          };
        }
        try {
          quoteSingleIdentifier(cleanSchema);
        } catch (e: unknown) {
          return {
            ...formatHandlerError(
              e instanceof ValidationError
                ? e
                : new ValidationError(
                    e instanceof Error ? e.message : String(e),
                    "VALIDATION_ERROR",
                    {
                      suggestion:
                        "Specify a valid schema name (e.g., 'main' or an attached database name).",
                    },
                  ),
            ),
            outputPath: input.outputPath,
          };
        }
        if (cleanSchema.toLowerCase() === "temp") {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Cannot vacuum the temp database.",
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "Vacuum the main database or an attached database instead.",
                },
              ),
            ),
            outputPath: input.outputPath,
          };
        }
      }

      const start = Date.now();
      try {
        const targetSchema =
          cleanSchema !== undefined
            ? `${quoteSingleIdentifier(cleanSchema)} `
            : "";
        const sql = `VACUUM ${targetSchema}INTO '${escapedPath}'`;
        await adapter.rawQuery(sql);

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
          message: `Database compacted to '${input.outputPath}'`,
          outputPath: input.outputPath,
          sizeBytes,
          durationMs: duration,
        };
      } catch (error: unknown) {
        try {
          const fs = await import("node:fs/promises");
          await fs.unlink(resolvedPath);
        } catch {
          // Ignore if no partial file was created
        }
        const formatted = formatHandlerError(error);
        if (formatted.category === "resource" && cleanSchema !== undefined) {
          formatted.details = {
            ...formatted.details,
            resourceName: cleanSchema,
          };
        }
        return {
          ...formatted,
          outputPath: input.outputPath,
        };
      }
    },
  };
}
