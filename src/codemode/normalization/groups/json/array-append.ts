/**
 * db-mcp - JSON arrayAppend Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  hasJsonSchemaKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonIntStr,
  isNonDollarWhereOperatorRecord,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const hasArrayAppendPathFourthArg = (args: readonly unknown[]): boolean => {
  const arg3Array = toJsonSetArray(args[3]);
  return (
    (args.length >= 5 &&
      ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
        (arg3Array?.length === 1 &&
          typeof arg3Array[0] === "string" &&
          arg3Array[0].trim().startsWith("$")))) ||
    (args.length === 4 &&
      isRecord(args[3]) &&
      ("value" in args[3] ||
        "newValue" in args[3] ||
        "new_value" in args[3] ||
        "data" in args[3] ||
        "item" in args[3] ||
        "element" in args[3]))
  );
};

const canonicalizeArrayAppendSchemaTable = (args: unknown[]): unknown[] => {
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
  if (args.length >= 4 && typeof args[2] === "string") {
    const rawCol = args[2].trim();
    const hasPathFourthArg = hasArrayAppendPathFourthArg(args);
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
      !rawCol.startsWith("{");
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
      !rawCol.startsWith("{")
    ) {
      return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
    }
    return args;
  }
  if (
    args.length === 3 &&
    isRecord(args[2]) &&
    !isNonDollarWhereOperatorRecord(args[2], false) &&
    hasJsonColumnKeyInRecord(args[2]) &&
    !hasJsonTableKeyInRecord(args[2]) &&
    (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        hasJsonStrictColumnKeyInRecord(args[2]))) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !rawTbl.startsWith("$")) ||
      ((["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
        cleanArg0 !== "" &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        !args[0].trim().startsWith("$")))
  ) {
    const isSwapped =
      (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase());
    const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
    const tblPart = isSwapped ? args[0].trim() : rawTbl;
    return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
  }
  return args;
};

const isArrayAppendArg3CondRecord = (
  arg3: unknown,
  isInvalidPathLikeArg2: boolean,
): boolean => {
  if (!isRecord(arg3)) return false;
  if (
    "value" in arg3 ||
    "newValue" in arg3 ||
    "new_value" in arg3 ||
    "data" in arg3 ||
    "item" in arg3 ||
    "element" in arg3
  ) {
    return false;
  }
  return (
    "conditions" in arg3 ||
    "condition" in arg3 ||
    "filter" in arg3 ||
    "where" in arg3 ||
    "whereClause" in arg3 ||
    "where_clause" in arg3 ||
    "expectedVersion" in arg3 ||
    "expected_version" in arg3 ||
    "version" in arg3 ||
    "path" in arg3 ||
    "jsonPath" in arg3 ||
    "arrayPath" in arg3 ||
    "targetPath" in arg3 ||
    hasJsonSchemaKeyInRecord(arg3) ||
    ((typeof arg3["column"] === "string" ||
      typeof arg3["col"] === "string" ||
      typeof arg3["field"] === "string") &&
      ("operator" in arg3 ||
        "op" in arg3 ||
        "value" in arg3 ||
        "val" in arg3)) ||
    (!isInvalidPathLikeArg2 &&
      Object.keys(arg3).length > 0 &&
      Object.values(arg3).every(
        (v) =>
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean" ||
          v === null,
      ))
  );
};

const isArrayAppendOmittedPath = (args: readonly unknown[]): boolean => {
  const arg2Array = toJsonSetArray(args[2]);
  const isStringOrSinglePathArray =
    typeof args[2] === "string" ||
    args[2] === undefined ||
    args[2] === null ||
    (arg2Array?.length === 1 &&
      typeof arg2Array[0] === "string" &&
      arg2Array[0].trim().startsWith("$"));
  const isStructuredConditionsArray =
    Array.isArray(args[3]) &&
    args[3].length > 0 &&
    args[3].every(
      (item) =>
        isRecord(item) &&
        (typeof item["column"] === "string" ||
          typeof item["col"] === "string" ||
          typeof item["field"] === "string") &&
        ("operator" in item ||
          "op" in item ||
          "value" in item ||
          "val" in item),
    );
  const isSqlOrJsonWhereString =
    typeof args[3] === "string" &&
    !args[3].trim().startsWith("$") &&
    (((args[3].trim().startsWith("{") && args[3].trim().endsWith("}")) ||
      (args[3].trim().startsWith("[") &&
        args[3].trim().endsWith("]") &&
        args[3].includes("{"))) ||
      /(?:[=<>!]|(?:\s+(?:IS|IN|LIKE|GLOB|BETWEEN|AND|OR)\s+))/i.test(
        args[3],
      ));
  const hasValidFifthArgForOmittedPath =
    args.length === 4 ||
    (args.length === 5 &&
      (typeof args[4] === "number" ||
        typeof args[4] === "bigint" ||
        (typeof args[4] === "string" && isJsonIntStr(args[4])) ||
        (isRecord(args[4]) &&
          ("expectedVersion" in args[4] ||
            "expected_version" in args[4] ||
            "version" in args[4] ||
            hasJsonSchemaKeyInRecord(args[4]) ||
            "path" in args[4] ||
            "jsonPath" in args[4] ||
            "arrayPath" in args[4] ||
            "targetPath" in args[4]))));
  const isInvalidPathLikeArg2 =
    typeof args[2] === "string" && /invalid|bad|err|malformed/i.test(args[2]);
  const isOmittedPathWithConditionsOrOptions =
    hasValidFifthArgForOmittedPath &&
    ((typeof args[2] === "string" && !args[2].trim().startsWith("$")) ||
      args[2] === null) &&
    (isStructuredConditionsArray ||
      (!isInvalidPathLikeArg2 && isSqlOrJsonWhereString) ||
      isArrayAppendArg3CondRecord(args[3], isInvalidPathLikeArg2));
  return (
    args.length === 3 ||
    !isStringOrSinglePathArray ||
    isOmittedPathWithConditionsOrOptions ||
    (typeof args[0] === "string" &&
      args[0].includes(".") &&
      typeof args[1] === "string" &&
      args[1].trim().startsWith("$"))
  );
};

const resolveArrayAppendMapping = (args: readonly unknown[]): string[] => {
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return ["schema"];
  }
  if (
    args.length === 2 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    isRecord(args[1]) &&
    !(
      hasJsonTableKeyInRecord(args[1]) ||
      hasJsonColumnKeyInRecord(args[1]) ||
      "value" in args[1] ||
      "newValue" in args[1] ||
      "new_value" in args[1] ||
      "data" in args[1] ||
      "item" in args[1] ||
      "element" in args[1]
    )
  ) {
    return ["table", "value"];
  }
  const omitsPath = isArrayAppendOmittedPath(args);
  const dynamicMapping: string[] = omitsPath
    ? ["table", "column", "value"]
    : ["table", "column", "path", "value"];
  const startIdx = omitsPath ? 3 : 4;
  const restKeys = ["conditions", "expectedVersion"];
  for (let i = startIdx; i < args.length; i++) {
    const arg = args[i];
    if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          /^-?\d+$/.test(arg.trim()))) &&
      !dynamicMapping.includes("expectedVersion")
    ) {
      dynamicMapping.push("expectedVersion");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, restKeys);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonArrayAppend(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "arrayAppend" ||
    scopedKey === "json.arrayAppend" ||
    methodName === "append" ||
    scopedKey === "json.append" ||
    methodName === "push" ||
    scopedKey === "json.push"
  ) {
    args = canonicalizeArrayAppendSchemaTable(args);
    effectiveParamMapping = resolveArrayAppendMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
