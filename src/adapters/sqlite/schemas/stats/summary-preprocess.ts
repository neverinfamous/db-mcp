/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_summary
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, omitted-`table` column list promotion, CSV/JSON `columns`,
 * and rejects non-plain objects (`Date`, `RegExp`, `TypedArray`, `ArrayBuffer`).
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isBlankIdentString,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-preprocess.js";

export const SUMMARY_COLUMNS_KEYS = [
  "columns",
  "column",
  "columnName",
  "col",
  "cols",
  "columnNames",
  "fields",
  "field",
  "selectColumns",
  "selectColumn",
  "returnColumns",
  "select",
  "includeColumns",
] as const;

const SUMMARY_NON_SCALAR_KEYS = new Set<string>([
  ...SUMMARY_COLUMNS_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const SUMMARY_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  column_names: "columnNames",
  select_columns: "selectColumns",
  select_column: "selectColumn",
  return_columns: "returnColumns",
  include_columns: "includeColumns",
  where_clause: "whereClause",
};

export const SUMMARY_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  column: "columns",
  columnName: "columns",
  col: "columns",
  cols: "columns",
  columnNames: "columns",
  fields: "columns",
  field: "columns",
  selectColumns: "columns",
  selectColumn: "columns",
  returnColumns: "columns",
  select: "columns",
  includeColumns: "columns",
};

const SummaryColumnsPreParseSchema = z.preprocess(
  coerceSelectColumns,
  z.array(z.string().trim().min(1)).min(1).max(100).optional(),
);

const WHERE_EXPRESSION_RE =
  /[=<>!;]|--|\/\*|\b(?:is|in|like|glob|between|and|or|not|null)\b/i;

function normalizeTwoElementSummaryTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitCols = SUMMARY_COLUMNS_KEYS.some((k) => {
    const val = unwrapSingleStatsValue(preObj[k]);
    return !isUnsetIdent(val) && !(Array.isArray(val) && val.length === 0);
  });
  if (hasExplicitCols) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const t0 = unpackedTbl[0].trim();
    const t1 = unpackedTbl[1].trim();
    const u0 = unquoteIdentifier(t0).trim().toLowerCase();
    const u1 = unquoteIdentifier(t1).trim().toLowerCase();
    const hasSchemaKey =
      preObj["schema"] !== undefined ||
      preObj["database"] !== undefined ||
      preObj["db"] !== undefined ||
      preObj["alias"] !== undefined;
    if (!hasSchemaKey && ["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (
      !hasSchemaKey &&
      ["main", "temp"].includes(u1) &&
      !["main", "temp"].includes(u0)
    ) {
      preObj["schema"] = t1;
      preObj["table"] = t0;
    } else {
      preObj["table"] = `${t0}.${t1}`;
    }
  }
}

export function preprocessSummaryInput(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsSummary");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, SUMMARY_SNAKE_ALIAS_MAP);
  normalizeTwoElementSummaryTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!SUMMARY_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, SUMMARY_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, SUMMARY_ALIAS_MAP);

  const colsVal = obj["columns"];
  const hasCanonicalCols =
    colsVal !== undefined &&
    colsVal !== null &&
    !(typeof colsVal === "string" && isBlankIdentString(colsVal)) &&
    !(Array.isArray(colsVal) && colsVal.length === 0);
  if (hasCanonicalCols) {
    for (const aliasKey of SUMMARY_COLUMNS_KEYS) {
      if (aliasKey === "columns") continue;
      const aliasVal = obj[aliasKey];
      if (
        aliasVal === null ||
        (typeof aliasVal === "string" && isBlankIdentString(aliasVal))
      ) {
        Reflect.deleteProperty(obj, aliasKey);
      }
    }
  }

  // [INVARIANT] When `table` is omitted and `columns` holds a valid non-empty
  // string/array (e.g. `{ columns: ["sales.price"] }` or Code Mode 1-arg array
  // `summary(["sales", "price", "quantity"])`), promote `columns[0]` to `table`.
  if (
    isUnsetIdent(obj["table"]) &&
    obj["columns"] !== undefined &&
    obj["columns"] !== null
  ) {
    const parsedCols = SummaryColumnsPreParseSchema.safeParse(obj["columns"]);
    if (
      parsedCols.success &&
      parsedCols.data !== undefined &&
      parsedCols.data.length > 0
    ) {
      const cols = [...parsedCols.data];
      const lastCol = cols[cols.length - 1]?.trim() ?? "";
      if (
        cols.length >= 2 &&
        obj["whereClause"] === undefined &&
        obj["conditions"] === undefined &&
        !/^["'`[].*["'`\]]$/.test(lastCol) &&
        WHERE_EXPRESSION_RE.test(lastCol)
      ) {
        obj["whereClause"] = cols.pop();
      }
      obj["table"] = cols[0];
      if (cols.length > 1) {
        obj["columns"] = cols.slice(1);
      } else {
        Reflect.deleteProperty(obj, "columns");
      }
    }
  }

  return obj;
}
