/**
 * Core Versioning Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_enable_versioning`,
 * `sqlite_disable_versioning`, `sqlite_check_version`, and
 * `sqlite_conditional_update`: rejects non-plain objects and dirty
 * containers, resolves camelCase/snake_case aliases, unpacks `[schema, table]`
 * tuples and single-item array/Set containers, folds explicit `schema`
 * qualifiers into `table`, and normalizes filter/rowId/data/version inputs.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalCountBoolean,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  moveAliasGroupsIntoCanonical,
  resolveFilterAliasesAndSyntax,
} from "./convenience-preprocess.js";
import { inferTableFromQualifiedColumns } from "./datetime-preprocess.js";
import {
  applySchemaToTable,
  coerceOptionalExpectedVersion,
  coerceRowRecord,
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

/** Alias mapping for `sqlite_disable_versioning`. */
export const DISABLE_VERSIONING_ALIAS_MAP: Record<string, string> = {
  ...ENABLE_VERSIONING_ALIAS_MAP,
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
};

/** Alias mapping for `sqlite_check_version`. */
export const CHECK_VERSION_ALIAS_MAP: Record<string, string> = {
  ...ENABLE_VERSIONING_ALIAS_MAP,
  condition: "conditions",
  filter: "conditions",
  where_clause: "whereClause",
  where: "whereClause",
  id: "rowId",
  row_id: "rowId",
  id_column: "idColumn",
  column: "idColumn",
  columnName: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
};

/** Alias mapping for `sqlite_conditional_update`. */
export const CONDITIONAL_UPDATE_ALIAS_MAP: Record<string, string> = {
  ...CHECK_VERSION_ALIAS_MAP,
  values: "data",
  set: "data",
  updates: "data",
  version: "expectedVersion",
  expected_version: "expectedVersion",
};

const ENABLE_VERSIONING_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
];

const DISABLE_VERSIONING_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...ENABLE_VERSIONING_ALIAS_GROUPS,
  {
    canonical: "ifExists",
    aliases: ["if_exists", "ignoreMissing", "ignore_missing"],
  },
];

const CHECK_VERSION_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...ENABLE_VERSIONING_ALIAS_GROUPS,
  { canonical: "whereClause", aliases: ["where_clause"] },
  { canonical: "rowId", aliases: ["id", "row_id"] },
  {
    canonical: "idColumn",
    aliases: ["id_column", "column", "columnName", "pk", "primaryKey"],
  },
];

const CONDITIONAL_UPDATE_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...CHECK_VERSION_ALIAS_GROUPS,
  { canonical: "data", aliases: ["values", "set", "updates"] },
  { canonical: "expectedVersion", aliases: ["expected_version", "version"] },
];

const normalizeTableAndSchema = (
  safe: Record<string, unknown>,
  extraStringKeys: readonly string[] = [],
  afterUnwrap?: (rec: Record<string, unknown>) => void,
): boolean => {
  if (isDisallowedValueObject(safe["table"])) {
    return false;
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

  for (const key of ["table", "schema", ...extraStringKeys]) {
    if (key in safe) {
      if (safe[key] === null || safe[key] === undefined) {
        Reflect.deleteProperty(safe, key);
        continue;
      }
      if (isDisallowedValueObject(safe[key])) {
        return false;
      }
      if (!unwrapSingleStringIdentifiers(safe, [key])) {
        return false;
      }
    }
  }

  afterUnwrap?.(safe);

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  return true;
};

/** Preprocess raw `sqlite_enable_versioning` parameters for `EnableVersioningPostPreprocessSchema`. */
export const preprocessEnableVersioningInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, ENABLE_VERSIONING_ALIAS_GROUPS);

  if (!normalizeTableAndSchema(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  return safe;
};

/** Preprocess raw `sqlite_disable_versioning` parameters for `DisableVersioningPostPreprocessSchema`. */
export const preprocessDisableVersioningInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, DISABLE_VERSIONING_ALIAS_GROUPS, true);

  if (!normalizeTableAndSchema(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  if ("ifExists" in safe) {
    if (safe["ifExists"] === null || safe["ifExists"] === undefined) {
      Reflect.deleteProperty(safe, "ifExists");
    } else if (isDisallowedValueObject(safe["ifExists"])) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    } else {
      const coercedIfExists = coerceOptionalCountBoolean(safe["ifExists"]);
      if (coercedIfExists === undefined) {
        Reflect.deleteProperty(safe, "ifExists");
      } else {
        safe["ifExists"] = coercedIfExists;
      }
    }
  }

  return safe;
};

const finalizeRowTargetVersioningInput = (
  safe: Record<string, unknown>,
  preserveFilterConflicts = false,
): boolean => {
  if ("rowId" in safe) {
    if (safe["rowId"] === null || safe["rowId"] === undefined) {
      Reflect.deleteProperty(safe, "rowId");
    } else if (isDisallowedValueObject(safe["rowId"])) {
      return false;
    } else if (
      typeof safe["rowId"] === "number" &&
      Object.is(safe["rowId"], -0)
    ) {
      safe["rowId"] = 0;
    }
  }

  if (
    !normalizeTableAndSchema(safe, ["idColumn"], (rec) => {
      inferTableFromQualifiedColumns(rec, ["idColumn"]);
    })
  ) {
    return false;
  }

  return resolveFilterAliasesAndSyntax(safe, preserveFilterConflicts);
};

/** Preprocess raw `sqlite_check_version` parameters for `CheckVersionPostPreprocessSchema`. */
export const preprocessCheckVersionInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, CHECK_VERSION_ALIAS_GROUPS, true);

  return finalizeRowTargetVersioningInput(safe, true)
    ? safe
    : INVALID_CORE_CONVENIENCE_INPUT;
};

/** Preprocess raw `sqlite_conditional_update` parameters for `ConditionalUpdatePostPreprocessSchema`. */
export const preprocessConditionalUpdateInput = (
  rawVal: unknown,
): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, CONDITIONAL_UPDATE_ALIAS_GROUPS);

  if ("data" in safe) {
    if (safe["data"] === null || safe["data"] === undefined) {
      Reflect.deleteProperty(safe, "data");
    } else {
      const coercedData = coerceRowRecord(safe["data"]);
      if (typeof coercedData === "symbol") {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      safe["data"] = coercedData;
    }
  }

  if (safe["expectedVersion"] === undefined && isRecord(safe["data"])) {
    const dataObj = { ...safe["data"] };
    if ("expectedVersion" in dataObj && Object.keys(dataObj).length > 1) {
      safe["expectedVersion"] = dataObj["expectedVersion"];
      Reflect.deleteProperty(dataObj, "expectedVersion");
      safe["data"] = dataObj;
    } else if (
      "expected_version" in dataObj &&
      Object.keys(dataObj).length > 1
    ) {
      safe["expectedVersion"] = dataObj["expected_version"];
      Reflect.deleteProperty(dataObj, "expected_version");
      safe["data"] = dataObj;
    }
  }

  if ("expectedVersion" in safe) {
    if (
      safe["expectedVersion"] === null ||
      safe["expectedVersion"] === undefined
    ) {
      Reflect.deleteProperty(safe, "expectedVersion");
    } else {
      const coercedVer = coerceOptionalExpectedVersion(safe["expectedVersion"]);
      if (typeof coercedVer === "symbol") {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      safe["expectedVersion"] = coercedVer;
    }
  }

  return finalizeRowTargetVersioningInput(safe)
    ? safe
    : INVALID_CORE_CONVENIENCE_INPUT;
};
