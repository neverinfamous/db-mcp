/**
 * Text Case & Substring Edge Cases Tests
 *
 * Covers:
 * - Tuple, Set, Map, and nested `{ table: Tuple/Set/Map }` unwrapping in `preprocessCaseParams` & `preprocessSubstringParams`
 * - Dotted table names with explicit leading/swapped schema (`("temp", "dot.tbl", "name", "upper")`, `("dot.tbl", "temp", "name", 1, 4)`)
 * - Fixed-mode `upper`/`lower` on dotted table with column named `"upper"`/`"lower"` (`upper("dot.tbl", "upper")`)
 *   and qualified `"table.column"` with redundant mode (`upper("texts.name", "upper")`)
 * - 4-part `"schema.dotted.table.column"` and paired `("temp", "dot.tbl.name")` / `("dot.tbl.name", "temp")` resolution
 * - Null/empty `mode` fallback on `upper`/`lower` Code Mode aliases
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Text Case & Substring Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE texts (
        id INTEGER PRIMARY KEY,
        name TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO texts (id, name) VALUES
      (1, 'Alice Smith'),
      (2, 'Bob Johnson')
    `);

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE "dot.tbl" (
        id INTEGER PRIMARY KEY,
        name TEXT,
        "upper" TEXT,
        "lower" TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO temp."dot.tbl" (id, name, "upper", "lower") VALUES
      (1, 'DotVal', 'up_val', 'LO_VAL')
    `);

    tools = new Map();
    codeModeTools = new Map();
    const directContext = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };
    for (const tool of adapter.getToolDefinitions()) {
      tools.set(tool.name, (params) =>
        tool.handler(params, directContext as never),
      );
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should unwrap Tuple, Set, Map, and nested { table: Tuple/Set/Map } in sqlite_text_case and sqlite_text_substring", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const caseNestedTuple = (await api.text.case({
      table: ["texts", "name", "upper"],
      limit: 1,
    })) as { success: boolean; results: { transformed: string }[] };
    expect(caseNestedTuple.success).toBe(true);
    expect(caseNestedTuple.results[0]?.transformed).toBe("ALICE SMITH");

    const caseNestedSet = (await api.text.case({
      table: new Set(["texts", "name", "lower"]),
      limit: 1,
    })) as { success: boolean; results: { transformed: string }[] };
    expect(caseNestedSet.success).toBe(true);
    expect(caseNestedSet.results[0]?.transformed).toBe("alice smith");

    const caseDirectTuple = (await tools.get("sqlite_text_case")?.([
      "texts",
      "name",
      "upper",
    ])) as { success: boolean; code?: string };
    expect(caseDirectTuple.success).toBe(false);
    expect(caseDirectTuple.code).toBe("VALIDATION_ERROR");

    const caseCodeModeTuple = (await codeModeTools.get("sqlite_text_case")?.([
      "texts",
      "name",
      "upper",
    ])) as { success: boolean; results: { transformed: string }[] };
    expect(caseCodeModeTuple.success).toBe(true);
    expect(caseCodeModeTuple.results[0]?.transformed).toBe("ALICE SMITH");

    const subNestedTuple = (await api.text.substring({
      table: ["texts", "name", 1, 5],
      limit: 1,
    })) as { success: boolean; results: { substring: string }[] };
    expect(subNestedTuple.success).toBe(true);
    expect(subNestedTuple.results[0]?.substring).toBe("Alice");

    const subNestedMap = (await api.text.substring({
      table: new Map<string, unknown>([
        ["table", "texts"],
        ["column", "name"],
        ["start", 7],
        ["length", 5],
      ]),
      limit: 1,
    })) as { success: boolean; results: { substring: string }[] };
    expect(subNestedMap.success).toBe(true);
    expect(subNestedMap.results[0]?.substring).toBe("Smith");

    const subDirectTuple = (await tools.get("sqlite_text_substring")?.([
      "texts",
      "name",
      1,
      5,
    ])) as { success: boolean; code?: string };
    expect(subDirectTuple.success).toBe(false);
    expect(subDirectTuple.code).toBe("VALIDATION_ERROR");

    const subCodeModeTuple = (await codeModeTools.get(
      "sqlite_text_substring",
    )?.(["texts", "name", 1, 5])) as {
      success: boolean;
      results: { substring: string }[];
    };
    expect(subCodeModeTuple.success).toBe(true);
    expect(subCodeModeTuple.results[0]?.substring).toBe("Alice");
  });

  it("should resolve dotted tables with leading/swapped schema, 4-part identifiers, and fixed-mode upper/lower column collisions", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions());

    const caseSchemaDot = (await api.text.case(
      "temp",
      "dot.tbl",
      "name",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(caseSchemaDot.success).toBe(true);
    expect(caseSchemaDot.results[0]?.transformed).toBe("DOTVAL");

    const caseSwappedDot = (await api.text.case(
      "dot.tbl",
      "temp",
      "name",
      "lower",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(caseSwappedDot.success).toBe(true);
    expect(caseSwappedDot.results[0]?.transformed).toBe("dotval");

    const upperSchemaDot = (await api.text.upper(
      "temp",
      "dot.tbl",
      "name",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(upperSchemaDot.success).toBe(true);
    expect(upperSchemaDot.results[0]?.transformed).toBe("DOTVAL");

    const upperSwappedDot = (await api.text.upper(
      "dot.tbl",
      "temp",
      "name",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(upperSwappedDot.success).toBe(true);
    expect(upperSwappedDot.results[0]?.transformed).toBe("DOTVAL");

    const upperColCollision = (await api.text.upper(
      "dot.tbl",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(upperColCollision.success).toBe(true);
    expect(upperColCollision.results[0]?.transformed).toBe("UP_VAL");

    const upperRedundantMode = (await api.text.upper(
      "texts.name",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(upperRedundantMode.success).toBe(true);
    expect(upperRedundantMode.results[0]?.transformed).toBe("ALICE SMITH");

    const upperNullMode = (await api.text.upper({
      table: "texts",
      column: "name",
      mode: null,
      limit: 1,
    })) as { success: boolean; results: { transformed: string }[] };
    expect(upperNullMode.success).toBe(true);
    expect(upperNullMode.results[0]?.transformed).toBe("ALICE SMITH");

    const case4Part = (await api.text.case(
      "temp.dot.tbl.name",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(case4Part.success).toBe(true);
    expect(case4Part.results[0]?.transformed).toBe("DOTVAL");

    const caseSchema3PartCol = (await api.text.case(
      "temp",
      "dot.tbl.name",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(caseSchema3PartCol.success).toBe(true);
    expect(caseSchema3PartCol.results[0]?.transformed).toBe("DOTVAL");

    const case3PartColSwappedSchema = (await api.text.case(
      "dot.tbl.name",
      "temp",
      "upper",
    )) as { success: boolean; results: { transformed: string }[] };
    expect(case3PartColSwappedSchema.success).toBe(true);
    expect(case3PartColSwappedSchema.results[0]?.transformed).toBe("DOTVAL");

    const subSchemaDot = (await api.text.substring(
      "temp",
      "dot.tbl",
      "name",
      1,
      3,
    )) as { success: boolean; results: { substring: string }[] };
    expect(subSchemaDot.success).toBe(true);
    expect(subSchemaDot.results[0]?.substring).toBe("Dot");

    const subSwappedDot = (await api.text.substring(
      "dot.tbl",
      "temp",
      "name",
      4,
      3,
    )) as { success: boolean; results: { substring: string }[] };
    expect(subSwappedDot.success).toBe(true);
    expect(subSwappedDot.results[0]?.substring).toBe("Val");

    const sub4Part = (await api.text.substring(
      "temp.dot.tbl.name",
      1,
      3,
    )) as { success: boolean; results: { substring: string }[] };
    expect(sub4Part.success).toBe(true);
    expect(sub4Part.results[0]?.substring).toBe("Dot");

    const subSchema3PartCol = (await api.text.substring(
      "temp",
      "dot.tbl.name",
      1,
      3,
    )) as { success: boolean; results: { substring: string }[] };
    expect(subSchema3PartCol.success).toBe(true);
    expect(subSchema3PartCol.results[0]?.substring).toBe("Dot");

    const sub3PartColSwappedSchema = (await api.text.substring(
      "dot.tbl.name",
      "temp",
      1,
      3,
    )) as { success: boolean; results: { substring: string }[] };
    expect(sub3PartColSwappedSchema.success).toBe(true);
    expect(sub3PartColSwappedSchema.results[0]?.substring).toBe("Dot");
  });
});
