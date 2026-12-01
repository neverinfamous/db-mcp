/**
 * db-mcp - Geo SpatiaLite CreateTable Positional Helpers
 */

import { collapseSpacesAroundDots } from "../../../../utils/sql-comments.js";
import { isRecord } from "../../../../utils/type-guards.js";
import {
  isGeoMapLike,
  isGeoSetLike,
  stripGeoToken,
  toGeoCollectionArray,
} from "./geo-shared-helpers.js";

export const isCreateTableSchemaPrefix = (v: unknown): boolean =>
  typeof v === "string" &&
  ["main", "temp"].includes(stripGeoToken(v).toLowerCase());

export const VALID_GEOM_TYPES = new Set([
  "POINT",
  "LINESTRING",
  "POLYGON",
  "MULTIPOINT",
  "MULTILINESTRING",
  "MULTIPOLYGON",
  "GEOMETRY",
  "GEOMETRYCOLLECTION",
]);

export const VALID_GEOM_DIMS = new Set([
  "XY",
  "XYZ",
  "XYM",
  "XYZM",
  "2D",
  "3D",
  "4D",
]);

export const isCreateTableNumericString = (s: string): boolean => {
  const clean = stripGeoToken(s);
  return (
    /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(clean) ||
    /^0[xXbBoO][0-9a-fA-F]+$/.test(clean) ||
    /^[+-]?Infinity$/i.test(clean) ||
    /^NaN$/i.test(clean)
  );
};

const CREATE_TABLE_TOOL_OPT_KEYS = new Set([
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

const CREATE_TABLE_ALL_TOOL_KEYS = new Set([
  ...CREATE_TABLE_TOOL_OPT_KEYS,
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

const isAddColsNamedEntry = (
  v: Record<string, unknown>,
  hasGeomType: boolean,
): boolean => {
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
    !hasColNameKey ||
    (typeof rawTypeVal !== "string" &&
      rawTypeVal !== null &&
      !(rawTypeVal === undefined && hasUnambiguousColNameKey))
  ) {
    return false;
  }
  if (typeof rawTypeVal === "string") {
    const upperType = stripGeoToken(rawTypeVal).toUpperCase();
    if (VALID_GEOM_TYPES.has(upperType) && !hasGeomType) {
      return false;
    }
  }
  return true;
};

export const isAddColsObject = (
  v: unknown,
  hasGeomType: boolean,
): boolean => {
  if (!isRecord(v)) return false;
  const keys = Object.keys(v);
  if (keys.length === 0 || keys.some((k) => CREATE_TABLE_TOOL_OPT_KEYS.has(k))) {
    return false;
  }
  if (isAddColsNamedEntry(v, hasGeomType)) {
    return true;
  }
  return (
    keys.every((k) => !CREATE_TABLE_ALL_TOOL_KEYS.has(k)) &&
    Object.values(v).every(
      (val) =>
        val === null ||
        (typeof val === "string" &&
          (stripGeoToken(val) === "" ||
            /^(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
              stripGeoToken(val),
            ))),
    )
  );
};

export const isAddColsString = (s: string): boolean => {
  const trimmed = s.trim();
  if (trimmed.includes(",")) return true;
  if (
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith("{") && trimmed.endsWith("}"))
  ) {
    return true;
  }
  const dotNorm = collapseSpacesAroundDots(trimmed);
  return /^[a-zA-Z_][a-zA-Z0-9_.]*\s+(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
    dotNorm,
  );
};

export const isPlainCreateTableToken = (v: unknown): v is string =>
  typeof v === "string" &&
  stripGeoToken(v) !== "" &&
  !isCreateTableSchemaPrefix(v) &&
  !VALID_GEOM_TYPES.has(stripGeoToken(v).toUpperCase()) &&
  !VALID_GEOM_DIMS.has(stripGeoToken(v).toUpperCase()) &&
  !isCreateTableNumericString(v) &&
  !isAddColsString(v);

const promoteLeadingTableToken = (args: unknown[]): unknown[] => {
  if (args.length < 2) return args;
  const a0 = args[0];
  const a0IsNonTable =
    typeof a0 === "number" ||
    typeof a0 === "bigint" ||
    (typeof a0 === "string" && isCreateTableNumericString(a0)) ||
    (typeof a0 === "string" &&
      VALID_GEOM_DIMS.has(stripGeoToken(a0).toUpperCase())) ||
    (typeof a0 === "string" &&
      VALID_GEOM_TYPES.has(stripGeoToken(a0).toUpperCase()) &&
      !args
        .slice(1)
        .some(
          (a) =>
            typeof a === "string" &&
            VALID_GEOM_TYPES.has(stripGeoToken(a).toUpperCase()),
        )) ||
    Array.isArray(a0) ||
    isGeoSetLike(a0) ||
    isGeoMapLike(a0) ||
    isAddColsObject(a0, false) ||
    (typeof a0 === "string" && isAddColsString(a0));
  if (!a0IsNonTable) return args;
  const tblIdx = args.findIndex(
    (a, idx) => idx >= 1 && isPlainCreateTableToken(a),
  );
  if (tblIdx < 1) return args;
  if (
    tblIdx >= 2 &&
    typeof args[tblIdx - 1] === "string" &&
    isCreateTableSchemaPrefix(args[tblIdx - 1])
  ) {
    return [
      args[tblIdx - 1],
      args[tblIdx],
      ...args.slice(0, tblIdx - 1),
      ...args.slice(tblIdx + 1),
    ];
  }
  return [
    args[tblIdx],
    ...args.slice(0, tblIdx),
    ...args.slice(tblIdx + 1),
  ];
};

const combineCreateTableSchemaAndName = (
  schemaPrefix: string,
  rawTbl: string,
): string => {
  const quotedTbl =
    rawTbl.startsWith(".") ||
    (rawTbl.includes(".") && !/^["'`[].*["'`\]]$/.test(rawTbl))
      ? `"${rawTbl.replace(/"/g, '""')}"`
      : rawTbl;
  return `${schemaPrefix}.${quotedTbl}`;
};

export const canonicalizeCreateTableArgs = (initialArgs: unknown[]): unknown[] => {
  let args = initialArgs;
  if (args.length >= 1) {
    const arr0 = toGeoCollectionArray(args[0]);
    if (
      arr0 !== null &&
      arr0.length === 1 &&
      typeof arr0[0] === "string" &&
      (isPlainCreateTableToken(arr0[0]) || isCreateTableSchemaPrefix(arr0[0]))
    ) {
      args = [arr0[0], ...args.slice(1)];
    }
  }
  while (
    args.length >= 2 &&
    (args[0] === undefined ||
      args[0] === null ||
      (typeof args[0] === "string" && stripGeoToken(args[0]) === ""))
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
      !restArgs.some((a) => isPlainCreateTableToken(a))
    ) {
      restArgs = [opt0Tbl, ...restArgs];
    }
    args = [...restArgs, opt0];
  }
  args = promoteLeadingTableToken(args);
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    isCreateTableSchemaPrefix(args[0]) &&
    typeof args[1] === "string" &&
    args[1].trim() !== "" &&
    !VALID_GEOM_TYPES.has(stripGeoToken(args[1]).toUpperCase()) &&
    !VALID_GEOM_DIMS.has(stripGeoToken(args[1]).toUpperCase()) &&
    !isCreateTableNumericString(args[1]) &&
    !isAddColsString(args[1]) &&
    !/^(?:main|temp)\./i.test(stripGeoToken(args[1]))
  ) {
    return [
      combineCreateTableSchemaAndName(stripGeoToken(args[0]), args[1].trim()),
      ...args.slice(2),
    ];
  }
  if (
    args.length >= 2 &&
    typeof args[0] === "string" &&
    args[0].trim() !== "" &&
    !isCreateTableSchemaPrefix(args[0]) &&
    !/^(?:main|temp)\./i.test(stripGeoToken(args[0])) &&
    typeof args[1] === "string" &&
    isCreateTableSchemaPrefix(args[1])
  ) {
    return [
      combineCreateTableSchemaAndName(stripGeoToken(args[1]), args[0].trim()),
      ...args.slice(2),
    ];
  }
  return args;
};
