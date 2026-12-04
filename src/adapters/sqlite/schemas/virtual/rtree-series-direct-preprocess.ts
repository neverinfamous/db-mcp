/**
 * Direct MCP Input Preprocessing & Field Schemas for R-Tree & Series Table Tools
 *
 * Validates Direct MCP plain-object inputs literally without Code Mode
 * container unwrapping, quote stripping, numeric/BigInt string coercions,
 * blank canonical overrides, omitted-table dotted derivation, or undocumented
 * `snake_case` keys, while preserving documented optional `null` -> `undefined`
 * semantics and documented registration aliases.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { isDisallowedAdminPrimitive } from "../admin/admin-input-guards.js";
import { preprocessDirectPlainAliasRecord } from "../admin/backup-analyze-direct-preprocess.js";
import {
  INVALID_ADMIN_INPUT,
  nullToUndefined,
} from "../admin/backup-analyze-preprocess.js";
import { deduplicateMatchingDirectStringAliases } from "../admin/pragma-direct-preprocess.js";

const RTREE_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  table: "tableName",
  tbl: "tableName",
  name: "tableName",
  vtable: "tableName",
  virtualTable: "tableName",
  target: "tableName",
};

const RTREE_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  database: "schema",
  db: "schema",
  alias: "schema",
};

const RTREE_DIRECT_DIM_ALIAS_MAP: Record<string, string> = {
  dims: "dimensions",
  dimension: "dimensions",
  dim: "dimensions",
};

const RTREE_DIRECT_ID_COL_ALIAS_MAP: Record<string, string> = {
  idCol: "idColumn",
  id: "idColumn",
  pk: "idColumn",
  primaryKey: "idColumn",
  column: "idColumn",
  columnName: "idColumn",
  col: "idColumn",
  colName: "idColumn",
  field: "idColumn",
};

const RTREE_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...RTREE_DIRECT_TBL_ALIAS_MAP,
  ...RTREE_DIRECT_SCH_ALIAS_MAP,
  ...RTREE_DIRECT_DIM_ALIAS_MAP,
  ...RTREE_DIRECT_ID_COL_ALIAS_MAP,
};

const RTREE_DIRECT_TBL_ALIASES = Object.keys(RTREE_DIRECT_TBL_ALIAS_MAP);
const RTREE_DIRECT_SCH_ALIASES = Object.keys(RTREE_DIRECT_SCH_ALIAS_MAP);
const RTREE_DIRECT_DIM_ALIASES = Object.keys(RTREE_DIRECT_DIM_ALIAS_MAP);
const RTREE_DIRECT_ID_COL_ALIASES = Object.keys(RTREE_DIRECT_ID_COL_ALIAS_MAP);

const RTREE_DIRECT_KEYS = [
  "tableName",
  ...RTREE_DIRECT_TBL_ALIASES,
  "schema",
  ...RTREE_DIRECT_SCH_ALIASES,
  "dimensions",
  ...RTREE_DIRECT_DIM_ALIASES,
  "idColumn",
  ...RTREE_DIRECT_ID_COL_ALIASES,
] as const;

const RTREE_DIRECT_GROUPS = [
  { canonicalKey: "tableName", aliasKeys: RTREE_DIRECT_TBL_ALIASES },
  { canonicalKey: "schema", aliasKeys: RTREE_DIRECT_SCH_ALIASES },
  { canonicalKey: "idColumn", aliasKeys: RTREE_DIRECT_ID_COL_ALIASES },
] as const;

const SERIES_DIRECT_TBL_ALIAS_MAP: Record<string, string> = {
  ...RTREE_DIRECT_TBL_ALIAS_MAP,
};

const SERIES_DIRECT_SCH_ALIAS_MAP: Record<string, string> = {
  ...RTREE_DIRECT_SCH_ALIAS_MAP,
};

const SERIES_DIRECT_START_ALIAS_MAP: Record<string, string> = {
  from: "start",
};

const SERIES_DIRECT_STOP_ALIAS_MAP: Record<string, string> = {
  to: "stop",
  end: "stop",
};

const SERIES_DIRECT_STEP_ALIAS_MAP: Record<string, string> = {
  increment: "step",
  by: "step",
  stepSize: "step",
};

const SERIES_DIRECT_COL_ALIAS_MAP: Record<string, string> = {
  column: "columnName",
  col: "columnName",
  colName: "columnName",
  field: "columnName",
  idColumn: "columnName",
  idCol: "columnName",
  id: "columnName",
  pk: "columnName",
  primaryKey: "columnName",
};

const SERIES_DIRECT_ALIAS_MAP: Record<string, string> = {
  ...SERIES_DIRECT_TBL_ALIAS_MAP,
  ...SERIES_DIRECT_SCH_ALIAS_MAP,
  ...SERIES_DIRECT_START_ALIAS_MAP,
  ...SERIES_DIRECT_STOP_ALIAS_MAP,
  ...SERIES_DIRECT_STEP_ALIAS_MAP,
  ...SERIES_DIRECT_COL_ALIAS_MAP,
};

const SERIES_DIRECT_TBL_ALIASES = Object.keys(SERIES_DIRECT_TBL_ALIAS_MAP);
const SERIES_DIRECT_SCH_ALIASES = Object.keys(SERIES_DIRECT_SCH_ALIAS_MAP);
const SERIES_DIRECT_START_ALIASES = Object.keys(SERIES_DIRECT_START_ALIAS_MAP);
const SERIES_DIRECT_STOP_ALIASES = Object.keys(SERIES_DIRECT_STOP_ALIAS_MAP);
const SERIES_DIRECT_STEP_ALIASES = Object.keys(SERIES_DIRECT_STEP_ALIAS_MAP);
const SERIES_DIRECT_COL_ALIASES = Object.keys(SERIES_DIRECT_COL_ALIAS_MAP);

const SERIES_DIRECT_NUMERIC_KEYS = [
  "start",
  ...SERIES_DIRECT_START_ALIASES,
  "stop",
  ...SERIES_DIRECT_STOP_ALIASES,
  "step",
  ...SERIES_DIRECT_STEP_ALIASES,
] as const;

const SERIES_DIRECT_KEYS = [
  "tableName",
  ...SERIES_DIRECT_TBL_ALIASES,
  "schema",
  ...SERIES_DIRECT_SCH_ALIASES,
  ...SERIES_DIRECT_NUMERIC_KEYS,
  "columnName",
  ...SERIES_DIRECT_COL_ALIASES,
] as const;

const SERIES_DIRECT_GROUPS = [
  { canonicalKey: "tableName", aliasKeys: SERIES_DIRECT_TBL_ALIASES },
  { canonicalKey: "schema", aliasKeys: SERIES_DIRECT_SCH_ALIASES },
  { canonicalKey: "columnName", aliasKeys: SERIES_DIRECT_COL_ALIASES },
] as const;

/** Registration field helper preserving `integer` JSON Schema bounds while accepting JSON `null`. */
export const OptionalAdminRtreeDimensions = z.preprocess(
  nullToUndefined,
  z
    .number()
    .int()
    .min(1, "Dimensions must be at least 1")
    .max(5, "Dimensions cannot exceed 5")
    .optional(),
);

const safeSeriesIntBase = z
  .number()
  .int()
  .refine((val) => Number.isSafeInteger(val), {
    message: "Value must be a safe integer",
  });

/** Registration field helper preserving `integer` JSON Schema type while accepting JSON `null`. */
export const OptionalAdminSeriesInt = z.preprocess(
  nullToUndefined,
  safeSeriesIntBase.optional(),
);

/** Direct MCP table identifier field (literal string, no container unwrapping). */
export const rtreeSeriesDirectTableNameField = z
  .string()
  .trim()
  .min(1, "Table name cannot be empty")
  .max(100, "Table name exceeds maximum allowed length of 100 characters");

/** Direct MCP optional schema identifier field (literal string, no container unwrapping). */
export const rtreeSeriesDirectSchemaField = z
  .string()
  .trim()
  .min(1, "Schema name cannot be empty")
  .max(100, "Schema name exceeds maximum allowed length of 100 characters");

/** Direct MCP optional column identifier field (literal string, no container unwrapping). */
export const rtreeSeriesDirectColumnField = z
  .string()
  .trim()
  .min(1, "Column name cannot be empty")
  .max(100, "Column name exceeds maximum allowed length of 100 characters");

/** Direct MCP R-Tree `dimensions` field (literal integer 1..5 without string/BigInt/container coercion). */
export const rtreeDirectDimensionsField = z
  .number()
  .int()
  .min(1, "Dimensions must be at least 1")
  .max(5, "Dimensions cannot exceed 5");

/** Direct MCP series integer field (literal safe integer without string/BigInt/container coercion). */
export const seriesDirectIntField = safeSeriesIntBase;

/** Direct MCP series `step` field (literal non-zero integer without string/BigInt/container coercion). */
export const seriesDirectNonZeroStepField = safeSeriesIntBase.refine(
  (val) => val !== 0,
  { message: "Step cannot be zero" },
);

function normalizeNegZeroKeys(
  obj: Record<string, unknown>,
  keys: readonly string[],
): void {
  for (const key of keys) {
    if (Object.is(obj[key], -0)) {
      obj[key] = 0;
    }
  }
}

function deduplicateMatchingDirectNumericAliases(
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void {
  const canon = obj[canonicalKey];
  if (typeof canon !== "number") {
    return;
  }
  for (const key of aliasKeys) {
    if (key in obj && Object.is(obj[key], canon)) {
      Reflect.deleteProperty(obj, key);
    }
  }
}

/**
 * Direct MCP preprocessor for `sqlite_create_rtree_table`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles,
 * undocumented `snake_case` keys, numeric string/`BigInt` coercions, and
 * blank canonical overrides, and resolves documented registration aliases literally.
 */
export function preprocessCreateRtreeDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal) || rawVal === undefined) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    RTREE_DIRECT_KEYS,
    RTREE_DIRECT_ALIAS_MAP,
    RTREE_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    normalizeNegZeroKeys(resolved, ["dimensions", ...RTREE_DIRECT_DIM_ALIASES]);
    deduplicateMatchingDirectNumericAliases(
      resolved,
      "dimensions",
      RTREE_DIRECT_DIM_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "tableName",
      RTREE_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      RTREE_DIRECT_SCH_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "idColumn",
      RTREE_DIRECT_ID_COL_ALIASES,
    );
  }
  return resolved;
}

/**
 * Direct MCP preprocessor for `sqlite_create_series_table`:
 * Accepts clean plain objects only, rejects `undefined`/`null`/containers/
 * non-plain objects/Symbols/`__proto__`/`constructor`/`prototype`/cycles,
 * undocumented `snake_case` keys, numeric string/`BigInt` coercions, and
 * blank canonical overrides, and resolves documented registration aliases literally.
 */
export function preprocessCreateSeriesDirectInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal) || rawVal === undefined) {
    return INVALID_ADMIN_INPUT;
  }
  const resolved = preprocessDirectPlainAliasRecord(
    rawVal,
    SERIES_DIRECT_KEYS,
    SERIES_DIRECT_ALIAS_MAP,
    SERIES_DIRECT_GROUPS,
  );
  if (isRecord(resolved)) {
    normalizeNegZeroKeys(resolved, SERIES_DIRECT_NUMERIC_KEYS);
    deduplicateMatchingDirectNumericAliases(
      resolved,
      "start",
      SERIES_DIRECT_START_ALIASES,
    );
    deduplicateMatchingDirectNumericAliases(
      resolved,
      "stop",
      SERIES_DIRECT_STOP_ALIASES,
    );
    deduplicateMatchingDirectNumericAliases(
      resolved,
      "step",
      SERIES_DIRECT_STEP_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "tableName",
      SERIES_DIRECT_TBL_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "schema",
      SERIES_DIRECT_SCH_ALIASES,
    );
    deduplicateMatchingDirectStringAliases(
      resolved,
      "columnName",
      SERIES_DIRECT_COL_ALIASES,
    );
  }
  return resolved;
}
