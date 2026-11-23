/**
 * Attach and Detach Database Tools
 *
 * Attach external SQLite databases under schema aliases and detach them.
 */

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin, adminFs } from "../../../../utils/annotations.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteIdentifier,
} from "../../../../utils/index.js";
import {
  formatHandlerError,
  ValidationError,
  ResourceNotFoundError,
} from "../../../../utils/errors/index.js";
import {
  AttachDatabaseCodeModeValidationSchema,
  AttachDatabaseOutputSchema,
  AttachDatabaseSchema,
  AttachDatabaseValidationSchema,
  DetachDatabaseCodeModeValidationSchema,
  DetachDatabaseOutputSchema,
  DetachDatabaseSchema,
  DetachDatabaseValidationSchema,
} from "../../schemas/admin.js";
import { enrichAdminResourceError } from "./helpers.js";

/**
 * Attach an external database
 */
export function createAttachDatabaseTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_attach_database",
    description:
      "Attach an external SQLite database file under a schema alias. The filepath must be within the explicitly authorized ALLOWED_IO_ROOTS, or in the same directory as the primary database if no roots are configured. Use DETACH DATABASE to remove.",
    group: "admin",
    inputSchema: AttachDatabaseSchema,
    outputSchema: AttachDatabaseOutputSchema,
    requiredScopes: ["admin"],
    annotations: adminFs("Attach Database"),
    handler: async (_params: unknown, _context: RequestContext) => {
      const isCodeMode = _context.isCodeMode === true;
      let resolvedAlias: string | undefined;
      try {
        // [INVARIANT] Gate Code Mode container/quote/case/blank-canonical
        // heuristics behind context.isCodeMode === true so direct MCP calls
        // validate literally.
        const input = isCodeMode
          ? AttachDatabaseCodeModeValidationSchema.parse(_params)
          : AttachDatabaseValidationSchema.parse(_params);
        resolvedAlias = input.alias;

        // Prevent attaching as 'main' or 'temp'
        const aliasLower = input.alias.toLowerCase();
        if (aliasLower === "main" || aliasLower === "temp") {
          throw new ValidationError(
            `Cannot attach using reserved alias '${input.alias}'`,
            "VALIDATION_ERROR",
            {
              suggestion:
                "Choose a different alias for the attached database (e.g., 'archive')",
            },
          );
        }

        let escapedPath: string;
        let finalResolvedPath: string;
        const allowedIoRoots = adapter.getAllowedIoRoots();

        if (
          input.filepath !== ":memory:" &&
          input.filepath !== "" &&
          !adapter.isNativeBackend()
        ) {
          return {
            ...formatHandlerError(
              new ValidationError(
                "Attach external database not available: file system access is not supported in WASM mode.",
                "VALIDATION_ERROR",
                {
                  suggestion:
                    "You can only attach in-memory or temporary databases (filepath=':memory:' or filepath='') in WASM mode.",
                },
              ),
            ),
            success: false,
            wasmLimitation: true,
          };
        }

        if (input.filepath === ":memory:" || input.filepath === "") {
          escapedPath = input.filepath;
          finalResolvedPath = input.filepath;
        } else if (allowedIoRoots !== undefined) {
          assertSafeIoPath(input.filepath, allowedIoRoots);
          const resolvedPath = resolve(input.filepath);
          escapedPath = resolvedPath.replace(/'/g, "''");
          finalResolvedPath = resolvedPath;
        } else {
          // Security: validate filepath is within the same directory as the primary DB
          const pathCheck = validateSameDirPath(
            input.filepath,
            adapter.getConfiguredPath(),
          );
          if (!pathCheck.valid) {
            throw new ValidationError(
              pathCheck.error,
              "SECURITY_ERROR",
              {
                suggestion:
                  "Check that the target path is within the allowed IO roots.",
              },
            );
          }

          escapedPath = pathCheck.resolvedPath.replace(/'/g, "''");
          finalResolvedPath = pathCheck.resolvedPath;
        }

        if (input.filepath !== ":memory:" && input.filepath !== "") {
          if (/\.(sql|csv|tsv)$/i.test(finalResolvedPath)) {
            throw new ValidationError(
              "The specified file is not a valid SQLite database (expected .db, .sqlite, or .sqlite3).",
              "INVALID_DATABASE_FILE",
              {
                suggestion:
                  "Ensure the file path points to a valid SQLite database (.db, .sqlite, .sqlite3), or use sqlite_create_csv_table for CSV files.",
              },
            );
          }
          // Pre-validate file exists (ATTACH silently creates an empty DB file on disk for nonexistent paths)
          if (!existsSync(finalResolvedPath)) {
            throw new ResourceNotFoundError(
              `Database file not found: ${input.filepath}`,
              "FILE_NOT_FOUND",
              {
                resourceType: "file",
                resourceName: input.filepath,
                suggestion:
                  "Verify the file path exists and is a valid SQLite database, or use ':memory:' for an in-memory database.",
              },
            );
          }
          if (
            statSync(finalResolvedPath, { throwIfNoEntry: false })?.isDirectory()
          ) {
            throw new ValidationError(
              `Database path must be a file, not a directory: ${input.filepath}`,
              "IS_DIRECTORY",
              {
                suggestion: "Specify a valid SQLite database file path.",
              },
            );
          }
        }
        await adapter.rawQuery(
          `ATTACH DATABASE '${escapedPath}' AS ${quoteIdentifier(input.alias)}`,
        );

        return {
          success: true,
          message: `Database attached as '${input.alias}'`,
          alias: input.alias,
          filepath: finalResolvedPath,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(
          response,
          resolvedAlias !== undefined ? { alias: resolvedAlias } : _params,
        );
        return response;
      }
    },
  };
}

/**
 * Detach an attached database
 */
export function createDetachDatabaseTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_detach_database",
    description:
      "Detach a previously attached database by its schema alias. Cannot detach 'main' or 'temp'.",
    group: "admin",
    inputSchema: DetachDatabaseSchema,
    outputSchema: DetachDatabaseOutputSchema,
    requiredScopes: ["admin"],
    annotations: admin("Detach Database"),
    handler: async (_params: unknown, _context: RequestContext) => {
      const isCodeMode = _context.isCodeMode === true;
      let resolvedAlias: string | undefined;
      try {
        // [INVARIANT] Gate Code Mode container/quote/shared-filepath/blank-canonical
        // heuristics behind context.isCodeMode === true so direct MCP calls
        // validate literally.
        const input = isCodeMode
          ? DetachDatabaseCodeModeValidationSchema.parse(_params)
          : DetachDatabaseValidationSchema.parse(_params);
        resolvedAlias = input.alias;

        const aliasLower = input.alias.toLowerCase();
        if (aliasLower === "main" || aliasLower === "temp") {
          throw new ValidationError(
            `Cannot detach reserved schema '${input.alias}'`,
            "VALIDATION_ERROR",
            { suggestion: "The 'main' and 'temp' schemas cannot be detached." },
          );
        }

        await adapter.rawQuery(
          `DETACH DATABASE ${quoteIdentifier(input.alias)}`,
        );

        return {
          success: true,
          message: `Database '${input.alias}' detached`,
          alias: input.alias,
        };
      } catch (error: unknown) {
        const response = formatHandlerError(error);
        enrichAdminResourceError(
          response,
          resolvedAlias !== undefined ? { alias: resolvedAlias } : _params,
        );
        return response;
      }
    },
  };
}
