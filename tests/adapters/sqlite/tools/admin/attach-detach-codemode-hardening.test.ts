/**
 * Pass 2 Hardening & Parity Tests for `sqlite_attach_database` and
 * `sqlite_detach_database` (Direct Schemas, Code Mode Normalization, Native + WASM MCP).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AttachDatabaseCodeModeValidationSchema,
  AttachDatabaseValidationSchema,
  DetachDatabaseCodeModeValidationSchema,
  DetachDatabaseValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

type SandboxAdminFn = (...args: unknown[]) => Promise<Record<string, unknown>>;

function getAdminFn(
  bindings: unknown,
  name: string,
): SandboxAdminFn {
  if (!isRecord(bindings) || !isRecord(bindings["admin"])) {
    throw new Error("Expected admin sandbox bindings");
  }
  const fn = bindings["admin"][name];
  if (typeof fn !== "function") {
    throw new Error(`Missing admin sandbox method: ${name}`);
  }
  return fn as SandboxAdminFn;
}

class CustomBox {
  filepath = ":memory:";
  alias = "custom_box";
}

function withDirtyProp<T extends object>(target: T): T {
  Object.defineProperty(target, "dirtyProp", {
    value: "evil",
    enumerable: true,
    configurable: true,
  });
  return target;
}

const makeSparseOne = (): unknown[] => {
  const arr: unknown[] = [];
  arr.length = 1;
  return arr;
};
const makeDirtyArray = (items: unknown[]): unknown[] => withDirtyProp([...items]);
const makeDirtySet = (items: unknown[]): Set<unknown> => withDirtyProp(new Set(items));
const makeDirtyMap = (entries: [unknown, unknown][]): Map<unknown, unknown> =>
  withDirtyProp(new Map(entries));

function makeWithForbiddenKey(key: string): Record<string, unknown> {
  const obj: Record<string, unknown> = { filepath: ":memory:", alias: "forbidden_k" };
  Object.defineProperty(obj, key, { value: { polluted: true }, enumerable: true, configurable: true });
  return obj;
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
  adapter: SqliteAdapter | NativeSqliteAdapter,
  name: string,
): Promise<{
  client: Client;
  mcpServer: McpServer;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({ name, version: "1.0.0" });
  adapter.registerTools(mcpServer, parseToolFilter(undefined));
  applyErrorPatch(mcpServer);
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await mcpServer.connect(serverTransport);
  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    mcpServer,
    close: async () => {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

describe("Attach & Detach Pass 2 Hardening (Schemas, Code Mode & Parity)", () => {
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;

  beforeAll(async () => {
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", database: ":memory:" });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
  });

  it("preserves canonical quoted-empty and empty-container overrides on Direct and Code Mode schemas", () => {
    const attachCanonicalCases: unknown[] = [
      { filepath: ":memory:", alias: '""', schema: "fallback" },
      { filepath: ":memory:", alias: "''", database: "fallback" },
      { filepath: ":memory:", alias: "[]", db: "fallback" },
      { filepath: ":memory:", alias: [], schema: "fallback" },
      { filepath: ":memory:", alias: {}, schema: "fallback" },
      { filepath: '"   "', filePath: ":memory:", alias: "ws_quoted" },
      { filepath: " '   ' ", filePath: ":memory:", alias: "ws_quoted_2" },
      { filepath: [], filePath: ":memory:", alias: "arr_empty" },
      { filepath: {}, filePath: ":memory:", alias: "obj_empty" },
      { filepath: "", filePath: ":memory:", alias: "tmp_conflict" },
      { filePath: '""', file_path: ":memory:", alias: "snake_ord_1" },
      { file_path: ":memory:", filePath: '""', alias: "snake_ord_2" },
      { filePath: ":memory:", file_path: "other.db", alias: "snake_conf_1" },
      { file_path: "other.db", filePath: ":memory:", alias: "snake_conf_2" },
      { targetPath: ":memory:", target_path: "other.db", alias: "snake_conf_3" },
      { source_path: "other.db", sourcePath: ":memory:", alias: "snake_conf_4" },
    ];
    for (const tc of attachCanonicalCases) {
      expect(AttachDatabaseValidationSchema.safeParse(tc).success).toBe(false);
      expect(AttachDatabaseCodeModeValidationSchema.safeParse(tc).success).toBe(false);
    }

    const detachCanonicalCases: unknown[] = [
      { alias: '""', schema: "fallback" },
      { alias: "''", database: "fallback" },
      { alias: "[]", db: "fallback" },
      { alias: [], schema: "fallback" },
      { alias: {}, target: "fallback" },
      { schema: '""', database: "fallback" },
      { database: "fallback", schema: '""' },
    ];
    for (const tc of detachCanonicalCases) {
      expect(DetachDatabaseValidationSchema.safeParse(tc).success).toBe(false);
      expect(DetachDatabaseCodeModeValidationSchema.safeParse(tc).success).toBe(false);
    }
  });

  it("rejects [undefined], [null], dirty/sparse containers, forbidden keys, cycles, and tuple conflicts cleanly", () => {
    const cyclicAttach: Record<string, unknown> = {
      filepath: ":memory:",
      alias: "cyc",
    };
    cyclicAttach["self"] = cyclicAttach;

    const invalidAttachPayloads: unknown[] = [
      [undefined],
      [null],
      [null, "x"],
      [":memory:", null],
      new Set([undefined]),
      new Set([null, "x"]),
      makeSparseOne(),
      { filepath: [undefined], alias: "a" },
      { filepath: ":memory:", alias: [undefined] },
      { filepath: ":memory:", alias: [null] },
      { filepath: ":memory:", alias: "a", filePath: [undefined] },
      { filepath: ":memory:", alias: "a", schema: [null] },
      { filepath: ":memory:", alias: new Set([undefined]) },
      { filepath: ":memory:", alias: makeSparseOne() },
      makeDirtyArray([":memory:", "a"]),
      makeDirtySet([":memory:", "a"]),
      makeDirtyMap([["filepath", ":memory:"], ["alias", "a"]]),
      new Map([["constructor", "evil"], ["filepath", ":memory:"], ["alias", "a"]]),
      new Map([["prototype", "evil"], ["filepath", ":memory:"], ["alias", "a"]]),
      new Map([[Symbol("k"), ":memory:"]]),
      new CustomBox(),
      Object.create({ filepath: ":memory:", alias: "inherited" }),
      makeWithForbiddenKey("__proto__"),
      makeWithForbiddenKey("constructor"),
      makeWithForbiddenKey("prototype"),
      { filepath: ":memory:", alias: "sym", [Symbol("k")]: 1 },
      cyclicAttach,
      [{ filepath: ":memory:", alias: "a" }, "other.db"],
      ["other.db", { filepath: ":memory:", alias: "a" }],
      ["a", ":memory:", { alias: "b" }],
      [":memory:", "a", "extra"],
    ];
    for (const bad of invalidAttachPayloads) {
      const res = AttachDatabaseCodeModeValidationSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.message).not.toMatch(/received (symbol|undefined|null)/i);
      }
    }

    const cyclicDetach: Record<string, unknown> = { alias: "cyc" };
    cyclicDetach["self"] = cyclicDetach;

    const invalidDetachPayloads: unknown[] = [
      [undefined],
      [null],
      [null, "x"],
      ["x", null],
      new Set([undefined]),
      new Set([null, "x"]),
      makeSparseOne(),
      { alias: [undefined] },
      { alias: [null] },
      { alias: "a", target: [undefined] },
      { alias: new Set([undefined]) },
      { alias: makeSparseOne() },
      makeDirtyArray(["a"]),
      makeDirtySet(["a"]),
      makeDirtyMap([["alias", "a"]]),
      new Map([["constructor", "evil"], ["alias", "a"]]),
      new Map([["prototype", "evil"], ["alias", "a"]]),
      new CustomBox(),
      Object.create({ alias: "inherited" }),
      cyclicDetach,
      [{ alias: "a" }, "b"],
      ["a", { alias: "b" }],
      ["a", "b"],
      ["a", "b", "c"],
    ];
    for (const bad of invalidDetachPayloads) {
      const res = DetachDatabaseCodeModeValidationSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.message).not.toMatch(/received (symbol|undefined|null)/i);
      }
    }
  });

  it("enforces Code Mode single-arg & multi-arg normalization hygiene for attachDatabase/attach and detachDatabase/detach", async () => {
    const bindings = createSqliteApi(nativeAdapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "pass2-cm-hygiene",
      scopes: ["read", "write", "admin"],
    }).createSandboxBindings();

    const attachFn = getAdminFn(bindings, "attachDatabase");
    const attachAliasFn = getAdminFn(bindings, "attach");
    const detachFn = getAdminFn(bindings, "detachDatabase");
    const detachAliasFn = getAdminFn(bindings, "detach");
    const pragmaDatabaseListFn = getAdminFn(bindings, "pragmaDatabaseList");

    const rejectedAttachCalls: Array<Promise<Record<string, unknown>>> = [
      attachFn(makeSparseOne()),
      attachFn(makeDirtyArray([":memory:", "bad_1"])),
      attachFn(makeDirtySet([":memory:", "bad_2"])),
      attachFn(makeDirtyMap([["filepath", ":memory:"], ["alias", "bad_3"]])),
      attachFn(new CustomBox()),
      attachFn(Object.create({ filepath: ":memory:", alias: "bad_4" })),
      attachFn({ filepath: ":memory:", alias: "bad_5", [Symbol("s")]: 1 }),
      attachFn(makeWithForbiddenKey("constructor")),
      attachFn(makeWithForbiddenKey("prototype")),
      attachFn([undefined]),
      attachFn([null, "bad_6"]),
      attachFn(new Set([null, "bad_7"])),
      attachFn(Symbol("sym_arg")),
      attachFn(":memory:", [undefined]),
      attachFn(":memory:", makeSparseOne()),
      attachFn("bad_8", { filePath: ":memory:", alias: '""' }),
      attachFn("bad_9", { filePath: ":memory:", schema: "[]" }),
      attachFn("bad_10", { filePath: ":memory:", alias: [] }),
      attachAliasFn({ filePath: ":memory:", file_path: "other.db", alias: "sc_1" }),
      attachAliasFn({ file_path: "other.db", filePath: ":memory:", alias: "sc_2" }),
      attachAliasFn({ filePath: ":memory:" }, { file_path: "other.db", alias: "sc_3" }),
      attachFn(":memory:", { filePath: ":memory:", file_path: "other.db", alias: "sc_4" }),
      attachFn(":memory:", "bad_11", "extra_pos"),
      attachAliasFn("a.db:stream", "ads_alias"),
      attachAliasFn("\\\\server\\share\\a.db", "unc_alias"),
      attachAliasFn("\\\\.\\PhysicalDrive0", "dev_alias"),
      attachAliasFn("main", ":memory:"),
      attachAliasFn("TEMP", ":memory:"),
    ];

    for (const p of rejectedAttachCalls) {
      const res = await p;
      expect(res["success"]).toBe(false);
      expect(["VALIDATION_ERROR", "SECURITY_ERROR"]).toContain(res["code"]);
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const rejectedDetachCalls: Array<Promise<Record<string, unknown>>> = [
      detachFn(makeSparseOne()),
      detachFn(makeDirtyArray(["x"])),
      detachFn(makeDirtySet(["x"])),
      detachFn(makeDirtyMap([["alias", "x"]])),
      detachFn(new CustomBox()),
      detachFn(Object.create({ alias: "x" })),
      detachFn({ alias: "x", [Symbol("s")]: 1 }),
      detachFn([undefined]),
      detachFn([null, "x"]),
      detachFn("x", [undefined]),
      detachFn("a", "b"),
      detachAliasFn("a", "b", "c"),
      detachAliasFn({ schema: "[]" }, "x"),
      detachAliasFn({ alias: '""' }, "x"),
      detachFn("", { alias: "x" }),
      detachFn('""', { alias: "x" }),
      detachFn("main"),
      detachFn("TEMP"),
    ];

    for (const p of rejectedDetachCalls) {
      const res = await p;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Valid alias / swapped positional / multi-arg placeholder roundtrip
    expect(await attachAliasFn("p2_mem_a", ":memory:")).toMatchObject({
      success: true,
      alias: "p2_mem_a",
      filepath: ":memory:",
    });
    expect(await attachAliasFn(null, "''", { alias: "p2_tmp_b" })).toMatchObject({
      success: true,
      alias: "p2_tmp_b",
      filepath: "",
    });
    expect(await attachFn({ filePath: ":memory:" }, { alias: "p2_merge_c" })).toMatchObject({
      success: true,
      alias: "p2_merge_c",
    });
    expect(await detachAliasFn(":memory:", "p2_mem_a")).toMatchObject({
      success: true,
      alias: "p2_mem_a",
    });
    expect(await detachFn("p2_tmp_b", ":memory:")).toMatchObject({
      success: true,
      alias: "p2_tmp_b",
    });
    expect(await detachFn({ alias: "p2_merge_c" })).toMatchObject({
      success: true,
      alias: "p2_merge_c",
    });

    const dbList = (await pragmaDatabaseListFn()) as {
      success: boolean;
      databases: Array<{ name: string }>;
    };
    expect(dbList.success).toBe(true);
    const dbNames = dbList.databases.map((d) => d.name);
    expect(dbNames).toContain("main");
    expect(dbNames.every((n) => n === "main" || n === "temp")).toBe(true);
  });

  it("verifies Native and WASM MCP + Code Mode parity including wasmLimitation and clean detach", async () => {
    const nativePair = await createMcpPair(nativeAdapter, "native-part11-pass2");
    const wasmPair = await createMcpPair(wasmAdapter, "wasm-part11-pass2");
    try {
      const wasmBindings = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "wasm-part11-cm",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings();
      const wasmAttachFn = getAdminFn(wasmBindings, "attachDatabase");
      const wasmAttachAliasFn = getAdminFn(wasmBindings, "attach");
      const wasmDetachAliasFn = getAdminFn(wasmBindings, "detach");

      for (const pair of [nativePair, wasmPair]) {
        const directMem = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_attach_database",
            arguments: { filepath: ":memory:", alias: "w_mem" },
          }),
        );
        expect(directMem["success"]).toBe(true);

        const directDet = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_detach_database",
            arguments: { schema: "w_mem" },
          }),
        );
        expect(directDet["success"]).toBe(true);

        const badWireCases: Array<{ name: string; args: Record<string, unknown> }> = [
          {
            name: "sqlite_attach_database",
            args: { filepath: ":memory:", alias: '""', schema: "fallback" },
          },
          {
            name: "sqlite_attach_database",
            args: { filepath: ":memory:", alias: [undefined] },
          },
          {
            name: "sqlite_detach_database",
            args: { alias: "[]", schema: "fallback" },
          },
          {
            name: "sqlite_detach_database",
            args: { alias: [null] },
          },
        ];
        for (const tc of badWireCases) {
          const errRes = parseMcpText(
            await pair.client.callTool({
              name: tc.name,
              arguments: tc.args,
            }),
          );
          expect(errRes["success"]).toBe(false);
          expect(errRes["code"]).toBe("VALIDATION_ERROR");
        }
      }

      const cmTmp = await wasmAttachAliasFn("w_tmp", "");
      expect(cmTmp).toMatchObject({
        success: true,
        alias: "w_tmp",
        filepath: "",
      });
      const cmDet = await wasmDetachAliasFn("w_tmp");
      expect(cmDet).toMatchObject({ success: true, alias: "w_tmp" });

      const directFile = parseMcpText(
        await wasmPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: "external.db", alias: "w_ext" },
        }),
      );
      expect(directFile["success"]).toBe(false);
      expect(directFile["wasmLimitation"]).toBe(true);

      const cmFile = await wasmAttachFn("external.db", "w_ext");
      expect(cmFile["success"]).toBe(false);
      expect(cmFile["wasmLimitation"]).toBe(true);

      for (const pair of [nativePair, wasmPair]) {
        const dbList = parseMcpText(
          await pair.client.callTool({
            name: "sqlite_pragma_database_list",
            arguments: {},
          }),
        );
        expect(dbList["success"]).toBe(true);
        const names = (dbList["databases"] as Array<{ name: string }>).map(
          (d) => d.name,
        );
        expect(names).toContain("main");
        expect(names.every((n) => n === "main" || n === "temp")).toBe(true);
      }
    } finally {
      await nativePair.close();
      await wasmPair.close();
    }
  });
});
