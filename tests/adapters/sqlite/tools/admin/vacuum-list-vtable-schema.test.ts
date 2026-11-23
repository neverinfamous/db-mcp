/**
 * Dual-schema, security hardening, MCP InMemoryTransport wire parity, and
 * Native/WASM/Code Mode tests for `sqlite_vacuum` and `sqlite_list_virtual_tables`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import {
  VacuumCodeModeValidationSchema,
  VacuumDirectPostPreprocessSchema,
  VacuumPostPreprocessSchema,
  VacuumSchema,
  VacuumValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import {
  ListVirtualTablesCodeModeValidationSchema,
  ListVirtualTablesDirectPostPreprocessSchema,
  ListVirtualTablesPostPreprocessSchema,
  ListVirtualTablesSchema,
  ListVirtualTablesValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

class CustomBox {
  schema = "main";
  pattern = "test_%";
  analyze = false;
}

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    throw new Error("Expected MCP callTool result with content array");
  }
  const first: unknown = result["content"][0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const parsed: unknown = JSON.parse(match?.[1] ?? rawText);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response");
  }
  return parsed;
}

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter | TestAdapter,
  name: string,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({ name, version: "1.0.0" });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("admin"));

  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    mcpServer,
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

function makeDirtyArray(values: unknown[]): unknown[] {
  return Object.assign([...values], { extra: "dirty" });
}

function makeDirtySet(values: unknown[]): Set<unknown> {
  return Object.assign(new Set(values), { extra: "dirty" });
}

function makeDirtyMap(entries: [unknown, unknown][]): Map<unknown, unknown> {
  return Object.assign(new Map(entries), { extra: "dirty" });
}

function makeOwnProtoObject(base: Record<string, unknown>): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, "__proto__", {
    value: { polluted: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return obj;
}

describe("sqlite_vacuum & sqlite_list_virtual_tables dual-schema contract", () => {
  it("exports pure top-level strict ZodObjects with full JSON Schema descriptions and types", () => {
    expect(VacuumSchema).toBeInstanceOf(z.ZodObject);
    expect(ListVirtualTablesSchema).toBeInstanceOf(z.ZodObject);
    expect(VacuumDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(VacuumPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(ListVirtualTablesDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(ListVirtualTablesPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const vacJson = z.toJSONSchema(VacuumSchema) as Record<string, unknown>;
    expect(vacJson["additionalProperties"]).toBe(false);
    const vacProps = vacJson["properties"];
    expect(isRecord(vacProps)).toBe(true);
    if (isRecord(vacProps)) {
      expect(Object.keys(vacProps)).toEqual([
        "schema",
        "database",
        "alias",
        "db",
        "analyze",
      ]);
      for (const [key, prop] of Object.entries(vacProps)) {
        expect(isRecord(prop)).toBe(true);
        if (isRecord(prop)) {
          expect(typeof prop["description"]).toBe("string");
          expect(String(prop["description"]).length).toBeGreaterThan(0);
          expect(prop["type"]).toBe(key === "analyze" ? "boolean" : "string");
        }
      }
    }

    const vtableJson = z.toJSONSchema(ListVirtualTablesSchema) as Record<
      string,
      unknown
    >;
    expect(vtableJson["additionalProperties"]).toBe(false);
    const vtProps = vtableJson["properties"];
    expect(isRecord(vtProps)).toBe(true);
    if (isRecord(vtProps)) {
      expect(Object.keys(vtProps)).toEqual([
        "pattern",
        "filter",
        "like",
        "query",
        "search",
        "name",
        "tableName",
        "table",
        "tbl",
        "vtable",
        "virtualTable",
        "target",
        "where",
        "whereClause",
        "schema",
        "database",
        "db",
        "alias",
      ]);
      for (const prop of Object.values(vtProps)) {
        expect(isRecord(prop)).toBe(true);
        if (isRecord(prop)) {
          expect(typeof prop["description"]).toBe("string");
          expect(String(prop["description"]).length).toBeGreaterThan(0);
          expect(prop["type"]).toBe("string");
        }
      }
    }

    // Registration schemas accept nullish fields without mutating defaults prematurely,
    // and reject Code-Mode-only coercions / unknown params
    expect(VacuumSchema.parse({ schema: null, analyze: null })).toEqual({});
    expect(ListVirtualTablesSchema.parse({ pattern: null, schema: null })).toEqual(
      {},
    );
    expect(VacuumSchema.safeParse({ analyze: "true" }).success).toBe(false);
    expect(VacuumSchema.safeParse({ analyze: 0 }).success).toBe(false);
    expect(VacuumSchema.safeParse({ unknownParam: true }).success).toBe(false);
    expect(
      ListVirtualTablesSchema.safeParse({ unknownParam: true }).success,
    ).toBe(false);

    const vacRegSym = VacuumSchema.safeParse({
      schema: Symbol("bad"),
      analyze: Symbol("bad"),
    });
    expect(vacRegSym.success).toBe(false);
    if (!vacRegSym.success) {
      expect(vacRegSym.error.message).not.toMatch(/received symbol/i);
    }
    const vtRegSym = ListVirtualTablesSchema.safeParse({
      pattern: Symbol("bad"),
      schema: Symbol("bad"),
    });
    expect(vtRegSym.success).toBe(false);
    if (!vtRegSym.success) {
      expect(vtRegSym.error.message).not.toMatch(/received symbol/i);
    }
  });

  it("validates Direct MCP literally and preserves Code Mode coercions/containers in Vacuum schemas", () => {
    expect(VacuumValidationSchema.parse(undefined)).toEqual({ analyze: true });
    expect(VacuumValidationSchema.parse({})).toEqual({ analyze: true });
    expect(
      VacuumValidationSchema.parse({ schema: null, analyze: null }),
    ).toEqual({ analyze: true });
    expect(
      VacuumValidationSchema.parse({
        schema: "main",
        db: "",
        database: "   ",
        analyze: false,
      }),
    ).toEqual({ schema: "main", analyze: false });
    expect(
      VacuumValidationSchema.parse({ database: "aux_db", analyze: null }),
    ).toEqual({ schema: "aux_db", analyze: true });
    const regVac = VacuumSchema.parse({
      database: "main",
      schema: null,
      analyze: null,
    });
    expect(VacuumValidationSchema.parse(regVac)).toEqual({
      schema: "main",
      analyze: true,
    });

    // Code Mode retains container unwrapping, boolean coercions, and blank canonical overrides
    expect(VacuumCodeModeValidationSchema.parse(undefined)).toEqual({
      analyze: true,
    });
    expect(VacuumCodeModeValidationSchema.parse({})).toEqual({ analyze: true });
    expect(VacuumCodeModeValidationSchema.parse([])).toEqual({ analyze: true });
    expect(VacuumCodeModeValidationSchema.parse(new Set())).toEqual({
      analyze: true,
    });
    expect(VacuumCodeModeValidationSchema.parse(new Map())).toEqual({
      analyze: true,
    });
    expect(
      VacuumCodeModeValidationSchema.parse({ schema: null, analyze: null }),
    ).toEqual({ analyze: true });
    expect(
      VacuumCodeModeValidationSchema.parse({ analyze: "no", schema: "main" }),
    ).toEqual({ analyze: false, schema: "main" });
    expect(VacuumCodeModeValidationSchema.parse({ analyze: 0 })).toEqual({
      analyze: false,
    });
    expect(VacuumCodeModeValidationSchema.parse({ analyze: 1n })).toEqual({
      analyze: true,
    });
    expect(
      VacuumCodeModeValidationSchema.parse(new Set(["main", "off"])),
    ).toEqual({
      schema: "main",
      analyze: false,
    });
    expect(
      VacuumCodeModeValidationSchema.parse(["false", "aux_db"]),
    ).toEqual({
      analyze: false,
      schema: "aux_db",
    });
    expect(
      VacuumCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["db", "aux_db"],
          ["analyze", "yes"],
        ]),
      ),
    ).toEqual({ schema: "aux_db", analyze: true });
    expect(
      VacuumCodeModeValidationSchema.parse({ database: "   ", schema: "main" }),
    ).toEqual({ schema: "main", analyze: true });
    expect(
      VacuumCodeModeValidationSchema.parse({ database: "main", schema: "" }),
    ).toEqual({ schema: "main", analyze: true });
    expect(
      VacuumCodeModeValidationSchema.safeParse([null, "main"]).success,
    ).toBe(false);
    expect(
      VacuumCodeModeValidationSchema.safeParse([undefined, false]).success,
    ).toBe(false);
    expect(
      VacuumCodeModeValidationSchema.safeParse([null, null]).success,
    ).toBe(false);

    const codeModeOnlyInputs: unknown[] = [
      [],
      new Set(["main"]),
      new Map([["schema", "main"]]),
      { analyze: "true" },
      { analyze: "no" },
      { analyze: 0 },
      { analyze: 1n },
      { analyze: [false] },
      { schema: ["main"] },
      { database: "main", schema: "" },
    ];
    for (const cmOnly of codeModeOnlyInputs) {
      expect(VacuumValidationSchema.safeParse(cmOnly).success).toBe(false);
    }

    const badInputs: unknown[] = [
      null,
      "main",
      123,
      true,
      { analyze: "" },
      { analyze: "   " },
      { analyze: '""' },
      { analyze: "''" },
      { analyze: [""] },
      { analyze: "invalid" },
      { analyze: 2 },
      { analyze: { nested: true } },
      { schema: "" },
      { schema: "   " },
      { database: "" },
      { schema: "a".repeat(101) },
      { schema: { nested: "main" } },
      { schema: [undefined] },
      { schema: '""', database: "main" },
      { schema: "''", db: "main" },
      { schema: [], database: "main" },
      { schema: {}, database: "main" },
      { schema: new Set(), database: "main" },
      ["main", { schema: "temp" }],
      ["main", { db: "temp" }],
      ["main", { schema: "" }],
      [false, { analyze: "" }],
      { unknownParam: true },
      ["main", false, "extra"],
      [new Date()],
      ["main", new Date()],
      new Date(),
      /main/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      makeDirtyArray(["main"]),
      makeDirtySet(["main"]),
      makeDirtyMap([["schema", "main"]]),
      new Uint8Array([1, 2, 3]),
      { [Symbol("evil")]: "main" },
      makeOwnProtoObject({ schema: "main" }),
      Object.defineProperty({ schema: "main" }, "constructor", {
        value: "evil",
        enumerable: true,
      }),
      Object.defineProperty({ schema: "main" }, "prototype", {
        value: "evil",
        enumerable: true,
      }),
    ];
    for (const bad of badInputs) {
      const directRes = VacuumValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = VacuumCodeModeValidationSchema.safeParse(bad);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const cyclicVac: Record<string, unknown> = { schema: "main" };
    cyclicVac["self"] = cyclicVac;
    const directCyclic = VacuumValidationSchema.safeParse(cyclicVac);
    expect(directCyclic.success).toBe(false);
    if (!directCyclic.success) {
      expect(directCyclic.error.message).not.toMatch(/received symbol/i);
    }
    const cmCyclic = VacuumCodeModeValidationSchema.safeParse(cyclicVac);
    expect(cmCyclic.success).toBe(false);
    if (!cmCyclic.success) {
      expect(cmCyclic.error.message).not.toMatch(/received symbol/i);
    }
  });

  it("validates Direct MCP literally and preserves Code Mode aliases/containers in ListVirtualTables schemas", () => {
    expect(ListVirtualTablesValidationSchema.parse(undefined)).toEqual({});
    expect(ListVirtualTablesValidationSchema.parse({})).toEqual({});
    expect(
      ListVirtualTablesValidationSchema.parse({ pattern: null, schema: null }),
    ).toEqual({});
    expect(
      ListVirtualTablesValidationSchema.parse({ pattern: "" }),
    ).toEqual({ pattern: "" });
    expect(
      ListVirtualTablesValidationSchema.parse({
        pattern: "test_%",
        filter: "   ",
        db: "main",
      }),
    ).toEqual({ pattern: "test_%", schema: "main" });
    expect(
      ListVirtualTablesValidationSchema.safeParse({
        filter: "fts_%",
        tableName: "   ",
      }).success,
    ).toBe(false);
    expect(
      ListVirtualTablesValidationSchema.safeParse({
        tableName: "   ",
        filter: "fts_%",
      }).success,
    ).toBe(false);
    const regVt = ListVirtualTablesSchema.parse({
      pattern: null,
      whereClause: "%fts%",
      database: "main",
      schema: null,
    });
    expect(ListVirtualTablesValidationSchema.parse(regVt)).toEqual({
      pattern: "%fts%",
      schema: "main",
    });

    // Code Mode retains containers, snake_case aliases, and blank canonical overrides
    expect(ListVirtualTablesCodeModeValidationSchema.parse(undefined)).toEqual(
      {},
    );
    expect(ListVirtualTablesCodeModeValidationSchema.parse({})).toEqual({});
    expect(ListVirtualTablesCodeModeValidationSchema.parse([])).toEqual({});
    expect(ListVirtualTablesCodeModeValidationSchema.parse(new Set())).toEqual(
      {},
    );
    expect(ListVirtualTablesCodeModeValidationSchema.parse(new Map())).toEqual(
      {},
    );
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        pattern: null,
        schema: null,
      }),
    ).toEqual({});
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({ pattern: "" }),
    ).toEqual({ pattern: "" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        table_name: "test_%",
        db: "main",
      }),
    ).toEqual({ pattern: "test_%", schema: "main" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        virtual_table: "fts_%",
        tableName: "   ",
      }),
    ).toEqual({ pattern: "fts_%" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        where_clause: "%fts%",
        database: "   ",
        schema: "main",
      }),
    ).toEqual({ pattern: "%fts%", schema: "main" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        pattern: "test_%",
        database: "",
      }),
    ).toEqual({ pattern: "test_%" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse(
        new Set(["main", "test_%"]),
      ),
    ).toEqual({ schema: "main", pattern: "test_%" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse(["fts_%", "aux_db"]),
    ).toEqual({ pattern: "fts_%", schema: "aux_db" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse(["main"]),
    ).toEqual({
      schema: "main",
    });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse(new Set(["test_%"])),
    ).toEqual({ pattern: "test_%" });

    const codeModeOnlyInputs: unknown[] = [
      [],
      new Set(["test_%"]),
      new Map([["pattern", "test_%"]]),
      { table_name: "test_%" },
      { virtual_table: "fts_%" },
      { where_clause: "%fts%" },
      { pattern: ["test_%"] },
      { schema: new Set(["main"]) },
      { pattern: "test_%", database: "" },
      { pattern: "", filter: "test_%" },
      { pattern: "   ", filter: "test_%" },
      { filter: "", like: "test_%" },
    ];
    for (const cmOnly of codeModeOnlyInputs) {
      expect(ListVirtualTablesValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
    }

    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        pattern: "",
        filter: "test_%",
      }),
    ).toEqual({ pattern: "test_%" });
    expect(
      ListVirtualTablesCodeModeValidationSchema.safeParse([null, "test_%"])
        .success,
    ).toBe(false);
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse([
        "main",
        { pattern: "test_%" },
      ]),
    ).toEqual({ schema: "main", pattern: "test_%" });

    const badInputs: unknown[] = [
      null,
      "test_%",
      123,
      true,
      { schema: "" },
      { schema: "   " },
      { database: "" },
      { pattern: "test_%", schema: "" },
      { pattern: [undefined] },
      { schema: [undefined] },
      { pattern: '""', filter: "test_%" },
      { pattern: "''", table_name: "test_%" },
      { pattern: [], filter: "test_%" },
      { pattern: {}, filter: "test_%" },
      { pattern: new Set(), filter: "test_%" },
      { schema: '""', database: "main" },
      { schema: [], database: "main" },
      { schema: {}, database: "main" },
      { schema: new Set(), database: "main" },
      ["main", { schema: "temp" }],
      ["main", { db: "temp" }],
      ["test_%", { filter: "KNN2" }],
      { schema: "a".repeat(101) },
      { pattern: "x".repeat(1001) },
      { pattern: { nested: "test_%" } },
      { schema: { nested: "main" } },
      { unknownParam: true },
      ["main", "test_%", "extra"],
      [new Date()],
      ["test_%", new Date()],
      new Date(),
      /fts/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      makeDirtyArray(["test_%"]),
      makeDirtySet(["test_%"]),
      makeDirtyMap([["pattern", "test_%"]]),
      new Uint8Array([1, 2, 3]),
      { [Symbol("evil")]: "test_%" },
      makeOwnProtoObject({ pattern: "test_%" }),
      Object.defineProperty({ pattern: "test_%" }, "constructor", {
        value: "evil",
        enumerable: true,
      }),
      Object.defineProperty({ pattern: "test_%" }, "prototype", {
        value: "evil",
        enumerable: true,
      }),
    ];
    for (const bad of badInputs) {
      const directRes = ListVirtualTablesValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = ListVirtualTablesCodeModeValidationSchema.safeParse(bad);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const cyclicVt: Record<string, unknown> = { pattern: "test_%" };
    cyclicVt["self"] = cyclicVt;
    const directCyclic = ListVirtualTablesValidationSchema.safeParse(cyclicVt);
    expect(directCyclic.success).toBe(false);
    if (!directCyclic.success) {
      expect(directCyclic.error.message).not.toMatch(/received symbol/i);
    }
    const cmCyclic =
      ListVirtualTablesCodeModeValidationSchema.safeParse(cyclicVt);
    expect(cmCyclic.success).toBe(false);
    if (!cmCyclic.success) {
      expect(cmCyclic.error.message).not.toMatch(/received symbol/i);
    }
  });
});

describe("sqlite_vacuum & sqlite_list_virtual_tables MCP + Native/WASM/Code Mode parity", () => {
  let tempDir: string | undefined;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: TestAdapter | undefined;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-vac-vt-"));
    const mainDbPath = path.join(tempDir, "main.db");

    const currentNative = new NativeSqliteAdapter();
    nativeAdapter = currentNative;
    await currentNative.connect({ type: "sqlite", filePath: mainDbPath });
    await currentNative.executeWriteQuery(
      "CREATE VIRTUAL TABLE test_articles_fts USING fts5(title, body)",
    );
    await currentNative.executeWriteQuery(
      'CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(note)',
    );
    await currentNative.executeWriteQuery(
      "CREATE TEMP TABLE temp_scratch (id INTEGER PRIMARY KEY)",
    );

    const currentWasm = createTestAdapter();
    wasmAdapter = currentWasm;
    await currentWasm.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await currentWasm.executeWriteQuery(
      "CREATE VIRTUAL TABLE test_articles_fts USING fts5(title, body)",
    );
    await currentWasm.executeWriteQuery(
      'CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(note)',
    );

    nativeMcp = await createMcpPair(currentNative, "native-admin-part7");
    wasmMcp = await createMcpPair(currentWasm, "wasm-admin-part7");

    const nativeAttach = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_attach_database",
        arguments: { path: ":memory:", alias: "aux_db" },
      }),
    );
    expect(nativeAttach["success"]).toBe(true);
    await currentNative.executeWriteQuery(
      "CREATE VIRTUAL TABLE aux_db.aux_fts USING fts5(body)",
    );

    const wasmAttach = parseMcpText(
      await wasmMcp.client.callTool({
        name: "sqlite_attach_database",
        arguments: { path: ":memory:", alias: "aux_db" },
      }),
    );
    expect(wasmAttach["success"]).toBe(true);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeMcp?.close();
    await wasmMcp?.close();
    await nativeAdapter?.disconnect().catch(() => undefined);
    await wasmAdapter?.disconnect().catch(() => undefined);
    if (tempDir !== undefined) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("advertises schema properties & types cleanly in MCP tools/list on Native and WASM", async () => {
    for (const pair of [nativeMcp, wasmMcp]) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }
      const listed = await pair.client.listTools();
      const vac = listed.tools.find((t) => t.name === "sqlite_vacuum");
      const listVt = listed.tools.find(
        (t) => t.name === "sqlite_list_virtual_tables",
      );
      expect(vac).toBeDefined();
      expect(listVt).toBeDefined();

      const vacProps = vac?.inputSchema.properties;
      expect(isRecord(vacProps)).toBe(true);
      if (isRecord(vacProps)) {
        const analyzeProp = vacProps["analyze"];
        const schemaProp = vacProps["schema"];
        expect(isRecord(analyzeProp) && analyzeProp["type"]).toBe("boolean");
        expect(isRecord(schemaProp) && schemaProp["type"]).toBe("string");
      }

      const vtProps = listVt?.inputSchema.properties;
      expect(isRecord(vtProps)).toBe(true);
      if (isRecord(vtProps)) {
        const patternProp = vtProps["pattern"];
        const schemaProp = vtProps["schema"];
        expect(isRecord(patternProp) && patternProp["type"]).toBe("string");
        expect(isRecord(schemaProp) && schemaProp["type"]).toBe("string");
      }
    }
  });

  it("handles sqlite_vacuum happy paths, aliases, attached schemas, and structured errors across Native & WASM", async () => {
    for (const pair of [nativeMcp, wasmMcp]) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }
      const def = parseMcpText(
        await pair.client.callTool({ name: "sqlite_vacuum", arguments: {} }),
      );
      expect(def["success"]).toBe(true);
      expect(def["message"]).toBe("Database vacuumed and analyzed");

      const noAnalyze = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { analyze: false },
        }),
      );
      expect(noAnalyze["success"]).toBe(true);
      expect(noAnalyze["message"]).toBe("Database vacuumed");

      const directStrAnalyze = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { analyze: "true", schema: "main" },
        }),
      );
      expect(directStrAnalyze["success"]).toBe(false);
      expect(directStrAnalyze["code"]).toBe("VALIDATION_ERROR");

      const directNumAnalyze = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { analyze: 0 },
        }),
      );
      expect(directNumAnalyze["success"]).toBe(false);
      expect(directNumAnalyze["code"]).toBe("VALIDATION_ERROR");

      const directArraySchema = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: ["main"] },
        }),
      );
      expect(directArraySchema["success"]).toBe(false);
      expect(directArraySchema["code"]).toBe("VALIDATION_ERROR");

      const directBlankCanonical = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "", database: "main" },
        }),
      );
      expect(directBlankCanonical["success"]).toBe(false);
      expect(directBlankCanonical["code"]).toBe("VALIDATION_ERROR");

      const aliasMain = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { db: "main", analyze: true },
        }),
      );
      expect(aliasMain["success"]).toBe(true);
      expect(aliasMain["message"]).toBe("Database vacuumed and analyzed");

      const nullOpt = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: null, analyze: null },
        }),
      );
      expect(nullOpt["success"]).toBe(true);
      expect(nullOpt["message"]).toBe("Database vacuumed and analyzed");

      const auxRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "aux_db", analyze: true },
        }),
      );
      expect(auxRes["success"]).toBe(true);

      const blankAnalyze = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { analyze: "" },
        }),
      );
      expect(blankAnalyze["success"]).toBe(false);
      expect(blankAnalyze["code"]).toBe("VALIDATION_ERROR");

      const tempSchema = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "temp" },
        }),
      );
      expect(tempSchema["success"]).toBe(false);
      expect(tempSchema["code"]).toBe("VALIDATION_ERROR");

      const missingDb = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "nonexistent_db" },
        }),
      );
      expect(missingDb["success"]).toBe(false);
      expect(missingDb["code"]).toBe("DATABASE_NOT_FOUND");

      const badDot = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "main." },
        }),
      );
      expect(badDot["success"]).toBe(false);
      expect(badDot["code"]).toBe("INVALID_IDENTIFIER");

      const unknownArg = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { unknownParam: true },
        }),
      );
      expect(unknownArg["success"]).toBe(false);
      expect(unknownArg["code"]).toBe("VALIDATION_ERROR");

      const matchingSchemaAliases = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "  main  ", db: "main", analyze: false },
        }),
      );
      expect(matchingSchemaAliases["success"]).toBe(true);
      expect(matchingSchemaAliases["message"]).toBe("Database vacuumed");

      for (const conflictingVac of [
        { schema: "main", database: "temp" },
        { database: "main", db: "aux_db" },
        { db: "main", alias: "temp" },
        { schema: "main", alias: '""' },
      ]) {
        const res = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_vacuum",
            arguments: conflictingVac,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });

  it("handles sqlite_list_virtual_tables filters, schemas, nullish inputs, and structured errors across Native & WASM", async () => {
    for (const pair of [nativeMcp, wasmMcp]) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }
      const allMain = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: {},
        }),
      );
      expect(allMain["success"]).toBe(true);
      expect(Number(allMain["count"])).toBeGreaterThanOrEqual(2);

      const filtered = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "test_%" },
        }),
      );
      expect(filtered["success"]).toBe(true);
      expect(filtered["count"]).toBe(1);

      const prefixed = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "main.test_%" },
        }),
      );
      expect(prefixed["success"]).toBe(true);
      expect(prefixed["count"]).toBe(1);

      const tempEmpty = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "temp" },
        }),
      );
      expect(tempEmpty["success"]).toBe(true);
      expect(tempEmpty["count"]).toBe(0);

      const nullFields = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: null, schema: null },
        }),
      );
      expect(nullFields["success"]).toBe(true);
      expect(nullFields["count"]).toBe(allMain["count"]);

      const nullBytePattern = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "fts\u0000%" },
        }),
      );
      expect(nullBytePattern["success"]).toBe(false);
      expect(nullBytePattern["code"]).toBe("INVALID_IDENTIFIER");

      const missingDb = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "nonexistent_db" },
        }),
      );
      expect(missingDb["success"]).toBe(false);
      expect(missingDb["code"]).toBe("DATABASE_NOT_FOUND");

      const emptySchema = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "" },
        }),
      );
      expect(emptySchema["success"]).toBe(false);
      expect(emptySchema["code"]).toBe("VALIDATION_ERROR");

      const unknownArg = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { unknownParam: true },
        }),
      );
      expect(unknownArg["success"]).toBe(false);
      expect(unknownArg["code"]).toBe("VALIDATION_ERROR");

      // Direct MCP gating: literal validation without pattern-as-schema, swapped args,
      // outer-quoted splitting, snake_case, containers, or blank schema aliases
      const directPatAsSchema = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "main" },
        }),
      );
      expect(directPatAsSchema["success"]).toBe(true);
      expect(directPatAsSchema["count"]).toBe(0);

      const directSwapped = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "test_%", pattern: "main" },
        }),
      );
      expect(directSwapped["success"]).toBe(false);
      expect(directSwapped["code"]).toBe("DATABASE_NOT_FOUND");

      const directInvalidSchemaWithPat = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "main.", pattern: "main" },
        }),
      );
      expect(directInvalidSchemaWithPat["success"]).toBe(false);
      expect(directInvalidSchemaWithPat["code"]).toBe("INVALID_IDENTIFIER");

      const directOuterQuoted = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: '"main.test_%"' },
        }),
      );
      expect(directOuterQuoted["success"]).toBe(true);
      expect(directOuterQuoted["count"]).toBe(0);

      for (const badDirect of [
        { table_name: "test_%" },
        { pattern: ["test_%"] },
        { pattern: "test_%", database: "" },
        { pattern: "", filter: "test_%" },
        { pattern: "   ", filter: "test_%" },
        { pattern: "test_%", filter: "KNN2" },
        { filter: "test_%", like: "KNN2" },
        { pattern: "test_%", filter: '""' },
        { pattern: " test_% ", filter: "test_%" },
        { schema: "main", database: "temp" },
        { database: "main", db: "aux_db" },
        { schema: "main", db: '""' },
      ]) {
        const res = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_list_virtual_tables",
            arguments: badDirect,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      const matchingAliases = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: {
            pattern: "test_%",
            filter: "test_%",
            schema: "  main  ",
            db: "main",
          },
        }),
      );
      expect(matchingAliases["success"]).toBe(true);
      expect(matchingAliases["count"]).toBe(1);
    }

    if (!nativeMcp || !nativeAdapter) {
      throw new Error("Expected native MCP pair");
    }
    const auxNative = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_list_virtual_tables",
        arguments: { schema: "aux_db" },
      }),
    );
    expect(auxNative["success"]).toBe(true);
    expect(auxNative["count"]).toBe(1);

    // Explicit schema filter must NOT leak temp virtual tables when pattern uses 'temp.*'
    await nativeAdapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE temp.temp_leak_rtree USING rtree(id, minX, maxX)",
    );
    try {
      const scopedMainWithTempPattern = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "main", pattern: "temp.temp_leak_%" },
        }),
      );
      expect(scopedMainWithTempPattern["success"]).toBe(true);
      expect(scopedMainWithTempPattern["count"]).toBe(0);

      const scopedAuxWithTempPattern = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "aux_db", pattern: "temp.temp_leak_%" },
        }),
      );
      expect(scopedAuxWithTempPattern["success"]).toBe(true);
      expect(scopedAuxWithTempPattern["count"]).toBe(0);

      const unscopedTempPattern = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "temp.temp_leak_%" },
        }),
      );
      expect(unscopedTempPattern["success"]).toBe(true);
      expect(unscopedTempPattern["count"]).toBe(1);
    } finally {
      await nativeAdapter.executeWriteQuery(
        "DROP TABLE IF EXISTS temp.temp_leak_rtree",
      );
    }
  });

  it("maintains real WASM SqliteAdapter MCP parity for sqlite_vacuum and sqlite_list_virtual_tables", async () => {
    const realWasm = new SqliteAdapter();
    await realWasm.connect({ type: "sqlite", connectionString: ":memory:" });
    const pair = await createMcpPair(realWasm, "real-wasm-admin-part7");
    try {
      const attachRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "wasm_aux" },
        }),
      );
      expect(attachRes["success"]).toBe(true);

      const vacMain = parseMcpText(
        await pair.client.callTool({ name: "sqlite_vacuum", arguments: {} }),
      );
      expect(vacMain["success"]).toBe(true);
      expect(vacMain["message"]).toBe("Database vacuumed and analyzed");

      const vacAux = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "wasm_aux", analyze: false },
        }),
      );
      expect(vacAux["success"]).toBe(true);
      expect(vacAux["message"]).toBe("Database vacuumed");

      const vacTemp = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "temp" },
        }),
      );
      expect(vacTemp["success"]).toBe(false);
      expect(vacTemp["code"]).toBe("VALIDATION_ERROR");

      const vacMissing = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_vacuum",
          arguments: { schema: "missing_wasm_db" },
        }),
      );
      expect(vacMissing["success"]).toBe(false);
      expect(vacMissing["code"]).toBe("DATABASE_NOT_FOUND");

      const vtAll = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: {},
        }),
      );
      expect(vtAll["success"]).toBe(true);
      expect(vtAll["count"]).toBe(0);

      const vtAux = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "wasm_aux" },
        }),
      );
      expect(vtAux["success"]).toBe(true);
      expect(vtAux["count"]).toBe(0);

      const vtMissing = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { schema: "missing_wasm_db" },
        }),
      );
      expect(vtMissing["success"]).toBe(false);
      expect(vtMissing["code"]).toBe("DATABASE_NOT_FOUND");

      const vtBlankOverride = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_list_virtual_tables",
          arguments: { pattern: "", filter: "test_%" },
        }),
      );
      expect(vtBlankOverride["success"]).toBe(false);
      expect(vtBlankOverride["code"]).toBe("VALIDATION_ERROR");
    } finally {
      await pair.close();
      await realWasm.disconnect().catch(() => undefined);
    }
  });

  it("maintains Code Mode sqlite.admin parity for vacuum and listVirtualTables", async () => {
    if (nativeAdapter === undefined) {
      throw new Error("Expected initialized nativeAdapter");
    }
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const adminApi = api.admin as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const vacRes = (await api.admin.vacuum("main", false)) as Record<
      string,
      unknown
    >;
    expect(vacRes["success"]).toBe(true);
    expect(vacRes["message"]).toBe("Database vacuumed");

    const vacCoerced = (await api.admin.vacuum("main", "true")) as Record<
      string,
      unknown
    >;
    expect(vacCoerced["success"]).toBe(true);
    expect(vacCoerced["message"]).toBe("Database vacuumed and analyzed");

    const vacBlankOverride = (await api.admin.vacuum({
      database: "main",
      schema: "",
      analyze: "no",
    } as never)) as Record<string, unknown>;
    expect(vacBlankOverride["success"]).toBe(true);
    expect(vacBlankOverride["message"]).toBe("Database vacuumed");

    const vtFiltered = (await api.admin.listVirtualTables(
      "test_%",
      "main",
    )) as Record<string, unknown>;
    expect(vtFiltered["success"]).toBe(true);
    expect(vtFiltered["count"]).toBe(1);

    const vtMainSchemaPositional = (await api.admin.listVirtualTables(
      "main",
    )) as Record<string, unknown>;
    expect(vtMainSchemaPositional["success"]).toBe(true);
    expect(Number(vtMainSchemaPositional["count"])).toBeGreaterThanOrEqual(2);

    const vtAuxPositional = (await api.admin.listVirtualTables(
      "aux_db",
    )) as Record<string, unknown>;
    expect(vtAuxPositional["success"]).toBe(true);
    expect(vtAuxPositional["count"]).toBe(1);

    const vtSwapped = (await api.admin.listVirtualTables({
      schema: "test_%",
      pattern: "main",
    })) as Record<string, unknown>;
    expect(vtSwapped["success"]).toBe(true);
    expect(vtSwapped["count"]).toBe(1);

    const vtOuterQuoted = (await api.admin.listVirtualTables({
      pattern: '"main.test_%"',
    })) as Record<string, unknown>;
    expect(vtOuterQuoted["success"]).toBe(true);
    expect(vtOuterQuoted["count"]).toBe(1);

    const vtBlankPatternOverride = (await Reflect.apply(
      adminApi["listVirtualTables"] as (...args: unknown[]) => Promise<unknown>,
      adminApi,
      [{ pattern: "", filter: "test_%" }],
    )) as Record<string, unknown>;
    expect(vtBlankPatternOverride["success"]).toBe(true);
    expect(vtBlankPatternOverride["count"]).toBe(1);

    const vtSnake = (await api.admin.listVirtualTables({
      table_name: ["test_%"],
      database: "",
    } as never)) as Record<string, unknown>;
    expect(vtSnake["success"]).toBe(true);
    expect(vtSnake["count"]).toBe(1);

    const vtAux = (await api.admin.listVirtualTables({
      schema: "aux_db",
    })) as Record<string, unknown>;
    expect(vtAux["success"]).toBe(true);
    expect(vtAux["count"]).toBe(1);

    // Matching/agreeing aliases deduplicate cleanly in Code Mode
    expect(
      VacuumCodeModeValidationSchema.parse({
        schema: ["  main  "],
        db: "main",
        analyze: false,
      }),
    ).toEqual({ schema: "main", analyze: false });
    expect(
      ListVirtualTablesCodeModeValidationSchema.parse({
        pattern: ["test_%"],
        table_name: "test_%",
        schema: new Set(["  main  "]),
        alias: "main",
      }),
    ).toEqual({ pattern: "test_%", schema: "main" });

    // Conflicting aliases (including snake_case and positional containers) fail cleanly
    for (const cmVacConflict of [
      { schema: "main", database: "temp" },
      { schema: ["main"], db: "aux_db" },
      { database: "main", db: "temp" },
      ["main", { schema: "temp" }],
      [false, { analyze: true }],
    ]) {
      expect(VacuumValidationSchema.safeParse(cmVacConflict).success).toBe(
        false,
      );
      expect(
        VacuumCodeModeValidationSchema.safeParse(cmVacConflict).success,
      ).toBe(false);
    }
    const vacConflictApiRes = (await api.admin.vacuum({
      schema: "main",
      database: "temp",
    } as never)) as Record<string, unknown>;
    expect(vacConflictApiRes["success"]).toBe(false);
    expect(vacConflictApiRes["code"]).toBe("VALIDATION_ERROR");

    for (const cmVtConflict of [
      { pattern: "test_%", filter: "KNN2" },
      { pattern: ["test_%"], table_name: "KNN2" },
      { pattern: "test_%", virtual_table: "KNN2" },
      { pattern: "test_%", where_clause: "KNN2" },
      { schema: "main", database: "temp" },
      { schema: new Set(["main"]), db: "aux_db" },
      ["test_%", { pattern: "KNN2" }],
    ]) {
      expect(
        ListVirtualTablesValidationSchema.safeParse(cmVtConflict).success,
      ).toBe(false);
      expect(
        ListVirtualTablesCodeModeValidationSchema.safeParse(cmVtConflict)
          .success,
      ).toBe(false);
    }
    const vtConflictApiRes = (await api.admin.listVirtualTables({
      pattern: "test_%",
      table_name: "KNN2",
    } as never)) as Record<string, unknown>;
    expect(vtConflictApiRes["success"]).toBe(false);
    expect(vtConflictApiRes["code"]).toBe("VALIDATION_ERROR");

    // Full Code Mode api.admin hardening parity across Native and WASM:
    // dirty/sparse containers, non-plain objects, Symbol/forbidden own keys,
    // snake_case collisions, quoted-empty/empty-container overrides, and
    // positional+options conflicts all fail cleanly without leaking symbols.
    if (wasmAdapter === undefined) {
      throw new Error("Expected initialized wasmAdapter");
    }
    const nonEnumProto = (base: Record<string, unknown>) =>
      Object.defineProperty({ ...base }, "__proto__", {
        value: { polluted: true },
        enumerable: false,
        configurable: true,
        writable: true,
      });
    const nonEnumCtor = (base: Record<string, unknown>) =>
      Object.defineProperty({ ...base }, "constructor", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
    const nonEnumPrototype = (base: Record<string, unknown>) =>
      Object.defineProperty({ ...base }, "prototype", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
    const nonEnumSym = (base: Record<string, unknown>) =>
      Object.defineProperty({ ...base }, Symbol("hidden"), {
        value: "polluted",
        enumerable: false,
      });
    const sparseLen1: unknown[] = [];
    sparseLen1.length = 1;
    const sparseMultiVac: unknown[] = [];
    sparseMultiVac[2] = "main";
    const sparseMultiVt: unknown[] = [];
    sparseMultiVt[2] = "test_%";

    for (const currentAdapter of [nativeAdapter, wasmAdapter]) {
      const cmApi = createSqliteApi(currentAdapter.getToolDefinitions());
      const cmAdmin = cmApi.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const vacFn = cmAdmin["vacuum"];
      const vtFn = cmAdmin["listVirtualTables"];
      const vtAliasFn = cmAdmin["listVtables"];
      if (!vacFn || !vtFn || !vtAliasFn) {
        throw new Error("Missing Code Mode vacuum or listVirtualTables API");
      }

      const badVacApiCases: unknown[][] = [
        [new CustomBox()],
        [Object.create({ schema: "main" })],
        [new Error("boom")],
        [new URL("https://example.com")],
        [new Date()],
        [/main/],
        [new Uint8Array([1, 2])],
        [makeDirtyArray(["main"])],
        [makeDirtySet(["main"])],
        [makeDirtyMap([["schema", "main"]])],
        [sparseLen1],
        [sparseMultiVac],
        [{ schema: "main", [Symbol("s")]: 1 }],
        [nonEnumProto({ schema: "main" })],
        [nonEnumCtor({ schema: "main" })],
        [nonEnumPrototype({ schema: "main" })],
        [nonEnumSym({ schema: "main" })],
        [makeOwnProtoObject({ schema: "main" })],
        [new Map<unknown, unknown>([[123, "main"]])],
        [new Map([["__proto__", "main"]])],
        [new Map<unknown, unknown>([[Symbol("k"), "main"]])],
        [{ schema: '""', database: "main" }],
        [{ schema: [], database: "main" }],
        [{ schema: {}, database: "main" }],
        ["main", { schema: "temp" }],
        ["main", { db: "temp" }],
        [{ schema: "main" }, "temp"],
        [false, { analyze: true }],
        [{ analyze: false }, true],
        [false, { analyze: "" }],
        ["main", "temp"],
        ["main", false, "extra"],
        [{ schema: "main" }, { schema: "temp" }],
        ["main", new CustomBox()],
        ["main", Object.create({ analyze: false })],
        ["main", { [Symbol("s")]: 1 }],
        ["main", makeDirtyArray([false])],
        [["main", { schema: "temp" }]],
        [[false, { analyze: true }]],
      ];
      for (const badArgs of badVacApiCases) {
        const res = await vacFn(...badArgs);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      const badVtApiCases: unknown[][] = [
        [new CustomBox()],
        [Object.create({ pattern: "test_%" })],
        [new Error("boom")],
        [new URL("https://example.com")],
        [new Date()],
        [/fts/],
        [new Uint8Array([1, 2])],
        [makeDirtyArray(["test_%"])],
        [makeDirtySet(["test_%"])],
        [makeDirtyMap([["pattern", "test_%"]])],
        [sparseLen1],
        [sparseMultiVt],
        [{ pattern: "test_%", [Symbol("s")]: 1 }],
        [nonEnumProto({ pattern: "test_%" })],
        [nonEnumCtor({ pattern: "test_%" })],
        [nonEnumPrototype({ pattern: "test_%" })],
        [nonEnumSym({ pattern: "test_%" })],
        [makeOwnProtoObject({ pattern: "test_%" })],
        [new Map<unknown, unknown>([[123, "test_%"]])],
        [new Map([["__proto__", "test_%"]])],
        [new Map<unknown, unknown>([[Symbol("k"), "test_%"]])],
        [{ pattern: '""', filter: "test_%" }],
        [{ pattern: [], filter: "test_%" }],
        [{ pattern: {}, filter: "test_%" }],
        [{ schema: '""', database: "main" }],
        [{ schema: [], database: "main" }],
        [{ schema: {}, database: "main" }],
        [{ tableName: "test_%", table_name: "KNN2" }],
        [{ table_name: "KNN2", tableName: "test_%" }],
        [{ virtualTable: "test_%", virtual_table: "KNN2" }],
        [{ whereClause: "test_%", where_clause: "KNN2" }],
        [{ tableName: '""', table_name: "test_%" }],
        [{ tableName: "test_%", table_name: '""' }],
        ["test_%", { pattern: "KNN2" }],
        ["test_%", { filter: "KNN2" }],
        ["test_%", { table_name: "KNN2" }],
        ["test_%", { pattern: " test_% " }],
        ["main", { schema: "temp" }],
        ["main", { db: "temp" }],
        ["test_%", "main", { schema: "temp" }],
        ["test_%", "main", "extra"],
        [{ pattern: "test_%" }, { pattern: "KNN2" }],
        ["test_%", new CustomBox()],
        ["test_%", Object.create({ schema: "main" })],
        ["test_%", { [Symbol("s")]: 1 }],
        ["test_%", makeDirtyArray(["main"])],
        [["test_%", { pattern: "KNN2" }]],
        [["main", { schema: "temp" }]],
        [["main", "test_%", "extra"]],
      ];
      for (const badArgs of badVtApiCases) {
        const res = await vtFn(...badArgs);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);

        const aliasRes = await vtAliasFn(...badArgs);
        expect(aliasRes["success"]).toBe(false);
        expect(aliasRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(aliasRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Code Mode invalid quoted-empty schema with pattern="main" must reject INVALID_IDENTIFIER
      expect(await vtFn({ pattern: "main", schema: '""' })).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
      });

      // Matching multi-arg, positional+options, and alias calls succeed across Native & WASM
      expect(await vacFn("main", { schema: "main", analyze: "no" })).toMatchObject({
        success: true,
        message: "Database vacuumed",
      });
      expect(await vacFn(false, { analyze: "no" })).toMatchObject({
        success: true,
        message: "Database vacuumed",
      });
      expect(await vacFn(Object.create(null))).toMatchObject({
        success: true,
        message: "Database vacuumed and analyzed",
      });
      expect(
        await vtFn("main", "test_%", { db: "main", table_name: "test_%" }),
      ).toMatchObject({ success: true, count: 1 });
      expect(await vtAliasFn("test_%", { filter: "test_%" })).toMatchObject({
        success: true,
        count: 1,
      });
    }
  });

  it("rejects non-plain prototypes, dirty/sparse containers, Symbol/__proto__/constructor/prototype, disallowed primitives, and cycles without leaking 'received symbol' across Direct, Code Mode, and Native+WASM handlers", async () => {
    if (nativeAdapter === undefined || wasmAdapter === undefined) {
      throw new Error("Expected initialized nativeAdapter and wasmAdapter");
    }

    const makeNonEnumPropObj = (
      prop: string,
      base: Record<string, unknown>,
    ): Record<string, unknown> =>
      Object.defineProperty({ ...base }, prop, {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });

    const nonEnumSymbolVac = { schema: "main" };
    Object.defineProperty(nonEnumSymbolVac, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });
    const nonEnumSymbolVt = { pattern: "test_%" };
    Object.defineProperty(nonEnumSymbolVt, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });

    const nonEnumCtorArr = Object.defineProperty(["main"], "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = Object.defineProperty(
      new Set(["main"]),
      "constructor",
      {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      },
    );
    const nonEnumCtorMap = Object.defineProperty(
      new Map([["schema", "main"]]),
      "constructor",
      {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      },
    );

    const sparseSingleArray: unknown[] = [];
    sparseSingleArray.length = 1;
    const sparseStrArray: unknown[] = [];
    sparseStrArray[2] = "main";

    const cyclicObjVac: Record<string, unknown> = { schema: "main" };
    cyclicObjVac["self"] = cyclicObjVac;
    const cyclicObjVt: Record<string, unknown> = { pattern: "test_%" };
    cyclicObjVt["self"] = cyclicObjVt;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("schema", cyclicMap);

    const sharedBadInputs: unknown[] = [
      null,
      42,
      "main",
      true,
      Symbol("bad"),
      () => ({}),
      42n,
      sparseSingleArray,
      sparseStrArray,
      new Date(),
      /main/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new DataView(new ArrayBuffer(8)),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ schema: "main" }),
      nonEnumCtorArr,
      nonEnumCtorSet,
      nonEnumCtorMap,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      new Map([
        ["schema", "main"],
        ["constructor", "polluted"],
      ]),
      new Map([
        ["schema", "main"],
        ["prototype", "polluted"],
      ]),
      new Map([
        ["schema", "main"],
        ["__proto__", "polluted"],
      ]),
      { [Symbol("extra")]: "main" },
      { schema: cyclicArray },
      { schema: sparseStrArray },
      { schema: Symbol("bad") },
      { schema: () => "main" },
      { schema: new Uint8Array([1]) },
      { schema: new URL("https://example.com") },
      { schema: nonEnumCtorArr },
      { schema: nonEnumCtorSet },
    ];

    const vacBadInputs: unknown[] = [
      ...sharedBadInputs,
      makeOwnProtoObject({ schema: "main" }),
      makeNonEnumPropObj("__proto__", { schema: "main" }),
      makeNonEnumPropObj("constructor", { schema: "main" }),
      makeNonEnumPropObj("prototype", { schema: "main" }),
      nonEnumSymbolVac,
      cyclicObjVac,
      { analyze: { nested: true } },
      { analyze: new Date() },
      { analyze: Symbol("bad") },
      { analyze: () => true },
      { analyze: cyclicObjVac },
      { schema: "main", extra: () => "fn" },
      { schema: "main", extra: Symbol("bad") },
    ];

    const vtBadInputs: unknown[] = [
      ...sharedBadInputs,
      makeOwnProtoObject({ pattern: "test_%" }),
      makeNonEnumPropObj("__proto__", { pattern: "test_%" }),
      makeNonEnumPropObj("constructor", { pattern: "test_%" }),
      makeNonEnumPropObj("prototype", { pattern: "test_%" }),
      nonEnumSymbolVt,
      cyclicObjVt,
      { pattern: cyclicArray },
      { pattern: sparseStrArray },
      { pattern: Symbol("bad") },
      { pattern: () => "test_%" },
      { pattern: 42n },
      { pattern: new Uint8Array([1]) },
      { pattern: new Date() },
      { pattern: "test_%", extra: () => "fn" },
      { pattern: "test_%", extra: Symbol("bad") },
    ];

    const nativeTools = nativeAdapter.getToolDefinitions();
    const wasmTools = wasmAdapter.getToolDefinitions();
    const nativeVac = nativeTools.find((t) => t.name === "sqlite_vacuum");
    const wasmVac = wasmTools.find((t) => t.name === "sqlite_vacuum");
    const nativeVt = nativeTools.find(
      (t) => t.name === "sqlite_list_virtual_tables",
    );
    const wasmVt = wasmTools.find(
      (t) => t.name === "sqlite_list_virtual_tables",
    );
    expect(nativeVac).toBeDefined();
    expect(wasmVac).toBeDefined();
    expect(nativeVt).toBeDefined();
    expect(wasmVt).toBeDefined();

    const directCtx = {
      timestamp: new Date(),
      requestId: "hygiene-part7-direct",
    };
    const cmCtx = {
      timestamp: new Date(),
      requestId: "hygiene-part7-cm",
      isCodeMode: true,
    };

    for (const bad of vacBadInputs) {
      const dParsed = VacuumValidationSchema.safeParse(bad);
      expect(dParsed.success).toBe(false);
      if (!dParsed.success) {
        expect(dParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cParsed = VacuumCodeModeValidationSchema.safeParse(bad);
      expect(cParsed.success).toBe(false);
      if (!cParsed.success) {
        expect(cParsed.error.message).not.toMatch(/received symbol/i);
      }
      for (const tool of [nativeVac, wasmVac]) {
        for (const ctx of [directCtx, cmCtx]) {
          const res = (await tool?.handler(bad, ctx as never)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const bad of vtBadInputs) {
      const dParsed = ListVirtualTablesValidationSchema.safeParse(bad);
      expect(dParsed.success).toBe(false);
      if (!dParsed.success) {
        expect(dParsed.error.message).not.toMatch(/received symbol/i);
      }
      const cParsed = ListVirtualTablesCodeModeValidationSchema.safeParse(bad);
      expect(cParsed.success).toBe(false);
      if (!cParsed.success) {
        expect(cParsed.error.message).not.toMatch(/received symbol/i);
      }
      for (const tool of [nativeVt, wasmVt]) {
        for (const ctx of [directCtx, cmCtx]) {
          const res = (await tool?.handler(bad, ctx as never)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
      }
    }
  });
});
