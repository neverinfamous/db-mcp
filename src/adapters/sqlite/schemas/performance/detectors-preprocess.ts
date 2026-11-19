/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/performance/detectors.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";

/** Sentinel emitted when Direct MCP preprocessing rejects non-plain objects or dirty values. */
export const INVALID_RISK_DIRECT_INPUT = Symbol.for(
  "db-mcp.invalid-risk-direct-input",
);

/** Sentinel emitted when Code Mode preprocessing rejects non-plain objects, cycles, or dirty containers. */
export const INVALID_RISK_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-risk-code-mode-input",
);

const FORBIDDEN_RISK_OWN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const DIRECT_RISK_DOC_KEYS = new Set<string>([
  "limit",
  "maxTables",
  "maxResults",
  "maxRows",
  "excludeSystemTables",
  "excludeSystem",
  "includeSystemTables",
  "includeSystem",
  "includeZeroRisk",
  "includeZero",
]);

const hasForbiddenRiskOwnKeys = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((key) =>
    FORBIDDEN_RISK_OWN_KEYS.has(key),
  );

const defineCleanProperty = (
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

const isIterableObject = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" && val !== null && Symbol.iterator in val;

const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set ||
  (isIterableObject(val) &&
    Object.prototype.toString.call(val) === "[object Set]");

const isMapLike = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Map ||
  (isIterableObject(val) &&
    Object.prototype.toString.call(val) === "[object Map]");

const hasDeepDirtyDirectValue = (
  val: unknown,
  seen: WeakSet<object> = new WeakSet(),
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return (
      typeof val === "symbol" ||
      typeof val === "function" ||
      typeof val === "bigint" ||
      (typeof val === "number" && !Number.isFinite(val))
    );
  }
  if (seen.has(val) || hasForbiddenRiskOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDeepDirtyDirectValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    const dirty = Object.entries(val).some(
      ([k, v]) =>
        FORBIDDEN_RISK_OWN_KEYS.has(k) || hasDeepDirtyDirectValue(v, seen),
    );
    seen.delete(val);
    return dirty;
  }
  return true;
};

/**
 * Direct MCP preprocessor for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`.
 * Rejects non-plain objects, containers, Symbols, own `__proto__`/`constructor`/`prototype`,
 * BigInt, functions, and non-finite numbers, while omitting `null` on documented optional
 * fields and resolving documented aliases only when canonical keys are `undefined`.
 */
export const preprocessDetectRiskDirectInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    !isRecord(rawVal) ||
    hasForbiddenRiskOwnKeys(rawVal)
  ) {
    return INVALID_RISK_DIRECT_INPUT;
  }
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawVal)) {
    if (
      FORBIDDEN_RISK_OWN_KEYS.has(k) ||
      typeof v === "symbol" ||
      typeof v === "function" ||
      typeof v === "bigint"
    ) {
      return INVALID_RISK_DIRECT_INPUT;
    }
    if (DIRECT_RISK_DOC_KEYS.has(k)) {
      if (v === null || v === undefined) {
        continue;
      }
      if (typeof v === "number" && !Number.isFinite(v)) {
        return INVALID_RISK_DIRECT_INPUT;
      }
      defineCleanProperty(clean, k, v);
      continue;
    }
    if (typeof v === "object" && v !== null && hasDeepDirtyDirectValue(v)) {
      return INVALID_RISK_DIRECT_INPUT;
    }
    defineCleanProperty(clean, k, v);
  }
  if (clean["limit"] === undefined) {
    const aliasLimit =
      clean["maxTables"] ?? clean["maxResults"] ?? clean["maxRows"];
    if (aliasLimit !== undefined) {
      defineCleanProperty(clean, "limit", aliasLimit);
    }
  }
  if (
    clean["includeZeroRisk"] === undefined &&
    clean["includeZero"] !== undefined
  ) {
    defineCleanProperty(clean, "includeZeroRisk", clean["includeZero"]);
  }
  return clean;
};

const hasDeepDirtyCodeModeValue = (
  val: unknown,
  seen: WeakSet<object> = new WeakSet(),
): boolean => {
  if (val === null || val === undefined) {
    return false;
  }
  if (typeof val !== "object") {
    return typeof val === "symbol" || typeof val === "function";
  }
  if (seen.has(val) || hasForbiddenRiskOwnKeys(val)) {
    return true;
  }
  if (Array.isArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return true;
    }
    seen.add(val);
    const dirty = val.some((item) => hasDeepDirtyCodeModeValue(item, seen));
    seen.delete(val);
    return dirty;
  }
  if (isSetLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const item of val) {
      if (hasDeepDirtyCodeModeValue(item, seen)) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isMapLike(val)) {
    if (hasExtraContainerProperties(val, false)) {
      return true;
    }
    seen.add(val);
    for (const entry of val) {
      if (!Array.isArray(entry) || entry.length !== 2) {
        seen.delete(val);
        return true;
      }
      const k: unknown = entry[0];
      const v: unknown = entry[1];
      if (
        typeof k !== "string" ||
        FORBIDDEN_RISK_OWN_KEYS.has(k) ||
        hasDeepDirtyCodeModeValue(v, seen)
      ) {
        seen.delete(val);
        return true;
      }
    }
    seen.delete(val);
    return false;
  }
  if (isPlainZeroArgObject(val) && isRecord(val)) {
    seen.add(val);
    const dirty = Object.entries(val).some(
      ([k, v]) =>
        FORBIDDEN_RISK_OWN_KEYS.has(k) || hasDeepDirtyCodeModeValue(v, seen),
    );
    seen.delete(val);
    return dirty;
  }
  return true;
};

const extractCleanMapRecord = (mapVal: object & Iterable<unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const entry of mapVal) {
    if (!Array.isArray(entry) || entry.length < 2) {
      continue;
    }
    const rawKey: unknown = entry[0];
    const val: unknown = entry[1];
    if (typeof rawKey === "string" && !FORBIDDEN_RISK_OWN_KEYS.has(rawKey)) {
      defineCleanProperty(out, rawKey, val);
    }
  }
  return out;
};

const unquoteRiskStr = (v: unknown): string =>
  typeof v === "string"
    ? v
        .trim()
        .replace(/^([`"'])(.*)\1$/, "$2")
        .trim()
    : "";

const isRiskBoolStr = (v: unknown): boolean =>
  typeof v === "boolean" ||
  (typeof v === "string" &&
    ["true", "false", "yes", "no", "on", "off"].includes(
      unquoteRiskStr(v).toLowerCase(),
    ));

const isRiskNumArg = (v: unknown): boolean => {
  if (typeof v === "number" || typeof v === "bigint") return true;
  const u = unquoteRiskStr(v);
  return u !== "" && !isRiskBoolStr(v) && /^-?\d+$/.test(u);
};

const unwrapRiskPositionalArray = (
  arr: unknown[],
  seen: WeakSet<object>,
): unknown => {
  if (arr.length === 0) return {};
  if (arr.length === 1) {
    const first = arr[0];
    if (first === null || first === undefined) return {};
    if (typeof first === "object" || typeof first === "string") {
      return unwrapRiskDetectorInternal(first, seen);
    }
    return typeof first === "boolean"
      ? { includeZeroRisk: first }
      : { limit: first };
  }
  const mergedOpts: Record<string, unknown> = {};
  const posItems: unknown[] = [];
  for (let item of arr) {
    if (isSetLike(item)) {
      const sArr = Array.from(item);
      if (sArr.length === 1) item = sArr[0];
    } else if (Array.isArray(item) && item.length === 1) {
      item = item[0];
    }
    if (isMapLike(item)) {
      Object.assign(mergedOpts, extractCleanMapRecord(item));
    } else if (isPlainZeroArgObject(item) && isRecord(item)) {
      for (const [k, v] of Object.entries(item)) {
        if (!FORBIDDEN_RISK_OWN_KEYS.has(k)) {
          defineCleanProperty(mergedOpts, k, v);
        }
      }
    } else {
      posItems.push(item);
    }
  }
  const boolKeys = ["includeZeroRisk", "excludeSystemTables"];
  const defaultRest = ["limit", "includeZeroRisk", "excludeSystemTables"];
  const dynamicMapping: string[] = [];
  const isZero = (v: unknown): boolean =>
    v === 0 || v === 0n || unquoteRiskStr(v) === "0";
  const isZeroOrOne = (v: unknown): boolean =>
    isZero(v) || v === 1 || v === 1n || unquoteRiskStr(v) === "1";
  const hasNonBoolNum = posItems.some(
    (a) => isRiskNumArg(a) && !isZeroOrOne(a),
  );
  const hasPositiveNum = posItems.some((a) => isRiskNumArg(a) && !isZero(a));
  for (let i = 0; i < posItems.length; i++) {
    const arg = posItems[i];
    const treatNumericAsBool =
      isZeroOrOne(arg) &&
      (dynamicMapping.includes("limit") ||
        hasNonBoolNum ||
        (isZero(arg) && hasPositiveNum));
    if (
      isRiskNumArg(arg) &&
      !treatNumericAsBool &&
      !dynamicMapping.includes("limit")
    ) {
      dynamicMapping.push("limit");
    } else if (isRiskBoolStr(arg) || treatNumericAsBool) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      dynamicMapping.push(
        nextBool ??
          defaultRest.find((k) => !dynamicMapping.includes(k)) ??
          "limit",
      );
    } else if (
      (arg === undefined || arg === null) &&
      !dynamicMapping.includes("limit") &&
      posItems.slice(i + 1).some(isRiskNumArg)
    ) {
      const nextBool = boolKeys.find((k) => !dynamicMapping.includes(k));
      dynamicMapping.push(nextBool ?? "limit");
    } else {
      dynamicMapping.push(
        defaultRest.find((k) => !dynamicMapping.includes(k)) ?? "limit",
      );
    }
  }
  const out: Record<string, unknown> = { ...mergedOpts };
  for (let i = 0; i < posItems.length && i < dynamicMapping.length; i++) {
    const k = dynamicMapping[i];
    if (k !== undefined && posItems[i] !== undefined) {
      defineCleanProperty(out, k, posItems[i]);
    }
  }
  return unwrapRiskDetectorInternal(out, seen);
};

const unwrapRiskDetectorInternal = (
  val: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (val === null || val === undefined) return {};
  if (typeof val === "object") {
    if (seen.has(val)) {
      return INVALID_RISK_CODE_MODE_INPUT;
    }
    seen.add(val);
    try {
      if (isMapLike(val)) {
        return unwrapRiskDetectorInternal(extractCleanMapRecord(val), seen);
      }
      if (isSetLike(val)) {
        return unwrapRiskPositionalArray(Array.from(val), seen);
      }
      if (Array.isArray(val)) {
        return unwrapRiskPositionalArray(val, seen);
      }
      if (!isPlainZeroArgObject(val) || !isRecord(val)) {
        return INVALID_RISK_CODE_MODE_INPUT;
      }
      const raw = val;
      if (Object.keys(raw).length === 1 && typeof raw["limit"] === "string") {
        const trimmedLimit = raw["limit"].trim();
        if (
          (trimmedLimit.startsWith("{") && trimmedLimit.endsWith("}")) ||
          (trimmedLimit.startsWith("[") && trimmedLimit.endsWith("]"))
        ) {
          try {
            const parsed: unknown = JSON.parse(trimmedLimit);
            if (hasDeepDirtyCodeModeValue(parsed)) {
              return INVALID_RISK_CODE_MODE_INPUT;
            }
            if (
              Array.isArray(parsed) ||
              (typeof parsed === "object" && parsed !== null)
            ) {
              return unwrapRiskDetectorInternal(parsed, seen);
            }
          } catch {
            // Leave as string so Zod reports validation error
          }
        }
      }
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(raw)) {
        const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        if (FORBIDDEN_RISK_OWN_KEYS.has(camelKey)) {
          return INVALID_RISK_CODE_MODE_INPUT;
        }
        if (out[camelKey] === undefined || k === camelKey) {
          defineCleanProperty(out, camelKey, v);
        }
      }
      const isEmptyVal = (v: unknown): boolean =>
        v === undefined ||
        v === null ||
        (typeof v === "string" && unquoteRiskStr(v) === "");
      if (isEmptyVal(out["limit"])) {
        const fallbackLimit = [
          out["maxTables"],
          out["maxResults"],
          out["maxRows"],
        ].find((v) => !isEmptyVal(v));
        if (fallbackLimit !== undefined) {
          defineCleanProperty(out, "limit", fallbackLimit);
        }
      }
      if (isEmptyVal(out["includeZeroRisk"])) {
        if (!isEmptyVal(out["includeZero"])) {
          defineCleanProperty(out, "includeZeroRisk", out["includeZero"]);
        }
      }
      return out;
    } finally {
      seen.delete(val);
    }
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    ) {
      try {
        const parsed: unknown = JSON.parse(trimmed);
        if (hasDeepDirtyCodeModeValue(parsed)) {
          return INVALID_RISK_CODE_MODE_INPUT;
        }
        if (
          Array.isArray(parsed) ||
          (typeof parsed === "object" && parsed !== null)
        ) {
          return unwrapRiskDetectorInternal(parsed, seen);
        }
      } catch {
        // Fall through
      }
    }
    return isRiskBoolStr(val) ? { includeZeroRisk: val } : { limit: val };
  }
  return val;
};

/**
 * Code Mode preprocessor for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`.
 * Rejects cycles, non-plain prototypes, Symbol keys, own `__proto__`/`constructor`/`prototype`,
 * and dirty containers while unwrapping `Map`, `Set`, `Array`, JSON strings, and `snake_case` aliases.
 */
export const unwrapRiskDetectorInput = (val: unknown): unknown => {
  if (hasDeepDirtyCodeModeValue(val)) {
    return INVALID_RISK_CODE_MODE_INPUT;
  }
  return unwrapRiskDetectorInternal(val, new WeakSet());
};
