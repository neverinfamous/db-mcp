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
  });
});
