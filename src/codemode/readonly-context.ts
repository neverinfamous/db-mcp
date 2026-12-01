/**
 * db-mcp - Execution-Scoped Readonly Context
 *
 * Defense-in-depth AsyncLocalStorage barrier ensuring that Code Mode executions
 * running under `readonly: true` (or forced read-only OAuth scopes) cannot
 * execute write SQL, multi-statement scripts, or transaction mutations through
 * any adapter method, even if a tool annotation or alias guard were ever missed.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { PermissionError } from "../utils/errors/index.js";

const readonlyContextStorage = new AsyncLocalStorage<boolean>();

export const READONLY_SUGGESTION =
  "Remove readonly: true or set readonly: false to access write operations.";

/**
 * Run a synchronous or asynchronous callback inside an active readonly barrier.
 */
export function runInReadonlyContext<T>(fn: () => T): T {
  if (readonlyContextStorage.getStore() === true) {
    return fn();
  }
  return readonlyContextStorage.run(true, fn);
}

/**
 * Temporarily suspend the readonly write barrier for internal ephemeral
 * temp-table analysis (used by read-only CSV schema inference).
 */
export function runAllowingTempAnalysisInReadonly<T>(fn: () => T): T {
  return readonlyContextStorage.run(false, fn);
}

/**
 * Check whether the current async execution context is restricted to read-only operations.
 */
export function isReadonlyContextActive(): boolean {
  return readonlyContextStorage.getStore() === true;
}

/**
 * Create a typed `PermissionError` carrying `CODEMODE_READONLY_VIOLATION`.
 */
export function createReadonlyViolationError(
  operation: string,
  suggestion = READONLY_SUGGESTION,
): PermissionError {
  return new PermissionError(
    `Operation '${operation}' is not available in readonly mode. Set readonly: false to use write operations.`,
    "CODEMODE_READONLY_VIOLATION",
    { suggestion },
  );
}

/**
 * Build the canonical structured error response returned by Code Mode readonly guards.
 */
export function createReadonlyViolationResponse(
  methodName: string,
  suggestion = READONLY_SUGGESTION,
): {
  success: false;
  error: string;
  code: "CODEMODE_READONLY_VIOLATION";
  category: "permission";
  suggestion: string;
  recoverable: false;
} {
  return {
    success: false,
    error: `Method '${methodName}' is not available in readonly mode. Set readonly: false to use write operations.`,
    code: "CODEMODE_READONLY_VIOLATION",
    category: "permission",
    suggestion,
    recoverable: false,
  };
}

/**
 * Throw `CODEMODE_READONLY_VIOLATION` when either `explicitReadonly` or the
 * execution-scoped `AsyncLocalStorage` readonly barrier is active.
 */
export function assertWriteAllowedInContext(
  operation: string,
  explicitReadonly?: boolean,
): void {
  if (explicitReadonly === true || isReadonlyContextActive()) {
    throw createReadonlyViolationError(operation);
  }
}
