/**
 * Geo Tools Tests - Regions
 *
 * Tests for SQLite geospatial bounding box and clustering tools.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getGeoTools } from "../../../../../src/adapters/sqlite/tools/geo.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Geo Tools - Regions", () => {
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

  describe("sqlite_geo_bounding_box", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_geo_bounding_box")!;

    it("should find points in bounding box", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.7,
          maxLat: 40.8,
          minLon: -74.0,
          maxLon: -73.9,
        },
        mockContext,
      )) as { success: boolean; rowCount: number; results: { name: string }[] };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeGreaterThan(0);
      // All points should be within bounds
      for (const r of result.results) {
        expect(r).toHaveProperty("latitude");
        expect(r).toHaveProperty("longitude");
      }
    });

    it("should respect limit parameter", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          limit: 3,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeLessThanOrEqual(3);
    });

    it("should support returnColumns", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: ["id", "name"],
        },
        mockContext,
      )) as { success: boolean; results: Record<string, unknown>[] };

      expect(result.success).toBe(true);
      expect(result.results[0]).toHaveProperty("id");
      expect(result.results[0]).toHaveProperty("name");
    });

    it("should return empty for non-matching box", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 0,
          maxLat: 1,
          minLon: 0,
          maxLon: 1,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(0);
    });
    it("should support antimeridian crossing (minLon > maxLon) and parameter aliases", async () => {
      await adapter.executeWriteQuery(`
        INSERT INTO locations (name, latitude, longitude) VALUES
          ('Fiji East', -18.14, 178.44),
          ('Samoa West', -13.83, -171.76)
      `);

      const result = (await getTool().handler(
        {
          table: "locations",
          lat: "latitude",
          lon: "longitude",
          minLatitude: -25.0,
          maxLatitude: -10.0,
          minLongitude: 170.0,
          maxLongitude: -170.0,
          whereClause: "   ",
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        results: { name: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
      expect(result.results).toHaveLength(2);
    });

    it("should select real distance column or reject missing distance column in returnColumns", async () => {
      const missingDist = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: ["id", "distance"],
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(missingDist.success).toBe(false);
      expect(missingDist.code).toBe("COLUMN_NOT_FOUND");

      const wildcardWithBad = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: ["*", "bad_col"],
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(wildcardWithBad.success).toBe(false);
      expect(wildcardWithBad.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should reject malformed numeric strings in coordinate columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE dirty_coords (id INTEGER PRIMARY KEY, lat ANY, lon ANY)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO dirty_coords (lat, lon) VALUES
          (40.75, -73.98),
          ('40-74', '-73.98'),
          ('40.75.1', '-73.98'),
          ('--40.75', '-73.98'),
          ('40.75e', '-73.98'),
          ('40.75e+-99', '-73.98'),
          ('40.75E--99', '-73.98')
      `);

      const result = (await getTool().handler(
        {
          table: "dirty_coords",
          latColumn: "lat",
          lonColumn: "lon",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
    });

    it("should support south/north/west/east aliases and Code Mode positional string limit/returnColumns", async () => {
      const aliasRes = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          south: 40.7,
          north: 40.8,
          west: -74.0,
          east: -73.9,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(aliasRes.success).toBe(true);
      expect(aliasRes.rowCount).toBe(4);

      const api = new SqliteApi(tools, mockContext);
      const posColsRes = (await api.geo.boundingBox(
        "locations",
        "latitude",
        "longitude",
        40.7,
        40.8,
        -74.0,
        -73.9,
        "2",
        "id, name",
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(posColsRes.success).toBe(true);
      expect(posColsRes.rowCount).toBe(2);
      expect(Object.keys(posColsRes.results[0] ?? {}).sort()).toEqual([
        "id",
        "name",
      ]);
    });

    it("should support 3-part schema.table.column references, JSON-array returnColumns, and Code Mode condition maps with option-like keys", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE sized_stores (id INTEGER PRIMARY KEY, name TEXT, size TEXT, unit TEXT, latitude REAL, longitude REAL)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO sized_stores (name, size, unit, latitude, longitude) VALUES
          ('Store A', 'large', 'B2', 40.75, -73.98),
          ('Store B', 'small', 'A1', 40.76, -73.99)
      `);

      const threePartRes = (await getTool().handler(
        {
          table: "sized_stores",
          latColumn: "main.sized_stores.latitude",
          lonColumn: "main.sized_stores.longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: ["id", "name"],
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(threePartRes.success).toBe(true);
      expect(threePartRes.rowCount).toBe(2);
      expect(Object.keys(threePartRes.results[0] ?? {}).sort()).toEqual([
        "id",
        "name",
      ]);

      const directJsonColsErr = (await getTool().handler(
        {
          table: "sized_stores",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: '["id", "name"]',
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(directJsonColsErr.success).toBe(false);
      expect(directJsonColsErr.code).toBe("VALIDATION_ERROR");

      const cmJsonColsRes = (await getTool().handler(
        {
          table: "sized_stores",
          latColumn: "main.sized_stores.latitude",
          lonColumn: "main.sized_stores.longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
          returnColumns: '["id", "name"]',
        },
        { ...mockContext, isCodeMode: true },
      )) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };
      expect(cmJsonColsRes.success).toBe(true);
      expect(cmJsonColsRes.rowCount).toBe(2);
      expect(Object.keys(cmJsonColsRes.results[0] ?? {}).sort()).toEqual([
        "id",
        "name",
      ]);

      const emptyLatAlias = (await getTool().handler(
        {
          table: "sized_stores",
          lat: "   ",
          lon: "longitude",
          minLat: 40.0,
          maxLat: 41.0,
          minLon: -75.0,
          maxLon: -73.0,
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(emptyLatAlias.success).toBe(false);
      expect(emptyLatAlias.code).toBe("INVALID_IDENTIFIER");

      const api = new SqliteApi(tools, mockContext);
      const sizeFilterRes = (await api.geo.boundingBox(
        "sized_stores",
        "latitude",
        "longitude",
        40.0,
        41.0,
        -75.0,
        -73.0,
        { size: "large", unit: "B2" },
      )) as { success: boolean; rowCount: number };
      expect(sizeFilterRes.success).toBe(true);
      expect(sizeFilterRes.rowCount).toBe(1);

      const floatLimitRes = (await api.geo.boundingBox(
        "sized_stores",
        "latitude",
        "longitude",
        40.0,
        41.0,
        -75.0,
        -73.0,
        "2.5",
      )) as { success: boolean; code: string };
      expect(floatLimitRes.success).toBe(false);
      expect(floatLimitRes.code).toBe("VALIDATION_ERROR");

      const omittedTblBbox = (await api.geo.boundingBox(
        "sized_stores.latitude",
        "longitude",
        new Set([40.0, 41.0, -75.0, -73.0]),
        { alias: "main", limit: 1 },
      )) as { success: boolean; rowCount: number };
      expect(omittedTblBbox.success).toBe(true);
      expect(omittedTblBbox.rowCount).toBe(1);

      const swappedSchemaBbox = (await api.geo.boundingBox(
        "sized_stores",
        "main",
        "latitude",
        "longitude",
        40.0,
        41.0,
        -75.0,
        -73.0,
      )) as { success: boolean; rowCount: number };
      expect(swappedSchemaBbox.success).toBe(true);
      expect(swappedSchemaBbox.rowCount).toBe(2);
    });
  });

  describe("sqlite_geo_cluster", () => {
    const getTool = () => tools.find((t) => t.name === "sqlite_geo_cluster")!;

    it("should cluster points by grid", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 0.1,
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          clusterId: number;
          center: { latitude: number; longitude: number };
          pointCount: number;
        }[];
      };

      expect(result.success).toBe(true);
      expect(result.clusters).toBeDefined();
      expect(result.clusters.length).toBeGreaterThan(0);

      // Check cluster structure
      for (const cluster of result.clusters) {
        expect(cluster).toHaveProperty("clusterId");
        expect(cluster).toHaveProperty("center");
        expect(cluster).toHaveProperty("pointCount");
        expect(cluster.center).toHaveProperty("latitude");
        expect(cluster.center).toHaveProperty("longitude");
        expect(cluster.pointCount).toBeGreaterThan(0);
      }
    });

    it("should use larger grid size for fewer clusters", async () => {
      const smallGrid = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 0.01,
        },
        mockContext,
      )) as {
        clusters: { pointCount: number }[];
      };

      const largeGrid = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 1.0,
        },
        mockContext,
      )) as {
        clusters: { pointCount: number }[];
      };

      // Larger grid should have fewer clusters
      expect(largeGrid.clusters.length).toBeLessThanOrEqual(
        smallGrid.clusters.length,
      );
    });

    it("should support whereClause filtering", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 0.1,
          conditions: [
            { column: "name", operator: "!=", value: "JFK Airport" },
          ],
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: { pointCount: number }[];
      };

      expect(result.success).toBe(true);
      // Total points should be 5 (excluded JFK)
      const totalPoints = result.clusters.reduce(
        (sum, c) => sum + c.pointCount,
        0,
      );
      expect(totalPoints).toBe(5);
    });

    it("should order clusters by point count descending", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 0.05,
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: { pointCount: number }[];
      };

      expect(result.success).toBe(true);

      // Verify descending order
      for (let i = 1; i < result.clusters.length; i++) {
        expect(result.clusters[i - 1].pointCount).toBeGreaterThanOrEqual(
          result.clusters[i].pointCount,
        );
      }
    });

    it("should return structured error for nonexistent table", async () => {
      const result = (await getTool().handler(
        {
          table: "nonexistent_table",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 0.1,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("nonexistent_table");
    });

    it("should return structured error for nonexistent column", async () => {
      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "nonexistent_lat",
          lonColumn: "longitude",
          gridSize: 0.1,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("nonexistent_lat");
    });

    it("should fold antimeridian and preserve Prime Meridian continuity", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE meridian_points (id INTEGER PRIMARY KEY, lat REAL, lon REAL)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO meridian_points (lat, lon) VALUES
          (0.0, 179.98),
          (0.0, -179.98),
          (51.5, 0.05),
          (51.5, -0.05)
      `);

      const antimeridianRes = (await getTool().handler(
        {
          table: "meridian_points",
          lat: "lat",
          lon: "lon",
          cellSize: 0.1,
          whereClause: "lat = 0.0",
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };

      expect(antimeridianRes.success).toBe(true);
      expect(antimeridianRes.clusters).toHaveLength(1);
      expect(antimeridianRes.clusters[0].pointCount).toBe(2);
      expect(Math.abs(antimeridianRes.clusters[0].center.longitude)).toBe(180);

      const primeMeridianRes = (await getTool().handler(
        {
          table: "meridian_points",
          latColumn: "lat",
          lonColumn: "lon",
          gridSize: 7,
          whereClause: "lat > 50.0",
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };

      expect(primeMeridianRes.success).toBe(true);
      expect(primeMeridianRes.clusters).toHaveLength(1);
      expect(primeMeridianRes.clusters[0].pointCount).toBe(2);
      expect(primeMeridianRes.clusters[0].center.longitude).toBe(0);
    });

    it("should isolate CTE columns from user columns named grid_lat, grid_lon, _geo_lat, _geo_lon", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE shadow_cols (
          id INTEGER PRIMARY KEY,
          latitude REAL,
          longitude REAL,
          grid_lat TEXT,
          grid_lon TEXT,
          _geo_lat TEXT,
          _geo_lon TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO shadow_cols (latitude, longitude, grid_lat, grid_lon, _geo_lat, _geo_lon) VALUES
          (40.75, -73.98, 'bad_grid_1', 'bad_lon_1', 'bad_lat_1', 'bad_lon_1'),
          (40.76, -73.99, 'bad_grid_2', 'bad_lon_2', 'bad_lat_2', 'bad_lon_2')
      `);

      const result = (await getTool().handler(
        {
          table: "shadow_cols",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 1.0,
          whereClause: "   ",
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };

      expect(result.success).toBe(true);
      expect(result.clusters).toHaveLength(1);
      expect(result.clusters[0].pointCount).toBe(2);
      expect(result.clusters[0].center.latitude).toBeCloseTo(40.755, 3);
      expect(result.clusters[0].center.longitude).toBeCloseTo(-73.985, 3);
    });

    it("should not overflow IEEE-754 division on subnormal/tiny gridSize values", async () => {
      await adapter.executeWriteQuery(`
        INSERT INTO locations (name, latitude, longitude) VALUES
          ('Pacific Point', 10.5, 179.95)
      `);

      const result = (await getTool().handler(
        {
          table: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: Number.MIN_VALUE,
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };

      expect(result.success).toBe(true);
      // 7 distinct points must remain in 7 separate clusters instead of collapsing via Infinity
      expect(result.clusters).toHaveLength(7);
      expect(result.clusters.every((c) => c.pointCount === 1)).toBe(true);
    });

    it("should not fold Prime Meridian cell points into 180.0 antimeridian cell when 180 < gridSize < 360, and should disambiguate Code Mode cluster args", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE atlantic_stores (id INTEGER PRIMARY KEY, name TEXT, size TEXT, unit TEXT, latitude REAL, longitude REAL)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO atlantic_stores (name, size, unit, latitude, longitude) VALUES
          ('New York', 'large', 'B2', 40.75, -73.98),
          ('Paris', 'small', 'A1', 48.86, 2.33)
      `);

      const g350Res = (await getTool().handler(
        {
          table: "atlantic_stores",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 350,
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };
      expect(g350Res.success).toBe(true);
      expect(g350Res.clusters).toHaveLength(1);
      expect(g350Res.clusters[0].pointCount).toBe(2);
      expect(g350Res.clusters[0].center.longitude).toBeCloseTo(-35.825, 3);

      const g358Res = (await getTool().handler(
        {
          table: "atlantic_stores",
          latColumn: "latitude",
          lonColumn: "longitude",
          gridSize: 358,
        },
        mockContext,
      )) as {
        success: boolean;
        clusters: {
          pointCount: number;
          center: { latitude: number; longitude: number };
        }[];
      };
      expect(g358Res.success).toBe(true);
      expect(g358Res.clusters).toHaveLength(1);
      expect(g358Res.clusters[0].pointCount).toBe(2);
      expect(g358Res.clusters[0].center.longitude).toBeCloseTo(-35.825, 3);

      const api = new SqliteApi(tools, mockContext);
      const condRes = (await api.geo.cluster(
        "atlantic_stores",
        "latitude",
        "longitude",
        { size: "large", unit: "B2" },
      )) as {
        success: boolean;
        clusters: { pointCount: number }[];
      };
      expect(condRes.success).toBe(true);
      expect(condRes.clusters).toHaveLength(1);
      expect(condRes.clusters[0].pointCount).toBe(1);

      const invalidGridRes = (await api.geo.cluster(
        "atlantic_stores",
        "latitude",
        "longitude",
        "invalid_grid",
      )) as { success: boolean; code: string };
      expect(invalidGridRes.success).toBe(false);
      expect(invalidGridRes.code).toBe("VALIDATION_ERROR");

      const omittedTblCluster = (await api.geo.cluster(
        "atlantic_stores.latitude",
        "longitude",
        { step: 1n, alias: "main" },
      )) as { success: boolean; clusters: { pointCount: number }[] };
      expect(omittedTblCluster.success).toBe(true);
      expect(omittedTblCluster.clusters).toHaveLength(2);
    });
  });
});


