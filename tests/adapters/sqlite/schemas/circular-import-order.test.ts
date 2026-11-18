import { describe, expect, it } from "vitest";
import { z } from "zod";
// Intentionally import core convenience schemas BEFORE geo schemas to reproduce
// the non-isolated Vitest worker module evaluation order.
import "../../../../src/adapters/sqlite/schemas/core/convenience.js";
import {
  GeoBoundingBoxSchema,
  GeoClusterSchema,
  GeoDistanceSchema,
  GeoNearbySchema,
} from "../../../../src/adapters/sqlite/schemas/geo.js";

const EXPECTED_SHARED_GEO_FIELDS = [
  "table",
  "tableName",
  "schema",
  "db",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
];

function getJsonSchemaPropertyKeys(schema: z.ZodType): string[] {
  const json = z.toJSONSchema(schema, { io: "input" });
  const props = json.properties;
  if (typeof props !== "object" || props === null) {
    return [];
  }
  return Object.keys(props);
}

describe("sqlite schema module evaluation order", () => {
  it("preserves convenience table and filter fields on GeoBoundingBoxSchema when core convenience loads first", () => {
    const keys = getJsonSchemaPropertyKeys(GeoBoundingBoxSchema);
    for (const field of EXPECTED_SHARED_GEO_FIELDS) {
      expect(keys).toContain(field);
    }
  });

  it("preserves convenience table and filter fields on GeoClusterSchema when core convenience loads first", () => {
    const keys = getJsonSchemaPropertyKeys(GeoClusterSchema);
    for (const field of EXPECTED_SHARED_GEO_FIELDS) {
      expect(keys).toContain(field);
    }
  });

  it("preserves direct fields on GeoDistanceSchema and GeoNearbySchema when core convenience loads first", () => {
    const distKeys = getJsonSchemaPropertyKeys(GeoDistanceSchema);
    for (const field of ["lat1", "lon1", "lat2", "lon2", "unit", "points"]) {
      expect(distKeys).toContain(field);
    }
    const nearbyKeys = getJsonSchemaPropertyKeys(GeoNearbySchema);
    for (const field of [
      ...EXPECTED_SHARED_GEO_FIELDS,
      "latColumn",
      "lonColumn",
      "centerLat",
      "centerLon",
      "radius",
    ]) {
      expect(nearbyKeys).toContain(field);
    }
  });
});
