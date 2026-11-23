/**
 * Preprocessing and dual-schema helpers for SQLite PRAGMA admin tools
 * (`sqlite_pragma_optimize`, `sqlite_pragma_settings`, and `sqlite_pragma_table_info`).
 */

import { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
import { hasSparseArrayHole } from "./backup-analyze-container.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "./admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  INVALID_ADMIN_INPUT,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "./backup-analyze-preprocess.js";

const PRAGMA_NAME_KEYS = ["pragma", "name", "setting"] as const;

const PRAGMA_TABLE_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
] as const;

const PRAGMA_OPTIMIZE_OPTIONAL_KEYS = ["mask", ...ADMIN_SCH_KEYS] as const;

const PRAGMA_TABLE_INFO_OPTIONAL_KEYS = [
  ...PRAGMA_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
] as const;

const PRAGMA_TABLE_INFO_ALIASES: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const PRAGMA_SETTINGS_VALUE_ALIASES = [
  "newValue",
  "new_value",
  "val",
] as const;

const PRAGMA_SETTINGS_OPTIONAL_KEYS = [
  ...PRAGMA_NAME_KEYS,
  "value",
  ...PRAGMA_SETTINGS_VALUE_ALIASES,
  ...ADMIN_SCH_KEYS,
] as const;

const PRAGMA_SETTINGS_NON_VALUE_ALIASES: Record<string, string> = {
  name: "pragma",
  setting: "pragma",
  database: "schema",
  db: "schema",
  alias: "schema",
};

export interface PragmaAliasConflictGroup {
  canonicalKey: string;
  aliasKeys: readonly string[];
  label: string;
}

export const PRAGMA_OPTIMIZE_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "schema",
      aliasKeys: ["database", "db", "alias"],
      label: "schema",
    },
  ];

export const PRAGMA_SETTINGS_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "pragma",
      aliasKeys: ["name", "setting"],
      label: "PRAGMA name",
    },
    {
      canonicalKey: "value",
      aliasKeys: PRAGMA_SETTINGS_VALUE_ALIASES,
      label: "PRAGMA value",
    },
    {
      canonicalKey: "schema",
      aliasKeys: ["database", "db", "alias"],
      label: "schema",
    },
  ];

export const PRAGMA_TABLE_INFO_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "table",
      aliasKeys: ["tableName", "table_name", "tbl", "target", "name"],
      label: "table",
    },
    {
      canonicalKey: "schema",
      aliasKeys: ["database", "db", "alias"],
      label: "schema",
    },
  ];

/** Reject non-nullish aliases whose resolved value conflicts with the canonical field. */
export function rejectConflictingPragmaAliases(
  data: unknown,
  ctx: z.RefinementCtx,
  groups: readonly PragmaAliasConflictGroup[],
): void {
  if (!isRecord(data)) {
    return;
  }
  for (const { canonicalKey, aliasKeys, label } of groups) {
    const canonicalVal = data[canonicalKey];
    if (canonicalVal === undefined) {
      continue;
    }
    for (const alias of aliasKeys) {
      const aliasVal = data[alias];
      if (aliasVal !== undefined && !Object.is(aliasVal, canonicalVal)) {
        ctx.addIssue({
          code: "custom",
          path: [alias],
          message: `Conflicting ${alias} and ${canonicalKey} values: specify only one ${label} or ensure aliases match`,
        });
      }
    }
  }
}

const coercePragmaOptimizeMask = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT || val === undefined || val === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    // [INVARIANT] Blank strings must fail mask validation rather than silently running default PRAGMA optimize.
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return val;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return val;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

const coercePragmaValue = (rawVal: unknown): unknown => {
  if (Array.isArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT || val === undefined || val === null) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof val === "symbol" ||
    typeof val === "function" ||
    typeof val === "object"
  ) {
    return INVALID_ADMIN_INPUT;
  }
  if (typeof val === "bigint") {
    const num = Number(val);
    return Number.isSafeInteger(num) ? num : val;
  }
  if (typeof val === "number") {
    return Object.is(val, -0) ? 0 : val;
  }
  return val;
};

/** Optional integer mask field for Code Mode handler validation on `sqlite_pragma_optimize`. */
export const OptionalPragmaOptimizeMask = buildValidatedPreprocessSchema(
  coercePragmaOptimizeMask,
  INVALID_ADMIN_INPUT,
  z
    .number()
    .int("Mask must be an integer")
    .min(0, "Mask must be a non-negative integer")
    .max(
      2147483647,
      "Mask exceeds maximum 32-bit signed integer (2147483647)",
    ),
  "Invalid mask: expected a non-negative 32-bit integer",
).optional();

/** Optional scalar value field for Code Mode handler validation on `sqlite_pragma_settings`. */
export const OptionalPragmaValue = buildValidatedPreprocessSchema(
  coercePragmaValue,
  INVALID_ADMIN_INPUT,
  z.union([z.string(), z.number(), z.boolean()]),
  "Invalid PRAGMA value: expected a string, number, or boolean",
).optional();

/** Handler-side schema identifier field unwrapping clean 1-item scalar containers and rejecting objects. */
export const pragmaSchemaScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
);

/** Handler-side PRAGMA name field preserving exact empty-name validation message. */
export const pragmaNameScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "PRAGMA name cannot be empty")
    .max(
      100,
      "PRAGMA name exceeds maximum allowed length of 100 characters",
    ),
  "Invalid PRAGMA name: expected a non-empty string",
);

/** Handler-side table identifier field unwrapping clean 1-item scalar containers and rejecting objects. */
export const pragmaTableScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

const omitNullAndUndefinedKeys = (
  obj: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> => {
  const keySet = new Set(keys);
  const result: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (keySet.has(k) && (v === null || v === undefined)) {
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

const preparePlainPragmaCodeModeObject = (
  rawVal: unknown,
  mapUndefinedToEmpty: boolean,
): Record<string, unknown> | symbol => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return mapUndefinedToEmpty ? {} : INVALID_ADMIN_INPUT;
  }
  if (
    !isPlainZeroArgObject(rawVal) ||
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true, true)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

export function deduplicateMatchingCodeModeStringAliases(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canon = unwrapAdminScalarItem(obj[canonicalKey]);
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  const trimmedCanon = canon.trim();
  for (const k of aliasKeys) {
    if (k === canonicalKey) continue;
    const aliasVal = unwrapAdminScalarItem(obj[k]);
    if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
}

/** Prepare plain record input for `PragmaOptimizeValidationSchema`, resolving schema aliases safely. */
export function preprocessPragmaOptimizeInput(rawVal: unknown): unknown {
  const safeRecord = preparePlainPragmaCodeModeObject(rawVal, true);
  if (!isRecord(safeRecord)) {
    return safeRecord;
  }
  const clean = omitNullAndUndefinedKeys(
    safeRecord,
    PRAGMA_OPTIMIZE_OPTIONAL_KEYS,
  );
  const stripped = stripBlankAliasGroups(clean, [ADMIN_SCH_KEYS]);
  const resolved = moveCodeModeAliases(stripped, {
    database: "schema",
    db: "schema",
    alias: "schema",
  });
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(resolved, "schema", ADMIN_SCH_KEYS);
  }
  return resolved;
}

/** Prepare plain record input for `PragmaSettingsValidationSchema`, enforcing plain objects and resolving aliases. */
export function preprocessPragmaSettingsInput(rawVal: unknown): unknown {
  const safeRecord = preparePlainPragmaCodeModeObject(rawVal, false);
  if (!isRecord(safeRecord)) {
    return safeRecord;
  }
  const clean = omitNullAndUndefinedKeys(
    safeRecord,
    PRAGMA_SETTINGS_OPTIONAL_KEYS,
  );
  const stripped = stripBlankAliasGroups(clean, [
    PRAGMA_NAME_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(
    stripped,
    PRAGMA_SETTINGS_NON_VALUE_ALIASES,
  );
  if (isRecord(resolved)) {
    if (resolved["value"] === undefined) {
      for (const k of PRAGMA_SETTINGS_VALUE_ALIASES) {
        if (resolved[k] !== undefined) {
          Object.defineProperty(resolved, "value", {
            value: resolved[k],
            enumerable: true,
            writable: true,
            configurable: true,
          });
          Reflect.deleteProperty(resolved, k);
          break;
        }
      }
    }
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "pragma",
      PRAGMA_NAME_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      ADMIN_SCH_KEYS,
    );
    if (resolved["value"] !== undefined) {
      const canonValue = coercePragmaValue(resolved["value"]);
      if (canonValue !== INVALID_ADMIN_INPUT) {
        for (const k of PRAGMA_SETTINGS_VALUE_ALIASES) {
          if (k in resolved) {
            const aliasValue = coercePragmaValue(resolved[k]);
            if (
              aliasValue !== INVALID_ADMIN_INPUT &&
              Object.is(aliasValue, canonValue)
            ) {
              Reflect.deleteProperty(resolved, k);
            }
          }
        }
      }
    }
  }
  return resolved;
}

/** Prepare plain record input for `PragmaTableInfoValidationSchema`, enforcing plain objects and resolving aliases. */
export function preprocessPragmaTableInfoInput(rawVal: unknown): unknown {
  const safeRecord = preparePlainPragmaCodeModeObject(rawVal, false);
  if (!isRecord(safeRecord)) {
    return safeRecord;
  }
  const clean = omitNullAndUndefinedKeys(
    safeRecord,
    PRAGMA_TABLE_INFO_OPTIONAL_KEYS,
  );
  // [INVARIANT] Prune blank schema aliases when a valid table is supplied and canonical `schema` is unset.
  const hasValidTable = PRAGMA_TABLE_KEYS.some((k) => {
    const unwrapped = unwrapAdminScalarItem(clean[k]);
    return typeof unwrapped === "string" && unwrapped.trim() !== "";
  });
  if (hasValidTable && clean["schema"] === undefined) {
    for (const k of ["database", "db", "alias"] as const) {
      const unwrapped = unwrapAdminScalarItem(clean[k]);
      if (typeof unwrapped === "string" && unwrapped.trim() === "") {
        Reflect.deleteProperty(clean, k);
      }
    }
  }
  const pre = stripBlankAliasGroups(clean, [
    PRAGMA_TABLE_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, PRAGMA_TABLE_INFO_ALIASES);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "table",
      PRAGMA_TABLE_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "schema",
      ADMIN_SCH_KEYS,
    );
  }
  return resolved;
}
