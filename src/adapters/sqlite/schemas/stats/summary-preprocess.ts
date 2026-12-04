/**
 * Code Mode Input Preprocessing & Alias Normalization for sqlite_stats_summary
 *
 * Cycle-free Code Mode preprocessor (no imports from `codemode/` or `tools/`).
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, omitted-`table` column list promotion, CSV/JSON `columns`,
 * and rejects dirty containers, Symbols, own `__proto__`, and non-plain objects.
 */

import { z } from "zod";
import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
} from "./basic-count-direct-preprocess.js";
import {
  isMapValue,
  isSetValue,
  mapCleanMapEntries,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isBlankIdentString,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import { coerceSelectColumns } from "./topn-distinct-coercion.js";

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

const isSummaryWhereString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]") && trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return !/^["'`[].*["'`\]]$/.test(trimmed) && WHERE_EXPRESSION_RE.test(trimmed);
};

const isSummaryColsList = (v: unknown): boolean => {
  if (Array.isArray(v)) return v.every((item) => typeof item === "string");
  if (isSetValue(v)) {
    return Array.from(v).every((item) => typeof item === "string");
  }
  return false;
};

function mapSummaryPositionalTuple(tupleArr: unknown[]): Record<string, unknown> {
  if (tupleArr.length >= 2 && isSummaryColsList(tupleArr[0])) {
    const out: Record<string, unknown> = { columns: tupleArr[0] };
    if (typeof tupleArr[1] === "string" && !isSummaryWhereString(tupleArr[1])) {
      out["table"] = tupleArr[1];
      if (tupleArr[2] !== undefined) out["conditions"] = tupleArr[2];
    } else if (tupleArr[1] !== undefined) {
      out["conditions"] = tupleArr[1];
    }
    return out;
  }
  const out: Record<string, unknown> = {};
  if (tupleArr[0] !== undefined) out["table"] = tupleArr[0];
  if (
    tupleArr.length === 2 &&
    ((Array.isArray(tupleArr[1]) && !isSummaryColsList(tupleArr[1])) ||
      (isRecord(tupleArr[1]) && !isSetValue(tupleArr[1])) ||
      (isSetValue(tupleArr[1]) && !isSummaryColsList(tupleArr[1])) ||
      isMapValue(tupleArr[1]) ||
      isSummaryWhereString(tupleArr[1]))
  ) {
    out["conditions"] = tupleArr[1];
    return out;
  }
  if (tupleArr[1] !== undefined) out["columns"] = tupleArr[1];
  if (tupleArr[2] !== undefined) out["conditions"] = tupleArr[2];
  return out;
}

function unwrapSummaryCodeModeContainer(params: unknown): unknown {
  if (hasDeepDirtyStatsValue(params, true)) {
    return INVALID_STATS_INPUT;
  }
  if (isMapValue(params)) {
    return mapCleanMapEntries(params);
  }
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(params)) {
    tupleArr = params;
  } else if (isSetValue(params)) {
    tupleArr = Array.from(params);
  } else if (isRecord(params) && "table" in params) {
    const tblVal = params["table"];
    const restKeys = Object.keys(params).filter((k) => k !== "table");
    if (restKeys.length === 0) {
      if (Array.isArray(tblVal)) tupleArr = tblVal;
      else if (isSetValue(tblVal)) tupleArr = Array.from(tblVal);
      else if (isMapValue(tblVal)) return mapCleanMapEntries(tblVal);
    } else if (isMapValue(tblVal)) {
      const rest = copySafeOwnStatsProps(params);
      Reflect.deleteProperty(rest, "table");
      return { ...mapCleanMapEntries(tblVal), ...rest };
    } else if (Array.isArray(tblVal) || isSetValue(tblVal)) {
      const arr = Array.isArray(tblVal) ? tblVal : Array.from(tblVal);
      if (
        arr.length >= 3 ||
        (arr.length === 2 && !arr.every((x) => typeof x === "string"))
      ) {
        const unwrapped = unwrapSummaryCodeModeContainer(arr);
        if (isRecord(unwrapped)) {
          const rest = copySafeOwnStatsProps(params);
          Reflect.deleteProperty(rest, "table");
          return { ...unwrapped, ...rest };
        }
      }
    }
  }
  if (tupleArr === undefined) return params;
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapValue(single)) return mapCleanMapEntries(single);
    if (Array.isArray(single) || isSetValue(single)) {
      return unwrapSummaryCodeModeContainer(single);
    }
    if (isRecord(single)) return copySafeOwnStatsProps(single);
    return { table: single };
  }
  return mapSummaryPositionalTuple(tupleArr);
}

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

/** Code Mode preprocessor for `sqlite_stats_summary`. */
export function preprocessSummaryCodeModeInput(raw: unknown): unknown {
  const unwrapped = unwrapSummaryCodeModeContainer(raw);
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, SUMMARY_SNAKE_ALIAS_MAP);
  normalizeTwoElementSummaryTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!SUMMARY_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (hasDeepDirtyStatsValue(unwrappedField, true)) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, SUMMARY_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj = copySafeOwnStatsProps(moved);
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

export function preprocessSummaryInput(raw: unknown): unknown {
  return preprocessSummaryCodeModeInput(raw);
}
