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

    // Positional with standalone direction + NULLS FIRST/LAST (must not treat direction as orderBy)
    const dirNullsWasm = (await statsApi["windowNtile"]?.(
      "test_products",
      4n,
      "price",
      "ASC NULLS FIRST",
      ["id", "price"],
      5n,
      1n,
      "price > 0",
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(dirNullsWasm.success).toBe(true);
    expect(dirNullsWasm.buckets).toBe(4);
    expect(dirNullsWasm.rowCount).toBe(5);

    const dirNullsNative = (await statsApi["ntile"]?.(
      "test_products",
      4n,
      "price",
      "DESC NULLS LAST",
      ["id", "price"],
      5n,
      1n,
      "price > 0",
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(dirNullsNative.success).toBe(true);
    expect(dirNullsNative.buckets).toBe(4);
    expect(dirNullsNative.rowCount).toBe(5);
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

  it("supports attached-schema dotted table.column positional calls (normal and swapped) in windowNtile and statsSample", async () => {
    for (const db of [adapter, nativeAdapter]) {
      await db.executeScript("ATTACH DATABASE ':memory:' AS aux_p2");
      await db.executeWriteQuery(`
        CREATE TABLE aux_p2.ntile_stress (
          id INTEGER PRIMARY KEY,
          grp TEXT,
          "order-val" REAL
        )
      `);
      await db.executeWriteQuery(`
        INSERT INTO aux_p2.ntile_stress (id, grp, "order-val") VALUES
        (1, 'A', 10.5),
        (2, 'A', 20.5),
        (3, 'B', 30.5),
        (4, 'B', 40.5)
      `);
      await db.executeWriteQuery(`
        CREATE TABLE aux_p2.sample_stress (
          id INTEGER PRIMARY KEY,
          grp TEXT,
          "val-col" REAL
        )
      `);
      await db.executeWriteQuery(`
        INSERT INTO aux_p2.sample_stress (id, grp, "val-col") VALUES
        (1, 'X', 1.1),
        (2, 'X', 2.2),
        (3, 'Y', 3.3),
        (4, 'Y', 4.4)
      `);
    }

    const toolDefs = [
      ...adapter.getToolDefinitions(),
      ...getWindowTools(nativeAdapter),
    ];
    const api = createSqliteApi(toolDefs, {
      timestamp: new Date(),
      requestId: "test-req-attached-p10",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    // windowNtile (WASM adapter) attached schema + dotted table.orderBy (normal and swapped)
    const wasmSchemaDotted = (await statsApi["windowNtile"]?.(
      "aux_p2",
      'ntile_stress."order-val"',
      2,
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(wasmSchemaDotted.success).toBe(true);
    expect(wasmSchemaDotted.buckets).toBe(2);
    expect(wasmSchemaDotted.rowCount).toBe(4);

    const wasmDottedSchema = (await statsApi["windowNtile"]?.(
      'ntile_stress."order-val"',
      "aux_p2",
      2,
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(wasmDottedSchema.success).toBe(true);
    expect(wasmDottedSchema.buckets).toBe(2);
    expect(wasmDottedSchema.rowCount).toBe(4);

    // ntile (Native adapter) attached schema + dotted table.orderBy (normal and swapped)
    const nativeSchemaDotted = (await statsApi["ntile"]?.(
      "aux_p2",
      'ntile_stress."order-val"',
      2,
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(nativeSchemaDotted.success).toBe(true);
    expect(nativeSchemaDotted.buckets).toBe(2);
    expect(nativeSchemaDotted.rowCount).toBe(4);

    const nativeDottedSchema = (await statsApi["ntile"]?.(
      'ntile_stress."order-val"',
      "aux_p2",
      2,
    )) as { success: boolean; buckets: number; rowCount: number };
    expect(nativeDottedSchema.success).toBe(true);
    expect(nativeDottedSchema.buckets).toBe(2);
    expect(nativeDottedSchema.rowCount).toBe(4);

    // statsSample attached schema + dotted table.strataColumn (normal and swapped)
    const sampleSchemaDotted = (await statsApi["statsSample"]?.(
      "aux_p2",
      "sample_stress.grp",
      "stratified",
      2,
    )) as { success: boolean; method: string; sampleSize: number };
    expect(sampleSchemaDotted.success).toBe(true);
    expect(sampleSchemaDotted.method).toBe("stratified");
    expect(sampleSchemaDotted.sampleSize).toBe(2);

    const sampleDottedSchema = (await statsApi["statsSample"]?.(
      "sample_stress.grp",
      "aux_p2",
      "stratified",
      2,
    )) as { success: boolean; method: string; sampleSize: number };
    expect(sampleDottedSchema.success).toBe(true);
    expect(sampleDottedSchema.method).toBe("stratified");
    expect(sampleDottedSchema.sampleSize).toBe(2);

    // Outer-quoted dotted table.column and schema.table.column in windowNtile & ntile
    const outerQuoted2PartNtile = (await statsApi["ntile"]?.('"test_products.price"', 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(outerQuoted2PartNtile.success).toBe(true);
    expect(outerQuoted2PartNtile.buckets).toBe(4);
    expect(outerQuoted2PartNtile.rowCount).toBe(6);

    const outerQuoted3PartNtile = (await statsApi["windowNtile"]?.('"main.test_products.price"', 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(outerQuoted3PartNtile.success).toBe(true);
    expect(outerQuoted3PartNtile.buckets).toBe(4);
    expect(outerQuoted3PartNtile.rowCount).toBe(6);

    const outerQuotedObjNtile = (await statsApi["ntile"]?.({ table: '"test_products.price"', buckets: 4 })) as { success: boolean; buckets: number; rowCount: number };
    expect(outerQuotedObjNtile.success).toBe(true);
    expect(outerQuotedObjNtile.buckets).toBe(4);

    // Array and Set orderBy with dotted table.column and (table, [orderBy], buckets)
    const arrayDottedNtile = (await statsApi["ntile"]?.(["test_products.price DESC"], 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(arrayDottedNtile.success).toBe(true);
    expect(arrayDottedNtile.buckets).toBe(4);

    const setDottedNtile = (await statsApi["windowNtile"]?.(new Set(["test_products.price DESC"]), 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(setDottedNtile.success).toBe(true);
    expect(setDottedNtile.buckets).toBe(4);

    const schemaArrayDottedNtile = (await statsApi["ntile"]?.("main", ["test_products.price DESC"], 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(schemaArrayDottedNtile.success).toBe(true);
    expect(schemaArrayDottedNtile.buckets).toBe(4);

    const arrayDottedSchemaNtile = (await statsApi["ntile"]?.(["test_products.price DESC"], "main", 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(arrayDottedSchemaNtile.success).toBe(true);
    expect(arrayDottedSchemaNtile.buckets).toBe(4);

    const tblArrayOrderBucketsNtile = (await statsApi["ntile"]?.("test_products", ["price DESC"], 4)) as { success: boolean; buckets: number; rowCount: number };
    expect(tblArrayOrderBucketsNtile.success).toBe(true);
    expect(tblArrayOrderBucketsNtile.buckets).toBe(4);

    // 3-arg ("table.orderBy", buckets, "partitionBy") on native ntile
    const dottedOrderBucketsPartNative = (await statsApi["ntile"]?.("test_products.price", 2, "category")) as { success: boolean; buckets: number; rowCount: number };
    expect(dottedOrderBucketsPartNative.success).toBe(true);
    expect(dottedOrderBucketsPartNative.buckets).toBe(2);
    expect(dottedOrderBucketsPartNative.rowCount).toBe(6);

    // Outer-quoted dotted table.column and attached DB positional variations in statsSample
    const outerQuotedSamplePos = (await statsApi["statsSample"]?.('"test_products.category"', 4, "stratified")) as { success: boolean; method: string; sampleSize: number };
    expect(outerQuotedSamplePos.success).toBe(true);
    expect(outerQuotedSamplePos.method).toBe("stratified");
    expect(outerQuotedSamplePos.sampleSize).toBe(4);

    const outerQuotedSampleObjTbl = (await statsApi["statsSample"]?.({ table: '"test_products.category"', sampleSize: 4, method: "stratified" })) as { success: boolean; method: string; sampleSize: number };
    expect(outerQuotedSampleObjTbl.success).toBe(true);
    expect(outerQuotedSampleObjTbl.method).toBe("stratified");

    const outerQuotedSampleObjStrata = (await statsApi["statsSample"]?.({ strataColumn: '"test_products.category"', sampleSize: 4, method: "stratified" })) as { success: boolean; method: string; sampleSize: number };
    expect(outerQuotedSampleObjStrata.success).toBe(true);
    expect(outerQuotedSampleObjStrata.method).toBe("stratified");

    const sampleNumFirstSchemaTbl = (await statsApi["statsSample"]?.(2, "aux_p2", "sample_stress")) as { success: boolean; sampleSize: number };
    expect(sampleNumFirstSchemaTbl.success).toBe(true);
    expect(sampleNumFirstSchemaTbl.sampleSize).toBe(2);

    const sampleNumFirstTblSchema = (await statsApi["statsSample"]?.(2, "sample_stress", "aux_p2")) as { success: boolean; sampleSize: number };
    expect(sampleNumFirstTblSchema.success).toBe(true);
    expect(sampleNumFirstTblSchema.sampleSize).toBe(2);

    const sampleSchemaTblStrataMethodSize = (await statsApi["statsSample"]?.("aux_p2", "sample_stress", "grp", "stratified", 2)) as { success: boolean; method: string; sampleSize: number };
    expect(sampleSchemaTblStrataMethodSize.success).toBe(true);
    expect(sampleSchemaTblStrataMethodSize.method).toBe("stratified");
    expect(sampleSchemaTblStrataMethodSize.sampleSize).toBe(2);

    const sampleTblSchemaStrataMethodSize = (await statsApi["statsSample"]?.("sample_stress", "aux_p2", "grp", "stratified", 2)) as { success: boolean; method: string; sampleSize: number };
    expect(sampleTblSchemaStrataMethodSize.success).toBe(true);
    expect(sampleTblSchemaStrataMethodSize.method).toBe("stratified");
    expect(sampleTblSchemaStrataMethodSize.sampleSize).toBe(2);

    // Dotted table ("dot.test") with dotted column ("my.col") and 1-element Set/Array targets
    for (const db of [adapter, nativeAdapter]) {
      await db.executeWriteQuery(`CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" REAL)`);
      await db.executeWriteQuery(`INSERT INTO "dot.test" (id, "my.col") VALUES (1, 10), (2, 20), (3, 30), (4, 40)`);
    }
    for (const fn of ["windowNtile", "ntile"] as const) {
      for (const call of [
        () => statsApi[fn]?.("main", "dot.test", "my.col", 2),
        () => statsApi[fn]?.("dot.test", "main", "my.col", 2),
        () => statsApi[fn]?.("main.dot.test.my.col", 2),
        () => statsApi[fn]?.('"dot.test".my.col', 2),
        () => statsApi[fn]?.({ table: '"dot.test"."my.col"', buckets: 2 }),
        () => statsApi[fn]?.("test_products.price", "category", 4),
        () => statsApi[fn]?.("main", "test_products.price", "category", 4),
      ]) {
        const res = (await call()) as { success: boolean };
        expect(res.success).toBe(true);
      }
    }
    for (const call of [
      () => statsApi["statsSample"]?.("main.dot.test.my.col", 2, "stratified"),
      () => statsApi["statsSample"]?.('"dot.test".my.col', 2, "stratified"),
      () => statsApi["statsSample"]?.('"dot.test"."my.col"', 2, "stratified"),
      () => statsApi["statsSample"]?.('main."dot.test"."my.col"', 2, "stratified"),
      () => statsApi["statsSample"]?.("main", '"dot.test"."my.col"', 2, "stratified"),
      () => statsApi["statsSample"]?.({ table: '"dot.test"."my.col"', sampleSize: 2, method: "stratified" }),
      () => statsApi["statsSample"]?.({ table: new Set(["test_products"]), strataColumn: new Set(["category"]), method: new Set(["stratified"]), sampleSize: 2, schema: new Set(["main"]) }),
    ]) {
      const res = (await call()) as { success: boolean };
      expect(res.success).toBe(true);
    }
  });
});
