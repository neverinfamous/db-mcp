/**
 * db-mcp — CSV File Path Security Validator
 *
 * Centralizes filesystem boundary, Win32 path safety, symlink rejection,
 * and CSV/TSV extension checks for `sqlite_create_csv_table` and
 * `sqlite_analyze_csv_schema`.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { SqliteAdapter } from "../../../sqlite-adapter.js";
import {
  assertSafeIoPath,
  validateSameDirPath,
} from "../../../../../utils/index.js";
import { getUnsafeWin32PathReason } from "../../../../../utils/validate-path.js";
import { ValidationError } from "../../../../../utils/errors/index.js";
import { getAuthContext } from "../../../../../auth/auth-context.js";

/**
 * Enforce admin/full scope at handler level for defense-in-depth against Code Mode bypass.
 */
export function checkCsvAdminScope(
  errorMsg: string,
): Record<string, unknown> | undefined {
  const authCtx = getAuthContext();
  if (!authCtx?.authenticated) {
    return undefined;
  }
  const scopes = authCtx.scopes;
  if (
    Array.isArray(scopes) &&
    !scopes.includes("admin") &&
    !scopes.includes("full")
  ) {
    return {
      success: false,
      error: errorMsg,
      code: "AUTHORIZATION_ERROR",
      category: "authorization",
      recoverable: false,
    };
  }
  return undefined;
}

const DISALLOWED_CSV_EXTENSIONS = new Set([".db", ".sqlite", ".sqlite3", ".sql"]);

function assertNotSymlink(targetPath: string): void {
  const lstats = fs.lstatSync(targetPath, { throwIfNoEntry: false });
  if (lstats?.isSymbolicLink()) {
    throw new ValidationError(
      "Security: Symbolic links are not permitted for CSV file operations.",
      "SECURITY_ERROR",
    );
  }
}

function validateCsvPathSyntax(rawFilePath: string): void {
  if (rawFilePath.includes("\x00")) {
    throw new ValidationError(
      "Security: path must not contain null bytes.",
      "SECURITY_ERROR",
    );
  }

  if (/^file:/i.test(rawFilePath) || rawFilePath.includes("?")) {
    throw new ValidationError(
      "Security: SQLite URIs and query parameters are not allowed.",
      "SECURITY_ERROR",
    );
  }

  const normalizedSegments = rawFilePath.replace(/\\/g, "/").split("/");
  if (normalizedSegments.some((segment) => segment === "..")) {
    throw new ValidationError(
      "Security: Path traversal (..) detected.",
      "SECURITY_ERROR",
    );
  }

  // Reject UNC and Win32 device namespace paths before path.isAbsolute() so POSIX
  // (where backslashes are not absolute roots) also classifies them as SECURITY_ERROR.
  if (/^(?:\\\\|\/\/)/.test(rawFilePath)) {
    const unsafePrefixReason = getUnsafeWin32PathReason(rawFilePath);
    if (unsafePrefixReason !== undefined) {
      throw new ValidationError(unsafePrefixReason, "SECURITY_ERROR");
    }
  }

  if (!path.isAbsolute(rawFilePath)) {
    const examplePath = path.resolve(rawFilePath);
    throw new ValidationError(
      `Relative path not supported. Please use an absolute path. Example: ${examplePath}`,
      "VALIDATION_ERROR",
      {
        suggestion: `Provide an absolute file path (e.g., '${examplePath}').`,
      },
    );
  }

  const unsafeWin32Reason = getUnsafeWin32PathReason(rawFilePath);
  if (unsafeWin32Reason !== undefined) {
    throw new ValidationError(unsafeWin32Reason, "SECURITY_ERROR");
  }
}

/**
 * Enforce Win32/traversal/URI checks, direct `lstatSync` symlink rejection on
 * unresolved and resolved paths ahead of `realpathSync`/`ALLOWED_IO_ROOTS`,
 * sandbox directory boundaries, and CSV/TSV extension rules.
 */
export function validateCsvFilePathSecurity(
  adapter: SqliteAdapter,
  rawFilePath: string,
): void {
  validateCsvPathSyntax(rawFilePath);

  // Reject symlinks via direct lstatSync BEFORE realpathSync / assertSafeIoPath / validateSameDirPath
  assertNotSymlink(rawFilePath);
  const unresolvedTarget = path.resolve(rawFilePath);
  if (unresolvedTarget !== rawFilePath) {
    assertNotSymlink(unresolvedTarget);
  }

  const allowedIoRoots = adapter.getAllowedIoRoots();
  if (allowedIoRoots !== undefined) {
    assertSafeIoPath(rawFilePath, allowedIoRoots, true);
    try {
      const realTarget = fs.realpathSync(unresolvedTarget);
      if (realTarget !== rawFilePath && realTarget !== unresolvedTarget) {
        assertNotSymlink(realTarget);
      }
    } catch {
      // Non-existent files fail cleanly at FILE_NOT_FOUND after extension/extension checks
    }
  } else {
    const pathCheck = validateSameDirPath(
      rawFilePath,
      adapter.getConfiguredPath(),
    );
    if (!pathCheck.valid) {
      throw new ValidationError(
        pathCheck.error || "Security: Path validation failed",
        "SECURITY_ERROR",
      );
    }
    if (
      pathCheck.resolvedPath !== rawFilePath &&
      pathCheck.resolvedPath !== unresolvedTarget
    ) {
      assertNotSymlink(pathCheck.resolvedPath);
    }
  }

  const ext = path.extname(rawFilePath).toLowerCase();
  if (DISALLOWED_CSV_EXTENSIONS.has(ext)) {
    throw new ValidationError(
      "The specified file is not a CSV or TSV file (expected .csv or .tsv).",
      "INVALID_CSV_FILE",
      {
        suggestion: "Specify a file path ending in .csv or .tsv.",
      },
    );
  }
}
