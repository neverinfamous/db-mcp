/**
 * Input Preprocessing & Alias Normalization for `sqlite_count` and `sqlite_exists`.
 *
 * Dual-schema companion module: rejects non-plain objects and dirty containers,
 * resolves camelCase/snake_case aliases, unwraps single-element arrays/Sets and
 * `[schema, table]` tuples, folds explicit `schema` qualifiers into `table`,
 * splits dotted `column` shorthands when `table` is omitted, and normalizes
 * `conditions`/`whereClause`/`where`/`condition`/`filter` inputs idempotently.
 */

import {
  splitDottedTableColumn,
  unquoteIdentifier,
} from "../../../../utils/identifiers.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { coerceBoolean } from "./queries.js";
import { hasForbiddenCoreOwnKeys } from "./queries-direct-preprocess.js";
import { hasUnsafeCodeModeGraph } from "./queries-preprocess.js";
import { isSetLike } from "./condition-dirty-guards.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceSetToArray,
  copySafePlainRecord,
  extractSafeMapRecord,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";
import {
  INVALID_CORE_CONVENIENCE_INPUT,
  isDisallowedValueObject,
  resolveFilterAliasesAndSyntax,
} from "./convenience-filter-preprocess.js";

export {
  INVALID_CORE_CONVENIENCE_INPUT,
  isDisallowedValueObject,
  resolveFilterAliasesAndSyntax,
};

/** Alias mapping passed to `resolveSwappedTableSchemaPair` for `sqlite_exists`. */
export const EXISTS_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  condition: "conditions",
  filter: "conditions",
  where: "whereClause",
  where_clause: "whereClause",
};

/** Alias mapping passed to `resolveSwappedTableSchemaPair` for `sqlite_count`. */
export const COUNT_ALIAS_MAP: Record<string, string> = {
  ...EXISTS_ALIAS_MAP,
  columnName: "column",
  column_name: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  value_column: "column",
  targetColumn: "column",
  target_column: "column",
};

export interface AliasGroup {
  canonical: string;
  aliases: readonly string[];
}

/** Extract a safe mutable top-level record from a plain object or Map, rejecting dirty inputs/graphs. */
export const extractTopLevelPlainRecord = (
  rawVal: unknown,
): Record<string, unknown> | symbol => {
  if (
    rawVal === null ||
    rawVal === undefined ||
    typeof rawVal !== "object" ||
    Array.isArray(rawVal) ||
    isSetLike(rawVal) ||
    hasForbiddenCoreOwnKeys(rawVal) ||
    hasUnsafeCodeModeGraph(rawVal, new WeakSet())
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const fromMap = extractSafeMapRecord(rawVal);
  if (fromMap !== undefined) {
    return fromMap === INVALID_CORE_UPSERT_BATCH_INPUT ||
      typeof fromMap === "symbol"
      ? INVALID_CORE_CONVENIENCE_INPUT
      : fromMap;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const copied = copySafePlainRecord(rawVal);
  return copied === INVALID_CORE_UPSERT_BATCH_INPUT || typeof copied === "symbol"
    ? INVALID_CORE_CONVENIENCE_INPUT
    : copied;
};

/** Promote alias keys into canonical properties (`null` deletes canonical/alias; defined/non-blank wins). */
export const moveAliasGroupsIntoCanonical = (
  target: Record<string, unknown>,
  groups: readonly AliasGroup[],
  preserveConflicts = false,
): void => {
  for (const { canonical, aliases } of groups) {
    if (target[canonical] === null) {
      Reflect.deleteProperty(target, canonical);
    }
    for (const alias of aliases) {
      if (!Object.hasOwn(target, alias)) {
        continue;
      }
      const aliasVal = target[alias];
      if (!preserveConflicts) {
        Reflect.deleteProperty(target, alias);
      }
      if (aliasVal === undefined || aliasVal === null) {
        if (preserveConflicts) {
          Reflect.deleteProperty(target, alias);
        }
        continue;
      }
      const current = target[canonical];
      if (
        current === undefined ||
        (typeof current === "string" &&
          current.trim() === "" &&
          !isUnsetOrBlank(aliasVal))
      ) {
        Object.defineProperty(target, canonical, {
          value: aliasVal,
          enumerable: true,
          writable: true,
          configurable: true,
        });
        if (preserveConflicts) {
          Reflect.deleteProperty(target, alias);
        }
      } else if (
        preserveConflicts &&
        (isUnsetOrBlank(aliasVal) || Object.is(aliasVal, current))
      ) {
        Reflect.deleteProperty(target, alias);
      }
    }
  }
};

const EXISTS_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
  { canonical: "whereClause", aliases: ["where_clause"] },
];

const COUNT_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...EXISTS_ALIAS_GROUPS,
  {
    canonical: "column",
    aliases: [
      "columnName",
      "column_name",
      "col",
      "field",
      "valueColumn",
      "value_column",
      "targetColumn",
      "target_column",
    ],
  },
];

const SCALAR_COUNT_KEYS = ["table", "schema", "column"] as const;
const SCALAR_EXISTS_KEYS = ["table", "schema"] as const;

export const isUnsetOrBlank = (val: unknown): boolean =>
  val === undefined ||
  val === null ||
  (typeof val === "string" && val.trim() === "");

/** Convert a clean single-value input container or `null` for optional string slots in registration schemas. */
export const coerceOptionalRegistrationString = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (Array.isArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    }
    return val.length === 1 && typeof val[0] === "string" ? val[0] : val;
  }
  if (isSetLike(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    ) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    }
    const items = Array.from(val);
    return items.length === 1 && typeof items[0] === "string" ? items[0] : val;
  }
  return val;
};

/** Coerce `sqlite_count.column` accepting numeric `1`/`1n` and mapping `null` to omitted (`undefined`). */
export const coerceOptionalCountColumn = (val: unknown): unknown => {
  const unwrapped = coerceOptionalRegistrationString(val);
  if (unwrapped === INVALID_CORE_CONVENIENCE_INPUT) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  if (unwrapped === undefined) {
    return undefined;
  }
  if (unwrapped === 1 || unwrapped === 1n) {
    return "1";
  }
  return unwrapped;
};

/** Coerce `sqlite_count.distinct` booleans, numbers, strings, and `null` to omitted (`undefined`). */
export const coerceOptionalCountBoolean = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  return coerceBoolean(val);
};

const resolveCountColumnAndDistinct = (
  safe: Record<string, unknown>,
): boolean => {
  if ("column" in safe) {
    if (safe["column"] === null || safe["column"] === undefined) {
      Reflect.deleteProperty(safe, "column");
    } else {
      safe["column"] = coerceOptionalCountColumn(safe["column"]);
      if (safe["column"] === INVALID_CORE_CONVENIENCE_INPUT) {
        return false;
      }
    }
  }
  if ("distinct" in safe) {
    if (isDisallowedValueObject(safe["distinct"])) {
      return false;
    }
    const coercedDistinct = coerceOptionalCountBoolean(safe["distinct"]);
    if (coercedDistinct === undefined) {
      Reflect.deleteProperty(safe, "distinct");
    } else {
      safe["distinct"] = coercedDistinct;
    }
  }
  if (isUnsetOrBlank(safe["table"]) && typeof safe["column"] === "string") {
    const split =
      splitDottedTableColumn(safe["column"]) ??
      splitDottedTableColumn(unquoteIdentifier(safe["column"]));
    if (split !== null) {
      safe["table"] = split.table;
      safe["column"] = split.column;
    }
  }
  return true;
};

const preprocessConvenienceObject = (
  rawVal: unknown,
  includeColumnFields: boolean,
): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  const groups = includeColumnFields
    ? COUNT_ALIAS_GROUPS
    : EXISTS_ALIAS_GROUPS;
  moveAliasGroupsIntoCanonical(safe, groups);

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

  const scalarKeys = includeColumnFields
    ? SCALAR_COUNT_KEYS
    : SCALAR_EXISTS_KEYS;
  for (const key of scalarKeys) {
    if (key in safe) {
      if (isDisallowedValueObject(safe[key])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      unwrapSingleStringIdentifiers(safe, [key]);
    }
  }

  if (includeColumnFields && !resolveCountColumnAndDistinct(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  if (!resolveFilterAliasesAndSyntax(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  return safe;
};

/** Preprocess raw `sqlite_count` parameters for `CountPostPreprocessSchema`. */
export const preprocessCountInput = (rawVal: unknown): unknown =>
  preprocessConvenienceObject(rawVal, true);

/** Preprocess raw `sqlite_exists` parameters for `ExistsPostPreprocessSchema`. */
export const preprocessExistsInput = (rawVal: unknown): unknown =>
  preprocessConvenienceObject(rawVal, false);
