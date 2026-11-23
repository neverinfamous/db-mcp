/**
 * db-mcp — Path Validation Utility
 *
 * Shared validation for filesystem-sensitive tools that restrict
 * target paths to the same directory as the primary database.
 *
 * Extracted from duplicated inline implementations in:
 *   - sqlite_attach_database (pragma.ts)
 *   - sqlite_vacuum_into (create.ts)
 *   - sqlite_dump (dump.ts)
 */

import { resolve, dirname, normalize, basename, relative } from "node:path";
import { realpathSync } from "node:fs";

/**
 * Result of path validation — structured to match the
 * `{ success: false, error, code }` pattern used by tool handlers.
 */
export type PathValidationResult =
  | { valid: true; resolvedPath: string }
  | { valid: false; error: string; dbDir: string };

/**
 * Reject Win32 device namespace (`\\.\`, `\\?\`), UNC (`\\server\share`),
 * and Alternate Data Stream (`file.db:stream`) syntax outside an optional
 * leading Windows drive prefix (`C:`).
 */
export function getUnsafeWin32PathReason(
  targetPath: string,
): string | undefined {
  if (/^(?:\\\\|\/\/)[.?](?:\\|\/)/.test(targetPath)) {
    return "Security: Win32 device paths are not allowed.";
  }
  if (targetPath.startsWith("\\\\") || targetPath.startsWith("//")) {
    return "Security: Win32 UNC paths are not allowed.";
  }
  const afterDrive = /^[A-Za-z]:/.test(targetPath)
    ? targetPath.slice(2)
    : targetPath;
  if (afterDrive.includes(":")) {
    return "Security: Alternate data streams and colons in path are not allowed.";
  }
  return undefined;
}

/**
 * Validate that a target filesystem path is within the same directory
 * as the primary database file.
 *
 * Skips validation for in-memory databases (`:memory:`).
 *
 * @param targetPath - The path the tool wants to read/write
 * @param dbPath - The configured path of the primary database
 * @returns Structured result — callers check `result.valid` and return
 *          `{ success: false, error: result.error, code: "SECURITY_ERROR" }`
 *          on failure.
 */
export function validateSameDirPath(
  targetPath: string,
  dbPath: string,
): PathValidationResult {
  if (targetPath.includes("\x00")) {
    return {
      valid: false,
      error: "Security: path must not contain null bytes.",
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  // Reject URI schemes and query parameters
  if (targetPath.startsWith("file:") || targetPath.includes("?")) {
    return {
      valid: false,
      error: "Security: SQLite URIs and query parameters are not allowed.",
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  const unsafeWin32Reason = getUnsafeWin32PathReason(targetPath);
  if (unsafeWin32Reason !== undefined) {
    return {
      valid: false,
      error: unsafeWin32Reason,
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  const normalized = targetPath.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((s) => s === "..")) {
    return {
      valid: false,
      error: "Security: Path traversal (..) detected.",
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  const base = basename(targetPath);

  // Reject hidden files and sensitive extensions
  if (base.startsWith(".")) {
    return {
      valid: false,
      error: "Security: Cannot access hidden files or dotfiles.",
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  // Validate extension
  const validExtensions = [
    ".db",
    ".sqlite",
    ".sqlite3",
    ".sql",
    ".csv",
    ".tsv",
  ];
  const hasValidExt = validExtensions.some((ext) =>
    base.toLowerCase().endsWith(ext),
  );
  if (!hasValidExt) {
    return {
      valid: false,
      error: `Security: Invalid file extension. Allowed extensions are: ${validExtensions.join(", ")}`,
      dbDir: dbPath === ":memory:" ? "" : dirname(resolve(dbPath)),
    };
  }

  if (dbPath === ":memory:") {
    return {
      valid: false,
      error:
        "Security: Filesystem operations are not permitted for :memory: databases.",
      dbDir: "",
    };
  }
  const dbDir = dirname(resolve(dbPath));

  let resolvedTarget = resolve(targetPath);
  try {
    resolvedTarget = realpathSync(resolvedTarget);
  } catch {
    // If the file doesn't exist yet, try resolving its parent directory
    try {
      const parentDir = realpathSync(dirname(resolvedTarget));
      resolvedTarget = resolve(parentDir, basename(resolvedTarget));
    } catch {
      return {
        valid: false,
        error: "Security: Target parent directory must exist.",
        dbDir,
      };
    }
  }

  let resolvedDbDir: string;
  try {
    resolvedDbDir = realpathSync(dbDir);
  } catch {
    return {
      valid: false,
      error: "Security: Database directory must exist.",
      dbDir,
    };
  }

  const normalizedTarget = normalize(resolvedTarget);
  const normalizedDir = normalize(resolvedDbDir);

  const targetDir = normalize(dirname(resolvedTarget));

  if (relative(normalizedDir, targetDir) !== "") {
    return {
      valid: false,
      error: `Security: path must be within the database directory. Path traversal is not allowed.`,
      dbDir,
    };
  }

  return { valid: true, resolvedPath: normalizedTarget };
}
