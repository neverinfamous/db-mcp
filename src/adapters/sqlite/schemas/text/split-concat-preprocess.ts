/**
 * Split & Concat Tool Input Preprocessing & Alias Normalization
 *
 * Preprocesses raw MCP and Code Mode arguments into canonical `TextSplit` /
 * `TextConcat` payloads while rejecting non-plain JS objects (`Date`, `RegExp`,
 * TypedArrays, `ArrayBuffer`), preserving strict unknown-key rejection, and
 * guaranteeing pre-parse + validation idempotency.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  preprocessConcatParams,
  preprocessSplitParams,
} from "../../tools/text/helpers-preprocess-formatting.js";
import {
  hasNonPlainObjectValue,
  promoteMissingStringAlias,
} from "./regex-preprocess.js";
import { normalizeConditions } from "../where.js";

/** [INVARIANT] Sentinel returned when non-plain JS objects appear anywhere in input */
export const INVALID_SPLIT_CONCAT_INPUT = Symbol("INVALID_SPLIT_CONCAT_INPUT");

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
 * Normalize and clean raw `sqlite_text_split` input for post-preprocess Zod validation.
 */
export function preprocessSplitToolInput(params: unknown): unknown {
  if (hasNonPlainObjectValue(params)) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  return finalizeToolOutput(
    preprocessSplitParams(params),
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
 * Normalize and clean raw `sqlite_text_concat` input for post-preprocess Zod validation.
 */
export function preprocessConcatToolInput(params: unknown): unknown {
  if (hasNonPlainObjectValue(params)) {
    return INVALID_SPLIT_CONCAT_INPUT;
  }

  return finalizeToolOutput(
    preprocessConcatParams(params),
    CONCAT_ONLY_ALIAS_KEYS,
    CONCAT_OPTIONAL_NULLABLE_KEYS,
    [
      ["schema", ["database", "db", "alias"]],
      ["whereClause", ["where", "where_clause"]],
      ["separator", ["sep", "delim", "delimiter"]],
    ],
  );
}
