/**
 * db-mcp - Shared JSON Column Operation Helpers
 * (normalizeColumn, storageInfo, securityScan, jsonbConvert)
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  combineJsonSchemaAndTable,
  hasDottedColumnInRecord,
  hasJsonColumnKeyInRecord,
  hasJsonSchemaKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonMapLike,
  isJsonSqlConditionStr,
  isWhereConditionObject,
  stripJsonIdentifierQuotes,
  stripJsonOuterQuotes,
  toJsonSetArray,
} from "./json-shared-helpers.js";

export const isJsonOutputFormatStr = (s: string): boolean =>
  ["text", "jsonb", "preserve"].includes(
    stripJsonOuterQuotes(s).toLowerCase(),
  );

export const isTwoArgJsonColOpSchemaTableOpts = (
  args: readonly unknown[],
): boolean =>
  args.length === 2 &&
  typeof args[0] === "string" &&
  isRecord(args[1]) &&
  !isWhereConditionObject(args[1]) &&
  (hasJsonTableKeyInRecord(args[1], true) ||
    hasDottedColumnInRecord(args[1])) &&
  !hasJsonSchemaKeyInRecord(args[1]);

const canonicalizeColOpThreeArgRecord = (
  args: unknown[],
  rawArg0: string,
  cleanArg0: string,
  rawTbl: string,
  cleanArg1: string,
): unknown[] => {
  if (
    ["main", "temp"].includes(cleanArg1.toLowerCase()) ||
    (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))
  ) {
    return [combineJsonSchemaAndTable(cleanArg1, rawArg0), ...args.slice(2)];
  }
  return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
};

export const canonicalizeJsonColOpSchemaTable = (
  args: unknown[],
  rejectOutputFormatArg2: boolean,
): unknown[] => {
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
  const cleanArg2Num =
    typeof args[2] === "string" ? stripJsonOuterQuotes(args[2]) : "";

  if (
    typeof args[2] === "string" &&
    cleanArg2Num !== "" &&
    isNaN(Number(cleanArg2Num)) &&
    (!rejectOutputFormatArg2 || !isJsonOutputFormatStr(args[2])) &&
    !isJsonSqlConditionStr(args[2])
  ) {
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        (args.length >= 4 && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0))) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase())
    ) {
      return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
    }
    if (
      (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (args.length >= 4 && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase())
    ) {
      return [combineJsonSchemaAndTable(cleanArg1, rawArg0), ...args.slice(2)];
    }
    return args;
  }

  if (
    args.length === 3 &&
    isRecord(args[2]) &&
    !isWhereConditionObject(args[2]) &&
    hasJsonColumnKeyInRecord(args[2]) &&
    !hasJsonTableKeyInRecord(args[2], true) &&
    (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) ||
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1) ||
      ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      ["main", "temp"].includes(cleanArg1.toLowerCase())) &&
    cleanArg0 !== "" &&
    cleanArg1 !== ""
  ) {
    return canonicalizeColOpThreeArgRecord(
      args,
      rawArg0,
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  return args;
};

export const isJsonColOpArg1NonColumn = (
  args: readonly unknown[],
  hasDottedArg0: boolean,
  checkOutputFormat: boolean,
): boolean => {
  if (!hasDottedArg0 || args.length < 2) {
    return false;
  }
  const arg1 = args[1];
  if (typeof arg1 === "number" || typeof arg1 === "bigint") {
    return true;
  }
  if (typeof arg1 === "string" && arg1.trim() !== "") {
    if (
      !isNaN(Number(stripJsonOuterQuotes(arg1))) ||
      (checkOutputFormat && isJsonOutputFormatStr(arg1)) ||
      isJsonSqlConditionStr(arg1)
    ) {
      return true;
    }
  }
  if (isJsonMapLike(arg1)) {
    return true;
  }
  const arg1Arr = toJsonSetArray(arg1);
  if (arg1Arr?.some((e) => isRecord(e)) === true) {
    return true;
  }
  return (
    isRecord(arg1) &&
    (isWhereConditionObject(arg1) || !hasJsonColumnKeyInRecord(arg1))
  );
};
