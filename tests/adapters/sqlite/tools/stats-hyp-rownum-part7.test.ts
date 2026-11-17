/**
 * Part 7 Stress Test Edge Cases for statsHypothesis and windowRowNumber
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("statsHypothesis & windowRowNumber Part 7 Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE test_products (
        id INTEGER PRIMARY KEY,
        name TEXT,
        category TEXT,
        price REAL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO test_products (id, name, category, price) VALUES
      (1, 'Laptop', 'electronics', 999.99),
      (2, 'Mouse', 'electronics', 29.99),
      (3, 'Desk', 'furniture', 299.99),
      (4, 'Chair', 'furniture', 199.99)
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

  it("handles mixed 64-bit INTEGER and REAL values near 2^53 without false zero-variance in statsHypothesis", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE mixed_int_real (id INTEGER PRIMARY KEY, c1 NUMERIC, c2 NUMERIC)`,
    );
    await adapter.executeWriteQuery(`
      INSERT INTO mixed_int_real VALUES
        (1, 9007199254740993, 10),
        (2, 9007199254740992.0, 20),
        (3, 9007199254740992.0, 30)
    `);

    const oneRes = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "mixed_int_real",
      column: "c1",
      testType: "ttest_one",
      expectedMean: 9007199254740992,
    })) as {
      success: boolean;
      statistic: number;
      details: { sampleStdDev: number; sampleSize: number };
    };
    expect(oneRes.success).toBe(true);
    expect(oneRes.details.sampleSize).toBe(3);
    expect(oneRes.details.sampleStdDev).toBeCloseTo(Math.sqrt(1 / 3), 6);
    expect(oneRes.statistic).toBeCloseTo(1, 6);

    // Direct MCP must reject string expectedMean; Code Mode accepts & preserves precision
    const directStringMean = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "mixed_int_real",
      column: "c1",
      testType: "ttest_one",
      expectedMean: "9007199254740992",
    })) as { success: boolean; code: string };
    expect(directStringMean.success).toBe(false);
    expect(directStringMean.code).toBe("VALIDATION_ERROR");

    const hypDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_hypothesis");
    const codeModeMean = (await hypDef?.handler(
      {
        table: "mixed_int_real",
        column: "c1",
        testType: "ttest_one",
        expectedMean: "9007199254740992",
      },
      { scopes: ["read"], isCodeMode: true } as never,
    )) as {
      success: boolean;
      statistic: number;
      details: { sampleStdDev: number; sampleSize: number };
    };
    expect(codeModeMean.success).toBe(true);
    expect(codeModeMean.details.sampleSize).toBe(3);
    expect(codeModeMean.statistic).toBeCloseTo(1, 6);

    const twoRes = (await tools.get("sqlite_stats_hypothesis")?.({
      table: "mixed_int_real",
      column: "c1",
      column2: "c2",
      testType: "ttest_two",
    })) as {
      success: boolean;
      details: {
        group1: { variance: number; n: number };
        group2: { variance: number; n: number };
      };
    };
    expect(twoRes.success).toBe(true);
    expect(twoRes.details.group1.variance).toBeCloseTo(1 / 3, 6);
    expect(twoRes.details.group2.variance).toBeCloseTo(100, 6);
  });

  it("supports quoted testType, omitted table with dotted columns, and schema+dotted positional forms in statsHypothesis", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-hyp-p7",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const quotedObj = (await statsApi["statsHypothesis"]?.({
      table: "test_products",
      column: "price",
      testType: "'ttest_one'",
      expectedMean: 100,
    })) as { success: boolean; testType: string };
    expect(quotedObj.success).toBe(true);
    expect(quotedObj.testType).toBe("ttest_one");

    const quotedPos = (await statsApi["statsHypothesis"]?.(
      "test_products",
      "price",
      '"ttest_one"',
      100,
    )) as { success: boolean; testType: string };
    expect(quotedPos.success).toBe(true);
    expect(quotedPos.testType).toBe("ttest_one");

    const omittedTblCols = (await statsApi["statsHypothesis"]?.({
      columns: ["test_products.price", "test_products.id"],
      testType: "ttest_two",
    })) as { success: boolean; testType: string };
    expect(omittedTblCols.success).toBe(true);
    expect(omittedTblCols.testType).toBe("ttest_two");

    const posCols0 = (await statsApi["statsHypothesis"]?.(
      ["test_products.price", "test_products.id"],
      "ttest_two",
    )) as { success: boolean; testType: string };
    expect(posCols0.success).toBe(true);

    const posSchemaCols = (await statsApi["statsHypothesis"]?.(
      "main",
      ["test_products.price", "test_products.id"],
      "ttest_two",
    )) as { success: boolean; testType: string };
    expect(posSchemaCols.success).toBe(true);

    const posColsSchema = (await statsApi["statsHypothesis"]?.(
      ["test_products.price", "test_products.id"],
      "main",
      "ttest_two",
    )) as { success: boolean; testType: string };
    expect(posColsSchema.success).toBe(true);

    const posDottedTwo = (await statsApi["statsHypothesis"]?.(
      "test_products.price",
      "id",
      "ttest_two",
    )) as { success: boolean; testType: string };
    expect(posDottedTwo.success).toBe(true);

    const posSchemaDotted = (await statsApi["statsHypothesis"]?.(
      "main",
      "test_products.price",
      "ttest_one",
      100,
    )) as { success: boolean; testType: string };
    expect(posSchemaDotted.success).toBe(true);

    const posDottedSchema = (await statsApi["statsHypothesis"]?.(
      "test_products.price",
      "main",
      "ttest_one",
      100,
    )) as { success: boolean; testType: string };
    expect(posDottedSchema.success).toBe(true);

    const badSchema = (await statsApi["statsHypothesis"]?.({
      table: "nonexistent_schema.test_products",
      column: "price",
      testType: "ttest_one",
    })) as { success: boolean; error: string };
    expect(badSchema.success).toBe(false);
    expect(badSchema.error).toContain("nonexistent_schema.test_products");

    const outerQuotedColObj = (await statsApi["statsHypothesis"]?.({
      column: '"main.test_products.price"',
      testType: "ttest_one",
      expectedMean: 100,
    })) as { success: boolean; testType: string };
    expect(outerQuotedColObj.success).toBe(true);
    expect(outerQuotedColObj.testType).toBe("ttest_one");

    const outerQuotedTblObj = (await statsApi["statsHypothesis"]?.({
      table: '"main.test_products.price"',
      testType: "ttest_one",
      expectedMean: 100,
    })) as { success: boolean; testType: string };
    expect(outerQuotedTblObj.success).toBe(true);
    expect(outerQuotedTblObj.testType).toBe("ttest_one");

    const outerQuotedPos = (await statsApi["statsHypothesis"]?.(
      '"main.test_products.price"',
      "ttest_one",
      100,
    )) as { success: boolean; testType: string };
    expect(outerQuotedPos.success).toBe(true);
    expect(outerQuotedPos.testType).toBe("ttest_one");

    const outerQuotedSchemaPos = (await statsApi["statsHypothesis"]?.(
      "main",
      '"test_products.price"',
      "ttest_one",
      100,
    )) as { success: boolean; testType: string };
    expect(outerQuotedSchemaPos.success).toBe(true);
    expect(outerQuotedSchemaPos.testType).toBe("ttest_one");

    const outerQuotedSwappedPos = (await statsApi["statsHypothesis"]?.(
      '"test_products.price"',
      "main",
      "ttest_one",
      100,
    )) as { success: boolean; testType: string };
    expect(outerQuotedSwappedPos.success).toBe(true);
    expect(outerQuotedSwappedPos.testType).toBe("ttest_one");

    const outerQuotedArrPos = (await statsApi["statsHypothesis"]?.(
      ['"main.test_products.price"', "id"],
      "ttest_two",
    )) as { success: boolean; testType: string };
    expect(outerQuotedArrPos.success).toBe(true);
    expect(outerQuotedArrPos.testType).toBe("ttest_two");
  });

  it("rejects nonexistent schemas and supports dotted/array orderBy forms in windowRowNumber", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-rn-p7",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const badSchema = (await statsApi["windowRowNumber"]?.({
      table: "nonexistent_schema.test_products",
      orderBy: "price",
    })) as { success: boolean; code: string; error: string };
    expect(badSchema.success).toBe(false);
    expect(badSchema.code).toBe("TABLE_NOT_FOUND");
    expect(badSchema.error).toContain("nonexistent_schema.test_products");

    const missingTemp = (await statsApi["windowRowNumber"]?.({
      table: "temp.test_products",
      orderBy: "price",
    })) as { success: boolean; code: string };
    expect(missingTemp.success).toBe(false);
    expect(missingTemp.code).toBe("TABLE_NOT_FOUND");

    const arrOrderOmittedTbl = (await statsApi["windowRowNumber"]?.({
      orderBy: ["test_products.category", "test_products.price DESC"],
      limit: 3,
    })) as { success: boolean; rowCount: number };
    expect(arrOrderOmittedTbl.success).toBe(true);
    expect(arrOrderOmittedTbl.rowCount).toBe(3);

    const posArrOrder = (await statsApi["windowRowNumber"]?.(
      ["test_products.category", "test_products.price DESC"],
      3,
    )) as { success: boolean; rowCount: number };
    expect(posArrOrder.success).toBe(true);
    expect(posArrOrder.rowCount).toBe(3);

    const singleArgArrOrder = (await statsApi["windowRowNumber"]?.([
      '"main.test_products.price DESC"',
      "id ASC",
    ])) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(singleArgArrOrder.success).toBe(true);
    expect(singleArgArrOrder.rows[0]?.price).toBe(999.99);

    const singleArgSetOrder = (await statsApi["windowRowNumber"]?.(
      new Set(["test_products.price DESC", "id ASC"]),
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(singleArgSetOrder.success).toBe(true);
    expect(singleArgSetOrder.rows[0]?.price).toBe(999.99);

    const outerQuotedTblObj = (await statsApi["windowRowNumber"]?.({
      table: '"main.test_products.price DESC"',
      limit: 2,
    })) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(outerQuotedTblObj.success).toBe(true);
    expect(outerQuotedTblObj.rows[0]?.price).toBe(999.99);

    const outerQuotedPos = (await statsApi["windowRowNumber"]?.(
      '"main.test_products.price DESC"',
      2,
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(outerQuotedPos.success).toBe(true);
    expect(outerQuotedPos.rows[0]?.price).toBe(999.99);

    const outerQuotedSchemaPos = (await statsApi["windowRowNumber"]?.(
      "main",
      '"test_products.price DESC"',
      2,
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(outerQuotedSchemaPos.success).toBe(true);
    expect(outerQuotedSchemaPos.rows[0]?.price).toBe(999.99);

    const outerQuotedSwappedPos = (await statsApi["windowRowNumber"]?.(
      '"test_products.price DESC"',
      "main",
      2,
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(outerQuotedSwappedPos.success).toBe(true);
    expect(outerQuotedSwappedPos.rows[0]?.price).toBe(999.99);

    const posSchemaDotted = (await statsApi["windowRowNumber"]?.(
      "main",
      "test_products.price DESC",
      2,
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(posSchemaDotted.success).toBe(true);
    expect(posSchemaDotted.rows[0]?.price).toBe(999.99);

    const posDottedSchema = (await statsApi["windowRowNumber"]?.(
      "test_products.price DESC",
      "main",
      2,
    )) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(posDottedSchema.success).toBe(true);
    expect(posDottedSchema.rows[0]?.price).toBe(999.99);

    const objSchemaDotted = (await statsApi["windowRowNumber"]?.({
      table: "main",
      orderBy: "test_products.price DESC",
      limit: 2,
    })) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(objSchemaDotted.success).toBe(true);
    expect(objSchemaDotted.rows[0]?.price).toBe(999.99);

    const objDottedSchema = (await statsApi["windowRowNumber"]?.({
      table: "test_products.price DESC",
      orderBy: "main",
      limit: 2,
    })) as { success: boolean; rows: { price: number; row_number: number }[] };
    expect(objDottedSchema.success).toBe(true);
    expect(objDottedSchema.rows[0]?.price).toBe(999.99);
  });
});
