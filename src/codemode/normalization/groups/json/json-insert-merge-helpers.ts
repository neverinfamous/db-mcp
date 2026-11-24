/**
 * db-mcp - JSON Insert and Merge Positional Helpers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import {
  combineJsonSchemaAndTable,
  hasJsonColumnKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isJsonMapLike,
  isNonDollarWhereOperatorRecord,
  isTwoArgJsonSchemaTableOpts,
  pushJsonFallbackKey,
  splitArg0UnquotedDots,
  stripJsonIdentifierQuotes,
  stripJsonOuterQuotes,
} from "./json-shared-helpers.js";

const INSERT_ALLOWED_OPT_KEYS = new Set([
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
  "data",
  "value",
  "json",
  "doc",
  "document",
  "otherColumns",
  "other_columns",
  "additionalColumns",
  "additional_columns",
  "extraColumns",
  "extra_columns",
  "schema",
  "database",
  "db",
  "alias",
]);

const hasInsertPayloadKey = (rec: Record<string, unknown>): boolean =>
  "data" in rec ||
  "value" in rec ||
  "json" in rec ||
  "doc" in rec ||
  "document" in rec;

const canonicalizeJsonInsertArgs = (args: unknown[]): unknown[] => {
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
    const isValidColIdent =
      /^[a-zA-Z_][a-zA-Z0-9_.\- ]*$/.test(stripJsonIdentifierQuotes(rawCol)) &&
      !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
      !rawCol.startsWith("{") &&
      !rawCol.startsWith("[") &&
      !rawCol.startsWith('"');
    const isSchemaPrefix =
      ["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        (args.length >= 5 || isValidColIdent));
    const isSwappedMainPrefix =
      (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      cleanArg0 !== "" &&
      !args[0].trim().startsWith("$") &&
      (args.length >= 5 || isValidColIdent);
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
      !rawTbl.startsWith("$")
    ) {
      return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
    }
    return args;
  }
  if (
    args.length === 3 &&
    isRecord(args[2]) &&
    !isNonDollarWhereOperatorRecord(args[2], true) &&
    hasJsonColumnKeyInRecord(args[2]) &&
    hasInsertPayloadKey(args[2]) &&
    !hasJsonTableKeyInRecord(args[2]) &&
    Object.keys(args[2]).every((k) => INSERT_ALLOWED_OPT_KEYS.has(k)) &&
    (((["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        hasJsonStrictColumnKeyInRecord(args[2]))) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase()) &&
      !rawTbl.startsWith("$")) ||
      ((["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
        !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
        cleanArg0 !== "" &&
        !args[0].trim().startsWith("$")))
  ) {
    const isSwappedMainOpt =
      (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
      !["main", "temp"].includes(cleanArg0.toLowerCase());
    const schemaPart = isSwappedMainOpt ? cleanArg1 : cleanArg0;
    const tblPart = isSwappedMainOpt ? args[0].trim() : rawTbl;
    return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
  }
  return args;
};

export const normalizeJsonInsertPositionals = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = canonicalizeJsonInsertArgs(initialArgs);
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const isArg0DottedTableCol =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return { args, effectiveParamMapping: ["schema"] };
  }
  if (
    args.length === 2 &&
    isArg0DottedTableCol &&
    !(
      isRecord(args[1]) &&
      hasJsonColumnKeyInRecord(args[1]) &&
      hasInsertPayloadKey(args[1])
    )
  ) {
    return { args, effectiveParamMapping: ["table", "data"] };
  }
  if (
    args.length === 3 &&
    isArg0DottedTableCol &&
    typeof args[1] !== "string" &&
    isRecord(args[2])
  ) {
    return { args, effectiveParamMapping: ["table", "data", "otherColumns"] };
  }
  return { args, effectiveParamMapping };
};

const canonicalizeJsonMergeThreeArgRecord = (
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
    !(
      "mergeData" in args[2] ||
      "merge_data" in args[2] ||
      "data" in args[2] ||
      "patch" in args[2] ||
      "value" in args[2] ||
      "values" in args[2] ||
      "object" in args[2] ||
      "json" in args[2] ||
      "doc" in args[2] ||
      "document" in args[2]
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

const canonicalizeJsonMergeArgs = (args: unknown[]): unknown[] => {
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
    return canonicalizeJsonMergeThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  const rawCol = args[2].trim();
  const cleanCol = stripJsonIdentifierQuotes(rawCol);
  const hasValidFourthMergeArg =
    isRecord(args[3]) ||
    isJsonMapLike(args[3]) ||
    (typeof args[3] === "string" &&
      args[3].trim().startsWith("{") &&
      args[3].trim().endsWith("}"));
  const isSchemaPrefix =
    (["main", "temp"].includes(cleanArg0.toLowerCase()) &&
      !rawCol.startsWith("{") &&
      !rawCol.startsWith("[") &&
      !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol)) ||
    (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
      cleanCol !== "" &&
      !/^(?:true|false|null|-?\d+(?:\.\d+)?)$/i.test(rawCol) &&
      !rawCol.startsWith("{") &&
      !rawCol.startsWith("[") &&
      !rawCol.startsWith("$") &&
      !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol) &&
      hasValidFourthMergeArg);
  const isSwappedMainPrefix =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase()) &&
    cleanArg0 !== "" &&
    !args[0].trim().startsWith("$") &&
    !rawCol.startsWith("{") &&
    !rawCol.startsWith("[") &&
    !/invalid|bad|err|malformed|not[\s_-]?json/i.test(rawCol) &&
    hasValidFourthMergeArg;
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
    !rawTbl.startsWith("$")
  ) {
    return [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
  }
  return args;
};

const MERGE_REST_KEYS = ["conditions", "deep", "expectedVersion"] as const;

export const normalizeJsonMergePositionals = (
  initialArgs: unknown[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  const args = canonicalizeJsonMergeArgs(initialArgs);
  if (isTwoArgJsonSchemaTableOpts(args)) {
    return { args, effectiveParamMapping: ["schema"] };
  }
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const isArg0DottedTableCol =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const isArg1MergeDataPayload =
    args.length >= 2 &&
    ((typeof args[1] === "string" &&
      args[1].trim().startsWith("{") &&
      args[1].trim().endsWith("}")) ||
      isJsonMapLike(args[1]) ||
      (isRecord(args[1]) &&
        !(
          hasJsonColumnKeyInRecord(args[1]) ||
          hasJsonTableKeyInRecord(args[1])
        )));
  const dynamicMapping: string[] =
    isArg0DottedTableCol && isArg1MergeDataPayload
      ? ["table", "mergeData"]
      : ["table", "column", "mergeData"];
  const startIdx = isArg0DottedTableCol && isArg1MergeDataPayload ? 2 : 3;
  for (let i = startIdx; i < args.length; i++) {
    const arg = args[i];
    const unquotedStrArg =
      typeof arg === "string" ? stripJsonOuterQuotes(arg) : "";
    if (
      (typeof arg === "boolean" ||
        (typeof arg === "string" &&
          ["true", "false"].includes(unquotedStrArg.toLowerCase()))) &&
      !dynamicMapping.includes("deep")
    ) {
      dynamicMapping.push("deep");
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          unquotedStrArg !== "" &&
          !isNaN(Number(unquotedStrArg)))) &&
      !dynamicMapping.includes("expectedVersion")
    ) {
      dynamicMapping.push("expectedVersion");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, MERGE_REST_KEYS);
    }
  }
  return { args, effectiveParamMapping: dynamicMapping };
};
