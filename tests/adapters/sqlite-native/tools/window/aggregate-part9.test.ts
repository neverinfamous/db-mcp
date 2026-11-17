/**
 * Window Function Tools - Part 9 Stress & Positional Shorthand Edge Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createWindowRunningTotalTool as createWasmRunningTotalTool,
  createWindowMovingAvgTool as createWasmMovingAverageTool,
} from "../../../../../src/adapters/sqlite/tools/stats/window.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Window Function Tools - Part 9 Shorthands & Edge Cases", () => {
  let adapter: NativeSqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE p9_items (
        id INTEGER PRIMARY KEY,
        category TEXT NOT NULL,
        name TEXT NOT NULL,
        price REAL NOT NULL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO p9_items VALUES
        (1, 'A', 'Item1', 10),
        (2, 'A', 'Item2', 20),
        (3, 'B', 'Item3', 30),
        (4, 'B', 'Item4', 50)
    `);

    tools = getWindowTools(adapter);
    mockContext = {
      requestId: "test-req-p9-shorthand",
      timestamp: new Date(),
    };

    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
    vi.restoreAllMocks();
  });

  it("handles 5-arg/6-arg positional string selectColumns, outer-quoted dotted shorthands, swapped 3-part refs, and literal dotted tables", async () => {
    const sqlite = createSqliteApi(
      tools,
      mockContext,
    ).createSandboxBindings() as {
      stats: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };

    // 1. 5-arg windowRunningTotal and 6-arg windowMovingAvg with single-string selectColumns
    const rt5Arg = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_items",
      "price",
      "id",
      "category",
      "name",
      3,
    )) as {
      success: boolean;
      rowCount: number;
      rows: { name: string; running_total: number }[];
    };
    expect(rt5Arg.success).toBe(true);
    expect(rt5Arg.rowCount).toBe(3);
    expect(rt5Arg.rows[0]?.name).toBe("Item1");
    expect(rt5Arg.rows[1]?.running_total).toBe(30);

    const ma6Arg = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_items",
      "price",
      "id",
      2,
      "category",
      "name",
      3,
    )) as {
      success: boolean;
      rowCount: number;
      rows: { name: string; moving_avg: number }[];
    };
    expect(ma6Arg.success).toBe(true);
    expect(ma6Arg.rowCount).toBe(3);
    expect(ma6Arg.rows[0]?.name).toBe("Item1");
    expect(ma6Arg.rows[1]?.moving_avg).toBe(15);

    // 2. Outer-quoted dotted table.column and schema.table.column in object calls
    for (const payload of [
      { table: '"p9_items.price"', orderBy: "id", limit: 2 },
      { column: '"p9_items.price"', orderBy: "id", limit: 2 },
      { table: '"main.p9_items.price"', orderBy: "id", limit: 2 },
      { column: '"main.p9_items.price"', orderBy: "id", limit: 2 },
    ]) {
      const rtObj = (await sqlite.stats["windowRunningTotal"]?.(payload)) as {
        success: boolean;
        rowCount: number;
        rows: { running_total: number }[];
      };
      expect(rtObj.success).toBe(true);
      expect(rtObj.rowCount).toBe(2);
      expect(rtObj.rows[1]?.running_total).toBe(30);

      const maObj = (await sqlite.stats["windowMovingAvg"]?.({
        ...payload,
        windowSize: 2,
      })) as {
        success: boolean;
        rowCount: number;
        rows: { moving_avg: number }[];
      };
      expect(maObj.success).toBe(true);
      expect(maObj.rowCount).toBe(2);
      expect(maObj.rows[1]?.moving_avg).toBe(15);
    }

    // 3. Outer-quoted dotted shorthands in positional calls
    const rtPosQuoted2 = (await sqlite.stats["windowRunningTotal"]?.(
      '"p9_items.price"',
      "id",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtPosQuoted2.success).toBe(true);
    expect(rtPosQuoted2.rows[1]?.running_total).toBe(30);

    const rtPosQuoted3Part = (await sqlite.stats["windowRunningTotal"]?.(
      '"main.p9_items.price"',
      "id",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtPosQuoted3Part.success).toBe(true);
    expect(rtPosQuoted3Part.rows[1]?.running_total).toBe(30);

    const rtPosQuotedWithPart = (await sqlite.stats["windowRunningTotal"]?.(
      '"p9_items.price"',
      "id",
      "category",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtPosQuotedWithPart.success).toBe(true);
    expect(rtPosQuotedWithPart.rows[2]?.running_total).toBe(30);

    const maPosQuoted3 = (await sqlite.stats["windowMovingAvg"]?.(
      '"p9_items.price"',
      "id",
      2,
    )) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maPosQuoted3.success).toBe(true);
    expect(maPosQuoted3.rows[1]?.moving_avg).toBe(15);

    const maPosQuoted3Part = (await sqlite.stats["windowMovingAvg"]?.(
      '"main.p9_items.price"',
      "id",
      2,
    )) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maPosQuoted3Part.success).toBe(true);
    expect(maPosQuoted3Part.rows[1]?.moving_avg).toBe(15);

    const maPosQuotedWithPart = (await sqlite.stats["windowMovingAvg"]?.(
      '"p9_items.price"',
      "id",
      2,
      "category",
    )) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maPosQuotedWithPart.success).toBe(true);
    expect(maPosQuotedWithPart.rows[3]?.moving_avg).toBe(40);

    // 4. Swapped 3-part dotted (table.schema.column) with partitionBy
    const rtSwapped3Part = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_items.main.price",
      "id",
      "category",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtSwapped3Part.success).toBe(true);
    expect(rtSwapped3Part.rows[2]?.running_total).toBe(30);

    const maSwapped3Part = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_items.main.price",
      "id",
      2,
      "category",
    )) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maSwapped3Part.success).toBe(true);
    expect(maSwapped3Part.rows[3]?.moving_avg).toBe(40);

    // 5. Literal dotted table precedence & missing column/orderBy validation
    await adapter.executeWriteQuery(
      `CREATE TABLE "dot.p9" (id INTEGER PRIMARY KEY, val REAL)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.p9" VALUES (1, 10), (2, 20)`,
    );

    const rtDotTbl = (await sqlite.stats["windowRunningTotal"]?.(
      '"dot.p9"',
      "val",
      "id",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtDotTbl.success).toBe(true);
    expect(rtDotTbl.rows[1]?.running_total).toBe(30);

    const maDotTbl = (await sqlite.stats["windowMovingAvg"]?.(
      '"dot.p9"',
      "val",
      "id",
      2,
    )) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maDotTbl.success).toBe(true);
    expect(maDotTbl.rows[1]?.moving_avg).toBe(15);

    const rtDotMissingCol = (await sqlite.stats["windowRunningTotal"]?.({
      table: '"dot.p9"',
      orderBy: "id",
    })) as { success: boolean; code: string; error: string };
    expect(rtDotMissingCol.success).toBe(false);
    expect(rtDotMissingCol.code).toBe("VALIDATION_ERROR");
    expect(rtDotMissingCol.error).toContain("column:");

    // 6. WASM tool handler parity
    const wasmRt = createWasmRunningTotalTool(
      adapter as unknown as SqliteAdapter,
    );
    const wasmMa = createWasmMovingAverageTool(
      adapter as unknown as SqliteAdapter,
    );

    const wasmRtRes = (await wasmRt.handler(
      {
        table: '"p9_items.price"',
        column: "id",
        orderBy: "category",
        partitionBy: "name",
      },
      { ...mockContext, isCodeMode: true },
    )) as { success: boolean; rows: { name: string; running_total: number }[] };
    expect(wasmRtRes.success).toBe(true);
    expect(wasmRtRes.rows[0]?.name).toBe("Item1");

    const wasmMaRes = (await wasmMa.handler(
      {
        table: '"p9_items.price"',
        column: "id",
        orderBy: "category",
        partitionBy: "name",
        windowSize: 2,
      },
      { ...mockContext, isCodeMode: true },
    )) as { success: boolean; rows: { name: string; moving_avg: number }[] };
    expect(wasmMaRes.success).toBe(true);
    expect(wasmMaRes.rows[0]?.name).toBe("Item1");

    // 7. 2nd-arg dotted table.orderBy ("column", "table.orderBy", ...)
    const rtColDotOrd = (await sqlite.stats["windowRunningTotal"]?.(
      "price",
      "p9_items.id",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtColDotOrd.success).toBe(true);
    expect(rtColDotOrd.rows.map((r) => r.running_total)).toEqual([10, 30, 60, 110]);

    const rtColDotOrdLim = (await sqlite.stats["windowRunningTotal"]?.(
      "price",
      "p9_items.id ASC",
      2,
    )) as { success: boolean; rowCount: number; rows: { running_total: number }[] };
    expect(rtColDotOrdLim.success).toBe(true);
    expect(rtColDotOrdLim.rowCount).toBe(2);
    expect(rtColDotOrdLim.rows.map((r) => r.running_total)).toEqual([10, 30]);

    const rtColDotOrdPart = (await sqlite.stats["windowRunningTotal"]?.(
      "price",
      "p9_items.id",
      "category",
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(rtColDotOrdPart.success).toBe(true);
    expect(rtColDotOrdPart.rows.map((r) => r.running_total)).toEqual([10, 30, 30, 80]);

    const maColDotOrd = (await sqlite.stats["windowMovingAvg"]?.(
      "price",
      "p9_items.id",
      2,
      3,
    )) as { success: boolean; rowCount: number; rows: { moving_avg: number }[] };
    expect(maColDotOrd.success).toBe(true);
    expect(maColDotOrd.rowCount).toBe(3);
    expect(maColDotOrd.rows.map((r) => r.moving_avg)).toEqual([10, 15, 25]);

    // 8. Outer-quoted orderBy/partitionBy, JSON array strings, and 1-element Set/Array targets
    const rtQuotedAndJson = (await sqlite.stats["windowRunningTotal"]?.({
      table: ["p9_items"],
      column: new Set(["price"]),
      orderBy: '["id ASC", "category DESC"]',
      partitionBy: '"category, name"',
    })) as { success: boolean; rows: { running_total: number }[] };
    expect(rtQuotedAndJson.success).toBe(true);
    expect(rtQuotedAndJson.rows.map((r) => r.running_total)).toEqual([10, 20, 30, 50]);

    const maOuterQuotedArray = (await sqlite.stats["windowMovingAvg"]?.({
      column: "price",
      orderBy: ['"p9_items.id ASC"'],
      partitionBy: '["category"]',
      windowSize: 2,
    })) as { success: boolean; rows: { moving_avg: number }[] };
    expect(maOuterQuotedArray.success).toBe(true);
    expect(maOuterQuotedArray.rows.map((r) => r.moving_avg)).toEqual([10, 15, 30, 40]);

    // 9. WASM parity for 2nd-arg dotted recovery, outer-quoted clauses, and JSON array strings
    const wasmRtRecovered = (await wasmRt.handler(
      {
        table: "price.p9_items",
        column: '"id ASC"',
        orderBy: '["category"]',
      },
      { ...mockContext, isCodeMode: true },
    )) as { success: boolean; rows: { running_total: number }[] };
    expect(wasmRtRecovered.success).toBe(true);
    expect(wasmRtRecovered.rows.map((r) => r.running_total)).toEqual([10, 30, 30, 80]);
  });
});
