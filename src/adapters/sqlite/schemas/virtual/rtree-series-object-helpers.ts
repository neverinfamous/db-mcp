/**
 * Object Hygiene, Key-Order Normalization, Option Merging & Conflict Checks
 * for R-Tree & Series Table Schemas and Code Mode Normalization
 */

import { ValidationError } from "../../../../utils/errors/index.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../admin/admin-input-guards.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapAdminScalarItem,
} from "../admin/backup-analyze-preprocess.js";
import {
  RTREE_ALL_DIM_KEYS,
  RTREE_ALL_ID_COL_KEYS,
  RTREE_ALL_TABLE_KEYS,
  RTREE_SERIES_ALL_SCHEMA_KEYS,
  SERIES_ALL_COL_KEYS,
  SERIES_ALL_START_KEYS,
  SERIES_ALL_STEP_KEYS,
  SERIES_ALL_STOP_KEYS,
} from "./rtree-series-aliases.js";
import {
  coerceOptionalSeriesInt,
  coerceRtreeDimensions,
} from "./rtree-series-fields.js";

/** CamelCase string keys for R-Tree `snake_case` normalization (excludes numeric `dimensions`). */
export const RTREE_STRING_CAMEL_KEYS = new Set<string>([
  "tableName",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "target",
  "schema",
  "database",
  "db",
  "alias",
  "idColumn",
  "idCol",
  "id",
  "pk",
  "primaryKey",
  "column",
  "columnName",
  "col",
  "colName",
  "field",
]);

/** CamelCase string keys for Series `snake_case` normalization (excludes numeric `start`/`stop`/`step`). */
export const SERIES_STRING_CAMEL_KEYS = new Set<string>([
  "tableName",
  "table",
  "tbl",
  "name",
  "vtable",
  "virtualTable",
  "target",
  "schema",
  "database",
  "db",
  "alias",
  "columnName",
  "column",
  "col",
  "colName",
  "field",
  "idColumn",
  "idCol",
  "id",
  "pk",
  "primaryKey",
]);

export const isSparseArray = (arr: readonly unknown[]): boolean => {
  for (let i = 0; i < arr.length; i++) {
    if (!(i in arr)) {
      return true;
    }
  }
  return false;
};

export const isBlankStr = (val: unknown): boolean =>
  typeof val === "string" && val.trim() === "";

export const defineSafeProp = (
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

const toCamelKey = (key: string): string =>
  key.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());

const isSkippableOptValue = (
  value: unknown,
  camelKey: string,
  stringCamelKeys: ReadonlySet<string>,
): boolean =>
  value === undefined ||
  value === null ||
  (stringCamelKeys.has(camelKey) && isBlankStr(value));

/**
 * Normalize `snake_case` -> `camelCase` on a plain options record while:
 * 1. Keeping `camelCase` precedence over `snake_case` regardless of key order,
 * 2. Preserving conflicting non-skippable `snake_case` entries, and
 * 3. Preserving original slot insertion order when unambiguous (e.g. `id_column` before `schema`).
 */
export function normalizeRtreeOrSeriesObjectKeyOrder(
  arg: Record<string, unknown>,
  stringCamelKeys: ReadonlySet<string>,
): Record<string, unknown> {
  const entries = Object.entries(arg);
  const directByCamel = new Map<string, unknown>();
  for (const [key, value] of entries) {
    const camelKey = toCamelKey(key);
    if (key === camelKey) {
      directByCamel.set(key, value);
    }
  }
  const winners = new Map<string, { value: unknown; sourceKey: string }>();
  for (const [key, value] of entries) {
    const camelKey = toCamelKey(key);
    if (winners.has(camelKey)) continue;
    if (
      directByCamel.has(camelKey) &&
      !isSkippableOptValue(directByCamel.get(camelKey), camelKey, stringCamelKeys)
    ) {
      winners.set(camelKey, {
        value: directByCamel.get(camelKey),
        sourceKey: camelKey,
      });
      continue;
    }
    if (
      !isSkippableOptValue(value, camelKey, stringCamelKeys) ||
      !directByCamel.has(camelKey)
    ) {
      winners.set(camelKey, { value, sourceKey: key });
    }
  }
  for (const [key, value] of entries) {
    const camelKey = toCamelKey(key);
    if (!winners.has(camelKey) && key === camelKey) {
      winners.set(camelKey, { value, sourceKey: key });
    }
  }

  const out: Record<string, unknown> = {};
  const emittedCamel = new Set<string>();
  for (const [key, value] of entries) {
    const camelKey = toCamelKey(key);
    const winner = winners.get(camelKey);
    if (winner !== undefined && !emittedCamel.has(camelKey)) {
      defineSafeProp(out, camelKey, winner.value);
      emittedCamel.add(camelKey);
    }
    if (
      key !== camelKey &&
      winner !== undefined &&
      winner.sourceKey !== key &&
      !isSkippableOptValue(value, camelKey, stringCamelKeys) &&
      !Object.is(winner.value, value)
    ) {
      defineSafeProp(out, key, value);
    }
  }
  return out;
}

/** True when a value is a dirty/sparse container, forbidden-key object, or non-plain object. */
export const isDirtyOrNonPlainItem = (val: unknown): boolean => {
  if (val === null || val === undefined || typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (isUnknownArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      isSparseArray(val) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, true)
    );
  }
  if (isSetValue(val) || isMapValue(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true, true)
    );
  }
  return (
    !isPlainZeroArgObject(val) ||
    hasForbiddenAdminOwnKeys(val) ||
    hasDirtyAdminValue(val, new WeakSet(), true, true)
  );
};

/** Unwrap a single clean argument inside a multi-arg/sequence R-Tree or Series call. */
export const unwrapRtreeOrSeriesMultiArgItem = (
  item: unknown,
  stringCamelKeys: ReadonlySet<string>,
): unknown => {
  if (isDirtyOrNonPlainItem(item)) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof item !== "object" || item === null) {
    return item;
  }
  if (isMapValue(item)) {
    const plain = extractSafeMapRecord(item);
    return typeof plain === "symbol"
      ? plain
      : normalizeRtreeOrSeriesObjectKeyOrder(plain, stringCamelKeys);
  }
  if (isUnknownArray(item) || isSetValue(item)) {
    const list = isUnknownArray(item) ? item : Array.from(item);
    if (list.length !== 1 || list[0] === undefined || list[0] === null) {
      return INVALID_ADMIN_INPUT;
    }
    const inner = list[0];
    if (isUnknownArray(inner) || isSetValue(inner)) {
      return INVALID_ADMIN_INPUT;
    }
    if (isMapValue(inner)) {
      const plain = extractSafeMapRecord(inner);
      return typeof plain === "symbol"
        ? plain
        : normalizeRtreeOrSeriesObjectKeyOrder(plain, stringCamelKeys);
    }
    if (isPlainZeroArgObject(inner)) {
      const safe = copySafePlainRecord(inner);
      return typeof safe === "symbol"
        ? safe
        : normalizeRtreeOrSeriesObjectKeyOrder(safe, stringCamelKeys);
    }
    return typeof inner === "object" ? INVALID_ADMIN_INPUT : inner;
  }
  if (isPlainZeroArgObject(item)) {
    const safe = copySafePlainRecord(item);
    return typeof safe === "symbol"
      ? safe
      : normalizeRtreeOrSeriesObjectKeyOrder(safe, stringCamelKeys);
  }
  return INVALID_ADMIN_INPUT;
};

const normNegZeroNum = (v: unknown): unknown =>
  typeof v === "number" && Object.is(v, -0) ? 0 : v;

/** Merge multiple plain options records, rejecting conflicting non-nullish values and multi-record blank overrides. */
export const mergeRtreeOrSeriesOptionRecords = (
  records: readonly Record<string, unknown>[],
  stringCamelKeys: ReadonlySet<string>,
  throwOnError: boolean,
): Record<string, unknown> | symbol => {
  const merged: Record<string, unknown> = {};
  const isMultiRecord = records.length > 1;
  for (const rec of records) {
    for (const [k, v] of Object.entries(rec)) {
      if (v === undefined) continue;
      if (isMultiRecord && v !== null && isBlankStr(unwrapAdminScalarItem(v))) {
        if (throwOnError) {
          throw new ValidationError(
            `Blank '${k}' override is not permitted across multiple options objects`,
          );
        }
        return INVALID_ADMIN_INPUT;
      }
      if (
        !Object.hasOwn(merged, k) ||
        merged[k] === undefined ||
        merged[k] === null
      ) {
        defineSafeProp(merged, k, v);
        continue;
      }
      if (
        v === null ||
        Object.is(normNegZeroNum(merged[k]), normNegZeroNum(v))
      ) {
        continue;
      }
      if (!isMultiRecord && stringCamelKeys.has(k) && isBlankStr(v)) continue;
      if (!isMultiRecord && stringCamelKeys.has(k) && isBlankStr(merged[k])) {
        defineSafeProp(merged, k, v);
        continue;
      }
      if (throwOnError) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
      return INVALID_ADMIN_INPUT;
    }
  }
  return merged;
};

const trimStrEqual = (a: unknown, b: unknown): boolean => {
  const ua = unwrapAdminScalarItem(a);
  const ub = unwrapAdminScalarItem(b);
  return (
    Object.is(ua, ub) ||
    (typeof ua === "string" && typeof ub === "string" && ua.trim() === ub.trim())
  );
};

const schemaIdsEqual = (a: unknown, b: unknown): boolean => {
  if (trimStrEqual(a, b)) return true;
  const ua = unwrapAdminScalarItem(a);
  const ub = unwrapAdminScalarItem(b);
  return (
    typeof ua === "string" &&
    typeof ub === "string" &&
    unquoteIdentifier(ua.trim()).trim() === unquoteIdentifier(ub.trim()).trim()
  );
};

const numericEqual = (
  a: unknown,
  b: unknown,
  coerceFn: (v: unknown) => unknown,
): boolean => {
  const na = coerceFn(a);
  const nb = coerceFn(b);
  return typeof na === "number" && typeof nb === "number" && Object.is(na, nb);
};

export interface RtreeSeriesConflictSpec {
  readonly keys: readonly string[];
  readonly kind: "string" | "schema" | "rtreeDim" | "seriesInt";
}

export const RTREE_CONFLICT_SPECS: Record<string, RtreeSeriesConflictSpec> = {
  tableName: { keys: RTREE_ALL_TABLE_KEYS, kind: "string" },
  schema: { keys: RTREE_SERIES_ALL_SCHEMA_KEYS, kind: "schema" },
  dimensions: { keys: RTREE_ALL_DIM_KEYS, kind: "rtreeDim" },
  idColumn: { keys: RTREE_ALL_ID_COL_KEYS, kind: "string" },
};

export const SERIES_CONFLICT_SPECS: Record<string, RtreeSeriesConflictSpec> = {
  tableName: { keys: RTREE_ALL_TABLE_KEYS, kind: "string" },
  schema: { keys: RTREE_SERIES_ALL_SCHEMA_KEYS, kind: "schema" },
  start: { keys: SERIES_ALL_START_KEYS, kind: "seriesInt" },
  stop: { keys: SERIES_ALL_STOP_KEYS, kind: "seriesInt" },
  step: { keys: SERIES_ALL_STEP_KEYS, kind: "seriesInt" },
  columnName: { keys: SERIES_ALL_COL_KEYS, kind: "string" },
};

/** Reject positional values that conflict with populated canonical or alias options keys. */
export const assertRtreeOrSeriesPositionalNoConflict = (
  opts: Record<string, unknown>,
  canonKey: string,
  posVal: unknown,
  specs: Record<string, RtreeSeriesConflictSpec>,
  throwOnError: boolean,
): boolean => {
  if (posVal === undefined || posVal === null) return true;
  const spec = specs[canonKey];
  if (!spec) return true;

  for (const key of spec.keys) {
    const existing = opts[key];
    if (existing === undefined || existing === null) continue;
    const matches =
      spec.kind === "string"
        ? trimStrEqual(posVal, existing)
        : spec.kind === "schema"
          ? schemaIdsEqual(posVal, existing)
          : numericEqual(
              posVal,
              existing,
              spec.kind === "rtreeDim"
                ? coerceRtreeDimensions
                : coerceOptionalSeriesInt,
            );
    if (!matches) {
      if (throwOnError) {
        throw new ValidationError(
          `Conflicting positional and options '${canonKey}' values: specify only one ${canonKey} or ensure they match`,
        );
      }
      return false;
    }
  }
  return true;
};

/** Unwrap a single clean `Map`, 1-item `Array`/`Set`, or plain options object; preserve dirty payloads for rejection. */
export const unwrapRtreeOrSeriesSingleContainer = (
  rawVal: unknown,
  stringCamelKeys: ReadonlySet<string>,
): unknown => {
  if (isMapValue(rawVal)) {
    const plain = extractSafeMapRecord(rawVal);
    return typeof plain === "symbol"
      ? plain
      : normalizeRtreeOrSeriesObjectKeyOrder(plain, stringCamelKeys);
  }
  if (
    isRecord(rawVal) &&
    isPlainZeroArgObject(rawVal) &&
    Object.getOwnPropertySymbols(rawVal).length === 0 &&
    Object.keys(rawVal).length === 1 &&
    rawVal["tableName"] !== undefined &&
    isMapValue(rawVal["tableName"])
  ) {
    const plain = extractSafeMapRecord(rawVal["tableName"]);
    return typeof plain === "symbol"
      ? plain
      : normalizeRtreeOrSeriesObjectKeyOrder(plain, stringCamelKeys);
  }
  if (isPlainZeroArgObject(rawVal)) {
    const safe = copySafePlainRecord(rawVal);
    return typeof safe === "symbol"
      ? safe
      : normalizeRtreeOrSeriesObjectKeyOrder(safe, stringCamelKeys);
  }
  return INVALID_ADMIN_INPUT;
};
