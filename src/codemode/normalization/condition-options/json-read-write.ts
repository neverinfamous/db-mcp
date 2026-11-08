export function getJsonCrudAndQueryConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "set" ||
    methodName === "put" ||
    scopedKey === "json.set" ||
    scopedKey === "json.put" ||
    methodName === "remove" ||
    scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") ||
    scopedKey === "json.delete" ||
    (groupName === "json" && methodName === "update") ||
    scopedKey === "json.update" ||
    methodName === "arrayAppend" ||
    methodName === "append" ||
    methodName === "push" ||
    scopedKey === "json.arrayAppend" ||
    scopedKey === "json.append" ||
    scopedKey === "json.push" ||
    methodName === "jsonbConvert" ||
    scopedKey === "json.jsonbConvert" ||
    methodName === "convert" ||
    scopedKey === "json.convert" ||
    methodName === "toJsonb" ||
    scopedKey === "json.toJsonb" ||
    methodName === "replace" ||
    scopedKey === "text.replace" ||
    methodName === "textReplace" ||
    scopedKey === "text.textReplace"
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
      "where_clause",
      "expectedVersion",
      "expected_version",
      "schema",
      "database",
      "db",
      "alias",
      ...(["version"].filter((k) => {
        const v: unknown = arg[k as keyof typeof arg];
        return (
          typeof v === "number" ||
          typeof v === "bigint" ||
          (typeof v === "string" && /^\s*-?\d+(?:\.\d+)?\s*$/.test(v)) ||
          argKeys.length > 1
        );
      })),
      ...((methodName === "set" ||
        methodName === "put" ||
        scopedKey === "json.set" ||
        scopedKey === "json.put" ||
        methodName === "remove" ||
        scopedKey === "json.remove" ||
        (groupName === "json" && methodName === "delete") ||
        scopedKey === "json.delete" ||
        (groupName === "json" && methodName === "update") ||
        scopedKey === "json.update" ||
        methodName === "arrayAppend" ||
        methodName === "append" ||
        methodName === "push" ||
        scopedKey === "json.arrayAppend" ||
        scopedKey === "json.append" ||
        scopedKey === "json.push" ||
        methodName === "jsonbConvert" ||
        scopedKey === "json.jsonbConvert" ||
        methodName === "convert" ||
        scopedKey === "json.convert" ||
        methodName === "toJsonb" ||
        scopedKey === "json.toJsonb" ||
        methodName === "replace" ||
        scopedKey === "text.replace" ||
        methodName === "textReplace" ||
        scopedKey === "text.textReplace") &&
      result["column"] === undefined
        ? [
            "column",
            "columnName",
            "col",
            "field",
            "columns",
            "columnNames",
            "cols",
            "fields",
            "jsonColumn",
            "dataColumn",
          ]
        : []),
      ...((methodName === "set" ||
        methodName === "put" ||
        scopedKey === "json.set" ||
        scopedKey === "json.put" ||
        (groupName === "json" && methodName === "update") ||
        scopedKey === "json.update") &&
      result["path"] === undefined &&
      result["sets"] === undefined
        ? [
            "path",
            "jsonPath",
            "arrayPath",
            "targetPath",
            "objectPath",
            "sets",
            "set",
            "updates",
            "entries",
            "value",
            "newValue",
            "data",
          ]
        : []),
      ...((methodName === "remove" ||
        scopedKey === "json.remove" ||
        (groupName === "json" && methodName === "delete") ||
        scopedKey === "json.delete") &&
      result["path"] === undefined &&
      result["paths"] === undefined
        ? [
            "path",
            "jsonPath",
            "arrayPath",
            "targetPath",
            "objectPath",
            "paths",
            "jsonPaths",
            "keys",
          ]
        : []),
      ...((methodName === "replace" ||
        scopedKey === "text.replace" ||
        methodName === "textReplace" ||
        scopedKey === "text.textReplace") &&
      result["search"] === undefined
        ? ["search", "searchPattern", "find", "from", "oldText"]
        : []),
      ...((methodName === "replace" ||
        scopedKey === "text.replace" ||
        methodName === "textReplace" ||
        scopedKey === "text.textReplace") &&
      result["replacement"] === undefined
        ? [
            "replacement",
            "replaceWith",
            "replace",
            "with",
            "newText",
            "to",
            "value",
          ]
        : []),
      ...((methodName === "arrayAppend" ||
        methodName === "append" ||
        methodName === "push" ||
        scopedKey === "json.arrayAppend" ||
        scopedKey === "json.append" ||
        scopedKey === "json.push") &&
      result["path"] === undefined
        ? [
            "path",
            "jsonPath",
            "arrayPath",
            "targetPath",
            "objectPath",
            "paths",
          ]
        : []),
    ]);
  if (
    methodName === "select" ||
    scopedKey === "json.select" ||
    (groupName === "json" &&
      (methodName === "query" ||
        methodName === "find" ||
        methodName === "filter" ||
        methodName === "search")) ||
    scopedKey === "json.query"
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
      ...(argKeys.length > 1 ? ["name"] : []),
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
      "schema",
      "database",
      "db",
      "alias",
      ...(result["column"] === undefined
        ? [
            "column",
            "columnName",
            "column_name",
            "col",
            "field",
            "jsonColumn",
            "json_column",
            "dataColumn",
            "data_column",
          ]
        : []),
      ...(result["paths"] !== undefined || result["selectPaths"] !== undefined
        ? []
        : [
            "paths",
            "path",
            "selectPaths",
            "selectPath",
            "jsonPath",
            "jsonPaths",
            "keys",
          ]),
      ...(result["filterPaths"] !== undefined ? [] : ["filterPaths", "filters"]),
    ]);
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
    methodName === "type" ||
    scopedKey === "json.type" ||
    methodName === "arrayLength" ||
    scopedKey === "json.arrayLength" ||
    methodName === "extract" ||
    scopedKey === "json.extract" ||
    methodName === "get" ||
    scopedKey === "json.get" ||
    methodName === "keys" ||
    scopedKey === "json.keys" ||
    methodName === "each" ||
    scopedKey === "json.each"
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
      "schema",
      "database",
      "db",
      "alias",
      ...(result["path"] !== undefined
        ? []
        : [
            "path",
            "jsonPath",
            "arrayPath",
            "targetPath",
            "objectPath",
            "selectPath",
            "selectPaths",
            "paths",
            "expr",
            "expression",
          ].filter((k) => {
            const v: unknown = arg[k as keyof typeof arg];
            return (
              (typeof v === "string" && v.trim().startsWith("$")) ||
              Array.isArray(v) ||
              v instanceof Set ||
              Object.prototype.toString.call(v) === "[object Set]" ||
              argKeys.length > 1
            );
          })),
    ]);
  if (
    methodName === "diff" ||
    scopedKey === "json.diff" ||
    methodName === "compare" ||
    scopedKey === "json.compare" ||
    methodName === "jsonDiff" ||
    scopedKey === "json.jsonDiff"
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
      "onlyDifferences",
      "diffOnly",
      "differencesOnly",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["path1"] !== undefined && result["path2"] !== undefined
        ? []
        : [
            "path1",
            "path2",
            "firstPath",
            "secondPath",
            "leftPath",
            "rightPath",
            "sourcePath",
            "targetPath",
            "fromPath",
            "toPath",
            "pathA",
            "pathB",
            "p1",
            "p2",
            "path",
            "jsonPath",
            "paths",
            "jsonPaths",
            "comparePaths",
          ].filter((k) => {
            const v: unknown = arg[k as keyof typeof arg];
            return (
              (typeof v === "string" && v.trim().startsWith("$")) ||
              Array.isArray(v) ||
              v instanceof Set ||
              Object.prototype.toString.call(v) === "[object Set]" ||
              argKeys.length > 1
            );
          })),
    ]);
  return undefined;
}
