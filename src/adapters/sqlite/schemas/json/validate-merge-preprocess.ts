/**
 * JSON Validate-Path & Merge Input Preprocessing
 *
 * Isolates non-plain-object guards, container checks, null/blank field
 * normalization, and alias resolution so exported MCP registration schemas
 * (`JsonValidatePathSchema`, `JsonMergeSchema`) remain pure `.strict()`
 * `ZodObject` definitions while handler validation schemas enforce full strictness.
 */

import {
  applyConditionPolymorphism,
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isSetOrMap,
} from "../../../../codemode/normalization/primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedValueObject } from "../core/convenience-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceOptionalExpectedVersion,
  coerceRowRecord,
  copySafePlainRecord,
  extractSafeMapRecord,
} from "../core/upsert-and-batch-coercion.js";
import { INVALID_JSON_CORE_INPUT } from "./core-preprocess.js";

/** Documented aliases mapped into canonical `path` for `sqlite_json_validate_path`. */
export const JSON_VALIDATE_PATH_ALIASES = [
  "jsonPath", "json_path", "paths", "selectPath", "select_path",
  "targetPath", "target_path", "objectPath", "object_path",
  "arrayPath", "array_path", "expr", "expression",
] as const;

/** Table aliases mapped into canonical `table` for `sqlite_json_merge`. */
export const JSON_MERGE_TABLE_ALIASES = [
  "tableName", "table_name", "name", "tbl",
  "collection", "collectionName", "collection_name",
] as const;

/** Schema aliases mapped into canonical `schema` for `sqlite_json_merge`. */
export const JSON_MERGE_SCHEMA_ALIASES = ["database", "db", "alias"] as const;

/** Column aliases mapped into canonical `column` for `sqlite_json_merge`. */
export const JSON_MERGE_COLUMN_ALIASES = [
  "columnName", "column_name", "col", "field",
  "jsonColumn", "json_column", "dataColumn", "data_column",
] as const;

/** Merge payload aliases mapped into canonical `mergeData` for `sqlite_json_merge`. */
export const JSON_MERGE_DATA_ALIASES = [
  "merge_data", "data", "patch", "value", "values",
  "object", "json", "doc", "document",
] as const;

/** Condition aliases mapped into canonical `conditions` for `sqlite_json_merge`. */
export const JSON_MERGE_CONDITIONS_ALIASES = ["condition", "filter"] as const;

/** Raw WHERE clause aliases mapped into canonical `whereClause` for `sqlite_json_merge`. */
export const JSON_MERGE_WHERE_ALIASES = ["where", "where_clause"] as const;

/** Optimistic concurrency aliases mapped into canonical `expectedVersion` for `sqlite_json_merge`. */
export const JSON_MERGE_VERSION_ALIASES = ["version", "expected_version"] as const;

/** Deep-merge flag aliases mapped into canonical `deep` for `sqlite_json_merge`. */
export const JSON_MERGE_DEEP_ALIASES = ["deepMerge", "deep_merge", "recursive"] as const;

export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set ||
    Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

export const isMapLike = (val: unknown): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map ||
    Object.prototype.toString.call(val) === "[object Map]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/**
 * Move aliases into `canonical`, preserving `null`-free canonical precedence.
 * Always deletes every consumed alias key so `.strict()` schemas never see stray keys.
 */
export const moveAliasesIntoCanonical = (
  target: Record<string, unknown>,
  canonical: string,
  aliases: readonly string[],
): void => {
  for (const alias of aliases) {
    if (!Object.hasOwn(target, alias)) {
      continue;
    }
    const aliasVal = target[alias];
    Reflect.deleteProperty(target, alias);
    const current = target[canonical];
    if (
      (current === undefined || current === null) &&
      aliasVal !== undefined &&
      aliasVal !== null
    ) {
      target[canonical] = aliasVal;
    }
  }
};

/**
 * Unwrap clean single-element string Array/Set values and reject dirty containers.
 * Multi-element or non-string containers are returned as arrays for standard Zod errors.
 */
export const unwrapSingleStringContainer = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (val.length === 1 && typeof val[0] === "string") {
      return val[0];
    }
    return val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    const items = Array.from(val);
    if (items.length === 1 && typeof items[0] === "string") {
      return items[0];
    }
    return items;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  return val;
};

/** Registration preprocessor for `mergeData`: accepts plain objects, Maps, or JSON object strings (`null` -> `undefined`). */
export const coerceJsonMergeDataRegistration = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return undefined;
  }
  const coerced = coerceRowRecord(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Validation preprocessor for `mergeData`: rejects `undefined`, `null`, arrays, dirty containers, and `__proto__` keys. */
export const coerceJsonMergeDataValidation = (val: unknown): unknown => {
  if (val === undefined || val === null) {
    return val;
  }
  const coerced = coerceRowRecord(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Coerce optional `deep` flag inputs (`boolean`, `0`/`1` numbers/BigInts, `"true"`/`"false"`/`"1"`/`"0"`, blank/`null` -> `undefined`). */
export const coerceOptionalJsonMergeBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "boolean") {
    return val;
  }
  if (typeof val === "number") {
    if (val === 1) return true;
    if (val === 0) return false;
    return val;
  }
  if (typeof val === "bigint") {
    if (val === 1n) return true;
    if (val === 0n) return false;
    return val;
  }
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "true" || lower === "1") return true;
    if (lower === "false" || lower === "0") return false;
    return val;
  }
  return val;
};

export const sanitizeFilterField = (val: unknown): unknown => {
  if (
    val === undefined ||
    val === null ||
    typeof val === "string" ||
    typeof val === "number" ||
    typeof val === "boolean" ||
    typeof val === "bigint"
  ) {
    return val;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    let needsClone = false;
    for (const item of val) {
      if (isMapLike(item)) {
        needsClone = true;
        break;
      }
      if (typeof item === "object" && item !== null) {
        if (
          !isPlainZeroArgObject(item) ||
          Object.getOwnPropertySymbols(item).length > 0 ||
          Object.hasOwn(item, "__proto__")
        ) {
          return INVALID_JSON_CORE_INPUT;
        }
      }
    }
    if (!needsClone) {
      // [INVARIANT] Returning clean arrays unchanged preserves non-enumerable `_rawConditionMap`.
      return val;
    }
    const sanitizedItems: unknown[] = [];
    for (const item of val) {
      if (isMapLike(item)) {
        const mapped = extractSafeMapRecord(item);
        if (typeof mapped === "symbol") {
          return INVALID_JSON_CORE_INPUT;
        }
        sanitizedItems.push(mapped);
      } else {
        sanitizedItems.push(item);
      }
    }
    return sanitizedItems;
  }
  if (isSetOrMap(val)) {
    if (isMapLike(val)) {
      const mapped = extractSafeMapRecord(val);
      return typeof mapped === "symbol" ? INVALID_JSON_CORE_INPUT : mapped;
    }
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    return sanitizeFilterField(Array.from(val as Iterable<unknown>));
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    const safeObj = copySafePlainRecord(val);
    return typeof safeObj === "symbol" ? INVALID_JSON_CORE_INPUT : safeObj;
  }
  return INVALID_JSON_CORE_INPUT;
};

export const extractCleanTopLevelRecord = (
  rawVal: unknown,
): Record<string, unknown> | symbol => {
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const copy = copySafePlainRecord(rawVal);
  return typeof copy === "symbol" ? INVALID_JSON_CORE_INPUT : copy;
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_validate_path`.
 * Rejects non-plain top-level inputs, dirty containers, and own `__proto__`,
 * normalizes all 13 `path` aliases, unwraps clean single-element containers,
 * and idempotently trims whitespace around valid `$`-prefixed paths.
 */
export const preprocessJsonValidatePathInput = (rawVal: unknown): unknown => {
  if (typeof rawVal === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const extracted = extractCleanTopLevelRecord(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveAliasesIntoCanonical(extracted, "path", JSON_VALIDATE_PATH_ALIASES);

  if (Object.hasOwn(extracted, "path")) {
    const unwrapped = unwrapSingleStringContainer(extracted["path"]);
    if (unwrapped === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    extracted["path"] = unwrapped;
    if (
      typeof extracted["path"] === "string" &&
      extracted["path"].trim().startsWith("$")
    ) {
      extracted["path"] = extracted["path"].trim();
    }
  }

  return extracted;
};

/**
 * [BOUNDARY] Idempotent preprocessor for `sqlite_json_merge`.
 * Rejects non-plain top-level inputs, dirty containers, and own `__proto__`,
 * resolves all table/schema/column/mergeData/filter/version/deep aliases,
 * unpacks `[schema, table]` tuples, and normalizes polymorphism consistently.
 */
export const preprocessJsonMergeInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  if (typeof rawVal === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }
  const extracted = extractCleanTopLevelRecord(rawVal);
  if (typeof extracted === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveAliasesIntoCanonical(extracted, "table", JSON_MERGE_TABLE_ALIASES);
  moveAliasesIntoCanonical(extracted, "schema", JSON_MERGE_SCHEMA_ALIASES);
  moveAliasesIntoCanonical(extracted, "column", JSON_MERGE_COLUMN_ALIASES);
  moveAliasesIntoCanonical(extracted, "mergeData", JSON_MERGE_DATA_ALIASES);
  moveAliasesIntoCanonical(
    extracted,
    "conditions",
    JSON_MERGE_CONDITIONS_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "whereClause", JSON_MERGE_WHERE_ALIASES);
  moveAliasesIntoCanonical(
    extracted,
    "expectedVersion",
    JSON_MERGE_VERSION_ALIASES,
  );
  moveAliasesIntoCanonical(extracted, "deep", JSON_MERGE_DEEP_ALIASES);

  if (Object.hasOwn(extracted, "table")) {
    const rawTable = extracted["table"];
    const tableTuple = isSetLike(rawTable)
      ? hasExtraContainerProperties(rawTable, false) ||
        Object.getOwnPropertySymbols(rawTable).length > 0
        ? INVALID_JSON_CORE_INPUT
        : Array.from(rawTable)
      : rawTable;
    if (tableTuple === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    if (
      isCodeMode &&
      (extracted["schema"] === undefined || extracted["schema"] === null) &&
      Array.isArray(tableTuple) &&
      tableTuple.length === 2 &&
      typeof tableTuple[0] === "string" &&
      typeof tableTuple[1] === "string"
    ) {
      if (
        hasExtraContainerProperties(tableTuple, true) ||
        Object.getOwnPropertySymbols(tableTuple).length > 0
      ) {
        return INVALID_JSON_CORE_INPUT;
      }
      extracted["schema"] = tableTuple[0];
      extracted["table"] = tableTuple[1];
    }
  }

  for (const field of ["table", "schema", "column"] as const) {
    if (Object.hasOwn(extracted, field)) {
      const unwrapped = unwrapSingleStringContainer(extracted[field]);
      if (unwrapped === INVALID_JSON_CORE_INPUT) {
        return INVALID_JSON_CORE_INPUT;
      }
      extracted[field] = unwrapped;
    }
  }

  if (extracted["schema"] === null || extracted["schema"] === undefined) {
    delete extracted["schema"];
  }
  applySchemaToTable(extracted, isCodeMode);
  if (
    typeof extracted["schema"] === "string" &&
    typeof extracted["table"] === "string" &&
    extracted["table"].trim() !== ""
  ) {
    delete extracted["schema"];
  }

  if (Object.hasOwn(extracted, "mergeData")) {
    const coercedData = coerceJsonMergeDataValidation(extracted["mergeData"]);
    if (coercedData === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    extracted["mergeData"] = coercedData;
  }

  if (extracted["conditions"] === null) {
    delete extracted["conditions"];
  }
  if (extracted["whereClause"] === null) {
    delete extracted["whereClause"];
  }
  if (Object.hasOwn(extracted, "conditions")) {
    const sanitizedCond = sanitizeFilterField(extracted["conditions"]);
    if (sanitizedCond === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    extracted["conditions"] = sanitizedCond;
  }
  if (Object.hasOwn(extracted, "whereClause")) {
    const sanitizedWhere = sanitizeFilterField(extracted["whereClause"]);
    if (sanitizedWhere === INVALID_JSON_CORE_INPUT) {
      return INVALID_JSON_CORE_INPUT;
    }
    extracted["whereClause"] = sanitizedWhere;
  }
  applyConditionPolymorphism(extracted);

  if (Object.hasOwn(extracted, "deep")) {
    const rawDeep = extracted["deep"];
    if (
      typeof rawDeep === "object" &&
      rawDeep !== null
    ) {
      return INVALID_JSON_CORE_INPUT;
    }
    const coercedDeep = coerceOptionalJsonMergeBoolean(rawDeep);
    if (coercedDeep === undefined) {
      delete extracted["deep"];
    } else {
      extracted["deep"] = coercedDeep;
    }
  }

  if (Object.hasOwn(extracted, "expectedVersion")) {
    const rawVersion = extracted["expectedVersion"];
    if (rawVersion === null || rawVersion === undefined) {
      delete extracted["expectedVersion"];
    } else {
      const coercedVersion = coerceOptionalExpectedVersion(rawVersion);
      if (coercedVersion === INVALID_CORE_UPSERT_BATCH_INPUT) {
        return INVALID_JSON_CORE_INPUT;
      }
      extracted["expectedVersion"] = coercedVersion;
    }
  }

  return extracted;
};
