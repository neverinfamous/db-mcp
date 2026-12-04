/**
 * Geo Tools Tests - Core
 *
 * Tests for SQLite geospatial tools metadata and error handling.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getGeoTools } from "../../../../../src/adapters/sqlite/tools/geo.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Geo Tools - Core", () => {
  let adapter: SqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  beforeEach(async () => {
    adapter = new SqliteAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    // Create test table with geographic data
    await adapter.executeWriteQuery(`
      CREATE TABLE locations (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL
      )
    `);

    // Insert test locations (NYC area)
    await adapter.executeWriteQuery(`
      INSERT INTO locations (name, latitude, longitude) VALUES
        ('Times Square', 40.758, -73.985),
        ('Central Park', 40.785, -73.968),
        ('Brooklyn Bridge', 40.706, -73.997),
        ('Statue of Liberty', 40.689, -74.044),
        ('Empire State', 40.748, -73.986),
        ('JFK Airport', 40.641, -73.778)
    `);

    tools = getGeoTools(adapter);
    mockContext = {
      requestId: "test-req-1",
      timestamp: new Date(),
    };

    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
    vi.restoreAllMocks();
  });

  describe("getGeoTools", () => {
    it("should return 4 geo tools", () => {
      expect(tools).toHaveLength(4);
    });

    it("should include all expected tools", () => {
      const names = tools.map((t) => t.name);
      expect(names).toContain("sqlite_geo_distance");
      expect(names).toContain("sqlite_geo_nearby");
      expect(names).toContain("sqlite_geo_bounding_box");
      expect(names).toContain("sqlite_geo_cluster");
    });

    it("should assign all tools to geo group", () => {
      for (const tool of tools) {
        expect(tool.group).toBe("geo");
      }
    });

    it("should require read scope for all tools", () => {
      for (const tool of tools) {
        expect(tool.requiredScopes).toContain("read");
      }
    });
  });

  describe("error handling", () => {
    it("should return structured error for nearby with nonexistent table", async () => {
      const tool = tools.find((t) => t.name === "sqlite_geo_nearby")!;
      const result = (await tool.handler(
        {
          table: "nonexistent_table",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 10,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("nonexistent_table");
    });

    it("should return structured error for nearby with nonexistent column", async () => {
      const tool = tools.find((t) => t.name === "sqlite_geo_nearby")!;
      const result = (await tool.handler(
        {
          table: "locations",
          latColumn: "bad_col",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 10,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("bad_col");
    });

    it("should return structured error for bounding_box with nonexistent table", async () => {
      const tool = tools.find((t) => t.name === "sqlite_geo_bounding_box")!;
      const result = (await tool.handler(
        {
          table: "nonexistent_table",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40,
          maxLat: 41,
          minLon: -75,
          maxLon: -73,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("nonexistent_table");
    });

    it("should return structured error for bounding_box with nonexistent column", async () => {
      const tool = tools.find((t) => t.name === "sqlite_geo_bounding_box")!;
      const result = (await tool.handler(
        {
          table: "locations",
          latColumn: "bad_lat",
          lonColumn: "longitude",
          minLat: 40,
          maxLat: 41,
          minLon: -75,
          maxLon: -73,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("bad_lat");
    });
  });

  describe("Set coercion and Code Mode positional returnColumns", () => {
    it("should coerce Set instances for returnColumns, coordColumns, and conditions", async () => {
      const api = new SqliteApi(tools, mockContext);

      const objRes = (await api.geo.nearby({
        table: "locations",
        coordColumns: new Set(["latitude", "longitude"]),
        centerLat: 40.758,
        centerLon: -73.985,
        radius: 10,
        returnColumns: new Set(["name"]),
        conditions: { name: new Set(["Times Square", "Central Park"]) },
      })) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(objRes.success).toBe(true);
      expect(objRes.rowCount).toBe(2);
      expect(Object.keys(objRes.results[0] ?? {}).sort()).toEqual([
        "distance",
        "name",
      ]);

      const posSetRes = (await api.geo.nearby(
        "locations",
        new Set(["latitude", "longitude"]),
        [40.758, -73.985],
        10,
        "km",
        5,
        new Set(["name"]),
        new Set([{ column: "name", operator: "=", value: "Times Square" }]),
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(posSetRes.success).toBe(true);
      expect(posSetRes.rowCount).toBe(1);
      expect(posSetRes.results[0]).toEqual({
        name: "Times Square",
        distance: 0,
      });
    });

    it("should map single-element JSON array string and wildcard to returnColumns when unit is omitted in nearby", async () => {
      const api = new SqliteApi(tools, mockContext);

      const jsonColRes = (await api.geo.nearby(
        "locations",
        "latitude",
        "longitude",
        40.758,
        -73.985,
        5,
        '["name"]',
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(jsonColRes.success).toBe(true);
      expect(Object.keys(jsonColRes.results[0] ?? {}).sort()).toEqual([
        "distance",
        "name",
      ]);

      const wildcardRes = (await api.geo.nearby(
        "locations",
        "latitude",
        "longitude",
        40.758,
        -73.985,
        1,
        "*",
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(wildcardRes.success).toBe(true);
      expect(wildcardRes.results[0]).toHaveProperty("id");
      expect(wildcardRes.results[0]).toHaveProperty("name", "Times Square");
    });

    it("should support 2-arg points collection + unit/options in geo.distance", async () => {
      const api = new SqliteApi(tools, mockContext);

      const nestedRes = (await api.geo.distance(
        [
          [40.7128, -74.006],
          [34.0522, -118.2437],
        ],
        "miles",
      )) as { success: boolean; distance: number; unit: string };
      expect(nestedRes.success).toBe(true);
      expect(nestedRes.unit).toBe("miles");
      expect(nestedRes.distance).toBeCloseTo(2445.71, 2);

      const flatRes = (await api.geo.distance(
        [40.7128, -74.006, 34.0522, -118.2437],
        "miles",
      )) as { success: boolean; distance: number; unit: string };
      expect(flatRes.success).toBe(true);
      expect(flatRes.unit).toBe("miles");
      expect(flatRes.distance).toBeCloseTo(2445.71, 2);

      const objPairRes = (await api.geo.distance(
        [
          { lat: 40.7128, lon: -74.006 },
          { lat: 34.0522, lon: -118.2437 },
        ],
        { unit: "miles" },
      )) as { success: boolean; distance: number; unit: string };
      expect(objPairRes.success).toBe(true);
      expect(objPairRes.unit).toBe("miles");
      expect(objPairRes.distance).toBeCloseTo(2445.71, 2);
    });

    it("should resolve outer-quoted table.column, swapped (table.latCol, schema, lonCol), and missing lonColumn on schema-prefixed table", async () => {
      const api = new SqliteApi(tools, mockContext);

      const outerQuotedRes = (await api.geo.nearby(
        '"locations.latitude"',
        "longitude",
        40.758,
        -73.985,
        10,
      )) as { success: boolean; rowCount: number };
      expect(outerQuotedRes.success).toBe(true);
      expect(outerQuotedRes.rowCount).toBeGreaterThan(0);

      const swappedSchemaRes = (await api.geo.nearby(
        "locations.latitude",
        "main",
        "longitude",
        40.758,
        -73.985,
        10,
      )) as { success: boolean; rowCount: number };
      expect(swappedSchemaRes.success).toBe(true);
      expect(swappedSchemaRes.rowCount).toBeGreaterThan(0);

      const missingLonRes = (await api.geo.nearby({
        table: "main.locations",
        latColumn: "latitude",
        centerLat: 40.758,
        centerLon: -73.985,
        radius: 10,
      })) as { success: boolean; code: string };
      expect(missingLonRes.success).toBe(false);
      expect(missingLonRes.code).toBe("VALIDATION_ERROR");
    });

    it("should project implicit _rowid_/oid as latColumn/lonColumn when returnColumns is omitted or wildcard", async () => {
      const api = new SqliteApi(tools, mockContext);

      const omittedColsRes = (await api.geo.nearby({
        table: "locations",
        latColumn: "_rowid_",
        lonColumn: "longitude",
        centerLat: 1,
        centerLon: -73.985,
        radius: 10,
      })) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };
      expect(omittedColsRes.success).toBe(true);
      expect(omittedColsRes.rowCount).toBe(1);
      expect(omittedColsRes.results[0]).not.toHaveProperty("_rowid_");
      expect(omittedColsRes.results[0]).toHaveProperty("name", "Times Square");

      const wildcardColsRes = (await api.geo.nearby({
        table: "locations",
        latColumn: "_rowid_",
        lonColumn: "longitude",
        centerLat: 1,
        centerLon: -73.985,
        radius: 10,
        returnColumns: ["*"],
      })) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };
      expect(wildcardColsRes.success).toBe(true);
      expect(wildcardColsRes.rowCount).toBe(1);
      expect(wildcardColsRes.results[0]).not.toHaveProperty("_rowid_");

      const explicitRowidWildcardRes = (await api.geo.nearby({
        table: "locations",
        latColumn: "_rowid_",
        lonColumn: "longitude",
        centerLat: 1,
        centerLon: -73.985,
        radius: 10,
        returnColumns: ["*", "_rowid_"],
      })) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };
      expect(explicitRowidWildcardRes.success).toBe(true);
      expect(explicitRowidWildcardRes.results[0]).toHaveProperty("_rowid_", 1);
    });

    it("should support Map, JSON string, CSV, 1-element Set/Array, null/empty alias fallback, and swapped schema + options in distance and nearby", async () => {
      const api = new SqliteApi(tools, mockContext);

      const mapDistRes = (await api.geo.distance(
        new Map<string, unknown>([
          ["lat", [40.7128]],
          ["lon", new Set([-74.006])],
        ]),
        '{"latitude": 34.0522, "longitude": -118.2437}',
        new Set(["miles"]),
      )) as { success: boolean; distance: number; unit: string };
      expect(mapDistRes.success).toBe(true);
      expect(mapDistRes.unit).toBe("miles");
      expect(mapDistRes.distance).toBeCloseTo(2445.71, 2);

      const nullFallbackDistRes = (await api.geo.distance({
        lat1: null,
        lon1: "",
        lat2: null,
        lon2: null,
        points: [
          [40.7128, -74.006],
          [34.0522, -118.2437],
        ],
        unit: ["km"],
      })) as { success: boolean; distance: number; unit: string };
      expect(nullFallbackDistRes.success).toBe(true);
      expect(nullFallbackDistRes.unit).toBe("km");
      expect(nullFallbackDistRes.distance).toBeCloseTo(3935.75, 2);

      const csvCoordRes = (await api.geo.nearby(
        "locations",
        "latitude, longitude",
        "40.758, -73.985",
        [10],
        new Set(["km"]),
        [2],
      )) as { success: boolean; rowCount: number };
      expect(csvCoordRes.success).toBe(true);
      expect(csvCoordRes.rowCount).toBe(2);

      const swappedOptsRes = (await api.geo.nearby(
        "locations",
        "main",
        new Set(["latitude"]),
        ["longitude"],
        {
          centerLat: null,
          centerLon: "",
          center: new Map([
            ["lat", 40.758],
            ["lon", -73.985],
          ]),
          radius: 10,
          limit: 1,
        },
      )) as { success: boolean; rowCount: number };
      expect(swappedOptsRes.success).toBe(true);
      expect(swappedOptsRes.rowCount).toBe(1);
    });

    it("should support CSV/JSON coordColumns, CSV/JSON/Map/2-corner bounds, 1-element Set/Array, and swapped schema in boundingBox and cluster", async () => {
      const api = new SqliteApi(tools, mockContext);

      const csvBbox = (await api.geo.boundingBox(
        "locations",
        "latitude, longitude",
        "40.7, 40.8, -74.05, -73.9",
        [2],
      )) as { success: boolean; rowCount: number };
      expect(csvBbox.success).toBe(true);
      expect(csvBbox.rowCount).toBe(2);

      const mapBbox = (await api.geo.boundingBox(
        "locations",
        "main",
        new Set(["latitude"]),
        ["longitude"],
        new Map<string, unknown>([
          [
            "bounds",
            [
              [40.7, -74.05],
              [40.8, -73.9],
            ],
          ],
          ["limit", 1],
        ]),
      )) as { success: boolean; rowCount: number };
      expect(mapBbox.success).toBe(true);
      expect(mapBbox.rowCount).toBe(1);

      const csvCluster = (await api.geo.cluster(
        "locations",
        '["latitude", "longitude"]',
        [0.1],
        new Set([2]),
      )) as { success: boolean; clusters: unknown[] };
      expect(csvCluster.success).toBe(true);
      expect(csvCluster.clusters).toHaveLength(2);

      const swappedCluster = (await api.geo.cluster(
        "locations",
        "main",
        new Set(["latitude"]),
        ["longitude"],
        1,
        { gridSize: 0.1 },
      )) as { success: boolean; clusters: unknown[] };
      expect(swappedCluster.success).toBe(true);
      expect(swappedCluster.clusters).toHaveLength(1);

      const missingTblDottedCol = (await api.geo.boundingBox(
        "nonexistent_tbl",
        "my.lat",
        "my.lon",
        40,
        41,
        -75,
        -73,
      )) as { success: boolean; error: string };
      expect(missingTblDottedCol.success).toBe(false);
      expect(missingTblDottedCol.error).toContain("Table 'nonexistent_tbl'");
    });
  });
});
