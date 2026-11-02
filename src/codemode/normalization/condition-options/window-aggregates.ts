export function getWindowAggregatesConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "windowRunningTotal" ||
    scopedKey === "stats.windowRunningTotal" ||
    methodName === "runningTotal" ||
    scopedKey === "stats.runningTotal" ||
    methodName === "cumulativeSum" ||
    scopedKey === "stats.cumulativeSum" ||
    methodName === "cumsum" ||
    scopedKey === "stats.cumsum" ||
    methodName === "runningSum" ||
    scopedKey === "stats.runningSum"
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
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "valueColumn",
            "targetColumn",
            "sumColumn",
            "totalColumn",
            "avgColumn",
            "averageColumn",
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
      ...(["direction"].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
      })),
    ]);
  if (
    methodName === "windowMovingAvg" ||
    scopedKey === "stats.windowMovingAvg" ||
    methodName === "windowMovingAverage" ||
    scopedKey === "stats.windowMovingAverage" ||
    methodName === "movingAvg" ||
    scopedKey === "stats.movingAvg" ||
    methodName === "movingAverage" ||
    scopedKey === "stats.movingAverage" ||
    methodName === "rollingAvg" ||
    scopedKey === "stats.rollingAvg" ||
    methodName === "rollingAverage" ||
    scopedKey === "stats.rollingAverage"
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
      "windowSize",
      "preceding",
      "following",
      "precedingRows",
      "followingRows",
      "lookback",
      "lookahead",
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
            "sumColumn",
            "totalColumn",
            "avgColumn",
            "averageColumn",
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
      ...(result["windowSize"] === undefined
        ? [
            "window",
            "size",
            "period",
            "periods",
            "span",
            "k",
            "length",
          ].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              typeof v === "bigint" ||
              (typeof v === "string" &&
                /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
            );
          })
        : []),
      ...(result["preceding"] === undefined
        ? ["before"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              typeof v === "bigint" ||
              (typeof v === "string" &&
                /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
            );
          })
        : []),
      ...(result["following"] === undefined
        ? ["after"].filter((k) => {
            const v: unknown = Reflect.get(arg, k);
            return (
              typeof v === "number" ||
              typeof v === "bigint" ||
              (typeof v === "string" &&
                /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
            );
          })
        : []),
      ...(["direction"].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
      })),
    ]);
  return undefined;
}
