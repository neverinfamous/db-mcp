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
  GeoBoundingBoxPostPreprocessSchema,
  GeoBoundingBoxSchema,
  GeoBoundingBoxValidationSchema,
  GeoClusterPostPreprocessSchema,
  GeoClusterSchema,
  GeoClusterValidationSchema,
  preprocessGeoBoundingBoxInput,
  preprocessGeoClusterInput,
} from "../../../../../src/adapters/sqlite/schemas/geo.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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
    expect(GeoBoundingBoxPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(GeoClusterSchema).toBeInstanceOf(z.ZodObject);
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
  });

  it("normalizes aliases, bounds, coordColumns, TypedArrays, Sets, Maps, and qualified columns idempotently", () => {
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
      const first = GeoBoundingBoxValidationSchema.parse(sample);
      const second = GeoBoundingBoxValidationSchema.parse(first);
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
      const first = GeoClusterValidationSchema.parse(sample);
      const second = GeoClusterValidationSchema.parse(first);
      expect(second).toEqual(first);
      expect(first.latColumn).toBe("latitude");
      expect(first.lonColumn).toBe("longitude");
    }

    const defaultedCluster = GeoClusterValidationSchema.parse({
      table: "locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      gridSize: null,
      limit: null,
    });
    expect(defaultedCluster.gridSize).toBe(0.1);
    expect(defaultedCluster.limit).toBe(100);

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

          // 4. Direct handler hardening checks (Symbol, __proto__, non-plain Date)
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

          for (const badRaw of [
            new Date(),
            {
              [Symbol("k")]: 1,
              table: "locations",
              latColumn: "latitude",
              lonColumn: "longitude",
            },
            JSON.parse(
              '{"__proto__":{"polluted":true},"table":"locations","latColumn":"latitude","lonColumn":"longitude"}',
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

            const cErr = (await clusterHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(cErr["success"]).toBe(false);
            expect(cErr["code"]).toBe("VALIDATION_ERROR");
          }

          // 5. Code Mode parity (isCodeMode === true keeps positional/swapped resolution)
          const api = createSqliteApi(toolDefs, ctx);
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
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });
  });
}
