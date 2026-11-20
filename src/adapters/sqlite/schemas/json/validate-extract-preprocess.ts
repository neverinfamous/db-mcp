/**
 * Json Valid & Extract Preprocessing Helpers
 *
 * Dual-schema companion module: rejects non-plain top-level objects and dirty
 * containers (`Array`/`Set`/`Map` with extra properties, Symbols, or own
 * `__proto__`), enforces canonical precedence over aliases, unwraps clean
 * container wrappers, folds explicit `schema` qualifiers for `json_extract`,
 * and normalizes path/condition/integer inputs safely.
 */

import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  applySchemaToTable,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import {
  type AliasGroup,
  promoteAliasGroups,
  unwrapCleanListContainer,
} from "./admin-collection-coercers.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { coerceJsonConditionsValue } from "./select-query-preprocess.js";
import {
  mergeConditionStringIntoWhereClause,
  resolveConditionsPolymorphism,
} from "../../../../utils/conditions-polymorphism.js";
import { hasForbiddenCoreOwnKeys } from "../core/queries-direct-preprocess.js";
import { stripLeadingWhereSql } from "./core-direct-guards.js";

export const VALIDATE_JSON_ALIAS_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "json",
    aliases: ["data", "value", "text", "str", "input", "doc", "document"],
  },
] as const;

export const JSON_EXTRACT_ALIAS_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "table",
    aliases: [
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
    ],
  },
  {
    canonical: "schema",
    aliases: ["database", "db", "alias"],
  },
  {
    canonical: "column",
    aliases: [
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
    ],
  },
  {
    canonical: "path",
    aliases: [
      "jsonPath",
      "json_path",
      "selectPath",
      "select_path",
      "selectPaths",
      "select_paths",
      "paths",
      "expr",
      "expression",
      "targetPath",
      "target_path",
      "objectPath",
      "object_path",
      "arrayPath",
      "array_path",
    ],
  },
  {
    canonical: "conditions",
    aliases: ["condition", "filter"],
  },
  {
    canonical: "whereClause",
    aliases: ["where", "where_clause"],
  },
  {
    canonical: "limit",
    aliases: [
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      "topK",
      "top_k",
    ],
  },
  {
    canonical: "offset",
    aliases: ["skip", "pageOffset", "page_offset"],
  },
] as const;

export const extractSafeTopLevelRecord = (
  rawVal: unknown,
  singleMapKeys: readonly string[] = [],
  allowMap = true,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT => {
  if (rawVal === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (allowMap) {
    const topMap = extractSafeMapRecord(rawVal);
    if (typeof topMap === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    if (topMap !== undefined) {
      return topMap;
    }
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal)
  ) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = copySafePlainRecord(rawVal);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  if (allowMap && singleMapKeys.length > 0) {
    const keys = Object.keys(safe);
    if (keys.length === 1) {
      const onlyKey = keys[0];
      if (onlyKey !== undefined && singleMapKeys.includes(onlyKey)) {
        const innerMap = extractSafeMapRecord(safe[onlyKey]);
        if (typeof innerMap === "symbol") {
          return INVALID_JSON_CORE_INPUT;
        }
        if (innerMap !== undefined) {
          return innerMap;
        }
      }
    }
  }
  return safe;
};

/** Unwrap clean 1-element string containers (preserving `""`/`"   "` literals). */
export const coerceNullableStringPreservingBlank = (
  rawVal: unknown,
): unknown => {
  if (rawVal === undefined || rawVal === null) {
    return undefined;
  }
  if (typeof rawVal === "string") {
    const trimmed = rawVal.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (
          Array.isArray(parsed) &&
          parsed.length === 1 &&
          typeof parsed[0] === "string"
        ) {
          return parsed[0];
        }
      } catch {
        // Literal non-JSON bracketed strings remain untouched for path/SQL error paths
      }
    }
    return rawVal;
  }
  const items = unwrapCleanListContainer(rawVal);
  if (typeof items === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (items !== undefined) {
    return items.length === 1 && typeof items[0] === "string"
      ? items[0]
      : INVALID_JSON_CORE_INPUT;
  }
  return rawVal;
};

const unwrapExtractIdentifiers = (
  target: Record<string, unknown>,
  isCodeMode: boolean,
): boolean => {
  for (const key of ["schema", "table", "column"] as const) {
    let raw = target[key];
    if (raw === undefined || raw === null) {
      continue;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) {
            raw = parsed;
          }
        } catch {
          // Literal non-JSON bracketed identifier remains unchanged
        }
      }
      if (typeof raw === "string") {
        continue;
      }
    }
    const items = unwrapCleanListContainer(raw);
    if (typeof items === "symbol") {
      return false;
    }
    if (items !== undefined) {
      if (items.length === 1 && typeof items[0] === "string") {
        target[key] = items[0];
        continue;
      }
      if (
        isCodeMode &&
        key === "column" &&
        typeof target["table"] === "string" &&
        target["table"].includes(".") &&
        target["conditions"] === undefined &&
        items.length > 0 &&
        items.every((item) => isPlainZeroArgObject(item) && isRecord(item))
      ) {
        // Leave dotted-table positional condition array untouched for resolveDottedTableColumnParam
        continue;
      }
      if (
        isCodeMode &&
        key === "table" &&
        items.length === 2 &&
        typeof items[0] === "string" &&
        typeof items[1] === "string" &&
        target["schema"] === undefined
      ) {
        target["schema"] = items[0];
        target["table"] = items[1];
        continue;
      }
      return false;
    }
  }
  return true;
};

/** Trim leading/trailing whitespace only around `$` JSON paths to preserve missing-`$` errors. */
export const normalizeJsonExtractPath = (
  val: string | undefined,
): string | undefined =>
  val === undefined ? undefined : val.trim().startsWith("$") ? val.trim() : val;

/** Coerce optional conditions on registration/validation while treating `null` as omitted. */
export const coerceOptionalExtractConditions = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceJsonConditionsValue(val);

/** Preprocess `sqlite_json_valid` parameters after optional Code Mode single-arg wrapping. */
export const preprocessValidateJsonInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractSafeTopLevelRecord(rawVal, [], isCodeMode);
  if (typeof safe === "symbol" || !isRecord(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }
  promoteAliasGroups(safe, VALIDATE_JSON_ALIAS_GROUPS);
  // Omit explicit `{ json: undefined }` so missing-parameter guards treat both shapes uniformly
  if (Object.hasOwn(safe, "json") && safe["json"] === undefined) {
    Reflect.deleteProperty(safe, "json");
  }
  return safe;
};

/** Preprocess `sqlite_json_extract` parameters before attached-DB/dotted-column resolution. */
export const preprocessJsonExtractInput = (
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

  promoteAliasGroups(safe, JSON_EXTRACT_ALIAS_GROUPS);

  if (!unwrapExtractIdentifiers(safe, isCodeMode)) {
    return INVALID_JSON_CORE_INPUT;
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
    "path",
    "conditions",
    "whereClause",
    "limit",
    "offset",
  ] as const) {
    if (safe[nullableKey] === null || safe[nullableKey] === undefined) {
      Reflect.deleteProperty(safe, nullableKey);
    }
  }

  if (safe["path"] !== undefined) {
    const unwrappedPath = coerceNullableStringPreservingBlank(safe["path"]);
    if (typeof unwrappedPath === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["path"] = unwrappedPath;
  }

  if (safe["whereClause"] !== undefined) {
    const unwrappedWhere = coerceNullableStringPreservingBlank(
      safe["whereClause"],
    );
    if (typeof unwrappedWhere === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    safe["whereClause"] = unwrappedWhere;
  }

  mergeConditionStringIntoWhereClause(safe);
  if (typeof safe["whereClause"] === "string") {
    safe["whereClause"] = stripLeadingWhereSql(safe["whereClause"]);
  }

  return safe;
};

const INSPECT_CONDITION_KEYS = ["conditions", "condition", "filter"] as const;
const INSPECT_PATH_KEYS = [
  "path", "jsonPath", "json_path", "selectPath", "select_path",
  "selectPaths", "select_paths", "paths", "expr", "expression",
  "targetPath", "target_path", "objectPath", "object_path",
  "arrayPath", "array_path",
] as const;

export const isPlainRecord = isPlainZeroArgObject;

export function hasDirtyContainer(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (typeof val !== "object" || val === null) return false;
  if (seen.has(val)) return true;
  if (Object.getOwnPropertySymbols(val).length > 0) return true;
  if (Array.isArray(val)) {
    const len = val.length;
    for (const key of Object.keys(val)) {
      if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= len) return true;
    }
    seen.add(val);
    const bad = val.some((item) => hasDirtyContainer(item, seen));
    seen.delete(val);
    return bad;
  }
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Set || tag === "[object Set]") {
    if (Object.keys(val).length > 0) return true;
    seen.add(val);
    for (const item of val as Set<unknown>) {
      if (hasDirtyContainer(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
  } else if (val instanceof Map || tag === "[object Map]") {
    if (Object.keys(val).length > 0) return true;
    seen.add(val);
    for (const [k, v] of (val as Map<unknown, unknown>).entries()) {
      if (hasDirtyContainer(k, seen) || hasDirtyContainer(v, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
  }
  return false;
}

export function normalizeCleanMapCondition(val: unknown): unknown {
  const tag = Object.prototype.toString.call(val);
  if (val instanceof Map || tag === "[object Map]") {
    const map = val as Map<unknown, unknown>;
    const entries: [string, unknown][] = [];
    for (const [k, v] of map.entries()) {
      if (typeof k !== "string") {
        return val;
      }
      entries.push([k, v]);
    }
    return Object.fromEntries(entries);
  }
  return val;
}

/** Preprocess `sqlite_json_type` and `sqlite_json_array_length` parameters. */
export const preprocessJsonInspectInput = (
  rawVal: unknown,
  isCodeMode = true,
): unknown => {
  if (!isPlainRecord(rawVal) || hasForbiddenCoreOwnKeys(rawVal)) {
    return preprocessJsonExtractInput(rawVal, isCodeMode);
  }
  const working: Record<string, unknown> = { ...rawVal };

  for (const condKey of INSPECT_CONDITION_KEYS) {
    if (Object.prototype.hasOwnProperty.call(working, condKey)) {
      const condVal = working[condKey];
      if (condVal !== undefined && !hasDirtyContainer(condVal)) {
        const unwrappedMapCond: unknown = Array.isArray(condVal)
          ? condVal.map((item: unknown): unknown =>
              isCodeMode ? normalizeCleanMapCondition(item) : item,
            )
          : isCodeMode
            ? normalizeCleanMapCondition(condVal)
            : condVal;
        const normalized = resolveConditionsPolymorphism({ conditions: unwrappedMapCond });
        if (isRecord(normalized)) {
          if (Object.prototype.hasOwnProperty.call(normalized, "conditions")) {
            working[condKey] = normalized["conditions"];
          } else if (typeof normalized["whereClause"] === "string") {
            const condWhere = stripLeadingWhereSql(normalized["whereClause"]);
            if (condWhere.trim().length === 0) {
              working[condKey] = condWhere;
              continue;
            }
            Reflect.deleteProperty(working, condKey);
            const rawExisting =
              working["whereClause"] ?? working["where"] ?? working["where_clause"];
            if (typeof rawExisting === "string") {
              const cleanExisting = stripLeadingWhereSql(rawExisting);
              Reflect.deleteProperty(working, "where");
              Reflect.deleteProperty(working, "where_clause");
              working["whereClause"] =
                cleanExisting.trim().length === 0
                  ? cleanExisting
                  : `(${cleanExisting}) AND (${condWhere})`;
            } else if (rawExisting === undefined || rawExisting === null) {
              working["whereClause"] = condWhere;
            }
          }
        }
      }
    }
  }

  let preservedMultiArrayPath: unknown[] | undefined;
  for (const pathKey of INSPECT_PATH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(working, pathKey)) {
      continue;
    }
    const pathVal = working[pathKey];
    if (pathVal === undefined || pathVal === null) {
      continue;
    }
    if (Array.isArray(pathVal) && pathVal.length !== 1 && !hasDirtyContainer(pathVal)) {
      preservedMultiArrayPath = pathVal;
      Reflect.deleteProperty(working, pathKey);
    }
    break;
  }

  const preprocessed = preprocessJsonExtractInput(working, isCodeMode);
  if (preservedMultiArrayPath !== undefined && isRecord(preprocessed) && !Object.prototype.hasOwnProperty.call(preprocessed, "path")) {
    preprocessed["path"] = preservedMultiArrayPath;
  }
  return preprocessed;
};
