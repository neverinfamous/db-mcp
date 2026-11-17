/**
 * Code Mode Preprocessing & Alias Normalization for `sqlite_text_replace` and `sqlite_text_trim`.
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Bridges raw Code Mode arguments, positional tuples, `Set`/`Map` containers,
 * `snake_case` / camelCase aliases, and dotted `table.column` shorthands into
 * canonical `TextReplace` / `TextTrim` payloads while preserving empty-string
 * `replacement`/`characters` values and rejecting dirty containers and non-plain JS objects.
 */

import {
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  applyCodeModeDottedShorthands,
  hasDirtyCodeModeValue,
  isSetInstance,
} from "./regex-codemode-helpers.js";
import { foldNonBlankSchemaIntoTable } from "./regex-direct-preprocess.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import {
  applyCodeModeReplaceDottedShorthands,
  applyCodeModeTrimDottedShorthands,
  unwrapReplaceTrimContainer,
} from "./replace-trim-codemode-helpers.js";
import { INVALID_REPLACE_TRIM_INPUT } from "./replace-trim-direct-preprocess.js";
import { normalizeCodeModeSplitConcatWhere } from "./split-concat-codemode-helpers.js";

export { INVALID_REPLACE_TRIM_INPUT };

const isSetLike = (val: unknown): val is Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const isMapLike = (val: unknown): val is Iterable<[unknown, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

/**
 * Legacy helper retained for backward compatibility with schema imports.
 */
export function coerceReplaceTrimRegNumber(rawVal: unknown): unknown {
  let val = rawVal;
  if (isSetLike(val)) {
    const arr = Array.from(val);
    val = arr.length === 1 ? arr[0] : val;
  } else if (Array.isArray(val) && val.length === 1) {
    val = (val as unknown[])[0];
  }
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    if (!Number.isFinite(val)) {
      return String(val);
    }
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : String(val);
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") {
      return undefined;
    }
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
}

/**
 * Legacy helper retained for backward compatibility with schema imports.
 */
export function coerceReplaceTrimConditionsReg(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (
    hasDirtyCodeModeValue(
      val,
      false,
      new Set<unknown>(),
      false,
    )
  ) {
    return INVALID_REPLACE_TRIM_INPUT;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (isMapLike(val)) {
    return Object.fromEntries(val);
  }
  return val;
}

const REPLACE_ALIAS_MAP: Readonly<Record<string, string>> = {
  database: "schema",
  db: "schema",
  alias: "schema",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  searchPattern: "search",
  find: "search",
  from: "search",
  oldText: "search",
  replaceWith: "replacement",
  replace: "replacement",
  with: "replacement",
  newText: "replacement",
  to: "replacement",
  value: "replacement",
  version: "expectedVersion",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

const TRIM_ALIAS_MAP: Readonly<Record<string, string>> = {
  database: "schema",
  db: "schema",
  alias: "schema",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  side: "mode",
  direction: "mode",
  trimMode: "mode",
  type: "mode",
  chars: "characters",
  char: "characters",
  trimChars: "characters",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

const EMPTY_STRING_FALLBACK_CANONICALS = new Set([
  "table",
  "column",
  "search",
  "mode",
  "schema",
  "limit",
  "offset",
]);

const BASE_ALIAS_KEYS: readonly string[] = [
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
];

const REPLACE_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...BASE_ALIAS_KEYS,
  "searchPattern",
  "search_pattern",
  "find",
  "from",
  "oldText",
  "old_text",
  "replaceWith",
  "replace_with",
  "replace",
  "with",
  "newText",
  "new_text",
  "to",
  "value",
  "expected_version",
  "version",
];

const TRIM_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...BASE_ALIAS_KEYS,
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "skip",
  "trimMode",
  "trim_mode",
  "side",
  "direction",
  "type",
  "chars",
  "char",
  "trimChars",
  "trim_chars",
];

function unwrapSingleScalarString(
  normalized: Record<string, unknown>,
  key: string,
  aliasKeyToDelete?: string,
): void {
  const raw = normalized[key];
  if (raw === undefined) return;
  const arr = isSetInstance(raw)
    ? Array.from(raw)
    : Array.isArray(raw)
      ? raw
      : undefined;
  if (arr?.length === 1 && typeof arr[0] === "string") {
    normalized[key] = arr[0];
  }
  if (
    aliasKeyToDelete !== undefined &&
    typeof normalized[key] === "string" &&
    normalized[aliasKeyToDelete] !== undefined &&
    typeof normalized[aliasKeyToDelete] !== "string"
  ) {
    Reflect.deleteProperty(normalized, aliasKeyToDelete);
  }
}

export interface CodeModeTransformCoreConfig {
  aliasMap: Readonly<Record<string, string>>;
  emptyStringFallbackCanonicals: ReadonlySet<string>;
  isReplaceSearch?: boolean;
  preserveEmptyStringCanonical?: (canonical: string) => boolean;
  unwrapScalarKeys: readonly string[];
  applySpecificDottedShorthands: (out: Record<string, unknown>) => void;
}

/**
 * Shared Code Mode normalization core for single-column transform tools
 * (`replace`, `trim`, `case`, `substring`).
 */
export function normalizeCodeModeTransformCore(
  unwrapped: unknown,
  config: CodeModeTransformCoreConfig,
): Record<string, unknown> | undefined {
  if (!isRecord(unwrapped)) return undefined;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(unwrapped)) {
    out[k] = v;
  }
  for (const [k, v] of Object.entries(unwrapped)) {
    const camelKey = k.replace(/_([a-z])/g, (_, l: string) => l.toUpperCase());
    out[camelKey] ??= v;
  }

  for (const [alias, canonical] of Object.entries(config.aliasMap)) {
    const cur = out[canonical];
    const isReplaceSearch =
      config.isReplaceSearch === true && canonical === "search";
    const isCurEmpty =
      cur === undefined ||
      (cur === null && out[alias] !== null) ||
      (typeof cur === "string" &&
        (isReplaceSearch ? cur.length === 0 : cur.trim() === "") &&
        config.emptyStringFallbackCanonicals.has(canonical));
    const aliasVal = out[alias];
    const isAliasEmptyStr =
      typeof aliasVal === "string" &&
      (config.preserveEmptyStringCanonical?.(canonical) === true
        ? false
        : isReplaceSearch
          ? aliasVal.length === 0
          : aliasVal.trim() === "");
    if (
      isCurEmpty &&
      aliasVal !== undefined &&
      aliasVal !== null &&
      !isAliasEmptyStr
    ) {
      out[canonical] = aliasVal;
    }
  }

  unwrapSingleScalarString(out, "table", "tableName");
  unwrapSingleScalarString(out, "column", "columnName");
  for (const k of config.unwrapScalarKeys) {
    unwrapSingleScalarString(out, k);
  }

  applyCodeModeDottedShorthands(out, false);

  if (
    typeof out["schema"] === "string" &&
    typeof out["table"] === "string" &&
    out["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = out["schema"].trim();
    if (
      (rawSchemaTrimmed === "" ||
        unquoteIdentifier(rawSchemaTrimmed).trim() === "") &&
      !/^""\s*\./.test(out["table"].trim())
    ) {
      out["table"] = `"".${out["table"].trim()}`;
    } else {
      foldNonBlankSchemaIntoTable(out);
    }
  }

  config.applySpecificDottedShorthands(out);

  normalizeCodeModeSplitConcatWhere(out);

  return out;
}

function normalizeCodeModeReplaceTrimCore(
  unwrapped: unknown,
  mode: "replace" | "trim",
): Record<string, unknown> | undefined {
  return normalizeCodeModeTransformCore(unwrapped, {
    aliasMap: mode === "replace" ? REPLACE_ALIAS_MAP : TRIM_ALIAS_MAP,
    emptyStringFallbackCanonicals: EMPTY_STRING_FALLBACK_CANONICALS,
    isReplaceSearch: mode === "replace",
    preserveEmptyStringCanonical: (c) =>
      c === "replacement" || c === "characters",
    unwrapScalarKeys: ["schema", "mode", "search"],
    applySpecificDottedShorthands:
      mode === "replace"
        ? applyCodeModeReplaceDottedShorthands
        : applyCodeModeTrimDottedShorthands,
  });
}

/**
 * Code Mode preprocessor for `sqlite_text_replace`.
 */
export function preprocessReplaceToolInput(raw: unknown): unknown {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw !== "object" ||
    hasDirtyCodeModeValue(
      raw,
      false,
      new Set<unknown>(),
      Array.isArray(raw) || isSetInstance(raw),
    )
  ) {
    return INVALID_REPLACE_TRIM_INPUT;
  }

  const unwrapped = unwrapReplaceTrimContainer(raw, "replace");
  const out = normalizeCodeModeReplaceTrimCore(unwrapped, "replace");
  if (!out) return INVALID_REPLACE_TRIM_INPUT;

  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  promoteMissingStringAlias(out, "replacement", [
    "replaceWith",
    "replace_with",
    "replace",
    "with",
    "newText",
    "new_text",
    "to",
    "value",
  ]);

  for (const key of REPLACE_ALIAS_KEYS_TO_DELETE) {
    Reflect.deleteProperty(out, key);
  }
  for (const optKey of [
    "schema",
    "conditions",
    "whereClause",
    "expectedVersion",
  ] as const) {
    if (out[optKey] === null || out[optKey] === undefined) {
      Reflect.deleteProperty(out, optKey);
    }
  }
  for (const reqKey of ["table", "column", "search", "replacement"] as const) {
    if (out[reqKey] === null) {
      Reflect.deleteProperty(out, reqKey);
    }
  }
  return out;
}

/**
 * Code Mode preprocessor for `sqlite_text_trim`.
 */
export function preprocessTrimToolInput(raw: unknown): unknown {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw !== "object" ||
    hasDirtyCodeModeValue(
      raw,
      false,
      new Set<unknown>(),
      Array.isArray(raw) || isSetInstance(raw),
    )
  ) {
    return INVALID_REPLACE_TRIM_INPUT;
  }

  const unwrapped = unwrapReplaceTrimContainer(raw, "trim");
  const out = normalizeCodeModeReplaceTrimCore(unwrapped, "trim");
  if (!out) return INVALID_REPLACE_TRIM_INPUT;

  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  promoteMissingStringAlias(out, "characters", [
    "chars",
    "char",
    "trimChars",
    "trim_chars",
  ]);

  for (const key of TRIM_ALIAS_KEYS_TO_DELETE) {
    Reflect.deleteProperty(out, key);
  }
  for (const optKey of [
    "schema",
    "mode",
    "characters",
    "conditions",
    "whereClause",
    "limit",
    "offset",
  ] as const) {
    if (out[optKey] === null || out[optKey] === undefined) {
      Reflect.deleteProperty(out, optKey);
    }
  }
  for (const reqKey of ["table", "column"] as const) {
    if (out[reqKey] === null) {
      Reflect.deleteProperty(out, reqKey);
    }
  }
  return out;
}

export {
  preprocessReplaceToolInput as preprocessReplaceCodeModeInput,
  preprocessTrimToolInput as preprocessTrimCodeModeInput,
};
