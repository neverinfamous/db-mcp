/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * isCodeMode gating, and Code Mode parity tests for `sqlite_geo_distance` and
 * `sqlite_geo_nearby` across both Native and WASM SQLite adapters.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  GEO_DISTANCE_ALIAS_MAP,
  GeoDistanceCodeModeValidationSchema,
  GeoDistanceDirectPostPreprocessSchema,
  GeoDistancePostPreprocessSchema,
  GeoDistanceSchema,
  GeoDistanceValidationSchema,
  GeoNearbyCodeModeValidationSchema,
  GeoNearbyDirectPostPreprocessSchema,
  GeoNearbyPostPreprocessSchema,
  GeoNearbySchema,
  GeoNearbyValidationSchema,
  preprocessGeoDistanceDirectInput,
  preprocessGeoDistanceInput,
  preprocessGeoNearbyDirectInput,
  preprocessGeoNearbyInput,
} from "../../../../../src/adapters/sqlite/schemas/geo.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function expectNoSymbolLeak(schema: z.ZodType, payload: unknown): void {
  const parsed = schema.safeParse(payload);
  expect(parsed.success).toBe(false);
  if (!parsed.success) {
    expect(parsed.error.message).not.toMatch(/received symbol/i);
  }
}

function parseToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content in MCP tool response");
  }
  const first: unknown = result["content"][0];
  if (
    !isRecord(first) ||
    first["type"] !== "text" ||
    typeof first["text"] !== "string"
  ) {
    throw new Error("Missing text content in MCP tool response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response text");
  }
  return parsed;
}

async function createBackendAdapter(backend: "native" | "wasm"): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-geo-part1-native-"),
    );
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: path.join(tempDir, "test.db"),
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  }
  const adapter = new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-geo-part1-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part1-test-client",
    version: "1.0.0",
  });

  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    mcpServer,
    client,
    close: async () => {
      await Promise.all([client.close(), mcpServer.close()]);
    },
  };
}

async function seedGeoTables(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<void> {
  await adapter.executeWriteQuery(
    "CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT, city TEXT, type TEXT, size TEXT, unit TEXT, latitude REAL, longitude REAL)",
  );
  await adapter.executeWriteQuery(`
    INSERT INTO locations (name, city, type, size, unit, latitude, longitude) VALUES
      ('Times Square', 'New York', 'attraction', 'large', 'B2', 40.7580, -73.9855),
      ('Central Park', 'New York', 'park', 'large', 'B2', 40.7829, -73.9654),
      ('Statue of Liberty', 'New York', 'landmark', 'small', 'A1', 40.6892, -74.0445),
      ('Eiffel Tower', 'Paris', 'landmark', 'large', 'B2', 48.8584, 2.2945),
      ('Tokyo Tower', 'Tokyo', 'landmark', 'small', 'A1', 35.6586, 139.7454)
  `);
  await adapter.executeWriteQuery(
    'CREATE TABLE "dot.geo" (id INTEGER PRIMARY KEY, label TEXT, lat REAL, lon REAL)',
  );
  await adapter.executeWriteQuery(
    `INSERT INTO "dot.geo" (label, lat, lon) VALUES ('Antimeridian East', 0.0, 180.0), ('Antimeridian West', 0.0, -180.0)`,
  );
  await adapter.executeWriteQuery(
    'CREATE TABLE "empty.geo" (id INTEGER PRIMARY KEY, lat REAL, lon REAL)',
  );
  await adapter.executeWriteQuery(
    "CREATE TABLE wr_geo (id INTEGER PRIMARY KEY, lat REAL, lon REAL) WITHOUT ROWID",
  );
  await adapter.executeWriteQuery(
    "INSERT INTO wr_geo (id, lat, lon) VALUES (1, 40.758, -73.9855)",
  );
}

afterEach(() => {
  clearToolScopes();
});

describe("sqlite_geo_distance and sqlite_geo_nearby dual schemas", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(GeoDistanceSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoDistanceDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoDistancePostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoNearbySchema).toBeInstanceOf(z.ZodObject);
    expect(GeoNearbyDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoNearbyPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const distJson = z.toJSONSchema(GeoDistanceSchema, { io: "input" });
    expect(distJson.additionalProperties).toBe(false);
    expect(distJson.required).toBeUndefined();
    const distProps = distJson.properties ?? {};
    expect(Object.keys(distProps)).toEqual(
      expect.arrayContaining([
        "lat1",
        "lon1",
        "lat2",
        "lon2",
        "unit",
        ...Object.keys(GEO_DISTANCE_ALIAS_MAP),
      ]),
    );
    for (const [key, prop] of Object.entries(distProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const nearbyJson = z.toJSONSchema(GeoNearbySchema, { io: "input" });
    expect(nearbyJson.additionalProperties).toBe(false);
    expect(nearbyJson.required).toBeUndefined();
    const nearbyProps = nearbyJson.properties ?? {};
    expect(Object.keys(nearbyProps)).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "rel",
        "schema",
        "db",
        "latColumn",
        "latCol",
        "lat",
        "lonColumn",
        "lonCol",
        "lng",
        "coordColumns",
        "coordinates",
        "centerLat",
        "centerLon",
        "center",
        "point",
        "radius",
        "maxDistance",
        "unit",
        "units",
        "limit",
        "maxResults",
        "returnColumns",
        "selectColumns",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where",
      ]),
    );
    for (const [key, prop] of Object.entries(nearbyProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const distPostJson = z.toJSONSchema(GeoDistancePostPreprocessSchema, {
      io: "input",
    });
    expect(distPostJson.additionalProperties).toBe(false);
    expect(Object.keys(distPostJson.properties ?? {}).sort()).toEqual([
      "lat1",
      "lat2",
      "lon1",
      "lon2",
      "unit",
    ]);
    expect(distPostJson.required).toEqual(["lat1", "lon1", "lat2", "lon2"]);

    const nearbyPostJson = z.toJSONSchema(GeoNearbyPostPreprocessSchema, {
      io: "input",
    });
    expect(nearbyPostJson.additionalProperties).toBe(false);
    expect(Object.keys(nearbyPostJson.properties ?? {}).sort()).toEqual([
      "centerLat",
      "centerLon",
      "conditions",
      "latColumn",
      "limit",
      "lonColumn",
      "radius",
      "returnColumns",
      "table",
      "unit",
      "whereClause",
    ]);
    expect(nearbyPostJson.required).toEqual([
      "table",
      "latColumn",
      "lonColumn",
      "centerLat",
      "centerLon",
      "radius",
    ]);

    const nearbyDirectPostJson = z.toJSONSchema(
      GeoNearbyDirectPostPreprocessSchema,
      { io: "input" },
    );
    expect(nearbyDirectPostJson.additionalProperties).toBe(false);
    expect(Object.keys(nearbyDirectPostJson.properties ?? {}).sort()).toEqual([
      "centerLat",
      "centerLon",
      "conditions",
      "latColumn",
      "limit",
      "lonColumn",
      "radius",
      "returnColumns",
      "schema",
      "table",
      "unit",
      "whereClause",
    ]);
  });

  it("validates Direct MCP literally while keeping Code Mode coercions, tuples, Sets, Maps, and wrappers behind CodeModeValidationSchemas", () => {
    const directDistSamples: unknown[] = [
      {
        lat_1: 40.7128,
        lng_1: -74.006,
        latitude2: 34.0522,
        longitude_2: -118.2437,
        units: "miles",
      },
      {
        from: { lat: 40.7128, lon: -74.006 },
        to: [34.0522, -118.2437],
        distanceUnit: "miles",
      },
      {
        point1: { latitude: 40.7128, longitude: -74.006 },
        destination: [34.0522, -118.2437],
        distance_unit: "miles",
      },
      {
        lat1: null,
        lat2: null,
        points: [
          [40.7128, -74.006],
          [34.0522, -118.2437],
        ],
        unit: "miles",
      },
      {
        pair: [40.7128, -74.006, 34.0522, -118.2437],
        unit: "miles",
      },
    ];

    for (const sample of directDistSamples) {
      const regParsed = GeoDistanceSchema.parse(sample);
      const first = GeoDistanceValidationSchema.parse(regParsed);
      const second = GeoDistanceValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(GeoDistanceSchema.parse(first)).toEqual(first);
      expect(first).toEqual({
        lat1: 40.7128,
        lon1: -74.006,
        lat2: 34.0522,
        lon2: -118.2437,
        unit: "miles",
      });
    }

    const directDefaultDist = GeoDistanceValidationSchema.parse({
      lat1: -0,
      lon1: -0,
      lat2: 0,
      lon2: 0,
      unit: null,
    });
    expect(directDefaultDist.unit).toBe("km");
    expect(Object.is(directDefaultDist.lat1, -0)).toBe(false);
    expect(Object.is(directDefaultDist.lon1, -0)).toBe(false);

    const directNegZeroWithPoint = GeoDistanceValidationSchema.parse({
      lat1: -0,
      lon1: -0,
      lat2: 0,
      lon2: 0,
      point1: [0, 0],
      points: [
        [0, 0],
        [-0, -0],
      ],
    });
    expect(directNegZeroWithPoint.lat1).toBe(0);
    expect(Object.is(directNegZeroWithPoint.lat1, -0)).toBe(false);
    expect(Object.is(directNegZeroWithPoint.lon1, -0)).toBe(false);

    const directNearbySamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        maxDistance: 10,
        units: "km",
        maxResults: 5,
        selectColumns: ["id", "name"],
        where: "WHERE type = 'attraction'",
      },
      {
        table: "locations",
        schema: "main",
        coordColumns: ["latitude", "longitude"],
        center: [40.758, -73.9855],
        rad: 10,
        unit: null,
        limit: null,
        returnColumns: ["name"],
        filter: { type: "attraction" },
      },
      {
        rel: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        lat: 40.758,
        lng: -73.9855,
        distance: 10,
        topK: 5,
      },
      {
        table: "locations",
        tableName: "   ",
        latColumn: "latitude",
        lonColumn: "longitude",
        point: { lat: 40.758, lon: -73.9855 },
        radius: 10,
      },
    ];

    for (const sample of directNearbySamples) {
      const regParsed = GeoNearbySchema.parse(sample);
      const first = GeoNearbyValidationSchema.parse(regParsed);
      const second = GeoNearbyValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(GeoNearbySchema.parse(first)).toEqual(first);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
      expect(first.centerLat).toBe(40.758);
      expect(first.centerLon).toBe(-73.9855);
      expect(first.radius).toBe(10);
      expect(first.unit).toBe("km");
    }

    // Disambiguate lat/lon as column names when latColumn/lonColumn omitted
    const colAliasNearby = GeoNearbyValidationSchema.parse({
      table: "locations",
      lat: "latitude",
      lon: "longitude",
      centerLat: 40.758,
      centerLon: -73.9855,
      radius: 10,
    });
    expect(colAliasNearby.latColumn).toBe("latitude");
    expect(colAliasNearby.lonColumn).toBe("longitude");

    // Explicit scalar -0 normalizes to 0 ahead of center/lat/lon slot conflict checks
    const nearbyNegZeroCenter = GeoNearbyValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      centerLat: -0,
      centerLon: -0,
      center: [0, 0],
      lat: 0,
      lon: 0,
      radius: -0,
      limit: -0,
    });
    expect(Object.is(nearbyNegZeroCenter.centerLat, -0)).toBe(false);
    expect(Object.is(nearbyNegZeroCenter.centerLon, -0)).toBe(false);
    expect(Object.is(nearbyNegZeroCenter.radius, -0)).toBe(false);
    expect(Object.is(nearbyNegZeroCenter.limit, -0)).toBe(false);

    // Direct MCP rejects Code Mode containers, string coercions, unit synonyms, blank overrides, wrappers, and omitted table
    for (const cmOnlyDist of [
      {
        lat_1: "40.7128",
        lng_1: -74.006,
        latitude2: '"34.0522"',
        longitude_2: -118.2437,
        units: "mi",
      },
      {
        lat1: 40.7128,
        lon1: -74.006,
        lat2: 34.0522,
        lon2: -118.2437,
        unit: "m",
      },
      {
        lat1: 40.7128,
        lon1: -74.006,
        lat2: 34.0522,
        lon2: -118.2437,
        unit: "",
      },
      {
        from: { lat: 40.7128, lon: -74.006 },
        to: [34.0522, -118.2437],
        distanceUnit: new Set(["miles"]),
      },
      new Map<string, unknown>([
        ["point1", new Float64Array([40.7128, -74.006])],
        ["destination", '{"latitude": 34.0522, "longitude": -118.2437}'],
        ["distance_unit", "miles"],
      ]),
      {
        lat1: null,
        lon1: "",
        lat2: null,
        lon2: null,
        points: [
          [40.7128, -74.006],
          [34.0522, -118.2437],
          "miles",
        ],
      },
      {
        pair: "40.7128, -74.006, 34.0522, -118.2437",
        unit: "miles",
      },
    ]) {
      expect(GeoDistanceValidationSchema.safeParse(cmOnlyDist).success).toBe(
        false,
      );
    }
    expect(
      GeoDistanceSchema.safeParse({
        lat1: 40.7,
        lon1: -74,
        lat2: 34,
        lon2: -118,
        unit: "",
      }).success,
    ).toBe(false);
    expect(
      GeoDistanceSchema.safeParse({
        lat1: 40.7,
        lon1: -74,
        lat2: 34,
        lon2: -118,
        unit: "m",
      }).success,
    ).toBe(false);
    expect(
      GeoDistanceSchema.safeParse({
        lat1: "40.7",
        lon1: -74,
        lat2: 34,
        lon2: -118,
      }).success,
    ).toBe(false);

    for (const cmOnlyNearby of [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        centerLat: "40.758",
        centerLon: -73.9855,
        radius: 10,
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        unit: "",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        limit: "",
      },
      {
        table: ["main", "locations"],
        coordColumns: ["latitude", "longitude"],
        center: [40.758, -73.9855],
        radius: 10,
      },
      {
        latColumn: "main.locations.latitude",
        lonColumn: "longitude",
        point: { lat: 40.758, lon: -73.9855 },
        radius: 10,
      },
      {
        table: {
          tbl: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 40.758,
          centerLon: -73.9855,
          radius: 10,
        },
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        returnColumns: "id, name",
      },
      {
        table: "locations",
        schema: "",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        whereClause: { city: "New York" },
      },
    ]) {
      expect(GeoNearbyValidationSchema.safeParse(cmOnlyNearby).success).toBe(
        false,
      );
    }
    expect(
      GeoNearbySchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        limit: "",
      }).success,
    ).toBe(false);
    expect(
      GeoNearbySchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        unit: "",
      }).success,
    ).toBe(false);
    expect(
      GeoNearbySchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
        returnColumns: "id, name",
      }).success,
    ).toBe(false);

    // Code Mode schemas retain flexible coercions, tuples, Sets, Maps, null/blank fallbacks, and idempotency
    const distSamples: unknown[] = [
      {
        lat_1: "40.7128",
        lng_1: -74.006,
        latitude2: '"34.0522"',
        longitude_2: -118.2437,
        units: "mi",
      },
      {
        from: { lat: 40.7128, lon: -74.006 },
        to: [34.0522, -118.2437],
        distanceUnit: new Set(["miles"]),
      },
      new Map<string, unknown>([
        ["point1", new Float64Array([40.7128, -74.006])],
        ["destination", '{"latitude": 34.0522, "longitude": -118.2437}'],
        ["distance_unit", "miles"],
      ]),
      {
        lat1: null,
        lon1: "",
        lat2: null,
        lon2: null,
        points: [
          [40.7128, -74.006],
          [34.0522, -118.2437],
          "miles",
        ],
      },
      {
        pair: "40.7128, -74.006, 34.0522, -118.2437",
        unit: "miles",
      },
    ];

    for (const sample of distSamples) {
      const first = GeoDistanceCodeModeValidationSchema.parse(sample);
      const second = GeoDistanceCodeModeValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(first).toEqual({
        lat1: 40.7128,
        lon1: -74.006,
        lat2: 34.0522,
        lon2: -118.2437,
        unit: "miles",
      });
    }

    const defaultDistUnit = GeoDistanceCodeModeValidationSchema.parse({
      lat1: -0,
      lon1: -0,
      lat2: 0,
      lon2: 0,
      unit: null,
    });
    expect(defaultDistUnit.unit).toBe("km");
    expect(Object.is(defaultDistUnit.lat1, -0)).toBe(false);
    expect(Object.is(defaultDistUnit.lon1, -0)).toBe(false);

    const nearbySamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        centerLat: "40.758",
        centerLon: "-73.9855",
        maxDistance: "10",
        units: "km",
        maxResults: "5",
        selectColumns: "id, name",
        where: "WHERE type = 'attraction'",
      },
      {
        table: ["main", "locations"],
        coordColumns: new Set(["latitude", "longitude"]),
        center: new Float64Array([40.758, -73.9855]),
        rad: 10,
        unit: null,
        limit: null,
        returnColumns: new Set(["name"]),
        filter: { type: "attraction" },
      },
      new Map<string, unknown>([
        ["rel", "locations"],
        ["latColumn", ["latitude"]],
        ["lonColumn", ["longitude"]],
        ["lat", 40.758],
        ["lng", -73.9855],
        ["distance", 10],
        ["topK", 5],
      ]),
      {
        latColumn: "main.locations.latitude",
        lonColumn: "longitude",
        point: { lat: 40.758, lon: -73.9855 },
        radius: 10,
      },
      {
        table: {
          tbl: "locations",
          coord_columns: '["latitude", "longitude"]',
          centerLat: null,
          centerLon: "",
          center: '{"lat":40.758,"lon":-73.9855}',
          radius: 10,
          limit: "",
          maxRows: "7",
        },
      },
    ];

    for (const sample of nearbySamples) {
      const first = GeoNearbyCodeModeValidationSchema.parse(sample);
      const second = GeoNearbyCodeModeValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
      expect(first.centerLat).toBe(40.758);
      expect(first.centerLon).toBe(-73.9855);
      expect(first.radius).toBe(10);
      expect(first.unit).toBe("km");
    }

    // Also ensure Direct preprocessors fold schema literally without swapping main/temp
    expect(
      preprocessGeoNearbyDirectInput({
        table: "main",
        schema: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
      }),
    ).toMatchObject({ table: "locations.main" });
    expect(
      preprocessGeoDistanceDirectInput({
        lat1: 40.7,
        lon1: -74,
        lat2: 34,
        lon2: -118,
      }),
    ).toEqual({ lat1: 40.7, lon1: -74, lat2: 34, lon2: -118 });
  });

  it("rejects disallowed non-plain objects, dirty containers, Symbol keys, __proto__, and invalid inputs", () => {
    class CustomGeoInput {
      lat1 = 40;
      lon1 = -74;
    }
    const dirtyArray: unknown[] = [40.7, -74.0];
    Object.defineProperty(dirtyArray, "extra", { value: 1, enumerable: true });

    const dirtySet = new Set(["latitude", "longitude"]);
    Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });

    const dirtyMap = new Map<string, unknown>([
      ["lat1", 40.7],
      ["lon1", -74.0],
      ["lat2", 34.0],
      ["lon2", -118.2],
    ]);
    Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });

    const dirtyTyped = new Float64Array([40.7, -74.0, 34.0, -118.2]);
    Object.defineProperty(dirtyTyped, "extra", { value: 1, enumerable: true });

    const validDistBase = {
      lat1: 40.7128,
      lon1: -74.006,
      lat2: 34.0522,
      lon2: -118.2437,
    };

    for (const badDist of [
      {},
      { ...validDistBase, lat1: 91 },
      { ...validDistBase, lat2: -91 },
      { ...validDistBase, lon1: 181 },
      { ...validDistBase, lon2: -181 },
      { ...validDistBase, lat1: "" },
      { ...validDistBase, lat1: "0x10" },
      { ...validDistBase, unit: "" },
      { ...validDistBase, unit: "   " },
      { ...validDistBase, unit: "yards" },
      { ...validDistBase, unit: dirtySet },
      { ...validDistBase, bogusParam: 123 },
      { point1: { lat: 40, lon: -74, bogus: 1 }, point2: [34, -118] },
      { point1: dirtyArray, point2: [34, -118] },
      { points: dirtyTyped },
      new Date(),
      /geo/,
      new CustomGeoInput(),
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      dirtyMap,
      JSON.parse(
        '{"__proto__":{"polluted":true},"lat1":40,"lon1":-74,"lat2":34,"lon2":-118}',
      ),
      { [Symbol("k")]: 1, ...validDistBase },
    ]) {
      expect(
        GeoDistanceValidationSchema.safeParse(badDist).success,
        "GeoDistanceValidationSchema should reject invalid input",
      ).toBe(false);
      expectNoSymbolLeak(GeoDistanceValidationSchema, badDist);
    }

    const sparseArr: unknown[] = [];
    sparseArr[1] = "name";
    const ctorOwnDist = Object.defineProperty(
      { ...validDistBase },
      "constructor",
      { value: 1, enumerable: true },
    );
    const protoOwnDist = Object.defineProperty(
      { ...validDistBase },
      "prototype",
      { value: 1, enumerable: true },
    );
    const cyclicDist: Record<string, unknown> = { ...validDistBase };
    cyclicDist["point1"] = cyclicDist;
    const protoDist = JSON.parse(
      '{"__proto__":{"polluted":true},"lat1":40,"lon1":-74,"lat2":34,"lon2":-118}',
    ) as unknown;
    const symDist = { [Symbol("k")]: 1, ...validDistBase };

    for (const noLeakDist of [
      null,
      undefined,
      "distance",
      123n,
      Symbol("top"),
      () => "distance",
      [],
      new Set([40, -74, 34, -118]),
      new URL("https://example.com"),
      new Error("boom"),
      new Int32Array([40, -74, 34, -118]),
      Object.create(null),
      ctorOwnDist,
      protoOwnDist,
      cyclicDist,
      { ...validDistBase, point1: [41, -74] },
      { ...validDistBase, point1: sparseArr, point2: [34, -118] },
      { ...validDistBase, points: sparseArr },
      { points: [40, -74, 34] },
      { point1: { lat: 40, lon: -74 }, point2: {} },
    ]) {
      expectNoSymbolLeak(GeoDistanceValidationSchema, noLeakDist);
    }

    for (const noLeakCmDist of [
      null,
      undefined,
      "distance",
      123n,
      Symbol("top"),
      () => "distance",
      new Date(),
      /geo/,
      new CustomGeoInput(),
      new URL("https://example.com"),
      new Error("boom"),
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      dirtyMap,
      protoDist,
      symDist,
      ctorOwnDist,
      protoOwnDist,
      cyclicDist,
      Object.create(null),
      { points: dirtyTyped },
      { point1: dirtyArray, point2: [34, -118] },
      { ...validDistBase, point1: sparseArr, point2: [34, -118] },
      { ...validDistBase, unit: dirtySet },
      { points: [40, -74, 34] },
    ]) {
      expectNoSymbolLeak(GeoDistanceCodeModeValidationSchema, noLeakCmDist);
    }

    for (const regBadDist of [
      { ...validDistBase, bogusParam: 1 },
      protoDist,
      ctorOwnDist,
      protoOwnDist,
    ]) {
      expectNoSymbolLeak(GeoDistanceSchema, regBadDist);
    }

    const validNearbyBase = {
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      centerLat: 40.758,
      centerLon: -73.9855,
      radius: 10,
    };

    for (const badNearby of [
      {},
      { ...validNearbyBase, centerLat: 91 },
      { ...validNearbyBase, centerLon: -181 },
      { ...validNearbyBase, radius: -1 },
      { ...validNearbyBase, radius: "" },
      { ...validNearbyBase, radius: "0x10" },
      { ...validNearbyBase, unit: "" },
      { ...validNearbyBase, unit: "yards" },
      { ...validNearbyBase, limit: -1 },
      { ...validNearbyBase, limit: 1.5 },
      { ...validNearbyBase, limit: "" },
      { ...validNearbyBase, bogusParam: 123 },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        center: { lat: 40.758, lon: -73.9855, bogus: 1 },
        radius: 10,
      },
      { ...validNearbyBase, returnColumns: dirtyArray },
      { ...validNearbyBase, coordColumns: dirtySet },
      { ...validNearbyBase, conditions: new Date() },
      new Date(),
      /locations/,
      new CustomGeoInput(),
      new Uint8Array([1, 2]),
      dirtyMap,
      JSON.parse(
        '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude","centerLat":40,"centerLon":-73,"radius":10}',
      ),
      { [Symbol("x")]: 1, ...validNearbyBase },
    ]) {
      expect(
        GeoNearbyValidationSchema.safeParse(badNearby).success,
        "GeoNearbyValidationSchema should reject invalid input",
      ).toBe(false);
      expectNoSymbolLeak(GeoNearbyValidationSchema, badNearby);
    }

    const ctorOwnNearby = Object.defineProperty(
      { ...validNearbyBase },
      "constructor",
      { value: 1, enumerable: true },
    );
    const protoOwnNearby = Object.defineProperty(
      { ...validNearbyBase },
      "prototype",
      { value: 1, enumerable: true },
    );
    const cyclicNearby: Record<string, unknown> = { ...validNearbyBase };
    cyclicNearby["conditions"] = cyclicNearby;
    const protoNearby = JSON.parse(
      '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude","centerLat":40,"centerLon":-73,"radius":10}',
    ) as unknown;
    const symNearby = { [Symbol("x")]: 1, ...validNearbyBase };

    for (const noLeakNearby of [
      null,
      undefined,
      "locations",
      123n,
      Symbol("top"),
      () => "locations",
      [],
      new Set(["locations"]),
      new URL("https://example.com"),
      new Error("boom"),
      new Int32Array([40, -74, 10]),
      Object.create(null),
      ctorOwnNearby,
      protoOwnNearby,
      cyclicNearby,
      { ...validNearbyBase, center: [41, -73.9855] },
      { ...validNearbyBase, center: sparseArr },
      { ...validNearbyBase, returnColumns: sparseArr },
      { ...validNearbyBase, coordColumns: sparseArr },
      { table: "locations", coordColumns: ["latitude"], centerLat: 40, centerLon: -74, radius: 10 },
      { ...validNearbyBase, table: "", tableName: "locations" },
      { ...validNearbyBase, latColumn: "   ", lat: "latitude" },
    ]) {
      expectNoSymbolLeak(GeoNearbyValidationSchema, noLeakNearby);
    }

    for (const noLeakCmNearby of [
      null,
      undefined,
      "locations",
      123n,
      Symbol("top"),
      () => "locations",
      new Date(),
      /locations/,
      new CustomGeoInput(),
      new URL("https://example.com"),
      new Error("boom"),
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      dirtyMap,
      protoNearby,
      symNearby,
      ctorOwnNearby,
      protoOwnNearby,
      cyclicNearby,
      Object.create(null),
      { ...validNearbyBase, center: dirtyTyped },
      { ...validNearbyBase, returnColumns: dirtyArray },
      { ...validNearbyBase, returnColumns: sparseArr },
      { ...validNearbyBase, coordColumns: dirtySet },
      { ...validNearbyBase, conditions: new Date() },
      { table: "locations", coordColumns: ["latitude"], centerLat: 40, centerLon: -74, radius: 10 },
    ]) {
      expectNoSymbolLeak(GeoNearbyCodeModeValidationSchema, noLeakCmNearby);
    }

    for (const regBadNearby of [
      { ...validNearbyBase, bogusParam: 1 },
      { ...validNearbyBase, returnColumns: dirtyArray },
      { ...validNearbyBase, returnColumns: sparseArr },
      { ...validNearbyBase, conditions: dirtyArray },
      protoNearby,
      ctorOwnNearby,
      protoOwnNearby,
    ]) {
      expectNoSymbolLeak(GeoNearbySchema, regBadNearby);
    }

    // Direct MCP preprocessing does not apply Code Mode table.latCol shifting
    const directMissingLon = preprocessGeoNearbyInput(
      {
        table: "aux.locations",
        latColumn: "latitude",
        centerLat: 40.758,
        centerLon: -73.9855,
        radius: 10,
      },
      false,
    );
    expect(
      GeoNearbyPostPreprocessSchema.safeParse(directMissingLon).success,
    ).toBe(false);

    // Direct MCP preprocessing does not unwrap nested lat1 wrapper objects
    const directNestedLat1 = preprocessGeoDistanceInput(
      {
        lat1: {
          lat1: 40.7128,
          lon1: -74.006,
          lat2: 34.0522,
          lon2: -118.2437,
        },
      },
      false,
    );
    expect(
      GeoDistancePostPreprocessSchema.safeParse(directNestedLat1).success,
    ).toBe(false);
  });
});

for (const backend of ["native", "wasm"] as const) {
  describe(`${backend} SQLite MCP E2E, isCodeMode gating, and Code Mode parity for geo distance and nearby`, () => {
    it("exposes strict MCP tools/list schemas, rejects unknown keys, and returns structured handler VALIDATION_ERROR payloads", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await seedGeoTables(adapter);
        const { client, close } = await createMcpPair(adapter);
        try {
          const listRes = await client.listTools();
          expect(listRes.tools.length).toBeGreaterThanOrEqual(4);
          for (const toolName of [
            "sqlite_geo_distance",
            "sqlite_geo_nearby",
            "sqlite_geo_bounding_box",
            "sqlite_geo_cluster",
          ]) {
            const tool = listRes.tools.find((t) => t.name === toolName);
            expect(tool, `${toolName} should be registered`).toBeDefined();
            expect(tool?.inputSchema.additionalProperties).toBe(false);
            expect(tool?.inputSchema.required).toBeUndefined();
          }

          const distTool = listRes.tools.find(
            (t) => t.name === "sqlite_geo_distance",
          );
          expect(Object.keys(distTool?.inputSchema.properties ?? {})).toEqual(
            expect.arrayContaining([
              "lat1",
              "from",
              "to",
              "points",
              "units",
            ]),
          );

          const nearbyTool = listRes.tools.find(
            (t) => t.name === "sqlite_geo_nearby",
          );
          expect(Object.keys(nearbyTool?.inputSchema.properties ?? {})).toEqual(
            expect.arrayContaining([
              "tableName",
              "center",
              "maxDistance",
              "selectColumns",
              "where",
            ]),
          );

          // Unknown keys rejected by MCP registration schema
          const distBogus = await client.callTool({
            name: "sqlite_geo_distance",
            arguments: {
              lat1: 40.7128,
              lon1: -74.006,
              lat2: 34.0522,
              lon2: -118.2437,
              unknownField: 123,
            },
          });
          expect(distBogus.isError).toBe(true);

          const nearbyBogus = await client.callTool({
            name: "sqlite_geo_nearby",
            arguments: {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              centerLat: 40.758,
              centerLon: -73.9855,
              radius: 10,
              unknownField: 123,
            },
          });
          expect(nearbyBogus.isError).toBe(true);

          // Out-of-range coordinate triggers applyErrorPatch (isError: true, VALIDATION_ERROR)
          const distOutOfRange = await client.callTool({
            name: "sqlite_geo_distance",
            arguments: { lat1: 91, lon1: 0, lat2: 0, lon2: 0 },
          });
          expect(distOutOfRange.isError).toBe(true);
          const distOutPayload = parseToolResponse(distOutOfRange);
          expect(distOutPayload["success"]).toBe(false);
          expect(distOutPayload["code"]).toBe("VALIDATION_ERROR");

          // Empty {} and malformed shorthand payloads reach handler and return recoverable: false
          const distEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {},
            }),
          );
          expect(distEmpty["success"]).toBe(false);
          expect(distEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(distEmpty["category"]).toBe("validation");
          expect(distEmpty["recoverable"]).toBe(false);

          const distBadPoint = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {
                point1: { lat: 40.7, lon: -74.0, bogus: 1 },
                point2: [34.0, -118.2],
              },
            }),
          );
          expect(distBadPoint["success"]).toBe(false);
          expect(distBadPoint["code"]).toBe("VALIDATION_ERROR");
          expect(distBadPoint["recoverable"]).toBe(false);
          expect(String(distBadPoint["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const distBadPoints = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {
                points: [40.7, -74.0, 34.0],
              },
            }),
          );
          expect(distBadPoints["success"]).toBe(false);
          expect(distBadPoints["code"]).toBe("VALIDATION_ERROR");
          expect(distBadPoints["recoverable"]).toBe(false);
          expect(String(distBadPoints["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const nearbyEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {},
            }),
          );
          expect(nearbyEmpty["success"]).toBe(false);
          expect(nearbyEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(nearbyEmpty["category"]).toBe("validation");
          expect(nearbyEmpty["recoverable"]).toBe(false);

          const nearbyBadCenter = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                center: { lat: 40.758, lon: -73.9855, bogus: 1 },
                radius: 10,
              },
            }),
          );
          expect(nearbyBadCenter["success"]).toBe(false);
          expect(nearbyBadCenter["code"]).toBe("VALIDATION_ERROR");
          expect(nearbyBadCenter["recoverable"]).toBe(false);
          expect(String(nearbyBadCenter["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const nearbyBadCoordCols = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations",
                coordColumns: ["latitude"],
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(nearbyBadCoordCols["success"]).toBe(false);
          expect(nearbyBadCoordCols["code"]).toBe("VALIDATION_ERROR");
          expect(nearbyBadCoordCols["recoverable"]).toBe(false);
          expect(String(nearbyBadCoordCols["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });

    it("executes MCP happy paths, aliases, edge cases, direct-MCP literal validation, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await seedGeoTables(adapter);
        const { client, close } = await createMcpPair(adapter);
        try {
          // 1. sqlite_geo_distance via MCP aliases and extreme coordinates
          const distFromTo = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {
                from: { lat: 40.7128, lon: -74.006 },
                to: [34.0522, -118.2437],
                units: "miles",
              },
            }),
          );
          expect(distFromTo["success"]).toBe(true);
          expect(distFromTo["unit"]).toBe("miles");
          expect(Number(distFromTo["distance"])).toBeCloseTo(2445.71, 2);

          const distAntimeridian = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: { lat1: 0, lon1: 180, lat2: 0, lon2: -180 },
            }),
          );
          expect(distAntimeridian["success"]).toBe(true);
          expect(distAntimeridian["distance"]).toBe(0);

          const distPolar = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: { lat1: 90, lon1: -135, lat2: 90, lon2: 45 },
            }),
          );
          expect(distPolar["success"]).toBe(true);
          expect(distPolar["distance"]).toBe(0);

          // 2. sqlite_geo_nearby via MCP aliases, dotted tables, and edge cases
          const nearbyAliased = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                tableName: "locations",
                latCol: "latitude",
                lonCol: "longitude",
                center: [40.758, -73.9855],
                maxDistance: 5,
                units: "km",
                selectColumns: ["name", "distance"],
                maxResults: 2,
                filter: { city: "New York" },
              },
            }),
          );
          expect(nearbyAliased["success"]).toBe(true);
          expect(nearbyAliased["rowCount"]).toBe(2);
          const firstRow = (nearbyAliased["results"] as Record<string, unknown>[])[0];
          expect(firstRow).toEqual({ name: "Times Square", distance: 0 });

          const nearbyAntimeridian = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "main.dot.geo",
                latColumn: "lat",
                lonColumn: "lon",
                centerLat: 0,
                centerLon: -180,
                radius: 0,
                returnColumns: ["*", "rowid"],
              },
            }),
          );
          expect(nearbyAntimeridian["success"]).toBe(true);
          expect(nearbyAntimeridian["rowCount"]).toBe(2);

          const nearbyEmptyTbl = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "empty.geo",
                latColumn: "lat",
                lonColumn: "lon",
                centerLat: 0,
                centerLon: 0,
                radius: 1000,
              },
            }),
          );
          expect(nearbyEmptyTbl["success"]).toBe(true);
          expect(nearbyEmptyTbl["rowCount"]).toBe(0);

          // Domain errors over MCP
          const wrRowidErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "wr_geo",
                latColumn: "lat",
                lonColumn: "lon",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
                returnColumns: ["rowid"],
              },
            }),
          );
          expect(wrRowidErr["success"]).toBe(false);
          expect(wrRowidErr["code"]).toBe("COLUMN_NOT_FOUND");

          const unsafeWhereErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
                whereClause: "1=1; DROP TABLE locations",
              },
            }),
          );
          expect(unsafeWhereErr["success"]).toBe(false);
          expect(unsafeWhereErr["code"]).toBe("UNSAFE_WHERE_CLAUSE");

          // Direct MCP must NOT apply Code Mode swapped (table, schema) heuristics
          const directSwappedTblSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations.main",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(directSwappedTblSchema["success"]).toBe(false);
          expect(directSwappedTblSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directSwappedLatColSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations.latitude",
                latColumn: "main",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(directSwappedLatColSchema["success"]).toBe(false);
          expect(directSwappedLatColSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directMissingLon = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "aux.locations",
                latColumn: "latitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(directMissingLon["success"]).toBe(false);
          expect(directMissingLon["code"]).toBe("VALIDATION_ERROR");

          // Direct MCP must reject blank unit/limit, unit synonyms, numeric strings, swapped (table, schema), and omitted table
          const directDistBlankUnit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {
                lat1: 40.7128,
                lon1: -74.006,
                lat2: 34.0522,
                lon2: -118.2437,
                unit: "",
              },
            }),
          );
          expect(directDistBlankUnit["success"]).toBe(false);
          expect(directDistBlankUnit["code"]).toBe("VALIDATION_ERROR");

          const directDistSynonymUnit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_distance",
              arguments: {
                lat1: 40.7128,
                lon1: -74.006,
                lat2: 34.0522,
                lon2: -118.2437,
                unit: "m",
              },
            }),
          );
          expect(directDistSynonymUnit["success"]).toBe(false);
          expect(directDistSynonymUnit["code"]).toBe("VALIDATION_ERROR");

          const directNearbyBlankLimit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
                limit: "",
              },
            }),
          );
          expect(directNearbyBlankLimit["success"]).toBe(false);
          expect(directNearbyBlankLimit["code"]).toBe("VALIDATION_ERROR");

          const directNearbyBlankUnit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
                unit: "",
              },
            }),
          );
          expect(directNearbyBlankUnit["success"]).toBe(false);
          expect(directNearbyBlankUnit["code"]).toBe("VALIDATION_ERROR");

          const directNearbySwappedParamSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                table: "main",
                schema: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(directNearbySwappedParamSchema["success"]).toBe(false);
          expect(directNearbySwappedParamSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directNearbyOmittedTable = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_nearby",
              arguments: {
                latColumn: "locations.latitude",
                lonColumn: "longitude",
                centerLat: 40.758,
                centerLon: -73.9855,
                radius: 10,
              },
            }),
          );
          expect(directNearbyOmittedTable["success"]).toBe(false);
          expect(directNearbyOmittedTable["code"]).toBe("VALIDATION_ERROR");

          // 3. Direct handler hardening checks (Symbol, __proto__, non-plain Date)
          const toolDefs = adapter.getToolDefinitions();
          const distHandler = toolDefs.find(
            (t) => t.name === "sqlite_geo_distance",
          )?.handler;
          const nearbyHandler = toolDefs.find(
            (t) => t.name === "sqlite_geo_nearby",
          )?.handler;
          expect(distHandler).toBeDefined();
          expect(nearbyHandler).toBeDefined();

          const ctx = {
            timestamp: new Date(),
            requestId: "geo-part1-req",
            scopes: ["read"],
          } as never;

          const cyclicRaw: Record<string, unknown> = {
            lat1: 40,
            lon1: -74,
            lat2: 34,
            lon2: -118,
            table: "locations",
            latColumn: "latitude",
            lonColumn: "longitude",
            centerLat: 40,
            centerLon: -74,
            radius: 10,
          };
          cyclicRaw["point1"] = cyclicRaw;
          cyclicRaw["conditions"] = cyclicRaw;

          for (const badRaw of [
            null,
            undefined,
            new Date(),
            new URL("https://example.com"),
            Object.create(null),
            cyclicRaw,
            {
              [Symbol("k")]: 1,
              lat1: 40,
              lon1: -74,
              lat2: 34,
              lon2: -118,
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              centerLat: 40,
              centerLon: -74,
              radius: 10,
            },
            JSON.parse(
              '{"__proto__":{"polluted":true},"lat1":40,"lon1":-74,"lat2":34,"lon2":-118,"table":"locations","latColumn":"latitude","lonColumn":"longitude","centerLat":40,"centerLon":-74,"radius":10}',
            ),
            Object.defineProperty(
              {
                lat1: 40,
                lon1: -74,
                lat2: 34,
                lon2: -118,
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                centerLat: 40,
                centerLon: -74,
                radius: 10,
              },
              "constructor",
              { value: 1, enumerable: true },
            ),
          ]) {
            const dErr = (await distHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(dErr["success"]).toBe(false);
            expect(dErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(dErr["error"] ?? "")).not.toMatch(/received symbol/i);

            const nErr = (await nearbyHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(nErr["success"]).toBe(false);
            expect(nErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(nErr["error"] ?? "")).not.toMatch(/received symbol/i);
          }

          // 4. Code Mode parity (isCodeMode === true keeps positional/swapped/unit-synonym resolution)
          const api = createSqliteApi(toolDefs, ctx);
          const dirtySetSingle = new Set([
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              centerLat: 40.758,
              centerLon: -73.9855,
              radius: 10,
            },
          ]);
          Object.defineProperty(dirtySetSingle, "extra", {
            value: 1,
            enumerable: true,
          });
          const dirtyDistArr: unknown[] = [40.7128, -74.006];
          Object.defineProperty(dirtyDistArr, "extra", {
            value: 1,
            enumerable: true,
          });
          const dirtySymMap = new Map<unknown, unknown>([
            [Symbol("k"), 1],
            ["lat", 34.0522],
            ["lon", -118.2437],
          ]);

          for (const badCmArg of [
            new Date(),
            new URL("https://example.com"),
            cyclicRaw,
            {
              [Symbol("k")]: 1,
              lat1: 40,
              lon1: -74,
              lat2: 34,
              lon2: -118,
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              centerLat: 40,
              centerLon: -74,
              radius: 10,
            },
            dirtySymMap,
          ]) {
            const cmDistErr = (await api.geo.distance(badCmArg)) as Record<
              string,
              unknown
            >;
            expect(cmDistErr["success"]).toBe(false);
            expect(cmDistErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(cmDistErr["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );

            const cmNearbyErr = (await api.geo.nearby(badCmArg)) as Record<
              string,
              unknown
            >;
            expect(cmNearbyErr["success"]).toBe(false);
            expect(cmNearbyErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(cmNearbyErr["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
          }

          const cmDirtySetNearbyErr = (await api.geo.nearby(
            dirtySetSingle,
          )) as Record<string, unknown>;
          expect(cmDirtySetNearbyErr["success"]).toBe(false);
          expect(cmDirtySetNearbyErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmDirtySetNearbyErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const cmDirtyMultiDistErr = (await api.geo.distance(
            { lat: 40.7128, lon: -74.006 },
            dirtySymMap,
          )) as Record<string, unknown>;
          expect(cmDirtyMultiDistErr["success"]).toBe(false);
          expect(cmDirtyMultiDistErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmDirtyMultiDistErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const cmDirtyArrMultiDistErr = (await api.geo.distance(
            dirtyDistArr,
            [34.0522, -118.2437],
          )) as Record<string, unknown>;
          expect(cmDirtyArrMultiDistErr["success"]).toBe(false);
          expect(cmDirtyArrMultiDistErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmDirtyArrMultiDistErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
          const cmDist = (await api.geo.distance(
            { lat: 40.7128, lon: -74.006 },
            { lat: 34.0522, lon: -118.2437 },
            "miles",
          )) as Record<string, unknown>;
          expect(cmDist["success"]).toBe(true);
          expect(cmDist["unit"]).toBe("miles");
          expect(Number(cmDist["distance"])).toBeCloseTo(2445.71, 2);

          const cmDistSynonym = (await api.geo.distance({
            lat1: "40.7128",
            lon1: -74.006,
            lat2: 34.0522,
            lon2: -118.2437,
            unit: "m",
          })) as Record<string, unknown>;
          expect(cmDistSynonym["success"]).toBe(true);
          expect(cmDistSynonym["unit"]).toBe("meters");

          const cmNearbySwapped = (await api.geo.nearby(
            "locations.latitude",
            "main",
            "longitude",
            40.758,
            -73.9855,
            10,
          )) as Record<string, unknown>;
          expect(cmNearbySwapped["success"]).toBe(true);
          expect(Number(cmNearbySwapped["rowCount"])).toBeGreaterThan(0);

          const cmNearbySwappedObj = (await api.geo.nearby({
            table: "main",
            schema: "locations",
            latColumn: "latitude",
            lonColumn: "longitude",
            centerLat: 40.758,
            centerLon: -73.9855,
            radius: 10,
          })) as Record<string, unknown>;
          expect(cmNearbySwappedObj["success"]).toBe(true);
          expect(Number(cmNearbySwappedObj["rowCount"])).toBeGreaterThan(0);

          const cmNearbyCond = (await api.geo.nearby(
            "locations",
            "latitude",
            "longitude",
            40.758,
            -73.9855,
            10,
            { size: "large", unit: "B2" },
          )) as Record<string, unknown>;
          expect(cmNearbyCond["success"]).toBe(true);
          expect(cmNearbyCond["rowCount"]).toBe(2);
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });
  });
}
