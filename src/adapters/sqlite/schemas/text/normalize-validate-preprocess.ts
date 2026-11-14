/**
 * Text Normalize & Validate Input Preprocessing & Alias Normalization
 *
 * Preprocesses raw MCP and Code Mode arguments into canonical `TextNormalize` /
 * `TextValidate` payloads while rejecting non-plain JS objects (`Date`, `RegExp`
 * outside regex slots, TypedArrays, `ArrayBuffer`), preserving strict unknown-key
 * rejection, and guaranteeing pre-parse + validation idempotency.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  preprocessNormalizeParams,
  preprocessValidateParams,
} from "../../tools/text/helpers-preprocess-search.js";
import { isNonPlainObject } from "../schema/tables-preprocess.js";
import { normalizeConditions } from "../where.js";
import {
  hasNonPlainObjectValue,
  promoteMissingStringAlias,
} from "./regex-preprocess.js";

/** [INVARIANT] Sentinel returned when disallowed non-plain JS objects appear anywhere in input */
export const INVALID_NORMALIZE_VALIDATE_INPUT = Symbol(
  "INVALID_NORMALIZE_VALIDATE_INPUT",
);

const COMMON_CONSUMED_ALIASES = [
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
] as const;

const NORMALIZE_ONLY_ALIASES = [
  "form",
  "normalization",
  "type",
  "operation",
  "action",
  "format",
] as const;

const VALIDATE_ONLY_ALIASES = [
  "type",
  "validationType",
  "validation_type",
  "format",
  "mode",
  "rule",
  "validator",
  "regex",
  "regexp",
  "customRegex",
  "custom_regex",
  "custom_pattern",
  "expr",
  "expression",
  "flags",
  "regexFlags",
  "regex_flags",
  "custom_flags",
  "maxInvalidRows",
  "max_invalid_rows",
  "maxErrors",
  "max_errors",
  "max_invalid",
] as const;

const VALIDATE_REGEX_SLOT_KEYS = new Set([
  "pattern",
  "type",
  "validationType",
  "validation_type",
  "format",
  "mode",
  "rule",
  "validator",
  "customPattern",
  "custom_pattern",
  "regex",
  "regexp",
  "customRegex",
  "custom_regex",
  "expr",
  "expression",
]);

const NORMALIZE_OPTIONAL_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

const VALIDATE_OPTIONAL_KEYS = [
  "schema",
  "customPattern",
  "customFlags",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "maxInvalid",
] as const;

const isRegExpInstance = (val: unknown): val is RegExp =>
  val instanceof RegExp ||
  Object.prototype.toString.call(val) === "[object RegExp]";

const isSetInstance = (val: unknown): val is Set<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const isMapInstance = (val: unknown): val is Map<unknown, unknown> =>
  val instanceof Map ||
  Object.prototype.toString.call(val) === "[object Map]";

function hasDisallowedObjectValue(val: unknown, allowRegExp = false): boolean {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (isNonPlainObject(val)) {
    return !(allowRegExp && isRegExpInstance(val));
  }
  if (Array.isArray(val)) {
    return val.some((item) => hasDisallowedObjectValue(item, allowRegExp));
  }
  if (isSetInstance(val)) {
    return Array.from(val.values()).some((item) =>
      hasDisallowedObjectValue(item, allowRegExp),
    );
  }
  if (isMapInstance(val)) {
    return Array.from(val.values()).some((item) =>
      hasDisallowedObjectValue(item, false),
    );
  }
  if (isRecord(val)) {
    return Object.entries(val).some(([key, entryVal]) =>
      hasDisallowedObjectValue(
        entryVal,
        allowRegExp && VALIDATE_REGEX_SLOT_KEYS.has(key),
      ),
    );
  }
  return false;
}

function finalizePreprocessedTextRecord(
  processed: Record<string, unknown>,
  consumedAliases: readonly string[],
  optionalNullableKeys: readonly string[],
  promoters: readonly [string, readonly string[]][],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...processed };

  // Preserve empty-string aliases before deleting alias keys so invalid
  // explicit `schema: ""` or `where: "   "` still triggers validation errors.
  for (const [canonical, aliases] of promoters) {
    promoteMissingStringAlias(out, canonical, aliases);
  }

  for (const key of COMMON_CONSUMED_ALIASES) {
    Reflect.deleteProperty(out, key);
  }
  for (const key of consumedAliases) {
    Reflect.deleteProperty(out, key);
  }

  if (out["conditions"] !== undefined && out["conditions"] !== null) {
    out["conditions"] = normalizeConditions(out["conditions"]);
  }

  for (const key of optionalNullableKeys) {
    if (out[key] === null || out[key] === undefined) {
      Reflect.deleteProperty(out, key);
    }
  }

  return out;
}

/**
 * Normalize and clean raw `sqlite_text_normalize` input for strict
 * post-preprocess Zod validation.
 */
export function preprocessNormalizeToolInput(params: unknown): unknown {
  if (hasNonPlainObjectValue(params)) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  const processed = preprocessNormalizeParams(params);
  if (!isRecord(processed)) {
    return processed;
  }

  return finalizePreprocessedTextRecord(
    processed,
    NORMALIZE_ONLY_ALIASES,
    NORMALIZE_OPTIONAL_KEYS,
    [
      ["schema", ["database", "db", "alias"]],
      ["whereClause", ["where", "where_clause", "condition", "filter"]],
    ],
  );
}

/**
 * Normalize and clean raw `sqlite_text_validate` input for strict
 * post-preprocess Zod validation, allowing JS `RegExp` values only in regex slots.
 */
export function preprocessValidateToolInput(params: unknown): unknown {
  if (hasDisallowedObjectValue(params, true)) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  const processed = preprocessValidateParams(params);
  if (!isRecord(processed)) {
    return processed;
  }

  const out = finalizePreprocessedTextRecord(
    processed,
    VALIDATE_ONLY_ALIASES,
    VALIDATE_OPTIONAL_KEYS,
    [
      ["schema", ["database", "db", "alias"]],
      ["whereClause", ["where", "where_clause", "condition", "filter"]],
    ],
  );

  // Any RegExp that was not cleanly extracted from a valid regex slot must fail validation.
  if (hasNonPlainObjectValue(out)) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  return out;
}
