/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_pragma_table_info` across Native and WASM adapters.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PragmaTableInfoCodeModeValidationSchema,
  PragmaTableInfoPostPreprocessSchema,
  PragmaTableInfoSchema,
  PragmaTableInfoValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin/pragma.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  createSqliteAdapter,
  type SqliteAdapter,
} from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  table = "orders";
}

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

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-pragma-ti-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("admin"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "pragma-ti-test-client",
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

describe("sqlite_pragma_table_info dual schema", () => {
  it("keeps PragmaTableInfoSchema as a pure strict ZodObject for MCP tools/list", () => {
    expect(PragmaTableInfoSchema).toBeInstanceOf(z.ZodObject);

    const tiJson = z.toJSONSchema(PragmaTableInfoSchema, { io: "input" });
    expect(tiJson.additionalProperties).toBe(false);
    expect(Object.keys(tiJson.properties ?? {}).sort()).toEqual([
      "alias",
      "database",
      "db",
      "name",
      "schema",
      "table",
      "tableName",
      "target",
      "tbl",
    ]);
    expect(tiJson.properties?.["table"]).toEqual({
      description: "Table name to get column information for",
      type: "string",
    });
    expect(tiJson.properties?.["schema"]).toEqual({
      description:
        "Optional database schema name (e.g., 'main', 'temp', or attached database alias)",
      type: "string",
    });
  });

  it("validates PragmaTableInfoValidationSchema and PragmaTableInfoCodeModeValidationSchema aliases, null preservation, and idempotency", () => {
    expect(
      PragmaTableInfoValidationSchema.parse({ table: "orders" }),
    ).toEqual({ table: "orders" });

    expect(
      PragmaTableInfoValidationSchema.parse({
        tableName: "orders",
        database: "main",
      }),
    ).toEqual({ table: "orders", schema: "main" });

    expect(
      PragmaTableInfoValidationSchema.parse({
        table: "orders",
        tableName: "",
        schema: "main",
        db: "   ",
      }),
    ).toEqual({ table: "orders", schema: "main" });

    expect(
      PragmaTableInfoValidationSchema.parse({
        table: null,
        target: "orders",
      }),
    ).toEqual({ table: "orders" });

    // Code Mode validation retains containers, snake_case, and blank-canonical heuristics
    expect(
      PragmaTableInfoCodeModeValidationSchema.parse({
        tbl: ".lead_ti",
        schema: null,
        table_name: null,
        tableName: "",
        db: "   ",
      }),
    ).toEqual({ table: ".lead_ti" });

    expect(
      PragmaTableInfoCodeModeValidationSchema.parse({
        table: ["orders"],
        schema: new Set(["temp"]),
      }),
    ).toEqual({ table: "orders", schema: "temp" });

    expect(
      PragmaTableInfoCodeModeValidationSchema.parse({
        table: "",
        tableName: "orders",
      }),
    ).toEqual({ table: "orders" });

    expect(
      PragmaTableInfoCodeModeValidationSchema.parse({
        table_name: "orders",
      }),
    ).toEqual({ table: "orders" });

    // Idempotency across registration -> validation schemas
    const regParsed = PragmaTableInfoSchema.parse({
      tableName: "orders",
      schema: null,
    });
    const valParsed = PragmaTableInfoValidationSchema.parse(regParsed);
    expect(valParsed).toEqual({ table: "orders" });
    expect(PragmaTableInfoValidationSchema.parse(valParsed)).toEqual({
      table: "orders",
    });
    expect(
      PragmaTableInfoPostPreprocessSchema.safeParse({ table: "orders" }).success,
    ).toBe(true);
  });

  it("rejects missing, blank, oversized, non-plain, dirty, symbol, __proto__, and Code-Mode-only inputs on Direct MCP", () => {
    const emptyErr = PragmaTableInfoValidationSchema.safeParse({});
    expect(emptyErr.success).toBe(false);

    const blankErr = PragmaTableInfoValidationSchema.safeParse({ table: "  " });
    expect(blankErr.success).toBe(false);
    if (!blankErr.success) {
      expect(blankErr.error.issues[0]?.message).toBe(
        "Table name cannot be empty",
      );
    }

    const longErr = PragmaTableInfoValidationSchema.safeParse({
      table: "a".repeat(101),
    });
    expect(longErr.success).toBe(false);
    if (!longErr.success) {
      expect(longErr.error.issues[0]?.message).toBe(
        "Table name exceeds maximum allowed length of 100 characters",
      );
    }

    const blankSchemaErr = PragmaTableInfoValidationSchema.safeParse({
      table: "orders",
      schema: "",
    });
    expect(blankSchemaErr.success).toBe(false);

    const dirtyArray = Object.assign(["orders"], { extra: 1 });
    const withSymbol: Record<PropertyKey, unknown> = { table: "orders" };
    withSymbol[Symbol("sym")] = 1;
    const protoPayload = JSON.parse(
      '{"table":"orders","__proto__":{"polluted":true}}',
    ) as unknown;

    const badTopLevelInputs: unknown[] = [
      undefined,
      null,
      "orders",
      ["orders"],
      new Date(),
      new Map([["table", "orders"]]),
      new Set(["orders"]),
      new CustomBox(),
      Object.create({ table: "orders" }),
      withSymbol,
      protoPayload,
      { table: { nested: "orders" } },
      { table: dirtyArray },
      { table: ["a", "b"] },
      { table: "orders", unknownParam: true },
    ];
    for (const bad of badTopLevelInputs) {
      expect(PragmaTableInfoValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }

    const codeModeOnlyInputs: unknown[] = [
      { table: ["orders"] },
      { table: "orders", schema: new Set(["temp"]) },
      { table: "", tableName: "orders" },
      { table: "orders", schema: "", db: "main" },
      { table: "orders", db: "   " },
      { table_name: "orders" },
      {
        tbl: ".lead_ti",
        schema: null,
        table_name: null,
        tableName: "",
        db: "   ",
      },
    ];
    for (const cmOnly of codeModeOnlyInputs) {
      expect(
        PragmaTableInfoValidationSchema.safeParse(cmOnly).success,
      ).toBe(false);
    }
  });
});

describe("sqlite_pragma_table_info MCP InMemoryTransport E2E & Code Mode parity", () => {
  let tempDir: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-pragma-ti-"));
    const dbPath = path.join(tempDir, "pragma-ti-e2e.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: dbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await nativeAdapter.executeWriteQuery(
      'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, label TEXT)',
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE kv_store (k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE VIEW orders_view AS SELECT id, status FROM orders",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE gen_items (id INTEGER PRIMARY KEY, qty INTEGER, doubled INTEGER GENERATED ALWAYS AS (qty * 2) VIRTUAL)",
    );
    nativeMcp = await createMcpPair(nativeAdapter);

    wasmAdapter = createSqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, label TEXT)',
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE kv_store (k TEXT PRIMARY KEY, v BLOB) WITHOUT ROWID",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE VIEW orders_view AS SELECT id, status FROM orders",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE gen_items (id INTEGER PRIMARY KEY, qty INTEGER, doubled INTEGER GENERATED ALWAYS AS (qty * 2) VIRTUAL)",
    );
    wasmMcp = await createMcpPair(wasmAdapter);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await Promise.all([
      nativeMcp !== undefined ? nativeMcp.close() : Promise.resolve(),
      wasmMcp !== undefined ? wasmMcp.close() : Promise.resolve(),
    ]);
    await Promise.all([nativeAdapter.disconnect(), wasmAdapter.disconnect()]);
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const requirePair = (
    pair: Awaited<ReturnType<typeof createMcpPair>> | undefined,
  ): Awaited<ReturnType<typeof createMcpPair>> => {
    if (pair === undefined) {
      throw new Error("MCP pair was not initialized");
    }
    return pair;
  };

  it("exposes full property schema in MCP tools/list on Native and WASM", async () => {
    for (const { client } of [requirePair(nativeMcp), requirePair(wasmMcp)]) {
      const listed = await client.listTools();
      const tiTool = listed.tools.find(
        (t) => t.name === "sqlite_pragma_table_info",
      );

      expect(tiTool?.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(tiTool?.inputSchema.properties ?? {}).sort()).toEqual([
        "alias",
        "database",
        "db",
        "name",
        "schema",
        "table",
        "tableName",
        "target",
        "tbl",
      ]);
      expect(tiTool?.inputSchema.properties?.["table"]).toEqual({
        description: "Table name to get column information for",
        type: "string",
      });
    }
  });

  it("executes happy paths, aliases, literal Direct MCP gating, and structured errors over MCP", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    const canonicalRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { table: "orders" },
      }),
    );
    expect(canonicalRes["success"]).toBe(true);
    expect(canonicalRes["table"]).toBe("orders");

    const aliasRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { tableName: "orders", db: "MAIN" },
      }),
    );
    expect(aliasRes["success"]).toBe(true);

    const dottedRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { table: "dot.table" },
      }),
    );
    expect(dottedRes["success"]).toBe(true);

    const withoutRowidRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { tbl: "kv_store" },
      }),
    );
    expect(withoutRowidRes["success"]).toBe(true);

    const viewRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { target: "orders_view" },
      }),
    );
    expect(viewRes["success"]).toBe(true);

    const blankAliasWithCanonical = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { table: "orders", tableName: "" },
      }),
    );
    expect(blankAliasWithCanonical["success"]).toBe(true);

    // Direct MCP validates literal inputs deterministically without swapping or splitting outer quotes
    const swappedDirectErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { table: "main", schema: "orders" },
      }),
    );
    expect(swappedDirectErr["success"]).toBe(false);
    expect(swappedDirectErr["code"]).toBe("DATABASE_NOT_FOUND");

    const outerQuotedDirectErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_pragma_table_info",
        arguments: { table: '"main.orders"' },
      }),
    );
    expect(outerQuotedDirectErr["success"]).toBe(false);
    expect(outerQuotedDirectErr["code"]).toBe("TABLE_NOT_FOUND");

    for (const client of [nativeClient, wasmClient]) {
      const ordersRes = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { tableName: "orders", schema: null },
        }),
      );
      expect(ordersRes["success"]).toBe(true);

      const clientDottedRes = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "dot.table" },
        }),
      );
      expect(clientDottedRes["success"]).toBe(true);

      const clientKvRes = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { tbl: "kv_store" },
        }),
      );
      expect(clientKvRes["success"]).toBe(true);

      const clientViewRes = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { target: "orders_view" },
        }),
      );
      expect(clientViewRes["success"]).toBe(true);

      const genRes = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "gen_items" },
        }),
      );
      expect(genRes["success"]).toBe(true);
      expect(
        Array.isArray(genRes["columns"]) &&
          genRes["columns"].map((c) => (isRecord(c) ? c["name"] : undefined)),
      ).toEqual(["id", "qty", "doubled"]);

      for (const valErrArgs of [
        {},
        { table: "" },
        { table: "", tableName: "orders" },
        { table: "orders", db: "   " },
        { table_name: "orders" },
        { table: ["orders"] },
        { table: "orders", unknownParam: true },
      ]) {
        const valErr = parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_table_info",
            arguments: valErrArgs,
          }),
        );
        expect(valErr["success"]).toBe(false);
        expect(valErr["code"]).toBe("VALIDATION_ERROR");
      }

      const notFoundErr = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "nonexistent_table_xyz" },
        }),
      );
      expect(notFoundErr["success"]).toBe(false);
      expect(notFoundErr["code"]).toBe("TABLE_NOT_FOUND");

      const badSchemaErr = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "orders", schema: "nonexistent_schema_xyz" },
        }),
      );
      expect(badSchemaErr["success"]).toBe(false);
      expect(badSchemaErr["code"]).toBe("DATABASE_NOT_FOUND");

      const invalidIdentErr = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "orders", schema: "main." },
        }),
      );
      expect(invalidIdentErr["success"]).toBe(false);
      expect(invalidIdentErr["code"]).toBe("INVALID_IDENTIFIER");

      const nullByteErr = parseToolResponse(
        await client.callTool({
          name: "sqlite_pragma_table_info",
          arguments: { table: "orders\x00evil" },
        }),
      );
      expect(nullByteErr["success"]).toBe(false);
      expect(nullByteErr["code"]).toBe("INVALID_IDENTIFIER");
    }
  });

  it("maintains Code Mode api.admin.pragmaTableInfo parity", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    const posRes = await api.admin.pragmaTableInfo("orders");
    expect(posRes).toMatchObject({ success: true, table: "orders" });

    const objAliasRes = await api.admin.pragmaTableInfo({
      tableName: "orders",
      db: "main",
    });
    expect(objAliasRes).toMatchObject({ success: true, table: "orders" });

    const swappedRes = await api.admin.pragmaTableInfo({
      table: "main",
      schema: "orders",
    });
    expect(swappedRes).toMatchObject({ success: true, table: "orders" });

    const outerQuotedRes = await api.admin.pragmaTableInfo({
      table: '"main.orders"',
    });
    expect(outerQuotedRes).toMatchObject({ success: true });

    const snakeAndContainerRes = await api.admin.pragmaTableInfo({
      table_name: ["orders"],
      schema: "",
      db: "main",
    } as never);
    expect(snakeAndContainerRes).toMatchObject({
      success: true,
      table: "orders",
    });

    const emptyRes = await api.admin.pragmaTableInfo({});
    expect(emptyRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    // Matching trimmed/container aliases deduplicate cleanly, while conflicting aliases fail cleanly
    expect(
      PragmaTableInfoValidationSchema.parse({
        table: "  orders  ",
        tableName: "orders",
        schema: "  main  ",
        db: "main",
      }),
    ).toEqual({ table: "orders", schema: "main" });
    expect(
      PragmaTableInfoCodeModeValidationSchema.parse({
        table: ["orders"],
        table_name: "orders",
        schema: new Set(["main"]),
        db: "main",
      }),
    ).toEqual({ table: "orders", schema: "main" });

    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;
    const conflictingInputs: Record<string, unknown>[] = [
      { table: "orders", tableName: "kv_store" },
      { tableName: "orders", tbl: "kv_store" },
      { table: "orders", schema: "main", database: "temp" },
      { table: "orders", database: "main", db: "temp" },
      { table: "orders", tableName: '""' },
    ];
    for (const badConflict of conflictingInputs) {
      expect(
        PragmaTableInfoValidationSchema.safeParse(badConflict).success,
      ).toBe(false);
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse(badConflict).success,
      ).toBe(false);
      for (const client of [nativeClient, wasmClient]) {
        const res = parseToolResponse(
          await client.callTool({
            name: "sqlite_pragma_table_info",
            arguments: badConflict,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
    for (const cmConflict of [
      { table: "orders", table_name: "kv_store" },
      { table: ["orders"], tableName: ["kv_store"] },
      { table: '""', tableName: "orders" },
      { table: [], tableName: "orders" },
      { table: {}, tableName: "orders" },
      { table: "orders", schema: '""', db: "main" },
      { table: "orders", schema: [], db: "main" },
      { table: "orders", schema: {}, db: "main" },
      { tableName: '""', table_name: "orders" },
      { table_name: "orders", tableName: '""' },
      { tableName: "orders", table_name: "kv_store" },
      { table_name: "kv_store", tableName: "orders" },
    ]) {
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse(cmConflict).success,
      ).toBe(false);
    }
    const cmConflictRes = await api.admin.pragmaTableInfo({
      table: "orders",
      tableName: "kv_store",
    });
    expect(cmConflictRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("hardens Code Mode api.admin.pragmaTableInfo and tableInfo across Native+WASM containers, snake_case, positional overrides, and readonly guards", async () => {
    const protoPayload = JSON.parse(
      '{"table":"orders","__proto__":{"polluted":true}}',
    ) as unknown;
    const nonEnumProto = { table: "orders" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { table: "orders" };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { table: "orders" };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumSymbol = { table: "orders" };
    Object.defineProperty(nonEnumSymbol, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });
    const cyclicObj: Record<string, unknown> = { table: "orders" };
    cyclicObj["self"] = cyclicObj;
    const sparseLen1: unknown[] = [];
    sparseLen1.length = 1;
    const sparseMulti: unknown[] = [];
    sparseMulti[2] = "orders";
    const dirtyArr = Object.assign(["orders"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "orders"]]), {
      extra: 1,
    });
    const nonEnumCtorSet = new Set(["orders"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorMap = new Map([["table", "orders"]]);
    Object.defineProperty(nonEnumCtorMap, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools, {
        timestamp: new Date(),
        requestId: "cm-pragma-ti-hardening",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const tiFn = admin["pragmaTableInfo"];
      const tiAliasFn = admin["tableInfo"];
      if (!tiFn || !tiAliasFn) {
        throw new Error("Missing admin.pragmaTableInfo / tableInfo");
      }

      const badTiCases: unknown[][] = [
        [new URL("https://example.com")],
        [new Error("boom")],
        [new Date()],
        [/orders/],
        [new CustomBox()],
        [Object.create({ table: "orders" })],
        [{ [Symbol("s")]: 1 }],
        [{ table: "orders", [Symbol("s")]: 1 }],
        [protoPayload],
        [nonEnumProto],
        [nonEnumCtor],
        [nonEnumPrototype],
        [nonEnumSymbol],
        [cyclicObj],
        [sparseLen1],
        [sparseMulti],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [nonEnumCtorSet],
        [nonEnumCtorMap],
        [new Map<unknown, unknown>([[Symbol("k"), "orders"]])],
        [new Map<unknown, unknown>([[123, "orders"]])],
        [new Map([["__proto__", "orders"]])],
        [{ table: '""', tableName: "orders" }],
        [{ table: [], tableName: "orders" }],
        [{ table: {}, tableName: "orders" }],
        [{ table: "orders", schema: '""', db: "main" }],
        [{ tableName: "orders", table_name: "kv_store" }],
        [{ table_name: "kv_store", tableName: "orders" }],
        [{ tableName: '""', table_name: "orders" }],
        [{ table_name: "orders", tableName: '""' }],
        ["orders", { table: "kv_store" }],
        ["orders", { tableName: "kv_store" }],
        ["orders", { table_name: "kv_store" }],
        ["orders", { table: '""' }],
        [{ table: "orders" }, "kv_store"],
        ["orders", "main", { table: "kv_store" }],
        ["orders", "main", { schema: "temp" }],
        ["main", { schema: "temp" }],
        ["main", { db: "temp" }],
        ["aux_ti", { table: "orders" }],
        ["orders", "main", "extra"],
        [["orders", { table: "kv_store" }]],
        [{ table: "orders" }, { table: "kv_store" }],
        ["orders", 123],
        ["orders", new Error("boom")],
        ["orders", Object.create({ schema: "main" })],
        ["orders", { [Symbol("s")]: 1 }],
        ["orders", nonEnumCtor],
      ];
      for (const [idx, badArgs] of badTiCases.entries()) {
        expect(
          await tiFn(...badArgs),
          `pragmaTableInfo bad case #${String(idx)}`,
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
        expect(
          await tiAliasFn(...badArgs),
          `tableInfo bad case #${String(idx)}`,
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      // Valid Code Mode container, positional, merged-record, and matching-alias calls succeed
      expect(await tiFn(["orders"])).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await tiFn(["orders", "main"])).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await tiAliasFn(new Set(["main", "orders"]))).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(
        await tiFn(new Map([["table_name", "orders"]])),
      ).toMatchObject({ success: true, table: "orders" });
      expect(await tiFn("main", { table: "orders" })).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await tiFn({ table: "orders" }, "main")).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(
        await tiFn("orders", { tableName: "orders", db: "main" }),
      ).toMatchObject({ success: true, table: "orders" });
      expect(
        await tiFn(undefined, "orders", null),
      ).toMatchObject({ success: true, table: "orders" });
      expect(
        await tiFn({
          tableName: ["orders"],
          table_name: "orders",
          schema: new Set(["main"]),
        }),
      ).toMatchObject({ success: true, table: "orders" });

      // Readonly guards permit readOnlyHint: true tools
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roAdmin = roBindings["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      expect(await roAdmin["pragmaTableInfo"]?.("orders")).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await roAdmin["tableInfo"]?.("main", "orders")).toMatchObject({
        success: true,
        table: "orders",
      });
    }
  });

  it("rejects non-plain prototypes, dirty containers, Symbol/__proto__/constructor/prototype, and cycles across Direct, Code Mode, and Native+WASM handlers", async () => {
    const protoPayload = JSON.parse(
      '{"table":"orders","__proto__":{"polluted":true}}',
    ) as unknown;
    const nonEnumProto = { table: "orders" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { table: "orders" };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { table: "orders" };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumSymbol = { table: "orders" };
    Object.defineProperty(nonEnumSymbol, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });

    const cyclicObj: Record<string, unknown> = { table: "orders" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);

    const nonEnumCtorStrArr = ["orders"];
    Object.defineProperty(nonEnumCtorStrArr, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["main"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const sparseStrArray: unknown[] = [];
    sparseStrArray[2] = "orders";

    const invalidInputs: unknown[] = [
      undefined,
      null,
      42,
      "orders",
      true,
      Symbol("bad"),
      () => ({}),
      42n,
      [],
      sparseStrArray,
      new Date(),
      /orders/,
      new Error("boom"),
      new URL("https://example.com"),
      new Map([["table", "orders"]]),
      new Set(["orders"]),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ table: "orders" }),
      protoPayload,
      nonEnumProto,
      { table: "orders", constructor: "polluted" },
      { table: "orders", prototype: "polluted" },
      nonEnumCtor,
      nonEnumPrototype,
      nonEnumSymbol,
      { [Symbol("extra")]: "orders" },
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      { table: cyclicObj },
      { table: cyclicArray },
      { table: sparseStrArray },
      { table: Symbol("bad") },
      { table: () => "orders" },
      { table: 42n },
      { table: [] },
      { table: new Set() },
      { table: new Map([["a", "b"]]) },
      { table: "orders", schema: cyclicSet },
      { table: "orders", schema: sparseStrArray },
      { table: "orders", schema: Symbol("bad") },
      { table: "orders", schema: () => "main" },
      { table: "orders", schema: [] },
      { table: "orders", schema: new Set() },
      { table: "orders", schema: new Map([["a", "b"]]) },
      { table: nonEnumCtorStrArr },
      { table: "orders", schema: nonEnumCtorSet },
      { table: new Uint8Array([1]) },
      { table: "orders", schema: new URL("https://example.com") },
    ];

    const nativeTool = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_table_info");
    const wasmTool = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_table_info");
    expect(nativeTool).toBeDefined();
    expect(wasmTool).toBeDefined();

    const directCtx = {
      timestamp: new Date(),
      requestId: "hygiene-ti-direct",
    };
    const cmCtx = {
      timestamp: new Date(),
      requestId: "hygiene-ti-cm",
      isCodeMode: true,
    };

    for (const bad of invalidInputs) {
      const directParsed = PragmaTableInfoValidationSchema.safeParse(bad);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(directParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmParsed = PragmaTableInfoCodeModeValidationSchema.safeParse(bad);
      expect(cmParsed.success).toBe(false);
      if (!cmParsed.success) {
        expect(cmParsed.error.message).not.toMatch(/received symbol/i);
      }
      for (const tool of [nativeTool, wasmTool]) {
        for (const ctx of [directCtx, cmCtx]) {
          const res = (await tool?.handler(bad, ctx as never)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }
    }
  });
});
