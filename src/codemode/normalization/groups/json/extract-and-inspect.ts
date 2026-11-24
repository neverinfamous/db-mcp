/**
 * db-mcp - JSON Extract, Type, ArrayLength, Keys, and Each Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isNonDollarWhereOperatorRecord,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  stripJsonOuterQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const hasExtractPathFourthArg = (args: readonly unknown[]): boolean => {
  const arg3Array = toJsonSetArray(args[3]);
  return (
    args.length >= 4 &&
    (args[3] === null ||
      args[3] === undefined ||
      (typeof args[3] === "string" &&
        (args[3].trim().startsWith("$") ||
          /^\[\s*["']\s*\$/u.test(args[3].trim()))) ||
      (arg3Array !== undefined &&
        arg3Array.length > 0 &&
        typeof arg3Array[0] === "string" &&
        arg3Array[0].trim().startsWith("$")))
  );
};

const canonicalizeExtractThreeArgRecord = (
  args: unknown[],
  rawArg0: string,
  cleanArg0: string,
  rawTbl: string,
  cleanArg1: string,
): unknown[] => {
  if (
    args.length !== 3 ||
    !isRecord(args[2]) ||
    isNonDollarWhereOperatorRecord(args[2], true) ||
    !hasJsonColumnKeyInRecord(args[2]) ||
    hasJsonTableKeyInRecord(args[2])
  ) {
    return args;
  }
  const forwardMatch =
    (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        hasJsonStrictColumnKeyInRecord(args[2]))) &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !rawTbl.startsWith("$");
  const swappedMatch =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    !rawArg0.startsWith("$");
  if (!forwardMatch && !swappedMatch) {
    return args;
  }
  const isSwapped =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase());
  const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
  const tblPart = isSwapped ? rawArg0 : rawTbl;
  return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
};

const canonicalizeExtractSchemaTable = (args: unknown[]): unknown[] => {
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
    return canonicalizeExtractThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  const rawCol = args[2].trim();
  const isWhereLikeCol =
    /[=<>!]|--|\/\*|;|\s+(?:is|in|like|glob|between|and|or)\s+/i.test(rawCol);
  const hasPathFourthArg = hasExtractPathFourthArg(args);
  const isSchemaPrefix =
    ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
    (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
  const isSwappedMainPrefix =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) &&
        hasPathFourthArg)) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    !args[0].trim().startsWith("$") &&
    !rawCol.startsWith("$") &&
    !rawCol.startsWith("[") &&
    !rawCol.startsWith("{") &&
    !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
    !isWhereLikeCol;
  if (isSwappedMainPrefix) {
    return [
      combineJsonSchemaAndTable(cleanArg1, args[0].trim()),
      ...args.slice(2),
    ];
  }
  if (
    isSchemaPrefix &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
    !rawTbl.startsWith("$") &&
    !rawCol.startsWith("$") &&
    !rawCol.startsWith("[") &&
    !rawCol.startsWith("{") &&
    !/^(?:true|false|-?\d+)$/i.test(rawCol) &&
    !isWhereLikeCol
  ) {
    return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
  }
  return args;
};

const EXTRACT_REST_KEYS = ["path", "conditions", "limit", "offset"] as const;

const isExtractSqlWhereString = (arg: unknown): boolean =>
  typeof arg === "string" &&
  !arg.trim().startsWith("$") &&
  (((arg.trim().startsWith("{") && arg.trim().endsWith("}")) ||
    (arg.trim().startsWith("[") &&
      arg.trim().endsWith("]") &&
      !/^\[\s*["']/.test(arg.trim()))) ||
    /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(arg));

const isExtractPathCandidate = (
  arg: unknown,
  argStrArray: unknown[] | undefined,
  dynamicMapping: readonly string[],
): boolean =>
  (typeof arg === "string" ||
    arg === undefined ||
    arg === null ||
    (argStrArray !== undefined &&
      argStrArray.length > 0 &&
      argStrArray.every((item) => typeof item === "string"))) &&
  !dynamicMapping.includes("path") &&
  (!dynamicMapping.includes("conditions") ||
    (typeof arg === "string" && arg.trim().startsWith("$")) ||
    (argStrArray !== undefined &&
      argStrArray.length > 0 &&
      typeof argStrArray[0] === "string" &&
      argStrArray[0].trim().startsWith("$")));

const buildExtractDynamicMapping = (args: readonly unknown[]): string[] => {
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return ["schema"];
  }
  if (
    args.length === 2 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    isRecord(args[1]) &&
    ("operator" in args[1] ||
      "op" in args[1] ||
      "value" in args[1] ||
      "val" in args[1] ||
      !(
        "column" in args[1] ||
        "col" in args[1] ||
        "field" in args[1] ||
        "columnName" in args[1] ||
        "jsonColumn" in args[1] ||
        "dataColumn" in args[1]
      ))
  ) {
    return ["table", "conditions"];
  }
  const dynamicMapping: string[] = ["table", "column"];
  for (let i = 2; i < args.length; i++) {
    const arg = args[i];
    const argStrArray = toJsonSetArray(arg);
    if (
      typeof arg === "number" ||
      typeof arg === "bigint" ||
      (typeof arg === "string" && /^-?\d+$/.test(stripJsonOuterQuotes(arg)))
    ) {
      if (!dynamicMapping.includes("limit")) {
        dynamicMapping.push("limit");
      } else if (!dynamicMapping.includes("offset")) {
        dynamicMapping.push("offset");
      } else {
        pushJsonFallbackKey(dynamicMapping, EXTRACT_REST_KEYS);
      }
    } else if (
      isExtractSqlWhereString(arg) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else if (isExtractPathCandidate(arg, argStrArray, dynamicMapping)) {
      dynamicMapping.push("path");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, EXTRACT_REST_KEYS);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonExtractAndInspect(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    (groupName !== "text" &&
      (methodName === "extract" ||
        scopedKey === "json.extract" ||
        (groupName === "json" && methodName === "get") ||
        scopedKey === "json.get")) ||
    methodName === "type" ||
    scopedKey === "json.type" ||
    methodName === "arrayLength" ||
    scopedKey === "json.arrayLength" ||
    methodName === "keys" ||
    scopedKey === "json.keys" ||
    methodName === "each" ||
    scopedKey === "json.each"
  ) {
    args = canonicalizeExtractSchemaTable(args);
    effectiveParamMapping = buildExtractDynamicMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
