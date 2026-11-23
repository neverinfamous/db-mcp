/**
 * Code Mode Single-Arg, Container, Snake-Case & Positional-Override Helpers
 * for `admin.listVirtualTables` (`virtualTables`, `vtables`, `listVtables`, `admin.tables`)
 */

import {
  hasDirtyAdminValue,
  hasForbiddenAdminOwnKeys,
} from "../../../../adapters/sqlite/schemas/admin/admin-input-guards.js";
import { ValidationError } from "../../../../utils/errors/index.js";
import { hasExtraContainerProperties } from "../../../../utils/type-guards.js";
import {
  assertStringGroupMatch,
  assignIfUnset,
  identifiersEqual,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  SCHEMA_KEYS,
  unwrapCleanArg,
} from "./integrity-optimize-shared.js";
import {
  hasPopulatedKey,
  isDirtyOrNonPlainArg,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
} from "./pragma-optimize-helpers.js";

const LIST_VTABLE_PATTERN_KEYS = new Set([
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
]);

const LIST_VTABLE_STRING_CAMEL_KEYS = new Set([
  "pattern",
  "filter",
  "like",
  "query",
  "search",
  "name",
  "tableName",
  "table",
  "tbl",
  "vtable",
  "virtualTable",
  "target",
  "where",
  "whereClause",
  "schema",
  "database",
  "db",
  "alias",
]);

const cleanSchemaToken = (val: string): string =>
  val
    .trim()
    .replace(/^["'`[]|["'`\]]$/g, "")
    .trim();

const exactStringEqual = (a: unknown, b: unknown): boolean =>
  typeof a === "string" && typeof b === "string" && a === b;

/** True when targeting Code Mode `admin.listVirtualTables` or its aliases. */
export function isAdminListVirtualTablesMethod(
  methodName: string,
  scopedKey: string | undefined,
): boolean {
  return (
    methodName === "listVirtualTables" ||
    methodName === "virtualTables" ||
    methodName === "vtables" ||
    methodName === "listVtables" ||
    scopedKey === "admin.listVirtualTables" ||
    scopedKey === "admin.tables" ||
    scopedKey === "admin.virtualTables" ||
    scopedKey === "admin.vtables" ||
    scopedKey === "admin.listVtables"
  );
}

const unwrapListVirtualTablesSequence = (
  items: readonly unknown[],
): unknown => {
  if (items.length === 0) return {};
  if (items.length === 1) {
    return items[0] === undefined
      ? {}
      : normalizeAdminListVirtualTablesSingleArg(items[0]);
  }
  return normalizeAdminListVirtualTablesArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.listVirtualTables` calls while preserving
 * dirty/sparse containers, non-plain prototypes, Symbols, forbidden own keys, and
 * `snake_case` collisions for clean schema rejection.
 */
export function normalizeAdminListVirtualTablesSingleArg(arg: unknown): unknown {
  if (arg === undefined) return undefined;
  if (arg === null) return { pattern: null };
  if (typeof arg === "symbol" || typeof arg === "function") return arg;
  if (
    typeof arg === "number" ||
    typeof arg === "bigint" ||
    typeof arg === "boolean"
  ) {
    return { pattern: arg };
  }
  if (typeof arg === "string") {
    const cleanToken = cleanSchemaToken(arg).toLowerCase();
    return cleanToken === "main" || cleanToken === "temp"
      ? { schema: arg }
      : { pattern: arg };
  }
  if (Array.isArray(arg)) {
    if (
      hasExtraContainerProperties(arg, true) ||
      isSparseArray(arg) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { pattern: arg };
    }
    return unwrapListVirtualTablesSequence(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg)
    ) {
      return { pattern: arg };
    }
    return unwrapListVirtualTablesSequence(Array.from(arg));
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, true)
      ? arg
      : normalizePragmaObjectArg(plainMap, LIST_VTABLE_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg)
      ? normalizePragmaObjectArg(arg, LIST_VTABLE_STRING_CAMEL_KEYS)
      : arg;
  }
  return arg;
}

const isSchemaFirstPair = (p0: string, p1: string): boolean => {
  const s0 = cleanSchemaToken(p0).toLowerCase();
  const s1 = cleanSchemaToken(p1).toLowerCase();
  return (
    ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
    (!p0.includes("%") &&
      !p0.includes("*") &&
      (p1.includes("%") || p1.includes("*"))) ||
    (!s0.includes(".") && s1.includes("."))
  );
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.listVirtualTables(...)` calls while
 * rejecting conflicting positional/options overrides, excess positionals, `snake_case`
 * collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminListVirtualTablesArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyOrNonPlainArg(raw)) {
      return { pattern: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanArg);
  for (const item of unwrapped) {
    if (isDirtyOrNonPlainArg(item)) {
      return { pattern: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergePragmaOptionRecords(
    records,
    LIST_VTABLE_STRING_CAMEL_KEYS,
    false,
  );

  if (positionals.length > 2) {
    throw new ValidationError(
      "Too many positional arguments for method: listVirtualTables. Expected at most 'pattern' and 'schema' plus an optional options object.",
    );
  }
  const stringPositionals: string[] = [];
  for (const pos of positionals) {
    if (typeof pos !== "string") {
      return { ...mergedOpts, pattern: pos };
    }
    stringPositionals.push(pos);
  }

  let posPattern: string | undefined;
  let posSchema: string | undefined;

  if (stringPositionals.length === 2) {
    const p0 = stringPositionals[0];
    const p1 = stringPositionals[1];
    if (p0 !== undefined && p1 !== undefined) {
      if (isSchemaFirstPair(p0, p1)) {
        posSchema = p0;
        posPattern = p1;
      } else {
        posPattern = p0;
        posSchema = p1;
      }
    }
  } else if (stringPositionals.length === 1) {
    const p0 = stringPositionals[0];
    if (p0 !== undefined) {
      const cleanToken = cleanSchemaToken(p0);
      const lowerToken = cleanToken.toLowerCase();
      const hasWildcard = p0.includes("%") || p0.includes("*");
      const isBlankOrQuotedEmpty = cleanToken === "";
      const hasSchemaOpt = hasPopulatedKey(mergedOpts, SCHEMA_KEYS, false);
      const hasPatternOpt = hasPopulatedKey(
        mergedOpts,
        LIST_VTABLE_PATTERN_KEYS,
        false,
      );

      if (!hasWildcard && (lowerToken === "main" || lowerToken === "temp")) {
        posSchema = p0;
      } else if (
        !hasWildcard &&
        !isBlankOrQuotedEmpty &&
        !hasSchemaOpt &&
        hasPatternOpt
      ) {
        posSchema = p0;
      } else {
        posPattern = p0;
      }
    }
  }

  assertStringGroupMatch(
    "pattern",
    posPattern,
    mergedOpts,
    LIST_VTABLE_PATTERN_KEYS,
    exactStringEqual,
  );
  assertStringGroupMatch(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    identifiersEqual,
  );

  assignIfUnset(mergedOpts, "pattern", posPattern, true);
  assignIfUnset(mergedOpts, "schema", posSchema, true);
  return mergedOpts;
}
