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

      const r3 = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN /* c1 */ QUERY /* c2 */ PLAN SELECT * FROM items",
      })) as { success: boolean };
      expect(r3.success).toBe(true);
    });

    it("should reject empty or comment/prefix-only queries with ValidationError", async () => {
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

      const r3 = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN /* c1 */ QUERY /* c2 */ PLAN ;",
      })) as { success: boolean; error: string; code: string };
      expect(r3.success).toBe(false);
      expect(r3.error).toContain("Query cannot be empty");
      expect(r3.code).toBe("VALIDATION_ERROR");
    });

    it("should reject non-explainable DDL, PRAGMA, and bare QUERY PLAN statements", async () => {
      for (const badSql of [
        "CREATE TABLE foo (id INT)",
        "DROP TABLE items",
        "PRAGMA user_version",
        "VACUUM",
        "BEGIN IMMEDIATE",
        "QUERY PLAN SELECT * FROM items",
        "WITH cte AS (SELECT 1)",
      ]) {
        const res = (await tools.get("sqlite_explain_query")?.({
          query: badSql,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should accept statement alias and fall back when query is whitespace", async () => {
      const r1 = (await tools.get("sqlite_explain_query")?.({
        statement: "SELECT * FROM items WHERE id = ?",
        params: [1],
      })) as { success: boolean };
      expect(r1.success).toBe(true);

      const r2 = (await tools.get("sqlite_explain_query")?.({
        query: "   ",
        sql: "SELECT * FROM items WHERE id = 1",
      })) as { success: boolean };
      expect(r2.success).toBe(true);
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

    it("should calculate low cost for VALUES clause and primary key search on table with 'scan ' in name", async () => {
      const valuesRes = (await tools.get("sqlite_query_cost")?.({
        query: "VALUES (1, 'a'), (2, 'b')",
      })) as { success: boolean; cost: number };
      expect(valuesRes.success).toBe(true);
      expect(valuesRes.cost).toBeLessThan(100);

      await adapter.executeWriteQuery(
        'CREATE TABLE "my scan table" (id INTEGER PRIMARY KEY, name TEXT)',
      );
      const pkSearchRes = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM "my scan table" WHERE id = 1',
      })) as { success: boolean; cost: number };
      expect(pkSearchRes.success).toBe(true);
      expect(pkSearchRes.cost).toBe(1);
    });

    it("should accept sql, statement, and params aliases", async () => {
      const result = (await tools.get("sqlite_query_cost")?.({
        sql: "SELECT * FROM items WHERE category = ?",
        params: ["A"],
      })) as { success: boolean; cost: number };

      expect(result.success).toBe(true);
      expect(typeof result.cost).toBe("number");

      const stmtResult = (await tools.get("sqlite_query_cost")?.({
        statement: "SELECT * FROM items WHERE id = ?",
        parameters: [1],
      })) as { success: boolean; cost: number };

      expect(stmtResult.success).toBe(true);
      expect(stmtResult.cost).toBe(1);
    });

    it("should reject empty and non-explainable queries with ValidationError", async () => {
      const r = (await tools.get("sqlite_query_cost")?.({
        query: "   ",
      })) as { success: boolean; error: string; code: string };

      expect(r.success).toBe(false);
      expect(r.error).toContain("Query cannot be empty");
      expect(r.code).toBe("VALIDATION_ERROR");

      const ddlRes = (await tools.get("sqlite_query_cost")?.({
        query: "VACUUM",
      })) as { success: boolean; code: string };
      expect(ddlRes.success).toBe(false);
      expect(ddlRes.code).toBe("VALIDATION_ERROR");
    });
  });
});
