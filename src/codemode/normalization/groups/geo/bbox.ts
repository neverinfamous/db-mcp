/**
 * db-mcp - Geo BoundingBox Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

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
    const isBoundsTupleOrObj = (val: unknown): boolean =>
      ((Array.isArray(val) || isSetLike(val)) &&
        Array.from(val as Iterable<unknown>).length === 4 &&
        Array.from(val as Iterable<unknown>).every(
          (item) =>
            typeof item === "number" ||
            typeof item === "bigint" ||
            typeof item === "string",
        )) ||
      (ArrayBuffer.isView(val) &&
        !(val instanceof DataView) &&
        !(val instanceof Uint8Array) &&
        !(typeof Buffer !== "undefined" && Buffer.isBuffer(val)) &&
        (val as unknown as ArrayLike<unknown>).length >= 4) ||
      (isRecord(val) &&
        ("minLat" in val ||
          "maxLat" in val ||
          "minLon" in val ||
          "maxLon" in val ||
          "minLatitude" in val ||
          "maxLatitude" in val ||
          "minLongitude" in val ||
          "maxLongitude" in val ||
          "minLng" in val ||
          "maxLng" in val ||
          "south" in val ||
          "north" in val ||
          "west" in val ||
          "east" in val));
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
        isBoundsTupleOrObj(args[2]));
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
        isBoundsTupleOrObj(args[3]));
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
          (args.length >= 8 ||
            (args.length >= 5 && isBoundsTupleOrObj(args[4])))));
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
      args.length > boundsIdx && isBoundsTupleOrObj(args[boundsIdx]);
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
        if (
          (typeof arg === "number" ||
            typeof arg === "bigint" ||
            (typeof arg === "string" && isNumericLikeStr(arg))) &&
          !dynamicMapping.includes("limit")
        ) {
          dynamicMapping.push("limit");
        } else if (
          (Array.isArray(arg) ||
            arg instanceof Set ||
            Object.prototype.toString.call(arg) === "[object Set]") &&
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
