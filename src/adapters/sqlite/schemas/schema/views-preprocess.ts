import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  cleanSchemaStr,
  isNonPlainObject,
  isSetLike,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDropObjectParams,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";
import {
  INVALID_CREATE_VIEW_INPUT,
  INVALID_DROP_VIEW_INPUT,
} from "./views-direct-preprocess.js";
import { unwrapCreateViewParams } from "./views-unwrap-helpers.js";

export {
  unwrapListViewsParams,
  preprocessListViewsInput,
} from "./views-list-preprocess.js";
export { unwrapCreateViewParams };

const CREATE_VIEW_ALIAS_MAP: Record<string, string> = {
  view: "viewName",
  view_name: "viewName",
  name: "viewName",
  tableName: "viewName",
  table_name: "viewName",
  table: "viewName",
  tbl: "viewName",
  query: "selectQuery",
  sql: "selectQuery",
  select: "selectQuery",
  select_query: "selectQuery",
  temp: "temporary",
  orReplace: "replace",
  or_replace: "replace",
  if_not_exists: "ifNotExists",
  database: "schema",
  db: "schema",
  alias: "schema",
};

const DROP_VIEW_ALIAS_MAP: Record<string, string> = {
  view: "viewName",
  view_name: "viewName",
  name: "viewName",
  tableName: "viewName",
  table_name: "viewName",
  table: "viewName",
  tbl: "viewName",
  database: "schema",
  db: "schema",
  alias: "schema",
  if_exists: "ifExists",
  ignoreMissing: "ifExists",
  ignore_missing: "ifExists",
};

const stripBlankViewAliases = (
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

const unpackCreateViewTupleAndSingletons = (
  rec: Record<string, unknown>,
): void => {
  const unpackedView = isSetLike(rec["viewName"])
    ? Array.from(rec["viewName"])
    : rec["viewName"];
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedView) &&
    unpackedView.length === 2 &&
    typeof unpackedView[0] === "string" &&
    typeof unpackedView[1] === "string"
  ) {
    const s0 = cleanSchemaStr(unpackedView[0]);
    const s1 = cleanSchemaStr(unpackedView[1]);
    if ((s1 === "main" || s1 === "temp") && s0 !== "main" && s0 !== "temp") {
      rec["viewName"] = unpackedView[0];
      rec["schema"] = unpackedView[1];
    } else {
      rec["schema"] = unpackedView[0];
      rec["viewName"] = unpackedView[1];
    }
  }
  for (const k of [
    "viewName",
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
    "schema",
    "database",
    "db",
    "alias",
    "selectQuery",
    "query",
    "sql",
    "select",
    "replace",
    "orReplace",
    "ifNotExists",
    "temporary",
    "temp",
  ] as const) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(kVal) && kVal.length === 1) {
      rec[k] = kVal[0];
    }
  }
};

const normalizeCreateViewRecord = (
  rec: Record<string, unknown>,
): Record<string, unknown> => {
  stripNullFields(rec, [
    "viewName",
    "view_name",
    "view",
    "name",
    "tableName",
    "table_name",
    "table",
    "tbl",
    "schema",
    "database",
    "db",
    "alias",
    "selectQuery",
    "select_query",
    "query",
    "sql",
    "select",
    "replace",
    "orReplace",
    "or_replace",
    "ifNotExists",
    "if_not_exists",
    "temporary",
    "temp",
  ]);
  for (const snakeAlias of [
    "view_name",
    "table_name",
    "select_query",
    "or_replace",
    "if_not_exists",
  ]) {
    if (snakeAlias in rec) {
      Reflect.deleteProperty(rec, snakeAlias);
    }
  }
  unpackCreateViewTupleAndSingletons(rec);
  stripBlankViewAliases(rec, "viewName", [
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
  ]);
  stripBlankViewAliases(rec, "schema", ["database", "db", "alias"]);
  stripBlankViewAliases(rec, "selectQuery", ["query", "sql", "select"]);
  return rec;
};

export const preprocessCreateViewInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_CREATE_VIEW_INPUT;
  }
  const unwrapped = unwrapCreateViewParams(val);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_CREATE_VIEW_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, CREATE_VIEW_ALIAS_MAP);
  return isRecord(resolved)
    ? normalizeCreateViewRecord(copySafeOwnProps(resolved))
    : resolved;
};

const normalizeDropViewRecord = (
  rec: Record<string, unknown>,
): Record<string, unknown> => {
  stripNullFields(rec, [
    "viewName",
    "view_name",
    "view",
    "name",
    "tableName",
    "table_name",
    "table",
    "tbl",
    "schema",
    "database",
    "db",
    "alias",
    "ifExists",
    "if_exists",
    "ignoreMissing",
    "ignore_missing",
  ]);
  for (const snakeAlias of [
    "view_name",
    "table_name",
    "if_exists",
    "ignore_missing",
  ]) {
    if (snakeAlias in rec) {
      Reflect.deleteProperty(rec, snakeAlias);
    }
  }
  unwrapManageTargetFields(rec, "viewName", [
    "viewName",
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
    "schema",
    "database",
    "db",
    "alias",
    "ifExists",
    "ignoreMissing",
  ]);
  stripBlankViewAliases(rec, "viewName", [
    "view",
    "name",
    "tableName",
    "table",
    "tbl",
  ]);
  stripBlankViewAliases(rec, "schema", ["database", "db", "alias"]);
  return rec;
};

export const preprocessDropViewInput = (val: unknown): unknown => {
  if (isNonPlainObject(val) || hasDeepDirtySchemaValue(val, true)) {
    return INVALID_DROP_VIEW_INPUT;
  }
  const unwrapped = unwrapDropObjectParams(val, "viewName", [
    "viewName",
    "view_name",
    "view",
    "name",
    "tableName",
    "table_name",
    "table",
    "tbl",
  ]);
  if (
    isNonPlainObject(unwrapped) ||
    !isPlainZeroArgObject(unwrapped) ||
    !isRecord(unwrapped)
  ) {
    return INVALID_DROP_VIEW_INPUT;
  }
  const safeInput = copySafeOwnProps(unwrapped);
  const resolved = resolveAliasesMoved(safeInput, DROP_VIEW_ALIAS_MAP);
  return isRecord(resolved)
    ? normalizeDropViewRecord(copySafeOwnProps(resolved))
    : resolved;
};
