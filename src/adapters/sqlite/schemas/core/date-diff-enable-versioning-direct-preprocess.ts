/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_date_diff`
 * and `sqlite_enable_versioning`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, dirty containers, Symbols, own `__proto__`,
 * blank canonical overrides, and Code Mode positional/dotted/scalar coercions,
 * while resolving documented registration aliases literally.
 */

import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import { DATE_DIFF_ALIAS_MAP } from "./date-diff-preprocess.js";
import { ENABLE_VERSIONING_ALIAS_MAP } from "./versioning-preprocess.js";
import {
  FILTER_DIRECT_KEYS,
  SCHEMA_ALIAS_ONLY,
  SCHEMA_DIRECT_KEYS,
  TABLE_ALIAS_ONLY,
  TABLE_DIRECT_KEYS,
  normalizeDirectFilterSlots,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./convenience-direct-preprocess.js";
import { isCleanDirectArray } from "./direct-dirty-guards.js";
import {
  DATE_ADD_LIMIT_ALIASES,
  DATE_ADD_SELECT_ALIASES,
  buildDirectAliasMap,
  foldDirectSchemaIntoTable,
  prepareCleanDirectRecord,
} from "./truncate-date-add-direct-preprocess.js";

const DATE_DIFF_COL1_ALIASES = [
  "column_1",
  "col1",
  "col_1",
  "columnName1",
  "column_name_1",
  "endColumn",
  "end_column",
] as const;

const DATE_DIFF_COL2_ALIASES = [
  "column_2",
  "col2",
  "col_2",
  "columnName2",
  "column_name_2",
  "startColumn",
  "start_column",
] as const;

const DATE_DIFF_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  "column1",
  ...DATE_DIFF_COL1_ALIASES,
  "column2",
  ...DATE_DIFF_COL2_ALIASES,
  "columns",
  "unit",
  "limit",
  ...DATE_ADD_LIMIT_ALIASES,
  "selectColumns",
  ...DATE_ADD_SELECT_ALIASES,
  ...FILTER_DIRECT_KEYS,
];

const ENABLE_VERSIONING_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
];

const DATE_DIFF_DIRECT_ALIAS_MAP = buildDirectAliasMap(DATE_DIFF_ALIAS_MAP);
const ENABLE_VERSIONING_DIRECT_ALIAS_MAP = buildDirectAliasMap(
  ENABLE_VERSIONING_ALIAS_MAP,
);

const stripDateDiffBlankAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliasesWhenCanonicalPopulated(rec, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(rec, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(
    rec,
    "column1",
    DATE_DIFF_COL1_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(
    rec,
    "column2",
    DATE_DIFF_COL2_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(rec, "whereClause", [
    "where_clause",
  ]);
};

/** Direct MCP preprocessor for `sqlite_date_diff`. */
export const preprocessDateDiffDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, DATE_DIFF_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripDateDiffBlankAliases(cleaned);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    DATE_DIFF_DIRECT_ALIAS_MAP,
  );
  stripDateDiffBlankAliases(resolved);

  if ("columns" in resolved) {
    const rawCols = resolved["columns"];
    if (!isCleanDirectArray(rawCols)) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    }
    if (
      !("column1" in resolved) &&
      !("column2" in resolved) &&
      rawCols.length === 2
    ) {
      resolved["column1"] = rawCols[0];
      resolved["column2"] = rawCols[1];
      Reflect.deleteProperty(resolved, "columns");
    } else if (resolved["selectColumns"] === undefined) {
      resolved["selectColumns"] = rawCols;
      Reflect.deleteProperty(resolved, "columns");
    } else if (Object.is(rawCols, resolved["selectColumns"])) {
      Reflect.deleteProperty(resolved, "columns");
    }
  }

  if (typeof resolved["limit"] === "number" && Object.is(resolved["limit"], -0)) {
    resolved["limit"] = 0;
  }

  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);

  return resolved;
};

/** Direct MCP preprocessor for `sqlite_enable_versioning`. */
export const preprocessEnableVersioningDirectInput = (
  rawVal: unknown,
): unknown => {
  const cleaned = prepareCleanDirectRecord(
    rawVal,
    ENABLE_VERSIONING_DIRECT_KEYS,
  );
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    ENABLE_VERSIONING_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);

  foldDirectSchemaIntoTable(resolved);
  return resolved;
};
