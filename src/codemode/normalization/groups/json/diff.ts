/**
 * db-mcp - JSON Diff Positional and Post-Mapping Normalizers
 */

import { splitTopLevelCommaPaths } from "../../../../adapters/sqlite/schemas/json/core.js";
import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  isJsonMapLike,
  isJsonSetLike,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  stripJsonIdentifierQuotes,
  stripJsonOuterQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const isJsonDiffMethod = (
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean =>
  (groupName === "json" &&
    (methodName === "diff" ||
      methodName === "compare" ||
      methodName === "jsonDiff")) ||
  scopedKey === "json.diff" ||
  scopedKey === "json.compare" ||
  scopedKey === "json.jsonDiff" ||
  (groupName === undefined &&
    (methodName === "diff" ||
      methodName === "compare" ||
      methodName === "jsonDiff"));

const canonicalizeDiffSchemaTable = (args: unknown[]): unknown[] => {
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return args;
  }
  const rawArg0 = args[0].trim();
  const cleanArg0 = stripJsonIdentifierQuotes(rawArg0);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripJsonIdentifierQuotes(rawTbl);
  const isSwappedSchema =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase())) ||
    (!["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1));

  if (args.length === 3 && isRecord(args[2])) {
    const hasColKey = hasJsonColumnKeyInRecord(args[2]);
    if (
      hasColKey &&
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1)) &&
      cleanArg0 !== "" &&
      cleanArg1 !== "" &&
      cleanArg0.toLowerCase() !== cleanArg1.toLowerCase() &&
      !rawArg0.startsWith("$") &&
      !rawTbl.startsWith("$")
    ) {
      const schemaPart = isSwappedSchema ? cleanArg1 : cleanArg0;
      const tblPart = isSwappedSchema ? rawArg0 : rawTbl;
      return [combineJsonSchemaAndTable(schemaPart, tblPart), args[2]];
    }
    return args;
  }
  if (args.length >= 4 && typeof args[2] === "string") {
    const rawCol = args[2].trim();
    const isAttachedSchemaWithPaths =
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1)) &&
      ((args.length >= 5 &&
        typeof args[3] === "string" &&
        args[3].trim().startsWith("$") &&
        typeof args[4] === "string" &&
        args[4].trim().startsWith("$")) ||
        Array.isArray(args[3]) ||
        isJsonSetLike(args[3]) ||
        isRecord(args[3]) ||
        (typeof args[3] === "string" &&
          (args[3].trim().startsWith("[") || args[3].includes(","))));
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        isAttachedSchemaWithPaths) &&
      cleanArg0 !== "" &&
      cleanArg1 !== "" &&
      cleanArg0.toLowerCase() !== cleanArg1.toLowerCase() &&
      !rawArg0.startsWith("$") &&
      !rawTbl.startsWith("$") &&
      !rawCol.startsWith("$") &&
      !rawCol.startsWith("[")
    ) {
      const schemaPart = isSwappedSchema ? cleanArg1 : cleanArg0;
      const tblPart = isSwappedSchema ? rawArg0 : rawTbl;
      return [
        combineJsonSchemaAndTable(schemaPart, tblPart),
        ...args.slice(2),
      ];
    }
  }
  return args;
};

const isDiffPathsTupleCandidate = (val: unknown): boolean => {
  const candidate = toJsonSetArray(val) ?? val;
  if (
    Array.isArray(candidate) &&
    candidate.length === 2 &&
    typeof candidate[0] === "string" &&
    typeof candidate[1] === "string"
  ) {
    return true;
  }
  if (typeof val === "string" && val.trim().startsWith("[")) {
    try {
      const parsedPaths: unknown = JSON.parse(val);
      if (
        Array.isArray(parsedPaths) &&
        parsedPaths.length === 2 &&
        typeof parsedPaths[0] === "string" &&
        typeof parsedPaths[1] === "string"
      ) {
        return true;
      }
    } catch {
      // Ignore parse failures and fall back to path1/path2
    }
  } else if (typeof val === "string" && val.includes(",")) {
    const parts = splitTopLevelCommaPaths(val.trim()).filter(
      (s) => s.length > 0,
    );
    if (parts.length === 2 && parts.every((p) => p.startsWith("$"))) {
      return true;
    }
  }
  return false;
};

const isDiffNumLikeVal = (v: unknown): boolean =>
  typeof v === "number" ||
  typeof v === "bigint" ||
  (typeof v === "string" && /^-?\d+$/.test(v.trim()));

const isDiffNumericBoolVal = (v: unknown): boolean =>
  v === 0 ||
  v === 1 ||
  v === 0n ||
  v === 1n ||
  (typeof v === "string" && /^[01]$/.test(stripJsonOuterQuotes(v)));

const DIFF_REST_KEYS = [
  "conditions",
  "limit",
  "onlyDifferences",
  "offset",
] as const;

const pushDiffNumericKey = (
  arg: unknown,
  nextArg: unknown,
  hasNextArg: boolean,
  dynamicMapping: string[],
): void => {
  if (!dynamicMapping.includes("limit")) {
    dynamicMapping.push("limit");
  } else if (
    !dynamicMapping.includes("onlyDifferences") &&
    isDiffNumericBoolVal(arg) &&
    (dynamicMapping.includes("offset") ||
      (dynamicMapping.includes("conditions") &&
        hasNextArg &&
        isDiffNumLikeVal(nextArg)))
  ) {
    dynamicMapping.push("onlyDifferences");
  } else if (!dynamicMapping.includes("offset")) {
    dynamicMapping.push("offset");
  } else {
    pushJsonFallbackKey(dynamicMapping, DIFF_REST_KEYS);
  }
};

const resolveDiffParamMapping = (args: readonly unknown[]): string[] => {
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return ["schema"];
  }
  const isDottedTableCol =
    typeof args[0] === "string" && args[0].includes(".");
  const isArg1PathsTuple =
    isDottedTableCol && isDiffPathsTupleCandidate(args[1]);
  const isArg1AndArg2Paths =
    isDottedTableCol &&
    !isArg1PathsTuple &&
    typeof args[1] === "string" &&
    args[1].trim().startsWith("$") &&
    typeof args[2] === "string" &&
    args[2].trim().startsWith("$");
  const isArg1Path1AndArg2Opts =
    isDottedTableCol &&
    !isArg1PathsTuple &&
    !isArg1AndArg2Paths &&
    args.length === 3 &&
    typeof args[1] === "string" &&
    args[1].trim().startsWith("$") &&
    (isRecord(args[2]) || isJsonMapLike(args[2]));
  const isPathsTuple =
    !isArg1PathsTuple &&
    !isArg1AndArg2Paths &&
    !isArg1Path1AndArg2Opts &&
    isDiffPathsTupleCandidate(args[2]);
  const isArg2Path1AndArg3Opts =
    !isArg1PathsTuple &&
    !isArg1AndArg2Paths &&
    !isArg1Path1AndArg2Opts &&
    !isPathsTuple &&
    args.length === 4 &&
    typeof args[1] === "string" &&
    !args[1].trim().startsWith("$") &&
    typeof args[2] === "string" &&
    args[2].trim().startsWith("$") &&
    (isRecord(args[3]) || isJsonMapLike(args[3]));
  const dynamicMapping: string[] = isArg1PathsTuple
    ? ["table", "paths"]
    : isArg1Path1AndArg2Opts
      ? ["table", "path1"]
      : isArg2Path1AndArg3Opts
        ? ["table", "column", "path1"]
        : isArg1AndArg2Paths
          ? ["table", "path1", "path2"]
          : isPathsTuple
            ? ["table", "column", "paths"]
            : ["table", "column", "path1", "path2"];
  const startIdx =
    isArg1PathsTuple || isArg1Path1AndArg2Opts
      ? 2
      : isArg1AndArg2Paths || isPathsTuple || isArg2Path1AndArg3Opts
        ? 3
        : 4;
  for (let i = startIdx; i < args.length; i++) {
    const arg = args[i];
    const isBoolLike =
      typeof arg === "boolean" ||
      (typeof arg === "string" &&
        /^(?:true|false)$/i.test(stripJsonOuterQuotes(arg)));
    if (isBoolLike && !dynamicMapping.includes("onlyDifferences")) {
      dynamicMapping.push("onlyDifferences");
    } else if (isDiffNumLikeVal(arg)) {
      pushDiffNumericKey(
        arg,
        args[i + 1],
        i + 1 < args.length,
        dynamicMapping,
      );
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, DIFF_REST_KEYS);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonDiff(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (isJsonDiffMethod(methodName, scopedKey, groupName)) {
    args = canonicalizeDiffSchemaTable(args);
    effectiveParamMapping = resolveDiffParamMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

export function applyJsonDiffPostMappingPaths(
  methodName: string,
  scopedKey: string | undefined,
  result: Record<string, unknown>,
  groupName?: string,
): void {
  if (!isJsonDiffMethod(methodName, scopedKey, groupName)) {
    return;
  }
  let pathsArr: unknown =
    result["paths"] ??
    result["jsonPaths"] ??
    result["comparePaths"] ??
    result["path"] ??
    result["jsonPath"];
  const setArr = toJsonSetArray(pathsArr);
  if (setArr !== undefined && !Array.isArray(pathsArr)) {
    pathsArr = setArr;
  }
  if (typeof pathsArr === "string") {
    const trimmedPaths = pathsArr.trim();
    if (trimmedPaths.startsWith("[")) {
      try {
        pathsArr = JSON.parse(trimmedPaths);
      } catch {
        // Leave as-is for Zod validation to report
      }
    } else if (trimmedPaths.includes(",")) {
      const parts = splitTopLevelCommaPaths(trimmedPaths).filter(
        (s) => s.length > 0,
      );
      if (parts.length === 2) {
        pathsArr = parts;
      }
    }
  }
  if (
    Array.isArray(pathsArr) &&
    pathsArr.length === 2 &&
    typeof pathsArr[0] === "string" &&
    typeof pathsArr[1] === "string"
  ) {
    result["path1"] ??= pathsArr[0];
    result["path2"] ??= pathsArr[1];
    delete result["paths"];
    delete result["jsonPaths"];
    delete result["comparePaths"];
    delete result["path"];
    delete result["jsonPath"];
  }
}
