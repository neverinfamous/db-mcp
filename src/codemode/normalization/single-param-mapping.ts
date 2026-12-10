/**
 * db-mcp - Single String Parameter Mapping Multi-Arg Normalizer
 */

import { isRecord } from "../../utils/type-guards.js";
import {
  FORBIDDEN_PROTOTYPE_KEYS,
  hasDirtyObjectContainer,
  hasExtraContainerProperties,
  hasForbiddenOwnKey,
  isBinaryOrDateValue,
  isDirtyMapContainer,
  isDirtySetContainer,
  isMapLikeValue,
  isPlainZeroArgObject,
  isSetLikeValue,
  isUnknownArray,
  mapToRecord,
  preserveDirtyObjectKeys,
} from "./primitives.js";
import {
  isAdminDetachMethod,
  normalizeAdminDetachArgs,
} from "./groups/admin/attach-detach-helpers.js";
import {
  isAdminBackupMethod,
  normalizeAdminBackupArgs,
} from "./groups/admin/backup-analyze-helpers.js";
import {
  isAdminVerifyBackupMethod,
  normalizeAdminVerifyBackupArgs,
} from "./groups/admin/restore-verify-helpers.js";

const SINGLE_STRING_MULTI_ARG_METHODS = new Set([
  "walSize", "monitoring.walSize", "monitoring.wal",
  "memoryUsage", "memUsage", "monitoring.memoryUsage", "monitoring.memory", "monitoring.memUsage",
  "databaseStats", "dbStats", "monitoring.databaseStats", "monitoring.stats", "monitoring.dbStats",
  "pragmaCompileOptions", "compileOptions", "monitoring.pragmaCompileOptions", "monitoring.compileOptions",
  "begin", "start", "transactionBegin", "transactions.begin", "transactions.start", "transactions.transactionBegin",
  "savepoint", "save", "transactionSavepoint", "transactions.savepoint", "transactions.save", "transactions.transactionSavepoint",
  "release", "releaseSavepoint", "transactionRelease", "transactions.release", "transactions.releaseSavepoint", "transactions.transactionRelease",
  "rollbackTo", "rollbackToSavepoint", "transactionRollbackTo", "rollback_to", "rollback_to_savepoint",
  "transactions.rollbackTo", "transactions.rollbackToSavepoint", "transactions.transactionRollbackTo",
  "transactions.rollback_to", "transactions.rollback_to_savepoint",
]);

const isBlankSingleString = (v: unknown): boolean =>
  typeof v === "string" &&
  v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";

function setSafeProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) return;
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function getSafeOwnProperty(
  target: Record<string, unknown>,
  key: string,
): unknown {
  if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || !Object.hasOwn(target, key)) {
    return undefined;
  }
  return target[key];
}

function copyDefinedCamelEntries(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
): void {
  preserveDirtyObjectKeys(source, target);
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    setSafeProperty(target, camelKey, value);
  }
}

function normalizeGeoLoadArgs(
  paramMapping: string,
  args: unknown[],
  result: Record<string, unknown>,
): void {
  const arg0 = args[0];
  if (arg0 === undefined || arg0 === null || isBlankSingleString(arg0)) {
    const nextVal = args
      .slice(1)
      .find((a) => a !== undefined && a !== null && !isBlankSingleString(a));
    if (nextVal === undefined) return;
    if (isRecord(nextVal)) {
      Reflect.deleteProperty(result, paramMapping);
      copyDefinedCamelEntries(nextVal, result);
    } else {
      setSafeProperty(result, paramMapping, nextVal);
    }
    return;
  }
  if (!isRecord(arg0)) return;
  Reflect.deleteProperty(result, paramMapping);
  copyDefinedCamelEntries(arg0, result);
  if (
    getSafeOwnProperty(result, paramMapping) === undefined &&
    getSafeOwnProperty(result, "force") === undefined &&
    getSafeOwnProperty(result, "reload") === undefined &&
    args[1] !== undefined &&
    args[1] !== null &&
    !isBlankSingleString(args[1]) &&
    !isRecord(args[1])
  ) {
    setSafeProperty(result, paramMapping, args[1]);
  }
}

function unwrapMultiArgContainer(a: unknown): unknown {
  if (isSetLikeValue(a)) {
    if (isDirtySetContainer(a)) return a;
    const setArr = Array.from(a);
    return setArr.length === 0 ? {} : setArr.length === 1 ? setArr[0] : setArr;
  }
  if (isUnknownArray(a)) {
    if (hasExtraContainerProperties(a, true) || hasForbiddenOwnKey(a)) return a;
    if (a.length === 1) return a[0];
  }
  if (isMapLikeValue(a)) {
    return isDirtyMapContainer(a) ? a : mapToRecord(a);
  }
  return a;
}

function getCandidateKeysForSingleString(paramMapping: string): string[] {
  if (paramMapping === "mode") {
    return [
      "mode", "type", "transactionMode", "transaction_mode",
      "lockMode", "lock_mode", "isolation", "isolationLevel", "isolation_level",
    ];
  }
  if (paramMapping === "name") {
    return ["name", "savepoint", "savepointName", "savepoint_name", "target", "to"];
  }
  if (paramMapping === "filter") {
    return [
      "filter", "pattern", "search", "query", "option", "name", "like",
      "filterPattern", "filter_pattern", "compileOption", "compile_option",
      "optionName", "option_name",
    ];
  }
  return [
    "database", "schema", "alias", "db", "name", "target",
    "databaseName", "database_name", "dbName", "db_name", "schemaName", "schema_name",
  ];
}

function normalizeSingleStringMultiArgs(
  paramMapping: string,
  args: unknown[],
  result: Record<string, unknown>,
): void {
  const mArgs = args.map(unwrapMultiArgContainer);
  const first = mArgs[0];
  setSafeProperty(result, paramMapping, first);
  if (first === undefined || first === null || isBlankSingleString(first)) {
    const nextValidStr = mArgs
      .slice(1)
      .find((a): a is string => typeof a === "string" && !isBlankSingleString(a));
    const nextAnyStr = mArgs.slice(1).find((a): a is string => typeof a === "string");
    const nextRec = mArgs.slice(1).find((a) => isRecord(a));
    if (nextValidStr !== undefined) {
      setSafeProperty(result, paramMapping, nextValidStr);
    } else if (nextRec !== undefined) {
      Reflect.deleteProperty(result, paramMapping);
      copyDefinedCamelEntries(nextRec, result);
    } else if (nextAnyStr !== undefined) {
      setSafeProperty(result, paramMapping, nextAnyStr);
    }
    return;
  }
  if (!isRecord(first)) return;
  const candidateKeys = getCandidateKeysForSingleString(paramMapping);
  const hasValidKey = candidateKeys.some((k) => {
    const val = getSafeOwnProperty(first, k);
    return typeof val === "string" && !isBlankSingleString(val);
  });
  Reflect.deleteProperty(result, paramMapping);
  copyDefinedCamelEntries(first, result);
  if (hasValidKey) return;
  const rest = mArgs.slice(1);
  const nextStr =
    rest.find((a): a is string => typeof a === "string" && !isBlankSingleString(a)) ??
    rest.find((a): a is string => typeof a === "string");
  const nextRec = rest.find((a) => isRecord(a));
  if (nextStr !== undefined && !isBlankSingleString(nextStr)) {
    setSafeProperty(result, paramMapping, nextStr);
  } else if (nextRec !== undefined) {
    copyDefinedCamelEntries(nextRec, result);
  } else if (nextStr !== undefined) {
    setSafeProperty(result, paramMapping, nextStr);
  }
}

const MAX_MIGRATION_JSON_DEPTH = 16;
const MAX_MIGRATION_STMT_ITEMS = 10_000;

function pushMigrationStmtItem(
  rawStmts: unknown[],
  item: unknown,
  depth = 0,
): void {
  if (item === undefined || item === null) return;
  if (rawStmts.length >= MAX_MIGRATION_STMT_ITEMS) return;
  if (typeof item !== "string") {
    rawStmts.push(item);
    return;
  }
  const trimmed = item.trim();
  if (
    depth >= MAX_MIGRATION_JSON_DEPTH ||
    !trimmed.startsWith("[") ||
    !trimmed.endsWith("]")
  ) {
    rawStmts.push(item);
    return;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isUnknownArray(parsed)) {
      for (const sub of parsed) {
        if (rawStmts.length >= MAX_MIGRATION_STMT_ITEMS) break;
        pushMigrationStmtItem(rawStmts, sub, depth + 1);
      }
      return;
    }
  } catch {
    // Fall through to single statement string
  }
  rawStmts.push(item);
}

function normalizeMigrationRisksArgs(
  paramMapping: string,
  args: unknown[],
  result: Record<string, unknown>,
): void {
  const rawStmts: unknown[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (i === args.length - 1 && isRecord(a) && !isSetLikeValue(a)) continue;
    if (isUnknownArray(a)) {
      for (const sub of a) pushMigrationStmtItem(rawStmts, sub);
    } else if (isSetLikeValue(a)) {
      for (const sub of a) pushMigrationStmtItem(rawStmts, sub);
    } else {
      pushMigrationStmtItem(rawStmts, a);
    }
  }
  const hasNonBlankStmt = rawStmts.some(
    (s) => typeof s === "string" && s.trim() !== "",
  );
  setSafeProperty(
    result,
    paramMapping,
    hasNonBlankStmt
      ? rawStmts.filter((s) => !(typeof s === "string" && s.trim() === ""))
      : rawStmts,
  );
}

function mergeTrailingStringParamOptions(
  paramMapping: string,
  args: unknown[],
  result: Record<string, unknown>,
): unknown {
  const lastArg = args[args.length - 1];
  if (
    isDirtyMapContainer(lastArg) ||
    isDirtySetContainer(lastArg) ||
    (isRecord(lastArg) &&
      !isSetLikeValue(lastArg) &&
      !isBinaryOrDateValue(lastArg) &&
      !isPlainZeroArgObject(lastArg))
  ) {
    return lastArg;
  }
  const options = isMapLikeValue(lastArg)
    ? mapToRecord(lastArg)
    : isRecord(lastArg) && !hasDirtyObjectContainer(lastArg)
      ? { ...lastArg }
      : isRecord(lastArg)
        ? lastArg
        : undefined;
  if (options === undefined) return undefined;
  preserveDirtyObjectKeys(options, result);
  const restOptions: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (
      FORBIDDEN_PROTOTYPE_KEYS.has(key) ||
      FORBIDDEN_PROTOTYPE_KEYS.has(camelKey)
    ) {
      continue;
    }
    const existingInRest = getSafeOwnProperty(restOptions, camelKey);
    const existingVal =
      existingInRest !== undefined
        ? existingInRest
        : getSafeOwnProperty(result, camelKey);
    const hasValidExisting =
      existingVal !== undefined &&
      existingVal !== null &&
      !isBlankSingleString(existingVal);
    if (
      hasValidExisting &&
      (value === undefined || value === null || isBlankSingleString(value))
    ) {
      continue;
    }
    const currentParamVal = getSafeOwnProperty(result, paramMapping);
    if (
      (paramMapping !== "json" && camelKey !== paramMapping) ||
      currentParamVal === undefined ||
      currentParamVal === null ||
      (paramMapping !== "json" && isBlankSingleString(currentParamVal))
    ) {
      setSafeProperty(restOptions, camelKey, value);
    }
  }
  for (const [k, v] of Object.entries(restOptions)) {
    setSafeProperty(result, k, v);
  }
  return undefined;
}

export function normalizeStringParamMapping(
  paramMapping: string,
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): unknown {
  if (isAdminBackupMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminBackupArgs(args);
  }
  if (isAdminVerifyBackupMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminVerifyBackupArgs(args);
  }
  if (isAdminDetachMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminDetachArgs(args);
  }
  const result: Record<string, unknown> = {};
  setSafeProperty(result, paramMapping, args[0]);
  if (
    (methodName === "spatialiteLoad" ||
      scopedKey === "geo.spatialiteLoad" ||
      methodName === "load" ||
      scopedKey === "geo.load") &&
    args.length >= 2
  ) {
    normalizeGeoLoadArgs(paramMapping, args, result);
  }
  if (
    (SINGLE_STRING_MULTI_ARG_METHODS.has(methodName) ||
      (scopedKey !== undefined && SINGLE_STRING_MULTI_ARG_METHODS.has(scopedKey))) &&
    args.length >= 2
  ) {
    normalizeSingleStringMultiArgs(paramMapping, args, result);
  }
  if (
    (methodName === "migrationRisks" ||
      methodName === "risks" ||
      scopedKey === "introspection.migrationRisks" ||
      scopedKey === "introspection.risks") &&
    args.some((a) => typeof a === "string" || Array.isArray(a) || isSetLikeValue(a)) &&
    args.length >= 2 &&
    !(args.length === 2 && isRecord(args[1]) && !isSetLikeValue(args[1]))
  ) {
    normalizeMigrationRisksArgs(paramMapping, args, result);
  }
  if (args.length > 1) {
    const dirtyTrailing = mergeTrailingStringParamOptions(
      paramMapping,
      args,
      result,
    );
    if (dirtyTrailing !== undefined) {
      return dirtyTrailing;
    }
  }
  return result;
}
