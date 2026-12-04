/**
 * Code Mode Coercers, Alias Maps & Positional Tuple Mapping for sqlite_stats_top_n and sqlite_stats_distinct
 *
 * Cycle-free Code Mode coercion utilities (no imports from `codemode/` or `tools/`).
 */

import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  hasDeepDirtyStatsValue,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import {
  isMapValue,
  isSetValue,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import { coerceStatsNumber } from "./groupby-hist-coercion.js";

export { coerceStatsNumber };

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
  if (hasDeepDirtyStatsValue(rawVal, true)) return false;
  const val = unwrapSingleStatsValue(rawVal);
  if (hasDeepDirtyStatsValue(val, true)) return false;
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
  if (hasDeepDirtyStatsValue(val, true)) return false;
  const expandSelectColItem = (item: unknown): unknown[] => {
    if (hasDeepDirtyStatsValue(item, true)) return [false];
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

const isDirectionToken = (v: unknown): boolean =>
  typeof v === "string" &&
  ["asc", "desc", "ascending", "descending"].includes(
    v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim()
      .toLowerCase(),
  );

const isNumericToken = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  if (typeof v === "string") {
    const s = v
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    return s !== "" && !/^0[xbo]/i.test(s) && Number.isFinite(Number(s));
  }
  return false;
};

const isWhereLikeString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  const trimmed = v.trim();
  if (
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      trimmed.includes("{")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  return (
    !/[;]|--|\/\*/.test(v) &&
    /[=<>!]|\b(?:is|in|like|glob|between|and|or|not|null)\b/i.test(v)
  );
};

const isStringArray = (v: unknown): boolean =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.every((item) => typeof item === "string");

const isStringSet = (v: unknown): boolean => {
  if (!isSetValue(v)) return false;
  const arr = Array.from(v);
  return arr.length > 0 && arr.every((item) => typeof item === "string");
};

const isSelectColsString = (v: unknown): boolean => {
  if (typeof v !== "string") return false;
  if (isDirectionToken(v) || isNumericToken(v) || isWhereLikeString(v)) {
    return false;
  }
  const trimmed = v.trim();
  if (
    trimmed === "*" ||
    /^(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\])(?:\.(?:[a-zA-Z_][a-zA-Z0-9_]*|"[^"]+"|'[^']+'|`[^`]+`|\[[^\]]+\]))*\.\*$/.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      return isStringArray(parsed);
    } catch {
      return false;
    }
  }
  return trimmed.includes(",") && !/[;]|--|\/\*/.test(trimmed);
};

const isSelectColsToken = (v: unknown): boolean =>
  isStringArray(v) || isStringSet(v) || isSelectColsString(v);

const isCondToken = (v: unknown): boolean =>
  (Array.isArray(v) && !isStringArray(v)) ||
  (isRecord(v) && !isStringSet(v)) ||
  ((isSetValue(v) || isMapValue(v)) && !isStringSet(v)) ||
  isWhereLikeString(v);

function assignTopNRemainingTupleArgs(
  out: Record<string, unknown>,
  args: readonly unknown[],
): void {
  const used = new Set<string>();
  const restKeys = [
    "n",
    "orderDirection",
    "selectColumns",
    "conditions",
  ] as const;
  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    if (isNumericToken(arg) && !used.has("n")) {
      used.add("n");
      out["n"] = arg;
    } else if (isDirectionToken(arg) && !used.has("orderDirection")) {
      used.add("orderDirection");
      out["orderDirection"] = arg;
    } else if (isSelectColsToken(arg) && !used.has("selectColumns")) {
      used.add("selectColumns");
      out["selectColumns"] = arg;
    } else if (isCondToken(arg) && !used.has("conditions")) {
      used.add("conditions");
      out["conditions"] = arg;
    } else {
      const remaining = args.slice(i + 1);
      const reserved = new Set<string>();
      if (remaining.some(isNumericToken)) reserved.add("n");
      if (remaining.some(isDirectionToken)) reserved.add("orderDirection");
      if (remaining.some(isSelectColsToken)) reserved.add("selectColumns");
      if (remaining.some(isCondToken)) reserved.add("conditions");
      const fallback =
        restKeys.find((k) => !used.has(k) && !reserved.has(k)) ??
        restKeys.find((k) => !used.has(k));
      if (fallback !== undefined) {
        used.add(fallback);
        out[fallback] = arg;
      }
    }
  }
}

/**
 * Cycle-free positional tuple mapper for `sqlite_stats_top_n`, `sqlite_stats_distinct`, and `sqlite_stats_frequency`.
 */
export function mapTopNDistinctPositionalTuple(
  tupleArr: unknown[],
  methodName: "statsTopN" | "statsDistinct" | "statsFrequency",
): Record<string, unknown> {
  let args = [...tupleArr];
  if (args.length >= 2 && typeof args[0] === "string") {
    const split0 =
      splitDottedRef(args[0]) ?? splitDottedRef(unquoteIdentifier(args[0]));
    const splitPrefix = split0
      ? unquoteIdentifier(split0.table).trim().toLowerCase()
      : "";
    if (split0 !== null && !["main", "temp"].includes(splitPrefix)) {
      const secondMatches =
        methodName === "statsTopN"
          ? isNumericToken(args[1]) ||
            (isDirectionToken(args[1]) &&
              !args.slice(2).some(isDirectionToken)) ||
            isSelectColsToken(args[1]) ||
            isCondToken(args[1])
          : isNumericToken(args[1]) ||
            Array.isArray(args[1]) ||
            isRecord(args[1]) ||
            isSetValue(args[1]) ||
            isMapValue(args[1]) ||
            isWhereLikeString(args[1]);
      if (secondMatches) {
        args = [split0.table, split0.column, ...args.slice(1)];
      }
    }
  }

  const out: Record<string, unknown> = {};
  if (args[0] !== undefined) out["table"] = args[0];
  if (args[1] !== undefined) out["column"] = args[1];

  if (methodName === "statsDistinct" || methodName === "statsFrequency") {
    if (args.length >= 3) {
      if (
        Array.isArray(args[2]) ||
        isRecord(args[2]) ||
        isSetValue(args[2]) ||
        isMapValue(args[2]) ||
        isWhereLikeString(args[2])
      ) {
        out["conditions"] = args[2];
        if (args[3] !== undefined) out["limit"] = args[3];
      } else {
        if (args[2] !== undefined) out["limit"] = args[2];
        if (args[3] !== undefined) out["conditions"] = args[3];
      }
    }
    return out;
  }

  if (args.length >= 3) {
    assignTopNRemainingTupleArgs(out, args);
  }
  return out;
}
