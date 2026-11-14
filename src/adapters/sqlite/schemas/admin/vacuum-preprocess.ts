import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
} from "../../../../codemode/normalization/primitives.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { resolveAliasesMoved } from "../../types.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
} from "./integrity-optimize-preprocess.js";

const VACUUM_SCHEMA_ALIASES = {
  database: "schema",
  alias: "schema",
  db: "schema",
} as const;

const VACUUM_OPTIONAL_KEYS = [
  "schema",
  "database",
  "alias",
  "db",
  "analyze",
] as const;

export const vacuumSchemaField = z.preprocess(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
);

export const VacuumAnalyzeField = z.preprocess(
  coerceOptimizeBoolean,
  z.boolean().optional().default(true),
);

const isSafeScalarOrCollection = (val: unknown): boolean =>
  typeof val !== "object" ||
  val === null ||
  Array.isArray(val) ||
  isSetValue(val);

const unwrapVacuumContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const listVal = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    if (listVal.length === 0) {
      return {};
    }
    if (listVal.length === 1) {
      const first = listVal[0];
      if (isPlainZeroArgObject(first)) {
        return copySafePlainRecord(first);
      }
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      return typeof coerceOptimizeBoolean(first) === "boolean"
        ? { analyze: first }
        : { schema: first };
    }
    if (listVal.length === 2) {
      const [first, second] = listVal;
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      const isBoolFirst = typeof coerceOptimizeBoolean(first) === "boolean";
      if (isPlainZeroArgObject(second)) {
        const safeSecond = copySafePlainRecord(second);
        if (typeof safeSecond === "symbol") {
          return safeSecond;
        }
        return isBoolFirst
          ? { analyze: first, ...safeSecond }
          : { schema: first, ...safeSecond };
      }
      if (!isSafeScalarOrCollection(second)) {
        return INVALID_ADMIN_INPUT;
      }
      return isBoolFirst
        ? { analyze: first, schema: second }
        : { schema: first, analyze: second };
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

/** Normalize positional/container inputs, nullish fields, and blank schema aliases for `sqlite_vacuum`. */
export const preprocessVacuumInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  const candidate = unwrapVacuumContainer(rawVal);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const clean = omitNullAndUndefinedKeys(candidate, VACUUM_OPTIONAL_KEYS);
  if (!isRecord(clean)) {
    return clean;
  }
  const stripped = stripBlankAliasGroups(clean, [ADMIN_SCH_KEYS]);
  return resolveAliasesMoved(stripped, VACUUM_SCHEMA_ALIASES);
};
