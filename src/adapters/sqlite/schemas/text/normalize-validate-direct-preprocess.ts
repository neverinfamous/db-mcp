/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for Normalize & Validate Tools
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, containers (`Set`/`Map`/unexpected arrays), Symbols,
 * own `__proto__`, and Code Mode positional/swapped-schema heuristics, while
 * resolving documented registration aliases (including documented snake_case keys)
 * literally with canonical-over-alias precedence.
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  copySafeOwnRegexProps,
  foldNonBlankSchemaIntoTable,
  hasDeepDirtyRegexValue,
  normalizeDirectWherePolymorphism,
  splitRegexDottedRef,
} from "./regex-direct-preprocess.js";
import { extractDirectReplaceTrimDottedContext } from "./replace-trim-direct-preprocess.js";

/** [INVARIANT] Sentinel returned when disallowed non-plain JS objects or dirty containers appear. */
export const INVALID_NORMALIZE_VALIDATE_INPUT = Symbol(
  "INVALID_NORMALIZE_VALIDATE_INPUT",
);

/** Re-export shared omitted-table dotted column context extractor. */
export const extractDirectNormalizeValidateDottedContext =
  extractDirectReplaceTrimDottedContext;

const DIRECT_COL_ARRAY_KEYS = new Set([
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
]);

const COMMON_NORMALIZE_VALIDATE_DIRECT_ALIAS_MAP: Readonly<
  Record<string, string>
> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  column_names: "column",
  cols: "column",
  fields: "column",
  database: "schema",
  db: "schema",
  alias: "schema",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  topK: "limit",
  top_k: "limit",
  skip: "offset",
  where_clause: "whereClause",
};

const NORMALIZE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_NORMALIZE_VALIDATE_DIRECT_ALIAS_MAP,
  form: "mode",
  normalization: "mode",
  type: "mode",
  operation: "mode",
  action: "mode",
  format: "mode",
};

const VALIDATE_DIRECT_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...COMMON_NORMALIZE_VALIDATE_DIRECT_ALIAS_MAP,
  type: "pattern",
  validationType: "pattern",
  validation_type: "pattern",
  format: "pattern",
  mode: "pattern",
  rule: "pattern",
  validator: "pattern",
  regex: "customPattern",
  regexp: "customPattern",
  customRegex: "customPattern",
  custom_regex: "customPattern",
  custom_pattern: "customPattern",
  expr: "customPattern",
  expression: "customPattern",
  flags: "customFlags",
  regexFlags: "customFlags",
  regex_flags: "customFlags",
  custom_flags: "customFlags",
  maxInvalidRows: "maxInvalid",
  max_invalid_rows: "maxInvalid",
  maxErrors: "maxInvalid",
  max_errors: "maxInvalid",
  max_invalid: "maxInvalid",
};

const NORMALIZE_EMPTY_STRING_FALLBACK_KEYS = new Set([
  "table",
  "column",
  "schema",
  "mode",
]);

const VALIDATE_EMPTY_STRING_FALLBACK_KEYS = new Set([
  "table",
  "column",
  "schema",
  "pattern",
  "customPattern",
  "customFlags",
]);

const NORMALIZE_DIRECT_OPTIONAL_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

const VALIDATE_DIRECT_OPTIONAL_KEYS = [
  "schema",
  "customPattern",
  "customFlags",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "maxInvalid",
] as const;

function resolveNormalizeValidateDirectAliases(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
  emptyStringFallbackKeys: ReadonlySet<string>,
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
    const canonVal = obj[canonicalKey];
    const isCanonMissing =
      canonVal === undefined ||
      canonVal === null ||
      (emptyStringFallbackKeys.has(canonicalKey) &&
        typeof canonVal === "string" &&
        canonVal.trim() === "" &&
        typeof aliasVal === "string" &&
        aliasVal.trim() !== "");
    if (isCanonMissing && aliasVal !== undefined && aliasVal !== null) {
      obj[canonicalKey] = aliasVal;
    }
    Reflect.deleteProperty(obj, aliasKey);
  }
}

function finalizeDirectNormalizeValidateRecord(
  raw: unknown,
  aliasMap: Readonly<Record<string, string>>,
  emptyStringFallbackKeys: ReadonlySet<string>,
  optionalNullableKeys: readonly string[],
  requiredKeys: readonly string[],
  numericNegZeroKeys: readonly string[],
): Record<string, unknown> | symbol {
  if (
    !isPlainZeroArgObject(raw) ||
    !isRecord(raw) ||
    hasDeepDirtyRegexValue(raw, false)
  ) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }

  const obj = copySafeOwnRegexProps(raw);
  resolveNormalizeValidateDirectAliases(obj, aliasMap, emptyStringFallbackKeys);
  normalizeDirectWherePolymorphism(obj);

  if (obj["table"] === undefined && typeof obj["column"] === "string") {
    const split =
      splitRegexDottedRef(obj["column"]) ??
      splitRegexDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  foldNonBlankSchemaIntoTable(obj);

  for (const key of optionalNullableKeys) {
    if (obj[key] === null || obj[key] === undefined) {
      Reflect.deleteProperty(obj, key);
    }
  }
  for (const reqKey of requiredKeys) {
    if (obj[reqKey] === null) {
      Reflect.deleteProperty(obj, reqKey);
    }
  }
  for (const numKey of numericNegZeroKeys) {
    const val = obj[numKey];
    if (typeof val === "number" && Object.is(val, -0)) {
      obj[numKey] = 0;
    }
  }

  return obj;
}

/**
 * Direct MCP registration guard for `conditions` on `sqlite_text_normalize`
 * and `sqlite_text_validate`. Converts `null` to `undefined` and rejects dirty
 * objects/containers (`Date`, `RegExp`, `Set`, `Map`, TypedArrays, Symbols).
 */
export function coerceDirectNormalizeValidateConditionsGuard(
  val: unknown,
): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyRegexValue(val, false)) {
    return INVALID_NORMALIZE_VALIDATE_INPUT;
  }
  return val;
}

/**
 * Direct MCP preprocessor for `sqlite_text_normalize`.
 */
export function preprocessNormalizeDirectParams(raw: unknown): unknown {
  return finalizeDirectNormalizeValidateRecord(
    raw,
    NORMALIZE_DIRECT_ALIAS_MAP,
    NORMALIZE_EMPTY_STRING_FALLBACK_KEYS,
    NORMALIZE_DIRECT_OPTIONAL_KEYS,
    ["table", "column", "mode"],
    ["limit", "offset"],
  );
}

/**
 * Direct MCP preprocessor for `sqlite_text_validate`.
 */
export function preprocessValidateDirectParams(raw: unknown): unknown {
  const out = finalizeDirectNormalizeValidateRecord(
    raw,
    VALIDATE_DIRECT_ALIAS_MAP,
    VALIDATE_EMPTY_STRING_FALLBACK_KEYS,
    VALIDATE_DIRECT_OPTIONAL_KEYS,
    ["table", "column", "pattern"],
    ["limit", "offset", "maxInvalid"],
  );
  if (!isRecord(out)) {
    return out;
  }

  if (
    (out["pattern"] === undefined ||
      (typeof out["pattern"] === "string" && out["pattern"].trim() === "")) &&
    typeof out["customPattern"] === "string" &&
    out["customPattern"] !== ""
  ) {
    out["pattern"] = "custom";
  }

  return out;
}
