const WINDOW_RANK_BASE_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause",
  "schema", "database", "db", "alias", "table", "tableName", "table_name", "tbl",
  "orderDirection", "sortOrder", "dir",
  "selectColumns", "returnColumns", "columnNames", "selectColumn",
  "maxResults", "maxRows", "pageOffset", "skip",
  "partitionBy", "partitionColumn", "groupBy", "groupByColumn", "groupColumn",
];
const WINDOW_ORDER_BASE = [
  "orderBy", "order", "sort", "sortBy", "orderColumn", "sortColumn",
];
const RANK_TYPE_REGEX =
  /^(?:asc|desc|rank|dense_?rank|denserank|dense-rank|dense|percent_?rank|percentrank|percent-rank|percent|pct_?rank|pctrank|pct-rank|pct|cume_?dist|cumedist|cume-dist|cume|cumulative_?dist|cumulativedist|cumulative-dist|cumulative_?distribution|cumulativedistribution|cumulative-distribution)$/i;

function getWindowCommonTail(
  result: Record<string, unknown>,
  argKeys: string[],
  includeLimitN = true,
): string[] {
  return [
    ...WINDOW_RANK_BASE_KEYS,
    ...(argKeys.length > 1 ? ["name"] : []),
    ...(result["partitionBy"] === undefined ? ["partition"] : []),
    ...(result["selectColumns"] === undefined ? ["columns", "select", "cols", "fields"] : []),
    ...(result["offset"] === undefined ? ["offset"] : []),
    ...(result["limit"] === undefined
      ? includeLimitN
        ? ["limit", "n", "top", "count", "max"]
        : ["limit", "top", "count", "max"]
      : []),
  ];
}

function getWindowRankKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    ...getWindowCommonTail(result, argKeys),
    "rankType", "rankFunction",
    ...(result["orderBy"] === undefined
      ? [...WINDOW_ORDER_BASE, "rankColumn", "valueColumn", "targetColumn", "column", "col", "columnName", "field"]
      : []),
    ...(["direction", "func", "function", "method", "mode", "rank", "type"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && RANK_TYPE_REGEX.test(v.trim());
    })),
  ]);
}

function getWindowLagLeadKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    ...getWindowCommonTail(result, argKeys),
    "lagOffset", "leadOffset", "step", "shift", "defaultValue", "default", "fallback",
    ...(result["column"] === undefined
      ? ["column", "columnName", "col", "field", "valueColumn", "targetColumn"]
      : []),
    ...(result["orderBy"] === undefined ? WINDOW_ORDER_BASE : []),
    ...(["direction", "func", "function", "method", "type", "operation", "mode"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && /^(?:lag|lead|asc|desc)$/i.test(v.trim());
    })),
  ]);
}

function getWindowRowNumberKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    ...getWindowCommonTail(result, argKeys),
    ...(result["orderBy"] === undefined
      ? [...WINDOW_ORDER_BASE, "column", "col", "columnName", "field"]
      : []),
    ...(["direction"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    })),
  ]);
}

function getWindowNtileKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    ...getWindowCommonTail(result, argKeys, false),
    "buckets", "numBuckets", "tiles", "bucketCount", "ntiles", "quantiles", "groups",
    ...(result["orderBy"] === undefined
      ? [...WINDOW_ORDER_BASE, "valueColumn", "targetColumn", "column", "col", "columnName", "field"]
      : []),
    ...(result["buckets"] === undefined || result["limit"] === undefined
      ? ["n"].filter((k) => {
          const v: unknown = Reflect.get(arg, k);
          return typeof v === "number" || (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v));
        })
      : []),
    ...(["direction"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    })),
  ]);
}

export function getWindowRankLagLeadConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "windowRank" || scopedKey === "stats.windowRank" ||
    methodName === "rank" || scopedKey === "stats.rank" ||
    methodName === "denseRank" || scopedKey === "stats.denseRank" ||
    methodName === "windowDenseRank" || scopedKey === "stats.windowDenseRank" ||
    methodName === "percentRank" || scopedKey === "stats.percentRank" ||
    methodName === "windowPercentRank" || scopedKey === "stats.windowPercentRank" ||
    methodName === "cumeDist" || scopedKey === "stats.cumeDist" ||
    methodName === "windowCumeDist" || scopedKey === "stats.windowCumeDist"
  ) {
    return getWindowRankKeys(result, arg, argKeys);
  }
  if (
    methodName === "windowLagLead" || scopedKey === "stats.windowLagLead" ||
    methodName === "lagLead" || scopedKey === "stats.lagLead" ||
    methodName === "lag" || scopedKey === "stats.lag" ||
    methodName === "lead" || scopedKey === "stats.lead" ||
    methodName === "windowLag" || scopedKey === "stats.windowLag" ||
    methodName === "windowLead" || scopedKey === "stats.windowLead"
  ) {
    return getWindowLagLeadKeys(result, arg, argKeys);
  }
  return undefined;
}

export function getWindowRowNumberNtileConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "windowRowNumber" || scopedKey === "stats.windowRowNumber" ||
    methodName === "rowNumber" || scopedKey === "stats.rowNumber" ||
    methodName === "statsWindowRowNumber" || scopedKey === "stats.statsWindowRowNumber"
  ) {
    return getWindowRowNumberKeys(result, arg, argKeys);
  }
  if (
    methodName === "windowNtile" || scopedKey === "stats.windowNtile" ||
    methodName === "ntile" || scopedKey === "stats.ntile"
  ) {
    return getWindowNtileKeys(result, arg, argKeys);
  }
  return undefined;
}
