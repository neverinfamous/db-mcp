/**
 * db-mcp - Geo Cluster Positional Normalizer
 */

import { splitQuotedCommaColumns } from "../../../../adapters/sqlite/schemas/geo.js";
import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";
import { toGeoRecordOrNull } from "./distance.js";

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
    const isLatColHint = (val: unknown): boolean => {
      const u = unwrapSingleCol(val);
      return (
        typeof u === "string" &&
        /^(?:lat|latitude|lat_col|lat_column|latitude_col|latitude_column|y)$/i.test(
          u
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim(),
        )
      );
    };
    const isLonColHint = (val: unknown): boolean => {
      const u = unwrapSingleCol(val);
      return (
        typeof u === "string" &&
        /^(?:lon|lng|long|longitude|lon_col|lon_column|longitude_col|longitude_column|x)$/i.test(
          u
            .trim()
            .replace(/^["'`[]|["'`\]]$/g, "")
            .trim(),
        )
      );
    };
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
    const isSqlCondHint = (val: unknown): boolean => {
      const u = unwrapSingleCol(val);
      return typeof u === "string" && isSqlCondStr(u);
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
    const isScalarOrCondArg = (v: unknown): boolean => {
      const u = unwrapSingleCol(v);
      return (
        typeof u === "number" ||
        typeof u === "bigint" ||
        (typeof u === "string" && (isNumericLikeStr(u) || isSqlCondStr(u))) ||
        Array.isArray(v) ||
        isSetOrMap(v) ||
        isRecord(v)
      );
    };
    const hasOmittedTable =
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].includes(".") &&
      !/^(?:main|temp)\.[^.]+$/i.test(unquotedArg0) &&
      isNonNumericColStr(args[1]) &&
      (args.length === 2 || isScalarOrCondArg(args[2]));
    const hasLeadingSchemaWithOmittedTable =
      !hasOmittedTable &&
      args.length >= 3 &&
      typeof args[0] === "string" &&
      !unquotedArg0.includes(".") &&
      typeof args[1] === "string" &&
      args[1].includes(".") &&
      !(
        unquotedArg0 !== "" &&
        unquotedArg1.toLowerCase().startsWith(`${unquotedArg0.toLowerCase()}.`)
      ) &&
      isNonNumericColStr(args[2]) &&
      (args.length === 3 || isScalarOrCondArg(args[3]));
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
      const lastRec = toGeoRecordOrNull(args[args.length - 1]);
      const trailingHasGridSize =
        lastRec !== null &&
        ("gridSize" in lastRec ||
          "grid_size" in lastRec ||
          "cellSize" in lastRec ||
          "cell_size" in lastRec ||
          "grid" in lastRec ||
          "size" in lastRec ||
          "resolution" in lastRec ||
          "step" in lastRec ||
          "degree" in lastRec ||
          "degrees" in lastRec) &&
        !(
          "limit" in lastRec ||
          "maxResults" in lastRec ||
          "max_results" in lastRec ||
          "maxRows" in lastRec ||
          "max_rows" in lastRec ||
          "topK" in lastRec ||
          "top_k" in lastRec ||
          "max" in lastRec ||
          "maxClusters" in lastRec ||
          "max_clusters" in lastRec
        );
      const dynamicMapping = [...baseCluster];
      const restKeys = ["gridSize", "limit", "conditions"];
      for (let i = baseCluster.length; i < args.length; i++) {
        const arg = args[i];
        const effectiveScalar = unwrapSingleCol(arg);
        if (
          typeof effectiveScalar === "number" ||
          typeof effectiveScalar === "bigint" ||
          (typeof effectiveScalar === "string" &&
            isNumericLikeStr(effectiveScalar))
        ) {
          if (!dynamicMapping.includes("gridSize") && !trailingHasGridSize) {
            dynamicMapping.push("gridSize");
          } else if (!dynamicMapping.includes("limit")) {
            dynamicMapping.push("limit");
          } else if (!dynamicMapping.includes("gridSize")) {
            dynamicMapping.push("gridSize");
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
