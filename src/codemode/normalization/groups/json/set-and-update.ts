/**
 * db-mcp - JSON Set and Update Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonMapLike,
  isTwoArgJsonSchemaTableOpts,
  mapToJsonRecord,
  pushJsonFallbackKey,
  splitArg0UnquotedDots,
  stripJsonIdentifierQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

const ALLOWED_SINGLE_SET_KEYS = new Set([
  "path",
  "jsonPath",
  "value",
  "newValue",
  "data",
]);

const hasSetPathKeyInRecord = (rec: Record<string, unknown>): boolean =>
  "path" in rec ||
  "jsonPath" in rec ||
  "targetPath" in rec ||
  "objectPath" in rec ||
  "arrayPath" in rec ||
  "paths" in rec ||
  "sets" in rec ||
  "set" in rec ||
  "updates" in rec ||
  "entries" in rec;

const isJsonSetsPayload = (
  rawCandidate: unknown,
  isSetMethod: boolean,
): boolean => {
  if (!isSetMethod) return false;
  let candidate: unknown = rawCandidate;
  const setArr = toJsonSetArray(candidate);
  if (setArr !== undefined && !Array.isArray(candidate)) {
    candidate = setArr;
  } else if (isJsonMapLike(candidate)) {
    candidate = mapToJsonRecord(candidate);
  } else if (typeof candidate === "string") {
    const trimmedCandidate = candidate.trim();
    if (
      (trimmedCandidate.startsWith("[") && trimmedCandidate.endsWith("]")) ||
      (trimmedCandidate.startsWith("{") && trimmedCandidate.endsWith("}"))
    ) {
      try {
        candidate = JSON.parse(trimmedCandidate);
      } catch {
        // Leave as raw string
      }
    }
  }
  return (
    (Array.isArray(candidate) &&
      candidate.length > 0 &&
      candidate.every(
        (item) =>
          isRecord(item) &&
          (typeof item["path"] === "string" ||
            typeof item["jsonPath"] === "string"),
      )) ||
    (isRecord(candidate) &&
      (((typeof candidate["path"] === "string" ||
        typeof candidate["jsonPath"] === "string") &&
        ("value" in candidate ||
          "newValue" in candidate ||
          "data" in candidate) &&
        Object.keys(candidate).every((k) => ALLOWED_SINGLE_SET_KEYS.has(k))) ||
        (Object.keys(candidate).length > 0 &&
          Object.keys(candidate).every((k) => k.trim().startsWith("$")))))
  );
};

const canonicalizeSetUpdateThreeArgRecord = (
  args: unknown[],
  rawArg0: string,
  cleanArg0: string,
  rawTbl: string,
  cleanArg1: string,
): unknown[] => {
  if (
    args.length !== 3 ||
    !isRecord(args[2]) ||
    (("operator" in args[2] ||
      "op" in args[2] ||
      "value" in args[2] ||
      "val" in args[2]) &&
      !hasSetPathKeyInRecord(args[2]) &&
      !Object.keys(args[2]).some((k) => k.trim().startsWith("$"))) ||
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

const canonicalizeSetUpdateSchemaTable = (
  args: unknown[],
  isSetMethod: boolean,
): unknown[] => {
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
    return canonicalizeSetUpdateThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  const rawCol = args[2].trim();
  const hasPathFourthArg =
    (args.length >= 5 &&
      ((typeof args[3] === "string" && args[3].trim().startsWith("$")) ||
        (Array.isArray(args[3]) &&
          args[3].length === 1 &&
          typeof args[3][0] === "string" &&
          args[3][0].trim().startsWith("$")))) ||
    (args.length === 4 &&
      isRecord(args[3]) &&
      hasSetPathKeyInRecord(args[3])) ||
    isJsonSetsPayload(args[3], isSetMethod);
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

const SET_UPDATE_REST_KEYS = ["conditions", "expectedVersion"] as const;

const buildSetUpdateMapping = (
  args: readonly unknown[],
  isSetMethod: boolean,
): string[] => {
  const isSetsArg = isJsonSetsPayload(args[2], isSetMethod);
  const isTwoArgSchemaTableOpts = isTwoArgJsonSchemaTableOpts(args);
  const isTwoArgColumnOpts =
    args.length === 2 &&
    !isTwoArgSchemaTableOpts &&
    isRecord(args[1]) &&
    hasJsonColumnKeyInRecord(args[1]);
  const isThreeArgPathOpts =
    args.length === 3 &&
    !isSetsArg &&
    isRecord(args[2]) &&
    hasSetPathKeyInRecord(args[2]);
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const isDottedArg0 =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const isDottedTableColSets =
    args.length >= 2 &&
    !isTwoArgSchemaTableOpts &&
    !isTwoArgColumnOpts &&
    !isThreeArgPathOpts &&
    !isSetsArg &&
    isDottedArg0 &&
    isJsonSetsPayload(args[1], isSetMethod);
  const isDottedTableColUpdate =
    args.length >= 3 &&
    !isSetsArg &&
    !isDottedTableColSets &&
    !isThreeArgPathOpts &&
    isDottedArg0 &&
    typeof args[1] === "string" &&
    /^(\$|\$\.|\$\[)/.test(args[1].trim()) &&
    !(
      args.length >= 4 &&
      typeof args[2] === "string" &&
      /^(\$|\$\.|\$\[)/.test(args[2].trim())
    );
  const dynamicMapping: string[] = isTwoArgSchemaTableOpts
    ? ["schema"]
    : isTwoArgColumnOpts
      ? ["table", "conditions"]
      : isDottedTableColSets
        ? ["table", "sets"]
        : isThreeArgPathOpts
          ? ["table", "column", "conditions"]
          : isSetsArg
            ? ["table", "column", "sets"]
            : isDottedTableColUpdate
              ? ["table", "path", "value"]
              : ["table", "column", "path", "value"];
  const startIdx =
    isTwoArgSchemaTableOpts || isTwoArgColumnOpts || isDottedTableColSets
      ? 2
      : isThreeArgPathOpts || isSetsArg || isDottedTableColUpdate
        ? 3
        : 4;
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
      pushJsonFallbackKey(dynamicMapping, SET_UPDATE_REST_KEYS);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonSetAndUpdate(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "set" ||
    methodName === "put" ||
    scopedKey === "json.set" ||
    scopedKey === "json.put" ||
    (groupName === "json" && methodName === "update") ||
    scopedKey === "json.update"
  ) {
    const isSetMethod =
      methodName === "set" ||
      methodName === "put" ||
      scopedKey === "json.set" ||
      scopedKey === "json.put";
    args = canonicalizeSetUpdateSchemaTable(args, isSetMethod);
    effectiveParamMapping = buildSetUpdateMapping(args, isSetMethod);
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
