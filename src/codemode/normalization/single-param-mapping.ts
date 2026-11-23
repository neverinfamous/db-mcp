/**
 * db-mcp - Single String Parameter Mapping Multi-Arg Normalizer
 */

import { isRecord } from "../../utils/type-guards.js";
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

export function normalizeStringParamMapping(
  paramMapping: string,
  args: unknown[],
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> {
  if (isAdminBackupMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminBackupArgs(args);
  }
  if (isAdminVerifyBackupMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminVerifyBackupArgs(args);
  }
  if (isAdminDetachMethod(methodName, scopedKey, groupName)) {
    return normalizeAdminDetachArgs(args);
  }
  const result: Record<string, unknown> = { [paramMapping]: args[0] };
  if (
    (methodName === "spatialiteLoad" ||
      scopedKey === "geo.spatialiteLoad" ||
      methodName === "load" ||
      scopedKey === "geo.load") &&
    args.length >= 2
  ) {
    const isBlankStr = (v: unknown): boolean =>
      typeof v === "string" &&
      v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim() === "";
    if (args[0] === undefined || args[0] === null || isBlankStr(args[0])) {
      const nextVal = args
        .slice(1)
        .find((a) => a !== undefined && a !== null && !isBlankStr(a));
      if (nextVal !== undefined) {
        if (isRecord(nextVal)) {
          Reflect.deleteProperty(result, paramMapping);
          for (const [key, value] of Object.entries(nextVal)) {
            const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
              letter.toUpperCase(),
            );
            if (value !== undefined) {
              result[camelKey] = value;
            }
          }
        } else {
          result[paramMapping] = nextVal;
        }
      }
    } else if (isRecord(args[0])) {
      Reflect.deleteProperty(result, paramMapping);
      for (const [key, value] of Object.entries(args[0])) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (value !== undefined) {
          result[camelKey] = value;
        }
      }
      if (
        result[paramMapping] === undefined &&
        result["force"] === undefined &&
        result["reload"] === undefined &&
        args[1] !== undefined &&
        args[1] !== null &&
        !isBlankStr(args[1]) &&
        !isRecord(args[1])
      ) {
        result[paramMapping] = args[1];
      }
    }
  }
  if (
    (SINGLE_STRING_MULTI_ARG_METHODS.has(methodName) ||
      (scopedKey !== undefined && SINGLE_STRING_MULTI_ARG_METHODS.has(scopedKey))) &&
    args.length >= 2
  ) {
    const mArgs = args.map((a): unknown => {
      if (
        a instanceof Set ||
        Object.prototype.toString.call(a) === "[object Set]"
      ) {
        const setArr = Array.from(a as Iterable<unknown>);
        return setArr.length === 0
          ? {}
          : setArr.length === 1
            ? setArr[0]
            : setArr;
      }
      if (Array.isArray(a) && a.length === 1) return (a as unknown[])[0];
      if (
        a instanceof Map ||
        Object.prototype.toString.call(a) === "[object Map]"
      ) {
        return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
      }
      return a;
    });
    const isBlankSingleString = (v: unknown): boolean =>
      typeof v === "string" &&
      v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim() === "";
    result[paramMapping] = mArgs[0];
    if (
      mArgs[0] === undefined ||
      mArgs[0] === null ||
      isBlankSingleString(mArgs[0])
    ) {
      const nextValidStr = mArgs
        .slice(1)
        .find(
          (a): a is string => typeof a === "string" && !isBlankSingleString(a),
        );
      const nextAnyStr = mArgs
        .slice(1)
        .find((a): a is string => typeof a === "string");
      const nextRec = mArgs.slice(1).find((a) => isRecord(a));
      if (nextValidStr !== undefined) {
        result[paramMapping] = nextValidStr;
      } else if (nextRec !== undefined) {
        Reflect.deleteProperty(result, paramMapping);
        for (const [key, value] of Object.entries(nextRec)) {
          const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (value !== undefined) {
            result[camelKey] = value;
          }
        }
      } else if (nextAnyStr !== undefined) {
        result[paramMapping] = nextAnyStr;
      }
    } else if (isRecord(mArgs[0])) {
      const arg0 = mArgs[0];
      const candidateKeys =
        paramMapping === "mode"
          ? ["mode", "type", "transactionMode", "transaction_mode", "lockMode", "lock_mode", "isolation", "isolationLevel", "isolation_level"]
          : paramMapping === "name"
            ? ["name", "savepoint", "savepointName", "savepoint_name", "target", "to"]
            : paramMapping === "filter"
              ? ["filter", "pattern", "search", "query", "option", "name", "like", "filterPattern", "filter_pattern", "compileOption", "compile_option", "optionName", "option_name"]
              : ["database", "schema", "alias", "db", "name", "target", "databaseName", "database_name", "dbName", "db_name", "schemaName", "schema_name"];
      const hasValidKey = candidateKeys.some(
        (k) => typeof arg0[k] === "string" && !isBlankSingleString(arg0[k]),
      );
      Reflect.deleteProperty(result, paramMapping);
      for (const [key, value] of Object.entries(arg0)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (value !== undefined) {
          result[camelKey] = value;
        }
      }
      if (!hasValidKey) {
        const nextStr = mArgs
          .slice(1)
          .find(
            (a): a is string =>
              typeof a === "string" && !isBlankSingleString(a),
          ) ??
          mArgs.slice(1).find((a): a is string => typeof a === "string");
        const nextRec = mArgs.slice(1).find((a) => isRecord(a));
        if (nextStr !== undefined && !isBlankSingleString(nextStr)) {
          result[paramMapping] = nextStr;
        } else if (nextRec !== undefined) {
          for (const [key, value] of Object.entries(nextRec)) {
            const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
              letter.toUpperCase(),
            );
            if (value !== undefined) {
              result[camelKey] = value;
            }
          }
        } else if (nextStr !== undefined) {
          result[paramMapping] = nextStr;
        }
      }
    }
  }
  const isSetValue = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  if (
    (methodName === "migrationRisks" ||
      methodName === "risks" ||
      scopedKey === "introspection.migrationRisks" ||
      scopedKey === "introspection.risks") &&
    args.some(
      (a) => typeof a === "string" || Array.isArray(a) || isSetValue(a),
    ) &&
    args.length >= 2 &&
    !(args.length === 2 && isRecord(args[1]) && !isSetValue(args[1]))
  ) {
    const rawStmts: unknown[] = [];
    const pushStmtItem = (item: unknown): void => {
      if (item === undefined || item === null) return;
      if (typeof item === "string") {
        const trimmedStmt = item.trim();
        if (trimmedStmt.startsWith("[") && trimmedStmt.endsWith("]")) {
          try {
            const parsedStmts = JSON.parse(trimmedStmt) as unknown;
            if (Array.isArray(parsedStmts)) {
              for (const sub of parsedStmts as unknown[]) {
                pushStmtItem(sub);
              }
              return;
            }
          } catch {
            // Fall through to single statement string
          }
        }
      }
      rawStmts.push(item);
    };
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (i === args.length - 1 && isRecord(a) && !isSetValue(a)) {
        continue;
      }
      if (Array.isArray(a)) {
        for (const sub of a as unknown[]) {
          pushStmtItem(sub);
        }
      } else if (isSetValue(a)) {
        for (const sub of Array.from(a)) {
          pushStmtItem(sub);
        }
      } else {
        pushStmtItem(a);
      }
    }
    const hasNonBlankStmt = rawStmts.some(
      (s) => typeof s === "string" && s.trim() !== "",
    );
    result[paramMapping] = hasNonBlankStmt
      ? rawStmts.filter((s) => !(typeof s === "string" && s.trim() === ""))
      : rawStmts;
  }
  if (args.length > 1) {
    const lastArg = args[args.length - 1];
    const isLastArgMap =
      lastArg instanceof Map ||
      Object.prototype.toString.call(lastArg) === "[object Map]";
    const isLastArgSet =
      lastArg instanceof Set ||
      Object.prototype.toString.call(lastArg) === "[object Set]";
    if (
      typeof lastArg === "object" &&
      lastArg !== null &&
      !Array.isArray(lastArg) &&
      !isLastArgSet &&
      !ArrayBuffer.isView(lastArg)
    ) {
      const options: Record<string, unknown> = isLastArgMap
        ? Object.fromEntries(
            lastArg as Iterable<[PropertyKey, unknown]>,
          )
        : { ...(lastArg as Record<string, unknown>) };
      const restOptions: Record<string, unknown> = {};
      const isBlankOptStr = (v: unknown): boolean =>
        typeof v === "string" &&
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim() === "";
      for (const [key, value] of Object.entries(options)) {
        const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        const existingVal =
          restOptions[camelKey] !== undefined
            ? restOptions[camelKey]
            : result[camelKey];
        const hasValidExisting =
          existingVal !== undefined &&
          existingVal !== null &&
          !isBlankOptStr(existingVal);
        if (
          hasValidExisting &&
          (value === undefined || value === null || isBlankOptStr(value))
        ) {
          continue;
        }
        if (
          (paramMapping !== "json" && camelKey !== paramMapping) ||
          result[paramMapping] === undefined ||
          result[paramMapping] === null ||
          (paramMapping !== "json" && isBlankOptStr(result[paramMapping]))
        ) {
          restOptions[camelKey] = value;
        }
      }
      Object.assign(result, restOptions);
    }
  }
  return result;
}
