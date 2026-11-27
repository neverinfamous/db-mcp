import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SpatialAnalysisCodeModeValidationSchema,
  SpatialAnalysisPreDeriveCodeModeSchema,
  SpatialAnalysisPreDeriveSchema,
  SpatialAnalysisSchema,
  SpatialAnalysisValidationSchema,
  SpatialQueryCodeModeValidationSchema,
  SpatialQuerySchema,
  SpatialQueryValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/spatialite/schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomQueryParam {
  query = "SELECT 1";
}

function createMockContext(): RequestContext {
  return {
    requestId: "test-geo-part4-mcp",
    timestamp: new Date(),
  };
}

async function createGeoMcpHarness(adapter: NativeSqliteAdapter): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-geo-part4-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo,-codemode"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part4-test-client",
    version: "1.0.0",
  });
  await mcpServer.connect(serverTransport);
  await client.connect(clientTransport);

  return {
    mcpServer,
    client,
    close: async () => {
      await client.close();
      await mcpServer.close();
    },
  };
}

function parseMcpTextJson(result: unknown): Record<string, unknown> {
  expect(isRecord(result)).toBe(true);
  if (!isRecord(result)) {
    throw new Error("Expected MCP result object");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  const content = result["content"];
  expect(Array.isArray(content)).toBe(true);
  if (!Array.isArray(content) || content.length === 0) {
    throw new Error("Expected non-empty MCP content array");
  }
  const first = content[0];
  expect(isRecord(first)).toBe(true);
  if (!isRecord(first) || typeof first["text"] !== "string") {
    throw new Error("Expected text content in MCP response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP response text");
  }
  return parsed;
}

describe("Dual-Schema & Hardening for sqlite_spatialite_query & sqlite_spatialite_analyze", () => {
  let adapter: NativeSqliteAdapter;
  let toolsMap: Map<
    string,
    (params: unknown, context: RequestContext) => Promise<unknown>
  >;
  let spatialiteAvailable = false;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    toolsMap = new Map();
    for (const def of adapter.getToolDefinitions()) {
      toolsMap.set(def.name, def.handler);
    }
    const loadHandler = toolsMap.get("sqlite_spatialite_load");
    if (loadHandler) {
      const loadRes = (await loadHandler({}, createMockContext())) as Record<
        string,
        unknown
      >;
      spatialiteAvailable = loadRes["success"] === true;
    }
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  describe("MCP Registration JSON Schema (tools/list & Dual-Schema Invariants)", () => {
    it("should emit pure strict JSON Schemas with descriptions, zero defaults, and zero required fields", async () => {
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const listed = await client.listTools();
        const queryTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_query",
        );
        const analyzeTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_analyze",
        );

        expect(queryTool).toBeDefined();
        expect(analyzeTool).toBeDefined();

        const querySchema = queryTool?.inputSchema as Record<string, unknown>;
        const analyzeSchema = analyzeTool?.inputSchema as Record<
          string,
          unknown
        >;

        expect(querySchema["additionalProperties"]).toBe(false);
        expect(querySchema["required"]).toBeUndefined();
        expect(analyzeSchema["additionalProperties"]).toBe(false);
        expect(analyzeSchema["required"]).toBeUndefined();

        const qProps = querySchema["properties"] as Record<
          string,
          Record<string, unknown>
        >;
        for (const key of [
          "query",
          "sql",
          "statement",
          "q",
          "sqlQuery",
          "sql_query",
          "params",
          "parameters",
          "values",
          "args",
          "queryParams",
          "query_params",
          "limit",
          "maxRows",
          "max_rows",
          "maxResults",
          "max_results",
        ]) {
          expect(qProps[key], `query schema missing ${key}`).toBeDefined();
          expect(typeof qProps[key]?.["description"]).toBe("string");
          expect(qProps[key]?.["default"]).toBeUndefined();
        }
        expect(qProps["query"]?.["type"]).toBe("string");
        expect(Array.isArray(qProps["params"]?.["anyOf"])).toBe(true);
        expect(qProps["limit"]?.["type"]).toBe("integer");

        const aProps = analyzeSchema["properties"] as Record<
          string,
          Record<string, unknown>
        >;
        for (const key of [
          "analysisType",
          "type",
          "analysis_type",
          "sourceTable",
          "table",
          "tableName",
          "source_table",
          "targetTable",
          "target",
          "target_table",
          "geometryColumn",
          "geomColumn",
          "column",
          "geometry_column",
          "targetGeometryColumn",
          "targetGeom",
          "target_geometry_column",
          "limit",
          "maxRows",
          "max_rows",
          "maxResults",
          "excludeSelf",
          "exclude_self",
          "includeGeometry",
          "include_geometry",
          "schema",
          "database",
          "db",
          "alias",
          "sourceSchema",
          "source_schema",
          "targetSchema",
          "target_schema",
        ]) {
          expect(aProps[key], `analyze schema missing ${key}`).toBeDefined();
          expect(typeof aProps[key]?.["description"]).toBe("string");
          expect(aProps[key]?.["default"]).toBeUndefined();
        }
        expect(aProps["geometryColumn"]?.["type"]).toBe("string");
        expect(aProps["excludeSelf"]?.["type"]).toBe("boolean");
        expect(aProps["includeGeometry"]?.["type"]).toBe("boolean");
        expect(aProps["limit"]?.["type"]).toBe("integer");

        // Verify direct Zod v4 input JSON Schema alignment too
        const directQueryJson = z.toJSONSchema(SpatialQuerySchema, {
          io: "input",
        }) as Record<string, unknown>;
        const directAnalyzeJson = z.toJSONSchema(SpatialAnalysisSchema, {
          io: "input",
        }) as Record<string, unknown>;
        expect(directQueryJson["additionalProperties"]).toBe(false);
        expect(directAnalyzeJson["additionalProperties"]).toBe(false);
      } finally {
        await close();
      }
    });

    it("should reject unknown keys in registration schemas while accepting {} into handler validation", async () => {
      expect(
        SpatialQuerySchema.safeParse({ query: "SELECT 1", badKey: true })
          .success,
      ).toBe(false);
      expect(
        SpatialAnalysisSchema.safeParse({
          analysisType: "spatial_extent",
          sourceTable: "pts",
          badKey: true,
        }).success,
      ).toBe(false);
      expect(
        SpatialAnalysisPreDeriveSchema.safeParse({
          analysisType: "spatial_extent",
          column: "pts.geom",
        }).success,
      ).toBe(true);
      expect(
        SpatialAnalysisValidationSchema.safeParse({
          analysisType: "spatial_extent",
          column: "pts.geom",
        }).success,
      ).toBe(false);
      expect(
        SpatialAnalysisPreDeriveSchema.safeParse({
          analysisType: "spatial_extent",
          sourceTable: "pts",
          targetSchema: "",
        }).success,
      ).toBe(false);
      expect(
        SpatialAnalysisValidationSchema.safeParse({
          analysisType: "spatial_extent",
          table: "pts",
        }).success,
      ).toBe(true);
      expect(
        SpatialQueryCodeModeValidationSchema.safeParse(
          new Map<string, unknown>([
            ["sql", new Set(["SELECT ?"])],
            ["params", "[1]"],
            ["limit", 5n],
          ]),
        ).success,
      ).toBe(true);
      expect(
        SpatialAnalysisCodeModeValidationSchema.safeParse(
          new Map<string, unknown>([
            ["analysisType", "nearest_neighbor"],
            ["sourceTable", "pts"],
            ["excludeSelf", "yes"],
            ["limit", "10"],
          ]),
        ).success,
      ).toBe(true);
      expect(
        SpatialAnalysisPreDeriveCodeModeSchema.safeParse({
          analysisType: "spatial_extent",
          sourceTable: "pts",
          geometryColumn: "",
        }).success,
      ).toBe(true);

      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const emptyQueryRes = await client.callTool({
          name: "sqlite_spatialite_query",
          arguments: {},
        });
        const emptyQueryJson = parseMcpTextJson(emptyQueryRes);
        expect(emptyQueryJson["success"]).toBe(false);
        expect(emptyQueryJson["code"]).toBe("VALIDATION_ERROR");
        expect(emptyQueryJson["category"]).toBe("validation");
        expect(emptyQueryJson["recoverable"]).toBe(false);

        const emptyAnalyzeRes = await client.callTool({
          name: "sqlite_spatialite_analyze",
          arguments: {},
        });
        const emptyAnalyzeJson = parseMcpTextJson(emptyAnalyzeRes);
        expect(emptyAnalyzeJson["success"]).toBe(false);
        expect(emptyAnalyzeJson["code"]).toBe("VALIDATION_ERROR");
        expect(emptyAnalyzeJson["category"]).toBe("validation");
        expect(emptyAnalyzeJson["recoverable"]).toBe(false);

        const unknownKeyRes = await client.callTool({
          name: "sqlite_spatialite_query",
          arguments: { query: "SELECT 1", unknownField: 123 },
        });
        const unknownKeyJson = parseMcpTextJson(unknownKeyRes);
        expect(unknownKeyJson["success"]).toBe(false);
        expect(unknownKeyJson["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await close();
      }
    });

    it("should reject non-plain objects, dirty containers, Symbol keys, and prototype-pollution keys with VALIDATION_ERROR", async () => {
      const queryFn = toolsMap.get("sqlite_spatialite_query");
      const analyzeFn = toolsMap.get("sqlite_spatialite_analyze");
      expect(queryFn).toBeDefined();
      expect(analyzeFn).toBeDefined();
      if (!queryFn || !analyzeFn) return;

      const dirtyMap = Object.assign(new Map([["query", "SELECT 1"]]), {
        extra: 1,
      });
      const dirtyParamsArr = Object.assign([1], { evil: true });
      const dirtyParamsSet = Object.assign(new Set([1]), { evil: true });
      const symQueryObj: Record<PropertyKey, unknown> = {
        query: "SELECT 1",
        [Symbol("hidden")]: 1,
      };
      const protoObj = JSON.parse(
        '{"query":"SELECT 1","__proto__":{"polluted":true}}',
      ) as unknown;
      const protoParamsObj = JSON.parse(
        '{"__proto__":{"polluted":true}}',
      ) as unknown;

      const sparseParams: unknown[] = [];
      sparseParams[1] = 2;
      const nestedSparse: unknown[] = [];
      nestedSparse[1] = 2;
      const cyclicObj: Record<string, unknown> = {};
      cyclicObj["self"] = cyclicObj;

      const badPayloads: unknown[] = [
        new Date(),
        /regex/,
        new Uint8Array([1, 2]),
        Buffer.from("abc"),
        new DataView(new ArrayBuffer(4)),
        new ArrayBuffer(4),
        new Error("err"),
        new URL("https://example.com"),
        new CustomQueryParam(),
        "SELECT 1",
        42,
        ["SELECT 1"],
        new Set(["SELECT 1"]),
        dirtyMap,
        symQueryObj,
        protoObj,
        { constructor: 1 },
        { prototype: 1 },
        new Map([["__proto__", 1]]),
        new Map([["constructor", 1]]),
        { query: "SELECT 1", unknownField: "x" },
        { query: "SELECT ?", params: dirtyParamsArr },
        { query: "SELECT ?", params: dirtyParamsSet },
        { query: "SELECT :a", params: protoParamsObj },
        { query: "SELECT ?", params: new Date() },
        { query: "SELECT ?, ?", params: sparseParams },
        { query: "SELECT ?", params: [nestedSparse] },
        { query: "SELECT ?", params: cyclicObj },
      ];

      for (const bad of badPayloads) {
        const qRes = (await queryFn(bad, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(qRes["success"], `query accepted bad payload`).toBe(false);
        expect(qRes["code"]).toBe("VALIDATION_ERROR");
        expect(qRes["recoverable"]).toBe(false);
        expect(String(qRes["error"] ?? "")).not.toMatch(/received symbol/i);

        const aRes = (await analyzeFn(bad, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(aRes["success"], `analyze accepted bad payload`).toBe(false);
        expect(aRes["code"]).toBe("VALIDATION_ERROR");
        expect(aRes["recoverable"]).toBe(false);
        expect(String(aRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      expect(
        SpatialQueryValidationSchema.safeParse({
          query: "SELECT ?",
          params: dirtyParamsArr,
        }).success,
      ).toBe(false);

      // Direct MCP accepts SQLite bindable Buffer/Date/Uint8Array/BigInt inside top-level params,
      // while rejecting nested Set/Map/class/TypedArray/dirty binary/invalid Date/forbidden-key/string coercions.
      expect(
        SpatialQueryValidationSchema.safeParse({
          query: "SELECT ?, ?",
          params: [Buffer.from("ab"), new Date("2025-01-01T00:00:00Z")],
        }).success,
      ).toBe(true);
      expect(
        SpatialQueryValidationSchema.safeParse({
          query: "SELECT :blob, :dt, :n",
          params: {
            blob: new Uint8Array([1, 2]),
            dt: new Date("2025-01-01T00:00:00Z"),
            n: 5n,
          },
        }).success,
      ).toBe(true);

      const nonEnumArrCtor = Object.defineProperty([1], "constructor", {
        value: 1,
        enumerable: false,
      });
      const dirtyBuf = Object.assign(Buffer.from("ab"), { extra: 1 });
      const dirtyDate = Object.assign(new Date("2025-01-01T00:00:00Z"), {
        extra: 1,
      });

      for (const badDirect of [
        null,
        undefined,
        new Map([["query", "SELECT 1"]]),
        { query: "SELECT 1", limit: 5n },
        { query: "SELECT 1", limit: "5" },
        { query: "SELECT 1", limit: -1 },
        { query: "SELECT ?", params: "[1]" },
        { query: "SELECT ?", params: "" },
        { query: "SELECT ?", params: [new Set([1])] },
        { query: "SELECT ?", params: [new CustomQueryParam()] },
        { query: "SELECT ?", params: [new Int32Array([1, 2])] },
        { query: "SELECT ?", params: [new Float32Array([1.5])] },
        { query: "SELECT ?", params: [dirtyBuf] },
        { query: "SELECT ?", params: [dirtyDate] },
        { query: "SELECT ?", params: [new Date("invalid-date")] },
        { query: "SELECT ?", params: [{ d: new Date("2025-01-01T00:00:00Z") }] },
        { query: "SELECT ?", params: [{ b: 1n }] },
        { query: "SELECT ?", params: [Number.NaN] },
        { query: "SELECT ?", params: [Number.POSITIVE_INFINITY] },
        { query: "SELECT ?", params: nonEnumArrCtor },
        { query: "SELECT :constructor", params: { constructor: 1 } },
        { query: "SELECT :prototype", params: { prototype: 1 } },
        { query: "SELECT ?", params: [{ constructor: 1 }] },
        { query: "SELECT ?", params: [{ prototype: 1 }] },
        { query: "SELECT ?", params: [{ [Symbol("nested")]: 1 }] },
        { query: "", sql: "SELECT 1" },
        { query: "SELECT 1", sql: new Date() },
        { query: "SELECT 1", sql: cyclicObj },
        { query: "SELECT 1", maxRows: new Set([5]) },
        { query: "SELECT 1", parameters: sparseParams },
      ]) {
        const res = (await queryFn(badDirect, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      for (const badDirectAnalyze of [
        null,
        undefined,
        new Map([
          ["analysisType", "spatial_extent"],
          ["sourceTable", "pts"],
        ]),
        { analysisType: "spatial_extent", sourceTable: "pts", limit: 5n },
        { analysisType: "spatial_extent", sourceTable: "pts", limit: "5" },
        { analysisType: "spatial_extent", sourceTable: "pts", limit: -1 },
        {
          analysisType: "nearest_neighbor",
          sourceTable: "pts",
          excludeSelf: "yes",
        },
        {
          analysisType: "nearest_neighbor",
          sourceTable: "pts",
          includeGeometry: 1,
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          targetSchema: "",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          sourceSchema: "   ",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          targetSchema: "bad-schema!",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          geometryColumn: "",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          targetTable: "   ",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "",
          table: "pts",
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          table: new Set(["pts"]),
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          geom: new Date(),
        },
        {
          analysisType: "spatial_extent",
          sourceTable: "pts",
          table: cyclicObj,
        },
      ]) {
        const res = (await analyzeFn(
          badDirectAnalyze,
          createMockContext(),
        )) as Record<string, unknown>;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      for (const cmBadParsed of [
        SpatialQueryCodeModeValidationSchema.safeParse(
          new Map([["__proto__", 1]]),
        ),
        SpatialQueryCodeModeValidationSchema.safeParse({
          query: "SELECT 1",
          params: new Map([["__proto__", 1]]),
        }),
        SpatialAnalysisPreDeriveCodeModeSchema.safeParse(
          new Map([["__proto__", 1]]),
        ),
        SpatialAnalysisCodeModeValidationSchema.safeParse(
          new Map([["__proto__", 1]]),
        ),
      ]) {
        expect(cmBadParsed.success).toBe(false);
        if (!cmBadParsed.success) {
          expect(cmBadParsed.error.issues[0]?.message ?? "").not.toMatch(
            /received symbol/i,
          );
        }
      }
    });
  });

  describe("Live MCP InMemoryTransport & Code Mode Parity", () => {
    it("should preserve custom geometryColumn auto-detection when omitted over McpServer", async () => {
      expect(spatialiteAvailable).toBe(true);
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const createCustom = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: {
              tableName: "mcp_custom_pts",
              geometryColumn: "shape",
              geometryType: "POINT",
              srid: 4326,
              additionalColumns: [{ name: "label", type: "TEXT" }],
            },
          }),
        );
        expect(createCustom["success"]).toBe(true);

        const importCustom = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_pts",
              format: "geojson",
              geometryColumn: "shape",
              srid: 4326,
              data: JSON.stringify({
                type: "FeatureCollection",
                features: [
                  {
                    type: "Feature",
                    properties: { label: "One" },
                    geometry: { type: "Point", coordinates: [1, 2] },
                  },
                  {
                    type: "Feature",
                    properties: { label: "Two" },
                    geometry: { type: "Point", coordinates: [5, 6] },
                  },
                ],
              }),
            },
          }),
        );
        expect(importCustom["success"]).toBe(true);

        // Pre-Dual-Schema bug injected geometryColumn: "geom" at MCP SDK pre-parse, breaking auto-detect!
        const extentJson = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "spatial_extent",
              sourceTable: "mcp_custom_pts",
            },
          }),
        );
        expect(extentJson["success"]).toBe(true);
        const rows = extentJson["results"] as Array<Record<string, unknown>>;
        expect(rows[0]?.["min_x"]).toBe(1);
        expect(rows[0]?.["max_x"]).toBe(5);
        expect(rows[0]?.["feature_count"]).toBe(2);

        // Explicit missing geometryColumn should still fail with COLUMN_NOT_FOUND
        const explicitMissing = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "spatial_extent",
              sourceTable: "mcp_custom_pts",
              geometryColumn: "geom",
            },
          }),
        );
        expect(explicitMissing["success"]).toBe(false);
        expect(explicitMissing["code"]).toBe("COLUMN_NOT_FOUND");

        // Auto-detect both source ('shape') and target ('poly_geom') when both columns are omitted
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "mcp_custom_polys",
            geometryColumn: "poly_geom",
            geometryType: "POLYGON",
            srid: 4326,
            additionalColumns: [{ name: "zone", type: "TEXT" }],
          },
        });
        await client.callTool({
          name: "sqlite_spatialite_import",
          arguments: {
            tableName: "mcp_custom_polys",
            format: "geojson",
            geometryColumn: "poly_geom",
            srid: 4326,
            data: JSON.stringify({
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  properties: { zone: "CustomBox" },
                  geometry: {
                    type: "Polygon",
                    coordinates: [
                      [
                        [0, 0],
                        [3, 0],
                        [3, 3],
                        [0, 3],
                        [0, 0],
                      ],
                    ],
                  },
                },
              ],
            }),
          },
        });
        const pipCustom = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "point_in_polygon",
              sourceTable: "mcp_custom_pts",
              targetTable: "mcp_custom_polys",
            },
          }),
        );
        expect(pipCustom["success"]).toBe(true);
        expect(pipCustom["rowCount"]).toBe(1);
      } finally {
        await close();
      }
    });

    it("should execute aliases, null optionals, WITHOUT ROWID, shadowed rowid, domain errors, and Code Mode parity", async () => {
      expect(spatialiteAvailable).toBe(true);
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "mcp_pts",
            geometryType: "POINT",
            srid: 4326,
            additionalColumns: [{ name: "name", type: "TEXT" }],
          },
        });
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "mcp_polys",
            geometryType: "POLYGON",
            srid: 4326,
            additionalColumns: [{ name: "zone", type: "TEXT" }],
          },
        });
        await client.callTool({
          name: "sqlite_spatialite_import",
          arguments: {
            tableName: "mcp_pts",
            format: "geojson",
            srid: 4326,
            data: JSON.stringify({
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  properties: { name: "P1" },
                  geometry: { type: "Point", coordinates: [1, 1] },
                },
                {
                  type: "Feature",
                  properties: { name: "P2" },
                  geometry: { type: "Point", coordinates: [2, 2] },
                },
              ],
            }),
          },
        });
        await client.callTool({
          name: "sqlite_spatialite_import",
          arguments: {
            tableName: "mcp_polys",
            format: "geojson",
            srid: 4326,
            data: JSON.stringify({
              type: "FeatureCollection",
              features: [
                {
                  type: "Feature",
                  properties: { zone: "Z1" },
                  geometry: {
                    type: "Polygon",
                    coordinates: [
                      [
                        [0, 0],
                        [4, 0],
                        [4, 4],
                        [0, 4],
                        [0, 0],
                      ],
                    ],
                  },
                },
              ],
            }),
          },
        });

        // Aliases + null params over McpServer
        const qAliasRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_query",
            arguments: {
              sql: "SELECT name, AsText(geom) AS wkt FROM mcp_pts WHERE name = ?",
              parameters: ["P1"],
              maxRows: 5,
            },
          }),
        );
        expect(qAliasRes["success"]).toBe(true);
        expect(qAliasRes["rowCount"]).toBe(1);

        const qNullOptRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_query",
            arguments: {
              q: "SELECT name FROM mcp_pts ORDER BY id",
              queryParams: null,
              max_results: 0,
            },
          }),
        );
        expect(qNullOptRes["success"]).toBe(true);
        expect(qNullOptRes["rowCount"]).toBe(0);

        // Analyze aliases + snake_case over McpServer
        const aAliasRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              type: "nearest_neighbor",
              table: "mcp_pts",
              geomColumn: "geom",
              max_rows: 4,
              exclude_self: false,
              include_geometry: true,
              schema: "main",
            },
          }),
        );
        expect(aAliasRes["success"]).toBe(true);
        expect(aAliasRes["rowCount"]).toBe(4);
        const firstMatch = (
          aAliasRes["results"] as Array<Record<string, unknown>>
        )[0];
        expect(firstMatch?.["distance"]).toBe(0);
        expect(typeof firstMatch?.["source_geom"]).toBe("string");

        // Direct MCP rejects Code Mode omitted-sourceTable shorthands, blank schema/column overrides, and string coercions
        for (const gatedArgs of [
          {
            analysis_type: "point_in_polygon",
            column: "mcp_pts.geom",
            target: "mcp_polys",
            target_geom: "geom",
          },
          {
            analysisType: "nearest-neighbor",
            sourceTable: "mcp_pts",
          },
          {
            analysisType: "spatial_extent",
            sourceTable: "mcp_pts",
            targetSchema: "",
          },
          {
            analysisType: "spatial_extent",
            sourceTable: "mcp_pts",
            geometryColumn: "",
          },
        ]) {
          const gatedRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_analyze",
              arguments: gatedArgs,
            }),
          );
          expect(gatedRes["success"]).toBe(false);
          expect(gatedRes["code"]).toBe("VALIDATION_ERROR");
          expect(gatedRes["category"]).toBe("validation");
          expect(gatedRes["recoverable"]).toBe(false);
        }

        for (const gatedTypeArgs of [
          {
            analysisType: "nearest_neighbor",
            sourceTable: "mcp_pts",
            excludeSelf: "yes",
          },
          {
            analysisType: "nearest_neighbor",
            sourceTable: "mcp_pts",
            limit: "2",
          },
        ]) {
          const gatedRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_analyze",
              arguments: gatedTypeArgs,
            }),
          );
          expect(gatedRes["success"]).toBe(false);
          expect(gatedRes["code"]).toBe("VALIDATION_ERROR");
          expect(gatedRes["category"]).toBe("validation");
          expect(String(gatedRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        for (const gatedQueryArgs of [
          { query: "SELECT 1", limit: "5" },
          { query: "SELECT ?", params: "[1]" },
          { query: "SELECT 1", params: "" },
          { query: "", sql: "SELECT 1" },
          { query: "SELECT 1", badKey: null },
          { query: "SELECT :constructor", params: { constructor: 1 } },
          { query: "SELECT :prototype", params: { prototype: 1 } },
          { query: "SELECT ?", params: [{ constructor: 1 }] },
        ]) {
          const gatedRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_query",
              arguments: gatedQueryArgs,
            }),
          );
          expect(gatedRes["success"]).toBe(false);
          expect(gatedRes["code"]).toBe("VALIDATION_ERROR");
          expect(String(gatedRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Negative integer limits reach handler validation and return recoverable: false
        for (const negLimitCall of [
          {
            name: "sqlite_spatialite_query",
            arguments: { query: "SELECT 1", limit: -1 },
          },
          {
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "spatial_extent",
              sourceTable: "mcp_pts",
              limit: -1,
            },
          },
        ]) {
          const rawNeg = await client.callTool(negLimitCall);
          expect(rawNeg.isError).not.toBe(true);
          const negJson = parseMcpTextJson(rawNeg);
          expect(negJson["success"]).toBe(false);
          expect(negJson["code"]).toBe("VALIDATION_ERROR");
          expect(negJson["category"]).toBe("validation");
          expect(negJson["recoverable"]).toBe(false);
        }

        // Domain errors over McpServer
        const badTypeRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "convex_hull",
              sourceTable: "mcp_pts",
            },
          }),
        );
        expect(badTypeRes["success"]).toBe(false);
        expect(badTypeRes["code"]).toBe("VALIDATION_ERROR");

        const unsafeFnRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_query",
            arguments: {
              query: "SELECT ExportGeoJSON('mcp_pts', 'geom', 'out.json')",
            },
          }),
        );
        expect(unsafeFnRes["success"]).toBe(false);
        expect(unsafeFnRes["code"]).toBe("DB_DANGEROUS_PATTERN");

        const mutatingSpatialRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_query",
            arguments: {
              query: "SELECT DropGeoTable('mcp_pts')",
            },
          }),
        );
        expect(mutatingSpatialRes["success"]).toBe(false);
        expect(mutatingSpatialRes["code"]).toBe("QUERY_NOT_SELECT");

        // WITHOUT ROWID & shadowed rowid spatial tables via fallback-rowid
        await adapter.executeWriteQuery(
          "CREATE TABLE wor_pts (code TEXT PRIMARY KEY, shape BLOB) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO wor_pts VALUES ('A', MakePoint(0, 0, 4326)), ('B', MakePoint(3, 4, 4326))",
        );
        const worRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "distance_matrix",
              sourceTable: "wor_pts",
              geometryColumn: "shape",
              excludeSelf: true,
            },
          }),
        );
        expect(worRes["success"]).toBe(true);
        expect(worRes["rowCount"]).toBe(2);

        await adapter.executeWriteQuery(
          "CREATE TABLE shadow_pts (rowid TEXT PRIMARY KEY, shape BLOB)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO shadow_pts VALUES ('S1', MakePoint(1, 0, 4326)), ('S2', MakePoint(1, 5, 4326))",
        );
        const shadowRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_analyze",
            arguments: {
              analysisType: "nearest_neighbor",
              sourceTable: "shadow_pts",
              geometryColumn: "shape",
              excludeSelf: true,
            },
          }),
        );
        expect(shadowRes["success"]).toBe(true);
        expect(shadowRes["rowCount"]).toBe(2);

        // Code Mode parity
        const geoApi = createSqliteApi(adapter.getToolDefinitions()).geo as {
          spatialiteQuery: (...args: unknown[]) => Promise<unknown>;
          spatialiteAnalyze: (...args: unknown[]) => Promise<unknown>;
        };
        const cmQuery = (await geoApi.spatialiteQuery(
          "SELECT name FROM mcp_pts WHERE name = ?",
          ["P2"],
          5,
        )) as Record<string, unknown>;
        expect(cmQuery["success"]).toBe(true);
        expect(cmQuery["rowCount"]).toBe(1);

        const cmAnalyze = (await geoApi.spatialiteAnalyze(
          "nearest_neighbor",
          "wor_pts",
          null,
          "shape",
          5,
          true,
          false,
        )) as Record<string, unknown>;
        expect(cmAnalyze["success"]).toBe(true);
        expect(cmAnalyze["rowCount"]).toBe(2);

        const cmShorthand = (await geoApi.spatialiteAnalyze({
          analysis_type: "point_in_polygon",
          column: "mcp_pts.geom",
          target: "mcp_polys",
          target_geom: "geom",
        })) as Record<string, unknown>;
        expect(cmShorthand["success"]).toBe(true);
        expect(cmShorthand["rowCount"]).toBe(2);

        const cmCoercedQuery = (await geoApi.spatialiteQuery({
          query: "SELECT ? AS val",
          params: "[42]",
          limit: "5",
        })) as Record<string, unknown>;
        expect(cmCoercedQuery["success"]).toBe(true);
        expect(cmCoercedQuery["rowCount"]).toBe(1);
      } finally {
        await close();
      }
    });
  });
});
