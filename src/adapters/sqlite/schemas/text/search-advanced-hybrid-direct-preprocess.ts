/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards
 * for `sqlite_advanced_search` and `sqlite_hybrid_search`
 *
 * Cycle-free Direct MCP preprocessors (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects (except numeric TypedArrays in hybrid vector slots),
 * containers (`Set`/`Map`/unexpected arrays), Symbols, own `__proto__`, and
 * Code Mode coercions or positional/swapped-schema heuristics, while resolving
 * documented registration aliases literally with canonical-over-alias precedence.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import {
  copySafeOwnRegexProps,
  foldNonBlankSchemaIntoTable,
  hasDeepDirtyRegexValue,
  normalizeDirectWherePolymorphism,
  splitRegexDottedRef,
} from "./regex-direct-preprocess.js";
import { extractDirectReplaceTrimDottedContext } from "./replace-trim-direct-preprocess.js";
import { isNumericTypedArray } from "./search-helpers.js";
import {
  ADVANCED_DIRECT_ALIAS_MAP,
  ADVANCED_OPTIONAL_KEYS,
  DIRECT_COL_ARRAY_KEYS,
  DIRECT_SCHEMA_KEYS,
  DIRECT_TABLE_KEYS,
  HYBRID_DIRECT_ALIAS_MAP,
  HYBRID_OPTIONAL_KEYS,
  HYBRID_VECTOR_SLOTS,
  HYBRID_VEC_COL_KEYS,
  SINGULAR_TECHNIQUE_KEYS,
} from "./search-advanced-hybrid-direct-aliases.js";

/** Sentinel emitted when input contains non-plain JS objects, dirty containers, or Symbols. */
export const INVALID_ADVANCED_HYBRID_INPUT = Symbol(
  "INVALID_ADVANCED_HYBRID_INPUT",
);

/** Re-export shared omitted-table dotted column context extractor for advanced search. */
export const extractDirectAdvancedDottedContext =
  extractDirectReplaceTrimDottedContext;

function normalizeNegZero(n: number): number {
  return Object.is(n, -0) ? 0 : n;
}

function resolveDirectAliases(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
  wrapSingularTechniques: boolean,
): void {
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    if (!(aliasKey in obj)) continue;
    let aliasVal = obj[aliasKey];
    if (
      DIRECT_COL_ARRAY_KEYS.has(aliasKey) &&
      Array.isArray(aliasVal) &&
      aliasVal.length === 1 &&
      typeof aliasVal[0] === "string"
    ) {
      aliasVal = aliasVal[0];
    }
    if (
      wrapSingularTechniques &&
      SINGULAR_TECHNIQUE_KEYS.has(aliasKey) &&
      typeof aliasVal === "string"
    ) {
      aliasVal = [aliasVal];
    }
    const canonVal = obj[canonicalKey];
    const isCanonMissing = canonVal === undefined || canonVal === null;
    if (isCanonMissing && aliasVal !== undefined && aliasVal !== null) {
      obj[canonicalKey] = aliasVal;
    }
    Reflect.deleteProperty(obj, aliasKey);
  }
}

function applyOmittedTableDottedSplit(
  obj: Record<string, unknown>,
  colKey: "column" | "vectorColumn",
): void {
  if (obj["table"] === undefined && typeof obj[colKey] === "string") {
    const split =
      splitRegexDottedRef(obj[colKey]) ??
      splitRegexDottedRef(unquoteIdentifier(obj[colKey]));
    if (split !== null) {
      obj["table"] = split.table;
      obj[colKey] = split.column;
    }
  }
}

/**
 * Direct MCP registration guard for `conditions` on `sqlite_advanced_search`
 * and `sqlite_hybrid_search`. Converts `null` to `undefined` and rejects dirty
 * objects/containers (`Date`, `RegExp`, `Set`, `Map`, TypedArrays, Symbols).
 */
export function coerceDirectAdvancedHybridConditionsGuard(
  val: unknown,
): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyRegexValue(val, false)) {
    return false;
  }
  return val;
}

/**
 * Extract omitted-table dotted `vectorColumn` context for Direct MCP `sqlite_hybrid_search`.
 */
export function extractDirectHybridDottedContext(raw: unknown): {
  hasTable: boolean;
  schemaHint: string | undefined;
  dottedCol: string | undefined;
} {
  if (!isPlainZeroArgObject(raw) || !isRecord(raw)) {
    return { hasTable: false, schemaHint: undefined, dottedCol: undefined };
  }
  const hasTable = DIRECT_TABLE_KEYS.some(
    (k) => raw[k] !== undefined && raw[k] !== null,
  );
  let schemaHint: string | undefined;
  for (const k of DIRECT_SCHEMA_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && v.trim() !== "") {
      schemaHint = v;
      break;
    }
  }
  let col: string | undefined;
  for (const k of HYBRID_VEC_COL_KEYS) {
    const v = raw[k];
    if (typeof v === "string" && v.trim() !== "") {
      col = v;
      break;
    }
    if (
      DIRECT_COL_ARRAY_KEYS.has(k) &&
      Array.isArray(v) &&
      v.length === 1 &&
      typeof v[0] === "string" &&
      v[0].trim() !== ""
    ) {
      col = v[0];
      break;
    }
  }
  return {
    hasTable,
    schemaHint,
    dottedCol: col?.includes(".") === true ? col : undefined,
  };
}

/**
 * Direct MCP preprocessor for `sqlite_advanced_search`.
 */
export function preprocessAdvancedDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveDirectAliases(obj, ADVANCED_DIRECT_ALIAS_MAP, true);
  normalizeDirectWherePolymorphism(obj);
  applyOmittedTableDottedSplit(obj, "column");
  foldNonBlankSchemaIntoTable(obj);

  for (const key of ADVANCED_OPTIONAL_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of ["table", "column", "searchTerm"] as const) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }
  for (const numKey of ["fuzzyThreshold", "limit", "offset"] as const) {
    const val = obj[numKey];
    if (typeof val === "number") {
      obj[numKey] = normalizeNegZero(val);
    }
  }

  return obj;
}

function hasInvalidHybridDirectFields(raw: Record<string, unknown>): boolean {
  for (const [k, v] of Object.entries(raw)) {
    if (!HYBRID_VECTOR_SLOTS.has(k)) {
      if (hasDeepDirtyRegexValue(v, false)) {
        return true;
      }
      continue;
    }
    if (v === null || v === undefined) continue;
    if (isNumericTypedArray(v)) {
      if (hasForbiddenCoreOwnKeys(v) || hasExtraContainerProperties(v, true)) {
        return true;
      }
    } else if (hasDeepDirtyRegexValue(v, false)) {
      return true;
    }
  }
  return false;
}

/**
 * Direct MCP preprocessor for `sqlite_hybrid_search`.
 * Allows numeric TypedArrays (e.g., `Float32Array`) strictly in vector slots.
 */
export function preprocessHybridDirectParams(raw: unknown): unknown {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasForbiddenCoreOwnKeys(raw)
  ) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }
  if (hasInvalidHybridDirectFields(raw)) {
    return INVALID_ADVANCED_HYBRID_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  for (const slot of ["queryVector", "query_vector", "embedding", "vec"] as const) {
    const slotVal = obj[slot];
    if (isNumericTypedArray(slotVal)) {
      obj[slot] = Array.from(slotVal, normalizeNegZero);
    }
  }

  resolveDirectAliases(obj, HYBRID_DIRECT_ALIAS_MAP, false);

  if ("vector" in obj) {
    const vecVal = obj["vector"];
    if (typeof vecVal === "string") {
      const curCol = obj["vectorColumn"];
      if (curCol === undefined || curCol === null) {
        obj["vectorColumn"] = vecVal;
      }
    } else if (vecVal !== undefined && vecVal !== null) {
      const curVec = obj["queryVector"];
      if (curVec === undefined || curVec === null) {
        obj["queryVector"] = isNumericTypedArray(vecVal)
          ? Array.from(vecVal, normalizeNegZero)
          : vecVal;
      }
    }
    Reflect.deleteProperty(obj, "vector");
  }

  normalizeDirectWherePolymorphism(obj);
  applyOmittedTableDottedSplit(obj, "vectorColumn");
  foldNonBlankSchemaIntoTable(obj);

  for (const key of HYBRID_OPTIONAL_KEYS) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  if (obj["table"] === null) {
    Reflect.deleteProperty(obj, "table");
  }
  for (const numKey of [
    "limit",
    "offset",
    "rrfK",
    "ftsWeight",
    "vectorWeight",
  ] as const) {
    const val = obj[numKey];
    if (typeof val === "number") {
      obj[numKey] = normalizeNegZero(val);
    }
  }
  if (Array.isArray(obj["queryVector"])) {
    obj["queryVector"] = obj["queryVector"].map((item: unknown) =>
      typeof item === "number" ? normalizeNegZero(item) : item,
    );
  }

  return obj;
}
