import type { RequestContext, ToolDefinition } from "../../../types/index.js";
import { write } from "../../../utils/annotations.js";
import {
  formatHandlerError,
  type ErrorResponse,
} from "../../../utils/errors/index.js";
import { TransactionExecuteOutputSchema } from "../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";
import { runAsyncChunkLoop } from "../../sqlite-helpers.js";
import {
  ExecuteInTransactionCodeModeValidationSchema,
  ExecuteInTransactionDirectPostPreprocessSchema,
  ExecuteInTransactionPostPreprocessSchema,
  ExecuteInTransactionSchema,
  ExecuteInTransactionValidationSchema,
} from "./transaction-execute-schema.js";
import {
  executeSingleTxStatement,
  finalizeActiveTransaction,
  formatTxRollbackResponse,
  truncateTransactionResults,
  validateTransactionStatements,
  type StatementResultItem,
  type TxExecutionState,
} from "./transaction-execute-helpers.js";

export {
  ExecuteInTransactionCodeModeValidationSchema,
  ExecuteInTransactionDirectPostPreprocessSchema,
  ExecuteInTransactionPostPreprocessSchema,
  ExecuteInTransactionSchema,
  ExecuteInTransactionValidationSchema,
};

function parseExecuteTransactionInput(
  params: unknown,
  context: RequestContext,
):
  | {
      ok: true;
      input: ReturnType<typeof ExecuteInTransactionValidationSchema.parse>;
    }
  | { ok: false; response: Record<string, unknown> } {
  try {
    const validationSchema =
      context.isCodeMode === true
        ? ExecuteInTransactionCodeModeValidationSchema
        : ExecuteInTransactionValidationSchema;
    const input = validationSchema.parse(params === undefined ? {} : params);
    validateTransactionStatements(input.statements);
    return { ok: true, input };
  } catch (error: unknown) {
    const errObj = formatHandlerError(error);
    return {
      ok: false,
      response: {
        ...errObj,
        message: errObj.error || "Transaction execution failed",
        statementsExecuted: 0,
        results: [],
      },
    };
  }
}

async function handleExecuteInTransaction(
  adapter: NativeSqliteAdapter,
  params: unknown,
  context: RequestContext,
): Promise<Record<string, unknown> | ErrorResponse> {
  const parsed = parseExecuteTransactionInput(params, context);
  if (!parsed.ok) {
    return parsed.response;
  }
  const { input } = parsed;
  const queryParams: unknown[] = [];
  const results: StatementResultItem[] = [];
  const state: TxExecutionState = { executedCount: 0, success: true };
  let transactionStarted = false;
  let savepointCreated = false;
  const savepointName = `txn_exec_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;

  try {
    const db = adapter.getDatabase();
    if (!db.inTransaction) {
      adapter.beginTransaction();
      transactionStarted = true;
    } else {
      adapter.savepoint(savepointName);
      savepointCreated = true;
    }
    const hasTxOrSavepoint = transactionStarted || savepointCreated;

    let stmtIdx = 0;
    await runAsyncChunkLoop(async () => {
      const statement = input.statements[stmtIdx++];
      if (statement === undefined) {
        return false;
      }
      await executeSingleTxStatement(
        adapter, statement, queryParams, results,
        input.rollbackOnError, hasTxOrSavepoint, state,
      );
      return stmtIdx < input.statements.length;
    });

    finalizeActiveTransaction(
      adapter,
      transactionStarted,
      savepointCreated,
      savepointName,
    );
    truncateTransactionResults(results);

    return {
      success: state.success,
      ...(state.success
        ? {}
        : {
            error: "Transaction completed with errors",
            code: "TRANSACTION_ERROR",
            category: "query",
            suggestion:
              "Inspect the individual statement results for specific error messages.",
            recoverable: false,
          }),
      message: state.success
        ? "Transaction completed successfully"
        : "Transaction completed with errors",
      statementsExecuted: state.executedCount,
      results,
    };
  } catch (error: unknown) {
    return formatTxRollbackResponse(
      adapter,
      error,
      input.rollbackOnError,
      transactionStarted,
      savepointCreated,
      savepointName,
      results,
      state.executedCount,
    );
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
    handler: (params: unknown, context: RequestContext) =>
      handleExecuteInTransaction(adapter, params, context),
  };
}
