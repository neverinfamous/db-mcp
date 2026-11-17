/**
 * Window Function Tools - Aggregate Tests
 *
 * Tests for SQLite window function aggregate tools in native adapter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Window Function Tools - Aggregate", () => {
  let adapter: NativeSqliteAdapter;
  let tools: ToolDefinition[];
  let mockContext: RequestContext;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    // Create test table with numeric data
    await adapter.executeWriteQuery(`
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY,
        region TEXT NOT NULL,
        product TEXT NOT NULL,
        amount INTEGER NOT NULL,
        sale_date TEXT NOT NULL
      )
    `);

    // Insert test data
    await adapter.executeWriteQuery(`
      INSERT INTO sales (region, product, amount, sale_date) VALUES
        ('North', 'Widget', 100, '2024-01-01'),
        ('North', 'Widget', 150, '2024-01-02'),
        ('North', 'Gadget', 200, '2024-01-03'),
        ('South', 'Widget', 80, '2024-01-01'),
        ('South', 'Gadget', 120, '2024-01-02'),
        ('South', 'Widget', 90, '2024-01-03')
    `);

    tools = getWindowTools(adapter);
    mockContext = {
      requestId: "test-req-1",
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

  describe("sqlite_window_running_total", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_window_running_total")!;

    it("should calculate running total", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
        },
        mockContext,
      )) as {
        success: boolean;
        valueColumn: string;
        rows: { running_total: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.valueColumn).toBe("amount");
      // Verify running total is cumulative
      expect(result.rows[0].running_total).toBe(100); // First row = 100
      expect(result.rows[1].running_total).toBe(250); // 100 + 150
    });

    it("should reset running total per partition", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          partitionBy: "region",
        },
        mockContext,
      )) as {
        success: boolean;
        rows: { region: string; running_total: number }[];
      };

      expect(result.success).toBe(true);
      // Each region should have separate running totals
      const northRows = result.rows.filter((r) => r.region === "North");
      const northLastTotal = northRows[northRows.length - 1].running_total;
      expect(northLastTotal).toBe(450); // 100 + 150 + 200
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          conditions: [{ column: "region", operator: "=", value: "South" }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
    });

    it("should reject invalid table name", async () => {
      // Starts with number, invalid
      const result = (await getTool().handler(
        { table: "123", column: "amount", orderBy: "id" },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should reject invalid column name", async () => {
      // Contains dash, invalid
      const result = (await getTool().handler(
        { table: "sales", column: "bad-col", orderBy: "id" },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should support table-qualified columns, dotted columns, and schema aliases", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.rt" (
          "id.col" INTEGER PRIMARY KEY,
          "my.part" TEXT,
          "val.col" REAL
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.rt" VALUES (1, 'A', 10), (2, 'A', 20), (3, 'B', 5)
      `);

      const result = (await getTool().handler(
        {
          tableName: "dot.rt",
          valueColumn: "dot.rt.val.col",
          order: ["id.col"],
          direction: "asc",
          partition: "my.part",
          columns: "id.col, val.col",
          where: { "my.part": "A" },
          n: 10,
          skip: 0,
        },
        { ...mockContext, isCodeMode: true },
      )) as {
        success: boolean;
        rows: { "id.col": number; running_total: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.rows).toHaveLength(2);
      expect(result.rows[0].running_total).toBe(10);
      expect(result.rows[1].running_total).toBe(30);
    });

    it("should handle 64-bit integer overflow and extreme float recovery without throwing", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE rt_overflow (id INTEGER PRIMARY KEY, big_int INTEGER, big_flt REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO rt_overflow VALUES (1, 9000000000000000000, 1e308), (2, 1000000000000000000, 1e308), (3, 500, -1e308)",
      );

      const intRes = (await getTool().handler(
        { table: "rt_overflow", column: "big_int", orderBy: "id" },
        mockContext,
      )) as { success: boolean; rows: { running_total: number }[] };

      expect(intRes.success).toBe(true);
      expect(intRes.rows[1].running_total).toBeGreaterThan(9e18);

      const fltRes = (await getTool().handler(
        { table: "rt_overflow", column: "big_flt", orderBy: "id" },
        mockContext,
      )) as {
        success: boolean;
        rows: { running_total: number | string }[];
      };

      expect(fltRes.success).toBe(true);
      expect(fltRes.rows[0].running_total).toBe(1e308);
      expect(fltRes.rows[1].running_total).toBe("Infinity");
      expect(fltRes.rows[2].running_total).toBe(1e308);
    });

    it("should reject INTERVAL and generated TEXT columns as non-numeric", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE rt_types (
          id INTEGER PRIMARY KEY,
          dur INTERVAL,
          gen_txt TEXT GENERATED ALWAYS AS ('x') VIRTUAL
        )
      `);
      await adapter.executeWriteQuery("INSERT INTO rt_types (id, dur) VALUES (1, '1 day')");

      const res1 = (await getTool().handler(
        { table: "rt_types", column: "dur", orderBy: "id" },
        mockContext,
      )) as { success: boolean; code: string };
      expect(res1.success).toBe(false);
      expect(res1.code).toBe("VALIDATION_ERROR");

      const res2 = (await getTool().handler(
        { table: "rt_types", column: "gen_txt", orderBy: "id" },
        mockContext,
      )) as { success: boolean; code: string };
      expect(res2.success).toBe(false);
      expect(res2.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_window_moving_avg", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_window_moving_avg")!;

    it("should calculate moving average", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          windowSize: 3,
        },
        mockContext,
      )) as {
        success: boolean;
        valueColumn: string;
        windowSize: number;
        rows: { moving_avg: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.valueColumn).toBe("amount");
      expect(result.windowSize).toBe(3);
      expect(result.rows[0]).toHaveProperty("moving_avg");
    });

    it("should calculate moving average with default windowSize 7", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
        },
        mockContext,
      )) as {
        success: boolean;
        valueColumn: string;
        windowSize: number;
        rows: { moving_avg: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.valueColumn).toBe("amount");
      expect(result.windowSize).toBe(7);
      expect(result.rows[0]).toHaveProperty("moving_avg");
    });

    it("should accept partition", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          windowSize: 2,
          partitionBy: "region",
        },
        mockContext,
      )) as { success: boolean };

      expect(result.success).toBe(true);
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          windowSize: 2,
          conditions: [{ column: "amount", operator: ">", value: 100 }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBeGreaterThan(0);
    });

    it("should reject invalid table name", async () => {
      // Starts with number (1invalid), invalid
      const result = (await getTool().handler(
        {
          table: "1DROP",
          column: "amount",
          orderBy: "id",
          windowSize: 3,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should reject invalid column name", async () => {
      // Contains space, invalid
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "SELECT *",
          orderBy: "id",
          windowSize: 3,
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should recover from sliding window float overflow and support custom preceding/following aliases", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE ma_overflow (id INTEGER PRIMARY KEY, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO ma_overflow VALUES (1, 1e308), (2, 1e308), (3, 10), (4, 20)",
      );

      const res = (await getTool().handler(
        {
          tableName: "ma_overflow",
          avgColumn: "ma_overflow.val",
          order: "id",
          window: 2,
        },
        mockContext,
      )) as {
        success: boolean;
        rows: { id: number; moving_avg: number }[];
      };

      expect(res.success).toBe(true);
      expect(res.rows[0].moving_avg).toBe(1e308);
      expect(res.rows[1].moving_avg).toBe(1e308);
      expect(res.rows[2].moving_avg).toBeCloseTo(5e307, -295);
      expect(res.rows[3].moving_avg).toBeCloseTo(15, 5);
    });

    it("should preserve literal column names prefixed with a dotted table name in running_total and moving_avg", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.rt" (
          "dot.rt.id" INTEGER PRIMARY KEY,
          "dot.rt.part" TEXT,
          "dot.rt.val" REAL
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.rt" VALUES (1, 'A', 10), (2, 'A', 20), (3, 'B', 30)
      `);

      const rtTool = tools.find((t) => t.name === "sqlite_window_running_total")!;
      const rtRes = (await rtTool.handler(
        {
          table: "dot.rt",
          column: "dot.rt.val",
          orderBy: "dot.rt.id ASC",
          partitionBy: "dot.rt.part",
          selectColumns: ["dot.rt.id", "dot.rt.val"],
          conditions: [{ column: "dot.rt.part", operator: "=", value: "A" }],
        },
        mockContext,
      )) as {
        success: boolean;
        valueColumn: string;
        rows: { "dot.rt.id": number; running_total: number }[];
      };

      expect(rtRes.success).toBe(true);
      expect(rtRes.valueColumn).toBe("dot.rt.val");
      expect(rtRes.rows).toHaveLength(2);
      expect(rtRes.rows[0].running_total).toBe(10);
      expect(rtRes.rows[1].running_total).toBe(30);

      const maRes = (await getTool().handler(
        {
          table: "dot.rt",
          column: "dot.rt.val",
          orderBy: "dot.rt.id ASC",
          partitionBy: "dot.rt.part",
          windowSize: 2,
          selectColumns: ["dot.rt.id", "dot.rt.val"],
          conditions: [{ column: "dot.rt.part", operator: "=", value: "A" }],
        },
        mockContext,
      )) as {
        success: boolean;
        valueColumn: string;
        rows: { "dot.rt.id": number; moving_avg: number }[];
      };

      expect(maRes.success).toBe(true);
      expect(maRes.valueColumn).toBe("dot.rt.val");
      expect(maRes.rows).toHaveLength(2);
      expect(maRes.rows[0].moving_avg).toBe(10);
      expect(maRes.rows[1].moving_avg).toBe(15);
    });

    it("should reject 3-part schema.table.column non-numeric columns and disambiguate Code Mode trailing condition maps and aliases", async () => {
      const rtTool = tools.find((t) => t.name === "sqlite_window_running_total")!;
      const maTool = getTool();

      const bad3PartRT = (await rtTool.handler(
        {
          table: "sales",
          column: "main.sales.region",
          orderBy: "id",
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(bad3PartRT.success).toBe(false);
      expect(bad3PartRT.code).toBe("VALIDATION_ERROR");

      const bad3PartMA = (await maTool.handler(
        {
          table: "main.sales",
          column: "main.sales.region",
          orderBy: "id",
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(bad3PartMA.success).toBe(false);
      expect(bad3PartMA.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        "CREATE TABLE cond_map_win (id INTEGER PRIMARY KEY, amount REAL, type TEXT, mode TEXT, size TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO cond_map_win VALUES
          (1, 10, 'vip', 'fast', 'XL'),
          (2, 20, 'vip', 'fast', 'XL'),
          (3, 1000, 'regular', 'slow', 'S')`,
      );

      const { createSqliteApi } = await import(
        "../../../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(tools, mockContext).createSandboxBindings() as {
        stats: {
          windowRunningTotal: (...args: unknown[]) => Promise<{
            success: boolean;
            rowCount: number;
            rows: { id: number; running_total: number }[];
          }>;
          windowMovingAvg: (...args: unknown[]) => Promise<{
            success: boolean;
            rowCount: number;
            rows: { id: number; moving_avg: number }[];
          }>;
        };
      };

      const rtCondRes = await sqlite.stats.windowRunningTotal(
        "cond_map_win",
        "amount",
        "id",
        { type: "vip" },
      );
      expect(rtCondRes.success).toBe(true);
      expect(rtCondRes.rowCount).toBe(2);
      expect(rtCondRes.rows[1].running_total).toBe(30);

      const maCondRes = await sqlite.stats.windowMovingAvg(
        "cond_map_win",
        "amount",
        2,
        "id",
        { mode: "fast" },
      );
      expect(maCondRes.success).toBe(true);
      expect(maCondRes.rowCount).toBe(2);
      expect(maCondRes.rows[1].moving_avg).toBe(15);

      const maSizeCondRes = await sqlite.stats.windowMovingAvg(
        "cond_map_win",
        "amount",
        "id",
        { size: "XL" },
      );
      expect(maSizeCondRes.success).toBe(true);
      expect(maSizeCondRes.rowCount).toBe(2);

      const aliasRes = await sqlite.stats.windowRunningTotal({
        tbl: "cond_map_win",
        field: "amount",
        sortColumn: "id",
        sortOrder: "desc",
        cols: "id, amount",
        maxRows: 1,
        where: { type: "vip" },
      });
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.rowCount).toBe(1);
      expect(aliasRes.rows[0].id).toBe(2);
      expect(aliasRes.rows[0].running_total).toBe(20);
    });
  });
});


