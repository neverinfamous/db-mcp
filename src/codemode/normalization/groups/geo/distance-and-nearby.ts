/**
 * db-mcp - Geo Distance and Nearby Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  DECIMAL_COORD_STR_REGEX,
  toGeoRecordOrNull,
  normalizeGeoDistance,
} from "./distance.js";
import {
  hasGeoCoordColInRecord,
  isCommaDecimalCoordTuple,
  isGeoCoordTupleArg,
  isGeoNonNumericColStr,
  isGeoNumericLikeStr,
  isGeoNumericTypedArray,
  isGeoSetLike,
  isGeoSqlCondStr,
  isStringCollection,
  stripGeoToken,
  toGeoCoordPairArr,
  unwrapGeoSingleCol,
} from "./geo-shared-helpers.js";

export { DECIMAL_COORD_STR_REGEX, toGeoRecordOrNull, normalizeGeoDistance };

const isCenterTuple = (val: unknown): boolean => {
  if (Array.isArray(val) && val.length >= 2) return true;
  if (isGeoSetLike(val) && Array.from(val).length >= 2) return true;
  if (isGeoNumericTypedArray(val) && val.length >= 2) {
    return true;
  }
  if (typeof val !== "string") return false;
  const t = val.trim();
  if (t.startsWith("[") && t.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(t);
      if (Array.isArray(parsed) && parsed.length >= 2) return true;
    } catch {
      // fall through
    }
    return false;
  }
  return isCommaDecimalCoordTuple(t, 2);
};

const isCenterTupleOrObj = (val: unknown): boolean => {
  if (isCenterTuple(val)) return true;
  const rec = toGeoRecordOrNull(val);
  return (
    rec !== null &&
    ("lat" in rec ||
      "latitude" in rec ||
      "lon" in rec ||
      "lng" in rec ||
      "longitude" in rec ||
      "centerLat" in rec ||
      "center_lat" in rec ||
      "centerLatitude" in rec ||
      "center_latitude" in rec ||
      "centerLon" in rec ||
      "center_lon" in rec ||
      "centerLng" in rec ||
      "center_lng" in rec ||
      "centerLongitude" in rec ||
      "center_longitude" in rec)
  );
};

const isUnitStr = (s: string): boolean =>
  /^(?:km|kms|kilometer|kilometers|kilometre|kilometres|miles|mile|mi|meters|meter|metre|metres|m)$/i.test(
    s
      .trim()
      .replace(/^["'`]+|["'`]+$/g, "")
      .trim(),
  );

const NEARBY_REST_KEYS = [
  "unit",
  "limit",
  "returnColumns",
  "conditions",
] as const;

const pushNearbyFallback = (dynamicMapping: string[]): void => {
  const fallback = NEARBY_REST_KEYS.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) dynamicMapping.push(fallback);
};

const pushNearbyStringKey = (arg: string, dynamicMapping: string[]): void => {
  if (isGeoSqlCondStr(arg) && !dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else if (
    (arg.includes(",") ||
      arg.trim() === "*" ||
      arg.trim().endsWith(".*") ||
      (arg.trim().startsWith("[") && arg.trim().endsWith("]"))) &&
    !dynamicMapping.includes("returnColumns")
  ) {
    dynamicMapping.push("returnColumns");
  } else if (
    !dynamicMapping.includes("unit") &&
    (!dynamicMapping.includes("limit") || isUnitStr(arg))
  ) {
    dynamicMapping.push("unit");
  } else if (!dynamicMapping.includes("returnColumns")) {
    dynamicMapping.push("returnColumns");
  } else if (!dynamicMapping.includes("conditions")) {
    dynamicMapping.push("conditions");
  } else {
    pushNearbyFallback(dynamicMapping);
  }
};

const hasNearbyLeadingSchema = (
  args: readonly unknown[],
  hasOmittedTable: boolean,
  hasLeadingSchemaWithOmittedTable: boolean,
  unquotedArg0: string,
  unquotedArg1: string,
): boolean =>
  !hasOmittedTable &&
  !hasLeadingSchemaWithOmittedTable &&
  args.length >= 2 &&
  typeof args[0] === "string" &&
  typeof args[1] === "string" &&
  (((/^(?:main|temp)$/i.test(unquotedArg0) ||
    /^(?:main|temp)$/i.test(unquotedArg1)) &&
    (Array.isArray(args[2]) ||
      typeof args[3] === "string" ||
      toGeoRecordOrNull(args[2]) !== null ||
      (typeof args[2] === "string" && toGeoRecordOrNull(args[3]) !== null))) ||
    isGeoCoordTupleArg(args[2]) ||
    hasGeoCoordColInRecord(args[2], args[1]) ||
    (isGeoNonNumericColStr(args[2], false) &&
      isGeoNonNumericColStr(args[3], false) &&
      (args.length >= 7 ||
        (args.length >= 5 &&
          (isCenterTupleOrObj(args[4]) ||
            toGeoRecordOrNull(args[4]) !== null)) ||
        (args.length >= 6 &&
          (typeof args[4] === "number" ||
            typeof args[4] === "bigint" ||
            (typeof args[4] === "string" && isGeoNumericLikeStr(args[4]))) &&
          toGeoRecordOrNull(args[5]) !== null))));

const resolveNearbyBaseMapping = (
  args: readonly unknown[],
): { baseNearby: string[]; shouldApply: boolean } => {
  const unquotedArg0 = stripGeoToken(args[0]);
  const unquotedArg1 = stripGeoToken(args[1]);
  const hasOmittedTable =
    args.length >= 3 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
    isGeoNonNumericColStr(args[1], false) &&
    (typeof args[2] === "number" ||
      typeof args[2] === "bigint" ||
      (typeof args[2] === "string" && isGeoNumericLikeStr(args[2])) ||
      isCenterTupleOrObj(args[2]));
  const hasLeadingSchemaWithOmittedTable =
    !hasOmittedTable &&
    args.length >= 4 &&
    typeof args[0] === "string" &&
    !unquotedArg0.includes(".") &&
    typeof args[1] === "string" &&
    args[1].includes(".") &&
    !(
      unquotedArg0 !== "" &&
      unquotedArg1.toLowerCase().startsWith(`${unquotedArg0.toLowerCase()}.`)
    ) &&
    isGeoNonNumericColStr(args[2], false) &&
    (typeof args[3] === "number" ||
      typeof args[3] === "bigint" ||
      (typeof args[3] === "string" && isGeoNumericLikeStr(args[3])) ||
      isCenterTupleOrObj(args[3]));
  const hasLeadingSchema = hasNearbyLeadingSchema(
    args,
    hasOmittedTable,
    hasLeadingSchemaWithOmittedTable,
    unquotedArg0,
    unquotedArg1,
  );
  const coordIdx = hasOmittedTable
    ? 0
    : hasLeadingSchemaWithOmittedTable
      ? 1
      : hasLeadingSchema
        ? 2
        : 1;
  const coordArr = toGeoCoordPairArr(args[coordIdx]);
  const hasCoordTuple =
    !hasOmittedTable &&
    !hasLeadingSchemaWithOmittedTable &&
    coordArr !== null &&
    coordArr.length === 2 &&
    typeof coordArr[0] === "string" &&
    typeof coordArr[1] === "string";
  const centerIdx = coordIdx + (hasCoordTuple ? 1 : 2);
  const hasCompactCenter =
    (args.length >= centerIdx + 1 && isCenterTuple(args[centerIdx])) ||
    (args.length >= centerIdx + 2 && isCenterTupleOrObj(args[centerIdx]));
  const prefixNearby = [
    ...(hasOmittedTable
      ? []
      : hasLeadingSchemaWithOmittedTable
        ? ["schema"]
        : hasLeadingSchema
          ? ["schema", "table"]
          : ["table"]),
    ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
  ];
  const baseNearby = hasCompactCenter
    ? [...prefixNearby, "center", "radius"]
    : [...prefixNearby, "centerLat", "centerLon", "radius"];
  return {
    baseNearby,
    shouldApply:
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple ||
      hasCompactCenter,
  };
};

const appendNearbyTrailingMapping = (
  args: readonly unknown[],
  baseNearby: readonly string[],
): string[] => {
  const dynamicMapping = [...baseNearby];
  for (let i = baseNearby.length; i < args.length; i++) {
    const arg = args[i];
    const effectiveScalar = unwrapGeoSingleCol(arg, false);
    const wasUnwrapped = effectiveScalar !== arg;
    if (
      (typeof effectiveScalar === "number" ||
        typeof effectiveScalar === "bigint" ||
        (typeof effectiveScalar === "string" &&
          isGeoNumericLikeStr(effectiveScalar))) &&
      !dynamicMapping.includes("limit")
    ) {
      dynamicMapping.push("limit");
    } else if (
      wasUnwrapped &&
      typeof effectiveScalar === "string" &&
      isUnitStr(effectiveScalar) &&
      !dynamicMapping.includes("unit")
    ) {
      dynamicMapping.push("unit");
    } else if (
      isStringCollection(arg) &&
      !dynamicMapping.includes("returnColumns")
    ) {
      dynamicMapping.push("returnColumns");
    } else if (
      (Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg)) &&
      !dynamicMapping.includes("conditions")
    ) {
      dynamicMapping.push("conditions");
    } else if (typeof arg === "string") {
      pushNearbyStringKey(arg, dynamicMapping);
    } else {
      pushNearbyFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
};

export function normalizeGeoNearby(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "nearby" ||
    scopedKey === "geo.nearby" ||
    methodName === "near" ||
    scopedKey === "geo.near" ||
    methodName === "geoNearby" ||
    scopedKey === "geo.geoNearby" ||
    methodName === "withinRadius" ||
    scopedKey === "geo.withinRadius"
  ) {
    const { baseNearby, shouldApply } = resolveNearbyBaseMapping(args);
    if (shouldApply) {
      effectiveParamMapping = baseNearby;
    }
    if (args.length > baseNearby.length) {
      effectiveParamMapping = appendNearbyTrailingMapping(args, baseNearby);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
