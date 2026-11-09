/**
 * db-mcp - Geo BoundingBox Positional Normalizer
 */

import { splitQuotedCommaColumns } from "../../../../adapters/sqlite/schemas/geo.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import { DECIMAL_COORD_STR_REGEX, toGeoRecordOrNull } from "./distance.js";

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
    const isNumericLikeStr = (s: string): boolean =>
      /^\s*[-+]?(?:(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?|0[xXbBoO][0-9a-fA-F]+|Infinity)\s*$/i.test(
        s,
      );
    const isSetLike = (val: unknown): val is Iterable<unknown> =>
      val instanceof Set ||
      Object.prototype.toString.call(val) === "[object Set]";
    const toCoordPairArr = (val: unknown): unknown[] | null => {
      if (Array.isArray(val)) return val as unknown[];
      if (isSetLike(val)) return Array.from(val);
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
          try {
            const parsed = JSON.parse(trimmed) as unknown;
            if (Array.isArray(parsed)) return parsed as unknown[];
          } catch {
            // fall through
          }
        } else if (trimmed.includes(",")) {
          const split = splitQuotedCommaColumns(trimmed);
          if (split.length === 2) return split;
        }
      }
      return null;
    };
    const isCoordTupleArg = (val: unknown): boolean => {
      const arr = toCoordPairArr(val);
      return (
        arr !== null &&
        arr.length === 2 &&
        typeof arr[0] === "string" &&
        typeof arr[1] === "string" &&
        !isNumericLikeStr(arr[0]) &&
        !isNumericLikeStr(arr[1])
      );
    };
    const unwrapSingleCol = (val: unknown): unknown => {
      if (Array.isArray(val) && val.length === 1) return val[0];
      if (isSetLike(val)) {
        const arr = Array.from(val);
        if (arr.length === 1) return arr[0];
      }
      if (
        ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val))
      ) {
        const arr = Array.from(val as unknown as ArrayLike<unknown>);
        if (arr.length === 1) return arr[0];
      }
      return val;
    };
    const isNonNumericColStr = (val: unknown): boolean => {
      const u = unwrapSingleCol(val);
      return (
        typeof u === "string" &&
        u.trim() !== "" &&
        !isNumericLikeStr(u) &&
        !isCoordTupleArg(val)
      );
    };
    const isScalarCoordItem = (item: unknown): boolean => {
      const u = unwrapSingleCol(item);
      return (
        typeof u === "number" ||
        typeof u === "bigint" ||
        (typeof u === "string" && isNumericLikeStr(u))
      );
    };
    const isBoundsTuple = (val: unknown): boolean => {
      if (Array.isArray(val) || isSetLike(val)) {
        const arr = Array.from(val as Iterable<unknown>);
        if (arr.length === 4 && arr.every(isScalarCoordItem)) {
          return true;
        }
        if (arr.length === 2) {
          const isPt = (pt: unknown): boolean => {
            if (Array.isArray(pt) || isSetLike(pt)) {
              const pArr = Array.from(pt as Iterable<unknown>);
              return pArr.length === 2 && pArr.every(isScalarCoordItem);
            }
            const ptRec = toGeoRecordOrNull(pt);
            return (
              ptRec !== null &&
              ("lat" in ptRec || "latitude" in ptRec) &&
              ("lon" in ptRec || "lng" in ptRec || "longitude" in ptRec)
            );
          };
          if (isPt(arr[0]) && isPt(arr[1])) return true;
        }
        return false;
      }
      if (
        ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 4
      ) {
        return true;
      }
      if (typeof val === "string") {
        const t = val.trim();
        if (t.startsWith("[") && t.endsWith("]")) {
          try {
            const parsed = JSON.parse(t) as unknown;
            if (Array.isArray(parsed) && parsed.length >= 4) return true;
          } catch {
            // fall through
          }
        } else if (t.includes(",")) {
          const parts = t.split(",").map((p) => p.trim());
          if (
            parts.length === 4 &&
            parts.every((p) =>
              DECIMAL_COORD_STR_REGEX.test(
                p.replace(/^["'`]+|["'`]+$/g, "").trim(),
              ),
            )
          ) {
            return true;
          }
        }
      }
      return false;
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
    const hasCoordColInRecord = (val: unknown): boolean => {
      const rec = toGeoRecordOrNull(val);
      return (
        rec !== null &&
        ("latColumn" in rec ||
          "lat_column" in rec ||
          "latCol" in rec ||
          "lat_col" in rec ||
          "latitudeColumn" in rec ||
          "latitude_column" in rec ||
          "coordColumns" in rec ||
          "coord_columns" in rec ||
          "coordinates" in rec ||
          "coords" in rec ||
          "lat" in rec ||
          "latitude" in rec ||
          (typeof args[1] === "string" &&
            args[1].includes(".") &&
            ("lonColumn" in rec ||
              "lon_column" in rec ||
              "lonCol" in rec ||
              "lon_col" in rec ||
              "lngCol" in rec ||
              "lng_col" in rec ||
              "lngColumn" in rec ||
              "lng_column" in rec ||
              "longitudeColumn" in rec ||
              "longitude_column" in rec ||
              "lon" in rec ||
              "lng" in rec ||
              "longitude" in rec)))
      );
    };
    const unquotedArg0 =
      typeof args[0] === "string"
        ? args[0]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
        : "";
    const unquotedArg1 =
      typeof args[1] === "string"
        ? args[1]
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim()
        : "";
    const hasOmittedTable =
      args.length >= 3 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
      isNonNumericColStr(args[1]) &&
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
      isNonNumericColStr(args[2]) &&
      (isScalarCoordItem(args[3]) || isBoundsTupleOrObj(args[3]));
    const hasLeadingSchema =
      !hasOmittedTable &&
      !hasLeadingSchemaWithOmittedTable &&
      args.length >= 2 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      (((/^(?:main|temp)$/i.test(unquotedArg0) ||
        /^(?:main|temp)$/i.test(unquotedArg1)) &&
        (Array.isArray(args[2]) ||
          typeof args[3] === "string" ||
          isNonNumericColStr(args[3]) ||
          toGeoRecordOrNull(args[2]) !== null ||
          (isNonNumericColStr(args[2]) &&
            toGeoRecordOrNull(args[3]) !== null))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          (args.length >= 8 ||
            (args.length >= 5 &&
              (isBoundsTupleOrObj(args[4]) ||
                toGeoRecordOrNull(args[args.length - 1]) !== null)))));
    const coordIdx = hasOmittedTable
      ? 0
      : hasLeadingSchemaWithOmittedTable
        ? 1
        : hasLeadingSchema
          ? 2
          : 1;
    const coordArg = args[coordIdx];
    const coordArr = toCoordPairArr(coordArg);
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
        (typeof args[boundsIdx] === "string" ||
          args[boundsIdx] instanceof Map ||
          Object.prototype.toString.call(args[boundsIdx]) === "[object Map]"));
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
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple ||
      hasCompactBounds
    ) {
      effectiveParamMapping = baseBbox;
    }
    if (args.length > baseBbox.length) {
      const isSqlCondStr = (s: string): boolean => {
        const t = s.trim();
        if (t.startsWith("{") || /^\[\s*(?:\{|\])/.test(t)) {
          return true;
        }
        if (t.startsWith("[") && t.endsWith("]")) {
          try {
            const parsed: unknown = JSON.parse(t);
            if (Array.isArray(parsed)) {
              return (
                parsed.length === 0 || parsed.some((item) => isRecord(item))
              );
            }
          } catch {
            // Fall through to unquoted SQL operator check
          }
        }
        const unquoted = t.replace(
          /"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]/g,
          " ",
        );
        return /[=<>!()]|\b(?:is|in|like|glob|between|and|or|not)\b/i.test(
          unquoted,
        );
      };
      const dynamicMapping = [...baseBbox];
      const restKeys = ["limit", "returnColumns", "conditions"];
      for (let i = baseBbox.length; i < args.length; i++) {
        const arg = args[i];
        const effectiveScalar = unwrapSingleCol(arg);
        if (
          (typeof effectiveScalar === "number" ||
            typeof effectiveScalar === "bigint" ||
            (typeof effectiveScalar === "string" &&
              isNumericLikeStr(effectiveScalar))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          (Array.isArray(arg) || isSetLike(arg)) &&
          Array.from(arg as Iterable<unknown>).every(
            (item) => typeof item === "string",
          ) &&
          !dynamicMapping.includes("returnColumns")
        ) {
          dynamicMapping.push("returnColumns");
        } else if (
          (Array.isArray(arg) || isRecord(arg) || isSetOrMap(arg)) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
        } else if (typeof arg === "string") {
          if (isSqlCondStr(arg) && !dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else if (!dynamicMapping.includes("returnColumns")) {
            dynamicMapping.push("returnColumns");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          } else {
            const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
            if (fallback !== undefined) dynamicMapping.push(fallback);
          }
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
      effectiveParamMapping = dynamicMapping;
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
