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

const JSON_COL_KEYS = ["column", "columnName", "col", "field", "jsonColumn", "dataColumn"];
const JSON_TBL_KEYS = ["tableName", "tbl", "collection", "collectionName"];
const BASE_COND_KEYS = ["conditions", "condition", "filter", "where", "whereClause"];

function isNumericOrMultiArg(
  arg: Record<string, unknown> | object,
  argKeys: string[],
  allowBigInt: boolean,
): (k: string) => boolean {
  return (k: string) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      typeof v === "number" ||
      (allowBigInt && typeof v === "bigint") ||
      (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
      argKeys.length > 1
    );
  };
}

function getJsonStorageOrScanKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined ||
    argKeys.length > 1 ||
    Reflect.get(arg, "table") === result["table"];
  return new Set([
    ...JSON_TBL_KEYS,
    ...(allowTable ? ["table"] : []),
    ...BASE_COND_KEYS,
    "sampleSize", "maxRows", "maxResults", "topK", "schema", "database", "db", "alias",
    ...(result["column"] === undefined ? JSON_COL_KEYS : []),
    ...(["sample", "limit"].filter(isNumericOrMultiArg(arg, argKeys, true))),
  ]);
}

function getJsonNormalizeColKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined ||
    argKeys.length > 1 ||
    Reflect.get(arg, "table") === result["table"];
  return new Set([
    ...JSON_TBL_KEYS,
    ...(allowTable ? ["table"] : []),
    ...BASE_COND_KEYS,
    "outputFormat", "targetFormat", "expectedVersion", "schema", "database", "db", "alias",
    ...(["format", "mode"].filter((k) => {
      if (result["outputFormat"] === undefined) return true;
      const v: unknown = Reflect.get(arg, k);
      return typeof v === "string" && /^(?:preserve|text|jsonb)$/i.test(v.trim());
    })),
    ...(result["column"] === undefined ? JSON_COL_KEYS : []),
    ...(["version"].filter(isNumericOrMultiArg(arg, argKeys, true))),
  ]);
}

function getJsonMergeOrPatchKeys(
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  return new Set([
    ...BASE_COND_KEYS,
    "expectedVersion",
    ...(["version"].filter(isNumericOrMultiArg(arg, argKeys, false))),
    ...(["deep", "deepMerge", "recursive"].filter((k) => {
      const v: unknown = Reflect.get(arg, k);
      return (
        typeof v === "boolean" ||
        (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim())) ||
        argKeys.length > 1
      );
    })),
  ]);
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
    methodName === "storageInfo" || scopedKey === "json.storageInfo" ||
    (groupName === "json" && methodName === "storage") || scopedKey === "json.storage" ||
    methodName === "securityScan" || scopedKey === "json.securityScan" ||
    (groupName === "json" && methodName === "scan") || scopedKey === "json.scan"
  ) {
    return getJsonStorageOrScanKeys(result, arg, argKeys);
  }
  if (
    methodName === "normalizeColumn" || scopedKey === "json.normalizeColumn" ||
    (groupName === "json" && methodName === "normalize") || scopedKey === "json.normalize"
  ) {
    return getJsonNormalizeColKeys(result, arg, argKeys);
  }
  if (
    methodName === "merge" || methodName === "patch" ||
    scopedKey === "json.merge" || scopedKey === "json.patch"
  ) {
    return getJsonMergeOrPatchKeys(arg, argKeys);
  }
  return undefined;
}
