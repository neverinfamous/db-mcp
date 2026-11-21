/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_geo_bounding_box` and `sqlite_geo_cluster`
 * across both Native and WASM SQLite adapters.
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
  GeoBoundingBoxCodeModeValidationSchema,
  GeoBoundingBoxDirectPostPreprocessSchema,
  GeoBoundingBoxPostPreprocessSchema,
  GeoBoundingBoxSchema,
  GeoBoundingBoxValidationSchema,
  GeoClusterCodeModeValidationSchema,
  GeoClusterDirectPostPreprocessSchema,
  GeoClusterPostPreprocessSchema,
  GeoClusterSchema,
  GeoClusterValidationSchema,
  preprocessGeoBoundingBoxDirectInput,
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterDirectInput,
  preprocessGeoClusterInput,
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

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-geo-part2-native-"),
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
    name: "db-mcp-geo-part2-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part2-test-client",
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
      ('Times Square', 'New York', 'landmark', 'large', 'B2', 40.7580, -73.9855),
      ('Central Park', 'New York', 'park', 'large', 'B2', 40.7829, -73.9654),
      ('Statue of Liberty', 'New York', 'landmark', 'small', 'A1', 40.6892, -74.0445),
      ('Eiffel Tower', 'Paris', 'landmark', 'large', 'B2', 48.8584, 2.2945),
      ('Tokyo Tower', 'Tokyo', 'landmark', 'small', 'A1', 35.6586, 139.7454),
      ('Golden Gate', 'San Francisco', 'landmark', 'large', 'B2', 37.8199, -122.4783)
  `);
  await adapter.executeWriteQuery(
    'CREATE TABLE "dot.geo" (id INTEGER PRIMARY KEY, label TEXT, lat REAL, lon REAL)',
  );
  await adapter.executeWriteQuery(
    `INSERT INTO "dot.geo" (label, lat, lon) VALUES ('Antimeridian East', 10.0, 179.95), ('Antimeridian West', 10.0, -179.95)`,
  );
  await adapter.executeWriteQuery(
    'CREATE TABLE "empty.geo" (id INTEGER PRIMARY KEY, lat REAL, lon REAL)',
  );
}

afterEach(() => {
  clearToolScopes();
});

describe("sqlite_geo_bounding_box and sqlite_geo_cluster dual schemas", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(GeoBoundingBoxSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoBoundingBoxDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(GeoBoundingBoxPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoClusterSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoClusterDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoClusterPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const bboxJson = z.toJSONSchema(GeoBoundingBoxSchema, { io: "input" });
    expect(bboxJson.additionalProperties).toBe(false);
    expect(bboxJson.required).toBeUndefined();
    const bboxProps = bboxJson.properties ?? {};
    expect(Object.keys(bboxProps)).toEqual(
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
        "minLat",
        "south",
        "maxLat",
        "north",
        "minLon",
        "west",
        "maxLon",
        "east",
        "bounds",
        "bbox",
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
    for (const [key, prop] of Object.entries(bboxProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const clusterJson = z.toJSONSchema(GeoClusterSchema, { io: "input" });
    expect(clusterJson.additionalProperties).toBe(false);
    expect(clusterJson.required).toBeUndefined();
    const clusterProps = clusterJson.properties ?? {};
    expect(Object.keys(clusterProps)).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "rel",
        "schema",
        "latColumn",
        "lonColumn",
        "coordColumns",
        "gridSize",
        "cellSize",
        "grid",
        "size",
        "resolution",
        "step",
        "degrees",
        "limit",
        "maxClusters",
        "conditions",
        "whereClause",
        "where",
      ]),
    );
    for (const [key, prop] of Object.entries(clusterProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const bboxPostJson = z.toJSONSchema(GeoBoundingBoxPostPreprocessSchema, {
      io: "input",
    });
    expect(bboxPostJson.additionalProperties).toBe(false);
    expect(Object.keys(bboxPostJson.properties ?? {}).sort()).toEqual([
      "conditions",
      "latColumn",
      "limit",
      "lonColumn",
      "maxLat",
      "maxLon",
      "minLat",
      "minLon",
      "returnColumns",
      "table",
      "whereClause",
    ]);
    expect(bboxPostJson.required).toEqual([
      "table",
      "latColumn",
      "lonColumn",
      "minLat",
      "maxLat",
      "minLon",
      "maxLon",
    ]);

    const clusterPostJson = z.toJSONSchema(GeoClusterPostPreprocessSchema, {
      io: "input",
    });
    expect(clusterPostJson.additionalProperties).toBe(false);
    expect(Object.keys(clusterPostJson.properties ?? {}).sort()).toEqual([
      "conditions",
      "gridSize",
      "latColumn",
      "limit",
      "lonColumn",
      "table",
      "whereClause",
    ]);
    expect(clusterPostJson.required).toEqual([
      "table",
      "latColumn",
      "lonColumn",
    ]);

    const bboxDirectPostJson = z.toJSONSchema(
      GeoBoundingBoxDirectPostPreprocessSchema,
      { io: "input" },
    );
    expect(bboxDirectPostJson.additionalProperties).toBe(false);
    expect(Object.keys(bboxDirectPostJson.properties ?? {}).sort()).toEqual([
      "conditions",
      "latColumn",
      "limit",
      "lonColumn",
      "maxLat",
      "maxLon",
      "minLat",
      "minLon",
      "returnColumns",
      "schema",
      "table",
      "whereClause",
    ]);

    const clusterDirectPostJson = z.toJSONSchema(
      GeoClusterDirectPostPreprocessSchema,
      { io: "input" },
    );
    expect(clusterDirectPostJson.additionalProperties).toBe(false);
    expect(
      Object.keys(clusterDirectPostJson.properties ?? {}).sort(),
    ).toEqual([
      "conditions",
      "gridSize",
      "latColumn",
      "limit",
      "lonColumn",
      "schema",
      "table",
      "whereClause",
    ]);
  });

  it("validates Direct MCP literally while keeping Code Mode coercions, tuples, Sets, Maps, and wrappers behind CodeModeValidationSchemas", () => {
    const directBboxSamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        south: 40,
        north: 41,
        west: -75,
        east: -73,
        maxResults: 10,
        selectColumns: ["id", "name"],
        where: "WHERE type = 'landmark'",
      },
      {
        table: "locations",
        schema: "main",
        coordColumns: ["latitude", "longitude"],
        bounds: [40, 41, -75, -73],
        returnColumns: ["name"],
        filter: { type: "landmark" },
      },
      {
        rel: "locations",
        lat: "latitude",
        lng: "longitude",
        bbox: [
          [40, -75],
          [41, -73],
        ],
        topK: 5,
      },
      {
        table: "locations",
        tableName: "   ",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [
          { lat: 40, lon: -75 },
          { latitude: 41, lng: -73 },
        ],
        limit: null,
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        boundingBox: { south: 40, north: 41, west: -75, east: -73 },
      },
    ];

    for (const sample of directBboxSamples) {
      const regParsed = GeoBoundingBoxSchema.parse(sample);
      const first = GeoBoundingBoxValidationSchema.parse(regParsed);
      const second = GeoBoundingBoxValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(GeoBoundingBoxSchema.parse(first)).toEqual(first);
      expect(first.minLat).toBe(40);
      expect(first.maxLat).toBe(41);
      expect(first.minLon).toBe(-75);
      expect(first.maxLon).toBe(-73);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
    }

    const negZeroBbox = GeoBoundingBoxValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      minLat: -0,
      maxLat: 1,
      minLon: -0,
      maxLon: 1,
      limit: -0,
    });
    expect(Object.is(negZeroBbox.minLat, -0)).toBe(false);
    expect(Object.is(negZeroBbox.minLon, -0)).toBe(false);
    expect(Object.is(negZeroBbox.limit, -0)).toBe(false);

    const negZeroBboxWithBounds = GeoBoundingBoxValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      minLat: -0,
      maxLat: 1,
      minLon: -0,
      maxLon: 1,
      bounds: [0, 1, 0, 1],
    });
    expect(Object.is(negZeroBboxWithBounds.minLat, -0)).toBe(false);
    expect(Object.is(negZeroBboxWithBounds.minLon, -0)).toBe(false);

    const directClusterSamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        cellSize: 0.25,
        maxClusters: 15,
        where: "WHERE id > 0",
      },
      {
        table: "locations",
        schema: "main",
        coordColumns: ["latitude", "longitude"],
        degrees: 0.5,
        condition: { type: "landmark" },
      },
      {
        rel: "locations",
        lat: "latitude",
        lng: "longitude",
        gridSize: null,
        limit: null,
      },
    ];

    for (const sample of directClusterSamples) {
      const regParsed = GeoClusterSchema.parse(sample);
      const first = GeoClusterValidationSchema.parse(regParsed);
      const second = GeoClusterValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(GeoClusterSchema.parse(first)).toEqual(first);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
    }

    const defaultedDirectCluster = GeoClusterValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      gridSize: null,
      limit: null,
    });
    expect(defaultedDirectCluster.gridSize).toBe(0.1);
    expect(defaultedDirectCluster.limit).toBe(100);

    const blankLatAlias = GeoBoundingBoxValidationSchema.parse({
      table: "locations",
      lat: "   ",
      lon: "longitude",
      minLat: 40,
      maxLat: 41,
      minLon: -75,
      maxLon: -73,
    });
    expect(blankLatAlias.latColumn).toBe("   ");

    // Direct MCP rejects Code Mode containers, string coercions, CSV/JSON lists, blank overrides, wrappers, and omitted table
    for (const cmOnlyBbox of [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        south: "40",
        north: 41,
        west: -75,
        east: -73,
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        limit: "",
      },
      {
        table: "locations",
        schema: "",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      {
        table: ["main", "locations"],
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      {
        table: "locations",
        coordColumns: new Set(["latitude", "longitude"]),
        bounds: [40, 41, -75, -73],
      },
      {
        table: "locations",
        coordColumns: "latitude, longitude",
        bounds: [40, 41, -75, -73],
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: new Float64Array([40, 41, -75, -73]),
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: new Set([40, 41, -75, -73]),
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: "40, 41, -75, -73",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: '{"south":40,"north":41,"west":-75,"east":-73}',
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [40, 41, -75, -73],
        minLat: 39,
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: {},
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: { minLat: 40, south: 41, maxLat: 41, minLon: -75, maxLon: -73 },
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [{ lat: 40, lon: -75, bogus: 1 }, [41, -73]],
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        returnColumns: "id, name",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        returnColumns: '["id", "name"]',
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        returnColumns: new Set(["name"]),
      },
      {
        latColumn: "main.locations.latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      {
        table: {
          tbl: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          minLat: 40,
          maxLat: 41,
          minLon: -75,
          maxLon: -73,
        },
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        whereClause: { city: "New York" },
      },
      new Map<string, unknown>([
        ["rel", "locations"],
        ["lat", "latitude"],
        ["lng", "longitude"],
        ["minLat", 40],
        ["maxLat", 41],
        ["minLon", -75],
        ["maxLon", -73],
      ]),
    ]) {
      expect(GeoBoundingBoxValidationSchema.safeParse(cmOnlyBbox).success).toBe(
        false,
      );
    }
    expect(
      GeoBoundingBoxSchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        south: "40",
        north: 41,
        west: -75,
        east: -73,
      }).success,
    ).toBe(false);
    expect(
      GeoBoundingBoxSchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        limit: "",
      }).success,
    ).toBe(false);
    expect(
      GeoBoundingBoxSchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
        returnColumns: "id, name",
      }).success,
    ).toBe(false);

    for (const cmOnlyCluster of [
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        cellSize: "0.25",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        gridSize: "",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        limit: "",
      },
      {
        table: "locations",
        schema: "",
        latColumn: "latitude",
        lonColumn: "longitude",
      },
      {
        table: ["main", "locations"],
        latColumn: "latitude",
        lonColumn: "longitude",
      },
      {
        table: "locations",
        coordinates: "latitude, longitude",
      },
      {
        table: "locations",
        coordColumns: new Set(["latitude", "longitude"]),
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        degrees: new Float64Array([0.5]),
      },
      {
        latColumn: "locations.latitude",
        lonColumn: "longitude",
      },
      {
        table: {
          tbl: "locations",
          latColumn: "latitude",
          lonColumn: "longitude",
        },
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        whereClause: { city: "New York" },
      },
      new Map<string, unknown>([
        ["rel", "locations"],
        ["lat", "latitude"],
        ["lng", "longitude"],
      ]),
    ]) {
      expect(GeoClusterValidationSchema.safeParse(cmOnlyCluster).success).toBe(
        false,
      );
    }
    expect(
      GeoClusterSchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        gridSize: "",
      }).success,
    ).toBe(false);
    expect(
      GeoClusterSchema.safeParse({
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        cellSize: "0.25",
      }).success,
    ).toBe(false);
    expect(
      GeoClusterSchema.safeParse({
        table: "locations",
        coordinates: "latitude, longitude",
      }).success,
    ).toBe(false);

    // Direct preprocessors fold schema literally without swapping main/temp
    expect(
      preprocessGeoBoundingBoxDirectInput({
        table: "main",
        schema: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      }),
    ).toMatchObject({ table: "locations.main" });
    expect(
      preprocessGeoClusterDirectInput({
        table: "main",
        schema: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
      }),
    ).toMatchObject({ table: "locations.main" });

    // Code Mode schemas retain flexible coercions, tuples, Sets, Maps, null/blank fallbacks, and idempotency
    const bboxSamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        south: "40",
        north: "41",
        west: -75,
        east: -73,
        maxResults: "10",
        selectColumns: "id, name",
        where: "WHERE type = 'landmark'",
      },
      {
        table: ["main", "locations"],
        coordColumns: new Set(["latitude", "longitude"]),
        bounds: new Float64Array([40, 41, -75, -73]),
        returnColumns: new Set(["name"]),
        filter: { type: "landmark" },
      },
      new Map<string, unknown>([
        ["rel", "locations"],
        ["lat", ["latitude"]],
        ["lng", ["longitude"]],
        ["bbox", [[40, -75], [41, -73]]],
        ["topK", 5],
      ]),
      {
        latColumn: "main.locations.latitude",
        lonColumn: "longitude",
        bounds: [{ lat: 40, lon: -75 }, { latitude: 41, lng: -73 }],
        limit: null,
      },
      {
        table: {
          tbl: "locations",
          coord_columns: '["latitude", "longitude"]',
          boundingBox: '{"south":40,"north":41,"west":-75,"east":-73}',
          limit: "",
          maxRows: "7",
        },
      },
    ];

    for (const sample of bboxSamples) {
      const first = GeoBoundingBoxCodeModeValidationSchema.parse(sample);
      const second = GeoBoundingBoxCodeModeValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(first.minLat).toBe(40);
      expect(first.maxLat).toBe(41);
      expect(first.minLon).toBe(-75);
      expect(first.maxLon).toBe(-73);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
    }

    const clusterSamples: unknown[] = [
      {
        tableName: "locations",
        latCol: "latitude",
        lonCol: "longitude",
        cellSize: "0.25",
        maxClusters: "15",
        where: "WHERE id > 0",
      },
      {
        table: new Set(["main", "locations"]),
        coordinates: "latitude, longitude",
        degrees: new Float64Array([0.5]),
        condition: { type: "landmark" },
      },
      new Map<string, unknown>([
        ["rel", "locations"],
        ["lat", "latitude"],
        ["lng", "longitude"],
        ["gridSize", null],
        ["limit", null],
      ]),
      {
        latColumn: "locations.latitude",
        lonColumn: "longitude",
      },
    ];

    for (const sample of clusterSamples) {
      const first = GeoClusterCodeModeValidationSchema.parse(sample);
      const second = GeoClusterCodeModeValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
    }

    const defaultedCluster = GeoClusterCodeModeValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      gridSize: null,
      limit: null,
    });
    expect(defaultedCluster.gridSize).toBe(0.1);
    expect(defaultedCluster.limit).toBe(100);
  });

  it("rejects disallowed non-plain objects, dirty containers, Symbol keys, __proto__, and invalid bounds/gridSize", () => {
    class CustomGeoInput {
      table = "locations";
    }
    const dirtyArray: unknown[] = ["id", "name"];
    Object.defineProperty(dirtyArray, "extra", { value: 1, enumerable: true });

    const dirtySet = new Set(["latitude", "longitude"]);
    Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });

    const dirtyMap = new Map<string, unknown>([
      ["table", "locations"],
      ["latColumn", "latitude"],
      ["lonColumn", "longitude"],
    ]);
    Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });

    const dirtyTyped = new Float64Array([40, 41, -75, -73]);
    Object.defineProperty(dirtyTyped, "extra", { value: 1, enumerable: true });

    const protoBbox: unknown = JSON.parse(
      '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude","minLat":40,"maxLat":41,"minLon":-75,"maxLon":-73}',
    );
    const symBbox = {
      [Symbol("x")]: 1,
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      minLat: 40,
      maxLat: 41,
      minLon: -75,
      maxLon: -73,
    };

    const validBboxBase = {
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      minLat: 40,
      maxLat: 41,
      minLon: -75,
      maxLon: -73,
    };

    for (const badBbox of [
      {},
      { ...validBboxBase, minLat: 41, maxLat: 40 },
      { ...validBboxBase, minLat: -91 },
      { ...validBboxBase, maxLat: 91 },
      { ...validBboxBase, minLon: -181 },
      { ...validBboxBase, maxLon: 181 },
      { ...validBboxBase, minLat: "0x10" },
      { ...validBboxBase, limit: "" },
      { ...validBboxBase, limit: "   " },
      { ...validBboxBase, limit: 1.5 },
      { ...validBboxBase, limit: -1 },
      { ...validBboxBase, bogusParam: 123 },
      { ...validBboxBase, gridSize: 0.1 },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [41, 40, -75, -73],
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: { minLat: 40, maxLat: 41, minLon: -75, maxLon: -73, bogus: 1 },
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: dirtyTyped,
      },
      { ...validBboxBase, returnColumns: dirtyArray },
      { ...validBboxBase, coordColumns: dirtySet },
      new Date(),
      /locations/,
      new CustomGeoInput(),
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      dirtyMap,
      protoBbox,
      symBbox,
    ]) {
      expect(
        GeoBoundingBoxValidationSchema.safeParse(badBbox).success,
        "GeoBoundingBoxValidationSchema should reject invalid input",
      ).toBe(false);
      expectNoSymbolLeak(GeoBoundingBoxValidationSchema, badBbox);
    }

    const sparseArr: unknown[] = [];
    sparseArr[1] = "name";
    const ctorOwnObj = Object.defineProperty(
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
      },
      "constructor",
      { value: 1, enumerable: true },
    );
    const prototypeOwnObj = Object.defineProperty(
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
      },
      "prototype",
      { value: 1, enumerable: true },
    );
    const cyclicBbox: Record<string, unknown> = {
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      minLat: 40,
      maxLat: 41,
      minLon: -75,
      maxLon: -73,
    };
    cyclicBbox["bounds"] = cyclicBbox;

    for (const noLeakBbox of [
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
      new Int32Array([40, 41, -75, -73]),
      Object.create(null),
      ctorOwnObj,
      prototypeOwnObj,
      cyclicBbox,
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: "40, 41, -75, -73",
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [40, 41, -75],
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: {},
      },
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: [40, 41, -75, -73],
        minLat: 39,
      },
      {
        table: "locations",
        coordColumns: ["latitude"],
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      {
        table: "locations",
        coordColumns: ["latitude", "longitude"],
        latColumn: "other",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      { ...validBboxBase, returnColumns: sparseArr },
      { ...validBboxBase, bounds: sparseArr },
      { ...validBboxBase, table: "", tableName: "locations" },
      { ...validBboxBase, latColumn: "   ", lat: "latitude" },
    ]) {
      expectNoSymbolLeak(GeoBoundingBoxValidationSchema, noLeakBbox);
    }

    for (const noLeakCmBbox of [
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
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      dirtyMap,
      protoBbox,
      symBbox,
      ctorOwnObj,
      prototypeOwnObj,
      cyclicBbox,
      Object.create(null),
      {
        table: "locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        bounds: dirtyTyped,
      },
      { ...validBboxBase, returnColumns: dirtyArray },
      { ...validBboxBase, returnColumns: sparseArr },
      { ...validBboxBase, coordColumns: dirtySet },
      {
        table: "locations",
        coordColumns: ["latitude"],
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
    ]) {
      expectNoSymbolLeak(GeoBoundingBoxCodeModeValidationSchema, noLeakCmBbox);
    }

    for (const regBadBbox of [
      { ...validBboxBase, bogusParam: 1 },
      { ...validBboxBase, returnColumns: dirtyArray },
      { ...validBboxBase, returnColumns: sparseArr },
      { ...validBboxBase, conditions: dirtyArray },
      protoBbox,
      ctorOwnObj,
      prototypeOwnObj,
    ]) {
      expectNoSymbolLeak(GeoBoundingBoxSchema, regBadBbox);
    }

    const validClusterBase = {
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
    };

    for (const badCluster of [
      {},
      { ...validClusterBase, gridSize: 0 },
      { ...validClusterBase, gridSize: -0.5 },
      { ...validClusterBase, gridSize: 361 },
      { ...validClusterBase, gridSize: "" },
      { ...validClusterBase, gridSize: "abc" },
      { ...validClusterBase, limit: -1 },
      { ...validClusterBase, limit: 2.5 },
      { ...validClusterBase, limit: "" },
      { ...validClusterBase, bogusParam: 123 },
      { ...validClusterBase, minLat: 40 },
      { ...validClusterBase, coordColumns: dirtySet },
      { ...validClusterBase, conditions: new Date() },
      new Date(),
      /locations/,
      new CustomGeoInput(),
      new Uint8Array([1, 2]),
      dirtyMap,
      JSON.parse(
        '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude"}',
      ),
      { [Symbol("x")]: 1, ...validClusterBase },
    ]) {
      expect(
        GeoClusterValidationSchema.safeParse(badCluster).success,
        "GeoClusterValidationSchema should reject invalid input",
      ).toBe(false);
      expectNoSymbolLeak(GeoClusterValidationSchema, badCluster);
    }

    const cyclicCluster: Record<string, unknown> = {
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
    };
    cyclicCluster["conditions"] = cyclicCluster;

    for (const noLeakCluster of [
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
      new Int32Array([1, 2]),
      Object.create(null),
      ctorOwnObj,
      prototypeOwnObj,
      cyclicCluster,
      { table: "locations", coordColumns: ["latitude"] },
      { ...validClusterBase, coordColumns: sparseArr },
      { ...validClusterBase, table: "", tableName: "locations" },
      { ...validClusterBase, latColumn: "   ", lat: "latitude" },
    ]) {
      expectNoSymbolLeak(GeoClusterValidationSchema, noLeakCluster);
    }

    for (const noLeakCmCluster of [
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
      new Uint8Array([1, 2]),
      dirtyMap,
      ctorOwnObj,
      prototypeOwnObj,
      cyclicCluster,
      Object.create(null),
      { ...validClusterBase, coordColumns: dirtySet },
      { ...validClusterBase, conditions: new Date() },
      { table: "locations", coordColumns: ["latitude"] },
    ]) {
      expectNoSymbolLeak(
        GeoClusterCodeModeValidationSchema,
        noLeakCmCluster,
      );
    }

    for (const regBadCluster of [
      { ...validClusterBase, bogusParam: 1 },
      { ...validClusterBase, conditions: dirtyArray },
      ctorOwnObj,
      prototypeOwnObj,
    ]) {
      expectNoSymbolLeak(GeoClusterSchema, regBadCluster);
    }

    // Direct MCP preprocessing does not apply Code Mode table.latCol shifting
    const directBboxMissingLon = preprocessGeoBoundingBoxInput(
      {
        table: "aux.locations",
        latColumn: "latitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      false,
    );
    expect(
      GeoBoundingBoxPostPreprocessSchema.safeParse(directBboxMissingLon)
        .success,
    ).toBe(false);

    const directClusterMissingLon = preprocessGeoClusterInput(
      {
        table: "aux.locations",
        latColumn: "latitude",
      },
      false,
    );
    expect(
      GeoClusterPostPreprocessSchema.safeParse(directClusterMissingLon).success,
    ).toBe(false);

    // Code Mode preprocessing preserves table.latCol shifting
    const cmBboxShifted = preprocessGeoBoundingBoxInput(
      {
        table: "locations.latitude",
        latColumn: "longitude",
        minLat: 40,
        maxLat: 41,
        minLon: -75,
        maxLon: -73,
      },
      true,
    );
    expect(
      GeoBoundingBoxPostPreprocessSchema.safeParse(cmBboxShifted).success,
    ).toBe(true);

    const cmClusterShifted = preprocessGeoClusterInput(
      {
        table: "locations.latitude",
        latColumn: "longitude",
      },
      true,
    );
    expect(
      GeoClusterPostPreprocessSchema.safeParse(cmClusterShifted).success,
    ).toBe(true);
  });
});

for (const backend of ["native", "wasm"] as const) {
  describe(`${backend} SQLite MCP E2E and Code Mode parity for geo bounding box and cluster`, () => {
    it("exposes strict MCP tools/list schemas, rejects unknown keys, and returns full handler VALIDATION_ERROR payloads", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await seedGeoTables(adapter);
        const { client, close } = await createMcpPair(adapter);
        try {
          const listRes = await client.listTools();
          const bboxTool = listRes.tools.find(
            (t) => t.name === "sqlite_geo_bounding_box",
          );
          const clusterTool = listRes.tools.find(
            (t) => t.name === "sqlite_geo_cluster",
          );

          expect(bboxTool).toBeDefined();
          expect(bboxTool?.inputSchema.additionalProperties).toBe(false);
          expect(bboxTool?.inputSchema.required).toBeUndefined();
          expect(Object.keys(bboxTool?.inputSchema.properties ?? {})).toEqual(
            expect.arrayContaining(["tableName", "south", "bounds", "where"]),
          );

          expect(clusterTool).toBeDefined();
          expect(clusterTool?.inputSchema.additionalProperties).toBe(false);
          expect(clusterTool?.inputSchema.required).toBeUndefined();
          expect(
            Object.keys(clusterTool?.inputSchema.properties ?? {}),
          ).toEqual(
            expect.arrayContaining([
              "tableName",
              "cellSize",
              "maxClusters",
              "where",
            ]),
          );

          // Unknown keys rejected by MCP registration schema
          const bboxBogus = await client.callTool({
            name: "sqlite_geo_bounding_box",
            arguments: {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              minLat: 40,
              maxLat: 41,
              minLon: -75,
              maxLon: -73,
              unknownField: 123,
            },
          });
          expect(bboxBogus.isError).toBe(true);

          const clusterBogus = await client.callTool({
            name: "sqlite_geo_cluster",
            arguments: {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              unknownField: 123,
            },
          });
          expect(clusterBogus.isError).toBe(true);

          // Out-of-range bounds/gridSize trigger applyErrorPatch (isError: true, VALIDATION_ERROR)
          const bboxOutOfRange = await client.callTool({
            name: "sqlite_geo_bounding_box",
            arguments: {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              minLat: -91,
              maxLat: 41,
              minLon: -75,
              maxLon: -73,
            },
          });
          expect(bboxOutOfRange.isError).toBe(true);
          const bboxOutPayload = parseToolResponse(bboxOutOfRange);
          expect(bboxOutPayload["success"]).toBe(false);
          expect(bboxOutPayload["code"]).toBe("VALIDATION_ERROR");

          const clusterOutOfRange = await client.callTool({
            name: "sqlite_geo_cluster",
            arguments: {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              gridSize: 0,
            },
          });
          expect(clusterOutOfRange.isError).toBe(true);
          const clusterOutPayload = parseToolResponse(clusterOutOfRange);
          expect(clusterOutPayload["success"]).toBe(false);
          expect(clusterOutPayload["code"]).toBe("VALIDATION_ERROR");

          // Missing args & minLat > maxLat reach handler and return structured VALIDATION_ERROR
          const bboxEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {},
            }),
          );
          expect(bboxEmpty["success"]).toBe(false);
          expect(bboxEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(bboxEmpty["category"]).toBe("validation");
          expect(bboxEmpty["recoverable"]).toBe(false);

          const bboxInvertedLat = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 41,
                maxLat: 40,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(bboxInvertedLat["success"]).toBe(false);
          expect(bboxInvertedLat["code"]).toBe("VALIDATION_ERROR");
          expect(bboxInvertedLat["category"]).toBe("validation");
          expect(bboxInvertedLat["recoverable"]).toBe(false);
          expect(String(bboxInvertedLat["error"])).toContain("minLat");

          const clusterEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {},
            }),
          );
          expect(clusterEmpty["success"]).toBe(false);
          expect(clusterEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(clusterEmpty["category"]).toBe("validation");
          expect(clusterEmpty["recoverable"]).toBe(false);
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });

    it("executes MCP happy paths, aliases, edge cases, domain errors, dirty-input guards, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await seedGeoTables(adapter);
        const { client, close } = await createMcpPair(adapter);
        try {
          // 1. sqlite_geo_bounding_box via MCP aliases & bounds shorthand
          const bboxAliased = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                tableName: "locations",
                latCol: "latitude",
                lonCol: "longitude",
                bounds: [40.6, 40.9, -74.1, -73.9],
                selectColumns: ["id", "name"],
                maxResults: 2,
                where: "WHERE type = 'landmark'",
              },
            }),
          );
          expect(bboxAliased["success"]).toBe(true);
          expect(bboxAliased["rowCount"]).toBe(2);

          // Antimeridian crossing & dotted table via MCP
          const bboxAntimeridian = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "main.dot.geo",
                latColumn: "lat",
                lonColumn: "lon",
                minLat: 5,
                maxLat: 15,
                minLon: 179,
                maxLon: -179,
                returnColumns: ["*", "rowid"],
              },
            }),
          );
          expect(bboxAntimeridian["success"]).toBe(true);
          expect(bboxAntimeridian["rowCount"]).toBe(2);

          // limit: 0 & empty table
          const bboxZeroLimit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: -90,
                maxLat: 90,
                minLon: -180,
                maxLon: 180,
                limit: 0,
              },
            }),
          );
          expect(bboxZeroLimit["success"]).toBe(true);
          expect(bboxZeroLimit["rowCount"]).toBe(0);

          const bboxEmptyTbl = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "empty.geo",
                latColumn: "lat",
                lonColumn: "lon",
                minLat: -90,
                maxLat: 90,
                minLon: -180,
                maxLon: 180,
              },
            }),
          );
          expect(bboxEmptyTbl["success"]).toBe(true);
          expect(bboxEmptyTbl["rowCount"]).toBe(0);

          // 2. sqlite_geo_cluster via MCP aliases & edge cases
          const clusterAliased = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                tableName: "locations",
                coordColumns: ["latitude", "longitude"],
                cellSize: 360,
                filter: { city: "New York" },
                maxClusters: 5,
              },
            }),
          );
          expect(clusterAliased["success"]).toBe(true);
          expect(Array.isArray(clusterAliased["clusters"])).toBe(true);
          expect(
            (clusterAliased["clusters"] as Array<Record<string, unknown>>)
              .length,
          ).toBe(1);
          expect(
            (clusterAliased["clusters"] as Array<Record<string, unknown>>)[0]?.[
              "pointCount"
            ],
          ).toBe(3);

          // Blank identifier / missing table domain errors
          const badEmptyIdent = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(badEmptyIdent["success"]).toBe(false);
          expect(badEmptyIdent["code"]).toBe("INVALID_IDENTIFIER");

          const missingTbl = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "missing_geo_table",
                latColumn: "latitude",
                lonColumn: "longitude",
              },
            }),
          );
          expect(missingTbl["success"]).toBe(false);
          expect(missingTbl["code"]).toBe("TABLE_NOT_FOUND");

          // 3. Direct MCP must NOT apply Code Mode swapped (table, schema) or table.latCol heuristics
          const directBboxSwappedTblSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations.main",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxSwappedTblSchema["success"]).toBe(false);
          expect(directBboxSwappedTblSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directBboxSwappedLatColSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations.latitude",
                latColumn: "main",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxSwappedLatColSchema["success"]).toBe(false);
          expect(directBboxSwappedLatColSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directBboxMissingLon = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "aux.locations",
                latColumn: "latitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxMissingLon["success"]).toBe(false);
          expect(directBboxMissingLon["code"]).toBe("VALIDATION_ERROR");

          const directClusterSwappedTblSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations.main",
                latColumn: "latitude",
                lonColumn: "longitude",
              },
            }),
          );
          expect(directClusterSwappedTblSchema["success"]).toBe(false);
          expect(directClusterSwappedTblSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directClusterSwappedLatColSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations.latitude",
                latColumn: "main",
                lonColumn: "longitude",
              },
            }),
          );
          expect(directClusterSwappedLatColSchema["success"]).toBe(false);
          expect(directClusterSwappedLatColSchema["code"]).toBe(
            "TABLE_NOT_FOUND",
          );

          const directClusterMissingLon = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "aux.locations",
                latColumn: "latitude",
              },
            }),
          );
          expect(directClusterMissingLon["success"]).toBe(false);
          expect(directClusterMissingLon["code"]).toBe("VALIDATION_ERROR");

          // Direct MCP must reject string numbers, blank limit/gridSize/schema, CSV/JSON lists, swapped param schema, omitted table, nested wrappers, and object whereClause
          const directBboxStringLat = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: "40",
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxStringLat["success"]).toBe(false);
          expect(directBboxStringLat["code"]).toBe("VALIDATION_ERROR");

          const directBboxBlankLimit = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
                limit: "",
              },
            }),
          );
          expect(directBboxBlankLimit["success"]).toBe(false);
          expect(directBboxBlankLimit["code"]).toBe("VALIDATION_ERROR");

          const directBboxCsvCols = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
                returnColumns: "id, name",
              },
            }),
          );
          expect(directBboxCsvCols["success"]).toBe(false);
          expect(directBboxCsvCols["code"]).toBe("VALIDATION_ERROR");

          const directBboxSwappedParamSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                table: "main",
                schema: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxSwappedParamSchema["success"]).toBe(false);
          expect(directBboxSwappedParamSchema["code"]).toBe("TABLE_NOT_FOUND");

          const directBboxOmittedTable = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_bounding_box",
              arguments: {
                latColumn: "locations.latitude",
                lonColumn: "longitude",
                minLat: 40,
                maxLat: 41,
                minLon: -75,
                maxLon: -73,
              },
            }),
          );
          expect(directBboxOmittedTable["success"]).toBe(false);
          expect(directBboxOmittedTable["code"]).toBe("VALIDATION_ERROR");

          const directClusterBlankGrid = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                gridSize: "",
              },
            }),
          );
          expect(directClusterBlankGrid["success"]).toBe(false);
          expect(directClusterBlankGrid["code"]).toBe("VALIDATION_ERROR");

          const directClusterStringGrid = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
                gridSize: "0.25",
              },
            }),
          );
          expect(directClusterStringGrid["success"]).toBe(false);
          expect(directClusterStringGrid["code"]).toBe("VALIDATION_ERROR");

          const directClusterSwappedParamSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "main",
                schema: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
              },
            }),
          );
          expect(directClusterSwappedParamSchema["success"]).toBe(false);
          expect(directClusterSwappedParamSchema["code"]).toBe(
            "TABLE_NOT_FOUND",
          );

          const directClusterBlankSchema = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations",
                schema: "",
                latColumn: "latitude",
                lonColumn: "longitude",
              },
            }),
          );
          expect(directClusterBlankSchema["success"]).toBe(false);
          expect(directClusterBlankSchema["code"]).toBe("VALIDATION_ERROR");

          const directClusterOmittedTable = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                latColumn: "locations.latitude",
                lonColumn: "longitude",
              },
            }),
          );
          expect(directClusterOmittedTable["success"]).toBe(false);
          expect(directClusterOmittedTable["code"]).toBe("VALIDATION_ERROR");

          // 4. Direct handler & MCP sentinel-leak prevention checks
          for (const malformedBboxArgs of [
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              bounds: "40, 41, -75, -73",
            },
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              bounds: [40, 41, -75],
            },
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              bounds: {},
            },
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              bounds: [40, 41, -75, -73],
              minLat: 39,
            },
            {
              table: "locations",
              coordColumns: ["latitude"],
              minLat: 40,
              maxLat: 41,
              minLon: -75,
              maxLon: -73,
            },
          ]) {
            const mcpBboxErr = parseToolResponse(
              await client.callTool({
                name: "sqlite_geo_bounding_box",
                arguments: malformedBboxArgs,
              }),
            );
            expect(mcpBboxErr["success"]).toBe(false);
            expect(mcpBboxErr["code"]).toBe("VALIDATION_ERROR");
            expect(mcpBboxErr["category"]).toBe("validation");
            expect(mcpBboxErr["recoverable"]).toBe(false);
            expect(String(mcpBboxErr["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
          }

          const mcpClusterErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_geo_cluster",
              arguments: {
                table: "locations",
                coordColumns: ["latitude"],
              },
            }),
          );
          expect(mcpClusterErr["success"]).toBe(false);
          expect(mcpClusterErr["code"]).toBe("VALIDATION_ERROR");
          expect(mcpClusterErr["category"]).toBe("validation");
          expect(mcpClusterErr["recoverable"]).toBe(false);
          expect(String(mcpClusterErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const toolDefs = adapter.getToolDefinitions();
          const bboxHandler = toolDefs.find(
            (t) => t.name === "sqlite_geo_bounding_box",
          )?.handler;
          const clusterHandler = toolDefs.find(
            (t) => t.name === "sqlite_geo_cluster",
          )?.handler;
          expect(bboxHandler).toBeDefined();
          expect(clusterHandler).toBeDefined();

          const ctx = {
            timestamp: new Date(),
            requestId: "geo-part2-req",
            scopes: ["read"],
          } as never;

          const cyclicRaw: Record<string, unknown> = {
            table: "locations",
            latColumn: "latitude",
            lonColumn: "longitude",
          };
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
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
            },
            JSON.parse(
              '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude"}',
            ),
            Object.defineProperty(
              {
                table: "locations",
                latColumn: "latitude",
                lonColumn: "longitude",
              },
              "constructor",
              { value: 1, enumerable: true },
            ),
            {
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
              unknownField: 1,
            },
          ]) {
            const bErr = (await bboxHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(bErr["success"]).toBe(false);
            expect(bErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(bErr["error"] ?? "")).not.toMatch(/received symbol/i);

            const cErr = (await clusterHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(cErr["success"]).toBe(false);
            expect(cErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(cErr["error"] ?? "")).not.toMatch(/received symbol/i);
          }

          // 5. Code Mode parity (isCodeMode === true keeps positional/swapped resolution)
          const api = createSqliteApi(toolDefs, ctx);
          for (const badCmArg of [
            new Date(),
            cyclicRaw,
            {
              [Symbol("k")]: 1,
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
            },
          ]) {
            const cmBboxErr = (await api.geo.boundingBox(badCmArg)) as Record<
              string,
              unknown
            >;
            expect(cmBboxErr["success"]).toBe(false);
            expect(cmBboxErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(cmBboxErr["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );

            const cmClusterErr = (await api.geo.cluster(badCmArg)) as Record<
              string,
              unknown
            >;
            expect(cmClusterErr["success"]).toBe(false);
            expect(cmClusterErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(cmClusterErr["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
          }
          const cmBbox = (await api.geo.boundingBox(
            "locations",
            "latitude",
            "longitude",
            40.6,
            40.9,
            -74.1,
            -73.9,
            { size: "large", unit: "B2" },
          )) as Record<string, unknown>;
          expect(cmBbox["success"]).toBe(true);
          expect(cmBbox["rowCount"]).toBe(2);

          const cmBboxSwapped = (await api.geo.boundingBox(
            "locations.latitude",
            "main",
            "longitude",
            40.6,
            40.9,
            -74.1,
            -73.9,
          )) as Record<string, unknown>;
          expect(cmBboxSwapped["success"]).toBe(true);
          expect(Number(cmBboxSwapped["rowCount"])).toBeGreaterThan(0);

          const cmBboxShifted = (await api.geo.boundingBox({
            table: "locations.latitude",
            latColumn: "longitude",
            minLat: 40.6,
            maxLat: 40.9,
            minLon: -74.1,
            maxLon: -73.9,
          })) as Record<string, unknown>;
          expect(cmBboxShifted["success"]).toBe(true);
          expect(Number(cmBboxShifted["rowCount"])).toBeGreaterThan(0);

          const cmCluster = (await api.geo.cluster(
            "locations.latitude",
            "longitude",
            0.1,
            { city: "New York" },
          )) as Record<string, unknown>;
          expect(cmCluster["success"]).toBe(true);
          expect(
            (cmCluster["clusters"] as Array<Record<string, unknown>>).length,
          ).toBeGreaterThanOrEqual(2);

          const cmClusterSwapped = (await api.geo.cluster(
            "locations.latitude",
            "main",
            "longitude",
          )) as Record<string, unknown>;
          expect(cmClusterSwapped["success"]).toBe(true);
          expect(
            (cmClusterSwapped["clusters"] as Array<Record<string, unknown>>)
              .length,
          ).toBeGreaterThan(0);

          const cmClusterShifted = (await api.geo.cluster({
            table: "locations.latitude",
            latColumn: "longitude",
          })) as Record<string, unknown>;
          expect(cmClusterShifted["success"]).toBe(true);
          expect(
            (cmClusterShifted["clusters"] as Array<Record<string, unknown>>)
              .length,
          ).toBeGreaterThan(0);

          const cmBboxSwappedObj = (await api.geo.boundingBox({
            table: "main",
            schema: "locations",
            latColumn: "latitude",
            lonColumn: "longitude",
            bounds: new Float64Array([40.6, 40.9, -74.1, -73.9]),
            returnColumns: "id, name",
          })) as Record<string, unknown>;
          expect(cmBboxSwappedObj["success"]).toBe(true);
          expect(Number(cmBboxSwappedObj["rowCount"])).toBeGreaterThan(0);

          const cmClusterSwappedObj = (await api.geo.cluster({
            table: "main",
            schema: "locations",
            latColumn: "latitude",
            lonColumn: "longitude",
            gridSize: "0.25",
          })) as Record<string, unknown>;
          expect(cmClusterSwappedObj["success"]).toBe(true);
          expect(
            (cmClusterSwappedObj["clusters"] as Array<Record<string, unknown>>)
              .length,
          ).toBeGreaterThan(0);
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });
  });
}
