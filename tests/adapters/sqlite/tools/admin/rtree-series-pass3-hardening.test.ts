/**
 * Pass 3 Invariant Verification & Parity Tests for R-Tree & Series Table Tools
 * (`sqlite_create_rtree_table` and `sqlite_create_series_table`)
 *
 * Verifies all 7 Pass 3 invariants:
 * 1. Cyclic 1-element Array/Set guards & zero double-unwrap (`[[1]]`, `[new Set([2])]`, `[["x"]]`)
 * 2. Positional + blank options overrides & multi-record blank overrides rejected
 * 3. Key-order-independent `snake_case` vs `camelCase` vs short aliases across Objects & Maps
 * 4. Strict `groupName === "admin"` / `scopedKey.startsWith("admin.")` isolation
 * 5. `wrapReadonlyGuards` coverage on all 7 canonical & alias methods (Native + WASM)
 * 6. SQL identifier quoting safety, `-0` normalization & safe-integer bounds
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CreateRtreeTableCodeModeValidationSchema,
  CreateRtreeTableValidationSchema,
  CreateSeriesTableCodeModeValidationSchema,
  CreateSeriesTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/rtree-and-series.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  isAdminCreateRtreeMethod,
  isAdminCreateSeriesMethod,
} from "../../../../../src/codemode/normalization/groups/admin/rtree-series-helpers.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function expectValidationFail(res: unknown): void {
  expect(isRecord(res)).toBe(true);
  if (!isRecord(res)) return;
  expect(res["success"]).toBe(false);
  expect(res["code"]).toBe("VALIDATION_ERROR");
  expect(String(res["error"] ?? "")).not.toContain("received symbol");
}

async function callAdminMethod(
  adminApi: ReturnType<typeof createSqliteApi>["admin"],
  method: string,
  ...args: unknown[]
): Promise<unknown> {
  const fn: unknown = Reflect.get(adminApi, method);
  if (typeof fn !== "function") {
    throw new Error(`Missing admin method: ${method}`);
  }
  return (fn as (...callArgs: unknown[]) => Promise<unknown>).apply(
    adminApi,
    args,
  );
}

describe("R-Tree & Series Pass 3 Gold-Standard Invariants", () => {
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;

  beforeAll(async () => {
    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: ":memory:" });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect();
    await wasmAdapter.disconnect();
  });

  it("guards cyclic 1-element Array/Set and rejects nested double-unwrapping containers", async () => {
    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    const cycSet = new Set<unknown>();
    cycSet.add(cycSet);

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const nestedBad: unknown[] = [
      cycArr,
      cycSet,
      [["rt_nested"]],
      [new Set(["rt_nested_set"])],
      new Set([["rt_set_arr"]]),
      new Set([new Set(["rt_set_set"])]),
      [[{ tableName: "rt_nested_obj" }]],
      [new Set([{ tableName: "rt_set_obj" }])],
      { tableName: [["rt_field_arr"]] },
      { tableName: [new Set(["rt_field_set"])] },
      { tableName: "rt_ok", dimensions: [[2]] },
      { tableName: "rt_ok", dimensions: [new Set([2])] },
      { tableName: "s_ok", start: [[1]], stop: 5 },
      { tableName: "s_ok", start: 1, stop: [new Set([5])] },
      { tableName: "s_ok", start: 1, stop: 5, step: [[1]] },
    ];

    for (const bad of nestedBad) {
      expect(CreateRtreeTableValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateRtreeTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateSeriesTableValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);

      for (const method of ["createRtreeTable", "rtree", "createSeriesTable", "seriesTable"]) {
        expectValidationFail(await callAdminMethod(api.admin, method, bad));
      }
    }

    expectValidationFail(
      await callAdminMethod(api.admin, "createRtreeTable", [["rt_m"]], [new Set([2])]),
    );
    expectValidationFail(
      await callAdminMethod(api.admin, "createSeriesTable", [["s_m"]], [1], [new Set([5])]),
    );
  });

  it("rejects positional+blank options overrides and multi-record blank overrides while keeping -0 parity", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const badRtreeMulti: unknown[][] = [
      ["rt_a", { tableName: "" }],
      ["rt_a", { table: "  " }],
      ["rt_a", { db: "" }],
      ["rt_a", { col: "" }],
      ["", { tableName: "rt_a" }],
      ["rt_a", 2, "", { idColumn: "pk" }],
      ["rt_a", { tableName: "rt_a" }, { db: "" }],
      [{ tableName: "rt_a" }, { tableName: "" }],
      [{ tableName: "rt_a" }, { table: "  " }],
      [{ tableName: "" }, { tableName: "rt_a" }],
      [{ tableName: "rt_a", schema: "temp" }, { db: "" }],
      [new Map([["tableName", "rt_a"]]), new Map([["table", ""]])],
    ];
    for (const args of badRtreeMulti) {
      expectValidationFail(await callAdminMethod(api.admin, "createRtreeTable", ...args));
      expect(CreateRtreeTableCodeModeValidationSchema.safeParse(args).success).toBe(false);
    }

    const badSeriesMulti: unknown[][] = [
      ["s_a", 1, 5, { increment: "" }],
      ["s_a", 1, 5, { col: "" }],
      ["s_a", 1, 5, { db: "" }],
      ["", 1, 5, { tableName: "s_a" }],
      [{ tableName: "s_a", start: 1, stop: 5 }, { increment: "" }],
      [{ tableName: "s_a", start: 1, stop: 5 }, { table: "" }],
      [{ tableName: "", start: 1, stop: 5 }, { tableName: "s_a" }],
    ];
    for (const args of badSeriesMulti) {
      expectValidationFail(await callAdminMethod(api.admin, "createSeriesTable", ...args));
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(args).success).toBe(false);
    }

    const negZeroMerge: unknown = await callAdminMethod(
      api.admin,
      "createSeriesTable",
      { tableName: "ser_p3_nz_merge", start: -0, stop: 2, schema: "temp" },
      { start: 0 },
    );
    expect(isRecord(negZeroMerge) && negZeroMerge["success"]).toBe(true);
    expect(isRecord(negZeroMerge) && negZeroMerge["rowCount"]).toBe(3);
  });

  it("enforces key-order-independent snake_case/camelCase/short aliases across Objects and Maps", async () => {
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const conflictingInputs: unknown[] = [
      { table_name: "a", tableName: "b" },
      { tableName: "b", table_name: "a" },
      new Map([["table_name", "a"], ["tableName", "b"]]),
      new Map([["tableName", "b"], ["table_name", "a"]]),
      new Map([["table_name", "a"], ["table", "b"]]),
      new Map([["table", "b"], ["table_name", "a"]]),
      new Map([["tableName", "rt"], ["id_column", "pk1"], ["id", "pk2"]]),
      new Map([["id", "pk2"], ["id_column", "pk1"], ["tableName", "rt"]]),
      new Map<string, unknown>([
        ["tableName", "s"],
        ["start", 1],
        ["stop", 5],
        ["step_size", 2],
        ["increment", 3],
      ]),
      new Map<string, unknown>([
        ["increment", 3],
        ["step_size", 2],
        ["stop", 5],
        ["start", 1],
        ["tableName", "s"],
      ]),
    ];

    for (const bad of conflictingInputs) {
      expect(CreateRtreeTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expectValidationFail(await callAdminMethod(api.admin, "createRtreeTable", bad));
      expectValidationFail(await callAdminMethod(api.admin, "createSeriesTable", bad));
    }

    const okRtreeMap: unknown = await callAdminMethod(
      api.admin,
      "createRtree",
      new Map<string, unknown>([
        ["table_name", "rt_p3_map_ok"],
        ["tableName", "rt_p3_map_ok"],
        ["schema", "temp"],
        ["dims", "2"],
      ]),
    );
    expect(isRecord(okRtreeMap) && okRtreeMap["success"]).toBe(true);

    const okSeriesMap: unknown = await callAdminMethod(
      api.admin,
      "createSeries",
      new Map<string, unknown>([
        ["table_name", "ser_p3_map_ok"],
        ["tableName", "ser_p3_map_ok"],
        ["start", "-0"],
        ["from", 0],
        ["to", "2"],
        ["schema", "temp"],
      ]),
    );
    expect(isRecord(okSeriesMap) && okSeriesMap["success"]).toBe(true);
    expect(isRecord(okSeriesMap) && okSeriesMap["rowCount"]).toBe(3);
  });

  it("isolates admin R-Tree and Series normalizers strictly to admin group and admin.* scopedKeys", () => {
    expect(isAdminCreateRtreeMethod("rtree", "geo.rtree", "geo")).toBe(false);
    expect(isAdminCreateRtreeMethod("rtree", "geo.rtree")).toBe(false);
    expect(isAdminCreateRtreeMethod("rtree", "admin.rtree", "admin")).toBe(true);
    expect(isAdminCreateRtreeMethod("createRtreeTable", undefined, undefined)).toBe(true);

    expect(isAdminCreateSeriesMethod("createSeries", "schema.createSeries", "schema")).toBe(false);
    expect(isAdminCreateSeriesMethod("seriesTable", undefined, "core")).toBe(false);
    expect(isAdminCreateSeriesMethod("seriesTable", "admin.seriesTable", "admin")).toBe(true);

    expect(normalizeParams("rtree", ["temp", "x"], "geo")).toEqual({
      tableName: "temp",
      dimensions: "x",
    });
    expect(normalizeParams("rtree", ["temp", "x"], "admin")).toEqual({
      schema: "temp",
      tableName: "x",
    });
    expect(normalizeParams("createSeries", ["temp", "s", 1, 5], "schema")).toEqual({
      tableName: "temp",
      start: "s",
      stop: 1,
      step: 5,
    });
    expect(normalizeParams("createSeries", ["temp", "s", 1, 5], "admin")).toEqual({
      schema: "temp",
      tableName: "s",
      start: 1,
      stop: 5,
    });
  });

  it("blocks all 7 R-Tree and Series canonical and alias methods in readonly mode across Native and WASM", async () => {
    const methods = [
      "createRtreeTable",
      "createRtree",
      "rtreeTable",
      "rtree",
      "createSeriesTable",
      "createSeries",
      "seriesTable",
    ] as const;

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const handlerSpy = vi.fn().mockResolvedValue({ success: true });
      const tools = adapter.getToolDefinitions().map((t) =>
        t.name === "sqlite_create_rtree_table" ||
        t.name === "sqlite_create_series_table"
          ? { ...t, handler: handlerSpy }
          : t,
      );
      const api = createSqliteApi(tools, { timestamp: new Date(), requestId: "ro-p3", readonly: true }, { readonly: true });
      const bindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, bindings, adapter);

      for (const m of methods) {
        const res = await callAdminMethod(api.admin, m, "ro_tbl", 1, 3);
        expect(isRecord(res)).toBe(true);
        if (isRecord(res)) {
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("CODEMODE_READONLY_VIOLATION");
        }
      }
      expect(handlerSpy).not.toHaveBeenCalled();
    }
  });

  it("rejects out-of-range integers and safely double-quote escapes SQL identifiers", async () => {
    const badInts: unknown[] = [
      { tableName: "s_oob", start: "9007199254740992", stop: 1 },
      { tableName: "s_oob", start: 9007199254740992n, stop: 1 },
      { tableName: "s_oob", start: "NaN", stop: 1 },
      { tableName: "s_oob", start: "Infinity", stop: 1 },
      { tableName: "s_oob", start: "0x10", stop: 1 },
    ];
    for (const bad of badInts) {
      expect(CreateSeriesTableValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateSeriesTableCodeModeValidationSchema.safeParse(bad).success).toBe(false);
    }

    const nativeApi = createSqliteApi(nativeAdapter.getToolDefinitions());
    const injRt: unknown = await callAdminMethod(nativeApi.admin, "createRtreeTable", {
      tableName: 'rt"; DROP TABLE sqlite_master; --',
      idColumn: 'id"; --',
      schema: "temp",
    });
    expect(isRecord(injRt) && injRt["success"]).toBe(true);
    expect(isRecord(injRt) && String(injRt["sql"])).toBe(
      'CREATE VIRTUAL TABLE "temp"."rt""; DROP TABLE sqlite_master; --" USING rtree("id""; --", minX, maxX, minY, maxY)',
    );

    const injSer: unknown = await callAdminMethod(nativeApi.admin, "createSeriesTable", {
      tableName: 'ser"; DROP TABLE sqlite_master; --',
      columnName: 'val"; --',
      start: 1,
      stop: 2,
      schema: "temp",
    });
    expect(isRecord(injSer) && injSer["success"]).toBe(true);
    expect(isRecord(injSer) && injSer["rowCount"]).toBe(2);
  });
});
