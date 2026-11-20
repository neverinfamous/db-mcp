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
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import {
  type AliasGroup,
  promoteAliasGroups,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import {
  GROUP_ARRAY_CONDITIONS_ALIASES,
  GROUP_ARRAY_SCHEMA_ALIASES,
  GROUP_ARRAY_TABLE_ALIASES,
  GROUP_ARRAY_WHERE_ALIASES,
  JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  JSON_GROUP_ARRAY_LIMIT_ALIASES,
  JSON_GROUP_ARRAY_OFFSET_ALIASES,
  JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  preprocessJsonGroupArrayDirectInput,
} from "./aggregations-direct-preprocess.js";
import {
  hasSparseArrayDeep,
  stripLeadingWhereSql,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { preprocessJsonExtractDirectInput } from "./validate-extract-direct-preprocess.js";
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
  isMapLike,
  isSetLike,
} from "./validate-merge-preprocess.js";

/** Documented alias groups for `sqlite_json_each`. */
export const JSON_EACH_ALIAS_GROUPS = JSON_EXTRACT_ALIAS_GROUPS;

/** Direct MCP preprocessor for `sqlite_json_each`. */
export const preprocessJsonEachDirectInput = preprocessJsonExtractDirectInput;

export {
  JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  JSON_GROUP_ARRAY_LIMIT_ALIASES,
  JSON_GROUP_ARRAY_OFFSET_ALIASES,
  JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  preprocessJsonGroupArrayDirectInput,
};

/** Ordered alias groups for `sqlite_json_group_array`. */
export const JSON_GROUP_ARRAY_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: GROUP_ARRAY_TABLE_ALIASES },
  { canonical: "schema", aliases: GROUP_ARRAY_SCHEMA_ALIASES },
  { canonical: "valueColumn", aliases: JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES },
  { canonical: "groupByColumn", aliases: JSON_GROUP_ARRAY_GROUP_BY_ALIASES },
  {
    canonical: "allowExpressions",
    aliases: JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  },
  { canonical: "conditions", aliases: GROUP_ARRAY_CONDITIONS_ALIASES },
  { canonical: "whereClause", aliases: GROUP_ARRAY_WHERE_ALIASES },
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

const GROUP_ARRAY_OPTION_VALUE_KEYS: ReadonlySet<string> = new Set([
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
]);

const GROUP_ARRAY_ALL_OPTION_KEYS: ReadonlySet<string> = new Set([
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
  "limit",
  ...JSON_GROUP_ARRAY_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_ARRAY_OFFSET_ALIASES,
  "whereClause",
  ...GROUP_ARRAY_WHERE_ALIASES,
]);

const WHERE_SHORT_GUARD_KEYS = new Set(["operator", "op", "val"]);

const hasDeepDirtyOrProto = (
  val: unknown,
  seen = new WeakSet(),
): boolean => {
  if (typeof val !== "object" || val === null) {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (seen.has(val) || hasDirtyContainer(val) || hasForbiddenCoreOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasSparseArrayDeep(val)) {
      return true;
    }
    seen.add(val);
    const bad = val.some((item) => hasDeepDirtyOrProto(item, seen));
    seen.delete(val);
    return bad;
  }
  if (isSetLike(val)) {
    seen.add(val);
    for (const item of val as Iterable<unknown>) {
      if (hasDeepDirtyOrProto(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    seen.add(val);
    for (const [k, v] of val as Iterable<[unknown, unknown]>) {
      if (hasDeepDirtyOrProto(k, seen) || hasDeepDirtyOrProto(v, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val)) {
    seen.add(val);
    const bad = Object.values(val).some((child) =>
      hasDeepDirtyOrProto(child, seen),
    );
    seen.delete(val);
    return bad;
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
  if (!isCodeMode) {
    return preprocessJsonEachDirectInput(rawVal);
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasDeepDirtyOrProto(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const pre = preprocessJsonInspectInput(rawVal, true);
  if (typeof pre === "symbol" || !isRecord(pre)) {
    return pre;
  }
  if (pre["column"] === undefined && isPlainRecord(pre["conditions"])) {
    const resolved = resolveConditionsPolymorphism(pre);
    if (
      isRecord(resolved) &&
      resolved["conditions"] === undefined &&
      Object.keys(resolved).length > 0
    ) {
      return preprocessJsonInspectInput(resolved, true);
    }
  }
  normalizeConditionPolymorphismSafe(pre, true);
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
 * Delegates Direct MCP (`isCodeMode = false`) to `preprocessJsonGroupArrayDirectInput`;
 * in Code Mode (`isCodeMode = true`), normalizes aliases, clean 1-element string
 * containers, Maps, swapped `(schema, main|temp)` pairs, option-conditions, and
 * leading `WHERE` clauses while rejecting dirty/cyclic containers, Symbols, and
 * own `__proto__`/`constructor`/`prototype`.
 */
export const preprocessJsonGroupArrayInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonGroupArrayDirectInput(rawVal);
  }
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = extractSafeTopLevelRecord(
    rawVal,
    ["table", "tableName"],
    true,
  );
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const v of Object.values(safe)) {
    if (v !== undefined && hasDeepDirtyOrProto(v)) {
      return INVALID_JSON_CORE_INPUT;
    }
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
      const mapped = condVal.map(normalizeCleanMapCondition);
      if (rawMap !== undefined) {
        Object.defineProperty(mapped, "_rawConditionMap", {
          value: rawMap,
          enumerable: false,
        });
      }
      safe[condKey] = mapped;
    } else {
      safe[condKey] = normalizeCleanMapCondition(condVal);
    }
  }

  promoteAliasGroups(safe, JSON_GROUP_ARRAY_ALIAS_GROUPS);

  if (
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

  if (
    typeof safe["schema"] === "string" &&
    safe["schema"].trim() !== "" &&
    typeof safe["table"] === "string" &&
    safe["table"].trim() !== ""
  ) {
    applySchemaToTable(safe, true);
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

  if (typeof safe["whereClause"] === "string") {
    safe["whereClause"] = stripLeadingWhereSql(safe["whereClause"]);
  }
  if (typeof safe["conditions"] === "string") {
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(safe["conditions"]);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Non-JSON string in conditions is treated as SQL WHERE clause
    }
    if (!parsedIsStructured && safe["conditions"].trim().length > 0) {
      safe["conditions"] = stripLeadingWhereSql(safe["conditions"]);
    }
  }

  normalizeConditionPolymorphismSafe(safe, true);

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
