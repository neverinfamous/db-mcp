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
import { lstatSync, realpathSync } from "node:fs";

export const resolveRealpath = (target: string): string =>
  typeof realpathSync.native === "function"
    ? realpathSync.native(target)
    : realpathSync(target);

const WIN32_RESERVED_DEVICE_RE =
  /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

/**
 * Result of path validation — structured to match the
 * `{ success: false, error, code }` pattern used by tool handlers.
 */
export type PathValidationResult =
  | { valid: true; resolvedPath: string }
  | { valid: false; error: string; dbDir: string };

function getUnsafeWin32SegmentReason(pathStr: string): string | undefined {
  const afterDrive = /^[A-Za-z]:/.test(pathStr) ? pathStr.slice(2) : pathStr;
  if (afterDrive.includes(":")) {
    return "Security: Alternate data streams and colons in path are not allowed.";
  }
  const segments = pathStr.split(/[/\\]/).filter(Boolean);
  if (segments.some((seg) => seg !== "." && seg !== ".." && /[. ]$/.test(seg))) {
    return "Security: Path segments with trailing dots or spaces are not allowed.";
  }
  if (
    segments.some((seg) =>
      WIN32_RESERVED_DEVICE_RE.test(seg.replace(/[. ]+$/, "")),
    )
  ) {
    return "Security: Win32 reserved device names are not allowed.";
  }
  return undefined;
}

/**
 * Reject Win32 device namespace (`\\.\`, `\\?\`), UNC (`\\server\share`),
 * Alternate Data Streams (`file.db:stream`), reserved Win32 device names
 * (`CON`, `PRN`, `AUX`, `NUL`, `COM1..9`, `LPT1..9`), and percent-encoded
 * traversal/separator/null-byte smuggling outside an optional drive prefix.
 */
export function getUnsafeWin32PathReason(
  targetPath: string,
): string | undefined {
  if (/%(?:25)*(?:00|2f|5c|3a)/i.test(targetPath)) {
    return "Security: Percent-encoded path separators, colons, or null bytes are not allowed.";
  }

  let decoded = targetPath;
  for (let pass = 0; pass < 2; pass++) {
    if (!/%[0-9A-Fa-f]{2}/.test(decoded)) {
      break;
    }
    let nextDecoded: string;
    try {
      nextDecoded = decodeURIComponent(decoded);
    } catch {
      return "Security: Malformed percent-encoded path is not allowed.";
    }
    if (nextDecoded.includes("\x00")) {
      return "Security: Encoded null bytes in path are not allowed.";
    }
    if (nextDecoded.replace(/\\/g, "/").split("/").some((s) => s === "..")) {
      return "Security: Path traversal (..) detected.";
    }
    if (/^[\\/]{2}[.?][\\/]/.test(nextDecoded)) {
      return "Security: Win32 device paths are not allowed.";
    }
    if (/^[\\/]{2}/.test(nextDecoded)) {
      return "Security: Win32 UNC paths are not allowed.";
    }
    const unsafeDecoded = getUnsafeWin32SegmentReason(nextDecoded);
    if (unsafeDecoded !== undefined) {
      return unsafeDecoded;
    }
    decoded = nextDecoded;
  }

  if (/^[\\/]{2}[.?][\\/]/.test(targetPath)) {
    return "Security: Win32 device paths are not allowed.";
  }
  if (/^[\\/]{2}/.test(targetPath)) {
    return "Security: Win32 UNC paths are not allowed.";
  }
  return getUnsafeWin32SegmentReason(targetPath);
}

const ALLOWED_IO_EXTENSIONS = [
  ".db",
  ".sqlite",
  ".sqlite3",
  ".sql",
  ".csv",
  ".tsv",
];

function validateBasicTargetPath(
  targetPath: string,
  dbDir: string,
): PathValidationResult | undefined {
  if (targetPath.includes("\x00")) {
    return {
      valid: false,
      error: "Security: path must not contain null bytes.",
      dbDir,
    };
  }
  if (targetPath.startsWith("file:") || targetPath.includes("?")) {
    return {
      valid: false,
      error: "Security: SQLite URIs and query parameters are not allowed.",
      dbDir,
    };
  }
  const unsafeWin32Reason = getUnsafeWin32PathReason(targetPath);
  if (unsafeWin32Reason !== undefined) {
    return { valid: false, error: unsafeWin32Reason, dbDir };
  }
  const segments = targetPath.replace(/\\/g, "/").split("/");
  if (segments.some((s) => s === "..")) {
    return {
      valid: false,
      error: "Security: Path traversal (..) detected.",
      dbDir,
    };
  }
  const base = segments[segments.length - 1] ?? "";
  if (base.startsWith(".")) {
    return {
      valid: false,
      error: "Security: Cannot access hidden files or dotfiles.",
      dbDir,
    };
  }
  const hasValidExt = ALLOWED_IO_EXTENSIONS.some((ext) =>
    base.toLowerCase().endsWith(ext),
  );
  if (!hasValidExt) {
    return {
      valid: false,
      error: `Security: Invalid file extension. Allowed extensions are: ${ALLOWED_IO_EXTENSIONS.join(", ")}`,
      dbDir,
    };
  }
  return undefined;
}

function resolveTargetRealpath(
  targetPath: string,
  dbDir: string,
): { ok: true; resolvedTarget: string } | { ok: false; failure: PathValidationResult } {
  const initialTarget = resolve(targetPath);
  if (lstatSync(initialTarget, { throwIfNoEntry: false })?.isSymbolicLink()) {
    return {
      ok: false,
      failure: {
        valid: false,
        error: "Security: Symbolic links are not allowed for database I/O paths.",
        dbDir,
      },
    };
  }
  try {
    return { ok: true, resolvedTarget: resolveRealpath(initialTarget) };
  } catch {
    try {
      const parentDir = resolveRealpath(dirname(initialTarget));
      return {
        ok: true,
        resolvedTarget: resolve(parentDir, basename(initialTarget)),
      };
    } catch {
      return {
        ok: false,
        failure: {
          valid: false,
          error: "Security: Target parent directory must exist.",
          dbDir,
        },
      };
    }
  }
}

/**
 * Validate that a target filesystem path is within the same directory
 * as the primary database file.
 *
 * Rejects filesystem operations for in-memory databases (`:memory:`).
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
  const previewDir = dbPath === ":memory:" ? "" : dirname(resolve(dbPath));
  const basicFailure = validateBasicTargetPath(targetPath, previewDir);
  if (basicFailure !== undefined) {
    return basicFailure;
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

  const targetResult = resolveTargetRealpath(targetPath, dbDir);
  if (!targetResult.ok) {
    return targetResult.failure;
  }

  let resolvedDbDir: string;
  try {
    resolvedDbDir = resolveRealpath(dbDir);
  } catch {
    return {
      valid: false,
      error: "Security: Database directory must exist.",
      dbDir,
    };
  }

  const normalizedTarget = normalize(targetResult.resolvedTarget);
  const normalizedDir = normalize(resolvedDbDir);
  const targetDir = normalize(dirname(targetResult.resolvedTarget));

  if (relative(normalizedDir, targetDir) !== "") {
    return {
      valid: false,
      error: `Security: path must be within the database directory. Path traversal is not allowed.`,
      dbDir,
    };
  }

  return { valid: true, resolvedPath: normalizedTarget };
}
