import { z } from "zod";
import type { RequestContext, ToolDefinition } from "../../../types/index.js";
import { write } from "../../../utils/annotations.js";
import { formatHandlerError, ValidationError, TransactionError } from "../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import {
  flattenTxStatementItems,
  hasNonEmptyTxStatements,
  isBlankTxStr,
  isSetLike,
  isTxBoolLiteral,
  normalizeSingleArgTransactionExecute,
} from "../../../codemode/normalization/groups/transactions.js";
import { TransactionExecuteOutputSchema } from "../../sqlite/schemas/index.js";
import { validateQuery } from "../../query-validation.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";

const coerceBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined || isBlankTxStr(val)) return undefined;
  const listVal = Array.isArray(val)
    ? (val as unknown[])
    : isSetLike(val)
      ? Array.from(val)
      : undefined;
  if (listVal !== undefined) {
    if (listVal.length === 0) return undefined;
    if (listVal.length === 1) return coerceBoolean(listVal[0]);
    const validBool = listVal.find((item) => isTxBoolLiteral(item));
    if (validBool !== undefined) return coerceBoolean(validBool);
    return val;
  }
  if (typeof val === "string") {
    const lower = unquoteIdentifier(val.trim()).trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true;
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off") return false;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  return val;
};

const parseStatementArrayInput = (val: unknown): unknown => {
  if (typeof val === "string") {
    return flattenTxStatementItems([val]);
  }
  if (Array.isArray(val)) return flattenTxStatementItems(val as unknown[]);
  if (isSetLike(val)) return flattenTxStatementItems(val);
  if (val === undefined) return [];
  return val;
};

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

const ExecuteInTransactionSchema = z.preprocess(
  (rawVal) => {
    const unwrapped = normalizeSingleArgTransactionExecute(rawVal) ?? rawVal;
    if (typeof unwrapped === "object" && unwrapped !== null && !Array.isArray(unwrapped) && !isSetLike(unwrapped)) {
      const obj = { ...(unwrapped as Record<string, unknown>) };
      if (!hasNonEmptyTxStatements(obj["statements"])) {
        const stmtAliases = ["queries", "sql", "query", "statement"];
        const nonEmptyAlias = stmtAliases.find((k) =>
          hasNonEmptyTxStatements(obj[k]),
        );
        if (nonEmptyAlias !== undefined) {
          obj["statements"] = obj[nonEmptyAlias];
        } else if (obj["statements"] === undefined || obj["statements"] === null) {
          const definedAlias = stmtAliases.find(
            (k) => obj[k] !== undefined && obj[k] !== null,
          );
          if (definedAlias !== undefined) {
            obj["statements"] = obj[definedAlias];
          }
        }
      }
      delete obj["queries"];
      delete obj["sql"];
      delete obj["query"];
      delete obj["statement"];

      if (
        obj["rollbackOnError"] === undefined ||
        obj["rollbackOnError"] === null ||
        isBlankTxStr(obj["rollbackOnError"])
      ) {
        const rbAliases = ["rollback_on_error", "atomic", "allOrNothing", "all_or_nothing"];
        const definedRb = rbAliases.find(
          (k) => obj[k] !== undefined && obj[k] !== null && !isBlankTxStr(obj[k]),
        );
        if (definedRb !== undefined) {
          obj["rollbackOnError"] = obj[definedRb];
        }
      }
      delete obj["rollback_on_error"];
      delete obj["atomic"];
      delete obj["allOrNothing"];
      delete obj["all_or_nothing"];
      return obj;
    }
    return unwrapped;
  },
  z
    .object({
      statements: z
        .preprocess(parseStatementArrayInput, z.array(z.string()))
        .describe("Array of SQL statements to execute in order"),
      rollbackOnError: z
        .preprocess(coerceBoolean, z.boolean().optional().default(true))
        .describe("If true, rollback all changes when any statement fails"),
    })
    .strict(),
);

interface StatementResultItem {
  statement: string;
  rowsAffected?: number;
  rowCount?: number;
  rows?: Record<string, unknown>[];
  error?: string;
}

function truncateTransactionResults(results: StatementResultItem[]): void {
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

/**
 * Execute multiple statements in a transaction
 */
export function createExecuteInTransactionTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_transaction_execute",
    description:
      "Execute multiple SQL statements in a single transaction. Automatically commits on success or rolls back on error.",
    group: "transactions",
    outputSchema: TransactionExecuteOutputSchema,
    inputSchema: ExecuteInTransactionSchema,
    annotations: write("Execute in Transaction"),
    requiredScopes: ["write"],
    handler: async (params: unknown, _context: RequestContext) => {
      const queryParams: unknown[] = [];
      let input;
      try {
        input = ExecuteInTransactionSchema.parse(
          params === undefined ? {} : params,
        );
        if (input.statements.length === 0) {
          throw new ValidationError("Must provide at least one SQL statement");
        }

        // Validate that no transaction control, empty, stacked, or unsafe statements are used
        // We use a safe, non-backtracking approach instead of a complex regex to avoid ReDoS
        const txControlRegex = /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i;
        let stmtIdx = 0;
        for (const stmt of input.statements) {
          // Strip leading whitespace, comments, and semicolons manually to avoid ReDoS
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
          if (txControlRegex.test(cleanedStmt)) {
            throw new ValidationError(
              `Transaction control statement found at index ${stmtIdx}. The sqlite_transaction_execute tool automatically manages the transaction. For manual control, use the sqlite_transaction_begin, commit, and rollback tools instead.`,
            );
          }
          validateQuery(stmt, false);
          stmtIdx++;
        }
      } catch (error: unknown) {
        const errObj = formatHandlerError(error);
        return {
          ...errObj,
          message: errObj.error || "Transaction execution failed",
          statementsExecuted: 0,
          results: [],
        };
      }

      const results: StatementResultItem[] = [];
      let executedCount = 0;
      let success = true;

      let transactionStarted = false;
      let savepointCreated = false;
      const savepointName = `txn_exec_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
      const db = adapter.getDatabase();
      const originallyInTransaction = db.inTransaction;

      try {
        if (!originallyInTransaction) {
          adapter.beginTransaction();
          transactionStarted = true;
        } else {
          adapter.savepoint(savepointName);
          savepointCreated = true;
        }

        for (const statement of input.statements) {
          executedCount++;
          try {
            const result = await adapter.executeQuery(statement, queryParams);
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
            results.push(statementResult);

            if (transactionStarted || savepointCreated) {
              if (!adapter.getDatabase().inTransaction) {
                results.push({
                  statement: "ABORTED",
                  error: "Transaction was dropped. Halting further execution.",
                });
                throw new TransactionError("Transaction dropped", "TRANSACTION_ABORTED");
              }
            }
          } catch (error: unknown) {
            const message =
              error instanceof Error ? error.message : String(error);
            results.push({
              statement: truncateStatementSnippet(statement),
              error: message,
            });

            if (input.rollbackOnError) {
              throw error;
            }

            if (transactionStarted || savepointCreated) {
              if (!adapter.getDatabase().inTransaction) {
                results.push({
                  statement: "ABORTED",
                  error: "Transaction was automatically aborted by SQLite. Halting further execution.",
                });
                throw new TransactionError(
                  "Transaction aborted by SQLite",
                  "TRANSACTION_ABORTED",
                  { cause: error instanceof Error ? error : new Error(String(error)) },
                );
              }
            }

            success = false;
          }
        }

        if (transactionStarted) {
          if (adapter.getDatabase().inTransaction) {
            adapter.commitTransaction();
          }
        } else if (savepointCreated) {
          try {
            adapter.releaseSavepoint(savepointName);
          } catch {
            // Ignore if savepoint was already released or rolled back
          }
        }

        truncateTransactionResults(results);

        return {
          success,
          ...(success
            ? {}
            : {
                error: "Transaction completed with errors",
                code: "TRANSACTION_ERROR",
                category: "query",
                suggestion: "Inspect the individual statement results for specific error messages.",
                recoverable: false,
              }),
          message: success
            ? "Transaction completed successfully"
            : "Transaction completed with errors",
          statementsExecuted: executedCount,
          results,
        };
      } catch (error: unknown) {
        let rollbackFailure: string | undefined;
        if (transactionStarted) {
          try {
            if (adapter.getDatabase().inTransaction) {
              adapter.rollbackTransaction();
            } else {
              adapter.clearSchemaCache();
              adapter.emit("schemaChanged");
            }
          } catch (rbError) {
            rollbackFailure =
              rbError instanceof Error ? rbError.message : String(rbError);
          }
        } else if (savepointCreated) {
          try {
            if (adapter.getDatabase().inTransaction) {
              if (input.rollbackOnError) {
                adapter.rollbackToSavepoint(savepointName);
                adapter.releaseSavepoint(savepointName);
              }
            } else {
              adapter.clearSchemaCache();
              adapter.emit("schemaChanged");
            }
          } catch (rbError) {
            rollbackFailure =
              rbError instanceof Error ? rbError.message : String(rbError);
          }
        }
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
    },
  };
}
