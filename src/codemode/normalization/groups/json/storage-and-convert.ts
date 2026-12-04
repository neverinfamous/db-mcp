/**
 * db-mcp - JSON StorageInfo, SecurityScan, and JsonbConvert Positional Normalizers
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  canonicalizeJsonColOpSchemaTable,
  isJsonColOpArg1NonColumn,
  isTwoArgJsonColOpSchemaTableOpts,
} from "./json-column-op-helpers.js";
import {
  isJsonSqlConditionStr,
  pushJsonFallbackKey,
  splitArg0UnquotedDots,
  stripJsonOuterQuotes,
} from "./json-shared-helpers.js";

const buildStorageOrSecurityMapping = (args: readonly unknown[]): string[] => {
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const hasDottedArg0 =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const isArg1NonColumn = isJsonColOpArg1NonColumn(args, hasDottedArg0, false);
  const dynamicMapping: string[] = isArg1NonColumn
    ? ["table"]
    : ["table", "column"];
  const restKeys = ["sampleSize", "conditions"];
  for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
    const arg = args[i];
    const unquotedArgNum =
      typeof arg === "string" ? stripJsonOuterQuotes(arg) : "";
    if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          arg.trim() !== "" &&
          ((unquotedArgNum !== "" && !isNaN(Number(unquotedArgNum))) ||
            !isJsonSqlConditionStr(arg)))) &&
      !dynamicMapping.includes("sampleSize")
    ) {
      dynamicMapping.push("sampleSize");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, restKeys);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonStorageAndSecurity(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "storageInfo" ||
    scopedKey === "json.storageInfo" ||
    (groupName === "json" && methodName === "storage") ||
    scopedKey === "json.storage" ||
    methodName === "securityScan" ||
    scopedKey === "json.securityScan" ||
    (groupName === "json" && methodName === "scan") ||
    scopedKey === "json.scan"
  ) {
    if (isTwoArgJsonColOpSchemaTableOpts(args)) {
      effectiveParamMapping = ["schema"];
    } else {
      args = canonicalizeJsonColOpSchemaTable(args, false);
      effectiveParamMapping = buildStorageOrSecurityMapping(args);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

const buildJsonbConvertMapping = (args: readonly unknown[]): string[] => {
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const hasDottedArg0 =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const isArg1NonColumn = isJsonColOpArg1NonColumn(args, hasDottedArg0, false);
  const dynamicMapping: string[] = isArg1NonColumn
    ? ["table"]
    : ["table", "column"];
  const restKeys = ["conditions", "expectedVersion"];
  for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
    const arg = args[i];
    const unquotedArgNum =
      typeof arg === "string" ? stripJsonOuterQuotes(arg) : "";
    if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          unquotedArgNum !== "" &&
          !isNaN(Number(unquotedArgNum)))) &&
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

export function normalizeJsonbConvert(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "jsonbConvert" ||
    scopedKey === "json.jsonbConvert" ||
    methodName === "convert" ||
    scopedKey === "json.convert" ||
    methodName === "toJsonb" ||
    scopedKey === "json.toJsonb"
  ) {
    if (isTwoArgJsonColOpSchemaTableOpts(args)) {
      effectiveParamMapping = ["schema"];
    } else {
      args = canonicalizeJsonColOpSchemaTable(args, false);
      effectiveParamMapping = buildJsonbConvertMapping(args);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
