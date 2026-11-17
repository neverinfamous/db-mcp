/**
 * Window Function Tools - Ranking Tests
 *
 * Tests for SQLite window function ranking tools in native adapter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Window Function Tools - Ranking", () => {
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

  describe("getWindowTools", () => {
    it("should return 6 window function tools", () => {
      expect(tools).toHaveLength(6);
    });

    it("should include all expected tools", () => {
      const names = tools.map((t) => t.name);
      expect(names).toContain("sqlite_window_row_number");
      expect(names).toContain("sqlite_window_rank");
      expect(names).toContain("sqlite_window_lag_lead");
      expect(names).toContain("sqlite_window_running_total");
      expect(names).toContain("sqlite_window_moving_avg");
      expect(names).toContain("sqlite_window_ntile");
    });

    it("should assign all tools to stats group", () => {
      for (const tool of tools) {
        expect(tool.group).toBe("stats");
      }
    });

    it("should require read scope for all tools", () => {
      for (const tool of tools) {
        expect(tool.requiredScopes).toContain("read");
      }
    });

    it("should have readOnly annotations on all tools", () => {
      for (const tool of tools) {
        expect(
          tool.annotations,
          `${tool.name} missing annotations — will be blocked in readonly mode`,
        ).toBeDefined();
        expect(
          tool.annotations?.readOnlyHint,
          `${tool.name} should have readOnlyHint: true`,
        ).toBe(true);
      }
    });

    it("should have a title in annotations for all tools", () => {
      for (const tool of tools) {
        expect(
          tool.annotations?.title,
          `${tool.name} missing annotation title`,
        ).toBeDefined();
        expect(typeof tool.annotations?.title).toBe("string");
      }
    });
  });

  describe("sqlite_window_row_number", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_window_row_number")!;

    it("should assign row numbers based on order", async () => {
      const result = (await getTool().handler(
        { table: "sales", orderBy: "amount DESC" },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { row_number: number; amount: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(6);
      expect(result.rows).toBeDefined();
      expect(result.rows[0].row_number).toBe(1);
      expect(result.rows[0].amount).toBe(200); // Highest amount first
    });

    it("should support partitionBy", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          partitionBy: "region",
        },
        mockContext,
      )) as {
        success: boolean;
        rows: { region: string; row_number: number }[];
      };

      expect(result.success).toBe(true);
      // Each region should have row numbers 1, 2, 3
      const northRows = result.rows.filter((r) => r.region === "North");
      const rowNums = northRows.map((r) => r.row_number);
      expect(rowNums).toContain(1);
      expect(rowNums).toContain(2);
      expect(rowNums).toContain(3);
    });

    it("should support selectColumns", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount",
          selectColumns: ["region", "amount"],
        },
        mockContext,
      )) as { success: boolean; rows: Record<string, unknown>[] };

      expect(result.success).toBe(true);
      expect(result.rows[0]).toHaveProperty("region");
      expect(result.rows[0]).toHaveProperty("amount");
      expect(result.rows[0]).toHaveProperty("row_number");
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount",
          conditions: [{ column: "region", operator: "=", value: "North" }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
    });

    it("should respect limit", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount",
          limit: 2,
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });

    it("should reject invalid table names", async () => {
      // "DROP TABLE sales" contains space so it's invalid
      const result = (await getTool().handler(
        { table: "DROP TABLE sales", orderBy: "id" },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should reject malformed ORDER BY modifier sequences and trailing commas", async () => {
      const resNulls = (await getTool().handler(
        { table: "sales", orderBy: "amount NULLS" },
        mockContext,
      )) as { success: boolean };
      expect(resNulls.success).toBe(false);

      const resAscDesc = (await getTool().handler(
        { table: "sales", orderBy: "amount ASC DESC" },
        mockContext,
      )) as { success: boolean };
      expect(resAscDesc.success).toBe(false);

      const resTrailing = (await getTool().handler(
        { table: "sales", orderBy: "amount DESC," },
        mockContext,
      )) as { success: boolean };
      expect(resTrailing.success).toBe(false);
    });

    it("should support dotted column names, table-qualified columns, rowid, and aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE dotted_t ("val.1" INTEGER, "cat.name" TEXT, "dotted_t.col" INTEGER, "a,b" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO dotted_t ("val.1", "cat.name", "dotted_t.col", "a,b") VALUES (10, \'A\', 100, \'x\'), (20, \'A\', 200, \'y\'), (15, \'B\', 150, \'z\')',
      );

      const res = (await getTool().handler(
        {
          tableName: "dotted_t",
          sort: 'main.dotted_t."val.1" DESC, "dotted_t.col" ASC',
          partition: "cat.name",
          columns: ["rowid", "val.1", "dotted_t.col", "a,b"],
          where: { "dotted_t.col": 200 },
        },
        mockContext,
      )) as { success: boolean; rowCount: number; rows: Record<string, unknown>[] };

      expect(res.success).toBe(true);
      expect(res.rowCount).toBe(1);
      expect(res.rows[0]?.["val.1"]).toBe(20);
      expect(res.rows[0]?.["dotted_t.col"]).toBe(200);
      expect(res.rows[0]?.["a,b"]).toBe("y");

      const codeModeRes = (await getTool().handler(
        {
          tableName: "dotted_t",
          sort: ["main.dotted_t.val.1 DESC", '"dotted_t.col" ASC'],
          partition: ["cat.name"],
          columns: '"rowid", "val.1", "dotted_t.col", "a,b"',
          where: { "dotted_t.col": 200 },
        },
        { ...mockContext, isCodeMode: true },
      )) as { success: boolean; rowCount: number; rows: Record<string, unknown>[] };

      expect(codeModeRes.success).toBe(true);
      expect(codeModeRes.rowCount).toBe(1);
      expect(codeModeRes.rows[0]?.["val.1"]).toBe(20);
      expect(codeModeRes.rows[0]?.["dotted_t.col"]).toBe(200);
      expect(codeModeRes.rows[0]?.["a,b"]).toBe("y");
    });
  });

  describe("sqlite_window_rank", () => {
    const getTool = () => tools.find((t) => t.name === "sqlite_window_rank")!;

    it("should calculate RANK by default", async () => {
      const result = (await getTool().handler(
        { table: "sales", orderBy: "amount DESC" },
        mockContext,
      )) as {
        success: boolean;
        rankType: string;
        rows: { rank: number }[];
      };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.rankType).toBe("rank");
      expect(result.rows[0].rank).toBe(1);
    });

    it("should support DENSE_RANK", async () => {
      const result = (await getTool().handler(
        { table: "sales", orderBy: "amount DESC", rankType: "dense_rank" },
        mockContext,
      )) as { success: boolean; rankType: string };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.rankType).toBe("dense_rank");
    });

    it("should support PERCENT_RANK", async () => {
      const result = (await getTool().handler(
        { table: "sales", orderBy: "amount DESC", rankType: "percent_rank" },
        mockContext,
      )) as {
        success: boolean;
        rankType: string;
        rows: { percent_rank: number }[];
      };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.rankType).toBe("percent_rank");
      // First row should have rank 0
      expect(result.rows[0].percent_rank).toBe(0);
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          conditions: [{ column: "region", operator: "=", value: "North" }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
    });

    it("should reject invalid table names", async () => {
      // Starts with number, invalid
      const result = (await getTool().handler(
        { table: "1invalid", orderBy: "id" },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should support dotted column names, table-qualified columns, rankType aliases, and parameter aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE dotted_rank ("val.1" INTEGER, "cat.name" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO dotted_rank ("val.1", "cat.name") VALUES (10, \'A\'), (20, \'A\'), (20, \'A\'), (15, \'B\')',
      );

      const codeModeContext: RequestContext = {
        ...mockContext,
        isCodeMode: true,
      };
      const res = (await getTool().handler(
        {
          tableName: "dotted_rank",
          valueColumn: "val.1",
          direction: "DESC",
          partition: ["cat.name"],
          type: "dense",
          columns: ["rowid", "val.1", "dotted_rank.cat.name"],
          where: { "cat.name": "A" },
          skip: 1,
        },
        codeModeContext,
      )) as {
        success: boolean;
        rankType: string;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(res.success).toBe(true);
      expect(res.rankType).toBe("dense_rank");
      expect(res.rowCount).toBe(2);
      expect(res.rows[0]?.["dense_rank"]).toBe(1);
      expect(res.rows[1]?.["dense_rank"]).toBe(2);
    });

    it("should reject non-existent condition columns with COLUMN_NOT_FOUND", async () => {
      const res = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          conditions: [{ column: "no_such_col", operator: "=", value: 1 }],
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(res.success).toBe(false);
      expect(res.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should support extended rankType values (pct_rank, cumulative_distribution) and aliases (mode, rank, sortColumn, count, cols)", async () => {
      const codeModeContext: RequestContext = {
        ...mockContext,
        isCodeMode: true,
      };
      const pctRes = (await getTool().handler(
        {
          table: "sales",
          sortColumn: "amount",
          dir: "DESC",
          mode: "pct_rank",
          cols: ["region", "amount"],
          count: 3,
        },
        codeModeContext,
      )) as {
        success: boolean;
        rankType: string;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(pctRes.success).toBe(true);
      expect(pctRes.rankType).toBe("percent_rank");
      expect(pctRes.rowCount).toBe(3);

      const cumeRes = (await getTool().handler(
        {
          table: "sales",
          col: "amount",
          orderDirection: "ASC",
          rank: "cumulative_distribution",
          fields: ["region", "amount"],
          maxRows: 4,
        },
        codeModeContext,
      )) as {
        success: boolean;
        rankType: string;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(cumeRes.success).toBe(true);
      expect(cumeRes.rankType).toBe("cume_dist");
      expect(cumeRes.rowCount).toBe(4);

      const errRes = (await getTool().handler(
        {
          table: "sales",
          orderBy: "abs(amount) DESC",
        },
        mockContext,
      )) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(errRes.success).toBe(false);
      expect(errRes.code).toBe("NATIVE_WINDOW_INVALID_ORDERBY");
      expect(errRes.error).not.toContain("<redacted_path>");
      expect(errRes.error).toContain("ASC/DESC/NULLS");
    });
  });

  describe("sqlite_window_ntile", () => {
    const getTool = () => tools.find((t) => t.name === "sqlite_window_ntile")!;

    it("should divide into quartiles", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          buckets: 4,
        },
        mockContext,
      )) as { success: boolean; buckets: number; rows: { ntile: number }[] };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.buckets).toBe(4);
      // All rows should have bucket between 1 and 4
      for (const row of result.rows) {
        expect(row.ntile).toBeGreaterThanOrEqual(1);
        expect(row.ntile).toBeLessThanOrEqual(4);
      }
    });

    it("should support partitionBy", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          buckets: 2,
          partitionBy: "region",
        },
        mockContext,
      )) as { success: boolean; rows: { ntile: number }[] };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      // Buckets should be 1 or 2 within each region
      for (const row of result.rows) {
        expect(row.ntile).toBeGreaterThanOrEqual(1);
        expect(row.ntile).toBeLessThanOrEqual(2);
      }
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          orderBy: "amount DESC",
          buckets: 2,
          conditions: [{ column: "product", operator: "=", value: "Widget" }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      console.log("RESULT:", result);
      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(4); // 4 Widget sales
    });

    it("should reject invalid table name", async () => {
      // Contains dash, invalid
      const result = (await getTool().handler(
        { table: "bad-table", orderBy: "id", buckets: 4 },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should support dotted identifiers, table-qualified columns, and extended aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.ntile" ("id" INTEGER PRIMARY KEY, "my.val" REAL, "my.grp" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.ntile" VALUES (1, 10, \'A\'), (2, 20, \'A\'), (3, 30, \'B\'), (4, 40, \'B\')',
      );

      const codeModeContext: RequestContext = {
        ...mockContext,
        isCodeMode: true,
      };
      const dotRes = (await getTool().handler(
        {
          name: "dot.ntile",
          tiles: 2,
          sort: '"my.val"',
          direction: "DESC",
          groupBy: '"my.grp"',
          columns: "id, my.val, my.grp",
          filter: [{ column: "my.val", operator: ">=", value: 10 }],
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(dotRes.success).toBe(true);
      expect(dotRes.rowCount).toBe(4);
      expect(dotRes.rows[0]?.["my.val"]).toBe(20);
      expect(dotRes.rows[0]?.["ntile"]).toBe(1);

      const qualRes = (await getTool().handler(
        {
          table: "sales",
          n: 3,
          orderBy: "sales.amount DESC",
          partitionBy: "sales.region",
          selectColumns: ["sales.id", "sales.amount"],
          conditions: [{ column: "sales.amount", operator: ">", value: 0 }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(qualRes.success).toBe(true);
      expect(qualRes.rowCount).toBe(6);

      const badCond = (await getTool().handler(
        {
          table: "sales",
          buckets: 4,
          orderBy: "amount DESC",
          conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
        },
        mockContext,
      )) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");

      await adapter.executeWriteQuery(
        'CREATE TABLE "pref_ntile" ("id" INTEGER PRIMARY KEY, "pref_ntile.col" REAL, "pref_ntile.grp" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "pref_ntile" VALUES (1, 10, \'A\'), (2, 20, \'A\'), (3, 30, \'B\'), (4, 40, \'B\')',
      );
      const prefRes = (await getTool().handler(
        {
          table: "pref_ntile",
          buckets: 2,
          orderBy: '"pref_ntile.col" DESC',
          partitionBy: '"pref_ntile.grp"',
          selectColumns: '["id", "pref_ntile.col", "pref_ntile.grp"]',
          conditions: [
            { column: "pref_ntile.col", operator: ">", value: 5 },
            { column: "rowid", operator: ">=", value: 1 },
          ],
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(prefRes.success).toBe(true);
      expect(prefRes.rowCount).toBe(4);
      expect(prefRes.rows[0]?.["pref_ntile.col"]).toBe(20);
      expect(prefRes.rows[0]?.["ntile"]).toBe(1);

      // When buckets is explicitly provided, 'n' should act as a limit alias rather than being deleted
      const nAsLimitRes = (await getTool().handler(
        {
          tbl: "sales",
          buckets: 2,
          field: "amount",
          sortOrder: "desc",
          n: 3,
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { amount: number; ntile: number }[];
      };
      expect(nAsLimitRes.success).toBe(true);
      expect(nAsLimitRes.rowCount).toBe(3);
      expect(nAsLimitRes.rows[0]?.amount).toBe(200);
      expect(nAsLimitRes.rows[0]?.ntile).toBe(1);
    });

    it("should preserve user column named _mcp_ntile_ and recover 4-arg custom attached schema calls", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "collision_ntile" ("id" INTEGER PRIMARY KEY, "val" INTEGER, "_mcp_ntile_" TEXT, "ntile" TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO \"collision_ntile\" VALUES (1, 10, 'u1', 'old1'), (2, 20, 'u2', 'old2'), (3, 30, 'u3', 'old3'), (4, 40, 'u4', 'old4')",
      );

      const colRes = (await getTool().handler(
        {
          table: "collision_ntile",
          buckets: 2,
          orderBy: "val DESC",
        },
        mockContext,
      )) as {
        success: boolean;
        rows: { id: number; val: number; _mcp_ntile_: string; ntile: number }[];
      };
      expect(colRes.success).toBe(true);
      expect(colRes.rows[0]?.val).toBe(40);
      expect(colRes.rows[0]?.ntile).toBe(1);
      expect(colRes.rows[0]?._mcp_ntile_).toBe("u4");
      expect(colRes.rows[3]?.ntile).toBe(2);
      expect(colRes.rows[3]?._mcp_ntile_).toBe("u1");

      await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_ntile");
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_ntile.items (id INTEGER PRIMARY KEY, val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_ntile.items VALUES (1, 10), (2, 20), (3, 30), (4, 40)",
      );

      const codeModeContext: RequestContext = {
        ...mockContext,
        isCodeMode: true,
      };

      // Recovery when partitionBy holds table name (e.g. ("aux_ntile", "items", 2, "val DESC"))
      const recPart = (await getTool().handler(
        {
          table: "aux_ntile",
          partitionBy: "items",
          buckets: 2,
          orderBy: "val DESC",
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { id: number; val: number; ntile: number }[];
      };
      expect(recPart.success).toBe(true);
      expect(recPart.rowCount).toBe(4);
      expect(recPart.rows[0]?.val).toBe(40);
      expect(recPart.rows[0]?.ntile).toBe(1);

      // Recovery when orderBy holds table name and partitionBy holds column (e.g. ("aux_ntile", "items", 2, "val"))
      const recOrder = (await getTool().handler(
        {
          table: "aux_ntile",
          orderBy: "items",
          buckets: 2,
          partitionBy: "val",
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { id: number; val: number; ntile: number }[];
      };
      expect(recOrder.success).toBe(true);
      expect(recOrder.rowCount).toBe(4);
      expect(recOrder.rows[0]?.val).toBe(10);
      expect(recOrder.rows[0]?.ntile).toBe(1);

      // Dotted table.column derivation and swapped (table, schema) recovery
      const dottedTblRes = (await getTool().handler(
        {
          table: "sales.amount",
          buckets: 2,
          direction: "DESC",
          selectColumns: ["*", "id", "ID"],
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { amount: number; ntile: number }[];
      };
      expect(dottedTblRes.success).toBe(true);
      expect(dottedTblRes.rowCount).toBe(6);
      expect(dottedTblRes.rows[0]?.amount).toBe(200);
      expect(dottedTblRes.rows[0]?.ntile).toBe(1);

      const dottedOrderRes = (await getTool().handler(
        {
          orderBy: "sales.amount DESC",
          buckets: 2,
        },
        mockContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { amount: number; ntile: number }[];
      };
      expect(dottedOrderRes.success).toBe(true);
      expect(dottedOrderRes.rowCount).toBe(6);
      expect(dottedOrderRes.rows[0]?.amount).toBe(200);

      const swappedDotRes = (await getTool().handler(
        {
          table: "items.aux_ntile",
          buckets: 2,
          orderBy: "val DESC",
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
      };
      expect(swappedDotRes.success).toBe(true);
      expect(swappedDotRes.rowCount).toBe(4);

      const swappedPartRes = (await getTool().handler(
        {
          table: "items",
          buckets: 2,
          orderBy: "val DESC",
          partitionBy: "aux_ntile",
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
      };
      expect(swappedPartRes.success).toBe(true);
      expect(swappedPartRes.rowCount).toBe(4);

      const tupleTblRes = (await getTool().handler(
        {
          table: ["sales", "amount DESC", 2],
          selectColumns: ["id, amount"],
          limit: [3],
        },
        codeModeContext,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { id: number; amount: number; ntile: number }[];
      };
      expect(tupleTblRes.success).toBe(true);
      expect(tupleTblRes.rowCount).toBe(3);
      expect(tupleTblRes.rows[0]?.amount).toBe(200);
    });
  });
});
