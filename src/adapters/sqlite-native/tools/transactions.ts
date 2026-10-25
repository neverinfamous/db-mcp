/**
 * Transaction Tools for Native SQLite Adapter
 *
 * Provides transaction control tools for complex multi-statement operations.
 */

import { z } from "zod";
import type { RequestContext, ToolDefinition } from "../../../types/index.js";
import { readOnly, write } from "../../../utils/annotations.js";
import {
    formatHandlerError,
} from "../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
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
import { createExecuteInTransactionTool } from "./transaction-execute.js";

// Schemas
const BeginTransactionSchema = z.preprocess(
  (val) => {
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const obj = { ...(val as Record<string, unknown>) };
      const hasNonEmptyString = (v: unknown): boolean =>
        typeof v === "string" && unquoteIdentifier(v.trim()).trim().length > 0;
      if (obj["mode"] === undefined || !hasNonEmptyString(obj["mode"])) {
        const aliasKeys = [
          "type",
          "transactionMode",
          "transaction_mode",
          "lockMode",
          "lock_mode",
          "isolation",
          "isolationLevel",
          "isolation_level",
        ];
        const nonEmptyAlias = aliasKeys.find((k) => hasNonEmptyString(obj[k]));
        if (nonEmptyAlias !== undefined) {
          obj["mode"] = obj[nonEmptyAlias];
        } else if (obj["mode"] === undefined || obj["mode"] === null) {
          const definedAlias = aliasKeys.find(
            (k) => obj[k] !== undefined && obj[k] !== null,
          );
          if (definedAlias !== undefined) {
            obj["mode"] = obj[definedAlias];
          }
        }
      }
      delete obj["type"];
      delete obj["transactionMode"];
      delete obj["transaction_mode"];
      delete obj["lockMode"];
      delete obj["lock_mode"];
      delete obj["isolation"];
      delete obj["isolationLevel"];
      delete obj["isolation_level"];
      return obj;
    }
    return val;
  },
  z
    .object({
      mode: z
        .preprocess(
          (val) =>
            val === null
              ? undefined
              : typeof val === "string"
                ? unquoteIdentifier(val.trim()).trim().toLowerCase()
                : val,
          z
            .enum(["deferred", "immediate", "exclusive"])
            .optional()
            .default("deferred"),
        )
        .describe(
          "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
        ),
    })
    .strict(),
);

const SavepointSchema = z.preprocess(
  (val) => {
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const obj = { ...(val as Record<string, unknown>) };
      const hasNonEmptyString = (v: unknown): boolean =>
        typeof v === "string" && unquoteIdentifier(v.trim()).trim().length > 0;
      if (obj["name"] === undefined || !hasNonEmptyString(obj["name"])) {
        const aliasKeys = ["savepoint", "savepointName", "savepoint_name", "target", "to"];
        const nonEmptyAlias = aliasKeys.find((k) => hasNonEmptyString(obj[k]));
        if (nonEmptyAlias !== undefined) {
          obj["name"] = obj[nonEmptyAlias];
        } else if (obj["name"] === undefined || obj["name"] === null) {
          const definedAlias = aliasKeys.find(
            (k) => obj[k] !== undefined && obj[k] !== null,
          );
          if (definedAlias !== undefined) {
            obj["name"] = obj[definedAlias];
          }
        }
      }
      delete obj["savepoint"];
      delete obj["savepointName"];
      delete obj["savepoint_name"];
      delete obj["target"];
      delete obj["to"];
      return obj;
    }
    return val;
  },
  z.object({
    name: z
      .string()
      .min(1)
      .max(260)
      .regex(/^[^\0]*$/, "Savepoint name cannot contain null bytes")
      .transform((s) => unquoteIdentifier(s.trim()).trim())
      .refine((s) => s.length > 0, "Savepoint name cannot be empty or whitespace-only")
      .refine((s) => s.length <= 255, "Savepoint name cannot exceed 255 characters")
      .describe("Savepoint name"),
  }).strict()
);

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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = BeginTransactionSchema.parse(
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
    inputSchema: z.object({}).strict(),
    outputSchema: TransactionStatusOutputSchema,
    annotations: readOnly("Transaction Status"),
    requiredScopes: ["read"],
    handler: (params: unknown, _context: RequestContext) => {
      try {
        z.object({})
          .strict()
          .parse(params === undefined ? {} : params);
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
    inputSchema: z.object({}).strict(),
    outputSchema: TransactionCommitOutputSchema,
    annotations: write("Commit Transaction"),
    requiredScopes: ["write"],
    handler: (params: unknown, _context: RequestContext) => {
      try {
        z.object({})
          .strict()
          .parse(params === undefined ? {} : params);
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
    inputSchema: z.object({}).strict(),
    annotations: write("Rollback Transaction"),
    requiredScopes: ["write"],
    handler: (params: unknown, _context: RequestContext) => {
      try {
        z.object({})
          .strict()
          .parse(params === undefined ? {} : params);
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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = SavepointSchema.parse(params);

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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = SavepointSchema.parse(params);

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
    handler: (params: unknown, _context: RequestContext) => {
      try {
        const input = SavepointSchema.parse(params);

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
