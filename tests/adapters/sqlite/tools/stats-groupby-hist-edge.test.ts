/**
 * Edge-Case & Code Mode Positional Tests for sqlite_stats_group_by and sqlite_stats_histogram
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Statistics GroupBy & Histogram Edge Cases", () => {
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
    await adapter.disconnect();
  });

  it("handles dotted/leading-dot tables, columns, conditions, and shadowed main.table in statsGroupBy and statsHistogram", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.stats" ("my.id" INTEGER PRIMARY KEY, "my.val" REAL, "my.cat" TEXT)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.stats" VALUES (1, 10.0, 'a'), (2, 20.0, 'a'), (3, 30.0, 'b')`,
    );

    const dotGroupBy = (await tools.get("sqlite_stats_group_by")?.({
      name: "dot.stats",
      col: "my.val",
      by: "my.cat",
      stat: "sum",
      filter: [{ column: "my.val", operator: ">=", value: 10 }],
    })) as {
      success: boolean;
      statistic: string;
      results: Record<string, unknown>[];
    };
    expect(dotGroupBy.success).toBe(true);
    expect(dotGroupBy.statistic).toBe("sum");
    const groupA = dotGroupBy.results.find((r) => r["my.cat"] === "a");
    expect(groupA?.["_mcp_stat_value"]).toBe(30);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-dot-cm",
    });
    const cmStats = api.createSandboxBindings()["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const cmDotGroupBy = (await cmStats["statsGroupBy"]?.({
      name: "dot.stats",
      col: "my.val",
      by: "my.cat",
      stat: " sum ",
      filter: [{ column: "my.val", operator: ">=", value: 10 }],
    })) as { success: boolean; statistic: string };
    expect(cmDotGroupBy.success).toBe(true);
    expect(cmDotGroupBy.statistic).toBe("sum");

    const dotHist = (await tools.get("sqlite_stats_histogram")?.({
      name: "dot.stats",
      col: "my.val",
      bins: 2,
      condition: [{ column: "my.cat", operator: "=", value: "a" }],
    })) as {
      success: boolean;
      buckets: { count: number }[];
    };
    expect(dotHist.success).toBe(true);
    expect(dotHist.buckets.reduce((s, b) => s + b.count, 0)).toBe(2);

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (category TEXT, price REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales VALUES ('TempCat', 999.0)",
    );

    const mainGroupBy = (await tools.get("sqlite_stats_group_by")?.({
      table: "main.sales",
      valueColumn: "price",
      groupByColumn: "category",
      stat: "count",
    })) as { success: boolean; rowCount: number };
    expect(mainGroupBy.success).toBe(true);
    expect(mainGroupBy.rowCount).toBe(3);

    const mainHist = (await tools.get("sqlite_stats_histogram")?.({
      table: "main.sales",
      column: "price",
      buckets: 2,
    })) as { success: boolean; buckets: { count: number }[] };
    expect(mainHist.success).toBe(true);
    expect(mainHist.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);
  });

  it("handles Inf exclusion and 64-bit integer boundary precision in statsHistogram and overflow in statsGroupBy", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE extreme_stats (grp TEXT, val REAL, big_int INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO extreme_stats VALUES ('A', 10.0, 9007199254740995), ('A', 20.0, 9007199254741005), ('B', 30.0, 9007199254741015), ('A', 9e999, 9007199254741015), ('B', -9e999, 9007199254740995)",
    );

    const histInf = (await tools.get("sqlite_stats_histogram")?.({
      table: "extreme_stats",
      column: "val",
      buckets: 2,
    })) as {
      success: boolean;
      buckets: { bucket: number; count: number }[];
    };
    expect(histInf.success).toBe(true);
    // Only the 3 finite values (10, 20, 30) should be counted across buckets; +Inf and -Inf must be excluded
    expect(histInf.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);
    expect(histInf.buckets[0]?.count).toBe(1);
    expect(histInf.buckets[1]?.count).toBe(2);

    const histBigInt = (await tools.get("sqlite_stats_histogram")?.({
      table: "extreme_stats",
      column: "big_int",
      buckets: 2,
    })) as {
      success: boolean;
      buckets: { bucket: number; count: number }[];
    };
    expect(histBigInt.success).toBe(true);
    // All 5 finite 64-bit integer rows must be preserved without losing the min value to IEEE-754 rounding
    expect(histBigInt.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);

    await adapter.executeWriteQuery(
      "CREATE TABLE overflow_groups (grp TEXT, val REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO overflow_groups VALUES ('A', 1e308), ('A', 1e308), ('B', -1e308)",
    );

    const gbAvg = (await tools.get("sqlite_stats_group_by")?.({
      table: "overflow_groups",
      valueColumn: "val",
      groupByColumn: "grp",
      stat: "avg",
    })) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gbAvg.success).toBe(true);
    const avgA = gbAvg.results.find((r) => r["grp"] === "A");
    expect(avgA?.["_mcp_stat_value"]).toBe(1e308);

    const gbSum = (await tools.get("sqlite_stats_group_by")?.({
      table: "overflow_groups",
      valueColumn: "val",
      groupByColumn: "grp",
      stat: "sum",
    })) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gbSum.success).toBe(true);
    const sumA = gbSum.results.find((r) => r["grp"] === "A");
    expect(sumA?.["_mcp_stat_value"]).toBeNull();

    const gbCountOne = (await tools.get("sqlite_stats_group_by")?.({
      table: "sales",
      valueColumn: "1",
      groupByColumn: "category",
      stat: "count",
    })) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gbCountOne.success).toBe(true);
    const fruitCount = gbCountOne.results.find((r) => r["category"] === "Fruit");
    expect(fruitCount?.["_mcp_stat_value"]).toBe(3);

    const gbSumOne = (await tools.get("sqlite_stats_group_by")?.({
      table: "sales",
      valueColumn: "1",
      groupByColumn: "category",
      stat: "sum",
    })) as { success: boolean; code: string };
    expect(gbSumOne.success).toBe(false);
    expect(gbSumOne.code).toBe("VALIDATION_ERROR");
  });

  it("supports Code Mode positional variations and aliases for statsGroupBy and statsHistogram", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const gb2 = (await statsApi["groupBy"]?.("sales", "category")) as {
      success: boolean;
      statistic: string;
      rowCount: number;
    };
    expect(gb2.success).toBe(true);
    expect(gb2.statistic).toBe("count");
    expect(gb2.rowCount).toBe(3);

    const gb3Where = (await statsApi["statsGroupBy"]?.(
      "sales",
      "category",
      "price > 1.0",
    )) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gb3Where.success).toBe(true);
    const fruitFiltered = gb3Where.results.find(
      (r) => r["category"] === "Fruit",
    );
    expect(fruitFiltered?.["_mcp_stat_value"]).toBe(2);

    const gb5Map = (await statsApi["statsGroupBy"]?.(
      "sales",
      "price",
      "category",
      "sum",
      { category: "Fruit" },
    )) as {
      success: boolean;
      rowCount: number;
      results: Record<string, unknown>[];
    };
    expect(gb5Map.success).toBe(true);
    expect(gb5Map.rowCount).toBe(1);
    expect(gb5Map.results[0]?.["_mcp_stat_value"]).toBe(3.5);

    const gb5Opts = (await statsApi["statsGroupBy"]?.(
      "sales",
      "price",
      "category",
      "sum",
      { limit: 2, orderBy: "value", orderDirection: "asc" },
    )) as {
      success: boolean;
      rowCount: number;
    };
    expect(gb5Opts.success).toBe(true);
    expect(gb5Opts.rowCount).toBe(2);

    const hist3Where = (await statsApi["histogram"]?.(
      "sales",
      "price",
      "price > 1.0",
    )) as {
      success: boolean;
      buckets: { count: number }[];
    };
    expect(hist3Where.success).toBe(true);
    expect(hist3Where.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    const hist4Map = (await statsApi["statsHistogram"]?.(
      "sales",
      "price",
      2,
      { category: "Fruit" },
    )) as {
      success: boolean;
      buckets: { count: number }[];
    };
    expect(hist4Map.success).toBe(true);
    expect(hist4Map.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    // Condition map keys like "type", "status", "id", "name", "mode" must NOT be swallowed as tool options
    await adapter.executeWriteQuery(
      "CREATE TABLE typed_items (id INTEGER PRIMARY KEY, type TEXT, status TEXT, grp TEXT, val REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO typed_items (id, type, status, grp, val) VALUES (1, 'A', 'active', 'G1', 10), (2, 'A', 'active', 'G2', 20), (3, 'B', 'inactive', 'G1', 100)",
    );

    const gbTypeMap = (await statsApi["statsGroupBy"]?.(
      "typed_items",
      "val",
      "grp",
      "sum",
      { type: "A" },
    )) as {
      success: boolean;
      rowCount: number;
      results: Record<string, unknown>[];
    };
    expect(gbTypeMap.success).toBe(true);
    expect(gbTypeMap.rowCount).toBe(2);
    const g1Filtered = gbTypeMap.results.find((r) => r["grp"] === "G1");
    expect(g1Filtered?.["_mcp_stat_value"]).toBe(10);

    const histTypeMap = (await statsApi["statsHistogram"]?.(
      "typed_items",
      "val",
      2,
      { type: "A" },
    )) as {
      success: boolean;
      buckets: { count: number }[];
    };
    expect(histTypeMap.success).toBe(true);
    expect(histTypeMap.buckets.reduce((s, b) => s + b.count, 0)).toBe(2);

    const hist3TypeMap = (await statsApi["statsHistogram"]?.(
      "typed_items",
      "val",
      { status: "active" },
      2,
    )) as {
      success: boolean;
      buckets: { count: number }[];
    };
    expect(hist3TypeMap.success).toBe(true);
    expect(hist3TypeMap.buckets.reduce((s, b) => s + b.count, 0)).toBe(2);
  });

  it("handles table.* wildcard normalization, _mcp_stat_value groupBy collision, 64-bit integer group keys, and -0 normalization", async () => {
    const gbTableStarCount = (await tools.get("sqlite_stats_group_by")?.({
      tbl: "sales",
      field: "sales.*",
      group: "category",
      agg: "count",
    })) as {
      success: boolean;
      statistic: string;
      results: Record<string, unknown>[];
    };
    expect(gbTableStarCount.success).toBe(true);
    expect(gbTableStarCount.statistic).toBe("count");
    expect(
      gbTableStarCount.results.find((r) => r["category"] === "Fruit")?.[
        "_mcp_stat_value"
      ],
    ).toBe(3);

    const apiStar = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-star-cnt",
    });
    const cmStarCnt = (await (
      apiStar.createSandboxBindings()["stats"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >
    )["statsGroupBy"]?.({
      tbl: "sales",
      field: "sales.*",
      group: "category",
      agg: "cnt",
    })) as { success: boolean; statistic: string };
    expect(cmStarCnt.success).toBe(true);
    expect(cmStarCnt.statistic).toBe("count");

    const gbTableStarSum = (await tools.get("sqlite_stats_group_by")?.({
      table: "sales",
      column: "sales.*",
      groupBy: "category",
      stat: "sum",
    })) as { success: boolean; code: string };
    expect(gbTableStarSum.success).toBe(false);
    expect(gbTableStarSum.code).toBe("VALIDATION_ERROR");

    await adapter.executeWriteQuery(
      'CREATE TABLE stat_collision ("_mcp_stat_value" TEXT, val REAL, big_grp INTEGER)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO stat_collision VALUES
        ('g_high', 50.0, 9007199254740992),
        ('g_low', -0.0, 9007199254740993)`,
    );

    const gbCollision = (await tools.get("sqlite_stats_group_by")?.({
      table: "stat_collision",
      column: "val",
      groupBy: "_mcp_stat_value",
      stat: "sum",
      orderBy: "value",
      orderDirection: "desc",
    })) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gbCollision.success).toBe(true);
    expect(gbCollision.results[0]?.["_mcp_group_key"]).toBe("g_high");
    expect(gbCollision.results[0]?.["_mcp_stat_value"]).toBe(50);
    expect(gbCollision.results[1]?.["_mcp_group_key"]).toBe("g_low");
    expect(Object.is(gbCollision.results[1]?.["_mcp_stat_value"], -0)).toBe(
      false,
    );
    expect(gbCollision.results[1]?.["_mcp_stat_value"]).toBe(0);

    const gbBigIntGroup = (await tools.get("sqlite_stats_group_by")?.({
      table: "stat_collision",
      column: "val",
      groupBy: "big_grp",
      stat: "count",
      orderBy: "group",
      orderDirection: "asc",
    })) as {
      success: boolean;
      results: Record<string, unknown>[];
    };
    expect(gbBigIntGroup.success).toBe(true);
    expect(gbBigIntGroup.results[0]?.["big_grp"]).toBe("9007199254740992");
    expect(gbBigIntGroup.results[1]?.["big_grp"]).toBe("9007199254740993");
  });

  it("handles statsPercentile and statsCorrelation edge cases (null optionals, BigInt/-0, constant ULP, int64+scale, attached DB & option-key conditions)", async () => {
    await tools.get("sqlite_attach_database")?.({
      path: ":memory:",
      alias: "aux_stats",
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_stats.aux_sales (p INTEGER, q TEXT, x INTEGER, y REAL, c REAL)",
    );
    await adapter.executeWriteQuery(
      `INSERT INTO aux_stats.aux_sales VALUES
        (1, 'a', 9000000000000000001, 1e150, 0.1),
        (1, 'a', 9000000000000000002, 2e150, 0.1),
        (2, 'b', 9000000000000000003, 3e150, 0.1)`,
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-pct-corr",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const pctNulls = (await statsApi["statsPercentile"]?.({
      table: "sales",
      column: "price",
      tableName: null,
      columnName: null,
      whereClause: null,
      percentiles: [-0, 25n, 50n, 75n],
    })) as {
      success: boolean;
      percentiles: { percentile: number; value: number }[];
    };
    expect(pctNulls.success).toBe(true);
    expect(Object.is(pctNulls.percentiles[0]?.percentile, -0)).toBe(false);
    expect(pctNulls.percentiles.map((p) => p.percentile)).toEqual([
      0, 25, 50, 75,
    ]);

    const pctAux = (await statsApi["statsPercentile"]?.(
      "aux_stats",
      "aux_sales",
      "x",
      [50],
    )) as { success: boolean; count: number };
    expect(pctAux.success).toBe(true);
    expect(pctAux.count).toBe(3);

    const pctVariadicCond = (await statsApi["statsPercentile"]?.(
      "aux_stats.aux_sales",
      "x",
      25,
      75,
      { p: 1, q: "a" },
    )) as { success: boolean; count: number };
    expect(pctVariadicCond.success).toBe(true);
    expect(pctVariadicCond.count).toBe(2);

    const pctReorderedCond = (await statsApi["statsPercentile"]?.(
      "aux_stats.aux_sales",
      "x",
      { p: 1, q: "a" },
      [50],
    )) as { success: boolean; count: number };
    expect(pctReorderedCond.success).toBe(true);
    expect(pctReorderedCond.count).toBe(2);

    const corrConst = (await statsApi["statsCorrelation"]?.({
      table: "aux_stats.aux_sales",
      x: "c",
      y: "y",
      tableName: null,
      whereClause: null,
      columns: null,
    })) as { success: boolean; correlation: number | null };
    expect(corrConst.success).toBe(true);
    expect(corrConst.correlation).toBeNull();

    const corrIntScale = (await statsApi["statsCorrelation"]?.(
      "aux_stats",
      "aux_sales",
      "x",
      "y",
    )) as { success: boolean; correlation: number | null };
    expect(corrIntScale.success).toBe(true);
    expect(corrIntScale.correlation).toBe(1);

    const corrQuotedCsv = (await statsApi["statsCorrelation"]?.(
      "sales",
      '"price", "quantity"',
    )) as { success: boolean; correlation: number | null };
    expect(corrQuotedCsv.success).toBe(true);
    expect(typeof corrQuotedCsv.correlation).toBe("number");

    const pctBlankAliases = (await statsApi["statsPercentile"]?.({
      table: "sales",
      tableName: "   ",
      targetColumn: "price",
      columnName: "",
      quantile: [50],
    })) as { success: boolean; count: number };
    expect(pctBlankAliases.success).toBe(true);
    expect(pctBlankAliases.count).toBeGreaterThan(0);

    const pctTrailingAlias = (await statsApi["statsPercentile"]?.(
      "aux_sales",
      "x",
      [50],
      { alias: "aux_stats" },
    )) as { success: boolean; count: number };
    expect(pctTrailingAlias.success).toBe(true);
    expect(pctTrailingAlias.count).toBe(3);

    const corrTrailingAlias = (await statsApi["statsCorrelation"]?.(
      "aux_sales",
      "x",
      "y",
      { alias: "aux_stats" },
    )) as { success: boolean; correlation: number | null };
    expect(corrTrailingAlias.success).toBe(true);
    expect(corrTrailingAlias.correlation).toBe(1);

    const corrBlankTableName = (await statsApi["statsCorrelation"]?.({
      table: "aux_stats.aux_sales",
      x: "x",
      y: "y",
      tableName: "  ",
    })) as { success: boolean; correlation: number | null };
    expect(corrBlankTableName.success).toBe(true);
    expect(corrBlankTableName.correlation).toBe(1);

    await adapter.executeWriteQuery(
      "CREATE TABLE aux_stats.mixed_int_real (v ANY, y INTEGER) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_stats.mixed_int_real VALUES (9007199254740993, 10), (9007199254740992.0, 20), (9007199254740993, 10)",
    );
    const corrMixedIntReal = (await statsApi["statsCorrelation"]?.({
      table: "aux_stats.mixed_int_real",
      targetColumn1: "v",
      targetColumn2: "y",
    })) as { success: boolean; correlation: number | null };
    expect(corrMixedIntReal.success).toBe(true);
    expect(corrMixedIntReal.correlation).toBe(-1);

    const pctSchemaDottedCol = (await statsApi["statsPercentile"]?.({
      schema: "aux_stats",
      column: "aux_sales.x",
      percentiles: [50],
    })) as { success: boolean; column: string; count: number };
    expect(pctSchemaDottedCol.success).toBe(true);
    expect(pctSchemaDottedCol.column).toBe("x");
    expect(pctSchemaDottedCol.count).toBe(3);

    const corrSchemaDottedCols = (await statsApi["statsCorrelation"]?.({
      schema: "aux_stats",
      column1: "aux_sales.x",
      column2: "aux_sales.y",
    })) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrSchemaDottedCols.success).toBe(true);
    expect(corrSchemaDottedCols.column1).toBe("x");
    expect(corrSchemaDottedCols.column2).toBe("y");
    expect(corrSchemaDottedCols.correlation).toBe(1);

    const corrColsAt0WithSchema = (await statsApi["statsCorrelation"]?.(
      ["aux_sales.x", "aux_sales.y"],
      "aux_stats",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrColsAt0WithSchema.success).toBe(true);
    expect(corrColsAt0WithSchema.column1).toBe("x");
    expect(corrColsAt0WithSchema.column2).toBe("y");
    expect(corrColsAt0WithSchema.correlation).toBe(1);

    const corrColsAt0Col2Qualified = (await statsApi["statsCorrelation"]?.(
      ["x", "aux_sales.y"],
      "aux_stats",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrColsAt0Col2Qualified.success).toBe(true);
    expect(corrColsAt0Col2Qualified.column1).toBe("x");
    expect(corrColsAt0Col2Qualified.column2).toBe("y");
    expect(corrColsAt0Col2Qualified.correlation).toBe(1);

    const corrSingleArgCsv = (await statsApi["statsCorrelation"]?.(
      "aux_stats.aux_sales.x, y",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrSingleArgCsv.success).toBe(true);
    expect(corrSingleArgCsv.column1).toBe("x");
    expect(corrSingleArgCsv.column2).toBe("y");
    expect(corrSingleArgCsv.correlation).toBe(1);

    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.p3.tbl" ("col.a" REAL, "col.b" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "dot.p3.tbl" VALUES (1, 10), (2, 20), (3, 30), (4, 40)',
    );

    const pctDottedTblCol = (await statsApi["statsPercentile"]?.(
      "dot.p3.tbl.col.a",
      ['"25"', "'75'"],
    )) as {
      success: boolean;
      column: string;
      count: number;
      percentiles: { percentile: number; value: number }[];
    };
    expect(pctDottedTblCol.success).toBe(true);
    expect(pctDottedTblCol.column).toBe("col.a");
    expect(pctDottedTblCol.count).toBe(4);
    expect(pctDottedTblCol.percentiles).toEqual([
      { percentile: 25, value: 1 },
      { percentile: 75, value: 3 },
    ]);

    const corrDottedTblColPos = (await statsApi["statsCorrelation"]?.(
      "dot.p3.tbl.col.a",
      "col.b",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrDottedTblColPos.success).toBe(true);
    expect(corrDottedTblColPos.column1).toBe("col.a");
    expect(corrDottedTblColPos.column2).toBe("col.b");
    expect(corrDottedTblColPos.correlation).toBe(1);

    const corrDottedCol2Second = (await statsApi["statsCorrelation"]?.(
      "col.a",
      "dot.p3.tbl.col.b",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrDottedCol2Second.success).toBe(true);
    expect(corrDottedCol2Second.column1).toBe("col.a");
    expect(corrDottedCol2Second.column2).toBe("col.b");
    expect(corrDottedCol2Second.correlation).toBe(1);

    const corrTrailingSchemaPos = (await statsApi["statsCorrelation"]?.(
      "aux_sales.x",
      "y",
      "aux_stats",
    )) as {
      success: boolean;
      column1: string;
      column2: string;
      correlation: number | null;
    };
    expect(corrTrailingSchemaPos.success).toBe(true);
    expect(corrTrailingSchemaPos.column1).toBe("x");
    expect(corrTrailingSchemaPos.column2).toBe("y");
    expect(corrTrailingSchemaPos.correlation).toBe(1);

    // Null/blank table/column dotted splitting, 1-element Set/Array unwrap, tuples, and multi-dot attached DB
    await adapter.executeWriteQuery(
      'CREATE TABLE aux_stats."dot.aux" ("col.a" REAL, "col.b" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO aux_stats."dot.aux" VALUES (10, 100), (20, 200), (30, 300)',
    );

    for (const pctCall of [
      statsApi["statsPercentile"]?.({
        table: null,
        column: "sales.price",
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        table: '""',
        column: "sales.price",
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        table: "sales.price",
        column: null,
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        table: "sales.price",
        column: "",
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        table: new Set(["sales.price"]),
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        column: ["sales.price"],
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        table: ["main", "sales"],
        column: "price",
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.(
        new Map<string, unknown>([
          ["table", "sales.price"],
          ["percentiles", [50]],
        ]),
      ),
    ]) {
      const res = (await pctCall) as { success: boolean; column: string };
      expect(res.success).toBe(true);
      expect(res.column).toBe("price");
    }

    for (const pctAuxCall of [
      statsApi["statsPercentile"]?.("aux_stats", "dot.aux.col.a", [50]),
      statsApi["statsPercentile"]?.("dot.aux.col.a", "aux_stats", [50]),
      statsApi["statsPercentile"]?.({
        schema: "aux_stats",
        table: "dot.aux.col.a",
        percentiles: [50],
      }),
      statsApi["statsPercentile"]?.({
        schema: "aux_stats",
        column: "dot.aux.col.a",
        percentiles: [50],
      }),
    ]) {
      const res = (await pctAuxCall) as {
        success: boolean;
        column: string;
        percentiles: { percentile: number; value: number }[];
      };
      expect(res.success).toBe(true);
      expect(res.column).toBe("col.a");
      expect(res.percentiles[0]?.value).toBe(20);
    }

    for (const corrCall of [
      statsApi["statsCorrelation"]?.(["sales", "price", "quantity"]),
      statsApi["statsCorrelation"]?.(new Set(["sales", "price", "quantity"])),
      statsApi["statsCorrelation"]?.(["sales", ["price", "quantity"]]),
      statsApi["statsCorrelation"]?.({
        table: ["sales"],
        column1: new Set(["price"]),
        column2: ["quantity"],
      }),
      statsApi["statsCorrelation"]?.({
        column1: new Set(["sales.price"]),
        column2: ["quantity"],
      }),
      statsApi["statsCorrelation"]?.({
        table: '""',
        column1: "sales.price",
        column2: "quantity",
      }),
      statsApi["statsCorrelation"]?.({
        table: "sales.price",
        column1: null,
        column2: "quantity",
      }),
      statsApi["statsCorrelation"]?.({
        table: "sales.price",
        column1: "quantity",
        column2: null,
      }),
    ]) {
      const res = (await corrCall) as { success: boolean };
      expect(res.success).toBe(true);
    }

    for (const corrAuxCall of [
      statsApi["statsCorrelation"]?.("dot.aux.col.a", "col.b", "aux_stats"),
      statsApi["statsCorrelation"]?.("aux_stats", "dot.aux.col.a", "col.b"),
    ]) {
      const res = (await corrAuxCall) as {
        success: boolean;
        column1: string;
        column2: string;
        correlation: number | null;
      };
      expect(res.success).toBe(true);
      expect(res.column1).toBe("col.a");
      expect(res.column2).toBe("col.b");
      expect(res.correlation).toBe(1);
    }

    // Schema-first, swapped stat, BigInt/string limit, and trailing schema/targetColumn/group options
    const gbMain5 = (await statsApi["statsGroupBy"]?.(
      "main",
      "sales",
      "price",
      "category",
      "sum",
    )) as { success: boolean; rowCount: number };
    expect(gbMain5.success).toBe(true);
    expect(gbMain5.rowCount).toBe(3);

    const gbMain3 = (await statsApi["statsGroupBy"]?.(
      "main",
      "sales",
      "category",
    )) as { success: boolean; statistic: string; rowCount: number };
    expect(gbMain3.success).toBe(true);
    expect(gbMain3.statistic).toBe("count");
    expect(gbMain3.rowCount).toBe(3);

    const gbAux5 = (await statsApi["statsGroupBy"]?.(
      "aux_stats",
      "aux_sales",
      "x",
      "q",
      "min",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbAux5.success).toBe(true);
    expect(
      gbAux5.results.find((r) => r["q"] === "a")?.["_mcp_stat_value"],
    ).toBe("9000000000000000001");

    const gbSwappedStat = (await statsApi["statsGroupBy"]?.(
      "sales",
      "price",
      "sum",
      "category",
      "value",
      "ascending",
      2n,
    )) as { success: boolean; rowCount: number; results: Record<string, unknown>[] };
    expect(gbSwappedStat.success).toBe(true);
    expect(gbSwappedStat.rowCount).toBe(2);
    expect(gbSwappedStat.results[0]?.["category"]).toBe("Vegetable");

    const gbStatFirst = (await statsApi["statsGroupBy"]?.(
      "sales",
      "'avg'",
      "price",
      "category",
      "2",
    )) as { success: boolean; statistic: string; rowCount: number };
    expect(gbStatFirst.success).toBe(true);
    expect(gbStatFirst.statistic).toBe("avg");
    expect(gbStatFirst.rowCount).toBe(2);

    const gbTrailingSchemaGroup = (await statsApi["statsGroupBy"]?.(
      "sales",
      "price",
      { group: "category", stat: "sum", alias: "main", column: 1 },
    )) as { success: boolean; rowCount: number };
    expect(gbTrailingSchemaGroup.success).toBe(true);
    expect(gbTrailingSchemaGroup.rowCount).toBe(3);

    const gbNumericOne = (await statsApi["statsGroupBy"]?.({
      table: "sales",
      column: 1,
      groupBy: "category",
    })) as { success: boolean; rowCount: number };
    expect(gbNumericOne.success).toBe(true);
    expect(gbNumericOne.rowCount).toBe(3);

    const histMain4 = (await statsApi["statsHistogram"]?.(
      "main",
      "sales",
      "price",
      2,
    )) as { success: boolean; buckets: { count: number }[] };
    expect(histMain4.success).toBe(true);
    expect(histMain4.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);

    const histAux4 = (await statsApi["statsHistogram"]?.(
      "aux_stats",
      "aux_sales",
      "p",
      2,
    )) as { success: boolean; buckets: { count: number }[] };
    expect(histAux4.success).toBe(true);
    expect(histAux4.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    const histTrailingOpts = (await statsApi["statsHistogram"]?.("sales", {
      targetColumn: "price",
      count: 2n,
      schema: "main",
    })) as { success: boolean; buckets: { count: number }[] };
    expect(histTrailingOpts.success).toBe(true);
    expect(histTrailingOpts.buckets.length).toBe(2);
  });

  it("handles _mcp_group_key alias collision and NULLS LAST sorting for overflowed aggregates in statsGroupBy", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE alias_collision ("_mcp_group_key" INTEGER, "_mcp_agg_val" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO alias_collision VALUES (10000000000000000, 1e308), (10000000000000000, 1e308), (9007199254740993, 50.0)',
    );

    const gbByGroupAsc = (await tools.get("sqlite_stats_group_by")?.({
      table: "alias_collision",
      targetColumn: "_mcp_agg_val",
      groupByColumn: "_mcp_group_key",
      stat: "count",
      orderBy: "group",
      orderDirection: "asc",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbByGroupAsc.success).toBe(true);
    // Numeric sort order (9007199254740993 < 10000000000000000), not lexicographical TEXT alias order
    expect(gbByGroupAsc.results[0]?.["_mcp_group_key"]).toBe(
      "9007199254740993",
    );
    expect(gbByGroupAsc.results[1]?.["_mcp_group_key"]).toBe(
      "10000000000000000",
    );

    const gbOverflowOrderDesc = (await tools.get("sqlite_stats_group_by")?.({
      table: "alias_collision",
      valueColumn: "_mcp_agg_val",
      groupByColumn: "_mcp_group_key",
      stat: "sum",
      orderBy: "value",
      orderDirection: "desc",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbOverflowOrderDesc.success).toBe(true);
    // Finite group (50) sorts before overflowed NULL group even on DESC
    expect(gbOverflowOrderDesc.results[0]?.["_mcp_stat_value"]).toBe(50);
    expect(gbOverflowOrderDesc.results[1]?.["_mcp_stat_value"]).toBeNull();

    // Unreferenced _mcp_agg_val column must not shadow SELECT alias in ORDER BY ... NULLS LAST
    await adapter.executeWriteQuery(
      'CREATE TABLE unref_agg_col (grp TEXT, val REAL, "_mcp_agg_val" TEXT)',
    );
    await adapter.executeWriteQuery(
      "INSERT INTO unref_agg_col VALUES ('A', NULL, 'not_null'), ('B', 100.0, NULL)",
    );
    const gbUnrefDesc = (await tools.get("sqlite_stats_group_by")?.({
      table: "unref_agg_col",
      column: "val",
      groupBy: "grp",
      stat: "sum",
      orderBy: "value",
      orderDirection: "desc",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbUnrefDesc.success).toBe(true);
    expect(gbUnrefDesc.results[0]?.["grp"]).toBe("B");
    expect(gbUnrefDesc.results[0]?.["_mcp_stat_value"]).toBe(100);
    expect(gbUnrefDesc.results[1]?.["grp"]).toBe("A");
    expect(gbUnrefDesc.results[1]?.["_mcp_stat_value"]).toBeNull();
  });

  it("handles blank alias strings, non-string alias error deduplication, swapped schema/table, and 3-arg attached-DB positional calls", async () => {
    await tools.get("sqlite_attach_database")?.({
      path: ":memory:",
      alias: "aux_p2",
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p2.aux_items (cat TEXT, score REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_p2.aux_items VALUES ('X', 10), ('X', 20), ('Y', 30)",
    );

    // 1. Blank alias strings paired with valid canonical fields
    const gbBlankAliases = (await tools.get("sqlite_stats_group_by")?.({
      table: "sales",
      tableName: "   ",
      column: "price",
      valueColumn: "",
      groupBy: "category",
      groupByColumn: "  ",
      stat: "sum",
      statistic: "",
    })) as { success: boolean; rowCount: number };
    expect(gbBlankAliases.success).toBe(true);
    expect(gbBlankAliases.rowCount).toBe(3);

    const histBlankAliases = (await tools.get("sqlite_stats_histogram")?.({
      table: "sales",
      tableName: "",
      column: "price",
      columnName: "   ",
      buckets: 2,
    })) as { success: boolean; buckets: { count: number }[] };
    expect(histBlankAliases.success).toBe(true);
    expect(histBlankAliases.buckets.length).toBe(2);

    // 2. Non-string alias error deduplication (resolveAliasesMoved)
    const gbBadType = (await tools.get("sqlite_stats_group_by")?.({
      tableName: 123,
      groupByColumn: 456,
    })) as { success: boolean; error: string };
    expect(gbBadType.success).toBe(false);
    // Should not repeat identical error message for both table and tableName
    expect(gbBadType.error.split("expected string, received number").length - 1).toBe(2);

    const histBadType = (await tools.get("sqlite_stats_histogram")?.({
      tableName: 123,
      columnName: 456,
    })) as { success: boolean; error: string };
    expect(histBadType.success).toBe(false);
    expect(histBadType.error.split("expected string, received number").length - 1).toBe(2);

    // 3. Swapped (table, schema) is rejected in direct object calls, accepted in Code Mode
    const gbSwappedDirect = (await tools.get("sqlite_stats_group_by")?.({
      table: "main",
      schema: "sales",
      groupBy: "category",
      stat: "count",
    })) as { success: boolean; code?: string };
    expect(gbSwappedDirect.success).toBe(false);
    expect(gbSwappedDirect.code).toBe("DATABASE_NOT_FOUND");

    const histSwappedDirect = (await tools.get("sqlite_stats_histogram")?.({
      table: "main",
      schema: "sales",
      column: "price",
      buckets: 2,
    })) as { success: boolean; code?: string };
    expect(histSwappedDirect.success).toBe(false);
    expect(histSwappedDirect.code).toBe("DATABASE_NOT_FOUND");

    // 4. Code Mode swapped (table, schema) and 3-arg attached-DB positional calls
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p2",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const gbSwappedObj = (await statsApi["statsGroupBy"]?.({
      table: "main",
      schema: "sales",
      groupBy: "category",
      stat: "count",
    })) as { success: boolean; rowCount: number };
    expect(gbSwappedObj.success).toBe(true);
    expect(gbSwappedObj.rowCount).toBe(3);

    const histSwappedObj = (await statsApi["statsHistogram"]?.({
      table: "main",
      schema: "sales",
      column: "price",
      buckets: 2,
    })) as { success: boolean; buckets: { count: number }[] };
    expect(histSwappedObj.success).toBe(true);
    expect(histSwappedObj.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);

    const gbSwappedPosMain = (await statsApi["statsGroupBy"]?.(
      "sales",
      "main",
      "category",
    )) as { success: boolean; rowCount: number };
    expect(gbSwappedPosMain.success).toBe(true);
    expect(gbSwappedPosMain.rowCount).toBe(3);

    const gbAux3Count = (await statsApi["statsGroupBy"]?.(
      "aux_p2",
      "aux_items",
      "cat",
    )) as { success: boolean; rowCount: number };
    expect(gbAux3Count.success).toBe(true);
    expect(gbAux3Count.rowCount).toBe(2);

    const gbAux3SwappedCount = (await statsApi["statsGroupBy"]?.(
      "aux_items",
      "aux_p2",
      "cat",
    )) as { success: boolean; rowCount: number };
    expect(gbAux3SwappedCount.success).toBe(true);
    expect(gbAux3SwappedCount.rowCount).toBe(2);

    const gbAux3Opts = (await statsApi["statsGroupBy"]?.(
      "aux_p2",
      "aux_items",
      { groupBy: "cat", column: "score", stat: "sum" },
    )) as { success: boolean; rowCount: number };
    expect(gbAux3Opts.success).toBe(true);
    expect(gbAux3Opts.rowCount).toBe(2);

    const histSwappedPosMain = (await statsApi["statsHistogram"]?.(
      "sales",
      "main",
      "price",
      2,
    )) as { success: boolean; buckets: { count: number }[] };
    expect(histSwappedPosMain.success).toBe(true);
    expect(histSwappedPosMain.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);

    const histAuxSwapped4 = (await statsApi["statsHistogram"]?.(
      "aux_items",
      "aux_p2",
      "score",
      2,
    )) as { success: boolean; buckets: { count: number }[] };
    expect(histAuxSwapped4.success).toBe(true);
    expect(histAuxSwapped4.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    const histAux3Opts = (await statsApi["statsHistogram"]?.(
      "aux_p2",
      "aux_items",
      { column: "score", buckets: 2 },
    )) as { success: boolean; buckets: { count: number }[] };
    expect(histAux3Opts.success).toBe(true);
    expect(histAux3Opts.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    const histAux2Opts = (await statsApi["statsHistogram"]?.("aux_p2", {
      table: "aux_items",
      column: "score",
      buckets: 2,
    })) as { success: boolean; buckets: { count: number }[] };
    expect(histAux2Opts.success).toBe(true);
    expect(histAux2Opts.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    // Dotted table.column with condition object/Map/Set/WHERE/limit/sort and keyword-named columns
    await adapter.executeWriteQuery(
      "CREATE TABLE orders_kw (id INTEGER PRIMARY KEY, total REAL, count INTEGER, status TEXT, \"group\" TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO orders_kw (id, total, count, status, \"group\") VALUES (1, 50, 2, 'shipped', 'G1'), (2, 150, 4, 'shipped', 'G1'), (3, 75, 1, 'pending', 'G2')",
    );

    const gbTotalCol = (await statsApi["statsGroupBy"]?.(
      "orders_kw",
      "total",
      "status",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbTotalCol.success).toBe(true);
    expect(
      gbTotalCol.results.find((r) => r["status"] === "shipped")?.[
        "_mcp_stat_value"
      ],
    ).toBe(200);

    const gbCountCol = (await statsApi["statsGroupBy"]?.(
      "orders_kw",
      "count",
      "group",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbCountCol.success).toBe(true);
    expect(
      gbCountCol.results.find((r) => r["group"] === "G1")?.["_mcp_stat_value"],
    ).toBe(6);

    const gbSchemaQualifiedKwCols = (await statsApi["statsGroupBy"]?.(
      "main.orders_kw",
      "count",
      "group",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbSchemaQualifiedKwCols.success).toBe(true);
    expect(
      gbSchemaQualifiedKwCols.results.find((r) => r["group"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(6);

    const gbSchemaFirstKwCols = (await statsApi["statsGroupBy"]?.(
      "main",
      "orders_kw",
      "count",
      "group",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbSchemaFirstKwCols.success).toBe(true);
    expect(
      gbSchemaFirstKwCols.results.find((r) => r["group"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(6);

    const gbStatAt1KwCols = (await statsApi["statsGroupBy"]?.(
      "main.orders_kw",
      "sum",
      "count",
      "group",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbStatAt1KwCols.success).toBe(true);
    expect(
      gbStatAt1KwCols.results.find((r) => r["group"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(6);

    const gbStatAt2KwCols = (await statsApi["statsGroupBy"]?.(
      "main.orders_kw",
      "count",
      "sum",
      "group",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbStatAt2KwCols.success).toBe(true);
    expect(
      gbStatAt2KwCols.results.find((r) => r["group"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(6);

    const gbTotal3Arg = (await statsApi["statsGroupBy"]?.(
      "orders_kw",
      "total",
      "status",
    )) as { success: boolean; statistic: string; rowCount: number };
    expect(gbTotal3Arg.success).toBe(true);
    expect(gbTotal3Arg.statistic).toBe("count");
    expect(gbTotal3Arg.rowCount).toBe(2);

    const gbDottedCondObj = (await statsApi["statsGroupBy"]?.(
      "sales.category",
      { category: "Fruit" },
    )) as { success: boolean; rowCount: number };
    expect(gbDottedCondObj.success).toBe(true);
    expect(gbDottedCondObj.rowCount).toBe(1);

    const gbDottedBadCondObj = (await statsApi["statsGroupBy"]?.(
      "sales.category",
      { nonexistent_col: 1 },
    )) as { success: boolean; code: string };
    expect(gbDottedBadCondObj.success).toBe(false);
    expect(gbDottedBadCondObj.code).toBe("COLUMN_NOT_FOUND");

    const gbDottedWhereLimit = (await statsApi["statsGroupBy"]?.(
      "sales.category",
      "price > 1.0",
      1,
    )) as { success: boolean; rowCount: number };
    expect(gbDottedWhereLimit.success).toBe(true);
    expect(gbDottedWhereLimit.rowCount).toBe(1);

    const gbDottedDir = (await statsApi["statsGroupBy"]?.(
      "sales.category",
      "asc",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbDottedDir.success).toBe(true);
    expect(gbDottedDir.results[0]?.["category"]).toBe("Dairy");

    const gbOuterQuoted = (await statsApi["statsGroupBy"]?.(
      '"sales.category"',
    )) as { success: boolean; rowCount: number };
    expect(gbOuterQuoted.success).toBe(true);
    expect(gbOuterQuoted.rowCount).toBe(3);

    const gbDottedWithSchema = (await statsApi["statsGroupBy"]?.({
      table: "sales.category",
      schema: "main",
    })) as { success: boolean; rowCount: number };
    expect(gbDottedWithSchema.success).toBe(true);
    expect(gbDottedWithSchema.rowCount).toBe(3);

    const histDottedCondBuckets = (await statsApi["statsHistogram"]?.(
      "sales.price",
      { category: "Fruit" },
      2,
    )) as { success: boolean; column: string; buckets: { count: number }[] };
    expect(histDottedCondBuckets.success).toBe(true);
    expect(histDottedCondBuckets.column).toBe("price");
    expect(
      histDottedCondBuckets.buckets.reduce((s, b) => s + b.count, 0),
    ).toBe(3);

    const histDottedBadCond = (await statsApi["statsHistogram"]?.(
      "sales.price",
      { nonexistent_col: 1 },
    )) as { success: boolean; code: string };
    expect(histDottedBadCond.success).toBe(false);
    expect(histDottedBadCond.code).toBe("COLUMN_NOT_FOUND");

    const histOuterQuoted = (await statsApi["statsHistogram"]?.(
      '"sales.price"',
      2,
    )) as { success: boolean; column: string; buckets: { count: number }[] };
    expect(histOuterQuoted.success).toBe(true);
    expect(histOuterQuoted.column).toBe("price");
    expect(histOuterQuoted.buckets.reduce((s, b) => s + b.count, 0)).toBe(5);
  });

  it("handles multi-dot table.column references and per-group int64 exact sum alongside overflowing groups", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.stats2" (id INTEGER PRIMARY KEY, "my.grp" TEXT, "my.val" REAL)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.stats2" ("my.grp", "my.val") VALUES ('G1', 10.5), ('G1', 20.5), ('G2', 5.0)`,
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-multidot",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const gbDot4 = (await statsApi["statsGroupBy"]?.(
      "dot.stats2",
      "my.val",
      "my.grp",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbDot4.success).toBe(true);
    expect(
      gbDot4.results.find((r) => r["my.grp"] === "G1")?.["_mcp_stat_value"],
    ).toBe(31);

    const gbDot5 = (await statsApi["statsGroupBy"]?.(
      "dot.stats2",
      "my.val",
      "my.grp",
      "sum",
      "id > 0",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbDot5.success).toBe(true);
    expect(gbDot5.results.length).toBe(2);

    const gbDot1 = (await statsApi["statsGroupBy"]?.(
      "dot.stats2.my.grp",
    )) as { success: boolean; statistic: string; results: Record<string, unknown>[] };
    expect(gbDot1.success).toBe(true);
    expect(gbDot1.statistic).toBe("count");
    expect(
      gbDot1.results.find((r) => r["my.grp"] === "G1")?.["_mcp_stat_value"],
    ).toBe(2);

    const gbOmittedTblVal = (await statsApi["statsGroupBy"]?.({
      valueColumn: "dot.stats2.my.val",
      groupByColumn: "my.grp",
      stat: "sum",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbOmittedTblVal.success).toBe(true);
    expect(
      gbOmittedTblVal.results.find((r) => r["my.grp"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(31);

    const gbOmittedTblGrp = (await statsApi["statsGroupBy"]?.({
      valueColumn: "my.val",
      groupByColumn: "dot.stats2.my.grp",
      stat: "sum",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbOmittedTblGrp.success).toBe(true);
    expect(
      gbOmittedTblGrp.results.find((r) => r["my.grp"] === "G1")?.[
        "_mcp_stat_value"
      ],
    ).toBe(31);

    const gb2PartVal4 = (await statsApi["statsGroupBy"]?.(
      "sales",
      "sales.price",
      "category",
      "sum",
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(gb2PartVal4.success).toBe(true);
    expect(
      gb2PartVal4.results.find((r) => r["category"] === "Fruit")?.[
        "_mcp_stat_value"
      ],
    ).toBe(3.5);

    const histDot1 = (await statsApi["statsHistogram"]?.(
      "dot.stats2.my.val",
    )) as { success: boolean; column: string; buckets: { count: number }[] };
    expect(histDot1.success).toBe(true);
    expect(histDot1.column).toBe("my.val");
    expect(histDot1.buckets.reduce((s, b) => s + b.count, 0)).toBe(3);

    const histDot2 = (await statsApi["statsHistogram"]?.(
      "dot.stats2.my.val",
      3,
    )) as { success: boolean; column: string; buckets: { count: number }[] };
    expect(histDot2.success).toBe(true);
    expect(histDot2.column).toBe("my.val");
    expect(histDot2.buckets.length).toBe(3);

    const histOmittedTbl = (await statsApi["statsHistogram"]?.({
      column: "dot.stats2.my.val",
      buckets: 3,
    })) as { success: boolean; column: string; buckets: { count: number }[] };
    expect(histOmittedTbl.success).toBe(true);
    expect(histOmittedTbl.column).toBe("my.val");
    expect(histOmittedTbl.buckets.length).toBe(3);

    // Per-group exact 64-bit integer sum when another group overflows int64
    await adapter.executeWriteQuery(
      "CREATE TABLE mixed_int64_overflow (grp TEXT, val INTEGER)",
    );
    await adapter.executeWriteQuery(`
      INSERT INTO mixed_int64_overflow VALUES
      ('exact_big', 9007199254740992),
      ('exact_big', 1),
      ('overflow_big', 9223372036854775807),
      ('overflow_big', 9223372036854775807)
    `);
    const gbMixedOverflow = (await statsApi["statsGroupBy"]?.({
      table: "mixed_int64_overflow",
      valueColumn: "val",
      groupByColumn: "grp",
      stat: "sum",
    })) as { success: boolean; results: Record<string, unknown>[] };
    expect(gbMixedOverflow.success).toBe(true);
    expect(
      gbMixedOverflow.results.find((r) => r["grp"] === "exact_big")?.[
        "_mcp_stat_value"
      ],
    ).toBe("9007199254740993");
    expect(
      typeof gbMixedOverflow.results.find((r) => r["grp"] === "overflow_big")?.[
        "_mcp_stat_value"
      ],
    ).toBe("number");
  });
});
