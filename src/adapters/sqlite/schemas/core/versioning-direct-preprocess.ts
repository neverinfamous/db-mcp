/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_disable_versioning`
 * and `sqlite_check_version`.
 *
 * Cycle-free Direct MCP preprocessor (no imports from `tools/` or `codemode/`).
 * Accepts clean plain objects only, strips `null`/`undefined` optional fields,
 * rejects non-plain objects, dirty containers, Symbols, own `__proto__`,
 * blank canonical overrides, and Code Mode positional/dotted/scalar coercions,
 * while resolving documented registration aliases literally.
 */

import { INVALID_CORE_CONVENIENCE_INPUT } from "./convenience-preprocess.js";
import {
  CHECK_VERSION_ALIAS_MAP,
  DISABLE_VERSIONING_ALIAS_MAP,
} from "./versioning-preprocess.js";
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
import {
  buildDirectAliasMap,
  foldDirectSchemaIntoTable,
  prepareCleanDirectRecord,
} from "./truncate-date-add-direct-preprocess.js";

const DISABLE_VERSIONING_IF_EXISTS_KEYS = [
  "ifExists",
  "if_exists",
  "ignoreMissing",
  "ignore_missing",
] as const;

const DISABLE_VERSIONING_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  ...DISABLE_VERSIONING_IF_EXISTS_KEYS,
];

const CHECK_VERSION_ROW_ID_KEYS = ["rowId", "id", "row_id"] as const;

const CHECK_VERSION_ID_COLUMN_ALIASES = [
  "id_column",
  "column",
  "columnName",
  "pk",
  "primaryKey",
] as const;

const CHECK_VERSION_DIRECT_KEYS: readonly string[] = [
  ...TABLE_DIRECT_KEYS,
  ...SCHEMA_DIRECT_KEYS,
  ...FILTER_DIRECT_KEYS,
  ...CHECK_VERSION_ROW_ID_KEYS,
  "idColumn",
  ...CHECK_VERSION_ID_COLUMN_ALIASES,
];

const DISABLE_VERSIONING_DIRECT_ALIAS_MAP = buildDirectAliasMap(
  DISABLE_VERSIONING_ALIAS_MAP,
);
const CHECK_VERSION_DIRECT_ALIAS_MAP = buildDirectAliasMap(
  CHECK_VERSION_ALIAS_MAP,
);

/** Direct MCP registration preprocessor for `rowId` (`null` -> `undefined`, `-0` -> `0`, rejects BigInt/containers). */
export const coerceDirectOptionalRowId = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    return val;
  }
  return INVALID_CORE_CONVENIENCE_INPUT;
};

/** Direct MCP preprocessor for `sqlite_disable_versioning`. */
export const preprocessDisableVersioningDirectInput = (
  rawVal: unknown,
): unknown => {
  const cleaned = prepareCleanDirectRecord(
    rawVal,
    DISABLE_VERSIONING_DIRECT_KEYS,
  );
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripBlankAliasesWhenCanonicalPopulated(cleaned, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(cleaned, "schema", SCHEMA_ALIAS_ONLY);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    DISABLE_VERSIONING_DIRECT_ALIAS_MAP,
  );
  stripBlankAliasesWhenCanonicalPopulated(resolved, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(resolved, "schema", SCHEMA_ALIAS_ONLY);

  foldDirectSchemaIntoTable(resolved);
  return resolved;
};

const stripCheckVersionBlankAliases = (rec: Record<string, unknown>): void => {
  stripBlankAliasesWhenCanonicalPopulated(rec, "table", TABLE_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(rec, "schema", SCHEMA_ALIAS_ONLY);
  stripBlankAliasesWhenCanonicalPopulated(rec, "whereClause", ["where_clause"]);
  stripBlankAliasesWhenCanonicalPopulated(
    rec,
    "idColumn",
    CHECK_VERSION_ID_COLUMN_ALIASES,
  );
};

/** Direct MCP preprocessor for `sqlite_check_version`. */
export const preprocessCheckVersionDirectInput = (rawVal: unknown): unknown => {
  const cleaned = prepareCleanDirectRecord(rawVal, CHECK_VERSION_DIRECT_KEYS);
  if (typeof cleaned === "symbol") {
    return cleaned;
  }

  stripCheckVersionBlankAliases(cleaned);

  const resolved = resolveDocumentedAliasesMoved(
    cleaned,
    CHECK_VERSION_DIRECT_ALIAS_MAP,
  );
  stripCheckVersionBlankAliases(resolved);

  if (typeof resolved["rowId"] === "number" && Object.is(resolved["rowId"], -0)) {
    resolved["rowId"] = 0;
  }

  normalizeDirectFilterSlots(resolved);
  foldDirectSchemaIntoTable(resolved);
  return resolved;
};
