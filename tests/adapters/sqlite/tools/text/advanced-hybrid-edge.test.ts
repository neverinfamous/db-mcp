/**
 * Advanced & Hybrid Search Edge Cases Tests
 *
 * Covers:
 * - >510-char Levenshtein tail edit-distance calculation across chunks
 * - Unquoted 2-part table.column vs quoted "table.column" disambiguation when both columns exist
 * - Outer-quoted 3-part "schema.table.column" resolution in attached DBs
 * - 2-part/3-part column/vectorColumn table derivation when table is omitted
 * - Single-element Set/Array column/columns & Set techniques coercion
 * - Set, Int32Array/TypedArray, and sparse CSV handling in HybridSearchSchema & Code Mode
 * - Attached-DB and swapped (table, schema) positional calls in advancedSearch and hybridSearch
 * - Unqualified ftsTable fallback to table's schema in hybridSearch
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";

describe("Advanced & Hybrid Search Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  it("should compute accurate fuzzy similarity for >510-char strings differing only beyond char 510", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE long_tokens (id INTEGER PRIMARY KEY, val TEXT)`,
    );
    const prefix520 = "x".repeat(520);
    await adapter.executeWriteQuery(
      `INSERT INTO long_tokens VALUES (1, ?), (2, ?)`,
      [`${prefix520}_laptop`, `${prefix520}_desktop`],
    );

    const res = (await tools.get("sqlite_advanced_search")?.({
      table: "long_tokens",
      column: "val",
      searchTerm: `${prefix520}_laptop`,
      techniques: ["fuzzy"],
      fuzzyThreshold: 0.99,
    })) as {
      success: boolean;
      matches: { rowid: number; bestScore: number }[];
    };

    expect(res.success).toBe(true);
    const row1 = res.matches.find((m) => m.rowid === 1);
    const row2 = res.matches.find((m) => m.rowid === 2);
    expect(row1?.bestScore).toBe(1);
    expect(row2?.bestScore).toBeLessThan(1);
  });

  it("should disambiguate unquoted table.column vs quoted \"table.column\" when both columns exist", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE col_ambig (id INTEGER PRIMARY KEY, title TEXT, "col_ambig.title" TEXT, vec TEXT, "col_ambig.vec" TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO col_ambig VALUES
        (1, 'BareHit', 'PrefixedMiss', '[1.0, 0.0, 0.0]', '[0.0, 1.0, 0.0]'),
        (2, 'BareMiss', 'PrefixedHit', '[0.0, 1.0, 0.0]', '[1.0, 0.0, 0.0]')`,
    );

    // Unquoted 2-part col_ambig.title -> bare column "title"
    const advUnquoted = (await tools.get("sqlite_advanced_search")?.({
      table: "col_ambig",
      column: "col_ambig.title",
      searchTerm: "BareHit",
      techniques: ["exact"],
      conditions: [{ column: "col_ambig.title", operator: "eq", value: "BareHit" }],
    })) as {
      success: boolean;
      matchCount: number;
      matches: { rowid: number }[];
    };
    expect(advUnquoted.success).toBe(true);
    expect(advUnquoted.matchCount).toBe(1);
    expect(advUnquoted.matches[0]?.rowid).toBe(1);

    // Quoted '"col_ambig.title"' -> literal column "col_ambig.title"
    const advQuoted = (await tools.get("sqlite_advanced_search")?.({
      table: "col_ambig",
      column: '"col_ambig.title"',
      searchTerm: "PrefixedHit",
      techniques: ["exact"],
      conditions: [
        { column: '"col_ambig.title"', operator: "eq", value: "PrefixedHit" },
      ],
    })) as {
      success: boolean;
      matchCount: number;
      matches: { rowid: number }[];
    };
    expect(advQuoted.success).toBe(true);
    expect(advQuoted.matchCount).toBe(1);
    expect(advQuoted.matches[0]?.rowid).toBe(2);

    // Hybrid search unquoted col_ambig.vec vs quoted '"col_ambig.vec"'
    const hybUnquoted = (await tools.get("sqlite_hybrid_search")?.({
      table: "col_ambig",
      vectorColumn: "col_ambig.vec",
      queryVector: [1.0, 0.0, 0.0],
    })) as {
      success: boolean;
      results: { rowid: number; vectorSimilarity: number }[];
    };
    expect(hybUnquoted.success).toBe(true);
    expect(hybUnquoted.results[0]?.rowid).toBe(1);
    expect(hybUnquoted.results[0]?.vectorSimilarity).toBeCloseTo(1.0);

    const hybQuoted = (await tools.get("sqlite_hybrid_search")?.({
      table: "col_ambig",
      vectorColumn: '"col_ambig.vec"',
      queryVector: [1.0, 0.0, 0.0],
    })) as {
      success: boolean;
      results: { rowid: number; vectorSimilarity: number }[];
    };
    expect(hybQuoted.success).toBe(true);
    expect(hybQuoted.results[0]?.rowid).toBe(2);
    expect(hybQuoted.results[0]?.vectorSimilarity).toBeCloseTo(1.0);
  });

  it("should support 2-part/3-part column table derivation, Set techniques/columns, and 2-arg positional calls", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE prod_items (id INTEGER PRIMARY KEY, name TEXT, embedding TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO prod_items VALUES (1, 'Laptop Pro', '[1.0, 0.0, 0.0]'), (2, 'Desktop Mini', '[0.0, 1.0, 0.0]')`,
    );

    // Direct rejects Set containers while Code Mode derives table from 2-part/3-part column & Set containers
    const advDerivedDirect = (await tools.get("sqlite_advanced_search")?.({
      columns: new Set(["prod_items.name"]),
      searchTerm: "Laptop",
      techniques: new Set(["exact"]),
    })) as { success: boolean; code?: string };
    expect(advDerivedDirect.success).toBe(false);
    expect(advDerivedDirect.code).toBe("VALIDATION_ERROR");

    const advDerived = (await codeModeTools.get("sqlite_advanced_search")?.({
      columns: new Set(["prod_items.name"]),
      searchTerm: "Laptop",
      techniques: new Set(["exact"]),
    })) as {
      success: boolean;
      matchCount: number;
      matches: { rowid: number }[];
    };
    expect(advDerived.success).toBe(true);
    expect(advDerived.matchCount).toBe(1);
    expect(advDerived.matches[0]?.rowid).toBe(1);

    // Direct rejects Set containers while Code Mode supports Set/Int32Array queryVector
    const hybDerivedDirect = (await tools.get("sqlite_hybrid_search")?.({
      vectorColumn: new Set(["main.prod_items.embedding"]),
      queryVector: new Set([1, 0, -1]),
    })) as { success: boolean; code?: string };
    expect(hybDerivedDirect.success).toBe(false);
    expect(hybDerivedDirect.code).toBe("VALIDATION_ERROR");

    const hybDerivedSet = (await codeModeTools.get("sqlite_hybrid_search")?.({
      vectorColumn: new Set(["main.prod_items.embedding"]),
      queryVector: new Set([1, 0, -1]),
    })) as {
      success: boolean;
      results: { rowid: number; vectorSimilarity: number }[];
    };
    expect(hybDerivedSet.success).toBe(true);
    expect(hybDerivedSet.results[0]?.rowid).toBe(1);
    expect(hybDerivedSet.results[0]?.vectorSimilarity).toBeGreaterThan(0.5);

    const hybInt32 = (await tools.get("sqlite_hybrid_search")?.({
      table: "prod_items",
      vectorColumn: "embedding",
      queryVector: new Int32Array([0, 1, 0]),
    })) as {
      success: boolean;
      results: { rowid: number; vectorSimilarity: number }[];
    };
    expect(hybInt32.success).toBe(true);
    expect(hybInt32.results[0]?.rowid).toBe(2);
    expect(hybInt32.results[0]?.vectorSimilarity).toBeCloseTo(1.0);

    // Code Mode 2-arg ("prod_items.name", "Laptop"), outer-quoted 2-part/3-part, and 3-arg ("prod_items.name", "Laptop", new Set(["exact"]))
    const api = createSqliteApi(adapter.getToolDefinitions());
    const adv2Arg = (await api.text["advancedSearch"]?.(
      "prod_items.name",
      "Laptop",
    )) as { success: boolean; matchCount: number };
    expect(adv2Arg.success).toBe(true);
    expect(adv2Arg.matchCount).toBe(1);

    const advOuter2Arg = (await api.text["advancedSearch"]?.(
      '"prod_items.name"',
      "Laptop",
    )) as { success: boolean; matchCount: number };
    expect(advOuter2Arg.success).toBe(true);
    expect(advOuter2Arg.matchCount).toBe(1);

    const advOuter3Part2Arg = (await api.text["advancedSearch"]?.(
      '"main.prod_items.name"',
      "Laptop",
    )) as { success: boolean; matchCount: number };
    expect(advOuter3Part2Arg.success).toBe(true);
    expect(advOuter3Part2Arg.matchCount).toBe(1);

    const advJsonColDirect = (await tools.get("sqlite_advanced_search")?.({
      table: "prod_items",
      column: '["name"]',
      searchTerm: "Laptop",
    })) as { success: boolean; code?: string };
    expect(advJsonColDirect.success).toBe(false);
    expect(advJsonColDirect.code).toBe("COLUMN_NOT_FOUND");

    const advJsonColStr = (await codeModeTools.get("sqlite_advanced_search")?.({
      table: "prod_items",
      column: '["name"]',
      searchTerm: "Laptop",
    })) as { success: boolean; matchCount: number };
    expect(advJsonColStr.success).toBe(true);
    expect(advJsonColStr.matchCount).toBe(1);

    const advSchemaBoolTerm = (await api.text["advancedSearch"]?.(
      "main",
      "prod_items",
      "name",
      "true",
    )) as { success: boolean; searchTerm: string; facets?: unknown };
    expect(advSchemaBoolTerm.success).toBe(true);
    expect(advSchemaBoolTerm.searchTerm).toBe("true");
    expect(advSchemaBoolTerm.facets).toBeUndefined();

    const adv3ArgSet = (await api.text["advancedSearch"]?.(
      "prod_items.name",
      "Laptop",
      new Set(["exact"]),
    )) as { success: boolean; matchCount: number };
    expect(adv3ArgSet.success).toBe(true);
    expect(adv3ArgSet.matchCount).toBe(1);

    const hybQualifiedFirstArg = (await api.text["hybridSearch"]?.(
      "prod_items.embedding",
      [1.0, 0.0, 0.0],
    )) as { success: boolean; results: { rowid: number }[] };
    expect(hybQualifiedFirstArg.success).toBe(true);
    expect(hybQualifiedFirstArg.results[0]?.rowid).toBe(1);

    const hybOuter2Part = (await api.text["hybridSearch"]?.(
      '"prod_items.embedding"',
      [1.0, 0.0, 0.0],
    )) as { success: boolean; results: { rowid: number }[] };
    expect(hybOuter2Part.success).toBe(true);
    expect(hybOuter2Part.results[0]?.rowid).toBe(1);

    const hybOuter3Part = (await api.text["hybridSearch"]?.(
      '"main.prod_items.embedding"',
      [1.0, 0.0, 0.0],
    )) as { success: boolean; results: { rowid: number }[] };
    expect(hybOuter3Part.success).toBe(true);
    expect(hybOuter3Part.results[0]?.rowid).toBe(1);

    const hybNegZero = (await codeModeTools.get("sqlite_hybrid_search")?.({
      table: "prod_items",
      vectorColumn: '["embedding"]',
      queryVector: [-0.00001, 0.0, 0.0],
      metric: "dot",
    })) as {
      success: boolean;
      results: { rowid: number; vectorSimilarity: number }[];
    };
    expect(hybNegZero.success).toBe(true);
    expect(Object.is(hybNegZero.results[0]?.vectorSimilarity, -0)).toBe(false);
    expect(hybNegZero.results[0]?.vectorSimilarity).toBe(0);

    const advMapDirect = (await tools.get("sqlite_advanced_search")?.(
      new Map<string, unknown>([
        ["table", "prod_items"],
        ["column", "name"],
        ["searchTerm", "Laptop"],
      ]),
    )) as { success: boolean; code?: string };
    expect(advMapDirect.success).toBe(false);
    expect(advMapDirect.code).toBe("VALIDATION_ERROR");

    const advMapAndYesFacets = (await codeModeTools.get("sqlite_advanced_search")?.(
      new Map<string, unknown>([
        ["table", new Set(["prod_items"])],
        ["column", ["name"]],
        ["searchTerm", new Set(["Laptop"])],
        ["includeFacets", "yes"],
        ["limit", new Set([5])],
        ["whereClause", '{"id":1}'],
      ]),
    )) as { success: boolean; matchCount: number; facets?: Record<string, number> };
    expect(advMapAndYesFacets.success).toBe(true);
    expect(advMapAndYesFacets.matchCount).toBe(1);
    expect(advMapAndYesFacets.facets?.["exact"]).toBe(1);

    const hybTupleDirect = (await tools.get("sqlite_hybrid_search")?.({
      table: ["prod_items", "embedding", [1.0, 0.0, 0.0]],
      metric: "cosine",
    })) as { success: boolean; code?: string };
    expect(hybTupleDirect.success).toBe(false);
    expect(hybTupleDirect.code).toBe("VALIDATION_ERROR");

    const hybTupleUnwrap = (await codeModeTools.get("sqlite_hybrid_search")?.({
      table: ["prod_items", "embedding", [1.0, 0.0, 0.0]],
      metric: new Set(["cosine"]),
      whereClause: new Map([["id", 1]]),
    })) as { success: boolean; matchCount: number };
    expect(hybTupleUnwrap.success).toBe(true);
    expect(hybTupleUnwrap.matchCount).toBe(1);
  });

  it("should reject sparse CSV queryVector and invalid metric with structured VALIDATION_ERROR", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE sparse_test (id INTEGER PRIMARY KEY, title TEXT, embedding TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO sparse_test VALUES (1, 'Database Guide', '[1.0, 0.0, 0.0]')`,
    );

    const sparseDirect = (await tools.get("sqlite_hybrid_search")?.({
      table: "sparse_test",
      vectorColumn: "embedding",
      queryVector: "1.0, , 0.0",
    })) as { success: boolean; code?: string };
    expect(sparseDirect.success).toBe(false);
    expect(sparseDirect.code).toBe("VALIDATION_ERROR");

    const badMetricDirect = (await tools.get("sqlite_hybrid_search")?.({
      table: "sparse_test",
      vectorColumn: "embedding",
      queryVector: [1.0, 0.0, 0.0],
      metric: "manhattan",
    })) as { success: boolean; code?: string };
    expect(badMetricDirect.success).toBe(false);
    expect(badMetricDirect.code).toBe("VALIDATION_ERROR");

    const api = createSqliteApi(adapter.getToolDefinitions());
    const sparsePositional = (await api.text["hybridSearch"]?.(
      "sparse_test",
      "Database",
      "1.0, , 0.0",
    )) as { success: boolean; code?: string };
    expect(sparsePositional.success).toBe(false);
    expect(sparsePositional.code).toBe("VALIDATION_ERROR");
  });

  it("should support attached-DB positional, swapped (table, schema), outer-quoted 3-part columns, and unqualified ftsTable", async () => {
    await tools.get("sqlite_attach_database")?.({
      path: ":memory:",
      alias: "adv7_att",
    });
    try {
      await adapter.executeWriteQuery(
        `CREATE TABLE adv7_att.att_docs (id INTEGER PRIMARY KEY, title TEXT, vec TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO adv7_att.att_docs VALUES
          (1, 'Laptop Pro Guide', '[1.0, 0.0, 0.0]'),
          (2, 'Server Handbook', '[0.0, 1.0, 0.0]')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE adv7_att.att_docs_fts USING fts5(title, content='att_docs', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO adv7_att.att_docs_fts(rowid, title) SELECT id, title FROM adv7_att.att_docs`,
      );

      // Outer-quoted 3-part column in attached DB
      const advOuter3Part = (await tools.get("sqlite_advanced_search")?.({
        table: "adv7_att.att_docs",
        column: '"adv7_att.att_docs.title"',
        searchTerm: "Laptop",
      })) as { success: boolean; matchCount: number };
      expect(advOuter3Part.success).toBe(true);
      expect(advOuter3Part.matchCount).toBe(1);

      const hybOuter3Part = (await tools.get("sqlite_hybrid_search")?.({
        table: "adv7_att.att_docs",
        vectorColumn: '"adv7_att.att_docs.vec"',
        query: "Laptop",
        queryVector: [1.0, 0.0, 0.0],
        ftsTable: "att_docs_fts",
      })) as { success: boolean; matchCount: number };
      expect(hybOuter3Part.success).toBe(true);
      expect(hybOuter3Part.matchCount).toBe(2);

      const api = createSqliteApi(adapter.getToolDefinitions());

      // 4-arg attached-DB positional (schema, table, column, searchTerm) & swapped (table, schema, column, searchTerm)
      const advAtt4 = (await api.text["advancedSearch"]?.(
        "adv7_att",
        "att_docs",
        "title",
        "Laptop",
      )) as { success: boolean; matchCount: number };
      expect(advAtt4.success).toBe(true);
      expect(advAtt4.matchCount).toBe(1);

      const advAttSwapped = (await api.text["advancedSearch"]?.(
        "att_docs",
        "adv7_att",
        "title",
        "Laptop",
      )) as { success: boolean; matchCount: number };
      expect(advAttSwapped.success).toBe(true);
      expect(advAttSwapped.matchCount).toBe(1);

      // Hybrid search attached-DB positional: 3-arg, 4-arg, 5-arg, and swapped (table, schema)
      const hybAtt3Query = (await api.text["hybridSearch"]?.(
        "adv7_att",
        "att_docs",
        "Laptop",
      )) as { success: boolean; matchCount: number };
      expect(hybAtt3Query.success).toBe(true);
      expect(hybAtt3Query.matchCount).toBe(1);

      const hybAtt3Vec = (await api.text["hybridSearch"]?.(
        "adv7_att",
        "att_docs",
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hybAtt3Vec.success).toBe(true);
      expect(hybAtt3Vec.matchCount).toBe(2);

      const hybAtt4 = (await api.text["hybridSearch"]?.(
        "adv7_att",
        "att_docs",
        "Laptop",
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hybAtt4.success).toBe(true);
      expect(hybAtt4.matchCount).toBe(2);

      const hybAttSwapped4 = (await api.text["hybridSearch"]?.(
        "att_docs",
        "adv7_att",
        "Laptop",
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hybAttSwapped4.success).toBe(true);
      expect(hybAttSwapped4.matchCount).toBe(2);

      const hybAttSwapped5 = (await api.text["hybridSearch"]?.(
        "att_docs",
        "adv7_att",
        "vec",
        "Laptop",
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hybAttSwapped5.success).toBe(true);
      expect(hybAttSwapped5.matchCount).toBe(2);

      // Also create a shadowing main.att_docs table to verify ("table.col", "schema", ...) and swapped ("table", "schema", ...) target adv7_att
      await adapter.executeWriteQuery(
        `CREATE TABLE main.att_docs (id INTEGER PRIMARY KEY, title TEXT, vec TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO main.att_docs VALUES (99, 'Main Shadow Row', '[0.0, 0.0, 1.0]')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO adv7_att.att_docs VALUES (3, 'Exact Technique Term', '[1.0, 0.0, 0.0]')`,
      );

      const advDottedColSchema = (await api.text["advancedSearch"]?.(
        "att_docs.title",
        "adv7_att",
        "Laptop",
      )) as {
        success: boolean;
        searchTerm: string;
        matchCount: number;
        matches: { rowid: number }[];
      };
      expect(advDottedColSchema.success).toBe(true);
      expect(advDottedColSchema.searchTerm).toBe("Laptop");
      expect(advDottedColSchema.matchCount).toBe(1);
      expect(advDottedColSchema.matches[0]?.rowid).toBe(1);

      const advSwappedTechniqueTerm = (await api.text["advancedSearch"]?.(
        "att_docs",
        "adv7_att",
        "title",
        "exact",
      )) as {
        success: boolean;
        searchTerm: string;
        matchCount: number;
        matches: { rowid: number }[];
      };
      expect(advSwappedTechniqueTerm.success).toBe(true);
      expect(advSwappedTechniqueTerm.searchTerm).toBe("exact");
      expect(advSwappedTechniqueTerm.matchCount).toBe(1);
      expect(advSwappedTechniqueTerm.matches[0]?.rowid).toBe(3);

      const hybDottedColSchema4 = (await api.text["hybridSearch"]?.(
        "att_docs.vec",
        "adv7_att",
        "Laptop",
        [1.0, 0.0, 0.0],
      )) as {
        success: boolean;
        query: string;
        results: { rowid: number }[];
      };
      expect(hybDottedColSchema4.success).toBe(true);
      expect(hybDottedColSchema4.query).toBe("Laptop");
      expect(hybDottedColSchema4.results[0]?.rowid).toBe(1);

      const hybDottedColSchema3 = (await api.text["hybridSearch"]?.(
        "att_docs.vec",
        "adv7_att",
        [1.0, 0.0, 0.0],
      )) as {
        success: boolean;
        query: string;
        results: { rowid: number }[];
      };
      expect(hybDottedColSchema3.success).toBe(true);
      expect(hybDottedColSchema3.query).toBe("");
      expect(hybDottedColSchema3.results.some((r) => r.rowid === 99)).toBe(
        false,
      );

      const hybSwappedShadow4 = (await api.text["hybridSearch"]?.(
        "att_docs",
        "adv7_att",
        "Laptop",
        [1.0, 0.0, 0.0],
      )) as {
        success: boolean;
        results: { rowid: number }[];
      };
      expect(hybSwappedShadow4.success).toBe(true);
      expect(hybSwappedShadow4.results[0]?.rowid).toBe(1);
      expect(hybSwappedShadow4.results.some((r) => r.rowid === 99)).toBe(false);

      // Shadowing main.att_docs_fts must not hijack unqualified ftsTable when table targets adv7_att
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE main.att_docs_fts USING fts5(title, content='att_docs', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO main.att_docs_fts(rowid, title) VALUES (99, 'Laptop Shadow MainOnly')`,
      );
      const hybShadowFts = (await tools.get("sqlite_hybrid_search")?.({
        table: "adv7_att.att_docs",
        vectorColumn: "vec",
        ftsTable: "att_docs_fts",
        query: "Laptop",
        queryVector: [1.0, 0.0, 0.0],
      })) as {
        success: boolean;
        results: { rowid: number; ftsRank: number | null }[];
      };
      expect(hybShadowFts.success).toBe(true);
      expect(hybShadowFts.results.some((r) => r.rowid === 99)).toBe(false);
      expect(hybShadowFts.results.find((r) => r.rowid === 1)?.ftsRank).toBe(1);
    } finally {
      await tools.get("sqlite_detach_database")?.({ alias: "adv7_att" });
    }
  });

  it("should handle 2-part dotted/attached tables with numeric/boolean/natural-language searchTerms in advancedSearch and FTS5 boolean queries in positional hybridSearch", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE "adv.items" (id INTEGER PRIMARY KEY, col TEXT, big_val TEXT, vec TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "adv.items" VALUES
        (1, 'Phonetic, Smythe and Schmidt!', '9007199254741111', '[1.0, 0.0, 0.0]'),
        (2, 'machine and learning', '42', '[0.0, 1.0, 0.0]'),
        (3, 'true story!', '100', '[0.0, 0.0, 1.0]')`,
    );
    await adapter.executeWriteQuery(
      `CREATE VIRTUAL TABLE "adv.items_fts" USING fts5(col, content='adv.items', content_rowid='id')`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "adv.items_fts"(rowid, col) SELECT id, col FROM "adv.items"`,
    );

    const api = createSqliteApi(adapter.getToolDefinitions());

    // 1. 64-bit integer string searchTerm with techniques array on dotted table
    const t1 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "big_val",
      "9007199254741111",
      ["exact"],
    )) as { success: boolean; matchCount: number; matches: { rowid: number }[] };
    expect(t1.success).toBe(true);
    expect(t1.matchCount).toBe(1);
    expect(t1.matches[0]?.rowid).toBe(1);

    // 2. Multi-word phrase with punctuation & 'and'/'!' on dotted table
    const t2 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "col",
      "Phonetic, Smythe & Schmidt!",
      ["fuzzy"],
      0.6,
    )) as { success: boolean; matchCount: number };
    expect(t2.success).toBe(true);
    expect(t2.matchCount).toBe(1);

    // 3. 3-arg natural-language searchTerm containing 'and' or '!' on dotted table
    const t3 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "col",
      "machine and learning",
    )) as { success: boolean; matchCount: number; matches: { rowid: number }[] };
    expect(t3.success).toBe(true);
    expect(t3.matchCount).toBeGreaterThanOrEqual(1);
    expect(t3.matches[0]?.rowid).toBe(2);

    const t4 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "col",
      "story!",
    )) as { success: boolean; matchCount: number };
    expect(t4.success).toBe(true);
    expect(t4.matchCount).toBeGreaterThanOrEqual(1);

    // 4. Small integer string searchTerm with techniques array or float fuzzyThreshold on dotted table
    const t5 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "big_val",
      "42",
      ["exact"],
    )) as { success: boolean; matchCount: number; matches: { rowid: number }[] };
    expect(t5.success).toBe(true);
    expect(t5.matchCount).toBe(1);
    expect(t5.matches[0]?.rowid).toBe(2);

    const t6 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "big_val",
      "42",
      0.5,
    )) as { success: boolean; matchCount: number; matches: { rowid: number }[] };
    expect(t6.success).toBe(true);
    expect(t6.matchCount).toBe(1);
    expect(t6.matches[0]?.rowid).toBe(2);

    // 5. Boolean string searchTerm with techniques array on dotted table
    const t8 = (await api.text["advancedSearch"]?.(
      "adv.items",
      "col",
      "true",
      ["exact"],
    )) as { success: boolean; matchCount: number; matches: { rowid: number }[] };
    expect(t8.success).toBe(true);
    expect(t8.matchCount).toBe(1);
    expect(t8.matches[0]?.rowid).toBe(3);

    // 6. Positional hybridSearch with FTS5 boolean operators (OR, AND, !)
    const hOr = (await api.text["hybridSearch"]?.(
      "adv.items",
      "vec",
      "Smythe OR machine",
      [1.0, 0.0, 0.0],
    )) as { success: boolean; query: string; matchCount: number };
    expect(hOr.success).toBe(true);
    expect(hOr.query).toBe("Smythe OR machine");
    expect(hOr.matchCount).toBeGreaterThanOrEqual(2);

    const hAndBang = (await api.text["hybridSearch"]?.(
      "adv.items",
      "vec",
      "machine AND learning!",
      [0.0, 1.0, 0.0],
    )) as { success: boolean; query: string; matchCount: number };
    expect(hAndBang.success).toBe(true);
    expect(hAndBang.query).toBe("machine AND learning!");
    expect(hAndBang.matchCount).toBeGreaterThanOrEqual(1);
  });

  it("should resolve quoted dotted tables in attached DBs across 3-arg, 4-arg, and 5-arg advancedSearch and hybridSearch", async () => {
    await tools.get("sqlite_attach_database")?.({
      path: ":memory:",
      alias: "aux_dot7",
    });
    try {
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_dot7."stress.adv" (
          id INTEGER PRIMARY KEY,
          "col.text" TEXT,
          big_num INTEGER,
          meta BLOB,
          embedding BLOB
        )`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_dot7."stress.adv" (id, "col.text", big_num, meta, embedding) VALUES
          (9007199254740999, 'quantum_computing', 9007199254740995, '{"tag":"quantum_computing"}', '[1.0, 0.0, 0.0]'),
          (2, 'true', 42, '{"tag":"classical"}', '[0.0, 1.0, 0.0]'),
          (3, 'fuzzy', 200, NULL, '[0.0, 0.0, 1.0]')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE aux_dot7."stress.adv_fts" USING fts5("col.text", content='stress.adv', content_rowid='id')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_dot7."stress.adv_fts"(rowid, "col.text") SELECT id, "col.text" FROM aux_dot7."stress.adv"`,
      );

      const api = createSqliteApi(adapter.getToolDefinitions());

      // 4-arg attached DB with quoted dotted table + 64-bit integer string searchTerm (>1000)
      const advBigNum = (await api.text["advancedSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        "big_num",
        "9007199254740995",
      )) as {
        success: boolean;
        matchCount: number;
        matches: { rowid: string }[];
      };
      expect(advBigNum.success).toBe(true);
      expect(advBigNum.matchCount).toBe(1);
      expect(advBigNum.matches[0]?.rowid).toBe("9007199254740999");

      // 4-arg attached DB with quoted dotted table + general string searchTerm
      const advMeta = (await api.text["advancedSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        "meta",
        "quantum_computing",
      )) as { success: boolean; matchCount: number };
      expect(advMeta.success).toBe(true);
      expect(advMeta.matchCount).toBe(1);

      // 4-arg attached DB with quoted dotted table + boolean string searchTerm
      const advBool = (await api.text["advancedSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        '"col.text"',
        "true",
      )) as { success: boolean; matchCount: number; facets?: unknown };
      expect(advBool.success).toBe(true);
      expect(advBool.matchCount).toBeGreaterThanOrEqual(1);
      expect(advBool.facets).toBeUndefined();

      // 4-arg attached DB with quoted dotted table + technique-keyword searchTerm
      const advTech = (await api.text["advancedSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        '"col.text"',
        "fuzzy",
      )) as { success: boolean; matchCount: number };
      expect(advTech.success).toBe(true);
      expect(advTech.matchCount).toBeGreaterThanOrEqual(1);

      // Swapped 4-arg (dottedTable, schema, col, searchTerm) with boolean/out-of-range-numeric searchTerm
      const advSwappedBool = (await api.text["advancedSearch"]?.(
        '"stress.adv"',
        "aux_dot7",
        '"col.text"',
        "true",
      )) as { success: boolean; matchCount: number; facets?: unknown };
      expect(advSwappedBool.success).toBe(true);
      expect(advSwappedBool.matchCount).toBeGreaterThanOrEqual(1);
      expect(advSwappedBool.facets).toBeUndefined();

      const advSwappedBig = (await api.text["advancedSearch"]?.(
        '"stress.adv"',
        "aux_dot7",
        "big_num",
        "9007199254740995",
      )) as { success: boolean; matchCount: number };
      expect(advSwappedBig.success).toBe(true);
      expect(advSwappedBig.matchCount).toBe(1);

      // 5-arg swapped & schema-first with technique-keyword searchTerm + explicit techniques
      const adv5Tech = (await api.text["advancedSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        '"col.text"',
        "fuzzy",
        ["exact"],
      )) as { success: boolean; matchCount: number; techniques: string[] };
      expect(adv5Tech.success).toBe(true);
      expect(adv5Tech.matchCount).toBe(1);
      expect(adv5Tech.techniques).toEqual(["exact"]);

      const adv5Swapped = (await api.text["advancedSearch"]?.(
        '"stress.adv"',
        "aux_dot7",
        '"col.text"',
        "fuzzy",
        ["exact"],
      )) as { success: boolean; matchCount: number };
      expect(adv5Swapped.success).toBe(true);
      expect(adv5Swapped.matchCount).toBe(1);

      // Hybrid search 3-arg and 4-arg attached DB with quoted dotted table and default embedding column
      const hyb4DefaultVec = (await api.text["hybridSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        "quantum_computing",
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hyb4DefaultVec.success).toBe(true);
      expect(hyb4DefaultVec.matchCount).toBeGreaterThanOrEqual(1);

      const hyb3FtsOnly = (await api.text["hybridSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        "quantum_computing",
      )) as { success: boolean; matchCount: number };
      expect(hyb3FtsOnly.success).toBe(true);
      expect(hyb3FtsOnly.matchCount).toBe(1);

      const hyb3VecOnly = (await api.text["hybridSearch"]?.(
        "aux_dot7",
        '"stress.adv"',
        [1.0, 0.0, 0.0],
      )) as { success: boolean; matchCount: number };
      expect(hyb3VecOnly.success).toBe(true);
      expect(hyb3VecOnly.matchCount).toBe(3);

      const hybDottedFtsInAttached = (await tools.get("sqlite_hybrid_search")?.({
        table: 'aux_dot7."stress.adv"',
        vectorColumn: "embedding",
        ftsTable: "stress.adv_fts",
        query: "quantum_computing",
        queryVector: [1.0, 0.0, 0.0],
      })) as {
        success: boolean;
        results: { rowid: string | number; ftsRank: number | null }[];
      };
      expect(hybDottedFtsInAttached.success).toBe(true);
      expect(hybDottedFtsInAttached.results[0]?.rowid).toBe("9007199254740999");
      expect(hybDottedFtsInAttached.results[0]?.ftsRank).toBe(1);
    } finally {
      await tools.get("sqlite_detach_database")?.({ alias: "aux_dot7" });
    }
  });

  it("should resolve unqualified ftsTable when main table name contains a dot", async () => {
    await adapter.executeWriteQuery(
      `CREATE TABLE "dot.hyb" (id INTEGER PRIMARY KEY, "my.vec" TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.hyb" VALUES (1, '[1.0, 0.0, 0.0]'), (2, '[0.0, 1.0, 0.0]')`,
    );
    await adapter.executeWriteQuery(
      `CREATE VIRTUAL TABLE plain_hyb_fts USING fts5(title)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO plain_hyb_fts(rowid, title) VALUES (1, 'SQLite dotted table test')`,
    );

    const res = (await tools.get("sqlite_hybrid_search")?.({
      table: "dot.hyb",
      vectorColumn: "my.vec",
      ftsTable: "plain_hyb_fts",
      query: "SQLite",
      queryVector: [1.0, 0.0, 0.0],
    })) as {
      success: boolean;
      matchCount: number;
      results: { rowid: number; ftsRank: number | null; vectorSimilarity: number | null }[];
    };

    expect(res.success).toBe(true);
    expect(res.matchCount).toBe(2);
    expect(res.results[0]?.rowid).toBe(1);
    expect(res.results[0]?.ftsRank).toBe(1);
    expect(res.results[0]?.vectorSimilarity).toBeCloseTo(1.0);
  });
});
