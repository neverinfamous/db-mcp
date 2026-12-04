/**
 * Core Date Diff Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_date_diff`: rejects non-plain objects
 * and dirty containers, resolves camelCase/snake_case operand and filter aliases,
 * handles 2-element `columns` operand pairs vs `selectColumns`, infers omitted
 * `table` from qualified `column1`/`column2` references, folds explicit `schema`
 * qualifiers into `table`, and normalizes units, limits, and filter syntax.
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  type AliasGroup,
  INVALID_CORE_CONVENIENCE_INPUT,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  isUnsetOrBlank,
  moveAliasGroupsIntoCanonical,
} from "./convenience-preprocess.js";
import {
  coerceSelectColumns,
  normalizeDatetimeTailFields,
  normalizeTableSchemaAndStringFields,
} from "./datetime-preprocess.js";

/** Alias mapping passed to `resolveSwappedTableSchemaPair` / normalizers for `sqlite_date_diff`. */
export const DATE_DIFF_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  name: "table",
  tbl: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  column_1: "column1",
  col1: "column1",
  col_1: "column1",
  columnName1: "column1",
  column_name_1: "column1",
  endColumn: "column1",
  end_column: "column1",
  column_2: "column2",
  col2: "column2",
  col_2: "column2",
  columnName2: "column2",
  column_name_2: "column2",
  startColumn: "column2",
  start_column: "column2",
  maxResults: "limit",
  max_results: "limit",
  maxRows: "limit",
  max_rows: "limit",
  where_clause: "whereClause",
  select_columns: "selectColumns",
  returnColumns: "selectColumns",
  return_columns: "selectColumns",
  select: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  column_names: "selectColumns",
};

const DATE_DIFF_PRIMARY_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
  {
    canonical: "column1",
    aliases: [
      "column_1",
      "col1",
      "col_1",
      "columnName1",
      "column_name_1",
      "endColumn",
      "end_column",
    ],
  },
  {
    canonical: "column2",
    aliases: [
      "column_2",
      "col2",
      "col_2",
      "columnName2",
      "column_name_2",
      "startColumn",
      "start_column",
    ],
  },
  {
    canonical: "limit",
    aliases: ["maxResults", "max_results", "maxRows", "max_rows"],
  },
  {
    canonical: "whereClause",
    aliases: ["where_clause"],
  },
  {
    canonical: "selectColumns",
    aliases: ["select_columns"],
  },
];

const DATE_DIFF_SELECT_FALLBACK_GROUPS: readonly AliasGroup[] = [
  {
    canonical: "selectColumns",
    aliases: [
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

/** Preprocess raw `sqlite_date_diff` parameters for `DateDiffPostPreprocessSchema`. */
export const preprocessDateDiffInput = (rawVal: unknown): unknown => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return safe;
  }

  moveAliasGroupsIntoCanonical(safe, DATE_DIFF_PRIMARY_ALIAS_GROUPS);

  if ("columns" in safe) {
    const rawCols = safe["columns"];
    Reflect.deleteProperty(safe, "columns");
    if (rawCols !== null && rawCols !== undefined) {
      if (
        isDisallowedValueObject(rawCols) ||
        (isRecord(rawCols) && !Array.isArray(rawCols))
      ) {
        return INVALID_CORE_CONVENIENCE_INPUT;
      }
      const coercedCols = coerceSelectColumns(rawCols);
      if (
        isUnsetOrBlank(safe["column1"]) &&
        isUnsetOrBlank(safe["column2"]) &&
        Array.isArray(coercedCols) &&
        coercedCols.length === 2
      ) {
        safe["column1"] = coercedCols[0];
        safe["column2"] = coercedCols[1];
      } else if (safe["selectColumns"] === undefined) {
        safe["selectColumns"] = coercedCols;
      }
    }
  }

  moveAliasGroupsIntoCanonical(safe, DATE_DIFF_SELECT_FALLBACK_GROUPS);

  if (
    !normalizeTableSchemaAndStringFields(
      safe,
      ["table", "schema", "column1", "column2", "unit"],
      ["column1", "column2"],
    )
  ) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  if (!normalizeDatetimeTailFields(safe)) {
    return INVALID_CORE_CONVENIENCE_INPUT;
  }

  return safe;
};
