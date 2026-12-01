/**
 * Native SQLite Transaction Methods
 *
 * Transaction management utilities extracted from NativeSqliteAdapter
 * to keep the main adapter file under the 500-line limit.
 */

import type { Database as BetterSqliteDb } from "better-sqlite3";
import { ValidationError } from "../../utils/errors/index.js";

const VALID_TRANSACTION_MODES = new Set([
  "DEFERRED",
  "IMMEDIATE",
  "EXCLUSIVE",
]);

/**
 * Transaction-related helpers. Callers catch thrown errors via `instanceof Error`
 * and wrap with `formatHandlerError`.
 */

/**
 * Begin a transaction
 */
export function beginTransaction(db: BetterSqliteDb, mode?: string): void {
  let modeStr = "";
  if (mode !== undefined) {
    const normalizedMode = mode.trim().toUpperCase();
    if (!VALID_TRANSACTION_MODES.has(normalizedMode)) {
      throw new ValidationError(
        `Invalid transaction mode '${mode}'. Must be one of: DEFERRED, IMMEDIATE, EXCLUSIVE`,
        "VALIDATION_ERROR",
      );
    }
    modeStr = ` ${normalizedMode}`;
  }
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

/** Execute a commit/rollback boundary cleanly with optional DDL schema cache invalidation. */
export function executeNativeTransactionBoundary(
  db: BetterSqliteDb,
  op: (d: BetterSqliteDb) => void,
  hasDdlInTransaction: boolean,
  invalidateAll: () => void,
  resetDdlFlag: () => void,
): void {
  const wasInTransaction = db.inTransaction;
  try {
    op(db);
    resetDdlFlag();
    if (hasDdlInTransaction) {
      invalidateAll();
    }
  } catch (error: unknown) {
    if (wasInTransaction && !db.inTransaction) {
      resetDdlFlag();
      invalidateAll();
    }
    throw error;
  }
}
