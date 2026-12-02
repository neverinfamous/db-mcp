/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_upsert` and `sqlite_batch_insert`
 * across both Native and WASM SQLite adapters.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  BatchInsertCodeModeValidationSchema,
  BatchInsertDirectPostPreprocessSchema,
  BatchInsertPostPreprocessSchema,
  BatchInsertSchema,
  BatchInsertValidationSchema,
  UpsertCodeModeValidationSchema,
  UpsertDirectPostPreprocessSchema,
  UpsertPostPreprocessSchema,
  UpsertSchema,
  UpsertValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function expectNoSymbolLeak(schema: z.ZodType, payload: unknown): void {
  const parsed = schema.safeParse(payload);
  expect(parsed.success).toBe(false);
  if (!parsed.success) {
    expect(parsed.error.message).not.toMatch(/received symbol/i);
  }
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

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-upsert-batch-native-"),
    );
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: path.join(tempDir, "test.db"),
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  }
  const adapter = new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-upsert-batch-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("core"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "upsert-batch-test-client",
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

afterEach(() => {
  clearToolScopes();
});

describe("sqlite_upsert and sqlite_batch_insert dual schemas", () => {
  it("keeps registration schemas as pure strict ZodObjects with complete JSON Schema properties and zero defaults", () => {
    expect(UpsertSchema).toBeInstanceOf(z.ZodObject);
    expect(UpsertDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(UpsertPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(BatchInsertSchema).toBeInstanceOf(z.ZodObject);
    expect(BatchInsertDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(BatchInsertPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const upsertJson = z.toJSONSchema(UpsertSchema, { io: "input" });
    expect(upsertJson.additionalProperties).toBe(false);
    expect(Object.keys(upsertJson.properties ?? {}).sort()).toEqual([
      "alias",
      "conflictColumn",
      "conflictColumns",
      "conflict_column",
      "conflict_columns",
      "data",
      "database",
      "db",
      "expectedVersion",
      "expected_version",
      "item",
      "name",
      "onConflict",
      "on_conflict",
      "record",
      "returning",
      "row",
      "schema",
      "table",
      "tableName",
      "table_name",
      "tbl",
      "updateColumn",
      "updateColumns",
      "update_column",
      "update_columns",
      "values",
      "version",
    ]);

    for (const [key, prop] of Object.entries(upsertJson.properties ?? {})) {
      if (!isRecord(prop)) {
        throw new Error(`Expected JSON Schema object for UpsertSchema.${key}`);
      }
      expect(typeof prop["description"]).toBe("string");
      expect(prop["default"]).toBeUndefined();
    }

    expect(upsertJson.properties?.["table"]).toEqual({
      description: "Table name",
      type: "string",
    });
    expect(upsertJson.properties?.["data"]).toEqual({
      description: "Column-value pairs to insert",
      type: "object",
      propertyNames: { type: "string" },
      additionalProperties: {},
    });
    expect(upsertJson.properties?.["conflictColumns"]).toEqual({
      description:
        "Columns that form the unique constraint (ON CONFLICT). If omitted, falls back to INSERT OR REPLACE.",
      anyOf: [
        { type: "array", items: { type: "string" } },
        { type: "string" },
      ],
    });
    expect(upsertJson.properties?.["returning"]).toEqual({
      description: "Columns to return, or true for all columns",
      anyOf: [
        { type: "boolean" },
        { type: "array", items: { type: "string" } },
      ],
    });
    expect(upsertJson.properties?.["expectedVersion"]).toEqual({
      description:
        "Expected _version value for optimistic concurrency control (0 expects a new row insert). Requires conflictColumns and a versioned table.",
      type: "integer",
      minimum: 0,
      maximum: Number.MAX_SAFE_INTEGER,
    });

    const batchJson = z.toJSONSchema(BatchInsertSchema, { io: "input" });
    expect(batchJson.additionalProperties).toBe(false);
    expect(Object.keys(batchJson.properties ?? {}).sort()).toEqual([
      "alias",
      "conflictAction",
      "conflict_action",
      "data",
      "database",
      "db",
      "items",
      "name",
      "onConflict",
      "on_conflict",
      "records",
      "returning",
      "rows",
      "schema",
      "table",
      "tableName",
      "table_name",
      "tbl",
      "values",
    ]);

    for (const [key, prop] of Object.entries(batchJson.properties ?? {})) {
      if (!isRecord(prop)) {
        throw new Error(
          `Expected JSON Schema object for BatchInsertSchema.${key}`,
        );
      }
      expect(typeof prop["description"]).toBe("string");
      expect(prop["default"]).toBeUndefined();
    }

    expect(batchJson.properties?.["rows"]).toEqual({
      description: "Array of row objects to insert",
      type: "array",
      items: {
        type: "object",
        propertyNames: { type: "string" },
        additionalProperties: {},
      },
    });
    expect(batchJson.properties?.["onConflict"]).toEqual({
      description:
        "Conflict resolution strategy (ABORT, FAIL, IGNORE, REPLACE, or ROLLBACK)",
      type: "string",
      enum: ["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"],
    });
  });

  it("validates UpsertValidationSchema literally in Direct MCP and gates Code Mode coercions behind UpsertCodeModeValidationSchema", () => {
    const directAliasInput = {
      name: "users",
      database: "main",
      row: { id: 1, email: "a@example.com" },
      conflict_columns: ["id"],
      update_column: "email",
      version: 0,
      returning: ["id", "email"],
    };

    const directOnce = UpsertValidationSchema.parse(directAliasInput);
    const directTwice = UpsertValidationSchema.parse(directOnce);
    expect(directOnce).toEqual({
      table: "main.users",
      data: { id: 1, email: "a@example.com" },
      conflictColumns: ["id"],
      updateColumns: "email",
      expectedVersion: 0,
      returning: ["id", "email"],
    });
    expect(directTwice).toEqual(directOnce);

    expect(
      UpsertValidationSchema.parse({
        table: "items",
        tableName: "   ",
        schema: "main",
        db: "",
        data: { id: 2 },
        conflictColumns: null,
        updateColumns: null,
        expectedVersion: -0,
        returning: null,
      }),
    ).toEqual({
      table: "main.items",
      data: { id: 2 },
      expectedVersion: 0,
    });

    // Direct MCP rejects Code Mode containers, JSON strings, string returning/version, blank canonical overrides, and undocumented snake_case
    for (const cmOnlyUpsert of [
      { table: ["items"], data: { id: 1 } },
      { table: new Set(["items"]), data: { id: 1 } },
      { table: " ", tbl: "items", data: { id: 1 } },
      { table: "items", schema: "", db: "temp", data: { id: 1 } },
      { table: "items", data: new Map([["id", 1]]) },
      { table: "items", data: '{"id":1}' },
      { table: "items", data: { id: 1 }, conflictColumns: new Set(["id"]) },
      { table: "items", data: { id: 1 }, returning: "id, email" },
      { table: "items", data: { id: 1 }, returning: "true" },
      { table: "items", data: { id: 1 }, returning: 1 },
      { table: "items", data: { id: 1 }, expectedVersion: "0" },
      { table: "items", data: { id: 1 }, expectedVersion: 0n },
      { table: "items", data: { id: 1 }, custom_extra: true },
    ]) {
      expectNoSymbolLeak(UpsertValidationSchema, cmOnlyUpsert);
      if (
        typeof cmOnlyUpsert.table !== "string" ||
        cmOnlyUpsert.schema === undefined
      ) {
        if (
          typeof cmOnlyUpsert.table !== "string" ||
          typeof cmOnlyUpsert.data !== "object" ||
          cmOnlyUpsert.data instanceof Map ||
          cmOnlyUpsert.conflictColumns instanceof Set ||
          cmOnlyUpsert.returning !== undefined ||
          cmOnlyUpsert.expectedVersion !== undefined ||
          "custom_extra" in cmOnlyUpsert
        ) {
          expectNoSymbolLeak(UpsertSchema, cmOnlyUpsert);
        }
      }
    }

    const raw = {
      name: "users",
      database: "main",
      row: new Map<string, unknown>([
        ["id", 1],
        ["email", "a@example.com"],
      ]),
      conflict_columns: "id",
      update_column: '["email"]',
      version: "0",
      returning: "id, email",
    };

    const once = UpsertCodeModeValidationSchema.parse(raw);
    const twice = UpsertCodeModeValidationSchema.parse(once);
    expect(once).toEqual({
      table: "main.users",
      data: { id: 1, email: "a@example.com" },
      conflictColumns: "id",
      updateColumns: ["email"],
      expectedVersion: 0,
      returning: ["id", "email"],
    });
    expect(twice).toEqual(once);

    expect(
      UpsertCodeModeValidationSchema.parse({
        table: " ",
        tbl: ["items"],
        schema: "",
        db: "temp",
        data: null,
        values: '{"id":2}',
        conflictColumns: null,
        updateColumns: null,
        expectedVersion: -0,
        returning: null,
      }),
    ).toEqual({
      table: "temp.items",
      data: { id: 2 },
      expectedVersion: 0,
    });
  });

  it("validates BatchInsertValidationSchema literally in Direct MCP and gates Code Mode coercions behind BatchInsertCodeModeValidationSchema", () => {
    const directBatchOnce = BatchInsertValidationSchema.parse({
      tbl: "users",
      alias: "main",
      records: [{ id: 1, name: "Alice" }],
      conflict_action: "IGNORE",
      returning: true,
    });
    const directBatchTwice = BatchInsertValidationSchema.parse(directBatchOnce);
    expect(directBatchOnce).toEqual({
      table: "main.users",
      rows: [{ id: 1, name: "Alice" }],
      onConflict: "IGNORE",
      returning: true,
    });
    expect(directBatchTwice).toEqual(directBatchOnce);

    expect(
      BatchInsertValidationSchema.parse({
        table: "items",
        rows: [],
        onConflict: null,
        returning: null,
        schema: null,
      }),
    ).toEqual({
      table: "items",
      rows: [],
    });

    // Direct MCP rejects Code Mode containers, single-row objects, JSON strings, lowercase/quoted onConflict, string returning, and blank canonical overrides
    for (const cmOnlyBatch of [
      { table: ["items"], rows: [{ id: 1 }] },
      { table: " ", tbl: "items", rows: [{ id: 1 }] },
      { table: "items", schema: "", db: "main", rows: [{ id: 1 }] },
      { table: "items", rows: new Set([{ id: 1 }]) },
      { table: "items", rows: new Map([["id", 1]]) },
      { table: "items", rows: { id: 1 } },
      { table: "items", rows: '[{"id":1}]' },
      { table: "items", rows: [new Map([["id", 1]])] },
      { table: "items", rows: ['{"id":1}'] },
      { table: "items", rows: [{ id: 1 }], onConflict: "ignore" },
      { table: "items", rows: [{ id: 1 }], onConflict: "'IGNORE'" },
      { table: "items", rows: [{ id: 1 }], onConflict: "REPLACE", conflictAction: "" },
      { table: "items", rows: [{ id: 1 }], returning: "true" },
      { table: "items", rows: [{ id: 1 }], returning: new Set(["id"]) },
      { table: "items", rows: [{ id: 1 }], custom_extra: 1 },
    ]) {
      expectNoSymbolLeak(BatchInsertValidationSchema, cmOnlyBatch);
      if (
        !(
          typeof cmOnlyBatch.table === "string" &&
          cmOnlyBatch.table.trim() === ""
        ) &&
        cmOnlyBatch.schema !== "" &&
        cmOnlyBatch.conflictAction !== ""
      ) {
        expectNoSymbolLeak(BatchInsertSchema, cmOnlyBatch);
      }
    }

    const raw = {
      tbl: "users",
      alias: "main",
      records: new Set([
        new Map<string, unknown>([
          ["id", 1],
          ["name", "Alice"],
        ]),
      ]),
      conflict_action: "'ignore'",
      returning: "true",
    };

    const once = BatchInsertCodeModeValidationSchema.parse(raw);
    const twice = BatchInsertCodeModeValidationSchema.parse(once);
    expect(once).toEqual({
      table: "main.users",
      rows: [{ id: 1, name: "Alice" }],
      onConflict: "IGNORE",
      returning: true,
    });
    expect(twice).toEqual(once);

    expect(
      BatchInsertCodeModeValidationSchema.parse({
        table: "items",
        rows: [],
        onConflict: null,
        returning: null,
        schema: null,
      }),
    ).toEqual({
      table: "items",
      rows: [],
    });

    expect(
      BatchInsertCodeModeValidationSchema.parse({
        table: "items",
        rows: null,
        data: { id: 5, name: "SingleObj" },
        onConflict: "REPLACE",
        conflictAction: "",
      }),
    ).toEqual({
      table: "items",
      rows: [{ id: 5, name: "SingleObj" }],
      onConflict: "REPLACE",
    });
  });

  it("rejects non-plain objects, dirty containers, Symbol/__proto__ keys, invalid expectedVersion, and unknown keys", () => {
    class CustomInput {
      table = "users";
      data = { id: 1 };
    }
    const protoObj = Object.create({ table: "users", data: { id: 1 } });

    for (const invalidUpsert of [
      null,
      undefined,
      "users",
      123,
      [],
      new Set(["users"]),
      new Map([["table", "users"]]),
      new Date(),
      /users/,
      new Uint8Array([1]),
      new CustomInput(),
      protoObj,
      { table: "users", data: { id: 1 }, [Symbol("extra")]: 1 },
      JSON.parse('{"__proto__":{"polluted":true},"table":"users","data":{"id":1}}'),
      { table: "users" },
      { table: "users", data: null },
      { data: { id: 1 } },
      { table: "   ", data: { id: 1 } },
      { table: ["a", "b"], data: { id: 1 } },
      { table: Object.assign(["users"], { extra: 1 }), data: { id: 1 } },
      { table: Object.assign(new Set(["users"]), { extra: 1 }), data: { id: 1 } },
      { table: "users", data: new Date() },
      { table: "users", data: [1, 2] },
      { table: "users", data: new Set(["a"]) },
      { table: "users", data: Object.create({ id: 1 }) },
      { table: "users", data: { [Symbol("col")]: 1 } },
      {
        table: "users",
        data: JSON.parse('{"__proto__":{"x":1},"id":1}'),
      },
      {
        table: "users",
        data: Object.assign(new Map([["id", 1]]), { extra: 1 }),
      },
      { table: "users", data: new Map([[Symbol("k"), 1]]) },
      { table: "users", data: new Map([["__proto__", 1]]) },
      { table: "users", data: { id: 1 }, expectedVersion: 1.5 },
      { table: "users", data: { id: 1 }, expectedVersion: -1 },
      { table: "users", data: { id: 1 }, expectedVersion: "0x10" },
      { table: "users", data: { id: 1 }, expectedVersion: "" },
      { table: "users", data: { id: 1 }, expectedVersion: true },
      { table: "users", data: { id: 1 }, expectedVersion: [] },
      { table: "users", data: { id: 1 }, expectedVersion: Number.MAX_SAFE_INTEGER },
      {
        table: "users",
        data: { id: 1 },
        conflictColumns: Object.assign(["id"], { extra: 1 }),
      },
      { table: "users", data: { id: 1 }, bogusParam: true },
      { table: "users", data: { id: 1 }, conflictAction: "IGNORE" },
    ]) {
      expectNoSymbolLeak(UpsertValidationSchema, invalidUpsert);
      expectNoSymbolLeak(UpsertCodeModeValidationSchema, invalidUpsert);
    }

    for (const invalidBatch of [
      null,
      undefined,
      [],
      new Date(),
      new CustomInput(),
      protoObj,
      { table: "users", rows: [{ id: 1 }], [Symbol("extra")]: 1 },
      JSON.parse('{"__proto__":{"polluted":true},"table":"users","rows":[{"id":1}]}'),
      { table: "users" },
      { table: "users", rows: null },
      { table: "users", rows: {} },
      { table: "users", rows: new Map() },
      { table: "users", rows: Object.assign([{ id: 1 }], { extra: 1 }) },
      {
        table: "users",
        rows: Object.assign(new Set([{ id: 1 }]), { extra: 1 }),
      },
      { table: "users", rows: [new Date()] },
      { table: "users", rows: [JSON.parse('{"__proto__":{"x":1},"id":1}')] },
      { table: "users", rows: [{ id: 1 }], onConflict: "INVALID" },
      { table: "users", rows: [{ id: 1 }], onConflict: "" },
      { table: "users", rows: [{ id: 1 }], bogusParam: true },
      { table: "users", rows: [{ id: 1 }], expectedVersion: 1 },
    ]) {
      expectNoSymbolLeak(BatchInsertValidationSchema, invalidBatch);
      expectNoSymbolLeak(BatchInsertCodeModeValidationSchema, invalidBatch);
    }

    // Deep cycles, non-plain values, dirty containers, Symbol/function values, and own __proto__/constructor/prototype
    const cyclicData: Record<string, unknown> = { id: 1 };
    cyclicData["self"] = cyclicData;
    const cyclicTopUpsert: Record<string, unknown> = {
      table: "users",
      data: { id: 1 },
    };
    (cyclicTopUpsert["data"] as Record<string, unknown>)["parent"] =
      cyclicTopUpsert;
    const cyclicTopBatch: Record<string, unknown> = {
      table: "users",
      rows: [{ id: 1 }],
    };
    (
      (cyclicTopBatch["rows"] as Record<string, unknown>[])[0] as Record<
        string,
        unknown
      >
    )["parent"] = cyclicTopBatch;
    const cyclicNestedArr: unknown[] = [];
    cyclicNestedArr.push(cyclicNestedArr);

    const nonEnumCtorTop = Object.defineProperty(
      { table: "users", data: { id: 1 } },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumProtoBatch = Object.defineProperty(
      { table: "users", rows: [{ id: 1 }] },
      "prototype",
      { value: 1, enumerable: false },
    );
    const dirtyConflictArr = Object.defineProperty(["id"], "__proto__", {
      value: 1,
      enumerable: false,
    });
    const dirtyArrVal = Object.assign([1], { extra: 1 });
    const dirtyBufVal = Object.assign(Buffer.from("ab"), { extra: 1 });
    const dirtyDateVal = Object.assign(new Date("2026-01-01T00:00:00Z"), {
      extra: 1,
    });

    expect(UpsertValidationSchema.safeParse(nonEnumCtorTop).success).toBe(
      false,
    );
    expect(BatchInsertValidationSchema.safeParse(nonEnumProtoBatch).success).toBe(
      false,
    );

    const sparseConflictArr: unknown[] = [];
    sparseConflictArr[1] = "id";

    for (const badDirectDeep of [
      { table: "users", data: { id: 1 }, constructor: 1 },
      { table: "users", data: { id: 1 }, prototype: 1 },
      cyclicTopUpsert,
      { table: "users", data: cyclicData },
      { table: "users", data: { id: 1, arr: cyclicNestedArr } },
      { table: "users", data: { id: 1, constructor: 1 } },
      { table: "users", data: { id: 1, prototype: 1 } },
      { table: "users", data: { id: 1, nested: { constructor: 1 } } },
      { table: "users", data: { id: 1, nested: { prototype: 1 } } },
      {
        table: "users",
        data: { id: 1, nested: JSON.parse('{"__proto__":1}') },
      },
      { table: "users", data: { id: 1, nested: { [Symbol("s")]: 1 } } },
      { table: "users", data: { id: 1, sym: Symbol("v") } },
      { table: "users", data: { id: 1, fn: () => 1 } },
      { table: "users", data: { id: 1, m: new Map([["a", 1]]) } },
      { table: "users", data: { id: 1, s: new Set([1]) } },
      { table: "users", data: { id: 1, re: /abc/ } },
      { table: "users", data: { id: 1, err: new Error("e") } },
      { table: "users", data: { id: 1, u: new URL("https://example.com") } },
      { table: "users", data: { id: 1, c: new CustomInput() } },
      { table: "users", data: { id: 1, i32: new Int32Array([1, 2]) } },
      { table: "users", data: { id: 1, badDate: new Date("invalid-date") } },
      { table: "users", data: { id: 1, dArr: dirtyArrVal } },
      { table: "users", data: { id: 1, dBuf: dirtyBufVal } },
      { table: "users", data: { id: 1, dDate: dirtyDateVal } },
      {
        table: "users",
        data: { id: 1, nested: { d: new Date("2026-01-01T00:00:00Z") } },
      },
      { table: "users", data: { id: 1, nested: { n: 1n } } },
      { table: "users", data: { id: 1 }, conflictColumns: dirtyConflictArr },
      { table: "users", data: { id: 1 }, conflictColumns: sparseConflictArr },
    ]) {
      expectNoSymbolLeak(UpsertValidationSchema, badDirectDeep);
      expectNoSymbolLeak(UpsertSchema, badDirectDeep);
    }

    for (const badBatchDeep of [
      { table: "users", rows: [{ id: 1 }], prototype: 1 },
      cyclicTopBatch,
      { table: "users", rows: [cyclicData] },
      { table: "users", rows: [{ id: 1, constructor: 1 }] },
      { table: "users", rows: [{ id: 1, m: new Map() }] },
      { table: "users", rows: [{ id: 1, s: new Set([1]) }] },
      { table: "users", rows: [{ id: 1, re: /abc/ }] },
      { table: "users", rows: [{ id: 1, err: new Error("e") }] },
      { table: "users", rows: [{ id: 1, u: new URL("https://example.com") }] },
      { table: "users", rows: [{ id: 1, i32: new Int32Array([1]) }] },
      { table: "users", rows: [{ id: 1, sym: Symbol("v") }] },
      { table: "users", rows: [{ id: 1, fn: () => 1 }] },
      { table: "users", rows: [{ id: 1 }], returning: dirtyConflictArr },
      { table: "users", rows: [{ id: 1 }], returning: sparseConflictArr },
    ]) {
      expectNoSymbolLeak(BatchInsertValidationSchema, badBatchDeep);
      expectNoSymbolLeak(BatchInsertSchema, badBatchDeep);
    }

    for (const badCodeModeGraph of [
      nonEnumCtorTop,
      cyclicTopUpsert,
      { table: "users", data: cyclicData },
      { table: "users", data: { id: 1, sym: Symbol("v") } },
      { table: "users", data: { id: 1, fn: () => 1 } },
      { table: "users", data: { id: 1, constructor: 1 } },
      { table: "users", data: '{"constructor":1}' },
      { table: "users", data: '{"prototype":1}' },
      { table: "users", data: new Map<string, unknown>([["self", cyclicData]]) },
    ]) {
      expectNoSymbolLeak(UpsertCodeModeValidationSchema, badCodeModeGraph);
    }

    for (const badCodeModeBatchGraph of [
      nonEnumProtoBatch,
      cyclicTopBatch,
      { table: "users", rows: [cyclicData] },
      { table: "users", rows: [{ id: 1, fn: () => 1 }] },
      { table: "users", rows: [{ id: 1, prototype: 1 }] },
      { table: "users", rows: ['{"constructor":1}'] },
      { table: "users", rows: ['{"prototype":1}'] },
    ]) {
      expectNoSymbolLeak(
        BatchInsertCodeModeValidationSchema,
        badCodeModeBatchGraph,
      );
    }

    // Post-preprocess schemas also never leak 'received symbol' on invalid scalar/container inputs
    for (const [schema, payload] of [
      [UpsertDirectPostPreprocessSchema, { table: { a: 1 }, data: { id: 1 } }],
      [UpsertDirectPostPreprocessSchema, { table: "users", data: '{"id":1}' }],
      [UpsertDirectPostPreprocessSchema, { table: "users", data: { id: 1 }, expectedVersion: "0" }],
      [UpsertDirectPostPreprocessSchema, { table: "users", data: { id: 1 }, returning: "true" }],
      [UpsertDirectPostPreprocessSchema, { table: "users", data: { id: 1 }, conflictColumns: 123 }],
      [UpsertPostPreprocessSchema, { table: "users", data: new Date() }],
      [UpsertPostPreprocessSchema, { table: "users", data: { id: 1 }, expectedVersion: true }],
      [BatchInsertDirectPostPreprocessSchema, { table: { a: 1 }, rows: [] }],
      [BatchInsertDirectPostPreprocessSchema, { table: "users", rows: { id: 1 } }],
      [BatchInsertDirectPostPreprocessSchema, { table: "users", rows: [{ id: 1 }], returning: "id" }],
      [BatchInsertPostPreprocessSchema, { table: "users", rows: new Date() }],
      [BatchInsertPostPreprocessSchema, { table: "users", rows: [{ id: 1 }], onConflict: Symbol("x") }],
    ] as const) {
      expectNoSymbolLeak(schema, payload);
    }

    // Registration schemas shield top-level/array Symbol inputs from "received symbol" leaks
    for (const badRegUpsert of [
      { table: Symbol("t"), data: { id: 1 } },
      { table: "users", schema: Symbol("s"), data: { id: 1 } },
      { table: "users", data: Symbol("d") },
      { table: "users", data: { id: 1 }, conflictColumns: Symbol("c") },
      { table: "users", data: { id: 1 }, conflictColumns: [Symbol("c")] },
      { table: "users", data: { id: 1 }, returning: Symbol("r") },
      { table: "users", data: { id: 1 }, returning: [Symbol("r")] },
      { table: "users", data: { id: 1 }, expectedVersion: Symbol("v") },
    ]) {
      expectNoSymbolLeak(UpsertSchema, badRegUpsert);
      expectNoSymbolLeak(UpsertValidationSchema, badRegUpsert);
      expectNoSymbolLeak(UpsertCodeModeValidationSchema, badRegUpsert);
    }

    for (const badRegBatch of [
      { table: Symbol("t"), rows: [{ id: 1 }] },
      { table: "users", schema: Symbol("s"), rows: [{ id: 1 }] },
      { table: "users", rows: Symbol("r") },
      { table: "users", rows: [Symbol("r")] },
      { table: "users", rows: [{ id: 1 }], onConflict: Symbol("o") },
      { table: "users", rows: [{ id: 1 }], returning: Symbol("ret") },
      { table: "users", rows: [{ id: 1 }], returning: [Symbol("ret")] },
    ]) {
      expectNoSymbolLeak(BatchInsertSchema, badRegBatch);
      expectNoSymbolLeak(BatchInsertValidationSchema, badRegBatch);
      expectNoSymbolLeak(BatchInsertCodeModeValidationSchema, badRegBatch);
    }

    // Conflicting canonical/alias pairs fail validation in both Direct MCP and Code Mode
    for (const conflictingUpsert of [
      { table: "items", tableName: "other", data: { id: 1 } },
      { tableName: "items", tbl: "other", data: { id: 1 } },
      { table: "items", schema: "main", db: "temp", data: { id: 1 } },
      { table: "items", data: { id: 1 }, values: { id: 2 } },
      { table: "items", data: { id: 1 }, conflictColumns: ["id"], onConflict: ["name"] },
      { table: "items", data: { id: 1 }, conflictColumns: ["id"], updateColumns: ["a"], update_column: "b" },
      { table: "items", data: { id: 1 }, conflictColumns: ["id"], expectedVersion: 0, version: 1 },
    ]) {
      expectNoSymbolLeak(UpsertValidationSchema, conflictingUpsert);
      expectNoSymbolLeak(UpsertCodeModeValidationSchema, conflictingUpsert);
    }

    for (const conflictingBatch of [
      { table: "items", tableName: "other", rows: [{ id: 1 }] },
      { tableName: "items", tbl: "other", rows: [{ id: 1 }] },
      { table: "items", schema: "main", db: "temp", rows: [{ id: 1 }] },
      { table: "items", rows: [{ id: 1 }], data: [{ id: 2 }] },
      { table: "items", rows: [{ id: 1 }], onConflict: "IGNORE", conflictAction: "ABORT" },
    ]) {
      expectNoSymbolLeak(BatchInsertValidationSchema, conflictingBatch);
      expectNoSymbolLeak(BatchInsertCodeModeValidationSchema, conflictingBatch);
    }

    // Identical scalar aliases still deduplicate cleanly
    expect(
      UpsertValidationSchema.parse({
        table: "items",
        tableName: "items",
        schema: "main",
        db: "main",
        data: { id: 1 },
        expectedVersion: 1,
        version: 1,
      }),
    ).toEqual({
      table: "main.items",
      data: { id: 1 },
      expectedVersion: 1,
    });

    // Valid Direct MCP bindable BLOBs, valid Date, BigInt, and shared non-cyclic DAG references
    const sharedMeta = { tag: "reusable" };
    expect(
      UpsertValidationSchema.safeParse({
        table: "users",
        data: {
          id: 1,
          created_at: new Date("2026-01-01T00:00:00Z"),
          raw_blob: Buffer.from("abc"),
          u8: new Uint8Array([1, 2]),
          dv: new DataView(new ArrayBuffer(4)),
          ab: new ArrayBuffer(4),
          big: 42n,
          meta1: sharedMeta,
          meta2: sharedMeta,
        },
      }).success,
    ).toBe(true);
    expect(
      BatchInsertValidationSchema.safeParse({
        table: "users",
        rows: [
          { id: 1, meta: sharedMeta },
          { id: 2, meta: sharedMeta },
        ],
      }).success,
    ).toBe(true);
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    it("exposes complete MCP tools/list definitions and executes happy paths, attached schema swaps, OCC, and structured errors", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        const listed = await pair.client.listTools();
        const upsertTool = listed.tools.find((t) => t.name === "sqlite_upsert");
        const batchTool = listed.tools.find(
          (t) => t.name === "sqlite_batch_insert",
        );

        expect(upsertTool?.inputSchema.additionalProperties).toBe(false);
        expect(
          Object.keys(upsertTool?.inputSchema.properties ?? {}).length,
        ).toBeGreaterThanOrEqual(20);
        expect(upsertTool?.inputSchema.properties?.["data"]).toMatchObject({
          type: "object",
          description: "Column-value pairs to insert",
        });

        expect(batchTool?.inputSchema.additionalProperties).toBe(false);
        expect(
          Object.keys(batchTool?.inputSchema.properties ?? {}).length,
        ).toBeGreaterThanOrEqual(15);
        expect(batchTool?.inputSchema.properties?.["onConflict"]).toMatchObject({
          type: "string",
          enum: ["ABORT", "FAIL", "IGNORE", "REPLACE", "ROLLBACK"],
        });

        await adapter.executeWriteQuery(
          "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL, note TEXT DEFAULT 'default_note')",
        );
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
          "CREATE TABLE auxdb.aux_items (id INTEGER PRIMARY KEY, label TEXT)",
        );

        // 1. Batch insert with inconsistent columns + returning
        const batchRes = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [
                { id: 1, name: "Alpha" },
                { id: 2, name: "Beta", note: "custom" },
              ],
              returning: ["id", "name", "note"],
            },
          }),
        );
        expect(batchRes["success"]).toBe(true);
        expect(batchRes["rowsAffected"]).toBe(2);
        expect(batchRes["rows"]).toEqual([
          { id: 1, name: "Alpha", note: "default_note" },
          { id: 2, name: "Beta", note: "custom" },
        ]);

        // 2. Batch insert onConflict IGNORE (Direct MCP rejects lowercase conflictAction)
        const directLowerConflict = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              tableName: "items",
              data: [{ id: 3, name: "GammaLower" }],
              conflictAction: "ignore",
            },
          }),
        );
        expect(directLowerConflict["success"]).toBe(false);
        expect(directLowerConflict["code"]).toBe("VALIDATION_ERROR");

        const ignoreRes = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              tableName: "items",
              data: [
                { id: 1, name: "Dup" },
                { id: 3, name: "Gamma" },
              ],
              conflictAction: "IGNORE",
              returning: true,
            },
          }),
        );
        expect(ignoreRes["success"]).toBe(true);
        expect(ignoreRes["rowsAffected"]).toBe(1);
        expect(ignoreRes["rows"]).toEqual([
          { id: 3, name: "Gamma", note: "default_note" },
        ]);

        // 3. Upsert with ON CONFLICT DO UPDATE + aliases + canonical attached schema (Direct MCP rejects swapped schema/table)
        const upsertUpdateRes = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              name: "items",
              row: { id: 2, name: "Beta Updated", note: "ignored_col" },
              conflictColumns: ["id"],
              updateColumns: ["name"],
              returning: ["id", "name", "note"],
            },
          }),
        );
        expect(upsertUpdateRes["success"]).toBe(true);
        expect(upsertUpdateRes["rows"]).toEqual([
          { id: 2, name: "Beta Updated", note: "custom" },
        ]);

        const directSwappedErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              tbl: "auxdb",
              db: "aux_items",
              values: { id: 10, label: "SwappedAttached" },
              conflictColumns: ["id"],
              returning: true,
            },
          }),
        );
        expect(directSwappedErr["success"]).toBe(false);
        expect(directSwappedErr["code"]).toBe("TABLE_NOT_FOUND");

        const canonicalAttachedUpsert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              db: "auxdb",
              tbl: "aux_items",
              values: { id: 10, label: "CanonicalAttached" },
              conflictColumns: ["id"],
              returning: true,
            },
          }),
        );
        expect(canonicalAttachedUpsert["success"]).toBe(true);
        expect(canonicalAttachedUpsert["rows"]).toEqual([
          { id: 10, label: "CanonicalAttached" },
        ]);

        // 4. OCC versioning via MCP
        const verEnable = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_enable_versioning",
            arguments: { table: "items" },
          }),
        );
        expect(verEnable["success"]).toBe(true);

        const occInsert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 4, name: "Delta" },
              conflictColumns: ["id"],
              expectedVersion: 0,
              returning: ["id", "name"],
            },
          }),
        );
        expect(occInsert["success"]).toBe(true);
        expect(occInsert["rows"]).toEqual([{ id: 4, name: "Delta" }]);

        const occConflict = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 4, name: "Stale" },
              conflictColumns: ["id"],
              expectedVersion: 0,
            },
          }),
        );
        expect(occConflict["success"]).toBe(false);
        expect(occConflict["code"]).toBe("CONFLICT_ERROR");

        // 5. Unknown keys & invalid inputs return structured VALIDATION_ERROR over MCP (never raw -32602 or silent pass)
        for (const call of [
          { name: "sqlite_upsert", arguments: {} },
          { name: "sqlite_batch_insert", arguments: {} },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "Bad" },
              bogusParam: true,
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 6, name: "Bad" }],
              bogusParam: true,
            },
          },
          {
            name: "sqlite_upsert",
            arguments: { table: "   ", data: { id: 5, name: "BlankTable" } },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "ManualVer", _version: 9 },
              conflictColumns: ["id"],
              expectedVersion: 0,
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: { table: "items", onConflict: "NOPE", rows: [] },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "StrRet" },
              returning: "true",
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "StrVer" },
              conflictColumns: ["id"],
              expectedVersion: "0",
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: '{"id":5,"name":"JsonStr"}',
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: { id: 5, name: "SingleObj" },
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 5, name: "StrRet" }],
              returning: "id, name",
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "BadCols" },
              conflictColumns: [123],
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 5, name: "BadRetArr" }],
              returning: [123],
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: { a: 1 },
              data: { id: 5, name: "ObjTable" },
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              tableName: "other",
              data: { id: 5, name: "ConflictTableAlias" },
            },
          },
          {
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 5, name: "ConflictDataAlias" },
              values: { id: 6, name: "Other" },
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 5, name: "ConflictBatchAlias" }],
              onConflict: "IGNORE",
              conflictAction: "ABORT",
            },
          },
          {
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 5, name: "ConflictRowsAlias" }],
              data: [{ id: 6, name: "Other" }],
            },
          },
        ]) {
          const rawRes = await pair.client.callTool(call);
          const err = parseToolResponse(rawRes);
          expect(err["success"]).toBe(false);
          expect(err["code"]).toBe("VALIDATION_ERROR");
          expect(String(err["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        const directSwappedMainErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              table: "main",
              schema: "items",
              data: { id: 5, name: "SwappedMain" },
            },
          }),
        );
        expect(directSwappedMainErr["success"]).toBe(false);
        expect(directSwappedMainErr["code"]).toBe("TABLE_NOT_FOUND");

        const directSwappedBatchErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              tbl: "auxdb",
              db: "aux_items",
              rows: [{ id: 12, label: "SwappedBatch" }],
            },
          }),
        );
        expect(directSwappedBatchErr["success"]).toBe(false);
        expect(directSwappedBatchErr["code"]).toBe("TABLE_NOT_FOUND");

        const directNestedDataErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { data: { id: 5, name: "Nested" } },
              conflictColumns: ["id"],
              expectedVersion: 0,
            },
          }),
        );
        expect(directNestedDataErr["success"]).toBe(false);
        expect(directNestedDataErr["code"]).toBe("COLUMN_NOT_FOUND");

        const replaceVersionedErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 1, name: "ReplaceVersioned" }],
              onConflict: "REPLACE",
            },
          }),
        );
        expect(replaceVersionedErr["success"]).toBe(false);
        expect(replaceVersionedErr["code"]).toBe("CONFLICT_ERROR");

        const missingTblErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_upsert",
            arguments: { table: "does_not_exist", data: { id: 1 } },
          }),
        );
        expect(missingTblErr["success"]).toBe(false);
        expect(missingTblErr["code"]).toBe("TABLE_NOT_FOUND");

        const sysTblErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "sqlite_master",
              rows: [{ name: "x" }],
            },
          }),
        );
        expect(sysTblErr["success"]).toBe(false);
        expect(sysTblErr["code"]).toBe("SYSTEM_TABLE_PROTECTED");

        const emptyRowsValidRet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [],
              returning: ["id", "name"],
            },
          }),
        );
        expect(emptyRowsValidRet).toMatchObject({
          success: true,
          rowsAffected: 0,
          rows: [],
        });

        const emptyRowsBadRet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [],
              returning: [""],
            },
          }),
        );
        expect(emptyRowsBadRet["success"]).toBe(false);
        expect(emptyRowsBadRet["code"]).toBe("INVALID_IDENTIFIER");

        const emptyRowsMissingCol = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [],
              returning: ["nonexistent_col"],
            },
          }),
        );
        expect(emptyRowsMissingCol["success"]).toBe(false);
        expect(emptyRowsMissingCol["code"]).toBe("COLUMN_NOT_FOUND");

        const emptyRowsRowidValid = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [],
              returning: ["rowid"],
            },
          }),
        );
        expect(emptyRowsRowidValid).toMatchObject({
          success: true,
          rowsAffected: 0,
          rows: [],
        });

        await adapter.executeWriteQuery(
          "CREATE TABLE nwr_empty_test (id TEXT PRIMARY KEY, val TEXT) WITHOUT ROWID",
        );
        const emptyRowsNoRowidErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "nwr_empty_test",
              rows: [],
              returning: ["rowid"],
            },
          }),
        );
        expect(emptyRowsNoRowidErr["success"]).toBe(false);
        expect(emptyRowsNoRowidErr["code"]).toBe("COLUMN_NOT_FOUND");

        // Direct handler null & non-plain/cyclic runtime calls return structured VALIDATION_ERROR
        const upsertDef = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_upsert");
        const batchDef = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_batch_insert");
        if (!upsertDef || !batchDef) {
          throw new Error("Expected sqlite_upsert and sqlite_batch_insert tools");
        }
        const directCtx = {
          timestamp: new Date(),
          requestId: "direct-hygiene",
          scopes: ["read", "write", "admin"],
        };
        const cycHandlerData: Record<string, unknown> = { id: 1 };
        cycHandlerData["self"] = cycHandlerData;
        for (const [def, badArg] of [
          [upsertDef, null],
          [upsertDef, { table: "items", data: cycHandlerData }],
          [upsertDef, { table: "items", data: { id: 1, name: /re/ } }],
          [upsertDef, { table: "items", data: { id: 1, name: () => 1 } }],
          [upsertDef, { table: "items", data: { id: 1 }, expectedVersion: "0" }],
          [batchDef, null],
          [batchDef, { table: "items", rows: [cycHandlerData] }],
          [batchDef, { table: "items", rows: [{ id: 1, name: new Map() }] }],
          [batchDef, { table: "items", rows: { id: 1 } }],
        ] as const) {
          const handlerRes = (await def.handler(badArg, directCtx)) as Record<
            string,
            unknown
          >;
          expect(handlerRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
            rowsAffected: 0,
          });
          expect(String(handlerRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        const cmCtx = {
          timestamp: new Date(),
          requestId: "cm-hygiene",
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        };
        for (const [def, badCmArg] of [
          [upsertDef, null],
          [upsertDef, new Date()],
          [upsertDef, { table: "items", data: '{"constructor":1}' }],
          [upsertDef, { table: "items", data: { id: 1 }, expectedVersion: true }],
          [batchDef, null],
          [batchDef, new Date()],
          [batchDef, { table: "items", rows: ['{"prototype":1}'] }],
        ] as const) {
          const cmHandlerRes = (await def.handler(badCmArg, cmCtx)) as Record<
            string,
            unknown
          >;
          expect(cmHandlerRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            rowsAffected: 0,
          });
          expect(String(cmHandlerRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // 6. Code Mode parity
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmBatch = await api.core.batchInsert(
          "auxdb",
          "aux_items",
          [{ id: 11, label: "FromCodeMode" }],
          "ABORT",
          ["id", "label"],
        );
        expect(cmBatch).toMatchObject({
          success: true,
          rowsAffected: 1,
          rows: [{ id: 11, label: "FromCodeMode" }],
        });

        const cmUpsert = await api.core.upsert(
          "auxdb",
          "aux_items",
          { id: 11, label: "UpdatedFromCodeMode" },
          ["id"],
          true,
        );
        expect(cmUpsert).toMatchObject({
          success: true,
          rows: [{ id: 11, label: "UpdatedFromCodeMode" }],
        });

        const cmSwappedAttached = await api.core.upsert({
          tbl: "auxdb",
          db: "aux_items",
          values: { id: 10, label: "SwappedFromCodeMode" },
          conflictColumns: ["id"],
          returning: "true",
        });
        expect(cmSwappedAttached).toMatchObject({
          success: true,
          rows: [{ id: 10, label: "SwappedFromCodeMode" }],
        });

        const cmSwappedBatch = await api.core.batchInsert({
          tbl: "auxdb",
          db: "aux_items",
          rows: { id: 12, label: "SingleRowCodeMode" },
          conflictAction: "ignore",
          returning: "id, label",
        });
        expect(cmSwappedBatch).toMatchObject({
          success: true,
          rows: [{ id: 12, label: "SingleRowCodeMode" }],
        });

        const cmNestedData = await api.core.upsert({
          table: "items",
          data: { data: { id: 5, name: "NestedFromCodeMode" } },
          conflictColumns: ["id"],
          expectedVersion: 0,
          returning: "id, name",
        });
        expect(cmNestedData).toMatchObject({
          success: true,
          rows: [{ id: 5, name: "NestedFromCodeMode" }],
        });

        const cmBogus = await api.core.upsert({
          table: "items",
          data: { id: 9, name: "Invalid" },
          bogusKey: 1,
        });
        expect(cmBogus).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        const cmConflictUpsert = await api.core.upsert({
          table: "items",
          tableName: "other",
          data: { id: 9, name: "ConflictAlias" },
        });
        expect(cmConflictUpsert).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        const cmConflictBatch = await api.core.batchInsert({
          table: "items",
          rows: [{ id: 9, name: "ConflictBatch" }],
          onConflict: "IGNORE",
          conflictAction: "ABORT",
        });
        expect(cmConflictBatch).toMatchObject({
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
