import { z } from "zod";
import type { RequestContext, ToolDefinition } from "../../../types/index.js";
import { write } from "../../../utils/annotations.js";
import { formatHandlerError, ValidationError, TransactionError } from "../../../utils/errors/index.js";
import { TransactionExecuteOutputSchema } from "../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";

const coerceBoolean = (val: unknown): unknown => {
  if (typeof val === "string") {
    const lower = val.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
  }
  return val;
};

const ExecuteInTransactionSchema = z.object({
      statements: z
        .preprocess(
          (val) => (typeof val === "string" ? [val] : Array.isArray(val) ? (val as unknown[]) : []),
          z.array(z.string())
        )
        .describe("Array of SQL statements to execute in order"),
      rollbackOnError: z
        .preprocess(
          coerceBoolean,
          z.boolean().optional().default(true)
        )
        .describe("If true, rollback all changes when any statement fails"),
    }).strict();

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
        input = ExecuteInTransactionSchema.parse(params);
        if (input.statements.length === 0) {
          throw new ValidationError("Must provide at least one SQL statement");
        }

        // Validate that no transaction control statements are used
        // We use a safe, non-backtracking approach instead of a complex regex to avoid ReDoS
        const txControlRegex = /^(?:BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|END)\b/i;
        let stmtIdx = 0;
        for (const stmt of input.statements) {
          if (stmt) {
            // Strip leading whitespace and comments manually to avoid ReDoS
            let cleanedStmt = stmt.trimStart();
            let changed = true;
            while (changed) {
              changed = false;
              if (cleanedStmt.startsWith('--')) {
                const newlineIdx = cleanedStmt.indexOf('\n');
                cleanedStmt = newlineIdx !== -1 ? cleanedStmt.substring(newlineIdx + 1).trimStart() : '';
                changed = true;
              } else if (cleanedStmt.startsWith('/*')) {
                const closeIdx = cleanedStmt.indexOf('*/');
                cleanedStmt = closeIdx !== -1 ? cleanedStmt.substring(closeIdx + 2).trimStart() : '';
                changed = true;
              }
            }
            if (txControlRegex.test(cleanedStmt)) {
              throw new ValidationError(`Transaction control statement found at index ${stmtIdx}. The sqlite_transaction_execute tool automatically manages the transaction. For manual control, use the sqlite_transaction_begin, commit, and rollback tools instead.`);
            }
          }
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

      const results: {
        statement: string;
        rowsAffected?: number;
        rowCount?: number;
        rows?: Record<string, unknown>[];
        error?: string;
      }[] = [];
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
          try {
            const result = await adapter.executeQuery(statement, queryParams);
            const statementResult: {
              statement: string;
              rowsAffected?: number;
              rowCount?: number;
              rows?: Record<string, unknown>[];
              error?: string;
            } = {
              statement:
                statement.substring(0, 100) +
                (statement.length > 100 ? "..." : ""),
            };

            if (result.rows && result.rows.length > 0) {
              statementResult.rowCount = result.rows.length;
              if (result.rows.length > 50) {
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
              statement:
                statement.substring(0, 100) +
                (statement.length > 100 ? "..." : ""),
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
                throw new TransactionError("Transaction aborted by SQLite", "TRANSACTION_ABORTED", { cause: error instanceof Error ? error : new Error(String(error)) });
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

        if (results.length > 50) {
          const originalLength = results.length;
          const errors = results.filter(r => r.error);
          
          if (errors.length > 0) {
            const successes = results.filter(r => !r.error);
            results.length = 0;
            if (errors.length >= 50) {
              results.push(...errors.slice(0, 50));
              results.push({
                statement: "TRUNCATED",
                error: `Results array truncated. Omitted ${originalLength - 50} results. Showing only errors.`,
              });
            } else {
              const successesToKeep = 49 - errors.length;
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

        return {
          success,
          ...(success ? {} : {
            error: "Transaction completed with errors",
            code: "TRANSACTION_ERROR",
            category: "query",
            recoverable: false,
          }),
          message: success
            ? "Transaction completed successfully"
            : "Transaction completed with errors",
          statementsExecuted: input.statements.length,
          results,
        };
      } catch (error: unknown) {
        let rollbackFailure: string | undefined;
        if (transactionStarted) {
          try {
            if (adapter.getDatabase().inTransaction) {
              adapter.rollbackTransaction();
            }
          } catch (rbError) {
            rollbackFailure =
              rbError instanceof Error ? rbError.message : String(rbError);
          }
        } else if (savepointCreated && input.rollbackOnError) {
          try {
            if (adapter.getDatabase().inTransaction) {
              adapter.rollbackToSavepoint(savepointName);
              adapter.releaseSavepoint(savepointName);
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

        const totalExecuted = results.length;
        if (results.length > 50) {
          const originalLength = results.length;
          const errors = results.filter(r => r.error);
          
          if (errors.length > 0) {
            const successes = results.filter(r => !r.error);
            results.length = 0;
            if (errors.length >= 50) {
              results.push(...errors.slice(0, 50));
              results.push({
                statement: "TRUNCATED",
                error: `Results array truncated. Omitted ${originalLength - 50} results. Showing only errors.`,
              });
            } else {
              const successesToKeep = 49 - errors.length;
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

        return {
          ...formatted,
          error: formatted.error ?? rollbackMessage,
          message: rollbackMessage,
          statementsExecuted: totalExecuted,
          results,
        };
      }
    },
    };
}
