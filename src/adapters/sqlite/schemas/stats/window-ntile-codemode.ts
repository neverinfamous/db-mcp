/**
 * Code Mode container unwrapping, alias mapping, and preprocessing helpers for
 * `sqlite_window_ntile` / `sqlite_stats_windowNtile`. Isolated from `src/codemode/`.
 */

import { resolveAliasesMoved } from "../../types.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import {
  INVALID_STATS_INPUT,
  copySafeOwnStatsProps,
  hasDeepDirtyStatsValue,
  splitDottedRef,
} from "./basic-count-direct-preprocess.js";
import {
  isSetValue,
  unwrapSingleStatsValue,
} from "./basic-count-codemode-preprocess.js";
import { unwrapStatsContainer } from "./basic-count-preprocess.js";
import { appendOrderDirection } from "./helpers.js";
import {
  cleanupBlankAliasesAndNormalizeWhere,
  isUnsetIdent,
  moveSnakeAliases,
  unpackTwoElementTableTuple,
} from "./percentile-corr-coercion.js";
import {
  WINDOW_PARTITION_CANDIDATE_KEYS,
  WINDOW_SELECT_COL_KEYS,
  deriveWindowTableFromOrderBy,
} from "./window-common-fields.js";
import { WINDOW_DIRECTION_REGEX } from "./window-row-number-direct-preprocess.js";
import { coerceWindowClauseField } from "./window-row-number-codemode.js";

export function splitNtileDottedRef(
  val: string,
): { table: string; column: string } | null {
  const direct =
    splitDottedRef(val) ?? splitDottedRef(unquoteIdentifier(val));
  if (
    direct !== null &&
    /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(direct.table.trim()) &&
    /^["'`[].*["'`\]]$/.test(direct.column.trim())
  ) {
    const inner = splitDottedRef(unquoteIdentifier(direct.column));
    if (inner !== null) {
      return {
        table: `${direct.table}.${inner.table}`,
        column: inner.column,
      };
    }
  }
  return direct;
}

const NTILE_BUCKET_CANDIDATE_KEYS = [
  "buckets",
  "numBuckets",
  "tiles",
  "bucketCount",
  "ntiles",
  "quantiles",
  "groups",
] as const;

const NTILE_ORDER_CANDIDATE_KEYS = [
  "orderBy",
  "order",
  "sort",
  "sortBy",
  "orderColumn",
  "sortColumn",
  "column",
  "col",
  "columnName",
  "field",
  "valueColumn",
  "targetColumn",
] as const;

const NTILE_DIRECTION_KEYS = [
  "direction",
  "orderDirection",
  "sortOrder",
  "dir",
] as const;

const NTILE_NON_SCALAR_KEYS = new Set<string>([
  ...NTILE_ORDER_CANDIDATE_KEYS,
  ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ...WINDOW_SELECT_COL_KEYS,
  "conditions",
  "condition",
  "filter",
  "where",
]);

export const WINDOW_NTILE_SNAKE_ALIAS_MAP: Readonly<Record<string, string>> = {
  table_name: "tableName",
  num_buckets: "numBuckets",
  bucket_count: "bucketCount",
  order_by: "orderBy",
  sort_by: "sortBy",
  order_column: "orderColumn",
  sort_column: "sortColumn",
  column_name: "columnName",
  value_column: "valueColumn",
  target_column: "targetColumn",
  order_direction: "orderDirection",
  sort_order: "sortOrder",
  partition_by: "partitionBy",
  partition_column: "partitionColumn",
  group_by: "groupBy",
  group_by_column: "groupByColumn",
  group_column: "groupColumn",
  select_columns: "selectColumns",
  include_columns: "includeColumns",
  return_columns: "returnColumns",
  column_names: "columnNames",
  select_column: "selectColumn",
  max_results: "maxResults",
  max_rows: "maxRows",
  page_offset: "pageOffset",
  where_clause: "whereClause",
};

export const WINDOW_NTILE_ALIAS_MAP: Readonly<Record<string, string>> = {
  tableName: "table",
  tbl: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  numBuckets: "buckets",
  tiles: "buckets",
  bucketCount: "buckets",
  ntiles: "buckets",
  quantiles: "buckets",
  groups: "buckets",
  order: "orderBy",
  sort: "orderBy",
  sortBy: "orderBy",
  orderColumn: "orderBy",
  sortColumn: "orderBy",
  column: "orderBy",
  col: "orderBy",
  columnName: "orderBy",
  field: "orderBy",
  valueColumn: "orderBy",
  targetColumn: "orderBy",
  partition: "partitionBy",
  partitionColumn: "partitionBy",
  groupBy: "partitionBy",
  groupByColumn: "partitionBy",
  groupColumn: "partitionBy",
  columns: "selectColumns",
  includeColumns: "selectColumns",
  select: "selectColumns",
  returnColumns: "selectColumns",
  cols: "selectColumns",
  fields: "selectColumns",
  columnNames: "selectColumns",
  selectColumn: "selectColumns",
  n: "limit",
  top: "limit",
  max: "limit",
  count: "limit",
  maxResults: "limit",
  maxRows: "limit",
  pageOffset: "offset",
  skip: "offset",
};

const NUMERIC_TABLE_OR_BUCKET_RE = /^\s*["'`]?\s*[-+]?\d+\s*["'`]?\s*$/;

function normalizeNtileTwoElementTableField(
  preObj: Record<string, unknown>,
): void {
  const hasExplicitOrder = NTILE_ORDER_CANDIDATE_KEYS.some(
    (k) => !isUnsetIdent(coerceWindowClauseField(preObj[k])),
  );
  if (hasExplicitOrder) {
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
    if (["main", "temp"].includes(u0) && !["main", "temp"].includes(u1)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t0;
      preObj["table"] = t1;
    } else if (["main", "temp"].includes(u1) && !["main", "temp"].includes(u0)) {
      if (isUnsetIdent(preObj["schema"])) preObj["schema"] = t1;
      preObj["table"] = t0;
    } else {
      preObj["table"] = t0;
      preObj["orderBy"] = t1;
    }
  }
}

function resolveNtileTableBucketsAndDirection(
  obj: Record<string, unknown>,
): void {
  const isNumericTableVal =
    typeof obj["table"] === "number" ||
    typeof obj["table"] === "bigint" ||
    (typeof obj["table"] === "string" &&
      NUMERIC_TABLE_OR_BUCKET_RE.test(obj["table"]));
  if (isNumericTableVal) {
    if (obj["buckets"] === undefined || obj["buckets"] === null) {
      obj["buckets"] = obj["table"];
      Reflect.deleteProperty(obj, "table");
    } else if (
      typeof obj["buckets"] === "string" &&
      !NUMERIC_TABLE_OR_BUCKET_RE.test(obj["buckets"])
    ) {
      const tmp = obj["table"];
      obj["table"] = obj["buckets"];
      obj["buckets"] = tmp;
    }
  }
  let resolvedDir: string | undefined;
  let invalidDir: unknown;
  for (const dirKey of NTILE_DIRECTION_KEYS) {
    const dv = obj[dirKey];
    if (dv !== undefined && dv !== null) {
      if (typeof dv !== "string") {
        invalidDir ??= dv;
      } else {
        const trimmed = dv.trim();
        const clean = trimmed.replace(/^["'`]|["'`]$/g, "").trim();
        if (trimmed !== "" && !WINDOW_DIRECTION_REGEX.test(clean)) {
          invalidDir ??= trimmed;
        } else if (clean !== "") {
          resolvedDir ??= clean;
        }
      }
    }
    Reflect.deleteProperty(obj, dirKey);
  }
  if (invalidDir !== undefined) {
    obj["direction"] = invalidDir;
  } else if (resolvedDir !== undefined) {
    if (!isUnsetIdent(obj["orderBy"])) {
      obj["orderBy"] = appendOrderDirection(obj["orderBy"], resolvedDir);
    } else {
      obj["direction"] = resolvedDir;
    }
  }
}

export function preprocessWindowNtilePreSplit(raw: unknown): unknown {
  if (hasDeepDirtyStatsValue(raw, true)) {
    return INVALID_STATS_INPUT;
  }
  const unwrapped = unwrapStatsContainer(raw, "windowNtile");
  if (
    unwrapped === INVALID_STATS_INPUT ||
    hasDeepDirtyStatsValue(unwrapped, true)
  ) {
    return INVALID_STATS_INPUT;
  }
  if (!isRecord(unwrapped) || !isPlainZeroArgObject(unwrapped)) {
    return isRecord(unwrapped) ? INVALID_STATS_INPUT : unwrapped;
  }

  const preObj: Record<string, unknown> = copySafeOwnStatsProps(unwrapped);
  moveSnakeAliases(preObj, WINDOW_NTILE_SNAKE_ALIAS_MAP);
  normalizeNtileTwoElementTableField(preObj);

  for (const key of Object.keys(preObj)) {
    if (!NTILE_NON_SCALAR_KEYS.has(key)) {
      const unwrappedField = unwrapSingleStatsValue(preObj[key]);
      if (
        unwrappedField === INVALID_STATS_INPUT ||
        hasDeepDirtyStatsValue(unwrappedField, true)
      ) {
        return INVALID_STATS_INPUT;
      }
      preObj[key] = unwrappedField;
    }
  }

  // [INVARIANT] `n` maps to `buckets` when no explicit bucket key is present;
  // when `buckets` (or another bucket alias) is already provided, `n` falls
  // through to `WINDOW_NTILE_ALIAS_MAP` where it resolves to `limit`.
  const hasExplicitBuckets = NTILE_BUCKET_CANDIDATE_KEYS.some(
    (k) => preObj[k] !== undefined && preObj[k] !== null,
  );
  if (!hasExplicitBuckets && preObj["n"] !== undefined) {
    if (preObj["n"] !== null) {
      preObj["buckets"] = preObj["n"];
    }
    Reflect.deleteProperty(preObj, "n");
  }

  for (const clauseKey of [
    ...NTILE_ORDER_CANDIDATE_KEYS,
    ...WINDOW_PARTITION_CANDIDATE_KEYS,
  ]) {
    if (clauseKey in preObj) {
      preObj[clauseKey] = coerceWindowClauseField(preObj[clauseKey]);
    }
  }

  const moved = resolveAliasesMoved(preObj, WINDOW_NTILE_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const obj: Record<string, unknown> = { ...moved };
  cleanupBlankAliasesAndNormalizeWhere(obj, WINDOW_NTILE_ALIAS_MAP);
  resolveNtileTableBucketsAndDirection(obj);

  if (
    typeof obj["partitionBy"] === "string" &&
    obj["partitionBy"].trim() === ""
  ) {
    Reflect.deleteProperty(obj, "partitionBy");
  }
  if (obj["buckets"] === null) {
    Reflect.deleteProperty(obj, "buckets");
  }

  return obj;
}

export function preprocessWindowNtileInput(raw: unknown): unknown {
  const pre = preprocessWindowNtilePreSplit(raw);
  if (pre === INVALID_STATS_INPUT || !isRecord(pre)) {
    return pre;
  }
  const obj: Record<string, unknown> = { ...pre };
  deriveWindowTableFromOrderBy(obj);
  if (typeof obj["table"] === "string" && isUnsetIdent(obj["orderBy"])) {
    const split = splitNtileDottedRef(obj["table"]);
    if (split !== null) {
      obj["table"] = split.table;
      obj["orderBy"] = split.column;
    }
  }
  if (
    typeof obj["direction"] === "string" &&
    WINDOW_DIRECTION_REGEX.test(
      obj["direction"].trim().replace(/^["'`]|["'`]$/g, "").trim(),
    ) &&
    !isUnsetIdent(obj["orderBy"])
  ) {
    obj["orderBy"] = appendOrderDirection(obj["orderBy"], obj["direction"]);
    Reflect.deleteProperty(obj, "direction");
  }
  return obj;
}
