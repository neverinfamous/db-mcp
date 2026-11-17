/**
 * Input Preprocessing & Alias Normalization for `sqlite_json_insert` and `sqlite_json_update`.
 *
 * Dual-schema companion module: rejects non-plain top-level objects and dirty
 * containers, resolves camelCase/snake_case aliases cleanly, unpacks
 * `[schema, table]` tuples and single-item array/Set containers, folds explicit
 * `schema` qualifiers into `table`, normalizes polymorphic filter parameters and
 * JSON paths, and validates `otherColumns` / `expectedVersion` safely.
 */

import {
  splitDottedTableColumn,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import { normalizeConditions } from "../where.js";
import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalRegistrationString,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  isUnsetOrBlank,
  resolveFilterAliasesAndSyntax,
} from "../core/convenience-preprocess.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceRowRecord,
  coerceSetToArray,
  extractSafeMapRecord,
  unwrapSingleStringIdentifiers,
} from "../core/upsert-and-batch-coercion.js";

/** Sentinel emitted when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_JSON_CORE_INPUT = Symbol.for(
  "db-mcp.invalid-json-core-input",
);

const SHARED_TABLE_COLUMN_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  collection: "table",
  collectionName: "table",
  collection_name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  jsonColumn: "column",
  json_column: "column",
  dataColumn: "column",
  data_column: "column",
};

/** Alias mapping for `sqlite_json_insert`. */
export const JSON_INSERT_ALIAS_MAP: Record<string, string> = {
  ...SHARED_TABLE_COLUMN_ALIAS_MAP,
  value: "data",
  json: "data",
  document: "data",
  doc: "data",
  other_columns: "otherColumns",
  additionalColumns: "otherColumns",
  additional_columns: "otherColumns",
  extraColumns: "otherColumns",
  extra_columns: "otherColumns",
};

/** Alias mapping for `sqlite_json_update`. */
export const JSON_UPDATE_ALIAS_MAP: Record<string, string> = {
  ...SHARED_TABLE_COLUMN_ALIAS_MAP,
  jsonPath: "path",
  json_path: "path",
  paths: "path",
  targetPath: "path",
  target_path: "path",
  objectPath: "path",
  object_path: "path",
  arrayPath: "path",
  array_path: "path",
  newValue: "value",
  new_value: "value",
  data: "value",
  condition: "conditions",
  filter: "conditions",
  where_clause: "whereClause",
  where: "whereClause",
  expected_version: "expectedVersion",
  version: "expectedVersion",
};

const SHARED_TABLE_COLUMN_ALIAS_GROUPS: readonly AliasGroup[] = [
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
  { canonical: "schema", aliases: ["database", "db", "alias"] },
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
];

const JSON_INSERT_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...SHARED_TABLE_COLUMN_ALIAS_GROUPS,
  {
    canonical: "otherColumns",
    aliases: [
      "other_columns",
      "additionalColumns",
      "additional_columns",
      "extraColumns",
      "extra_columns",
    ],
  },
];

const JSON_UPDATE_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...SHARED_TABLE_COLUMN_ALIAS_GROUPS,
  {
    canonical: "path",
    aliases: [
      "jsonPath",
      "json_path",
      "paths",
      "targetPath",
      "target_path",
      "objectPath",
      "object_path",
      "arrayPath",
      "array_path",
    ],
  },
  { canonical: "whereClause", aliases: ["where_clause"] },
  { canonical: "expectedVersion", aliases: ["expected_version", "version"] },
];

const INSERT_VALUE_ALIASES = ["value", "json", "document", "doc"] as const;
const UPDATE_VALUE_ALIASES = ["newValue", "new_value", "data"] as const;

const isJsonRegistrationStringSentinel = (val: unknown): unknown =>
  val === INVALID_CORE_CONVENIENCE_INPUT ? INVALID_JSON_CORE_INPUT : val;

/** Registration wrapper for optional scalar string fields and single-item arrays/Sets. */
export const coerceOptionalJsonRegistrationString = (val: unknown): unknown =>
  isJsonRegistrationStringSentinel(coerceOptionalRegistrationString(val));

/** Coerce optional `otherColumns` object, Map, JSON string, null, or blank string. */
export const coerceOptionalJsonOtherColumns = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "string" && val.trim() === "") {
    return undefined;
  }
  const coerced = coerceRowRecord(val);
  return coerced === INVALID_CORE_UPSERT_BATCH_INPUT
    ? INVALID_JSON_CORE_INPUT
    : coerced;
};

/** Coerce decimal integer `expectedVersion`, rejecting non-decimal/hex/dirty object inputs. */
export const coerceOptionalJsonExpectedVersion = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (typeof val === "object" || typeof val === "boolean") {
    return INVALID_JSON_CORE_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim().replace(/^["'`]|["'`]$/g, "").trim();
    if (trimmed === "") {
      return undefined;
    }
    if (!/^-?\d+$/.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    return Number.isNaN(num) ? val : Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Registration wrapper for `sqlite_json_update.conditions` with dirty-container guard. */
export const coerceOptionalJsonRegistrationConditions = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_JSON_CORE_INPUT;
  }
  const fromMap = extractSafeMapRecord(val);
  if (fromMap !== undefined) {
    return fromMap === INVALID_CORE_UPSERT_BATCH_INPUT
      ? INVALID_JSON_CORE_INPUT
      : normalizeConditions(fromMap);
  }
  if (
    typeof val === "object" &&
    (val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]")
  ) {
    return normalizeConditions(Array.from(val as Iterable<unknown>));
  }
  return normalizeConditions(val);
};

/** Move alias keys preserving `null` when it is a legitimate JSON payload (insert `data` / update `value`). */
const moveJsonPayloadAliases = (
  target: Record<string, unknown>,
  canonical: "data" | "value",
  aliases: readonly string[],
): void => {
  for (const alias of aliases) {
    if (!(alias in target)) {
      continue;
    }
    const aliasVal = target[alias];
    Reflect.deleteProperty(target, alias);
    if (aliasVal === undefined) {
      continue;
    }
    const current = target[canonical];
    if (current === undefined || (current === null && aliasVal !== null)) {
      target[canonical] = aliasVal;
    }
  }
};

/** Move standard identifier/option aliases where `null` means unset (`undefined`). */
const moveStandardAliasGroups = (
  target: Record<string, unknown>,
  groups: readonly AliasGroup[],
): void => {
  for (const { canonical, aliases } of groups) {
    if (target[canonical] === null) {
      Reflect.deleteProperty(target, canonical);
    }
    for (const alias of aliases) {
      if (!(alias in target)) {
        continue;
      }
      const aliasVal = target[alias];
      Reflect.deleteProperty(target, alias);
      if (aliasVal === undefined || aliasVal === null) {
        continue;
      }
      const current = target[canonical];
      if (
        current === undefined ||
        (typeof current === "string" &&
          current.trim() === "" &&
          !isUnsetOrBlank(aliasVal))
      ) {
        target[canonical] = aliasVal;
      }
    }
  }
};

const normalizeTableSchemaAndColumns = (
  safe: Record<string, unknown>,
  scalarKeys: readonly string[],
  isCodeMode = false,
): boolean => {
  if (isDisallowedValueObject(safe["table"])) {
    return false;
  }
  const unpackedTable = coerceSetToArray(safe["table"]);
  if (
    isCodeMode &&
    safe["schema"] === undefined &&
    Array.isArray(unpackedTable) &&
    unpackedTable.length === 2 &&
    typeof unpackedTable[0] === "string" &&
    typeof unpackedTable[1] === "string"
  ) {
    safe["schema"] = unpackedTable[0];
    safe["table"] = unpackedTable[1];
  }

  for (const key of scalarKeys) {
    if (key in safe) {
      if (isDisallowedValueObject(safe[key])) {
        return false;
      }
      unwrapSingleStringIdentifiers(safe, [key]);
    }
  }

  if (
    isCodeMode &&
    isUnsetOrBlank(safe["table"]) &&
    typeof safe["column"] === "string"
  ) {
    const split =
      splitDottedTableColumn(safe["column"]) ??
      splitDottedTableColumn(unquoteIdentifier(safe["column"]));
    if (split !== null) {
      safe["table"] = split.table;
      safe["column"] = split.column;
    }
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe, isCodeMode);
    }
    Reflect.deleteProperty(safe, "schema");
  } else if (safe["schema"] === null || safe["schema"] === undefined) {
    Reflect.deleteProperty(safe, "schema");
  }

  return true;
};

/** Preprocess raw `sqlite_json_insert` parameters for `JsonInsertPostPreprocessSchema`. */
export const preprocessJsonInsertInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveStandardAliasGroups(safe, JSON_INSERT_ALIAS_GROUPS);
  moveJsonPayloadAliases(safe, "data", INSERT_VALUE_ALIASES);

  if (
    !normalizeTableSchemaAndColumns(
      safe,
      ["table", "schema", "column"],
      isCodeMode,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if ("data" in safe && safe["data"] === undefined) {
    Reflect.deleteProperty(safe, "data");
  }

  if ("otherColumns" in safe) {
    const coerced = coerceOptionalJsonOtherColumns(safe["otherColumns"]);
    if (typeof coerced === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    if (coerced === undefined) {
      Reflect.deleteProperty(safe, "otherColumns");
    } else {
      safe["otherColumns"] = coerced;
    }
  }

  return safe;
};

/** Preprocess raw `sqlite_json_update` parameters for `JsonUpdatePostPreprocessSchema`. */
export const preprocessJsonUpdateInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_JSON_CORE_INPUT;
  }

  moveStandardAliasGroups(safe, JSON_UPDATE_ALIAS_GROUPS);
  moveJsonPayloadAliases(safe, "value", UPDATE_VALUE_ALIASES);

  if (
    !normalizeTableSchemaAndColumns(
      safe,
      ["table", "schema", "column", "path", "whereClause"],
      isCodeMode,
    )
  ) {
    return INVALID_JSON_CORE_INPUT;
  }

  if (typeof safe["path"] === "string") {
    const trimmedPath = safe["path"].trim();
    if (trimmedPath.startsWith("$")) {
      safe["path"] = trimmedPath;
    }
  }

  if ("value" in safe && safe["value"] === undefined) {
    Reflect.deleteProperty(safe, "value");
  }

  if ("expectedVersion" in safe) {
    const coercedVer = coerceOptionalJsonExpectedVersion(
      safe["expectedVersion"],
    );
    if (typeof coercedVer === "symbol") {
      return INVALID_JSON_CORE_INPUT;
    }
    if (coercedVer === undefined) {
      Reflect.deleteProperty(safe, "expectedVersion");
    } else {
      safe["expectedVersion"] = coercedVer;
    }
  }

  if (!resolveFilterAliasesAndSyntax(safe)) {
    return INVALID_JSON_CORE_INPUT;
  }

  return safe;
};
