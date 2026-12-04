/**
 * Transaction Tools for Native SQLite Adapter
 *
 * Provides transaction control tools for complex multi-statement operations.
 */

import type { RequestContext, ToolDefinition } from "../../../types/index.js";
import { readOnly, write } from "../../../utils/annotations.js";
import {
    formatHandlerError,
} from "../../../utils/errors/index.js";
import {
    TransactionBeginOutputSchema,
    TransactionCommitOutputSchema,
    TransactionReleaseOutputSchema,
    TransactionRollbackOutputSchema,
    TransactionRollbackToOutputSchema,
    TransactionSavepointOutputSchema,
    TransactionStatusOutputSchema,
} from "../../sqlite/schemas/index.js";
import type { NativeSqliteAdapter } from "../native-sqlite-adapter.js";
import {
  createExecuteInTransactionTool,
  ExecuteInTransactionCodeModeValidationSchema,
  ExecuteInTransactionDirectPostPreprocessSchema,
  ExecuteInTransactionSchema,
  ExecuteInTransactionValidationSchema,
} from "./transaction-execute.js";
import {
  BeginTransactionCodeModeValidationSchema,
  BeginTransactionSchema,
  BeginTransactionValidationSchema,
  SavepointCodeModeValidationSchema,
  SavepointSchema,
  SavepointValidationSchema,
  type SavepointValidationInput,
  StatusTransactionCodeModeValidationSchema,
  StatusTransactionSchema,
  StatusTransactionValidationSchema,
} from "./transaction-schemas.js";

export {
  BeginTransactionCodeModeValidationSchema,
  BeginTransactionSchema,
  BeginTransactionValidationSchema,
  ExecuteInTransactionCodeModeValidationSchema,
  ExecuteInTransactionDirectPostPreprocessSchema,
  ExecuteInTransactionSchema,
  ExecuteInTransactionValidationSchema,
  SavepointCodeModeValidationSchema,
  SavepointSchema,
  SavepointValidationSchema,
  StatusTransactionCodeModeValidationSchema,
  StatusTransactionSchema,
  StatusTransactionValidationSchema,
};

/**
 * Parse savepoint tool inputs, gating Code Mode container/alias heuristics
 * behind `context.isCodeMode === true` so direct MCP validates literally.
 */
function parseSavepointInput(
  params: unknown,
  context: RequestContext,
): SavepointValidationInput {
  const validationSchema =
    context.isCodeMode === true
      ? SavepointCodeModeValidationSchema
      : SavepointValidationSchema;
  return validationSchema.parse(params);
}

/**
 * Get all transaction tools
 */
export function getTransactionTools(
  adapter: NativeSqliteAdapter,
): ToolDefinition[] {
  return [
    createBeginTransactionTool(adapter),
    createTransactionStatusTool(adapter),
    createCommitTransactionTool(adapter),
    createRollbackTransactionTool(adapter),
    createSavepointTool(adapter),
    createReleaseSavepointTool(adapter),
    createRollbackToSavepointTool(adapter),
    createExecuteInTransactionTool(adapter),
  ];
}

/**
 * Begin transaction
 */
function createBeginTransactionTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_begin",
    description:
      "Begin a new transaction. Use immediate or exclusive mode for write-heavy operations.",
    group: "transactions",
    inputSchema: BeginTransactionSchema,
    outputSchema: TransactionBeginOutputSchema,
    annotations: write("Begin Transaction"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const validationSchema =
          context.isCodeMode === true
            ? BeginTransactionCodeModeValidationSchema
            : BeginTransactionValidationSchema;
        const input = validationSchema.parse(
          params === undefined ? {} : params,
        );

        const mode = input.mode.toUpperCase();
        adapter.beginTransaction(mode);

        return Promise.resolve({
          success: true,
          message: `Transaction started (${input.mode} mode)`,
          mode: input.mode,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Transaction status — read-only check
 */
function createTransactionStatusTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_status",
    description:
      "Check whether a transaction is currently active. " +
      "Returns status and a boolean flag. Read-only — does not alter transaction state.",
    group: "transactions",
    inputSchema: StatusTransactionSchema,
    outputSchema: TransactionStatusOutputSchema,
    annotations: readOnly("Transaction Status"),
    requiredScopes: ["read"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const validationSchema =
          context.isCodeMode === true
            ? StatusTransactionCodeModeValidationSchema
            : StatusTransactionValidationSchema;
        validationSchema.parse(
          params === undefined ? {} : params,
        );
        const db = adapter.getDatabase();
        const active = db.inTransaction;

        return Promise.resolve({
          success: true,
          status: active ? "active" : "none",
          active,
          message: active
            ? "A transaction is currently active."
            : "No transaction is active.",
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Commit transaction
 */
function createCommitTransactionTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_commit",
    description:
      "Commit the current transaction, making all changes permanent.",
    group: "transactions",
    inputSchema: StatusTransactionSchema,
    outputSchema: TransactionCommitOutputSchema,
    annotations: write("Commit Transaction"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const validationSchema =
          context.isCodeMode === true
            ? StatusTransactionCodeModeValidationSchema
            : StatusTransactionValidationSchema;
        validationSchema.parse(
          params === undefined ? {} : params,
        );
        adapter.commitTransaction();

        return Promise.resolve({
          success: true,
          message: "Transaction committed",
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Rollback transaction
 */
function createRollbackTransactionTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_rollback",
    description: "Rollback the current transaction, discarding all changes.",
    group: "transactions",
    outputSchema: TransactionRollbackOutputSchema,
    inputSchema: StatusTransactionSchema,
    annotations: write("Rollback Transaction"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const validationSchema =
          context.isCodeMode === true
            ? StatusTransactionCodeModeValidationSchema
            : StatusTransactionValidationSchema;
        validationSchema.parse(
          params === undefined ? {} : params,
        );
        adapter.rollbackTransaction();

        return Promise.resolve({
          success: true,
          message: "Transaction rolled back",
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Create savepoint
 */
function createSavepointTool(adapter: NativeSqliteAdapter): ToolDefinition {
  return {
    name: "sqlite_transaction_savepoint",
    description:
      "Create a savepoint within the current transaction for partial rollback.",
    group: "transactions",
    outputSchema: TransactionSavepointOutputSchema,
    inputSchema: SavepointSchema,
    annotations: write("Create Savepoint"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const input = parseSavepointInput(params, context);

        adapter.savepoint(input.name);

        return Promise.resolve({
          success: true,
          message: `Savepoint '${input.name}' created`,
          name: input.name,
          savepoint: input.name,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Release savepoint
 */
function createReleaseSavepointTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_release",
    description:
      "Release a savepoint, keeping the changes made since it was created.",
    group: "transactions",
    inputSchema: SavepointSchema,
    outputSchema: TransactionReleaseOutputSchema,
    annotations: write("Release Savepoint"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const input = parseSavepointInput(params, context);

        adapter.releaseSavepoint(input.name);

        return Promise.resolve({
          success: true,
          message: `Savepoint '${input.name}' released`,
          name: input.name,
          savepoint: input.name,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}

/**
 * Rollback to savepoint
 */
function createRollbackToSavepointTool(
  adapter: NativeSqliteAdapter,
): ToolDefinition {
  return {
    name: "sqlite_transaction_rollback_to",
    description:
      "Rollback to a savepoint, discarding changes made after it was created.",
    group: "transactions",
    inputSchema: SavepointSchema,
    outputSchema: TransactionRollbackToOutputSchema,
    annotations: write("Rollback to Savepoint"),
    requiredScopes: ["write"],
    handler: (params: unknown, context: RequestContext) => {
      try {
        const input = parseSavepointInput(params, context);

        adapter.rollbackToSavepoint(input.name);

        return Promise.resolve({
          success: true,
          message: `Rolled back to savepoint '${input.name}'`,
          name: input.name,
          savepoint: input.name,
        });
      } catch (error: unknown) {
        return Promise.resolve(formatHandlerError(error));
      }
    },
  };
}
