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
} from "../admin/admin-input-guards.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
import { hasSparseArrayHole } from "../admin/backup-analyze-container.js";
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
import { omitNullAndUndefinedKeys } from "../admin/integrity-optimize-preprocess.js";
import {
  deduplicateMatchingCodeModeStringAliases,
  type PragmaAliasConflictGroup,
} from "../admin/pragma-preprocess.js";

const LIST_VTABLE_PATTERN_KEYS = [
  "pattern",
  "filter",
  "like",
  "query",
  "search",
  "name",
  "tableName",
  "table_name",
  "table",
  "tbl",
  "vtable",
  "virtualTable",
  "virtual_table",
  "target",
  "where",
  "whereClause",
  "where_clause",
] as const;

const LIST_VTABLE_OPTIONAL_KEYS = [
  ...LIST_VTABLE_PATTERN_KEYS,
  ...ADMIN_SCH_KEYS,
] as const;

const LIST_VTABLE_PATTERN_ALIASES = LIST_VTABLE_PATTERN_KEYS.filter(
  (k) => k !== "pattern",
);

export const LIST_VTABLE_CONFLICT_GROUPS: readonly PragmaAliasConflictGroup[] =
  [
    {
      canonicalKey: "pattern",
      aliasKeys: LIST_VTABLE_PATTERN_ALIASES,
      label: "pattern",
    },
    {
      canonicalKey: "schema",
      aliasKeys: ["database", "db", "alias"],
      label: "schema",
    },
  ];

const LIST_VTABLE_ALIAS_MAP = {
  filter: "pattern",
  like: "pattern",
  query: "pattern",
  search: "pattern",
  name: "pattern",
  tableName: "pattern",
  table_name: "pattern",
  table: "pattern",
  tbl: "pattern",
  vtable: "pattern",
  virtualTable: "pattern",
  virtual_table: "pattern",
  target: "pattern",
  where: "pattern",
  whereClause: "pattern",
  where_clause: "pattern",
  database: "schema",
  db: "schema",
  alias: "schema",
} as const;

const unwrapVtableScalarString = (rawVal: unknown): unknown => {
  if (isUnknownArray(rawVal) && hasSparseArrayHole(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return unwrapScalarFieldOrRejectObject(rawVal, false);
};

export const listVtablePatternField = buildValidatedPreprocessSchema(
  unwrapVtableScalarString,
  INVALID_ADMIN_INPUT,
  z.string().max(1000, "Pattern is too long"),
  "Invalid pattern: expected a string",
).optional();

export const listVtableValidatedSchemaField = buildValidatedPreprocessSchema(
  unwrapVtableScalarString,
  INVALID_ADMIN_INPUT,
  z
    .string()
    .trim()
    .min(1, "Schema name cannot be empty")
    .max(100, "Schema name exceeds maximum allowed length of 100 characters"),
  "Invalid schema name: expected a non-empty string",
).optional();

const cleanVtableStr = (val: unknown): string =>
  typeof val === "string"
    ? val.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";

const extractSafeVtableOptionsRecord = (
  val: unknown,
): Record<string, unknown> | symbol | undefined => {
  if (isPlainZeroArgObject(val)) {
    return copySafePlainRecord(val);
  }
  if (isMapValue(val)) {
    return extractSafeMapRecord(val);
  }
  return undefined;
};

const checkTargetGroupVsPositional = (
  strippedSecond: Record<string, unknown>,
  targetGroup: readonly string[],
  first: string,
  trimCompare: boolean,
): boolean => {
  const firstCmp = trimCompare ? first.trim() : first;
  for (const k of targetGroup) {
    if (!Object.hasOwn(strippedSecond, k)) continue;
    const rawAliasVal = strippedSecond[k];
    if (rawAliasVal === undefined || rawAliasVal === null) continue;
    const secondVal = unwrapAdminScalarItem(rawAliasVal);
    if (typeof secondVal !== "string" || secondVal.trim() === "") {
      return false;
    }
    const secondCmp = trimCompare ? secondVal.trim() : secondVal;
    if (secondCmp !== firstCmp) {
      return false;
    }
  }
  return true;
};

const mergeListVtablePositionalAndOptions = (
  first: string,
  safeSecond: Record<string, unknown>,
): Record<string, unknown> | symbol => {
  const firstClean = cleanVtableStr(first);
  const firstIsKnownSchema =
    !first.includes("%") &&
    !first.includes("*") &&
    (firstClean === "main" || firstClean === "temp");

  const strippedSecond = stripBlankAliasGroups(safeSecond, [
    LIST_VTABLE_PATTERN_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  if (!isRecord(strippedSecond)) {
    return INVALID_ADMIN_INPUT;
  }

  if (firstIsKnownSchema) {
    if (!checkTargetGroupVsPositional(strippedSecond, ADMIN_SCH_KEYS, first, true)) {
      return INVALID_ADMIN_INPUT;
    }
    return { ...strippedSecond, schema: first };
  }

  if (first.trim() === "") {
    for (const k of LIST_VTABLE_PATTERN_KEYS) {
      if (
        Object.hasOwn(safeSecond, k) &&
        safeSecond[k] !== undefined &&
        safeSecond[k] !== null
      ) {
        return INVALID_ADMIN_INPUT;
      }
    }
  } else if (
    !checkTargetGroupVsPositional(
      strippedSecond,
      LIST_VTABLE_PATTERN_KEYS,
      first,
      false,
    )
  ) {
    return INVALID_ADMIN_INPUT;
  }

  for (const k of ADMIN_SCH_KEYS) {
    if (!Object.hasOwn(strippedSecond, k)) continue;
    const rawSch = strippedSecond[k];
    if (rawSch === undefined || rawSch === null) continue;
    const unwrappedSch = unwrapAdminScalarItem(rawSch);
    if (typeof unwrappedSch === "string" && unwrappedSch.trim() === "") {
      return INVALID_ADMIN_INPUT;
    }
  }
  return { ...strippedSecond, pattern: first };
};

const unwrapListVtableContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    const isArr = isUnknownArray(rawVal);
    if (
      hasExtraContainerProperties(rawVal, isArr) ||
      (isArr && hasSparseArrayHole(rawVal))
    ) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isArr ? rawVal : Array.from(rawVal);
    if (rawList.some((x) => x === null || x === undefined)) {
      return INVALID_ADMIN_INPUT;
    }
    if (rawList.length === 0) {
      return {};
    }
    if (rawList.length === 1) {
      const first = rawList[0];
      const rec = extractSafeVtableOptionsRecord(first);
      if (rec !== undefined) {
        return rec;
      }
      if (typeof first !== "string") {
        return INVALID_ADMIN_INPUT;
      }
      if (["main", "temp"].includes(cleanVtableStr(first))) {
        return { schema: first };
      }
      return { pattern: first };
    }
    if (rawList.length === 2) {
      const [first, second] = rawList;
      if (typeof first !== "string") {
        return INVALID_ADMIN_INPUT;
      }
      const secondRec = extractSafeVtableOptionsRecord(second);
      if (secondRec !== undefined) {
        if (typeof secondRec === "symbol") {
          return secondRec;
        }
        return mergeListVtablePositionalAndOptions(first, secondRec);
      }
      if (typeof second !== "string") {
        return INVALID_ADMIN_INPUT;
      }
      const s0 = cleanVtableStr(first);
      const s1 = cleanVtableStr(second);
      const isSchemaFirst =
        ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
        (!first.includes("%") &&
          !first.includes("*") &&
          (second.includes("%") || second.includes("*"))) ||
        (!s0.includes(".") && s1.includes("."));
      return isSchemaFirst
        ? { schema: first, pattern: second }
        : { pattern: first, schema: second };
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal) || hasForbiddenAdminOwnKeys(rawVal)) {
    return INVALID_ADMIN_INPUT;
  }
  return copySafePlainRecord(rawVal);
};

const deduplicateMatchingCodeModePatternAliases = (
  obj: Record<string, unknown>,
): void => {
  const canon = unwrapAdminScalarItem(obj["pattern"]);
  if (typeof canon !== "string") {
    return;
  }
  for (const k of LIST_VTABLE_PATTERN_ALIASES) {
    if (!(k in obj)) {
      continue;
    }
    const aliasVal = unwrapAdminScalarItem(obj[k]);
    if (typeof aliasVal === "string" && aliasVal === canon) {
      Reflect.deleteProperty(obj, k);
    }
  }
};

/** Normalize positional/container inputs, nullish fields, and pattern/schema aliases for `sqlite_list_virtual_tables`. */
export const preprocessListVirtualTablesInput = (rawVal: unknown): unknown => {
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
    hasDirtyAdminValue(rawVal, new WeakSet(), true, false)
  ) {
    return INVALID_ADMIN_INPUT;
  }
  const candidate = unwrapListVtableContainer(rawVal);
  if (!isRecord(candidate)) {
    return candidate;
  }
  const clean = omitNullAndUndefinedKeys(candidate, LIST_VTABLE_OPTIONAL_KEYS);
  if (!isRecord(clean)) {
    return clean;
  }
  // [INVARIANT] Prune blank schema aliases when a valid pattern is supplied and canonical `schema` is unset.
  const hasValidPattern = LIST_VTABLE_PATTERN_KEYS.some((k) => {
    const unwrapped = unwrapAdminScalarItem(clean[k]);
    return typeof unwrapped === "string" && unwrapped.trim() !== "";
  });
  if (hasValidPattern && clean["schema"] === undefined) {
    for (const k of ["database", "db", "alias"] as const) {
      const unwrapped = unwrapAdminScalarItem(clean[k]);
      if (typeof unwrapped === "string" && unwrapped.trim() === "") {
        Reflect.deleteProperty(clean, k);
      }
    }
  }
  const pre = stripBlankAliasGroups(clean, [
    LIST_VTABLE_PATTERN_KEYS,
    ADMIN_SCH_KEYS,
  ]);
  const resolved = moveCodeModeAliases(pre, LIST_VTABLE_ALIAS_MAP);
  if (isRecord(resolved)) {
    deduplicateMatchingCodeModePatternAliases(resolved);
    deduplicateMatchingCodeModeStringAliases(resolved, "schema", ADMIN_SCH_KEYS);
  }
  return resolved;
};
