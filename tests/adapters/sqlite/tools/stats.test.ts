/**
 * Statistics Tools Tests
 *
 * Tests for SQLite statistics tools:
 * basic stats, count, group by, histogram, percentile, correlation,
 * top N, distinct, summary, frequency, outliers, regression, hypothesis,
 * sample, and window functions (row_number, rank, lag_lead, running_total, moving_avg, ntile).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Statistics Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test table with numeric data
    await adapter.executeWriteQuery(`
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY,
        product TEXT,
        category TEXT,
        price REAL,
        quantity INTEGER,
        date TEXT
      )
    `);

    // Insert test data with varied values for stats
    await adapter.executeWriteQuery(`
      INSERT INTO sales (id, product, category, price, quantity, date) VALUES
      (1, 'Apple', 'Fruit', 1.50, 10, '2024-01-01'),
      (2, 'Banana', 'Fruit', 0.75, 20, '2024-01-02'),
      (3, 'Orange', 'Fruit', 1.25, 15, '2024-01-03'),
      (4, 'Carrot', 'Vegetable', 0.50, 30, '2024-01-04'),
      (5, 'Broccoli', 'Vegetable', 1.00, 25, '2024-01-05'),
      (6, 'Milk', 'Dairy', 2.50, 8, '2024-01-06'),
      (7, 'Cheese', 'Dairy', 4.00, 5, '2024-01-07'),
      (8, 'Yogurt', 'Dairy', 1.75, 12, '2024-01-08'),
      (9, 'Bread', 'Bakery', 2.00, 18, '2024-01-09'),
      (10, 'Cake', 'Bakery', 8.00, 3, '2024-01-10')
    `);

    // Get tools as a map for easy access
    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_stats_basic", () => {
    it("should calculate basic statistics", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: "price",
      })) as {
        success: boolean;
        stats: {
          count: number;
          sum: number;
          avg: number;
          min: number;
          max: number;
        };
      };

      expect(result.success).toBe(true);
      expect(result.stats.count).toBe(10);
      expect(result.stats.min).toBe(0.5);
      expect(result.stats.max).toBe(8);
    });

    it("should work with whereClause filter", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: "price",
        conditions: [{ column: "category", operator: "=", value: "Fruit" }],
      })) as {
        success: boolean;
        stats: { count: number };
      };

      expect(result.success).toBe(true);
      expect(result.stats.count).toBe(3);
    });

    it("should handle non-numeric string values as null", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE weird_stats (id INTEGER, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO weird_stats (id, val) VALUES (1, 'not a number')",
      );

      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "weird_stats",
        column: "val",
      })) as { success: boolean; stats: any };

      expect(result.success).toBe(true);
      expect(result.stats.sum).toBe(null); // Hardened CASE WHEN typeof filters out strings
    });
  });

  describe("sqlite_stats_count", () => {
    it("should count rows", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
      })) as {
        success: boolean;
        count: number;
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(10);
    });

    it("should count with filter", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
        conditions: [{ column: "price", operator: ">", value: 1.5 }],
      })) as {
        success: boolean;
        count: number;
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(5); // Milk, Cheese, Yogurt, Bread, Cake
    });
  });

  describe("sqlite_stats_group_by", () => {
    it("should group and aggregate", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        groupByColumn: "category",
        valueColumn: "price",
        stat: "avg",
      })) as {
        success: boolean;
        rowCount: number;
        results: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(4); // 4 categories
    });

    it("should support count function", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        groupByColumn: "category",
        valueColumn: "id",
        stat: "count",
      })) as {
        success: boolean;
        results: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
    });

    it("should resolve table-qualified columns on dotted tables, outer-quoted prefixed columns, and aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.tbl" ("id" INTEGER PRIMARY KEY, "grp" TEXT, "price" REAL, "my.col" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.tbl" VALUES (1, 'A', 10, 100), (2, 'A', 20, 200), (3, 'B', 30, 300)`,
      );

      const qualRes = (await tools.get("sqlite_stats_group_by")?.({
        name: "dot.tbl",
        col: "dot.tbl.price",
        by: "dot.tbl.grp",
        statistic: "sum",
        sort: "value",
        order: "asc",
        maxGroups: 2,
      })) as {
        success: boolean;
        rowCount: number;
        results: { grp: string; _mcp_stat_value: number }[];
      };
      expect(qualRes.success).toBe(true);
      expect(qualRes.rowCount).toBe(2);
      expect(qualRes.results).toEqual([
        { grp: "A", _mcp_stat_value: 30 },
        { grp: "B", _mcp_stat_value: 30 },
      ]);

      const directCoercionErr = (await tools.get("sqlite_stats_group_by")?.({
        name: "dot.tbl",
        col: "dot.tbl.price",
        by: "dot.tbl.grp",
        statistic: " SUM ",
        sort: " VALUE ",
        order: " ASC ",
        maxGroups: "2",
      })) as { success: boolean; code?: string };
      expect(directCoercionErr.success).toBe(false);
      expect(directCoercionErr.code).toBe("VALIDATION_ERROR");

      const { createSqliteApi } = await import("../../../../src/codemode/api.js");
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsGroupBy: (p: Record<string, unknown>) => Promise<{
            success: boolean;
            rowCount: number;
            results: { grp: string; _mcp_stat_value: number }[];
          }>;
        };
      };
      const cmQualRes = await sqlite.stats.statsGroupBy({
        name: "dot.tbl",
        col: "dot.tbl.price",
        by: "dot.tbl.grp",
        statistic: " SUM ",
        sort: " VALUE ",
        order: " ASC ",
        maxGroups: "2",
      });
      expect(cmQualRes.success).toBe(true);
      expect(cmQualRes.rowCount).toBe(2);
      expect(cmQualRes.results).toEqual([
        { grp: "A", _mcp_stat_value: 30 },
        { grp: "B", _mcp_stat_value: 30 },
      ]);

      // Reject non-numeric table-qualified column on dotted table
      const badQualRes = (await tools.get("sqlite_stats_group_by")?.({
        table: "dot.tbl",
        valueColumn: "dot.tbl.grp",
        groupByColumn: "grp",
        stat: "avg",
      })) as { success: boolean; code: string };
      expect(badQualRes.success).toBe(false);
      expect(badQualRes.code).toBe("VALIDATION_ERROR");

      // Outer-quoted literal column name starting with table prefix
      await adapter.executeWriteQuery(
        'CREATE TABLE "pref_tbl" ("pref_tbl.val" REAL, "pref_tbl.grp" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "pref_tbl" VALUES (15, 'X'), (25, 'X')`,
      );
      const prefRes = (await tools.get("sqlite_stats_group_by")?.({
        table: "pref_tbl",
        valueColumn: '"pref_tbl.val"',
        groupByColumn: '"pref_tbl.grp"',
        stat: "avg",
      })) as {
        success: boolean;
        results: Record<string, unknown>[];
      };
      expect(prefRes.success).toBe(true);
      expect(prefRes.results[0]?.["_mcp_stat_value"]).toBe(20);
    });

    it("should place NULL stat values last when ordering by value ascending and validate stat enum first", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE gb_nulls (grp TEXT, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO gb_nulls VALUES ('G_NULL', NULL), ('G_20', 20), ('G_10', 10)",
      );

      const ascRes = (await tools.get("sqlite_stats_group_by")?.({
        table: "gb_nulls",
        valueColumn: "val",
        groupByColumn: "grp",
        stat: "avg",
        orderBy: "value",
        orderDirection: "asc",
      })) as {
        success: boolean;
        results: { grp: string; _mcp_stat_value: number | null }[];
      };
      expect(ascRes.success).toBe(true);
      expect(ascRes.results).toEqual([
        { grp: "G_10", _mcp_stat_value: 10 },
        { grp: "G_20", _mcp_stat_value: 20 },
        { grp: "G_NULL", _mcp_stat_value: null },
      ]);

      // Invalid stat without valueColumn should report invalid stat directly
      const invalidStatRes = (await tools.get("sqlite_stats_group_by")?.({
        table: "gb_nulls",
        groupByColumn: "grp",
        stat: "median",
      })) as { success: boolean; code: string; error: string };
      expect(invalidStatRes.success).toBe(false);
      expect(invalidStatRes.code).toBe("VALIDATION_ERROR");
      expect(invalidStatRes.error).toContain("Invalid stat 'median'");
    });
  });

  describe("sqlite_stats_histogram", () => {
    it("should create histogram buckets", async () => {
      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "sales",
        column: "price",
        buckets: 5,
      })) as {
        success: boolean;
        buckets: { min: number; max: number; count: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.buckets.length).toBeGreaterThan(0);
    });

    it("should reject buckets less than 1", async () => {
      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "sales",
        column: "price",
        buckets: 0,
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("buckets: Too small");
    });

    it("should handle empty tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE empty_hist (id INTEGER, val REAL)",
      );
      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "empty_hist",
        column: "val",
        buckets: 5,
      })) as { success: boolean; buckets: any[] };

      expect(result.success).toBe(true);
      expect(result.buckets.length).toBe(0);
    });

    it("should handle uniform data (all values same)", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE uniform_hist (id INTEGER, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO uniform_hist (id, val) VALUES (1, 10), (2, 10), (3, 10)",
      );

      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "uniform_hist",
        column: "val",
        buckets: 5,
      })) as { success: boolean; buckets: any[] };

      expect(result.success).toBe(true);
      expect(result.buckets.length).toBe(1);
      expect(result.buckets[0].count).toBe(3);
      expect(result.buckets[0].min).toBe(10);
    });

    it("should handle extreme floats without overflowing bucket boundaries and support dotted table-qualified columns", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.hist" ("grp" TEXT, "val" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.hist" VALUES
          ('max_pos', 0),
          ('max_pos', 1.7976931348623157e308),
          ('opp_sign', -1e308),
          ('opp_sign', 1e308),
          ('subnormal', 5e-324),
          ('subnormal', 1e-322)`,
      );

      // 0 to Number.MAX_VALUE with 3 buckets: last bucket max must stay finite and equal Number.MAX_VALUE
      const maxPosRes = (await tools.get("sqlite_stats_histogram")?.({
        name: "dot.hist",
        col: "dot.hist.val",
        binCount: 3,
        filter: [{ column: "grp", operator: "=", value: "max_pos" }],
      })) as {
        success: boolean;
        range: { min: number; max: number };
        bucketSize: number;
        buckets: { bucket: number; min: number; max: number; count: number }[];
      };
      expect(maxPosRes.success).toBe(true);
      expect(maxPosRes.buckets.length).toBe(3);
      expect(Number.isFinite(maxPosRes.buckets[2]?.max)).toBe(true);
      expect(maxPosRes.buckets[2]?.max).toBe(maxPosRes.range.max);
      expect(
        maxPosRes.buckets.reduce((acc, b) => acc + b.count, 0),
      ).toBe(2);

      // -1e308 to 1e308 with 10 buckets: bucketSize = 2e307 is finite and all boundaries are finite
      const oppSignRes = (await tools.get("sqlite_stats_histogram")?.({
        table: "dot.hist",
        column: "val",
        buckets: 10,
        conditions: [{ column: "grp", operator: "=", value: "opp_sign" }],
      })) as {
        success: boolean;
        bucketSize: number;
        buckets: { bucket: number; min: number; max: number; count: number }[];
      };
      expect(oppSignRes.success).toBe(true);
      expect(oppSignRes.bucketSize).toBe(2e307);
      expect(oppSignRes.buckets.every((b) => Number.isFinite(b.min) && Number.isFinite(b.max))).toBe(true);
      expect(oppSignRes.buckets[0]?.min).toBe(-1e308);
      expect(oppSignRes.buckets[9]?.max).toBe(1e308);

      // -1e308 to 1e308 with 1 bucket: bucketSize itself overflows IEEE-754 double -> VALIDATION_ERROR
      const oppSignOneBucket = (await tools.get("sqlite_stats_histogram")?.({
        table: "dot.hist",
        column: "val",
        buckets: 1,
        conditions: [{ column: "grp", operator: "=", value: "opp_sign" }],
      })) as { success: boolean; code: string };
      expect(oppSignOneBucket.success).toBe(false);
      expect(oppSignOneBucket.code).toBe("VALIDATION_ERROR");

      // Subnormal values: last bucket max must equal range.max without float rounding overshoot
      const subRes = (await tools.get("sqlite_stats_histogram")?.({
        table: "dot.hist",
        column: "val",
        buckets: 5,
        conditions: [{ column: "grp", operator: "=", value: "subnormal" }],
      })) as {
        success: boolean;
        range: { min: number; max: number };
        buckets: { bucket: number; min: number; max: number; count: number }[];
      };
      expect(subRes.success).toBe(true);
      expect(subRes.buckets[4]?.max).toBe(subRes.range.max);

      // Non-numeric table-qualified column on dotted table should fail validation
      const badColRes = (await tools.get("sqlite_stats_histogram")?.({
        table: "dot.hist",
        column: "dot.hist.grp",
      })) as { success: boolean; code: string };
      expect(badColRes.success).toBe(false);
      expect(badColRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_stats_percentile", () => {
    it("should calculate percentiles", async () => {
      const result = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "price",
        percentiles: [25, 50, 75],
      })) as {
        success: boolean;
        percentiles: { percentile: number; value: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.percentiles.length).toBe(3);
    });

    it("should reject invalid percentiles", async () => {
      const result = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "price",
        percentiles: [-1, 105],
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(String(result.error)).toContain("Too small");
      expect(String(result.error)).toContain("Too big");
    });

    it("should handle empty tables gracefully", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE empty_perc (id INTEGER, val REAL)",
      );
      const result = (await tools.get("sqlite_stats_percentile")?.({
        table: "empty_perc",
        column: "val",
        percentiles: [50],
      })) as {
        success: boolean;
        percentiles: { percentile: number; value: number | null }[];
      };

      expect(result.success).toBe(true);
      expect(result.percentiles[0].value).toBeNull();
    });

    it("should resolve dotted table and column names, table-qualified dotted columns, literal table-prefixed columns, and gate Code Mode string/Set percentiles", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.perc" ("my.val" REAL, "dot.perc.literal" REAL, "tag.col" TEXT, "dot.perc.tag.col" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.perc" VALUES (10, 100, 'a', 15), (20, 200, 'a', 25), (30, 300, 'b', 35)`,
      );

      const directCoercionErr = (await tools.get("sqlite_stats_percentile")?.({
        name: "dot.perc",
        col: "dot.perc.my.val",
        percentile: "50, 100",
        filter: [{ column: "dot.perc.tag.col", operator: "=", value: "a" }],
      })) as { success: boolean; code?: string };
      expect(directCoercionErr.success).toBe(false);
      expect(directCoercionErr.code).toBe("VALIDATION_ERROR");

      const result = (await tools.get("sqlite_stats_percentile")?.({
        name: "dot.perc",
        col: "dot.perc.my.val",
        percentile: [50, 100],
        filter: [{ column: "dot.perc.tag.col", operator: "=", value: "a" }],
      })) as {
        success: boolean;
        count: number;
        percentiles: { percentile: number; value: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(2);
      expect(result.percentiles).toEqual([
        { percentile: 50, value: 10 },
        { percentile: 100, value: 20 },
      ]);

      const litRes = (await tools.get("sqlite_stats_percentile")?.({
        table: "dot.perc",
        column: "dot.perc.literal",
        percentiles: [50],
      })) as {
        success: boolean;
        count: number;
        percentiles: { percentile: number; value: number }[];
      };
      expect(litRes.success).toBe(true);
      expect(litRes.count).toBe(3);
      expect(litRes.percentiles).toEqual([{ percentile: 50, value: 200 }]);

      // Outer-quoted literal column name when bare suffix is TEXT ("tag.col" is TEXT, "dot.perc.tag.col" is REAL)
      const quotedShadowRes = (await tools.get("sqlite_stats_percentile")?.({
        table: "dot.perc",
        column: '"dot.perc.tag.col"',
        percentiles: [50],
      })) as {
        success: boolean;
        count: number;
        percentiles: { percentile: number; value: number }[];
      };
      expect(quotedShadowRes.success).toBe(true);
      expect(quotedShadowRes.count).toBe(3);
      expect(quotedShadowRes.percentiles).toEqual([{ percentile: 50, value: 25 }]);

      const { createSqliteApi } = await import("../../../../src/codemode/api.js");
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsPercentile: (p: Record<string, unknown>) => Promise<{
            success: boolean;
            count: number;
            percentiles: { percentile: number; value: number }[];
          }>;
        };
      };
      const cmStrRes = await sqlite.stats.statsPercentile({
        name: "dot.perc",
        col: "dot.perc.my.val",
        percentile: "50, 100",
        filter: [{ column: "dot.perc.tag.col", operator: "=", value: "a" }],
      });
      expect(cmStrRes.success).toBe(true);
      expect(cmStrRes.count).toBe(2);
      expect(cmStrRes.percentiles).toEqual([
        { percentile: 50, value: 10 },
        { percentile: 100, value: 20 },
      ]);

      const cmBracketRes = await sqlite.stats.statsPercentile({
        table: "dot.perc",
        column: "dot.perc.literal",
        percentiles: "[50]",
      });
      expect(cmBracketRes.success).toBe(true);
      expect(cmBracketRes.percentiles).toEqual([{ percentile: 50, value: 200 }]);

      const cmSetRes = await sqlite.stats.statsPercentile({
        table: "dot.perc",
        column: '"dot.perc.tag.col"',
        percentiles: new Set([50]),
      });
      expect(cmSetRes.success).toBe(true);
      expect(cmSetRes.percentiles).toEqual([{ percentile: 50, value: 25 }]);
    });

    it("should reject empty percentiles array and hex strings", async () => {
      const emptyRes = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "price",
        percentiles: [],
      })) as { success: boolean; code: string };
      expect(emptyRes.success).toBe(false);
      expect(emptyRes.code).toBe("VALIDATION_ERROR");

      const hexRes = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "price",
        percentiles: ["0x10"],
      })) as { success: boolean; code: string };
      expect(hexRes.success).toBe(false);
      expect(hexRes.code).toBe("VALIDATION_ERROR");
    });

    it("should validate condition columns in sqlite_stats_percentile", async () => {
      const badCond = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "price",
        percentiles: [50],
        conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_stats_correlation", () => {
    it("should calculate correlation between columns", async () => {
      const result = (await tools.get("sqlite_stats_correlation")?.({
        table: "sales",
        column1: "price",
        column2: "quantity",
      })) as {
        success: boolean;
        correlation: number;
      };

      expect(result.success).toBe(true);
      expect(typeof result.correlation).toBe("number");
    });

    it("should resolve dotted identifiers, table-qualified dotted columns, literal table-prefixed columns, parameter aliases, and columns tuple", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.corr" ("my.x" REAL, "my.y" REAL, "dot.corr.lit_x" REAL, "dot.corr.lit_y" REAL, "tag.col" TEXT, "dot.corr.tag.col" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.corr" VALUES (10, 20, 1, 2, 'a', 5), (20, 40, 2, 4, 'a', 10), (30, 60, 3, 6, 'b', 15)`,
      );

      const res1 = (await tools.get("sqlite_stats_correlation")?.({
        name: "dot.corr",
        xColumn: "dot.corr.my.x",
        yColumn: '"dot.corr"."my.y"',
        filter: [{ column: "dot.corr.tag.col", operator: "=", value: "a" }],
      })) as { success: boolean; n: number; correlation: number };
      expect(res1.success).toBe(true);
      expect(res1.n).toBe(2);
      expect(res1.correlation).toBe(1);

      const res2 = (await tools.get("sqlite_stats_correlation")?.({
        table: "dot.corr",
        columns: ["dot.corr.lit_x", "dot.corr.lit_y"],
      })) as { success: boolean; n: number; correlation: number };
      expect(res2.success).toBe(true);
      expect(res2.n).toBe(3);
      expect(res2.correlation).toBe(1);

      const directSetErr = (await tools.get("sqlite_stats_correlation")?.({
        table: "dot.corr",
        columns: new Set(['"dot.corr.tag.col"', '"my.y"']),
      })) as { success: boolean; code?: string };
      expect(directSetErr.success).toBe(false);
      expect(directSetErr.code).toBe("VALIDATION_ERROR");

      const resQuotedShadow = (await tools.get("sqlite_stats_correlation")?.({
        table: "dot.corr",
        columns: ['"dot.corr.tag.col"', '"my.y"'],
      })) as { success: boolean; n: number; correlation: number };
      expect(resQuotedShadow.success).toBe(true);
      expect(resQuotedShadow.n).toBe(3);
      expect(resQuotedShadow.correlation).toBe(1);

      const { createSqliteApi } = await import("../../../../src/codemode/api.js");
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsCorrelation: (p: Record<string, unknown>) => Promise<{
            success: boolean;
            n: number;
            correlation: number;
          }>;
        };
      };
      const cmSetShadow = await sqlite.stats.statsCorrelation({
        table: "dot.corr",
        columns: new Set(['"dot.corr.tag.col"', '"my.y"']),
      });
      expect(cmSetShadow.success).toBe(true);
      expect(cmSetShadow.n).toBe(3);
      expect(cmSetShadow.correlation).toBe(1);
    });

    it("should reject quoted and table-qualified non-numeric columns", async () => {
      const quotedRes = (await tools.get("sqlite_stats_correlation")?.({
        table: "sales",
        column1: '"product"',
        column2: "price",
      })) as { success: boolean; code: string };
      expect(quotedRes.success).toBe(false);
      expect(quotedRes.code).toBe("VALIDATION_ERROR");

      const qualRes = (await tools.get("sqlite_stats_correlation")?.({
        table: "sales",
        column1: "sales.product",
        column2: "price",
      })) as { success: boolean; code: string };
      expect(qualRes.success).toBe(false);
      expect(qualRes.code).toBe("VALIDATION_ERROR");
    });

    it("should handle extreme float magnitudes without overflow or underflow", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE extreme_corr (big_x REAL, big_y REAL, tiny_x REAL, tiny_y REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO extreme_corr VALUES (1e200, 2e200, 1e-200, -2e-200), (2e200, 4e200, 2e-200, -4e-200), (3e200, 6e200, 3e-200, -6e-200)",
      );

      const bigRes = (await tools.get("sqlite_stats_correlation")?.({
        table: "extreme_corr",
        column1: "big_x",
        column2: "big_y",
      })) as { success: boolean; correlation: number };
      expect(bigRes.success).toBe(true);
      expect(bigRes.correlation).toBe(1);

      const tinyRes = (await tools.get("sqlite_stats_correlation")?.({
        table: "extreme_corr",
        column1: "tiny_x",
        column2: "tiny_y",
      })) as { success: boolean; correlation: number };
      expect(tinyRes.success).toBe(true);
      expect(tinyRes.correlation).toBe(-1);
    });
  });

  describe("sqlite_stats_top_n", () => {
    it("should return top N rows", async () => {
      const result = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "price",
        n: 3,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rows.length).toBe(3);
    });

    it("should support ascending order and place NULLs last", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE top_nulls (id INTEGER PRIMARY KEY, score REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO top_nulls VALUES (1, NULL), (2, 10.5), (3, 2.0), (4, 50.0)",
      );

      const result = (await tools.get("sqlite_stats_top_n")?.({
        table: "top_nulls",
        column: "score",
        n: 2,
        orderDirection: "asc",
      })) as {
        success: boolean;
        rows: { id: number; score: number | null }[];
      };

      expect(result.success).toBe(true);
      expect(result.rows.map((r) => r.score)).toEqual([2.0, 10.5]);

      const cmDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_top_n");
      const cmResult = (await cmDef?.handler(
        {
          table: "top_nulls",
          column: "score",
          n: 2,
          orderDirection: " ASC ",
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as {
        success: boolean;
        rows: { id: number; score: number | null }[];
      };
      expect(cmResult.success).toBe(true);
      expect(cmResult.rows.map((r) => r.score)).toEqual([2.0, 10.5]);
    });

    it("should handle dotted identifiers, parameter aliases, and long-content rank columns", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.top" ("my.col" REAL, "other.col" TEXT, body TEXT, description TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.top" VALUES (10, 'a', 'short', 'desc1'), (30, 'a', 'longer', 'desc2'), (20, 'b', 'mid', 'desc3')`,
      );

      const dotRes = (await tools.get("sqlite_stats_top_n")?.({
        name: "dot.top",
        col: "my.col",
        limit: 2,
        sort: "desc",
        select: ["my.col"],
        filter: [{ column: "other.col", operator: "=", value: "a" }],
      })) as {
        success: boolean;
        count: number;
        rows: Record<string, unknown>[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.count).toBe(2);
      expect(dotRes.rows[0]?.["my.col"]).toBe(30);

      await adapter.executeWriteQuery(
        "CREATE TABLE only_long (body TEXT, description TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO only_long VALUES ('b_body', 'desc1'), ('a_body', 'desc2')",
      );

      const quotedLongRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "only_long",
        column: '"body"',
        n: 1,
        direction: "asc",
      })) as {
        success: boolean;
        rows: { body: string }[];
        hint?: string;
      };
      expect(quotedLongRes.success).toBe(true);
      expect(quotedLongRes.rows).toEqual([{ body: "a_body" }]);
      expect(quotedLongRes.hint).toContain("description");
    });

    it("should reject hex n, empty selectColumns, and nonexistent condition columns", async () => {
      const hexRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "price",
        n: "0x05",
      })) as { success: boolean; code: string };
      expect(hexRes.success).toBe(false);
      expect(hexRes.code).toBe("VALIDATION_ERROR");

      const emptyCols = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "price",
        selectColumns: [],
      })) as { success: boolean; code: string };
      expect(emptyCols.success).toBe(false);
      expect(emptyCols.code).toBe("VALIDATION_ERROR");

      const badCond = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "price",
        conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should preserve rowid aliases, table.* wildcards, 64-bit integers, and swapped conditions/whereClause", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_top (id INTEGER PRIMARY KEY, big_val INTEGER, grp TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_top VALUES (1, 9007199254740991, 'A'), (2, 9007199254740992, 'A'), (3, 9007199254740993, 'A'), (4, 9223372036854775807, 'B')",
      );

      const bigRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "bigint_top",
        column: "big_val",
        n: 3,
        selectColumns: ["id", "bigint_top.ID", "rowid", "big_val"],
        conditions: "id >= 1",
        whereClause: { grp: "A" } as unknown as string,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(bigRes.success).toBe(true);
      expect(bigRes.rows).toEqual([
        { id: 3, rowid: 3, big_val: "9007199254740993" },
        { id: 2, rowid: 2, big_val: "9007199254740992" },
        { id: 1, rowid: 1, big_val: 9007199254740991 },
      ]);

      const cmTopNDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_top_n");
      const starRes = (await cmTopNDef?.handler(
        {
          table: '"main.sales"',
          column: '"main.sales.rowid"',
          n: 1,
          selectColumns: new Set(["sales.*"]),
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(starRes.success).toBe(true);
      expect(starRes.rows[0]?.["product"]).toBe("Cake");

      // Direct MCP rejects Set selectColumns cleanly
      const directSetReject = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "price",
        n: 1,
        selectColumns: new Set(["sales.*"]),
      })) as { success: boolean; code?: string };
      expect(directSetReject.success).toBe(false);
      expect(directSetReject.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_stats_distinct", () => {
    it("should return distinct values", async () => {
      const result = (await tools.get("sqlite_stats_distinct")?.({
        table: "sales",
        column: "category",
      })) as {
        success: boolean;
        distinctCount: number;
        values: string[];
      };

      expect(result.success).toBe(true);
      expect(result.distinctCount).toBe(4);
      expect(result.values).toContain("Fruit");
      expect(result.values).toContain("Dairy");
    });

    it("should handle dotted identifiers, parameter aliases, 64-bit integers, and condition column validation", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.dist" ("my.col" TEXT, "other.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.dist" VALUES ('x', 'a'), ('y', 'a'), ('x', 'a'), ('z', 'b')`,
      );

      const dotRes = (await tools.get("sqlite_stats_distinct")?.({
        name: "dot.dist",
        col: "my.col",
        n: 10,
        filter: [{ column: "other.col", operator: "=", value: "a" }],
      })) as {
        success: boolean;
        distinctCount: number;
        values: string[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.distinctCount).toBe(2);
      expect(dotRes.values).toEqual(["x", "y"]);

      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_dist (val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_dist VALUES (-9223372036854775808), (9007199254740991), (9007199254740992), (9007199254740993), (9223372036854775807)",
      );
      const bigDist = (await tools.get("sqlite_stats_distinct")?.({
        table: "bigint_dist",
        column: "val",
      })) as {
        success: boolean;
        distinctCount: number;
        values: unknown[];
      };
      expect(bigDist.success).toBe(true);
      expect(bigDist.distinctCount).toBe(5);
      expect(bigDist.values).toEqual([
        "-9223372036854775808",
        9007199254740991,
        "9007199254740992",
        "9007199254740993",
        "9223372036854775807",
      ]);

      const badCond = (await tools.get("sqlite_stats_distinct")?.({
        table: "sales",
        column: "category",
        conditions: [{ column: "nonexistent_col", operator: "=", value: "a" }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_stats_summary", () => {
    it("should generate column summary", async () => {
      const result = (await tools.get("sqlite_stats_summary")?.({
        table: "sales",
        columns: ["price", "quantity"],
      })) as {
        success: boolean;
        summaries: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.summaries.length).toBe(2);
    });

    it("should auto-detect numeric columns when columns not specified", async () => {
      const result = (await tools.get("sqlite_stats_summary")?.({
        table: "sales",
      })) as {
        success: boolean;
        summaries: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      // Should auto-detect price, quantity, and id as numeric
      expect(result.summaries.length).toBeGreaterThan(0);
    });

    it("should handle dotted identifiers, table-qualified columns, aliases, and extreme float magnitudes", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.sum" ("my.num" REAL, "big.val" REAL, "tag.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.sum" VALUES (10.5, 1e308, 'a'), (20.5, 1e308, 'a'), (30.5, 1e308, 'b')`,
      );

      const dotAll = (await tools.get("sqlite_stats_summary")?.({
        name: "dot.sum",
        filter: [{ column: "tag.col", operator: "=", value: "a" }],
      })) as {
        success: boolean;
        summaries: { column: string; count: number; avg: number | null }[];
      };
      expect(dotAll.success).toBe(true);
      expect(dotAll.summaries).toEqual([
        { column: "my.num", count: 2, avg: 15.5, min: 10.5, max: 20.5 },
        { column: "big.val", count: 2, avg: 1e308, min: 1e308, max: 1e308 },
      ]);

      const singleAlias = (await tools.get("sqlite_stats_summary")?.({
        table: "dot.sum",
        cols: ["dot.sum.my.num", "tag.col", "big.val"],
        where: { "tag.col": "a" },
      })) as {
        success: boolean;
        summaries: { column: string; count?: number; error?: string }[];
      };
      expect(singleAlias.success).toBe(true);
      expect(singleAlias.summaries.map((s) => s.column)).toEqual([
        "my.num",
        "tag.col",
        "big.val",
      ]);
      expect(singleAlias.summaries[1]?.error).toBe("Not numeric");

      const directCsvReject = (await tools.get("sqlite_stats_summary")?.({
        table: "dot.sum",
        cols: "dot.sum.my.num, tag.col, big.val",
      })) as { success: boolean; code?: string };
      expect(directCsvReject.success).toBe(false);
      expect(directCsvReject.code).toBe("VALIDATION_ERROR");

      const cmSummaryDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_summary");
      const cmCsvAlias = (await cmSummaryDef?.handler(
        {
          table: "dot.sum",
          cols: "dot.sum.my.num, tag.col, big.val",
          where: { "tag.col": "a" },
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as {
        success: boolean;
        summaries: { column: string; count?: number; error?: string }[];
      };
      expect(cmCsvAlias.success).toBe(true);
      expect(cmCsvAlias.summaries.map((s) => s.column)).toEqual([
        "my.num",
        "tag.col",
        "big.val",
      ]);
      expect(cmCsvAlias.summaries[1]?.error).toBe("Not numeric");

      const emptyCols = (await tools.get("sqlite_stats_summary")?.({
        table: "sales",
        columns: [],
      })) as { success: boolean; code: string };
      expect(emptyCols.success).toBe(false);
      expect(emptyCols.code).toBe("VALIDATION_ERROR");

      const badCond = (await tools.get("sqlite_stats_summary")?.({
        table: "sales",
        columns: ["price"],
        conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_stats_frequency", () => {
    it("should calculate value frequencies", async () => {
      const result = (await tools.get("sqlite_stats_frequency")?.({
        table: "sales",
        column: "category",
      })) as {
        success: boolean;
        distribution: { value: string; count: number; percentage: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.distribution.length).toBe(4);
    });

    it("should handle dotted identifiers, parameter aliases, and condition column validation", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.freq" ("my.cat" TEXT, "other.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.freq" VALUES ('x', 'a'), ('x', 'a'), ('y', 'a'), ('z', 'b')`,
      );

      const dotRes = (await tools.get("sqlite_stats_frequency")?.({
        name: "dot.freq",
        col: "dot.freq.my.cat",
        top: 1,
        where: { "other.col": "a" },
      })) as {
        success: boolean;
        distinctValues: number;
        distribution: { value: string; frequency: number }[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.distinctValues).toBe(2);
      expect(dotRes.distribution).toEqual([{ value: "x", frequency: 2 }]);

      await adapter.executeWriteQuery(
        "CREATE TABLE nr_freq (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
      );
      const nrRowid = (await tools.get("sqlite_stats_frequency")?.({
        table: "nr_freq",
        column: "rowid",
      })) as { success: boolean; code: string };
      expect(nrRowid.success).toBe(false);
      expect(nrRowid.code).toBe("COLUMN_NOT_FOUND");

      const badCond = (await tools.get("sqlite_stats_frequency")?.({
        table: "sales",
        column: "category",
        conditions: [{ column: "nonexistent_col", operator: "=", value: "a" }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");

      const hexLimit = (await tools.get("sqlite_stats_frequency")?.({
        table: "sales",
        column: "category",
        limit: "0x02",
      })) as { success: boolean; code: string };
      expect(hexLimit.success).toBe(false);
      expect(hexLimit.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_freq (val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_freq VALUES (9007199254740992), (9007199254740993), (9007199254740993)",
      );
      const bigFreq = (await tools.get("sqlite_stats_frequency")?.({
        table: "bigint_freq",
        alias: "main",
        column: '"main.bigint_freq.val"',
      })) as {
        success: boolean;
        distinctValues: number;
        distribution: { value: unknown; frequency: number }[];
      };
      expect(bigFreq.success).toBe(true);
      expect(bigFreq.distinctValues).toBe(2);
      expect(bigFreq.distribution).toEqual([
        { value: "9007199254740993", frequency: 2 },
        { value: "9007199254740992", frequency: 1 },
      ]);
    });
  });

  describe("sqlite_stats_outliers", () => {
    it("should detect outliers using IQR", async () => {
      const result = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "price",
        method: "iqr",
      })) as {
        success: boolean;
        outliers: { value: number; rowid?: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.outliers.length).toBeGreaterThan(0);
      expect(typeof result.outliers[0]?.rowid).toBe("number");
    });

    it("should detect outliers using z-score", async () => {
      const result = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "price",
        method: "zscore",
        threshold: 2,
      })) as {
        success: boolean;
        outliers: { value: number; rowid?: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.outliers.length).toBeGreaterThan(0);
      expect(typeof result.outliers[0]?.rowid).toBe("number");
    });

    it("should handle dotted identifiers, aliases, shadowed rowid, extreme floats, and validation", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.out" (rowid TEXT, "val.col" REAL, "tag.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.out" VALUES ('r1', 1e155, 'a'), ('r2', 1e155, 'a'), ('r3', 1e155, 'a'), ('r4', 1e155, 'a'), ('r5', 2e155, 'a'), ('r6', 9e155, 'b')`,
      );

      const directZCoerceReject = (await tools.get("sqlite_stats_outliers")?.({
        name: "dot.out",
        col: "dot.out.val.col",
        method: " z-score ",
        threshold: 1.5,
        limit: 1,
        where: { "tag.col": "a" },
      })) as { success: boolean; code?: string };
      expect(directZCoerceReject.success).toBe(false);
      expect(directZCoerceReject.code).toBe("VALIDATION_ERROR");

      const zRes = (await tools.get("sqlite_stats_outliers")?.({
        name: "dot.out",
        col: "dot.out.val.col",
        method: "zscore",
        threshold: 1.5,
        limit: 1,
        where: { "tag.col": "a" },
      })) as {
        success: boolean;
        outlierCount: number;
        outliers: { value: number; rowid?: number }[];
      };
      expect(zRes.success).toBe(true);
      expect(zRes.outlierCount).toBe(1);
      expect(zRes.outliers[0]?.value).toBe(2e155);
      expect(zRes.outliers[0]?.rowid).toBe(5);

      const zeroThresh = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "price",
        threshold: 0,
      })) as { success: boolean; code: string };
      expect(zeroThresh.success).toBe(false);
      expect(zeroThresh.code).toBe("VALIDATION_ERROR");

      const hexThresh = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "price",
        threshold: "0x02",
      })) as { success: boolean; code: string };
      expect(hexThresh.success).toBe(false);
      expect(hexThresh.code).toBe("VALIDATION_ERROR");

      const badCond = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "price",
        conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");

      // Direct MCP rejects swapped ("table.column", "schema"), while Code Mode recovers it
      const directSwappedReject = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales.price",
        column: "main",
        method: "iqr",
      })) as { success: boolean; code?: string };
      expect(directSwappedReject.success).toBe(false);
      expect(directSwappedReject.code).toBe("TABLE_NOT_FOUND");

      const cmOutliersDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_outliers");
      const swappedSchemaRes = (await cmOutliersDef?.handler(
        {
          table: "sales.price",
          column: "main",
          method: "iqr",
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as {
        success: boolean;
        outliers: { value: number; rowid?: number }[];
      };
      expect(swappedSchemaRes.success).toBe(true);
      expect(swappedSchemaRes.outliers.length).toBeGreaterThan(0);
    });
  });

  describe("sqlite_stats_regression", () => {
    it("should calculate linear regression", async () => {
      const result = (await tools.get("sqlite_stats_regression")?.({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
      })) as {
        success: boolean;
        coefficients: { linear: number; intercept: number };
        rSquared: number;
      };

      expect(result.success).toBe(true);
      expect(typeof result.coefficients?.linear).toBe("number");
      expect(typeof result.coefficients?.intercept).toBe("number");
    });

    it("should handle shifted cubic/quadratic regression, dotted identifiers, extreme floats, and validation", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.reg" ("year.col" INTEGER, "rev.col" REAL, "tag.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.reg" VALUES
          (2020, 10, 'a'),
          (2021, 11, 'a'),
          (2022, 18, 'a'),
          (2023, 37, 'a'),
          (2024, 74, 'a'),
          (2025, 135, 'a'),
          (2026, 999, 'b')`,
      );

      // Exact cubic y = (x - 2020)^3 + 10 for years 2020..2025 with table-qualified dotted columns
      const cubicRes = (await tools.get("sqlite_stats_regression")?.({
        name: "dot.reg",
        x: "dot.reg.year.col",
        y: '"dot.reg"."rev.col"',
        degree: 3,
        where: { "tag.col": "a" },
      })) as {
        success: boolean;
        type: string;
        rSquared: number;
        coefficients: {
          intercept: number;
          linear: number;
          quadratic: number;
          cubic: number;
        };
      };
      expect(cubicRes.success).toBe(true);
      expect(cubicRes.type).toBe("polynomial_3");
      expect(cubicRes.rSquared).toBe(1);
      expect(cubicRes.coefficients.cubic).toBeCloseTo(1, 5);
      expect(cubicRes.coefficients.quadratic).toBeCloseTo(-6060, 2);

      // Extreme float linear and degree-2 regression (1e155 and 1e-200) and large-offset degree-3
      await adapter.executeWriteQuery(
        "CREATE TABLE extreme_reg (x REAL, y REAL, tiny_x REAL, tiny_y REAL, off_x REAL, off_y REAL)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO extreme_reg VALUES
          (1e155, 2e155, 1e-200, 3e-200, 1000000000001.0, 2000000000002.0),
          (2e155, 4e155, 2e-200, 6e-200, 1000000000002.0, 2000000000004.0),
          (3e155, 6e155, 3e-200, 9e-200, 1000000000003.0, 2000000000006.0),
          (4e155, 8e155, 4e-200, 12e-200, 1000000000004.0, 2000000000008.0),
          (5e155, 10e155, 5e-200, 15e-200, 1000000000005.0, 2000000000010.0)`,
      );
      const extremeRes = (await tools.get("sqlite_stats_regression")?.({
        table: "extreme_reg",
        columns: ["x", "y"],
        degree: 1,
      })) as {
        success: boolean;
        rSquared: number;
        coefficients: { intercept: number; linear: number };
      };
      expect(extremeRes.success).toBe(true);
      expect(extremeRes.rSquared).toBe(1);
      expect(extremeRes.coefficients.linear).toBeCloseTo(2, 5);

      const tinyQuadRes = (await tools.get("sqlite_stats_regression")?.({
        table: "extreme_reg",
        xColumn: "tiny_x",
        yColumn: "tiny_y",
        degree: 2,
      })) as {
        success: boolean;
        rSquared: number;
        coefficients: { intercept: number; linear: number; quadratic: number };
      };
      expect(tinyQuadRes.success).toBe(true);
      expect(tinyQuadRes.rSquared).toBe(1);
      expect(tinyQuadRes.coefficients.linear).toBeCloseTo(3, 5);
      expect(tinyQuadRes.coefficients.quadratic).toBe(0);

      const offsetCubicRes = (await tools.get("sqlite_stats_regression")?.({
        table: "extreme_reg",
        xColumn: "off_x",
        yColumn: "off_y",
        degree: 3,
      })) as {
        success: boolean;
        rSquared: number;
        coefficients: {
          intercept: number;
          linear: number;
          quadratic: number;
          cubic: number;
        };
      };
      expect(offsetCubicRes.success).toBe(true);
      expect(offsetCubicRes.rSquared).toBe(1);
      expect(offsetCubicRes.coefficients.intercept).toBeCloseTo(0, 2);
      expect(offsetCubicRes.coefficients.linear).toBeCloseTo(2, 5);
      expect(offsetCubicRes.coefficients.quadratic).toBe(0);
      expect(offsetCubicRes.coefficients.cubic).toBe(0);

      const hexDeg = (await tools.get("sqlite_stats_regression")?.({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        degree: "0x2",
      })) as { success: boolean; code: string };
      expect(hexDeg.success).toBe(false);
      expect(hexDeg.code).toBe("VALIDATION_ERROR");

      const badCond = (await tools.get("sqlite_stats_regression")?.({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: [{ column: "nonexistent_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCond.success).toBe(false);
      expect(badCond.code).toBe("COLUMN_NOT_FOUND");

      // Direct MCP derives omitted table from dotted column while gating table-splitting, schema-first, and swapped schema behind Code Mode
      const regDottedY = (await tools.get("sqlite_stats_regression")?.({
        xColumn: "quantity",
        yColumn: "sales.price",
      })) as { success: boolean; sampleSize: number };
      expect(regDottedY.success).toBe(true);
      expect(regDottedY.sampleSize).toBe(10);

      for (const [directPayload, expectedCode] of [
        [{ table: "sales.quantity", xColumn: "price" }, "VALIDATION_ERROR"],
        [
          { table: "main", xColumn: "sales.quantity", yColumn: "price" },
          "TABLE_NOT_FOUND",
        ],
        [
          { table: "sales.quantity", xColumn: "main", yColumn: "price" },
          "TABLE_NOT_FOUND",
        ],
        [
          { table: "sales.quantity", xColumn: "price", yColumn: "main" },
          "TABLE_NOT_FOUND",
        ],
      ] as const) {
        const directReject = (await tools.get("sqlite_stats_regression")?.(
          directPayload,
        )) as { success: boolean; code?: string };
        expect(directReject.success).toBe(false);
        expect(directReject.code).toBe(expectedCode);
      }

      const cmRegDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_regression");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true };

      const regDottedTableAndY = (await cmRegDef?.handler(
        {
          table: "sales.quantity",
          xColumn: "price",
        },
        cmCtx as never,
      )) as { success: boolean; sampleSize: number };
      expect(regDottedTableAndY.success).toBe(true);
      expect(regDottedTableAndY.sampleSize).toBe(10);

      const regSchemaFirst = (await cmRegDef?.handler(
        {
          table: "main",
          xColumn: "sales.quantity",
          yColumn: "price",
        },
        cmCtx as never,
      )) as { success: boolean; sampleSize: number };
      expect(regSchemaFirst.success).toBe(true);
      expect(regSchemaFirst.sampleSize).toBe(10);

      const regDottedSchemaCol = (await cmRegDef?.handler(
        {
          table: "sales.quantity",
          xColumn: "main",
          yColumn: "price",
        },
        cmCtx as never,
      )) as { success: boolean; sampleSize: number };
      expect(regDottedSchemaCol.success).toBe(true);
      expect(regDottedSchemaCol.sampleSize).toBe(10);

      const regDottedColSchema = (await cmRegDef?.handler(
        {
          table: "sales.quantity",
          xColumn: "price",
          yColumn: "main",
        },
        cmCtx as never,
      )) as { success: boolean; sampleSize: number };
      expect(regDottedColSchema.success).toBe(true);
      expect(regDottedColSchema.sampleSize).toBe(10);

      const regNonexistentDotted = (await tools.get("sqlite_stats_regression")?.({
        table: "main.nonexistent_table",
        xColumn: "quantity",
        yColumn: "price",
      })) as { success: boolean; code: string; error: string };
      expect(regNonexistentDotted.success).toBe(false);
      expect(regNonexistentDotted.code).toBe("TABLE_NOT_FOUND");
      expect(regNonexistentDotted.error).toContain("main.nonexistent_table");
    });
  });

  describe("sqlite_stats_hypothesis", () => {
    it("should perform t-test", async () => {
      const result = (await tools.get("sqlite_stats_hypothesis")?.({
        table: "sales",
        column: "price",
        expectedMean: 2.0,
        testType: "ttest_one",
      })) as {
        success: boolean;
        statistic: number;
        pValue: number;
      };

      expect(result.success).toBe(true);
      expect(typeof result.statistic).toBe("number");
    });
  });

  describe("sqlite_detect_query_anomalies", () => {
    it("should detect anomalies in numeric columns", async () => {
      // First, insert an outlier
      await adapter.executeWriteQuery(
        `INSERT INTO sales (id, product, category, price, quantity, date) VALUES (11, 'Golden Apple', 'Fruit', 100.0, 10, '2024-01-11')`,
      );
      const result = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        threshold: 1.0,
      })) as {
        success: boolean;
        anomalies: Record<string, unknown>[];
        summary: string;
        riskLevel: string;
      };

      expect(result.success).toBe(true);
      expect(result.anomalies.length).toBeGreaterThan(0);
      expect(result.riskLevel).toBeDefined();
    });

    it("should handle single column selection and where clause", async () => {
      const result = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        column: "price",
        threshold: 1.0,
        conditions: [{ column: "price", operator: "<", value: 10.0 }],
      })) as { success: boolean; anomalies: Record<string, unknown>[] };

      expect(result.success).toBe(true);
      // Wait, there might be anomalies within the normal range depending on stats
      expect(Array.isArray(result.anomalies)).toBe(true);
    });

    it("should handle multiple columns selection", async () => {
      const result = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        columns: ["price", "quantity"],
        threshold: 1.0,
      })) as { success: boolean; anomalies: Record<string, unknown>[] };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_detect_bloat_risk", () => {
    it("should analyze database bloat successfully", async () => {
      const result = (await tools.get("sqlite_detect_bloat_risk")?.({
        limit: 10,
        includeZeroRisk: true,
      })) as {
        success: boolean;
        database: Record<string, unknown>;
        tables: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.database).toBeDefined();
      expect(result.tables.length).toBeGreaterThan(0);
    });
  });

  describe("sqlite_detect_schema_risks", () => {
    it("should analyze schema risks successfully", async () => {
      // Create a table missing a primary key and with many columns to trigger some risk
      await adapter.executeWriteQuery(
        `CREATE TABLE risk_test (col1 TEXT, col2 INTEGER)`,
      );
      // Insert some rows to ensure it might show up in risks if rowCount > threshold, but we're including zero risk
      const result = (await tools.get("sqlite_detect_schema_risks")?.({
        limit: 10,
        includeZeroRisk: true,
      })) as {
        success: boolean;
        tables: Record<string, unknown>[];
        summary: string;
      };

      expect(result.success).toBe(true);
      expect(result.tables.length).toBeGreaterThan(0);
      const riskTestTable = result.tables.find(
        (t: any) => t.name === "risk_test",
      );
      expect(riskTestTable).toBeDefined();
      expect(riskTestTable).toBeDefined();
      expect((riskTestTable as any)?.hasPrimaryKey).toBe(false);
    });

    it("should detect text primary key and unindexed foreign keys", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE text_pk_test (id TEXT PRIMARY KEY, val TEXT)`
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE fk_test (id INTEGER PRIMARY KEY, parent_id INTEGER, FOREIGN KEY(parent_id) REFERENCES text_pk_test(id))`
      );
      
      const result = (await tools.get("sqlite_detect_schema_risks")?.({
        limit: 10,
        includeZeroRisk: true,
      })) as {
        success: boolean;
        tables: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      
      const textPkTable = result.tables.find((t: any) => t.name === "text_pk_test") as any;
      expect(textPkTable).toBeDefined();
      expect(textPkTable.hasPrimaryKey).toBe(true);

      const fkTable = result.tables.find((t: any) => t.name === "fk_test") as any;
      expect(fkTable).toBeDefined();
      expect(fkTable.foreignKeyCount).toBe(1);
      expect(fkTable.unindexedForeignKeys.length).toBe(1);
    });

    it("should detect untyped columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE untyped_test (id INTEGER PRIMARY KEY, untyped_col)`
      );
      const result = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as {
        success: boolean;
        tables: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      const untypedTable = result.tables.find((t: any) => t.name === "untyped_test") as any;
      expect(untypedTable).toBeDefined();
    });
  });

  describe("sqlite_stats_sample", () => {
    it("should return random sample of rows", async () => {
      const result = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        sampleSize: 3,
      })) as {
        success: boolean;
        sampleSize: number;
        totalRows: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.sampleSize).toBe(3);
      expect(result.totalRows).toBe(10);
      expect(result.rows.length).toBe(3);
    });

    it("should select specific columns", async () => {
      const result = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        sampleSize: 2,
        selectColumns: ["product", "price"],
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rows[0]).toHaveProperty("product");
      expect(result.rows[0]).toHaveProperty("price");
      expect(result.rows[0]).not.toHaveProperty("id");
    });

    it("should handle whereClause string", async () => {
      const result = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        sampleSize: 5,
        whereClause: "category = 'Dairy'",
      })) as {
        success: boolean;
        totalRows: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.totalRows).toBe(3);
      expect(result.rows.length).toBeLessThanOrEqual(3);
    });

    it("should return validation error for invalid sample size", async () => {
      const result = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        sampleSize: 0,
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("sampleSize: Too small");
    });

    it("should support seeded sampling across all methods and vary order across seeds", async () => {
      for (const method of [
        "random",
        "reservoir",
        "systematic",
        "bernoulli",
        "stratified",
      ] as const) {
        const res1 = (await tools.get("sqlite_stats_sample")?.({
          table: "sales",
          method,
          sampleSize: 5,
          ...(method === "bernoulli" ? { fraction: 0.5 } : {}),
          ...(method === "stratified" ? { strataColumn: "category" } : {}),
          seed: 42,
        })) as {
          success: boolean;
          rows: Record<string, unknown>[];
        };
        const res2 = (await tools.get("sqlite_stats_sample")?.({
          table: "sales",
          method,
          sampleSize: 5,
          ...(method === "bernoulli" ? { fraction: 0.5 } : {}),
          ...(method === "stratified" ? { strataColumn: "category" } : {}),
          seed: 42,
        })) as {
          success: boolean;
          rows: Record<string, unknown>[];
        };

        expect(res1.success).toBe(true);
        expect(res2.success).toBe(true);
        expect(res1.rows).toEqual(res2.rows);
      }

      // Different seeds should produce different row orders
      const seed1 = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        method: "random",
        sampleSize: 8,
        seed: 1,
      })) as { success: boolean; rows: { id: number }[] };
      const seed2 = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        method: "random",
        sampleSize: 8,
        seed: 2,
      })) as { success: boolean; rows: { id: number }[] };
      expect(seed1.success).toBe(true);
      expect(seed2.success).toBe(true);
      expect(seed1.rows.map((r) => r.id)).not.toEqual(
        seed2.rows.map((r) => r.id),
      );
    });

    it("should handle dotted identifiers, auto-filtering, and validation errors", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.sample" ("id" INTEGER PRIMARY KEY, "my.val" REAL, "my.grp" TEXT, "description" TEXT, "raw_blob" BLOB)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.sample" VALUES (1, 10, \'A\', \'long text\', X\'0102\'), (2, 20, \'B\', \'long text 2\', X\'0304\')',
      );

      // Auto-filtering excludes description and raw_blob while preserving dotted column "my.val"
      const autoRes = (await tools.get("sqlite_stats_sample")?.({
        name: "dot.sample",
        n: 2,
      })) as {
        success: boolean;
        hint?: string;
        rows: Record<string, unknown>[];
      };
      expect(autoRes.success).toBe(true);
      expect(autoRes.hint).toContain("description");
      expect(autoRes.hint).toContain("raw_blob");
      expect(autoRes.rows[0]).toHaveProperty("my.val");
      expect(autoRes.rows[0]).not.toHaveProperty("description");

      const sampleDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_sample")!;
      const ntileDef = adapter
        .getToolDefinitions()
        .find(
          (t) =>
            t.name === "sqlite_window_ntile" ||
            t.name === "sqlite_stats_windowNtile",
        )!;
      const codeModeCtx = {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never;

      // Stratified with dotted columns, seed, and selectColumns not including strataColumn (Code Mode CSV columns)
      const stratRes = (await sampleDef.handler(
        {
          table: "dot.sample",
          method: "stratified",
          strata: "my.grp",
          columns: "id, my.val",
          filter: [{ column: "my.val", operator: ">=", value: 10 }],
          seed: 7,
        },
        codeModeCtx,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(stratRes.success).toBe(true);
      expect(stratRes.rows.length).toBe(2);
      expect(stratRes.rows[0]).toHaveProperty("my.val");
      expect(stratRes.rows[0]).not.toHaveProperty("my.grp");

      // Nonexistent selectColumns should fail with COLUMN_NOT_FOUND
      const badCol = (await tools.get("sqlite_stats_sample")?.({
        table: "sales",
        selectColumns: ["nonexistent_col"],
      })) as { success: boolean; code: string };
      expect(badCol.success).toBe(false);
      expect(badCol.code).toBe("COLUMN_NOT_FOUND");

      // Literal table-prefixed dotted columns and JSON array selectColumns (Code Mode)
      await adapter.executeWriteQuery(
        'CREATE TABLE "pref_sample" ("id" INTEGER PRIMARY KEY, "pref_sample.col" REAL, "pref_sample.grp" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "pref_sample" VALUES (1, 10, \'A\'), (2, 20, \'A\'), (3, 30, \'B\'), (4, 40, \'B\')',
      );
      const prefRes = (await sampleDef.handler(
        {
          table: "pref_sample",
          method: "stratified",
          strataColumn: "pref_sample.grp",
          selectColumns: '["id", "pref_sample.col", "pref_sample.grp"]',
          conditions: [{ column: "pref_sample.col", operator: ">", value: 5 }],
          sampleSize: 2,
          seed: 42,
        },
        codeModeCtx,
      )) as {
        success: boolean;
        sampleSize: number;
        rows: Record<string, unknown>[];
      };
      expect(prefRes.success).toBe(true);
      expect(prefRes.sampleSize).toBe(2);
      expect(prefRes.rows[0]).toHaveProperty("pref_sample.col");
      expect(prefRes.rows[0]).toHaveProperty("pref_sample.grp");

      // Stratified sampling should represent all strata round-robin before truncating via LIMIT,
      // and preserve strataColumn even when its name matches long-content patterns (e.g., log_level)
      await adapter.executeWriteQuery(
        "CREATE TABLE strat_logs (id INTEGER PRIMARY KEY, log_level TEXT, message TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO strat_logs VALUES (1, 'DEBUG', 'm1'), (2, 'DEBUG', 'm2'), (3, 'INFO', 'm3'), (4, 'INFO', 'm4'), (5, 'WARN', 'm5'), (6, 'WARN', 'm6'), (7, 'ERROR', 'm7'), (8, 'ERROR', 'm8')",
      );
      const balancedRes = (await tools.get("sqlite_stats_sample")?.({
        tbl: "strat_logs",
        sampleMethod: "stratified",
        stratifyBy: "log_level",
        count: 5,
        rngSeed: 42,
      })) as {
        success: boolean;
        sampleSize: number;
        rows: { id: number; log_level: string }[];
      };
      expect(balancedRes.success).toBe(true);
      expect(balancedRes.sampleSize).toBe(5);
      const levels = new Set(balancedRes.rows.map((r) => r.log_level));
      expect(levels.size).toBe(4);
      expect(balancedRes.rows[0]).toHaveProperty("log_level");
      expect(balancedRes.rows[0]).not.toHaveProperty("message");

      // Null optional fields, 64-bit integer string preservation, rowid aliases, and table.* wildcards
      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_sample (id INTEGER PRIMARY KEY, big_val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_sample VALUES (1, 9007199254740993), (2, -9007199254740993)",
      );
      const bigSampleRes = (await tools.get("sqlite_stats_sample")?.({
        table: "bigint_sample",
        sampleSize: null,
        method: null,
        fraction: null,
        percentage: null,
        strataColumn: null,
        seed: 42,
        selectColumns: ["rowid", "_rowid_", "oid", "bigint_sample.*"],
        whereClause: null,
        conditions: null,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(bigSampleRes.success).toBe(true);
      expect(bigSampleRes.rows.length).toBe(2);
      const row1 = bigSampleRes.rows.find((r) => r["id"] === 1);
      expect(row1).toEqual({
        rowid: 1,
        _rowid_: 1,
        oid: 1,
        id: 1,
        big_val: "9007199254740993",
      });

      // Internal alias collision protection (_mcp_rn_, _mcp_rn_base_, _mcp_strata_) and 2-arg attached schema recovery
      await adapter.executeWriteQuery(
        'CREATE TABLE sample_alias_collision (id INTEGER PRIMARY KEY, grp TEXT, val INTEGER, "_mcp_rn_" TEXT, "_mcp_rn_base_" TEXT, "_mcp_strata_" TEXT)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO sample_alias_collision VALUES (1, 'A', 10, 'rn1', 'b1', 's1'), (2, 'A', 20, 'rn2', 'b2', 's2'), (3, 'B', 30, 'rn3', 'b3', 's3'), (4, 'B', 40, 'rn4', 'b4', 's4')",
      );

      for (const method of ["random", "systematic", "bernoulli", "stratified"]) {
        const collRes = (await tools.get("sqlite_stats_sample")?.({
          table: "sample_alias_collision",
          method,
          sampleSize: 2,
          percentage: 100,
          strataColumn: "grp",
          seed: 42,
        })) as {
          success: boolean;
          sampleSize: number;
          rows: Record<string, unknown>[];
        };
        expect(collRes.success).toBe(true);
        expect(collRes.sampleSize).toBeGreaterThan(0);
        expect(collRes.rows[0]?.["_mcp_rn_"]).toMatch(/^rn\d$/);
        expect(collRes.rows[0]?.["_mcp_rn_base_"]).toMatch(/^b\d$/);
        expect(collRes.rows[0]?.["_mcp_strata_"]).toMatch(/^s\d$/);
      }

      await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_sample");
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_sample.items (id INTEGER PRIMARY KEY, val INTEGER, _mcp_ntile_ TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_sample.items VALUES (1, 10, 'u1'), (2, 20, 'u2'), (3, 30, 'u3'), (4, 40, 'u4')",
      );

      const auxSampleRes = (await sampleDef.handler(
        {
          table: "aux_sample",
          strataColumn: "items",
          sampleSize: 2,
          seed: 7,
        },
        codeModeCtx,
      )) as {
        success: boolean;
        sampleSize: number;
        rows: Record<string, unknown>[];
      };
      expect(auxSampleRes.success).toBe(true);
      expect(auxSampleRes.sampleSize).toBe(2);

      const auxNtileRes = (await ntileDef.handler(
        {
          table: "aux_sample",
          partitionBy: "items",
          buckets: 2,
          orderBy: "val DESC",
        },
        codeModeCtx,
      )) as {
        success: boolean;
        rowCount: number;
        rows: { id: number; val: number; _mcp_ntile_: string; ntile: number }[];
      };
      expect(auxNtileRes.success).toBe(true);
      expect(auxNtileRes.rowCount).toBe(4);
      expect(auxNtileRes.rows[0]?.ntile).toBe(1);
      expect(auxNtileRes.rows[0]?._mcp_ntile_).toBe("u4");

      const dottedStratSample = (await sampleDef.handler(
        {
          table: "sales.category",
          method: "stratified",
          sampleSize: 2,
          seed: 42,
        },
        codeModeCtx,
      )) as {
        success: boolean;
        sampleSize: number;
        strataColumn: string;
      };
      expect(dottedStratSample.success).toBe(true);
      expect(dottedStratSample.strataColumn).toBe("category");

      const dottedStrataOnlySample = (await tools.get("sqlite_stats_sample")?.({
        strataColumn: "sales.category",
        method: "stratified",
        sampleSize: 2,
        seed: 42,
      })) as {
        success: boolean;
        sampleSize: number;
        strataColumn: string;
      };
      expect(dottedStrataOnlySample.success).toBe(true);
      expect(dottedStrataOnlySample.strataColumn).toBe("category");

      const dottedWasmNtile = (await ntileDef.handler(
        {
          table: "sales.price",
          buckets: 2,
          direction: "DESC",
        },
        codeModeCtx,
      )) as {
        success: boolean;
        rowCount: number;
      };
      expect(dottedWasmNtile.success).toBe(true);
      expect(dottedWasmNtile.rowCount).toBeGreaterThan(0);

      // Direct MCP rejects table.column splits and swapped schema/table fallbacks
      const directTableSplitSample = (await tools.get("sqlite_stats_sample")?.({
        table: "sales.category",
        method: "stratified",
      })) as { success: boolean; code?: string };
      expect(directTableSplitSample.success).toBe(false);
      expect(directTableSplitSample.code).toBe("TABLE_NOT_FOUND");

      const ntileHandler =
        tools.get("sqlite_window_ntile") ??
        tools.get("sqlite_stats_windowNtile");
      expect(ntileHandler).toBeDefined();
      const directTableSplitNtile = (await ntileHandler!({
        table: "sales.price",
        buckets: 2,
      })) as { success: boolean; code?: string };
      expect(directTableSplitNtile.success).toBe(false);
      expect(directTableSplitNtile.code).toBe("VALIDATION_ERROR");
    });
  });

  // =========================================================================
  // Error Path Tests
  // =========================================================================

  describe("Error Handling", () => {
    it("should return TABLE_NOT_FOUND for nonexistent table (basic)", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "nonexistent_table",
        column: "price",
      })) as { success: boolean; code?: string; error?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (basic)", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: "nonexistent_col",
      })) as { success: boolean; code?: string; error?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return TABLE_NOT_FOUND for nonexistent table (count)", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "nonexistent_table",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (count)", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
        column: "nonexistent_col",
        distinct: true,
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (group_by)", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        valueColumn: "nonexistent_col",
        groupByColumn: "category",
        stat: "avg",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (histogram)", async () => {
      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "sales",
        column: "nonexistent_col",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (correlation)", async () => {
      const result = (await tools.get("sqlite_stats_correlation")?.({
        table: "sales",
        column1: "price",
        column2: "nonexistent_col",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (top_n)", async () => {
      const result = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "nonexistent_col",
        n: 5,
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (distinct)", async () => {
      const result = (await tools.get("sqlite_stats_distinct")?.({
        table: "sales",
        column: "nonexistent_col",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return TABLE_NOT_FOUND for nonexistent table (summary)", async () => {
      const result = (await tools.get("sqlite_stats_summary")?.({
        table: "nonexistent_table",
        columns: ["price"],
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (summary)", async () => {
      const result = (await tools.get("sqlite_stats_summary")?.({
        table: "sales",
        columns: ["nonexistent_col"],
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (frequency)", async () => {
      const result = (await tools.get("sqlite_stats_frequency")?.({
        table: "sales",
        column: "nonexistent_col",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (outliers)", async () => {
      const result = (await tools.get("sqlite_stats_outliers")?.({
        table: "sales",
        column: "nonexistent_col",
        method: "iqr",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (regression)", async () => {
      const result = (await tools.get("sqlite_stats_regression")?.({
        table: "sales",
        xColumn: "nonexistent_col",
        yColumn: "price",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (hypothesis)", async () => {
      const result = (await tools.get("sqlite_stats_hypothesis")?.({
        table: "sales",
        column: "nonexistent_col",
        testType: "ttest_one",
        expectedMean: 0,
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should return TABLE_NOT_FOUND for nonexistent table (anomalies)", async () => {
      const result = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "nonexistent_table",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });

    it("should return COLUMN_NOT_FOUND for nonexistent column (anomalies)", async () => {
      const result = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        column: "nonexistent_col",
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should derive table from qualified columns directly and gate table-splitting, schema-first, and swapped schema behind Code Mode", async () => {
      const pctFromTableDirect = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales.price",
        percentiles: [50],
      })) as { success: boolean; code?: string };
      expect(pctFromTableDirect.success).toBe(false);
      expect(pctFromTableDirect.code).toBe("VALIDATION_ERROR");

      const pctFromCol = (await tools.get("sqlite_stats_percentile")?.({
        column: "sales.price",
        percentiles: [50],
      })) as {
        success: boolean;
        percentiles: { percentile: number; value: number }[];
      };
      expect(pctFromCol.success).toBe(true);
      expect(pctFromCol.percentiles[0]?.percentile).toBe(50);

      const pctSchemaFirstDirect = (await tools.get("sqlite_stats_percentile")?.({
        table: "main",
        column: "sales.price",
        percentiles: [50],
      })) as { success: boolean; code?: string };
      expect(pctSchemaFirstDirect.success).toBe(false);
      expect(pctSchemaFirstDirect.code).toBe("TABLE_NOT_FOUND");

      const pctSwappedDirect = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales.price",
        column: "main",
        percentiles: [50],
      })) as { success: boolean; code?: string };
      expect(pctSwappedDirect.success).toBe(false);
      expect(pctSwappedDirect.code).toBe("TABLE_NOT_FOUND");

      const corrFromCol1 = (await tools.get("sqlite_stats_correlation")?.({
        column1: "sales.price",
        column2: "quantity",
      })) as { success: boolean; correlation: number | null };
      expect(corrFromCol1.success).toBe(true);
      expect(corrFromCol1.correlation).not.toBeNull();

      const corrFromCols = (await tools.get("sqlite_stats_correlation")?.({
        columns: ["sales.price", "quantity"],
      })) as { success: boolean; correlation: number | null };
      expect(corrFromCols.success).toBe(true);
      expect(corrFromCols.correlation).toBe(corrFromCol1.correlation);

      const corrSchemaFirstDirect = (await tools.get("sqlite_stats_correlation")?.({
        table: "main",
        column1: "sales.price",
        column2: "quantity",
      })) as { success: boolean; code?: string };
      expect(corrSchemaFirstDirect.success).toBe(false);
      expect(corrSchemaFirstDirect.code).toBe("TABLE_NOT_FOUND");

      const corrSwappedDirect = (await tools.get("sqlite_stats_correlation")?.({
        table: "sales.main",
        column1: "price",
        column2: "quantity",
      })) as { success: boolean; code?: string };
      expect(corrSwappedDirect.success).toBe(false);
      expect(corrSwappedDirect.code).toBe("TABLE_NOT_FOUND");

      const { createSqliteApi } = await import("../../../../src/codemode/api.js");
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsPercentile: (p: Record<string, unknown>) => Promise<{
            success: boolean;
            percentiles: { percentile: number; value: number }[];
          }>;
          statsCorrelation: (p: Record<string, unknown>) => Promise<{
            success: boolean;
            correlation: number | null;
          }>;
        };
      };

      const pctFromTable = await sqlite.stats.statsPercentile({
        table: "sales.price",
        percentiles: [50],
      });
      expect(pctFromTable.success).toBe(true);
      expect(pctFromTable.percentiles[0]?.percentile).toBe(50);

      const pctSchemaFirst = await sqlite.stats.statsPercentile({
        table: "main",
        column: "sales.price",
        percentiles: [50],
      });
      expect(pctSchemaFirst.success).toBe(true);

      const pctSwapped = await sqlite.stats.statsPercentile({
        table: "sales.price",
        column: "main",
        percentiles: [50],
      });
      expect(pctSwapped.success).toBe(true);

      const corrSchemaFirst = await sqlite.stats.statsCorrelation({
        table: "main",
        column1: "sales.price",
        column2: "quantity",
      });
      expect(corrSchemaFirst.success).toBe(true);
      expect(corrSchemaFirst.correlation).toBe(corrFromCol1.correlation);

      const corrSwapped = await sqlite.stats.statsCorrelation({
        table: "sales.main",
        column1: "price",
        column2: "quantity",
      });
      expect(corrSwapped.success).toBe(true);
      expect(corrSwapped.correlation).toBe(corrFromCol1.correlation);
    });
  });
});
