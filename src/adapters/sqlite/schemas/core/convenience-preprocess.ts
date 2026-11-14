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
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../codemode/normalization/primitives.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isArrayBuffer, isRecord } from "../../../../utils/type-guards.js";
import { splitDottedTableColumn } from "../../tools/stats/numeric-helpers.js";
import { coerceBoolean } from "./queries.js";
import {
  INVALID_CORE_UPSERT_BATCH_INPUT,
  applySchemaToTable,
  coerceSetToArray,
  copySafePlainRecord,
  extractSafeMapRecord,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";

/** Sentinel emitted when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_CORE_CONVENIENCE_INPUT = Symbol.for(
  "db-mcp.invalid-core-convenience-input",
);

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

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

const isMapLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]") &&
  Symbol.iterator in val &&
  typeof Reflect.get(val, Symbol.iterator) === "function";

/** Reject Date, RegExp, TypedArray, ArrayBuffer, Error, class instances, and dirty containers. */
export const isDisallowedValueObject = (val: unknown): boolean => {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (
    val instanceof Date ||
    val instanceof RegExp ||
    val instanceof Error ||
    ArrayBuffer.isView(val) ||
    isArrayBuffer(val)
  ) {
    return true;
  }
  const tag = Object.prototype.toString.call(val);
  if (
    tag === "[object Date]" ||
    tag === "[object RegExp]" ||
    tag === "[object Error]" ||
    tag === "[object SharedArrayBuffer]"
  ) {
    return true;
  }
  if (Array.isArray(val)) {
    return (
      hasExtraContainerProperties(val, true) ||
      Object.getOwnPropertySymbols(val).length > 0
    );
  }
  if (isSetLike(val) || isMapLike(val)) {
    return (
      hasExtraContainerProperties(val, false) ||
      Object.getOwnPropertySymbols(val).length > 0
    );
  }
  if (!isPlainZeroArgObject(val)) {
    return true;
  }
  return (
    Object.getOwnPropertySymbols(val).length > 0 ||
    Object.hasOwn(val, "__proto__")
  );
};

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

const normalizeCleanFilterValue = (val: unknown): unknown => {
  if (isDisallowedValueObject(val)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  const mapped = extractSafeMapRecord(val);
  if (mapped !== undefined) {
    return mapped === INVALID_CORE_UPSERT_BATCH_INPUT
      ? INVALID_CORE_CONVENIENCE_INPUT
      : mapped;
  }
  return val;
};

export const extractTopLevelPlainRecord = (
  rawVal: unknown,
): Record<string, unknown> | symbol => {
  if (
    rawVal === null ||
    rawVal === undefined ||
    typeof rawVal !== "object" ||
    Array.isArray(rawVal) ||
    isSetLike(rawVal)
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const fromMap = extractSafeMapRecord(rawVal);
  if (fromMap !== undefined) {
    return fromMap === INVALID_CORE_UPSERT_BATCH_INPUT
      ? INVALID_CORE_CONVENIENCE_INPUT
      : fromMap;
  }
  if (!isPlainZeroArgObject(rawVal) || !isRecord(rawVal)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const safe = copySafePlainRecord(rawVal);
  return typeof safe === "symbol" ? INVALID_CORE_CONVENIENCE_INPUT : safe;
};

export const moveAliasGroupsIntoCanonical = (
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
      if (current === undefined) {
        target[canonical] = aliasVal;
      } else if (
        typeof current === "string" &&
        current.trim() === "" &&
        !isUnsetOrBlank(aliasVal)
      ) {
        target[canonical] = aliasVal;
      }
    }
  }
};

export const resolveFilterAliasesAndSyntax = (
  target: Record<string, unknown>,
): boolean => {
  const filterSlotKeys = [
    "conditions",
    "condition",
    "filter",
    "whereClause",
    "where",
  ] as const;

  for (const key of filterSlotKeys) {
    if (key in target) {
      const cleanVal = normalizeCleanFilterValue(target[key]);
      if (cleanVal === INVALID_CORE_CONVENIENCE_INPUT) {
        return false;
      }
      if (cleanVal === null || cleanVal === undefined) {
        Reflect.deleteProperty(target, key);
      } else {
        target[key] = cleanVal;
      }
    }
  }

  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in target)) {
      continue;
    }
    const aliasVal = target[condAlias];
    Reflect.deleteProperty(target, condAlias);
    if (target["conditions"] === undefined) {
      target["conditions"] = aliasVal;
    }
  }

  if ("where" in target) {
    const whereVal = target["where"];
    Reflect.deleteProperty(target, "where");
    if (typeof whereVal === "string") {
      if (target["whereClause"] === undefined) {
        target["whereClause"] = whereVal;
      }
    } else if (Array.isArray(whereVal) || isRecord(whereVal)) {
      if (target["conditions"] === undefined) {
        target["conditions"] = whereVal;
      }
    } else if (target["whereClause"] === undefined) {
      target["whereClause"] = whereVal;
    }
  }

  if (typeof target["conditions"] === "string") {
    const condStr = target["conditions"];
    let parsedIsStructured = false;
    try {
      const parsed: unknown = JSON.parse(condStr);
      parsedIsStructured = Array.isArray(parsed) || isRecord(parsed);
    } catch {
      // Treat non-JSON conditions strings as raw SQL WHERE clauses
    }
    if (!parsedIsStructured) {
      if (target["whereClause"] === undefined) {
        target["whereClause"] = condStr;
      }
      Reflect.deleteProperty(target, "conditions");
    }
  }

  if (target["whereClause"] !== undefined) {
    const rawWhere = target["whereClause"];
    if (Array.isArray(rawWhere) || isRecord(rawWhere)) {
      if (target["conditions"] === undefined) {
        target["conditions"] = rawWhere;
      }
      Reflect.deleteProperty(target, "whereClause");
    } else if (typeof rawWhere === "string") {
      const trimmedWhere = rawWhere.trim();
      let movedToConditions = false;
      if (
        (trimmedWhere.startsWith("{") && trimmedWhere.endsWith("}")) ||
        (trimmedWhere.startsWith("[") && trimmedWhere.endsWith("]"))
      ) {
        try {
          const parsed: unknown = JSON.parse(trimmedWhere);
          if (Array.isArray(parsed) || isRecord(parsed)) {
            if (target["conditions"] === undefined) {
              target["conditions"] = parsed;
            }
            Reflect.deleteProperty(target, "whereClause");
            movedToConditions = true;
          }
        } catch {
          // Preserve raw SQL string (e.g., bracketed identifier `[col] = 1`)
        }
      }
      if (!movedToConditions && typeof target["whereClause"] === "string") {
        if (/^\s*where\s*$/i.test(target["whereClause"])) {
          target["whereClause"] = "";
        } else if (/^\s*where(?:\s+\S|\s*\()/i.test(target["whereClause"])) {
          target["whereClause"] = target["whereClause"]
            .replace(/^\s*where(?:\s+|(?=\())/i, "")
            .trim();
        }
      }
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

  if (includeColumnFields) {
    if ("column" in safe) {
      if (safe["column"] === null || safe["column"] === undefined) {
        Reflect.deleteProperty(safe, "column");
      } else {
        safe["column"] = coerceOptionalCountColumn(safe["column"]);
      }
    }
    if ("distinct" in safe) {
      if (isDisallowedValueObject(safe["distinct"])) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      const coercedDistinct = coerceOptionalCountBoolean(safe["distinct"]);
      if (coercedDistinct === undefined) {
        Reflect.deleteProperty(safe, "distinct");
      } else {
        safe["distinct"] = coercedDistinct;
      }
    }
    if (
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
