import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import {
  FORBIDDEN_SPATIAL_OWN_KEYS,
  INVALID_SPATIAL_DIRECT_INPUT,
} from "./query-analysis-direct-preprocess.js";

export const isSetLike = (val: unknown): val is object & Iterable<unknown> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Set || Object.prototype.toString.call(val) === "[object Set]");

export const isMapLike = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  typeof val === "object" &&
  val !== null &&
  (val instanceof Map || Object.prototype.toString.call(val) === "[object Map]");

export const hasForbiddenOwnKeysOrSymbols = (val: object): boolean =>
  Object.getOwnPropertySymbols(val).length > 0 ||
  Object.getOwnPropertyNames(val).some((k) => FORBIDDEN_SPATIAL_OWN_KEYS.has(k));

export function convertCleanMapToPlainRecord(
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol {
  if (
    hasExtraContainerProperties(mapVal, false) ||
    hasForbiddenOwnKeysOrSymbols(mapVal)
  ) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (
      typeof k !== "string" ||
      k === "" ||
      FORBIDDEN_SPATIAL_OWN_KEYS.has(k)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    Object.defineProperty(out, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

export function unwrapCreateTableInputCandidate(val: unknown): unknown {
  let candidate: unknown = val;
  if (isSetLike(candidate)) {
    if (
      hasExtraContainerProperties(candidate, false) ||
      hasForbiddenOwnKeysOrSymbols(candidate)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    const items = Array.from(candidate);
    if (
      items.length !== 1 ||
      typeof items[0] !== "object" ||
      items[0] === null ||
      Array.isArray(items[0]) ||
      isSetLike(items[0])
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    candidate = items[0];
  } else if (Array.isArray(candidate)) {
    if (
      hasExtraContainerProperties(candidate, true) ||
      hasForbiddenOwnKeysOrSymbols(candidate)
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    if (
      candidate.length !== 1 ||
      typeof candidate[0] !== "object" ||
      candidate[0] === null ||
      Array.isArray(candidate[0]) ||
      isSetLike(candidate[0])
    ) {
      return INVALID_SPATIAL_DIRECT_INPUT;
    }
    candidate = candidate[0];
  }
  return candidate;
}

export function extractCreateTableBaseRecord(
  candidate: unknown,
): Record<string, unknown> | symbol {
  if (typeof candidate !== "object" || candidate === null) {
    return INVALID_SPATIAL_DIRECT_INPUT;
  }
  if (isMapLike(candidate)) {
    const converted = convertCleanMapToPlainRecord(candidate);
    return isRecord(converted) ? converted : INVALID_SPATIAL_DIRECT_INPUT;
  }
  if (isPlainZeroArgObject(candidate) && isRecord(candidate)) {
    return hasForbiddenOwnKeysOrSymbols(candidate)
      ? INVALID_SPATIAL_DIRECT_INPUT
      : candidate;
  }
  return INVALID_SPATIAL_DIRECT_INPUT;
}

export function normalizeCreateSchemaPostResolution(
  aliased: Record<string, unknown>,
  rawSchema: unknown,
): void {
  if (typeof rawSchema === "string") {
    const trimmedSchema = rawSchema.trim();
    if (trimmedSchema === "") {
      aliased["schema"] = "";
    } else {
      const cleanSchema = trimmedSchema
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
      if (cleanSchema.toLowerCase() === "main") {
        if (
          typeof aliased["tableName"] === "string" &&
          aliased["tableName"].trim() !== "" &&
          !aliased["tableName"].includes(".")
        ) {
          aliased["tableName"] = `${cleanSchema}.${aliased["tableName"].trim()}`;
        }
        Reflect.deleteProperty(aliased, "schema");
      } else {
        aliased["schema"] = trimmedSchema;
      }
    }
  } else if (rawSchema === null || rawSchema === undefined) {
    Reflect.deleteProperty(aliased, "schema");
  }

  if (aliased["tableName"] === null || aliased["tableName"] === undefined) {
    Reflect.deleteProperty(aliased, "tableName");
  }
}
