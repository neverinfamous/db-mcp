/**
 * Direct MCP Input Preprocessing & Coercion Helpers for `sqlite_upsert` and `sqlite_batch_insert`.
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping (`Map`/`Set`/single-row objects), JSON/CSV string
 * parsing, quote stripping, case folding, blank canonical overrides, or
 * undocumented `snake_case` aliases, while preserving documented optional
 * `null` -> `undefined` semantics and documented registration aliases.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "./queries-direct-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  copySafePlainRecord,
} from "./upsert-and-batch-coercion.js";
import {
  BATCH_INSERT_ALIAS_MAP,
  BATCH_ON_CONFLICT_KEYS,
  CORE_SCHEMA_ALIAS_KEYS,
  CORE_TABLE_ALIAS_KEYS,
  UPSERT_ALIAS_MAP,
  UPSERT_CONFLICT_COLUMN_KEYS,
  UPSERT_UPDATE_COLUMN_KEYS,
  UPSERT_VERSION_ALIAS_KEYS,
} from "./upsert-and-batch-preprocess.js";

const UPSERT_DIRECT_DATA_KEYS = [
  "data",
  "values",
  "row",
  "record",
  "item",
] as const;

const UPSERT_DIRECT_DOCUMENTED_KEYS: readonly string[] = [
  ...CORE_TABLE_ALIAS_KEYS,
  ...CORE_SCHEMA_ALIAS_KEYS,
  ...UPSERT_DIRECT_DATA_KEYS,
  ...UPSERT_CONFLICT_COLUMN_KEYS,
  ...UPSERT_UPDATE_COLUMN_KEYS,
  ...UPSERT_VERSION_ALIAS_KEYS,
  "returning",
];

const BATCH_DIRECT_ROWS_KEYS = [
  "rows",
  "data",
  "values",
  "items",
  "records",
] as const;

const BATCH_DIRECT_DOCUMENTED_KEYS: readonly string[] = [
  ...CORE_TABLE_ALIAS_KEYS,
  ...CORE_SCHEMA_ALIAS_KEYS,
  ...BATCH_DIRECT_ROWS_KEYS,
  ...BATCH_ON_CONFLICT_KEYS,
  "returning",
];

const TABLE_ALIAS_ONLY = CORE_TABLE_ALIAS_KEYS.filter((k) => k !== "table");
const SCHEMA_ALIAS_ONLY = CORE_SCHEMA_ALIAS_KEYS.filter((k) => k !== "schema");

const isDenseCleanArray = (val: unknown): val is unknown[] => {
  if (
    !Array.isArray(val) ||
    hasExtraContainerProperties(val, true) ||
    hasForbiddenCoreOwnKeys(val)
  ) {
    return false;
  }
  for (let i = 0; i < val.length; i++) {
    if (!(i in val)) {
      return false;
    }
  }
  return true;
};

/** Exported dense clean-array check for registration and direct field validation. */
export const isCleanArray = isDenseCleanArray;

const UPSERT_ROW_SLOT_KEYS: ReadonlySet<string> = new Set(
  UPSERT_DIRECT_DATA_KEYS,
);
const BATCH_ROWS_SLOT_KEYS: ReadonlySet<string> = new Set(
  BATCH_DIRECT_ROWS_KEYS,
);

/**
 * Verify a Direct MCP row object is a clean plain zero-arg record without cycles,
 * Symbol/forbidden own keys, or non-plain/non-bindable values.
 */
export const isSafeDirectRowRecord = (
  val: unknown,
  seen: WeakSet<object>,
): val is Record<string, unknown> => {
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return false;
  }
  if (seen.has(val) || hasForbiddenCoreOwnKeys(val)) {
    return false;
  }
  seen.add(val);
  let dirty = false;
  for (const k in val) {
    if (!Object.hasOwn(val, k)) continue;
    if (
      FORBIDDEN_CORE_OWN_KEYS.has(k) ||
      hasDirtyCoreDirectValue(val[k], seen, true)
    ) {
      dirty = true;
      break;
    }
  }
  seen.delete(val);
  return !dirty;
};

/** Verify top-level registration record is a clean plain zero-arg object without forbidden own keys. */
export const isSafeDirectTopLevelObject = (val: unknown): boolean =>
  isPlainZeroArgObject(val) && isRecord(val) && !hasForbiddenCoreOwnKeys(val);

/** Normalize registration numeric fields (`null`/`undefined` -> `undefined`, `-0` -> `0`, shields Symbols). */
export const normalizeDirectRegistrationNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/** Pre-validate a registration row record before `z.record` clones away Symbols/prototypes (never emits sentinels). */
export const preprocessRegistrationRowRecord = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return false;
  }
  if (
    isRecord(val) &&
    (!isPlainZeroArgObject(val) || hasForbiddenCoreOwnKeys(val))
  ) {
    return null;
  }
  return val;
};

/** Pre-validate registration batch rows before `z.array`/`z.record` clone away extra properties/prototypes (never emits sentinels). */
export const preprocessRegistrationBatchRows = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return false;
  }
  if (
    Array.isArray(val) &&
    (!isCleanArray(val) ||
      val.some(
        (item) =>
          typeof item === "symbol" ||
          (isRecord(item) &&
            (!isPlainZeroArgObject(item) || hasForbiddenCoreOwnKeys(item))),
      ))
  ) {
    return null;
  }
  return val;
};

/** Pre-validate registration string-array options before `z.array` clones away extra properties/sparse holes (never emits sentinels). */
export const preprocessRegistrationArrayOption = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return Object.freeze({});
  }
  if (
    Array.isArray(val) &&
    (!isCleanArray(val) || val.some((item) => typeof item === "symbol"))
  ) {
    return null;
  }
  return val;
};

// [INVARIANT]: Single-walk guards — root-verified records/batches skip redundant isSafeDirectRowRecord and copySafePlainRecord walks in field preprocessors.
const verifiedDirectRowRecords = new WeakSet();
const verifiedDirectBatchRows = new WeakSet();

const hasDirtyDirectTopLevelRecord = (
  rawVal: Record<string, unknown>,
  rowSlotKeys: ReadonlySet<string>,
  batchRowsSlotKeys: ReadonlySet<string>,
): boolean => {
  if (hasForbiddenCoreOwnKeys(rawVal)) {
    return true;
  }
  const seen = new WeakSet();
  seen.add(rawVal);
  for (const k in rawVal) {
    if (!Object.hasOwn(rawVal, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return true;
    }
    const child = rawVal[k];
    if (child === null || child === undefined) {
      continue;
    }
    if (rowSlotKeys.has(k)) {
      if (!isSafeDirectRowRecord(child, seen)) {
        return true;
      }
      if (typeof child === "object" && child !== null) {
        verifiedDirectRowRecords.add(child);
      }
    } else if (batchRowsSlotKeys.has(k)) {
      if (!isCleanArray(child)) {
        return true;
      }
      seen.add(child);
      const dirtyRow = child.some((item) => !isSafeDirectRowRecord(item, seen));
      seen.delete(child);
      if (dirtyRow) {
        return true;
      }
      verifiedDirectBatchRows.add(child);
    } else if (hasDirtyCoreDirectValue(child, seen, false)) {
      return true;
    }
  }
  return false;
};

/**
 * Reject non-plain objects, dirty containers, `Map`, `Set`, and strings for Direct MCP `data`.
 * Converts `null` to `undefined` for optional registration/alias fields.
 */
export const coerceDirectOptionalRowRecord = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceDirectRequiredRowRecord(val);
};

/** Reject non-plain objects, `Map`, `Set`, cycles, forbidden own keys, and strings for Direct MCP required `data` or row items. */
export const coerceDirectRequiredRowRecord = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return val;
  }
  if (
    typeof val === "object" &&
    verifiedDirectRowRecords.has(val)
  ) {
    return val;
  }
  if (!isSafeDirectRowRecord(val, new WeakSet())) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  return copySafePlainRecord(val);
};

/** Accept only `undefined`/`null`, literal strings, or clean string arrays for Direct MCP column lists. */
export const coerceDirectOptionalColumnList = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "string") {
    return val;
  }
  if (isCleanArray(val)) {
    return val;
  }
  return INVALID_CORE_UPSERT_BATCH_INPUT;
};

/** Accept only `undefined`/`null`, booleans, or clean string arrays for Direct MCP `returning`. */
export const coerceDirectOptionalReturning = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (isCleanArray(val)) {
    return val;
  }
  return INVALID_CORE_UPSERT_BATCH_INPUT;
};

/** Accept only `undefined`/`null` or numeric `expectedVersion` (`-0` normalized to `0`) in Direct MCP. */
export const coerceDirectOptionalExpectedVersion = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return INVALID_CORE_UPSERT_BATCH_INPUT;
};

/** Accept only `undefined`/`null` or a clean array of clean plain row objects for Direct MCP `rows`. */
export const coerceDirectOptionalBatchRows = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceDirectRequiredBatchRows(val);
};

/** Validate a clean array of clean plain row objects for Direct MCP required `rows`. */
export const coerceDirectRequiredBatchRows = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return val;
  }
  if (Array.isArray(val) && verifiedDirectBatchRows.has(val)) {
    return val;
  }
  if (!isCleanArray(val)) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const seen = new WeakSet();
  seen.add(val);
  const out: unknown[] = [];
  for (const item of val) {
    if (!isSafeDirectRowRecord(item, seen)) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    out.push(copySafePlainRecord(item));
  }
  return out;
};

const stripBlankAliasesWhenCanonicalPopulated = (
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canon = obj[canonicalKey];
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  for (const k of aliasKeys) {
    if (!Object.hasOwn(obj, k)) continue;
    const val = obj[k];
    if (typeof val === "string" && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
};

const resolveDocumentedAliasesInPlace = (
  copy: Record<string, unknown>,
  aliasMap: Record<string, string>,
): void => {
  for (const alias in aliasMap) {
    if (!Object.hasOwn(aliasMap, alias)) continue;
    if (!Object.hasOwn(copy, alias) || copy[alias] === undefined) {
      continue;
    }
    const canonical = aliasMap[alias];
    if (canonical === undefined) continue;
    if (copy[canonical] === undefined) {
      Object.defineProperty(copy, canonical, {
        value: copy[alias],
        enumerable: true,
        writable: true,
        configurable: true,
      });
      Reflect.deleteProperty(copy, alias);
    } else if (Object.is(copy[alias], copy[canonical])) {
      Reflect.deleteProperty(copy, alias);
    }
  }
};

const EMPTY_SLOT_KEYS: ReadonlySet<string> = new Set();

const preprocessDirectPlainCoreRecord = (
  rawVal: unknown,
  documentedKeySet: ReadonlySet<string>,
  aliasMap: Record<string, string>,
  rowSlotKeys: ReadonlySet<string>,
  batchRowsSlotKeys: ReadonlySet<string>,
): unknown => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasDirtyDirectTopLevelRecord(rawVal, rowSlotKeys, batchRowsSlotKeys)
  ) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const resolved: Record<string, unknown> = {};
  for (const k in rawVal) {
    if (!Object.hasOwn(rawVal, k)) continue;
    if (FORBIDDEN_CORE_OWN_KEYS.has(k)) {
      return INVALID_CORE_UPSERT_BATCH_INPUT;
    }
    const v = rawVal[k];
    if (documentedKeySet.has(k) && (v === null || v === undefined)) {
      continue;
    }
    Object.defineProperty(resolved, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);
  resolveDocumentedAliasesInPlace(resolved, aliasMap);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);

  // [INVARIANT] Fold valid non-blank `schema` into `table` literally (`allowSwappedMainTemp = false`).
  if (
    typeof resolved["schema"] === "string" &&
    resolved["schema"].trim().length > 0 &&
    typeof resolved["table"] === "string" &&
    resolved["table"].trim().length > 0
  ) {
    applySchemaToTable(resolved, false);
    Reflect.deleteProperty(resolved, "schema");
  }
  return resolved;
};

let cachedUpsertKeySet: ReadonlySet<string> | undefined;
let cachedBatchKeySet: ReadonlySet<string> | undefined;

/** Direct MCP preprocessor for `sqlite_upsert`. */
export const preprocessUpsertDirectInput = (rawVal: unknown): unknown => {
  cachedUpsertKeySet ??= new Set(UPSERT_DIRECT_DOCUMENTED_KEYS);
  return preprocessDirectPlainCoreRecord(
    rawVal,
    cachedUpsertKeySet,
    UPSERT_ALIAS_MAP,
    UPSERT_ROW_SLOT_KEYS,
    EMPTY_SLOT_KEYS,
  );
};

/** Direct MCP preprocessor for `sqlite_batch_insert`. */
export const preprocessBatchInsertDirectInput = (rawVal: unknown): unknown => {
  cachedBatchKeySet ??= new Set(BATCH_DIRECT_DOCUMENTED_KEYS);
  return preprocessDirectPlainCoreRecord(
    rawVal,
    cachedBatchKeySet,
    BATCH_INSERT_ALIAS_MAP,
    EMPTY_SLOT_KEYS,
    BATCH_ROWS_SLOT_KEYS,
  );
};
