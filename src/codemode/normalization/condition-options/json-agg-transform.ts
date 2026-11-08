export function getJsonGroupConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  _arg: Record<string, unknown> | object,
  _argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "groupArray" ||
    scopedKey === "json.groupArray" ||
    methodName === "groupObject" ||
    scopedKey === "json.groupObject"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "limit",
      "maxResults",
      "maxRows",
      "topK",
      "offset",
      "skip",
      "pageOffset",
      "allowExpressions",
      "allowExpression",
      "expressions",
      "rawExpression",
      "schema",
      "database",
      "db",
      "alias",
      ...(methodName === "groupObject" || scopedKey === "json.groupObject"
        ? [
            "aggregateFunction",
            "aggregate",
            "agg",
            "aggFunction",
            ...(result["keyColumn"] === undefined
              ? ["keyColumn", "keyCol", "keyColumnName", "key"]
              : []),
          ]
        : []),
      ...(result["groupByColumn"] === undefined
        ? ["groupByColumn", "groupBy", "groupColumn", "group"]
        : []),
      ...(result["valueColumn"] === undefined
        ? [
            "valueColumn",
            "valColumn",
            "valueCol",
            "valueColumnName",
            "column",
            "columnName",
            "col",
            "value",
          ]
        : []),
    ]);
  return undefined;
}

export function getJsonStorageAndMergeConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "storageInfo" ||
    scopedKey === "json.storageInfo" ||
    (groupName === "json" && methodName === "storage") ||
    scopedKey === "json.storage" ||
    methodName === "securityScan" ||
    scopedKey === "json.securityScan" ||
    (groupName === "json" && methodName === "scan") ||
    scopedKey === "json.scan"
  )
    return new Set([
      "tableName",
      "tbl",
      "collection",
      "collectionName",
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
      "sampleSize",
      "maxRows",
      "maxResults",
      "topK",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "jsonColumn",
            "dataColumn",
          ]
        : []),
      ...(["sample", "limit"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "number" ||
          typeof v === "bigint" ||
          (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
          argKeys.length > 1
        );
      })),
    ]);
  if (
    methodName === "normalizeColumn" ||
    scopedKey === "json.normalizeColumn" ||
    (groupName === "json" && methodName === "normalize") ||
    scopedKey === "json.normalize"
  )
    return new Set([
      "tableName",
      "tbl",
      "collection",
      "collectionName",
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
      "outputFormat",
      "targetFormat",
      "expectedVersion",
      "schema",
      "database",
      "db",
      "alias",
      ...(["format", "mode"].filter((k) => {
        if (result["outputFormat"] === undefined) {
          return true;
        }
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "string" && /^(?:preserve|text|jsonb)$/i.test(v.trim())
        );
      })),
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "jsonColumn",
            "dataColumn",
          ]
        : []),
      ...(["version"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "number" ||
          typeof v === "bigint" ||
          (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
          argKeys.length > 1
        );
      })),
    ]);
  if (
    methodName === "merge" ||
    methodName === "patch" ||
    scopedKey === "json.merge" ||
    scopedKey === "json.patch"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "expectedVersion",
      ...(["version"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "number" ||
          (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
          argKeys.length > 1
        );
      })),
      ...(["deep", "deepMerge", "recursive"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "boolean" ||
          (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim())) ||
          argKeys.length > 1
        );
      })),
    ]);
  return undefined;
}
