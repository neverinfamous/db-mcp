/**
 * Dual-schema preprocessing and field validation helpers for `sqlite_virtual_table_info`
 * and `sqlite_drop_virtual_table`.
 *
 * Isolates non-plain-object guards, container unwrapping, blank/null field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions.
 */

import { z } from "zod";
import { isRecord } from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
  isDisallowedAdminPrimitive,
} from "../admin/admin-input-guards.js";
import { hasSparseArrayHole } from "../admin/backup-analyze-container.js";
import {
  ADMIN_SCH_KEYS,
  INVALID_ADMIN_INPUT,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "../admin/backup-analyze-preprocess.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
} from "../admin/integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "../admin/pragma-preprocess.js";
import { vtableTableAliasKeys } from "./outputs-and-helpers.js";
import {
  unwrapVtableContainer,
  VTABLE_DROP_IF_EXISTS_ALIASES,
  VTABLE_INFO_TABLE_KEYS,
} from "./vtable-info-drop-container.js";

const VTABLE_INFO_OPTIONAL_KEYS = [
  ...VTABLE_INFO_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
] as const;

const VTABLE_DROP_OPTIONAL_KEYS = [
  ...VTABLE_INFO_OPTIONAL_KEYS,
  "ifExists",
  ...VTABLE_DROP_IF_EXISTS_ALIASES,
] as const;

export const VTABLE_INFO_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "tableName",
      aliasKeys: vtableTableAliasKeys,
      label: "tableName",
    },
    {
      canonicalKey: "schema",
      aliasKeys: ["database", "db", "alias"],
      label: "schema",
    },
  ];

export const VTABLE_DROP_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    ...VTABLE_INFO_CONFLICT_GROUPS,
    {
      canonicalKey: "ifExists",
      aliasKeys: VTABLE_DROP_IF_EXISTS_ALIASES,
      label: "ifExists",
    },
  ];

const VTABLE_INFO_ALIAS_MAP: Record<string, string> = {
  table_name: "tableName",
  table: "tableName",
  tbl: "tableName",
  name: "tableName",
  vtable: "tableName",
  virtualTable: "tableName",
  virtual_table: "tableName",
  target: "tableName",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const VTABLE_DROP_ALIAS_MAP: Record<string, string> = {
  ...VTABLE_INFO_ALIAS_MAP,
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
};

const unwrapVtableTableScalar = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenAdminOwnKeys(rawVal)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapScalarFieldOrRejectObject(rawVal, false);
};

/** Validated required virtual table name field preserving quoted identifiers while rejecting objects/dirty/sparse/nested containers. */
export const vtableInfoDropTableField = buildValidatedPreprocessSchema(
  unwrapVtableTableScalar,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

const coerceDropBooleanField = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (
    typeof rawVal === "object" &&
    rawVal !== null &&
    hasForbiddenAdminOwnKeys(rawVal)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const unwrapped = unwrapAdminScalarItem(rawVal);
  if (
    unwrapped === INVALID_ADMIN_INPUT ||
    unwrapped === undefined ||
    unwrapped === null ||
    typeof unwrapped === "symbol" ||
    typeof unwrapped === "function" ||
    (typeof unwrapped === "object" && unwrapped !== null)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  return coerceOptimizeBoolean(unwrapped);
};

/** Handler-side optional `ifExists` flag with false default; keeps blank, nullish, and empty containers invalid. */
export const DropIfExistsField = buildValidatedPreprocessSchema(
  coerceDropBooleanField,
  INVALID_ADMIN_INPUT,
  z.boolean(),
  "Invalid ifExists value: expected a boolean",
)
  .optional()
  .default(false);

/** Handler-side optional `ignoreMissing` boolean alias; keeps blank, nullish, and empty containers invalid. */
export const DropIgnoreMissingField = buildValidatedPreprocessSchema(
  coerceDropBooleanField,
  INVALID_ADMIN_INPUT,
  z.boolean(),
  "Invalid ignoreMissing value: expected a boolean",
).optional();

const unwrapVtableInfoContainer = (rawVal: unknown): unknown =>
  unwrapVtableContainer(rawVal, false, coerceDropBooleanField);

const unwrapDropVtableContainer = (rawVal: unknown): unknown =>
  unwrapVtableContainer(rawVal, true, coerceDropBooleanField);

const deduplicateMatchingDropBooleans = (
  obj: Record<string, unknown>,
): void => {
  const canonCoerced = coerceDropBooleanField(obj["ifExists"]);
  if (typeof canonCoerced !== "boolean") {
    return;
  }
  for (const k of VTABLE_DROP_IF_EXISTS_ALIASES) {
    if (!(k in obj)) continue;
    const aliasCoerced = coerceDropBooleanField(obj[k]);
    if (typeof aliasCoerced === "boolean" && Object.is(aliasCoerced, canonCoerced)) {
      Reflect.deleteProperty(obj, k);
    }
  }
};

const normalizeVtableRecord = (
  rawVal: unknown,
  unwrapContainer: (val: unknown) => unknown,
  optionalKeys: readonly string[],
  aliasMap: Record<string, string>,
  allowBigInt: boolean,
): unknown => {
  if (isDisallowedAdminPrimitive(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  if (rawVal === undefined) {
    return {};
  }
  if (rawVal === null || typeof rawVal !== "object") {
    return rawVal;
  }
  if (
    hasForbiddenAdminOwnKeys(rawVal) ||
    hasDirtyAdminValue(rawVal, new WeakSet(), true, allowBigInt)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapContainer(rawVal);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const clean = omitNullAndUndefinedKeys(candidate, optionalKeys);
  if (!isRecord(clean)) {
    return clean;
  }
  // [INVARIANT] Prune blank schema aliases when a valid table target is supplied and canonical `schema` is unset.
  const hasValidTable = VTABLE_INFO_TABLE_KEYS.some((k) => {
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
    VTABLE_INFO_TABLE_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, aliasMap);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModeStringAliases(
      resolved,
      "tableName",
      VTABLE_INFO_TABLE_KEYS,
    );
    deduplicateMatchingCodeModeStringAliases(resolved, "schema", ADMIN_SCH_KEYS);
    if (allowBigInt) {
      deduplicateMatchingDropBooleans(resolved);
    }
  }
  return resolved;
};

/** Normalize container/positional args, blank/null fields, and aliases for `sqlite_virtual_table_info`. */
export const preprocessVirtualTableInfoInput = (rawVal: unknown): unknown =>
  normalizeVtableRecord(
    rawVal,
    unwrapVtableInfoContainer,
    VTABLE_INFO_OPTIONAL_KEYS,
    VTABLE_INFO_ALIAS_MAP,
    false,
  );

/** Normalize container/positional args, blank/null fields, and aliases for `sqlite_drop_virtual_table`. */
export const preprocessDropVirtualTableInput = (rawVal: unknown): unknown =>
  normalizeVtableRecord(
    rawVal,
    unwrapDropVtableContainer,
    VTABLE_DROP_OPTIONAL_KEYS,
    VTABLE_DROP_ALIAS_MAP,
    true,
  );
