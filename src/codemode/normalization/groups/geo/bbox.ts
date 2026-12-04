/**
 * db-mcp - Geo BoundingBox Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import { toGeoRecordOrNull } from "./distance.js";
import {
  hasGeoCoordColInRecord,
  isCommaDecimalCoordTuple,
  isGeoCoordTupleArg,
  isGeoMapLike,
  isGeoNonNumericColStr,
  isGeoNumericLikeStr,
  isGeoNumericTypedArray,
  isGeoSqlCondStr,
  isStringCollection,
  stripGeoToken,
  toGeoCollectionArray,
  toGeoCoordPairArr,
  unwrapGeoSingleCol,
} from "./geo-shared-helpers.js";

const isScalarCoordItem = (item: unknown): boolean => {
  const u = unwrapGeoSingleCol(item, true);
  return (
    typeof u === "number" ||
    typeof u === "bigint" ||
    (typeof u === "string" && isGeoNumericLikeStr(u))
  );
};

const isBoundsPoint = (pt: unknown): boolean => {
  const pArr = toGeoCollectionArray(pt);
  if (pArr !== null) {
    return pArr.length === 2 && pArr.every(isScalarCoordItem);
  }
  const ptRec = toGeoRecordOrNull(pt);
  return (
    ptRec !== null &&
    ("lat" in ptRec || "latitude" in ptRec) &&
    ("lon" in ptRec || "lng" in ptRec || "longitude" in ptRec)
  );
};

const isBoundsTuple = (val: unknown): boolean => {
  const arr = toGeoCollectionArray(val);
  if (arr !== null) {
    if (arr.length === 4 && arr.every(isScalarCoordItem)) {
      return true;
    }
    return arr.length === 2 && isBoundsPoint(arr[0]) && isBoundsPoint(arr[1]);
  }
  if (isGeoNumericTypedArray(val) && val.length >= 4) {
    return true;
  }
  if (typeof val !== "string") return false;
  const t = val.trim();
  if (t.startsWith("[") && t.endsWith("]")) {
    try {
      const parsed: unknown = JSON.parse(t);
      if (Array.isArray(parsed) && parsed.length >= 4) return true;
    } catch {
      // fall through
    }
    return false;
  }
  return isCommaDecimalCoordTuple(t, 4);
};

const isBoundsTupleOrObj = (val: unknown): boolean => {
  if (isBoundsTuple(val)) return true;
  const rec = toGeoRecordOrNull(val);
  return (
    rec !== null &&
    ("minLat" in rec ||
      "maxLat" in rec ||
      "minLon" in rec ||
      "maxLon" in rec ||
      "min_lat" in rec ||
      "max_lat" in rec ||
      "min_lon" in rec ||
      "max_lon" in rec ||
      "minLatitude" in rec ||
      "maxLatitude" in rec ||
      "minLongitude" in rec ||
      "maxLongitude" in rec ||
      "min_latitude" in rec ||
      "max_latitude" in rec ||
      "min_longitude" in rec ||
      "max_longitude" in rec ||
      "minLng" in rec ||
      "maxLng" in rec ||
      "min_lng" in rec ||
      "max_lng" in rec ||
      "south" in rec ||
      "north" in rec ||
      "west" in rec ||
      "east" in rec ||
      "bounds" in rec ||
      "bbox" in rec ||
      "boundingBox" in rec)
  );
};

const hasBboxLeadingSchema = (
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
      isGeoNonNumericColStr(args[3], true) ||
      toGeoRecordOrNull(args[2]) !== null ||
      (isGeoNonNumericColStr(args[2], true) &&
        toGeoRecordOrNull(args[3]) !== null))) ||
    isGeoCoordTupleArg(args[2]) ||
    hasGeoCoordColInRecord(args[2], args[1]) ||
    (isGeoNonNumericColStr(args[2], true) &&
      isGeoNonNumericColStr(args[3], true) &&
      (args.length >= 8 ||
        (args.length >= 5 &&
          (isBoundsTupleOrObj(args[4]) ||
            toGeoRecordOrNull(args[args.length - 1]) !== null)))));

const resolveBboxPrefixMapping = (
  args: readonly unknown[],
): { baseBbox: string[]; shouldApply: boolean } => {
  const unquotedArg0 = stripGeoToken(args[0]);
  const unquotedArg1 = stripGeoToken(args[1]);
  const hasOmittedTable =
    args.length >= 3 &&
    typeof args[0] === "string" &&
    args[0].includes(".") &&
    !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
    isGeoNonNumericColStr(args[1], true) &&
    (isScalarCoordItem(args[2]) || isBoundsTupleOrObj(args[2]));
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
    isGeoNonNumericColStr(args[2], true) &&
    (isScalarCoordItem(args[3]) || isBoundsTupleOrObj(args[3]));
  const hasLeadingSchema = hasBboxLeadingSchema(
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
  const boundsIdx = coordIdx + (hasCoordTuple ? 1 : 2);
  const hasCompactBounds =
    (args.length >= boundsIdx + 1 && isBoundsTuple(args[boundsIdx])) ||
    (args.length >= boundsIdx + 2 && isBoundsTupleOrObj(args[boundsIdx])) ||
    (args.length === boundsIdx + 1 &&
      isBoundsTupleOrObj(args[boundsIdx]) &&
      (typeof args[boundsIdx] === "string" || isGeoMapLike(args[boundsIdx])));
  const prefixBbox = [
    ...(hasOmittedTable
      ? []
      : hasLeadingSchemaWithOmittedTable
        ? ["schema"]
        : hasLeadingSchema
          ? ["schema", "table"]
          : ["table"]),
    ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
  ];
  const baseBbox = hasCompactBounds
    ? [...prefixBbox, "bounds"]
    : [...prefixBbox, "minLat", "maxLat", "minLon", "maxLon"];
  const shouldApply =
    hasOmittedTable ||
    hasLeadingSchemaWithOmittedTable ||
    hasLeadingSchema ||
    hasCoordTuple ||
    hasCompactBounds;
  return {
    baseBbox,
    shouldApply,
  };
};

const BBOX_REST_KEYS = ["limit", "returnColumns", "conditions"] as const;

const pushBboxFallback = (dynamicMapping: string[]): void => {
  const fallback = BBOX_REST_KEYS.find((k) => !dynamicMapping.includes(k));
  if (fallback !== undefined) {
    dynamicMapping.push(fallback);
  }
};

const appendBboxTrailingMapping = (
  args: readonly unknown[],
  baseBbox: readonly string[],
): string[] => {
  const dynamicMapping = [...baseBbox];
  for (let i = baseBbox.length; i < args.length; i++) {
    const arg = args[i];
    const effectiveScalar = unwrapGeoSingleCol(arg, true);
    if (
      (typeof effectiveScalar === "number" ||
        typeof effectiveScalar === "bigint" ||
        (typeof effectiveScalar === "string" &&
          isGeoNumericLikeStr(effectiveScalar))) &&
      !dynamicMapping.includes("limit")
    ) {
      dynamicMapping.push("limit");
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
      if (isGeoSqlCondStr(arg) && !dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else if (!dynamicMapping.includes("returnColumns")) {
        dynamicMapping.push("returnColumns");
      } else if (!dynamicMapping.includes("conditions")) {
        dynamicMapping.push("conditions");
      } else {
        pushBboxFallback(dynamicMapping);
      }
    } else {
      pushBboxFallback(dynamicMapping);
    }
  }
  return dynamicMapping;
};

export function normalizeGeoBoundingBox(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "boundingBox" ||
    scopedKey === "geo.boundingBox" ||
    methodName === "bbox" ||
    scopedKey === "geo.bbox" ||
    methodName === "geoBoundingBox" ||
    scopedKey === "geo.geoBoundingBox"
  ) {
    const { baseBbox, shouldApply } = resolveBboxPrefixMapping(args);
    if (shouldApply) {
      effectiveParamMapping = baseBbox;
    }
    if (args.length > baseBbox.length) {
      effectiveParamMapping = appendBboxTrailingMapping(args, baseBbox);
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
