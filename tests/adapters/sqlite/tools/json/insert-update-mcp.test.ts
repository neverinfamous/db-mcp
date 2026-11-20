/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM parity, and Code Mode parity tests for `sqlite_json_insert`
 * and `sqlite_json_update`.
 */

import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonInsertCodeModeValidationSchema,
  JsonInsertPostPreprocessSchema,
  JsonInsertSchema,
  JsonInsertValidationSchema,
  JsonUpdateCodeModeValidationSchema,
  JsonUpdatePostPreprocessSchema,
  JsonUpdateSchema,
  JsonUpdateValidationSchema,
  preprocessJsonInsertDirectInput,
  preprocessJsonInsertInput,
  preprocessJsonUpdateDirectInput,
  preprocessJsonUpdateInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";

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

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    filePath: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(adapter: SqliteAdapterType): Promise<{
  client: Client;
  server: McpServer;
  close: () => Promise<void>;
}> {
  const server = new McpServer({ name: "json-part1-mcp-test", version: "1.0.0" });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({ name: "json-part1-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    server,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("Dual-Schema JSON Insert & Update Contracts", () => {
  it("exposes top-level strict registration schemas with descriptions, zero defaults, and complete alias coverage", () => {
    const insertJson = z.toJSONSchema(JsonInsertSchema) as Record<
      string,
      unknown
    >;
    const updateJson = z.toJSONSchema(JsonUpdateSchema) as Record<
      string,
      unknown
    >;

    expect(insertJson["type"]).toBe("object");
    expect(insertJson["additionalProperties"]).toBe(false);
    expect(updateJson["type"]).toBe("object");
    expect(updateJson["additionalProperties"]).toBe(false);

    const insertProps = insertJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    const updateProps = updateJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;

    for (const key of [
      "table",
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
      "schema",
      "database",
      "db",
      "alias",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
      "data",
      "value",
      "json",
      "document",
      "doc",
      "otherColumns",
      "other_columns",
      "additionalColumns",
      "additional_columns",
      "extraColumns",
      "extra_columns",
    ]) {
      expect(insertProps[key], `Missing insert prop: ${key}`).toBeDefined();
      expect(insertProps[key]?.["default"]).toBeUndefined();
      expect(typeof insertProps[key]?.["description"]).toBe("string");
    }

    for (const key of [
      "table",
      "tableName",
      "table_name",
      "name",
      "tbl",
      "collection",
      "collectionName",
      "collection_name",
      "schema",
      "database",
      "db",
      "alias",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "jsonColumn",
      "json_column",
      "dataColumn",
      "data_column",
      "path",
      "jsonPath",
      "json_path",
      "paths",
      "targetPath",
      "target_path",
      "objectPath",
      "object_path",
      "arrayPath",
      "array_path",
      "value",
      "newValue",
      "new_value",
      "data",
      "conditions",
      "condition",
      "filter",
      "whereClause",
      "where_clause",
      "where",
      "expectedVersion",
      "expected_version",
      "version",
    ]) {
      expect(updateProps[key], `Missing update prop: ${key}`).toBeDefined();
      expect(updateProps[key]?.["default"]).toBeUndefined();
      expect(typeof updateProps[key]?.["description"]).toBe("string");
    }

    expect(updateProps["whereClause"]?.["type"]).toBe("string");
    expect(updateProps["whereClause"]?.["anyOf"]).toBeUndefined();
  });

  it("normalizes aliases, containers, null JSON payloads, dotted columns, and OCC versions idempotently", () => {
    const rawInsert = {
      name: ["docs"],
      db: "main",
      col: new Set(["doc"]),
      json: { hello: "world" },
      extra_columns: new Map<string, unknown>([
        ["user_id", 7],
        ["note", null],
      ]),
    };
    expect(JsonInsertValidationSchema.safeParse(rawInsert).success).toBe(false);
    const parsedInsert = JsonInsertCodeModeValidationSchema.parse(rawInsert);
    expect(parsedInsert).toEqual({
      table: "main.docs",
      column: "doc",
      data: { hello: "world" },
      otherColumns: { user_id: 7, note: null },
    });
    expect(
      preprocessJsonInsertInput(preprocessJsonInsertInput(rawInsert, true), true),
    ).toEqual(preprocessJsonInsertInput(rawInsert, true));

    const directInsert = {
      name: "docs",
      db: "main",
      col: "doc",
      json: { hello: "world" },
      extra_columns: { user_id: 7, note: null },
    };
    expect(JsonInsertValidationSchema.parse(directInsert)).toEqual({
      table: "main.docs",
      column: "doc",
      data: { hello: "world" },
      otherColumns: { user_id: 7, note: null },
    });
    expect(
      preprocessJsonInsertDirectInput(
        preprocessJsonInsertDirectInput(directInsert),
      ),
    ).toEqual(preprocessJsonInsertDirectInput(directInsert));

    expect(
      JsonInsertValidationSchema.parse({
        table: "main",
        schema: "docs",
        column: "doc",
        data: null,
        otherColumns: null,
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      data: null,
    });

    expect(
      JsonInsertValidationSchema.safeParse({
        column: "docs.doc",
        doc: [1, 2, 3],
        additionalColumns: '{"user_id": 9}',
      }).success,
    ).toBe(false);

    expect(
      JsonInsertCodeModeValidationSchema.parse({
        table: "main",
        schema: "docs",
        column: "doc",
        data: null,
        otherColumns: null,
      }),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      data: null,
    });

    expect(
      JsonInsertPostPreprocessSchema.parse(
        preprocessJsonInsertInput(
          {
            column: "docs.doc",
            doc: [1, 2, 3],
            additionalColumns: '{"user_id": 9}',
          },
          true,
        ),
      ),
    ).toEqual({
      table: "docs",
      column: "doc",
      data: [1, 2, 3],
      otherColumns: { user_id: 9 },
    });

    const rawUpdate = {
      tbl: ["main", "docs"],
      json_column: "doc",
      jsonPath: ["  $.meta.title  "],
      newValue: null,
      where: "WHERE id = 1",
      version: '"2"',
    };
    expect(JsonUpdateValidationSchema.safeParse(rawUpdate).success).toBe(false);

    const parsedUpdate = JsonUpdateCodeModeValidationSchema.parse(rawUpdate);
    expect(parsedUpdate).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.meta.title",
      value: null,
      whereClause: "id = 1",
      expectedVersion: 2,
    });
    expect(
      preprocessJsonUpdateInput(
        preprocessJsonUpdateInput(rawUpdate, true),
        true,
      ),
    ).toEqual(preprocessJsonUpdateInput(rawUpdate, true));

    const directUpdate = {
      tbl: "docs",
      json_column: "doc",
      jsonPath: "  $.meta.title  ",
      newValue: null,
      where: "WHERE id = 1",
      version: 2,
    };
    expect(JsonUpdateValidationSchema.parse(directUpdate)).toEqual({
      table: "docs",
      column: "doc",
      path: "$.meta.title",
      value: null,
      whereClause: "id = 1",
      expectedVersion: 2,
    });
    expect(
      preprocessJsonUpdateDirectInput(
        preprocessJsonUpdateDirectInput(directUpdate),
      ),
    ).toEqual(preprocessJsonUpdateDirectInput(directUpdate));

    expect(
      JsonUpdateValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        new_value: 0,
        filter: { id: 4 },
        expectedVersion: 3n,
      }).success,
    ).toBe(false);

    expect(
      JsonUpdateValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "$.a",
        new_value: 0,
        filter: { id: 4 },
        expectedVersion: 3,
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: "$.a",
      value: 0,
      conditions: [{ column: "id", operator: "=", value: 4 }],
      expectedVersion: 3,
    });

    expect(
      JsonUpdateCodeModeValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "$.a",
        new_value: 0,
        filter: { id: 4 },
        expectedVersion: 3n,
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: "$.a",
      value: 0,
      conditions: [{ column: "id", operator: "=", value: 4 }],
      expectedVersion: 3,
    });

    expect(
      JsonUpdatePostPreprocessSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: false,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      }).success,
    ).toBe(true);
    expect(
      JsonInsertPostPreprocessSchema.safeParse({
        table: "docs",
        column: "doc",
        data: false,
      }).success,
    ).toBe(true);
  });

  it("rejects unknown keys, dirty containers, prototype pollution keys, and invalid types", () => {
    class CustomInput {
      table = "docs";
      column = "doc";
      data = {};
    }
    const protoObj = Object.create({
      table: "docs",
      column: "doc",
      data: {},
    });

    const cyclicObj: Record<string, unknown> = { a: 1 };
    cyclicObj["self"] = cyclicObj;
    const cyclicTopInsert: Record<string, unknown> = {
      table: "docs",
      column: "doc",
      data: { a: 1 },
    };
    cyclicTopInsert["self"] = cyclicTopInsert;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "doc", data: {} },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "docs", column: "doc", data: {} },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "docs", column: "doc", data: {} },
      "prototype",
      { value: 1, enumerable: false },
    );
    const nonEnumCtorUpdate = Object.defineProperty(
      { table: "docs", column: "doc", path: "$.a", value: 1 },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototypeUpdate = Object.defineProperty(
      { table: "docs", column: "doc", path: "$.a", value: 1 },
      "prototype",
      { value: 1, enumerable: false },
    );

    expect(preprocessJsonInsertDirectInput(null)).toBe(INVALID_JSON_CORE_INPUT);
    expect(preprocessJsonUpdateDirectInput(null)).toBe(INVALID_JSON_CORE_INPUT);

    for (const invalidInsert of [
      null,
      undefined,
      "docs",
      123,
      [],
      new Set(["docs"]),
      new Map([["table", "docs"]]),
      new Date(),
      /docs/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new ArrayBuffer(4),
      new DataView(new ArrayBuffer(4)),
      new CustomInput(),
      protoObj,
      cyclicTopInsert,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { table: "docs", column: "doc", data: {}, [Symbol("x")]: 1 },
      JSON.parse('{"__proto__":{"p":1},"table":"docs","column":"doc","data":{}}'),
      { table: "docs", column: "doc", data: {}, constructor: 1 },
      { table: "docs", column: "doc", data: {}, prototype: 1 },
      { table: "docs", column: "doc" },
      { table: "   ", column: "doc", data: {} },
      { table: "   ", tableName: "docs", column: "doc", data: {} },
      { table: "docs", column: "   ", data: {} },
      { table: "docs", column: "   ", col: "doc", data: {} },
      { table: "docs", schema: "   ", column: "doc", data: {} },
      { table: "docs", schema: "   ", db: "main", column: "doc", data: {} },
      { table: ["docs"], column: "doc", data: {} },
      { table: new Set(["docs"]), column: "doc", data: {} },
      { table: ["a", "b", "c"], column: "doc", data: {} },
      { table: Object.assign(["docs"], { extra: 1 }), column: "doc", data: {} },
      {
        table: Object.assign(new Set(["docs"]), { extra: 1 }),
        column: "doc",
        data: {},
      },
      { table: "docs", column: "doc", data: new Date() },
      { table: "docs", column: "doc", data: /rx/ },
      { table: "docs", column: "doc", data: new Error("err") },
      { table: "docs", column: "doc", data: new URL("https://example.com") },
      { table: "docs", column: "doc", data: new Map([["a", 1]]) },
      { table: "docs", column: "doc", data: new Set([1]) },
      { table: "docs", column: "doc", data: new Uint8Array([1]) },
      { table: "docs", column: "doc", data: new Int32Array([1]) },
      { table: "docs", column: "doc", data: new Array(2) },
      { table: "docs", column: "doc", data: cyclicObj },
      { table: "docs", column: "doc", data: cyclicArr },
      { table: "docs", column: "doc", data: Number.NaN },
      { table: "docs", column: "doc", data: { nested: Number.POSITIVE_INFINITY } },
      { table: "docs", column: "doc", data: { constructor: 1 } },
      { table: "docs", column: "doc", data: { prototype: 1 } },
      { table: "docs", column: "doc", data: JSON.parse('{"__proto__":1}') },
      { table: "docs", column: "doc", data: {}, otherColumns: new Date() },
      { table: "docs", column: "doc", data: {}, otherColumns: '{"id":1}' },
      { table: "docs", column: "doc", data: {}, otherColumns: new Map([["id", 1]]) },
      {
        table: "docs",
        column: "doc",
        data: {},
        otherColumns: Object.create({ id: 1 }),
      },
      {
        table: "docs",
        column: "doc",
        data: {},
        otherColumns: Object.assign(new Map([["id", 1]]), { extra: 1 }),
      },
      {
        table: "docs",
        column: "doc",
        data: {},
        otherColumns: new Map([["__proto__", 1]]),
      },
      {
        table: "docs",
        column: "doc",
        data: {},
        otherColumns: new Map([[Symbol("k"), 1]]),
      },
      { table: "docs", column: "doc", data: {}, otherColumns: { constructor: 1 } },
      { table: "docs", column: "doc", data: {}, otherColumns: { id: new Int32Array([1]) } },
      { table: "docs", column: "doc", data: {}, otherColumns: { id: new Array(2) } },
      { table: "docs", column: "doc", data: {}, otherColumns: { id: cyclicObj } },
      { table: "docs", column: "doc", data: {}, unknownParam: 123 },
    ]) {
      const res = JsonInsertValidationSchema.safeParse(invalidInsert);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const invalidUpdate of [
      null,
      undefined,
      "docs",
      [],
      new Set(["docs"]),
      new Map([["table", "docs"]]),
      new Date(),
      /docs/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomInput(),
      protoObj,
      nonEnumCtorUpdate,
      nonEnumPrototypeUpdate,
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        [Symbol("x")]: 1,
      },
      JSON.parse(
        '{"__proto__":{"p":1},"table":"docs","column":"doc","path":"$.a","value":1}',
      ),
      { table: "docs", column: "doc", path: "$.a", value: 1, constructor: 1 },
      { table: "docs", column: "doc", path: "$.a", value: 1, prototype: 1 },
      { table: "   ", tableName: "docs", column: "doc", path: "$.a", value: 1 },
      { table: "docs", column: "   ", col: "doc", path: "$.a", value: 1 },
      { table: "docs", schema: "   ", db: "main", column: "doc", path: "$.a", value: 1 },
      { table: "docs", column: "doc", path: ["$.a"], value: 1 },
      { table: "docs", column: "doc", path: "$.a", value: new Date() },
      { table: "docs", column: "doc", path: "$.a", value: /rx/ },
      { table: "docs", column: "doc", path: "$.a", value: new Error("err") },
      { table: "docs", column: "doc", path: "$.a", value: new URL("https://example.com") },
      { table: "docs", column: "doc", path: "$.a", value: new Set([1]) },
      { table: "docs", column: "doc", path: "$.a", value: new Map([["a", 1]]) },
      { table: "docs", column: "doc", path: "$.a", value: new Uint8Array([1]) },
      { table: "docs", column: "doc", path: "$.a", value: new Array(2) },
      { table: "docs", column: "doc", path: "$.a", value: cyclicObj },
      { table: "docs", column: "doc", path: "$.a", value: Number.NaN },
      { table: "docs", column: "doc", path: "$.a", value: { constructor: 1 } },
      { table: "docs", column: "doc", path: "$.a" },
      { table: "docs", column: "doc", path: "$.a", value: 1, conditions: [] },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: [],
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: new Map([["id", 1]]),
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: [{ column: "id", operator: "IN", value: new Set([1]) }],
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        whereClause: "   ",
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        whereClause: "   ",
        where: "id = 1",
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        where: "WHERE",
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: Object.assign([{ column: "id", operator: "=", value: 1 }], {
          extra: 1,
        }),
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: 0,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: -1,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: 1.5,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: "1",
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: 1n,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: "0x10",
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: true,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: Number.MAX_SAFE_INTEGER,
      },
      {
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        unknownParam: 123,
      },
    ]) {
      const res = JsonUpdateValidationSchema.safeParse(invalidUpdate);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badCodeMode of [
      null,
      undefined,
      new Date(),
      new URL("https://example.com"),
      cyclicTopInsert,
      nonEnumCtor,
      nonEnumPrototype,
      { table: "   ", tableName: "docs", column: "doc", data: {} },
    ]) {
      const insCmRes = JsonInsertCodeModeValidationSchema.safeParse(badCodeMode);
      expect(insCmRes.success).toBe(false);
      if (!insCmRes.success) {
        expect(
          insCmRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
      const updCmRes = JsonUpdateCodeModeValidationSchema.safeParse(badCodeMode);
      expect(updCmRes.success).toBe(false);
      if (!updCmRes.success) {
        expect(
          updCmRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    expect(
      JsonInsertSchema.safeParse({
        table: "docs",
        column: "doc",
        data: {},
        unknownParam: 123,
      }).success,
    ).toBe(false);
    expect(
      JsonInsertSchema.safeParse({
        table: ["docs"],
        column: "doc",
        data: {},
      }).success,
    ).toBe(false);
    expect(
      JsonInsertSchema.safeParse({
        table: "docs",
        column: "doc",
        data: {},
        otherColumns: new Date(),
      }).success,
    ).toBe(false);
    expect(
      JsonUpdateSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        unknownParam: 123,
      }).success,
    ).toBe(false);
    expect(
      JsonUpdateSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        expectedVersion: "1",
      }).success,
    ).toBe(false);
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("enforces strict wire schemas, happy paths, OCC, domain errors, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // Verify tools/list JSON schema exposure over live MCP transport
        const listed = await pair.client.listTools();
        const insertDef = listed.tools.find(
          (t) => t.name === "sqlite_json_insert",
        );
        const updateDef = listed.tools.find(
          (t) => t.name === "sqlite_json_update",
        );

        expect(insertDef?.inputSchema.additionalProperties).toBe(false);
        expect(insertDef?.inputSchema.properties?.["data"]?.["default"]).toBeUndefined();
        expect(insertDef?.inputSchema.properties?.["doc"]).toBeDefined();
        expect(insertDef?.inputSchema.properties?.["schema"]).toBeDefined();

        expect(updateDef?.inputSchema.additionalProperties).toBe(false);
        expect(updateDef?.inputSchema.properties?.["whereClause"]).toMatchObject(
          {
            type: "string",
            description:
              "Optional SQL WHERE clause for complex conditions (e.g. using json_extract)",
          },
        );
        expect(updateDef?.inputSchema.properties?.["newValue"]).toBeDefined();
        expect(updateDef?.inputSchema.properties?.["version"]).toBeDefined();

        // Setup test tables
        const attachTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_attach_database");
        if (attachTool === undefined) {
          throw new Error("Expected sqlite_attach_database tool definition");
        }
        const attachRes = await attachTool.handler(
          { path: ":memory:", alias: "auxdb" },
          {
            timestamp: new Date(),
            requestId: "attach-auxdb",
            scopes: ["read", "write", "admin"],
          },
        );
        expect(attachRes).toMatchObject({ success: true });
        await adapter.executeWriteQuery(
          "CREATE TABLE docs (id INTEGER PRIMARY KEY AUTOINCREMENT, doc BLOB, note TEXT, raw_blob BLOB, tags_count INTEGER GENERATED ALWAYS AS (json_array_length(doc, '$.tags')) VIRTUAL)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE auxdb.aux_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE occ_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, doc BLOB, _version INTEGER NOT NULL DEFAULT 1)",
        );
        await adapter.executeWriteQuery(
          "CREATE TRIGGER _trg_occ_docs_ver AFTER UPDATE ON occ_docs WHEN NEW._version = OLD._version BEGIN UPDATE occ_docs SET _version = OLD._version + 1 WHERE id = OLD.id; END",
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT)',
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE wr_docs (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE strict_docs (id INTEGER PRIMARY KEY, doc_text TEXT CHECK(json_valid(doc_text)), num_col INTEGER) STRICT",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE empty_docs (id INTEGER PRIMARY KEY, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_docs AS SELECT id, doc FROM docs",
        );
        if (backend === "native") {
          await adapter.executeWriteQuery(
            "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
          );
        }

        // 1. sqlite_json_insert happy paths over MCP (primitives, null, aliases, dotted, WITHOUT ROWID, STRICT, OCC, attached schema)
        const insObj = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              column: "doc",
              data: {
                title: "Hello",
                views: 1,
                tags: ["a", "b"],
                "a.b": 1,
                "first-name": "Ada",
                nullable: null,
              },
              otherColumns: {
                note: null,
                raw_blob: { type: "Buffer", data: [1, 2, 3] },
              },
            },
          }),
        );
        expect(insObj).toMatchObject({
          success: true,
          rowsAffected: 1,
          lastInsertRowid: 1,
        });

        for (const rootPayload of [null, false, 0, {}, [1, "two"]]) {
          const r = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_insert",
              arguments: {
                name: "docs",
                col: "doc",
                json: rootPayload,
                otherColumns: null,
              },
            }),
          );
          expect(r["success"]).toBe(true);
          expect(r["rowsAffected"]).toBe(1);
        }

        const insDotted = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "dot.test",
              column: "my.col",
              data: { hello: "dot" },
            },
          }),
        );
        expect(insDotted["success"]).toBe(true);

        const insWithoutRowid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "wr_docs",
              column: "doc",
              data: { wr: true },
              otherColumns: { k: "k1" },
            },
          }),
        );
        expect(insWithoutRowid["success"]).toBe(true);
        expect(insWithoutRowid["lastInsertRowid"]).toBeUndefined();

        const insOcc = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "occ_docs",
              column: "doc",
              data: {
                "a.b": 10,
                "first-name": "Grace",
                nullable: null,
                tags: ["x", "y"],
              },
            },
          }),
        );
        expect(insOcc["success"]).toBe(true);

        const insStrict = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "strict_docs",
              column: "doc_text",
              data: { strict: true },
            },
          }),
        );
        expect(insStrict["success"]).toBe(true);

        // Direct MCP calls must validate literal table/schema/column inputs deterministically
        for (const [toolName, args, expectedCode] of [
          [
            "sqlite_json_insert",
            {
              table: "auxdb",
              schema: "aux_docs",
              column: "doc",
              data: { aux: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_insert",
            {
              table: "main",
              schema: "docs",
              column: "doc",
              data: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_insert",
            {
              table: "temp",
              schema: "nonexistent_db",
              column: "doc",
              data: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_insert",
            {
              table: "docs.doc",
              column: "doc",
              data: { note: "x" },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_insert",
            {
              table: "auxdb",
              column: "aux_docs",
              data: "doc",
              otherColumns: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_insert",
            { table: "docs.doc", data: { a: 1 } },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_json_insert",
            { column: "docs.doc", data: { a: 1 } },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_json_update",
            {
              table: "main",
              schema: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_update",
            {
              table: "temp",
              schema: "nonexistent_db",
              column: "doc",
              path: "$.title",
              value: "X",
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_update",
            {
              table: "auxdb",
              schema: "aux_docs",
              column: "doc",
              path: "$",
              value: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_update",
            {
              table: "docs.doc",
              column: "$.title",
              path: "X",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_json_update",
            {
              table: "docs.doc",
              column: "$.title",
              path: "$.title",
              value: "X",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            "TABLE_NOT_FOUND",
          ],
          [
            "sqlite_json_update",
            {
              table: "docs.doc",
              path: "$.title",
              value: "X",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_json_update",
            {
              column: "docs.doc",
              path: "$.title",
              value: "X",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            "VALIDATION_ERROR",
          ],
          [
            "sqlite_json_update",
            {
              table: "auxdb",
              column: "aux_docs",
              path: "doc",
              whereClause: "$.title",
              value: "X",
            },
            "TABLE_NOT_FOUND",
          ],
        ] as const) {
          const directGated = extractToolPayload(
            await pair.client.callTool({
              name: toolName,
              arguments: { ...args },
            }),
          );
          expect(directGated["success"]).toBe(false);
          expect(directGated["code"]).toBe(expectedCode);
        }

        // 2. sqlite_json_update happy paths over MCP
        const updQuoted = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              tbl: "occ_docs",
              col: "doc",
              jsonPath: '$."first-name"',
              newValue: null,
              filter: { id: 1 },
              version: 1,
            },
          }),
        );
        expect(updQuoted).toMatchObject({ success: true, rowsAffected: 1 });

        const updArrayLast = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: "  $.tags[#-1]  ",
              value: "z",
              where: "WHERE id = 1",
              expectedVersion: 2,
            },
          }),
        );
        expect(updArrayLast).toMatchObject({ success: true, rowsAffected: 1 });

        const updMissingPath = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.doesNotExist",
              value: 42,
              whereClause: "id = 1",
            },
          }),
        );
        expect(updMissingPath["success"]).toBe(true);
        expect(updMissingPath["rowsAffected"]).toBe(0);
        expect(typeof updMissingPath["warning"]).toBe("string");

        const updEmptyTbl = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "empty_docs",
              column: "doc",
              path: "$.a",
              value: 1,
            },
          }),
        );
        expect(updEmptyTbl["success"]).toBe(true);
        expect(updEmptyTbl["rowsAffected"]).toBe(0);

        // 3. Unknown keys, empty {}, invalid inputs & domain errors return structured JSON errors over MCP
        for (const badCall of [
          { name: "sqlite_json_insert", arguments: {} },
          { name: "sqlite_json_update", arguments: {} },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              column: "doc",
              data: { ok: 1 },
              unknownParam: 123,
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              whereClause: "id = 1",
              unknownParam: 123,
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: { table: "docs", column: "doc" },
          },
          {
            name: "sqlite_json_update",
            arguments: { table: "docs", column: "doc", path: "$.title" },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              conditions: [],
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              whereClause: "   ",
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              expectedVersion: 0,
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "occ_docs",
              column: "_version",
              data: {},
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "   ",
              tableName: "docs",
              column: "doc",
              data: {},
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              schema: "   ",
              column: "doc",
              data: {},
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              column: "doc",
              data: { constructor: 1 },
            },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              column: "doc",
              data: {},
              otherColumns: { prototype: 1 },
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: { constructor: 1 },
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              whereClause: "   ",
              where: "id = 1",
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              schema: "   ",
            },
          },
        ]) {
          const res = extractToolPayload(await pair.client.callTool(badCall));
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
          if (badCall.arguments["unknownParam"] === undefined) {
            expect(res["recoverable"]).toBe(false);
          }
        }

        // Direct MCP registration rejects array/string coercions without symbol leaks
        for (const badWireCoercion of [
          {
            name: "sqlite_json_insert",
            arguments: { name: ["docs"], column: "doc", data: {} },
          },
          {
            name: "sqlite_json_insert",
            arguments: {
              table: "docs",
              column: "doc",
              data: {},
              otherColumns: '{"note":"x"}',
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: ["$.title"],
              value: "X",
            },
          },
          {
            name: "sqlite_json_update",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: "$.title",
              value: "X",
              version: "1",
            },
          },
        ]) {
          const res = extractToolPayload(
            await pair.client.callTool(badWireCoercion),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // Direct handler checks for non-JSON JS types and blank path override
        const directInsertTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_insert");
        const directUpdateTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_update");
        if (directInsertTool === undefined || directUpdateTool === undefined) {
          throw new Error("Expected json insert/update tool definitions");
        }
        for (const badDirectHandlerCall of [
          () =>
            directInsertTool.handler(null, {
              timestamp: new Date(),
              requestId: "null-ins",
              scopes: ["write"],
            }),
          () =>
            directInsertTool.handler(
              { table: "docs", column: "doc", data: new Date() },
              {
                timestamp: new Date(),
                requestId: "date-ins",
                scopes: ["write"],
              },
            ),
          () =>
            directUpdateTool.handler(
              {
                table: "docs",
                column: "doc",
                path: "   ",
                jsonPath: "$.title",
                value: "X",
              },
              {
                timestamp: new Date(),
                requestId: "blank-path-upd",
                scopes: ["write"],
              },
            ),
        ]) {
          const handlerRes = (await badDirectHandlerCall()) as Record<
            string,
            unknown
          >;
          expect(handlerRes["success"]).toBe(false);
          expect(String(handlerRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        const staleConflict = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: '$."a.b"',
              value: 20,
              conditions: [{ column: "id", operator: "=", value: 1 }],
              expectedVersion: 1,
            },
          }),
        );
        expect(staleConflict).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        const invalidPath = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: '$["first-name"]',
              value: "X",
              whereClause: "id = 1",
            },
          }),
        );
        expect(invalidPath).toMatchObject({
          success: false,
          code: "INVALID_JSON_PATH",
        });

        const strictNum = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_insert",
            arguments: {
              table: "strict_docs",
              column: "num_col",
              data: { x: 1 },
            },
          }),
        );
        expect(strictNum).toMatchObject({
          success: false,
          code: "DATATYPE_MISMATCH",
        });

        const genCol = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "tags_count",
              path: "$",
              value: 5,
              whereClause: "id = 1",
            },
          }),
        );
        expect(genCol).toMatchObject({
          success: false,
          code: "GENERATED_COLUMN_MODIFICATION",
        });

        const viewErr = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "v_docs",
              column: "doc",
              path: "$.title",
              value: "X",
              whereClause: "id = 1",
            },
          }),
        );
        expect(viewErr).toMatchObject({
          success: false,
          code: "VIEW_MODIFICATION_FAILED",
        });

        const unsafeWhere = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_update",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.title",
              value: "X",
              whereClause: "1=1; DROP TABLE docs",
            },
          }),
        );
        expect(unsafeWhere).toMatchObject({
          success: false,
          code: "UNSAFE_WHERE_CLAUSE",
        });

        if (backend === "native") {
          const ftsErr = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_insert",
              arguments: {
                table: "docs_fts",
                column: "title",
                data: { a: 1 },
              },
            }),
          );
          expect(ftsErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 4. Code Mode parity
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmInsert = await api.json.insert("auxdb", "aux_docs", "doc", {
          viaCodeMode: true,
        });
        expect(cmInsert).toMatchObject({ success: true, rowsAffected: 1 });

        const cmInsertSwapped = await api.json.insert({
          table: "auxdb",
          schema: "aux_docs",
          column: "doc",
          data: { aux: 1 },
        });
        expect(cmInsertSwapped).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmInsertDotted = (await api.json.insert("docs.doc", {
          cmDotted: true,
        })) as Record<string, unknown>;
        expect(cmInsertDotted).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmInsertColDerived = await api.json.insert({
          column: "docs.doc",
          data: { cmColDerived: true },
        });
        expect(cmInsertColDerived).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmUpdateDotted = await api.json.update(
          "docs.doc",
          "$.cmDotted",
          false,
          { id: cmInsertDotted["lastInsertRowid"] },
        );
        expect(cmUpdateDotted).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmUpdateAttached = await api.json.update(
          "auxdb",
          "aux_docs",
          "doc",
          "$.viaCodeMode",
          false,
        );
        expect(cmUpdateAttached).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmUpdate = await api.json.update(
          "occ_docs",
          "doc",
          '$."a.b"',
          99,
          { id: 1 },
          3,
        );
        expect(cmUpdate).toMatchObject({ success: true, rowsAffected: 1 });

        const cmUnknownInsert = await (
          api.json.insert as (...args: unknown[]) => Promise<unknown>
        )({
          table: "docs",
          column: "doc",
          data: { ok: 1 },
          unknownParam: 123,
        });
        expect(cmUnknownInsert).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        const cmUnknownUpdate = await (
          api.json.update as (...args: unknown[]) => Promise<unknown>
        )({
          table: "docs",
          column: "doc",
          path: "$.title",
          value: "X",
          whereClause: "id = 1",
          unknownParam: 123,
        });
        expect(cmUnknownUpdate).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
