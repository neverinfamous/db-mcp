/**
 * Edge-Case & Code Mode Positional Tests for sqlite_stats_summary and sqlite_stats_frequency
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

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
    })) as {
      success: boolean;
      table: string;
      summaries: { column: string; count: number; avg: number }[];
    };
    expect(mainRes.success).toBe(true);
    expect(mainRes.summaries).toHaveLength(1);
    expect(mainRes.summaries[0]?.count).toBe(5);
    expect(mainRes.summaries[0]?.avg).toBeCloseTo(1.3, 5);

    const tempRes = (await summaryTool({
      schema: "temp",
      columns: ["sales.price"],
    })) as {
      success: boolean;
      table: string;
      summaries: { column: string; count: number; avg: number }[];
    };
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
    const csvSingle = (await summaryFn("sales.price, sales.quantity")) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(csvSingle.success).toBe(true);
    expect(csvSingle.summaries.map((s) => s.column)).toEqual([
      "price",
      "quantity",
    ]);

    const jsonSingle = (await summaryFn(
      '["sales.price", "sales.quantity"]',
    )) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(jsonSingle.success).toBe(true);
    expect(jsonSingle.summaries.map((s) => s.column)).toEqual([
      "price",
      "quantity",
    ]);

    // 2-arg ("schema", "table.column") and swapped ("table.column", "schema")
    const mainDotted = (await summaryFn("main", "sales.price")) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(mainDotted.success).toBe(true);
    expect(mainDotted.summaries[0]?.count).toBe(5);

    const dottedMain = (await summaryFn("sales.price", "main")) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(dottedMain.success).toBe(true);
    expect(dottedMain.summaries[0]?.count).toBe(5);

    const auxDotted = (await summaryFn("aux_p5", "sales.price")) as {
      success: boolean;
      summaries: { column: string; count: number; avg: number }[];
    };
    expect(auxDotted.success).toBe(true);
    expect(auxDotted.summaries[0]?.count).toBe(2);
    expect(auxDotted.summaries[0]?.avg).toBe(15);

    const dottedAux = (await summaryFn("sales.price", "aux_p5")) as {
      success: boolean;
      summaries: { column: string; count: number; avg: number }[];
    };
    expect(dottedAux.success).toBe(true);
    expect(dottedAux.summaries[0]?.count).toBe(2);
    expect(dottedAux.summaries[0]?.avg).toBe(15);

    // 2-arg ("schema", ["table.col1", "table.col2"]) and swapped (["table.col1", "table.col2"], "schema")
    const schemaArr = (await summaryFn("aux_p5", [
      "sales.price",
      "sales.quantity",
    ])) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(schemaArr.success).toBe(true);
    expect(schemaArr.summaries).toHaveLength(2);
    expect(schemaArr.summaries[0]?.count).toBe(2);

    const arrSchema = (await summaryFn(
      ["sales.price", "sales.quantity"],
      "aux_p5",
    )) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
    expect(arrSchema.success).toBe(true);
    expect(arrSchema.summaries).toHaveLength(2);
    expect(arrSchema.summaries[0]?.count).toBe(2);

    // 2-arg swapped (["col1", "col2"], "table")
    const colsTable = (await summaryFn(["price", "quantity"], "sales")) as {
      success: boolean;
      summaries: { column: string; count: number }[];
    };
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
  });
});
