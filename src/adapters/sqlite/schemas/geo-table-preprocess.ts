/**
 * Geospatial Table Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_geo_bounding_box` and `sqlite_geo_cluster`:
 * rejects non-plain objects and dirty containers, resolves camelCase/snake_case
 * and shorthand aliases, unwraps `[schema, table]` tuples, extracts `coordColumns`
 * and `bounds`, infers omitted `table` from qualified columns, folds explicit
 * `schema` qualifiers into `table`, and normalizes filters and `returnColumns`.
 */

import {
  type AliasGroup,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  isUnsetOrBlank,
  moveAliasGroupsIntoCanonical,
  resolveFilterAliasesAndSyntax,
} from "./core/convenience-preprocess.js";
import {
  BOUNDS_ALIAS_GROUPS,
  extractCleanBounds,
} from "./geo-bounds-preprocess.js";
import {
  INVALID_GEO_TABLE_INPUT,
  assignIfUnset,
  coerceGeoNumber,
  coerceGeoReturnColumns,
  isSetLike,
} from "./geo-coercion-helpers.js";
import {
  type InferGeoTableOptions,
  inferAndFoldTableAndSchema,
} from "./geo-table-infer-helpers.js";

export type { InferGeoTableOptions };

export const SHARED_GEO_TABLE_ALIAS_GROUPS: readonly AliasGroup[] = [
  { canonical: "table", aliases: ["tableName", "table_name", "name", "tbl", "rel", "relation"] },
  { canonical: "schema", aliases: ["database", "db", "alias"] },
  { canonical: "latColumn", aliases: ["lat_column", "latCol", "lat_col", "latitudeColumn", "latitude_column"] },
  { canonical: "lonColumn", aliases: ["lon_column", "lonCol", "lon_col", "lngCol", "lng_col", "lngColumn", "lng_column", "longitudeColumn", "longitude_column"] },
  { canonical: "coordColumns", aliases: ["coord_columns", "coordinates", "coords"] },
  { canonical: "whereClause", aliases: ["where_clause"] },
];

export const GEO_RETURN_COLUMNS_ALIAS_GROUP: AliasGroup = {
  canonical: "returnColumns",
  aliases: ["return_columns", "selectColumns", "select_columns", "columns", "select", "cols", "fields", "columnNames", "column_names"],
};

export const GEO_LIMIT_ALIAS_GROUP: AliasGroup = {
  canonical: "limit",
  aliases: ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k", "max"],
};

export const GEO_BOUNDING_BOX_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...SHARED_GEO_TABLE_ALIAS_GROUPS,
  ...BOUNDS_ALIAS_GROUPS,
  { canonical: "bounds", aliases: ["bbox", "boundingBox", "bounding_box"] },
  GEO_RETURN_COLUMNS_ALIAS_GROUP,
  GEO_LIMIT_ALIAS_GROUP,
];

export const GEO_CLUSTER_ALIAS_GROUPS: readonly AliasGroup[] = [
  ...SHARED_GEO_TABLE_ALIAS_GROUPS,
  { canonical: "gridSize", aliases: ["grid_size", "cellSize", "cell_size", "grid", "size", "resolution", "step", "degree", "degrees"] },
  { canonical: "limit", aliases: ["maxResults", "max_results", "maxRows", "max_rows", "topK", "top_k", "max", "maxClusters", "max_clusters"] },
];

/** Core geo-table preprocessing shared across bounding box, cluster, and nearby tools. */
export const preprocessGeoTableCore = (
  rawVal: unknown,
  aliasGroups: readonly AliasGroup[],
  options?: InferGeoTableOptions & { beforeInfer?: (safe: Record<string, unknown>) => boolean },
): Record<string, unknown> | symbol => {
  const safe = extractTopLevelPlainRecord(rawVal);
  if (typeof safe === "symbol") {
    return INVALID_GEO_TABLE_INPUT;
  }

  if (
    "table" in safe &&
    safe["table"] !== null &&
    safe["table"] !== undefined &&
    typeof safe["table"] === "object" &&
    !Array.isArray(safe["table"]) &&
    !isSetLike(safe["table"])
  ) {
    if (!isUnsetOrBlank(safe["latColumn"])) {
      return INVALID_GEO_TABLE_INPUT;
    }
    const innerRec = extractTopLevelPlainRecord(safe["table"]);
    if (typeof innerRec === "symbol") {
      return INVALID_GEO_TABLE_INPUT;
    }
    for (const [k, v] of Object.entries(innerRec)) {
      if (k !== "table" && k !== "__proto__") {
        Object.defineProperty(safe, k, {
          value: v,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
    }
    if ("table" in innerRec) {
      safe["table"] = innerRec["table"];
    } else {
      Reflect.deleteProperty(safe, "table");
    }
  }

  moveAliasGroupsIntoCanonical(safe, aliasGroups);

  if (options?.beforeInfer !== undefined && !options.beforeInfer(safe)) {
    return INVALID_GEO_TABLE_INPUT;
  }

  if (
    !inferAndFoldTableAndSchema(safe, options) ||
    !resolveFilterAliasesAndSyntax(safe)
  ) {
    return INVALID_GEO_TABLE_INPUT;
  }

  return safe;
};

/** Coerce numeric slots in-place, deleting `null`/`undefined` and rejecting dirty inputs. */
export const coerceGeoNumericSlots = (
  safe: Record<string, unknown>,
  keys: readonly string[],
): boolean => {
  for (const key of keys) {
    if (!(key in safe)) continue;
    const rawVal = safe[key];
    if (rawVal === null || rawVal === undefined) {
      Reflect.deleteProperty(safe, key);
      continue;
    }
    const coerced = coerceGeoNumber(rawVal, false);
    if (coerced === INVALID_GEO_TABLE_INPUT) {
      return false;
    }
    safe[key] = coerced;
  }
  return true;
};

/** Preprocess raw `sqlite_geo_bounding_box` parameters for `GeoBoundingBoxPostPreprocessSchema`. */
export const preprocessGeoBoundingBoxInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = preprocessGeoTableCore(rawVal, GEO_BOUNDING_BOX_ALIAS_GROUPS, {
    allowTableColShift: isCodeMode,
  });
  if (typeof safe === "symbol") {
    return safe;
  }

  if ("bounds" in safe) {
    const rawBounds = safe["bounds"];
    Reflect.deleteProperty(safe, "bounds");
    if (rawBounds !== null && rawBounds !== undefined) {
      const extracted = extractCleanBounds(rawBounds);
      if (typeof extracted === "symbol") {
        return INVALID_GEO_TABLE_INPUT;
      }
      assignIfUnset(safe, "minLat", extracted["minLat"]);
      assignIfUnset(safe, "maxLat", extracted["maxLat"]);
      assignIfUnset(safe, "minLon", extracted["minLon"]);
      assignIfUnset(safe, "maxLon", extracted["maxLon"]);
    }
  }

  if (
    !coerceGeoNumericSlots(safe, [
      "minLat",
      "maxLat",
      "minLon",
      "maxLon",
      "limit",
    ])
  ) {
    return INVALID_GEO_TABLE_INPUT;
  }

  if ("returnColumns" in safe) {
    const rawCols = safe["returnColumns"];
    if (rawCols === null || rawCols === undefined) {
      Reflect.deleteProperty(safe, "returnColumns");
    } else if (isDisallowedValueObject(rawCols)) {
      return INVALID_GEO_TABLE_INPUT;
    } else {
      const coercedCols = coerceGeoReturnColumns(rawCols);
      if (coercedCols === INVALID_GEO_TABLE_INPUT) {
        return INVALID_GEO_TABLE_INPUT;
      }
      safe["returnColumns"] = coercedCols;
    }
  }

  return safe;
};

/** Preprocess raw `sqlite_geo_cluster` parameters for `GeoClusterPostPreprocessSchema`. */
export const preprocessGeoClusterInput = (
  rawVal: unknown,
  isCodeMode = false,
): unknown => {
  const safe = preprocessGeoTableCore(rawVal, GEO_CLUSTER_ALIAS_GROUPS, {
    allowTableColShift: isCodeMode,
  });
  if (typeof safe === "symbol") {
    return safe;
  }

  if (!coerceGeoNumericSlots(safe, ["gridSize", "limit"])) {
    return INVALID_GEO_TABLE_INPUT;
  }

  return safe;
};
