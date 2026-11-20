/**
 * Edge-Case & Code Mode Positional Tests for sqlite_stats_basic and sqlite_stats_count
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Statistics Basic & Count Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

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
        category TEXT,
        price REAL,
        quantity INTEGER
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO sales (id, product, category, price, quantity) VALUES
      (1, 'Apple', 'Fruit', 1.50, 10),
      (2, 'Banana', 'Fruit', 0.75, 20),
      (3, 'Orange', 'Fruit', 1.25, 15),
      (4, 'Carrot', 'Vegetable', 0.50, 30),
      (5, 'Milk', 'Dairy', 2.50, 8)
    `);

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  it("treats null optional aliases/column/whereClause as omitted", async () => {
    const countTool = tools.get("sqlite_stats_count");
    const basicTool = tools.get("sqlite_stats_basic");
    if (!countTool || !basicTool) throw new Error("tools missing");

    const countRes = (await countTool({
      table: "sales",
      column: null,
      columnName: null,
      tableName: null,
      whereClause: null,
    })) as { success: boolean; count?: number };
    expect(countRes.success).toBe(true);
    expect(countRes.count).toBe(5);

    const basicRes = (await basicTool({
      table: "sales",
      tableName: null,
      column: "price",
      columnName: null,
      whereClause: null,
    })) as { success: boolean; stats?: { count: number } };
    expect(basicRes.success).toBe(true);
    expect(basicRes.stats?.count).toBe(5);
  });

  it("handles dotted and leading-dot tables and columns including conditions and temp tables", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.stats" ("my.id" INTEGER PRIMARY KEY, "my.val" REAL, "my.cat" TEXT)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.stats" VALUES (1, 10.5, 'a'), (2, 20.5, 'a'), (3, 30.0, 'b')`,
    );

    const dotBasic = (await tools.get("sqlite_stats_basic")?.({
      table: "dot.stats",
      column: "my.val",
      conditions: [{ column: "my.cat", operator: "=", value: "a" }],
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(dotBasic.success).toBe(true);
    expect(dotBasic.stats.count).toBe(2);
    expect(dotBasic.stats.sum).toBe(31);

    const dotCount = (await tools.get("sqlite_stats_count")?.({
      table: "dot.stats",
      column: "my.cat",
      distinct: true,
      conditions: [{ column: "my.val", operator: ">", value: 15 }],
    })) as { success: boolean; count: number };
    expect(dotCount.success).toBe(true);
    expect(dotCount.count).toBe(2);

    await adapter.executeWriteQuery(
      'CREATE TEMP TABLE "temp_dot.stats" ("t.val" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO temp."temp_dot.stats" VALUES (5), (15)',
    );
    const tempDotBasic = (await tools.get("sqlite_stats_basic")?.({
      table: "temp_dot.stats",
      column: "t.val",
    })) as { success: boolean; stats: { count: number; avg: number } };
    expect(tempDotBasic.success).toBe(true);
    expect(tempDotBasic.stats.count).toBe(2);
    expect(tempDotBasic.stats.avg).toBe(10);

    await adapter.executeWriteQuery(
      'CREATE TABLE ".lead_stats" (".lead_val" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO ".lead_stats" VALUES (10), (20)',
    );
    const leadBasic = (await tools.get("sqlite_stats_basic")?.({
      table: ".lead_stats",
      column: ".lead_val",
      conditions: [{ column: ".lead_val", operator: ">", value: 10 }],
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(leadBasic.success).toBe(true);
    expect(leadBasic.stats.count).toBe(1);
    expect(leadBasic.stats.sum).toBe(20);
  });

  it("respects explicit main.table qualification when shadowed by a temp table", async () => {
    await adapter.executeWriteQuery("CREATE TEMP TABLE sales (price REAL)");
    await adapter.executeWriteQuery("INSERT INTO temp.sales VALUES (999.0)");

    const unqualifiedBasic = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "price",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(unqualifiedBasic.success).toBe(true);
    expect(unqualifiedBasic.stats.count).toBe(1);
    expect(unqualifiedBasic.stats.sum).toBe(999);

    const mainBasic = (await tools.get("sqlite_stats_basic")?.({
      table: "main.sales",
      column: "price",
    })) as { success: boolean; stats: { count: number } };
    expect(mainBasic.success).toBe(true);
    expect(mainBasic.stats.count).toBe(5);

    const mainCount = (await tools.get("sqlite_stats_count")?.({
      table: "main.sales",
    })) as { success: boolean; count: number };
    expect(mainCount.success).toBe(true);
    expect(mainCount.count).toBe(5);
  });

  it("rejects malformed identifiers and wrong-table column qualifiers with structured errors", async () => {
    for (const badTable of ['""', "main.", '""."sales"', "sales\x00"]) {
      const res = (await tools.get("sqlite_stats_basic")?.({
        table: badTable,
        column: "price",
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_IDENTIFIER");
    }

    for (const badCol of ['""', "sales.", '""."price"', "price\x00"]) {
      const res = (await tools.get("sqlite_stats_basic")?.({
        table: "sales",
        column: badCol,
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_IDENTIFIER");
    }

    const wrongQualifier = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "other_table.price",
    })) as { success: boolean; code: string };
    expect(wrongQualifier.success).toBe(false);
    expect(wrongQualifier.code).toBe("COLUMN_NOT_FOUND");
  });

  it("computes finite avg fallback when sum overflows IEEE-754 double", async () => {
    await adapter.executeWriteQuery("CREATE TABLE huge_floats (val REAL)");
    await adapter.executeWriteQuery(
      "INSERT INTO huge_floats VALUES (1e308), (1e308)",
    );

    const res = (await tools.get("sqlite_stats_basic")?.({
      table: "huge_floats",
      column: "val",
    })) as {
      success: boolean;
      stats: {
        count: number;
        sum: number | null;
        avg: number | null;
        min: number | null;
        max: number | null;
        range: number | null;
      };
    };
    expect(res.success).toBe(true);
    expect(res.stats.count).toBe(2);
    expect(res.stats.sum).toBeNull();
    expect(res.stats.avg).toBe(1e308);
    expect(res.stats.min).toBe(1e308);
    expect(res.stats.max).toBe(1e308);
    expect(res.stats.range).toBe(0);
  });

  it("supports column '1' and parameter aliases in statsCount", async () => {
    const countOne = (await tools.get("sqlite_stats_count")?.({
      name: "sales",
      col: "1",
      filter: [{ column: "category", operator: "=", value: "Fruit" }],
      where: "price >= 1.0",
    })) as { success: boolean; count: number };
    expect(countOne.success).toBe(true);
    expect(countOne.count).toBe(2);

    const countDistinctOne = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      column: "1",
      distinct: true,
    })) as { success: boolean; code: string };
    expect(countDistinctOne.success).toBe(false);
    expect(countDistinctOne.code).toBe("VALIDATION_ERROR");
  });

  it("supports Code Mode positional condition objects, arrays, and disambiguation for statsBasic and statsCount", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const basicMapFilter = (await statsApi["statsBasic"]?.(
      "sales",
      "price",
      { category: "Fruit" },
    )) as { success: boolean; stats: { count: number } };
    expect(basicMapFilter.success).toBe(true);
    expect(basicMapFilter.stats.count).toBe(3);

    const avgCondObj = (await statsApi["average"]?.("sales", "price", {
      column: "category",
      operator: "=",
      value: "Fruit",
    })) as { success: boolean; stats: { count: number } };
    expect(avgCondObj.success).toBe(true);
    expect(avgCondObj.stats.count).toBe(3);

    const count3Where = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      "price > 1.0",
    )) as { success: boolean; count: number };
    expect(count3Where.success).toBe(true);
    expect(count3Where.count).toBe(3);

    const count2Conds = (await statsApi["statsCount"]?.("sales", {
      category: "Fruit",
    })) as { success: boolean; count: number };
    expect(count2Conds.success).toBe(true);
    expect(count2Conds.count).toBe(3);

    const count2Where = (await statsApi["statsCount"]?.(
      "sales",
      "price > 1.0",
    )) as { success: boolean; count: number };
    expect(count2Where.success).toBe(true);
    expect(count2Where.count).toBe(3);
  });

  it("handles 3-part schema.table.column, literal table-prefixed columns, and direct where polymorphism", async () => {
    const basic3Part = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "main.sales.price",
      where: { category: "Fruit" },
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(basic3Part.success).toBe(true);
    expect(basic3Part.stats.count).toBe(3);
    expect(basic3Part.stats.sum).toBe(3.5);

    const basic3PartRowid = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "main.sales.rowid",
      conditions: "price >= 1.5",
    })) as { success: boolean; stats: { count: number } };
    expect(basic3PartRowid.success).toBe(true);
    expect(basic3PartRowid.stats.count).toBe(2);

    const basic3PartText = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "main.sales.product",
    })) as { success: boolean; code: string };
    expect(basic3PartText.success).toBe(false);
    expect(basic3PartText.code).toBe("VALIDATION_ERROR");

    const count3Part = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      column: "main.sales.category",
      distinct: true,
      whereClause: [{ column: "main.sales.price", operator: ">", value: 0.5 }],
    })) as { success: boolean; count: number };
    expect(count3Part.success).toBe(true);
    expect(count3Part.count).toBe(2);

    await adapter.executeWriteQuery(
      'CREATE TABLE pref_stats ("pref_stats.val" REAL)',
    );
    await adapter.executeWriteQuery(
      "INSERT INTO pref_stats VALUES (10.5), (20.5), (NULL)",
    );

    const prefBasic = (await tools.get("sqlite_stats_basic")?.({
      table: "pref_stats",
      column: "pref_stats.val",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(prefBasic.success).toBe(true);
    expect(prefBasic.stats.count).toBe(2);
    expect(prefBasic.stats.sum).toBe(31);

    const prefCount = (await tools.get("sqlite_stats_count")?.({
      table: "pref_stats",
      column: "pref_stats.val",
      distinct: true,
    })) as { success: boolean; count: number };
    expect(prefCount.success).toBe(true);
    expect(prefCount.count).toBe(2);
  });

  it("recovers finite sum via power-of-2 scaling when intermediate partial sums overflow", async () => {
    await adapter.executeWriteQuery("CREATE TABLE cancel_floats (val REAL)");
    await adapter.executeWriteQuery(
      "INSERT INTO cancel_floats VALUES (1e308), (1e308), (-1e308)",
    );

    const res = (await tools.get("sqlite_stats_basic")?.({
      table: "cancel_floats",
      column: "val",
    })) as {
      success: boolean;
      stats: {
        count: number;
        sum: number | null;
        avg: number | null;
      };
    };
    expect(res.success).toBe(true);
    expect(res.stats.count).toBe(3);
    expect(res.stats.sum).toBe(1e308);
    expect(res.stats.avg).toBeCloseTo(1e308 / 3, -292);
  });

  it("handles 64-bit integer sum overflow and -0 normalization without throwing", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE huge_ints (grp TEXT, val INTEGER, z REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO huge_ints VALUES ('a', 6000000000000000000, -0.0), ('a', 6000000000000000000, -0.0)",
    );

    const basicIntRes = (await tools.get("sqlite_stats_basic")?.({
      table: "huge_ints",
      field: "val",
    })) as {
      success: boolean;
      stats: { count: number; sum: number; avg: number };
    };
    expect(basicIntRes.success).toBe(true);
    expect(basicIntRes.stats.count).toBe(2);
    expect(basicIntRes.stats.sum).toBe(1.2e19);
    expect(basicIntRes.stats.avg).toBe(6e18);

    const groupSumRes = (await tools.get("sqlite_stats_group_by")?.({
      table: "huge_ints",
      valueColumn: "val",
      groupByColumn: "grp",
      stat: "sum",
    })) as {
      success: boolean;
      results: { grp: string; _mcp_stat_value: number }[];
    };
    expect(groupSumRes.success).toBe(true);
    expect(groupSumRes.results[0]?._mcp_stat_value).toBe(1.2e19);

    const negZeroRes = (await tools.get("sqlite_stats_basic")?.({
      table: "huge_ints",
      valueColumn: "z",
    })) as {
      success: boolean;
      stats: {
        sum: number;
        avg: number;
        min: number;
        max: number;
        range: number;
      };
    };
    expect(negZeroRes.success).toBe(true);
    expect(Object.is(negZeroRes.stats.sum, -0)).toBe(false);
    expect(Object.is(negZeroRes.stats.avg, -0)).toBe(false);
    expect(Object.is(negZeroRes.stats.min, -0)).toBe(false);
    expect(Object.is(negZeroRes.stats.max, -0)).toBe(false);
    expect(Object.is(negZeroRes.stats.range, -0)).toBe(false);
  });

  it("supports table-qualified wildcard table.* in statsCount and Code Mode option-key condition objects", async () => {
    const qualStar = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      column: "sales.*",
    })) as { success: boolean; count: number };
    expect(qualStar.success).toBe(true);
    expect(qualStar.count).toBe(5);

    const qualStarDistinct = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      column: "main.sales.*",
      distinct: true,
    })) as { success: boolean; code: string };
    expect(qualStarDistinct.success).toBe(false);
    expect(qualStarDistinct.code).toBe("VALIDATION_ERROR");

    await adapter.executeWriteQuery(
      "CREATE TABLE opt_cols (type TEXT, mode TEXT, amount REAL, value REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO opt_cols VALUES ('A', 'fast', 10, 100), ('B', 'slow', 20, 200)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-2",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const basicOptKeyCond = (await statsApi["statsBasic"]?.(
      "opt_cols",
      "value",
      { type: "A", mode: "fast", amount: 10 },
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicOptKeyCond.success).toBe(true);
    expect(basicOptKeyCond.stats.count).toBe(1);
    expect(basicOptKeyCond.stats.sum).toBe(100);

    const countStrDistinct = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      "true",
      { category: "Fruit" },
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countStrDistinct.success).toBe(true);
    expect(countStrDistinct.distinct).toBe(true);
    expect(countStrDistinct.count).toBe(1);

    const countReordered = (await statsApi["statsCount"]?.(
      "sales",
      { category: "Fruit" },
      "category",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countReordered.success).toBe(true);
    expect(countReordered.distinct).toBe(true);
    expect(countReordered.count).toBe(1);

    const countJsonCond = (await statsApi["statsCount"]?.(
      "sales",
      '{"category":"Fruit"}',
    )) as { success: boolean; count: number };
    expect(countJsonCond.success).toBe(true);
    expect(countJsonCond.count).toBe(3);
  });

  it("returns exact strings for integer min/max/sum/range beyond ±2^53", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE int64_edges (grp TEXT, val INTEGER)",
    );
    await adapter.executeWriteQuery(
      `INSERT INTO int64_edges VALUES
        ('max', 9223372036854775807),
        ('min', -9223372036854775808),
        ('min', 5),
        ('odd', 9007199254740993),
        ('odd', 0),
        ('small', 1),
        ('small', 2)`,
    );

    type ExactStats = {
      success: boolean;
      stats: {
        count: number;
        sum: number | string | null;
        min: number | string | null;
        max: number | string | null;
        range: number | string | null;
      };
    };
    const basic = tools.get("sqlite_stats_basic");
    if (!basic) throw new Error("tool missing");

    const maxOnly = (await basic({
      table: "int64_edges",
      column: "val",
      conditions: [{ column: "grp", operator: "=", value: "max" }],
    })) as ExactStats;
    expect(maxOnly.success).toBe(true);
    expect(maxOnly.stats.min).toBe("9223372036854775807");
    expect(maxOnly.stats.max).toBe("9223372036854775807");
    expect(maxOnly.stats.sum).toBe("9223372036854775807");
    expect(maxOnly.stats.range).toBe(0);

    const minGroup = (await basic({
      table: "int64_edges",
      column: "val",
      conditions: [{ column: "grp", operator: "=", value: "min" }],
    })) as ExactStats;
    expect(minGroup.success).toBe(true);
    expect(minGroup.stats.min).toBe("-9223372036854775808");
    expect(minGroup.stats.max).toBe(5);
    expect(minGroup.stats.sum).toBe("-9223372036854775803");
    expect(minGroup.stats.range).toBe("9223372036854775813");

    const oddGroup = (await basic({
      table: "int64_edges",
      column: "val",
      conditions: [{ column: "grp", operator: "=", value: "odd" }],
    })) as ExactStats;
    expect(oddGroup.stats.sum).toBe("9007199254740993");
    expect(oddGroup.stats.max).toBe("9007199254740993");
    expect(oddGroup.stats.min).toBe(0);

    // Safe-range integers stay plain numbers
    const small = (await basic({
      table: "int64_edges",
      column: "val",
      conditions: [{ column: "grp", operator: "=", value: "small" }],
    })) as ExactStats;
    expect(small.stats).toMatchObject({ sum: 3, min: 1, max: 2, range: 1 });

    // Full range spans the int64 domain; the exact sum stays within int64
    const all = (await basic({ table: "int64_edges", column: "val" })) as ExactStats;
    expect(all.success).toBe(true);
    expect(all.stats.min).toBe("-9223372036854775808");
    expect(all.stats.max).toBe("9223372036854775807");
    expect(all.stats.range).toBe("18446744073709551615");
    expect(all.stats.sum).toBe("9007199254741000");
  });

  it("returns exact integer group sums beyond ±2^53 and buckets int64 histograms", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE int64_groups (grp TEXT, val INTEGER)",
    );
    await adapter.executeWriteQuery(
      `INSERT INTO int64_groups VALUES
        ('min', -9223372036854775808), ('min', 5),
        ('odd', 9007199254740993), ('odd', 0),
        ('small', 1), ('small', 2)`,
    );

    type GroupRes = {
      success: boolean;
      results: { grp: string; _mcp_stat_value: unknown }[];
    };
    const groupBy = tools.get("sqlite_stats_group_by");
    if (!groupBy) throw new Error("tool missing");
    const sums = (await groupBy({
      table: "int64_groups",
      column: "val",
      groupBy: "grp",
      stat: "sum",
      orderDirection: "asc",
    })) as GroupRes;
    expect(sums.success).toBe(true);
    const byGrp = Object.fromEntries(
      sums.results.map((r) => [r.grp, r._mcp_stat_value]),
    );
    expect(byGrp["min"]).toBe("-9223372036854775803");
    expect(byGrp["odd"]).toBe("9007199254740993");
    expect(byGrp["small"]).toBe(3);

    // A single overflowing group falls back to REAL sums for all groups silently (no error log)
    await adapter.executeWriteQuery(
      "INSERT INTO int64_groups VALUES ('max', 9223372036854775807), ('max', 9223372036854775807)",
    );
    const errSpy = vi.spyOn(console, "error");
    try {
      const overflow = (await groupBy({
        table: "int64_groups",
        column: "val",
        groupBy: "grp",
        stat: "sum",
      })) as GroupRes;
      expect(overflow.success).toBe(true);
      const maxRow = overflow.results.find((r) => r.grp === "max");
      expect(maxRow?._mcp_stat_value).toBe(18446744073709552000);
      expect(
        errSpy.mock.calls.some((args) =>
          args.some((a) => typeof a === "string" && /integer overflow/i.test(a)),
        ),
      ).toBe(false);
    } finally {
      errSpy.mockRestore();
    }

    type HistRes = {
      success: boolean;
      range: { min: number; max: number };
      buckets: { count: number }[];
    };
    const hist = (await tools.get("sqlite_stats_histogram")?.({
      table: "int64_groups",
      column: "val",
      buckets: 2,
    })) as HistRes;
    expect(hist.success).toBe(true);
    expect(hist.range.min).toBe(-9223372036854775808);
    expect(hist.range.max).toBe(9223372036854775807);
    expect(hist.buckets.map((b) => b.count)).toEqual([1, 7]);
  });

  it("treats null optional fields as omitted in statsGroupBy and statsHistogram", async () => {
    const gb = (await tools.get("sqlite_stats_group_by")?.({
      table: "sales",
      groupBy: "category",
      tableName: null,
      column: null,
      stat: null,
      statistic: null,
      orderBy: null,
      orderDirection: null,
      limit: null,
      whereClause: null,
    })) as { success: boolean; statistic: string; rowCount: number };
    expect(gb.success).toBe(true);
    expect(gb.statistic).toBe("count");
    expect(gb.rowCount).toBe(3);

    const hist = (await tools.get("sqlite_stats_histogram")?.({
      table: "sales",
      column: "price",
      tableName: null,
      columnName: null,
      buckets: null,
      whereClause: null,
    })) as { success: boolean; buckets: unknown[] };
    expect(hist.success).toBe(true);
    expect(hist.buckets).toHaveLength(10);

    const topNNulls = (await tools.get("sqlite_stats_top_n")?.({
      table: "sales",
      column: "price",
      tableName: null,
      columnName: null,
      n: null,
      orderDirection: null,
      direction: null,
      whereClause: null,
      selectColumns: null,
    })) as { success: boolean; direction: string; count: number };
    expect(topNNulls.success).toBe(true);
    expect(topNNulls.direction).toBe("desc");
    expect(topNNulls.count).toBe(5);

    const cmTopNDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_top_n");
    const topNAscending = (await cmTopNDef?.handler(
      {
        table: "sales",
        column: "price",
        n: 2n,
        orderDirection: "ascending",
      },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as {
      success: boolean;
      direction: string;
      count: number;
      rows: { price: number }[];
    };
    expect(topNAscending.success).toBe(true);
    expect(topNAscending.direction).toBe("asc");
    expect(topNAscending.count).toBe(2);
    expect(topNAscending.rows[0]?.price).toBe(0.5);

    const cmDistinctDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_distinct");
    const distinctBigInt = (await cmDistinctDef?.handler(
      {
        table: "sales",
        column: "category",
        limit: 2n,
      },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean; distinctCount: number; values: unknown[] };
    expect(distinctBigInt.success).toBe(true);
    expect(distinctBigInt.distinctCount).toBe(3);
    expect(distinctBigInt.values).toHaveLength(2);
  });

  it("supports tbl/targetColumn aliases, numeric distinct/column coercion in Code Mode, and schema-first Code Mode positional calls", async () => {
    const basicAlias = (await tools.get("sqlite_stats_basic")?.({
      tbl: "sales",
      targetColumn: "price",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicAlias.success).toBe(true);
    expect(basicAlias.stats.count).toBe(5);
    expect(basicAlias.stats.sum).toBe(6.5);

    const directNumDistinct = (await tools.get("sqlite_stats_count")?.({
      tbl: "sales",
      targetColumn: "category",
      distinct: 1,
    })) as { success: boolean; code?: string };
    expect(directNumDistinct.success).toBe(false);
    expect(directNumDistinct.code).toBe("VALIDATION_ERROR");

    const directNumCol = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      column: 1,
    })) as { success: boolean; code?: string };
    expect(directNumCol.success).toBe(false);
    expect(directNumCol.code).toBe("VALIDATION_ERROR");

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-schema-pos",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const countAlias = (await statsApi["statsCount"]?.({
      tbl: "sales",
      targetColumn: "category",
      distinct: 1,
    })) as { success: boolean; count: number; distinct: boolean };
    expect(countAlias.success).toBe(true);
    expect(countAlias.distinct).toBe(true);
    expect(countAlias.count).toBe(3);

    const countNumCol = (await statsApi["statsCount"]?.({
      table: "sales",
      column: 1,
      distinct: 0n,
    })) as { success: boolean; count: number; distinct: boolean };
    expect(countNumCol.success).toBe(true);
    expect(countNumCol.distinct).toBe(false);
    expect(countNumCol.count).toBe(5);

    const basicSchemaFirst = (await statsApi["statsBasic"]?.(
      "main",
      "sales",
      "price",
      "price >= 1.25",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicSchemaFirst.success).toBe(true);
    expect(basicSchemaFirst.stats.count).toBe(3);
    expect(basicSchemaFirst.stats.sum).toBe(5.25);

    const basicSchemaObj = (await statsApi["statsBasic"]?.("main", "sales", {
      column: "price",
    })) as { success: boolean; stats: { count: number } };
    expect(basicSchemaObj.success).toBe(true);
    expect(basicSchemaObj.stats.count).toBe(5);

    const basicSwappedSchema = (await statsApi["statsBasic"]?.(
      "sales",
      "main",
      "price",
    )) as { success: boolean; stats: { count: number } };
    expect(basicSwappedSchema.success).toBe(true);
    expect(basicSwappedSchema.stats.count).toBe(5);

    const basicTrailingSchema = (await statsApi["statsBasic"]?.(
      "sales",
      "price",
      "main",
    )) as { success: boolean; stats: { count: number } };
    expect(basicTrailingSchema.success).toBe(true);
    expect(basicTrailingSchema.stats.count).toBe(5);

    const basicSwappedCond = (await statsApi["statsBasic"]?.(
      "sales",
      "price >= 1.25",
      "price",
    )) as { success: boolean; stats: { count: number } };
    expect(basicSwappedCond.success).toBe(true);
    expect(basicSwappedCond.stats.count).toBe(3);

    const basicTrailingSchemaOpt = (await statsApi["statsBasic"]?.(
      "sales",
      "price",
      { schema: "main", whereClause: "price >= 1.25" },
    )) as { success: boolean; stats: { count: number } };
    expect(basicTrailingSchemaOpt.success).toBe(true);
    expect(basicTrailingSchemaOpt.stats.count).toBe(3);

    const countSwappedSchema = (await statsApi["statsCount"]?.(
      "sales",
      "main",
      "category",
      1,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countSwappedSchema.success).toBe(true);
    expect(countSwappedSchema.distinct).toBe(true);
    expect(countSwappedSchema.count).toBe(3);

    const countTrailingSchemaOpt = (await statsApi["statsCount"]?.("sales", {
      schema: "main",
      whereClause: "price >= 1.25",
    })) as { success: boolean; count: number };
    expect(countTrailingSchemaOpt.success).toBe(true);
    expect(countTrailingSchemaOpt.count).toBe(3);

    const countPosOneCol = (await statsApi["statsCount"]?.("sales", 1)) as {
      success: boolean;
      count: number;
    };
    expect(countPosOneCol.success).toBe(true);
    expect(countPosOneCol.count).toBe(5);
  });

  it("ignores blank optional aliases when canonical fields are provided and supports attached-DB Code Mode positional calls", async () => {
    const basicBlankAliases = (await tools.get("sqlite_stats_basic")?.({
      table: "sales",
      tableName: "   ",
      column: "price",
      columnName: "",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicBlankAliases.success).toBe(true);
    expect(basicBlankAliases.stats.count).toBe(5);
    expect(basicBlankAliases.stats.sum).toBe(6.5);

    const countBlankAliases = (await tools.get("sqlite_stats_count")?.({
      table: "sales",
      tableName: "",
      column: "category",
      columnName: "   ",
      distinct: true,
    })) as { success: boolean; count: number; distinct: boolean };
    expect(countBlankAliases.success).toBe(true);
    expect(countBlankAliases.count).toBe(3);

    const badAliasTypes = (await tools.get("sqlite_stats_basic")?.({
      tableName: 123,
      columnName: 456,
    })) as { success: boolean; error: string; code: string };
    expect(badAliasTypes.success).toBe(false);
    expect(badAliasTypes.code).toBe("VALIDATION_ERROR");
    expect(badAliasTypes.error).not.toContain("tableName:");
    expect(badAliasTypes.error).not.toContain("columnName:");

    await tools.get("sqlite_attach_database")?.({
      filePath: ":memory:",
      alias: "aux_stats",
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_stats.aux_items (id INTEGER PRIMARY KEY, status TEXT, price REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_stats.aux_items (status, price) VALUES ('active', 25.0), ('active', 75.0), ('pending', 100.0)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-aux-pos",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const auxBasic3 = (await statsApi["statsBasic"]?.(
      "aux_stats",
      "aux_items",
      "price",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(auxBasic3.success).toBe(true);
    expect(auxBasic3.stats.count).toBe(3);
    expect(auxBasic3.stats.sum).toBe(200);

    const auxBasic4 = (await statsApi["statsBasic"]?.(
      "aux_stats",
      "aux_items",
      "price",
      "price > 50",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(auxBasic4.success).toBe(true);
    expect(auxBasic4.stats.count).toBe(2);
    expect(auxBasic4.stats.sum).toBe(175);

    const auxBasicTrailingOpts = (await statsApi["statsBasic"]?.("aux_stats", {
      table: "aux_items",
      column: "price",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(auxBasicTrailingOpts.success).toBe(true);
    expect(auxBasicTrailingOpts.stats.count).toBe(3);

    const auxBasicSwapped = (await statsApi["statsBasic"]?.(
      "aux_items",
      "aux_stats",
      "price",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(auxBasicSwapped.success).toBe(true);
    expect(auxBasicSwapped.stats.count).toBe(3);

    const auxCount2 = (await statsApi["statsCount"]?.(
      "aux_stats",
      "aux_items",
    )) as { success: boolean; count: number };
    expect(auxCount2.success).toBe(true);
    expect(auxCount2.count).toBe(3);

    const auxCount3 = (await statsApi["statsCount"]?.(
      "aux_stats",
      "aux_items",
      "status",
    )) as { success: boolean; count: number; distinct: boolean };
    expect(auxCount3.success).toBe(true);
    expect(auxCount3.count).toBe(3);
    expect(auxCount3.distinct).toBe(false);

    const auxCount4 = (await statsApi["statsCount"]?.(
      "aux_stats",
      "aux_items",
      "status",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(auxCount4.success).toBe(true);
    expect(auxCount4.count).toBe(2);
    expect(auxCount4.distinct).toBe(true);

    const auxCountTrailingOpts = (await statsApi["statsCount"]?.("aux_stats", {
      table: "aux_items",
      column: "status",
      distinct: true,
    })) as { success: boolean; count: number; distinct: boolean };
    expect(auxCountTrailingOpts.success).toBe(true);
    expect(auxCountTrailingOpts.count).toBe(2);
    expect(auxCountTrailingOpts.distinct).toBe(true);

    const auxCountSwapped = (await statsApi["statsCount"]?.(
      "aux_items",
      "aux_stats",
      "status",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(auxCountSwapped.success).toBe(true);
    expect(auxCountSwapped.count).toBe(2);
    expect(auxCountSwapped.distinct).toBe(true);
  });

  it("supports string/quoted distinct booleans, table.column derivation, and speculative schema validation errors", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-dotted-speculative",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const countYes = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      "yes",
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countYes.success).toBe(true);
    expect(countYes.distinct).toBe(true);
    expect(countYes.count).toBe(3);

    const countStrOne = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      "1",
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countStrOne.success).toBe(true);
    expect(countStrOne.distinct).toBe(true);
    expect(countStrOne.count).toBe(3);

    const countQuotedTrue = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      '"true"',
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countQuotedTrue.success).toBe(true);
    expect(countQuotedTrue.distinct).toBe(true);
    expect(countQuotedTrue.count).toBe(3);

    const countStrColOne = (await statsApi["statsCount"]?.(
      "sales",
      "1",
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countStrColOne.success).toBe(true);
    expect(countStrColOne.distinct).toBe(false);
    expect(countStrColOne.count).toBe(5);

    const basicSingleDot = (await statsApi["statsBasic"]?.(
      "sales.price",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicSingleDot.success).toBe(true);
    expect(basicSingleDot.stats.count).toBe(5);
    expect(basicSingleDot.stats.sum).toBe(6.5);

    const basicDotWhere = (await statsApi["statsBasic"]?.(
      "sales.price",
      "price >= 1.25",
    )) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicDotWhere.success).toBe(true);
    expect(basicDotWhere.stats.count).toBe(3);
    expect(basicDotWhere.stats.sum).toBe(5.25);

    const basicColOnlyDot = (await tools.get("sqlite_stats_basic")?.({
      column: "main.sales.price",
    })) as { success: boolean; stats: { count: number; sum: number } };
    expect(basicColOnlyDot.success).toBe(true);
    expect(basicColOnlyDot.stats.count).toBe(5);

    const countSingleDot = (await statsApi["statsCount"]?.(
      "sales.category",
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countSingleDot.success).toBe(true);
    expect(countSingleDot.count).toBe(5);
    expect(countSingleDot.distinct).toBe(false);

    const countDotDistinct = (await statsApi["statsCount"]?.(
      "sales.category",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countDotDistinct.success).toBe(true);
    expect(countDotDistinct.count).toBe(3);
    expect(countDotDistinct.distinct).toBe(true);

    const countInvalidDistinct = (await statsApi["statsCount"]?.(
      "sales",
      "category",
      "invalid_bool",
    )) as { success: boolean; code: string };
    expect(countInvalidDistinct.success).toBe(false);
    expect(countInvalidDistinct.code).toBe("VALIDATION_ERROR");

    const basicInvalidWhere = (await statsApi["statsBasic"]?.(
      "sales",
      "price",
      "invalid_where",
    )) as { success: boolean; code: string };
    expect(basicInvalidWhere.success).toBe(false);
    expect(basicInvalidWhere.code).toBe("VALIDATION_ERROR");

    const basicOuterQuoted2Part = (await statsApi["statsBasic"]?.(
      '"sales.price"',
    )) as { success: boolean; column: string; stats: { count: number; sum: number } };
    expect(basicOuterQuoted2Part.success).toBe(true);
    expect(basicOuterQuoted2Part.column).toBe("price");
    expect(basicOuterQuoted2Part.stats.count).toBe(5);
    expect(basicOuterQuoted2Part.stats.sum).toBe(6.5);

    const basicOuterQuoted3Part = (await statsApi["statsBasic"]?.(
      '"main.sales.price"',
    )) as { success: boolean; column: string; stats: { count: number } };
    expect(basicOuterQuoted3Part.success).toBe(true);
    expect(basicOuterQuoted3Part.column).toBe("price");
    expect(basicOuterQuoted3Part.stats.count).toBe(5);

    const basicSchemaOuterQuoted = (await statsApi["statsBasic"]?.(
      "main",
      '"sales.price"',
    )) as { success: boolean; column: string; stats: { count: number } };
    expect(basicSchemaOuterQuoted.success).toBe(true);
    expect(basicSchemaOuterQuoted.column).toBe("price");
    expect(basicSchemaOuterQuoted.stats.count).toBe(5);

    const basicSwappedOuterQuoted = (await statsApi["statsBasic"]?.(
      '"sales.price"',
      "main",
    )) as { success: boolean; column: string; stats: { count: number } };
    expect(basicSwappedOuterQuoted.success).toBe(true);
    expect(basicSwappedOuterQuoted.column).toBe("price");
    expect(basicSwappedOuterQuoted.stats.count).toBe(5);

    const countOuterQuoted2PartDistinct = (await statsApi["statsCount"]?.(
      '"sales.category"',
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countOuterQuoted2PartDistinct.success).toBe(true);
    expect(countOuterQuoted2PartDistinct.count).toBe(3);
    expect(countOuterQuoted2PartDistinct.distinct).toBe(true);

    const countSchemaDotted = (await statsApi["statsCount"]?.(
      "main",
      "sales.category",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countSchemaDotted.success).toBe(true);
    expect(countSchemaDotted.count).toBe(3);
    expect(countSchemaDotted.distinct).toBe(true);

    const countSwappedOuterQuoted = (await statsApi["statsCount"]?.(
      '"sales.category"',
      "main",
      true,
    )) as { success: boolean; count: number; distinct: boolean };
    expect(countSwappedOuterQuoted.success).toBe(true);
    expect(countSwappedOuterQuoted.count).toBe(3);
    expect(countSwappedOuterQuoted.distinct).toBe(true);

    const countColOnlyWithSchema = (await tools.get("sqlite_stats_count")?.({
      column: '"sales.category"',
      schema: "main",
      distinct: true,
    })) as { success: boolean; count: number; distinct: boolean };
    expect(countColOnlyWithSchema.success).toBe(true);
    expect(countColOnlyWithSchema.count).toBe(3);
    expect(countColOnlyWithSchema.distinct).toBe(true);
  });
});


