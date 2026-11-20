/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_group_array`.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `aggregations-preprocess.ts`). Enforces deterministic literal Direct MCP
 * input hygiene (`allowSwappedMainTemp = false`), canonical key precedence
 * (preserving blank canonical overrides), and strict container/prototype/cycle checks.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import {
  hasDirtyCoreDirectValue,
} from "../core/queries-direct-preprocess.js";
import {
  defineDirectProp,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  promoteAliasGroupCanonicalWins,
  stripLeadingWhereSql,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

/** Table aliases mapped into canonical `table` for `sqlite_json_group_array`. */
export const GROUP_ARRAY_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

/** Schema aliases mapped into canonical `schema` for `sqlite_json_group_array`. */
export const GROUP_ARRAY_SCHEMA_ALIASES = [
  "database",
  "db",
  "alias",
] as const;

/** Documented aliases mapped into canonical `valueColumn` for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES = [
  "value_column",
  "valColumn",
  "val_column",
  "valueCol",
  "value_col",
  "valueColumnName",
  "value_column_name",
  "value",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
] as const;

/** Documented aliases mapped into canonical `groupByColumn` for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_GROUP_BY_ALIASES = [
  "group_by_column",
  "groupBy",
  "group_by",
  "groupColumn",
  "group_column",
  "group",
] as const;

/** Documented aliases mapped into canonical `allowExpressions` for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES = [
  "allow_expressions",
  "allowExpression",
  "allow_expression",
  "expressions",
  "rawExpression",
  "raw_expression",
] as const;

/** Condition aliases mapped into canonical `conditions` for `sqlite_json_group_array`. */
export const GROUP_ARRAY_CONDITIONS_ALIASES = ["condition", "filter"] as const;

/** Raw WHERE aliases mapped into canonical `whereClause` for `sqlite_json_group_array`. */
export const GROUP_ARRAY_WHERE_ALIASES = ["where_clause", "where"] as const;

/** Documented aliases mapped into canonical `limit` for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_LIMIT_ALIASES = [
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
] as const;

/** Documented aliases mapped into canonical `offset` for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_OFFSET_ALIASES = [
  "skip",
  "pageOffset",
  "page_offset",
] as const;

const GROUP_ARRAY_NULLABLE_KEYS = new Set<string>([
  "table",
  ...GROUP_ARRAY_TABLE_ALIASES,
  "schema",
  ...GROUP_ARRAY_SCHEMA_ALIASES,
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  "allowExpressions",
  ...JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  "conditions",
  ...GROUP_ARRAY_CONDITIONS_ALIASES,
  "whereClause",
  ...GROUP_ARRAY_WHERE_ALIASES,
  "limit",
  ...JSON_GROUP_ARRAY_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_ARRAY_OFFSET_ALIASES,
]);

const GROUP_ARRAY_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "valueColumn",
  "groupByColumn",
  "allowExpressions",
  "conditions",
  "whereClause",
  "limit",
  "offset",
]);

const normalizeDirectGroupArrayFilters = (
  safe: Record<string, unknown>,
): boolean => {
  promoteAliasGroupCanonicalWins(
    safe,
    "conditions",
    GROUP_ARRAY_CONDITIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "whereClause",
    GROUP_ARRAY_WHERE_ALIASES,
  );

  if (Object.prototype.hasOwnProperty.call(safe, "whereClause")) {
    const whereClauseVal = safe["whereClause"];
    if (
      hasDirtyCoreDirectValue(whereClauseVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(whereClauseVal)
    ) {
      return false;
    }
    if (typeof whereClauseVal === "string") {
      defineDirectProp(
        safe,
        "whereClause",
        stripLeadingWhereSql(whereClauseVal),
      );
    }
  }

  if (Object.prototype.hasOwnProperty.call(safe, "conditions")) {
    const condVal = safe["conditions"];
    if (
      hasDirtyConditionPayload(condVal, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(condVal)
    ) {
      return false;
    }
    if (typeof condVal === "string") {
      let parsedIsStructured = false;
      try {
        const parsed: unknown = JSON.parse(condVal);
        parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
      } catch {
        // Non-JSON string in conditions is treated as SQL WHERE clause when unset
      }
      if (!parsedIsStructured && condVal.trim().length > 0) {
        defineDirectProp(safe, "conditions", stripLeadingWhereSql(condVal));
      }
      mergeConditionStringIntoWhereClause(safe);
    }
  }

  return true;
};

/** Direct MCP preprocessor for `sqlite_json_group_array`. */
export const preprocessJsonGroupArrayDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, GROUP_ARRAY_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", GROUP_ARRAY_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", GROUP_ARRAY_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "valueColumn",
    JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "groupByColumn",
    JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "allowExpressions",
    JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "limit",
    JSON_GROUP_ARRAY_LIMIT_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "offset",
    JSON_GROUP_ARRAY_OFFSET_ALIASES,
  );

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      [
        "table",
        "schema",
        "valueColumn",
        "groupByColumn",
        "allowExpressions",
        "limit",
        "offset",
      ],
      GROUP_ARRAY_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (
    Object.prototype.hasOwnProperty.call(safe, "allowExpressions") &&
    typeof safe["allowExpressions"] === "object"
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const intKey of ["limit", "offset"] as const) {
    if (Object.prototype.hasOwnProperty.call(safe, intKey)) {
      const v = safe[intKey];
      if (typeof v === "object" || typeof v === "boolean") {
        return INVALID_JSON_CORE_INPUT;
      }
      if (typeof v === "number" && Object.is(v, -0)) {
        defineDirectProp(safe, intKey, 0);
      }
    }
  }

  if (!normalizeDirectGroupArrayFilters(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
