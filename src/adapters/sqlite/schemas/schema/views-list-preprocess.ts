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
  let tupleArr: unknown[] | undefined;
  if (Array.isArray(val)) {
    tupleArr = val;
  } else if (isSetLike(val)) {
    tupleArr = Array.from(val);
  } else if (
    isPlainRecord(val) &&
    Object.keys(val).length === 1 &&
    "pattern" in val
  ) {
    const pVal = val["pattern"];
    if (isMapLike(pVal)) {
      return mapToRecord(pVal);
    }
    if (Array.isArray(pVal)) {
      tupleArr = pVal;
    } else if (isSetLike(pVal)) {
      tupleArr = Array.from(pVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.some((el) => isNonPlainObject(el))) {
      return INVALID_LIST_VIEWS_INPUT;
    }
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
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
    }
    const out: Record<string, unknown> = {};
    for (let i = 0; i < tupleArr.length; i++) {
      const a = tupleArr[i];
      if (
        i === tupleArr.length - 1 &&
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
      } else if (
        typeof a === "boolean" &&
        out["excludeSystemViews"] === undefined
      ) {
        out["excludeSystemViews"] = a;
      } else if (
        (typeof a === "number" || typeof a === "bigint") &&
        out["limit"] === undefined
      ) {
        out["limit"] = a;
      } else if (
        (typeof a === "number" || typeof a === "bigint") &&
        out["offset"] === undefined
      ) {
        out["offset"] = a;
      } else if (typeof a === "string") {
        const clean = cleanSchemaStr(a);
        if (
          (clean === "true" || clean === "false") &&
          out["excludeSystemViews"] === undefined
        ) {
          out["excludeSystemViews"] = a;
        } else if (
          (clean === "main" || clean === "temp") &&
          out["schema"] === undefined
        ) {
          out["schema"] = a;
        } else if (out["pattern"] === undefined) {
          out["pattern"] = a;
        } else if (out["schema"] === undefined) {
          out["schema"] = a;
        }
      }
    }
    return out;
  }
  return val;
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
  const resolved = resolveAliasesMoved(safeInput, {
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
  });
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
    stripNullFields(rec, [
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
    ]);
    for (const extraAlias of [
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
    ]) {
      if (extraAlias in rec) {
        Reflect.deleteProperty(rec, extraAlias);
      }
    }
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
    for (const k of [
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
    ] as const) {
      const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
      if (Array.isArray(kVal) && kVal.length === 1) {
        rec[k] = kVal[0];
      }
    }
    if (typeof rec["pattern"] === "string" && rec["pattern"].trim() !== "") {
      for (const k of [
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
      ]) {
        if (typeof rec[k] === "string" && rec[k].trim() === "") {
          Reflect.deleteProperty(rec, k);
        }
      }
    }
    if (typeof rec["schema"] === "string" && rec["schema"].trim() !== "") {
      for (const k of ["database", "db", "alias"]) {
        if (typeof rec[k] === "string" && rec[k].trim() === "") {
          Reflect.deleteProperty(rec, k);
        }
      }
    }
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
  }
  return resolved;
};
