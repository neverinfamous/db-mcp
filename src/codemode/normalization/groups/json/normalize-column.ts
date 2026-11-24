/**
 * db-mcp - JSON normalizeColumn Positional Normalizer
 */

import type { PositionalNormalizationState } from "../../types.js";
import {
  canonicalizeJsonColOpSchemaTable,
  isJsonColOpArg1NonColumn,
  isJsonOutputFormatStr,
  isTwoArgJsonColOpSchemaTableOpts,
} from "./json-column-op-helpers.js";
import {
  isJsonSqlConditionStr,
  isWhereConditionObject,
  pushJsonFallbackKey,
  splitArg0UnquotedDots,
  stripJsonOuterQuotes,
} from "./json-shared-helpers.js";

export { isWhereConditionObject, splitArg0UnquotedDots };

const NORMALIZE_COLUMN_REST_KEYS = [
  "outputFormat",
  "conditions",
  "expectedVersion",
] as const;

const buildNormalizeColumnMapping = (args: readonly unknown[]): string[] => {
  const arg0UnquotedDots = splitArg0UnquotedDots(args[0]);
  const hasDottedArg0 =
    arg0UnquotedDots.length >= 3 ||
    (arg0UnquotedDots.length === 2 &&
      !["main", "temp"].includes((arg0UnquotedDots[0] ?? "").toLowerCase()));
  const isArg1NonColumn = isJsonColOpArg1NonColumn(args, hasDottedArg0, true);
  const dynamicMapping: string[] = isArg1NonColumn
    ? ["table"]
    : ["table", "column"];
  for (let i = isArg1NonColumn ? 1 : 2; i < args.length; i++) {
    const arg = args[i];
    const unquotedArgNum =
      typeof arg === "string" ? stripJsonOuterQuotes(arg) : "";
    if (
      typeof arg === "string" &&
      isJsonOutputFormatStr(arg) &&
      !dynamicMapping.includes("outputFormat")
    ) {
      dynamicMapping.push("outputFormat");
    } else if (
      (typeof arg === "number" ||
        typeof arg === "bigint" ||
        (typeof arg === "string" &&
          unquotedArgNum !== "" &&
          !isNaN(Number(unquotedArgNum)))) &&
      !dynamicMapping.includes("expectedVersion")
    ) {
      dynamicMapping.push("expectedVersion");
    } else if (
      typeof arg === "string" &&
      !isJsonSqlConditionStr(arg) &&
      !dynamicMapping.includes("outputFormat")
    ) {
      dynamicMapping.push("outputFormat");
    } else if (!dynamicMapping.includes("conditions")) {
      dynamicMapping.push("conditions");
    } else {
      pushJsonFallbackKey(dynamicMapping, NORMALIZE_COLUMN_REST_KEYS);
    }
  }
  return dynamicMapping;
};

export function normalizeJsonNormalizeColumn(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "normalizeColumn" ||
    scopedKey === "json.normalizeColumn" ||
    (groupName === "json" && methodName === "normalize") ||
    scopedKey === "json.normalize"
  ) {
    if (isTwoArgJsonColOpSchemaTableOpts(args)) {
      effectiveParamMapping = ["schema"];
    } else {
      args = canonicalizeJsonColOpSchemaTable(args, true);
      effectiveParamMapping = buildNormalizeColumnMapping(args);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
