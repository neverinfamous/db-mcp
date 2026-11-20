import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ActiveLocksSchema,
  ActiveLocksValidationSchema,
  ActiveLocksCodeModeValidationSchema,
  WalSizeSchema,
  WalSizeValidationSchema,
  WalSizeCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/monitoring.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

type BackendKind = "native" | "wasm";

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

function collectSchemaKeys(node: unknown, targetKey: string): unknown[] {
  const matches: unknown[] = [];
  if (Array.isArray(node)) {
    for (const item of node) {
      matches.push(...collectSchemaKeys(item, targetKey));
    }
    return matches;
  }
  if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k === targetKey) {
        matches.push(v);
      }
      matches.push(...collectSchemaKeys(v, targetKey));
    }
  }
  return matches;
}

async function createBackendAdapter(
  backend: BackendKind,
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      if (adapter.isConnected()) {
        await adapter.disconnect();
      }
    },
  };
}

describe("Monitoring Tools Part 1 (Active Locks & WAL Size)", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const directContext = {
      timestamp: new Date(),
      requestId: "test-req-part1",
    };
    const codeModeContext = {
      timestamp: new Date(),
      requestId: "test-req-part1-codemode",
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, directContext));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext),
      );
    }
  });

  afterEach(async () => {
    clearToolScopes();
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
  });

  it("should preserve Dual-Schema invariants and registration->validation idempotency", () => {
    expect(ActiveLocksSchema).toBeInstanceOf(z.ZodObject);
    expect(WalSizeSchema).toBeInstanceOf(z.ZodObject);
    expect(ActiveLocksSchema._zod.def.type).toBe("object");
    expect(WalSizeSchema._zod.def.type).toBe("object");

    const activeLocksJsonSchema = z.toJSONSchema(ActiveLocksSchema, {
      io: "input",
    });
    expect(activeLocksJsonSchema.type).toBe("object");
    expect(activeLocksJsonSchema.additionalProperties).toBe(false);
    expect(collectSchemaKeys(activeLocksJsonSchema, "default")).toEqual([]);

    const walSizeJsonSchema = z.toJSONSchema(WalSizeSchema, {
      io: "input",
    });
    expect(walSizeJsonSchema.type).toBe("object");
    expect(walSizeJsonSchema.required).toBeUndefined();
    expect(walSizeJsonSchema.additionalProperties).toBe(false);
    expect(collectSchemaKeys(walSizeJsonSchema, "default")).toEqual([]);
    expect(
      walSizeJsonSchema.properties !== undefined &&
        Object.keys(walSizeJsonSchema.properties),
    ).toEqual(["database"]);

    const preParsedLocks = ActiveLocksSchema.parse({});
    expect(ActiveLocksValidationSchema.parse(preParsedLocks)).toEqual({});
    expect(ActiveLocksValidationSchema.parse(undefined)).toEqual({});
    expect(ActiveLocksCodeModeValidationSchema.parse(null)).toEqual({});

    const preParsedWal = WalSizeSchema.parse({ database: "  main  " });
    expect(preParsedWal).toEqual({ database: "main" });
    expect(WalSizeValidationSchema.parse(preParsedWal)).toEqual({
      database: "main",
    });
    expect(WalSizeValidationSchema.parse(undefined)).toEqual({});
    expect(WalSizeCodeModeValidationSchema.parse({ schema: "main" })).toEqual({
      database: "main",
    });
  });

  it("should gate null/Map/Set/Array/alias heuristics behind isCodeMode and reject dirty containers", async () => {
    const dirtyArr = Object.assign([{ database: "main" }], { extra: 1 });
    const dirtyEmptyArr = Object.assign([], { extra: 1 });
    const dirtySet = Object.assign(new Set(["main"]), { extra: 1 });
    const dirtyEmptySet = Object.assign(new Set(), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["database", "main"]]), {
      extra: 1,
    });
    const dirtyEmptyMap = Object.assign(new Map(), { extra: 1 });
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const ctorObj = JSON.parse('{"constructor":{"polluted":true}}') as unknown;
    const prototypeObj = JSON.parse(
      '{"prototype":{"polluted":true}}',
    ) as unknown;
    const nonEnumCtor = Object.defineProperty({}, "constructor", {
      value: { polluted: true },
    });
    const nonEnumProto = Object.defineProperty({}, "prototype", { value: 1 });
    const nonEnumDbCtor = Object.defineProperty(
      { database: "main" },
      "constructor",
      { value: 1 },
    );
    const nonEnumArrCtor = Object.defineProperty(["main"], "constructor", {
      value: 1,
    });
    const nonEnumSetProto = Object.defineProperty(
      new Set(["main"]),
      "prototype",
      { value: 1 },
    );
    const nonEnumMapCtor = Object.defineProperty(
      new Map([["database", "main"]]),
      "constructor",
      { value: 1 },
    );
    const symObj: Record<string | symbol, unknown> = { [Symbol("secret")]: 1 };
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("database", cyclicMap);
    const fakeMapProto: Record<PropertyKey, unknown> = {
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["database", "main"];
      },
    };
    const spoofedMap = Object.create(fakeMapProto) as unknown;
    const fakeSetProto: Record<PropertyKey, unknown> = {
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield { database: "main" };
      },
    };
    const spoofedSet = Object.create(fakeSetProto) as unknown;
    const sharedSchema = { schema: "main" };

    // sqlite_active_locks Direct MCP rejects null, containers, non-plain prototypes, Symbols, cycles, and forbidden own keys without leaking "received symbol"
    for (const invalidDirect of [
      null,
      123,
      true,
      "main",
      Symbol("top"),
      [],
      new Set(),
      new Map(),
      [{}],
      [null],
      { database: "main" },
      { extra: true },
      { extra: Symbol("x") },
      Object.create({ extra: 1 }),
      new Date(),
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new WeakMap(),
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      nonEnumCtor,
      nonEnumProto,
      cyclicObj,
      dirtyEmptyArr,
      dirtyEmptySet,
      dirtyEmptyMap,
    ]) {
      const res = (await tools.get("sqlite_active_locks")?.(
        invalidDirect,
      )) as Record<string, unknown>;
      expect(res["success"], Object.prototype.toString.call(invalidDirect)).toBe(
        false,
      );
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // sqlite_active_locks Code Mode accepts null/Map/Set/Array zero-arg variants while rejecting dirty inputs
    for (const validCodeMode of [
      undefined,
      null,
      {},
      Object.create(null) as unknown,
      new Map(),
      new Set(),
      [],
      [{}],
      [null],
      [new Map()],
      new Set([{}]),
    ]) {
      const res = (await codeModeTools.get("sqlite_active_locks")?.(
        validCodeMode,
      )) as { success: boolean; locks?: unknown[] };
      expect(res.success).toBe(true);
      expect(Array.isArray(res.locks)).toBe(true);
    }

    for (const invalidCodeMode of [
      "main",
      123,
      Symbol("top"),
      [{}, {}],
      { database: "main" },
      new Map([["database", "main"]]),
      dirtyEmptyArr,
      dirtyEmptySet,
      dirtyEmptyMap,
      Object.create({ extra: 1 }),
      new Date(),
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new WeakMap(),
      spoofedMap,
      spoofedSet,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      nonEnumCtor,
      nonEnumProto,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      new Map([["__proto__", { polluted: true }]]),
      new Map([["constructor", { polluted: true }]]),
      new Map([["prototype", { polluted: true }]]),
      [Object.create({ extra: 1 })],
      [new Date()],
    ]) {
      const res = (await codeModeTools.get("sqlite_active_locks")?.(
        invalidCodeMode,
      )) as Record<string, unknown>;
      expect(
        res["success"],
        Object.prototype.toString.call(invalidCodeMode),
      ).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // sqlite_wal_size Direct MCP rejects null, containers, aliases, non-plain prototypes, Symbols, cycles, blank canonical overrides, and forbidden own keys
    for (const invalidDirect of [
      null,
      123,
      true,
      "main",
      Symbol("top"),
      [],
      new Set(),
      new Map([["database", "main"]]),
      [{ database: "main" }],
      new Set([{ database: "main" }]),
      { database: null },
      { database: 123 },
      { database: "" },
      { database: "   " },
      { database: "", schema: "main" },
      { database: "main", schema: "" },
      { database: ["main"] },
      { database: { schema: "main" } },
      { database: Symbol("x") },
      { database: new WeakSet() },
      { database: cyclicObj },
      { extra: Symbol("x") },
      { schema: "main" },
      { alias: "main" },
      { db: "main" },
      { name: "main" },
      { target: "main" },
      { databaseName: "main" },
      { database_name: "main" },
      { dbName: "main" },
      { db_name: "main" },
      { schemaName: "main" },
      { schema_name: "main" },
      { unknownKey: "main" },
      Object.create({ database: "main" }),
      new Date(),
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new WeakMap(),
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      nonEnumCtor,
      nonEnumProto,
      nonEnumDbCtor,
      cyclicObj,
      dirtyArr,
      dirtySet,
      dirtyMap,
    ]) {
      const res = (await tools.get("sqlite_wal_size")?.(
        invalidDirect,
      )) as Record<string, unknown>;
      expect(res["success"], Object.prototype.toString.call(invalidDirect)).toBe(
        false,
      );
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // sqlite_wal_size Code Mode preserves container/alias/null ergonomics while rejecting dirty/invalid lists
    for (const validCodeMode of [
      undefined,
      null,
      {},
      Object.assign(Object.create(null) as Record<string, unknown>, {
        database: "main",
      }),
      { schema: "main" },
      new Map([["db", "temp"]]),
      ["main"],
      new Set(["temp"]),
      [{ database: "" }, { schema: "temp" }],
      [sharedSchema, sharedSchema],
      [null, "main"],
      { database: "", schema: "main" },
    ]) {
      const res = (await codeModeTools.get("sqlite_wal_size")?.(
        validCodeMode,
      )) as { success: boolean; walSizeBytes?: number };
      expect(res.success).toBe(true);
      expect(typeof res.walSizeBytes).toBe("number");
    }

    for (const invalidCodeMode of [
      123,
      true,
      Symbol("top"),
      [123, 456],
      ["main", 123],
      { database: "" },
      { database: "   " },
      { database: [123, 456] },
      { database: Symbol("x") },
      { database: new WeakSet() },
      { unknownKey: "main" },
      [{}, { toString: "main" }],
      [{ database: "main" }, { valueOf: "x" }],
      dirtyArr,
      dirtySet,
      dirtyMap,
      nonEnumArrCtor,
      nonEnumSetProto,
      nonEnumMapCtor,
      Object.create({ database: "main" }),
      new Date(),
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new WeakMap(),
      spoofedMap,
      spoofedSet,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
      nonEnumCtor,
      nonEnumProto,
      nonEnumDbCtor,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      { database: cyclicObj },
      new Map([["__proto__", "main"]]),
      new Map([["constructor", "main"]]),
      new Map([["prototype", "main"]]),
    ]) {
      const res = (await codeModeTools.get("sqlite_wal_size")?.(
        invalidCodeMode,
      )) as Record<string, unknown>;
      expect(
        res["success"],
        Object.prototype.toString.call(invalidCodeMode),
      ).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Code Mode API bindings sanity check
    const api = createSqliteApi(adapter.getToolDefinitions());
    const bindings = api.createSandboxBindings();
    const mon = bindings["monitoring"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const locksApiRes = (await mon["activeLocks"]?.()) as {
      success: boolean;
      locks?: unknown[];
    };
    expect(locksApiRes.success).toBe(true);
    expect(Array.isArray(locksApiRes.locks)).toBe(true);

    const walApiRes = (await mon["walSize"]?.("temp")) as {
      success: boolean;
      walSizeBytes?: number;
    };
    expect(walApiRes.success).toBe(true);
    expect(walApiRes.walSizeBytes).toBe(0);
  });

  it("should map PRAGMA lock_status rows cleanly and return DB_NOT_CONNECTED when disconnected", async () => {
    const spy = vi
      .spyOn(adapter, "executeReadQuery")
      .mockResolvedValueOnce({
        rows: [
          { database: "main", status: "shared" },
          { database: "temp", status: "unlocked" },
        ],
        rowCount: 2,
      });

    try {
      const res = (await tools.get("sqlite_active_locks")?.({})) as Record<
        string,
        unknown
      >;
      expect(res["success"]).toBe(true);
      expect(res["locks"]).toEqual([
        { database: "main", status: "shared" },
        { database: "temp", status: "unlocked" },
      ]);
      expect("message" in res).toBe(false);
    } finally {
      spy.mockRestore();
    }

    await adapter.disconnect();

    const locksDisconnected = (await tools.get("sqlite_active_locks")?.(
      {},
    )) as Record<string, unknown>;
    expect(locksDisconnected["success"]).toBe(false);
    expect(locksDisconnected["code"]).toBe("DB_NOT_CONNECTED");
    expect(locksDisconnected["category"]).toBe("connection");

    const walDisconnected = (await tools.get("sqlite_wal_size")?.(
      {},
    )) as Record<string, unknown>;
    expect(walDisconnected["success"]).toBe(false);
    expect(walDisconnected["code"]).toBe("DB_NOT_CONNECTED");
    expect(walDisconnected["category"]).toBe("connection");
  });

  it("should report exact WAL file byte size on file-backed and attached WAL databases", async () => {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "db-mcp-wal-test-"),
    );
    const mainDbPath = path.join(tmpDir, "main.db");
    const attachedDbPath = path.join(tmpDir, "attached.db");
    const fileAdapter = createTestAdapter();

    try {
      await fileAdapter.connect({
        type: "sqlite",
        connectionString: mainDbPath,
      });

      const fileTools = new Map<string, (params: unknown) => Promise<unknown>>();
      const ctx = { timestamp: new Date(), requestId: "wal-file-test" };
      for (const tool of fileAdapter.getToolDefinitions()) {
        fileTools.set(tool.name, (params) => tool.handler(params, ctx));
      }

      // Switch to DELETE mode first to verify non-WAL file-backed DB returns 0 bytes
      await fileAdapter.rawQuery("PRAGMA journal_mode = DELETE");
      await fileAdapter.executeQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, payload TEXT) STRICT",
      );
      const deleteModeRes = (await fileTools.get("sqlite_wal_size")?.({})) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(deleteModeRes.success).toBe(true);
      expect(deleteModeRes.walSizeBytes).toBe(0);

      // Enable WAL mode and write rows so main.db-wal is populated on disk
      await fileAdapter.rawQuery("PRAGMA journal_mode = WAL");
      await fileAdapter.executeQuery(
        "INSERT INTO items (payload) VALUES ('alpha'), ('beta'), ('gamma')",
      );

      const expectedMainWalSize = fs.statSync(`${mainDbPath}-wal`).size;
      expect(expectedMainWalSize).toBeGreaterThan(0);

      const walModeRes = (await fileTools.get("sqlite_wal_size")?.({
        database: "main",
      })) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(walModeRes.success).toBe(true);
      expect(walModeRes.walSizeBytes).toBe(expectedMainWalSize);

      // Attach a second database, enable WAL on it, and verify attached WAL size
      const escapedAttached = attachedDbPath.replace(/'/g, "''");
      await fileAdapter.rawQuery(
        `ATTACH DATABASE '${escapedAttached}' AS attached_wal`,
      );
      await fileAdapter.rawQuery("PRAGMA attached_wal.journal_mode = WAL");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_wal.logs (id INTEGER PRIMARY KEY, entry TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_wal.logs (entry) VALUES ('attached-entry-1')",
      );

      const expectedAttachedWalSize = fs.statSync(`${attachedDbPath}-wal`).size;
      expect(expectedAttachedWalSize).toBeGreaterThan(0);

      const attachedWalRes = (await fileTools.get("sqlite_wal_size")?.({
        database: "attached_wal",
      })) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(attachedWalRes.success).toBe(true);
      expect(attachedWalRes.walSizeBytes).toBe(expectedAttachedWalSize);
    } finally {
      await fileAdapter.disconnect();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });

  describe.each<BackendKind>(["native", "wasm"])(
    "E2E McpServer + InMemoryTransport (%s)",
    (backend) => {
      it("should expose MCP JSON Schema and handle happy paths, boundary cases, and structured errors", async () => {
        const { adapter: backendAdapter, cleanup } =
          await createBackendAdapter(backend);
        const mcpServer = new McpServer({
          name: `test-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(mcpServer);
        backendAdapter.registerTools(mcpServer, {
          raw: "monitoring,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["monitoring"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });

        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test-client", version: "1.0.0" });
        await mcpServer.connect(serverTransport);
        await client.connect(clientTransport);

        try {
          const listed = await client.listTools();
          const activeLocksTool = listed.tools.find(
            (t) => t.name === "sqlite_active_locks",
          );
          const walSizeTool = listed.tools.find(
            (t) => t.name === "sqlite_wal_size",
          );

          expect(activeLocksTool?.inputSchema.additionalProperties).toBe(false);
          expect(walSizeTool?.inputSchema.additionalProperties).toBe(false);

          const walProps = walSizeTool?.inputSchema.properties;
          expect(walProps).toBeDefined();
          expect(walProps !== undefined ? Object.keys(walProps) : []).toEqual([
            "database",
          ]);

          const mcpLocksRes = await client.callTool({
            name: "sqlite_active_locks",
            arguments: {},
          });
          expect(mcpLocksRes.isError).toBeUndefined();
          expect(extractToolPayload(mcpLocksRes)).toMatchObject({
            success: true,
            locks: [],
          });

          for (const invalidLockArgs of [
            { extra: true },
            { constructor: true },
            { prototype: true },
          ]) {
            const mcpLocksErr = await client.callTool({
              name: "sqlite_active_locks",
              arguments: invalidLockArgs,
            });
            expect(mcpLocksErr.isError).toBe(true);
            const errPayload = extractToolPayload(mcpLocksErr);
            expect(errPayload).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
              category: "validation",
            });
            expect(String(errPayload["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
          }

          for (const validArgs of [
            {},
            { database: "main" },
            { database: "  temp  " },
            { database: '"main"' },
            { database: "[main]" },
            { database: "MAIN" },
          ]) {
            const mcpWalRes = await client.callTool({
              name: "sqlite_wal_size",
              arguments: validArgs,
            });
            expect(mcpWalRes.isError).toBeUndefined();
            expect(extractToolPayload(mcpWalRes)).toMatchObject({
              success: true,
              walSizeBytes: 0,
            });
          }

          for (const invalidArgs of [
            { extra: true },
            { schema: "main" },
            { constructor: "main" },
            { prototype: "main" },
            { database: null },
            { database: 123 },
            { database: "" },
            { database: "   " },
            { database: "a".repeat(101) },
          ]) {
            const mcpWalErr = await client.callTool({
              name: "sqlite_wal_size",
              arguments: invalidArgs,
            });
            expect(mcpWalErr.isError).toBe(true);
            const errPayload = extractToolPayload(mcpWalErr);
            expect(errPayload).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
              category: "validation",
            });
            expect(String(errPayload["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
          }

          for (const missingDb of ["nonexistent_db", "a".repeat(100)]) {
            const mcpWalNotFound = await client.callTool({
              name: "sqlite_wal_size",
              arguments: { database: missingDb },
            });
            expect(extractToolPayload(mcpWalNotFound)).toMatchObject({
              success: false,
              code: "DATABASE_NOT_FOUND",
              category: "resource",
            });
          }

          for (const badIdent of ["main.sub", '""', "main\x00"]) {
            const mcpWalInvalidIdent = await client.callTool({
              name: "sqlite_wal_size",
              arguments: { database: badIdent },
            });
            expect(extractToolPayload(mcpWalInvalidIdent)).toMatchObject({
              success: false,
              code: "INVALID_IDENTIFIER",
              category: "validation",
            });
          }
        } finally {
          await client.close();
          await mcpServer.close();
          await cleanup();
        }
      });
    },
  );
});
