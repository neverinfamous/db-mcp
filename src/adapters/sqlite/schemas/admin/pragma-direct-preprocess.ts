/**
 * Direct MCP Input Preprocessing & Field Schemas for PRAGMA Optimize and Settings Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, numeric/BigInt coercions, or blank-canonical
 * alias fallbacks, while preserving documented optional `null` -> `undefined`
 * semantics and documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "./admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "./backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "./backup-analyze-preprocess.js";

const PRAGMA_OPTIMIZE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const PRAGMA_OPTIMIZE_DIRECT_SCH_ALIASES = Object.keys(
  PRAGMA_OPTIMIZE_DIRECT_SCH_ALIAS_MAP,
);

const PRAGMA_OPTIMIZE_DIRECT_KEYS = [
  "mask",
  "schema",
  ...PRAGMA_OPTIMIZE_DIRECT_SCH_ALIASES,
] as const;

const PRAGMA_SETTINGS_DIRECT_NAME_ALIAS_MAP: Record<string, string> = {
  name: "pragma",
  setting: "pragma",
};

const PRAGMA_SETTINGS_DIRECT_VALUE_ALIAS_MAP: Record<string, string> = {
  newValue: "value",
  new_value: "value",
  val: "value",
};

const PRAGMA_SETTINGS_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const PRAGMA_SETTINGS_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...PRAGMA_SETTINGS_DIRECT_NAME_ALIAS_MAP,
  ...PRAGMA_SETTINGS_DIRECT_VALUE_ALIAS_MAP,
  ...PRAGMA_SETTINGS_DIRECT_SCH_ALIAS_MAP,
};

const PRAGMA_SETTINGS_DIRECT_NAME_ALIASES = Object.keys(
  PRAGMA_SETTINGS_DIRECT_NAME_ALIAS_MAP,
);

const PRAGMA_SETTINGS_DIRECT_VALUE_ALIASES = Object.keys(
  PRAGMA_SETTINGS_DIRECT_VALUE_ALIAS_MAP,
);

const PRAGMA_SETTINGS_DIRECT_SCH_ALIASES = Object.keys(
  PRAGMA_SETTINGS_DIRECT_SCH_ALIAS_MAP,
);

const PRAGMA_SETTINGS_DIRECT_KEYS = [
  "pragma",
  ...PRAGMA_SETTINGS_DIRECT_NAME_ALIASES,
  "value",
  ...PRAGMA_SETTINGS_DIRECT_VALUE_ALIASES,
  "schema",
  ...PRAGMA_SETTINGS_DIRECT_SCH_ALIASES,
] as const;

/** Registration mask helper preserving `integer` JSON Schema bounds & description while accepting JSON `null`. */
export const OptionalAdminPragmaOptimizeMask = z.preprocess(
  nullToUndefined,
  z
    .number()
    .int("Mask must be an integer")
    .min(0, "Mask must be a non-negative integer")
    .max(
      2147483647,
      "Mask exceeds maximum 32-bit signed integer (2147483647)",
    )
    .optional(),
);

/** Direct MCP `mask` field (literal 32-bit non-negative integer without string/BigInt/container coercion). */
export const pragmaOptimizeDirectMaskField = z
  .number()
  .int("Mask must be an integer")
  .min(0, "Mask must be a non-negative integer")
  .max(
    2147483647,
    "Mask exceeds maximum 32-bit signed integer (2147483647)",
  );

/** Registration scalar value helper preserving JSON Schema union & description while accepting JSON `null`. */
export const OptionalAdminPragmaValue = z.preprocess(
  nullToUndefined,
  z.union([z.string(), z.number(), z.boolean()]).optional(),
);

/** Direct MCP scalar value field (literal string/number/boolean without container or BigInt coercion). */
export const pragmaSettingsDirectValueField = z.union([
  z.string(),
  z.number(),
  z.boolean(),
]);

/** Direct MCP PRAGMA name field preserving exact empty-name validation message without container unwrapping. */
export const pragmaDirectNameField = z
  .string()
  .trim()
  .min(1, "PRAGMA name cannot be empty")
  .max(
    100,
    "PRAGMA name exceeds maximum allowed length of 100 characters",
  );

function normalizeNegativeZeroField(
  obj: Record<string, unknown>,
  key: string,
): void {
  const val = obj[key];
  if (typeof val === "number" && Object.is(val, -0)) {
    obj[key] = 0;
  }
}

export function deduplicateMatchingDirectStringAliases(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canon = obj[canonicalKey];
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  const trimmedCanon = canon.trim();
  for (const k of aliasKeys) {
    const aliasVal = obj[k];
    if (typeof aliasVal === "string" && aliasVal.trim() === trimmedCanon) {
      Reflect.deleteProperty(obj, k);
    }
  }
}

/**
 * Direct MCP preprocessor for `sqlite_pragma_optimize`:
 * Accepts `undefined` (as `{}`) or clean plain objects only, rejects `null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and blank
 * canonical overrides, and resolves documented aliases literally without string/BigInt coercions.
 */
export function preprocessPragmaOptimizeDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    PRAGMA_OPTIMIZE_DIRECT_KEYS,
    PRAGMA_OPTIMIZE_DIRECT_SCH_ALIAS_MAP,
    [{ canonicalKey: "schema", aliasKeys: PRAGMA_OPTIMIZE_DIRECT_SCH_ALIASES }],
  );
  if (isRecord(resolved)) {
    normalizeNegativeZeroField(resolved, "mask");
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      PRAGMA_OPTIMIZE_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_pragma_settings`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles and blank canonical overrides,
 * and resolves documented aliases literally without container or BigInt coercions.
 */
export function preprocessPragmaSettingsDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    PRAGMA_SETTINGS_DIRECT_KEYS,
    PRAGMA_SETTINGS_DIRECT_ALIAS_MAP,
    [
      {
        canonicalKey: "pragma",
        aliasKeys: PRAGMA_SETTINGS_DIRECT_NAME_ALIASES,
      },
      {
        canonicalKey: "schema",
        aliasKeys: PRAGMA_SETTINGS_DIRECT_SCH_ALIASES,
      },
    ],
  );
  if (isRecord(resolved)) {
    for (const key of ["value", ...PRAGMA_SETTINGS_DIRECT_VALUE_ALIASES]) {
      normalizeNegativeZeroField(resolved, key);
    }
    deduplicateMatchingDirectStringAliases(
      resolved,
      "pragma",
      PRAGMA_SETTINGS_DIRECT_NAME_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      PRAGMA_SETTINGS_DIRECT_SCH_ALIASES,
    );
    if (resolved["value"] !== undefined) {
      for (const key of PRAGMA_SETTINGS_DIRECT_VALUE_ALIASES) {
        if (key in resolved && Object.is(resolved[key], resolved["value"])) {
          Reflect.deleteProperty(resolved, key);
        }
      }
    }
  }
  return resolved;
}

const PRAGMA_TABLE_INFO_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  tbl: "table",
  target: "table",
  name: "table",
};

const PRAGMA_TABLE_INFO_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const PRAGMA_TABLE_INFO_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...PRAGMA_TABLE_INFO_DIRECT_TBL_ALIAS_MAP,
  ...PRAGMA_TABLE_INFO_DIRECT_SCH_ALIAS_MAP,
};

const PRAGMA_TABLE_INFO_DIRECT_TBL_ALIASES = Object.keys(
  PRAGMA_TABLE_INFO_DIRECT_TBL_ALIAS_MAP,
);
const PRAGMA_TABLE_INFO_DIRECT_SCH_ALIASES = Object.keys(
  PRAGMA_TABLE_INFO_DIRECT_SCH_ALIAS_MAP,
);
const PRAGMA_TABLE_INFO_DIRECT_KEYS = [
  "table",
  ...PRAGMA_TABLE_INFO_DIRECT_TBL_ALIASES,
  "schema",
  ...PRAGMA_TABLE_INFO_DIRECT_SCH_ALIASES,
] as const;

/**
 * Direct MCP preprocessor for `sqlite_pragma_table_info`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/non-plain
 * objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles, undocumented `snake_case`
 * keys, and blank canonical overrides, and resolves documented aliases literally.
 */
export function preprocessPragmaTableInfoDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return rawVal;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    PRAGMA_TABLE_INFO_DIRECT_KEYS,
    PRAGMA_TABLE_INFO_DIRECT_ALIAS_MAP,
    [
      {
        canonicalKey: "table",
        aliasKeys: PRAGMA_TABLE_INFO_DIRECT_TBL_ALIASES,
      },
      {
        canonicalKey: "schema",
        aliasKeys: PRAGMA_TABLE_INFO_DIRECT_SCH_ALIASES,
      },
    ],
  );
  if (isRecord(resolved)) {
    deduplicateMatchingDirectStringAliases(
      resolved,
      "table",
      PRAGMA_TABLE_INFO_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      PRAGMA_TABLE_INFO_DIRECT_SCH_ALIASES,
    );
  }
  return resolved;
}
