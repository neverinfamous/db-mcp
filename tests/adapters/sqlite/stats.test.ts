/**
 * Stats Tools Tests
 *
 * Tests for SQLite statistics tools.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";

describe("Stats Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }

    // Create test data
    await adapter.executeWriteQuery(`
            CREATE TABLE sales (
                id INTEGER PRIMARY KEY,
                product TEXT,
                amount REAL,
                category TEXT
            )
        `);
    await adapter.executeWriteQuery(`
            INSERT INTO sales (product, amount, category) VALUES
            ('Widget A', 100, 'Electronics'),
            ('Widget B', 200, 'Electronics'),
            ('Gadget C', 150, 'Gadgets'),
            ('Widget D', 50, 'Electronics'),
            ('Gadget E', 300, 'Gadgets')
        `);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_stats_basic", () => {
    it("should calculate basic statistics", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: "amount",
      })) as {
        stats: {
          count: number;
          sum: number;
          avg: number;
          min: number;
          max: number;
        };
      };

      expect(result.stats.count).toBe(5);
      expect(result.stats.sum).toBe(800);
      expect(result.stats.avg).toBe(160);
      expect(result.stats.min).toBe(50);
      expect(result.stats.max).toBe(300);
    });

    it("should apply where clause", async () => {
      const result = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: "amount",
        conditions: [
          { column: "category", operator: "=", value: "Electronics" },
        ],
      })) as { stats: { count: number; sum: number } };

      expect(result.stats.count).toBe(3);
      expect(result.stats.sum).toBe(350); // 100 + 200 + 50
    });
  });

  describe("sqlite_stats_count", () => {
    it("should count rows", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
      })) as { count: number };

      expect(result.count).toBe(5);
    });

    it("should count distinct values", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
        column: "category",
        distinct: true,
      })) as { count: number };

      expect(result.count).toBe(2);
    });

    it("should apply where clause", async () => {
      const result = (await tools.get("sqlite_stats_count")?.({
        table: "sales",
        conditions: [
          { column: "category", operator: "=", value: "Electronics" },
        ],
      })) as { count: number };

      expect(result.count).toBe(3);
    });
  });

  describe("sqlite_stats_group_by", () => {
    it("should group and aggregate with sum", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        valueColumn: "amount",
        groupByColumn: "category",
        stat: "sum",
      })) as { results: Record<string, unknown>[] };

      const electronics = result.results.find(
        (r) => r["category"] === "Electronics",
      );
      const gadgets = result.results.find((r) => r["category"] === "Gadgets");

      expect(electronics?.["_mcp_stat_value"]).toBe(350); // 100 + 200 + 50
      expect(gadgets?.["_mcp_stat_value"]).toBe(450); // 150 + 300
    });

    it("should group and aggregate with avg", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        valueColumn: "amount",
        groupByColumn: "category",
        stat: "avg",
      })) as { results: Record<string, unknown>[] };

      const electronics = result.results.find(
        (r) => r["category"] === "Electronics",
      );
      expect(electronics?.["_mcp_stat_value"]).toBeCloseTo(116.67, 1);
    });

    it("should group and aggregate with count", async () => {
      const result = (await tools.get("sqlite_stats_group_by")?.({
        table: "sales",
        valueColumn: "amount",
        groupByColumn: "category",
        stat: "count",
      })) as { results: Record<string, unknown>[] };

      const electronics = result.results.find(
        (r) => r["category"] === "Electronics",
      );
      expect(electronics?.["_mcp_stat_value"]).toBe(3);
    });
  });

  describe("sqlite_stats_top_n", () => {
    it("should get top N values", async () => {
      const result = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "amount",
        n: 3,
      })) as { rows: Record<string, unknown>[] };

      expect(result.rows).toHaveLength(3);
      // First should be 300 (highest)
      expect(result.rows[0]?.["amount"]).toBe(300);
    });

    it("should get bottom N values with asc order", async () => {
      const result = (await tools.get("sqlite_stats_top_n")?.({
        table: "sales",
        column: "amount",
        n: 2,
        orderDirection: "asc",
      })) as { rows: Record<string, unknown>[] };

      expect(result.rows).toHaveLength(2);
      // First should be 50 (lowest)
      expect(result.rows[0]?.["amount"]).toBe(50);
    });

    it("should resolve table-qualified columns on dotted tables, literal table-prefixed columns, CSV/JSON selectColumns, and reject rowid on WITHOUT ROWID/views", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.topn" ("id" INTEGER PRIMARY KEY, "my.col" REAL, "body" TEXT, "description" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.topn" VALUES (1, 10.5, 'b1', 'd1'), (2, 30.5, 'b2', 'd2')`,
      );

      const qualRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "dot.topn",
        column: "dot.topn.my.col",
        selectColumns: "dot.topn.id, dot.topn.my.col",
        where: [{ column: "dot.topn.id", operator: ">", value: 0 }],
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(qualRes.success).toBe(true);
      expect(qualRes.rows).toEqual([
        { id: 2, "my.col": 30.5 },
        { id: 1, "my.col": 10.5 },
      ]);

      // Table-qualified long-content rank column on dotted table without selectColumns
      const longRankRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "dot.topn",
        column: "dot.topn.body",
        n: 1,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
        hint?: string;
      };
      expect(longRankRes.success).toBe(true);
      expect(longRankRes.rows[0]?.["body"]).toBe("b2");
      expect(longRankRes.hint).toContain("description");

      // Unquoted literal column starting with table prefix
      await adapter.executeWriteQuery(
        'CREATE TABLE "pref_topn" ("id" INTEGER PRIMARY KEY, "pref_topn.val" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "pref_topn" VALUES (1, 15), (2, 25)`,
      );
      const prefRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "pref_topn",
        column: "pref_topn.val",
        selectColumns: '["id", "pref_topn.val"]',
        conditions: "id >= 1",
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(prefRes.success).toBe(true);
      expect(prefRes.rows[0]?.["pref_topn.val"]).toBe(25);

      // Reject rowid on WITHOUT ROWID table and VIEW
      await adapter.executeWriteQuery(
        "CREATE TABLE no_rowid_topn (k TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery("CREATE VIEW v_sales AS SELECT id, amount FROM sales");
      const noRowidCol = (await tools.get("sqlite_stats_top_n")?.({
        table: "no_rowid_topn",
        column: "rowid",
      })) as { success: boolean; code: string };
      expect(noRowidCol.success).toBe(false);
      expect(noRowidCol.code).toBe("COLUMN_NOT_FOUND");

      const viewRowidSel = (await tools.get("sqlite_stats_top_n")?.({
        table: "v_sales",
        column: "amount",
        selectColumns: ["id", "rowid"],
      })) as { success: boolean; code: string };
      expect(viewRowidSel.success).toBe(false);
      expect(viewRowidSel.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_stats_distinct", () => {
    it("should get distinct values", async () => {
      const result = (await tools.get("sqlite_stats_distinct")?.({
        table: "sales",
        column: "category",
      })) as { values: string[] };

      expect(result.values).toContain("Electronics");
      expect(result.values).toContain("Gadgets");
      expect(result.values).toHaveLength(2);
    });

    it("should resolve table-qualified columns on dotted tables, literal table-prefixed columns, where polymorphism, and reject rowid on WITHOUT ROWID/views", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.dist2" ("my.col" TEXT, "dot.dist2.lit" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.dist2" VALUES ('a', 'L1'), ('b', 'L2'), ('a', 'L1')`,
      );

      const qualRes = (await tools.get("sqlite_stats_distinct")?.({
        table: "dot.dist2",
        column: "dot.dist2.my.col",
        where: { "dot.dist2.lit": "L1" },
      })) as {
        success: boolean;
        distinctCount: number;
        values: string[];
      };
      expect(qualRes.success).toBe(true);
      expect(qualRes.distinctCount).toBe(1);
      expect(qualRes.values).toEqual(["a"]);

      await adapter.executeWriteQuery(
        'CREATE TABLE "pref_dist" ("pref_dist.val" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "pref_dist" VALUES ('x'), ('y'), ('x')`,
      );
      const prefRes = (await tools.get("sqlite_stats_distinct")?.({
        table: "pref_dist",
        column: "pref_dist.val",
      })) as {
        success: boolean;
        distinctCount: number;
        values: string[];
      };
      expect(prefRes.success).toBe(true);
      expect(prefRes.distinctCount).toBe(2);
      expect(prefRes.values).toEqual(["x", "y"]);

      await adapter.executeWriteQuery(
        "CREATE TABLE no_rowid_dist (k TEXT PRIMARY KEY) WITHOUT ROWID",
      );
      const noRowidDist = (await tools.get("sqlite_stats_distinct")?.({
        table: "no_rowid_dist",
        column: "rowid",
      })) as { success: boolean; code: string };
      expect(noRowidDist.success).toBe(false);
      expect(noRowidDist.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_stats_frequency", () => {
    it("should get frequency distribution", async () => {
      const result = (await tools.get("sqlite_stats_frequency")?.({
        table: "sales",
        column: "category",
      })) as { distribution: Record<string, unknown>[] };

      const electronics = result.distribution.find(
        (r) => r["value"] === "Electronics",
      );
      const gadgets = result.distribution.find((r) => r["value"] === "Gadgets");

      expect(electronics?.["frequency"]).toBe(3);
      expect(gadgets?.["frequency"]).toBe(2);
    });
  });

  describe("sqlite_stats_histogram", () => {
    it("should create histogram buckets", async () => {
      const result = (await tools.get("sqlite_stats_histogram")?.({
        table: "sales",
        column: "amount",
        buckets: 5,
      })) as { buckets: { range: string; count: number }[] };

      expect(result.buckets).toBeDefined();
      expect(result.buckets.length).toBeGreaterThan(0);
    });
  });

  describe("sqlite_stats_percentile", () => {
    it("should calculate percentiles", async () => {
      const result = (await tools.get("sqlite_stats_percentile")?.({
        table: "sales",
        column: "amount",
        percentiles: [50, 75, 90],
      })) as { percentiles: { percentile: number; value: number }[] };

      expect(result.percentiles).toBeDefined();
      expect(result.percentiles.length).toBe(3);
      const p50 = result.percentiles.find((p) => p.percentile === 50);
      expect(p50?.value).toBeDefined();
    });
  });

  describe("sqlite_stats_regression", () => {
    beforeEach(async () => {
      // Create quadratic test data: y = 2x² + 3x + 5
      await adapter.executeWriteQuery(`
        CREATE TABLE IF NOT EXISTS quadratic (
          id INTEGER PRIMARY KEY,
          x REAL,
          y REAL
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO quadratic (x, y) VALUES 
          (0, 5), (1, 10), (2, 19), (3, 32), (4, 49), (5, 70)
      `);
    });

    it("should perform linear regression (degree 1)", async () => {
      const result = (await tools.get("sqlite_stats_regression")?.({
        table: "sales",
        xColumn: "id",
        yColumn: "amount",
      })) as {
        success: boolean;
        type: string;
        coefficients: { intercept: number; linear?: number };
        rSquared: number;
        equation: string;
      };

      expect(result.success).toBe(true);
      expect(result.type).toBe("linear");
      expect(result.coefficients.intercept).toBeDefined();
      expect(result.coefficients.linear).toBeDefined();
      expect(result.equation).toContain("y =");
    });

    it("should perform quadratic regression (degree 2)", async () => {
      const result = (await tools.get("sqlite_stats_regression")?.({
        table: "quadratic",
        xColumn: "x",
        yColumn: "y",
        degree: 2,
      })) as {
        success: boolean;
        type: string;
        coefficients: {
          intercept: number;
          linear?: number;
          quadratic?: number;
        };
        rSquared: number;
        equation: string;
      };

      expect(result.success).toBe(true);
      expect(result.type).toBe("polynomial_2");
      expect(result.coefficients.quadratic).toBeCloseTo(2, 0);
      expect(result.coefficients.linear).toBeCloseTo(3, 0);
      expect(result.coefficients.intercept).toBeCloseTo(5, 0);
      expect(result.rSquared).toBeGreaterThan(0.99);
    });

    it("should handle cubic regression (degree 3)", async () => {
      const result = (await tools.get("sqlite_stats_regression")?.({
        table: "quadratic",
        xColumn: "x",
        yColumn: "y",
        degree: 3,
      })) as {
        success: boolean;
        type: string;
        coefficients: {
          intercept: number;
          linear?: number;
          quadratic?: number;
          cubic?: number;
        };
      };

      expect(result.success).toBe(true);
      expect(result.type).toBe("polynomial_3");
      expect(result.coefficients.cubic).toBeDefined();
      // Cubic term should be near 0 since data is quadratic
      expect(Math.abs(result.coefficients.cubic ?? 0)).toBeLessThan(0.1);
    });
  });
});
