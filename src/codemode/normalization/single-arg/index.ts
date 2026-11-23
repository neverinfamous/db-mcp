/**
 * db-mcp - Single-Argument Normalization Entrypoint
 *
 * Extracted from normalizeArgs single-arg branch (L851–1745).
 */

import { ValidationError } from "../../../utils/errors/index.js";
import {
  applyConditionPolymorphism,
  hasDirtyMigrationObjectKeys,
  hasExtraContainerProperties,
  isBinaryOrDateValue,
  isDirtyMigrationMap,
  applyMethodAliasDefaults,
  isZeroArgMethod,
  normalizeZeroArgSingle,
} from "../primitives.js";
import { normalizeArrayParamMapping } from "../array-mapping/index.js";
import { normalizeStringParamMapping } from "../single-param-mapping.js";
import { normalizeTextSentiment } from "../groups/text/sentiment.js";
import { normalizeVacuumDumpObjectArg } from "../groups/admin/csv-attach-helpers.js";
import {
  isAdminAnalyzeMethod,
  isPreserveSnakeConflictMethod,
} from "../groups/admin/backup-analyze-helpers.js";
import {
  isAdminIntegrityCheckMethod,
  isAdminOptimizeMethod,
  normalizeAdminIntegrityCheckOptimizeSingleArg,
} from "../groups/admin/integrity-optimize-helpers.js";
import {
  isAdminRestoreMethod,
  isAdminVerifyBackupMethod,
  normalizeAdminRestoreVerifySingleArg,
} from "../groups/admin/restore-verify-helpers.js";
import {
  isAdminIndexStatsMethod,
  isAdminPragmaDatabaseListMethod,
  normalizeAdminIndexStatsSingleArg,
  normalizeAdminPragmaDatabaseListSingleArg,
} from "../groups/admin/index-stats-helpers.js";
import {
  isAdminPragmaOptimizeMethod,
  normalizeAdminPragmaOptimizeSingleArg,
} from "../groups/admin/pragma-optimize-helpers.js";
import {
  isAdminPragmaSettingsMethod,
  normalizeAdminPragmaSettingsSingleArg,
} from "../groups/admin/pragma-settings-helpers.js";
import { normalizeSingleArgAdminIntrospection } from "./admin-introspection.js";
import { normalizeSingleArgSchemaTextStats } from "./schema-text-stats.js";

const SENTIMENT_METHODS = new Set(["sentiment", "textSentiment", "analyzeSentiment"]);

const isBlankOrQuotedBlankStr = (v: unknown): boolean =>
  typeof v === "string" && v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";

const CSV_ADMIN_METHODS = new Set([
  "analyzeCsvSchema", "analyzeCsv", "csvSchema", "createCsvTable", "createCsv", "csvTable",
  "createRtreeTable", "createRtree", "rtreeTable", "rtree", "createSeriesTable", "createSeries", "seriesTable",
  "listVirtualTables", "virtualTables", "vtables", "virtualTableInfo", "vtableInfo", "dropVirtualTable", "dropVtable",
  "attachDatabase", "attach", "detachDatabase", "detach", "vacuumInto", "compact",
  "dump", "sqlDump", "exportSql", "exportDump", "reindex", "wal", "indexHitRate", "hitRate",
  "detectQueryAnomalies", "anomalies", "detectAnomalies", "queryAnomalies", "statsDetectAnomalies",
  "detectBloatRisk", "bloatRisk", "bloat", "detectBloat", "statsDetectBloat",
  "detectSchemaRisks", "schemaRisks", "risks", "statsDetectSchemaRisks",
  "activeLocks", "locks", "verifyBackup", "verify", "checkBackup", "backup", "restore", "restoreBackup",
  "load", "spatialiteLoad", "spatialiteCreateTable", "createTable",
  "vectorCreateTable", "store", "vectorStore", "batchStore", "vectorBatchStore", "batchInsert", "search", "vectorSearch", "find",
  "get", "vectorGet", "fetch", "delete", "vectorDelete", "remove", "vectorCount", "vectorStats", "vectorDimensions", "dimensions",
  "statsCorrelation", "correlation", "correlate", "corr",
]);
const COLUMNS_ARRAY_METHODS = new Set([
  "statsSummary", "summary", "describe",
  "statsRegression", "regression", "regress", "statsHypothesis", "hypothesis", "concat", "textConcat",
  "detectQueryAnomalies", "anomalies", "detectAnomalies", "queryAnomalies", "statsDetectAnomalies",
]);
const ORDER_BY_SET_METHODS = new Set([
  "windowRowNumber", "rowNumber", "statsWindowRowNumber", "windowRank", "rank", "statsWindowRank",
  "denseRank", "windowDenseRank", "percentRank", "windowPercentRank", "cumeDist", "windowCumeDist",
]);

export function normalizeSingleArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string | string[] | undefined,
  preserveFilter: boolean,
  isListTables: boolean,
  isListViews: boolean,
  isListVirtualTables: boolean,
): unknown {
  if (isZeroArgMethod(methodName, scopedKey, groupName)) {
    if (arg === undefined) return undefined;
    const merged = normalizeZeroArgSingle(arg);
    if (merged !== undefined) {
      return merged;
    }
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }
  if (
    isAdminIntegrityCheckMethod(methodName, scopedKey) ||
    isAdminOptimizeMethod(methodName, scopedKey)
  ) {
    return normalizeAdminIntegrityCheckOptimizeSingleArg(arg, methodName, scopedKey);
  }
  if (
    isAdminRestoreMethod(methodName, scopedKey) ||
    isAdminVerifyBackupMethod(methodName, scopedKey)
  ) {
    return normalizeAdminRestoreVerifySingleArg(arg, methodName, scopedKey);
  }
  if (isAdminPragmaDatabaseListMethod(methodName, scopedKey)) {
    return normalizeAdminPragmaDatabaseListSingleArg(arg, methodName);
  }
  if (isAdminIndexStatsMethod(methodName, scopedKey)) {
    return normalizeAdminIndexStatsSingleArg(arg, methodName, scopedKey);
  }
  if (isAdminPragmaOptimizeMethod(methodName, scopedKey)) {
    return normalizeAdminPragmaOptimizeSingleArg(arg, methodName, scopedKey);
  }
  if (isAdminPragmaSettingsMethod(methodName, scopedKey)) {
    return normalizeAdminPragmaSettingsSingleArg(arg);
  }
  if (
    arg !== null &&
    (arg instanceof Map || Object.prototype.toString.call(arg) === "[object Map]") &&
    paramMapping !== "json" &&
    !["valid", "pretty", "format", "prettyPrint"].includes(methodName) &&
    !["json.valid", "json.pretty", "json.format", "json.prettyPrint"].includes(scopedKey ?? "") &&
    !isDirtyMigrationMap(groupName, arg)
  ) {
    arg = Object.fromEntries(arg as Iterable<[unknown, unknown]>);
  }
  const isNonColumnsTuple = (items: unknown[]): boolean =>
    items.length === 0 ||
    !items.every((item) => typeof item === "string") ||
    (["concat", "textConcat"].includes(methodName) && items.length >= 2 && typeof items[0] === "string" && (!items[0].includes(".") || (items.length >= 3 && items.slice(1).every((it) => typeof it === "string" && !it.includes("."))))) ||
    (["statsRegression", "regression", "regress", "statsHypothesis", "hypothesis"].includes(methodName) && items.length >= 3);
  const isNonOrderByTuple = (items: unknown[]): boolean =>
    items.length >= 2 &&
    (!items.every((item) => typeof item === "string") ||
      (typeof items[0] === "string" && !items[0].includes(".")));
  if (
    typeof arg === "object" &&
    arg !== null &&
    (arg instanceof Set || Object.prototype.toString.call(arg) === "[object Set]") &&
    (groupName === "admin" || groupName === "schema" ||
      (groupName === "migration" && !hasExtraContainerProperties(arg, false)) ||
      (groupName === "transactions" &&
        !["execute", "exec", "transactionExecute"].includes(methodName)) ||
      (groupName === "monitoring" &&
        (methodName !== "pragmaCompileOptions" && methodName !== "compileOptions"
          ? true
          : Array.from(arg as Iterable<unknown>).every(
              (item) => item === null || item === undefined || (typeof item === "object" && !Array.isArray(item)),
            ))) ||
      ((groupName === "json" ||
        (groupName === "text" &&
          (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(Array.from(arg as Iterable<unknown>))))) &&
        (Array.isArray(paramMapping) || SENTIMENT_METHODS.has(methodName))) ||
      (groupName === "stats" &&
        (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(Array.from(arg as Iterable<unknown>))) &&
        (!ORDER_BY_SET_METHODS.has(methodName) || isNonOrderByTuple(Array.from(arg as Iterable<unknown>)))) ||
      (groupName === "geo" &&
        !["distance", "dist", "geoDistance"].includes(methodName) &&
        !hasExtraContainerProperties(arg, false)) ||
      (groupName === "vector" &&
        !["normalize", "vectorNormalize", "distance", "vectorDistance", "similarity"].includes(methodName)) ||
      CSV_ADMIN_METHODS.has(methodName))
  ) {
    const setArr = Array.from(arg as Iterable<unknown>);
    if (setArr.length === 0) {
      arg = {};
    } else if (setArr.length === 1) {
      arg = setArr[0] ?? {};
      if (
        arg !== null &&
        (arg instanceof Map || Object.prototype.toString.call(arg) === "[object Map]") &&
        !isDirtyMigrationMap(groupName, arg)
      ) {
        arg = Object.fromEntries(arg as Iterable<[unknown, unknown]>);
      }
    } else {
      arg = setArr;
    }
  }
  if (arg === null || isBinaryOrDateValue(arg)) {
    if (arg !== null && (arg instanceof Set || Object.prototype.toString.call(arg) === "[object Set]")) {
      if (
        ["indexAudit", "audit", "queryPlan", "plan", "explain"].includes(methodName) ||
        [
          "introspection.indexAudit", "introspection.audit", "introspection.indexes",
          "introspection.queryPlan", "introspection.plan", "introspection.explain",
        ].includes(scopedKey ?? "")
      ) {
        return normalizeSingleArg(
          Array.from(arg as Iterable<unknown>), methodName, scopedKey, groupName,
          paramMapping, preserveFilter, isListTables, isListViews, isListVirtualTables,
        );
      }
      if (
        methodName === "constraintAnalysis" ||
        (methodName === "constraints" && groupName !== "schema" && groupName !== "core") ||
        scopedKey === "introspection.constraintAnalysis" ||
        scopedKey === "introspection.constraints"
      ) {
        return { checks: arg };
      }
      if (COLUMNS_ARRAY_METHODS.has(methodName)) {
        const singleRes: Record<string, unknown> = { columns: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }
      if (ORDER_BY_SET_METHODS.has(methodName)) {
        const singleRes: Record<string, unknown> = { orderBy: arg };
        applyMethodAliasDefaults(methodName, singleRes);
        return singleRes;
      }
      if (groupName === "geo" && ["distance", "dist", "geoDistance"].includes(methodName)) {
        return { points: arg };
      }
    }
    if (
      arg !== null &&
      groupName === "geo" &&
      ["distance", "dist", "geoDistance"].includes(methodName) &&
      ArrayBuffer.isView(arg) &&
      !(arg instanceof DataView) &&
      !(arg instanceof Uint8Array) &&
      !(typeof Buffer !== "undefined" && Buffer.isBuffer(arg))
    ) {
      return { points: arg };
    }
    if (typeof paramMapping === "string") {
      const singleRes: Record<string, unknown> = { [paramMapping]: arg };
      applyMethodAliasDefaults(methodName, singleRes);
      return singleRes;
    }
    if (Array.isArray(paramMapping) && paramMapping[0] !== undefined) {
      const singleRes: Record<string, unknown> = { [paramMapping[0]]: arg };
      applyMethodAliasDefaults(methodName, singleRes);
      return singleRes;
    }
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }

  // Object arg — pass through and normalize keys
  if (typeof arg === "object" && arg !== null && !Array.isArray(arg)) {
    if (hasDirtyMigrationObjectKeys(groupName, arg)) {
      return arg;
    }
    const normalized: Record<string, unknown> = isPreserveSnakeConflictMethod(
      methodName,
      scopedKey,
      groupName,
    )
      ? normalizeVacuumDumpObjectArg(arg as Record<string, unknown>)
      : {};
    if (!isPreserveSnakeConflictMethod(methodName, scopedKey, groupName)) {
      for (const [key, value] of Object.entries(arg)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        const existing = normalized[camelKey];
        const existingIsBlank = isBlankOrQuotedBlankStr(existing);
        const valueIsBlank = isBlankOrQuotedBlankStr(value);
        if (
          existing === undefined ||
          ((existing === null || existingIsBlank) &&
            value !== null &&
            value !== undefined &&
            !valueIsBlank) ||
          (key === camelKey &&
            value !== null &&
            value !== undefined &&
            (!valueIsBlank || existing === null || existingIsBlank))
        ) {
          Object.defineProperty(normalized, camelKey, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          });
        }
      }
    }
    if (
      methodName === "valid" ||
      scopedKey === "json.valid" ||
      methodName === "pretty" ||
      scopedKey === "json.pretty" ||
      methodName === "format" ||
      scopedKey === "json.format" ||
      methodName === "prettyPrint" ||
      scopedKey === "json.prettyPrint"
    ) {
      if (Object.prototype.toString.call(arg) !== "[object Object]") {
        return { json: arg };
      }
      if (Object.keys(normalized).length > 0) {
        const jsonOptionKeys = new Set([
          "json",
          "data",
          "value",
          "text",
          "str",
          "input",
          "doc",
          "document",
        ]);
        if (Object.keys(normalized).some((k) => !jsonOptionKeys.has(k))) {
          return { json: arg };
        }
      }
    }
    if (!preserveFilter) {
      applyConditionPolymorphism(normalized);
    }
    applyMethodAliasDefaults(methodName, normalized);
    return normalized;
  }

  // Primitive or array arg — use positional mapping
  if (
    typeof arg === "string" ||
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean" ||
    Array.isArray(arg)
  ) {
    if (
      Array.isArray(arg) &&
      groupName === "geo" &&
      (methodName === "distance" ||
        methodName === "dist" ||
        methodName === "geoDistance")
    ) {
      return { points: arg };
    }
    if (
      Array.isArray(arg) &&
      arg.length > 0 &&
      arg.every((item) => typeof item === "string") &&
      (methodName === "detectQueryAnomalies" ||
        methodName === "anomalies" ||
        methodName === "detectAnomalies" ||
        methodName === "queryAnomalies" ||
        methodName === "statsDetectAnomalies")
    ) {
      return { columns: arg };
    }
    if (typeof paramMapping === "string") {
      if (Array.isArray(arg) && SENTIMENT_METHODS.has(methodName)) {
        if (arg.length === 0) return {};
        if (arg.length === 1) {
          return normalizeSingleArg(
            arg[0], methodName, scopedKey, groupName, paramMapping,
            preserveFilter, isListTables, isListViews, isListVirtualTables,
          );
        }
        const sentRes = normalizeTextSentiment(arg, methodName, scopedKey, preserveFilter);
        if (sentRes !== undefined) return sentRes;
      }
      if (
        Array.isArray(arg) &&
        (methodName === "detachDatabase" ||
          methodName === "detach" ||
          scopedKey === "admin.detachDatabase" ||
          scopedKey === "admin.detach")
      ) {
        if (arg.length === 0) return {};
        const filtered = arg.some((a) => a !== null && a !== undefined)
          ? arg.filter((a) => a !== null && a !== undefined)
          : arg;
        if (filtered.length === 1) {
          return normalizeSingleArg(filtered[0], methodName, scopedKey, groupName, paramMapping, preserveFilter, isListTables, isListViews, isListVirtualTables);
        }
        if (
          filtered.length >= 2 &&
          typeof filtered[0] === "string" &&
          typeof filtered[1] === "string"
        ) {
          const clean0 = filtered[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          const clean1 = filtered[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim();
          return {
            [paramMapping]:
              !/^[a-zA-Z_]\w*$/.test(clean0) && /^[a-zA-Z_]\w*$/.test(clean1)
                ? filtered[1]
                : filtered[0],
          };
        }
      }
      if (
        Array.isArray(arg) &&
        (methodName === "spatialiteLoad" ||
          methodName === "load" ||
          scopedKey === "geo.spatialiteLoad" ||
          scopedKey === "geo.load" ||
          groupName === "transactions" ||
          (groupName === "monitoring" &&
            (methodName !== "pragmaCompileOptions" &&
            methodName !== "compileOptions"
              ? true
              : arg.every(
                  (item) =>
                    item === null ||
                    item === undefined ||
                    (typeof item === "object" && !Array.isArray(item)),
                ))))
      ) {
        if (arg.length === 0) return {};
        const filtered = arg.some((a) => a !== null && a !== undefined)
          ? arg.filter((a) => a !== null && a !== undefined)
          : arg;
        if (
          filtered.length >= 2 &&
          (groupName === "monitoring" || groupName === "transactions")
        ) {
          return normalizeStringParamMapping(paramMapping, filtered, methodName, scopedKey);
        }
        if (filtered.length >= 1) {
          return normalizeSingleArg(filtered[0], methodName, scopedKey, groupName, paramMapping, preserveFilter, isListTables, isListViews, isListVirtualTables);
        }
      }
      const singleRes: Record<string, unknown> = { [paramMapping]: arg };
      applyMethodAliasDefaults(methodName, singleRes);
      return singleRes;
    }
    if (Array.isArray(paramMapping) && paramMapping[0] !== undefined) {
      if (
        Array.isArray(arg) &&
        (CSV_ADMIN_METHODS.has(methodName) ||
          isAdminAnalyzeMethod(methodName, scopedKey, groupName) ||
          groupName === "schema" ||
          groupName === "geo" ||
          groupName === "json" ||
          (groupName === "vector" &&
            !["normalize", "vectorNormalize", "distance", "vectorDistance", "similarity"].includes(methodName)) ||
          (groupName === "text" &&
            (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(arg))) ||
          (groupName === "stats" &&
            (!COLUMNS_ARRAY_METHODS.has(methodName) ||
              isNonColumnsTuple(arg)) &&
            (!ORDER_BY_SET_METHODS.has(methodName) ||
              isNonOrderByTuple(arg))))
      ) {
        if (arg.length === 0) return {};
        if (arg.length === 1) {
          return normalizeSingleArg(arg[0], methodName, scopedKey, groupName, paramMapping, preserveFilter, isListTables, isListViews, isListVirtualTables);
        }
        return normalizeArrayParamMapping(methodName, arg, groupName, scopedKey, paramMapping, isListTables, false, isListViews, isListVirtualTables, preserveFilter);
      }
      const adminRes = normalizeSingleArgAdminIntrospection(arg, methodName, scopedKey, groupName);
      if (adminRes !== undefined) {
        applyMethodAliasDefaults(methodName, adminRes);
        return adminRes;
      }
      const schemaTextStatsRes = normalizeSingleArgSchemaTextStats(arg, methodName, scopedKey, groupName, isListTables, isListViews, isListVirtualTables);
      if (schemaTextStatsRes !== undefined) {
        applyMethodAliasDefaults(methodName, schemaTextStatsRes);
        return schemaTextStatsRes;
      }
      const singleRes: Record<string, unknown> = { [paramMapping[0]]: arg };
      applyMethodAliasDefaults(methodName, singleRes);
      return singleRes;
    }

    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }

  return arg;
}
