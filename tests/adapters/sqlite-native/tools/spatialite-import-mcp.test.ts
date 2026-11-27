import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SpatialImportCodeModeValidationSchema,
  SpatialImportSchema,
  SpatialImportValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/spatialite/schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomImportParam {
  tableName = "places";
  format = "wkt";
  data = "POINT(0 0)";
}

function createMockContext(): RequestContext {
  return {
    requestId: "test-geo-part6-mcp",
    timestamp: new Date(),
  };
}

async function createGeoMcpHarness(adapter: NativeSqliteAdapter): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-geo-part6-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo,-codemode"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part6-test-client",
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

describe("Dual-Schema & Hardening for sqlite_spatialite_import", () => {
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
    it("should emit pure strict JSON Schema with descriptions, zero defaults, and zero required fields", async () => {
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const listed = await client.listTools();
        const importTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_import",
        );

        expect(importTool).toBeDefined();
        const importSchema = importTool?.inputSchema as Record<string, unknown>;
        expect(importSchema["additionalProperties"]).toBe(false);
        expect(importSchema["required"]).toBeUndefined();

        const props = importSchema["properties"] as Record<
          string,
          Record<string, unknown>
        >;
        for (const key of [
          "tableName",
          "table",
          "tbl",
          "name",
          "sourceTable",
          "targetTable",
          "target",
          "table_name",
          "source_table",
          "target_table",
          "schema",
          "database",
          "db",
          "alias",
          "format",
          "type",
          "sourceFormat",
          "inputFormat",
          "source_format",
          "input_format",
          "data",
          "geometry",
          "geom",
          "wkt",
          "geojson",
          "value",
          "input",
          "geometryColumn",
          "geomColumn",
          "geomCol",
          "column",
          "col",
          "columnName",
          "colName",
          "geometry_column",
          "geom_column",
          "column_name",
          "col_name",
          "srid",
          "epsg",
          "crs",
          "srs",
          "additionalData",
          "properties",
          "attributes",
          "values",
          "extra",
          "extraData",
          "additionalColumns",
          "otherColumns",
          "additional_data",
          "extra_data",
          "additional_columns",
          "other_columns",
        ]) {
          expect(props[key], `import schema missing ${key}`).toBeDefined();
          expect(typeof props[key]?.["description"]).toBe("string");
          expect(props[key]?.["default"]).toBeUndefined();
        }

        expect(Array.isArray(props["data"]?.["anyOf"])).toBe(true);
        expect((props["data"]?.["anyOf"] as unknown[]).length).toBe(2);
        expect(props["srid"]?.["type"]).toBe("number");
        expect(Array.isArray(props["additionalData"]?.["anyOf"])).toBe(true);

        const directJson = z.toJSONSchema(SpatialImportSchema, {
          io: "input",
        }) as Record<string, unknown>;
        expect(directJson["additionalProperties"]).toBe(false);
        expect(directJson["required"]).toBeUndefined();
      } finally {
        await close();
      }
    });

    it("should route {}, out-of-range/float srid, and invalid inputs to structured VALIDATION_ERROR and reject unknown keys", async () => {
      expect(
        SpatialImportSchema.safeParse({
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          extraField: true,
        }).success,
      ).toBe(false);
      expect(
        SpatialImportValidationSchema.safeParse({
          tbl: "pts",
          wkt: "POINT(0 0)",
          epsg: 4326,
          extra: { label: "a" },
        }).success,
      ).toBe(true);
      expect(
        SpatialImportValidationSchema.safeParse({
          tbl: "pts",
          wkt: "POINT(0 0)",
          epsg: "4326",
          extra: { label: "a" },
        }).success,
      ).toBe(false);
      expect(
        SpatialImportCodeModeValidationSchema.safeParse({
          tbl: "pts",
          wkt: "POINT(0 0)",
          epsg: "4326",
          extra: { label: "a" },
        }).success,
      ).toBe(true);

      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        const emptyResRaw = await client.callTool({
          name: "sqlite_spatialite_import",
          arguments: {},
        });
        expect((emptyResRaw as { isError?: boolean }).isError).not.toBe(true);
        const emptyRes = parseMcpTextJson(emptyResRaw);
        expect(emptyRes["success"]).toBe(false);
        expect(emptyRes["code"]).toBe("VALIDATION_ERROR");
        expect(emptyRes["category"]).toBe("validation");
        expect(emptyRes["recoverable"]).toBe(false);

        for (const badSrid of [-2, 10000000, 4326.5]) {
          const sridResRaw = await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "pts",
              format: "wkt",
              data: "POINT(0 0)",
              srid: badSrid,
            },
          });
          expect((sridResRaw as { isError?: boolean }).isError).not.toBe(true);
          const sridRes = parseMcpTextJson(sridResRaw);
          expect(sridRes["success"]).toBe(false);
          expect(sridRes["code"]).toBe("VALIDATION_ERROR");
          expect(sridRes["category"]).toBe("validation");
          expect(sridRes["recoverable"]).toBe(false);
        }

        const badAddJsonRaw = await client.callTool({
          name: "sqlite_spatialite_import",
          arguments: {
            tableName: "pts",
            format: "wkt",
            data: "POINT(0 0)",
            additionalData: "{not-valid-json",
          },
        });
        expect((badAddJsonRaw as { isError?: boolean }).isError).not.toBe(true);
        const badAddJson = parseMcpTextJson(badAddJsonRaw);
        expect(badAddJson["success"]).toBe(false);
        expect(badAddJson["code"]).toBe("VALIDATION_ERROR");
        expect(badAddJson["recoverable"]).toBe(false);

        const unknownKeyRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "pts",
              format: "wkt",
              data: "POINT(0 0)",
              extraField: true,
            },
          }),
        );
        expect(unknownKeyRes["success"]).toBe(false);
        expect(unknownKeyRes["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await close();
      }
    });

    it("should reject non-plain objects, dirty containers, Symbol keys, and prototype-pollution keys while preserving binary/Date column values", async () => {
      const impFn = toolsMap.get("sqlite_spatialite_import");
      expect(impFn).toBeDefined();
      if (!impFn) return;

      const dirtyMap = Object.assign(
        new Map([
          ["tableName", "pts"],
          ["format", "wkt"],
          ["data", "POINT(0 0)"],
        ]),
        { extra: 1 },
      );
      const dirtyArrWrapper = Object.assign(
        [{ tableName: "pts", format: "wkt", data: "POINT(0 0)" }],
        { evil: true },
      );
      const dirtySetWrapper = Object.assign(
        new Set([{ tableName: "pts", format: "wkt", data: "POINT(0 0)" }]),
        { evil: true },
      );
      const dirtyDataArr = Object.assign(["POINT(0 0)"], { evil: true });
      const dirtyAddSet = Object.assign(new Set([{ name: "x" }]), { evil: true });
      const symTop: Record<PropertyKey, unknown> = {
        tableName: "pts",
        format: "wkt",
        data: "POINT(0 0)",
        [Symbol("hidden")]: 1,
      };
      const symGeo: Record<PropertyKey, unknown> = {
        type: "Point",
        coordinates: [0, 0],
        [Symbol("hidden")]: 1,
      };
      const symProp: Record<PropertyKey, unknown> = {
        label: "ok",
        [Symbol("hidden")]: 1,
      };
      const protoPayload = JSON.parse(
        '{"tableName":"pts","format":"wkt","data":"POINT(0 0)","__proto__":{"polluted":true}}',
      ) as Record<string, unknown>;
      const nestedProtoAdd = JSON.parse(
        '{"meta":{"__proto__":{"polluted":true}}}',
      ) as Record<string, unknown>;
      const circularGeo: Record<string, unknown> = {
        type: "Point",
        coordinates: [0, 0],
      };
      circularGeo["self"] = circularGeo;
      const circularAdd: Record<string, unknown> = { label: "ok" };
      circularAdd["self"] = circularAdd;

      const badPayloads: unknown[] = [
        new CustomImportParam(),
        dirtyMap,
        dirtyArrWrapper,
        dirtySetWrapper,
        new Map([
          ["tableName", "pts"],
          ["format", "wkt"],
          ["data", "POINT(0 0)"],
        ]),
        [{ tableName: "pts", format: "wkt", data: "POINT(0 0)" }],
        new Set([{ tableName: "pts", format: "wkt", data: "POINT(0 0)" }]),
        { tableName: ["pts"], format: "wkt", data: "POINT(0 0)" },
        { tableName: new Set(["pts"]), format: "wkt", data: "POINT(0 0)" },
        { tableName: "pts", format: ["wkt"], data: "POINT(0 0)" },
        { tableName: "pts", format: "wkt", data: ["POINT(0 0)"] },
        { tableName: "pts", format: "wkt", data: "POINT(0 0)", srid: "4326" },
        { tableName: "pts", format: "wkt", data: "POINT(0 0)", srid: 4326n },
        {
          tableName: "pts",
          format: "geojson",
          data: { type: "Point", coordinates: [1n, 2] },
        },
        {
          tableName: "pts",
          format: "geojson",
          data: { type: "Point", coordinates: [Number.NaN, 2] },
        },
        { tableName: "pts", format: "geojson", data: circularGeo },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: circularAdd,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: new Map([["label", "x"]]),
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: new Set([{ label: "x" }]),
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: "",
        },
        symTop,
        protoPayload,
        { tableName: "pts", format: "wkt", data: dirtyDataArr },
        { tableName: "pts", format: "geojson", data: symGeo },
        {
          tableName: "pts",
          format: "geojson",
          data: {
            type: "Feature",
            geometry: new CustomImportParam(),
            properties: {},
          },
        },
        {
          tableName: "pts",
          format: "geojson",
          data: {
            type: "Feature",
            geometry: { type: "Point", coordinates: [0, 0] },
            properties: symProp,
          },
        },
        {
          tableName: "pts",
          format: "geojson",
          data: {
            type: "Feature",
            geometry: { type: "Point", coordinates: [0, 0] },
            properties: { custom: new CustomImportParam() },
          },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: dirtyAddSet,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: new CustomImportParam(),
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: symProp,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: nestedProtoAdd,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: '{"__proto__":{"admin":true}}',
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          schema: 123,
        },
        null,
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          srid: 4326,
          epsg: Number.NaN,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          srid: 4326,
          crs: Number.POSITIVE_INFINITY,
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { constructor: 1 },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { prototype: 1 },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: '{"constructor":{"admin":true}}',
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: {
            raw_blob: Object.assign(Buffer.from([1, 2]), { evil: true }),
          },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: {
            raw_blob: Object.assign(new Uint8Array([1, 2]), { evil: true }),
          },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: {
            raw_blob: Object.assign(new ArrayBuffer(4), { evil: true }),
          },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: {
            created_at: Object.assign(new Date("2026-01-01T00:00:00.000Z"), {
              evil: true,
            }),
          },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { raw_blob: new Int32Array([1, 2]) },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { raw_blob: new Float32Array([1.5]) },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { raw_blob: new DataView(new ArrayBuffer(4)) },
        },
        {
          tableName: "pts",
          format: "wkt",
          data: "POINT(0 0)",
          additionalData: { meta: { bad: Number.NaN } },
        },
        {
          tableName: "pts",
          format: "geojson",
          data: {
            type: "Feature",
            geometry: { type: "Point", coordinates: [0, 0] },
            properties: { meta: [Number.POSITIVE_INFINITY] },
          },
        },
        {
          tableName: "pts",
          format: "geojson",
          data: '{"type":"Feature","geometry":{"type":"Point","coordinates":[0,0]},"properties":{"__proto__":{"admin":true}}}',
        },
        {
          tableName: "pts",
          format: "geojson",
          data: '{"type":"Point","coordinates":[0,0],"constructor":{"polluted":true}}',
        },
      ];

      for (const payload of badPayloads) {
        const res = (await impFn(payload, createMockContext())) as Record<
          string,
          unknown
        >;
        expect(res["success"], `expected failure for payload`).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Code Mode symbol-leak regression assertions
      for (const badCm of [
        null,
        { tableName: "pts", format: "wkt", data: dirtyDataArr },
        { tableName: "pts", format: "wkt", data: "POINT(0 0)", additionalData: dirtyAddSet },
        new Map([["__proto__", "pts"]]),
      ]) {
        const cmErr = (await impFn(badCm, {
          ...createMockContext(),
          isCodeMode: true,
        })) as Record<string, unknown>;
        expect(cmErr["success"]).toBe(false);
        expect(cmErr["code"]).toBe("VALIDATION_ERROR");
        expect(String(cmErr["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      expect(spatialiteAvailable).toBe(true);
      const createFn = toolsMap.get("sqlite_spatialite_create_table");
      expect(createFn).toBeDefined();
      await createFn?.(
        {
          tableName: "imp_bin_tbl",
          geometryColumn: "geom",
          geometryType: "POINT",
          srid: 4326,
          additionalColumns: [
            { name: "raw_blob", type: "BLOB" },
            { name: "raw_buf", type: "BLOB" },
            { name: "created_at", type: "TEXT" },
          ],
        },
        createMockContext(),
      );

      const goodBinRes = (await impFn(
        {
          tableName: "imp_bin_tbl",
          format: "wkt",
          data: "POINT(1 2)",
          additionalData: {
            raw_blob: new Uint8Array([1, 2, 3]),
            raw_buf: Buffer.from([4, 5]),
            created_at: new Date("2026-01-01T00:00:00.000Z"),
          },
        },
        createMockContext(),
      )) as Record<string, unknown>;
      expect(goodBinRes["success"]).toBe(true);
      expect(goodBinRes["rowsAffected"]).toBe(1);
    });
  });

  describe("Live MCP InMemoryTransport & Custom Geometry Column Auto-Detection", () => {
    it("should auto-detect a single registered custom geometry column across WKT, GeoJSON, and empty FeatureCollection without overriding explicit missing columns", async () => {
      expect(spatialiteAvailable).toBe(true);
      const { client, close } = await createGeoMcpHarness(adapter);
      try {
        await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: {
            tableName: "mcp_custom_imp",
            geometryColumn: "shape",
            geometryType: "GEOMETRY",
            dimension: "XYZ",
            srid: 4326,
            additionalColumns: [
              { name: "label", type: "TEXT" },
              { name: "val", type: "REAL" },
            ],
          },
        });

        // 1. WKT with omitted geometryColumn auto-detects `shape`
        const wktAuto = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tbl: "mcp_custom_imp",
              wkt: "POINT Z(11 21 31)",
              properties: { label: "wkt_auto", val: 1.5 },
            },
          }),
        );
        expect(wktAuto["success"]).toBe(true);
        expect(wktAuto["rowsAffected"]).toBe(1);

        // 2. GeoJSON Feature object with omitted geometryColumn & omitted format auto-detects `shape`
        const geoAuto = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              data: {
                type: "Feature",
                geometry: { type: "Point", coordinates: [12, 22, 32] },
                properties: { label: "geo_auto", val: 2.5 },
              },
            },
          }),
        );
        expect(geoAuto["success"]).toBe(true);
        expect(geoAuto["rowsAffected"]).toBe(1);

        // 3. Empty FeatureCollection with omitted geometryColumn auto-detects `shape`
        const emptyFcAuto = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              geojson: { type: "FeatureCollection", features: [] },
              additionalData: '{"label": "empty_ok"}',
            },
          }),
        );
        expect(emptyFcAuto["success"]).toBe(true);
        expect(emptyFcAuto["rowsAffected"]).toBe(0);

        // 4. Empty FeatureCollection rejects additionalData containing auto-detected `shape` column
        const emptyFcDupGeom = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              geojson: '{"type":"FeatureCollection","features":[]}',
              additionalData: { shape: "POINT(0 0)" },
            },
          }),
        );
        expect(emptyFcDupGeom["success"]).toBe(false);
        expect(emptyFcDupGeom["code"]).toBe("VALIDATION_ERROR");

        // 5. Explicit wrong geometryColumn still fails with COLUMN_NOT_FOUND
        const explicitWrongCol = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              geometryColumn: "geom",
              format: "wkt",
              data: "POINT Z(1 2 3)",
            },
          }),
        );
        expect(explicitWrongCol["success"]).toBe(false);
        expect(explicitWrongCol["code"]).toBe("COLUMN_NOT_FOUND");

        // 6. Direct MCP does not split table.wrong_col shorthand (returns TABLE_NOT_FOUND);
        // Code Mode splits it (returns COLUMN_NOT_FOUND)
        const shorthandWrongColDirect = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp.wrong_col",
              format: "wkt",
              data: "POINT Z(1 2 3)",
            },
          }),
        );
        expect(shorthandWrongColDirect["success"]).toBe(false);
        expect(shorthandWrongColDirect["code"]).toBe("TABLE_NOT_FOUND");

        // 7. Direct MCP rejects omitted tableName with `col: "mcp_custom_imp.shape"`
        const directOmittedTblErr = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              schema: "main",
              col: "mcp_custom_imp.shape",
              wkt: "POINT Z(13 23 33)",
              extra: { label: "derived_col" },
            },
          }),
        );
        expect(directOmittedTblErr["success"]).toBe(false);
        expect(directOmittedTblErr["code"]).toBe("VALIDATION_ERROR");

        // 8. Code Mode parity with custom column, omitted geometryColumn, shorthand, and derived tableName
        const geoApi = createSqliteApi(adapter.getToolDefinitions()).geo as {
          spatialiteImport: (...args: unknown[]) => Promise<unknown>;
        };
        const cmRes = (await geoApi.spatialiteImport(
          "mcp_custom_imp",
          "wkt",
          "POINT Z(14 24 34)",
          { label: "cm_auto" },
        )) as Record<string, unknown>;
        expect(cmRes["success"]).toBe(true);
        expect(cmRes["rowsAffected"]).toBe(1);

        const cmDerivedRes = (await geoApi.spatialiteImport({
          schema: "main",
          col: "mcp_custom_imp.shape",
          wkt: "POINT Z(13 23 33)",
          extra: { label: "derived_col" },
        })) as Record<string, unknown>;
        expect(cmDerivedRes["success"]).toBe(true);
        expect(cmDerivedRes["rowsAffected"]).toBe(1);

        const cmShorthandWrongCol = (await geoApi.spatialiteImport({
          tableName: "mcp_custom_imp.wrong_col",
          format: "wkt",
          data: "POINT Z(1 2 3)",
        })) as Record<string, unknown>;
        expect(cmShorthandWrongCol["success"]).toBe(false);
        expect(cmShorthandWrongCol["code"]).toBe("COLUMN_NOT_FOUND");

        const cmCoercedRes = (await geoApi.spatialiteImport({
          tableName: "mcp_custom_imp",
          format: "geo_json",
          srid: "4326",
          data: { type: "Point", coordinates: ["15", "25", "35"] },
          additionalData: new Map([["label", "cm_coerced"]]),
        })) as Record<string, unknown>;
        expect(cmCoercedRes["success"]).toBe(true);
        expect(cmCoercedRes["rowsAffected"]).toBe(1);

        // 9. Direct MCP over McpServer rejects blank overrides, undocumented format variants,
        // string-coerced srid/coordinates, quoted/dotted schemas, and shifted (schema, table)
        for (const gatedArgs of [
          {
            tableName: "",
            tbl: "mcp_custom_imp",
            format: "wkt",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            schema: "",
            db: "main",
            format: "wkt",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            geometryColumn: "   ",
            format: "wkt",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            format: "",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            data: "   ",
            wkt: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            format: "wkt",
            data: "POINT Z(1 2 3)",
            additionalData: "",
          },
          {
            tableName: "mcp_custom_imp",
            format: '"wkt"',
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            format: "ewkt",
            data: "SRID=4326;POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            format: "geo_json",
            data: { type: "Point", coordinates: [1, 2, 3] },
          },
          {
            tableName: "mcp_custom_imp",
            format: "geo-json",
            data: { type: "Point", coordinates: [1, 2, 3] },
          },
          {
            tableName: "mcp_custom_imp",
            schema: '"main"',
            format: "wkt",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            schema: "main.sub",
            format: "wkt",
            data: "POINT Z(1 2 3)",
          },
          {
            tableName: "mcp_custom_imp",
            format: "geojson",
            data: { type: "Point", coordinates: ["1", "2", "3"] },
          },
        ]) {
          const gatedRes = parseMcpTextJson(
            await client.callTool({
              name: "sqlite_spatialite_import",
              arguments: gatedArgs,
            }),
          );
          expect(gatedRes["success"], `expected failure for ${JSON.stringify(gatedArgs)}`).toBe(false);
          expect(gatedRes["code"]).toBe("VALIDATION_ERROR");
          expect(gatedRes["category"]).toBe("validation");
          expect(gatedRes["recoverable"]).toBe(false);
          expect(String(gatedRes["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        const blankFormatRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              format: "",
              data: "POINT Z(1 2 3)",
            },
          }),
        );
        expect(String(blankFormatRes["error"] ?? "")).toContain(
          "Format cannot be empty or whitespace-only",
        );

        const blankDataRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              format: "wkt",
              data: "   ",
            },
          }),
        );
        expect(String(blankDataRes["error"] ?? "")).toContain(
          "Geometry data cannot be empty or whitespace-only",
        );

        const gatedSridStrRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              format: "wkt",
              data: "POINT Z(1 2 3)",
              srid: "4326",
            },
          }),
        );
        expect(gatedSridStrRes["success"]).toBe(false);
        expect(gatedSridStrRes["code"]).toBe("VALIDATION_ERROR");
        expect(gatedSridStrRes["category"]).toBe("validation");
        expect(String(gatedSridStrRes["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
        expect(String(gatedSridStrRes["error"] ?? "")).toMatch(
          /received string/i,
        );

        const protoJsonStringRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "mcp_custom_imp",
              format: "geojson",
              data: '{"type":"Feature","geometry":{"type":"Point","coordinates":[1,2,3]},"properties":{"__proto__":{"admin":true}}}',
            },
          }),
        );
        expect(protoJsonStringRes["success"]).toBe(false);
        expect(protoJsonStringRes["code"]).toBe("VALIDATION_ERROR");
        expect(protoJsonStringRes["recoverable"]).toBe(false);

        const directShiftedRes = parseMcpTextJson(
          await client.callTool({
            name: "sqlite_spatialite_import",
            arguments: {
              tableName: "main",
              geometryColumn: "mcp_custom_imp",
              format: "wkt",
              data: "POINT Z(1 2 3)",
            },
          }),
        );
        expect(directShiftedRes["success"]).toBe(false);
        expect(directShiftedRes["code"]).toBe("TABLE_NOT_FOUND");

        const countRes = await adapter.executeReadQuery(
          "SELECT COUNT(*) AS cnt FROM mcp_custom_imp WHERE shape IS NOT NULL",
        );
        expect(countRes.rows?.[0]?.["cnt"]).toBe(5);
      } finally {
        await close();
      }
    });
  });
});
