/**
 * Dual-Schema Input Preprocessing & Alias Normalization for `sqlite_upsert` and `sqlite_batch_insert`.
 *
 * Isolates non-plain-object guards, null/blank field stripping, alias
 * resolution, and swapped `(table, schema)` inspection so exported MCP
 * registration schemas remain pure `.strict()` `ZodObject` definitions.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasForbiddenCoreOwnKeys } from "./queries-direct-preprocess.js";
import { hasUnsafeCodeModeGraph } from "./queries-preprocess.js";
import {
  parseTableReference,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceBatchRows,
  coerceColumnList,
  coerceOptionalBatchRows,
  coerceOptionalColumnList,
  coerceOptionalExpectedVersion,
  coerceOptionalOnConflict,
  coerceOptionalReturning,
  coerceOptionalRowRecord,
  coerceReturning,
  coerceRowRecord,
  coerceSetToArray,
  copySafePlainRecord,
  extractSafeMapRecord,
  parseColumnListString,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";

export {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceBatchRows,
  coerceColumnList,
  coerceOptionalBatchRows,
  coerceOptionalColumnList,
  coerceOptionalExpectedVersion,
  coerceOptionalOnConflict,
  coerceOptionalReturning,
  coerceOptionalRowRecord,
  coerceReturning,
  coerceRowRecord,
  coerceSetToArray,
  parseColumnListString,
  unwrapSingleStringIdentifiers,
};

export const CORE_TABLE_ALIAS_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
] as const;

export const CORE_SCHEMA_ALIAS_KEYS = [
  "schema",
  "database",
  "db",
  "alias",
] as const;

export const UPSERT_CONFLICT_COLUMN_KEYS = [
  "conflictColumns",
  "conflict_columns",
  "conflictColumn",
  "conflict_column",
  "onConflict",
  "on_conflict",
] as const;

export const UPSERT_UPDATE_COLUMN_KEYS = [
  "updateColumns",
  "update_columns",
  "updateColumn",
  "update_column",
] as const;

export const UPSERT_VERSION_ALIAS_KEYS = [
  "expectedVersion",
  "expected_version",
  "version",
] as const;

export const UPSERT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  values: "data",
  row: "data",
  record: "data",
  item: "data",
  conflict_columns: "conflictColumns",
  conflictColumn: "conflictColumns",
  conflict_column: "conflictColumns",
  onConflict: "conflictColumns",
  on_conflict: "conflictColumns",
  update_columns: "updateColumns",
  updateColumn: "updateColumns",
  update_column: "updateColumns",
  expected_version: "expectedVersion",
  version: "expectedVersion",
};

export const BATCH_ON_CONFLICT_KEYS = [
  "onConflict",
  "on_conflict",
  "conflictAction",
  "conflict_action",
] as const;

export const BATCH_INSERT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  data: "rows",
  values: "rows",
  items: "rows",
  records: "rows",
  on_conflict: "onConflict",
  conflictAction: "onConflict",
  conflict_action: "onConflict",
};

const UPSERT_NULL_OPTIONAL_KEYS: readonly string[] = [
  ...CORE_SCHEMA_ALIAS_KEYS,
  ...UPSERT_CONFLICT_COLUMN_KEYS,
  ...UPSERT_UPDATE_COLUMN_KEYS,
  ...UPSERT_VERSION_ALIAS_KEYS,
  "tableName",
  "table_name",
  "name",
  "tbl",
  "values",
  "row",
  "record",
  "item",
  "returning",
];

const BATCH_NULL_OPTIONAL_KEYS: readonly string[] = [
  ...CORE_SCHEMA_ALIAS_KEYS,
  ...BATCH_ON_CONFLICT_KEYS,
  "tableName",
  "table_name",
  "name",
  "tbl",
  "data",
  "values",
  "items",
  "records",
  "returning",
];

const isNonEmptyString = (val: unknown): boolean =>
  typeof val === "string" && val.trim().length > 0;

const stripBlankStringsWhenSiblingExists = (
  target: Record<string, unknown>,
  groups: readonly (readonly string[])[],
): void => {
  for (const group of groups) {
    const hasNonBlankString = group.some((k) => isNonEmptyString(target[k]));
    if (!hasNonBlankString) continue;
    for (const k of group) {
      const v = target[k];
      if (
        v === null ||
        v === undefined ||
        (typeof v === "string" && v.trim() === "")
      ) {
        Reflect.deleteProperty(target, k);
      }
    }
  }
};

const stripNullAndUndefinedKeys = (
  target: Record<string, unknown>,
  keys: readonly string[],
): void => {
  for (const k of keys) {
    const v = target[k];
    if (v === null || v === undefined) {
      Reflect.deleteProperty(target, k);
    }
  }
};

// [INVARIANT]: Single-walk guard — prepareSafeObjectAndResolveAliases marks root-validated rows/data graphs so coerceCodeModeRowRecord/coerceCodeModeBatchRows skip redundant deep walks.
const verifiedCodeModeGraphs = new WeakSet();

const prepareSafeObjectAndResolveAliases = (
  rawVal: unknown,
  aliasMap: Record<string, string>,
  nullOptionalKeys: readonly string[],
  stringAliasGroups: readonly (readonly string[])[],
): Record<string, unknown> | symbol => {
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal) ||
    hasUnsafeCodeModeGraph(rawVal, new WeakSet())
  ) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  verifiedCodeModeGraphs.add(rawVal);
  const safe = copySafePlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const target = resolveAliasesMoved(safe, aliasMap);
  if (!isRecord(target)) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  const okIds = unwrapSingleStringIdentifiers(target, [
    ...CORE_TABLE_ALIAS_KEYS,
    ...CORE_SCHEMA_ALIAS_KEYS,
  ]);
  if (!okIds) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  stripBlankStringsWhenSiblingExists(target, stringAliasGroups);
  stripNullAndUndefinedKeys(target, nullOptionalKeys);
  // [INVARIANT] Fold valid string `schema` into `table` and remove `schema` so downstream sees canonical `table`.
  if (typeof target["schema"] === "string") {
    applySchemaToTable(target);
    Reflect.deleteProperty(target, "schema");
  }
  const rowsOrData = target["rows"] ?? target["data"];
  if (isPlainZeroArgObject(rowsOrData) && isRecord(rowsOrData)) {
    verifiedCodeModeGraphs.add(rowsOrData);
  } else if (
    Array.isArray(rowsOrData) &&
    (rowsOrData as unknown[]).every(
      (item) => isPlainZeroArgObject(item) && isRecord(item),
    )
  ) {
    verifiedCodeModeGraphs.add(rowsOrData);
    for (const item of rowsOrData as unknown[]) {
      if (typeof item === "object" && item !== null) {
        verifiedCodeModeGraphs.add(item);
      }
    }
  }
  return target;
};

/** Coerce Code Mode row record while rejecting unsafe graphs/forbidden keys after JSON parsing. */
export const coerceCodeModeRowRecord = (val: unknown): unknown => {
  if (
    isPlainZeroArgObject(val) &&
    isRecord(val) &&
    verifiedCodeModeGraphs.has(val)
  ) {
    return val;
  }
  const coerced = coerceRowRecord(val);
  if (
    typeof coerced === "symbol" ||
    hasUnsafeCodeModeGraph(coerced, new WeakSet())
  ) {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  return coerced;
};

/** Optional Code Mode row record wrapper (`null`/`undefined` -> `undefined`). */
export const coerceCodeModeOptionalRowRecord = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceCodeModeRowRecord(val);

/** Coerce Code Mode batch rows while rejecting unsafe graphs/forbidden keys after JSON parsing. */
export const coerceCodeModeBatchRows = (val: unknown): unknown => {
  if (
    Array.isArray(val) &&
    verifiedCodeModeGraphs.has(val)
  ) {
    return val;
  }
  const coerced = coerceBatchRows(val);
  if (typeof coerced === "symbol") {
    return INVALID_CORE_UPSERT_BATCH_INPUT;
  }
  if (Array.isArray(coerced)) {
    const seen = new WeakSet();
    for (const item of coerced as unknown[]) {
      if (typeof item === "symbol") {
        return INVALID_CORE_UPSERT_BATCH_INPUT;
      }
      if (
        typeof item === "object" &&
        item !== null &&
        verifiedCodeModeGraphs.has(item)
      ) {
        continue;
      }
      if (hasUnsafeCodeModeGraph(item, seen)) {
        return INVALID_CORE_UPSERT_BATCH_INPUT;
      }
    }
  }
  return coerced;
};

/** Optional Code Mode batch rows wrapper (`null`/`undefined` -> `undefined`). */
export const coerceCodeModeOptionalBatchRows = (val: unknown): unknown =>
  val === null || val === undefined ? undefined : coerceCodeModeBatchRows(val);

/** Preprocess raw `sqlite_upsert` arguments for `UpsertPostPreprocessSchema`. */
export const preprocessUpsertInput = (rawVal: unknown): unknown => {
  const prepared = prepareSafeObjectAndResolveAliases(
    rawVal,
    UPSERT_ALIAS_MAP,
    UPSERT_NULL_OPTIONAL_KEYS,
    [CORE_TABLE_ALIAS_KEYS, CORE_SCHEMA_ALIAS_KEYS],
  );
  if (typeof prepared === "symbol") {
    return prepared;
  }
  if (prepared["data"] === null || prepared["data"] === undefined) {
    Reflect.deleteProperty(prepared, "data");
  }
  return prepared;
};

/** Preprocess raw `sqlite_batch_insert` arguments for `BatchInsertPostPreprocessSchema`. */
export const preprocessBatchInsertInput = (rawVal: unknown): unknown => {
  const prepared = prepareSafeObjectAndResolveAliases(
    rawVal,
    BATCH_INSERT_ALIAS_MAP,
    BATCH_NULL_OPTIONAL_KEYS,
    [CORE_TABLE_ALIAS_KEYS, CORE_SCHEMA_ALIAS_KEYS, BATCH_ON_CONFLICT_KEYS],
  );
  if (typeof prepared === "symbol") {
    return prepared;
  }
  if (prepared["rows"] === null || prepared["rows"] === undefined) {
    Reflect.deleteProperty(prepared, "rows");
  }
  return prepared;
};

const extractCleanTwoStringTuple = (
  val: unknown,
): [string, string] | undefined => {
  const isArr = Array.isArray(val);
  const isSet =
    !isArr &&
    typeof val === "object" &&
    val !== null &&
    (val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]") &&
    Symbol.iterator in val &&
    typeof Reflect.get(val, Symbol.iterator) === "function";
  if (!isArr && !isSet) {
    return undefined;
  }
  if (
    hasExtraContainerProperties(val, isArr) ||
    Object.getOwnPropertySymbols(val).length > 0
  ) {
    return undefined;
  }
  const items = isArr ? val : Array.from(val as Iterable<unknown>);
  if (
    items.length === 2 &&
    typeof items[0] === "string" &&
    typeof items[1] === "string"
  ) {
    return [items[0], items[1]];
  }
  return undefined;
};

function hasPotentialTableSchemaSwap(rawVal: object): boolean {
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return true;
  }
  return (
    CORE_SCHEMA_ALIAS_KEYS.some((k) => rawVal[k] !== undefined) ||
    CORE_TABLE_ALIAS_KEYS.some((k) => {
      const v = rawVal[k];
      return typeof v === "object" && v !== null;
    })
  );
}

/**
 * Inspect raw plain-object (or clean Map) parameters for a swapped `(table, schema)` pair
 * (including 2-element `[table, schema]` tuples) against live DB schemas
 * without stripping unknown or invalid alias keys before strict schema validation.
 */
export async function resolveSwappedTableSchemaPair(
  rawVal: unknown,
  aliasMap: Record<string, string>,
  getSchemas: () => Promise<string[]>,
): Promise<unknown> {
  if (typeof rawVal !== "object" || rawVal === null) {
    return rawVal;
  }
  if (!hasPotentialTableSchemaSwap(rawVal)) {
    return rawVal;
  }
  if (
    hasForbiddenCoreOwnKeys(rawVal) ||
    hasUnsafeCodeModeGraph(rawVal, new WeakSet())
  ) {
    return rawVal;
  }
  let safe = extractSafeMapRecord(rawVal);
  if (safe === undefined) {
    if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
      return rawVal;
    }
    safe = copySafePlainRecord(rawVal);
  }
  if (typeof safe === "symbol") {
    return rawVal;
  }
  const resolved = resolveAliasesMoved(safe, aliasMap);
  if (!isRecord(resolved)) {
    return rawVal;
  }
  const copy = copySafePlainRecord(resolved);
  if (typeof copy === "symbol") {
    return rawVal;
  }
  const tuplePair =
    copy["schema"] === undefined
      ? extractCleanTwoStringTuple(copy["table"])
      : undefined;
  if (tuplePair !== undefined) {
    copy["schema"] = tuplePair[0];
    copy["table"] = tuplePair[1];
  }
  const okIds = unwrapSingleStringIdentifiers(copy, ["table", "schema"]);
  if (!okIds) {
    return rawVal;
  }
  if (typeof copy["table"] !== "string" || typeof copy["schema"] !== "string") {
    return rawVal;
  }
  const rawSchema = unquoteIdentifier(copy["schema"].trim()).trim();
  const rawTable = unquoteIdentifier(copy["table"].trim()).trim();
  if (
    rawSchema === "" ||
    rawTable === "" ||
    parseTableReference(copy["table"].trim()).schema !== undefined
  ) {
    return rawVal;
  }
  const schemas = await getSchemas().catch(() => ["main", "temp"]);
  const isSchemaValid = schemas.some(
    (s) => s.toLowerCase() === rawSchema.toLowerCase(),
  );
  const tableAsSchema = !isSchemaValid
    ? schemas.find((s) => s.toLowerCase() === rawTable.toLowerCase())
    : undefined;
  if (tableAsSchema === undefined) {
    return rawVal;
  }
  copy["table"] = copy["schema"];
  copy["schema"] = tableAsSchema;
  return copy;
}
