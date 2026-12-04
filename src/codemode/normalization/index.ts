/**
 * db-mcp - Code Mode Parameter Normalization Entry Point
 *
 * Normalizes single and multiple positional arguments into named tool parameters.
 */

import { POSITIONAL_PARAM_MAP } from "../api-constants.js";
import { ValidationError } from "../../utils/errors/index.js";
import { isZeroArgMethod, mergeZeroArgOptions } from "./primitives.js";
import { normalizeSingleArg } from "./single-arg/index.js";
import { normalizeStringParamMapping } from "./single-param-mapping.js";
import { normalizeTextSentiment } from "./groups/text/sentiment.js";
import {
  isTransactionExecuteMethod,
  normalizeSingleArgTransactionExecute,
  normalizeTransactionExecuteArgs,
} from "./groups/transactions.js";
import { normalizeArrayParamMapping } from "./array-mapping/index.js";

interface NormalizationScope {
  isCreateIndex: boolean;
  isListTables: boolean;
  isListViews: boolean;
  isListVirtualTables: boolean;
  preserveFilter: boolean;
}

function resolveNormalizationScope(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string | string[] | undefined,
): NormalizationScope {
  const isCreateIndex =
    methodName === "createIndex" || scopedKey === "schema.createIndex";
  const isListTables =
    methodName === "listTables" ||
    (methodName === "tables" && groupName !== "admin") ||
    scopedKey === "schema.listTables" ||
    scopedKey === "schema.tables" ||
    scopedKey === "core.listTables" ||
    scopedKey === "core.tables";
  const isListViews =
    methodName === "listViews" ||
    methodName === "views" ||
    scopedKey === "schema.listViews" ||
    scopedKey === "schema.views";
  const isAdminScope =
    (groupName === undefined || groupName === "admin") &&
    (scopedKey === undefined || scopedKey.startsWith("admin."));
  const isListVirtualTables =
    isAdminScope &&
    (methodName === "listVirtualTables" ||
      methodName === "virtualTables" ||
      methodName === "vtables" ||
      methodName === "listVtables" ||
      scopedKey === "admin.listVirtualTables" ||
      scopedKey === "admin.tables" ||
      scopedKey === "admin.virtualTables" ||
      scopedKey === "admin.vtables" ||
      scopedKey === "admin.listVtables");
  const preserveFilter =
    isCreateIndex ||
    isListTables ||
    isListViews ||
    isListVirtualTables ||
    paramMapping === "filter" ||
    (Array.isArray(paramMapping) && paramMapping.includes("filter"));
  return {
    isCreateIndex,
    isListTables,
    isListViews,
    isListVirtualTables,
    preserveFilter,
  };
}

function normalizeMultiArgParams(
  methodName: string,
  args: unknown[],
  groupName: string | undefined,
  scopedKey: string | undefined,
  paramMapping: string | string[] | undefined,
  scope: NormalizationScope,
): unknown {
  if (paramMapping === undefined) {
    if (isZeroArgMethod(methodName, scopedKey, groupName)) {
      const merged = mergeZeroArgOptions(args);
      if (merged !== undefined) {
        return merged;
      }
    }
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }

  // Dynamic handling for sentiment
  const sentimentResult = normalizeTextSentiment(
    args,
    methodName,
    scopedKey,
    scope.preserveFilter,
  );
  if (sentimentResult !== undefined) {
    return sentimentResult;
  }

  if (typeof paramMapping === "string") {
    return normalizeStringParamMapping(
      paramMapping,
      args,
      methodName,
      scopedKey,
      groupName,
    );
  }

  if (
    isTransactionExecuteMethod(methodName, scopedKey, groupName) &&
    args.length >= 2
  ) {
    return normalizeTransactionExecuteArgs(args);
  }

  return normalizeArrayParamMapping(
    methodName,
    args,
    groupName,
    scopedKey,
    paramMapping,
    scope.isListTables,
    scope.isCreateIndex,
    scope.isListViews,
    scope.isListVirtualTables,
    scope.preserveFilter,
  );
}

/**
 * Handles both single positional args and multiple positional args.
 */
export function normalizeParams(
  methodName: string,
  args: unknown[],
  groupName?: string,
): unknown {
  if (args.length === 0) return undefined;

  const scopedKey =
    groupName !== undefined && groupName !== ""
      ? `${groupName}.${methodName}`
      : undefined;
  const paramMapping =
    (scopedKey !== undefined ? POSITIONAL_PARAM_MAP[scopedKey] : undefined) ??
    POSITIONAL_PARAM_MAP[methodName];

  const scope = resolveNormalizationScope(
    methodName,
    scopedKey,
    groupName,
    paramMapping,
  );

  if (args.length === 1) {
    if (isTransactionExecuteMethod(methodName, scopedKey, groupName)) {
      const txExecRes = normalizeSingleArgTransactionExecute(args[0]);
      if (txExecRes !== undefined) {
        return txExecRes;
      }
    }
    return normalizeSingleArg(
      args[0],
      methodName,
      scopedKey,
      groupName,
      paramMapping,
      scope.preserveFilter,
      scope.isListTables,
      scope.isCreateIndex,
      scope.isListViews,
      scope.isListVirtualTables,
    );
  }

  return normalizeMultiArgParams(
    methodName,
    args,
    groupName,
    scopedKey,
    paramMapping,
    scope,
  );
}
