/**
 * Core Versioning Disable & Check Dual-Schema and MCP Transport Contract Tests
 *
 * Verifies:
 * - Pure top-level `.strict()` ZodObject registration schemas
 *   (`DisableVersioningSchema`, `CheckVersionSchema`) with complete
 *   `z.toJSONSchema(..., { io: "input" })` metadata exposure
 * - Handler validation schemas (`DisableVersioningValidationSchema`,
 *   `CheckVersionValidationSchema`): aliases, tuple/Set/Map containers,
 *   null/blank siblings, qualified-column inference, XOR checks, idempotency,
 *   and non-plain/dirty container rejection
 * - End-to-end MCP `tools/list`, `tools/call` across both `native` and `wasm`
 *   backends (including SpatiaLite system table guards), and Code Mode parity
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
  CHECK_VERSION_ALIAS_MAP,
  CheckVersionCodeModeValidationSchema,
  CheckVersionDirectPostPreprocessSchema,
  CheckVersionOutputSchema,
  CheckVersionPostPreprocessSchema,
  CheckVersionSchema,
  CheckVersionValidationSchema,
  DISABLE_VERSIONING_ALIAS_MAP,
  DisableVersioningCodeModeValidationSchema,
  DisableVersioningDirectPostPreprocessSchema,
  DisableVersioningOutputSchema,
  DisableVersioningPostPreprocessSchema,
  DisableVersioningSchema,
  DisableVersioningValidationSchema,
  preprocessCheckVersionDirectInput,
  preprocessCheckVersionInput,
  preprocessDisableVersioningDirectInput,
  preprocessDisableVersioningInput,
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

const EXPECTED_DISABLE_VERSIONING_PROPS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "ifExists",
  "if_exists",
  "ignoreMissing",
  "ignore_missing",
] as const;

const EXPECTED_CHECK_VERSION_PROPS = [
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
] as const;

describe("DisableVersioning & CheckVersion Dual-Schema Contract", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(DisableVersioningSchema._zod.def.type).toBe("object");
    expect(DisableVersioningDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(DisableVersioningPostPreprocessSchema._zod.def.type).toBe("object");
    expect(CheckVersionSchema._zod.def.type).toBe("object");
    expect(CheckVersionDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(CheckVersionPostPreprocessSchema._zod.def.type).toBe("object");

    const disableJson = z.toJSONSchema(DisableVersioningSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(disableJson.type).toBe("object");
    expect(disableJson.additionalProperties).toBe(false);
    expect(disableJson.required).toBeUndefined();
    const disableProps = isRecord(disableJson.properties)
      ? disableJson.properties
      : {};
    expect(Object.keys(disableProps).sort()).toEqual(
      [...EXPECTED_DISABLE_VERSIONING_PROPS].sort(),
    );
    for (const key of EXPECTED_DISABLE_VERSIONING_PROPS) {
      const prop = disableProps[key];
      expect(
        isRecord(prop) &&
          typeof prop["description"] === "string" &&
          prop["description"].length > 0,
      ).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }

    const checkJson = z.toJSONSchema(CheckVersionSchema, {
      io: "input",
      unrepresentable: "any",
    });
    expect(checkJson.type).toBe("object");
    expect(checkJson.additionalProperties).toBe(false);
    expect(checkJson.required).toBeUndefined();
    const checkProps = isRecord(checkJson.properties)
      ? checkJson.properties
      : {};
    expect(Object.keys(checkProps).sort()).toEqual(
      [...EXPECTED_CHECK_VERSION_PROPS].sort(),
    );
    for (const key of EXPECTED_CHECK_VERSION_PROPS) {
      const prop = checkProps[key];
      expect(
        isRecord(prop) &&
          typeof prop["description"] === "string" &&
          prop["description"].length > 0,
      ).toBe(true);
      expect(isRecord(prop) && "default" in prop).toBe(false);
    }
    expect(checkProps["rowId"]).toMatchObject({
      description: "Primary key or rowid value of the row",
      type: ["number", "string"],
    });
  });

  it("validates DisableVersioning literally in Direct MCP while gating Code Mode containers/coercions", () => {
    expect(Object.keys(DISABLE_VERSIONING_ALIAS_MAP)).toEqual([
      "tableName",
      "table_name",
      "name",
      "tbl",
      "database",
      "db",
      "alias",
      "if_exists",
      "ignoreMissing",
      "ignore_missing",
    ]);

    const directSamples: unknown[] = [
      { tableName: "events", database: "main", if_exists: true },
      { tbl: "events", ignoreMissing: null, schema: null },
      { table: "events", tableName: "   ", ignore_missing: false },
      { table_name: "dot.test", alias: "main" },
    ];
    for (const raw of directSamples) {
      const once = DisableVersioningValidationSchema.parse(raw);
      const twice = DisableVersioningValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(DisableVersioningSchema.parse(once)).toEqual(once);
    }

    expect(
      DisableVersioningValidationSchema.parse({
        tableName: "events",
        database: "main",
        if_exists: true,
      }),
    ).toEqual({
      table: "main.events",
      ifExists: true,
    });

    expect(
      DisableVersioningValidationSchema.parse({
        table_name: "dot.test",
        alias: "main",
      }),
    ).toEqual({
      table: '"main"."dot.test"',
      ifExists: false,
    });

    const firstDirect = preprocessDisableVersioningDirectInput({
      name: "events",
      db: "main",
      ignoreMissing: true,
    });
    expect(preprocessDisableVersioningDirectInput(firstDirect)).toEqual(
      firstDirect,
    );

    // Direct MCP rejects Code Mode tuples, Sets, Maps, scalar boolean coercions, and blank canonical overrides
    for (const cmOnlyInput of [
      { table: ["events"] },
      { tbl: ["temp", "events"] },
      { table: new Set(["events"]) },
      new Map<string, unknown>([["table", "events"]]),
      { table: "events", ifExists: "yes" },
      { table: "events", if_exists: "true" },
      { table: "events", ignoreMissing: 1 },
      { table: "events", ignoreMissing: 1n },
      { table: "events", ignore_missing: "off" },
      { table: "   ", name: "events" },
      { table: "events", schema: "", db: "main" },
    ]) {
      expect(
        DisableVersioningValidationSchema.safeParse(cmOnlyInput).success,
      ).toBe(false);
    }
    expect(DisableVersioningSchema.safeParse({ table: ["events"] }).success).toBe(
      false,
    );
    expect(
      DisableVersioningSchema.safeParse({ table: "events", ifExists: "yes" })
        .success,
    ).toBe(false);

    // Code Mode retains tuples, Sets, Maps, string/number/BigInt booleans, blank overrides, and idempotency
    expect(
      DisableVersioningCodeModeValidationSchema.parse({
        tableName: "events",
        database: "main",
        if_exists: "yes",
      }),
    ).toEqual({
      table: "main.events",
      ifExists: true,
    });

    expect(
      DisableVersioningCodeModeValidationSchema.parse({
        tbl: ["temp", "events"],
        ignoreMissing: 1n,
        ifExists: null,
        schema: null,
      }),
    ).toEqual({
      table: "temp.events",
      ifExists: true,
    });

    expect(
      DisableVersioningCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table_name", new Set(["events"])],
          ["alias", "main"],
          ["ignore_missing", "off"],
        ]),
      ),
    ).toEqual({
      table: "main.events",
      ifExists: false,
    });

    const firstCm = preprocessDisableVersioningInput({
      name: "events",
      db: "main",
      ignoreMissing: "true",
    });
    const secondCm = preprocessDisableVersioningInput(firstCm);
    expect(secondCm).toEqual(firstCm);
    expect(DisableVersioningCodeModeValidationSchema.parse(secondCm)).toEqual({
      table: "main.events",
      ifExists: true,
    });

    // Reject unknown/collection aliases, blank tables, and dirty/non-plain inputs in both modes without sentinel leaks
    const dirtyArr = Object.assign(["events"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["events"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "events"]]), { extra: 1 });
    const sparseArr: unknown[] = [];
    sparseArr[1] = "events";
    const protoPayload = JSON.parse(
      '{"__proto__":{"polluted":true},"table":"events"}',
    ) as unknown;
    const ctorOwnObj: Record<string, unknown> = { table: "events" };
    Object.defineProperty(ctorOwnObj, "constructor", {
      value: "evil",
      enumerable: true,
    });
    const prototypeOwnObj: Record<string, unknown> = { table: "events" };
    Object.defineProperty(prototypeOwnObj, "prototype", {
      value: { polluted: true },
      enumerable: true,
    });
    const cyclicVer: Record<string, unknown> = { table: "events" };
    cyclicVer["self"] = cyclicVer;

    class CustomDisableInput {
      table = "events";
    }

    for (const invalidInput of [
      null,
      undefined,
      "events",
      123n,
      Symbol("top"),
      () => "events",
      [],
      new Set(["events"]),
      new Date(),
      /events/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomDisableInput(),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      { table: "" },
      { table: "   " },
      { collection: "events" },
      { table: "events", bogusParam: 1 },
      { table: "events", ifExists: "maybe" },
      { table: "events", ifExists: new Date() },
      { table: "events", ifExists: new URL("https://example.com") },
      { table: new URL("https://example.com") },
      { table: dirtyArr },
      { table: sparseArr },
      { table: dirtySet },
      dirtyMap,
      { [Symbol("x")]: 1, table: "events" },
      { table: Symbol("events") },
      { table: "events", schema: Symbol("main") },
      { table: "events", ifExists: Symbol("yes") },
      { table: "events", tableName: "other" },
      { table: "events", schema: "main", db: "temp" },
      { table: "events", ifExists: true, if_exists: false },
      { table: "events", if_exists: false, ignoreMissing: true },
      protoPayload,
      ctorOwnObj,
      prototypeOwnObj,
      cyclicVer,
      Object.create(null),
    ]) {
      expectNoSymbolLeak(DisableVersioningValidationSchema, invalidInput);
      expectNoSymbolLeak(
        DisableVersioningCodeModeValidationSchema,
        invalidInput,
      );
    }

    for (const regBadDisable of [
      { table: "events", bogusParam: 1 },
      { table: Symbol("events") },
      { table: "events", tableName: Symbol("other") },
      { table: "events", schema: Symbol("main") },
      { table: "events", ifExists: Symbol("yes") },
      { table: "events", if_exists: Symbol("yes") },
      { table: "events", ignoreMissing: Symbol("yes") },
      { table: "events", ignore_missing: Symbol("yes") },
      protoPayload,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      expectNoSymbolLeak(DisableVersioningSchema, regBadDisable);
    }
  });

  it("validates CheckVersion literally in Direct MCP while gating Code Mode coercions, BigInt, and omitted-table inference", () => {
    expect(Object.keys(CHECK_VERSION_ALIAS_MAP)).toEqual([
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
    ]);

    const directCheckSamples: unknown[] = [
      {
        tableName: "events",
        database: "main",
        row_id: "9007199254740993",
        id_column: "event_id",
        conditions: null,
        where_clause: null,
      },
      { table: "events", where: "WHERE id = 1" },
      { table: "events", where_clause: "id = 2" },
      { table: "events", filter: { id: 3 } },
      {
        tbl: "events",
        condition: '[{"column":"id","operator":"=","value":4}]',
      },
      { table: "events", conditions: "id = 5" },
      { table: "events", tableName: "   ", rowId: -0, idColumn: "id", column: "   " },
    ];
    for (const raw of directCheckSamples) {
      const once = CheckVersionValidationSchema.parse(raw);
      const twice = CheckVersionValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(CheckVersionSchema.parse(once)).toEqual(once);
    }

    expect(
      CheckVersionValidationSchema.parse({
        tableName: "events",
        database: "main",
        row_id: "9007199254740993",
        id_column: "event_id",
        conditions: null,
        where_clause: null,
      }),
    ).toEqual({
      table: "main.events",
      rowId: "9007199254740993",
      idColumn: "event_id",
    });

    expect(
      CheckVersionValidationSchema.parse({
        table: "events",
        rowId: -0,
      }),
    ).toEqual({
      table: "events",
      rowId: 0,
    });

    const firstDirect = preprocessCheckVersionDirectInput({
      name: "events",
      db: "main",
      where: "WHERE id = 1",
      pk: "id",
    });
    expect(preprocessCheckVersionDirectInput(firstDirect)).toEqual(firstDirect);

    expect(
      CheckVersionValidationSchema.parse({
        table: "events",
        whereClause: '[{"column":"id","operator":"=","value":4}]',
      }),
    ).toEqual({
      table: "events",
      whereClause: '[{"column":"id","operator":"=","value":4}]',
    });

    // Direct MCP rejects BigInt rowId, omitted-table idColumn inference, tuples, Sets, Maps, object in whereClause, and blank overrides
    for (const cmOnlyCheck of [
      { table: "events", row_id: 9007199254740993n },
      { schema: "main", primaryKey: "events.id", id: "uuid-1" },
      { table: ["temp", "events"], rowId: 1 },
      { table: new Set(["events"]), rowId: 1 },
      new Map<string, unknown>([
        ["table", "events"],
        ["rowId", 1],
      ]),
      { table: "events", filter: new Map<string, unknown>([["id", 3]]) },
      { table: "events", whereClause: { id: 4 } },
      { table: "events", idColumn: ["id"], rowId: 1 },
      { table: "   ", name: "events", rowId: 1 },
      { table: "events", schema: "", db: "main", rowId: 1 },
      { table: "events", idColumn: "   ", pk: "id", rowId: 1 },
    ]) {
      expect(CheckVersionValidationSchema.safeParse(cmOnlyCheck).success).toBe(
        false,
      );
    }
    const sparseCheckArr: unknown[] = [];
    sparseCheckArr[1] = 1;
    const protoRegCheckObj = JSON.parse(
      '{"__proto__":{"polluted":true},"table":"events","rowId":1}',
    ) as unknown;
    const ctorRegCheckObj: Record<string, unknown> = {
      table: "events",
      rowId: 1,
    };
    Object.defineProperty(ctorRegCheckObj, "constructor", {
      value: "evil",
      enumerable: true,
    });
    const prototypeRegCheckObj: Record<string, unknown> = {
      table: "events",
      rowId: 1,
    };
    Object.defineProperty(prototypeRegCheckObj, "prototype", {
      value: { polluted: true },
      enumerable: true,
    });

    for (const regBadCheck of [
      { table: ["events"], rowId: 1 },
      { table: "events", rowId: 9007199254740993n },
      { table: "events", rowId: true },
      { table: "events", rowId: [1] },
      { table: "events", rowId: Symbol("secret") },
      { table: "events", idColumn: ["id"], rowId: 1 },
      { table: "events", conditions: '{"__proto__":{}}' },
      { table: "events", conditions: Symbol("secret") },
      { table: "events", conditions: [Symbol("secret")] },
      { table: "events", conditions: new Set([Symbol("secret")]) },
      { table: "events", conditions: { id: Symbol("secret") } },
      { table: "events", conditions: { [Symbol("secret")]: 1 } },
      {
        table: "events",
        conditions: [{ column: "id", operator: "=", value: Symbol("secret") }],
      },
      { table: "events", conditions: sparseCheckArr },
      {
        table: "events",
        conditions: [{ column: "id", operator: "IN", value: sparseCheckArr }],
      },
      { table: Symbol("events"), rowId: 1 },
      { table: "events", schema: Symbol("main"), rowId: 1 },
      { table: "events", idColumn: Symbol("id"), rowId: 1 },
      { table: "events", whereClause: Symbol("id=1") },
      protoRegCheckObj,
      ctorRegCheckObj,
      prototypeRegCheckObj,
      new URL("https://example.com"),
    ]) {
      expectNoSymbolLeak(CheckVersionSchema, regBadCheck);
    }

    // Code Mode retains BigInt rowId, omitted-table inference, tuples, Sets, Maps, JSON whereClause, -0 -> 0, and idempotency
    expect(
      CheckVersionCodeModeValidationSchema.parse({
        table: "events",
        rowId: -0,
      }),
    ).toEqual({
      table: "events",
      rowId: 0,
    });
    expect(
      Object.is(
        CheckVersionCodeModeValidationSchema.parse({
          table: "events",
          rowId: -0,
        }).rowId,
        0,
      ),
    ).toBe(true);
    expect(
      CheckVersionCodeModeValidationSchema.parse({
        tableName: "events",
        database: "main",
        row_id: 9007199254740993n,
        id_column: "event_id",
        conditions: null,
        where_clause: null,
      }),
    ).toEqual({
      table: "main.events",
      rowId: 9007199254740993n,
      idColumn: "event_id",
    });

    expect(
      CheckVersionCodeModeValidationSchema.parse({
        schema: "main",
        primaryKey: "events.id",
        id: "uuid-1",
      }),
    ).toEqual({
      table: "main.events",
      idColumn: "events.id",
      rowId: "uuid-1",
    });

    expect(
      CheckVersionCodeModeValidationSchema.parse({
        table: ["temp", "events"],
        filter: new Map<string, unknown>([["id", 3]]),
      }),
    ).toEqual({
      table: "temp.events",
      conditions: [{ column: "id", operator: "=", value: 3 }],
    });

    expect(
      CheckVersionCodeModeValidationSchema.parse({
        tbl: "events",
        whereClause: '[{"column":"id","operator":"=","value":4}]',
      }),
    ).toEqual({
      table: "events",
      conditions: [{ column: "id", operator: "=", value: 4 }],
    });

    const firstCm = preprocessCheckVersionInput({
      name: "events",
      db: "main",
      where: "WHERE id = 1",
      pk: "id",
    });
    const secondCm = preprocessCheckVersionInput(firstCm);
    expect(secondCm).toEqual(firstCm);
    expect(CheckVersionCodeModeValidationSchema.parse(secondCm)).toEqual({
      table: "main.events",
      whereClause: "id = 1",
      idColumn: "id",
    });

    // XOR violations, invalid types, unknown keys, dirty containers, and sentinel-leak prevention in both modes
    const dirtySet = Object.assign(new Set(["events"]), { extra: 1 });
    const dirtyFilter = Object.assign(new Map([["id", 1]]), { extra: 1 });
    const protoFilter = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const cyclicCheck: Record<string, unknown> = {
      table: "events",
      rowId: 1,
    };
    cyclicCheck["conditions"] = cyclicCheck;

    class CustomCheckInput {
      table = "events";
      rowId = 1;
    }

    for (const invalidInput of [
      null,
      undefined,
      "events",
      123n,
      Symbol("top"),
      () => "events",
      [],
      new Set(["events"]),
      new Date(),
      /events/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomCheckInput(),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      { table: "events" },
      { table: "events", conditions: {} },
      { table: "events", conditions: [] },
      { table: "events", whereClause: "   " },
      { table: "events", where: "WHERE" },
      { table: "events", rowId: 1, whereClause: "   " },
      { table: "events", rowId: 1, conditions: { id: 1 } },
      { table: "events", rowId: 1, where: "id = 1" },
      { table: "events", rowId: Number.POSITIVE_INFINITY },
      { table: "events", rowId: [1] },
      { table: "events", rowId: true },
      { table: "events", rowId: Symbol("secret") },
      { table: "events", rowId: new URL("https://example.com") },
      { table: "events", rowId: sparseCheckArr },
      { table: "events", rowId: 1, idColumn: "   " },
      { collection: "events", rowId: 1 },
      { table: "events", rowId: 1, bogusParam: 1 },
      { table: "events", rowId: new Date() },
      { table: dirtySet, rowId: 1 },
      { table: sparseCheckArr, rowId: 1 },
      { table: new URL("https://example.com"), rowId: 1 },
      { table: "events", condition: new Date() },
      { table: "events", where: /bad/ },
      { table: "events", filter: Symbol("secret") },
      { table: "events", condition: Symbol("secret") },
      { table: "events", where: Symbol("secret") },
      { table: "events", filter: '{"__proto__":{}}' },
      { table: "events", conditions: dirtyFilter },
      { table: "events", conditions: protoFilter },
      { table: "events", conditions: sparseCheckArr },
      {
        table: "events",
        conditions: [{ column: "id", operator: "IN", value: sparseCheckArr }],
      },
      { table: "events", tableName: "other", rowId: 1 },
      { table: "events", schema: "main", db: "temp", rowId: 1 },
      { table: "events", rowId: 1, id: 2 },
      { table: "events", rowId: 1, idColumn: "id", pk: "name" },
      { table: "events", whereClause: "id = 1", where_clause: "id = 2" },
      { table: "events", where: "id = 1", whereClause: "id = 2" },
      { table: "events", conditions: { id: 1 }, filter: { id: 2 } },
      { table: "events", condition: { id: 1 }, filter: { id: 2 } },
      { table: "events", conditions: "id = 1", whereClause: "id = 2" },
      { [Symbol("x")]: 1, table: "events", rowId: 1 },
      protoRegCheckObj,
      ctorRegCheckObj,
      prototypeRegCheckObj,
      cyclicCheck,
    ]) {
      expectNoSymbolLeak(CheckVersionValidationSchema, invalidInput);
      expectNoSymbolLeak(CheckVersionCodeModeValidationSchema, invalidInput);
    }
  });
});

for (const backend of ["native", "wasm"] as const) {
  describe(`${backend} SQLite MCP E2E and Code Mode parity for versioning disable/check`, () => {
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
          val TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO items (id, name, val) VALUES
          (1, 'alpha', 'v1'),
          (2, 'beta', 'v1')
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.test" (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          "my.col" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.test" (id, "my.col") VALUES (1, 'dotted')
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE kv_items (
          k TEXT PRIMARY KEY,
          v TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO kv_items (k, v) VALUES ('k1', 'one')
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE strict_items (
          id INTEGER PRIMARY KEY,
          name TEXT
        ) STRICT
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO strict_items (id, name) VALUES (1, 'strict_one')
      `);
      await adapter.executeWriteQuery(`
        CREATE VIEW items_view AS SELECT id, name FROM items
      `);
      if (backend === "native") {
        await adapter.executeWriteQuery(`
          CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)
        `);
      }
      await adapter.executeWriteQuery(`
        CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, ref TEXT)
      `);
      await adapter.executeWriteQuery(`
        CREATE TABLE geometry_columns (f_table_name TEXT, f_geometry_column TEXT)
      `);

      toolDefs = new Map(
        adapter.getToolDefinitions().map((def) => [def.name, def]),
      );

      mcpServer = new McpServer({
        name: `test-core-p6-${backend}`,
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
        name: `test-client-p6-${backend}`,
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

    it("exposes complete strict MCP tools/list definitions and rejects unknown keys via McpServer", async () => {
      if (client === undefined) {
        throw new Error("MCP test client not initialized");
      }
      const listed = await client.listTools();
      const disableTool = listed.tools.find(
        (t) => t.name === "sqlite_disable_versioning",
      );
      const checkTool = listed.tools.find(
        (t) => t.name === "sqlite_check_version",
      );

      expect(disableTool?.inputSchema.additionalProperties).toBe(false);
      expect(disableTool?.inputSchema.required).toBeUndefined();
      expect(
        Object.keys(disableTool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([...EXPECTED_DISABLE_VERSIONING_PROPS].sort());

      expect(checkTool?.inputSchema.additionalProperties).toBe(false);
      expect(checkTool?.inputSchema.required).toBeUndefined();
      expect(
        Object.keys(checkTool?.inputSchema.properties ?? {}).sort(),
      ).toEqual([...EXPECTED_CHECK_VERSION_PROPS].sort());

      const badDisable = await callMcp("sqlite_disable_versioning", {
        table: "items",
        bogusParam: 1,
      });
      expect(badDisable).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const badCheck = await callMcp("sqlite_check_version", {
        table: "items",
        rowId: 1,
        bogusParam: 1,
      });
      expect(badCheck).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      // Code Mode containers, scalar coercions, and dirty inputs rejected at MCP boundary without sentinel leaks
      for (const [toolName, cmArgs] of [
        ["sqlite_disable_versioning", { table: ["items"] }],
        ["sqlite_disable_versioning", { table: "items", ifExists: "yes" }],
        ["sqlite_check_version", { table: ["items"], rowId: 1 }],
        ["sqlite_check_version", { table: "items", idColumn: ["id"], rowId: 1 }],
        ["sqlite_check_version", { table: "items", rowId: true }],
        ["sqlite_check_version", { table: "items", rowId: [1] }],
        ["sqlite_check_version", { table: "items", conditions: '{"__proto__":{}}' }],
      ] as const) {
        const cmRejected = await client.callTool({
          name: toolName,
          arguments: cmArgs,
        });
        expect(cmRejected.isError).toBe(true);
        expect(JSON.stringify(cmRejected)).not.toMatch(/received symbol/i);
      }

      const checkProtoFilter = await callMcp("sqlite_check_version", {
        table: "items",
        filter: '{"__proto__":{}}',
      });
      expect(CheckVersionOutputSchema.parse(checkProtoFilter)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(JSON.stringify(checkProtoFilter)).not.toMatch(/received symbol/i);
    });

    it("executes sqlite_disable_versioning happy paths, aliases, system guards, and domain errors over MCP", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      // Unversioned without vs with ifExists
      const unversionedErr = await callMcp("sqlite_disable_versioning", {
        table: "items",
      });
      expect(DisableVersioningOutputSchema.parse(unversionedErr)).toMatchObject({
        success: false,
        code: "CONFIG_ERROR",
        sql: "",
      });

      const unversionedOk = await callMcp("sqlite_disable_versioning", {
        tableName: "items",
        ignoreMissing: true,
      });
      expect(DisableVersioningOutputSchema.parse(unversionedOk)).toMatchObject({
        success: true,
      });

      const missingOk = await callMcp("sqlite_disable_versioning", {
        table: "no_such_table",
        ifExists: true,
      });
      expect(DisableVersioningOutputSchema.parse(missingOk)).toMatchObject({
        success: true,
        sql: "",
      });

      // Enable then disable on standard, dotted, WITHOUT ROWID, and STRICT tables
      for (const tbl of ["items", "dot.test", "kv_items", "strict_items"]) {
        const en = await callMcp("sqlite_enable_versioning", { table: tbl });
        expect(en["success"]).toBe(true);
      }

      // Direct MCP rejects swapped (table, schema), swapped table.schema, and empty schema
      const swappedDisErr = await callMcp("sqlite_disable_versioning", {
        table: "main",
        schema: "items",
      });
      expect(DisableVersioningOutputSchema.parse(swappedDisErr)).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
        sql: "",
      });

      const swappedDotDisErr = await callMcp("sqlite_disable_versioning", {
        table: "items.main",
      });
      expect(
        DisableVersioningOutputSchema.parse(swappedDotDisErr),
      ).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
        sql: "",
      });

      const emptySchemaDisErr = await callMcp("sqlite_disable_versioning", {
        table: "items",
        schema: "",
      });
      expect(
        DisableVersioningOutputSchema.parse(emptySchemaDisErr),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        sql: "",
      });

      const disItems = await callMcp("sqlite_disable_versioning", {
        table: "items",
        schema: "main",
      });
      expect(DisableVersioningOutputSchema.parse(disItems)).toMatchObject({
        success: true,
      });

      const disDotted = await callMcp("sqlite_disable_versioning", {
        tbl: "dot.test",
      });
      expect(DisableVersioningOutputSchema.parse(disDotted)).toMatchObject({
        success: true,
      });

      const disKv = await callMcp("sqlite_disable_versioning", {
        table: "kv_items",
      });
      expect(DisableVersioningOutputSchema.parse(disKv)).toMatchObject({
        success: true,
      });

      const disStrict = await callMcp("sqlite_disable_versioning", {
        table: "strict_items",
      });
      expect(DisableVersioningOutputSchema.parse(disStrict)).toMatchObject({
        success: true,
      });

      // Reject system tables (SQLite + SpatiaLite even with ifExists), views, virtual/shadow tables
      for (const sysTbl of [
        "sqlite_master",
        "spatial_ref_sys",
        "geometry_columns",
      ]) {
        const sysErr = await callMcp("sqlite_disable_versioning", {
          table: sysTbl,
          ifExists: true,
        });
        expect(DisableVersioningOutputSchema.parse(sysErr)).toMatchObject({
          success: false,
          code: "CONFIG_ERROR",
          sql: "",
        });
      }

      const objectTables =
        backend === "native"
          ? ["items_view", "docs_fts", "docs_fts_config"]
          : ["items_view"];
      for (const objTbl of objectTables) {
        const objErr = await callMcp("sqlite_disable_versioning", {
          table: objTbl,
        });
        expect(DisableVersioningOutputSchema.parse(objErr)).toMatchObject({
          success: false,
          code: "CONFIG_ERROR",
          sql: "",
        });
      }

      // Blank / missing table returns structured handler VALIDATION_ERROR with recoverable: false
      for (const badArgs of [{}, { table: "   " }]) {
        const valErr = await callMcp("sqlite_disable_versioning", badArgs);
        expect(DisableVersioningOutputSchema.parse(valErr)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          recoverable: false,
          sql: "",
        });
      }
    });

    it("executes sqlite_check_version happy paths, aliases, system guards, and Code Mode parity", async () => {
      if (adapter === undefined || client === undefined) {
        throw new Error("Test setup not initialized");
      }

      for (const tbl of ["items", "dot.test", "kv_items", "strict_items"]) {
        const en = await callMcp("sqlite_enable_versioning", { table: tbl });
        expect(en["success"]).toBe(true);
      }

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "strict_items",
            rowId: 1,
          }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", { table: "items", rowId: 1 }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      const upd = await callMcp("sqlite_conditional_update", {
        table: "items",
        rowId: 1,
        expectedVersion: 1,
        data: { val: "v2" },
      });
      expect(upd["success"]).toBe(true);

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            tableName: "items",
            database: "main",
            id: 1,
            id_column: "id",
          }),
        ),
      ).toMatchObject({ success: true, version: 2 });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            conditions: { name: "beta" },
          }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            where: "WHERE id = 2",
          }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "dot.test",
            rowId: 1,
          }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "kv_items",
            rowId: "k1",
            pk: "k",
          }),
        ),
      ).toMatchObject({ success: true, version: 1 });

      // Domain errors
      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", { table: "items", rowId: 9999 }),
        ),
      ).toMatchObject({ success: false, code: "RESOURCE_NOT_FOUND" });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            rowId: 1,
            idColumn: "no_col",
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "no_such_table",
            rowId: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            whereClause: "1=1; DROP TABLE items",
          }),
        ),
      ).toMatchObject({ success: false, code: "UNSAFE_WHERE_CLAUSE" });

      const checkProtectedTables =
        backend === "native"
          ? [
              "sqlite_master",
              "spatial_ref_sys",
              "geometry_columns",
              "items_view",
              "docs_fts",
              "docs_fts_config",
            ]
          : [
              "sqlite_master",
              "spatial_ref_sys",
              "geometry_columns",
              "items_view",
            ];
      for (const sysTbl of checkProtectedTables) {
        expect(
          CheckVersionOutputSchema.parse(
            await callMcp("sqlite_check_version", { table: sysTbl, rowId: 1 }),
          ),
        ).toMatchObject({ success: false, code: "CONFIG_ERROR" });
      }

      for (const badArgs of [
        {},
        { table: "items" },
        { table: "items", rowId: 1, conditions: { id: 1 } },
        { table: "items", rowId: 1, whereClause: "id = 1" },
      ]) {
        expect(
          CheckVersionOutputSchema.parse(
            await callMcp("sqlite_check_version", badArgs),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          recoverable: false,
        });
      }

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            idColumn: "main",
            rowId: 1,
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      expect(
        CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", {
            table: "items",
            idColumn: "no_col",
            rowId: "name",
          }),
        ),
      ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

      for (const literalMissingTable of [
        { table: "main", schema: "items", rowId: 1 },
        { table: "main", idColumn: "items", rowId: 1 },
        { table: "items.id", rowId: 1 },
        { table: "items.main", rowId: 1 },
      ]) {
        expect(
          CheckVersionOutputSchema.parse(
            await callMcp("sqlite_check_version", literalMissingTable),
          ),
        ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
      }

      for (const directInvalidCheck of [
        { table: "items", schema: "", rowId: 1 },
        { idColumn: "items.id", rowId: 1 },
        { table: "  ", tableName: "items", rowId: 1 },
        {
          table: "items",
          whereClause: '[{"column":"id","operator":"=","value":1}]',
        },
      ]) {
        const res = CheckVersionOutputSchema.parse(
          await callMcp("sqlite_check_version", directInvalidCheck),
        );
        expect(res.success).toBe(false);
      }

      // Direct & Code Mode handler hardening checks (zero "received symbol" leaks)
      const disableHandler = toolDefs.get("sqlite_disable_versioning")?.handler;
      const checkHandler = toolDefs.get("sqlite_check_version")?.handler;
      expect(disableHandler).toBeDefined();
      expect(checkHandler).toBeDefined();

      const ctx = {
        timestamp: new Date(),
        requestId: "test-req",
        scopes: ["read", "write", "admin"],
      } as never;
      const cmCtx = {
        timestamp: new Date(),
        requestId: "test-cm-req",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never;

      const sparseHandlerArr: unknown[] = [];
      sparseHandlerArr[1] = "items";
      const ctorHandlerOwn: Record<string, unknown> = {
        table: "items",
        rowId: 1,
      };
      Object.defineProperty(ctorHandlerOwn, "constructor", {
        value: "evil",
        enumerable: true,
      });
      const prototypeHandlerOwn: Record<string, unknown> = {
        table: "items",
        rowId: 1,
      };
      Object.defineProperty(prototypeHandlerOwn, "prototype", {
        value: { polluted: true },
        enumerable: true,
      });
      const protoHandlerObj = JSON.parse(
        '{"__proto__":{"polluted":true},"table":"items","rowId":1}',
      ) as unknown;

      for (const badRaw of [
        null,
        undefined,
        new Date(),
        new URL("https://example.com"),
        new Int32Array([1, 2]),
        new Set(["items"]),
        { [Symbol("x")]: 1, table: "items", rowId: 1 },
        protoHandlerObj,
        ctorHandlerOwn,
        prototypeHandlerOwn,
        { collection: "items", rowId: 1 },
        { table: sparseHandlerArr, rowId: 1 },
        { table: Object.assign(["main", "items"], { extra: 1 }), rowId: 1 },
        { table: Object.assign(new Set(["items"]), { extra: 1 }), rowId: 1 },
        { table: "items", rowId: 1, bogusParam: 1 },
      ]) {
        for (const activeCtx of [ctx, cmCtx]) {
          const chkErr = (await checkHandler?.(badRaw, activeCtx)) as Record<
            string,
            unknown
          >;
          expect(chkErr["success"]).toBe(false);
          expect(chkErr["code"]).toBe("VALIDATION_ERROR");
          expect(chkErr["category"]).toBe("validation");
          expect(chkErr["recoverable"]).toBe(false);
          expect(JSON.stringify(chkErr)).not.toMatch(/received symbol/i);

          const disErr = (await disableHandler?.(badRaw, activeCtx)) as Record<
            string,
            unknown
          >;
          expect(disErr["success"]).toBe(false);
          expect(disErr["code"]).toBe("VALIDATION_ERROR");
          expect(disErr["category"]).toBe("validation");
          expect(disErr["recoverable"]).toBe(false);
          expect(disErr["sql"]).toBe("");
          expect(JSON.stringify(disErr)).not.toMatch(/received symbol/i);
        }
      }

      for (const badCheckOnly of [
        { table: "items", filter: '{"__proto__":{}}' },
        { table: "items", conditions: new Date() },
        {
          table: "items",
          conditions: [{ column: "id", operator: "IN", value: sparseHandlerArr }],
        },
        { table: "items", where: /bad/ },
      ]) {
        for (const activeCtx of [ctx, cmCtx]) {
          const chkOnlyErr = (await checkHandler?.(
            badCheckOnly,
            activeCtx,
          )) as Record<string, unknown>;
          expect(chkOnlyErr["success"]).toBe(false);
          expect(chkOnlyErr["code"]).toBe("VALIDATION_ERROR");
          expect(chkOnlyErr["category"]).toBe("validation");
          expect(chkOnlyErr["recoverable"]).toBe(false);
          expect(JSON.stringify(chkOnlyErr)).not.toMatch(/received symbol/i);
        }
      }

      const disCollectionErr = (await disableHandler?.(
        { collection: "items" },
        ctx,
      )) as Record<string, unknown>;
      expect(disCollectionErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        sql: "",
      });

      // Conflicting aliases rejected in Direct MCP and Code Mode, plus context.readonly enforcement
      for (const directConflictDis of [
        { table: "items", tableName: "kv_items" },
        { table: "items", schema: "main", db: "temp" },
        { table: "items", ifExists: true, if_exists: false },
      ]) {
        expect(
          DisableVersioningOutputSchema.parse(
            await callMcp("sqlite_disable_versioning", directConflictDis),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          sql: "",
        });
      }

      for (const directConflictChk of [
        { table: "items", tableName: "kv_items", rowId: 1 },
        { table: "items", rowId: 1, id: 2 },
        { table: "items", rowId: 1, idColumn: "id", pk: "name" },
        { table: "items", conditions: { id: 1 }, filter: { id: 2 } },
        { table: "items", where: "id = 1", whereClause: "id = 2" },
      ]) {
        expect(
          CheckVersionOutputSchema.parse(
            await callMcp("sqlite_check_version", directConflictChk),
          ),
        ).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
      }

      for (const roCtx of [
        { timestamp: new Date(), requestId: "ro-dis-direct", readonly: true },
        {
          timestamp: new Date(),
          requestId: "ro-dis-cm",
          isCodeMode: true,
          readonly: true,
        },
      ]) {
        for (const roArgs of [
          { table: "items" },
          { table: "no_such_table", ifExists: true },
        ]) {
          const roRes = DisableVersioningOutputSchema.parse(
            await disableHandler?.(roArgs, roCtx),
          );
          expect(roRes).toMatchObject({
            success: false,
            code: "CODEMODE_READONLY_VIOLATION",
            category: "permission",
            recoverable: false,
            sql: "",
          });
        }
        const roChk = CheckVersionOutputSchema.parse(
          await checkHandler?.({ table: "items", rowId: 1 }, roCtx),
        );
        expect(roChk).toMatchObject({ success: true, version: 2 });
      }

      // Code Mode parity (including swapped schema/table, omitted-table inference, string-boolean coercion, and conflict rejection)
      const cmHandlerCondConflict = CheckVersionOutputSchema.parse(
        await checkHandler?.(
          { table: "items", conditions: "id = 1", whereClause: "id = 2" },
          cmCtx,
        ),
      );
      expect(cmHandlerCondConflict).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });

      const api = createSqliteApi(adapter.getToolDefinitions(), ctx);
      for (const cmConflictChk of [
        { table: "items", tableName: "kv_items", rowId: 1 },
        { table: "items", rowId: 1, id: 2 },
        { table: "items", rowId: 1, row_id: 2 },
        { table: "items", rowId: 1, idColumn: "id", pk: "name" },
        { table: "items", rowId: 1, idColumn: "id", id_column: "name" },
        { table: "items", conditions: { id: 1 }, filter: { id: 2 } },
        { table: "items", where: "id = 1", whereClause: "id = 2" },
        { table: "items", whereClause: "id = 1", where_clause: "id = 2" },
      ]) {
        const cmChkErr = (await api.core["checkVersion"]?.(
          cmConflictChk,
        )) as Record<string, unknown>;
        expect(CheckVersionOutputSchema.parse(cmChkErr)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
      }

      // Code Mode polymorphism intentionally combines raw SQL conditions + whereClause via AND
      const cmCombinedCondWhere = CheckVersionOutputSchema.parse(
        await api.core["checkVersion"]?.({
          table: "items",
          conditions: "id = 1",
          whereClause: "name = 'alpha'",
        }),
      );
      expect(cmCombinedCondWhere).toMatchObject({ success: true, version: 2 });

      for (const cmConflictDis of [
        { table: "items", tableName: "kv_items" },
        { table: "items", table_name: "kv_items" },
        { table: "items", schema: "main", db: "temp" },
        { table: "items", ifExists: true, if_exists: false },
      ]) {
        const cmDisErr = (await api.core["disableVersioning"]?.(
          cmConflictDis,
        )) as Record<string, unknown>;
        expect(DisableVersioningOutputSchema.parse(cmDisErr)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          sql: "",
        });
      }

      const cmChk = (await api.core["checkVersion"]?.("items", 1)) as Record<
        string,
        unknown
      >;
      expect(cmChk).toMatchObject({ success: true, version: 2 });

      const cmChkSwapped = (await api.core["checkVersion"]?.({
        table: "main",
        schema: "items",
        rowId: 1,
      })) as Record<string, unknown>;
      expect(cmChkSwapped).toMatchObject({ success: true, version: 2 });

      const cmChkInferred = (await api.core["checkVersion"]?.({
        idColumn: "items.id",
        rowId: 1,
      })) as Record<string, unknown>;
      expect(cmChkInferred).toMatchObject({ success: true, version: 2 });

      const cmDisSwapped = (await api.core["disableVersioning"]?.({
        table: "main",
        schema: "items",
      })) as Record<string, unknown>;
      expect(cmDisSwapped["success"]).toBe(true);

      const cmDisCoerced = (await api.core["disableVersioning"]?.({
        table: "items",
        ifExists: "yes",
      })) as Record<string, unknown>;
      expect(cmDisCoerced["success"]).toBe(true);
    });
  });
}
