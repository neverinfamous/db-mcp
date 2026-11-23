/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_dbstat` (`admin.dbstat`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  DbStatCodeModeValidationSchema,
  DbStatValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/dbstat-and-vtable.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { isAdminDbstatMethod } from "../../../../../src/codemode/normalization/groups/admin/dbstat-helpers.js";
import { runInReadonlyContext } from "../../../../../src/codemode/readonly-context.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminDbstatBindings = {
  dbstat: (...args: unknown[]) => Promise<Record<string, unknown>>;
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
  table = "orders";
}

function makeBindings(adapter: SqliteAdapter | TestAdapter): {
  admin: AdminDbstatBindings;
  roAdmin: AdminDbstatBindings;
} {
  const allTools = adapter.getToolDefinitions();
  const api = createSqliteApi(allTools, {
    timestamp: new Date(),
    requestId: "test-p3-dbstat",
    scopes: ["read", "write", "admin"],
  });
  const bindings = api.createSandboxBindings();

  const roApi = createSqliteApi(
    allTools,
    {
      timestamp: new Date(),
      requestId: "test-p3-dbstat-ro",
      scopes: ["read", "write", "admin"],
    },
    { readonly: true },
  );
  const roBindings = roApi.createSandboxBindings();
  wrapReadonlyGuards(roApi, allTools, roBindings, adapter);

  return {
    admin: bindings["admin"] as AdminDbstatBindings,
    roAdmin: roBindings["admin"] as AdminDbstatBindings,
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

describe("sqlite_dbstat Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let adminApi: AdminDbstatBindings;
  let roAdminApi: AdminDbstatBindings;

  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT)",
    );
    const created = makeBindings(adapter);
    adminApi = created.admin;
    roAdminApi = created.roAdmin;
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it("Invariant 1 & 3: rejects nullish/sparse-1/nested/cyclic containers, Symbols, and forbidden keys without stack overflow", async () => {
    const cyclicObj: Record<string, unknown> = { table: "orders" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("table", cyclicMap);

    const nullishOrSparse = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
    ];
    for (const c of nullishOrSparse) {
      for (const field of [
        "table",
        "tableName",
        "schema",
        "db",
        "limit",
        "maxRows",
        "summarize",
        "excludeSystemTables",
        "includeSystemTables",
      ] as const) {
        expect(
          DbStatCodeModeValidationSchema.safeParse({ [field]: c }).success,
          `CM field ${field}`,
        ).toBe(false);
        expect(
          DbStatValidationSchema.safeParse({ [field]: c }).success,
          `Direct field ${field}`,
        ).toBe(false);
      }
    }

    const badSingleInputs: unknown[] = [
      ...nullishOrSparse,
      [["orders"]],
      [new Set(["orders"])],
      new Set([["orders"]]),
      new Set([new Set(["orders"])]),
      [undefined, "orders"],
      ["orders", null],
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
    for (const bad of badSingleInputs) {
      expect(await adminApi.dbstat(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    expect(await adminApi.dbstat(["orders"], false)).toMatchObject({
      success: true,
    });

    for (const badMulti of [
      [[undefined], "orders"],
      ["orders", [undefined]],
      ["orders", [null]],
      [new Set([undefined]), "orders"],
      [new Set([null]), "orders"],
      ["orders", [["main"]]],
      ["orders", [new Set(["main"])]],
      [[["orders"]], false],
      [[new Set(["orders"])], false],
      [cyclicArray, false],
      ["orders", cyclicSet],
      ["orders", makeSparseOne()],
    ]) {
      expect(await adminApi.dbstat(...badMulti)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
  });

  it("Invariant 2 & 4: enforces canonical sentinels, key-order-independent Objects/Maps, and rejects blank overrides", async () => {
    const sentinels: unknown[] = ['""', "''", "[]", [], {}, false, 0];
    for (const s of sentinels) {
      expect(
        DbStatCodeModeValidationSchema.safeParse({
          table: s,
          tableName: "orders",
        }).success,
      ).toBe(false);
      expect(
        DbStatCodeModeValidationSchema.safeParse({
          schema: s,
          db: "main",
        }).success,
      ).toBe(false);
      expect(
        DbStatCodeModeValidationSchema.safeParse({
          limit: s,
          maxRows: 5,
        }).success,
      ).toBe(false);
    }

    // 0 and false are preserved as literal values (never ignored or defaulted)
    expect(await adminApi.dbstat(0)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    expect(await adminApi.dbstat(false)).toMatchObject({
      success: true,
    });
    expect(await adminApi.dbstat({ summarize: false, excludeSystemTables: false })).toMatchObject({
      success: true,
    });

    // Key-order independence across Objects & Maps
    for (const valid of [
      { tableName: "", table_name: "orders" },
      { table_name: "orders", tableName: "" },
      { maxRows: 5, max_rows: "5", table: "orders" },
      { max_rows: "5", maxRows: 5, table: "orders" },
      { excludeSystemTables: false, include_system: "yes" },
      { include_system: "yes", excludeSystemTables: false },
      { includeSystemTables: null, include_system_tables: true },
      { include_system_tables: true, includeSystemTables: null },
      new Map<string, unknown>([
        ["maxRows", 5],
        ["max_rows", "5"],
        ["table", "orders"],
      ]),
      new Map<string, unknown>([
        ["max_rows", "5"],
        ["maxRows", 5],
        ["table", "orders"],
      ]),
    ]) {
      expect(await adminApi.dbstat(valid)).toMatchObject({ success: true });
    }

    for (const conflict of [
      { maxRows: 5, max_rows: "" },
      { max_rows: "", maxRows: 5 },
      { tableName: "orders", table_name: '""' },
      { table_name: '""', tableName: "orders" },
      { includeSystemTables: true, include_system_tables: false },
      { include_system_tables: false, includeSystemTables: true },
      new Map<string, unknown>([
        ["maxRows", 5],
        ["max_rows", ""],
      ]),
      new Map<string, unknown>([
        ["max_rows", ""],
        ["maxRows", 5],
      ]),
    ]) {
      expect(await adminApi.dbstat(conflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Positional + blank options overrides & multi-record blank overrides rejected
    const badOverrides: unknown[][] = [
      ["orders", { table: "" }],
      ["orders", { tableName: "" }],
      ["orders", { table_name: "" }],
      ["", { table: "orders" }],
      ["main", { schema: "" }],
      ["main", { db: "   " }],
      ["orders", "", { schema: "main" }],
      ["orders", "main", { db: "" }],
      ["orders", 5, { limit: "" }],
      ["orders", 5, { maxRows: "" }],
      ["orders", false, { summarize: "" }],
      ["orders", false, { summary: "" }],
      ["orders", true, false, { excludeSystemTables: "" }],
      ["orders", true, false, { includeSystem: "" }],
      [{ table: "orders" }, { table: "" }],
      [{ table: "" }, { table: "orders" }],
      [{ table: "orders" }, { tableName: "" }],
      [{ tableName: "" }, { table: "orders" }],
      [{ schema: "main" }, { schema: "" }],
      [{ schema: "main" }, { db: "" }],
      [{ db: "" }, { schema: "main" }],
      [{ limit: 5 }, { limit: "" }],
      [{ limit: "" }, { limit: 5 }],
      [{ summarize: true }, { summarize: "" }],
      [{ excludeSystemTables: false }, { includeSystem: "" }],
    ];
    for (const args of badOverrides) {
      expect(await adminApi.dbstat(...args)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Single-record blank sibling + second valid record still succeeds
    expect(
      await adminApi.dbstat({ table: "orders", tableName: "" }, { limit: 5 }),
    ).toMatchObject({ success: true });
    expect(
      await adminApi.dbstat("orders", { tableName: "orders", tbl: "" }),
    ).toMatchObject({ success: true });
  });

  it("Invariant 5, 6 & 7: enforces group isolation, SQL/system-table security boundaries, readonly guards, and Native & WASM McpServer parity", async () => {
    expect(isAdminDbstatMethod("dbstat", undefined, "admin")).toBe(true);
    expect(isAdminDbstatMethod("dbstat", "admin.dbstat")).toBe(true);
    expect(isAdminDbstatMethod("dbstat", undefined, "stats")).toBe(false);
    expect(isAdminDbstatMethod("dbstat", "stats.dbstat", "stats")).toBe(false);
    expect(isAdminDbstatMethod("dbstat", undefined, "custom")).toBe(false);

    const customSet = new Set(["orders"]);
    expect(normalizeParams("dbstat", [customSet], "custom")).toEqual({
      table: customSet,
    });
    expect(normalizeParams("dbstat", [new Set(["orders"])], "admin")).toEqual({
      table: "orders",
    });
    expect(normalizeParams("dbstat", [true], "custom")).toEqual({
      table: true,
    });
    expect(normalizeParams("dbstat", [true], "admin")).toEqual({
      summarize: true,
    });
    expect(normalizeParams("dbstat", ["main"], "custom")).toEqual({
      table: "main",
    });
    expect(normalizeParams("dbstat", ["main"], "admin")).toEqual({
      schema: "main",
    });
    expect(normalizeParams("dbstat", ["main", "orders"], "custom")).toEqual({
      table: "main",
      summarize: "orders",
    });
    expect(normalizeParams("dbstat", ["main", "orders"], "admin")).toEqual({
      schema: "main",
      table: "orders",
    });

    // SQL injection & system-table contradictions
    expect(await adminApi.dbstat("orders; DROP TABLE orders;--")).toMatchObject({
      success: false,
      code: "TABLE_NOT_FOUND",
    });
    expect(await adminApi.dbstat("orders\x00evil")).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });
    expect(
      await adminApi.dbstat({ excludeSystemTables: true, includeSystem: true }),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });

    await runInReadonlyContext(async () => {
      expect(await roAdminApi.dbstat("orders")).toMatchObject({
        success: true,
      });
      expect(await roAdminApi.dbstat("orders", false, 5)).toMatchObject({
        success: true,
      });
    });

    // WASM McpServer + InMemoryTransport + createSqliteApi + fallback parity
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    const wasmServer = new McpServer({ name: "p3-wasm-dbstat", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({
      name: "p3-wasm-dbstat-client",
      version: "1.0.0",
    });
    const wasmBindings = makeBindings(wasmAdapter);

    try {
      await Promise.all([
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);

      const wasmSummaryRes = await callJsonTool(wasmClient, "sqlite_dbstat", {});
      expect(wasmSummaryRes["success"]).toBe(true);
      expect(typeof wasmSummaryRes["note"]).toBe("string");

      expect(
        await callJsonTool(wasmClient, "sqlite_dbstat", { table: "orders" }),
      ).toMatchObject({ success: true, table: "orders", rowCount: 0 });

      expect(
        await callJsonTool(wasmClient, "sqlite_dbstat", {
          table: "sqlite_schema",
        }),
      ).toMatchObject({ success: true, table: "sqlite_schema" });

      expect(
        await callJsonTool(wasmClient, "sqlite_dbstat", {
          table: "orders\x00evil",
        }),
      ).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });

      expect(await wasmBindings.admin.dbstat([undefined])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(
        await wasmBindings.admin.dbstat("orders", { tableName: "" }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      await runInReadonlyContext(async () => {
        expect(await wasmBindings.roAdmin.dbstat("orders")).toMatchObject({
          success: true,
          table: "orders",
        });
      });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });
});
