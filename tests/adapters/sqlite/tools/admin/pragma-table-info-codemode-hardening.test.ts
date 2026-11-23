/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_pragma_table_info` (`admin.pragmaTableInfo` / `admin.tableInfo`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  PragmaTableInfoCodeModeValidationSchema,
  PragmaTableInfoValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  assertBlankPositionalDoesNotConflict,
  mergePragmaOptionRecords,
  normalizePragmaObjectArg,
} from "../../../../../src/codemode/normalization/groups/admin/pragma-optimize-helpers.js";
import { isAdminPragmaTableInfoMethod } from "../../../../../src/codemode/normalization/groups/admin/pragma-table-info-helpers.js";
import { runInReadonlyContext } from "../../../../../src/codemode/readonly-context.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminTiBindings = {
  pragmaTableInfo: (...args: unknown[]) => Promise<Record<string, unknown>>;
  tableInfo: (...args: unknown[]) => Promise<Record<string, unknown>>;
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
  admin: AdminTiBindings;
  roAdmin: AdminTiBindings;
} {
  const allTools = adapter.getToolDefinitions();
  const api = createSqliteApi(allTools, {
    timestamp: new Date(),
    requestId: "test-p3-ti",
    scopes: ["read", "write", "admin"],
  });
  const bindings = api.createSandboxBindings();

  const roApi = createSqliteApi(
    allTools,
    {
      timestamp: new Date(),
      requestId: "test-p3-ti-ro",
      scopes: ["read", "write", "admin"],
    },
    { readonly: true },
  );
  const roBindings = roApi.createSandboxBindings();
  wrapReadonlyGuards(roApi, allTools, roBindings, adapter);

  return {
    admin: bindings["admin"] as AdminTiBindings,
    roAdmin: roBindings["admin"] as AdminTiBindings,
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

describe("sqlite_pragma_table_info Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let adminApi: AdminTiBindings;
  let roAdminApi: AdminTiBindings;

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
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse({ table: c }).success,
      ).toBe(false);
      expect(
        PragmaTableInfoValidationSchema.safeParse({ table: c }).success,
      ).toBe(false);
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse({
          table: "orders",
          tableName: c,
        }).success,
      ).toBe(false);
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse({
          table: "orders",
          schema: c,
        }).success,
      ).toBe(false);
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
      expect(await adminApi.pragmaTableInfo(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.tableInfo(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    expect(await adminApi.pragmaTableInfo(["orders"], "main")).toMatchObject({
      success: true,
      table: "orders",
    });

    for (const badMulti of [
      [[undefined], "orders"],
      ["orders", [undefined]],
      ["orders", [null]],
      [new Set([undefined]), "orders"],
      [new Set([null]), "orders"],
      ["orders", [["main"]]],
      ["orders", [new Set(["main"])]],
      [[["orders"]], "main"],
      [[new Set(["orders"])], "main"],
      [cyclicArray, "main"],
      ["orders", cyclicSet],
      ["orders", makeSparseOne()],
    ]) {
      expect(await adminApi.pragmaTableInfo(...badMulti)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.tableInfo(...badMulti)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
  });

  it("Invariant 2 & 4: enforces canonical sentinels, key-order-independent Objects/Maps, re-exports, and rejects blank overrides", async () => {
    const sentinels: unknown[] = ['""', "''", "[]", [], {}, false, 0];
    for (const s of sentinels) {
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse({
          table: s,
          tableName: "orders",
        }).success,
      ).toBe(false);
      expect(
        PragmaTableInfoCodeModeValidationSchema.safeParse({
          table: "orders",
          schema: s,
          db: "main",
        }).success,
      ).toBe(false);
    }

    // Re-exports from pragma-optimize-helpers / pragma-record-helpers work seamlessly
    expect(typeof normalizePragmaObjectArg).toBe("function");
    expect(typeof mergePragmaOptionRecords).toBe("function");
    expect(typeof assertBlankPositionalDoesNotConflict).toBe("function");

    // Key-order independence across Objects and Maps
    for (const valid of [
      { tableName: "", table_name: "orders" },
      { table_name: "orders", tableName: "" },
      { tableName: "orders", table_name: "   " },
      { table_name: "   ", tableName: "orders" },
      { table: "orders", db: "", schema: "main" },
      { db: "", schema: "main", table: "orders" },
      new Map<string, unknown>([
        ["tableName", ""],
        ["table_name", "orders"],
      ]),
      new Map<string, unknown>([
        ["table_name", "orders"],
        ["tableName", ""],
      ]),
      new Map<string, unknown>([
        ["db", ""],
        ["schema", "main"],
        ["table", "orders"],
      ]),
    ]) {
      expect(await adminApi.pragmaTableInfo(valid)).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await adminApi.tableInfo(valid)).toMatchObject({
        success: true,
        table: "orders",
      });
    }

    for (const conflict of [
      { tableName: "orders", table_name: "items" },
      { table_name: "items", tableName: "orders" },
      { tableName: "orders", table_name: '""' },
      { table_name: '""', tableName: "orders" },
      { tableName: '""', table_name: "orders" },
      { table_name: "orders", tableName: '""' },
      new Map<string, unknown>([
        ["tableName", "orders"],
        ["table_name", "items"],
      ]),
      new Map<string, unknown>([
        ["table_name", '""'],
        ["tableName", "orders"],
      ]),
    ]) {
      expect(await adminApi.pragmaTableInfo(conflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.tableInfo(conflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Positional + blank options overrides & multi-record blank overrides rejected
    const badOverrides: unknown[][] = [
      ["orders", { table: "" }],
      ["orders", { tableName: "" }],
      ["orders", { table_name: "" }],
      ["orders", { tbl: "   " }],
      ["", { table: "orders" }],
      ["orders", "main", { schema: "" }],
      ["orders", "main", { db: "   " }],
      ["orders", "", { schema: "main" }],
      ["main", { schema: "" }],
      ["main", { db: "   " }],
      [{ table: "orders" }, { table: "" }],
      [{ table: "" }, { table: "orders" }],
      [{ table: "orders" }, { tableName: "" }],
      [{ tableName: "" }, { table: "orders" }],
      [{ table: "orders", schema: "main" }, { schema: "" }],
      [{ table: "orders", schema: "main" }, { db: "" }],
      [{ table: "orders", db: "" }, { schema: "main" }],
    ];
    for (const args of badOverrides) {
      expect(await adminApi.pragmaTableInfo(...args)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.tableInfo(...args)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Single-record blank sibling + second valid record still succeeds
    expect(
      await adminApi.pragmaTableInfo(
        { table: "orders", tableName: "" },
        { db: "main" },
      ),
    ).toMatchObject({ success: true, table: "orders" });
    expect(
      await adminApi.tableInfo("orders", { tableName: "orders", tbl: "" }),
    ).toMatchObject({ success: true, table: "orders" });
  });

  it("Invariant 5, 6 & 7: enforces group isolation, SQL identifier security, readonly guards, and Native & WASM McpServer parity", async () => {
    expect(isAdminPragmaTableInfoMethod("pragmaTableInfo", undefined, "admin")).toBe(true);
    expect(isAdminPragmaTableInfoMethod("tableInfo", "admin.tableInfo")).toBe(true);
    expect(isAdminPragmaTableInfoMethod("tableInfo", undefined, "schema")).toBe(false);
    expect(isAdminPragmaTableInfoMethod("tableInfo", "schema.tableInfo", "schema")).toBe(false);
    expect(isAdminPragmaTableInfoMethod("pragmaTableInfo", undefined, "core")).toBe(false);
    expect(isAdminPragmaTableInfoMethod("pragmaTableInfo", "custom.pragmaTableInfo")).toBe(false);

    const customSet = new Set(["orders"]);
    expect(normalizeParams("tableInfo", [customSet], "custom")).toEqual({
      table: customSet,
    });
    expect(normalizeParams("tableInfo", [new Set(["orders"])], "admin")).toEqual({
      table: "orders",
    });
    expect(normalizeParams("tableInfo", ["main", "orders"], "schema")).toEqual({
      table: "main",
      schema: "orders",
    });
    expect(normalizeParams("tableInfo", ["main", "orders"], "admin")).toEqual({
      schema: "main",
      table: "orders",
    });
    expect(normalizeParams("pragmaTableInfo", ["main", "orders"], "custom")).toEqual({
      table: "main",
      schema: "orders",
    });

    // SQL injection & malformed identifier guards
    expect(await adminApi.pragmaTableInfo("orders; DROP TABLE orders;--")).toMatchObject({
      success: false,
      code: "TABLE_NOT_FOUND",
    });
    expect(await adminApi.pragmaTableInfo("orders\x00evil")).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });
    expect(await adminApi.pragmaTableInfo({ table: "orders", schema: "main." })).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });

    await runInReadonlyContext(async () => {
      expect(await roAdminApi.pragmaTableInfo("orders")).toMatchObject({
        success: true,
        table: "orders",
      });
      expect(await roAdminApi.tableInfo("main", "orders")).toMatchObject({
        success: true,
        table: "orders",
      });
    });

    // WASM McpServer + InMemoryTransport + createSqliteApi + readonly parity
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    const wasmServer = new McpServer({ name: "p3-wasm-ti", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p3-wasm-ti-client", version: "1.0.0" });
    const wasmBindings = makeBindings(wasmAdapter);

    try {
      await Promise.all([
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);

      expect(
        await callJsonTool(wasmClient, "sqlite_pragma_table_info", {
          table: "orders",
          schema: "main",
        }),
      ).toMatchObject({ success: true, table: "orders" });
      expect(
        await callJsonTool(wasmClient, "sqlite_pragma_table_info", {
          table: "orders\x00evil",
        }),
      ).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });

      expect(await wasmBindings.admin.pragmaTableInfo([undefined])).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(
        await wasmBindings.admin.tableInfo("orders", { tableName: "" }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      await runInReadonlyContext(async () => {
        expect(await wasmBindings.roAdmin.pragmaTableInfo("orders")).toMatchObject({
          success: true,
          table: "orders",
        });
        expect(await wasmBindings.roAdmin.tableInfo("main", "orders")).toMatchObject({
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
