/**
 * Pass 2 Hardening & Parity Tests for R-Tree & Series Table Tools
 * (`sqlite_create_rtree_table` and `sqlite_create_series_table`)
 *
 * Covers `[undefined]`/`[null]`/sparse container rejections, canonical `'""'`/`"''"`/`[]`/`{}`
 * preservation, dirty containers, non-plain prototypes, Symbol/`__proto__`/cycle guards,
 * `snake_case`/short-alias key-order collisions, positional+options conflicts, slot preservation,
 * excess-positional rejection, and Native + WASM MCP `InMemoryTransport` + Code Mode parity.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CreateRtreeTableCodeModeValidationSchema,
  CreateRtreeTablePostPreprocessSchema,
  CreateRtreeTableValidationSchema,
  CreateSeriesTableCodeModeValidationSchema,
  CreateSeriesTablePostPreprocessSchema,
  CreateSeriesTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/rtree-and-series.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  tableName = "rt_custom_box";
  dimensions = 2;
}

function makeSparseOne(): unknown[] {
  const arr: unknown[] = [];
  arr.length = 1;
  return arr;
}

function makeDirtyArray(val: unknown): unknown[] {
  return Object.assign([val], { polluted: true });
}

function makeDirtySet(val: unknown): Set<unknown> {
  return Object.assign(new Set([val]), { polluted: true });
}

function makeDirtyMap(entries: [string, unknown][]): Map<string, unknown> {
  return Object.assign(new Map(entries), { polluted: true });
}

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    throw new Error("Expected MCP callTool result with content array");
  }
  const first: unknown = result["content"][0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const parsed: unknown = JSON.parse(match?.[1] ?? rawText);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response");
  }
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
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);
  return {
    client,
    close: async () => {
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

function expectCodeModeFail(res: unknown): void {
  expect(isRecord(res)).toBe(true);
  if (!isRecord(res)) return;
  expect(res["success"]).toBe(false);
  expect(res["code"]).toBe("VALIDATION_ERROR");
  expect(String(res["error"] ?? "")).not.toContain("received symbol");
}

type RtreeSeriesMethod =
  | "createRtreeTable"
  | "createRtree"
  | "rtreeTable"
  | "rtree"
  | "createSeriesTable"
  | "createSeries"
  | "seriesTable";

async function callAdminDynamic(
  adminApi: ReturnType<typeof createSqliteApi>["admin"],
  method: RtreeSeriesMethod,
  ...args: unknown[]
): Promise<unknown> {
  const fn: unknown = Reflect.get(adminApi, method);
  if (typeof fn !== "function") {
    throw new Error(`Missing admin method ${method}`);
  }
  return (fn as (...callArgs: unknown[]) => Promise<unknown>).apply(
    adminApi,
    args,
  );
}

describe("R-Tree & Series Pass 2 Code Mode & Schema Hardening", () => {
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  let nativeClient: Client;
  let wasmClient: Client;
  let closeNative: () => Promise<void>;
  let closeWasm: () => Promise<void>;

  beforeAll(async () => {
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
    const nPair = await createMcpPair(nativeAdapter, "part10-native-harden");
    const wPair = await createMcpPair(wasmAdapter, "part10-wasm-harden");
    nativeClient = nPair.client;
    closeNative = nPair.close;
    wasmClient = wPair.client;
    closeWasm = wPair.close;
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await closeNative();
    await closeWasm();
    await nativeAdapter.disconnect();
    await wasmAdapter.disconnect();
  });

  it("preserves canonical quoted-empty and empty-container sentinels against sibling alias overwrite", () => {
    const rtreeSentinelInputs: unknown[] = [
      { tableName: '""', table: "rt_good" },
      { table: "rt_good", tableName: '""' },
      { tableName: "''", table_name: "rt_good" },
      { table_name: "rt_good", tableName: '""' },
      { tableName: [], table: "rt_good" },
      { tableName: {}, name: "rt_good" },
      { tableName: "rt_good", dimensions: {}, dims: 3 },
      { tableName: "rt_good", dimensions: [], dims: 3 },
      { tableName: "rt_good", idColumn: '""', pk: "box_id" },
      { tableName: "rt_good", schema: '""', db: "temp" },
    ];
    for (const input of rtreeSentinelInputs) {
      expect(CreateRtreeTableCodeModeValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateRtreeTablePostPreprocessSchema.safeParse(input).success).toBe(false);
    }

    const seriesSentinelInputs: unknown[] = [
      { tableName: '""', table: "ser_good", start: 1, stop: 5 },
      { table: "ser_good", tableName: '""', start: 1, stop: 5 },
      { tableName: "''", table_name: "ser_good", start: 1, stop: 5 },
      { tableName: "ser_good", start: [], from: 1, stop: 5 },
      { tableName: "ser_good", from: 1, start: [], stop: 5 },
      { tableName: "ser_good", start: 1, stop: {}, to: 5 },
      { tableName: "ser_good", start: 1, stop: 5, step: [], increment: 2 },
      { tableName: "ser_good", start: 1, stop: 5, columnName: '""', col: "n" },
      { tableName: "ser_good", start: 1, stop: 5, schema: '""', db: "temp" },
    ];
    for (const input of seriesSentinelInputs) {
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateSeriesTablePostPreprocessSchema.safeParse(input).success).toBe(false);
    }
  });

  it("rejects [undefined], [null], Set([undefined]), Set([null]), and sparse 1-element containers", () => {
    const rtreeBadFields: unknown[] = [
      { tableName: "rt_x", dimensions: [undefined] },
      { tableName: "rt_x", dimensions: [null] },
      { tableName: "rt_x", dimensions: new Set([undefined]) },
      { tableName: "rt_x", dimensions: new Set([null]) },
      { tableName: "rt_x", dimensions: makeSparseOne() },
      { tableName: "rt_x", dims: [undefined] },
      { tableName: "rt_x", schema: [undefined] },
      { tableName: "rt_x", schema: [null] },
      { tableName: "rt_x", schema: new Set([undefined]) },
      { tableName: "rt_x", db: makeSparseOne() },
      { tableName: "rt_x", idColumn: [undefined] },
      { tableName: "rt_x", idColumn: [null] },
      { tableName: "rt_x", pk: new Set([undefined]) },
      { tableName: [undefined] },
      { tableName: makeSparseOne() },
    ];
    for (const input of rtreeBadFields) {
      expect(CreateRtreeTableValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateRtreeTableCodeModeValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateRtreeTablePostPreprocessSchema.safeParse(input).success).toBe(false);
    }

    const seriesBadFields: unknown[] = [
      { tableName: "s_x", start: [undefined], stop: 5 },
      { tableName: "s_x", start: new Set([null]), stop: 5 },
      { tableName: "s_x", from: makeSparseOne(), stop: 5 },
      { tableName: "s_x", start: 1, stop: [undefined] },
      { tableName: "s_x", start: 1, to: new Set([undefined]) },
      { tableName: "s_x", start: 1, stop: 5, step: [undefined] },
      { tableName: "s_x", start: 1, stop: 5, step: [null] },
      { tableName: "s_x", start: 1, stop: 5, step: new Set([undefined]) },
      { tableName: "s_x", start: 1, stop: 5, increment: makeSparseOne() },
      { tableName: "s_x", start: 1, stop: 5, schema: [undefined] },
      { tableName: "s_x", start: 1, stop: 5, db: new Set([null]) },
      { tableName: "s_x", start: 1, stop: 5, columnName: [undefined] },
      { tableName: "s_x", start: 1, stop: 5, col: makeSparseOne() },
    ];
    for (const input of seriesBadFields) {
      expect(CreateSeriesTableValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(input).success).toBe(false);
      expect(CreateSeriesTablePostPreprocessSchema.safeParse(input).success).toBe(false);
    }
  });

  it("rejects dirty containers, non-plain prototypes, Symbols, prototype keys, and cycles in Code Mode", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const hiddenSymObj: Record<PropertyKey, unknown> = { tableName: "rt_sym", start: 1, stop: 3 };
    Object.defineProperty(hiddenSymObj, Symbol("hid"), { value: 1, enumerable: false });
    const enumSymObj: Record<PropertyKey, unknown> = {
      tableName: "rt_esym",
      start: 1,
      stop: 3,
      [Symbol("enum")]: 1,
    };
    const protoPolluted = JSON.parse('{"tableName":"rt_proto","start":1,"stop":3,"__proto__":{"x":1}}') as Record<string, unknown>;
    const ownCtor: Record<string, unknown> = { tableName: "rt_ctor", start: 1, stop: 3, constructor: "bad" };
    const nonPlain = Object.assign(Object.create({ inherited: true }) as Record<string, unknown>, {
      tableName: "rt_nonplain",
      start: 1,
      stop: 3,
    });
    const cyclic: Record<string, unknown> = { tableName: "rt_cyc", start: 1, stop: 3 };
    cyclic["self"] = cyclic;

    const badSingleInputs: unknown[] = [
      new CustomBox(),
      makeDirtyArray({ tableName: "rt_dirty", start: 1, stop: 3 }),
      makeDirtySet({ tableName: "rt_dset", start: 1, stop: 3 }),
      makeDirtyMap([["tableName", "rt_dmap"], ["start", 1], ["stop", 3]]),
      hiddenSymObj,
      enumSymObj,
      protoPolluted,
      ownCtor,
      nonPlain,
      cyclic,
    ];

    for (const bad of badSingleInputs) {
      expectCodeModeFail(await callAdminDynamic(api.admin, "createRtreeTable", bad));
      expectCodeModeFail(await callAdminDynamic(api.admin, "rtree", bad));
      expectCodeModeFail(await callAdminDynamic(api.admin, "createSeriesTable", bad));
      expectCodeModeFail(await callAdminDynamic(api.admin, "seriesTable", bad));
      expectCodeModeFail(await callAdminDynamic(api.admin, "createRtreeTable", "rt_pos_dirty", bad));
      expectCodeModeFail(await callAdminDynamic(api.admin, "createSeriesTable", "s_pos_dirty", 1, 3, bad));
    }
  });

  it("enforces snake_case conflicts, key-order preservation, -0 normalization, and blank alias parity", () => {
    const conflicts: Array<["rtree" | "series", Record<string, unknown>]> = [
      ["rtree", { table_name: "a", tableName: "b" }],
      ["rtree", { tableName: "a", table_name: "b" }],
      ["rtree", { tableName: "rt_k", id_column: "pk1", idColumn: "pk2" }],
      ["rtree", { tableName: "rt_k", idColumn: "pk2", id_column: "pk1" }],
      ["series", { table_name: "sa", tableName: "sb", start: 1, stop: 3 }],
      ["series", { tableName: "s_k", start: 1, stop: 5, step_size: 2, stepSize: 3 }],
    ];
    for (const [kind, payload] of conflicts) {
      if (kind === "rtree") {
        expect(CreateRtreeTableValidationSchema.safeParse(payload).success).toBe(false);
        expect(CreateRtreeTableCodeModeValidationSchema.safeParse(payload).success).toBe(false);
      } else {
        expect(CreateSeriesTableValidationSchema.safeParse(payload).success).toBe(false);
        expect(CreateSeriesTableCodeModeValidationSchema.safeParse(payload).success).toBe(false);
      }
    }

    const ordered = normalizeParams("createRtreeTable", [
      { tableName: "ext_mem", id_column: "rt_ext_shift", schema: "node_id" },
    ]);
    expect(isRecord(ordered)).toBe(true);
    if (isRecord(ordered)) {
      const keys = Object.keys(ordered);
      expect(keys.indexOf("idColumn")).toBeGreaterThan(-1);
      expect(keys.indexOf("schema")).toBeGreaterThan(-1);
      expect(keys.indexOf("idColumn")).toBeLessThan(keys.indexOf("schema"));
    }

    const negZero = CreateSeriesTableCodeModeValidationSchema.parse({
      tableName: "ser_neg_zero",
      start: -0,
      from: 0,
      stop: 2,
    });
    expect(Object.is(negZero.start, 0)).toBe(true);

    // Direct MCP rejects canonical/alias whitespace/empty strings literally; Code Mode prunes blank optional aliases when canonical is unset
    expect(CreateRtreeTableValidationSchema.safeParse({ tableName: "rt", schema: "  " }).success).toBe(false);
    expect(CreateRtreeTableCodeModeValidationSchema.safeParse({ tableName: "rt", schema: "  " }).success).toBe(false);
    expect(CreateRtreeTableValidationSchema.safeParse({ tableName: "rt", db: "" }).success).toBe(false);
    expect(CreateRtreeTableCodeModeValidationSchema.safeParse({ tableName: "rt", db: "" }).success).toBe(true);
    expect(CreateSeriesTableValidationSchema.safeParse({ tableName: "s", start: 1, stop: 3, columnName: "  " }).success).toBe(false);
    expect(CreateSeriesTableCodeModeValidationSchema.safeParse({ tableName: "s", start: 1, stop: 3, columnName: "  " }).success).toBe(false);
    expect(CreateSeriesTableValidationSchema.safeParse({ tableName: "s", start: 1, stop: 3, col: "" }).success).toBe(false);
    expect(CreateSeriesTableCodeModeValidationSchema.safeParse({ tableName: "s", start: 1, stop: 3, col: "" }).success).toBe(true);
  });

  it("enforces positional+options conflicts, slot preservation, gated swaps, and Native/WASM/Code Mode parity", async () => {
    const nativeApi = createSqliteApi(nativeAdapter.getToolDefinitions());
    const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions());

    // Positional vs options conflicts + unconstrained string-swap prevention + excess positionals
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "createRtreeTable", "rt_a", { tableName: "rt_b", schema: "temp" }));
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "createRtree", "rt_a", "pk_a", { idColumn: "pk_b", schema: "temp" }));
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "rtreeTable", "aux_non_builtin", { tableName: "rt_a" }));
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "createRtreeTable", "rt_a", 2, "pk_a", "temp", "extra"));
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "createSeriesTable", "s_a", 1, 5, { start: 2, schema: "temp" }));
    expectCodeModeFail(await callAdminDynamic(nativeApi.admin, "createSeries", "s_a", 1, 5, 1, "col_a", "temp", "extra"));

    // Gated (main|temp, { tableName }) promotion + empty slot index preservation on R-Tree
    const promotedRt: unknown = await callAdminDynamic(nativeApi.admin, "createRtreeTable", "temp", {
      tableName: "rt_promoted",
    });
    expect(isRecord(promotedRt) && promotedRt["success"]).toBe(true);
    expect(isRecord(promotedRt) && String(promotedRt["sql"])).toContain('"temp"."rt_promoted"');

    const slotPreservedRt: unknown = await callAdminDynamic(
      nativeApi.admin,
      "rtreeTable",
      "rt_slot_keep",
      undefined,
      "pk_kept",
      "temp",
    );
    expect(isRecord(slotPreservedRt) && slotPreservedRt["success"]).toBe(true);
    expect(isRecord(slotPreservedRt) && slotPreservedRt["columns"]).toEqual([
      "pk_kept",
      "minX",
      "maxX",
      "minY",
      "maxY",
    ]);

    // Empty slot index preservation on Series across Native + WASM + Direct MCP parity
    const slotSeriesNative: unknown = await callAdminDynamic(
      nativeApi.admin,
      "createSeries",
      "ser_slot_keep",
      1,
      5,
      undefined,
      "stepped_col",
      "temp",
    );
    const slotSeriesWasm: unknown = await callAdminDynamic(
      wasmApi.admin,
      "seriesTable",
      "ser_slot_keep",
      1,
      5,
      undefined,
      "stepped_col",
      "temp",
    );
    expect(isRecord(slotSeriesNative) && slotSeriesNative["success"]).toBe(true);
    expect(isRecord(slotSeriesNative) && slotSeriesNative["rowCount"]).toBe(5);
    expect(isRecord(slotSeriesWasm) && slotSeriesWasm["success"]).toBe(true);
    expect(isRecord(slotSeriesWasm) && slotSeriesWasm["rowCount"]).toBe(5);

    const directSerWasm = parseMcpText(
      await wasmClient.callTool({
        name: "sqlite_create_series_table",
        arguments: {
          tableName: "ser_direct_parity",
          schema: "temp",
          start: -0,
          stop: 4,
          step: 2,
          columnName: "parity_val",
        },
      }),
    );
    const directSerNative = parseMcpText(
      await nativeClient.callTool({
        name: "sqlite_create_series_table",
        arguments: {
          tableName: "ser_direct_parity",
          schema: "temp",
          start: -0,
          stop: 4,
          step: 2,
          columnName: "parity_val",
        },
      }),
    );
    expect(directSerNative["success"]).toBe(true);
    expect(directSerWasm["success"]).toBe(true);
    expect(directSerNative["rowCount"]).toBe(3);
    expect(directSerWasm["rowCount"]).toBe(3);

    // Direct MCP & Code Mode WASM graceful fallback parity for R-Tree
    const directWasmRt = parseMcpText(
      await wasmClient.callTool({
        name: "sqlite_create_rtree_table",
        arguments: { tableName: "rt_wasm_parity", schema: "temp" },
      }),
    );
    const cmWasmRt: unknown = await wasmApi.admin.createRtreeTable("rt_wasm_cm", 2, "id", "temp");
    expect(directWasmRt["success"]).toBe(false);
    expect(directWasmRt["code"]).toBe("EXTENSION_MISSING");
    expect(isRecord(cmWasmRt) && cmWasmRt["success"]).toBe(false);
    expect(isRecord(cmWasmRt) && cmWasmRt["code"]).toBe("EXTENSION_MISSING");
  });
});
