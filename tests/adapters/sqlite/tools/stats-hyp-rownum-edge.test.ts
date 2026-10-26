/**
 * Edge-Case & Code Mode Positional Tests for statsHypothesis and windowRowNumber
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Statistics Hypothesis & Window RowNumber Edge Cases", () => {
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
      (1, 'Apple', 'Fruit', 10.0, 20),
      (2, 'Banana', 'Fruit', 20.0, 40),
      (3, 'Orange', 'Fruit', 30.0, 60),
      (4, 'Carrot', 'Vegetable', 15.0, 25),
      (5, 'Broccoli', 'Vegetable', 25.0, 35)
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

  it("handles unquoted table-qualified columns on dotted tables and extended testType aliases in statsHypothesis", async () => {
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.hyp" ("my.id" INTEGER PRIMARY KEY, "val1" REAL, "val2" REAL, "grp" TEXT)',
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.hyp" VALUES (1, 10.0, 20.0, 'A'), (2, 15.0, 25.0, 'B'), (3, 20.0, 30.0, 'A'), (4, 25.0, 35.0, 'B')`,
    );

    const resTwo = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "dot.hyp",
      column: "dot.hyp.val1",
      column2: "dot.hyp.val2",
      test: "two_sample_ttest",
    })) as {
      success: boolean;
      testType: string;
      statistic: number;
    };
    expect(resTwo.success).toBe(true);
    expect(resTwo.testType).toBe("ttest_two");
    expect(Number.isFinite(resTwo.statistic)).toBe(true);

    const resOne = (await tools.get("sqlite_stats_hypothesis")?.({
      tableName: "dot.hyp",
      col: "dot.hyp.val1",
      test: "one_sample_ttest",
      populationMean: 15.0,
    })) as {
      success: boolean;
      testType: string;
      statistic: number;
    };
    expect(resOne.success).toBe(true);
    expect(resOne.testType).toBe("ttest_one");
    expect(Number.isFinite(resOne.statistic)).toBe(true);

    const resChi = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "dot.hyp",
      column: "dot.hyp.grp",
      groupColumn: "dot.hyp.val1",
      type: "chi_squared",
    })) as {
      success: boolean;
      testType: string;
      statistic: number;
    };
    expect(resChi.success).toBe(true);
    expect(resChi.testType).toBe("chi_square");
    expect(Number.isFinite(resChi.statistic)).toBe(true);
  });

  it("supports direction/orderDirection aliases and swapped positional (table, partitionBy, { orderBy }) in windowRowNumber", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const dirRes = (await statsApi["windowRowNumber"]?.({
      table: "sales",
      orderColumn: "price",
      direction: "DESC",
      partitionColumn: "category",
      selectColumns: ["id", "category", "price"],
    })) as {
      success: boolean;
      rows: { id: number; category: string; price: number; row_number: number }[];
    };
    expect(dirRes.success).toBe(true);
    const fruitRows = dirRes.rows.filter((r) => r.category === "Fruit");
    expect(fruitRows[0]?.price).toBe(30.0);
    expect(fruitRows[0]?.row_number).toBe(1);
    expect(fruitRows[2]?.price).toBe(10.0);
    expect(fruitRows[2]?.row_number).toBe(3);

    const swappedOptsRes = (await statsApi["windowRowNumber"]?.(
      "sales",
      "category",
      { orderBy: "price DESC", selectColumns: ["id", "category", "price"] },
    )) as {
      success: boolean;
      rows: { id: number; category: string; price: number; row_number: number }[];
    };
    expect(swappedOptsRes.success).toBe(true);
    const swappedFruit = swappedOptsRes.rows.filter(
      (r) => r.category === "Fruit",
    );
    expect(swappedFruit[0]?.price).toBe(30.0);
    expect(swappedFruit[0]?.row_number).toBe(1);
    const swappedVeg = swappedOptsRes.rows.filter(
      (r) => r.category === "Vegetable",
    );
    expect(swappedVeg[0]?.price).toBe(25.0);
    expect(swappedVeg[0]?.row_number).toBe(1);
  });

  it("handles opposing 64-bit integer columns and subnormal float stdDev in statsHypothesis ttest_two", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE int64_ttest (id INTEGER PRIMARY KEY, big_pos INTEGER, big_neg INTEGER, tiny1 REAL, tiny2 REAL)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO int64_ttest VALUES
        (1, 9007199254740991, -9007199254740991, 1e-200, 2e-200),
        (2, 9007199254740992, -9007199254740992, 2e-200, 4e-200),
        (3, 9007199254740993, -9007199254740993, 4e-200, 7e-200),
        (4, 9007199254740995, -9007199254740995, 5e-200, 9e-200)
    `);

    const oppRes = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "int64_ttest",
      testType: "ttest_two",
      column: "big_pos",
      column2: "big_neg",
    })) as {
      success: boolean;
      statistic: number;
      details: {
        group1: { mean: number; variance: number; n: number };
        group2: { mean: number; variance: number; n: number };
      };
    };
    expect(oppRes.success).toBe(true);
    expect(oppRes.statistic).toBeGreaterThan(0);
    expect(oppRes.details.group1.variance).toBeCloseTo(2.9166666667, 5);
    expect(oppRes.details.group2.variance).toBeCloseTo(2.9166666667, 5);

    const tinyRes = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "int64_ttest",
      testType: "ttest_two",
      column: "tiny1",
      column2: "tiny2",
    })) as {
      success: boolean;
      statistic: number;
      details: {
        group1: { variance: number; stdDev?: number };
        group2: { variance: number; stdDev?: number };
      };
    };
    expect(tinyRes.success).toBe(true);
    expect(tinyRes.details.group1.variance).toBe(0);
    expect(tinyRes.details.group1.stdDev).toBeGreaterThan(0);
    expect(tinyRes.details.group2.stdDev).toBeGreaterThan(0);
  });

  it("supports schema/where/cross-column aliases and Code Mode CSV/JSON columns + trailing options in statsHypothesis", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-hyp",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    // Where object convenience filter + schema alias + cross-aliased groupColumn/column2
    const chiRes = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "sales",
      schema: "main",
      testType: "chi_square",
      column: "category",
      column2: "product",
      where: { category: ["Fruit", "Vegetable"] },
    })) as { success: boolean; statistic: number };
    expect(chiRes.success).toBe(true);

    const ttestGroupAlias = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "sales",
      database: "main",
      testType: "ttest_two",
      column: "price",
      groupColumn: "quantity",
    })) as { success: boolean; statistic: number };
    expect(ttestGroupAlias.success).toBe(true);

    // Code Mode CSV columns string and trailing options object
    const cmCsvTtest = (await statsApi["statsHypothesis"]?.(
      "sales",
      "ttest_two",
      "price, quantity",
      {
        schema: "main",
        where: { category: ["Fruit", "Vegetable"] },
      },
    )) as { success: boolean; statistic: number };
    expect(cmCsvTtest.success).toBe(true);

    const cmJsonChi = (await statsApi["statsHypothesis"]?.(
      "sales",
      '["category", "product"]',
      { testType: "chi_square", db: "main" },
    )) as { success: boolean; statistic: number };
    expect(cmJsonChi.success).toBe(true);

    const cmTtestOneTrailing = (await statsApi["statsHypothesis"]?.(
      "sales",
      "ttest_one",
      "price",
      {
        expectedMean: 20,
        where: { category: "Fruit" },
      },
    )) as {
      success: boolean;
      details: { expectedMean: number; sampleSize: number };
    };
    expect(cmTtestOneTrailing.success).toBe(true);
    expect(cmTtestOneTrailing.details.expectedMean).toBe(20);
    expect(cmTtestOneTrailing.details.sampleSize).toBe(3);
  });

  it("supports rowid aliasing, table.* wildcards, 64-bit integer precision, schema aliases, and rejects empty selectColumns in windowRowNumber", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-win",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await adapter.executeWriteQuery(
      `CREATE TABLE win_int64 (id INTEGER PRIMARY KEY, big_pos INTEGER, label TEXT)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO win_int64 VALUES
        (10, 9007199254740993, 'A'),
        (20, -9007199254740993, 'B')
    `);

    // 1. Rejects empty selectColumns array/string
    const emptyArr = (await tools.get("sqlite_window_row_number")?.({
      table: "win_int64",
      orderBy: "id",
      selectColumns: [],
    })) as { success: boolean };
    expect(emptyArr.success).toBe(false);

    const emptyStr = (await tools.get("sqlite_window_row_number")?.({
      table: "win_int64",
      orderBy: "id",
      selectColumns: "   ",
    })) as { success: boolean };
    expect(emptyStr.success).toBe(false);

    // 2. Preserves 64-bit integers outside Number.MAX_SAFE_INTEGER as exact strings and aliases rowid properly
    const rowidAndInt64 = (await tools.get("sqlite_window_row_number")?.({
      table: "win_int64",
      schema: "main",
      orderBy: "id ASC",
      selectColumns: ["rowid", "big_pos"],
    })) as {
      success: boolean;
      rows: { rowid: number; big_pos: string; row_number: number }[];
    };
    expect(rowidAndInt64.success).toBe(true);
    expect(rowidAndInt64.rows[0]?.rowid).toBe(10);
    expect(rowidAndInt64.rows[0]?.big_pos).toBe("9007199254740993");
    expect(rowidAndInt64.rows[1]?.big_pos).toBe("-9007199254740993");

    // 3. Supports table.* and main.table.* wildcards and Code Mode trailing schema option
    const wildcardRes = (await statsApi["windowRowNumber"]?.(
      "win_int64",
      "id ASC",
      {
        schema: "main",
        selectColumns: ["win_int64.*"],
      },
    )) as {
      success: boolean;
      rows: { id: number; label: string; row_number: number }[];
    };
    expect(wildcardRes.success).toBe(true);
    expect(wildcardRes.rows).toHaveLength(2);
  });

  it("supports 64-bit integer precision, schema-first positional args, NULLS FIRST/LAST + orderDirection, and rejects empty selectColumns in windowRank and windowLagLead", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-rank-lag",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await adapter.executeWriteQuery(
      `CREATE TABLE win_rank_lag (id INTEGER PRIMARY KEY, big_pos INTEGER, label TEXT)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO win_rank_lag VALUES
        (10, 9007199254740993, 'A'),
        (20, -9007199254740993, 'B'),
        (30, NULL, 'A')
    `);

    // 1. Rejects empty selectColumns array/string in both windowRank and windowLagLead
    const emptyRank = (await tools.get("sqlite_window_rank")?.({
      table: "win_rank_lag",
      orderBy: "id",
      selectColumns: [],
    })) as { success: boolean };
    expect(emptyRank.success).toBe(false);

    const emptyLag = (await tools.get("sqlite_window_lag_lead")?.({
      table: "win_rank_lag",
      column: "big_pos",
      orderBy: "id",
      selectColumns: "   ",
    })) as { success: boolean };
    expect(emptyLag.success).toBe(false);

    // 2. Preserves 64-bit integer precision and supports schema-first positional calls in Code Mode
    const rankRes = (await statsApi["windowRank"]?.(
      "main",
      "win_rank_lag",
      "id ASC",
      ["rowid", "big_pos"],
    )) as {
      success: boolean;
      rows: { rowid: number; big_pos: string | null; rank: number }[];
    };
    expect(rankRes.success).toBe(true);
    expect(rankRes.rows[0]?.rowid).toBe(10);
    expect(rankRes.rows[0]?.big_pos).toBe("9007199254740993");
    expect(rankRes.rows[1]?.big_pos).toBe("-9007199254740993");

    const lagRes = (await statsApi["windowLagLead"]?.(
      "main",
      "win_rank_lag",
      "big_pos",
      "big_pos NULLS LAST",
      {
        orderDirection: "DESC",
        selectColumns: ["id", "big_pos"],
      },
    )) as {
      success: boolean;
      rows: { id: number; big_pos: string | null; lag_value: string | null }[];
    };
    expect(lagRes.success).toBe(true);
    expect(lagRes.rows[0]?.big_pos).toBe("9007199254740993");
    expect(lagRes.rows[0]?.lag_value).toBeNull();
    expect(lagRes.rows[1]?.big_pos).toBe("-9007199254740993");
    expect(lagRes.rows[1]?.lag_value).toBe("9007199254740993");
    expect(lagRes.rows[2]?.big_pos).toBeNull();
    expect(lagRes.rows[2]?.lag_value).toBe("-9007199254740993");

    // 3. Supports BigInt defaultValue in windowLagLead (both safe and 64-bit integer outside MAX_SAFE_INTEGER)
    const lagSafeBigDefault = (await statsApi["windowLagLead"]?.(
      "win_rank_lag",
      "big_pos",
      "id ASC",
      "lag",
      1,
      42n,
    )) as {
      success: boolean;
      rows: { id: number; lag_value: number | string | null }[];
    };
    expect(lagSafeBigDefault.success).toBe(true);
    expect(lagSafeBigDefault.rows[0]?.lag_value).toBe(42);

    const lagInt64BigDefault = (await statsApi["windowLagLead"]?.(
      "win_rank_lag",
      "big_pos",
      "id ASC",
      {
        defaultValue: 9007199254740993n,
        selectColumns: ["id"],
      },
    )) as {
      success: boolean;
      rows: { id: number; lag_value: number | string | null }[];
    };
    expect(lagInt64BigDefault.success).toBe(true);
    expect(lagInt64BigDefault.rows[0]?.lag_value).toBe("9007199254740993");
  });

  it("handles Set columns, schema-first 2-col arrays, 64-bit BigInt/string expectedMean in statsHypothesis, and 'desc' column + standalone direction + Set selectColumns in windowRowNumber", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p7-edge",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await adapter.executeWriteQuery(
      `CREATE TABLE p7_edge (id INTEGER PRIMARY KEY, "desc" INTEGER, "asc" INTEGER)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO p7_edge VALUES
        (1, 9223372036854775797, 10),
        (2, 9223372036854775799, 20),
        (3, 9223372036854775803, 30),
        (4, 9223372036854775807, 40)
    `);

    // 1. windowRowNumber on column named "desc" with direction: "DESC"
    const descColRn = (await statsApi["windowRowNumber"]?.({
      table: "p7_edge",
      orderBy: "desc",
      direction: "DESC",
      selectColumns: ["id", "desc"],
    })) as {
      success: boolean;
      rows: { id: number; desc: string; row_number: number }[];
    };
    expect(descColRn.success).toBe(true);
    expect(descColRn.rows[0]?.id).toBe(4);
    expect(descColRn.rows[0]?.desc).toBe("9223372036854775807");
    expect(descColRn.rows[3]?.id).toBe(1);

    // 2. windowRowNumber positional standalone direction ("sales", "price", "DESC") and Set selectColumns
    const posDirRn = (await statsApi["windowRowNumber"]?.(
      "sales",
      "price",
      "DESC",
      new Set(["id", "product", "price"]),
    )) as {
      success: boolean;
      rows: { id: number; product: string; price: number; row_number: number }[];
    };
    expect(posDirRn.success).toBe(true);
    expect(posDirRn.rows[0]?.price).toBe(30.0);
    expect(posDirRn.rows[0]?.row_number).toBe(1);

    // 3. statsHypothesis with Set for columns (object & positional) and schema-first 2-col array
    const hypSetObj = (await statsApi["statsHypothesis"]?.({
      table: "sales",
      columns: new Set(["price", "quantity"]),
      testType: "ttest_two",
    })) as { success: boolean; testType: string; statistic: number };
    expect(hypSetObj.success).toBe(true);
    expect(hypSetObj.testType).toBe("ttest_two");

    const hypSetPos = (await statsApi["statsHypothesis"]?.(
      "sales",
      new Set(["price", "quantity"]),
      "ttest_two",
    )) as { success: boolean; testType: string; statistic: number };
    expect(hypSetPos.success).toBe(true);
    expect(hypSetPos.statistic).toBeCloseTo(hypSetObj.statistic, 10);

    const hypSchemaTwoCol = (await statsApi["statsHypothesis"]?.(
      "main",
      "sales",
      ["price", "quantity"],
      "ttest_two",
    )) as { success: boolean; testType: string; statistic: number };
    expect(hypSchemaTwoCol.success).toBe(true);
    expect(hypSchemaTwoCol.statistic).toBeCloseTo(hypSetObj.statistic, 10);

    // 4. statsHypothesis ttest_one with 64-bit BigInt and exact decimal string expectedMean near MAX_INT64
    const hypBigIntMean = (await statsApi["statsHypothesis"]?.({
      table: "p7_edge",
      column: "desc",
      testType: "ttest_one",
      expectedMean: 9223372036854775800n,
    })) as { success: boolean; statistic: number; pValue: number };
    expect(hypBigIntMean.success).toBe(true);
    expect(hypBigIntMean.statistic).toBeGreaterThan(0);

    const hypExactDecimalMean = (await statsApi["statsHypothesis"]?.({
      table: "p7_edge",
      column: "desc",
      testType: "ttest_one",
      expectedMean: "9223372036854775801.5",
    })) as { success: boolean; statistic: number; pValue: number };
    expect(hypExactDecimalMean.success).toBe(true);
    expect(Math.abs(hypExactDecimalMean.statistic)).toBeLessThan(1e-12);
    expect(hypExactDecimalMean.pValue).toBeCloseTo(1, 10);
  });
});



