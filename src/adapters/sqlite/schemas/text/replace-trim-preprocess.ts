/**
 * Preprocessing & Alias Normalization for `sqlite_text_replace` and `sqlite_text_trim`.
 *
 * Bridges raw MCP / Code Mode / legacy / snake_case inputs into canonical
 * plain objects suitable for strict post-preprocess Zod validation while
 * preserving empty-string `replacement` values and rejecting non-plain JS objects.
 */

import {
  preprocessReplaceParams,
  preprocessTrimParams,
} from "../../tools/text/helpers-preprocess-formatting.js";
import { preprocessTransformToolInput } from "./case-substring-preprocess.js";

/** Sentinel emitted when input contains non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`). */
export const INVALID_REPLACE_TRIM_INPUT = Symbol("INVALID_REPLACE_TRIM_INPUT");

const BASE_REPLACE_TRIM_ALIASES_TO_DELETE: readonly string[] = [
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

const REPLACE_SNAKE_TO_CAMEL: readonly (readonly [string, string])[] = [
  ["table_name", "tableName"],
  ["column_name", "columnName"],
  ["column_names", "columnNames"],
  ["where_clause", "whereClause"],
  ["search_pattern", "searchPattern"],
  ["old_text", "oldText"],
  ["replace_with", "replaceWith"],
  ["new_text", "newText"],
  ["expected_version", "expectedVersion"],
];

const REPLACE_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...BASE_REPLACE_TRIM_ALIASES_TO_DELETE,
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

const TRIM_SNAKE_TO_CAMEL: readonly (readonly [string, string])[] = [
  ["table_name", "tableName"],
  ["column_name", "columnName"],
  ["column_names", "columnNames"],
  ["where_clause", "whereClause"],
  ["max_results", "maxResults"],
  ["max_rows", "maxRows"],
  ["top_k", "topK"],
  ["trim_mode", "trimMode"],
  ["trim_chars", "trimChars"],
];

const TRIM_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...BASE_REPLACE_TRIM_ALIASES_TO_DELETE,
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

/**
 * Normalize and clean raw `sqlite_text_replace` input for post-preprocess Zod validation.
 */
export function preprocessReplaceToolInput(raw: unknown): unknown {
  return preprocessTransformToolInput(raw, {
    invalidSentinel: INVALID_REPLACE_TRIM_INPUT,
    includeCommonSnakePairs: false,
    preprocessFn: preprocessReplaceParams,
    snakePairs: REPLACE_SNAKE_TO_CAMEL,
    stringAliases: [
      ["table", ["tableName", "table_name", "name", "tbl"]],
      ["column", ["columnName", "column_name", "col", "field"]],
      ["schema", ["database", "db", "alias"]],
      [
        "search",
        ["searchPattern", "search_pattern", "find", "from", "oldText", "old_text"],
      ],
    ],
    valueAliases: [
      [
        "replacement",
        [
          "replaceWith",
          "replace_with",
          "replace",
          "with",
          "newText",
          "new_text",
          "to",
          "value",
        ],
      ],
      ["conditions", ["condition", "filter"]],
      ["expectedVersion", ["expected_version", "version"]],
    ],
    aliasKeysToDelete: REPLACE_ALIAS_KEYS_TO_DELETE,
    optionalKeys: ["schema", "conditions", "whereClause", "expectedVersion"],
  });
}

/**
 * Normalize and clean raw `sqlite_text_trim` input for post-preprocess Zod validation.
 */
export function preprocessTrimToolInput(raw: unknown): unknown {
  return preprocessTransformToolInput(raw, {
    invalidSentinel: INVALID_REPLACE_TRIM_INPUT,
    includeCommonSnakePairs: false,
    preprocessFn: preprocessTrimParams,
    snakePairs: TRIM_SNAKE_TO_CAMEL,
    stringAliases: [
      ["table", ["tableName", "table_name", "name", "tbl"]],
      ["column", ["columnName", "column_name", "col", "field"]],
      ["schema", ["database", "db", "alias"]],
      ["mode", ["trimMode", "trim_mode", "side", "direction", "type"]],
    ],
    valueAliases: [
      ["characters", ["chars", "char", "trimChars", "trim_chars"]],
      ["conditions", ["condition", "filter"]],
      [
        "limit",
        ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k"],
      ],
      ["offset", ["skip"]],
    ],
    aliasKeysToDelete: TRIM_ALIAS_KEYS_TO_DELETE,
    optionalKeys: [
      "schema",
      "mode",
      "characters",
      "conditions",
      "whereClause",
      "limit",
      "offset",
    ],
  });
}
