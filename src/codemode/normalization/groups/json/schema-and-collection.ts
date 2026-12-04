/**
 * db-mcp - JSON analyzeSchema and createJsonCollection Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
import { normalizeCreateJsonCollectionPositionals } from "./json-collection-helpers.js";
import {
  combineJsonSchemaAndTable,
  hasDottedColumnInRecord,
  hasJsonColumnKeyInRecord,
  hasJsonSchemaKeyInRecord,
  hasJsonStrictColumnKeyInRecord,
  hasJsonTableKeyInRecord,
  isNonDollarWhereOperatorRecord,
  stripJsonIdentifierQuotes,
} from "./json-shared-helpers.js";

const canonicalizeAnalyzeSchemaThreeArgRecord = (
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
    hasJsonTableKeyInRecord(args[2], true)
  ) {
    return args;
  }
  const forwardMatch =
    (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
      (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg0) &&
        hasJsonStrictColumnKeyInRecord(args[2]))) &&
    cleanArg1 !== "" &&
    !["main", "temp"].includes(cleanArg1.toLowerCase());
  const swappedMatch =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (cleanArg0.includes(".") &&
        !cleanArg1.includes(".") &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    cleanArg0 !== "" &&
    !["main", "temp"].includes(cleanArg0.toLowerCase());
  if (!forwardMatch && !swappedMatch) {
    return args;
  }
  const isSwapped =
    (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
      (cleanArg0.includes(".") &&
        !cleanArg1.includes(".") &&
        /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
    !["main", "temp"].includes(cleanArg0.toLowerCase());
  const schemaPart = isSwapped ? cleanArg1 : cleanArg0;
  const tblPart = isSwapped ? rawArg0 : rawTbl;
  return [combineJsonSchemaAndTable(schemaPart, tblPart), ...args.slice(2)];
};

const normalizeAnalyzeSchemaPositionals = (
  initialArgs: unknown[],
  effectiveParamMapping: string[],
): { args: unknown[]; effectiveParamMapping: string[] } => {
  let args = initialArgs;
  if (
    args.length === 2 &&
    typeof args[0] === "string" &&
    isRecord(args[1]) &&
    (hasJsonTableKeyInRecord(args[1], true) ||
      hasDottedColumnInRecord(args[1])) &&
    !hasJsonSchemaKeyInRecord(args[1])
  ) {
    return { args, effectiveParamMapping: ["schema"] };
  }
  if (
    args.length < 3 ||
    typeof args[0] !== "string" ||
    typeof args[1] !== "string"
  ) {
    return { args, effectiveParamMapping };
  }
  const cleanArg0 = stripJsonIdentifierQuotes(args[0]);
  const rawTbl = args[1].trim();
  const cleanArg1 = stripJsonIdentifierQuotes(rawTbl);
  if (
    typeof args[2] === "string" &&
    args[2].trim() !== "" &&
    isNaN(Number(args[2].trim()))
  ) {
    if (
      (["main", "temp"].includes(cleanArg0.toLowerCase()) ||
        (args.length >= 4 && cleanArg0 !== "" && !cleanArg0.includes("."))) &&
      cleanArg1 !== "" &&
      !["main", "temp"].includes(cleanArg1.toLowerCase())
    ) {
      args = [combineJsonSchemaAndTable(cleanArg0, rawTbl), ...args.slice(2)];
    } else if (
      (["main", "temp"].includes(cleanArg1.toLowerCase()) ||
        (args.length >= 4 &&
          cleanArg0.includes(".") &&
          !cleanArg1.includes(".") &&
          /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleanArg1))) &&
      cleanArg0 !== "" &&
      !["main", "temp"].includes(cleanArg0.toLowerCase())
    ) {
      args = [
        combineJsonSchemaAndTable(cleanArg1, args[0].trim()),
        ...args.slice(2),
      ];
    }
  } else {
    args = canonicalizeAnalyzeSchemaThreeArgRecord(
      args,
      args[0].trim(),
      cleanArg0,
      rawTbl,
      cleanArg1,
    );
  }
  return { args, effectiveParamMapping };
};

export function normalizeJsonSchemaAndCollection(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "analyzeSchema" ||
    scopedKey === "json.analyzeSchema" ||
    (groupName === "json" && methodName === "schema") ||
    scopedKey === "json.schema"
  ) {
    const resolved = normalizeAnalyzeSchemaPositionals(
      args,
      effectiveParamMapping,
    );
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  if (
    methodName === "createJsonCollection" ||
    scopedKey === "json.createJsonCollection" ||
    methodName === "collection" ||
    scopedKey === "json.collection"
  ) {
    const resolved = normalizeCreateJsonCollectionPositionals(args);
    args = resolved.args;
    effectiveParamMapping = resolved.effectiveParamMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
