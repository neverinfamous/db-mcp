/**
 * Input Preprocessing & Alias Normalization for `sqlite_truncate`.
 *
 * Dual-schema companion module: rejects non-plain objects and dirty containers,
 * resolves camelCase/snake_case aliases, unwraps single-element arrays/Sets and
 * `[schema, table]` tuples, folds explicit `schema` qualifiers into `table`,
 * and coerces `restartIdentity` / `resetIdentity` flags idempotently.
 */

import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalCountBoolean,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  moveAliasGroupsIntoCanonical,
} from "./convenience-preprocess.js";
import {
  applySchemaToTable,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";

/** Alias mapping passed to `resolveSwappedTableSchemaPair` for `sqlite_truncate`. */
export const TRUNCATE_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  resetIdentity: "restartIdentity",
  reset_identity: "restartIdentity",
  restart_identity: "restartIdentity",
};

const TRUNCATE_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
  {
    canonical: "restartIdentity",
    aliases: ["resetIdentity", "reset_identity", "restart_identity"],
  },
];

/** Preprocess raw `sqlite_truncate` parameters for `TruncatePostPreprocessSchema`. */
export const preprocessTruncateInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, TRUNCATE_ALIAS_GROUPS, true);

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
      if (isDisallowedValueObject(safe[key])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      if (!unwrapSingleStringIdentifiers(safe, [key])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
    }
  }

  if ("restartIdentity" in safe) {
    if (isDisallowedValueObject(safe["restartIdentity"])) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    }
    const coercedRestart = coerceOptionalCountBoolean(safe["restartIdentity"]);
    if (coercedRestart === undefined) {
      Reflect.deleteProperty(safe, "restartIdentity");
    } else {
      safe["restartIdentity"] = coercedRestart;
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
