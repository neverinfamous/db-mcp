/**
 * Container-Safe Coercion & Identifier Helpers for `sqlite_upsert` and `sqlite_batch_insert`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { coerceBoolean, coerceNumber } from "./queries.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";
import { parseColumnListString } from "./upsert-and-batch-list-helpers.js";

export { parseColumnListString };

/** Sentinel emitted when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_CORE_UPSERT_BATCH_INPUT = Symbol.for(
  "db-mcp.invalid-core-upsert-batch-input",
);

/** Safely copy own string-keyed properties of a plain record, rejecting Symbols and own `__proto__`. */
export const copySafePlainRecord = (
  val: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  if (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.hasOwn(val, "__proto__")
  ) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

/** Extract a safe plain record from a Map, rejecting dirty extra properties, Symbol/object keys, and `__proto__`. */
export const extractSafeMapRecord = (
  val: unknown,
): Record<string, unknown> | symbol | undefined => {
  if (!isMapLike(val)) {
    return undefined;
  }
  if (
    hasExtraContainerProperties(val, false) ||
    Object.getOwnPropertySymbols(val).length > 0
  ) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const entry of val) {
    if (!Array.isArray(entry) || entry.length !== 2) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    const key: unknown = entry[0];
    const value: unknown = entry[1];
    if (
      typeof key === "symbol" ||
      typeof key === "function" ||
      (typeof key === "object" && key !== null)
    ) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    const keyStr = String(key);
    if (keyStr === "__proto__") {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    Object.defineProperty(copy, keyStr, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

/** Convert Set containers to plain arrays. */
export const coerceSetToArray = (val: unknown): unknown => {
  if (isSetLike(val)) {
    return Array.from(val);
  }
  return val;
};

/** Unwrap clean Array/Set containers, returning `INVALID_CORE_UPSERT_BATCH_INPUT` if dirty. */
const unwrapCleanListContainer = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    return val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    return Array.from(val);
  }
  return val;
};

/** Unwrap single-element string arrays/sets in-place for identifier fields. */
export const unwrapSingleStringIdentifiers = (
  target: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  for (const k of keys) {
    const raw = target[k];
    const unpacked = unwrapCleanListContainer(raw);
    if (unpacked === INVALID_CORE_UPSERT_BATCH_INPUT) {
      return false;
    }
    if (
      Array.isArray(unpacked) &&
      unpacked.length === 1 &&
      typeof unpacked[0] === "string"
    ) {
      target[k] = unpacked[0];
    } else if (Array.isArray(unpacked)) {
      return false;
    }
  }
  return true;
};

/** Coerce scalar/container/list inputs for `conflictColumns` and `updateColumns`. */
export const coerceColumnList = (val: unknown): unknown => {
  const unpacked = unwrapCleanListContainer(val);
  if (unpacked === INVALID_CORE_UPSERT_BATCH_INPUT) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (typeof unpacked === "string") {
    return parseColumnListString(unpacked) ?? unpacked;
  }
  return unpacked;
};

/** Registration/optional wrapper converting `null` to `undefined` before `coerceColumnList`. */
export const coerceOptionalColumnList = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceColumnList(val);

/** Coerce `returning` booleans, column lists, and string shortcuts. */
export const coerceReturning = (val: unknown): unknown => {
  const unpacked = unwrapCleanListContainer(val);
  if (unpacked === INVALID_CORE_UPSERT_BATCH_INPUT) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (typeof unpacked === "string") {
    const trimmed = unpacked.trim();
    const lower = trimmed.toLowerCase();
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    if (trimmed !== "") return parseColumnListString(unpacked) ?? [unpacked];
  }
  return coerceBoolean(unpacked);
};

/** Registration/optional wrapper converting `null` to `undefined` before `coerceReturning`. */
export const coerceOptionalReturning = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceReturning(val);

/** Coerce `expectedVersion` safe non-negative integer inputs. */
export const coerceOptionalExpectedVersion = (rawVal: unknown): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return undefined;
  }
  if (typeof rawVal === "object" || typeof rawVal === "boolean") {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (typeof rawVal === "bigint") {
    const num = Number(rawVal);
    return Number.isSafeInteger(num) ? num : rawVal;
  }
  if (typeof rawVal === "number") {
    return Object.is(rawVal, -0) ? 0 : rawVal;
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    return coerceNumber(trimmed);
  }
  return rawVal;
};

/** Coerce `onConflict` strategy strings (case-insensitive, outer quotes trimmed). */
export const coerceOptionalOnConflict = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  if (typeof val === "string") {
    return val
      .trim()
      .replace(/^([`"'])(.*)\1$/, "$2")
      .trim()
      .toUpperCase();
  }
  return val;
};

/** Merge explicit `schema` qualifier into `table`, optionally detecting common `(main|temp, table)` swaps in Code Mode. */
export const applySchemaToTable = (
  target: Record<string, unknown>,
  allowSwappedMainTemp = true,
): void => {
  if (
    typeof target["schema"] === "string" &&
    typeof target["table"] === "string" &&
    target["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = target["schema"].trim();
    const rawTableTrimmed = target["table"].trim();
    if (rawSchemaTrimmed === "") {
      target["table"] = `"".${rawTableTrimmed}`;
      return;
    }
    const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
    const rawTable = unquoteIdentifier(rawTableTrimmed);
    if (
      allowSwappedMainTemp &&
      /^(?:main|temp)$/i.test(rawTable.trim()) &&
      !/^(?:main|temp)$/i.test(rawSchema.trim()) &&
      rawSchema.trim() !== "" &&
      !/^\.+$/.test(rawSchema.trim())
    ) {
      const swappedSchema = rawTable.trim();
      const swappedTable = rawSchema.trim();
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(swappedSchema) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(swappedTable);
      target["table"] = isSimple
        ? `${swappedSchema}.${swappedTable}`
        : `"${swappedSchema.replace(/"/g, '""')}"."${swappedTable.replace(/"/g, '""')}"`;
      return;
    }
    if (
      rawSchema.trim() === "" ||
      /^\.+$/.test(rawSchema.trim()) ||
      parseTableReference(rawSchemaTrimmed).schema !== undefined
    ) {
      target["table"] = `"".${rawTableTrimmed}`;
      return;
    }
    const parsed = parseTableReference(rawTableTrimmed);
    if (parsed.schema === undefined) {
      const isSimple =
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
      target["table"] = isSimple
        ? `${rawSchema}.${rawTable}`
        : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
    } else if (
      parsed.schema === "" ||
      parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
    ) {
      target["table"] = `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
    }
  }
};

/** Coerce a row record from a plain object, Map, or JSON object string, rejecting dirty containers. */
export const coerceRowRecord = (val: unknown): unknown => {
  const fromMap = extractSafeMapRecord(val);
  if (fromMap !== undefined) {
    return fromMap;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainZeroArgObject(parsed) && isRecord(parsed)) {
          return copySafePlainRecord(parsed);
        }
      } catch {
        // Leave as original string for Zod validation error
      }
    }
    return val;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    return copySafePlainRecord(val);
  }
  if (typeof val === "object" && val !== null) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  return val;
};

/** Optional wrapper for registration schema row record slots (`null` -> `undefined`). */
export const coerceOptionalRowRecord = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceRowRecord(val);

const parseJsonBatchRows = (unpacked: string): unknown => {
  const trimmed = unpacked.trim();
  if (
    !(trimmed.startsWith("[") && trimmed.endsWith("]")) &&
    !(trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return unpacked;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => coerceRowRecord(item));
    }
    if (isPlainZeroArgObject(parsed) && isRecord(parsed)) {
      const safe = copySafePlainRecord(parsed);
      if (typeof safe === "symbol") {
        return INVALID_CORE_UPSERT_BATCH_INPUT;
      }
      if (Object.keys(safe).length > 0) {
        return [safe];
      }
    }
  } catch {
    // Leave as original string for Zod validation error
  }
  return unpacked;
};

/** Coerce batch rows from arrays, Sets, Maps, single row objects, or JSON strings. */
export const coerceBatchRows = (val: unknown): unknown => {
  const unpacked = unwrapCleanListContainer(val);
  if (unpacked === INVALID_CORE_UPSERT_BATCH_INPUT) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (Array.isArray(unpacked)) {
    return unpacked.map((item) => coerceRowRecord(item));
  }
  const fromMap = extractSafeMapRecord(unpacked);
  if (fromMap !== undefined) {
    if (typeof fromMap === "symbol") {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    return Object.keys(fromMap).length > 0
      ? [fromMap]
      : INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (isPlainZeroArgObject(unpacked) && isRecord(unpacked)) {
    const safe = copySafePlainRecord(unpacked);
    if (typeof safe === "symbol") {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    return Object.keys(safe).length > 0
      ? [safe]
      : INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (typeof unpacked === "string") {
    return parseJsonBatchRows(unpacked);
  }
  if (typeof unpacked === "object" && unpacked !== null) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  return unpacked;
};

/** Optional wrapper for registration schema batch rows slots (`null` -> `undefined`). */
export const coerceOptionalBatchRows = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceBatchRows(val);
