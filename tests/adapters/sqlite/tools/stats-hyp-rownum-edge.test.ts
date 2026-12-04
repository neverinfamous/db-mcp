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
      test: "ttest_two",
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
      test: "ttest_one",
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
      type: "chi_square",
    })) as {
      success: boolean;
      testType: string;
      statistic: number;
    };
    expect(resChi.success).toBe(true);
    expect(resChi.testType).toBe("chi_square");
    expect(Number.isFinite(resChi.statistic)).toBe(true);

    const hypTool = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_hypothesis");
    for (const [aliasType, canonicalType, extra] of [
      ["two_sample_ttest", "ttest_two", { column2: "dot.hyp.val2" }],
      ["one_sample_ttest", "ttest_one", { populationMean: 15.0 }],
      ["chi_squared", "chi_square", { column: "dot.hyp.grp", groupColumn: "dot.hyp.val1" }],
    ] as const) {
      const directSynonym = (await tools.get("sqlite_stats_hypothesis")?.({
        table: "dot.hyp",
        column: "dot.hyp.val1",
        test: aliasType,
        ...extra,
      })) as { success: boolean; code: string };
      expect(directSynonym.success).toBe(false);
      expect(directSynonym.code).toBe("VALIDATION_ERROR");

      const codeModeRes = (await hypTool?.handler(
        {
          table: "dot.hyp",
          column: "dot.hyp.val1",
          test: aliasType,
          ...extra,
        },
        { scopes: ["read"], isCodeMode: true } as never,
      )) as { success: boolean; testType: string; statistic: number };
      expect(codeModeRes.success).toBe(true);
      expect(codeModeRes.testType).toBe(canonicalType);
      expect(Number.isFinite(codeModeRes.statistic)).toBe(true);
    }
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

  it("handles Set selectColumns, 'desc' column, standalone direction, outer-quoted 3-part refs, and attached DB positional calls in windowRank and windowLagLead", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p8-edge",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await adapter.executeWriteQuery(
      `CREATE TABLE p8_edge (id INTEGER PRIMARY KEY, "desc" TEXT, val INTEGER)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO p8_edge VALUES
        (1, 'g1', 100),
        (2, 'g1', 200),
        (3, 'g2', 150),
        (4, 'g2', 300)
    `);

    // 1. Quoted column named "desc" as partitionBy does not falsely swap with orderBy, and Set selectColumns works
    const rankDescPart = (await statsApi["windowRank"]?.(
      "p8_edge",
      "val",
      '"desc"',
      "DESC",
      new Set(["id", "desc", "val"]),
    )) as {
      success: boolean;
      rows: { id: number; desc: string; val: number; rank: number }[];
    };
    expect(rankDescPart.success).toBe(true);
    expect(rankDescPart.rows[0]).toEqual({
      id: 2,
      desc: "g1",
      val: 200,
      rank: 1,
    });
    expect(rankDescPart.rows[2]).toEqual({
      id: 4,
      desc: "g2",
      val: 300,
      rank: 1,
    });

    const lagDescPart = (await statsApi["windowLagLead"]?.(
      "p8_edge",
      "val",
      "id",
      "DESC",
      "lead",
      1,
      -1,
      '"desc"',
      new Set(["id", "desc", "val"]),
    )) as {
      success: boolean;
      rows: { id: number; desc: string; val: number; lead_value: number }[];
    };
    expect(lagDescPart.success).toBe(true);
    expect(lagDescPart.rows[0]).toEqual({
      id: 2,
      desc: "g1",
      val: 200,
      lead_value: 100,
    });
    expect(lagDescPart.rows[1]).toEqual({
      id: 1,
      desc: "g1",
      val: 100,
      lead_value: -1,
    });

    // 2. Outer-quoted schema.table and outer-quoted 3-part schema.table.column
    const outerQuotedRank = (await statsApi["windowRank"]?.({
      table: '"main.p8_edge"',
      orderBy: '"main.p8_edge.val" DESC',
      partitionBy: '"main.p8_edge.desc"',
      selectColumns: ['"main.p8_edge.id"', '"main.p8_edge.val"'],
    })) as {
      success: boolean;
      rows: { id: number; val: number; rank: number }[];
    };
    expect(outerQuotedRank.success).toBe(true);
    expect(outerQuotedRank.rows[0]?.id).toBe(2);

    const outerQuotedLag = (await statsApi["windowLagLead"]?.({
      table: '"main.p8_edge"',
      column: '"main.p8_edge.val"',
      orderBy: '"main.p8_edge.id" ASC',
      partitionBy: '"main.p8_edge.desc"',
      selectColumns: ['"main.p8_edge.id"', '"main.p8_edge.val"'],
    })) as {
      success: boolean;
      rows: { id: number; val: number; lag_value: number | null }[];
    };
    expect(outerQuotedLag.success).toBe(true);
    expect(outerQuotedLag.rows[1]?.lag_value).toBe(100);

    // 3. Attached database positional schema-first calls and trailing { alias } option
    adapter.getDatabase().exec("ATTACH DATABASE ':memory:' AS att_s8");
    try {
      await adapter.executeWriteQuery(
        `CREATE TABLE att_s8.sales_s8 (id INTEGER PRIMARY KEY, region TEXT, revenue INTEGER)`,
      );
      await adapter.executeWriteQuery(`
        INSERT INTO att_s8.sales_s8 VALUES
          (1, 'East', 500),
          (2, 'East', 300),
          (3, 'West', 700)
      `);

      const attRankAlias = (await statsApi["windowRank"]?.(
        "sales_s8",
        "revenue DESC",
        { alias: "att_s8" },
      )) as { success: boolean; rows: { id: number; rank: number }[] };
      expect(attRankAlias.success).toBe(true);
      expect(attRankAlias.rows[0]?.id).toBe(3);

      const attRankPos3 = (await statsApi["windowRank"]?.(
        "att_s8",
        "sales_s8",
        "revenue DESC",
      )) as { success: boolean; rows: { id: number; rank: number }[] };
      expect(attRankPos3.success).toBe(true);
      expect(attRankPos3.rows[0]?.id).toBe(3);

      const attRankPos4 = (await statsApi["windowRank"]?.(
        "att_s8",
        "sales_s8",
        "revenue DESC",
        "region",
      )) as { success: boolean; rows: { id: number; rank: number }[] };
      expect(attRankPos4.success).toBe(true);
      expect(attRankPos4.rows[0]?.id).toBe(1);

      const attLagAlias = (await statsApi["windowLagLead"]?.(
        "sales_s8",
        "revenue",
        "id ASC",
        { alias: "att_s8" },
      )) as {
        success: boolean;
        rows: { id: number; lag_value: number | null }[];
      };
      expect(attLagAlias.success).toBe(true);
      expect(attLagAlias.rows[1]?.lag_value).toBe(500);

      const attLagPos4 = (await statsApi["windowLagLead"]?.(
        "att_s8",
        "sales_s8",
        "revenue",
        "id ASC",
      )) as {
        success: boolean;
        rows: { id: number; lag_value: number | null }[];
      };
      expect(attLagPos4.success).toBe(true);
      expect(attLagPos4.rows[1]?.lag_value).toBe(500);

      const attLagPos5 = (await statsApi["windowLagLead"]?.(
        "att_s8",
        "sales_s8",
        "revenue",
        "id ASC",
        "lead",
      )) as {
        success: boolean;
        rows: { id: number; lead_value: number | null }[];
      };
      expect(attLagPos5.success).toBe(true);
      expect(attLagPos5.rows[0]?.lead_value).toBe(300);

      // 4. Attached DB, swapped (table, schema), dotted table.column, and _mcp_*_ internal alias collision in windowRowNumber & statsHypothesis
      const attRnPos3 = (await statsApi["windowRowNumber"]?.(
        "att_s8",
        "sales_s8",
        "revenue DESC",
      )) as { success: boolean; rows: { id: number; row_number: number }[] };
      expect(attRnPos3.success).toBe(true);
      expect(attRnPos3.rows[0]?.id).toBe(3);

      const attRnPos4 = (await statsApi["windowRowNumber"]?.(
        "att_s8",
        "sales_s8",
        "revenue DESC",
        "region",
      )) as { success: boolean; rows: { id: number; row_number: number }[] };
      expect(attRnPos4.success).toBe(true);
      expect(attRnPos4.rows[0]?.id).toBe(1);

      const swappedRn = (await statsApi["windowRowNumber"]?.(
        "sales",
        "main",
        "price DESC",
        { limit: 2 },
      )) as { success: boolean; rows: { price: number; row_number: number }[] };
      expect(swappedRn.success).toBe(true);
      expect(swappedRn.rows[0]?.price).toBe(30.0);

      const dottedRn = (await statsApi["windowRowNumber"]?.(
        "sales.price DESC",
        { limit: 2 },
      )) as { success: boolean; rows: { price: number; row_number: number }[] };
      expect(dottedRn.success).toBe(true);
      expect(dottedRn.rows[0]?.price).toBe(30.0);

      const swappedHyp = (await statsApi["statsHypothesis"]?.(
        "sales",
        "main",
        "price",
        "ttest_one",
        20,
      )) as { success: boolean; testType: string };
      expect(swappedHyp.success).toBe(true);
      expect(swappedHyp.testType).toBe("ttest_one");

      const dottedHyp = (await statsApi["statsHypothesis"]?.(
        "sales.price",
        "ttest_one",
        20,
      )) as { success: boolean; testType: string };
      expect(dottedHyp.success).toBe(true);
      expect(dottedHyp.testType).toBe("ttest_one");

      const attHyp = (await statsApi["statsHypothesis"]?.(
        "att_s8",
        "sales_s8",
        "revenue",
        "ttest_one",
        500,
      )) as { success: boolean; statistic: number };
      expect(attHyp.success).toBe(true);
      expect(attHyp.statistic).toBe(0);

      await adapter.executeWriteQuery(
        `CREATE TABLE mcp_alias_coll (id INTEGER PRIMARY KEY, "_mcp_row_number_" TEXT, "_mcp_rank_" TEXT, "_mcp_lag_value_" TEXT, "_mcp_running_total_" TEXT, "_mcp_moving_avg_" TEXT, val INTEGER)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO mcp_alias_coll VALUES (1, 'x', 'y', 'z', 'u', 'v', 10), (2, 'a', 'b', 'c', 'd', 'e', 20)`,
      );
      const collRn = (await statsApi["windowRowNumber"]?.({
        table: "mcp_alias_coll",
        orderBy: "val DESC",
      })) as {
        success: boolean;
        rows: { id: number; _mcp_row_number_: string; row_number: number }[];
      };
      expect(collRn.success).toBe(true);
      expect(collRn.rows[0]?.row_number).toBe(1);
      expect(collRn.rows[0]?._mcp_row_number_).toBe("a");
      expect(collRn.rows[1]?.row_number).toBe(2);
    } finally {
      adapter.getDatabase().exec("DETACH DATABASE att_s8");
    }
  });

  it("promotes positional orderBy and partitionBy when trailing options carry explicit undefined keys", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-undef-opts",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    await adapter.executeWriteQuery(
      "CREATE TABLE undef_opts_items (id INTEGER PRIMARY KEY, grp TEXT, score INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO undef_opts_items VALUES (1, 'A', 10), (2, 'A', 30), (3, 'B', 20)",
    );

    const rnRes = (await statsApi["windowRowNumber"]?.(
      "undef_opts_items",
      "score DESC",
      "grp",
      { partitionBy: undefined, limit: 2 },
    )) as { success: boolean; rows: { id: number; row_number: number }[] };
    expect(rnRes.success).toBe(true);
    expect(rnRes.rows).toHaveLength(2);

    const rankRes = (await statsApi["windowRank"]?.(
      "undef_opts_items",
      "score DESC",
      "grp",
      { partitionBy: undefined, limit: 2 },
    )) as { success: boolean; rows: { id: number; rank: number }[] };
    expect(rankRes.success).toBe(true);
    expect(rankRes.rows).toHaveLength(2);
  });
});



