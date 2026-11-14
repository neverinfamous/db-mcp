/**
 * Dual-Schema Contracts & Input Normalization for Native SQLite Transaction Tools
 *
 * - `BeginTransactionSchema` / `StatusTransactionSchema` / `SavepointSchema`:
 *   top-level `.strict()` ZodObjects without top-level `z.preprocess()` or
 *   field-level `.default(...)` so MCP `tools/list` emits full JSON Schema
 *   properties, descriptions, and `additionalProperties: false` without
 *   clobbering aliases during SDK pre-parse.
 * - `*ValidationSchema`: handler-side validation schemas preserving Code Mode
 *   collection/alias normalization while rejecting non-plain JS objects (`Date`,
 *   `RegExp`, TypedArrays, `ArrayBuffer`, custom class instances).
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  mergeZeroArgOptions,
} from "../../../codemode/normalization/primitives.js";
import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects or invalid containers appear */
export const INVALID_TX_INPUT = Symbol.for("db-mcp.invalid-tx-input");

export const isMapInstance = (
  val: unknown,
): val is object & Iterable<[PropertyKey, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

export const isSetInstance = (
  val: unknown,
): val is object & Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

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

/** Detect Date, RegExp, TypedArray/DataView/Buffer, ArrayBuffer, SharedArrayBuffer, or custom class instances. */
export const isNonPlainTxObject = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isMapInstance(val) || isSetInstance(val)) {
    return false;
  }
  return !isPlainZeroArgObject(val);
};

/** Recursively detect non-plain JS objects while permitting plain records, Arrays, Maps, and Sets. */
export const hasNonPlainTxValue = (val: unknown): boolean => {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (isNonPlainTxObject(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      (val as unknown[]).some(hasNonPlainTxValue)
    );
  }
  if (isSetInstance(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      Array.from(val).some(hasNonPlainTxValue)
    );
  }
  if (isMapInstance(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      Array.from(val).some(
        ([k, v]) =>
          typeof k === "symbol" ||
          (typeof k === "object" && k !== null) ||
          hasNonPlainTxValue(v),
      )
    );
  }
  if (isRecord(val)) {
    return (
      Object.getOwnPropertySymbols(val).length > 0 ||
      Object.values(val).some(hasNonPlainTxValue)
    );
  }
  return true;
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
      const unwrappedItem = isMapInstance(item)
        ? Object.fromEntries(item)
        : item;
      if (isRecord(unwrappedItem)) {
        for (const [k, v] of Object.entries(unwrappedItem)) {
          if (v !== undefined) merged[k] = v;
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
  if (isRecord(unwrapped)) {
    const obj: Record<string, unknown> = { ...unwrapped };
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

export const preprocessStatusTransactionInput = (val: unknown): unknown => {
  if (val === undefined) return {};
  if (hasNonPlainTxValue(val)) return INVALID_TX_INPUT;
  if (isMapInstance(val)) return Object.fromEntries(val);
  const listVal = isSetInstance(val)
    ? Array.from(val)
    : Array.isArray(val)
      ? (val as unknown[])
      : undefined;
  if (listVal !== undefined) {
    const merged = mergeZeroArgOptions(listVal);
    return merged ?? INVALID_TX_INPUT;
  }
  if (!isRecord(val)) return INVALID_TX_INPUT;
  return val;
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

export const BeginTransactionPostPreprocessSchema = BeginTransactionSchema.extend({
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
}).strict();

export const BeginTransactionValidationSchema = z.preprocess(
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
