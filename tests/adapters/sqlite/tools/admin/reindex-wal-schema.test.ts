/**
 * SQLite Admin Tools — Reindex & WAL Dual-Schema, Hardening, and MCP Transport Tests
 *
 * Covers:
 * - Pure .strict() ZodObject registration schemas (ReindexSchema, WalSchema)
 * - JSON Schema & MCP tools/list metadata preservation (no top-level z.preprocess / .default)
 * - ReindexValidationSchema & WalValidationSchema input coercion, aliases, tuple forms, and hardening
 * - End-to-end McpServer + InMemoryTransport + applyErrorPatch on NativeSqliteAdapter & WASM createTestAdapter()
 * - Code Mode api.admin.reindex / api.admin.wal and wrapReadonlyGuards parity
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  ReindexPostPreprocessSchema,
  ReindexSchema,
  ReindexValidationSchema,
  WalPostPreprocessSchema,
  WalSchema,
  WalValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  target = "test_orders";
  action = "status";
}

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  return {};
}

function getSchemaProps(
  jsonSchema: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const props = jsonSchema["properties"];
  if (!isRecord(props)) {
    return {};
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(props)) {
    if (isRecord(v)) {
      out[k] = v;
    }
  }
  return out;
}

describe("Dual-Schema Registration Metadata (ReindexSchema & WalSchema)", () => {
  it("keeps ReindexSchema and WalSchema as pure top-level strict ZodObjects", () => {
    expect(ReindexSchema).toBeInstanceOf(z.ZodObject);
    expect(ReindexPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(WalSchema).toBeInstanceOf(z.ZodObject);
    expect(WalPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
  });

  it("emits non-empty properties, descriptions, enums, additionalProperties=false, and no default lock-in in z.toJSONSchema", () => {
    const reindexJson = z.toJSONSchema(ReindexSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(reindexJson["additionalProperties"]).toBe(false);
    expect(reindexJson["required"]).toBeUndefined();
    const reindexProps = getSchemaProps(reindexJson);
    expect(Object.keys(reindexProps).sort()).toEqual(
      [
        "alias",
        "collation",
        "database",
        "db",
        "index",
        "indexName",
        "name",
        "schema",
        "table",
        "tableName",
        "target",
        "tbl",
      ].sort(),
    );
    for (const [key, prop] of Object.entries(reindexProps)) {
      expect(prop["type"], `ReindexSchema.${key} type`).toBe("string");
      expect(
        typeof prop["description"] === "string" &&
          prop["description"].length > 0,
        `ReindexSchema.${key} description`,
      ).toBe(true);
    }

    const walJson = z.toJSONSchema(WalSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(walJson["additionalProperties"]).toBe(false);
    expect(walJson["required"]).toBeUndefined();
    const walProps = getSchemaProps(walJson);
    expect(Object.keys(walProps).sort()).toEqual(
      [
        "action",
        "alias",
        "checkpointMode",
        "database",
        "db",
        "mode",
        "operation",
        "schema",
      ].sort(),
    );
    for (const schKey of ["schema", "database", "alias", "db"]) {
      expect(walProps[schKey]?.["type"]).toBe("string");
      expect(walProps[schKey]?.["description"]).toBeTruthy();
    }
    for (const actKey of ["action", "operation"]) {
      expect(walProps[actKey]?.["type"]).toBe("string");
      expect(walProps[actKey]?.["enum"]).toEqual([
        "status",
        "enable",
        "disable",
        "checkpoint",
      ]);
      expect(walProps[actKey]?.["description"]).toBeTruthy();
    }
    for (const modeKey of ["checkpointMode", "mode"]) {
      expect(walProps[modeKey]?.["type"]).toBe("string");
      expect(walProps[modeKey]?.["enum"]).toEqual([
        "PASSIVE",
        "FULL",
        "RESTART",
        "TRUNCATE",
      ]);
      expect(walProps[modeKey]?.["default"]).toBeUndefined();
      expect(walProps[modeKey]?.["description"]).toBeTruthy();
    }
  });
});

describe("ReindexValidationSchema & WalValidationSchema Hardening", () => {
  it("handles ReindexValidationSchema valid inputs, aliases, Maps, Sets, and 2-tuples", () => {
    expect(ReindexValidationSchema.parse(undefined)).toEqual({});
    expect(ReindexValidationSchema.parse({})).toEqual({});
    expect(
      ReindexValidationSchema.parse({ target: null, schema: null }),
    ).toEqual({});
    expect(
      ReindexValidationSchema.parse({ table: "orders", db: "main" }),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexValidationSchema.parse({
        target: "",
        table: "orders",
        schema: "  ",
        alias: "main",
      }),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexValidationSchema.parse(
        new Map([
          ["indexName", "idx_orders"],
          ["database", "main"],
        ]),
      ),
    ).toEqual({ target: "idx_orders", schema: "main" });
    expect(
      ReindexValidationSchema.parse(new Set(["orders", "main"])),
    ).toEqual({ target: "orders", schema: "main" });
    expect(ReindexValidationSchema.parse(["main", "orders"])).toEqual({
      schema: "main",
      target: "orders",
    });
    expect(ReindexValidationSchema.parse(["att", "att.orders"])).toEqual({
      schema: "att",
      target: "att.orders",
    });
    expect(
      ReindexValidationSchema.parse(["orders", { schema: "main" }]),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexValidationSchema.parse(["main", { table: "orders" }]),
    ).toEqual({ schema: "main", target: "orders" });
  });

  it("rejects non-plain, null/primitive, dirty container, Symbol, __proto__, and oversized inputs on ReindexValidationSchema", () => {
    const withOwnProto = Object.defineProperty({}, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const jsonProto = JSON.parse(
      '{"target":"orders","__proto__":{"polluted":true}}',
    ) as unknown;
    const nestedJsonProto = JSON.parse(
      '{"schema":"main","__proto__":{"polluted":true}}',
    ) as unknown;
    const dirtyArray = Object.assign(["orders"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["target", "orders"]]), {
      extra: 1,
    });

    const invalidInputs: unknown[] = [
      null,
      "orders",
      123,
      true,
      1n,
      Symbol("x"),
      new Date(),
      /regex/,
      new Error("err"),
      new URL("https://example.com"),
      new CustomBox(),
      Object.create({ target: "orders" }),
      { target: "orders", [Symbol("s")]: 1 },
      { [Symbol("s")]: 1 },
      withOwnProto,
      jsonProto,
      dirtyArray,
      dirtySet,
      dirtyMap,
      new Map([[123 as unknown as string, "orders"]]),
      new Map([["__proto__", {}]]),
      ["a", "b", "c"],
      new Set(["a", "b", "c"]),
      [new Date()],
      ["orders", new Date()],
      ["orders", nestedJsonProto],
      [{ target: "orders" }, "main"],
      { target: "" },
      { target: Object.assign(["orders"], { extra: 1 }) },
      { target: { nested: 1 } },
      { schema: new Date() },
      { unknownParam: true },
    ];

    for (const bad of invalidInputs) {
      expect(
        ReindexValidationSchema.safeParse(bad).success,
        `Expected ReindexValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
    }
  });

  it("handles WalValidationSchema valid inputs, aliases, Maps, Sets, and 2/3-tuples", () => {
    expect(WalValidationSchema.parse({ action: "  STATUS  " })).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalValidationSchema.parse({
        operation: "checkpoint",
        mode: "full",
        db: "main",
      }),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalValidationSchema.parse({
        action: null,
        operation: "status",
        checkpointMode: null,
        schema: null,
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalValidationSchema.parse(
        new Map([
          ["action", "checkpoint"],
          ["checkpoint_mode", "truncate"],
          ["alias", "main"],
        ]),
      ),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "TRUNCATE",
      schema: "main",
    });
    expect(
      WalValidationSchema.parse(new Set(["checkpoint", "restart", "main"])),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "RESTART",
      schema: "main",
    });
    expect(WalValidationSchema.parse(["FULL", "checkpoint", "main"])).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(WalValidationSchema.parse(["main", "checkpoint", "FULL"])).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalValidationSchema.parse(["checkpoint", { schema: "main", mode: "FULL" }]),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
  });

  it("rejects non-plain, null/undefined/primitive, dirty container, Symbol, __proto__, and oversized inputs on WalValidationSchema", () => {
    const withOwnProto = Object.defineProperty({}, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const jsonProto = JSON.parse(
      '{"action":"status","__proto__":{"polluted":true}}',
    ) as unknown;
    const nestedJsonProto = JSON.parse('{"__proto__":{"x":1}}') as unknown;
    const dirtyArray = Object.assign(["status"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["status"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["action", "status"]]), {
      extra: 1,
    });

    const invalidInputs: unknown[] = [
      undefined,
      null,
      {},
      [],
      new Set(),
      new Map(),
      "status",
      123,
      true,
      Symbol("s"),
      new Date(),
      /regex/,
      new Error("err"),
      new URL("https://example.com"),
      new CustomBox(),
      Object.create({ action: "status" }),
      { action: "status", [Symbol("s")]: 1 },
      { [Symbol("s")]: 1 },
      withOwnProto,
      jsonProto,
      dirtyArray,
      dirtySet,
      dirtyMap,
      new Map([[123 as unknown as string, "status"]]),
      new Map([["__proto__", {}]]),
      ["status", "main", "PASSIVE", "extra"],
      new Set(["checkpoint", "FULL", "main", "extra"]),
      ["status", "main", "PASSIVE"],
      ["checkpoint", { schema: "main" }, "PASSIVE"],
      [new Date()],
      ["status", new Date()],
      ["checkpoint", "FULL", new Date()],
      ["checkpoint", "FULL", nestedJsonProto],
      [{ action: "status" }, "main"],
      { action: null },
      { action: "invalid" },
      { action: { nested: 1 } },
      { action: Object.assign(["status"], { extra: 1 }) },
      { action: "checkpoint", checkpointMode: "INVALID" },
      {
        action: "checkpoint",
        checkpointMode: Object.assign(["FULL"], { extra: 1 }),
      },
      { action: "status", schema: "" },
      { action: "status", unknownParam: true },
    ];

    for (const bad of invalidInputs) {
      expect(
        WalValidationSchema.safeParse(bad).success,
        `Expected WalValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
    }
  });
});

describe("MCP Transport End-to-End (NativeSqliteAdapter — sqlite_reindex & sqlite_wal)", () => {
  let tmpDir: string;
  let dbPath: string;
  let adapter: NativeSqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (!client) {
      throw new Error("MCP client not initialized");
    }
    return extractToolPayload(await client.callTool({ name, arguments: args }));
  };

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-reindex-wal-"));
    dbPath = path.join(tmpDir, "test.db");
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });

    await adapter.executeWriteQuery(
      "CREATE TABLE test_orders (id INTEGER PRIMARY KEY, order_date TEXT COLLATE NOCASE)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_date ON test_orders(order_date)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO test_orders VALUES (1, '2026-01-01')",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, v TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW test_view AS SELECT id FROM test_orders",
    );
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS mem_aux");
    await adapter.rawQuery(
      "CREATE TABLE mem_aux.aux_tbl (id INTEGER PRIMARY KEY)",
    );

    mcpServer = new McpServer({ name: "test-admin-part13", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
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
    await client?.close();
    await mcpServer?.close();
    if (adapter?.isConnected()) {
      await adapter.disconnect();
    }
    client = undefined;
    mcpServer = undefined;
    adapter = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exposes strict tools/list schemas with all parameters, descriptions, and enums", async () => {
    if (!client) throw new Error("MCP client not initialized");
    const listed = await client.listTools();
    const reindexTool = listed.tools.find((t) => t.name === "sqlite_reindex");
    const walTool = listed.tools.find((t) => t.name === "sqlite_wal");

    expect(reindexTool).toBeDefined();
    expect(reindexTool?.inputSchema.additionalProperties).toBe(false);
    expect(reindexTool?.inputSchema.required).toBeUndefined();
    expect(
      Object.keys(reindexTool?.inputSchema.properties ?? {}).length,
    ).toBeGreaterThanOrEqual(12);

    expect(walTool).toBeDefined();
    expect(walTool?.inputSchema.additionalProperties).toBe(false);
    expect(walTool?.inputSchema.required).toBeUndefined();
    const walProps = walTool?.inputSchema.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    expect(walProps?.["action"]?.["enum"]).toEqual([
      "status",
      "enable",
      "disable",
      "checkpoint",
    ]);
    expect(walProps?.["checkpointMode"]?.["enum"]).toEqual([
      "PASSIVE",
      "FULL",
      "RESTART",
      "TRUNCATE",
    ]);
    expect(walProps?.["checkpointMode"]?.["default"]).toBeUndefined();
  });

  it("executes sqlite_reindex happy paths and structured errors over MCP", async () => {
    expect(await callMcp("sqlite_reindex", {})).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(
      await callMcp("sqlite_reindex", { target: "test_orders" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "test_orders"' });
    expect(
      await callMcp("sqlite_reindex", { target: "idx_orders_date" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "idx_orders_date"' });
    expect(
      await callMcp("sqlite_reindex", { target: "dot.test" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "dot.test"' });
    expect(
      await callMcp("sqlite_reindex", { target: "test_without_rowid" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "test_view" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "sqlite_master" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "test_orders", schema: "main" }),
    ).toMatchObject({
      success: true,
      sql: 'REINDEX "main"."test_orders"',
    });
    expect(
      await callMcp("sqlite_reindex", { collation: "NOCASE" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "NOCASE"' });
    expect(
      await callMcp("sqlite_reindex", { target: null, schema: null }),
    ).toMatchObject({ success: true, sql: "REINDEX" });
    expect(
      await callMcp("sqlite_reindex", { target: "", table: "test_orders" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "test_orders"' });

    // Structured handler errors (including recoverable: false on empty target)
    expect(await callMcp("sqlite_reindex", { target: "" })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(await callMcp("sqlite_reindex", { schema: "main" })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", { target: "nonexistent_table" }),
    ).toMatchObject({
      success: false,
      code: "RESOURCE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceName: "nonexistent_table",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: "nonexistent_db",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceName: "nonexistent_db",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: "a'b",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: "a'b",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: '""',
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      suggestion: expect.stringMatching(/schema/i),
    });
    expect(
      await callMcp("sqlite_reindex", { target: "main." }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", { unknownParam: true }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  });

  it("executes sqlite_wal happy paths, aliases, lifecycle transitions, and structured errors over MCP", async () => {
    expect(
      await callMcp("sqlite_wal", { action: "status" }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: "  STATUS  ",
        database: '"main"',
      }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: null,
        operation: "status",
        db: "main",
      }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "temp" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "mem_aux" }),
    ).toMatchObject({ success: true, journalMode: "memory" });

    expect(
      await callMcp("sqlite_wal", { action: "checkpoint" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: "FULL",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        mode: "truncate",
        alias: "main",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: null,
        schema: null,
      }),
    ).toMatchObject({ success: true });

    // Transition WAL -> DELETE -> WAL
    expect(
      await callMcp("sqlite_wal", { action: "disable" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        schema: "main",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", { action: "checkpoint" }),
    ).toMatchObject({
      success: true,
      message: expect.stringMatching(/skipped/i),
    });
    expect(
      await callMcp("sqlite_wal", { action: "enable" }),
    ).toMatchObject({ success: true, journalMode: "wal" });

    // Error paths
    expect(
      await callMcp("sqlite_wal", { action: "enable", schema: "mem_aux" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: "missing_db",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      details: expect.objectContaining({
        resourceName: "missing_db",
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: "a'b",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: "a'b",
      }),
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: '""' }),
    ).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
      suggestion: expect.stringMatching(/schema/i),
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "main." }),
    ).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });
    // Missing required action now reaches WalValidationSchema and returns recoverable: false
    expect(await callMcp("sqlite_wal", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(await callMcp("sqlite_wal", { action: null })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(
      await callMcp("sqlite_wal", { action: "invalid_action" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", unknownParam: true }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  });

  it("hardens wal handler fallback against dirty Maps and prototype-inherited objects while preserving attached-DB positional fallback", async () => {
    if (!adapter) throw new Error("Adapter not initialized");
    const tools = adapter.getToolDefinitions();
    const walTool = tools.find((t) => t.name === "sqlite_wal");
    expect(walTool).toBeDefined();
    if (!walTool) return;

    const ctx = { timestamp: new Date(), requestId: "req-1" };

    // Valid Code Mode positional mode -> attached DB fallback
    const attResult = await walTool.handler(
      { action: "checkpoint", mode: "mem_aux" },
      ctx,
    );
    expect(attResult).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/mem_aux.*memory/i),
    });

    // Dirty Map must not pass via Object.fromEntries stripping
    const dirtyMap = Object.assign(
      new Map([
        ["action", "status"],
        ["schema", "main"],
      ]),
      { extra: 1 },
    );
    expect(await walTool.handler(dirtyMap, ctx)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });

    // Prototype-inherited object must not pass
    const inherited = Object.create({ action: "status" }) as unknown;
    expect(await walTool.handler(inherited, ctx)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });

    // Dirty mode array must not rewrite into schema
    const dirtyModeArr = Object.assign(["mem_aux"], { extra: 1 });
    expect(
      await walTool.handler(
        { action: "checkpoint", mode: dirtyModeArr },
        ctx,
      ),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });
  });

  it("supports Code Mode api.admin.reindex/wal and enforces wrapReadonlyGuards", async () => {
    if (!adapter) throw new Error("Adapter not initialized");
    const allTools = adapter.getToolDefinitions();
    const context = { timestamp: new Date(), requestId: "cm-test" };
    const api = createSqliteApi(allTools, context);

    expect(await api.admin.reindex()).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(await api.admin.reindex("test_orders")).toMatchObject({
      success: true,
      sql: 'REINDEX "test_orders"',
    });
    expect(await api.admin.reindex(null)).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(await api.admin.wal("status")).toMatchObject({
      success: true,
      journalMode: "wal",
    });

    const bindings = api.createSandboxBindings();
    wrapReadonlyGuards(api, allTools, bindings, adapter);
    const adminApi = bindings["admin"] as {
      reindex: (...args: unknown[]) => Promise<unknown>;
      wal: (...args: unknown[]) => Promise<unknown>;
    };

    expect(await adminApi.wal("status")).toMatchObject({
      success: true,
      journalMode: "wal",
    });
    expect(await adminApi.wal("enable")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.wal("disable")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.wal("checkpoint")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.reindex("test_orders")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
  });
});

describe("MCP Transport End-to-End (WASM SqliteAdapter — sqlite_reindex & sqlite_wal)", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (!client) {
      throw new Error("WASM MCP client not initialized");
    }
    return extractToolPayload(await client.callTool({ name, arguments: args }));
  };

  beforeEach(async () => {
    adapter = new SqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE wasm_items (id INTEGER PRIMARY KEY, label TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wasm_label ON wasm_items(label)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wasm_items VALUES (1, 'alpha')",
    );

    mcpServer = new McpServer({ name: "test-wasm-part13", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-wasm-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client?.close();
    await mcpServer?.close();
    await adapter?.disconnect();
    client = undefined;
    mcpServer = undefined;
    adapter = undefined;
  });

  it("handles sqlite_reindex and sqlite_wal cleanly on WASM :memory: over MCP", async () => {
    if (!client) throw new Error("WASM MCP client not initialized");
    const listed = await client.listTools();
    const reindexTool = listed.tools.find((t) => t.name === "sqlite_reindex");
    const walTool = listed.tools.find((t) => t.name === "sqlite_wal");
    expect(reindexTool?.inputSchema.additionalProperties).toBe(false);
    expect(reindexTool?.inputSchema.required).toBeUndefined();
    expect(walTool?.inputSchema.additionalProperties).toBe(false);
    expect(walTool?.inputSchema.required).toBeUndefined();
    expect(
      await callMcp("sqlite_reindex", { target: "wasm_items" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "wasm_items"' });
    expect(
      await callMcp("sqlite_reindex", { schema: "main" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    expect(
      await callMcp("sqlite_wal", { action: "status" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "enable" }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: "PASSIVE",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", { action: "disable" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "enable", schema: "temp" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(await callMcp("sqlite_wal", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "wasm_items",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
  });
});
