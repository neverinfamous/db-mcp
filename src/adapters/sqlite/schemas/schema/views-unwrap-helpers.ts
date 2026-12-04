import {
  cleanSchemaStr,
  isMapLike,
  isNonPlainObject,
  isSetLike,
  isUnknownArray,
  mapToRecord,
} from "./tables-preprocess.js";

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !isSetLike(v) &&
  !isNonPlainObject(v);

const looksLikeViewQuery = (v: unknown): boolean =>
  typeof v === "string" &&
  /^(?:\s*(?:--[^\n]*\n|\/\*[^*]*(?:\*(?!\/)[^*]*)*\*\/))*\s*(?:SELECT|WITH|VALUES)\b/i.test(
    v,
  );

const extractCreateViewTuple = (val: unknown): unknown[] | undefined => {
  if (isUnknownArray(val)) {
    return val;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (
    isPlainRecord(val) &&
    !("selectQuery" in val) &&
    !("query" in val) &&
    !("sql" in val) &&
    !("select" in val) &&
    "viewName" in val
  ) {
    const vVal = val["viewName"];
    if (isUnknownArray(vVal)) {
      return vVal;
    }
    if (isSetLike(vVal)) {
      return Array.from(vVal);
    }
  }
  return undefined;
};

const assignViewNameAndSchemaPair = (
  out: Record<string, unknown>,
  first: unknown,
  second: unknown,
  s0: string,
  s1: string,
): void => {
  if ((s1 === "main" || s1 === "temp") && s0 !== "main" && s0 !== "temp") {
    out["viewName"] = first;
    out["schema"] = second;
  } else {
    out["schema"] = first;
    out["viewName"] = second;
  }
};

const assignCreateViewCoreArgs = (
  out: Record<string, unknown>,
  pos: readonly unknown[],
  hasThreeNonQueryStrings: boolean,
  s0: string,
  s1: string,
): void => {
  if (hasThreeNonQueryStrings) {
    assignViewNameAndSchemaPair(out, pos[0], pos[1], s0, s1);
    out["selectQuery"] = pos[2];
    return;
  }
  if (pos.length === 1) {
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
    return;
  }
  if (
    pos.length === 2 &&
    typeof pos[0] === "string" &&
    typeof pos[1] === "string" &&
    !looksLikeViewQuery(pos[1]) &&
    ["selectQuery", "select_query", "query", "sql", "select"].some(
      (k) => k in out,
    )
  ) {
    assignViewNameAndSchemaPair(out, pos[0], pos[1], s0, s1);
    return;
  }
  if (pos[0] !== undefined) out["viewName"] = pos[0];
  if (pos[1] !== undefined) out["selectQuery"] = pos[1];
};

const applyCreateViewTailArgs = (
  out: Record<string, unknown>,
  pos: readonly unknown[],
  startIdx: number,
): void => {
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
};

export const unwrapCreateViewParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  if (
    isPlainRecord(val) &&
    !("selectQuery" in val) &&
    !("query" in val) &&
    !("sql" in val) &&
    !("select" in val) &&
    "viewName" in val &&
    isMapLike(val["viewName"])
  ) {
    return mapToRecord(val["viewName"]);
  }
  const tupleArr = extractCreateViewTuple(val);
  if (tupleArr === undefined) {
    return val;
  }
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
  const out: Record<string, unknown> =
    trailingOpts !== undefined ? { ...trailingOpts } : {};
  assignCreateViewCoreArgs(out, pos, hasThreeNonQueryStrings, s0, s1);
  applyCreateViewTailArgs(out, pos, hasThreeNonQueryStrings ? 3 : 2);
  return out;
};
