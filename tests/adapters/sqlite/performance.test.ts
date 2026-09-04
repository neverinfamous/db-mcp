/**
 * Performance Tools Tests
 *
 * Tests for SQLite performance tools: explain_query and query_cost.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";

describe("Performance Tools", () => {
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

    // Create test schema and data
    await adapter.executeWriteQuery(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        category TEXT,
        val REAL
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE INDEX idx_items_category ON items(category)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO items (category, val) VALUES
        ('A', 10),
        ('A', 20),
        ('B', 30)
    `);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_explain_query", () => {
    it("should explain a basic SELECT query", async () => {
      const result = (await tools.get("sqlite_explain_query")?.({
        query: "SELECT * FROM items",
      })) as { success: boolean; plan: unknown[] };

      expect(result.success).toBe(true);
      expect(Array.isArray(result.plan)).toBe(true);
      expect(result.plan.length).toBeGreaterThan(0);
    });

    it("should explain a query using parameters", async () => {
      const result = (await tools.get("sqlite_explain_query")?.({
        query: "SELECT * FROM items WHERE category = ? AND val > ?",
        parameters: ["A", 15],
      })) as { success: boolean; plan: unknown[] };

      expect(result.success).toBe(true);
      expect(Array.isArray(result.plan)).toBe(true);
    });

    it("should accept sql and params aliases", async () => {
      const result = (await tools.get("sqlite_explain_query")?.({
        sql: "SELECT * FROM items WHERE category = ?",
        params: ["A"],
      })) as { success: boolean; plan: unknown[] };

      expect(result.success).toBe(true);
      expect(Array.isArray(result.plan)).toBe(true);
    });

    it("should strip leading EXPLAIN and EXPLAIN QUERY PLAN prefixes", async () => {
      const r1 = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN SELECT * FROM items",
      })) as { success: boolean };
      expect(r1.success).toBe(true);

      const r2 = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN QUERY PLAN SELECT * FROM items",
      })) as { success: boolean };
      expect(r2.success).toBe(true);

      const r3 = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN   QUERY   PLAN   \n   SELECT 1",
      })) as { success: boolean };
      expect(r3.success).toBe(true);
    });

    it("should strip leading comments before EXPLAIN prefixes", async () => {
      const r1 = (await tools.get("sqlite_explain_query")?.({
        query: "-- leading comment\nEXPLAIN QUERY PLAN SELECT * FROM items",
      })) as { success: boolean };
      expect(r1.success).toBe(true);

      const r2 = (await tools.get("sqlite_explain_query")?.({
        query: "/* block comment */ EXPLAIN SELECT * FROM items",
      })) as { success: boolean };
      expect(r2.success).toBe(true);
    });

    it("should reject empty queries with ValidationError", async () => {
      const r1 = (await tools.get("sqlite_explain_query")?.({
        query: "",
      })) as { success: boolean; error: string; code: string };
      expect(r1.success).toBe(false);
      expect(r1.error).toContain("Query cannot be empty");
      expect(r1.code).toBe("VALIDATION_ERROR");

      const r2 = (await tools.get("sqlite_explain_query")?.({
        query: "   -- only a comment\n   ",
      })) as { success: boolean; error: string; code: string };
      expect(r2.success).toBe(false);
      expect(r2.error).toContain("Query cannot be empty");
      expect(r2.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_query_cost", () => {
    it("should calculate cost for full table scan", async () => {
      const result = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM items",
      })) as { success: boolean; cost: number; plan: unknown[] };

      expect(result.success).toBe(true);
      expect(result.cost).toBeGreaterThanOrEqual(1000);
      expect(Array.isArray(result.plan)).toBe(true);
    });

    it("should calculate lower cost for index lookup", async () => {
      const scanResult = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM items WHERE val = 10",
      })) as { success: boolean; cost: number };

      const indexResult = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM items WHERE category = ?",
        params: ["A"],
      })) as { success: boolean; cost: number };

      expect(scanResult.success).toBe(true);
      expect(indexResult.success).toBe(true);
      expect(indexResult.cost).toBeLessThan(scanResult.cost);
    });

    it("should accept sql and params aliases", async () => {
      const result = (await tools.get("sqlite_query_cost")?.({
        sql: "SELECT * FROM items WHERE category = ?",
        params: ["A"],
      })) as { success: boolean; cost: number };

      expect(result.success).toBe(true);
      expect(typeof result.cost).toBe("number");
    });

    it("should reject empty queries with ValidationError", async () => {
      const r = (await tools.get("sqlite_query_cost")?.({
        query: "   ",
      })) as { success: boolean; error: string; code: string };

      expect(r.success).toBe(false);
      expect(r.error).toContain("Query cannot be empty");
      expect(r.code).toBe("VALIDATION_ERROR");
    });
  });
});
