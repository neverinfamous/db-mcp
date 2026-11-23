import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import { hasSparseArrayHole } from "./backup-analyze-container.js";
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

const unwrapVacuumScalarString = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapScalarFieldOrRejectObject(rawVal, false);
};

export const vacuumSchemaField = buildValidatedPreprocessSchema(
  unwrapVacuumScalarString,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

const coerceVacuumAnalyze = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const coerced = coerceOptimizeBoolean(rawVal);
  return typeof coerced === "boolean" ? coerced : INVALID_ADMIN_INPUT;
};

export const VacuumAnalyzeField = buildValidatedPreprocessSchema(
  coerceVacuumAnalyze,
  INVALID_ADMIN_INPUT,
  z.boolean(),
  "Invalid analyze value: expected a boolean",
)
  .optional()
  .default(true);

const isStrictVacuumScalar = (val: unknown): boolean =>
  typeof val === "string" ||
  typeof val === "boolean" ||
  typeof val === "number" ||
  typeof val === "bigint";

const extractSafeVacuumOptionsRecord = (
  val: unknown,
): Record<string, unknown> | symbol | undefined => {
  if (isPlainZeroArgObject(val)) {
    return copySafePlainRecord(val);
  }
  if (isMapValue(val)) {
    return extractSafeMapRecord(val);
  }
  return undefined;
};

const mergeVacuumPositionalAndOptions = (
  first: unknown,
  safeSecond: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  if (typeof coerceOptimizeBoolean(first) === "boolean") {
    const secondAnalyze = safeSecond["analyze"];
    if (secondAnalyze !== undefined && secondAnalyze !== null) {
      if (coerceOptimizeBoolean(secondAnalyze) !== coerceOptimizeBoolean(first)) {
        return INVALID_ADMIN_INPUT;
      }
      return { analyze: first, ...safeSecond };
    }
    return { ...safeSecond, analyze: first };
  }

  if (typeof first !== "string") {
    return INVALID_ADMIN_INPUT;
  }
  const trimmedFirst = first.trim();
  if (trimmedFirst === "") {
    for (const k of ADMIN_SCH_KEYS) {
      if (
        Object.hasOwn(safeSecond, k) &&
        safeSecond[k] !== undefined &&
        safeSecond[k] !== null
      ) {
        return INVALID_ADMIN_INPUT;
      }
    }
    return { ...safeSecond, schema: first };
  }

  const strippedSecond = stripBlankAliasGroups(safeSecond, [ADMIN_SCH_KEYS]);
  if (!isRecord(strippedSecond)) {
    return INVALID_ADMIN_INPUT;
  }
  for (const k of ADMIN_SCH_KEYS) {
    if (!Object.hasOwn(strippedSecond, k)) continue;
    const rawAliasVal = strippedSecond[k];
    if (rawAliasVal === undefined || rawAliasVal === null) continue;
    const secondStr = unwrapAdminScalarItem(rawAliasVal);
    if (
      typeof secondStr !== "string" ||
      secondStr.trim() === "" ||
      secondStr.trim() !== trimmedFirst
    ) {
      return INVALID_ADMIN_INPUT;
    }
  }
  return { ...strippedSecond, schema: first };
};

const unwrapVacuumContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    const isArr = isUnknownArray(rawVal);
    if (
      hasExtraContainerProperties(rawVal, isArr) ||
      (isArr && hasSparseArrayHole(rawVal))
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isArr ? rawVal : Array.from(rawVal);
    if (rawList.some((x) => x === null || x === undefined)) {
      return INVALID_ADMIN_INPUT;
    }
    if (rawList.length === 0) {
      return {};
    }
    if (rawList.length === 1) {
      const first = rawList[0];
      const rec = extractSafeVacuumOptionsRecord(first);
      if (rec !== undefined) {
        return rec;
      }
      if (!isStrictVacuumScalar(first)) {
        return INVALID_ADMIN_INPUT;
      }
      return typeof coerceOptimizeBoolean(first) === "boolean"
        ? { analyze: first }
        : { schema: first };
    }
    if (rawList.length === 2) {
      const [first, second] = rawList;
      if (!isStrictVacuumScalar(first)) {
        return INVALID_ADMIN_INPUT;
      }
      const secondRec = extractSafeVacuumOptionsRecord(second);
      if (secondRec !== undefined) {
        if (typeof secondRec === "symbol") {
          return secondRec;
        }
        return mergeVacuumPositionalAndOptions(first, secondRec);
      }
      if (!isStrictVacuumScalar(second)) {
        return INVALID_ADMIN_INPUT;
      }
      return typeof coerceOptimizeBoolean(first) === "boolean"
        ? { analyze: first, schema: second }
        : { schema: first, analyze: second };
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal) || hasForbiddenAdminOwnKeys(rawVal)) {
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
  if (
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true, true)
  ) {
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
