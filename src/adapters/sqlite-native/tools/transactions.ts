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
import { isRecord } from "../../../utils/type-guards.js";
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

const isMapInstance = (val: unknown): val is Iterable<[PropertyKey, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

const isSetInstance = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const BEGIN_ALIAS_KEYS = [
  "type", "transactionMode", "transaction_mode", "lockMode", "lock_mode",
  "isolation", "isolationLevel", "isolation_level",
] as const;
const BEGIN_MODE_KEYS = ["mode", ...BEGIN_ALIAS_KEYS] as const;

const hasNonEmptyBeginString = (v: unknown): boolean =>
  typeof v === "string" && unquoteIdentifier(v.trim()).trim().length > 0;

const unwrapSingleBeginModeValue = (val: unknown): unknown => {
  if (isMapInstance(val)) return unwrapSingleBeginModeValue(Object.fromEntries(val));
  if (
    isRecord(val) &&
    Object.keys(val).every((k) => (BEGIN_MODE_KEYS as readonly string[]).includes(k))
  ) {
    for (const k of BEGIN_MODE_KEYS) {
      const innerVal = unwrapSingleBeginModeValue(val[k]);
      if (hasNonEmptyBeginString(innerVal)) return innerVal;
    }
    for (const k of BEGIN_MODE_KEYS) {
      const innerVal = unwrapSingleBeginModeValue(val[k]);
      if (typeof innerVal === "string") return innerVal;
    }
    for (const k of BEGIN_MODE_KEYS) {
      const innerVal = unwrapSingleBeginModeValue(val[k]);
      if (innerVal !== undefined && innerVal !== null) return innerVal;
    }
    return undefined;
  }
  const items = Array.isArray(val)
    ? (val as unknown[])
    : isSetInstance(val)
      ? Array.from(val)
      : undefined;
  if (items !== undefined) {
    if (items.length === 0) return undefined;
    if (items.length === 1) {
      return items[0] === null ? undefined : unwrapSingleBeginModeValue(items[0]);
    }
    const unwrappedItems = items.map((item) => unwrapSingleBeginModeValue(item));
    return (
      unwrappedItems.find((item): item is string => hasNonEmptyBeginString(item)) ??
      unwrappedItems.find((item): item is string => typeof item === "string") ??
      unwrappedItems.find((item) => item !== undefined && item !== null)
    );
  }
  return val;
};

const unwrapBeginCollectionInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) return {};
  if (isMapInstance(rawVal)) return Object.fromEntries(rawVal);
  const topList = isSetInstance(rawVal)
    ? Array.from(rawVal)
    : Array.isArray(rawVal)
      ? (rawVal as unknown[])
      : undefined;
  if (topList !== undefined) {
    if (topList.length === 0) return {};
    if (topList.length === 1) {
      const first = topList[0];
      if (first === undefined || first === null) return {};
      if (isMapInstance(first)) return Object.fromEntries(first);
      return isRecord(first) ? first : { mode: first };
    }
    const merged: Record<string, unknown> = {};
    for (const item of topList) {
      const unwrappedItem = isMapInstance(item) ? Object.fromEntries(item) : item;
      if (isRecord(unwrappedItem)) {
        for (const [k, v] of Object.entries(unwrappedItem)) {
          if (v !== undefined) merged[k] = v;
        }
      } else if (
        typeof unwrappedItem === "string" &&
        (merged["mode"] === undefined || !hasNonEmptyBeginString(merged["mode"]))
      ) {
        merged["mode"] = unwrappedItem;
      }
    }
    return merged;
  }
  return rawVal;
};

// Schemas
const BeginTransactionSchema = z.preprocess(
  (val) => {
    const unwrapped = unwrapBeginCollectionInput(val);
    if (isRecord(unwrapped)) {
      const obj: Record<string, unknown> = { ...unwrapped };
      for (const k of BEGIN_MODE_KEYS) {
        if (k in obj) obj[k] = unwrapSingleBeginModeValue(obj[k]);
      }
      if (obj["mode"] === undefined || !hasNonEmptyBeginString(obj["mode"])) {
        const nonEmptyAlias = BEGIN_ALIAS_KEYS.find((k) => hasNonEmptyBeginString(obj[k]));
        if (nonEmptyAlias !== undefined) {
          obj["mode"] = obj[nonEmptyAlias];
        } else if (obj["mode"] === undefined || obj["mode"] === null) {
          const definedAlias = BEGIN_ALIAS_KEYS.find(
            (k) => obj[k] !== undefined && obj[k] !== null,
          );
          if (definedAlias !== undefined) obj["mode"] = obj[definedAlias];
        }
      }
      for (const k of BEGIN_ALIAS_KEYS) Reflect.deleteProperty(obj, k);
      return obj;
    }
    return unwrapped;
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
          z.enum(["deferred", "immediate", "exclusive"]).optional().default("deferred"),
        )
        .describe(
          "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
        ),
    })
    .strict(),
);

const StatusTransactionSchema = z.preprocess(
  (val) => {
    if (val === undefined) return {};
    if (isMapInstance(val)) return Object.fromEntries(val);
    const listVal = isSetInstance(val)
      ? Array.from(val)
      : Array.isArray(val)
        ? (val as unknown[])
        : undefined;
    if (listVal !== undefined) {
      if (listVal.length === 0) return {};
      if (listVal.length === 1) {
        const first = listVal[0];
        if (first === undefined || first === null) return {};
        if (isMapInstance(first)) return Object.fromEntries(first);
        if (isRecord(first)) return first;
      }
    }
    return val;
  },
  z.object({}).strict(),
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
    inputSchema: StatusTransactionSchema,
    outputSchema: TransactionStatusOutputSchema,
    annotations: readOnly("Transaction Status"),
    requiredScopes: ["read"],
    handler: (params: unknown, _context: RequestContext) => {
      try {
        StatusTransactionSchema.parse(params);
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
