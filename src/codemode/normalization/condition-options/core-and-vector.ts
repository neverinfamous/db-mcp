export function getCoreAndVectorConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (methodName === "exists" || scopedKey === "core.exists")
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
      "name",
      "tbl",
    ]);
  if (
    (methodName === "count" && groupName !== "vector") ||
    scopedKey === "core.count" ||
    scopedKey === "stats.count" ||
    methodName === "statsCount" ||
    scopedKey === "stats.statsCount"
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
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "valueColumn",
            "value_column",
            "targetColumn",
            "target_column",
          ]
        : []),
      ...(result["distinct"] === undefined ? ["distinct"] : []),
    ]);
  if (
    methodName === "statsBasic" ||
    scopedKey === "stats.statsBasic" ||
    methodName === "basic" ||
    scopedKey === "stats.basic" ||
    methodName === "average" ||
    scopedKey === "stats.average"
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
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "valueColumn",
            "value_column",
            "targetColumn",
            "target_column",
          ]
        : []),
    ]);
  if (
    (groupName === "vector" && methodName === "count") ||
    scopedKey === "vector.count" ||
    methodName === "vectorCount" ||
    scopedKey === "vector.vectorCount"
  )
    return new Set([
      "tableName",
      "table_name",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["dimensions"] === undefined || argKeys.length > 1
        ? ["dimensions", "dims", "dimension"]
        : []),
      "vectorColumn",
      "vector_column",
      "vectorCol",
      "vecCol",
      "vec_col",
      "embeddingColumn",
      "embedding_column",
      "embeddingCol",
      "embedding_col",
      "vecColumn",
      "vec_column",
      ...(result["vectorColumn"] === undefined || argKeys.length > 1
        ? ["column", "col"]
        : []),
    ]);
  if (
    (groupName === "vector" && methodName === "stats") ||
    scopedKey === "vector.stats" ||
    methodName === "vectorStats" ||
    scopedKey === "vector.vectorStats" ||
    (groupName !== "monitoring" && methodName === "stats")
  )
    return new Set([
      "tableName",
      "table_name",
      "tbl",
      ...(["table"].filter(
        () =>
          result["table"] === undefined ||
          argKeys.length > 1 ||
          Reflect.get(arg, "table") === result["table"],
      )),
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "where_clause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["sampleSize"] === undefined || argKeys.length > 1
        ? ["sampleSize", "sample", "sample_size", "limit", "maxRows", "max_rows"]
        : []),
      "vectorColumn",
      "vector_column",
      "vectorCol",
      "vecCol",
      "vec_col",
      "embeddingColumn",
      "embedding_column",
      "embeddingCol",
      "embedding_col",
      "vecColumn",
      "vec_column",
      ...(result["vectorColumn"] === undefined || argKeys.length > 1
        ? ["column", "col"]
        : []),
    ]);
  if (
    (groupName === "vector" &&
      (methodName === "search" ||
        methodName === "find" ||
        methodName === "query")) ||
    scopedKey === "vector.search" ||
    scopedKey === "vector.find" ||
    scopedKey === "vector.query" ||
    methodName === "vectorSearch" ||
    scopedKey === "vector.vectorSearch"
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
      "minSimilarity",
      "similarityThreshold",
      "maxDistance",
      "distanceThreshold",
      "maxDist",
      "returnColumns",
      "selectColumns",
      "columns",
      "select",
      "cols",
      "fields",
      "columnNames",
      "includeVector",
      "returnVector",
      "withVector",
      "vectorColumn",
      "vectorCol",
      "embeddingColumn",
      "vecColumn",
      ...(result["vectorColumn"] === undefined ? ["column", "col"] : []),
      ...(result["queryVector"] === undefined
        ? ["queryVector", "vector", "vec", "embedding", "query"]
        : []),
      ...(result["metric"] === undefined
        ? ["metric", "distanceMetric", "similarityMetric"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "maxResults", "maxRows", "topK", "top", "k"]
        : []),
      ...(["threshold"].filter((k) => {
        const v: unknown = Reflect.get(arg, k);
        return (
          typeof v === "number" ||
          (typeof v === "string" &&
            v.trim() !== "" &&
            Number.isFinite(Number(v.trim())))
        );
      })),
    ]);
  if (
    methodName === "checkVersion" ||
    scopedKey === "core.checkVersion" ||
    methodName === "conditionalUpdate" ||
    scopedKey === "core.conditionalUpdate"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "expectedVersion",
      "version",
      "rowId",
      "row_id",
      "idColumn",
      "id_column",
      "pk",
      "primaryKey",
      "database",
      "db",
      "alias",
      ...(["schema"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          argKeys.length > 1 ||
          (typeof v === "string" &&
            /^(?:main|temp)$/i.test(
              v
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim(),
            ))
        );
      })),
      ...("rowId" in arg || "row_id" in arg || "id" in arg
        ? ["column", "columnName"]
        : []),
      ...("idColumn" in arg ||
      "id_column" in arg ||
      "column" in arg ||
      "columnName" in arg ||
      "pk" in arg ||
      "primaryKey" in arg
        ? ["id"]
        : []),
    ]);
  if (
    methodName === "dateAdd" ||
    scopedKey === "core.dateAdd" ||
    methodName === "addDate" ||
    scopedKey === "core.addDate" ||
    methodName === "dateDiff" ||
    scopedKey === "core.dateDiff" ||
    methodName === "diffDate" ||
    scopedKey === "core.diffDate"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "limit",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      "selectColumns",
      "returnColumns",
      "columns",
      "cols",
      "fields",
      "columnNames",
      "select",
      "database",
      "db",
      "alias",
      "table",
      "tableName",
      "table_name",
      "tbl",
      ...(argKeys.length > 1 ? ["name"] : []),
      ...(["schema"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          argKeys.length > 1 ||
          (typeof v === "string" &&
            /^(?:main|temp)$/i.test(
              v
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim(),
            ))
        );
      })),
      ...(result["column"] !== undefined ||
      result["column1"] !== undefined ||
      result["columns"] !== undefined
        ? []
        : [
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "column1",
            "column2",
            "col1",
            "col2",
            "columnName1",
            "columnName2",
            "startColumn",
            "endColumn",
            "amount",
            "unit",
          ]),
    ]);
  return undefined;
}
