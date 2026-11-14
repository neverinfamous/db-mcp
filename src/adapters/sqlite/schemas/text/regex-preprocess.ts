/**
 * Regex Tool Input Preprocessing & Alias Normalization
 *
 * Preprocesses raw MCP and Code Mode arguments into canonical `RegexExtract` /
 * `RegexMatch` payloads while rejecting non-plain JS objects (`Date`, `RegExp`,
 * TypedArrays, `ArrayBuffer`), preserving strict unknown-key rejection, and
 * guaranteeing pre-parse + validation idempotency.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { preprocessRegexParams } from "../../tools/text/helpers-preprocess-formatting.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import { normalizeConditions } from "../where.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects appear anywhere in input */
export const INVALID_REGEX_INPUT = Symbol("INVALID_REGEX_INPUT");

const COMMON_ALIAS_KEYS = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "database",
  "db",
  "alias",
  "regex",
  "regexp",
  "expr",
  "expression",
  "regexFlags",
  "regex_flags",
  "condition",
  "filter",
  "where",
  "where_clause",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "skip",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
  "include_row_data",
] as const;

const EXTRACT_ONLY_ALIAS_KEYS = [
  "group",
  "captureGroup",
  "capture_group",
  "index",
  "group_index",
] as const;

const MATCH_ONLY_ALIAS_KEYS = [
  "invert",
  "negate",
  "not",
  "invert_match",
] as const;

const OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "flags",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "includeRowData",
  "groupIndex",
  "invertMatch",
] as const;

const isSetInstance = (val: unknown): val is Set<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const isMapInstance = (val: unknown): val is Map<unknown, unknown> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

/** Recursively detect non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`). */
export function hasNonPlainObjectValue(val: unknown): boolean {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (isNonPlainObject(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return val.some(hasNonPlainObjectValue);
  }
  if (isSetInstance(val)) {
    return Array.from(val.values()).some(hasNonPlainObjectValue);
  }
  if (isMapInstance(val)) {
    return Array.from(val.values()).some(hasNonPlainObjectValue);
  }
  if (isRecord(val)) {
    return Object.values(val).some(hasNonPlainObjectValue);
  }
  return false;
}

const unwrapSingleScalar = (val: unknown): unknown => {
  if (isSetInstance(val)) {
    const arr = Array.from(val.values());
    return arr.length === 1 ? arr[0] : val;
  }
  if (Array.isArray(val) && val.length === 1) {
    return val[0];
  }
  return val;
};

export const regexNullToUndefined = (val: unknown): unknown =>
  val === null ? undefined : val;

export const coerceRegexNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (!Number.isFinite(val)) return String(val);
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    return val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(val)
      : val.toString();
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (!/^[+-]?\d+$/.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isSafeInteger(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

export const coerceRegexBoolean = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (
      lower === "true" ||
      lower === "1" ||
      lower === "yes" ||
      lower === "on"
    ) {
      return true;
    }
    if (
      lower === "false" ||
      lower === "0" ||
      lower === "no" ||
      lower === "off"
    ) {
      return false;
    }
    if (lower === "") return undefined;
  }
  return val;
};

export const coerceRegexFlags = (rawVal: unknown): unknown => {
  const val = unwrapSingleScalar(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const cleaned = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return cleaned === "" ? undefined : cleaned;
  }
  return val;
};

export function promoteMissingStringAlias(
  out: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void {
  if (out[canonical] !== undefined && out[canonical] !== null) return;
  for (const alias of aliases) {
    const candidate = out[alias];
    if (typeof candidate === "string") {
      out[canonical] = candidate;
      return;
    }
  }
}

/**
 * Normalize and clean raw `sqlite_regex_extract` / `sqlite_regex_match` input
 * for post-preprocess Zod validation.
 */
export function preprocessRegexToolInput(
  params: unknown,
  methodName:
    | "regexExtract"
    | "regexMatch"
    | "sqlite_regex_extract"
    | "sqlite_regex_match" = "regexMatch",
): unknown {
  const canonicalMethod: "regexExtract" | "regexMatch" =
    methodName === "regexExtract" || methodName === "sqlite_regex_extract"
      ? "regexExtract"
      : "regexMatch";

  if (hasNonPlainObjectValue(params)) {
    return INVALID_REGEX_INPUT;
  }

  const processed = preprocessRegexParams(params, canonicalMethod);
  if (!isRecord(processed)) {
    return processed;
  }

  const out: Record<string, unknown> = { ...processed };

  // Preserve empty-string aliases before deleting alias keys so invalid
  // explicit `schema: ""` or `where: "   "` still triggers validation errors.
  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  promoteMissingStringAlias(out, "pattern", [
    "regex",
    "regexp",
    "expr",
    "expression",
  ]);

  for (const key of COMMON_ALIAS_KEYS) {
    Reflect.deleteProperty(out, key);
  }
  const modeAliases =
    canonicalMethod === "regexExtract"
      ? EXTRACT_ONLY_ALIAS_KEYS
      : MATCH_ONLY_ALIAS_KEYS;
  for (const key of modeAliases) {
    Reflect.deleteProperty(out, key);
  }

  if (out["conditions"] !== undefined && out["conditions"] !== null) {
    out["conditions"] = normalizeConditions(out["conditions"]);
  }
  if (typeof out["flags"] === "string") {
    out["flags"] = coerceRegexFlags(out["flags"]);
  }

  for (const key of OPTIONAL_NULLABLE_KEYS) {
    if (out[key] === null || out[key] === undefined) {
      Reflect.deleteProperty(out, key);
    }
  }

  return out;
}
