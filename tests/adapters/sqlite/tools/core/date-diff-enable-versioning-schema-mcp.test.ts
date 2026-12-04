/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_date_diff` and `sqlite_enable_versioning`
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
  DateDiffCodeModeValidationSchema,
  DateDiffDirectPostPreprocessSchema,
  DateDiffPostPreprocessSchema,
  DateDiffSchema,
  DateDiffValidationSchema,
  EnableVersioningCodeModeValidationSchema,
  EnableVersioningDirectPostPreprocessSchema,
  EnableVersioningPostPreprocessSchema,
  EnableVersioningSchema,
  EnableVersioningValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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
      path.join(os.tmpdir(), "db-mcp-date-diff-ver-native-"),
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
    name: "db-mcp-date-diff-ver-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("core"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "date-diff-ver-test-client",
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

describe("sqlite_date_diff and sqlite_enable_versioning dual schemas", () => {
  it("exposes pure top-level strict ZodObject JSON Schemas with descriptions and zero defaults", () => {
    expect(DateDiffSchema).toBeInstanceOf(z.ZodObject);
    expect(DateDiffDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(DateDiffPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(EnableVersioningSchema).toBeInstanceOf(z.ZodObject);
    expect(EnableVersioningDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(EnableVersioningPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const diffJson = z.toJSONSchema(DateDiffSchema, { io: "input" });
    expect(diffJson.additionalProperties).toBe(false);
    expect(diffJson.required).toBeUndefined();
    const diffProps = diffJson.properties ?? {};
    expect(diffProps["unit"]).toMatchObject({
      type: "string",
      enum: ["days", "hours", "minutes", "seconds"],
    });
    expect(diffProps["limit"]).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 1000,
    });
    expect(diffProps["selectColumns"]).toMatchObject({
      type: "array",
      items: { type: "string" },
    });
    expect(Object.keys(diffProps).sort()).toEqual([
      "alias",
      "col1",
      "col2",
      "col_1",
      "col_2",
      "cols",
      "column1",
      "column2",
      "columnName1",
      "columnName2",
      "columnNames",
      "column_1",
      "column_2",
      "column_name_1",
      "column_name_2",
      "column_names",
      "columns",
      "condition",
      "conditions",
      "database",
      "db",
      "endColumn",
      "end_column",
      "fields",
      "filter",
      "limit",
      "maxResults",
      "maxRows",
      "max_results",
      "max_rows",
      "name",
      "returnColumns",
      "return_columns",
      "schema",
      "select",
      "selectColumns",
      "select_columns",
      "startColumn",
      "start_column",
      "table",
      "tableName",
      "table_name",
      "tbl",
      "unit",
      "where",
      "whereClause",
      "where_clause",
    ]);
    for (const [key, prop] of Object.entries(diffProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const verJson = z.toJSONSchema(EnableVersioningSchema, { io: "input" });
    expect(verJson.additionalProperties).toBe(false);
    expect(verJson.required).toBeUndefined();
    const verProps = verJson.properties ?? {};
    expect(Object.keys(verProps).sort()).toEqual([
      "alias",
      "database",
      "db",
      "name",
      "schema",
      "table",
      "tableName",
      "table_name",
      "tbl",
    ]);
    for (const [key, prop] of Object.entries(verProps)) {
      expect(isRecord(prop), `${key} property should be an object`).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
        expect("default" in prop).toBe(false);
      }
    }

    const diffDirectPostJson = z.toJSONSchema(
      DateDiffDirectPostPreprocessSchema,
      {
        io: "input",
      },
    );
    expect(diffDirectPostJson.additionalProperties).toBe(false);
    expect(Object.keys(diffDirectPostJson.properties ?? {}).sort()).toEqual([
      "column1",
      "column2",
      "conditions",
      "limit",
      "schema",
      "selectColumns",
      "table",
      "unit",
      "whereClause",
    ]);

    const diffPostJson = z.toJSONSchema(DateDiffPostPreprocessSchema, {
      io: "input",
    });
    expect(diffPostJson.additionalProperties).toBe(false);
    expect(Object.keys(diffPostJson.properties ?? {}).sort()).toEqual([
      "column1",
      "column2",
      "conditions",
      "limit",
      "selectColumns",
      "table",
      "unit",
      "whereClause",
    ]);

    const verDirectPostJson = z.toJSONSchema(
      EnableVersioningDirectPostPreprocessSchema,
      {
        io: "input",
      },
    );
    expect(verDirectPostJson.additionalProperties).toBe(false);
    expect(Object.keys(verDirectPostJson.properties ?? {}).sort()).toEqual([
      "schema",
      "table",
    ]);
    expect(verDirectPostJson.required).toEqual(["table"]);

    const verPostJson = z.toJSONSchema(EnableVersioningPostPreprocessSchema, {
      io: "input",
    });
    expect(verPostJson.additionalProperties).toBe(false);
    expect(Object.keys(verPostJson.properties ?? {}).sort()).toEqual([
      "table",
    ]);
    expect(verPostJson.required).toEqual(["table"]);
  });

  it("validates Direct MCP literally while gating Code Mode coercions, containers, and dotted inference behind *CodeModeValidationSchema", () => {
    const directDiffSamples: unknown[] = [
      {
        tableName: "events",
        endColumn: "end_ts",
        startColumn: "start_ts",
        unit: "hours",
        maxResults: 10,
        returnColumns: ["id", "name"],
        where: "WHERE id > 0",
      },
      {
        tbl: "events",
        db: "main",
        col_1: "end_ts",
        col_2: "start_ts",
        unit: "minutes",
        max_rows: 5,
        cols: ["id"],
        condition: { id: 1 },
      },
      {
        table: "events",
        columns: ["end_ts", "start_ts"],
        unit: "seconds",
        where_clause: "id = 1",
      },
      {
        table: "events",
        tableName: "   ",
        schema: null,
        column_name_1: "end_ts",
        column_name_2: "start_ts",
        columns: ["id", "status"],
        unit: "days",
        selectColumns: null,
        limit: null,
      },
    ];

    for (const raw of directDiffSamples) {
      const once = DateDiffValidationSchema.parse(raw);
      const twice = DateDiffValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(DateDiffSchema.parse(once)).toEqual(once);
      expect(once.table.length).toBeGreaterThan(0);
      expect(once.column1.length).toBeGreaterThan(0);
      expect(once.column2.length).toBeGreaterThan(0);
    }

    expect(
      DateDiffValidationSchema.parse({
        table_name: "dot.test",
        alias: "main",
        columns: ["end_ts", "start_ts"],
        unit: "days",
        fields: ["id"],
      }),
    ).toEqual({
      table: '"main"."dot.test"',
      column1: "end_ts",
      column2: "start_ts",
      unit: "days",
      limit: 50,
      selectColumns: ["id"],
    });

    const directVerSamples: unknown[] = [
      { tableName: "users" },
      { table_name: "users", database: "main" },
      { table: "users", tableName: "   ", schema: null },
      { tbl: "dot.test", alias: "main" },
    ];

    for (const raw of directVerSamples) {
      const once = EnableVersioningValidationSchema.parse(raw);
      const twice = EnableVersioningValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(EnableVersioningSchema.parse(once)).toEqual(once);
      expect(once.table.length).toBeGreaterThan(0);
    }

    expect(
      EnableVersioningValidationSchema.parse({
        table_name: "dot.test",
        alias: "main",
      }),
    ).toEqual({ table: '"main"."dot.test"' });

    // Direct MCP rejects Code Mode containers, scalar coercions, unit aliases, CSV/JSON strings, blank overrides, and omitted table
    for (const cmOnlyDiff of [
      {
        table: ["main", "events"],
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: new Set(["events"]),
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      new Map<string, unknown>([
        ["name", "events"],
        ["columns", ["end_ts", "start_ts"]],
        ["unit", "hours"],
      ]),
      {
        table: "events",
        column1: ["end_ts"],
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "HR",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: '"DAYS"',
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: "10",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: 5n,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: "id, name",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        cols: new Set(["id"]),
      },
      {
        table: "events",
        columns: "end_ts, start_ts",
        unit: "days",
      },
      {
        column1: "main.events.end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "   ",
        tableName: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "events",
        schema: "",
        db: "main",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "events",
        column1: "   ",
        col1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "events",
        column1: "   ",
        columns: ["end_ts", "start_ts"],
        unit: "days",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        whereClause: { id: 1 },
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: ["id"],
        columns: ["title"],
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        returnColumns: ["id"],
        columns: ["title"],
      },
    ]) {
      expect(DateDiffValidationSchema.safeParse(cmOnlyDiff).success).toBe(
        false,
      );
    }

    for (const cmOnlyRegDiff of [
      {
        table: ["events"],
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "day",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: "10",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: "id",
      },
    ]) {
      expect(DateDiffSchema.safeParse(cmOnlyRegDiff).success).toBe(false);
    }

    for (const cmOnlyVer of [
      { table: ["main", "users"] },
      { table: new Set(["users"]) },
      { tbl: ["users"], db: new Set(["main"]) },
      new Map<string, unknown>([
        ["tableName", "users"],
        ["alias", "main"],
      ]),
      { table: "  ", name: "users" },
      { table: "users", schema: "", db: "main" },
    ]) {
      expect(
        EnableVersioningValidationSchema.safeParse(cmOnlyVer).success,
      ).toBe(false);
    }
    expect(
      EnableVersioningSchema.safeParse({ table: ["users"] }).success,
    ).toBe(false);
    expect(
      EnableVersioningSchema.safeParse({ table: new Set(["users"]) }).success,
    ).toBe(false);

    // Code Mode schemas retain tuples, Sets, Maps, coercions, unit aliases, blank overrides, and qualified-column inference
    const cmDiffSamples: unknown[] = [
      {
        tableName: "events",
        endColumn: "end_ts",
        startColumn: "start_ts",
        unit: "HR",
        maxResults: "10",
        returnColumns: "id, name",
        where: "id > 0",
      },
      {
        tbl: "events",
        db: "main",
        col_1: "end_ts",
        col_2: "start_ts",
        unit: "mins",
        max_rows: 5,
        cols: new Set(["id"]),
        condition: { id: 1 },
      },
      {
        table: ["main", "events"],
        columns: ["end_ts", "start_ts"],
        unit: "sec",
      },
      {
        column1: "main.events.end_ts",
        column2: "start_ts",
        unit: "d",
        table: "   ",
        tableName: "events",
        schema: "main",
        selectColumns: null,
        limit: null,
      },
      {
        table: "events",
        column_name_1: "end_ts",
        column_name_2: "start_ts",
        columns: "id, status",
        unit: "days",
      },
      new Map<string, unknown>([
        ["name", "events"],
        ["alias", "main"],
        ["columns", "end_ts, start_ts"],
        ["unit", "hours"],
        ["fields", ["id"]],
        ["max_results", "25"],
      ]),
    ];

    for (const raw of cmDiffSamples) {
      const once = DateDiffCodeModeValidationSchema.parse(raw);
      const twice = DateDiffCodeModeValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(DateDiffSchema.parse(once)).toEqual(once);
      expect(once.table.length).toBeGreaterThan(0);
      expect(once.column1.length).toBeGreaterThan(0);
      expect(once.column2.length).toBeGreaterThan(0);
    }

    const pairedDiff = DateDiffCodeModeValidationSchema.parse({
      table: ["main", "events"],
      columns: '["end_ts", "start_ts"]',
      unit: "d",
    });
    expect(pairedDiff.table).toBe("main.events");
    expect(pairedDiff.column1).toBe("end_ts");
    expect(pairedDiff.column2).toBe("start_ts");
    expect(pairedDiff.unit).toBe("days");
    expect(pairedDiff.limit).toBe(50);

    const inferredTwoDot = DateDiffCodeModeValidationSchema.parse({
      columns: ["events.end_ts", "events.start_ts"],
      unit: "hours",
    });
    expect(inferredTwoDot.table).toBe("events");
    expect(inferredTwoDot.column1).toBe("events.end_ts");
    expect(inferredTwoDot.column2).toBe("events.start_ts");

    const cmVerSamples: unknown[] = [
      { tableName: "users" },
      { table_name: "users", database: "main" },
      { name: ["users"], db: new Set(["main"]) },
      { tbl: new Set(["main", "users"]) },
      { table: ["main", "users"] },
      { table: "  ", name: "users", schema: null },
      new Map<string, unknown>([
        ["tableName", "users"],
        ["alias", "main"],
      ]),
    ];

    for (const raw of cmVerSamples) {
      const once = EnableVersioningCodeModeValidationSchema.parse(raw);
      const twice = EnableVersioningCodeModeValidationSchema.parse(once);
      expect(twice).toEqual(once);
      expect(EnableVersioningSchema.parse(once)).toEqual(once);
      expect(once.table.length).toBeGreaterThan(0);
    }

    expect(
      EnableVersioningCodeModeValidationSchema.parse({
        table: ["main", "users"],
      }).table,
    ).toBe("main.users");
  });

  it("rejects unknown keys, invalid bounds/units, non-plain objects, dirty containers, and __proto__/Symbol keys", () => {
    class CustomInput {
      table = "events";
      column1 = "end_ts";
      column2 = "start_ts";
      unit = "days";
    }

    const dirtyMap = new Map<unknown, unknown>([
      ["table", "events"],
      ["column1", "end_ts"],
      ["column2", "start_ts"],
      ["unit", "days"],
    ]);
    Object.defineProperty(dirtyMap, "extra", {
      value: 1,
      enumerable: true,
    });

    const dirtySet = new Set(["id"]);
    Object.defineProperty(dirtySet, "extra", {
      value: 1,
      enumerable: true,
    });

    const dirtyArray = ["id"];
    Object.defineProperty(dirtyArray, "extra", {
      value: 1,
      enumerable: true,
    });

    const protoObj = JSON.parse(
      '{"__proto__":{"polluted":true},"table":"events","column1":"end_ts","column2":"start_ts","unit":"days"}',
    ) as unknown;

    const symObj = {
      [Symbol("evil")]: true,
      table: "events",
      column1: "end_ts",
      column2: "start_ts",
      unit: "days",
    };

    const sparseArr: unknown[] = [];
    sparseArr[1] = "id";

    const ctorOwnObj: Record<string, unknown> = {
      table: "events",
      column1: "end_ts",
      column2: "start_ts",
      unit: "days",
    };
    Object.defineProperty(ctorOwnObj, "constructor", {
      value: "evil",
      enumerable: true,
    });

    const prototypeOwnObj: Record<string, unknown> = {
      table: "events",
      column1: "end_ts",
      column2: "start_ts",
      unit: "days",
    };
    Object.defineProperty(prototypeOwnObj, "prototype", {
      value: { polluted: true },
      enumerable: true,
    });

    const cyclicDiff: Record<string, unknown> = {
      table: "events",
      column1: "end_ts",
      column2: "start_ts",
      unit: "days",
    };
    cyclicDiff["conditions"] = cyclicDiff;

    const cyclicVer: Record<string, unknown> = { table: "events" };
    cyclicVer["self"] = cyclicVer;

    for (const badDiff of [
      null,
      undefined,
      {},
      { table: "   ", column1: "end_ts", column2: "start_ts", unit: "days" },
      { table: "events", column1: "   ", column2: "start_ts", unit: "days" },
      { table: "events", column1: "end_ts", column2: "start_ts", unit: "years" },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: 0,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: -0,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: 1001,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: "",
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        limit: new Set([5]),
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: ["   "],
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: sparseArr,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        bogusParam: 123,
      },
      new Date(),
      /events/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomInput(),
      new Uint8Array([1, 2, 3]),
      new Int32Array([1, 2, 3]),
      new ArrayBuffer(8),
      new Set(["events"]),
      ["events"],
      dirtyMap,
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: dirtySet,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        columns: dirtyArray,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        columns: sparseArr,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: new Date(),
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: new URL("https://example.com"),
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        where: /bad/,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        filter: '{"__proto__":{}}',
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: sparseArr,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: [{ column: "id", operator: "IN", value: sparseArr }],
      },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      symObj,
      cyclicDiff,
    ]) {
      const directDiffRes = DateDiffValidationSchema.safeParse(badDiff);
      expect(
        directDiffRes.success,
        "DateDiffValidationSchema should reject invalid input",
      ).toBe(false);
      if (!directDiffRes.success) {
        expect(directDiffRes.error.message).not.toMatch(/received symbol/i);
      }

      const cmDiffRes = DateDiffCodeModeValidationSchema.safeParse(badDiff);
      expect(
        cmDiffRes.success,
        "DateDiffCodeModeValidationSchema should reject invalid input",
      ).toBe(false);
      if (!cmDiffRes.success) {
        expect(cmDiffRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badVer of [
      null,
      undefined,
      {},
      { table: "" },
      { table: "   " },
      { table: "events", bogusParam: 123 },
      { collection: "events" },
      new Date(),
      /events/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomInput(),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(4),
      new Set(["events"]),
      ["events"],
      dirtyMap,
      { table: dirtySet },
      { table: dirtyArray },
      { table: sparseArr },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      symObj,
      cyclicVer,
    ]) {
      const directVerRes = EnableVersioningValidationSchema.safeParse(badVer);
      expect(
        directVerRes.success,
        "EnableVersioningValidationSchema should reject invalid input",
      ).toBe(false);
      if (!directVerRes.success) {
        expect(directVerRes.error.message).not.toMatch(/received symbol/i);
      }

      const cmVerRes =
        EnableVersioningCodeModeValidationSchema.safeParse(badVer);
      expect(
        cmVerRes.success,
        "EnableVersioningCodeModeValidationSchema should reject invalid input",
      ).toBe(false);
      if (!cmVerRes.success) {
        expect(cmVerRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const regBadDiff of [
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        bogusParam: 123,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        selectColumns: sparseArr,
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: '{"__proto__":{}}',
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: Symbol("secret"),
      },
      {
        table: "events",
        column1: "end_ts",
        column2: "start_ts",
        unit: "days",
        conditions: [{ column: "id", operator: "IN", value: sparseArr }],
      },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      const regRes = DateDiffSchema.safeParse(regBadDiff);
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const regBadVer of [
      { table: "events", bogusParam: 123 },
      protoObj,
      ctorOwnObj,
      prototypeOwnObj,
      new URL("https://example.com"),
    ]) {
      const regRes = EnableVersioningSchema.safeParse(regBadVer);
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.message).not.toMatch(/received symbol/i);
      }
    }
  });
});

for (const backend of ["native", "wasm"] as const) {
  describe(`${backend} SQLite MCP E2E and Code Mode parity for sqlite_date_diff and sqlite_enable_versioning`, () => {
    it("exposes complete strict MCP tools/list schemas and rejects unknown keys via McpServer", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT, start_ts TEXT, end_ts TEXT)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO events VALUES (1, 'launch', '2026-01-01 00:00:00', '2026-01-02 00:00:00')",
        );

        const { client, close } = await createMcpPair(adapter);
        try {
          const listRes = await client.listTools();
          const diffTool = listRes.tools.find(
            (t) => t.name === "sqlite_date_diff",
          );
          const verTool = listRes.tools.find(
            (t) => t.name === "sqlite_enable_versioning",
          );

          expect(diffTool).toBeDefined();
          expect(diffTool?.inputSchema.additionalProperties).toBe(false);
          expect(diffTool?.inputSchema.required).toBeUndefined();
          expect(Object.keys(diffTool?.inputSchema.properties ?? {})).toContain(
            "endColumn",
          );
          expect(Object.keys(diffTool?.inputSchema.properties ?? {})).toContain(
            "column_1",
          );

          expect(verTool).toBeDefined();
          expect(verTool?.inputSchema.additionalProperties).toBe(false);
          expect(verTool?.inputSchema.required).toBeUndefined();
          expect(Object.keys(verTool?.inputSchema.properties ?? {})).toEqual(
            expect.arrayContaining(["table", "tableName", "schema", "db"]),
          );

          // Unknown keys rejected by MCP registration schema
          const diffBogus = await client.callTool({
            name: "sqlite_date_diff",
            arguments: {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              bogusParam: 123,
            },
          });
          expect(diffBogus.isError).toBe(true);

          const diffBadUnit = await client.callTool({
            name: "sqlite_date_diff",
            arguments: {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "years",
            },
          });
          expect(diffBadUnit.isError).toBe(true);

          const verBogus = await client.callTool({
            name: "sqlite_enable_versioning",
            arguments: {
              table: "events",
              bogusParam: 123,
            },
          });
          expect(verBogus.isError).toBe(true);

          // Code Mode coercions rejected at MCP boundary
          for (const cmDiffArgs of [
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "day",
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              limit: "1",
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              selectColumns: "id, title",
            },
            {
              table: "events",
              columns: "end_ts, start_ts",
              unit: "days",
            },
            {
              table: ["events"],
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
            },
          ]) {
            const rejected = await client.callTool({
              name: "sqlite_date_diff",
              arguments: cmDiffArgs,
            });
            expect(rejected.isError).toBe(true);
          }

          const verTupleRejected = await client.callTool({
            name: "sqlite_enable_versioning",
            arguments: { table: ["events"] },
          });
          expect(verTupleRejected.isError).toBe(true);

          // Missing/blank required inputs reach handler and return structured VALIDATION_ERROR
          const diffEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {},
            }),
          );
          expect(diffEmpty["success"]).toBe(false);
          expect(diffEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(diffEmpty["recoverable"]).toBe(false);

          const diffProtoFilter = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                column1: "end_ts",
                column2: "start_ts",
                unit: "days",
                filter: '{"__proto__":{}}',
              },
            }),
          );
          expect(diffProtoFilter["success"]).toBe(false);
          expect(diffProtoFilter["code"]).toBe("VALIDATION_ERROR");
          expect(diffProtoFilter["recoverable"]).toBe(false);
          expect(JSON.stringify(diffProtoFilter)).not.toMatch(/received symbol/i);

          const diffProtoCond = await client.callTool({
            name: "sqlite_date_diff",
            arguments: {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              conditions: '{"__proto__":{}}',
            },
          });
          expect(diffProtoCond.isError).toBe(true);
          expect(JSON.stringify(diffProtoCond)).not.toMatch(/received symbol/i);

          const diffBlankCol = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                column1: "end_ts",
                column2: "   ",
                unit: "days",
              },
            }),
          );
          expect(diffBlankCol["success"]).toBe(false);
          expect(diffBlankCol["code"]).toBe("VALIDATION_ERROR");
          expect(diffBlankCol["recoverable"]).toBe(false);

          const verEmpty = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: {},
            }),
          );
          expect(verEmpty["success"]).toBe(false);
          expect(verEmpty["code"]).toBe("VALIDATION_ERROR");
          expect(verEmpty["recoverable"]).toBe(false);
          expect(verEmpty["sql"]).toBe("");

          const verBlank = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "   " },
            }),
          );
          expect(verBlank["success"]).toBe(false);
          expect(verBlank["code"]).toBe("VALIDATION_ERROR");
          expect(verBlank["recoverable"]).toBe(false);
          expect(verBlank["sql"]).toBe("");
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });

    it("executes sqlite_date_diff and sqlite_enable_versioning edge cases, system table guards, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT, start_ts TEXT, end_ts TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO events VALUES
            (1, 'e1', '2026-01-01 00:00:00', '2026-01-02 00:00:00'),
            (2, 'e2', '2026-01-01 00:00:00', '2026-01-01 12:30:30')`,
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.tbl" (id INTEGER PRIMARY KEY, val TEXT)',
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE kv_tbl (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE geometry_columns (f_table_name TEXT, srid INTEGER)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE strict_items (id INTEGER PRIMARY KEY, val TEXT) STRICT",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW events_v AS SELECT id, title FROM events",
        );

        const { client, close } = await createMcpPair(adapter);
        try {
          // 1. sqlite_date_diff happy paths via MCP (columns pair, literals, conditions, selectColumns, NULL)
          const diffHours = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                column1: "end_ts",
                column2: "start_ts",
                unit: "hours",
                conditions: [{ column: "id", operator: "=", value: 1 }],
                selectColumns: ["id", "title"],
              },
            }),
          );
          expect(diffHours["success"]).toBe(true);
          expect(diffHours["count"]).toBe(1);
          expect(
            (diffHours["rows"] as Array<Record<string, unknown>>)[0]?.[
              "date_diff_result"
            ],
          ).toBe(24);

          const diffPairArr = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                columns: ["end_ts", "start_ts"],
                unit: "minutes",
                whereClause: "id = 2",
              },
            }),
          );
          expect(diffPairArr["success"]).toBe(true);
          expect(
            (diffPairArr["rows"] as Array<Record<string, unknown>>)[0]?.[
              "date_diff_result"
            ],
          ).toBe(750.5);

          // Direct MCP rejects swapped (table, schema), omitted table, and empty schema
          const diffSwappedSchemaErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "main",
                col_1: "events.end_ts",
                col_2: "events.start_ts",
                unit: "days",
                limit: 1,
              },
            }),
          );
          expect(diffSwappedSchemaErr["success"]).toBe(false);
          expect(diffSwappedSchemaErr["code"]).toBe("TABLE_NOT_FOUND");

          const diffSwappedPairErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "main",
                schema: "events",
                column1: "end_ts",
                column2: "start_ts",
                unit: "days",
              },
            }),
          );
          expect(diffSwappedPairErr["success"]).toBe(false);
          expect(diffSwappedPairErr["code"]).toBe("TABLE_NOT_FOUND");

          const diffOmittedTableErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                column1: "events.end_ts",
                column2: "events.start_ts",
                unit: "days",
              },
            }),
          );
          expect(diffOmittedTableErr["success"]).toBe(false);
          expect(diffOmittedTableErr["code"]).toBe("VALIDATION_ERROR");

          const diffEmptySchemaErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                schema: "",
                column1: "end_ts",
                column2: "start_ts",
                unit: "days",
              },
            }),
          );
          expect(diffEmptySchemaErr["success"]).toBe(false);
          expect(diffEmptySchemaErr["code"]).toBe("VALIDATION_ERROR");

          const diffEmptyRows = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "events",
                column1: "CURRENT_TIMESTAMP",
                column2: "start_ts",
                unit: "seconds",
                conditions: [{ column: "id", operator: "=", value: 9999 }],
              },
            }),
          );
          expect(diffEmptyRows["success"]).toBe(true);
          expect(diffEmptyRows["rows"]).toEqual([]);
          expect(diffEmptyRows["count"]).toBe(0);

          const diffBadTable = parseToolResponse(
            await client.callTool({
              name: "sqlite_date_diff",
              arguments: {
                table: "missing_tbl",
                column1: "end_ts",
                column2: "start_ts",
                unit: "days",
              },
            }),
          );
          expect(diffBadTable["success"]).toBe(false);
          expect(diffBadTable["code"]).toBe("TABLE_NOT_FOUND");

          for (const conflictingDiffArgs of [
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              selectColumns: ["id"],
              columns: ["title"],
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              returnColumns: ["id"],
              columns: ["title"],
            },
          ]) {
            const diffConflict = parseToolResponse(
              await client.callTool({
                name: "sqlite_date_diff",
                arguments: conflictingDiffArgs,
              }),
            );
            expect(diffConflict["success"]).toBe(false);
            expect(diffConflict["code"]).toBe("VALIDATION_ERROR");
            expect(diffConflict["category"]).toBe("validation");
            expect(diffConflict["recoverable"]).toBe(false);
          }

          // 2. sqlite_enable_versioning happy paths, STRICT table, Direct vs Code Mode isolation, and system/view guards
          const verDot = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "dot.tbl" },
            }),
          );
          expect(verDot["success"]).toBe(true);
          expect(verDot["alreadyEnabled"]).toBe(false);

          const verDotAgain = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { tableName: "dot.tbl" },
            }),
          );
          expect(verDotAgain["success"]).toBe(true);
          expect(verDotAgain["alreadyEnabled"]).toBe(true);

          const verWithoutRowid = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "kv_tbl", schema: "main" },
            }),
          );
          expect(verWithoutRowid["success"]).toBe(true);
          expect(verWithoutRowid["sql"]).toContain('AFTER UPDATE ON "kv_tbl"');
          expect(verWithoutRowid["sql"]).not.toContain(
            'AFTER UPDATE ON "main".',
          );

          await adapter.executeWriteQuery(
            "CREATE TABLE untyped_ver_mcp (id INTEGER PRIMARY KEY, val TEXT, _version)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO untyped_ver_mcp VALUES (1, 'a', NULL)",
          );
          const verUntypedMcp = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "untyped_ver_mcp", schema: "main" },
            }),
          );
          expect(verUntypedMcp["success"]).toBe(true);
          expect(verUntypedMcp["alreadyEnabled"]).toBe(true);
          expect(verUntypedMcp["sql"]).toContain(
            'AFTER UPDATE ON "untyped_ver_mcp"',
          );

          const verStrict = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "strict_items" },
            }),
          );
          expect(verStrict["success"]).toBe(true);
          expect(verStrict["alreadyEnabled"]).toBe(false);

          // Direct MCP rejects swapped (table, schema), swapped dotted table.schema, and empty schema
          const verSwappedSchemaErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "main", schema: "events" },
            }),
          );
          expect(verSwappedSchemaErr["success"]).toBe(false);
          expect(verSwappedSchemaErr["code"]).toBe("TABLE_NOT_FOUND");
          expect(verSwappedSchemaErr["sql"]).toBe("");

          const verSwappedDotErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "events.main" },
            }),
          );
          expect(verSwappedDotErr["success"]).toBe(false);
          expect(verSwappedDotErr["code"]).toBe("TABLE_NOT_FOUND");
          expect(verSwappedDotErr["sql"]).toBe("");

          const verEmptySchemaErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "events", schema: "" },
            }),
          );
          expect(verEmptySchemaErr["success"]).toBe(false);
          expect(verEmptySchemaErr["code"]).toBe("VALIDATION_ERROR");
          expect(verEmptySchemaErr["sql"]).toBe("");

          for (const protectedTbl of [
            "sqlite_master",
            "spatial_ref_sys",
            "geometry_columns",
            "events_v",
          ]) {
            const sysRes = parseToolResponse(
              await client.callTool({
                name: "sqlite_enable_versioning",
                arguments: { table: protectedTbl },
              }),
            );
            expect(sysRes["success"]).toBe(false);
            expect(sysRes["code"]).toBe("CONFIG_ERROR");
            expect(sysRes["sql"]).toBe("");
          }

          const verMissing = parseToolResponse(
            await client.callTool({
              name: "sqlite_enable_versioning",
              arguments: { table: "no_such_table" },
            }),
          );
          expect(verMissing["success"]).toBe(false);
          expect(verMissing["code"]).toBe("TABLE_NOT_FOUND");

          // 3. Direct handler non-plain / dirty container / Symbol / __proto__ hardening
          const toolDefs = adapter.getToolDefinitions();
          const diffHandler = toolDefs.find(
            (t) => t.name === "sqlite_date_diff",
          )?.handler;
          const verHandler = toolDefs.find(
            (t) => t.name === "sqlite_enable_versioning",
          )?.handler;

          expect(diffHandler).toBeDefined();
          expect(verHandler).toBeDefined();

          const ctx = {
            timestamp: new Date(),
            requestId: "test-req",
            scopes: ["read", "write", "admin"],
          } as never;

          const sparseDirectArr: unknown[] = [];
          sparseDirectArr[1] = "id";
          const ctorDirectOwn: Record<string, unknown> = {
            table: "events",
            column1: "end_ts",
            column2: "start_ts",
            unit: "days",
          };
          Object.defineProperty(ctorDirectOwn, "constructor", {
            value: "evil",
            enumerable: true,
          });
          const prototypeDirectOwn: Record<string, unknown> = {
            table: "events",
            column1: "end_ts",
            column2: "start_ts",
            unit: "days",
          };
          Object.defineProperty(prototypeDirectOwn, "prototype", {
            value: { polluted: true },
            enumerable: true,
          });
          const directInputs: unknown[] = [
            null,
            new Date(),
            new URL("https://example.com"),
            new Int32Array([1, 2]),
            new Set(["events"]),
            { [Symbol("x")]: 1, table: "events" },
            JSON.parse('{"__proto__":{"polluted":true},"table":"events"}'),
            ctorDirectOwn,
            prototypeDirectOwn,
            { table: sparseDirectArr },
            { table: "events", bogusParam: 1 },
          ];
          for (const badRaw of directInputs) {
            const dRes = (await diffHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(dRes["success"]).toBe(false);
            expect(dRes["code"]).toBe("VALIDATION_ERROR");
            expect(dRes["category"]).toBe("validation");
            expect(dRes["recoverable"]).toBe(false);
            expect(JSON.stringify(dRes)).not.toMatch(/received symbol/i);

            const vRes = (await verHandler?.(badRaw, ctx)) as Record<
              string,
              unknown
            >;
            expect(vRes["success"]).toBe(false);
            expect(vRes["code"]).toBe("VALIDATION_ERROR");
            expect(vRes["category"]).toBe("validation");
            expect(vRes["recoverable"]).toBe(false);
            expect(vRes["sql"]).toBe("");
            expect(JSON.stringify(vRes)).not.toMatch(/received symbol/i);
          }

          for (const badDiffOnly of [
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              conditions: new Date(),
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              filter: '{"__proto__":{}}',
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              selectColumns: sparseDirectArr,
            },
            {
              table: "events",
              column1: "end_ts",
              column2: "start_ts",
              unit: "days",
              conditions: [{ column: "id", operator: "IN", value: sparseDirectArr }],
            },
          ]) {
            const dOnlyRes = (await diffHandler?.(badDiffOnly, ctx)) as Record<
              string,
              unknown
            >;
            expect(dOnlyRes["success"]).toBe(false);
            expect(dOnlyRes["code"]).toBe("VALIDATION_ERROR");
            expect(JSON.stringify(dOnlyRes)).not.toMatch(/received symbol/i);
          }

          const cmCtx = {
            timestamp: new Date(),
            requestId: "test-cm-req",
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never;
          for (const badCmRaw of [
            null,
            new Date(),
            new URL("https://example.com"),
            new Int32Array([1, 2]),
            ctorDirectOwn,
            prototypeDirectOwn,
          ]) {
            const cmDiffErr = (await diffHandler?.(badCmRaw, cmCtx)) as Record<
              string,
              unknown
            >;
            expect(cmDiffErr["success"]).toBe(false);
            expect(cmDiffErr["code"]).toBe("VALIDATION_ERROR");
            expect(JSON.stringify(cmDiffErr)).not.toMatch(/received symbol/i);

            const cmVerErr = (await verHandler?.(badCmRaw, cmCtx)) as Record<
              string,
              unknown
            >;
            expect(cmVerErr["success"]).toBe(false);
            expect(cmVerErr["code"]).toBe("VALIDATION_ERROR");
            expect(cmVerErr["sql"]).toBe("");
            expect(JSON.stringify(cmVerErr)).not.toMatch(/received symbol/i);
          }

          // 4. Code Mode parity (positional, swapped schema/table, unit aliases, CSV/JSON strings)
          const api = createSqliteApi(toolDefs, ctx);
          const cmDiff = (await api.core["diffDate"]?.(
            "events",
            "end_ts",
            "start_ts",
            "hours",
          )) as Record<string, unknown>;
          expect(cmDiff["success"]).toBe(true);
          expect(
            (cmDiff["rows"] as Array<Record<string, unknown>>)[0]?.[
              "date_diff_result"
            ],
          ).toBe(24);

          const cmDiffSwapped = (await api.core["dateDiff"]?.({
            table: "main",
            col_1: "events.end_ts",
            col_2: "events.start_ts",
            unit: "day",
            limit: "1",
            selectColumns: "id, title",
          })) as Record<string, unknown>;
          expect(cmDiffSwapped["success"]).toBe(true);
          expect(cmDiffSwapped["count"]).toBe(1);

          const cmVer = (await api.core["enableVersioning"]?.(
            "events",
          )) as Record<string, unknown>;
          expect(cmVer["success"]).toBe(true);

          const cmVerSwapped = (await api.core["enableVersioning"]?.({
            table: "main",
            schema: "events",
          })) as Record<string, unknown>;
          expect(cmVerSwapped["success"]).toBe(true);
          expect(cmVerSwapped["alreadyEnabled"]).toBe(true);

          const cmVerSwappedDot = (await api.core["enableVersioning"]?.({
            table: "events.main",
          })) as Record<string, unknown>;
          expect(cmVerSwappedDot["success"]).toBe(true);
          expect(cmVerSwappedDot["alreadyEnabled"]).toBe(true);
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });
  });
}
