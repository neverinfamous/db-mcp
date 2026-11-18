/**
 * Admin Part 10 Dual-Schema, Registration & Integration Tests
 *
 * Covers `sqlite_create_rtree_table` and `sqlite_create_series_table` across:
 * 1. Pure top-level `.strict()` `ZodObject` registration schemas & JSON Schema (`tools/list`)
 * 2. Two-phase pre-parse -> `*ValidationSchema` contracts, alias resolution, containers & hardening
 * 3. `McpServer` + `InMemoryTransport` (Native + WASM graceful fallback + Code Mode parity)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  CreateRtreeTableSchema,
  CreateRtreeTablePostPreprocessSchema,
  CreateRtreeTableValidationSchema,
  CreateSeriesTableSchema,
  CreateSeriesTablePostPreprocessSchema,
  CreateSeriesTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    return {};
  }
  const content = Array.isArray(result["content"]) ? result["content"] : [];
  const first = content[0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const rawJson = match?.[1] ?? rawText;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return isRecord(parsed) ? parsed : { rawText };
  } catch {
    return { rawText };
  }
}

async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  isError: boolean;
  data: Record<string, unknown>;
  structured: Record<string, unknown> | undefined;
}> {
  const result = await client.callTool({ name, arguments: args });
  const structuredRaw: unknown = isRecord(result)
    ? result["structuredContent"]
    : undefined;
  return {
    isError: isRecord(result) && result["isError"] === true,
    data: parseMcpText(result),
    structured: isRecord(structuredRaw) ? structuredRaw : undefined,
  };
}

function makeDirtyArray(values: unknown[]): unknown[] {
  const arr = [...values];
  Object.defineProperty(arr, "extra", { value: 1, enumerable: true });
  return arr;
}

function makeDirtySet(values: unknown[]): Set<unknown> {
  const set = new Set(values);
  Object.defineProperty(set, "extra", { value: 1, enumerable: true });
  return set;
}

function makeDirtyMap(entries: [unknown, unknown][]): Map<unknown, unknown> {
  const map = new Map(entries);
  Object.defineProperty(map, "extra", { value: 1, enumerable: true });
  return map;
}

function makeOwnProtoObject(
  base: Record<string, unknown>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, "__proto__", {
    value: "polluted",
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return obj;
}

class CustomBox {
  readonly tableName = "custom_tbl";
}

describe("Admin Part 10 Dual-Schema Registration Contract", () => {
  it("exports pure top-level strict ZodObjects with complete JSON Schema properties and descriptions", () => {
    expect(CreateRtreeTableSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateRtreeTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateSeriesTableSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateSeriesTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const rtreeJson = z.toJSONSchema(CreateRtreeTableSchema, { io: "input" });
    expect(rtreeJson.additionalProperties).toBe(false);
    expect(rtreeJson.required).toBeUndefined();

    const rtreeProps = isRecord(rtreeJson.properties)
      ? rtreeJson.properties
      : {};
    const expectedRtreeKeys = [
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
      "dimensions",
      "dims",
      "dimension",
      "dim",
      "idColumn",
      "idCol",
      "id",
      "pk",
      "primaryKey",
      "column",
      "columnName",
      "col",
      "colName",
      "field",
    ];
    expect(Object.keys(rtreeProps).sort()).toEqual(expectedRtreeKeys.sort());

    for (const key of expectedRtreeKeys) {
      const prop = rtreeProps[key];
      expect(isRecord(prop), key).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect(String(prop["description"]).length).toBeGreaterThan(0);
      }
    }
    for (const dimKey of ["dimensions", "dims", "dimension", "dim"]) {
      const prop = rtreeProps[dimKey];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(prop["type"]).toBe("integer");
        expect(prop["minimum"]).toBe(1);
        expect(prop["maximum"]).toBe(5);
      }
    }

    const seriesJson = z.toJSONSchema(CreateSeriesTableSchema, { io: "input" });
    expect(seriesJson.additionalProperties).toBe(false);
    expect(seriesJson.required).toBeUndefined();

    const seriesProps = isRecord(seriesJson.properties)
      ? seriesJson.properties
      : {};
    const expectedSeriesKeys = [
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
      "start",
      "from",
      "stop",
      "to",
      "end",
      "step",
      "increment",
      "by",
      "stepSize",
      "columnName",
      "column",
      "col",
      "colName",
      "field",
      "idColumn",
      "idCol",
      "id",
      "pk",
      "primaryKey",
    ];
    expect(Object.keys(seriesProps).sort()).toEqual(expectedSeriesKeys.sort());

    for (const intKey of [
      "start",
      "from",
      "stop",
      "to",
      "end",
      "step",
      "increment",
      "by",
      "stepSize",
    ]) {
      const prop = seriesProps[intKey];
      expect(isRecord(prop), intKey).toBe(true);
      if (isRecord(prop)) {
        expect(prop["type"]).toBe("integer");
        expect(typeof prop["description"]).toBe("string");
      }
    }
  });

  it("allows {}, aliases without default clobbering, null optional fields, and rejects unknown keys on registration schemas", () => {
    expect(CreateRtreeTableSchema.parse({})).toEqual({});
    expect(CreateSeriesTableSchema.parse({})).toEqual({});

    const rtAliasOnly = CreateRtreeTableSchema.parse({
      table: "rt_x",
      dims: 3,
      id: "pk_col",
    });
    expect(rtAliasOnly).toEqual({ table: "rt_x", dims: 3, id: "pk_col" });
    expect(rtAliasOnly.dimensions).toBeUndefined();
    expect(rtAliasOnly.idColumn).toBeUndefined();

    const rtNulls = CreateRtreeTableSchema.parse({
      tableName: "rt_nulls",
      schema: null,
      dimensions: null,
      idColumn: null,
    });
    expect(rtNulls.tableName).toBe("rt_nulls");
    expect(rtNulls.dimensions).toBeUndefined();
    expect(rtNulls.idColumn).toBeUndefined();

    const serAliasOnly = CreateSeriesTableSchema.parse({
      table: "ser_x",
      from: 1,
      to: 5,
      step: 0,
    });
    expect(serAliasOnly).toEqual({ table: "ser_x", from: 1, to: 5, step: 0 });
    expect(serAliasOnly.columnName).toBeUndefined();

    const serNulls = CreateSeriesTableSchema.parse({
      tableName: "ser_nulls",
      start: 1,
      stop: 3,
      step: null,
      columnName: null,
      schema: null,
    });
    expect(serNulls.step).toBeUndefined();
    expect(serNulls.columnName).toBeUndefined();

    expect(
      CreateRtreeTableSchema.safeParse({ tableName: "rt", bogus: 1 }).success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({ tableName: "s", start: 1, stop: 2, bogus: 1 })
        .success,
    ).toBe(false);
  });

  it("supports Map/Set/Array/dotted/snake_case inputs and rejects poisoned or invalid inputs in ValidationSchemas", () => {
    // Two-phase pre-parse -> ValidationSchema idempotency
    const preRt = CreateRtreeTableSchema.parse({
      table: "rt_two_phase",
      dims: "4",
      pk: "box_id",
      database: null,
    });
    const valRt = CreateRtreeTableValidationSchema.parse(preRt);
    expect(valRt.tableName).toBe("rt_two_phase");
    expect(valRt.dimensions).toBe(4);
    expect(valRt.idColumn).toBe("box_id");
    expect(valRt.schema).toBeUndefined();

    const preSer = CreateSeriesTableSchema.parse({
      table: "ser_two_phase",
      from: "-2",
      to: "4",
      increment: "2",
      col: "n",
    });
    const valSer = CreateSeriesTableValidationSchema.parse(preSer);
    expect(valSer.tableName).toBe("ser_two_phase");
    expect(valSer.start).toBe(-2);
    expect(valSer.stop).toBe(4);
    expect(valSer.step).toBe(2);
    expect(valSer.columnName).toBe("n");

    // Positional arrays & Set + { tableName: Map } + dotted col derivation + -0 / bigint
    expect(
      CreateRtreeTableValidationSchema.parse(["pos_rt", 3, "oid", "temp"]),
    ).toMatchObject({
      tableName: "pos_rt",
      dimensions: 3,
      idColumn: "oid",
      schema: "temp",
    });
    expect(
      CreateRtreeTableValidationSchema.parse(new Set(["set_rt", 1n])),
    ).toMatchObject({
      tableName: "set_rt",
      dimensions: 1,
      idColumn: "id",
    });
    expect(
      CreateRtreeTableValidationSchema.parse({
        tableName: new Map<string, unknown>([
          ["table_name", "map_wrap_rt"],
          ["id_column", "rec_id"],
        ]),
      }),
    ).toMatchObject({
      tableName: "map_wrap_rt",
      idColumn: "rec_id",
      dimensions: 2,
    });
    expect(
      CreateSeriesTableValidationSchema.parse({
        col: "temp.derived_ser.seq_num",
        from: -0,
        to: 3,
      }),
    ).toMatchObject({
      schema: "temp",
      tableName: "derived_ser",
      columnName: "seq_num",
      start: 0,
      stop: 3,
      step: 1,
    });
    expect(
      CreateSeriesTableValidationSchema.parse({
        schema: "temp",
        col: '"temp"."derived_ser"."seq_num"',
        start: 1,
        stop: 3,
      }),
    ).toMatchObject({
      schema: "temp",
      tableName: "derived_ser",
      columnName: "seq_num",
    });
    expect(
      CreateSeriesTableValidationSchema.parse({
        schema: "main",
        col: '"temp"."derived_ser"."seq_num"',
        start: 1,
        stop: 3,
      }),
    ).toMatchObject({
      schema: "main",
      tableName: "temp.derived_ser",
      columnName: "seq_num",
    });

    // Hardened rejections across both ValidationSchemas
    const symKey: Record<string | symbol, unknown> = {
      tableName: "rt",
      dimensions: 2,
    };
    symKey[Symbol("bad")] = 1;

    const rtreeInvalidInputs: unknown[] = [
      undefined,
      null,
      "rt_tbl",
      123,
      new Date(),
      new CustomBox(),
      symKey,
      makeOwnProtoObject({ tableName: "rt", dimensions: 2 }),
      makeDirtyArray(["rt", 2]),
      makeDirtySet(["rt", 2]),
      makeDirtyMap([["tableName", "rt"]]),
      ["rt", 2, "id", "temp", "excess"],
      { tableName: makeDirtyArray(["rt"]) },
      { tableName: { nested: "rt" } },
      { tableName: "rt", dimensions: makeDirtySet([2]) },
      { tableName: "rt", dimensions: 0 },
      { tableName: "rt", dimensions: 6 },
      { tableName: "rt", dimensions: 2.5 },
      { tableName: "rt", dimensions: "0x2" },
      { tableName: "rt", dimensions: "" },
      { tableName: "   " },
      { tableName: "rt", schema: "   " },
      { tableName: "rt", idColumn: "" },
    ];
    for (const bad of rtreeInvalidInputs) {
      expect(
        CreateRtreeTableValidationSchema.safeParse(bad).success,
        `expected rtree rejection for ${String(bad)}`,
      ).toBe(false);
    }

    const seriesInvalidInputs: unknown[] = [
      undefined,
      null,
      "ser_tbl",
      new Date(),
      new CustomBox(),
      makeOwnProtoObject({ tableName: "ser", start: 1, stop: 3 }),
      makeDirtyArray(["ser", 1, 3]),
      makeDirtySet(["ser", 1, 3]),
      makeDirtyMap([
        ["tableName", "ser"],
        ["start", 1],
        ["stop", 3],
      ]),
      ["ser", 1, 3, 1, "v", "temp", "excess"],
      { tableName: "ser", start: 1, stop: 3, step: 0 },
      { tableName: "ser", start: 1, stop: 3, step: "0" },
      { tableName: "ser", start: "0x1", stop: 3 },
      { tableName: "ser", start: null, stop: 3 },
      { tableName: "ser", start: 1, stop: 3, columnName: "   " },
      { tableName: "ser", start: 1, stop: 3, schema: "   " },
      { tableName: "   ", start: 1, stop: 3 },
    ];
    for (const bad of seriesInvalidInputs) {
      expect(
        CreateSeriesTableValidationSchema.safeParse(bad).success,
        `expected series rejection for ${String(bad)}`,
      ).toBe(false);
    }
  });
});

describe("Admin Part 10 McpServer + InMemoryTransport (Native & WASM)", () => {
  let tmpDir: string;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeServer: McpServer | undefined;
  let wasmServer: McpServer | undefined;
  let nativeClient: Client | undefined;
  let wasmClient: Client | undefined;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-part10-"));
    const dbPath = path.join(tmpDir, "native.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: dbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE existing_items (id INTEGER PRIMARY KEY, name TEXT) STRICT",
    );

    const adminFilter = parseToolFilter("admin,-codemode");

    nativeServer = new McpServer({
      name: "part10-native-test",
      version: "1.0.0",
    });
    applyErrorPatch(nativeServer);
    nativeAdapter.registerTools(nativeServer, adminFilter);
    const [ncTransport, nsTransport] = InMemoryTransport.createLinkedPair();
    nativeClient = new Client({ name: "part10-native-client", version: "1.0.0" });
    await nativeServer.connect(nsTransport);
    await nativeClient.connect(ncTransport);

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });

    wasmServer = new McpServer({
      name: "part10-wasm-test",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, adminFilter);
    const [wcTransport, wsTransport] = InMemoryTransport.createLinkedPair();
    wasmClient = new Client({ name: "part10-wasm-client", version: "1.0.0" });
    await wasmServer.connect(wsTransport);
    await wasmClient.connect(wcTransport);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeClient?.close();
    await nativeServer?.close();
    await nativeAdapter?.disconnect();
    await wasmClient?.close();
    await wasmServer?.close();
    await wasmAdapter?.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("advertises full tools/list schemas without required arrays for Part 10 tools", async () => {
    expect(nativeClient).toBeDefined();
    if (!nativeClient) return;

    const listed = await nativeClient.listTools();
    const byName = new Map(listed.tools.map((t) => [t.name, t]));

    for (const toolName of [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
    ]) {
      const tool = byName.get(toolName);
      expect(tool, toolName).toBeDefined();
      if (!tool) continue;
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.required).toBeUndefined();
      expect(isRecord(tool.inputSchema.properties)).toBe(true);
      if (isRecord(tool.inputSchema.properties)) {
        expect(Object.keys(tool.inputSchema.properties).length).toBeGreaterThan(
          20,
        );
      }
    }
  });

  it("executes sqlite_create_rtree_table and sqlite_create_series_table via Native MCP", async () => {
    expect(nativeClient).toBeDefined();
    if (!nativeClient) return;

    // Empty {} reaches handler -> structured domain VALIDATION_ERROR with recoverable: false
    for (const toolName of [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
    ]) {
      const emptyRes = await callToolJson(nativeClient, toolName, {});
      expect(emptyRes.data["success"]).toBe(false);
      expect(emptyRes.data["code"]).toBe("VALIDATION_ERROR");
      expect(emptyRes.data["category"]).toBe("validation");
      expect(emptyRes.data["recoverable"]).toBe(false);
    }

    // R-Tree alias invocation without default clobbering + null optional handling
    const rtAlias = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        table: "rt_mcp_alias",
        dims: 3,
        id: "box_pk",
        schema: null,
      },
    );
    expect(rtAlias.data["success"]).toBe(true);
    expect(rtAlias.data["columns"]).toEqual([
      "box_pk",
      "minX",
      "maxX",
      "minY",
      "maxY",
      "minZ",
      "maxZ",
    ]);

    const rtTemp = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_mcp_temp",
        schema: "temp",
      },
    );
    expect(rtTemp.data["success"]).toBe(true);
    expect(rtTemp.data["columns"]).toEqual([
      "id",
      "minX",
      "maxX",
      "minY",
      "maxY",
    ]);

    // R-Tree error paths
    const rtDupCol = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_dup_col",
        schema: "temp",
        dimensions: 2,
        idColumn: "minX",
      },
    );
    expect(rtDupCol.data["success"]).toBe(false);
    expect(rtDupCol.data["code"]).toBe("DUPLICATE_COLUMN");

    const rtMissingDb = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_no_db",
        schema: "missing_db",
      },
    );
    expect(rtMissingDb.data["success"]).toBe(false);
    expect(rtMissingDb.data["code"]).toBe("DATABASE_NOT_FOUND");

    const rtDim0 = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_dim0",
        dimensions: 0,
      },
    );
    expect(rtDim0.isError).toBe(true);
    expect(rtDim0.data["code"]).toBe("VALIDATION_ERROR");

    // Series alias invocation + negative step + zero-row + null optional fields
    const serNulls = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mcp_nulls",
        start: 1,
        stop: 4,
        step: null,
        columnName: null,
        schema: null,
      },
    );
    expect(serNulls.data["success"]).toBe(true);
    expect(serNulls.data["rowCount"]).toBe(4);

    const serAlias = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        table: "ser_mcp_alias",
        from: 10,
        to: 2,
        increment: -4,
        col: "desc_num",
        database: "temp",
      },
    );
    expect(serAlias.data["success"]).toBe(true);
    expect(serAlias.data["rowCount"]).toBe(3);

    const serEmpty = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mcp_empty",
        schema: "temp",
        start: 10,
        stop: 1,
        step: 1,
      },
    );
    expect(serEmpty.data["success"]).toBe(true);
    expect(serEmpty.data["rowCount"]).toBe(0);

    // step: 0 reaches handler cleanly -> full structured formatHandlerError payload
    const serStepZero = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_step_zero",
        start: 1,
        stop: 5,
        step: 0,
      },
    );
    expect(serStepZero.data["success"]).toBe(false);
    expect(serStepZero.data["code"]).toBe("VALIDATION_ERROR");
    expect(serStepZero.data["recoverable"]).toBe(false);
    expect(String(serStepZero.data["error"])).toContain("Step cannot be zero");

    const serOverLimit = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_too_big",
        start: 1,
        stop: 100001,
      },
    );
    expect(serOverLimit.data["success"]).toBe(false);
    expect(serOverLimit.data["code"]).toBe("VALIDATION_ERROR");

    const serExists = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "existing_items",
        start: 1,
        stop: 3,
      },
    );
    expect(serExists.data["success"]).toBe(false);
    expect(serExists.data["code"]).toBe("TABLE_ALREADY_EXISTS");

    const serBadIdent = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: '""',
        start: 1,
        stop: 3,
      },
    );
    expect(serBadIdent.data["success"]).toBe(false);
    expect(serBadIdent.data["code"]).toBe("INVALID_IDENTIFIER");

    // Quoted 3-part / 4-part column qualifier rejections & whitespace in 3-part column ref
    const rtMismatched3Part = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_mismatched_3part",
        schema: "temp",
        idColumn: '"temp"."other_tbl"."pk"',
      },
    );
    expect(rtMismatched3Part.data["success"]).toBe(false);
    expect(rtMismatched3Part.data["code"]).toBe("VALIDATION_ERROR");

    const serMismatched3Part = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mismatched_3part",
        schema: "temp",
        start: 1,
        stop: 3,
        columnName: '"temp"."other_tbl"."val"',
      },
    );
    expect(serMismatched3Part.data["success"]).toBe(false);
    expect(serMismatched3Part.data["code"]).toBe("VALIDATION_ERROR");

    const rtWhitespace3Part = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_ws_3part",
        schema: "temp",
        idColumn: '"temp"."rt_ws_3part"."   "',
      },
    );
    expect(rtWhitespace3Part.data["success"]).toBe(false);
    expect(rtWhitespace3Part.data["code"]).toBe("INVALID_IDENTIFIER");

    const rtFourPart = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_four_part",
        schema: "temp",
        idColumn: '"temp"."rt_four_part"."a"."b"',
      },
    );
    expect(rtFourPart.data["success"]).toBe(false);
    expect(rtFourPart.data["code"]).toBe("VALIDATION_ERROR");

    const rtDerivedConflict = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        schema: "main",
        idColumn: '"temp"."derived_conflict"."pk"',
      },
    );
    expect(rtDerivedConflict.data["success"]).toBe(false);
    expect(rtDerivedConflict.data["code"]).toBe("VALIDATION_ERROR");

    // Safe-integer & 100k-row boundaries + temp-shadowed main series creation
    const serMaxSafe = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_max_safe",
        schema: "temp",
        start: Number.MAX_SAFE_INTEGER - 2,
        stop: Number.MAX_SAFE_INTEGER,
      },
    );
    expect(serMaxSafe.data["success"]).toBe(true);
    expect(serMaxSafe.data["rowCount"]).toBe(3);

    const serMinSafe = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_min_safe",
        schema: "temp",
        start: Number.MIN_SAFE_INTEGER,
        stop: Number.MIN_SAFE_INTEGER + 2,
      },
    );
    expect(serMinSafe.data["success"]).toBe(true);
    expect(serMinSafe.data["rowCount"]).toBe(3);

    const serExtremeStep = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_extreme_step",
        schema: "temp",
        start: Number.MAX_SAFE_INTEGER,
        stop: Number.MIN_SAFE_INTEGER,
        step: -Number.MAX_SAFE_INTEGER,
      },
    );
    expect(serExtremeStep.data["success"]).toBe(true);
    expect(serExtremeStep.data["rowCount"]).toBe(3);

    const serExact100k = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_exact_100k",
        schema: "temp",
        start: 1,
        stop: 100000,
      },
    );
    expect(serExact100k.data["success"]).toBe(true);
    expect(serExact100k.data["rowCount"]).toBe(100000);

    const serTempShadowSetup = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "shadow_target",
        schema: "temp",
        start: 1,
        stop: 2,
      },
    );
    expect(serTempShadowSetup.data["success"]).toBe(true);
    const serMainShadowed = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "shadow_target",
        start: 1,
        stop: 5,
      },
    );
    expect(serMainShadowed.data["success"]).toBe(true);
    expect(serMainShadowed.data["rowCount"]).toBe(5);
  });

  it("handles WASM graceful R-Tree fallback, WASM Series execution, and Code Mode positional parity", async () => {
    expect(wasmClient).toBeDefined();
    expect(nativeAdapter).toBeDefined();
    if (!wasmClient || !nativeAdapter) return;

    const wasmRtree = await callToolJson(
      wasmClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_wasm_idx",
        dimensions: 2,
      },
    );
    expect(wasmRtree.data["success"]).toBe(false);
    expect(wasmRtree.data["code"]).toBe("EXTENSION_MISSING");
    expect(wasmRtree.data["category"]).toBe("config");
    expect(wasmRtree.data["recoverable"]).toBe(false);
    const wasmDetails = wasmRtree.data["details"];
    expect(isRecord(wasmDetails)).toBe(true);
    if (isRecord(wasmDetails)) {
      expect(wasmDetails["wasmLimitation"]).toBe(true);
    }

    const wasmSeries = await callToolJson(
      wasmClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_wasm_nums",
        start: 1,
        stop: 4,
      },
    );
    expect(wasmSeries.data["success"]).toBe(true);
    expect(wasmSeries.data["rowCount"]).toBe(4);

    // Code Mode parity
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const cmRtree: unknown = await api.admin.createRtreeTable(
      "rt_codemode",
      2,
      "pk_cm",
    );
    expect(isRecord(cmRtree)).toBe(true);
    if (isRecord(cmRtree)) {
      expect(cmRtree["success"]).toBe(true);
      expect(cmRtree["columns"]).toEqual([
        "pk_cm",
        "minX",
        "maxX",
        "minY",
        "maxY",
      ]);
    }

    const cmSeries: unknown = await api.admin.createSeriesTable(
      "ser_codemode",
      1,
      5,
      2,
      "n",
    );
    expect(isRecord(cmSeries)).toBe(true);
    if (isRecord(cmSeries)) {
      expect(cmSeries["success"]).toBe(true);
      expect(cmSeries["rowCount"]).toBe(3);
    }

    // Direct MCP literal validation vs Code Mode attached-DB swapping
    const attachRes = await callToolJson(nativeClient, "sqlite_attach_database", {
      filepath: ":memory:",
      alias: "aux_part10",
    });
    expect(attachRes.data["success"]).toBe(true);
    try {
      const directTempNoDb = await callToolJson(
        nativeClient,
        "sqlite_create_rtree_table",
        { tableName: "temp", schema: "missing_aux_db" },
      );
      expect(directTempNoDb.data["success"]).toBe(false);
      expect(directTempNoDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const directSerTempNoDb = await callToolJson(
        nativeClient,
        "sqlite_create_series_table",
        {
          tableName: "temp",
          schema: "missing_aux_db",
          start: 1,
          stop: 3,
        },
      );
      expect(directSerTempNoDb.data["success"]).toBe(false);
      expect(directSerTempNoDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const directSerLiteralCol = await callToolJson(
        nativeClient,
        "sqlite_create_series_table",
        {
          tableName: "ser_literal_aux",
          start: 1,
          stop: 3,
          columnName: "aux_part10",
        },
      );
      expect(directSerLiteralCol.data["success"]).toBe(true);
      expect(String(directSerLiteralCol.data["message"])).toContain(
        "Created series table 'ser_literal_aux'",
      );

      const directColCheck = await callToolJson(
        nativeClient,
        "sqlite_pragma_table_info",
        { table: "ser_literal_aux" },
      );
      expect(directColCheck.data["success"]).toBe(true);
      const cols = Array.isArray(directColCheck.data["columns"])
        ? directColCheck.data["columns"]
        : [];
      const firstCol = cols[0];
      expect(isRecord(firstCol) && firstCol["name"]).toBe("aux_part10");

      const cmRtreeAux: unknown = await api.admin.createRtreeTable(
        "rt_cm_swapped",
        "aux_part10",
      );
      expect(isRecord(cmRtreeAux) && cmRtreeAux["success"]).toBe(true);
      expect(
        isRecord(cmRtreeAux) && String(cmRtreeAux["sql"]),
      ).toContain('"aux_part10"."rt_cm_swapped"');

      const cmRtreeConflict: unknown = await api.admin.createRtreeTable(
        "aux_part10",
        "main.rt_conflict",
      );
      expect(isRecord(cmRtreeConflict) && cmRtreeConflict["success"]).toBe(
        false,
      );
      expect(isRecord(cmRtreeConflict) && cmRtreeConflict["code"]).toBe(
        "VALIDATION_ERROR",
      );

      const cmSeriesAux: unknown = await api.admin.createSeriesTable(
        "ser_cm_swapped",
        "aux_part10",
        1,
        5,
      );
      expect(isRecord(cmSeriesAux) && cmSeriesAux["success"]).toBe(true);
      expect(isRecord(cmSeriesAux) && cmSeriesAux["rowCount"]).toBe(5);
    } finally {
      await callToolJson(nativeClient, "sqlite_detach_database", {
        alias: "aux_part10",
      });
    }
  });
});
