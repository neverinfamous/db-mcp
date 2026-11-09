/**
 * db-mcp - Geo Distance and Nearby Positional Normalizers
 */

import { splitQuotedCommaColumns } from "../../../../adapters/sqlite/schemas/geo.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import {
  DECIMAL_COORD_STR_REGEX,
  toGeoRecordOrNull,
  normalizeGeoDistance,
} from "./distance.js";

export { DECIMAL_COORD_STR_REGEX, toGeoRecordOrNull, normalizeGeoDistance };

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
    const isCenterTuple = (val: unknown): boolean => {
      if (Array.isArray(val) && val.length >= 2) return true;
      if (isSetLike(val) && Array.from(val).length >= 2) return true;
      if (
        ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 2
      ) {
        return true;
      }
      if (typeof val === "string") {
        const t = val.trim();
        if (t.startsWith("[") && t.endsWith("]")) {
          try {
            const parsed = JSON.parse(t) as unknown;
            if (Array.isArray(parsed) && parsed.length >= 2) return true;
          } catch {
            // fall through
          }
        } else if (t.includes(",")) {
          const parts = t.split(",").map((p) => p.trim());
          if (
            parts.length === 2 &&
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
      (typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" && isNumericLikeStr(args[2])) ||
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
      isNonNumericColStr(args[2]) &&
      (typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" && isNumericLikeStr(args[3])) ||
        isCenterTupleOrObj(args[3]));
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
          toGeoRecordOrNull(args[2]) !== null ||
          (typeof args[2] === "string" && toGeoRecordOrNull(args[3]) !== null))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          (args.length >= 7 ||
            (args.length >= 5 &&
              (isCenterTupleOrObj(args[4]) ||
                toGeoRecordOrNull(args[4]) !== null)) ||
            (args.length >= 6 &&
              (typeof args[4] === "number" ||
                typeof args[4] === "bigint" ||
                (typeof args[4] === "string" && isNumericLikeStr(args[4]))) &&
              toGeoRecordOrNull(args[5]) !== null))));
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
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple ||
      hasCompactCenter
    ) {
      effectiveParamMapping = baseNearby;
    }
    if (args.length > baseNearby.length) {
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
      const isUnitStr = (s: string): boolean =>
        /^(?:km|kms|kilometer|kilometers|kilometre|kilometres|miles|mile|mi|meters|meter|metre|metres|m)$/i.test(
          s
            .trim()
            .replace(/^["'`]+|["'`]+$/g, "")
            .trim(),
        );
      const dynamicMapping = [...baseNearby];
      const restKeys = ["unit", "limit", "returnColumns", "conditions"];
      for (let i = baseNearby.length; i < args.length; i++) {
        const arg = args[i];
        const effectiveScalar = unwrapSingleCol(arg);
        const wasUnwrapped = effectiveScalar !== arg;
        if (
          (typeof effectiveScalar === "number" ||
            typeof effectiveScalar === "bigint" ||
            (typeof effectiveScalar === "string" &&
              isNumericLikeStr(effectiveScalar))) &&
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
