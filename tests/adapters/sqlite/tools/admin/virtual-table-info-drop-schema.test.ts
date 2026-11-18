/**
 * Dual-schema, security hardening, MCP InMemoryTransport wire parity, and
 * Native/WASM/Code Mode tests for `sqlite_virtual_table_info` and `sqlite_drop_virtual_table`.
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
  DropVirtualTableCodeModeValidationSchema,
  DropVirtualTableDirectPostPreprocessSchema,
  DropVirtualTablePostPreprocessSchema,
  DropVirtualTableSchema,
  DropVirtualTableValidationSchema,
  VirtualTableInfoCodeModeValidationSchema,
  VirtualTableInfoDirectPostPreprocessSchema,
  VirtualTableInfoPostPreprocessSchema,
  VirtualTableInfoSchema,
  VirtualTableInfoValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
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
  tableName = "test_articles_fts";
  schema = "main";
  ifExists = false;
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
  adapter: NativeSqliteAdapter | TestAdapter,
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
    writable: true,
    configurable: true,
  });
  return obj;
}

describe("VirtualTableInfoSchema & DropVirtualTableSchema dual-schema integrity", () => {
  it("exports pure top-level ZodObject registration schemas with complete JSON Schema properties", () => {
    expect(VirtualTableInfoSchema).toBeInstanceOf(z.ZodObject);
    expect(DropVirtualTableSchema).toBeInstanceOf(z.ZodObject);
    expect(VirtualTableInfoDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(DropVirtualTableDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(VirtualTableInfoPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(DropVirtualTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const infoJson = z.toJSONSchema(VirtualTableInfoSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(infoJson["type"]).toBe("object");
    expect(infoJson["additionalProperties"]).toBe(false);
    const infoProps = infoJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(infoProps)).toEqual([
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    for (const prop of Object.values(infoProps)) {
      expect(prop["type"]).toBe("string");
      expect(typeof prop["description"]).toBe("string");
      expect(String(prop["description"]).length).toBeGreaterThan(0);
    }

    const dropJson = z.toJSONSchema(DropVirtualTableSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(dropJson["type"]).toBe("object");
    expect(dropJson["additionalProperties"]).toBe(false);
    const dropProps = dropJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(dropProps)).toEqual([
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
      "ifExists",
      "ignoreMissing",
    ]);
    expect(dropProps["ifExists"]?.["type"]).toBe("boolean");
    expect(dropProps["ignoreMissing"]?.["type"]).toBe("boolean");
    expect(typeof dropProps["ifExists"]?.["description"]).toBe("string");
    expect(typeof dropProps["ignoreMissing"]?.["description"]).toBe("string");

    // Registration schemas enforce pure types without Code Mode boolean coercions
    expect(
      DropVirtualTableSchema.safeParse({
        tableName: "test_articles_fts",
        ifExists: "yes",
      }).success,
    ).toBe(false);
    expect(
      DropVirtualTableSchema.safeParse({
        tableName: "test_articles_fts",
        ifExists: 1,
      }).success,
    ).toBe(false);
    expect(
      DropVirtualTableSchema.safeParse({
        tableName: "test_articles_fts",
        ignoreMissing: "on",
      }).success,
    ).toBe(false);

    // Registration -> Validation idempotency
    const regInfo = VirtualTableInfoSchema.parse({
      table: "test_articles_fts",
      db: "main",
      schema: null,
    });
    expect(VirtualTableInfoValidationSchema.parse(regInfo)).toEqual({
      tableName: "test_articles_fts",
      schema: "main",
    });

    const regDrop = DropVirtualTableSchema.parse({
      table: "test_articles_fts",
      db: "main",
      ifExists: true,
      ignoreMissing: null,
    });
    expect(DropVirtualTableValidationSchema.parse(regDrop)).toEqual({
      tableName: "test_articles_fts",
      schema: "main",
      ifExists: true,
    });
    expect(
      DropVirtualTableValidationSchema.parse(
        DropVirtualTableSchema.parse({ tableName: "test_articles_fts" }),
      ),
    ).toEqual({
      tableName: "test_articles_fts",
      ifExists: false,
    });
  });

  it("validates Direct MCP literally and preserves Code Mode containers/coercions while rejecting hostile objects", () => {
    // Direct MCP literal plain objects and documented aliases
    expect(
      VirtualTableInfoValidationSchema.parse({
        table: "test_articles_fts",
        db: "main",
        schema: null,
        tbl: "   ",
      }),
    ).toEqual({ tableName: "test_articles_fts", schema: "main" });
    expect(
      VirtualTableInfoValidationSchema.parse({
        virtualTable: "fts_v",
        alias: "aux_db",
      }),
    ).toEqual({ tableName: "fts_v", schema: "aux_db" });

    expect(
      DropVirtualTableValidationSchema.parse({
        target: "fts_v",
        ignoreMissing: true,
        ifExists: null,
      }),
    ).toEqual({ tableName: "fts_v", ifExists: true });
    expect(
      DropVirtualTableValidationSchema.parse({
        tableName: "fts_v",
        ifExists: false,
        ignoreMissing: true,
      }),
    ).toEqual({
      tableName: "fts_v",
      ifExists: false,
      ignoreMissing: true,
    });

    // Code Mode retains container unwrapping, snake_case aliases, boolean coercions, and blank overrides
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse({
        table_name: "test_articles_fts",
        database: "   ",
        table: "",
      }),
    ).toEqual({ tableName: "test_articles_fts" });
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse({
        virtual_table: "fts_v",
        alias: "aux_db",
      }),
    ).toEqual({ tableName: "fts_v", schema: "aux_db" });
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse(
        new Set(["main", "fts_v"]),
      ),
    ).toEqual({ schema: "main", tableName: "fts_v" });
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse([
        undefined,
        "aux_db",
        { tableName: "fts_v" },
      ]),
    ).toEqual({ tableName: "fts_v", schema: "aux_db" });
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse([
        { schema: "aux_db" },
        "fts_v",
      ]),
    ).toEqual({ schema: "aux_db", tableName: "fts_v" });
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse({
        tableName: ['"main.fts_v"'],
        schema: new Set(["main"]),
      }),
    ).toEqual({ tableName: '"main.fts_v"', schema: "main" });

    expect(
      DropVirtualTableCodeModeValidationSchema.parse({
        target: "fts_v",
        if_exists: "on",
        db: "",
      }),
    ).toEqual({ tableName: "fts_v", ifExists: true });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse({
        tableName: "fts_v",
        ignore_missing: 1n,
        ifExists: null,
      }),
    ).toEqual({ tableName: "fts_v", ifExists: true });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse({
        tableName: "fts_v",
        ifExists: 0n,
      }),
    ).toEqual({ tableName: "fts_v", ifExists: false });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse([true, "main", "fts_v"]),
    ).toEqual({ ifExists: true, schema: "main", tableName: "fts_v" });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse(["main", "fts_v", "no"]),
    ).toEqual({ schema: "main", tableName: "fts_v", ifExists: false });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tbl", "fts_v"],
          ["ifExists", "1"],
        ]),
      ),
    ).toEqual({ tableName: "fts_v", ifExists: true });

    const sharedCodeModeOnly: unknown[] = [
      ["fts_v"],
      new Set(["main", "fts_v"]),
      new Map([["tableName", "fts_v"]]),
      { table_name: "fts_v" },
      { virtual_table: "fts_v" },
      { tableName: "", table: "fts_v" },
      { tableName: "fts_v", database: "" },
      { tableName: ["fts_v"] },
      { tableName: "fts_v", schema: new Set(["main"]) },
    ];
    for (const cmOnly of sharedCodeModeOnly) {
      expect(VirtualTableInfoValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
      expect(DropVirtualTableValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
    }

    const dropCodeModeOnly: unknown[] = [
      { tableName: "fts_v", if_exists: true },
      { tableName: "fts_v", ignore_missing: true },
      { tableName: "fts_v", ifExists: "yes" },
      { tableName: "fts_v", ifExists: "on" },
      { tableName: "fts_v", ifExists: 1 },
      { tableName: "fts_v", ifExists: 1n },
      { tableName: "fts_v", ifExists: 0n },
      { tableName: "fts_v", ignoreMissing: "true" },
      { tableName: "fts_v", ifExists: [true] },
    ];
    for (const cmOnly of dropCodeModeOnly) {
      expect(DropVirtualTableValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
    }

    const sharedBadInputs: unknown[] = [
      undefined,
      null,
      {},
      { tableName: "" },
      { tableName: "   " },
      { tableName: "a".repeat(101) },
      { tableName: "fts_v", schema: "" },
      { tableName: "fts_v", schema: "   " },
      { tableName: "fts_v", schema: "a".repeat(101) },
      { tableName: { nested: "fts_v" } },
      { tableName: "fts_v", schema: { nested: "main" } },
      { tableName: "fts_v", unknownParam: true },
      ["main", "fts_v", "extra"],
      [new Date()],
      new Date(),
      /fts_v/,
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      makeDirtyArray(["fts_v"]),
      makeDirtySet(["fts_v"]),
      makeDirtyMap([["tableName", "fts_v"]]),
      { [Symbol("evil")]: "fts_v" },
      makeOwnProtoObject({ tableName: "fts_v" }),
    ];

    for (const bad of sharedBadInputs) {
      expect(VirtualTableInfoValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        VirtualTableInfoCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
      expect(DropVirtualTableValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }

    const dropSpecificBadInputs: unknown[] = [
      { tableName: "fts_v", ifExists: "" },
      { tableName: "fts_v", ifExists: "   " },
      { tableName: "fts_v", ifExists: '""' },
      { tableName: "fts_v", ifExists: [""] },
      { tableName: "fts_v", if_exists: "" },
      { tableName: "fts_v", ignoreMissing: "" },
      { tableName: "fts_v", ifExists: "maybe" },
      { tableName: "fts_v", ifExists: 2 },
      { tableName: "fts_v", ifExists: { nested: true } },
      ["main", "fts_v", "not_bool"],
      [true, "main", "fts_v", "extra"],
      [true, "main", new Date()],
    ];
    for (const bad of dropSpecificBadInputs) {
      expect(DropVirtualTableValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }
  });
});

describe("sqlite_virtual_table_info & sqlite_drop_virtual_table MCP + Native/WASM/Code Mode parity", () => {
  let tempDir: string | undefined;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: TestAdapter | undefined;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  async function seedVtables(
    adapter: NativeSqliteAdapter | TestAdapter,
  ): Promise<void> {
    await adapter.executeWriteQuery(
      "CREATE TABLE articles (id INTEGER PRIMARY KEY, title TEXT, body TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_articles AS SELECT id, title FROM articles",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE test_articles_fts USING fts5(title, body, content='articles', content_rowid='id')",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER test_articles_fts_ai AFTER INSERT ON articles BEGIN INSERT INTO test_articles_fts(rowid, title, body) VALUES (new.id, new.title, new.body); END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER test_articles_fts_au AFTER UPDATE ON articles BEGIN UPDATE test_articles_fts SET title = new.title, body = new.body WHERE rowid = old.id; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER test_articles_fts_ad AFTER DELETE ON articles BEGIN DELETE FROM test_articles_fts WHERE rowid = old.id; END",
    );
    await adapter.executeWriteQuery(
      'CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(note)',
    );
    await adapter.executeWriteQuery(
      'CREATE VIRTUAL TABLE "dot.vt" USING fts5(payload)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE cm_drop_vt USING fts5(note)",
    );
  }

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-vtable-infodrop-"));
    const mainDbPath = path.join(tempDir, "main.db");

    const currentNative = new NativeSqliteAdapter();
    nativeAdapter = currentNative;
    await currentNative.connect({ type: "sqlite", filePath: mainDbPath });
    await seedVtables(currentNative);

    const currentWasm = createTestAdapter();
    wasmAdapter = currentWasm;
    await currentWasm.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await seedVtables(currentWasm);

    nativeMcp = await createMcpPair(currentNative, "native-admin-part8");
    wasmMcp = await createMcpPair(currentWasm, "wasm-admin-part8");

    const nativeAttach = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_attach_database",
        arguments: { path: ":memory:", alias: "aux_db" },
      }),
    );
    expect(nativeAttach["success"]).toBe(true);
    await currentNative.executeWriteQuery(
      "CREATE VIRTUAL TABLE aux_db.aux_vt USING fts5(summary)",
    );
    await currentNative.executeWriteQuery(
      "CREATE VIRTUAL TABLE aux_db.aux_drop_vt USING fts5(summary)",
    );
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeMcp?.close();
    await wasmMcp?.close();
    await nativeAdapter?.disconnect();
    await wasmAdapter?.disconnect();
    if (tempDir !== undefined) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("exposes complete tools/list input schemas for sqlite_virtual_table_info and sqlite_drop_virtual_table", async () => {
    for (const pair of [nativeMcp, wasmMcp]) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }
      const listed = await pair.client.listTools();
      const infoTool = listed.tools.find(
        (t) => t.name === "sqlite_virtual_table_info",
      );
      const dropTool = listed.tools.find(
        (t) => t.name === "sqlite_drop_virtual_table",
      );

      expect(infoTool?.inputSchema.type).toBe("object");
      const infoProps = infoTool?.inputSchema.properties as
        | Record<string, Record<string, unknown>>
        | undefined;
      expect(infoProps?.["tableName"]?.["type"]).toBe("string");
      expect(infoProps?.["schema"]?.["type"]).toBe("string");
      expect(typeof infoProps?.["tableName"]?.["description"]).toBe("string");

      expect(dropTool?.inputSchema.type).toBe("object");
      const dropProps = dropTool?.inputSchema.properties as
        | Record<string, Record<string, unknown>>
        | undefined;
      expect(dropProps?.["tableName"]?.["type"]).toBe("string");
      expect(dropProps?.["ifExists"]?.["type"]).toBe("boolean");
      expect(dropProps?.["ignoreMissing"]?.["type"]).toBe("boolean");
      expect(typeof dropProps?.["ifExists"]?.["description"]).toBe("string");
    }
  });

  it("executes sqlite_virtual_table_info happy paths, aliases, quoted/dotted names, and structured errors across Native & WASM", async () => {
    for (const pair of [nativeMcp, wasmMcp]) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }

      const infoMain = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "test_articles_fts" },
        }),
      );
      expect(infoMain["success"]).toBe(true);
      expect(infoMain["module"]).toBe("fts5");
      expect(infoMain["moduleAvailable"]).toBe(true);
      expect(Array.isArray(infoMain["columns"])).toBe(true);

      const infoAlias = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: {
            table: "test_articles_fts",
            db: "MAIN",
            schema: null,
          },
        }),
      );
      expect(infoAlias["success"]).toBe(true);
      expect(infoAlias["name"]).toBe("main.test_articles_fts");

      const infoWeird = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: 'weird " fts name' },
        }),
      );
      expect(infoWeird["success"]).toBe(true);
      expect(infoWeird["module"]).toBe("fts5");

      const infoDotted = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "dot.vt" },
        }),
      );
      expect(infoDotted["success"]).toBe(true);
      expect(infoDotted["name"]).toBe("main.dot.vt");

      const infoRegular = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "articles" },
        }),
      );
      expect(infoRegular["success"]).toBe(false);
      expect(infoRegular["code"]).toBe("VALIDATION_ERROR");

      const infoView = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "v_articles" },
        }),
      );
      expect(infoView["success"]).toBe(false);
      expect(infoView["code"]).toBe("VALIDATION_ERROR");

      const infoMissing = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "nonexistent_vtable" },
        }),
      );
      expect(infoMissing["success"]).toBe(false);
      expect(infoMissing["code"]).toBe("TABLE_NOT_FOUND");

      const infoMissingDb = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { schema: "nonexistent_db", tableName: "test_articles_fts" },
        }),
      );
      expect(infoMissingDb["success"]).toBe(false);
      expect(infoMissingDb["code"]).toBe("TABLE_NOT_FOUND");

      const infoEmptyObj = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: {},
        }),
      );
      expect(infoEmptyObj["success"]).toBe(false);
      expect(infoEmptyObj["code"]).toBe("VALIDATION_ERROR");

      const infoBlank = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "" },
        }),
      );
      expect(infoBlank["success"]).toBe(false);
      expect(infoBlank["code"]).toBe("VALIDATION_ERROR");

      const infoBadIdent = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { schema: "a.b", tableName: "test_articles_fts" },
        }),
      );
      expect(infoBadIdent["success"]).toBe(false);
      expect(infoBadIdent["code"]).toBe("INVALID_IDENTIFIER");

      const infoUnknown = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "test_articles_fts", extraFlag: true },
        }),
      );
      expect(infoUnknown["success"]).toBe(false);
      expect(infoUnknown["code"]).toBe("VALIDATION_ERROR");

      // Direct MCP does not swap (schema, tableName) or split outer-quoted identifiers
      const infoDirectSwapped = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "main", schema: "test_articles_fts" },
        }),
      );
      expect(infoDirectSwapped["success"]).toBe(false);
      expect(infoDirectSwapped["code"]).toBe("TABLE_NOT_FOUND");

      const infoDirectSwappedDotted = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "main", schema: "dot.vt" },
        }),
      );
      expect(infoDirectSwappedDotted["success"]).toBe(false);
      expect(infoDirectSwappedDotted["code"]).toBe("INVALID_IDENTIFIER");

      const infoDirectOuterQuoted = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: '"main.test_articles_fts"' },
        }),
      );
      expect(infoDirectOuterQuoted["success"]).toBe(false);
      expect(infoDirectOuterQuoted["code"]).toBe("TABLE_NOT_FOUND");
    }

    if (!nativeMcp) {
      throw new Error("Expected native MCP pair");
    }
    const auxInfo = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_virtual_table_info",
        arguments: { schema: "aux_db", tableName: "aux_vt" },
      }),
    );
    expect(auxInfo["success"]).toBe(true);
    expect(auxInfo["name"]).toBe("aux_db.aux_vt");
    expect(auxInfo["module"]).toBe("fts5");

    const auxDirectSwapped = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_virtual_table_info",
        arguments: { tableName: "aux_db", schema: "aux_vt" },
      }),
    );
    expect(auxDirectSwapped["success"]).toBe(false);
    expect(auxDirectSwapped["code"]).toBe("TABLE_NOT_FOUND");
  });

  it("executes sqlite_drop_virtual_table happy paths, FTS5 trigger cleanup, ifExists/ignoreMissing, and errors across Native & WASM", async () => {
    const backends: Array<{
      pair: NonNullable<typeof nativeMcp>;
      adapter: NativeSqliteAdapter | TestAdapter;
    }> = [];
    if (!nativeMcp || !wasmMcp || !nativeAdapter || !wasmAdapter) {
      throw new Error("Expected initialized adapters and MCP pairs");
    }
    backends.push(
      { pair: nativeMcp, adapter: nativeAdapter },
      { pair: wasmMcp, adapter: wasmAdapter },
    );

    for (const { pair, adapter } of backends) {
      const missingErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "missing_vt_drop" },
        }),
      );
      expect(missingErr["success"]).toBe(false);
      expect(missingErr["code"]).toBe("TABLE_NOT_FOUND");

      const missingOk = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "missing_vt_drop", ignoreMissing: true },
        }),
      );
      expect(missingOk["success"]).toBe(true);
      expect(String(missingOk["message"])).toContain("did not exist");

      const regularErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "articles" },
        }),
      );
      expect(regularErr["success"]).toBe(false);
      expect(regularErr["code"]).toBe("VALIDATION_ERROR");

      const viewErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "v_articles" },
        }),
      );
      expect(viewErr["success"]).toBe(false);
      expect(viewErr["code"]).toBe("VALIDATION_ERROR");

      const emptyObj = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: {},
        }),
      );
      expect(emptyObj["success"]).toBe(false);
      expect(emptyObj["code"]).toBe("VALIDATION_ERROR");

      const blankBool = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "missing_vt_drop", ifExists: "" },
        }),
      );
      expect(blankBool["success"]).toBe(false);
      expect(blankBool["code"]).toBe("VALIDATION_ERROR");

      const badIdent = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "main.", ifExists: true },
        }),
      );
      expect(badIdent["success"]).toBe(false);
      expect(badIdent["code"]).toBe("INVALID_IDENTIFIER");

      const directBoolCoerceErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "missing_vt_drop", ifExists: "yes" },
        }),
      );
      expect(directBoolCoerceErr["success"]).toBe(false);
      expect(directBoolCoerceErr["code"]).toBe("VALIDATION_ERROR");

      const directSnakeErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "missing_vt_drop", if_exists: true },
        }),
      );
      expect(directSnakeErr["success"]).toBe(false);
      expect(directSnakeErr["code"]).toBe("VALIDATION_ERROR");

      const directOuterQuotedErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: '"main.test_articles_fts"' },
        }),
      );
      expect(directOuterQuotedErr["success"]).toBe(false);
      expect(directOuterQuotedErr["code"]).toBe("TABLE_NOT_FOUND");

      const directSwappedErr = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "main", schema: "test_articles_fts" },
        }),
      );
      expect(directSwappedErr["success"]).toBe(false);
      expect(directSwappedErr["code"]).toBe("TABLE_NOT_FOUND");

      const dropDotted = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "dot.vt" },
        }),
      );
      expect(dropDotted["success"]).toBe(true);
      expect(String(dropDotted["message"])).toContain("Dropped virtual table");

      const dropFts = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "test_articles_fts" },
        }),
      );
      expect(dropFts["success"]).toBe(true);

      const remainingTriggers = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN ('test_articles_fts_ai', 'test_articles_fts_au', 'test_articles_fts_ad')",
      );
      expect(remainingTriggers.rows ?? []).toHaveLength(0);
    }

    const dropAux = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_drop_virtual_table",
        arguments: { schema: "aux_db", tableName: "aux_drop_vt" },
      }),
    );
    expect(dropAux["success"]).toBe(true);
    expect(dropAux["message"]).toBe(
      "Dropped virtual table 'aux_db.aux_drop_vt'",
    );
  });

  it("maintains Code Mode sqlite.admin parity for virtualTableInfo and dropVirtualTable", async () => {
    if (nativeAdapter === undefined) {
      throw new Error("Expected initialized nativeAdapter");
    }
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    const cmInfo = (await api.admin.virtualTableInfo(
      "aux_vt",
      "aux_db",
    )) as Record<string, unknown>;
    expect(cmInfo["success"]).toBe(true);
    expect(cmInfo["name"]).toBe("aux_db.aux_vt");

    const cmInfoSwapped = (await api.admin.virtualTableInfo(
      "aux_db",
      "aux_vt",
    )) as Record<string, unknown>;
    expect(cmInfoSwapped["success"]).toBe(true);
    expect(cmInfoSwapped["name"]).toBe("aux_db.aux_vt");

    const cmInfoQuoted = (await api.admin.virtualTableInfo(
      '"aux_db.aux_vt"',
    )) as Record<string, unknown>;
    expect(cmInfoQuoted["success"]).toBe(true);
    expect(cmInfoQuoted["name"]).toBe("aux_db.aux_vt");

    const cmDropMissing = (await api.admin.dropVirtualTable(
      "cm_nonexistent_vt",
      "yes",
    )) as Record<string, unknown>;
    expect(cmDropMissing["success"]).toBe(true);
    expect(String(cmDropMissing["message"])).toContain("did not exist");

    const cmDropSet = (await api.admin.dropVirtualTable(
      new Set(["cm_nonexistent_vt", true]),
    )) as Record<string, unknown>;
    expect(cmDropSet["success"]).toBe(true);
    expect(String(cmDropSet["message"])).toContain("did not exist");

    const cmDrop = (await api.admin.dropVirtualTable("cm_drop_vt")) as Record<
      string,
      unknown
    >;
    expect(cmDrop["success"]).toBe(true);
    expect(cmDrop["message"]).toBe("Dropped virtual table 'cm_drop_vt'");
  });
});
