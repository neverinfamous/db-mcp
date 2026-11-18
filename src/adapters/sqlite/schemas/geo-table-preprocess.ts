/**
 * Geospatial Table Input Preprocessing & Alias Normalization
 *
 * Dual-schema companion module for `sqlite_geo_bounding_box` and `sqlite_geo_cluster`:
 * rejects non-plain objects and dirty containers, resolves camelCase/snake_case
 * and shorthand aliases, unwraps `[schema, table]` tuples, extracts `coordColumns`
 * and `bounds`, infers omitted `table` from qualified columns, folds explicit
 * `schema` qualifiers into `table`, and normalizes filters and `returnColumns`.
 */

import { unquoteIdentifier } from "../../../utils/identifiers.js";
import {
  type AliasGroup,
  extractTopLevelPlainRecord,
  isDisallowedValueObject,
  isUnsetOrBlank,
  moveAliasGroupsIntoCanonical,
  resolveFilterAliasesAndSyntax,
} from "./core/convenience-preprocess.js";
import { applySchemaToTable } from "./core/upsert-and-batch-coercion.js";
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
  splitQualifiedColumn,
  splitQuotedCommaColumns,
  unwrapCleanArrayOrSet,
  unwrapSingleCleanString,
} from "./geo-coercion-helpers.js";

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

const resolveStringColumnAliases = (
  safe: Record<string, unknown>,
  aliases: readonly string[],
  canonicalKey: string,
): boolean => {
  for (const k of aliases) {
    if (!(k in safe)) continue;
    const rawVal = safe[k];
    if (rawVal === null || rawVal === undefined) {
      Reflect.deleteProperty(safe, k);
      continue;
    }
    const unwrapped = unwrapSingleCleanString(rawVal);
    if (typeof unwrapped === "symbol") {
      return false;
    }
    if (typeof unwrapped === "string") {
      Reflect.deleteProperty(safe, k);
      if (isUnsetOrBlank(safe[canonicalKey])) {
        safe[canonicalKey] = unwrapped;
      }
    }
  }
  return true;
};

const parseCoordTupleValue = (rawCoords: unknown): [string, string] | null => {
  let resolved = rawCoords;
  if (typeof resolved === "string") {
    const trimmedCoords = resolved.trim();
    if (trimmedCoords.startsWith("[") && trimmedCoords.endsWith("]")) {
      try {
        const parsed: unknown = JSON.parse(trimmedCoords);
        if (Array.isArray(parsed)) resolved = parsed;
      } catch {
        return null;
      }
    } else if (trimmedCoords.includes(",")) {
      resolved = splitQuotedCommaColumns(trimmedCoords);
    } else {
      return null;
    }
  }
  if (
    Array.isArray(resolved) &&
    resolved.length === 2 &&
    typeof resolved[0] === "string" &&
    typeof resolved[1] === "string"
  ) {
    return [resolved[0], resolved[1]];
  }
  return null;
};

const resolveCoordPairs = (
  safe: Record<string, unknown>,
  skipDirectColAliases = false,
): boolean => {
  if (
    !skipDirectColAliases &&
    (!resolveStringColumnAliases(safe, ["lat", "latitude"], "latColumn") ||
      !resolveStringColumnAliases(safe, ["lon", "lng", "longitude"], "lonColumn"))
  ) {
    return false;
  }

  if ("lonColumn" in safe) {
    if (safe["lonColumn"] === null || safe["lonColumn"] === undefined) {
      Reflect.deleteProperty(safe, "lonColumn");
    } else {
      const unwrappedLon = unwrapSingleCleanString(safe["lonColumn"]);
      if (typeof unwrappedLon === "symbol") {
        return false;
      }
      safe["lonColumn"] = unwrappedLon;
    }
  }

  let latIsMultiTuple = false;
  if ("latColumn" in safe) {
    const rawLat = safe["latColumn"];
    if (rawLat === null || rawLat === undefined) {
      Reflect.deleteProperty(safe, "latColumn");
    } else if (typeof rawLat === "object") {
      const latArr = unwrapCleanArrayOrSet(rawLat);
      if (typeof latArr === "symbol" || latArr === undefined) {
        return false;
      }
      if (latArr.length === 1 && typeof latArr[0] === "string") {
        safe["latColumn"] = latArr[0];
      } else if (
        latArr.length === 2 &&
        typeof latArr[0] === "string" &&
        typeof latArr[1] === "string"
      ) {
        safe["latColumn"] = latArr;
        latIsMultiTuple = true;
      } else {
        return false;
      }
    }
  }

  let rawCoords: unknown;
  let coordsFromLatColumn = false;
  if ("coordColumns" in safe) {
    rawCoords = safe["coordColumns"];
    Reflect.deleteProperty(safe, "coordColumns");
    if (rawCoords === null || rawCoords === undefined) {
      return true;
    }
    if (typeof rawCoords === "object") {
      const coordsArr = unwrapCleanArrayOrSet(rawCoords);
      if (typeof coordsArr === "symbol" || coordsArr === undefined) {
        return false;
      }
      rawCoords = coordsArr;
    }
  } else if (
    latIsMultiTuple ||
    (typeof safe["latColumn"] === "string" &&
      isUnsetOrBlank(safe["lonColumn"]) &&
      ((safe["latColumn"].trim().startsWith("[") &&
        safe["latColumn"].trim().endsWith("]")) ||
        (safe["latColumn"].includes(",") &&
          splitQuotedCommaColumns(safe["latColumn"].trim()).length === 2)))
  ) {
    rawCoords = safe["latColumn"];
    coordsFromLatColumn = true;
  }

  if (rawCoords !== undefined) {
    const pair = parseCoordTupleValue(rawCoords);
    if (pair === null) {
      return false;
    }
    if (coordsFromLatColumn) {
      safe["latColumn"] = pair[0];
    } else {
      assignIfUnset(safe, "latColumn", pair[0]);
    }
    assignIfUnset(safe, "lonColumn", pair[1]);
  }

  return true;
};

export interface InferGeoTableOptions {
  skipDirectColAliases?: boolean;
  allowTableColShift?: boolean;
}

const inferAndFoldTableAndSchema = (
  safe: Record<string, unknown>,
  options?: InferGeoTableOptions,
): boolean => {
  if ("table" in safe) {
    const rawTable = safe["table"];
    if (rawTable === null || rawTable === undefined) {
      Reflect.deleteProperty(safe, "table");
    } else if (typeof rawTable === "object") {
      const tableArr = unwrapCleanArrayOrSet(rawTable);
      if (typeof tableArr === "symbol" || tableArr === undefined) {
        return false;
      }
      if (tableArr.length === 1 && typeof tableArr[0] === "string") {
        safe["table"] = tableArr[0];
      } else if (
        tableArr.length === 2 &&
        typeof tableArr[0] === "string" &&
        typeof tableArr[1] === "string" &&
        isUnsetOrBlank(safe["schema"])
      ) {
        safe["schema"] = tableArr[0];
        safe["table"] = tableArr[1];
      } else {
        return false;
      }
    }
  }

  if ("schema" in safe) {
    if (safe["schema"] === null || safe["schema"] === undefined) {
      Reflect.deleteProperty(safe, "schema");
    } else {
      const unwrappedSchema = unwrapSingleCleanString(safe["schema"]);
      if (
        typeof unwrappedSchema === "symbol" ||
        typeof unwrappedSchema !== "string"
      ) {
        return false;
      }
      safe["schema"] = unwrappedSchema;
    }
  }

  if (!resolveCoordPairs(safe, options?.skipDirectColAliases === true)) {
    return false;
  }

  if (
    safe["table"] === undefined ||
    (typeof safe["table"] === "string" && safe["table"].trim() === "")
  ) {
    if (typeof safe["latColumn"] === "string") {
      const splitLat = splitQualifiedColumn(safe["latColumn"]);
      if (splitLat !== null) {
        safe["table"] = splitLat.derivedTable;
        safe["latColumn"] = splitLat.derivedCol;
      }
    }
    if (
      (safe["table"] === undefined ||
        (typeof safe["table"] === "string" && safe["table"].trim() === "")) &&
      typeof safe["lonColumn"] === "string"
    ) {
      const splitLon = splitQualifiedColumn(safe["lonColumn"]);
      if (splitLon !== null) {
        safe["table"] = splitLon.derivedTable;
        safe["lonColumn"] = splitLon.derivedCol;
      }
    }
  } else if (
    options?.allowTableColShift !== false &&
    typeof safe["table"] === "string" &&
    typeof safe["latColumn"] === "string" &&
    isUnsetOrBlank(safe["lonColumn"])
  ) {
    const splitTbl = splitQualifiedColumn(safe["table"]);
    if (
      splitTbl !== null &&
      !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())
    ) {
      safe["lonColumn"] = safe["latColumn"];
      safe["latColumn"] = splitTbl.derivedCol;
      safe["table"] = splitTbl.derivedTable;
    }
  } else if (
    options?.allowTableColShift !== false &&
    typeof safe["table"] === "string" &&
    isUnsetOrBlank(safe["latColumn"]) &&
    typeof safe["lonColumn"] === "string"
  ) {
    const splitTbl = splitQualifiedColumn(safe["table"]);
    if (
      splitTbl !== null &&
      !/^(?:main|temp)$/i.test(unquoteIdentifier(splitTbl.derivedTable).trim())
    ) {
      safe["latColumn"] = splitTbl.derivedCol;
      safe["table"] = splitTbl.derivedTable;
    }
  }

  if (typeof safe["schema"] === "string") {
    if (typeof safe["table"] === "string" && safe["table"].trim() !== "") {
      applySchemaToTable(safe, options?.allowTableColShift !== false);
    }
    Reflect.deleteProperty(safe, "schema");
  }

  return true;
};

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
