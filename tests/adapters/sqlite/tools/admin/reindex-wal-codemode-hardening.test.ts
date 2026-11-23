/**
 * Pass 2 Adversarial Code Mode, Schema & Native/WASM Parity Tests
 * for `sqlite_reindex` (`admin.reindex`) and `sqlite_wal` (`admin.wal`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ReindexCodeModeValidationSchema,
  ReindexValidationSchema,
  WalCodeModeValidationSchema,
  WalValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import { createTestAdapter, type TestAdapter } from "../../../../utils/test-adapter.js";

type AdminBindings = {
  reindex: (...args: unknown[]) => Promise<Record<string, unknown>>;
  wal: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

type MonitoringBindings = {
  wal: (...args: unknown[]) => Promise<Record<string, unknown>>;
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
  Object.defineProperty(new Set<unknown>(items), "extra", { value: 1, enumerable: true });
const makeExtraPropMap = (entries: readonly [unknown, unknown][]): Map<unknown, unknown> =>
  Object.defineProperty(new Map<unknown, unknown>(entries), "extra", {
    value: 1,
    enumerable: true,
  });
const makeSymbolRecord = (seed: Record<string, unknown>): Record<string, unknown> =>
  Object.defineProperty({ ...seed }, Symbol("secret"), { value: "leak", enumerable: true });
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
  target: string;
  action: string;
  constructor(val: string) {
    this.target = val;
    this.action = val;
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
  throw new Error(`Expected JSON response from ${name}`);
}

async function createConnectedMcpClient(
  adapter: SqliteAdapter | TestAdapter,
): Promise<{ client: Client; server: McpServer }> {
  const server = new McpServer({
    name: "test-p2-reindex-wal",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, {
    raw: "admin",
    rules: [],
    enabledGroups: new Set(["admin"]),
    excludedTools: new Set(),
    includedTools: new Set(),
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return { client, server };
}

describe("sqlite_reindex and sqlite_wal Pass 2 hardening & parity", () => {
  let adapter: TestAdapter;
  let tmpDir: string;
  let dbPath: string;
  let adminApi: AdminBindings;
  let roAdminApi: AdminBindings;
  let monitoringApi: MonitoringBindings;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-p2-rw-"));
    dbPath = path.join(tmpDir, "source.db");
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.rawQuery("PRAGMA journal_mode=WAL");
    await adapter.executeWriteQuery(
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_notes_body ON notes(body)",
    );

    const allTools = adapter.getToolDefinitions();
    const api = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "p2-rw-rw",
      scopes: ["read", "write", "admin"],
    });
    const bindings = api.createSandboxBindings();
    adminApi = bindings["admin"] as AdminBindings;
    monitoringApi = bindings["monitoring"] as MonitoringBindings;

    const roApi = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "p2-rw-ro",
      scopes: ["read", "write", "admin"],
    });
    const roBindings = roApi.createSandboxBindings();
    wrapReadonlyGuards(roApi, allTools, roBindings, adapter);
    roAdminApi = roBindings["admin"] as AdminBindings;
  });

  afterEach(async () => {
    await adapter.rawQuery("DETACH DATABASE att_p2").catch(() => undefined);
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("preserves canonical sentinels against sibling aliases in Direct MCP and Code Mode", async () => {
    const sentinels = ['""', "''", "[]", [], {}, false, 0, [undefined], [null]];

    for (const s of sentinels) {
      const badReindexList = [
        { target: s, table: "notes" },
        { target: s, table_name: "notes" },
        { schema: s, db: "main", target: "notes" },
      ];
      for (const bad of badReindexList) {
        expect(ReindexValidationSchema.safeParse(bad).success).toBe(false);
        expect(ReindexCodeModeValidationSchema.safeParse(bad).success).toBe(
          false,
        );
        expect(await adminApi.reindex(bad)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      const badWalList = [
        { action: s, operation: "status" },
        { action: "checkpoint", checkpointMode: s, mode: "PASSIVE" },
        { action: "checkpoint", checkpointMode: s, checkpoint_mode: "PASSIVE" },
        { action: "status", schema: s, db: "main" },
      ];
      for (const bad of badWalList) {
        expect(WalValidationSchema.safeParse(bad).success).toBe(false);
        expect(WalCodeModeValidationSchema.safeParse(bad).success).toBe(false);
        expect(await adminApi.wal(bad)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }
    }
  });

  it("handles snake_case collisions & blank fallbacks independent of key order", async () => {
    const collidingInputs: Record<string, unknown>[] = [
      { tableName: "notes", table_name: "other" },
      { table_name: "other", tableName: "notes" },
      { indexName: "idx_notes_body", index_name: "other_idx" },
      { index_name: "other_idx", indexName: "idx_notes_body" },
      { tableName: '""', table_name: "notes" },
      { table_name: '""', tableName: "notes" },
    ];
    for (const bad of collidingInputs) {
      expect(ReindexCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.reindex(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    const collidingWal: Record<string, unknown>[] = [
      { action: "checkpoint", checkpointMode: "FULL", checkpoint_mode: "TRUNCATE" },
      { action: "checkpoint", checkpoint_mode: "TRUNCATE", checkpointMode: "FULL" },
      { action: "checkpoint", checkpointMode: '""', checkpoint_mode: "FULL" },
      { action: "checkpoint", checkpoint_mode: '""', checkpointMode: "FULL" },
    ];
    for (const bad of collidingWal) {
      expect(WalCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await adminApi.wal(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const goodReindex of [
      { tableName: "", table_name: "notes" },
      { table_name: "", tableName: "notes" },
      { tableName: null, table_name: "notes" },
      { table_name: undefined, tableName: "notes" },
    ]) {
      expect(await adminApi.reindex(goodReindex)).toMatchObject({
        success: true,
        sql: 'REINDEX "notes"',
      });
    }

    for (const goodWal of [
      { action: "checkpoint", checkpointMode: "", checkpoint_mode: "FULL" },
      { action: "checkpoint", checkpoint_mode: "", checkpointMode: "FULL" },
      { action: "checkpoint", checkpointMode: null, checkpoint_mode: "PASSIVE" },
    ]) {
      expect(await adminApi.wal(goodWal)).toMatchObject({
        success: true,
        journalMode: "wal",
      });
    }
  });

  it("rejects [undefined], [null], Set([undefined]), and 1-element sparse arrays across schemas and Code Mode", async () => {
    const nullishReindex = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      { target: [undefined] },
      { target: new Set([null]) },
      { target: makeSparseOne() },
      { schema: [undefined], target: "notes" },
      { table_name: [undefined] },
    ];
    for (const bad of nullishReindex) {
      expect(ReindexCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(await adminApi.reindex(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
    expect(await adminApi.reindex([undefined], "notes")).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    const nullishWal = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      { action: [undefined] },
      { action: new Set([null]) },
      { action: "checkpoint", checkpointMode: [undefined] },
      { action: "checkpoint", checkpointMode: [null] },
      { action: "checkpoint", checkpointMode: new Set([undefined]) },
      { action: "checkpoint", checkpointMode: makeSparseOne() },
      { action: "checkpoint", checkpoint_mode: [undefined] },
      { action: "status", schema: [undefined] },
    ];
    for (const bad of nullishWal) {
      expect(WalCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await adminApi.wal(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
    expect(await adminApi.wal("checkpoint", [undefined])).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("rejects dirty/sparse containers, Symbols, prototype keys, cycles, and enforces readonly guards", async () => {
    const cyclicReindex: Record<string, unknown> = { target: "notes" };
    cyclicReindex["self"] = cyclicReindex;
    const cyclicWal: Record<string, unknown> = { action: "status" };
    cyclicWal["self"] = cyclicWal;

    const dirtySingleReindex: unknown[] = [
      makeExtraPropArray(["notes"]),
      makeExtraPropSet(["notes"]),
      makeExtraPropMap([["target", "notes"]]),
      makeSparseTwo("notes"),
      makeSymbolRecord({ target: "notes" }),
      makeForbiddenKeyRecord({ target: "notes" }, "__proto__"),
      makeForbiddenKeyRecord({ target: "notes" }, "constructor"),
      makeForbiddenKeyRecord({ target: "notes" }, "prototype"),
      new CustomBox("notes"),
      cyclicReindex,
      Symbol("sym"),
    ];
    for (const bad of dirtySingleReindex) {
      expect(await adminApi.reindex(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.reindex("main", bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.reindex(bad)).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }

    const dirtySingleWal: unknown[] = [
      makeExtraPropArray(["status"]),
      makeExtraPropSet(["status"]),
      makeExtraPropMap([["action", "status"]]),
      makeSparseTwo("status"),
      makeSymbolRecord({ action: "status" }),
      makeForbiddenKeyRecord({ action: "status" }, "__proto__"),
      makeForbiddenKeyRecord({ action: "status" }, "constructor"),
      makeForbiddenKeyRecord({ action: "status" }, "prototype"),
      new CustomBox("status"),
      cyclicWal,
      Symbol("sym"),
    ];
    for (const bad of dirtySingleWal) {
      expect(await adminApi.wal(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.wal("status", bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await roAdminApi.wal(bad)).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }
  });

  it("handles Map options, explicit blank overrides, excess positionals, attached-DB WAL fallback, and monitoring.wal isolation", async () => {
    expect(
      await adminApi.reindex(
        new Map([["table_name", "notes"]]),
        new Map([["db", "main"]]),
      ),
    ).toMatchObject({ success: true, sql: 'REINDEX "main"."notes"' });

    for (const bad of [
      () => adminApi.reindex("notes", { target: "" }),
      () => adminApi.reindex("notes", new Map([["target", "other"]])),
      () => adminApi.reindex("notes", "main", "extra"),
      () => adminApi.wal("checkpoint", "FULL", { mode: "" }),
      () => adminApi.wal("status", "main", { schema: "" }),
      () => adminApi.wal("status", "enable"),
      () => adminApi.wal("status", "PASSIVE", "main", "extra"),
      () =>
        adminApi.wal(
          "checkpoint",
          new Map([["mode", "FULL"]]),
          new Map([["checkpoint_mode", "TRUNCATE"]]),
        ),
    ]) {
      expect(await bad()).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS att_p2");
    expect(
      await adminApi.wal({
        action: "checkpoint",
        mode: "att_p2",
        schema: [undefined],
      }),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(
      await adminApi.wal({
        action: "checkpoint",
        mode: "att_p2",
        schema: "",
      }),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(
      await adminApi.wal({
        action: "checkpoint",
        checkpointMode: '""',
        mode: "att_p2",
      }),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    const attResolved = await adminApi.wal("checkpoint", "att_p2");
    expect(attResolved).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/not in WAL mode/i),
    });

    // monitoring.wal alias must stay routed to sqlite_monitoring_wal_size
    expect(await monitoringApi.wal("main")).toMatchObject({
      success: true,
    });
  });

  it("enforces Native & WASM McpServer + InMemoryTransport + Code Mode parity on Pass 2 hardening cases", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    );

    const nativeMcp = await createConnectedMcpClient(adapter);
    const wasmMcp = await createConnectedMcpClient(wasmAdapter);
    const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "p2-wasm",
      scopes: ["read", "write", "admin"],
    }).createSandboxBindings()["admin"] as AdminBindings;

    try {
      for (const client of [nativeMcp.client, wasmMcp.client]) {
        expect(await callJsonTool(client, "sqlite_reindex", { target: "notes", schema: "main" }))
          .toMatchObject({ success: true, sql: 'REINDEX "main"."notes"' });
        expect(await callJsonTool(client, "sqlite_reindex", { target: '""', table: "notes" }))
          .toMatchObject({ success: false, code: "VALIDATION_ERROR" });
        expect(await callJsonTool(client, "sqlite_wal", { action: "status" }))
          .toMatchObject({ success: true });
        expect(
          await callJsonTool(client, "sqlite_wal", {
            action: "checkpoint",
            checkpointMode: '""',
            mode: "PASSIVE",
          }),
        ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
      for (const api of [adminApi, wasmApi]) {
        expect(await api.reindex({ table_name: "notes", db: "main" }))
          .toMatchObject({ success: true, sql: 'REINDEX "main"."notes"' });
        expect(await api.reindex({ tableName: "notes", table_name: "other" }))
          .toMatchObject({ success: false, code: "VALIDATION_ERROR" });
        expect(await api.wal({ action: "status", schema: "main" }))
          .toMatchObject({ success: true });
        expect(
          await api.wal({ action: "checkpoint", checkpointMode: "FULL", checkpoint_mode: "TRUNCATE" }),
        ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
    } finally {
      clearToolScopes();
      await nativeMcp.client.close();
      await nativeMcp.server.close();
      await wasmMcp.client.close();
      await wasmMcp.server.close();
      await wasmAdapter.disconnect();
    }
  });
});
