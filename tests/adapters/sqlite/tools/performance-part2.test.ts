/**
 * Performance Part 2 Tools Tests
 *
 * Tests for sqlite_index_hit_rate and sqlite_detect_query_anomalies edge cases:
 * - temp.sqlite_stat1 shadowing protection
 * - Unquoted dotted and leading-dot table and column names
 * - Quoted, table-qualified, and duplicate-case column resolution
 * - Shadowed rowid columns on normal and WITHOUT ROWID tables
 * - Extreme IEEE-754 floats (±1e308) and ±Infinity (1e999) handling
 * - Invalid identifier validation and parameter aliases
 * - Code Mode positional argument disambiguation
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { SqliteApi } from "../../../../src/codemode/api.js";

describe("Performance Part 2 Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let api: SqliteApi;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY,
        product TEXT,
        price REAL,
        quantity INTEGER
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE INDEX idx_sales_price ON sales(price)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO sales (id, product, price, quantity) VALUES
      (1, 'A', 10.0, 5),
      (2, 'B', 10.5, 6),
      (3, 'C', 9.8, 5),
      (4, 'D', 10.2, 5),
      (5, 'E', 10.1, 6),
      (6, 'F', 9.9, 5),
      (7, 'G', 10.0, 5),
      (8, 'H', 10.3, 6),
      (9, 'I', 9.7, 5),
      (10, 'J', 500.0, 100)
    `);
    await adapter.executeWriteQuery("ANALYZE");

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
    api = new SqliteApi(toolDefs, context as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_index_hit_rate", () => {
    it("should not be shadowed by temp.sqlite_stat1 when querying main tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_idx_t (id INTEGER PRIMARY KEY, v TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX temp.idx_temp_v ON temp_idx_t(v)",
      );
      await adapter.executeWriteQuery("ANALYZE temp.temp_idx_t");
      await adapter.executeWriteQuery("DROP TABLE temp.temp_idx_t");

      const allMain = (await tools.get("sqlite_index_hit_rate")?.({})) as {
        success: boolean;
        hitRates: { table: string; index: string; stat: string }[];
      };
      expect(allMain.success).toBe(true);
      expect(allMain.hitRates.length).toBeGreaterThan(0);
      expect(allMain.hitRates[0]?.table).toBe("sales");

      const byMainTable = (await tools.get("sqlite_index_hit_rate")?.({
        table: "sales",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string; stat: string }[];
      };
      expect(byMainTable.success).toBe(true);
      expect(byMainTable.hitRates.length).toBe(1);
    });

    it("should resolve unquoted dotted and leading-dot table names", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.perf_p2" (id INTEGER PRIMARY KEY, val REAL)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.perf_p2" VALUES (1, 10.0)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX "idx_dot_perf_p2" ON "dot.perf_p2"(val)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_perf_p2" (id INTEGER PRIMARY KEY, val REAL)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_perf_p2" VALUES (1, 20.0)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX "idx_lead_perf_p2" ON ".lead_perf_p2"(val)',
      );
      await adapter.executeWriteQuery("ANALYZE");

      const dotRes = (await tools.get("sqlite_index_hit_rate")?.({
        table: "dot.perf_p2",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.hitRates.length).toBe(1);
      expect(dotRes.hitRates[0]?.table).toBe("dot.perf_p2");

      const leadRes = (await tools.get("sqlite_index_hit_rate")?.({
        name: ".lead_perf_p2",
      })) as {
        success: boolean;
        hitRates: { table: string; index: string }[];
      };
      expect(leadRes.success).toBe(true);
      expect(leadRes.hitRates.length).toBe(1);
      expect(leadRes.hitRates[0]?.table).toBe(".lead_perf_p2");
    });

    it("should reject empty, whitespace, trailing-dot, and null-byte identifiers with INVALID_IDENTIFIER", async () => {
      for (const bad of ["", "   ", '""', "main.", "sales\0"]) {
        const res = (await tools.get("sqlite_index_hit_rate")?.({
          table: bad,
        })) as { success: boolean; code?: string; category?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }
    });

    it("should return SCHEMA_NOT_FOUND for nonexistent schema", async () => {
      const res = (await tools.get("sqlite_index_hit_rate")?.({
        schema: "ghost_db",
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SCHEMA_NOT_FOUND");
    });
  });

  describe("sqlite_detect_query_anomalies", () => {
    it("should resolve unquoted dotted and leading-dot tables and columns", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.anom_p2" (id INTEGER PRIMARY KEY, "val.col" REAL, ".lead_col" REAL)',
      );
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO "dot.anom_p2" VALUES (${String(i)}, 10.0, 20.0)`,
        );
      }
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.anom_p2" VALUES (11, 500.0, -500.0)',
      );

      const dotRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "dot.anom_p2",
        column: "val.col",
        conditions: [{ column: "val.col", operator: ">", value: 0 }],
      })) as {
        success: boolean;
        totalAnomalies: number;
        anomalies: { column: string }[];
      };
      expect(dotRes.success).toBe(true);
      expect(dotRes.totalAnomalies).toBe(1);
      expect(dotRes.anomalies[0]?.column).toBe("val.col");

      const leadColRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "dot.anom_p2",
        column: ".lead_col",
      })) as {
        success: boolean;
        totalAnomalies: number;
        anomalies: { column: string }[];
      };
      expect(leadColRes.success).toBe(true);
      expect(leadColRes.totalAnomalies).toBe(1);
      expect(leadColRes.anomalies[0]?.column).toBe(".lead_col");
    });

    it("should normalize quoted, table-qualified, and duplicate-case columns", async () => {
      const quotedCol = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        column: '"price"',
      })) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(quotedCol.success).toBe(true);
      expect(quotedCol.totalAnomalies).toBe(1);
      expect(quotedCol.anomalies[0]?.column).toBe("price");

      const qualCol = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        column: "sales.price",
      })) as { success: boolean; totalAnomalies: number; anomalies: { column: string }[] };
      expect(qualCol.success).toBe(true);
      expect(qualCol.totalAnomalies).toBe(1);
      expect(qualCol.anomalies[0]?.column).toBe("price");

      const dupCols = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        columns: ["price", "PRICE", '"price"', "sales.price"],
      })) as {
        success: boolean;
        totalColumnsAnalyzed: number;
        totalAnomalies: number;
      };
      expect(dupCols.success).toBe(true);
      expect(dupCols.totalColumnsAnalyzed).toBe(1);
      expect(dupCols.totalAnomalies).toBe(1);
    });

    it("should reject empty and whitespace column names with INVALID_IDENTIFIER", async () => {
      for (const badCol of ["", "   ", '""']) {
        const res = (await tools.get("sqlite_detect_query_anomalies")?.({
          table: "sales",
          column: badCol,
        })) as { success: boolean; code?: string; category?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_IDENTIFIER");
        expect(res.category).toBe("validation");
      }
    });

    it("should validate nonexistent columns in conditions", async () => {
      const res = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "sales",
        conditions: [{ column: "ghost_col", operator: "=", value: 1 }],
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should avoid shadowed rowid columns on normal and WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_norm (id INTEGER PRIMARY KEY, rowid TEXT, val REAL)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_wor (id INTEGER PRIMARY KEY, rowid TEXT, val REAL) WITHOUT ROWID",
      );
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO shadow_norm VALUES (${String(i)}, 'shadow_${String(i)}', 10.0)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO shadow_wor VALUES (${String(i)}, 'shadow_${String(i)}', 10.0)`,
        );
      }
      await adapter.executeWriteQuery(
        "INSERT INTO shadow_norm VALUES (11, 'shadow_11', 500.0)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO shadow_wor VALUES (11, 'shadow_11', 500.0)",
      );

      const normRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "shadow_norm",
        column: "val",
      })) as {
        success: boolean;
        anomalies: { topDeviations: { rowid: number | string }[] }[];
      };
      expect(normRes.success).toBe(true);
      expect(normRes.anomalies[0]?.topDeviations[0]?.rowid).toBe(11);

      const worRes = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "shadow_wor",
        column: "val",
      })) as {
        success: boolean;
        anomalies: { topDeviations: { rowid: number | string }[] }[];
      };
      expect(worRes.success).toBe(true);
      expect(worRes.anomalies[0]?.topDeviations[0]?.rowid).toBe(11);
    });

    it("should handle extreme IEEE-754 floats (±1e308) and ignore ±Infinity (1e999)", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE extreme_flt (id INTEGER PRIMARY KEY, v_big REAL, v_inf REAL)",
      );
      for (let i = 1; i <= 10; i++) {
        await adapter.executeWriteQuery(
          `INSERT INTO extreme_flt VALUES (${String(i)}, 1e308, 10.0)`,
        );
      }
      await adapter.executeWriteQuery(
        "INSERT INTO extreme_flt VALUES (11, -1e308, 500.0)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO extreme_flt VALUES (12, NULL, 1e999)",
      );

      const res = (await tools.get("sqlite_detect_query_anomalies")?.({
        table: "extreme_flt",
        threshold: 2.0,
      })) as {
        success: boolean;
        totalAnomalies: number;
        anomalies: {
          column: string;
          mean: number;
          stddev: number;
          anomalyCount: number;
          topDeviations: { rowid: number; value: number; zScore: number }[];
        }[];
      };
      expect(res.success).toBe(true);
      expect(res.totalAnomalies).toBe(2);
      const bigAnom = res.anomalies.find((a) => a.column === "v_big");
      const infAnom = res.anomalies.find((a) => a.column === "v_inf");
      expect(bigAnom).toBeDefined();
      expect(Number.isFinite(bigAnom?.mean)).toBe(true);
      expect(Number.isFinite(bigAnom?.stddev)).toBe(true);
      expect(bigAnom?.topDeviations[0]?.rowid).toBe(11);
      expect(infAnom).toBeDefined();
      expect(infAnom?.topDeviations[0]?.rowid).toBe(11);
    });

    it("should disambiguate Code Mode positional arguments for detectQueryAnomalies", async () => {
      const res1 = (await api.performance["detectQueryAnomalies"]?.(
        "sales",
        1.5,
        5,
      )) as { success: boolean; totalAnomalies: number };
      expect(res1.success).toBe(true);
      expect(res1.totalAnomalies).toBeGreaterThan(0);

      const res2 = (await api.performance["anomalies"]?.(
        "sales",
        ["price", "quantity"],
        1.5,
        5,
      )) as { success: boolean; totalColumnsAnalyzed: number };
      expect(res2.success).toBe(true);
      expect(res2.totalColumnsAnalyzed).toBe(2);
    });
  });
});
