/**
 * db-mcp - Geo Cluster Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeGeoCluster(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  const { args } = state;
  let { effectiveParamMapping } = state;

  if (
    methodName === "cluster" ||
    scopedKey === "geo.cluster" ||
    methodName === "geoCluster" ||
    scopedKey === "geo.geoCluster"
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
    const isLatColHint = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(?:lat|latitude|lat_col|lat_column|latitude_col|latitude_column|y)$/i.test(
        val
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim(),
      );
    const isLonColHint = (val: unknown): boolean =>
      typeof val === "string" &&
      /^(?:lon|lng|long|longitude|lon_col|lon_column|longitude_col|longitude_column|x)$/i.test(
        val
          .trim()
          .replace(/^["'`[]|["'`\]]$/g, "")
          .trim(),
      );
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
    const isSqlCondHint = (val: unknown): boolean =>
      typeof val === "string" && isSqlCondStr(val);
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
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
      isNonNumericColStr(args[1]) &&
      (args.length === 2 ||
        typeof args[2] === "number" ||
        typeof args[2] === "bigint" ||
        (typeof args[2] === "string" &&
          (isNumericLikeStr(args[2]) || isSqlCondStr(args[2]))) ||
        Array.isArray(args[2]) ||
        isSetOrMap(args[2]) ||
        isRecord(args[2]));
    const hasLeadingSchemaWithOmittedTable =
      !hasOmittedTable &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      typeof args[1] === "string" &&
      args[1].includes(".") &&
      !(
        unquotedArg0 !== "" &&
        unquotedArg1.toLowerCase().startsWith(`${unquotedArg0.toLowerCase()}.`)
      ) &&
      isNonNumericColStr(args[2]) &&
      (args.length === 3 ||
        typeof args[3] === "number" ||
        typeof args[3] === "bigint" ||
        (typeof args[3] === "string" &&
          (isNumericLikeStr(args[3]) || isSqlCondStr(args[3]))) ||
        Array.isArray(args[3]) ||
        isSetOrMap(args[3]) ||
        isRecord(args[3]));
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
          !isSqlCondHint(args[3]) &&
          !(
            args.length === 4 &&
            isLatColHint(args[1]) &&
            isLonColHint(args[2])
          )));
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
    const baseCluster = [
      ...(hasOmittedTable
        ? []
        : hasLeadingSchemaWithOmittedTable
          ? ["schema"]
          : hasLeadingSchema
            ? ["schema", "table"]
            : ["table"]),
      ...(hasCoordTuple ? ["coordColumns"] : ["latColumn", "lonColumn"]),
    ];
    if (
      hasOmittedTable ||
      hasLeadingSchemaWithOmittedTable ||
      hasLeadingSchema ||
      hasCoordTuple
    ) {
      effectiveParamMapping = baseCluster;
    }
    if (args.length > baseCluster.length) {
      const dynamicMapping = [...baseCluster];
      const restKeys = ["gridSize", "limit", "conditions"];
      for (let i = baseCluster.length; i < args.length; i++) {
        const arg = args[i];
        if (
          typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumericLikeStr(arg))
        ) {
          if (!dynamicMapping.includes("gridSize")) {
            dynamicMapping.push("gridSize");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("conditions")) {
            dynamicMapping.push("conditions");
          }
        } else if (
          (Array.isArray(arg) ||
            isRecord(arg) ||
            isSetOrMap(arg) ||
            (typeof arg === "string" && isSqlCondStr(arg))) &&
          !dynamicMapping.includes("conditions")
        ) {
          dynamicMapping.push("conditions");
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
