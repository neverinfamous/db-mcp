/**
 * Helper constants and PRAGMA readers for SQLite meta/pragma resources.
 */

import type { SqliteAdapter } from "./sqlite-adapter.js";
import { getPragmaValue } from "./tools/admin/pragma-validation.js";

export const PRAGMA_GROUPS: Record<string, readonly string[]> = {
  storage: ["page_size", "page_count", "max_page_count", "auto_vacuum"],
  performance: [
    "cache_size",
    "mmap_size",
    "temp_store",
    "journal_mode",
    "synchronous",
  ],
  safety: ["foreign_keys", "secure_delete", "locking_mode"],
  behavior: ["wal_autocheckpoint", "busy_timeout", "encoding"],
};

const PRAGMA_DESCRIPTIONS: Record<string, string> = {
  page_size: "Database page size in bytes",
  page_count: "Current number of pages",
  max_page_count: "Maximum allowed number of pages",
  auto_vacuum: "Auto-vacuum mode (0=none, 1=full, 2=incremental)",
  cache_size: "Suggested max number of database disk pages in memory",
  mmap_size: "Max bytes that can be memory-mapped",
  temp_store:
    "Where to store temporary tables (0=default, 1=file, 2=memory)",
  journal_mode:
    "Transaction journal mode (e.g., DELETE, TRUNCATE, PERSIST, MEMORY, WAL)",
  synchronous: "Sync disk writes (0=OFF, 1=NORMAL, 2=FULL, 3=EXTRA)",
  foreign_keys: "Foreign key constraint enforcement",
  secure_delete: "Overwrite deleted content with zeros",
  locking_mode: "Connection locking mode (NORMAL or EXCLUSIVE)",
  wal_autocheckpoint: "WAL auto-checkpoint size in pages",
  busy_timeout: "Milliseconds to wait for a lock",
  encoding: "Text encoding used by the database",
};

/**
 * Read a PRAGMA value for the sqlite://meta resource, redacting file paths.
 */
export async function readMetaPragma(
  adapter: SqliteAdapter,
  pragma: string,
): Promise<[string, unknown]> {
  try {
    const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
    if (pragma === "database_list") {
      return [
        pragma,
        (result.rows ?? []).map((r) => ({
          ...r,
          file:
            typeof r["file"] === "string" && r["file"].length > 0
              ? "<redacted>"
              : "",
        })),
      ];
    }
    return [pragma, result.rows?.[0] ?? null];
  } catch {
    return [pragma, null];
  }
}

/**
 * Read a curated PRAGMA setting with category and description metadata.
 */
export async function readPragmaSetting(
  adapter: SqliteAdapter,
  category: string,
  pragma: string,
): Promise<[string, { value: unknown; category: string; description: string }]> {
  const description = PRAGMA_DESCRIPTIONS[pragma] ?? "";
  try {
    const result = await adapter.executeReadQuery(`PRAGMA ${pragma}`);
    return [
      pragma,
      {
        value: getPragmaValue(result.rows, pragma) ?? null,
        category,
        description,
      },
    ];
  } catch {
    return [pragma, { value: null, category, description }];
  }
}
