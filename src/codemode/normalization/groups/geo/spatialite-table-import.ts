/**
 * db-mcp - Geo SpatiaLite CreateTable and Import Positional Normalizers
 */

import { isRecord } from "../../../../utils/type-guards.js";
import type { PositionalNormalizationState } from "../../types.js";
export { normalizeGeoSpatialiteImport } from "./spatialite-import.js";

export function normalizeGeoSpatialiteCreateTable(
  state: PositionalNormalizationState,
  methodName: string,
  scopedKey: string | undefined,
  groupName?: string,
): Record<string, unknown> | undefined {
  let { args, effectiveParamMapping } = state;

  if (
    methodName === "spatialiteCreateTable" ||
    scopedKey === "geo.spatialiteCreateTable" ||
    (groupName === "geo" && methodName === "createTable")
  ) {
    const stripOuterQuotes = (s: string): string =>
      s
        .trim()
        .replace(/^["'`[]|["'`\]]$/g, "")
        .trim();
    const isSchemaPrefix = (v: unknown): boolean =>
      typeof v === "string" &&
      ["main", "temp"].includes(stripOuterQuotes(v).toLowerCase());
    const validGeomTypes = new Set([
      "POINT",
      "LINESTRING",
      "POLYGON",
      "MULTIPOINT",
      "MULTILINESTRING",
      "MULTIPOLYGON",
      "GEOMETRY",
      "GEOMETRYCOLLECTION",
    ]);
    const validDims = new Set(["XY", "XYZ", "XYM", "XYZM", "2D", "3D", "4D"]);
    const isNumericLikeString = (s: string): boolean => {
      const clean = stripOuterQuotes(s);
      return (
        /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(clean) ||
        /^0[xXbBoO][0-9a-fA-F]+$/.test(clean) ||
        /^[+-]?Infinity$/i.test(clean) ||
        /^NaN$/i.test(clean)
      );
    };
    const isAddColsObject = (v: unknown, hasGeomType: boolean): boolean => {
      if (!isRecord(v)) return false;
      const toolOptKeys = new Set([
        "schema",
        "database",
        "db",
        "alias",
        "tableName",
        "table_name",
        "table",
        "geometryColumn",
        "geometry_column",
        "geomColumn",
        "geom_column",
        "geom",
        "geometry",
        "geometryType",
        "geometry_type",
        "geomType",
        "geom_type",
        "srid",
        "epsg",
        "crs",
        "srs",
        "dimension",
        "dim",
        "dimensions",
        "coordDimension",
        "coord_dimension",
        "additionalColumns",
        "additional_columns",
        "columns",
        "extraColumns",
        "extra_columns",
        "fields",
      ]);
      const keys = Object.keys(v);
      if (keys.length === 0 || keys.some((k) => toolOptKeys.has(k))) {
        return false;
      }
      const hasUnambiguousColNameKey =
        typeof v["field"] === "string" ||
        typeof v["columnName"] === "string" ||
        typeof v["column_name"] === "string" ||
        typeof v["colName"] === "string" ||
        typeof v["col_name"] === "string";
      const hasColNameKey =
        hasUnambiguousColNameKey ||
        typeof v["name"] === "string" ||
        typeof v["column"] === "string" ||
        typeof v["col"] === "string";
      const rawTypeVal =
        v["type"] ??
        v["colType"] ??
        v["col_type"] ??
        v["columnType"] ??
        v["column_type"] ??
        v["dataType"] ??
        v["data_type"] ??
        v["kind"] ??
        v["sqlType"] ??
        v["sql_type"];
      if (
        hasColNameKey &&
        (typeof rawTypeVal === "string" ||
          rawTypeVal === null ||
          (rawTypeVal === undefined && hasUnambiguousColNameKey))
      ) {
        if (typeof rawTypeVal === "string") {
          const upperType = stripOuterQuotes(rawTypeVal).toUpperCase();
          if (validGeomTypes.has(upperType) && !hasGeomType) {
            return false;
          }
        }
        return true;
      }
      const allToolKeys = new Set([
        ...toolOptKeys,
        "name",
        "column",
        "col",
        "field",
        "columnName",
        "column_name",
        "colName",
        "col_name",
        "type",
        "colType",
        "col_type",
        "columnType",
        "column_type",
        "dataType",
        "data_type",
        "kind",
        "sqlType",
        "sql_type",
      ]);
      return (
        keys.every((k) => !allToolKeys.has(k)) &&
        Object.values(v).every(
          (val) =>
            val === null ||
            (typeof val === "string" &&
              (stripOuterQuotes(val) === "" ||
                /^(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
                  stripOuterQuotes(val),
                ))),
        )
      );
    };
    const isAddColsString = (s: string): boolean => {
      const trimmed = s.trim();
      if (trimmed.includes(",")) return true;
      if (
        (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
        (trimmed.startsWith("{") && trimmed.endsWith("}"))
      ) {
        return true;
      }
      const dotNorm = trimmed.replace(/\s*\.\s*/g, ".");
      return /^[a-zA-Z_][a-zA-Z0-9_.]*\s+(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
        dotNorm,
      );
    };
    const isPlainTableToken = (v: unknown): v is string =>
      typeof v === "string" &&
      stripOuterQuotes(v) !== "" &&
      !isSchemaPrefix(v) &&
      !validGeomTypes.has(stripOuterQuotes(v).toUpperCase()) &&
      !validDims.has(stripOuterQuotes(v).toUpperCase()) &&
      !isNumericLikeString(v) &&
      !isAddColsString(v);
    if (
      args.length >= 1 &&
      (Array.isArray(args[0]) ||
        args[0] instanceof Set ||
        Object.prototype.toString.call(args[0]) === "[object Set]")
    ) {
      const arr0 = Array.isArray(args[0])
        ? (args[0] as unknown[])
        : Array.from(args[0] as Iterable<unknown>);
      if (
        arr0.length === 1 &&
        typeof arr0[0] === "string" &&
        (isPlainTableToken(arr0[0]) || isSchemaPrefix(arr0[0]))
      ) {
        args = [arr0[0], ...args.slice(1)];
      }
    }
    while (
      args.length >= 2 &&
      (args[0] === undefined ||
        args[0] === null ||
        (typeof args[0] === "string" && stripOuterQuotes(args[0]) === ""))
    ) {
      args = args.slice(1);
    }
    if (
      args.length >= 2 &&
      isRecord(args[0]) &&
      !isAddColsObject(args[0], false)
    ) {
      const opt0 = args[0];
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
        !restArgs.some((a) => isPlainTableToken(a))
      ) {
        restArgs = [opt0Tbl, ...restArgs];
      }
      args = [...restArgs, opt0];
    }
    if (args.length >= 2) {
      const a0 = args[0];
      const a0IsNonTable =
        typeof a0 === "number" ||
        typeof a0 === "bigint" ||
        (typeof a0 === "string" && isNumericLikeString(a0)) ||
        (typeof a0 === "string" &&
          validDims.has(stripOuterQuotes(a0).toUpperCase())) ||
        (typeof a0 === "string" &&
          validGeomTypes.has(stripOuterQuotes(a0).toUpperCase()) &&
          !args
            .slice(1)
            .some(
              (a) =>
                typeof a === "string" &&
                validGeomTypes.has(stripOuterQuotes(a).toUpperCase()),
            )) ||
        Array.isArray(a0) ||
        a0 instanceof Set ||
        a0 instanceof Map ||
        isAddColsObject(a0, false) ||
        (typeof a0 === "string" && isAddColsString(a0));
      if (a0IsNonTable) {
        const tblIdx = args.findIndex(
          (a, idx) => idx >= 1 && isPlainTableToken(a),
        );
        if (tblIdx >= 1) {
          if (
            tblIdx >= 2 &&
            typeof args[tblIdx - 1] === "string" &&
            isSchemaPrefix(args[tblIdx - 1])
          ) {
            args = [
              args[tblIdx - 1],
              args[tblIdx],
              ...args.slice(0, tblIdx - 1),
              ...args.slice(tblIdx + 1),
            ];
          } else {
            args = [
              args[tblIdx],
              ...args.slice(0, tblIdx),
              ...args.slice(tblIdx + 1),
            ];
          }
        }
      }
    }
    if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      isSchemaPrefix(args[0]) &&
      typeof args[1] === "string" &&
      args[1].trim() !== "" &&
      !validGeomTypes.has(stripOuterQuotes(args[1]).toUpperCase()) &&
      !validDims.has(stripOuterQuotes(args[1]).toUpperCase()) &&
      !isNumericLikeString(args[1]) &&
      !isAddColsString(args[1]) &&
      !/^(?:main|temp)\./i.test(stripOuterQuotes(args[1]))
    ) {
      const schemaPrefix = stripOuterQuotes(args[0]);
      const rawTbl = args[1].trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") && !/^["'`[].*["'`\]]$/.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      args = [`${schemaPrefix}.${quotedTbl}`, ...args.slice(2)];
    } else if (
      args.length >= 2 &&
      typeof args[0] === "string" &&
      args[0].trim() !== "" &&
      !isSchemaPrefix(args[0]) &&
      !/^(?:main|temp)\./i.test(stripOuterQuotes(args[0])) &&
      typeof args[1] === "string" &&
      isSchemaPrefix(args[1])
    ) {
      const schemaPrefix = stripOuterQuotes(args[1]);
      const rawTbl = args[0].trim();
      const quotedTbl =
        rawTbl.startsWith(".") ||
        (rawTbl.includes(".") && !/^["'`[].*["'`\]]$/.test(rawTbl))
          ? `"${rawTbl.replace(/"/g, '""')}"`
          : rawTbl;
      args = [`${schemaPrefix}.${quotedTbl}`, ...args.slice(2)];
    }
    const dynamicMapping: string[] = ["tableName"];
    const restKeys = [
      "geometryColumn",
      "geometryType",
      "srid",
      "dimension",
      "additionalColumns",
    ];
    for (let i = 1; i < args.length; i++) {
      const arg = args[i];
      if (
        (Array.isArray(arg) ||
          arg instanceof Set ||
          arg instanceof Map ||
          isAddColsObject(arg, dynamicMapping.includes("geometryType")) ||
          (typeof arg === "string" && isAddColsString(arg))) &&
        !dynamicMapping.includes("additionalColumns")
      ) {
        dynamicMapping.push("additionalColumns");
      } else if (
        (typeof arg === "number" ||
          typeof arg === "bigint" ||
          (typeof arg === "string" && isNumericLikeString(arg.trim()))) &&
        !dynamicMapping.includes("srid")
      ) {
        dynamicMapping.push("srid");
      } else if (
        typeof arg === "string" &&
        validDims.has(stripOuterQuotes(arg).toUpperCase()) &&
        !dynamicMapping.includes("dimension")
      ) {
        dynamicMapping.push("dimension");
      } else if (typeof arg === "string") {
        const upper = stripOuterQuotes(arg).toUpperCase();
        const nextArg = args[i + 1];
        const nextIsGeomType =
          typeof nextArg === "string" &&
          validGeomTypes.has(stripOuterQuotes(nextArg).toUpperCase());
        if (
          validGeomTypes.has(upper) &&
          !dynamicMapping.includes("geometryType") &&
          (dynamicMapping.includes("geometryColumn") || !nextIsGeomType)
        ) {
          dynamicMapping.push("geometryType");
        } else if (
          !dynamicMapping.includes("geometryColumn") &&
          (nextIsGeomType ||
            (!dynamicMapping.includes("geometryType") &&
              !dynamicMapping.includes("srid") &&
              !dynamicMapping.includes("dimension")))
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (
          !dynamicMapping.includes("geometryType") &&
          !dynamicMapping.includes("srid") &&
          !dynamicMapping.includes("dimension")
        ) {
          dynamicMapping.push("geometryType");
        } else if (
          !dynamicMapping.includes("geometryColumn") &&
          !/^[0-9]+d$/i.test(upper)
        ) {
          dynamicMapping.push("geometryColumn");
        } else if (!dynamicMapping.includes("dimension")) {
          dynamicMapping.push("dimension");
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

  state.args = args;
  state.effectiveParamMapping = effectiveParamMapping;
  return undefined;
}
