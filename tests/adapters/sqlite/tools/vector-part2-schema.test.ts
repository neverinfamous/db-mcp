/**
 * Vector Part 2 (sqlite_vector_batch_store & sqlite_vector_search)
 * Dual-Schema MCP Registration, Strict Rejection, Domain Edge Cases & Code Mode Regression Suite
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import {
  VectorBatchStoreSchema,
  VectorBatchStoreValidationSchema,
  VectorBatchStoreDirectValidationSchema,
  VectorCountValidationSchema,
  VectorSearchSchema,
  VectorSearchValidationSchema,
  VectorSearchDirectValidationSchema,
  VectorStatsValidationSchema,
  VectorStoreValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../src/types/index.js";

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

describe("Vector Part 2 Dual Schema, Strict Validation & Domain Audit", () => {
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
    return (await fn(params)) as Record<string, unknown>;
  }

  async function callMcp(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    isError: boolean;
    parsed: Record<string, unknown>;
  }> {
    const res = await client.callTool({ name, arguments: args });
    if (
      res.structuredContent !== undefined &&
      res.structuredContent !== null &&
      typeof res.structuredContent === "object"
    ) {
      return {
        isError: res.isError === true,
        parsed: res.structuredContent as Record<string, unknown>,
      };
    }
    const first = res.content[0];
    const text =
      first !== undefined && "text" in first && typeof first.text === "string"
        ? first.text
        : "{}";
    const parsed = JSON.parse(text) as Record<string, unknown>;
    return {
      isError: res.isError === true,
      parsed,
    };
  }

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    directTools = new Map();
    const ctx = {
      scopes: ["read", "write", "admin"],
      timestamp: new Date(),
      requestId: "vector-part2-test",
    } as RequestContext;
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part2", version: "1.0.0" });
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
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
    clearToolScopes();
  });

  it("exposes pure ZodObject .strict() schemas with documented aliases and no required array in tools/list", async () => {
    expect(VectorBatchStoreSchema._zod.def.type).toBe("object");
    expect(VectorSearchSchema._zod.def.type).toBe("object");

    const listed = await client.listTools();
    const batchTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_batch_store",
    );
    const searchTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_search",
    );

    expect(batchTool).toBeDefined();
    expect(searchTool).toBeDefined();

    for (const tool of [batchTool, searchTool]) {
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      const props = tool?.inputSchema.properties ?? {};
      expect(Object.keys(props).length).toBeGreaterThan(0);
      for (const [propName, propSchema] of Object.entries(props)) {
        const desc =
          typeof propSchema === "object" &&
          propSchema !== null &&
          "description" in propSchema
            ? propSchema.description
            : undefined;
        expect(
          typeof desc === "string" && desc.trim().length > 0,
          `Missing description for property '${propName}' on '${tool?.name}'`,
        ).toBe(true);
      }
    }

    const batchProps = Object.keys(batchTool?.inputSchema.properties ?? {});
    expect(batchProps).toEqual(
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
        "idColumn",
        "idCol",
        "id_col",
        "id_column",
        "pk",
        "primaryKey",
        "primary_key",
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
        "items",
        "rows",
        "vectors",
        "data",
        "records",
        "entries",
        "batch",
      ]),
    );
    expect(batchProps.length).toBe(36);

    const searchProps = Object.keys(searchTool?.inputSchema.properties ?? {});
    expect(searchProps).toEqual(
      expect.arrayContaining([
        "table",
        "schema",
        "database",
        "db",
        "alias",
        "vectorColumn",
        "queryVector",
        "vector",
        "vec",
        "embedding",
        "query_vector",
        "query",
        "metric",
        "distanceMetric",
        "similarityMetric",
        "limit",
        "topK",
        "k",
        "conditions",
        "condition",
        "filter",
        "whereClause",
        "where",
        "where_clause",
        "minSimilarity",
        "threshold",
        "maxDistance",
        "maxDist",
        "returnColumns",
        "select",
        "includeVector",
        "returnVector",
      ]),
    );
    expect(searchProps.length).toBe(75);
  });

  it("executes batch_store and search over MCP with canonical fields, aliases, null optionals, < / > filters, and metrics", async () => {
    await callMcp("sqlite_vector_create_table", {
      tableName: "mcp_batch_vecs",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [
        { name: "category", type: "TEXT" },
        { name: "score", type: "INTEGER" },
      ],
    });
    await callMcp("sqlite_vector_create_table", {
      tableName: "mcp_temp_batch",
      schema: "temp",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [{ name: "tag", type: "TEXT" }],
    });

    // Empty items check
    const emptyBatch = await callMcp("sqlite_vector_batch_store", {
      table: "mcp_batch_vecs",
      items: [],
    });
    expect(emptyBatch.isError).toBe(false);
    expect(emptyBatch.parsed).toEqual({
      success: true,
      stored: 0,
      message: "No items provided",
    });

    // Canonical + JSON string + tuple + alias item forms
    const batchCanonical = await callMcp("sqlite_vector_batch_store", {
      table: "mcp_batch_vecs",
      items: [
        {
          id: 1,
          vector: [1, 0, 0],
          metadata: { category: "tech", score: 10 },
        },
        {
          id: 2,
          vector: "[0.9, 0.1, 0]",
          metadata: '{"category":"tech","score":20}',
        },
        [3, [0, 1, 0], { category: "science", score: 30 }],
      ],
    });
    expect(batchCanonical.isError).toBe(false);
    assertNoUndefinedValues(batchCanonical.parsed);
    expect(batchCanonical.parsed).toEqual({
      success: true,
      stored: 3,
      dimensions: 3,
    });

    // Aliases + item aliases + null optionals + temp schema scoping
    const batchAliases = await callMcp("sqlite_vector_batch_store", {
      tableName: "mcp_temp_batch",
      database: "temp",
      pk: null,
      vecCol: null,
      rows: [
        { rowId: 10, vec: [0, 0, 1], meta: { tag: "z" } },
        { key: 11, embedding: [1, 0, 0], extra: null },
      ],
    });
    expect(batchAliases.isError).toBe(false);
    expect(batchAliases.parsed).toEqual({
      success: true,
      stored: 2,
      dimensions: 3,
    });

    // Dictionary shorthand in items + null optionals on top-level canonical batch
    const batchDict = await callMcp("sqlite_vector_batch_store", {
      table: "mcp_batch_vecs",
      schema: null,
      idColumn: null,
      vectorColumn: null,
      items: { "4": [0, 0, 1] },
    });
    expect(batchDict.isError).toBe(false);
    expect(batchDict.parsed).toEqual({
      success: true,
      stored: 1,
      dimensions: 3,
    });

    // Search with < and > in whereClause over MCP
    const searchLtGt = await callMcp("sqlite_vector_search", {
      table: "mcp_batch_vecs",
      queryVector: [1, 0, 0],
      whereClause: "score > 10 AND score < 30",
      returnColumns: ["id", "category", "score"],
      includeVector: false,
    });
    expect(searchLtGt.isError).toBe(false);
    assertNoUndefinedValues(searchLtGt.parsed);
    expect(searchLtGt.parsed["count"]).toBe(1);
    expect(
      (searchLtGt.parsed["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(2);

    // Search with aliases, metric alias, filter map, null optionals, and includeVector
    const searchAliases = await callMcp("sqlite_vector_search", {
      tbl: "mcp_batch_vecs",
      schema: null,
      col: null,
      embedding: "[1, 0, 0]",
      distanceMetric: "l2",
      topK: "2",
      filter: { category: "tech" },
      whereClause: null,
      minSimilarity: null,
      maxDistance: null,
      select: "id, category",
      returnVector: "true",
    });
    expect(searchAliases.isError).toBe(false);
    expect(searchAliases.parsed["metric"]).toBe("euclidean");
    expect(searchAliases.parsed["count"]).toBe(2);
    const firstRow = (
      searchAliases.parsed["rows"] as Record<string, unknown>[]
    )[0];
    expect(Array.isArray(firstRow?.["vector"])).toBe(true);

    // Search temp schema via db alias + dot product metric
    const searchTemp = await callMcp("sqlite_vector_search", {
      tableName: "mcp_temp_batch",
      db: "temp",
      query: [0, 0, 1],
      similarityMetric: "inner_product",
      k: 5,
      minSimilarity: 0.5,
      include_vector: null,
    });
    expect(searchTemp.isError).toBe(false);
    expect(searchTemp.parsed["metric"]).toBe("dot");
    expect(searchTemp.parsed["count"]).toBe(1);
    expect(
      (searchTemp.parsed["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(10);
  });

  it("rejects unknown keys and conflicting aliases over MCP with VALIDATION_ERROR", async () => {
    const rejects: { name: string; args: Record<string, unknown> }[] = [
      {
        name: "sqlite_vector_batch_store",
        args: { table: "t", items: [], unknownKey: true },
      },
      {
        name: "sqlite_vector_batch_store",
        args: {
          table: "t",
          items: [{ id: 1, vector: [1, 0] }],
          extraKey: "nope",
        },
      },
      {
        name: "sqlite_vector_batch_store",
        args: {
          table: "t",
          items: [{ id: 1, vector: [1, 0], bogusItemKey: 123 }],
        },
      },
      {
        name: "sqlite_vector_batch_store",
        args: {
          table: "t",
          tableName: "t2",
          items: [],
        },
      },
      {
        name: "sqlite_vector_batch_store",
        args: {
          table: "t",
          items: [{ id: 1, rowId: 2, vector: [1, 0] }],
        },
      },
      {
        name: "sqlite_vector_batch_store",
        args: {
          table: "t",
          database: 123 as unknown as string,
          items: [],
        },
      },
      {
        name: "sqlite_vector_search",
        args: { table: "t", queryVector: [1, 0], unknownKey: true },
      },
      {
        name: "sqlite_vector_search",
        args: {
          table: "t",
          queryVector: [1, 0],
          where: "id = 1",
          whereClause: "id = 2",
        },
      },
      {
        name: "sqlite_vector_search",
        args: {
          table: "t",
          queryVector: [1, 0],
          condition: { a: 1 },
          filter: { b: 2 },
        },
      },
      {
        name: "sqlite_vector_search",
        args: {
          table: "t",
          schema: 123 as unknown as string,
          queryVector: [1, 0],
        },
      },
    ];

    for (const tc of rejects) {
      const res = await callMcp(tc.name, tc.args);
      expect(res.parsed["success"]).toBe(false);
      expect(res.parsed["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects non-plain JS objects, dirty containers, Symbol keys, own __proto__, and disallowed TypedArrays while preserving binary coercion", async () => {
    class CustomBox {
      value = 1;
    }

    const dirtyArr = [1, 2, 3];
    Object.assign(dirtyArr, { extra: "dirty" });

    const hiddenDirtyArr = [1, 2, 3];
    Object.defineProperty(hiddenDirtyArr, "hidden", {
      value: 1,
      enumerable: false,
    });

    const dirtyFloat = new Float32Array([1, 2, 3]);
    Object.assign(dirtyFloat, { extra: "dirty" });

    const dirtySet = new Set([{ id: 1, vector: [1, 2] }]);
    Object.assign(dirtySet, { extra: "dirty" });

    const dirtyMap = new Map<string, unknown>([
      ["table", "tbl"],
      ["items", []],
    ]);
    Object.assign(dirtyMap, { extra: "dirty" });

    const symObj: Record<string | symbol, unknown> = {
      table: "tbl",
      items: [],
      [Symbol("secret")]: true,
    };

    const protoObj = JSON.parse(
      '{"table":"tbl","items":[],"__proto__":{"polluted":true}}',
    ) as unknown;
    const protoMeta = JSON.parse(
      '{"__proto__":{"polluted":true},"tag":"ok"}',
    ) as unknown;

    const batchRejects: unknown[] = [
      new Date(),
      /regex/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Float32Array([1, 2]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      Buffer.from([1, 2]),
      { table: new Uint8Array([1, 2]), items: [] },
      { table: "tbl", schema: new Float32Array([1]), items: [] },
      { table: "tbl", idColumn: new Float32Array([1]), items: [] },
      {
        table: "tbl",
        vectorColumn: new DataView(new ArrayBuffer(4)),
        items: [],
      },
      { table: "tbl", items: new Float32Array([1, 2]) },
      { table: "tbl", items: [{ id: 1, vector: dirtyArr }] },
      { table: "tbl", items: [{ id: 1, vector: hiddenDirtyArr }] },
      { table: "tbl", items: [{ id: 1, vector: dirtyFloat }] },
      { table: "tbl", items: dirtySet },
      dirtyMap,
      symObj,
      protoObj,
      { table: "tbl", items: [{ id: 1, vector: [1, 2], metadata: new Date() }] },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: { created: new Date() } }],
      },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: { re: /abc/ } }],
      },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: { cls: new CustomBox() } }],
      },
      {
        table: "tbl",
        items: [
          { id: 1, vector: [1, 2], metadata: Buffer.from([1, 2]) },
        ],
      },
      { table: "tbl", items: [{ id: 1, vector: [1, 2], metadata: protoMeta }] },
      {
        table: "tbl",
        items: '[{"id":1,"vector":[1,2],"__proto__":{"x":1}}]',
      },
      {
        table: "tbl",
        items: [
          {
            id: 1,
            vector: [1, 2],
            metadata: '{"__proto__":{"polluted":true}}',
          },
        ],
      },
      { table: "tbl", id: 1, vector: [1, 2], extraUnknown: 1 },
      { table: "tbl", id: 1, rowId: 2, vector: [1, 2] },
    ];

    for (const payload of batchRejects) {
      expect(VectorBatchStoreValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    const searchRejects: unknown[] = [
      new Date(),
      /regex/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Float32Array([1, 2]),
      Buffer.from([1, 2]),
      { table: new Uint8Array([1, 2]), queryVector: [1, 2] },
      { table: "tbl", vectorColumn: new Float32Array([1]), queryVector: [1, 2] },
      { table: "tbl", metric: Buffer.from("cosine"), queryVector: [1, 2] },
      { table: "tbl", limit: new Float32Array([5]), queryVector: [1, 2] },
      { table: "tbl", whereClause: new Uint8Array([1]), queryVector: [1, 2] },
      { table: "tbl", returnColumns: new Uint8Array([1]), queryVector: [1, 2] },
      { table: "tbl", queryVector: dirtyArr },
      { table: "tbl", queryVector: hiddenDirtyArr },
      { table: "tbl", queryVector: dirtyFloat },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: { created: new Date() },
      },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: { blob: Buffer.from([1]) },
      },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: '{"__proto__":{"x":1}}',
      },
      { table: "tbl", queryVector: [1, 2], [Symbol("secret")]: true },
      JSON.parse('{"table":"tbl","queryVector":[1,2],"__proto__":{"x":1}}'),
    ];

    for (const payload of searchRejects) {
      expect(VectorSearchValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    // Intentional binary coercion MUST work for batch_store & search
    const f32 = new Float32Array([1, 2, 3]);
    const dv = new DataView(f32.buffer);
    const parsedBatch = VectorBatchStoreValidationSchema.parse({
      table: "typed_tbl",
      items: [
        {
          id: new Int32Array([7]),
          vector: dv,
          extra: { blob: Buffer.from([9, 8]) },
        },
        [8, new Float32Array([4, 5, 6])],
        { "15": new Float32Array([7, 8, 9]) },
      ],
    });
    expect(parsedBatch.items[0]?.id).toBe(7);
    expect(parsedBatch.items[0]?.vector).toEqual([1, 2, 3]);
    expect(Buffer.isBuffer(parsedBatch.items[0]?.metadata?.["blob"])).toBe(
      true,
    );
    expect(parsedBatch.items[1]?.id).toBe(8);
    expect(parsedBatch.items[1]?.vector).toEqual([4, 5, 6]);
    expect(parsedBatch.items[2]?.id).toBe(15);
    expect(parsedBatch.items[2]?.vector).toEqual([7, 8, 9]);

    const parsedFlat = VectorBatchStoreValidationSchema.parse({
      table: "typed_tbl",
      rowId: new Int32Array([19]),
      vec: new Float32Array([0.5, 0.5]),
      meta: { raw: new Uint8Array([1, 2]) },
    });
    expect(parsedFlat.items[0]?.id).toBe(19);
    expect(parsedFlat.items[0]?.vector).toEqual([0.5, 0.5]);

    for (const key of [
      "queryVector",
      "vector",
      "vec",
      "embedding",
      "query",
      "query_vector",
    ] as const) {
      const parsedSearch = VectorSearchValidationSchema.parse({
        table: "typed_tbl",
        [key]: new Float32Array([0.25, 0.75]),
      });
      expect(parsedSearch.queryVector).toEqual([0.25, 0.75]);
    }
  });

  it("handles domain edge cases, batch atomicity, zero vectors, and DATABASE_NOT_FOUND consistently", async () => {
    await callDirect("sqlite_vector_create_table", {
      tableName: "domain_batch",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [{ name: "label", type: "TEXT" }],
    });
    await callDirect("sqlite_vector_create_table", {
      tableName: "empty_vecs",
      dimensions: 3,
      idType: "INTEGER",
    });

    // Empty table search -> 0 rows
    const emptySearch = await callMcp("sqlite_vector_search", {
      table: "empty_vecs",
      queryVector: [1, 0, 0],
    });
    expect(emptySearch.isError).toBe(false);
    expect(emptySearch.parsed["count"]).toBe(0);
    expect(emptySearch.parsed["rows"]).toEqual([]);

    // DATABASE_NOT_FOUND on plain objects in Direct MCP, while wrapped tuple / Map / JSON string
    // are rejected with VALIDATION_ERROR in Direct MCP and report DATABASE_NOT_FOUND in Code Mode
    for (const badDbPayload of [
      {
        schema: "nonexistent_db",
        table: "domain_batch",
        items: [{ id: 1, vector: [1, 0, 0] }],
      },
      {
        database: "nonexistent_db",
        table: "domain_batch",
        items: [],
      },
    ]) {
      const res = await callDirect("sqlite_vector_batch_store", badDbPayload);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("DATABASE_NOT_FOUND");
    }

    const cmBadDbApi = createSqliteApi(
      adapter.getToolDefinitions() as ToolDefinition[],
    );
    for (const wrappedBadDbBatch of [
      [
        {
          schema: "nonexistent_db",
          table: "domain_batch",
          items: [{ id: 1, vector: [1, 0, 0] }],
        },
      ],
      new Map<string, unknown>([
        ["db", "nonexistent_db"],
        ["table", "domain_batch"],
        ["items", [{ id: 1, vector: [1, 0, 0] }]],
      ]),
      '{"alias":"nonexistent_db","table":"domain_batch","items":[]}',
    ]) {
      const directRes = await callDirect(
        "sqlite_vector_batch_store",
        wrappedBadDbBatch,
      );
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");

      const cmRes = (await cmBadDbApi.vector.batchStore(
        wrappedBadDbBatch,
      )) as Record<string, unknown>;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("DATABASE_NOT_FOUND");
    }

    const plainBadDbSearch = await callDirect("sqlite_vector_search", {
      schema: "nonexistent_db",
      table: "domain_batch",
      queryVector: [1, 0, 0],
    });
    expect(plainBadDbSearch["success"]).toBe(false);
    expect(plainBadDbSearch["code"]).toBe("DATABASE_NOT_FOUND");

    for (const badDbSearch of [
      [
        {
          schema: "nonexistent_db",
          table: "domain_batch",
          queryVector: [1, 0, 0],
        },
      ],
      new Map<string, unknown>([
        ["database", "nonexistent_db"],
        ["table", "domain_batch"],
        ["queryVector", [1, 0, 0]],
      ]),
      '{"db":"nonexistent_db","table":"domain_batch","queryVector":[1,0,0]}',
    ]) {
      const directRes = await callDirect("sqlite_vector_search", badDbSearch);
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");

      const cmRes = (await cmBadDbApi.vector.search(badDbSearch)) as Record<
        string,
        unknown
      >;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("DATABASE_NOT_FOUND");
    }

    // Seed initial row for atomicity verification
    await callMcp("sqlite_vector_batch_store", {
      table: "domain_batch",
      items: [{ id: 1, vector: [1, 0, 0], metadata: { label: "seed" } }],
    });

    // Mid-batch dimension mismatch must fail DIMENSION_MISMATCH and store 0 new rows
    const dimErr = await callMcp("sqlite_vector_batch_store", {
      table: "domain_batch",
      items: [
        { id: 2, vector: [0, 1, 0], metadata: { label: "ok" } },
        { id: 3, vector: [1, 0] },
      ],
    });
    expect(dimErr.parsed["success"]).toBe(false);
    expect(dimErr.parsed["code"]).toBe("DIMENSION_MISMATCH");

    // Mid-batch bad column failure must roll back the earlier valid row atomically
    const rollbackErr = await callMcp("sqlite_vector_batch_store", {
      table: "domain_batch",
      items: [
        { id: 2, vector: [0, 1, 0], metadata: { label: "rolled_back" } },
        { id: 3, vector: [0, 0, 1], metadata: { missing_col: "boom" } },
      ],
    });
    expect(rollbackErr.parsed["success"]).toBe(false);
    expect(rollbackErr.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const afterRollback = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [0, 1, 0],
    });
    expect(afterRollback.parsed["count"]).toBe(1);
    expect(
      (afterRollback.parsed["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(1);

    // Column / identifier / table errors on batch_store
    const sameCol = await callMcp("sqlite_vector_batch_store", {
      table: "domain_batch",
      idColumn: "id",
      vectorColumn: "id",
      items: [],
    });
    expect(sameCol.parsed["code"]).toBe("INVALID_IDENTIFIER");

    const badEmptyCol = await callMcp("sqlite_vector_batch_store", {
      table: "domain_batch",
      idColumn: "bad_col",
      items: [],
    });
    expect(badEmptyCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    // Search domain errors: zero-vector cosine, dim mismatch, missing table, missing cols, SQL injection, empty queryVector
    const zeroCosine = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [0, 0, 0],
      metric: "cosine",
    });
    expect(zeroCosine.parsed["code"]).toBe("ZERO_VECTOR");

    const zeroDot = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [0, 0, 0],
      metric: "dot",
    });
    expect(zeroDot.isError).toBe(false);
    expect(zeroDot.parsed["count"]).toBe(1);

    const searchDimErr = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [1, 0],
    });
    expect(searchDimErr.parsed["code"]).toBe("DIMENSION_MISMATCH");

    const searchMissingTbl = await callMcp("sqlite_vector_search", {
      table: "no_such_tbl",
      queryVector: [1, 0, 0],
    });
    expect(searchMissingTbl.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const searchMissingCol = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [1, 0, 0],
      returnColumns: ["id", "nonexistent_col"],
    });
    expect(searchMissingCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const searchUnsafeWhere = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [1, 0, 0],
      whereClause: "1=1; DROP TABLE domain_batch",
    });
    expect(searchUnsafeWhere.parsed["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    const searchEmptyVec = await callMcp("sqlite_vector_search", {
      table: "domain_batch",
      queryVector: [],
    });
    expect(searchEmptyVec.isError).toBe(true);
    expect(searchEmptyVec.parsed["success"]).toBe(false);
    expect(searchEmptyVec.parsed["code"]).toBe("VALIDATION_ERROR");

    // Code Mode integration (sqlite.vector.batchStore & sqlite.vector.search)
    const api = createSqliteApi(adapter.getToolDefinitions() as ToolDefinition[]);
    const cmBatch = (await api.vector.batchStore("domain_batch", [
      { id: 20, vector: [0, 0, 1], metadata: { label: "cm" } },
    ])) as Record<string, unknown>;
    expect(cmBatch).toEqual({ success: true, stored: 1, dimensions: 3 });

    const cmSearch = (await api.vector.search("domain_batch", [0, 0, 1], {
      limit: 1,
      returnColumns: ["id", "label"],
    })) as Record<string, unknown>;
    expect(cmSearch["success"]).toBe(true);
    expect(cmSearch["count"]).toBe(1);
    expect(
      (cmSearch["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(20);
  });

  it("terminates cleanly on unmatched quote metrics and preserves quoted metric normalization", async () => {
    await callDirect("sqlite_vector_create_table", {
      tableName: "quote_metric_vecs",
      dimensions: 2,
      idType: "INTEGER",
    });
    await callDirect("sqlite_vector_batch_store", {
      table: "quote_metric_vecs",
      items: [{ id: 1, vector: [1, 0] }],
    });

    for (const malformedMetric of ["'cosine", "`l2", "'euclidean", "`dot"]) {
      const res = await callMcp("sqlite_vector_search", {
        table: "quote_metric_vecs",
        queryVector: [1, 0],
        metric: malformedMetric,
      });
      expect(res.isError).toBe(true);
      expect(res.parsed["success"]).toBe(false);
      expect(res.parsed["code"]).toBe("VALIDATION_ERROR");
    }

    const nestedQuoted = await callMcp("sqlite_vector_search", {
      table: "quote_metric_vecs",
      queryVector: [1, 0],
      metric: "\"'l2'\"",
    });
    expect(nestedQuoted.isError).toBe(false);
    expect(nestedQuoted.parsed["metric"]).toBe("euclidean");
    expect(nestedQuoted.parsed["count"]).toBe(1);
  });

  it("recovers 64-bit unsafe integer columns in WASM without covering-index row misalignment", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      await wasmAdapter.executeWriteQuery(
        "CREATE TABLE wasm_bigint_vecs (id INTEGER PRIMARY KEY, vector TEXT NOT NULL, big_val INTEGER, label TEXT)",
      );
      await wasmAdapter.executeWriteQuery(
        "CREATE INDEX idx_wasm_big_val ON wasm_bigint_vecs (big_val)",
      );
      await wasmAdapter.executeWriteQuery(
        "INSERT INTO wasm_bigint_vecs (id, vector, big_val, label) VALUES (1, '[1, 0, 0]', 9007199254740997, 'first'), (2, '[0, 1, 0]', 9007199254740993, 'second')",
      );

      const wasmSearch = wasmAdapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_vector_search");
      expect(wasmSearch).toBeDefined();

      const ctx = {
        scopes: ["read", "write", "admin"],
        timestamp: new Date(),
        requestId: "wasm-bigint-test",
      } as RequestContext;

      const allColsRes = (await wasmSearch?.handler(
        {
          table: "wasm_bigint_vecs",
          queryVector: [1, 0, 0],
          limit: 10,
        },
        ctx,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(allColsRes.success).toBe(true);
      expect(allColsRes.rows[0]?.["id"]).toBe(1);
      expect(allColsRes.rows[0]?.["big_val"]).toBe("9007199254740997");
      expect(allColsRes.rows[0]?.["label"]).toBe("first");
      expect(allColsRes.rows[1]?.["id"]).toBe(2);
      expect(allColsRes.rows[1]?.["big_val"]).toBe("9007199254740993");
      expect(allColsRes.rows[1]?.["label"]).toBe("second");

      const projectedRes = (await wasmSearch?.handler(
        {
          table: "wasm_bigint_vecs",
          queryVector: [0, 1, 0],
          returnColumns: ["big_val"],
          limit: 10,
        },
        ctx,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(projectedRes.success).toBe(true);
      expect(projectedRes.rows[0]?.["big_val"]).toBe("9007199254740993");
      expect(projectedRes.rows[1]?.["big_val"]).toBe("9007199254740997");
    } finally {
      await wasmAdapter.disconnect();
    }
  });

  it("gates Code Mode swapping, JSON-in-table, flat-item synthesis, and omitted-table heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    await callMcp("sqlite_vector_create_table", {
      tableName: "strict_part2_vecs",
      dimensions: 3,
      idType: "INTEGER",
    });

    // Direct schema rejects omitted table with dotted vectorColumn and flat-item synthesis
    expect(
      VectorBatchStoreDirectValidationSchema.safeParse({
        vectorColumn: "strict_part2_vecs.vector",
        items: [{ id: 1, vector: [1, 0, 0] }],
      }).success,
    ).toBe(false);
    expect(
      VectorBatchStoreDirectValidationSchema.safeParse({
        table: "strict_part2_vecs",
        id: 1,
        vector: [1, 0, 0],
      }).success,
    ).toBe(false);
    expect(
      VectorSearchDirectValidationSchema.safeParse({
        vectorColumn: "strict_part2_vecs.vector",
        queryVector: [1, 0, 0],
      }).success,
    ).toBe(false);

    // Direct MCP batch_store: swapped schema/table, swapped table/idColumn, swapped id/vec cols, JSON-in-table, omitted table
    const directBatchSwappedSchema = await callMcp("sqlite_vector_batch_store", {
      table: "main",
      schema: "strict_part2_vecs",
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchSwappedSchema.parsed["success"]).toBe(false);
    expect(directBatchSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directBatchDottedSwapped = await callMcp("sqlite_vector_batch_store", {
      table: "strict_part2_vecs.main",
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchDottedSwapped.parsed["success"]).toBe(false);
    expect(directBatchDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directBatchSwappedTarget = await callMcp("sqlite_vector_batch_store", {
      table: "main",
      idColumn: "strict_part2_vecs",
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchSwappedTarget.parsed["success"]).toBe(false);
    expect(directBatchSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directBatchSwappedEmpty = await callMcp("sqlite_vector_batch_store", {
      table: "main",
      idColumn: "strict_part2_vecs",
      items: [],
    });
    expect(directBatchSwappedEmpty.parsed["success"]).toBe(false);
    expect(directBatchSwappedEmpty.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directBatchSwappedCols = await callMcp("sqlite_vector_batch_store", {
      table: "strict_part2_vecs",
      idColumn: "vector",
      vectorColumn: "id",
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchSwappedCols.parsed["success"]).toBe(false);
    expect(directBatchSwappedCols.parsed["code"]).toBe("DATATYPE_MISMATCH");

    const directBatchJsonInTable = await callMcp("sqlite_vector_batch_store", {
      table: '{"table":"strict_part2_vecs"}',
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchJsonInTable.parsed["success"]).toBe(false);
    expect(directBatchJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directBatchOmittedTable = await callMcp("sqlite_vector_batch_store", {
      vectorColumn: "strict_part2_vecs.vector",
      items: [{ id: 1, vector: [1, 0, 0] }],
    });
    expect(directBatchOmittedTable.parsed["success"]).toBe(false);
    expect(directBatchOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    const directBatchFlat = await callDirect("sqlite_vector_batch_store", {
      table: "strict_part2_vecs",
      id: 1,
      vector: [1, 0, 0],
    });
    expect(directBatchFlat["success"]).toBe(false);
    expect(directBatchFlat["code"]).toBe("VALIDATION_ERROR");

    // Direct MCP search: swapped schema/table, swapped table/vectorColumn, JSON-in-table, omitted table
    const directSearchSwappedSchema = await callMcp("sqlite_vector_search", {
      table: "main",
      schema: "strict_part2_vecs",
      queryVector: [1, 0, 0],
    });
    expect(directSearchSwappedSchema.parsed["success"]).toBe(false);
    expect(directSearchSwappedSchema.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    const directSearchDottedSwapped = await callMcp("sqlite_vector_search", {
      table: "strict_part2_vecs.main",
      queryVector: [1, 0, 0],
    });
    expect(directSearchDottedSwapped.parsed["success"]).toBe(false);
    expect(directSearchDottedSwapped.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directSearchSwappedTarget = await callMcp("sqlite_vector_search", {
      table: "main",
      vectorColumn: "strict_part2_vecs",
      queryVector: [1, 0, 0],
    });
    expect(directSearchSwappedTarget.parsed["success"]).toBe(false);
    expect(directSearchSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directSearchJsonInTable = await callMcp("sqlite_vector_search", {
      table: '{"table":"strict_part2_vecs"}',
      queryVector: [1, 0, 0],
    });
    expect(directSearchJsonInTable.parsed["success"]).toBe(false);
    expect(directSearchJsonInTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const directSearchOmittedTable = await callMcp("sqlite_vector_search", {
      vectorColumn: "strict_part2_vecs.vector",
      queryVector: [1, 0, 0],
    });
    expect(directSearchOmittedTable.parsed["success"]).toBe(false);
    expect(directSearchOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    // Code Mode: positional/swapped/omitted-table/flat-item heuristics remain active when isCodeMode === true
    const api = createSqliteApi(adapter.getToolDefinitions() as ToolDefinition[]);

    const cmSwappedCols = (await api.vector.batchStore({
      table: "strict_part2_vecs",
      idColumn: "vector",
      vectorColumn: "id",
      items: [{ id: 1, vector: [1, 0, 0] }],
    })) as Record<string, unknown>;
    expect(cmSwappedCols).toEqual({ success: true, stored: 1, dimensions: 3 });

    const cmOmittedTable = (await api.vector.batchStore({
      vectorColumn: "strict_part2_vecs.vector",
      items: [{ id: 2, vector: [0, 1, 0] }],
    })) as Record<string, unknown>;
    expect(cmOmittedTable).toEqual({ success: true, stored: 1, dimensions: 3 });

    const cmFlat = (await api.vector.batchStore({
      table: "strict_part2_vecs",
      id: 3,
      vector: [0, 0, 1],
    })) as Record<string, unknown>;
    expect(cmFlat).toEqual({ success: true, stored: 1, dimensions: 3 });

    const cmSearchSwapped = (await api.vector.search({
      table: "main",
      vectorColumn: "strict_part2_vecs",
      queryVector: [0, 1, 0],
      limit: 1,
    })) as Record<string, unknown>;
    expect(cmSearchSwapped["success"]).toBe(true);
    expect(
      (cmSearchSwapped["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(2);

    const cmSearchOmitted = (await api.vector.search({
      vectorColumn: "strict_part2_vecs.vector",
      queryVector: [0, 0, 1],
      limit: 1,
    })) as Record<string, unknown>;
    expect(cmSearchOmitted["success"]).toBe(true);
    expect(
      (cmSearchOmitted["rows"] as Record<string, unknown>[])[0]?.["id"],
    ).toBe(3);
  });

  it("never leaks sentinel symbol errors and rejects cycles, sparse arrays, unsafe keys, and blank canonical overrides", () => {
    const cyclicBatch: Record<string, unknown> = {
      table: "cyclic_tbl",
      items: [{ id: 1, vector: [1, 2, 3] }],
    };
    cyclicBatch["self"] = cyclicBatch;

    const cyclicItem: Record<string, unknown> = {
      id: 1,
      vector: [1, 2, 3],
    };
    cyclicItem["metadata"] = { loop: cyclicItem };

    const cyclicSearch: Record<string, unknown> = {
      table: "cyclic_tbl",
      queryVector: [1, 2, 3],
    };
    cyclicSearch["conditions"] = [{ column: "a", operator: "=", value: cyclicSearch }];

    const sparseVec: number[] = [1, 2, 3];
    delete sparseVec[1];

    const sparseItems: unknown[] = [{ id: 1, vector: [1, 2, 3] }, { id: 2, vector: [4, 5, 6] }];
    delete sparseItems[0];

    const ctorBatch = Object.defineProperty(
      { table: "tbl", items: [{ id: 1, vector: [1, 2] }] },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const protoBatchItem = Object.defineProperty(
      { id: 1, vector: [1, 2] },
      "prototype",
      { value: "evil", enumerable: true },
    );
    const ctorSearch = Object.defineProperty(
      { table: "tbl", queryVector: [1, 2] },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const protoSearch = Object.defineProperty(
      { table: "tbl", queryVector: [1, 2] },
      "prototype",
      { value: "evil", enumerable: true },
    );

    const batchBadPayloads: unknown[] = [
      new Date(),
      cyclicBatch,
      { table: "tbl", items: [cyclicItem] },
      ctorBatch,
      { table: "tbl", items: [protoBatchItem] },
      { table: "tbl", items: sparseItems },
      { table: "tbl", items: [{ id: 1, vector: sparseVec }] },
      { table: "", tableName: "fallback_tbl", items: [{ id: 1, vector: [1, 2] }] },
      { table: "   ", tableName: "fallback_tbl", items: [{ id: 1, vector: [1, 2] }] },
      { table: "tbl", items: [{ id: "", rowId: 1, vector: [1, 2] }] },
      {
        table: "tbl",
        items: [
          {
            id: 1,
            vector: [1, 2],
            metadata: '{"__proto__":{"polluted":true},"tag":"x"}',
          },
        ],
      },
    ];

    for (const schema of [
      VectorBatchStoreValidationSchema,
      VectorBatchStoreDirectValidationSchema,
    ]) {
      for (const payload of batchBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    const searchBadPayloads: unknown[] = [
      new Date(),
      cyclicSearch,
      ctorSearch,
      protoSearch,
      { table: "tbl", queryVector: sparseVec },
      { table: "", tableName: "fallback_tbl", queryVector: [1, 2] },
      { table: "   ", tableName: "fallback_tbl", queryVector: [1, 2] },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: '{"__proto__":{"polluted":true},"category":"tech"}',
      },
    ];

    for (const schema of [
      VectorSearchValidationSchema,
      VectorSearchDirectValidationSchema,
    ]) {
      for (const payload of searchBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    // Direct validation schemas strictly reject null/undefined, Code Mode wrappers,
    // Map/Set/Array containers, BigInt/TypedArray on non-vector fields, quoted scalars,
    // empty filters/projections, and empty canonical overrides while keeping binary coercion
    const rawCondMapArr = [{ column: "category", operator: "=", value: "tech" }];
    Object.defineProperty(rawCondMapArr, "_rawConditionMap", {
      value: { category: "tech" },
      enumerable: false,
      configurable: true,
      writable: false,
    });
    expect(
      VectorSearchValidationSchema.safeParse({
        table: "tbl",
        queryVector: [1, 2],
        conditions: rawCondMapArr,
      }).success,
    ).toBe(true);
    expect(
      VectorSearchDirectValidationSchema.safeParse({
        table: "tbl",
        queryVector: [1, 2],
        conditions: rawCondMapArr,
      }).success,
    ).toBe(false);

    const directBatchRejects: unknown[] = [
      null,
      undefined,
      ["tbl", [{ id: 1, vector: [1, 2] }]],
      new Set(["tbl", [{ id: 1, vector: [1, 2] }]]),
      new Map<string, unknown>([
        ["table", "tbl"],
        ["items", [{ id: 1, vector: [1, 2] }]],
      ]),
      '{"table":"tbl","items":[{"id":1,"vector":[1,2]}]}',
      { table: ["tbl"], items: [] },
      { table: new Set(["tbl"]), items: [] },
      { table: new Map([["table", "tbl"]]), items: [] },
      { table: "tbl", schema: ["temp"], items: [] },
      { table: "tbl", idColumn: ["id"], items: [] },
      { table: "tbl", vectorColumn: new Set(["vector"]), items: [] },
      { table: "tbl", items: new Set([{ id: 1, vector: [1, 2] }]) },
      { table: "tbl", items: new Map([[1, [1, 2]]]) },
      { table: "tbl", items: { id: 1, vector: [1, 2] } },
      { table: "tbl", items: [1, [1, 2]] },
      { table: "tbl", items: {}, rows: [{ id: 1, vector: [1, 2] }] },
      { table: "tbl", items: [], rows: [{ id: 1, vector: [1, 2] }] },
      { table: "tbl", items: [{ id: new Int32Array([1]), vector: [1, 2] }] },
      { table: "tbl", items: [{ id: 1n, vector: [1, 2] }] },
      { table: "tbl", items: [{ id: [1], vector: [1, 2] }] },
      { table: "tbl", items: [{ id: 1, vector: new Set([1, 2]) }] },
      { table: "tbl", items: [{ id: 1, vector: [[1, 2]] }] },
      { table: "tbl", items: [{ id: 1, vector: [1n, 2n] }] },
      { table: "tbl", items: [{ id: 1, vector: ["1", "2"] }] },
      { table: "tbl", items: [{ id: 1, vector: '"1", "2"' }] },
      { table: "tbl", items: [{ id: 1, vector: "1, 2," }] },
      { table: "tbl", items: [{ id: 1, vector: [], vec: [1, 2] }] },
      { table: "tbl", items: [{ id: 1, vector: [1, 2], metadata: "" }] },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: {}, meta: { a: 1 } }],
      },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: new Map([["a", 1]]) }],
      },
      {
        table: "tbl",
        items: [{ id: 1, vector: [1, 2], metadata: { s: new Set([1]) } }],
      },
    ];
    for (const payload of directBatchRejects) {
      const res = VectorBatchStoreDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    const directSearchRejects: unknown[] = [
      null,
      undefined,
      ["tbl", [1, 2]],
      new Set(["tbl", [1, 2]]),
      new Map<string, unknown>([
        ["table", "tbl"],
        ["queryVector", [1, 2]],
      ]),
      '{"table":"tbl","queryVector":[1,2]}',
      { table: ["tbl"], queryVector: [1, 2] },
      { table: new Set(["tbl"]), queryVector: [1, 2] },
      { table: "tbl", schema: ["temp"], queryVector: [1, 2] },
      { table: "tbl", vectorColumn: ["vec"], queryVector: [1, 2] },
      { table: "tbl", queryVector: new Set([1, 2]) },
      { table: "tbl", queryVector: [[1, 2]] },
      { table: "tbl", queryVector: [1n, 2n] },
      { table: "tbl", queryVector: ["1", "2"] },
      { table: "tbl", queryVector: '"1", "2"' },
      { table: "tbl", queryVector: "1, 2," },
      { table: "tbl", queryVector: [], vector: [1, 2] },
      { table: "tbl", queryVector: [1, 2], metric: ["cosine"] },
      { table: "tbl", queryVector: [1, 2], metric: new Set(["cosine"]) },
      { table: "tbl", queryVector: [1, 2], limit: [5] },
      { table: "tbl", queryVector: [1, 2], limit: 5n },
      { table: "tbl", queryVector: [1, 2], limit: "" },
      { table: "tbl", queryVector: [1, 2], limit: '"5"' },
      { table: "tbl", queryVector: [1, 2], minSimilarity: "" },
      { table: "tbl", queryVector: [1, 2], maxDistance: "   " },
      { table: "tbl", queryVector: [1, 2], includeVector: 1 },
      { table: "tbl", queryVector: [1, 2], includeVector: "yes" },
      { table: "tbl", queryVector: [1, 2], includeVector: [true] },
      { table: "tbl", queryVector: [1, 2], returnColumns: new Set(["id"]) },
      { table: "tbl", queryVector: [1, 2], returnColumns: 123 },
      { table: "tbl", queryVector: [1, 2], returnColumns: [] },
      { table: "tbl", queryVector: [1, 2], returnColumns: "" },
      {
        table: "tbl",
        queryVector: [1, 2],
        returnColumns: [],
        select: ["id"],
      },
      { table: "tbl", queryVector: [1, 2], conditions: [] },
      { table: "tbl", queryVector: [1, 2], conditions: {} },
      { table: "tbl", queryVector: [1, 2], conditions: "   " },
      { table: "tbl", queryVector: [1, 2], whereClause: "" },
      { table: "tbl", queryVector: [1, 2], whereClause: "   " },
      { table: "tbl", queryVector: [1, 2], whereClause: { a: 1 } },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: [],
        filter: { a: 1 },
      },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: {},
        where: { a: 1 },
      },
      {
        table: "tbl",
        queryVector: [1, 2],
        whereClause: "",
        where: "id = 1",
      },
      { table: "tbl", queryVector: [1, 2], conditions: new Set([{ column: "a", operator: "=", value: 1 }]) },
      { table: "tbl", queryVector: [1, 2], conditions: new Map([["a", 1]]) },
      {
        table: "tbl",
        queryVector: [1, 2],
        conditions: [{ column: "a", operator: "IN", value: new Set([1, 2]) }],
      },
    ];
    for (const payload of directSearchRejects) {
      const res = VectorSearchDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    // Direct validation preserves clean TypedArray/DataView vectors & BLOB metadata
    const directF32 = new Float32Array([0.5, 1.5]);
    const directBatchBinary = VectorBatchStoreDirectValidationSchema.parse({
      table: "tbl",
      items: [
        {
          id: 1,
          vector: new DataView(directF32.buffer),
          extra: { raw: new Uint8Array([1, 2, 3]) },
        },
        { id: 2, vector: "0.25, 0.75" },
      ],
    });
    expect(directBatchBinary.items[0]?.vector).toEqual([0.5, 1.5]);
    expect(directBatchBinary.items[0]?.metadata?.["raw"]).toBeInstanceOf(
      Uint8Array,
    );
    expect(directBatchBinary.items[1]?.vector).toEqual([0.25, 0.75]);

    const directSearchBinary = VectorSearchDirectValidationSchema.parse({
      table: "tbl",
      queryVector: new Float32Array([0.5, 1.5]),
      limit: "3",
      minSimilarity: "0.25",
      includeVector: "true",
    });
    expect(directSearchBinary.queryVector).toEqual([0.5, 1.5]);
    expect(directSearchBinary.limit).toBe(3);
    expect(directSearchBinary.minSimilarity).toBe(0.25);
    expect(directSearchBinary.includeVector).toBe(true);
  });
});

describe("Vector Part 2 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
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
        if (
          res.structuredContent !== undefined &&
          res.structuredContent !== null &&
          typeof res.structuredContent === "object"
        ) {
          return {
            isError: res.isError === true,
            parsed: res.structuredContent as Record<string, unknown>,
          };
        }
        const first = res.content[0];
        const text =
          first !== undefined && "text" in first && typeof first.text === "string"
            ? first.text
            : "{}";
        return {
          isError: res.isError === true,
          parsed: JSON.parse(text) as Record<string, unknown>,
        };
      }

      beforeEach(async () => {
        adapter = backend.create();
        await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
        const ctx: RequestContext = {
          scopes: ["read", "write", "admin"],
          timestamp: new Date(),
          requestId: `vector-part2-${backend.label}`,
        };
        const defs = new Map(
          adapter.getToolDefinitions().map((d) => [d.name, d] as const),
        );
        callDirect = async (name: string, params: unknown) => {
          const def = defs.get(name);
          if (!def) throw new Error(`Missing tool ${name}`);
          return (await def.handler(params, ctx)) as Record<string, unknown>;
        };

        mcpServer = new McpServer({
          name: `test-vector-part2-${backend.label}`,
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

      it("supports main, temp, attached DBs, atomicity, BigInt/rowid/BLOB, and structured error parity", async () => {
        const listed = await client.listTools();
        const batchSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_batch_store",
        );
        const searchSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_search",
        );
        expect(batchSchema?.inputSchema.additionalProperties).toBe(false);
        expect(searchSchema?.inputSchema.additionalProperties).toBe(false);
        expect(batchSchema?.inputSchema.required).toBeUndefined();
        expect(searchSchema?.inputSchema.required).toBeUndefined();
        expect(
          Object.keys(batchSchema?.inputSchema.properties ?? {}).length,
        ).toBe(36);
        expect(
          Object.keys(searchSchema?.inputSchema.properties ?? {}).length,
        ).toBe(75);

        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_vec");

        await callMcp("sqlite_vector_create_table", {
          tableName: "parity_batch_main",
          dimensions: 3,
          idType: "INTEGER",
          additionalColumns: [
            { name: "category", type: "TEXT" },
            { name: "score", type: "INTEGER" },
            { name: "blob_col", type: "BLOB" },
          ],
        });
        await callMcp("sqlite_vector_create_table", {
          tableName: "parity_batch_temp",
          schema: "temp",
          dimensions: 3,
          idType: "INTEGER",
        });
        await callMcp("sqlite_vector_create_table", {
          tableName: "parity_batch_aux",
          schema: "aux_vec",
          dimensions: 3,
          idType: "INTEGER",
          additionalColumns: [{ name: "tag", type: "TEXT" }],
        });
        await callMcp("sqlite_vector_create_table", {
          tableName: "parity_batch_1536",
          dimensions: 1536,
          idType: "INTEGER",
        });

        // Batch store with BigInt string ID, heterogeneous metadata, and BLOB via callDirect
        const bsMain = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_main",
          items: [
            {
              id: 1,
              vector: [1, 0, 0],
              metadata: { category: "tech", score: 15 },
            },
            {
              id: "9007199254740993",
              vector: "[0.9, 0.1, 0]",
              metadata: { category: "tech" },
            },
            [3, [0, 1, 0], { category: "bio", score: 25 }],
          ],
        });
        expect(bsMain.isError).toBe(false);
        expect(bsMain.parsed).toEqual({
          success: true,
          stored: 3,
          dimensions: 3,
        });

        const bsBlob = await callDirect("sqlite_vector_batch_store", {
          table: "parity_batch_main",
          items: [
            {
              id: 4,
              vector: new Float32Array([0, 0, 1]),
              metadata: {
                category: "blob",
                blob_col: new Uint8Array([1, 2, 3, 4]),
              },
            },
          ],
        });
        expect(bsBlob["success"]).toBe(true);

        // High-dimension 1536 batch store + search
        const unit1536A = Array.from({ length: 1536 }, (_, idx) =>
          idx === 0 ? 1 : 0,
        );
        const unit1536B = Array.from({ length: 1536 }, (_, idx) =>
          idx === 1 ? 1 : 0,
        );
        const bsHighDim = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_1536",
          items: [
            { id: 1, vector: unit1536A },
            { id: 2, vector: unit1536B },
          ],
        });
        expect(bsHighDim.isError).toBe(false);
        expect(bsHighDim.parsed).toEqual({
          success: true,
          stored: 2,
          dimensions: 1536,
        });
        const searchHighDim = await callMcp("sqlite_vector_search", {
          table: "parity_batch_1536",
          queryVector: unit1536A,
          limit: 1,
        });
        expect(searchHighDim.isError).toBe(false);
        expect(
          (searchHighDim.parsed["rows"] as Record<string, unknown>[])[0]?.["id"],
        ).toBe(1);

        // temp & attached schema batch store + search
        const bsTemp = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_temp",
          schema: "temp",
          items: [{ id: 10, vector: [1, 0, 0] }],
        });
        expect(bsTemp.parsed).toEqual({
          success: true,
          stored: 1,
          dimensions: 3,
        });

        const bsAux = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_aux",
          schema: "aux_vec",
          items: { "20": [0, 1, 0] },
        });
        expect(bsAux.parsed).toEqual({
          success: true,
          stored: 1,
          dimensions: 3,
        });

        const searchAux = await callMcp("sqlite_vector_search", {
          table: "parity_batch_aux",
          schema: "aux_vec",
          queryVector: [0, 1, 0],
          returnColumns: ["rowid", "id"],
        });
        expect(searchAux.isError).toBe(false);
        expect(
          (searchAux.parsed["rows"] as Record<string, unknown>[])[0]?.["id"],
        ).toBe(20);
        expect(
          (searchAux.parsed["rows"] as Record<string, unknown>[])[0]?.["rowid"],
        ).toBe(20);

        // Mid-batch missing metadata column must fail COLUMN_NOT_FOUND with ZERO partial writes (both Native & WASM)
        const preCountRes = await adapter.executeReadQuery(
          "SELECT COUNT(*) AS cnt FROM parity_batch_main",
        );
        const preCount = Number(preCountRes.rows?.[0]?.["cnt"]);
        const midBatchBadMeta = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_main",
          items: [
            {
              id: 99,
              vector: [1, 0, 0],
              metadata: { category: "should_not_commit" },
            },
            {
              id: 100,
              vector: [0, 1, 0],
              metadata: { no_such_col: "boom" },
            },
          ],
        });
        expect(midBatchBadMeta.parsed["success"]).toBe(false);
        expect(midBatchBadMeta.parsed["code"]).toBe("COLUMN_NOT_FOUND");
        const postCountRes = await adapter.executeReadQuery(
          "SELECT COUNT(*) AS cnt FROM parity_batch_main",
        );
        expect(Number(postCountRes.rows?.[0]?.["cnt"])).toBe(preCount);

        // Literal "'44'" string ID is NOT quote-stripped in Direct MCP batch_store
        const bsQuotedId = await callMcp("sqlite_vector_batch_store", {
          table: "parity_batch_main",
          items: [{ id: "'44'", vector: [1, 0, 0] }],
        });
        expect(bsQuotedId.parsed["success"]).toBe(false);
        expect(bsQuotedId.parsed["code"]).toBe("DATATYPE_MISMATCH");

        // Search BigInt ID recovery, < / > filters, metrics, and returnColumns
        const searchMain = await callMcp("sqlite_vector_search", {
          table: "parity_batch_main",
          queryVector: [0.9, 0.1, 0],
          conditions: [{ column: "category", operator: "=", value: "tech" }],
          returnColumns: ["id", "category", "score"],
          includeVector: "true",
          limit: "2",
        });
        expect(searchMain.isError).toBe(false);
        expect(searchMain.parsed["count"]).toBe(2);
        const topRow = (
          searchMain.parsed["rows"] as Record<string, unknown>[]
        )[0];
        expect(topRow?.["id"]).toBe("9007199254740993");
        expect(Array.isArray(topRow?.["vector"])).toBe(true);

        const searchWhereLtGt = await callMcp("sqlite_vector_search", {
          table: "parity_batch_main",
          queryVector: [1, 0, 0],
          whereClause: "score > 10 AND score < 20",
        });
        expect(searchWhereLtGt.isError).toBe(false);
        expect(searchWhereLtGt.parsed["count"]).toBe(1);
        expect(
          (searchWhereLtGt.parsed["rows"] as Record<string, unknown>[])[0]?.[
            "id"
          ],
        ).toBe(1);

        // WITHOUT ROWID table parity
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_p2_no_rowid (id INTEGER PRIMARY KEY, vector TEXT NOT NULL) WITHOUT ROWID",
        );
        for (const noRowidBatch of [
          {
            table: "parity_p2_no_rowid",
            idColumn: "rowid",
            items: [],
          },
          {
            table: "parity_p2_no_rowid",
            idColumn: "rowid",
            items: [{ id: 1, vector: [1, 0, 0] }],
          },
        ]) {
          const res = await callMcp("sqlite_vector_batch_store", noRowidBatch);
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe("COLUMN_NOT_FOUND");
        }
        const noRowidSearch = await callMcp("sqlite_vector_search", {
          table: "parity_p2_no_rowid",
          queryVector: [1, 0, 0],
          returnColumns: ["rowid"],
        });
        expect(noRowidSearch.parsed["success"]).toBe(false);
        expect(noRowidSearch.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        // Structured error parity (zero raw -32602 leaks)
        for (const [toolName, args, expectedCode] of [
          [
            "sqlite_vector_batch_store",
            { table: "parity_batch_main", items: [], unknownKey: true },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_batch_store",
            { table: "parity_batch_main", schema: "nonexistent_db", items: [] },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_batch_store",
            {
              table: "parity_batch_main",
              items: [{ id: 1, vector: [1, 0, 0], metadata: { _version: 2 } }],
            },
            "INVALID_METADATA",
          ],
          [
            "sqlite_vector_search",
            { table: "parity_batch_main", queryVector: [1, 0, 0], limit: "" },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_search",
            {
              table: "parity_batch_main",
              queryVector: [1, 0, 0],
              conditions: [],
            },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_search",
            {
              table: "parity_batch_main",
              queryVector: [1, 0, 0],
              whereClause: "   ",
            },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_vector_search",
            { table: "parity_batch_main", queryVector: [0, 0, 0] },
            "ZERO_VECTOR",
          ],
          [
            "sqlite_vector_search",
            { table: "parity_batch_main", queryVector: [1, 0] },
            "DIMENSION_MISMATCH",
          ],
          [
            "sqlite_vector_search",
            {
              table: "parity_batch_main",
              schema: "nonexistent_db",
              queryVector: [1, 0, 0],
            },
            "DATABASE_NOT_FOUND",
          ],
          [
            "sqlite_vector_search",
            {
              table: "parity_batch_main",
              queryVector: [1, 0, 0],
              whereClause: "1=1; DROP TABLE parity_batch_main",
            },
            "UNSAFE_WHERE_CLAUSE",
          ],
        ] as const) {
          const res = await callMcp(toolName, { ...args });
          expect(res.parsed["success"]).toBe(false);
          expect(res.parsed["code"]).toBe(expectedCode);
        }

        const nullBatchDirect = await callDirect(
          "sqlite_vector_batch_store",
          null,
        );
        expect(nullBatchDirect["success"]).toBe(false);
        expect(nullBatchDirect["code"]).toBe("VALIDATION_ERROR");

        const nullSearchDirect = await callDirect("sqlite_vector_search", null);
        expect(nullSearchDirect["success"]).toBe(false);
        expect(nullSearchDirect["code"]).toBe("VALIDATION_ERROR");

        // Blank strings in Code Mode schemas reject rather than silently dropping/defaulting
        const blankRejects = [
          VectorSearchValidationSchema.safeParse({
            table: "t",
            queryVector: [1, 0],
            limit: "",
          }),
          VectorSearchValidationSchema.safeParse({
            table: "t",
            queryVector: [1, 0],
            minSimilarity: "",
          }),
          VectorSearchValidationSchema.safeParse({
            table: "t",
            queryVector: [1, 0],
            maxDistance: "   ",
          }),
          VectorSearchValidationSchema.safeParse({
            table: "t",
            queryVector: [1, 0],
            returnColumns: "",
          }),
          VectorCountValidationSchema.safeParse({
            table: "t",
            dimensions: "",
          }),
          VectorStatsValidationSchema.safeParse({
            table: "t",
            sampleSize: "   ",
          }),
          VectorStoreValidationSchema.safeParse({
            table: "t",
            id: 1,
            vector: [1, 0],
            metadata: "",
          }),
          VectorBatchStoreValidationSchema.safeParse({
            table: "t",
            items: [{ id: 1, vector: [1, 0], metadata: "   " }],
          }),
        ];
        for (const res of blankRejects) {
          expect(res.success).toBe(false);
        }
      });
    });
  }
});
