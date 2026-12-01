const BASE_GEO_KEYS = [
  "conditions", "condition", "filter", "where", "whereClause",
  "schema", "database", "db", "alias",
];
const GEO_RETURN_COLUMNS = [
  "returnColumns", "selectColumns", "columns", "select", "cols", "fields", "columnNames",
];
const GEO_COORD_COLS = [
  "latColumn", "lonColumn", "latCol", "lonCol", "latitudeColumn", "longitudeColumn",
  "lngCol", "lngColumn", "coordColumns", "coordinates", "coords",
];
const GEO_COORD_POINT_KEYS = [
  ...GEO_COORD_COLS, "lat", "latitude", "lon", "lng", "longitude",
];
const GEO_CLUSTER_NUMERIC_KEYS = ["grid", "size", "resolution", "step", "degree", "degrees"];

function getGeoBoundingBoxKeys(result: Record<string, unknown>): Set<string> {
  return new Set([
    ...BASE_GEO_KEYS,
    ...(result["table"] === undefined ? ["table", "tableName", "tbl", "rel", "relation"] : []),
    ...(result["limit"] === undefined ? ["limit", "maxResults", "maxRows", "topK", "max"] : []),
    ...(result["returnColumns"] === undefined ? GEO_RETURN_COLUMNS : []),
    ...(result["minLat"] === undefined || result["maxLat"] === undefined ||
      result["minLon"] === undefined || result["maxLon"] === undefined
      ? [
          "bounds", "bbox", "boundingBox", "minLat", "maxLat", "minLon", "maxLon",
          "minLatitude", "maxLatitude", "minLongitude", "maxLongitude", "minLng", "maxLng",
          "south", "north", "west", "east",
        ]
      : []),
    ...(result["latColumn"] === undefined || result["lonColumn"] === undefined
      ? GEO_COORD_POINT_KEYS
      : []),
  ]);
}

function getGeoClusterKeys(
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
): Set<string> {
  const numericGridKeys = GEO_CLUSTER_NUMERIC_KEYS.filter((k) => {
    const v: unknown = Reflect.get(arg, k);
    return (
      typeof v === "number" ||
      typeof v === "bigint" ||
      (typeof v === "string" && /^\s*[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(v))
    );
  });
  return new Set([
    ...BASE_GEO_KEYS,
    ...(result["table"] === undefined ? ["table", "tableName", "tbl", "rel", "relation"] : []),
    ...(result["limit"] === undefined ? ["limit", "maxResults", "maxRows", "topK", "max", "maxClusters"] : []),
    ...(result["gridSize"] === undefined ? ["gridSize", "cellSize", ...numericGridKeys] : []),
    ...(result["latColumn"] === undefined || result["lonColumn"] === undefined
      ? GEO_COORD_POINT_KEYS
      : []),
  ]);
}

function getGeoNearbyKeys(result: Record<string, unknown>): Set<string> {
  return new Set([
    ...BASE_GEO_KEYS,
    ...(result["unit"] === undefined ? ["unit", "units", "distanceUnit"] : []),
    ...(result["limit"] === undefined ? ["limit", "maxResults", "maxRows", "topK", "max"] : []),
    ...(result["returnColumns"] === undefined ? GEO_RETURN_COLUMNS : []),
    ...(result["centerLat"] === undefined || result["centerLon"] === undefined || result["radius"] === undefined
      ? [
          "center", "point", "centerLat", "centerLon", "centerLng", "centerLatitude",
          "centerLongitude", "lat", "latitude", "lon", "lng", "longitude",
          "radius", "rad", "maxDistance", "distance",
        ]
      : []),
    ...(result["latColumn"] === undefined || result["lonColumn"] === undefined ? GEO_COORD_COLS : []),
  ]);
}

export function getGeoConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  _argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "boundingBox" || methodName === "bbox" || methodName === "geoBoundingBox" ||
    scopedKey === "geo.boundingBox" || scopedKey === "geo.bbox" || scopedKey === "geo.geoBoundingBox"
  ) {
    return getGeoBoundingBoxKeys(result);
  }
  if (
    methodName === "cluster" || methodName === "geoCluster" ||
    scopedKey === "geo.cluster" || scopedKey === "geo.geoCluster"
  ) {
    return getGeoClusterKeys(result, arg);
  }
  if (
    groupName === "geo" || methodName === "nearby" || methodName === "near" ||
    methodName === "geoNearby" || methodName === "withinRadius"
  ) {
    return getGeoNearbyKeys(result);
  }
  return undefined;
}
