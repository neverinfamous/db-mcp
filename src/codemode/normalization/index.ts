/**
 * db-mcp - Code Mode Parameter Normalization Entry Point
 *
 * Normalizes single and multiple positional arguments into named tool parameters.
 */

import { POSITIONAL_PARAM_MAP } from "../api-constants.js";
import { ValidationError } from "../../utils/errors/index.js";
import { isRecord } from "../../utils/type-guards.js";
import { normalizeSingleArg } from "./single-arg/index.js";
import { normalizeStringParamMapping } from "./single-param-mapping.js";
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
    const isZeroArgMethod =
      methodName === "activeLocks" ||
      methodName === "locks" ||
      scopedKey === "monitoring.activeLocks" ||
      scopedKey === "monitoring.locks" ||
      methodName === "status" ||
      methodName === "state" ||
      methodName === "transactionStatus" ||
      scopedKey === "transactions.status" ||
      scopedKey === "transactions.state" ||
      scopedKey === "transactions.transactionStatus";
    if (
      isZeroArgMethod &&
      args.every(
        (a) =>
          a === undefined ||
          a === null ||
          isRecord(a) ||
          a instanceof Map ||
          Object.prototype.toString.call(a) === "[object Map]" ||
          ((Array.isArray(a) ||
            a instanceof Set ||
            Object.prototype.toString.call(a) === "[object Set]") &&
            Array.from(a as Iterable<unknown>).length === 0),
      )
    ) {
      const merged: Record<string, unknown> = {};
      for (const a of args) {
        const rec =
          a instanceof Map ||
          Object.prototype.toString.call(a) === "[object Map]"
            ? Object.fromEntries(a as Iterable<[PropertyKey, unknown]>)
            : isRecord(a)
              ? a
              : undefined;
        if (rec !== undefined) {
          for (const [k, v] of Object.entries(rec)) {
            if (v !== undefined) merged[k] = v;
          }
        }
      }
      return merged;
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
    preserveFilter,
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
    );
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
