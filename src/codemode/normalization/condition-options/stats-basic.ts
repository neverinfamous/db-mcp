export function getStatsBasicConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "statsGroupBy" ||
    scopedKey === "stats.statsGroupBy" ||
    methodName === "groupBy" ||
    scopedKey === "stats.groupBy"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "orderBy",
      "sortBy",
      "orderDirection",
      "sortOrder",
      "dir",
      "maxGroups",
      "maxResults",
      "maxRows",
      "groupBy",
      "groupByColumn",
      "groupColumn",
      "valueColumn",
      "targetColumn",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["valueColumn"] === undefined && result["column"] === undefined
        ? ["column", "columnName", "col", "field"]
        : []),
      ...(result["groupByColumn"] === undefined ? ["by", "group"] : []),
      ...(result["stat"] === undefined
        ? [
            "stat",
            "statistic",
            "agg",
            "aggregate",
            "aggregation",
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
      ...(result["orderBy"] === undefined ||
      result["orderDirection"] === undefined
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
  if (
    methodName === "statsHistogram" ||
    scopedKey === "stats.statsHistogram" ||
    methodName === "histogram" ||
    scopedKey === "stats.histogram"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["buckets"] === undefined
        ? [
            "buckets",
            "bins",
            "nbins",
            "numBuckets",
            "bucketCount",
            "binCount",
            "tiles",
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
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
          ]
        : []),
    ]);
  if (
    methodName === "statsPercentile" ||
    scopedKey === "stats.statsPercentile" ||
    methodName === "percentile" ||
    scopedKey === "stats.percentile" ||
    methodName === "percentiles" ||
    scopedKey === "stats.percentiles"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      ...(result["percentiles"] === undefined
        ? [
            "percentiles",
            "percentile",
            "p",
            "pct",
            "pcts",
            "pts",
            "q",
            "quantile",
            "quantiles",
          ]
        : []),
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
          ]
        : []),
      "schema",
      "database",
      "db",
      "alias",
    ]);
  if (
    methodName === "statsCorrelation" ||
    scopedKey === "stats.statsCorrelation" ||
    methodName === "correlation" ||
    scopedKey === "stats.correlation" ||
    methodName === "correlate" ||
    scopedKey === "stats.correlate" ||
    methodName === "corr" ||
    scopedKey === "stats.corr"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      ...((result["column1"] === undefined ||
        result["column2"] === undefined) &&
      result["columns"] === undefined
        ? [
            "column1",
            "column2",
            "col1",
            "col2",
            "columnName1",
            "columnName2",
            "column1Name",
            "column2Name",
            "targetColumn1",
            "targetColumn2",
            "xColumn",
            "yColumn",
            "columnX",
            "columnY",
            "colX",
            "colY",
            "x",
            "y",
            "field1",
            "field2",
            "xColumnName",
            "yColumnName",
            "columns",
            "cols",
          ]
        : []),
      "schema",
      "database",
      "db",
      "alias",
    ]);
  if (
    methodName === "statsTopN" ||
    scopedKey === "stats.statsTopN" ||
    methodName === "topN" ||
    scopedKey === "stats.topN" ||
    methodName === "top" ||
    scopedKey === "stats.top"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "orderDirection",
      "sortOrder",
      "sortDirection",
      "selectColumns",
      "includeColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
          ]
        : []),
      ...(result["n"] === undefined
        ? ["n", "limit", "top", "count", "max"]
        : []),
      ...(result["orderDirection"] === undefined
        ? ["direction", "order", "sort", "dir"]
        : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields"]
        : []),
    ]);
  if (
    methodName === "statsDistinct" ||
    scopedKey === "stats.statsDistinct" ||
    methodName === "distinct" ||
    scopedKey === "stats.distinct" ||
    methodName === "distinctValues" ||
    scopedKey === "stats.distinctValues" ||
    methodName === "statsFrequency" ||
    scopedKey === "stats.statsFrequency" ||
    methodName === "frequency" ||
    scopedKey === "stats.frequency" ||
    methodName === "freq" ||
    scopedKey === "stats.freq"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "maxResults",
      "maxRows",
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
          ]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "n", "top", "count", "max"]
        : []),
    ]);
  return undefined;
}
