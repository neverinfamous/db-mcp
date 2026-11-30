/**
 * Extracted statement validation, execution, and rollback helpers for
 * `sqlite_transaction_execute`.
 */

import {
  formatHandlerError,
  TransactionError,
  ValidationError,
  type ErrorResponse,
} from "../../../utils/errors/index.js";
import { validateQuery } from "../../query-validation.js";
import { logger } from "../../../utils/logger/index.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";

export interface StatementResultItem {
  statement: string;
  rowsAffected?: number;
  rowCount?: number;
  rows?: Record<string, unknown>[];
  error?: string;
}

export interface TxExecutionState {
  executedCount: number;
  success: boolean;
}

const TX_CONTROL_REGEX = /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i;

function truncateStatementSnippet(statement: string, maxLen = 100): string {
  if (statement.length <= maxLen) return statement;
  let end = maxLen;
  const high = statement.charCodeAt(end - 1);
  const low = statement.charCodeAt(end);
  if (high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff) {
    end--;
  }
  return `${statement.substring(0, end)}...`;
}

/** Cap transaction statement results to at most 50 entries, preserving errors. */
export function truncateTransactionResults(results: StatementResultItem[]): void {
  if (results.length <= 50) return;
  const originalLength = results.length;
  const isFailedResult = (r: StatementResultItem): boolean =>
    Boolean(r.error) && r.rows === undefined && r.rowsAffected === undefined;
  const errors = results.filter(isFailedResult);

  if (errors.length > 0) {
    const successes = results.filter((r) => !isFailedResult(r));
    results.length = 0;
    if (errors.length >= 50) {
      results.push(...errors.slice(0, 50));
      results.push({
        statement: "TRUNCATED",
        error: `Results array truncated. Omitted ${originalLength - 50} results. Showing only errors.`,
      });
    } else {
      const successesToKeep = 50 - errors.length;
      results.push(...successes.slice(0, successesToKeep));
      results.push({
        statement: "TRUNCATED",
        error: `Results array truncated. Omitted ${originalLength - errors.length - successesToKeep} successful results.`,
      });
      results.push(...errors);
    }
  } else {
    const omitted = originalLength - 50;
    results.splice(50);
    results.push({
      statement: "TRUNCATED",
      error: `Results array truncated. Omitted ${omitted} results to conserve payload size.`,
    });
  }
}

function stripLeadingCommentsAndSemicolons(stmt: string): string {
  let cleanedStmt = stmt.trimStart();
  let changed = true;
  while (changed) {
    changed = false;
    if (cleanedStmt.startsWith("--")) {
      const newlineIdx = cleanedStmt.indexOf("\n");
      cleanedStmt =
        newlineIdx !== -1
          ? cleanedStmt.substring(newlineIdx + 1).trimStart()
          : "";
      changed = true;
    } else if (cleanedStmt.startsWith("/*")) {
      const closeIdx = cleanedStmt.indexOf("*/");
      cleanedStmt =
        closeIdx !== -1
          ? cleanedStmt.substring(closeIdx + 2).trimStart()
          : "";
      changed = true;
    } else if (cleanedStmt.startsWith(";")) {
      cleanedStmt = cleanedStmt.substring(1).trimStart();
      changed = true;
    }
  }
  return cleanedStmt;
}

/** Validate transaction statement list before opening a transaction. */
export function validateTransactionStatements(
  statements: readonly string[],
): void {
  if (statements.length === 0) {
    throw new ValidationError("Must provide at least one SQL statement");
  }
  let stmtIdx = 0;
  for (const stmt of statements) {
    const cleanedStmt = stripLeadingCommentsAndSemicolons(stmt);
    if (cleanedStmt.length === 0) {
      throw new ValidationError(
        `The supplied SQL string at index ${stmtIdx} contains no statements.`,
        "EMPTY_STATEMENT",
        {
          suggestion:
            "The supplied SQL string contains no statements. Ensure that the statement is not empty.",
        },
      );
    }
    if (TX_CONTROL_REGEX.test(cleanedStmt)) {
      throw new ValidationError(
        `Transaction control statement found at index ${stmtIdx}. The sqlite_transaction_execute tool automatically manages the transaction. For manual control, use the sqlite_transaction_begin, commit, and rollback tools instead.`,
      );
    }
    validateQuery(stmt, false);
    stmtIdx++;
  }
}

function buildSuccessStatementResult(
  statement: string,
  result: { rows?: Record<string, unknown>[]; rowsAffected?: number },
): StatementResultItem {
  const statementResult: StatementResultItem = {
    statement: truncateStatementSnippet(statement),
  };

  if (result.rows && result.rows.length > 0) {
    const totalRowCount =
      result.rowsAffected !== undefined &&
      result.rowsAffected > result.rows.length
        ? result.rowsAffected
        : result.rows.length;
    statementResult.rowCount = totalRowCount;
    if (totalRowCount > 50) {
      statementResult.rows = result.rows.slice(0, 50);
      statementResult.error =
        "Result truncated to 50 rows. Use sqlite_read_query with LIMIT for larger datasets.";
    } else {
      statementResult.rows = result.rows;
    }
  }
  if (result.rowsAffected !== undefined) {
    statementResult.rowsAffected = result.rowsAffected;
  }
  return statementResult;
}

/** Execute one statement inside the active transaction or savepoint. */
export async function executeSingleTxStatement(
  adapter: NativeSqliteAdapter,
  statement: string,
  queryParams: unknown[],
  results: StatementResultItem[],
  rollbackOnError: boolean,
  hasTxOrSavepoint: boolean,
  state: TxExecutionState,
): Promise<void> {
  state.executedCount++;
  try {
    const result = await adapter.executeQuery(statement, queryParams);
    results.push(buildSuccessStatementResult(statement, result));

    if (hasTxOrSavepoint && !adapter.getDatabase().inTransaction) {
      results.push({
        statement: "ABORTED",
        error: "Transaction was dropped. Halting further execution.",
      });
      throw new TransactionError("Transaction dropped", "TRANSACTION_ABORTED");
    }
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    results.push({
      statement: truncateStatementSnippet(statement),
      error: message,
    });

    if (rollbackOnError) {
      throw error;
    }

    if (hasTxOrSavepoint && !adapter.getDatabase().inTransaction) {
      results.push({
        statement: "ABORTED",
        error:
          "Transaction was automatically aborted by SQLite. Halting further execution.",
      });
      throw new TransactionError(
        "Transaction aborted by SQLite",
        "TRANSACTION_ABORTED",
        { cause: error instanceof Error ? error : new Error(String(error)) },
      );
    }

    state.success = false;
  }
}

/** Commit the transaction or release the savepoint created for this batch. */
export function finalizeActiveTransaction(
  adapter: NativeSqliteAdapter,
  transactionStarted: boolean,
  savepointCreated: boolean,
  savepointName: string,
): void {
  if (transactionStarted) {
    if (adapter.getDatabase().inTransaction) {
      adapter.commitTransaction();
    }
    return;
  }
  if (savepointCreated) {
    try {
      adapter.releaseSavepoint(savepointName);
    } catch (releaseErr: unknown) {
      const msg =
        releaseErr instanceof Error ? releaseErr.message : String(releaseErr);
      if (!/no such savepoint/i.test(msg)) {
        logger.warn(`Failed to release savepoint '${savepointName}': ${msg}`, {
          module: "SQLITE",
          operation: "transactionExecute",
        });
      }
    }
  }
}

function attemptRollbackAfterTxError(
  adapter: NativeSqliteAdapter,
  rollbackOnError: boolean,
  transactionStarted: boolean,
  savepointCreated: boolean,
  savepointName: string,
): string | undefined {
  if (transactionStarted) {
    try {
      if (adapter.getDatabase().inTransaction) {
        adapter.rollbackTransaction();
      } else {
        adapter.clearSchemaCache();
        adapter.emit("schemaChanged");
      }
      return undefined;
    } catch (rbError) {
      return rbError instanceof Error ? rbError.message : String(rbError);
    }
  }
  if (!savepointCreated) {
    return undefined;
  }
  try {
    if (!adapter.getDatabase().inTransaction) {
      adapter.clearSchemaCache();
      adapter.emit("schemaChanged");
      return undefined;
    }
    if (rollbackOnError) {
      adapter.rollbackToSavepoint(savepointName);
      adapter.releaseSavepoint(savepointName);
    }
    return undefined;
  } catch (rbError) {
    return rbError instanceof Error ? rbError.message : String(rbError);
  }
}

/** Roll back active transaction/savepoint after failure and build response. */
export function formatTxRollbackResponse(
  adapter: NativeSqliteAdapter,
  error: unknown,
  rollbackOnError: boolean,
  transactionStarted: boolean,
  savepointCreated: boolean,
  savepointName: string,
  results: StatementResultItem[],
  executedCount: number,
): ErrorResponse & {
  message: string;
  statementsExecuted: number;
  results: StatementResultItem[];
} {
  const rollbackFailure = attemptRollbackAfterTxError(
    adapter,
    rollbackOnError,
    transactionStarted,
    savepointCreated,
    savepointName,
  );
  const message = error instanceof Error ? error.message : String(error);
  const formatted = formatHandlerError(error);
  let rollbackMessage = savepointCreated
    ? `Savepoint rolled back: ${message}`
    : `Transaction rolled back: ${message}`;
  if (rollbackFailure) {
    rollbackMessage += ` (rollback error: ${rollbackFailure})`;
  } else if (!transactionStarted && !savepointCreated) {
    rollbackMessage = `Transaction failed to start: ${message}`;
  }

  truncateTransactionResults(results);

  return {
    ...formatted,
    error: formatted.error ?? rollbackMessage,
    message: rollbackMessage,
    statementsExecuted: executedCount,
    results,
  };
}
