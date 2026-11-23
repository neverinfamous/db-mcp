import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
} from "./integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "./pragma-preprocess.js";

export const VACUUM_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
  {
    canonicalKey: "schema",
    aliasKeys: ["database", "alias", "db"],
    label: "schema",
  },
];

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

export const vacuumSchemaField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

export const VacuumAnalyzeField = buildValidatedPreprocessSchema(
  coerceOptimizeBoolean,
  INVALID_ADMIN_INPUT,
  z.boolean().optional().default(true),
  "Invalid analyze value: expected a boolean",
).default(true);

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
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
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
        if (isBoolFirst) {
          const secondAnalyze = safeSecond["analyze"];
          if (secondAnalyze !== undefined && secondAnalyze !== null) {
            if (
              coerceOptimizeBoolean(secondAnalyze) !==
              coerceOptimizeBoolean(first)
            ) {
              return INVALID_ADMIN_INPUT;
            }
            return { analyze: first, ...safeSecond };
          }
          return { ...safeSecond, analyze: first };
        }
        const secondSchema = safeSecond["schema"];
        if (secondSchema !== undefined && secondSchema !== null) {
          const firstStr = unwrapAdminScalarItem(first);
          const secondStr = unwrapAdminScalarItem(secondSchema);
          if (
            typeof firstStr !== "string" ||
            typeof secondStr !== "string" ||
            secondStr.trim() !== firstStr.trim()
          ) {
            return INVALID_ADMIN_INPUT;
          }
          return { schema: first, ...safeSecond };
        }
        return { ...safeSecond, schema: first };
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
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, true)) {
    return INVALID_ADMIN_INPUT;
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
  const resolved = moveCodeModeAliases(stripped, VACUUM_SCHEMA_ALIASES);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(resolved, "schema", ADMIN_SCH_KEYS);
  }
  return resolved;
};
