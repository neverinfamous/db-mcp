/**
 * Native SQLite Transaction Methods
 *
 * Transaction management utilities extracted from NativeSqliteAdapter
 * to keep the main adapter file under the 500-line limit.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";


/**
 * Transaction-related helpers. Callers catch thrown errors via `instanceof Error`
 * and wrap with `formatHandlerError`.
 */

/**
 * Begin a transaction
 */
export function beginTransaction(db: BetterSqliteDb, mode?: string): void {
  const modeStr = mode ? ` ${mode.toUpperCase()}` : "";
  db.exec(`BEGIN${modeStr} TRANSACTION`);
}

/**
 * Commit a transaction
 */
export function commitTransaction(db: BetterSqliteDb): void {
  db.exec("COMMIT");
}

/**
 * Rollback a transaction
 */
export function rollbackTransaction(db: BetterSqliteDb): void {
  db.exec("ROLLBACK");
}

/**
 * Create a savepoint
 */
export function savepoint(db: BetterSqliteDb, name: string): void {
  // Quote and escape double quotes
  const escapedName = name.replace(/"/g, '""');
  db.exec(`SAVEPOINT "${escapedName}"`);
}

/**
 * Release a savepoint
 */
export function releaseSavepoint(db: BetterSqliteDb, name: string): void {
  const escapedName = name.replace(/"/g, '""');
  db.exec(`RELEASE SAVEPOINT "${escapedName}"`);
}

/**
 * Rollback to a savepoint
 */
export function rollbackToSavepoint(db: BetterSqliteDb, name: string): void {
  const escapedName = name.replace(/"/g, '""');
  db.exec(`ROLLBACK TO SAVEPOINT "${escapedName}"`);
}
