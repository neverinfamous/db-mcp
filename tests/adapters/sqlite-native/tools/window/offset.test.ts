/**
 * Window Function Tools - Offset Tests
 *
 * Tests for SQLite window function offset tools in native adapter.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { getWindowTools } from "../../../../../src/adapters/sqlite-native/tools/window/index.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import type {
  RequestContext,
  ToolDefinition,
} from "../../../../../src/types/index.js";

describe("Window Function Tools - Offset", () => {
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

  describe("sqlite_window_lag_lead", () => {
    const getTool = () =>
      tools.find((t) => t.name === "sqlite_window_lag_lead")!;

    it("should calculate LAG values", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "sale_date",
          direction: "lag",
        },
        mockContext,
      )) as {
        success: boolean;
        direction: string;
        offset: number;
        rows: { lag_value: number | null }[];
      };

      expect(result.success).toBe(true);
      expect(result.direction).toBe("lag");
      expect(result.offset).toBe(1);
      // First row should have null lag_value
      expect(result.rows[0].lag_value).toBeNull();
    });

    it("should calculate LEAD values", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "sale_date",
          direction: "lead",
        },
        mockContext,
      )) as {
        success: boolean;
        direction: string;
        rows: { lead_value: number | null }[];
      };

      expect(result.success).toBe(true);
      expect(result.direction).toBe("lead");
      // Last row should have null lead_value
      const lastRow = result.rows[result.rows.length - 1];
      expect(lastRow.lead_value).toBeNull();
    });

    it("should support custom offset", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "sale_date",
          direction: "lag",
          offset: 2,
        },
        mockContext,
      )) as {
        success: boolean;
        offset: number;
        rows: { lag_value: number | null }[];
      };

      expect(result.success).toBe(true);
      expect(result.offset).toBe(2);
      // First two rows should have null lag_value
      expect(result.rows[0].lag_value).toBeNull();
      expect(result.rows[1].lag_value).toBeNull();
    });

    it("should support whereClause", async () => {
      const result = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "sale_date",
          direction: "lag",
          conditions: [{ column: "region", operator: "=", value: "North" }],
        },
        mockContext,
      )) as { success: boolean; rowCount: number };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
    });

    it("should reject invalid table name", async () => {
      // Contains space, invalid
      const result = (await getTool().handler(
        {
          table: "bad table",
          column: "amount",
          orderBy: "id",
          direction: "lag",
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
          column: "bad column",
          orderBy: "id",
          direction: "lag",
        },
        mockContext,
      )) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/Table .* does not exist|Column .* not found in table|Invalid identifier/i);
    });

    it("should support table-qualified column, dotted columns, and parameter aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE dotted_lag ("val.1" INTEGER, "cat.name" TEXT, description TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO dotted_lag ("val.1", "cat.name", description) VALUES (10, \'A\', \'d1\'), (20, \'A\', \'d2\'), (30, \'A\', \'d3\')',
      );

      const res = (await getTool().handler(
        {
          tableName: "dotted_lag",
          col: "dotted_lag.description",
          sort: ["val.1 ASC"],
          partition: ["cat.name"],
          func: "LEAD",
          leadOffset: "1",
          fallback: "NONE",
          where: { "cat.name": "A" },
          skip: 1,
        },
        mockContext,
      )) as {
        success: boolean;
        direction: string;
        offset: number;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(res.success).toBe(true);
      expect(res.direction).toBe("lead");
      expect(res.offset).toBe(1);
      expect(res.rowCount).toBe(2);
      expect(res.rows[0]?.["description"]).toBe("d2");
      expect(res.rows[0]?.["lead_value"]).toBe("d3");
      expect(res.rows[1]?.["lead_value"]).toBe("NONE");
    });

    it("should reject non-existent condition columns with COLUMN_NOT_FOUND", async () => {
      const res = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "sale_date",
          conditions: [{ column: "no_such_col", operator: "=", value: 1 }],
        },
        mockContext,
      )) as { success: boolean; code: string };

      expect(res.success).toBe(false);
      expect(res.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should support extended parameter aliases (orderColumn, sortColumn, partitionColumn, method, dir, orderDirection, count, cols)", async () => {
      const res = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderColumn: "sale_date",
          dir: "ASC",
          partitionColumn: "region",
          method: "lead",
          step: 1,
          default: -1,
          cols: ["region", "amount", "sale_date"],
          count: 4,
        },
        mockContext,
      )) as {
        success: boolean;
        direction: string;
        offset: number;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(res.success).toBe(true);
      expect(res.direction).toBe("lead");
      expect(res.offset).toBe(1);
      expect(res.rowCount).toBe(4);

      const res2 = (await getTool().handler(
        {
          schema: "main",
          tbl: "sales",
          field: "amount",
          sortColumn: "sale_date",
          sortOrder: "DESC",
          type: "lag",
          fields: ["region", "amount"],
          maxRows: 3,
        },
        mockContext,
      )) as {
        success: boolean;
        direction: string;
        rowCount: number;
      };
      expect(res2.success).toBe(true);
      expect(res2.direction).toBe("lag");
      expect(res2.rowCount).toBe(3);

      const errRes = (await getTool().handler(
        {
          table: "sales",
          column: "amount",
          orderBy: "abs(id) DESC",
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

    it("should support dotted table.column derivation, swapped (table, schema), 4-arg custom schema without order modifier, and quoted rankType/direction across Native and WASM", async () => {
      for (const AdapterCls of [NativeSqliteAdapter, SqliteAdapter]) {
        const inst = new AdapterCls();
        await inst.connect({ type: "sqlite", connectionString: ":memory:" });
        try {
          await inst.executeWriteQuery(`
            CREATE TABLE test_products (
              id INTEGER PRIMARY KEY,
              name TEXT,
              category TEXT,
              price REAL
            )
          `);
          await inst.executeWriteQuery(`
            INSERT INTO test_products VALUES
              (1, 'Laptop', 'electronics', 1299.99),
              (2, 'Mouse', 'electronics', 49.99),
              (3, 'Stand', 'accessories', 89.99),
              (4, 'Light', 'accessories', 89.99)
          `);

          const api = createSqliteApi(inst.getToolDefinitions(), {
            timestamp: new Date(),
            requestId: "test-req-p8",
          });
          const bindings = api.createSandboxBindings();
          const statsApi = bindings["stats"] as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;

          // 1. Dotted table.column / schema.table.column in windowRank
          const rDot1 = (await statsApi["windowRank"]?.(
            "test_products.price",
          )) as { success: boolean; rows: { price: number; rank: number }[] };
          expect(rDot1.success).toBe(true);
          expect(rDot1.rows[0]?.price).toBe(49.99);

          const rDot2 = (await statsApi["windowRank"]?.({
            table: "test_products.price",
          })) as { success: boolean; rows: { price: number; rank: number }[] };
          expect(rDot2.success).toBe(true);

          const rDot3 = (await statsApi["windowRank"]?.({
            orderBy: "test_products.price DESC",
          })) as { success: boolean; rows: { price: number; rank: number }[] };
          expect(rDot3.success).toBe(true);
          expect(rDot3.rows[0]?.price).toBe(1299.99);

          const rDot4 = (await statsApi["windowRank"]?.(
            "main.test_products.price DESC",
            '"dense_rank"',
            2,
          )) as {
            success: boolean;
            rankType: string;
            rows: { price: number; dense_rank: number }[];
          };
          expect(rDot4.success).toBe(true);
          expect(rDot4.rankType).toBe("dense_rank");
          expect(rDot4.rows).toHaveLength(2);

          // 2. Dotted table.column in windowLagLead
          const lDot1 = (await statsApi["windowLagLead"]?.(
            "test_products.price",
            "id ASC",
          )) as {
            success: boolean;
            rows: { id: number; lag_value: number | null }[];
          };
          expect(lDot1.success).toBe(true);
          expect(lDot1.rows[1]?.lag_value).toBe(1299.99);

          const lDot2 = (await statsApi["windowLagLead"]?.({
            column: "test_products.price",
            orderBy: "id ASC",
            direction: '"lead"',
          })) as {
            success: boolean;
            direction: string;
            rows: { id: number; lead_value: number | null }[];
          };
          expect(lDot2.success).toBe(true);
          expect(lDot2.direction).toBe("lead");
          expect(lDot2.rows[0]?.lead_value).toBe(49.99);

          const lDot3 = (await statsApi["windowLagLead"]?.({
            table: "test_products.price",
            orderBy: "id ASC",
            direction: "'LAG'",
          })) as {
            success: boolean;
            direction: string;
            rows: { id: number; lag_value: number | null }[];
          };
          expect(lDot3.success).toBe(true);
          expect(lDot3.direction).toBe("lag");

          // 3. Swapped (table, "main", ...) in windowRank and windowLagLead
          const rSwapMain = (await statsApi["windowRank"]?.(
            "test_products",
            "main",
            "price DESC",
          )) as { success: boolean; rows: { price: number; rank: number }[] };
          expect(rSwapMain.success).toBe(true);
          expect(rSwapMain.rows[0]?.price).toBe(1299.99);

          const lSwapMain = (await statsApi["windowLagLead"]?.(
            "test_products",
            "main",
            "price",
            "id ASC",
          )) as {
            success: boolean;
            rows: { id: number; lag_value: number | null }[];
          };
          expect(lSwapMain.success).toBe(true);
          expect(lSwapMain.rows[1]?.lag_value).toBe(1299.99);

          // 4. Attached database extdb: swapped (table, schema) and 4-arg without order modifier
          if (inst instanceof NativeSqliteAdapter) {
            await inst.executeScript("ATTACH DATABASE ':memory:' AS extdb");
          } else {
            await inst.rawQuery("ATTACH DATABASE ':memory:' AS extdb");
          }
          try {
            await inst.executeWriteQuery(
              "CREATE TABLE extdb.ext_sales (id INTEGER PRIMARY KEY, dept TEXT, rev INTEGER)",
            );
            await inst.executeWriteQuery(
              "INSERT INTO extdb.ext_sales VALUES (1, 'A', 100), (2, 'A', 200), (3, 'B', 150)",
            );

            const rSwapExt3 = (await statsApi["windowRank"]?.(
              "ext_sales",
              "extdb",
              "rev DESC",
            )) as { success: boolean; rows: { rev: number; rank: number }[] };
            expect(rSwapExt3.success).toBe(true);
            expect(rSwapExt3.rows[0]?.rev).toBe(200);

            const rSwapExt4 = (await statsApi["windowRank"]?.(
              "ext_sales",
              "extdb",
              "rev DESC",
              "dept",
            )) as { success: boolean; rows: { rev: number; rank: number }[] };
            expect(rSwapExt4.success).toBe(true);
            expect(rSwapExt4.rows[0]?.rev).toBe(200);

            const rExtNoMod4 = (await statsApi["windowRank"]?.(
              "extdb",
              "ext_sales",
              "rev",
              "dept",
            )) as { success: boolean; rows: { rev: number; rank: number }[] };
            expect(rExtNoMod4.success).toBe(true);
            expect(rExtNoMod4.rows[0]?.rev).toBe(100);

            const lSwapExt4 = (await statsApi["windowLagLead"]?.(
              "ext_sales",
              "extdb",
              "rev",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lSwapExt4.success).toBe(true);
            expect(lSwapExt4.rows[1]?.lag_value).toBe(100);

            // 4b. Schema + dotted table.col positional calls, dotted orderBy table derivation, and quoted numeric strings
            const rSchemaDot1 = (await statsApi["windowRank"]?.(
              "main",
              "test_products.price DESC",
            )) as { success: boolean; rows: { price: number; rank: number }[] };
            expect(rSchemaDot1.success).toBe(true);
            expect(rSchemaDot1.rows[0]?.price).toBe(1299.99);

            const rSchemaDot2 = (await statsApi["windowRank"]?.(
              "test_products.price DESC",
              "main",
            )) as { success: boolean; rows: { price: number; rank: number }[] };
            expect(rSchemaDot2.success).toBe(true);
            expect(rSchemaDot2.rows[0]?.price).toBe(1299.99);

            const rExtDot1 = (await statsApi["windowRank"]?.(
              "extdb",
              "ext_sales.rev DESC",
            )) as { success: boolean; rows: { rev: number; rank: number }[] };
            expect(rExtDot1.success).toBe(true);
            expect(rExtDot1.rows[0]?.rev).toBe(200);

            const rExtDot2 = (await statsApi["windowRank"]?.(
              "ext_sales.rev DESC",
              "extdb",
            )) as { success: boolean; rows: { rev: number; rank: number }[] };
            expect(rExtDot2.success).toBe(true);
            expect(rExtDot2.rows[0]?.rev).toBe(200);

            const lSchemaDot1 = (await statsApi["windowLagLead"]?.(
              "main",
              "test_products.price",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lSchemaDot1.success).toBe(true);
            expect(lSchemaDot1.rows[1]?.lag_value).toBe(1299.99);

            const lSchemaDot2 = (await statsApi["windowLagLead"]?.(
              "test_products.price",
              "main",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lSchemaDot2.success).toBe(true);
            expect(lSchemaDot2.rows[1]?.lag_value).toBe(1299.99);

            const lExtDot1 = (await statsApi["windowLagLead"]?.(
              "extdb",
              "ext_sales.rev",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lExtDot1.success).toBe(true);
            expect(lExtDot1.rows[1]?.lag_value).toBe(100);

            const lExtDot2 = (await statsApi["windowLagLead"]?.(
              "ext_sales.rev",
              "extdb",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lExtDot2.success).toBe(true);
            expect(lExtDot2.rows[1]?.lag_value).toBe(100);

            const lDottedOrderOnly = (await statsApi["windowLagLead"]?.({
              column: "price",
              orderBy: "test_products.id ASC",
              limit: '"2"',
              offset: "'1'",
              pageOffset: '"1"',
            })) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lDottedOrderOnly.success).toBe(true);
            expect(lDottedOrderOnly.rows).toHaveLength(2);
            expect(lDottedOrderOnly.rows[0]?.id).toBe(2);
            expect(lDottedOrderOnly.rows[0]?.lag_value).toBe(1299.99);

            const rQuotedNumAndSchemaValCol = (await statsApi["windowRank"]?.({
              schema: "main",
              valueColumn: "test_products.price DESC",
              limit: '"2"',
              offset: "'1'",
            })) as {
              success: boolean;
              rows: { id: number; price: number; rank: number }[];
            };
            expect(rQuotedNumAndSchemaValCol.success).toBe(true);
            expect(rQuotedNumAndSchemaValCol.rows).toHaveLength(2);
            expect(rQuotedNumAndSchemaValCol.rows[0]?.price).toBe(89.99);

            // 5. Dotted table.column and swapped schema in windowRunningTotal & windowMovingAvg
            const rtDotObj1 = (await statsApi["windowRunningTotal"]?.({
              table: "test_products.price",
              orderBy: "id ASC",
              limit: 2,
            })) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtDotObj1.success).toBe(true);
            expect(rtDotObj1.rows[0]?.running_total).toBe(1299.99);
            expect(rtDotObj1.rows[1]?.running_total).toBeCloseTo(1349.98, 2);

            const rtDotObj2 = (await statsApi["windowRunningTotal"]?.({
              column: "test_products.price",
              orderBy: "id ASC",
              limit: 2,
            })) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtDotObj2.success).toBe(true);
            expect(rtDotObj2.rows).toHaveLength(2);

            const rtDotPos = (await statsApi["windowRunningTotal"]?.(
              "test_products.price",
              "id",
              2,
            )) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtDotPos.success).toBe(true);
            expect(rtDotPos.rows).toHaveLength(2);
            expect(rtDotPos.rows[0]?.running_total).toBe(1299.99);

            const rtSwapObj = (await statsApi["windowRunningTotal"]?.({
              table: "main",
              schema: "test_products",
              column: "price",
              orderBy: "id",
              limit: 2,
            })) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtSwapObj.success).toBe(true);
            expect(rtSwapObj.rows).toHaveLength(2);

            const rtSwapMain = (await statsApi["windowRunningTotal"]?.(
              "test_products",
              "main",
              "price",
              "id",
              2,
            )) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtSwapMain.success).toBe(true);
            expect(rtSwapMain.rows).toHaveLength(2);

            const rtSwapExt = (await statsApi["windowRunningTotal"]?.(
              "ext_sales",
              "extdb",
              "rev",
              "id",
            )) as {
              success: boolean;
              rows: { id: number; running_total: number }[];
            };
            expect(rtSwapExt.success).toBe(true);
            expect(rtSwapExt.rows[0]?.running_total).toBe(100);
            expect(rtSwapExt.rows[1]?.running_total).toBe(300);

            const maDotObj = (await statsApi["windowMovingAvg"]?.({
              table: "test_products.price",
              orderBy: "id ASC",
              windowSize: 2,
              limit: 2,
            })) as {
              success: boolean;
              rows: { id: number; moving_avg: number }[];
            };
            expect(maDotObj.success).toBe(true);
            expect(maDotObj.rows[0]?.moving_avg).toBe(1299.99);
            expect(maDotObj.rows[1]?.moving_avg).toBeCloseTo(674.99, 2);

            const maDotPos = (await statsApi["windowMovingAvg"]?.(
              "test_products.price",
              "id",
              2,
              2,
            )) as {
              success: boolean;
              rows: { id: number; moving_avg: number }[];
            };
            expect(maDotPos.success).toBe(true);
            expect(maDotPos.rows).toHaveLength(2);
            expect(maDotPos.rows[1]?.moving_avg).toBeCloseTo(674.99, 2);

            const maSwapMain = (await statsApi["windowMovingAvg"]?.(
              "test_products",
              "main",
              "price",
              "id",
              2,
              2,
            )) as {
              success: boolean;
              rows: { id: number; moving_avg: number }[];
            };
            expect(maSwapMain.success).toBe(true);
            expect(maSwapMain.rows).toHaveLength(2);
            expect(maSwapMain.rows[1]?.moving_avg).toBeCloseTo(674.99, 2);

            const maSwapExt = (await statsApi["windowMovingAvg"]?.(
              "ext_sales",
              "extdb",
              "rev",
              "id",
              2,
            )) as {
              success: boolean;
              rows: { id: number; moving_avg: number }[];
            };
            expect(maSwapExt.success).toBe(true);
            expect(maSwapExt.rows[0]?.moving_avg).toBe(100);
            expect(maSwapExt.rows[1]?.moving_avg).toBe(150);

            // 6. Advanced dotted & multi-arg edge cases for windowRank and windowLagLead
            // (a) windowLagLead 2nd-arg dotted table.orderBy with 3+ positional args
            const lOrderDot3Args = (await statsApi["windowLagLead"]?.(
              "price",
              "test_products.id DESC",
              1,
            )) as {
              success: boolean;
              offset: number;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lOrderDot3Args.success).toBe(true);
            expect(lOrderDot3Args.offset).toBe(1);
            expect(lOrderDot3Args.rows[0]?.id).toBe(4);

            // (b) windowLagLead unquoted 3-part dotted table names with explicit column and orderBy
            await inst.executeWriteQuery(
              'CREATE TABLE "dot.test" ("id" INTEGER PRIMARY KEY, "my.col" INTEGER)',
            );
            await inst.executeWriteQuery(
              'INSERT INTO "dot.test" VALUES (1, 10), (2, 20)',
            );
            await inst.executeWriteQuery(
              'CREATE TABLE "win.dot.tbl" ("id" INTEGER PRIMARY KEY, "score" INTEGER)',
            );
            await inst.executeWriteQuery(
              'INSERT INTO "win.dot.tbl" VALUES (1, 50), (2, 75)',
            );
            const lMainDotTbl = (await statsApi["windowLagLead"]?.(
              "main.dot.test",
              "my.col",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lMainDotTbl.success).toBe(true);
            expect(lMainDotTbl.rows[1]?.lag_value).toBe(10);

            const lMultiDotTbl = (await statsApi["windowLagLead"]?.(
              "win.dot.tbl",
              "score",
              "id ASC",
            )) as {
              success: boolean;
              rows: { id: number; lag_value: number | null }[];
            };
            expect(lMultiDotTbl.success).toBe(true);
            expect(lMultiDotTbl.rows[1]?.lag_value).toBe(50);

            // (c) windowRank 2-arg dotted table.orderBy + partitionBy without order modifier
            const rDotPart1 = (await statsApi["windowRank"]?.(
              "test_products.price",
              "category",
            )) as {
              success: boolean;
              rows: { category: string; price: number; rank: number }[];
            };
            expect(rDotPart1.success).toBe(true);
            expect(rDotPart1.rows.length).toBeGreaterThan(0);

            const rDotPart2 = (await statsApi["windowRank"]?.(
              "main.test_products.price",
              "category",
            )) as {
              success: boolean;
              rows: { category: string; price: number; rank: number }[];
            };
            expect(rDotPart2.success).toBe(true);
            expect(rDotPart2.rows.length).toBeGreaterThan(0);

            // (d) windowLagLead 3-arg dotted table.column + orderBy (without modifier) + partitionBy
            const lDotPart1 = (await statsApi["windowLagLead"]?.(
              "test_products.price",
              "id",
              "category",
            )) as {
              success: boolean;
              rows: { id: number; category: string; lag_value: number | null }[];
            };
            expect(lDotPart1.success).toBe(true);
            expect(lDotPart1.rows.length).toBeGreaterThan(0);

            // (e) windowLagLead swapped 8-arg call with defaultValue and partitionBy
            const lSwap8Args = (await statsApi["windowLagLead"]?.(
              "ext_sales",
              "extdb",
              "rev",
              "id ASC",
              "lead",
              1,
              0,
              "dept",
            )) as {
              success: boolean;
              direction: string;
              rows: { id: number; dept: string; rev: number; lead_value: number | null }[];
            };
            expect(lSwap8Args.success).toBe(true);
            expect(lSwap8Args.direction).toBe("lead");
            expect(lSwap8Args.rows[0]).toHaveProperty("id");
            expect(lSwap8Args.rows[0]).toHaveProperty("dept");
            expect(lSwap8Args.rows[0]).toHaveProperty("rev");
            expect(lSwap8Args.rows[0]?.lead_value).toBe(200);
            expect(lSwap8Args.rows[1]?.lead_value).toBe(0);
          } finally {
            if (inst instanceof NativeSqliteAdapter) {
              await inst.executeScript("DETACH DATABASE extdb");
            } else {
              await inst.rawQuery("DETACH DATABASE extdb");
            }
          }
        } finally {
          await inst.disconnect();
        }
      }
    });
  });
});
