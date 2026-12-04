const REGEX_BASE_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause",
  "schema", "database", "db", "alias", "tableName", "tbl",
  "limit", "maxResults", "maxRows", "topK", "offset", "skip",
];

function getRegexExtractMatchKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined || argKeys.length > 1 || Reflect.get(arg, "table") === result["table"];
  return new Set([
    ...REGEX_BASE_KEYS, "name",
    ...(allowTable ? ["table"] : []),
    "includeRowData", "includeRow", "returnRowData", "fullRow",
    "flags", "regexFlags", "groupIndex", "captureGroup", "invertMatch", "invert", "negate",
    ...(result["pattern"] === undefined ? ["pattern", "regex", "regexp", "expr", "expression"] : []),
    ...(result["column"] === undefined
      ? ["column", "columnName", "col", "field", "columns", "columnNames", "cols", "fields"]
      : []),
    ...(result["groupIndex"] === undefined
      ? ["group", "index"].filter((k) => {
          const v: unknown = Reflect.get(arg, k);
          return typeof v === "number" || typeof v === "bigint" || (typeof v === "string" && /^\s*-?\d+\s*$/.test(v));
        })
      : []),
    ...(result["invertMatch"] === undefined
      ? ["not"].filter((k) => {
          const v: unknown = Reflect.get(arg, k);
          return (
            typeof v === "boolean" || v === 1 || v === 0 || v === 1n || v === 0n ||
            (typeof v === "string" && /^(?:true|false|1|0)$/i.test(v.trim().replace(/^["'`]+|["'`]+$/g, "").trim()))
          );
        })
      : []),
  ]);
}

function getTextRegexSplitKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined || argKeys.length > 1 || Reflect.get(arg, "table") === result["table"];
  return new Set([
    ...REGEX_BASE_KEYS,
    ...(allowTable ? ["table"] : []),
    "delimiter", "delim", "sep", "separator", "maxSplits", "maxParts", "trim", "trimParts",
    ...(result["column"] === undefined ? ["column", "columnName", "col", "field"] : []),
  ]);
}

function getTextRegexConcatKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> {
  const allowTable =
    result["table"] === undefined || argKeys.length > 1 || Reflect.get(arg, "table") === result["table"];
  return new Set([
    ...REGEX_BASE_KEYS,
    ...(allowTable ? ["table"] : []),
    "separator", "sep", "delim", "delimiter", "includeSource", "includeColumns",
    ...(result["columns"] === undefined
      ? ["columns", "columnNames", "cols", "fields", "column", "columnName", "col", "field"]
      : []),
  ]);
}

export function getTextRegexConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "regexExtract" || scopedKey === "text.regexExtract" ||
    (groupName === "text" && methodName === "extract") || scopedKey === "text.extract" ||
    methodName === "regexMatch" || scopedKey === "text.regexMatch" ||
    methodName === "match" || scopedKey === "text.match" ||
    methodName === "regex" || scopedKey === "text.regex"
  ) {
    return getRegexExtractMatchKeys(result, arg, argKeys);
  }
  if (
    methodName === "split" || scopedKey === "text.split" ||
    methodName === "textSplit" || scopedKey === "text.textSplit"
  ) {
    return getTextRegexSplitKeys(result, arg, argKeys);
  }
  if (
    methodName === "concat" || scopedKey === "text.concat" ||
    methodName === "textConcat" || scopedKey === "text.textConcat"
  ) {
    return getTextRegexConcatKeys(result, arg, argKeys);
  }
  return undefined;
}
