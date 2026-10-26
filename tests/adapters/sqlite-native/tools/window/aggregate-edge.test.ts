/**
 * Window Function Tools - Aggregate Edge Cases & Code Mode Positional Tests
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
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
    } finally {
      adapter.getDatabase().exec("DETACH DATABASE att_s9");
    }
  });
});
