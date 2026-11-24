/**
 * db-mcp - Stats Anomalies Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  cleanStatsIdent,
  isMainOrTempSchema,
  isStringSetOrArray,
  pushStatsFallback,
} from "./helpers.js";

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
  return /[=<>!]|\s+(?:is|in|like|glob|between|and|or|not)(?:\s+|\()|^not(?:\s+|\()/i.test(t);
};

const isNumStr = (val: string): boolean =>
  val.trim() !== "" && Number.isFinite(Number(val.trim()));

function hasAnomalyTrailingColKeys(arg2: unknown): boolean {
  return (
    isRecord(arg2) &&
    !("schema" in arg2 || "database" in arg2 || "db" in arg2 || "alias" in arg2) &&
    ("column" in arg2 || "columnName" in arg2 || "col" in arg2 || "field" in arg2 ||
      "columns" in arg2 || "cols" in arg2 || "columnNames" in arg2 || "fields" in arg2 ||
      "selectColumns" in arg2)
  );
}

function resolveAnomaliesInitialState(
  args: unknown[],
): { mapping: string[]; startIdx: number } {
  const clean0 = cleanStatsIdent(args[0]);
  const clean1 = cleanStatsIdent(args[1]);
  const arg2 = args[2];
  const arg2IndicatesCol =
    args.length >= 3 &&
    (!clean0.includes(".") || !clean1.includes(".")) &&
    !clean0.includes(",") &&
    !clean1.includes(",") &&
    !isNumStr(clean0) &&
    !isNumStr(clean1) &&
    !isConditionStr(clean0) &&
    !isConditionStr(clean1) &&
    ((typeof arg2 === "string" && arg2.trim() !== "" && !isNumStr(arg2) && !isConditionStr(arg2)) ||
      isStringSetOrArray(arg2) ||
      hasAnomalyTrailingColKeys(arg2));

  const isSchemaWithColsArray =
    args.length >= 2 && isMainOrTempSchema(clean0) && isStringSetOrArray(args[1]);
  const isColsArrayWithSecondStr =
    args.length >= 2 &&
    isStringSetOrArray(args[0]) &&
    typeof args[1] === "string" &&
    clean1 !== "" &&
    !isNumStr(clean1) &&
    !isConditionStr(args[1]);
  const isLeadingSchema =
    !isSchemaWithColsArray &&
    !isColsArrayWithSecondStr &&
    args.length >= 2 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isMainOrTempSchema(clean1) &&
    (isMainOrTempSchema(clean0) || arg2IndicatesCol);
  const isSecondSchema =
    !isSchemaWithColsArray &&
    !isColsArrayWithSecondStr &&
    !isLeadingSchema &&
    args.length >= 3 &&
    typeof args[0] === "string" &&
    typeof args[1] === "string" &&
    !isMainOrTempSchema(clean0) &&
    isMainOrTempSchema(clean1);

  if (isSchemaWithColsArray) return { mapping: ["schema", "columns"], startIdx: 2 };
  if (isColsArrayWithSecondStr) {
    return {
      mapping: isMainOrTempSchema(clean1) ? ["columns", "schema"] : ["columns", "table"],
      startIdx: 2,
    };
  }
  if (isLeadingSchema) return { mapping: ["schema", "table"], startIdx: 2 };
  if (isSecondSchema) return { mapping: ["table", "schema"], startIdx: 2 };
  return { mapping: ["table"], startIdx: 1 };
}

const ANOMALIES_REST_KEYS = ["column", "threshold", "limit", "conditions"] as const;

function assignAnomaliesTailArg(
  dynamicMapping: string[],
  args: unknown[],
  i: number,
  startIdx: number,
): void {
  const arg = args[i];
  if (arg === undefined || arg === null) {
    pushStatsFallback(dynamicMapping, ANOMALIES_REST_KEYS);
    return;
  }
  const unquoted =
    typeof arg === "string" ? arg.trim().replace(/^([`"'])(.*)\1$/, "$2").trim() : "";
  const isNumericStr =
    typeof arg === "string" &&
    unquoted !== "" &&
    Number.isFinite(Number(unquoted)) &&
    (dynamicMapping.includes("column") ||
      dynamicMapping.includes("columns") ||
      dynamicMapping.includes("threshold") ||
      /^[+-]?\d+\.\d+$/.test(unquoted) ||
      (i === startIdx && i + 1 < args.length && isNumStr(cleanStatsIdent(args[i + 1]))));

  if (typeof arg === "number" || typeof arg === "bigint" || isNumericStr) {
    if (!dynamicMapping.includes("threshold")) {
      dynamicMapping.push("threshold");
    } else if (!dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else {
      pushStatsFallback(dynamicMapping, ANOMALIES_REST_KEYS);
    }
    return;
  }
  if (isStringSetOrArray(arg) && !dynamicMapping.includes("columns") && !dynamicMapping.includes("column")) {
    dynamicMapping.push("columns");
    return;
  }
  if (
    typeof arg === "string" &&
    !dynamicMapping.includes("column") &&
    !dynamicMapping.includes("columns") &&
    !dynamicMapping.includes("threshold") &&
    !isConditionStr(arg)
  ) {
    dynamicMapping.push("column");
    return;
  }
  if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
    return;
  }
  pushStatsFallback(dynamicMapping, ANOMALIES_REST_KEYS);
}

export function normalizeStatsAnomalies(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "detectQueryAnomalies" || methodName === "anomalies" ||
    methodName === "detectAnomalies" || methodName === "queryAnomalies" ||
    scopedKey === "performance.detectQueryAnomalies" || scopedKey === "performance.anomalies" ||
    scopedKey === "performance.detectAnomalies" || scopedKey === "performance.queryAnomalies"
  ) {
    const { mapping: dynamicMapping, startIdx } = resolveAnomaliesInitialState(args);
    for (let i = startIdx; i < args.length; i++) {
      assignAnomaliesTailArg(dynamicMapping, args, i, startIdx);
    }
    effectiveParamMapping = dynamicMapping;
    if (
      args.length === 2 &&
      typeof args[0] === "string" &&
      isRecord(args[1]) &&
      ("table" in args[1] || "tableName" in args[1] || "table_name" in args[1] || "name" in args[1] || "tbl" in args[1]) &&
      !("schema" in args[1] || "database" in args[1] || "db" in args[1] || "alias" in args[1])
    ) {
      effectiveParamMapping = ["schema"];
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
