/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for `sqlite_json_group_object`.
 *
 * Cycle-free companion module (no imports from `tools/`, `codemode/`, or
 * `group-object-preprocess.ts`). Enforces deterministic literal Direct MCP
 * input hygiene (`allowSwappedMainTemp = false`), canonical key precedence
 * (preserving blank canonical overrides), leading `WHERE` SQL stripping,
 * and strict container/prototype/cycle checks.
 */

import { mergeConditionStringIntoWhereClause } from "../../../../utils/conditions-polymorphism.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { hasDirtyConditionPayload } from "../core/condition-dirty-guards.js";
import { hasDirtyCoreDirectValue } from "../core/queries-direct-preprocess.js";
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
import {
  JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  JSON_GROUP_OBJECT_CONDITIONS_ALIASES,
  JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_GROUP_BY_ALIASES,
  JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_LIMIT_ALIASES,
  JSON_GROUP_OBJECT_OFFSET_ALIASES,
  JSON_GROUP_OBJECT_SCHEMA_ALIASES,
  JSON_GROUP_OBJECT_TABLE_ALIASES,
  JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  JSON_GROUP_OBJECT_WHERE_ALIASES,
} from "./group-object-aliases.js";

const GROUP_OBJECT_NULLABLE_KEYS: ReadonlySet<string> = new Set([
  "table",
  ...JSON_GROUP_OBJECT_TABLE_ALIASES,
  "schema",
  ...JSON_GROUP_OBJECT_SCHEMA_ALIASES,
  "keyColumn",
  ...JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES,
  "valueColumn",
  ...JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  ...JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_OBJECT_GROUP_BY_ALIASES,
  "aggregateFunction",
  ...JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  "allowExpressions",
  ...JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  "conditions",
  ...JSON_GROUP_OBJECT_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_GROUP_OBJECT_WHERE_ALIASES,
  "limit",
  ...JSON_GROUP_OBJECT_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_OBJECT_OFFSET_ALIASES,
]);

const GROUP_OBJECT_CANONICAL_KEYS: ReadonlySet<string> = new Set([
  "table",
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "aggregateFunction",
  "allowExpressions",
  "conditions",
  "whereClause",
  "limit",
  "offset",
]);

function hasNonBlankDirectValue(val: unknown): boolean {
  if (typeof val === "string") {
    return val.trim() !== "";
  }
  return val !== undefined && val !== null;
}

function disambiguateDirectGenericColumnAliases(
  safe: Record<string, unknown>,
): void {
  let genericVal: unknown;
  let sawGeneric = false;

  for (const alias of JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES) {
    if (!Object.hasOwn(safe, alias)) {
      continue;
    }
    const candidate = safe[alias];
    if (!sawGeneric && candidate !== undefined && candidate !== null) {
      genericVal = candidate;
      sawGeneric = true;
    }
    Reflect.deleteProperty(safe, alias);
  }

  if (!sawGeneric) {
    return;
  }

  const hasKeyCol =
    Object.hasOwn(safe, "keyColumn") &&
    safe["keyColumn"] !== undefined;
  const hasValOrAgg =
    (Object.hasOwn(safe, "valueColumn") &&
      hasNonBlankDirectValue(safe["valueColumn"])) ||
    (Object.hasOwn(safe, "aggregateFunction") &&
      hasNonBlankDirectValue(safe["aggregateFunction"]));

  const targetField = !hasKeyCol && hasValOrAgg ? "keyColumn" : "valueColumn";
  if (
    !Object.hasOwn(safe, targetField) ||
    safe[targetField] === undefined
  ) {
    defineDirectProp(safe, targetField, genericVal);
  }
}

function normalizeDirectGroupObjectFilters(
  safe: Record<string, unknown>,
): boolean {
  promoteAliasGroupCanonicalWins(
    safe,
    "conditions",
    JSON_GROUP_OBJECT_CONDITIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "whereClause",
    JSON_GROUP_OBJECT_WHERE_ALIASES,
  );

  if (Object.hasOwn(safe, "whereClause")) {
    const whereClauseVal = safe["whereClause"];
    if (
      Array.isArray(whereClauseVal) ||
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

  if (Object.hasOwn(safe, "conditions")) {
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
}

const promoteDirectGroupObjectAliases = (
  safe: Record<string, unknown>,
): void => {
  promoteAliasGroupCanonicalWins(safe, "table", JSON_GROUP_OBJECT_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "schema",
    JSON_GROUP_OBJECT_SCHEMA_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "keyColumn",
    JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "valueColumn",
    JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "groupByColumn",
    JSON_GROUP_OBJECT_GROUP_BY_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "aggregateFunction",
    JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  );
  promoteAliasGroupCanonicalWins(
    safe,
    "allowExpressions",
    JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(safe, "limit", JSON_GROUP_OBJECT_LIMIT_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "offset",
    JSON_GROUP_OBJECT_OFFSET_ALIASES,
  );
  disambiguateDirectGenericColumnAliases(safe);
};

const DIRECT_GROUP_OBJECT_SCALAR_KEYS = [
  "table",
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "aggregateFunction",
  "whereClause",
] as const;

const validateDirectGroupObjectScalars = (
  safe: Record<string, unknown>,
): boolean => {
  for (const sk of DIRECT_GROUP_OBJECT_SCALAR_KEYS) {
    if (Array.isArray(safe[sk])) {
      return false;
    }
  }
  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      [
        ...DIRECT_GROUP_OBJECT_SCALAR_KEYS,
        "allowExpressions",
        "limit",
        "offset",
      ],
      GROUP_OBJECT_CANONICAL_KEYS,
    )
  ) {
    return false;
  }
  if (
    Object.hasOwn(safe, "allowExpressions") &&
    typeof safe["allowExpressions"] === "object"
  ) {
    return false;
  }
  for (const intKey of ["limit", "offset"] as const) {
    if (!Object.hasOwn(safe, intKey)) continue;
    const v = safe[intKey];
    if (typeof v === "object" || typeof v === "boolean") {
      return false;
    }
    if (typeof v === "number" && Object.is(v, -0)) {
      defineDirectProp(safe, intKey, 0);
    }
  }
  return true;
};

/** Direct MCP preprocessor for `sqlite_json_group_object`. */
export const preprocessJsonGroupObjectDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, GROUP_OBJECT_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteDirectGroupObjectAliases(safe);

  if (
    !validateDirectGroupObjectScalars(safe) ||
    !normalizeDirectGroupObjectFilters(safe)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};
