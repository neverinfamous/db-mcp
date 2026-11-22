/**
 * Core Count & Exists Dual-Schema and MCP Transport Contract Tests
 *
 * Verifies:
 * - Pure top-level `.strict()` ZodObject registration schemas (`CountSchema`, `ExistsSchema`)
 *   with complete `z.toJSONSchema(..., { io: "input" })` metadata exposure
 * - Handler validation schemas (`CountValidationSchema`, `ExistsValidationSchema`):
 *   camelCase/snake_case aliases, tuple/Set/Map containers, null/blank siblings,
 *   idempotency, and non-plain/dirty container rejection
 * - End-to-end MCP `tools/list` and `tools/call` across both `native` and `wasm` backends
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  CountCodeModeValidationSchema,
  CountDirectPostPreprocessSchema,
  CountOutputSchema,
  CountPostPreprocessSchema,
  CountSchema,
  CountValidationSchema,
  ExistsCodeModeValidationSchema,
  ExistsDirectPostPreprocessSchema,
  ExistsOutputSchema,
  ExistsPostPreprocessSchema,
  ExistsSchema,
  ExistsValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import type { ToolDefinition } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function expectNoSymbolLeak(schema: z.ZodType, payload: unknown): void {
  const parsed = schema.safeParse(payload);
  expect(parsed.success).toBe(false);
  if (!parsed.success) {
    expect(parsed.error.message).not.toMatch(/received symbol/i);
  }
}

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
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
  return {};
}

function createBackendAdapter(backend: "native" | "wasm"): SqliteAdapter {
  return backend === "native"
    ? (new NativeSqliteAdapter() as unknown as SqliteAdapter)
    : new SqliteAdapter();
}

describe("Count & Exists Dual-Schema Contract", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(CountSchema._zod.def.type).toBe("object");
    expect(ExistsSchema._zod.def.type).toBe("object");
    expect(CountDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(ExistsDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(CountPostPreprocessSchema._zod.def.type).toBe("object");
    expect(ExistsPostPreprocessSchema._zod.def.type).toBe("object");

    const expectedExistsProps = [
      "table",
      "tableName",
      "table_name",
      "name",
      "tbl",
      "schema",
      "database",
      "db",
      "alias",
      "conditions",
      "condition",
      "filter",
      "whereClause",
      "where_clause",
      "where",
    ];
    const expectedCountProps = [
      ...expectedExistsProps,
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "valueColumn",
      "value_column",
      "targetColumn",
      "target_column",
      "distinct",
    ];

    const countJson = z.toJSONSchema(CountSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(countJson.type).toBe("object");
    expect(countJson.additionalProperties).toBe(false);
    expect(countJson.required).toBeUndefined();
    const countProps = isRecord(countJson.properties) ? countJson.properties : {};
    expect(Object.keys(countProps).sort()).toEqual([...expectedCountProps].sort());
    for (const key of expectedCountProps) {
      const prop = countProps[key];
      expect(isRecord(prop) && typeof prop["description"] === "string" && prop["description"].length > 0).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }

    const existsJson = z.toJSONSchema(ExistsSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(existsJson.type).toBe("object");
    expect(existsJson.additionalProperties).toBe(false);
    expect(existsJson.required).toBeUndefined();
    const existsProps = isRecord(existsJson.properties) ? existsJson.properties : {};
    expect(Object.keys(existsProps).sort()).toEqual([...expectedExistsProps].sort());
    for (const key of expectedExistsProps) {
      const prop = existsProps[key];
      expect(isRecord(prop) && typeof prop["description"] === "string" && prop["description"].length > 0).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }
  });

  it("validates Direct MCP literally in CountValidationSchema/ExistsValidationSchema while gating Code Mode coercions behind *CodeModeValidationSchema", () => {
    const directCountInputs: readonly unknown[] = [
      {
        table_name: "orders",
        db: "aux",
        column_name: "status",
        distinct: true,
        where_clause: "WHERE total > 10",
      },
      {
        table: "orders",
        schema: "main",
        field: "1",
        distinct: false,
        filter: { status: "completed" },
      },
      {
        tbl: "orders",
        value_column: "total",
        condition: '[{"column":"total","operator":">","value":0}]',
      },
      {
        table: "orders",
        tableName: "   ",
        col: null,
        where: { status: "pending" },
      },
      {
        table: "orders",
        conditions: [{ column: "created_at", operator: ">", value: new Date("2026-01-01T00:00:00Z") }],
      },
      {
        table: "orders",
        conditions: { created_at: { operator: ">", value: new Date("2026-01-01T00:00:00Z") } },
      },
      {
        table: "orders",
        conditions: [{ column: "blob_col", operator: "=", value: Buffer.from("ab") }],
      },
    ];

    for (const raw of directCountInputs) {
      const once = CountValidationSchema.parse(raw);
      const twice = CountValidationSchema.parse(once);
      const regRoundTrip = CountSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    expect(
      CountValidationSchema.parse({
        table_name: "orders",
        alias: "aux_db",
        target_column: "status",
        distinct: true,
        where_clause: "WHERE total > 10",
      }),
    ).toEqual({
      table: "aux_db.orders",
      column: "status",
      distinct: true,
      whereClause: "total > 10",
    });

    const directExistsInputs: readonly unknown[] = [
      { tbl: "orders", database: "main", where_clause: "WHERE id > 0" },
      { name: "orders", filter: { status: "completed" } },
      { table: "scratch_tbl", schema: "temp", where: "1 = 1" },
    ];
    for (const raw of directExistsInputs) {
      const once = ExistsValidationSchema.parse(raw);
      const twice = ExistsValidationSchema.parse(once);
      const regRoundTrip = ExistsSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    // Direct MCP rejects Code Mode containers, scalar coercions, blank canonical overrides, and omitted table
    for (const cmOnlyCount of [
      { table: ["main", "orders"] },
      { table: new Set(["orders"]) },
      new Map<string, unknown>([["table", "orders"]]),
      { table: "orders", column: 1 },
      { table: "orders", column: 1n },
      { table: "orders", column: ["status"] },
      { table: "orders", distinct: "yes" },
      { table: "orders", distinct: 1 },
      { table: "orders", distinct: 0n },
      { table: "  ", name: "orders" },
      { table: "orders", schema: "", db: "temp" },
      { column: "orders.status" },
      { table: "orders", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
      { table: "orders", conditions: new Map([["id", 1]]) },
      { table: "orders", whereClause: ["id > 0"] },
    ]) {
      expect(CountValidationSchema.safeParse(cmOnlyCount).success).toBe(false);
    }
    expect(CountSchema.safeParse({ table: ["orders"] }).success).toBe(false);
    expect(CountSchema.safeParse({ table: "orders", column: 1 }).success).toBe(false);
    expect(CountSchema.safeParse({ table: "orders", distinct: "yes" }).success).toBe(false);
    expect(ExistsSchema.safeParse({ table: new Set(["orders"]) }).success).toBe(false);
    for (const cmOnlyExists of [
      { table: ["temp", "scratch_tbl"] },
      { name: new Set(["orders"]) },
      new Map<string, unknown>([["table", "orders"]]),
      { table: "  ", name: "orders" },
      { table: "orders", schema: "", db: "temp" },
      { table: "orders", whereClause: { id: 1 } },
    ]) {
      expect(ExistsValidationSchema.safeParse(cmOnlyExists).success).toBe(false);
    }

    // Code Mode schemas retain tuples, Sets, Maps, blank canonical overrides, dotted column split, and scalar coercions
    const cmCountInputs: readonly unknown[] = [
      {
        table_name: "orders",
        db: "aux",
        column_name: "status",
        distinct: "yes",
        where_clause: "WHERE total > 10",
      },
      {
        table: ["main", "orders"],
        field: 1,
        distinct: 0,
        filter: { status: "completed" },
      },
      new Map<string, unknown>([
        ["tbl", new Set(["orders"])],
        ["value_column", "total"],
        ["condition", '[{"column":"total","operator":">","value":0}]'],
      ]),
      {
        table: "  ",
        name: "orders",
        col: null,
        where: { status: "pending" },
      },
      {
        column: "orders.status",
        distinct: "off",
      },
    ];

    for (const raw of cmCountInputs) {
      const once = CountCodeModeValidationSchema.parse(raw);
      const twice = CountCodeModeValidationSchema.parse(once);
      const regRoundTrip = CountSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    const cmExistsInputs: readonly unknown[] = [
      { tbl: "orders", database: "main", where_clause: "WHERE id > 0" },
      { name: new Set(["orders"]), filter: { status: "completed" } },
      { table: ["temp", "scratch_tbl"], where: "1 = 1" },
    ];
    for (const raw of cmExistsInputs) {
      const once = ExistsCodeModeValidationSchema.parse(raw);
      const twice = ExistsCodeModeValidationSchema.parse(once);
      const regRoundTrip = ExistsSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }
  });

  it("rejects unknown keys, empty strings, non-plain objects, dirty containers, cycles, and __proto__/constructor/prototype/Symbol keys", () => {
    const dirtyArr = Object.assign(["orders"], { extra: true });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: true });
    const dirtyMap = Object.assign(new Map([["table", "orders"]]), { extra: true });
    const dirtyDate = Object.assign(new Date("2026-01-01T00:00:00Z"), {
      extra: true,
    });
    const dirtyBuf = Object.assign(Buffer.from("ab"), { extra: true });
    const dirtyAb = Object.assign(new ArrayBuffer(4), { extra: true });
    const protoObj: Record<string, unknown> = {};
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    Object.assign(protoObj, { table: "orders" });
    const nonEnumCtorObj = Object.defineProperty(
      { table: "orders" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumProtoPropObj = Object.defineProperty(
      { table: "orders" },
      "prototype",
      { value: 1, enumerable: false },
    );
    const cyclicTop: Record<string, unknown> = { table: "orders" };
    cyclicTop["self"] = cyclicTop;
    const cyclicCondVal: Record<string, unknown> = {};
    cyclicCondVal["self"] = cyclicCondVal;
    const symObj: Record<string | symbol, unknown> = {
      table: "orders",
      [Symbol("secret")]: 1,
    };
    class CustomInput {
      table = "orders";
    }

    const badCountInputs: readonly unknown[] = [
      null,
      undefined,
      "orders",
      42,
      true,
      {},
      { table: "   " },
      { table: "orders", column: "   " },
      { table: "orders", bogusParam: 123 },
      { table: "orders", constructor: 1 },
      { table: "orders", prototype: 1 },
      new Date(),
      /orders/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new DataView(new ArrayBuffer(4)),
      new ArrayBuffer(4),
      new CustomInput(),
      { table: dirtyArr },
      { table: dirtySet },
      dirtyMap,
      protoObj,
      nonEnumCtorObj,
      nonEnumProtoPropObj,
      cyclicTop,
      symObj,
      { table: "orders", conditions: new Date() },
      { table: "orders", conditions: [new Date()] },
      { table: "orders", where: /bad/ },
      { table: "orders", distinct: new Uint8Array([1]) },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }],
      },
      {
        table: "orders",
        conditions: [
          {
            column: "id",
            operator: "=",
            value: JSON.parse('{"__proto__":1}') as unknown,
          },
        ],
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: 1, constructor: 1 }],
      },
      { table: "orders", conditions: { constructor: 1 } },
      { table: "orders", conditions: { prototype: 1 } },
      { table: "orders", conditions: JSON.parse('{"__proto__":1}') as unknown },
      {
        table: "orders",
        conditions: '[{"column":"id","operator":"=","value":{"__proto__":1}}]',
      },
      {
        table: "orders",
        conditions: '[{"column":"id","operator":"=","value":{"constructor":1}}]',
      },
      { table: "orders", conditions: '{"constructor":1}' },
      {
        table: "orders",
        conditions: [
          { column: "id", operator: "=", value: new URL("https://example.com") },
        ],
      },
      {
        table: "orders",
        conditions: [
          { column: "id", operator: "=", value: new Int32Array([1, 2]) },
        ],
      },
      {
        table: "orders",
        conditions: [
          { column: "created_at", operator: ">", value: new Date("invalid") },
        ],
      },
      {
        table: "orders",
        conditions: [{ column: "created_at", operator: ">", value: dirtyDate }],
      },
      {
        table: "orders",
        conditions: [{ column: "blob_col", operator: "=", value: dirtyBuf }],
      },
      {
        table: "orders",
        conditions: [{ column: "blob_col", operator: "=", value: dirtyAb }],
      },
      {
        table: "orders",
        conditions: [
          {
            column: "doc",
            operator: "=",
            value: { nested: new Date("2026-01-01T00:00:00Z") },
          },
        ],
      },
      {
        table: "orders",
        conditions: [{ column: "doc", operator: "=", value: { n: 1n } }],
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: cyclicCondVal }],
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: Symbol("s") }],
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: () => 1 }],
      },
    ];

    const ctorOwnObj = Object.defineProperty(
      { table: "orders" },
      "constructor",
      { value: "evil", enumerable: true },
    );
    const prototypeOwnObj = Object.defineProperty(
      { table: "orders" },
      "prototype",
      { value: { polluted: true }, enumerable: true },
    );

    for (const bad of badCountInputs) {
      expectNoSymbolLeak(CountValidationSchema, bad);
      expectNoSymbolLeak(CountCodeModeValidationSchema, bad);
    }
    for (const badReg of [
      { table: "orders", bogusParam: 123 },
      { table: Symbol("bad") },
      { table: "orders", distinct: Symbol("bad") },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "orders",
        conditions: '[{"column":"id","operator":"=","value":{"__proto__":1}}]',
      },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: new Int32Array([1]) }],
      },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      expectNoSymbolLeak(CountSchema, badReg);
    }
    for (const badExistsReg of [
      { table: "orders", bogusParam: 123 },
      { table: Symbol("bad") },
      {
        table: "orders",
        conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }],
      },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      expectNoSymbolLeak(ExistsSchema, badExistsReg);
    }
    for (const badExists of [
      null,
      undefined,
      {},
      { table: "  " },
      new Date(),
      new URL("https://example.com"),
      new Int32Array([1, 2]),
      protoObj,
      nonEnumCtorObj,
      nonEnumProtoPropObj,
      cyclicTop,
      symObj,
      { table: "orders", conditions: new Date() },
      { table: "orders", where: { constructor: 1 } },
      {
        table: "orders",
        conditions: '[{"column":"id","operator":"=","value":{"constructor":1}}]',
      },
    ]) {
      expectNoSymbolLeak(ExistsValidationSchema, badExists);
      expectNoSymbolLeak(ExistsCodeModeValidationSchema, badExists);
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "Count & Exists MCP Transport E2E (%s)",
  (backend) => {
    let adapter: SqliteAdapter | undefined;
    let mcpServer: McpServer | undefined;
    let client: Client | undefined;
    let toolDefs: Map<string, ToolDefinition> = new Map();

    const callMcp = async (
      name: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      return extractToolPayload(await client.callTool({ name, arguments: args }));
    };

    beforeEach(async () => {
      adapter = createBackendAdapter(backend);
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

      await adapter.executeWriteQuery(`
        CREATE TABLE orders (
          id INTEGER PRIMARY KEY,
          status TEXT,
          total REAL
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO orders (id, status, total) VALUES
          (1, 'completed', 50.0),
          (2, 'completed', 25.0),
          (3, 'pending', 100.0),
          (4, NULL, 10.0)
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.test" (
          id INTEGER PRIMARY KEY,
          "my.col" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE kv_items (
          k TEXT PRIMARY KEY,
          v TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO kv_items (k, v) VALUES ('a', '1'), ('b', '2')`,
      );
      await adapter.executeWriteQuery(`
        CREATE VIEW completed_orders AS
          SELECT id, status, total FROM orders WHERE status = 'completed'
      `);

      toolDefs = new Map(
        adapter.getToolDefinitions().map((def) => [def.name, def]),
      );

      mcpServer = new McpServer({ name: `test-core-${backend}`, version: "1.0.0" });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "core,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["core"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      client = new Client({ name: `test-client-${backend}`, version: "1.0.0" });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);
    });

    afterEach(async () => {
      clearToolScopes();
      if (client !== undefined) {
        await client.close();
      }
      if (mcpServer !== undefined) {
        await mcpServer.close();
      }
      if (adapter !== undefined) {
        await adapter.disconnect();
      }
    });

    it("exposes complete strict MCP tools/list definitions for sqlite_count and sqlite_exists", async () => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      const listed = await client.listTools();
      const countTool = listed.tools.find((t) => t.name === "sqlite_count");
      const existsTool = listed.tools.find((t) => t.name === "sqlite_exists");

      expect(countTool?.inputSchema.additionalProperties).toBe(false);
      expect(countTool?.inputSchema.required).toBeUndefined();
      expect(Object.keys(countTool?.inputSchema.properties ?? {}).length).toBe(25);

      expect(existsTool?.inputSchema.additionalProperties).toBe(false);
      expect(existsTool?.inputSchema.required).toBeUndefined();
      expect(Object.keys(existsTool?.inputSchema.properties ?? {}).length).toBe(15);
    });

    it("executes core count/exists edge cases, NULL semantics, dotted tables, WITHOUT ROWID, views, and aliases over MCP", async () => {
      if (adapter === undefined) {
        throw new Error("SQLite test adapter not initialized");
      }
      const allCount = await callMcp("sqlite_count", { table: "orders" });
      expect(CountOutputSchema.parse(allCount)).toMatchObject({
        success: true,
        count: 4,
      });

      const nonNullCount = await callMcp("sqlite_count", {
        table: "orders",
        column: "status",
      });
      expect(CountOutputSchema.parse(nonNullCount)).toMatchObject({
        success: true,
        count: 3,
      });

      const distinctCount = await callMcp("sqlite_count", {
        table: "orders",
        column: "status",
        distinct: true,
      });
      expect(CountOutputSchema.parse(distinctCount)).toMatchObject({
        success: true,
        count: 2,
      });

      const viewCount = await callMcp("sqlite_count", {
        table_name: "completed_orders",
        column: "1",
      });
      expect(viewCount).toMatchObject({ success: true, count: 2 });

      const dottedEmpty = await callMcp("sqlite_count", {
        table: '"dot.test"',
        column: '"my.col"',
      });
      expect(dottedEmpty).toMatchObject({ success: true, count: 0 });
      expect(
        await callMcp("sqlite_exists", { table: '"dot.test"' }),
      ).toMatchObject({ success: true, exists: false });

      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" (id, "my.col") VALUES (1, 'ok')`,
      );
      expect(
        await callMcp("sqlite_exists", {
          table: '"dot.test"',
          where: { "my.col": "ok" },
        }),
      ).toMatchObject({ success: true, exists: true });

      expect(
        await callMcp("sqlite_count", {
          table: "orders",
          conditions: [{ column: "status", operator: "IS NOT", value: null }],
          whereClause: "WHERE total >= 50",
        }),
      ).toMatchObject({ success: true, count: 2 });

      expect(
        await callMcp("sqlite_count", {
          table: "orders",
          conditions: "status = 'completed'",
        }),
      ).toMatchObject({ success: true, count: 2 });

      expect(
        await callMcp("sqlite_exists", {
          tbl: "kv_items",
          where_clause: "k = 'a'",
        }),
      ).toMatchObject({ success: true, exists: true });

      expect(
        await callMcp("sqlite_count", {
          table: "orders",
          schema: "main",
          column: "orders.status",
        }),
      ).toMatchObject({ success: true, count: 3 });

      expect(
        await callMcp("sqlite_count", {
          table: "main",
          schema: "orders",
          column: "orders.status",
        }),
      ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      expect(
        await callMcp("sqlite_exists", { table: "sqlite_schema" }),
      ).toMatchObject({ success: true, exists: true });

      // Temp table and attached database schema parity over MCP
      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE temp_audit_items (id INTEGER PRIMARY KEY, tag TEXT)`,
      );
      expect(
        await callMcp("sqlite_count", {
          table: "temp_audit_items",
          schema: "temp",
        }),
      ).toMatchObject({ success: true, count: 0 });
      expect(
        await callMcp("sqlite_exists", {
          table: "temp_audit_items",
          schema: "temp",
        }),
      ).toMatchObject({ success: true, exists: false });
      await adapter.executeWriteQuery(
        `INSERT INTO temp.temp_audit_items (id, tag) VALUES (1, 't1'), (2, NULL)`,
      );
      expect(
        await callMcp("sqlite_count", {
          table: "temp_audit_items",
          schema: "temp",
          column: "tag",
        }),
      ).toMatchObject({ success: true, count: 1 });
      expect(
        await callMcp("sqlite_exists", {
          table: "temp_audit_items",
          schema: "temp",
          conditions: [{ column: "tag", operator: "IS", value: null }],
        }),
      ).toMatchObject({ success: true, exists: true });

      await adapter.rawQuery(`ATTACH DATABASE ':memory:' AS aux_db`);
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_db.aux_orders (id INTEGER PRIMARY KEY, status TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_db.aux_orders (id, status) VALUES (1, 'paid'), (2, 'paid')`,
      );
      expect(
        await callMcp("sqlite_count", {
          table: "aux_orders",
          schema: "aux_db",
          column: "status",
          distinct: true,
        }),
      ).toMatchObject({ success: true, count: 1 });
      expect(
        await callMcp("sqlite_exists", {
          table: "aux_orders",
          schema: "aux_db",
          conditions: { status: "paid" },
        }),
      ).toMatchObject({ success: true, exists: true });

      // Code Mode parity via createSqliteApi
      if (adapter === undefined) {
        throw new Error("SQLite test adapter not initialized");
      }
      const api = createSqliteApi(adapter.getToolDefinitions());
      expect(
        await api.core.count("main", "orders", "status", true),
      ).toMatchObject({ success: true, count: 2 });
      expect(
        await api.core.count({
          table: "main",
          schema: "orders",
          column: "orders.status",
        }),
      ).toMatchObject({ success: true, count: 3 });
      expect(
        await api.core.count("orders.status", "yes"),
      ).toMatchObject({ success: true, count: 2 });
      expect(
        await api.core.exists({ table: "main", whereClause: "orders" }),
      ).toMatchObject({ success: true, exists: true });
      expect(
        await api.core.exists("main", "orders", { status: "completed" }),
      ).toMatchObject({ success: true, exists: true });
    });

    it("returns structured domain/validation errors for empty/missing params, unknown keys, missing targets, rowid on WITHOUT ROWID, and unsafe SQL", async () => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      const emptyCountRes = await client.callTool({
        name: "sqlite_count",
        arguments: {},
      });
      const emptyCount = extractToolPayload(emptyCountRes);
      expect(CountOutputSchema.parse(emptyCount)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const blankTableCount = await callMcp("sqlite_count", { table: "   " });
      expect(CountOutputSchema.parse(blankTableCount)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const blankColCount = await callMcp("sqlite_count", {
        table: "orders",
        column: "   ",
      });
      expect(CountOutputSchema.parse(blankColCount)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const emptyExists = await callMcp("sqlite_exists", {});
      expect(ExistsOutputSchema.parse(emptyExists)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const strictRejected = await client.callTool({
        name: "sqlite_count",
        arguments: { table: "orders", bogusParam: 123 },
      });
      expect(strictRejected.isError).toBe(true);
      const strictPayload = extractToolPayload(strictRejected);
      expect(strictPayload).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(String(strictPayload["error"])).not.toContain("-32602");

      const dirtyJsonCondMcp = await callMcp("sqlite_count", {
        table: "orders",
        conditions: '[{"column":"id","operator":"=","value":{"constructor":1}}]',
      });
      expect(dirtyJsonCondMcp).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(JSON.stringify(dirtyJsonCondMcp)).not.toMatch(/received symbol/i);

      const dirtyAliasCondMcp = await callMcp("sqlite_count", {
        table: "orders",
        condition: { constructor: 1 },
      });
      expect(dirtyAliasCondMcp).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(String(dirtyAliasCondMcp["error"])).not.toMatch(/received symbol/i);

      const dirtyAliasWhereExistsMcp = await callMcp("sqlite_exists", {
        table: "orders",
        where: { constructor: 1 },
      });
      expect(dirtyAliasWhereExistsMcp).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(String(dirtyAliasWhereExistsMcp["error"])).not.toMatch(
        /received symbol/i,
      );

      for (const badDirect of [
        null,
        undefined,
        new Date(),
        new URL("https://example.com"),
        new Int32Array([1, 2]),
        { table: "orders", condition: new Date() },
        { table: "orders", where: /bad/ },
        { table: "orders", [Symbol("secret")]: 1 },
      ]) {
        const directCountErr = await toolDefs
          .get("sqlite_count")
          ?.handler(badDirect, {
            timestamp: new Date(),
            requestId: "req-dirty-count",
          });
        expect(directCountErr).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(directCountErr)).not.toMatch(/received symbol/i);

        const directExistsErr = await toolDefs
          .get("sqlite_exists")
          ?.handler(badDirect, {
            timestamp: new Date(),
            requestId: "req-dirty-exists",
          });
        expect(directExistsErr).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(directExistsErr)).not.toMatch(/received symbol/i);
      }

      const strictDirect = await toolDefs.get("sqlite_exists")?.handler(
        { table: "orders", bogusParam: 123 },
        { timestamp: new Date(), requestId: "req-strict" },
      );
      expect(strictDirect).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const withoutRowidErr = await callMcp("sqlite_count", {
        table: "kv_items",
        column: "rowid",
      });
      expect(withoutRowidErr).toMatchObject({
        success: false,
        code: "COLUMN_NOT_FOUND",
      });

      const missingTableErr = await callMcp("sqlite_exists", {
        table: "no_such_table",
      });
      expect(missingTableErr).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });

      const distinctStarErr = await callMcp("sqlite_count", {
        table: "orders",
        column: "*",
        distinct: true,
      });
      expect(distinctStarErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const unsafeWhereErr = await callMcp("sqlite_count", {
        table: "orders",
        whereClause: "1=1; DROP TABLE orders",
      });
      expect(unsafeWhereErr).toMatchObject({
        success: false,
        code: "UNSAFE_WHERE_CLAUSE",
      });

      const directCoercionErr = await callMcp("sqlite_count", {
        table: "orders",
        distinct: "yes",
      });
      expect(directCoercionErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const directDottedErr = await callMcp("sqlite_count", {
        table: "orders.status",
      });
      expect(directDottedErr).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });

      const directExistsWhereSwapErr = await callMcp("sqlite_exists", {
        table: "main",
        whereClause: "orders",
      });
      expect(directExistsWhereSwapErr).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });
    });
  },
);
