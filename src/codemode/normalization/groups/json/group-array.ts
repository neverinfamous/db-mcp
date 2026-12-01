/**
 * db-mcp - JSON groupArray Positional Normalizer
 */

import { maskSqlQuotedSegments } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonGroupSchemaAndTable,
  combineJsonSchemaAndTable,
  hasJsonTableKeyInRecord,
  isJsonBoolWordStr,
  isJsonIntStr,
  isNonDollarWhereOperatorRecord,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const isWhereLikeGroupStr = (s: string): boolean => {
  const trimmed = s.trim();
  if (/^\s*case\b[\s\S]*\bend\s*$/i.test(trimmed)) return false;
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") &&
      trimmed.endsWith("]") &&
      !/^\[\s*["']/.test(trimmed))
  ) {
    return true;
  }
  const unquoted = maskSqlQuotedSegments(trimmed, " ")
    .replace(/->>?/g, " ");
  return /[=<>!;]|--|\/\*|\s(?:is|in|like|glob|between|and|or|not)\s|^\s*not\s/i.test(
    unquoted,
  );
};

const combineGroupArraySchemaPair = (
  schemaPart: string,
  rawTarget: string,
  restArgs: readonly unknown[],
): unknown[] => {
  if (
    ["main", "temp"].includes(schemaPart.toLowerCase()) &&
    /^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTarget)
  ) {
    const dotIdx = rawTarget.indexOf(".");
    const tblPart = rawTarget.slice(0, dotIdx);
    const colPart = rawTarget.slice(dotIdx + 1);
    return [`${schemaPart}.${tblPart}`, colPart, ...restArgs];
  }
  return [combineJsonGroupSchemaAndTable(schemaPart, rawTarget), ...restArgs];
};

const canonicalizeGroupArrayThreeArgRecord = (
  args: unknown[],
  rawArg0: string,
  cleanArg0: string,
  rawTbl: string,
  cleanArg1: string,
): unknown[] => {
  if (
    args.length !== 3 ||
    !isRecord(args[2]) ||
    isNonDollarWhereOperatorRecord(args[2], false) ||
    !(
      "valueColumn" in args[2] ||
      "valColumn" in args[2] ||
      "valueCol" in args[2] ||
      "valueColumnName" in args[2] ||
      "column" in args[2] ||
      "columnName" in args[2] ||
      "column_name" in args[2] ||
      "col" in args[2] ||
      "field" in args[2] ||
      "value" in args[2] ||
      "jsonColumn" in args[2] ||
      "json_column" in args[2] ||
      "dataColumn" in args[2] ||
      "data_column" in args[2]
    ) ||
    hasJsonTableKeyInRecord(args[2])
  ) {
    return args;
  }
  const forwardMatch =
    (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0)) &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !rawTbl.startsWith("$");
  const swappedMatch =
    ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    !rawArg0.startsWith("$");
  if (!forwardMatch && !swappedMatch) {
    return args;
  }
  const isSwapped =
    ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase());
  const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
  const tblPart = isSwapped ? rawArg0 : rawTbl;
  return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
};

const canonicalizeGroupArraySchemaTable = (args: unknown[]): unknown[] => {
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return args;
  }
  const cleanArg0 = stripJsonIdentifierQuotes(args[0]);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripJsonIdentifierQuotes(rawTbl);
  if (typeof args[2] !== "string") {
    return canonicalizeGroupArrayThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  const rawValCol = args[2].trim();
  const isWhereLikeValCol = isWhereLikeGroupStr(rawValCol);
  const hasFourthColArg =
    args.length >= 4 &&
    typeof args[3] === "string" &&
    !args[3].trim().startsWith("$") &&
    !isJsonBoolWordStr(args[3]) &&
    !isJsonIntStr(args[3]) &&
    !isWhereLikeGroupStr(args[3]);
  const isSchemaPrefix =
    ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
    (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasFourthColArg);
  const valColValid =
    !rawValCol.startsWith("$") &&
    !rawValCol.startsWith("[") &&
    !rawValCol.startsWith("{") &&
    !isJsonBoolWordStr(rawValCol) &&
    !isJsonIntStr(rawValCol) &&
    !isWhereLikeValCol;
  if (
    isSchemaPrefix &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !rawTbl.startsWith("$") &&
    valColValid
  ) {
    return combineGroupArraySchemaPair(cleanArg0, rawTbl, args.slice(2));
  }
  if (
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) &&
        hasFourthColArg)) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    !args[0].trim().startsWith("$") &&
    valColValid
  ) {
    return combineGroupArraySchemaPair(
      cleanArg1,
      args[0].trim(),
      args.slice(2),
    );
  }
  return args;
};

const GROUP_ARRAY_REST_KEYS = [
  "groupByColumn",
  "conditions",
  "allowExpressions",
  "limit",
  "offset",
] as const;

const pushGroupArrayRestArg = (
  arg: unknown,
  dynamicMapping: string[],
): void => {
  const argStrArray = toJsonSetArray(arg);
  const isJsonConditionStr =
    typeof arg === "string" &&
    ((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
      (arg.trim().startsWith("[") &&
        arg.trim().endsWith("]") &&
        !/^\[\s*["']/.test(arg.trim())));
  if (
    typeof arg === "boolean" ||
    (typeof arg === "string" && isJsonBoolWordStr(arg))
  ) {
    if (!dynamicMapping.includes("allowExpressions")) {
      dynamicMapping.push("allowExpressions");
    } else {
      pushJsonFallbackKey(dynamicMapping, GROUP_ARRAY_REST_KEYS);
    }
    return;
  }
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    (typeof arg === "string" && isJsonIntStr(arg))
  ) {
    if (!dynamicMapping.includes("limit")) {
      dynamicMapping.push("limit");
    } else if (!dynamicMapping.includes("offset")) {
      dynamicMapping.push("offset");
    } else {
      pushJsonFallbackKey(dynamicMapping, GROUP_ARRAY_REST_KEYS);
    }
    return;
  }
  if (
    (typeof arg === "string" ||
      arg === undefined ||
      arg === null ||
      (argStrArray?.length === 1 && typeof argStrArray[0] === "string")) &&
    !dynamicMapping.includes("groupByColumn") &&
    !isJsonConditionStr &&
    (typeof arg !== "string" || !isWhereLikeGroupStr(arg))
  ) {
    dynamicMapping.push("groupByColumn");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    pushJsonFallbackKey(dynamicMapping, GROUP_ARRAY_REST_KEYS);
  }
};

const buildGroupArrayMapping = (args: readonly unknown[]): string[] => {
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return ["schema"];
  }
  const arg1StrArray = toJsonSetArray(args[1]);
  const isArg0DottedWithNonValueColArg1 =
    args.length >= 2 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    (typeof args[1] === "boolean" ||
      typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      (typeof args[1] === "string" &&
        (isJsonBoolWordStr(args[1]) ||
          isJsonIntStr(args[1]) ||
          isWhereLikeGroupStr(args[1]))) ||
      (typeof args[1] !== "string" &&
        args[1] !== undefined &&
        args[1] !== null &&
        !(arg1StrArray?.length === 1 && typeof arg1StrArray[0] === "string")));
  const dynamicMapping: string[] = isArg0DottedWithNonValueColArg1
    ? ["table"]
    : ["table", "valueColumn"];
  const startIdx = isArg0DottedWithNonValueColArg1 ? 1 : 2;
  for (let i = startIdx; i < args.length; i++) {
    pushGroupArrayRestArg(args[i], dynamicMapping);
  }
  return dynamicMapping;
};

export function normalizeJsonGroupArray(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (methodName === "groupArray" || scopedKey === "json.groupArray") {
    args = canonicalizeGroupArraySchemaTable(args);
    effectiveParamMapping = buildGroupArrayMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
