/**
 * FTS (Full-Text Search) Tools Tests
 *
 * Tests for SQLite FTS5 tools:
 * create, search, rebuild, match_info, headline.
 *
 * Note: The test adapter uses NativeSqliteAdapter (better-sqlite3) which
 * includes FTS5 tools. The WASM adapter (sql.js) does NOT register FTS tools
 * since FTS5 is not available in WASM mode — see tools/index.ts.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("FTS Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Get tools as a map for easy access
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

  describe("FTS tools registration (native adapter)", () => {
    it("should register FTS tools in native adapter", () => {
      expect(tools.has("sqlite_fts_create")).toBe(true);
      expect(tools.has("sqlite_fts_search")).toBe(true);
      expect(tools.has("sqlite_fts_rebuild")).toBe(true);
      expect(tools.has("sqlite_fts_match_info")).toBe(true);
      expect(tools.has("sqlite_fts_headline")).toBe(true);
    });

    it("should NOT include FTS tools in shared WASM tool index", async () => {
      const { getAllToolDefinitions } =
        await import("../../../../src/adapters/sqlite/tools/index.js");
      const sharedTools = getAllToolDefinitions(
        adapter as unknown as import("../../../../src/adapters/sqlite/sqlite-adapter.js").SqliteAdapter,
      );
      const ftsTools = sharedTools.filter((t: { name: string }) =>
        t.name.includes("fts"),
      );
      expect(ftsTools).toHaveLength(0);
    });
  });

  describe("FTS Execution", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE documents (id INTEGER PRIMARY KEY, title TEXT, body TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO documents (title, body) VALUES ('First Post', 'Hello world, this is a test.')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO documents (title, body) VALUES ('Second Post', 'FTS5 is a powerful full-text search engine.')`,
      );
    });

    it("should create FTS table and triggers", async () => {
      const result = (await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
        createTriggers: true,
      })) as any;
      expect(result.success).toBe(true);
      expect(result.tableName).toBe("documents_fts");
      expect(result.triggersCreated).toBeDefined();
      expect(result.triggersCreated?.length).toBe(3);
    });

    it("should search FTS table and support facets", async () => {
      // First create
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });

      const searchAll = (await tools.get("sqlite_fts_search")?.({
        table: "documents_fts",
        query: "*",
        limit: 10,
      })) as any;
      expect(searchAll.success).toBe(true);
      expect(searchAll.rowCount).toBeGreaterThan(0);

      const searchSpecific = (await tools.get("sqlite_fts_search")?.({
        table: "documents_fts",
        query: "powerful",
        highlight: true,
        limit: 10,
        includeFacets: true,
      })) as any;
      expect(searchSpecific.success).toBe(true);
      expect(searchSpecific.results[0].snippet).toBeDefined();
      expect(searchSpecific.facets).toBeDefined();
      expect(typeof searchSpecific.facets.title).toBe("number");
    });

    it("should support cursor-based pagination", async () => {
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });

      const firstPage = (await tools.get("sqlite_fts_search")?.({
        table: "documents_fts",
        query: "*",
        limit: 1,
        includeRowData: true,
      })) as any;
      expect(firstPage.success).toBe(true);
      expect(firstPage.results).toHaveLength(1);
      expect(firstPage.nextCursor).toBeDefined();

      const secondPage = (await tools.get("sqlite_fts_search")?.({
        table: "documents_fts",
        query: "*",
        limit: 1,
        includeRowData: true,
        cursor: firstPage.nextCursor,
      })) as any;
      expect(secondPage.success).toBe(true);
      expect(secondPage.results).toHaveLength(1);
      expect(secondPage.results[0].title).not.toBe(firstPage.results[0].title);
    });

    it("should search with column filters", async () => {
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });
      const searchSpecific = (await tools.get("sqlite_fts_search")?.({
        table: "documents_fts",
        query: "Hello",
        columns: ["body"],
        limit: 10,
      })) as any;
      expect(searchSpecific.success).toBe(true);
      expect(searchSpecific.results[0].body).toContain("Hello");
    });

    it("should rebuild FTS index", async () => {
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });
      const rebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "documents_fts",
      })) as any;
      expect(rebuild.success).toBe(true);
    });

    it("should return match info", async () => {
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });
      const matchInfo = (await tools.get("sqlite_fts_match_info")?.({
        table: "documents_fts",
        query: "test",
        format: "bm25",
      })) as any;
      expect(matchInfo.success).toBe(true);
      expect(matchInfo.results[0].bm25).toBeDefined();
    });

    it("should generate headlines", async () => {
      await tools.get("sqlite_fts_create")?.({
        ftsTable: "documents_fts",
        sourceTable: "documents",
        columns: ["title", "body"],
      });
      const headline = (await tools.get("sqlite_fts_headline")?.({
        table: "documents_fts",
        query: "engine",
        column: "body",
      })) as any;
      expect(headline.success).toBe(true);
      expect(headline.results[0].headline).toBeDefined();
      expect(headline.results[0].snippet).toBeDefined();

      const wildcard = (await tools.get("sqlite_fts_headline")?.({
        table: "documents_fts",
        query: "*",
        column: "body",
      })) as any;
      expect(wildcard.success).toBe(true);
    });
  });

  describe("Error Paths", () => {
    it("should handle missing table in create", async () => {
      const result = (await tools.get("sqlite_fts_create")?.({
        columns: ["title"],
      })) as any;
      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });

    it("should handle invalid table in search", async () => {
      const result = (await tools.get("sqlite_fts_search")?.({
        table: "nonexistent",
        query: "test",
      })) as Record<string, unknown>;
      expect(result["success"]).toBe(false);
      expect(result["code"]).toBe("TABLE_NOT_FOUND");
    });

    it("should not drop existing FTS5 table when recreation validation fails", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE docs_safe (id INTEGER PRIMARY KEY, title TEXT, rank TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO docs_safe (title, rank) VALUES ('keep me safe', 'r1')`,
      );
      const created = (await tools.get("sqlite_fts_create")?.({
        tableName: "docs_safe_fts",
        sourceTable: "docs_safe",
        columns: ["title"],
      })) as Record<string, unknown>;
      expect(created["success"]).toBe(true);

      for (const badCols of [["nonexistent_col"], ["rank"], ["rowid"], ["docs_safe_fts"]]) {
        const badRecreate = (await tools.get("sqlite_fts_create")?.({
          tableName: "docs_safe_fts",
          sourceTable: badCols[0] === "nonexistent_col" ? "docs_safe" : undefined,
          columns: badCols,
        })) as Record<string, unknown>;
        expect(badRecreate["success"]).toBe(false);
      }

      const searchAfter = (await tools.get("sqlite_fts_search")?.({
        table: "docs_safe_fts",
        query: "keep",
      })) as Record<string, unknown>;
      expect(searchAfter["success"]).toBe(true);
      expect(searchAfter["rowCount"]).toBe(1);
    });

    it("should reject overwriting non-FTS5 virtual tables such as rtree", async () => {
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE bbox_rtree USING rtree(id, minX, maxX, minY, maxY)`,
      );
      const res = (await tools.get("sqlite_fts_create")?.({
        tableName: "bbox_rtree",
        columns: ["title"],
      })) as Record<string, unknown>;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    });

    it("should validate prefix, whitespace identifiers, duplicate normalized columns, dotted tables, shadowed rowid, and string columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.src" (id INTEGER PRIMARY KEY, "dot.col" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.src" ("dot.col") VALUES ('dotted content')`,
      );

      for (const badInput of [
        { tableName: "bad_prefix_fts", columns: ["title"], prefix: "invalid" },
        { tableName: "zero_prefix_fts", columns: ["title"], prefix: 0 },
        { tableName: "   ", columns: ["title"] },
        { tableName: "ws_src_fts", sourceTable: "   ", columns: ["title"] },
        { tableName: "dup_fts", sourceTable: "dot.src", columns: ["dot.col", '"dot.col"'] },
      ]) {
        const res = (await tools.get("sqlite_fts_create")?.(badInput)) as Record<string, unknown>;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      // Direct MCP rejects blank canonical tableName (no fallback to table alias)
      const directBlankDotFts = (await tools.get("sqlite_fts_create")?.({
        tableName: "",
        table: "  dot.fts  ",
        source: "  dot.src  ",
        cols: "dot.src.dot.col",
        triggers: true,
      })) as Record<string, unknown>;
      expect(directBlankDotFts["success"]).toBe(false);
      expect(directBlankDotFts["code"]).toBe("VALIDATION_ERROR");

      // Code Mode retains empty canonical + valid alias fallback
      const rawFtsCreate = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_fts_create");
      expect(rawFtsCreate).toBeDefined();
      const dotFts = (await rawFtsCreate?.handler(
        {
          tableName: "",
          table: "  dot.fts  ",
          source: "  dot.src  ",
          cols: "dot.src.dot.col",
          triggers: true,
        },
        {
          timestamp: new Date(),
          requestId: "test-cm-dot-fts",
          isCodeMode: true,
        },
      )) as Record<string, unknown>;
      expect(dotFts["success"]).toBe(true);

      await adapter.executeWriteQuery(
        `CREATE TABLE shadow_fts_src (rowid TEXT, k1 INTEGER, k2 TEXT, body TEXT, PRIMARY KEY (k1, k2))`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO shadow_fts_src VALUES ('u1', 100, 'a', 'shadowed rowid text'), ('u2', 100, 'b', 'second shadowed row')`,
      );
      const shadowFts = (await tools.get("sqlite_fts_create")?.({
        tableName: "shadow_fts_idx",
        sourceTable: "shadow_fts_src",
        columns: ["body"],
        createTriggers: true,
        columnsize: true,
      })) as Record<string, unknown>;
      expect(shadowFts["success"]).toBe(true);
      const shadowSearch = (await tools.get("sqlite_fts_search")?.({
        table: "shadow_fts_idx",
        query: "shadowed",
      })) as Record<string, unknown>;
      expect(shadowSearch["rowCount"]).toBe(2);

      await adapter.executeWriteQuery(`CREATE TEMP TABLE temp_fts_src (id INTEGER PRIMARY KEY, title TEXT)`);
      const tempFtsRes = (await tools.get("sqlite_fts_create")?.({
        tableName: "temp_fts_idx",
        sourceTable: "temp_fts_src",
        columns: ["title"],
        createTriggers: false,
        columnsize: false,
      })) as Record<string, unknown>;
      expect(tempFtsRes["success"]).toBe(true);

      const leadDot = (await tools.get("sqlite_fts_create")?.({
        tableName: ".lead_fts",
        columns: '"title", "body"',
      })) as Record<string, unknown>;
      expect(leadDot["success"]).toBe(true);
      const checkLead = await adapter.executeReadQuery(
        `SELECT name FROM sqlite_master WHERE name = '.lead_fts'`,
      );
      expect(checkLead.rows?.length).toBe(1);

      for (const reservedInput of [
        { tableName: "sqlite_reserved_fts", columns: ["title"] },
        { tableName: "sys_fts", sourceTable: "sqlite_master", columns: ["name"] },
        { tableName: "shad_src_fts", sourceTable: ".lead_fts_data", columns: ["block"] },
      ]) {
        const res = (await tools.get("sqlite_fts_create")?.(reservedInput)) as Record<string, unknown>;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }
      const orphanCheck = await adapter.executeReadQuery(
        `SELECT name FROM sqlite_master WHERE name IN ('sys_fts', 'shad_src_fts')`,
      );
      expect(orphanCheck.rows?.length ?? 0).toBe(0);
    });

    it("should handle views, system tables, table-qualified columns, detail=none, contentless, and dropped external content tables in search and rebuild", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE ext_docs (id INTEGER PRIMARY KEY, title TEXT, body TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ext_docs (title, body) VALUES ('Alpha Guide', 'SQLite FTS5 indexing')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIEW docs_view AS SELECT * FROM ext_docs`,
      );
      await tools.get("sqlite_fts_create")?.({
        tableName: "ext_docs_fts",
        sourceTable: "ext_docs",
        columns: ["title", "body"],
      });

      // Views and system tables should return VALIDATION_ERROR (not TABLE_NOT_FOUND)
      const viewSearch = (await tools.get("sqlite_fts_search")?.({
        table: "docs_view",
        query: "Alpha",
      })) as Record<string, unknown>;
      expect(viewSearch["success"]).toBe(false);
      expect(viewSearch["code"]).toBe("VALIDATION_ERROR");

      const sysRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "sqlite_master",
      })) as Record<string, unknown>;
      expect(sysRebuild["success"]).toBe(false);
      expect(sysRebuild["code"]).toBe("VALIDATION_ERROR");

      // Table-qualified columns, comma-separated/JSON string columns, and '1'/'0' boolean coercion (Code Mode)
      const qualSearch = (await codeModeTools.get("sqlite_fts_search")?.({
        table: "ext_docs_fts",
        query: "Alpha",
        columns: "ext_docs_fts.title, body",
        includeFacets: "1",
        highlight: "1",
      })) as Record<string, unknown>;
      expect(qualSearch["success"]).toBe(true);
      expect(qualSearch["rowCount"]).toBe(1);
      expect((qualSearch["facets"] as Record<string, number>)["title"]).toBe(1);

      // Hidden FTS5 columns (rank, tableName) and empty string columns should fail validation/lookup even on wildcard query
      for (const badCol of ["rank", "ext_docs_fts", "rowid", ""]) {
        const badColRes = (await tools.get("sqlite_fts_search")?.({
          table: "ext_docs_fts",
          query: "*",
          columns: badCol === "" ? "" : [badCol],
        })) as Record<string, unknown>;
        expect(badColRes["success"]).toBe(false);
        expect(badColRes["code"]).toBe(
          badCol === "" ? "VALIDATION_ERROR" : "COLUMN_NOT_FOUND",
        );
      }

      // detail=none column filter should return VALIDATION_ERROR
      await tools.get("sqlite_fts_create")?.({
        tableName: "none_fts",
        columns: ["title", "body"],
        detail: "none",
      });
      const noneColSearch = (await tools.get("sqlite_fts_search")?.({
        table: "none_fts",
        query: "Alpha",
        columns: ["title"],
      })) as Record<string, unknown>;
      expect(noneColSearch["success"]).toBe(false);
      expect(noneColSearch["code"]).toBe("VALIDATION_ERROR");

      // Contentless FTS5 table rebuild should return VALIDATION_ERROR
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE contentless_fts USING fts5(title, content='')`,
      );
      const contentlessRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "contentless_fts",
      })) as Record<string, unknown>;
      expect(contentlessRebuild["success"]).toBe(false);
      expect(contentlessRebuild["code"]).toBe("VALIDATION_ERROR");

      // Dropped external content table rebuild should return TABLE_NOT_FOUND with unquoted resourceName
      await adapter.executeWriteQuery(`DROP TABLE ext_docs`);
      const droppedExtRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "ext_docs_fts",
      })) as Record<string, unknown>;
      expect(droppedExtRebuild["success"]).toBe(false);
      expect(droppedExtRebuild["code"]).toBe("TABLE_NOT_FOUND");
      expect(
        (droppedExtRebuild["details"] as Record<string, unknown>)?.[
          "resourceName"
        ],
      ).toBe("ext_docs");

      // Dropped external content table in ftsHeadline and ftsMatchInfo should also return TABLE_NOT_FOUND
      const droppedExtHeadline = (await tools.get("sqlite_fts_headline")?.({
        table: "ext_docs_fts",
        query: "SQLite",
      })) as Record<string, unknown>;
      expect(droppedExtHeadline["success"]).toBe(false);
      expect(droppedExtHeadline["code"]).toBe("TABLE_NOT_FOUND");

      const droppedExtMatch = (await tools.get("sqlite_fts_match_info")?.({
        table: "ext_docs_fts",
        query: "Alpha",
      })) as Record<string, unknown>;
      expect(droppedExtMatch["success"]).toBe(false);
      expect(droppedExtMatch["code"]).toBe("TABLE_NOT_FOUND");
      expect(
        (droppedExtMatch["details"] as Record<string, unknown>)?.[
          "resourceName"
        ],
      ).toBe("ext_docs");
    });

    it("should validate fts_match_info and fts_headline edge cases, aliases, detail modes, and dotted columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE "dot.fts" USING fts5("col.one", ".lead")`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.fts" VALUES ('database sqlite', 'full text search')`,
      );

      // Quoted and bare dotted column names in fts_headline (Code Mode string boolean coercion)
      const headQuotedCol = (await codeModeTools.get("sqlite_fts_headline")?.({
        fts_table: '"dot.fts"',
        search_term: "database",
        col: '"col.one"',
        start_sel: "[",
        stop_sel: "]",
        snippet_words: 5,
        include_row_data: "true",
      })) as Record<string, unknown>;
      expect(headQuotedCol["success"]).toBe(true);
      const headRows = headQuotedCol["results"] as Record<string, unknown>[];
      expect(headRows[0]?.["headline"]).toBe("[database] sqlite");
      expect(headRows[0]?.["col.one"]).toBe("database sqlite");

      const headLeadCol = (await tools.get("sqlite_fts_headline")?.({
        table: "dot.fts",
        query: "search",
        column: '".lead"',
      })) as Record<string, unknown>;
      expect(headLeadCol["success"]).toBe(true);

      // 3-part schema.table.column and columns string alias in fts_headline
      const headSchemaCol = (await tools.get("sqlite_fts_headline")?.({
        table: "dot.fts",
        query: "search",
        columns: 'main."dot.fts".".lead"',
      })) as Record<string, unknown>;
      expect(headSchemaCol["success"]).toBe(true);
      expect(
        (headSchemaCol["results"] as Record<string, unknown>[])[0]?.[
          "headline"
        ],
      ).toBe("full text <b>search</b>");

      // Empty/whitespace validation, multi-column rejection, and null-byte markers in fts_headline
      for (const badInput of [
        { table: "", query: "database" },
        { table: "   ", query: "database" },
        { table: "dot.fts", query: "   " },
        { table: "dot.fts", query: "\0" },
        { table: "dot.fts", query: "database", column: "" },
        { table: "dot.fts", query: "database", column: "   " },
        { table: "dot.fts", query: "database", column: '""' },
        { table: "dot.fts", query: "database", column: "title\0" },
        { table: "dot.fts", query: "database", columns: [] },
        { table: "dot.fts", query: "database", columns: ["col.one", ".lead"] },
        { table: "dot.fts", query: "database", startSel: "<b>\0" },
        { table: "dot.fts", query: "database", stopSel: "</b>\0" },
      ]) {
        const res = (await tools.get("sqlite_fts_headline")?.(
          badInput,
        )) as Record<string, unknown>;
        expect(res["success"]).toBe(false);
        expect(res["category"]).toBe("validation");
      }

      // fts_match_info aliases, whitespace format (Code Mode), bm25Weights string/TypedArray coercion, and empty bm25Weights validation
      const matchAlias = (await codeModeTools.get("sqlite_fts_match_info")?.({
        fts_table: "dot.fts",
        search: "database",
        scoring: " rank ",
        weights: undefined,
      })) as Record<string, unknown>;
      expect(matchAlias["success"]).toBe(true);

      const coercedWeights = (await tools.get("sqlite_fts_match_info")?.({
        table: "dot.fts",
        query: "database",
        bm25Weights: "[2.0, 1.0]",
      })) as Record<string, unknown>;
      expect(coercedWeights["success"]).toBe(true);

      const zeroWeights = (await tools.get("sqlite_fts_match_info")?.({
        table: "dot.fts",
        query: "database",
        bm25Weights: [0, 0],
      })) as Record<string, unknown>;
      expect(zeroWeights["success"]).toBe(true);
      const zeroWeightRows = zeroWeights["results"] as Record<string, unknown>[];
      expect(Object.is(zeroWeightRows[0]?.["bm25"], -0)).toBe(false);
      expect(zeroWeightRows[0]?.["bm25"]).toBe(0);

      const unquotedDotColMatch = (await tools.get("sqlite_fts_match_info")?.({
        table: "dot.fts",
        query: "col.one:database",
      })) as Record<string, unknown>;
      expect(unquotedDotColMatch["success"]).toBe(true);
      expect(unquotedDotColMatch["rowCount"]).toBe(1);

      // User column named bm25 should not shadow ORDER BY bm25(...) ranking
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE bm25_shadow_fts USING fts5(title, bm25)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO bm25_shadow_fts(rowid, title, bm25) VALUES (1, 'sqlite database guide', 'zzz'), (2, 'sqlite sqlite sqlite database', 'aaa')`,
      );
      const shadowMatch = (await tools.get("sqlite_fts_match_info")?.({
        table: "bm25_shadow_fts",
        query: "sqlite",
        format: "bm25",
        includeRowData: true,
      })) as Record<string, unknown>;
      expect(shadowMatch["success"]).toBe(true);
      const shadowRows = shadowMatch["results"] as Record<string, unknown>[];
      expect(shadowRows[0]?.["rowid"]).toBe(2);
      expect(typeof shadowRows[0]?.["bm25"]).toBe("number");

      const emptyWeights = (await tools.get("sqlite_fts_match_info")?.({
        table: "dot.fts",
        query: "database",
        bm25Weights: [],
      })) as Record<string, unknown>;
      expect(emptyWeights["success"]).toBe(false);
      expect(emptyWeights["code"]).toBe("VALIDATION_ERROR");

      // detail=none and detail=column query restrictions in fts_match_info and fts_headline
      await tools.get("sqlite_fts_create")?.({
        tableName: "detail_none_fts",
        columns: ["title", "body"],
        detail: "none",
      });
      await adapter.executeWriteQuery(
        `INSERT INTO detail_none_fts VALUES ('Database Guide', 'SQLite FTS5 indexing')`,
      );
      const noneColMatch = (await tools.get("sqlite_fts_match_info")?.({
        table: "detail_none_fts",
        query: "title:Database",
      })) as Record<string, unknown>;
      expect(noneColMatch["success"]).toBe(false);
      expect(noneColMatch["category"]).toBe("validation");

      const nonePhraseHead = (await tools.get("sqlite_fts_headline")?.({
        table: "detail_none_fts",
        query: '"SQLite FTS5"',
      })) as Record<string, unknown>;
      expect(nonePhraseHead["success"]).toBe(false);
      expect(nonePhraseHead["category"]).toBe("validation");

      // 64-bit integer rowid and column preservation, quoted CSV columns, quoted column filters,
      // 3-part schema validation, explicit schema parameter, and dropped external content columns
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE big_fts USING fts5("col,comma", "col.dot")`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO big_fts(rowid, "col,comma", "col.dot") VALUES (9007199254740993, 'bigpos_token', 9007199254740995), (-9007199254740993, 'bigneg_token', -9007199254740995)`,
      );

      const bigSearch = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        query: "bigpos_token",
        columns: '"col,comma", "col.dot"',
      })) as Record<string, unknown>;
      expect(bigSearch["success"]).toBe(true);
      const bigRows = bigSearch["results"] as Record<string, unknown>[];
      expect(bigRows[0]?.["rowid"]).toBe("9007199254740993");
      expect(bigRows[0]?.["col.dot"]).toBe("9007199254740995");

      const bigWildcard = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        query: "*",
      })) as Record<string, unknown>;
      expect(bigWildcard["success"]).toBe(true);
      const bigWildRows = bigWildcard["results"] as Record<string, unknown>[];
      expect(bigWildRows[0]?.["rowid"]).toBe("-9007199254740993");

      // Quoted column filter in query & invalid parenthesized column prefix sanitization
      const quotedQueryFilter = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        query: '"col,comma":bigpos_token',
      })) as Record<string, unknown>;
      expect(quotedQueryFilter["success"]).toBe(true);
      expect(quotedQueryFilter["rowCount"]).toBe(1);

      const badParenFilter = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        query: "badcol:(bigpos_token OR bigneg_token)",
      })) as Record<string, unknown>;
      expect(badParenFilter["success"]).toBe(true);

      // 3-part schema mismatch on columns should fail
      const bad3PartSchema = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        query: "bigpos_token",
        columns: ['temp.big_fts."col,comma"'],
      })) as Record<string, unknown>;
      expect(bad3PartSchema["success"]).toBe(false);
      expect(bad3PartSchema["code"]).toBe("COLUMN_NOT_FOUND");

      // Temp FTS table with explicit schema and swapped 2-arg positional (schema, table) in fts_rebuild
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE temp.big_fts USING fts5(title)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.big_fts VALUES ('temp_only_value')`,
      );
      const tempSearch = (await tools.get("sqlite_fts_search")?.({
        schema: "temp",
        table: "big_fts",
        query: "temp_only_value",
      })) as Record<string, unknown>;
      expect(tempSearch["success"]).toBe(true);
      expect(tempSearch["rowCount"]).toBe(1);

      const tempMatchInfo = (await tools.get("sqlite_fts_match_info")?.({
        schema: "temp",
        table: "big_fts",
        query: "temp_only_value",
      })) as Record<string, unknown>;
      expect(tempMatchInfo["success"]).toBe(true);
      expect(tempMatchInfo["rowCount"]).toBe(1);

      const tempHeadline = (await tools.get("sqlite_fts_headline")?.({
        schema: "temp",
        table: "big_fts",
        query: "temp_only_value",
        column: "*",
        maxTokens: 5,
      })) as Record<string, unknown>;
      expect(tempHeadline["success"]).toBe(true);
      expect(tempHeadline["rowCount"]).toBe(1);

      const swappedRebuild = (await codeModeTools.get("sqlite_fts_rebuild")?.({
        table: "temp",
        schema: "big_fts",
      })) as Record<string, unknown>;
      expect(swappedRebuild["success"]).toBe(true);
      expect(swappedRebuild["tableName"]).toBe("big_fts");

      // Dropped column on external content table
      await adapter.executeWriteQuery(
        `CREATE TABLE ext_col_src (id INTEGER PRIMARY KEY, title TEXT, body TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ext_col_src VALUES (1, 'Alpha', 'Beta')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE ext_col_fts USING fts5(title, body, content='ext_col_src', content_rowid='id')`,
      );
      await tools.get("sqlite_fts_rebuild")?.({ table: "ext_col_fts" });
      await adapter.executeWriteQuery(
        `ALTER TABLE ext_col_src DROP COLUMN body`,
      );

      const extColSearch = (await tools.get("sqlite_fts_search")?.({
        table: "ext_col_fts",
        query: "Alpha",
      })) as Record<string, unknown>;
      expect(extColSearch["success"]).toBe(false);
      expect(extColSearch["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(extColSearch["error"])).toContain(
        "external content table 'ext_col_src'",
      );

      const extColMatch = (await tools.get("sqlite_fts_match_info")?.({
        table: "ext_col_fts",
        query: "Alpha",
      })) as Record<string, unknown>;
      expect(extColMatch["success"]).toBe(false);
      expect(extColMatch["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(extColMatch["error"])).toContain(
        "external content table 'ext_col_src'",
      );

      const extColHeadline = (await tools.get("sqlite_fts_headline")?.({
        table: "ext_col_fts",
        query: "Alpha",
      })) as Record<string, unknown>;
      expect(extColHeadline["success"]).toBe(false);
      expect(extColHeadline["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(extColHeadline["error"])).toContain(
        "external content table 'ext_col_src'",
      );

      const extColRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "ext_col_fts",
      })) as Record<string, unknown>;
      expect(extColRebuild["success"]).toBe(false);
      expect(extColRebuild["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(extColRebuild["error"])).toContain(
        "external content table 'ext_col_src'",
      );

      // Spaced column dropped on external content table preserves full column name
      await adapter.executeWriteQuery(
        `CREATE TABLE ext_spaced_src (id INTEGER PRIMARY KEY, "my col" TEXT, keep_col TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ext_spaced_src VALUES (1, 'Alpha', 'Beta')`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE ext_spaced_fts USING fts5("my col", keep_col, content='ext_spaced_src', content_rowid='id')`,
      );
      await tools.get("sqlite_fts_rebuild")?.({ table: "ext_spaced_fts" });
      await adapter.executeWriteQuery(
        `ALTER TABLE ext_spaced_src DROP COLUMN "my col"`,
      );

      const spacedSearchErr = (await tools.get("sqlite_fts_search")?.({
        table: "ext_spaced_fts",
        query: "Beta",
      })) as Record<string, unknown>;
      expect(spacedSearchErr["success"]).toBe(false);
      expect(spacedSearchErr["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(spacedSearchErr["error"])).toContain("Column 'my col'");

      const spacedRebuildErr = (await tools.get("sqlite_fts_rebuild")?.({
        table: "ext_spaced_fts",
      })) as Record<string, unknown>;
      expect(spacedRebuildErr["success"]).toBe(false);
      expect(spacedRebuildErr["code"]).toBe("COLUMN_NOT_FOUND");
      expect(String(spacedRebuildErr["error"])).toContain("Column 'my col'");

      // Wildcard columns (* and table.* and schema.table.*), null optionals, BigInt, maxRows, and alias (Code Mode)
      const wildColSearch = (await codeModeTools.get("sqlite_fts_search")?.({
        table: "big_fts",
        alias: "main",
        query: "bigpos_token",
        columns: ["main.big_fts.*"],
        maxRows: 1n,
        offset: -0,
        highlight: null,
        includeRowData: null,
        includeFacets: null,
        cursor: null,
      })) as Record<string, unknown>;
      expect(wildColSearch["success"]).toBe(true);
      expect(wildColSearch["rowCount"]).toBe(1);

      const wildColHeadline = (await tools.get("sqlite_fts_headline")?.({
        table: "big_fts",
        alias: "main",
        query: "bigpos_token",
        column: "big_fts.*",
        maxRows: 1,
        startSel: null,
        stopSel: null,
      })) as Record<string, unknown>;
      expect(wildColHeadline["success"]).toBe(true);
      expect(wildColHeadline["rowCount"]).toBe(1);

      const nullSchemaRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "big_fts",
        schema: null,
      })) as Record<string, unknown>;
      expect(nullSchemaRebuild["success"]).toBe(true);

      // Explicit empty/whitespace schema should fail with INVALID_IDENTIFIER
      const emptySchemaSearch = (await tools.get("sqlite_fts_search")?.({
        table: "big_fts",
        schema: "   ",
        query: "bigpos_token",
      })) as Record<string, unknown>;
      expect(emptySchemaSearch["success"]).toBe(false);
      expect(emptySchemaSearch["code"]).toBe("INVALID_IDENTIFIER");

      const emptySchemaRebuild = (await tools.get("sqlite_fts_rebuild")?.({
        table: "big_fts",
        schema: "",
      })) as Record<string, unknown>;
      expect(emptySchemaRebuild["success"]).toBe(false);
      expect(emptySchemaRebuild["code"]).toBe("INVALID_IDENTIFIER");

      // Main FTS creation and rebuild when shadowed by a temp FTS table of the same name
      await adapter.executeWriteQuery(
        `CREATE TABLE main_shadow_src (id INTEGER PRIMARY KEY, title TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO main_shadow_src (title) VALUES ('main_shadow_indexed_token')`,
      );
      await tools.get("sqlite_fts_create")?.({
        schema: "temp",
        tableName: "shadow_target_fts",
        columns: ["other_col"],
      });
      const mainShadowFts = (await tools.get("sqlite_fts_create")?.({
        tableName: "shadow_target_fts",
        sourceTable: "main_shadow_src",
        columns: ['"main.main_shadow_src.title"'],
      })) as Record<string, unknown>;
      expect(mainShadowFts["success"]).toBe(true);
      const mainShadowSearch = (await tools.get("sqlite_fts_search")?.({
        schema: "main",
        table: "shadow_target_fts",
        query: "main_shadow_indexed_token",
      })) as Record<string, unknown>;
      expect(mainShadowSearch["success"]).toBe(true);
      expect(mainShadowSearch["rowCount"]).toBe(1);

      // Schema-first Code Mode positional signatures (2-arg options, 3-arg attached standalone, 4-arg attached external content)
      const { createSqliteApi } = await import(
        "../../../../src/codemode/api.js"
      );
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const opt2ArgFts = await textApi["ftsCreate"]?.("main", {
        tableName: "opt_2arg_fts",
        columns: new Set(["title"]),
      });
      expect(opt2ArgFts?.["success"]).toBe(true);
      expect(opt2ArgFts?.["tableName"]).toBe("opt_2arg_fts");
      await adapter.executeWriteQuery(
        `INSERT INTO opt_2arg_fts VALUES ('schema_first_search_token')`,
      );

      // Outer-quoted schema.table resolution in search and rebuild
      const outerQuotedRebuild = await textApi["ftsRebuild"]?.(
        '"main.opt_2arg_fts"',
      );
      expect(outerQuotedRebuild?.["success"]).toBe(true);

      const outerQuotedSearch = await textApi["ftsSearch"]?.({
        table: '"main.opt_2arg_fts"',
        query: "schema_first_search_token",
        columns: new Set(["title"]),
      });
      expect(outerQuotedSearch?.["success"]).toBe(true);
      expect(outerQuotedSearch?.["rowCount"]).toBe(1);

      // 2-arg (schema, optionsObj), 3-arg (schema, table, optionsObj), BigInt limit/offset, and Set columns in Code Mode
      const rebuild2ArgOpt = await textApi["ftsRebuild"]?.("main", {
        table: "opt_2arg_fts",
      });
      expect(rebuild2ArgOpt?.["success"]).toBe(true);

      const search2ArgOpt = await textApi["ftsSearch"]?.("main", {
        table: "opt_2arg_fts",
        query: "schema_first_search_token",
        limit: 1,
      });
      expect(search2ArgOpt?.["success"]).toBe(true);
      expect(search2ArgOpt?.["rowCount"]).toBe(1);

      const search3ArgOpt = await textApi["ftsSearch"]?.(
        "main",
        "opt_2arg_fts",
        {
          query: "schema_first_search_token",
          limit: 1,
        },
      );
      expect(search3ArgOpt?.["success"]).toBe(true);
      expect(search3ArgOpt?.["rowCount"]).toBe(1);

      const searchBigIntSetPos = await textApi["ftsSearch"]?.(
        "opt_2arg_fts",
        "schema_first_search_token",
        new Set(["title"]),
        1n,
        0n,
      );
      expect(searchBigIntSetPos?.["success"]).toBe(true);
      expect(searchBigIntSetPos?.["rowCount"]).toBe(1);

      const match3ArgOpt = await textApi["ftsMatchInfo"]?.(
        "main",
        "opt_2arg_fts",
        {
          query: "schema_first_search_token",
        },
      );
      expect(match3ArgOpt?.["success"]).toBe(true);
      expect(match3ArgOpt?.["rowCount"]).toBe(1);

      const headline3ArgOpt = await textApi["ftsHeadline"]?.(
        "main",
        "opt_2arg_fts",
        {
          query: "schema_first_search_token",
          columns: new Set(["title"]),
        },
      );
      expect(headline3ArgOpt?.["success"]).toBe(true);
      expect(headline3ArgOpt?.["rowCount"]).toBe(1);

      // Single-element Array, Set, and JSON-array string on `column` / `field` in ftsHeadline
      const headlineColArray = await textApi["ftsHeadline"]?.({
        table: "opt_2arg_fts",
        query: "schema_first_search_token",
        column: ["title"],
      });
      expect(headlineColArray?.["success"]).toBe(true);
      expect(headlineColArray?.["rowCount"]).toBe(1);

      const headlineColSet = await textApi["ftsHeadline"]?.({
        table: "opt_2arg_fts",
        query: "schema_first_search_token",
        column: new Set(["title"]),
      });
      expect(headlineColSet?.["success"]).toBe(true);
      expect(headlineColSet?.["rowCount"]).toBe(1);

      const headlineColJsonStr = await textApi["ftsHeadline"]?.({
        table: "opt_2arg_fts",
        query: "schema_first_search_token",
        column: '["title"]',
      });
      expect(headlineColJsonStr?.["success"]).toBe(true);
      expect(headlineColJsonStr?.["rowCount"]).toBe(1);

      // Contentless columnsize=0 table full-scan query ("*") should return FTS_UNSUPPORTED_QUERY
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE cless_cs0_fts USING fts5(title, content='', columnsize=0)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO cless_cs0_fts(rowid, title) VALUES (1, 'cs0_token')`,
      );
      const cs0ScanRes = await textApi["ftsMatchInfo"]?.({
        table: "cless_cs0_fts",
        query: "*",
      });
      expect(cs0ScanRes?.["success"]).toBe(false);
      expect(cs0ScanRes?.["code"]).toBe("FTS_UNSUPPORTED_QUERY");

      await adapter.executeScript(`ATTACH DATABASE ':memory:' AS aux_fts_db`);
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_fts_db.aux_src (id INTEGER PRIMARY KEY, title TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_fts_db.aux_src VALUES (1, 'attached_fts_token')`,
      );
      const auxExtFts = await textApi["ftsCreate"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "aux_src",
        ["title"],
      );
      expect(auxExtFts?.["success"]).toBe(true);
      const auxStandaloneFts = await textApi["ftsCreate"]?.(
        "aux_fts_db",
        "aux_standalone_fts",
        ["title"],
      );
      expect(auxStandaloneFts?.["success"]).toBe(true);
      expect(auxStandaloneFts?.["tableName"]).toBe("aux_standalone_fts");

      // Swapped (tableName, schema, columns) & (tableName, schema, sourceTable, columns)
      const auxSwappedStandalone = await textApi["ftsCreate"]?.(
        "aux_swapped_standalone_fts",
        "aux_fts_db",
        ["title"],
      );
      expect(auxSwappedStandalone?.["success"]).toBe(true);

      const auxSwappedExt = await textApi["ftsCreate"]?.(
        "aux_swapped_ext_fts",
        "aux_fts_db",
        "aux_src",
        ["title"],
      );
      expect(auxSwappedExt?.["success"]).toBe(true);

      // Outer-quoted schema-qualified FTS table name + Set prefix + quoted enum/boolean/BigInt options
      const auxOuterQuotedFts = await textApi["ftsCreate"]?.({
        tableName: '"aux_fts_db.aux_oq_fts"',
        sourceTable: '"aux_fts_db.aux_src"',
        columns: new Set(['"aux_fts_db.aux_src.title"']),
        prefix: new Set([2, 3]),
        tokenizer: "'porter'",
        detail: "'column'",
        columnsize: 0n,
        createTriggers: 1n,
      });
      expect(auxOuterQuotedFts?.["success"]).toBe(true);
      expect(auxOuterQuotedFts?.["triggersCreated"]).toEqual([
        "aux_fts_db.aux_oq_fts_ai",
        "aux_fts_db.aux_oq_fts_ad",
        "aux_fts_db.aux_oq_fts_au",
      ]);

      // Source table with generated column named 'rowid' (VIRTUAL) should fall back to _rowid_
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_fts_db.aux_gen_rowid (id INT, title TEXT, rowid TEXT GENERATED ALWAYS AS ('r_' || COALESCE(title, '')) VIRTUAL)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_fts_db.aux_gen_rowid (id, title) VALUES (1, 'gen_rowid_token')`,
      );
      const auxGenRowidFts = await textApi["ftsCreate"]?.({
        schema: "aux_fts_db",
        tableName: "aux_gen_rowid_fts",
        sourceTable: "aux_gen_rowid",
        columns: ["title"],
      });
      expect(auxGenRowidFts?.["success"]).toBe(true);
      const auxGenRowidSearch = await textApi["ftsSearch"]?.(
        "aux_fts_db",
        "aux_gen_rowid_fts",
        "gen_rowid_token",
      );
      expect(auxGenRowidSearch?.["success"]).toBe(true);
      expect(auxGenRowidSearch?.["rowCount"]).toBe(1);

      // Attached-DB 3-arg positional ftsSearch with comma in query and 4-arg trailing options with columns
      await adapter.executeWriteQuery(
        `INSERT INTO aux_fts_db.aux_standalone_fts VALUES ('Hello, World')`,
      );
      const auxCommaSearch = await textApi["ftsSearch"]?.(
        "aux_fts_db",
        "aux_standalone_fts",
        "Hello, World",
      );
      expect(auxCommaSearch?.["success"]).toBe(true);
      expect(auxCommaSearch?.["rowCount"]).toBe(1);

      const auxTrailingColsSearch = await textApi["ftsSearch"]?.(
        "aux_fts_db",
        "aux_standalone_fts",
        "Hello",
        { columns: ["title"], limit: 5 },
      );
      expect(auxTrailingColsSearch?.["success"]).toBe(true);
      expect(auxTrailingColsSearch?.["rowCount"]).toBe(1);

      const auxTrailingBadColSearch = await textApi["ftsSearch"]?.(
        "aux_fts_db",
        "aux_standalone_fts",
        "Hello",
        { columns: ["nonexistent_col"], limit: 5 },
      );
      expect(auxTrailingBadColSearch?.["success"]).toBe(false);
      expect(auxTrailingBadColSearch?.["code"]).toBe("COLUMN_NOT_FOUND");

      // Attached-DB 4+ arg positional and trailing options calls for ftsMatchInfo and ftsHeadline
      const auxMatch4Arg = await textApi["ftsMatchInfo"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        "rank",
      );
      expect(auxMatch4Arg?.["success"]).toBe(true);
      expect(auxMatch4Arg?.["rowCount"]).toBe(1);

      const auxMatchTrailingOpt = await textApi["ftsMatchInfo"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        { format: "rank" },
      );
      expect(auxMatchTrailingOpt?.["success"]).toBe(true);
      expect(
        (auxMatchTrailingOpt?.["results"] as Record<string, unknown>[])?.[0]?.[
          "rank"
        ],
      ).toBeDefined();

      const auxMatchFullPos = await textApi["ftsMatchInfo"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        "bm25",
        new Set([10]),
        5,
        0,
        false,
      );
      expect(auxMatchFullPos?.["success"]).toBe(true);
      expect(auxMatchFullPos?.["rowCount"]).toBe(1);

      const auxHeadlineColArr = await textApi["ftsHeadline"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        ["title"],
      );
      expect(auxHeadlineColArr?.["success"]).toBe(true);
      expect(auxHeadlineColArr?.["rowCount"]).toBe(1);

      const auxHeadlineTrailingOpt = await textApi["ftsHeadline"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        { column: "title", startSel: "<em>", stopSel: "</em>" },
      );
      expect(auxHeadlineTrailingOpt?.["success"]).toBe(true);
      expect(
        (
          auxHeadlineTrailingOpt?.["results"] as Record<string, unknown>[]
        )?.[0]?.["headline"],
      ).toContain("<em>attached_fts_token</em>");

      const auxHeadlineFullPos = await textApi["ftsHeadline"]?.(
        "aux_fts_db",
        "aux_ext_fts",
        "attached_fts_token",
        "title",
        "<mark>",
        "</mark>",
        10,
        5,
        0,
        true,
      );
      expect(auxHeadlineFullPos?.["success"]).toBe(true);
      expect(
        (auxHeadlineFullPos?.["results"] as Record<string, unknown>[])?.[0]?.[
          "headline"
        ],
      ).toContain("<mark>attached_fts_token</mark>");

      await adapter.executeScript(`DETACH DATABASE aux_fts_db`);
    });

    it("should handle NEAR queries on detail=none/column, swapped schema/table args, bracket markers, Set/TypedArray bm25Weights, and qualified column table derivation", async () => {
      const { createSqliteApi } = await import(
        "../../../../src/codemode/api.js"
      );
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;

      await textApi["ftsCreate"]?.({
        tableName: "articles_fts",
        columns: ["title", "body"],
      });
      await adapter.executeWriteQuery(
        `INSERT INTO articles_fts VALUES ('SQLite Guide', 'Introduction to SQLite and FTS5 full text search')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO articles_fts VALUES ('Database Tips', 'SQLite optimization and indexing')`,
      );

      // 1. NEAR query on detail=none and detail=column returns FTS_UNSUPPORTED_QUERY (validation category)
      await textApi["ftsCreate"]?.({
        tableName: "fts_near_none",
        columns: ["title", "body"],
        detail: "none",
      });
      await adapter.executeWriteQuery(
        `INSERT INTO fts_near_none VALUES ('SQLite FTS5', 'Full text search engine')`,
      );
      const nearNoneMatch = await textApi["ftsMatchInfo"]?.({
        table: "fts_near_none",
        query: "NEAR(SQLite FTS5, 5)",
      });
      expect(nearNoneMatch?.["success"]).toBe(false);
      expect(nearNoneMatch?.["code"]).toBe("FTS_UNSUPPORTED_QUERY");
      expect(nearNoneMatch?.["category"]).toBe("validation");

      const nearNoneHeadline = await textApi["ftsHeadline"]?.({
        table: "fts_near_none",
        query: "NEAR(SQLite FTS5, 5)",
      });
      expect(nearNoneHeadline?.["success"]).toBe(false);
      expect(nearNoneHeadline?.["code"]).toBe("FTS_UNSUPPORTED_QUERY");
      expect(nearNoneHeadline?.["category"]).toBe("validation");

      // 2. Swapped (table, schema) in object and positional calls
      const swappedMatchObj = await textApi["ftsMatchInfo"]?.({
        table: "main",
        schema: "articles_fts",
        query: "SQLite",
      });
      expect(swappedMatchObj?.["success"]).toBe(true);
      expect(swappedMatchObj?.["rowCount"]).toBeGreaterThan(0);

      const swappedMatchPos = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "main",
        "SQLite",
      );
      expect(swappedMatchPos?.["success"]).toBe(true);
      expect(swappedMatchPos?.["rowCount"]).toBeGreaterThan(0);

      const swappedHeadlineObj = await textApi["ftsHeadline"]?.({
        table: "main",
        schema: "articles_fts",
        query: "SQLite",
      });
      expect(swappedHeadlineObj?.["success"]).toBe(true);
      expect(swappedHeadlineObj?.["rowCount"]).toBeGreaterThan(0);

      const swappedHeadlinePos = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "main",
        "SQLite",
      );
      expect(swappedHeadlinePos?.["success"]).toBe(true);
      expect(swappedHeadlinePos?.["rowCount"]).toBeGreaterThan(0);

      const swappedSearchPos = await textApi["ftsSearch"]?.(
        "articles_fts",
        "main",
        "SQLite",
      );
      expect(swappedSearchPos?.["success"]).toBe(true);
      expect(swappedSearchPos?.["rowCount"]).toBeGreaterThan(0);

      // 3. Bracket markers in ftsHeadline positional calls (without schema)
      const bracketMarkerPos1 = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "[hl]",
        "[/hl]",
        5,
      );
      expect(bracketMarkerPos1?.["success"]).toBe(true);
      expect(
        (bracketMarkerPos1?.["results"] as Record<string, unknown>[])?.[0]?.[
          "headline"
        ],
      ).toContain("[hl]SQLite[/hl]");

      const bracketMarkerPos2 = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "title",
        "[hl]",
        "[/hl]",
        5,
      );
      expect(bracketMarkerPos2?.["success"]).toBe(true);
      expect(
        (bracketMarkerPos2?.["results"] as Record<string, unknown>[])?.[0]?.[
          "headline"
        ],
      ).toContain("[hl]SQLite[/hl]");

      // 4. Positional Set and TypedArrays (Float32Array, Int32Array, BigInt64Array) for bm25Weights
      const baseMatch = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
      );
      const baseScore = (
        baseMatch?.["results"] as Record<string, unknown>[]
      )?.[0]?.["bm25"] as number;

      const setWeightsMatch = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        new Set([10, 1]),
      );
      expect(setWeightsMatch?.["success"]).toBe(true);
      const setScore = (
        setWeightsMatch?.["results"] as Record<string, unknown>[]
      )?.[0]?.["bm25"] as number;
      expect(setScore).not.toBe(baseScore);

      const int32WeightsMatch = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        new Int32Array([10, 1]),
      );
      expect(int32WeightsMatch?.["success"]).toBe(true);
      expect(
        (int32WeightsMatch?.["results"] as Record<string, unknown>[])?.[0]?.[
          "bm25"
        ],
      ).toBeCloseTo(setScore, 5);

      const bigIntWeightsMatch = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        new BigInt64Array([10n, 1n]),
      );
      expect(bigIntWeightsMatch?.["success"]).toBe(true);
      expect(
        (bigIntWeightsMatch?.["results"] as Record<string, unknown>[])?.[0]?.[
          "bm25"
        ],
      ).toBeCloseTo(setScore, 5);

      // Sparse CSV string rejected for bm25Weights while trailing comma is accepted
      const trailingCommaWeights = await textApi["ftsMatchInfo"]?.({
        table: "articles_fts",
        query: "SQLite",
        bm25Weights: "10, 1,",
      });
      expect(trailingCommaWeights?.["success"]).toBe(true);

      const sparseCommaWeights = await textApi["ftsMatchInfo"]?.({
        table: "articles_fts",
        query: "SQLite",
        bm25Weights: "10, , 1",
      });
      expect(sparseCommaWeights?.["success"]).toBe(false);
      expect(sparseCommaWeights?.["code"]).toBe("VALIDATION_ERROR");

      // 5. Qualified column table derivation in ftsHeadline & ftsSearch (object, 2-arg positional, 3-part, outer-quoted)
      const derivedHeadlineObj = await textApi["ftsHeadline"]?.({
        column: "articles_fts.title",
        query: "SQLite",
      });
      expect(derivedHeadlineObj?.["success"]).toBe(true);
      expect(derivedHeadlineObj?.["rowCount"]).toBeGreaterThan(0);

      const derivedHeadlinePos = await textApi["ftsHeadline"]?.(
        "articles_fts.title",
        "SQLite",
      );
      expect(derivedHeadlinePos?.["success"]).toBe(true);
      expect(derivedHeadlinePos?.["rowCount"]).toBeGreaterThan(0);

      const derivedHeadlineOuterQuoted = await textApi["ftsHeadline"]?.(
        '"main.articles_fts.title"',
        "SQLite",
      );
      expect(derivedHeadlineOuterQuoted?.["success"]).toBe(true);
      expect(derivedHeadlineOuterQuoted?.["rowCount"]).toBeGreaterThan(0);

      const derivedSearchObj = await textApi["ftsSearch"]?.({
        columns: ["articles_fts.title"],
        query: "SQLite",
      });
      expect(derivedSearchObj?.["success"]).toBe(true);
      expect(derivedSearchObj?.["rowCount"]).toBeGreaterThan(0);

      const derivedSearchPos = await textApi["ftsSearch"]?.(
        "articles_fts.title",
        "SQLite",
      );
      expect(derivedSearchPos?.["success"]).toBe(true);
      expect(derivedSearchPos?.["rowCount"]).toBeGreaterThan(0);

      const derivedSearchOuterQuoted = await textApi["ftsSearch"]?.(
        '"main.articles_fts.title"',
        "SQLite",
      );
      expect(derivedSearchOuterQuoted?.["success"]).toBe(true);
      expect(derivedSearchOuterQuoted?.["rowCount"]).toBeGreaterThan(0);

      // ftsMatchInfo qualified table.column derivation and column validation
      const derivedMatchPos = await textApi["ftsMatchInfo"]?.(
        "articles_fts.title",
        "SQLite",
      );
      expect(derivedMatchPos?.["success"]).toBe(true);
      expect(derivedMatchPos?.["rowCount"]).toBeGreaterThan(0);

      const derivedMatchOuterQuoted = await textApi["ftsMatchInfo"]?.(
        '"main.articles_fts.title"',
        "SQLite",
      );
      expect(derivedMatchOuterQuoted?.["success"]).toBe(true);
      expect(derivedMatchOuterQuoted?.["rowCount"]).toBeGreaterThan(0);

      const derivedMatchObj = await textApi["ftsMatchInfo"]?.({
        column: "articles_fts.title",
        query: "SQLite",
      });
      expect(derivedMatchObj?.["success"]).toBe(true);
      expect(derivedMatchObj?.["rowCount"]).toBeGreaterThan(0);

      const invalidColMatchObj = await textApi["ftsMatchInfo"]?.({
        column: "articles_fts.nonexistent_col",
        query: "SQLite",
      });
      expect(invalidColMatchObj?.["success"]).toBe(false);
      expect(invalidColMatchObj?.["code"]).toBe("COLUMN_NOT_FOUND");

      // Literal dotted FTS5 table in temp schema should not be split into table+column by ftsHeadline
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE temp."dot.fts_lit" USING fts5(title)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp."dot.fts_lit" VALUES ('dotted_literal_token')`,
      );
      const literalDotHeadline = await textApi["ftsHeadline"]?.({
        schema: "temp",
        table: "dot.fts_lit",
        query: "dotted_literal_token",
      });
      expect(literalDotHeadline?.["success"]).toBe(true);
      expect(literalDotHeadline?.["rowCount"]).toBe(1);

      // Swapped (table, schema, query) when table exists in BOTH main and attached database
      await adapter.executeScript(`ATTACH DATABASE ':memory:' AS aux_shadow_db`);
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE aux_shadow_db.articles_fts USING fts5(title, body)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_shadow_db.articles_fts VALUES ('AuxExclusiveTitle rank', 'AuxExclusiveBody title')`,
      );
      const swappedShadowSearch = await textApi["ftsSearch"]?.(
        "articles_fts",
        "aux_shadow_db",
        "AuxExclusiveTitle",
      );
      expect(swappedShadowSearch?.["success"]).toBe(true);
      expect(swappedShadowSearch?.["rowCount"]).toBe(1);

      const swappedShadowHeadline = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "aux_shadow_db",
        "AuxExclusiveTitle",
      );
      expect(swappedShadowHeadline?.["success"]).toBe(true);
      expect(swappedShadowHeadline?.["rowCount"]).toBe(1);

      const swappedShadowHeadlineWildcard = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "aux_shadow_db",
        "*",
      );
      expect(swappedShadowHeadlineWildcard?.["success"]).toBe(true);
      expect(swappedShadowHeadlineWildcard?.["rowCount"]).toBe(1);

      const swappedShadowHeadlineColNameQuery = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "aux_shadow_db",
        "title",
      );
      expect(swappedShadowHeadlineColNameQuery?.["success"]).toBe(true);
      expect(swappedShadowHeadlineColNameQuery?.["rowCount"]).toBe(1);

      const attachedQualColHeadline = await textApi["ftsHeadline"]?.(
        "aux_shadow_db",
        "articles_fts.body",
        "AuxExclusiveBody",
      );
      expect(attachedQualColHeadline?.["success"]).toBe(true);
      expect(attachedQualColHeadline?.["rowCount"]).toBe(1);

      const swappedShadowMatchFormatQuery = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "aux_shadow_db",
        "rank",
      );
      expect(swappedShadowMatchFormatQuery?.["success"]).toBe(true);
      expect(swappedShadowMatchFormatQuery?.["rowCount"]).toBe(1);
      await adapter.executeScript(`DETACH DATABASE aux_shadow_db`);

      // Quoted boolean and numeric strings in Code Mode positional arguments
      const quotedBoolSearch = await textApi["ftsSearch"]?.(
        "articles_fts",
        "SQLite",
        ["title"],
        '"10"',
        '"0"',
        '"true"',
        '"true"',
        '"false"',
      );
      expect(quotedBoolSearch?.["success"]).toBe(true);
      expect(quotedBoolSearch?.["facets"]).toBeDefined();

      const quotedBoolHeadline = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "title",
        '"false"',
      );
      expect(quotedBoolHeadline?.["success"]).toBe(true);
      expect(
        (quotedBoolHeadline?.["results"] as Record<string, unknown>[])?.[0]?.[
          "title"
        ],
      ).toBeUndefined();

      const quotedBoolMatch = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        '"false"',
      );
      expect(quotedBoolMatch?.["success"]).toBe(true);
      expect(
        (quotedBoolMatch?.["results"] as Record<string, unknown>[])?.[0]?.[
          "title"
        ],
      ).toBeUndefined();

      // 6. Natural text queries with balanced parenthesized abbreviations adjacent to terms
      await adapter.executeWriteQuery(
        `INSERT INTO articles_fts VALUES ('MCP Guide', 'Integrating SQLite with the Model Context Protocol (MCP) for AI agents')`,
      );
      const parenTermSearch = await textApi["ftsSearch"]?.(
        "articles_fts",
        "Model Context Protocol (MCP) agents",
      );
      expect(parenTermSearch?.["success"]).toBe(true);
      expect(parenTermSearch?.["rowCount"]).toBe(1);

      // 7. ftsCreate prefix with JSON array string and TypedArray, quoted positional args,
      // 3-arg (schema, table, { sourceTable, columns }), and main vs temp shadow trigger safety
      const jsonPrefixRes = await textApi["ftsCreate"]?.({
        tableName: "fts_json_prefix",
        columns: ["title"],
        prefix: "[2, 3]",
      });
      expect(jsonPrefixRes?.["success"]).toBe(true);

      const typedPrefixRes = await textApi["ftsCreate"]?.({
        tableName: "fts_typed_prefix",
        columns: ["title"],
        prefix: new Uint32Array([2, 3]),
      });
      expect(typedPrefixRes?.["success"]).toBe(true);

      const quotedPosCreate = await textApi["ftsCreate"]?.(
        "fts_quoted_pos",
        ["title"],
        "'porter'",
        "'column'",
        "'2 3'",
        "'false'",
      );
      expect(quotedPosCreate?.["success"]).toBe(true);

      // Shadowing temp table should not hijack triggers when tableName is unqualified and sourceTable is main.src
      await adapter.executeWriteQuery(
        `CREATE TABLE main.shadow_src (id INTEGER PRIMARY KEY, body TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO main.shadow_src VALUES (1, 'initial main row')`,
      );

      const schema3ArgCreate = await textApi["ftsCreate"]?.(
        "main",
        "fts_3arg_schema",
        {
          sourceTable: "shadow_src",
          columns: ["body"],
          createTriggers: false,
        },
      );
      expect(schema3ArgCreate?.["success"]).toBe(true);
      expect(schema3ArgCreate?.["triggersCreated"]).toBeUndefined();
      const schema3Search = await textApi["ftsSearch"]?.("fts_3arg_schema", "initial");
      expect(schema3Search?.["rowCount"]).toBe(1);

      const swapped3ArgCreate = await textApi["ftsCreate"]?.(
        "fts_3arg_swapped",
        "main",
        {
          sourceTable: "shadow_src",
          columns: ["body"],
          createTriggers: false,
        },
      );
      expect(swapped3ArgCreate?.["success"]).toBe(true);
      expect(swapped3ArgCreate?.["triggersCreated"]).toBeUndefined();
      const swapped3Search = await textApi["ftsSearch"]?.("fts_3arg_swapped", "initial");
      expect(swapped3Search?.["rowCount"]).toBe(1);

      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE shadow_src (id INTEGER PRIMARY KEY, body TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.shadow_src VALUES (1, 'initial temp row')`,
      );
      const shadowFtsRes = await textApi["ftsCreate"]?.({
        tableName: "shadow_fts",
        sourceTable: "main.shadow_src",
        columns: ["body"],
        createTriggers: true,
      });
      expect(shadowFtsRes?.["success"]).toBe(true);
      expect(Array.isArray(shadowFtsRes?.["triggersCreated"])).toBe(true);

      await adapter.executeWriteQuery(
        `INSERT INTO main.shadow_src VALUES (2, 'second main row')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.shadow_src VALUES (2, 'second temp row')`,
      );
      const shadowCheck = await adapter.executeReadQuery(
        `SELECT COUNT(*) AS c FROM main.shadow_fts WHERE shadow_fts MATCH 'second'`,
      );
      expect(shadowCheck.rows?.[0]?.["c"]).toBe(1);
    });

    it("should handle columnsize=0 in ftsHeadline/ftsSearch, fields/columnNames aliases in ftsHeadline, and positional columns in ftsMatchInfo", async () => {
      const { createSqliteApi } = await import(
        "../../../../src/codemode/api.js"
      );
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const textApi = api.createSandboxBindings()["text"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;

      await textApi["ftsCreate"]?.({
        tableName: "articles_fts",
        columns: ["title", "body"],
      });
      await adapter.executeWriteQuery(
        `INSERT INTO articles_fts VALUES ('SQLite Guide', 'Introduction to SQLite and FTS5 full text search')`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO articles_fts VALUES ('Database Tips', 'SQLite optimization and indexing')`,
      );

      // 1. columnsize=0 contentless FTS5 table should not crash snippet() with SQLITE_CORRUPT_VTAB
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE temp.cs0_fts USING fts5(title, body, content='', columnsize=0)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO temp.cs0_fts(rowid, title, body) VALUES (1, 'Contentless Title', 'Contentless body database')`,
      );

      const cs0Headline = await textApi["ftsHeadline"]?.(
        "cs0_fts",
        "database",
        "body",
      );
      expect(cs0Headline?.["success"]).toBe(true);
      expect(cs0Headline?.["rowCount"]).toBe(1);
      const cs0Rows = cs0Headline?.["results"] as Record<string, unknown>[];
      expect(cs0Rows[0]?.["headline"]).toBeNull();
      expect(cs0Rows[0]?.["snippet"]).toBeNull();

      const cs0Search = await textApi["ftsSearch"]?.({
        table: "cs0_fts",
        query: "database",
        highlight: true,
      });
      expect(cs0Search?.["success"]).toBe(true);
      expect(cs0Search?.["rowCount"]).toBe(1);
      const cs0SearchRows = cs0Search?.["results"] as Record<string, unknown>[];
      expect(cs0SearchRows[0]?.["snippet"]).toBeNull();

      // 2. ftsHeadline fields and columnNames aliases + 6-arg quoted snippetWords
      const hlFields = await textApi["ftsHeadline"]?.({
        table: "articles_fts",
        query: "SQLite",
        fields: ["body"],
      });
      expect(hlFields?.["success"]).toBe(true);
      expect(
        String(
          (hlFields?.["results"] as Record<string, unknown>[])[0]?.["headline"],
        ),
      ).toContain("<b>SQLite</b>");

      const hlColNames = await textApi["ftsHeadline"]?.({
        table: "articles_fts",
        query: "SQLite",
        columnNames: new Set(["body"]),
      });
      expect(hlColNames?.["success"]).toBe(true);
      expect(
        String(
          (hlColNames?.["results"] as Record<string, unknown>[])[0]?.[
            "headline"
          ],
        ),
      ).toContain("<b>SQLite</b>");

      const hlQuotedWords = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "body",
        "[",
        "]",
        '"8"',
      );
      expect(hlQuotedWords?.["success"]).toBe(true);
      expect(
        String(
          (hlQuotedWords?.["results"] as Record<string, unknown>[])[0]?.[
            "headline"
          ],
        ),
      ).toContain("[SQLite]");

      // 3. ftsMatchInfo positional columns array/Set/JSON string and Uint8Array weights
      const miPosCols = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "Guide",
        ["title"],
      );
      expect(miPosCols?.["success"]).toBe(true);
      expect(miPosCols?.["rowCount"]).toBe(1);

      const miPosSetAndTypedWeights = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        new Set(["title", "body"]),
        new Uint8Array([10, 1]),
      );
      expect(miPosSetAndTypedWeights?.["success"]).toBe(true);
      expect(miPosSetAndTypedWeights?.["rowCount"]).toBe(2);

      // 4. Attached-DB swapped (table.col | dotted_table, schema, ...) in ftsMatchInfo, ftsHeadline, ftsSearch
      await adapter.executeScript(`ATTACH DATABASE ':memory:' AS aux_p10`);
      try {
        await textApi["ftsCreate"]?.({
          schema: "aux_p10",
          tableName: "aux_fts",
          columns: ["title", "body"],
        });
        await adapter.executeWriteQuery(
          `INSERT INTO aux_p10.aux_fts VALUES ('Aux SQLite Title', 'Aux SQLite Body')`,
        );

        await textApi["ftsCreate"]?.({
          schema: "aux_p10",
          tableName: "dot.fts",
          columns: ["title", "body"],
        });
        await adapter.executeWriteQuery(
          `INSERT INTO aux_p10."dot.fts" VALUES ('Dot SQLite Title', 'Dot SQLite Body')`,
        );

        // Swapped 4-arg (table.col, schema, query, format) in ftsMatchInfo
        const miSwappedDotColRank = await textApi["ftsMatchInfo"]?.(
          "aux_fts.title",
          "aux_p10",
          "SQLite",
          "rank",
        );
        expect(miSwappedDotColRank?.["success"]).toBe(true);
        expect(miSwappedDotColRank?.["rowCount"]).toBe(1);

        // Swapped 4-arg (dotted_table, schema, query, format) in ftsMatchInfo
        const miSwappedDottedTblRank = await textApi["ftsMatchInfo"]?.(
          "dot.fts",
          "aux_p10",
          "SQLite",
          "rank",
        );
        expect(miSwappedDottedTblRank?.["success"]).toBe(true);
        expect(miSwappedDottedTblRank?.["rowCount"]).toBe(1);

        // Swapped 6-arg (dotted_table, schema, query, col, startSel, stopSel) in ftsHeadline
        const hlSwappedDottedColMarkers = await textApi["ftsHeadline"]?.(
          "dot.fts",
          "aux_p10",
          "SQLite",
          "body",
          "**",
          "**",
        );
        expect(hlSwappedDottedColMarkers?.["success"]).toBe(true);
        expect(
          String(
            (hlSwappedDottedColMarkers?.["results"] as Record<string, unknown>[])[0]?.[
              "headline"
            ],
          ),
        ).toContain("**SQLite** Body");

        const hlSwappedDottedColArrMarkers = await textApi["ftsHeadline"]?.(
          "dot.fts",
          "aux_p10",
          "SQLite",
          ["body"],
          "**",
          "**",
        );
        expect(hlSwappedDottedColArrMarkers?.["success"]).toBe(true);
        expect(
          String(
            (
              hlSwappedDottedColArrMarkers?.["results"] as Record<
                string,
                unknown
              >[]
            )[0]?.["headline"],
          ),
        ).toContain("**SQLite** Body");

        // Swapped 3-arg (table.col, schema, { query }) in ftsMatchInfo, ftsHeadline, ftsSearch
        const miSwappedOpts = await textApi["ftsMatchInfo"]?.(
          "aux_fts.title",
          "aux_p10",
          { query: "Body" },
        );
        expect(miSwappedOpts?.["success"]).toBe(true);
        expect(miSwappedOpts?.["rowCount"]).toBe(0);

        const hlSwappedOpts = await textApi["ftsHeadline"]?.(
          "aux_fts.body",
          "aux_p10",
          { query: "SQLite" },
        );
        expect(hlSwappedOpts?.["success"]).toBe(true);
        expect(
          String(
            (hlSwappedOpts?.["results"] as Record<string, unknown>[])[0]?.[
              "headline"
            ],
          ),
        ).toContain("<b>SQLite</b> Body");

        const fsSwappedOpts = await textApi["ftsSearch"]?.(
          "aux_fts.title",
          "aux_p10",
          { query: "Body" },
        );
        expect(fsSwappedOpts?.["success"]).toBe(true);
        expect(fsSwappedOpts?.["rowCount"]).toBe(0);

        // Shadowed FTS5 table in main and aux_p10 with ftsSearch(table, schema, "*" | "title")
        await textApi["ftsCreate"]?.({
          schema: "aux_p10",
          tableName: "articles_fts",
          columns: ["title", "body"],
        });
        await adapter.executeWriteQuery(
          `INSERT INTO aux_p10.articles_fts VALUES ('Aux title match', 'Aux body')`,
        );
        const fsShadowWild = await textApi["ftsSearch"]?.(
          "articles_fts",
          "aux_p10",
          "*",
        );
        expect(fsShadowWild?.["success"]).toBe(true);
        expect(fsShadowWild?.["rowCount"]).toBe(1);

        const fsShadowColTerm = await textApi["ftsSearch"]?.(
          "articles_fts",
          "aux_p10",
          "title",
        );
        expect(fsShadowColTerm?.["success"]).toBe(true);
        expect(fsShadowColTerm?.["rowCount"]).toBe(1);

        // Named Code Mode & array-column calls must NOT treat query="main"|"aux_p10" as schema swap
        await textApi["ftsCreate"]?.({
          tableName: "schema_word_fts",
          columns: ["title", "body"],
        });
        await adapter.executeWriteQuery(
          `INSERT INTO schema_word_fts VALUES ('Body section', 'No schema word')`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO schema_word_fts VALUES ('Entry point', 'The main loop runs')`,
        );
        const namedMainSearch = await textApi["ftsSearch"]?.({
          table: "schema_word_fts",
          query: "main",
          columns: ["body"],
        });
        expect(namedMainSearch?.["success"]).toBe(true);
        expect(namedMainSearch?.["rowCount"]).toBe(1);
        expect(
          (namedMainSearch?.["results"] as Record<string, unknown>[])[0]?.[
            "title"
          ],
        ).toBe("Entry point");

        const posArrayMainSearch = await textApi["ftsSearch"]?.(
          "schema_word_fts",
          "main",
          ["body"],
        );
        expect(posArrayMainSearch?.["success"]).toBe(true);
        expect(posArrayMainSearch?.["rowCount"]).toBe(1);
        expect(
          (posArrayMainSearch?.["results"] as Record<string, unknown>[])[0]?.[
            "title"
          ],
        ).toBe("Entry point");

        const tupleSwappedShadow = (await codeModeTools.get("sqlite_fts_search")?.([
          "articles_fts",
          "aux_p10",
          "title",
        ])) as Record<string, unknown>;
        expect(tupleSwappedShadow?.["success"]).toBe(true);
        expect(tupleSwappedShadow?.["rowCount"]).toBe(1);
      } finally {
        await adapter.executeScript(`DETACH DATABASE aux_p10`);
      }

      // 5. Multi-dot FTS5 table + column qualification & 3/4-arg non-schema column/format/marker disambiguation
      await textApi["ftsCreate"]?.({
        tableName: "my.dotted.fts",
        columns: ["title", "body.col"],
      });
      await adapter.executeWriteQuery(
        `INSERT INTO "my.dotted.fts" VALUES ('Dotted Title Match', 'Dotted Body Match')`,
      );

      const miMultiDotColPos = await textApi["ftsMatchInfo"]?.(
        "my.dotted.fts.title",
        "Dotted",
      );
      expect(miMultiDotColPos?.["success"]).toBe(true);
      expect(miMultiDotColPos?.["rowCount"]).toBe(1);

      const miMultiDotDottedColPos = await textApi["ftsMatchInfo"]?.(
        "my.dotted.fts.body.col",
        "Body",
      );
      expect(miMultiDotDottedColPos?.["success"]).toBe(true);
      expect(miMultiDotDottedColPos?.["rowCount"]).toBe(1);

      const miMultiDotOmittedTbl = await textApi["ftsMatchInfo"]?.({
        columns: ["my.dotted.fts.title"],
        query: "Title",
      });
      expect(miMultiDotOmittedTbl?.["success"]).toBe(true);
      expect(miMultiDotOmittedTbl?.["rowCount"]).toBe(1);

      const hlMultiDotColPos = await textApi["ftsHeadline"]?.(
        "my.dotted.fts.title",
        "Title",
      );
      expect(hlMultiDotColPos?.["success"]).toBe(true);
      expect(hlMultiDotColPos?.["rowCount"]).toBe(1);

      const hlMultiDotOmittedTbl = await textApi["ftsHeadline"]?.({
        column: "my.dotted.fts.title",
        query: "Title",
      });
      expect(hlMultiDotOmittedTbl?.["success"]).toBe(true);
      expect(hlMultiDotOmittedTbl?.["rowCount"]).toBe(1);

      const mi3ArgBareCol = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "Guide",
        "title",
      );
      expect(mi3ArgBareCol?.["success"]).toBe(true);
      expect(mi3ArgBareCol?.["rowCount"]).toBe(1);

      const mi4ArgBareColLimit = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "Guide",
        "title",
        5,
      );
      expect(mi4ArgBareColLimit?.["success"]).toBe(true);
      expect(mi4ArgBareColLimit?.["rowCount"]).toBe(1);

      const mi4ArgBadFormat = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "Guide",
        "bad_format",
        5,
      );
      expect(mi4ArgBadFormat?.["success"]).toBe(false);
      expect(mi4ArgBadFormat?.["code"]).toBe("VALIDATION_ERROR");
      expect(String(mi4ArgBadFormat?.["error"])).toContain("format");

      const hl4ArgStartMarkerOpts = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "**",
        { column: "body", stopSel: "**" },
      );
      expect(hl4ArgStartMarkerOpts?.["success"]).toBe(true);
      expect(
        String(
          (hl4ArgStartMarkerOpts?.["results"] as Record<string, unknown>[])[0]?.[
            "headline"
          ],
        ),
      ).toContain("**SQLite**");

      // 6. Part 9 hardening: tuple/Map/Set/1-element unwrapping, positional yes/no/on/off & 1/0 booleans, and leading options/null/undefined schema placeholders
      const searchTuple = await textApi["ftsSearch"]?.(["articles_fts", "SQLite"]);
      expect(searchTuple?.["success"]).toBe(true);
      expect(searchTuple?.["rowCount"]).toBe(2);

      const searchSetTuple = await textApi["ftsSearch"]?.(
        new Set(["articles_fts", "SQLite"]),
      );
      expect(searchSetTuple?.["success"]).toBe(true);
      expect(searchSetTuple?.["rowCount"]).toBe(2);

      const searchMap = await textApi["ftsSearch"]?.(
        new Map<string, unknown>([
          ["table", "articles_fts"],
          ["query", "SQLite"],
          ["columns", ["title, body"]],
        ]),
      );
      expect(searchMap?.["success"]).toBe(true);
      expect(searchMap?.["rowCount"]).toBe(2);

      const searchScalarWrapped = await textApi["ftsSearch"]?.({
        table: ["articles_fts"],
        query: new Set(["SQLite"]),
        schema: ["main"],
        columns: new Set(["title, body"]),
        highlight: ["yes"],
        includeFacets: new Set(["on"]),
        includeRowData: ["no"],
      });
      expect(searchScalarWrapped?.["success"]).toBe(true);
      expect(searchScalarWrapped?.["rowCount"]).toBe(2);
      expect(searchScalarWrapped?.["facets"]).toBeDefined();

      const searchPosBoolStrings = await textApi["ftsSearch"]?.(
        "articles_fts",
        "SQLite",
        ["title"],
        5n,
        "yes",
        "on",
        "no",
      );
      expect(searchPosBoolStrings?.["success"]).toBe(true);
      expect(searchPosBoolStrings?.["rowCount"]).toBe(1);
      expect(searchPosBoolStrings?.["facets"]).toBeDefined();
      expect(
        (searchPosBoolStrings?.["results"] as Record<string, unknown>[])[0]?.[
          "row"
        ],
      ).toBeUndefined();

      const searchPosNumericBools = await textApi["ftsSearch"]?.(
        "articles_fts",
        "SQLite",
        5,
        0,
        1,
        1,
        0,
      );
      expect(searchPosNumericBools?.["success"]).toBe(true);
      expect(searchPosNumericBools?.["facets"]).toBeDefined();

      const searchLeadingOpts = await textApi["ftsSearch"]?.(
        { table: "articles_fts", limit: 5 },
        "SQLite",
      );
      expect(searchLeadingOpts?.["success"]).toBe(true);
      expect(searchLeadingOpts?.["rowCount"]).toBe(2);

      const searchLeadingSchemaOpts = await textApi["ftsSearch"]?.(
        { schema: "main" },
        "articles_fts",
        "SQLite",
      );
      expect(searchLeadingSchemaOpts?.["success"]).toBe(true);
      expect(searchLeadingSchemaOpts?.["rowCount"]).toBe(2);

      const searchNullSchemaPlaceholder = await textApi["ftsSearch"]?.(
        undefined,
        "articles_fts",
        "SQLite",
      );
      expect(searchNullSchemaPlaceholder?.["success"]).toBe(true);
      expect(searchNullSchemaPlaceholder?.["rowCount"]).toBe(2);

      const rebuildTuple = await textApi["ftsRebuild"]?.([
        "main",
        "articles_fts",
      ]);
      expect(rebuildTuple?.["success"]).toBe(true);

      const rebuildScalarWrapped = await textApi["ftsRebuild"]?.({
        table: new Set(["articles_fts"]),
        schema: ["main"],
      });
      expect(rebuildScalarWrapped?.["success"]).toBe(true);

      const rebuildLeadingOpts = await textApi["ftsRebuild"]?.(
        { schema: "main" },
        "articles_fts",
      );
      expect(rebuildLeadingOpts?.["success"]).toBe(true);

      const rebuildNullSchema = await textApi["ftsRebuild"]?.(
        null,
        "articles_fts",
      );
      expect(rebuildNullSchema?.["success"]).toBe(true);

      // 7. Part 10 hardening: ftsMatchInfo and ftsHeadline tuple/Map/Set/1-element unwrapping, leading options, yes/no/on/off & 1/0 booleans, and 4-arg (table, query, column, format)
      const matchTuple = await textApi["ftsMatchInfo"]?.([
        "articles_fts",
        "SQLite",
        "rank",
      ]);
      expect(matchTuple?.["success"]).toBe(true);
      expect(matchTuple?.["rowCount"]).toBe(2);

      const matchMap = await textApi["ftsMatchInfo"]?.(
        new Map<string, unknown>([
          ["table", ["articles_fts"]],
          ["query", new Set(["SQLite"])],
          ["format", ["rank"]],
          ["includeRowData", ["no"]],
        ]),
      );
      expect(matchMap?.["success"]).toBe(true);
      expect(
        (matchMap?.["results"] as Record<string, unknown>[])[0]?.["title"],
      ).toBeUndefined();

      const matchLeadingOpts = await textApi["ftsMatchInfo"]?.(
        { table: "articles_fts", format: "rank" },
        "SQLite",
      );
      expect(matchLeadingOpts?.["success"]).toBe(true);
      expect(matchLeadingOpts?.["rowCount"]).toBe(2);

      const matchLeadingSchemaOpts = await textApi["ftsMatchInfo"]?.(
        { schema: "main", format: "rank" },
        "articles_fts",
        "SQLite",
      );
      expect(matchLeadingSchemaOpts?.["success"]).toBe(true);
      expect(matchLeadingSchemaOpts?.["rowCount"]).toBe(2);

      const match4ArgColFormat = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "Guide",
        "title",
        "rank",
      );
      expect(match4ArgColFormat?.["success"]).toBe(true);
      expect(match4ArgColFormat?.["rowCount"]).toBe(1);
      expect(
        (match4ArgColFormat?.["results"] as Record<string, unknown>[])[0]?.[
          "rank"
        ],
      ).toBeDefined();

      const matchPosBoolAndNumBool = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        5,
        0,
        0,
      );
      expect(matchPosBoolAndNumBool?.["success"]).toBe(true);
      expect(
        (matchPosBoolAndNumBool?.["results"] as Record<string, unknown>[])[0]?.[
          "title"
        ],
      ).toBeUndefined();

      const matchPosNoStr = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        "no",
      );
      expect(matchPosNoStr?.["success"]).toBe(true);
      expect(
        (matchPosNoStr?.["results"] as Record<string, unknown>[])[0]?.["title"],
      ).toBeUndefined();

      const headlineTuple = await codeModeTools.get("sqlite_fts_headline")?.([
        "articles_fts",
        "SQLite",
        "title",
      ]);
      expect((headlineTuple as Record<string, unknown>)?.["success"]).toBe(
        true,
      );

      const headlineMap = await codeModeTools.get("sqlite_fts_headline")?.(
        new Map<string, unknown>([
          ["table", ["articles_fts"]],
          ["query", new Set(["SQLite"])],
          ["startSel", ["[["]],
          ["stopSel", new Set(["]]"])],
          ["includeRowData", ["yes"]],
        ]),
      );
      expect((headlineMap as Record<string, unknown>)?.["success"]).toBe(true);
      expect(
        String(
          (
            (headlineMap as Record<string, unknown>)?.["results"] as Record<
              string,
              unknown
            >[]
          )[0]?.["headline"],
        ),
      ).toContain("[[SQLite]]");

      const headlineLeadingOpts = await textApi["ftsHeadline"]?.(
        { table: "articles_fts", startSel: "[[", stopSel: "]]" },
        "SQLite",
      );
      expect(headlineLeadingOpts?.["success"]).toBe(true);
      expect(
        String(
          (headlineLeadingOpts?.["results"] as Record<string, unknown>[])[0]?.[
            "headline"
          ],
        ),
      ).toContain("[[SQLite]]");

      const headlineLeadingSchemaOpts = await textApi["ftsHeadline"]?.(
        { schema: "main", startSel: "[[", stopSel: "]]" },
        "articles_fts",
        "SQLite",
      );
      expect(headlineLeadingSchemaOpts?.["success"]).toBe(true);

      const headlinePosBoolStr = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        "title",
        "yes",
      );
      expect(headlinePosBoolStr?.["success"]).toBe(true);
      expect(
        (headlinePosBoolStr?.["results"] as Record<string, unknown>[])[0]?.[
          "title"
        ],
      ).toBeDefined();

      const headlinePosNumBool = await textApi["ftsHeadline"]?.(
        "articles_fts",
        "SQLite",
        5,
        0,
        1,
      );
      expect(headlinePosNumBool?.["success"]).toBe(true);
      expect(
        (headlinePosNumBool?.["results"] as Record<string, unknown>[])[0]?.[
          "title"
        ],
      ).toBeDefined();

      // Named options & trailing options calls must not trigger positional schema/column swapping
      const namedBadFormat = await textApi["ftsMatchInfo"]?.({
        table: "articles_fts",
        query: "SQLite",
        format: "title",
      });
      expect(namedBadFormat?.["success"]).toBe(false);
      expect(namedBadFormat?.["code"]).toBe("VALIDATION_ERROR");

      const trailingBadFormat = await textApi["ftsMatchInfo"]?.(
        "articles_fts",
        "SQLite",
        { format: "title" },
      );
      expect(trailingBadFormat?.["success"]).toBe(false);
      expect(trailingBadFormat?.["code"]).toBe("VALIDATION_ERROR");

      const namedMainQueryCol = await textApi["ftsHeadline"]?.({
        table: "articles_fts",
        query: "main",
        column: "nonexistent_col",
      });
      expect(namedMainQueryCol?.["success"]).toBe(false);
      expect(namedMainQueryCol?.["code"]).toBe("COLUMN_NOT_FOUND");
    });
  });
});
