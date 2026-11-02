export function getWindowRankLagLeadConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "windowRank" ||
    scopedKey === "stats.windowRank" ||
    methodName === "rank" ||
    scopedKey === "stats.rank" ||
    methodName === "denseRank" ||
    scopedKey === "stats.denseRank" ||
    methodName === "windowDenseRank" ||
    scopedKey === "stats.windowDenseRank" ||
    methodName === "percentRank" ||
    scopedKey === "stats.percentRank" ||
    methodName === "windowPercentRank" ||
    scopedKey === "stats.windowPercentRank" ||
    methodName === "cumeDist" ||
    scopedKey === "stats.cumeDist" ||
    methodName === "windowCumeDist" ||
    scopedKey === "stats.windowCumeDist"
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
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "orderDirection",
      "sortOrder",
      "dir",
      "rankType",
      "rankFunction",
      "selectColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "pageOffset",
      "skip",
      "partitionBy",
      "partitionColumn",
      "groupBy",
      "groupByColumn",
      "groupColumn",
      ...(result["orderBy"] === undefined
        ? [
            "orderBy",
            "order",
            "sort",
            "sortBy",
            "orderColumn",
            "sortColumn",
            "rankColumn",
            "valueColumn",
            "targetColumn",
            "column",
            "col",
            "columnName",
            "field",
          ]
        : []),
      ...(result["partitionBy"] === undefined ? ["partition"] : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "n", "top", "count", "max"]
        : []),
      ...(result["offset"] === undefined ? ["offset"] : []),
      ...(["direction", "func", "function", "method", "mode", "rank", "type"].filter(
        (k) => {
          const v: unknown = Reflect.get(arg, k);
          return (
            typeof v === "string" &&
            /^(?:asc|desc|rank|dense_?rank|denserank|dense-rank|dense|percent_?rank|percentrank|percent-rank|percent|pct_?rank|pctrank|pct-rank|pct|cume_?dist|cumedist|cume-dist|cume|cumulative_?dist|cumulativedist|cumulative-dist|cumulative_?distribution|cumulativedistribution|cumulative-distribution)$/i.test(
              v.trim(),
            )
          );
        },
      )),
    ]);
  if (
    methodName === "windowLagLead" ||
    scopedKey === "stats.windowLagLead" ||
    methodName === "lagLead" ||
    scopedKey === "stats.lagLead" ||
    methodName === "lag" ||
    scopedKey === "stats.lag" ||
    methodName === "lead" ||
    scopedKey === "stats.lead" ||
    methodName === "windowLag" ||
    scopedKey === "stats.windowLag" ||
    methodName === "windowLead" ||
    scopedKey === "stats.windowLead"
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
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "orderDirection",
      "sortOrder",
      "dir",
      "lagOffset",
      "leadOffset",
      "step",
      "shift",
      "defaultValue",
      "default",
      "fallback",
      "selectColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "pageOffset",
      "skip",
      "partitionBy",
      "partitionColumn",
      "groupBy",
      "groupByColumn",
      "groupColumn",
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
      ...(result["orderBy"] === undefined
        ? ["orderBy", "order", "sort", "sortBy", "orderColumn", "sortColumn"]
        : []),
      ...(result["partitionBy"] === undefined ? ["partition"] : []),
      ...(result["offset"] === undefined ? ["offset"] : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "n", "top", "count", "max"]
        : []),
      ...([
        "direction",
        "func",
        "function",
        "method",
        "type",
        "operation",
        "mode",
      ].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return (
          typeof v === "string" && /^(?:lag|lead|asc|desc)$/i.test(v.trim())
        );
      })),
    ]);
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
    methodName === "windowRowNumber" ||
    scopedKey === "stats.windowRowNumber" ||
    methodName === "rowNumber" ||
    scopedKey === "stats.rowNumber"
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
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "orderDirection",
      "sortOrder",
      "dir",
      "selectColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "pageOffset",
      "skip",
      "partitionBy",
      "partitionColumn",
      "groupBy",
      "groupByColumn",
      "groupColumn",
      ...(result["orderBy"] === undefined
        ? [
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
          ]
        : []),
      ...(result["partitionBy"] === undefined ? ["partition"] : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "n", "top", "count", "max"]
        : []),
      ...(result["offset"] === undefined ? ["offset"] : []),
      ...(["direction"].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
      })),
    ]);
  if (
    methodName === "windowNtile" ||
    scopedKey === "stats.windowNtile" ||
    methodName === "ntile" ||
    scopedKey === "stats.ntile"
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
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      "orderDirection",
      "sortOrder",
      "dir",
      "buckets",
      "numBuckets",
      "tiles",
      "bucketCount",
      "ntiles",
      "quantiles",
      "groups",
      "selectColumns",
      "returnColumns",
      "columnNames",
      "selectColumn",
      "maxResults",
      "maxRows",
      "pageOffset",
      "skip",
      "partitionBy",
      "partitionColumn",
      "groupBy",
      "groupByColumn",
      "groupColumn",
      ...(result["orderBy"] === undefined
        ? [
            "orderBy",
            "order",
            "sort",
            "sortBy",
            "orderColumn",
            "sortColumn",
            "valueColumn",
            "targetColumn",
            "column",
            "col",
            "columnName",
            "field",
          ]
        : []),
      ...(result["partitionBy"] === undefined ? ["partition"] : []),
      ...(result["selectColumns"] === undefined
        ? ["columns", "select", "cols", "fields"]
        : []),
      ...(result["buckets"] === undefined || result["limit"] === undefined
        ? ["n"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v))
            );
          })
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "top", "count", "max"]
        : []),
      ...(result["offset"] === undefined ? ["offset"] : []),
      ...(["direction"].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
      })),
    ]);
  return undefined;
}
