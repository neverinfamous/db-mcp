/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_index_stats` and `sqlite_pragma_database_list`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import { runWithAuthContext } from "../../../../../src/auth/auth-context.js";
import {
  IndexStatsCodeModeValidationSchema,
  IndexStatsValidationSchema,
  PragmaDatabaseListValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import {
  clearToolScopes,
  registerToolScopes,
} from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  isAdminIndexStatsMethod,
  isAdminPragmaDatabaseListMethod,
} from "../../../../../src/codemode/normalization/groups/admin/index-stats-helpers.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminIdxDbListBindings = {
  indexStats: (...args: unknown[]) => Promise<Record<string, unknown>>;
  pragmaDatabaseList: (...args: unknown[]) => Promise<Record<string, unknown>>;
  databaseList: (...args: unknown[]) => Promise<Record<string, unknown>>;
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
  table = "orders";
  excludeSystemIndexes = false;
}

function makeAdminBindings(
  adapter: SqliteAdapter | TestAdapter,
  scopes: string[] = ["read", "write", "admin"],
): AdminIdxDbListBindings {
  const nowSec = Math.floor(Date.now() / 1000);
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-p3-idx-dblist",
    auth: {
      sub: "test-user",
      scopes,
      exp: nowSec + 3600,
      iat: nowSec,
    },
  }).createSandboxBindings();
  return bindings["admin"] as AdminIdxDbListBindings;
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

describe("sqlite_index_stats and sqlite_pragma_database_list Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let adminApi: AdminIdxDbListBindings;
  let roAdminApi: AdminIdxDbListBindings;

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
    await adapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );

    const allTools = adapter.getToolDefinitions();
    adminApi = makeAdminBindings(adapter);
    const roApi = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "test-p3-idx-dblist-ro",
      scopes: ["read", "write", "admin"],
    });
    const roBindings = roApi.createSandboxBindings();
    wrapReadonlyGuards(roApi, allTools, roBindings, adapter);
    roAdminApi = roBindings["admin"] as AdminIdxDbListBindings;
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it("rejects [undefined], [null], Set([undefined]), Set([null]), sparse-1, nested containers, and cyclic 1-element containers without stack overflow", async () => {
    const cyclicObj: Record<string, unknown> = { table: "orders" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("table", cyclicMap);

    const badSingleIdx: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      makeSparseTwo("orders"),
      [["orders"]],
      [new Set(["orders"])],
      new Set([["orders"]]),
      new Set([new Set(["orders"])]),
      [[]],
      [new Set()],
      [undefined, "orders"],
      [null, "orders"],
      ["orders", undefined],
      ["orders", null],
      new Set([null, "orders"]),
      { table: [undefined] },
      { table: [null] },
      { table: new Set([undefined]) },
      { table: new Set([null]) },
      { schema: [undefined], table: "orders" },
      { schema: [null], table: "orders" },
      { excludeSystemIndexes: [undefined] },
      { excludeSystemIndexes: [null] },
      { excludeSystemIndexes: new Set([undefined]) },
      { excludeSystemIndexes: new Set([null]) },
      { exclude_system_indexes: [undefined] },
      { includeSystemIndexes: [undefined] },
      { includeSystemIndexes: [null] },
      { include_system: new Set([null]) },
      { excludeSystemIndexes: [null], includeSystemIndexes: true },
      { includeSystemIndexes: [null], includeSystem: true },
      { includeSystem: true, includeSystemIndexes: [undefined] },
      { excludeSystem: false, excludeSystemIndexes: [undefined] },
      cyclicArray,
      cyclicSet,
      cyclicMap,
      cyclicObj,
      [cyclicArray],
      new Set([cyclicSet]),
      makeExtraPropArray(["orders"]),
      makeExtraPropSet(["orders"]),
      makeExtraPropMap([["table", "orders"]]),
      makeSymbolRecord({ table: "orders" }),
      makeForbiddenKeyRecord({ table: "orders" }, "__proto__"),
      makeForbiddenKeyRecord({ table: "orders" }, "constructor"),
      makeForbiddenKeyRecord({ table: "orders" }, "prototype"),
      new CustomBox(),
    ];

    for (const bad of badSingleIdx) {
      expect(IndexStatsCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.indexStats(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.indexStats(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    const badSingleDbList: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      [["main"]],
      [new Set(["main"])],
      cyclicArray,
      cyclicSet,
      cyclicMap,
      cyclicObj,
      makeExtraPropArray([]),
      makeExtraPropSet([]),
      makeExtraPropMap([]),
      makeSymbolRecord({}),
      makeForbiddenKeyRecord({}, "__proto__"),
      makeForbiddenKeyRecord({}, "constructor"),
      makeForbiddenKeyRecord({}, "prototype"),
      new CustomBox(),
    ];

    for (const bad of badSingleDbList) {
      expect(
        PragmaDatabaseListValidationSchema.safeParse(bad).success,
      ).toBe(false);
      expect(await adminApi.pragmaDatabaseList(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.databaseList(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badMultiIdx of [
      ["orders", [undefined]],
      ["orders", [null]],
      [[undefined], "orders"],
      [new Set([undefined]), "orders"],
      ["orders", new Set([null])],
      ["orders", [["main"]]],
      [[["orders"]], "main"],
      [[new Set(["orders"])], "main"],
      ["orders", cyclicArray],
      ["orders", cyclicSet],
      ["orders", makeSparseOne()],
      ["orders", { schema: [undefined] }],
      ["orders", { excludeSystemIndexes: [null] }],
      [false, [undefined]],
    ]) {
      expect(await adminApi.indexStats(...badMultiIdx)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
  });

  it("handles key-order-independent snake_case collisions, canonical sentinels, and blank fallbacks across objects and Maps", async () => {
    const sentinels = ['""', "''", "[]", [], {}, false, 0, [undefined], [null]];
    for (const s of sentinels) {
      for (const badIdx of [
        { table: s, tbl: "orders" },
        { table: s, table_name: "orders" },
        { tableName: s, table_name: "orders" },
        { schema: s, db: "main", table: "orders" },
        { excludeSystemIndexes: s, includeSystemIndexes: false },
        { excludeSystemIndexes: s, excludeSystem: true },
      ]) {
        expect(IndexStatsValidationSchema.safeParse(badIdx).success).toBe(
          false,
        );
        expect(
          IndexStatsCodeModeValidationSchema.safeParse(badIdx).success,
        ).toBe(false);
        expect(await adminApi.indexStats(badIdx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }
    }

    for (const badSnake of [
      { table: "orders", table_name: '""' },
      { table_name: '""', table: "orders" },
      { tableName: "orders", table_name: '""' },
      { table_name: '""', tableName: "orders" },
      { tableName: "orders", table_name: "users" },
      { table_name: "users", tableName: "orders" },
      { excludeSystemIndexes: false, exclude_system_indexes: '""' },
      { exclude_system_indexes: '""', excludeSystemIndexes: false },
      { excludeSystemIndexes: false, exclude_system_indexes: "" },
      { exclude_system_indexes: "", excludeSystemIndexes: false },
      { excludeSystemIndexes: "", exclude_system_indexes: false },
      { exclude_system_indexes: false, excludeSystemIndexes: "" },
      { excludeSystem: false, exclude_system: true },
      { exclude_system: true, excludeSystem: false },
      { includeSystem: false, include_system: true },
      { include_system: true, includeSystem: false },
      { exclude_system: "yes", include_system: "yes" },
      { include_system_indexes: "yes", include_system: "no" },
      { include_system: "no", include_system_indexes: "yes" },
      new Map<string, unknown>([
        ["tableName", "orders"],
        ["table_name", '""'],
      ]),
      new Map<string, unknown>([
        ["table_name", '""'],
        ["tableName", "orders"],
      ]),
      new Map<string, unknown>([
        ["tableName", "orders"],
        ["table_name", "users"],
      ]),
      new Map<string, unknown>([
        ["table_name", "users"],
        ["tableName", "orders"],
      ]),
      new Map<string, unknown>([
        ["excludeSystem", false],
        ["exclude_system", true],
      ]),
    ]) {
      expect(await adminApi.indexStats(badSnake)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const goodSnake of [
      { tableName: "", table_name: "orders" },
      { table_name: "orders", tableName: "" },
      { tableName: "orders", table_name: "   " },
      { table_name: "   ", tableName: "orders" },
      { tableName: null, table_name: "orders" },
      { table_name: undefined, tableName: "orders" },
      { excludeSystemIndexes: null, include_system_indexes: "yes" },
      { include_system_indexes: "yes", excludeSystemIndexes: null },
      { excludeSystem: false, exclude_system: "no" },
      { exclude_system: "no", excludeSystem: false },
      new Map<string, unknown>([
        ["tableName", ""],
        ["table_name", "orders"],
      ]),
      new Map<string, unknown>([
        ["table_name", "orders"],
        ["tableName", "   "],
      ]),
    ]) {
      expect(await adminApi.indexStats(goodSnake)).toMatchObject({
        success: true,
      });
    }
  });

  it("rejects positional + blank options overrides and multi-record blank overrides", async () => {
    for (const badOverride of [
      ["orders", { table: "" }],
      ["orders", { tbl: "" }],
      ["orders", { table_name: "" }],
      ["orders", { tableName: "   " }],
      ["orders", new Map([["table", ""]])],
      ["main", { schema: "" }],
      ["main", { db: "   " }],
      [false, { excludeSystemIndexes: "" }],
      [false, { exclude_system_indexes: "" }],
      [false, { includeSystem: "" }],
      [{ table: "orders" }, { table: "" }],
      [{ table: "" }, { table: "orders" }],
      [{ table: "orders" }, { tbl: "" }],
      [{ tbl: "" }, { table: "orders" }],
      [{ table: "orders" }, { table_name: "" }],
      [{ schema: "main" }, { schema: "" }],
      [{ schema: "main" }, { db: "" }],
      [{ db: "" }, { schema: "main" }],
      [{ excludeSystemIndexes: false }, { excludeSystemIndexes: "" }],
      [{ excludeSystemIndexes: false }, { excludeSystem: "" }],
      [["orders", { table: "" }]],
      [new Set(["orders", { table: "" }])],
      [[{ table: "orders" }, { table: "" }]],
    ]) {
      expect(await adminApi.indexStats(...badOverride)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Matching valid options + trailing blank sibling inside the same object still works
    expect(
      await adminApi.indexStats("orders", { table: "orders", tbl: "" }),
    ).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ name: "idx_orders_status" })],
    });
    expect(
      await adminApi.indexStats({ table: "orders", tbl: "" }, { schema: "main" }),
    ).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ name: "idx_orders_status" })],
    });
    expect(
      await adminApi.indexStats({ table: "orders" }, { table: "  orders  " }),
    ).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ name: "idx_orders_status" })],
    });
  });

  it("enforces strict admin group isolation and readonly/scope guards", async () => {
    expect(isAdminIndexStatsMethod("indexStats", "core.indexStats", "core")).toBe(
      false,
    );
    expect(
      isAdminIndexStatsMethod("indexStats", "introspection.indexStats", "introspection"),
    ).toBe(false);
    expect(
      isAdminIndexStatsMethod("indexStats", "custom.indexStats", "custom"),
    ).toBe(false);
    expect(
      isAdminIndexStatsMethod("indexStats", "admin.indexStats", "admin"),
    ).toBe(true);

    expect(
      isAdminPragmaDatabaseListMethod("databaseList", "core.databaseList", "core"),
    ).toBe(false);
    expect(
      isAdminPragmaDatabaseListMethod(
        "pragmaDatabaseList",
        "monitoring.pragmaDatabaseList",
        "monitoring",
      ),
    ).toBe(false);
    expect(
      isAdminPragmaDatabaseListMethod(
        "databaseList",
        "admin.databaseList",
        "admin",
      ),
    ).toBe(true);

    // Sibling groups are never hijacked by admin normalizers
    expect(normalizeParams("indexStats", ["false"], "custom")).toEqual({
      table: "false",
    });
    expect(normalizeParams("indexStats", ["false"], "admin")).toEqual({
      excludeSystemIndexes: false,
    });
    expect(normalizeParams("indexStats", ["orders", "main"], "custom")).toEqual({
      table: "orders",
      excludeSystemIndexes: "main",
    });
    expect(normalizeParams("indexStats", ["orders", "main"], "admin")).toEqual({
      table: "orders",
      schema: "main",
    });
    expect(normalizeParams("indexes", [false], "schema")).toEqual({
      excludeSystemIndexes: false,
    });
    expect(normalizeParams("indexes", [false], "introspection")).toEqual({
      excludeSystemTables: false,
    });
    expect(normalizeParams("databaseList", [{ a_b: 1 }], "custom")).toEqual({
      aB: 1,
    });
    expect(normalizeParams("databaseList", [{ a_b: 1 }], "admin")).toEqual({
      a_b: 1,
    });

    // Scope and readonly guard verification
    expect(await roAdminApi.indexStats("orders")).toMatchObject({
      success: true,
      indexes: [expect.objectContaining({ name: "idx_orders_status" })],
    });
    expect(await roAdminApi.pragmaDatabaseList()).toMatchObject({
      success: true,
    });
    expect(await roAdminApi.databaseList()).toMatchObject({
      success: true,
    });

    const writeOnlyAdmin = makeAdminBindings(adapter, ["write"]);
    expect(await writeOnlyAdmin.indexStats("orders")).toMatchObject({
      success: false,
      code: "INSUFFICIENT_SCOPE",
    });

    registerToolScopes(
      new Map([
        ["sqlite_index_stats", ["read"]],
        ["sqlite_pragma_database_list", ["read"]],
      ]),
    );
    const readScopedAdmin = makeAdminBindings(adapter, ["read"]);
    expect(await readScopedAdmin.indexStats("orders")).toMatchObject({
      success: true,
    });
    expect(await readScopedAdmin.pragmaDatabaseList()).toMatchObject({
      success: true,
    });
    expect(await readScopedAdmin.databaseList()).toMatchObject({
      success: true,
    });

    const deniedAdmin = makeAdminBindings(adapter, []);
    expect(await deniedAdmin.indexStats("orders")).toMatchObject({
      success: false,
      code: "INSUFFICIENT_SCOPE",
    });
    expect(await deniedAdmin.pragmaDatabaseList()).toMatchObject({
      success: false,
      code: "INSUFFICIENT_SCOPE",
    });
    expect(await deniedAdmin.databaseList()).toMatchObject({
      success: false,
      code: "INSUFFICIENT_SCOPE",
    });
  });

  it("maintains Native & WASM McpServer + InMemoryTransport + Code Mode parity on Pass 3 hardening cases", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );

    const wasmServer = new McpServer({
      name: "p3-wasm-idx-dblist",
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
    const wasmClient = new Client({
      name: "p3-wasm-client",
      version: "1.0.0",
    });
    const wasmApi = makeAdminBindings(wasmAdapter);

    try {
      await Promise.all([
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);

      expect(
        await callJsonTool(wasmClient, "sqlite_pragma_database_list", {}),
      ).toMatchObject({ success: true });
      expect(
        await callJsonTool(wasmClient, "sqlite_index_stats", {
          table: "orders",
        }),
      ).toMatchObject({
        success: true,
        indexes: [expect.objectContaining({ name: "idx_orders_status" })],
      });

      expect(await wasmApi.indexStats([undefined])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.indexStats([null])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.indexStats([["orders"]])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.indexStats("orders", { table: "" })).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(
        await wasmApi.indexStats({ table: "orders" }, { table: "" }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.databaseList()).toMatchObject({ success: true });
      expect(await wasmApi.pragmaDatabaseList([undefined])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });

  it("redacts database file paths in sqlite_pragma_database_list for authenticated non-admin callers (D-M5)", async () => {
    const tmpDir = fs.mkdtempSync(
      path.join(os.tmpdir(), `db-mcp-dblist-${crypto.randomUUID()}-`),
    );
    const dbPath = path.join(tmpDir, "secret.db");
    const fileAdapter = createTestAdapter();
    try {
      await fileAdapter.connect({ type: "sqlite", connectionString: dbPath });
      const dbListTool = fileAdapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_pragma_database_list");
      expect(dbListTool).toBeDefined();

      const ctx = { timestamp: new Date(), requestId: "dblist-redact-test" };
      const redacted = (await runWithAuthContext(
        { authenticated: true, scopes: ["read"] },
        () => dbListTool!.handler({}, ctx),
      )) as {
        success: boolean;
        configuredPath?: string;
        databases?: Array<{ name: string; file: string }>;
      };
      expect(redacted.success).toBe(true);
      expect(redacted.configuredPath).toBe("<redacted>");

      const full = (await runWithAuthContext(
        { authenticated: true, scopes: ["read", "admin"] },
        () => dbListTool!.handler({}, ctx),
      )) as {
        success: boolean;
        configuredPath?: string;
      };
      expect(full.success).toBe(true);
      expect(full.configuredPath).toBe(dbPath);
    } finally {
      await fileAdapter.disconnect();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
