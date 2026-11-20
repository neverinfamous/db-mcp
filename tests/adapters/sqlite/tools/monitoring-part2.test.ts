import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MemoryUsageSchema,
  MemoryUsageValidationSchema,
  MemoryUsageCodeModeValidationSchema,
  DatabaseStatsSchema,
  DatabaseStatsValidationSchema,
  DatabaseStatsCodeModeValidationSchema,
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

describe("Monitoring Tools Part 2 (Memory Usage & Database Stats)", () => {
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
    const context = {
      timestamp: new Date(),
      requestId: "test-req-part2",
    };
    const codeModeContext = {
      timestamp: new Date(),
      requestId: "test-req-part2-codemode",
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context));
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
    expect(MemoryUsageSchema).toBeInstanceOf(z.ZodObject);
    expect(DatabaseStatsSchema).toBeInstanceOf(z.ZodObject);
    expect(MemoryUsageSchema._zod.def.type).toBe("object");
    expect(DatabaseStatsSchema._zod.def.type).toBe("object");

    const memoryUsageJsonSchema = z.toJSONSchema(MemoryUsageSchema, {
      io: "input",
    });
    expect(memoryUsageJsonSchema.type).toBe("object");
    expect(memoryUsageJsonSchema.required).toBeUndefined();
    expect(memoryUsageJsonSchema.additionalProperties).toBe(false);
    expect(collectSchemaKeys(memoryUsageJsonSchema, "default")).toEqual([]);
    expect(
      memoryUsageJsonSchema.properties !== undefined &&
        Object.keys(memoryUsageJsonSchema.properties),
    ).toEqual(["database"]);

    const databaseStatsJsonSchema = z.toJSONSchema(DatabaseStatsSchema, {
      io: "input",
    });
    expect(databaseStatsJsonSchema.type).toBe("object");
    expect(databaseStatsJsonSchema.required).toBeUndefined();
    expect(databaseStatsJsonSchema.additionalProperties).toBe(false);
    expect(collectSchemaKeys(databaseStatsJsonSchema, "default")).toEqual([]);
    expect(
      databaseStatsJsonSchema.properties !== undefined &&
        Object.keys(databaseStatsJsonSchema.properties),
    ).toEqual(["database"]);

    const preParsedMem = MemoryUsageSchema.parse({ database: "  main  " });
    expect(preParsedMem).toEqual({ database: "main" });
    expect(MemoryUsageValidationSchema.parse(preParsedMem)).toEqual({
      database: "main",
    });
    expect(MemoryUsageValidationSchema.parse(undefined)).toEqual({});
    expect(
      MemoryUsageCodeModeValidationSchema.parse({ schema: "main" }),
    ).toEqual({ database: "main" });

    const preParsedStats = DatabaseStatsSchema.parse({ database: "  main  " });
    expect(preParsedStats).toEqual({ database: "main" });
    expect(DatabaseStatsValidationSchema.parse(preParsedStats)).toEqual({
      database: "main",
    });
    expect(DatabaseStatsValidationSchema.parse(undefined)).toEqual({});
    expect(
      DatabaseStatsCodeModeValidationSchema.parse({ schema: "main" }),
    ).toEqual({ database: "main" });
  });

  it("should gate null/Map/Set/Array/alias heuristics behind isCodeMode and reject dirty containers without leaking received symbol", async () => {
    const dirtyArr = Object.assign([{ database: "main" }], { extra: 1 });
    const dirtySet = Object.assign(new Set(["main"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["database", "main"]]), {
      extra: 1,
    });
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

    const invalidDirectVariants: unknown[] = [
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
    ];

    for (const toolName of [
      "sqlite_memory_usage",
      "sqlite_database_stats",
    ] as const) {
      for (const invalidDirect of invalidDirectVariants) {
        const res = (await tools.get(toolName)?.(invalidDirect)) as Record<
          string,
          unknown
        >;
        expect(
          res["success"],
          `${toolName}: ${Object.prototype.toString.call(invalidDirect)}`,
        ).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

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
        const res = (await codeModeTools.get(toolName)?.(
          validCodeMode,
        )) as Record<string, unknown>;
        expect(
          res["success"],
          `${toolName} cm: ${Object.prototype.toString.call(validCodeMode)}`,
        ).toBe(true);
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
        const res = (await codeModeTools.get(toolName)?.(
          invalidCodeMode,
        )) as Record<string, unknown>;
        expect(
          res["success"],
          `${toolName} cm invalid: ${Object.prototype.toString.call(invalidCodeMode)}`,
        ).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }

    const api = createSqliteApi(adapter.getToolDefinitions());
    const bindings = api.createSandboxBindings();
    const mon = bindings["monitoring"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const memApiRes = (await mon["memoryUsage"]?.("temp")) as {
      success: boolean;
      pageSize?: number;
    };
    expect(memApiRes.success).toBe(true);
    expect(memApiRes.pageSize).toBeGreaterThan(0);

    const memAliasRes = (await mon["memUsage"]?.("main")) as {
      success: boolean;
      pageSize?: number;
    };
    expect(memAliasRes.success).toBe(true);
    expect(memAliasRes.pageSize).toBeGreaterThan(0);

    const statsApiRes = (await mon["databaseStats"]?.("temp")) as {
      success: boolean;
      stats?: { version: string };
    };
    expect(statsApiRes.success).toBe(true);
    expect(typeof statsApiRes.stats?.version).toBe("string");

    const statsAliasRes = (await mon["dbStats"]?.("main")) as {
      success: boolean;
      stats?: { version: string };
    };
    expect(statsAliasRes.success).toBe(true);
    expect(typeof statsAliasRes.stats?.version).toBe("string");
  });

  it("should return DB_NOT_CONNECTED when disconnected", async () => {
    await adapter.disconnect();

    const memDisconnected = (await tools.get("sqlite_memory_usage")?.(
      {},
    )) as Record<string, unknown>;
    expect(memDisconnected["success"]).toBe(false);
    expect(memDisconnected["code"]).toBe("DB_NOT_CONNECTED");
    expect(memDisconnected["category"]).toBe("connection");

    const statsDisconnected = (await tools.get("sqlite_database_stats")?.(
      {},
    )) as Record<string, unknown>;
    expect(statsDisconnected["success"]).toBe(false);
    expect(statsDisconnected["code"]).toBe("DB_NOT_CONNECTED");
    expect(statsDisconnected["category"]).toBe("connection");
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
          const memTool = listed.tools.find(
            (t) => t.name === "sqlite_memory_usage",
          );
          const statsTool = listed.tools.find(
            (t) => t.name === "sqlite_database_stats",
          );

          expect(memTool?.inputSchema.additionalProperties).toBe(false);
          expect(statsTool?.inputSchema.additionalProperties).toBe(false);

          const memProps = memTool?.inputSchema.properties;
          expect(memProps).toBeDefined();
          expect(memProps !== undefined ? Object.keys(memProps) : []).toEqual([
            "database",
          ]);

          const statsProps = statsTool?.inputSchema.properties;
          expect(statsProps).toBeDefined();
          expect(
            statsProps !== undefined ? Object.keys(statsProps) : [],
          ).toEqual(["database"]);

          for (const validArgs of [
            {},
            { database: "main" },
            { database: "  temp  " },
            { database: '"main"' },
            { database: "[main]" },
            { database: "MAIN" },
          ]) {
            const mcpMemRes = await client.callTool({
              name: "sqlite_memory_usage",
              arguments: validArgs,
            });
            expect(mcpMemRes.isError).toBeUndefined();
            const memPayload = extractToolPayload(mcpMemRes);
            expect(memPayload["success"]).toBe(true);
            expect(typeof memPayload["pageSize"]).toBe("number");

            const mcpStatsRes = await client.callTool({
              name: "sqlite_database_stats",
              arguments: validArgs,
            });
            expect(mcpStatsRes.isError).toBeUndefined();
            const statsPayload = extractToolPayload(mcpStatsRes);
            expect(statsPayload["success"]).toBe(true);
            expect(isRecord(statsPayload["stats"])).toBe(true);
          }

          for (const toolName of [
            "sqlite_memory_usage",
            "sqlite_database_stats",
          ] as const) {
            for (const invalidArgs of [
              { extra: true },
              { schema: "main" },
              { database: null },
              { database: 123 },
              { database: "" },
              { database: "   " },
              { database: "a".repeat(101) },
            ]) {
              const errRes = await client.callTool({
                name: toolName,
                arguments: invalidArgs,
              });
              expect(errRes.isError).toBe(true);
              expect(extractToolPayload(errRes)).toMatchObject({
                success: false,
                code: "VALIDATION_ERROR",
                category: "validation",
              });
            }

            for (const missingDb of ["nonexistent_db", "a".repeat(100)]) {
              const notFoundRes = await client.callTool({
                name: toolName,
                arguments: { database: missingDb },
              });
              expect(extractToolPayload(notFoundRes)).toMatchObject({
                success: false,
                code: "DATABASE_NOT_FOUND",
                category: "resource",
                details: {
                  resourceType: "database",
                  resourceName: missingDb,
                },
              });
            }

            for (const badIdent of ["main.sub", '""', "main\x00"]) {
              const invalidIdentRes = await client.callTool({
                name: toolName,
                arguments: { database: badIdent },
              });
              expect(extractToolPayload(invalidIdentRes)).toMatchObject({
                success: false,
                code: "INVALID_IDENTIFIER",
                category: "validation",
              });
            }
          }
        } finally {
          await client.close();
          await mcpServer.close();
          await cleanup();
        }
      });
    },
  );

  it("should accurately compute file-backed vs memory-backed memory usage and database stats across attached databases", async () => {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "db-mcp-mon-part2-"),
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
      const ctx = { timestamp: new Date(), requestId: "mon-part2-file-test" };
      for (const tool of fileAdapter.getToolDefinitions()) {
        fileTools.set(tool.name, (params) => tool.handler(params, ctx));
      }

      await fileAdapter.rawQuery("PRAGMA journal_mode = WAL");
      await fileAdapter.executeQuery(
        "CREATE TABLE records (id INTEGER PRIMARY KEY, body TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO records (body) VALUES ('row-1'), ('row-2'), ('row-3')",
      );

      // Positive cache_size (in pages): 2 pages -> cacheSizeBytes = 2 * pageSize
      await fileAdapter.rawQuery("PRAGMA main.cache_size = 2");
      const mainMemSmallCache = (await fileTools.get("sqlite_memory_usage")?.({
        database: "main",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        cacheSizeBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(mainMemSmallCache.success).toBe(true);
      expect(mainMemSmallCache.pageSize).toBeGreaterThan(0);
      expect(mainMemSmallCache.pageCount).toBeGreaterThanOrEqual(2);
      expect(mainMemSmallCache.cacheSizeBytes).toBe(
        2 * (mainMemSmallCache.pageSize ?? 0),
      );
      expect(mainMemSmallCache.estimatedMemoryBytes).toBe(
        Math.min(
          (mainMemSmallCache.pageCount ?? 0) *
            (mainMemSmallCache.pageSize ?? 0),
          mainMemSmallCache.cacheSizeBytes ?? 0,
        ),
      );

      const mainStats = (await fileTools.get("sqlite_database_stats")?.({
        database: "main",
      })) as {
        success: boolean;
        stats?: {
          version: string;
          dbSizeBytes: number;
          journalMode: string;
          compileOptions: string[];
        };
      };
      expect(mainStats.success).toBe(true);
      expect(mainStats.stats?.journalMode.toLowerCase()).toBe("wal");
      expect(mainStats.stats?.dbSizeBytes).toBe(
        (mainMemSmallCache.pageCount ?? 0) * (mainMemSmallCache.pageSize ?? 0),
      );
      expect(mainStats.stats?.compileOptions.length).toBeGreaterThan(0);

      // Attach a second file-backed database with negative cache_size (in KiB)
      const escapedAttached = attachedDbPath.replace(/'/g, "''");
      await fileAdapter.rawQuery(
        `ATTACH DATABASE '${escapedAttached}' AS attached_metrics`,
      );
      await fileAdapter.rawQuery("PRAGMA attached_metrics.journal_mode = DELETE");
      await fileAdapter.rawQuery("PRAGMA attached_metrics.cache_size = -64");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_metrics.events (id INTEGER PRIMARY KEY, label TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_metrics.events (label) VALUES ('ev-1')",
      );

      const attachedMem = (await fileTools.get("sqlite_memory_usage")?.({
        database: "attached_metrics",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        cacheSizeBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(attachedMem.success).toBe(true);
      expect(attachedMem.cacheSizeBytes).toBe(64 * 1024);
      expect(attachedMem.estimatedMemoryBytes).toBe(
        (attachedMem.pageCount ?? 0) * (attachedMem.pageSize ?? 0),
      );

      const attachedStats = (await fileTools.get("sqlite_database_stats")?.({
        database: "attached_metrics",
      })) as {
        success: boolean;
        stats?: {
          version: string;
          dbSizeBytes: number;
          journalMode: string;
          compileOptions: string[];
        };
      };
      expect(attachedStats.success).toBe(true);
      expect(attachedStats.stats?.journalMode.toLowerCase()).toBe("delete");
      expect(attachedStats.stats?.dbSizeBytes).toBe(
        (attachedMem.pageCount ?? 0) * (attachedMem.pageSize ?? 0),
      );

      // Populate temp database and attach an in-memory database to verify memory-backed estimation
      await fileAdapter.executeQuery(
        "CREATE TEMP TABLE temp_metrics (id INTEGER PRIMARY KEY, val TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO temp_metrics (val) VALUES ('tmp-1'), ('tmp-2')",
      );
      const populatedTempMem = (await fileTools.get("sqlite_memory_usage")?.({
        database: "temp",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(populatedTempMem.success).toBe(true);
      expect(populatedTempMem.pageCount).toBeGreaterThan(0);
      expect(populatedTempMem.estimatedMemoryBytes).toBe(
        (populatedTempMem.pageCount ?? 0) * (populatedTempMem.pageSize ?? 0),
      );

      await fileAdapter.rawQuery("ATTACH DATABASE ':memory:' AS attached_mem");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_mem.items (id INTEGER PRIMARY KEY, label TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_mem.items (label) VALUES ('mem-1')",
      );
      const attachedInMemory = (await fileTools.get("sqlite_memory_usage")?.({
        database: "attached_mem",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(attachedInMemory.success).toBe(true);
      expect(attachedInMemory.pageCount).toBeGreaterThan(0);
      expect(attachedInMemory.estimatedMemoryBytes).toBe(
        (attachedInMemory.pageCount ?? 0) * (attachedInMemory.pageSize ?? 0),
      );

      const attachedInMemoryStats = (await fileTools.get(
        "sqlite_database_stats",
      )?.({
        database: "attached_mem",
      })) as {
        success: boolean;
        stats?: { dbSizeBytes: number; journalMode: string };
      };
      expect(attachedInMemoryStats.success).toBe(true);
      expect(attachedInMemoryStats.stats?.journalMode.toLowerCase()).toBe(
        "memory",
      );
      expect(attachedInMemoryStats.stats?.dbSizeBytes).toBe(
        (attachedInMemory.pageCount ?? 0) * (attachedInMemory.pageSize ?? 0),
      );
    } finally {
      await fileAdapter.disconnect();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
