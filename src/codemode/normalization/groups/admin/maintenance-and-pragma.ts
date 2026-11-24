import type { PositionalNormalizationState } from "../../types.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isAdminAnalyzeMethod,
  normalizeAdminAnalyzeArgs,
} from "./backup-analyze-helpers.js";
import {
  isAdminIndexStatsMethod,
  normalizeAdminIndexStatsArgs,
} from "./index-stats-helpers.js";
import {
  isAdminPragmaOptimizeMethod,
  normalizeAdminPragmaOptimizeArgs,
} from "./pragma-optimize-helpers.js";
import {
  isAdminPragmaSettingsMethod,
  normalizeAdminPragmaSettingsArgs,
} from "./pragma-settings-helpers.js";
import {
  isAdminPragmaTableInfoMethod,
  normalizeAdminPragmaTableInfoArgs,
} from "./pragma-table-info-helpers.js";
import {
  isAdminDbstatMethod,
  normalizeAdminDbstatArgs,
} from "./dbstat-helpers.js";
import { normalizeAdminReindexArgs } from "./reindex-wal-helpers.js";
import { isAdminReindexMethod } from "./reindex-wal-single-helpers.js";

function normalizeIndexHitRatePositionals(
  state: PositionalNormalizationState,
): void {
  let { args, effectiveParamMapping } = state;
  if (args.length >= 2 && isRecord(args[0]) && !isRecord(args[args.length - 1])) {
    args = [...args.slice(1), args[0]];
  }
  const stripQuotes = (s: string): string =>
    s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
  const isBoolLike = (val: unknown): boolean =>
    typeof val === "boolean" ||
    val === 1 ||
    val === 0 ||
    val === 1n ||
    val === 0n ||
    (typeof val === "string" &&
      ["true", "false", "1", "0"].includes(
        val.trim().replace(/^["'`]|["'`]$/g, "").trim().toLowerCase(),
      ));
  const stringArgs = args.filter(
    (a): a is string => typeof a === "string" && !isBoolLike(a),
  );
  const cleanStr0 = stringArgs[0] !== undefined ? stripQuotes(stringArgs[0]) : "";
  const cleanStr1 = stringArgs[1] !== undefined ? stripQuotes(stringArgs[1]) : "";
  const str0IsSchema = ["main", "temp"].includes(cleanStr0.toLowerCase());
  const str1IsSchema = ["main", "temp"].includes(cleanStr1.toLowerCase());
  const objArg = args.find((a) => isRecord(a));
  const objHasSchema =
    isRecord(objArg) &&
    ["schema", "database", "db", "alias"].some((k) => k in objArg);
  const objHasTable =
    isRecord(objArg) &&
    ["table", "tableName", "table_name", "target", "name", "tbl"].some(
      (k) => k in objArg,
    );
  const singleStrIsSchema =
    stringArgs.length === 1 &&
    cleanStr0 !== "" &&
    ((str0IsSchema && !(objHasSchema && !objHasTable)) ||
      (objHasTable && !objHasSchema));
  const firstStrIsSchema =
    stringArgs.length >= 2 &&
    cleanStr0 !== "" &&
    ((str0IsSchema && !str1IsSchema) ||
      (!str1IsSchema && !cleanStr0.includes(".") && cleanStr1.includes(".")));

  const dynamicMapping: string[] = [];
  const defaultRest = ["table", "excludeSystemIndexes", "schema"];
  for (const arg of args) {
    if (arg === undefined || arg === null) {
      const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    } else if (isBoolLike(arg) && !dynamicMapping.includes("excludeSystemIndexes")) {
      dynamicMapping.push("excludeSystemIndexes");
    } else if (typeof arg === "string") {
      if (singleStrIsSchema && !dynamicMapping.includes("schema")) {
        dynamicMapping.push("schema");
      } else if (firstStrIsSchema) {
        dynamicMapping.push(!dynamicMapping.includes("schema") ? "schema" : "table");
      } else {
        dynamicMapping.push(!dynamicMapping.includes("table") ? "table" : "schema");
      }
    } else {
      const fallback = defaultRest.find((k) => !dynamicMapping.includes(k));
      if (fallback !== undefined) dynamicMapping.push(fallback);
    }
  }
  if (dynamicMapping.length > 0) effectiveParamMapping = dynamicMapping;
  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
}

export function normalizeAdminIndexStats(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (isAdminIndexStatsMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminIndexStatsArgs(state.args);
  }
  if (
    methodName === "indexHitRate" ||
    methodName === "hitRate" ||
    scopedKey === "performance.indexHitRate" ||
    scopedKey === "performance.hitRate"
  ) {
    normalizeIndexHitRatePositionals(state);
  }
  return undefined;
}

export function normalizeAdminDbstatAndReindex(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  if (isAdminDbstatMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminDbstatArgs(state.args);
  }
  if (isAdminReindexMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminReindexArgs(state.args);
  }
  return undefined;
}

export function normalizeAdminAnalyzeAndPragma(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  if (isAdminAnalyzeMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminAnalyzeArgs(args);
  }
  if (isAdminPragmaTableInfoMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminPragmaTableInfoArgs(args);
  }
  if (isAdminPragmaOptimizeMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminPragmaOptimizeArgs(args);
  }
  if (isAdminPragmaSettingsMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminPragmaSettingsArgs(args);
  }
  return undefined;
}
