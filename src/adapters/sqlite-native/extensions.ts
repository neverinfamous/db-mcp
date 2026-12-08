/**
 * Native SQLite Extension Loading
 *
 * Handles loading SpatiaLite and CSV extensions for better-sqlite3.
 * Extracted from NativeSqliteAdapter for modularity.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { ModuleLogger } from "../../utils/logger/index.js";

// =============================================================================
// Extension Directory
// =============================================================================

/**
 * Find the project root by walking up from the compiled file's directory.
 * Resilient to bundler output structure (tsup code splitting puts files in dist/).
 */
function findProjectRoot(startDir: string): string {
  let dir = startDir;
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break; // filesystem root
    dir = parent;
  }
  return startDir; // fallback to start directory
}

/** Absolute path to the extensions directory (computed once at module load). */
const __moduleFilename = fileURLToPath(import.meta.url);
export const PROJECT_ROOT = findProjectRoot(path.dirname(__moduleFilename));
export const EXTENSIONS_DIR = path.join(PROJECT_ROOT, "extensions");

// =============================================================================
// Extension Loader
// =============================================================================

/**
 * Attempt to load a SQLite extension from a list of candidate paths.
 * Tries each path in order; logs success on the first hit or a warning if none work.
 */
function tryLoadExtension(
  db: BetterSqliteDb,
  name: string,
  envVar: string,
  candidates: string[],
  log: ModuleLogger,
): boolean {
  for (const extPath of candidates) {
    try {
      db.loadExtension(extPath);
      log.info(`Loaded ${name} extension from ${extPath}`, {
        code: "SQLITE_EXTENSION",
      });
      return true;
    } catch {
      // Try next path
    }
  }
  log.warning(`${name} extension not available. Set ${envVar} env var.`, {
    code: "SQLITE_EXTENSION",
  });
  return false;
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Load the SpatiaLite extension for GIS capabilities.
 */
export function validateExtensionEnvPath(
  rawPath: string | undefined,
  envName: string,
  log?: ModuleLogger,
): string | undefined {
  if (!rawPath) return undefined;
  const trimmed = rawPath.trim();
  if (
    trimmed === "" ||
    trimmed.includes("\0") ||
    /^[\\/]{2}/.test(trimmed) ||
    trimmed.replace(/^[a-zA-Z]:/, "").includes(":")
  ) {
    log?.warning(`Rejected unsafe ${envName} extension path`, {
      code: "EXT_UNSAFE_ENV_PATH",
      envName,
    });
    return undefined;
  }
  if (!path.isAbsolute(trimmed)) {
    log?.warning(`Rejected non-absolute ${envName} extension path`, {
      code: "EXT_NON_ABSOLUTE_PATH",
      envName,
    });
    return undefined;
  }
  try {
    const resolved = fs.realpathSync(trimmed);
    if (/^[\\/]{2}/.test(resolved) || !fs.statSync(resolved).isFile()) {
      log?.warning(`Rejected unsafe or non-file ${envName} extension path`, {
        code: "EXT_NOT_A_FILE",
        envName,
      });
      return undefined;
    }
    return resolved;
  } catch {
    log?.warning(`Extension path in ${envName} is unreadable`, {
      code: "EXT_UNREADABLE_PATH",
      envName,
    });
    return undefined;
  }
}

export function loadSpatialite(db: BetterSqliteDb, log: ModuleLogger): void {
  const envSpatialitePath = validateExtensionEnvPath(
    process.env["SPATIALITE_PATH"],
    "SPATIALITE_PATH",
    log,
  );
  const spatialitePaths = [
    envSpatialitePath,
    // Absolute paths to local extensions
    path.join(
      EXTENSIONS_DIR,
      "mod_spatialite-5.1.0-win-amd64",
      "mod_spatialite",
    ),
    path.join(
      EXTENSIONS_DIR,
      "mod_spatialite-5.1.0-win-amd64",
      "mod_spatialite.dll",
    ),
    // System paths (omit bare relative DLLs on win32 to prevent CWD DLL hijacking)
    ...(process.platform === "win32"
      ? []
      : [
          "mod_spatialite",
          "mod_spatialite.dll",
          "/usr/lib/x86_64-linux-gnu/mod_spatialite.so",
          "/usr/local/lib/mod_spatialite.so",
          "/usr/local/lib/mod_spatialite.dylib",
        ]),
  ].filter((p): p is string => Boolean(p));

  // On Windows, SpatiaLite DLL has many dependencies (libgeos, libproj, etc.)
  // These must be in PATH for Windows to find them when loading the extension.
  // Temporarily prepend the extension directory to PATH and restore afterward.
  const prevPath = process.env["PATH"];
  let modifiedPath = false;
  if (envSpatialitePath && process.platform === "win32") {
    const spatialiteExtDir = path.resolve(path.dirname(envSpatialitePath));
    const currentPath = prevPath ?? "";
    const normalizedDir = spatialiteExtDir.toLowerCase();
    const hasDir = currentPath
      .split(path.delimiter)
      .some((entry) => entry.trim() !== "" && path.resolve(entry).toLowerCase() === normalizedDir);
    if (!hasDir) {
      process.env["PATH"] =
        currentPath !== ""
          ? `${spatialiteExtDir};${currentPath}`
          : spatialiteExtDir;
      modifiedPath = true;
    }
  }

  try {
    if (
      tryLoadExtension(db, "SpatiaLite", "SPATIALITE_PATH", spatialitePaths, log)
    ) {
      // [INVARIANT] Upstream mod_spatialite triggers (GeometryConstraints, MakePoint) are not marked SQLITE_INNOCUOUS.
      // Enable trusted_schema ONLY after mod_spatialite loads cleanly on this Native connection.
      db.pragma("trusted_schema = ON");
    }
  } finally {
    if (modifiedPath) {
      if (prevPath === undefined) {
        delete process.env["PATH"];
      } else {
        process.env["PATH"] = prevPath;
      }
    }
  }
}

/**
 * Load the CSV extension for CSV virtual tables.
 */
export function loadCsvExtension(db: BetterSqliteDb, log: ModuleLogger): void {
  const envCsvPath = validateExtensionEnvPath(
    process.env["CSV_EXTENSION_PATH"],
    "CSV_EXTENSION_PATH",
    log,
  );
  const csvPaths = [
    envCsvPath,
    // sqlite-xsv extension with absolute paths
    path.join(EXTENSIONS_DIR, "xsv0.dll"),
    path.join(EXTENSIONS_DIR, "xsv0"),
    // System paths (omit bare relative DLLs on win32 to prevent CWD DLL hijacking)
    ...(process.platform === "win32"
      ? []
      : [
          "xsv0",
          "xsv0.dll",
          "csv",
          "csv.dll",
          "csv.so",
          "/usr/local/lib/csv.so",
          "/usr/local/lib/csv.dylib",
        ]),
  ].filter((p): p is string => Boolean(p));

  tryLoadExtension(db, "CSV", "CSV_EXTENSION_PATH", csvPaths, log);
}
