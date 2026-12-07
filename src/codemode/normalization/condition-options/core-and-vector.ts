const BASE_CORE_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause", "schema", "database", "db", "alias",
];
const CORE_TABLE_KEYS = ["table", "tableName", "table_name", "tbl"];
const VECTOR_COL_KEYS = [
  "vectorColumn", "vector_column", "vectorCol", "vecCol", "vec_col",
  "embeddingColumn", "embedding_column", "embeddingCol", "embedding_col",
  "vecColumn", "vec_column",
];
const CORE_VALUE_COL_KEYS = [
  "column", "columnName", "column_name", "col", "field",
  "valueColumn", "value_column", "targetColumn", "target_column",
];
const CORE_EXISTS_KEY_SET: ReadonlySet<string> = new Set([
  ...BASE_CORE_KEYS, ...CORE_TABLE_KEYS, "name",
]);

function isSchemaLiteralOrMultiArg(
  arg: Record<string, unknown> | object,
  argKeys: string[],
): (k: string) => boolean {
  return (k: string) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      argKeys.length > 1 ||
      (typeof v === "string" &&
        /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim()))
    );
  };
}

function getVectorCountOrStatsKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
  isStats: boolean,
): Set<string> {
  const allowTable =
    result["table"] === undefined ||
    argKeys.length > 1 ||
    Reflect.get(arg, "table") === result["table"];
  return new Set([
    "tableName", "table_name", "tbl",
    ...(allowTable ? ["table"] : []),
    "conditions", "condition", "filter", "where", "whereClause", "where_clause",
    "schema", "database", "db", "alias",
    ...(isStats
      ? result["sampleSize"] === undefined || argKeys.length > 1
        ? ["sampleSize", "sample", "sample_size", "limit", "maxRows", "max_rows"]
        : []
      : result["dimensions"] === undefined || argKeys.length > 1
        ? ["dimensions", "dims", "dimension"]
        : []),
    ...VECTOR_COL_KEYS,
    ...(result["vectorColumn"] === undefined || argKeys.length > 1 ? ["column", "col"] : []),
  ]);
}

function getCoreExistsCountBasicKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  argKeys: string[],
): ReadonlySet<string> | undefined {
  if (methodName === "exists" || scopedKey === "core.exists") {
    return CORE_EXISTS_KEY_SET;
  }
  if (
    (methodName === "count" && groupName !== "vector") ||
    scopedKey === "core.count" || scopedKey === "stats.count" ||
    methodName === "statsCount" || scopedKey === "stats.statsCount"
  ) {
    return new Set([
      ...BASE_CORE_KEYS, ...CORE_TABLE_KEYS,
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(result["column"] === undefined ? CORE_VALUE_COL_KEYS : []),
      ...(result["distinct"] === undefined ? ["distinct"] : []),
    ]);
  }
  if (
    methodName === "statsBasic" || scopedKey === "stats.statsBasic" ||
    methodName === "basic" || scopedKey === "stats.basic" ||
    methodName === "average" || scopedKey === "stats.average"
  ) {
    return new Set([
      ...BASE_CORE_KEYS, ...CORE_TABLE_KEYS,
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(result["column"] === undefined ? CORE_VALUE_COL_KEYS : []),
    ]);
  }
  return undefined;
}

export function getCoreAndVectorConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): ReadonlySet<string> | undefined {
  const coreEarly = getCoreExistsCountBasicKeys(methodName, scopedKey, groupName, result, argKeys);
  if (coreEarly !== undefined) return coreEarly;
  if (
    (groupName === "vector" && methodName === "count") ||
    scopedKey === "vector.count" || methodName === "vectorCount" || scopedKey === "vector.vectorCount"
  ) {
    return getVectorCountOrStatsKeys(result, arg, argKeys, false);
  }
  if (
    (groupName === "vector" && methodName === "stats") ||
    scopedKey === "vector.stats" || methodName === "vectorStats" || scopedKey === "vector.vectorStats" ||
    (groupName !== "monitoring" && methodName === "stats")
  ) {
    return getVectorCountOrStatsKeys(result, arg, argKeys, true);
  }
  if (
    (groupName === "vector" &&
      (methodName === "search" || methodName === "find" || methodName === "query")) ||
    scopedKey === "vector.search" ||
    scopedKey === "vector.find" ||
    scopedKey === "vector.query" ||
    methodName === "vectorSearch" ||
    scopedKey === "vector.vectorSearch"
  ) {
    return getVectorSearchKeys(result, arg);
  }
  if (
    methodName === "checkVersion" ||
    scopedKey === "core.checkVersion" ||
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  ) {
    return getCheckVersionKeys(arg, argKeys);
  }
  if (
    methodName === "dateAdd" || scopedKey === "core.dateAdd" ||
    methodName === "addDate" || scopedKey === "core.addDate" ||
    methodName === "dateDiff" || scopedKey === "core.dateDiff" ||
    methodName === "diffDate" || scopedKey === "core.diffDate"
  ) {
    return getDateArithmeticKeys(result, arg, argKeys);
  }
  return undefined;
}

function getVectorSearchKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
): Set<string> {
  return new Set([
    ...BASE_CORE_KEYS,
    "minSimilarity", "similarityThreshold", "maxDistance", "distanceThreshold", "maxDist",
    "returnColumns", "selectColumns", "columns", "select", "cols", "fields", "columnNames",
    "includeVector", "returnVector", "withVector",
    "vectorColumn", "vectorCol", "embeddingColumn", "vecColumn",
    ...(result["vectorColumn"] === undefined ? ["column", "col"] : []),
    ...(result["queryVector"] === undefined
      ? ["queryVector", "vector", "vec", "embedding", "query"]
      : []),
    ...(result["metric"] === undefined ? ["metric", "distanceMetric", "similarityMetric"] : []),
    ...(result["limit"] === undefined ? ["limit", "maxResults", "maxRows", "topK", "top", "k"] : []),
    ...(["threshold"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return (
        typeof v === "number" ||
        (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.trim())))
      );
    })),
  ]);
}

function getCheckVersionKeys(
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    "conditions", "condition", "filter", "where", "whereClause",
    "expectedVersion", "version", "rowId", "row_id", "idColumn", "id_column", "pk", "primaryKey",
    "database", "db", "alias",
    ...(["schema"].filter(isSchemaLiteralOrMultiArg(arg, argKeys))),
    ...("rowId" in arg || "row_id" in arg || "id" in arg ? ["column", "columnName"] : []),
    ...("idColumn" in arg || "id_column" in arg || "column" in arg ||
      "columnName" in arg || "pk" in arg || "primaryKey" in arg
      ? ["id"]
      : []),
  ]);
}

function getDateArithmeticKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const hasColumn =
    result["column"] !== undefined ||
    result["column1"] !== undefined ||
    result["columns"] !== undefined;
  return new Set([
    "conditions", "condition", "filter", "where", "whereClause",
    "limit", "maxResults", "max_results", "maxRows", "max_rows",
    "selectColumns", "returnColumns", "columns", "cols", "fields", "columnNames", "select",
    "database", "db", "alias", ...CORE_TABLE_KEYS,
    ...(argKeys.length > 1 ? ["name"] : []),
    ...(["schema"].filter(isSchemaLiteralOrMultiArg(arg, argKeys))),
    ...(hasColumn
      ? []
      : [
          ...CORE_VALUE_COL_KEYS.slice(0, 5),
          "column1", "column2", "col1", "col2", "columnName1", "columnName2",
          "startColumn", "endColumn", "amount", "unit",
        ]),
  ]);
}
