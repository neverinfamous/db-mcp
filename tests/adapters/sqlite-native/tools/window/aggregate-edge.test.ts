/**
 * Window Function Tools - Aggregate Edge Cases & Code Mode Positional Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  WindowRunningTotalSchema,
  WindowRunningTotalCodeModePostPreprocessSchema,
  WindowRunningTotalCodeModeValidationSchema,
  WindowMovingAvgSchema,
  WindowMovingAvgCodeModePostPreprocessSchema,
  WindowMovingAvgCodeModeValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/index.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Window Function Tools - Aggregate Edge Cases", () => {
  let adapter: NativeSqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE p9_edge (
        id INTEGER PRIMARY KEY,
        "desc" TEXT NOT NULL,
        val INTEGER NOT NULL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO p9_edge VALUES
        (1, 'g1', 100),
        (2, 'g1', 200),
        (3, 'g2', 150),
        (4, 'g2', 300)
    `);

    tools = getWindowTools(adapter);
    mockContext = {
      requestId: "test-req-p9",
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

  it("handles Set selectColumns, 'desc' column, standalone direction, outer-quoted 3-part refs, BigInt trailing options, and attached DB positional calls in windowRunningTotal and windowMovingAvg", async () => {
    const sqlite = createSqliteApi(
      tools,
      mockContext,
    ).createSandboxBindings() as {
      stats: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };

    // 1. Standalone direction ("DESC"), quoted '"desc"' partition column, and Set selectColumns
    const rtDescPart = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_edge",
      "val",
      "id",
      "DESC",
      '"desc"',
      new Set(["id", "desc", "val"]),
    )) as {
      success: boolean;
      rows: { id: number; desc: string; val: number; running_total: number }[];
    };
    expect(rtDescPart.success).toBe(true);
    expect(rtDescPart.rows[0]).toEqual({
      id: 2,
      desc: "g1",
      val: 200,
      running_total: 200,
    });
    expect(rtDescPart.rows[1]).toEqual({
      id: 1,
      desc: "g1",
      val: 100,
      running_total: 300,
    });

    const maDescPart = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge",
      "val",
      "id",
      "DESC",
      2,
      '"desc"',
      new Set(["id", "desc", "val"]),
    )) as {
      success: boolean;
      rows: { id: number; desc: string; val: number; moving_avg: number }[];
    };
    expect(maDescPart.success).toBe(true);
    expect(maDescPart.rows[0]).toEqual({
      id: 2,
      desc: "g1",
      val: 200,
      moving_avg: 200,
    });
    expect(maDescPart.rows[1]).toEqual({
      id: 1,
      desc: "g1",
      val: 100,
      moving_avg: 150,
    });

    // 2. BigInt trailing options (window, before, after) in windowMovingAvg
    const maBigIntOpts = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge",
      "val",
      "id ASC",
      {
        window: 2n,
        before: 1n,
        after: 0n,
        selectColumns: new Set(["id", "val"]),
      },
    )) as {
      success: boolean;
      windowSize: number;
      preceding: number;
      following: number;
      rows: { id: number; val: number; moving_avg: number }[];
    };
    expect(maBigIntOpts.success).toBe(true);
    expect(maBigIntOpts.windowSize).toBe(2);
    expect(maBigIntOpts.preceding).toBe(1);
    expect(maBigIntOpts.following).toBe(0);
    expect(maBigIntOpts.rows[1]?.moving_avg).toBe(150);

    // 3. Outer-quoted schema.table and outer-quoted 3-part schema.table.column
    const outerQuotedRt = (await sqlite.stats["windowRunningTotal"]?.({
      table: '"main.p9_edge"',
      column: '"main.p9_edge.val"',
      orderBy: '"main.p9_edge.id" ASC',
      partitionBy: '"main.p9_edge.desc"',
      selectColumns: ['"main.p9_edge.id"', '"main.p9_edge.val"'],
    })) as {
      success: boolean;
      rows: { id: number; val: number; running_total: number }[];
    };
    expect(outerQuotedRt.success).toBe(true);
    expect(outerQuotedRt.rows[1]?.running_total).toBe(300);

    const outerQuotedMa = (await sqlite.stats["windowMovingAvg"]?.({
      table: '"main.p9_edge"',
      column: '"main.p9_edge.val"',
      orderBy: '"main.p9_edge.id" ASC',
      partitionBy: '"main.p9_edge.desc"',
      windowSize: 2,
      selectColumns: ['"main.p9_edge.id"', '"main.p9_edge.val"'],
    })) as {
      success: boolean;
      rows: { id: number; val: number; moving_avg: number }[];
    };
    expect(outerQuotedMa.success).toBe(true);
    expect(outerQuotedMa.rows[1]?.moving_avg).toBe(150);
  });

  it("handles attached database positional schema-first calls, trailing { alias } option, and dotted table.column combinations", async () => {
    const sqlite = createSqliteApi(
      tools,
      mockContext,
    ).createSandboxBindings() as {
      stats: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };

    // 4. Attached database positional schema-first calls and trailing { alias } option
    adapter.getDatabase().exec("ATTACH DATABASE ':memory:' AS att_s9");
    try {
      await adapter.executeWriteQuery(
        `CREATE TABLE att_s9.sales_s9 (id INTEGER PRIMARY KEY, region TEXT, revenue INTEGER)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO att_s9.sales_s9 VALUES
          (1, 'East', 500),
          (2, 'East', 300),
          (3, 'West', 700)
      `);

      const attRtAlias = (await sqlite.stats["windowRunningTotal"]?.(
        "sales_s9",
        "revenue",
        "id ASC",
        { alias: "att_s9" },
      )) as {
        success: boolean;
        rows: { id: number; running_total: number }[];
      };
      expect(attRtAlias.success).toBe(true);
      expect(attRtAlias.rows[1]?.running_total).toBe(800);

      const attRtPos4 = (await sqlite.stats["windowRunningTotal"]?.(
        "att_s9",
        "sales_s9",
        "revenue",
        "id ASC",
      )) as {
        success: boolean;
        rows: { id: number; running_total: number }[];
      };
      expect(attRtPos4.success).toBe(true);
      expect(attRtPos4.rows[2]?.running_total).toBe(1500);

      const attRtPos5 = (await sqlite.stats["windowRunningTotal"]?.(
        "att_s9",
        "sales_s9",
        "revenue",
        "id ASC",
        "region",
      )) as {
        success: boolean;
        rows: { id: number; region: string; running_total: number }[];
      };
      expect(attRtPos5.success).toBe(true);
      const westRows = attRtPos5.rows.filter((r) => r.region === "West");
      expect(westRows[0]?.running_total).toBe(700);

      const attMaPos5 = (await sqlite.stats["windowMovingAvg"]?.(
        "att_s9",
        "sales_s9",
        "revenue",
        "id ASC",
        2,
      )) as {
        success: boolean;
        rows: { id: number; moving_avg: number }[];
      };
      expect(attMaPos5.success).toBe(true);
      expect(attMaPos5.rows[1]?.moving_avg).toBe(400);

      const attMaPos6 = (await sqlite.stats["windowMovingAvg"]?.(
        "att_s9",
        "sales_s9",
        "revenue",
        "id ASC",
        2,
        "region",
      )) as {
        success: boolean;
        rows: { id: number; region: string; moving_avg: number }[];
      };
      expect(attMaPos6.success).toBe(true);
      const eastMa = attMaPos6.rows.filter((r) => r.region === "East");
      expect(eastMa[1]?.moving_avg).toBe(400);

      // 5. Attached DB dotted table.column + schema combinations
      const attRtDotSchema = (await sqlite.stats["windowRunningTotal"]?.(
        "sales_s9.revenue",
        "att_s9",
        "id ASC",
      )) as {
        success: boolean;
        rows: { id: number; running_total: number }[];
      };
      expect(attRtDotSchema.success).toBe(true);
      expect(attRtDotSchema.rows[1]?.running_total).toBe(800);

      const attMaDotSchema = (await sqlite.stats["windowMovingAvg"]?.(
        "sales_s9.revenue",
        "att_s9",
        "id ASC",
        2,
      )) as {
        success: boolean;
        rows: { id: number; moving_avg: number }[];
      };
      expect(attMaDotSchema.success).toBe(true);
      expect(attMaDotSchema.rows[1]?.moving_avg).toBe(400);

      const attRtSchemaDotColObj = (await sqlite.stats["windowRunningTotal"]?.(
        "att_s9",
        { column: "sales_s9.revenue", orderBy: "id ASC" },
      )) as {
        success: boolean;
        rows: { id: number; running_total: number }[];
      };
      expect(attRtSchemaDotColObj.success).toBe(true);
      expect(attRtSchemaDotColObj.rows[1]?.running_total).toBe(800);
    } finally {
      adapter.getDatabase().exec("DETACH DATABASE att_s9");
    }
  });

  it("handles schema + dotted table.column, omitted-table dotted orderBy, and quoted numbers", async () => {
    const sqlite = createSqliteApi(
      tools,
      mockContext,
    ).createSandboxBindings() as {
      stats: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };

    // 6. Schema + dotted table.column, swapped partition+order+direction, omitted-table dotted orderBy, and quoted numbers
    const rtSchemaDotCol = (await sqlite.stats["windowRunningTotal"]?.(
      "main",
      "p9_edge.val",
      "id",
      3,
    )) as { success: boolean; rowCount: number; rows: { running_total: number }[] };
    expect(rtSchemaDotCol.success).toBe(true);
    expect(rtSchemaDotCol.rowCount).toBe(3);
    expect(rtSchemaDotCol.rows[1]?.running_total).toBe(300);

    const maSchemaDotCol = (await sqlite.stats["windowMovingAvg"]?.(
      "main",
      "p9_edge.val",
      "id",
      2,
      3,
    )) as { success: boolean; rowCount: number; rows: { moving_avg: number }[] };
    expect(maSchemaDotCol.success).toBe(true);
    expect(maSchemaDotCol.rowCount).toBe(3);
    expect(maSchemaDotCol.rows[1]?.moving_avg).toBe(150);

    const rtDotColSchema = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_edge.val",
      "main",
      "id",
      3,
    )) as { success: boolean; rowCount: number; rows: { running_total: number }[] };
    expect(rtDotColSchema.success).toBe(true);
    expect(rtDotColSchema.rows[1]?.running_total).toBe(300);

    const maDotColSchema = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge.val",
      "main",
      "id",
      2,
      3,
    )) as { success: boolean; rowCount: number; rows: { moving_avg: number }[] };
    expect(maDotColSchema.success).toBe(true);
    expect(maDotColSchema.rows[1]?.moving_avg).toBe(150);

    const rtSchemaDotColObj = (await sqlite.stats["windowRunningTotal"]?.(
      "main",
      "p9_edge.val",
      { orderBy: "id", limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(rtSchemaDotColObj.success).toBe(true);
    expect(rtSchemaDotColObj.rowCount).toBe(3);

    const maSchemaDotColObj = (await sqlite.stats["windowMovingAvg"]?.(
      "main",
      "p9_edge.val",
      { orderBy: "id", windowSize: 2, limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(maSchemaDotColObj.success).toBe(true);
    expect(maSchemaDotColObj.rowCount).toBe(3);

    const rtDotColSchemaObj = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_edge.val",
      "main",
      { orderBy: "id", limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(rtDotColSchemaObj.success).toBe(true);
    expect(rtDotColSchemaObj.rowCount).toBe(3);

    const maDotColSchemaObj = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge.val",
      "main",
      { orderBy: "id", windowSize: 2, limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(maDotColSchemaObj.success).toBe(true);
    expect(maDotColSchemaObj.rowCount).toBe(3);

    const rtSchemaPosObj = (await sqlite.stats["windowRunningTotal"]?.(
      "main",
      { table: "p9_edge", column: "val", orderBy: "id", limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(rtSchemaPosObj.success).toBe(true);
    expect(rtSchemaPosObj.rowCount).toBe(3);

    const maSchemaPosObj = (await sqlite.stats["windowMovingAvg"]?.(
      "main",
      { table: "p9_edge", column: "val", orderBy: "id", windowSize: 2, limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(maSchemaPosObj.success).toBe(true);
    expect(maSchemaPosObj.rowCount).toBe(3);

    const rtSchemaPosDottedColObj = (await sqlite.stats["windowRunningTotal"]?.(
      "main",
      { column: "p9_edge.val", orderBy: "id", limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(rtSchemaPosDottedColObj.success).toBe(true);
    expect(rtSchemaPosDottedColObj.rowCount).toBe(3);

    const maSchemaPosDottedColObj = (await sqlite.stats["windowMovingAvg"]?.(
      "main",
      { column: "p9_edge.val", orderBy: "id", windowSize: 2, limit: 3 },
    )) as { success: boolean; rowCount: number };
    expect(maSchemaPosDottedColObj.success).toBe(true);
    expect(maSchemaPosDottedColObj.rowCount).toBe(3);

    const rtOmittedTblDottedOrder = (await sqlite.stats["windowRunningTotal"]?.({
      column: "val",
      orderBy: "p9_edge.id DESC",
      limit: "'2'",
      offset: '"1"',
    })) as { success: boolean; rowCount: number; rows: { id: number }[] };
    expect(rtOmittedTblDottedOrder.success).toBe(true);
    expect(rtOmittedTblDottedOrder.rowCount).toBe(2);
    expect(rtOmittedTblDottedOrder.rows[0]?.id).toBe(3);

    const maOmittedTblDottedOrder = (await sqlite.stats["windowMovingAvg"]?.({
      column: "val",
      orderBy: "p9_edge.id DESC",
      windowSize: "'2'",
      preceding: '"1"',
      following: "`0`",
      limit: "'2'",
      offset: '"1"',
    })) as { success: boolean; rowCount: number; rows: { id: number }[] };
    expect(maOmittedTblDottedOrder.success).toBe(true);
    expect(maOmittedTblDottedOrder.rowCount).toBe(2);
    expect(maOmittedTblDottedOrder.rows[0]?.id).toBe(3);
  });

  it("handles swapped partition+order+direction and WASM schema parity", async () => {
    const sqlite = createSqliteApi(
      tools,
      mockContext,
    ).createSandboxBindings() as {
      stats: Record<string, (...args: unknown[]) => Promise<unknown>>;
    };

    const rtSwappedPartOrderDir = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_edge",
      "val",
      '"desc"',
      "id",
      "DESC",
      4,
    )) as { success: boolean; rows: { id: number; running_total: number }[] };
    expect(rtSwappedPartOrderDir.success).toBe(true);
    expect(rtSwappedPartOrderDir.rows[0]?.id).toBe(2);
    expect(rtSwappedPartOrderDir.rows[0]?.running_total).toBe(200);

    const maSwappedPartOrderDir = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge",
      "val",
      '"desc"',
      "id",
      "DESC",
      2,
      4,
    )) as { success: boolean; rows: { id: number; moving_avg: number }[] };
    expect(maSwappedPartOrderDir.success).toBe(true);
    expect(maSwappedPartOrderDir.rows[0]?.id).toBe(2);
    expect(maSwappedPartOrderDir.rows[1]?.moving_avg).toBe(150);

    const rtDotOrderPart = (await sqlite.stats["windowRunningTotal"]?.(
      "p9_edge.val",
      "id",
      '"desc"',
      4,
    )) as { success: boolean; valueColumn: string; rows: { running_total: number }[] };
    expect(rtDotOrderPart.success).toBe(true);
    expect(rtDotOrderPart.valueColumn).toBe("val");
    expect(rtDotOrderPart.rows[1]?.running_total).toBe(300);

    const maDotOrderWinPart = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge.val",
      "id",
      2,
      '"desc"',
      4,
    )) as { success: boolean; valueColumn: string; rows: { moving_avg: number }[] };
    expect(maDotOrderWinPart.success).toBe(true);
    expect(maDotOrderWinPart.valueColumn).toBe("val");
    expect(maDotOrderWinPart.rows[1]?.moving_avg).toBe(150);

    const maDotOrderPartWin = (await sqlite.stats["windowMovingAvg"]?.(
      "p9_edge.val",
      "id",
      '"desc"',
      2,
      4,
    )) as { success: boolean; valueColumn: string; rows: { moving_avg: number }[] };
    expect(maDotOrderPartWin.success).toBe(true);
    expect(maDotOrderPartWin.valueColumn).toBe("val");
    expect(maDotOrderPartWin.rows[1]?.moving_avg).toBe(150);

    // 7. WASM Direct strict rejection vs Code Mode dual-schema parity for schema-only table + dotted column/orderBy and quoted numbers
    expect(
      WindowRunningTotalSchema.safeParse({
        table: "main",
        column: "p9_edge.val",
        orderBy: "id",
        limit: "'3'",
        offset: '"1"',
      }).success,
    ).toBe(false);

    const wasmRtCodeParsed = WindowRunningTotalCodeModePostPreprocessSchema.parse({
      table: "main",
      column: "p9_edge.val",
      orderBy: "id",
      limit: "'3'",
      offset: '"1"',
    });
    const wasmRtParsed =
      WindowRunningTotalCodeModeValidationSchema.parse(wasmRtCodeParsed);
    expect(wasmRtParsed.table).toBe("main.p9_edge");
    expect(wasmRtParsed.column).toBe("val");
    expect(wasmRtParsed.limit).toBe(3);
    expect(wasmRtParsed.offset).toBe(1);

    expect(
      WindowMovingAvgSchema.safeParse({
        table: "main",
        column: "val",
        orderBy: "p9_edge.id DESC",
        windowSize: "'3'",
      }).success,
    ).toBe(false);

    const wasmMaCodeParsed = WindowMovingAvgCodeModePostPreprocessSchema.parse({
      table: "main",
      column: "val",
      orderBy: "p9_edge.id DESC",
      windowSize: "'3'",
      preceding: '"1"',
      following: "`0`",
    });
    const wasmMaParsed =
      WindowMovingAvgCodeModeValidationSchema.parse(wasmMaCodeParsed);
    expect(wasmMaParsed.table).toBe("main.p9_edge");
    expect(wasmMaParsed.orderBy).toBe("id DESC");
    expect(wasmMaParsed.windowSize).toBe(3);
    expect(wasmMaParsed.preceding).toBe(1);
    expect(wasmMaParsed.following).toBe(0);
  });
});
