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

export const unwrapDropObjectParams = (
  val: unknown,
  primaryKey: string,
  aliasKeys: readonly string[],
  seen: WeakSet<object> = new WeakSet(),
): unknown => {
  if (val !== null && typeof val === "object") {
    if (seen.has(val)) {
      return undefined;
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
    primaryKey in val
  ) {
    const tVal = val[primaryKey];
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
        return unwrapDropObjectParams(single, primaryKey, aliasKeys, seen);
      }
      if (typeof single === "object" && single !== null) return single;
      return { [primaryKey]: single };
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
          ? {
              ifExists: tupleArr[0],
              schema: tupleArr[1],
              [primaryKey]: tupleArr[2],
            }
          : {
              ifExists: tupleArr[0],
              [primaryKey]: tupleArr[1],
              schema: tupleArr[2],
            };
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
          ? {
              schema: tupleArr[0],
              ifExists: tupleArr[1],
              [primaryKey]: tupleArr[2],
            }
          : {
              [primaryKey]: tupleArr[0],
              ifExists: tupleArr[1],
              schema: tupleArr[2],
            };
      }
      if (
        typeof tupleArr[0] === "string" &&
        typeof tupleArr[1] === "string"
      ) {
        return isSchemaFirstPair(
          cleanSchemaStr(tupleArr[0]),
          cleanSchemaStr(tupleArr[1]),
        )
          ? {
              schema: tupleArr[0],
              [primaryKey]: tupleArr[1],
              ifExists: tupleArr[2],
            }
          : {
              [primaryKey]: tupleArr[0],
              schema: tupleArr[1],
              ifExists: tupleArr[2],
            };
      }
    }
    if (isBoolLikeVal(tupleArr[0]) && typeof tupleArr[1] === "string") {
      return { ifExists: tupleArr[0], [primaryKey]: tupleArr[1] };
    }
    if (typeof tupleArr[0] === "string" && isBoolLikeVal(tupleArr[1])) {
      return { [primaryKey]: tupleArr[0], ifExists: tupleArr[1] };
    }
    if (typeof tupleArr[0] === "string" && typeof tupleArr[1] === "string") {
      return isSchemaFirstPair(
        cleanSchemaStr(tupleArr[0]),
        cleanSchemaStr(tupleArr[1]),
      )
        ? { schema: tupleArr[0], [primaryKey]: tupleArr[1] }
        : { [primaryKey]: tupleArr[0], schema: tupleArr[1] };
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
        aliasKeys.some((k) => k in opts)
      ) {
        return { ...opts, schema: tupleArr[0] };
      }
      return { [primaryKey]: tupleArr[0], ...opts };
    }
    return { [primaryKey]: tupleArr[0], ifExists: tupleArr[1] };
  }
  return val;
};

export const unwrapDropTableParams = (val: unknown): unknown =>
  unwrapDropObjectParams(val, "table", [
    "table",
    "tableName",
    "table_name",
    "name",
    "tbl",
  ]);

export const unwrapListByTableParams = (
  val: unknown,
  excludeKey: string,
): unknown => {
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
        return unwrapListByTableParams(single, excludeKey);
      }
      if (typeof single === "object" && single !== null) return single;
      if (isBoolLikeVal(single)) return { [excludeKey]: single };
      const cleanSingle = cleanSchemaStr(single);
      if (cleanSingle === "main" || cleanSingle === "temp") {
        return { schema: single };
      }
      return { table: single };
    }
    const out: Record<string, unknown> = {};
    const strItems: string[] = [];
    for (const a of tupleArr) {
      if (isMapLike(a)) {
        Object.assign(out, mapToRecord(a));
      } else if (isPlainRecord(a)) {
        Object.assign(out, a);
      } else if (isBoolLikeVal(a) && out[excludeKey] === undefined) {
        out[excludeKey] = a;
      } else if (typeof a === "string") {
        strItems.push(a);
      } else if (out["table"] === undefined) {
        out["table"] = a;
      }
    }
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
    } else if (strItems.length === 1) {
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
    return out;
  }
  return val;
};

export const unwrapManageTargetFields = (
  rec: Record<string, unknown>,
  primaryKey: string,
  keys: readonly string[],
): void => {
  const unpackedTarget = isSetLike(rec[primaryKey])
    ? Array.from(rec[primaryKey])
    : rec[primaryKey];
  if (Array.isArray(unpackedTarget) && unpackedTarget.length === 2) {
    if (
      typeof unpackedTarget[0] === "string" &&
      isBoolLikeVal(unpackedTarget[1]) &&
      rec["ifExists"] === undefined
    ) {
      rec[primaryKey] = unpackedTarget[0];
      rec["ifExists"] = unpackedTarget[1];
    } else if (
      isBoolLikeVal(unpackedTarget[0]) &&
      typeof unpackedTarget[1] === "string" &&
      rec["ifExists"] === undefined
    ) {
      rec["ifExists"] = unpackedTarget[0];
      rec[primaryKey] = unpackedTarget[1];
    } else if (
      rec["schema"] === undefined &&
      typeof unpackedTarget[0] === "string" &&
      typeof unpackedTarget[1] === "string"
    ) {
      if (
        isSchemaFirstPair(
          cleanSchemaStr(unpackedTarget[0]),
          cleanSchemaStr(unpackedTarget[1]),
        )
      ) {
        rec["schema"] = unpackedTarget[0];
        rec[primaryKey] = unpackedTarget[1];
      } else {
        rec[primaryKey] = unpackedTarget[0];
        rec["schema"] = unpackedTarget[1];
      }
    }
  }
  for (const k of keys) {
    const kVal = isSetLike(rec[k]) ? Array.from(rec[k]) : rec[k];
    if (Array.isArray(kVal) && kVal.length === 1) {
      rec[k] = kVal[0];
    }
  }
};

export const unwrapManageTableFields = (
  rec: Record<string, unknown>,
  keys: readonly string[],
): void => {
  unwrapManageTargetFields(rec, "table", keys);
};

export const unwrapCreateTriggerParams = (val: unknown): unknown => {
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
    "name" in val
  ) {
    const tVal = val["name"];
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
        return unwrapCreateTriggerParams(single);
      }
      if (typeof single === "object" && single !== null) return single;
      return { name: single };
    }
    const isTimingVal = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(BEFORE|AFTER|INSTEAD[\s_-]+OF)$/i.test(cleanSchemaStr(v));
    const isEventVal = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(INSERT|UPDATE|DELETE)$/i.test(cleanSchemaStr(v));
    const last = tupleArr[tupleArr.length - 1];
    const trailingOpts = isMapLike(last)
      ? mapToRecord(last)
      : isPlainRecord(last)
        ? last
        : undefined;
    const pos =
      trailingOpts !== undefined ? tupleArr.slice(0, -1) : tupleArr;
    const out: Record<string, unknown> =
      trailingOpts !== undefined ? { ...trailingOpts } : {};
    if (pos.length >= 5 && isTimingVal(pos[2]) && isEventVal(pos[3])) {
      out["name"] = pos[0];
      out["table"] = pos[1];
      out["timing"] = pos[2];
      out["event"] = pos[3];
      out["body"] = pos[4];
      if (typeof pos[5] === "string") out["schema"] = pos[5];
    } else if (pos.length >= 4 && isEventVal(pos[2])) {
      out["name"] = pos[0];
      out["table"] = pos[1];
      out["event"] = pos[2];
      out["body"] = pos[3];
      if (typeof pos[4] === "string") out["schema"] = pos[4];
    } else if (pos.length >= 1 && out["name"] === undefined) {
      out["name"] = pos[0];
      if (pos.length >= 2 && out["table"] === undefined) {
        out["table"] = pos[1];
      }
    }
    return out;
  }
  return val;
};
