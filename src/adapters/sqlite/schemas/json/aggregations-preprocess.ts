/**
 * JSON Each & Group-Array Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank normalization,
 * schema/table merging, and alias promotion so exported MCP registration
 * schemas (`JsonEachSchema`, `JsonGroupArraySchema`) remain pure `.strict()`
 * `ZodObject` definitions while handler `*ValidationSchema` schemas enforce
 * full validation contracts.
 */

import {
  applyConditionPolymorphism,
  resolveConditionsPolymorphism,
} from "../../../../utils/conditions-polymorphism.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import {
  type AliasGroup,
  promoteAliasGroups,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import { hasDisallowedDirectJsonContainerInputs } from "./array-append-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import {
  JSON_EXTRACT_ALIAS_GROUPS,
  coerceNullableStringPreservingBlank,
  extractSafeTopLevelRecord,
  hasDirtyContainer,
  isPlainRecord,
  normalizeCleanMapCondition,
  preprocessJsonInspectInput,
} from "./validate-extract-preprocess.js";
import {
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  isMapLike,
  isSetLike,
} from "./validate-merge-preprocess.js";

/** Documented alias groups for `sqlite_json_each`. */
export const JSON_EACH_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;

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

/** Ordered alias groups for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: JSON_MERGE_TABLE_ALIASES },
  { canonical: "schema", aliases: JSON_MERGE_SCHEMA_ALIASES },
  { canonical: "valueColumn", aliases: JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES },
  { canonical: "groupByColumn", aliases: JSON_GROUP_ARRAY_GROUP_BY_ALIASES },
  {
    canonical: "allowExpressions",
    aliases: JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  },
  { canonical: "conditions", aliases: JSON_MERGE_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: JSON_MERGE_WHERE_ALIASES },
  { canonical: "limit", aliases: JSON_GROUP_ARRAY_LIMIT_ALIASES },
  { canonical: "offset", aliases: JSON_GROUP_ARRAY_OFFSET_ALIASES },
] as const;

const GROUP_ARRAY_CONDITION_KEYS = [
  "conditions",
  "condition",
  "filter",
  "where",
  "whereClause",
  "where_clause",
] as const;

const GROUP_ARRAY_DIRECT_SCALAR_KEYS: ReadonlySet<string> = new Set([
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
]);

const GROUP_ARRAY_DIRECT_CONDITION_KEYS: ReadonlySet<string> = new Set([
  "conditions",
  ...JSON_MERGE_CONDITIONS_ALIASES,
]);

const hasDisallowedDirectGroupArrayContainerInputs = (
  rawVal: Record<string, unknown>,
): boolean => {
  for (const [k, v] of Object.entries(rawVal)) {
    if (v === undefined || v === null) {
      continue;
    }
    if (GROUP_ARRAY_DIRECT_SCALAR_KEYS.has(k)) {
      if (Array.isArray(v) || isSetLike(v) || isMapLike(v)) {
        return true;
      }
    } else if (GROUP_ARRAY_DIRECT_CONDITION_KEYS.has(k)) {
      if (
        isSetLike(v) ||
        isMapLike(v) ||
        (Array.isArray(v) && v.some(isMapLike))
      ) {
        return true;
      }
    }
  }
  return false;
};

const GROUP_ARRAY_OPTION_VALUE_KEYS: ReadonlySet<string> = new Set([
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
]);

const GROUP_ARRAY_ALL_OPTION_KEYS: ReadonlySet<string> = new Set([
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  "allowExpressions",
  ...JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  "limit",
  ...JSON_GROUP_ARRAY_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_ARRAY_OFFSET_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
]);

const WHERE_SHORT_GUARD_KEYS = new Set(["operator", "op", "val"]);

const hasDeepDirtyOrProto = (val: unknown): boolean => {
  if (hasDirtyContainer(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    return val.some(hasDeepDirtyOrProto);
  }
  if (typeof val === "object" && val !== null && isPlainZeroArgObject(val)) {
    if (
      Object.getOwnPropertySymbols(val).length > 0 ||
      Object.hasOwn(val, "__proto__")
    ) {
      return true;
    }
    return Object.values(val).some(hasDeepDirtyOrProto);
  }
  return false;
};

const normalizeConditionPolymorphismSafe = (
  target: Record<string, unknown>,
  isCodeMode: boolean,
): void => {
  const rawCondArr = target["conditions"];
  const rawCondMap: unknown = Array.isArray(rawCondArr)
    ? Reflect.get(rawCondArr, "_rawConditionMap")
    : undefined;

  if (typeof target["conditions"] === "string") {
    try {
      const parsed: unknown = JSON.parse(target["conditions"]);
      if (!Array.isArray(parsed) && !isRecord(parsed)) {
        applyConditionPolymorphism(target);
      }
    } catch {
      applyConditionPolymorphism(target);
    }
  } else if (
    target["whereClause"] !== undefined &&
    typeof target["whereClause"] !== "string" &&
    (isCodeMode ||
      Array.isArray(target["whereClause"]) ||
      isPlainRecord(target["whereClause"]))
  ) {
    applyConditionPolymorphism(target);
  }

  if (
    rawCondMap !== undefined &&
    Array.isArray(target["conditions"]) &&
    !Object.hasOwn(target["conditions"], "_rawConditionMap")
  ) {
    Object.defineProperty(target["conditions"], "_rawConditionMap", {
      value: rawCondMap,
      enumerable: false,
    });
  }
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_each`.
 * Wraps `preprocessJsonInspectInput`, supports option-conditions unpacking in
 * Code Mode when `column` is omitted, and handles SQL string `conditions` /
 * array `whereClause`.
 */
export const preprocessJsonEachInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (!isCodeMode && hasDisallowedDirectJsonContainerInputs(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const pre = preprocessJsonInspectInput(rawVal, isCodeMode);
  if (typeof pre === "symbol" || !isRecord(pre)) {
    return pre;
  }
  if (
    isCodeMode &&
    pre["column"] === undefined &&
    isPlainRecord(pre["conditions"])
  ) {
    const resolved = resolveConditionsPolymorphism(pre);
    if (
      isRecord(resolved) &&
      resolved["conditions"] === undefined &&
      Object.keys(resolved).length > 0
    ) {
      return preprocessJsonInspectInput(resolved, isCodeMode);
    }
  }
  normalizeConditionPolymorphismSafe(pre, isCodeMode);
  return pre;
};

const isGroupArrayOptionConditions = (
  condObj: Record<string, unknown>,
): boolean => {
  const keys = Object.keys(condObj);
  if (keys.length === 0) {
    return false;
  }
  if (keys.some((k) => WHERE_SHORT_GUARD_KEYS.has(k))) {
    return false;
  }
  return (
    keys.some((k) => GROUP_ARRAY_OPTION_VALUE_KEYS.has(k)) &&
    keys.every((k) => GROUP_ARRAY_ALL_OPTION_KEYS.has(k))
  );
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_group_array`.
 * Normalizes aliases, clean 1-element string containers, `schema`+`table`,
 * polymorphic `conditions`/`whereClause`, and (in Code Mode) Maps, swapped
 * `(schema, main|temp)` pairs, and option-conditions while rejecting dirty
 * containers, Symbols, and own `__proto__`.
 */
export const preprocessJsonGroupArrayInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractSafeTopLevelRecord(
    rawVal,
    isCodeMode ? ["table", "tableName"] : [],
    isCodeMode,
  );
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const v of Object.values(safe)) {
    if (v !== undefined && hasDeepDirtyOrProto(v)) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!isCodeMode && hasDisallowedDirectGroupArrayContainerInputs(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const condKey of GROUP_ARRAY_CONDITION_KEYS) {
    if (!Object.hasOwn(safe, condKey)) {
      continue;
    }
    const condVal = safe[condKey];
    if (condVal === undefined || condVal === null) {
      continue;
    }
    if (Array.isArray(condVal)) {
      const rawMap: unknown = Reflect.get(condVal, "_rawConditionMap");
      const mapped = isCodeMode
        ? condVal.map(normalizeCleanMapCondition)
        : condVal;
      if (rawMap !== undefined) {
        Object.defineProperty(mapped, "_rawConditionMap", {
          value: rawMap,
          enumerable: false,
        });
      }
      safe[condKey] = mapped;
    } else if (isCodeMode) {
      safe[condKey] = normalizeCleanMapCondition(condVal);
    }
  }

  promoteAliasGroups(safe, JSON_GROUP_ARRAY_ALIAS_GROUPS);

  if (
    isCodeMode &&
    safe["valueColumn"] === undefined &&
    isPlainRecord(safe["conditions"]) &&
    isGroupArrayOptionConditions(safe["conditions"])
  ) {
    const condObj = safe["conditions"];
    Reflect.deleteProperty(safe, "conditions");
    for (const [k, v] of Object.entries(condObj)) {
      if (safe[k] === undefined) {
        safe[k] = v;
      }
    }
    promoteAliasGroups(safe, JSON_GROUP_ARRAY_ALIAS_GROUPS);
  }

  for (const strKey of [
    "schema",
    "table",
    "valueColumn",
    "groupByColumn",
    "whereClause",
  ] as const) {
    const raw = safe[strKey];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string") {
      const unwrapped = coerceNullableStringPreservingBlank(raw);
      if (typeof unwrapped === "symbol") {
        return INVALID_JSON_CORE_INPUT;
      }
      safe[strKey] = unwrapped;
      continue;
    }
    if (isCodeMode) {
      const items = unwrapCleanListContainer(raw);
      if (typeof items === "symbol") {
        return INVALID_JSON_CORE_INPUT;
      }
      if (items !== undefined) {
        if (items.length === 1 && typeof items[0] === "string") {
          safe[strKey] = items[0];
        } else if (
          !(strKey === "whereClause" && items.some((i) => isPlainRecord(i)))
        ) {
          // Leave non-string or multi-element identifier containers untouched for Zod rejection
          safe[strKey] = raw;
        }
      }
    }
  }

  if (
    typeof safe["schema"] === "string" &&
    safe["schema"].trim() !== "" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, isCodeMode);
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  for (const nullableKey of [
    "groupByColumn",
    "conditions",
    "whereClause",
    "allowExpressions",
    "limit",
    "offset",
  ] as const) {
    if (safe[nullableKey] === null || safe[nullableKey] === undefined) {
      Reflect.deleteProperty(safe, nullableKey);
    }
  }

  normalizeConditionPolymorphismSafe(safe, isCodeMode);

  if (
    safe["allowExpressions"] !== undefined &&
    typeof safe["allowExpressions"] === "object"
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  for (const intKey of ["limit", "offset"] as const) {
    const v = safe[intKey];
    if (v !== undefined && (typeof v === "object" || typeof v === "boolean")) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  return safe;
};
