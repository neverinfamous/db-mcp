import { resolveAliasesMoved } from "../../types.js";
import {
  isPlainZeroArgObject,
  isRecord,
} from "../../../../utils/type-guards.js";
import { hasDeepDirtySchemaValue } from "./tables-direct-preprocess.js";
import { copySafeOwnProps } from "./tables-manage-direct-preprocess.js";
import {
  cleanSchemaStr,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  mapToRecord,
  stripNullFields,
} from "./tables-preprocess.js";
import {
  unwrapDropObjectParams,
  unwrapManageTargetFields,
} from "./tables-manage-preprocess.js";
import { INVALID_CREATE_VIEW_INPUT } from "./views-direct-preprocess.js";

export {
  unwrapListViewsParams,
  preprocessListViewsInput,
} from "./views-list-preprocess.js";

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isSetLike(v) &&
  !isNonPlainObject(v);

const looksLikeViewQuery = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:\s*(?:--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*(?:SELECT|WITH|VALUES)\b/i.test(
    v,
  );

export const unwrapCreateViewParams = (val: unknown): unknown => {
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
    !("selectQuery" in val) &&
    !("query" in val) &&
    !("sql" in val) &&
    !("select" in val) &&
    "viewName" in val
  ) {
    const vVal = val["viewName"];
    if (isMapLike(vVal)) {
      return mapToRecord(vVal);
    }
    if (Array.isArray(vVal)) {
      tupleArr = vVal;
    } else if (isSetLike(vVal)) {
      tupleArr = Array.from(vVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      return unwrapCreateViewParams(tupleArr[0]);
    }
    const last = tupleArr[tupleArr.length - 1];
    const trailingOpts = isMapLike(last)
      ? mapToRecord(last)
      : isPlainRecord(last)
        ? last
        : undefined;
    const pos = trailingOpts !== undefined ? tupleArr.slice(0, -1) : tupleArr;
    const hasThreeNonQueryStrings =
      pos.length >= 3 &&
      typeof pos[0] === "string" &&
      typeof pos[1] === "string" &&
      typeof pos[2] === "string" &&
      !looksLikeViewQuery(pos[1]) &&
      looksLikeViewQuery(pos[2]);
    const s0 = cleanSchemaStr(pos[0]);
    const s1 = cleanSchemaStr(pos[1]);
    const isViewThenSchema =
      hasThreeNonQueryStrings &&
      (s1 === "main" || s1 === "temp") &&
      s0 !== "main" &&
      s0 !== "temp";
    const out: Record<string, unknown> =
      trailingOpts !== undefined ? { ...trailingOpts } : {};
    if (hasThreeNonQueryStrings) {
      if (isViewThenSchema) {
        out["viewName"] = pos[0];
        out["schema"] = pos[1];
      } else {
        out["schema"] = pos[0];
        out["viewName"] = pos[1];
      }
      out["selectQuery"] = pos[2];
    } else if (pos.length === 1) {
      const hasViewKey = [
        "viewName",
        "view_name",
        "view",
        "name",
        "tableName",
        "table_name",
        "table",
        "tbl",
      ].some((k) => k in out);
      if (hasViewKey && out["schema"] === undefined) {
        out["schema"] = pos[0];
      } else {
        out["viewName"] = pos[0];
      }
    } else if (
      pos.length === 2 &&
      typeof pos[0] === "string" &&
      typeof pos[1] === "string" &&
      !looksLikeViewQuery(pos[1]) &&
      ["selectQuery", "select_query", "query", "sql", "select"].some(
        (k) => k in out,
      )
    ) {
      if ((s1 === "main" || s1 === "temp") && s0 !== "main" && s0 !== "temp") {
        out["viewName"] = pos[0];
        out["schema"] = pos[1];
      } else {
        out["schema"] = pos[0];
        out["viewName"] = pos[1];
      }
    } else {
      if (pos[0] !== undefined) out["viewName"] = pos[0];
      if (pos[1] !== undefined) out["selectQuery"] = pos[1];
    }
    const startIdx = hasThreeNonQueryStrings ? 3 : 2;
    const boolKeys = ["replace", "ifNotExists", "temporary"] as const;
    let boolIdx = 0;
    for (let i = startIdx; i < pos.length; i++) {
      const a = pos[i];
      if (
        typeof a === "string" &&
        !/^(?:true|false|1|0|yes|no|on|off)$/i.test(
          a.trim().replace(/^["'`]|["'`]$/g, "").trim(),
        ) &&
        out["schema"] === undefined
      ) {
        out["schema"] = a;
      } else if (boolIdx < boolKeys.length) {
        out[boolKeys[boolIdx] ?? "replace"] = a;
        boolIdx++;
      }
    }
    return out;
  }
  return val;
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
  const resolved = resolveAliasesMoved(safeInput, {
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
  });
  if (isRecord(resolved)) {
    const rec = copySafeOwnProps(resolved);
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
    if (typeof rec["viewName"] === "string" && rec["viewName"].trim() !== "") {
      for (const k of ["view", "name", "tableName", "table", "tbl"]) {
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
    if (
      typeof rec["selectQuery"] === "string" &&
      rec["selectQuery"].trim() !== ""
    ) {
      for (const k of ["query", "sql", "select"]) {
        if (typeof rec[k] === "string" && rec[k].trim() === "") {
          Reflect.deleteProperty(rec, k);
        }
      }
    }
    return rec;
  }
  return resolved;
};

export const preprocessDropViewInput = (val: unknown): unknown => {
  if (
    isNonPlainObject(val) ||
    (Array.isArray(val) && val.some((el) => isNonPlainObject(el)))
  ) {
    return Symbol.for("db-mcp.invalid-drop-view-input");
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
  if (isNonPlainObject(unwrapped)) {
    return Symbol.for("db-mcp.invalid-drop-view-input");
  }
  const resolved = resolveAliasesMoved(unwrapped, {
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
  });
  if (
    typeof resolved === "object" &&
    resolved !== null &&
    !Array.isArray(resolved)
  ) {
    const rec: Record<string, unknown> = { ...resolved };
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
    if (typeof rec["viewName"] === "string" && rec["viewName"].trim() !== "") {
      for (const k of ["view", "name", "tableName", "table", "tbl"]) {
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
    return rec;
  }
  return resolved;
};
