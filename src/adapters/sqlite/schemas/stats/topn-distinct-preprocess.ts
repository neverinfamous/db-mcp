/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, CSV/JSON `selectColumns`,
 * and rejects non-plain objects (`Date`, `RegExp`, `TypedArray`, `ArrayBuffer`).
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  isNonPlainStatsObject,
  splitDottedRef,
  unwrapSingleStatsValue,
  unwrapStatsContainer,
} from "./basic-count-preprocess.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  coerceStatsNumber,
  isBlankIdentString,
  isSetValue,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";

export { coerceStatsNumber };

const COLUMN_CANDIDATE_KEYS = [
  "column",
  "columnName",
  "col",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

const TOP_N_SELECT_COL_KEYS = [
  "selectColumns",
  "columns",
  "includeColumns",
  "select",
  "returnColumns",
  "cols",
  "fields",
  "columnNames",
  "selectColumn",
] as const;

const TOP_N_NON_SCALAR_KEYS = new Set<string>([
  ...TOP_N_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

const DISTINCT_NON_SCALAR_KEYS = new Set<string>([
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const TOP_N_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
  max_results: "maxResults",
  max_rows: "maxRows",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  sort_direction: "sortDirection",
  select_columns: "selectColumns",
  include_columns: "includeColumns",
  return_columns: "returnColumns",
  column_names: "columnNames",
  select_column: "selectColumn",
};

export const TOP_N_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  limit: "n",
  top: "n",
  count: "n",
  max: "n",
  maxResults: "n",
  maxRows: "n",
  direction: "orderDirection",
  order: "orderDirection",
  sort: "orderDirection",
  sortOrder: "orderDirection",
  sortDirection: "orderDirection",
  dir: "orderDirection",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
};

export const DISTINCT_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
  max_results: "maxResults",
  max_rows: "maxRows",
};

export const DISTINCT_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  columnName: "column",
  col: "column",
  field: "column",
  valueColumn: "column",
  targetColumn: "column",
  n: "limit",
  top: "limit",
  count: "limit",
  max: "limit",
  maxResults: "limit",
  maxRows: "limit",
};

export const coerceTopNOrderDirection = (rawVal: unknown): unknown => {
  if (isNonPlainStatsObject(rawVal)) return INVALID_STATS_INPUT;
  const val = unwrapSingleStatsValue(rawVal);
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase();
    if (lower === "") return undefined;
    if (lower === "ascending" || lower === "asc") return "asc";
    if (lower === "descending" || lower === "desc") return "desc";
    return val;
  }
  return val;
};

export function splitCsvOutsideQuotes(trimmed: string): string[] | null {
  const parts: string[] = [];
  let current = "";
  let quoteChar: string | null = null;
  let bracketDepth = 0;
  let hasUnquotedComma = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i] ?? "";
    if (quoteChar !== null) {
      current += ch;
      if (ch === quoteChar) {
        if (trimmed[i + 1] === quoteChar) {
          current += trimmed[i + 1] ?? "";
          i++;
        } else {
          quoteChar = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quoteChar = ch;
      current += ch;
    } else if (ch === "[") {
      bracketDepth++;
      current += ch;
    } else if (ch === "]" && bracketDepth > 0) {
      bracketDepth--;
      current += ch;
    } else if (ch === "," && bracketDepth === 0) {
      hasUnquotedComma = true;
      const item = current.trim();
      if (item !== "") parts.push(item);
      current = "";
    } else {
      current += ch;
    }
  }

  if (!hasUnquotedComma) return null;
  const last = current.trim();
  if (last !== "") parts.push(last);
  return parts;
}

export const coerceSelectColumns = (val: unknown): unknown => {
  if (val === undefined || val === null) return undefined;
  if (isNonPlainStatsObject(val)) return INVALID_STATS_INPUT;
  const expandSelectColItem = (item: unknown): unknown[] => {
    if (isNonPlainStatsObject(item)) return [INVALID_STATS_INPUT];
    if (isSetValue(item)) {
      return Array.from(item).flatMap(expandSelectColItem);
    }
    if (Array.isArray(item)) {
      return item.flatMap(expandSelectColItem);
    }
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
        try {
          const parsed: unknown = JSON.parse(trimmed);
          if (Array.isArray(parsed)) return parsed;
        } catch {
          /* fall through */
        }
      }
      const csvParts = splitCsvOutsideQuotes(trimmed);
      if (csvParts !== null) {
        return csvParts;
      }
    }
    return [item];
  };
  if (isSetValue(val)) {
    return Array.from(val).flatMap(expandSelectColItem);
  }
  if (Array.isArray(val)) {
    return val.flatMap(expandSelectColItem);
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (trimmed === "") return [];
    return expandSelectColItem(trimmed);
  }
  return val;
};

function normalizeTwoElementTableField(preObj: Record<string, unknown>): void {
  const hasExplicitColumn = COLUMN_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(unwrapSingleStatsValue(preObj[k])),
  );
  if (hasExplicitColumn) {
    unpackTwoElementTableTuple(preObj);
    return;
  }
  // [INVARIANT] When column is omitted, a 2-element string tuple on `table`
  // (e.g., `["sales", "price"]`) represents `[table, column]` (or `[schema, table.col]`),
  // so combine into a dotted string for subsequent `table.column` splitting.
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
    preObj["table"] =
      ["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)
        ? `${t1}.${t0}`
        : `${t0}.${t1}`;
  }
}

function normalizeSingleColStatObject(
  raw: unknown,
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency",
  snakeMap: Readonly<Record<string, string>>,
  aliasMap: Readonly<Record<string, string>>,
  nonScalarKeys: ReadonlySet<string>,
): unknown {
  const unwrapped = unwrapStatsContainer(raw, methodName);
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, snakeMap);
  normalizeTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!nonScalarKeys.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      preObj[key] = isNonPlainStatsObject(unwrappedField)
        ? INVALID_STATS_INPUT
        : unwrappedField;
    }
  }

  const moved = resolveAliasesMoved(preObj, aliasMap);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, aliasMap);

  // Clean up null/blank selectColumns aliases when canonical selectColumns is populated
  if (methodName === "statsTopN") {
    const selVal = obj["selectColumns"];
    const hasCanonicalSel =
      selVal !== undefined &&
      selVal !== null &&
      !(typeof selVal === "string" && isBlankIdentString(selVal)) &&
      !(Array.isArray(selVal) && selVal.length === 0);
    if (hasCanonicalSel) {
      for (const aliasKey of TOP_N_SELECT_COL_KEYS) {
        if (aliasKey === "selectColumns") continue;
        const aliasVal = obj[aliasKey];
        if (
          aliasVal === null ||
          (typeof aliasVal === "string" && isBlankIdentString(aliasVal))
        ) {
          Reflect.deleteProperty(obj, aliasKey);
        }
      }
    }
  }

  if (typeof obj["table"] === "string" && isUnsetIdent(obj["column"])) {
    const split =
      splitDottedRef(obj["table"]) ??
      splitDottedRef(unquoteIdentifier(obj["table"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  } else if (typeof obj["column"] === "string" && isUnsetIdent(obj["table"])) {
    const split =
      splitDottedRef(obj["column"]) ??
      splitDottedRef(unquoteIdentifier(obj["column"]));
    if (split !== null) {
      obj["table"] = split.table;
      obj["column"] = split.column;
    }
  }

  return obj;
}

export function preprocessTopNInput(raw: unknown): unknown {
  return normalizeSingleColStatObject(
    raw,
    "statsTopN",
    TOP_N_SNAKE_ALIAS_MAP,
    TOP_N_ALIAS_MAP,
    TOP_N_NON_SCALAR_KEYS,
  );
}

export function preprocessDistinctInput(raw: unknown): unknown {
  return normalizeSingleColStatObject(
    raw,
    "statsDistinct",
    DISTINCT_SNAKE_ALIAS_MAP,
    DISTINCT_ALIAS_MAP,
    DISTINCT_NON_SCALAR_KEYS,
  );
}

export function preprocessFrequencyInput(raw: unknown): unknown {
  return normalizeSingleColStatObject(
    raw,
    "statsFrequency",
    DISTINCT_SNAKE_ALIAS_MAP,
    DISTINCT_ALIAS_MAP,
    DISTINCT_NON_SCALAR_KEYS,
  );
}
