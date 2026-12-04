import { isSetLikeValue } from "../primitives.js";

const WRITE_TABLE_KEYS = ["tableName", "tbl", "collection", "collectionName"];
const BASE_PAGINATION_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause",
  "limit", "maxResults", "maxRows", "topK", "offset", "skip", "pageOffset",
  "schema", "database", "db", "alias",
];
const JSON_PATH_PREFIX_KEYS = ["path", "jsonPath", "arrayPath", "targetPath", "objectPath"];

function isNumericOrMultiArg(
  arg: Record<string, unknown> | object,
  argKeys: string[],
): (k: string) => boolean {
  return (k: string) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
      argKeys.length > 1
    );
  };
}

function isJsonPathOrCollection(
  arg: Record<string, unknown> | object,
  argKeys: string[],
): (k: string) => boolean {
  return (k: string) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      (typeof v === "string" && v.trim().startsWith("$")) ||
      Array.isArray(v) ||
      isSetLikeValue(v) ||
      argKeys.length > 1
    );
  };
}

function getJsonWriteKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const isSetUpdate =
    methodName === "set" || methodName === "put" ||
    scopedKey === "json.set" || scopedKey === "json.put" ||
    (groupName === "json" && methodName === "update") || scopedKey === "json.update";
  const isRemoveDel =
    methodName === "remove" || scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") || scopedKey === "json.delete";
  const isReplaceText =
    methodName === "replace" || scopedKey === "text.replace" ||
    methodName === "textReplace" || scopedKey === "text.textReplace";
  const isAppend =
    methodName === "arrayAppend" || methodName === "append" || methodName === "push" ||
    scopedKey === "json.arrayAppend" || scopedKey === "json.append" || scopedKey === "json.push";
  const allowTable =
    result["table"] === undefined || argKeys.length > 1 || Reflect.get(arg, "table") === result["table"];

  return new Set([
    ...WRITE_TABLE_KEYS,
    ...(allowTable ? ["table"] : []),
    "conditions", "condition", "filter", "where", "whereClause", "where_clause",
    "expectedVersion", "expected_version", "schema", "database", "db", "alias",
    ...(["version"].filter(isNumericOrMultiArg(arg, argKeys))),
    ...(result["column"] === undefined
      ? ["column", "columnName", "col", "field", "columns", "columnNames", "cols", "fields", "jsonColumn", "dataColumn"]
      : []),
    ...(isSetUpdate && result["path"] === undefined && result["sets"] === undefined
      ? [...JSON_PATH_PREFIX_KEYS, "sets", "set", "updates", "entries", "value", "newValue", "data"]
      : []),
    ...(isRemoveDel && result["path"] === undefined && result["paths"] === undefined
      ? [...JSON_PATH_PREFIX_KEYS, "paths", "jsonPaths", "keys"]
      : []),
    ...(isReplaceText && result["search"] === undefined
      ? ["search", "searchPattern", "find", "from", "oldText"]
      : []),
    ...(isReplaceText && result["replacement"] === undefined
      ? ["replacement", "replaceWith", "replace", "with", "newText", "to", "value"]
      : []),
    ...(isAppend && result["path"] === undefined ? [...JSON_PATH_PREFIX_KEYS, "paths"] : []),
  ]);
}

function getJsonQuerySelectKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined || argKeys.length > 1 || Reflect.get(arg, "table") === result["table"];
  return new Set([
    "tableName", "table_name", "tbl",
    ...(allowTable ? ["table"] : []),
    ...(argKeys.length > 1 ? ["name"] : []),
    ...BASE_PAGINATION_KEYS,
    ...(result["column"] === undefined
      ? ["column", "columnName", "column_name", "col", "field", "jsonColumn", "json_column", "dataColumn", "data_column"]
      : []),
    ...(result["paths"] !== undefined || result["selectPaths"] !== undefined
      ? []
      : ["paths", "path", "selectPaths", "selectPath", "jsonPath", "jsonPaths", "keys"]),
    ...(result["filterPaths"] !== undefined ? [] : ["filterPaths", "filters"]),
  ]);
}

export function getJsonCrudAndQueryConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  const isCrudWrite =
    methodName === "set" || methodName === "put" || scopedKey === "json.set" || scopedKey === "json.put" ||
    methodName === "remove" || scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") || scopedKey === "json.delete" ||
    (groupName === "json" && methodName === "update") || scopedKey === "json.update" ||
    methodName === "arrayAppend" || methodName === "append" || methodName === "push" ||
    scopedKey === "json.arrayAppend" || scopedKey === "json.append" || scopedKey === "json.push" ||
    methodName === "jsonbConvert" || scopedKey === "json.jsonbConvert" ||
    methodName === "convert" || scopedKey === "json.convert" ||
    methodName === "toJsonb" || scopedKey === "json.toJsonb" ||
    methodName === "replace" || scopedKey === "text.replace" ||
    methodName === "textReplace" || scopedKey === "text.textReplace";
  if (isCrudWrite) {
    return getJsonWriteKeys(methodName, scopedKey, groupName, result, arg, argKeys);
  }
  if (
    methodName === "select" || scopedKey === "json.select" ||
    (groupName === "json" &&
      (methodName === "query" || methodName === "find" || methodName === "filter" || methodName === "search")) ||
    scopedKey === "json.query"
  ) {
    return getJsonQuerySelectKeys(result, arg, argKeys);
  }
  return undefined;
}

export function getJsonInspectAndDiffConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  _groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "type" || scopedKey === "json.type" ||
    methodName === "arrayLength" || scopedKey === "json.arrayLength" ||
    methodName === "extract" || scopedKey === "json.extract" ||
    methodName === "get" || scopedKey === "json.get" ||
    methodName === "keys" || scopedKey === "json.keys" ||
    methodName === "each" || scopedKey === "json.each"
  ) {
    return new Set([
      ...BASE_PAGINATION_KEYS,
      ...(result["path"] !== undefined
        ? []
        : [...JSON_PATH_PREFIX_KEYS, "selectPath", "selectPaths", "paths", "expr", "expression"]
            .filter(isJsonPathOrCollection(arg, argKeys))),
    ]);
  }
  if (
    methodName === "diff" || scopedKey === "json.diff" ||
    methodName === "compare" || scopedKey === "json.compare" ||
    methodName === "jsonDiff" || scopedKey === "json.jsonDiff"
  ) {
    return new Set([
      ...BASE_PAGINATION_KEYS,
      "onlyDifferences", "diffOnly", "differencesOnly",
      ...(result["path1"] !== undefined && result["path2"] !== undefined
        ? []
        : [
            "path1", "path2", "firstPath", "secondPath", "leftPath", "rightPath",
            "sourcePath", "targetPath", "fromPath", "toPath", "pathA", "pathB",
            "p1", "p2", "path", "jsonPath", "paths", "jsonPaths", "comparePaths",
          ].filter(isJsonPathOrCollection(arg, argKeys))),
    ]);
  }
  return undefined;
}
