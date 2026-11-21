/**
 * Aliases & Structural Integrity Helpers for Vector Batch Store Validation
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { isMapInstance } from "./helpers-coercion.js";
import {
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
} from "./helpers-strict.js";

export const VECTOR_BATCH_STORE_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  idCol: "idColumn",
  id_col: "idColumn",
  id_column: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  primary_key: "idColumn",
  vectorCol: "vectorColumn",
  vector_column: "vectorColumn",
  vecCol: "vectorColumn",
  vec_col: "vectorColumn",
  embeddingColumn: "vectorColumn",
  embedding_column: "vectorColumn",
  embeddingCol: "vectorColumn",
  embedding_col: "vectorColumn",
  vecColumn: "vectorColumn",
  vec_column: "vectorColumn",
  column: "vectorColumn",
  col: "vectorColumn",
  rows: "items",
  vectors: "items",
  data: "items",
  records: "items",
  entries: "items",
  batch: "items",
};

export const BATCH_ITEM_ALIASES: Record<string, string> = {
  rowId: "id",
  row_id: "id",
  pk: "id",
  primaryKey: "id",
  primary_key: "id",
  vectorId: "id",
  vector_id: "id",
  key: "id",
  vec: "vector",
  v: "vector",
  embedding: "vector",
  values: "vector",
  meta: "metadata",
  data: "metadata",
  extra: "metadata",
  attributes: "metadata",
  properties: "metadata",
};

export const RESERVED_BATCH_TOP_KEYS = new Set<string>([
  "table",
  "schema",
  "idColumn",
  "vectorColumn",
  "items",
  ...Object.keys(VECTOR_BATCH_STORE_ALIASES),
]);

export const BATCH_ITEM_CANONICAL_KEYS = new Set(["id", "vector", "metadata"]);

/** Parse `{...}` or `[...]` JSON strings, returning original value on failure. */
export function tryParseJsonStructured(val: unknown): unknown {
  if (typeof val !== "string") {
    return val;
  }
  const trimmed = val.trim();
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return val;
    }
  }
  return val;
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  const idx = Number(key);
  return (
    Number.isInteger(idx) &&
    idx >= 0 &&
    idx < length &&
    String(idx) === key
  );
}

const UNSAFE_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function hasUnsafeContainerOwnProps(
  val: object,
  allowArrayIndices: boolean,
): boolean {
  if (
    Object.getOwnPropertySymbols(val).length > 0 ||
    hasExtraContainerProperties(val, allowArrayIndices)
  ) {
    return true;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  if (ownNames.some((k) => UNSAFE_OBJECT_KEYS.has(k))) {
    return true;
  }
  if (!allowArrayIndices) {
    return ownNames.length > 0;
  }
  const len = Array.isArray(val)
    ? val.length
    : "length" in val && typeof val.length === "number"
      ? val.length
      : 0;
  const allowLength = Array.isArray(val);
  for (const key of ownNames) {
    if (allowLength && key === "length") {
      continue;
    }
    if (!isCanonicalArrayIndex(key, len)) {
      return true;
    }
  }
  return false;
}

function hasUnsafePlainOwnKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.getOwnPropertyNames(val).some((k) => UNSAFE_OBJECT_KEYS.has(k))
  );
}

/**
 * Recursively reject non-plain objects (`Date`, `RegExp`, `Error`, `URL`, class instances),
 * cycles, sparse arrays, functions, symbols, dirty containers, `Symbol` keys, and own
 * `__proto__`/`constructor`/`prototype` keys while deferring binary-slot validation to
 * canonicalized top/item field inspection.
 */
export function hasInvalidBatchStructure(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined) {
    return false;
  }
  const t = typeof val;
  if (t === "string" || t === "number" || t === "boolean" || t === "bigint") {
    return false;
  }
  if (t !== "object") {
    return true;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isVectorTypedArrayOrBinary(val)) {
    const isIndexed =
      ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      Object.prototype.toString.call(val) !== "[object DataView]";
    return hasUnsafeContainerOwnProps(val, isIndexed);
  }
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      if (hasUnsafeContainerOwnProps(val, true)) {
        return true;
      }
      for (let i = 0; i < val.length; i++) {
        if (!(i in val) || hasInvalidBatchStructure(val[i], seen)) {
          return true;
        }
      }
      return false;
    }
    if (isVectorSetInstance(val)) {
      if (hasUnsafeContainerOwnProps(val, false)) {
        return true;
      }
      for (const item of val) {
        if (hasInvalidBatchStructure(item, seen)) {
          return true;
        }
      }
      return false;
    }
    if (isMapInstance(val)) {
      if (hasUnsafeContainerOwnProps(val, false)) {
        return true;
      }
      for (const [k, v] of val.entries()) {
        if (
          (typeof k === "string" && UNSAFE_OBJECT_KEYS.has(k)) ||
          hasInvalidBatchStructure(k, seen) ||
          hasInvalidBatchStructure(v, seen)
        ) {
          return true;
        }
      }
      return false;
    }
    if (!isPlainZeroArgObject(val) || hasUnsafePlainOwnKeys(val)) {
      return true;
    }
    for (const v of Object.values(val)) {
      if (hasInvalidBatchStructure(v, seen)) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

/** Return a shallow copy with `undefined` consumed aliases removed. */
export function stripUndefinedAliases(
  record: Record<string, unknown>,
  aliasMap: Record<string, string>,
): Record<string, unknown> {
  const out = Object.fromEntries(Object.entries(record));
  for (const [alias, canonical] of Object.entries(aliasMap)) {
    if (alias !== canonical && alias in out && out[alias] === undefined) {
      Reflect.deleteProperty(out, alias);
    }
  }
  return out;
}
