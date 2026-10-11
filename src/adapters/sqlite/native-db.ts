/**
 * Native (better-sqlite3) backend access helpers.
 *
 * Shared sqlite tools are typed against `SqliteAdapter` (sql.js), but at
 * runtime may receive the `NativeSqliteAdapter`, whose `getDatabase()` returns
 * a better-sqlite3 handle. These guards verify that at runtime instead of
 * relying on `as unknown as` assertions.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import type { SqliteAdapter } from "./sqlite-adapter.js";

/** Runtime check for a better-sqlite3 `Database` handle */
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

interface TransactionRollbackCapable {
  rollbackTransaction(): void;
}

function canRollbackTransaction(value: unknown): value is TransactionRollbackCapable {
  return (
    typeof value === "object" &&
    value !== null &&
    "rollbackTransaction" in value &&
    typeof value.rollbackTransaction === "function"
  );
}

/**
 * Return the better-sqlite3 handle when the adapter is running on the native
 * backend, otherwise `null`.
 */
export function getNativeDatabase(adapter: SqliteAdapter): BetterSqliteDb | null {
  // Partial adapters (e.g. test doubles) may omit isNativeBackend
  if (typeof adapter.isNativeBackend !== "function" || !adapter.isNativeBackend()) {
    return null;
  }
  const db: unknown = adapter.getDatabase();
  return isBetterSqliteDb(db) ? db : null;
}

/**
 * Roll back the active transaction via the adapter (so it can also clear its
 * schema cache). No-op for adapters without transaction support.
 */
export function rollbackNativeTransaction(adapter: SqliteAdapter): void {
  const candidate: unknown = adapter;
  if (canRollbackTransaction(candidate)) {
    candidate.rollbackTransaction();
  }
}
