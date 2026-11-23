/**
 * Dual-Schema Registration, Security Hardening, MCP Wire Parity & Code Mode
 * Tests for `sqlite_attach_database` and `sqlite_detach_database`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  AttachDatabaseCodeModeValidationSchema,
  AttachDatabaseDirectPostPreprocessSchema,
  AttachDatabasePostPreprocessSchema,
  AttachDatabaseSchema,
  AttachDatabaseValidationSchema,
  DetachDatabaseCodeModeValidationSchema,
  DetachDatabaseDirectPostPreprocessSchema,
  DetachDatabasePostPreprocessSchema,
  DetachDatabaseSchema,
  DetachDatabaseValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  filepath = ":memory:";
  alias = "custom_box";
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
  const jsonText = match?.[1] ?? rawText;
  const parsed: unknown = JSON.parse(jsonText);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response");
  }
  return parsed;
}

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  name: string,
  allowedIoRoots?: string[],
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({ name, version: "1.0.0" });
  applyErrorPatch(mcpServer);
  const origGetAllowedIoRoots = adapter.getAllowedIoRoots.bind(adapter);
  if (allowedIoRoots !== undefined) {
    adapter.getAllowedIoRoots = () => allowedIoRoots;
  }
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
      adapter.getAllowedIoRoots = origGetAllowedIoRoots;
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

function makeOwnProtoObject(
  base: Record<string, unknown>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, "__proto__", {
    value: { polluted: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return obj;
}

function makeOwnNonEnumKey<T extends object>(
  obj: T,
  key: string,
  value: unknown,
): T {
  Object.defineProperty(obj, key, {
    value,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return obj;
}

const EXPECTED_ATTACH_KEYS = [
  "filepath",
  "filePath",
  "file_path",
  "path",
  "file",
  "targetPath",
  "target_path",
  "sourcePath",
  "source_path",
  "alias",
  "schema",
  "database",
  "db",
  "name",
  "target",
];

const EXPECTED_DETACH_KEYS = [
  "alias",
  "schema",
  "database",
  "db",
  "name",
  "target",
];

describe("Attach & Detach Dual-Schema Registration, Security & MCP Parity", () => {
  let tmpDir: string;
  let rootAllowedDir: string;
  let mainDbPath: string;
  let auxDbPath: string;
  let allowedRootDbPath: string;
  let badCsvPath: string;
  let corruptDbPath: string;
  let dirAsDbPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-admin-part11-"));
    rootAllowedDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-admin-part11-root-"),
    );
    mainDbPath = path.join(tmpDir, "main-test.db");
    auxDbPath = path.join(tmpDir, "aux-test.db");
    allowedRootDbPath = path.join(rootAllowedDir, "root-aux.db");
    badCsvPath = path.join(tmpDir, "not-a-db.csv");
    corruptDbPath = path.join(tmpDir, "corrupt.db");
    dirAsDbPath = path.join(tmpDir, "directory-as-db.db");

    fs.writeFileSync(badCsvPath, "id,name\n1,test\n", "utf8");
    fs.writeFileSync(
      corruptDbPath,
      "this is definitely not a valid sqlite database header",
      "utf8",
    );
    fs.mkdirSync(dirAsDbPath);

    const seedAux = new NativeSqliteAdapter();
    await seedAux.connect({ type: "sqlite", filePath: auxDbPath });
    await seedAux.executeWriteQuery(
      "CREATE TABLE aux_items (id INTEGER PRIMARY KEY, label TEXT)",
    );
    await seedAux.executeWriteQuery(
      "INSERT INTO aux_items (label) VALUES ('from-aux')",
    );
    await seedAux.disconnect();

    const seedRoot = new NativeSqliteAdapter();
    await seedRoot.connect({ type: "sqlite", filePath: allowedRootDbPath });
    await seedRoot.executeWriteQuery(
      "CREATE TABLE root_items (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await seedRoot.disconnect();

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: mainDbPath });

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(rootAllowedDir, { recursive: true, force: true });
  });

  it("exports pure top-level strict ZodObjects and preserves full properties/descriptions in JSON Schema & MCP tools/list", async () => {
    expect(AttachDatabaseSchema._zod.def.type).toBe("object");
    expect(DetachDatabaseSchema._zod.def.type).toBe("object");
    expect(AttachDatabaseDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(DetachDatabaseDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(AttachDatabasePostPreprocessSchema._zod.def.type).toBe("object");
    expect(DetachDatabasePostPreprocessSchema._zod.def.type).toBe("object");

    expect(AttachDatabaseSchema.parse({})).toEqual({});
    expect(DetachDatabaseSchema.parse({})).toEqual({});
    expect(() => AttachDatabaseValidationSchema.parse({})).toThrow();
    expect(() => DetachDatabaseValidationSchema.parse({})).toThrow();
    expect(() => AttachDatabaseCodeModeValidationSchema.parse({})).toThrow();
    expect(() => DetachDatabaseCodeModeValidationSchema.parse({})).toThrow();

    const attachJson = z.toJSONSchema(AttachDatabaseSchema, { io: "input" });
    expect(attachJson.type).toBe("object");
    expect(attachJson.additionalProperties).toBe(false);
    expect(attachJson.required).toBeUndefined();
    const attachProps = attachJson.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(attachProps)).toEqual(EXPECTED_ATTACH_KEYS);
    expect(attachProps["filepath"]?.["type"]).toBe("string");
    expect(attachProps["filepath"]?.["description"]).toContain(
      "Path to the database file to attach",
    );
    expect(attachProps["alias"]?.["type"]).toBe("string");
    expect(attachProps["alias"]?.["description"]).toContain("Schema alias");

    const detachJson = z.toJSONSchema(DetachDatabaseSchema, { io: "input" });
    expect(detachJson.type).toBe("object");
    expect(detachJson.additionalProperties).toBe(false);
    expect(detachJson.required).toBeUndefined();
    const detachProps = detachJson.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(detachProps)).toEqual(EXPECTED_DETACH_KEYS);
    expect(detachProps["alias"]?.["type"]).toBe("string");
    expect(detachProps["alias"]?.["description"]).toContain("cannot");

    // Pre-parse -> Validation idempotency preserves null-alias stripping & resolution
    const preParsedAttach = AttachDatabaseSchema.parse({
      filepath: null,
      filePath: ":memory:",
      schema: "idemp_mem",
      alias: null,
    });
    expect(AttachDatabaseValidationSchema.parse(preParsedAttach)).toEqual({
      filepath: ":memory:",
      alias: "idemp_mem",
    });

    const preParsedDetach = DetachDatabaseSchema.parse({
      alias: null,
      database: "idemp_mem",
    });
    expect(DetachDatabaseValidationSchema.parse(preParsedDetach)).toEqual({
      alias: "idemp_mem",
    });

    // Verify wire tools/list on both Native and WASM servers
    for (const [label, targetAdapter] of [
      ["native", nativeAdapter],
      ["wasm", wasmAdapter],
    ] as const) {
      const pair = await createMcpPair(targetAdapter, `tools-list-${label}`);
      try {
        const { tools } = await pair.client.listTools();
        const attachTool = tools.find(
          (t) => t.name === "sqlite_attach_database",
        );
        const detachTool = tools.find(
          (t) => t.name === "sqlite_detach_database",
        );
        expect(attachTool).toBeDefined();
        expect(detachTool).toBeDefined();

        expect(attachTool?.inputSchema.additionalProperties).toBe(false);
        expect(attachTool?.inputSchema.required).toBeUndefined();
        const wireAttachProps = attachTool?.inputSchema.properties as Record<
          string,
          Record<string, unknown>
        >;
        expect(Object.keys(wireAttachProps)).toEqual(EXPECTED_ATTACH_KEYS);
        expect(wireAttachProps["filepath"]?.["type"]).toBe("string");
        expect(wireAttachProps["filepath"]?.["description"]).toContain(
          ":memory:",
        );
        expect(wireAttachProps["alias"]?.["type"]).toBe("string");

        expect(detachTool?.inputSchema.additionalProperties).toBe(false);
        expect(detachTool?.inputSchema.required).toBeUndefined();
        const wireDetachProps = detachTool?.inputSchema.properties as Record<
          string,
          Record<string, unknown>
        >;
        expect(Object.keys(wireDetachProps)).toEqual(EXPECTED_DETACH_KEYS);
        expect(wireDetachProps["alias"]?.["type"]).toBe("string");
        expect(wireDetachProps["alias"]?.["description"]).toContain(
          "database to detach",
        );
      } finally {
        await pair.close();
      }
    }
  });

  it("hardens validation schemas against non-plain objects, dirty containers, prototype/symbol keys, and oversized tuples", async () => {
    const inheritedProto = Object.create({
      filepath: ":memory:",
      alias: "proto_db",
    }) as Record<string, unknown>;
    const parsedJsonProto = JSON.parse(
      '{"filepath":":memory:","alias":"json_proto","__proto__":{"polluted":true}}',
    ) as unknown;

    const cyclicAttachObj: Record<string, unknown> = {
      filepath: ":memory:",
      alias: "cyc_attach",
    };
    cyclicAttachObj["self"] = cyclicAttachObj;
    const cyclicDetachObj: Record<string, unknown> = { alias: "cyc_detach" };
    cyclicDetachObj["self"] = cyclicDetachObj;
    const cyclicNestedObj: Record<string, unknown> = {};
    cyclicNestedObj["self"] = cyclicNestedObj;
    const cyclicArray: unknown[] = [":memory:"];
    cyclicArray.push(cyclicArray);
    const cyclicSingleArray: unknown[] = [];
    cyclicSingleArray.push(cyclicSingleArray);
    const cyclicSet = new Set<unknown>([":memory:"]);
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>([
      ["filepath", ":memory:"],
      ["alias", "cyc_map"],
    ]);
    cyclicMap.set("self", cyclicMap);
    const sparseArray: unknown[] = [];
    sparseArray[1] = ":memory:";

    const badAttachInputs: unknown[] = [
      null,
      undefined,
      {},
      ":memory:",
      123,
      42n,
      () => ":memory:",
      Symbol("sym_top"),
      new Date(),
      /regex/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new Float32Array([1.5]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      new CustomBox(),
      inheritedProto,
      makeOwnProtoObject({ filepath: ":memory:", alias: "own_proto" }),
      makeOwnNonEnumKey(
        { filepath: ":memory:", alias: "nonenum_proto" },
        "__proto__",
        { polluted: true },
      ),
      makeOwnNonEnumKey(
        { filepath: ":memory:", alias: "nonenum_ctor" },
        "constructor",
        "polluted",
      ),
      makeOwnNonEnumKey(
        { filepath: ":memory:", alias: "nonenum_prototype" },
        "prototype",
        "polluted",
      ),
      { filepath: ":memory:", alias: "enum_ctor", constructor: "polluted" },
      { filepath: ":memory:", alias: "enum_prototype", prototype: "polluted" },
      parsedJsonProto,
      { filepath: ":memory:", alias: "sym_key", [Symbol("s")]: 1 },
      { filepath: Symbol("s"), alias: "sym_val" },
      { filepath: () => ":memory:", alias: "fn_val" },
      { filepath: 42n, alias: "bigint_val" },
      { filepath: ":memory:", alias: 42n },
      cyclicAttachObj,
      { filepath: ":memory:", alias: "nested_cyc", schema: cyclicNestedObj },
      cyclicArray,
      cyclicSingleArray,
      cyclicSet,
      cyclicMap,
      makeDirtyArray([":memory:", "dirty_arr"]),
      makeDirtySet([":memory:", "dirty_set"]),
      makeDirtyMap([
        ["filepath", ":memory:"],
        ["alias", "dirty_map"],
      ]),
      makeOwnNonEnumKey([":memory:", "arr_ctor"], "constructor", "polluted"),
      makeOwnNonEnumKey(
        new Set([":memory:", "set_proto"]),
        "__proto__",
        { polluted: true },
      ),
      makeOwnNonEnumKey(
        new Map([
          ["filepath", ":memory:"],
          ["alias", "map_prototype"],
        ]),
        "prototype",
        "polluted",
      ),
      new Map([
        ["filepath", ":memory:"],
        ["alias", "map_ctor_key"],
        ["constructor", "polluted"],
      ]),
      [":memory:", "ok", "extra_scalar"],
      [":memory:", "ok", new Date()],
      [":memory:", "ok", { schema: "x" }, "fourth"],
      [new Date(), "bad_date_item"],
      { filepath: makeDirtyArray([":memory:"]), alias: "bad_field_arr" },
      { filepath: { nested: ":memory:" }, alias: "bad_field_obj" },
      { filepath: ":memory:", alias: { nested: "bad_alias_obj" } },
      { filepath: ":memory:", alias: "ok", schema: { nested: "bad_schema_obj" } },
      { filepath: [":memory:", "extra"], alias: "bad_multi_arr_fp" },
      { filepath: ":memory:", alias: ["a", "b"] },
      sparseArray,
      { filepath: sparseArray, alias: "sparse_fp" },
      { filepath: ":memory:", alias: sparseArray },
      { filepath: ":memory:", alias: makeDirtySet(["bad_alias_set"]) },
      { filepath: ":memory:", alias: 42 },
      { filepath: "   ", alias: "ws_path" },
      { filepath: "a".repeat(1025), alias: "too_long_path" },
      { filepath: ":memory:", alias: "a".repeat(65) },
      { filepath: ":memory:", alias: "123bad" },
      { filepath: ":memory:", alias: "", unknownKey: true },
    ];

    const attachToolDef = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    const detachToolDef = nativeAdapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_detach_database");
    expect(attachToolDef).toBeDefined();
    expect(detachToolDef).toBeDefined();
    const directCtx = {
      timestamp: new Date(),
      requestId: "test-direct-hygiene",
      scopes: ["read", "write", "admin"],
    };
    const cmCtx = { ...directCtx, isCodeMode: true };

    for (const input of badAttachInputs) {
      const directSchemaRes = AttachDatabaseValidationSchema.safeParse(input);
      expect(directSchemaRes.success).toBe(false);
      if (!directSchemaRes.success) {
        expect(directSchemaRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmSchemaRes =
        AttachDatabaseCodeModeValidationSchema.safeParse(input);
      expect(cmSchemaRes.success).toBe(false);
      if (!cmSchemaRes.success) {
        expect(cmSchemaRes.error.message).not.toMatch(/received symbol/i);
      }
      if (attachToolDef) {
        const directRes = (await attachToolDef.handler(
          input,
          directCtx,
        )) as Record<string, unknown>;
        expect(directRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(directRes["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
        const cmRes = (await attachToolDef.handler(input, cmCtx)) as Record<
          string,
          unknown
        >;
        expect(cmRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }

    // Direct field schemas in Code Mode post-preprocess must never leak "received symbol"
    for (const badPost of [
      { filepath: Symbol("sym_fp"), alias: "ok" },
      { filepath: ":memory:", alias: Symbol("sym_alias") },
      { filepath: { nested: ":memory:" }, alias: "ok" },
      { filepath: ":memory:", alias: { nested: "ok" } },
    ]) {
      const postAttach = AttachDatabasePostPreprocessSchema.safeParse(badPost);
      expect(postAttach.success).toBe(false);
      if (!postAttach.success) {
        expect(postAttach.error.message).not.toMatch(/received symbol/i);
      }
    }
    for (const badPostDetach of [
      { alias: Symbol("sym_alias") },
      { alias: { nested: "ok" } },
      { alias: "ok", schema: Symbol("sym_schema") },
    ]) {
      const postDetach =
        DetachDatabasePostPreprocessSchema.safeParse(badPostDetach);
      expect(postDetach.success).toBe(false);
      if (!postDetach.success) {
        expect(postDetach.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Quoted whitespace-only path is literal in Direct MCP (fails handler path check) and unwrapped -> rejected in Code Mode
    expect(
      AttachDatabaseValidationSchema.parse({
        filepath: " '   ' ",
        alias: "quoted_ws_path",
      }),
    ).toEqual({ filepath: "'   '", alias: "quoted_ws_path" });
    expect(() =>
      AttachDatabaseCodeModeValidationSchema.parse({
        filepath: " '   ' ",
        alias: "quoted_ws_path",
      }),
    ).toThrow();

    const badDetachInputs: unknown[] = [
      null,
      undefined,
      {},
      "only_string",
      42n,
      () => "only_fn",
      Symbol("sym_top"),
      new Date(),
      new Int32Array([1, 2]),
      new DataView(new ArrayBuffer(8)),
      new CustomBox(),
      inheritedProto,
      makeOwnProtoObject({ alias: "own_proto" }),
      makeOwnNonEnumKey({ alias: "nonenum_proto" }, "__proto__", {
        polluted: true,
      }),
      makeOwnNonEnumKey({ alias: "nonenum_ctor" }, "constructor", "polluted"),
      makeOwnNonEnumKey(
        { alias: "nonenum_prototype" },
        "prototype",
        "polluted",
      ),
      { alias: "enum_ctor", constructor: "polluted" },
      { alias: "enum_prototype", prototype: "polluted" },
      JSON.parse('{"alias":"json_proto","__proto__":{"polluted":true}}'),
      { alias: "sym_key", [Symbol("s")]: 1 },
      { alias: Symbol("sym_val") },
      { alias: () => "fn_val" },
      { alias: 42n },
      cyclicDetachObj,
      { alias: "nested_cyc", schema: cyclicNestedObj },
      cyclicArray,
      cyclicSingleArray,
      cyclicSet,
      new Map<unknown, unknown>([["alias", cyclicNestedObj]]),
      makeDirtyArray(["dirty_arr"]),
      makeDirtySet(["dirty_set"]),
      makeDirtyMap([["alias", "dirty_map"]]),
      makeOwnNonEnumKey(["arr_ctor"], "constructor", "polluted"),
      makeOwnNonEnumKey(new Set(["set_proto"]), "__proto__", {
        polluted: true,
      }),
      makeOwnNonEnumKey(
        new Map([["alias", "map_prototype"]]),
        "prototype",
        "polluted",
      ),
      new Map([
        ["alias", "map_ctor_key"],
        ["constructor", "polluted"],
      ]),
      ["a", "b", "c"],
      [":memory:", "a", new Date()],
      { alias: makeDirtyArray(["a"]) },
      { alias: { nested: "a" } },
      { alias: "ok", schema: { nested: "b" } },
      { alias: ["a", "b"] },
      sparseArray,
      { alias: sparseArray },
      { alias: "" },
      { alias: "123bad" },
      { filepath: ":memory:" },
      { alias: "ok", extraKey: 1 },
    ];

    for (const input of badDetachInputs) {
      const directSchemaRes = DetachDatabaseValidationSchema.safeParse(input);
      expect(directSchemaRes.success).toBe(false);
      if (!directSchemaRes.success) {
        expect(directSchemaRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmSchemaRes =
        DetachDatabaseCodeModeValidationSchema.safeParse(input);
      expect(cmSchemaRes.success).toBe(false);
      if (!cmSchemaRes.success) {
        expect(cmSchemaRes.error.message).not.toMatch(/received symbol/i);
      }
      if (detachToolDef) {
        const directRes = (await detachToolDef.handler(
          input,
          directCtx,
        )) as Record<string, unknown>;
        expect(directRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(directRes["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
        const cmRes = (await detachToolDef.handler(input, cmCtx)) as Record<
          string,
          unknown
        >;
        expect(cmRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP rejects Code-Mode-only containers, positional tuples, quotes, blank canonical overrides, and shared filepath on detach
    const directRejectedCodeModeAttach: unknown[] = [
      new Map([
        ["filepath", "':memory:'"],
        ["schema", ' "map_mem" '],
      ]),
      ["  '   ' ", null, { filePath: ":memory:", alias: "ws_fallback" }],
      {
        filepath: "   ",
        filePath: ":memory:",
        alias: "ws_direct_fallback",
      },
      [":memory:", "pos_1"],
      ["rev_1", ":memory:"],
      { filepath: [":memory:"], alias: "arr_field" },
      { filepath: ":memory:", alias: new Set(["set_field"]) },
      { filepath: ":memory:", alias: '"quoted_alias"' },
      { filepath: ":memory:", alias: "[bracketed_alias]" },
      { filepath: ":memory:", alias: "", schema: "blank_canon" },
      { filepath: ":memory:", alias: '""', schema: "quoted_empty_canon" },
    ];
    for (const input of directRejectedCodeModeAttach) {
      expect(AttachDatabaseValidationSchema.safeParse(input).success).toBe(
        false,
      );
    }

    const directRejectedCodeModeDetach: unknown[] = [
      [":memory:", "[quoted_1]"],
      new Set(["set_detach"]),
      new Map([["alias", "map_detach"]]),
      { alias: ["arr_detach"] },
      { filepath: ":memory:", target: "[quoted_2]" },
      { filepath: ":memory:", alias: "shared_cfg" },
      { alias: '"quoted_detach"' },
      { alias: "[bracketed_detach]" },
      { alias: "", schema: "blank_canon" },
      { alias: "[]", schema: "quoted_empty_canon" },
    ];
    for (const input of directRejectedCodeModeDetach) {
      expect(DetachDatabaseValidationSchema.safeParse(input).success).toBe(
        false,
      );
    }

    // CodeModeValidationSchemas retain container, quote, positional tuple, and blank-canonical heuristics
    expect(
      AttachDatabaseCodeModeValidationSchema.parse(
        new Map([
          ["filepath", "':memory:'"],
          ["schema", ' "map_mem" '],
        ]),
      ),
    ).toEqual({ filepath: ":memory:", alias: "map_mem" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse([
        "  '   ' ",
        null,
        { filePath: ":memory:", alias: "ws_fallback" },
      ]),
    ).toEqual({ filepath: ":memory:", alias: "ws_fallback" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse({
        filepath: "   ",
        filePath: ":memory:",
        alias: "ws_direct_fallback",
      }),
    ).toEqual({ filepath: ":memory:", alias: "ws_direct_fallback" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse([":memory:", "pos_1"]),
    ).toEqual({ filepath: ":memory:", alias: "pos_1" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse(["rev_1", ":memory:"]),
    ).toEqual({ filepath: ":memory:", alias: "rev_1" });
    expect(
      DetachDatabaseCodeModeValidationSchema.parse([":memory:", "[quoted_1]"]),
    ).toEqual({ alias: "quoted_1" });
    expect(
      DetachDatabaseCodeModeValidationSchema.parse({
        filepath: ":memory:",
        target: "[quoted_2]",
      }),
    ).toEqual({ alias: "quoted_2" });
  });

  it("handles happy paths, same-dir & ALLOWED_IO_ROOTS files, and structured errors over MCP InMemoryTransport (Native)", async () => {
    const pair = await createMcpPair(nativeAdapter, "native-part11");
    try {
      // 1. Attach :memory: and "" temp DB
      const memRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "wire_mem" },
        }),
      );
      expect(memRes["success"]).toBe(true);
      expect(memRes["alias"]).toBe("wire_mem");
      expect(memRes["filepath"]).toBe(":memory:");

      const tmpRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: "", alias: "wire_tmp" },
        }),
      );
      expect(tmpRes["success"]).toBe(true);
      expect(tmpRes["filepath"]).toBe("");

      // Duplicate alias -> DATABASE_ALREADY_ATTACHED
      const dupRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "wire_mem" },
        }),
      );
      expect(dupRes["success"]).toBe(false);
      expect(dupRes["code"]).toBe("DATABASE_ALREADY_ATTACHED");
      expect((dupRes["details"] as Record<string, unknown>)["resourceName"]).toBe(
        "wire_mem",
      );

      // Attach external .db file in same directory and query it
      const auxRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: auxDbPath, alias: "wire_aux" },
        }),
      );
      expect(auxRes["success"]).toBe(true);

      const auxRows = await nativeAdapter.executeReadQuery(
        "SELECT label FROM wire_aux.aux_items",
      );
      expect(auxRows.rows).toEqual([{ label: "from-aux" }]);

      // Alias-only + null field & whitespace-trimmed value roundtrip
      const aliasRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: {
            filepath: null,
            filePath: ":memory:",
            schema: "  wire_q  ",
          },
        }),
      );
      expect(aliasRes["success"]).toBe(true);
      expect(aliasRes["alias"]).toBe("wire_q");

      // Detach all attached databases cleanly
      for (const args of [
        { alias: "wire_mem" },
        { database: "wire_tmp" },
        { alias: "wire_aux" },
        { alias: "  wire_q  " },
      ]) {
        const detachRes = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_detach_database",
            arguments: args,
          }),
        );
        expect(detachRes["success"]).toBe(true);
      }

      const dbList = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_pragma_database_list",
          arguments: {},
        }),
      );
      const dbNames = (
        dbList["databases"] as Array<{ name: string }>
      ).map((d) => d.name);
      expect(dbNames).toEqual(["main"]);

      // Structured validation & security/domain error checks (never raw unhandled exceptions)
      const errorCases: Array<{
        tool: "sqlite_attach_database" | "sqlite_detach_database";
        args: Record<string, unknown>;
        expectedCode: string;
      }> = [
        { tool: "sqlite_attach_database", args: {}, expectedCode: "VALIDATION_ERROR" },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "a", unknownProp: true },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "main" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "TEMP" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "123bad" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "   ", alias: "ws_err" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: badCsvPath, alias: "bad_ext" },
          expectedCode: "INVALID_DATABASE_FILE",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: corruptDbPath, alias: "bad_hdr" },
          expectedCode: "INVALID_DATABASE_FILE",
        },
        {
          tool: "sqlite_attach_database",
          args: {
            filepath: path.join(tmpDir, "missing-nonexistent.db"),
            alias: "missing_f",
          },
          expectedCode: "FILE_NOT_FOUND",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: dirAsDbPath, alias: "db_dir_err" },
          expectedCode: "IS_DIRECTORY",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: tmpDir, alias: "dir_err" },
          expectedCode: "SECURITY_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "':memory:'", alias: "quoted_fp_err" },
          expectedCode: "SECURITY_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "''", alias: "quoted_empty_fp_err" },
          expectedCode: "SECURITY_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":MEMORY:", alias: "upper_mem_err" },
          expectedCode: "SECURITY_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: '"quoted_alias"' },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "   ", filePath: ":memory:", alias: "blank_fp" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: '""', schema: "fallback_a" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "../outside.db", alias: "trav_err" },
          expectedCode: "SECURITY_ERROR",
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: "file:memdb1?mode=memory", alias: "uri_err" },
          expectedCode: "SECURITY_ERROR",
        },
        { tool: "sqlite_detach_database", args: {}, expectedCode: "VALIDATION_ERROR" },
        {
          tool: "sqlite_detach_database",
          args: { alias: "main" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "temp" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "123bad" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "[wire_q]" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "[]", schema: "fallback_d" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { filepath: ":memory:", alias: "wire_q" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "x", extraKey: 1 },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "never_attached" },
          expectedCode: "DATABASE_NOT_FOUND",
        },
      ];

      for (const tc of errorCases) {
        const res = parseMcpText(
          await pair.client.callTool({ name: tc.tool, arguments: tc.args }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe(tc.expectedCode);
      }
    } finally {
      await pair.close();
    }

    // Explicit ALLOWED_IO_ROOTS permits rootAllowedDir DB and rejects outside DB
    const rootedPair = await createMcpPair(nativeAdapter, "native-rooted", [
      rootAllowedDir,
    ]);
    try {
      const okRoot = parseMcpText(
        await rootedPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: allowedRootDbPath, alias: "root_ok" },
        }),
      );
      expect(okRoot["success"]).toBe(true);

      const detRoot = parseMcpText(
        await rootedPair.client.callTool({
          name: "sqlite_detach_database",
          arguments: { alias: "root_ok" },
        }),
      );
      expect(detRoot["success"]).toBe(true);

      const blockedOutside = parseMcpText(
        await rootedPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: auxDbPath, alias: "outside_err" },
        }),
      );
      expect(blockedOutside["success"]).toBe(false);
      expect(blockedOutside["code"]).toBe("SECURITY_ERROR");

      // TOO_MANY_ATTACHED_DATABASES enrichment (>10 attached DBs) and clean detach
      for (let i = 1; i <= 10; i += 1) {
        const res = parseMcpText(
          await rootedPair.client.callTool({
            name: "sqlite_attach_database",
            arguments: { filepath: ":memory:", alias: `n_lim_${String(i)}` },
          }),
        );
        expect(res["success"]).toBe(true);
      }
      const tooManyRes = parseMcpText(
        await rootedPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "n_lim_11" },
        }),
      );
      expect(tooManyRes).toMatchObject({
        success: false,
        code: "TOO_MANY_ATTACHED_DATABASES",
        category: "resource",
        recoverable: false,
        details: { resourceType: "database", resourceName: "n_lim_11" },
      });
      for (let i = 1; i <= 10; i += 1) {
        const det = parseMcpText(
          await rootedPair.client.callTool({
            name: "sqlite_detach_database",
            arguments: { alias: `n_lim_${String(i)}` },
          }),
        );
        expect(det["success"]).toBe(true);
      }
    } finally {
      await rootedPair.close();
    }
  });

  it("maintains WASM MCP parity for :memory:/unnamed attach & detach, structured errors, and wasmLimitation on external files", async () => {
    const pair = await createMcpPair(wasmAdapter, "wasm-part11");
    try {
      const memRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "wasm_mem" },
        }),
      );
      expect(memRes["success"]).toBe(true);

      const tmpRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: "", alias: "wasm_tmp" },
        }),
      );
      expect(tmpRes["success"]).toBe(true);
      expect(tmpRes["filepath"]).toBe("");

      const dupRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "wasm_mem" },
        }),
      );
      expect(dupRes).toMatchObject({
        success: false,
        code: "DATABASE_ALREADY_ATTACHED",
        category: "validation",
        recoverable: false,
        details: { resourceType: "database", resourceName: "wasm_mem" },
      });

      const detRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_detach_database",
          arguments: { alias: "wasm_mem" },
        }),
      );
      expect(detRes["success"]).toBe(true);

      const detTmpRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_detach_database",
          arguments: { database: "wasm_tmp" },
        }),
      );
      expect(detTmpRes["success"]).toBe(true);

      const missingDetachRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_detach_database",
          arguments: { alias: "wasm_never_attached" },
        }),
      );
      expect(missingDetachRes).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        category: "resource",
        recoverable: false,
        details: { resourceType: "database", resourceName: "wasm_never_attached" },
      });

      const wasmValidationCases: Array<{
        tool: "sqlite_attach_database" | "sqlite_detach_database";
        args: Record<string, unknown>;
      }> = [
        { tool: "sqlite_attach_database", args: {} },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "main" },
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "TEMP" },
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "123bad" },
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: '"quoted_alias"' },
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: '""', schema: "fallback_a" },
        },
        {
          tool: "sqlite_attach_database",
          args: { filepath: ":memory:", alias: "ok", extraProp: true },
        },
        { tool: "sqlite_detach_database", args: {} },
        { tool: "sqlite_detach_database", args: { alias: "main" } },
        { tool: "sqlite_detach_database", args: { alias: "TEMP" } },
        { tool: "sqlite_detach_database", args: { alias: "[quoted_detach]" } },
        {
          tool: "sqlite_detach_database",
          args: { alias: "[]", schema: "fallback_d" },
        },
        {
          tool: "sqlite_detach_database",
          args: { filepath: ":memory:", alias: "wasm_mem" },
        },
        {
          tool: "sqlite_detach_database",
          args: { alias: "x", extraKey: 1 },
        },
      ];
      for (const tc of wasmValidationCases) {
        const res = parseMcpText(
          await pair.client.callTool({ name: tc.tool, arguments: tc.args }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      const extRes = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: auxDbPath, alias: "wasm_ext" },
        }),
      );
      expect(extRes["success"]).toBe(false);
      expect(extRes["wasmLimitation"]).toBe(true);
      expect(typeof extRes["code"]).toBe("string");

      // Direct MCP does not unquote "':memory:'" or "''" in WASM mode
      const directQuotedMem = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: "':memory:'", alias: "wasm_q_mem" },
        }),
      );
      expect(directQuotedMem["success"]).toBe(false);
      expect(directQuotedMem["wasmLimitation"]).toBe(true);

      // TOO_MANY_ATTACHED_DATABASES parity on WASM
      for (let i = 1; i <= 10; i += 1) {
        const res = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_attach_database",
            arguments: { filepath: ":memory:", alias: `w_lim_${String(i)}` },
          }),
        );
        expect(res["success"]).toBe(true);
      }
      const wasmTooMany = parseMcpText(
        await pair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: ":memory:", alias: "w_lim_11" },
        }),
      );
      expect(wasmTooMany).toMatchObject({
        success: false,
        code: "TOO_MANY_ATTACHED_DATABASES",
        category: "resource",
        recoverable: false,
        details: { resourceType: "database", resourceName: "w_lim_11" },
      });
      for (let i = 1; i <= 10; i += 1) {
        const det = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_detach_database",
            arguments: { alias: `w_lim_${String(i)}` },
          }),
        );
        expect(det["success"]).toBe(true);
      }
    } finally {
      await pair.close();
    }
  });

  it("maintains Code Mode api.admin attachDatabase/attach and detachDatabase/detach parity", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const adminApi = api.admin as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const a1 = (await Reflect.apply(
      adminApi["attachDatabase"] as (...args: unknown[]) => Promise<unknown>,
      adminApi,
      [":memory:", "cm_wire_1"],
    )) as Record<string, unknown>;
    expect(a1["success"]).toBe(true);

    const a2 = (await Reflect.apply(
      adminApi["attach"] as (...args: unknown[]) => Promise<unknown>,
      adminApi,
      ["cm_wire_2", ":memory:"],
    )) as Record<string, unknown>;
    expect(a2["success"]).toBe(true);

    const a3 = (await Reflect.apply(
      adminApi["attachDatabase"] as (...args: unknown[]) => Promise<unknown>,
      adminApi,
      [null, ":memory:", { alias: "cm_wire_3" }],
    )) as Record<string, unknown>;
    expect(a3["success"]).toBe(true);

    const a4 = (await Reflect.apply(
      adminApi["attachDatabase"] as (...args: unknown[]) => Promise<unknown>,
      adminApi,
      [{ filePath: ":memory:", schema: "cm_wire_4" }],
    )) as Record<string, unknown>;
    expect(a4["success"]).toBe(true);

    for (const res of [
      (await Reflect.apply(
        adminApi["detachDatabase"] as (...args: unknown[]) => Promise<unknown>,
        adminApi,
        ["cm_wire_1"],
      )) as Record<string, unknown>,
      (await Reflect.apply(
        adminApi["detach"] as (...args: unknown[]) => Promise<unknown>,
        adminApi,
        [":memory:", "cm_wire_2"],
      )) as Record<string, unknown>,
      (await Reflect.apply(
        adminApi["detachDatabase"] as (...args: unknown[]) => Promise<unknown>,
        adminApi,
        [{ database: "cm_wire_3" }],
      )) as Record<string, unknown>,
      (await Reflect.apply(
        adminApi["detach"] as (...args: unknown[]) => Promise<unknown>,
        adminApi,
        ["cm_wire_4"],
      )) as Record<string, unknown>,
    ]) {
      expect(res["success"]).toBe(true);
    }

    const dbList = (await Reflect.apply(
      adminApi["pragmaDatabaseList"] as (
        ...args: unknown[]
      ) => Promise<unknown>,
      adminApi,
      [],
    )) as {
      databases: Array<{ name: string }>;
    };
    expect(dbList.databases.map((d) => d.name)).toEqual(["main"]);
  });

  it("shields Symbol inputs on registration schemas and rejects conflicting aliases across Direct, Code Mode, and Native+WASM MCP", async () => {
    for (const symRes of [
      AttachDatabaseSchema.safeParse({ filepath: Symbol("bad_fp") }),
      AttachDatabaseSchema.safeParse({ alias: Symbol("bad_alias") }),
      DetachDatabaseSchema.safeParse({ alias: Symbol("bad_alias") }),
    ]) {
      expect(symRes.success).toBe(false);
      if (!symRes.success) {
        expect(
          symRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    // Matching trimmed / Code Mode normalized aliases deduplicate cleanly
    expect(
      AttachDatabaseValidationSchema.parse({
        filepath: "  :memory:  ",
        filePath: ":memory:",
        alias: "  mem_eq  ",
        schema: "mem_eq",
      }),
    ).toEqual({ filepath: ":memory:", alias: "mem_eq" });
    expect(
      DetachDatabaseValidationSchema.parse({
        alias: "  mem_eq  ",
        database: "mem_eq",
      }),
    ).toEqual({ alias: "mem_eq" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse({
        filepath: [":memory:"],
        file_path: "':memory:'",
        alias: new Set(["mem_eq"]),
        db: "[mem_eq]",
      }),
    ).toEqual({ filepath: ":memory:", alias: "mem_eq" });
    expect(
      AttachDatabaseCodeModeValidationSchema.parse({
        filepath: "",
        filePath: "''",
        alias: "tmp_eq",
      }),
    ).toEqual({ filepath: "", alias: "tmp_eq" });
    expect(
      DetachDatabaseCodeModeValidationSchema.parse({
        alias: ["mem_eq"],
        schema: "[mem_eq]",
      }),
    ).toEqual({ alias: "mem_eq" });

    // Direct MCP rejects literal quote differences that Code Mode normalizes cleanly
    expect(
      AttachDatabaseValidationSchema.safeParse({
        filepath: ":memory:",
        filePath: "':memory:'",
        alias: "q_diff",
      }).success,
    ).toBe(false);
    expect(
      AttachDatabaseCodeModeValidationSchema.safeParse({
        filepath: ":memory:",
        filePath: "':memory:'",
        alias: "q_diff",
      }).success,
    ).toBe(true);

    const conflictingAttachInputs: Record<string, unknown>[] = [
      { filepath: ":memory:", filePath: "other.db", alias: "c1" },
      { filePath: ":memory:", path: "other.db", alias: "c2" },
      { filepath: "", filePath: ":memory:", alias: "c3" },
      { filepath: ":memory:", alias: "c4", schema: "c5" },
      { filepath: ":memory:", database: "c4", db: "c5" },
    ];
    const conflictingDetachInputs: Record<string, unknown>[] = [
      { alias: "d1", schema: "d2" },
      { database: "d1", target: "d2" },
    ];

    for (const bad of conflictingAttachInputs) {
      expect(AttachDatabaseValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        AttachDatabaseCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }
    for (const bad of conflictingDetachInputs) {
      expect(DetachDatabaseValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        DetachDatabaseCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
    }
    expect(
      AttachDatabaseCodeModeValidationSchema.safeParse({
        filepath: ":memory:",
        file_path: "other.db",
        alias: "c_snake",
      }).success,
    ).toBe(false);

    // Wire MCP parity on both Native and WASM
    const nativePair = await createMcpPair(nativeAdapter, "conflict-native");
    const wasmPair = await createMcpPair(wasmAdapter, "conflict-wasm");
    try {
      for (const client of [nativePair.client, wasmPair.client]) {
        for (const bad of conflictingAttachInputs) {
          const res = parseMcpText(
            await client.callTool({
              name: "sqlite_attach_database",
              arguments: bad,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }
        for (const bad of conflictingDetachInputs) {
          const res = parseMcpText(
            await client.callTool({
              name: "sqlite_detach_database",
              arguments: bad,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }
      }
    } finally {
      await nativePair.close();
      await wasmPair.close();
    }

    // Code Mode positional + options conflict & matching parity on Native & WASM
    for (const targetAdapter of [nativeAdapter, wasmAdapter]) {
      const api = createSqliteApi(targetAdapter.getToolDefinitions());
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const attachFn = adminApi["attachDatabase"] as (
        ...args: unknown[]
      ) => Promise<Record<string, unknown>>;
      const detachFn = adminApi["detachDatabase"] as (
        ...args: unknown[]
      ) => Promise<Record<string, unknown>>;

      const posConflicts: Array<Promise<Record<string, unknown>>> = [
        attachFn(":memory:", "cm_c1", { alias: "cm_c2" }),
        attachFn(":memory:", "cm_c1", { schema: "cm_c2" }),
        attachFn(":memory:", "cm_c1", { filepath: "other.db" }),
        attachFn(":memory:", "cm_c1", { filePath: "other.db" }),
        attachFn(":memory:", { filepath: "other.db", alias: "cm_c1" }),
        attachFn("cm_c1", { filepath: ":memory:", alias: "cm_c2" }),
        attachFn({ filepath: ":memory:", alias: "cm_c1" }, "cm_c2"),
        attachFn({ filepath: ":memory:", alias: "cm_c1" }, "other.db"),
        detachFn("cm_c1", { alias: "cm_c2" }),
        detachFn("cm_c1", { schema: "cm_c2" }),
        detachFn({ alias: "cm_c1" }, "cm_c2"),
      ];
      for (const promise of posConflicts) {
        const res = await promise;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      const m1 = await attachFn(":memory:", "cm_match_1", {
        filePath: "':memory:'",
        schema: "[cm_match_1]",
      });
      expect(m1["success"]).toBe(true);
      const m2 = await attachFn("cm_match_2", {
        filepath: ":memory:",
        alias: "[cm_match_2]",
      });
      expect(m2["success"]).toBe(true);
      const d1 = await detachFn("cm_match_1", { alias: "[cm_match_1]" });
      expect(d1["success"]).toBe(true);
      const d2 = await detachFn({ alias: "[cm_match_2]" }, "cm_match_2");
      expect(d2["success"]).toBe(true);
    }
  });
});
