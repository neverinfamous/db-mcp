/**
 * Preprocessing and dual-schema field helpers for `sqlite_dbstat`.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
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
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "../admin/pragma-preprocess.js";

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

export const DBSTAT_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] = [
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
  {
    canonicalKey: "summarize",
    aliasKeys: ["summary", "aggregate", "group"],
    label: "summarize",
  },
  {
    canonicalKey: "limit",
    aliasKeys: ["maxRows", "max_rows", "max", "maxResults", "max_results"],
    label: "limit",
  },
  {
    canonicalKey: "excludeSystemTables",
    aliasKeys: ["excludeSystem", "exclude_system_tables", "exclude_system"],
    label: "excludeSystemTables",
  },
];

/** Reject `includeSystem*` values that contradict the resolved `excludeSystemTables` setting. */
export function rejectConflictingDbStatIncludeKeys(
  data: unknown,
  ctx: z.RefinementCtx,
): void {
  if (!isRecord(data)) {
    return;
  }
  const excludeVal = data["excludeSystemTables"];
  if (typeof excludeVal !== "boolean") {
    return;
  }
  for (const key of DBSTAT_INCLUDE_KEYS) {
    const val = data[key];
    if (typeof val === "boolean" && val !== !excludeVal) {
      ctx.addIssue({
        code: "custom",
        path: [key],
        message: `Conflicting ${key} and excludeSystemTables values: specify only one system-table filter or ensure values agree`,
      });
    }
  }
}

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
    .max(10000, "Limit cannot exceed 10000"),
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
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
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
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
).optional();

const deduplicateMatchingCodeModeAliases = (
  obj: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
  coerceFn: (val: unknown) => unknown,
  isTargetType: (val: unknown) => boolean,
): void => {
  const canonRaw = obj[canonicalKey];
  if (canonRaw === undefined) {
    return;
  }
  const canonCoerced = coerceFn(canonRaw);
  if (!isTargetType(canonCoerced)) {
    return;
  }
  for (const key of aliasKeys) {
    if (!(key in obj)) {
      continue;
    }
    const aliasCoerced = coerceFn(obj[key]);
    if (isTargetType(aliasCoerced) && Object.is(aliasCoerced, canonCoerced)) {
      Reflect.deleteProperty(obj, key);
    }
  }
};

/** Deduplicate include* system-table aliases once `excludeSystemTables` is normalized. */
const reconcileDbStatIncludeAliases = (rec: Record<string, unknown>): void => {
  let promotedIncludeKey: string | undefined;
  if (rec["excludeSystemTables"] === undefined) {
    for (const key of DBSTAT_INCLUDE_KEYS) {
      const rawInc = rec[key];
      if (rawInc === undefined) {
        continue;
      }
      const coerced = coerceOptimizeBoolean(rawInc);
      if (typeof coerced === "boolean") {
        rec["excludeSystemTables"] = !coerced;
        promotedIncludeKey = key;
        Reflect.deleteProperty(rec, key);
        break;
      }
    }
  }
  const canonExclude = coerceOptimizeBoolean(rec["excludeSystemTables"]);
  if (typeof canonExclude !== "boolean") {
    return;
  }
  for (const key of DBSTAT_INCLUDE_KEYS) {
    if (key === promotedIncludeKey || !(key in rec)) {
      continue;
    }
    const coerced = coerceOptimizeBoolean(rec[key]);
    if (typeof coerced === "boolean" && coerced === !canonExclude) {
      Reflect.deleteProperty(rec, key);
    }
  }
};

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
  const resolved = moveCodeModeAliases(pre, DBSTAT_ALIAS_MAP);
  if (!isRecord(resolved)) {
    return resolved;
  }
  deduplicateMatchingCodeModeStringAliases(resolved, "table", DBSTAT_TBL_KEYS);
  deduplicateMatchingCodeModeStringAliases(resolved, "schema", ADMIN_SCH_KEYS);
  deduplicateMatchingCodeModeAliases(
    resolved,
    "summarize",
    ["summary", "aggregate", "group"],
    coerceOptimizeBoolean,
    (v) => typeof v === "boolean",
  );
  deduplicateMatchingCodeModeAliases(
    resolved,
    "excludeSystemTables",
    ["excludeSystem", "exclude_system_tables", "exclude_system"],
    coerceOptimizeBoolean,
    (v) => typeof v === "boolean",
  );
  deduplicateMatchingCodeModeAliases(
    resolved,
    "limit",
    ["maxRows", "max_rows", "max", "maxResults", "max_results"],
    coerceDbStatLimit,
    (v) => typeof v === "number" && Number.isFinite(v),
  );
  reconcileDbStatIncludeAliases(resolved);
  return resolved;
}
