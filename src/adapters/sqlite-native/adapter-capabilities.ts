/**
 * Native SQLite Adapter Capabilities, Health Check, and Structural Guards
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import type {
  AdapterCapabilities,
  HealthStatus,
  ToolGroup,
} from "../../types/index.js";
import type { SqliteAdapter } from "../sqlite/sqlite-adapter.js";
import type { NativeSqliteAdapter } from "./native-sqlite-adapter.js";
import { isSpatialiteLoaded } from "./tools/spatialite/index.js";

/**
 * Type guard checking if an adapter is structurally compatible with SqliteAdapter
 */
export function isSqliteAdapter(obj: unknown): obj is SqliteAdapter {
  return (
    typeof obj === "object" &&
    obj !== null &&
    "rawQuery" in obj &&
    "isNativeBackend" in obj
  );
}

/**
 * Cast an adapter to SqliteAdapter after structural verification
 */
export function asSqliteAdapter(adapter: unknown): SqliteAdapter {
  if (!isSqliteAdapter(adapter)) {
    throw new Error(
      "Adapter is not structurally compatible with SqliteAdapter",
    );
  }
  return adapter;
}

/**
 * Check if FTS5 is available via compile options.
 * Uses PRAGMA compile_options instead of creating a virtual table probe,
 * which can fail when SpatiaLite extensions are loaded.
 */
const fts5SupportCache = new WeakMap<BetterSqliteDb, boolean>();

function hasFts5Support(db: BetterSqliteDb | null): boolean {
  if (!db) return false;
  const cached = fts5SupportCache.get(db);
  if (cached !== undefined) return cached;
  try {
    const rawRows = db.prepare("PRAGMA compile_options").all();
    const rows = Array.isArray(rawRows) ? rawRows : [];
    const supported = rows.some(
      (r: unknown) =>
        r !== null &&
        typeof r === "object" &&
        "compile_options" in r &&
        typeof r.compile_options === "string" &&
        r.compile_options === "ENABLE_FTS5",
    );
    fts5SupportCache.set(db, supported);
    return supported;
  } catch {
    return false;
  }
}

/**
 * Compute health status for a NativeSqliteAdapter instance
 */
export function getNativeAdapterHealth(
  adapter: NativeSqliteAdapter,
  db: BetterSqliteDb | null,
  connected: boolean,
): Promise<HealthStatus> {
  if (!db || !connected) {
    return Promise.resolve({
      connected: false,
      latencyMs: 0,
    });
  }

  const start = Date.now();
  try {
    const versionResult: unknown = db
      .prepare("SELECT sqlite_version() as v")
      .get();
    const version =
      typeof versionResult === "object" &&
      versionResult !== null &&
      "v" in versionResult &&
      typeof versionResult.v === "string"
        ? versionResult.v
        : "unknown";
    return Promise.resolve({
      connected: true,
      latencyMs: Date.now() - start,
      version,
      details: {
        backend: "better-sqlite3",
        fts5: hasFts5Support(db),
        spatialite: isSpatialiteLoaded(adapter),
      },
    });
  } catch {
    return Promise.resolve({
      connected: false,
      latencyMs: Date.now() - start,
    });
  }
}

export const NATIVE_ADAPTER_CAPABILITIES: AdapterCapabilities = {
  json: true,
  fullTextSearch: true,
  vector: true,
  geospatial: true,
  transactions: true,
  preparedStatements: true,
  connectionPooling: false, // better-sqlite3 is single-connection
  windowFunctions: true,
  spatialite: true,
};

export const NATIVE_SUPPORTED_TOOL_GROUPS: ToolGroup[] = [
  "core",
  "json",
  "text",
  "stats",
  "performance",
  "schema",
  "vector",
  "admin",
  "geo",
  "introspection",
  "migration",
  "monitoring",
  "transactions",
  "codemode",
];
