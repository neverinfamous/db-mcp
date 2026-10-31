/**
 * Part 10 Stress Test Edge Cases for windowNtile and statsSample
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { getWindowTools } from "../../../../src/adapters/sqlite-native/tools/window/index.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("windowNtile & statsSample Part 10 Edge Cases", () => {
  let adapter: TestAdapter;
  let nativeAdapter: NativeSqliteAdapter;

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
      (4, 'Chair', 'furniture', 199.99),
      (5, 'Monitor', 'electronics', 399.99),
      (6, 'Bookshelf', 'furniture', 149.99)
    `);

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await nativeAdapter.executeWriteQuery(`
      CREATE TABLE test_products (
        id INTEGER PRIMARY KEY,
        name TEXT,
        category TEXT,
        price REAL
      )
    `);
    await nativeAdapter.executeWriteQuery(`
      INSERT INTO test_products (id, name, category, price) VALUES
      (1, 'Laptop', 'electronics', 999.99),
      (2, 'Mouse', 'electronics', 29.99),
      (3, 'Desk', 'furniture', 299.99),
      (4, 'Chair', 'furniture', 199.99),
      (5, 'Monitor', 'electronics', 399.99),
      (6, 'Bookshelf', 'furniture', 149.99)
    `);
  });

  afterEach(async () => {
    await adapter.disconnect();
    if (nativeAdapter.isConnected()) {
      await nativeAdapter.disconnect();
    }
  });

  it("supports buckets-first positional calls, swapped numeric table/buckets, and strict schema/column validation in windowNtile", async () => {
    const toolDefs = [
      ...adapter.getToolDefinitions(),
      ...getWindowTools(nativeAdapter),
    ];
    const api = createSqliteApi(toolDefs, {
      timestamp: new Date(),
      requestId: "test-req-ntile-p10",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    // Buckets-first with dotted table.orderBy
    const bucketsFirstDotted = (await statsApi["windowNtile"]?.(
      3,
      "test_products.price DESC",
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(bucketsFirstDotted.success).toBe(true);
    expect(bucketsFirstDotted.buckets).toBe(3);
    expect(bucketsFirstDotted.rowCount).toBe(6);

    // Buckets-first with (buckets, table, orderBy)
    const bucketsFirst3Arg = (await statsApi["ntile"]?.(
      2,
      "test_products",
      "price DESC",
      { limit: 4 },
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(bucketsFirst3Arg.success).toBe(true);
    expect(bucketsFirst3Arg.buckets).toBe(2);
    expect(bucketsFirst3Arg.rowCount).toBe(4);

    // Buckets-first with (buckets, schema, table.orderBy)
    const bucketsFirstSchemaDotted = (await statsApi["ntile"]?.(
      2,
      "main",
      "test_products.price",
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(bucketsFirstSchemaDotted.success).toBe(true);
    expect(bucketsFirstSchemaDotted.buckets).toBe(2);
    expect(bucketsFirstSchemaDotted.rowCount).toBe(6);

    // Buckets-first with (buckets, optionsObject)
    const bucketsFirstObj = (await statsApi["windowNtile"]?.(3, {
      table: "test_products",
      orderBy: "price",
      limit: 3,
    })) as { success: boolean; buckets: number; rowCount: number };
    expect(bucketsFirstObj.success).toBe(true);
    expect(bucketsFirstObj.buckets).toBe(3);
    expect(bucketsFirstObj.rowCount).toBe(3);

    // Swapped numeric table and string buckets in object call
    const swappedObj = (await statsApi["windowNtile"]?.({
      table: 2,
      buckets: "test_products",
      orderBy: "price DESC",
    })) as { success: boolean; buckets: number; rowCount: number };
    expect(swappedObj.success).toBe(true);
    expect(swappedObj.buckets).toBe(2);
    expect(swappedObj.rowCount).toBe(6);

    // Rejects nonexistent schema and nonexistent partitionBy column
    const badSchema = (await statsApi["windowNtile"]?.({
      table: "nonexistent_schema.test_products",
      orderBy: "price",
      buckets: 2,
    })) as { success: boolean; code: string };
    expect(badSchema.success).toBe(false);
    expect(badSchema.code).toBe("TABLE_NOT_FOUND");

    const badPartCol = (await statsApi["windowNtile"]?.({
      table: "test_products",
      orderBy: "price",
      buckets: 2,
      partitionBy: "nonexistent_part",
    })) as { success: boolean; code: string };
    expect(badPartCol.success).toBe(false);
    expect(badPartCol.code).toBe("COLUMN_NOT_FOUND");
  });

  it("supports column/col/field aliases for strataColumn, trailing options, quoted method, and positional variants in statsSample", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-sample-p10",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    // Object call with column alias for strataColumn
    const objColAlias = (await statsApi["statsSample"]?.({
      table: "test_products",
      sampleSize: 4,
      method: "stratified",
      column: "category",
      seed: 42,
    })) as { success: boolean; method: string; sampleSize: number };
    expect(objColAlias.success).toBe(true);
    expect(objColAlias.method).toBe("stratified");
    expect(objColAlias.sampleSize).toBe(4);

    // Trailing options object with method + column alias (must not be treated as WHERE filter)
    const trailingMethodCol = (await statsApi["statsSample"]?.(
      "test_products",
      4,
      { method: "stratified", column: "category", seed: 42 },
    )) as { success: boolean; method: string; sampleSize: number };
    expect(trailingMethodCol.success).toBe(true);
    expect(trailingMethodCol.method).toBe("stratified");
    expect(trailingMethodCol.sampleSize).toBe(4);

    // Positional with method + trailing options { column, seed }
    const posMethodTrailingCol = (await statsApi["sample"]?.(
      "test_products",
      4,
      "stratified",
      { column: "category", seed: 42 },
    )) as { success: boolean; method: string; sampleSize: number };
    expect(posMethodTrailingCol.success).toBe(true);
    expect(posMethodTrailingCol.method).toBe("stratified");
    expect(posMethodTrailingCol.sampleSize).toBe(4);

    // Schema + dotted table.strataColumn positional call
    const schemaDottedStrata = (await statsApi["statsSample"]?.(
      "main",
      "test_products.category",
      4,
      "stratified",
    )) as { success: boolean; method: string; sampleSize: number };
    expect(schemaDottedStrata.success).toBe(true);
    expect(schemaDottedStrata.method).toBe("stratified");
    expect(schemaDottedStrata.sampleSize).toBe(4);

    // Swapped dotted table.strataColumn + schema positional call
    const dottedStrataSchema = (await statsApi["statsSample"]?.(
      "test_products.category",
      "main",
      4,
      "stratified",
    )) as { success: boolean; method: string; sampleSize: number };
    expect(dottedStrataSchema.success).toBe(true);
    expect(dottedStrataSchema.method).toBe("stratified");
    expect(dottedStrataSchema.sampleSize).toBe(4);

    // Quoted method strings in object and positional calls
    const quotedMethodObj = (await statsApi["statsSample"]?.({
      table: "test_products",
      sampleSize: 3,
      method: "'systematic'",
    })) as { success: boolean; method: string; sampleSize: number };
    expect(quotedMethodObj.success).toBe(true);
    expect(quotedMethodObj.method).toBe("systematic");
    expect(quotedMethodObj.sampleSize).toBe(3);

    const quotedMethodPos = (await statsApi["statsSample"]?.(
      "test_products",
      4,
      '"stratified"',
      "category",
    )) as { success: boolean; method: string; sampleSize: number };
    expect(quotedMethodPos.success).toBe(true);
    expect(quotedMethodPos.method).toBe("stratified");
    expect(quotedMethodPos.sampleSize).toBe(4);

    // Numeric sampleSize first and method first positional calls
    const numFirstPos = (await statsApi["statsSample"]?.(
      3,
      "test_products",
    )) as { success: boolean; sampleSize: number };
    expect(numFirstPos.success).toBe(true);
    expect(numFirstPos.sampleSize).toBe(3);

    const methodFirstPos = (await statsApi["statsSample"]?.(
      "systematic",
      "test_products",
      3,
    )) as { success: boolean; method: string; sampleSize: number };
    expect(methodFirstPos.success).toBe(true);
    expect(methodFirstPos.method).toBe("systematic");
    expect(methodFirstPos.sampleSize).toBe(3);
  });
});
