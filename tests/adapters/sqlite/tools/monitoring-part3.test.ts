import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PragmaCompileOptionsSchema,
  PragmaCompileOptionsValidationSchema,
  PragmaCompileOptionsCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/monitoring.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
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

describe("Monitoring Tools Part 3 (Pragma Compile Options)", () => {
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
      requestId: "test-req-part3",
    };
    const codeModeContext = {
      timestamp: new Date(),
      requestId: "test-req-part3-codemode",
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
    expect(PragmaCompileOptionsSchema).toBeInstanceOf(z.ZodObject);
    expect(PragmaCompileOptionsSchema._zod.def.type).toBe("object");

    const compileOptionsJsonSchema = z.toJSONSchema(
      PragmaCompileOptionsSchema,
      {
        io: "input",
      },
    );
    expect(compileOptionsJsonSchema.type).toBe("object");
    expect(compileOptionsJsonSchema.required).toBeUndefined();
    expect(compileOptionsJsonSchema.additionalProperties).toBe(false);
    expect(collectSchemaKeys(compileOptionsJsonSchema, "default")).toEqual([]);
    expect(
      compileOptionsJsonSchema.properties !== undefined &&
        Object.keys(compileOptionsJsonSchema.properties),
    ).toEqual(["filter"]);

    const preParsedEmpty = PragmaCompileOptionsSchema.parse({});
    expect(PragmaCompileOptionsValidationSchema.parse(preParsedEmpty)).toEqual(
      {},
    );
    expect(PragmaCompileOptionsValidationSchema.parse(undefined)).toEqual({});
    expect(PragmaCompileOptionsCodeModeValidationSchema.parse(null)).toEqual({});

    const preParsedFilter = PragmaCompileOptionsSchema.parse({
      filter: "  threadsafe  ",
    });
    expect(PragmaCompileOptionsValidationSchema.parse(preParsedFilter)).toEqual(
      { filter: "  threadsafe  " },
    );
    expect(
      PragmaCompileOptionsCodeModeValidationSchema.parse({ pattern: "FTS5" }),
    ).toEqual({ filter: "FTS5" });
  });

  it("should gate Map/Set/Array/alias/quote/multi-underscore/null heuristics behind isCodeMode and reject dirty containers without leaking received symbol", async () => {
    const dirtyArr = Object.assign([{ filter: "FTS5" }], { extra: 1 });
    const dirtyEmptyArr = Object.assign([], { extra: 1 });
    const dirtySet = Object.assign(new Set([{ filter: "FTS5" }]), { extra: 1 });
    const dirtyEmptySet = Object.assign(new Set(), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["filter", "FTS5"]]), { extra: 1 });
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
    const nonEnumFilterCtor = Object.defineProperty(
      { filter: "FTS5" },
      "constructor",
      { value: 1 },
    );
    const nonEnumArrCtor = Object.defineProperty(
      [{ filter: "FTS5" }],
      "constructor",
      { value: 1 },
    );
    const nonEnumSetProto = Object.defineProperty(
      new Set([{ filter: "FTS5" }]),
      "prototype",
      { value: 1 },
    );
    const nonEnumMapCtor = Object.defineProperty(
      new Map([["filter", "FTS5"]]),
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
    cyclicMap.set("filter", cyclicMap);
    const fakeMapProto: Record<PropertyKey, unknown> = {
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["filter", "FTS5"];
      },
    };
    const spoofedMap = Object.create(fakeMapProto) as unknown;
    const fakeSetProto: Record<PropertyKey, unknown> = {
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield { filter: "FTS5" };
      },
    };
    const spoofedSet = Object.create(fakeSetProto) as unknown;
    const sharedPattern = { pattern: "THREADSAFE" };

    // Direct calls must reject non-plain containers, aliases, null, Symbol, cycles, forbidden own keys, and dirty objects without leaking "received symbol"
    for (const invalidDirect of [
      null,
      123,
      true,
      "FTS5",
      Symbol("top"),
      [],
      new Set(),
      new Map([["filter", "FTS5"]]),
      [{ filter: "FTS5" }],
      new Set([{ filter: "FTS5" }]),
      { filter: null },
      { filter: 123 },
      { filter: [] },
      { filter: { pattern: "FTS5" } },
      { filter: Symbol("x") },
      { filter: new WeakSet() },
      { filter: cyclicObj },
      { extra: Symbol("x") },
      { filter: "", pattern: "FTS5" },
      { filter: "FTS5", pattern: "" },
      { pattern: "FTS5" },
      { search: "FTS5" },
      { unknownKey: "FTS5" },
      Object.create({ filter: "FTS5" }),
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
      nonEnumFilterCtor,
      cyclicObj,
      dirtyArr,
      dirtyEmptyArr,
      dirtySet,
      dirtyEmptySet,
      dirtyMap,
      dirtyEmptyMap,
    ]) {
      const res = (await tools.get("sqlite_pragma_compile_options")?.(
        invalidDirect,
      )) as Record<string, unknown>;
      expect(res["success"], Object.prototype.toString.call(invalidDirect)).toBe(
        false,
      );
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Direct calls must treat literal quotes and multi-underscore prefixes literally (no stripping)
    for (const literalUnmatched of [
      '""',
      '"THREADSAFE"',
      "[THREADSAFE]",
      "SQLITE___THREADSAFE",
    ]) {
      const res = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: literalUnmatched,
      })) as { success: boolean; options?: string[] };
      expect(res.success).toBe(true);
      expect(res.options).toEqual([]);
    }

    // Code Mode handler retains container/alias/quote/multi-underscore/null flexibility while rejecting dirty/invalid inputs
    for (const validNullOrAll of [undefined, null, {}, [], new Set(), new Map()]) {
      const res = (await codeModeTools.get("sqlite_pragma_compile_options")?.(
        validNullOrAll,
      )) as { success: boolean; options?: string[] };
      expect(res.success).toBe(true);
      expect((res.options ?? []).length).toBeGreaterThan(10);
    }

    for (const validThreadsafeCm of [
      Object.assign(Object.create(null) as Record<string, unknown>, {
        filter: "THREADSAFE",
      }),
      { pattern: '"THREADSAFE"' },
      { filter: "SQLITE___THREADSAFE" },
      { filter: "", pattern: "THREADSAFE" },
      { filter: "   ", pattern: "THREADSAFE" },
      [sharedPattern, sharedPattern],
      [null, { filter: "THREADSAFE" }],
      [{ filter: "" }, { pattern: "THREADSAFE" }],
      new Map([["pattern", "THREADSAFE"]]),
      new Set([{ filter: "THREADSAFE" }]),
    ]) {
      const res = (await codeModeTools.get("sqlite_pragma_compile_options")?.(
        validThreadsafeCm,
      )) as { success: boolean; options?: string[] };
      expect(res.success).toBe(true);
      expect(res.options).toContain("THREADSAFE=2");
    }

    const cmQuotedEmpty = (await codeModeTools.get(
      "sqlite_pragma_compile_options",
    )?.({
      filter: '""',
    })) as { success: boolean; options?: string[] };
    expect(cmQuotedEmpty.success).toBe(true);
    expect((cmQuotedEmpty.options ?? []).length).toBeGreaterThan(10);

    for (const invalidCodeMode of [
      123,
      true,
      Symbol("top"),
      ["FTS5"],
      [123],
      { filter: 123 },
      { filter: ["FTS5"] },
      { filter: Symbol("x") },
      { filter: new WeakSet() },
      { filter: cyclicObj },
      { filter: { pattern: 123 } },
      { filter: [{ unknownKey: "FTS5" }] },
      { filter: [{ toString: "FTS5" }] },
      { filter: [{ pattern: 123 }] },
      { unknownKey: "FTS5" },
      [{}, { toString: "FTS5" }],
      [{ filter: "FTS5" }, { valueOf: "x" }],
      dirtyArr,
      dirtyEmptyArr,
      dirtySet,
      dirtyEmptySet,
      dirtyMap,
      dirtyEmptyMap,
      nonEnumArrCtor,
      nonEnumSetProto,
      nonEnumMapCtor,
      Object.create({ filter: "FTS5" }),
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
      nonEnumFilterCtor,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      new Map([["__proto__", { polluted: true }]]),
      new Map([["constructor", "FTS5"]]),
      new Map([["prototype", "FTS5"]]),
    ]) {
      const res = (await codeModeTools.get("sqlite_pragma_compile_options")?.(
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

    // Code Mode API binding sanity check
    const api = createSqliteApi(adapter.getToolDefinitions());
    const bindings = api.createSandboxBindings();
    const mon = bindings["monitoring"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const apiRes = (await mon["pragmaCompileOptions"]?.("THREADSAFE")) as {
      success: boolean;
      options?: string[];
    };
    expect(apiRes.success).toBe(true);
    expect(apiRes.options).toContain("THREADSAFE=2");
  });

  it("should match ground-truth PRAGMA compile_options, support fallback column keys, and return DB_NOT_CONNECTED when disconnected", async () => {
    const rawPragma = await adapter.executeReadQuery("PRAGMA compile_options");
    const expectedOptions = (rawPragma.rows ?? [])
      .map((r) => r["compile_options"] ?? Object.values(r)[0])
      .filter((v): v is string => typeof v === "string");

    const directRes = (await tools.get("sqlite_pragma_compile_options")?.(
      {},
    )) as {
      success: boolean;
      options?: string[];
    };
    expect(directRes.success).toBe(true);
    expect(directRes.options).toEqual(expectedOptions);

    const spy = vi
      .spyOn(adapter, "executeReadQuery")
      .mockResolvedValueOnce({
        rows: [
          { idx: 1, compile_option: "ENABLE_FTS5" },
          { compile_option: "THREADSAFE=2" },
        ],
        rowCount: 2,
      });

    try {
      const fallbackRes = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: "fts5",
      })) as {
        success: boolean;
        options?: string[];
      };
      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.options).toEqual(["ENABLE_FTS5"]);
    } finally {
      spy.mockRestore();
    }

    await adapter.disconnect();
    const disconnectedRes = (await tools.get("sqlite_pragma_compile_options")?.(
      {},
    )) as Record<string, unknown>;
    expect(disconnectedRes["success"]).toBe(false);
    expect(disconnectedRes["code"]).toBe("DB_NOT_CONNECTED");
    expect(disconnectedRes["category"]).toBe("connection");
  });

  describe.each<BackendKind>(["native", "wasm"])(
    "E2E McpServer + InMemoryTransport (%s)",
    (backend) => {
      it("should expose MCP schema and handle happy paths, boundary filters, and structured validation errors", async () => {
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
          const compileTool = listed.tools.find(
            (t) => t.name === "sqlite_pragma_compile_options",
          );
          expect(compileTool).toBeDefined();
          expect(compileTool?.inputSchema.additionalProperties).toBe(false);
          const props = compileTool?.inputSchema.properties;
          expect(props !== undefined ? Object.keys(props) : []).toEqual([
            "filter",
          ]);

          const mcpAllRes = await client.callTool({
            name: "sqlite_pragma_compile_options",
            arguments: {},
          });
          expect(mcpAllRes.isError).toBeUndefined();
          const allPayload = extractToolPayload(mcpAllRes);
          expect(allPayload["success"]).toBe(true);
          const allOptions = allPayload["options"] as string[];
          expect(Array.isArray(allOptions)).toBe(true);
          expect(allOptions.length).toBeGreaterThan(0);

          const sampleOpt = allOptions[0] ?? "THREADSAFE";
          const samplePrefix = sampleOpt.split("=")[0] ?? sampleOpt;
          const mcpFilteredRes = await client.callTool({
            name: "sqlite_pragma_compile_options",
            arguments: { filter: `  ${samplePrefix.toLowerCase()}  ` },
          });
          expect(mcpFilteredRes.isError).toBeUndefined();
          const filteredPayload = extractToolPayload(mcpFilteredRes);
          expect(filteredPayload["success"]).toBe(true);
          expect(filteredPayload["options"]).toContain(sampleOpt);

          // Wildcard & SQLITE_ prefix matches
          const wildcardAllRes = await client.callTool({
            name: "sqlite_pragma_compile_options",
            arguments: { filter: "%" },
          });
          expect(extractToolPayload(wildcardAllRes)["options"]).toEqual(
            allOptions,
          );

          const sqlitePrefixRes = await client.callTool({
            name: "sqlite_pragma_compile_options",
            arguments: { filter: `SQLITE_${samplePrefix}` },
          });
          expect(extractToolPayload(sqlitePrefixRes)["options"]).toContain(
            sampleOpt,
          );

          if (samplePrefix.length >= 4) {
            const orderedMismatch = await client.callTool({
              name: "sqlite_pragma_compile_options",
              arguments: {
                filter: `NONEXISTENT_${samplePrefix}%NEVER_MATCHES`,
              },
            });
            expect(extractToolPayload(orderedMismatch)["options"]).toEqual([]);
          }

          // 100-char boundary is valid
          const boundary100 = await client.callTool({
            name: "sqlite_pragma_compile_options",
            arguments: { filter: "A".repeat(100) },
          });
          expect(boundary100.isError).toBeUndefined();
          expect(extractToolPayload(boundary100)).toMatchObject({
            success: true,
            options: [],
          });

          // Metacharacters & direct literal quotes do not strip or crash
          for (const literalFilter of [
            "(a+)+$ ' OR 1=1; -- [.*?^|]",
            '""',
            `"${samplePrefix}"`,
            `[${samplePrefix}]`,
          ]) {
            const res = await client.callTool({
              name: "sqlite_pragma_compile_options",
              arguments: { filter: literalFilter },
            });
            expect(res.isError).toBeUndefined();
            expect(extractToolPayload(res)).toMatchObject({
              success: true,
              options: [],
            });
          }

          // Structured validation errors over MCP (never raw -32602 frames or received symbol leaks)
          for (const invalidArgs of [
            { extra: true },
            { pattern: samplePrefix },
            { constructor: samplePrefix },
            { prototype: samplePrefix },
            { filter: "", pattern: samplePrefix },
            { filter: samplePrefix, pattern: "" },
            { filter: null },
            { filter: 123 },
            { filter: "A".repeat(101) },
            { filter: "FTS\x00" },
          ]) {
            const errRes = await client.callTool({
              name: "sqlite_pragma_compile_options",
              arguments: invalidArgs,
            });
            expect(errRes.isError).toBe(true);
            const errPayload = extractToolPayload(errRes);
            expect(errPayload).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
              category: "validation",
            });
            expect(String(errPayload["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );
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
