export function getGeoConditionOptionKeys(
  methodName: string,
  scopedKey: string | undefined,
  groupName: string | undefined,
  result: Record<string, unknown>,
  arg: Record<string, unknown> | object,
  _argKeys: string[],
): Set<string> | undefined {
  if (
    methodName === "boundingBox" ||
    methodName === "bbox" ||
    methodName === "geoBoundingBox" ||
    scopedKey === "geo.boundingBox" ||
    scopedKey === "geo.bbox" ||
    scopedKey === "geo.geoBoundingBox"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["table"] === undefined
        ? ["table", "tableName", "tbl", "rel", "relation"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "maxResults", "maxRows", "topK", "max"]
        : []),
      ...(result["returnColumns"] === undefined
        ? [
            "returnColumns",
            "selectColumns",
            "columns",
            "select",
            "cols",
            "fields",
            "columnNames",
          ]
        : []),
      ...(result["minLat"] === undefined ||
      result["maxLat"] === undefined ||
      result["minLon"] === undefined ||
      result["maxLon"] === undefined
        ? [
            "bounds",
            "bbox",
            "boundingBox",
            "minLat",
            "maxLat",
            "minLon",
            "maxLon",
            "minLatitude",
            "maxLatitude",
            "minLongitude",
            "maxLongitude",
            "minLng",
            "maxLng",
            "south",
            "north",
            "west",
            "east",
          ]
        : []),
      ...(result["latColumn"] === undefined || result["lonColumn"] === undefined
        ? [
            "latColumn",
            "lonColumn",
            "latCol",
            "lonCol",
            "latitudeColumn",
            "longitudeColumn",
            "lngCol",
            "lngColumn",
            "coordColumns",
            "coordinates",
            "coords",
            "lat",
            "latitude",
            "lon",
            "lng",
            "longitude",
          ]
        : []),
    ]);
  if (
    methodName === "cluster" ||
    methodName === "geoCluster" ||
    scopedKey === "geo.cluster" ||
    scopedKey === "geo.geoCluster"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["table"] === undefined
        ? ["table", "tableName", "tbl", "rel", "relation"]
        : []),
      ...(result["limit"] === undefined
        ? ["limit", "maxResults", "maxRows", "topK", "max", "maxClusters"]
        : []),
      ...(result["gridSize"] === undefined
        ? [
            "gridSize",
            "cellSize",
            ...([
              "grid",
              "size",
              "resolution",
              "step",
              "degree",
              "degrees",
            ].filter((k) => {
              const v: unknown = Reflect.get(arg, k);
              return (
                typeof v === "number" ||
                typeof v === "bigint" ||
                (typeof v === "string" &&
                  /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?\s*$/.test(v))
              );
            })),
          ]
        : []),
      ...(result["latColumn"] === undefined || result["lonColumn"] === undefined
        ? [
            "latColumn",
            "lonColumn",
            "latCol",
            "lonCol",
            "latitudeColumn",
            "longitudeColumn",
            "lngCol",
            "lngColumn",
            "coordColumns",
            "coordinates",
            "coords",
            "lat",
            "latitude",
            "lon",
            "lng",
            "longitude",
          ]
        : []),
    ]);
  if (
    groupName === "geo" ||
    methodName === "nearby" ||
    methodName === "near" ||
    methodName === "geoNearby" ||
    methodName === "withinRadius"
  )
    return new Set([
      "conditions",
      "condition",
      "filter",
      "where",
      "whereClause",
      "schema",
      "database",
      "db",
      "alias",
      ...(result["unit"] === undefined ? ["unit", "units", "distanceUnit"] : []),
      ...(result["limit"] === undefined
        ? ["limit", "maxResults", "maxRows", "topK", "max"]
        : []),
      ...(result["returnColumns"] === undefined
        ? [
            "returnColumns",
            "selectColumns",
            "columns",
            "select",
            "cols",
            "fields",
            "columnNames",
          ]
        : []),
      ...(result["centerLat"] === undefined ||
      result["centerLon"] === undefined ||
      result["radius"] === undefined
        ? [
            "center",
            "point",
            "centerLat",
            "centerLon",
            "centerLng",
            "centerLatitude",
            "centerLongitude",
            "lat",
            "latitude",
            "lon",
            "lng",
            "longitude",
            "radius",
            "rad",
            "maxDistance",
            "distance",
          ]
        : []),
      ...(result["latColumn"] === undefined || result["lonColumn"] === undefined
        ? [
            "latColumn",
            "lonColumn",
            "latCol",
            "lonCol",
            "latitudeColumn",
            "longitudeColumn",
            "lngCol",
            "lngColumn",
            "coordColumns",
            "coordinates",
            "coords",
          ]
        : []),
    ]);
  return undefined;
}
