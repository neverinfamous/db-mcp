/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_pragma_optimize` and `sqlite_pragma_settings`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PragmaOptimizeCodeModeValidationSchema,
  PragmaOptimizeValidationSchema,
  PragmaSettingsCodeModeValidationSchema,
  PragmaSettingsValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  isAdminPragmaOptimizeMethod,
} from "../../../../../src/codemode/normalization/groups/admin/pragma-optimize-helpers.js";
import {
  isAdminPragmaSettingsMethod,
} from "../../../../../src/codemode/normalization/groups/admin/pragma-settings-helpers.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { runInReadonlyContext } from "../../../../../src/codemode/readonly-context.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminPragmaBindings = {
  pragmaOptimize: (...args: unknown[]) => Promise<Record<string, unknown>>;
  pragmaSettings: (...args: unknown[]) => Promise<Record<string, unknown>>;
  pragma: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

const makeSparseOne = (): unknown[] => new Array<unknown>(1);
const makeExtraPropArray = (items: readonly unknown[]): unknown[] =>
  Object.defineProperty([...items], "extra", { value: 1, enumerable: true });
const makeExtraPropSet = (items: readonly unknown[]): Set<unknown> =>
  Object.defineProperty(new Set<unknown>(items), "extra", {
    value: 1,
    enumerable: true,
  });
const makeExtraPropMap = (
  entries: readonly [unknown, unknown][],
): Map<unknown, unknown> =>
  Object.defineProperty(new Map<unknown, unknown>(entries), "extra", {
    value: 1,
    enumerable: true,
  });
const makeSymbolRecord = (
  seed: Record<string, unknown>,
): Record<string, unknown> =>
  Object.defineProperty({ ...seed }, Symbol("secret"), {
    value: "leak",
    enumerable: true,
  });
const makeForbiddenKeyRecord = (
  seed: Record<string, unknown>,
  key: "__proto__" | "constructor" | "prototype",
): Record<string, unknown> =>
  Object.defineProperty({ ...seed }, key, {
    value: { polluted: true },
    enumerable: false,
    configurable: true,
  });

class CustomBox {
  mask = 1;
  pragma = "cache_size";
}

function makeBindings(adapter: SqliteAdapter | TestAdapter): {
  admin: AdminPragmaBindings;
  roAdmin: AdminPragmaBindings;
  top: Record<string, unknown>;
} {
  const allTools = adapter.getToolDefinitions();
  const api = createSqliteApi(allTools, {
    timestamp: new Date(),
    requestId: "test-p3-pragma",
    scopes: ["read", "write", "admin"],
  });
  const bindings = api.createSandboxBindings();

  const roApi = createSqliteApi(allTools, {
    timestamp: new Date(),
    requestId: "test-p3-pragma-ro",
    scopes: ["read", "write", "admin"],
  });
  const roBindings = roApi.createSandboxBindings();
  wrapReadonlyGuards(roApi, allTools, roBindings, adapter);

  return {
    admin: bindings["admin"] as AdminPragmaBindings,
    roAdmin: roBindings["admin"] as AdminPragmaBindings,
    top: roBindings,
  };
}

async function callJsonTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await client.callTool({ name, arguments: args });
  if (isRecord(res.structuredContent)) {
    return res.structuredContent;
  }
  const content = Array.isArray(res.content) ? res.content : [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) return parsed;
    }
  }
  throw new Error(`Expected JSON response from ${name}`);
}

describe("sqlite_pragma_optimize and sqlite_pragma_settings Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let adminApi: AdminPragmaBindings;
  let roAdminApi: AdminPragmaBindings;
  let roTop: Record<string, unknown>;

  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
    );
    const created = makeBindings(adapter);
    adminApi = created.admin;
    roAdminApi = created.roAdmin;
    roTop = created.top;
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it("Invariant 1 & 3: rejects nullish/sparse-1/nested/cyclic containers, Symbols, and forbidden keys", async () => {
    const cyclicObj: Record<string, unknown> = { schema: "main" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("schema", cyclicMap);

    const nullishOrSparse = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
    ];
    for (const c of nullishOrSparse) {
      expect(PragmaOptimizeCodeModeValidationSchema.safeParse({ mask: c }).success).toBe(false);
      expect(PragmaOptimizeValidationSchema.safeParse({ mask: c }).success).toBe(false);
      expect(PragmaSettingsCodeModeValidationSchema.safeParse({ pragma: "cache_size", value: c }).success).toBe(false);
      expect(PragmaSettingsValidationSchema.safeParse({ pragma: "cache_size", value: c }).success).toBe(false);
    }

    const badSingleInputs: unknown[] = [
      ...nullishOrSparse,
      [[1]],
      [new Set(["cache_size"])],
      new Set([new Set(["main"])]),
      cyclicArray,
      cyclicSet,
      cyclicMap,
      cyclicObj,
      makeExtraPropArray(["main"]),
      makeExtraPropSet(["main"]),
      makeExtraPropMap([["schema", "main"]]),
      makeSymbolRecord({ mask: 1 }),
      makeForbiddenKeyRecord({ schema: "main" }, "__proto__"),
      makeForbiddenKeyRecord({ pragma: "cache_size" }, "constructor"),
      makeForbiddenKeyRecord({ schema: "main" }, "prototype"),
      new CustomBox(),
    ];
    for (const bad of badSingleInputs) {
      expect(await adminApi.pragmaOptimize(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await adminApi.pragmaSettings(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await adminApi.pragma(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
    expect(await adminApi.pragmaOptimize([undefined], "main")).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(await adminApi.pragmaOptimize(1, [null])).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(await adminApi.pragmaSettings("cache_size", [undefined])).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(await adminApi.pragma([null], { schema: "main" })).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
  });

  it("Invariant 2 & 4a: preserves sentinels and enforces key-order independence across Objects & Maps", async () => {
    expect(PragmaOptimizeCodeModeValidationSchema.safeParse({ schema: "main", db: '""' }).success).toBe(false);
    expect(PragmaOptimizeCodeModeValidationSchema.safeParse({ schema: "main", db: "''" }).success).toBe(false);
    expect(PragmaSettingsCodeModeValidationSchema.safeParse({ pragma: "cache_size", name: "[]" }).success).toBe(false);
    expect(PragmaSettingsCodeModeValidationSchema.safeParse({ pragma: "cache_size", schema: [] }).success).toBe(false);
    expect(PragmaSettingsCodeModeValidationSchema.safeParse({ pragma: "cache_size", value: {} }).success).toBe(false);

    expect(await adminApi.pragmaSettings("foreign_keys", false)).toMatchObject({ success: true, newValue: 0 });
    expect(await adminApi.pragmaSettings("busy_timeout", 0)).toMatchObject({ success: true, newValue: 0 });
    const execOpt = await adminApi.pragmaOptimize(0);
    expect(execOpt).toMatchObject({ success: true });
    expect(execOpt["queries"]).toBeUndefined();
    const dryOpt = await adminApi.pragmaOptimize(1);
    expect(dryOpt).toMatchObject({ success: true });
    expect(Array.isArray(dryOpt["queries"])).toBe(true);

    expect(await adminApi.pragmaOptimize({ schema: "main", db: "" })).toMatchObject({ success: true });
    expect(await adminApi.pragmaOptimize(new Map<string, unknown>([["db", ""], ["schema", "main"]]))).toMatchObject({ success: true });
    expect(await adminApi.pragmaSettings({ newValue: -2000, new_value: -2000, pragma: "cache_size", name: "" })).toMatchObject({ success: true, newValue: -2000 });
    expect(await adminApi.pragmaSettings({ new_value: -4000, newValue: -4000, name: "", pragma: "cache_size" })).toMatchObject({ success: true, newValue: -4000 });

    for (const conflict of [
      { pragma: "cache_size", newValue: -2000, new_value: "" },
      { pragma: "cache_size", new_value: "", newValue: -2000 },
      { pragma: "cache_size", newValue: -2000, new_value: -4000 },
      new Map<string, unknown>([["pragma", "cache_size"], ["new_value", ""], ["newValue", -2000]]),
      new Map<string, unknown>([["pragma", "cache_size"], ["newValue", -2000], ["new_value", ""]]),
    ]) {
      expect(await adminApi.pragmaSettings(conflict)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
  });

  it("Invariant 4b: rejects positional+blank overrides and multi-record blank overrides", async () => {
    const rejectedCalls: Array<() => Promise<Record<string, unknown>>> = [
      () => adminApi.pragmaOptimize("main", { schema: "" }),
      () => adminApi.pragmaOptimize("main", { db: "" }),
      () => adminApi.pragmaOptimize("", { mask: 1, schema: "main" }),
      () => adminApi.pragmaOptimize('""', { schema: "main" }),
      () => adminApi.pragmaOptimize({ schema: "main" }, { schema: "" }),
      () => adminApi.pragmaOptimize({ schema: "main" }, { db: "" }),
      () => adminApi.pragmaOptimize({ db: "" }, { schema: "main" }),
      () => adminApi.pragmaSettings("cache_size", { pragma: "" }),
      () => adminApi.pragmaSettings("cache_size", { name: "" }),
      () => adminApi.pragmaSettings("", { pragma: "cache_size" }),
      () => adminApi.pragmaSettings("", "main", { name: "cache_size" }),
      () => adminApi.pragmaSettings("cache_size", "main", { schema: "" }),
      () => adminApi.pragmaSettings("cache_size", "main", { db: "" }),
      () => adminApi.pragmaSettings("cache_size", -2000, "", { schema: "main" }),
      () => adminApi.pragmaSettings({ pragma: "cache_size" }, { pragma: "" }),
      () => adminApi.pragmaSettings({ pragma: "cache_size" }, { name: "" }),
      () => adminApi.pragmaSettings({ name: "" }, { pragma: "cache_size" }),
      () => adminApi.pragmaSettings({ pragma: "cache_size", value: -2000 }, { newValue: "" }),
      () => adminApi.pragmaSettings({ pragma: "cache_size", newValue: "" }, { value: -2000 }),
      () => adminApi.pragma("cache_size", { setting: "" }),
    ];
    for (const run of rejectedCalls) {
      expect(await run()).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
  });

  it("Invariant 5: isolates admin PRAGMA method matching and single/array normalization from sibling groups", () => {
    expect(isAdminPragmaOptimizeMethod("pragmaOptimize", undefined, "admin")).toBe(true);
    expect(isAdminPragmaOptimizeMethod("pragmaOptimize", "admin.pragmaOptimize")).toBe(true);
    expect(isAdminPragmaOptimizeMethod("pragmaOptimize", undefined, "text")).toBe(false);
    expect(isAdminPragmaOptimizeMethod("pragmaOptimize", "custom.pragmaOptimize")).toBe(false);

    expect(isAdminPragmaSettingsMethod("pragma", undefined, "admin")).toBe(true);
    expect(isAdminPragmaSettingsMethod("pragmaSettings", "admin.pragmaSettings")).toBe(true);
    expect(isAdminPragmaSettingsMethod("pragma", undefined, "stats")).toBe(false);
    expect(isAdminPragmaSettingsMethod("pragmaSettings", "stats.pragmaSettings")).toBe(false);

    // Sibling groups MUST NOT get hijacked by admin introspection/dispatch/core-json heuristics
    expect(normalizeParams("pragmaOptimize", ["main"], "custom")).toEqual({ mask: "main" });
    expect(normalizeParams("pragmaOptimize", ["main"], "admin")).toEqual({ schema: "main" });
    expect(normalizeParams("pragmaOptimize", ["main", 1], "custom")).toEqual({ mask: "main", schema: 1 });
    expect(normalizeParams("pragmaOptimize", ["main", 1], "admin")).toEqual({ mask: 1, schema: "main" });
    const customSet = new Set(["cache_size"]);
    expect(normalizeParams("pragma", [customSet], "custom")).toEqual({ pragma: customSet });
    expect(normalizeParams("pragma", [new Set(["cache_size"])], "admin")).toEqual({ pragma: "cache_size" });
    expect(normalizeParams("pragmaSettings", ["main", "cache_size"], "custom")).toEqual({ pragma: "main", value: "cache_size" });
    expect(normalizeParams("pragmaSettings", ["main", "cache_size"], "admin")).toEqual({ schema: "main", pragma: "cache_size" });
    expect(normalizeParams("pragmaSettings", ["cache_size", { pragma: "cache_size", value: -2000 }], "custom")).toEqual({
      pragma: "cache_size",
      value: { pragma: "cache_size", value: -2000 },
    });
    expect(normalizeParams("pragma", ["main", "cache_size", -2000], "custom")).toEqual({
      pragma: "main",
      value: "cache_size",
      schema: -2000,
    });
    expect(normalizeParams("pragma", ["main", "cache_size", -2000], "admin")).toEqual({
      schema: "main",
      pragma: "cache_size",
      value: -2000,
    });
  });

  it("Invariant 6 & 7: enforces readonly guards across aliases and Native & WASM McpServer parity", async () => {
    await runInReadonlyContext(async () => {
      const roDry = await roAdminApi.pragmaOptimize(1);
      expect(roDry).toMatchObject({ success: true });
      expect(Array.isArray(roDry["queries"])).toBe(true);
      expect(await roAdminApi.pragmaOptimize(0)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      expect(await roAdminApi.pragmaOptimize()).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      expect(await roAdminApi.pragmaSettings("cache_size")).toMatchObject({ success: true, pragma: "cache_size" });
      expect(await roAdminApi.pragma("cache_size")).toMatchObject({ success: true, pragma: "cache_size" });
      expect(await roAdminApi.pragmaSettings("cache_size", -2000)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      expect(await roAdminApi.pragma("cache_size", -2000)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });

      const topOptimize = roTop["pragmaOptimize"];
      const topSettings = roTop["pragmaSettings"];
      if (typeof topOptimize === "function") {
        expect(await (topOptimize as (m: number) => Promise<unknown>)(0)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      }
      if (typeof topSettings === "function") {
        expect(await (topSettings as (p: string, v: number) => Promise<unknown>)("cache_size", -2000)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      }
    });

    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery("CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)");

    const wasmServer = new McpServer({ name: "p3-wasm-pragma", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p3-wasm-pragma-client", version: "1.0.0" });
    const wasmBindings = makeBindings(wasmAdapter);

    try {
      await Promise.all([wasmServer.connect(wServerT), wasmClient.connect(wClientT)]);

      const dryRunRes = await callJsonTool(wasmClient, "sqlite_pragma_optimize", { mask: 1, schema: "main" });
      expect(dryRunRes).toMatchObject({ success: true });
      expect(Array.isArray(dryRunRes["queries"])).toBe(true);
      expect(await callJsonTool(wasmClient, "sqlite_pragma_settings", { pragma: "optimize" })).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await callJsonTool(wasmClient, "sqlite_pragma_settings", { pragma: "shrink_memory" })).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await callJsonTool(wasmClient, "sqlite_pragma_settings", { pragma: "user_version", value: 1 })).toMatchObject({ success: false, code: "SECURITY_ERROR" });

      expect(await wasmBindings.admin.pragmaOptimize([undefined])).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmBindings.admin.pragmaSettings("cache_size", { name: "" })).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmBindings.admin.pragma({ name: "cache_size", setting: "" })).toMatchObject({ success: true, pragma: "cache_size" });
      expect(await wasmBindings.admin.pragmaSettings("cache_size", -2000)).toMatchObject({ success: true, newValue: -2000 });

      await runInReadonlyContext(async () => {
        const wRoDry = await wasmBindings.roAdmin.pragmaOptimize(1);
        expect(wRoDry).toMatchObject({ success: true });
        expect(Array.isArray(wRoDry["queries"])).toBe(true);
        expect(await wasmBindings.roAdmin.pragma("cache_size", -1000)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });
});
