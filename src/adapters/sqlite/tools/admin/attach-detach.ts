/**
 * Attach and Detach Database Tools
 *
 * Attach external SQLite databases under schema aliases and detach them.
 */

import fs from "node:fs";
import { resolve } from "node:path";
import type { SqliteAdapter } from "../../sqlite-adapter.js";
import type {
  ToolDefinition,
  RequestContext,
} from "../../../../types/index.js";
import { admin, adminFs } from "../../../../utils/annotations.js";
import { assertWriteAllowedInContext } from "../../../../codemode/readonly-context.js";
import {
  validateSameDirPath,
  assertSafeIoPath,
  quoteIdentifier,
} from "../../../../utils/index.js";
import { getUnsafeWin32PathReason } from "../../../../utils/validate-path.js";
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

const ATTACH_ROOTS_SUGGESTION =
  "Check that the target path is within the allowed IO roots.";

function assertNotAttachSymlink(targetPath: string): void {
  const lstats = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (lstats?.isSymbolicLink()) {
    throw new ValidationError(
      `Security: Symbolic links are not permitted for attach operations: ${targetPath}`,
      "SECURITY_ERROR",
      {
        suggestion:
          "Specify a direct SQLite database file path rather than a symbolic link.",
      },
    );
  }
}

function assertAttachPathSyntaxAndSymlinks(rawFilePath: string): string {
  if (rawFilePath.includes("\x00")) {
    throw new ValidationError(
      "Security: path must not contain null bytes.",
      "SECURITY_ERROR",
      { suggestion: ATTACH_ROOTS_SUGGESTION },
    );
  }
  if (/^file:/i.test(rawFilePath) || rawFilePath.includes("?")) {
    throw new ValidationError(
      "Security: SQLite URIs and query parameters are not allowed.",
      "SECURITY_ERROR",
      { suggestion: ATTACH_ROOTS_SUGGESTION },
    );
  }
  const unsafeWin32Reason = getUnsafeWin32PathReason(rawFilePath);
  if (unsafeWin32Reason !== undefined) {
    throw new ValidationError(unsafeWin32Reason, "SECURITY_ERROR", {
      suggestion: ATTACH_ROOTS_SUGGESTION,
    });
  }
  const normalizedSegments = rawFilePath.replace(/\\/g, "/").split("/");
  if (normalizedSegments.some((segment) => segment === "..")) {
    throw new ValidationError(
      "Security: Path traversal (..) detected.",
      "SECURITY_ERROR",
      { suggestion: ATTACH_ROOTS_SUGGESTION },
    );
  }

  // [INVARIANT] Reject symlinks via direct lstatSync on unresolved and resolved
  // paths BEFORE realpathSync / assertSafeIoPath / validateSameDirPath.
  assertNotAttachSymlink(rawFilePath);
  const unresolvedTarget = resolve(rawFilePath);
  if (unresolvedTarget !== rawFilePath) {
    assertNotAttachSymlink(unresolvedTarget);
  }
  return unresolvedTarget;
}

function resolveAttachFilesystemPath(
  adapter: SqliteAdapter,
  rawFilePath: string,
): string {
  const unresolvedTarget = assertAttachPathSyntaxAndSymlinks(rawFilePath);
  const allowedIoRoots = adapter.getAllowedIoRoots();
  let finalResolvedPath: string;
  if (allowedIoRoots !== undefined) {
    assertSafeIoPath(rawFilePath, allowedIoRoots);
    try {
      const realTarget = fs.realpathSync(unresolvedTarget);
      if (realTarget !== rawFilePath && realTarget !== unresolvedTarget) {
        assertNotAttachSymlink(realTarget);
      }
    } catch {
      // Non-existent files fail cleanly at FILE_NOT_FOUND after extension checks
    }
    finalResolvedPath = unresolvedTarget;
  } else {
    // Security: validate filepath is within the same directory as the primary DB
    const pathCheck = validateSameDirPath(
      rawFilePath,
      adapter.getConfiguredPath(),
    );
    if (!pathCheck.valid) {
      throw new ValidationError(pathCheck.error, "SECURITY_ERROR", {
        suggestion: ATTACH_ROOTS_SUGGESTION,
      });
    }
    if (
      pathCheck.resolvedPath !== rawFilePath &&
      pathCheck.resolvedPath !== unresolvedTarget
    ) {
      assertNotAttachSymlink(pathCheck.resolvedPath);
    }
    finalResolvedPath = pathCheck.resolvedPath;
  }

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
  if (!fs.existsSync(finalResolvedPath)) {
    throw new ResourceNotFoundError(
      `Database file not found: ${rawFilePath}`,
      "FILE_NOT_FOUND",
      {
        resourceType: "file",
        resourceName: rawFilePath,
        suggestion:
          "Verify the file path exists and is a valid SQLite database, or use ':memory:' for an in-memory database.",
      },
    );
  }
  const targetStat = fs.statSync(finalResolvedPath, { throwIfNoEntry: false });
  if (targetStat?.isDirectory()) {
    throw new ValidationError(
      `Database path must be a file, not a directory: ${rawFilePath}`,
      "IS_DIRECTORY",
      { suggestion: "Specify a valid SQLite database file path." },
    );
  }
  if (targetStat !== undefined && !targetStat.isFile()) {
    throw new ValidationError(
      `Database path must be a regular file: ${rawFilePath}`,
      "VALIDATION_ERROR",
      { suggestion: "Specify a regular SQLite database file path." },
    );
  }
  return finalResolvedPath;
}

function assertValidAttachAlias(alias: string): void {
  const aliasLower = alias.toLowerCase();
  if (aliasLower === "main" || aliasLower === "temp") {
    throw new ValidationError(
      `Cannot attach using reserved alias '${alias}'`,
      "VALIDATION_ERROR",
      {
        suggestion:
          "Choose a different alias for the attached database (e.g., 'archive')",
      },
    );
  }
}

/**
 * Attach an external database
 */
export function createAttachDatabaseTool(
  adapter: SqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_attach_database",
    description:
      "Attach an external SQLite database file under a schema alias. The filepath must be within the explicitly authorized ALLOWED_IO_ROOTS. Use DETACH DATABASE to remove.",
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
        assertWriteAllowedInContext("sqlite_attach_database", _context.readonly);
        resolvedAlias = input.alias;
        assertValidAttachAlias(input.alias);

        const isEphemeral =
          input.filepath === ":memory:" || input.filepath === "";
        if (!isEphemeral && !adapter.isNativeBackend()) {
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

        const finalResolvedPath = isEphemeral
          ? input.filepath
          : resolveAttachFilesystemPath(adapter, input.filepath);
        const escapedPath = finalResolvedPath.replace(/'/g, "''");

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
        assertWriteAllowedInContext("sqlite_detach_database", _context.readonly);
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
