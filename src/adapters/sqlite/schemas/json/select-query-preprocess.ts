import {
  hasExtraContainerProperties,
  isRecord,
} from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { applySchemaToTable } from "../core/upsert-and-batch-coercion.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { splitTopLevelCommaPaths } from "./core.js";
import { normalizeConditions } from "../where.js";
import {
  isSetOrMap,
  resolveConditionsPolymorphism,
} from "../../../../utils/conditions-polymorphism.js";
import {
  CONDITION_CONTEXT_KEYS,
  copyOwnStringProperties,
  type DirtyContext,
  extractSafeTopLevelRecord,
  FILTER_PATH_CONTEXT_KEYS,
  hasDeepDirtyValue,
  hasDirtyObjectMeta,
  hasDisallowedDirectConditionContainer,
  hasDisallowedDirectFilterPathsContainer,
  INVALID_FILTER_PATHS_VALUE,
  INVALID_PATHS_VALUE,
  isMapLike,
  isPlainRecord,
  isSetLike,
  moveAliasGroups,
  PATH_CONTEXT_KEYS,
  QUERY_ALIAS_GROUPS,
  SELECT_ALIAS_GROUPS,
  type SelectQueryAliasGroup,
  unpackSchemaTableTuple,
  unwrapSingleStringFieldsSafe,
} from "./select-query-guards.js";

/**
 * [INTENT] Coerce nullable/string/bigint pagination bounds while strictly rejecting floats,
 * hex strings, and out-of-range integers so Zod reports structured VALIDATION_ERROR.
 */
export function coerceJsonSelectQueryInt(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "bigint") {
    if (
      val >= BigInt(Number.MIN_SAFE_INTEGER) &&
      val <= BigInt(Number.MAX_SAFE_INTEGER)
    ) {
      return Number(val);
    }
    return val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^-?\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : val;
    }
    return val;
  }
  return val;
}

/**
 * [INTENT] Convert null to undefined while preserving empty/whitespace strings so
 * WHERE clause validation still catches blank clauses.
 */
export function coerceNullableWhereString(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  return val;
}

/**
 * [INTENT] Registration-layer preprocessor for `paths` / `selectPaths` that omits null
 * and unwraps Set containers while leaving arrays and string formats valid for JSON Schema.
 */
export function coerceJsonPathsRegistration(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyValue(val, "none")) {
    return INVALID_PATHS_VALUE;
  }
  if (isSetLike(val)) {
    return Array.from(val.values());
  }
  if (Array.isArray(val) || typeof val === "string") {
    return val;
  }
  return INVALID_PATHS_VALUE;
}

function trimDollarPathItems(items: readonly unknown[]): unknown[] {
  return items.map((item) =>
    typeof item === "string" && item.trim().startsWith("$")
      ? item.trim()
      : item,
  );
}

/**
 * [INTENT] Validation-layer preprocessor that splits comma-delimited and JSON-array strings
 * into path arrays while rejecting non-string/non-array containers.
 */
export function coerceJsonPathsValidation(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyValue(val, "none")) {
    return INVALID_PATHS_VALUE;
  }
  if (isSetLike(val)) {
    return trimDollarPathItems(Array.from(val.values()));
  }
  if (Array.isArray(val)) {
    return trimDollarPathItems(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      return [];
    }
    if (trimmed.startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return trimDollarPathItems(parsed);
        }
        return INVALID_PATHS_VALUE;
      } catch {
        // Fall through to comma-separated splitting for malformed bracket strings
      }
    }
    return splitTopLevelCommaPaths(trimmed).filter((s) => s.length > 0);
  }
  return INVALID_PATHS_VALUE;
}

/**
 * [INTENT] Normalize polymorphic condition forms (arrays, single condition objects,
 * key-value filter records, JSON strings) into condition arrays for registration and validation.
 */
export function coerceJsonConditionsValue(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (hasDeepDirtyValue(val, "condition")) {
    return INVALID_FILTER_PATHS_VALUE;
  }
  if (isSetLike(val)) {
    return normalizeConditions(Array.from(val.values()));
  }
  if (isDisallowedValueObject(val)) {
    return val;
  }
  if (Array.isArray(val)) {
    return normalizeConditions(val);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      return val;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) || isPlainRecord(parsed)) {
        return normalizeConditions(parsed);
      }
      return val;
    } catch {
      return val;
    }
  }
  if (isPlainRecord(val)) {
    if (Object.getOwnPropertySymbols(val).length > 0) {
      return INVALID_FILTER_PATHS_VALUE;
    }
    return normalizeConditions(val);
  }
  return val;
}

/**
 * [INTENT] Normalize filterPaths objects, Maps, and JSON object strings safely,
 * preserving own keys such as "__proto__" for downstream JSON path validation.
 */
export function coerceJsonFilterPathsValue(val: unknown): unknown {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false) || hasDirtyObjectMeta(val)) {
      return INVALID_FILTER_PATHS_VALUE;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of val.entries()) {
      if (typeof k !== "string" || hasDeepDirtyValue(v, "filterPaths")) {
        return INVALID_FILTER_PATHS_VALUE;
      }
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed.length === 0) {
      return undefined;
    }
    if (trimmed.startsWith("{")) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (isPlainRecord(parsed)) {
          const copied = copyOwnStringProperties(parsed);
          return copied === INVALID_JSON_CORE_INPUT
            ? INVALID_FILTER_PATHS_VALUE
            : copied;
        }
      } catch {
        return val;
      }
    }
    return val;
  }
  if (isPlainRecord(val)) {
    if (hasDeepDirtyValue(val, "filterPaths")) {
      return INVALID_FILTER_PATHS_VALUE;
    }
    const copied = copyOwnStringProperties(val);
    return copied === INVALID_JSON_CORE_INPUT
      ? INVALID_FILTER_PATHS_VALUE
      : copied;
  }
  return INVALID_FILTER_PATHS_VALUE;
}

function mapEntriesToPlainRecord(
  mapVal: ReadonlyMap<unknown, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal.entries()) {
    if (typeof k === "string") {
      Object.defineProperty(out, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return out;
}

function normalizeConditionItem(item: unknown): unknown {
  return isMapLike(item) ? mapEntriesToPlainRecord(item) : item;
}

function normalizeConditionSlot(val: unknown): unknown {
  if (isSetLike(val)) {
    return Array.from(val.values(), normalizeConditionItem);
  }
  if (isMapLike(val)) {
    return mapEntriesToPlainRecord(val);
  }
  if (Array.isArray(val)) {
    const items: readonly unknown[] = val;
    return items.some(isMapLike) ? items.map(normalizeConditionItem) : val;
  }
  return val;
}

function applyDirectConditionStringPolymorphism(
  target: Record<string, unknown>,
): Record<string, unknown> {
  if (typeof target["conditions"] !== "string") {
    return target;
  }
  const rawCond = target["conditions"];
  if (rawCond.trim().length === 0) {
    return target;
  }
  try {
    const parsed: unknown = JSON.parse(rawCond);
    if (Array.isArray(parsed) || isRecord(parsed)) {
      return target;
    }
  } catch {
    // Plain SQL expression string in `conditions` flows into `whereClause`.
  }

  const existingWhere = target["whereClause"];
  if (existingWhere === undefined || existingWhere === null) {
    target["whereClause"] = rawCond;
    Reflect.deleteProperty(target, "conditions");
  } else if (typeof existingWhere === "string" && existingWhere.trim().length > 0) {
    target["whereClause"] = `(${existingWhere}) AND (${rawCond})`;
    Reflect.deleteProperty(target, "conditions");
  }
  return target;
}

function preprocessSelectOrQueryInput(
  rawParams: unknown,
  groups: readonly SelectQueryAliasGroup[],
  isQuery: boolean,
  isCodeMode: boolean,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  if (rawParams === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const safe = extractSafeTopLevelRecord(rawParams, isCodeMode);
  if (safe === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }

  for (const [k, v] of Object.entries(safe)) {
    if (v === undefined) continue;
    const ctx: DirtyContext = CONDITION_CONTEXT_KEYS.has(k)
      ? "condition"
      : isQuery && FILTER_PATH_CONTEXT_KEYS.has(k)
        ? "filterPaths"
        : "none";
    if (hasDeepDirtyValue(v, ctx)) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (!isCodeMode) {
      if (PATH_CONTEXT_KEYS.has(k) && isSetOrMap(v)) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (
        CONDITION_CONTEXT_KEYS.has(k) &&
        hasDisallowedDirectConditionContainer(v)
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
      if (
        isQuery &&
        FILTER_PATH_CONTEXT_KEYS.has(k) &&
        hasDisallowedDirectFilterPathsContainer(v)
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
    }
  }

  let normalized = moveAliasGroups(safe, groups);

  if (isCodeMode) {
    unpackSchemaTableTuple(normalized);
    if (
      !unwrapSingleStringFieldsSafe(normalized, ["table", "column", "schema"])
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (Object.prototype.hasOwnProperty.call(normalized, "conditions")) {
      normalized["conditions"] = normalizeConditionSlot(normalized["conditions"]);
    }
    if (Object.prototype.hasOwnProperty.call(normalized, "whereClause")) {
      normalized["whereClause"] = normalizeConditionSlot(
        normalized["whereClause"],
      );
    }
    const resolved = resolveConditionsPolymorphism(normalized);
    if (!isPlainRecord(resolved)) {
      return INVALID_JSON_CORE_INPUT;
    }
    normalized = resolved;
    unpackSchemaTableTuple(normalized);
    if (
      !unwrapSingleStringFieldsSafe(normalized, ["table", "column", "schema"])
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    normalized = moveAliasGroups(normalized, groups);
  } else {
    normalized = applyDirectConditionStringPolymorphism(normalized);
  }

  if (
    typeof normalized["schema"] === "string" &&
    normalized["schema"].trim() !== "" &&
    typeof normalized["table"] === "string" &&
    normalized["table"].trim() !== ""
  ) {
    applySchemaToTable(normalized, isCodeMode);
    Reflect.deleteProperty(normalized, "schema");
  } else if (
    normalized["schema"] === null ||
    normalized["schema"] === undefined
  ) {
    Reflect.deleteProperty(normalized, "schema");
  }

  return normalized;
}

/**
 * Preprocess `sqlite_json_select` arguments into canonical keys before table/column resolution.
 */
export function preprocessJsonSelectInput(
  rawParams: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  return preprocessSelectOrQueryInput(
    rawParams,
    SELECT_ALIAS_GROUPS,
    false,
    isCodeMode,
  );
}

/**
 * Preprocess `sqlite_json_query` arguments into canonical keys before table/column resolution.
 */
export function preprocessJsonQueryInput(
  rawParams: unknown,
  isCodeMode = false,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  return preprocessSelectOrQueryInput(
    rawParams,
    QUERY_ALIAS_GROUPS,
    true,
    isCodeMode,
  );
}
