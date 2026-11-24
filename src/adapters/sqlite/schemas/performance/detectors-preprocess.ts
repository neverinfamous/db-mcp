/**
 * Direct MCP & Code Mode Input Preprocessors for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`
 *
 * Cycle-free companion module (imports only `utils/type-guards.js`) so
 * `schemas/performance/detectors.ts` avoids circular ESM imports
 * with `tools/` or `codemode/`.
 */

import { isPlainZeroArgObject, isRecord } from "../../../../utils/type-guards.js";
import { isMapLike, isSetLike } from "../schema-container-guards.js";
import {
  FORBIDDEN_RISK_OWN_KEYS,
  INVALID_RISK_DIRECT_INPUT,
  defineCleanRiskProperty as defineCleanProperty,
  hasDeepDirtyRiskValue,
  preprocessDetectRiskDirectInput,
} from "./detectors-dirty-helpers.js";

export { INVALID_RISK_DIRECT_INPUT, preprocessDetectRiskDirectInput };

/** Sentinel emitted when Code Mode preprocessing rejects non-plain objects, cycles, or dirty containers. */
export const INVALID_RISK_CODE_MODE_INPUT = Symbol.for(
  "db-mcp.invalid-risk-code-mode-input",
);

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

const splitRiskPositionalItems = (
  arr: unknown[],
): { mergedOpts: Record<string, unknown>; posItems: unknown[] } => {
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
  return { mergedOpts, posItems };
};

const mapRiskPositionalArgs = (
  posItems: unknown[],
  mergedOpts: Record<string, unknown>,
): Record<string, unknown> => {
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
  return out;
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
  const { mergedOpts, posItems } = splitRiskPositionalItems(arr);
  return unwrapRiskDetectorInternal(mapRiskPositionalArgs(posItems, mergedOpts), seen);
};

const tryUnwrapRiskJsonString = (
  trimmed: string,
  seen: WeakSet<object>,
): unknown => {
  if (
    !(trimmed.startsWith("{") && trimmed.endsWith("}")) &&
    !(trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (hasDeepDirtyRiskValue(parsed, true)) {
      return INVALID_RISK_CODE_MODE_INPUT;
    }
    if (
      Array.isArray(parsed) ||
      (typeof parsed === "object" && parsed !== null)
    ) {
      return unwrapRiskDetectorInternal(parsed, seen);
    }
  } catch {
    // Leave as string
  }
  return undefined;
};

const normalizeRiskPlainObject = (
  raw: Record<string, unknown>,
  seen: WeakSet<object>,
): unknown => {
  if (Object.keys(raw).length === 1 && typeof raw["limit"] === "string") {
    const unwrappedLimit = tryUnwrapRiskJsonString(raw["limit"].trim(), seen);
    if (unwrappedLimit !== undefined) return unwrappedLimit;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    const camelKey = k.replace(/_([a-z])/g, (_, letter: string) =>
      letter.toUpperCase(),
    );
    if (FORBIDDEN_RISK_OWN_KEYS.has(camelKey)) {
      return INVALID_RISK_CODE_MODE_INPUT;
    }
    if (!Object.hasOwn(out, camelKey) || k === camelKey) {
      defineCleanProperty(out, camelKey, v);
    }
  }
  const isEmptyVal = (v: unknown): boolean =>
    v === undefined ||
    v === null ||
    (typeof v === "string" && unquoteRiskStr(v) === "") ||
    (Array.isArray(v) && v.length === 0) ||
    (isSetLike(v) && Array.from(v).length === 0);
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
  if (isEmptyVal(out["includeZeroRisk"]) && !isEmptyVal(out["includeZero"])) {
    defineCleanProperty(out, "includeZeroRisk", out["includeZero"]);
  }
  return out;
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
      return normalizeRiskPlainObject(val, seen);
    } finally {
      seen.delete(val);
    }
  }
  if (typeof val === "string") {
    const parsedJson = tryUnwrapRiskJsonString(val.trim(), seen);
    if (parsedJson !== undefined) return parsedJson;
    return isRiskBoolStr(val) ? { includeZeroRisk: val } : { limit: val };
  }
  return val;
};

/**
 * Code Mode preprocessor for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`.
 * Rejects cycles, non-plain prototypes, Symbol keys, own `__proto__`/`constructor`/`prototype`,
 * sparse arrays, non-finite numbers, and dirty/spoofed containers while unwrapping `Map`, `Set`,
 * `Array`, JSON strings, and `snake_case` aliases.
 */
export const unwrapRiskDetectorInput = (val: unknown): unknown => {
  if (hasDeepDirtyRiskValue(val, true)) {
    return INVALID_RISK_CODE_MODE_INPUT;
  }
  return unwrapRiskDetectorInternal(val, new WeakSet());
};
