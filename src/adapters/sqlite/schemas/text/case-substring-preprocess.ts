/**
 * Code Mode Preprocessing & Alias Normalization for `sqlite_text_case` and `sqlite_text_substring`
 *
 * Cycle-free Code Mode preprocessor (no imports from `tools/` or `codemode/`).
 * Bridges raw Code Mode arguments, positional tuples, `Set`/`Map` containers,
 * `snake_case` / camelCase aliases, and dotted `table.column` shorthands into
 * canonical `TextCase` / `TextSubstring` payloads while rejecting dirty
 * containers, Symbols, own `__proto__`, and non-plain JS objects.
 */

import {
  applyCodeModeCaseDottedShorthands,
  applyCodeModeSubstringDottedShorthands,
  unwrapCaseSubstringContainer,
} from "./case-substring-codemode-helpers.js";
import { INVALID_CASE_SUBSTRING_INPUT } from "./case-substring-direct-preprocess.js";
import { hasDirtyCodeModeValue } from "./regex-codemode-helpers.js";
import { promoteMissingStringAlias } from "./regex-preprocess.js";
import { normalizeCodeModeTransformCore } from "./replace-trim-preprocess.js";

export { INVALID_CASE_SUBSTRING_INPUT };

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

const CASE_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  caseMode: "mode",
  case: "mode",
  type: "mode",
  operation: "mode",
  action: "mode",
  format: "mode",
  to: "mode",
  direction: "mode",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

const SUBSTRING_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  startIndex: "start",
  startPos: "start",
  position: "start",
  pos: "start",
  from: "start",
  index: "start",
  len: "length",
  count: "length",
  size: "length",
  numChars: "length",
  maxResults: "limit",
  maxRows: "limit",
  topK: "limit",
  skip: "offset",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
};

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

const CASE_OPTIONAL_KEYS: readonly string[] = [
  "schema",
  "conditions",
  "whereClause",
  "limit",
  "offset",
];

const SUBSTRING_OPTIONAL_KEYS: readonly string[] = [
  ...CASE_OPTIONAL_KEYS,
  "length",
];

const EMPTY_STRING_FALLBACK_CANONICALS = new Set([
  "table",
  "column",
  "schema",
  "mode",
  "start",
  "length",
  "limit",
  "offset",
]);

function preprocessCaseSubstringCodeMode(
  raw: unknown,
  mode: "case" | "substring",
): unknown {
  if (
    raw === null ||
    raw === undefined ||
    typeof raw !== "object" ||
    hasDirtyCodeModeValue(
      raw,
      false,
      new Set<unknown>(),
      false,
    )
  ) {
    return INVALID_CASE_SUBSTRING_INPUT;
  }

  const unwrapped = unwrapCaseSubstringContainer(raw, mode);
  const out = normalizeCodeModeTransformCore(unwrapped, {
    aliasMap: mode === "case" ? CASE_ALIAS_MAP : SUBSTRING_ALIAS_MAP,
    emptyStringFallbackCanonicals: EMPTY_STRING_FALLBACK_CANONICALS,
    unwrapScalarKeys: ["schema", "mode"],
    applySpecificDottedShorthands:
      mode === "case"
        ? applyCodeModeCaseDottedShorthands
        : applyCodeModeSubstringDottedShorthands,
  });
  if (!out) {
    return INVALID_CASE_SUBSTRING_INPUT;
  }

  promoteMissingStringAlias(out, "schema", ["database", "db", "alias"]);
  if (out["conditions"] === undefined || out["conditions"] === null) {
    promoteMissingStringAlias(out, "whereClause", ["where", "where_clause"]);
  }

  const keysToDelete =
    mode === "case" ? CASE_ALIAS_KEYS_TO_DELETE : SUBSTRING_ALIAS_KEYS_TO_DELETE;
  for (const key of keysToDelete) {
    Reflect.deleteProperty(out, key);
  }

  const optionalKeys =
    mode === "case" ? CASE_OPTIONAL_KEYS : SUBSTRING_OPTIONAL_KEYS;
  for (const optKey of optionalKeys) {
    if (out[optKey] === null || out[optKey] === undefined) {
      Reflect.deleteProperty(out, optKey);
    }
  }

  const requiredKeys =
    mode === "case"
      ? (["table", "column", "mode"] as const)
      : (["table", "column", "start"] as const);
  for (const reqKey of requiredKeys) {
    if (out[reqKey] === null) {
      Reflect.deleteProperty(out, reqKey);
    }
  }

  return out;
}

/**
 * Code Mode preprocessor for `sqlite_text_case`.
 */
export function preprocessCaseToolInput(raw: unknown): unknown {
  return preprocessCaseSubstringCodeMode(raw, "case");
}

/**
 * Code Mode preprocessor for `sqlite_text_substring`.
 */
export function preprocessSubstringToolInput(raw: unknown): unknown {
  return preprocessCaseSubstringCodeMode(raw, "substring");
}

export {
  preprocessCaseToolInput as preprocessCaseCodeModeInput,
  preprocessSubstringToolInput as preprocessSubstringCodeModeInput,
};
