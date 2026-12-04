/**
 * Core Truncate & DateAdd Dual-Schema and MCP Transport Contract Tests
 *
 * Verifies:
 * - Pure top-level `.strict()` ZodObject registration schemas (`TruncateSchema`, `DateAddSchema`)
 *   with complete `z.toJSONSchema(..., { io: "input" })` metadata exposure
 * - Handler validation schemas (`TruncateValidationSchema`, `DateAddValidationSchema`):
 *   camelCase/snake_case aliases, tuple/Set/Map containers, null/blank siblings,
 *   qualified-column table inference, idempotency, and non-plain/dirty container rejection
 * - End-to-end MCP `tools/list` and `tools/call` across both `native` and `wasm` backends
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  DateAddCodeModeValidationSchema,
  DateAddDirectPostPreprocessSchema,
  DateAddPostPreprocessSchema,
  DateAddSchema,
  DateAddValidationSchema,
  DateMathOutputSchema,
  TruncateCodeModeValidationSchema,
  TruncateDirectPostPreprocessSchema,
  TruncatePostPreprocessSchema,
  TruncateSchema,
  TruncateValidationSchema,
  WriteQueryOutputSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
import type { ToolDefinition } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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

const EXPECTED_TRUNCATE_PROPS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "restartIdentity",
  "restart_identity",
  "resetIdentity",
  "reset_identity",
] as const;

const EXPECTED_DATE_ADD_PROPS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "amount",
  "unit",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "selectColumns",
  "select_columns",
  "columns",
  "returnColumns",
  "return_columns",
  "select",
  "cols",
  "fields",
  "columnNames",
  "column_names",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
] as const;

describe("Truncate & DateAdd Dual-Schema Contract", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(TruncateSchema._zod.def.type).toBe("object");
    expect(TruncateDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(TruncatePostPreprocessSchema._zod.def.type).toBe("object");
    expect(DateAddSchema._zod.def.type).toBe("object");
    expect(DateAddDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(DateAddPostPreprocessSchema._zod.def.type).toBe("object");

    const truncJson = z.toJSONSchema(TruncateSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(truncJson.type).toBe("object");
    expect(truncJson.additionalProperties).toBe(false);
    expect(truncJson.required).toBeUndefined();
    const truncProps = isRecord(truncJson.properties)
      ? truncJson.properties
      : {};
    expect(Object.keys(truncProps).sort()).toEqual(
      [...EXPECTED_TRUNCATE_PROPS].sort(),
    );
    for (const key of EXPECTED_TRUNCATE_PROPS) {
      const prop = truncProps[key];
      expect(
        isRecord(prop) &&
          typeof prop["description"] === "string" &&
          prop["description"].length > 0,
      ).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }

    const dateAddJson = z.toJSONSchema(DateAddSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(dateAddJson.type).toBe("object");
    expect(dateAddJson.additionalProperties).toBe(false);
    expect(dateAddJson.required).toBeUndefined();
    const dateAddProps = isRecord(dateAddJson.properties)
      ? dateAddJson.properties
      : {};
    expect(Object.keys(dateAddProps).sort()).toEqual(
      [...EXPECTED_DATE_ADD_PROPS].sort(),
    );
    for (const key of EXPECTED_DATE_ADD_PROPS) {
      const prop = dateAddProps[key];
      expect(
        isRecord(prop) &&
          typeof prop["description"] === "string" &&
          prop["description"].length > 0,
      ).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }

    expect(dateAddProps["unit"]).toMatchObject({
      type: "string",
      enum: ["days", "months", "years", "hours", "minutes", "seconds"],
    });
    expect(dateAddProps["limit"]).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 1000,
    });
  });

  it("validates Direct MCP literally while gating Code Mode coercions, containers, and dotted inference behind *CodeModeValidationSchema", () => {
    const directTruncateInputs: readonly unknown[] = [
      { table_name: "orders", db: "aux", reset_identity: true },
      { table: "orders", schema: "main", restartIdentity: false },
      { table: "orders", tableName: "   ", resetIdentity: null },
    ];

    for (const raw of directTruncateInputs) {
      const once = TruncateValidationSchema.parse(raw);
      const twice = TruncateValidationSchema.parse(once);
      const regRoundTrip = TruncateSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    expect(
      TruncateValidationSchema.parse({
        table_name: "dot.test",
        alias: "main",
        reset_identity: true,
      }),
    ).toEqual({
      table: '"main"."dot.test"',
      restartIdentity: true,
    });

    const directDateAddInputs: readonly unknown[] = [
      {
        table_name: "events",
        db: "main",
        column_name: "created_at",
        amount: 7,
        unit: "days",
        max_results: 10,
        select: ["id", "status"],
        where_clause: "WHERE id > 0",
      },
      {
        table: "events",
        schema: "main",
        col: "created_at",
        amount: 1.5,
        unit: "hours",
        limit: null,
        filter: { status: "active" },
        cols: ["id"],
      },
      {
        tbl: "events",
        columns: ["created_at"],
        amount: -2,
        unit: "minutes",
        condition: '[{"column":"id","operator":">","value":0}]',
      },
      {
        table: "events",
        tableName: "   ",
        field: "created_at",
        amount: -0,
        unit: "seconds",
        maxRows: 5,
        return_columns: ["id"],
        where: { id: 1 },
      },
      {
        table: "events",
        column: "created_at",
        amount: 0,
        unit: "years",
        selectColumns: [],
      },
    ];

    for (const raw of directDateAddInputs) {
      const once = DateAddValidationSchema.parse(raw);
      const twice = DateAddValidationSchema.parse(once);
      const regRoundTrip = DateAddSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    expect(
      DateAddValidationSchema.parse({
        table: "events",
        columns: ["created_at"],
        amount: -0,
        unit: "seconds",
        max_rows: 15,
        column_names: ["id"],
      }),
    ).toEqual({
      table: "events",
      column: "created_at",
      amount: 0,
      unit: "seconds",
      limit: 15,
      selectColumns: ["id"],
    });

    // Direct MCP rejects Code Mode containers, scalar coercions, unit aliases, CSV/JSON strings, blank overrides, and omitted table
    for (const cmOnlyTruncate of [
      { table: ["main", "orders"] },
      { table: new Set(["orders"]) },
      new Map<string, unknown>([["table", "orders"]]),
      { table: "orders", restartIdentity: "yes" },
      { table: "orders", resetIdentity: 1 },
      { table: "orders", restartIdentity: 0 },
      { table: "  ", name: "orders" },
      { table: "orders", schema: "", db: "main" },
    ]) {
      expect(TruncateValidationSchema.safeParse(cmOnlyTruncate).success).toBe(
        false,
      );
    }
    expect(TruncateSchema.safeParse({ table: ["orders"] }).success).toBe(false);
    expect(
      TruncateSchema.safeParse({ table: "orders", restartIdentity: "yes" })
        .success,
    ).toBe(false);

    for (const cmOnlyDateAdd of [
      { table: ["main", "events"], column: "dt", amount: 1, unit: "days" },
      { table: new Set(["events"]), column: "dt", amount: 1, unit: "days" },
      new Map<string, unknown>([
        ["table", "events"],
        ["column", "dt"],
        ["amount", 1],
        ["unit", "days"],
      ]),
      { table: "events", column: ["dt"], amount: 1, unit: "days" },
      { table: "events", column: "dt", amount: "7", unit: "days" },
      { table: "events", column: "dt", amount: 1n, unit: "days" },
      { table: "events", column: "dt", amount: 1, unit: "day" },
      { table: "events", column: "dt", amount: 1, unit: "DAYS" },
      { table: "events", column: "dt", amount: 1, unit: '"DAYS"' },
      { table: "events", column: "dt", amount: 1, unit: "days", limit: "10" },
      { table: "events", column: "dt", amount: 1, unit: "days", limit: 5n },
      {
        table: "events",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: "id, status",
      },
      {
        table: "events",
        column: "dt",
        amount: 1,
        unit: "days",
        cols: new Set(["id"]),
      },
      { table: "events", columns: "dt", amount: 1, unit: "days" },
      { col: "events.dt", amount: 1, unit: "days" },
      { table: "  ", name: "events", column: "dt", amount: 1, unit: "days" },
      {
        table: "events",
        schema: "",
        db: "main",
        column: "dt",
        amount: 1,
        unit: "days",
      },
      {
        table: "events",
        column: "  ",
        col: "dt",
        amount: 1,
        unit: "days",
      },
      {
        table: "events",
        column: "  ",
        columns: ["dt"],
        amount: 1,
        unit: "days",
      },
      {
        table: "events",
        column: "dt",
        amount: 1,
        unit: "days",
        whereClause: { id: 1 },
      },
    ]) {
      expect(DateAddValidationSchema.safeParse(cmOnlyDateAdd).success).toBe(
        false,
      );
    }
    expect(
      DateAddSchema.safeParse({
        table: "events",
        column: "dt",
        amount: "7",
        unit: "days",
      }).success,
    ).toBe(false);
    expect(
      DateAddSchema.safeParse({
        table: "events",
        column: "dt",
        amount: 1,
        unit: "day",
      }).success,
    ).toBe(false);
    expect(
      DateAddSchema.safeParse({
        table: "events",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: "id",
      }).success,
    ).toBe(false);

    // Code Mode schemas retain tuples, Sets, Maps, coercions, unit aliases, blank overrides, and qualified-column inference
    const cmTruncateInputs: readonly unknown[] = [
      { table_name: "orders", db: "aux", reset_identity: "yes" },
      { table: ["main", "orders"], restartIdentity: 0 },
      new Map<string, unknown>([
        ["tbl", new Set(["orders"])],
        ["resetIdentity", "true"],
      ]),
      { table: "  ", name: "orders", restartIdentity: null },
    ];

    for (const raw of cmTruncateInputs) {
      const once = TruncateCodeModeValidationSchema.parse(raw);
      const twice = TruncateCodeModeValidationSchema.parse(once);
      const regRoundTrip = TruncateSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    expect(
      TruncateCodeModeValidationSchema.parse({
        table_name: "dot.test",
        alias: "main",
        reset_identity: "on",
      }),
    ).toEqual({
      table: '"main"."dot.test"',
      restartIdentity: true,
    });

    const cmDateAddInputs: readonly unknown[] = [
      {
        table_name: "events",
        db: "main",
        column_name: "created_at",
        amount: "7",
        unit: "day",
        max_results: "10",
        select: "id, status",
        where_clause: "WHERE id > 0",
      },
      {
        table: ["main", "events"],
        col: "created_at",
        amount: 1.5,
        unit: "hours",
        limit: null,
        filter: { status: "active" },
        cols: new Set(["id"]),
      },
      new Map<string, unknown>([
        ["tbl", new Set(["events"])],
        ["field", "created_at"],
        ["amount", -2],
        ["unit", "mins"],
        ["condition", '[{"column":"id","operator":">","value":0}]'],
      ]),
      {
        table: "  ",
        name: "events",
        columns: ["created_at"],
        amount: 1n,
        unit: '"DAYS"',
        maxRows: 5n,
        return_columns: ["id"],
        where: { id: 1 },
      },
      {
        column: "main.events.created_at",
        amount: 0,
        unit: "seconds",
        selectColumns: [],
      },
    ];

    for (const raw of cmDateAddInputs) {
      const once = DateAddCodeModeValidationSchema.parse(raw);
      const twice = DateAddCodeModeValidationSchema.parse(once);
      const regRoundTrip = DateAddSchema.parse(once);
      expect(twice).toEqual(once);
      expect(regRoundTrip).toEqual(once);
    }

    expect(
      DateAddCodeModeValidationSchema.parse({
        col: "events.created_at",
        amount: 2,
        unit: "sec",
        max_rows: 15,
        column_names: '["id"]',
      }),
    ).toEqual({
      table: "events",
      column: "events.created_at",
      amount: 2,
      unit: "seconds",
      limit: 15,
      selectColumns: ["id"],
    });
  });

  it("rejects unknown keys, invalid bounds/units, non-plain objects, dirty containers, and __proto__/Symbol keys", () => {
    const dirtyArr = Object.assign(["orders"], { extra: true });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: true });
    const dirtyMap = Object.assign(new Map([["table", "orders"]]), {
      extra: true,
    });
    const protoObj: Record<string, unknown> = {};
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    Object.assign(protoObj, {
      table: "orders",
      column: "created_at",
      amount: 1,
      unit: "days",
    });
    const symObj: Record<string | symbol, unknown> = {
      table: "orders",
      column: "created_at",
      amount: 1,
      unit: "days",
      [Symbol("secret")]: 1,
    };
    class CustomInput {
      table = "orders";
      column = "created_at";
      amount = 1;
      unit = "days";
    }
    const cyclicTruncate: Record<string, unknown> = { table: "orders" };
    cyclicTruncate["self"] = cyclicTruncate;
    const cyclicDateAdd: Record<string, unknown> = {
      table: "orders",
      column: "created_at",
      amount: 1,
      unit: "days",
    };
    cyclicDateAdd["conditions"] = cyclicDateAdd;
    const sparseArr: unknown[] = [];
    sparseArr[1] = "id";
    const ctorOwnObj: Record<string, unknown> = {
      table: "orders",
      column: "created_at",
      amount: 1,
      unit: "days",
    };
    Object.defineProperty(ctorOwnObj, "constructor", {
      value: "evil",
      enumerable: true,
    });
    const prototypeOwnObj: Record<string, unknown> = {
      table: "orders",
      column: "created_at",
      amount: 1,
      unit: "days",
    };
    Object.defineProperty(prototypeOwnObj, "prototype", {
      value: { polluted: true },
      enumerable: true,
    });

    const badTruncateInputs: readonly unknown[] = [
      null,
      {},
      { table: "   " },
      { table: "orders", bogusParam: 123 },
      new Date(),
      /orders/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      new CustomInput(),
      { table: dirtyArr },
      { table: dirtySet },
      { table: sparseArr },
      dirtyMap,
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      symObj,
      cyclicTruncate,
      { table: "orders", restartIdentity: new Date() },
      { table: "orders", tableName: "other" },
      { table: "orders", restartIdentity: true, resetIdentity: false },
      { table: "orders", schema: "main", db: "temp" },
    ];
    for (const bad of badTruncateInputs) {
      const directRes = TruncateValidationSchema.safeParse(bad);
      const cmRes = TruncateCodeModeValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      expect(cmRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }
    for (const regBad of [
      { table: "orders", bogusParam: 123 },
      { table: Symbol("orders") },
      { table: "orders", schema: Symbol("main") },
      { table: "orders", restartIdentity: Symbol("yes") },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      const regRes = TruncateSchema.safeParse(regBad);
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const badDateAddInputs: readonly unknown[] = [
      null,
      {},
      { table: "orders", column: "dt", amount: 1 },
      { table: "orders", column: "dt", unit: "days" },
      { table: "   ", column: "dt", amount: 1, unit: "days" },
      { table: "orders", column: "   ", amount: 1, unit: "days" },
      { table: "orders", column: "dt", amount: "   ", unit: "days" },
      { table: "orders", column: "dt", amount: Infinity, unit: "days" },
      { table: "orders", column: "dt", amount: 1, unit: "weeks" },
      { table: "orders", column: "dt", amount: 1, unit: "days", limit: 0 },
      { table: "orders", column: "dt", amount: 1, unit: "days", limit: 1001 },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: ["id", "   "],
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: sparseArr,
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        bogusParam: 123,
      },
      new Date(),
      /orders/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      new CustomInput(),
      { table: dirtyArr, column: "dt", amount: 1, unit: "days" },
      { table: dirtySet, column: "dt", amount: 1, unit: "days" },
      dirtyMap,
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      symObj,
      cyclicDateAdd,
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        conditions: new Date(),
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        conditions: new URL("https://example.com"),
      },
      { table: "orders", column: "dt", amount: 1, unit: "days", where: /bad/ },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: dirtyArr,
      },
      {
        table: "orders",
        tableName: "other",
        column: "dt",
        amount: 1,
        unit: "days",
      },
      {
        table: "orders",
        column: "dt",
        col: "other_dt",
        amount: 1,
        unit: "days",
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: ["id"],
        columns: ["id", "status"],
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: ["id"],
        cols: ["other"],
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        limit: 5,
        maxResults: 10,
      },
    ];
    for (const bad of badDateAddInputs) {
      const directRes = DateAddValidationSchema.safeParse(bad);
      const cmRes = DateAddCodeModeValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      expect(cmRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }
    for (const regBad of [
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        bogusParam: 123,
      },
      { table: "orders", column: "dt", amount: "7", unit: "days" },
      { table: "orders", column: "dt", amount: 1, unit: "days", limit: "10" },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: "id",
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: dirtyArr,
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: sparseArr,
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        conditions: new Set(["id"]),
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        conditions: '{"__proto__":{}}',
      },
      { table: "orders", column: "dt", amount: Symbol("x"), unit: "days" },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        limit: Symbol("x"),
        unit: "days",
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        maxResults: Symbol("x"),
        unit: "days",
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: Symbol("x"),
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: [Symbol("x")],
      },
      {
        table: "orders",
        column: "dt",
        amount: 1,
        unit: "days",
        columns: [Symbol("x")],
      },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      const regRes = DateAddSchema.safeParse(regBad);
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.message).not.toMatch(/received symbol/i);
      }
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "Truncate & DateAdd MCP Transport E2E (%s)",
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
      return extractToolPayload(
        await client.callTool({ name, arguments: args }),
      );
    };

    beforeEach(async () => {
      adapter = createBackendAdapter(backend);
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

      await adapter.executeWriteQuery(`
        CREATE TABLE test_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          event_type TEXT,
          event_date TEXT,
          notes TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO test_events (id, event_type, event_date, notes) VALUES
          (1, 'login', '2025-01-01 00:00:00', 'ok'),
          (2, 'purchase', '2025-01-15 12:30:00', 'ok'),
          (3, 'logout', NULL, NULL)
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.test" (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          "my.col" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE kv_items (
          k TEXT PRIMARY KEY,
          dt TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO kv_items (k, dt) VALUES ('a', '2025-01-01 00:00:00')`,
      );
      await adapter.executeWriteQuery(`
        CREATE VIEW test_events_view AS
          SELECT id, event_date FROM test_events
      `);

      toolDefs = new Map(
        adapter.getToolDefinitions().map((def) => [def.name, def]),
      );

      mcpServer = new McpServer({
        name: `test-core-p4-${backend}`,
        version: "1.0.0",
      });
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
      client = new Client({
        name: `test-client-p4-${backend}`,
        version: "1.0.0",
      });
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

    it("exposes complete strict MCP tools/list definitions for sqlite_truncate and sqlite_date_add", async () => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      const listed = await client.listTools();
      const truncTool = listed.tools.find((t) => t.name === "sqlite_truncate");
      const dateAddTool = listed.tools.find((t) => t.name === "sqlite_date_add");

      expect(truncTool?.inputSchema.additionalProperties).toBe(false);
      expect(truncTool?.inputSchema.required).toBeUndefined();
      expect(
        Object.keys(truncTool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([...EXPECTED_TRUNCATE_PROPS].sort());

      expect(dateAddTool?.inputSchema.additionalProperties).toBe(false);
      expect(dateAddTool?.inputSchema.required).toBeUndefined();
      expect(
        Object.keys(dateAddTool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([...EXPECTED_DATE_ADD_PROPS].sort());
      expect(dateAddTool?.inputSchema.properties?.["unit"]).toMatchObject({
        type: "string",
        enum: ["days", "months", "years", "hours", "minutes", "seconds"],
      });
      expect(dateAddTool?.inputSchema.properties?.["limit"]).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 1000,
      });
    });

    it("executes sqlite_truncate edge cases, restartIdentity, Direct vs Code Mode swapped (table, schema), and domain errors over MCP", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      expect(
        WriteQueryOutputSchema.parse(
          await callMcp("sqlite_truncate", { table: '"dot.test"' }),
        ),
      ).toMatchObject({ success: true, rowsAffected: 0 });

      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE temp_seq_shadow (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.temp_seq_shadow (v) VALUES ('shadow')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" ("my.col") VALUES ('r1'), ('r2')`,
      );

      // Direct MCP rejects swapped (table, schema) rather than guessing
      expect(
        WriteQueryOutputSchema.parse(
          await callMcp("sqlite_truncate", {
            table: "main",
            schema: "dot.test",
            reset_identity: true,
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
        rowsAffected: 0,
      });

      expect(
        WriteQueryOutputSchema.parse(
          await callMcp("sqlite_truncate", {
            table: "main",
            schema: "test_events",
            reset_identity: true,
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
        rowsAffected: 0,
      });

      // Direct MCP succeeds with canonical (table, schema) and resets identity
      expect(
        WriteQueryOutputSchema.parse(
          await callMcp("sqlite_truncate", {
            table: "dot.test",
            schema: "main",
            reset_identity: true,
          }),
        ),
      ).toMatchObject({ success: true, rowsAffected: 2 });

      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" ("my.col") VALUES ('r3')`,
      );
      const nextId = await adapter.executeReadQuery(
        `SELECT id FROM "dot.test"`,
      );
      expect(nextId.rows?.[0]?.["id"]).toBe(1);

      const emptyTrunc = await callMcp("sqlite_truncate", {});
      expect(WriteQueryOutputSchema.parse(emptyTrunc)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
        rowsAffected: 0,
      });

      const blankTrunc = await callMcp("sqlite_truncate", { table: "   " });
      expect(WriteQueryOutputSchema.parse(blankTrunc)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
        rowsAffected: 0,
      });

      const strictRejected = await client.callTool({
        name: "sqlite_truncate",
        arguments: { table: "dot.test", bogusParam: 123 },
      });
      expect(strictRejected.isError).toBe(true);

      const boolStrRejected = await client.callTool({
        name: "sqlite_truncate",
        arguments: { table: "dot.test", restartIdentity: "yes" },
      });
      expect(boolStrRejected.isError).toBe(true);

      const symTruncInput: Record<string | symbol, unknown> = {
        table: "dot.test",
        [Symbol("secret")]: 1,
      };
      const protoTruncInput: Record<string, unknown> = { table: "dot.test" };
      Object.defineProperty(protoTruncInput, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      for (const badTrunc of [
        { table: "dot.test", bogusParam: 123 },
        null,
        new Date(),
        new URL("https://example.com"),
        new Int32Array([1, 2]),
        new Set(["dot.test"]),
        symTruncInput,
        protoTruncInput,
      ]) {
        const directTruncRes = await toolDefs.get("sqlite_truncate")?.handler(
          badTrunc,
          { timestamp: new Date(), requestId: "req-trunc-strict" },
        );
        expect(directTruncRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          rowsAffected: 0,
        });
        expect(JSON.stringify(directTruncRes)).not.toMatch(/received symbol/i);
      }

      for (const sysTbl of [
        "sqlite_master",
        "sqlite_sequence",
        "geometry_columns",
      ]) {
        const sysErr = await callMcp("sqlite_truncate", { table: sysTbl });
        expect(WriteQueryOutputSchema.parse(sysErr)).toMatchObject({
          success: false,
          code: "SYSTEM_TABLE_PROTECTED",
          rowsAffected: 0,
        });
      }

      const viewErr = await callMcp("sqlite_truncate", {
        table: "test_events_view",
      });
      expect(WriteQueryOutputSchema.parse(viewErr)).toMatchObject({
        success: false,
        code: "VIEW_MODIFICATION_FAILED",
        rowsAffected: 0,
      });

      const missingErr = await callMcp("sqlite_truncate", {
        table: "nonexistent_table_xyz",
      });
      expect(WriteQueryOutputSchema.parse(missingErr)).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
        rowsAffected: 0,
      });

      const api = createSqliteApi(adapter.getToolDefinitions());
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" ("my.col") VALUES ('r4')`,
      );
      const swappedCmTrunc = await api.core["truncate"]?.({
        table: "main",
        schema: "dot.test",
        reset_identity: "yes",
      });
      expect(swappedCmTrunc).toMatchObject({ success: true, rowsAffected: 2 });

      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" ("my.col") VALUES ('r5')`,
      );
      const tupleTrunc = await api.core["truncate"]?.({
        table: new Set(["dot.test", "main"]),
        restartIdentity: "yes",
      });
      expect(tupleTrunc).toMatchObject({ success: true, rowsAffected: 1 });
    });

    it("executes sqlite_date_add happy paths, edge cases, Direct vs Code Mode isolation, and structured errors over MCP", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      const addDays = await callMcp("sqlite_date_add", {
        table: "test_events",
        column: "event_date",
        amount: 7,
        unit: "days",
        limit: null,
        conditions: [{ column: "event_type", operator: "IN", value: ["login", "logout"] }],
        selectColumns: ["id", "event_type"],
      });
      const parsedAddDays = DateMathOutputSchema.parse(addDays);
      expect(parsedAddDays).toMatchObject({
        success: true,
        count: 2,
      });
      expect(parsedAddDays.rows?.[0]?.["date_add_result"]).toBe("2025-01-08 00:00:00");
      expect(parsedAddDays.rows?.[1]?.["date_add_result"]).toBeNull();

      const emptySel = await callMcp("sqlite_date_add", {
        table: "test_events",
        schema: "main",
        column: "1735689600",
        amount: 1,
        unit: "days",
        whereClause: "id = 1",
        selectColumns: [],
      });
      const parsedEmptySel = DateMathOutputSchema.parse(emptySel);
      expect(parsedEmptySel).toMatchObject({
        success: true,
        count: 1,
      });
      expect(parsedEmptySel.rows?.[0]).toEqual({
        date_add_result: "2025-01-02 00:00:00",
      });

      const directSwappedErr = await callMcp("sqlite_date_add", {
        table: "main",
        schema: "test_events",
        column: "1735689600",
        amount: 1,
        unit: "days",
        whereClause: "id = 1",
      });
      expect(directSwappedErr).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });

      const directOmittedTableErr = await callMcp("sqlite_date_add", {
        schema: "main",
        col: "test_events.event_date",
        amount: 1.5,
        unit: "months",
        conditions: { id: 1 },
        selectColumns: ["rowid"],
      });
      expect(directOmittedTableErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const directSingleColumns = await callMcp("sqlite_date_add", {
        table: "test_events",
        columns: ["event_date"],
        amount: 1,
        unit: "days",
        conditions: { id: 1 },
        selectColumns: ["rowid"],
      });
      expect(DateMathOutputSchema.parse(directSingleColumns)).toMatchObject({
        success: true,
        count: 1,
      });

      // Code Mode retains swapped (table, schema), omitted-table inference, and string coercions
      const api = createSqliteApi(adapter.getToolDefinitions());
      const cmSwapped = await api.core["dateAdd"]?.({
        table: "main",
        schema: "test_events",
        column: "1735689600",
        amount: "1",
        unit: "day",
        whereClause: "id = 1",
        selectColumns: "id",
      });
      expect(cmSwapped).toMatchObject({
        success: true,
        count: 1,
      });

      const cmOmittedTable = await api.core["dateAdd"]?.({
        schema: "main",
        col: "test_events.event_date",
        amount: 1.5,
        unit: "months",
        conditions: { id: 1 },
        selectColumns: ["rowid"],
      });
      expect(cmOmittedTable).toMatchObject({
        success: true,
        count: 1,
      });

      const outOfBounds = DateMathOutputSchema.parse(
        await callMcp("sqlite_date_add", {
          table: "test_events",
          column: "event_date",
          amount: 10000,
          unit: "years",
          conditions: { id: 1 },
        }),
      );
      expect(outOfBounds.rows?.[0]?.["date_add_result"]).toBeNull();

      const emptyRes = await callMcp("sqlite_date_add", {});
      expect(DateMathOutputSchema.parse(emptyRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const blankCol = await callMcp("sqlite_date_add", {
        table: "test_events",
        column: "   ",
        amount: 1,
        unit: "days",
      });
      expect(DateMathOutputSchema.parse(blankCol)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const strictRejected = await client.callTool({
        name: "sqlite_date_add",
        arguments: {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          bogusParam: 123,
        },
      });
      expect(strictRejected.isError).toBe(true);

      for (const cmCoercionArgs of [
        {
          table: "test_events",
          column: "event_date",
          amount: "1",
          unit: "days",
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          limit: "10",
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "day",
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          selectColumns: "id",
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          conditions: '{"__proto__":{}}',
        },
      ]) {
        const cmRejected = await client.callTool({
          name: "sqlite_date_add",
          arguments: cmCoercionArgs,
        });
        expect(cmRejected.isError).toBe(true);
        const cmPayload = extractToolPayload(cmRejected);
        expect(cmPayload).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(JSON.stringify(cmPayload)).not.toMatch(/received symbol/i);
      }

      const emptySchemaErr = await callMcp("sqlite_date_add", {
        table: "test_events",
        schema: "",
        column: "event_date",
        amount: 1,
        unit: "days",
      });
      expect(emptySchemaErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const symDateAddInput: Record<string | symbol, unknown> = {
        table: "test_events",
        column: "event_date",
        amount: 1,
        unit: "days",
        [Symbol("secret")]: 1,
      };
      const protoDateAddInput: Record<string, unknown> = {
        table: "test_events",
        column: "event_date",
        amount: 1,
        unit: "days",
      };
      Object.defineProperty(protoDateAddInput, "__proto__", {
        value: { polluted: true },
        enumerable: true,
      });
      const directBadCases: readonly unknown[] = [
        null,
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          bogusParam: 123,
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "weeks",
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          limit: 0,
        },
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          limit: 1001,
        },
        new Date(),
        new URL("https://example.com"),
        new Int32Array([1, 2]),
        symDateAddInput,
        protoDateAddInput,
        {
          table: "test_events",
          column: "event_date",
          amount: 1,
          unit: "days",
          conditions: new Date(),
        },
      ];
      for (const bad of directBadCases) {
        const res = await toolDefs.get("sqlite_date_add")?.handler(bad, {
          timestamp: new Date(),
          requestId: "req-date-add-bad",
        });
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(res)).not.toMatch(/received symbol/i);
      }

      const missingTbl = await callMcp("sqlite_date_add", {
        table: "nonexistent_tbl",
        column: "event_date",
        amount: 1,
        unit: "days",
      });
      expect(missingTbl).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });

      const withoutRowidErr = await callMcp("sqlite_date_add", {
        table: "kv_items",
        column: "dt",
        amount: 1,
        unit: "days",
        selectColumns: ["rowid"],
      });
      expect(withoutRowidErr).toMatchObject({
        success: false,
        code: "COLUMN_NOT_FOUND",
      });

      const unsafeWhereErr = await callMcp("sqlite_date_add", {
        table: "test_events",
        column: "event_date",
        amount: 1,
        unit: "days",
        whereClause: "1=1; DROP TABLE test_events",
      });
      expect(unsafeWhereErr).toMatchObject({
        success: false,
        code: "UNSAFE_WHERE_CLAUSE",
      });

      const directConflictCols = await callMcp("sqlite_date_add", {
        table: "test_events",
        column: "event_date",
        columns: ["id", "event_type"],
        selectColumns: ["notes"],
        amount: 1,
        unit: "days",
      });
      expect(DateMathOutputSchema.parse(directConflictCols)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const cmConflictCols = await api.core["dateAdd"]?.({
        table: "test_events",
        column: "event_date",
        columns: ["id", "event_type"],
        selectColumns: ["notes"],
        amount: 1,
        unit: "days",
      });
      expect(cmConflictCols).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const cmConflictDateAddAlias = await api.core["dateAdd"]?.({
        table: "test_events",
        tableName: "dot.test",
        column: "event_date",
        amount: 1,
        unit: "days",
      });
      expect(cmConflictDateAddAlias).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const cmConflictTruncateAlias = await api.core["truncate"]?.({
        table: "test_events",
        tableName: "dot.test",
      });
      expect(cmConflictTruncateAlias).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        rowsAffected: 0,
      });
    });

    it("rejects sqlite_truncate on versioned tables and enforces context.readonly", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      await adapter.executeWriteQuery(
        `CREATE TABLE versioned_items (id INTEGER PRIMARY KEY, name TEXT, _version INTEGER DEFAULT 1)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO versioned_items (id, name, _version) VALUES (1, 'v1', 1)`,
      );

      const versionedErr = await callMcp("sqlite_truncate", {
        table: "versioned_items",
      });
      expect(WriteQueryOutputSchema.parse(versionedErr)).toMatchObject({
        success: false,
        code: "CONFLICT_ERROR",
        category: "conflict",
        rowsAffected: 0,
      });

      const truncTool = toolDefs.get("sqlite_truncate");
      expect(truncTool).toBeDefined();
      if (!truncTool) return;

      for (const roCtx of [
        { timestamp: new Date(), requestId: "ro-trunc-direct", readonly: true },
        {
          timestamp: new Date(),
          requestId: "ro-trunc-cm",
          isCodeMode: true,
          readonly: true,
        },
      ]) {
        const roRes = await truncTool.handler({ table: "test_events" }, roCtx);
        expect(WriteQueryOutputSchema.parse(roRes)).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
          category: "permission",
          recoverable: false,
          rowsAffected: 0,
        });
      }

      const remaining = await adapter.executeReadQuery(
        `SELECT COUNT(*) AS cnt FROM test_events`,
      );
      expect(remaining.rows?.[0]?.["cnt"]).toBe(3);
    });
  },
);
