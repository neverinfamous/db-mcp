/**
 * Pass 3 Dirty Container, Positional Multi-Arg, Symlink & WASM Parity Tests
 * for `sqlite_backup` (`admin.backup`) and `sqlite_analyze` (`admin.analyze`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  AnalyzeCodeModeValidationSchema,
  BackupCodeModeValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { isAdminAnalyzeMethod } from "../../../../../src/codemode/normalization/groups/admin/backup-analyze-helpers.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminBakAnBindings = {
  backup: (...args: unknown[]) => Promise<Record<string, unknown>>;
  analyze: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

const makeSparseOne = (): unknown[] => new Array<unknown>(1);
const makeSparseTwo = (first: unknown): unknown[] => {
  const arr = new Array<unknown>(2);
  arr[0] = first;
  return arr;
};
const makeSparseLeadingUndefined = <T>(val: T): unknown[] => {
  const arr = new Array<unknown>(2);
  arr[1] = val;
  return arr;
};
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
  targetPath: string;
  table: string;
  constructor(val: string) {
    this.targetPath = val;
    this.table = val;
  }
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
  throw new Error(`Expected JSON tool output for ${name}`);
}

function makeAdminBindings(
  adapter: SqliteAdapter | TestAdapter,
): AdminBakAnBindings {
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-p3-bak-an-parity",
    scopes: ["read", "write", "admin"],
  }).createSandboxBindings();
  return bindings["admin"] as AdminBakAnBindings;
}

describe("sqlite_backup and sqlite_analyze Pass 3 container & parity guarantees", () => {
  let adapter: TestAdapter;
  let tmpDir: string;
  let dbPath: string;
  let adminApi: AdminBakAnBindings;
  let roAdminApi: AdminBakAnBindings;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-p3-bak-an-par-"));
    dbPath = path.join(tmpDir, "source.db");
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO orders (id, status) VALUES (1, 'paid')",
    );

    adminApi = makeAdminBindings(adapter);
    const allTools = adapter.getToolDefinitions();
    const roApi = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "test-p3-bak-an-par-ro",
      scopes: ["read", "write", "admin"],
    });
    const roBindings = roApi.createSandboxBindings();
    wrapReadonlyGuards(roApi, allTools, roBindings, adapter);
    roAdminApi = roBindings["admin"] as AdminBakAnBindings;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    for (const entry of fs.readdirSync(tmpDir)) {
      if (entry !== "source.db" && !entry.startsWith("source.db-")) {
        fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
      }
    }
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects nullish/sparse/nested containers, dirty Maps/Sets, non-plain prototypes, Symbols, and forbidden own keys", async () => {
    const safeBak = path.join(tmpDir, "dirty_bak.db");
    const nonPlainBak = Object.assign(
      Object.create({ inherited: "bad" }) as Record<string, unknown>,
      { targetPath: safeBak },
    );
    const nonPlainAn = Object.assign(
      Object.create({ inherited: "bad" }) as Record<string, unknown>,
      { table: "orders" },
    );
    const cyclicBak: Record<string, unknown> = { targetPath: safeBak };
    cyclicBak["self"] = cyclicBak;
    const cyclicAn: Record<string, unknown> = { table: "orders" };
    cyclicAn["self"] = cyclicAn;

    const dirtySingleBak: unknown[] = [
      [],
      new Set(),
      [undefined],
      [null],
      [null, safeBak],
      [undefined, safeBak],
      [safeBak, null],
      new Set([undefined]),
      new Set([null, safeBak]),
      [[safeBak]],
      [new Set([safeBak])],
      makeSparseOne(),
      makeSparseTwo(safeBak),
      makeSparseLeadingUndefined(safeBak),
      makeExtraPropArray([safeBak]),
      makeExtraPropSet([safeBak]),
      makeExtraPropMap([["targetPath", safeBak]]),
      new Map<unknown, unknown>([[123, safeBak]]),
      new Map<unknown, unknown>([["__proto__", safeBak]]),
      new CustomBox(safeBak),
      nonPlainBak,
      cyclicBak,
      makeSymbolRecord({ targetPath: safeBak }),
      makeForbiddenKeyRecord({ targetPath: safeBak }, "__proto__"),
      makeForbiddenKeyRecord({ targetPath: safeBak }, "constructor"),
      makeForbiddenKeyRecord({ targetPath: safeBak }, "prototype"),
      Symbol("bak"),
      () => safeBak,
      42n,
    ];
    for (const bad of dirtySingleBak) {
      expect(BackupCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await adminApi.backup(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.backup(bad)).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }

    const dirtySingleAn: unknown[] = [
      [undefined],
      [null],
      [null, "orders"],
      [undefined, "orders"],
      ["orders", null],
      new Set([undefined]),
      new Set([null, "orders"]),
      [["orders"]],
      [new Set(["orders"])],
      makeSparseOne(),
      makeSparseTwo("orders"),
      makeSparseLeadingUndefined("orders"),
      makeExtraPropArray(["orders", "main"]),
      makeExtraPropSet(["orders"]),
      makeExtraPropMap([["table", "orders"]]),
      new Map<unknown, unknown>([[123, "orders"]]),
      new Map<unknown, unknown>([["__proto__", "orders"]]),
      new CustomBox("orders"),
      nonPlainAn,
      cyclicAn,
      makeSymbolRecord({ table: "orders" }),
      makeForbiddenKeyRecord({ table: "orders" }, "__proto__"),
      makeForbiddenKeyRecord({ table: "orders" }, "constructor"),
      makeForbiddenKeyRecord({ table: "orders" }, "prototype"),
      Symbol("an"),
      () => "orders",
      42n,
    ];
    for (const bad of dirtySingleAn) {
      expect(AnalyzeCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.analyze(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.analyze(bad)).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }

    // Multi-arg slots reject leading nullish, blank options overrides, sparse slots, and dirty objects
    for (const badArgs of [
      [null, safeBak],
      [undefined, safeBak],
      [safeBak, [undefined]],
      [safeBak, makeSparseOne()],
      [safeBak, { targetPath: "" }],
      [safeBak, { backupPath: "" }],
      [safeBak, nonPlainBak],
    ]) {
      expect(await adminApi.backup(...badArgs)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badAnArgs of [
      [null, "orders"],
      [undefined, "orders"],
      ["orders", [undefined]],
      ["orders", makeSparseOne()],
      ["orders", { table: "" }],
      ["main", { schema: "" }],
      ["orders", nonPlainAn],
      ["main", "orders", "extra"],
    ]) {
      expect(await adminApi.analyze(...badAnArgs)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
    expect(fs.existsSync(safeBak)).toBe(false);
  });

  it("supports container/positional parity, trailing optional nullish, geo.analyze isolation, and live symlink rejection", async () => {
    expect(isAdminAnalyzeMethod("analyze", "geo.analyze", "geo")).toBe(false);
    expect(isAdminAnalyzeMethod("analyze", "admin.analyze", "admin")).toBe(
      true,
    );

    const bak1 = path.join(tmpDir, "arr_obj.db");
    const bak2 = path.join(tmpDir, "arr_pair.db");
    const bak3 = path.join(tmpDir, "trail_undef.db");
    const bak4 = path.join(tmpDir, "lead_undef_opts.db");

    expect(await adminApi.backup([{ targetPath: bak1 }])).toMatchObject({
      success: true,
      path: bak1,
    });
    expect(await adminApi.backup([bak2, { targetPath: bak2 }])).toMatchObject({
      success: true,
      path: bak2,
    });
    expect(await adminApi.backup(bak3, undefined)).toMatchObject({
      success: true,
      path: bak3,
    });
    expect(
      await adminApi.backup(undefined, { targetPath: bak4 }),
    ).toMatchObject({ success: true, path: bak4 });

    expect(AnalyzeCodeModeValidationSchema.parse([])).toEqual({});
    expect(AnalyzeCodeModeValidationSchema.parse(["main"])).toEqual({
      schema: "main",
    });
    expect(
      AnalyzeCodeModeValidationSchema.parse(["main", "orders"]),
    ).toEqual({ schema: "main", table: "orders" });
    expect(
      AnalyzeCodeModeValidationSchema.parse(new Set(["orders"])),
    ).toEqual({ table: "orders" });
    expect(
      AnalyzeCodeModeValidationSchema.parse(new Map([["table", "orders"]])),
    ).toEqual({ table: "orders" });

    expect(await adminApi.analyze("main")).toMatchObject({
      success: true,
      message: "Table 'main' analyzed",
    });
    expect(await adminApi.analyze(["main"])).toMatchObject({
      success: true,
      message: "Table 'main' analyzed",
    });
    expect(await adminApi.analyze("orders", undefined)).toMatchObject({
      success: true,
      message: "Table 'orders' analyzed",
    });
    expect(await adminApi.analyze("orders", null)).toMatchObject({
      success: true,
      message: "Table 'orders' analyzed",
    });
    expect(
      await adminApi.analyze(undefined, "main", { table: "orders" }),
    ).toMatchObject({ success: true, message: "Table 'main.orders' analyzed" });

    // Live symlink inside same-dir mode must be rejected with SECURITY_ERROR
    const symTarget = path.join(tmpDir, "sym_target.db");
    const realLstatSync = fs.lstatSync;
    const lstatSpy = vi
      .spyOn(fs, "lstatSync")
      .mockImplementation((target, opts) => {
        if (String(target) === symTarget) {
          return { isSymbolicLink: () => true } as fs.Stats;
        }
        return opts !== undefined
          ? realLstatSync(target, opts)
          : realLstatSync(target);
      });
    expect(await adminApi.backup(symTarget)).toMatchObject({
      success: false,
      code: "SECURITY_ERROR",
      path: symTarget,
    });
    lstatSpy.mockRestore();

    // WASM parity via InMemoryTransport + Code Mode
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    const wasmServer = new McpServer({ name: "p3-wasm", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p3-wasm-c", version: "1.0.0" });
    const wasmApi = makeAdminBindings(wasmAdapter);

    try {
      await Promise.all([
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);
      expect(
        await callJsonTool(wasmClient, "sqlite_analyze", {
          table: "orders",
          schema: "main",
        }),
      ).toMatchObject({ success: true, message: "Table 'main.orders' analyzed" });
      expect(
        await wasmApi.backup({ targetPath: '""', target_path: bak1 }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmApi.backup([{ targetPath: bak1 }])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
        path: bak1,
      });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });
});
