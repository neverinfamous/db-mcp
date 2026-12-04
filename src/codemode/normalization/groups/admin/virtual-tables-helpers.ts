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
  assertPositionalVsOptionsStrict,
  isDirtyAdminArgStrict,
  isUnquotedBlankScalar,
  unwrapCleanSlotStrict,
} from "./integrity-optimize-record.js";
import {
  assignIfUnset,
  defineProp,
  identifiersEqual,
  isDirtyMap,
  isMapObj,
  isPlainArgRecord,
  isSetObj,
  isSparseArray,
  mapToSafePlainObject,
  SCHEMA_KEYS,
} from "./integrity-optimize-shared.js";
import {
  assertBlankPositionalDoesNotConflict,
  hasPopulatedKey,
  normalizePragmaObjectArg,
  partitionRecordsAndPositionals,
  pruneRecordBlankStringGroups,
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

/** True when targeting Code Mode `admin.listVirtualTables` or its aliases (never sibling/custom groups). */
export function isAdminListVirtualTablesMethod(
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): boolean {
  if (groupName !== undefined && groupName !== "admin") return false;
  if (scopedKey !== undefined && !scopedKey.startsWith("admin.")) return false;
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

const unwrapVtableSingleScalar = (val: unknown): unknown => {
  if (Array.isArray(val)) {
    return val.length === 1 ? val[0] : val;
  }
  if (isSetObj(val)) {
    const items = Array.from(val);
    return items.length === 1 ? items[0] : val;
  }
  return val;
};

const vtableOptionValuesMatch = (
  key: string,
  prev: unknown,
  next: unknown,
): boolean => {
  const ua = unwrapVtableSingleScalar(prev);
  const ub = unwrapVtableSingleScalar(next);
  if (isUnquotedBlankScalar(ua) || isUnquotedBlankScalar(ub)) {
    return isUnquotedBlankScalar(ua) && isUnquotedBlankScalar(ub);
  }
  return SCHEMA_KEYS.has(key) ? identifiersEqual(ua, ub) : exactStringEqual(ua, ub);
};

const assertVtableAliasGroupsConsistent = (
  merged: Record<string, unknown>,
  multiRecord: boolean,
): void => {
  const groups: readonly { canon: string; keys: ReadonlySet<string> }[] = [
    { canon: "pattern", keys: LIST_VTABLE_PATTERN_KEYS },
    { canon: "schema", keys: SCHEMA_KEYS },
  ];
  for (const { canon, keys } of groups) {
    let firstVal: unknown;
    let hasFirst = false;
    for (const k of keys) {
      if (!Object.hasOwn(merged, k)) continue;
      const v = merged[k];
      if (v === undefined || v === null) continue;
      if (!hasFirst) {
        firstVal = v;
        hasFirst = true;
      } else if (!vtableOptionValuesMatch(canon, firstVal, v)) {
        throw new ValidationError(
          `Conflicting options '${canon}' values: specify only one ${canon} or ensure they match`,
        );
      }
    }
  }
  if (multiRecord && hasPopulatedKey(merged, LIST_VTABLE_PATTERN_KEYS, false)) {
    for (const k of SCHEMA_KEYS) {
      if (!Object.hasOwn(merged, k)) continue;
      const v = merged[k];
      if (v !== undefined && v !== null && isUnquotedBlankScalar(unwrapVtableSingleScalar(v))) {
        throw new ValidationError(
          "Conflicting options 'schema' values: specify only one schema or ensure they match",
        );
      }
    }
  }
};

function mergeListVtableOptionRecords(
  records: readonly Record<string, unknown>[],
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const rec of records) {
    const normalized = normalizePragmaObjectArg(rec, LIST_VTABLE_STRING_CAMEL_KEYS);
    pruneRecordBlankStringGroups(normalized, [LIST_VTABLE_PATTERN_KEYS, SCHEMA_KEYS]);
    for (const [k, v] of Object.entries(normalized)) {
      if (v === undefined) continue;
      if (
        !Object.hasOwn(merged, k) ||
        merged[k] === undefined ||
        merged[k] === null
      ) {
        defineProp(merged, k, v);
        continue;
      }
      if (v === null) continue;
      if (!vtableOptionValuesMatch(k, merged[k], v)) {
        throw new ValidationError(
          `Conflicting options '${k}' values: specify only one ${k} or ensure they match`,
        );
      }
    }
  }
  assertVtableAliasGroupsConsistent(merged, records.length > 1);
  return merged;
}

const unwrapListVirtualTablesSequence = (
  items: readonly unknown[],
): unknown => {
  if (
    items.some(
      (x) =>
        x === undefined ||
        x === null ||
        Array.isArray(x) ||
        isSetObj(x),
    )
  ) {
    return { pattern: items };
  }
  if (items.length === 0) return {};
  if (items.length === 1) {
    return normalizeAdminListVirtualTablesSingleArg(items[0]);
  }
  return normalizeAdminListVirtualTablesArgs(items);
};

/**
 * Normalize single-argument Code Mode `admin.listVirtualTables` calls while preserving
 * dirty/sparse/cyclic containers, non-plain prototypes, Symbols, forbidden own keys,
 * and `snake_case` collisions for clean schema rejection.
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
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { pattern: arg };
    }
    return unwrapListVirtualTablesSequence(arg);
  }
  if (isSetObj(arg)) {
    if (
      hasExtraContainerProperties(arg, false) ||
      hasForbiddenAdminOwnKeys(arg) ||
      hasDirtyAdminValue(arg, new WeakSet(), true, false)
    ) {
      return { pattern: arg };
    }
    return unwrapListVirtualTablesSequence(Array.from(arg));
  }
  if (isMapObj(arg)) {
    if (isDirtyMap(arg) || hasForbiddenAdminOwnKeys(arg)) return arg;
    const plainMap = mapToSafePlainObject(arg);
    return hasDirtyAdminValue(plainMap, new WeakSet(), true, false)
      ? arg
      : normalizePragmaObjectArg(plainMap, LIST_VTABLE_STRING_CAMEL_KEYS);
  }
  if (typeof arg === "object") {
    return isPlainArgRecord(arg) &&
      !hasForbiddenAdminOwnKeys(arg) &&
      !hasDirtyAdminValue(arg, new WeakSet(), true, false)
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

const resolveListVtablePositionals = (
  stringPositionals: readonly string[],
  mergedOpts: Record<string, unknown>,
): { posPattern: string | undefined; posSchema: string | undefined } => {
  if (stringPositionals.length === 2) {
    const p0 = stringPositionals[0];
    const p1 = stringPositionals[1];
    if (p0 !== undefined && p1 !== undefined) {
      return isSchemaFirstPair(p0, p1)
        ? { posSchema: p0, posPattern: p1 }
        : { posPattern: p0, posSchema: p1 };
    }
    return { posPattern: undefined, posSchema: undefined };
  }
  if (stringPositionals.length === 1) {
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
        return { posPattern: undefined, posSchema: p0 };
      }
      if (
        !hasWildcard &&
        !isBlankOrQuotedEmpty &&
        !hasSchemaOpt &&
        hasPatternOpt
      ) {
        return { posPattern: undefined, posSchema: p0 };
      }
      return { posPattern: p0, posSchema: undefined };
    }
  }
  return { posPattern: undefined, posSchema: undefined };
};

const applyListVtablePositionals = (
  stringPositionals: readonly string[],
  mergedOpts: Record<string, unknown>,
): Record<string, unknown> => {
  const { posPattern, posSchema } = resolveListVtablePositionals(
    stringPositionals,
    mergedOpts,
  );

  assertPositionalVsOptionsStrict(
    "pattern",
    posPattern,
    mergedOpts,
    LIST_VTABLE_PATTERN_KEYS,
    (a, b) =>
      exactStringEqual(
        unwrapVtableSingleScalar(a),
        unwrapVtableSingleScalar(b),
      ),
  );
  assertBlankPositionalDoesNotConflict(
    "pattern",
    posPattern,
    mergedOpts,
    LIST_VTABLE_PATTERN_KEYS,
  );
  assertPositionalVsOptionsStrict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
    (a, b) =>
      identifiersEqual(
        unwrapVtableSingleScalar(a),
        unwrapVtableSingleScalar(b),
      ),
  );
  assertBlankPositionalDoesNotConflict(
    "schema",
    posSchema,
    mergedOpts,
    SCHEMA_KEYS,
  );
  if (posPattern !== undefined && posSchema === undefined) {
    for (const k of SCHEMA_KEYS) {
      if (!Object.hasOwn(mergedOpts, k)) continue;
      const v = mergedOpts[k];
      if (
        v !== undefined &&
        v !== null &&
        isUnquotedBlankScalar(unwrapVtableSingleScalar(v))
      ) {
        throw new ValidationError(
          "Conflicting positional and options 'schema' values: specify only one schema or ensure they match",
        );
      }
    }
  }

  assignIfUnset(mergedOpts, "pattern", posPattern, false);
  assignIfUnset(mergedOpts, "schema", posSchema, false);
  return mergedOpts;
};

/**
 * Normalize multi-argument Code Mode `sqlite.admin.listVirtualTables(...)` calls while
 * rejecting conflicting positional/options overrides, blank overrides, excess positionals,
 * `snake_case` collisions, dirty containers, and non-plain objects.
 */
export function normalizeAdminListVirtualTablesArgs(
  rawArgs: readonly unknown[],
): Record<string, unknown> {
  for (const raw of rawArgs) {
    if (isDirtyAdminArgStrict(raw)) {
      return { pattern: raw };
    }
  }
  const unwrapped = rawArgs.map(unwrapCleanSlotStrict);
  for (const item of unwrapped) {
    if (isDirtyAdminArgStrict(item)) {
      return { pattern: item };
    }
  }
  const definedArgs = unwrapped.filter((a) => a !== undefined && a !== null);
  if (definedArgs.length === 0) {
    return {};
  }

  const { records, positionals } = partitionRecordsAndPositionals(definedArgs);
  const mergedOpts = mergeListVtableOptionRecords(records);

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

  return applyListVtablePositionals(stringPositionals, mergedOpts);
}
