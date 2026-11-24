import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  cleanSchemaStr,
  coerceBoolean,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  isUnknownArray,
  mapToRecord,
  stripNullFields,
} from "./tables-preprocess.js";
import { INVALID_LIST_VIEWS_INPUT } from "./views-direct-preprocess.js";

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isSetLike(v) &&
  !isNonPlainObject(v);

const extractListViewsTuple = (val: unknown): unknown[] | undefined => {
  if (isUnknownArray(val)) {
    return val;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (isPlainRecord(val) && Object.keys(val).length === 1 && "pattern" in val) {
    const pVal = val["pattern"];
    if (isUnknownArray(pVal)) {
      return pVal;
    }
    if (isSetLike(pVal)) {
      return Array.from(pVal);
    }
  }
  return undefined;
};

const unwrapListViewsSingle = (
  single: unknown,
  seen: WeakSet<object>,
): unknown => {
  if (isMapLike(single)) return mapToRecord(single);
  if (Array.isArray(single) || isSetLike(single)) {
    return unwrapListViewsParams(single, seen);
  }
  if (typeof single === "object" && single !== null) return single;
  if (typeof single === "boolean") return { excludeSystemViews: single };
  if (typeof single === "number" || typeof single === "bigint") {
    return { limit: single };
  }
  if (typeof single === "string") {
    const clean = cleanSchemaStr(single);
    if (clean === "true" || clean === "false") {
      return { excludeSystemViews: single };
    }
    if (/^-?\d+$/.test(clean)) return { limit: single };
    if (clean === "main" || clean === "temp") return { schema: single };
  }
  return { pattern: single };
};

const applyListViewsStringArg = (
  out: Record<string, unknown>,
  arg: string,
): void => {
  const clean = cleanSchemaStr(arg);
  if (
    (clean === "true" || clean === "false") &&
    out["excludeSystemViews"] === undefined
  ) {
    out["excludeSystemViews"] = arg;
  } else if (
    (clean === "main" || clean === "temp") &&
    out["schema"] === undefined
  ) {
    out["schema"] = arg;
  } else if (out["pattern"] === undefined) {
    out["pattern"] = arg;
  } else if (out["schema"] === undefined) {
    out["schema"] = arg;
  }
};

const applyListViewsTupleItem = (
  out: Record<string, unknown>,
  a: unknown,
  isLast: boolean,
): void => {
  if (
    isLast &&
    typeof a === "object" &&
    a !== null &&
    !Array.isArray(a) &&
    !isSetLike(a)
  ) {
    const safeOpts = isMapLike(a)
      ? mapToRecord(a)
      : isRecord(a)
        ? copySafeOwnProps(a)
        : undefined;
    if (safeOpts !== undefined) {
      Object.assign(out, safeOpts);
    }
    return;
  }
  if (typeof a === "boolean" && out["excludeSystemViews"] === undefined) {
    out["excludeSystemViews"] = a;
    return;
  }
  if (typeof a === "number" || typeof a === "bigint") {
    if (out["limit"] === undefined) {
      out["limit"] = a;
    } else if (out["offset"] === undefined) {
      out["offset"] = a;
    }
    return;
  }
  if (typeof a === "string") {
    applyListViewsStringArg(out, a);
  }
};

export const unwrapListViewsParams = (
  val: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown => {
  if (val !== null && typeof val === "object") {
    if (seen.has(val)) {
      return INVALID_LIST_VIEWS_INPUT;
    }
    seen.add(val);
  }
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  if (
    isPlainRecord(val) &&
    Object.keys(val).length === 1 &&
    "pattern" in val &&
    isMapLike(val["pattern"])
  ) {
    return mapToRecord(val["pattern"]);
  }
  const tupleArr = extractListViewsTuple(val);
  if (tupleArr === undefined) {
    return val;
  }
  if (tupleArr.some((el) => isNonPlainObject(el))) {
    return INVALID_LIST_VIEWS_INPUT;
  }
  if (tupleArr.length === 0) return {};
  if (tupleArr.length === 1) {
    return unwrapListViewsSingle(tupleArr[0], seen);
  }
  const out: Record<string, unknown> = {};
  for (let i = 0; i < tupleArr.length; i++) {
    applyListViewsTupleItem(out, tupleArr[i], i === tupleArr.length - 1);
  }
  return out;
};

const LIST_VIEWS_ALIAS_MAP: Record<string, string> = {
  filter: "pattern",
  like: "pattern",
  query: "pattern",
  search: "pattern",
  name: "pattern",
  view: "pattern",
  viewName: "pattern",
  view_name: "pattern",
  table: "pattern",
  tableName: "pattern",
  table_name: "pattern",
  tbl: "pattern",
  where: "pattern",
  whereClause: "pattern",
  where_clause: "pattern",
  excludeSystem: "excludeSystemViews",
  exclude_system: "excludeSystemViews",
  exclude_system_views: "excludeSystemViews",
  excludeSystemTables: "excludeSystemViews",
  exclude_system_tables: "excludeSystemViews",
  include_system_views: "includeSystemViews",
  include_system: "includeSystem",
  include_system_tables: "includeSystemTables",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const LIST_VIEWS_NULLABLE_KEYS = [
  "pattern",
  "filter",
  "like",
  "query",
  "search",
  "name",
  "view",
  "viewName",
  "view_name",
  "table",
  "tableName",
  "table_name",
  "tbl",
  "where",
  "whereClause",
  "where_clause",
  "schema",
  "database",
  "db",
  "alias",
  "excludeSystemViews",
  "excludeSystem",
  "exclude_system",
  "exclude_system_views",
  "excludeSystemTables",
  "exclude_system_tables",
  "includeSystemViews",
  "include_system_views",
  "includeSystem",
  "include_system",
  "includeSystemTables",
  "include_system_tables",
  "limit",
  "offset",
] as const;

const stripBlankListViewsAliases = (
  rec: Record<string, unknown>,
  canonicalKey: string,
  aliasKeys: readonly string[],
): void => {
  const canon = rec[canonicalKey];
  if (typeof canon !== "string" || canon.trim() === "") {
    return;
  }
  for (const k of aliasKeys) {
    if (typeof rec[k] === "string" && rec[k].trim() === "") {
      Reflect.deleteProperty(rec, k);
    }
  }
};

const LIST_VIEWS_EXTRA_ALIASES = [
  "view_name",
  "table_name",
  "where",
  "whereClause",
  "where_clause",
  "exclude_system",
  "exclude_system_views",
  "exclude_system_tables",
  "include_system_views",
  "include_system",
  "include_system_tables",
] as const;

const LIST_VIEWS_SINGLE_FIELD_KEYS = [
  "schema",
  "database",
  "db",
  "alias",
  "pattern",
  "filter",
  "like",
  "query",
  "search",
  "name",
  "view",
  "viewName",
  "table",
  "tableName",
  "tbl",
  "excludeSystemViews",
  "excludeSystem",
  "excludeSystemTables",
  "includeSystemViews",
  "includeSystem",
  "includeSystemTables",
  "limit",
  "offset",
] as const;

const unpackListViewsPatternAndSingletons = (
  rec: Record<string, unknown>,
): void => {
  const unpackedPattern = isSetLike(rec["pattern"])
    ? Array.from(rec["pattern"])
    : rec["pattern"];
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedPattern) &&
    unpackedPattern.length === 2 &&
    typeof unpackedPattern[0] === "string" &&
    typeof unpackedPattern[1] === "string"
  ) {
    rec["schema"] = unpackedPattern[0];
    rec["pattern"] = unpackedPattern[1];
  }
  for (const k of LIST_VIEWS_SINGLE_FIELD_KEYS) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(kVal) && kVal.length === 1) {
      rec[k] = kVal[0];
    }
  }
};

const normalizeListViewsRecord = (
  rec: Record<string, unknown>,
): Record<string, unknown> => {
  stripNullFields(rec, LIST_VIEWS_NULLABLE_KEYS);
  for (const extraAlias of LIST_VIEWS_EXTRA_ALIASES) {
    if (extraAlias in rec) {
      Reflect.deleteProperty(rec, extraAlias);
    }
  }
  unpackListViewsPatternAndSingletons(rec);
  stripBlankListViewsAliases(rec, "pattern", [
    "filter",
    "like",
    "query",
    "search",
    "name",
    "view",
    "viewName",
    "table",
    "tableName",
    "tbl",
  ]);
  stripBlankListViewsAliases(rec, "schema", ["database", "db", "alias"]);
  if (rec["excludeSystemViews"] === undefined) {
    const inc =
      rec["includeSystemViews"] ??
      rec["includeSystem"] ??
      rec["includeSystemTables"];
    if (inc !== undefined) {
      const coerced = coerceBoolean(inc);
      rec["excludeSystemViews"] =
        typeof coerced === "boolean" ? !coerced : coerced;
    }
  }
  return rec;
};

export const preprocessListViewsInput = (val: unknown): unknown => {
  if (val === undefined || val === null) return {};
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_LIST_VIEWS_INPUT;
  }
  const unwrapped = unwrapListViewsParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_LIST_VIEWS_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, LIST_VIEWS_ALIAS_MAP);
  return isRecord(resolved)
    ? normalizeListViewsRecord(copySafeOwnProps(resolved))
    : resolved;
};
