/**
 * db-mcp - Geo Distance and Nearby Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeGeoDistance(
  state: PositionalNormalizationState,
  methodName: string,
  _scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  const { args, effectiveParamMapping } = state;

  if (
    groupName === "geo" &&
    (methodName === "distance" ||
      methodName === "dist" ||
      methodName === "geoDistance") &&
    args.length >= 2
  ) {
    const toPointCollectionArr = (v: unknown): unknown[] | null => {
      if (Array.isArray(v)) return v as unknown[];
      if (
        v instanceof Set ||
        Object.prototype.toString.call(v) === "[object Set]"
      ) {
        return Array.from(v as Iterable<unknown>);
      }
      if (
        ArrayBuffer.isView(v) &&
        !(v instanceof DataView) &&
        !(v instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(v))
      ) {
        return Array.from(v as unknown as ArrayLike<unknown>);
      }
      return null;
    };
    const isScalarCoord = (v: unknown): boolean =>
      typeof v === "number" || typeof v === "bigint" || typeof v === "string";
    const extractPt = (pt: unknown): [unknown, unknown] | null => {
      const arr = toPointCollectionArr(pt);
      if (
        arr !== null &&
        arr.length === 2 &&
        isScalarCoord(arr[0]) &&
        isScalarCoord(arr[1])
      ) {
        return [arr[0], arr[1]];
      }
      if (isRecord(pt)) {
        const lat = pt["lat"] ?? pt["latitude"];
        const lon = pt["lon"] ?? pt["lng"] ?? pt["longitude"];
        if (lat !== undefined || lon !== undefined) return [lat, lon];
      }
      return null;
    };
    const camelCopyRecord = (
      rec: Record<string, unknown>,
    ): Record<string, unknown> => {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(rec)) {
        const camelKey = k.replace(/_([a-z0-9])/g, (_, letter: string) =>
          letter.toUpperCase(),
        );
        out[camelKey] = v;
      }
      return out;
    };
    const coll0 = toPointCollectionArr(args[0]);
    if (
      args.length === 2 &&
      coll0 !== null &&
      ((coll0.length >= 2 &&
        extractPt(coll0[0]) !== null &&
        extractPt(coll0[1]) !== null) ||
        (coll0.length >= 4 &&
          isScalarCoord(coll0[0]) &&
          isScalarCoord(coll0[1]) &&
          isScalarCoord(coll0[2]) &&
          isScalarCoord(coll0[3]))) &&
      (typeof args[1] === "string" || isRecord(args[1]))
    ) {
      const out: Record<string, unknown> = { points: args[0] };
      if (typeof args[1] === "string") {
        out["unit"] = args[1];
      } else if (isRecord(args[1])) {
        Object.assign(out, camelCopyRecord(args[1]));
      }
      return out;
    }
    const pt1 = extractPt(args[0]);
    const pt2 = extractPt(args[1]);
    if (pt1 && pt2) {
      const out: Record<string, unknown> = {
        lat1: pt1[0],
        lon1: pt1[1],
        lat2: pt2[0],
        lon2: pt2[1],
      };
      if (typeof args[2] === "string") {
        out["unit"] = args[2];
      } else if (isRecord(args[2])) {
        Object.assign(out, camelCopyRecord(args[2]));
      }
      return out;
    }
    if (args.length === 2 && isRecord(args[0]) && typeof args[1] === "string") {
      return { ...camelCopyRecord(args[0]), unit: args[1] };
    }
    if (args.length === 2 && isRecord(args[0]) && isRecord(args[1])) {
      return { ...camelCopyRecord(args[0]), ...camelCopyRecord(args[1]) };
    }
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}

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
    const toCoordPairArr = (val: unknown): unknown[] | null =>
      Array.isArray(val) ? val : isSetLike(val) ? Array.from(val) : null;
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
    const isNonNumericColStr = (val: unknown): boolean =>
      typeof val === "string" && val.trim() !== "" && !isNumericLikeStr(val);
    const isCenterTuple = (val: unknown): boolean =>
      (Array.isArray(val) && val.length >= 2) ||
      (isSetLike(val) && Array.from(val).length >= 2) ||
      (ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 2);
    const isCenterTupleOrObj = (val: unknown): boolean =>
      isCenterTuple(val) ||
      (isRecord(val) &&
        ("lat" in val ||
          "latitude" in val ||
          "lon" in val ||
          "lng" in val ||
          "longitude" in val));
    const hasCoordColInRecord = (val: unknown): boolean =>
      isRecord(val) &&
      ("latColumn" in val ||
        "lat_column" in val ||
        "latCol" in val ||
        "lat_col" in val ||
        "latitudeColumn" in val ||
        "latitude_column" in val ||
        "coordColumns" in val ||
        "coord_columns" in val ||
        "coordinates" in val ||
        "coords" in val ||
        "lat" in val ||
        "latitude" in val ||
        (typeof args[1] === "string" &&
          args[1].includes(".") &&
          ("lonColumn" in val ||
            "lon_column" in val ||
            "lonCol" in val ||
            "lon_col" in val ||
            "lngCol" in val ||
            "lng_col" in val ||
            "lngColumn" in val ||
            "lng_column" in val ||
            "longitudeColumn" in val ||
            "longitude_column" in val ||
            "lon" in val ||
            "lng" in val ||
            "longitude" in val)));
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
      ((/^(?:main|temp)$/i.test(unquotedArg0) &&
        (Array.isArray(args[2]) ||
          typeof args[3] === "string" ||
          isRecord(args[2]))) ||
        isCoordTupleArg(args[2]) ||
        hasCoordColInRecord(args[2]) ||
        (isNonNumericColStr(args[2]) &&
          isNonNumericColStr(args[3]) &&
          (args.length >= 7 ||
            (args.length >= 5 && isCenterTupleOrObj(args[4])))));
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
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" && isNumericLikeStr(arg))) &&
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
