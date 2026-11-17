import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";
import { splitTopLevelCommaPaths } from "./core.js";
import { normalizeConditions } from "../where.js";
import { resolveConditionsPolymorphism } from "../../../../utils/conditions-polymorphism.js";

const INVALID_FILTER_PATHS_VALUE = Symbol("INVALID_FILTER_PATHS_VALUE");
const INVALID_PATHS_VALUE = Symbol("INVALID_PATHS_VALUE");

type SelectQueryAliasGroup = readonly [
  canonical: string,
  aliases: readonly string[],
];

const SHARED_SELECT_QUERY_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  [
    "table",
    [
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
    ],
  ],
  ["schema", ["database", "db", "alias"]],
  [
    "column",
    [
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
    ],
  ],
  ["conditions", ["condition", "filter"]],
  ["whereClause", ["where", "where_clause"]],
  [
    "limit",
    ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k"],
  ],
  ["offset", ["skip", "pageOffset", "page_offset"]],
];

const SELECT_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  ...SHARED_SELECT_QUERY_ALIAS_GROUPS,
  [
    "paths",
    [
      "path",
      "selectPaths",
      "select_paths",
      "selectPath",
      "select_path",
      "jsonPath",
      "json_path",
      "jsonPaths",
      "json_paths",
      "keys",
    ],
  ],
];

const QUERY_ALIAS_GROUPS: readonly SelectQueryAliasGroup[] = [
  ...SHARED_SELECT_QUERY_ALIAS_GROUPS,
  ["filterPaths", ["filters", "filter_paths"]],
  [
    "selectPaths",
    [
      "paths",
      "path",
      "selectPath",
      "select_path",
      "select_paths",
      "jsonPath",
      "json_path",
      "jsonPaths",
      "json_paths",
      "keys",
    ],
  ],
];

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

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  if (isDisallowedValueObject(val)) {
    return false;
  }
  const proto: unknown = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function copyOwnStringProperties(
  raw: Record<string, unknown>,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  if (Object.getOwnPropertySymbols(raw).length > 0) {
    return INVALID_JSON_CORE_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function extractSafeTopLevelRecord(
  raw: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  if (!isPlainRecord(raw)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return copyOwnStringProperties(raw);
}

function moveAliasGroups(
  target: Record<string, unknown>,
  groups: readonly SelectQueryAliasGroup[],
): Record<string, unknown> {
  const entries = new Map<string, unknown>(Object.entries(target));
  for (const [canonical, aliases] of groups) {
    let current = entries.get(canonical);
    for (const alias of aliases) {
      if (!entries.has(alias)) {
        continue;
      }
      const aliasValue = entries.get(alias);
      if (
        (current === undefined || current === null) &&
        aliasValue !== undefined &&
        aliasValue !== null
      ) {
        entries.set(canonical, aliasValue);
        current = aliasValue;
      }
      entries.delete(alias);
    }

    if (entries.has(canonical) && (current === undefined || current === null)) {
      entries.delete(canonical);
    }
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of entries.entries()) {
    Object.defineProperty(out, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

function unwrapSingleStringArrayFields(
  target: Record<string, unknown>,
  fields: readonly string[],
): void {
  const entries = new Map<string, unknown>(Object.entries(target));
  for (const field of fields) {
    const val = entries.get(field);
    if (Array.isArray(val) && val.length === 1 && typeof val[0] === "string") {
      Object.defineProperty(target, field, {
        value: val[0],
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
}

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
      if (Array.isArray(parsed)) {
        return normalizeConditions(parsed);
      }
      if (isPlainRecord(parsed)) {
        const resolved = resolveConditionsPolymorphism({ conditions: parsed });
        if (isPlainRecord(resolved)) {
          return normalizeConditions(Reflect.get(resolved, "conditions"));
        }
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
    const resolved = resolveConditionsPolymorphism({ conditions: val });
    if (isPlainRecord(resolved)) {
      return normalizeConditions(Reflect.get(resolved, "conditions"));
    }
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
    const out: Record<string, unknown> = {};
    for (const [k, v] of val.entries()) {
      if (typeof k !== "string") {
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
    const copied = copyOwnStringProperties(val);
    return copied === INVALID_JSON_CORE_INPUT
      ? INVALID_FILTER_PATHS_VALUE
      : copied;
  }
  return INVALID_FILTER_PATHS_VALUE;
}

function applyTopLevelConditionPolymorphism(
  target: Record<string, unknown>,
): Record<string, unknown> {
  if (!Object.prototype.hasOwnProperty.call(target, "conditions")) {
    return target;
  }
  const condVal = Reflect.get(target, "conditions");
  if (isSetLike(condVal)) {
    Object.defineProperty(target, "conditions", {
      value: Array.from(condVal.values()),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    return target;
  }
  if (isDisallowedValueObject(condVal)) {
    return target;
  }
  const resolved = resolveConditionsPolymorphism(target);
  return isPlainRecord(resolved) ? resolved : target;
}

/**
 * Preprocess `sqlite_json_select` arguments into canonical keys before table/column resolution.
 */
export function preprocessJsonSelectInput(
  rawParams: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  const safe = extractSafeTopLevelRecord(rawParams);
  if (safe === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const normalized = moveAliasGroups(safe, SELECT_ALIAS_GROUPS);
  unwrapSingleStringArrayFields(normalized, ["table", "column", "schema"]);
  return applyTopLevelConditionPolymorphism(normalized);
}

/**
 * Preprocess `sqlite_json_query` arguments into canonical keys before table/column resolution.
 */
export function preprocessJsonQueryInput(
  rawParams: unknown,
): Record<string, unknown> | typeof INVALID_JSON_CORE_INPUT {
  const safe = extractSafeTopLevelRecord(rawParams);
  if (safe === INVALID_JSON_CORE_INPUT) {
    return INVALID_JSON_CORE_INPUT;
  }
  const normalized = moveAliasGroups(safe, QUERY_ALIAS_GROUPS);
  unwrapSingleStringArrayFields(normalized, ["table", "column", "schema"]);
  return applyTopLevelConditionPolymorphism(normalized);
}
