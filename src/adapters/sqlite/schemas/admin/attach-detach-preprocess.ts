/**
 * Preprocessing & Hardened Container/Alias Normalization for Attach/Detach Tools
 *
 * Isolates container unwrapping, prototype-safe record cloning, quote/whitespace
 * normalization, and alias resolution for `sqlite_attach_database` and
 * `sqlite_detach_database`, paired with pure `.strict()` MCP registration
 * schemas in `./backup.ts`.
 */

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
import {
  moveCodeModeAliases,
  omitNullishKnownAdminKeys,
} from "./backup-analyze-conflict-helpers.js";
import {
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";
import {
  ATTACH_ALIAS_MAP,
  ATTACH_ALL_KNOWN_KEYS,
  ATTACH_PATH_ALIASES,
  ATTACH_SCHEMA_ALIASES,
  defineSafeProp,
  DETACH_ALIAS_MAP,
  hasSparseArrayHole,
  mergeAttachOptionRecords,
  normalizeAttachAliasCandidate,
  normalizeAttachObjectRecord,
  normalizeAttachPathString,
  resolveAttachPositionalsAndOptions,
  resolveDetachPositionalsAndOptions,
  stripUnquotedBlankAttachFields,
} from "./attach-detach-container.js";

export { ATTACH_PATH_ALIASES, ATTACH_SCHEMA_ALIASES };

const FORBIDDEN_MAP_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const isSafeScalarOrContainer = (val: unknown): boolean =>
  typeof val !== "object" ||
  val === null ||
  (isUnknownArray(val) &&
    !hasExtraContainerProperties(val, true) &&
    !hasForbiddenAdminOwnKeys(val) &&
    !hasSparseArrayHole(val)) ||
  (isSetValue(val) &&
    !hasExtraContainerProperties(val, false) &&
    !hasForbiddenAdminOwnKeys(val));

const preprocessAttachPathField = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && rawVal.length === 1 && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapScalarFieldOrRejectObject(rawVal, false);
  if (
    val === INVALID_ADMIN_INPUT ||
    val === undefined ||
    val === null ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return typeof val === "string" ? normalizeAttachPathString(val) : val;
};

export const attachPathFieldSchema = buildValidatedPreprocessSchema(
  preprocessAttachPathField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .max(1024, "Path exceeds maximum allowed length of 1024 characters")
    .refine(
      (s) => s === "" || s.trim().length > 0,
      "Database filepath cannot be whitespace-only (use '' for an unnamed temporary database or ':memory:' for in-memory)",
    )
    .transform((s) => s.trim()),
  "Invalid filepath: expected a string",
);

const preprocessAttachedAliasField = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && rawVal.length === 1 && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapScalarFieldOrRejectObject(rawVal, false);
  if (
    val === INVALID_ADMIN_INPUT ||
    val === undefined ||
    val === null ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return typeof val === "string" ? normalizeAttachAliasCandidate(val) : val;
};

export const attachedAliasFieldSchema = buildValidatedPreprocessSchema(
  preprocessAttachedAliasField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .max(64, "Alias exceeds maximum allowed length of 64 characters")
    .regex(
      /^[a-zA-Z_]\w*$/,
      "Alias must start with a letter or underscore and contain only alphanumeric characters",
    ),
  "Invalid alias: expected a non-empty string",
);

const cloneSafeMapRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol => {
  if (hasExtraContainerProperties(mapVal, false) || hasForbiddenAdminOwnKeys(mapVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (typeof k !== "string" || FORBIDDEN_MAP_KEYS.has(k)) {
      return INVALID_ADMIN_INPUT;
    }
    defineSafeProp(copy, k, v);
  }
  return normalizeAttachObjectRecord(copy);
};

const extractStrictContainerItems = (
  rawVal: unknown,
): unknown[] | symbol | undefined => {
  const isArr = isUnknownArray(rawVal);
  if (!isArr && !isSetValue(rawVal)) {
    return undefined;
  }
  if (
    hasExtraContainerProperties(rawVal, isArr) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    (isArr && hasSparseArrayHole(rawVal))
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const rawList = isArr ? rawVal : Array.from(rawVal);
  if (rawList.some((x) => x === null || x === undefined)) {
    return INVALID_ADMIN_INPUT;
  }
  return rawList;
};

const unwrapAttachDetachContainer = (
  rawVal: unknown,
  isAttach: boolean,
): unknown => {
  if (isMapValue(rawVal)) {
    return cloneSafeMapRecord(rawVal);
  }
  const listVal = extractStrictContainerItems(rawVal);
  if (typeof listVal === "symbol") {
    return listVal;
  }
  if (listVal === undefined) {
    if (!isPlainZeroArgObject(rawVal)) {
      return INVALID_ADMIN_INPUT;
    }
    const cloned = copySafePlainRecord(rawVal);
    return typeof cloned === "symbol" ? cloned : normalizeAttachObjectRecord(cloned);
  }
  if (listVal.length === 0) {
    return {};
  }
  if (listVal.length === 1) {
    const first = listVal[0];
    if (isUnknownArray(first) || isSetValue(first)) {
      return INVALID_ADMIN_INPUT;
    }
    if (isMapValue(first)) {
      return cloneSafeMapRecord(first);
    }
    if (isPlainZeroArgObject(first)) {
      const cloned = copySafePlainRecord(first);
      return typeof cloned === "symbol" ? cloned : normalizeAttachObjectRecord(cloned);
    }
    if (!isSafeScalarOrContainer(first)) {
      return INVALID_ADMIN_INPUT;
    }
    return isAttach ? { filepath: first } : { alias: first };
  }
  const records: Record<string, unknown>[] = [];
  const positionals: unknown[] = [];
  for (const item of listVal) {
    if (isUnknownArray(item) || isSetValue(item)) {
      return INVALID_ADMIN_INPUT;
    }
    if (isMapValue(item)) {
      const clonedMap = cloneSafeMapRecord(item);
      if (typeof clonedMap === "symbol") return clonedMap;
      records.push(clonedMap);
    } else if (isPlainZeroArgObject(item)) {
      const cloned = copySafePlainRecord(item);
      if (typeof cloned === "symbol") return cloned;
      records.push(cloned);
    } else if (isSafeScalarOrContainer(item)) {
      positionals.push(item);
    } else {
      return INVALID_ADMIN_INPUT;
    }
  }
  const merged = mergeAttachOptionRecords(records, true, isAttach);
  if (!merged.ok) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = isAttach
    ? resolveAttachPositionalsAndOptions(positionals, merged.record)
    : resolveDetachPositionalsAndOptions(positionals, merged.record);
  return resolved.ok ? resolved.record : INVALID_ADMIN_INPUT;
};

/** Collapse equivalent Code Mode container/quoted/case-normalized aliases onto canonical keys. */
const deduplicateCodeModeAttachAliases = (
  val: unknown,
  includeFilepath: boolean,
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  if (includeFilepath && val["filepath"] !== undefined) {
    const canonPath = preprocessAttachPathField(val["filepath"]);
    if (
      typeof canonPath === "string" &&
      (canonPath === "" || canonPath.trim() !== "")
    ) {
      for (const k of ATTACH_PATH_ALIASES) {
        if (!(k in val)) {
          continue;
        }
        const aliasPath = preprocessAttachPathField(val[k]);
        if (
          typeof aliasPath === "string" &&
          (canonPath === ""
            ? aliasPath === ""
            : aliasPath.trim() !== "" &&
              aliasPath.trim() === canonPath.trim())
        ) {
          Reflect.deleteProperty(val, k);
        }
      }
    }
  }
  if (val["alias"] !== undefined) {
    const canonAlias = preprocessAttachedAliasField(val["alias"]);
    if (typeof canonAlias === "string" && canonAlias.trim() !== "") {
      for (const k of ATTACH_SCHEMA_ALIASES) {
        if (!(k in val)) {
          continue;
        }
        const aliasVal = preprocessAttachedAliasField(val[k]);
        if (
          typeof aliasVal === "string" &&
          aliasVal.trim() === canonAlias.trim()
        ) {
          Reflect.deleteProperty(val, k);
        }
      }
    }
  }
  return val;
};

/** Normalize containers, nullish fields, quotes, and aliases for `sqlite_attach_database`. */
export const preprocessAttachDatabaseInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapAttachDetachContainer(rawVal, true);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const withoutNulls = omitNullishKnownAdminKeys(candidate, ATTACH_ALL_KNOWN_KEYS);
  const withoutBlanks = stripUnquotedBlankAttachFields(withoutNulls, true);
  if (!isRecord(withoutBlanks)) {
    return withoutBlanks;
  }
  const moved = moveCodeModeAliases(withoutBlanks, ATTACH_ALIAS_MAP);
  return deduplicateCodeModeAttachAliases(moved, true);
};

/** Normalize containers, nullish fields, quotes, and aliases for `sqlite_detach_database`. */
export const preprocessDetachDatabaseInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") {
    return rawVal;
  }
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapAttachDetachContainer(rawVal, false);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const withoutNulls = omitNullishKnownAdminKeys(candidate, ATTACH_ALL_KNOWN_KEYS);
  const withoutBlanks = stripUnquotedBlankAttachFields(withoutNulls, false);
  if (!isRecord(withoutBlanks)) {
    return withoutBlanks;
  }
  const moved = moveCodeModeAliases(withoutBlanks, DETACH_ALIAS_MAP);
  if (!isRecord(moved)) {
    return moved;
  }
  const copy: Record<string, unknown> = { ...moved };
  for (const k of ["filepath", ...ATTACH_PATH_ALIASES]) {
    if (
      copy["alias"] !== undefined ||
      copy[k] === null ||
      copy[k] === undefined
    ) {
      Reflect.deleteProperty(copy, k);
    }
  }
  return deduplicateCodeModeAttachAliases(copy, false);
};
