/**
 * Performance Part 1 Tools Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`), Dual-Schema
 * contract, Direct MCP vs Code Mode isolation, and Native/WASM parity tests
 * for `sqlite_explain_query` and `sqlite_query_cost`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  ExplainQuerySchema,
  ExplainQueryDirectPostPreprocessSchema,
  ExplainQueryValidationSchema,
  ExplainQueryCodeModeValidationSchema,
  QueryCostSchema,
  QueryCostDirectPostPreprocessSchema,
  QueryCostValidationSchema,
  QueryCostCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/performance.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

type BackendKind = "native" | "wasm";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    const parsed: unknown = JSON.parse(jsonText);
    if (isRecord(parsed)) {
      return parsed;
    }
  }
  return {};
}

async function seedPerfPart1Db(adapter: {
  executeWriteQuery: (sql: string) => Promise<unknown>;
}): Promise<void> {
  await adapter.executeWriteQuery(
    "CREATE TABLE items (id INTEGER PRIMARY KEY, category TEXT, val REAL)",
  );
  await adapter.executeWriteQuery(
    "CREATE INDEX idx_items_category_val ON items(category, val)",
  );
  await adapter.executeWriteQuery(
    "INSERT INTO items (category, val) VALUES ('A', 10), ('A', 25), ('B', 50)",
  );
  await adapter.executeWriteQuery(
    "CREATE TABLE wr_items (code TEXT PRIMARY KEY, qty INTEGER) WITHOUT ROWID",
  );
  await adapter.executeWriteQuery(
    "INSERT INTO wr_items (code, qty) VALUES ('k1', 7), ('k2', 9)",
  );
}

function performanceGroupFilter() {
  return {
    raw: "performance,-codemode",
    rules: [{ type: "exclude" as const, target: "codemode", isGroup: true }],
    enabledGroups: new Set(["performance"]),
    excludedTools: new Set<string>(),
    includedTools: new Set<string>(),
  };
}

describe("Performance Tools Part 1 (Explain Query & Query Cost MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await seedPerfPart1Db(adapter);

    directTools = new Map();
    codeModeTools = new Map();
    const directCtx = { scopes: ["read", "write", "admin"] };
    const codeModeCtx = { ...directCtx, isCodeMode: true };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, directCtx as never));
      codeModeTools.set(def.name, (p) => def.handler(p, codeModeCtx as never));
    }

    mcpServer = new McpServer({ name: "test-perf-part1", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, performanceGroupFilter());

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

  function assertNoDefaultOrNullSchema(node: unknown): void {
    if (Array.isArray(node)) {
      for (const item of node) {
        assertNoDefaultOrNullSchema(item);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    expect(Object.prototype.hasOwnProperty.call(node, "default")).toBe(false);
    const schemaType = node["type"];
    expect(schemaType).not.toBe("null");
    if (Array.isArray(schemaType)) {
      expect(schemaType).not.toContain("null");
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== "description") {
        assertNoDefaultOrNullSchema(value);
      }
    }
  }

  it("should expose full MCP JSON Schema properties and additionalProperties: false without Code Mode coercers", async () => {
    expect(ExplainQuerySchema._zod.def.type).toBe("object");
    expect(QueryCostSchema._zod.def.type).toBe("object");
    expect(ExplainQueryDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(QueryCostDirectPostPreprocessSchema._zod.def.type).toBe("object");

    for (const schema of [ExplainQuerySchema, QueryCostSchema]) {
      const jsonSchema = z.toJSONSchema(schema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          Object.keys(jsonSchema.properties).sort(),
      ).toEqual(["parameters", "params", "query", "sql", "statement"]);
      assertNoDefaultOrNullSchema(jsonSchema);

      const aliasPayload = { statement: "SELECT 1", params: [1] };
      const parsedOnce = schema.parse(aliasPayload);
      expect(parsedOnce).toEqual(aliasPayload);
      expect(schema.parse(parsedOnce)).toEqual(aliasPayload);
      expect(
        Object.prototype.hasOwnProperty.call(parsedOnce, "query"),
      ).toBe(false);

      // Registration schema must NOT coerce JSON strings, Sets, Maps, or TypedArrays
      for (const nonLiteralParams of [
        "[1]",
        '{"id": 1}',
        new Set([1]),
        new Map([["id", 1]]),
        new Int32Array([1]),
      ]) {
        expect(() =>
          schema.parse({ query: "SELECT 1", parameters: nonLiteralParams }),
        ).toThrow();
        expect(() =>
          schema.parse({ query: "SELECT 1", params: nonLiteralParams }),
        ).toThrow();
      }

      const regSym = schema.safeParse({
        query: Symbol("bad"),
        sql: Symbol("bad"),
        statement: Symbol("bad"),
        parameters: Symbol("bad"),
        params: Symbol("bad"),
      });
      expect(regSym.success).toBe(false);
      if (!regSym.success) {
        expect(regSym.error.message).not.toMatch(/received symbol/i);
      }
    }

    expect(ExplainQueryValidationSchema.parse(undefined)).toEqual({});
    expect(QueryCostValidationSchema.parse(undefined)).toEqual({});
    expect(
      ExplainQueryCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["q", "SELECT 1"],
          ["values", "[1]"],
        ]),
      ),
    ).toEqual({ query: "SELECT 1", parameters: [1] });
    expect(
      QueryCostCodeModeValidationSchema.parse({
        sql_query: "SELECT 1",
        query_params: new Set([1]),
      }),
    ).toEqual({ query: "SELECT 1", parameters: [1] });

    const listed = await client.listTools();
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      assertNoDefaultOrNullSchema(tool?.inputSchema);

      const props = tool?.inputSchema.properties;
      expect(props).toBeDefined();
      expect(props !== undefined ? Object.keys(props).sort() : []).toEqual([
        "parameters",
        "params",
        "query",
        "sql",
        "statement",
      ]);
    }
  });

  it("should accept sql and statement aliases and range comparison operators over MCP tools/call", async () => {
    const explainSqlRes = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        sql: "SELECT category, val FROM items WHERE category = ? AND val > ? AND val <> ?",
        params: ["A", 5, 99],
      },
    });
    expect(explainSqlRes.isError).toBeUndefined();
    const explainSqlPayload = extractToolPayload(explainSqlRes);
    expect(explainSqlPayload["success"]).toBe(true);
    expect(Array.isArray(explainSqlPayload["plan"])).toBe(true);

    const explainStmtRes = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        statement: "SELECT * FROM items WHERE id < :maxId",
        parameters: { maxId: 3 },
      },
    });
    expect(explainStmtRes.isError).toBeUndefined();
    const explainStmtPayload = extractToolPayload(explainStmtRes);
    expect(explainStmtPayload["success"]).toBe(true);

    const costSqlRes = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        sql: "SELECT category, val FROM items WHERE category = ? AND val >= ?",
        params: ["A", 10],
      },
    });
    expect(costSqlRes.isError).toBeUndefined();
    const costSqlPayload = extractToolPayload(costSqlRes);
    expect(costSqlPayload["success"]).toBe(true);
    expect(costSqlPayload["cost"]).toBe(5);

    const costStmtRes = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        query: null,
        statement: "SELECT * FROM items WHERE id = ?",
        parameters: [1],
      },
    });
    expect(costStmtRes.isError).toBeUndefined();
    const costStmtPayload = extractToolPayload(costStmtRes);
    expect(costStmtPayload["success"]).toBe(true);
    expect(costStmtPayload["cost"]).toBe(1);

    // Empty `query: ""` falls back to `sql` in Direct MCP, matching sqlite_query_plan
    const emptyQueryFallback = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_cost",
        arguments: {
          query: "",
          sql: "SELECT * FROM wr_items WHERE code = ?",
          parameters: ["k1"],
        },
      }),
    );
    expect(emptyQueryFallback["success"]).toBe(true);
    expect(emptyQueryFallback["cost"]).toBe(1);
  });

  it("should explain DML queries without mutating database state", async () => {
    const explainUpdate = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        query: "UPDATE items SET val = 999 WHERE id = 1",
      },
    });
    expect(extractToolPayload(explainUpdate)["success"]).toBe(true);

    const costDelete = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        query: "DELETE FROM items WHERE id = 1",
      },
    });
    const costDeletePayload = extractToolPayload(costDelete);
    expect(costDeletePayload["success"]).toBe(true);
    expect(costDeletePayload["cost"]).toBe(1);

    const verifyRows = await adapter.executeReadQuery(
      "SELECT COUNT(*) AS cnt, MIN(val) AS minVal FROM items",
    );
    expect(verifyRows.rows?.[0]?.["cnt"]).toBe(3);
    expect(verifyRows.rows?.[0]?.["minVal"]).toBe(10);
  });

  it("should return structured domain and validation errors over MCP without raw -32602", async () => {
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const emptyArgsRes = await client.callTool({
        name: toolName,
        arguments: {},
      });
      const emptyPayload = extractToolPayload(emptyArgsRes);
      expect(emptyPayload["success"]).toBe(false);
      expect(emptyPayload["code"]).toBe("VALIDATION_ERROR");

      const extraKeyRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT 1", unexpectedOption: true },
      });
      expect(extraKeyRes.isError).toBe(true);
      const extraPayload = extractToolPayload(extraKeyRes);
      expect(extraPayload["success"]).toBe(false);
      expect(extraPayload["code"]).toBe("VALIDATION_ERROR");

      const missingTableRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT * FROM missing_audit_table" },
      });
      const missingTablePayload = extractToolPayload(missingTableRes);
      expect(missingTablePayload["success"]).toBe(false);
      expect(missingTablePayload["code"]).toBe("TABLE_NOT_FOUND");

      const missingColRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT missing_col FROM items" },
      });
      const missingColPayload = extractToolPayload(missingColRes);
      expect(missingColPayload["success"]).toBe(false);
      expect(missingColPayload["code"]).toBe("COLUMN_NOT_FOUND");

      const stackedRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT 1; DROP TABLE items" },
      });
      const stackedPayload = extractToolPayload(stackedRes);
      expect(stackedPayload["success"]).toBe(false);
      expect(stackedPayload["code"]).toBe("DB_DANGEROUS_PATTERN");
    }

    // Direct handler undefined input fallback
    const ctx = { timestamp: new Date(), requestId: "undef-check" };
    const toolDefs = adapter.getToolDefinitions();
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const def = toolDefs.find((t) => t.name === toolName);
      expect(def).toBeDefined();
      const rawRes = await def?.handler(undefined, ctx);
      expect(isRecord(rawRes) && rawRes["success"]).toBe(false);
      expect(isRecord(rawRes) && rawRes["code"]).toBe("VALIDATION_ERROR");
    }

    // Wrong field types over MCP tools/call return structured VALIDATION_ERROR
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const invalidCases: Record<string, unknown>[] = [
        { query: 123 },
        { query: "SELECT 1", parameters: 42 },
        { query: "SELECT * FROM items WHERE id = ?", parameters: "[1]" },
      ];
      for (const args of invalidCases) {
        const result = await client.callTool({
          name: toolName,
          arguments: args,
        });
        const payload = extractToolPayload(result);
        expect(payload["success"]).toBe(false);
        expect(payload["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });

  it("should gate undocumented aliases, coercions, and dirty containers behind isCodeMode: true", async () => {
    const symObj: Record<PropertyKey, unknown> = {
      query: "SELECT 1",
      [Symbol("dirty")]: true,
    };
    const protoObj: Record<string, unknown> = { query: "SELECT 1" };
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const ctorObj: Record<string, unknown> = { query: "SELECT 1" };
    Object.defineProperty(ctorObj, "constructor", {
      value: "bad",
      enumerable: true,
    });
    const dirtyArr: unknown[] = [1];
    Object.defineProperty(dirtyArr, "extra", { value: true, enumerable: true });
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("parameters", cyclicMap);
    const rootSelfParams: Record<string, unknown> = { query: "SELECT 1" };
    rootSelfParams["parameters"] = [rootSelfParams];
    const nonEnumCtor: Record<string, unknown> = { query: "SELECT 1" };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = { query: "SELECT 1" };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const nonEnumArrCtor: unknown[] = [1];
    Object.defineProperty(nonEnumArrCtor, "constructor", { value: "bad" });
    const nonEnumSetProto = new Set([1]);
    Object.defineProperty(nonEnumSetProto, "prototype", { value: "bad" });
    const nonEnumMapCtor = new Map([["query", "SELECT 1"]]);
    Object.defineProperty(nonEnumMapCtor, "constructor", { value: "bad" });
    const dirtyEmptyArr: unknown[] = [];
    Object.defineProperty(dirtyEmptyArr, "extra", { value: 1, enumerable: true });
    const sparseArr = new Array<unknown>(2);
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["query", "SELECT 1"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "SELECT 1";
      },
    }) as unknown;
    const sharedScalarArr = [1];
    const sharedNamedObj = { id: 1 };

    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      // Undocumented aliases and coercions rejected in Direct MCP over wire
      for (const badMcpArgs of [
        { q: "SELECT 1" },
        { sqlQuery: "SELECT 1" },
        { sql_query: "SELECT 1" },
        { query: "SELECT * FROM items WHERE id = ?", values: [1] },
        { query: "SELECT * FROM items WHERE id = ?", args: [1] },
        { query: "SELECT * FROM items WHERE id = ?", queryParams: [1] },
        { query: "SELECT * FROM items WHERE id = ?", query_params: [1] },
        { query: "SELECT * FROM items WHERE id = ?", parameters: "[1]" },
        { query: "SELECT * FROM items WHERE id = :id", params: '{"id": 1}' },
        { query: ["SELECT 1"] },
        { query: "   ", sql: "SELECT 1" },
        { query: '""', sql: "SELECT 1" },
      ]) {
        const res = extractToolPayload(
          await client.callTool({
            name: toolName,
            arguments: badMcpArgs,
          }),
        );
        expect(res["success"], `${toolName} wire: ${JSON.stringify(badMcpArgs)}`).toBe(
          false,
        );
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      // Direct MCP does not override explicit empty `parameters: []` or `{}` with `params`
      const explicitEmptyArr = extractToolPayload(
        await client.callTool({
          name: toolName,
          arguments: {
            query: "SELECT * FROM items WHERE id = ?",
            parameters: [],
            params: [1],
          },
        }),
      );
      expect(explicitEmptyArr["success"]).toBe(false);
      expect(explicitEmptyArr["code"]).toBe("PARAMETER_MISMATCH");

      const explicitEmptyObj = extractToolPayload(
        await client.callTool({
          name: toolName,
          arguments: {
            query: "SELECT * FROM items WHERE id = :id",
            parameters: {},
            params: { id: 1 },
          },
        }),
      );
      expect(explicitEmptyObj["success"]).toBe(false);
      expect(explicitEmptyObj["code"]).toBe("PARAMETER_MISMATCH");

      // Direct handler rejects non-plain objects, containers, Symbols, __proto__, BigInt, NaN, and cycles without leaking "received symbol"
      for (const dirtyInput of [
        null,
        Symbol("top"),
        "SELECT 1",
        ["SELECT 1"],
        new Set(["SELECT 1"]),
        new Map([["query", "SELECT 1"]]),
        new Date(),
        /SELECT/,
        new Uint8Array([1]),
        new Error("boom"),
        new URL("https://example.com"),
        new WeakSet(),
        new WeakMap(),
        Object.create({ query: "SELECT 1" }),
        { query: Symbol("x") },
        { query: "SELECT 1", parameters: new Set([1]) },
        { query: "SELECT 1", parameters: new Map([["id", 1]]) },
        { query: "SELECT 1", parameters: new Int32Array([1]) },
        { query: "SELECT 1", parameters: [1n] },
        { query: "SELECT 1", parameters: [Number.NaN] },
        { query: "SELECT 1", parameters: [Number.POSITIVE_INFINITY] },
        { query: "SELECT 1", parameters: dirtyArr },
        { query: "SELECT 1", parameters: nonEnumArrCtor },
        { query: "SELECT 1", parameters: sparseArr },
        { query: "SELECT 1", parameters: cyclicArr },
        { query: "SELECT 1", parameters: cyclicObj },
        rootSelfParams,
        symObj,
        protoObj,
        ctorObj,
        nonEnumCtor,
        nonEnumProto,
      ]) {
        const res = (await directTools.get(toolName)?.(
          dirtyInput,
        )) as Record<string, unknown>;
        expect(res["success"], `${toolName} direct dirty`).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      const nullProtoDirect = (await directTools.get(toolName)?.(
        Object.assign(Object.create(null) as Record<string, unknown>, {
          query: "SELECT * FROM items WHERE id = ?",
          parameters: sharedScalarArr,
        }),
      )) as Record<string, unknown>;
      expect(nullProtoDirect["success"]).toBe(true);

      // Dirty containers rejected in Code Mode too without leaking "received symbol"
      const dirtyMap = new Map<string, unknown>([["query", "SELECT 1"]]);
      Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });
      const dirtySet = new Set(["SELECT 1"]);
      Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });
      for (const badCmInput of [
        Symbol("top"),
        new Date(),
        new WeakSet(),
        new WeakMap(),
        Object.create({ query: "SELECT 1" }),
        dirtyMap,
        spoofedMap,
        nonEnumMapCtor,
        { query: spoofedSet },
        { query: dirtySet },
        { query: nonEnumSetProto },
        { query: [Symbol("x")] },
        { query: Symbol("x") },
        { query: "SELECT 1", parameters: new Date() },
        { query: "SELECT 1", parameters: new Uint8Array([1]) },
        { query: "SELECT 1", parameters: dirtyArr },
        { query: "SELECT 1", parameters: nonEnumArrCtor },
        { query: "SELECT 1", parameters: dirtySet },
        { query: "SELECT 1", parameters: nonEnumSetProto },
        { query: "SELECT 1", parameters: sparseArr },
        { query: "SELECT 1", parameters: cyclicArr },
        { query: "SELECT 1", parameters: cyclicObj },
        { query: "SELECT 1", parameters: new Set([cyclicObj]) },
        { query: "SELECT 1", parameters: cyclicSet },
        { query: "SELECT 1", parameters: cyclicMap },
        { query: "SELECT 1", parameters: [Symbol("x")] },
        { query: "SELECT 1", parameters: { a: Symbol("x") } },
        { query: "SELECT 1", parameters: { a: () => 1 } },
        { query: "SELECT 1", parameters: [Number.NaN] },
        { query: "SELECT 1", parameters: [Number.POSITIVE_INFINITY] },
        { query: "SELECT 1", parameters: new Float64Array([Number.NaN]) },
        { query: "SELECT 1", parameters: [new Date(Number.NaN)] },
        { query: "SELECT 1", parameters: [9223372036854775808n] },
        { query: "SELECT 1", parameters: [new WeakSet()] },
        { query: "SELECT 1", parameters: '{"nested":{"__proto__":1}}' },
        {
          query: "SELECT * FROM items WHERE id = ?",
          parameters: Object.create({ a: 1 }) as unknown,
          params: [1],
        },
        {
          query: "SELECT * FROM items WHERE id = ?",
          parameters: dirtyEmptyArr,
          params: [1],
        },
        new Map<string, unknown>([["__proto__", "SELECT 1"]]),
        new Map<unknown, unknown>([[123, "SELECT 1"]]),
        rootSelfParams,
        symObj,
        protoObj,
        ctorObj,
        nonEnumCtor,
        nonEnumProto,
      ]) {
        const cmErr = (await codeModeTools.get(toolName)?.(
          badCmInput,
        )) as Record<string, unknown>;
        expect(cmErr["success"], `${toolName} cm dirty`).toBe(false);
        expect(cmErr["code"]).toBe("VALIDATION_ERROR");
        expect(String(cmErr["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Code Mode parity: Map, Set, TypedArray, Date, Uint8Array, BigInt, DAG, JSON string, aliases, and blank/empty overrides
      for (const validCmInput of [
        Object.assign(Object.create(null) as Record<string, unknown>, {
          query: "SELECT * FROM items WHERE id = ?",
          parameters: [1],
        }),
        { q: "SELECT * FROM items WHERE id = ?", values: [1] },
        { sqlQuery: "SELECT * FROM items WHERE id = ?", args: new Set([1]) },
        {
          sql_query: "SELECT * FROM items WHERE id = ?",
          query_params: new Int32Array([1]),
        },
        {
          query: "SELECT * FROM items WHERE category = ?",
          parameters: [new Date()],
        },
        {
          query: "SELECT * FROM items WHERE category = ?",
          parameters: [new Uint8Array([1, 2])],
        },
        {
          query: "SELECT * FROM items WHERE id = ?",
          parameters: [9223372036854775807n],
        },
        {
          query: "SELECT * FROM items WHERE id = ? OR id = ?",
          parameters: [sharedNamedObj, sharedNamedObj],
        },
        {
          query: '""',
          sql: "SELECT * FROM items WHERE id = ?",
          parameters: [],
          params: "[1]",
        },
        new Map<string, unknown>([
          ["query", "   "],
          ["statement", "SELECT * FROM items WHERE id = :id"],
          ["queryParams", new Map([["id", 1]])],
        ]),
        { query: ["SELECT 1"] },
        { query: new Set(["SELECT 1"]) },
      ]) {
        const cmOk = (await codeModeTools.get(toolName)?.(
          validCmInput,
        )) as Record<string, unknown>;
        expect(cmOk["success"], `${toolName} cm valid`).toBe(true);
      }
    }

    // createSqliteApi parity including method aliases
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "perf-part1-cm-api",
      scopes: ["read", "write", "admin"],
    });
    const explainAlias = api.performance["explain"] as (
      ...a: unknown[]
    ) => Promise<{ success: boolean }>;
    const planAlias = api.performance["plan"] as (
      ...a: unknown[]
    ) => Promise<{ success: boolean }>;
    const costAlias = api.performance["cost"] as (
      ...a: unknown[]
    ) => Promise<{ success: boolean; cost: number }>;

    expect(
      (await explainAlias("SELECT * FROM items WHERE id = ?", 1)).success,
    ).toBe(true);
    expect(
      (await planAlias("SELECT * FROM items WHERE category = ?", "A")).success,
    ).toBe(true);
    const costRes = await costAlias("SELECT * FROM items WHERE id = ?", 1);
    expect(costRes.success).toBe(true);
    expect(costRes.cost).toBe(1);
  });

  it("should return DB_NOT_CONNECTED when adapter is disconnected", async () => {
    await adapter.disconnect();
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const res = (await directTools.get(toolName)?.({
        query: "SELECT 1",
      })) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("DB_NOT_CONNECTED");
      expect(res["category"]).toBe("connection");
    }
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Performance Tools Part 1 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes explain_query and query_cost consistently across Direct MCP and Code Mode", async () => {
      const adapter: SqliteAdapterType =
        backend === "native"
          ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      try {
        await seedPerfPart1Db(adapter);

        const server = new McpServer({
          name: `perf1-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        adapter.registerTools(server, performanceGroupFilter());

        const client = new Client({ name: "perf1-parity", version: "1.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          // Covering index search (cost 5), PK search (cost 1), WITHOUT ROWID PK (cost 1), full scan (cost 1000)
          const coveringCost = extractToolPayload(
            await client.callTool({
              name: "sqlite_query_cost",
              arguments: {
                query:
                  "SELECT category, val FROM items WHERE category = ? AND val > ?",
                parameters: ["A", 5],
              },
            }),
          );
          expect(coveringCost["success"]).toBe(true);
          expect(coveringCost["cost"]).toBe(5);

          const pkExplain = extractToolPayload(
            await client.callTool({
              name: "sqlite_explain_query",
              arguments: {
                sql: "SELECT * FROM items WHERE id = ?",
                params: [1],
              },
            }),
          );
          expect(pkExplain["success"]).toBe(true);
          expect(Array.isArray(pkExplain["plan"])).toBe(true);

          const worCost = extractToolPayload(
            await client.callTool({
              name: "sqlite_query_cost",
              arguments: {
                statement: "SELECT * FROM wr_items WHERE code = :code",
                parameters: { code: "k1" },
              },
            }),
          );
          expect(worCost["success"]).toBe(true);
          expect(worCost["cost"]).toBe(1);

          const fullScanCost = extractToolPayload(
            await client.callTool({
              name: "sqlite_query_cost",
              arguments: {
                query: "SELECT * FROM items ORDER BY val DESC",
              },
            }),
          );
          expect(fullScanCost["success"]).toBe(true);
          expect(Number(fullScanCost["cost"])).toBeGreaterThanOrEqual(1000);

          const valuesCost = extractToolPayload(
            await client.callTool({
              name: "sqlite_query_cost",
              arguments: { query: "VALUES (1, 'x'), (2, 'y')" },
            }),
          );
          expect(valuesCost["success"]).toBe(true);
          expect(valuesCost["cost"]).toBe(2);

          // DML does not mutate
          const dmlExplain = extractToolPayload(
            await client.callTool({
              name: "sqlite_explain_query",
              arguments: { query: "DELETE FROM items WHERE id = 1" },
            }),
          );
          expect(dmlExplain["success"]).toBe(true);
          const countAfter = await adapter.executeReadQuery(
            "SELECT COUNT(*) AS cnt FROM items",
          );
          expect(countAfter.rows?.[0]?.["cnt"]).toBe(3);

          // Structured errors
          for (const [args, expectedCode] of [
            [{ query: "CREATE TABLE t (a INT)" }, "VALIDATION_ERROR"],
            [{ query: "SELECT 1; DROP TABLE items" }, "DB_DANGEROUS_PATTERN"],
            [{ query: "SELECT * FROM missing_tbl" }, "TABLE_NOT_FOUND"],
            [{ query: "SELECT missing_col FROM items" }, "COLUMN_NOT_FOUND"],
            [
              { query: "SELECT * FROM items WHERE id = ?", parameters: [1, 2] },
              backend === "native" ? "PARAMETER_MISMATCH" : "DB_QUERY_FAILED",
            ],
            [
              { query: "SELECT * FROM items WHERE id = ?", parameters: "[1]" },
              "VALIDATION_ERROR",
            ],
          ] as const) {
            const errPayload = extractToolPayload(
              await client.callTool({
                name: "sqlite_explain_query",
                arguments: args,
              }),
            );
            expect(errPayload["success"]).toBe(false);
            expect(errPayload["code"]).toBe(expectedCode);
          }

          // Code Mode parity
          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            timestamp: new Date(),
            requestId: `perf1-${backend}-cm`,
          });
          const explainFn = api.performance["explainQuery"] as (
            ...a: unknown[]
          ) => Promise<{ success: boolean; plan: unknown[] }>;
          const costFn = api.performance["queryCost"] as (
            ...a: unknown[]
          ) => Promise<{ success: boolean; cost: number }>;

          const cmExplain = await explainFn(
            "WITH cte AS (SELECT * FROM items) SELECT * FROM cte WHERE id = ?",
            1,
          );
          expect(cmExplain.success).toBe(true);
          expect(cmExplain.plan.length).toBeGreaterThan(0);

          const cmCost = await costFn(
            "SELECT * FROM wr_items WHERE code = :code",
            { code: "k1" },
          );
          expect(cmCost.success).toBe(true);
          expect(cmCost.cost).toBe(1);
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        await adapter.disconnect();
      }
    });
  },
);
