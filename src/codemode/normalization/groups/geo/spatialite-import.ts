/**
 * db-mcp - Geo SpatiaLite Import Positional Normalizer
 */

import { isRecord } from "../../../../utils/type-guards.js";
import { isSetOrMap } from "../../primitives.js";
import type { PositionalNormalizationState } from "../../types.js";

export function normalizeGeoSpatialiteImport(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  _groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "spatialiteImport" ||
    scopedKey === "geo.spatialiteImport" ||
    methodName === "import" ||
    scopedKey === "geo.import"
  ) {
    const isFormatArg = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const clean = v
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim()
        .toLowerCase();
      return ["wkt", "ewkt", "geojson", "geo_json", "geo-json"].includes(clean);
    };
    const isSpatialDataString = (v: unknown): boolean => {
      if (typeof v !== "string") return false;
      const trimmed = v.trim();
      return (
        trimmed.startsWith("{") ||
        /^(?:SRID\s*=\s*[^;]+\s*;\s*)?(?:POINT|LINESTRING|POLYGON|MULTIPOINT|MULTILINESTRING|MULTIPOLYGON|GEOMETRYCOLLECTION|CIRCULARSTRING|COMPOUNDCURVE|CURVEPOLYGON|MULTICURVE|MULTISURFACE|POLYHEDRALSURFACE|TRIANGLE|TIN)\b/i.test(
          trimmed,
        )
      );
    };
    const isGeoJsonDataRecord = (v: unknown): boolean =>
      isRecord(v) &&
      ("coordinates" in v ||
        "geometries" in v ||
        "features" in v ||
        (v["type"] === "Feature" && "geometry" in v));
    const isNumericLikeSrid = (v: unknown): boolean =>
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" &&
        v.trim() !== "" &&
        (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(v.trim()) ||
          /^0[xXbBoO][0-9a-fA-F]+$/.test(v.trim()) ||
          /^[+-]?Infinity$/i.test(v.trim()) ||
          /^NaN$/i.test(v.trim())));
    const isNonDataTableToken = (v: unknown): v is string =>
      typeof v === "string" &&
      v.trim() !== "" &&
      !isFormatArg(v) &&
      !isSpatialDataString(v) &&
      !isNumericLikeSrid(v);
    const isMainOrTempToken = (v: unknown): boolean =>
      typeof v === "string" &&
      /^(?:main|temp)$/i.test(v.trim().replace(/^["'`[]|["'`\]]$/g, ""));
    const joinSchemaTbl = (sRaw: unknown, tRaw: string): string => {
      const schemaPrefix = (typeof sRaw === "string" ? sRaw : "")
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "");
      const rawTbl = tRaw.trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") &&
          !/^["'`[].*["'`\]]$/.test(rawTbl) &&
          !/^(?:main|temp)\./i.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      return `${schemaPrefix}.${quotedTbl}`;
    };
    if (isRecord(args[0]) && !isGeoJsonDataRecord(args[0]) && args.length >= 2) {
      const opt0 = { ...args[0] };
      let restArgs = args.slice(1);
      const opt0Tbl =
        opt0["tableName"] ??
        opt0["table_name"] ??
        opt0["table"] ??
        opt0["tbl"] ??
        opt0["name"];
      if (
        typeof opt0Tbl === "string" &&
        opt0Tbl.trim() !== "" &&
        (isSpatialDataString(restArgs[0]) ||
          isGeoJsonDataRecord(restArgs[0]) ||
          (isFormatArg(restArgs[0]) &&
            (isSpatialDataString(restArgs[1]) ||
              isGeoJsonDataRecord(restArgs[1]))))
      ) {
        restArgs = [opt0Tbl, ...restArgs];
        delete opt0["tableName"];
        delete opt0["table_name"];
        delete opt0["table"];
        delete opt0["tbl"];
        delete opt0["name"];
      }
      args = Object.keys(opt0).length > 0 ? [...restArgs, opt0] : restArgs;
    }
    const isSchemaIdentCandidate = (v: unknown): v is string =>
      typeof v === "string" &&
      /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(
        v.trim().replace(/^["'`[]|["'`\]]$/g, ""),
      );
    if (args.length >= 3 && isFormatArg(args[0])) {
      if (
        (isMainOrTempToken(args[1]) ||
          (args.length >= 5 &&
            isSchemaIdentCandidate(args[1]) &&
            isNonDataTableToken(args[3]) &&
            (isSpatialDataString(args[4]) || isGeoJsonDataRecord(args[4])))) &&
        isNonDataTableToken(args[2])
      ) {
        args = [joinSchemaTbl(args[1], args[2]), args[0], ...args.slice(3)];
      } else if (isNonDataTableToken(args[1])) {
        args = [args[1], args[0], ...args.slice(2)];
      } else if (
        (isSpatialDataString(args[1]) || isGeoJsonDataRecord(args[1])) &&
        isNonDataTableToken(args[2])
      ) {
        args = [args[2], args[0], args[1], ...args.slice(3)];
      }
    } else if (
      args.length >= 3 &&
      (isMainOrTempToken(args[0]) ||
        (args.length >= 4 &&
          isSchemaIdentCandidate(args[0]) &&
          (isSpatialDataString(args[3]) || isGeoJsonDataRecord(args[3])))) &&
      isFormatArg(args[1]) &&
      isNonDataTableToken(args[2])
    ) {
      args = [joinSchemaTbl(args[0], args[2]), args[1], ...args.slice(3)];
    } else if (
      args.length >= 2 &&
      (isSpatialDataString(args[0]) || isGeoJsonDataRecord(args[0]))
    ) {
      if (
        args.length >= 3 &&
        isMainOrTempToken(args[1]) &&
        isNonDataTableToken(args[2])
      ) {
        args = [joinSchemaTbl(args[1], args[2]), args[0], ...args.slice(3)];
      } else if (
        args.length >= 3 &&
        isFormatArg(args[1]) &&
        isNonDataTableToken(args[2])
      ) {
        args = [args[2], args[1], args[0], ...args.slice(3)];
      } else if (isNonDataTableToken(args[1])) {
        args = [args[1], args[0], ...args.slice(2)];
      }
    } else if (
      args.length >= 3 &&
      typeof args[0] === "string" &&
      isNonDataTableToken(args[1]) &&
      (isMainOrTempToken(args[0]) ||
        (args.length >= 4 &&
          isSchemaIdentCandidate(args[0]) &&
          ((isNonDataTableToken(args[2]) &&
            (isFormatArg(args[3]) ||
              isSpatialDataString(args[3]) ||
              isGeoJsonDataRecord(args[3]))) ||
            (args.length >= 5 &&
              ((isFormatArg(args[2]) &&
                (isSpatialDataString(args[3]) ||
                  isGeoJsonDataRecord(args[3]))) ||
                ((isSpatialDataString(args[2]) ||
                  isGeoJsonDataRecord(args[2])) &&
                  isFormatArg(args[3]))) &&
              args.slice(4).some((a) => isNonDataTableToken(a))))))
    ) {
      args = [joinSchemaTbl(args[0], args[1]), ...args.slice(2)];
    }
    const dynamicMapping: string[] = ["tableName"];
    if (args.length >= 2) {
      if (isFormatArg(args[1])) {
        dynamicMapping.push("format", "data");
      } else if (isFormatArg(args[2])) {
        if (isRecord(args[1]) || isSpatialDataString(args[1])) {
          dynamicMapping.push("data", "format");
        } else if (
          typeof args[1] === "string" &&
          (isSpatialDataString(args[3]) || isRecord(args[3]))
        ) {
          dynamicMapping.push("geometryColumn", "format", "data");
        } else {
          dynamicMapping.push("data", "format");
        }
      } else if (isRecord(args[1]) || isSpatialDataString(args[1])) {
        dynamicMapping.push("data");
      } else if (
        typeof args[1] === "string" &&
        (isSpatialDataString(args[2]) || isGeoJsonDataRecord(args[2])) &&
        isFormatArg(args[3])
      ) {
        dynamicMapping.push("geometryColumn", "data", "format");
      } else if (
        typeof args[1] === "string" &&
        (isSpatialDataString(args[2]) || isGeoJsonDataRecord(args[2]))
      ) {
        dynamicMapping.push("geometryColumn", "data");
      } else {
        dynamicMapping.push("format", "data");
      }
      const startIdx = dynamicMapping.length;
      const restKeys = ["additionalData", "srid", "geometryColumn"];
      for (let i = startIdx; i < args.length; i++) {
        const arg = args[i];
        if (isNumericLikeSrid(arg) && !dynamicMapping.includes("srid")) {
          dynamicMapping.push("srid");
        } else if (
          typeof arg === "string" &&
          !dynamicMapping.includes("geometryColumn")
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (
          (isRecord(arg) || isSetOrMap(arg)) &&
          !dynamicMapping.includes("additionalData")
        ) {
          dynamicMapping.push("additionalData");
        } else {
          const fallback = restKeys.find((k) => !dynamicMapping.includes(k));
          if (fallback !== undefined) dynamicMapping.push(fallback);
        }
      }
    }
    effectiveParamMapping = dynamicMapping;
  }

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
