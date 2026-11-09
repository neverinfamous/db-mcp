/**
 * db-mcp - Code Mode Parameter Normalization Entry Point
 *
 * Normalizes single and multiple positional arguments into named tool parameters.
 */

import { POSITIONAL_PARAM_MAP } from "../api-constants.js";
import { ValidationError } from "../../utils/errors/index.js";
import { isRecord } from "../../utils/type-guards.js";
import { normalizeSingleArg } from "./single-arg/index.js";
import { normalizeTextSentiment } from "./groups/text/sentiment.js";
import { normalizeArrayParamMapping } from "./array-mapping/index.js";

/**
 * Handles both single positional args and multiple positional args.
 */
export function normalizeParams(
  methodName: string,
  args: unknown[],
  groupName?: string,
): unknown {
  if (args.length === 0) return undefined;

  const scopedKey = groupName !== undefined && groupName !== "" ? `${groupName}.${methodName}` : undefined;
  const paramMapping =
    (scopedKey !== undefined ? POSITIONAL_PARAM_MAP[scopedKey] : undefined) ??
    POSITIONAL_PARAM_MAP[methodName];

  const isCreateIndex =
    methodName === "createIndex" ||
    scopedKey === "schema.createIndex" ||
    scopedKey === "core.createIndex";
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
  const isListVirtualTables =
    methodName === "listVirtualTables" ||
    methodName === "virtualTables" ||
    methodName === "vtables" ||
    scopedKey === "admin.listVirtualTables" ||
    scopedKey === "admin.tables" ||
    scopedKey === "admin.virtualTables" ||
    scopedKey === "admin.vtables";
  const preserveFilter =
    isCreateIndex ||
    isListTables ||
    isListViews ||
    isListVirtualTables ||
    paramMapping === "filter" ||
    (Array.isArray(paramMapping) && paramMapping.includes("filter"));

  if (args.length === 1) {
    return normalizeSingleArg(
      args[0],
      methodName,
      scopedKey,
      groupName,
      paramMapping,
      preserveFilter,
      isListTables,
      isListViews,
      isListVirtualTables,
    );
  }

  // Multi-arg: use positional parameter mapping
  if (paramMapping === undefined) {
    throw new ValidationError(
      `Positional arguments are not supported for method: ${methodName}. Please use an options object.`,
    );
  }

  // Dynamic handling for sentiment
  const sentimentResult = normalizeTextSentiment(
    args,
    methodName,
    scopedKey,
    preserveFilter,
  );
  if (sentimentResult !== undefined) {
    return sentimentResult;
  }

  if (typeof paramMapping === "string") {
    const result: Record<string, unknown> = { [paramMapping]: args[0] };
    if (
      (methodName === "verifyBackup" ||
        scopedKey === "admin.verifyBackup" ||
        methodName === "verify" ||
        scopedKey === "admin.verify" ||
        methodName === "checkBackup" ||
        scopedKey === "admin.checkBackup" ||
        methodName === "backup" ||
        scopedKey === "admin.backup") &&
      args.length >= 2
    ) {
      const isBlankPathStr = (v: unknown): boolean =>
        typeof v === "string" &&
        v.trim().replace(/^["'`]|["'`]$/g, "").trim() === "";
      if (args[0] === undefined || args[0] === null || isBlankPathStr(args[0])) {
        const nextStr = args.slice(1).find((a): a is string => typeof a === "string" && !isBlankPathStr(a));
        if (nextStr !== undefined) {
          result[paramMapping] = nextStr;
        } else if (typeof args[1] === "string") {
          result[paramMapping] = args[1];
        } else if (isRecord(args[1])) {
          Reflect.deleteProperty(result, paramMapping);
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
        if (typeof args[1] === "string" && !isBlankPathStr(args[1])) {
          result[paramMapping] = args[1];
        }
      }
    }
    if (
      (methodName === "detachDatabase" ||
        scopedKey === "admin.detachDatabase" ||
        methodName === "detach" ||
        scopedKey === "admin.detach") &&
      args.length >= 2
    ) {
      const dArgs = args.map((a): unknown => {
        if (a instanceof Set || Object.prototype.toString.call(a) === "[object Set]") {
          const setArr = Array.from(a as Iterable<unknown>);
          return setArr.length === 1 ? setArr[0] : a;
        }
        if (Array.isArray(a) && a.length === 1) return (a as unknown[])[0];
        if (a instanceof Map || Object.prototype.toString.call(a) === "[object Map]") {
          return Object.fromEntries(a as Iterable<[PropertyKey, unknown]>);
        }
        return a;
      });
      const detachPathKeys = new Set([
        "filepath", "filePath", "file_path", "path", "file",
        "targetPath", "target_path", "sourcePath", "source_path",
      ]);
      const aliasOptKeys = ["alias", "schema", "database", "db", "name", "target"];
      const cleanStr = (s: string): string => s.trim().replace(/^["'`[]|["'`\]]$/g, "").trim();
      const isNonBlankAliasVal = (v: unknown): boolean => typeof v === "string" && cleanStr(v) !== "";
      result[paramMapping] = dArgs[0];
      if (dArgs[0] === undefined || dArgs[0] === null) {
        const nextStr = dArgs.slice(1).find((a): a is string => typeof a === "string" && isNonBlankAliasVal(a));
        if (nextStr !== undefined) {
          result[paramMapping] = nextStr;
        } else if (typeof dArgs[1] === "string") {
          result[paramMapping] = dArgs[1];
        } else if (isRecord(dArgs[1])) {
          Reflect.deleteProperty(result, paramMapping);
        }
      } else if (isRecord(dArgs[0])) {
        const arg0 = dArgs[0];
        const hasAliasKey = aliasOptKeys.some((k) => isNonBlankAliasVal(arg0[k]));
        const hasValidSecondString = isNonBlankAliasVal(dArgs[1]);
        Reflect.deleteProperty(result, paramMapping);
        for (const [key, value] of Object.entries(arg0)) {
          if ((hasAliasKey || hasValidSecondString) && detachPathKeys.has(key)) continue;
          const camelKey = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
          if (value !== undefined) result[camelKey] = value;
        }
        if (!hasAliasKey && typeof dArgs[1] === "string") result[paramMapping] = dArgs[1];
      } else if (typeof dArgs[0] === "string" && isRecord(dArgs[1])) {
        const hasAliasKey = aliasOptKeys.some((k) => isNonBlankAliasVal((dArgs[1] as Record<string, unknown>)[k]));
        if (!/^[a-zA-Z_]\w*$/.test(cleanStr(dArgs[0])) && hasAliasKey) {
          Reflect.deleteProperty(result, paramMapping);
        }
      } else if (typeof dArgs[0] === "string" && typeof dArgs[1] === "string") {
        if (!/^[a-zA-Z_]\w*$/.test(cleanStr(dArgs[0])) && /^[a-zA-Z_]\w*$/.test(cleanStr(dArgs[1]))) {
          result[paramMapping] = dArgs[1];
        }
      }
      const lastDArg = dArgs[dArgs.length - 1];
      if (isRecord(lastDArg) && dArgs[0] !== lastDArg) {
        for (const [key, value] of Object.entries(lastDArg)) {
          const camelKey = key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
          if (camelKey !== paramMapping || result[paramMapping] === undefined || result[paramMapping] === null || (typeof result[paramMapping] === "string" && cleanStr(result[paramMapping]) === "")) {
            result[camelKey] = value;
          }
        }
        return result;
      }
    }
    if (
      (methodName === "walSize" ||
        scopedKey === "monitoring.walSize" ||
        scopedKey === "monitoring.wal" ||
        methodName === "memoryUsage" ||
        methodName === "memUsage" ||
        scopedKey === "monitoring.memoryUsage" ||
        scopedKey === "monitoring.memory" ||
        scopedKey === "monitoring.memUsage" ||
        methodName === "databaseStats" ||
        methodName === "dbStats" ||
        scopedKey === "monitoring.databaseStats" ||
        scopedKey === "monitoring.stats" ||
        scopedKey === "monitoring.dbStats" ||
        methodName === "pragmaCompileOptions" ||
        methodName === "compileOptions" ||
        scopedKey === "monitoring.pragmaCompileOptions" ||
        scopedKey === "monitoring.compileOptions") &&
      args.length >= 2 &&
      typeof args[1] === "string"
    ) {
      const isBlankSingleString = (v: unknown): boolean =>
        typeof v === "string" &&
        v
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim() === "";
      if (
        args[0] === undefined ||
        args[0] === null ||
        isBlankSingleString(args[0])
      ) {
        result[paramMapping] = args[1];
      } else if (isRecord(args[0])) {
        const arg0 = args[0];
        const candidateKeys =
          paramMapping === "filter"
            ? ["filter", "pattern", "search", "query", "option", "name", "like"]
            : [
                "database",
                "schema",
                "alias",
                "db",
                "name",
                "target",
                "databaseName",
                "database_name",
                "dbName",
                "db_name",
                "schemaName",
                "schema_name",
              ];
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
          result[paramMapping] = args[1];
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
      if (
        typeof lastArg === "object" &&
        lastArg !== null &&
        !Array.isArray(lastArg)
      ) {
        const options: Record<string, unknown> =
          typeof lastArg === "object" && lastArg !== null ? { ...lastArg } : {};
        const restOptions: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(options)) {
          const camelKey = key.replace(/_([a-z])/g, (_, letter: string) =>
            letter.toUpperCase(),
          );
          if (
            (paramMapping !== "json" && camelKey !== paramMapping) ||
            result[paramMapping] === undefined ||
            result[paramMapping] === null ||
            (paramMapping !== "json" &&
              typeof result[paramMapping] === "string" &&
              result[paramMapping]
                .trim()
                .replace(/^["'`[]|["'`\]]$/g, "")
                .trim() === "")
          ) {
            restOptions[camelKey] = value;
          }
        }
        Object.assign(result, restOptions);
      }
    }
    return result;
  }

  if (
    (methodName === "execute" ||
      methodName === "transactionExecute" ||
      (methodName === "exec" && groupName !== "core") ||
      scopedKey === "transactions.execute" ||
      scopedKey === "transactions.exec" ||
      scopedKey === "transactions.transactionExecute") &&
    (typeof args[0] === "string" ||
      Array.isArray(args[0]) ||
      args[0] instanceof Set ||
      Object.prototype.toString.call(args[0]) === "[object Set]") &&
    args.length >= 2
  ) {
    const isSetArg = (v: unknown): v is Iterable<unknown> =>
      v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
    const isTrailingBoolLiteral = (v: unknown): boolean =>
      typeof v === "boolean" ||
      v === 1 ||
      v === 0 ||
      v === 1n ||
      v === 0n ||
      (typeof v === "string" &&
        /^(?:true|false|1|0)$/i.test(
          v
            .trim()
            .replace(/^["'`]|["'`]$/g, "")
            .trim(),
        ));
    const hasMultipleStatementArgs =
      (typeof args[0] === "string" &&
        (typeof args[1] === "string" ||
          Array.isArray(args[1]) ||
          isSetArg(args[1])) &&
        !isTrailingBoolLiteral(args[1])) ||
      ((Array.isArray(args[0]) || isSetArg(args[0])) &&
        (typeof args[1] === "string" ||
          Array.isArray(args[1]) ||
          isSetArg(args[1])) &&
        !isTrailingBoolLiteral(args[1]));
    if (hasMultipleStatementArgs) {
      const stmts: unknown[] = [];
      const result: Record<string, unknown> = { statements: stmts };
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (
          i === args.length - 1 &&
          isTrailingBoolLiteral(a) &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else if (typeof a === "string") {
          const trimmedStmt = a.trim();
          if (trimmedStmt.startsWith("[") && trimmedStmt.endsWith("]")) {
            try {
              const parsedStmts = JSON.parse(trimmedStmt) as unknown;
              if (Array.isArray(parsedStmts)) {
                stmts.push(...(parsedStmts as unknown[]));
                continue;
              }
            } catch {
              // Treat as single statement string
            }
          }
          stmts.push(a);
        } else if (Array.isArray(a)) {
          stmts.push(...(a as unknown[]));
        } else if (isSetArg(a)) {
          stmts.push(...Array.from(a));
        } else if (
          typeof a === "boolean" &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else if (i === args.length - 1 && isRecord(a)) {
          for (const [k, v] of Object.entries(a)) {
            const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
              letter.toUpperCase(),
            );
            if (camelKey !== "statements") {
              result[camelKey] = v;
            }
          }
        } else if (
          i === args.length - 1 &&
          result["rollbackOnError"] === undefined
        ) {
          result["rollbackOnError"] = a;
        } else {
          stmts.push(a);
        }
      }
      return result;
    }
  }

  return normalizeArrayParamMapping(
    methodName,
    args,
    groupName,
    scopedKey,
    paramMapping,
    isListTables,
    isCreateIndex,
    isListViews,
    isListVirtualTables,
    preserveFilter,
  );
}
