/**
 * Cycle-Free Direct MCP Input-Hygiene & Schema Extraction Helpers for Vector Tools
 *
 * Rejects non-plain prototypes (Set, Map, Date, RegExp, Error, URL, custom classes),
 * cycles, sparse arrays, dirty containers, Symbol keys, own `__proto__`/`constructor`/`prototype`,
 * disallowed binary values, and blank/empty canonical overrides without importing from
 * `codemode/` or `tools/`.
 */

import {
  hasForbiddenOwnKey,
  isPlainZeroArgObject,
} from "../../../../utils/type-guards.js";
import { isBlankIdentifierValue } from "../../../../utils/zod-helpers.js";
import { setSafeOwnProp } from "../../../sqlite-helpers.js";
import {
  coerceNumberArray,
  isBinaryBufferOrView,
  isMapInstance,
  isNumericTypedArray,
} from "./helpers-coercion.js";
import {
  normalizeVectorMetric,
  scopeVectorTableName,
  splitQuoteAwareReturnColumns,
} from "./helpers-id-meta.js";
import {
  hasBlankCanonicalOverride,
  INVALID_VECTOR_INPUT,
  isVectorSetInstance,
  isVectorTypedArrayOrBinary,
  VECTOR_METADATA_CONTAINER_KEYS,
} from "./helpers-strict.js";

export const STRICT_NUMERIC_TOKEN_RE =
  /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
export const STRICT_DECIMAL_INT_RE = /^[+-]?\d+$/;

const SCHEMA_ALIAS_KEYS = ["schema", "database", "db", "alias"] as const;

function isCleanMetadataBlob(val: unknown): boolean {
  return Buffer.isBuffer(val) || val instanceof Uint8Array;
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

export function hasUnsafeContainerKeys(
  val: object,
  allowArrayIndices: boolean,
): boolean {
  if (Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val)) {
    return true;
  }
  if (allowArrayIndices && Array.isArray(val)) {
    const ownNames = Object.getOwnPropertyNames(val);
    if (ownNames.length !== val.length + 1) return true;
    for (let i = 0; i < val.length; i++) {
      if (!(i in val)) return true;
    }
    return false;
  }
  const ownNames = Object.getOwnPropertyNames(val);
  if (!allowArrayIndices) {
    return ownNames.length > 0;
  }
  const len =
    "length" in val && typeof val.length === "number" ? val.length : 0;
  for (const key of ownNames) {
    if (!isCanonicalArrayIndex(key, len)) return true;
  }
  return false;
}

export function hasUnsafePlainKeys(val: object): boolean {
  return (
    Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val)
  );
}

export interface DirectWalkOptions {
  allowedBinaryKeys: ReadonlySet<string>;
  allowBinaryHere?: boolean;
  insideMetadata?: boolean;
  seen?: WeakSet<object>;
}

function hasInvalidDirectArray(
  val: readonly unknown[],
  options: DirectWalkOptions,
  seen: WeakSet<object>,
): boolean {
  if (hasUnsafeContainerKeys(val, true)) return true;
  const childOptions: DirectWalkOptions = {
    allowedBinaryKeys: options.allowedBinaryKeys,
    insideMetadata: options.insideMetadata === true,
    seen,
  };
  for (let i = 0; i < val.length; i++) {
    if (!(i in val)) return true;
    const item: unknown = val[i];
    if (item !== null && typeof item === "object") {
      if (hasInvalidDirectInputValue(item, childOptions)) return true;
    } else if (typeof item === "symbol" || typeof item === "function") {
      return true;
    }
  }
  return false;
}

/**
 * Recursively reject non-plain objects (including Set/Map/Date/RegExp/Error/URL),
 * cycles, sparse arrays, dirty containers, Symbol keys, unsafe prototype keys,
 * and disallowed binary TypedArray/Buffer/DataView/ArrayBuffer values.
 */
export function hasInvalidDirectInputValue(
  val: unknown,
  options: DirectWalkOptions,
): boolean {
  if (val === null || val === undefined) return false;
  const t = typeof val;
  if (t === "string" || t === "number" || t === "boolean" || t === "bigint") {
    return false;
  }
  if (t !== "object") return true;

  if (isVectorSetInstance(val) || isMapInstance(val)) {
    return true;
  }

  const seen = options.seen ?? new WeakSet();
  if (seen.has(val)) return true;

  if (isVectorTypedArrayOrBinary(val)) {
    const isIndexed =
      ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      Object.prototype.toString.call(val) !== "[object DataView]";
    if (hasUnsafeContainerKeys(val, isIndexed)) return true;
    if (options.allowBinaryHere === true) return false;
    return !(options.insideMetadata === true && isCleanMetadataBlob(val));
  }

  seen.add(val);
  try {
    if (Array.isArray(val)) {
      return hasInvalidDirectArray(val, options, seen);
    }

    if (!isPlainZeroArgObject(val) || hasUnsafePlainKeys(val)) {
      return true;
    }

    for (const k in val) {
      if (!Object.hasOwn(val, k)) continue;
      if (
        hasInvalidDirectInputValue(val[k], {
          allowedBinaryKeys: options.allowedBinaryKeys,
          allowBinaryHere:
            options.allowBinaryHere === true ||
            options.allowedBinaryKeys.has(k),
          insideMetadata:
            options.insideMetadata === true ||
            VECTOR_METADATA_CONTAINER_KEYS.has(k),
          seen,
        })
      ) {
        return true;
      }
    }
    return false;
  } finally {
    seen.delete(val);
  }
}

/**
 * Reject blank string, empty array `[]`, or empty plain object `{}` canonical
 * fields when a non-null/non-undefined alias for that field is also provided.
 */
export function hasBlankOrEmptyCanonicalOverride(
  val: unknown,
  aliasMap: Record<string, string>,
  emptyCanonicalKeys: readonly string[],
): boolean {
  if (!isPlainZeroArgObject(val)) return false;
  if (hasBlankCanonicalOverride(val, aliasMap)) return true;

  let emptySet: Set<string> | undefined;
  for (const alias in val) {
    if (!Object.hasOwn(val, alias) || val[alias] === undefined || val[alias] === null) {
      continue;
    }
    const canonical = Object.hasOwn(aliasMap, alias)
      ? aliasMap[alias]
      : undefined;
    if (canonical === undefined || !(canonical in val)) continue;
    emptySet ??= new Set(emptyCanonicalKeys);
    if (!emptySet.has(canonical)) continue;
    const cVal = val[canonical];
    if (
      (Array.isArray(cVal) && cVal.length === 0) ||
      (isPlainZeroArgObject(cVal) && Object.keys(cVal).length === 0) ||
      isBlankIdentifierValue(cVal)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Scope a literal `table` or `tableName` using literal `schema` when present,
 * preserving invalid non-string `schema` values so `.strict()` rejects them cleanly.
 */
export function applyDirectLiteralTableScope(
  record: Record<string, unknown>,
  tableKey: "tableName" | "table",
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k in record) {
    if (!Object.hasOwn(record, k)) continue;
    setSafeOwnProp(out, k, record[k]);
  }
  if (typeof out["schema"] === "string") {
    const rawSchemaTrimmed = out["schema"].trim();
    const currentTbl = out[tableKey];
    if (typeof currentTbl === "string" && currentTbl.trim() !== "") {
      out[tableKey] = scopeVectorTableName(currentTbl, rawSchemaTrimmed);
    }
    Reflect.deleteProperty(out, "schema");
  } else if (out["schema"] === null || out["schema"] === undefined) {
    Reflect.deleteProperty(out, "schema");
  }
  return out;
}

/**
 * Pre-validate a raw Direct MCP payload container: returns `INVALID_VECTOR_INPUT`
 * for functions, symbols, binary buffers, non-plain JS objects (`Date`, `RegExp`,
 * `Error`, `URL`, custom classes), blank/empty canonical overrides, or dirty inputs;
 * leaves `null`, `undefined`, primitives, `Array`, `Set`, and `Map` for Zod's
 * strict object check (or returns validated plain object).
 */
export function validateDirectRootContainer(
  val: unknown,
  aliasMap: Record<string, string>,
  emptyCanonicalKeys: readonly string[],
  allowedBinaryKeys: ReadonlySet<string>,
): { kind: "passthrough"; value: unknown } | { kind: "plain"; record: Record<string, unknown> } {
  if (
    typeof val === "function" ||
    typeof val === "symbol" ||
    isVectorTypedArrayOrBinary(val)
  ) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }
  if (!isPlainZeroArgObject(val)) {
    if (
      typeof val === "object" &&
      val !== null &&
      !Array.isArray(val) &&
      !isVectorSetInstance(val) &&
      !isMapInstance(val)
    ) {
      return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
    }
    return { kind: "passthrough", value: val };
  }
  if (
    hasBlankOrEmptyCanonicalOverride(val, aliasMap, emptyCanonicalKeys) ||
    hasInvalidDirectInputValue(val, { allowedBinaryKeys })
  ) {
    return { kind: "passthrough", value: INVALID_VECTOR_INPUT };
  }
  return { kind: "plain", record: val };
}

/**
 * Extract an explicit non-empty `schema`/`database`/`db`/`alias` parameter from
 * a plain Direct MCP input object without Code Mode JSON/Map/tuple unwrapping.
 */
export function extractDirectExplicitVectorSchema(
  params: unknown,
): string | undefined {
  if (!isPlainZeroArgObject(params)) {
    return undefined;
  }
  for (const key of SCHEMA_ALIAS_KEYS) {
    const candidate = params[key];
    if (typeof candidate === "string" && candidate.trim() !== "") {
      return candidate.trim();
    }
  }
  return undefined;
}

/** Normalize `-0` scalar IDs without coercing BigInt, Array, or TypedArray values. */
export const coerceDirectScalarId = (val: unknown): unknown =>
  typeof val === "number" && Object.is(val, -0) ? 0 : val;

/** Coerce strict Direct MCP vector values (number[], JSON/CSV string, clean TypedArray/Buffer). */
export const coerceDirectVectorValues = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    return val.map((item: unknown) =>
      typeof item === "number" && Object.is(item, -0) ? 0 : item,
    );
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.every(
            (el: unknown) => typeof el === "number" && Number.isFinite(el),
          )
        ) {
          return parsed.map((el: number) => (Object.is(el, -0) ? 0 : el));
        }
      } catch {
        return val;
      }
      return val;
    }
    if (trimmed.includes(",") && !trimmed.startsWith("{")) {
      const parts = trimmed.split(",").map((s) => s.trim());
      if (parts.some((p) => p.length === 0)) return val;
      const nums: number[] = [];
      for (const part of parts) {
        if (!STRICT_NUMERIC_TOKEN_RE.test(part)) return val;
        const n = Number(part);
        if (!Number.isFinite(n)) return val;
        nums.push(Object.is(n, -0) ? 0 : n);
      }
      return nums;
    }
    return val;
  }
  if (isNumericTypedArray(val) || isBinaryBufferOrView(val)) {
    return coerceNumberArray(val);
  }
  return val;
};

/** Parse JSON object metadata string strictly in Direct MCP, rejecting blank strings & unsafe keys. */
export function parseDirectMetadataString(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed === "") return raw;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (
        isPlainZeroArgObject(parsed) &&
        !hasInvalidDirectInputValue(parsed, {
          allowedBinaryKeys: new Set(),
          insideMetadata: true,
        })
      ) {
        return parsed;
      }
      if (isPlainZeroArgObject(parsed)) {
        return INVALID_VECTOR_INPUT;
      }
    } catch {
      return raw;
    }
  }
  return raw;
}

/** Strict Direct MCP optional integer coercion (`null` -> `undefined`, decimal integer strings only). */
export const coerceDirectOptionalInt = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") return Object.is(val, -0) ? 0 : val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || !STRICT_DECIMAL_INT_RE.test(trimmed)) return val;
    const n = Number(trimmed);
    return Object.is(n, -0) ? 0 : n;
  }
  return val;
};

/** Strict Direct MCP optional finite number coercion (`null` -> `undefined`, decimal float strings only). */
export const coerceDirectOptionalNumber = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "number") return Object.is(val, -0) ? 0 : val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "" || !STRICT_NUMERIC_TOKEN_RE.test(trimmed)) return val;
    const n = Number(trimmed);
    return Number.isFinite(n) ? (Object.is(n, -0) ? 0 : n) : val;
  }
  return val;
};

/** Strict Direct MCP optional boolean coercion (`null` -> `undefined`, boolean or `"true"`/`"false"` only). */
export const coerceDirectOptionalBoolean = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return val;
};

/** Strict Direct MCP metric coercion (`null` -> `undefined`, string metrics only). */
export const normalizeDirectVectorMetric = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (typeof val !== "string") return val;
  return normalizeVectorMetric(val);
};

/** Strict Direct MCP returnColumns coercion (`null` -> `undefined`, `string[]` / JSON array / quote-aware CSV). */
export const coerceDirectReturnColumns = (val: unknown): unknown => {
  if (val === null) return undefined;
  if (Array.isArray(val)) return val;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return val;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        return val;
      }
    }
    if (val.includes(",")) {
      const parts = splitQuoteAwareReturnColumns(val);
      if (parts !== null && parts.length > 0) {
        return parts;
      }
    }
    return [val];
  }
  return val;
};
