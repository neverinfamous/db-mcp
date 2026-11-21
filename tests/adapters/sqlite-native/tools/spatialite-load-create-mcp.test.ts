/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_spatialite_load` and
 * `sqlite_spatialite_create_table`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  CreateSpatialTableCodeModeValidationSchema,
  CreateSpatialTableSchema,
  CreateSpatialTableValidationSchema,
  LoadSpatialiteCodeModeValidationSchema,
  LoadSpatialiteSchema,
  LoadSpatialiteValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/spatialite/schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomSpatialParam {
  forceReload = true;
  tableName = "custom_tbl";
}

class EmptySpatialClass {}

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

async function createNativeMcpPair(adapter: NativeSqliteAdapter): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-geo-part3-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("geo,-codemode"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "geo-part3-test-client",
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

afterEach(() => {
  clearToolScopes();
});

describe("sqlite_spatialite_load and sqlite_spatialite_create_table dual schemas", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with explicit types, descriptions, and zero defaults", () => {
    expect(LoadSpatialiteSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateSpatialTableSchema).toBeInstanceOf(z.ZodObject);

    const loadJson = z.toJSONSchema(LoadSpatialiteSchema, { io: "input" });
    expect(loadJson.type).toBe("object");
    expect(loadJson.additionalProperties).toBe(false);
    expect(loadJson.required).toBeUndefined();
    const loadProps = loadJson.properties ?? {};
    expect(Object.keys(loadProps).sort()).toEqual([
      "force",
      "forceReload",
      "reload",
      "reloadExtension",
      "reload_extension",
    ]);
    for (const [key, prop] of Object.entries(loadProps)) {
      expect(isRecord(prop), `${key} should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(prop["type"]).toBe("boolean");
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const createJson = z.toJSONSchema(CreateSpatialTableSchema, {
      io: "input",
    });
    expect(createJson.type).toBe("object");
    expect(createJson.additionalProperties).toBe(false);
    expect(createJson.required).toBeUndefined();
    const createProps = createJson.properties ?? {};
    expect(Object.keys(createProps)).toEqual(
      expect.arrayContaining([
        "tableName",
        "table",
        "tbl",
        "name",
        "schema",
        "database",
        "db",
        "alias",
        "geometryColumn",
        "geomColumn",
        "column",
        "col",
        "geom",
        "geometry",
        "geometryType",
        "type",
        "geomType",
        "srid",
        "epsg",
        "crs",
        "srs",
        "dimension",
        "dim",
        "dims",
        "dimensions",
        "coordDimension",
        "additionalColumns",
        "columns",
        "extraColumns",
        "fields",
      ]),
    );
    for (const [key, prop] of Object.entries(createProps)) {
      expect(isRecord(prop), `${key} should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
        expect(typeof prop["type"]).toBe("string");
      }
    }

    const addColsProp = createProps["additionalColumns"];
    expect(isRecord(addColsProp)).toBe(true);
    if (isRecord(addColsProp) && isRecord(addColsProp["items"])) {
      const items = addColsProp["items"];
      expect(items["additionalProperties"]).toBe(false);
      if (isRecord(items["properties"])) {
        for (const [colKey, colProp] of Object.entries(items["properties"])) {
          expect(isRecord(colProp), `${colKey} should be an object`).toBe(true);
          if (isRecord(colProp)) {
            expect(colProp["type"]).toBe("string");
            expect(typeof colProp["description"]).toBe("string");
            expect("default" in colProp).toBe(false);
          }
        }
      }
    }
  });

  it("preserves pre-parse and validation idempotency across aliases without default clobbering", () => {
    const preLoadForce = LoadSpatialiteSchema.parse({ force: true });
    expect(preLoadForce).toEqual({ force: true });
    expect("forceReload" in preLoadForce).toBe(false);
    expect(LoadSpatialiteValidationSchema.parse(preLoadForce)).toEqual({
      forceReload: true,
    });

    const loadEmpty = LoadSpatialiteValidationSchema.parse(
      LoadSpatialiteSchema.parse({}),
    );
    expect(loadEmpty).toEqual({ forceReload: false });
    expect(LoadSpatialiteValidationSchema.parse(loadEmpty)).toEqual(loadEmpty);
    expect(LoadSpatialiteValidationSchema.parse(undefined)).toEqual({
      forceReload: false,
    });
    expect(LoadSpatialiteValidationSchema.safeParse(null).success).toBe(false);
    expect(LoadSpatialiteValidationSchema.safeParse(true).success).toBe(false);
    expect(LoadSpatialiteValidationSchema.safeParse([true]).success).toBe(
      false,
    );
    expect(
      LoadSpatialiteValidationSchema.safeParse(new Set(["true"])).success,
    ).toBe(false);
    expect(
      LoadSpatialiteValidationSchema.safeParse(new Map([["reload", true]]))
        .success,
    ).toBe(false);
    expect(
      LoadSpatialiteValidationSchema.safeParse({
        forceReload: "",
        force: true,
      }).success,
    ).toBe(false);
    expect(
      LoadSpatialiteValidationSchema.safeParse({
        forceReload: true,
        force: "bad",
      }).success,
    ).toBe(false);

    expect(LoadSpatialiteCodeModeValidationSchema.parse(null)).toEqual({
      forceReload: false,
    });
    expect(LoadSpatialiteCodeModeValidationSchema.parse(true)).toEqual({
      forceReload: true,
    });
    expect(LoadSpatialiteCodeModeValidationSchema.parse([true])).toEqual({
      forceReload: true,
    });
    expect(
      LoadSpatialiteCodeModeValidationSchema.parse(new Set(["true"])),
    ).toEqual({
      forceReload: true,
    });
    expect(
      LoadSpatialiteCodeModeValidationSchema.parse(new Map([["reload", true]])),
    ).toEqual({
      forceReload: true,
    });

    const preCreateMin = CreateSpatialTableSchema.parse({
      tableName: "places",
    });
    expect(preCreateMin).toEqual({ tableName: "places" });
    expect("geometryColumn" in preCreateMin).toBe(false);
    expect("geometryType" in preCreateMin).toBe(false);
    expect("srid" in preCreateMin).toBe(false);
    expect("dimension" in preCreateMin).toBe(false);
    expect("additionalColumns" in preCreateMin).toBe(false);

    const aliasedSample = {
      table: "regions",
      schema: "main",
      geomColumn: "boundary",
      type: "POLYGON",
      epsg: 3857,
      dims: "3D",
      columns: [
        { col: "title", dataType: "TEXT" },
        { name: "area_code", dtype: "INTEGER" },
        { name: "note" },
      ],
    };
    const preCreateAliased = CreateSpatialTableSchema.parse(aliasedSample);
    expect(preCreateAliased).toEqual(aliasedSample);

    const validated = CreateSpatialTableValidationSchema.parse(preCreateAliased);
    expect(validated).toEqual({
      tableName: "main.regions",
      geometryColumn: "boundary",
      geometryType: "POLYGON",
      srid: 3857,
      dimension: "3D",
      additionalColumns: [
        { name: "title", type: "TEXT" },
        { name: "area_code", type: "INTEGER" },
        { name: "note", type: "TEXT" },
      ],
    });
    expect(CreateSpatialTableValidationSchema.parse(validated)).toEqual(
      validated,
    );

    const mapSample = new Map<string, unknown>([
      ["tbl", "routes"],
      ["geometryType", "LINESTRING"],
      ["srs", -1],
      ["dim", "XYM"],
    ]);
    expect(CreateSpatialTableValidationSchema.safeParse(mapSample).success).toBe(
      false,
    );
    expect(CreateSpatialTableValidationSchema.safeParse(null).success).toBe(
      false,
    );
    expect(CreateSpatialTableCodeModeValidationSchema.parse(mapSample)).toEqual({
      tableName: "routes",
      geometryColumn: "geom",
      geometryType: "LINESTRING",
      srid: -1,
      dimension: "XYM",
      additionalColumns: [],
    });

    for (const schemaAlias of ["schema", "database", "db", "alias"] as const) {
      const preNullSchema = CreateSpatialTableSchema.parse({
        tableName: "null_schema_tbl",
        [schemaAlias]: null,
      });
      expect(
        CreateSpatialTableValidationSchema.parse(preNullSchema),
      ).toMatchObject({
        tableName: "null_schema_tbl",
        geometryColumn: "geom",
        geometryType: "POINT",
        srid: 4326,
        dimension: "XY",
      });
    }
    expect(
      LoadSpatialiteValidationSchema.parse({ forceReload: false, force: true }),
    ).toEqual({ forceReload: false });
    expect(
      CreateSpatialTableValidationSchema.parse({
        tableName: "canonical_tbl",
        table: "ignored_tbl",
      }),
    ).toMatchObject({ tableName: "canonical_tbl" });

    for (const badReg of [
      { tableName: "places", srid: "4326" },
      { tableName: "places", epsg: "4326" },
      { tableName: "places", crs: true },
      { tableName: "places", srs: {} },
    ]) {
      const regParsed = CreateSpatialTableSchema.safeParse(badReg);
      expect(regParsed.success).toBe(false);
      if (!regParsed.success) {
        expect(regParsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    expect(
      CreateSpatialTableValidationSchema.safeParse({
        tableName: "bad_schema_tbl",
        schema: "main",
        database: 123,
      }).success,
    ).toBe(false);
  });

  it("rejects non-plain objects, dirty containers, prototype pollution, and symbol keys with VALIDATION_ERROR", async () => {
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      const ctx: RequestContext = {
        requestId: "test-req-spatialite-dirty",
        timestamp: new Date(),
      };
      const tools = new Map(
        adapter
          .getToolDefinitions()
          .map((def) => [def.name, (p: unknown) => def.handler(p, ctx)]),
      );
      const loadFn = tools.get("sqlite_spatialite_load");
      const createFn = tools.get("sqlite_spatialite_create_table");
      expect(loadFn).toBeDefined();
      expect(createFn).toBeDefined();

      const dirtyLoadSet = Object.assign(new Set([true]), { evil: 1 });
      const dirtyLoadArr = Object.assign([true], { evil: 1 });
      const dirtyLoadMap = Object.assign(new Map([["force", true]]), {
        evil: 1,
      });
      const cycLoadObj: Record<string, unknown> = {};
      cycLoadObj["forceReload"] = cycLoadObj;
      const cycLoadSet = new Set<unknown>();
      cycLoadSet.add(cycLoadSet);
      const cycLoadArr: unknown[] = [];
      cycLoadArr.push(cycLoadArr);
      const sparseLoadArr = new Array<unknown>(1);
      const sparseColsArr = new Array<unknown>(1);

      const nonPlainInputs: unknown[] = [
        null,
        true,
        1,
        1n,
        "true",
        new Date(),
        /spatialite/,
        new Uint8Array([1, 2]),
        new Int32Array([1]),
        new DataView(new ArrayBuffer(4)),
        Buffer.from("spatialite"),
        new ArrayBuffer(8),
        new SharedArrayBuffer(8),
        new CustomSpatialParam(),
        new EmptySpatialClass(),
        new Error("boom"),
        new URL("https://example.com"),
        JSON.parse('{"__proto__":{"polluted":true}}'),
        { constructor: 1 },
        { prototype: 1 },
        { [Symbol("sym")]: true },
        { forceReload: new Date() },
        { forceReload: "true" },
        { forceReload: "", force: true },
        [true],
        [true, false],
        [new Date()],
        dirtyLoadArr,
        new Set(["true"]),
        new Set([true, false]),
        new Set([new EmptySpatialClass()]),
        dirtyLoadSet,
        new Map([["reload", true]]),
        new Map<unknown, unknown>([[123, true]]),
        new Map<unknown, unknown>([["__proto__", true]]),
        dirtyLoadMap,
        cycLoadObj,
        cycLoadSet,
        cycLoadArr,
      ];

      for (const bad of nonPlainInputs) {
        const parsed = LoadSpatialiteValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toMatch(/received symbol/i);
        }
        const res = (await loadFn?.(bad)) as Record<string, unknown>;
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      const dirtySet = new Set([{ name: "label", type: "TEXT" }]);
      Object.defineProperty(dirtySet, Symbol("dirty"), { value: 1 });
      const dirtyPropSet = Object.assign(
        new Set([{ name: "label", type: "TEXT" }]),
        { evil: 1 },
      );
      const dirtyCreateMap = Object.assign(
        new Map([["tableName", "places"]]),
        { evil: 1 },
      );
      const cycCreateObj: Record<string, unknown> = { tableName: "places" };
      cycCreateObj["additionalColumns"] = cycCreateObj;
      const cycCreateArr: unknown[] = [];
      cycCreateArr.push(cycCreateArr);

      const badCreateInputs: unknown[] = [
        null,
        {},
        "places",
        new Date(),
        /places/,
        new Uint8Array([1, 2]),
        new Int32Array([1]),
        new DataView(new ArrayBuffer(4)),
        Buffer.from("places"),
        new ArrayBuffer(8),
        new SharedArrayBuffer(8),
        new CustomSpatialParam(),
        new EmptySpatialClass(),
        new Error("boom"),
        new URL("https://example.com"),
        ["places"],
        new Set(["places"]),
        new Map([["tableName", "places"]]),
        dirtyCreateMap,
        JSON.parse('{"__proto__":{"polluted":true},"tableName":"places"}'),
        { constructor: 1, tableName: "places" },
        { prototype: 1, tableName: "places" },
        { [Symbol("sym")]: 1, tableName: "places" },
        new Map<unknown, unknown>([[123, "places"]]),
        new Map<unknown, unknown>([["__proto__", "places"]]),
        { tableName: "places", unknownField: true },
        { tableName: "places", srid: -2 },
        { tableName: "places", srid: 10000000 },
        { tableName: "places", srid: 4326.5 },
        { tableName: "places", srid: "4326" },
        { tableName: "places", srid: 4326n },
        { tableName: "places", srid: NaN },
        { tableName: "places", srid: Infinity },
        { tableName: "", table: "places" },
        { tableName: "places", geometryColumn: "", col: "shape" },
        { tableName: "places", geometryType: "", type: "POINT" },
        { tableName: "places", dimension: "", dim: "XY" },
        { tableName: "places", schema: "", database: "main" },
        { tableName: "places", additionalColumns: ["label TEXT"] },
        { tableName: "places", additionalColumns: { label: "TEXT" } },
        { tableName: "places", additionalColumns: [{ field: "x" }] },
        {
          tableName: "places",
          additionalColumns: [{ name: "", col: "x" }],
        },
        {
          tableName: "places",
          additionalColumns: [{ name: "x", type: "", dtype: "INTEGER" }],
        },
        { tableName: "places", additionalColumns: [new Date()] },
        {
          tableName: "places",
          additionalColumns: [{ [Symbol("col")]: 1, name: "a" }],
        },
        {
          tableName: "places",
          additionalColumns: [
            JSON.parse('{"__proto__":{"p":1},"name":"a","type":"TEXT"}'),
          ],
        },
        { tableName: "places", additionalColumns: dirtySet },
        { tableName: "places", additionalColumns: dirtyPropSet },
        cycCreateObj,
        { tableName: "places", additionalColumns: cycCreateArr },
      ];

      for (const bad of badCreateInputs) {
        const parsed = CreateSpatialTableValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toMatch(/received symbol/i);
        }
        const res = (await createFn?.(bad)) as Record<string, unknown>;
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      for (const badHandlerOnly of [
        { tableName: "places", geometryType: '"POINT"' },
        { tableName: "places", dimension: "'XY'" },
        { tableName: "places", schema: '"main"' },
        { tableName: "places", additionalColumns: [{ name: "a", type: '"TEXT"' }] },
      ]) {
        const res = (await createFn?.(badHandlerOnly)) as Record<
          string,
          unknown
        >;
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Code Mode must also reject dirty containers, cycles, prototype pollution, and Symbol keys
      const cmDefs = new Map(
        adapter
          .getToolDefinitions()
          .map((def) => [
            def.name,
            (p: unknown) => def.handler(p, { ...ctx, isCodeMode: true }),
          ]),
      );
      const cmLoadFn = cmDefs.get("sqlite_spatialite_load");
      const cmCreateFn = cmDefs.get("sqlite_spatialite_create_table");
      for (const dirtyCmLoad of [
        new Date(),
        sparseLoadArr,
        dirtyLoadSet,
        dirtyLoadArr,
        dirtyLoadMap,
        cycLoadObj,
        cycLoadSet,
        cycLoadArr,
        new Map<unknown, unknown>([[123, true]]),
        new Map<unknown, unknown>([["__proto__", true]]),
        JSON.parse('{"__proto__":{"polluted":true}}'),
        { constructor: 1 },
        { [Symbol("sym")]: true },
      ]) {
        const parsed = LoadSpatialiteCodeModeValidationSchema.safeParse(dirtyCmLoad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toMatch(/received symbol/i);
        }
        const res = (await cmLoadFn?.(dirtyCmLoad)) as Record<string, unknown>;
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          recoverable: false,
        });
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
      for (const dirtyCmCreate of [
        new Date(),
        123,
        { tableName: "places", additionalColumns: sparseColsArr },
        dirtyCreateMap,
        dirtyPropSet,
        dirtySet,
        cycCreateObj,
        { tableName: "places", schema: 123 },
        { tableName: "places", database: 123 },
        { tableName: "places", srid: NaN },
        { tableName: "places", additionalColumns: cycCreateArr },
        {
          tableName: "places",
          additionalColumns: '[{"__proto__":{"p":1},"name":"a"}]',
        },
        JSON.parse('{"__proto__":{"polluted":true},"tableName":"places"}'),
        { constructor: 1, tableName: "places" },
        { [Symbol("sym")]: 1, tableName: "places" },
      ]) {
        const parsed = CreateSpatialTableCodeModeValidationSchema.safeParse(dirtyCmCreate);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toMatch(/received symbol/i);
        }
        const res = (await cmCreateFn?.(dirtyCmCreate)) as Record<
          string,
          unknown
        >;
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          recoverable: false,
        });
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    } finally {
      await adapter.disconnect();
    }
  });
});

describe("MCP E2E and Code Mode parity for sqlite_spatialite_load and sqlite_spatialite_create_table", () => {
  it("lists strict schemas over MCP, handles aliases, happy paths, conflicts, and structured VALIDATION_ERRORs", async () => {
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      await adapter.executeWriteQuery(
        "CREATE TABLE regular_tbl (id INTEGER PRIMARY KEY, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIEW sample_view AS SELECT id, label FROM regular_tbl",
      );

      const { client, close } = await createNativeMcpPair(adapter);
      try {
        // 1. Verify tools/list output from McpServer
        const listed = await client.listTools();
        const loadTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_load",
        );
        const createTool = listed.tools.find(
          (t) => t.name === "sqlite_spatialite_create_table",
        );
        expect(loadTool).toBeDefined();
        expect(loadTool?.inputSchema.additionalProperties).toBe(false);
        expect(loadTool?.inputSchema.required).toBeUndefined();
        expect(createTool).toBeDefined();
        expect(createTool?.inputSchema.additionalProperties).toBe(false);
        expect(createTool?.inputSchema.required).toBeUndefined();

        // 2. Reject unknown keys at MCP registration layer (.strict())
        const loadUnknown = await client.callTool({
          name: "sqlite_spatialite_load",
          arguments: { unknownFlag: true },
        });
        expect(loadUnknown.isError).toBe(true);

        const createUnknown = await client.callTool({
          name: "sqlite_spatialite_create_table",
          arguments: { tableName: "x", unknownArg: 123 },
        });
        expect(createUnknown.isError).toBe(true);

        // 3. Load SpatiaLite via MCP (and skip spatial DDL assertions only if host lacks extension)
        const loadDefaultRaw = await client.callTool({
          name: "sqlite_spatialite_load",
          arguments: {},
        });
        const loadDefault = parseToolResponse(loadDefaultRaw);
        expect(loadDefault, JSON.stringify(loadDefault)).toMatchObject({
          success: true,
        });
        expect(typeof loadDefault["version"]).toBe("string");

        // force: true must NOT be clobbered to forceReload: false by MCP registration
        const loadForce = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_load",
            arguments: { force: true },
          }),
        );
        expect(loadForce["success"]).toBe(true);
        expect(loadForce["alreadyLoaded"]).toBeUndefined();
        expect(loadForce["message"]).toBe("SpatiaLite loaded successfully");

        // 4. Validation errors reach handler and return structured VALIDATION_ERROR (not -32602)
        const validationCases: Record<string, unknown>[] = [
          {},
          { tableName: "" },
          { tableName: '""' },
          { tableName: "", table: "pts" },
          { tableName: "bad-name!" },
          { tableName: "pts", srid: -2 },
          { tableName: "pts", srid: 10000000 },
          { tableName: "pts", srid: 4326.5 },
          { tableName: "pts", geometryColumn: "rowid" },
          { tableName: "pts", geometryColumn: "id" },
          { tableName: "pts", geometryColumn: "", col: "shape" },
          { tableName: "pts", geometryColumn: '""' },
          { tableName: "pts", geometryType: "TRIANGLE" },
          { tableName: "pts", geometryType: "", type: "POINT" },
          { tableName: "pts", geometryType: '"POINT"' },
          { tableName: "pts", dimension: "4D" },
          { tableName: "pts", dimension: "", dim: "XY" },
          { tableName: "pts", dimension: "'XY'" },
          { tableName: "pts", schema: "", database: "main" },
          { tableName: "pts", schema: '""' },
          { tableName: "pts", schema: '"main"' },
          { tableName: "pts", additionalColumns: [{ name: "id", type: "TEXT" }] },
          { tableName: "pts", additionalColumns: [{ name: "geom", type: "TEXT" }] },
          {
            tableName: "pts",
            additionalColumns: [{ name: "a", type: "", dtype: "INTEGER" }],
          },
          { tableName: "pts", additionalColumns: [{ name: "a", type: '""' }] },
          { tableName: "pts", additionalColumns: [{ name: "a", type: '"TEXT"' }] },
          { tableName: "temp.pts" },
        ];
        for (const args of validationCases) {
          const raw = await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: args,
          });
          expect(raw.isError).not.toBe(true);
          const payload = parseToolResponse(raw);
          expect(payload).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
          expect(String(payload["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // 5. Happy paths, aliases, shorthand derivation without omitted-default clobbering
        const ptsCreated = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: { tableName: "mcp_pts" },
          }),
        );
        expect(ptsCreated).toMatchObject({
          success: true,
          tableName: "mcp_pts",
          geometryColumn: "geom",
          geometryType: "POINT",
          dimension: "XY",
          srid: 4326,
        });

        // Idempotent repeat using "2D" alias and "main." qualifier
        const ptsIdemp = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: { table: "mcp_pts", schema: "main", dim: "2D" },
          }),
        );
        expect(ptsIdemp).toMatchObject({
          success: true,
          alreadyExists: true,
          tableName: "mcp_pts",
          dimension: "XY",
        });

        // Explicit null on schema aliases (schema/database/db/alias) must fall back cleanly to default 'main'
        for (const schemaAlias of ["schema", "database", "db", "alias"] as const) {
          const nullSchemaRes = parseToolResponse(
            await client.callTool({
              name: "sqlite_spatialite_create_table",
              arguments: {
                tableName: "mcp_pts",
                [schemaAlias]: null,
              },
            }),
          );
          expect(nullSchemaRes).toMatchObject({
            success: true,
            alreadyExists: true,
            tableName: "mcp_pts",
          });
        }

        // Direct MCP calls must reject Code Mode dotted shorthand / unattached schema / omitted tableName
        for (const gatedDirectArgs of [
          { tableName: "mcp_dot_tbl.shape" },
          { tableName: "aux.places" },
          { geometryColumn: "places.geom" },
          { tableName: "main", geometryColumn: "places.geom" },
          { additionalColumns: [{ name: "places.label", type: "TEXT" }] },
        ]) {
          const directGatedRes = parseToolResponse(
            await client.callTool({
              name: "sqlite_spatialite_create_table",
              arguments: gatedDirectArgs,
            }),
          );
          expect(directGatedRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
        }

        // Full alias matrix + DECIMAL column + 3D dimension alias
        const polysCreated = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: {
              tbl: "mcp_polys",
              geomColumn: "boundary",
              geomType: "POLYGON",
              epsg: 3857,
              dims: "3D",
              columns: [
                { col: "title", dataType: "TEXT" },
                { name: "area_code", dtype: "INTEGER" },
                { name: "price", type: "DECIMAL(10, 2)" },
                { name: "tag" },
              ],
            },
          }),
        );
        expect(polysCreated).toMatchObject({
          success: true,
          tableName: "mcp_polys",
          geometryColumn: "boundary",
          geometryType: "POLYGON",
          dimension: "XYZ",
          srid: 3857,
        });
        const polyCols = await adapter.executeReadQuery(
          "SELECT name, type FROM pragma_table_info('mcp_polys')",
        );
        const areaCol = (polyCols.rows ?? []).find(
          (r) => r["name"] === "area_code",
        );
        expect(areaCol?.["type"]).toBe("INTEGER");

        // Conflicts over MCP
        const mismatchSrid = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: { tableName: "mcp_pts", srid: 3857 },
          }),
        );
        expect(mismatchSrid["code"]).toBe("TABLE_ALREADY_EXISTS");

        const nonSpatialConflict = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: { tableName: "regular_tbl" },
          }),
        );
        expect(nonSpatialConflict["code"]).toBe("TABLE_ALREADY_EXISTS");

        const viewConflict = parseToolResponse(
          await client.callTool({
            name: "sqlite_spatialite_create_table",
            arguments: { tableName: "sample_view" },
          }),
        );
        expect(viewConflict["code"]).toBe("VIEW_ALREADY_EXISTS");

        // 6. Code Mode parity
        const api = createSqliteApi(adapter.getToolDefinitions());
        const geoApi = api.geo as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;
        const cmLoad = (await geoApi["spatialiteLoad"]?.({
          force: true,
        })) as Record<string, unknown>;
        expect(cmLoad["success"]).toBe(true);

        const cmCreate = (await geoApi["spatialiteCreateTable"]?.(
          "cm_places",
          "POLYGON",
          "boundary",
          3857,
          "XYZ",
        )) as Record<string, unknown>;
        expect(cmCreate).toMatchObject({
          success: true,
          tableName: "cm_places",
          geometryColumn: "boundary",
          geometryType: "POLYGON",
          dimension: "XYZ",
          srid: 3857,
        });

        // Code Mode retains dotted "table.geomCol" and omitted-tableName shorthands
        const cmDotDerived = (await geoApi["spatialiteCreateTable"]?.({
          tableName: "cm_dot_tbl.shape",
        })) as Record<string, unknown>;
        expect(cmDotDerived).toMatchObject({
          success: true,
          tableName: "cm_dot_tbl",
          geometryColumn: "shape",
          geometryType: "POINT",
          dimension: "XY",
          srid: 4326,
        });

        const cmGeomDerived = (await geoApi["spatialiteCreateTable"]?.({
          geometryColumn: "cm_col_derived.geom",
        })) as Record<string, unknown>;
        expect(cmGeomDerived).toMatchObject({
          success: true,
          tableName: "cm_col_derived",
          geometryColumn: "geom",
          geometryType: "POINT",
          dimension: "XY",
          srid: 4326,
        });
      } finally {
        await close();
      }
    } finally {
      await adapter.disconnect();
    }
  });
});
