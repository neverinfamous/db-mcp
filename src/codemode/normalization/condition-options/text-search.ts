export function getTextSearchConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "fuzzyMatch" ||
    scopedKey === "text.fuzzyMatch" ||
    methodName === "fuzzy" ||
    scopedKey === "text.fuzzy"
  )
    return new Set([
      "tableName",
      "tbl",
      "name",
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
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(result["search"] === undefined
        ? ["search", "query", "searchTerm", "term", "pattern", "text", "value"]
        : []),
      ...(result["maxDistance"] === undefined
        ? ["maxDistance", "distance", "maxDist", "editDistance", "threshold"]
        : []),
      ...(result["tokenize"] === undefined
        ? ["tokenize", "tokenized", "splitWords"]
        : []),
    ]);
  if (
    methodName === "phoneticMatch" ||
    scopedKey === "text.phoneticMatch" ||
    methodName === "phonetic" ||
    scopedKey === "text.phonetic"
  )
    return new Set([
      "tableName",
      "tbl",
      "name",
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
      "schema",
      "database",
      "db",
      "alias",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
          ]
        : []),
      ...(result["search"] === undefined
        ? ["search", "query", "searchTerm", "term", "pattern", "text", "value"]
        : []),
      ...(result["includeRowData"] === undefined
        ? ["includeRowData", "includeRow", "returnRowData", "fullRow"]
        : []),
      ...(result["algorithm"] === undefined
        ? [
            "algorithm",
            "algo",
            "phoneticAlgorithm",
            "method",
            ...(["type", "mode"].filter((k) => {
              const rawVal: unknown = Reflect.get(arg, k);
              return (
                typeof rawVal === "string" &&
                /^['"`]?\s*(?:soundex|metaphone)\s*['"`]?$/i.test(rawVal.trim())
              );
            })),
          ]
        : []),
    ]);
  if (
    methodName === "advancedSearch" ||
    scopedKey === "text.advancedSearch" ||
    (groupName === "text" && methodName === "search") ||
    scopedKey === "text.search" ||
    methodName === "multiSearch" ||
    scopedKey === "text.multiSearch"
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
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["column"] === undefined
        ? ["column", "columnName", "col", "field"]
        : []),
      ...(result["searchTerm"] === undefined
        ? ["searchTerm", "query", "search", "term", "q", "text", "value"]
        : []),
      ...(result["techniques"] === undefined
        ? [
            "techniques",
            "technique",
            "methods",
            ...(["method"].filter((k) => {
              const v: unknown = Reflect.get(arg, k);
              return (
                Array.isArray(v) ||
                (typeof v === "string" &&
                  /^(?:exact|fuzzy|phonetic)(?:\s*,\s*(?:exact|fuzzy|phonetic))*$/i.test(
                    v.trim(),
                  )) ||
                argKeys.length > 1
              );
            })),
          ]
        : []),
      ...(result["fuzzyThreshold"] === undefined
        ? [
            "fuzzyThreshold",
            "threshold",
            "minSimilarity",
            "similarityThreshold",
          ]
        : []),
      ...(result["includeFacets"] === undefined
        ? ["includeFacets", "facets", "returnFacets"]
        : []),
    ]);
  if (
    methodName === "hybridSearch" ||
    scopedKey === "text.hybridSearch" ||
    methodName === "hybrid" ||
    scopedKey === "text.hybrid" ||
    methodName === "rrfSearch" ||
    scopedKey === "text.rrfSearch" ||
    methodName === "rrf" ||
    scopedKey === "text.rrf"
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
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      ...(result["query"] === undefined
        ? ["query", "searchTerm", "search", "text", "term", "q"]
        : []),
      ...(result["vectorColumn"] === undefined
        ? [
            "vectorColumn",
            "vectorCol",
            "vecCol",
            "embeddingColumn",
            "vecColumn",
            "column",
            "columnName",
            "col",
            "vector",
          ]
        : []),
      ...(result["queryVector"] === undefined
        ? ["queryVector", "embedding", "vec", "vector"]
        : []),
      ...(result["ftsTable"] === undefined
        ? ["ftsTable", "fts", "ftsIndex"]
        : []),
      ...(result["rrfK"] === undefined ? ["rrfK", "k"] : []),
      ...(result["ftsWeight"] === undefined
        ? ["ftsWeight", "textWeight"]
        : []),
      ...(result["vectorWeight"] === undefined
        ? ["vectorWeight", "vecWeight", "embeddingWeight"]
        : []),
      ...(result["metric"] === undefined
        ? ["metric", "distanceMetric", "similarityMetric"]
        : []),
    ]);
  return undefined;
}
