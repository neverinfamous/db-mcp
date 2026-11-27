/**
 * Geo Tools Tests - Spatial
 *
 * Tests for SQLite geospatial distance and nearby search tools.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getGeoTools } from "../../../../../src/adapters/sqlite/tools/geo.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Geo Tools - Spatial", () => {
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

  describe("sqlite_geo_distance", () => {
    const getTool = () => tools.find((t) => t.name === "sqlite_geo_distance")!;

    it("should calculate distance in km", async () => {
      const result = (await getTool().handler(
        {
          lat1: 40.758,
          lon1: -73.985,
          lat2: 40.785,
          lon2: -73.968,
        },
        mockContext,
      )) as {
        success: boolean;
        distance: number;
        unit: string;
      };

      expect(result.success).toBe(true);
      expect(result.unit).toBe("km");
      // Distance between Times Square and Central Park is ~3.2km
      expect(result.distance).toBeGreaterThan(2.5);
      expect(result.distance).toBeLessThan(4);
    });

    it("should calculate distance in miles", async () => {
      const result = (await getTool().handler(
        {
          lat1: 40.758,
          lon1: -73.985,
          lat2: 40.785,
          lon2: -73.968,
          unit: "miles",
        },
        mockContext,
      )) as { success: boolean; distance: number; unit: string };

      expect(result.success).toBe(true);
      expect(result.unit).toBe("miles");
      // ~2 miles
      expect(result.distance).toBeGreaterThan(1.5);
      expect(result.distance).toBeLessThan(3);
    });

    it("should calculate distance in meters", async () => {
      const result = (await getTool().handler(
        {
          lat1: 40.758,
          lon1: -73.985,
          lat2: 40.785,
          lon2: -73.968,
          unit: "meters",
        },
        mockContext,
      )) as { success: boolean; distance: number; unit: string };

      expect(result.success).toBe(true);
      expect(result.unit).toBe("meters");
      // ~3200m
      expect(result.distance).toBeGreaterThan(2500);
      expect(result.distance).toBeLessThan(4000);
    });

    it("should return 0 for same point", async () => {
      const result = (await getTool().handler(
        {
          lat1: 40.758,
          lon1: -73.985,
          lat2: 40.758,
          lon2: -73.985,
        },
        mockContext,
      )) as { success: boolean; distance: number };

      expect(result.success).toBe(true);
      expect(result.distance).toBe(0);
    });

    it("should normalize coordinate aliases in Direct MCP and unit synonyms in Code Mode", async () => {
      const directResult = (await getTool().handler(
        {
          latitude1: 40.758,
          longitude1: -73.985,
          latitude2: 40.785,
          longitude2: -73.968,
          unit: "meters",
        },
        mockContext,
      )) as { success: boolean; distance: number; unit: string };

      expect(directResult.success).toBe(true);
      expect(directResult.unit).toBe("meters");
      expect(directResult.distance).toBeGreaterThan(2500);

      const directSynonymErr = (await getTool().handler(
        {
          latitude1: 40.758,
          longitude1: -73.985,
          latitude2: 40.785,
          longitude2: -73.968,
          unit: "m",
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(directSynonymErr.success).toBe(false);
      expect(directSynonymErr.code).toBe("VALIDATION_ERROR");

      const codeModeResult = (await getTool().handler(
        {
          latitude1: 40.758,
          longitude1: -73.985,
          latitude2: 40.785,
          longitude2: -73.968,
          unit: "m",
        },
        { ...mockContext, isCodeMode: true },
      )) as { success: boolean; distance: number; unit: string };

      expect(codeModeResult.success).toBe(true);
      expect(codeModeResult.unit).toBe("meters");
      expect(codeModeResult.distance).toBeGreaterThan(2500);
    });

    it("should reject hex string literals for coordinates", async () => {
      const result = (await getTool().handler(
        {
          lat1: "0x10",
          lon1: 0,
          lat2: 0,
          lon2: 0,
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_geo_nearby", () => {
    const getTool = () => tools.find((t) => t.name === "sqlite_geo_nearby")!;

    it("should find points within radius", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758, // Times Square
          centerLon: -73.985,
          radius: 5, // 5km
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        results: { name: string; distance: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeGreaterThan(0);
      // Results should be sorted by distance
      expect(result.results[0].name).toBe("Times Square");
      expect(result.results[0].distance).toBe(0);

      // All results should be within 5km
      for (const r of result.results) {
        expect(r.distance).toBeLessThanOrEqual(5);
      }
    });

    it("should filter by radius in miles", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 3, // 3 miles
          unit: "miles",
        },
        mockContext,
      )) as { success: boolean; results: { distance: number }[] };

      expect(result.success).toBe(true);
      // All results should be within 3 miles
      for (const r of result.results) {
        expect(r.distance).toBeLessThanOrEqual(3);
      }
    });

    it("should respect limit parameter", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 100,
          limit: 2,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeLessThanOrEqual(2);
    });

    it("should support returnColumns", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 10,
          returnColumns: ["name"],
        },
        mockContext,
      )) as { success: boolean; results: Record<string, unknown>[] };

      expect(result.success).toBe(true);
      expect(result.results[0]).toHaveProperty("name");
      expect(result.results[0]).toHaveProperty("distance");
      expect(result.results[0]).not.toHaveProperty("latitude");
      expect(result.results[0]).not.toHaveProperty("longitude");
    });

    it("should support dotted and leading-dot table and column names", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.geo" (
          id INTEGER PRIMARY KEY,
          "my.name" TEXT,
          "my.lat" REAL,
          "my.lon" REAL
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.geo" ("my.name", "my.lat", "my.lon") VALUES
          ('Point A', 40.758, -73.985),
          ('Point B', 40.748, -73.986)
      `);

      const unquotedRes = (await getTool().handler(
        {
          table: "dot.geo",
          latColumn: "my.lat",
          lonColumn: "my.lon",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 5,
          returnColumns: ["my.name"],
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: Record<string, unknown>[] };

      expect(unquotedRes.success).toBe(true);
      expect(unquotedRes.rowCount).toBe(2);
      expect(unquotedRes.results[0]).toEqual({ "my.name": "Point A", distance: 0 });
    });

    it("should ignore empty-string, whitespace, and out-of-range coordinates in rows", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE dirty_geo (
          id INTEGER PRIMARY KEY,
          label TEXT,
          lat ANY,
          lon ANY
        ) STRICT
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO dirty_geo (id, label, lat, lon) VALUES
          (1, 'Valid Origin', 0.0, 0.0),
          (2, 'Empty String', '', ''),
          (3, 'Whitespace', '   ', '   '),
          (4, 'Text', 'abc', 'xyz'),
          (5, 'Out of Bounds', 0.0, 360.0)
      `);

      const res = (await getTool().handler(
        {
          table: "dirty_geo",
          latColumn: "lat",
          lonColumn: "lon",
          centerLat: 0,
          centerLon: 0,
          radius: 25000,
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: { label: string }[] };

      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.results[0]?.label).toBe("Valid Origin");
    });

    it("should support parameter aliases and WHERE conditions", async () => {
      const res = (await getTool().handler(
        {
          tableName: "locations",
          latCol: "latitude",
          lonCol: "longitude",
          lat: 40.758,
          lon: -73.985,
          radius: 10,
          selectColumns: ["name"],
          conditions: { name: "Central Park" },
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: { name: string }[] };

      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.results[0]?.name).toBe("Central Park");
    });

    it("should return INVALID_IDENTIFIER for empty or trailing-dot table names", async () => {
      const emptyRes = (await getTool().handler(
        {
          table: "",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 0,
          centerLon: 0,
          radius: 10,
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(emptyRes.success).toBe(false);
      expect(emptyRes.code).toBe("INVALID_IDENTIFIER");

      const trailingRes = (await getTool().handler(
        {
          table: "main.",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 0,
          centerLon: 0,
          radius: 10,
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(trailingRes.success).toBe(false);
      expect(trailingRes.code).toBe("INVALID_IDENTIFIER");
    });

    it("should support implicit rowid, _rowid_, and oid in returnColumns and conditions", async () => {
      const res = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 10,
          returnColumns: ["rowid", "name"],
          conditions: [{ column: "rowid", operator: "=", value: 1 }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: Record<string, unknown>[] };
      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.results[0]).toEqual({ rowid: 1, name: "Times Square", distance: 0 });

      const wildcardRowidRes = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 1,
          returnColumns: ["*", "rowid"],
        },
        mockContext,
      )) as { success: boolean; results: Record<string, unknown>[] };
      expect(wildcardRowidRes.success).toBe(true);
      expect(wildcardRowidRes.results[0]).toHaveProperty("rowid", 1);
      expect(wildcardRowidRes.results[0]).toHaveProperty("name", "Times Square");
    });

    it("should reject implicit rowid on WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE wr_geo (id INTEGER PRIMARY KEY, lat REAL, lon REAL) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery("INSERT INTO wr_geo (id, lat, lon) VALUES (1, 40.758, -73.985)");

      const res = (await getTool().handler(
        {
          table: "wr_geo",
          latColumn: "lat",
          lonColumn: "lon",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 5,
          returnColumns: ["rowid", "id"],
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should resolve unquoted table-qualified columns on dotted table names", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "dot.qual" (id INTEGER PRIMARY KEY, lat REAL, lon REAL)');
      await adapter.executeWriteQuery('INSERT INTO "dot.qual" (id, lat, lon) VALUES (1, 40.758, -73.985)');

      const res = (await getTool().handler(
        {
          table: "dot.qual",
          latColumn: "dot.qual.lat",
          lonColumn: "dot.qual.lon",
          centerLat: 40.758,
          centerLon: -73.985,
          radius: 5,
          returnColumns: ["dot.qual.id"],
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: Record<string, unknown>[] };
      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.results[0]).toEqual({ id: 1, distance: 0 });
    });

    it("should support point1/point2 and from/to object aliases on sqlite_geo_distance", async () => {
      const distTool = tools.find((t) => t.name === "sqlite_geo_distance");
      if (!distTool) throw new Error("Tool sqlite_geo_distance not found");
      const res = (await distTool.handler(
        { from: { lat: 40.758, lon: -73.985 }, to: [40.785, -73.968], units: "miles" },
        mockContext,
      )) as { success: boolean; distance: number; unit: string };
      expect(res.success).toBe(true);
      expect(res.unit).toBe("miles");
      expect(res.distance).toBeGreaterThan(1.5);
    });

    it("should match exact antimeridian (+-180) and polar (+-90) points with radius 0 and support center/point aliases", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE extreme_geo (id INTEGER PRIMARY KEY, label TEXT, lat REAL, lon REAL)",
      );
      await adapter.executeWriteQuery(`
        INSERT INTO extreme_geo (id, label, lat, lon) VALUES
          (1, 'antimeridian_pos', 0.0, 180.0),
          (2, 'antimeridian_neg', 0.0, -180.0),
          (3, 'north_pole_a', 90.0, -135.0),
          (4, 'north_pole_b', 90.0, 45.0),
          (5, 'south_pole_a', -90.0, -90.0)
      `);

      const neg180Res = (await getTool().handler(
        {
          table: "extreme_geo",
          latColumn: "lat",
          lonColumn: "lon",
          center: [0, -180],
          radius: 0,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };
      expect(neg180Res.success).toBe(true);
      expect(neg180Res.rowCount).toBe(2);

      const pos180Res = (await getTool().handler(
        {
          table: "extreme_geo",
          latColumn: "lat",
          lonColumn: "lon",
          point: { lat: 0, lon: 180 },
          radius: 0,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };
      expect(pos180Res.success).toBe(true);
      expect(pos180Res.rowCount).toBe(2);

      const northPoleRes = (await getTool().handler(
        {
          table: "extreme_geo",
          latColumn: "lat",
          lonColumn: "lon",
          centerLat: 90,
          centerLon: 0,
          radius: 0,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };
      expect(northPoleRes.success).toBe(true);
      expect(northPoleRes.rowCount).toBe(2);

      const southPoleRes = (await getTool().handler(
        {
          table: "extreme_geo",
          latColumn: "lat",
          lonColumn: "lon",
          centerLat: -90,
          centerLon: 180,
          radius: 0,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };
      expect(southPoleRes.success).toBe(true);
      expect(southPoleRes.rowCount).toBe(1);
    });

    it("maps longitude keys with |lon| > 90 and respects stripLon when coordinates are selected", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE intl_places (id INTEGER PRIMARY KEY, name TEXT, lat_deg REAL, lon_deg REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO intl_places (name, lat_deg, lon_deg) VALUES ('Sydney', -33.8688, 151.2093), ('Tokyo', 35.6762, 139.6503)",
      );

      const res = (await getTool().handler(
        {
          table: "intl_places",
          latColumn: "LAT_DEG",
          lonColumn: "LON_DEG",
          centerLat: -33.87,
          centerLon: 151.21,
          radius: 5,
          select: ["name"],
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.results[0]?.["name"]).toBe("Sydney");
      expect("lat_deg" in (res.results[0] ?? {})).toBe(false);
      expect("lon_deg" in (res.results[0] ?? {})).toBe(false);
    });
  });
});


