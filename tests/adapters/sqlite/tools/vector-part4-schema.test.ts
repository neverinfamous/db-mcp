/**
 * Vector Part 4 Dual-Schema & Edge-Case Tests (`sqlite_vector_count` & `sqlite_vector_stats`)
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
  VectorCountValidationSchema,
  VectorCountDirectValidationSchema,
  VectorStatsValidationSchema,
  VectorStatsDirectValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../src/types/index.js";

function assertNoUndefinedValues(value: unknown, path = "root"): void {
  if (value === undefined) {
    throw new Error(`Unexpected undefined value at ${path}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoUndefinedValues(value[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      assertNoUndefinedValues(v, `${path}.${k}`);
    }
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Expected plain record");
  }
  return Object.fromEntries(Object.entries(value));
}

class CustomBox {
  value = 1;
}

describe("Vector Part 4 Dual Schemas & Tools (sqlite_vector_count, sqlite_vector_stats)", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  async function callMcp(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; parsed: Record<string, unknown>; rawText: string }> {
    const res = await client.callTool({ name, arguments: args });
    const content = Array.isArray(res.content) ? res.content : [];
    const first = content[0];
    const rawText =
      typeof first === "object" &&
      first !== null &&
      "type" in first &&
      first.type === "text" &&
      "text" in first &&
      typeof first.text === "string"
        ? first.text
        : "";

    let parsed: Record<string, unknown> = {};
    if (
      res.structuredContent !== undefined &&
      res.structuredContent !== null &&
      typeof res.structuredContent === "object" &&
      !Array.isArray(res.structuredContent)
    ) {
      parsed = Object.fromEntries(Object.entries(res.structuredContent));
      if (res.isError !== true && parsed["success"] !== false) {
        assertNoUndefinedValues(res.structuredContent);
      }
    } else if (rawText.startsWith("{")) {
      parsed = asRecord(JSON.parse(rawText));
      if (res.isError !== true && parsed["success"] !== false) {
        assertNoUndefinedValues(parsed);
      }
    } else {
      parsed = { text: rawText };
    }

    return {
      isError: res.isError === true,
      parsed,
      rawText,
    };
  }

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    directTools = new Map();
    const ctx: RequestContext = {
      scopes: ["read", "write", "admin"],
      timestamp: new Date(),
      requestId: "vector-part4-test",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part4", version: "1.0.0" });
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
      name: "test-vector-part4-client",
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

  async function seedVectorTables(): Promise<void> {
    const createDirect = directTools.get("sqlite_vector_create_table");
    const batchDirect = directTools.get("sqlite_vector_batch_store");
    if (createDirect === undefined || batchDirect === undefined) {
      throw new Error("Expected vector create/batch tools");
    }

    await createDirect({
      tableName: "vec_items",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [
        { name: "category", type: "TEXT" },
        { name: "score", type: "REAL" },
      ],
    });
    await batchDirect({
      table: "vec_items",
      items: [
        {
          id: 1,
          vector: [1, 0, 0],
          metadata: { category: "tech", score: 0.9 },
        },
        {
          id: 2,
          vector: [0, 3, 4],
          metadata: { category: "tech", score: 0.4 },
        },
        {
          id: 3,
          vector: [0, 0, 2],
          metadata: { category: "food", score: 0.7 },
        },
        {
          id: 4,
          vector: [1, 1, 1],
          metadata: { category: "travel", score: 0.99 },
        },
      ],
    });

    await createDirect({
      tableName: "empty_vec",
      dimensions: 3,
      idType: "INTEGER",
    });

    await adapter.executeWriteQuery(
      'CREATE TABLE "custom_no_dims" (id INTEGER PRIMARY KEY, embedding TEXT, category TEXT, score REAL)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "custom_no_dims" (id, embedding, category, score) VALUES
        (1, '[1, 0, 0]', 'tech', 0.8),
        (2, '[0, 2, 0]', 'food', 0.3)`,
    );

    await adapter.executeWriteQuery(
      'CREATE TABLE "malformed_vecs" (id INTEGER PRIMARY KEY, vector TEXT)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "malformed_vecs" (id, vector) VALUES
        (1, 'not json'),
        (2, '{"a": 1}'),
        (3, '["bad", "num"]'),
        (4, '[]')`,
    );

    await adapter.executeWriteQuery(
      'CREATE TABLE "mixed_dims" (id INTEGER PRIMARY KEY, vector TEXT)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "mixed_dims" (id, vector) VALUES
        (1, '[3, 4]'),
        (2, '[0, 0, 5]')`,
    );
  }

  it("exports non-empty strict inputSchemas in tools/list with descriptions and no required keys", async () => {
    const listed = await client.listTools();
    const countTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_count",
    );
    const statsTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_stats",
    );

    expect(countTool).toBeDefined();
    expect(statsTool).toBeDefined();

    for (const tool of [countTool, statsTool]) {
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      assertNoUndefinedValues(tool?.inputSchema);

      const props = tool?.inputSchema.properties ?? {};
      expect(Object.keys(props).length).toBeGreaterThan(20);
      for (const [propName, propSchema] of Object.entries(props)) {
        const desc =
          typeof propSchema === "object" &&
          propSchema !== null &&
          "description" in propSchema
            ? propSchema.description
            : undefined;
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `Missing description for '${propName}' on '${tool?.name}'`,
        ).toBe(true);
      }
    }

    const countProps = Object.keys(countTool?.inputSchema.properties ?? {});
    expect(countProps).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "vectorColumn",
        "vecCol",
        "embeddingColumn",
        "dimensions",
        "dims",
        "dimension",
        "dim",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where_clause",
        "where",
      ]),
    );
    expect(countProps).toHaveLength(32);

    const statsProps = Object.keys(statsTool?.inputSchema.properties ?? {});
    expect(statsProps).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "vectorColumn",
        "vecCol",
        "embeddingColumn",
        "sampleSize",
        "sample",
        "sample_size",
        "limit",
        "maxRows",
        "max_rows",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where_clause",
        "where",
      ]),
    );
    expect(statsProps).toHaveLength(34);
  });

  it("executes sqlite_vector_count canonical, alias, null-optional, and < / > filter calls over McpServer", async () => {
    await seedVectorTables();

    const canonical = await callMcp("sqlite_vector_count", {
      table: "vec_items",
    });
    expect(canonical.isError).toBe(false);
    expect(canonical.parsed["count"]).toBe(4);

    const byDim = await callMcp("sqlite_vector_count", {
      name: "vec_items",
      embeddingColumn: "vector",
      dim: "3",
    });
    expect(byDim.isError).toBe(false);
    expect(byDim.parsed["count"]).toBe(4);

    const noMatchDim = await callMcp("sqlite_vector_count", {
      tbl: "vec_items",
      col: "vector",
      dims: 384,
    });
    expect(noMatchDim.isError).toBe(false);
    expect(noMatchDim.parsed["count"]).toBe(0);

    const withFilterMap = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      filter: { category: "tech" },
      schema: null,
      vectorColumn: null,
      dimensions: null,
      whereClause: null,
    });
    expect(withFilterMap.isError).toBe(false);
    expect(withFilterMap.parsed["count"]).toBe(2);

    const withLtGtWhere = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      whereClause: "score > 0.5 AND score < 0.95",
    });
    expect(withLtGtWhere.isError).toBe(false);
    expect(withLtGtWhere.parsed["count"]).toBe(2);

    const withWhereAlias = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      where: "score >= 0.7",
    });
    expect(withWhereAlias.isError).toBe(false);
    expect(withWhereAlias.parsed["count"]).toBe(3);

    const withJsonConditions = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      condition: '[{"column":"category","operator":"=","value":"food"}]',
    });
    expect(withJsonConditions.isError).toBe(false);
    expect(withJsonConditions.parsed["count"]).toBe(1);

    const customWithVecCol = await callMcp("sqlite_vector_count", {
      table: "custom_no_dims",
      vecCol: "embedding",
      dimension: 3,
    });
    expect(customWithVecCol.isError).toBe(false);
    expect(customWithVecCol.parsed["count"]).toBe(2);

    const customMissingVecCol = await callMcp("sqlite_vector_count", {
      table: "custom_no_dims",
      dimensions: 3,
    });
    expect(customMissingVecCol.parsed["success"]).toBe(false);
    expect(customMissingVecCol.parsed["code"]).toBe("VALIDATION_ERROR");

    const emptyCount = await callMcp("sqlite_vector_count", {
      table: "empty_vec",
    });
    expect(emptyCount.isError).toBe(false);
    expect(emptyCount.parsed["count"]).toBe(0);

    const badCol = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      vectorColumn: "nonexistent_col",
    });
    expect(badCol.parsed["success"]).toBe(false);
    expect(badCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const badTable = await callMcp("sqlite_vector_count", {
      table: "nonexistent_vec_table",
    });
    expect(badTable.parsed["success"]).toBe(false);
    expect(badTable.parsed["code"]).toBe("TABLE_NOT_FOUND");
  });

  it("executes sqlite_vector_stats canonical, alias, null-optional, boundary, empty, malformed, and mixed-dim calls over McpServer", async () => {
    await seedVectorTables();

    const canonical = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
    });
    expect(canonical.isError).toBe(false);
    expect(canonical.parsed["sampleSize"]).toBe(4);
    expect(canonical.parsed["dimensions"]).toBe(3);
    const magStats = asRecord(canonical.parsed["magnitudeStats"]);
    expect(magStats["min"]).toBeCloseTo(1, 5);
    expect(magStats["max"]).toBeCloseTo(5, 5);

    const aliasedStats = await callMcp("sqlite_vector_stats", {
      name: "vec_items",
      vec_col: "vector",
      sample: "2",
      schema: null,
      whereClause: null,
      conditions: null,
    });
    expect(aliasedStats.isError).toBe(false);
    expect(aliasedStats.parsed["sampleSize"]).toBe(2);
    expect(aliasedStats.parsed["dimensions"]).toBe(3);

    const nullSampleAndVecCol = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      vectorColumn: null,
      sampleSize: null,
      where: "score > 0.5 AND score < 0.95",
    });
    expect(nullSampleAndVecCol.isError).toBe(false);
    expect(nullSampleAndVecCol.parsed["sampleSize"]).toBe(2);

    const limitAlias = await callMcp("sqlite_vector_stats", {
      table: "custom_no_dims",
      embeddingCol: "embedding",
      limit: 1,
    });
    expect(limitAlias.isError).toBe(false);
    expect(limitAlias.parsed["sampleSize"]).toBe(1);
    expect(limitAlias.parsed["dimensions"]).toBe(3);

    const maxRowsAlias = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      maxRows: 1,
      filter: { category: "tech" },
    });
    expect(maxRowsAlias.isError).toBe(false);
    expect(maxRowsAlias.parsed["sampleSize"]).toBe(1);

    for (const invalidSample of [0, -1, 100001]) {
      const res = await callMcp("sqlite_vector_stats", {
        table: "vec_items",
        sampleSize: invalidSample,
      });
      expect(res.isError).toBe(true);
      expect(res.rawText).toContain("VALIDATION_ERROR");
    }

    const emptyStats = await callMcp("sqlite_vector_stats", {
      table: "empty_vec",
    });
    expect(emptyStats.isError).toBe(false);
    expect(emptyStats.parsed["sampleSize"]).toBe(0);
    expect(emptyStats.parsed["dimensions"]).toBe(3);
    expect(String(emptyStats.parsed["message"])).toContain("No valid vectors");

    const malformedStats = await callMcp("sqlite_vector_stats", {
      table: "malformed_vecs",
    });
    expect(malformedStats.isError).toBe(false);
    expect(malformedStats.parsed["sampleSize"]).toBe(0);
    expect("dimensions" in malformedStats.parsed).toBe(false);

    const mixedStats = await callMcp("sqlite_vector_stats", {
      table: "mixed_dims",
    });
    expect(mixedStats.isError).toBe(false);
    expect(mixedStats.parsed["sampleSize"]).toBe(2);
    expect("dimensions" in mixedStats.parsed).toBe(false);

    const badCol = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      vectorColumn: "nonexistent_col",
    });
    expect(badCol.parsed["success"]).toBe(false);
    expect(badCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const badTable = await callMcp("sqlite_vector_stats", {
      table: "nonexistent_vec_table",
    });
    expect(badTable.parsed["success"]).toBe(false);
    expect(badTable.parsed["code"]).toBe("TABLE_NOT_FOUND");
  });

  it("rejects unknown extra keys, conflicting aliases, non-plain objects, dirty containers, Symbol/__proto__, and disallowed TypedArrays", async () => {
    await seedVectorTables();

    const unknownCount = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      extraUnknown: 1,
    });
    expect(unknownCount.isError).toBe(true);
    expect(unknownCount.rawText).toContain("VALIDATION_ERROR");

    const unknownStats = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      dimensions: 3,
    });
    expect(unknownStats.isError).toBe(true);
    expect(unknownStats.rawText).toContain("VALIDATION_ERROR");

    const conflictCount = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      dims: 3,
      dim: 4,
    });
    expect(conflictCount.parsed["success"]).toBe(false);
    expect(conflictCount.parsed["code"]).toBe("VALIDATION_ERROR");

    const conflictStats = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      sample: 2,
      limit: 5,
    });
    expect(conflictStats.parsed["success"]).toBe(false);
    expect(conflictStats.parsed["code"]).toBe("VALIDATION_ERROR");

    // Intentional numeric coercion on dimensions (Part 1 parity) and BigInt on sampleSize
    const countTypedDims = VectorCountValidationSchema.parse({
      table: "vec_items",
      dimensions: new Float32Array([3]),
    });
    expect(countTypedDims.dimensions).toBe(3);

    const countBigIntDims = VectorCountValidationSchema.parse({
      table: "vec_items",
      dims: 3n,
    });
    expect(countBigIntDims.dimensions).toBe(3);

    const statsBigIntSample = VectorStatsValidationSchema.parse({
      table: "vec_items",
      sampleSize: 5n,
    });
    expect(statsBigIntSample.sampleSize).toBe(5);

    const dirtyArray = Object.assign(["vec_items", 3], { dirty: 1 });
    const hiddenDirtyArray = ["vec_items", 3];
    Object.defineProperty(hiddenDirtyArray, "hidden", {
      value: 1,
      enumerable: false,
    });
    const dirtySet = Object.assign(new Set(["vec_items"]), { dirty: 1 });
    const dirtyMap = Object.assign(new Map([["table", "vec_items"]]), {
      dirty: 1,
    });
    const dirtyFloat = Object.assign(new Float32Array([3]), { dirty: 1 });
    const symKeyObj: Record<string | symbol, unknown> = {
      table: "vec_items",
      [Symbol("s")]: 1,
    };
    const ownProtoObj: Record<string, unknown> = { table: "vec_items" };
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const commonRejects: unknown[] = [
      new Date(),
      /abc/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Float32Array([3]),
      Buffer.from([1, 2, 3]),
      dirtyArray,
      hiddenDirtyArray,
      dirtySet,
      dirtyMap,
      symKeyObj,
      ownProtoObj,
      { table: new Date() },
      { table: "vec_items", schema: /abc/ },
      { table: "vec_items", vectorColumn: new CustomBox() },
      { table: "vec_items", whereClause: new Date() },
      { table: "vec_items", conditions: { category: new Date() } },
      { table: "vec_items", unknownKey: 1 },
      { table: new Float32Array([1]) },
      { table: "vec_items", schema: new Float32Array([1]) },
      { table: "vec_items", vectorColumn: new Uint8Array([1]) },
      { table: "vec_items", whereClause: new Float32Array([1]) },
      { table: "vec_items", conditions: new Float32Array([1]) },
      '{"table":"vec_items","__proto__":{"polluted":true}}',
      '{"table":"vec_items","conditions":{"__proto__":{"polluted":true}}}',
    ];

    for (const payload of commonRejects) {
      expect(VectorCountValidationSchema.safeParse(payload).success).toBe(
        false,
      );
      expect(VectorStatsValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    const countSpecificRejects: unknown[] = [
      { table: "vec_items", dimensions: new Float32Array([3, 4]) },
      { table: "vec_items", dimensions: dirtyFloat },
      ["vec_items", new Float32Array([3, 4])],
    ];
    for (const payload of countSpecificRejects) {
      expect(VectorCountValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    const statsSpecificRejects: unknown[] = [
      { table: "vec_items", sampleSize: new Float32Array([5]) },
      { table: "vec_items", limit: Buffer.from([1]) },
      { table: "vec_items", sample: new Int32Array([5]) },
      { table: "vec_items", maxRows: new DataView(new ArrayBuffer(4)) },
      ["vec_items", "vector", new Float32Array([5])],
    ];
    for (const payload of statsSpecificRejects) {
      expect(VectorStatsValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }
  });

  it("returns DATABASE_NOT_FOUND for unattached schemas across object, tuple, Map, JSON, and Code Mode, and succeeds on temp schema", async () => {
    await adapter.executeWriteQuery(
      'CREATE TEMP TABLE "temp_vec" (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER DEFAULT 2)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO temp."temp_vec" (id, vector) VALUES (1, '[3, 4]')`,
    );

    const tempCount = await callMcp("sqlite_vector_count", {
      table: "temp_vec",
      schema: "temp",
      dimensions: 2,
    });
    expect(tempCount.isError).toBe(false);
    expect(tempCount.parsed["count"]).toBe(1);

    const tempStats = await callMcp("sqlite_vector_stats", {
      table: "temp_vec",
      database: "temp",
    });
    expect(tempStats.isError).toBe(false);
    expect(tempStats.parsed["sampleSize"]).toBe(1);
    expect(tempStats.parsed["dimensions"]).toBe(2);

    const unattachedCountMcp = await callMcp("sqlite_vector_count", {
      table: "temp_vec",
      schema: "nonexistent_db",
    });
    expect(unattachedCountMcp.parsed["success"]).toBe(false);
    expect(unattachedCountMcp.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const unattachedStatsMcp = await callMcp("sqlite_vector_stats", {
      table: "temp_vec",
      alias: "nonexistent_db",
    });
    expect(unattachedStatsMcp.parsed["success"]).toBe(false);
    expect(unattachedStatsMcp.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const countDirect = directTools.get("sqlite_vector_count");
    const statsDirect = directTools.get("sqlite_vector_stats");
    if (countDirect === undefined || statsDirect === undefined) {
      throw new Error("Expected direct count/stats handlers");
    }
    await seedVectorTables();
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );

    // Code Mode supports tuple, Map, and JSON-string unattached schema forms and tuple equality filters
    const unattachedForms: unknown[] = [
      ["temp_vec", { schema: "nonexistent_db" }],
      new Map<string, unknown>([
        ["table", "temp_vec"],
        ["db", "nonexistent_db"],
      ]),
      '{"table":"temp_vec","database":"nonexistent_db"}',
    ];
    for (const form of unattachedForms) {
      const cmCountDb = asRecord(await api.vector.count(form));
      expect(cmCountDb["code"]).toBe("DATABASE_NOT_FOUND");
      const cmStatsDb = asRecord(await api.vector.stats(form));
      expect(cmStatsDb["code"]).toBe("DATABASE_NOT_FOUND");

      // Direct MCP rejects Code Mode tuple/Map/JSON-root containers strictly
      const directCountRes = asRecord(await countDirect(form));
      expect(directCountRes["success"]).toBe(false);
      expect(directCountRes["code"]).toBe("VALIDATION_ERROR");
      const directStatsRes = asRecord(await statsDirect(form));
      expect(directStatsRes["success"]).toBe(false);
      expect(directStatsRes["code"]).toBe("VALIDATION_ERROR");
    }

    const tupleFilterCount = asRecord(
      await api.vector.count(["vec_items", { category: "tech" }]),
    );
    expect(tupleFilterCount["success"]).toBe(true);
    expect(tupleFilterCount["count"]).toBe(2);

    const tupleFilterStats = asRecord(
      await api.vector.stats(["vec_items", { category: "tech" }]),
    );
    expect(tupleFilterStats["success"]).toBe(true);
    expect(tupleFilterStats["sampleSize"]).toBe(2);

    const directTupleFilterCount = asRecord(
      await countDirect(["vec_items", { category: "tech" }]),
    );
    expect(directTupleFilterCount["success"]).toBe(false);
    expect(directTupleFilterCount["code"]).toBe("VALIDATION_ERROR");

    const directTupleFilterStats = asRecord(
      await statsDirect(["vec_items", { category: "tech" }]),
    );
    expect(directTupleFilterStats["success"]).toBe(false);
    expect(directTupleFilterStats["code"]).toBe("VALIDATION_ERROR");
  });

  it("supports Code Mode api.vector.count and api.vector.stats parity including _rawConditionMap", async () => {
    await seedVectorTables();
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );

    const cmCountAll = asRecord(await api.vector.count("vec_items"));
    expect(cmCountAll["success"]).toBe(true);
    expect(cmCountAll["count"]).toBe(4);

    const cmCountFilter = asRecord(
      await api.vector.count("vec_items", { category: "tech" }),
    );
    expect(cmCountFilter["success"]).toBe(true);
    expect(cmCountFilter["count"]).toBe(2);

    const cmCountDim = asRecord(await api.vector.count("vec_items", 3));
    expect(cmCountDim["success"]).toBe(true);
    expect(cmCountDim["count"]).toBe(4);

    const cmCountTuple = asRecord(
      await api.vector.count(["vec_items", "vector", { category: "food" }]),
    );
    expect(cmCountTuple["success"]).toBe(true);
    expect(cmCountTuple["count"]).toBe(1);

    const cmStatsAll = asRecord(await api.vector.stats("vec_items"));
    expect(cmStatsAll["success"]).toBe(true);
    expect(cmStatsAll["sampleSize"]).toBe(4);
    expect(cmStatsAll["dimensions"]).toBe(3);

    const cmStatsLimit = asRecord(await api.vector.stats("vec_items", 2));
    expect(cmStatsLimit["success"]).toBe(true);
    expect(cmStatsLimit["sampleSize"]).toBe(2);

    const cmStatsFilter = asRecord(
      await api.vector.stats("vec_items", { category: "tech" }),
    );
    expect(cmStatsFilter["success"]).toBe(true);
    expect(cmStatsFilter["sampleSize"]).toBe(2);

    const cmCountDbErr = asRecord(
      await api.vector.count({ table: "vec_items", schema: "nonexistent_db" }),
    );
    expect(cmCountDbErr["code"]).toBe("DATABASE_NOT_FOUND");

    const cmStatsDbErr = asRecord(
      await api.vector.stats({
        table: "vec_items",
        database: "nonexistent_db",
      }),
    );
    expect(cmStatsDbErr["code"]).toBe("DATABASE_NOT_FOUND");
  });

  it("gates Code Mode swapping, JSON-in-table, dotted table.column splitting, and omitted-table heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    await seedVectorTables();

    // Direct validation schemas reject omitted table with dotted vectorColumn
    expect(
      VectorCountDirectValidationSchema.safeParse({
        vectorColumn: "vec_items.vector",
      }).success,
    ).toBe(false);
    expect(
      VectorStatsDirectValidationSchema.safeParse({
        vectorColumn: "custom_no_dims.embedding",
      }).success,
    ).toBe(false);

    // Direct MCP sqlite_vector_count rejects Code Mode heuristic inputs literally
    const directCountSwappedSchema = await callMcp("sqlite_vector_count", {
      table: "main",
      schema: "vec_items",
    });
    expect(directCountSwappedSchema.parsed["success"]).toBe(false);
    expect(directCountSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directCountDottedSwapped = await callMcp("sqlite_vector_count", {
      table: "vec_items.main",
    });
    expect(directCountDottedSwapped.parsed["success"]).toBe(false);
    expect(directCountDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directCountDottedSplit = await callMcp("sqlite_vector_count", {
      table: "custom_no_dims.embedding",
    });
    expect(directCountDottedSplit.parsed["success"]).toBe(false);
    expect(directCountDottedSplit.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directCountJsonInTable = await callMcp("sqlite_vector_count", {
      table: '{"table":"vec_items"}',
    });
    expect(directCountJsonInTable.parsed["success"]).toBe(false);
    expect(directCountJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directCountJsonInTableWithSchema = await callMcp(
      "sqlite_vector_count",
      {
        table: '{"table":"vec_items","schema":"missing_db"}',
      },
    );
    expect(directCountJsonInTableWithSchema.parsed["success"]).toBe(false);
    expect(directCountJsonInTableWithSchema.parsed["code"]).toBe(
      "TABLE_NOT_FOUND",
    );

    const directCountOmittedTable = await callMcp("sqlite_vector_count", {
      vectorColumn: "vec_items.vector",
    });
    expect(directCountOmittedTable.parsed["success"]).toBe(false);
    expect(directCountOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directCountSwappedTarget = await callMcp("sqlite_vector_count", {
      table: "main",
      vectorColumn: "vec_items",
    });
    expect(directCountSwappedTarget.parsed["success"]).toBe(false);
    expect(directCountSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directCountSchemaAsVecCol = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      vectorColumn: "main",
    });
    expect(directCountSchemaAsVecCol.parsed["success"]).toBe(false);
    expect(directCountSchemaAsVecCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    // Direct MCP sqlite_vector_stats rejects Code Mode heuristic inputs literally
    const directStatsSwappedSchema = await callMcp("sqlite_vector_stats", {
      table: "main",
      schema: "vec_items",
    });
    expect(directStatsSwappedSchema.parsed["success"]).toBe(false);
    expect(directStatsSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directStatsDottedSwapped = await callMcp("sqlite_vector_stats", {
      table: "vec_items.main",
    });
    expect(directStatsDottedSwapped.parsed["success"]).toBe(false);
    expect(directStatsDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directStatsDottedSplit = await callMcp("sqlite_vector_stats", {
      table: "custom_no_dims.embedding",
    });
    expect(directStatsDottedSplit.parsed["success"]).toBe(false);
    expect(directStatsDottedSplit.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directStatsJsonInTable = await callMcp("sqlite_vector_stats", {
      table: '{"table":"vec_items"}',
    });
    expect(directStatsJsonInTable.parsed["success"]).toBe(false);
    expect(directStatsJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directStatsOmittedTable = await callMcp("sqlite_vector_stats", {
      vectorColumn: "custom_no_dims.embedding",
    });
    expect(directStatsOmittedTable.parsed["success"]).toBe(false);
    expect(directStatsOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directStatsSwappedTarget = await callMcp("sqlite_vector_stats", {
      table: "main",
      vectorColumn: "vec_items",
    });
    expect(directStatsSwappedTarget.parsed["success"]).toBe(false);
    expect(directStatsSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directStatsSchemaAsVecCol = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      vectorColumn: "main",
    });
    expect(directStatsSchemaAsVecCol.parsed["success"]).toBe(false);
    expect(directStatsSchemaAsVecCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    // Code Mode retains swapped, dotted-split, JSON-in-table, and omitted-table heuristics
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );

    const cmCountSwappedSchema = asRecord(
      await api.vector.count({ table: "main", schema: "vec_items" }),
    );
    expect(cmCountSwappedSchema["success"]).toBe(true);
    expect(cmCountSwappedSchema["count"]).toBe(4);

    const cmCountDottedSplit = asRecord(
      await api.vector.count({ table: "custom_no_dims.embedding" }),
    );
    expect(cmCountDottedSplit["success"]).toBe(true);
    expect(cmCountDottedSplit["count"]).toBe(2);

    const cmCountOmittedTable = asRecord(
      await api.vector.count({ vectorColumn: "custom_no_dims.embedding" }),
    );
    expect(cmCountOmittedTable["success"]).toBe(true);
    expect(cmCountOmittedTable["count"]).toBe(2);

    const cmCountSwappedTarget = asRecord(
      await api.vector.count({ table: "main", vectorColumn: "vec_items" }),
    );
    expect(cmCountSwappedTarget["success"]).toBe(true);
    expect(cmCountSwappedTarget["count"]).toBe(4);

    const cmCountJsonInTable = asRecord(
      await api.vector.count({ table: '{"table":"vec_items"}' }),
    );
    expect(cmCountJsonInTable["success"]).toBe(true);
    expect(cmCountJsonInTable["count"]).toBe(4);

    const cmStatsSwappedSchema = asRecord(
      await api.vector.stats({ table: "main", schema: "vec_items" }),
    );
    expect(cmStatsSwappedSchema["success"]).toBe(true);
    expect(cmStatsSwappedSchema["sampleSize"]).toBe(4);

    const cmStatsDottedSplit = asRecord(
      await api.vector.stats({ table: "custom_no_dims.embedding" }),
    );
    expect(cmStatsDottedSplit["success"]).toBe(true);
    expect(cmStatsDottedSplit["sampleSize"]).toBe(2);

    const cmStatsOmittedTable = asRecord(
      await api.vector.stats({ vectorColumn: "custom_no_dims.embedding" }),
    );
    expect(cmStatsOmittedTable["success"]).toBe(true);
    expect(cmStatsOmittedTable["sampleSize"]).toBe(2);

    const cmStatsSwappedTarget = asRecord(
      await api.vector.stats({ table: "main", vectorColumn: "vec_items" }),
    );
    expect(cmStatsSwappedTarget["success"]).toBe(true);
    expect(cmStatsSwappedTarget["sampleSize"]).toBe(4);

    const cmStatsSchemaAsVecCol = asRecord(
      await api.vector.stats({ table: "vec_items", vectorColumn: "main" }),
    );
    expect(cmStatsSchemaAsVecCol["success"]).toBe(true);
    expect(cmStatsSchemaAsVecCol["sampleSize"]).toBe(4);
  });

  it("never leaks 'received symbol' on sentinel rejections in Direct MCP or Code Mode", async () => {
    await seedVectorTables();
    const countDirect = directTools.get("sqlite_vector_count");
    const statsDirect = directTools.get("sqlite_vector_stats");
    if (countDirect === undefined || statsDirect === undefined) {
      throw new Error("Expected direct count/stats handlers");
    }
    const api = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );

    const cyclicObj: Record<string, unknown> = { table: "vec_items" };
    cyclicObj["self"] = cyclicObj;

    const sparseArr: unknown[] = [];
    sparseArr[1] = "vec_items";

    const ownCtorObj: Record<string, unknown> = { table: "vec_items" };
    Object.defineProperty(ownCtorObj, "constructor", {
      value: "polluted",
      enumerable: true,
      configurable: true,
    });

    const ownProtoKeyObj: Record<string, unknown> = { table: "vec_items" };
    Object.defineProperty(ownProtoKeyObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    const symKeyObj: Record<string | symbol, unknown> = {
      table: "vec_items",
      [Symbol("s")]: 1,
    };

    const dirtyArr = Object.assign(["vec_items"], { dirty: 1 });

    const sentinelPayloads: unknown[] = [
      new Date(),
      new CustomBox(),
      cyclicObj,
      sparseArr,
      ownCtorObj,
      ownProtoKeyObj,
      symKeyObj,
      dirtyArr,
      { table: "   ", tableName: "vec_items" },
      { table: "vec_items", vectorColumn: "   ", col: "vector" },
      '{"table":"vec_items","__proto__":{"polluted":true}}',
    ];

    for (const payload of sentinelPayloads) {
      for (const schema of [
        VectorCountValidationSchema,
        VectorCountDirectValidationSchema,
        VectorStatsValidationSchema,
        VectorStatsDirectValidationSchema,
      ]) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }

      const directCountRes = asRecord(await countDirect(payload));
      expect(directCountRes["success"]).toBe(false);
      expect(directCountRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directCountRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );

      const directStatsRes = asRecord(await statsDirect(payload));
      expect(directStatsRes["success"]).toBe(false);
      expect(directStatsRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directStatsRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );
    }

    const cmSentinelPayloads: unknown[] = [
      new Date(),
      cyclicObj,
      ownCtorObj,
      ownProtoKeyObj,
      { table: "   ", tableName: "vec_items" },
      { table: "vec_items", vectorColumn: "   ", col: "vector" },
      '{"table":"vec_items","__proto__":{"polluted":true}}',
    ];
    for (const payload of cmSentinelPayloads) {
      const cmCountRes = asRecord(await api.vector.count(payload));
      expect(cmCountRes["success"]).toBe(false);
      expect(String(cmCountRes["error"] ?? "")).not.toMatch(/received symbol/i);

      const cmStatsRes = asRecord(await api.vector.stats(payload));
      expect(cmStatsRes["success"]).toBe(false);
      expect(String(cmStatsRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Direct validation schemas strictly reject null/undefined, Code Mode containers/markers,
    // TypedArray/BigInt/quoted/array numeric values, empty filters, and empty canonical overrides
    const rawCondMapArr = [{ column: "category", operator: "=", value: "tech" }];
    Object.defineProperty(rawCondMapArr, "_rawConditionMap", {
      value: { category: "tech" },
      enumerable: false,
      configurable: true,
      writable: false,
    });
    expect(
      VectorCountValidationSchema.safeParse({
        table: "vec_items",
        conditions: rawCondMapArr,
      }).success,
    ).toBe(true);
    expect(
      VectorCountDirectValidationSchema.safeParse({
        table: "vec_items",
        conditions: rawCondMapArr,
      }).success,
    ).toBe(false);
    expect(
      VectorStatsValidationSchema.safeParse({
        table: "vec_items",
        conditions: rawCondMapArr,
      }).success,
    ).toBe(true);
    expect(
      VectorStatsDirectValidationSchema.safeParse({
        table: "vec_items",
        conditions: rawCondMapArr,
      }).success,
    ).toBe(false);

    const commonDirectRejects: unknown[] = [
      null,
      undefined,
      ["vec_items"],
      new Set(["vec_items"]),
      new Map<string, unknown>([["table", "vec_items"]]),
      '{"table":"vec_items"}',
      { table: ["vec_items"] },
      { table: new Set(["vec_items"]) },
      { table: new Map([["table", "vec_items"]]) },
      { table: "vec_items", schema: ["temp"] },
      { table: "vec_items", vectorColumn: ["vector"] },
      { table: "vec_items", vectorColumn: new Set(["vector"]) },
      { table: "vec_items", conditions: [] },
      { table: "vec_items", conditions: {} },
      { table: "vec_items", conditions: "   " },
      { table: "vec_items", whereClause: "" },
      { table: "vec_items", whereClause: "   " },
      { table: "vec_items", whereClause: { category: "tech" } },
      { table: "vec_items", conditions: [], filter: { category: "tech" } },
      { table: "vec_items", conditions: {}, where: { category: "tech" } },
      { table: "vec_items", whereClause: "", where: "id = 1" },
      {
        table: "vec_items",
        conditions: new Set([{ column: "category", operator: "=", value: "tech" }]),
      },
      { table: "vec_items", conditions: new Map([["category", "tech"]]) },
      {
        table: "vec_items",
        conditions: [{ column: "category", operator: "IN", value: new Set(["tech"]) }],
      },
    ];

    const directCountRejects: unknown[] = [
      ...commonDirectRejects,
      { table: "vec_items", dimensions: new Float32Array([3]) },
      { table: "vec_items", dimensions: 3n },
      { table: "vec_items", dimensions: [3] },
      { table: "vec_items", dimensions: new Set([3]) },
      { table: "vec_items", dimensions: "" },
      { table: "vec_items", dimensions: "   " },
      { table: "vec_items", dimensions: '"3"' },
      { table: "vec_items", dimensions: 0 },
      { table: "vec_items", dimensions: 1.5 },
    ];
    for (const payload of directCountRejects) {
      const res = VectorCountDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
      const directRes = asRecord(await countDirect(payload));
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }

    const directStatsRejects: unknown[] = [
      ...commonDirectRejects,
      { table: "vec_items", sampleSize: new Float32Array([5]) },
      { table: "vec_items", sampleSize: 5n },
      { table: "vec_items", sampleSize: [5] },
      { table: "vec_items", sampleSize: new Set([5]) },
      { table: "vec_items", sampleSize: "" },
      { table: "vec_items", sampleSize: "   " },
      { table: "vec_items", sampleSize: '"5"' },
      { table: "vec_items", sampleSize: 0 },
      { table: "vec_items", sampleSize: 100001 },
      { table: "vec_items", sampleSize: 1.5 },
    ];
    for (const payload of directStatsRejects) {
      const res = VectorStatsDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
      const directRes = asRecord(await statsDirect(payload));
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(directRes["error"] ?? "").toLowerCase()).not.toContain(
        "received symbol",
      );
    }

    // McpServer rejects blank/invalid numeric strings on dimensions and sampleSize cleanly
    const mcpEmptyDim = await callMcp("sqlite_vector_count", {
      table: "vec_items",
      dimensions: "",
    });
    expect(mcpEmptyDim.parsed["success"]).toBe(false);
    expect(mcpEmptyDim.parsed["code"]).toBe("VALIDATION_ERROR");

    const mcpEmptySample = await callMcp("sqlite_vector_stats", {
      table: "vec_items",
      sampleSize: "   ",
    });
    expect(mcpEmptySample.parsed["success"]).toBe(false);
    expect(mcpEmptySample.parsed["code"]).toBe("VALIDATION_ERROR");
  });
});

describe("Vector Part 4 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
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
      ): Promise<{ isError: boolean; parsed: Record<string, unknown>; rawText: string }> {
        const res = await client.callTool({ name, arguments: args });
        const content = Array.isArray(res.content) ? res.content : [];
        const first = content[0];
        const rawText =
          typeof first === "object" &&
          first !== null &&
          "type" in first &&
          first.type === "text" &&
          "text" in first &&
          typeof first.text === "string"
            ? first.text
            : "";

        let parsed: Record<string, unknown> = {};
        if (
          res.structuredContent !== undefined &&
          res.structuredContent !== null &&
          typeof res.structuredContent === "object" &&
          !Array.isArray(res.structuredContent)
        ) {
          parsed = Object.fromEntries(Object.entries(res.structuredContent));
          if (res.isError !== true && parsed["success"] !== false) {
            assertNoUndefinedValues(res.structuredContent);
          }
        } else if (rawText.startsWith("{")) {
          parsed = asRecord(JSON.parse(rawText));
          if (res.isError !== true && parsed["success"] !== false) {
            assertNoUndefinedValues(parsed);
          }
        } else {
          parsed = { text: rawText };
        }

        return {
          isError: res.isError === true,
          parsed,
          rawText,
        };
      }

      beforeEach(async () => {
        adapter = backend.create();
        await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
        const ctx: RequestContext = {
          scopes: ["read", "write", "admin"],
          timestamp: new Date(),
          requestId: `vector-part4-${backend.label}`,
        };
        const defs = new Map(
          adapter.getToolDefinitions().map((d) => [d.name, d] as const),
        );
        callDirect = async (name: string, params: unknown) => {
          const def = defs.get(name);
          if (!def) throw new Error(`Missing tool ${name}`);
          return asRecord(await def.handler(params, ctx));
        };

        mcpServer = new McpServer({
          name: `test-vector-part4-${backend.label}`,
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

      it("supports main, temp, attached DBs, dotted/prefixed identifiers, JSONB/BLOB filtering, WASM DQS, WITHOUT ROWID, and structured error parity", async () => {
        const listed = await client.listTools();
        const countSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_count",
        );
        const statsSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_stats",
        );
        expect(countSchema?.inputSchema.additionalProperties).toBe(false);
        expect(statsSchema?.inputSchema.additionalProperties).toBe(false);
        expect(countSchema?.inputSchema.required).toBeUndefined();
        expect(statsSchema?.inputSchema.required).toBeUndefined();
        expect(
          Object.keys(countSchema?.inputSchema.properties ?? {}).length,
        ).toBe(32);
        expect(
          Object.keys(statsSchema?.inputSchema.properties ?? {}).length,
        ).toBe(34);

        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_vec");

        // Main table with JSON text, JSONB array, JSONB non-array, ASCII BLOB, NaN/Inf BLOB, and valid Float32 BLOB
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p4_main (id INTEGER PRIMARY KEY, vector ANY, dimensions INTEGER, category TEXT, score REAL)",
        );
        const nanBuf = new Uint8Array(
          new Float32Array([Number.NaN, 1, 2]).buffer,
        );
        const infBuf = new Uint8Array(
          new Float32Array([Number.POSITIVE_INFINITY, 1, 2]).buffer,
        );
        const validBuf = new Uint8Array(new Float32Array([1, 2, 2]).buffer);
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p4_main (id, vector, dimensions, category, score) VALUES " +
            "(1, '[3, 4, 0]', 3, 'json', 10.5), " +
            "(2, jsonb('[0, 6, 8, 0]'), NULL, 'jsonb_4d', 20.5), " +
            "(3, jsonb('{\"a\":1234}'), 3, 'jsonb_obj', 30.5), " +
            "(4, CAST('not_a_vector' AS BLOB), 3, 'ascii_blob', 40.5), " +
            "(5, ?, 3, 'nan_blob', 50.5), " +
            "(6, ?, 3, 'inf_blob', 60.5), " +
            "(7, ?, 3, 'valid_blob', 70.5)",
          [nanBuf, infBuf, validBuf],
        );

        // Temp table with literal dotted table name & table-prefixed column
        await adapter.executeWriteQuery(
          'CREATE TEMP TABLE "dot.p4_temp" (id INTEGER PRIMARY KEY, "dot.p4_temp.emb" TEXT, tag TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO temp."dot.p4_temp" (id, "dot.p4_temp.emb", tag) VALUES (1, \'[3, 4]\', \'a\'), (2, \'[0, 5]\', \'b\')',
        );

        // Attached DB table
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_vec.parity_p4_aux (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER DEFAULT 2)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO aux_vec.parity_p4_aux (id, vector) VALUES (1, '[3, 4]'), (2, '[0, 1]')",
        );

        // WITHOUT ROWID table
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p4_no_rowid (k TEXT PRIMARY KEY, vector TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p4_no_rowid (k, vector) VALUES ('a', '[3, 4]')",
        );

        // Main counts (total valid vectors = 3: ids 1, 2, 7; 3D = 2; 4D = 1)
        const cntAll = await callMcp("sqlite_vector_count", {
          table: "parity_p4_main",
          vectorColumn: "vector",
        });
        expect(cntAll.isError).toBe(false);
        expect(cntAll.parsed["count"]).toBe(3);

        const cnt3D = await callMcp("sqlite_vector_count", {
          table: "parity_p4_main",
          dimensions: 3,
        });
        expect(cnt3D.isError).toBe(false);
        expect(cnt3D.parsed["count"]).toBe(2);

        const cnt4D = await callMcp("sqlite_vector_count", {
          table: "parity_p4_main",
          dimensions: 4,
          whereClause: "score > 15 AND score < 25",
        });
        expect(cnt4D.isError).toBe(false);
        expect(cnt4D.parsed["count"]).toBe(1);

        // Main stats (samples only valid 3 vectors: magnitudes 5, 10, 3)
        const statsAll = await callMcp("sqlite_vector_stats", {
          table: "parity_p4_main",
        });
        expect(statsAll.isError).toBe(false);
        expect(statsAll.parsed["sampleSize"]).toBe(3);
        expect("dimensions" in statsAll.parsed).toBe(false);
        const mag = asRecord(statsAll.parsed["magnitudeStats"]);
        expect(mag["min"]).toBeCloseTo(3, 5);
        expect(mag["max"]).toBeCloseTo(10, 5);
        expect(mag["avg"]).toBeCloseTo(6, 5);

        // Temp literal dotted table + table-prefixed column
        const tempCount = await callMcp("sqlite_vector_count", {
          table: "dot.p4_temp",
          schema: "temp",
          vectorColumn: "dot.p4_temp.emb",
          conditions: [{ column: "tag", operator: "=", value: "a" }],
        });
        expect(tempCount.isError).toBe(false);
        expect(tempCount.parsed["count"]).toBe(1);

        const tempStats = await callMcp("sqlite_vector_stats", {
          table: "dot.p4_temp",
          db: "temp",
          vectorColumn: '"dot.p4_temp.emb"',
        });
        expect(tempStats.isError).toBe(false);
        expect(tempStats.parsed["sampleSize"]).toBe(2);
        expect(tempStats.parsed["dimensions"]).toBe(2);

        // Attached DB via alias
        const auxCount = await callMcp("sqlite_vector_count", {
          table: "parity_p4_aux",
          alias: "aux_vec",
          dimensions: 2,
        });
        expect(auxCount.isError).toBe(false);
        expect(auxCount.parsed["count"]).toBe(2);

        const auxStats = await callMcp("sqlite_vector_stats", {
          table: "parity_p4_aux",
          database: "aux_vec",
          sampleSize: 1,
        });
        expect(auxStats.isError).toBe(false);
        expect(auxStats.parsed["sampleSize"]).toBe(1);
        expect(auxStats.parsed["dimensions"]).toBe(2);

        // WASM DQS parity: missing vectorColumn & condition column must fail COLUMN_NOT_FOUND
        const dqsVecCount = await callMcp("sqlite_vector_count", {
          table: "dot.p4_temp",
          schema: "temp",
          vectorColumn: "no_such_vec",
        });
        expect(dqsVecCount.parsed["success"]).toBe(false);
        expect(dqsVecCount.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        const dqsCondCount = await callMcp("sqlite_vector_count", {
          table: "parity_p4_aux",
          schema: "aux_vec",
          conditions: [{ column: "no_such_cond", operator: "=", value: "x" }],
        });
        expect(dqsCondCount.parsed["success"]).toBe(false);
        expect(dqsCondCount.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        const dqsVecStats = await callMcp("sqlite_vector_stats", {
          table: "parity_p4_aux",
          schema: "aux_vec",
          vectorColumn: "no_such_vec",
        });
        expect(dqsVecStats.parsed["success"]).toBe(false);
        expect(dqsVecStats.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        const dqsCondStats = await callMcp("sqlite_vector_stats", {
          table: "parity_p4_aux",
          schema: "aux_vec",
          conditions: [{ column: "no_such_cond", operator: "=", value: "x" }],
        });
        expect(dqsCondStats.parsed["success"]).toBe(false);
        expect(dqsCondStats.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        // WITHOUT ROWID parity
        const nrCount = await callMcp("sqlite_vector_count", {
          table: "parity_p4_no_rowid",
          conditions: [{ column: "rowid", operator: "=", value: 1 }],
        });
        expect(nrCount.parsed["success"]).toBe(false);
        expect(nrCount.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        const nrStats = await callMcp("sqlite_vector_stats", {
          table: "parity_p4_no_rowid",
          conditions: [{ column: "_rowid_", operator: "=", value: 1 }],
        });
        expect(nrStats.parsed["success"]).toBe(false);
        expect(nrStats.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        // Structured error parity (zero raw -32602 or "received symbol" leaks)
        for (const [toolName, args, expectedCode] of [
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", schema: "missing_db" },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_count",
            { table: "missing_tbl" },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", schema: "" },
            "INVALID_IDENTIFIER",
          ],
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", dimensions: "" },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", conditions: [] },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", whereClause: "   " },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_count",
            { table: "parity_p4_main", whereClause: "1=1; DROP TABLE parity_p4_main" },
            "UNSAFE_WHERE_CLAUSE",
          ],
          [
            "sqlite_vector_stats",
            { table: "parity_p4_main", database: "missing_db" },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_stats",
            { table: "missing_tbl" },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_vector_stats",
            { table: "parity_p4_main", sampleSize: "" },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_stats",
            { table: "parity_p4_main", sampleSize: 100001 },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_stats",
            { table: "parity_p4_main", conditions: {} },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_stats",
            { table: "parity_p4_main", whereClause: "1=1; DROP TABLE parity_p4_main" },
            "UNSAFE_WHERE_CLAUSE",
          ],
        ] as const) {
          const res = await callMcp(toolName, { ...args });
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe(expectedCode);
          expect(String(res.parsed["error"] ?? "").toLowerCase()).not.toContain(
            "received symbol",
          );
        }

        const nullCountDirect = await callDirect("sqlite_vector_count", null);
        expect(nullCountDirect["success"]).toBe(false);
        expect(nullCountDirect["code"]).toBe("VALIDATION_ERROR");

        const nullStatsDirect = await callDirect("sqlite_vector_stats", null);
        expect(nullStatsDirect["success"]).toBe(false);
        expect(nullStatsDirect["code"]).toBe("VALIDATION_ERROR");
      });
    });
  }
});
