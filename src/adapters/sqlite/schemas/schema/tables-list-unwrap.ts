import { isRecord } from "../../../../utils/type-guards.js";
import {
  isMapLike,
  isSetLike,
  isUnknownArray,
  mapLikeToRecord,
} from "../schema-container-guards.js";
import { defineSafeProp } from "./tables-direct-preprocess.js";

export { isMapLike, isSetLike, isUnknownArray };

export const mapToRecord = (
  m: object & Iterable<[unknown, unknown]>,
): Record<string, unknown> => {
  const rec: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(mapLikeToRecord(m))) {
    defineSafeProp(rec, k, v);
  }
  return rec;
};

export const assignSafeProps = (
  target: Record<string, unknown>,
  source: Record<string, unknown>,
): void => {
  for (const [k, v] of Object.entries(source)) {
    if (k !== "__proto__") {
      defineSafeProp(target, k, v);
    }
  }
};

export const cleanSchemaStr = (v: unknown): string =>
  typeof v === "string"
    ? v.trim().replace(/^["'`[]|["'`\]]$/g, "").trim().toLowerCase()
    : "";

const extractListTablesTuple = (val: unknown): unknown[] | undefined => {
  if (isUnknownArray(val)) {
    return val;
  }
  if (isSetLike(val)) {
    return Array.from(val);
  }
  if (
    isRecord(val) &&
    Object.keys(val).length === 1 &&
    "search" in val
  ) {
    const sVal = val["search"];
    if (isUnknownArray(sVal)) {
      return sVal;
    }
    if (isSetLike(sVal)) {
      return Array.from(sVal);
    }
  }
  return undefined;
};

const unwrapListTablesSingle = (single: unknown): unknown => {
  if (isMapLike(single)) {
    return mapToRecord(single);
  }
  if (Array.isArray(single) || isSetLike(single)) {
    return unwrapListTablesParams(single);
  }
  if (typeof single === "object" && single !== null) {
    return single;
  }
  if (typeof single === "boolean") {
    return { excludeSystemTables: single };
  }
  if (typeof single === "number" || typeof single === "bigint") {
    return { limit: single };
  }
  if (typeof single === "string") {
    const clean = cleanSchemaStr(single);
    if (clean === "true" || clean === "false") {
      return { excludeSystemTables: single };
    }
    if (/^-?\d+$/.test(clean)) {
      return { limit: single };
    }
    if (clean === "main" || clean === "temp") {
      return { schema: single };
    }
  }
  return { search: single };
};

const applyListTablesStringArg = (
  out: Record<string, unknown>,
  arg: string,
): void => {
  const clean = cleanSchemaStr(arg);
  if (
    (clean === "true" || clean === "false") &&
    out["excludeSystemTables"] === undefined
  ) {
    out["excludeSystemTables"] = arg;
  } else if (
    (clean === "main" || clean === "temp") &&
    out["schema"] === undefined
  ) {
    out["schema"] = arg;
  } else if (out["search"] === undefined) {
    out["search"] = arg;
  } else if (out["schema"] === undefined) {
    out["schema"] = arg;
  }
};

const applyListTablesTupleArg = (
  out: Record<string, unknown>,
  arg: unknown,
  isLast: boolean,
): void => {
  if (isLast && !Array.isArray(arg) && !isSetLike(arg)) {
    if (isMapLike(arg)) {
      assignSafeProps(out, mapToRecord(arg));
      return;
    }
    if (isRecord(arg)) {
      assignSafeProps(out, arg);
      return;
    }
  }
  if (typeof arg === "boolean" && out["excludeSystemTables"] === undefined) {
    out["excludeSystemTables"] = arg;
    return;
  }
  if (typeof arg === "number" || typeof arg === "bigint") {
    if (out["limit"] === undefined) {
      out["limit"] = arg;
    } else if (out["offset"] === undefined) {
      out["offset"] = arg;
    }
    return;
  }
  if (typeof arg === "string") {
    applyListTablesStringArg(out, arg);
  }
};

export const unwrapListTablesParams = (val: unknown): unknown => {
  if (isMapLike(val)) {
    return mapToRecord(val);
  }
  if (
    isRecord(val) &&
    Object.keys(val).length === 1 &&
    "search" in val &&
    isMapLike(val["search"])
  ) {
    return mapToRecord(val["search"]);
  }
  const tupleArr = extractListTablesTuple(val);
  if (tupleArr === undefined) {
    return val;
  }
  if (tupleArr.length === 0) {
    return {};
  }
  if (tupleArr.length === 1) {
    return unwrapListTablesSingle(tupleArr[0]);
  }
  const out: Record<string, unknown> = {};
  for (let i = 0; i < tupleArr.length; i++) {
    applyListTablesTupleArg(out, tupleArr[i], i === tupleArr.length - 1);
  }
  return out;
};
