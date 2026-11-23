/**
 * Pass 3 Invariant Verification & Parity Tests for `sqlite_reindex` (`admin.reindex`)
 * and `sqlite_wal` (`admin.wal`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ReindexCodeModeValidationSchema,
  ReindexValidationSchema,
  WalCodeModeValidationSchema,
  WalValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import {
  reindexSchemaField,
  reindexTargetField,
  walActionField,
  walCheckpointModeField,
  walSchemaField,
} from "../../../../../src/adapters/sqlite/schemas/admin/reindex-wal-preprocess.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { cleanupCodeMode, getCodeModeTools } from "../../../../../src/adapters/sqlite/tools/codemode.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { isPreserveSnakeConflictMethod } from "../../../../../src/codemode/normalization/groups/admin/backup-analyze-helpers.js";
import {
  isAdminReindexMethod,
  isAdminWalMethod,
} from "../../../../../src/codemode/normalization/groups/admin/reindex-wal-single-helpers.js";
import { tryNormalizeAdminSingleArg } from "../../../../../src/codemode/normalization/groups/admin/single-arg-dispatch.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  name: string,
): Promise<{ client: Client; close: () => Promise<void> }> {
  const mcpServer = new McpServer({ name, version: "1.0.0" });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("admin"));
  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

async function callMethod(
  ns: Record<string, unknown>,
  method: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  const fn: unknown = Reflect.get(ns, method);
  if (typeof fn !== "function") throw new Error(`Missing method: ${method}`);
  const res: unknown = await (fn as (...a: unknown[]) => Promise<unknown>).apply(ns, args);
  if (!isRecord(res)) throw new Error(`Expected record response from ${method}`);
  return res;
}

describe("Reindex & WAL Pass 3 Gold-Standard Invariants", () => {
  let tmpDir: string;
  let mainDbPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  const openClosers: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-p3-rw-"));
    mainDbPath = path.join(tmpDir, "main.db");
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: mainDbPath });
    await nativeAdapter.rawQuery("PRAGMA journal_mode=WAL");
    await nativeAdapter.executeWriteQuery("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
    await nativeAdapter.executeWriteQuery("CREATE INDEX idx_notes_body ON notes(body)");

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
    await wasmAdapter.executeWriteQuery("CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)");
    await wasmAdapter.executeWriteQuery("CREATE INDEX idx_notes_body ON notes(body)");
  });

  afterEach(async () => {
    cleanupCodeMode();
    clearToolScopes();
    vi.restoreAllMocks();
    while (openClosers.length > 0) await openClosers.pop()?.();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("Inv 1 & 3: guards outer optional/default and rejects cyclic/sparse/nullish/double-unwrap/non-enum forbidden keys", async () => {
    expect(reindexTargetField.optional().safeParse(undefined).success).toBe(true);
    expect(reindexSchemaField.optional().safeParse(undefined).success).toBe(true);
    expect(walSchemaField.optional().safeParse(undefined).success).toBe(true);
    expect(walCheckpointModeField.optional().default("PASSIVE").safeParse(undefined)).toEqual({
      success: true,
      data: "PASSIVE",
    });

    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    const cycSet = new Set<unknown>();
    cycSet.add(cycSet);
    // eslint-disable-next-line no-sparse-arrays
    const sparseOne: unknown[] = [,];
    const nonEnumCtorArr = Object.defineProperty(["notes"], "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
    });
    const nonEnumProtoSet = Object.defineProperty(new Set(["status"]), "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
    });

    const fieldBadValues: unknown[] = [
      cycArr,
      cycSet,
      sparseOne,
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      [["notes"]],
      [new Set(["notes"])],
      new Set([["notes"]]),
      new Set([new Set(["notes"])]),
      nonEnumCtorArr,
      nonEnumProtoSet,
    ];
    for (const bad of fieldBadValues) {
      for (const field of [
        reindexTargetField,
        reindexSchemaField,
        walSchemaField,
        walCheckpointModeField,
        walActionField,
      ]) {
        const res = field.safeParse(bad);
        expect(res.success).toBe(false);
        if (!res.success) expect(res.error.message).not.toMatch(/received symbol/i);
      }
    }

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    for (const bad of [
      ...fieldBadValues,
      [[{ target: "notes" }]],
      [new Set([{ target: "notes" }])],
      { target: [["notes"]] },
      { target: [new Set(["notes"])] },
      { schema: [["main"]], target: "notes" },
      { target: nonEnumCtorArr },
    ]) {
      expect(ReindexValidationSchema.safeParse(bad).success).toBe(false);
      expect(ReindexCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await callMethod(api.admin, "reindex", bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
    expect(await callMethod(api.admin, "reindex", [["notes"]], "main")).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    expect(await callMethod(api.admin, "reindex", "notes", [new Set(["main"])])).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    for (const bad of [
      ...fieldBadValues,
      [[{ action: "status" }]],
      [new Set([{ action: "status" }])],
      { action: [["status"]] },
      { action: [new Set(["status"])] },
      { action: "checkpoint", checkpointMode: [["FULL"]] },
      { action: "status", schema: [new Set(["main"])] },
      { action: nonEnumProtoSet },
    ]) {
      expect(WalValidationSchema.safeParse(bad).success).toBe(false);
      expect(WalCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await callMethod(api.admin, "wal", bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
    expect(await callMethod(api.admin, "wal", "checkpoint", [new Set(["FULL"])])).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("Inv 1 & 2: enforces Direct MCP key-order symmetry (null vs whitespace vs '') and canonical sentinel preservation", () => {
    for (const ok of [
      { target: "notes", table: "" },
      { table: "", target: "notes" },
      { target: "notes", table: "   " },
      { table: "   ", target: "notes" },
      { target: "notes", schema: "main", db: "" },
      { target: "notes", db: "  ", schema: "main" },
      { target: null, table: "notes" },
      { table: "notes", target: null },
      { table: null, tableName: "notes" },
      { tableName: "notes", table: null },
    ]) {
      expect(ReindexValidationSchema.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { target: "", table: "notes" },
      { table: "notes", target: "" },
      { target: "   ", table: "notes" },
      { table: "notes", target: "   " },
      { table: "notes", tableName: "" },
      { table: "", tableName: "notes" },
      { tableName: "", table: "notes" },
      { tableName: "notes", table: "" },
      { table: "notes", tableName: "   " },
      { table: "   ", tableName: "notes" },
      { target: "notes", database: "main", db: "" },
      { target: "notes", database: "", db: "main" },
      { target: "notes", db: "", database: "main" },
      { target: "notes", db: "main", database: "" },
      { table: null, tableName: "" },
      { tableName: "", table: null },
    ]) {
      expect(ReindexValidationSchema.safeParse(bad).success).toBe(false);
    }

    for (const ok of [
      { action: "status", schema: "main", db: "" },
      { action: "status", db: "  ", schema: "main" },
      { action: "checkpoint", checkpointMode: "FULL", mode: "" },
      { action: "checkpoint", mode: "  ", checkpointMode: "FULL" },
      { action: null, operation: "status" },
      { operation: "status", action: null },
      { action: "checkpoint", checkpointMode: null, mode: "FULL" },
      { action: "checkpoint", mode: "FULL", checkpointMode: null },
    ]) {
      expect(WalValidationSchema.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { action: "status", schema: "", db: "main" },
      { action: "status", db: "main", schema: "" },
      { action: "status", database: "main", db: "" },
      { action: "status", database: "", db: "main" },
      { action: "status", db: "main", database: "" },
      { action: "status", db: "", database: "main" },
      { action: "checkpoint", checkpointMode: "", mode: "FULL" },
      { action: "checkpoint", mode: "FULL", checkpointMode: "" },
      { action: "checkpoint", checkpointMode: "  ", mode: "FULL" },
      { action: "checkpoint", mode: "FULL", checkpointMode: "  " },
      { action: "", operation: "status" },
      { operation: "status", action: "" },
      { action: null, operation: "" },
      { operation: "", action: null },
    ]) {
      expect(WalValidationSchema.safeParse(bad).success).toBe(false);
    }

    for (const sentinel of ['""', "''", "[]", [], {}, false, 0]) {
      expect(
        ReindexCodeModeValidationSchema.safeParse(
          new Map<string, unknown>([
            ["target", sentinel],
            ["table_name", "notes"],
          ]),
        ).success,
      ).toBe(false);
      expect(
        WalCodeModeValidationSchema.safeParse(
          new Map<string, unknown>([
            ["action", "checkpoint"],
            ["checkpointMode", sentinel],
            ["checkpoint_mode", "FULL"],
          ]),
        ).success,
      ).toBe(false);
    }
  });

  it("Inv 4: enforces null-vs-blank snake_case symmetry and rejects positional & multi-record blank overrides", async () => {
    for (const symBlank of [
      { tableName: "", table_name: null },
      { tableName: null, table_name: "" },
      { table_name: "", tableName: null },
      { table_name: null, tableName: "" },
      new Map<string, unknown>([["tableName", null], ["table_name", ""]]),
    ]) {
      expect(ReindexCodeModeValidationSchema.safeParse(symBlank).success).toBe(false);
      expect(
        ReindexCodeModeValidationSchema.safeParse(normalizeParams("reindex", [symBlank], "admin"))
          .success,
      ).toBe(false);
    }
    expect(
      ReindexCodeModeValidationSchema.parse({ target: "notes", tableName: null, table_name: "" }),
    ).toEqual({ target: "notes" });

    for (const symBlankWal of [
      { action: "checkpoint", checkpointMode: "", checkpoint_mode: null },
      { action: "checkpoint", checkpointMode: null, checkpoint_mode: "" },
      { action: "checkpoint", checkpoint_mode: "", checkpointMode: null },
      { action: "checkpoint", checkpoint_mode: null, checkpointMode: "" },
      new Map<string, unknown>([
        ["action", "checkpoint"],
        ["checkpointMode", null],
        ["checkpoint_mode", ""],
      ]),
    ]) {
      expect(WalCodeModeValidationSchema.safeParse(symBlankWal).success).toBe(false);
      expect(
        WalCodeModeValidationSchema.safeParse(normalizeParams("wal", [symBlankWal], "admin"))
          .success,
      ).toBe(false);
    }

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    for (const args of [
      ["notes", { target: "" }],
      ["notes", { table: "" }],
      ["notes", { table_name: "" }],
      ["main", "notes", { db: "" }],
      [{ target: "notes" }, { table: "" }],
      [{ table: "" }, { target: "notes" }],
      [{ target: "notes" }, { table_name: "" }],
      [{ target: "notes", schema: "main" }, { db: "" }],
      [{ target: "notes" }, { table: "notes" }, { tbl: "" }],
      [new Map([["target", "notes"]]), new Map([["table", ""]])],
      [{ target: "notes" }, { table: "other" }],
    ]) {
      expect(await callMethod(api.admin, "reindex", ...args)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const args of [
      ["checkpoint", "FULL", { mode: "" }],
      ["checkpoint", "FULL", { checkpoint_mode: "" }],
      ["status", "main", { db: "" }],
      ["status", { operation: "" }],
      [{ action: "status", schema: "main" }, { db: "" }],
      [{ action: "checkpoint", checkpointMode: "FULL" }, { mode: "" }],
      [{ action: "checkpoint" }, { mode: "" }, { checkpoint_mode: "FULL" }],
      [{ action: "status" }, { operation: "" }],
      [new Map([["action", "status"], ["schema", "main"]]), new Map([["db", ""]])],
    ]) {
      expect(await callMethod(api.admin, "wal", ...args)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    expect(
      await callMethod(api.admin, "reindex", { target: "notes", table: "" }, { schema: "main" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "main"."notes"' });
  });

  it("Inv 5: isolates reindex & wal normalization strictly to admin group and protects monitoring.wal", async () => {
    expect(isAdminReindexMethod("reindex", "core.reindex", "core")).toBe(false);
    expect(isAdminReindexMethod("reindex", "core.reindex")).toBe(false);
    expect(isAdminReindexMethod("reindex", undefined, "custom")).toBe(false);
    expect(isAdminReindexMethod("reindex", "admin.reindex", "admin")).toBe(true);
    expect(isAdminReindexMethod("reindex", undefined, undefined)).toBe(true);

    expect(isAdminWalMethod("wal", "monitoring.wal", "monitoring")).toBe(false);
    expect(isAdminWalMethod("wal", "monitoring.wal")).toBe(false);
    expect(isAdminWalMethod("wal", undefined, "custom")).toBe(false);
    expect(isAdminWalMethod("wal", "admin.wal", "admin")).toBe(true);
    expect(isAdminWalMethod("wal", undefined, undefined)).toBe(true);

    expect(isPreserveSnakeConflictMethod("wal", "monitoring.wal", "monitoring")).toBe(false);
    expect(isPreserveSnakeConflictMethod("reindex", "custom.reindex", "custom")).toBe(false);
    expect(tryNormalizeAdminSingleArg("main", "wal", "monitoring.wal", "monitoring")).toEqual({
      handled: false,
    });
    expect(tryNormalizeAdminSingleArg("x", "reindex", "custom.reindex", "custom")).toEqual({
      handled: false,
    });

    const customReindexSet = normalizeParams("reindex", [new Set(["x"])], "custom");
    expect((customReindexSet as Record<string, unknown>)["target"]).toBeInstanceOf(Set);
    const customWalSet = normalizeParams("wal", [new Set(["x"])], "custom");
    expect((customWalSet as Record<string, unknown>)["action"]).toBeInstanceOf(Set);
    expect(normalizeParams("reindex", [{ table_name: "a", tableName: "b" }], "custom")).toEqual({
      tableName: "b",
    });
    expect(normalizeParams("wal", [new Set(["main"])], "monitoring")).toEqual({ database: "main" });
    expect(normalizeParams("wal", ["main", "extra"], "monitoring")).toEqual({ database: "main" });

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    expect(await callMethod(api.monitoring, "wal", "main")).toMatchObject({ success: true });
  });

  it("Inv 6 & 7: verifies SQL quoting, wrapReadonlyGuards, sqlite_execute_code readonly, and Native/WASM MCP parity", async () => {
    await nativeAdapter.executeWriteQuery('CREATE TABLE "p3_canary" (id INTEGER PRIMARY KEY)');
    try {
      const api = createSqliteApi(nativeAdapter.getToolDefinitions());
      const inj = await callMethod(api.admin, "reindex", 'notes"; DROP TABLE p3_canary; --');
      expect(inj["success"]).toBe(false);
      expect(inj["code"]).toBe("RESOURCE_NOT_FOUND");
      const canary = await nativeAdapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE name = 'p3_canary'",
      );
      expect(canary.rows).toHaveLength(1);
    } finally {
      await nativeAdapter.executeWriteQuery('DROP TABLE IF EXISTS "p3_canary"');
    }

    for (const [label, adapter] of [
      ["native", nativeAdapter],
      ["wasm", wasmAdapter],
    ] as const) {
      const pair = await createMcpPair(adapter, `p3-rw-${label}`);
      openClosers.push(pair.close);

      for (const [tool, args] of [
        ["sqlite_reindex", { table: "notes", tableName: "" }],
        ["sqlite_reindex", { table: "", tableName: "notes" }],
        ["sqlite_wal", { action: "status", database: "main", db: "" }],
        ["sqlite_wal", { action: "status", database: "", db: "main" }],
      ] as const) {
        expect(parseMcpText(await pair.client.callTool({ name: tool, arguments: args }))).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools);
      const bindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, bindings, adapter);
      const boundAdmin = bindings["admin"] as Record<string, unknown>;
      expect(await callMethod(boundAdmin, "wal", "status")).toMatchObject({ success: true });
      expect(await callMethod(boundAdmin, "wal", { mode: "delete" })).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
      expect(await callMethod(boundAdmin, "reindex", "notes")).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });

      const execTool = getCodeModeTools(adapter)[0];
      expect(execTool).toBeDefined();
      const execRes = (await execTool?.handler(
        {
          readonly: true,
          code: `
            const rx = await sqlite.admin.reindex("notes");
            const ws = await sqlite.admin.wal("status");
            const wc = await sqlite.admin.wal("checkpoint");
            const wd = await sqlite.admin.wal({ mode: "delete" });
            const mw = await sqlite.monitoring.wal("main");
            return { rx, ws, wc, wd, mw };
          `,
        },
        { timestamp: new Date(), requestId: `p3-ro-${label}` },
      )) as { success: boolean; result?: Record<string, Record<string, unknown>> };
      expect(execRes.success).toBe(true);
      expect(execRes.result?.["rx"]?.["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      expect(execRes.result?.["ws"]?.["success"]).toBe(true);
      expect(execRes.result?.["wc"]?.["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      expect(execRes.result?.["wd"]?.["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      expect(execRes.result?.["mw"]?.["success"]).toBe(true);
    }
  });
});
