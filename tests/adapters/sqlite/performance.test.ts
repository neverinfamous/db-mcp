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
import { createSqliteApi } from "../../../src/codemode/api.js";

describe("Performance Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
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

    it("should accept statement alias and gate whitespace fallback behind isCodeMode", async () => {
      const r1 = (await tools.get("sqlite_explain_query")?.({
        statement: "SELECT * FROM items WHERE id = ?",
        params: [1],
      })) as { success: boolean };
      expect(r1.success).toBe(true);

      const directWhitespace = (await tools.get("sqlite_explain_query")?.({
        query: "   ",
        sql: "SELECT * FROM items WHERE id = 1",
      })) as { success: boolean; code?: string };
      expect(directWhitespace.success).toBe(false);
      expect(directWhitespace.code).toBe("VALIDATION_ERROR");

      const cmWhitespace = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "   ",
        sql: "SELECT * FROM items WHERE id = 1",
      })) as { success: boolean };
      expect(cmWhitespace.success).toBe(true);
    });

    it("should tolerate null optional/alias fields and leading semicolons in Direct MCP while gating TypedArray/Set/values behind isCodeMode", async () => {
      const directLeadSemi = (await tools.get("sqlite_explain_query")?.({
        query: "; SELECT * FROM items WHERE id = ?",
        sql: null,
        statement: null,
        parameters: null,
        params: [1],
      })) as { success: boolean; plan: unknown[] };
      expect(directLeadSemi.success).toBe(true);
      expect(directLeadSemi.plan.length).toBeGreaterThan(0);

      const directTypedArrErr = (await tools.get("sqlite_explain_query")?.({
        query: "; SELECT * FROM items WHERE id = ?",
        values: new Int32Array([1]),
      })) as { success: boolean; code?: string };
      expect(directTypedArrErr.success).toBe(false);
      expect(directTypedArrErr.code).toBe("VALIDATION_ERROR");

      const directSetErr = (await tools.get("sqlite_explain_query")?.({
        query: "EXPLAIN QUERY PLAN ; SELECT * FROM items WHERE id = ?",
        params: new Set([1]),
      })) as { success: boolean; code?: string };
      expect(directSetErr.success).toBe(false);
      expect(directSetErr.code).toBe("VALIDATION_ERROR");

      const r1 = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "; SELECT * FROM items WHERE id = ?",
        sql: null,
        statement: null,
        parameters: null,
        values: new Int32Array([1]),
      })) as { success: boolean; plan: unknown[] };
      expect(r1.success).toBe(true);
      expect(r1.plan.length).toBeGreaterThan(0);

      const r2 = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "EXPLAIN QUERY PLAN ; SELECT * FROM items WHERE id = ?",
        params: new Set([1]),
      })) as { success: boolean; plan: unknown[] };
      expect(r2.success).toBe(true);

      const r3 = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "SELECT 1",
        parameters: null,
        params: null,
        values: null,
      })) as { success: boolean };
      expect(r3.success).toBe(true);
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

    it("should handle WITHOUT ROWID primary key lookups, aliased CTEs, Unicode CTEs, N CONSTANT ROWS, and tricky table names", async () => {
      // 1. WITHOUT ROWID primary key lookup -> cost 1
      await adapter.executeWriteQuery(
        "CREATE TABLE wr_items (id INTEGER PRIMARY KEY, code TEXT) WITHOUT ROWID",
      );
      const wrRes = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM wr_items WHERE id = ?",
        parameters: [1],
      })) as { success: boolean; cost: number };
      expect(wrRes.success).toBe(true);
      expect(wrRes.cost).toBe(1);

      const wrCmRes = (await codeModeTools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM wr_items WHERE id = ?",
        values: [1],
      })) as { success: boolean; cost: number };
      expect(wrCmRes.success).toBe(true);
      expect(wrCmRes.cost).toBe(1);

      // 2. Aliased materialized CTE -> same cost as unaliased CTE
      const cteUnaliased = (await tools.get("sqlite_query_cost")?.({
        query: "WITH cte AS MATERIALIZED (SELECT * FROM items) SELECT * FROM cte",
      })) as { success: boolean; cost: number };
      const cteAliased = (await tools.get("sqlite_query_cost")?.({
        query:
          "WITH cte AS MATERIALIZED (SELECT * FROM items) SELECT * FROM cte AS c",
      })) as { success: boolean; cost: number };
      expect(cteUnaliased.success).toBe(true);
      expect(cteAliased.success).toBe(true);
      expect(cteAliased.cost).toBe(cteUnaliased.cost);

      // 3. Unicode CTE identifier
      const unicodeCte = (await tools.get("sqlite_query_cost")?.({
        query:
          "WITH données AS MATERIALIZED (SELECT * FROM items) SELECT * FROM données",
      })) as { success: boolean; cost: number };
      expect(unicodeCte.success).toBe(true);
      expect(unicodeCte.cost).toBe(cteUnaliased.cost);

      // 4. CTE followed by multi-row VALUES (SCAN N CONSTANT ROWS)
      const cteValues = (await tools.get("sqlite_query_cost")?.({
        query: "WITH cte AS (SELECT 1) VALUES (10), (20), (30), (40)",
      })) as { success: boolean; cost: number };
      expect(cteValues.success).toBe(true);
      expect(cteValues.cost).toBe(4);

      // 5. Real tables/aliases named "constant row", "tbl using covering index", "tbl using covering index x", and "using index foo" -> full scan cost >= 1000
      await adapter.executeWriteQuery('CREATE TABLE "constant row" (a TEXT)');
      await adapter.executeWriteQuery(
        'CREATE TABLE "tbl using covering index" (a TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "tbl using covering index x" (a TEXT)',
      );
      const constTableRes = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM "constant row"',
      })) as { success: boolean; cost: number };
      const usingIdxTableRes = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM "tbl using covering index"',
      })) as { success: boolean; cost: number };
      const usingIdxWithSuffixRes = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM "tbl using covering index x"',
      })) as { success: boolean; cost: number };
      const usingIdxAliasRes = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM items AS "using index foo"',
      })) as { success: boolean; cost: number };
      const queryPlanAliasRes = (await tools.get("sqlite_query_plan")?.({
        sql: 'SELECT * FROM items AS "using index foo"',
      })) as {
        success: boolean;
        analysis: { fullScans: string[]; indexScans: string[] };
        plan: { scanType?: string; table?: string }[];
      };
      expect(constTableRes.success).toBe(true);
      expect(constTableRes.cost).toBeGreaterThanOrEqual(1000);
      expect(usingIdxTableRes.success).toBe(true);
      expect(usingIdxTableRes.cost).toBeGreaterThanOrEqual(1000);
      expect(usingIdxWithSuffixRes.success).toBe(true);
      expect(usingIdxWithSuffixRes.cost).toBe(1000);
      expect(usingIdxAliasRes.success).toBe(true);
      expect(usingIdxAliasRes.cost).toBe(1000);
      expect(queryPlanAliasRes.success).toBe(true);
      expect(queryPlanAliasRes.analysis.fullScans).toEqual(["items"]);
      expect(queryPlanAliasRes.analysis.indexScans).toEqual([]);
      expect(queryPlanAliasRes.plan[0]?.scanType).toBe("full_scan");
      expect(queryPlanAliasRes.plan[0]?.table).toBe("items");

      // 6. Out-of-range 64-bit BigInt parameter -> VALIDATION_ERROR (and Direct rejects BigInt; Code Mode supports valid BigInt)
      const directBigIntErr = (await tools.get("sqlite_explain_query")?.({
        query: "SELECT * FROM items WHERE id = ?",
        parameters: [1n],
      })) as { success: boolean; code: string; category: string };
      expect(directBigIntErr.success).toBe(false);
      expect(directBigIntErr.code).toBe("VALIDATION_ERROR");
      expect(directBigIntErr.category).toBe("validation");

      const bigIntErr = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "SELECT * FROM items WHERE id = ?",
        parameters: [9223372036854775808n],
      })) as { success: boolean; code: string; category: string };
      expect(bigIntErr.success).toBe(false);
      expect(bigIntErr.code).toBe("VALIDATION_ERROR");
      expect(bigIntErr.category).toBe("validation");

      const cmValidBigInt = (await codeModeTools.get("sqlite_explain_query")?.({
        query: "SELECT * FROM items WHERE id = ?",
        parameters: [9223372036854775807n],
      })) as { success: boolean };
      expect(cmValidBigInt.success).toBe(true);

      // 7. String literals/comments containing 'FROM constant row' should remain cost 1
      const litConstRes = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT 'FROM constant row'",
      })) as { success: boolean; cost: number };
      const commentConstRes = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT 1 -- FROM constant row",
      })) as { success: boolean; cost: number };
      expect(litConstRes.success).toBe(true);
      expect(litConstRes.cost).toBe(1);
      expect(commentConstRes.success).toBe(true);
      expect(commentConstRes.cost).toBe(1);

      // 8. Surrogate-safe 1000-char query truncation and Code Mode JSON-string parameters
      const emojiQuery =
        "SELECT '" + "a".repeat(991) + "🚀' FROM items WHERE id = ?";
      const directEmojiExplain = (await tools.get("sqlite_explain_query")?.({
        query: emojiQuery,
        parameters: [1],
      })) as { success: boolean; query: string };
      const directJsonStrErr = (await tools.get("sqlite_explain_query")?.({
        query: emojiQuery,
        parameters: "[1]",
      })) as { success: boolean; code: string };
      const emojiExplain = (await codeModeTools.get("sqlite_explain_query")?.({
        query: emojiQuery,
        parameters: "[1]",
      })) as { success: boolean; query: string };
      const emojiCost = (await codeModeTools.get("sqlite_query_cost")?.({
        query: emojiQuery.replace("?", ":id"),
        params: '{"id": 1}',
      })) as { success: boolean; query: string };
      expect(directEmojiExplain.success).toBe(true);
      expect(directEmojiExplain.query).toBe(
        "SELECT '" + "a".repeat(991) + "...",
      );
      expect(directJsonStrErr.success).toBe(false);
      expect(directJsonStrErr.code).toBe("VALIDATION_ERROR");
      expect(emojiExplain.success).toBe(true);
      expect(emojiExplain.query).toBe(
        "SELECT '" + "a".repeat(991) + "...",
      );
      expect(emojiCost.success).toBe(true);
      expect(emojiCost.query).toBe("SELECT '" + "a".repeat(991) + "...");

      // 9. Code Mode positional parameter disambiguation with comment-like string literals and quoted identifiers
      const api = createSqliteApi(adapter.getToolDefinitions());
      const explainFn = api.performance["explainQuery"] as (
        ...args: unknown[]
      ) => Promise<{ success: boolean }>;
      const costFn = api.performance["queryCost"] as (
        ...args: unknown[]
      ) => Promise<{ success: boolean; cost: number }>;

      const cmQuotedIdent = await explainFn('SELECT 1 AS ":params" FROM items WHERE id = ?', { params: [1] });
      const cmDashLiteral = await costFn("SELECT '--' AS c FROM items WHERE id = :params", { params: 1 });
      const cmBlockLiteral = await costFn("SELECT '/*' AS a FROM items WHERE id = :values AND category = '*/'", { values: 1 });
      const cmJsonOpts = await explainFn("SELECT * FROM items WHERE id = ?", { params: "[1]" });
      const cmVariadicExplain = await explainFn("SELECT * FROM items WHERE category = ? AND val > ?", "A", 10);
      const cmVariadicCost = await costFn("SELECT * FROM items WHERE id = ?", 1);
      const cmAliasQ = await explainFn({ q: "SELECT 1" });
      const cmAliasSqlQuery = await costFn({ sqlQuery: "SELECT 1" });
      const cmAliasSqlQuerySnake = await explainFn({ sql_query: "SELECT 1" });
      const cmNullBind = await explainFn("SELECT * FROM items WHERE category IS ?", null);
      const cmNullNoPlaceholder = await explainFn("SELECT * FROM items WHERE id = 1", null);
      const cmBracketStr = await explainFn("SELECT * FROM items WHERE category = ?", "[tag]");
      const cmJsonObjStrForQMark = await costFn("SELECT * FROM items WHERE category = ?", '{"role":"admin"}');
      const cmVariadicBracketStr = await explainFn("SELECT * FROM items WHERE category = ? AND val > ?", "[1]", 10);
      const cmJsonArrScalarFor1QMark = await explainFn("SELECT json_extract(?, '$[0]')", "[10, 20]");
      const cmMapSingleArg = await explainFn(new Map<string, unknown>([["query", "SELECT 1"]]));
      const cmEmptyFirstWithOpts = await explainFn("", { query: "SELECT 1" });
      const cmOptsFirstStrSecond = await costFn({ parameters: [1] }, "SELECT * FROM items WHERE id = ?");
      const cmNullFirstStrSecond = await costFn(null, "SELECT * FROM items WHERE id = 1");
      const directQuotedEmptyErr = (await tools.get("sqlite_explain_query")?.({
        query: '""', sql: "SELECT * FROM items WHERE id = ?", parameters: [], params: [1],
      })) as { success: boolean; code: string };
      const directEmptyObjParamsErr = (await tools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM items WHERE id = :id", parameters: {}, params: { id: 1 },
      })) as { success: boolean; code: string };
      const quotedEmptyWithSql = (await codeModeTools.get("sqlite_explain_query")?.({
        query: '""', sql: "SELECT * FROM items WHERE id = ?", parameters: [], params: [1],
      })) as { success: boolean };
      const emptyObjParamsWithAlias = (await codeModeTools.get("sqlite_query_cost")?.({
        query: "SELECT * FROM items WHERE id = :id", parameters: {}, params: { id: 1 },
      })) as { success: boolean; cost: number };
      const valuesAliasCost = (await tools.get("sqlite_query_cost")?.({
        query: 'SELECT * FROM items AS "3-row values clause"',
      })) as { success: boolean; cost: number };
      const subqAliasPlan = (await tools.get("sqlite_query_plan")?.({
        sql: 'SELECT * FROM items AS "subquery 1"',
      })) as { success: boolean; analysis: { fullScans: string[] }; plan: { table?: string }[] };
      expect(directQuotedEmptyErr.success).toBe(false);
      expect(directQuotedEmptyErr.code).toBe("VALIDATION_ERROR");
      expect(directEmptyObjParamsErr.success).toBe(false);
      expect(directEmptyObjParamsErr.code).toBe("PARAMETER_MISMATCH");
      expect(cmQuotedIdent.success).toBe(true);
      expect(cmDashLiteral.success).toBe(true);
      expect(cmDashLiteral.cost).toBe(1);
      expect(cmBlockLiteral.success).toBe(true);
      expect(cmBlockLiteral.cost).toBe(1);
      expect(cmJsonOpts.success).toBe(true);
      expect(cmVariadicExplain.success).toBe(true);
      expect(cmVariadicCost.success).toBe(true);
      expect(cmVariadicCost.cost).toBe(1);
      expect(cmAliasQ.success).toBe(true);
      expect(cmAliasSqlQuery.success).toBe(true);
      expect(cmAliasSqlQuerySnake.success).toBe(true);
      expect(cmNullBind.success).toBe(true);
      expect(cmNullNoPlaceholder.success).toBe(true);
      expect(cmBracketStr.success).toBe(true);
      expect(cmJsonObjStrForQMark.success).toBe(true);
      expect(cmVariadicBracketStr.success).toBe(true);
      expect(cmJsonArrScalarFor1QMark.success).toBe(true);
      expect(cmMapSingleArg.success).toBe(true);
      expect(cmEmptyFirstWithOpts.success).toBe(true);
      expect(cmOptsFirstStrSecond.success).toBe(true);
      expect(cmOptsFirstStrSecond.cost).toBe(1);
      expect(cmNullFirstStrSecond.success).toBe(true);
      expect(cmNullFirstStrSecond.cost).toBe(1);
      expect(quotedEmptyWithSql.success).toBe(true);
      expect(emptyObjParamsWithAlias.success).toBe(true);
      expect(emptyObjParamsWithAlias.cost).toBe(1);
      expect(valuesAliasCost.success).toBe(true);
      expect(valuesAliasCost.cost).toBe(1000);
      expect(subqAliasPlan.success).toBe(true);
      expect(subqAliasPlan.analysis.fullScans).toEqual(["items"]);
      expect(subqAliasPlan.plan[0]?.table).toBe("items");
    });
  });
});
