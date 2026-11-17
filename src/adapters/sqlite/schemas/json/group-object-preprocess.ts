/**
 * JSON Group Object Preprocessing Helpers
 *
 * Implements clean tuple/Map unwrapping, dirty-container & own-`__proto__` guards,
 * alias promotion, generic `column`/`col`/`field` disambiguation, table+schema folding,
 * condition/whereClause polymorphism, and coercion for `sqlite_json_group_object`.
 */

import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { preprocessTableParams } from "../../tools/core/convenience-schemas.js";
import {
  resolveConditionsPolymorphism,
  unwrapJsonTupleOrMapParams,
} from "../../tools/json-operations/helpers.js";
import {
  coerceCreateCollectionBoolean,
  type AliasGroup,
} from "./admin-collection-coercers.js";
import { unwrapCleanJsonTupleOrMap } from "./array-append-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { coerceJsonSelectQueryInt } from "./select-query-preprocess.js";
import { hasDirtyContainer } from "./validate-extract-preprocess.js";

export const JSON_GROUP_OBJECT_TABLE_ALIASES = [
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
] as const;

export const JSON_GROUP_OBJECT_SCHEMA_ALIASES = [
  "database",
  "db",
  "alias",
] as const;

export const JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES = [
  "key_column",
  "key",
  "keyCol",
  "key_col",
  "keyColumnName",
  "key_column_name",
] as const;

export const JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES = [
  "value_column",
  "value",
  "valColumn",
  "val_column",
  "valueCol",
  "value_col",
  "valueColumnName",
  "value_column_name",
] as const;

export const JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES = [
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
] as const;

export const JSON_GROUP_OBJECT_GROUP_BY_ALIASES = [
  "group_by_column",
  "groupBy",
  "group_by",
  "groupColumn",
  "group_column",
  "group",
] as const;

export const JSON_GROUP_OBJECT_AGGREGATE_ALIASES = [
  "aggregate_function",
  "aggregate",
  "agg",
  "aggFunction",
  "agg_function",
] as const;

export const JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES = [
  "allow_expressions",
  "allowExpression",
  "allow_expression",
  "expressions",
  "rawExpression",
  "raw_expression",
] as const;

export const JSON_GROUP_OBJECT_CONDITIONS_ALIASES = [
  "condition",
  "filter",
] as const;

export const JSON_GROUP_OBJECT_WHERE_ALIASES = [
  "where",
  "where_clause",
] as const;

export const JSON_GROUP_OBJECT_LIMIT_ALIASES = [
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
] as const;

export const JSON_GROUP_OBJECT_OFFSET_ALIASES = [
  "skip",
  "pageOffset",
  "page_offset",
] as const;

export const JSON_GROUP_OBJECT_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSON_GROUP_OBJECT_TABLE_ALIASES },
  { canonical: "schema", aliases: JSON_GROUP_OBJECT_SCHEMA_ALIASES },
  { canonical: "keyColumn", aliases: JSON_GROUP_OBJECT_KEY_COLUMN_ALIASES },
  { canonical: "valueColumn", aliases: JSON_GROUP_OBJECT_VALUE_COLUMN_ALIASES },
  { canonical: "groupByColumn", aliases: JSON_GROUP_OBJECT_GROUP_BY_ALIASES },
  { canonical: "aggregateFunction", aliases: JSON_GROUP_OBJECT_AGGREGATE_ALIASES },
  {
    canonical: "allowExpressions",
    aliases: JSON_GROUP_OBJECT_ALLOW_EXPRESSIONS_ALIASES,
  },
  { canonical: "conditions", aliases: JSON_GROUP_OBJECT_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSON_GROUP_OBJECT_WHERE_ALIASES },
  { canonical: "limit", aliases: JSON_GROUP_OBJECT_LIMIT_ALIASES },
  { canonical: "offset", aliases: JSON_GROUP_OBJECT_OFFSET_ALIASES },
];

const GROUP_OBJECT_SINGLE_STRING_FIELDS = [
  "table",
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "aggregateFunction",
  "whereClause",
] as const;

const GROUP_OBJECT_OPTIONAL_NULLABLE_FIELDS = [
  "schema",
  "keyColumn",
  "valueColumn",
  "groupByColumn",
  "conditions",
  "whereClause",
  "aggregateFunction",
  "allowExpressions",
  "limit",
  "offset",
] as const;

function isSetLike(val: unknown): val is ReadonlySet<unknown> {
  return (
    val instanceof Set ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Set]")
  );
}

function isMapLike(val: unknown): val is ReadonlyMap<unknown, unknown> {
  return (
    val instanceof Map ||
    (typeof val === "object" &&
      val !== null &&
      Object.prototype.toString.call(val) === "[object Map]")
  );
}

function isSafeTopLevelPlainObject(
  val: unknown,
): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  if (ArrayBuffer.isView(val) || isArrayBuffer(val)) {
    return false;
  }
  if (isDisallowedValueObject(val) || !isRecord(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    return false;
  }
  if (Object.getOwnPropertySymbols(val).length > 0) {
    return false;
  }
  if (
    Object.prototype.hasOwnProperty.call(val, "__proto__") ||
    Object.getOwnPropertyNames(val).includes("__proto__")
  ) {
    return false;
  }
  return true;
}

function hasDeepDirtyValue(val: unknown): boolean {
  if (hasDirtyContainer(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return val.some((item) => hasDeepDirtyValue(item));
  }
  if (isSetLike(val)) {
    for (const item of val.values()) {
      if (hasDeepDirtyValue(item)) return true;
    }
    return false;
  }
  if (isMapLike(val)) {
    for (const [k, v] of val.entries()) {
      if (hasDeepDirtyValue(k) || hasDeepDirtyValue(v)) return true;
    }
    return false;
  }
  if (isRecord(val)) {
    return Object.values(val).some((v) => hasDeepDirtyValue(v));
  }
  return false;
}

function hasNonBlankValue(val: unknown): boolean {
  if (typeof val === "string") {
    return val.trim() !== "";
  }
  return val !== undefined && val !== null;
}

function defineProp(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

/**
 * Registration-layer boolean coercer: converts `null`/`undefined` to `undefined`
 * (keeping JSON Schema clean of `type: "null"` and `.default()`) and coerces
 * boolean strings/numbers via `coerceCreateCollectionBoolean`.
 */
export function coerceGroupObjectOptionalRegBoolean(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceCreateCollectionBoolean(val);
}

/**
 * Registration-layer number coercer: converts `null`/`undefined` to `undefined`
 * and integer strings/bigints to numbers while keeping out-of-range numbers intact
 * so handler validation reports structured domain errors.
 */
export function coerceGroupObjectOptionalRegNumber(val: unknown): unknown {
  return coerceJsonSelectQueryInt(val);
}

function promoteGroupObjectAliases(safe: Record<string, unknown>): void {
  for (const { canonical, aliases } of JSON_GROUP_OBJECT_ALIAS_GROUPS) {
    let current = safe[canonical];
    for (const alias of aliases) {
      if (!Object.prototype.hasOwnProperty.call(safe, alias)) {
        continue;
      }
      const aliasVal = safe[alias];
      if (!hasNonBlankValue(current) && hasNonBlankValue(aliasVal)) {
        defineProp(safe, canonical, aliasVal);
        current = aliasVal;
      } else if (current === undefined && aliasVal !== undefined && aliasVal !== null) {
        defineProp(safe, canonical, aliasVal);
        current = aliasVal;
      }
      Reflect.deleteProperty(safe, alias);
    }
  }
}

function disambiguateGenericColumnAliases(safe: Record<string, unknown>): void {
  let genericVal: unknown;
  let sawGeneric = false;

  for (const alias of JSON_GROUP_OBJECT_GENERIC_COLUMN_ALIASES) {
    if (!Object.prototype.hasOwnProperty.call(safe, alias)) {
      continue;
    }
    const candidate = safe[alias];
    if (!sawGeneric && candidate !== undefined && candidate !== null) {
      genericVal = candidate;
      sawGeneric = true;
    } else if (
      sawGeneric &&
      !hasNonBlankValue(genericVal) &&
      hasNonBlankValue(candidate)
    ) {
      genericVal = candidate;
    }
    Reflect.deleteProperty(safe, alias);
  }

  if (!sawGeneric) {
    return;
  }

  const hasKeyCol = hasNonBlankValue(safe["keyColumn"]);
  const hasValOrAgg =
    hasNonBlankValue(safe["valueColumn"]) ||
    hasNonBlankValue(safe["aggregateFunction"]);

  const targetField = !hasKeyCol && hasValOrAgg ? "keyColumn" : "valueColumn";
  if (!hasNonBlankValue(safe[targetField])) {
    defineProp(safe, targetField, genericVal);
  }
}

function unwrapSingleStringArrayOrSetFields(safe: Record<string, unknown>): void {
  for (const field of GROUP_OBJECT_SINGLE_STRING_FIELDS) {
    const val = safe[field];
    const items = isSetLike(val) ? Array.from(val.values()) : val;
    if (
      Array.isArray(items) &&
      items.length === 1 &&
      typeof items[0] === "string"
    ) {
      defineProp(safe, field, items[0]);
    }
  }
}

function normalizeConditionContainers(safe: Record<string, unknown>): void {
  if (isSetLike(safe["conditions"])) {
    defineProp(safe, "conditions", Array.from(safe["conditions"].values()));
  } else if (isMapLike(safe["conditions"])) {
    defineProp(safe, "conditions", [
      Object.fromEntries(safe["conditions"].entries()),
    ]);
  }

  if (isSetLike(safe["whereClause"])) {
    defineProp(safe, "whereClause", Array.from(safe["whereClause"].values()));
  } else if (isMapLike(safe["whereClause"])) {
    defineProp(
      safe,
      "whereClause",
      Object.fromEntries(safe["whereClause"].entries()),
    );
  }
}

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_group_object`:
 * - Unwraps clean tuples/Maps (`unwrapCleanJsonTupleOrMap`) and rejects dirty
 *   containers, non-plain prototypes, Symbols, and own `__proto__`.
 * - Promotes all canonical aliases and disambiguates `column`/`col`/`field`
 *   into `keyColumn` vs `valueColumn`.
 * - Folds `schema` + `table` identically to `preprocessTableParams`, applies
 *   condition/whereClause polymorphism, and coerces boolean/int parameters.
 */
export const preprocessJsonGroupObjectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  const unwrapped = unwrapCleanJsonTupleOrMap(
    rawVal,
    "groupObject",
    unwrapJsonTupleOrMapParams,
  );
  if (unwrapped === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isSafeTopLevelPlainObject(unwrapped) || hasDeepDirtyValue(unwrapped)) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(unwrapped)) {
    defineProp(safe, key, value);
  }

  promoteGroupObjectAliases(safe);
  disambiguateGenericColumnAliases(safe);

  // Strip null/undefined on optional fields; omit null on required table so missing table error triggers cleanly
  if (safe["table"] === null || safe["table"] === undefined) {
    Reflect.deleteProperty(safe, "table");
  }
  for (const field of GROUP_OBJECT_OPTIONAL_NULLABLE_FIELDS) {
    if (safe[field] === null || safe[field] === undefined) {
      Reflect.deleteProperty(safe, field);
    }
  }

  unwrapSingleStringArrayOrSetFields(safe);

  // Fold schema + table identically to convenience tools, then delete schema once folded
  if (
    typeof safe["schema"] === "string" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    const folded = preprocessTableParams(safe);
    if (isRecord(folded) && typeof folded["table"] === "string") {
      defineProp(safe, "table", folded["table"]);
      Reflect.deleteProperty(safe, "schema");
    }
  }

  normalizeConditionContainers(safe);
  const poly = resolveConditionsPolymorphism(safe);
  if (!isRecord(poly)) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (poly["allowExpressions"] !== undefined) {
    const coercedBool = coerceCreateCollectionBoolean(poly["allowExpressions"]);
    if (coercedBool === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    defineProp(poly, "allowExpressions", coercedBool);
  }

  if (poly["limit"] !== undefined) {
    defineProp(poly, "limit", coerceJsonSelectQueryInt(poly["limit"]));
  }
  if (poly["offset"] !== undefined) {
    defineProp(poly, "offset", coerceJsonSelectQueryInt(poly["offset"]));
  }

  return poly;
};
