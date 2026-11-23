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
import {
  DropIfExistsField,
  DropIgnoreMissingField,
  vtableInfoDropTableField,
} from "../../../../../src/adapters/sqlite/schemas/virtual/vtable-info-drop-preprocess.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  createSqliteAdapter,
  type SqliteAdapter,
} from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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
  adapter: NativeSqliteAdapter | SqliteAdapter,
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

    // Registration schemas shield Symbol inputs without leaking 'received symbol'
    for (const regSym of [
      VirtualTableInfoSchema.safeParse({
        tableName: Symbol("bad"),
        schema: Symbol("bad"),
      }),
      DropVirtualTableSchema.safeParse({
        tableName: Symbol("bad"),
        schema: Symbol("bad"),
        ifExists: Symbol("bad"),
        ignoreMissing: Symbol("bad"),
      }),
    ]) {
      expect(regSym.success).toBe(false);
      if (!regSym.success) {
        expect(regSym.error.message).not.toMatch(/received symbol/i);
      }
    }
  });

  it("validates Direct MCP literally and preserves Code Mode containers/coercions while rejecting hostile objects", () => {
    // Direct MCP literal plain objects and documented aliases
    expect(
      VirtualTableInfoValidationSchema.parse({
        tableName: "test_articles_fts",
        db: "main",
        schema: null,
        tbl: "   ",
      }),
    ).toEqual({ tableName: "test_articles_fts", schema: "main" });
    expect(
      VirtualTableInfoValidationSchema.safeParse({
        table: "test_articles_fts",
        tbl: "   ",
      }).success,
    ).toBe(false);
    expect(
      VirtualTableInfoValidationSchema.safeParse({
        tbl: "   ",
        table: "test_articles_fts",
      }).success,
    ).toBe(false);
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
        tableName: "  fts_v  ",
        table: "fts_v",
        schema: "  main  ",
        db: "main",
        ifExists: true,
        ignoreMissing: true,
      }),
    ).toEqual({ tableName: "fts_v", schema: "main", ifExists: true });
    expect(
      VirtualTableInfoValidationSchema.parse({
        tableName: "  fts_v  ",
        table: "fts_v",
        schema: "  main  ",
        alias: "main",
      }),
    ).toEqual({ tableName: "fts_v", schema: "main" });
    expect(
      DropVirtualTableValidationSchema.safeParse({
        tableName: "fts_v",
        ifExists: false,
        ignoreMissing: true,
      }).success,
    ).toBe(false);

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
      VirtualTableInfoCodeModeValidationSchema.safeParse([
        undefined,
        "main",
        { tableName: "fts_v" },
      ]).success,
    ).toBe(false);
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse([
        { tableName: "fts_v" },
        "temp",
      ]),
    ).toEqual({ tableName: "fts_v", schema: "temp" });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse([
        { tableName: "fts_v" },
        true,
      ]),
    ).toEqual({ tableName: "fts_v", ifExists: true });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse([
        "main",
        "fts_v",
        "on",
        { db: "main" },
      ]),
    ).toEqual({ schema: "main", tableName: "fts_v", ifExists: true });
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
      { tableName: "   ", table: "fts_v" },
      { tableName: "fts_v", schema: "", db: "main" },
      { tableName: "fts_v", schema: "   ", db: "main" },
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

    const nonEnumProto = makeOwnProtoObject({ tableName: "fts_v" });
    const hiddenProto = { tableName: "fts_v" };
    Object.defineProperty(hiddenProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenCtor = { tableName: "fts_v" };
    Object.defineProperty(hiddenCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenPrototype = { tableName: "fts_v" };
    Object.defineProperty(hiddenPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenSymbol = { tableName: "fts_v" };
    Object.defineProperty(hiddenSymbol, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });
    const cyclicObj: Record<string, unknown> = { tableName: "fts_v" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("tableName", cyclicMap);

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
      { tableName: new Uint8Array([1, 2, 3]) },
      { tableName: "fts_v", schema: new Uint8Array([1, 2]) },
      { tableName: "fts_v", unknownParam: true },
      ["main", "fts_v", "extra"],
      [new Date()],
      [hiddenCtor],
      new Set([hiddenPrototype]),
      new Date(),
      /fts_v/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2, 3]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ tableName: "fts_v" }),
      makeDirtyArray(["fts_v"]),
      makeDirtySet(["fts_v"]),
      makeDirtyMap([["tableName", "fts_v"]]),
      { [Symbol("evil")]: "fts_v" },
      hiddenSymbol,
      nonEnumProto,
      hiddenProto,
      { tableName: "fts_v", constructor: "polluted" },
      { tableName: "fts_v", prototype: "polluted" },
      hiddenCtor,
      hiddenPrototype,
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      { tableName: cyclicObj },
      { tableName: "fts_v", schema: cyclicSet },
      Symbol("bad"),
      () => undefined,
      1n,
    ];

    for (const bad of sharedBadInputs) {
      for (const res of [
        VirtualTableInfoValidationSchema.safeParse(bad),
        VirtualTableInfoCodeModeValidationSchema.safeParse(bad),
        DropVirtualTableValidationSchema.safeParse(bad),
        DropVirtualTableCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.message).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const fieldRes of [
      vtableInfoDropTableField.safeParse({ nested: "x" }),
      vtableInfoDropTableField.safeParse(Symbol("bad")),
      DropIfExistsField.safeParse({ nested: true }),
      DropIfExistsField.safeParse(Symbol("bad")),
      DropIgnoreMissingField.safeParse({ nested: true }),
      DropIgnoreMissingField.safeParse(Symbol("bad")),
    ]) {
      expect(fieldRes.success).toBe(false);
      if (!fieldRes.success) {
        expect(fieldRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const sparsePositional: unknown[] = [];
    sparsePositional[1] = "fts_v";

    const dropSpecificBadInputs: unknown[] = [
      { tableName: "fts_v", ifExists: "" },
      { tableName: "fts_v", ifExists: "   " },
      { tableName: "fts_v", ifExists: '""' },
      { tableName: "fts_v", ifExists: [""] },
      { tableName: "fts_v", if_exists: "" },
      { tableName: "fts_v", ignoreMissing: "" },
      { tableName: "fts_v", ifExists: "maybe" },
      { tableName: "fts_v", ifExists: 2 },
      { tableName: "fts_v", ifExists: [undefined] },
      { tableName: "fts_v", ifExists: [null] },
      { tableName: "fts_v", ifExists: new Set([undefined]) },
      { tableName: "fts_v", ifExists: new Set([null]) },
      { tableName: "fts_v", if_exists: [undefined] },
      { tableName: "fts_v", ignoreMissing: [null] },
      { tableName: "fts_v", ignore_missing: [[]] },
      { tableName: "fts_v", ifExists: { nested: true } },
      { tableName: "fts_v", ignoreMissing: { nested: true } },
      ["main", "fts_v", "not_bool"],
      [true, "main", "fts_v", "extra"],
      [true, "main", new Date()],
    ];
    for (const bad of dropSpecificBadInputs) {
      for (const res of [
        DropVirtualTableValidationSchema.safeParse(bad),
        DropVirtualTableCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.message).not.toMatch(/received symbol/i);
        }
      }
    }
    expect(DropVirtualTableValidationSchema.safeParse(sparsePositional).success).toBe(false);
    expect(DropVirtualTableCodeModeValidationSchema.safeParse(sparsePositional).success).toBe(false);
    expect(VirtualTableInfoCodeModeValidationSchema.safeParse(sparsePositional).success).toBe(false);

    // Conflicting aliases fail in both Direct MCP and Code Mode (including snake_case and containers)
    for (const infoConflict of [
      { tableName: "fts_v", table: "other_vt" },
      { table: "fts_v", tbl: "other_vt" },
      { tableName: "fts_v", table: '""' },
      { tableName: "fts_v", schema: "main", db: "temp" },
      { tableName: "fts_v", database: "main", alias: "temp" },
      { tableName: "fts_v", schema: "main", db: '""' },
    ]) {
      expect(VirtualTableInfoValidationSchema.safeParse(infoConflict).success).toBe(false);
      expect(
        VirtualTableInfoCodeModeValidationSchema.safeParse(infoConflict).success,
      ).toBe(false);
      expect(DropVirtualTableValidationSchema.safeParse(infoConflict).success).toBe(false);
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(infoConflict).success,
      ).toBe(false);
    }
    for (const cmInfoConflict of [
      { tableName: "fts_v", table_name: "other_vt" },
      { table_name: "other_vt", tableName: "fts_v" },
      { tableName: ["fts_v"], virtual_table: "other_vt" },
      { tableName: "fts_v", table_name: '""' },
      { tableName: '""', table: "fts_v" },
      { tableName: "''", table_name: "fts_v" },
      { tableName: [], table: "fts_v" },
      { tableName: {}, tbl: "fts_v" },
      { tableName: "fts_v", schema: '""', db: "main" },
      { tableName: "fts_v", db: "temp", schema: "main" },
      [{ tableName: "other_vt" }, "fts_v"],
      [{ tableName: "fts_v" }, "aux_db"],
      ["aux_db", { tableName: "fts_v" }],
      [undefined, "aux_db", { tableName: "fts_v" }],
      ["fts_v", { tableName: "other_vt", schema: "main" }],
      ["main", { tableName: "fts_v", schema: "temp" }],
      ["main", { tableName: "main", schema: "temp" }],
      ["main", { schema: "temp" }],
    ]) {
      expect(
        VirtualTableInfoCodeModeValidationSchema.safeParse(cmInfoConflict).success,
      ).toBe(false);
    }
    for (const dropConflict of [
      { tableName: "fts_v", ifExists: true, ignoreMissing: false },
      { tableName: "fts_v", ifExists: false, ignoreMissing: true },
    ]) {
      expect(DropVirtualTableValidationSchema.safeParse(dropConflict).success).toBe(false);
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(dropConflict).success,
      ).toBe(false);
    }
    for (const cmDropConflict of [
      { tableName: "fts_v", ifExists: "yes", if_exists: 0n },
      { tableName: "fts_v", if_exists: true, ifExists: false },
      { tableName: "fts_v", ifExists: false, ignore_missing: "on" },
      { tableName: "fts_v", ignoreMissing: false, ignore_missing: true },
      { tableName: "fts_v", ignore_missing: true, ignoreMissing: false },
      { tableName: "fts_v", ifExists: [], ignoreMissing: true },
      { tableName: "fts_v", ifExists: {}, ignore_missing: false },
      ["fts_v", { tableName: "other_vt" }],
      ["fts_v", { table: "other_vt" }],
      ["aux_db", { tableName: "fts_v" }],
      ["main", { tableName: "fts_v", schema: "temp" }],
      ["yes", { tableName: "fts_v", ifExists: false }],
      ["main", "fts_v", "on", { ignoreMissing: false }],
      [true, { tableName: "fts_v", ifExists: false }],
    ]) {
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(cmDropConflict).success,
      ).toBe(false);
    }

    // Matching Code Mode aliases deduplicate cleanly
    expect(
      VirtualTableInfoCodeModeValidationSchema.parse({
        tableName: ["  fts_v  "],
        table_name: "fts_v",
        schema: new Set(["  main  "]),
        alias: "main",
      }),
    ).toEqual({ tableName: "fts_v", schema: "main" });
    expect(
      DropVirtualTableCodeModeValidationSchema.parse({
        tableName: ["  fts_v  "],
        virtual_table: "fts_v",
        ifExists: "on",
        if_exists: 1n,
        ignore_missing: ["yes"],
      }),
    ).toEqual({ tableName: "fts_v", ifExists: true });
  });
});

describe("sqlite_virtual_table_info & sqlite_drop_virtual_table MCP + Native/WASM/Code Mode parity", () => {
  let tempDir: string | undefined;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;
  let wasmMcp: Awaited<ReturnType<typeof createMcpPair>> | undefined;

  async function seedVtables(
    adapter: NativeSqliteAdapter | SqliteAdapter,
    ftsModule: "fts5" | "fts4",
  ): Promise<void> {
    await adapter.executeWriteQuery(
      "CREATE TABLE articles (id INTEGER PRIMARY KEY, title TEXT, body TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_articles AS SELECT id, title FROM articles",
    );
    const ftsArgs =
      ftsModule === "fts5"
        ? "title, body, content='articles', content_rowid='id'"
        : "title, body, content='articles'";
    await adapter.executeWriteQuery(
      `CREATE VIRTUAL TABLE test_articles_fts USING ${ftsModule}(${ftsArgs})`,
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
      `CREATE VIRTUAL TABLE "weird "" fts name" USING ${ftsModule}(note)`,
    );
    await adapter.executeWriteQuery(
      `CREATE VIRTUAL TABLE "dot.vt" USING ${ftsModule}(payload)`,
    );
    await adapter.executeWriteQuery(
      `CREATE VIRTUAL TABLE cm_drop_vt USING ${ftsModule}(note)`,
    );
  }

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-vtable-infodrop-"));
    const mainDbPath = path.join(tempDir, "main.db");

    const currentNative = new NativeSqliteAdapter();
    nativeAdapter = currentNative;
    await currentNative.connect({ type: "sqlite", filePath: mainDbPath });
    await seedVtables(currentNative, "fts5");

    const currentWasm = createSqliteAdapter();
    wasmAdapter = currentWasm;
    await currentWasm.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await seedVtables(currentWasm, "fts4");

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
    const backends: Array<{
      pair: NonNullable<typeof nativeMcp>;
      expectedModule: "fts5" | "fts4";
    }> = [];
    if (!nativeMcp || !wasmMcp) {
      throw new Error("Expected initialized MCP pairs");
    }
    backends.push(
      { pair: nativeMcp, expectedModule: "fts5" },
      { pair: wasmMcp, expectedModule: "fts4" },
    );

    for (const { pair, expectedModule } of backends) {
      const infoMain = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "test_articles_fts" },
        }),
      );
      expect(infoMain["success"]).toBe(true);
      expect(infoMain["module"]).toBe(expectedModule);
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
      expect(infoWeird["module"]).toBe(expectedModule);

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

      const infoBlankCanonicalTable = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "", table: "test_articles_fts" },
        }),
      );
      expect(infoBlankCanonicalTable["success"]).toBe(false);
      expect(infoBlankCanonicalTable["code"]).toBe("VALIDATION_ERROR");

      const infoBlankCanonicalSchema = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: {
            tableName: "test_articles_fts",
            schema: "",
            db: "main",
          },
        }),
      );
      expect(infoBlankCanonicalSchema["success"]).toBe(false);
      expect(infoBlankCanonicalSchema["code"]).toBe("VALIDATION_ERROR");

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
      adapter: NativeSqliteAdapter | SqliteAdapter;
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

      const blankCanonTableDrop = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: {
            tableName: "",
            table: "missing_vt_drop",
            ifExists: true,
          },
        }),
      );
      expect(blankCanonTableDrop["success"]).toBe(false);
      expect(blankCanonTableDrop["code"]).toBe("VALIDATION_ERROR");

      const blankCanonSchemaDrop = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: {
            tableName: "missing_vt_drop",
            schema: "",
            db: "main",
            ifExists: true,
          },
        }),
      );
      expect(blankCanonSchemaDrop["success"]).toBe(false);
      expect(blankCanonSchemaDrop["code"]).toBe("VALIDATION_ERROR");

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

    // Conflicting aliases in Code Mode fail cleanly via sqlite.admin
    for (const badCmInfo of [
      { tableName: "aux_vt", table: "other_vt" },
      { tableName: "aux_vt", virtual_table: "other_vt" },
      { tableName: "aux_vt", schema: "aux_db", db: "main" },
    ]) {
      const cmInfoConflict = (await api.admin.virtualTableInfo(
        badCmInfo as never,
      )) as Record<string, unknown>;
      expect(cmInfoConflict["success"]).toBe(false);
      expect(cmInfoConflict["code"]).toBe("VALIDATION_ERROR");
    }

    for (const badCmDrop of [
      { tableName: "cm_nonexistent_vt", table: "other_vt", ifExists: true },
      { tableName: "cm_nonexistent_vt", ifExists: false, ignoreMissing: true },
      { tableName: "cm_nonexistent_vt", ifExists: false, ignore_missing: true },
      { tableName: "cm_nonexistent_vt", if_exists: true, ifExists: false },
      { tableName: "cm_nonexistent_vt", ifExists: [undefined] },
      { tableName: "cm_nonexistent_vt", ifExists: [null] },
      { tableName: "cm_nonexistent_vt", ignoreMissing: new Set([undefined]) },
      { tableName: '""', table: "cm_nonexistent_vt" },
      { tableName: [], table: "cm_nonexistent_vt" },
      { tableName: {}, tbl: "cm_nonexistent_vt" },
    ]) {
      const cmDropConflict = (await api.admin.dropVirtualTable(
        badCmDrop as never,
      )) as Record<string, unknown>;
      expect(cmDropConflict["success"]).toBe(false);
      expect(cmDropConflict["code"]).toBe("VALIDATION_ERROR");
    }

    // Pass 2 Code Mode normalization guards: dirty/sparse/non-plain/Symbol/proto, swap gating, positional conflicts & excess args
    const cmInfoAlias = (await api.admin.vtableInfo(
      "main",
      { tableName: 'weird " fts name' },
    )) as Record<string, unknown>;
    expect(cmInfoAlias["success"]).toBe(true);
    expect(cmInfoAlias["name"]).toBe('main.weird " fts name');

    const cmDropYes = (await api.admin.dropVtable(
      "yes",
      { tableName: "cm_nonexistent_vt" },
    )) as Record<string, unknown>;
    expect(cmDropYes["success"]).toBe(true);
    expect(String(cmDropYes["message"])).toContain("did not exist");

    const sparseBad: unknown[] = [];
    sparseBad[1] = 'weird " fts name';
    const protoInherited = Object.create({ tableName: 'weird " fts name' }) as Record<string, unknown>;
    const symKeyed = { [Symbol("evil")]: 'weird " fts name' };
    const hiddenCtorObj: Record<string, unknown> = { tableName: 'weird " fts name' };
    Object.defineProperty(hiddenCtorObj, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    for (const hostileInfoArgs of [
      [new CustomBox()],
      [protoInherited],
      [symKeyed],
      [hiddenCtorObj],
      [makeDirtyArray(['weird " fts name'])],
      [makeDirtySet(['weird " fts name'])],
      [makeDirtyMap([["tableName", 'weird " fts name']])],
      [sparseBad],
      [{ table_name: "other_vt", tableName: 'weird " fts name' }],
      [{ tableName: '""', table: 'weird " fts name' }],
      ["aux_db", { tableName: 'weird " fts name' }],
      [{ tableName: 'weird " fts name' }, "aux_db"],
      ["main", { tableName: 'weird " fts name', schema: "temp" }],
      ['weird " fts name', "main", "extra"],
    ]) {
      const res = (await (
        api.admin.virtualTableInfo as (...args: unknown[]) => Promise<Record<string, unknown>>
      )(...hostileInfoArgs)) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    for (const hostileDropArgs of [
      [new CustomBox()],
      [protoInherited],
      [symKeyed],
      [hiddenCtorObj],
      [makeDirtyArray(["cm_nonexistent_vt", true])],
      [makeDirtySet(["cm_nonexistent_vt", true])],
      [sparseBad],
      [{ table_name: "other_vt", tableName: "cm_nonexistent_vt" }],
      ["aux_db", { tableName: "cm_nonexistent_vt" }],
      ["yes", { tableName: "cm_nonexistent_vt", ifExists: false }],
      ["cm_nonexistent_vt", true, { ignoreMissing: false }],
      ["cm_nonexistent_vt", [undefined]],
      ["main", "cm_nonexistent_vt", true, "extra"],
      ["cm_nonexistent_vt", true, false],
    ]) {
      const res = (await (
        api.admin.dropVirtualTable as (...args: unknown[]) => Promise<Record<string, unknown>>
      )(...hostileDropArgs)) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Native vs WASM Code Mode parity for vtableInfo / dropVtable
    if (wasmAdapter !== undefined) {
      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions());
      const wasmInfo = (await wasmApi.admin.vtableInfo(
        "main",
        { tableName: 'weird " fts name' },
      )) as Record<string, unknown>;
      expect(wasmInfo["success"]).toBe(true);
      expect(wasmInfo["name"]).toBe('main.weird " fts name');

      const wasmBad = (await wasmApi.admin.vtableInfo(
        "aux_db",
        { tableName: 'weird " fts name' } as never,
      )) as Record<string, unknown>;
      expect(wasmBad["success"]).toBe(false);
      expect(wasmBad["code"]).toBe("VALIDATION_ERROR");

      const wasmBadDrop = (await wasmApi.admin.dropVtable(
        { tableName: "cm_nonexistent_vt", ifExists: [undefined] } as never,
      )) as Record<string, unknown>;
      expect(wasmBadDrop["success"]).toBe(false);
      expect(wasmBadDrop["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("handles unavailable fts5 module gracefully in real WASM and enforces handler hygiene parity across Native & WASM", async () => {
    if (tempDir === undefined || nativeAdapter === undefined || wasmAdapter === undefined) {
      throw new Error("Expected initialized adapters and tempDir");
    }

    // Real WASM opening a native-created DB with an FTS5 table reports moduleAvailable: false
    const fts5DbPath = path.join(tempDir, "native-fts5-for-wasm.db");
    const writerNative = new NativeSqliteAdapter();
    await writerNative.connect({ type: "sqlite", filePath: fts5DbPath });
    await writerNative.executeWriteQuery(
      "CREATE VIRTUAL TABLE native_only_fts USING fts5(body)",
    );
    await writerNative.disconnect();

    const wasmFileAdapter = createSqliteAdapter();
    await wasmFileAdapter.connect({ type: "sqlite", filePath: fts5DbPath });
    const wasmFileMcp = await createMcpPair(wasmFileAdapter, "wasm-fts5-file");
    try {
      const wasmUnavailableInfo = parseMcpText(
        await wasmFileMcp.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { tableName: "native_only_fts" },
        }),
      );
      expect(wasmUnavailableInfo["success"]).toBe(true);
      expect(wasmUnavailableInfo["module"]).toBe("fts5");
      expect(wasmUnavailableInfo["moduleAvailable"]).toBe(false);
      expect(String(wasmUnavailableInfo["note"])).toContain("not available");

      const wasmUnavailableDrop = parseMcpText(
        await wasmFileMcp.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "native_only_fts" },
        }),
      );
      expect(wasmUnavailableDrop["success"]).toBe(false);
      expect(wasmUnavailableDrop["code"]).toBe("DB_QUERY_FAILED");
    } finally {
      await wasmFileMcp.close();
      await wasmFileAdapter.disconnect();
    }

    // Direct handler input-hygiene parity across Native & real WASM (Direct + Code Mode)
    const directCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "vt-hygiene-direct",
    };
    const cmCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "vt-hygiene-cm",
      isCodeMode: true,
    };

    const hiddenCtor = { tableName: "test_articles_fts" };
    Object.defineProperty(hiddenCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenProto = { tableName: "test_articles_fts" };
    Object.defineProperty(hiddenProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = { tableName: "test_articles_fts" };
    cyclicObj["self"] = cyclicObj;

    const badPayloads: unknown[] = [
      undefined,
      null,
      new Date(),
      /vt/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2, 3]),
      { [Symbol("evil")]: "test_articles_fts" },
      makeOwnProtoObject({ tableName: "test_articles_fts" }),
      hiddenProto,
      hiddenCtor,
      cyclicObj,
      Symbol("bad"),
      () => undefined,
      1n,
    ];
    const directOnlyBadPayloads: unknown[] = [
      { tableName: "", table: "test_articles_fts" },
      { tableName: "test_articles_fts", schema: "", db: "main" },
    ];
    const sharedConflictPayloads: Record<string, unknown>[] = [
      { tableName: "test_articles_fts", table: "other_vt" },
      { tableName: "test_articles_fts", schema: "main", db: "temp" },
    ];

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const infoTool = tools.find((t) => t.name === "sqlite_virtual_table_info");
      const dropTool = tools.find((t) => t.name === "sqlite_drop_virtual_table");
      expect(infoTool).toBeDefined();
      expect(dropTool).toBeDefined();

      for (const tool of [infoTool, dropTool]) {
        for (const payload of [...badPayloads, ...sharedConflictPayloads]) {
          for (const ctx of [directCtx, cmCtx]) {
            const res = (await tool?.handler(payload, ctx)) as Record<
              string,
              unknown
            >;
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
            expect(res["category"]).toBe("validation");
            expect(res["recoverable"]).toBe(false);
            expect(String(res["error"])).not.toMatch(/received symbol/i);
          }
        }
        for (const payload of directOnlyBadPayloads) {
          const res = (await tool?.handler(payload, directCtx)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(String(res["error"])).not.toMatch(/received symbol/i);
        }
        const cmSnakeRes = (await tool?.handler(
          { tableName: "test_articles_fts", table_name: "other_vt" },
          cmCtx,
        )) as Record<string, unknown>;
        expect(cmSnakeRes["success"]).toBe(false);
        expect(cmSnakeRes["code"]).toBe("VALIDATION_ERROR");
      }
      const cmDropSnakeRes = (await dropTool?.handler(
        { tableName: "missing_vt_drop", ifExists: false, if_exists: true },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmDropSnakeRes["success"]).toBe(false);
      expect(cmDropSnakeRes["code"]).toBe("VALIDATION_ERROR");
    }

    // Live InMemoryTransport Native & WASM MCP wire parity for conflicting aliases + temp schema
    for (const [idx, pair] of [nativeMcp, wasmMcp].entries()) {
      if (!pair) {
        throw new Error("Expected initialized MCP pair");
      }
      const adapter = idx === 0 ? nativeAdapter : wasmAdapter;
      const mod = idx === 0 ? "fts5" : "fts4";
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE temp.temp_audit_vt USING ${mod}(body)`,
      );

      const tempInfo = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_virtual_table_info",
          arguments: { schema: "temp", tableName: "temp_audit_vt" },
        }),
      );
      expect(tempInfo["success"]).toBe(true);
      expect(tempInfo["name"]).toBe("temp.temp_audit_vt");
      expect(tempInfo["module"]).toBe(mod);

      const tempDrop = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { schema: "temp", tableName: "temp_audit_vt" },
        }),
      );
      expect(tempDrop["success"]).toBe(true);
      expect(tempDrop["message"]).toBe("Dropped virtual table 'temp.temp_audit_vt'");

      for (const badInfoConflict of [
        { tableName: "test_articles_fts", table: "other_vt" },
        { tableName: "test_articles_fts", schema: "main", db: "temp" },
      ]) {
        const res = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_virtual_table_info",
            arguments: badInfoConflict,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
      for (const badDropConflict of [
        { tableName: "missing_vt_drop", table: "other_vt", ifExists: true },
        { tableName: "missing_vt_drop", ifExists: false, ignoreMissing: true },
        { tableName: "missing_vt_drop", ifExists: true, ignoreMissing: false },
      ]) {
        const res = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_drop_virtual_table",
            arguments: badDropConflict,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });
});
