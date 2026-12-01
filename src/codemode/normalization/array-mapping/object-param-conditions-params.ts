/**
 * db-mcp - Array Mapping Object Parameter Guards: Conditions and Parameters
 *
 * Extracted from normalizeArgs positional array mapping (L25549–25728).
 */

import { isRecord } from "../../../utils/type-guards.js";
import { isMapLikeValue } from "../primitives.js";

const ALLOWED_WHERE_COND_KEYS = new Set([
  "column", "col", "field", "columnName", "column_name",
  "operator", "op", "value", "val", "values",
  "isExpression", "is_expression", "rawExpression", "raw_expression",
]);

const QUERY_OPTION_KEYS = new Set([
  "limit", "maxRows", "max_rows", "maxResults", "max_results",
  "cursor", "stream", "chunkSize", "chunk_size",
  "expectedVersion", "expected_version", "version",
  "params", "parameters", "queryParams", "query_params",
  "values", "args", "query", "sql", "statement", "q",
  "sqlQuery", "sql_query",
]);

const WRAPPED_PARAM_KEYS = [
  "params", "parameters", "queryParams", "query_params", "values", "args",
] as const;

const PLACEHOLDER_REGEX_BY_KEY = new Map<string, RegExp>();
for (const key of QUERY_OPTION_KEYS) {
  const bare = key.replace(/^[:$@]/, "");
  PLACEHOLDER_REGEX_BY_KEY.set(bare, new RegExp(`[:$@]${bare}\\b`));
}
for (const wk of WRAPPED_PARAM_KEYS) {
  if (!PLACEHOLDER_REGEX_BY_KEY.has(wk)) {
    PLACEHOLDER_REGEX_BY_KEY.set(wk, new RegExp(`[:$@]${wk}\\b`));
  }
}

function hasNamedPlaceholder(unquotedSqlStr: string, rawKey: string): boolean {
  if (
    !unquotedSqlStr.includes(":") &&
    !unquotedSqlStr.includes("$") &&
    !unquotedSqlStr.includes("@")
  ) {
    return false;
  }
  const bare = rawKey.replace(/^[:$@]/, "");
  const re = PLACEHOLDER_REGEX_BY_KEY.get(bare);
  return re !== undefined ? re.test(unquotedSqlStr) : false;
}

type GetConditionOptionKeysFn = (
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown>,
  argKeys: string[],
) => ReadonlySet<string>;

const SQL_STRIP_LITERALS_AND_COMMENTS_RE =
  /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g;

function isPlainSetOrTextMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  return (
    methodName === "set" ||
    methodName === "put" ||
    scopedKey === "json.set" ||
    scopedKey === "json.put" ||
    (groupName === "json" && methodName === "update") ||
    scopedKey === "json.update" ||
    methodName === "arrayAppend" ||
    methodName === "append" ||
    methodName === "push" ||
    scopedKey === "json.arrayAppend" ||
    scopedKey === "json.append" ||
    scopedKey === "json.push" ||
    methodName === "replace" ||
    scopedKey === "text.replace" ||
    methodName === "textReplace" ||
    scopedKey === "text.textReplace" ||
    methodName === "fuzzyMatch" ||
    scopedKey === "text.fuzzyMatch" ||
    methodName === "fuzzy" ||
    scopedKey === "text.fuzzy" ||
    methodName === "phoneticMatch" ||
    scopedKey === "text.phoneticMatch" ||
    methodName === "phonetic" ||
    scopedKey === "text.phonetic" ||
    methodName === "advancedSearch" ||
    scopedKey === "text.advancedSearch" ||
    methodName === "multiSearch" ||
    scopedKey === "text.multiSearch"
  );
}

function isConditionsOptionsObject(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  getConditionOptionKeysFn: GetConditionOptionKeysFn,
): boolean {
  const isWhereCond =
    ("column" in arg || "field" in arg || "col" in arg) &&
    ("operator" in arg ||
      "op" in arg ||
      ((result["column"] !== undefined ||
        !isPlainSetOrTextMethod(methodName, scopedKey, groupName)) &&
        ("value" in arg || "val" in arg))) &&
    Object.keys(arg).every((k) => ALLOWED_WHERE_COND_KEYS.has(k));
  if (isWhereCond) return false;

  const argKeys = Object.keys(arg);
  if (argKeys.length === 0) return false;
  const conditionOptionKeys = getConditionOptionKeysFn(
    methodName,
    scopedKey,
    groupName,
    result,
    arg,
    argKeys,
  );
  return argKeys.every((k) =>
    conditionOptionKeys.has(
      k.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()),
    ),
  );
}

function isWrappedBindParam(
  arg: Record<string, unknown>,
  wk: (typeof WRAPPED_PARAM_KEYS)[number],
  unquotedSqlStr: string,
): boolean {
  if (!(wk in arg)) return false;
  const val: unknown = Reflect.get(arg, wk);
  const isSetOrMapOrTypedArray =
    val instanceof Set ||
    val instanceof Map ||
    (ArrayBuffer.isView(val) &&
      !(val instanceof DataView) &&
      !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
      !(val instanceof Uint8Array)) ||
    /^\[object (?:Set|Map|(?:BigInt|BigUint|Int|Uint|Float)(?:8|16|32|64)(?:Clamped)?Array)\]$/.test(
      Object.prototype.toString.call(val),
    );
  const isJsonParamsStr =
    typeof val === "string" &&
    /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(val.trim());
  if (
    !Array.isArray(val) &&
    !isRecord(val) &&
    !isSetOrMapOrTypedArray &&
    !isJsonParamsStr
  ) {
    return false;
  }
  if (!hasNamedPlaceholder(unquotedSqlStr, wk)) return true;
  if (isMapLikeValue(val)) {
    return (
      val.has(wk) ||
      val.has(`:${wk}`) ||
      val.has(`$${wk}`) ||
      val.has(`@${wk}`)
    );
  }
  return (
    isRecord(val) &&
    (wk in val || `:${wk}` in val || `$${wk}` in val || `@${wk}` in val)
  );
}

function isParamsOptionsObject(
  arg: Record<string, unknown>,
  args: unknown[],
): boolean {
  const argKeys = Object.keys(arg);
  if (argKeys.length === 0 || !argKeys.every((k) => QUERY_OPTION_KEYS.has(k))) {
    return false;
  }
  const rawSqlStr = typeof args[0] === "string" ? args[0] : "";
  const unquotedSqlStr = rawSqlStr.replace(
    SQL_STRIP_LITERALS_AND_COMMENTS_RE,
    " ",
  );
  const hasWrappedParams = WRAPPED_PARAM_KEYS.some((wk) =>
    isWrappedBindParam(arg, wk, unquotedSqlStr),
  );
  return (
    hasWrappedParams ||
    argKeys.every((k) => !hasNamedPlaceholder(unquotedSqlStr, k))
  );
}

export function shouldBreakConditionsOrParamsObjectParam(
  key: string,
  arg: Record<string, unknown>,
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  getConditionOptionKeysFn: GetConditionOptionKeysFn,
): boolean {
  if (
    key === "conditions" &&
    isConditionsOptionsObject(
      arg,
      methodName,
      scopedKey,
      groupName,
      result,
      getConditionOptionKeysFn,
    )
  ) {
    return true;
  }
  if (
    (key === "params" || key === "parameters") &&
    isParamsOptionsObject(arg, args)
  ) {
    return true;
  }
  return false;
}
