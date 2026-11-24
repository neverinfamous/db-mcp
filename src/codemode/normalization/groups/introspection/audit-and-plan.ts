import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import { normalizeIndexAuditPositionals } from "./audit-and-plan-helpers.js";

const isBlankSqlArg = (v: unknown): boolean =>
  typeof v === "string" &&
  v
    .trim()
    .replace(/^([`"'])(.*)\1$/, "$2")
    .trim() === "";

const isScalarStringBindVal = (
  s: string,
  bindArgsCount: number,
  hasUnquotedQMark: boolean,
  hasNamedPlaceholder: boolean,
  qMarkCount: number,
): boolean => {
  if (bindArgsCount >= 2) return true;
  const trimmed = s.trim();
  if (!/^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(trimmed)) return true;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return (
        hasUnquotedQMark &&
        !hasNamedPlaceholder &&
        parsed.length !== qMarkCount
      );
    }
    if (typeof parsed === "object" && parsed !== null) {
      return hasUnquotedQMark && !hasNamedPlaceholder;
    }
    return true;
  } catch {
    return hasUnquotedQMark;
  }
};

const normalizeQueryPlanPositionals = (initialArgs: unknown[]): unknown[] => {
  let args = initialArgs;
  if (
    typeof args[1] === "string" &&
    !isBlankSqlArg(args[1]) &&
    (args[0] === undefined || args[0] === null || isBlankSqlArg(args[0]))
  ) {
    args = [args[1], ...args.slice(2)];
  } else if (
    typeof args[1] === "string" &&
    !isBlankSqlArg(args[1]) &&
    isRecord(args[0]) &&
    !isBinaryOrDateValue(args[0])
  ) {
    const arg0 = args[0];
    const hasValidQueryInArg0 = [
      "query",
      "sql",
      "statement",
      "q",
      "sqlQuery",
      "sql_query",
    ].some((k) => typeof arg0[k] === "string" && !isBlankSqlArg(arg0[k]));
    if (!hasValidQueryInArg0) {
      args = [args[1], ...args.slice(2), arg0];
    }
  }
  if (args.length < 2 || typeof args[0] !== "string") {
    return args;
  }
  const unquotedSql = args[0].replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
    " ",
  );
  const qMarks = unquotedSql.match(/\?(?:\d+)?/g);
  const qMarkCount = qMarks ? qMarks.length : 0;
  const hasUnquotedQMark = qMarkCount > 0;
  const hasNamedPlaceholder = /[:$@][A-Za-z_][A-Za-z0-9_]*/.test(unquotedSql);
  const lastArg = args[args.length - 1];
  const hasTrailingOpts =
    args.length >= 3 && isRecord(lastArg) && !isBinaryOrDateValue(lastArg);
  const bindArgsCount = hasTrailingOpts ? args.length - 2 : args.length - 1;
  const v = args[1];
  const isScalarBindVal =
    typeof v === "number" ||
    typeof v === "bigint" ||
    typeof v === "boolean" ||
    (v === null && (args.length >= 3 || hasUnquotedQMark)) ||
    v instanceof Date ||
    Object.prototype.toString.call(v) === "[object Date]" ||
    v instanceof Uint8Array ||
    Object.prototype.toString.call(v) === "[object Uint8Array]" ||
    (typeof Buffer !== "undefined" && Buffer.isBuffer(v)) ||
    (typeof v === "string" &&
      isScalarStringBindVal(
        v,
        bindArgsCount,
        hasUnquotedQMark,
        hasNamedPlaceholder,
        qMarkCount,
      ));
  if (!isScalarBindVal) {
    return args;
  }
  return hasTrailingOpts
    ? [args[0], args.slice(1, -1), lastArg]
    : [args[0], args.slice(1)];
};

export function normalizeIntrospectionAuditAndPlan(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;
  if (
    (methodName === "queryPlan" ||
      methodName === "plan" ||
      methodName === "explain" ||
      scopedKey === "introspection.queryPlan" ||
      scopedKey === "introspection.plan" ||
      scopedKey === "introspection.explain" ||
      methodName === "explainQuery" ||
      scopedKey === "performance.explainQuery" ||
      scopedKey === "performance.explain" ||
      scopedKey === "performance.plan" ||
      methodName === "queryCost" ||
      methodName === "cost" ||
      scopedKey === "performance.queryCost" ||
      scopedKey === "performance.cost") &&
    args.length >= 2
  ) {
    args = normalizeQueryPlanPositionals(args);
  }
  if (
    methodName === "indexAudit" ||
    methodName === "audit" ||
    scopedKey === "introspection.indexAudit" ||
    scopedKey === "introspection.audit" ||
    scopedKey === "introspection.indexes"
  ) {
    const resolved = normalizeIndexAuditPositionals(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
