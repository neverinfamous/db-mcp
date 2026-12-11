/**
 * db-mcp - Transactions Group Normalization Helpers
 *
 * Normalizes single-argument and multi-argument calls for sqlite.transactions.execute
 * (and aliases exec / transactionExecute), including Map, Set, nested statement arrays,
 * leading/trailing options objects, boolean literals ("yes"/"no"/"on"/"off"/0/1/0n/1n),
 * and leading null/undefined/blank placeholders.
 */

import { unquoteIdentifier } from "../../../utils/identifiers.js";
import { isRecord } from "../../../utils/type-guards.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../primitives.js";

const STMT_OPTION_KEYS = new Set([
  "statements",
  "queries",
  "sql",
  "query",
  "statement",
]);

const RB_OPTION_KEYS = new Set([
  "rollbackOnError",
  "rollback_on_error",
  "atomic",
  "allOrNothing",
  "all_or_nothing",
]);

export const isMapLike = (
  val: unknown,
): val is object & Iterable<[PropertyKey, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

/** Detect Date, RegExp, TypedArray/DataView/Buffer, ArrayBuffer, SharedArrayBuffer, or custom class instances. */
export function isNonPlainTxObject(val: unknown): boolean {
  if (typeof val !== "object" || val === null) {
    return false;
  }
  if (Array.isArray(val) || isMapLike(val) || isSetLike(val)) {
    return false;
  }
  return !isPlainZeroArgObject(val);
}

const FORBIDDEN_OWN_KEYS = ["__proto__", "constructor", "prototype"] as const;

function hasForbiddenOwnKey(val: object): boolean {
  return FORBIDDEN_OWN_KEYS.some((key) =>
    Object.hasOwn(val, key),
  );
}

/** Recursively detect non-plain JS objects, cycles, sparse arrays, Symbol keys, or forbidden prototype keys. */
export function hasNonPlainTxValue(
  val: unknown,
  seen = new WeakSet(),
): boolean {
  if (val === null || val === undefined || typeof val !== "object") {
    return false;
  }
  if (seen.has(val)) {
    return true;
  }
  if (isNonPlainTxObject(val)) {
    return true;
  }
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      if (hasExtraContainerProperties(val, true)) {
        return true;
      }
      const arr = val as unknown[];
      for (let i = 0; i < arr.length; i++) {
        if (!(i in arr) || hasNonPlainTxValue(arr[i], seen)) {
          return true;
        }
      }
      return false;
    }
    if (isSetLike(val)) {
      if (hasExtraContainerProperties(val, false)) {
        return true;
      }
      for (const item of val) {
        if (hasNonPlainTxValue(item, seen)) {
          return true;
        }
      }
      return false;
    }
    if (isMapLike(val)) {
      if (hasExtraContainerProperties(val, false)) {
        return true;
      }
      for (const [k, v] of val) {
        if (
          typeof k === "symbol" ||
          (typeof k === "object" && k !== null) ||
          k === "__proto__" ||
          k === "constructor" ||
          k === "prototype" ||
          hasNonPlainTxValue(v, seen)
        ) {
          return true;
        }
      }
      return false;
    }
    if (isRecord(val)) {
      if (Object.getOwnPropertySymbols(val).length > 0 || hasForbiddenOwnKey(val)) {
        return true;
      }
      for (const v of Object.values(val)) {
        if (hasNonPlainTxValue(v, seen)) {
          return true;
        }
      }
      return false;
    }
    return true;
  } finally {
    seen.delete(val);
  }
}

function defineTxMergedProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

export function isTransactionExecuteMethod(
  methodName: string,
  scopedKey?: string,
  groupName?: string,
): boolean {
  return (
    methodName === "execute" ||
    methodName === "transactionExecute" ||
    (methodName === "exec" && groupName !== "core") ||
    scopedKey === "transactions.execute" ||
    scopedKey === "transactions.exec" ||
    scopedKey === "transactions.transactionExecute"
  );
}

export function isBlankTxStr(v: unknown): boolean {
  return typeof v === "string" && unquoteIdentifier(v.trim()).trim() === "";
}

export function isTxBoolLiteral(v: unknown): boolean {
  if (
    typeof v === "boolean" ||
    v === 1 ||
    v === 0 ||
    v === 1n ||
    v === 0n
  ) {
    return true;
  }
  if (typeof v === "string") {
    const cleaned = unquoteIdentifier(v.trim()).trim().toLowerCase();
    return ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      cleaned,
    );
  }
  return false;
}

function parseTxJsonArrayString(raw: string): unknown[] | undefined {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as unknown[]) : undefined;
  } catch {
    return undefined;
  }
}

const MAX_TX_FLATTEN_DEPTH = 16;
const MAX_TX_FLATTEN_ITEMS = 10_000;

export function flattenTxStatementItems(
  items: Iterable<unknown>,
  depth = 0,
  out: unknown[] = [],
): unknown[] {
  for (const item of items) {
    if (out.length >= MAX_TX_FLATTEN_ITEMS) break;
    if (depth < MAX_TX_FLATTEN_DEPTH) {
      if (Array.isArray(item)) {
        flattenTxStatementItems(item as unknown[], depth + 1, out);
        continue;
      }
      if (isSetLike(item)) {
        flattenTxStatementItems(item, depth + 1, out);
        continue;
      }
      if (typeof item === "string") {
        const parsed = parseTxJsonArrayString(item);
        if (parsed !== undefined) {
          flattenTxStatementItems(parsed, depth + 1, out);
          continue;
        }
      }
    }
    out.push(item);
  }
  return out;
}

export function hasNonEmptyTxStatements(v: unknown, depth = 0): boolean {
  if (depth > MAX_TX_FLATTEN_DEPTH) return false;
  if (Array.isArray(v)) {
    return (v as unknown[]).some((item) =>
      hasNonEmptyTxStatements(item, depth + 1),
    );
  }
  if (isSetLike(v)) {
    return Array.from(v).some((item) =>
      hasNonEmptyTxStatements(item, depth + 1),
    );
  }
  if (typeof v === "string") {
    const parsed = parseTxJsonArrayString(v);
    if (parsed !== undefined) {
      return parsed.some((item) => hasNonEmptyTxStatements(item, depth + 1));
    }
    const trimmed = v.trim();
    return !isBlankTxStr(trimmed) && !isTxBoolLiteral(trimmed);
  }
  return false;
}

function hasStatementSourceInArg(arg: unknown): boolean {
  const unwrapped = isMapLike(arg) ? Object.fromEntries(arg) : arg;
  if (hasNonEmptyTxStatements(unwrapped)) return true;
  if (isRecord(unwrapped) && !Array.isArray(unwrapped) && !isSetLike(unwrapped)) {
    for (const k of STMT_OPTION_KEYS) {
      if (hasNonEmptyTxStatements(unwrapped[k])) return true;
    }
  }
  return false;
}

function processTxCollectionArg(
  list: unknown[],
  stmts: unknown[],
  result: Record<string, unknown>,
  hasAnyValidSource: boolean,
): void {
  if (
    list.length === 1 &&
    isTxBoolLiteral(list[0]) &&
    hasAnyValidSource &&
    result["rollbackOnError"] === undefined
  ) {
    result["rollbackOnError"] = list[0];
    return;
  }
  if (
    list.length === 1 &&
    list[0] !== null &&
    list[0] !== undefined &&
    (isMapLike(list[0]) ||
      (isRecord(list[0]) && !Array.isArray(list[0]) && !isSetLike(list[0])))
  ) {
    const innerRec = isMapLike(list[0]) ? Object.fromEntries(list[0]) : list[0];
    mergeExecuteOptionsRecord(innerRec, stmts, result);
    return;
  }
  stmts.push(...flattenTxStatementItems(list));
}

export function normalizeTransactionExecuteArgs(
  args: unknown[],
): Record<string, unknown> {
  const stmts: unknown[] = [];
  const result: Record<string, unknown> = { statements: stmts };
  const hasAnyValidSource = args.some((a) => hasStatementSourceInArg(a));

  for (let i = 0; i < args.length; i++) {
    const rawArg = args[i];
    if (hasNonPlainTxValue(rawArg)) {
      stmts.push(rawArg);
      continue;
    }
    const a = isMapLike(rawArg) ? Object.fromEntries(rawArg) : rawArg;
    if (a === undefined || a === null) continue;
    if (isTxBoolLiteral(a)) {
      result["rollbackOnError"] ??= a;
      continue;
    }
    if (Array.isArray(a) || isSetLike(a)) {
      const list = Array.isArray(a) ? (a as unknown[]) : Array.from(a);
      processTxCollectionArg(list, stmts, result, hasAnyValidSource);
      continue;
    }
    if (isRecord(a)) {
      mergeExecuteOptionsRecord(a, stmts, result);
      continue;
    }
    if (typeof a === "string") {
      if (isBlankTxStr(a) && hasAnyValidSource) continue;
      stmts.push(...flattenTxStatementItems([a]));
      continue;
    }
    if (i === args.length - 1 && stmts.length > 0 && result["rollbackOnError"] === undefined) {
      result["rollbackOnError"] = a;
    } else {
      stmts.push(a);
    }
  }

  if (stmts.length === 0 && args.length > 0 && args.every((a) => a === null)) {
    result["statements"] = null;
  }
  return result;
}

function mergeExecuteOptionsRecord(
  rec: Record<string, unknown>,
  stmts: unknown[],
  result: Record<string, unknown>,
): void {
  let matchedStmtKey = false;
  for (const k of STMT_OPTION_KEYS) {
    if (!hasNonEmptyTxStatements(rec[k])) continue;
    const v = rec[k];
    const list = Array.isArray(v) ? (v as unknown[]) : isSetLike(v) ? Array.from(v) : [v];
    stmts.push(...flattenTxStatementItems(list));
    matchedStmtKey = true;
    break;
  }
  if (!matchedStmtKey) {
    for (const k of STMT_OPTION_KEYS) {
      const v = rec[k];
      if (v === undefined || v === null) continue;
      if (typeof v === "string" || Array.isArray(v) || isSetLike(v)) {
        const list = Array.isArray(v) ? (v as unknown[]) : isSetLike(v) ? Array.from(v) : [v];
        stmts.push(...flattenTxStatementItems(list));
      } else {
        result["statements"] = v;
      }
      break;
    }
  }

  for (const [k, v] of Object.entries(rec)) {
    const camelKey =
      k === "__proto__"
        ? "__proto__"
        : k.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (STMT_OPTION_KEYS.has(k) || STMT_OPTION_KEYS.has(camelKey)) continue;
    if (RB_OPTION_KEYS.has(k) || RB_OPTION_KEYS.has(camelKey)) {
      if (
        v !== undefined && v !== null && !isBlankTxStr(v) &&
        (result["rollbackOnError"] === undefined ||
          result["rollbackOnError"] === null ||
          isBlankTxStr(result["rollbackOnError"]))
      ) {
        result["rollbackOnError"] = v;
      } else if (result["rollbackOnError"] === undefined && v !== undefined) {
        result["rollbackOnError"] = v;
      }
      continue;
    }
    defineTxMergedProperty(result, camelKey, v);
  }
}

export function normalizeSingleArgTransactionExecute(
  arg: unknown,
): Record<string, unknown> | undefined {
  if (hasNonPlainTxValue(arg)) {
    if (
      isRecord(arg) &&
      !Array.isArray(arg) &&
      !isMapLike(arg) &&
      !isSetLike(arg)
    ) {
      return arg;
    }
    return { statements: arg };
  }
  if (
    isRecord(arg) &&
    !Array.isArray(arg) &&
    !isMapLike(arg) &&
    !isSetLike(arg) &&
    Object.hasOwn(arg, "__proto__")
  ) {
    return arg;
  }
  if (isMapLike(arg)) {
    const rec = Object.fromEntries(arg);
    const stmts: unknown[] = [];
    const result: Record<string, unknown> = { statements: stmts };
    mergeExecuteOptionsRecord(rec, stmts, result);
    return result;
  }
  if (Array.isArray(arg) || isSetLike(arg)) {
    const list = Array.isArray(arg) ? (arg as unknown[]) : Array.from(arg);
    if (list.length === 0) {
      return { statements: [] };
    }
    if (list.length === 1) {
      const first = list[0];
      if (first === undefined || first === null) {
        return { statements: [] };
      }
      if (
        isMapLike(first) ||
        Array.isArray(first) ||
        isSetLike(first)
      ) {
        return normalizeSingleArgTransactionExecute(first);
      }
      if (isRecord(first)) {
        const stmts: unknown[] = [];
        const result: Record<string, unknown> = { statements: stmts };
        mergeExecuteOptionsRecord(first, stmts, result);
        return result;
      }
      return { statements: flattenTxStatementItems(list) };
    }
    const isTuple = list.some(
      (item) =>
        item === null ||
        item === undefined ||
        Array.isArray(item) ||
        isSetLike(item) ||
        isMapLike(item) ||
        isRecord(item) ||
        isTxBoolLiteral(item),
    );
    if (isTuple) {
      return normalizeTransactionExecuteArgs(list);
    }
    return { statements: flattenTxStatementItems(list) };
  }
  return undefined;
}
