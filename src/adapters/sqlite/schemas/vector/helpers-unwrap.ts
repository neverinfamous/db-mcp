/**
 * Shared Tuple / Map / Set Unwrapping Helper for Vector Input Schemas
 */

import { normalizeParams } from "../../../../codemode/normalization/index.js";
import { isRecord } from "../../../../utils/type-guards.js";

/**
 * Unwrap single-argument Code Mode tuples, Sets, Maps, or single-element
 * primary-key array/Set/Map wrappers into a parameter record before validation.
 */
export function unwrapVectorTupleOrMapParams(
  val: unknown,
  methodName:
    | "createTable"
    | "store"
    | "batchStore"
    | "search"
    | "get"
    | "delete"
    | "count"
    | "stats"
    | "dimensions",
  primaryKey: "tableName" | "table",
): unknown {
  const isSetVal = (v: unknown): v is Iterable<unknown> =>
    v instanceof Set || Object.prototype.toString.call(v) === "[object Set]";
  const isMapVal = (v: unknown): v is Map<unknown, unknown> =>
    v instanceof Map || Object.prototype.toString.call(v) === "[object Map]";
  if (isMapVal(val)) {
    return Object.fromEntries(val.entries());
  }
  let tupleArr: unknown[] | undefined;
  let extraProps: Record<string, unknown> | undefined;
  if (Array.isArray(val)) {
    tupleArr = val;
  } else if (isSetVal(val)) {
    tupleArr = Array.from(val);
  } else if (isRecord(val) && primaryKey in val) {
    const inner = val[primaryKey];
    const keys = Object.keys(val);
    if (keys.length === 1) {
      if (Array.isArray(inner)) {
        tupleArr = inner;
      } else if (isSetVal(inner)) {
        tupleArr = Array.from(inner);
      } else if (isMapVal(inner)) {
        return Object.fromEntries(inner.entries());
      }
    } else if (Array.isArray(inner) || isSetVal(inner)) {
      const arr = Array.isArray(inner) ? inner : Array.from(inner);
      const isTwoStringScope =
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string";
      if (!isTwoStringScope && arr.length >= 2) {
        tupleArr = arr;
        extraProps = Object.fromEntries(
          Object.entries(val).filter(([k]) => k !== primaryKey),
        );
      }
    }
  }
  if (tupleArr === undefined) return val;
  if (tupleArr.length === 0) return extraProps ?? {};
  if (tupleArr.length === 1) {
    const single = tupleArr[0];
    if (isMapVal(single)) return Object.fromEntries(single.entries());
    if (Array.isArray(single) || isSetVal(single)) {
      return unwrapVectorTupleOrMapParams(single, methodName, primaryKey);
    }
    if (isRecord(single)) {
      return extraProps ? { ...single, ...extraProps } : single;
    }
    return extraProps
      ? { [primaryKey]: single, ...extraProps }
      : { [primaryKey]: single };
  }
  return normalizeParams(
    methodName,
    extraProps ? [...tupleArr, extraProps] : tupleArr,
    "vector",
  );
}
