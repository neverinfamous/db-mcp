/**
 * Dual-Schema Registration, MCP Wire Contract & Handler Tests for
 * `sqlite_index_stats` and `sqlite_pragma_database_list`.
 *
 * Verifies:
 * 1. Registration schemas are top-level `.strict()` `ZodObject`s so `McpServer`
 *    `tools/list` preserves full JSON Schema property types, descriptions, and
 *    `additionalProperties: false`.
 * 2. Registration + Validation schema separation prevents default clobbering on
 *    `null` fields, preserves `includeSystemIndexes` / `includeSystem` inversion
 *    and blank-alias resolution, and rejects non-plain objects, dirty
 *    containers, Symbol/`__proto__`, and blank boolean/table strings cleanly.
 * 3. `McpServer` + `Client` + `InMemoryTransport` end-to-end coverage across
 *    happy paths, edge cases (WITHOUT ROWID, expression/partial/unique/dot
 *    tables, temp & attached `:memory:` schemas), and structured domain errors.
 * 4. Code Mode API parity for `admin.indexStats` and `admin.pragmaDatabaseList`.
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
  IndexStatsCodeModeValidationSchema,
  IndexStatsSchema,
  IndexStatsValidationSchema,
  PragmaDatabaseListSchema,
  PragmaDatabaseListValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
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
  table = "orders";
  excludeSystemIndexes = false;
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

describe("Index Stats & Pragma Database List Dual-Schema + MCP Wire Contract", () => {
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
      "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, status TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE UNIQUE INDEX idx_users_email_partial ON users(email) WHERE status = 'active'",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER, status TEXT, total REAL, order_date TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status_date ON orders(status, order_date)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_expr ON orders(LOWER(status))",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE INDEX idx_spatial_ref_sys_mock ON orders(user_id)",
    );
    await currentAdapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, val TEXT)',
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE empty_tbl (id INTEGER PRIMARY KEY, note TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_notes (id INTEGER PRIMARY KEY, note TEXT)",
    );

    const attachTool = currentAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    if (attachTool === undefined) {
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
      "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, code TEXT)",
    );
    await currentAdapter.executeWriteQuery(
      "CREATE UNIQUE INDEX aux_db.idx_aux_code ON aux_items(code)",
    );

    const currentServer = new McpServer({
      name: "test-index-stats-db-list",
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

  it("exposes top-level strict ZodObjects in tools/list with full properties and descriptions", async () => {
    expect(IndexStatsSchema._zod.def.type).toBe("object");
    expect(PragmaDatabaseListSchema._zod.def.type).toBe("object");

    expect(IndexStatsSchema.parse({})).toEqual({});
    expect(PragmaDatabaseListSchema.parse({})).toEqual({});

    const directIndexStatsJson = z.toJSONSchema(IndexStatsSchema, {
      io: "input",
    });
    expect(directIndexStatsJson.additionalProperties).toBe(false);
    expect(directIndexStatsJson.required).toBeUndefined();

    const directDbListJson = z.toJSONSchema(PragmaDatabaseListSchema, {
      io: "input",
    });
    expect(directDbListJson.additionalProperties).toBe(false);
    expect(directDbListJson.properties).toEqual({});
    expect(directDbListJson.required).toBeUndefined();

    const { tools } = await getClient().listTools();
    const indexStatsTool = tools.find((t) => t.name === "sqlite_index_stats");
    const dbListTool = tools.find(
      (t) => t.name === "sqlite_pragma_database_list",
    );

    expect(indexStatsTool).toBeDefined();
    expect(dbListTool).toBeDefined();

    const indexStatsProps = indexStatsTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(indexStatsProps)).toEqual(
      expect.arrayContaining([
        "table",
        "tableName",
        "tbl",
        "target",
        "name",
        "schema",
        "database",
        "db",
        "alias",
        "excludeSystemIndexes",
        "excludeSystem",
        "includeSystemIndexes",
        "includeSystem",
      ]),
    );
    expect(indexStatsProps["table"]?.["type"]).toBe("string");
    expect(indexStatsProps["schema"]?.["type"]).toBe("string");
    expect(indexStatsProps["excludeSystemIndexes"]?.["type"]).toBe("boolean");
    expect(indexStatsProps["includeSystemIndexes"]?.["type"]).toBe("boolean");
    expect(
      typeof indexStatsProps["excludeSystemIndexes"]?.["description"],
    ).toBe("string");
    expect(typeof indexStatsProps["table"]?.["description"]).toBe("string");
    expect(indexStatsTool?.inputSchema.additionalProperties).toBe(false);

    expect(dbListTool?.inputSchema.properties).toEqual({});
    expect(dbListTool?.inputSchema.additionalProperties).toBe(false);
  });

  it("maintains pre-parse -> validation idempotency and preserves aliases over null defaults", () => {
    expect(IndexStatsValidationSchema.parse(IndexStatsSchema.parse({}))).toEqual(
      { excludeSystemIndexes: true },
    );
    expect(
      IndexStatsValidationSchema.parse(
        IndexStatsSchema.parse({
          excludeSystemIndexes: null,
          includeSystemIndexes: true,
        }),
      ),
    ).toEqual({ excludeSystemIndexes: false });
    expect(
      IndexStatsValidationSchema.parse(
        IndexStatsSchema.parse({
          excludeSystemIndexes: null,
          excludeSystem: false,
        }),
      ),
    ).toEqual({ excludeSystemIndexes: false });
    expect(
      IndexStatsValidationSchema.parse({
        table: "orders",
        tbl: "",
      }),
    ).toEqual({ table: "orders", excludeSystemIndexes: true });
    expect(
      IndexStatsValidationSchema.safeParse({
        tableName: "orders",
        tbl: "",
      }).success,
    ).toBe(false);
    expect(
      IndexStatsValidationSchema.safeParse({
        tbl: "",
        tableName: "orders",
      }).success,
    ).toBe(false);
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        table: "",
        tableName: "orders",
        includeSystem: "yes",
      }),
    ).toEqual({ table: "orders", excludeSystemIndexes: false });
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        table_name: "users",
        exclude_system_indexes: 0n,
      }),
    ).toEqual({ table: "users", excludeSystemIndexes: false });
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        table: ["orders"],
        excludeSystemIndexes: new Set(["false"]),
      }),
    ).toEqual({ table: "orders", excludeSystemIndexes: false });

    expect(
      PragmaDatabaseListValidationSchema.parse(
        PragmaDatabaseListSchema.parse({}),
      ),
    ).toEqual({});
    expect(PragmaDatabaseListValidationSchema.parse(undefined)).toEqual({});
  });

  it("rejects non-plain objects, dirty containers, Symbol/__proto__/constructor/prototype, cycles, and invalid scalars without leaking 'received symbol'", async () => {
    const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const inheritedObj = Object.create({ table: "orders" }) as unknown;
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
    const cyclicObj: Record<string, unknown> = { table: "orders" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);
    const nonEnumCtorArray = ["orders"];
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
    sparseTableArray[2] = "orders";
    const sparseBoolArray: unknown[] = [];
    sparseBoolArray[2] = false;

    const nonPlainContainers: unknown[] = [
      null,
      42,
      "orders",
      true,
      Symbol("bad"),
      () => ({}),
      42n,
      [],
      sparseTableArray,
      new Set(["orders"]),
      new Map([["table", "orders"]]),
      new Date(),
      /orders/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      new CustomBox(),
      inheritedObj,
      { [Symbol("extra")]: "x" },
      protoPayload,
      { table: "orders", constructor: "polluted" },
      { table: "orders", prototype: "polluted" },
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      { unknownKey: "abc" },
    ];

    const indexStatsTool = getAdapter()
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_index_stats");
    const dbListTool = getAdapter()
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_database_list");
    expect(indexStatsTool).toBeDefined();
    expect(dbListTool).toBeDefined();

    const directCtx = {
      timestamp: new Date(),
      requestId: "dirty-guard-test",
    };
    const cmCtx = {
      timestamp: new Date(),
      requestId: "cm-dirty-guard-test",
      isCodeMode: true,
    };

    for (const bad of nonPlainContainers) {
      const idxParsed = IndexStatsValidationSchema.safeParse(bad);
      expect(idxParsed.success).toBe(false);
      if (!idxParsed.success) {
        expect(idxParsed.error.message).not.toMatch(/received symbol/i);
      }

      const dbParsed = PragmaDatabaseListValidationSchema.safeParse(bad);
      expect(dbParsed.success).toBe(false);
      if (!dbParsed.success) {
        expect(dbParsed.error.message).not.toMatch(/received symbol/i);
      }

      const cmIdxParsed = IndexStatsCodeModeValidationSchema.safeParse(bad);
      expect(cmIdxParsed.success).toBe(false);
      if (!cmIdxParsed.success) {
        expect(cmIdxParsed.error.message).not.toMatch(/received symbol/i);
      }

      const idxRes = (await indexStatsTool?.handler(
        bad,
        directCtx as never,
      )) as Record<string, unknown>;
      expect(idxRes["success"]).toBe(false);
      expect(idxRes["code"]).toBe("VALIDATION_ERROR");
      expect(idxRes["category"]).toBe("validation");
      expect(idxRes["recoverable"]).toBe(false);
      expect(String(idxRes["error"] ?? "")).not.toMatch(/received symbol/i);

      const dbRes = (await dbListTool?.handler(
        bad,
        directCtx as never,
      )) as Record<string, unknown>;
      expect(dbRes["success"]).toBe(false);
      expect(dbRes["code"]).toBe("VALIDATION_ERROR");
      expect(dbRes["category"]).toBe("validation");
      expect(dbRes["recoverable"]).toBe(false);
      expect(String(dbRes["error"] ?? "")).not.toMatch(/received symbol/i);

      const cmIdxRes = (await indexStatsTool?.handler(
        bad,
        cmCtx as never,
      )) as Record<string, unknown>;
      expect(cmIdxRes["success"]).toBe(false);
      expect(cmIdxRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmIdxRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const invalidIndexStatsFields: unknown[] = [
      { table: "" },
      { tableName: "   " },
      { schema: "" },
      { excludeSystemIndexes: "" },
      { excludeSystemIndexes: "   " },
      { excludeSystemIndexes: '""' },
      { excludeSystemIndexes: "invalid" },
      { excludeSystemIndexes: 2 },
      { excludeSystemIndexes: Symbol("bad") },
      { excludeSystemIndexes: () => false },
      { excludeSystemIndexes: 0n },
      { excludeSystemIndexes: new Date() },
      { excludeSystemIndexes: sparseBoolArray },
      { excludeSystemIndexes: { nested: false } },
      { includeSystemIndexes: "" },
      { includeSystemIndexes: "invalid" },
      { includeSystemIndexes: Symbol("bad") },
      { includeSystemIndexes: new Date() },
      { excludeSystemIndexes: Object.assign([true], { extra: true }) },
      { table: Object.assign(["orders"], { extra: true }) },
      { table: Object.assign(new Set(["orders"]), { extra: true }) },
      { table: sparseTableArray },
      { table: nonEnumCtorArray },
      { table: nonEnumCtorSet },
      { table: cyclicArray },
      { table: cyclicSet },
      { table: new Date() },
      { table: new Int32Array([1]) },
      { table: Symbol("bad") },
      { table: () => "orders" },
      { table: { nested: "orders" } },
      { schema: { nested: "main" } },
    ];

    for (const bad of invalidIndexStatsFields) {
      const parsed = IndexStatsValidationSchema.safeParse(bad);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const res = (await indexStatsTool?.handler(
        bad,
        directCtx as never,
      )) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const invalidCodeModeIndexStatsFields: unknown[] = [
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
      { excludeSystemIndexes: sparseBoolArray },
      { excludeSystemIndexes: new Date() },
      { excludeSystemIndexes: { nested: false } },
      { excludeSystemIndexes: Symbol("bad") },
      { excludeSystemIndexes: () => false },
      { excludeSystemIndexes: [cyclicArray] },
      { includeSystemIndexes: [true, false] },
      { includeSystemIndexes: new Date() },
      { includeSystemIndexes: Symbol("bad") },
      { includeSystemIndexes: [cyclicArray] },
    ];

    for (const badCm of invalidCodeModeIndexStatsFields) {
      const parsed = IndexStatsCodeModeValidationSchema.safeParse(badCm);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
      const res = (await indexStatsTool?.handler(
        badCm,
        cmCtx as never,
      )) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }
  });

  it("executes sqlite_pragma_database_list and sqlite_index_stats via MCP transport", async () => {
    const dbListRes = parseMcpText(
      await getClient().callTool({
        name: "sqlite_pragma_database_list",
        arguments: {},
      }),
    );
    expect(dbListRes["success"]).toBe(true);
    const databases = dbListRes["databases"] as Array<{
      seq: number;
      name: string;
      file: string;
    }>;
    expect(databases.map((d) => d.name)).toEqual(["main", "temp", "aux_db"]);

    const dbListErr = parseMcpText(
      await getClient().callTool({
        name: "sqlite_pragma_database_list",
        arguments: { unknownKey: "abc" },
      }),
    );
    expect(dbListErr["success"]).toBe(false);
    expect(dbListErr["code"]).toBe("VALIDATION_ERROR");

    // Default excludes system/autoindex/SpatiaLite mock index
    const defaultStats = parseMcpText(
      await getClient().callTool({
        name: "sqlite_index_stats",
        arguments: {},
      }),
    );
    expect(defaultStats["success"]).toBe(true);
    const defaultIndexes = defaultStats["indexes"] as Array<{
      name: string;
      table: string;
      unique: boolean;
      partial: boolean;
      columns: Array<{ name: string; seqno: number }>;
    }>;
    const defaultNames = defaultIndexes.map((i) => i.name);
    expect(defaultNames).toContain("idx_users_email_partial");
    expect(defaultNames).toContain("idx_orders_status");
    expect(defaultNames).toContain("idx_orders_status_date");
    expect(defaultNames).toContain("idx_orders_expr");
    expect(defaultNames).not.toContain("idx_spatial_ref_sys_mock");
    expect(defaultNames).not.toContain(
      "sqlite_autoindex_test_without_rowid_1",
    );

    const exprIdx = defaultIndexes.find((i) => i.name === "idx_orders_expr");
    expect(exprIdx?.columns[0]?.name).toBe("<expression>");
    const partialIdx = defaultIndexes.find(
      (i) => i.name === "idx_users_email_partial",
    );
    expect(partialIdx?.unique).toBe(true);
    expect(partialIdx?.partial).toBe(true);

    // includeSystemIndexes / includeSystem / excludeSystemIndexes: false / null overrides
    for (const args of [
      { table: "test_without_rowid", excludeSystemIndexes: false },
      { table: "test_without_rowid", includeSystemIndexes: true },
      { table: "test_without_rowid", includeSystem: true },
      {
        table: "test_without_rowid",
        excludeSystemIndexes: null,
        includeSystemIndexes: true,
      },
    ]) {
      const wrStats = parseMcpText(
        await getClient().callTool({
          name: "sqlite_index_stats",
          arguments: args,
        }),
      );
      expect(wrStats["success"]).toBe(true);
      const wrIndexes = wrStats["indexes"] as Array<{ name: string }>;
      expect(wrIndexes.map((i) => i.name)).toContain(
        "sqlite_autoindex_test_without_rowid_1",
      );
    }

    // Qualified, alias, empty, temp, dot-in-name, and attached DB lookup forms
    for (const [args, expectedCount] of [
      [{ table: "main.orders" }, 3],
      [{ tableName: "orders", schema: "main" }, 3],
      [{ target: "ORDERS", database: "main" }, 3],
      [{ table: "dot.test" }, 0],
      [{ table: "empty_tbl" }, 0],
      [{ schema: "temp" }, 0],
      [{ schema: "aux_db" }, 1],
      [{ schema: "aux_db", table: "aux_items" }, 1],
    ] as const) {
      const payload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_index_stats",
          arguments: args as Record<string, unknown>,
        }),
      );
      expect(payload["success"]).toBe(true);
      const rows = payload["indexes"] as Array<{ name: string }>;
      expect(rows).toHaveLength(expectedCount);
    }

    // Null optional fields do not fail
    const nullArgsRes = parseMcpText(
      await getClient().callTool({
        name: "sqlite_index_stats",
        arguments: {
          table: null,
          schema: null,
          excludeSystemIndexes: null,
        },
      }),
    );
    expect(nullArgsRes["success"]).toBe(true);
    expect(
      (nullArgsRes["indexes"] as Array<{ name: string }>).length,
    ).toBeGreaterThanOrEqual(4);

    // Negative / error paths
    const errorCases: Array<{ args: Record<string, unknown>; code: string }> = [
      { args: { table: "nonexistent_table_xyz" }, code: "TABLE_NOT_FOUND" },
      { args: { table: "aux_db" }, code: "TABLE_NOT_FOUND" },
      { args: { table: '"main.orders"' }, code: "TABLE_NOT_FOUND" },
      { args: { table: '"no_such_db.orders"' }, code: "TABLE_NOT_FOUND" },
      { args: { table: "no_such_db.orders" }, code: "DATABASE_NOT_FOUND" },
      { args: { table: '"no_such_db"."orders"' }, code: "DATABASE_NOT_FOUND" },
      {
        args: { table: "aux_db", schema: "aux_items" },
        code: "DATABASE_NOT_FOUND",
      },
      { args: { table: "main", schema: "orders" }, code: "DATABASE_NOT_FOUND" },
      {
        args: { table: "orders'; DROP TABLE orders;--" },
        code: "TABLE_NOT_FOUND",
      },
      { args: { schema: "temp", table: "orders" }, code: "TABLE_NOT_FOUND" },
      { args: { schema: "nonexistent_schema_xyz" }, code: "DATABASE_NOT_FOUND" },
      { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
      { args: { table: "main." }, code: "INVALID_IDENTIFIER" },
      { args: { table: "" }, code: "VALIDATION_ERROR" },
      { args: { table: "", tableName: "orders" }, code: "VALIDATION_ERROR" },
      { args: { tableName: "" }, code: "VALIDATION_ERROR" },
      { args: { table_name: "orders" }, code: "VALIDATION_ERROR" },
      { args: { exclude_system_indexes: false }, code: "VALIDATION_ERROR" },
      { args: { excludeSystemIndexes: "false" }, code: "VALIDATION_ERROR" },
      { args: { excludeSystemIndexes: "invalid" }, code: "VALIDATION_ERROR" },
      { args: { excludeSystemIndexes: "" }, code: "VALIDATION_ERROR" },
      {
        args: { excludeSystemIndexes: true, includeSystemIndexes: "invalid" },
        code: "VALIDATION_ERROR",
      },
      { args: { unknownKey: "abc" }, code: "VALIDATION_ERROR" },
    ];

    for (const tc of errorCases) {
      const errPayload = parseMcpText(
        await getClient().callTool({
          name: "sqlite_index_stats",
          arguments: tc.args,
        }),
      );
      expect(errPayload["success"]).toBe(false);
      expect(errPayload["code"]).toBe(tc.code);
    }

    const missingDbPrefixErr = parseMcpText(
      await getClient().callTool({
        name: "sqlite_index_stats",
        arguments: { table: "no_such_db.orders" },
      }),
    );
    expect(missingDbPrefixErr["details"]).toMatchObject({
      resourceType: "database",
      resourceName: "no_such_db",
    });
  });

  it("avoids false WASM path notes in native mode and handles lowercase WITHOUT ROWID under case_sensitive_like", async () => {
    const currentAdapter = getAdapter();
    await currentAdapter.executeWriteQuery(
      "CREATE TABLE lower_wr (k TEXT PRIMARY KEY, v INT) without rowid",
    );
    await currentAdapter.executeQuery("PRAGMA case_sensitive_like = ON");
    try {
      const wrRes = parseMcpText(
        await getClient().callTool({
          name: "sqlite_index_stats",
          arguments: { excludeSystemIndexes: false },
        }),
      );
      expect(wrRes["success"]).toBe(true);
      expect(
        (wrRes["indexes"] as Array<{ name: string }>).map((i) => i.name),
      ).toContain("sqlite_autoindex_lower_wr_1");
    } finally {
      await currentAdapter.executeQuery("PRAGMA case_sensitive_like = OFF");
    }

    const dbListTool = currentAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_pragma_database_list");
    expect(dbListTool).toBeDefined();

    const pathSpy = vi
      .spyOn(currentAdapter, "getConfiguredPath")
      .mockReturnValue("./data/test.db");
    const nativeSpy = vi
      .spyOn(currentAdapter, "isNativeBackend")
      .mockReturnValue(true);
    const execSpy = vi
      .spyOn(currentAdapter, "executeQuery")
      .mockResolvedValue({
        rows: [{ seq: 0, name: "main", file: "C:\\abs\\data\\test.db" }],
      });

    const nativeRelRes = (await dbListTool?.handler(
      {},
      { scopes: ["read"], timestamp: new Date(), requestId: "nat-rel" } as never,
    )) as { success: boolean; note?: string };
    expect(nativeRelRes.success).toBe(true);
    expect(nativeRelRes.note).toBeUndefined();

    nativeSpy.mockReturnValue(false);
    execSpy.mockResolvedValue({
      rows: [{ seq: 0, name: "main", file: "" }],
    });
    const wasmFileRes = (await dbListTool?.handler(
      {},
      { scopes: ["read"], timestamp: new Date(), requestId: "wasm-file" } as never,
    )) as { success: boolean; note?: string };
    expect(wasmFileRes.success).toBe(true);
    expect(wasmFileRes.note).toContain("WASM virtual filesystem paths");

    execSpy.mockRestore();
    nativeSpy.mockRestore();
    pathSpy.mockRestore();
  });

  it("preserves Code Mode API parity for indexStats and pragmaDatabaseList", async () => {
    const api = createSqliteApi(getAdapter().getToolDefinitions());

    const dbList = (await api.admin.pragmaDatabaseList()) as Record<
      string,
      unknown
    >;
    expect(dbList["success"]).toBe(true);
    expect(
      (dbList["databases"] as Array<{ name: string }>).map((d) => d.name),
    ).toEqual(["main", "temp", "aux_db"]);

    const dbListBad = (await api.admin.pragmaDatabaseList({
      unknownKey: "abc",
    } as never)) as Record<string, unknown>;
    expect(dbListBad["success"]).toBe(false);
    expect(dbListBad["code"]).toBe("VALIDATION_ERROR");

    const statsDefault = (await api.admin.indexStats()) as Record<
      string,
      unknown
    >;
    expect(statsDefault["success"]).toBe(true);

    const statsPositional = (await api.admin.indexStats(
      "orders",
    )) as Record<string, unknown>;
    expect(statsPositional["success"]).toBe(true);
    expect(
      (statsPositional["indexes"] as Array<{ table: string }>).every(
        (i) => i.table === "orders",
      ),
    ).toBe(true);

    const statsInclude = (await api.admin.indexStats({
      table: "test_without_rowid",
      includeSystemIndexes: true,
    } as never)) as Record<string, unknown>;
    expect(statsInclude["success"]).toBe(true);
    expect(
      (statsInclude["indexes"] as Array<{ name: string }>).map((i) => i.name),
    ).toContain("sqlite_autoindex_test_without_rowid_1");

    const statsBlankBool = (await api.admin.indexStats({
      excludeSystemIndexes: "",
    } as never)) as Record<string, unknown>;
    expect(statsBlankBool["success"]).toBe(false);
    expect(statsBlankBool["code"]).toBe("VALIDATION_ERROR");

    // Code Mode retains attached-DB, swapped, outer-quoted, snake_case, container, and coercion heuristics
    expect(await api.admin.indexStats("aux_db")).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ schema: "aux_db", name: "idx_aux_code" })],
    });
    expect(
      await api.admin.indexStats({ table: "aux_db", schema: "aux_items" }),
    ).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ schema: "aux_db", table: "aux_items" })],
    });
    expect(
      await api.admin.indexStats({ table: '"main.orders"' }),
    ).toMatchObject({
      success: true,
      indexes: expect.arrayContaining([
        expect.objectContaining({ table: "orders" }),
      ]),
    });
    expect(
      await api.admin.indexStats({
        table_name: new Set(["test_without_rowid"]),
        include_system_indexes: "yes",
      } as never),
    ).toMatchObject({
      success: true,
      indexes: expect.arrayContaining([
        expect.objectContaining({ name: "sqlite_autoindex_test_without_rowid_1" }),
      ]),
    });
  });

  it("gates Code Mode heuristics behind context.isCodeMode === true on Direct MCP", () => {
    const formatCase = (obj: unknown): string =>
      JSON.stringify(obj, (_k, v: unknown) =>
        typeof v === "bigint" ? `${v.toString()}n` : v,
      );

    for (const badDirect of [
      { table: ["orders"] },
      { schema: new Set(["main"]) },
      { excludeSystemIndexes: [false] },
      { excludeSystemIndexes: "false" },
      { excludeSystemIndexes: "yes" },
      { excludeSystemIndexes: 0 },
      { excludeSystemIndexes: 0n },
      { includeSystemIndexes: "true" },
      { includeSystemIndexes: 1 },
      { includeSystem: "yes" },
      { excludeSystem: 0 },
      { excludeSystemIndexes: true, includeSystemIndexes: "invalid" },
      { table_name: "orders" },
      { exclude_system: false },
      { exclude_system_indexes: false },
      { include_system_indexes: true },
      { include_system: true },
    ]) {
      expect(
        IndexStatsSchema.safeParse(badDirect).success,
        formatCase(badDirect),
      ).toBe(false);
      expect(
        IndexStatsValidationSchema.safeParse(badDirect).success,
        formatCase(badDirect),
      ).toBe(false);
    }

    for (const blankDirect of [
      { table: "", tbl: "orders" },
      { schema: "", db: "main" },
    ]) {
      expect(
        IndexStatsValidationSchema.safeParse(blankDirect).success,
        formatCase(blankDirect),
      ).toBe(false);
    }

    expect(
      IndexStatsCodeModeValidationSchema.parse({
        table_name: new Set(["orders"]),
        include_system: "yes",
      }),
    ).toEqual({ table: "orders", excludeSystemIndexes: false });
  });

  it("verifies full WASM (SqliteAdapter) McpServer + InMemoryTransport and Code Mode parity", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT UNIQUE, status TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE UNIQUE INDEX idx_users_email_partial ON users(email) WHERE status = 'active'",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, order_date TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_expr ON orders(LOWER(status))",
    );
    await wasmAdapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, val TEXT)',
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_notes (id INTEGER PRIMARY KEY, note TEXT)",
    );

    const wasmAttach = wasmAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    expect(wasmAttach).toBeDefined();
    const attachRes = (await wasmAttach?.handler(
      { filepath: ":memory:", alias: "aux_db" },
      {
        scopes: ["read", "write", "admin"],
        timestamp: new Date(),
        requestId: "wasm-attach",
      } as never,
    )) as { success?: boolean; error?: string };
    expect(attachRes.success).toBe(true);

    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, code TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE UNIQUE INDEX aux_db.idx_aux_code ON aux_items(code)",
    );

    const wasmServer = new McpServer({
      name: "test-wasm-index-stats-db-list",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, ADMIN_FILTER);

    const wasmClient = new Client({
      name: "test-wasm-client",
      version: "1.0.0",
    });
    const [wasmClientTransport, wasmServerTransport] =
      InMemoryTransport.createLinkedPair();

    try {
      await Promise.all([
        wasmServer.connect(wasmServerTransport),
        wasmClient.connect(wasmClientTransport),
      ]);

      // 1. sqlite_pragma_database_list WASM parity
      const dbListRes = parseMcpText(
        await wasmClient.callTool({
          name: "sqlite_pragma_database_list",
          arguments: {},
        }),
      );
      expect(dbListRes["success"]).toBe(true);
      expect(
        (dbListRes["databases"] as Array<{ name: string }>).map((d) => d.name),
      ).toEqual(["main", "temp", "aux_db"]);
      expect(dbListRes["configuredPath"]).toBe(":memory:");
      expect(String(dbListRes["note"] ?? "")).toContain(
        "WASM virtual filesystem paths",
      );

      const dbListBad = parseMcpText(
        await wasmClient.callTool({
          name: "sqlite_pragma_database_list",
          arguments: { unknownKey: "abc" },
        }),
      );
      expect(dbListBad["success"]).toBe(false);
      expect(dbListBad["code"]).toBe("VALIDATION_ERROR");

      // 2. sqlite_index_stats WASM parity
      const defaultStats = parseMcpText(
        await wasmClient.callTool({
          name: "sqlite_index_stats",
          arguments: {},
        }),
      );
      expect(defaultStats["success"]).toBe(true);
      const defaultIndexes = defaultStats["indexes"] as Array<{
        name: string;
        unique: boolean;
        partial: boolean;
        columns: Array<{ name: string }>;
      }>;
      expect(defaultIndexes.map((i) => i.name)).toEqual(
        expect.arrayContaining([
          "idx_users_email_partial",
          "idx_orders_status",
          "idx_orders_expr",
          "idx_aux_code",
        ]),
      );
      expect(defaultIndexes.map((i) => i.name)).not.toContain(
        "sqlite_autoindex_test_without_rowid_1",
      );
      expect(
        defaultIndexes.find((i) => i.name === "idx_orders_expr")?.columns[0]
          ?.name,
      ).toBe("<expression>");
      expect(
        defaultIndexes.find((i) => i.name === "idx_users_email_partial"),
      ).toMatchObject({ unique: true, partial: true });

      for (const args of [
        { table: "test_without_rowid", excludeSystemIndexes: false },
        { table: "test_without_rowid", includeSystemIndexes: true },
        { table: "test_without_rowid", includeSystem: true },
        {
          table: "test_without_rowid",
          excludeSystemIndexes: null,
          includeSystemIndexes: true,
        },
      ]) {
        const wrStats = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_index_stats",
            arguments: args,
          }),
        );
        expect(wrStats["success"]).toBe(true);
        expect(
          (wrStats["indexes"] as Array<{ name: string }>).map((i) => i.name),
        ).toContain("sqlite_autoindex_test_without_rowid_1");
      }

      for (const [args, expectedCount] of [
        [{ table: "main.orders" }, 2],
        [{ table: "dot.test" }, 0],
        [{ schema: "temp" }, 0],
        [{ schema: "aux_db" }, 1],
        [{ schema: "aux_db", table: "aux_items" }, 1],
      ] as const) {
        const res = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_index_stats",
            arguments: args as Record<string, unknown>,
          }),
        );
        expect(res["success"]).toBe(true);
        expect(res["indexes"] as Array<unknown>).toHaveLength(expectedCount);
      }

      for (const tc of [
        { args: { table: "nonexistent_xyz" }, code: "TABLE_NOT_FOUND" },
        { args: { table: "aux_db" }, code: "TABLE_NOT_FOUND" },
        { args: { table: '"main.orders"' }, code: "TABLE_NOT_FOUND" },
        { args: { table: "no_such_db.orders" }, code: "DATABASE_NOT_FOUND" },
        { args: { schema: "no_such_schema" }, code: "DATABASE_NOT_FOUND" },
        { args: { schema: "main." }, code: "INVALID_IDENTIFIER" },
        { args: { table: "" }, code: "VALIDATION_ERROR" },
        { args: { excludeSystemIndexes: "false" }, code: "VALIDATION_ERROR" },
        { args: { table_name: "orders" }, code: "VALIDATION_ERROR" },
        { args: { unknownKey: "abc" }, code: "VALIDATION_ERROR" },
      ]) {
        const errPayload = parseMcpText(
          await wasmClient.callTool({
            name: "sqlite_index_stats",
            arguments: tc.args,
          }),
        );
        expect(errPayload["success"]).toBe(false);
        expect(errPayload["code"]).toBe(tc.code);
      }

      // 3. WASM Code Mode parity
      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-wasm-cm-idx-dblist",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          pragmaDatabaseList: (...args: unknown[]) => Promise<Record<string, unknown>>;
          indexStats: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };

      expect(await wasmApi.admin.pragmaDatabaseList()).toMatchObject({
        success: true,
      });
      expect(await wasmApi.admin.pragmaDatabaseList(null)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.admin.indexStats("aux_db")).toMatchObject({
        success: true,
        indexes: [
          expect.objectContaining({ schema: "aux_db", name: "idx_aux_code" }),
        ],
      });
      expect(
        await wasmApi.admin.indexStats({
          table_name: new Set(["test_without_rowid"]),
          include_system_indexes: "yes",
        }),
      ).toMatchObject({
        success: true,
        indexes: expect.arrayContaining([
          expect.objectContaining({
            name: "sqlite_autoindex_test_without_rowid_1",
          }),
        ]),
      });
    } finally {
      clearToolScopes();
      await wasmClient.close().catch(() => undefined);
      await wasmServer.close().catch(() => undefined);
      await wasmAdapter.disconnect().catch(() => undefined);
    }
  });
});

describe("Index Stats & Pragma Database List Conflicting Aliases, Snake-Case Collisions, Positional Overrides & Native/WASM Parity", () => {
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

    for (const currentAdapter of [nativeAdapter, wasmAdapter]) {
      await currentAdapter.executeWriteQuery(
        "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)",
      );
      await currentAdapter.executeWriteQuery(
        "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
      );
      await currentAdapter.executeWriteQuery(
        "CREATE INDEX idx_orders_status ON orders(status)",
      );
      await currentAdapter.executeWriteQuery(
        "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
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
          requestId: "parity-attach",
        } as never,
      )) as { success?: boolean; error?: string };
      if (attachRes.success !== true) {
        throw new Error(
          `Failed to attach aux_db: ${attachRes.error ?? "unknown"}`,
        );
      }
      await currentAdapter.executeWriteQuery(
        "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, code TEXT)",
      );
      await currentAdapter.executeWriteQuery(
        "CREATE UNIQUE INDEX aux_db.idx_aux_code ON aux_items(code)",
      );
    }

    nativeServer = new McpServer({
      name: "conf-idx-dblist-native",
      version: "1.0.0",
    });
    applyErrorPatch(nativeServer);
    nativeAdapter.registerTools(nativeServer, ADMIN_FILTER);
    const [nClientT, nServerT] = InMemoryTransport.createLinkedPair();
    nativeClient = new Client({
      name: "conf-idx-native-client",
      version: "1.0.0",
    });
    await Promise.all([
      nativeServer.connect(nServerT),
      nativeClient.connect(nClientT),
    ]);

    wasmServer = new McpServer({
      name: "conf-idx-dblist-wasm",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, ADMIN_FILTER);
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    wasmClient = new Client({ name: "conf-idx-wasm-client", version: "1.0.0" });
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

  it("rejects conflicting aliases (table, schema, positive/inverted booleans) in Direct MCP and Code Mode schemas while deduplicating equivalent aliases", () => {
    // Matching trimmed Direct MCP aliases deduplicate cleanly
    expect(
      IndexStatsValidationSchema.parse({
        table: "  orders  ",
        tableName: "orders",
        schema: "  main  ",
        db: "main",
        excludeSystemIndexes: false,
        excludeSystem: false,
        includeSystemIndexes: true,
        includeSystem: true,
      }),
    ).toEqual({
      table: "orders",
      schema: "main",
      excludeSystemIndexes: false,
    });

    // Matching normalized Code Mode aliases deduplicate cleanly
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        table: ["orders"],
        table_name: "  orders  ",
        schema: new Set(["  main  "]),
        db: "main",
        excludeSystemIndexes: "false",
        exclude_system_indexes: 0n,
        include_system: "yes",
      }),
    ).toEqual({
      table: "orders",
      schema: "main",
      excludeSystemIndexes: false,
    });

    // Top-level null boolean alias falls back cleanly in Code Mode, while wrapped nullish containers reject
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        excludeSystemIndexes: null,
        includeSystemIndexes: true,
      }),
    ).toEqual({ excludeSystemIndexes: false });
    expect(
      IndexStatsCodeModeValidationSchema.parse({
        includeSystemIndexes: null,
        includeSystem: true,
      }),
    ).toEqual({ excludeSystemIndexes: false });
    for (const wrappedNullBool of [
      { excludeSystemIndexes: [null], includeSystemIndexes: true },
      { includeSystemIndexes: [null], includeSystem: true },
      { excludeSystemIndexes: [undefined] },
      { excludeSystemIndexes: new Set([null]) },
      { includeSystemIndexes: new Set([undefined]) },
    ]) {
      expect(
        IndexStatsCodeModeValidationSchema.safeParse(wrappedNullBool).success,
      ).toBe(false);
    }

    // Direct MCP rejects literal quote mismatch
    expect(
      IndexStatsValidationSchema.safeParse({
        table: "orders",
        tbl: '"orders"',
      }).success,
    ).toBe(false);
    expect(
      IndexStatsValidationSchema.safeParse({
        schema: "main",
        db: '"main"',
      }).success,
    ).toBe(false);

    const sharedConflicts: Record<string, unknown>[] = [
      { table: "orders", tableName: "users" },
      { tableName: "orders", tbl: "users" },
      { table: "orders", target: '""' },
      { table: '""', tbl: "orders" },
      { schema: "main", db: "temp" },
      { database: "main", alias: "temp" },
      { schema: "main", db: '""' },
      { schema: '""', db: "main" },
      { excludeSystemIndexes: false, excludeSystem: true },
      { excludeSystemIndexes: false, includeSystemIndexes: false },
      { excludeSystemIndexes: true, includeSystemIndexes: true },
      { excludeSystemIndexes: false, includeSystem: false },
      { includeSystemIndexes: true, includeSystem: false },
      { excludeSystem: false, includeSystem: false },
      { excludeSystemIndexes: true, includeSystemIndexes: "invalid" },
      { includeSystemIndexes: "invalid", includeSystem: true },
    ];
    for (const bad of sharedConflicts) {
      expect(IndexStatsValidationSchema.safeParse(bad).success).toBe(false);
      expect(IndexStatsCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    const codeModeSnakeAndBlankCollisions: Record<string, unknown>[] = [
      { table: "orders", table_name: "users" },
      { table_name: "users", table: "orders" },
      { tableName: "orders", table_name: "users" },
      { table_name: "users", tableName: "orders" },
      { tableName: '""', table_name: "orders" },
      { table_name: "orders", tableName: '""' },
      { excludeSystemIndexes: false, exclude_system_indexes: true },
      { exclude_system_indexes: true, excludeSystemIndexes: false },
      { excludeSystemIndexes: false, exclude_system: "yes" },
      { exclude_system: "yes", excludeSystemIndexes: false },
      { excludeSystemIndexes: false, include_system_indexes: "no" },
      { include_system_indexes: "no", excludeSystemIndexes: false },
      { includeSystemIndexes: "yes", include_system_indexes: "no" },
      { include_system_indexes: "no", includeSystemIndexes: "yes" },
      { includeSystem: "yes", include_system: "no" },
      { include_system: "no", includeSystem: "yes" },
      { excludeSystemIndexes: false, exclude_system_indexes: "" },
      { exclude_system_indexes: "", excludeSystemIndexes: false },
      { excludeSystemIndexes: "", exclude_system_indexes: false },
      { excludeSystemIndexes: false, exclude_system_indexes: '""' },
      { excludeSystemIndexes: true, include_system: "" },
    ];
    for (const badCm of codeModeSnakeAndBlankCollisions) {
      expect(IndexStatsCodeModeValidationSchema.safeParse(badCm).success).toBe(
        false,
      );
    }
  });

  it("enforces Native & WASM MCP Direct and Code Mode parity for conflicts, containers, snake_case, positional overrides, and readonly guards", async () => {
    if (!nativeClient || !wasmClient || !nativeAdapter || !wasmAdapter) {
      throw new Error("Test fixtures not initialized");
    }

    for (const client of [nativeClient, wasmClient]) {
      for (const badIdx of [
        { table: "orders", tableName: "users" },
        { tableName: "orders", tbl: "users" },
        { schema: "main", db: "temp" },
        { table: "orders", tbl: '""' },
        { table: "orders", tbl: '"orders"' },
        { excludeSystemIndexes: false, includeSystemIndexes: false },
        { excludeSystemIndexes: true, includeSystemIndexes: true },
        { excludeSystemIndexes: false, excludeSystem: true },
        { includeSystemIndexes: true, includeSystem: false },
      ]) {
        expect(
          parseMcpText(
            await client.callTool({
              name: "sqlite_index_stats",
              arguments: badIdx,
            }),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }

      expect(
        parseMcpText(
          await client.callTool({
            name: "sqlite_index_stats",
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
            name: "sqlite_index_stats",
            arguments: {
              table: "  orders  ",
              tableName: "orders",
              schema: "  main  ",
              db: "main",
              excludeSystemIndexes: false,
              includeSystemIndexes: true,
            },
          }),
        ),
      ).toMatchObject({
        success: true,
        indexes: [expect.objectContaining({ name: "idx_orders_status" })],
      });
    }

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools, {
        timestamp: new Date(),
        requestId: "cm-idx-dblist-parity",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const idxFn = admin["indexStats"];
      const dbListFn = admin["pragmaDatabaseList"];
      const dbListAliasFn = admin["databaseList"];
      if (!idxFn || !dbListFn || !dbListAliasFn) {
        throw new Error(
          "Missing admin.indexStats / pragmaDatabaseList / databaseList",
        );
      }

      const sparseArr: unknown[] = [];
      sparseArr[2] = "orders";
      const dirtyArr = Object.assign(["orders"], { extra: true });
      const dirtySet = Object.assign(new Set(["orders"]), { extra: true });
      const dirtyMap = Object.assign(new Map([["table", "orders"]]), {
        extra: true,
      });
      const nonEnumCtorArray = ["orders"];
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
      const nonEnumCtorMap = new Map([["table", "orders"]]);
      Object.defineProperty(nonEnumCtorMap, "constructor", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
      const nonEnumProto = {};
      Object.defineProperty(nonEnumProto, "__proto__", {
        value: { polluted: true },
        enumerable: false,
        configurable: true,
        writable: true,
      });
      const nonEnumCtorObj = {};
      Object.defineProperty(nonEnumCtorObj, "constructor", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
      const nonEnumPrototypeObj = {};
      Object.defineProperty(nonEnumPrototypeObj, "prototype", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
      const protoJson = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
      const cyclicObj: Record<string, unknown> = {};
      cyclicObj["self"] = cyclicObj;

      for (const badIdxArgs of [
        [{ table: "orders", table_name: "users" }],
        [{ table_name: "users", table: "orders" }],
        [{ tableName: "orders", table_name: "users" }],
        [{ table_name: "users", tableName: "orders" }],
        [{ tableName: '""', table_name: "orders" }],
        [{ table_name: "orders", tableName: '""' }],
        [{ excludeSystemIndexes: false, exclude_system_indexes: true }],
        [{ exclude_system_indexes: true, excludeSystemIndexes: false }],
        [{ excludeSystemIndexes: false, includeSystemIndexes: false }],
        [{ excludeSystemIndexes: false, include_system_indexes: "no" }],
        [{ includeSystemIndexes: "yes", include_system_indexes: "no" }],
        [{ excludeSystemIndexes: false, exclude_system_indexes: "" }],
        [{ excludeSystemIndexes: "", exclude_system_indexes: false }],
        ["orders", { table: "users" }],
        ["orders", { table_name: "users" }],
        ["orders", { table: '""' }],
        [{ table: "orders" }, "users"],
        ["aux_db", { table: "aux_items" }],
        ["main", "orders", { table: "users" }],
        ["main", { schema: "temp" }],
        ["main", "orders", { db: "temp" }],
        [false, { excludeSystemIndexes: true }],
        [false, { includeSystemIndexes: false }],
        [false, { exclude_system_indexes: "yes" }],
        [false, { excludeSystemIndexes: "" }],
        [false, { includeSystem: "" }],
        [false, true],
        ["main", "orders", false, "extra"],
        ["orders", "main", "extra"],
        [["orders", { table: "users" }]],
        [{ table: "orders" }, { table: "users" }],
        [sparseArr],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [nonEnumCtorArray],
        [nonEnumCtorSet],
        [nonEnumCtorMap],
        [new Map<unknown, unknown>([[123, "orders"]])],
        [new Map([["__proto__", "orders"]])],
        [new Error("boom")],
        [new URL("https://example.com")],
        [/orders/],
        [new Date()],
        [Object.create({ table: "orders" })],
        [{ [Symbol("s")]: 1 }],
        [protoJson],
        [{ table: "orders", constructor: "polluted" }],
        [nonEnumProto],
        [nonEnumCtorObj],
        [nonEnumPrototypeObj],
        [cyclicObj],
        ["orders", new Error("boom")],
        ["orders", Object.create({ schema: "main" })],
        ["orders", { [Symbol("s")]: 1 }],
      ]) {
        expect(await idxFn(...badIdxArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      for (const badDbListArgs of [
        [null],
        [42],
        ["main"],
        [true],
        [42n],
        [Symbol("bad")],
        [() => ({})],
        [[]],
        [new Set()],
        [Object.assign(new Set(), { extra: 1 })],
        [new Set([null])],
        [new Map()],
        [Object.assign(new Map(), { extra: 1 })],
        [new Map([["__proto__", 1]])],
        [new Error("boom")],
        [new URL("https://example.com")],
        [/main/],
        [new Date()],
        [Object.create({ a: 1 })],
        [{ [Symbol("s")]: 1 }],
        [protoJson],
        [nonEnumProto],
        [nonEnumCtorObj],
        [nonEnumPrototypeObj],
        [cyclicObj],
        [{ unknownKey: 1 }],
        [{}, {}],
        [undefined, undefined],
      ]) {
        expect(await dbListFn(...badDbListArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
        expect(await dbListAliasFn(...badDbListArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      // Valid Code Mode calls succeed across Native and WASM
      expect(await dbListFn()).toMatchObject({ success: true });
      expect(await dbListFn(undefined)).toMatchObject({ success: true });
      expect(await dbListFn({})).toMatchObject({ success: true });
      expect(await dbListFn(Object.create(null))).toMatchObject({
        success: true,
      });
      expect(await dbListAliasFn()).toMatchObject({ success: true });

      expect(await idxFn([])).toMatchObject({ success: true });
      expect(await idxFn(["orders"])).toMatchObject({
        success: true,
        indexes: [expect.objectContaining({ name: "idx_orders_status" })],
      });
      expect(await idxFn(["test_without_rowid", false])).toMatchObject({
        success: true,
        indexes: [
          expect.objectContaining({
            name: "sqlite_autoindex_test_without_rowid_1",
          }),
        ],
      });
      expect(
        await idxFn(new Set(["test_without_rowid", false])),
      ).toMatchObject({
        success: true,
        indexes: [
          expect.objectContaining({
            name: "sqlite_autoindex_test_without_rowid_1",
          }),
        ],
      });
      expect(await idxFn(new Map([["table", "orders"]]))).toMatchObject({
        success: true,
        indexes: [expect.objectContaining({ name: "idx_orders_status" })],
      });
      expect(await idxFn("main", { table: "orders" })).toMatchObject({
        success: true,
        indexes: [expect.objectContaining({ name: "idx_orders_status" })],
      });
      expect(await idxFn("aux_db", "aux_items")).toMatchObject({
        success: true,
        indexes: [
          expect.objectContaining({ schema: "aux_db", name: "idx_aux_code" }),
        ],
      });
      expect(
        await idxFn("main", "test_without_rowid", false, {
          db: "main",
          table_name: "test_without_rowid",
          include_system: "yes",
        }),
      ).toMatchObject({
        success: true,
        indexes: [
          expect.objectContaining({
            name: "sqlite_autoindex_test_without_rowid_1",
          }),
        ],
      });

      // Readonly guards permit readOnlyHint: true tools
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roAdmin = roBindings["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      expect(await roAdmin["indexStats"]?.("orders")).toMatchObject({
        success: true,
      });
      expect(await roAdmin["pragmaDatabaseList"]?.()).toMatchObject({
        success: true,
      });
      expect(await roAdmin["databaseList"]?.()).toMatchObject({
        success: true,
      });
    }
  });
});
