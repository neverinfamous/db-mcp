/**
 * db-mcp - Single-Argument Object and Positional Array Helpers
 */

import { ValidationError } from "../../../utils/errors/index.js";
import {
  applyConditionPolymorphism,
  applyMethodAliasDefaults,
  hasAnyDirtyContainerInValue,
  isUnknownArray,
} from "../primitives.js";
import {
  hasForbiddenKeyFast,
  isTrustedRpcInvocation,
} from "../../api-binding-helpers.js";
import { normalizeArrayParamMapping } from "../array-mapping/index.js";
import { normalizeStringParamMapping } from "../single-param-mapping.js";
import { normalizeTextSentiment } from "../groups/text/sentiment.js";
import { normalizeVacuumDumpObjectArg } from "../groups/admin/csv-attach-helpers.js";
import {
  isAdminAnalyzeMethod,
  isPreserveSnakeConflictMethod,
} from "../groups/admin/backup-analyze-helpers.js";
import { normalizeSingleArgAdminIntrospection } from "./admin-introspection.js";
import { normalizeSingleArgSchemaTextStats } from "./schema-text-stats.js";

export const SENTIMENT_METHODS = new Set([
  "sentiment",
  "textSentiment",
  "analyzeSentiment",
]);

export const CSV_ADMIN_METHODS = new Set([
  "indexHitRate", "hitRate",
  "detectQueryAnomalies", "anomalies", "detectAnomalies", "queryAnomalies",
  "detectBloatRisk", "bloatRisk", "bloat", "detectBloat",
  "detectSchemaRisks", "schemaRisks", "risks",
  "activeLocks", "locks", "verifyBackup", "verify", "checkBackup", "backup", "restore", "restoreBackup",
  "load", "spatialiteLoad", "spatialiteCreateTable", "createTable",
  "vectorCreateTable", "store", "vectorStore", "batchStore", "vectorBatchStore", "batchInsert", "search", "vectorSearch", "find",
  "get", "vectorGet", "fetch", "delete", "vectorDelete", "remove", "vectorCount", "vectorStats", "vectorDimensions", "dimensions",
  "statsCorrelation", "correlation", "correlate", "corr",
]);

export const COLUMNS_ARRAY_METHODS = new Set([
  "statsSummary", "summary", "describe",
  "statsRegression", "regression", "regress", "statsHypothesis", "hypothesis", "concat", "textConcat",
  "detectQueryAnomalies", "anomalies", "detectAnomalies", "queryAnomalies",
]);

export const ORDER_BY_SET_METHODS = new Set([
  "windowRowNumber", "rowNumber", "statsWindowRowNumber", "windowRank", "rank", "statsWindowRank",
  "denseRank", "windowDenseRank", "percentRank", "windowPercentRank", "cumeDist", "windowCumeDist",
]);

const JSON_OPTION_KEYS = new Set([
  "json", "data", "value", "text", "str", "input", "doc", "document",
]);

const isBlankOrQuotedBlankStr = (v: unknown): boolean =>
  typeof v === "string" && v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";

export function isNonArrayObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

export function isNonColumnsTuple(methodName: string, items: unknown[]): boolean {
  if (items.length === 0 || !items.every((item) => typeof item === "string")) return true;
  if (
    (methodName === "concat" || methodName === "textConcat") &&
    items.length >= 2 &&
    typeof items[0] === "string" &&
    (!items[0].includes(".") ||
      (items.length >= 3 &&
        items.slice(1).every((it) => typeof it === "string" && !it.includes("."))))
  ) {
    return true;
  }
  return (
    ["statsRegression", "regression", "regress", "statsHypothesis", "hypothesis"].includes(
      methodName,
    ) && items.length >= 3
  );
}

export function isNonOrderByTuple(items: unknown[]): boolean {
  return (
    items.length >= 2 &&
    (!items.every((item) => typeof item === "string") ||
      (typeof items[0] === "string" && !items[0].includes(".")))
  );
}

const FORBIDDEN_PROTOTYPE_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

export const verifiedCleanTrustedRpcArgs = new WeakSet();

export function handleObjectSingleArg(
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  preserveFilter: boolean,
): unknown {
  const trusted = isTrustedRpcInvocation();
  if (
    trusted
      ? hasForbiddenKeyFast(arg)
      : hasAnyDirtyContainerInValue(arg)
  ) {
    return arg;
  }
  const preserveSnake = isPreserveSnakeConflictMethod(methodName, scopedKey, groupName);
  const normalized: Record<string, unknown> = preserveSnake
    ? normalizeVacuumDumpObjectArg(arg)
    : {};
  if (!preserveSnake) {
    for (const key in arg) {
      if (!Object.hasOwn(arg, key)) continue;
      const value = arg[key];
      const camelKey = key.includes("_")
        ? key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())
        : key;
      if (
        FORBIDDEN_PROTOTYPE_KEYS.has(key) ||
        FORBIDDEN_PROTOTYPE_KEYS.has(camelKey)
      ) {
        continue;
      }
      const existing = Object.hasOwn(normalized, camelKey)
        ? normalized[camelKey]
        : undefined;
      const existingIsBlank = isBlankOrQuotedBlankStr(existing);
      const valueIsBlank = isBlankOrQuotedBlankStr(value);
      if (
        existing === undefined ||
        ((existing === null || existingIsBlank) && value !== null && value !== undefined && !valueIsBlank) ||
        (key === camelKey && value !== null && value !== undefined && (!valueIsBlank || existing === null || existingIsBlank))
      ) {
        normalized[camelKey] = value;
      }
    }
  }
  if (
    methodName === "valid" || scopedKey === "json.valid" ||
    methodName === "pretty" || scopedKey === "json.pretty" ||
    methodName === "format" || scopedKey === "json.format" ||
    methodName === "prettyPrint" || scopedKey === "json.prettyPrint"
  ) {
    if (Object.prototype.toString.call(arg) !== "[object Object]") return { json: arg };
    if (Object.keys(normalized).length > 0 && Object.keys(normalized).some((k) => !JSON_OPTION_KEYS.has(k))) {
      return { json: arg };
    }
  }
  if (!preserveFilter) applyConditionPolymorphism(normalized);
  applyMethodAliasDefaults(methodName, normalized);
  if (trusted) {
    verifiedCleanTrustedRpcArgs.add(normalized);
  }
  return normalized;
}

function shouldUnwrapArrayForStringMapping(
  arg: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  if (
    methodName === "spatialiteLoad" || methodName === "load" ||
    scopedKey === "geo.spatialiteLoad" || scopedKey === "geo.load" ||
    groupName === "transactions"
  ) {
    return true;
  }
  if (groupName !== "monitoring") return false;
  if (methodName !== "pragmaCompileOptions" && methodName !== "compileOptions") return true;
  return arg.every(
    (item) => item === null || item === undefined || (typeof item === "object" && !Array.isArray(item)),
  );
}

function shouldDispatchArrayToMultiArg(
  arg: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
): boolean {
  if (
    CSV_ADMIN_METHODS.has(methodName) ||
    isAdminAnalyzeMethod(methodName, scopedKey, groupName) ||
    groupName === "schema" || groupName === "geo" || groupName === "json"
  ) {
    return true;
  }
  if (groupName === "vector") {
    return !["normalize", "vectorNormalize", "distance", "vectorDistance", "similarity"].includes(methodName);
  }
  if (groupName === "text") {
    return !COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(methodName, arg);
  }
  return (
    groupName === "stats" &&
    (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(methodName, arg)) &&
    (!ORDER_BY_SET_METHODS.has(methodName) || isNonOrderByTuple(arg))
  );
}

function handleSingleStringMappingArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string,
  preserveFilter: boolean,
  recurseSingleArg: (nextArg: unknown) => unknown,
): unknown {
  if (isUnknownArray(arg) && SENTIMENT_METHODS.has(methodName)) {
    if (arg.length === 0) return {};
    if (arg.length === 1) return recurseSingleArg(arg[0]);
    const sentRes = normalizeTextSentiment(arg, methodName, scopedKey, preserveFilter);
    if (sentRes !== undefined) return sentRes;
  }
  if (isUnknownArray(arg) && shouldUnwrapArrayForStringMapping(arg, methodName, scopedKey, groupName)) {
    if (arg.length === 0) return {};
    const filtered = arg.some((a) => a !== null && a !== undefined)
      ? arg.filter((a) => a !== null && a !== undefined)
      : arg;
    if (filtered.length >= 2 && (groupName === "monitoring" || groupName === "transactions")) {
      return normalizeStringParamMapping(paramMapping, filtered, methodName, scopedKey);
    }
    if (filtered.length >= 1) return recurseSingleArg(filtered[0]);
  }
  const singleRes: Record<string, unknown> = { [paramMapping]: arg };
  applyMethodAliasDefaults(methodName, singleRes);
  return singleRes;
}

function handleSingleArrayMappingArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string[],
  preserveFilter: boolean,
  isListTables: boolean,
  isCreateIndex: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
  recurseSingleArg: (nextArg: unknown) => unknown,
): unknown {
  if (isUnknownArray(arg) && shouldDispatchArrayToMultiArg(arg, methodName, scopedKey, groupName)) {
    if (arg.length === 0) return {};
    if (arg.length === 1) return recurseSingleArg(arg[0]);
    return normalizeArrayParamMapping(
      methodName, arg, groupName, scopedKey, paramMapping,
      isListTables, isCreateIndex, isListViews, isListVirtualTables, preserveFilter,
    );
  }
  const adminRes = normalizeSingleArgAdminIntrospection(arg, methodName, scopedKey, groupName);
  if (adminRes !== undefined) {
    applyMethodAliasDefaults(methodName, adminRes);
    return adminRes;
  }
  const schemaTextStatsRes = normalizeSingleArgSchemaTextStats(
    arg, methodName, scopedKey, groupName, isListTables, isListViews, isListVirtualTables,
  );
  if (schemaTextStatsRes !== undefined) {
    applyMethodAliasDefaults(methodName, schemaTextStatsRes);
    return schemaTextStatsRes;
  }
  const firstKey = paramMapping[0];
  const singleRes: Record<string, unknown> = firstKey !== undefined ? { [firstKey]: arg } : {};
  applyMethodAliasDefaults(methodName, singleRes);
  return singleRes;
}

export function handlePrimitiveOrArraySingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string | string[] | undefined,
  preserveFilter: boolean,
  isListTables: boolean,
  isCreateIndex: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
  recurseSingleArg: (nextArg: unknown) => unknown,
): unknown {
  if (
    typeof arg !== "string" && typeof arg !== "number" &&
    typeof arg !== "bigint" && typeof arg !== "boolean" && !isUnknownArray(arg)
  ) {
    return arg;
  }
  if (
    isUnknownArray(arg) &&
    groupName === "geo" &&
    (methodName === "distance" || methodName === "dist" || methodName === "geoDistance")
  ) {
    return { points: arg };
  }
  if (
    isUnknownArray(arg) &&
    arg.length > 0 &&
    arg.every((item) => typeof item === "string") &&
    (methodName === "detectQueryAnomalies" || methodName === "anomalies" ||
      methodName === "detectAnomalies" || methodName === "queryAnomalies")
  ) {
    return { columns: arg };
  }
  if (typeof paramMapping === "string") {
    return handleSingleStringMappingArg(
      arg, methodName, scopedKey, groupName, paramMapping, preserveFilter, recurseSingleArg,
    );
  }
  if (Array.isArray(paramMapping) && paramMapping[0] !== undefined) {
    return handleSingleArrayMappingArg(
      arg, methodName, scopedKey, groupName, paramMapping,
      preserveFilter, isListTables, isCreateIndex, isListViews, isListVirtualTables, recurseSingleArg,
    );
  }
  throw new ValidationError(
    `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
  );
}
