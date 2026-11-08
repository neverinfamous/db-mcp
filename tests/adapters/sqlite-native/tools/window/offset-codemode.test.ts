/**
 * Window Function Tools - Code Mode Extended Normalization Tests
 *
 * Tests for SQLite window function Code Mode normalization (schema + dotted table.col,
 * runningTotal/movingAvg swapped schema & dotted derivations, and multi-dot table names)
 * across both Native and WASM adapters.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";

type StatsApiMap = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface AdapterFixture {
  inst: NativeSqliteAdapter | SqliteAdapter;
  statsApi: StatsApiMap;
}

describe("Window Function Tools - Code Mode Extended Normalization", () => {
  const fixtures: AdapterFixture[] = [];

  beforeAll(async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    for (const AdapterCls of [NativeSqliteAdapter, SqliteAdapter]) {
      const inst = new AdapterCls();
      await inst.connect({ type: "sqlite", connectionString: ":memory:" });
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

      if (inst instanceof NativeSqliteAdapter) {
        await inst.executeScript("ATTACH DATABASE ':memory:' AS extdb");
      } else {
        await inst.rawQuery("ATTACH DATABASE ':memory:' AS extdb");
      }

      await inst.executeWriteQuery(
        "CREATE TABLE extdb.ext_sales (id INTEGER PRIMARY KEY, dept TEXT, rev INTEGER)",
      );
      await inst.executeWriteQuery(
        "INSERT INTO extdb.ext_sales VALUES (1, 'A', 100), (2, 'A', 200), (3, 'B', 150)",
      );
      await inst.executeWriteQuery(
        'CREATE TABLE extdb."dot.aux" ("id" INTEGER PRIMARY KEY, "dept" TEXT, "my.rev" INTEGER)',
      );
      await inst.executeWriteQuery(
        'INSERT INTO extdb."dot.aux" VALUES (1, \'A\', 100), (2, \'A\', 200), (3, \'B\', 150)',
      );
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

      const api = createSqliteApi(inst.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-req-p8-ext",
      });
      const bindings = api.createSandboxBindings();
      const statsApi = bindings["stats"] as StatsApiMap;

      fixtures.push({ inst, statsApi });
    }
  });

  afterAll(async () => {
    for (const { inst } of fixtures) {
      try {
        if (inst instanceof NativeSqliteAdapter) {
          await inst.executeScript("DETACH DATABASE extdb");
        } else {
          await inst.rawQuery("DETACH DATABASE extdb");
        }
      } finally {
        if (inst.isConnected()) {
          await inst.disconnect();
        }
      }
    }
    vi.restoreAllMocks();
  });

  it("should support schema + dotted table.col positional calls, dotted orderBy table derivation, and quoted numeric strings", async () => {
    await Promise.all(
      fixtures.map(async ({ statsApi }) => {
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
      }),
    );
  });

  it("should support dotted table.column and swapped schema in windowRunningTotal and windowMovingAvg", async () => {
    await Promise.all(
      fixtures.map(async ({ statsApi }) => {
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
      }),
    );
  });

  it("should support advanced dotted and multi-arg edge cases for windowRank and windowLagLead", async () => {
    await Promise.all(
      fixtures.map(async ({ statsApi }) => {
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
          rows: {
            id: number;
            dept: string;
            rev: number;
            lead_value: number | null;
          }[];
        };
        expect(lSwap8Args.success).toBe(true);
        expect(lSwap8Args.direction).toBe("lead");
        expect(lSwap8Args.rows[0]).toHaveProperty("id");
        expect(lSwap8Args.rows[0]).toHaveProperty("dept");
        expect(lSwap8Args.rows[0]).toHaveProperty("rev");
        expect(lSwap8Args.rows[0]?.lead_value).toBe(200);
        expect(lSwap8Args.rows[1]?.lead_value).toBe(0);

        const r1ArgArr = (await statsApi["windowRank"]?.([
          "test_products.price DESC",
          "id ASC",
        ])) as { success: boolean; rows: { id: number; rank: number }[] };
        expect(r1ArgArr.success).toBe(true);
        expect(r1ArgArr.rows[0]?.rank).toBe(1);

        const r1ArgSet = (await statsApi["windowRank"]?.(
          new Set(["test_products.price DESC"]),
        )) as { success: boolean; rows: { id: number; rank: number }[] };
        expect(r1ArgSet.success).toBe(true);
        expect(r1ArgSet.rows[0]?.rank).toBe(1);

        const rOuter2 = (await statsApi["windowRank"]?.(
          '"test_products.price DESC"',
        )) as { success: boolean; rows: { price: number; rank: number }[] };
        expect(rOuter2.success).toBe(true);
        expect(rOuter2.rows[0]?.price).toBe(1299.99);

        const rOuter3 = (await statsApi["windowRank"]?.(
          '"main.test_products.price DESC"',
        )) as { success: boolean; rows: { price: number; rank: number }[] };
        expect(rOuter3.success).toBe(true);
        expect(rOuter3.rows[0]?.price).toBe(1299.99);

        const rOuterSchema2 = (await statsApi["windowRank"]?.(
          "main",
          '"test_products.price DESC"',
        )) as { success: boolean; rows: { price: number; rank: number }[] };
        expect(rOuterSchema2.success).toBe(true);
        expect(rOuterSchema2.rows[0]?.price).toBe(1299.99);

        const lOuter2 = (await statsApi["windowLagLead"]?.(
          '"test_products.price"',
          "id ASC",
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lOuter2.success).toBe(true);
        expect(lOuter2.rows[1]?.lag_value).toBe(1299.99);

        const lOuter3 = (await statsApi["windowLagLead"]?.(
          '"main.test_products.price"',
          "id ASC",
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lOuter3.success).toBe(true);
        expect(lOuter3.rows[1]?.lag_value).toBe(1299.99);

        const lOuterOrder = (await statsApi["windowLagLead"]?.(
          "price",
          '"test_products.id ASC"',
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lOuterOrder.success).toBe(true);
        expect(lOuterOrder.rows[1]?.lag_value).toBe(1299.99);

        const lOuterOrderArr = (await statsApi["windowLagLead"]?.("price", [
          '"test_products.id ASC"',
        ])) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lOuterOrderArr.success).toBe(true);
        expect(lOuterOrderArr.rows[1]?.lag_value).toBe(1299.99);

        const lOuterObj = (await statsApi["windowLagLead"]?.({
          table: '"test_products.price"',
          orderBy: "id ASC",
        })) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lOuterObj.success).toBe(true);
        expect(lOuterObj.rows[1]?.lag_value).toBe(1299.99);

        const rSwapDotAux = (await statsApi["windowRank"]?.(
          '"dot.aux"',
          "extdb",
          '"my.rev" DESC',
          "dept",
        )) as {
          success: boolean;
          rows: { id: number; rank: number }[];
        };
        expect(rSwapDotAux.success).toBe(true);
        expect(rSwapDotAux.rows[0]?.rank).toBe(1);

        const lSwapDotAux = (await statsApi["windowLagLead"]?.(
          '"dot.aux"',
          "extdb",
          '"my.rev"',
          "id ASC",
          "dept",
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lSwapDotAux.success).toBe(true);
        expect(lSwapDotAux.rows[1]?.lag_value).toBe(100);

        const lFull11Args = (await statsApi["windowLagLead"]?.(
          "extdb",
          "ext_sales",
          "rev",
          "id ASC",
          "lead",
          1,
          0,
          "dept",
          ["id", "rev"],
          5,
          0,
        )) as {
          success: boolean;
          direction: string;
          rows: { id: number; rev: number; lead_value: number | null }[];
        };
        expect(lFull11Args.success).toBe(true);
        expect(lFull11Args.direction).toBe("lead");
        expect(lFull11Args.rows[0]?.lead_value).toBe(200);

        const rSchemaUnquotedDotObj = (await statsApi["windowRank"]?.({
          schema: "extdb",
          table: "dot.aux",
          orderBy: '"my.rev" DESC',
          partitionBy: "dept",
        })) as {
          success: boolean;
          rows: { id: number; rank: number }[];
        };
        expect(rSchemaUnquotedDotObj.success).toBe(true);
        expect(rSchemaUnquotedDotObj.rows[0]?.rank).toBe(1);

        const lSchemaUnquotedDotObj = (await statsApi["windowLagLead"]?.({
          schema: "extdb",
          table: "dot.aux",
          column: "my.rev",
          orderBy: "id ASC",
          partitionBy: "dept",
        })) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lSchemaUnquotedDotObj.success).toBe(true);
        expect(lSchemaUnquotedDotObj.rows[1]?.lag_value).toBe(100);

        const rSchemaUnquotedDotPos4 = (await statsApi["windowRank"]?.(
          "extdb",
          "dot.aux",
          '"my.rev" DESC',
          "dept",
        )) as {
          success: boolean;
          rows: { id: number; rank: number }[];
        };
        expect(rSchemaUnquotedDotPos4.success).toBe(true);
        expect(rSchemaUnquotedDotPos4.rows[0]?.rank).toBe(1);

        const rSchemaUnquotedDotPos3 = (await statsApi["windowRank"]?.(
          "main",
          "dot.test",
          "my.col",
        )) as {
          success: boolean;
          rows: { id: number; rank: number }[];
        };
        expect(rSchemaUnquotedDotPos3.success).toBe(true);
        expect(rSchemaUnquotedDotPos3.rows[0]?.rank).toBe(1);

        const lSchemaUnquotedDotPos8 = (await statsApi["windowLagLead"]?.(
          "extdb",
          "dot.aux",
          "my.rev",
          "id ASC",
          "lag",
          1,
          0,
          "dept",
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lSchemaUnquotedDotPos8.success).toBe(true);
        expect(lSchemaUnquotedDotPos8.rows[1]?.lag_value).toBe(100);

        const lSchemaUnquotedDotPos4 = (await statsApi["windowLagLead"]?.(
          "main",
          "dot.test",
          "my.col",
          "id",
        )) as {
          success: boolean;
          rows: { id: number; lag_value: number | null }[];
        };
        expect(lSchemaUnquotedDotPos4.success).toBe(true);
        expect(lSchemaUnquotedDotPos4.rows[1]?.lag_value).toBe(10);

        const rPipePartErr = (await statsApi["windowRank"]?.({
          table: "test_products",
          orderBy: "price DESC",
          partitionBy: "category || 'x'",
        })) as { success: boolean; code: string };
        expect(rPipePartErr.success).toBe(false);
        expect(rPipePartErr.code).toBe("NATIVE_WINDOW_INVALID_PARTITIONBY");
      }),
    );
  });
});
