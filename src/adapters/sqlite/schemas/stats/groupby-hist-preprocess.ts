/**
 * Input Preprocessing & Alias Normalization for sqlite_stats_group_by and sqlite_stats_histogram
 *
 * Resolves camelCase/snake_case parameter aliases, Code Mode positional tuples,
 * Map/Set containers, dotted `table.column` shorthands, and rejects non-plain
 * objects (`Date`, `RegExp`, `TypedArray`, `ArrayBuffer`).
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

const MIN_SAFE_BIG = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const isSetValue = (v: unknown): v is Iterable<unknown> =>
  v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";

const isBlankIdentString = (v: string): boolean =>
  v
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim() === "";

const isUnsetIdent = (v: unknown): boolean =>
  v === undefined ||
  v === null ||
  (typeof v === "string" && isBlankIdentString(v));

export const statsNullOrBlankToUndefined = (v: unknown): unknown => {
  const unwrapped = unwrapSingleStatsValue(v);
  if (unwrapped === null) return undefined;
  if (typeof unwrapped === "string" && isBlankIdentString(unwrapped)) {
    return undefined;
  }
  return unwrapped;
};

export const coerceGroupByValueCol = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string" && isBlankIdentString(val)) {
    return undefined;
  }
  if (val === 1 || val === 1n) return "1";
  return val;
};

export const coerceStatsNumber = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "bigint") {
    if (val >= MIN_SAFE_BIG && val <= MAX_SAFE_BIG) {
      const num = Number(val);
      return Object.is(num, -0) ? 0 : num;
    }
    return val;
  }
  if (typeof val === "string") {
    const trimmed = val
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim();
    if (trimmed === "") return undefined;
    if (/^0[xbo]/i.test(trimmed)) return val;
    const num = Number(trimmed);
    return Number.isFinite(num) ? (Object.is(num, -0) ? 0 : num) : val;
  }
  return val;
};

const normalizeEnumToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`]+|["'`]+$/g, "")
    .trim()
    .toLowerCase();

export const coerceGroupByOrderBy = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "value" || lower === "group") return lower;
  }
  return val;
};

export const coerceStatsOrderDirection = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "asc" || lower === "ascending") return "asc";
    if (lower === "desc" || lower === "descending") return "desc";
  }
  return val;
};

export const coerceGroupByOrderOrDirection = (rawVal: unknown): unknown => {
  const val = unwrapSingleStatsValue(rawVal);
  if (val === null) return undefined;
  if (typeof val === "string") {
    const lower = normalizeEnumToken(val);
    if (lower === "") return undefined;
    if (lower === "value" || lower === "group") return lower;
    if (lower === "asc" || lower === "ascending") return "asc";
    if (lower === "desc" || lower === "descending") return "desc";
  }
  return val;
};

const SHARED_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  where_clause: "whereClause",
};

const GROUP_BY_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_SNAKE_ALIAS_MAP,
  group_by_column: "groupByColumn",
  group_by: "groupBy",
  group_column: "groupColumn",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  max_groups: "maxGroups",
  max_results: "maxResults",
  max_rows: "maxRows",
};

const HISTOGRAM_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  ...SHARED_SNAKE_ALIAS_MAP,
  num_buckets: "numBuckets",
  bucket_count: "bucketCount",
  bin_count: "binCount",
};

export const GROUP_BY_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  column: "valueColumn",
  columnName: "valueColumn",
  col: "valueColumn",
  field: "valueColumn",
  targetColumn: "valueColumn",
  groupBy: "groupByColumn",
  groupColumn: "groupByColumn",
  by: "groupByColumn",
  group: "groupByColumn",
  statistic: "stat",
  agg: "stat",
  aggregate: "stat",
  aggregation: "stat",
  operation: "stat",
  fn: "stat",
  func: "stat",
  sort: "orderBy",
  sortBy: "orderBy",
  direction: "orderDirection",
  order: "orderDirection",
  sortOrder: "orderDirection",
  dir: "orderDirection",
  maxGroups: "limit",
  maxResults: "limit",
  maxRows: "limit",
  max: "limit",
  n: "limit",
  top: "limit",
};

export const HISTOGRAM_ALIAS_MAP: Readonly<Record<string, string>> = {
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
  numBuckets: "buckets",
  bins: "buckets",
  nbins: "buckets",
  bucketCount: "buckets",
  binCount: "buckets",
  tiles: "buckets",
  groups: "buckets",
  n: "buckets",
  count: "buckets",
};

function moveSnakeAliases(
  preObj: Record<string, unknown>,
  snakeMap: Readonly<Record<string, string>>,
): void {
  for (const [snakeKey, camelKey] of Object.entries(snakeMap)) {
    if (!(snakeKey in preObj)) continue;
    const snakeVal = preObj[snakeKey];
    const camelVal = preObj[camelKey];
    if (
      snakeVal !== undefined &&
      (camelVal === undefined ||
        (camelVal === null && snakeVal !== null) ||
        (typeof camelVal === "string" &&
          isBlankIdentString(camelVal) &&
          snakeVal !== null))
    ) {
      preObj[camelKey] = snakeVal;
    } else if (
      snakeVal !== undefined &&
      snakeVal !== null &&
      typeof snakeVal !== "string"
    ) {
      preObj[camelKey] = snakeVal;
    }
    Reflect.deleteProperty(preObj, snakeKey);
  }
}

function unpackTwoElementTableTuple(preObj: Record<string, unknown>): void {
  const unpackedTbl = isSetValue(preObj["table"])
    ? Array.from(preObj["table"])
    : preObj["table"];
  if (
    preObj["schema"] === undefined &&
    preObj["database"] === undefined &&
    preObj["db"] === undefined &&
    preObj["alias"] === undefined &&
    Array.isArray(unpackedTbl) &&
    unpackedTbl.length === 2 &&
    typeof unpackedTbl[0] === "string" &&
    typeof unpackedTbl[1] === "string"
  ) {
    const u0 = unquoteIdentifier(unpackedTbl[0].trim()).trim().toLowerCase();
    const u1 = unquoteIdentifier(unpackedTbl[1].trim()).trim().toLowerCase();
    if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      preObj["schema"] = unpackedTbl[1];
      preObj["table"] = unpackedTbl[0];
    } else {
      preObj["schema"] = unpackedTbl[0];
      preObj["table"] = unpackedTbl[1];
    }
  }
}

function cleanupBlankAliasesAndNormalizeWhere(
  obj: Record<string, unknown>,
  aliasMap: Readonly<Record<string, string>>,
): void {
  // [INVARIANT] Strip leftover blank/null aliases when canonical holds a non-blank value,
  // preserving non-string invalid alias types and standalone blank `schema` values.
  for (const [aliasKey, canonicalKey] of Object.entries(aliasMap)) {
    const aliasVal = obj[aliasKey];
    const canonicalVal = obj[canonicalKey];
    const canonicalHasValue =
      canonicalVal !== undefined &&
      canonicalVal !== null &&
      !(typeof canonicalVal === "string" && isBlankIdentString(canonicalVal));
    if (
      aliasVal === null ||
      (typeof aliasVal === "string" &&
        isBlankIdentString(aliasVal) &&
        canonicalHasValue)
    ) {
      Reflect.deleteProperty(obj, aliasKey);
    }
  }

  if (isNonPlainStatsObject(obj["conditions"])) {
    obj["conditions"] = INVALID_STATS_INPUT;
  }
  for (const condAlias of ["condition", "filter"] as const) {
    if (!(condAlias in obj)) continue;
    const aliasVal = obj[condAlias];
    if (aliasVal === null || aliasVal === undefined) {
      Reflect.deleteProperty(obj, condAlias);
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = isNonPlainStatsObject(aliasVal)
        ? INVALID_STATS_INPUT
        : aliasVal;
      Reflect.deleteProperty(obj, condAlias);
    }
  }

  if ("where" in obj) {
    const whereVal = obj["where"];
    if (whereVal === null || whereVal === undefined) {
      Reflect.deleteProperty(obj, "where");
    } else if (
      typeof whereVal === "string" &&
      (obj["whereClause"] === undefined || obj["whereClause"] === null)
    ) {
      obj["whereClause"] = whereVal;
      Reflect.deleteProperty(obj, "where");
    } else if (obj["conditions"] === undefined || obj["conditions"] === null) {
      obj["conditions"] = isNonPlainStatsObject(whereVal)
        ? INVALID_STATS_INPUT
        : whereVal;
      Reflect.deleteProperty(obj, "where");
    }
  }

  const rawWhereObj =
    typeof obj["whereClause"] === "object" &&
    obj["whereClause"] !== null &&
    !isNonPlainStatsObject(obj["whereClause"])
      ? obj["whereClause"]
      : undefined;
  if (rawWhereObj !== undefined) {
    Reflect.deleteProperty(obj, "whereClause");
  }
  if (
    typeof obj["conditions"] === "string" &&
    (obj["whereClause"] === undefined || obj["whereClause"] === null)
  ) {
    try {
      const parsed: unknown = JSON.parse(obj["conditions"]);
      if (typeof parsed !== "object" || parsed === null) {
        obj["whereClause"] = obj["conditions"];
        Reflect.deleteProperty(obj, "conditions");
      }
    } catch {
      obj["whereClause"] = obj["conditions"];
      Reflect.deleteProperty(obj, "conditions");
    }
  }
  if (
    rawWhereObj !== undefined &&
    (obj["conditions"] === undefined || obj["conditions"] === null)
  ) {
    obj["conditions"] = rawWhereObj;
  }
}

export function preprocessGroupByStatsInput(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsGroupBy");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, GROUP_BY_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (
      key !== "conditions" &&
      key !== "condition" &&
      key !== "filter" &&
      key !== "where"
    ) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  // Disambiguate polymorphic `sort` (direction vs orderBy) and `order` (orderBy vs direction)
  if (typeof preObj["sort"] === "string") {
    const dirToken = coerceStatsOrderDirection(preObj["sort"]);
    if (
      (dirToken === "asc" || dirToken === "desc") &&
      isUnsetIdent(preObj["orderDirection"]) &&
      isUnsetIdent(preObj["direction"]) &&
      isUnsetIdent(preObj["sortOrder"]) &&
      isUnsetIdent(preObj["dir"])
    ) {
      preObj["orderDirection"] = dirToken;
      Reflect.deleteProperty(preObj, "sort");
    }
  }
  if (typeof preObj["order"] === "string") {
    const orderToken = coerceGroupByOrderBy(preObj["order"]);
    if (
      (orderToken === "value" || orderToken === "group") &&
      isUnsetIdent(preObj["orderBy"]) &&
      isUnsetIdent(preObj["sortBy"])
    ) {
      preObj["orderBy"] = orderToken;
      Reflect.deleteProperty(preObj, "order");
    }
  }

  const moved = resolveAliasesMoved(preObj, GROUP_BY_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, GROUP_BY_ALIAS_MAP);
  return obj;
}

export function preprocessHistogramInput(raw: unknown): unknown {
  const unwrapped = unwrapStatsContainer(raw, "statsHistogram");
  if (unwrapped === INVALID_STATS_INPUT || isNonPlainStatsObject(unwrapped)) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped)) {
    return unwrapped;
  }

  const preObj: Record<string, unknown> = { ...unwrapped };
  moveSnakeAliases(preObj, HISTOGRAM_SNAKE_ALIAS_MAP);
  unpackTwoElementTableTuple(preObj);

  for (const key of Object.keys(preObj)) {
    if (
      key !== "conditions" &&
      key !== "condition" &&
      key !== "filter" &&
      key !== "where"
    ) {
      preObj[key] = unwrapSingleStatsValue(preObj[key]);
    }
  }

  const moved = resolveAliasesMoved(preObj, HISTOGRAM_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, HISTOGRAM_ALIAS_MAP);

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
