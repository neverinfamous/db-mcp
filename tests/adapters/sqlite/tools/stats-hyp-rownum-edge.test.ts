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
});
