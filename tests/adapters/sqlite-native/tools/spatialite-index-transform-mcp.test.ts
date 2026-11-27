import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  GeometryTransformCodeModeValidationSchema,
  GeometryTransformSchema,
  GeometryTransformValidationSchema,
  SpatialIndexCodeModeValidationSchema,
  SpatialIndexSchema,
  SpatialIndexValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/spatialite/schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomInputParam {
  tableName = "places";
  operation = "centroid";
}

function createMockContext(): RequestContext {
  return {
    requestId: "test-geo-part5-mcp",
    timestamp: new Date(),
  };
}

async function createGeoMcpHarness(adapter: NativeSqliteAdapter): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-geo-part5-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo,-codemode"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part5-test-client",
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

describe("Dual-Schema & Hardening for sqlite_spatialite_index & sqlite_spatialite_transform", () => {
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
        const indexTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_index",
        );
        const transformTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_transform",
        );

        expect(indexTool).toBeDefined();
        expect(transformTool).toBeDefined();

        const indexSchema = indexTool?.inputSchema as Record<string, unknown>;
        const transformSchema = transformTool?.inputSchema as Record<
          string,
          unknown
        >;

        expect(indexSchema["additionalProperties"]).toBe(false);
        expect(indexSchema["required"]).toBeUndefined();
        expect(transformSchema["additionalProperties"]).toBe(false);
        expect(transformSchema["required"]).toBeUndefined();

        const idxProps = indexSchema["properties"] as Record<
          string,
          Record<string, unknown>
        >;
        for (const key of [
          "tableName",
          "table",
          "tbl",
          "sourceTable",
          "name",
          "table_name",
          "source_table",
          "geometryColumn",
          "geomColumn",
          "column",
          "col",
          "geom",
          "geometry",
          "columnName",
          "colName",
          "geometry_column",
          "geom_column",
          "column_name",
          "action",
          "operation",
          "op",
          "act",
          "mode",
          "type",
          "schema",
          "database",
          "db",
          "alias",
        ]) {
          expect(idxProps[key], `index schema missing ${key}`).toBeDefined();
          expect(typeof idxProps[key]?.["description"]).toBe("string");
          expect(idxProps[key]?.["default"]).toBeUndefined();
          expect(idxProps[key]?.["type"]).toBe("string");
        }

        const txProps = transformSchema["properties"] as Record<
          string,
          Record<string, unknown>
        >;
        for (const key of [
          "operation",
          "op",
          "type",
          "action",
          "mode",
          "geometry1",
          "geometry",
          "geom",
          "geom1",
          "wkt",
          "wkt1",
          "geojson",
          "geojson1",
          "geometry_1",
          "geometry2",
          "geom2",
          "wkt2",
          "geojson2",
          "other",
          "target",
          "otherGeometry",
          "targetGeometry",
          "geometry_2",
          "distance",
          "radius",
          "width",
          "tolerance",
          "srid",
          "epsg",
          "crs",
          "srs",
          "simplifyTolerance",
          "simplify",
          "simplify_tolerance",
        ]) {
          expect(txProps[key], `transform schema missing ${key}`).toBeDefined();
          expect(typeof txProps[key]?.["description"]).toBe("string");
          expect(txProps[key]?.["default"]).toBeUndefined();
        }
        expect(Array.isArray(txProps["geometry1"]?.["anyOf"])).toBe(true);
        expect(Array.isArray(txProps["geometry2"]?.["anyOf"])).toBe(true);
        expect(txProps["distance"]?.["type"]).toBe("number");
        expect(txProps["srid"]?.["type"]).toBe("number");
        expect(txProps["simplifyTolerance"]?.["type"]).toBe("number");

        const directIndexJson = z.toJSONSchema(SpatialIndexSchema, {
          io: "input",
        }) as Record<string, unknown>;
        const directTxJson = z.toJSONSchema(GeometryTransformSchema, {
          io: "input",
        }) as Record<string, unknown>;
        expect(directIndexJson["additionalProperties"]).toBe(false);
        expect(directIndexJson["required"]).toBeUndefined();
        expect(directTxJson["additionalProperties"]).toBe(false);
        expect(directTxJson["required"]).toBeUndefined();
      } finally {
        await close();
      }
    });

    it("should route {}, out-of-range srid, and oversized WKT to structured VALIDATION_ERROR and reject unknown keys", async () => {
      expect(
        SpatialIndexSchema.safeParse({ tableName: "pts", badKey: true }).success,
      ).toBe(false);
      expect(
        GeometryTransformSchema.safeParse({
          operation: "centroid",
          geometry1: "POINT(0 0)",
          badKey: true,
        }).success,
      ).toBe(false);
      expect(
        SpatialIndexValidationSchema.safeParse({
          geometryColumn: "pts.geom",
        }).success,
      ).toBe(false);
      expect(
        SpatialIndexCodeModeValidationSchema.safeParse({
          geometryColumn: "pts.geom",
        }).success,
      ).toBe(true);
      expect(
        GeometryTransformValidationSchema.safeParse({
          op: "buffer",
          wkt: "POINT(0 0)",
          radius: 1,
          tolerance: 0.05,
        }).success,
      ).toBe(true);
      expect(
        GeometryTransformSchema.safeParse({
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: "1",
        }).success,
      ).toBe(false);
      expect(
        GeometryTransformCodeModeValidationSchema.safeParse({
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: "1",
        }).success,
      ).toBe(true);
      expect(
        GeometryTransformValidationSchema.safeParse({
          operation: "centroid",
          geometry1: "",
        }).success,
      ).toBe(false);
      expect(
        GeometryTransformValidationSchema.safeParse({
          operation: "centroid",
          geometry1: "   ",
        }).success,
      ).toBe(false);

      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const emptyIdx = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {},
          }),
        );
        expect(emptyIdx["success"]).toBe(false);
        expect(emptyIdx["code"]).toBe("VALIDATION_ERROR");
        expect(emptyIdx["category"]).toBe("validation");
        expect(emptyIdx["recoverable"]).toBe(false);
        expect(JSON.stringify(emptyIdx)).not.toMatch(/received symbol/i);

        const emptyTx = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {},
          }),
        );
        expect(emptyTx["success"]).toBe(false);
        expect(emptyTx["code"]).toBe("VALIDATION_ERROR");
        expect(emptyTx["category"]).toBe("validation");
        expect(emptyTx["recoverable"]).toBe(false);
        expect(JSON.stringify(emptyTx)).not.toMatch(/received symbol/i);

        const missingGeomTx = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: { operation: "centroid" },
          }),
        );
        expect(missingGeomTx["success"]).toBe(false);
        expect(missingGeomTx["code"]).toBe("VALIDATION_ERROR");
        expect(JSON.stringify(missingGeomTx)).not.toMatch(/received symbol/i);

        const stringDistTx = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "buffer",
              geometry1: "POINT(0 0)",
              distance: "1",
            },
          }),
        );
        expect(stringDistTx["success"]).toBe(false);
        expect(stringDistTx["code"]).toBe("VALIDATION_ERROR");
        expect(JSON.stringify(stringDistTx)).not.toMatch(/received symbol/i);

        const badSrid = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "buffer",
              geometry1: "POINT(0 0)",
              srid: -2,
            },
          }),
        );
        expect(badSrid["success"]).toBe(false);
        expect(badSrid["code"]).toBe("VALIDATION_ERROR");
        expect(badSrid["category"]).toBe("validation");
        expect(badSrid["recoverable"]).toBe(false);

        const oversizedWkt = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "centroid",
              geometry1: `POINT(${"0 ".repeat(26000)}0)`,
            },
          }),
        );
        expect(oversizedWkt["success"]).toBe(false);
        expect(oversizedWkt["code"]).toBe("VALIDATION_ERROR");
        expect(oversizedWkt["recoverable"]).toBe(false);

        const unknownIdxKey = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: { tableName: "pts", extraField: true },
          }),
        );
        expect(unknownIdxKey["success"]).toBe(false);
        expect(unknownIdxKey["code"]).toBe("VALIDATION_ERROR");

        const unknownTxKey = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "centroid",
              geometry1: "POINT(0 0)",
              extraField: true,
            },
          }),
        );
        expect(unknownTxKey["success"]).toBe(false);
        expect(unknownTxKey["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await close();
      }
    });

    it("should reject non-plain objects, dirty containers, Symbol keys, and prototype-pollution keys with VALIDATION_ERROR", async () => {
      const idxFn = toolsMap.get("sqlite_spatialite_index");
      const txFn = toolsMap.get("sqlite_spatialite_transform");
      expect(idxFn).toBeDefined();
      expect(txFn).toBeDefined();
      if (!idxFn || !txFn) return;

      const dirtyMap = Object.assign(new Map([["tableName", "pts"]]), {
        extra: 1,
      });
      const dirtyArrWrapper = Object.assign([{ tableName: "pts" }], {
        evil: true,
      });
      const dirtySetWrapper = Object.assign(new Set([{ tableName: "pts" }]), {
        evil: true,
      });
      const dirtyFieldSet = Object.assign(new Set(["pts"]), { evil: true });
      const symIdxObj: Record<PropertyKey, unknown> = {
        tableName: "pts",
        [Symbol("hidden")]: 1,
      };
      const symGeoObj: Record<PropertyKey, unknown> = {
        type: "Point",
        coordinates: [0, 0],
        [Symbol("hidden")]: 1,
      };
      const protoIdxObj = JSON.parse(
        '{"tableName":"pts","__proto__":{"polluted":true}}',
      ) as unknown;
      const protoGeoObj = JSON.parse(
        '{"type":"Point","coordinates":[0,0],"__proto__":{"polluted":true}}',
      ) as unknown;
      const dirtyCoords = Object.assign([0, 0], { evil: true });

      const sharedBadPayloads: unknown[] = [
        new Date(),
        /regex/,
        new Uint8Array([1, 2]),
        Buffer.from("abc"),
        new DataView(new ArrayBuffer(4)),
        new ArrayBuffer(4),
        new Error("err"),
        new URL("https://example.com"),
        new CustomInputParam(),
        "places",
        42,
        ["places"],
        new Set(["places"]),
        [{ tableName: "a" }, { tableName: "b" }],
        dirtyMap,
        dirtyArrWrapper,
        dirtySetWrapper,
        symIdxObj,
        protoIdxObj,
        { constructor: 1 },
        { prototype: 1 },
        new Map([["__proto__", 1]]),
        new Map([["constructor", 1]]),
        { tableName: dirtyFieldSet },
        { tableName: "pts", unknownField: "x" },
      ];

      for (const bad of sharedBadPayloads) {
        const idxRes = (await idxFn(bad, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(idxRes["success"], "index accepted bad payload").toBe(false);
        expect(idxRes["code"]).toBe("VALIDATION_ERROR");
        expect(idxRes["recoverable"]).toBe(false);
        expect(JSON.stringify(idxRes)).not.toMatch(/received symbol/i);

        const txRes = (await txFn(bad, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(txRes["success"], "transform accepted bad payload").toBe(false);
        expect(txRes["code"]).toBe("VALIDATION_ERROR");
        expect(txRes["recoverable"]).toBe(false);
        expect(JSON.stringify(txRes)).not.toMatch(/received symbol/i);
      }

      for (const badNullishOrNonFinite of [
        null,
        { operation: "buffer", geometry1: "POINT(0 0)", distance: Number.NaN },
        {
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: 1,
          radius: Number.POSITIVE_INFINITY,
        },
        {
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: 1,
          radius: Number.NaN,
        },
        {
          operation: "centroid",
          geometry1: "POINT(0 0)",
          geometry2: "   ",
        },
        { operation: "buffer", geometry1: "POINT(0 0)", distance: "1" },
      ]) {
        const txDirectRes = (await txFn(
          badNullishOrNonFinite,
          createMockContext(),
        )) as Record<string, unknown>;
        expect(txDirectRes["success"]).toBe(false);
        expect(txDirectRes["code"]).toBe("VALIDATION_ERROR");
        expect(txDirectRes["recoverable"]).toBe(false);
        expect(JSON.stringify(txDirectRes)).not.toMatch(/received symbol/i);
      }

      for (const badCodeMode of [null, new Date(), new Error("err")]) {
        const cmIdxErr = (await idxFn(badCodeMode, {
          ...createMockContext(),
          isCodeMode: true,
        })) as Record<string, unknown>;
        expect(cmIdxErr["success"]).toBe(false);
        expect(cmIdxErr["code"]).toBe("VALIDATION_ERROR");
        expect(JSON.stringify(cmIdxErr)).not.toMatch(/received symbol/i);

        const cmTxErr = (await txFn(badCodeMode, {
          ...createMockContext(),
          isCodeMode: true,
        })) as Record<string, unknown>;
        expect(cmTxErr["success"]).toBe(false);
        expect(cmTxErr["code"]).toBe("VALIDATION_ERROR");
        expect(JSON.stringify(cmTxErr)).not.toMatch(/received symbol/i);
      }

      const circularGeo: Record<string, unknown> = {
        type: "Point",
        coordinates: [0, 0],
      };
      circularGeo["self"] = circularGeo;

      const badGeoPayloads: unknown[] = [
        { operation: "centroid", geometry1: symGeoObj },
        { operation: "centroid", geometry1: protoGeoObj },
        { operation: "centroid", geometry1: circularGeo },
        {
          operation: "centroid",
          geometry1: { type: "Point", coordinates: dirtyCoords },
        },
        {
          operation: "centroid",
          geometry1: { type: "Point", coordinates: [10n, 20] },
        },
        {
          operation: "centroid",
          geometry1: { type: "Feature", geometry: new Date() },
        },
        {
          operation: "centroid",
          geometry1: new CustomInputParam(),
        },
      ];

      for (const badGeo of badGeoPayloads) {
        const res = (await txFn(badGeo, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
      }

      for (const badDirectIdx of [
        new Map([["tableName", "pts"]]),
        [{ tableName: "pts" }],
        new Set([{ tableName: "pts" }]),
        { tableName: ["pts"], action: "check" },
        { tableName: "pts", action: ["check"] },
        { tableName: "", tbl: "pts", action: "check" },
        { tableName: "pts", tbl: 123, action: "check" },
        { tableName: "pts", action: "   " },
        { tableName: "pts", action: "" },
        { tableName: "pts", geometryColumn: "   ", action: "check" },
        { tableName: "pts", action: '"check"' },
        { geometryColumn: "pts.geom", action: "check" },
      ]) {
        const res = (await idxFn(badDirectIdx, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
      }

      for (const badDirectTx of [
        new Map([
          ["operation", "centroid"],
          ["geometry1", "POINT(0 0)"],
        ]),
        { operation: ["centroid"], geometry1: "POINT(0 0)" },
        { operation: "centroid", geometry1: ["POINT(0 0)"] },
        { operation: "", op: "centroid", geometry1: "POINT(0 0)" },
        { operation: "centroid", geometry1: "POINT(0 0)", geometry2: "   " },
        { operation: "buffer", geometry1: "POINT(0 0)", distance: "1" },
        { operation: "buffer", geometry1: "POINT(0 0)", srid: 4326n },
        { operation: "buffer", geometry1: "POINT(0 0)", distance: 1, radius: "bad" },
        { operation: '"centroid"', geometry1: "POINT(0 0)" },
        { operation: "st-buffer", geometry1: "POINT(0 0)", distance: 0.1 },
      ]) {
        const res = (await txFn(badDirectTx, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
      }
    });
  });

  describe("Live MCP InMemoryTransport & Code Mode Parity", () => {
    it("should auto-detect single registered custom geometry column when omitted and drop/check over McpServer", async () => {
      expect(spatialiteAvailable).toBe(true);
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "mcp_custom_poly",
            geometryColumn: "boundary",
            geometryType: "POLYGON",
            srid: 4326,
          },
        });
        await adapter.executeWriteQuery(
          "INSERT INTO mcp_custom_poly (boundary) VALUES (GeomFromText('POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))', 4326))",
        );

        const created = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tbl: "mcp_custom_poly",
              op: "CREATE",
            },
          }),
        );
        expect(created["success"]).toBe(true);
        expect(created["action"]).toBe("create");
        expect(created["indexed"]).toBe(true);
        expect(String(created["message"])).toContain("mcp_custom_poly.boundary");

        const checked = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "mcp_custom_poly",
              mode: "check",
            },
          }),
        );
        expect(checked["success"]).toBe(true);
        expect(checked["indexed"]).toBe(true);
        expect(checked["valid"]).toBe(true);

        const dropped = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "mcp_custom_poly",
              act: "drop",
            },
          }),
        );
        expect(dropped["success"]).toBe(true);
        expect(dropped["indexed"]).toBe(false);

        const droppedAgain = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "mcp_custom_poly",
              action: "drop",
            },
          }),
        );
        expect(droppedAgain["success"]).toBe(true);
        expect(droppedAgain["alreadyDropped"]).toBe(true);
      } finally {
        await close();
      }
    });

    it("should handle GeoJSON objects, parse error wording, SRID mismatch, empty results, and Code Mode parity", async () => {
      expect(spatialiteAvailable).toBe(true);
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const bufGeoJson = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              op: "ST_Buffer",
              geometry: { type: "Point", coordinates: [0, 0] },
              width: 1,
              tolerance: 0.05,
              epsg: 3857,
            },
          }),
        );
        expect(bufGeoJson["success"]).toBe(true);
        expect(bufGeoJson["operation"]).toBe("buffer");
        expect(String(bufGeoJson["result"])).toContain("POLYGON");

        const badGeoJson = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "centroid",
              geometry1: { type: "Point", coordinates: [] },
            },
          }),
        );
        expect(badGeoJson["success"]).toBe(false);
        expect(badGeoJson["code"]).toBe("VALIDATION_ERROR");
        expect(String(badGeoJson["error"])).toContain("GeoJSON");

        const mismatch = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "intersection",
              geometry1: "SRID=3857;POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))",
              target: "SRID=27700;POLYGON((1 1, 3 1, 3 3, 1 3, 1 1))",
            },
          }),
        );
        expect(mismatch["success"]).toBe(false);
        expect(mismatch["code"]).toBe("VALIDATION_ERROR");
        expect(String(mismatch["error"])).toContain("SRID mismatch");

        const emptyDisjoint = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "intersection",
              geometry1: "POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))",
              geometry2: "POLYGON((5 5, 6 5, 6 6, 5 6, 5 5))",
            },
          }),
        );
        expect(emptyDisjoint["success"]).toBe(true);
        expect(emptyDisjoint["operation"]).toBe("intersection");
        expect(emptyDisjoint["result"]).toBeUndefined();

        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "cm_pts",
            geometryColumn: "shape",
            geometryType: "POINT",
            srid: 4326,
          },
        });
        const geoApi = createSqliteApi(adapter.getToolDefinitions()).geo as {
          spatialiteIndex: (...args: unknown[]) => Promise<unknown>;
          spatialiteTransform: (...args: unknown[]) => Promise<unknown>;
        };
        const cmIdx = (await geoApi.spatialiteIndex(
          "cm_pts",
          "create",
          "shape",
        )) as Record<string, unknown>;
        expect(cmIdx["success"]).toBe(true);
        expect(cmIdx["indexed"]).toBe(true);

        const cmTx = (await geoApi.spatialiteTransform(
          "centroid",
          { type: "Polygon", coordinates: [[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]] },
        )) as Record<string, unknown>;
        expect(cmTx["success"]).toBe(true);
        expect(String(cmTx["result"])).toContain("POINT(1 1)");

        // Code Mode retains shorthands, quoted/hyphenated operations, string numbers, and string GeoJSON coordinates
        const cmIdxShorthand = (await geoApi.spatialiteIndex({
          geometryColumn: "cm_pts.shape",
          action: '"check"',
        })) as Record<string, unknown>;
        expect(cmIdxShorthand["success"]).toBe(true);
        expect(cmIdxShorthand["indexed"]).toBe(true);

        const cmTxCoerced = (await geoApi.spatialiteTransform({
          op: '"st-buffer"',
          geom: { type: "Point", coordinates: ["0", "0"] },
          distance: "0.01",
          epsg: "4326",
        })) as Record<string, unknown>;
        expect(cmTxCoerced["success"]).toBe(true);
        expect(cmTxCoerced["operation"]).toBe("buffer");
        expect(String(cmTxCoerced["result"])).toContain("POLYGON");

        // Direct MCP over McpServer rejects blank actions/columns, blank canonical overrides,
        // quoted actions/ops, hyphenated st- ops, string-coerced numbers, and Code Mode shorthands
        for (const gatedIdxArgs of [
          { tableName: "cm_pts", action: "   " },
          { tableName: "cm_pts", action: "" },
          { tableName: "cm_pts", geometryColumn: "   ", action: "check" },
          { tableName: "", tbl: "cm_pts", action: "check" },
          { tableName: "cm_pts", schema: "", db: "main", action: "check" },
          { tableName: "cm_pts", action: '"check"' },
          { geometryColumn: "cm_pts.shape", action: "check" },
          { tableName: "cm_pts.shape", action: "check" },
        ]) {
          const gatedIdxRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_index",
              arguments: gatedIdxArgs,
            }),
          );
          expect(gatedIdxRes["success"]).toBe(false);
          expect(gatedIdxRes["code"]).toBe("VALIDATION_ERROR");
          expect(gatedIdxRes["recoverable"]).toBe(false);
        }

        for (const gatedTxArgs of [
          { operation: "", op: "centroid", geometry1: "POINT(0 0)" },
          { operation: "centroid", geometry1: "" },
          { operation: "centroid", geometry1: "   ", wkt: "POINT(0 0)" },
          { operation: "centroid", geometry1: "POINT(0 0)", geometry2: "   " },
          { operation: '"centroid"', geometry1: "POINT(0 0)" },
          { operation: "st-buffer", geometry1: "POINT(0 0)", distance: 0.1 },
          { operation: "buffer", geometry1: "POINT(0 0)", distance: "0.1" },
          { operation: "buffer", geometry1: "POINT(0 0)", srid: "4326" },
          { operation: "centroid", geometry1: { type: "Point", coordinates: ["1", "2"] } },
        ]) {
          const gatedTxRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_transform",
              arguments: gatedTxArgs,
            }),
          );
          expect(gatedTxRes["success"]).toBe(false);
          expect(gatedTxRes["code"]).toBe("VALIDATION_ERROR");
          expect(gatedTxRes["category"]).toBe("validation");
          expect(JSON.stringify(gatedTxRes)).not.toMatch(/received symbol/i);
        }

        // JSON-string GeoJSON containing prototype-pollution keys must fail in both Direct MCP and Code Mode
        const unsafeGeoJsonPayloads = [
          {
            operation: "centroid",
            geometry1:
              '{"type":"Point","coordinates":[0,0],"__proto__":{"polluted":true}}',
          },
          {
            operation: "centroid",
            geometry1:
              '{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]},"properties":{"__proto__":{"admin":true}}}',
          },
          {
            operation: "intersection",
            geometry1: "POLYGON((0 0, 2 0, 2 2, 0 2, 0 0))",
            geometry2:
              '{"type":"Polygon","coordinates":[[[1,1],[3,1],[3,3],[1,3],[1,1]]],"constructor":{"polluted":true}}',
          },
          {
            operation: "centroid",
            geometry1:
              '{"type":"FeatureCollection","features":[{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]},"properties":{"prototype":{"x":1}}}]}',
          },
        ];
        for (const unsafePayload of unsafeGeoJsonPayloads) {
          const directUnsafe = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_transform",
              arguments: unsafePayload,
            }),
          );
          expect(directUnsafe["success"]).toBe(false);
          expect(directUnsafe["code"]).toBe("VALIDATION_ERROR");
          expect(directUnsafe["recoverable"]).toBe(false);
          expect(String(directUnsafe["error"])).toContain("Unsafe property key");

          const cmUnsafe = (await geoApi.spatialiteTransform(
            unsafePayload,
          )) as Record<string, unknown>;
          expect(cmUnsafe["success"]).toBe(false);
          expect(cmUnsafe["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmUnsafe["error"])).toContain("Unsafe property key");
        }

        // Valid RFC 7946 foreign members on GeoJSON strings remain supported
        const foreignMemberOk = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_transform",
            arguments: {
              operation: "centroid",
              geometry1:
                '{"type":"Feature","id":"pt-1","geometry":{"type":"Point","coordinates":[3,4]},"properties":{"title":"ok"}}',
            },
          }),
        );
        expect(foreignMemberOk["success"]).toBe(true);
        expect(foreignMemberOk["result"]).toBe("POINT(3 4)");

        // Mixed-case table/column and empty spatial table round-trip over McpServer
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "McpMixedCase",
            geometryColumn: "ShapeCol",
            geometryType: "POINT",
            srid: 4326,
          },
        });
        const mixedCreate = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "mcpmixedcase",
              geometryColumn: "shapecol",
              action: "create",
            },
          }),
        );
        expect(mixedCreate["success"]).toBe(true);
        expect(mixedCreate["indexed"]).toBe(true);

        const mixedCheck = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "McpMixedCase",
              geometryColumn: "ShapeCol",
              action: "check",
            },
          }),
        );
        expect(mixedCheck["success"]).toBe(true);
        expect(mixedCheck["indexed"]).toBe(true);
        expect(mixedCheck["valid"]).toBe(true);

        const mixedDrop = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "mcpmixedcase",
              geometryColumn: "shapecol",
              action: "drop",
            },
          }),
        );
        expect(mixedDrop["success"]).toBe(true);
        expect(mixedDrop["indexed"]).toBe(false);

        // Existing literal dotted table must return VALIDATION_ERROR rather than splitting into table='dot' TABLE_NOT_FOUND
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.test" ("my.col" TEXT)',
        );
        const dottedRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_index",
            arguments: {
              tableName: "dot.test",
              action: "check",
            },
          }),
        );
        expect(dottedRes["success"]).toBe(false);
        expect(dottedRes["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await close();
      }
    });
  });
});
