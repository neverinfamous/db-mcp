/**
 * Dual-schema preprocessing and field validation helpers for `sqlite_virtual_table_info`
 * and `sqlite_drop_virtual_table`.
 *
 * Isolates non-plain-object guards, container unwrapping, blank/null field
 * stripping, and alias resolution so exported MCP registration schemas remain
 * pure `.strict()` `ZodObject` definitions.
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
  isDisallowedAdminPrimitive,
} from "../admin/admin-input-guards.js";
import {
  ADMIN_SCH_KEYS,
  copySafePlainRecord,
  extractSafeMapRecord,
  INVALID_ADMIN_INPUT,
  isMapValue,
  isSetValue,
  isUnknownArray,
  stripBlankAliasGroups,
  unwrapAdminScalarItem,
  unwrapScalarFieldOrRejectObject,
} from "../admin/backup-analyze-preprocess.js";
import {
  coerceOptimizeBoolean,
  omitNullAndUndefinedKeys,
} from "../admin/integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "../admin/pragma-preprocess.js";
import { vtableTableAliasKeys } from "./outputs-and-helpers.js";

const VTABLE_INFO_TABLE_KEYS = ["tableName", ...vtableTableAliasKeys] as const;

const VTABLE_INFO_OPTIONAL_KEYS = [
  ...VTABLE_INFO_TABLE_KEYS,
  ...ADMIN_SCH_KEYS,
] as const;

const VTABLE_DROP_IF_EXISTS_ALIASES = [
  "if_exists",
  "ignoreMissing",
  "ignore_missing",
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

/** Validated required virtual table name field preserving quoted identifiers while rejecting objects/dirty containers. */
export const vtableInfoDropTableField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Table name cannot be empty")
    .max(100, "Table name exceeds maximum allowed length of 100 characters"),
  "Invalid table name: expected a non-empty string",
);

const coerceDropBooleanField = (rawVal: unknown): unknown => {
  const coerced = coerceOptimizeBoolean(rawVal);
  if (typeof coerced === "object" && coerced !== null) {
    return INVALID_ADMIN_INPUT;
  }
  return coerced;
};

/** Handler-side optional `ifExists` flag with false default; keeps blank strings invalid. */
export const DropIfExistsField = buildValidatedPreprocessSchema(
  coerceDropBooleanField,
  INVALID_ADMIN_INPUT,
  z.boolean().optional().default(false),
  "Invalid ifExists value: expected a boolean",
).default(false);

/** Handler-side optional `ignoreMissing` boolean alias; keeps blank strings invalid. */
export const DropIgnoreMissingField = buildValidatedPreprocessSchema(
  coerceDropBooleanField,
  INVALID_ADMIN_INPUT,
  z.boolean().optional(),
  "Invalid ignoreMissing value: expected a boolean",
).optional();

const cleanVtableStr = (v: unknown): string =>
  typeof v === "string"
    ? v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase()
    : "";

const isVtableSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

const isVtableBoolLike = (v: unknown): boolean =>
  typeof v === "boolean" ||
  v === 1 ||
  v === 0 ||
  v === 1n ||
  v === 0n ||
  (typeof v === "string" &&
    ["true", "false", "1", "0", "yes", "no", "on", "off"].includes(
      v
        .trim()
        .replace(/^["'`]|["'`]$/g, "")
        .trim()
        .toLowerCase(),
    ));

const isSafeScalarOrCollection = (val: unknown): boolean =>
  typeof val !== "object" ||
  val === null ||
  Array.isArray(val) ||
  isSetValue(val);

const extractSafeContainerList = (rawVal: unknown): unknown[] | symbol | undefined => {
  if (!isUnknownArray(rawVal) && !isSetValue(rawVal)) {
    return undefined;
  }
  if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
    return INVALID_ADMIN_INPUT;
  }
  const listVal = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
  return listVal.some((a) => a !== undefined && a !== null)
    ? listVal.filter((a) => a !== undefined && a !== null)
    : listVal;
};

const pickSchemaOrTableOrder = (first: string, second: string): Record<string, unknown> =>
  isVtableSchemaFirstPair(cleanVtableStr(first), cleanVtableStr(second))
    ? { schema: first, tableName: second }
    : { tableName: first, schema: second };

const mergePositionalField = (
  record: Record<string, unknown>,
  key: string,
  val: unknown,
): Record<string, unknown> | symbol => {
  const existing = record[key];
  if (existing !== undefined && existing !== null) {
    const existingScalar = unwrapAdminScalarItem(existing);
    const valScalar = unwrapAdminScalarItem(val);
    if (
      typeof existingScalar !== "string" ||
      typeof valScalar !== "string" ||
      existingScalar.trim() !== valScalar.trim()
    ) {
      return INVALID_ADMIN_INPUT;
    }
  }
  return { ...record, [key]: val };
};

const unwrapVtableInfoContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  const filtered = extractSafeContainerList(rawVal);
  if (typeof filtered === "symbol") {
    return filtered;
  }
  if (filtered !== undefined) {
    if (filtered.length === 0) {
      return {};
    }
    if (filtered.length === 1) {
      const first = filtered[0];
      if (isPlainZeroArgObject(first)) {
        return copySafePlainRecord(first);
      }
      return isSafeScalarOrCollection(first)
        ? { tableName: first }
        : INVALID_ADMIN_INPUT;
    }
    if (filtered.length === 2) {
      const [first, second] = filtered;
      if (isPlainZeroArgObject(first)) {
        if (typeof second !== "string") {
          return INVALID_ADMIN_INPUT;
        }
        const safeFirst = copySafePlainRecord(first);
        return typeof safeFirst === "symbol"
          ? safeFirst
          : mergePositionalField(safeFirst, "tableName", second);
      }
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      if (isPlainZeroArgObject(second)) {
        if (typeof first !== "string") {
          return INVALID_ADMIN_INPUT;
        }
        const safeSecond = copySafePlainRecord(second);
        if (typeof safeSecond === "symbol") {
          return safeSecond;
        }
        const s0 = cleanVtableStr(first);
        const hasSchemaKey = ADMIN_SCH_KEYS.some(
          (k) => typeof safeSecond[k] === "string" && safeSecond[k].trim() !== "",
        );
        const hasTableKey = VTABLE_INFO_TABLE_KEYS.some(
          (k) => typeof safeSecond[k] === "string" && safeSecond[k].trim() !== "",
        );
        const assignKey =
          !hasSchemaKey && (s0 === "main" || s0 === "temp" || hasTableKey)
            ? "schema"
            : "tableName";
        return mergePositionalField(safeSecond, assignKey, first);
      }
      if (!isSafeScalarOrCollection(second)) {
        return INVALID_ADMIN_INPUT;
      }
      if (typeof first === "string" && typeof second === "string") {
        return pickSchemaOrTableOrder(first, second);
      }
      return { tableName: first, schema: second };
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

const unwrapDropVtableContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  const filtered = extractSafeContainerList(rawVal);
  if (typeof filtered === "symbol") {
    return filtered;
  }
  if (filtered !== undefined) {
    if (filtered.length === 0) {
      return {};
    }
    if (filtered.length === 1) {
      const first = filtered[0];
      if (isPlainZeroArgObject(first)) {
        return copySafePlainRecord(first);
      }
      return isSafeScalarOrCollection(first)
        ? { tableName: first }
        : INVALID_ADMIN_INPUT;
    }
    if (filtered.length === 2) {
      const [first, second] = filtered;
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      if (isPlainZeroArgObject(second)) {
        const safeSecond = copySafePlainRecord(second);
        return typeof safeSecond === "symbol"
          ? safeSecond
          : mergePositionalField(safeSecond, "tableName", first);
      }
      if (!isSafeScalarOrCollection(second)) {
        return INVALID_ADMIN_INPUT;
      }
      if (isVtableBoolLike(first) && typeof second === "string") {
        return { ifExists: first, tableName: second };
      }
      if (typeof first === "string" && isVtableBoolLike(second)) {
        return { tableName: first, ifExists: second };
      }
      if (typeof first === "string" && typeof second === "string") {
        return pickSchemaOrTableOrder(first, second);
      }
      return { tableName: first, ifExists: second };
    }
    if (filtered.length === 3) {
      const [first, second, third] = filtered;
      if (
        !isSafeScalarOrCollection(first) ||
        !isSafeScalarOrCollection(second) ||
        !isSafeScalarOrCollection(third)
      ) {
        return INVALID_ADMIN_INPUT;
      }
      if (
        isVtableBoolLike(first) &&
        typeof second === "string" &&
        typeof third === "string"
      ) {
        return { ifExists: first, ...pickSchemaOrTableOrder(second, third) };
      }
      if (
        typeof first === "string" &&
        isVtableBoolLike(second) &&
        typeof third === "string"
      ) {
        return { ifExists: second, ...pickSchemaOrTableOrder(first, third) };
      }
      if (typeof first === "string" && typeof second === "string") {
        return { ...pickSchemaOrTableOrder(first, second), ifExists: third };
      }
      return INVALID_ADMIN_INPUT;
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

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
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, allowBigInt)) {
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
  const resolved = resolveAliasesMoved(pre, aliasMap);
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
