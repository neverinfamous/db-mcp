import {
  cleanSchemaStr,
  isMapLike,
  isSetLike,
  mapToRecord,
} from "./tables-preprocess.js";

const isPlainRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) && !isSetLike(v);

const isSchemaFirstPair = (s0: string, s1: string): boolean =>
  ((s0 === "main" || s0 === "temp") && s1 !== "main" && s1 !== "temp") ||
  (!s0.includes(".") && s1.includes("."));

const isBoolLikeVal = (v: unknown): boolean =>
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

export const unwrapDescribeTableParams = (val: unknown): unknown => {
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
    "table" in val
  ) {
    const tVal = val["table"];
    if (isMapLike(tVal)) {
      return mapToRecord(tVal);
    }
    if (Array.isArray(tVal)) {
      tupleArr = tVal;
    } else if (isSetLike(tVal)) {
      tupleArr = Array.from(tVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isMapLike(single)) return mapToRecord(single);
      if (Array.isArray(single) || isSetLike(single)) {
        return unwrapDescribeTableParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      return { table: single };
    }
    const s0 = cleanSchemaStr(tupleArr[0]);
    const s1 = cleanSchemaStr(tupleArr[1]);
    if (
      typeof tupleArr[0] === "string" &&
      typeof tupleArr[1] === "string" &&
      isSchemaFirstPair(s0, s1)
    ) {
      return { schema: tupleArr[0], table: tupleArr[1] };
    }
    if (typeof tupleArr[1] === "string") {
      return { table: tupleArr[0], schema: tupleArr[1] };
    }
    if (isPlainRecord(tupleArr[1])) {
      const opts = isMapLike(tupleArr[1])
        ? mapToRecord(tupleArr[1])
        : tupleArr[1];
      if (
        typeof tupleArr[0] === "string" &&
        ("table" in opts ||
          "tableName" in opts ||
          "table_name" in opts ||
          "name" in opts ||
          "tbl" in opts)
      ) {
        return { ...opts, schema: tupleArr[0] };
      }
      return { table: tupleArr[0], ...opts };
    }
    return { table: tupleArr[0], schema: tupleArr[1] };
  }
  return val;
};

export const unwrapDropTableParams = (val: unknown): unknown => {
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
    "table" in val
  ) {
    const tVal = val["table"];
    if (isMapLike(tVal)) {
      return mapToRecord(tVal);
    }
    if (Array.isArray(tVal)) {
      tupleArr = tVal;
    } else if (isSetLike(tVal)) {
      tupleArr = Array.from(tVal);
    }
  }
  if (tupleArr !== undefined) {
    if (tupleArr.length === 0) return {};
    if (tupleArr.length === 1) {
      const single = tupleArr[0];
      if (isMapLike(single)) return mapToRecord(single);
      if (Array.isArray(single) || isSetLike(single)) {
        return unwrapDropTableParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      return { table: single };
    }
    if (tupleArr.length >= 3) {
      if (
        isBoolLikeVal(tupleArr[0]) &&
        typeof tupleArr[1] === "string" &&
        typeof tupleArr[2] === "string"
      ) {
        return isSchemaFirstPair(
          cleanSchemaStr(tupleArr[1]),
          cleanSchemaStr(tupleArr[2]),
        )
          ? { ifExists: tupleArr[0], schema: tupleArr[1], table: tupleArr[2] }
          : { ifExists: tupleArr[0], table: tupleArr[1], schema: tupleArr[2] };
      }
      if (
        typeof tupleArr[0] === "string" &&
        isBoolLikeVal(tupleArr[1]) &&
        typeof tupleArr[2] === "string"
      ) {
        return isSchemaFirstPair(
          cleanSchemaStr(tupleArr[0]),
          cleanSchemaStr(tupleArr[2]),
        )
          ? { schema: tupleArr[0], ifExists: tupleArr[1], table: tupleArr[2] }
          : { table: tupleArr[0], ifExists: tupleArr[1], schema: tupleArr[2] };
      }
      if (
        typeof tupleArr[0] === "string" &&
        typeof tupleArr[1] === "string"
      ) {
        return isSchemaFirstPair(
          cleanSchemaStr(tupleArr[0]),
          cleanSchemaStr(tupleArr[1]),
        )
          ? { schema: tupleArr[0], table: tupleArr[1], ifExists: tupleArr[2] }
          : { table: tupleArr[0], schema: tupleArr[1], ifExists: tupleArr[2] };
      }
    }
    if (isBoolLikeVal(tupleArr[0]) && typeof tupleArr[1] === "string") {
      return { ifExists: tupleArr[0], table: tupleArr[1] };
    }
    if (typeof tupleArr[0] === "string" && isBoolLikeVal(tupleArr[1])) {
      return { table: tupleArr[0], ifExists: tupleArr[1] };
    }
    if (typeof tupleArr[0] === "string" && typeof tupleArr[1] === "string") {
      return isSchemaFirstPair(
        cleanSchemaStr(tupleArr[0]),
        cleanSchemaStr(tupleArr[1]),
      )
        ? { schema: tupleArr[0], table: tupleArr[1] }
        : { table: tupleArr[0], schema: tupleArr[1] };
    }
    if (isPlainRecord(tupleArr[1])) {
      const opts = isMapLike(tupleArr[1])
        ? mapToRecord(tupleArr[1])
        : tupleArr[1];
      if (isBoolLikeVal(tupleArr[0])) {
        return { ifExists: tupleArr[0], ...opts };
      }
      if (
        typeof tupleArr[0] === "string" &&
        ("table" in opts ||
          "tableName" in opts ||
          "table_name" in opts ||
          "name" in opts ||
          "tbl" in opts)
      ) {
        return { ...opts, schema: tupleArr[0] };
      }
      return { table: tupleArr[0], ...opts };
    }
    return { table: tupleArr[0], ifExists: tupleArr[1] };
  }
  return val;
};

export const unwrapManageTableFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  const unpackedTable = isSetLike(rec["table"])
    ? Array.from(rec["table"])
    : rec["table"];
  if (
    rec["schema"] === undefined &&
    Array.isArray(unpackedTable) &&
    unpackedTable.length === 2 &&
    typeof unpackedTable[0] === "string" &&
    typeof unpackedTable[1] === "string"
  ) {
    if (
      isSchemaFirstPair(
        cleanSchemaStr(unpackedTable[0]),
        cleanSchemaStr(unpackedTable[1]),
      )
    ) {
      rec["schema"] = unpackedTable[0];
      rec["table"] = unpackedTable[1];
    } else {
      rec["table"] = unpackedTable[0];
      rec["schema"] = unpackedTable[1];
    }
  }
  for (const k of keys) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(kVal) && kVal.length === 1) {
      rec[k] = kVal[0];
    }
  }
};
