/**
 * Pass 3 Adversarial Code Mode & Direct MCP Hardening Tests
 * Tools covered: `sqlite_vacuum`, `sqlite_list_virtual_tables` (+ all aliases)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  VacuumCodeModeValidationSchema,
  VacuumValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { VacuumAnalyzeField } from "../../../../../src/adapters/sqlite/schemas/admin/vacuum-preprocess.js";
import {
  ListVirtualTablesCodeModeValidationSchema,
  ListVirtualTablesValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import {
  listVtablePatternField,
  listVtableValidatedSchemaField,
} from "../../../../../src/adapters/sqlite/schemas/virtual/vtable-list-preprocess.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { isAdminVacuumMethod } from "../../../../../src/codemode/normalization/groups/admin/vacuum-helpers.js";
import { isAdminListVirtualTablesMethod } from "../../../../../src/codemode/normalization/groups/admin/virtual-tables-helpers.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { runInReadonlyContext } from "../../../../../src/codemode/readonly-context.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../../utils/test-adapter.js";

type AdminVacuumBindings = {
  vacuum: (...args: unknown[]) => Promise<Record<string, unknown>>;
  listVirtualTables: (...args: unknown[]) => Promise<Record<string, unknown>>;
  tables: (...args: unknown[]) => Promise<Record<string, unknown>>;
  virtualTables: (...args: unknown[]) => Promise<Record<string, unknown>>;
  vtables: (...args: unknown[]) => Promise<Record<string, unknown>>;
  listVtables: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    throw new Error("Expected MCP callTool result with content array");
  }
  const first: unknown = result["content"][0];
  const rawText = isRecord(first) && typeof first["text"] === "string" ? first["text"] : "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(rawText);
  const parsed: unknown = JSON.parse(match?.[1] ?? rawText);
  if (!isRecord(parsed)) throw new Error("Expected JSON object in MCP tool response");
  return parsed;
}

async function callJsonTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  return parseMcpText(await client.callTool({ name, arguments: args }));
}

function makeBindings(adapter: SqliteAdapter | NativeSqliteAdapter): {
  admin: AdminVacuumBindings;
  roAdmin: AdminVacuumBindings;
  roTop: Record<string, unknown>;
} {
  const allTools = adapter.getToolDefinitions();
  const baseCtx = { timestamp: new Date(), requestId: "test-p3-vac-vt", scopes: ["read", "write", "admin"] as const };
  const api = createSqliteApi(allTools, { ...baseCtx, scopes: [...baseCtx.scopes] });
  const bindings = api.createSandboxBindings();

  const roApi = createSqliteApi(allTools, { ...baseCtx, requestId: "test-p3-vac-vt-ro", scopes: [...baseCtx.scopes] });
  wrapReadonlyGuards(roApi, allTools, {}, adapter);
  const roBindings = roApi.createSandboxBindings();
  wrapReadonlyGuards(roApi, allTools, roBindings, adapter);

  return {
    admin: bindings["admin"] as AdminVacuumBindings,
    roAdmin: roBindings["admin"] as AdminVacuumBindings,
    roTop: roBindings,
  };
}

class EvilBox {
  schema = "main";
  pattern = "test_%";
}

function attachOwn(target: object, key: string, value: unknown): object {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true });
  return target;
}

async function expectValidationError(fn: (...args: unknown[]) => Promise<Record<string, unknown>>, cases: unknown[][]): Promise<void> {
  for (const args of cases) {
    expect(await fn(...args)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
  }
}

describe("sqlite_vacuum & sqlite_list_virtual_tables Pass 3 adversarial hardening", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(() => {
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("Invariant 1 & 2: places outer .optional()/.default() outside preprocess and preserves canonical literals", () => {
    expect(VacuumAnalyzeField.parse(undefined)).toBe(true);
    const sparseOne: unknown[] = [];
    sparseOne.length = 1;
    for (const badAnalyze of [null, [undefined], [null], new Set([undefined]), new Set([null]), sparseOne, "", '""', "''", "[]"]) {
      expect(VacuumAnalyzeField.safeParse(badAnalyze).success).toBe(false);
    }
    for (const badField of [null, [undefined], [null], new Set([undefined]), new Set([null]), sparseOne]) {
      expect(listVtablePatternField.safeParse(badField).success).toBe(false);
      expect(listVtableValidatedSchemaField.safeParse(badField).success).toBe(false);
    }

    expect(VacuumCodeModeValidationSchema.parse(undefined)).toEqual({ analyze: true });
    expect(VacuumCodeModeValidationSchema.parse([])).toEqual({ analyze: true });
    expect(VacuumCodeModeValidationSchema.parse({ schema: null, analyze: null })).toEqual({ analyze: true });
    expect(VacuumCodeModeValidationSchema.parse({ database: "main", schema: "" })).toEqual({ schema: "main", analyze: true });
    expect(VacuumValidationSchema.safeParse({ schema: "", database: "main" }).success).toBe(false);

    for (const literal of ['""', "''", "[]"]) {
      expect(ListVirtualTablesCodeModeValidationSchema.parse({ pattern: literal })).toEqual({ pattern: literal });
      expect(ListVirtualTablesCodeModeValidationSchema.safeParse({ pattern: literal, filter: "test_%" }).success).toBe(false);
      expect(VacuumCodeModeValidationSchema.safeParse({ schema: literal, db: "main" }).success).toBe(false);
    }
    expect(ListVirtualTablesCodeModeValidationSchema.parse({ pattern: "", filter: "test_%" })).toEqual({ pattern: "test_%" });
    expect(ListVirtualTablesValidationSchema.safeParse({ pattern: "", filter: "test_%" }).success).toBe(false);
  });

  it("Invariant 3: guards cyclic 1-element Array/Set, nested/nullish/sparse containers, prototypes, Symbols, and forbidden own keys", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery("CREATE VIRTUAL TABLE test_items_rtree USING rtree(id, minX, maxX, minY, maxY)");
    try {
      const { admin } = makeBindings(adapter);
      const cycArr: unknown[] = [];
      cycArr.push(cycArr);
      const cycSet = new Set<unknown>();
      cycSet.add(cycSet);
      const sparseSlot: unknown[] = [];
      sparseSlot.length = 1;

      const badSingles: unknown[] = [
        [undefined], [null], new Set([undefined]), new Set([null]),
        [null, "main"], [undefined, false], ["main", null], new Set([null, "main"]),
        [["main"]], [new Set(["main"])], [["main"], false], ["main", [false]],
        sparseSlot, cycArr, cycSet, new EvilBox(),
        attachOwn(["main"], "evil", 1), attachOwn(new Set(["main"]), "evil", 1), attachOwn(new Map([["schema", "main"]]), "evil", 1),
        attachOwn({}, "__proto__", "main"), attachOwn({}, "constructor", "main"), attachOwn({}, "prototype", "main"),
        attachOwn(["main"], "__proto__", "main"), attachOwn(new Set(["main"]), "constructor", "main"),
        attachOwn(new Map([["schema", "main"]]), "prototype", "main"),
        { [Symbol("evil")]: "main" }, new Map<unknown, unknown>([[Symbol("k"), "main"]]),
      ];
      for (const bad of badSingles) {
        expect(VacuumCodeModeValidationSchema.safeParse(bad).success).toBe(false);
        expect(ListVirtualTablesCodeModeValidationSchema.safeParse(bad).success).toBe(false);
        expect(await admin.vacuum(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
        expect(await admin.listVirtualTables(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
        expect(await admin.listVtables(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }

      await expectValidationError(admin.listVirtualTables, [
        [[null, "test_%"]], [[undefined, "test_%"]], [["test_%", null]], [new Set([undefined])],
        [[["test_%"]], "main"], ["test_%", [["main"]]], ["test_%", [undefined]], ["test_%", [null]], [cycArr, false], [cycSet, "main"],
      ]);
      await expectValidationError(admin.vacuum, [
        [[null, "main"]], [[undefined, false]], [[["main"]], false], ["main", [[false]]],
        ["main", [undefined]], ["main", [null]], [cycArr, false], [cycSet, "main"],
      ]);
    } finally {
      await adapter.disconnect();
    }
  });

  it("Invariant 4: enforces key-order-independent alias normalization and rejects positional/multi-record blank overrides", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery("CREATE VIRTUAL TABLE test_docs_rtree USING rtree(id, minX, maxX, minY, maxY)");
    try {
      const { admin } = makeBindings(adapter);
      for (const validVt of [
        { tableName: "", table_name: "test_%" },
        { table_name: "test_%", tableName: "" },
        new Map([["tableName", ""], ["table_name", "test_%"]]),
        new Map([["table_name", "test_%"], ["tableName", ""]]),
        { schema: "main", db: "", tableName: "test_%" },
        { db: "", schema: "main", table_name: "test_%" },
      ]) {
        expect(await admin.listVirtualTables(validVt)).toMatchObject({ success: true, count: 1 });
      }
      await expectValidationError(admin.listVirtualTables, [
        [{ tableName: "test_%", table_name: "other_%" }],
        [{ table_name: "other_%", tableName: "test_%" }],
        [{ pattern: " test_% ", filter: "test_%" }],
        [{ filter: "test_%", pattern: " test_% " }],
        [{ pattern: "test_%", filter: '""' }],
        [{ filter: '""', pattern: "test_%" }],
        [new Map([["tableName", "test_%"], ["table_name", "other_%"]])],
        [new Map([["table_name", "other_%"], ["tableName", "test_%"]])],
        ["test_%", { pattern: "" }], ["test_%", { filter: "" }], ["test_%", { table_name: "   " }],
        ["test_%", { database: "" }], ["test_%", { db: "" }], ["", { pattern: "test_%" }], ["", { filter: "test_%" }],
        ["main", { schema: "" }], ["main", { db: "   " }],
        [{ pattern: "test_%" }, { pattern: "" }], [{ pattern: "" }, { pattern: "test_%" }],
        [{ pattern: "test_%" }, { filter: "" }], [{ filter: "" }, { pattern: "test_%" }],
        [{ pattern: "test_%" }, { database: "" }], [{ database: "" }, { pattern: "test_%" }],
        [{ schema: "main" }, { schema: "" }], [{ schema: "main" }, { db: "" }], [{ db: "" }, { schema: "main" }],
        [{ pattern: " test_% " }, { filter: "test_%" }],
      ]);

      for (const validVac of [
        { schema: "main", db: "", analyze: "no" },
        { db: "", schema: "main", analyze: false },
        new Map<string, unknown>([["db", ""], ["schema", "main"], ["analyze", "off"]]),
        new Map<string, unknown>([["schema", "main"], ["db", ""], ["analyze", 0]]),
      ]) {
        expect(await admin.vacuum(validVac)).toMatchObject({ success: true, message: "Database vacuumed" });
      }
      await expectValidationError(admin.vacuum, [
        ["main", { schema: "" }], ["main", { db: "" }], ["main", { database: "   " }],
        ["", { schema: "main" }], ["", { db: "main" }], [false, { analyze: "" }], [false, { analyze: '""' }],
        [{ schema: "main" }, { schema: "" }], [{ schema: "" }, { schema: "main" }],
        [{ schema: "main" }, { db: "" }], [{ db: "" }, { schema: "main" }],
        [{ analyze: false }, { analyze: "" }], [{ analyze: "" }, { analyze: false }],
      ]);

      expect(await admin.vacuum(undefined, false)).toMatchObject({ success: true, message: "Database vacuumed" });
      expect(await admin.vacuum(null, "main")).toMatchObject({ success: true, message: "Database vacuumed and analyzed" });
      expect(await admin.vacuum("main", { schema: "main", db: "" }, false)).toMatchObject({ success: true, message: "Database vacuumed" });
      expect(await admin.listVirtualTables(null, "test_%")).toMatchObject({ success: true, count: 1 });
      expect(await admin.listVirtualTables([{ pattern: "test_%" }, { schema: "main" }])).toMatchObject({ success: true, count: 1 });
      expect(await admin.listVtables("main", "test_%")).toMatchObject({ success: true, count: 1 });
    } finally {
      await adapter.disconnect();
    }
  });

  it("Invariant 5: enforces strict group isolation in single-arg and multi-arg Code Mode normalization", () => {
    expect(isAdminVacuumMethod("vacuum", undefined, "admin")).toBe(true);
    expect(isAdminVacuumMethod("vacuum", "admin.vacuum")).toBe(true);
    expect(isAdminVacuumMethod("vacuum", undefined, "custom")).toBe(false);
    expect(isAdminVacuumMethod("vacuum", "custom.vacuum")).toBe(false);

    for (const method of ["listVirtualTables", "virtualTables", "vtables", "listVtables"]) {
      expect(isAdminListVirtualTablesMethod(method, undefined, "admin")).toBe(true);
      expect(isAdminListVirtualTablesMethod(method, `admin.${method}`)).toBe(true);
      expect(isAdminListVirtualTablesMethod(method, undefined, "custom")).toBe(false);
      expect(isAdminListVirtualTablesMethod(method, `custom.${method}`)).toBe(false);
    }
    expect(isAdminListVirtualTablesMethod("tables", "admin.tables", "admin")).toBe(true);
    expect(isAdminListVirtualTablesMethod("tables", "core.tables", "core")).toBe(false);

    expect(normalizeParams("vacuum", [false], "custom")).toEqual({ schema: false });
    expect(normalizeParams("vacuum", [false], "admin")).toEqual({ analyze: false });
    expect(normalizeParams("vacuum", [false, "main"], "custom")).toEqual({ schema: false, analyze: "main" });
    expect(normalizeParams("vacuum", [false, "main"], "admin")).toEqual({ analyze: false, schema: "main" });

    const customSet = new Set(["test_%"]);
    expect(normalizeParams("listVirtualTables", [customSet], "custom")).toEqual({ pattern: customSet });
    expect(normalizeParams("listVirtualTables", [new Set(["test_%"])], "admin")).toEqual({ pattern: "test_%" });
    expect(normalizeParams("vtables", [["x"]], "custom")).toEqual({ pattern: ["x"] });
    expect(normalizeParams("listVirtualTables", ["main"], "custom")).toEqual({ pattern: "main" });
    expect(normalizeParams("listVirtualTables", ["main"], "admin")).toEqual({ schema: "main" });
    expect(normalizeParams("listVtables", ["main", "test_%"], "custom")).toEqual({ pattern: "main", schema: "test_%" });
    expect(normalizeParams("listVtables", ["main", "test_%"], "admin")).toEqual({ schema: "main", pattern: "test_%" });
    expect(normalizeParams("tables", ["test_%"], "core")).toEqual({ search: "test_%" });
    expect(normalizeParams("tables", ["test_%"], "admin")).toEqual({ pattern: "test_%" });
  });

  it("Invariant 6 & 7: enforces SQLi boundaries, readonly guards on all aliases, and Native/WASM McpServer parity", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-p3-vac-vt-"));
    tempDirs.push(tmpDir);
    const nativeAdapter = new NativeSqliteAdapter();
    const wasmAdapter = new SqliteAdapter();
    const nativeServer = new McpServer({ name: "p3-native-vv", version: "1.0.0" });
    const wasmServer = new McpServer({ name: "p3-wasm-vv", version: "1.0.0" });
    const [nClientT, nServerT] = InMemoryTransport.createLinkedPair();
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const nativeClient = new Client({ name: "p3-native-vv-c", version: "1.0.0" });
    const wasmClient = new Client({ name: "p3-wasm-vv-c", version: "1.0.0" });
    const filter = { raw: "admin", rules: [], enabledGroups: new Set(["admin"]), excludedTools: new Set<string>(), includedTools: new Set<string>() };

    try {
      await nativeAdapter.connect({ type: "sqlite", connectionString: path.join(tmpDir, "parity.db") });
      await nativeAdapter.executeWriteQuery("CREATE VIRTUAL TABLE parity_rtree USING rtree(id, minX, maxX, minY, maxY)");
      await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
      await wasmAdapter.executeWriteQuery("CREATE TABLE parity_items (id INTEGER PRIMARY KEY, label TEXT)");

      applyErrorPatch(nativeServer);
      nativeAdapter.registerTools(nativeServer, filter);
      applyErrorPatch(wasmServer);
      wasmAdapter.registerTools(wasmServer, filter);
      await Promise.all([nativeServer.connect(nServerT), nativeClient.connect(nClientT), wasmServer.connect(wServerT), wasmClient.connect(wClientT)]);

      const nativeBindings = makeBindings(nativeAdapter);
      const wasmBindings = makeBindings(wasmAdapter);
      for (const target of [
        { client: nativeClient, adapter: nativeAdapter, ...nativeBindings, expectedCount: 1 },
        { client: wasmClient, adapter: wasmAdapter, ...wasmBindings, expectedCount: 0 },
      ]) {
        const vacTool = target.adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_vacuum");
        expect(vacTool).toBeDefined();
        expect(
          await vacTool?.handler(
            {},
            { timestamp: new Date(), requestId: "p3-ro-ctx", readonly: true },
          ),
        ).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
          category: "permission",
          recoverable: false,
        });
        await runInReadonlyContext(async () => {
          expect(await target.roAdmin.vacuum()).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
          if (typeof target.roTop["vacuum"] === "function") {
            expect(await (target.roTop["vacuum"] as () => Promise<unknown>)()).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
          }
          for (const fn of [target.roAdmin.listVirtualTables, target.roAdmin.tables, target.roAdmin.virtualTables, target.roAdmin.vtables, target.roAdmin.listVtables]) {
            expect(await fn("parity_%")).toMatchObject({ success: true, count: target.expectedCount });
          }
        });

        expect(await callJsonTool(target.client, "sqlite_vacuum", { schema: "main", analyze: false })).toMatchObject({ success: true, message: "Database vacuumed" });
        expect(await callJsonTool(target.client, "sqlite_list_virtual_tables", { pattern: "parity_%" })).toMatchObject({ success: true, count: target.expectedCount });
        expect(await callJsonTool(target.client, "sqlite_vacuum", { schema: "main; DROP TABLE parity_rtree;--" })).toMatchObject({ success: false, code: "DATABASE_NOT_FOUND" });
        expect(await callJsonTool(target.client, "sqlite_vacuum", { schema: 'main" OR 1=1--' })).toMatchObject({ success: false, code: "DATABASE_NOT_FOUND" });
        expect(await callJsonTool(target.client, "sqlite_vacuum", { schema: "main." })).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });
        expect(await callJsonTool(target.client, "sqlite_vacuum", { schema: "bad\0db" })).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });
        expect(await callJsonTool(target.client, "sqlite_list_virtual_tables", { schema: "main." })).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });
        expect(await callJsonTool(target.client, "sqlite_list_virtual_tables", { schema: "bad\0db" })).toMatchObject({ success: false, code: "INVALID_IDENTIFIER" });
        expect(await callJsonTool(target.client, "sqlite_list_virtual_tables", { schema: 'main" OR 1=1--' })).toMatchObject({ success: false, code: "DATABASE_NOT_FOUND" });

        expect(await target.admin.vacuum("main", false)).toMatchObject({ success: true, message: "Database vacuumed" });
        for (const fn of [target.admin.listVirtualTables, target.admin.tables, target.admin.virtualTables, target.admin.vtables, target.admin.listVtables]) {
          expect(await fn("parity_%")).toMatchObject({ success: true, count: target.expectedCount });
        }
      }
      expect(await callJsonTool(nativeClient, "sqlite_list_virtual_tables", { pattern: "parity_%" })).toMatchObject({ success: true, count: 1 });
    } finally {
      await Promise.allSettled([
        nativeClient.close(), nativeServer.close(), wasmClient.close(), wasmServer.close(),
        nativeAdapter.disconnect(), wasmAdapter.disconnect(),
      ]);
    }
  });
});
