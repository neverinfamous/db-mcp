/**
 * db-mcp - SQLite Admin Tool Preprocess Helpers (Reindex & WAL)
 *
 * Dual-Schema validation preprocessors and field guards for sqlite_reindex and sqlite_wal.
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
import { deduplicateMatchingCodeModeStringAliases } from "./pragma-preprocess.js";
import {
  deduplicateNormalizedAliases,
  mergePositionalOptsChecked,
  normAction,
  normMode,
  REINDEX_MERGE_GROUPS,
  REINDEX_TARGET_KEYS,
  stripEnumQuotes,
  WAL_ACTION_KEYS,
  WAL_MERGE_GROUPS,
  WAL_MODE_KEYS,
} from "./reindex-wal-conflict-helpers.js";
import {
  hasSparseArrayHole,
  normalizeReindexWalObjectRecord,
  REINDEX_ALIAS_MAP,
  REINDEX_ALL_KEYS,
  REINDEX_ALL_KEYS_SET,
  VALID_WAL_ACTIONS,
  VALID_WAL_MODES,
  WAL_ALIAS_MAP,
  WAL_ALL_KEYS,
  WAL_ALL_KEYS_SET,
} from "./reindex-wal-container.js";

export {
  REINDEX_CONFLICT_GROUPS,
  stripEnumQuotes,
  WAL_CONFLICT_GROUPS,
} from "./reindex-wal-conflict-helpers.js";
export { REINDEX_ALIAS_MAP, WAL_ALIAS_MAP };

const isNonNullishScalar = (val: unknown): boolean =>
  typeof val === "string" || typeof val === "number" || typeof val === "boolean";

const toSafePlainRecord = (
  val: unknown,
): Record<string, unknown> | undefined => {
  if (
    !isPlainZeroArgObject(val) ||
    hasForbiddenAdminOwnKeys(val) ||
    hasDirtyAdminValue(val, new WeakSet(), true)
  ) {
    return undefined;
  }
  const copied = copySafePlainRecord(val);
  return isRecord(copied) ? copied : undefined;
};

/** Extract a safe null-prototype/plain record from a Map or plain object input, or return INVALID_ADMIN_INPUT. */
export const extractSafeAdminRecord = (
  val: unknown,
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (isMapValue(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasDirtyAdminValue(val, new WeakSet(), true)
    ) {
      return INVALID_ADMIN_INPUT;
    }
    for (const [k] of val) {
      if (typeof k !== "string") {
        return INVALID_ADMIN_INPUT;
      }
    }
    const extracted = extractSafeMapRecord(val);
    return isRecord(extracted) ? extracted : INVALID_ADMIN_INPUT;
  }
  const safe = toSafePlainRecord(val);
  return safe ?? INVALID_ADMIN_INPUT;
};

const unwrapReindexWalScalarField = (rawVal: unknown): unknown => {
  if (
    (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) ||
    (typeof rawVal === "object" &&
      rawVal !== null &&
      hasForbiddenAdminOwnKeys(rawVal))
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapScalarFieldOrRejectObject(rawVal, false);
};

export const reindexTargetField = buildValidatedPreprocessSchema(
  unwrapReindexWalScalarField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Target cannot be empty")
    .max(100, "Target name exceeds maximum allowed length of 100 characters"),
  "Invalid target: expected a non-empty string",
);

export const reindexSchemaField = buildValidatedPreprocessSchema(
  unwrapReindexWalScalarField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

export const walSchemaField = buildValidatedPreprocessSchema(
  unwrapReindexWalScalarField,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

export const walCheckpointModeField = buildValidatedPreprocessSchema(
  (rawVal) => {
    const val = unwrapReindexWalScalarField(rawVal);
    return typeof val === "string" ? stripEnumQuotes(val).toUpperCase() : val;
  },
  INVALID_ADMIN_INPUT,
  z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]),
  "Invalid checkpoint mode: expected 'PASSIVE', 'FULL', 'RESTART', or 'TRUNCATE'",
);

export const walActionField = buildValidatedPreprocessSchema(
  (rawVal) => {
    const val = unwrapReindexWalScalarField(rawVal);
    return typeof val === "string" ? stripEnumQuotes(val).toLowerCase() : val;
  },
  INVALID_ADMIN_INPUT,
  z.enum(["status", "enable", "disable", "checkpoint"]),
  "Invalid WAL action: expected 'status', 'enable', 'disable', or 'checkpoint'",
);

const extractSequenceItems = (
  val: unknown,
  maxLength: number,
): unknown[] | typeof INVALID_ADMIN_INPUT | undefined => {
  if (isSetValue(val)) {
    if (
      hasExtraContainerProperties(val, false) ||
      hasForbiddenAdminOwnKeys(val)
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const items = Array.from(val);
    return items.length > maxLength ? INVALID_ADMIN_INPUT : items;
  }
  if (isUnknownArray(val)) {
    if (
      hasExtraContainerProperties(val, true) ||
      hasForbiddenAdminOwnKeys(val) ||
      hasSparseArrayHole(val)
    ) {
      return INVALID_ADMIN_INPUT;
    }
    return val.length > maxLength ? INVALID_ADMIN_INPUT : val;
  }
  return undefined;
};

const extractNormalizedObjectArg = (
  rawVal: unknown,
  allKnownKeysSet: ReadonlySet<string>,
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  const rec = extractSafeAdminRecord(rawVal);
  if (rec === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  return normalizeReindexWalObjectRecord(rec, allKnownKeysSet);
};

const unwrapReindexContainer = (
  rawVal: unknown,
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return INVALID_ADMIN_INPUT;
  }

  const listVal = extractSequenceItems(rawVal, 2);
  if (listVal === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (listVal !== undefined) {
    if (listVal.length === 0) {
      return {};
    }
    const first = listVal[0];
    if (listVal.length === 1) {
      if (first === undefined || first === null) {
        return INVALID_ADMIN_INPUT;
      }
      if (isNonNullishScalar(first)) {
        return { target: first };
      }
      return extractNormalizedObjectArg(first, REINDEX_ALL_KEYS_SET);
    }
    const second = listVal[1];
    if (!isNonNullishScalar(first) || second === undefined || second === null) {
      return INVALID_ADMIN_INPUT;
    }
    let secondOpts: Record<string, unknown> | undefined;
    if (!isNonNullishScalar(second)) {
      const normalizedSecond = extractNormalizedObjectArg(
        second,
        REINDEX_ALL_KEYS_SET,
      );
      if (normalizedSecond === INVALID_ADMIN_INPUT) {
        return INVALID_ADMIN_INPUT;
      }
      secondOpts = normalizedSecond;
    }
    const s0 = typeof first === "string" ? stripEnumQuotes(first) : "";
    const s1 = typeof second === "string" ? stripEnumQuotes(second) : "";
    const s0IsKnownSchema = ["main", "temp"].includes(s0.toLowerCase());
    const s1IsKnownSchema = ["main", "temp"].includes(s1.toLowerCase());
    const isSchemaFirst =
      typeof first === "string" &&
      ((typeof second === "string" &&
        ((s0IsKnownSchema && !s1IsKnownSchema) ||
          (!s1IsKnownSchema && !s0.includes(".") && s1.includes(".")))) ||
        (secondOpts !== undefined && s0IsKnownSchema));

    return mergePositionalOptsChecked(
      isSchemaFirst ? { schema: first } : { target: first },
      secondOpts ?? (isSchemaFirst ? { target: second } : { schema: second }),
      REINDEX_MERGE_GROUPS,
    );
  }

  return extractNormalizedObjectArg(rawVal, REINDEX_ALL_KEYS_SET);
};

export const preprocessReindexInput = (rawVal: unknown): unknown => {
  if (
    isDisallowedAdminPrimitive(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const extracted = unwrapReindexContainer(rawVal);
  if (extracted === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  const strippedNull = omitNullishKnownAdminKeys(extracted, REINDEX_ALL_KEYS);
  const pre = stripBlankAliasGroups(strippedNull, [
    REINDEX_TARGET_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, REINDEX_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "target",
      REINDEX_TARGET_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      ADMIN_SCH_KEYS,
    );
  }
  return resolved;
};

const resolveTrailingWalOpt = (
  hasSlot: boolean,
  item: unknown,
  defaultKey: "schema" | "checkpointMode",
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (!hasSlot) {
    return {};
  }
  if (item === undefined || item === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (isNonNullishScalar(item)) {
    return { [defaultKey]: item };
  }
  return extractNormalizedObjectArg(item, WAL_ALL_KEYS_SET);
};

const mergeWalWithTrailing = (
  base: Record<string, unknown>,
  hasTrailing: boolean,
  trailingItem: unknown,
  defaultKey: "schema" | "checkpointMode",
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  const trailingRec = resolveTrailingWalOpt(
    hasTrailing,
    trailingItem,
    defaultKey,
  );
  return trailingRec === INVALID_ADMIN_INPUT
    ? INVALID_ADMIN_INPUT
    : mergePositionalOptsChecked(base, trailingRec, WAL_MERGE_GROUPS);
};

const unwrapWalSequence = (
  listVal: readonly unknown[],
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (listVal.length === 0) return INVALID_ADMIN_INPUT;
  const first = listVal[0];
  if (listVal.length === 1) {
    if (first === undefined || first === null) return INVALID_ADMIN_INPUT;
    return isNonNullishScalar(first)
      ? { action: first }
      : extractNormalizedObjectArg(first, WAL_ALL_KEYS_SET);
  }
  const second = listVal[1];
  if (!isNonNullishScalar(first) || second === undefined || second === null) {
    return INVALID_ADMIN_INPUT;
  }
  const hasThird = listVal.length >= 3;
  const third = listVal[2];
  const c0 = typeof first === "string" ? stripEnumQuotes(first) : "";
  const c1 = typeof second === "string" ? stripEnumQuotes(second) : "";

  if (
    VALID_WAL_MODES.has(c0.toUpperCase()) &&
    VALID_WAL_ACTIONS.has(c1.toLowerCase())
  ) {
    return mergeWalWithTrailing(
      { checkpointMode: first, action: second },
      hasThird,
      third,
      "schema",
    );
  }
  if (
    !VALID_WAL_ACTIONS.has(c0.toLowerCase()) &&
    VALID_WAL_ACTIONS.has(c1.toLowerCase())
  ) {
    return mergeWalWithTrailing(
      { schema: first, action: second },
      hasThird,
      third,
      "checkpointMode",
    );
  }
  if (
    VALID_WAL_ACTIONS.has(c0.toLowerCase()) &&
    c0.toLowerCase() !== "checkpoint"
  ) {
    return hasThird
      ? INVALID_ADMIN_INPUT
      : mergeWalWithTrailing({ action: first }, true, second, "schema");
  }
  if (!isNonNullishScalar(second)) {
    if (hasThird) return INVALID_ADMIN_INPUT;
    const secondOpts = extractNormalizedObjectArg(second, WAL_ALL_KEYS_SET);
    return secondOpts === INVALID_ADMIN_INPUT
      ? INVALID_ADMIN_INPUT
      : mergePositionalOptsChecked(
          { action: first },
          secondOpts,
          WAL_MERGE_GROUPS,
        );
  }
  return mergeWalWithTrailing(
    { action: first, checkpointMode: second },
    hasThird,
    third,
    "schema",
  );
};

const unwrapWalContainer = (
  rawVal: unknown,
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (rawVal === null || typeof rawVal !== "object") {
    return INVALID_ADMIN_INPUT;
  }

  const listVal = extractSequenceItems(rawVal, 3);
  if (listVal === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (listVal !== undefined) {
    return unwrapWalSequence(listVal);
  }

  return extractNormalizedObjectArg(rawVal, WAL_ALL_KEYS_SET);
};

export const preprocessWalInput = (rawVal: unknown): unknown => {
  if (
    isDisallowedAdminPrimitive(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const extracted = unwrapWalContainer(rawVal);
  if (extracted === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  const strippedNull = omitNullishKnownAdminKeys(extracted, WAL_ALL_KEYS);
  const pre = stripBlankAliasGroups(strippedNull, [
    ADMIN_SCH_KEYS,
    WAL_ACTION_KEYS,
    WAL_MODE_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, WAL_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      ADMIN_SCH_KEYS,
    );
    deduplicateNormalizedAliases(
      resolved,
      "action",
      WAL_ACTION_KEYS,
      normAction,
    );
    deduplicateNormalizedAliases(
      resolved,
      "checkpointMode",
      WAL_MODE_KEYS,
      normMode,
    );
  }
  return resolved;
};
