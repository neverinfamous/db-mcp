const WINDOW_AGG_SHARED_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause",
  "schema", "database", "db", "alias",
  "table", "tableName", "table_name", "tbl",
  "orderDirection", "sortOrder", "dir",
  "selectColumns", "returnColumns", "columnNames", "selectColumn",
  "maxResults", "maxRows", "pageOffset", "skip",
  "partitionBy", "partitionColumn", "groupBy", "groupByColumn", "groupColumn",
];
const WINDOW_COL_KEYS = [
  "column", "columnName", "col", "field", "valueColumn", "targetColumn",
  "sumColumn", "totalColumn", "avgColumn", "averageColumn",
];
const WINDOW_ORDER_KEYS = ["orderBy", "order", "sort", "sortBy", "orderColumn", "sortColumn"];

function isQuotedIntVal(arg: Record<string, unknown> | object): (k: string) => boolean {
  return (k: string) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*['"`]?\s*[-+]?\d+\s*['"`]?\s*$/.test(v))
    );
  };
}

function getCommonWindowAggregateTail(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): string[] {
  return [
    ...WINDOW_AGG_SHARED_KEYS,
    ...(argKeys.length > 1 ? ["name"] : []),
    ...(result["column"] === undefined ? WINDOW_COL_KEYS : []),
    ...(result["orderBy"] === undefined ? WINDOW_ORDER_KEYS : []),
    ...(result["partitionBy"] === undefined ? ["partition"] : []),
    ...(result["offset"] === undefined ? ["offset"] : []),
    ...(result["selectColumns"] === undefined ? ["columns", "select", "cols", "fields"] : []),
    ...(result["limit"] === undefined ? ["limit", "n", "top", "count", "max"] : []),
    ...(["direction"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && /^(?:asc|desc)$/i.test(v.trim());
    })),
  ];
}

export function getWindowAggregatesConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "windowRunningTotal" || scopedKey === "stats.windowRunningTotal" ||
    methodName === "runningTotal" || scopedKey === "stats.runningTotal" ||
    methodName === "cumulativeSum" || scopedKey === "stats.cumulativeSum" ||
    methodName === "cumsum" || scopedKey === "stats.cumsum" ||
    methodName === "runningSum" || scopedKey === "stats.runningSum"
  ) {
    return new Set(getCommonWindowAggregateTail(result, arg, argKeys));
  }
  if (
    methodName === "windowMovingAvg" || scopedKey === "stats.windowMovingAvg" ||
    methodName === "windowMovingAverage" || scopedKey === "stats.windowMovingAverage" ||
    methodName === "movingAvg" || scopedKey === "stats.movingAvg" ||
    methodName === "movingAverage" || scopedKey === "stats.movingAverage" ||
    methodName === "rollingAvg" || scopedKey === "stats.rollingAvg" ||
    methodName === "rollingAverage" || scopedKey === "stats.rollingAverage"
  ) {
    const intCheck = isQuotedIntVal(arg);
    return new Set([
      ...getCommonWindowAggregateTail(result, arg, argKeys),
      "windowSize", "preceding", "following", "precedingRows", "followingRows", "lookback", "lookahead",
      ...(result["windowSize"] === undefined
        ? ["window", "size", "period", "periods", "span", "k", "length"].filter(intCheck)
        : []),
      ...(result["preceding"] === undefined ? ["before"].filter(intCheck) : []),
      ...(result["following"] === undefined ? ["after"].filter(intCheck) : []),
    ]);
  }
  return undefined;
}
