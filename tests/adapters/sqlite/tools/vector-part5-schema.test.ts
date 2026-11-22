/**
 * Vector Part 5 (sqlite_vector_dimensions & sqlite_vector_normalize)
 * Dual-Schema MCP Registration, Strict Rejection, Domain Edge Cases & Code Mode Regression Suite
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import {
  VectorDimensionsSchema,
  VectorDimensionsValidationSchema,
  VectorDimensionsDirectValidationSchema,
  VectorNormalizeSchema,
  VectorNormalizeValidationSchema,
  VectorNormalizeDirectValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type { RequestContext } from "../../../../src/types/index.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoUndefinedValues(value: unknown, path = "root"): void {
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      assertNoUndefinedValues(item, `${path}[${idx}]`);
    });
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, val] of Object.entries(value)) {
      if (val === undefined) {
        throw new Error(`Unexpected undefined value at ${path}.${key}`);
      }
      assertNoUndefinedValues(val, `${path}.${key}`);
    }
  }
}

class CustomVectorInput {
  table = "dim_vecs";
  vector = [3, 4];
}

describe("Vector Part 5 Dual Schema, Strict Validation & Domain Audit", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  async function callDirect(
    name: string,
    params: unknown,
  ): Promise<Record<string, unknown>> {
    const fn = directTools.get(name);
    if (!fn) {
      throw new Error(`Direct tool '${name}' not registered`);
    }
    const raw = await fn(params);
    return isPlainObject(raw) ? raw : {};
  }

  async function callMcp(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError: boolean;
    parsed: Record<string, unknown>;
  }> {
    const res = await client.callTool({ name, arguments: args });
    if (isPlainObject(res.structuredContent)) {
      return {
        isError: res.isError === true,
        parsed: res.structuredContent,
      };
    }
    const first = Array.isArray(res.content) ? res.content[0] : undefined;
    const text =
      isPlainObject(first) && typeof first["text"] === "string"
        ? first["text"]
        : "{}";
    const parsedRaw: unknown = JSON.parse(text);
    return {
      isError: res.isError === true,
      parsed: isPlainObject(parsedRaw) ? parsedRaw : {},
    };
  }

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    directTools = new Map();
    const ctx: RequestContext = {
      scopes: ["read", "write", "admin"],
      timestamp: new Date(),
      requestId: "vector-part5-test",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part5", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "vector,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["vector"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes pure ZodObject .strict() schemas with documented aliases and no required array in tools/list", async () => {
    expect(VectorDimensionsSchema._zod.def.type).toBe("object");
    expect(VectorNormalizeSchema._zod.def.type).toBe("object");

    const listed = await client.listTools();
    const dimsTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_dimensions",
    );
    const normTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_normalize",
    );

    expect(dimsTool).toBeDefined();
    expect(normTool).toBeDefined();

    for (const tool of [dimsTool, normTool]) {
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      const props = tool?.inputSchema.properties ?? {};
      expect(Object.keys(props).length).toBeGreaterThan(0);
      for (const [propName, propSchema] of Object.entries(props)) {
        const desc =
          isPlainObject(propSchema) && typeof propSchema["description"] === "string"
            ? propSchema["description"]
            : undefined;
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `Missing description for property '${propName}' on '${tool?.name}'`,
        ).toBe(true);
      }
    }

    const dimsPropMap = dimsTool?.inputSchema.properties ?? {};
    const dimsProps = Object.keys(dimsPropMap);
    expect(dimsProps).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "table_name",
        "name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "vectorColumn",
        "vectorCol",
        "vector_column",
        "vecCol",
        "vec_col",
        "embeddingColumn",
        "embedding_column",
        "embeddingCol",
        "embedding_col",
        "vecColumn",
        "vec_column",
        "column",
        "col",
      ]),
    );
    expect(dimsProps.length).toBe(22);
    for (const propName of dimsProps) {
      const schemaEntry = dimsPropMap[propName];
      expect(isPlainObject(schemaEntry) ? schemaEntry["type"] : undefined).toBe(
        "string",
      );
    }

    const normPropMap = normTool?.inputSchema.properties ?? {};
    const normProps = Object.keys(normPropMap);
    expect(normProps).toEqual(
      expect.arrayContaining([
        "vector",
        "vec",
        "v",
        "embedding",
        "values",
        "data",
        "input",
        "normalized",
        "original",
      ]),
    );
    expect(normProps.length).toBe(9);
    for (const propName of normProps) {
      const schemaEntry = normPropMap[propName];
      expect(isPlainObject(schemaEntry) ? schemaEntry["type"] : undefined).toBe(
        "array",
      );
    }
  });

  it("executes sqlite_vector_dimensions over MCP with canonical fields, aliases, null optionals, temp schema, and edge cases", async () => {
    await callDirect("sqlite_vector_create_table", {
      tableName: "dim_vecs",
      dimensions: 4,
      idType: "INTEGER",
    });
    await callDirect("sqlite_vector_store", {
      table: "dim_vecs",
      id: 1,
      vector: [1, 0, 0, 0],
    });

    // Temp schema table with custom vector column
    await adapter.executeWriteQuery(
      'CREATE TABLE temp.temp_dim_vecs (id INTEGER PRIMARY KEY, embedding TEXT)',
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.temp_dim_vecs VALUES (1, '[0.2, 0.4, 0.8]')",
    );

    const canonical = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
    });
    expect(canonical.isError).toBe(false);
    assertNoUndefinedValues(canonical.parsed);
    expect(canonical.parsed).toEqual({ success: true, dimensions: 4 });

    const aliasedTemp = await callMcp("sqlite_vector_dimensions", {
      tableName: "temp_dim_vecs",
      database: "temp",
      vecCol: "embedding",
    });
    expect(aliasedTemp.isError).toBe(false);
    expect(aliasedTemp.parsed).toEqual({ success: true, dimensions: 3 });

    const aliasSetTwo = await callMcp("sqlite_vector_dimensions", {
      tbl: "temp_dim_vecs",
      db: "temp",
      col: "embedding",
    });
    expect(aliasSetTwo.isError).toBe(false);
    expect(aliasSetTwo.parsed).toEqual({ success: true, dimensions: 3 });

    const nullOptionals = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
      schema: null,
      vectorColumn: null,
    });
    expect(nullOptionals.isError).toBe(false);
    expect(nullOptionals.parsed).toEqual({ success: true, dimensions: 4 });

    // Empty raw table without vectors or metadata dimensions
    await adapter.executeWriteQuery(
      "CREATE TABLE empty_raw_tbl (id INTEGER PRIMARY KEY, vector TEXT)",
    );
    const emptyRes = await callMcp("sqlite_vector_dimensions", {
      table: "empty_raw_tbl",
    });
    expect(emptyRes.isError).toBe(false);
    assertNoUndefinedValues(emptyRes.parsed);
    expect(emptyRes.parsed["success"]).toBe(true);
    expect(emptyRes.parsed["dimensions"]).toBeNull();
    expect(typeof emptyRes.parsed["message"]).toBe("string");

    // Empty table created via sqlite_vector_create_table (has no vectors yet)
    await callDirect("sqlite_vector_create_table", {
      tableName: "empty_vec_tbl",
      dimensions: 5,
    });
    const emptyVecTableRes = await callMcp("sqlite_vector_dimensions", {
      table: "empty_vec_tbl",
    });
    expect(emptyVecTableRes.isError).toBe(false);
    assertNoUndefinedValues(emptyVecTableRes.parsed);
    expect(emptyVecTableRes.parsed["success"]).toBe(true);

    // Mixed dimensions table
    await adapter.executeWriteQuery(
      "CREATE TABLE mixed_dim_tbl (id INTEGER PRIMARY KEY, vector TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO mixed_dim_tbl VALUES (1, '[1, 2]'), (2, '[1, 2, 3]')",
    );
    const mixedRes = await callMcp("sqlite_vector_dimensions", {
      table: "mixed_dim_tbl",
    });
    expect(mixedRes.isError).toBe(false);
    assertNoUndefinedValues(mixedRes.parsed);
    expect(mixedRes.parsed).toEqual({
      success: true,
      dimensions: null,
      message: "Vectors found but they have mixed dimensions",
    });

    // Domain errors: nonexistent column, nonexistent table, dotted table vs unattached schema
    const missingCol = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
      vectorColumn: "missing_col",
    });
    expect(missingCol.parsed["success"]).toBe(false);
    expect(missingCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const missingTbl = await callMcp("sqlite_vector_dimensions", {
      table: "no_such_table",
    });
    expect(missingTbl.parsed["success"]).toBe(false);
    expect(missingTbl.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const missingDotted = await callMcp("sqlite_vector_dimensions", {
      table: "my.missing_tbl",
    });
    expect(missingDotted.parsed["success"]).toBe(false);
    expect(missingDotted.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const missingDbCanonical = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
      schema: "unattached_db",
    });
    expect(missingDbCanonical.parsed["success"]).toBe(false);
    expect(missingDbCanonical.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const missingDbAlias = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
      db: "unattached_db",
    });
    expect(missingDbAlias.parsed["success"]).toBe(false);
    expect(missingDbAlias.parsed["code"]).toBe("DATABASE_NOT_FOUND");
  });

  it("executes sqlite_vector_normalize over MCP with all aliases, math edge cases, and coercion preservation", async () => {
    const canonical = await callMcp("sqlite_vector_normalize", {
      vector: [3, 4, 0, 0],
    });
    expect(canonical.parsed).toEqual({
      success: true,
      original: [3, 4, 0, 0],
      normalized: [0.6, 0.8, 0, 0],
      originalMagnitude: 5,
    });
    assertNoUndefinedValues(canonical.parsed);

    const aliasNames = [
      "vec",
      "v",
      "embedding",
      "values",
      "data",
      "input",
      "normalized",
      "original",
    ] as const;
    for (const aliasKey of aliasNames) {
      const res = await callMcp("sqlite_vector_normalize", {
        [aliasKey]: [3, 4],
      });
      expect(res.isError).toBe(false);
      expect(res.parsed["normalized"]).toEqual([0.6, 0.8]);
      expect(res.parsed["originalMagnitude"]).toBe(5);
    }

    // Already normalized, negative coordinates, 1D vector
    const unitRes = await callMcp("sqlite_vector_normalize", {
      vector: [1, 0, 0],
    });
    expect(unitRes.isError).toBe(false);
    expect(unitRes.parsed["normalized"]).toEqual([1, 0, 0]);
    expect(unitRes.parsed["originalMagnitude"]).toBe(1);

    const negRes = await callMcp("sqlite_vector_normalize", {
      vector: [-3, -4],
    });
    expect(negRes.isError).toBe(false);
    expect(negRes.parsed["normalized"]).toEqual([-0.6, -0.8]);
    expect(negRes.parsed["originalMagnitude"]).toBe(5);

    const oneDim = await callMcp("sqlite_vector_normalize", {
      vector: [-5],
    });
    expect(oneDim.isError).toBe(false);
    expect(oneDim.parsed["normalized"]).toEqual([-1]);
    expect(oneDim.parsed["originalMagnitude"]).toBe(5);

    // Zero vector & empty vector & overflow edge cases
    const zeroVec = await callMcp("sqlite_vector_normalize", {
      vector: [0, 0, 0],
    });
    expect(zeroVec.parsed["success"]).toBe(false);
    expect(zeroVec.parsed["code"]).toBe("ZERO_VECTOR");

    const emptyVec = await callMcp("sqlite_vector_normalize", {
      vector: [],
    });
    expect(emptyVec.parsed["success"]).toBe(false);
    expect(emptyVec.parsed["code"]).toBe("VALIDATION_ERROR");

    const overflowVec = await callMcp("sqlite_vector_normalize", {
      vector: [1.5e308, 1.5e308],
    });
    expect(overflowVec.isError).toBe(false);
    assertNoUndefinedValues(overflowVec.parsed);
    const normArr = overflowVec.parsed["normalized"];
    expect(Array.isArray(normArr)).toBe(true);
    if (Array.isArray(normArr)) {
      expect(Number(normArr[0])).toBeCloseTo(Math.SQRT1_2, 10);
      expect(Number(normArr[1])).toBeCloseTo(Math.SQRT1_2, 10);
    }
    expect("originalMagnitude" in overflowVec.parsed).toBe(false);

    // Subnormal vectors preserve full float64 unit-length precision without subnormal mag underflow
    const subnormalEqual = await callMcp("sqlite_vector_normalize", {
      vector: [Number.MIN_VALUE, Number.MIN_VALUE],
    });
    expect(subnormalEqual.isError).toBe(false);
    assertNoUndefinedValues(subnormalEqual.parsed);
    const subNormEq = subnormalEqual.parsed["normalized"];
    expect(Array.isArray(subNormEq)).toBe(true);
    if (Array.isArray(subNormEq)) {
      expect(Number(subNormEq[0])).toBeCloseTo(Math.SQRT1_2, 14);
      expect(Number(subNormEq[1])).toBeCloseTo(Math.SQRT1_2, 14);
    }

    const subnormalRatio = await callMcp("sqlite_vector_normalize", {
      vector: [Number.MIN_VALUE, Number.MIN_VALUE * 2],
    });
    expect(subnormalRatio.isError).toBe(false);
    const subNormRatio = subnormalRatio.parsed["normalized"];
    expect(Array.isArray(subNormRatio)).toBe(true);
    if (Array.isArray(subNormRatio)) {
      expect(Number(subNormRatio[0])).toBeCloseTo(1 / Math.sqrt(5), 14);
      expect(Number(subNormRatio[1])).toBeCloseTo(2 / Math.sqrt(5), 14);
    }

    const subnormalMid = await callMcp("sqlite_vector_normalize", {
      vector: [1e-310, 1e-310],
    });
    expect(subnormalMid.isError).toBe(false);
    const subNormMid = subnormalMid.parsed["normalized"];
    expect(Array.isArray(subNormMid)).toBe(true);
    if (Array.isArray(subNormMid)) {
      expect(Number(subNormMid[0])).toBeCloseTo(Math.SQRT1_2, 14);
      expect(Number(subNormMid[1])).toBeCloseTo(Math.SQRT1_2, 14);
    }

    // Non-finite numbers rejected cleanly
    const nanDirect = await callDirect("sqlite_vector_normalize", {
      vector: [Number.NaN, 1],
    });
    expect(nanDirect["success"]).toBe(false);
    expect(nanDirect["code"]).toBe("VALIDATION_ERROR");

    const infDirect = await callDirect("sqlite_vector_normalize", {
      vector: [Number.POSITIVE_INFINITY, 0],
    });
    expect(infDirect["success"]).toBe(false);
    expect(infDirect["code"]).toBe("VALIDATION_ERROR");

    // Preserve TypedArray / DataView / Buffer / BigInt / Set / stringified vectors inside wrapper fields
    const f32 = new Float32Array([3, 4]);
    const dv = new DataView(f32.buffer);
    const buf = Buffer.from(f32.buffer);
    const u8Bytes = new Uint8Array(f32.buffer);
    const u8Text = new TextEncoder().encode("[3, 4]");
    const u8Clamped = new Uint8ClampedArray([3, 4]);
    const i16 = new Int16Array([3, 4]);
    const bi64 = new BigInt64Array([3n, 4n]);

    for (const candidate of [
      { vector: f32 },
      { vec: dv },
      { data: buf },
      { values: u8Bytes },
      { values: u8Text },
      { v: u8Clamped },
      { original: i16 },
      { input: bi64 },
      { vector: new Set([3, 4]) },
      { vector: new Set([3]) },
      { values: "[3, 4,]" },
      { embedding: "[3, 4]" },
      [{ vec: [3, 4] }],
      new Map<string, unknown>([["embedding", [3, 4]]]),
      '{"values": [3, 4]}',
      { vector: new Map<string, unknown>([["vec", [3, 4]]]) },
    ]) {
      const parsed = VectorNormalizeValidationSchema.parse(candidate);
      expect(parsed.vector.length).toBeGreaterThanOrEqual(1);
    }
    expect(VectorNormalizeValidationSchema.parse({ vector: new Set([3]) }).vector).toEqual([3]);
  });

  it("strictly rejects unknown keys, conflicting aliases, exotic objects, dirty containers, Symbols, __proto__, and top-level binary values", async () => {
    // Unknown keys over MCP
    const unknownDims = await callMcp("sqlite_vector_dimensions", {
      table: "dim_vecs",
      extraKey: true,
    });
    expect(unknownDims.isError).toBe(true);
    expect(unknownDims.parsed["code"]).toBe("VALIDATION_ERROR");

    const unknownNorm = await callMcp("sqlite_vector_normalize", {
      vector: [3, 4],
      extraKey: true,
    });
    expect(unknownNorm.isError).toBe(true);
    expect(unknownNorm.parsed["code"]).toBe("VALIDATION_ERROR");

    // Conflicting canonical + alias or multiple aliases
    for (const conflictDims of [
      { table: "a", tableName: "b" },
      { table: "a", schema: "main", db: "temp" },
      { table: "a", vectorColumn: "vector", vecCol: "emb" },
      { table: "a", vecCol: "vector", col: "emb" },
    ]) {
      const res = await callMcp("sqlite_vector_dimensions", conflictDims);
      expect(res.parsed["success"]).toBe(false);
      expect(res.parsed["code"]).toBe("VALIDATION_ERROR");
    }

    for (const conflictNorm of [
      { vector: [3, 4], vec: [5, 6] },
      { vec: [3, 4], values: [5, 6] },
      { vector: null },
      { vec: null },
    ]) {
      expect(VectorNormalizeValidationSchema.safeParse(conflictNorm).success).toBe(
        false,
      );
      const directErr = await callDirect("sqlite_vector_normalize", conflictNorm);
      expect(directErr["success"]).toBe(false);
      expect(directErr["code"]).toBe("VALIDATION_ERROR");
    }

    // Dirty containers, non-plain objects, Symbol keys, own __proto__, top-level binary
    const dirtyArr = Object.assign([3, 4], { extra: 1 });
    const dirtySet = Object.assign(new Set([3, 4]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["vector", [3, 4]]]), { extra: 1 });
    const dirtyTyped = Object.assign(new Float32Array([3, 4]), { extra: 1 });
    const f32 = new Float32Array([3, 4]);
    const dv = new DataView(f32.buffer);
    const dirtyDv = Object.assign(new DataView(f32.buffer), { extra: 1 });
    const symKey = Symbol("x");
    const protoObj = JSON.parse('{"__proto__":{"polluted":1},"vector":[3,4]}') as unknown;
    const protoDims = JSON.parse('{"__proto__":{"polluted":1},"table":"dim_vecs"}') as unknown;

    const invalidDimsInputs: unknown[] = [
      new Date(),
      /abc/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomVectorInput(),
      { table: new Date() },
      { table: "dim_vecs", schema: new URL("https://example.com") },
      { table: "dim_vecs", schema: 123 },
      { [symKey]: 1, table: "dim_vecs" },
      protoDims,
      new Map<unknown, unknown>([[123, "dim_vecs"]]),
      new Uint8Array([1, 2]),
      { table: new Float32Array([1, 2]) },
      { table: "dim_vecs", vectorColumn: dv },
      dirtyMap,
      dirtySet,
    ];
    for (const bad of invalidDimsInputs) {
      expect(VectorDimensionsValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      const res = await callDirect("sqlite_vector_dimensions", bad);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    const invalidNormInputs: unknown[] = [
      new Date(),
      /abc/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomVectorInput(),
      { vector: new Date() },
      { vector: /abc/ },
      { vector: new Error("boom") },
      { vector: new URL("https://example.com") },
      { vector: new CustomVectorInput() },
      { [symKey]: 1, vector: [3, 4] },
      { vector: { [symKey]: 1, vec: [3, 4] } },
      protoObj,
      { vector: '{"__proto__":{"polluted":1},"vec":[3,4]}' },
      new Map<unknown, unknown>([[123, [3, 4]]]),
      new Map<unknown, unknown>([["__proto__", [3, 4]]]),
      dirtyArr,
      { vector: dirtyArr },
      dirtySet,
      { vector: dirtySet },
      dirtyMap,
      { vector: dirtyTyped },
      { data: dirtyDv },
      f32,
      dv,
      Buffer.from(f32.buffer),
      new Uint8Array([3, 4]),
      [3, 4],
      [[3, 4]],
      { vector: { vec: [3, 4] }, vec: [5, 6] },
      { success: true, normalized: [0.6, 0.8], extra: 1 },
      { vector: [3, 4], success: true },
      { normalized: [3, 4], success: true },
      { original: [3, 4], normalized: [0.6, 0.8] },
    ];
    for (const bad of invalidNormInputs) {
      expect(VectorNormalizeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      const res = await callDirect("sqlite_vector_normalize", bad);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("supports Code Mode api.vector.dimensions and api.vector.normalize parity", async () => {
    await callDirect("sqlite_vector_create_table", {
      tableName: "cm_dim_vecs",
      dimensions: 4,
    });
    await callDirect("sqlite_vector_store", {
      table: "cm_dim_vecs",
      id: 1,
      vector: [1, 2, 3, 4],
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE temp.cm_temp_vecs (id INTEGER PRIMARY KEY, embedding TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.cm_temp_vecs VALUES (1, '[1, 2, 3]')",
    );

    const api = createSqliteApi(adapter.getToolDefinitions());

    const cmDimsDefault = await api.vector.dimensions("cm_dim_vecs");
    expect(cmDimsDefault).toEqual({ success: true, dimensions: 4 });

    const cmDimsTemp = await api.vector.dimensions(
      "temp",
      "cm_temp_vecs",
      "embedding",
    );
    expect(cmDimsTemp).toEqual({ success: true, dimensions: 3 });

    const cmDimsAlias = await api.vector.dimensions({
      tableName: "cm_temp_vecs",
      db: "temp",
      vecCol: "embedding",
    });
    expect(cmDimsAlias).toEqual({ success: true, dimensions: 3 });

    const cmDimsMissingCol = (await api.vector.dimensions(
      "cm_dim_vecs",
      "missing_col",
    )) as Record<string, unknown>;
    expect(cmDimsMissingCol["success"]).toBe(false);
    expect(cmDimsMissingCol["code"]).toBe("COLUMN_NOT_FOUND");

    const cmDimsMissingDb = (await api.vector.dimensions({
      table: "cm_dim_vecs",
      schema: "unattached_db",
    })) as Record<string, unknown>;
    expect(cmDimsMissingDb["success"]).toBe(false);
    expect(cmDimsMissingDb["code"]).toBe("DATABASE_NOT_FOUND");

    const cmNormArr = await api.vector.normalize([3, 4]);
    expect(cmNormArr).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmNormSpread = await api.vector.normalize(3, 4);
    expect(cmNormSpread).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmNormQuoted = await api.vector.normalize('"3"', "'4'");
    expect(cmNormQuoted).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmNormWrapped = await api.vector.normalize([{ vec: [3, 4] }]);
    expect(cmNormWrapped).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmNormTyped = await api.vector.normalize(new Float32Array([3, 4]));
    expect(cmNormTyped).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmNormSet = await api.vector.normalize({ vector: new Set([3]) });
    expect(cmNormSet).toEqual({
      success: true,
      original: [3],
      normalized: [1],
      originalMagnitude: 3,
    });

    const cmNormChained = await api.vector.normalize(cmNormArr);
    expect(cmNormChained).toEqual({
      success: true,
      original: [0.6, 0.8],
      normalized: [0.6, 0.8],
      originalMagnitude: 1,
    });

    const cmNormZero = (await api.vector.normalize([0, 0])) as Record<
      string,
      unknown
    >;
    expect(cmNormZero["success"]).toBe(false);
    expect(cmNormZero["code"]).toBe("ZERO_VECTOR");

    const cmNormEmpty = (await api.vector.normalize([])) as Record<
      string,
      unknown
    >;
    expect(cmNormEmpty["success"]).toBe(false);
    expect(cmNormEmpty["code"]).toBe("VALIDATION_ERROR");
  });

  it("gates Code Mode swapping, JSON-in-table, dotted table.column splitting, and omitted-table heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    await callDirect("sqlite_vector_create_table", {
      tableName: "strict_dim_vecs",
      dimensions: 4,
      idType: "INTEGER",
    });
    await callDirect("sqlite_vector_store", {
      table: "strict_dim_vecs",
      id: 1,
      vector: [1, 0, 0, 0],
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE custom_emb_dims (id INTEGER PRIMARY KEY, embedding TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO custom_emb_dims VALUES (1, '[0.1, 0.2, 0.3]')",
    );

    // Direct validation schema rejects omitted table with dotted vectorColumn
    expect(
      VectorDimensionsDirectValidationSchema.safeParse({
        vectorColumn: "strict_dim_vecs.vector",
      }).success,
    ).toBe(false);

    // Direct MCP sqlite_vector_dimensions rejects Code Mode heuristic inputs literally
    const directSwappedSchema = await callMcp("sqlite_vector_dimensions", {
      table: "main",
      schema: "strict_dim_vecs",
    });
    expect(directSwappedSchema.parsed["success"]).toBe(false);
    expect(directSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directDottedSwapped = await callMcp("sqlite_vector_dimensions", {
      table: "strict_dim_vecs.main",
    });
    expect(directDottedSwapped.parsed["success"]).toBe(false);
    expect(directDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directDottedSplit = await callMcp("sqlite_vector_dimensions", {
      table: "custom_emb_dims.embedding",
    });
    expect(directDottedSplit.parsed["success"]).toBe(false);
    expect(directDottedSplit.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directJsonInTable = await callMcp("sqlite_vector_dimensions", {
      table: '{"table":"strict_dim_vecs"}',
    });
    expect(directJsonInTable.parsed["success"]).toBe(false);
    expect(directJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directJsonInTableWithSchema = await callMcp(
      "sqlite_vector_dimensions",
      {
        table: '{"table":"strict_dim_vecs","schema":"missing_db"}',
      },
    );
    expect(directJsonInTableWithSchema.parsed["success"]).toBe(false);
    expect(directJsonInTableWithSchema.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directOmittedTable = await callMcp("sqlite_vector_dimensions", {
      vectorColumn: "custom_emb_dims.embedding",
    });
    expect(directOmittedTable.parsed["success"]).toBe(false);
    expect(directOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directSwappedTarget = await callMcp("sqlite_vector_dimensions", {
      table: "main",
      vectorColumn: "strict_dim_vecs",
    });
    expect(directSwappedTarget.parsed["success"]).toBe(false);
    expect(directSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directSchemaAsVecCol = await callMcp("sqlite_vector_dimensions", {
      table: "strict_dim_vecs",
      vectorColumn: "main",
    });
    expect(directSchemaAsVecCol.parsed["success"]).toBe(false);
    expect(directSchemaAsVecCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    // Literal dotted tables and table-prefixed columns still work in Direct MCP
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.dim_tbl" ("dot.dim_tbl.vec" TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "dot.dim_tbl" VALUES (\'[1, 2, 3, 4, 5]\')',
    );
    const directLiteralDotted = await callMcp("sqlite_vector_dimensions", {
      table: "dot.dim_tbl",
      vectorColumn: "dot.dim_tbl.vec",
    });
    expect(directLiteralDotted.isError).toBe(false);
    expect(directLiteralDotted.parsed).toEqual({
      success: true,
      dimensions: 5,
    });

    // Code Mode retains swapped, dotted-split, JSON-in-table, and omitted-table heuristics
    const api = createSqliteApi(adapter.getToolDefinitions());

    const cmSwappedSchema = await api.vector.dimensions({
      table: "main",
      schema: "strict_dim_vecs",
    });
    expect(cmSwappedSchema).toEqual({ success: true, dimensions: 4 });

    const cmDottedSwapped = await api.vector.dimensions({
      table: "strict_dim_vecs.main",
    });
    expect(cmDottedSwapped).toEqual({ success: true, dimensions: 4 });

    const cmDottedSplit = await api.vector.dimensions({
      table: "custom_emb_dims.embedding",
    });
    expect(cmDottedSplit).toEqual({ success: true, dimensions: 3 });

    const cmJsonInTable = await api.vector.dimensions({
      table: '{"table":"strict_dim_vecs"}',
    });
    expect(cmJsonInTable).toEqual({ success: true, dimensions: 4 });

    const cmOmittedTable = await api.vector.dimensions({
      vectorColumn: "custom_emb_dims.embedding",
    });
    expect(cmOmittedTable).toEqual({ success: true, dimensions: 3 });

    const cmSwappedTarget = await api.vector.dimensions({
      table: "main",
      vectorColumn: "strict_dim_vecs",
    });
    expect(cmSwappedTarget).toEqual({ success: true, dimensions: 4 });

    const cmSchemaAsVecCol = await api.vector.dimensions({
      table: "strict_dim_vecs",
      vectorColumn: "main",
    });
    expect(cmSchemaAsVecCol).toEqual({ success: true, dimensions: 4 });
  });

  it("gates Code Mode wrapper, Map, JSON-root, string, Set, and chaining heuristics behind isCodeMode in sqlite_vector_normalize while rejecting unexpected schema keys in both modes", async () => {
    const f32 = new Float32Array([3, 4]);
    const dv = new DataView(f32.buffer);

    // Direct mode still supports literal number[], -0 normalization, aliases, and binary TypedArray/DataView
    const directLiteral = await callDirect("sqlite_vector_normalize", {
      vec: [-0, 5],
    });
    expect(directLiteral).toEqual({
      success: true,
      original: [0, 5],
      normalized: [0, 1],
      originalMagnitude: 5,
    });
    expect(Object.is((directLiteral["original"] as number[])[0], -0)).toBe(
      false,
    );

    const directDv = await callDirect("sqlite_vector_normalize", { data: dv });
    expect(directDv["success"]).toBe(true);
    expect(directDv["originalMagnitude"]).toBe(5);

    // Direct mode rejects Code Mode wrappers, Maps, JSON roots, nested objects, result envelopes, strings, Sets, BigInt TypedArrays, null overrides, and unexpected schema
    const directRejectNormalizeCases: unknown[] = [
      null,
      undefined,
      [{ vec: [3, 4] }],
      new Set([{ vec: [3, 4] }]),
      new Map<string, unknown>([["embedding", [3, 4]]]),
      '{"values":[3,4]}',
      { vector: { vec: [3, 4] } },
      { vector: new Map<string, unknown>([["vec", [3, 4]]]) },
      { vector: '{"vec":[3,4]}' },
      { vector: new Set([{ vec: [3, 4] }]) },
      { success: true, original: [3, 4], normalized: [0.6, 0.8] },
      { vector: { success: true, original: [3, 4], normalized: [0.6, 0.8] } },
      { vector: "[3, 4]" },
      { vector: "3, 4" },
      { vector: ["3", "4"] },
      { vector: [[3, 4]] },
      { vector: new Set([3, 4]) },
      { vector: new BigInt64Array([3n, 4n]) },
      { vector: new BigUint64Array([3n, 4n]) },
      { vector: null, vec: [3, 4] },
      { vector: [3, 4], vec: null },
      { vector: [3, 4], schema: "main" },
    ];
    for (const invalidDirect of directRejectNormalizeCases) {
      expect(
        VectorNormalizeDirectValidationSchema.safeParse(invalidDirect).success,
      ).toBe(false);
      const res = await callDirect("sqlite_vector_normalize", invalidDirect);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Direct MCP also rejects unexpected schema and stringified vectors cleanly
    const mcpSchemaKey = await callMcp("sqlite_vector_normalize", {
      vector: [3, 4],
      schema: "main",
    });
    expect(mcpSchemaKey.isError).toBe(true);
    expect(mcpSchemaKey.parsed["code"]).toBe("VALIDATION_ERROR");

    // Code Mode retains wrapper, Map, JSON-root, nested record, string/Set, and envelope chaining while rejecting unexpected schema
    const api = createSqliteApi(adapter.getToolDefinitions());

    expect(
      await api.vector.normalize(
        new Map<string, unknown>([["embedding", [3, 4]]]),
      ),
    ).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });
    expect(await api.vector.normalize('{"values":[3,4]}')).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });
    expect(await api.vector.normalize({ vector: { vec: [3, 4] } })).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });
    expect(await api.vector.normalize({ vector: "[3, 4,]" })).toEqual({
      success: true,
      original: [3, 4],
      normalized: [0.6, 0.8],
      originalMagnitude: 5,
    });

    const cmSchemaErr = (await api.vector.normalize({
      vector: [3, 4],
      schema: "main",
    })) as Record<string, unknown>;
    expect(cmSchemaErr["success"]).toBe(false);
    expect(cmSchemaErr["code"]).toBe("VALIDATION_ERROR");
  });

  it("never leaks 'received symbol' on sentinel rejections and rejects cycles, sparse arrays, own constructor/prototype keys, and blank/empty canonical overrides", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE dim_vecs (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER DEFAULT 3)",
    );
    const api = createSqliteApi(adapter.getToolDefinitions());

    const cyclicDims: Record<string, unknown> = { table: "dim_vecs" };
    cyclicDims["self"] = cyclicDims;

    const cyclicNorm: Record<string, unknown> = { vector: [3, 4] };
    cyclicNorm["self"] = cyclicNorm;

    const sparseDims: unknown[] = [];
    sparseDims[1] = "dim_vecs";

    const sparseNormVec: unknown[] = [];
    sparseNormVec[1] = 4;

    const ownCtorDims: Record<string, unknown> = { table: "dim_vecs" };
    Object.defineProperty(ownCtorDims, "constructor", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const ownPrototypeDims: Record<string, unknown> = { table: "dim_vecs" };
    Object.defineProperty(ownPrototypeDims, "prototype", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const ownProtoKeyDims: Record<string, unknown> = { table: "dim_vecs" };
    Object.defineProperty(ownProtoKeyDims, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const ownCtorNorm: Record<string, unknown> = { vector: [3, 4] };
    Object.defineProperty(ownCtorNorm, "constructor", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const ownPrototypeNorm: Record<string, unknown> = { vector: [3, 4] };
    Object.defineProperty(ownPrototypeNorm, "prototype", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const ownProtoKeyNorm: Record<string, unknown> = { vector: [3, 4] };
    Object.defineProperty(ownProtoKeyNorm, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const symDims: Record<string | symbol, unknown> = {
      table: "dim_vecs",
      [Symbol("s")]: 1,
    };
    const symNorm: Record<string | symbol, unknown> = {
      vector: [3, 4],
      [Symbol("s")]: 1,
    };
    const dirtyDimsArr = Object.assign(["dim_vecs"], { dirty: 1 });
    const dirtyNormVec = Object.assign([3, 4], { dirty: 1 });

    const dimsSentinelPayloads: unknown[] = [
      new Date(),
      new CustomVectorInput(),
      cyclicDims,
      sparseDims,
      ownCtorDims,
      ownPrototypeDims,
      ownProtoKeyDims,
      symDims,
      dirtyDimsArr,
      { table: "   ", tableName: "dim_vecs" },
      { table: "", tableName: "dim_vecs" },
      { table: "dim_vecs", vectorColumn: "   ", col: "vector" },
      '{"table":"dim_vecs","__proto__":{"polluted":true}}',
    ];

    for (const payload of dimsSentinelPayloads) {
      for (const schema of [
        VectorDimensionsValidationSchema,
        VectorDimensionsDirectValidationSchema,
      ]) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }
      const directRes = await callDirect("sqlite_vector_dimensions", payload);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const cmDimsSentinelPayloads: unknown[] = [
      new Date(),
      cyclicDims,
      ownCtorDims,
      ownPrototypeDims,
      ownProtoKeyDims,
      { table: "   ", tableName: "dim_vecs" },
      { table: "", tableName: "dim_vecs" },
      { table: "dim_vecs", vectorColumn: "   ", col: "vector" },
      '{"table":"dim_vecs","__proto__":{"polluted":true}}',
    ];
    for (const payload of cmDimsSentinelPayloads) {
      const cmRaw = await api.vector.dimensions(payload);
      const cmRes = isPlainObject(cmRaw) ? cmRaw : {};
      expect(cmRes["success"]).toBe(false);
      expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const normSentinelPayloads: unknown[] = [
      new Date(),
      new CustomVectorInput(),
      cyclicNorm,
      { vector: sparseNormVec },
      ownCtorNorm,
      ownPrototypeNorm,
      ownProtoKeyNorm,
      symNorm,
      { vector: dirtyNormVec },
      { vector: "", vec: [3, 4] },
      { vector: "   ", vec: [3, 4] },
      { vector: [], vec: [3, 4] },
      new Map<string, unknown>([
        ["constructor", "polluted"],
        ["vector", [3, 4]],
      ]),
      '{"vector":[3,4],"__proto__":{"polluted":true}}',
    ];

    for (const payload of normSentinelPayloads) {
      for (const schema of [
        VectorNormalizeValidationSchema,
        VectorNormalizeDirectValidationSchema,
      ]) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }
      const directRes = await callDirect("sqlite_vector_normalize", payload);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const cmNormSentinelPayloads: unknown[] = [
      new Date(),
      cyclicNorm,
      { vector: sparseNormVec },
      ownCtorNorm,
      ownPrototypeNorm,
      ownProtoKeyNorm,
      { vector: dirtyNormVec },
      { vector: "", vec: [3, 4] },
      { vector: "   ", vec: [3, 4] },
      { vector: [], vec: [3, 4] },
      new Map<string, unknown>([
        ["constructor", "polluted"],
        ["vector", [3, 4]],
      ]),
      '{"vector":[3,4],"__proto__":{"polluted":true}}',
    ];
    for (const payload of cmNormSentinelPayloads) {
      const cmRaw = await api.vector.normalize(payload);
      const cmRes = isPlainObject(cmRaw) ? cmRaw : {};
      expect(cmRes["success"]).toBe(false);
      expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Direct dimensions validation strictly rejects null/undefined, Code Mode tuples/Set/Map/JSON roots,
    // wrapped container field values, and null canonical/alias overrides
    const directDimsRejects: unknown[] = [
      null,
      undefined,
      ["dim_vecs"],
      ["temp", "dim_vecs"],
      [{ table: "dim_vecs" }],
      new Set(["dim_vecs"]),
      new Set([{ table: "dim_vecs" }]),
      new Map<string, unknown>([["table", "dim_vecs"]]),
      '{"table":"dim_vecs"}',
      '{"table":"dim_vecs","schema":"missing_db"}',
      { table: ["dim_vecs"] },
      { table: ["temp", "dim_vecs"] },
      { table: new Set(["dim_vecs"]) },
      { table: new Map<string, unknown>([["table", "dim_vecs"]]) },
      { table: "dim_vecs", schema: ["main"] },
      { table: "dim_vecs", schema: new Set(["main"]) },
      { table: "dim_vecs", vectorColumn: ["vector"] },
      { table: "dim_vecs", vectorColumn: new Set(["vector"]) },
      { table: null },
      { table: null, tableName: "dim_vecs" },
      { table: "dim_vecs", tableName: null },
      { table: "dim_vecs", schema: null, db: "temp" },
      { table: "dim_vecs", vectorColumn: null, col: "vector" },
    ];
    for (const badDirectDims of directDimsRejects) {
      const parsed =
        VectorDimensionsDirectValidationSchema.safeParse(badDirectDims);
      expect(
        parsed.success,
        `Expected VectorDimensionsDirectValidationSchema rejection for ${String(badDirectDims)}`,
      ).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
      const directRes = await callDirect(
        "sqlite_vector_dimensions",
        badDirectDims,
      );
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }
  });
});

describe("Vector Part 5 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
  const backends: Array<{
    label: string;
    create: () => NativeSqliteAdapter | SqliteAdapter;
  }> = [
    { label: "native", create: () => new NativeSqliteAdapter() },
    { label: "wasm", create: () => new SqliteAdapter() },
  ];

  for (const backend of backends) {
    describe(`${backend.label} backend`, () => {
      let adapter: NativeSqliteAdapter | SqliteAdapter;
      let mcpServer: McpServer;
      let client: Client;
      let callDirect: (
        name: string,
        params: unknown,
      ) => Promise<Record<string, unknown>>;

      async function callMcp(
        name: string,
        args: Record<string, unknown>,
      ): Promise<{ isError: boolean; parsed: Record<string, unknown> }> {
        const res = await client.callTool({ name, arguments: args });
        if (isPlainObject(res.structuredContent)) {
          if (res.isError !== true && res.structuredContent["success"] !== false) {
            assertNoUndefinedValues(res.structuredContent);
          }
          return {
            isError: res.isError === true,
            parsed: res.structuredContent,
          };
        }
        const first = Array.isArray(res.content) ? res.content[0] : undefined;
        const text =
          isPlainObject(first) && typeof first["text"] === "string"
            ? first["text"]
            : "{}";
        const parsedRaw: unknown = JSON.parse(text);
        const parsed = isPlainObject(parsedRaw) ? parsedRaw : {};
        if (res.isError !== true && parsed["success"] !== false) {
          assertNoUndefinedValues(parsed);
        }
        return {
          isError: res.isError === true,
          parsed,
        };
      }

      beforeEach(async () => {
        adapter = backend.create();
        await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
        const ctx: RequestContext = {
          scopes: ["read", "write", "admin"],
          timestamp: new Date(),
          requestId: `vector-part5-${backend.label}`,
        };
        const defs = new Map(
          adapter.getToolDefinitions().map((d) => [d.name, d] as const),
        );
        callDirect = async (name: string, params: unknown) => {
          const def = defs.get(name);
          if (!def) throw new Error(`Missing tool ${name}`);
          const raw = await def.handler(params, ctx);
          return isPlainObject(raw) ? raw : {};
        };

        mcpServer = new McpServer({
          name: `test-vector-part5-${backend.label}`,
          version: "1.0.0",
        });
        applyErrorPatch(mcpServer);
        adapter.registerTools(mcpServer, {
          raw: "vector,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["vector"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });

        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        client = new Client({
          name: `test-client-${backend.label}`,
          version: "1.0.0",
        });
        await mcpServer.connect(serverTransport);
        await client.connect(clientTransport);
      });

      afterEach(async () => {
        clearToolScopes();
        await client.close();
        await mcpServer.close();
        await adapter.disconnect();
      });

      it("supports main, temp, attached DBs, views, typed/JSONB/BLOB columns, corrupt prefixes, WITHOUT ROWID, WASM DQS, and structured error parity", async () => {
        const listed = await client.listTools();
        const dimsSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_dimensions",
        );
        const normSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_normalize",
        );
        expect(dimsSchema?.inputSchema.additionalProperties).toBe(false);
        expect(normSchema?.inputSchema.additionalProperties).toBe(false);
        expect(dimsSchema?.inputSchema.required).toBeUndefined();
        expect(normSchema?.inputSchema.required).toBeUndefined();
        expect(
          Object.keys(dimsSchema?.inputSchema.properties ?? {}).length,
        ).toBe(22);
        expect(
          Object.keys(normSchema?.inputSchema.properties ?? {}).length,
        ).toBe(9);

        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_vec");

        // JSONB array in main table
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_jsonb (id INTEGER PRIMARY KEY, vector ANY)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p5_jsonb (id, vector) VALUES (1, jsonb('[0.1, 0.2, 0.3]'))",
        );

        // Raw Float32 BLOB + 55 corrupt prefix rows
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_blob (id INTEGER PRIMARY KEY, vector BLOB)",
        );
        const corruptRows = Array.from(
          { length: 20 },
          (_, i) => `(${i + 1}, CAST('not_vec' AS BLOB))`,
        )
          .concat(
            Array.from({ length: 20 }, (_, i) => `(${i + 21}, '[]')`),
          )
          .concat(
            Array.from({ length: 15 }, (_, i) => `(${i + 41}, '{"a":1}')`),
          )
          .join(",");
        await adapter.executeWriteQuery(
          `INSERT INTO parity_p5_blob (id, vector) VALUES ${corruptRows}`,
        );
        const validBlob = new Uint8Array(
          new Float32Array([1, 2, 3, 4]).buffer,
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p5_blob (id, vector) VALUES (56, ?)",
          [validBlob],
        );

        // Temp literal dotted table + table-prefixed column
        await adapter.executeWriteQuery(
          'CREATE TEMP TABLE "dot.p5_temp" (id INTEGER PRIMARY KEY, "dot.p5_temp.emb" TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO temp."dot.p5_temp" (id, "dot.p5_temp.emb") VALUES (1, \'[3, 4]\')',
        );

        // Attached DB table with dimensions column (DEFAULT 5, empty rows)
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_vec.parity_p5_aux (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER DEFAULT 5)",
        );

        // Typed column FLOAT32(6) (empty)
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_typed (id INTEGER PRIMARY KEY, emb FLOAT32(6))",
        );

        // NULL vectors with fallback dimensions column (no DEFAULT)
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_null_fallback (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p5_null_fallback (id, vector, dimensions) VALUES (1, NULL, 7), (2, NULL, 7)",
        );

        // WITHOUT ROWID table & VIEW
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_no_rowid (k TEXT PRIMARY KEY, vector TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p5_no_rowid (k, vector) VALUES ('a', '[1, 2, 3]')",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW parity_p5_view AS SELECT k, vector FROM parity_p5_no_rowid",
        );

        // Mixed dimensions table
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_mixed (id INTEGER PRIMARY KEY, vector TEXT)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p5_mixed (id, vector) VALUES (1, '[1, 2]'), (2, '[1, 2, 3]')",
        );

        // Raw empty table
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p5_empty (id INTEGER PRIMARY KEY, vector TEXT)",
        );

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_jsonb",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 3 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_blob",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 4 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "dot.p5_temp",
              schema: "temp",
              vectorColumn: "dot.p5_temp.emb",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 2 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              tableName: "parity_p5_aux",
              alias: "aux_vec",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 5 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_typed",
              col: "emb",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 6 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_null_fallback",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 7 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_no_rowid",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 3 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_view",
            })
          ).parsed,
        ).toEqual({ success: true, dimensions: 3 });

        expect(
          (
            await callMcp("sqlite_vector_dimensions", {
              table: "parity_p5_mixed",
            })
          ).parsed,
        ).toEqual({
          success: true,
          dimensions: null,
          message: "Vectors found but they have mixed dimensions",
        });

        const emptyParsed = (
          await callMcp("sqlite_vector_dimensions", {
            table: "parity_p5_empty",
          })
        ).parsed;
        expect(emptyParsed["success"]).toBe(true);
        expect(emptyParsed["dimensions"]).toBeNull();

        // WASM DQS parity + structured error parity
        for (const [toolName, args, expectedCode] of [
          [
            "sqlite_vector_dimensions",
            { table: "parity_p5_jsonb", schema: "missing_db" },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_dimensions",
            { table: "missing_tbl" },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_vector_dimensions",
            { table: "dot.p5_temp", schema: "temp", vectorColumn: "no_col" },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_vector_dimensions",
            { table: "parity_p5_jsonb", schema: "" },
            "INVALID_IDENTIFIER",
          ],
          [
            "sqlite_vector_dimensions",
            { table: "parity_p5_jsonb", vectorColumn: "   " },
            "INVALID_IDENTIFIER",
          ],
          [
            "sqlite_vector_normalize",
            { vector: [0, 0, 0] },
            "ZERO_VECTOR",
          ],
          [
            "sqlite_vector_normalize",
            { vector: [] },
            "VALIDATION_ERROR",
          ],
        ] as const) {
          const res = await callMcp(toolName, { ...args });
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe(expectedCode);
          expect(String(res.parsed["error"] ?? "").toLowerCase()).not.toContain(
            "received symbol",
          );
        }

        // Normalize parity (unit, negative, 1D, overflow, subnormal, -0 -> 0)
        expect(
          (await callMcp("sqlite_vector_normalize", { vec: [-3, -4] })).parsed,
        ).toEqual({
          success: true,
          original: [-3, -4],
          normalized: [-0.6, -0.8],
          originalMagnitude: 5,
        });

        const normNegZero = await callDirect("sqlite_vector_normalize", {
          vector: [-0, 5],
        });
        expect(normNegZero).toEqual({
          success: true,
          original: [0, 5],
          normalized: [0, 1],
          originalMagnitude: 5,
        });
        const origNegZero = normNegZero["original"];
        expect(Array.isArray(origNegZero)).toBe(true);
        if (Array.isArray(origNegZero)) {
          expect(Object.is(origNegZero[0], -0)).toBe(false);
        }

        const normOverflow = (
          await callMcp("sqlite_vector_normalize", {
            vector: [1.5e308, 1.5e308],
          })
        ).parsed;
        expect(normOverflow["success"]).toBe(true);
        expect("originalMagnitude" in normOverflow).toBe(false);
        const normOverArr = normOverflow["normalized"];
        expect(Array.isArray(normOverArr)).toBe(true);
        if (Array.isArray(normOverArr)) {
          expect(Number(normOverArr[0])).toBeCloseTo(Math.SQRT1_2, 10);
          expect(Number(normOverArr[1])).toBeCloseTo(Math.SQRT1_2, 10);
        }

        const normSubnormal = (
          await callMcp("sqlite_vector_normalize", {
            vector: [Number.MIN_VALUE, Number.MIN_VALUE],
          })
        ).parsed;
        expect(normSubnormal["success"]).toBe(true);
        const normSubArr = normSubnormal["normalized"];
        expect(Array.isArray(normSubArr)).toBe(true);
        if (Array.isArray(normSubArr)) {
          expect(Number(normSubArr[0])).toBeCloseTo(Math.SQRT1_2, 14);
          expect(Number(normSubArr[1])).toBeCloseTo(Math.SQRT1_2, 14);
        }

        // Direct null/undefined parity
        for (const toolName of [
          "sqlite_vector_dimensions",
          "sqlite_vector_normalize",
        ] as const) {
          for (const bad of [null, undefined] as const) {
            const res = await callDirect(toolName, bad);
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
          }
        }
      });
    });
  }
});
