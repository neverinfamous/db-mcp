/**
 * db-mcp - Array Mapping Object Parameter Guards: Conditions and Parameters
 *
 * Extracted from normalizeArgs positional array mapping (L25549–25728).
 */

import { isRecord } from "../../../utils/type-guards.js";

export function shouldBreakConditionsOrParamsObjectParam(
  key: string,
  arg: Record<string, unknown>,
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  getConditionOptionKeysFn: (
    methodName: string,
    scopedKey: string | undefined,
    groupName: string | undefined,
    result: Record<string, unknown>,
    arg: Record<string, unknown>,
    argKeys: string[],
  ) => Set<string>,
): boolean {
  if (key === "conditions") {
    const allowedWhereCondKeys = new Set([
      "column",
      "col",
      "field",
      "columnName",
      "column_name",
      "operator",
      "op",
      "value",
      "val",
      "values",
      "isExpression",
      "is_expression",
      "rawExpression",
      "raw_expression",
    ]);
    const isWhereCond =
      ("column" in arg || "field" in arg || "col" in arg) &&
      ("operator" in arg ||
        "op" in arg ||
        ((result["column"] !== undefined ||
          !(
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
          )) &&
          ("value" in arg || "val" in arg))) &&
      Object.keys(arg).every((k) => allowedWhereCondKeys.has(k));
    if (!isWhereCond) {
      const argKeys = Object.keys(arg);
      const conditionOptionKeys = getConditionOptionKeysFn(
        methodName,
        scopedKey,
        groupName,
        result,
        arg,
        argKeys,
      );
      if (
        argKeys.length > 0 &&
        argKeys.every((k) =>
          conditionOptionKeys.has(
            k.replace(/_([a-z])/g, (_, letter: string) =>
              letter.toUpperCase(),
            ),
          ),
        )
      ) {
        return true; // It contains tool options rather than a condition map
      }
    }
  }
  if (key === "params" || key === "parameters") {
    const argKeys = Object.keys(arg);
    const queryOptionKeys = new Set([
      "limit",
      "maxRows",
      "max_rows",
      "maxResults",
      "max_results",
      "cursor",
      "stream",
      "chunkSize",
      "chunk_size",
      "expectedVersion",
      "expected_version",
      "version",
      "params",
      "parameters",
      "queryParams",
      "query_params",
      "values",
      "args",
      "query",
      "sql",
      "statement",
      "q",
      "sqlQuery",
      "sql_query",
    ]);
    const rawSqlStr = typeof args[0] === "string" ? args[0] : "";
    const unquotedSqlStr = rawSqlStr.replace(
      /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
      " ",
    );
    const wrappedParamKeys = [
      "params",
      "parameters",
      "queryParams",
      "query_params",
      "values",
      "args",
    ] as const;
    const hasWrappedParams = wrappedParamKeys.some((wk) => {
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
      if (new RegExp(`[:$@]${wk}\\b`).test(unquotedSqlStr)) {
        if (
          val instanceof Map ||
          Object.prototype.toString.call(val) === "[object Map]"
        ) {
          const mapVal = val as Map<unknown, unknown>;
          return (
            mapVal.has(wk) ||
            mapVal.has(`:${wk}`) ||
            mapVal.has(`$${wk}`) ||
            mapVal.has(`@${wk}`)
          );
        }
        return (
          isRecord(val) &&
          (wk in val ||
            `:${wk}` in val ||
            `$${wk}` in val ||
            `@${wk}` in val)
        );
      }
      return true;
    });
    if (
      argKeys.length > 0 &&
      argKeys.every((k) => queryOptionKeys.has(k)) &&
      (hasWrappedParams ||
        argKeys.every(
          (k) =>
            !new RegExp(`[:$@]${k.replace(/^[:$@]/, "")}\\b`).test(
              unquotedSqlStr,
            ),
        ))
    ) {
      return true; // It contains tool options rather than named SQL bind parameters
    }
  }
  return false;
}
