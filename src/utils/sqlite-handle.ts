import type { Database as BetterSqliteDb } from "better-sqlite3";

/** Runtime check for a better-sqlite3 `Database` handle without importing adapter modules. */
export function isBetterSqliteDb(db: unknown): db is BetterSqliteDb {
  return (
    typeof db === "object" &&
    db !== null &&
    "inTransaction" in db &&
    typeof db.inTransaction === "boolean" &&
    "prepare" in db &&
    typeof db.prepare === "function"
  );
}
