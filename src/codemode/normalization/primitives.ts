/**
 * db-mcp - Code Mode Normalization Primitives
 *
 * Shared guards, condition/whereClause polymorphism, and method alias defaults.
 */

import {
  applyConditionPolymorphism,
  isBinaryOrDateValue,
  isSetOrMap,
} from "../../utils/conditions-polymorphism.js";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../utils/type-guards.js";

export {
  applyConditionPolymorphism,
  hasExtraContainerProperties,
  isBinaryOrDateValue,
  isPlainZeroArgObject,
  isSetOrMap,
};

export function isMapLikeValue(
  val: unknown,
): val is ReadonlyMap<unknown, unknown> {
  return (
    val !== null &&
    typeof val === "object" &&
    (val instanceof Map ||
      Object.prototype.toString.call(val) === "[object Map]")
  );
}

export function isSetLikeValue(val: unknown): val is ReadonlySet<unknown> {
  return (
    val !== null &&
    typeof val === "object" &&
    (val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]")
  );
}

export function isUnknownArray(val: unknown): val is unknown[] {
  return Array.isArray(val);
}

export function isStringArray(val: unknown): val is string[] {
  return (
    Array.isArray(val) && val.every((item) => typeof item === "string")
  );
}

export function isNonBufferTypedArray(
  val: unknown,
): val is ArrayLike<number | bigint> & ArrayBufferView {
  return (
    ArrayBuffer.isView(val) &&
    !(val instanceof DataView) &&
    !(typeof Buffer !== "undefined" && Buffer.isBuffer(val))
  );
}

export function mapToRecord(
  map: ReadonlyMap<unknown, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of map) {
    Object.defineProperty(out, typeof k === "symbol" ? k : String(k), {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function toStringArrayFromSetOrArray(val: unknown): string[] | undefined {
  if (isStringArray(val)) return val;
  if (!isSetLikeValue(val)) return undefined;
  const arr = Array.from(val);
  const strings: string[] = [];
  for (const item of arr) {
    if (typeof item !== "string") return undefined;
    strings.push(item);
  }
  return strings;
}

const ZERO_ARG_METHODS = new Set([
  "activeLocks",
  "locks",
  "status",
  "state",
  "transactionStatus",
  "commit",
  "transactionCommit",
  "abort",
  "transactionRollback",
]);

const ZERO_ARG_SCOPED_KEYS = new Set([
  "monitoring.activeLocks",
  "monitoring.locks",
  "transactions.status",
  "transactions.state",
  "transactions.transactionStatus",
  "transactions.commit",
  "transactions.transactionCommit",
  "transactions.rollback",
  "transactions.abort",
  "transactions.transactionRollback",
]);

export function isZeroArgMethod(
  methodName: string,
  scopedKey?: string,
  groupName?: string,
): boolean {
  if (
    ZERO_ARG_METHODS.has(methodName) ||
    (scopedKey !== undefined && ZERO_ARG_SCOPED_KEYS.has(scopedKey))
  ) {
    return groupName !== "migration";
  }
  if (methodName === "rollback") {
    return groupName !== "migration" && scopedKey !== "migration.rollback";
  }
  return false;
}

const isMapOrCrossRealmMap = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

const isSetOrCrossRealmSet = (
  val: unknown,
): val is object & Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

const defineMergedProperty = (
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void => {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

export function mergeZeroArgOptions(
  args: unknown[],
): Record<string, unknown> | undefined {
  const merged: Record<string, unknown> = {};
  for (const a of args) {
    if (a === undefined || a === null) {
      continue;
    }
    if (isPlainZeroArgObject(a)) {
      if (Object.getOwnPropertySymbols(a).length > 0) {
        return undefined;
      }
      for (const [k, v] of Object.entries(a)) {
        defineMergedProperty(merged, k, v);
      }
      continue;
    }
    if (isMapOrCrossRealmMap(a)) {
      if (hasExtraContainerProperties(a, false)) {
        return undefined;
      }
      for (const [k, v] of a) {
        if (typeof k === "symbol" || (typeof k === "object" && k !== null)) {
          return undefined;
        }
        defineMergedProperty(merged, String(k), v);
      }
      continue;
    }
    if (isSetOrCrossRealmSet(a)) {
      if (hasExtraContainerProperties(a, false) || Array.from(a).length > 0) {
        return undefined;
      }
      continue;
    }
    if (Array.isArray(a)) {
      if (hasExtraContainerProperties(a, true) || a.length > 0) {
        return undefined;
      }
      continue;
    }
    return undefined;
  }
  return merged;
}

/** Detect dirty Map containers passed to migration, geo, or vector Code Mode methods. */
export function isDirtyMigrationMap(
  groupName: string | undefined,
  mapVal: unknown,
): boolean {
  if (
    (groupName !== "migration" && groupName !== "geo" && groupName !== "vector") ||
    !isMapLikeValue(mapVal)
  ) {
    return false;
  }
  if (
    hasExtraContainerProperties(mapVal, false) ||
    Object.getOwnPropertySymbols(mapVal).length > 0
  ) {
    return true;
  }
  for (const [k, v] of mapVal) {
    if (
      typeof k === "symbol" ||
      typeof k === "function" ||
      (typeof k === "object" && k !== null) ||
      (typeof k === "string" &&
        ["__proto__", "constructor", "prototype"].includes(k)) ||
      typeof v === "symbol" ||
      typeof v === "function"
    ) {
      return true;
    }
  }
  return false;
}

/** Detect symbol, non-plain prototype, or forbidden prototype own keys on migration, geo, or vector objects. */
export function hasDirtyMigrationObjectKeys(
  groupName: string | undefined,
  obj: object,
): boolean {
  if (groupName !== "migration" && groupName !== "geo" && groupName !== "vector") {
    return false;
  }
  return (
    Object.getOwnPropertySymbols(obj).length > 0 ||
    ((groupName === "geo" || groupName === "vector") && !isPlainZeroArgObject(obj)) ||
    ["__proto__", "constructor", "prototype"].some((k) =>
      Object.hasOwn(obj, k),
    )
  );
}

/** Normalize a single argument passed to a zero-arg Code Mode method without unwrapping non-plain prototypes. */
export function normalizeZeroArgSingle(
  arg: unknown,
): Record<string, unknown> | undefined {
  if (Array.isArray(arg)) {
    if (hasExtraContainerProperties(arg, true)) {
      return undefined;
    }
    return mergeZeroArgOptions(arg);
  }
  return mergeZeroArgOptions([arg]);
}

const CASE_MODE_KEYS = [
  "mode",
  "caseMode",
  "case",
  "type",
  "operation",
  "action",
  "format",
  "to",
  "direction",
] as const;

const isOrderDirString = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:(?:asc|desc)(?:\s+nulls\s+(?:first|last))?|nulls\s+(?:first|last))$/i.test(
    v
      .trim()
      .replace(/^["'`]|["'`]$/g, "")
      .trim(),
  );

const hasAllEmptyCaseModeKeys = (target: Record<string, unknown>): boolean =>
  CASE_MODE_KEYS.every(
    (k) =>
      target[k] === undefined ||
      target[k] === null ||
      (typeof target[k] === "string" && target[k].trim() === ""),
  );

export function applyMethodAliasDefaults(
  methodName: string,
  target: Record<string, unknown>,
): void {
  if (
    (methodName === "lead" ||
      methodName === "windowLead" ||
      methodName === "lag" ||
      methodName === "windowLag" ||
      methodName === "lagLead" ||
      methodName === "windowLagLead") &&
    isOrderDirString(target["direction"])
  ) {
    target["orderDirection"] ??= target["direction"];
    delete target["direction"];
  }
  const hasDirectionKey =
    target["direction"] !== undefined ||
    target["operation"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    (target["dir"] !== undefined && !isOrderDirString(target["dir"]));
  const hasRankTypeKey =
    target["rankType"] !== undefined ||
    target["type"] !== undefined ||
    target["method"] !== undefined ||
    target["function"] !== undefined ||
    target["rankFunction"] !== undefined ||
    target["func"] !== undefined ||
    target["mode"] !== undefined ||
    target["rank"] !== undefined;

  if ((methodName === "lead" || methodName === "windowLead") && !hasDirectionKey) {
    target["direction"] = "lead";
  } else if ((methodName === "lag" || methodName === "windowLag") && !hasDirectionKey) {
    target["direction"] = "lag";
  } else if (
    (methodName === "denseRank" || methodName === "windowDenseRank") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "dense_rank";
  } else if (
    (methodName === "percentRank" || methodName === "windowPercentRank") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "percent_rank";
  } else if (
    (methodName === "cumeDist" || methodName === "windowCumeDist") &&
    !hasRankTypeKey
  ) {
    target["rankType"] = "cume_dist";
  } else if (
    (methodName === "upper" || methodName === "uppercase" || methodName === "toUpper" || methodName === "toUpperCase") &&
    hasAllEmptyCaseModeKeys(target)
  ) {
    target["mode"] = "upper";
  } else if (
    (methodName === "lower" || methodName === "lowercase" || methodName === "toLower" || methodName === "toLowerCase") &&
    hasAllEmptyCaseModeKeys(target)
  ) {
    target["mode"] = "lower";
  }
}
