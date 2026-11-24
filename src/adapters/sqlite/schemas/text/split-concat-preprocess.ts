/**
 * Code Mode Split & Concat Tool Input Preprocessing & Alias Normalization
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Normalizes raw Code Mode arguments, tuples, Maps, Sets, `snake_case` / camelCase
 * aliases, and dotted `table.column` shorthands into canonical `TextSplit` /
 * `TextConcat` payloads while rejecting dirty containers, Symbols, own `__proto__`,
 * and non-plain JS objects (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`).
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  hasDirtyCodeModeValue,
  isSetInstance,
} from "./regex-codemode-helpers.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import {
  extractCodeModeCandidateColRef,
  normalizeCodeModeSplitConcatWhere,
  unwrapSplitConcatContainer,
} from "./split-concat-codemode-helpers.js";
import { INVALID_SPLIT_CONCAT_INPUT } from "./split-concat-direct-preprocess.js";
import { applySplitConcatTableAndSchemaShifting } from "./split-concat-dot-helpers.js";

export { INVALID_SPLIT_CONCAT_INPUT };

const SPLIT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnName: "column",
  col: "column",
  field: "column",
  columns: "column",
  columnNames: "column",
  cols: "column",
  fields: "column",
  delim: "delimiter",
  sep: "delimiter",
  separator: "delimiter",
  splitBy: "delimiter",
  maxParts: "maxSplits",
  trimParts: "trim",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

const CONCAT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  name: "table",
  tbl: "table",
  columnNames: "columns",
  cols: "columns",
  fields: "columns",
  column: "columns",
  columnName: "columns",
  col: "columns",
  field: "columns",
  sep: "separator",
  delim: "separator",
  delimiter: "separator",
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
  "columns",
  "schema",
  "maxSplits",
  "limit",
  "offset",
]);

const COMMON_ALIAS_KEYS = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "columnName",
  "column_name",
  "col",
  "field",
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

const SPLIT_ONLY_ALIAS_KEYS = [
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "delim",
  "sep",
  "separator",
  "splitBy",
  "split_by",
  "maxParts",
  "max_parts",
  "max_splits",
  "trimParts",
  "trim_parts",
] as const;

const CONCAT_ONLY_ALIAS_KEYS = [
  "column",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "sep",
  "delim",
  "delimiter",
] as const;

const SPLIT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
  "maxSplits",
  "trim",
] as const;

const CONCAT_OPTIONAL_NULLABLE_KEYS = [
  "schema",
  "separator",
  "conditions",
  "whereClause",
  "limit",
  "offset",
] as const;

function unwrapSingleStringField(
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

function normalizeCodeModeSplitConcatCore(
  params: unknown,
  mode: "split" | "concat",
): unknown {
  if (!isRecord(params)) return params;

  const normalized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    normalized[camelKey] ??= value;
  }

  const effectiveAliases: Record<string, string> = {
    database: "schema",
    db: "schema",
    alias: "schema",
    ...(mode === "split" ? SPLIT_ALIAS_MAP : CONCAT_ALIAS_MAP),
  };

  for (const [alias, canonical] of Object.entries(effectiveAliases)) {
    const cur = normalized[canonical];
    const isCurEmpty =
      cur === undefined ||
      (cur === null && normalized[alias] !== null) ||
      (Array.isArray(cur) && cur.length === 0 && canonical === "columns") ||
      (typeof cur === "string" &&
        cur.trim() === "" &&
        EMPTY_STRING_FALLBACK_CANONICALS.has(canonical));
    const aliasVal = normalized[alias];
    const isAliasEmptyStr =
      typeof aliasVal === "string" &&
      (canonical === "separator"
        ? false
        : canonical === "delimiter"
          ? aliasVal.length === 0
          : aliasVal.trim() === "");
    if (
      isCurEmpty &&
      aliasVal !== undefined &&
      aliasVal !== null &&
      !isAliasEmptyStr
    ) {
      normalized[canonical] = aliasVal;
    }
  }

  unwrapSingleStringField(normalized, "table", "tableName");
  if (mode === "split") {
    unwrapSingleStringField(normalized, "column", "columnName");
  }
  unwrapSingleStringField(normalized, "schema");

  applySplitConcatTableAndSchemaShifting(
    normalized,
    mode,
    extractCodeModeCandidateColRef,
  );

  normalizeCodeModeSplitConcatWhere(normalized);

  return normalized;
}

function finalizeToolOutput(
  processed: unknown,
  modeAliasKeys: readonly string[],
  optionalNullableKeys: readonly string[],
  emptyStringPromotions: readonly (readonly [string, readonly string[]])[],
): unknown {
  if (!isRecord(processed)) {
    return processed;
  }

  const out: Record<string, unknown> = { ...processed };

  for (const [canonical, aliases] of emptyStringPromotions) {
    promoteMissingStringAlias(out, canonical, aliases);
  }

  for (const key of COMMON_ALIAS_KEYS) {
    Reflect.deleteProperty(out, key);
  }
  for (const key of modeAliasKeys) {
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
 * Code Mode preprocessor for `sqlite_text_split`.
 */
export function preprocessSplitToolInput(params: unknown): unknown {
  if (
    params === null ||
    params === undefined ||
    typeof params !== "object" ||
    hasDirtyCodeModeValue(
      params,
      false,
      new Set<unknown>(),
      Array.isArray(params) || isSetInstance(params),
    )
  ) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  const unwrapped = unwrapSplitConcatContainer(params, "split");
  const normalized = normalizeCodeModeSplitConcatCore(unwrapped, "split");
  return finalizeToolOutput(
    normalized,
    SPLIT_ONLY_ALIAS_KEYS,
    SPLIT_OPTIONAL_NULLABLE_KEYS,
    [
      ["schema", ["database", "db", "alias"]],
      ["whereClause", ["where", "where_clause"]],
      ["delimiter", ["delim", "sep", "separator", "splitBy", "split_by"]],
    ],
  );
}

/**
 * Code Mode preprocessor for `sqlite_text_concat`.
 */
export function preprocessConcatToolInput(params: unknown): unknown {
  if (
    params === null ||
    params === undefined ||
    typeof params !== "object" ||
    hasDirtyCodeModeValue(
      params,
      false,
      new Set<unknown>(),
      Array.isArray(params) || isSetInstance(params),
    )
  ) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  const unwrapped = unwrapSplitConcatContainer(params, "concat");
  const normalized = normalizeCodeModeSplitConcatCore(unwrapped, "concat");
  return finalizeToolOutput(
    normalized,
    CONCAT_ONLY_ALIAS_KEYS,
    CONCAT_OPTIONAL_NULLABLE_KEYS,
    [
      ["schema", ["database", "db", "alias"]],
      ["whereClause", ["where", "where_clause"]],
      ["separator", ["sep", "delim", "delimiter"]],
    ],
  );
}
