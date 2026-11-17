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

    it("should support 4-arg positional count with valueColumn, dotted table.column splitting, and reject unsafe positional WHERE clauses", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsGroupBy: (...args: unknown[]) => Promise<{
            success: boolean;
            statistic?: string;
            results?: Record<string, unknown>[];
            code?: string;
          }>;
        };
      };

      await adapter.executeWriteQuery(
        "CREATE TABLE gb_nulls (grp TEXT, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO gb_nulls VALUES ('A', 10), ('A', NULL), ('B', NULL)",
      );

      // 4-arg positional (table, valueColumn, groupByColumn, "count") should count non-null valueColumn
      const pos4Count = await sqlite.stats.statsGroupBy(
        "gb_nulls",
        "val",
        "grp",
        "count",
      );
      expect(pos4Count.success).toBe(true);
      expect(pos4Count.results).toEqual([
        { grp: "B", _mcp_stat_value: 0 },
        { grp: "A", _mcp_stat_value: 1 },
      ]);

      // Dotted table.column in table parameter with stat: "sum"
      const dottedSum = await sqlite.stats.statsGroupBy({
        table: "sales.amount",
        groupBy: "category",
        stat: "sum",
      });
      expect(dottedSum.success).toBe(true);
      expect(dottedSum.results).toEqual([
        { category: "Gadgets", _mcp_stat_value: 450 },
        { category: "Electronics", _mcp_stat_value: 350 },
      ]);

      // 1-arg dotted table.groupByColumn for default count
      const dottedGroupCount = await sqlite.stats.statsGroupBy("sales.category");
      expect(dottedGroupCount.success).toBe(true);
      expect(dottedGroupCount.results).toEqual([
        { category: "Gadgets", _mcp_stat_value: 2 },
        { category: "Electronics", _mcp_stat_value: 3 },
      ]);

      // Unsafe positional WHERE clause should return UNSAFE_WHERE_CLAUSE
      const unsafeWhere = await sqlite.stats.statsGroupBy(
        "sales",
        "category",
        "1=1; DROP TABLE sales",
      );
      expect(unsafeWhere.success).toBe(false);
      expect(unsafeWhere.code).toBe("UNSAFE_WHERE_CLAUSE");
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

      const cmTopNDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_stats_top_n");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true };

      const qualRes = (await cmTopNDef?.handler(
        {
          table: "dot.topn",
          column: "dot.topn.my.col",
          selectColumns: "dot.topn.id, dot.topn.my.col",
          where: [{ column: "dot.topn.id", operator: ">", value: 0 }],
        },
        cmCtx as never,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(qualRes.success).toBe(true);
      expect(qualRes.rows).toEqual([
        { id: 2, "my.col": 30.5 },
        { id: 1, "my.col": 10.5 },
      ]);

      // Direct MCP preserves literal array selectColumns while rejecting CSV strings
      const directQualRes = (await tools.get("sqlite_stats_top_n")?.({
        table: "dot.topn",
        column: "dot.topn.my.col",
        selectColumns: ["dot.topn.id", "dot.topn.my.col"],
        where: [{ column: "dot.topn.id", operator: ">", value: 0 }],
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(directQualRes.success).toBe(true);
      expect(directQualRes.rows).toEqual([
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
      const prefRes = (await cmTopNDef?.handler(
        {
          table: "pref_topn",
          column: "pref_topn.val",
          selectColumns: '["id", "pref_topn.val"]',
          conditions: "id >= 1",
        },
        cmCtx as never,
      )) as {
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

    it("should support returnColumns/cols/fields/maxResults/sortOrder/dir aliases, implicit rowid on long-content-only tables, and Code Mode positional condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsTopN: (...args: unknown[]) => Promise<{
            success: boolean;
            count: number;
            rows: Record<string, unknown>[];
            hint?: string;
          }>;
          topN: (...args: unknown[]) => Promise<{
            success: boolean;
            count: number;
            rows: Record<string, unknown>[];
          }>;
        };
      };

      // Implicit rowid on table where all physical columns are long-content
      await adapter.executeWriteQuery(
        "CREATE TABLE only_long_topn (description TEXT, content TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO only_long_topn VALUES ('d1', 'c1'), ('d2', 'c2')",
      );
      const rowidLongRes = await sqlite.stats.statsTopN(
        "only_long_topn",
        "rowid",
        5,
      );
      expect(rowidLongRes.success).toBe(true);
      expect(rowidLongRes.rows).toEqual([{ rowid: 2 }, { rowid: 1 }]);
      expect(rowidLongRes.hint).toContain("description");

      // Aliases (tbl, field, maxResults, sortOrder, returnColumns) + 3-part schema.table.column
      const aliasRes = await sqlite.stats.statsTopN({
        tbl: "main.sales",
        field: "main.sales.amount",
        maxResults: 2,
        sortOrder: "asc",
        returnColumns: ["main.sales.id", "sales.amount"],
      });
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.rows).toEqual([
        { id: 4, amount: 50 },
        { id: 1, amount: 100 },
      ]);

      // Positional CSV selectColumns and condition maps with keys like type/value/mode/data/format
      await adapter.executeWriteQuery(
        "CREATE TABLE topn_cond (id INTEGER PRIMARY KEY, score REAL, type TEXT, value INTEGER, mode TEXT, format TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO topn_cond VALUES
          (1, 100, 'vip', 10, 'fast', 'json'),
          (2, 200, 'regular', 20, 'slow', 'xml'),
          (3, 300, 'vip', 10, 'fast', 'json')`,
      );

      const condTypeRes = await sqlite.stats.statsTopN(
        "topn_cond",
        "score",
        5,
        "desc",
        "id, score",
        { type: "vip", value: 10, mode: "fast", format: "json" },
      );
      expect(condTypeRes.success).toBe(true);
      expect(condTypeRes.count).toBe(2);
      expect(condTypeRes.rows).toEqual([
        { id: 3, score: 300 },
        { id: 1, score: 100 },
      ]);

      const shortCondRes = await sqlite.stats.topN(
        "topn_cond",
        "score",
        { type: "vip" },
      );
      expect(shortCondRes.success).toBe(true);
      expect(shortCondRes.count).toBe(2);

      // Schema-first 2-arg, 3-arg options, swapped (table, schema), and blank aliases
      const schema2Arg = await sqlite.stats.statsTopN("main", {
        table: "sales",
        column: "amount",
        n: 2,
      });
      expect(schema2Arg.success).toBe(true);
      expect(schema2Arg.count).toBe(2);

      const schema3Arg = await sqlite.stats.statsTopN("main", "sales", {
        column: "amount",
        n: 2,
      });
      expect(schema3Arg.success).toBe(true);
      expect(schema3Arg.count).toBe(2);

      const swappedPos = await sqlite.stats.statsTopN(
        "sales",
        "main",
        "amount",
        2,
        ["id", "amount"],
      );
      expect(swappedPos.success).toBe(true);
      expect(swappedPos.count).toBe(2);

      const swappedDotBlank = await sqlite.stats.statsTopN({
        table: "sales.main",
        tableName: "",
        column: "amount",
        columnName: "",
        n: 2,
      });
      expect(swappedDotBlank.success).toBe(true);
      expect(swappedDotBlank.count).toBe(2);

      // Dotted table.column 1-arg, 2-arg, multi-arg, schema+dotted, and object derivation
      const dot1Arg = await sqlite.stats.statsTopN("sales.amount");
      expect(dot1Arg.success).toBe(true);
      expect(dot1Arg.count).toBe(5);

      const dot2Arg = await sqlite.stats.statsTopN("sales.amount", 2);
      expect(dot2Arg.success).toBe(true);
      expect(dot2Arg.count).toBe(2);

      const dotMultiArg = await sqlite.stats.statsTopN(
        "main.sales.amount",
        2,
        "asc",
        "id, amount",
      );
      expect(dotMultiArg.success).toBe(true);
      expect(dotMultiArg.rows).toEqual([
        { id: 4, amount: 50 },
        { id: 1, amount: 100 },
      ]);

      const schemaDotArg = await sqlite.stats.statsTopN(
        "main",
        "sales.amount",
        2,
      );
      expect(schemaDotArg.success).toBe(true);
      expect(schemaDotArg.count).toBe(2);

      const dotObjTableOnly = await sqlite.stats.statsTopN({
        table: "sales.amount",
        n: 2,
      });
      expect(dotObjTableOnly.success).toBe(true);
      expect(dotObjTableOnly.count).toBe(2);

      const dotObjColOnly = await sqlite.stats.statsTopN({
        column: "sales.amount",
        n: 2,
      });
      expect(dotObjColOnly.success).toBe(true);
      expect(dotObjColOnly.count).toBe(2);

      // Single selectColumns before orderDirection and column named "desc"
      const singleSelectBeforeOrder = await sqlite.stats.statsTopN(
        "sales",
        "amount",
        2,
        "id",
        "asc",
      );
      expect(singleSelectBeforeOrder.success).toBe(true);
      expect(singleSelectBeforeOrder.rows).toEqual([{ id: 4 }, { id: 1 }]);

      await adapter.executeWriteQuery(
        'CREATE TABLE topn_desc_col (id INTEGER PRIMARY KEY, "desc" INTEGER, msg TEXT)',
      );
      const longEmoji = "a".repeat(255) + "🚀" + "z".repeat(20);
      await adapter.executeWriteQuery(
        "INSERT INTO topn_desc_col VALUES (1, 10, ?), (2, 20, 'short')",
        [longEmoji],
      );
      const descColSchemaFirst = await sqlite.stats.statsTopN(
        "main",
        "topn_desc_col",
        "desc",
        2,
      );
      expect(descColSchemaFirst.success).toBe(true);
      expect(descColSchemaFirst.count).toBe(2);
      const msgVal = (descColSchemaFirst.rows[1] as { msg: string }).msg;
      // High surrogate at index 255 must not be split into a lone surrogate
      expect(msgVal.charCodeAt(254)).toBe(97);
      expect(msgVal.slice(255)).toBe("... (truncated)");

      const descColSwapped = await sqlite.stats.statsTopN(
        "topn_desc_col",
        "main",
        "desc",
        2,
      );
      expect(descColSwapped.success).toBe(true);
      expect(descColSwapped.count).toBe(2);

      // Dotted table with column named "desc", outer-quoted 2-part, and nested condition operator map
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.topn_desc" (id INTEGER PRIMARY KEY, "desc" INTEGER)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.topn_desc" VALUES (1, 10), (2, 20)',
      );
      const dotDesc2Arg = await sqlite.stats.statsTopN(
        "dot.topn_desc",
        "desc",
      );
      expect(dotDesc2Arg.success).toBe(true);
      expect(dotDesc2Arg.rows[0]?.["desc"]).toBe(20);

      const dotDescMultiArg = await sqlite.stats.statsTopN(
        "dot.topn_desc",
        "desc",
        2,
        "asc",
        ["id", "desc"],
      );
      expect(dotDescMultiArg.success).toBe(true);
      expect(dotDescMultiArg.rows[0]?.["desc"]).toBe(10);

      const outerQuotedTopN = await sqlite.stats.statsTopN(
        '"sales.amount"',
        2,
        { amount: { operator: ">", value: 100 } },
      );
      expect(outerQuotedTopN.success).toBe(true);
      expect(outerQuotedTopN.count).toBe(2);

      // Conflicting explicit schema with main.sales should fail with TABLE_NOT_FOUND
      const conflictSchema = (await sqlite.stats.statsTopN({
        table: "main.sales",
        schema: "nonexistent_schema",
        column: "amount",
      })) as { success: boolean; code?: string };
      expect(conflictSchema.success).toBe(false);
      expect(conflictSchema.code).toBe("TABLE_NOT_FOUND");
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

    it("should support tbl/field/maxResults/maxRows aliases, 3-part schema.table.column, and Code Mode positional condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsDistinct: (...args: unknown[]) => Promise<{
            success: boolean;
            distinctCount: number;
            values: unknown[];
          }>;
          distinct: (...args: unknown[]) => Promise<{
            success: boolean;
            distinctCount: number;
            values: unknown[];
          }>;
        };
      };

      const aliasRes = await sqlite.stats.statsDistinct({
        tbl: "main.sales",
        field: "main.sales.category",
        maxResults: 1,
      });
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.distinctCount).toBe(2);
      expect(aliasRes.values).toEqual(["Electronics"]);

      await adapter.executeWriteQuery(
        "CREATE TABLE dist_cond (score REAL, type TEXT, value INTEGER, mode TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO dist_cond VALUES
          (100, 'vip', 10, 'fast'),
          (200, 'regular', 20, 'slow'),
          (300, 'vip', 10, 'fast')`,
      );

      const condWithLimit = await sqlite.stats.statsDistinct(
        "dist_cond",
        "score",
        10,
        { type: "vip", value: 10, mode: "fast" },
      );
      expect(condWithLimit.success).toBe(true);
      expect(condWithLimit.distinctCount).toBe(2);
      expect(condWithLimit.values).toEqual([100, 300]);

      const condNoLimit = await sqlite.stats.distinct(
        "dist_cond",
        "score",
        { type: "vip" },
      );
      expect(condNoLimit.success).toBe(true);
      expect(condNoLimit.distinctCount).toBe(2);
      expect(condNoLimit.values).toEqual([100, 300]);

      // Schema-first 2-arg, 3-arg options, swapped (table, schema), and blank aliases
      const schema2Arg = await sqlite.stats.statsDistinct("main", {
        table: "sales",
        column: "category",
        limit: 2,
      });
      expect(schema2Arg.success).toBe(true);
      expect(schema2Arg.distinctCount).toBe(2);

      const schema3Arg = await sqlite.stats.statsDistinct("main", "sales", {
        column: "category",
        limit: 2,
      });
      expect(schema3Arg.success).toBe(true);
      expect(schema3Arg.distinctCount).toBe(2);

      const swappedPos = await sqlite.stats.statsDistinct(
        "sales",
        "main",
        "category",
        2,
      );
      expect(swappedPos.success).toBe(true);
      expect(swappedPos.distinctCount).toBe(2);

      const swappedDotBlank = await sqlite.stats.statsDistinct({
        table: "sales.main",
        tableName: "",
        column: "category",
        columnName: "",
        limit: 2,
      });
      expect(swappedDotBlank.success).toBe(true);
      expect(swappedDotBlank.distinctCount).toBe(2);

      // Dotted table.column 1-arg, 2-arg, multi-arg, schema+dotted, and object derivation
      const dot1Arg = await sqlite.stats.statsDistinct("sales.category");
      expect(dot1Arg.success).toBe(true);
      expect(dot1Arg.distinctCount).toBe(2);

      const dot2Arg = await sqlite.stats.statsDistinct("sales.category", 1);
      expect(dot2Arg.success).toBe(true);
      expect(dot2Arg.values).toHaveLength(1);

      const dotMultiArg = await sqlite.stats.statsDistinct(
        "main.sales.category",
        2,
        "amount > 100",
      );
      expect(dotMultiArg.success).toBe(true);
      expect(dotMultiArg.distinctCount).toBe(2);

      const schemaDotArg = await sqlite.stats.statsDistinct(
        "main",
        "sales.category",
        2,
      );
      expect(schemaDotArg.success).toBe(true);
      expect(schemaDotArg.distinctCount).toBe(2);

      const dotObjTableOnly = await sqlite.stats.statsDistinct({
        table: "sales.category",
        limit: 1,
      });
      expect(dotObjTableOnly.success).toBe(true);
      expect(dotObjTableOnly.values).toHaveLength(1);

      const dotObjColOnly = await sqlite.stats.statsDistinct({
        column: "sales.category",
        limit: 1,
      });
      expect(dotObjColOnly.success).toBe(true);
      expect(dotObjColOnly.values).toHaveLength(1);

      // Surrogate-safe 256-char truncation in statsDistinct
      await adapter.executeWriteQuery(
        "CREATE TABLE dist_surrogate (txt TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO dist_surrogate VALUES (?)",
        ["a".repeat(255) + "🚀" + "z".repeat(20)],
      );
      const surrRes = await sqlite.stats.statsDistinct("dist_surrogate.txt");
      expect(surrRes.success).toBe(true);
      expect(surrRes.values).toEqual(["a".repeat(255) + "... (truncated)"]);

      const outerQuotedDist = await sqlite.stats.statsDistinct(
        '"sales.category"',
        5,
        { amount: { operator: ">", value: 200 } },
      );
      expect(outerQuotedDist.success).toBe(true);
      expect(outerQuotedDist.distinctCount).toBe(1);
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

    it("should support tbl/field/maxResults/maxRows aliases, 3-part schema.table.column, and Code Mode positional condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsFrequency: (...args: unknown[]) => Promise<{
            success: boolean;
            distinctValues: number;
            distribution: { value: unknown; frequency: number }[];
          }>;
          frequency: (...args: unknown[]) => Promise<{
            success: boolean;
            distinctValues: number;
            distribution: { value: unknown; frequency: number }[];
          }>;
        };
      };

      const aliasRes = await sqlite.stats.statsFrequency({
        tbl: "main.sales",
        field: "main.sales.category",
        maxResults: 1,
      });
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.distinctValues).toBe(2);
      expect(aliasRes.distribution).toEqual([
        { value: "Electronics", frequency: 3 },
      ]);

      await adapter.executeWriteQuery(
        "CREATE TABLE freq_cond (status TEXT, type TEXT, value INTEGER, mode TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO freq_cond VALUES
          ('paid', 'vip', 10, 'fast'),
          ('paid', 'vip', 10, 'fast'),
          ('pending', 'vip', 10, 'fast'),
          ('cancelled', 'regular', 20, 'slow')`,
      );

      const condWithLimit = await sqlite.stats.statsFrequency(
        "freq_cond",
        "status",
        1,
        { type: "vip", value: 10, mode: "fast" },
      );
      expect(condWithLimit.success).toBe(true);
      expect(condWithLimit.distinctValues).toBe(2);
      expect(condWithLimit.distribution).toEqual([
        { value: "paid", frequency: 2 },
      ]);

      const condSwapped = await sqlite.stats.frequency(
        "freq_cond",
        "status",
        { type: "vip" },
        5,
      );
      expect(condSwapped.success).toBe(true);
      expect(condSwapped.distinctValues).toBe(2);
      expect(condSwapped.distribution).toHaveLength(2);

      // Schema-first positional arguments and null optional fields
      const schemaFirstRes = await sqlite.stats.statsFrequency(
        "main",
        "sales",
        "category",
        1,
      );
      expect(schemaFirstRes.success).toBe(true);
      expect(schemaFirstRes.distinctValues).toBe(2);
      expect(schemaFirstRes.distribution).toEqual([
        { value: "Electronics", frequency: 3 },
      ]);

      const nullOptRes = await sqlite.stats.statsFrequency({
        table: "sales",
        tableName: null,
        column: "category",
        columnName: null,
        limit: null,
        whereClause: null,
      });
      expect(nullOptRes.success).toBe(true);
      expect(nullOptRes.distinctValues).toBe(2);

      const sqliPosRes = (await sqlite.stats.statsFrequency(
        "sales",
        "category",
        "1=1; DROP TABLE sales",
      )) as { success: boolean; code?: string };
      expect(sqliPosRes.success).toBe(false);
      expect(sqliPosRes.code).toBe("UNSAFE_WHERE_CLAUSE");
    });
  });

  describe("sqlite_stats_summary", () => {
    it("should support tbl/field/returnColumns/selectColumn aliases, quoted CSV columns, untyped view expression columns, and Code Mode positional condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsSummary: (...args: unknown[]) => Promise<{
            success: boolean;
            table: string;
            summaries: {
              column: string;
              count?: number;
              avg?: number | null;
              min?: number | null;
              max?: number | null;
              error?: string;
            }[];
          }>;
          summary: (...args: unknown[]) => Promise<{
            success: boolean;
            table: string;
            summaries: {
              column: string;
              count?: number;
              avg?: number | null;
              min?: number | null;
              max?: number | null;
              error?: string;
            }[];
          }>;
        };
      };

      const aliasRes = await sqlite.stats.statsSummary({
        tbl: "main.sales",
        returnColumns: ["main.sales.amount"],
      });
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.summaries).toEqual([
        { column: "amount", count: 5, avg: 160, min: 50, max: 300 },
      ]);

      // Quoted CSV columns with dotted column name
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.sum" ("id" INTEGER PRIMARY KEY, "my.col" REAL, "type" TEXT, "value" INTEGER, "mode" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.sum" VALUES
          (1, 10.5, 'vip', 10, 'fast'),
          (2, 20.5, 'vip', 10, 'fast'),
          (3, 100.0, 'regular', 20, 'slow')`,
      );

      const quotedCsvRes = await sqlite.stats.statsSummary({
        table: "dot.sum",
        selectColumn: '"my.col", id',
      });
      expect(quotedCsvRes.success).toBe(true);
      expect(quotedCsvRes.summaries.map((s) => s.column)).toEqual([
        "my.col",
        "id",
      ]);

      // Positional condition map with type/value/mode keys
      const posCondRes = await sqlite.stats.statsSummary(
        "dot.sum",
        ["my.col"],
        { type: "vip", value: 10, mode: "fast" },
      );
      expect(posCondRes.success).toBe(true);
      expect(posCondRes.summaries).toEqual([
        { column: "my.col", count: 2, avg: 15.5, min: 10.5, max: 20.5 },
      ]);

      const posCond2ArgRes = await sqlite.stats.summary(
        "dot.sum",
        { type: "vip" },
      );
      expect(posCond2ArgRes.success).toBe(true);
      const myColSummary = posCond2ArgRes.summaries.find(
        (s) => s.column === "my.col",
      );
      expect(myColSummary?.count).toBe(2);

      // View with untyped text expression column and numeric expression column
      await adapter.executeWriteQuery(
        "CREATE VIEW v_sum_expr AS SELECT id, UPPER(product) AS uprod, amount * 2 AS double_amount FROM sales",
      );
      const viewAutoRes = await sqlite.stats.statsSummary("v_sum_expr");
      expect(viewAutoRes.success).toBe(true);
      expect(viewAutoRes.summaries.map((s) => s.column)).toEqual([
        "id",
        "double_amount",
      ]);

      const viewExplicitRes = await sqlite.stats.statsSummary("v_sum_expr", [
        "uprod",
        "double_amount",
      ]);
      expect(viewExplicitRes.success).toBe(true);
      expect(viewExplicitRes.summaries).toEqual([
        { column: "uprod", error: "Not numeric" },
        { column: "double_amount", count: 5, avg: 320, min: 100, max: 600 },
      ]);

      // Schema-first positional arguments, trailing schema option, and null optional fields
      const schemaFirstSummary = await sqlite.stats.statsSummary(
        "main",
        "sales",
        ["amount"],
      );
      expect(schemaFirstSummary.success).toBe(true);
      expect(schemaFirstSummary.summaries).toEqual([
        { column: "amount", count: 5, avg: 160, min: 50, max: 300 },
      ]);

      const trailingSchemaOpt = await sqlite.stats.statsSummary(
        "sales",
        ["amount"],
        { schema: "main" },
      );
      expect(trailingSchemaOpt.success).toBe(true);
      expect(trailingSchemaOpt.summaries).toEqual([
        { column: "amount", count: 5, avg: 160, min: 50, max: 300 },
      ]);

      const nullSummaryOpt = await sqlite.stats.statsSummary({
        table: "sales",
        tableName: null,
        columns: null,
        whereClause: null,
      });
      expect(nullSummaryOpt.success).toBe(true);
      expect(nullSummaryOpt.summaries.length).toBeGreaterThanOrEqual(2);

      const sqliSummaryPos = (await sqlite.stats.statsSummary(
        "sales",
        "1=1; DROP TABLE sales",
        ["amount"],
      )) as { success: boolean; code?: string };
      expect(sqliSummaryPos.success).toBe(false);
      expect(sqliSummaryPos.code).toBe("UNSAFE_WHERE_CLAUSE");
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

    it("should support dotted table.column references, reject invalid 3rd-arg bucket strings with VALIDATION_ERROR, and reject unsafe positional WHERE clauses", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsHistogram: (...args: unknown[]) => Promise<{
            success: boolean;
            column?: string;
            buckets?: { bucket: number; min: number; max: number; count: number }[];
            code?: string;
          }>;
        };
      };

      const dotted1Arg = await sqlite.stats.statsHistogram("sales.amount");
      expect(dotted1Arg.success).toBe(true);
      expect(dotted1Arg.buckets).toHaveLength(10);

      const dotted2Arg = await sqlite.stats.statsHistogram("sales.amount", 4);
      expect(dotted2Arg.success).toBe(true);
      expect(dotted2Arg.buckets).toHaveLength(4);

      const dottedObj = await sqlite.stats.statsHistogram({
        table: "sales.amount",
        buckets: 3,
      });
      expect(dottedObj.success).toBe(true);
      expect(dottedObj.buckets).toHaveLength(3);

      const invalidBuckets = await sqlite.stats.statsHistogram(
        "sales",
        "amount",
        "invalid_buckets",
      );
      expect(invalidBuckets.success).toBe(false);
      expect(invalidBuckets.code).toBe("VALIDATION_ERROR");

      const unsafeWhere = await sqlite.stats.statsHistogram(
        "sales",
        "amount",
        "1=1; DROP TABLE sales",
      );
      expect(unsafeWhere.success).toBe(false);
      expect(unsafeWhere.code).toBe("UNSAFE_WHERE_CLAUSE");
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

    it("should coerce TypedArray and bracketed CSV percentiles, support pct/q/quantiles aliases, and disambiguate Code Mode positional args", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsPercentile: (...args: unknown[]) => Promise<{
            success: boolean;
            count: number;
            percentiles: { percentile: number; value: number }[];
          }>;
          percentile: (...args: unknown[]) => Promise<{
            success: boolean;
            count: number;
            percentiles: { percentile: number; value: number }[];
          }>;
        };
      };

      const typedRes = await sqlite.stats.statsPercentile({
        table: "sales",
        column: "amount",
        quantiles: new Float64Array([25, 50, 75]),
      });
      expect(typedRes.success).toBe(true);
      expect(typedRes.percentiles).toHaveLength(3);

      const trailingCommaRes = await sqlite.stats.statsPercentile({
        table: "sales",
        column: "amount",
        pcts: "[50, 100,]",
      });
      expect(trailingCommaRes.success).toBe(true);
      expect(trailingCommaRes.percentiles).toEqual([
        { percentile: 50, value: 150 },
        { percentile: 100, value: 300 },
      ]);

      // Variadic numeric percentiles + condition object with key in generic optionKeys
      await adapter.executeWriteQuery(
        "CREATE TABLE pct_cond (type TEXT, val REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO pct_cond VALUES ('vip', 10), ('vip', 20), ('regular', 1000)",
      );
      const variadicRes = await sqlite.stats.percentile(
        "pct_cond",
        "val",
        50,
        100,
        { type: "vip" },
      );
      expect(variadicRes.success).toBe(true);
      expect(variadicRes.count).toBe(2);
      expect(variadicRes.percentiles).toEqual([
        { percentile: 50, value: 10 },
        { percentile: 100, value: 20 },
      ]);

      // Swapped (table, column, conditions, percentiles)
      const swappedRes = await sqlite.stats.statsPercentile(
        "pct_cond",
        "val",
        { type: "vip" },
        [50, 100],
      );
      expect(swappedRes.success).toBe(true);
      expect(swappedRes.count).toBe(2);
      expect(swappedRes.percentiles).toEqual([
        { percentile: 50, value: 10 },
        { percentile: 100, value: 20 },
      ]);

      // 4-arg positional with { type: "vip" } condition map
      const condObjRes = await sqlite.stats.statsPercentile(
        "pct_cond",
        "val",
        [50],
        { type: "vip" },
      );
      expect(condObjRes.success).toBe(true);
      expect(condObjRes.count).toBe(2);
      expect(condObjRes.percentiles).toEqual([{ percentile: 50, value: 10 }]);
    });
  });

  describe("sqlite_stats_correlation", () => {
    it("should preserve 64-bit integer precision above 2^53, parse CSV/JSON columns strings, and disambiguate Code Mode positional condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsCorrelation: (...args: unknown[]) => Promise<{
            success: boolean;
            n: number;
            correlation: number | null;
            code?: string;
          }>;
          corr: (...args: unknown[]) => Promise<{
            success: boolean;
            n: number;
            correlation: number | null;
          }>;
        };
      };

      await adapter.executeWriteQuery(
        "CREATE TABLE corr_big64 (id INTEGER, big INTEGER, type TEXT, mode TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO corr_big64 VALUES
          (1, 9007199254740993, 'vip', 'fast'),
          (2, 9007199254740995, 'vip', 'fast'),
          (3, 9007199254740997, 'vip', 'fast'),
          (4, -9007199254740997, 'regular', 'slow')`,
      );

      // Filter with { type: 'vip' } positional condition map + 64-bit integer precision
      const bigRes = await sqlite.stats.statsCorrelation(
        "corr_big64",
        "id",
        "big",
        { type: "vip" },
      );
      expect(bigRes.success).toBe(true);
      expect(bigRes.n).toBe(3);
      expect(bigRes.correlation).toBe(1);

      // CSV string columns + where object alias
      const csvColsRes = await sqlite.stats.corr({
        table: "corr_big64",
        columns: "id, big",
        where: { mode: "fast" },
      });
      expect(csvColsRes.success).toBe(true);
      expect(csvColsRes.n).toBe(3);
      expect(csvColsRes.correlation).toBe(1);

      // Positional JSON string columns + positional condition map
      const jsonColsRes = await sqlite.stats.corr(
        "corr_big64",
        '["id", "big"]',
        { mode: "fast" },
      );
      expect(jsonColsRes.success).toBe(true);
      expect(jsonColsRes.n).toBe(3);
      expect(jsonColsRes.correlation).toBe(1);

      // Invalid single-element columns array should return VALIDATION_ERROR
      const badColsRes = await sqlite.stats.statsCorrelation({
        table: "corr_big64",
        columns: ["id"],
      });
      expect(badColsRes.success).toBe(false);
      expect(badColsRes.code).toBe("VALIDATION_ERROR");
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

    it("should preserve 64-bit integer precision above 2^53, parse CSV/JSON columns strings, handle constant y columns, and disambiguate Code Mode condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsRegression: (...args: unknown[]) => Promise<{
            success: boolean;
            sampleSize: number;
            coefficients: {
              intercept: number;
              linear?: number;
              quadratic?: number;
            };
            rSquared: number;
            code?: string;
          }>;
          regression: (...args: unknown[]) => Promise<{
            success: boolean;
            sampleSize: number;
            coefficients: {
              intercept: number;
              linear?: number;
              quadratic?: number;
            };
            rSquared: number;
            code?: string;
          }>;
          regress: (...args: unknown[]) => Promise<{
            success: boolean;
            sampleSize: number;
            coefficients: {
              intercept: number;
              linear?: number;
            };
            rSquared: number;
          }>;
        };
      };

      await adapter.executeWriteQuery(
        "CREATE TABLE reg_big64 (x_big INTEGER, y_big INTEGER, x_small REAL, y_const REAL, type TEXT, mode TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO reg_big64 VALUES
          (45035996273704960, 9007199254740992, 1, 0.1, 'vip', 'fast'),
          (45035996273704961, 9007199254740994, 2, 0.1, 'vip', 'fast'),
          (45035996273704962, 9007199254740996, 3, 0.1, 'vip', 'fast'),
          (45035996273704963, 9007199254740998, 4, 0.1, 'vip', 'fast'),
          (-45035996273704963, -9007199254740998, 5, 99.9, 'regular', 'slow')`,
      );

      // 64-bit integer x and y above 2^53 with positional condition map { type: 'vip' }
      const bigXYRes = await sqlite.stats.statsRegression(
        "reg_big64",
        "x_big",
        "y_big",
        1,
        { type: "vip" },
      );
      expect(bigXYRes.success).toBe(true);
      expect(bigXYRes.sampleSize).toBe(4);
      expect(bigXYRes.coefficients.linear).toBeCloseTo(2, 6);
      expect(bigXYRes.rSquared).toBe(1);

      // CSV string columns + tbl alias + positional condition map
      const csvColsRes = await sqlite.stats.regression(
        "reg_big64",
        "x_small, y_big",
        { mode: "fast" },
      );
      expect(csvColsRes.success).toBe(true);
      expect(csvColsRes.sampleSize).toBe(4);
      expect(csvColsRes.coefficients.linear).toBeCloseTo(2, 6);
      expect(csvColsRes.rSquared).toBe(1);

      // JSON string columns + constant float y (0.1 ULP drift avoidance)
      const constYRes = await sqlite.stats.regress({
        tbl: "reg_big64",
        columns: '["x_small", "y_const"]',
        where: { type: "vip" },
      });
      expect(constYRes.success).toBe(true);
      expect(constYRes.sampleSize).toBe(4);
      expect(constYRes.coefficients.linear).toBe(0);
      expect(constYRes.coefficients.intercept).toBeCloseTo(0.1, 10);
      expect(constYRes.rSquared).toBe(1);

      // Invalid single-element columns array should return VALIDATION_ERROR
      const badColsRes = await sqlite.stats.statsRegression({
        table: "reg_big64",
        columns: ["x_small"],
      });
      expect(badColsRes.success).toBe(false);
      expect(badColsRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_stats_outliers", () => {
    it("should handle constant float columns without ULP drift false positives, preserve 64-bit integer precision, and disambiguate Code Mode condition maps", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsOutliers: (...args: unknown[]) => Promise<{
            success: boolean;
            method: string;
            stats: {
              mean?: number;
              stdDev?: number;
              q1?: number;
              q3?: number;
              iqr?: number;
              lowerBound: number;
              upperBound: number;
            };
            outlierCount: number;
            totalRows: number;
            outliers: { value: number; rowid?: number }[];
          }>;
          outliers: (...args: unknown[]) => Promise<{
            success: boolean;
            method: string;
            outlierCount: number;
            totalRows: number;
            outliers: { value: number; rowid?: number }[];
          }>;
        };
      };

      await adapter.executeWriteQuery(
        "CREATE TABLE out_precision (c_float REAL, c_int64 INTEGER, v_int64 INTEGER, type TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO out_precision VALUES
          (0.1, 9007199254740993, 9007199254740993, 'vip'),
          (0.1, 9007199254740993, 9007199254740994, 'vip'),
          (0.1, 9007199254740993, 9007199254740995, 'vip'),
          (0.1, 9007199254740993, 9007199254740996, 'vip'),
          (0.1, 9007199254740993, 9007199254740997, 'vip'),
          (0.1, 9007199254740993, 9007199254741200, 'vip'),
          (999.9, 1, 1, 'regular')`,
      );

      // Constant float column (0.1) in zscore mode with tight threshold 0.1
      const constFloatZ = await sqlite.stats.statsOutliers(
        "out_precision",
        "c_float",
        "zscore",
        0.1,
        50,
        { type: "vip" },
      );
      expect(constFloatZ.success).toBe(true);
      expect(constFloatZ.stats.stdDev).toBe(0);
      expect(constFloatZ.outlierCount).toBe(0);
      expect(constFloatZ.outliers).toEqual([]);

      // Constant 64-bit integer column (9007199254740993) in both iqr and zscore modes
      const constIntIqr = await sqlite.stats.outliers(
        "out_precision",
        "c_int64",
        { type: "vip" },
      );
      expect(constIntIqr.success).toBe(true);
      expect(constIntIqr.totalRows).toBe(6);
      expect(constIntIqr.outlierCount).toBe(0);

      const constIntZ = await sqlite.stats.statsOutliers({
        tbl: "out_precision",
        field: "c_int64",
        method: "zscore",
        maxRows: 10,
        where: { type: "vip" },
      });
      expect(constIntZ.success).toBe(true);
      expect(constIntZ.outlierCount).toBe(0);

      // Non-constant 64-bit integer column with 1 outlier (9007199254741200)
      const varIntIqr = await sqlite.stats.statsOutliers(
        "out_precision",
        "v_int64",
        "iqr",
        1.5,
        10,
        { type: "vip" },
      );
      expect(varIntIqr.success).toBe(true);
      expect(varIntIqr.totalRows).toBe(6);
      expect(varIntIqr.outlierCount).toBe(1);
      expect(varIntIqr.outliers).toHaveLength(1);

      const varIntZ = await sqlite.stats.statsOutliers(
        "out_precision",
        "v_int64",
        "zscore",
        1.5,
        10,
        { type: "vip" },
      );
      expect(varIntZ.success).toBe(true);
      expect(varIntZ.totalRows).toBe(6);
      expect(varIntZ.outlierCount).toBe(1);
    });
  });

  describe("sqlite_stats_summary and sqlite_stats_frequency edge cases", () => {
    it("should preserve 64-bit integers in frequency, normalize -0.0, and support wildcard/dynamic/FTS5 columns in summary", async () => {
      const { createSqliteApi } = await import(
        "../../../src/codemode/api.js"
      );
      const sqlite = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings() as {
        stats: {
          statsSummary: (...args: unknown[]) => Promise<{
            success: boolean;
            table: string;
            summaries: {
              column: string;
              count?: number;
              avg?: number | null;
              min?: number | null;
              max?: number | null;
              error?: string;
            }[];
          }>;
          summary: (...args: unknown[]) => Promise<{
            success: boolean;
            summaries: {
              column: string;
              count?: number;
              avg?: number | null;
              min?: number | null;
              max?: number | null;
              error?: string;
            }[];
          }>;
          statsFrequency: (...args: unknown[]) => Promise<{
            success: boolean;
            column: string;
            distinctValues: number;
            distribution: { value: unknown; frequency: number }[];
          }>;
          freq: (...args: unknown[]) => Promise<{
            success: boolean;
            column: string;
            distinctValues: number;
            distribution: { value: unknown; frequency: number }[];
          }>;
        };
      };

      await adapter.executeWriteQuery(
        "CREATE TABLE freq_edge (id INTEGER PRIMARY KEY, big64 INTEGER, neg_zero REAL, frequency TEXT)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO freq_edge (big64, neg_zero, frequency) VALUES
          (9007199254740992, -0.0, 'alpha'),
          (9007199254740993, -0.0, 'beta'),
          (9007199254740993, -0.0, 'beta'),
          (-9007199254740993, -0.0, 'gamma')`,
      );

      // 1. 64-bit integers outside safe JS integer range preserved as strings in frequency
      const freqBig = await sqlite.stats.statsFrequency("freq_edge", "big64");
      expect(freqBig.success).toBe(true);
      expect(freqBig.distinctValues).toBe(3);
      expect(freqBig.distribution[0]).toEqual({
        value: "9007199254740993",
        frequency: 2,
      });
      const bigValues = freqBig.distribution.map((d) => d.value);
      expect(bigValues).toContain("9007199254740992");
      expect(bigValues).toContain("-9007199254740993");

      // 2. Column literally named 'frequency' does not collide with internal COUNT(*) alias
      const freqColAlias = await sqlite.stats.freq("freq_edge", "frequency");
      expect(freqColAlias.success).toBe(true);
      expect(freqColAlias.distribution[0]).toEqual({
        value: "beta",
        frequency: 2,
      });

      // 3. -0.0 normalized to 0 in both summary and frequency
      const freqNegZero = await sqlite.stats.statsFrequency(
        "freq_edge",
        "neg_zero",
      );
      expect(Object.is(freqNegZero.distribution[0]?.value, -0)).toBe(false);
      expect(freqNegZero.distribution[0]?.value).toBe(0);

      const sumNegZero = await sqlite.stats.statsSummary(
        "freq_edge",
        ["neg_zero"],
      );
      expect(sumNegZero.success).toBe(true);
      expect(Object.is(sumNegZero.summaries[0]?.avg, -0)).toBe(false);
      expect(Object.is(sumNegZero.summaries[0]?.min, -0)).toBe(false);
      expect(Object.is(sumNegZero.summaries[0]?.max, -0)).toBe(false);

      // 4. Wildcard column expansion ('*', 'table.*', 'main.table.*') and schema parameter in statsSummary
      const sumWildcard = await sqlite.stats.statsSummary({
        schema: "main",
        table: "freq_edge",
        columns: ["frequency", "freq_edge.*"],
      });
      expect(sumWildcard.success).toBe(true);
      expect(sumWildcard.summaries.find((s) => s.column === "frequency")?.error).toBe(
        "Not numeric",
      );
      expect(sumWildcard.summaries.some((s) => s.column === "big64")).toBe(
        true,
      );
      expect(sumWildcard.summaries.some((s) => s.column === "neg_zero")).toBe(
        true,
      );

      // 5. View with untyped expression column when WHERE matches 0 rows
      await adapter.executeWriteQuery(
        "CREATE VIEW v_freq_edge AS SELECT id, UPPER(frequency) AS upper_freq, neg_zero * 2.0 AS doubled FROM freq_edge",
      );
      const viewEmptyWhere = await sqlite.stats.summary(
        "v_freq_edge",
        undefined,
        "id > 999999",
      );
      expect(viewEmptyWhere.success).toBe(true);
      expect(
        viewEmptyWhere.summaries.map((s) => s.column),
      ).toEqual(["id", "doubled"]);

      const viewExplicitEmptyWhere = await sqlite.stats.summary(
        "v_freq_edge",
        ["upper_freq", "doubled"],
        "id > 999999",
      );
      expect(viewExplicitEmptyWhere.success).toBe(true);
      expect(viewExplicitEmptyWhere.summaries).toEqual([
        { column: "upper_freq", error: "Not numeric" },
        { column: "doubled", count: 0, avg: null, min: null, max: null },
      ]);

      // 6. Positional schema, swapped (table, schema), (schema, optionsObj), and attached DB calls
      const sumSwappedMain = await sqlite.stats.statsSummary(
        "freq_edge",
        "main",
      );
      expect(sumSwappedMain.success).toBe(true);
      expect(sumSwappedMain.summaries.length).toBeGreaterThanOrEqual(2);

      const sumSwappedMainCols = await sqlite.stats.statsSummary(
        "freq_edge",
        "main",
        ["big64"],
      );
      expect(sumSwappedMainCols.success).toBe(true);
      expect(sumSwappedMainCols.summaries[0]?.column).toBe("big64");

      const sumSchemaOpts = await sqlite.stats.statsSummary("main", {
        table: "freq_edge",
        columns: ["big64"],
      });
      expect(sumSchemaOpts.success).toBe(true);
      expect(sumSchemaOpts.summaries[0]?.column).toBe("big64");

      const sum3ArgOpts = await sqlite.stats.statsSummary(
        "main",
        "freq_edge",
        { columns: ["big64"] },
      );
      expect(sum3ArgOpts.success).toBe(true);
      expect(sum3ArgOpts.summaries[0]?.column).toBe("big64");

      const sumBlankAlias = await sqlite.stats.statsSummary({
        table: "",
        tableName: "freq_edge",
        column: "",
        columns: ["big64"],
      });
      expect(sumBlankAlias.success).toBe(true);
      expect(sumBlankAlias.summaries[0]?.column).toBe("big64");

      await sqlite.admin.attachDatabase({
        filePath: ":memory:",
        alias: "aux_stat5",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_stat5.aux_items (id INTEGER PRIMARY KEY, category TEXT, price REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_stat5.aux_items (category, price) VALUES ('a', 10.5), ('a', 20.5), ('b', 30.0)",
      );

      for (const [idx, call] of [
        () => sqlite.stats.statsSummary("aux_stat5", "aux_items"),
        () => sqlite.stats.statsSummary("aux_items", "aux_stat5"),
        () => sqlite.stats.statsSummary("aux_stat5", "aux_items", ["price"]),
        () => sqlite.stats.statsSummary("aux_items", "aux_stat5", ["price"]),
        () => sqlite.stats.statsSummary("aux_stat5", "aux_items", "price"),
        () =>
          sqlite.stats.statsSummary("aux_stat5", "aux_items", "id", "price"),
        () =>
          sqlite.stats.statsSummary("aux_stat5", {
            table: "aux_items",
            columns: ["price"],
          }),
        () =>
          sqlite.stats.statsSummary("aux_stat5", "aux_items", {
            columns: ["price"],
          }),
        () => sqlite.stats.statsSummary({ table: "aux_items.aux_stat5" }),
      ].entries()) {
        const res = await call();
        expect(res, JSON.stringify({ idx, res })).toMatchObject({
          success: true,
        });
        const priceStat = res.summaries.find(
          (s: { column: string }) => s.column === "price",
        );
        expect(priceStat).toMatchObject({
          column: "price",
          count: 3,
          min: 10.5,
          max: 30,
        });
      }

      for (const call of [
        () =>
          sqlite.stats.statsFrequency("aux_stat5", "aux_items", "category"),
        () =>
          sqlite.stats.statsFrequency("aux_items", "aux_stat5", "category"),
        () =>
          sqlite.stats.statsFrequency("aux_stat5", "category", {
            table: "aux_items",
            limit: 5,
          }),
      ]) {
        const res = await call();
        expect(res.success).toBe(true);
        expect(res.distinctValues).toBe(2);
        expect(res.distribution[0]).toEqual({ value: "a", frequency: 2 });
      }

      // 7. Exact 64-bit integer min/max in statsSummary and dotted table.column forms
      const sumBig = await sqlite.stats.statsSummary("freq_edge.big64");
      expect(sumBig.success).toBe(true);
      expect(sumBig.table).toBe("freq_edge");
      expect(sumBig.summaries).toEqual([
        {
          column: "big64",
          count: 4,
          avg: expect.any(Number),
          min: "-9007199254740993",
          max: "9007199254740993",
        },
      ]);

      for (const call of [
        () => sqlite.stats.statsSummary({ table: "freq_edge.big64" }),
        () => sqlite.stats.statsSummary({ column: "freq_edge.big64" }),
        () => sqlite.stats.statsSummary(["freq_edge.big64"]),
        () => sqlite.stats.statsSummary(new Set(["freq_edge.big64"])),
        () => sqlite.stats.statsSummary(["freq_edge.big64"], "id >= 1"),
        () => sqlite.stats.statsSummary("freq_edge.big64", "neg_zero"),
      ]) {
        const res = await call();
        expect(res.success).toBe(true);
        expect(res.summaries[0]?.column).toBe("big64");
        expect(res.summaries[0]?.max).toBe("9007199254740993");
      }

      // Swapped (table, attachedSchema) when table also exists in main
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_stat5.freq_edge (id INTEGER PRIMARY KEY, aux_price REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO aux_stat5.freq_edge (aux_price) VALUES (42.5), (57.5)",
      );
      const sumShadowAttached = await sqlite.stats.statsSummary(
        "freq_edge",
        "aux_stat5",
      );
      expect(sumShadowAttached.success).toBe(true);
      expect(sumShadowAttached.table).toBe("aux_stat5.freq_edge");
      expect(
        sumShadowAttached.summaries.some(
          (s: { column: string }) => s.column === "aux_price",
        ),
      ).toBe(true);

      // 8. 3-arg statsFrequency, statsDistinct, and statsTopN with dotted/qualified column and limit
      await adapter.executeWriteQuery(
        'CREATE TABLE dot_cols_tbl (id INTEGER PRIMARY KEY, "col.with.dots" TEXT, "num.with.dots" REAL)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO dot_cols_tbl ("col.with.dots", "num.with.dots") VALUES ('x', 10.5), ('x', 20.5), ('y', 30.5)`,
      );

      const freqQual3Arg = await sqlite.stats.statsFrequency(
        "freq_edge",
        "freq_edge.frequency",
        1,
      );
      expect(freqQual3Arg.success).toBe(true);
      expect(freqQual3Arg.distribution).toEqual([{ value: "beta", frequency: 2 }]);

      const freqDotCol3Arg = await sqlite.stats.statsFrequency(
        "dot_cols_tbl",
        "col.with.dots",
        1,
      );
      expect(freqDotCol3Arg.success).toBe(true);
      expect(freqDotCol3Arg.column).toBe("col.with.dots");
      expect(freqDotCol3Arg.distribution).toEqual([{ value: "x", frequency: 2 }]);
    });
  });
});

