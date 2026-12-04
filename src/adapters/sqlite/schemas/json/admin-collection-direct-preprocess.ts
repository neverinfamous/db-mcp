/**
 * Direct MCP Input Preprocessing & Dirty-Input Guards for
 * `sqlite_json_analyze_schema` and `sqlite_create_json_collection`.
 *
 * [BOUNDARY] Cycle-free companion module (zero imports from `tools/`,
 * `codemode/`, or `admin-collection-preprocess.ts`). Enforces deterministic
 * literal Direct MCP input hygiene (`allowSwappedMainTemp = false`), canonical
 * key precedence (preserving blank canonical overrides), and strict
 * container/prototype/cycle checks without Code Mode coercions or Symbol leaks.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  hasDirtyCoreDirectValue,
  hasForbiddenCoreOwnKeys,
} from "../core/queries-direct-preprocess.js";
import {
  ANALYZE_COLUMN_ALIASES,
  ANALYZE_SAMPLE_SIZE_ALIASES,
  ANALYZE_SCHEMA_ALIASES,
  ANALYZE_TABLE_ALIASES,
  COLLECTION_DATA_COL_ALIASES,
  COLLECTION_ID_COL_ALIASES,
  COLLECTION_INDEXES_ALIASES,
  COLLECTION_SCHEMA_ALIASES,
  COLLECTION_TABLE_ALIASES,
  COLLECTION_TIMESTAMPS_ALIASES,
} from "./admin-collection-aliases.js";
import {
  defineDirectProp,
  extractTopLevelDirectRecord,
  foldDirectSchemaIntoTable,
  hasSparseArrayDeep,
  promoteAliasGroupCanonicalWins,
  validateDirectScalarAndUnknownKeys,
} from "./core-direct-guards.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

const ANALYZE_NULLABLE_KEYS = new Set<string>([
  "table",
  ...ANALYZE_TABLE_ALIASES,
  "schema",
  ...ANALYZE_SCHEMA_ALIASES,
  "column",
  ...ANALYZE_COLUMN_ALIASES,
  "sampleSize",
  ...ANALYZE_SAMPLE_SIZE_ALIASES,
]);

const ANALYZE_CANONICAL_KEYS = new Set<string>([
  "table",
  "schema",
  "column",
  "sampleSize",
]);

const CREATE_COLLECTION_NULLABLE_KEYS = new Set<string>([
  "tableName",
  ...COLLECTION_TABLE_ALIASES,
  "schema",
  ...COLLECTION_SCHEMA_ALIASES,
  "idColumn",
  ...COLLECTION_ID_COL_ALIASES,
  "dataColumn",
  ...COLLECTION_DATA_COL_ALIASES,
  "timestamps",
  ...COLLECTION_TIMESTAMPS_ALIASES,
  "indexes",
  ...COLLECTION_INDEXES_ALIASES,
]);

const CREATE_COLLECTION_CANONICAL_KEYS = new Set<string>([
  "tableName",
  "schema",
  "idColumn",
  "dataColumn",
  "timestamps",
  "indexes",
]);

/** Shield raw `Symbol` values on typed Zod slots so Zod never leaks `"received symbol"`. */
export const shieldSymbolInput = (val: unknown): unknown =>
  typeof val === "symbol" ? NaN : val;

/** Shield raw `Symbol` values and `Symbol` array items for index list validation. */
export const shieldSymbolArrayOrSelf = (val: unknown): unknown => {
  if (typeof val === "symbol") {
    return NaN;
  }
  if (!Array.isArray(val)) {
    return val;
  }
  const items: readonly unknown[] = val;
  return items.map((item) => (typeof item === "symbol" ? NaN : item));
};

/**
 * Direct MCP registration preprocessor for `indexes` (`CreateJsonCollectionSchema`).
 * Preserves non-array types for native Zod type errors and rejects dirty/sparse
 * arrays or items with non-plain prototypes/forbidden own keys without emitting
 * a `Symbol` (`"received symbol"`) or letting `z.object` strip non-enumerable keys.
 */
export const coerceDirectRegCollectionIndexes = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "symbol") {
    return false;
  }
  if (!Array.isArray(val)) {
    return val;
  }
  if (
    hasExtraContainerProperties(val, true) ||
    hasSparseArrayDeep(val, new WeakSet())
  ) {
    return false;
  }
  for (const item of val) {
    if (typeof item === "symbol") {
      return false;
    }
    if (typeof item === "object" && item !== null) {
      if (
        !isPlainZeroArgObject(item) ||
        !isRecord(item) ||
        hasForbiddenCoreOwnKeys(item) ||
        Object.values(item).some((v) => typeof v === "symbol")
      ) {
        return false;
      }
    }
  }
  return val;
};

/** Direct MCP preprocessor for `sqlite_json_analyze_schema`. */
export const preprocessAnalyzeJsonSchemaDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = extractTopLevelDirectRecord(rawVal, ANALYZE_NULLABLE_KEYS);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "table", ANALYZE_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", ANALYZE_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "column", ANALYZE_COLUMN_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "sampleSize",
    ANALYZE_SAMPLE_SIZE_ALIASES,
  );

  for (const scalarKey of ["table", "schema", "column", "sampleSize"] as const) {
    if (Array.isArray(safe[scalarKey])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["table", "schema", "column", "sampleSize"],
      ANALYZE_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (Object.hasOwn(safe, "sampleSize")) {
    const sampleVal = safe["sampleSize"];
    if (
      typeof sampleVal === "object" ||
      typeof sampleVal === "boolean" ||
      typeof sampleVal === "bigint"
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (typeof sampleVal === "number" && Object.is(sampleVal, -0)) {
      defineDirectProp(safe, "sampleSize", 0);
    }
  }

  foldDirectSchemaIntoTable(safe);
  return safe;
};

const sanitizeDirectCollectionIndexesSlot = (
  safe: Record<string, unknown>,
): boolean => {
  if (!Object.hasOwn(safe, "indexes")) {
    return true;
  }
  const rawIndexes = safe["indexes"];
  if (!Array.isArray(rawIndexes)) {
    if (
      hasDirtyCoreDirectValue(rawIndexes, new WeakSet([safe]), false) ||
      hasSparseArrayDeep(rawIndexes, new WeakSet())
    ) {
      return false;
    }
    return true;
  }
  if (
    hasExtraContainerProperties(rawIndexes, true) ||
    hasSparseArrayDeep(rawIndexes, new WeakSet([safe]))
  ) {
    return false;
  }

  const seen = new WeakSet([safe, rawIndexes]);
  const cleanIndexes: unknown[] = [];
  for (const item of rawIndexes) {
    if (
      item === null ||
      typeof item === "string" ||
      typeof item === "number" ||
      typeof item === "boolean"
    ) {
      cleanIndexes.push(item);
      continue;
    }
    if (
      !isPlainZeroArgObject(item) ||
      !isRecord(item) ||
      hasForbiddenCoreOwnKeys(item) ||
      seen.has(item)
    ) {
      return false;
    }
    seen.add(item);
    const cleanItem: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(item)) {
      if (
        hasDirtyCoreDirectValue(v, seen, false) ||
        hasSparseArrayDeep(v, new WeakSet())
      ) {
        return false;
      }
      if (v === undefined || (v === null && k === "name")) {
        continue;
      }
      defineDirectProp(cleanItem, k, v);
    }
    seen.delete(item);
    cleanIndexes.push(cleanItem);
  }
  defineDirectProp(safe, "indexes", cleanIndexes);
  return true;
};

/** Direct MCP preprocessor for `sqlite_create_json_collection`. */
export const preprocessCreateJsonCollectionDirectInput = (
  rawVal: unknown,
): unknown => {
  const safe = extractTopLevelDirectRecord(
    rawVal,
    CREATE_COLLECTION_NULLABLE_KEYS,
  );
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  promoteAliasGroupCanonicalWins(safe, "tableName", COLLECTION_TABLE_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "schema", COLLECTION_SCHEMA_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "idColumn", COLLECTION_ID_COL_ALIASES);
  promoteAliasGroupCanonicalWins(safe, "dataColumn", COLLECTION_DATA_COL_ALIASES);
  promoteAliasGroupCanonicalWins(
    safe,
    "timestamps",
    COLLECTION_TIMESTAMPS_ALIASES,
  );
  promoteAliasGroupCanonicalWins(safe, "indexes", COLLECTION_INDEXES_ALIASES);

  for (const scalarKey of [
    "tableName",
    "schema",
    "idColumn",
    "dataColumn",
    "timestamps",
  ] as const) {
    if (Array.isArray(safe[scalarKey])) {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (
    !validateDirectScalarAndUnknownKeys(
      safe,
      ["tableName", "schema", "idColumn", "dataColumn", "timestamps"],
      CREATE_COLLECTION_CANONICAL_KEYS,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (Object.hasOwn(safe, "timestamps")) {
    const tsVal = safe["timestamps"];
    if (typeof tsVal === "object" || typeof tsVal === "bigint") {
      return INVALID_JSON_CORE_INPUT;
    }
  }

  if (!sanitizeDirectCollectionIndexesSlot(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};
