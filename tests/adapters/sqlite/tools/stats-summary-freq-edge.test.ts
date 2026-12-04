/**
 * Edge-Case & Code Mode Positional Tests for sqlite_stats_summary and sqlite_stats_frequency
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

interface SummaryRes {
  success: boolean;
  code?: string;
  table?: string;
  summaries: { column: string; count: number; avg: number }[];
}

interface FreqRes {
  success: boolean;
  code?: string;
  column: string;
  distinctValues: number;
  distribution: { value: unknown; frequency: number }[];
}

describe("Statistics Summary & Frequency Edge Cases", () => {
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

  it("preserves explicit schema qualification when table is derived from dotted columns in statsSummary", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (id INTEGER PRIMARY KEY, price REAL, quantity INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales (id, price, quantity) VALUES (1, 100.0, 50), (2, 200.0, 150)",
    );

    const summaryTool = tools.get("sqlite_stats_summary");
    if (!summaryTool) throw new Error("sqlite_stats_summary missing");

    const mainRes = (await summaryTool({
      schema: "main",
      columns: ["sales.price"],
    })) as SummaryRes;
    expect(mainRes.success).toBe(true);
    expect(mainRes.summaries).toHaveLength(1);
    expect(mainRes.summaries[0]?.count).toBe(5);
    expect(mainRes.summaries[0]?.avg).toBeCloseTo(1.3, 5);

    const tempRes = (await summaryTool({
      schema: "temp",
      columns: ["sales.price"],
    })) as SummaryRes;
    expect(tempRes.success).toBe(true);
    expect(tempRes.summaries).toHaveLength(1);
    expect(tempRes.summaries[0]?.count).toBe(2);
    expect(tempRes.summaries[0]?.avg).toBe(150);
  });

  it("supports Code Mode single-arg CSV/JSON-array and 2-arg schema/dotted/array combinations in statsSummary", async () => {
    await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p5");
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p5.sales (id INTEGER PRIMARY KEY, price REAL, quantity INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_p5.sales (id, price, quantity) VALUES (1, 10.0, 2), (2, 20.0, 4)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p5",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const summaryFn = statsApi["statsSummary"];
    if (!summaryFn) throw new Error("statsSummary missing");

    // 1-arg CSV and JSON array of dotted table.column strings
    const csvSingle = (await summaryFn("sales.price, sales.quantity")) as SummaryRes;
    expect(csvSingle.success).toBe(true);
    expect(csvSingle.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const jsonSingle = (await summaryFn('["sales.price", "sales.quantity"]')) as SummaryRes;
    expect(jsonSingle.success).toBe(true);
    expect(jsonSingle.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    // 2-arg ("schema", "table.column") and swapped ("table.column", "schema")
    const mainDotted = (await summaryFn("main", "sales.price")) as SummaryRes;
    expect(mainDotted.success).toBe(true);
    expect(mainDotted.summaries[0]?.count).toBe(5);

    const dottedMain = (await summaryFn("sales.price", "main")) as SummaryRes;
    expect(dottedMain.success).toBe(true);
    expect(dottedMain.summaries[0]?.count).toBe(5);

    const auxDotted = (await summaryFn("aux_p5", "sales.price")) as SummaryRes;
    expect(auxDotted.success).toBe(true);
    expect(auxDotted.summaries[0]?.count).toBe(2);
    expect(auxDotted.summaries[0]?.avg).toBe(15);

    const dottedAux = (await summaryFn("sales.price", "aux_p5")) as SummaryRes;
    expect(dottedAux.success).toBe(true);
    expect(dottedAux.summaries[0]?.count).toBe(2);
    expect(dottedAux.summaries[0]?.avg).toBe(15);

    // 2-arg ("schema", ["table.col1", "table.col2"]) and swapped (["table.col1", "table.col2"], "schema")
    const schemaArr = (await summaryFn("aux_p5", ["sales.price", "sales.quantity"])) as SummaryRes;
    expect(schemaArr.success).toBe(true);
    expect(schemaArr.summaries).toHaveLength(2);
    expect(schemaArr.summaries[0]?.count).toBe(2);

    const arrSchema = (await summaryFn(["sales.price", "sales.quantity"], "aux_p5")) as SummaryRes;
    expect(arrSchema.success).toBe(true);
    expect(arrSchema.summaries).toHaveLength(2);
    expect(arrSchema.summaries[0]?.count).toBe(2);

    // 2-arg swapped (["col1", "col2"], "table")
    const colsTable = (await summaryFn(["price", "quantity"], "sales")) as SummaryRes;
    expect(colsTable.success).toBe(true);
    expect(colsTable.summaries).toHaveLength(2);
    expect(colsTable.summaries[0]?.count).toBe(5);
  });

  it("resolves multi-dot table/column, swapped schema, and outer-quoted dotted shorthands in statsTopN and statsDistinct", async () => {
    await adapter.executeWriteQuery(
      'CREATE TEMP TABLE "dot.tbl" ("my.col" INTEGER, "desc" INTEGER, label TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO temp."dot.tbl" ("my.col", "desc", label) VALUES (10, 1, \'a\'), (30, 3, \'c\'), (20, 2, \'b\'), (30, 4, \'c\')',
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p4-dot",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const topNFn = statsApi["statsTopN"];
    const distinctFn = statsApi["statsDistinct"];
    if (!topNFn || !distinctFn) {
      throw new Error("statsTopN or statsDistinct missing");
    }

    // Multi-dot unquoted & outer-quoted table.column shorthand with n/limit
    const topMultiDot = (await topNFn("dot.tbl.my.col", 2)) as {
      success: boolean;
      column: string;
      rows: Record<string, unknown>[];
    };
    expect(topMultiDot.success).toBe(true);
    expect(topMultiDot.column).toBe("my.col");
    expect(topMultiDot.rows).toHaveLength(2);

    const distinctMultiDot = (await distinctFn("dot.tbl.my.col", 2)) as {
      success: boolean;
      column: string;
      distinctCount: number;
      values: unknown[];
    };
    expect(distinctMultiDot.success).toBe(true);
    expect(distinctMultiDot.column).toBe("my.col");
    expect(distinctMultiDot.distinctCount).toBe(3);
    expect(distinctMultiDot.values).toHaveLength(2);

    // Schema-first & swapped schema with dotted table and column + multi-dot wildcard selectColumns
    const topSwappedDot = (await topNFn(
      '"dot.tbl"',
      "temp",
      '"my.col"',
      2,
      "asc",
      "dot.tbl.*",
    )) as {
      success: boolean;
      column: string;
      rows: Record<string, unknown>[];
    };
    expect(topSwappedDot.success).toBe(true);
    expect(topSwappedDot.column).toBe("my.col");
    expect(topSwappedDot.rows[0]?.["my.col"]).toBe(10);

    const distinctSwappedDot = (await distinctFn(
      '"dot.tbl"',
      "temp",
      '"my.col"',
      2,
    )) as {
      success: boolean;
      column: string;
      distinctCount: number;
    };
    expect(distinctSwappedDot.success).toBe(true);
    expect(distinctSwappedDot.column).toBe("my.col");
    expect(distinctSwappedDot.distinctCount).toBe(3);

    // Swapped ("table.column", "schema", n) with outer quotes and multi-dot
    const topOuterQuotedSwap = (await topNFn(
      '"sales.price"',
      "main",
      2,
    )) as {
      success: boolean;
      column: string;
      rows: Record<string, unknown>[];
    };
    expect(topOuterQuotedSwap.success).toBe(true);
    expect(topOuterQuotedSwap.column).toBe("price");
    expect(topOuterQuotedSwap.rows).toHaveLength(2);

    const topMultiDotSwap = (await topNFn("dot.tbl.my.col", "temp", 2)) as {
      success: boolean;
      column: string;
      rows: Record<string, unknown>[];
    };
    expect(topMultiDotSwap.success).toBe(true);
    expect(topMultiDotSwap.column).toBe("my.col");
    expect(topMultiDotSwap.rows).toHaveLength(2);

    const distinctMultiDotSwap = (await distinctFn(
      "dot.tbl.my.col",
      "temp",
      2,
    )) as {
      success: boolean;
      column: string;
      distinctCount: number;
    };
    expect(distinctMultiDotSwap.success).toBe(true);
    expect(distinctMultiDotSwap.column).toBe("my.col");
    expect(distinctMultiDotSwap.distinctCount).toBe(3);

    // Tuple/Set/Map inputs, CSV selectColumns in Set/Array, null/blank column, and schema+dotted+direction
    const topSet = (await topNFn(
      new Set(["sales", "price", 2, "asc", ["id, price"]]),
    )) as { success: boolean; rows: { id: number; price: number }[] };
    expect(topSet.success).toBe(true);
    expect(topSet.rows.map((r) => r.price)).toEqual([0.5, 0.75]);

    const topMap = (await topNFn(
      new Map<string, unknown>([
        ["table", ["sales", "price"]],
        ["n", new Set([2])],
        ["direction", ["asc"]],
        ["selectColumns", new Set(["id, category"])],
      ]),
    )) as { success: boolean; rows: { id: number; category: string }[] };
    expect(topMap.success).toBe(true);
    expect(topMap.rows).toHaveLength(2);

    const topNullCol = (await topNFn({
      table: "sales.price",
      column: null,
      n: 2,
    })) as { success: boolean; rows: { price: number }[] };
    expect(topNullCol.success).toBe(true);
    expect(topNullCol.rows.map((r) => r.price)).toEqual([2.5, 1.5]);

    const topMainDotDir = (await topNFn("main", "sales.price", "asc", 2)) as {
      success: boolean;
      rows: { price: number }[];
    };
    expect(topMainDotDir.success).toBe(true);
    expect(topMainDotDir.rows.map((r) => r.price)).toEqual([0.5, 0.75]);

    const topSwapDotDir = (await topNFn("sales.price", "main", "asc", 2)) as {
      success: boolean;
      rows: { price: number }[];
    };
    expect(topSwapDotDir.success).toBe(true);
    expect(topSwapDotDir.rows.map((r) => r.price)).toEqual([0.5, 0.75]);

    const topBadSecond = (await topNFn("sales.price", "bad_dir", 2)) as {
      success: boolean;
      code: string;
    };
    expect(topBadSecond.success).toBe(false);
    expect(topBadSecond.code).toBe("VALIDATION_ERROR");

    const distSet = (await distinctFn(new Set(["sales.category", 2]))) as {
      success: boolean;
      values: string[];
    };
    expect(distSet.success).toBe(true);
    expect(distSet.values).toEqual(["Dairy", "Fruit"]);

    const distBadSecond = (await distinctFn("sales.category", "bad_arg", 2)) as {
      success: boolean;
      code: string;
    };
    expect(distBadSecond.success).toBe(false);
    expect(distBadSecond.code).toBe("VALIDATION_ERROR");
  });

  it("resolves multi-dot table/column, swapped schema, and trailing schema permutations in statsSummary and statsFrequency", async () => {
    await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p5b");
    await adapter.executeWriteQuery(
      'CREATE TABLE aux_p5b."dot.aux" (id INTEGER PRIMARY KEY, "col.x" INTEGER, tag TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO aux_p5b."dot.aux" ("col.x", tag) VALUES (5, \'T1\'), (15, \'T1\'), (25, \'T2\')',
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p5b.aux_metrics (id INTEGER PRIMARY KEY, score REAL, \"my.val\" INTEGER, category TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_p5b.aux_metrics (score, \"my.val\", category) VALUES (10.5, 100, 'A'), (20.5, 200, 'A'), (30.0, 300, 'B')",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-req-p5b-dot",
    });
    const bindings = api.createSandboxBindings();
    const statsApi = bindings["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const summaryFn = statsApi["statsSummary"];
    const freqFn = statsApi["statsFrequency"];
    if (!summaryFn || !freqFn) {
      throw new Error("statsSummary or statsFrequency missing");
    }

    // 1-arg string and array multi-dot table.column on statsSummary
    const sumSingleMultiDot = (await summaryFn("dot.aux.col.x")) as SummaryRes;
    expect(sumSingleMultiDot.success).toBe(true);
    expect(sumSingleMultiDot.summaries[0]?.column).toBe("col.x");
    expect(sumSingleMultiDot.summaries[0]?.avg).toBe(15);

    const sumArrMultiDot = (await summaryFn(["dot.aux.col.x"])) as SummaryRes;
    expect(sumArrMultiDot.success).toBe(true);
    expect(sumArrMultiDot.summaries[0]?.column).toBe("col.x");
    expect(sumArrMultiDot.summaries[0]?.avg).toBe(15);

    // 1-arg array/Set of table name (bare and dotted) and 1-element [optionsObj]/[Map]
    const sumArrTbl = (await summaryFn(["sales"])) as SummaryRes;
    expect(sumArrTbl.success).toBe(true);
    expect(sumArrTbl.summaries).toHaveLength(3);

    const sumSetDottedTbl = (await summaryFn(new Set(["dot.aux"]))) as SummaryRes;
    expect(sumSetDottedTbl.success).toBe(true);
    expect(sumSetDottedTbl.summaries).toHaveLength(2);

    const sumArrObj = (await summaryFn([{ table: "sales", columns: ["price"] }])) as SummaryRes;
    expect(sumArrObj.success).toBe(true);
    expect(sumArrObj.summaries.map((s) => s.column)).toEqual(["price"]);

    const sumSetMap = (await summaryFn(
      new Set([new Map<string, unknown>([["table", "sales"], ["columns", ["price"]]])]),
    )) as SummaryRes;
    expect(sumSetMap.success).toBe(true);
    expect(sumSetMap.summaries.map((s) => s.column)).toEqual(["price"]);

    // Tuple/Set/table-prop unwrapping in statsSummary
    const sumTupleCols = (await summaryFn(["sales", ["price", "quantity"]])) as SummaryRes;
    expect(sumTupleCols.success).toBe(true);
    expect(sumTupleCols.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const sumSetTupleCols = (await summaryFn(new Set(["sales", ["price", "quantity"]]))) as SummaryRes;
    expect(sumSetTupleCols.success).toBe(true);
    expect(sumSetTupleCols.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const sumTblPropTuple = (await summaryFn({
      table: ["sales", ["price", "quantity"]],
      whereClause: "price > 1.0",
    })) as SummaryRes;
    expect(sumTblPropTuple.success).toBe(true);
    expect(sumTblPropTuple.summaries[0]?.count).toBe(3);

    const sumStringTuple = (await summaryFn(["sales", "price", "quantity"])) as SummaryRes;
    expect(sumStringTuple.success).toBe(true);
    expect(sumStringTuple.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const sumMainSalesTuple = (await summaryFn(["main", "sales"])) as SummaryRes;
    expect(sumMainSalesTuple.success).toBe(true);
    expect(sumMainSalesTuple.summaries).toHaveLength(3);

    // 2-arg ("col1", "table.col2") and multi-dot ("my.val", "aux_metrics.score")
    const sumColFirst = (await summaryFn("price", "sales.quantity")) as SummaryRes;
    expect(sumColFirst.success).toBe(true);
    expect(sumColFirst.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const sumDotColFirst = (await summaryFn("my.val", "aux_metrics.score")) as SummaryRes;
    expect(sumDotColFirst.success).toBe(true);
    expect(sumDotColFirst.summaries.map((s) => s.column)).toEqual(["my.val", "score"]);

    // 3-arg ("schema", "table.col1", "col2") and swapped ("table.col1", "schema", "col2")
    const sumMainDotCol = (await summaryFn("main", "sales.price", "quantity")) as SummaryRes;
    expect(sumMainDotCol.success).toBe(true);
    expect(sumMainDotCol.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    const sumDotColMain = (await summaryFn("sales.price", "main", "quantity")) as SummaryRes;
    expect(sumDotColMain.success).toBe(true);
    expect(sumDotColMain.summaries.map((s) => s.column)).toEqual(["price", "quantity"]);

    // 2-arg (schema, dottedTable) and swapped (dottedTable, schema)
    const sumSchemaDottedTbl = (await summaryFn("aux_p5b", "dot.aux")) as SummaryRes;
    expect(sumSchemaDottedTbl.success).toBe(true);
    expect(sumSchemaDottedTbl.summaries).toHaveLength(2);

    const sumDottedTblSchema = (await summaryFn("dot.aux", "aux_p5b")) as SummaryRes;
    expect(sumDottedTblSchema.success).toBe(true);
    expect(sumDottedTblSchema.summaries).toHaveLength(2);

    // 3-arg (schema, dottedTable, [cols]) and swapped (dottedTable, schema, [cols])
    const sum3SchemaDot = (await summaryFn("aux_p5b", "dot.aux", ["col.x"])) as SummaryRes;
    expect(sum3SchemaDot.success).toBe(true);
    expect(sum3SchemaDot.summaries[0]?.column).toBe("col.x");
    expect(sum3SchemaDot.summaries[0]?.avg).toBe(15);

    const sum3DotSchema = (await summaryFn("dot.aux", "aux_p5b", ["col.x"])) as SummaryRes;
    expect(sum3DotSchema.success).toBe(true);
    expect(sum3DotSchema.summaries[0]?.column).toBe("col.x");
    expect(sum3DotSchema.summaries[0]?.avg).toBe(15);

    // 3-arg ("table.col1", "col2", "schema") trailing schema
    const sumTrailingSchema = (await summaryFn("aux_metrics.score", "my.val", "aux_p5b")) as SummaryRes;
    expect(sumTrailingSchema.success).toBe(true);
    expect(sumTrailingSchema.summaries.map((s) => s.column)).toEqual(["score", "my.val"]);

    // statsFrequency 2-arg (schema, multiDotCol), swapped (multiDotCol, schema), 3-arg swapped, and table-prop tuple
    const freqSchemaMultiDot = (await freqFn("aux_p5b", "dot.aux.col.x")) as FreqRes;
    expect(freqSchemaMultiDot.success).toBe(true);
    expect(freqSchemaMultiDot.column).toBe("col.x");
    expect(freqSchemaMultiDot.distinctValues).toBe(3);

    const freqMultiDotSchema = (await freqFn("dot.aux.col.x", "aux_p5b")) as FreqRes;
    expect(freqMultiDotSchema.success).toBe(true);
    expect(freqMultiDotSchema.column).toBe("col.x");
    expect(freqMultiDotSchema.distinctValues).toBe(3);

    const freqSwappedDotTbl = (await freqFn("dot.aux", "aux_p5b", "tag")) as FreqRes;
    expect(freqSwappedDotTbl.success).toBe(true);
    expect(freqSwappedDotTbl.column).toBe("tag");
    expect(freqSwappedDotTbl.distinctValues).toBe(2);

    const freqTblTuple = (await freqFn({ table: ["aux_p5b", "dot.aux", "tag"], limit: 1 })) as FreqRes;
    expect(freqTblTuple.success).toBe(true);
    expect(freqTblTuple.column).toBe("tag");
    expect(freqTblTuple.distribution).toHaveLength(1);
  });
});
