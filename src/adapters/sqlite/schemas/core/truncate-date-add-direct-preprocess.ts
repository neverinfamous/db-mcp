/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_truncate` and `sqlite_date_add`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, dirty containers, Symbols, own `__proto__`,
 * blank canonical overrides, and Code Mode positional/dotted/scalar coercions,
 * while resolving documented registration aliases literally.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { applySchemaToTable, copySafePlainRecord } from "./upsert-and-batch-coercion.js";
import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import { TRUNCATE_ALIAS_MAP } from "./truncate-preprocess.js";
import { DATE_ADD_ALIAS_MAP } from "./datetime-preprocess.js";
import {
  FILTER_DIRECT_KEYS,
  SCHEMA_ALIAS_ONLY,
  SCHEMA_DIRECT_KEYS,
  TABLE_ALIAS_ONLY,
  TABLE_DIRECT_KEYS,
  normalizeDirectFilterSlots,
  omitNullishDocumentedKeys,
  resolveDocumentedAliasesMoved,
  stripBlankAliasesWhenCanonicalPopulated,
} from "./convenience-direct-preprocess.js";
import {
  hasDeepDirtyDirectValue,
  isCleanDirectArray,
} from "./direct-dirty-guards.js";

const TRUNCATE_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  "restartIdentity",
  "restart_identity",
  "resetIdentity",
  "reset_identity",
];

const DATE_ADD_COLUMN_ALIASES = [
  "columnName",
  "column_name",
  "col",
  "field",
] as const;

export const DATE_ADD_LIMIT_ALIASES = [
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
] as const;

export const DATE_ADD_SELECT_ALIASES = [
  "select_columns",
  "returnColumns",
  "return_columns",
  "select",
  "cols",
  "fields",
  "columnNames",
  "column_names",
] as const;

const DATE_ADD_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  "column",
  ...DATE_ADD_COLUMN_ALIASES,
  "columns",
  "amount",
  "unit",
  "limit",
  ...DATE_ADD_LIMIT_ALIASES,
  "selectColumns",
  ...DATE_ADD_SELECT_ALIASES,
  ...FILTER_DIRECT_KEYS,
];

export const buildDirectAliasMap = (
  aliasMap: Record<string, string>,
): Record<string, string> => {
  const directAliasMap: Record<string, string> = {};
  for (const [k, v] of Object.entries(aliasMap)) {
    if (k !== "condition" && k !== "filter" && k !== "where") {
      directAliasMap[k] = v;
    }
  }
  return directAliasMap;
};

const TRUNCATE_DIRECT_ALIAS_MAP = buildDirectAliasMap(TRUNCATE_ALIAS_MAP);
const DATE_ADD_DIRECT_ALIAS_MAP = buildDirectAliasMap(DATE_ADD_ALIAS_MAP);

export const prepareCleanDirectRecord = (
  rawVal: unknown,
  documentedKeys: readonly string[],
  bindRecordSlotKeys?: ReadonlySet<string>,
): Record<string, unknown> | symbol => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasDeepDirtyDirectValue(rawVal, new WeakSet(), bindRecordSlotKeys)
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  const safeObj = copySafePlainRecord(rawVal);
  if (typeof safeObj === "symbol") {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  return omitNullishDocumentedKeys(safeObj, documentedKeys);
};

export const foldDirectSchemaIntoTable = (
  resolved: Record<string, unknown>,
): void => {
  // [INVARIANT] Fold valid non-blank `schema` into `table` literally (`allowSwappedMainTemp = false`).
  if (
    typeof resolved["schema"] === "string" &&
    resolved["schema"].trim().length > 0 &&
    typeof resolved["table"] === "string" &&
    resolved["table"].trim().length > 0
  ) {
    applySchemaToTable(resolved, false);
    Reflect.deleteProperty(resolved, "schema");
  }
};

/** Direct MCP preprocessor for `sqlite_truncate`. */
export const preprocessTruncateDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, TRUNCATE_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    TRUNCATE_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);

  foldDirectSchemaIntoTable(resolved);
  return resolved;
};

/** Direct MCP preprocessor for `sqlite_date_add`. */
export const preprocessDateAddDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, DATE_ADD_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(
    cleaned,
    "column",
    DATE_ADD_COLUMN_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "whereClause", [
    "where_clause",
  ]);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    DATE_ADD_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(
    resolved,
    "column",
    DATE_ADD_COLUMN_ALIASES,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "whereClause", [
    "where_clause",
  ]);

  if ("columns" in resolved) {
    const rawCols = resolved["columns"];
    if (!isCleanDirectArray(rawCols)) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    }
    if (!("column" in resolved) && rawCols.length === 1) {
      resolved["column"] = rawCols[0];
      Reflect.deleteProperty(resolved, "columns");
    } else if (resolved["selectColumns"] === undefined) {
      resolved["selectColumns"] = rawCols;
      Reflect.deleteProperty(resolved, "columns");
    } else if (Object.is(rawCols, resolved["selectColumns"])) {
      Reflect.deleteProperty(resolved, "columns");
    }
  }

  if (typeof resolved["amount"] === "number" && Object.is(resolved["amount"], -0)) {
    resolved["amount"] = 0;
  }
  if (typeof resolved["limit"] === "number" && Object.is(resolved["limit"], -0)) {
    resolved["limit"] = 0;
  }

  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);

  return resolved;
};
