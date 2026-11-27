/**
 * Geospatial Coercion & Identifier Splitting Helpers
 *
 * Shared container-safe coercion and string/tuple helpers for geospatial
 * tool preprocessing and Dual-Schema registration.
 */

import {
  DECIMAL_NUMBER_REGEX,
  hasExtraContainerProperties,
  isArrayBuffer,
  isPlainZeroArgObject,
  isRecord,
} from "../../../utils/type-guards.js";
import {
  parseTableReference,
  quoteSingleIdentifier,
  unquoteIdentifier,
} from "../../../utils/identifiers.js";
import {
  isDisallowedValueObject,
  isUnsetOrBlank,
} from "./core/convenience-preprocess.js";
import {
  copySafePlainRecord,
  extractSafeMapRecord,
} from "./core/upsert-and-batch-coercion.js";

/** Sentinel emitted when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_GEO_TABLE_INPUT = Symbol.for(
  "db-mcp.invalid-geo-table-input",
);

/** Detect ES6 Set or cross-realm Set instances. */
export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Detect clean numeric TypedArrays without extra own properties or Symbols (excludes DataView/Uint8Array/Buffer). */
export const isCleanNumericTypedArray = (
  val: unknown,
): val is object & Iterable<unknown> => {
  if (
    typeof val !== "object" ||
    val === null ||
    !ArrayBuffer.isView(val) ||
    val instanceof DataView ||
    val instanceof Uint8Array ||
    val instanceof Uint8ClampedArray ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(val))
  ) {
    return false;
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return false;
  }
  for (const key of Object.keys(val)) {
    if (!/^(?:0|[1-9]\d*)$/.test(key)) {
      return false;
    }
  }
  return (
    Symbol.iterator in val &&
    typeof Reflect.get(val, Symbol.iterator) === "function"
  );
};

/** Unwrap clean Array or Set containers, rejecting custom own properties or Symbols. */
export const unwrapCleanArrayOrSet = (
  val: unknown,
): unknown[] | symbol | undefined => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_GEO_TABLE_INPUT;
    }
    return Array.from<unknown>(val);
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_GEO_TABLE_INPUT;
    }
    return Array.from(val);
  }
  return undefined;
};

/** Unwrap clean 1-element string Array/Set containers; rejects other objects. */
export const unwrapSingleCleanString = (rawVal: unknown): unknown => {
  if (typeof rawVal !== "object" || rawVal === null) {
    return rawVal;
  }
  const arr = unwrapCleanArrayOrSet(rawVal);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== undefined) {
    return arr.length === 1 && typeof arr[0] === "string"
      ? arr[0]
      : INVALID_GEO_TABLE_INPUT;
  }
  return INVALID_GEO_TABLE_INPUT;
};

/** Assign `val` to `target[key]` only when `target[key]` is unset or blank string. */
export const assignIfUnset = (
  target: Record<string, unknown>,
  key: string,
  val: unknown,
): void => {
  if (isUnsetOrBlank(target[key]) && val !== undefined && val !== null) {
    target[key] = val;
  }
};

/**
 * Split a comma-separated column list while preserving commas inside
 * SQLite identifier quotes ("...", '...', `...`, [...]).
 */
export function splitQuotedCommaColumns(input: string): string[] {
  const parts: string[] = [];
  let current = "";
  let inQuote: '"' | "'" | "`" | "]" | null = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuote !== null) {
      if (ch === inQuote) {
        if (input[i + 1] === inQuote) {
          current += ch + ch;
          i++;
          continue;
        }
        inQuote = null;
      }
      current += ch ?? "";
    } else if (ch === '"' || ch === "'" || ch === "`") {
      inQuote = ch;
      current += ch;
    } else if (ch === "[") {
      inQuote = "]";
      current += ch;
    } else if (ch === ",") {
      const trimmed = current.trim();
      if (trimmed.length > 0) parts.push(trimmed);
      current = "";
    } else {
      current += ch ?? "";
    }
  }
  const finalTrimmed = current.trim();
  if (finalTrimmed.length > 0) parts.push(finalTrimmed);
  return parts;
}

/**
 * Split a 2-part `"table.column"` or 3-part `"schema.table.column"` identifier reference.
 */
export function splitQualifiedColumn(
  colStr: string,
): { derivedTable: string; derivedCol: string } | null {
  const trimmed = colStr.trim();
  let parsed1 = parseTableReference(trimmed);
  if (parsed1.schema === undefined && trimmed.includes(".")) {
    const unquoted = unquoteIdentifier(trimmed).trim();
    if (unquoted !== trimmed && unquoted.includes(".")) {
      parsed1 = parseTableReference(unquoted);
    }
  }
  if (
    parsed1.schema !== undefined &&
    parsed1.schema.trim() !== "" &&
    parsed1.table.trim() !== ""
  ) {
    let parsed2 = parseTableReference(parsed1.table.trim());
    if (parsed2.schema === undefined && parsed1.table.includes(".")) {
      const unquoted2 = unquoteIdentifier(parsed1.table.trim()).trim();
      if (unquoted2 !== parsed1.table.trim() && unquoted2.includes(".")) {
        parsed2 = parseTableReference(unquoted2);
      }
    }
    if (
      parsed2.schema !== undefined &&
      parsed2.schema.trim() !== "" &&
      parsed2.table.trim() !== ""
    ) {
      return {
        derivedTable: `${quoteSingleIdentifier(parsed1.schema.trim())}.${quoteSingleIdentifier(parsed2.schema.trim())}`,
        derivedCol: parsed2.table.trim(),
      };
    }
    return {
      derivedTable: parsed1.schema.trim(),
      derivedCol: parsed1.table.trim(),
    };
  }
  return null;
}

/**
 * Coerce numeric geo inputs, unwrapping clean single-item containers and rejecting
 * hex/binary/octal literals and dirty objects.
 */
export const coerceGeoNumber = (
  rawVal: unknown,
  blankAsUndefined: boolean,
): unknown => {
  let val = rawVal;
  if (typeof val === "object" && val !== null) {
    const arr = unwrapCleanArrayOrSet(val);
    if (typeof arr === "symbol") {
      return INVALID_GEO_TABLE_INPUT;
    }
    if (arr !== undefined) {
      if (arr.length === 1 && arr[0] !== null && arr[0] !== undefined) {
        val = arr[0];
      } else {
        return INVALID_GEO_TABLE_INPUT;
      }
    } else if (isCleanNumericTypedArray(val)) {
      const typed = Array.from(val);
      if (typed.length === 1 && typed[0] !== null && typed[0] !== undefined) {
        val = typed[0];
      } else {
        return INVALID_GEO_TABLE_INPUT;
      }
    } else {
      return INVALID_GEO_TABLE_INPUT;
    }
  }
  if (typeof val === "symbol" || typeof val === "function") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") {
      return blankAsUndefined ? undefined : rawVal;
    }
    if (!DECIMAL_NUMBER_REGEX.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : rawVal;
  }
  return val;
};

/** Coerce optional numbers in geo MCP registration schemas (`null` and blank strings -> `undefined`). */
export const coerceOptionalGeoRegistrationNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceGeoNumber(val, true);
};

/** Coerce single, comma-separated, JSON-array, or clean Set `returnColumns` into `string[]`. */
export const coerceGeoReturnColumns = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  const arr = unwrapCleanArrayOrSet(val);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== undefined) {
    return arr;
  }
  if (typeof val === "object") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return parsed;
      } catch {
        // Fall through to quote-aware comma-split
      }
    }
    return splitQuotedCommaColumns(trimmed);
  }
  return val;
};

/** Coerce optional `returnColumns` / `coordColumns` in geo MCP registration schemas. */
export const coerceOptionalGeoRegistrationColumnList = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_GEO_TABLE_INPUT;
  }
  return coerceGeoReturnColumns(val);
};

/** Supported unit aliases normalized to canonical `km | miles | meters`. */
export const GEO_UNIT_ALIASES: ReadonlyMap<string, "km" | "miles" | "meters"> =
  new Map([
    ["km", "km"],
    ["kms", "km"],
    ["kilometer", "km"],
    ["kilometers", "km"],
    ["kilometre", "km"],
    ["kilometres", "km"],
    ["miles", "miles"],
    ["mile", "miles"],
    ["mi", "miles"],
    ["meters", "meters"],
    ["meter", "meters"],
    ["metre", "meters"],
    ["metres", "meters"],
    ["m", "meters"],
  ]);

/** Coerce distance unit strings and clean 1-element containers, keeping invalid strings for Zod rejection. */
export const coerceGeoUnit = (
  rawVal: unknown,
  blankAsUndefined: boolean,
): unknown => {
  const val = unwrapSingleCleanString(rawVal);
  if (typeof val === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (trimmed === "") {
      return blankAsUndefined ? undefined : rawVal;
    }
    return GEO_UNIT_ALIASES.get(trimmed) ?? trimmed;
  }
  return val;
};

/** Coerce optional distance unit in MCP registration schemas (`null` and blank strings -> `undefined`). */
export const coerceOptionalGeoRegistrationUnit = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceGeoUnit(val, true);
};

/** Extract a clean tuple array from Array, Set, numeric TypedArray, JSON array, or numeric CSV. */
export const toCleanGeoTupleArray = (
  val: unknown,
): unknown[] | symbol | null => {
  const arr = unwrapCleanArrayOrSet(val);
  if (typeof arr === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (arr !== undefined) {
    return arr;
  }
  if (isCleanNumericTypedArray(val)) {
    return Array.from(val);
  }
  if (
    typeof val === "object" &&
    val !== null &&
    (ArrayBuffer.isView(val) || isArrayBuffer(val))
  ) {
    return INVALID_GEO_TABLE_INPUT;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) return Array.from<unknown>(parsed);
      } catch {
        // Fall through
      }
    }
    if (trimmed.includes(",")) {
      const parts = trimmed.split(",").map((p) => p.trim());
      if (
        parts.length >= 2 &&
        parts.every((p) =>
          DECIMAL_NUMBER_REGEX.test(p.replace(/^["'`]+|["'`]+$/g, "").trim()),
        )
      ) {
        return parts;
      }
    }
  }
  return null;
};

/** Extract a clean plain record from a plain object, clean Map, or JSON object string. */
export const toCleanGeoObjectOrMapRecord = (
  val: unknown,
): Record<string, unknown> | symbol | null => {
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          const safe = copySafePlainRecord(parsed);
          return typeof safe === "symbol" ? INVALID_GEO_TABLE_INPUT : safe;
        }
      } catch {
        return null;
      }
    }
    return null;
  }
  if (typeof val !== "object" || val === null) {
    return null;
  }
  const fromMap = extractSafeMapRecord(val);
  if (fromMap !== undefined) {
    return typeof fromMap === "symbol" ? INVALID_GEO_TABLE_INPUT : fromMap;
  }
  if (!isPlainZeroArgObject(val) || !isRecord(val)) {
    return INVALID_GEO_TABLE_INPUT;
  }
  const safe = copySafePlainRecord(val);
  return typeof safe === "symbol" ? INVALID_GEO_TABLE_INPUT : safe;
};
