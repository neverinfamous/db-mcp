import {
  cleanSchemaStr,
  isMapLike,
  isSetLike,
  isUnknownArray,
  mapToRecord,
} from "./tables-preprocess.js";

const safeAssignPlain = (target: Record<string, unknown>, src: Record<string, unknown>): void => {
  for (const [k, v] of Object.entries(src)) {
    if (k !== "__proto__" && k !== "constructor" && k !== "prototype") {
      Object.defineProperty(target, k, { value: v, enumerable: true, writable: true, configurable: true });
    }
  }
};

export const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !isSetLike(v);

export const isSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

export const isBoolLikeVal = (v: unknown): boolean =>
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

const extractListByTableTuple = (val: unknown): unknown[] | undefined => {
  if (isUnknownArray(val)) {
    return val;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (
    isPlainRecord(val) &&
    Object.keys(val).length === 1 &&
    "table" in val
  ) {
    const tVal = val["table"];
    if (isUnknownArray(tVal)) {
      return tVal;
    }
    if (isSetLike(tVal)) {
      return Array.from(tVal);
    }
  }
  return undefined;
};

const unwrapListByTableSingle = (
  single: unknown,
  excludeKey: string,
): unknown => {
  if (isMapLike(single)) {
    return mapToRecord(single);
  }
  if (Array.isArray(single) || isSetLike(single)) {
    return unwrapListByTableParams(single, excludeKey);
  }
  if (typeof single === "object" && single !== null) {
    return single;
  }
  if (isBoolLikeVal(single)) {
    return { [excludeKey]: single };
  }
  const cleanSingle = cleanSchemaStr(single);
  if (cleanSingle === "main" || cleanSingle === "temp") {
    return { schema: single };
  }
  return { table: single };
};

const applyListByTableStrings = (
  out: Record<string, unknown>,
  strItems: readonly string[],
): void => {
  if (strItems.length >= 2) {
    if (
      isSchemaFirstPair(
        cleanSchemaStr(strItems[0]),
        cleanSchemaStr(strItems[1]),
      )
    ) {
      out["schema"] = strItems[0];
      out["table"] = strItems[1];
    } else {
      out["table"] = strItems[0];
      out["schema"] = strItems[1];
    }
    return;
  }
  if (strItems.length === 1) {
    const s0 = strItems[0] ?? "";
    const clean0 = cleanSchemaStr(s0);
    const hasTableKey = [
      "table",
      "tableName",
      "table_name",
      "name",
      "tbl",
    ].some((k) => k in out);
    const hasSchemaKey = ["schema", "database", "db", "alias"].some(
      (k) => k in out,
    );
    if (
      !hasSchemaKey &&
      (clean0 === "main" || clean0 === "temp" || hasTableKey)
    ) {
      out["schema"] = s0;
    } else {
      out["table"] = s0;
    }
  }
};

export const unwrapListByTableParams = (
  val: unknown,
  excludeKey: string,
): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  if (
    isPlainRecord(val) &&
    Object.keys(val).length === 1 &&
    "table" in val &&
    isMapLike(val["table"])
  ) {
    return mapToRecord(val["table"]);
  }
  const tupleArr = extractListByTableTuple(val);
  if (tupleArr === undefined) {
    return val;
  }
  if (tupleArr.length === 0) {
    return {};
  }
  if (tupleArr.length === 1) {
    return unwrapListByTableSingle(tupleArr[0], excludeKey);
  }
  const out: Record<string, unknown> = {};
  const strItems: string[] = [];
  for (const a of tupleArr) {
    if (isMapLike(a)) {
      safeAssignPlain(out, mapToRecord(a));
    } else if (isPlainRecord(a)) {
      safeAssignPlain(out, a);
    } else if (isBoolLikeVal(a) && out[excludeKey] === undefined) {
      out[excludeKey] = a;
    } else if (typeof a === "string") {
      strItems.push(a);
    } else if (out["table"] === undefined) {
      out["table"] = a;
    }
  }
  applyListByTableStrings(out, strItems);
  return out;
};
