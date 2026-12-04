/**
 * Dual-Schema Input Preprocessing & Normalization for Backup and Analyze Tools
 *
 * Isolates non-plain-object guards, container unwrapping, null/blank field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions while handler validation schemas
 * preserve full flexibility and reject non-plain objects cleanly.
 */

import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { unquoteIdentifier } from "../../../../utils/identifiers.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  FORBIDDEN_ADMIN_OWN_KEYS,
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_ALIAS_MAP,
  ADMIN_TBL_KEYS,
  BACKUP_ALIAS_KEYS,
  BACKUP_ALIAS_MAP,
  BACKUP_ALL_KEYS,
  deduplicateMatchingAliasesByNormalizer,
  moveCodeModeAliases,
  omitNullishKnownAdminKeys,
} from "./backup-analyze-conflict-helpers.js";
import {
  ANALYZE_ALL_KEYS_SET,
  BACKUP_ALL_KEYS_SET,
  cleanAnalyzeSchemaToken,
  hasSparseArrayHole,
  isCleanStringKeyMap,
  isMapContainer,
  isSetContainer,
  mapContainerToPlainRecord,
  mergeBackupAnalyzeOptionRecords,
  normalizeBackupAnalyzeObjectRecord,
} from "./backup-analyze-container.js";
import {
  resolveAnalyzePositionalsAndOptions,
  resolveBackupPositionalsAndOptions,
} from "./backup-analyze-positional.js";

export {
  ADMIN_SCH_KEYS,
  ADMIN_TBL_ALIAS_MAP,
  ADMIN_TBL_KEYS,
  BACKUP_ALIAS_KEYS,
  BACKUP_ALIAS_MAP,
};

/** Sentinel returned when preprocessing detects disallowed non-plain objects or dirty containers. */
export const INVALID_ADMIN_INPUT = Symbol.for("db-mcp.invalid-admin-input");

/** Convert JSON `null` to `undefined` and shield Symbols from Zod `"received symbol"` leaks on MCP registration optional fields. */
export const nullToUndefined = (val: unknown): unknown =>
  val === null
    ? undefined
    : typeof val === "symbol"
      ? Object.freeze({})
      : val;

/** Registration field helper preserving `string` JSON Schema type & description while accepting JSON `null`. */
export const OptionalAdminString = z.preprocess(
  nullToUndefined,
  z.string().optional(),
);

export const isUnknownArray = (val: unknown): val is unknown[] =>
  Array.isArray(val);

export const isSetValue = (val: unknown): val is object & Iterable<unknown> =>
  val instanceof Set || Object.prototype.toString.call(val) === "[object Set]";

export const isMapValue = (
  val: unknown,
): val is object & Iterable<[unknown, unknown]> =>
  val instanceof Map || Object.prototype.toString.call(val) === "[object Map]";

/** Unwrap clean single-element Array/Set containers; flag dirty containers or non-plain objects. */
export const unwrapAdminScalarItem = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal)) {
    if (hasExtraContainerProperties(rawVal, true)) {
      return INVALID_ADMIN_INPUT;
    }
    return rawVal.length === 1 ? rawVal[0] : rawVal;
  }
  if (isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, false)) {
      return INVALID_ADMIN_INPUT;
    }
    const items = Array.from(rawVal);
    return items.length === 1 ? items[0] : rawVal;
  }
  return rawVal;
};

/** Unwrap scalar container and balanced outer quotes on filesystem paths. */
export const unwrapAdminPathQuotes = (rawVal: unknown): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (typeof val !== "string") {
    return val;
  }
  const trimmed = val.trim();
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

/** Reject non-string / object field values inside scalar string Zod slots. */
export const unwrapScalarFieldOrRejectObject = (
  rawVal: unknown,
  unwrapQuotes: boolean,
): unknown => {
  const val = unwrapQuotes
    ? unwrapAdminPathQuotes(rawVal)
    : unwrapAdminScalarItem(rawVal);
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    (typeof val === "object" && val !== null)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return val;
};

export const isNonBlankAdminVal = (val: unknown): boolean => {
  const unwrapped = unwrapAdminPathQuotes(val);
  return (
    typeof unwrapped === "string" &&
    unquoteIdentifier(unwrapped.trim()).trim().length > 0
  );
};

/** Remove null/undefined aliases or blank aliases when a valid canonical key is already present. */
export const stripNullAliasFields = (
  val: unknown,
  keys: readonly string[],
  canonicalKey?: string,
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const canonicalVal =
    canonicalKey !== undefined ? val[canonicalKey] : undefined;
  const unwrappedCanonical =
    canonicalKey === "filepath"
      ? unwrapAdminPathQuotes(canonicalVal)
      : undefined;
  const hasValidCanonical =
    canonicalKey !== undefined &&
    (canonicalKey === "filepath"
      ? typeof canonicalVal === "string" &&
        (canonicalVal === "" ||
          (typeof unwrappedCanonical === "string" &&
            unwrappedCanonical.length > 0))
      : isNonBlankAdminVal(canonicalVal));
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    const isNullOrUndefined = v === null || v === undefined;
    const unwrappedV = unwrapAdminPathQuotes(v);
    const isBlankWhenCanonicalPresent =
      hasValidCanonical &&
      typeof v === "string" &&
      (canonicalKey === "filepath"
        ? typeof unwrappedV === "string" && unwrappedV.length === 0
        : !isNonBlankAdminVal(v));
    if (
      !(keys.includes(k) && (isNullOrUndefined || isBlankWhenCanonicalPresent))
    ) {
      Object.defineProperty(copy, k, {
        value: v,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
  }
  return copy;
};

/** Convert explicit `null` on optional admin keys into `undefined`. */
export const stripNullOptionalFields = (
  val: unknown,
  keys: readonly string[],
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: keys.includes(k) && v === null ? undefined : v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

/** Prune blank/null aliases when a non-blank sibling in the group exists, and strip unrecognized legacy aliases. */
export const stripBlankAliasGroups = (
  val: unknown,
  groups: readonly (readonly string[])[],
  unrecognizedAliases: readonly string[] = [],
): unknown => {
  if (!isRecord(val)) {
    return val;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(val)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  for (const group of groups) {
    const hasNonBlank = group.some((k) => {
      const u = unwrapAdminScalarItem(copy[k]);
      return typeof u === "string" && u.trim() !== "";
    });
    if (hasNonBlank) {
      for (const k of group) {
        const u = unwrapAdminScalarItem(copy[k]);
        if (
          copy[k] === null ||
          copy[k] === undefined ||
          (typeof u === "string" && u.trim() === "")
        ) {
          Reflect.deleteProperty(copy, k);
        }
      }
    }
  }
  for (const k of unrecognizedAliases) {
    if (k in copy) {
      Reflect.deleteProperty(copy, k);
    }
  }
  return copy;
};

export const copySafePlainRecord = (
  obj: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  if (
    Object.getOwnPropertySymbols(obj).length > 0 ||
    Object.hasOwn(obj, "__proto__")
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__") {
      return INVALID_ADMIN_INPUT;
    }
    Object.defineProperty(copy, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const extractSafeMapRecord = (
  mapVal: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> | symbol => {
  if (hasExtraContainerProperties(mapVal, false)) {
    return INVALID_ADMIN_INPUT;
  }
  const copy: Record<string, unknown> = {};
  for (const [k, v] of mapVal) {
    if (
      typeof k === "symbol" ||
      (typeof k === "object" && k !== null) ||
      FORBIDDEN_ADMIN_OWN_KEYS.has(String(k))
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const keyStr = String(k);
    Object.defineProperty(copy, keyStr, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return copy;
};

export const backupPathField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, true),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Target path cannot be empty")
    .max(1024, "Path exceeds maximum allowed length of 1024 characters"),
  "Invalid target path: expected a non-empty string",
);

const unwrapBackupAnalyzeSequenceItem = (
  item: unknown,
  allKeysSet: ReadonlySet<string>,
): { kind: "pos"; value: unknown } | { kind: "rec"; value: Record<string, unknown> } | undefined => {
  if (typeof item !== "object" || item === null) {
    return { kind: "pos", value: item };
  }
  if (isMapContainer(item)) {
    return isCleanStringKeyMap(item)
      ? { kind: "rec", value: normalizeBackupAnalyzeObjectRecord(mapContainerToPlainRecord(item), allKeysSet) }
      : undefined;
  }
  if (isPlainZeroArgObject(item) && !hasForbiddenAdminOwnKeys(item)) {
    const safe = copySafePlainRecord(item);
    return isRecord(safe)
      ? { kind: "rec", value: normalizeBackupAnalyzeObjectRecord(safe, allKeysSet) }
      : undefined;
  }
  return undefined;
};

const unwrapBackupAnalyzeContainer = (
  rawVal: unknown,
  mode: "backup" | "analyze",
): Record<string, unknown> | symbol => {
  const allKeysSet = mode === "backup" ? BACKUP_ALL_KEYS_SET : ANALYZE_ALL_KEYS_SET;
  if (isMapContainer(rawVal)) {
    if (!isCleanStringKeyMap(rawVal)) return INVALID_ADMIN_INPUT;
    return normalizeBackupAnalyzeObjectRecord(mapContainerToPlainRecord(rawVal), allKeysSet);
  }
  if (isUnknownArray(rawVal) || isSetContainer(rawVal)) {
    const isArr = isUnknownArray(rawVal);
    if (hasExtraContainerProperties(rawVal, isArr) || (isArr && hasSparseArrayHole(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const items = isArr ? rawVal : Array.from(rawVal);
    if (items.length === 0) return mode === "analyze" ? {} : INVALID_ADMIN_INPUT;
    if (items.some((x) => x === null || x === undefined)) return INVALID_ADMIN_INPUT;
    if (items.length === 1) {
      const first: unknown = items[0];
      if (isUnknownArray(first) || isSetContainer(first)) return INVALID_ADMIN_INPUT;
      if (typeof first !== "object" || first === null) {
        if (mode === "analyze" && typeof first === "string" && ["main", "temp"].includes(cleanAnalyzeSchemaToken(first).toLowerCase())) {
          return { schema: first };
        }
        return mode === "backup" ? { targetPath: first } : { table: first };
      }
      const single = unwrapBackupAnalyzeSequenceItem(first, allKeysSet);
      return single?.kind === "rec" ? single.value : INVALID_ADMIN_INPUT;
    }
    const records: Record<string, unknown>[] = [];
    const positionals: unknown[] = [];
    for (const item of items) {
      const parsed = unwrapBackupAnalyzeSequenceItem(item, allKeysSet);
      if (parsed === undefined) return INVALID_ADMIN_INPUT;
      if (parsed.kind === "rec") records.push(parsed.value);
      else positionals.push(parsed.value);
    }
    const groups = mode === "backup" ? [BACKUP_ALL_KEYS] : [ADMIN_TBL_KEYS, ADMIN_SCH_KEYS];
    const merged = mergeBackupAnalyzeOptionRecords(records, allKeysSet, groups);
    if (!merged.ok) return INVALID_ADMIN_INPUT;
    const resolved = mode === "backup"
      ? resolveBackupPositionalsAndOptions(positionals, merged.record)
      : resolveAnalyzePositionalsAndOptions(positionals, merged.record);
    return resolved.ok ? resolved.record : INVALID_ADMIN_INPUT;
  }
  if (isPlainZeroArgObject(rawVal) && !hasForbiddenAdminOwnKeys(rawVal)) {
    const safe = copySafePlainRecord(rawVal);
    return isRecord(safe) ? normalizeBackupAnalyzeObjectRecord(safe, allKeysSet) : INVALID_ADMIN_INPUT;
  }
  return INVALID_ADMIN_INPUT;
};

/** Preprocess handler input for `sqlite_backup`: unwrap containers, reject non-plain objects, resolve aliases. */
export const preprocessBackupInput = (rawVal: unknown): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) return INVALID_ADMIN_INPUT;
  if (rawVal === null || rawVal === undefined || typeof rawVal !== "object") return rawVal;
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) return INVALID_ADMIN_INPUT;
  const candidate = unwrapBackupAnalyzeContainer(rawVal, "backup");
  if (typeof candidate === "symbol" || !isRecord(candidate)) return candidate;
  const withoutNullish = omitNullishKnownAdminKeys(candidate, BACKUP_ALL_KEYS);
  const pre = stripBlankAliasGroups(withoutNullish, [BACKUP_ALL_KEYS]);
  const resolved = moveCodeModeAliases(pre, BACKUP_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingAliasesByNormalizer(resolved, "targetPath", BACKUP_ALIAS_KEYS, unwrapAdminPathQuotes);
  }
  return resolved;
};

export const analyzeTableField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

export const analyzeSchemaField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

/** Preprocess handler input for `sqlite_analyze`: reject non-plain objects/symbols/proto and resolve aliases. */
export const preprocessAnalyzeInput = (rawVal: unknown): unknown => {
  if (rawVal === undefined) return {};
  if (isDisallowedAdminPrimitive(rawVal)) return INVALID_ADMIN_INPUT;
  if (rawVal === null || typeof rawVal !== "object") return rawVal;
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) return INVALID_ADMIN_INPUT;
  const candidate = unwrapBackupAnalyzeContainer(rawVal, "analyze");
  if (typeof candidate === "symbol" || !isRecord(candidate)) return candidate;
  const withoutNullish = omitNullishKnownAdminKeys(candidate, [...ADMIN_TBL_KEYS, ...ADMIN_SCH_KEYS]);
  const pre = stripBlankAliasGroups(withoutNullish, [ADMIN_TBL_KEYS, ADMIN_SCH_KEYS]);
  const resolved = moveCodeModeAliases(pre, ADMIN_TBL_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingAliasesByNormalizer(resolved, "table", ADMIN_TBL_KEYS, unwrapAdminScalarItem);
    deduplicateMatchingAliasesByNormalizer(resolved, "schema", ADMIN_SCH_KEYS, unwrapAdminScalarItem);
  }
  return resolved;
};
