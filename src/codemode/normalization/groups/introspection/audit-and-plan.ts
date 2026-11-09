import type { PositionalNormalizationState } from "../../types.js";
import { isBinaryOrDateValue } from "../../primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";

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
    const isBlankSqlArg = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() === "";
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
    if (args.length >= 2 && typeof args[0] === "string") {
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
        args.length >= 3 &&
        isRecord(lastArg) &&
        !isBinaryOrDateValue(lastArg);
      const bindArgsCount = hasTrailingOpts ? args.length - 2 : args.length - 1;
      const isScalarStringBindVal = (s: string): boolean => {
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
      const isScalarBindVal = (v: unknown): boolean =>
        typeof v === "number" ||
        typeof v === "bigint" ||
        typeof v === "boolean" ||
        (v === null && (args.length >= 3 || hasUnquotedQMark)) ||
        v instanceof Date ||
        Object.prototype.toString.call(v) === "[object Date]" ||
        v instanceof Uint8Array ||
        Object.prototype.toString.call(v) === "[object Uint8Array]" ||
        (typeof Buffer !== "undefined" && Buffer.isBuffer(v)) ||
        (typeof v === "string" && isScalarStringBindVal(v));
      if (isScalarBindVal(args[1])) {
        args = hasTrailingOpts
          ? [args[0], args.slice(1, -1), lastArg]
          : [args[0], args.slice(1)];
      }
    }
  }
  if (
    methodName === "indexAudit" ||
    methodName === "audit" ||
    scopedKey === "introspection.indexAudit" ||
    scopedKey === "introspection.audit" ||
    scopedKey === "introspection.indexes"
  ) {
    const stripQuotes = (s: string): string =>
      s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
    const dynamicMapping: string[] = [];
    const boolKeys = ["excludeSystemTables", "recommendComposite"];
    const defaultRest = [
      "table",
      "minSeverity",
      "excludeSystemTables",
      "recommendComposite",
      "queriesToAnalyze",
      "schema",
    ];
    const isSeverityLike = (v: unknown): boolean =>
      typeof v === "string" &&
      ["info", "warning", "error"].includes(stripQuotes(v).toLowerCase());
    const isSqlQueryLike = (v: unknown): boolean =>
      typeof v === "string" &&
      /^\s*(?:EXPLAIN\b[\s\S]*?)?(?:SELECT|WITH|UPDATE|DELETE|INSERT|REPLACE|VALUES)\b/i.test(
        v,
      );
    const isBoolLike = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        ["true", "false", "1", "0"].includes(stripQuotes(v).toLowerCase()));
    const isKnownSchemaStr = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(stripQuotes(v).toLowerCase());
    const isQueryObj = (v: unknown): boolean =>
      typeof v === "object" &&
      v !== null &&
      !Array.isArray(v) &&
      ("sql" in v || "query" in v || "statement" in v);
    const indexAuditOptKeys = new Set([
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
    const isBindParamsForSql = (sqlStr: string, candidate: unknown): boolean => {
      if (candidate === null || candidate === undefined) return false;
      if (
        typeof candidate === "string" &&
        /^(\[[\s\S]*\]|\{[\s\S]*\})$/.test(candidate.trim())
      ) {
        return true;
      }
      if (
        candidate instanceof Map ||
        Object.prototype.toString.call(candidate) === "[object Map]"
      ) {
        return true;
      }
      if (
        ArrayBuffer.isView(candidate) &&
        !(candidate instanceof DataView) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(candidate)) &&
        !(candidate instanceof Uint8Array)
      ) {
        return true;
      }
      if (
        Array.isArray(candidate) ||
        candidate instanceof Set ||
        Object.prototype.toString.call(candidate) === "[object Set]"
      ) {
        const items = Array.from(candidate as Iterable<unknown>);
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
        const unquotedSql = sqlStr.replace(
          /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
          " ",
        );
        const matchesPlaceholder = keys.some((k) =>
          new RegExp(
            `[:$@]${k.replace(/^[:$@]/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
          ).test(unquotedSql),
        );
        const allOptKeys = keys.every((k) => indexAuditOptKeys.has(k));
        return !allOptKeys || matchesPlaceholder;
      }
      return false;
    };
    const isScalarQMarkArg = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      v instanceof Uint8Array ||
      (typeof Buffer !== "undefined" && Buffer.isBuffer(v)) ||
      (typeof v === "string" &&
        !isSqlQueryLike(v) &&
        !isSeverityLike(v) &&
        !isKnownSchemaStr(v) &&
        !isBoolLike(v));
    const isQueryCollectionOrItem = (v: unknown): boolean =>
      isSqlQueryLike(v) ||
      isQueryObj(v) ||
      Array.isArray(v) ||
      v instanceof Set ||
      Object.prototype.toString.call(v) === "[object Set]";

    const pairedArgs: unknown[] = [];
    for (let i = 0; i < args.length; i++) {
      const curr = args[i];
      if (
        typeof curr === "string" &&
        isSqlQueryLike(curr) &&
        i + 1 < args.length
      ) {
        if (isBindParamsForSql(curr, args[i + 1])) {
          pairedArgs.push([{ sql: curr, parameters: args[i + 1] }]);
          i++;
          continue;
        }
        const unquotedCurr = curr.replace(
          /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\/\*[\s\S]*?\*\/|--[^\r\n]*/g,
          " ",
        );
        const qMarks = unquotedCurr.match(/\?(?:\d+)?/g);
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
      }
      pairedArgs.push(curr);
    }
    const queryArgIndices: number[] = [];
    for (let i = 0; i < pairedArgs.length; i++) {
      if (isQueryCollectionOrItem(pairedArgs[i])) {
        queryArgIndices.push(i);
      }
    }
    if (queryArgIndices.length > 1) {
      const mergedQueries: unknown[] = [];
      for (const idx of queryArgIndices) {
        const qArg = pairedArgs[idx];
        if (Array.isArray(qArg)) {
          mergedQueries.push(...(qArg as unknown[]));
        } else if (
          qArg instanceof Set ||
          Object.prototype.toString.call(qArg) === "[object Set]"
        ) {
          mergedQueries.push(...Array.from(qArg as Iterable<unknown>));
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
      args = collapsedArgs;
    } else {
      args = pairedArgs;
    }
    const nonSpecialStrings = args.filter(
      (a): a is string =>
        typeof a === "string" &&
        !isSeverityLike(a) &&
        !isSqlQueryLike(a) &&
        !isBoolLike(a),
    );
    const hasTrailingObjTable = args.some((a) => {
      if (!isRecord(a) || isBinaryOrDateValue(a)) return false;
      return ["table", "tableName", "table_name", "target", "name", "tbl"].some(
        (k) => typeof a[k] === "string" && stripQuotes(a[k]).length > 0,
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
          !stripQuotes(nonSpecialStrings[0] ?? "").includes(".") &&
          stripQuotes(nonSpecialStrings[1] ?? "").includes(".")));

    for (let i = 0; i < args.length; i++) {
      const arg = args[i];
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          Object.prototype.toString.call(arg) === "[object Set]" ||
          (typeof arg === "object" &&
            arg !== null &&
            ("sql" in arg || "query" in arg || "statement" in arg))) &&
        !dynamicMapping.includes("queriesToAnalyze")
      ) {
        dynamicMapping.push("queriesToAnalyze");
      } else if (isBoolLike(arg)) {
        const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
        if (nextBool !== undefined) {
          dynamicMapping.push(nextBool);
        } else {
          const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (typeof arg === "string") {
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
          if (!dynamicMapping.includes("schema")) {
            dynamicMapping.push("schema");
          } else if (!dynamicMapping.includes("table")) {
            dynamicMapping.push("table");
          } else if (!dynamicMapping.includes("minSeverity")) {
            dynamicMapping.push("minSeverity");
          }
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
      } else {
        const remaining = args.slice(i + 1);
        const laterHasTableStr = remaining.some(
          (a) =>
            typeof a === "string" &&
            !isSeverityLike(a) &&
            !isSqlQueryLike(a) &&
            !isBoolLike(a) &&
            !(singleStrIsSchema && isKnownSchemaStr(a)),
        );
        const laterHasSchemaStr = remaining.some(
          (a) =>
            typeof a === "string" &&
            !isSeverityLike(a) &&
            !isSqlQueryLike(a) &&
            !isBoolLike(a) &&
            (isKnownSchemaStr(a) || nonSpecialStrings.length >= 2),
        );
        const laterHasSeverity = remaining.some(isSeverityLike);
        const laterHasQueries = remaining.some(isQueryCollectionOrItem);
        const unclaimed = defaultRest.find(
          (k) =>
            !dynamicMapping.includes(k) &&
            !(k === "table" && laterHasTableStr) &&
            !(k === "schema" && laterHasSchemaStr) &&
            !(k === "minSeverity" && laterHasSeverity) &&
            !(k === "queriesToAnalyze" && laterHasQueries),
        );
        const fallback =
          unclaimed ?? defaultRest.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    if (dynamicMapping.length > 0) {
      effectiveParamMapping = dynamicMapping;
    }
  }
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
