import type { NativeSqliteAdapter } from "../../native-sqlite-adapter.js";
import type { Database as BetterSqliteDb } from "better-sqlite3";
import { ExtensionNotAvailableError } from "../../../../utils/errors/index.js";
import { InsufficientScopeError } from "../../../../auth/errors.js";
import { getAuthContext } from "../../../../auth/auth-context.js";
import { isReadonlyContextActive } from "../../../../codemode/readonly-context.js";
import { EXTENSIONS_DIR, PROJECT_ROOT } from "../../extensions.js";
import { createRequire } from "module";
import fs from "node:fs";
import path from "path";

const require = createRequire(import.meta.url);

/**
 * Build candidate SpatiaLite extension paths dynamically so runtime changes to
 * SPATIALITE_PATH and bundled repo extensions are always discovered.
 */
export function getSpatialitePaths(): string[] {
  const rawEnv = process.env["SPATIALITE_PATH"]?.trim();
  const safeEnv =
    rawEnv &&
    !rawEnv.includes("\0") &&
    !/^[\\/]{2}/.test(rawEnv) &&
    path.isAbsolute(rawEnv)
      ? rawEnv
      : undefined;

  const candidates = [
    safeEnv,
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
    ...(process.platform === "win32"
      ? []
      : [
          "mod_spatialite",
          "mod_spatialite.dll",
          "mod_spatialite.so",
          "/usr/lib/x86_64-linux-gnu/mod_spatialite.so",
          "/usr/local/lib/mod_spatialite.so",
          "/usr/local/lib/mod_spatialite.dylib",
        ]),
  ].filter((p): p is string => Boolean(p));

  return Array.from(new Set(candidates));
}

// SpatiaLite extension paths to try (platform-aware)
const SPATIALITE_PATHS = getSpatialitePaths();

/** Exported for use by tool schemas */
export { SPATIALITE_PATHS };

// Track loaded/unloaded state and metadata initialization per database to avoid redundant probes
const loadedDatabases = new WeakSet<BetterSqliteDb>();
const unloadedDatabases = new WeakSet<BetterSqliteDb>();
const metadataInitializedDatabases = new WeakSet<BetterSqliteDb>();

function hasSpatialMetadataTables(db: BetterSqliteDb): boolean {
  if (metadataInitializedDatabases.has(db)) {
    return true;
  }
  try {
    const row: unknown = db
      .prepare(
        "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND LOWER(name) IN ('spatial_ref_sys', 'geometry_columns')",
      )
      .get();
    if (typeof row !== "object" || row === null) {
      return false;
    }
    const cnt: unknown = Reflect.get(row, "cnt");
    if (typeof cnt === "number" && cnt >= 2) {
      metadataInitializedDatabases.add(db);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function hasSpatialiteMetadata(adapter: NativeSqliteAdapter): boolean {
  let db: BetterSqliteDb | null;
  try {
    db =
      typeof adapter.peekDatabase === "function"
        ? adapter.peekDatabase()
        : adapter.getDatabase();
  } catch {
    return false;
  }
  return db !== null && hasSpatialMetadataTables(db);
}

interface Win32DllAddon {
  addDllDirectory(path: string): unknown;
  removeDllDirectory(cookie: unknown): void;
}

function isWin32DllAddon(val: unknown): val is Win32DllAddon {
  return (
    typeof val === "object" &&
    val !== null &&
    "addDllDirectory" in val &&
    typeof val.addDllDirectory === "function" &&
    "removeDllDirectory" in val &&
    typeof val.removeDllDirectory === "function"
  );
}

function tryLoadWin32DllAddon(): Win32DllAddon | null {
  if (process.platform !== "win32") {
    return null;
  }
  try {
    const addonPath = path.resolve(
      PROJECT_ROOT,
      "build/Release/win32_dll.node",
    );
    const loaded: unknown = require(addonPath);
    return isWin32DllAddon(loaded) ? loaded : null;
  } catch {
    return null;
  }
}

function tryLoadWithTempPath(
  db: BetterSqliteDb,
  candidatePath: string,
  extensionDir: string,
): boolean {
  const prevPath = process.env["PATH"];
  try {
    process.env["PATH"] =
      prevPath !== undefined && prevPath !== ""
        ? `${extensionDir};${prevPath}`
        : extensionDir;
    db.loadExtension(candidatePath);
    return true;
  } catch {
    return false;
  } finally {
    if (prevPath === undefined) {
      delete process.env["PATH"];
    } else {
      process.env["PATH"] = prevPath;
    }
  }
}

function attemptLoadCandidate(
  db: BetterSqliteDb,
  candidatePath: string,
  win32Dll: Win32DllAddon | null,
): { loaded: boolean; dllCookie: unknown } {
  let dllCookie: unknown = null;
  const looksLikeFsPath =
    candidatePath.includes("/") || candidatePath.includes("\\");
  const extensionDir = looksLikeFsPath ? path.dirname(candidatePath) : null;
  if (win32Dll !== null && extensionDir !== null) {
    try {
      dllCookie = win32Dll.addDllDirectory(extensionDir);
    } catch {
      dllCookie = null;
    }
  }

  let loaded = false;
  try {
    db.loadExtension(candidatePath);
    loaded = true;
  } catch {
    // Standard LoadLibraryA on Windows ignores AddDllDirectory without SEARCH_* flags;
    // fall back to temporarily prepending verified local extensionDir to PATH.
    if (
      process.platform === "win32" &&
      extensionDir !== null &&
      (fs.existsSync(candidatePath) || fs.existsSync(`${candidatePath}.dll`))
    ) {
      loaded = tryLoadWithTempPath(db, candidatePath, extensionDir);
    }
  }

  if (!loaded && win32Dll !== null && dllCookie !== null) {
    try {
      win32Dll.removeDllDirectory(dllCookie);
    } catch {
      // Ignore cleanup failure so remaining candidate paths can still be probed
    }
  }
  return { loaded, dllCookie };
}

function revertTrustedSchemaSafely(db: BetterSqliteDb): void {
  try {
    db.pragma("trusted_schema = OFF");
  } catch {
    // Ignore rollback failure on partially initialized handle
  }
}

function initializeLoadedExtension(
  db: BetterSqliteDb,
  candidatePath: string,
  win32Dll: Win32DllAddon | null,
  dllCookie: unknown,
): {
  success: boolean;
  path?: string;
  error?: string;
} {
  try {
    if (isReadonlyContextActive()) {
      return {
        success: false,
        error: "Cannot load SpatiaLite extension in read-only mode",
      };
    }
    // [INVARIANT] Upstream mod_spatialite triggers (GeometryConstraints, MakePoint) are not marked SQLITE_INNOCUOUS.
    // Enable trusted_schema ONLY after mod_spatialite loads cleanly on this Native connection.
    db.pragma("trusted_schema = ON");
    const alreadyInitialized = hasSpatialMetadataTables(db);
    if (!alreadyInitialized) {
      try {
        // Initialize spatial metadata (pass 0 when already inside an active transaction)
        const txArg = db.inTransaction ? 0 : 1;
        db.exec(`SELECT InitSpatialMetaData(${String(txArg)})`);
      } catch (err) {
        revertTrustedSchemaSafely(db);
        return {
          success: false,
          error: `Extension loaded, but failed to initialize metadata: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
    loadedDatabases.add(db);
    unloadedDatabases.delete(db);
    return { success: true, path: candidatePath };
  } finally {
    if (win32Dll !== null && dllCookie !== null) {
      try {
        win32Dll.removeDllDirectory(dllCookie);
      } catch {
        // Ignore cleanup failure when releasing temporary DLL directory cookie
      }
    }
  }
}

/**
 * Try to load SpatiaLite extension
 */
export function tryLoadSpatialite(adapter: NativeSqliteAdapter): {
  success: boolean;
  path?: string;
  error?: string;
} {
  let db: BetterSqliteDb | null;
  try {
    db = adapter.getDatabase();
  } catch {
    return { success: false, error: "Database not connected" };
  }
  if (db === null) {
    return { success: false, error: "Database not connected" };
  }
  if (isReadonlyContextActive()) {
    return {
      success: false,
      error: "Cannot load SpatiaLite extension in read-only mode",
    };
  }

  unloadedDatabases.delete(db);
  const paths = getSpatialitePaths();
  const win32Dll = tryLoadWin32DllAddon();

  for (const candidatePath of paths) {
    const { loaded, dllCookie } = attemptLoadCandidate(
      db,
      candidatePath,
      win32Dll,
    );
    if (!loaded) {
      continue;
    }
    return initializeLoadedExtension(db, candidatePath, win32Dll, dllCookie);
  }

  return {
    success: false,
    error:
      "SpatiaLite extension not found. Install mod_spatialite and set SPATIALITE_PATH environment variable.",
  };
}

/**
 * Check if SpatiaLite is loaded (strictly read-only probe, never mutates DB)
 * Exported for health check access
 */
export function isSpatialiteLoaded(adapter: NativeSqliteAdapter): boolean {
  let db: BetterSqliteDb | null;
  try {
    db =
      typeof adapter.peekDatabase === "function"
        ? adapter.peekDatabase()
        : adapter.getDatabase();
  } catch {
    return false;
  }
  if (db === null) return false;

  if (loadedDatabases.has(db)) return true;
  if (unloadedDatabases.has(db)) return false;

  try {
    db.exec("SELECT spatialite_version()");
    unloadedDatabases.delete(db);
    if (hasSpatialMetadataTables(db)) {
      loadedDatabases.add(db);
    }
    return true;
  } catch {
    unloadedDatabases.add(db);
    return false;
  }
}

/**
 * Require SpatiaLite to already be loaded without triggering extension loading or DB mutation.
 * Used by read-scoped SpatiaLite tools (`read` scope / readOnlyHint).
 */
export function requireSpatialiteLoaded(adapter: NativeSqliteAdapter): void {
  if (!isSpatialiteLoaded(adapter)) {
    throw new ExtensionNotAvailableError("SpatiaLite", {
      suggestion:
        "SpatiaLite is not loaded. Load it first via sqlite_spatialite_load (admin scope) or start the server with --spatialite.",
    });
  }
}

/**
 * Ensure SpatiaLite is loaded, throw if not
 */
export function ensureSpatialite(adapter: NativeSqliteAdapter): void {
  if (isSpatialiteLoaded(adapter)) {
    return;
  }
  if (isReadonlyContextActive()) {
    throw new ExtensionNotAvailableError("SpatiaLite", {
      suggestion: "Cannot load SpatiaLite extension in read-only mode",
    });
  }
  const authCtx = getAuthContext();
  if (
    authCtx?.authenticated === true &&
    !authCtx.scopes.includes("admin") &&
    !authCtx.scopes.includes("full")
  ) {
    throw new InsufficientScopeError("admin", authCtx.scopes);
  }
  const result = tryLoadSpatialite(adapter);
  if (!result.success) {
    throw new ExtensionNotAvailableError("SpatiaLite", {
      suggestion:
        result.error ||
        "Install mod_spatialite and set SPATIALITE_PATH environment variable.",
    });
  }
}
