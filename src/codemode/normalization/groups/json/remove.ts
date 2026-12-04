/**
 * db-mcp - JSON Remove Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonSetLike,
  isNonDollarWhereOperatorRecord,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  splitArg0UnquotedDots,
  stripJsonIdentifierQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const hasRemovePathKeyInRecord = (rec: Record<string, unknown>): boolean =>
  "path" in rec ||
  "jsonPath" in rec ||
  "targetPath" in rec ||
  "objectPath" in rec ||
  "arrayPath" in rec ||
  "paths" in rec ||
  "jsonPaths" in rec ||
  "keys" in rec;

const canonicalizeRemoveThreeArgRecord = (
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
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    cleanArg0 !== "" &&
    !rawArg0.startsWith("$");
  if (!forwardMatch && !swappedMatch) {
    return args;
  }
  const isSwappedMainOpt =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase());
  const schemaPart = isSwappedMainOpt ? cleanArg1 : cleanArg0;
  const tblPart = isSwappedMainOpt ? rawArg0 : rawTbl;
  return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
};

const canonicalizeJsonRemoveSchemaTable = (args: unknown[]): unknown[] => {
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
  if (args.length < 4 || typeof args[2] !== "string") {
    return canonicalizeRemoveThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  const rawCol = args[2].trim();
  const fourthArgList = toJsonSetArray(args[3]) ?? args[3];
  const hasPathFourthArg =
    (typeof fourthArgList === "string" &&
      (fourthArgList.trim().startsWith("$") ||
        fourthArgList.trim().startsWith("["))) ||
    (Array.isArray(fourthArgList) &&
      fourthArgList.length > 0 &&
      typeof fourthArgList[0] === "string" &&
      fourthArgList[0].trim().startsWith("$")) ||
    (args.length === 4 &&
      isRecord(args[3]) &&
      hasRemovePathKeyInRecord(args[3]));
  const isSchemaPrefix =
    ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
    (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) && hasPathFourthArg);
  const isSwappedMainPrefix =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    cleanArg0 !== "" &&
    !args[0].trim().startsWith("$") &&
    !rawCol.startsWith("$") &&
    !rawCol.startsWith("[") &&
    !rawCol.startsWith("{") &&
    hasPathFourthArg;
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
};

const REMOVE_REST_KEYS = ["conditions", "expectedVersion"] as const;

interface DottedRemoveFlags {
  readonly isDottedMultiPositionalPaths: boolean;
  readonly isDottedPathsArray: boolean;
  readonly isDottedSinglePath: boolean;
}

const resolveDottedRemoveFlags = (
  args: readonly unknown[],
): DottedRemoveFlags => {
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const hasDottedArg0 =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const secondArgList = toJsonSetArray(args[1]) ?? args[1];
  const isDottedMultiPositionalPaths =
    hasDottedArg0 &&
    typeof args[1] === "string" &&
    args[1].trim().startsWith("$") &&
    typeof args[2] === "string" &&
    args[2].trim().startsWith("$");
  const isDottedPathsArray =
    hasDottedArg0 &&
    ((Array.isArray(secondArgList) &&
      secondArgList.length > 0 &&
      typeof secondArgList[0] === "string" &&
      secondArgList[0].trim().startsWith("$")) ||
      isDottedMultiPositionalPaths);
  const isDottedSinglePath =
    hasDottedArg0 &&
    !isDottedPathsArray &&
    typeof args[1] === "string" &&
    /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
    !(
      args.length >= 3 &&
      (typeof args[2] === "string"
        ? args[2].trim().startsWith("$")
        : Array.isArray(args[2]) &&
          args[2].length > 0 &&
          typeof args[2][0] === "string" &&
          args[2][0].trim().startsWith("$"))
    );
  return {
    isDottedMultiPositionalPaths,
    isDottedPathsArray,
    isDottedSinglePath,
  };
};

interface RemoveBaseMapping {
  readonly baseMapping: string[];
  readonly removeStartIdx: number;
  readonly acceptingMorePaths: boolean;
}

const resolveRemoveBaseMapping = (
  args: readonly unknown[],
): RemoveBaseMapping => {
  const {
    isDottedMultiPositionalPaths,
    isDottedPathsArray,
    isDottedSinglePath,
  } = resolveDottedRemoveFlags(args);
  const isMultiPositionalPaths =
    !isDottedMultiPositionalPaths &&
    typeof args[2] === "string" &&
    args[2].trim().startsWith("$") &&
    typeof args[3] === "string" &&
    args[3].trim().startsWith("$");
  const isPathsArray =
    !isDottedPathsArray &&
    !isDottedSinglePath &&
    (Array.isArray(args[2]) || isJsonSetLike(args[2]) || isMultiPositionalPaths);
  const isTwoArgSchemaOpts = isTwoArgJsonSchemaTableOpts(args);
  const isTwoArgColOpts =
    args.length === 2 &&
    !isTwoArgSchemaOpts &&
    isRecord(args[1]) &&
    hasJsonColumnKeyInRecord(args[1]);
  const isThreeArgPathOpts =
    args.length === 3 &&
    !isDottedPathsArray &&
    !isDottedSinglePath &&
    isRecord(args[2]) &&
    hasRemovePathKeyInRecord(args[2]);
  const baseMapping: string[] = isTwoArgSchemaOpts
    ? ["schema"]
    : isTwoArgColOpts
      ? ["table", "conditions"]
      : isDottedPathsArray
        ? ["table", "paths"]
        : isDottedSinglePath
          ? ["table", "path"]
          : isThreeArgPathOpts
            ? ["table", "column", "conditions"]
            : ["table", "column", isPathsArray ? "paths" : "path"];
  return {
    baseMapping,
    removeStartIdx:
      isTwoArgSchemaOpts ||
      isTwoArgColOpts ||
      isDottedPathsArray ||
      isDottedSinglePath
        ? 2
        : 3,
    acceptingMorePaths: isMultiPositionalPaths || isDottedMultiPositionalPaths,
  };
};

const buildJsonRemoveMapping = (args: readonly unknown[]): string[] => {
  const resolved = resolveRemoveBaseMapping(args);
  const dynamicMapping = [...resolved.baseMapping];
  let acceptingMorePaths = resolved.acceptingMorePaths;
  for (let i = resolved.removeStartIdx; i < args.length; i++) {
    const arg = args[i];
    if (
      acceptingMorePaths &&
      typeof arg === "string" &&
      arg.trim().startsWith("$")
    ) {
      dynamicMapping.push("paths");
      continue;
    }
    acceptingMorePaths = false;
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
      pushJsonFallbackKey(dynamicMapping, REMOVE_REST_KEYS);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonRemove(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "remove" ||
    scopedKey === "json.remove" ||
    (groupName === "json" && methodName === "delete") ||
    scopedKey === "json.delete"
  ) {
    args = canonicalizeJsonRemoveSchemaTable(args);
    effectiveParamMapping = buildJsonRemoveMapping(args);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
