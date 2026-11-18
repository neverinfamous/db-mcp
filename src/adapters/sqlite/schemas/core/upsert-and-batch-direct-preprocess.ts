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

const isCleanArray = (val: unknown): val is unknown[] =>
  Array.isArray(val) &&
  !hasExtraContainerProperties(val, true) &&
  Object.getOwnPropertySymbols(val).length === 0;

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

/** Reject non-plain objects, `Map`, `Set`, and strings for Direct MCP required `data` or row items. */
export const coerceDirectRequiredRowRecord = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return val;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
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
  if (!isCleanArray(val)) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  return val.map((item) => coerceDirectRequiredRowRecord(item));
};

const omitNullishDocumentedKeys = (
  obj: Record<string, unknown>,
  documentedKeys: readonly string[],
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (documentedKeys.includes(k) && (v === null || v === undefined)) {
      continue;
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
    const val = obj[k];
    if (typeof val === "string" && val.trim() === "") {
      Reflect.deleteProperty(obj, k);
    }
  }
};

const resolveDocumentedAliasesMoved = (
  obj: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> => {
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (!(alias in copy) || copy[alias] === undefined) {
      continue;
    }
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
  return copy;
};

const preprocessDirectPlainCoreRecord = (
  rawVal: unknown,
  documentedKeys: readonly string[],
  aliasMap: Record<string, string>,
): unknown => {
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return safeObj;
  }
  const cleaned = omitNullishDocumentedKeys(safeObj, documentedKeys);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);
  const resolved = resolveDocumentedAliasesMoved(cleaned, aliasMap);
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

/** Direct MCP preprocessor for `sqlite_upsert`. */
export const preprocessUpsertDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectPlainCoreRecord(
    rawVal,
    UPSERT_DIRECT_DOCUMENTED_KEYS,
    UPSERT_ALIAS_MAP,
  );

/** Direct MCP preprocessor for `sqlite_batch_insert`. */
export const preprocessBatchInsertDirectInput = (rawVal: unknown): unknown =>
  preprocessDirectPlainCoreRecord(
    rawVal,
    BATCH_DIRECT_DOCUMENTED_KEYS,
    BATCH_INSERT_ALIAS_MAP,
  );
