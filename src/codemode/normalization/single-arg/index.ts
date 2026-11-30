/**
 * db-mcp - Single-Argument Normalization Entrypoint
 *
 * Extracted from normalizeArgs single-arg branch (L851–1745).
 */

import { ValidationError } from "../../../utils/errors/index.js";
import {
  applyMethodAliasDefaults,
  hasExtraContainerProperties,
  hasForbiddenOwnKey,
  isBinaryOrDateValue,
  isDirtyMapContainer,
  isDirtySetContainer,
  isMapLikeValue,
  isSetLikeValue,
  isZeroArgMethod,
  mapToRecord,
  normalizeZeroArgSingle,
} from "../primitives.js";
import { tryNormalizeAdminSingleArg } from "../groups/admin/single-arg-dispatch.js";
import {
  COLUMNS_ARRAY_METHODS,
  CSV_ADMIN_METHODS,
  ORDER_BY_SET_METHODS,
  SENTIMENT_METHODS,
  handleObjectSingleArg,
  handlePrimitiveOrArraySingleArg,
  isNonArrayObject,
  isNonColumnsTuple,
  isNonOrderByTuple,
} from "./helpers.js";

function shouldUnwrapSetArg(
  arg: ReadonlySet<unknown>,
  methodName: string,
  groupName: string | undefined,
  paramMapping: string | string[] | undefined,
): boolean {
  if (hasExtraContainerProperties(arg, false) || hasForbiddenOwnKey(arg)) {
    return false;
  }
  if (groupName === "admin" || groupName === "schema" || CSV_ADMIN_METHODS.has(methodName)) {
    return true;
  }
  if (groupName === "migration") return !hasExtraContainerProperties(arg, false);
  if (groupName === "transactions") {
    return !["execute", "exec", "transactionExecute"].includes(methodName);
  }
  if (groupName === "monitoring") {
    if (methodName !== "pragmaCompileOptions" && methodName !== "compileOptions") return true;
    return Array.from(arg).every(
      (item) => item === null || item === undefined || (typeof item === "object" && !Array.isArray(item)),
    );
  }
  const arr = Array.from(arg);
  if (
    (groupName === "json" ||
      (groupName === "text" && (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(methodName, arr)))) &&
    (Array.isArray(paramMapping) || SENTIMENT_METHODS.has(methodName))
  ) {
    return true;
  }
  if (
    groupName === "stats" &&
    (!COLUMNS_ARRAY_METHODS.has(methodName) || isNonColumnsTuple(methodName, arr)) &&
    (!ORDER_BY_SET_METHODS.has(methodName) || isNonOrderByTuple(arr))
  ) {
    return true;
  }
  if (groupName === "geo") {
    return !["distance", "dist", "geoDistance"].includes(methodName) && !hasExtraContainerProperties(arg, false);
  }
  return (
    groupName === "vector" &&
    !["normalize", "vectorNormalize", "distance", "vectorDistance", "similarity"].includes(methodName)
  );
}

function unwrapSingleContainerArg(
  arg: unknown,
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  paramMapping: string | string[] | undefined,
): unknown {
  let unwrapped = arg;
  if (
    isMapLikeValue(unwrapped) &&
    paramMapping !== "json" &&
    !["valid", "pretty", "format", "prettyPrint"].includes(methodName) &&
    !["json.valid", "json.pretty", "json.format", "json.prettyPrint"].includes(scopedKey ?? "") &&
    !isDirtyMapContainer(unwrapped)
  ) {
    unwrapped = mapToRecord(unwrapped);
  }
  if (isSetLikeValue(unwrapped) && shouldUnwrapSetArg(unwrapped, methodName, groupName, paramMapping)) {
    const setArr = Array.from(unwrapped);
    if (setArr.length === 0) return {};
    if (setArr.length === 1) {
      const single = setArr[0] ?? {};
      return isMapLikeValue(single) && !isDirtyMapContainer(single)
        ? mapToRecord(single)
        : single;
    }
    return setArr;
  }
  return unwrapped;
}

function handleBinaryDateOrSetSingleArg(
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
): unknown {
  if (isSetLikeValue(arg)) {
    if (
      ["indexAudit", "audit", "queryPlan", "plan", "explain"].includes(methodName) ||
      [
        "introspection.indexAudit", "introspection.audit", "introspection.indexes",
        "introspection.queryPlan", "introspection.plan", "introspection.explain",
      ].includes(scopedKey ?? "")
    ) {
      return normalizeSingleArg(
        Array.from(arg), methodName, scopedKey, groupName,
        paramMapping, preserveFilter, isListTables, isCreateIndex, isListViews, isListVirtualTables,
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

export function normalizeSingleArg(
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
): unknown {
  if (isZeroArgMethod(methodName, scopedKey, groupName)) {
    if (arg === undefined) return undefined;
    const merged = normalizeZeroArgSingle(arg);
    if (merged !== undefined) return merged;
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }
  const adminSingleArg = tryNormalizeAdminSingleArg(arg, methodName, scopedKey, groupName);
  if (adminSingleArg.handled) return adminSingleArg.value;

  const unwrapped = unwrapSingleContainerArg(arg, methodName, scopedKey, groupName, paramMapping);
  if (isDirtyMapContainer(unwrapped) || isDirtySetContainer(unwrapped)) {
    return unwrapped;
  }
  if (unwrapped === null || isBinaryOrDateValue(unwrapped)) {
    return handleBinaryDateOrSetSingleArg(
      unwrapped, methodName, scopedKey, groupName, paramMapping,
      preserveFilter, isListTables, isCreateIndex, isListViews, isListVirtualTables,
    );
  }
  if (isNonArrayObject(unwrapped)) {
    return handleObjectSingleArg(unwrapped, methodName, scopedKey, groupName, preserveFilter);
  }
  return handlePrimitiveOrArraySingleArg(
    unwrapped,
    methodName,
    scopedKey,
    groupName,
    paramMapping,
    preserveFilter,
    isListTables,
    isCreateIndex,
    isListViews,
    isListVirtualTables,
    (nextArg) =>
      normalizeSingleArg(
        nextArg,
        methodName,
        scopedKey,
        groupName,
        paramMapping,
        preserveFilter,
        isListTables,
        isCreateIndex,
        isListViews,
        isListVirtualTables,
      ),
  );
}
