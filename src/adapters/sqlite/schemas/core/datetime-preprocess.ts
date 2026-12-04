/**
 * Core Date and Time Math Input Preprocessing, Coercion & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_date_add` (and shared datetime helpers):
 * rejects non-plain objects and dirty containers, resolves camelCase/snake_case
 * aliases, unwraps single-element arrays/Sets and `[schema, table]` tuples,
 * infers omitted `table` from qualified `column` references, folds explicit
 * `schema` qualifiers into `table`, and normalizes filters, units, and columns.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { coerceNumber } from "./queries.js";
import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  coerceOptionalRegistrationString,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  isUnsetOrBlank,
  moveAliasGroupsIntoCanonical,
  resolveFilterAliasesAndSyntax,
} from "./convenience-preprocess.js";
import {
  applySchemaToTable,
  coerceSetToArray,
  unwrapSingleStringIdentifiers,
} from "./upsert-and-batch-coercion.js";
import {
  DATE_ADD_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceSelectColumns,
  splitUnquotedDots,
} from "./datetime-alias-helpers.js";

export {
  DATE_ADD_ALIAS_MAP,
  DATE_UNIT_ALIASES,
  coerceDateUnit,
  coerceSelectColumns,
  splitUnquotedDots,
};

const DATE_ADD_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
  {
    canonical: "column",
    aliases: ["columnName", "column_name", "col", "field"],
  },
  {
    canonical: "limit",
    aliases: ["maxResults", "max_results", "maxRows", "max_rows"],
  },
  { canonical: "whereClause", aliases: ["where_clause"] },
  {
    canonical: "selectColumns",
    aliases: [
      "select_columns",
      "returnColumns",
      "return_columns",
      "select",
      "cols",
      "fields",
      "columnNames",
      "column_names",
    ],
  },
];

const ISO_DATE_PREFIX_REGEX = /^\d{4}-\d{2}-\d{2}/;
const NUMERIC_LITERAL_REGEX = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Infer omitted `table` from qualified `table.col` or `schema.table.col` references. */
export const inferTableFromQualifiedColumns = (
  target: Record<string, unknown>,
  colKeys: readonly string[],
): void => {
  if (target["table"] !== undefined && target["table"] !== null) {
    return;
  }
  for (const key of colKeys) {
    const rawCol = target[key];
    if (typeof rawCol !== "string") continue;
    const trimmed = rawCol.trim();
    if (
      trimmed === "" ||
      !trimmed.includes(".") ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      NUMERIC_LITERAL_REGEX.test(trimmed) ||
      ISO_DATE_PREFIX_REGEX.test(trimmed)
    ) {
      continue;
    }
    let dotParts = splitUnquotedDots(trimmed);
    if (
      dotParts.length === 1 &&
      ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("`") && trimmed.endsWith("`")) ||
        (trimmed.startsWith("[") && trimmed.endsWith("]")))
    ) {
      const inner = unquoteIdentifier(trimmed).trim();
      if (
        inner.includes(".") &&
        !NUMERIC_LITERAL_REGEX.test(inner) &&
        !ISO_DATE_PREFIX_REGEX.test(inner)
      ) {
        dotParts = splitUnquotedDots(inner);
      }
    }
    if (
      dotParts.length === 2 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== ""
    ) {
      target["table"] = dotParts[0];
      applySchemaToTable(target);
      return;
    }
    if (
      dotParts.length === 3 &&
      dotParts[0] !== undefined &&
      dotParts[0] !== "" &&
      dotParts[1] !== undefined &&
      dotParts[1] !== "" &&
      dotParts[2] !== undefined &&
      dotParts[2] !== ""
    ) {
      target["table"] = `${dotParts[0]}.${dotParts[1]}`;
      applySchemaToTable(target);
      return;
    }
  }
};

/** Coerce optional numbers in registration schemas, mapping `null` and blank strings to `undefined`. */
export const coerceOptionalRegistrationNumber = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  return coerceNumber(val);
};

/** Coerce optional date units in registration schemas, unwrapping clean single-item containers. */
export const coerceOptionalRegistrationDateUnit = (val: unknown): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  const unwrapped = coerceOptionalRegistrationString(val);
  if (unwrapped === INVALID_CORE_CONVENIENCE_INPUT) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  if (typeof unwrapped === "string" && unwrapped.trim() === "") {
    return undefined;
  }
  return coerceDateUnit(unwrapped);
};

/** Coerce optional `selectColumns` / `columns` in registration schemas without laundering dirty containers. */
export const coerceOptionalRegistrationSelectColumns = (
  val: unknown,
): unknown => {
  if (val === null || val === undefined) {
    return undefined;
  }
  if (isDisallowedValueObject(val)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }
  return coerceSelectColumns(val);
};

export const isNonNumericObject = (val: unknown): boolean =>
  typeof val === "object" && val !== null;

/**
 * Unpack `[schema, table]` tuples, unwrap single-item string containers on `stringKeys`,
 * infer omitted `table` from qualified columns on `inferKeys`, and fold `schema` into `table`.
 */
export const normalizeTableSchemaAndStringFields = (
  safe: Record<string, unknown>,
  stringKeys: readonly string[],
  inferKeys: readonly string[],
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

  for (const key of stringKeys) {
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

  if (inferKeys.length > 0) {
    inferTableFromQualifiedColumns(safe, inferKeys);
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  return true;
};

/** Normalize shared `unit`, `limit`, `selectColumns`, and filter aliases on datetime payloads. */
export const normalizeDatetimeTailFields = (
  safe: Record<string, unknown>,
): boolean => {
  if ("unit" in safe) {
    safe["unit"] = coerceDateUnit(safe["unit"]);
  }

  if ("limit" in safe) {
    const rawLimit = safe["limit"];
    if (rawLimit === null || rawLimit === undefined) {
      Reflect.deleteProperty(safe, "limit");
    } else if (
      isDisallowedValueObject(rawLimit) ||
      isNonNumericObject(rawLimit)
    ) {
      return false;
    } else if (typeof rawLimit !== "string" || rawLimit.trim() !== "") {
      safe["limit"] = coerceNumber(rawLimit);
    }
  }

  if ("selectColumns" in safe) {
    const rawSel = safe["selectColumns"];
    if (rawSel === null || rawSel === undefined) {
      Reflect.deleteProperty(safe, "selectColumns");
    } else if (
      isDisallowedValueObject(rawSel) ||
      (isRecord(rawSel) && !Array.isArray(rawSel))
    ) {
      return false;
    } else {
      safe["selectColumns"] = coerceSelectColumns(rawSel);
    }
  }

  return resolveFilterAliasesAndSyntax(safe);
};

/** Preprocess raw `sqlite_date_add` parameters for `DateAddPostPreprocessSchema`. */
export const preprocessDateAddInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, DATE_ADD_ALIAS_GROUPS, true);

  if ("columns" in safe) {
    const rawCols = safe["columns"];
    if (rawCols === null || rawCols === undefined) {
      Reflect.deleteProperty(safe, "columns");
    } else {
      if (isDisallowedValueObject(rawCols)) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      const coercedCols = coerceSelectColumns(rawCols);
      if (
        isUnsetOrBlank(safe["column"]) &&
        Array.isArray(coercedCols) &&
        coercedCols.length === 1
      ) {
        safe["column"] = coercedCols[0];
        Reflect.deleteProperty(safe, "columns");
      } else if (safe["selectColumns"] === undefined) {
        safe["selectColumns"] = coercedCols;
        Reflect.deleteProperty(safe, "columns");
      } else if (Object.is(rawCols, safe["selectColumns"])) {
        Reflect.deleteProperty(safe, "columns");
      }
    }
  }

  if (
    !normalizeTableSchemaAndStringFields(
      safe,
      ["table", "schema", "column", "unit"],
      ["column"],
    )
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  if ("amount" in safe) {
    const rawAmount = safe["amount"];
    if (rawAmount === null || rawAmount === undefined) {
      Reflect.deleteProperty(safe, "amount");
    } else if (
      isDisallowedValueObject(rawAmount) ||
      isNonNumericObject(rawAmount)
    ) {
      return INVALID_CORE_CONVENIENCE_INPUT;
    } else if (typeof rawAmount !== "string" || rawAmount.trim() !== "") {
      safe["amount"] = coerceNumber(rawAmount);
    }
  }

  if (!normalizeDatetimeTailFields(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  return safe;
};
