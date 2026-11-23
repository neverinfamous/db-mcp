/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_integrity_check` and `sqlite_optimize`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  IntegrityCheckCodeModeValidationSchema,
  IntegrityCheckValidationSchema,
  OptimizeCodeModeValidationSchema,
  OptimizeValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  isAdminIntegrityCheckMethod,
  isAdminOptimizeMethod,
} from "../../../../../src/codemode/normalization/groups/admin/integrity-optimize-helpers.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminIcOptBindings = {
  integrityCheck: (...args: unknown[]) => Promise<Record<string, unknown>>;
  check: (...args: unknown[]) => Promise<Record<string, unknown>>;
  optimize: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

const makeSparseOne = (): unknown[] => new Array<unknown>(1);
const makeSparseTwo = (first: unknown): unknown[] => {
  const arr = new Array<unknown>(2);
  arr[0] = first;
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
  tableName = "users";
  table = "orders";
}

function makeAdminBindings(
  adapter: SqliteAdapter | TestAdapter,
): AdminIcOptBindings {
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-p3-ic-opt",
    scopes: ["read", "write", "admin"],
  }).createSandboxBindings();
  return bindings["admin"] as AdminIcOptBindings;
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

describe("sqlite_integrity_check and sqlite_optimize Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let adminApi: AdminIcOptBindings;
  let roAdminApi: AdminIcOptBindings;

  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );

    const allTools = adapter.getToolDefinitions();
    adminApi = makeAdminBindings(adapter);
    const roApi = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "test-p3-ic-opt-ro",
      scopes: ["read", "write", "admin"],
    });
    const roBindings = roApi.createSandboxBindings();
    wrapReadonlyGuards(roApi, allTools, roBindings, adapter);
    roAdminApi = roBindings["admin"] as AdminIcOptBindings;
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it("rejects [undefined], [null], Set([undefined]), sparse-1, nested containers, and cyclic containers without stack overflow", async () => {
    const cyclicObj: Record<string, unknown> = { tableName: "users" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("tableName", cyclicMap);

    const nullishAndCyclicIc: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      makeSparseTwo("users"),
      [["users"]],
      [new Set(["users"])],
      [undefined, "users"],
      [null, "users"],
      ["users", undefined],
      ["users", null],
      new Set([null, "users"]),
      { tableName: [undefined] },
      { tableName: [null] },
      { maxErrors: [undefined] },
      { maxErrors: [null] },
      { limit: [undefined] },
      { limit: [null] },
      { max_errors: [undefined] },
      { schema: [undefined], tableName: "users" },
      { schema: [null], tableName: "users" },
      cyclicArray,
      cyclicSet,
      cyclicMap,
      cyclicObj,
      makeExtraPropArray(["users"]),
      makeExtraPropSet(["users"]),
      makeExtraPropMap([["tableName", "users"]]),
      makeSymbolRecord({ tableName: "users" }),
      makeForbiddenKeyRecord({ tableName: "users" }, "__proto__"),
      makeForbiddenKeyRecord({ tableName: "users" }, "constructor"),
      makeForbiddenKeyRecord({ tableName: "users" }, "prototype"),
      new CustomBox(),
    ];

    for (const bad of nullishAndCyclicIc) {
      expect(IntegrityCheckCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.integrityCheck(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.check(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    const nullishAndCyclicOpt: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      makeSparseTwo("orders"),
      [["orders"]],
      [new Set(["orders"])],
      [undefined, "orders"],
      [null, "orders"],
      ["orders", undefined],
      ["orders", null],
      new Set([null, "orders"]),
      { table: [undefined] },
      { table: [null] },
      { reindex: [undefined] },
      { reindex: [null] },
      { analyze: [undefined] },
      { analyze: [null] },
      { schema: [undefined], table: "orders" },
      { schema: [null], table: "orders" },
      cyclicArray,
      cyclicSet,
      cyclicMap,
      cyclicObj,
      makeExtraPropArray(["orders"]),
      makeExtraPropSet(["orders"]),
      makeExtraPropMap([["table", "orders"]]),
      makeSymbolRecord({ table: "orders" }),
      makeForbiddenKeyRecord({ table: "orders" }, "__proto__"),
      makeForbiddenKeyRecord({ table: "orders" }, "constructor"),
      makeForbiddenKeyRecord({ table: "orders" }, "prototype"),
      new CustomBox(),
    ];

    for (const bad of nullishAndCyclicOpt) {
      expect(OptimizeCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.optimize(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.optimize(bad)).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }

    // Multi-arg wrapped nullish containers must reject cleanly
    for (const badMultiIc of [
      ["users", [undefined]],
      ["users", [null]],
      [[undefined], "users"],
      [new Set([undefined]), "users"],
      ["users", cyclicArray],
      ["users", makeSparseOne()],
    ]) {
      expect(await adminApi.integrityCheck(...badMultiIc)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.check(...badMultiIc)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badMultiOpt of [
      ["orders", [undefined]],
      ["orders", [null]],
      [[undefined], "orders"],
      [new Set([undefined]), "orders"],
      ["orders", cyclicSet],
      ["orders", makeSparseOne()],
    ]) {
      expect(await adminApi.optimize(...badMultiOpt)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
  });

  it("handles key-order-independent snake_case collisions, canonical sentinels, and blank fallbacks", async () => {
    const sentinels = ['""', "''", "[]", [], {}, false, 0, [undefined], [null]];
    for (const s of sentinels) {
      for (const badIc of [
        { tableName: s, tbl: "users" },
        { tableName: s, table_name: "users" },
        { schema: s, db: "main", tableName: "users" },
      ]) {
        expect(IntegrityCheckValidationSchema.safeParse(badIc).success).toBe(
          false,
        );
        expect(
          IntegrityCheckCodeModeValidationSchema.safeParse(badIc).success,
        ).toBe(false);
        expect(await adminApi.integrityCheck(badIc)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      for (const badOpt of [
        { table: s, tbl: "orders" },
        { table: s, table_name: "orders" },
        { schema: s, db: "main", table: "orders" },
      ]) {
        expect(OptimizeValidationSchema.safeParse(badOpt).success).toBe(false);
        expect(OptimizeCodeModeValidationSchema.safeParse(badOpt).success).toBe(
          false,
        );
        expect(await adminApi.optimize(badOpt)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }
    }

    // Both key orders for snake_case collisions and quoted-empty conflicts
    for (const badIcSnake of [
      { tableName: "users", table_name: '""' },
      { table_name: '""', tableName: "users" },
      { tableName: '""', table_name: "users" },
      { table_name: "users", tableName: '""' },
      { maxErrors: 10, max_errors: '""' },
      { max_errors: '""', maxErrors: 10 },
      { maxErrors: '""', max_errors: 10 },
      { max_errors: 10, maxErrors: '""' },
      { maxErrors: 10, max_errors: 5 },
      { max_errors: 5, maxErrors: 10 },
      new Map<string, unknown>([
        ["tableName", "users"],
        ["table_name", '""'],
      ]),
      new Map<string, unknown>([
        ["table_name", '""'],
        ["tableName", "users"],
      ]),
    ]) {
      expect(await adminApi.integrityCheck(badIcSnake)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badOptSnake of [
      { table: "orders", table_name: '""' },
      { table_name: '""', table: "orders" },
      { tableName: "orders", table_name: '""' },
      { table_name: '""', tableName: "orders" },
      { indexName: "idx_orders_status", index_name: '""' },
      { index_name: '""', indexName: "idx_orders_status" },
      { tableName: "orders", table_name: "users" },
      { table_name: "users", tableName: "orders" },
      new Map<string, unknown>([
        ["tableName", "orders"],
        ["table_name", '""'],
      ]),
    ]) {
      expect(await adminApi.optimize(badOptSnake)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Unquoted blank fallbacks succeed in both key orders
    for (const goodIc of [
      { tableName: "", table_name: "users" },
      { table_name: "users", tableName: "" },
      { tableName: "users", table_name: "   " },
      { table_name: "   ", tableName: "users" },
      { maxErrors: "", max_errors: 5 },
      { max_errors: 5, maxErrors: "" },
      { maxErrors: 5, max_errors: "   " },
      { max_errors: "   ", maxErrors: 5 },
    ]) {
      expect(await adminApi.integrityCheck(goodIc)).toMatchObject({
        success: true,
        integrity: "ok",
      });
    }

    for (const goodOpt of [
      { tableName: "", table_name: "orders" },
      { table_name: "orders", tableName: "" },
      { tableName: "orders", table_name: "   " },
      { table_name: "   ", tableName: "orders" },
    ]) {
      expect(await adminApi.optimize(goodOpt)).toMatchObject({
        success: true,
        operations: ["analyzed orders"],
      });
    }
  });

  it("rejects positional + blank options overrides and enforces Code Mode group isolation", async () => {
    for (const badOverrideIc of [
      ["users", { tableName: "" }],
      ["users", { tbl: "" }],
      ["users", { table_name: "" }],
      ["main", { schema: "" }],
      ["main", { db: "   " }],
      [{ tableName: "users" }, { tableName: "" }],
    ]) {
      expect(await adminApi.integrityCheck(...badOverrideIc)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badOverrideOpt of [
      ["orders", { table: "" }],
      ["orders", { tbl: "" }],
      ["orders", { table_name: "" }],
      ["main", { schema: "" }],
      ["main", { db: "   " }],
      [{ table: "orders" }, { table: "" }],
    ]) {
      expect(await adminApi.optimize(...badOverrideOpt)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Matching valid options + trailing blank sibling inside the same object still works
    expect(
      await adminApi.integrityCheck("users", { tableName: "users", tbl: "" }),
    ).toMatchObject({ success: true, integrity: "ok" });
    expect(await adminApi.optimize("orders", undefined, false)).toMatchObject({
      success: true,
      operations: [],
    });

    // Group isolation on Code Mode dispatch
    expect(isAdminIntegrityCheckMethod("check", "core.check", "core")).toBe(
      false,
    );
    expect(
      isAdminIntegrityCheckMethod("integrityCheck", "custom.integrityCheck", "custom"),
    ).toBe(false);
    expect(isAdminIntegrityCheckMethod("check", "admin.check", "admin")).toBe(
      true,
    );
    expect(isAdminOptimizeMethod("optimize", "custom.optimize", "custom")).toBe(
      false,
    );
    expect(isAdminOptimizeMethod("optimize", "admin.optimize", "admin")).toBe(
      true,
    );
    expect(normalizeParams("optimize", ["true"], "custom")).toEqual({
      table: "true",
    });
    expect(normalizeParams("optimize", ["true"], "admin")).toEqual({
      reindex: "true",
    });
    expect(normalizeParams("check", ["10"], "custom")).toEqual({
      tableName: "10",
    });
    expect(normalizeParams("check", ["10"], "admin")).toEqual({
      maxErrors: "10",
    });
    expect(normalizeParams("optimize", ["orders", "main"], "custom")).toEqual({
      table: "orders",
      reindex: "main",
    });
    expect(normalizeParams("optimize", ["orders", "main"], "admin")).toEqual({
      table: "orders",
      schema: "main",
    });
  });

  it("maintains Native & WASM McpServer + Code Mode parity on Pass 3 hardening cases", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );

    const wasmServer = new McpServer({
      name: "p3-wasm-ic-opt",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p3-wasm-client", version: "1.0.0" });
    const wasmApi = makeAdminBindings(wasmAdapter);

    try {
      await Promise.all([
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);

      expect(
        await callJsonTool(wasmClient, "sqlite_integrity_check", {
          tableName: "users",
          maxErrors: 5,
        }),
      ).toMatchObject({ success: true, integrity: "ok", errorCount: 0 });
      expect(
        await callJsonTool(wasmClient, "sqlite_optimize", {
          table: "orders",
          reindex: true,
          analyze: false,
        }),
      ).toMatchObject({ success: true, operations: ["reindexed orders"] });

      expect(await wasmApi.integrityCheck([undefined])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.optimize([null])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(
        await wasmApi.integrityCheck({ tableName: "users", table_name: '""' }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await wasmApi.optimize({ table_name: '""', tableName: "orders" }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await wasmApi.integrityCheck("users", { tableName: "" }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await wasmApi.optimize("orders", { table: "" }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await wasmApi.check({ table_name: "users", max_errors: "5" }),
      ).toMatchObject({ success: true, integrity: "ok" });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });
});
