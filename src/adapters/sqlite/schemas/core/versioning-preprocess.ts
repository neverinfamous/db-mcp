/**
 * Core Versioning Enable Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_enable_versioning`: rejects non-plain
 * objects and dirty containers, resolves camelCase/snake_case `table` and `schema`
 * aliases, unpacks `[schema, table]` tuples and single-item array/Set containers,
 * and folds explicit `schema` qualifiers into `table`.
 */

import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  moveAliasGroupsIntoCanonical,
} from "./convenience-preprocess.js";
import {
  applySchemaToTable,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";

/** Alias mapping for `sqlite_enable_versioning`. */
export const ENABLE_VERSIONING_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const ENABLE_VERSIONING_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
];

/** Preprocess raw `sqlite_enable_versioning` parameters for `EnableVersioningPostPreprocessSchema`. */
export const preprocessEnableVersioningInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, ENABLE_VERSIONING_ALIAS_GROUPS);

  if (isDisallowedValueObject(safe["table"])) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const unpackedTable = coerceSetToArray(safe["table"]);
  if (
    safe["schema"] === undefined &&
    Array.isArray(unpackedTable) &&
    unpackedTable.length === 2 &&
    typeof unpackedTable[0] === "string" &&
    typeof unpackedTable[1] === "string"
  ) {
    safe["schema"] = unpackedTable[0];
    safe["table"] = unpackedTable[1];
  }

  for (const key of ["table", "schema"] as const) {
    if (key in safe) {
      if (safe[key] === null || safe[key] === undefined) {
        Reflect.deleteProperty(safe, key);
        continue;
      }
      if (isDisallowedValueObject(safe[key])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      if (!unwrapSingleStringIdentifiers(safe, [key])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
    }
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  return safe;
};
