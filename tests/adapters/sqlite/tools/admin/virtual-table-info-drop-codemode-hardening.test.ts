/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Container, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_virtual_table_info` and `sqlite_drop_virtual_table`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  DropVirtualTableCodeModeValidationSchema,
  DropVirtualTableValidationSchema,
  VirtualTableInfoCodeModeValidationSchema,
  VirtualTableInfoValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import {
  DropIfExistsField,
  DropIgnoreMissingField,
  vtableInfoDropTableField,
} from "../../../../../src/adapters/sqlite/schemas/virtual/vtable-info-drop-preprocess.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { cleanupCodeMode } from "../../../../../src/adapters/sqlite/tools/codemode.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  isAdminDropVirtualTableMethod,
  isAdminVirtualTableInfoMethod,
} from "../../../../../src/codemode/normalization/groups/admin/vtable-info-drop-helpers.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomVtableBox {
  tableName = "vt_custom";
  schema = "main";
  ifExists = true;
}

const makeSparseOne = (): unknown[] => new Array<unknown>(1);

function makeSparseTwo(first: unknown, second: unknown, putAtZero: boolean): unknown[] {
  const arr = new Array<unknown>(2);
  if (putAtZero) {
    arr[0] = first;
  } else {
    arr[1] = second;
  }
  return arr;
}

const makeExtraPropArray = (items: readonly unknown[]): unknown[] =>
  Object.defineProperty([...items], "polluted", { value: true, enumerable: true });

const makeExtraPropSet = (items: readonly unknown[]): Set<unknown> =>
  Object.defineProperty(new Set<unknown>(items), "polluted", {
    value: true,
    enumerable: true,
  });

const makeExtraPropMap = (entries: readonly [unknown, unknown][]): Map<unknown, unknown> =>
  Object.defineProperty(new Map<unknown, unknown>(entries), "polluted", {
    value: true,
    enumerable: true,
  });

const makeSymbolRecord = (seed: Record<string, unknown>): Record<string, unknown> =>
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

async function invokeAdminMethod(
  adminObj: unknown,
  method: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  if (!isRecord(adminObj)) {
    throw new Error("Expected admin API object");
  }
  const fn: unknown = Reflect.get(adminObj, method);
  if (typeof fn !== "function") {
    throw new Error(`Missing admin method ${method}`);
  }
  const out: unknown = await (fn as (...callArgs: unknown[]) => Promise<unknown>).apply(
    adminObj,
    args,
  );
  if (!isRecord(out)) {
    throw new Error(`Non-object response from ${method}`);
  }
  return out;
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
    if (isRecord(item) && item["type"] === "text" && typeof item["text"] === "string") {
      const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(item["text"]);
      const parsed: unknown = JSON.parse(match?.[1] ?? item["text"]);
      if (isRecord(parsed)) return parsed;
    }
  }
  throw new Error(`Expected JSON response from ${name}`);
}

async function createAdminMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  name: string,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const server = new McpServer({ name, version: "1.0.0" });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("admin"));
  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await Promise.allSettled([client.close(), server.close()]);
    },
  };
}

function expectValidationFail(res: Record<string, unknown>): void {
  expect(res["success"]).toBe(false);
  expect(res["code"]).toBe("VALIDATION_ERROR");
  expect(String(res["error"] ?? "")).not.toContain("received symbol");
}

describe("sqlite_virtual_table_info & sqlite_drop_virtual_table Pass 3 hardening", () => {
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  let nativeClient: Client;
  let wasmClient: Client;
  let closeNative: () => Promise<void>;
  let closeWasm: () => Promise<void>;
  let nativeAdmin: Record<string, unknown>;
  let wasmAdmin: Record<string, unknown>;
  let nativeReadonlyAdmin: Record<string, unknown>;
  let wasmReadonlyAdmin: Record<string, unknown>;

  beforeAll(async () => {
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    await nativeAdapter.executeWriteQuery("CREATE TABLE base_tbl (id INTEGER PRIMARY KEY, body TEXT)");
    await nativeAdapter.executeWriteQuery("CREATE VIEW base_view AS SELECT id, body FROM base_tbl");
    await nativeAdapter.executeWriteQuery("CREATE VIRTUAL TABLE vt_live USING fts5(title, body)");
    await nativeAdapter.executeWriteQuery('CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(title)');

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
    await wasmAdapter.executeWriteQuery("CREATE TABLE base_tbl (id INTEGER PRIMARY KEY, body TEXT)");
    await wasmAdapter.executeWriteQuery("CREATE VIEW base_view AS SELECT id, body FROM base_tbl");
    await wasmAdapter.executeWriteQuery("CREATE VIRTUAL TABLE vt_live USING fts3(title, body)");
    await wasmAdapter.executeWriteQuery('CREATE VIRTUAL TABLE "weird "" fts name" USING fts3(title)');

    const nPair = await createAdminMcpPair(nativeAdapter, "p3-vtable-native");
    const wPair = await createAdminMcpPair(wasmAdapter, "p3-vtable-wasm");
    nativeClient = nPair.client;
    closeNative = nPair.close;
    wasmClient = wPair.client;
    closeWasm = wPair.close;

    const nativeTools = nativeAdapter.getToolDefinitions();
    const wasmTools = wasmAdapter.getToolDefinitions();
    const nBindings = createSqliteApi(nativeTools).createSandboxBindings();
    const wBindings = createSqliteApi(wasmTools).createSandboxBindings();
    if (!isRecord(nBindings["admin"]) || !isRecord(wBindings["admin"])) {
      throw new Error("Expected admin bindings");
    }
    nativeAdmin = nBindings["admin"];
    wasmAdmin = wBindings["admin"];

    const nRoApi = createSqliteApi(nativeTools);
    const nRoBindings = nRoApi.createSandboxBindings();
    wrapReadonlyGuards(nRoApi, nativeTools, nRoBindings, nativeAdapter);
    const wRoApi = createSqliteApi(wasmTools);
    const wRoBindings = wRoApi.createSandboxBindings();
    wrapReadonlyGuards(wRoApi, wasmTools, wRoBindings, wasmAdapter);
    if (!isRecord(nRoBindings["admin"]) || !isRecord(wRoBindings["admin"])) {
      throw new Error("Expected readonly admin bindings");
    }
    nativeReadonlyAdmin = nRoBindings["admin"];
    wasmReadonlyAdmin = wRoBindings["admin"];
  });

  afterEach(() => {
    clearToolScopes();
    cleanupCodeMode();
  });

  afterAll(async () => {
    await closeNative();
    await closeWasm();
    await nativeAdapter.disconnect();
    await wasmAdapter.disconnect();
  });

  it("Invariant 1 & 2: places outer optional/default outside preprocess and preserves canonical sentinels", () => {
    const nullishSamples: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
    ];
    for (const sample of nullishSamples) {
      expect(vtableInfoDropTableField.safeParse(sample).success).toBe(false);
      expect(DropIfExistsField.safeParse(sample).success).toBe(false);
      expect(DropIgnoreMissingField.safeParse(sample).success).toBe(false);
      expect(VirtualTableInfoCodeModeValidationSchema.safeParse(sample).success).toBe(false);
      expect(DropVirtualTableCodeModeValidationSchema.safeParse(sample).success).toBe(false);
      expect(VirtualTableInfoValidationSchema.safeParse(sample).success).toBe(false);
      expect(DropVirtualTableValidationSchema.safeParse(sample).success).toBe(false);
    }

    expect(DropVirtualTableCodeModeValidationSchema.parse({ tableName: "vt_live" })).toEqual({
      tableName: "vt_live",
      ifExists: false,
    });
    expect(DropVirtualTableCodeModeValidationSchema.parse({ tableName: "vt_live", ifExists: false })).toEqual({
      tableName: "vt_live",
      ifExists: false,
    });
    expect(VirtualTableInfoCodeModeValidationSchema.parse({ tableName: '""' })).toEqual({ tableName: '""' });
    expect(VirtualTableInfoCodeModeValidationSchema.parse({ tableName: "''" })).toEqual({ tableName: "''" });
    expect(VirtualTableInfoCodeModeValidationSchema.parse({ tableName: "[]" })).toEqual({ tableName: "[]" });
    expect(VirtualTableInfoCodeModeValidationSchema.parse({ tableName: "vt_live", schema: '""' })).toEqual({
      tableName: "vt_live",
      schema: '""',
    });
    expect(VirtualTableInfoCodeModeValidationSchema.safeParse([]).success).toBe(false);
    expect(VirtualTableInfoCodeModeValidationSchema.safeParse({}).success).toBe(false);
    expect(DropVirtualTableCodeModeValidationSchema.parse({ tableName: "vt_live", ifExists: 0 })).toEqual({
      tableName: "vt_live",
      ifExists: false,
    });
    expect(
      DropVirtualTableCodeModeValidationSchema.safeParse({
        tableName: "vt_live",
        ifExists: 0,
        ignoreMissing: true,
      }).success,
    ).toBe(false);
  });

  it("Invariant 3: guards cyclic 1-element Array/Set, nested containers, dirty/sparse/nullish, Symbols & forbidden own keys", async () => {
    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    const cycSet = new Set<unknown>();
    cycSet.add(cycSet);

    for (const cyc of [cycArr, cycSet]) {
      expect(
        VirtualTableInfoCodeModeValidationSchema.safeParse(
          normalizeParams("virtualTableInfo", [cyc], "admin"),
        ).success,
      ).toBe(false);
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(
          normalizeParams("dropVirtualTable", [cyc], "admin"),
        ).success,
      ).toBe(false);
      expect(
        DropVirtualTableCodeModeValidationSchema.safeParse(
          normalizeParams("dropVirtualTable", ["vt_live", cyc], "admin"),
        ).success,
      ).toBe(false);
      expect(DropVirtualTableCodeModeValidationSchema.safeParse({ tableName: "vt_live", ifExists: cyc }).success).toBe(false);
      expectValidationFail(await invokeAdminMethod(nativeAdmin, "virtualTableInfo", cyc));
      expectValidationFail(await invokeAdminMethod(nativeAdmin, "dropVirtualTable", "vt_live", cyc));
    }

    const adversarialInputs: unknown[] = [
      [["vt_live"]],
      [new Set(["vt_live"])],
      new Set([["vt_live"]]),
      makeExtraPropArray(["vt_live"]),
      makeExtraPropSet(["vt_live"]),
      makeExtraPropMap([["tableName", "vt_live"]]),
      makeSparseTwo("vt_live", undefined, true),
      makeSparseTwo(undefined, "vt_live", false),
      [null, "vt_live"],
      ["vt_live", undefined],
      new Set([null, "vt_live"]),
      new CustomVtableBox(),
      makeSymbolRecord({ tableName: "vt_live" }),
      makeForbiddenKeyRecord({ tableName: "vt_live" }, "__proto__"),
      makeForbiddenKeyRecord({ tableName: "vt_live" }, "constructor"),
      [makeForbiddenKeyRecord({ tableName: "vt_live" }, "prototype")],
      { tableName: "vt_live", ifExists: [[true]] },
      { tableName: "vt_live", ifExists: [new Set(["yes"])] },
    ];
    for (const bad of adversarialInputs) {
      expect(VirtualTableInfoCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(DropVirtualTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expectValidationFail(await invokeAdminMethod(nativeAdmin, "vtableInfo", bad));
    }
    expectValidationFail(await invokeAdminMethod(nativeAdmin, "virtualTableInfo", [undefined], "main"));
    expectValidationFail(await invokeAdminMethod(nativeAdmin, "dropVirtualTable", "vt_live", [new Set(["yes"])]));
    expectValidationFail(await invokeAdminMethod(nativeAdmin, "dropVtable", "vt_live", [[true]]));
  });

  it("Invariant 4: enforces key-order-independent aliases, rejects positional/multi-record blanks, and keeps bare JS slots", async () => {
    const conflictObjects: unknown[] = [
      { table: "vt_a", table_name: "vt_b" },
      { table_name: "vt_b", table: "vt_a" },
      new Map([["table", "vt_a"], ["table_name", "vt_b"]]),
      new Map([["table_name", "vt_b"], ["table", "vt_a"]]),
      { tableName: "vt_live", db: "main", schema: "temp" },
      { tableName: "vt_live", schema: "temp", db: "main" },
      { tableName: "vt_live", ifExists: true, ignore_missing: false },
      { tableName: "vt_live", ignore_missing: false, ifExists: true },
    ];
    for (const conflict of conflictObjects) {
      expect(DropVirtualTableCodeModeValidationSchema.safeParse(conflict).success).toBe(false);
      expectValidationFail(await invokeAdminMethod(nativeAdmin, "dropVirtualTable", conflict));
    }

    const blankOverrides: unknown[] = [
      ["vt_live", { tableName: "" }],
      ["vt_live", { table: "  " }],
      ["vt_live", { db: "" }],
      [{ tableName: "vt_live" }, { table: "" }],
      [{ tableName: "vt_live" }, { db: "  " }],
    ];
    for (const bad of blankOverrides) {
      expect(VirtualTableInfoCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(DropVirtualTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
    }
    expectValidationFail(await invokeAdminMethod(nativeAdmin, "virtualTableInfo", "vt_live", { db: "" }));
    expectValidationFail(await invokeAdminMethod(nativeAdmin, "dropVirtualTable", "vt_live", { tableName: "" }));

    expect(
      DropVirtualTableCodeModeValidationSchema.parse(
        new Map<string, unknown>([["ignore_missing", true], ["table_name", "vt_live"], ["db", "main"]]),
      ),
    ).toEqual({ tableName: "vt_live", schema: "main", ifExists: true });

    expect(normalizeParams("virtualTableInfo", [undefined, "vt_live"], "admin")).toEqual({ tableName: "vt_live" });
    expect(normalizeParams("dropVirtualTable", [undefined, "vt_live", true], "admin")).toEqual({
      tableName: "vt_live",
      ifExists: true,
    });
    expect(await invokeAdminMethod(nativeAdmin, "virtualTableInfo", undefined, "vt_live")).toMatchObject({
      success: true,
      name: "main.vt_live",
    });
  });

  it("Invariant 5: strictly isolates normalization to admin group and does not hijack schema/custom/core", () => {
    expect(isAdminVirtualTableInfoMethod("virtualTableInfo", "admin.virtualTableInfo", "admin")).toBe(true);
    expect(isAdminVirtualTableInfoMethod("vtableInfo", "admin.vtableInfo", "admin")).toBe(true);
    expect(isAdminDropVirtualTableMethod("dropVirtualTable", "admin.dropVirtualTable", "admin")).toBe(true);
    expect(isAdminDropVirtualTableMethod("dropVtable", "admin.dropVtable", "admin")).toBe(true);

    for (const grp of ["schema", "core", "custom", undefined]) {
      expect(isAdminVirtualTableInfoMethod("virtualTableInfo", "custom.virtualTableInfo", grp)).toBe(false);
      expect(isAdminVirtualTableInfoMethod("vtableInfo", "schema.vtableInfo", grp)).toBe(false);
      expect(isAdminDropVirtualTableMethod("dropVirtualTable", "schema.dropVirtualTable", grp)).toBe(false);
      expect(isAdminDropVirtualTableMethod("dropVtable", "custom.dropVtable", grp)).toBe(false);
    }

    expect(normalizeParams("dropVirtualTable", ["temp", "users"], "schema")).toEqual({
      tableName: "temp",
      ifExists: "users",
    });
    expect(normalizeParams("dropVirtualTable", ["temp", "users"], "admin")).toEqual({
      schema: "temp",
      tableName: "users",
    });
    expect(normalizeParams("dropVtable", ["temp", "users"], "custom")).toEqual({
      tableName: "temp",
      ifExists: "users",
    });
    expect(normalizeParams("virtualTableInfo", ["temp", "users"], "custom")).toEqual({
      tableName: "temp",
      schema: "users",
    });
    expect(normalizeParams("virtualTableInfo", ["temp", "users"], "admin")).toEqual({
      schema: "temp",
      tableName: "users",
    });
    expect(normalizeParams("vtableInfo", ["main", "users"], "schema")).toEqual({
      tableName: "main",
      schema: "users",
    });
    expect(normalizeParams("vtableInfo", ["main", "users"], "admin")).toEqual({
      schema: "main",
      tableName: "users",
    });
  });

  it("Invariant 6 & 7: enforces readonly guards and Native + WASM McpServer + Code Mode parity", async () => {
    for (const roAdmin of [nativeReadonlyAdmin, wasmReadonlyAdmin]) {
      expect(await invokeAdminMethod(roAdmin, "virtualTableInfo", "vt_live")).toMatchObject({
        success: true,
        name: "main.vt_live",
      });
      expect(await invokeAdminMethod(roAdmin, "vtableInfo", { table: 'weird " fts name' })).toMatchObject({
        success: true,
        name: 'main.weird " fts name',
      });
      for (const dropMethod of ["dropVirtualTable", "dropVtable"]) {
        const blocked = await invokeAdminMethod(roAdmin, dropMethod, "vt_live");
        expect(blocked["success"]).toBe(false);
        expect(blocked["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      }
    }

    for (const [client, admin] of [
      [nativeClient, nativeAdmin],
      [wasmClient, wasmAdmin],
    ] as const) {
      const mcpInfo = await callJsonTool(client, "sqlite_virtual_table_info", {
        tableName: 'weird " fts name',
      });
      const cmInfo = await invokeAdminMethod(admin, "vtableInfo", 'weird " fts name');
      expect(mcpInfo["success"]).toBe(true);
      expect(cmInfo["success"]).toBe(true);
      expect(mcpInfo["name"]).toBe('main.weird " fts name');
      expect(cmInfo["name"]).toBe('main.weird " fts name');

      const regErrMcp = await callJsonTool(client, "sqlite_drop_virtual_table", { tableName: "base_tbl" });
      const viewErrCm = await invokeAdminMethod(admin, "dropVtable", "base_view");
      expectValidationFail(regErrMcp);
      expectValidationFail(viewErrCm);

      const safeMissing = await callJsonTool(client, "sqlite_drop_virtual_table", {
        target: "nonexistent_p3_vt",
        ignoreMissing: true,
      });
      expect(safeMissing["success"]).toBe(true);

      expect(await invokeAdminMethod(admin, "dropVirtualTable", "vt_live")).toMatchObject({
        success: true,
      });
      expect(
        await callJsonTool(client, "sqlite_drop_virtual_table", {
          tableName: "vt_live",
          ifExists: true,
        }),
      ).toMatchObject({ success: true });
      await (client === nativeClient ? nativeAdapter : wasmAdapter).executeWriteQuery(
        `CREATE VIRTUAL TABLE vt_live USING ${client === nativeClient ? "fts5" : "fts3"}(title, body)`,
      );
    }
  });
});
