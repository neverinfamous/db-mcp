/**
 * Code Mode Split & Concat Tool Input Preprocessing & Alias Normalization
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Normalizes raw Code Mode arguments, tuples, Maps, Sets, `snake_case` / camelCase
 * aliases, and dotted `table.column` shorthands into canonical `TextSplit` /
 * `TextConcat` payloads while rejecting dirty containers, Symbols, own `__proto__`,
 * and non-plain JS objects (`Date`, `RegExp`, TypedArrays, `ArrayBuffer`).
 */

import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { normalizeConditions } from "../where.js";
import {
  hasDirtyCodeModeValue,
  isSetInstance,
  splitUnquotedBySep,
} from "./regex-codemode-helpers.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import {
  extractCodeModeCandidateColRef,
  normalizeCodeModeSplitConcatWhere,
  unwrapSplitConcatContainer,
} from "./split-concat-codemode-helpers.js";
import { INVALID_SPLIT_CONCAT_INPUT } from "./split-concat-direct-preprocess.js";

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

  if (normalized["table"] === undefined || normalized["table"] === null) {
    const candidateColRef = extractCodeModeCandidateColRef(normalized);
    if (candidateColRef?.includes(".")) {
      let dotParts = splitUnquotedBySep(candidateColRef, ".");
      const wasOuterQuotedCol =
        dotParts.length === 1 &&
        unquoteIdentifier(candidateColRef) !== candidateColRef;
      if (wasOuterQuotedCol) {
        dotParts = splitUnquotedBySep(unquoteIdentifier(candidateColRef), ".");
      }
      if (dotParts.length === 2 && dotParts[0] && dotParts[1]) {
        normalized["table"] = dotParts[0];
        if (wasOuterQuotedCol && typeof normalized["column"] === "string") {
          normalized["column"] = dotParts[1];
        }
      } else if (dotParts.length >= 3 && dotParts.every((p) => p !== "")) {
        normalized["table"] = dotParts.slice(0, -1).join(".");
        if (
          (wasOuterQuotedCol || dotParts.length >= 4) &&
          typeof normalized["column"] === "string"
        ) {
          normalized["column"] = dotParts[dotParts.length - 1];
        }
      }
    }
  }

  if (
    mode === "split" &&
    typeof normalized["table"] === "string" &&
    normalized["table"].includes(".")
  ) {
    const rawTblTrimmed = normalized["table"].trim();
    let dotParts = splitUnquotedBySep(rawTblTrimmed, ".").filter(
      (p) => p !== "",
    );
    if (
      dotParts.length === 1 &&
      unquoteIdentifier(rawTblTrimmed) !== rawTblTrimmed
    ) {
      dotParts = splitUnquotedBySep(
        unquoteIdentifier(rawTblTrimmed),
        ".",
      ).filter((p) => p !== "");
    }
    const isQualifiedTableCol =
      (dotParts.length === 2 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        !["main", "temp"].includes(
          unquoteIdentifier(dotParts[0]).toLowerCase(),
        )) ||
      (dotParts.length === 3 &&
        dotParts[0] !== undefined &&
        dotParts[1] !== undefined &&
        dotParts[2] !== undefined);
    if (isQualifiedTableCol && dotParts[0] && dotParts[1]) {
      const resolvedTable =
        dotParts.length === 2 ? dotParts[0] : `${dotParts[0]}.${dotParts[1]}`;
      const resolvedCol =
        dotParts.length === 2 ? dotParts[1] : (dotParts[2] ?? "");
      if (normalized["column"] === undefined || normalized["column"] === null) {
        normalized["table"] = resolvedTable;
        normalized["column"] = resolvedCol;
      } else if (
        typeof normalized["column"] === "string" &&
        (normalized["delimiter"] === undefined ||
          normalized["delimiter"] === null)
      ) {
        normalized["delimiter"] = normalized["column"];
        normalized["table"] = resolvedTable;
        normalized["column"] = resolvedCol;
      }
    }
  }

  if (
    typeof normalized["schema"] === "string" &&
    typeof normalized["table"] === "string" &&
    normalized["table"].trim() !== ""
  ) {
    const rawSchemaTrimmed = normalized["schema"].trim();
    const rawTableTrimmed = normalized["table"].trim();
    const rawSchema = unquoteIdentifier(rawSchemaTrimmed);
    const rawTable = unquoteIdentifier(rawTableTrimmed);
    if (rawSchemaTrimmed === "" || rawSchema.trim() === "") {
      if (!/^""\s*\./.test(rawTableTrimmed)) {
        normalized["table"] = `"".${rawTableTrimmed}`;
      }
    } else {
      const parsed = parseTableReference(rawTableTrimmed);
      if (parsed.schema === undefined) {
        const isSimple =
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTable);
        normalized["table"] = isSimple
          ? `${rawSchema}.${rawTable}`
          : `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
      } else if (
        parsed.schema === "" ||
        parsed.schema.toLowerCase() !== rawSchema.toLowerCase()
      ) {
        normalized["table"] =
          `"${rawSchema.replace(/"/g, '""')}"."${rawTable.replace(/"/g, '""')}"`;
      }
    }
  }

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
