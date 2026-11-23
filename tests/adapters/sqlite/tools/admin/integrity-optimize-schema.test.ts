/**
 * Dual-Schema Registration, MCP Wire Contract & Handler Tests for
 * `sqlite_integrity_check` and `sqlite_optimize`.
 *
 * Verifies:
 * 1. Registration schemas are top-level `.strict()` `ZodObject`s so `McpServer`
 *    `tools/list` preserves full JSON Schema property types, bounds, and descriptions.
 * 2. Registration + Validation schema separation prevents default clobbering on `null`
 *    fields, rejects non-plain objects / dirty containers / Symbol / `__proto__`,
 *    and rejects blank strings on numeric/boolean fields with `VALIDATION_ERROR`.
 * 3. `sqlite_optimize` escapes `sqlite\_%` when reindexing schema tables so tables like
 *    `sqlite1_custom` are included.
 * 4. `sqlite_integrity_check` omits `messages` when `integrity === "ok"` and truncates
 *    messages to `maxErrors` when errors are found on a target table.
 * 5. Full `McpServer` + `Client` + `InMemoryTransport` + Code Mode API parity.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import {
  IntegrityCheckCodeModeValidationSchema,
  IntegrityCheckSchema,
  IntegrityCheckValidationSchema,
  OptimizeCodeModeValidationSchema,
  OptimizeSchema,
  OptimizeValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { createIntegrityCheckTool } from "../../../../../src/adapters/sqlite/tools/admin/integrity.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import type { ToolFilterConfig } from "../../../../../src/types/index.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

const ADMIN_FILTER: ToolFilterConfig = {
  raw: "admin",
  rules: [],
  enabledGroups: new Set(["admin"]),
  excludedTools: new Set(),
  includedTools: new Set(),
};

class CustomBox {
  tableName = "users";
  table = "users";
}

function parseMcpText(result: unknown): Record<string, unknown> {
  const res = result as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const firstText = res.content?.[0]?.text ?? "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    firstText,
  );
  const jsonText = match?.[1] ?? firstText;
  return JSON.parse(jsonText) as Record<string, unknown>;
}

describe("Integrity Check & Optimize Dual-Schema + MCP Wire Contract", () => {
  let adapter: TestAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;
  let clientTransport: InMemoryTransport;
  let serverTransport: InMemoryTransport;

  const getAdapter = (): TestAdapter => {
    if (adapter === undefined) {
      throw new Error("Test adapter is not initialized");
    }
    return adapter;
  };

  const getClient = (): Client => {
    if (client === undefined) {
      throw new Error("MCP client is not initialized");
    }
    return client;
  };

  beforeEach(async () => {
    const currentAdapter = createTestAdapter();
    adapter = currentAdapter;
    await currentAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await currentAdapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, status TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await currentAdapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, val TEXT)',
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE VIEW v_users AS SELECT id, name FROM users",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE articles_fts USING fts5(title, body)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE sqlite1_custom (id INTEGER PRIMARY KEY, note TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_notes (id INTEGER PRIMARY KEY, note TEXT)",
    );

    const attachTool = currentAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    if (!attachTool) {
      throw new Error("sqlite_attach_database tool not registered");
    }
    const attachRes = (await attachTool.handler(
      { path: ":memory:", alias: "aux_db" },
      {
        scopes: ["read", "write", "admin"],
        timestamp: new Date(),
        requestId: "setup-attach",
      } as never,
    )) as { success?: boolean; error?: string };
    if (attachRes.success !== true) {
      throw new Error(
        `Failed to attach aux_db in test setup: ${attachRes.error ?? "unknown"}`,
      );
    }
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, label TEXT)",
    );

    const currentServer = new McpServer({
      name: "test-integrity-optimize",
      version: "1.0.0",
    });
    mcpServer = currentServer;
    applyErrorPatch(currentServer);
    currentAdapter.registerTools(currentServer, ADMIN_FILTER);

    const currentClient = new Client({ name: "test-client", version: "1.0.0" });
    client = currentClient;
    [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      currentServer.connect(serverTransport),
      currentClient.connect(clientTransport),
    ]);
  });

  afterEach(async () => {
    clearToolScopes();
    await client?.close().catch(() => undefined);
    await mcpServer?.close().catch(() => undefined);
    await adapter?.disconnect().catch(() => undefined);
    vi.restoreAllMocks();
  });

  it("exposes top-level strict ZodObjects in tools/list with full types, bounds, and descriptions", async () => {
    expect(IntegrityCheckSchema._zod.def.type).toBe("object");
    expect(OptimizeSchema._zod.def.type).toBe("object");

    expect(IntegrityCheckSchema.parse({})).toEqual({});
    expect(OptimizeSchema.parse({})).toEqual({});

    const directIntegrityJson = z.toJSONSchema(IntegrityCheckSchema, {
      io: "input",
    });
    expect(directIntegrityJson.additionalProperties).toBe(false);
    expect(directIntegrityJson.required).toBeUndefined();

    const directOptimizeJson = z.toJSONSchema(OptimizeSchema, { io: "input" });
    expect(directOptimizeJson.additionalProperties).toBe(false);
    expect(directOptimizeJson.required).toBeUndefined();

    const { tools } = await getClient().listTools();
    const integrityTool = tools.find((t) => t.name === "sqlite_integrity_check");
    const optimizeTool = tools.find((t) => t.name === "sqlite_optimize");

    expect(integrityTool).toBeDefined();
    expect(optimizeTool).toBeDefined();

    const integrityProps = integrityTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(integrityProps)).toEqual(
      expect.arrayContaining([
        "tableName",
        "table",
        "tbl",
        "target",
        "name",
        "schema",
        "database",
        "db",
        "alias",
        "maxErrors",
        "limit",
        "max",
        "maxResults",
        "maxRows",
      ]),
    );
    expect(integrityProps["tableName"]?.["type"]).toBe("string");
    expect(integrityProps["maxErrors"]).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 2147483647,
    });
    expect(integrityProps["limit"]).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 2147483647,
    });
    expect(typeof integrityProps["maxErrors"]?.["description"]).toBe("string");
    expect(integrityTool?.inputSchema.additionalProperties).toBe(false);

    const optimizeProps = optimizeTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(optimizeProps)).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "tbl",
        "target",
        "index",
        "indexName",
        "name",
        "schema",
        "database",
        "db",
        "alias",
        "reindex",
        "analyze",
      ]),
    );
    expect(optimizeProps["table"]?.["type"]).toBe("string");
    expect(optimizeProps["reindex"]?.["type"]).toBe("boolean");
    expect(optimizeProps["analyze"]?.["type"]).toBe("boolean");
    expect(typeof optimizeProps["reindex"]?.["description"]).toBe("string");
    expect(optimizeTool?.inputSchema.additionalProperties).toBe(false);
  });

  it("maintains pre-parse -> validation idempotency and preserves aliases over null defaults", () => {
    expect(
      IntegrityCheckValidationSchema.parse(IntegrityCheckSchema.parse({})),
    ).toEqual({ maxErrors: 100 });
    expect(
      IntegrityCheckValidationSchema.parse(
        IntegrityCheckSchema.parse({ maxErrors: null, limit: 5 }),
      ),
    ).toEqual({ maxErrors: 5 });
    expect(
      IntegrityCheckValidationSchema.parse({ maxErrors: undefined, max: 12 }),
    ).toEqual({ maxErrors: 12 });
    expect(
      IntegrityCheckValidationSchema.parse(
        IntegrityCheckSchema.parse({ tableName: "users", maxErrors: 10 }),
      ),
    ).toEqual({ tableName: "users", maxErrors: 10 });
    expect(
      IntegrityCheckValidationSchema.parse({
        tableName: null,
        tbl: "users",
        maxErrors: 10,
      }),
    ).toEqual({ tableName: "users", maxErrors: 10 });
    expect(
      IntegrityCheckCodeModeValidationSchema.parse({
        tableName: "users",
        maxErrors: "10",
      }),
    ).toEqual({ tableName: "users", maxErrors: 10 });
    expect(
      IntegrityCheckCodeModeValidationSchema.parse({
        tableName: "",
        tbl: "users",
        maxErrors: 10n,
      }),
    ).toEqual({ tableName: "users", maxErrors: 10 });

    expect(
      OptimizeValidationSchema.parse(OptimizeSchema.parse({})),
    ).toEqual({ reindex: false, analyze: true });
    expect(
      OptimizeValidationSchema.parse(
        OptimizeSchema.parse({ reindex: null, analyze: null }),
      ),
    ).toEqual({ reindex: false, analyze: true });
    expect(
      OptimizeValidationSchema.parse(
        OptimizeSchema.parse({
          table: "orders",
          reindex: true,
          analyze: false,
        }),
      ),
    ).toEqual({ table: "orders", reindex: true, analyze: false });
    expect(
      OptimizeValidationSchema.parse({
        table: null,
        indexName: "idx_orders_status",
        reindex: true,
        analyze: false,
      }),
    ).toEqual({ table: "idx_orders_status", reindex: true, analyze: false });
    expect(
      OptimizeCodeModeValidationSchema.parse({
        table: "orders",
        reindex: "true",
        analyze: "false",
      }),
    ).toEqual({ table: "orders", reindex: true, analyze: false });
    expect(
      OptimizeCodeModeValidationSchema.parse({
        table: "",
        indexName: "idx_orders_status",
        reindex: 1n,
        analyze: 0n,
      }),
    ).toEqual({ table: "idx_orders_status", reindex: true, analyze: false });
  });

  it("rejects non-plain objects, dirty containers, Symbol/__proto__/constructor/prototype, cycles, and blank numeric/boolean strings", async () => {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const inheritedObj = Object.create({ tableName: "users" }) as unknown;
    const nonEnumProto = { tableName: "users", table: "orders" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { tableName: "users", table: "orders" };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { tableName: "users", table: "orders" };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = {
      tableName: "users",
      table: "orders",
    };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("tableName", cyclicMap);
    const nonEnumCtorArray = ["users"];
    Object.defineProperty(nonEnumCtorArray, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["orders"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const sparseTableArray: unknown[] = [];
    sparseTableArray[2] = "users";
    const sparseMaxArray: unknown[] = [];
    sparseMaxArray[2] = 10;
    const sparseBoolArray: unknown[] = [];
    sparseBoolArray[2] = true;

    const commonNonPlainTopLevel: unknown[] = [
      null,
      42,
      "users",
      true,
      Symbol("bad"),
      () => ({}),
      42n,
      [],
      sparseTableArray,
      new Set(["users"]),
      new Map([["tableName", "users"]]),
      new Date(),
      /users/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      inheritedObj,
      { [Symbol("extra")]: "x" },
      protoPayload,
      { tableName: "users", constructor: "polluted" },
      { tableName: "users", prototype: "polluted" },
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
    ];

    const invalidContainers: unknown[] = [
      ...commonNonPlainTopLevel,
      { maxErrors: "" },
      { maxErrors: "   " },
      { maxErrors: '""' },
      { maxErrors: "0x10" },
      { maxErrors: -0 },
      { maxErrors: 0 },
      { maxErrors: 2147483648 },
      { maxErrors: Symbol("bad") },
      { maxErrors: () => 10 },
      { maxErrors: 10n },
      { maxErrors: sparseMaxArray },
      { maxErrors: new Date() },
      { maxErrors: { nested: 1 } },
      { maxErrors: Object.assign([10], { extra: true }) },
      { tableName: sparseTableArray },
      { tableName: Object.assign(["users"], { extra: true }) },
      { tableName: Object.assign(new Set(["users"]), { extra: true }) },
      { tableName: nonEnumCtorArray },
      { tableName: nonEnumCtorSet },
      { tableName: cyclicArray },
      { tableName: cyclicSet },
      { tableName: new Date() },
      { tableName: new Int32Array([1]) },
      { tableName: Symbol("bad") },
      { tableName: () => "users" },
      { tableName: { nested: "users" } },
      { schema: ["main", "temp"] },
      { schema: { nested: "main" } },
    ];

    const integrityTool = getAdapter()
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_integrity_check");
    const optimizeTool = getAdapter()
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_optimize");
    expect(integrityTool).toBeDefined();
    expect(optimizeTool).toBeDefined();
    const directCtx = {
      timestamp: new Date(),
      requestId: "dirty-guard-test",
    };

    for (const bad of invalidContainers) {
      const parsed = IntegrityCheckValidationSchema.safeParse(bad);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const res = (await integrityTool?.handler(
        bad,
        directCtx as never,
      )) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(res["recoverable"]).toBe(false);
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const invalidOptimize: unknown[] = [
      ...commonNonPlainTopLevel,
      { table: "orders", constructor: "polluted" },
      { table: "orders", prototype: "polluted" },
      { reindex: "" },
      { reindex: "   " },
      { analyze: "" },
      { analyze: "invalid_bool" },
      { reindex: 2 },
      { reindex: Symbol("bad") },
      { reindex: () => true },
      { reindex: 1n },
      { reindex: sparseBoolArray },
      { reindex: new Date() },
      { reindex: { nested: true } },
      { reindex: Object.assign([true], { extra: true }) },
      { table: sparseTableArray },
      { table: Object.assign(["orders"], { extra: true }) },
      { table: Object.assign(new Set(["orders"]), { extra: true }) },
      { table: nonEnumCtorArray },
      { table: nonEnumCtorSet },
      { table: cyclicArray },
      { table: cyclicSet },
      { table: new Date() },
      { table: new Int32Array([1]) },
      { table: Symbol("bad") },
      { table: () => "orders" },
      { table: { nested: "orders" } },
      { schema: ["main", "temp"] },
      { schema: { nested: "main" } },
    ];

    for (const bad of invalidOptimize) {
      const parsed = OptimizeValidationSchema.safeParse(bad);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const res = (await optimizeTool?.handler(
        bad,
        directCtx as never,
      )) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(res["recoverable"]).toBe(false);
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const cmCtx = {
      timestamp: new Date(),
      requestId: "cm-dirty-guard-test",
      isCodeMode: true,
    };

    for (const badCodeMode of [
      ...commonNonPlainTopLevel,
      { tableName: sparseTableArray },
      { tableName: nonEnumCtorArray },
      { tableName: nonEnumCtorSet },
      { tableName: cyclicArray },
      { tableName: cyclicSet },
      { tableName: new Date() },
      { tableName: new Int32Array([1]) },
      { tableName: Symbol("bad") },
      { tableName: () => "users" },
      { tableName: ["users", "orders"] },
      { schema: { nested: "main" } },
      { maxErrors: sparseMaxArray },
      { maxErrors: new Date() },
      { maxErrors: { nested: 1 } },
      { maxErrors: Symbol("bad") },
      { maxErrors: () => 10 },
      { maxErrors: [cyclicArray] },
    ]) {
      const parsed = IntegrityCheckCodeModeValidationSchema.safeParse(badCodeMode);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = (await integrityTool?.handler(
        badCodeMode,
        cmCtx as never,
      )) as Record<string, unknown>;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    for (const badCodeModeOpt of [
      ...commonNonPlainTopLevel,
      { table: sparseTableArray },
      { table: nonEnumCtorArray },
      { table: nonEnumCtorSet },
      { table: cyclicArray },
      { table: cyclicSet },
      { table: new Date() },
      { table: new Int32Array([1]) },
      { table: Symbol("bad") },
      { table: () => "orders" },
      { table: ["orders", "users"] },
      { schema: { nested: "main" } },
      { reindex: sparseBoolArray },
      { reindex: new Date() },
      { reindex: { nested: true } },
      { reindex: Symbol("bad") },
      { reindex: () => true },
      { reindex: [cyclicArray] },
    ]) {
      const parsed = OptimizeCodeModeValidationSchema.safeParse(badCodeModeOpt);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = (await optimizeTool?.handler(
        badCodeModeOpt,
        cmCtx as never,
      )) as Record<string, unknown>;
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }
  });

  it("executes sqlite_integrity_check via MCP transport across valid targets and structured errors", async () => {
    const okRes = parseMcpText(
      await getClient().callTool({ name: "sqlite_integrity_check", arguments: {} }),
    );
    expect(okRes).toMatchObject({
      success: true,
      integrity: "ok",
      errorCount: 0,
    });
    expect("messages" in okRes).toBe(false);

    for (const args of [
      { maxErrors: 10 },
      { maxErrors: null, limit: 5 },
      { tableName: "users" },
      { tableName: null, tbl: "users" },
      { tableName: "users", tbl: "" },
      { tableName: "dot.test" },
      { tableName: "test_without_rowid" },
      { tableName: "v_users" },
      { tableName: "articles_fts" },
      { schema: "main", maxErrors: 1 },
      { schema: "temp" },
      { schema: "aux_db" },
      { tableName: "main.users" },
      { schema: "main", tableName: "users" },
    ]) {
      const payload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_integrity_check",
          arguments: args,
        }),
      );
      expect(payload["success"]).toBe(true);
      expect(payload["integrity"]).toBe("ok");
      expect(payload["errorCount"]).toBe(0);
    }

    const errorCases: Array<{ args: Record<string, unknown>; code: string }> = [
      { args: { tableName: "nonexistent_xyz" }, code: "TABLE_NOT_FOUND" },
      { args: { tableName: "idx_orders_status" }, code: "TABLE_NOT_FOUND" },
      { args: { tableName: "aux_db" }, code: "TABLE_NOT_FOUND" },
      { args: { tableName: '"main.users"' }, code: "TABLE_NOT_FOUND" },
      { args: { schema: "temp", tableName: "users" }, code: "TABLE_NOT_FOUND" },
      { args: { tableName: "main", schema: "users" }, code: "DATABASE_NOT_FOUND" },
      { args: { schema: "no_such_schema" }, code: "DATABASE_NOT_FOUND" },
      { args: { tableName: "no_such_db.users" }, code: "DATABASE_NOT_FOUND" },
      { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
      { args: { maxErrors: 0 }, code: "VALIDATION_ERROR" },
      { args: { maxErrors: "" }, code: "VALIDATION_ERROR" },
      { args: { maxErrors: "10" }, code: "VALIDATION_ERROR" },
      { args: { maxErrors: [10] }, code: "VALIDATION_ERROR" },
      { args: { maxErrors: 2147483648 }, code: "VALIDATION_ERROR" },
      { args: { tableName: "" }, code: "VALIDATION_ERROR" },
      { args: { tableName: "", tbl: "users" }, code: "VALIDATION_ERROR" },
      { args: { tableName: ["users"] }, code: "VALIDATION_ERROR" },
      { args: { table_name: "users" }, code: "VALIDATION_ERROR" },
      { args: { max_errors: 5 }, code: "VALIDATION_ERROR" },
      { args: { max_results: 5 }, code: "VALIDATION_ERROR" },
      { args: { max_rows: 5 }, code: "VALIDATION_ERROR" },
      { args: { unknownParam: true }, code: "VALIDATION_ERROR" },
    ];

    for (const tc of errorCases) {
      const errPayload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_integrity_check",
          arguments: tc.args,
        }),
      );
      expect(errPayload["success"]).toBe(false);
      expect(errPayload["code"]).toBe(tc.code);
    }
  });

  it("truncates target table error messages to maxErrors while preserving true errorCount", async () => {
    const mockAdapter = {
      executeQuery: vi.fn(async (sql: string) => {
        if (sql.includes("sqlite_master")) {
          return { rows: [{ type: "table", name: "users" }] };
        }
        return {
          rows: [
            { integrity_check: "row 1 missing from index idx_a" },
            { integrity_check: "row 2 missing from index idx_a" },
            { integrity_check: "wrong # of entries in index idx_a" },
          ],
        };
      }),
    };
    const tool = createIntegrityCheckTool(mockAdapter as never);
    const res = (await tool.handler(
      { tableName: "users", maxErrors: 2 },
      { timestamp: new Date(), requestId: "trunc-test" },
    )) as Record<string, unknown>;

    expect(res["success"]).toBe(true);
    expect(res["integrity"]).toBe("errors_found");
    expect(res["errorCount"]).toBe(3);
    expect(res["messages"]).toEqual([
      "row 1 missing from index idx_a",
      "row 2 missing from index idx_a",
    ]);
  });

  it("executes sqlite_optimize via MCP transport, escapes sqlite_% wildcard, and handles structured errors", async () => {
    const executeSpy = vi.spyOn(getAdapter(), "executeQuery");

    const schemaReindex = parseMcpText(
      await getClient().callTool({
        name: "sqlite_optimize",
        arguments: { schema: "main", reindex: true, analyze: false },
      }),
    );
    expect(schemaReindex).toMatchObject({
      success: true,
      operations: ["reindexed main"],
    });

    const sqlCalls = executeSpy.mock.calls.map((c) => c[0]);
    expect(
      sqlCalls.some((q) =>
        q.includes("name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"),
      ),
    ).toBe(true);
    expect(
      sqlCalls.some((q) => q === 'REINDEX "main"."sqlite1_custom"'),
    ).toBe(true);

    for (const [args, expectedOps] of [
      [{}, ["analyzed all"]],
      [
        { analyze: true, reindex: true },
        ["reindexed all", "analyzed all"],
      ],
      [
        { analyze: false, reindex: true },
        ["reindexed all"],
      ],
      [{ analyze: false, reindex: false }, []],
      [{ table: "orders" }, ["analyzed orders"]],
      [{ table: "idx_orders_status" }, ["analyzed idx_orders_status"]],
      [
        { table: null, tbl: "dot.test" },
        ["analyzed dot.test"],
      ],
      [
        { table: "dot.test", tbl: "" },
        ["analyzed dot.test"],
      ],
      [
        { table: "test_without_rowid" },
        ["analyzed test_without_rowid"],
      ],
      [{ table: "v_users" }, ["analyzed v_users"]],
      [{ table: "articles_fts" }, ["analyzed articles_fts"]],
      [
        { schema: "temp", reindex: true, analyze: true },
        ["reindexed temp", "analyzed temp"],
      ],
      [
        { schema: "aux_db", reindex: true, analyze: true },
        ["reindexed aux_db", "analyzed aux_db"],
      ],
      [
        { schema: "main", table: "orders", reindex: true, analyze: false },
        ["reindexed main.orders"],
      ],
    ] as const) {
      const payload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_optimize",
          arguments: args as Record<string, unknown>,
        }),
      );
      expect(payload["success"]).toBe(true);
      expect(payload["operations"]).toEqual(expectedOps);
    }

    const errorCases: Array<{ args: Record<string, unknown>; code: string }> = [
      { args: { table: "nonexistent_xyz" }, code: "TABLE_NOT_FOUND" },
      { args: { table: "aux_db" }, code: "TABLE_NOT_FOUND" },
      { args: { table: '"main.orders"' }, code: "TABLE_NOT_FOUND" },
      { args: { schema: "temp", table: "users" }, code: "TABLE_NOT_FOUND" },
      { args: { table: "main", schema: "orders" }, code: "DATABASE_NOT_FOUND" },
      {
        args: { schema: "no_such_schema", reindex: false, analyze: false },
        code: "DATABASE_NOT_FOUND",
      },
      { args: { table: "no_such_db.orders" }, code: "DATABASE_NOT_FOUND" },
      { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
      { args: { reindex: "" }, code: "VALIDATION_ERROR" },
      { args: { reindex: "true" }, code: "VALIDATION_ERROR" },
      { args: { reindex: [true] }, code: "VALIDATION_ERROR" },
      { args: { analyze: "" }, code: "VALIDATION_ERROR" },
      { args: { analyze: 0 }, code: "VALIDATION_ERROR" },
      { args: { table: "" }, code: "VALIDATION_ERROR" },
      { args: { table: "", tbl: "dot.test" }, code: "VALIDATION_ERROR" },
      { args: { table: ["orders"] }, code: "VALIDATION_ERROR" },
      { args: { table_name: "orders" }, code: "VALIDATION_ERROR" },
      { args: { index_name: "idx_orders_status" }, code: "VALIDATION_ERROR" },
      { args: { unknownParam: true }, code: "VALIDATION_ERROR" },
    ];

    for (const tc of errorCases) {
      const errPayload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_optimize",
          arguments: tc.args,
        }),
      );
      expect(errPayload["success"]).toBe(false);
      expect(errPayload["code"]).toBe(tc.code);
    }
  });

  it("preserves Code Mode API parity for integrityCheck and optimize", async () => {
    const api = createSqliteApi(getAdapter().getToolDefinitions());

    const checkDefault = (await api.admin.integrityCheck()) as Record<
      string,
      unknown
    >;
    expect(checkDefault["success"]).toBe(true);
    expect(checkDefault["integrity"]).toBe("ok");

    const checkPositional = (await api.admin.integrityCheck(
      "users",
    )) as Record<string, unknown>;
    expect(checkPositional["success"]).toBe(true);
    expect(checkPositional["integrity"]).toBe("ok");

    const checkBlankMax = (await api.admin.integrityCheck({
      maxErrors: "",
    } as never)) as Record<string, unknown>;
    expect(checkBlankMax["success"]).toBe(false);
    expect(checkBlankMax["code"]).toBe("VALIDATION_ERROR");

    const optDefault = (await api.admin.optimize()) as Record<string, unknown>;
    expect(optDefault["success"]).toBe(true);
    expect(optDefault["operations"]).toEqual(["analyzed all"]);

    const optPositional = (await api.admin.optimize(
      "orders",
    )) as Record<string, unknown>;
    expect(optPositional["success"]).toBe(true);
    expect(optPositional["operations"]).toEqual(["analyzed orders"]);

    const optBlankReindex = (await api.admin.optimize({
      reindex: "",
    } as never)) as Record<string, unknown>;
    expect(optBlankReindex["success"]).toBe(false);
    expect(optBlankReindex["code"]).toBe("VALIDATION_ERROR");

    // Code Mode retains container, quote-splitting, schema-as-table, swapped, snake_case, and coercion support
    expect(await api.admin.integrityCheck("aux_db")).toMatchObject({
      success: true,
      integrity: "ok",
    });
    expect(
      await api.admin.integrityCheck({
        tableName: "main",
        schema: "users",
      }),
    ).toMatchObject({ success: true, integrity: "ok" });
    expect(
      await api.admin.integrityCheck({ tableName: '"main.users"' }),
    ).toMatchObject({ success: true, integrity: "ok" });
    expect(
      await api.admin.integrityCheck({
        table_name: ["users"],
        max_errors: "5",
      } as never),
    ).toMatchObject({ success: true, integrity: "ok" });

    expect(await api.admin.optimize("aux_db", true, true)).toMatchObject({
      success: true,
      operations: ["reindexed aux_db", "analyzed aux_db"],
    });
    expect(
      await api.admin.optimize({ table: "main", schema: "orders" }),
    ).toMatchObject({
      success: true,
      operations: ["analyzed main.orders"],
    });
    expect(
      await api.admin.optimize({ table: '"main.orders"' }),
    ).toMatchObject({
      success: true,
      operations: ["analyzed main.orders"],
    });
    expect(
      await api.admin.optimize({
        table_name: new Set(["orders"]),
        reindex: "true",
        analyze: 0,
      } as never),
    ).toMatchObject({
      success: true,
      operations: ["reindexed orders"],
    });
  });

  it("gates Code Mode heuristics behind context.isCodeMode === true on Direct MCP", () => {
    const formatCase = (obj: unknown): string =>
      JSON.stringify(obj, (_k, v: unknown) =>
        typeof v === "bigint" ? `${v.toString()}n` : v,
      );

    for (const badIntegrity of [
      { tableName: ["users"] },
      { schema: new Set(["main"]) },
      { maxErrors: [10] },
      { maxErrors: "10" },
      { maxErrors: 10n },
      { table_name: "users" },
      { max_errors: 5 },
      { max_results: 5 },
      { max_rows: 5 },
    ]) {
      expect(
        IntegrityCheckSchema.safeParse(badIntegrity).success,
        formatCase(badIntegrity),
      ).toBe(false);
      expect(
        IntegrityCheckValidationSchema.safeParse(badIntegrity).success,
        formatCase(badIntegrity),
      ).toBe(false);
    }

    for (const blankIntegrity of [
      { tableName: "", tbl: "users" },
      { schema: "", db: "main" },
    ]) {
      expect(
        IntegrityCheckValidationSchema.safeParse(blankIntegrity).success,
        formatCase(blankIntegrity),
      ).toBe(false);
    }

    for (const badOptimize of [
      { table: ["orders"] },
      { schema: new Set(["main"]) },
      { reindex: [true] },
      { reindex: "true" },
      { reindex: 1 },
      { reindex: 1n },
      { analyze: "false" },
      { analyze: 0 },
      { table_name: "orders" },
      { index_name: "idx_orders_status" },
    ]) {
      expect(
        OptimizeSchema.safeParse(badOptimize).success,
        formatCase(badOptimize),
      ).toBe(false);
      expect(
        OptimizeValidationSchema.safeParse(badOptimize).success,
        formatCase(badOptimize),
      ).toBe(false);
    }

    for (const blankOptimize of [
      { table: "", tbl: "orders" },
      { schema: "", db: "main" },
    ]) {
      expect(
        OptimizeValidationSchema.safeParse(blankOptimize).success,
        formatCase(blankOptimize),
      ).toBe(false);
    }

    expect(
      IntegrityCheckCodeModeValidationSchema.parse({
        table_name: ["users"],
        max_rows: "5",
      }),
    ).toEqual({ tableName: "users", maxErrors: 5 });
    expect(
      OptimizeCodeModeValidationSchema.parse({
        table_name: new Set(["orders"]),
        reindex: "yes",
        analyze: 0n,
      }),
    ).toEqual({ table: "orders", reindex: true, analyze: false });
  });

  it("maintains Native/WASM MCP InMemoryTransport and Code Mode parity for sqlite_integrity_check and sqlite_optimize", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, status TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await wasmAdapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, val TEXT)',
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE VIEW v_users AS SELECT id, name FROM users",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE sqlite1_custom (id INTEGER PRIMARY KEY, note TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_notes (id INTEGER PRIMARY KEY, note TEXT)",
    );

    const wasmAttach = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    if (!wasmAttach) {
      throw new Error("sqlite_attach_database tool not registered on WASM");
    }
    const attachRes = (await wasmAttach.handler(
      { path: ":memory:", alias: "aux_db" },
      {
        scopes: ["read", "write", "admin"],
        timestamp: new Date(),
        requestId: "wasm-setup-attach",
      } as never,
    )) as { success?: boolean; error?: string };
    if (attachRes.success !== true) {
      throw new Error(
        `Failed to attach aux_db on WASM: ${attachRes.error ?? "unknown"}`,
      );
    }
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, label TEXT)",
    );

    const wasmServer = new McpServer({
      name: "test-wasm-integrity-optimize",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, ADMIN_FILTER);

    const wasmClient = new Client({
      name: "test-wasm-client",
      version: "1.0.0",
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([
        wasmServer.connect(serverTransport),
        wasmClient.connect(clientTransport),
      ]);

      // 1. sqlite_integrity_check WASM parity
      for (const args of [
        {},
        { maxErrors: 10 },
        { maxErrors: null, limit: 5 },
        { tableName: "users" },
        { tableName: null, tbl: "users" },
        { tableName: "users", tbl: "" },
        { tableName: "dot.test" },
        { tableName: "test_without_rowid" },
        { tableName: "v_users" },
        { schema: "main", maxErrors: 1 },
        { schema: "temp" },
        { schema: "aux_db" },
        { tableName: "main.users" },
        { schema: "aux_db", tableName: "aux_items" },
      ]) {
        const res = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_integrity_check",
            arguments: args,
          }),
        );
        expect(res).toMatchObject({
          success: true,
          integrity: "ok",
          errorCount: 0,
        });
      }

      for (const tc of [
        { args: { tableName: "nonexistent_xyz" }, code: "TABLE_NOT_FOUND" },
        { args: { tableName: "idx_orders_status" }, code: "TABLE_NOT_FOUND" },
        { args: { tableName: "aux_db" }, code: "TABLE_NOT_FOUND" },
        { args: { tableName: '"main.users"' }, code: "TABLE_NOT_FOUND" },
        { args: { schema: "no_such_schema" }, code: "DATABASE_NOT_FOUND" },
        { args: { tableName: "no_such_db.users" }, code: "DATABASE_NOT_FOUND" },
        { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
        { args: { tableName: "" }, code: "VALIDATION_ERROR" },
        { args: { tableName: "", tbl: "users" }, code: "VALIDATION_ERROR" },
        { args: { maxErrors: 0 }, code: "VALIDATION_ERROR" },
        { args: { maxErrors: "10" }, code: "VALIDATION_ERROR" },
        { args: { table_name: "users" }, code: "VALIDATION_ERROR" },
        { args: { unknownParam: true }, code: "VALIDATION_ERROR" },
      ]) {
        const errPayload = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_integrity_check",
            arguments: tc.args,
          }),
        );
        expect(errPayload["success"]).toBe(false);
        expect(errPayload["code"]).toBe(tc.code);
      }

      // 2. sqlite_optimize WASM parity + sqlite_% wildcard escaping
      const wasmExecSpy = vi.spyOn(wasmAdapter, "executeQuery");
      const wasmSchemaReindex = parseMcpText(
        await wasmClient.callTool({
          name: "sqlite_optimize",
          arguments: { schema: "main", reindex: true, analyze: false },
        }),
      );
      expect(wasmSchemaReindex).toMatchObject({
        success: true,
        operations: ["reindexed main"],
      });
      const wasmSqlCalls = wasmExecSpy.mock.calls.map((c) => c[0]);
      expect(
        wasmSqlCalls.some((q) =>
          q.includes("name NOT LIKE 'sqlite\\_%' ESCAPE '\\'"),
        ),
      ).toBe(true);
      expect(
        wasmSqlCalls.some((q) => q === 'REINDEX "main"."sqlite1_custom"'),
      ).toBe(true);

      for (const [args, expectedOps] of [
        [{}, ["analyzed all"]],
        [
          { analyze: true, reindex: true },
          ["reindexed all", "analyzed all"],
        ],
        [{ analyze: false, reindex: false }, []],
        [{ table: "orders" }, ["analyzed orders"]],
        [{ table: "idx_orders_status" }, ["analyzed idx_orders_status"]],
        [{ table: null, tbl: "dot.test" }, ["analyzed dot.test"]],
        [{ table: "test_without_rowid" }, ["analyzed test_without_rowid"]],
        [{ table: "v_users" }, ["analyzed v_users"]],
        [
          { schema: "temp", reindex: true, analyze: true },
          ["reindexed temp", "analyzed temp"],
        ],
        [
          { schema: "aux_db", reindex: true, analyze: true },
          ["reindexed aux_db", "analyzed aux_db"],
        ],
        [
          { schema: "main", table: "orders", reindex: true, analyze: false },
          ["reindexed main.orders"],
        ],
      ] as const) {
        const res = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_optimize",
            arguments: args as Record<string, unknown>,
          }),
        );
        expect(res["success"]).toBe(true);
        expect(res["operations"]).toEqual(expectedOps);
      }

      for (const tc of [
        { args: { table: "nonexistent_xyz" }, code: "TABLE_NOT_FOUND" },
        { args: { table: "aux_db" }, code: "TABLE_NOT_FOUND" },
        { args: { schema: "no_such_schema" }, code: "DATABASE_NOT_FOUND" },
        { args: { table: "no_such_db.orders" }, code: "DATABASE_NOT_FOUND" },
        { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
        { args: { table: "" }, code: "VALIDATION_ERROR" },
        { args: { table: "", tbl: "orders" }, code: "VALIDATION_ERROR" },
        { args: { reindex: "true" }, code: "VALIDATION_ERROR" },
        { args: { table_name: "orders" }, code: "VALIDATION_ERROR" },
        { args: { unknownParam: true }, code: "VALIDATION_ERROR" },
      ]) {
        const errPayload = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_optimize",
            arguments: tc.args,
          }),
        );
        expect(errPayload["success"]).toBe(false);
        expect(errPayload["code"]).toBe(tc.code);
      }

      // 3. WASM Code Mode parity
      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-wasm-cm-integrity-optimize",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          integrityCheck: (...args: unknown[]) => Promise<Record<string, unknown>>;
          optimize: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };
      expect(await wasmApi.admin.integrityCheck("aux_db")).toMatchObject({
        success: true,
        integrity: "ok",
      });
      expect(
        await wasmApi.admin.integrityCheck({
          table_name: ["users"],
          max_errors: "5",
        }),
      ).toMatchObject({ success: true, integrity: "ok" });
      expect(await wasmApi.admin.optimize("aux_db", true, true)).toMatchObject({
        success: true,
        operations: ["reindexed aux_db", "analyzed aux_db"],
      });
      expect(
        await wasmApi.admin.optimize({ table: "main", schema: "orders" }),
      ).toMatchObject({
        success: true,
        operations: ["analyzed main.orders"],
      });
    } finally {
      clearToolScopes();
      await wasmClient.close().catch(() => undefined);
      await wasmServer.close().catch(() => undefined);
      await wasmAdapter.disconnect().catch(() => undefined);
    }
  });
});

describe("Integrity Check & Optimize Conflicting Aliases, Snake-Case Collisions, Positional Overrides & Native/WASM Parity", () => {
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeServer: McpServer | undefined;
  let wasmServer: McpServer | undefined;
  let nativeClient: Client | undefined;
  let wasmClient: Client | undefined;

  beforeAll(async () => {
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      await adapter.executeWriteQuery(
        "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_orders_status ON orders(status)",
      );
    }

    nativeServer = new McpServer({
      name: "conf-integrity-opt-native",
      version: "1.0.0",
    });
    applyErrorPatch(nativeServer);
    nativeAdapter.registerTools(nativeServer, ADMIN_FILTER);
    const [nClientT, nServerT] = InMemoryTransport.createLinkedPair();
    nativeClient = new Client({ name: "conf-ic-native-client", version: "1.0.0" });
    await Promise.all([
      nativeServer.connect(nServerT),
      nativeClient.connect(nClientT),
    ]);

    wasmServer = new McpServer({
      name: "conf-integrity-opt-wasm",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, ADMIN_FILTER);
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    wasmClient = new Client({ name: "conf-ic-wasm-client", version: "1.0.0" });
    await Promise.all([
      wasmServer.connect(wServerT),
      wasmClient.connect(wClientT),
    ]);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
    await nativeClient?.close().catch(() => undefined);
    await wasmClient?.close().catch(() => undefined);
    await nativeServer?.close().catch(() => undefined);
    await wasmServer?.close().catch(() => undefined);
    if (nativeAdapter?.isConnected()) {
      await nativeAdapter.disconnect();
    }
    if (wasmAdapter?.isConnected()) {
      await wasmAdapter.disconnect();
    }
  });

  it("rejects conflicting aliases in Direct MCP and Code Mode schemas while deduplicating equivalent aliases", () => {
    // Matching trimmed Direct MCP aliases deduplicate cleanly
    expect(
      IntegrityCheckValidationSchema.parse({
        tableName: "  users  ",
        tbl: "users",
        schema: "  main  ",
        db: "main",
        maxErrors: 10,
        limit: 10,
      }),
    ).toEqual({ tableName: "users", schema: "main", maxErrors: 10 });
    expect(
      OptimizeValidationSchema.parse({
        table: "  orders  ",
        tableName: "orders",
        schema: "  main  ",
        db: "main",
      }),
    ).toEqual({ table: "orders", schema: "main", reindex: false, analyze: true });

    // Matching normalized Code Mode aliases deduplicate cleanly
    expect(
      IntegrityCheckCodeModeValidationSchema.parse({
        tableName: ["users"],
        table_name: "  users  ",
        schema: new Set(["  main  "]),
        db: "main",
        maxErrors: "10",
        max_errors: [10n],
      }),
    ).toEqual({ tableName: "users", schema: "main", maxErrors: 10 });
    expect(
      OptimizeCodeModeValidationSchema.parse({
        table: ["orders"],
        table_name: "  orders  ",
        schema: new Set(["  main  "]),
        db: "main",
      }),
    ).toEqual({ table: "orders", schema: "main", reindex: false, analyze: true });

    // Direct MCP rejects literal quote mismatch that Code Mode normalizes cleanly
    expect(
      IntegrityCheckValidationSchema.safeParse({
        tableName: "users",
        tbl: '"users"',
      }).success,
    ).toBe(false);
    expect(
      OptimizeValidationSchema.safeParse({
        table: "orders",
        tableName: '"orders"',
      }).success,
    ).toBe(false);

    const directIntegrityConflicts: Record<string, unknown>[] = [
      { tableName: "users", tbl: "orders" },
      { table: "users", tbl: "orders" },
      { tableName: "users", target: '""' },
      { tableName: '""', tbl: "users" },
      { schema: "main", db: "temp" },
      { database: "main", alias: "temp" },
      { schema: "main", db: '""' },
      { maxErrors: 10, limit: 5 },
      { limit: 10, max: 5 },
      { maxErrors: 10, maxResults: 5 },
      { maxErrors: 10, maxRows: 5 },
    ];
    for (const bad of directIntegrityConflicts) {
      expect(IntegrityCheckValidationSchema.safeParse(bad).success).toBe(false);
      expect(
        IntegrityCheckCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }

    const directOptimizeConflicts: Record<string, unknown>[] = [
      { table: "orders", tableName: "users" },
      { tableName: "orders", tbl: "users" },
      { table: "orders", index: "idx_orders_status" },
      { table: "orders", tbl: '""' },
      { table: '""', tbl: "orders" },
      { schema: "main", db: "temp" },
      { database: "main", alias: "temp" },
      { schema: "main", db: '""' },
    ];
    for (const bad of directOptimizeConflicts) {
      expect(OptimizeValidationSchema.safeParse(bad).success).toBe(false);
      expect(OptimizeCodeModeValidationSchema.safeParse(bad).success).toBe(false);
    }

    // Code Mode snake_case & quoted-empty collisions reject cleanly
    for (const badCmIc of [
      { tableName: "users", table_name: "orders" },
      { table_name: "orders", tableName: "users" },
      { table: "users", table_name: "orders" },
      { maxErrors: 10, max_errors: 5 },
      { maxErrors: 10, max_results: 5 },
      { maxErrors: 10, max_rows: 5 },
      { limit: 10, max_errors: 5 },
      { tableName: '""', table: "users" },
      { tableName: "users", table_name: '""' },
    ]) {
      expect(
        IntegrityCheckCodeModeValidationSchema.safeParse(badCmIc).success,
      ).toBe(false);
    }

    for (const badCmOpt of [
      { table: "orders", table_name: "users" },
      { table_name: "users", table: "orders" },
      { tableName: "orders", table_name: "users" },
      { table: "orders", index_name: "idx_orders_status" },
      { indexName: "idx_orders_status", index_name: "orders" },
      { table: '""', tableName: "orders" },
      { table: "orders", table_name: '""' },
    ]) {
      expect(
        OptimizeCodeModeValidationSchema.safeParse(badCmOpt).success,
      ).toBe(false);
    }
  });

  it("enforces Native & WASM MCP Direct and Code Mode parity for conflicts, containers, snake_case, positional overrides, and readonly guards", async () => {
    if (!nativeClient || !wasmClient || !nativeAdapter || !wasmAdapter) {
      throw new Error("Test fixtures not initialized");
    }

    for (const client of [nativeClient, wasmClient]) {
      for (const badIc of [
        { tableName: "users", tbl: "orders" },
        { table: "users", tbl: "orders" },
        { schema: "main", db: "temp" },
        { maxErrors: 10, limit: 5 },
        { limit: 10, maxResults: 5 },
        { tableName: "users", tbl: '""' },
        { tableName: "users", tbl: '"users"' },
      ]) {
        expect(
          parseMcpText(
            await client.callTool({
              name: "sqlite_integrity_check",
              arguments: badIc,
            }),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }

      for (const badOpt of [
        { table: "orders", tableName: "users" },
        { table: "orders", index: "idx_orders_status" },
        { schema: "main", db: "temp" },
        { table: "orders", tbl: '""' },
        { table: "orders", tbl: '"orders"' },
      ]) {
        expect(
          parseMcpText(
            await client.callTool({
              name: "sqlite_optimize",
              arguments: badOpt,
            }),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }

      // Escaped embedded double-quote database names report accurate resourceName
      expect(
        parseMcpText(
          await client.callTool({
            name: "sqlite_integrity_check",
            arguments: { schema: 'a"b' },
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        details: expect.objectContaining({ resourceName: 'a"b' }),
      });
      expect(
        parseMcpText(
          await client.callTool({
            name: "sqlite_optimize",
            arguments: { schema: 'a"b' },
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        details: expect.objectContaining({ resourceName: 'a"b' }),
      });

      // Matching trimmed Direct MCP aliases succeed cleanly
      expect(
        parseMcpText(
          await client.callTool({
            name: "sqlite_integrity_check",
            arguments: {
              tableName: "  users  ",
              tbl: "users",
              schema: "  main  ",
              db: "main",
              maxErrors: 10,
              limit: 10,
            },
          }),
        ),
      ).toMatchObject({ success: true, integrity: "ok", errorCount: 0 });
      expect(
        parseMcpText(
          await client.callTool({
            name: "sqlite_optimize",
            arguments: {
              table: "  orders  ",
              tableName: "orders",
              schema: "  main  ",
              db: "main",
              reindex: true,
              analyze: false,
            },
          }),
        ),
      ).toMatchObject({
        success: true,
        operations: ["reindexed main.orders"],
      });
    }

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools, {
        timestamp: new Date(),
        requestId: "cm-ic-opt-parity",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const icFn = admin["integrityCheck"];
      const checkAliasFn = admin["check"];
      const optFn = admin["optimize"];
      if (!icFn || !checkAliasFn || !optFn) {
        throw new Error("Missing admin.integrityCheck / check / optimize");
      }

      const sparseArr: unknown[] = [];
      sparseArr[2] = "users";
      const dirtyArr = Object.assign(["users"], { extra: true });
      const dirtySet = Object.assign(new Set(["users"]), { extra: true });
      const dirtyMap = Object.assign(new Map([["tableName", "users"]]), {
        extra: true,
      });
      const protoJson = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;

      // Reject single-object snake_case collisions (both key orders), dirty containers,
      // non-plain objects, and positional+options overrides for integrityCheck & check alias
      for (const badIcArgs of [
        [{ tableName: "users", table_name: "orders" }],
        [{ table_name: "orders", tableName: "users" }],
        [{ table: "users", table_name: "orders" }],
        [{ maxErrors: 10, max_errors: 5 }],
        [{ max_errors: 5, maxErrors: 10 }],
        [{ maxErrors: 10, max_results: 5 }],
        [{ maxErrors: 10, max_rows: 5 }],
        ["users", { tableName: "orders" }],
        ["users", { tbl: "orders" }],
        ["users", { table_name: "orders" }],
        [{ tableName: "users" }, "orders"],
        ["main", "users", { tableName: "orders" }],
        ["main", { schema: "temp" }],
        ["main", "users", { db: "temp" }],
        [10, { maxErrors: 5 }],
        [10, { limit: 5 }],
        [10, { max_errors: 5 }],
        [10, { maxErrors: "" }],
        [10, 5],
        ["main", "users", 10, "extra"],
        [["users", { tableName: "orders" }]],
        [sparseArr],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [new Map<unknown, unknown>([[123, "users"]])],
        [new Error("boom")],
        [new URL("https://example.com")],
        [Object.create({ tableName: "users" })],
        [{ [Symbol("s")]: 1 }],
        [protoJson],
        [{ tableName: "users", constructor: "polluted" }],
      ]) {
        expect(await icFn(...badIcArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
        expect(await checkAliasFn(...badIcArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      for (const badOptArgs of [
        [{ tableName: "orders", table_name: "users" }],
        [{ table_name: "users", tableName: "orders" }],
        [{ table: "orders", table_name: "users" }],
        [{ indexName: "idx_orders_status", index_name: "orders" }],
        ["orders", { table: "users" }],
        ["orders", { table_name: "users" }],
        [{ table: "orders" }, "users"],
        ["main", "orders", { table: "users" }],
        ["main", { db: "temp" }],
        ["orders", true, { reindex: false }],
        ["orders", true, false, { analyze: true }],
        [true, { reindex: "" }],
        ["orders", true, false, "main", "extra"],
        ["orders", true, false, true],
        [["orders", { table: "users" }]],
        [sparseArr],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [new Error("boom")],
        [Object.create({ table: "orders" })],
        [{ [Symbol("s")]: 1 }],
        [protoJson],
        [{ table: "orders", constructor: "polluted" }],
      ]) {
        expect(await optFn(...badOptArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      // Matching Code Mode containers, positional+options, and alias calls succeed cleanly
      expect(await icFn([])).toMatchObject({ success: true, integrity: "ok" });
      expect(await icFn(["users", 5])).toMatchObject({
        success: true,
        integrity: "ok",
      });
      expect(await icFn(new Set(["users", 5]))).toMatchObject({
        success: true,
        integrity: "ok",
      });
      expect(await icFn(new Map([["tableName", "users"]]))).toMatchObject({
        success: true,
        integrity: "ok",
      });
      expect(
        await checkAliasFn("main", "users", {
          db: "main",
          table_name: "users",
          max_errors: "5",
        }),
      ).toMatchObject({ success: true, integrity: "ok" });

      expect(await optFn([])).toMatchObject({
        success: true,
        operations: ["analyzed all"],
      });
      expect(await optFn(["orders", true, false])).toMatchObject({
        success: true,
        operations: ["reindexed orders"],
      });
      expect(await optFn(new Set(["orders", true, false]))).toMatchObject({
        success: true,
        operations: ["reindexed orders"],
      });
      expect(await optFn("orders", undefined, false)).toMatchObject({
        success: true,
        operations: [],
      });
      expect(
        await optFn("main", "orders", true, {
          db: "main",
          table_name: "orders",
          analyze: false,
        }),
      ).toMatchObject({
        success: true,
        operations: ["reindexed main.orders"],
      });

      // Readonly guards allow integrityCheck (readOnlyHint: true) and block optimize
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roAdmin = roBindings["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      expect(await roAdmin["integrityCheck"]?.("users")).toMatchObject({
        success: true,
        integrity: "ok",
      });
      expect(
        await roAdmin["optimize"]?.("orders", { table: "users" }),
      ).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }
  });
});
