/**
 * JSON Group Object Preprocessing Helpers
 *
 * Implements clean container guards, own-`__proto__`/Symbol checks, alias
 * promotion, generic `column`/`col`/`field` disambiguation, `schema`+`table`
 * folding, condition/whereClause polymorphism, and scalar coercion for
 * `sqlite_json_group_object`.
 */

import {
  applyConditionPolymorphism,
  mergeConditionStringIntoWhereClause,
} from "../../../../utils/conditions-polymorphism.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_CORE_OWN_KEYS,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import {
  coerceCreateCollectionBoolean,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import {
  hasSparseArrayDeep,
  stripLeadingWhereSql,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { preprocessJsonGroupObjectDirectInput } from "./group-object-direct-preprocess.js";
import {
  GROUP_OBJECT_ALL_OPTION_KEYS,
  GROUP_OBJECT_CONDITION_KEYS,
  GROUP_OBJECT_OPTIONAL_NULLABLE_FIELDS,
  GROUP_OBJECT_SINGLE_STRING_FIELDS,
  GROUP_OBJECT_VALUE_OR_AGG_KEYS,
  JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  JSON_GROUP_OBJECT_ALIAS_GROUPS,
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
import { coerceJsonSelectQueryInt } from "./select-query-preprocess.js";
import {
  coerceNullableStringPreservingBlank,
  extractSafeTopLevelRecord,
  hasDirtyContainer,
  isPlainRecord,
  normalizeCleanMapCondition,
} from "./validate-extract-preprocess.js";
import { isMapLike, isSetLike } from "./validate-merge-preprocess.js";

export {
  JSON_GROUP_OBJECT_AGGREGATE_ALIASES,
  JSON_GROUP_OBJECT_ALIAS_GROUPS,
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
  preprocessJsonGroupObjectDirectInput,
};

const WHERE_SHORT_GUARD_KEYS = new Set(["operator", "op", "val"]);

function hasDeepDirtyOrProto(
  val: unknown,
  seen = new WeakSet(),
): boolean {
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
      if (
        (typeof k === "string" && FORBIDDEN_CORE_OWN_KEYS.has(k)) ||
        hasDeepDirtyOrProto(k, seen) ||
        hasDeepDirtyOrProto(v, seen)
      ) {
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

function promoteGroupObjectAliases(
  safe: Record<string, unknown>,
  isCodeMode: boolean,
): void {
  for (const { canonical, aliases } of JSON_GROUP_OBJECT_ALIAS_GROUPS) {
    let current = safe[canonical];
    for (const alias of aliases) {
      if (!Object.prototype.hasOwnProperty.call(safe, alias)) {
        continue;
      }
      const aliasVal = safe[alias];
      if (
        (current === undefined || current === null) &&
        aliasVal !== undefined &&
        aliasVal !== null
      ) {
        defineProp(safe, canonical, aliasVal);
        current = aliasVal;
      } else if (
        isCodeMode &&
        !hasNonBlankValue(current) &&
        hasNonBlankValue(aliasVal)
      ) {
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

function isGroupObjectOptionConditions(
  condObj: Record<string, unknown>,
): boolean {
  const keys = Object.keys(condObj);
  if (keys.length === 0) {
    return false;
  }
  if (keys.some((k) => WHERE_SHORT_GUARD_KEYS.has(k))) {
    return false;
  }
  return (
    keys.some((k) => GROUP_OBJECT_VALUE_OR_AGG_KEYS.has(k)) &&
    keys.every((k) => GROUP_OBJECT_ALL_OPTION_KEYS.has(k))
  );
}

function normalizeStringFields(
  safe: Record<string, unknown>,
  isCodeMode: boolean,
): boolean {
  for (const field of GROUP_OBJECT_SINGLE_STRING_FIELDS) {
    const raw = safe[field];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string") {
      const unwrapped = coerceNullableStringPreservingBlank(raw);
      if (typeof unwrapped === "symbol") {
        return false;
      }
      defineProp(safe, field, unwrapped);
      continue;
    }
    if (isCodeMode) {
      const items = unwrapCleanListContainer(raw);
      if (typeof items === "symbol") {
        return false;
      }
      if (items !== undefined) {
        if (items.length === 1 && typeof items[0] === "string") {
          defineProp(safe, field, items[0]);
        } else if (
          field === "table" &&
          items.length === 2 &&
          typeof items[0] === "string" &&
          typeof items[1] === "string" &&
          safe["schema"] === undefined
        ) {
          defineProp(safe, "schema", items[0]);
          defineProp(safe, "table", items[1]);
        }
      }
    }
  }
  return true;
}

function normalizeConditionPolymorphismSafe(
  target: Record<string, unknown>,
  isCodeMode: boolean,
): void {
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
}

/**
 * [INTENT] Idempotent handler-side preprocessor for `sqlite_json_group_object`:
 * - Rejects dirty containers, non-plain prototypes, Symbols, and own `__proto__`.
 * - In Code Mode (`isCodeMode = true`), unwraps Map wrappers, `[schema, table]`
 *   2-tuples, Set/Map condition containers, option-conditions, and swapped
 *   `(table, main|temp)` pairs; direct MCP (`isCodeMode = false`) keeps literal inputs.
 * - Promotes all canonical aliases, disambiguates `column`/`col`/`field`, folds
 *   `schema` + `table`, applies condition/whereClause polymorphism, and coerces scalars.
 */
export const preprocessJsonGroupObjectInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (!isCodeMode) {
    return preprocessJsonGroupObjectDirectInput(rawVal);
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  const safe = extractSafeTopLevelRecord(rawVal, ["table", "tableName"], true);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const v of Object.values(safe)) {
    if (v !== undefined && hasDeepDirtyOrProto(v)) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  for (const condKey of GROUP_OBJECT_CONDITION_KEYS) {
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
      defineProp(safe, condKey, mapped);
    } else {
      const setItems = unwrapCleanListContainer(condVal);
      defineProp(
        safe,
        condKey,
        Array.isArray(setItems) ? setItems : normalizeCleanMapCondition(condVal),
      );
    }
  }

  promoteGroupObjectAliases(safe, true);
  disambiguateGenericColumnAliases(safe);

  if (
    safe["valueColumn"] === undefined &&
    safe["aggregateFunction"] === undefined &&
    isPlainRecord(safe["conditions"]) &&
    isGroupObjectOptionConditions(safe["conditions"])
  ) {
    const condObj = safe["conditions"];
    Reflect.deleteProperty(safe, "conditions");
    for (const [k, v] of Object.entries(condObj)) {
      if (safe[k] === undefined) {
        defineProp(safe, k, v);
      }
    }
    promoteGroupObjectAliases(safe, isCodeMode);
    disambiguateGenericColumnAliases(safe);
  }

  // Strip null/undefined on optional fields; omit null on required table so missing table error triggers cleanly
  if (safe["table"] === null || safe["table"] === undefined) {
    Reflect.deleteProperty(safe, "table");
  }
  for (const field of GROUP_OBJECT_OPTIONAL_NULLABLE_FIELDS) {
    if (safe[field] === null || safe[field] === undefined) {
      Reflect.deleteProperty(safe, field);
    }
  }

  if (!normalizeStringFields(safe, isCodeMode)) {
    return INVALID_JSON_CORE_INPUT;
  }

  // Fold schema + table; only allow swapped (table, main|temp) in Code Mode.
  // Preserve blank schema so JsonGroupObjectPostPreprocessSchema reports VALIDATION_ERROR.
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

  if (typeof safe["whereClause"] === "string") {
    defineProp(safe, "whereClause", stripLeadingWhereSql(safe["whereClause"]));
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
      defineProp(safe, "conditions", stripLeadingWhereSql(safe["conditions"]));
    }
  }
  mergeConditionStringIntoWhereClause(safe);
  normalizeConditionPolymorphismSafe(safe, isCodeMode);

  if (safe["allowExpressions"] !== undefined) {
    if (typeof safe["allowExpressions"] === "object") {
      return INVALID_JSON_CORE_INPUT;
    }
    const coercedBool = coerceCreateCollectionBoolean(safe["allowExpressions"]);
    if (coercedBool === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    defineProp(safe, "allowExpressions", coercedBool);
  }

  for (const intKey of ["limit", "offset"] as const) {
    const v = safe[intKey];
    if (v !== undefined) {
      if (typeof v === "object" || typeof v === "boolean") {
        return INVALID_JSON_CORE_INPUT;
      }
      defineProp(safe, intKey, coerceJsonSelectQueryInt(v));
    }
  }

  return safe;
};
