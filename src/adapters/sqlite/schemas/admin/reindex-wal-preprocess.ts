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
import { resolveAliasesMoved } from "../../types.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  stripNullOptionalFields,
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

export {
  REINDEX_CONFLICT_GROUPS,
  stripEnumQuotes,
  WAL_CONFLICT_GROUPS,
} from "./reindex-wal-conflict-helpers.js";

const WAL_OPTIONAL_KEYS = [
  ...ADMIN_SCH_KEYS,
  ...WAL_ACTION_KEYS,
  ...WAL_MODE_KEYS,
] as const;

const VALID_WAL_ACTIONS = new Set(["status", "enable", "disable", "checkpoint"]);
const VALID_WAL_MODES = new Set(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]);

export const REINDEX_ALIAS_MAP: Record<string, string> = {
  table: "target",
  tableName: "target",
  table_name: "target",
  tbl: "target",
  index: "target",
  indexName: "target",
  index_name: "target",
  name: "target",
  collation: "target",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export const WAL_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  alias: "schema",
  db: "schema",
  mode: "checkpointMode",
  checkpoint_mode: "checkpointMode",
  operation: "action",
};

const isScalarOrNullish = (val: unknown): boolean =>
  val === null ||
  val === undefined ||
  typeof val === "string" ||
  typeof val === "number" ||
  typeof val === "boolean" ||
  typeof val === "bigint";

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

const stripNullOrUndefinedKnownKeys = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> => {
  const cleaned = stripNullOptionalFields(obj, keys);
  if (!isRecord(cleaned)) {
    return {};
  }
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cleaned)) {
    if (v === undefined && keys.includes(k)) {
      continue;
    }
    Object.defineProperty(result, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
};

export const reindexTargetField = buildValidatedPreprocessSchema(
  (rawVal) => unwrapScalarFieldOrRejectObject(rawVal, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Target cannot be empty")
    .max(100, "Target name exceeds maximum allowed length of 100 characters"),
  "Invalid target: expected a non-empty string",
);

export const reindexSchemaField = buildValidatedPreprocessSchema(
  (rawVal) => unwrapScalarFieldOrRejectObject(rawVal, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

export const walSchemaField = buildValidatedPreprocessSchema(
  (rawVal) => unwrapScalarFieldOrRejectObject(rawVal, false),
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
    const val = unwrapScalarFieldOrRejectObject(rawVal, false);
    return typeof val === "string" ? stripEnumQuotes(val).toUpperCase() : val;
  },
  INVALID_ADMIN_INPUT,
  z.enum(["PASSIVE", "FULL", "RESTART", "TRUNCATE"]),
  "Invalid checkpoint mode: expected 'PASSIVE', 'FULL', 'RESTART', or 'TRUNCATE'",
);

export const walActionField = buildValidatedPreprocessSchema(
  (rawVal) => {
    const val = unwrapScalarFieldOrRejectObject(rawVal, false);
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
    if (hasExtraContainerProperties(val, false)) {
      return INVALID_ADMIN_INPUT;
    }
    const items = Array.from(val);
    return items.length > maxLength ? INVALID_ADMIN_INPUT : items;
  }
  if (isUnknownArray(val)) {
    if (hasExtraContainerProperties(val, true)) {
      return INVALID_ADMIN_INPUT;
    }
    return val.length > maxLength ? INVALID_ADMIN_INPUT : val;
  }
  return undefined;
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
      if (isScalarOrNullish(first)) {
        return { target: first };
      }
      return toSafePlainRecord(first) ?? INVALID_ADMIN_INPUT;
    }
    if (!isScalarOrNullish(first)) {
      return INVALID_ADMIN_INPUT;
    }
    const second = listVal[1];
    let secondOpts: Record<string, unknown> | undefined;
    if (!isScalarOrNullish(second)) {
      secondOpts = toSafePlainRecord(second);
      if (secondOpts === undefined) {
        return INVALID_ADMIN_INPUT;
      }
    }
    const s0 = typeof first === "string" ? stripEnumQuotes(first) : "";
    const s1 = typeof second === "string" ? stripEnumQuotes(second) : "";
    const s0IsKnownSchema = ["main", "temp"].includes(s0.toLowerCase());
    const isSchemaFirst =
      typeof first === "string" &&
      ((typeof second === "string" &&
        ((s0IsKnownSchema && !["main", "temp"].includes(s1.toLowerCase())) ||
          (!["main", "temp"].includes(s1.toLowerCase()) &&
            !s0.includes(".") &&
            s1.includes(".")))) ||
        (secondOpts !== undefined && s0IsKnownSchema));

    return mergePositionalOptsChecked(
      isSchemaFirst ? { schema: first } : { target: first },
      secondOpts ?? (isSchemaFirst ? { target: second } : { schema: second }),
      REINDEX_MERGE_GROUPS,
    );
  }

  return extractSafeAdminRecord(rawVal);
};

export const preprocessReindexInput = (rawVal: unknown): unknown => {
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const extracted = unwrapReindexContainer(rawVal);
  if (extracted === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  const strippedNull = stripNullOrUndefinedKnownKeys(extracted, [
    ...REINDEX_TARGET_KEYS,
    ...ADMIN_SCH_KEYS,
  ]);
  const pre = stripBlankAliasGroups(strippedNull, [
    REINDEX_TARGET_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = resolveAliasesMoved(pre, REINDEX_ALIAS_MAP);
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
  item: unknown,
  defaultKey: "schema" | "checkpointMode",
): Record<string, unknown> | typeof INVALID_ADMIN_INPUT => {
  if (item === undefined) {
    return {};
  }
  if (isScalarOrNullish(item)) {
    return { [defaultKey]: item };
  }
  return toSafePlainRecord(item) ?? INVALID_ADMIN_INPUT;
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
    if (listVal.length === 0) {
      return {};
    }
    const first = listVal[0];
    if (listVal.length === 1) {
      if (isScalarOrNullish(first)) {
        return { action: first };
      }
      return toSafePlainRecord(first) ?? INVALID_ADMIN_INPUT;
    }
    if (!isScalarOrNullish(first)) {
      return INVALID_ADMIN_INPUT;
    }

    const second = listVal[1];
    const third = listVal[2];
    const c0 = typeof first === "string" ? stripEnumQuotes(first) : "";
    const c1 = typeof second === "string" ? stripEnumQuotes(second) : "";

    if (
      VALID_WAL_MODES.has(c0.toUpperCase()) &&
      VALID_WAL_ACTIONS.has(c1.toLowerCase())
    ) {
      const thirdRec = resolveTrailingWalOpt(third, "schema");
      return thirdRec === INVALID_ADMIN_INPUT
        ? INVALID_ADMIN_INPUT
        : mergePositionalOptsChecked(
            { checkpointMode: first, action: second },
            thirdRec,
            WAL_MERGE_GROUPS,
          );
    }

    if (
      !VALID_WAL_ACTIONS.has(c0.toLowerCase()) &&
      VALID_WAL_ACTIONS.has(c1.toLowerCase())
    ) {
      const thirdRec = resolveTrailingWalOpt(third, "checkpointMode");
      return thirdRec === INVALID_ADMIN_INPUT
        ? INVALID_ADMIN_INPUT
        : mergePositionalOptsChecked(
            { schema: first, action: second },
            thirdRec,
            WAL_MERGE_GROUPS,
          );
    }

    if (
      VALID_WAL_ACTIONS.has(c0.toLowerCase()) &&
      c0.toLowerCase() !== "checkpoint"
    ) {
      if (listVal.length > 2) {
        return INVALID_ADMIN_INPUT;
      }
      const secondRec = resolveTrailingWalOpt(second, "schema");
      return secondRec === INVALID_ADMIN_INPUT
        ? INVALID_ADMIN_INPUT
        : mergePositionalOptsChecked(
            { action: first },
            secondRec,
            WAL_MERGE_GROUPS,
          );
    }

    if (!isScalarOrNullish(second)) {
      if (listVal.length > 2) {
        return INVALID_ADMIN_INPUT;
      }
      const secondOpts = toSafePlainRecord(second);
      return secondOpts === undefined
        ? INVALID_ADMIN_INPUT
        : mergePositionalOptsChecked(
            { action: first },
            secondOpts,
            WAL_MERGE_GROUPS,
          );
    }

    const thirdRec = resolveTrailingWalOpt(third, "schema");
    return thirdRec === INVALID_ADMIN_INPUT
      ? INVALID_ADMIN_INPUT
      : mergePositionalOptsChecked(
          { action: first, checkpointMode: second },
          thirdRec,
          WAL_MERGE_GROUPS,
        );
  }

  return extractSafeAdminRecord(rawVal);
};

export const preprocessWalInput = (rawVal: unknown): unknown => {
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true)) {
    return INVALID_ADMIN_INPUT;
  }
  const extracted = unwrapWalContainer(rawVal);
  if (extracted === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  const strippedNull = stripNullOrUndefinedKnownKeys(
    extracted,
    WAL_OPTIONAL_KEYS,
  );
  const pre = stripBlankAliasGroups(strippedNull, [
    ADMIN_SCH_KEYS,
    WAL_ACTION_KEYS,
    WAL_MODE_KEYS,
  ]);
  const resolved = resolveAliasesMoved(pre, WAL_ALIAS_MAP);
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
