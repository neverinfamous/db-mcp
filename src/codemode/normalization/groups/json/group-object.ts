/**
 * db-mcp - JSON groupObject Positional Normalizer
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
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const isAggStr = (val: unknown): boolean =>
  typeof val === "string" &&
  /^(count|sum|avg|min|max|group_concat|total)\s*\(/i.test(val.trim());

const isJsonConditionStr = (val: unknown): boolean =>
  typeof val === "string" &&
  ((val.trim().startsWith("{") && val.trim().endsWith("}")) ||
    (val.trim().startsWith("[") &&
      val.trim().endsWith("]") &&
      !/^\[\s*["']/.test(val.trim())));

const isSqlConditionStr = (val: unknown): boolean => {
  if (typeof val !== "string" || /^\s*case\b[\s\S]*\bend\s*$/i.test(val)) {
    return false;
  }
  const unquoted = maskSqlQuotedSegments(val, " ")
    .replace(/->>?/g, " ");
  return /[=<>!;]|--|\/\*|\s(?:is|in|like|glob|between|and|or|not)\s|^\s*not\s/i.test(
    unquoted,
  );
};

const hasExplicitValOrAggInObj = (val: unknown): boolean =>
  isRecord(val) &&
  ("valueColumn" in val ||
    "value" in val ||
    "valColumn" in val ||
    "valueCol" in val ||
    "valueColumnName" in val ||
    "aggregateFunction" in val ||
    "aggregate" in val ||
    "agg" in val ||
    "aggFunction" in val ||
    "column" in val ||
    "columnName" in val ||
    "col" in val);

const hasExplicitKeyInObj = (val: unknown): boolean =>
  isRecord(val) &&
  ("keyColumn" in val ||
    "keyCol" in val ||
    "keyColumnName" in val ||
    "key" in val);

const combineGroupObjectSchemaPair = (
  schemaPart: string,
  rawTarget: string,
  restArgs: readonly unknown[],
): unknown[] => {
  if (/^[a-zA-Z_][a-zA-Z0-9_]*\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawTarget)) {
    const dotIdx = rawTarget.indexOf(".");
    const tblPart = rawTarget.slice(0, dotIdx);
    const colPart = rawTarget.slice(dotIdx + 1);
    return [`${schemaPart}.${tblPart}`, colPart, ...restArgs];
  }
  return [combineJsonGroupSchemaAndTable(schemaPart, rawTarget), ...restArgs];
};

const canonicalizeGroupObjectSchemaTable = (args: unknown[]): unknown[] => {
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
  if (typeof args[2] === "string") {
    const rawSecondCol = args[2].trim();
    const isWhereLikeSecondCol =
      isJsonConditionStr(rawSecondCol) ||
      (isSqlConditionStr(rawSecondCol) && !isAggStr(rawSecondCol));
    const isSchemaPrefix = ["main", "temp"].includes(cleanArg0.toLowerCase());
    const secondColValid =
      !rawSecondCol.startsWith("$") &&
      !rawSecondCol.startsWith("[") &&
      !rawSecondCol.startsWith("{") &&
      !isJsonBoolWordStr(rawSecondCol) &&
      !isJsonIntStr(rawSecondCol) &&
      !isWhereLikeSecondCol;
    if (
      isSchemaPrefix &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !rawTbl.startsWith("$") &&
      secondColValid
    ) {
      return combineGroupObjectSchemaPair(cleanArg0, rawTbl, args.slice(2));
    }
    if (
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !args[0].trim().startsWith("$") &&
      secondColValid
    ) {
      return combineGroupObjectSchemaPair(
        cleanArg1,
        args[0].trim(),
        args.slice(2),
      );
    }
    return args;
  }
  if (
    args.length === 3 &&
    isRecord(args[2]) &&
    (hasExplicitValOrAggInObj(args[2]) || hasExplicitKeyInObj(args[2])) &&
    !hasJsonTableKeyInRecord(args[2]) &&
    (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        hasExplicitKeyInObj(args[2]) &&
        hasExplicitValOrAggInObj(args[2]))) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !rawTbl.startsWith("$")) ||
      (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        !args[0].trim().startsWith("$")))
  ) {
    const isSwapped =
      ["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase());
    const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
    const tblPart = isSwapped ? args[0].trim() : rawTbl;
    return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
  }
  return args;
};

const GROUP_OBJECT_REST_KEYS = [
  "groupByColumn",
  "conditions",
  "allowExpressions",
  "limit",
  "offset",
] as const;

const pushGroupObjectRestArg = (
  arg: unknown,
  dynamicMapping: string[],
): void => {
  const argStrArray = toJsonSetArray(arg);
  if (isAggStr(arg) && !dynamicMapping.includes("aggregateFunction")) {
    dynamicMapping.push("aggregateFunction");
    return;
  }
  if (
    typeof arg === "boolean" ||
    (typeof arg === "string" && isJsonBoolWordStr(arg))
  ) {
    if (!dynamicMapping.includes("allowExpressions")) {
      dynamicMapping.push("allowExpressions");
    } else {
      pushJsonFallbackKey(dynamicMapping, GROUP_OBJECT_REST_KEYS);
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
      pushJsonFallbackKey(dynamicMapping, GROUP_OBJECT_REST_KEYS);
    }
    return;
  }
  if (
    (typeof arg === "string" ||
      arg === undefined ||
      arg === null ||
      (argStrArray?.length === 1 && typeof argStrArray[0] === "string")) &&
    !dynamicMapping.includes("groupByColumn") &&
    !isJsonConditionStr(arg) &&
    !isSqlConditionStr(arg)
  ) {
    dynamicMapping.push("groupByColumn");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    pushJsonFallbackKey(dynamicMapping, GROUP_OBJECT_REST_KEYS);
  }
};

const buildGroupObjectMapping = (args: readonly unknown[]): string[] => {
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return ["schema"];
  }
  const arg1StrArray = toJsonSetArray(args[1]);
  const isArg0DottedWithNonColArg1 =
    args.length >= 2 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    (typeof args[1] === "boolean" ||
      typeof args[1] === "number" ||
      typeof args[1] === "bigint" ||
      (typeof args[1] === "string" &&
        (isJsonBoolWordStr(args[1]) ||
          isJsonIntStr(args[1]) ||
          (isSqlConditionStr(args[1]) && !isAggStr(args[1])) ||
          isJsonConditionStr(args[1]))) ||
      (typeof args[1] !== "string" &&
        args[1] !== undefined &&
        args[1] !== null &&
        !(arg1StrArray?.length === 1 && typeof arg1StrArray[0] === "string")));

  const omittedKeyColumn =
    typeof args[1] === "string" &&
    (args.length === 2 ||
      isAggStr(args[1]) ||
      isJsonConditionStr(args[2]) ||
      (isSqlConditionStr(args[2]) && !isAggStr(args[2])) ||
      (typeof args[2] !== "string" &&
        args[2] !== undefined &&
        !hasExplicitValOrAggInObj(args[2])));

  const dynamicMapping: string[] = ["table"];
  let restStartIdx: number;
  if (isArg0DottedWithNonColArg1) {
    restStartIdx = 1;
  } else if (omittedKeyColumn) {
    dynamicMapping.push(
      isAggStr(args[1]) ? "aggregateFunction" : "valueColumn",
    );
    restStartIdx = 2;
  } else {
    dynamicMapping.push(
      "keyColumn",
      isAggStr(args[2]) ? "aggregateFunction" : "valueColumn",
    );
    restStartIdx = 3;
  }
  for (let i = restStartIdx; i < args.length; i++) {
    pushGroupObjectRestArg(args[i], dynamicMapping);
  }
  return dynamicMapping;
};

export function normalizeJsonGroupObject(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (methodName === "groupObject" || scopedKey === "json.groupObject") {
    args = canonicalizeGroupObjectSchemaTable(args);
    effectiveParamMapping = buildGroupObjectMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
