/**
 * Preprocessing & Alias Normalization for `sqlite_text_case` and `sqlite_text_substring`
 *
 * Bridges raw MCP / Code Mode / legacy / snake_case inputs into canonical
 * plain objects suitable for strict post-preprocess Zod validation.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  preprocessCaseParams,
  preprocessSubstringParams,
} from "../../tools/text/helpers-preprocess-formatting.js";
import {
  hasNonPlainObjectValue,
  promoteMissingStringAlias,
} from "./regex-preprocess.js";

/** Sentinel value emitted when input contains non-plain JS objects (`Date`, `RegExp`, TypedArray, `ArrayBuffer`). */
export const INVALID_CASE_SUBSTRING_INPUT = Symbol(
  "INVALID_CASE_SUBSTRING_INPUT",
);

const COMMON_SNAKE_TO_CAMEL: readonly (readonly [string, string])[] = [
  ["table_name", "tableName"],
  ["column_name", "columnName"],
  ["column_names", "columnNames"],
  ["where_clause", "whereClause"],
  ["max_results", "maxResults"],
  ["max_rows", "maxRows"],
  ["top_k", "topK"],
];

const COMMON_ALIAS_KEYS_TO_DELETE: readonly string[] = [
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
];

const CASE_SNAKE_TO_CAMEL: readonly (readonly [string, string])[] = [
  ["case_mode", "caseMode"],
];

const CASE_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...COMMON_ALIAS_KEYS_TO_DELETE,
  "caseMode",
  "case_mode",
  "case",
  "type",
  "operation",
  "action",
  "format",
  "to",
  "direction",
];

const SUBSTRING_SNAKE_TO_CAMEL: readonly (readonly [string, string])[] = [
  ["start_index", "startIndex"],
  ["start_pos", "startPos"],
  ["num_chars", "numChars"],
];

const SUBSTRING_ALIAS_KEYS_TO_DELETE: readonly string[] = [
  ...COMMON_ALIAS_KEYS_TO_DELETE,
  "startIndex",
  "start_index",
  "startPos",
  "start_pos",
  "position",
  "pos",
  "from",
  "index",
  "len",
  "count",
  "size",
  "numChars",
  "num_chars",
];

const COMMON_OPTIONAL_KEYS: readonly string[] = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
];

export function promoteMissingValueAlias(
  out: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void {
  if (out[canonical] !== undefined && out[canonical] !== null) return;
  for (const alias of aliases) {
    const candidate = out[alias];
    if (candidate !== undefined && candidate !== null) {
      out[canonical] = candidate;
      return;
    }
  }
}

export function normalizeSnakeAliasesBeforePreprocess(
  raw: unknown,
  snakePairs: readonly (readonly [string, string])[],
): unknown {
  if (!isRecord(raw)) return raw;
  let clone: Record<string, unknown> | undefined;
  for (const [snakeKey, camelKey] of snakePairs) {
    const snakeVal = raw[snakeKey];
    if (
      snakeVal !== undefined &&
      snakeVal !== null &&
      (raw[camelKey] === undefined || raw[camelKey] === null)
    ) {
      clone ??= { ...raw };
      clone[camelKey] = snakeVal;
    }
  }
  return clone ?? raw;
}

export interface TransformPreprocessConfig {
  invalidSentinel?: symbol;
  includeCommonSnakePairs?: boolean;
  preprocessFn: (raw: unknown) => unknown;
  snakePairs: readonly (readonly [string, string])[];
  stringAliases: readonly (readonly [string, readonly string[]])[];
  valueAliases: readonly (readonly [string, readonly string[]])[];
  aliasKeysToDelete: readonly string[];
  optionalKeys: readonly string[];
}

export function preprocessTransformToolInput(
  raw: unknown,
  config: TransformPreprocessConfig,
): unknown {
  const sentinel = config.invalidSentinel ?? INVALID_CASE_SUBSTRING_INPUT;
  if (hasNonPlainObjectValue(raw)) {
    return sentinel;
  }

  const allSnakePairs =
    config.includeCommonSnakePairs === false
      ? config.snakePairs
      : [...COMMON_SNAKE_TO_CAMEL, ...config.snakePairs];
  const normalizedRaw = normalizeSnakeAliasesBeforePreprocess(
    raw,
    allSnakePairs,
  );
  const preprocessed = config.preprocessFn(normalizedRaw);
  if (!isRecord(preprocessed)) {
    return preprocessed;
  }
  if (hasNonPlainObjectValue(preprocessed)) {
    return sentinel;
  }

  const out: Record<string, unknown> = { ...preprocessed };
  for (const [canonical, aliases] of config.stringAliases) {
    promoteMissingStringAlias(out, canonical, aliases);
  }
  if (out["conditions"] === undefined || out["conditions"] === null) {
    promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  }
  for (const [canonical, aliases] of config.valueAliases) {
    promoteMissingValueAlias(out, canonical, aliases);
  }
  for (const aliasKey of config.aliasKeysToDelete) {
    Reflect.deleteProperty(out, aliasKey);
  }
  for (const optKey of config.optionalKeys) {
    if (out[optKey] === null) {
      Reflect.deleteProperty(out, optKey);
    }
  }
  return out;
}

/**
 * Normalize and clean raw `sqlite_text_case` input for post-preprocess Zod validation.
 */
export function preprocessCaseToolInput(raw: unknown): unknown {
  return preprocessTransformToolInput(raw, {
    preprocessFn: preprocessCaseParams,
    snakePairs: CASE_SNAKE_TO_CAMEL,
    stringAliases: [
      ["table", ["tableName", "table_name", "name", "tbl"]],
      ["column", ["columnName", "column_name", "col", "field"]],
      ["schema", ["database", "db", "alias"]],
      [
        "mode",
        [
          "caseMode",
          "case_mode",
          "case",
          "type",
          "operation",
          "action",
          "format",
          "to",
          "direction",
        ],
      ],
    ],
    valueAliases: [
      [
        "limit",
        ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k"],
      ],
      ["offset", ["skip"]],
    ],
    aliasKeysToDelete: CASE_ALIAS_KEYS_TO_DELETE,
    optionalKeys: COMMON_OPTIONAL_KEYS,
  });
}

/**
 * Normalize and clean raw `sqlite_text_substring` input for post-preprocess Zod validation.
 */
export function preprocessSubstringToolInput(raw: unknown): unknown {
  return preprocessTransformToolInput(raw, {
    preprocessFn: preprocessSubstringParams,
    snakePairs: SUBSTRING_SNAKE_TO_CAMEL,
    stringAliases: [
      ["table", ["tableName", "table_name", "name", "tbl"]],
      ["column", ["columnName", "column_name", "col", "field"]],
      ["schema", ["database", "db", "alias"]],
    ],
    valueAliases: [
      [
        "start",
        [
          "startIndex",
          "start_index",
          "startPos",
          "start_pos",
          "position",
          "pos",
          "from",
          "index",
        ],
      ],
      ["length", ["len", "count", "size", "numChars", "num_chars"]],
      [
        "limit",
        ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k"],
      ],
      ["offset", ["skip"]],
    ],
    aliasKeysToDelete: SUBSTRING_ALIAS_KEYS_TO_DELETE,
    optionalKeys: [...COMMON_OPTIONAL_KEYS, "length"],
  });
}
