/**
 * Preprocessing and dual-schema field helpers for `sqlite_dbstat`.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { resolveAliasesMoved } from "../../types.js";
import { isDisallowedAdminPrimitive } from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  INVALID_ADMIN_INPUT,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "../admin/backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
  preparePlainAdminObject,
} from "../admin/integrity-optimize-preprocess.js";

const DBSTAT_TBL_KEYS = [
  "table",
  "tableName",
  "table_name",
  "tbl",
  "target",
  "name",
] as const;

const DBSTAT_INCLUDE_KEYS = [
  "includeSystemTables",
  "include_system_tables",
  "includeSystem",
  "include_system",
] as const;

const DBSTAT_OPTIONAL_KEYS = [
  ...DBSTAT_TBL_KEYS,
  ...ADMIN_SCH_KEYS,
  "summarize",
  "summary",
  "aggregate",
  "group",
  "limit",
  "maxRows",
  "max_rows",
  "max",
  "maxResults",
  "max_results",
  "excludeSystemTables",
  "exclude_system_tables",
  "excludeSystem",
  "exclude_system",
  ...DBSTAT_INCLUDE_KEYS,
] as const;

const DBSTAT_ALIAS_MAP: Record<string, string> = {
  tableName: "table",
  table_name: "table",
  tbl: "table",
  target: "table",
  name: "table",
  database: "schema",
  db: "schema",
  alias: "schema",
  excludeSystem: "excludeSystemTables",
  exclude_system_tables: "excludeSystemTables",
  exclude_system: "excludeSystemTables",
  summary: "summarize",
  aggregate: "summarize",
  group: "summarize",
  maxRows: "limit",
  max_rows: "limit",
  max: "limit",
  maxResults: "limit",
  max_results: "limit",
};

const DBSTAT_SNAKE_ALIASES = [
  "table_name",
  "max_rows",
  "max_results",
  "exclude_system_tables",
  "exclude_system",
] as const;

const stripBalancedOuterQuotes = (trimmed: string): string => {
  const q = trimmed.slice(0, 1);
  const hasBalancedQuotes =
    trimmed.length >= 2 &&
    (q === '"' || q === "'" || q === "`") &&
    trimmed.endsWith(q) &&
    !trimmed.slice(1, -1).includes(q);
  return hasBalancedQuotes ? trimmed.slice(1, -1).trim() : trimmed;
};

/** Coerce scalar containers, `null`, safe bigints, and decimal integer strings for `limit`. */
export const coerceDbStatLimit = (rawVal: unknown): unknown => {
  const val = unwrapAdminScalarItem(rawVal);
  if (val === INVALID_ADMIN_INPUT) {
    return INVALID_ADMIN_INPUT;
  }
  if (val === undefined || val === null) {
    return undefined;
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
    const rawTrimmed = val.trim();
    if (rawTrimmed === "") {
      return rawVal;
    }
    const trimmed = stripBalancedOuterQuotes(rawTrimmed);
    // [INVARIANT] Reject empty quoted strings and prefixed non-decimal literals such as `0x10`.
    if (trimmed === "" || /^0[xbo]/i.test(trimmed)) {
      return rawVal;
    }
    const num = Number(trimmed);
    if (Number.isNaN(num)) {
      return rawVal;
    }
    return Object.is(num, -0) ? 0 : num;
  }
  return val;
};

/** Registration and validation integer field for `sqlite_dbstat` `limit` without embedded default. */
export const OptionalDbStatLimit = buildValidatedPreprocessSchema(
  coerceDbStatLimit,
  INVALID_ADMIN_INPUT,
  z
    .number()
    .int()
    .min(1, "Limit must be at least 1")
    .max(10000, "Limit cannot exceed 10000")
    .optional(),
  "Invalid limit: expected an integer between 1 and 10000",
).optional();

/** Handler-side optional table identifier unwrapping clean 1-item containers and rejecting objects. */
export const dbstatTableScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters")
    .optional(),
  "Invalid table name: expected a non-empty string",
).optional();

/** Handler-side optional schema identifier preserving `sqlite_dbstat` error messages. */
export const dbstatSchemaScalarField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters")
    .optional(),
  "Invalid schema name: expected a non-empty string",
).optional();

/** Preprocess handler input for `sqlite_dbstat`: reject non-plain objects and resolve aliases cleanly. */
export function preprocessDbStatInput(rawVal: unknown): unknown {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  const safeObj = preparePlainAdminObject(rawVal);
  if (!isRecord(safeObj)) {
    return safeObj;
  }
  const clean = omitNullAndUndefinedKeys(safeObj, DBSTAT_OPTIONAL_KEYS);
  if (!isRecord(clean)) {
    return clean;
  }
  // [INVARIANT] Prune blank schema aliases when a valid table is supplied and canonical `schema` is unset.
  const hasValidTable = DBSTAT_TBL_KEYS.some((k) => {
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
  const pre = stripBlankAliasGroups(clean, [DBSTAT_TBL_KEYS, ADMIN_SCH_KEYS]);
  const resolved = stripBlankAliasGroups(
    resolveAliasesMoved(pre, DBSTAT_ALIAS_MAP),
    [],
    DBSTAT_SNAKE_ALIASES,
  );
  if (!isRecord(resolved)) {
    return resolved;
  }
  if (resolved["excludeSystemTables"] === undefined) {
    const inc =
      resolved["includeSystemTables"] ??
      resolved["include_system_tables"] ??
      resolved["includeSystem"] ??
      resolved["include_system"];
    if (inc !== undefined) {
      const coerced = coerceOptimizeBoolean(inc);
      resolved["excludeSystemTables"] =
        typeof coerced === "boolean" ? !coerced : inc;
    }
  }
  for (const key of DBSTAT_INCLUDE_KEYS) {
    Reflect.deleteProperty(resolved, key);
  }
  return resolved;
}
