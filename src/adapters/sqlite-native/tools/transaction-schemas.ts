/**
 * Dual-Schema Contracts & Input Normalization for Native SQLite Transaction Tools
 *
 * - `BeginTransactionSchema` / `StatusTransactionSchema` / `SavepointSchema`:
 *   top-level `.strict()` ZodObjects without top-level `z.preprocess()` or
 *   field-level `.default(...)` so MCP `tools/list` emits full JSON Schema
 *   properties, descriptions, and `additionalProperties: false` without
 *   clobbering aliases during SDK pre-parse.
 * - `*ValidationSchema`: Direct MCP handler validation schemas validating
 *   plain objects literally and rejecting containers (`Map`/`Set`/`Array`),
 *   non-plain JS objects (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`, custom
 *   class instances), `Symbol` keys, own `__proto__`, and unknown keys.
 * - `*CodeModeValidationSchema`: Code Mode handler validation schemas
 *   preserving collection/alias/positional normalization when
 *   `context.isCodeMode === true`.
 */

import { z } from "zod";
import {
  hasNonPlainTxValue,
  isMapLike as isMapInstance,
  isNonPlainTxObject,
  isSetLike as isSetInstance,
} from "../../../codemode/normalization/groups/transactions.js";
import { mergeZeroArgOptions } from "../../../codemode/normalization/primitives.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../utils/type-guards.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects or invalid containers appear */
export const INVALID_TX_INPUT = Symbol.for("db-mcp.invalid-tx-input");

export {
  hasNonPlainTxValue,
  isMapInstance,
  isNonPlainTxObject,
  isSetInstance,
};

export const BEGIN_ALIAS_KEYS = [
  "type",
  "transactionMode",
  "transaction_mode",
  "lockMode",
  "lock_mode",
  "isolation",
  "isolationLevel",
  "isolation_level",
] as const;

export const BEGIN_MODE_KEYS = ["mode", ...BEGIN_ALIAS_KEYS] as const;

export const SAVEPOINT_ALIAS_KEYS = [
  "savepoint",
  "savepointName",
  "savepoint_name",
  "target",
  "to",
] as const;

export const SAVEPOINT_NAME_KEYS = ["name", ...SAVEPOINT_ALIAS_KEYS] as const;

const hasOwnProtoKey = (val: object): boolean =>
  Object.prototype.hasOwnProperty.call(val, "__proto__");

const defineOwnProp = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const clonePlainRecord = (
  val: Record<string, unknown>,
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(val)) {
    defineOwnProp(out, key, val[key]);
  }
  return out;
};

const hasNonEmptyUnquotedString = (v: unknown): boolean =>
  typeof v === "string" && unquoteIdentifier(v.trim()).trim().length > 0;

const unwrapSingleFieldValue = (
  val: unknown,
  allKeys: readonly string[],
): unknown => {
  if (isMapInstance(val)) {
    return unwrapSingleFieldValue(Object.fromEntries(val), allKeys);
  }
  if (
    isRecord(val) &&
    Object.keys(val).every((k) => allKeys.includes(k))
  ) {
    for (const k of allKeys) {
      const innerVal = unwrapSingleFieldValue(val[k], allKeys);
      if (hasNonEmptyUnquotedString(innerVal)) return innerVal;
    }
    for (const k of allKeys) {
      const innerVal = unwrapSingleFieldValue(val[k], allKeys);
      if (typeof innerVal === "string") return innerVal;
    }
    for (const k of allKeys) {
      const innerVal = unwrapSingleFieldValue(val[k], allKeys);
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
      return items[0] === null
        ? undefined
        : unwrapSingleFieldValue(items[0], allKeys);
    }
    const unwrappedItems = items.map((item) =>
      unwrapSingleFieldValue(item, allKeys),
    );
    return (
      unwrappedItems.find((item): item is string =>
        hasNonEmptyUnquotedString(item),
      ) ??
      unwrappedItems.find((item): item is string => typeof item === "string") ??
      unwrappedItems.find((item) => item !== undefined && item !== null)
    );
  }
  return val;
};

const unwrapTxCollectionInput = (
  rawVal: unknown,
  primaryKey: string,
  allowNullTopLevel: boolean,
): unknown => {
  if (rawVal === undefined || (allowNullTopLevel && rawVal === null)) {
    return {};
  }
  if (rawVal === null) return null;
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
      return isRecord(first) ? first : { [primaryKey]: first };
    }
    const merged: Record<string, unknown> = {};
    for (const item of topList) {
      if (isRecord(item) && hasOwnProtoKey(item)) {
        return INVALID_TX_INPUT;
      }
      if (isMapInstance(item)) {
        for (const [k] of item) {
          if (k === "__proto__") return INVALID_TX_INPUT;
        }
      }
      const unwrappedItem = isMapInstance(item)
        ? Object.fromEntries(item)
        : item;
      if (isRecord(unwrappedItem)) {
        if (hasOwnProtoKey(unwrappedItem)) {
          return INVALID_TX_INPUT;
        }
        for (const [k, v] of Object.entries(unwrappedItem)) {
          if (v !== undefined || !(k in merged)) {
            defineOwnProp(merged, k, v);
          }
        }
      } else if (
        typeof unwrappedItem === "string" &&
        (merged[primaryKey] === undefined ||
          (typeof merged[primaryKey] === "string" &&
            !hasNonEmptyUnquotedString(merged[primaryKey])))
      ) {
        merged[primaryKey] = unwrappedItem;
      } else if (
        unwrappedItem !== undefined &&
        unwrappedItem !== null &&
        merged[primaryKey] === undefined
      ) {
        merged[primaryKey] = unwrappedItem;
      }
    }
    return merged;
  }
  return rawVal;
};

export const preprocessSingleStringTxSchema = (
  rawVal: unknown,
  primaryKey: string,
  aliasKeys: readonly string[],
  allKeys: readonly string[],
  allowNullTopLevel: boolean,
): unknown => {
  if (hasNonPlainTxValue(rawVal)) {
    return INVALID_TX_INPUT;
  }
  const unwrapped = unwrapTxCollectionInput(
    rawVal,
    primaryKey,
    allowNullTopLevel,
  );
  if (unwrapped === INVALID_TX_INPUT) {
    return INVALID_TX_INPUT;
  }
  if (isRecord(unwrapped)) {
    if (hasOwnProtoKey(unwrapped)) {
      return INVALID_TX_INPUT;
    }
    const obj = clonePlainRecord(unwrapped);
    for (const k of allKeys) {
      if (k in obj) obj[k] = unwrapSingleFieldValue(obj[k], allKeys);
    }
    if (
      obj[primaryKey] === undefined ||
      !hasNonEmptyUnquotedString(obj[primaryKey])
    ) {
      const nonEmptyAlias = aliasKeys.find((k) =>
        hasNonEmptyUnquotedString(obj[k]),
      );
      if (nonEmptyAlias !== undefined) {
        obj[primaryKey] = obj[nonEmptyAlias];
      } else if (obj[primaryKey] === undefined || obj[primaryKey] === null) {
        const definedAlias = aliasKeys.find(
          (k) => obj[k] !== undefined && obj[k] !== null,
        );
        if (definedAlias !== undefined) obj[primaryKey] = obj[definedAlias];
      }
    }
    for (const k of aliasKeys) Reflect.deleteProperty(obj, k);
    return obj;
  }
  return unwrapped;
};

export const preprocessDirectBeginTransactionInput = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasOwnProtoKey(rawVal) ||
    hasNonPlainTxValue(rawVal)
  ) {
    return INVALID_TX_INPUT;
  }

  const obj = clonePlainRecord(rawVal);
  if (obj["mode"] === undefined || obj["mode"] === null) {
    const definedAlias = BEGIN_ALIAS_KEYS.find(
      (k) => obj[k] !== undefined && obj[k] !== null,
    );
    if (definedAlias !== undefined) {
      defineOwnProp(obj, "mode", obj[definedAlias]);
    } else {
      Reflect.deleteProperty(obj, "mode");
    }
  }
  for (const k of BEGIN_ALIAS_KEYS) {
    Reflect.deleteProperty(obj, k);
  }
  return obj;
};

export const preprocessDirectStatusTransactionInput = (
  val: unknown,
): unknown => {
  if (val === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(val) ||
    !isRecord(val) ||
    hasOwnProtoKey(val) ||
    hasNonPlainTxValue(val)
  ) {
    return INVALID_TX_INPUT;
  }
  return clonePlainRecord(val);
};

export const preprocessStatusTransactionInput = (val: unknown): unknown => {
  if (val === undefined) return {};
  if (hasNonPlainTxValue(val)) return INVALID_TX_INPUT;
  if (isMapInstance(val)) {
    if (hasExtraContainerProperties(val, false)) return INVALID_TX_INPUT;
    const out: Record<string, unknown> = {};
    for (const [k, v] of val) {
      if (
        typeof k === "symbol" ||
        (typeof k === "object" && k !== null) ||
        String(k) === "__proto__"
      ) {
        return INVALID_TX_INPUT;
      }
      defineOwnProp(out, String(k), v);
    }
    return out;
  }
  const listVal = isSetInstance(val)
    ? Array.from(val)
    : Array.isArray(val)
      ? (val as unknown[])
      : undefined;
  if (listVal !== undefined) {
    const merged = mergeZeroArgOptions(listVal);
    return merged ?? INVALID_TX_INPUT;
  }
  if (!isRecord(val) || !isPlainZeroArgObject(val) || hasOwnProtoKey(val)) {
    return INVALID_TX_INPUT;
  }
  return clonePlainRecord(val);
};

export const coerceBeginModeField = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    return unquoteIdentifier(val.trim()).trim().toLowerCase();
  }
  return val;
};

const BeginModeRegistrationField = z.preprocess(
  coerceBeginModeField,
  z.enum(["deferred", "immediate", "exclusive"]).optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for `sqlite_transaction_begin`.
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases.
 */
export const BeginTransactionSchema = z
  .object({
    mode: BeginModeRegistrationField.describe(
      "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
    ),
    type: BeginModeRegistrationField.describe("Alias for mode"),
    transactionMode: BeginModeRegistrationField.describe("Alias for mode"),
    transaction_mode: BeginModeRegistrationField.describe("Alias for mode"),
    lockMode: BeginModeRegistrationField.describe("Alias for mode"),
    lock_mode: BeginModeRegistrationField.describe("Alias for mode"),
    isolation: BeginModeRegistrationField.describe("Alias for mode"),
    isolationLevel: BeginModeRegistrationField.describe("Alias for mode"),
    isolation_level: BeginModeRegistrationField.describe("Alias for mode"),
  })
  .strict();

export const BeginTransactionPostPreprocessSchema = z
  .object({
    mode: z
      .preprocess(
        coerceBeginModeField,
        z
          .enum(["deferred", "immediate", "exclusive"])
          .optional()
          .default("deferred"),
      )
      .describe(
        "Transaction mode: deferred waits for first write, immediate acquires lock immediately, exclusive blocks all access",
      ),
  })
  .strict();

export const BeginTransactionValidationSchema = z.preprocess(
  preprocessDirectBeginTransactionInput,
  BeginTransactionPostPreprocessSchema,
);

export const BeginTransactionCodeModeValidationSchema = z.preprocess(
  (val) =>
    preprocessSingleStringTxSchema(
      val,
      "mode",
      BEGIN_ALIAS_KEYS,
      BEGIN_MODE_KEYS,
      true,
    ),
  BeginTransactionPostPreprocessSchema,
);

/**
 * [BOUNDARY] MCP SDK registration schema for zero-argument transaction
 * control tools (`sqlite_transaction_status`, `commit`, `rollback`).
 */
export const StatusTransactionSchema = z.object({}).strict();

export const StatusTransactionValidationSchema = z.preprocess(
  preprocessDirectStatusTransactionInput,
  StatusTransactionSchema,
);

export const StatusTransactionCodeModeValidationSchema = z.preprocess(
  preprocessStatusTransactionInput,
  StatusTransactionSchema,
);

const SavepointRegistrationField = z.preprocess(
  (val: unknown) => (val === null ? undefined : val),
  z.string().optional(),
);

/**
 * [BOUNDARY] MCP SDK registration schema for savepoint transaction tools
 * (`sqlite_transaction_savepoint`, `sqlite_transaction_release`,
 * `sqlite_transaction_rollback_to`).
 * Top-level `.strict()` ZodObject without top-level `z.preprocess()` or
 * field-level `.default(...)` so `tools/list` exposes full properties,
 * descriptions, and `additionalProperties: false` without clobbering aliases.
 */
export const SavepointSchema = z
  .object({
    name: SavepointRegistrationField.describe(
      "Savepoint name (required unless provided via an alias)",
    ),
    savepoint: SavepointRegistrationField.describe("Alias for name"),
    savepointName: SavepointRegistrationField.describe("Alias for name"),
    savepoint_name: SavepointRegistrationField.describe("Alias for name"),
    target: SavepointRegistrationField.describe("Alias for name"),
    to: SavepointRegistrationField.describe("Alias for name"),
  })
  .strict();

export const SavepointPostPreprocessSchema = z
  .object({
    name: z
      .string()
      .min(1)
      .regex(/^[^\0]*$/, "Savepoint name cannot contain null bytes")
      .transform((s) => unquoteIdentifier(s.trim()).trim())
      .refine(
        (s) => s.length > 0,
        "Savepoint name cannot be empty or whitespace-only",
      )
      .refine(
        (s) => s.length <= 255,
        "Savepoint name cannot exceed 255 characters",
      )
      .describe("Savepoint name"),
  })
  .strict();

export const SavepointValidationSchema = z.preprocess(
  (val) =>
    preprocessSingleStringTxSchema(
      val,
      "name",
      SAVEPOINT_ALIAS_KEYS,
      SAVEPOINT_NAME_KEYS,
      false,
    ),
  SavepointPostPreprocessSchema,
);

export type BeginTransactionInput = z.infer<typeof BeginTransactionSchema>;
export type BeginTransactionValidationInput = z.infer<
  typeof BeginTransactionValidationSchema
>;
export type StatusTransactionInput = z.infer<typeof StatusTransactionSchema>;
export type StatusTransactionValidationInput = z.infer<
  typeof StatusTransactionValidationSchema
>;
export type SavepointInput = z.infer<typeof SavepointSchema>;
export type SavepointValidationInput = z.infer<
  typeof SavepointValidationSchema
>;
