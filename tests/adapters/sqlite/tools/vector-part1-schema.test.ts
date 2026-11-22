/**
 * Vector Part 1 (sqlite_vector_create_table & sqlite_vector_store)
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
  VectorCreateTableSchema,
  VectorCreateTableValidationSchema,
  VectorCreateTableDirectValidationSchema,
  VectorStoreSchema,
  VectorStoreValidationSchema,
  VectorStoreDirectValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";
import type { RequestContext, ToolDefinition } from "../../../../src/types/index.js";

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

describe("Vector Part 1 Dual Schema, Strict Validation & Domain Audit", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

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
      requestId: "vector-part1-test",
    } as RequestContext;
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p: unknown) => def.handler(p, ctx));
    }

    mcpServer = new McpServer({ name: "test-vector-part1", version: "1.0.0" });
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
    expect(VectorCreateTableSchema._zod.def.type).toBe("object");
    expect(VectorStoreSchema._zod.def.type).toBe("object");

    const listed = await client.listTools();
    const createTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_create_table",
    );
    const storeTool = listed.tools.find(
      (t) => t.name === "sqlite_vector_store",
    );

    expect(createTool).toBeDefined();
    expect(storeTool).toBeDefined();

    for (const tool of [createTool, storeTool]) {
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

    const createProps = Object.keys(createTool?.inputSchema.properties ?? {});
    expect(createProps).toEqual(
      expect.arrayContaining([
        "tableName",
        "table",
        "table_name",
        "name",
        "tbl",
        "schema",
        "database",
        "db",
        "alias",
        "dimensions",
        "dims",
        "dimension",
        "dim",
        "idType",
        "id_type",
        "additionalColumns",
        "columns",
        "extraColumns",
        "extra_columns",
        "additional_columns",
        "fields",
      ]),
    );
    expect(createProps.length).toBe(21);

    const storeProps = Object.keys(storeTool?.inputSchema.properties ?? {});
    expect(storeProps).toEqual(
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
        "embedding",
        "vec",
        "id",
        "rowId",
        "vectorId",
        "vector",
        "metadata",
        "meta",
      ]),
    );
    expect(storeProps.length).toBe(39);
  });

  it("executes create_table and store over MCP with canonical fields, aliases, schema scoping, and upserts", async () => {
    const ctCanonical = await callMcp("sqlite_vector_create_table", {
      tableName: "mcp_vecs",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [{ name: "category", type: "TEXT" }],
    });
    expect(ctCanonical.isError).toBe(false);
    assertNoUndefinedValues(ctCanonical.parsed);
    expect(ctCanonical.parsed["success"]).toBe(true);
    expect(ctCanonical.parsed["sql"]).toContain('"mcp_vecs"');

    // Alias-only create_table into temp schema
    const ctAlias = await callMcp("sqlite_vector_create_table", {
      table: "mcp_temp_vecs",
      dims: "3",
      database: "temp",
      id_type: "int",
      fields: ["tag TEXT", { column: "weight", dataType: "REAL" }],
    });
    expect(ctAlias.isError).toBe(false);
    expect(ctAlias.parsed["success"]).toBe(true);
    expect(ctAlias.parsed["sql"]).toContain('"temp"."mcp_temp_vecs"');

    // Canonical store + upsert
    const stInsert = await callMcp("sqlite_vector_store", {
      table: "mcp_vecs",
      id: 1,
      vector: [0.1, 0.2, 0.3],
      metadata: { category: "alpha" },
    });
    expect(stInsert.isError).toBe(false);
    expect(stInsert.parsed).toEqual({ success: true, id: 1, dimensions: 3 });

    const stUpsert = await callMcp("sqlite_vector_store", {
      table: "mcp_vecs",
      id: 1,
      vector: [0.4, 0.5, 0.6],
      metadata: { category: "beta" },
    });
    expect(stUpsert.isError).toBe(false);
    expect(stUpsert.parsed).toEqual({ success: true, id: 1, dimensions: 3 });

    // Alias-only store into temp schema with JSON string vector
    const stAlias = await callMcp("sqlite_vector_store", {
      tableName: "mcp_temp_vecs",
      db: "temp",
      pk: "id",
      vecCol: "vector",
      rowId: 42,
      embedding: "[1, 0, 0]",
      meta: { tag: "t1", weight: 2.5 },
    });
    expect(stAlias.isError).toBe(false);
    expect(stAlias.parsed).toEqual({ success: true, id: 42, dimensions: 3 });

    // Null optional fields over MCP tools/call
    const ctNullOpts = await callMcp("sqlite_vector_create_table", {
      tableName: "mcp_null_opts",
      dimensions: 2,
      schema: null,
      idType: null,
      additionalColumns: null,
    });
    expect(ctNullOpts.isError).toBe(false);
    expect(ctNullOpts.parsed["success"]).toBe(true);

    const stNullOpts = await callMcp("sqlite_vector_store", {
      table: "mcp_null_opts",
      id: 7,
      vector: [0.3, 0.4],
      schema: null,
      idColumn: null,
      vectorColumn: null,
      metadata: null,
    });
    expect(stNullOpts.isError).toBe(false);
    expect(stNullOpts.parsed).toEqual({ success: true, id: 7, dimensions: 2 });
  });

  it("rejects unknown keys and invalid nested keys over MCP with VALIDATION_ERROR", async () => {
    const badCreate = await callMcp("sqlite_vector_create_table", {
      tableName: "bad_tbl",
      dimensions: 3,
      unknownKey: true,
    });
    expect(badCreate.isError).toBe(true);
    expect(badCreate.parsed["code"]).toBe("VALIDATION_ERROR");

    const badStore = await callMcp("sqlite_vector_store", {
      table: "bad_tbl",
      id: 1,
      vector: [1, 2, 3],
      unknownKey: "nope",
    });
    expect(badStore.isError).toBe(true);
    expect(badStore.parsed["code"]).toBe("VALIDATION_ERROR");

    const badColKey = await callMcp("sqlite_vector_create_table", {
      tableName: "bad_col_tbl",
      dimensions: 3,
      additionalColumns: [{ name: "tag", type: "TEXT", bogus: 123 }],
    });
    expect(badColKey.parsed["success"]).toBe(false);
    expect(badColKey.parsed["code"]).toBe("VALIDATION_ERROR");

    const badSchemaType = await callMcp("sqlite_vector_create_table", {
      tableName: "bad_schema_tbl",
      schema: 123 as unknown as string,
      dimensions: 3,
    });
    expect(badSchemaType.isError).toBe(true);
    expect(badSchemaType.parsed["code"]).toBe("VALIDATION_ERROR");

    const badDbAliasType = await callMcp("sqlite_vector_store", {
      table: "bad_tbl",
      database: 123 as unknown as string,
      id: 1,
      vector: [1, 2, 3],
    });
    expect(badDbAliasType.isError).toBe(true);
    expect(badDbAliasType.parsed["code"]).toBe("VALIDATION_ERROR");
  });

  it("rejects non-plain JS objects, dirty containers, Symbol keys, own __proto__, and disallowed TypedArrays while preserving vector/dimension/id binary coercion", async () => {
    class CustomBox {
      value = 1;
    }

    const dirtyArr = [1, 2, 3];
    Object.assign(dirtyArr, { extra: "dirty" });

    const dirtySet = new Set(["tbl", 3]);
    Object.assign(dirtySet, { extra: "dirty" });

    const dirtyMap = new Map<string, unknown>([
      ["tableName", "tbl"],
      ["dimensions", 3],
    ]);
    Object.assign(dirtyMap, { extra: "dirty" });

    const dirtyFloat = new Float32Array([1, 2, 3]);
    Object.assign(dirtyFloat, { extra: "dirty" });

    const symObj: Record<string | symbol, unknown> = {
      tableName: "tbl",
      dimensions: 3,
      [Symbol("secret")]: true,
    };

    const protoObj = JSON.parse(
      '{"tableName":"tbl","dimensions":3,"__proto__":{"polluted":true}}',
    ) as unknown;

    const protoMeta = JSON.parse(
      '{"__proto__":{"polluted":true},"tag":"ok"}',
    ) as unknown;

    const createRejects: unknown[] = [
      new Date(),
      /regex/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Float32Array([3]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      Buffer.from([1, 2]),
      { tableName: new Float32Array([1]), dimensions: 3 },
      { tableName: new Date(), dimensions: 3 },
      { tableName: "tbl", schema: /abc/, dimensions: 3 },
      { tableName: "tbl", dimensions: 3, additionalColumns: new Date() },
      {
        tableName: "tbl",
        dimensions: 3,
        additionalColumns: [{ name: "a", type: new RegExp("x") }],
      },
      {
        tableName: "tbl",
        dimensions: 3,
        additionalColumns: '[{"__proto__":{"x":1},"name":"tag"}]',
      },
      dirtySet,
      dirtyMap,
      symObj,
      protoObj,
    ];

    for (const payload of createRejects) {
      expect(VectorCreateTableValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    const storeRejects: unknown[] = [
      new Date(),
      /regex/,
      new Error("boom"),
      new CustomBox(),
      new Float32Array([1, 2, 3]),
      Buffer.from([1, 2]),
      { table: new Uint8Array([1, 2]), id: 1, vector: [1, 2] },
      { table: "tbl", idColumn: new Float32Array([1]), id: 1, vector: [1, 2] },
      {
        table: "tbl",
        vectorColumn: new DataView(new ArrayBuffer(4)),
        id: 1,
        vector: [1, 2],
      },
      { table: "tbl", id: 1, vector: dirtyArr },
      { table: "tbl", id: 1, vector: dirtyFloat },
      { table: "tbl", id: 1, vector: [1, 2], metadata: new Date() },
      { table: "tbl", id: 1, vector: [1, 2], metadata: { created: new Date() } },
      { table: "tbl", id: 1, vector: [1, 2], metadata: { re: /abc/ } },
      { table: "tbl", id: 1, vector: [1, 2], metadata: { err: new Error("x") } },
      { table: "tbl", id: 1, vector: [1, 2], metadata: { cls: new CustomBox() } },
      { table: "tbl", id: 1, vector: [1, 2], metadata: new Float32Array([1]) },
      { table: "tbl", id: 1, vector: [1, 2], metadata: protoMeta },
      {
        table: "tbl",
        id: 1,
        vector: [1, 2],
        metadata: '{"__proto__":{"polluted":true},"tag":"x"}',
      },
    ];

    for (const payload of storeRejects) {
      expect(VectorStoreValidationSchema.safeParse(payload).success).toBe(
        false,
      );
    }

    // Intentional binary coercion MUST still succeed on dimensions, vector, id, and leaf metadata BLOBs
    const ctTyped = VectorCreateTableValidationSchema.parse({
      tableName: "typed_tbl",
      dimensions: new Float32Array([4]),
    });
    expect(ctTyped.dimensions).toBe(4);

    const f32 = new Float32Array([1, 2, 3, 4]);
    const stTyped = VectorStoreValidationSchema.parse({
      table: "typed_tbl",
      id: new Int32Array([9]),
      vector: new DataView(f32.buffer),
      metadata: { payload: Buffer.from([1, 2, 3]) },
    });
    expect(stTyped.id).toBe(9);
    expect(stTyped.vector).toEqual([1, 2, 3, 4]);
    expect(Buffer.isBuffer(stTyped.metadata?.["payload"])).toBe(true);

    // Non-enumerable dirty property on container must be rejected
    const hiddenDirtyArr = [1, 2, 3];
    Object.defineProperty(hiddenDirtyArr, "hidden", {
      value: 1,
      enumerable: false,
    });
    expect(
      VectorStoreValidationSchema.safeParse({
        table: "typed_tbl",
        id: 1,
        vector: hiddenDirtyArr,
      }).success,
    ).toBe(false);
  });

  it("handles domain edge cases and DATABASE_NOT_FOUND consistently across plain, tuple, Map, and Code Mode calls", async () => {
    const createDirect = directTools.get("sqlite_vector_create_table")!;
    const storeDirect = directTools.get("sqlite_vector_store")!;

    await createDirect({
      tableName: "domain_tbl",
      dimensions: 3,
      idType: "INTEGER",
      additionalColumns: [{ name: "label", type: "TEXT" }],
    });

    // Explicit unknown schema on plain object MUST fail DATABASE_NOT_FOUND
    const unknownSchemaPlain = (await createDirect({
      tableName: "t_x",
      schema: "nonexistent",
      dimensions: 3,
    })) as Record<string, unknown>;
    expect(unknownSchemaPlain["success"]).toBe(false);
    expect(unknownSchemaPlain["code"]).toBe("DATABASE_NOT_FOUND");

    // Direct MCP rejects wrapped tuple / Map / JSON string with VALIDATION_ERROR,
    // while Code Mode unwraps them and reports DATABASE_NOT_FOUND
    const api = createSqliteApi(adapter.getToolDefinitions() as ToolDefinition[]);
    for (const badSchemaInput of [
      [{ tableName: "t_x", dimensions: 3, schema: "nonexistent" }],
      new Map<string, unknown>([
        ["tableName", "t_x"],
        ["dimensions", 3],
        ["schema", "nonexistent"],
      ]),
      '{"tableName":"t_x","dimensions":3,"schema":"nonexistent"}',
    ]) {
      const directRes = (await createDirect(badSchemaInput)) as Record<
        string,
        unknown
      >;
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("VALIDATION_ERROR");

      const cmRes = (await api.vector.createTable(badSchemaInput)) as Record<
        string,
        unknown
      >;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("DATABASE_NOT_FOUND");
    }

    // Store with unknown explicit schema MUST fail DATABASE_NOT_FOUND
    const storeBadDb = await callMcp("sqlite_vector_store", {
      schema: "nonexistent",
      table: "domain_tbl",
      id: 1,
      vector: [1, 2, 3],
    });
    expect(storeBadDb.parsed["success"]).toBe(false);
    expect(storeBadDb.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    // Store seed + dimension mismatch + unknown column + missing table + NaN/empty vector
    await storeDirect({
      table: "domain_tbl",
      id: 1,
      vector: [1, 2, 3],
      metadata: { label: "seed" },
    });

    const dimMismatch = await callMcp("sqlite_vector_store", {
      table: "domain_tbl",
      id: 2,
      vector: [1, 2, 3, 4],
    });
    expect(dimMismatch.parsed["success"]).toBe(false);
    expect(dimMismatch.parsed["code"]).toBe("DIMENSION_MISMATCH");

    const missingCol = await callMcp("sqlite_vector_store", {
      table: "domain_tbl",
      id: 2,
      vector: [1, 2, 3],
      metadata: { unknown_col: "x" },
    });
    expect(missingCol.parsed["success"]).toBe(false);
    expect(missingCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

    const missingTable = await callMcp("sqlite_vector_store", {
      table: "no_such_table",
      id: 2,
      vector: [1, 2, 3],
    });
    expect(missingTable.parsed["success"]).toBe(false);
    expect(missingTable.parsed["code"]).toBe("TABLE_NOT_FOUND");

    const emptyVec = await callMcp("sqlite_vector_store", {
      table: "domain_tbl",
      id: 2,
      vector: [],
    });
    expect(emptyVec.parsed["success"]).toBe(false);
    expect(emptyVec.parsed["code"]).toBe("VALIDATION_ERROR");

    const nanVec = (await storeDirect({
      table: "domain_tbl",
      id: 2,
      vector: [Number.NaN, 1, 2],
    })) as Record<string, unknown>;
    expect(nanVec["success"]).toBe(false);
    expect(nanVec["code"]).toBe("VALIDATION_ERROR");

    // Code Mode integration (sqlite.vector.createTable & sqlite.vector.store)
    const cmCreate = (await api.vector.createTable("cm_vecs", 2, {
      idType: "TEXT",
      additionalColumns: [{ name: "note", type: "TEXT" }],
    })) as Record<string, unknown>;
    expect(cmCreate["success"]).toBe(true);

    const cmStore = (await api.vector.store("cm_vecs", "doc_1", [0.6, 0.8], {
      note: "via codemode",
    })) as Record<string, unknown>;
    expect(cmStore).toEqual({ success: true, id: "doc_1", dimensions: 2 });
  });

  it("gates Code Mode swapping, JSON-in-tableName, and omitted-table heuristics behind isCodeMode while validating Direct MCP literally", async () => {
    await callMcp("sqlite_vector_create_table", {
      tableName: "strict_vecs",
      dimensions: 3,
      idType: "INTEGER",
    });

    // Direct MCP: explicit schema='nonexistent' with tableName='main' must NOT swap to main.nonexistent
    const directSwappedCreate = await callMcp("sqlite_vector_create_table", {
      tableName: "main",
      schema: "nonexistent",
      dimensions: 3,
    });
    expect(directSwappedCreate.parsed["success"]).toBe(false);
    expect(directSwappedCreate.parsed["code"]).toBe("DATABASE_NOT_FOUND");

    // Direct MCP: JSON object string passed inside tableName must NOT expand into tableName+dimensions
    const directJsonInTableName = await callMcp("sqlite_vector_create_table", {
      tableName: '{"tableName":"json_in_name_tbl","dimensions":3}',
    });
    expect(directJsonInTableName.parsed["success"]).toBe(false);
    expect(directJsonInTableName.parsed["code"]).toBe("VALIDATION_ERROR");

    // Direct MCP: swapped idColumn/vectorColumn must NOT silently swap columns
    const directSwappedCols = await callMcp("sqlite_vector_store", {
      table: "strict_vecs",
      idColumn: "vector",
      vectorColumn: "id",
      id: 1,
      vector: [1, 2, 3],
    });
    expect(directSwappedCols.parsed["success"]).toBe(false);
    expect(directSwappedCols.parsed["code"]).toBe("DATATYPE_MISMATCH");

    // Direct MCP: table='strict_vecs.main' must NOT swap schema and table
    const directDottedSwappedStore = await callMcp("sqlite_vector_store", {
      table: "strict_vecs.main",
      id: 1,
      vector: [1, 2, 3],
    });
    expect(directDottedSwappedStore.parsed["success"]).toBe(false);
    expect(directDottedSwappedStore.parsed["code"]).toBe("TABLE_NOT_FOUND");

    // Direct MCP: JSON object string passed inside table must NOT expand
    const directJsonInTableStore = await callMcp("sqlite_vector_store", {
      table: '{"table":"strict_vecs"}',
      id: 1,
      vector: [1, 2, 3],
    });
    expect(directJsonInTableStore.parsed["success"]).toBe(false);
    expect(directJsonInTableStore.parsed["code"]).toBe("TABLE_NOT_FOUND");

    // Direct MCP: table='main', idColumn='strict_vecs' must NOT resolve as schema.table
    const directSwappedTarget = await callMcp("sqlite_vector_store", {
      table: "main",
      idColumn: "strict_vecs",
      id: 1,
      vector: [1, 2, 3],
    });
    expect(directSwappedTarget.parsed["success"]).toBe(false);
    expect(directSwappedTarget.parsed["code"]).toBe("TABLE_NOT_FOUND");

    // Direct MCP: omitted table with dotted vectorColumn must NOT infer table
    const directOmittedTable = await callMcp("sqlite_vector_store", {
      vectorColumn: "strict_vecs.vector",
      id: 1,
      vector: [1, 2, 3],
    });
    expect(directOmittedTable.parsed["success"]).toBe(false);
    expect(directOmittedTable.parsed["code"]).toBe("VALIDATION_ERROR");

    // Code Mode: positional/swapped/omitted-table heuristics remain active when isCodeMode === true
    const api = createSqliteApi(adapter.getToolDefinitions() as ToolDefinition[]);
    const cmSwappedCreate = (await api.vector.createTable({
      tableName: "temp",
      schema: "cm_swapped_temp_vecs",
      dimensions: 3,
    })) as Record<string, unknown>;
    expect(cmSwappedCreate["success"]).toBe(true);
    expect(cmSwappedCreate["sql"]).toContain('"temp"."cm_swapped_temp_vecs"');

    const cmDottedSwappedStore = (await api.vector.store({
      table: "strict_vecs.main",
      id: 4,
      vector: [0.2, 0.3, 0.4],
    })) as Record<string, unknown>;
    expect(cmDottedSwappedStore).toEqual({
      success: true,
      id: 4,
      dimensions: 3,
    });

    const cmSwappedCols = (await api.vector.store({
      table: "strict_vecs",
      idColumn: "vector",
      vectorColumn: "id",
      id: 2,
      vector: [0.1, 0.2, 0.3],
    })) as Record<string, unknown>;
    expect(cmSwappedCols).toEqual({ success: true, id: 2, dimensions: 3 });

    const cmOmittedTable = (await api.vector.store({
      vectorColumn: "strict_vecs.vector",
      id: 3,
      vector: [0.4, 0.5, 0.6],
    })) as Record<string, unknown>;
    expect(cmOmittedTable).toEqual({ success: true, id: 3, dimensions: 3 });
  });

  it("never leaks sentinel symbol errors and rejects cycles, sparse arrays, unsafe keys, and blank canonical overrides", () => {
    const cyclicCreate: Record<string, unknown> = {
      tableName: "cyclic_tbl",
      dimensions: 3,
    };
    cyclicCreate["self"] = cyclicCreate;

    const cyclicStore: Record<string, unknown> = {
      table: "cyclic_tbl",
      id: 1,
      vector: [1, 2, 3],
    };
    cyclicStore["metadata"] = { loop: cyclicStore };

    const sparseVec: number[] = [1, 2, 3];
    delete sparseVec[1];

    const ctorObj = Object.defineProperty(
      { tableName: "tbl", dimensions: 3 },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const protoKeyObj = Object.defineProperty(
      { table: "tbl", id: 1, vector: [1, 2] },
      "prototype",
      { value: "evil", enumerable: true },
    );

    const createBadPayloads: unknown[] = [
      new Date(),
      cyclicCreate,
      ctorObj,
      { tableName: "", table: "fallback_tbl", dimensions: 3 },
      { tableName: "   ", table: "fallback_tbl", dimensions: 3 },
      {
        tableName: "tbl",
        dimensions: 3,
        additionalColumns: new Date(),
      },
      {
        tableName: "tbl",
        dimensions: 3,
        additionalColumns: '[{"__proto__":{"x":1},"name":"tag"}]',
      },
    ];

    for (const schema of [
      VectorCreateTableValidationSchema,
      VectorCreateTableDirectValidationSchema,
    ]) {
      for (const payload of createBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    const storeBadPayloads: unknown[] = [
      new Date(),
      cyclicStore,
      protoKeyObj,
      { table: "tbl", id: 1, vector: sparseVec },
      { table: "", tableName: "fallback_tbl", id: 1, vector: [1, 2] },
      { table: "   ", tableName: "fallback_tbl", id: 1, vector: [1, 2] },
      {
        table: "tbl",
        id: 1,
        vector: [1, 2],
        metadata: '{"__proto__":{"polluted":true},"tag":"x"}',
      },
    ];

    for (const schema of [
      VectorStoreValidationSchema,
      VectorStoreDirectValidationSchema,
    ]) {
      for (const payload of storeBadPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }
    }

    // Direct validation schemas strictly reject null/undefined, Code Mode wrappers,
    // Map/Set/Array containers, BigInt/TypedArray on non-vector fields, quoted literals,
    // and empty canonical overrides while keeping binary vector & metadata BLOB support
    const directCreateRejects: unknown[] = [
      null,
      undefined,
      ["tbl", 3],
      new Set(["tbl", 3]),
      new Map<string, unknown>([["tableName", "tbl"], ["dimensions", 3]]),
      '{"tableName":"tbl","dimensions":3}',
      { tableName: ["tbl"], dimensions: 3 },
      { tableName: new Set(["tbl"]), dimensions: 3 },
      { tableName: "tbl", schema: ["temp"], dimensions: 3 },
      { tableName: "tbl", dimensions: new Float32Array([3]) },
      { tableName: "tbl", dimensions: 3n },
      { tableName: "tbl", dimensions: [3] },
      { tableName: "tbl", dimensions: '"3"' },
      { tableName: "tbl", dimensions: 3, idType: '"TEXT"' },
      { tableName: "tbl", dimensions: 3, idType: " TEXT " },
      { tableName: "tbl", dimensions: 3, additionalColumns: new Set(["tag TEXT"]) },
      { tableName: "tbl", dimensions: 3, additionalColumns: new Map([["tag", "TEXT"]]) },
      { tableName: "tbl", dimensions: 3, additionalColumns: [], columns: ["tag TEXT"] },
      { tableName: "tbl", dimensions: 3, additionalColumns: {}, columns: ["tag TEXT"] },
    ];
    for (const payload of directCreateRejects) {
      const res = VectorCreateTableDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    const directStoreRejects: unknown[] = [
      null,
      undefined,
      ["tbl", 1, [1, 2]],
      new Set(["tbl", 1, [1, 2]]),
      new Map<string, unknown>([["table", "tbl"], ["id", 1], ["vector", [1, 2]]]),
      '{"table":"tbl","id":1,"vector":[1,2]}',
      { table: ["tbl"], id: 1, vector: [1, 2] },
      { table: new Set(["tbl"]), id: 1, vector: [1, 2] },
      { table: "tbl", id: new Int32Array([1]), vector: [1, 2] },
      { table: "tbl", id: 1n, vector: [1, 2] },
      { table: "tbl", id: [1], vector: [1, 2] },
      { table: "tbl", id: 1, vector: new Set([1, 2]) },
      { table: "tbl", id: 1, vector: [[1, 2]] },
      { table: "tbl", id: 1, vector: [1n, 2n] },
      { table: "tbl", id: 1, vector: ["1", "2"] },
      { table: "tbl", id: 1, vector: [], vec: [1, 2] },
      { table: "tbl", id: 1, vector: [1, 2], metadata: new Map([["a", 1]]) },
      { table: "tbl", id: 1, vector: [1, 2], metadata: "" },
      { table: "tbl", id: 1, vector: [1, 2], metadata: { s: new Set([1]) } },
    ];
    for (const payload of directStoreRejects) {
      const res = VectorStoreDirectValidationSchema.safeParse(payload);
      expect(res.success).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg.toLowerCase()).not.toContain("received symbol");
      }
    }

    const directVecBinary = VectorStoreDirectValidationSchema.parse({
      table: "tbl",
      id: 1,
      vector: new Float32Array([0.5, 1.5]),
      metadata: { raw: new Uint8Array([1, 2, 3]) },
    });
    expect(directVecBinary.vector).toEqual([0.5, 1.5]);
    expect(directVecBinary.metadata?.["raw"]).toBeInstanceOf(Uint8Array);
  });
});

describe("Vector Part 1 Native + WASM Parity (McpServer + InMemoryTransport)", () => {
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
      let callDirect: (name: string, params: unknown) => Promise<Record<string, unknown>>;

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
          requestId: `vector-part1-${backend.label}`,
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
          name: `test-vector-part1-${backend.label}`,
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

      it("supports main, temp, attached DBs, high-dimension tables, BigInt/rowid/BLOB stores, and structured error parity", async () => {
        const listed = await client.listTools();
        const ctSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_create_table",
        );
        const stSchema = listed.tools.find(
          (t) => t.name === "sqlite_vector_store",
        );
        expect(ctSchema?.inputSchema.additionalProperties).toBe(false);
        expect(stSchema?.inputSchema.additionalProperties).toBe(false);
        expect(Object.keys(ctSchema?.inputSchema.properties ?? {}).length).toBe(21);
        expect(Object.keys(stSchema?.inputSchema.properties ?? {}).length).toBe(39);

        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_vec");

        // Create main, temp, attached, and high-dim tables over MCP
        const ctMain = await callMcp("sqlite_vector_create_table", {
          tableName: "parity_main",
          dimensions: 3,
          idType: "INTEGER",
          additionalColumns: [{ name: "tag", type: "TEXT" }, { name: "blob_col", type: "BLOB" }],
        });
        expect(ctMain.isError).toBe(false);
        expect(ctMain.parsed["success"]).toBe(true);

        const ctTemp = await callMcp("sqlite_vector_create_table", {
          tableName: "parity_temp",
          schema: "temp",
          dimensions: 2,
          idType: "ANY",
        });
        expect(ctTemp.isError).toBe(false);
        expect(ctTemp.parsed["success"]).toBe(true);

        const ctAttached = await callMcp("sqlite_vector_create_table", {
          tableName: "parity_aux",
          schema: "aux_vec",
          dimensions: 3,
          idType: "TEXT",
        });
        expect(ctAttached.isError).toBe(false);
        expect(ctAttached.parsed["sql"]).toContain('"aux_vec"."parity_aux"');

        const ctHighDim = await callMcp("sqlite_vector_create_table", {
          tableName: "parity_1536",
          dimensions: 1536,
        });
        expect(ctHighDim.isError).toBe(false);
        expect(ctHighDim.parsed["success"]).toBe(true);

        // BigInt string ID > MAX_SAFE_INTEGER + rowid fallback + BLOB metadata
        const stBigInt = await callMcp("sqlite_vector_store", {
          table: "parity_main",
          id: "9007199254740993",
          vector: [0.1, 0.2, 0.3],
          metadata: { tag: "big" },
        });
        expect(stBigInt.isError).toBe(false);
        expect(stBigInt.parsed).toEqual({
          success: true,
          id: "9007199254740993",
          dimensions: 3,
        });

        const stRowidInsert = await callMcp("sqlite_vector_store", {
          table: "parity_main",
          idColumn: "rowid",
          id: 5,
          vector: [1, 0, 0],
          metadata: { tag: "rowid-ins" },
        });
        expect(stRowidInsert.isError).toBe(false);

        const stRowidUpdate = await callMcp("sqlite_vector_store", {
          table: "parity_main",
          idColumn: "rowid",
          id: 5,
          vector: [0, 1, 0],
          metadata: { tag: "rowid-upd" },
        });
        expect(stRowidUpdate.isError).toBe(false);

        const stBlob = await callDirect("sqlite_vector_store", {
          table: "parity_main",
          id: 6,
          vector: [0, 0, 1],
          metadata: { tag: "blob", blob_col: new Uint8Array([1, 2, 3, 4]) },
        });
        expect(stBlob["success"]).toBe(true);

        const stAux = await callMcp("sqlite_vector_store", {
          table: "parity_aux",
          schema: "aux_vec",
          id: 101,
          vector: "0.25, 0.5, 0.75",
        });
        expect(stAux.isError).toBe(false);
        expect(stAux.parsed).toEqual({ success: true, id: 101, dimensions: 3 });

        // Literal "'44'" string ID is NOT quote-stripped in Direct MCP
        const stQuotedId = await callMcp("sqlite_vector_store", {
          table: "parity_main",
          id: "'44'",
          vector: [1, 0, 0],
        });
        expect(stQuotedId.parsed["success"]).toBe(false);
        expect(stQuotedId.parsed["code"]).toBe("DATATYPE_MISMATCH");

        // Missing columns and WITHOUT ROWID table errors
        const missingVecCol = await callMcp("sqlite_vector_store", {
          table: "parity_main",
          vectorColumn: "no_such_vec",
          id: 7,
          vector: [1, 0, 0],
        });
        expect(missingVecCol.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        await adapter.executeWriteQuery(
          "CREATE TABLE parity_no_rowid (id INTEGER PRIMARY KEY, vector TEXT NOT NULL) WITHOUT ROWID",
        );
        const noRowidErr = await callMcp("sqlite_vector_store", {
          table: "parity_no_rowid",
          idColumn: "rowid",
          id: 1,
          vector: [1, 0, 0],
        });
        expect(noRowidErr.parsed["code"]).toBe("COLUMN_NOT_FOUND");

        // Unknown key and null params return structured VALIDATION_ERROR without raw -32602
        const unknownMcp = await callMcp("sqlite_vector_create_table", {
          tableName: "bad_tbl",
          dimensions: 3,
          extraBogus: true,
        });
        expect(unknownMcp.isError).toBe(true);
        expect(unknownMcp.parsed["code"]).toBe("VALIDATION_ERROR");

        const nullDirect = await callDirect("sqlite_vector_store", null);
        expect(nullDirect["success"]).toBe(false);
        expect(nullDirect["code"]).toBe("VALIDATION_ERROR");
      });
    });
  }
});
