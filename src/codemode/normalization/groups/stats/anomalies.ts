/**
 * db-mcp - Stats Anomalies Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeStatsAnomalies(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "detectQueryAnomalies" ||
    methodName === "anomalies" ||
    methodName === "detectAnomalies" ||
    methodName === "queryAnomalies" ||
    methodName === "statsDetectAnomalies" ||
    scopedKey === "performance.detectQueryAnomalies" ||
    scopedKey === "performance.anomalies" ||
    scopedKey === "performance.detectAnomalies" ||
    scopedKey === "performance.queryAnomalies" ||
    scopedKey === "stats.statsDetectAnomalies" ||
    scopedKey === "stats.detectAnomalies"
  ) {
    const cleanStrArg = (val: unknown): string =>
      typeof val === "string"
        ? val.trim().replace(/^["'`[]|["'`\]]$/g, "").trim()
        : "";
    const isEntirelyQuotedStr = (val: string): boolean => {
      const t = val.trim();
      if (t.length < 2) return false;
      if (t.startsWith("{") && t.endsWith("}")) return false;
      if (t.startsWith("[") && t.endsWith("]")) {
        try {
          if (Array.isArray(JSON.parse(t))) return false;
        } catch {
          // Bracket-quoted identifier
        }
        return true;
      }
      const q = t[0];
      return (q === '"' || q === "'" || q === "`") && t.endsWith(q);
    };
    const isConditionStr = (val: string): boolean => {
      const t = val.trim();
      if (t.startsWith("{") && t.endsWith("}")) return true;
      if (isEntirelyQuotedStr(t)) return false;
      return (
        /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)(?:\s+|\()|^not(?:\s+|\()/i.test(
          t,
        )
      );
    };
    const isNumStr = (val: string): boolean =>
      val.trim() !== "" && Number.isFinite(Number(val.trim()));
    const isStringSetOrArray = (val: unknown): boolean => {
      if (Array.isArray(val)) {
        return val.every((item) => typeof item === "string");
      }
      if (
        val instanceof Set ||
        Object.prototype.toString.call(val) === "[object Set]"
      ) {
        return Array.from(val as Iterable<unknown>).every(
          (item) => typeof item === "string",
        );
      }
      return false;
    };
    const clean0 = cleanStrArg(args[0]);
    const clean1 = cleanStrArg(args[1]);
    const arg2 = args[2];
    const arg2IndicatesColumnAfterSchemaTable =
      args.length >= 3 &&
      (!clean0.includes(".") || !clean1.includes(".")) &&
      !clean0.includes(",") &&
      !clean1.includes(",") &&
      !isNumStr(clean0) &&
      !isNumStr(clean1) &&
      !isConditionStr(clean0) &&
      !isConditionStr(clean1) &&
      ((typeof arg2 === "string" &&
        arg2.trim() !== "" &&
        !isNumStr(arg2) &&
        !isConditionStr(arg2)) ||
        isStringSetOrArray(arg2) ||
        (isRecord(arg2) &&
          !("schema" in arg2 || "database" in arg2 || "db" in arg2 || "alias" in arg2) &&
          ("column" in arg2 ||
            "columnName" in arg2 ||
            "col" in arg2 ||
            "field" in arg2 ||
            "columns" in arg2 ||
            "cols" in arg2 ||
            "columnNames" in arg2 ||
            "fields" in arg2 ||
            "selectColumns" in arg2)));
    const isSchemaWithColumnsArray =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      ["main", "temp"].includes(clean0.toLowerCase()) &&
      isStringSetOrArray(args[1]);
    const isColumnsArrayWithSecondStr =
      args.length >= 2 &&
      isStringSetOrArray(args[0]) &&
      typeof args[1] === "string" &&
      clean1 !== "" &&
      !isNumStr(clean1) &&
      !isConditionStr(args[1]);
    const isLeadingSchemaArg =
      !isSchemaWithColumnsArray &&
      !isColumnsArrayWithSecondStr &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(clean1.toLowerCase()) &&
      (["main", "temp"].includes(clean0.toLowerCase()) ||
        arg2IndicatesColumnAfterSchemaTable);
    const isSecondSchemaArg =
      !isSchemaWithColumnsArray &&
      !isColumnsArrayWithSecondStr &&
      !isLeadingSchemaArg &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      !["main", "temp"].includes(clean0.toLowerCase()) &&
      ["main", "temp"].includes(clean1.toLowerCase());
    const dynamicMapping: string[] = isSchemaWithColumnsArray
      ? ["schema", "columns"]
      : isColumnsArrayWithSecondStr
        ? ["main", "temp"].includes(clean1.toLowerCase())
          ? ["columns", "schema"]
          : ["columns", "table"]
        : isLeadingSchemaArg
          ? ["schema", "table"]
          : isSecondSchemaArg
            ? ["table", "schema"]
            : ["table"];
    const startIdx =
      isSchemaWithColumnsArray ||
      isColumnsArrayWithSecondStr ||
      isLeadingSchemaArg ||
      isSecondSchemaArg
        ? 2
        : 1;
    const restKeys = ["column", "threshold", "limit", "conditions"];
    for (let i = startIdx; i < args.length; i++) {
      const arg = args[i];
      if (arg === undefined || arg === null) {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
        continue;
      }
      const unquotedArgStr =
        typeof arg === "string"
          ? arg
              .trim()
              .replace(/^([`"'])(.*)\1$/, "$2")
              .trim()
          : "";
      const isNumericStr =
        typeof arg === "string" &&
        unquotedArgStr !== "" &&
        Number.isFinite(Number(unquotedArgStr)) &&
        (dynamicMapping.includes("column") ||
          dynamicMapping.includes("columns") ||
          dynamicMapping.includes("threshold") ||
          /^[+-]?\d+\.\d+$/.test(unquotedArgStr) ||
          (i === startIdx &&
            i + 1 < args.length &&
            isNumStr(cleanStrArg(args[i + 1]))));
      if (typeof arg === "number" || typeof arg === "bigint" || isNumericStr) {
        if (!dynamicMapping.includes("threshold")) {
          dynamicMapping.push("threshold");
        } else if (!dynamicMapping.includes("limit")) {
          dynamicMapping.push("limit");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      } else if (
        isStringSetOrArray(arg) &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("column")
      ) {
        dynamicMapping.push("columns");
      } else if (
        typeof arg === "string" &&
        !dynamicMapping.includes("column") &&
        !dynamicMapping.includes("columns") &&
        !dynamicMapping.includes("threshold") &&
        !isConditionStr(arg)
      ) {
        dynamicMapping.push("column");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
        if (fallback !== undefined) dynamicMapping.push(fallback);
      }
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] ||
        "tableName" in args[1] ||
        "table_name" in args[1] ||
        "name" in args[1] ||
        "tbl" in args[1]) &&
      !(
        "schema" in args[1] ||
        "database" in args[1] ||
        "db" in args[1] ||
        "alias" in args[1]
      )
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
