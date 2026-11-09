/**
 * db-mcp - Array Mapping Object Parameter Guards: Schema, Geo, and Vector
 *
 * Extracted from normalizeArgs positional array mapping (L24764–24984,
 * L25045–25060, L25133–25184, L25444–25548).
 */

import { isRecord } from "../../../utils/type-guards.js";

export function shouldBreakSchemaGeoVectorObjectParam(
  key: string,
  arg: Record<string, unknown>,
  methodName: string,
  scopedKey: string | undefined,
  result: Record<string, unknown>,
): boolean {
  if (key === "geometry1" || key === "geometry2") {
    const isGeoJsonLike =
      "coordinates" in arg ||
      "geometries" in arg ||
      "features" in arg ||
      ("type" in arg &&
        typeof arg["type"] === "string" &&
        /^(point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|feature|featurecollection)$/i.test(
          arg["type"].trim(),
        ));
    if (!isGeoJsonLike) {
      return true; // It contains tool options rather than a GeoJSON geometry object
    }
  }
  if (key === "indexes") {
    const isSingleIndexObj =
      ("path" in arg ||
        "jsonPath" in arg ||
        "field" in arg ||
        "expr" in arg ||
        "expression" in arg ||
        "column" in arg ||
        (Object.keys(arg).length > 0 &&
          Object.keys(arg).every((k) => k.trim().startsWith("$")))) &&
      !(
        "tableName" in arg ||
        "table" in arg ||
        "collection" in arg ||
        "idColumn" in arg ||
        "idCol" in arg ||
        "dataColumn" in arg ||
        "dataCol" in arg ||
        "timestamps" in arg ||
        "timestamp" in arg ||
        "withTimestamps" in arg ||
        "includeTimestamps" in arg ||
        "indexes" in arg ||
        "index" in arg
      );
    if (!isSingleIndexObj) {
      return true; // It contains tool options rather than a single index definition
    }
  }
  if (key === "defaultValue") {
    const alterTrailingOptKeys = new Set([
      "nullable",
      "notNull",
      "not_null",
      "defaultValue",
      "default_value",
      "default",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    const argKeys = Object.keys(arg);
    if (argKeys.some((k) => alterTrailingOptKeys.has(k))) {
      return true; // It contains alterTable options rather than a JSON defaultValue object
    }
  }
  if (key === "additionalColumns") {
    const toolOptKeys = new Set([
      "schema",
      "database",
      "db",
      "alias",
      "tableName",
      "table_name",
      "table",
      "tbl",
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
      "dims",
      "coordDimension",
      "coord_dimension",
      "idType",
      "id_type",
      "idColumn",
      "id_column",
      "vectorColumn",
      "vector_column",
      "additionalColumns",
      "additional_columns",
      "columns",
      "extraColumns",
      "extra_columns",
      "fields",
    ]);
    const argKeys = Object.keys(arg);
    const hasToolOptKey =
      argKeys.length === 0 || argKeys.some((k) => toolOptKeys.has(k));
    const hasUnambiguousColNameKey =
      typeof Reflect.get(arg, "field") === "string" ||
      typeof Reflect.get(arg, "columnName") === "string" ||
      typeof Reflect.get(arg, "column_name") === "string" ||
      typeof Reflect.get(arg, "colName") === "string" ||
      typeof Reflect.get(arg, "col_name") === "string";
    const hasColNameKey =
      hasUnambiguousColNameKey ||
      typeof Reflect.get(arg, "name") === "string" ||
      typeof Reflect.get(arg, "column") === "string" ||
      typeof Reflect.get(arg, "col") === "string";
    const rawTypeVal: unknown =
      Reflect.get(arg, "type") ??
      Reflect.get(arg, "colType") ??
      Reflect.get(arg, "col_type") ??
      Reflect.get(arg, "columnType") ??
      Reflect.get(arg, "column_type") ??
      Reflect.get(arg, "dataType") ??
      Reflect.get(arg, "data_type");
    const isGeomTypeVal =
      typeof rawTypeVal === "string" &&
      /^(point|linestring|polygon|multipoint|multilinestring|multipolygon|geometry|geometrycollection)$/i.test(
        rawTypeVal.trim(),
      );
    const isSingleColObj =
      !hasToolOptKey &&
      hasColNameKey &&
      (typeof rawTypeVal === "string" ||
        rawTypeVal === null ||
        (rawTypeVal === undefined &&
          (hasUnambiguousColNameKey ||
            (argKeys.length === 1 &&
              (result["tableName"] !== undefined ||
                result["table"] !== undefined))))) &&
      (!isGeomTypeVal || result["geometryType"] !== undefined);
    const isColMapObj =
      !hasToolOptKey &&
      !isSingleColObj &&
      argKeys.length > 0 &&
      Object.values(arg).every(
        (val) =>
          val === null ||
          (typeof val === "string" &&
            (val.trim().replace(/^["'`]|["'`]$/g, "").trim() === "" ||
              /^(?:text|integer|int|real|blob|numeric|float|double(?:\s+precision)?|nvarchar|varchar|char|character(?:\s+varying)?|boolean|bool|date|datetime|timestamp|bigint|smallint|tinyint|decimal|number|clob|jsonb|json|uuid|any)\b/i.test(
                val.trim().replace(/^["'`]|["'`]$/g, "").trim(),
              ))),
      );
    if (!isSingleColObj && !isColMapObj) {
      return true; // It contains tool options rather than a column definition or column map
    }
  }
  if (key === "metadata") {
    const argKeys = Object.keys(arg);
    const explicitStoreOptionKeys = new Set([
      "idColumn",
      "id_column",
      "idCol",
      "id_col",
      "pk",
      "primaryKey",
      "primary_key",
      "vectorColumn",
      "vector_column",
      "vectorCol",
      "vecCol",
      "vec_col",
      "embeddingColumn",
      "embedding_column",
      "embeddingCol",
      "embedding_col",
      "vecColumn",
      "vec_column",
      "column",
      "col",
    ]);
    const storeOptionKeys = new Set([
      ...explicitStoreOptionKeys,
      "schema",
      "database",
      "db",
      "alias",
      "table",
      "tbl",
      "tableName",
      "table_name",
      "name",
      "id",
      "rowId",
      "vector",
      "vec",
      "embedding",
      "metadata",
      "meta",
    ]);
    const hasExplicitOptKey = argKeys.some((k) =>
      explicitStoreOptionKeys.has(k),
    );
    const rawMetaVal =
      "metadata" in arg
        ? Reflect.get(arg, "metadata")
        : "meta" in arg
          ? Reflect.get(arg, "meta")
          : undefined;
    const hasNestedMetaObj =
      ("metadata" in arg || "meta" in arg) &&
      (rawMetaVal === null ||
        rawMetaVal === undefined ||
        (typeof rawMetaVal === "object" && !Array.isArray(rawMetaVal)));
    if (
      argKeys.length > 0 &&
      argKeys.every((k) => storeOptionKeys.has(k)) &&
      (hasExplicitOptKey || hasNestedMetaObj)
    ) {
      return true; // It wraps metadata/options in a tool options object
    }
  }
  if (
    (key === "target" || key === "baseline") &&
    (methodName === "reindex" ||
      scopedKey === "admin.reindex" ||
      "target" in arg ||
      "baseline" in arg ||
      "to" in arg ||
      "from" in arg ||
      "source" in arg ||
      "destination" in arg ||
      "dest" in arg ||
      "before" in arg ||
      "after" in arg)
  ) {
    return true; // It contains tool options rather than an inline target snapshot
  }
  if (
    key === "data" &&
    (methodName === "spatialiteImport" ||
      scopedKey === "geo.spatialiteImport" ||
      methodName === "import" ||
      scopedKey === "geo.import")
  ) {
    const isGeoJsonObj =
      "coordinates" in arg ||
      "geometries" in arg ||
      "features" in arg ||
      (Reflect.get(arg, "type") === "Feature" && "geometry" in arg);
    if (
      !isGeoJsonObj &&
      ("data" in arg ||
        "value" in arg ||
        "input" in arg ||
        "wkt" in arg ||
        "geojson" in arg ||
        "geom" in arg ||
        "geometry" in arg ||
        "format" in arg ||
        "sourceFormat" in arg ||
        "source_format" in arg ||
        "inputFormat" in arg ||
        "input_format" in arg ||
        "srid" in arg ||
        "epsg" in arg ||
        "crs" in arg ||
        "srs" in arg ||
        "geometryColumn" in arg ||
        "geometry_column" in arg ||
        "geomColumn" in arg ||
        "geom_column" in arg ||
        "geomCol" in arg ||
        "geom_col" in arg ||
        "additionalData" in arg ||
        "additional_data" in arg ||
        "additionalColumns" in arg ||
        "additional_columns" in arg ||
        "otherColumns" in arg ||
        "other_columns" in arg ||
        "properties" in arg ||
        "attributes" in arg ||
        "values" in arg ||
        "extra" in arg ||
        "extraData" in arg ||
        "extra_data" in arg)
    ) {
      return true; // It contains tool options rather than a raw GeoJSON geometry object
    }
  }
  if (key === "additionalData") {
    const argKeys = Object.keys(arg);
    const isImportOptionKey = (k: string): boolean => {
      const val: unknown = Reflect.get(arg, k);
      if (
        k === "tableName" ||
        k === "table_name" ||
        k === "table" ||
        k === "tbl" ||
        k === "sourceTable" ||
        k === "source_table" ||
        k === "targetTable" ||
        k === "target_table" ||
        k === "target"
      ) {
        return typeof val === "string" || val === null;
      }
      if (
        k === "schema" ||
        k === "database" ||
        k === "db" ||
        k === "alias"
      ) {
        return (
          result["schema"] === undefined &&
          (typeof val === "string" || val === null)
        );
      }
      if (
        k === "geometryColumn" ||
        k === "geometry_column" ||
        k === "geomColumn" ||
        k === "geom_column" ||
        k === "geomCol" ||
        k === "geom_col"
      ) {
        return (
          result["geometryColumn"] === undefined && typeof val === "string"
        );
      }
      if (
        k === "column" ||
        k === "col" ||
        k === "columnName" ||
        k === "column_name" ||
        k === "colName" ||
        k === "col_name"
      ) {
        return (
          result["geometryColumn"] === undefined &&
          typeof val === "string" &&
          ("srid" in arg ||
            "epsg" in arg ||
            "crs" in arg ||
            "srs" in arg ||
            "schema" in arg ||
            "database" in arg ||
            "db" in arg ||
            "alias" in arg ||
            "additionalData" in arg ||
            "additional_data" in arg ||
            "additionalColumns" in arg ||
            "additional_columns" in arg ||
            "otherColumns" in arg ||
            "other_columns" in arg ||
            "extraData" in arg ||
            "extra_data" in arg)
        );
      }
      if (k === "srid" || k === "epsg" || k === "crs" || k === "srs") {
        return (
          result["srid"] === undefined &&
          (typeof val === "number" ||
            typeof val === "bigint" ||
            (typeof val === "string" && /^\s*[-+]?\d+\s*$/.test(val)))
        );
      }
      if (
        k === "additionalData" ||
        k === "additional_data" ||
        k === "additionalColumns" ||
        k === "additional_columns" ||
        k === "otherColumns" ||
        k === "other_columns" ||
        k === "properties" ||
        k === "attributes" ||
        k === "values" ||
        k === "extra" ||
        k === "extraData" ||
        k === "extra_data"
      ) {
        return (
          val === null ||
          isRecord(val) ||
          val instanceof Map ||
          Object.prototype.toString.call(val) === "[object Map]"
        );
      }
      if (
        k === "format" ||
        k === "type" ||
        k === "sourceFormat" ||
        k === "source_format" ||
        k === "inputFormat" ||
        k === "input_format"
      ) {
        return (
          result["format"] === undefined &&
          typeof val === "string" &&
          /^(?:wkt|ewkt|geojson|geo_json|geo-json)$/i.test(val.trim())
        );
      }
      return false;
    };
    if (argKeys.length > 0 && argKeys.every(isImportOptionKey)) {
      return true; // It only contains tool options, handle as options
    }
  }
  return false;
}
