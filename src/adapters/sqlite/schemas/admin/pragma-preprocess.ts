/**
 * Preprocessing and dual-schema helpers for SQLite PRAGMA admin tools
 * (`sqlite_pragma_optimize`, `sqlite_pragma_settings`, and `sqlite_pragma_table_info`).
 */

import type { z } from "zod";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { moveCodeModeAliases } from "./backup-analyze-conflict-helpers.js";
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
} from "./backup-analyze-preprocess.js";
import { coercePragmaValue } from "./pragma-field-schemas.js";

export {
  OptionalPragmaOptimizeMask,
  OptionalPragmaValue,
  pragmaNameScalarField,
  pragmaSchemaScalarField,
  pragmaTableScalarField,
} from "./pragma-field-schemas.js";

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

function deduplicatePragmaValueAliases(
  resolved: Record<string, unknown>,
): void {
  if (resolved["value"] === undefined) {
    return;
  }
  const canonValue = coercePragmaValue(resolved["value"]);
  if (canonValue === INVALID_ADMIN_INPUT) {
    return;
  }
  for (const k of PRAGMA_SETTINGS_VALUE_ALIASES) {
    if (!(k in resolved)) continue;
    const aliasValue = coercePragmaValue(resolved[k]);
    if (aliasValue !== INVALID_ADMIN_INPUT && Object.is(aliasValue, canonValue)) {
      Reflect.deleteProperty(resolved, k);
    }
  }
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
    deduplicatePragmaValueAliases(resolved);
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
