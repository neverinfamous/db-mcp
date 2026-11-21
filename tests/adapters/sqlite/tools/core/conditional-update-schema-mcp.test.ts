/**
 * Core Conditional Update Dual-Schema and MCP Transport Contract Tests
 *
 * Verifies:
 * - Pure top-level `.strict()` ZodObject registration schema (`ConditionalUpdateSchema`)
 *   with complete `z.toJSONSchema(..., { io: "input" })` metadata exposure
 * - Handler validation schema (`ConditionalUpdateValidationSchema`): aliases,
 *   tuple/Set/Map containers, JSON-string coercion, inline `expectedVersion`
 *   extraction, qualified-column inference, XOR checks, idempotency, and
 *   non-plain/dirty container rejection
 * - End-to-end MCP `tools/list`, `tools/call` across both `native` and `wasm`
 *   backends (including SpatiaLite/SQLite system guards, views, virtual/shadow
 *   tables, generated columns, OCC conflicts, and atomic multi-row behavior),
 *   and Code Mode parity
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
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  CONDITIONAL_UPDATE_ALIAS_MAP,
  ConditionalUpdateCodeModeValidationSchema,
  ConditionalUpdateDirectPostPreprocessSchema,
  ConditionalUpdateOutputSchema,
  ConditionalUpdatePostPreprocessSchema,
  ConditionalUpdateSchema,
  ConditionalUpdateValidationSchema,
  preprocessConditionalUpdateDirectInput,
  preprocessConditionalUpdateInput,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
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

const EXPECTED_CONDITIONAL_UPDATE_PROPS = [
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
  "rowId",
  "id",
  "row_id",
  "idColumn",
  "id_column",
  "column",
  "columnName",
  "pk",
  "primaryKey",
  "data",
  "values",
  "set",
  "updates",
  "expectedVersion",
  "expected_version",
  "version",
] as const;

describe("ConditionalUpdate Dual-Schema Contract", () => {
  it("exposes pure top-level strict ZodObject JSON Schema with descriptions and zero defaults", () => {
    expect(ConditionalUpdateSchema._zod.def.type).toBe("object");
    expect(ConditionalUpdateDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(ConditionalUpdatePostPreprocessSchema._zod.def.type).toBe("object");

    const jsonSchema = z.toJSONSchema(ConditionalUpdateSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.required).toBeUndefined();

    const props = isRecord(jsonSchema.properties) ? jsonSchema.properties : {};
    expect(Object.keys(props).sort()).toEqual(
      [...EXPECTED_CONDITIONAL_UPDATE_PROPS].sort(),
    );

    for (const key of EXPECTED_CONDITIONAL_UPDATE_PROPS) {
      const prop = props[key];
      expect(
        isRecord(prop) &&
          typeof prop["description"] === "string" &&
          prop["description"].length > 0,
      ).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }

    expect(props["rowId"]).toMatchObject({
      description: "Primary key or rowid value of the row",
      type: ["number", "string"],
    });
    expect(props["data"]).toMatchObject({
      description: "Column-value pairs to update",
      type: "object",
    });
    expect(props["expectedVersion"]).toMatchObject({
      description: "The _version value expected to be currently in the database",
      type: "integer",
      maximum: Number.MAX_SAFE_INTEGER,
    });
  });

  it("validates Direct MCP literally while gating Code Mode containers, coercions, inline expectedVersion, and omitted-table inference", () => {
    expect(Object.keys(CONDITIONAL_UPDATE_ALIAS_MAP)).toEqual([
      "tableName",
      "table_name",
      "name",
      "tbl",
      "database",
      "db",
      "alias",
      "condition",
      "filter",
      "where_clause",
      "where",
      "id",
      "row_id",
      "id_column",
      "column",
      "columnName",
      "pk",
      "primaryKey",
      "values",
      "set",
      "updates",
      "version",
      "expected_version",
    ]);

    const directSamples: unknown[] = [
      {
        tableName: "items",
        database: "main",
        id: 5,
        id_column: "item_id",
        values: { label: "renamed" },
        version: 2,
      },
      {
        table: "items",
        where: "WHERE id = 1",
        set: { status: "active" },
        expected_version: 4,
        rowId: null,
        schema: null,
      },
      {
        tbl: "items",
        filter: { code: "A1" },
        updates: { label: "mapped" },
        expectedVersion: -0,
      },
      {
        table: "items",
        condition: '[{"column":"id","operator":"=","value":4}]',
        data: { label: "json_cond", created_at: new Date("2026-06-15T10:00:00.000Z") },
        expectedVersion: 1,
      },
      {
        table: "items",
        conditions: "id = 5",
        data: { label: "raw_cond" },
        expectedVersion: 1,
      },
      {
        table: "items",
        tableName: "   ",
        rowId: -0,
        idColumn: "id",
        column: "   ",
        data: { label: "zero" },
        expectedVersion: 0,
      },
    ];
    for (const raw of directSamples) {
      const once = ConditionalUpdateValidationSchema.parse(raw);
      const twice = ConditionalUpdateValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(ConditionalUpdateSchema.parse(once)).toEqual(once);
    }

    expect(
      ConditionalUpdateValidationSchema.parse({
        tableName: "items",
        database: "main",
        id: 5,
        id_column: "item_id",
        values: { label: "renamed" },
        version: 2,
      }),
    ).toEqual({
      table: "main.items",
      rowId: 5,
      idColumn: "item_id",
      data: { label: "renamed" },
      expectedVersion: 2,
    });

    expect(
      ConditionalUpdateValidationSchema.parse({
        table: "items",
        rowId: -0,
        data: { label: "zero" },
        expectedVersion: -0,
      }),
    ).toEqual({
      table: "items",
      rowId: 0,
      data: { label: "zero" },
      expectedVersion: 0,
    });

    expect(
      ConditionalUpdateValidationSchema.parse({
        table: "items",
        whereClause: '{"id": 1}',
        data: { label: "literal_where" },
        expectedVersion: 1,
      }),
    ).toEqual({
      table: "items",
      whereClause: '{"id": 1}',
      data: { label: "literal_where" },
      expectedVersion: 1,
    });

    const firstDirect = preprocessConditionalUpdateDirectInput({
      name: "items",
      db: "main",
      where: "WHERE id = 1",
      pk: "id",
      values: { label: "idem" },
      version: 1,
    });
    expect(preprocessConditionalUpdateDirectInput(firstDirect)).toEqual(
      firstDirect,
    );

    // Direct MCP rejects Code Mode containers, JSON string data, inline expectedVersion,
    // string/BigInt expectedVersion, BigInt rowId, omitted-table inference, and blank overrides
    for (const cmOnlyInput of [
      { table: ["items"], rowId: 1, data: { label: "x" }, expectedVersion: 1 },
      {
        tbl: ["temp", "items"],
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: new Set(["items"]),
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      new Map<string, unknown>([
        ["table", "items"],
        ["rowId", 1],
        ["data", { label: "x" }],
        ["expectedVersion", 1],
      ]),
      {
        table: "items",
        rowId: 1,
        set: '{"status":"active"}',
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        updates: new Map([["label", "mapped"]]),
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "inline", expectedVersion: 2 },
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "str_ver" },
        expectedVersion: "2",
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "bigint_ver" },
        expectedVersion: 4n,
      },
      {
        table: "items",
        row_id: 9007199254740993n,
        data: { label: "bigint_id" },
        expectedVersion: 1,
      },
      {
        schema: "main",
        columnName: "main.items.item_id",
        row_id: 9,
        data: { label: "inferred" },
        expectedVersion: 3,
      },
      {
        table: "items",
        filter: new Map([["id", 1]]),
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        whereClause: { id: 1 },
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        idColumn: ["id"],
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "   ",
        name: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        schema: "",
        db: "main",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        idColumn: "   ",
        pk: "id",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: new Set(["x"]) },
        expectedVersion: 1,
      },
    ]) {
      expect(
        ConditionalUpdateValidationSchema.safeParse(cmOnlyInput).success,
      ).toBe(false);
    }

    for (const badReg of [
      { table: ["items"], rowId: 1, data: { label: "x" }, expectedVersion: 1 },
      { table: "items", rowId: 1n, data: { label: "x" }, expectedVersion: 1 },
      { table: "items", rowId: 1, data: '{"label":"x"}', expectedVersion: 1 },
      { table: "items", rowId: 1, data: { label: "x" }, expectedVersion: "2" },
      { table: "items", rowId: 1, data: { label: "x" }, expectedVersion: 2n },
      { table: "items", rowId: 1, data: { label: "x" }, expectedVersion: true },
      { table: "items", rowId: 1, data: { label: "x" }, expectedVersion: {} },
      { table: "items", idColumn: ["id"], rowId: 1, data: { label: "x" }, expectedVersion: 1 },
      { table: "items", rowId: 1, data: new Date(), expectedVersion: 1 },
      { table: "items", rowId: 1, data: new URL("https://example.com"), expectedVersion: 1 },
      { table: "items", rowId: 1, data: new Set(["x"]), expectedVersion: 1 },
      { table: "items", rowId: 1, data: ["x"], expectedVersion: 1 },
      { table: "items", rowId: 1, data: { [Symbol("k")]: 1 }, expectedVersion: 1 },
      { table: "items", rowId: 1, data: { label: new Set(["x"]) }, expectedVersion: 1 },
      { table: "items", rowId: 1, data: { label: new Int32Array([1, 2]) }, expectedVersion: 1 },
      { table: "items", rowId: 1, values: new Map([["label", "x"]]), expectedVersion: 1 },
      new URL("https://example.com"),
    ]) {
      expectNoSymbolLeak(ConditionalUpdateSchema, badReg);
    }

    // Code Mode retains tuples, Sets, Maps, JSON string data, inline expectedVersion,
    // string/BigInt expectedVersion, BigInt rowId, omitted-table inference, and JSON whereClause
    expect(
      ConditionalUpdateCodeModeValidationSchema.parse({
        tableName: "items",
        database: "main",
        id: 5,
        id_column: "item_id",
        values: { label: "renamed" },
        version: "2",
      }),
    ).toEqual({
      table: "main.items",
      rowId: 5,
      idColumn: "item_id",
      data: { label: "renamed" },
      expectedVersion: 2,
    });

    expect(
      ConditionalUpdateCodeModeValidationSchema.parse({
        tbl: ["temp", "items"],
        where: "WHERE id = 1",
        set: '{"status":"active"}',
        expected_version: 4n,
        rowId: null,
        schema: null,
      }),
    ).toEqual({
      table: "temp.items",
      whereClause: "id = 1",
      data: { status: "active" },
      expectedVersion: 4,
    });

    expect(
      ConditionalUpdateCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table_name", new Set(["items"])],
          ["alias", "main"],
          ["filter", new Map<string, unknown>([["code", "A1"]])],
          [
            "updates",
            new Map<string, unknown>([
              ["label", "mapped"],
              ["expectedVersion", 7],
            ]),
          ],
        ]),
      ),
    ).toEqual({
      table: "main.items",
      conditions: [{ column: "code", operator: "=", value: "A1" }],
      data: { label: "mapped" },
      expectedVersion: 7,
    });

    // Qualified idColumn table inference + inline expected_version
    expect(
      ConditionalUpdateCodeModeValidationSchema.parse({
        columnName: "main.items.item_id",
        row_id: 9n,
        data: { label: "inferred", expected_version: "3" },
      }),
    ).toEqual({
      table: "main.items",
      idColumn: "main.items.item_id",
      rowId: 9n,
      data: { label: "inferred" },
      expectedVersion: 3,
    });

    // Negative zero normalization on expectedVersion
    expect(
      ConditionalUpdateCodeModeValidationSchema.parse({
        table: "items",
        rowId: 1,
        data: { label: "zero" },
        expectedVersion: -0,
      }),
    ).toEqual({
      table: "items",
      rowId: 1,
      data: { label: "zero" },
      expectedVersion: 0,
    });

    // Idempotency of validation schema and preprocessor
    const firstPass = ConditionalUpdateCodeModeValidationSchema.parse({
      name: "items",
      where_clause: '{"id": 1}',
      values: { label: "idem" },
      version: 1,
    });
    expect(ConditionalUpdateCodeModeValidationSchema.parse(firstPass)).toEqual(
      firstPass,
    );
    expect(preprocessConditionalUpdateInput(firstPass)).toEqual(firstPass);
  });

  it("rejects non-plain inputs, dirty containers, unknown keys, manual _version, bad expectedVersion, and XOR violations", () => {
    const dirtyArr = Object.assign(["main", "items"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["items"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["label", "x"]]), { extra: 1 });
    const dirtyFilter = Object.assign([{ column: "id", operator: "=", value: 1 }], {
      extra: 1,
    });
    const protoData: Record<string, unknown> = JSON.parse(
      '{"label":"x","__proto__":{"polluted":true}}',
    );
    const protoTop: Record<string, unknown> = JSON.parse(
      '{"table":"items","rowId":1,"expectedVersion":1,"data":{"label":"x"},"__proto__":{"polluted":true}}',
    );
    const ctorOwnObj: Record<string, unknown> = {
      table: "items",
      rowId: 1,
      data: { label: "x" },
      expectedVersion: 1,
    };
    Object.defineProperty(ctorOwnObj, "constructor", {
      value: "evil",
      enumerable: true,
    });
    const prototypeOwnObj: Record<string, unknown> = {
      table: "items",
      rowId: 1,
      data: { label: "x" },
      expectedVersion: 1,
    };
    Object.defineProperty(prototypeOwnObj, "prototype", {
      value: { polluted: true },
      enumerable: true,
    });
    const cyclicTop: Record<string, unknown> = {
      table: "items",
      rowId: 1,
      data: { label: "x" },
      expectedVersion: 1,
    };
    cyclicTop["self"] = cyclicTop;
    const sparseArr: unknown[] = [];
    sparseArr[1] = "x";

    class CustomBox {
      table = "items";
    }

    for (const bad of [
      null,
      undefined,
      "items",
      123,
      123n,
      Symbol("top"),
      () => "items",
      [],
      ["items"],
      new Set(["items"]),
      new Map([["table", "items"]]),
      new Date(),
      /items/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      Object.create(null),
      // Missing required / XOR violations
      {},
      { table: "items", data: { label: "x" }, expectedVersion: 1 },
      {
        table: "items",
        rowId: 1,
        conditions: [{ column: "id", operator: "=", value: 1 }],
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        whereClause: "id = 1",
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        conditions: [],
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        whereClause: "WHERE   ",
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "   ",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        idColumn: "   ",
        data: { label: "x" },
        expectedVersion: 1,
      },
      // Bad / manual _version / empty data
      {
        table: "items",
        rowId: 1,
        data: {},
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: undefined },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: { _version: 2 },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: { '"_VERSION"': 2, label: "x" },
        expectedVersion: 1,
      },
      // Inline single-key expectedVersion must not create empty data
      {
        table: "items",
        rowId: 1,
        data: { expectedVersion: 1 },
      },
      // Invalid expectedVersion
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: null,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: "",
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1.5,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: "0x10",
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: true,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: { v: 1 },
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: Number.MAX_SAFE_INTEGER,
      },
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 9007199254740993n,
      },
      // Unknown keys / dirty containers / Symbols / __proto__ / constructor / prototype / cycles
      {
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
        bogusParam: true,
      },
      {
        table: dirtyArr,
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: sparseArr,
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: dirtySet,
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: dirtyMap,
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: new Date(),
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: new URL("https://example.com"),
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: ["x"],
        expectedVersion: 1,
      },
      {
        table: "items",
        conditions: dirtyFilter,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: new Date(),
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: protoData,
        expectedVersion: 1,
      },
      protoTop,
      ctorOwnObj,
      prototypeOwnObj,
      cyclicTop,
      {
        [Symbol("bad")]: 1,
        table: "items",
        rowId: 1,
        data: { label: "x" },
        expectedVersion: 1,
      },
      {
        table: "items",
        rowId: 1,
        data: new Set(["x"]),
        expectedVersion: 1,
      },
    ]) {
      expectNoSymbolLeak(ConditionalUpdateValidationSchema, bad);
      expectNoSymbolLeak(ConditionalUpdateCodeModeValidationSchema, bad);
    }

    for (const badDirectData of [
      { table: "items", rowId: 1, data: '{"label":"x"}', expectedVersion: 1 },
      { table: "items", rowId: 1, data: dirtyMap, expectedVersion: 1 },
      { table: "items", rowId: 1, data: new Date(), expectedVersion: 1 },
      { table: "items", rowId: 1, data: new Set(["x"]), expectedVersion: 1 },
      { table: "items", rowId: 1, data: ["x"], expectedVersion: 1 },
      { table: "items", rowId: 1, data: { label: sparseArr }, expectedVersion: 1 },
    ]) {
      expectNoSymbolLeak(
        ConditionalUpdateDirectPostPreprocessSchema,
        badDirectData,
      );
    }
    expectNoSymbolLeak(ConditionalUpdateSchema, protoTop);
    expectNoSymbolLeak(ConditionalUpdateSchema, ctorOwnObj);
    expectNoSymbolLeak(ConditionalUpdateSchema, prototypeOwnObj);
  });
});

for (const backend of ["native", "wasm"] as const) {
  describe(`${backend} SQLite MCP E2E and Code Mode parity for sqlite_conditional_update`, () => {
    let adapter: SqliteAdapter | undefined;
    let mcpServer: McpServer | undefined;
    let client: Client | undefined;
    let toolDefs = new Map<string, ToolDefinition>();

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
        CREATE TABLE items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          val TEXT,
          batch TEXT DEFAULT 'b1'
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO items (id, name, val, batch) VALUES
          (1, 'alpha', 'v1', 'g1'),
          (2, 'beta', 'v1', 'g1'),
          (3, 'gamma', 'v1', 'g2')
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE unversioned_items (
          id INTEGER PRIMARY KEY,
          name TEXT
        )
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO unversioned_items (id, name) VALUES (1, 'plain')`,
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.test" (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          "my.col" TEXT
        )
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" (id, "my.col") VALUES (1, 'dotted')`,
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE kv_items (
          k TEXT PRIMARY KEY,
          v TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO kv_items (k, v) VALUES ('k1', 'one')`,
      );
      await adapter.executeWriteQuery(`
        CREATE TABLE gen_items (
          id INTEGER PRIMARY KEY,
          val TEXT NOT NULL,
          doubled TEXT GENERATED ALWAYS AS (val || '_2') STORED
        )
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO gen_items (id, val) VALUES (1, 'seed')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIEW items_view AS SELECT id, name FROM items`,
      );
      if (backend === "native") {
        await adapter.executeWriteQuery(
          `CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)`,
        );
      }
      await adapter.executeWriteQuery(
        `CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, ref TEXT)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE geometry_columns (f_table_name TEXT, f_geometry_column TEXT)`,
      );

      for (const tbl of [
        "items",
        "dot.test",
        "kv_items",
        "gen_items",
      ] as const) {
        const en = await adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_enable_versioning")
          ?.handler({ table: tbl }, {
            timestamp: new Date(),
            requestId: "setup",
            scopes: ["read", "write", "admin"],
          } as never);
        expect(isRecord(en) && en["success"] === true).toBe(true);
      }

      toolDefs = new Map(
        adapter.getToolDefinitions().map((def) => [def.name, def]),
      );

      mcpServer = new McpServer({
        name: `test-core-p7-${backend}`,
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
        name: `test-client-p7-${backend}`,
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

    it("exposes complete strict MCP tools/list definition and rejects unknown/invalid-type registration inputs", async () => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      const listed = await client.listTools();
      const tool = listed.tools.find(
        (t) => t.name === "sqlite_conditional_update",
      );

      expect(tool).toBeDefined();
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      expect(
        Object.keys(tool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([...EXPECTED_CONDITIONAL_UPDATE_PROPS].sort());

      const badParam = await callMcp("sqlite_conditional_update", {
        table: "items",
        rowId: 1,
        data: { val: "x" },
        expectedVersion: 1,
        bogusParam: 1,
      });
      expect(ConditionalUpdateOutputSchema.parse(badParam)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const badFloatVer = await callMcp("sqlite_conditional_update", {
        table: "items",
        rowId: 1,
        data: { val: "x" },
        expectedVersion: 1.5,
      });
      expect(ConditionalUpdateOutputSchema.parse(badFloatVer)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      // Code Mode containers, JSON string data, and scalar coercions rejected at MCP boundary without sentinel leaks
      for (const cmBoundaryArgs of [
        { table: ["items"], rowId: 1, data: { val: "x" }, expectedVersion: 1 },
        { table: "items", rowId: 1, data: '{"val":"x"}', expectedVersion: 1 },
        { table: "items", rowId: 1, data: { val: "x" }, expectedVersion: "1" },
        {
          table: "items",
          idColumn: ["id"],
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 1,
        },
      ]) {
        const cmRejected = await client.callTool({
          name: "sqlite_conditional_update",
          arguments: cmBoundaryArgs,
        });
        expect(cmRejected.isError).toBe(true);
        const parsedRejected = extractToolPayload(cmRejected);
        expect(parsedRejected["code"]).toBe("VALIDATION_ERROR");
        expect(String(parsedRejected["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
      }
    });

    it("executes sqlite_conditional_update happy paths, aliases, conflicts, system guards, and validation errors over MCP", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      // 1. rowId + expectedVersion update
      const upd1 = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          table: "items",
          rowId: 1,
          data: { val: "v2" },
          expectedVersion: 1,
        }),
      );
      expect(upd1).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 2,
        newVersion: 2,
      });
      expect(upd1.rows?.[0]?.["val"]).toBe("v2");

      // 2. Direct MCP documented aliases (literal objects and numeric expected_version)
      const upd2 = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          tableName: "items",
          database: "main",
          id: 1,
          pk: "id",
          values: { val: "v3" },
          expected_version: 2,
        }),
      );
      expect(upd2).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 3,
        newVersion: 3,
      });

      // 3. conditions object + whereClause ("WHERE ...")
      const upd3 = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          table: "items",
          conditions: { id: 2 },
          set: { val: "v2_cond" },
          version: 1,
        }),
      );
      expect(upd3).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 2,
      });

      const upd4 = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          table: "items",
          where: "WHERE id = 3",
          updates: { val: "v2_where" },
          expected_version: 1,
        }),
      );
      expect(upd4).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 2,
      });

      // 4. Dotted table & column + WITHOUT ROWID string PK
      const updDot = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          table: "dot.test",
          rowId: 1,
          data: { "my.col": "dotted_v2" },
          expectedVersion: 1,
        }),
      );
      expect(updDot).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 2,
      });

      const updKv = ConditionalUpdateOutputSchema.parse(
        await callMcp("sqlite_conditional_update", {
          table: "kv_items",
          rowId: "k1",
          idColumn: "k",
          data: { v: "two" },
          expectedVersion: 1,
        }),
      );
      expect(updKv).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 2,
      });

      // 5. Version conflict & atomic mixed-version multi-row conflict
      const rawConflictSingle = await callMcp("sqlite_conditional_update", {
        table: "items",
        rowId: 1,
        data: { val: "stale" },
        expectedVersion: 1,
      });
      const conflictSingle =
        ConditionalUpdateOutputSchema.parse(rawConflictSingle);
      expect(conflictSingle).toMatchObject({
        success: false,
        code: "CONFLICT_ERROR",
        details: {
          table: "items",
          expectedVersion: 1,
          currentVersion: 3,
        },
      });

      // batch = 'g1' has id=1 (_version=3) and id=2 (_version=2); expecting 3 must fail atomically
      const rawConflictMixed = await callMcp("sqlite_conditional_update", {
        table: "items",
        conditions: { batch: "g1" },
        data: { val: "must_not_apply" },
        expectedVersion: 3,
      });
      const conflictMixed =
        ConditionalUpdateOutputSchema.parse(rawConflictMixed);
      expect(conflictMixed).toMatchObject({
        success: false,
        code: "CONFLICT_ERROR",
      });
      const checkRow1 = await adapter.executeReadQuery(
        "SELECT val, _version FROM items WHERE id = 1",
      );
      expect(checkRow1.rows?.[0]?.["val"]).toBe("v3");
      expect(checkRow1.rows?.[0]?.["_version"]).toBe(3);

      // 6. Domain errors: missing row, missing table, missing column, generated column, unsafe WHERE, unversioned
      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            rowId: 9999,
            data: { val: "x" },
            expectedVersion: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "ROW_NOT_FOUND" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "no_such_table",
            rowId: 1,
            data: { val: "x" },
            expectedVersion: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            rowId: 1,
            idColumn: "no_col",
            data: { val: "x" },
            expectedVersion: 3,
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            rowId: 1,
            data: { no_col: "x" },
            expectedVersion: 3,
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "gen_items",
            rowId: 1,
            data: { doubled: "illegal" },
            expectedVersion: 1,
          }),
        ),
      ).toMatchObject({
        success: false,
        code: "GENERATED_COLUMN_MODIFICATION",
      });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            whereClause: "1=1; DROP TABLE items",
            data: { val: "x" },
            expectedVersion: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "UNSAFE_WHERE_CLAUSE" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "unversioned_items",
            rowId: 1,
            data: { name: "x" },
            expectedVersion: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "CONFIG_ERROR" });

      // 7. System tables (SQLite + SpatiaLite), views, virtual and shadow tables
      for (const sysTbl of ["sqlite_master", "spatial_ref_sys", "geometry_columns"]) {
        const sysErr = ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: sysTbl,
            rowId: 1,
            data: { x: 1 },
            expectedVersion: 1,
          }),
        );
        expect(sysErr).toMatchObject({ success: false, code: "CONFIG_ERROR" });
        expect(sysErr.error).toContain("system table");
      }

      const nonStdTables =
        backend === "native"
          ? ["items_view", "docs_fts", "docs_fts_config"]
          : ["items_view"];
      for (const tbl of nonStdTables) {
        expect(
          ConditionalUpdateOutputSchema.parse(
            await callMcp("sqlite_conditional_update", {
              table: tbl,
              rowId: 1,
              data: { x: 1 },
              expectedVersion: 1,
            }),
          ),
        ).toMatchObject({ success: false, code: "CONFIG_ERROR" });
      }

      // 8. Structured handler-side validation errors with recoverable: false
      for (const badArgs of [
        {},
        { table: "items", rowId: 1, data: { val: "x" } },
        { table: "items", data: { val: "x" }, expectedVersion: 1 },
        {
          table: "items",
          rowId: 1,
          conditions: { id: 1 },
          data: { val: "x" },
          expectedVersion: 1,
        },
        {
          table: "items",
          rowId: 1,
          whereClause: "id = 1",
          data: { val: "x" },
          expectedVersion: 1,
        },
        {
          table: "items",
          rowId: 1,
          data: { _version: 5 },
          expectedVersion: 3,
        },
        {
          table: "items",
          rowId: 1,
          data: {},
          expectedVersion: 3,
        },
      ]) {
        expect(
          ConditionalUpdateOutputSchema.parse(
            await callMcp("sqlite_conditional_update", badArgs),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          recoverable: false,
        });
      }

      // 9. Deterministic direct MCP rejection of Code Mode swapping/positional inputs
      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            idColumn: "main",
            rowId: 1,
            data: { val: "x" },
            expectedVersion: 3,
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      expect(
        ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", {
            table: "items",
            idColumn: "no_col",
            rowId: "name",
            data: { val: "x" },
            expectedVersion: 3,
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      for (const literalMissingTable of [
        {
          table: "main",
          schema: "items",
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
        },
        {
          table: "main",
          idColumn: "items",
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
        },
        {
          table: "items.id",
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
        },
        {
          table: "items.main",
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
        },
      ]) {
        expect(
          ConditionalUpdateOutputSchema.parse(
            await callMcp("sqlite_conditional_update", literalMissingTable),
          ),
        ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
      }

      // Direct MCP rejects inline expectedVersion, omitted-table inference, blank overrides, empty schema, and JSON whereClause
      for (const directInvalid of [
        {
          table: "items",
          rowId: 1,
          data: { val: "leak", expectedVersion: 3 },
        },
        {
          schema: "main",
          idColumn: "items.id",
          rowId: 1,
          data: { val: "leak" },
          expectedVersion: 3,
        },
        {
          table: "   ",
          tableName: "items",
          rowId: 1,
          data: { val: "leak" },
          expectedVersion: 3,
        },
        {
          table: "items",
          schema: "",
          rowId: 1,
          data: { val: "leak" },
          expectedVersion: 3,
        },
        {
          table: "items",
          whereClause: '{"id": 1}',
          data: { val: "leak" },
          expectedVersion: 3,
        },
      ]) {
        const res = ConditionalUpdateOutputSchema.parse(
          await callMcp("sqlite_conditional_update", directInvalid),
        );
        expect(res.success).toBe(false);
      }

      // 10. Direct handler hardening checks & Code Mode parity
      const updateHandler = toolDefs.get("sqlite_conditional_update")?.handler;
      expect(updateHandler).toBeDefined();

      const ctx = {
        timestamp: new Date(),
        requestId: "test-req",
        scopes: ["read", "write", "admin"],
      } as never;

      const cmCtx = {
        timestamp: new Date(),
        requestId: "test-req-cm",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never;
      const cyclicRaw: Record<string, unknown> = {
        table: "items",
        rowId: 1,
        data: { val: "x" },
        expectedVersion: 3,
      };
      cyclicRaw["self"] = cyclicRaw;

      for (const badRaw of [
        null,
        undefined,
        { collection: "items", rowId: 1, data: { val: "x" }, expectedVersion: 3 },
        {
          table: Object.assign(["main", "items"], { extra: 1 }),
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
        },
        {
          table: "items",
          rowId: 1,
          data: Object.assign(new Map([["val", "x"]]), { extra: 1 }),
          expectedVersion: 3,
        },
        {
          table: "items",
          rowId: 1,
          data: { val: "x" },
          expectedVersion: 3,
          bogusParam: 1,
        },
        new Date(),
        new URL("https://example.com"),
        cyclicRaw,
      ]) {
        const res = (await updateHandler?.(badRaw, ctx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);

        const cmBadRes = (await updateHandler?.(badRaw, cmCtx)) as Record<
          string,
          unknown
        >;
        expect(cmBadRes["success"]).toBe(false);
        expect(cmBadRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(cmBadRes["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
      }

      const api = createSqliteApi(adapter.getToolDefinitions(), ctx);
      const cmRes = (await api.core["conditionalUpdate"]?.(
        "items",
        1,
        { val: "cm_v4" },
        3,
      )) as Record<string, unknown>;
      expect(cmRes).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 4,
        newVersion: 4,
      });

      const cmSwapped = (await api.core["conditionalUpdate"]?.({
        table: "main",
        schema: "items",
        rowId: 1,
        data: { val: "cm_v5" },
        expectedVersion: 4,
      })) as Record<string, unknown>;
      expect(cmSwapped).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 5,
        newVersion: 5,
      });

      const cmInlineJson = (await api.core["conditionalUpdate"]?.({
        idColumn: "items.id",
        rowId: 1,
        values: '{"val":"cm_v6","expectedVersion":5}',
      })) as Record<string, unknown>;
      expect(cmInlineJson).toMatchObject({
        success: true,
        rowsAffected: 1,
        currentVersion: 6,
        newVersion: 6,
      });
    });
  });
}
