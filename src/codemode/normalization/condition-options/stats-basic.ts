const BASE_STATS_COND_KEYS = ["conditions", "condition", "filter", "where", "whereClause"];
const BASE_META_KEYS = ["schema", "database", "db", "alias"];
const BASE_TABLE_KEYS = ["table", "tableName", "table_name", "tbl"];
const BASE_COL_KEYS = ["column", "columnName", "col", "field", "valueColumn", "targetColumn"];

function getStatsGroupByKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS,
    "orderBy", "sortBy", "orderDirection", "sortOrder", "dir",
    "maxGroups", "maxResults", "maxRows",
    "groupBy", "groupByColumn", "groupColumn", "valueColumn", "targetColumn",
    ...BASE_META_KEYS,
    ...(result["valueColumn"] === undefined && result["column"] === undefined
      ? ["column", "columnName", "col", "field"]
      : []),
    ...(result["groupByColumn"] === undefined ? ["by", "group"] : []),
    ...(result["stat"] === undefined
      ? [
          "stat", "statistic", "agg", "aggregate", "aggregation",
          ...(["fn", "func", "operation"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "string" &&
              /^(?:sum|avg|mean|average|min|minimum|max|maximum|count|cnt|total)$/i.test(
                v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
              )
            );
          })),
        ]
      : []),
    ...(result["orderBy"] === undefined || result["orderDirection"] === undefined
      ? ["order", "sort", "direction"].filter((k) => {
          const v: unknown = Reflect.get(arg, k);
          return (
            typeof v === "string" &&
            /^(?:value|group|asc|desc|ascending|descending)$/i.test(
              v.trim().replace(/^["'`]+|["'`]+$/g, "").trim(),
            )
          );
        })
      : []),
    ...(result["limit"] === undefined ? ["limit", "n", "top", "max"] : []),
  ]);
}

function getStatsHistogramKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS, ...BASE_META_KEYS,
    ...(result["buckets"] === undefined
      ? [
          "buckets", "bins", "nbins", "numBuckets", "bucketCount", "binCount", "tiles",
          ...(["n", "count", "groups"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              typeof v === "bigint" ||
              (typeof v === "string" && /^\s*-?\d+\s*$/.test(v))
            );
          })),
        ]
      : []),
    ...(result["column"] === undefined ? BASE_COL_KEYS : []),
  ]);
}

function getStatsPercentileKeys(result: Record<string, unknown>): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS,
    ...(result["percentiles"] === undefined
      ? ["percentiles", "percentile", "p", "pct", "pcts", "pts", "q", "quantile", "quantiles"]
      : []),
    ...(result["column"] === undefined ? BASE_COL_KEYS : []),
    ...BASE_META_KEYS,
  ]);
}

export function getStatsBasicConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "statsGroupBy" || scopedKey === "stats.statsGroupBy" ||
    methodName === "groupBy" || scopedKey === "stats.groupBy"
  ) {
    return getStatsGroupByKeys(result, arg);
  }
  if (
    methodName === "statsHistogram" || scopedKey === "stats.statsHistogram" ||
    methodName === "histogram" || scopedKey === "stats.histogram"
  ) {
    return getStatsHistogramKeys(result, arg);
  }
  if (
    methodName === "statsPercentile" || scopedKey === "stats.statsPercentile" ||
    methodName === "percentile" || scopedKey === "stats.percentile" ||
    methodName === "percentiles" || scopedKey === "stats.percentiles"
  ) {
    return getStatsPercentileKeys(result);
  }
  if (
    methodName === "statsCorrelation" || scopedKey === "stats.statsCorrelation" ||
    methodName === "correlation" || scopedKey === "stats.correlation" ||
    methodName === "correlate" || scopedKey === "stats.correlate" ||
    methodName === "corr" || scopedKey === "stats.corr"
  ) {
    return getStatsCorrelationKeys(result);
  }
  if (
    methodName === "statsTopN" || scopedKey === "stats.statsTopN" ||
    methodName === "topN" || scopedKey === "stats.topN" ||
    methodName === "top" || scopedKey === "stats.top"
  ) {
    return getStatsTopNKeys(result, argKeys);
  }
  if (
    methodName === "statsDistinct" || scopedKey === "stats.statsDistinct" ||
    methodName === "distinct" || scopedKey === "stats.distinct" ||
    methodName === "distinctValues" || scopedKey === "stats.distinctValues" ||
    methodName === "statsFrequency" || scopedKey === "stats.statsFrequency" ||
    methodName === "frequency" || scopedKey === "stats.frequency" ||
    methodName === "freq" || scopedKey === "stats.freq"
  ) {
    return getStatsDistinctFreqKeys(result, argKeys);
  }
  return undefined;
}

function getStatsCorrelationKeys(result: Record<string, unknown>): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS,
    ...((result["column1"] === undefined || result["column2"] === undefined) &&
    result["columns"] === undefined
      ? [
          "column1", "column2", "col1", "col2", "columnName1", "columnName2",
          "column1Name", "column2Name", "targetColumn1", "targetColumn2",
          "xColumn", "yColumn", "columnX", "columnY", "colX", "colY", "x", "y",
          "field1", "field2", "xColumnName", "yColumnName", "columns", "cols",
        ]
      : []),
    ...BASE_META_KEYS,
  ]);
}

function getStatsTopNKeys(result: Record<string, unknown>, argKeys: string[]): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS,
    "orderDirection", "sortOrder", "sortDirection",
    "selectColumns", "includeColumns", "returnColumns", "columnNames", "selectColumn",
    "maxResults", "maxRows", ...BASE_META_KEYS, ...BASE_TABLE_KEYS,
    ...(argKeys.length > 1 ? ["name"] : []),
    ...(result["column"] === undefined ? BASE_COL_KEYS : []),
    ...(result["n"] === undefined ? ["n", "limit", "top", "count", "max"] : []),
    ...(result["orderDirection"] === undefined ? ["direction", "order", "sort", "dir"] : []),
    ...(result["selectColumns"] === undefined ? ["columns", "select", "cols", "fields"] : []),
  ]);
}

function getStatsDistinctFreqKeys(result: Record<string, unknown>, argKeys: string[]): Set<string> {
  return new Set([
    ...BASE_STATS_COND_KEYS, "maxResults", "maxRows", ...BASE_META_KEYS, ...BASE_TABLE_KEYS,
    ...(argKeys.length > 1 ? ["name"] : []),
    ...(result["column"] === undefined ? BASE_COL_KEYS : []),
    ...(result["limit"] === undefined ? ["limit", "n", "top", "count", "max"] : []),
  ]);
}
