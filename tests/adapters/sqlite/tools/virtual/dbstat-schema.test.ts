/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_dbstat` across Native and WASM adapters.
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
  DbStatCodeModeValidationSchema,
  DbStatPostPreprocessSchema,
  DbStatSchema,
  DbStatValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/dbstat-and-vtable.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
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
    name: "db-mcp-dbstat-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("admin"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "dbstat-test-client",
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

describe("sqlite_dbstat dual schema", () => {
  it("keeps DbStatSchema as a pure strict ZodObject without registration defaults", () => {
    expect(DbStatSchema).toBeInstanceOf(z.ZodObject);

    const dbstatJson = z.toJSONSchema(DbStatSchema, { io: "input" });
    expect(dbstatJson.additionalProperties).toBe(false);
    expect(Object.keys(dbstatJson.properties ?? {}).sort()).toEqual([
      "aggregate",
      "alias",
      "database",
      "db",
      "excludeSystem",
      "excludeSystemTables",
      "group",
      "includeSystem",
      "includeSystemTables",
      "limit",
      "max",
      "maxResults",
      "maxRows",
      "name",
      "schema",
      "summarize",
      "summary",
      "table",
      "tableName",
      "target",
      "tbl",
    ]);
    expect(dbstatJson.properties?.["summarize"]).toEqual({
      description:
        "If true, return aggregated per-table stats instead of raw page-level data",
      type: "boolean",
    });
    expect(dbstatJson.properties?.["limit"]).toEqual({
      description: "Maximum number of tables/pages to return (default: 100)",
      type: "integer",
      minimum: 1,
      maximum: 10000,
    });
    expect(dbstatJson.properties?.["excludeSystemTables"]).toEqual({
      description:
        "Exclude SpatiaLite system tables and indexes from results (default: true). Set to false to include all tables.",
      type: "boolean",
    });

    // Registration parse must not inject default values that would clobber aliases
    expect(
      DbStatSchema.parse({
        limit: null,
        maxRows: 5,
        excludeSystemTables: null,
        includeSystem: false,
      }),
    ).toEqual({
      maxRows: 5,
      includeSystem: false,
    });
  });

  it("validates DbStatValidationSchema and DbStatCodeModeValidationSchema defaults, aliases, coercions, and idempotency", () => {
    expect(DbStatValidationSchema.parse(undefined)).toEqual({
      summarize: true,
      limit: 100,
      excludeSystemTables: true,
    });
    expect(DbStatValidationSchema.parse({})).toEqual({
      summarize: true,
      limit: 100,
      excludeSystemTables: true,
    });
    expect(
      DbStatValidationSchema.parse({
        table: "orders",
        tableName: "",
        schema: "main",
        db: "   ",
        summarize: false,
        limit: 5,
        excludeSystemTables: null,
        includeSystem: true,
      }),
    ).toEqual({
      table: "orders",
      schema: "main",
      summarize: false,
      limit: 5,
      excludeSystemTables: false,
    });

    // Code Mode retains container unwrapping, BigInt/string coercions, snake_case, and blank overrides
    expect(
      DbStatCodeModeValidationSchema.parse({
        tbl: ".lead_temp_stat",
        tableName: "",
        db: "  ",
        schema: null,
        summarize: 1n,
        limit: 5n,
        excludeSystemTables: null,
      }),
    ).toEqual({
      table: ".lead_temp_stat",
      summarize: true,
      limit: 5,
      excludeSystemTables: true,
    });

    expect(
      DbStatCodeModeValidationSchema.parse({
        table_name: "orders",
        summary: '"false"',
        max_rows: '"10"',
        includeSystemTables: "false",
      }),
    ).toEqual({
      table: "orders",
      summarize: false,
      limit: 10,
      excludeSystemTables: true,
    });

    expect(
      DbStatCodeModeValidationSchema.parse({
        table: ["orders"],
        schema: new Set(["main"]),
        summarize: ["off"],
        limit: new Set(["25"]),
        excludeSystemTables: [0],
      }),
    ).toEqual({
      table: "orders",
      schema: "main",
      summarize: false,
      limit: 25,
      excludeSystemTables: false,
    });

    // Idempotency across registration -> validation schemas
    const regParsed = DbStatSchema.parse({
      limit: null,
      maxRows: 7,
      excludeSystemTables: null,
      includeSystem: true,
      summary: false,
    });
    const valParsed = DbStatValidationSchema.parse(regParsed);
    expect(valParsed).toEqual({
      summarize: false,
      limit: 7,
      excludeSystemTables: false,
    });
    expect(DbStatValidationSchema.parse(valParsed)).toEqual(valParsed);
    expect(DbStatPostPreprocessSchema.safeParse({}).success).toBe(true);
  });

  it("rejects out-of-range, blank scalar, non-plain, dirty, symbol, __proto__, and Code-Mode-only inputs", () => {
    const lowLimit = DbStatValidationSchema.safeParse({ limit: 0 });
    expect(lowLimit.success).toBe(false);
    if (!lowLimit.success) {
      expect(lowLimit.error.issues[0]?.message).toBe("Limit must be at least 1");
    }

    const highLimit = DbStatValidationSchema.safeParse({ limit: 10001 });
    expect(highLimit.success).toBe(false);
    if (!highLimit.success) {
      expect(highLimit.error.issues[0]?.message).toBe(
        "Limit cannot exceed 10000",
      );
    }

    const dirtyLimit = Object.assign([10], { extra: 1 });
    const withSymbol: Record<PropertyKey, unknown> = { limit: 10 };
    withSymbol[Symbol("sym")] = 1;
    const protoPayload = JSON.parse(
      '{"limit":10,"__proto__":{"polluted":true}}',
    ) as unknown;

    const badInputs: unknown[] = [
      null,
      "orders",
      ["orders"],
      new Date(),
      new Map([["limit", 10]]),
      new Set(["orders"]),
      new CustomBox(),
      Object.create({ limit: 10 }),
      withSymbol,
      protoPayload,
      { table: "" },
      { table: "a".repeat(101) },
      { table: "orders", schema: "" },
      { db: "  " },
      { limit: -0 },
      { limit: "" },
      { limit: "   " },
      { limit: '""' },
      { limit: "0x10" },
      { limit: dirtyLimit },
      { summarize: "" },
      { summarize: "maybe" },
      { excludeSystemTables: "" },
      { includeSystem: "maybe" },
      { table: { nested: "orders" } },
      { unknownParam: true },
    ];
    for (const bad of badInputs) {
      expect(DbStatValidationSchema.safeParse(bad).success).toBe(false);
      expect(DbStatCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    // Code Mode coercions, containers, snake_case, and blank canonical overrides must fail Direct MCP
    for (const cmOnly of [
      { table: ["orders"] },
      { schema: new Set(["main"]) },
      { summarize: "true" },
      { summarize: "yes" },
      { summarize: 1 },
      { summarize: 1n },
      { summarize: [true] },
      { limit: "5" },
      { limit: '"5"' },
      { limit: 5n },
      { limit: ["5"] },
      { excludeSystemTables: "false" },
      { includeSystemTables: "true" },
      { includeSystem: 1 },
      { excludeSystem: 0 },
      { table_name: "orders" },
      { max_rows: 5 },
      { exclude_system: false },
      { include_system: true },
    ]) {
      expect(DbStatSchema.safeParse(cmOnly).success).toBe(false);
      expect(DbStatValidationSchema.safeParse(cmOnly).success).toBe(false);
    }

    for (const blankDirect of [
      { table: "", tableName: "orders" },
      { schema: "", db: "main" },
      { table: "orders", db: "   " },
    ]) {
      expect(DbStatValidationSchema.safeParse(blankDirect).success).toBe(
        false,
      );
    }
  });
});

describe("sqlite_dbstat MCP InMemoryTransport E2E & Code Mode parity", () => {
  let tempDir: string | undefined;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-dbstat-"));
    const dbPath = path.join(tempDir, "dbstat-e2e.db");
    const extDbPath = path.join(tempDir, "dbstat-ext.db");

    const extInit = new NativeSqliteAdapter();
    await extInit.connect({ type: "sqlite", filePath: extDbPath });
    await extInit.executeWriteQuery(
      "CREATE TABLE ext_items (id INTEGER PRIMARY KEY, label TEXT)",
    );
    await extInit.disconnect();

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: dbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO orders (status) VALUES ('open'), ('closed')",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE VIEW orders_view AS SELECT id, status FROM orders",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_notes (id INTEGER PRIMARY KEY, note TEXT)",
    );
    nativeMcp = await createMcpPair(nativeAdapter);
    const attachRes = parseToolResponse(
      await nativeMcp.client.callTool({
        name: "sqlite_attach_database",
        arguments: { filepath: extDbPath, alias: "ext" },
      }),
    );
    expect(attachRes["success"]).toBe(true);

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await wasmAdapter.executeWriteQuery(
      "INSERT INTO orders (status) VALUES ('open')",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE VIEW orders_view AS SELECT id, status FROM orders",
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
    await Promise.all([
      nativeAdapter !== undefined ? nativeAdapter.disconnect() : Promise.resolve(),
      wasmAdapter !== undefined ? wasmAdapter.disconnect() : Promise.resolve(),
    ]);
    if (tempDir !== undefined) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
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
      const statTool = listed.tools.find((t) => t.name === "sqlite_dbstat");

      expect(statTool?.inputSchema.additionalProperties).toBe(false);
      expect(statTool?.inputSchema.properties?.["limit"]).toEqual({
        description: "Maximum number of tables/pages to return (default: 100)",
        type: "integer",
        minimum: 1,
        maximum: 10000,
      });
      expect(statTool?.inputSchema.properties?.["summarize"]).toEqual({
        description:
          "If true, return aggregated per-table stats instead of raw page-level data",
        type: "boolean",
      });
    }
  });

  it("executes happy paths, aliases, null overrides, and structured errors over MCP", async () => {
    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;

    const defaultRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: {},
      }),
    );
    expect(defaultRes["success"]).toBe(true);
    expect(defaultRes["summarized"]).toBe(true);

    const rawPagesRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders", summarize: false, limit: 1 },
      }),
    );
    expect(rawPagesRes["success"]).toBe(true);
    expect(Array.isArray(rawPagesRes["stats"])).toBe(true);
    expect(rawPagesRes["rowCount"]).toBe(1);

    const aliasRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: {
          tableName: "orders",
          summary: false,
          maxRows: 2,
          excludeSystemTables: null,
          includeSystem: false,
        },
      }),
    );
    expect(aliasRes["success"]).toBe(true);
    expect(Array.isArray(aliasRes["stats"])).toBe(true);

    const systemTablesRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { excludeSystemTables: false, limit: 100 },
      }),
    );
    expect(systemTablesRes["success"]).toBe(true);

    const wasmRes = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders", summarize: true },
      }),
    );
    expect(wasmRes["success"]).toBe(true);
    expect(wasmRes["table"]).toBe("orders");
    expect(wasmRes["rowCount"]).toBe(1);
    expect(typeof wasmRes["note"]).toBe("string");

    // Temp/system catalog & attached schema resolution
    const tempTableRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { schema: "temp", table: "temp_notes" },
      }),
    );
    expect(tempTableRes["success"]).toBe(true);

    const bareTempSchemaRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "sqlite_temp_schema" },
      }),
    );
    expect(bareTempSchemaRes["success"]).toBe(true);

    const extSchemaRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { schema: "ext", table: "sqlite_schema" },
      }),
    );
    expect(extSchemaRes["success"]).toBe(true);

    const viewSummaryRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders_view", summarize: true },
      }),
    );
    expect(viewSummaryRes["success"]).toBe(true);
    expect(viewSummaryRes["objects"]).toEqual([
      {
        name: "orders_view",
        pageCount: 0,
        totalPayload: 0,
        totalUnused: 0,
        totalCells: 0,
        maxPayload: 0,
      },
    ]);

    const viewRawRes = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders_view", summarize: false },
      }),
    );
    expect(viewRawRes["success"]).toBe(true);
    expect(viewRawRes["rowCount"]).toBe(0);

    // Explicit non-temp schemas must reject sqlite_temp_schema / sqlite_temp_master
    for (const badTempArgs of [
      { schema: "main", table: "sqlite_temp_schema" },
      { schema: "main", table: "sqlite_temp_schema", summarize: false },
      { table: "main.sqlite_temp_schema" },
      { table: '"main.sqlite_temp_master"' },
      { schema: "ext", table: "sqlite_temp_schema" },
      { table: "ext.sqlite_temp_master", summarize: false },
    ]) {
      const tempErr = parseToolResponse(
        await nativeClient.callTool({
          name: "sqlite_dbstat",
          arguments: badTempArgs,
        }),
      );
      expect(tempErr["success"]).toBe(false);
      expect(tempErr["code"]).toBe("TABLE_NOT_FOUND");
    }

    const wasmMainTempErr = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "main.sqlite_temp_schema" },
      }),
    );
    expect(wasmMainTempErr["success"]).toBe(false);
    expect(wasmMainTempErr["code"]).toBe("TABLE_NOT_FOUND");

    const wasmBareTempRes = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "sqlite_temp_schema" },
      }),
    );
    expect(wasmBareTempRes["success"]).toBe(true);

    const wasmTempSchemaRes = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { schema: "temp" },
      }),
    );
    expect(wasmTempSchemaRes["success"]).toBe(true);

    const wasmViewRes = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders_view" },
      }),
    );
    expect(wasmViewRes["success"]).toBe(true);
    expect(wasmViewRes["rowCount"]).toBe(0);

    const wasmIndexRes = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "idx_orders_status" },
      }),
    );
    expect(wasmIndexRes["success"]).toBe(true);
    expect(wasmIndexRes["rowCount"]).toBe(0);

    const wasmNullByteErr = parseToolResponse(
      await wasmClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "orders\x00evil" },
      }),
    );
    expect(wasmNullByteErr["success"]).toBe(false);
    expect(wasmNullByteErr["code"]).toBe("INVALID_IDENTIFIER");

    const notFoundErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "nonexistent_table_xyz" },
      }),
    );
    expect(notFoundErr["success"]).toBe(false);
    expect(notFoundErr["code"]).toBe("TABLE_NOT_FOUND");

    const badSchemaErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { schema: "nonexistent_schema_xyz" },
      }),
    );
    expect(badSchemaErr["success"]).toBe(false);
    expect(badSchemaErr["code"]).toBe("DATABASE_NOT_FOUND");

    const invalidIdentErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { schema: "main." },
      }),
    );
    expect(invalidIdentErr["success"]).toBe(false);
    expect(invalidIdentErr["code"]).toBe("INVALID_IDENTIFIER");

    // Direct MCP validates literal inputs without swapping, attached-DB promotion, or outer-quoted splitting
    const swappedDirectErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "main", schema: "orders" },
      }),
    );
    expect(swappedDirectErr["success"]).toBe(false);
    expect(swappedDirectErr["code"]).toBe("DATABASE_NOT_FOUND");

    const attachedAsTableDirectErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "ext" },
      }),
    );
    expect(attachedAsTableDirectErr["success"]).toBe(false);
    expect(attachedAsTableDirectErr["code"]).toBe("TABLE_NOT_FOUND");

    const outerQuotedDirectErr = parseToolResponse(
      await nativeClient.callTool({
        name: "sqlite_dbstat",
        arguments: { table: '"main.orders"' },
      }),
    );
    expect(outerQuotedDirectErr["success"]).toBe(false);
    expect(outerQuotedDirectErr["code"]).toBe("TABLE_NOT_FOUND");

    for (const badArgs of [
      { limit: 0 },
      { limit: 10001 },
      { limit: "" },
      { limit: "5" },
      { summarize: "" },
      { summarize: "true" },
      { excludeSystemTables: "false" },
      { table_name: "orders" },
      { table: "", tableName: "orders" },
      { unknownParam: true },
    ]) {
      const valErr = parseToolResponse(
        await nativeClient.callTool({
          name: "sqlite_dbstat",
          arguments: badArgs,
        }),
      );
      expect(valErr["success"]).toBe(false);
      expect(valErr["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("maintains Code Mode api.admin.dbstat parity", async () => {
    if (nativeAdapter === undefined) {
      throw new Error("Native adapter was not initialized");
    }
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    const defaultRes = await api.admin.dbstat();
    expect(defaultRes).toMatchObject({ success: true, summarized: true });

    const positionalRes = await api.admin.dbstat("orders", '"false"', '"5"');
    expect(positionalRes).toMatchObject({ success: true });
    expect(
      isRecord(positionalRes) && Array.isArray(positionalRes["stats"]),
    ).toBe(true);

    const aliasRes = await api.admin.dbstat({
      maxRows: 2,
      includeSystem: false,
    });
    expect(aliasRes).toMatchObject({ success: true, summarized: true });

    const swappedRes = await api.admin.dbstat({
      table: "main",
      schema: "orders",
    });
    expect(swappedRes).toMatchObject({
      success: true,
      summarized: true,
      objects: [expect.objectContaining({ name: "orders" })],
    });

    const attachedDbRes = await api.admin.dbstat("ext");
    expect(attachedDbRes).toMatchObject({
      success: true,
      summarized: true,
      objects: [expect.objectContaining({ name: "ext_items" })],
    });

    const outerQuotedRes = await api.admin.dbstat({
      table: '"main.orders"',
    });
    expect(outerQuotedRes).toMatchObject({
      success: true,
      summarized: true,
      objects: [expect.objectContaining({ name: "orders" })],
    });

    const snakeAndCoercionRes = await api.admin.dbstat({
      table_name: ["orders"],
      summary: '"false"',
      max_rows: '"5"',
    } as never);
    expect(snakeAndCoercionRes).toMatchObject({ success: true });

    const blankLimitRes = await api.admin.dbstat({ limit: "" });
    expect(blankLimitRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    // Regular tables mentioning FTS/RTREE in column definitions must not pull unrelated *_data tables
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE fts_regular (id INTEGER PRIMARY KEY, fts_note TEXT)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE fts_regular_data (id INTEGER PRIMARY KEY, payload TEXT)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO fts_regular (fts_note) VALUES ('row1')",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO fts_regular_data (payload) VALUES ('unrelated_shadow')",
    );
    const regularFtsRes = parseToolResponse(
      await requirePair(nativeMcp).client.callTool({
        name: "sqlite_dbstat",
        arguments: { table: "fts_regular", summarize: true },
      }),
    );
    expect(regularFtsRes["success"]).toBe(true);
    expect(regularFtsRes["objects"]).toEqual([
      expect.objectContaining({ name: "fts_regular", totalCells: 1 }),
    ]);

    // Matching/agreeing aliases deduplicate cleanly, while conflicting/contradicting aliases fail cleanly
    expect(
      DbStatValidationSchema.parse({
        table: "  orders  ",
        tableName: "orders",
        schema: "  main  ",
        db: "main",
        limit: 5,
        maxRows: 5,
        summarize: false,
        summary: false,
        excludeSystemTables: false,
        includeSystem: true,
      }),
    ).toEqual({
      table: "orders",
      schema: "main",
      limit: 5,
      summarize: false,
      excludeSystemTables: false,
    });
    expect(
      DbStatValidationSchema.parse({
        includeSystemTables: true,
        includeSystem: true,
      }),
    ).toEqual({
      summarize: true,
      limit: 100,
      excludeSystemTables: false,
    });
    expect(
      DbStatCodeModeValidationSchema.parse({
        table: ["orders"],
        table_name: "orders",
        limit: "5",
        max_rows: 5n,
        summarize: "yes",
        summary: 1,
        excludeSystemTables: "false",
        include_system: "true",
      }),
    ).toEqual({
      table: "orders",
      limit: 5,
      summarize: true,
      excludeSystemTables: false,
    });

    const nativeClient = requirePair(nativeMcp).client;
    const wasmClient = requirePair(wasmMcp).client;
    const conflictingDbStatInputs: Record<string, unknown>[] = [
      { table: "orders", tableName: "idx_orders_status" },
      { tableName: "orders", tbl: "idx_orders_status" },
      { schema: "main", database: "temp" },
      { database: "main", db: "temp" },
      { summarize: true, summary: false },
      { summary: true, aggregate: false },
      { limit: 5, maxRows: 10 },
      { maxRows: 5, max: 10 },
      { excludeSystemTables: true, excludeSystem: false },
      { excludeSystemTables: true, includeSystemTables: true },
      { excludeSystemTables: false, includeSystem: false },
      { includeSystemTables: true, includeSystem: false },
      { excludeSystemTables: true, includeSystem: "maybe" },
      { includeSystemTables: "maybe", includeSystem: true },
    ];
    for (const badConflict of conflictingDbStatInputs) {
      expect(DbStatValidationSchema.safeParse(badConflict).success).toBe(
        false,
      );
      expect(
        DbStatCodeModeValidationSchema.safeParse(badConflict).success,
      ).toBe(false);
      for (const client of [nativeClient, wasmClient]) {
        const res = parseToolResponse(
          await client.callTool({
            name: "sqlite_dbstat",
            arguments: badConflict,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
    for (const cmConflict of [
      { table: "orders", table_name: "idx_orders_status" },
      { table: '""', tableName: "orders" },
      { table: [], tableName: "orders" },
      { table: {}, tableName: "orders" },
      { schema: '""', db: "main" },
      { schema: [], db: "main" },
      { limit: 5, max_rows: "10" },
      { limit: 5, max_rows: "abc" },
      { limit: '""', maxRows: 5 },
      { limit: [], maxRows: 5 },
      { limit: {}, maxRows: 5 },
      { maxRows: 5, max_rows: 10 },
      { max_rows: 10, maxRows: 5 },
      { maxRows: 5, max_rows: "" },
      { maxRows: "", max_rows: 5 },
      { summarize: "true", summary: "false" },
      { summarize: '""', summary: false },
      { summarize: [], summary: false },
      { excludeSystemTables: '""', excludeSystem: false },
      { excludeSystemTables: '""', includeSystem: true },
      { excludeSystemTables: true, exclude_system_tables: false },
      { exclude_system_tables: false, excludeSystemTables: true },
      { includeSystemTables: true, include_system_tables: false },
      { include_system_tables: false, includeSystemTables: true },
      { excludeSystemTables: true, include_system: "yes" },
      { includeSystem: true, include_system: false },
      { include_system: false, includeSystem: true },
    ]) {
      expect(
        DbStatCodeModeValidationSchema.safeParse(cmConflict).success,
      ).toBe(false);
    }
    const cmConflictRes = await api.admin.dbstat({
      excludeSystemTables: true,
      includeSystem: true,
    });
    expect(cmConflictRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("hardens Code Mode api.admin.dbstat across Native+WASM containers, snake_case, positional overrides, and readonly guards", async () => {
    if (nativeAdapter === undefined || wasmAdapter === undefined) {
      throw new Error("Adapters were not initialized");
    }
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
    const dirtyMap = Object.assign(new Map([["limit", 5]]), { extra: 1 });
    const nonEnumCtorSet = new Set(["orders"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorMap = new Map([["limit", 5]]);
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
        requestId: "cm-dbstat-hardening",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const dbstatFn = admin["dbstat"];
      if (!dbstatFn) {
        throw new Error("Missing admin.dbstat");
      }

      const badDbstatCases: unknown[][] = [
        [new URL("https://example.com")],
        [new Error("boom")],
        [new Date()],
        [/orders/],
        [new CustomBox()],
        [Object.create({ limit: 5 })],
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
        [new Map<unknown, unknown>([[Symbol("k"), 5]])],
        [new Map<unknown, unknown>([[123, "orders"]])],
        [new Map([["__proto__", "orders"]])],
        [{ table: '""', tableName: "orders" }],
        [{ schema: '""', db: "main" }],
        [{ limit: '""', maxRows: 5 }],
        [{ maxRows: 5, max_rows: 10 }],
        [{ max_rows: 10, maxRows: 5 }],
        [{ maxRows: 5, max_rows: "" }],
        [{ maxRows: "", max_rows: 5 }],
        [{ excludeSystemTables: true, exclude_system_tables: false }],
        [{ exclude_system_tables: false, excludeSystemTables: true }],
        [{ includeSystemTables: true, include_system_tables: false }],
        [{ include_system_tables: false, includeSystemTables: true }],
        [{ includeSystem: true, include_system: false }],
        [{ include_system: false, includeSystem: true }],
        ["orders", { table: "idx_orders_status" }],
        ["orders", { table: "idx_orders_status", schema: "main" }],
        ["orders", { table: '""' }],
        ["main", { schema: "temp" }],
        ["main", { db: "temp" }],
        ["ext", { table: "ext_items" }],
        ["orders", false, { summarize: true }],
        ["orders", false, { summary: true }],
        ["orders", 5, { limit: 10 }],
        ["orders", 5, { maxRows: 10 }],
        ["orders", 5, { limit: "" }],
        ["orders", true, false, { excludeSystemTables: true }],
        ["orders", true, false, { includeSystem: false }],
        ["orders", true, true, { includeSystem: true }],
        ["orders", 5, 10],
        ["orders", true, false, false],
        ["orders", "main", "extra"],
        ["orders", true, 5, false, "main", "extra"],
        [["orders", { table: "idx_orders_status" }]],
        [{ limit: 5 }, { limit: 10 }],
        [{ summarize: true }, { summarize: false }],
        [{ excludeSystemTables: true }, { includeSystemTables: true }],
        ["orders", new Error("boom")],
        ["orders", Object.create({ limit: 5 })],
        ["orders", { [Symbol("s")]: 1 }],
        ["orders", nonEnumCtor],
      ];
      for (const [idx, badArgs] of badDbstatCases.entries()) {
        expect(
          await dbstatFn(...badArgs),
          `dbstat bad case #${String(idx)}`,
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      // Valid Code Mode container, positional, merged-record, and matching-alias calls succeed
      expect(await dbstatFn([])).toMatchObject({ success: true });
      expect(await dbstatFn(new Set())).toMatchObject({ success: true });
      expect(await dbstatFn(["orders"])).toMatchObject({ success: true });
      expect(await dbstatFn(["orders", false, 5])).toMatchObject({
        success: true,
      });
      expect(await dbstatFn(new Set(["orders", false, 5]))).toMatchObject({
        success: true,
      });
      expect(
        await dbstatFn(new Map([["table_name", "orders"], ["max_rows", 5]])),
      ).toMatchObject({ success: true });
      expect(await dbstatFn(undefined, "orders", null)).toMatchObject({
        success: true,
      });
      expect(await dbstatFn("main", { table: "orders" })).toMatchObject({
        success: true,
      });
      expect(await dbstatFn({ table: "orders" }, "main", 5)).toMatchObject({
        success: true,
      });
      expect(
        await dbstatFn({ limit: 5 }, { maxRows: "5", summarize: "yes" }),
      ).toMatchObject({ success: true });
      expect(
        await dbstatFn("orders", false, {
          tableName: "orders",
          summary: "false",
          excludeSystemTables: false,
          includeSystem: true,
        }),
      ).toMatchObject({ success: true });
      expect(
        await dbstatFn("orders", true, false, {
          excludeSystemTables: false,
          include_system: "yes",
        }),
      ).toMatchObject({ success: true });

      // Readonly guards permit readOnlyHint: true tools
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roAdmin = roBindings["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      expect(await roAdmin["dbstat"]?.("orders")).toMatchObject({
        success: true,
      });
      expect(await roAdmin["dbstat"]?.("orders", false, 5)).toMatchObject({
        success: true,
      });
    }
  });

  it("rejects non-plain prototypes, dirty containers, Symbol/__proto__/constructor/prototype, and cycles across Direct, Code Mode, and Native+WASM handlers", async () => {
    if (nativeAdapter === undefined || wasmAdapter === undefined) {
      throw new Error("Adapters were not initialized");
    }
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
    const nonEnumCtorEmpty = {};
    Object.defineProperty(nonEnumCtorEmpty, "constructor", {
      value: "polluted",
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
    const sparseLimitArray: unknown[] = [];
    sparseLimitArray[2] = 10;
    const sparseBoolArray: unknown[] = [];
    sparseBoolArray[2] = true;

    const invalidInputs: unknown[] = [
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
      nonEnumCtorEmpty,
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
      { schema: cyclicSet },
      { schema: sparseStrArray },
      { schema: Symbol("bad") },
      { schema: () => "main" },
      { schema: 42n },
      { schema: [] },
      { schema: new Set() },
      { schema: new Map([["a", "b"]]) },
      { limit: cyclicArray },
      { limit: sparseLimitArray },
      { limit: Symbol("bad") },
      { limit: () => 5 },
      { limit: [] },
      { limit: new Set() },
      { limit: new Map([["a", 5]]) },
      { limit: [new Map([["a", 5]])] },
      { summarize: cyclicObj },
      { summarize: sparseBoolArray },
      { summarize: Symbol("bad") },
      { summarize: () => true },
      { excludeSystemTables: Symbol("bad") },
      { table: nonEnumCtorStrArr },
      { schema: nonEnumCtorSet },
      { table: new Uint8Array([1]) },
      { schema: new URL("https://example.com") },
    ];

    const nativeTool = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_dbstat");
    const wasmTool = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_dbstat");
    expect(nativeTool).toBeDefined();
    expect(wasmTool).toBeDefined();

    const directCtx = {
      timestamp: new Date(),
      requestId: "hygiene-dbstat-direct",
    };
    const cmCtx = {
      timestamp: new Date(),
      requestId: "hygiene-dbstat-cm",
      isCodeMode: true,
    };

    for (const bad of invalidInputs) {
      const directParsed = DbStatValidationSchema.safeParse(bad);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(directParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmParsed = DbStatCodeModeValidationSchema.safeParse(bad);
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
