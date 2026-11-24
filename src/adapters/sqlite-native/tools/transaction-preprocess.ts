/**
 * Input Preprocessing & Collection Normalization for Native SQLite Transaction Tools
 *
 * Extracted from `transaction-schemas.ts` to keep all `src/` files `<= 500` lines
 * without circular ESM dependencies.
 */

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

export const hasOwnProtoKey = (val: object): boolean =>
  Object.hasOwn(val, "__proto__") ||
  Object.hasOwn(val, "constructor") ||
  Object.hasOwn(val, "prototype");

export const defineOwnProp = (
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

export const clonePlainRecord = (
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

const hasForbiddenMapKey = (mapVal: Iterable<[PropertyKey, unknown]>): boolean => {
  for (const [k] of mapVal) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") {
      return true;
    }
  }
  return false;
};

const mergeTxRecordEntries = (
  merged: Record<string, unknown>,
  unwrappedItem: Record<string, unknown>,
): void => {
  for (const [k, v] of Object.entries(unwrappedItem)) {
    if (v !== undefined || !(k in merged)) {
      defineOwnProp(merged, k, v);
    }
  }
};

const shouldAssignStringPrimary = (
  merged: Record<string, unknown>,
  unwrappedItem: unknown,
  primaryKey: string,
): unwrappedItem is string =>
  typeof unwrappedItem === "string" &&
  (merged[primaryKey] === undefined ||
    (typeof merged[primaryKey] === "string" &&
      !hasNonEmptyUnquotedString(merged[primaryKey])));

const mergeTxCollectionItem = (
  merged: Record<string, unknown>,
  item: unknown,
  primaryKey: string,
): boolean => {
  if (isRecord(item) && hasOwnProtoKey(item)) {
    return false;
  }
  if (isMapInstance(item) && hasForbiddenMapKey(item)) {
    return false;
  }
  const unwrappedItem = isMapInstance(item) ? Object.fromEntries(item) : item;
  if (isRecord(unwrappedItem)) {
    if (hasOwnProtoKey(unwrappedItem)) {
      return false;
    }
    mergeTxRecordEntries(merged, unwrappedItem);
    return true;
  }
  if (shouldAssignStringPrimary(merged, unwrappedItem, primaryKey)) {
    merged[primaryKey] = unwrappedItem;
    return true;
  }
  if (
    unwrappedItem !== undefined &&
    unwrappedItem !== null &&
    merged[primaryKey] === undefined
  ) {
    merged[primaryKey] = unwrappedItem;
  }
  return true;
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
      if (!mergeTxCollectionItem(merged, item, primaryKey)) {
        return INVALID_TX_INPUT;
      }
    }
    return merged;
  }
  return rawVal;
};

/** Normalize Code Mode single-string transaction inputs (collections, aliases, blank fallback). */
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

/** Validate Direct MCP single-string transaction payloads literally without container/blank-string heuristics. */
const preprocessDirectSingleStringTxInput = (
  rawVal: unknown,
  primaryKey: string,
  aliasKeys: readonly string[],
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
  if (obj[primaryKey] === undefined || obj[primaryKey] === null) {
    const definedAlias = aliasKeys.find(
      (k) => obj[k] !== undefined && obj[k] !== null,
    );
    if (definedAlias !== undefined) {
      defineOwnProp(obj, primaryKey, obj[definedAlias]);
    } else {
      Reflect.deleteProperty(obj, primaryKey);
    }
  }
  for (const k of aliasKeys) {
    Reflect.deleteProperty(obj, k);
  }
  return obj;
};

/** Direct MCP preprocessor for `sqlite_transaction_begin`. */
export const preprocessDirectBeginTransactionInput = (
  rawVal: unknown,
): unknown =>
  preprocessDirectSingleStringTxInput(rawVal, "mode", BEGIN_ALIAS_KEYS);

/** Direct MCP preprocessor for savepoint transaction tools. */
export const preprocessDirectSavepointInput = (rawVal: unknown): unknown =>
  preprocessDirectSingleStringTxInput(rawVal, "name", SAVEPOINT_ALIAS_KEYS);

/** Direct MCP preprocessor for zero-argument transaction control tools. */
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

/** Code Mode preprocessor for zero-argument transaction control tools. */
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
        String(k) === "__proto__" ||
        String(k) === "constructor" ||
        String(k) === "prototype"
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

/** Coerce transaction mode field values (trim, unquote, lowercase). */
export const coerceBeginModeField = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    return unquoteIdentifier(val.trim()).trim().toLowerCase();
  }
  return val;
};
