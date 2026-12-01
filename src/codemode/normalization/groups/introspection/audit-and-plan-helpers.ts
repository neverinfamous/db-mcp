/**
 * db-mcp - Introspection Query Plan & Index Audit Positional Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import {
  isIntrospectionBoolLike,
  isIntrospectionMapLike,
  isIntrospectionSetLike,
  stripIntrospectionQuotes,
} from "./analysis-helpers.js";

const SQL_STRIP_LITERALS_AND_COMMENTS_RE =
  /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g;
const SQL_QMARK_RE = /\?(?:\d+)?/g;
const PLACEHOLDER_REGEX_CACHE = new Map<string, RegExp>();
const MAX_PLACEHOLDER_REGEX_CACHE = 256;

function matchesSqlPlaceholder(unquotedSql: string, rawKey: string): boolean {
  const bare = rawKey.replace(/^[:$@]/, "");
  let re = PLACEHOLDER_REGEX_CACHE.get(bare);
  if (re === undefined) {
    re = new RegExp(`[:$@]${bare.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    if (PLACEHOLDER_REGEX_CACHE.size >= MAX_PLACEHOLDER_REGEX_CACHE) {
      const oldest = PLACEHOLDER_REGEX_CACHE.keys().next().value;
      if (oldest !== undefined) PLACEHOLDER_REGEX_CACHE.delete(oldest);
    }
    PLACEHOLDER_REGEX_CACHE.set(bare, re);
  }
  return re.test(unquotedSql);
}

const INDEX_AUDIT_OPT_KEYS = new Set([
  "table",
  "tableName",
  "table_name",
  "target",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemTables",
  "excludeSystem",
  "exclude_system",
  "exclude_system_tables",
  "minSeverity",
  "min_severity",
  "severity",
  "recommendComposite",
  "recommend_composite",
  "queriesToAnalyze",
  "queries_to_analyze",
  "queries",
  "sql",
  "query",
  "statement",
  "parameters",
  "params",
  "queryParams",
  "query_params",
  "values",
  "args",
]);

const isSeverityLike = (v: unknown): boolean =>
  typeof v === "string" &&
  ["info", "warning", "error"].includes(
    stripIntrospectionQuotes(v).toLowerCase(),
  );

const isSqlQueryLike = (v: unknown): boolean =>
  typeof v === "string" &&
  /^\s*(?:EXPLAIN\b[\s\S]*?)?(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(
    v,
  );

const isKnownSchemaStr = (v: unknown): boolean =>
  typeof v === "string" &&
  ["main", "temp"].includes(stripIntrospectionQuotes(v).toLowerCase());

const isQueryObj = (v: unknown): boolean =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  ("sql" in v || "query" in v || "statement" in v);

const isQueryCollectionOrItem = (v: unknown): boolean =>
  isSqlQueryLike(v) ||
  isQueryObj(v) ||
  Array.isArray(v) ||
  isIntrospectionSetLike(v);

const isScalarQMarkArg = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  v instanceof Uint8Array ||
  (typeof Buffer !== "undefined" && Buffer.isBuffer(v)) ||
  (typeof v === "string" &&
    !isSqlQueryLike(v) &&
    !isSeverityLike(v) &&
    !isKnownSchemaStr(v) &&
    !isIntrospectionBoolLike(v));

const isBindParamsForSql = (sqlStr: string, candidate: unknown): boolean => {
  if (candidate === null || candidate === undefined) return false;
  if (
    typeof candidate === "string" &&
    /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(candidate.trim())
  ) {
    return true;
  }
  if (isIntrospectionMapLike(candidate)) return true;
  if (
    ArrayBuffer.isView(candidate) &&
    !(candidate instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(candidate)) &&
    !(candidate instanceof Uint8Array)
  ) {
    return true;
  }
  if (Array.isArray(candidate) || isIntrospectionSetLike(candidate)) {
    const items = Array.isArray(candidate)
      ? candidate
      : Array.from(candidate);
    return (
      items.length === 0 ||
      !items.every((el) => isSqlQueryLike(el) || isQueryObj(el))
    );
  }
  if (
    typeof candidate === "object" &&
    !ArrayBuffer.isView(candidate) &&
    !isBinaryOrDateValue(candidate) &&
    !isQueryObj(candidate)
  ) {
    const keys = Object.keys(candidate);
    if (keys.length === 0) return false;
    let matchesPlaceholder = false;
    if (sqlStr.includes(":") || sqlStr.includes("$") || sqlStr.includes("@")) {
      const unquotedSql = sqlStr.replace(
        SQL_STRIP_LITERALS_AND_COMMENTS_RE,
        " ",
      );
      matchesPlaceholder = keys.some((k) =>
        matchesSqlPlaceholder(unquotedSql, k),
      );
    }
    const allOptKeys = keys.every((k) => INDEX_AUDIT_OPT_KEYS.has(k));
    return !allOptKeys || matchesPlaceholder;
  }
  return false;
};

const pairSqlAndScalarArgs = (args: readonly unknown[]): unknown[] => {
  const pairedArgs: unknown[] = [];
  for (let i = 0; i < args.length; i++) {
    const curr = args[i];
    if (
      typeof curr !== "string" ||
      !isSqlQueryLike(curr) ||
      i + 1 >= args.length
    ) {
      pairedArgs.push(curr);
      continue;
    }
    if (isBindParamsForSql(curr, args[i + 1])) {
      pairedArgs.push([{ sql: curr, parameters: args[i + 1] }]);
      i++;
      continue;
    }
    const unquotedCurr = curr.replace(
      SQL_STRIP_LITERALS_AND_COMMENTS_RE,
      " ",
    );
    const qMarks = unquotedCurr.match(SQL_QMARK_RE);
    const qMarkCount = qMarks ? qMarks.length : 0;
    if (qMarkCount > 0 && isScalarQMarkArg(args[i + 1])) {
      const scalarParams: unknown[] = [];
      while (
        scalarParams.length < qMarkCount &&
        i + 1 < args.length &&
        isScalarQMarkArg(args[i + 1])
      ) {
        scalarParams.push(args[i + 1]);
        i++;
      }
      pairedArgs.push([{ sql: curr, parameters: scalarParams }]);
      continue;
    }
    pairedArgs.push(curr);
  }
  return pairedArgs;
};

const collapseAuditQueryArgs = (initialArgs: readonly unknown[]): unknown[] => {
  const pairedArgs = pairSqlAndScalarArgs(initialArgs);
  const queryArgIndices: number[] = [];
  for (let i = 0; i < pairedArgs.length; i++) {
    if (isQueryCollectionOrItem(pairedArgs[i])) {
      queryArgIndices.push(i);
    }
  }
  if (queryArgIndices.length <= 1) {
    return pairedArgs;
  }
  const mergedQueries: unknown[] = [];
  for (const idx of queryArgIndices) {
    const qArg = pairedArgs[idx];
    if (Array.isArray(qArg)) {
      const items: unknown[] = qArg;
      mergedQueries.push(...items);
    } else if (isIntrospectionSetLike(qArg)) {
      mergedQueries.push(...Array.from(qArg));
    } else {
      mergedQueries.push(qArg);
    }
  }
  const firstQueryIdx = queryArgIndices[0];
  const collapsedArgs: unknown[] = [];
  for (let i = 0; i < pairedArgs.length; i++) {
    if (i === firstQueryIdx) {
      collapsedArgs.push(mergedQueries);
    } else if (!queryArgIndices.includes(i)) {
      collapsedArgs.push(pairedArgs[i]);
    }
  }
  return collapsedArgs;
};

const AUDIT_DEFAULT_REST = [
  "table",
  "minSeverity",
  "excludeSystemTables",
  "recommendComposite",
  "queriesToAnalyze",
  "schema",
] as const;

const pushAuditStringKey = (
  arg: string,
  dynamicMapping: string[],
  hasOtherTableString: boolean,
  singleStrIsSchema: boolean,
  firstStrIsSchema: boolean,
): void => {
  if (isSqlQueryLike(arg) && !dynamicMapping.includes("queriesToAnalyze")) {
    dynamicMapping.push("queriesToAnalyze");
  } else if (
    isSeverityLike(arg) &&
    (hasOtherTableString || dynamicMapping.length > 0) &&
    !dynamicMapping.includes("minSeverity")
  ) {
    dynamicMapping.push("minSeverity");
  } else if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
    dynamicMapping.push("schema");
  } else if (firstStrIsSchema) {
    const nextKey = (["schema", "table", "minSeverity"] as const).find(
      (k) => !dynamicMapping.includes(k),
    );
    if (nextKey !== undefined) dynamicMapping.push(nextKey);
  } else if (
    isKnownSchemaStr(arg) &&
    dynamicMapping.includes("table") &&
    !dynamicMapping.includes("schema")
  ) {
    dynamicMapping.push("schema");
  } else if (!dynamicMapping.includes("table")) {
    dynamicMapping.push("table");
  } else if (!dynamicMapping.includes("schema") && !isSeverityLike(arg)) {
    dynamicMapping.push("schema");
  } else if (!dynamicMapping.includes("minSeverity")) {
    dynamicMapping.push("minSeverity");
  } else if (!dynamicMapping.includes("queriesToAnalyze")) {
    dynamicMapping.push("queriesToAnalyze");
  }
};

const pushAuditNullishFallback = (
  remaining: readonly unknown[],
  dynamicMapping: string[],
  singleStrIsSchema: boolean,
  nonSpecialCount: number,
): void => {
  const laterHasTableStr = remaining.some(
    (a) =>
      typeof a === "string" &&
      !isSeverityLike(a) &&
      !isSqlQueryLike(a) &&
      !isIntrospectionBoolLike(a) &&
      !(singleStrIsSchema && isKnownSchemaStr(a)),
  );
  const laterHasSchemaStr = remaining.some(
    (a) =>
      typeof a === "string" &&
      !isSeverityLike(a) &&
      !isSqlQueryLike(a) &&
      !isIntrospectionBoolLike(a) &&
      (isKnownSchemaStr(a) || nonSpecialCount >= 2),
  );
  const laterHasSeverity = remaining.some(isSeverityLike);
  const laterHasQueries = remaining.some(isQueryCollectionOrItem);
  const unclaimed = AUDIT_DEFAULT_REST.find(
    (k) =>
      !dynamicMapping.includes(k) &&
      !(k === "table" && laterHasTableStr) &&
      !(k === "schema" && laterHasSchemaStr) &&
      !(k === "minSeverity" && laterHasSeverity) &&
      !(k === "queriesToAnalyze" && laterHasQueries),
  );
  const fallback =
    unclaimed ?? AUDIT_DEFAULT_REST.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

export const normalizeIndexAuditPositionals = (
  initialArgs: readonly unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = collapseAuditQueryArgs(initialArgs);
  const dynamicMapping: string[] = [];
  const boolKeys = ["excludeSystemTables", "recommendComposite"] as const;
  const nonSpecialStrings = args.filter(
    (a): a is string =>
      typeof a === "string" &&
      !isSeverityLike(a) &&
      !isSqlQueryLike(a) &&
      !isIntrospectionBoolLike(a),
  );
  const hasTrailingObjTable = args.some((a) => {
    if (!isRecord(a) || isBinaryOrDateValue(a)) return false;
    return ["table", "tableName", "table_name", "target", "name", "tbl"].some(
      (k) =>
        typeof a[k] === "string" &&
        stripIntrospectionQuotes(a[k]).length > 0,
    );
  });
  const hasOtherTableString =
    nonSpecialStrings.length > 0 || hasTrailingObjTable;
  const str0IsSchema =
    nonSpecialStrings[0] !== undefined &&
    isKnownSchemaStr(nonSpecialStrings[0]);
  const str1IsSchema =
    nonSpecialStrings[1] !== undefined &&
    isKnownSchemaStr(nonSpecialStrings[1]);
  const singleStrIsSchema = nonSpecialStrings.length === 1 && str0IsSchema;
  const firstStrIsSchema =
    nonSpecialStrings.length >= 2 &&
    ((str0IsSchema && !str1IsSchema) ||
      (!str1IsSchema &&
        !stripIntrospectionQuotes(nonSpecialStrings[0] ?? "").includes(".") &&
        stripIntrospectionQuotes(nonSpecialStrings[1] ?? "").includes(".")));

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (
      (Array.isArray(arg) || isIntrospectionSetLike(arg) || isQueryObj(arg)) &&
      !dynamicMapping.includes("queriesToAnalyze")
    ) {
      dynamicMapping.push("queriesToAnalyze");
    } else if (isIntrospectionBoolLike(arg)) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      const fallback =
        nextBool ?? AUDIT_DEFAULT_REST.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    } else if (typeof arg === "string") {
      pushAuditStringKey(
        arg,
        dynamicMapping,
        hasOtherTableString,
        singleStrIsSchema,
        firstStrIsSchema,
      );
    } else {
      pushAuditNullishFallback(
        args.slice(i + 1),
        dynamicMapping,
        singleStrIsSchema,
        nonSpecialStrings.length,
      );
    }
  }
  return {
    args,
    effectiveParamMapping:
      dynamicMapping.length > 0 ? dynamicMapping : effectiveParamMapping,
  };
};
