import { z } from "zod";
import {
  hasExtraContainerProperties,
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { buildValidatedPreprocessSchema } from "../../../../utils/zod-helpers.js";
import {
  hasDirtyAdminValue,
  isDisallowedAdminPrimitive,
} from "../admin/admin-input-guards.js";
import { moveCodeModeAliases } from "../admin/backup-analyze-conflict-helpers.js";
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

export const listVtablePatternField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
  INVALID_ADMIN_INPUT,
  z.string().max(1000, "Pattern is too long"),
  "Invalid pattern: expected a string",
).optional();

export const listVtableValidatedSchemaField = buildValidatedPreprocessSchema(
  (val) => unwrapScalarFieldOrRejectObject(val, false),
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

const isSafeScalarOrCollection = (val: unknown): boolean =>
  typeof val !== "object" ||
  val === null ||
  Array.isArray(val) ||
  isSetValue(val);

const unwrapListVtableContainer = (rawVal: unknown): unknown => {
  if (isMapValue(rawVal)) {
    return extractSafeMapRecord(rawVal);
  }
  if (isUnknownArray(rawVal) || isSetValue(rawVal)) {
    if (hasExtraContainerProperties(rawVal, isUnknownArray(rawVal))) {
      return INVALID_ADMIN_INPUT;
    }
    const rawList = isUnknownArray(rawVal) ? rawVal : Array.from(rawVal);
    const listVal = rawList.some((x) => x !== null && x !== undefined)
      ? rawList.filter((x) => x !== null && x !== undefined)
      : rawList;
    if (listVal.length === 0) {
      return {};
    }
    if (listVal.length === 1) {
      const first = listVal[0];
      if (isPlainZeroArgObject(first)) {
        return copySafePlainRecord(first);
      }
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      if (
        typeof first === "string" &&
        ["main", "temp"].includes(cleanVtableStr(first))
      ) {
        return { schema: first };
      }
      return { pattern: first };
    }
    if (listVal.length === 2) {
      const [first, second] = listVal;
      if (!isSafeScalarOrCollection(first)) {
        return INVALID_ADMIN_INPUT;
      }
      if (isPlainZeroArgObject(second)) {
        const safeSecond = copySafePlainRecord(second);
        if (typeof safeSecond === "symbol") {
          return safeSecond;
        }
        const canonFirst = unwrapAdminScalarItem(first);
        const firstClean = cleanVtableStr(canonFirst);
        const firstIsKnownSchema =
          typeof canonFirst === "string" &&
          !canonFirst.includes("%") &&
          !canonFirst.includes("*") &&
          (firstClean === "main" || firstClean === "temp");

        if (firstIsKnownSchema) {
          const secondSchema = safeSecond["schema"];
          if (secondSchema !== undefined && secondSchema !== null) {
            const canonSecondSchema = unwrapAdminScalarItem(secondSchema);
            if (
              typeof canonSecondSchema !== "string" ||
              canonSecondSchema.trim() !== canonFirst.trim()
            ) {
              return INVALID_ADMIN_INPUT;
            }
            return { schema: first, ...safeSecond };
          }
          return { ...safeSecond, schema: first };
        }

        const secondPat = safeSecond["pattern"];
        if (secondPat !== undefined && secondPat !== null) {
          const canonSecond = unwrapAdminScalarItem(secondPat);
          if (
            typeof canonFirst !== "string" ||
            typeof canonSecond !== "string" ||
            canonSecond !== canonFirst
          ) {
            return INVALID_ADMIN_INPUT;
          }
          return { pattern: first, ...safeSecond };
        }
        return { ...safeSecond, pattern: first };
      }
      if (!isSafeScalarOrCollection(second)) {
        return INVALID_ADMIN_INPUT;
      }
      const s0 = cleanVtableStr(first);
      const s1 = cleanVtableStr(second);
      const isSchemaFirst =
        typeof first === "string" &&
        typeof second === "string" &&
        (((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
          (!first.includes("%") &&
            !first.includes("*") &&
            (second.includes("%") || second.includes("*"))) ||
          (!s0.includes(".") && s1.includes(".")));
      return isSchemaFirst
        ? { schema: first, pattern: second }
        : { pattern: first, schema: second };
    }
    return INVALID_ADMIN_INPUT;
  }
  if (!isPlainZeroArgObject(rawVal)) {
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
  if (hasDirtyAdminValue(rawVal, new WeakSet(), true, false)) {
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
