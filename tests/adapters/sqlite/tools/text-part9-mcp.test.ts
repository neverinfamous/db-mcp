/**
 * Part 9 MCP End-to-End Tests (`sqlite_fts_search` & `sqlite_fts_rebuild`).
 *
 * Covers `tools/list` schema completeness without erasure, strict unknown-key rejection,
 * FTS5 syntax edge cases (including `<` / `>` content/queries omitted in live harness),
 * aliases without default clobbering, facets, highlight snippets, cursor/offset pagination,
 * shadow/SpatiaLite protection, and explicit `schema` validation over `McpServer` + `InMemoryTransport`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createFtsSearchTool } from "../../../../src/adapters/sqlite/tools/text/fts-search.js";
import { createFtsRebuildTool } from "../../../../src/adapters/sqlite/tools/text/fts-rebuild.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

let adapter: TestAdapter | undefined;
let mcpServer: McpServer | undefined;
let client: Client | undefined;

function getClient(): Client {
  if (client === undefined) {
    throw new Error("MCP test client not initialized");
  }
  return client;
}

function getAdapter(): TestAdapter {
  if (adapter === undefined) {
    throw new Error("Test adapter not initialized");
  }
  return adapter;
}

async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
): Promise<{
  isError: boolean;
  payload: Record<string, unknown>;
  rawText: string;
}> {
  const result = await getClient().callTool({ name, arguments: args });
  const isError = result.isError === true;
  if (isRecord(result.structuredContent)) {
    return {
      isError,
      payload: result.structuredContent,
      rawText: JSON.stringify(result.structuredContent),
    };
  }
  const content = Array.isArray(result.content) ? result.content : [];
  const firstText = content.find(
    (item): item is { type: "text"; text: string } =>
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string",
  );
  const rawText = firstText?.text ?? "";
  try {
    const parsed: unknown = JSON.parse(rawText);
    if (isRecord(parsed)) {
      return { isError, payload: parsed, rawText };
    }
  } catch {
    // Plain text fallback
  }
  return { isError, payload: {}, rawText };
}

describe("Part 9 FTS Search & Rebuild MCP End-to-End", () => {
  beforeAll(async () => {
    const testAdapter = createTestAdapter();
    adapter = testAdapter;
    await testAdapter.connect({ type: "sqlite", filePath: ":memory:" });

    await testAdapter.executeScript(`
      CREATE TABLE articles (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL
      );
      INSERT INTO articles (id, title, body) VALUES
        (1, 'Introduction to SQLite', 'SQLite is a fast embedded database with full-text search.'),
        (2, 'Understanding Full-Text Search', 'Machine learning and full-text search rank documents using BM25.'),
        (3, 'SQLite Indexing Guide', 'Database indexing speeds up SQLite queries dramatically.'),
        (4, 'HTML & <tag> Parsing', 'Safely handling <script> tags when alpha < beta and x > y in SQLite.'),
        (5, 'Long Body SQLite Benchmark', '${"SQLite performance benchmark details ".repeat(18)}end.');

      CREATE VIRTUAL TABLE articles_fts USING fts5(
        title,
        body,
        content='articles',
        content_rowid='id',
        tokenize='unicode61'
      );
      INSERT INTO articles_fts(articles_fts) VALUES ('rebuild');

      CREATE VIRTUAL TABLE standalone_fts USING fts5(heading, summary);
      INSERT INTO standalone_fts (heading, summary) VALUES
        ('Vector Search', 'Standalone FTS5 virtual table entry'),
        ('Graph Queries', 'Another standalone FTS5 document');

      CREATE VIRTUAL TABLE contentless_fts USING fts5(title, content='');
      INSERT INTO contentless_fts (rowid, title) VALUES (1, 'Contentless doc');

      ATTACH DATABASE ':memory:' AS aux_db;
      CREATE VIRTUAL TABLE aux_db.aux_fts USING fts5(title, body);
      INSERT INTO aux_db.aux_fts (title, body) VALUES
        ('Aux FTS Item', 'Attached database search content');

      CREATE VIRTUAL TABLE schema_word_fts USING fts5(title, body);
      INSERT INTO schema_word_fts (rowid, title, body) VALUES
        (1, 'Body guide', 'No match here'),
        (2, 'Entry point', 'The main loop starts here'),
        (3, 'Attached note', 'Search aux_db token here');

      CREATE VIRTUAL TABLE temp.temp_word_fts USING fts5(title, body);
      INSERT INTO temp.temp_word_fts (rowid, title, body) VALUES
        (1, 'Body only', 'No match here'),
        (2, 'Second entry', 'Matches temp token in body');

      CREATE VIRTUAL TABLE detail_none_fts USING fts5(title, body, detail=none);
      INSERT INTO detail_none_fts (title, body) VALUES
        ('SQLite Detail None', 'Full text index without position offsets');

      CREATE TABLE aux_db.aux_ext_src (id INTEGER PRIMARY KEY, title TEXT, body TEXT);
      INSERT INTO aux_db.aux_ext_src VALUES (1, 'Aux Ext Title', 'Aux Ext Body');
      CREATE VIRTUAL TABLE aux_db.aux_ext_fts USING fts5(title, body, content='aux_ext_src', content_rowid='id');
      INSERT INTO aux_db.aux_ext_fts(aux_ext_fts) VALUES ('rebuild');
      DROP TABLE aux_db.aux_ext_src;

      CREATE TABLE aux_db.aux_ext_col_src (id INTEGER PRIMARY KEY, title TEXT, body TEXT);
      INSERT INTO aux_db.aux_ext_col_src VALUES (1, 'Aux Col Title', 'Aux Col Body');
      CREATE VIRTUAL TABLE aux_db.aux_ext_col_fts USING fts5(title, body, content='aux_ext_col_src', content_rowid='id');
      INSERT INTO aux_db.aux_ext_col_fts(aux_ext_col_fts) VALUES ('rebuild');
      ALTER TABLE aux_db.aux_ext_col_src DROP COLUMN body;

      CREATE VIRTUAL TABLE comma_col_fts USING fts5("col,comma", "col.dot");
      INSERT INTO comma_col_fts ("col,comma", "col.dot") VALUES
        ('Comma literal token', 'Dotted literal token');
    `);

    const server = new McpServer({
      name: "db-mcp-test-part9",
      version: "1.0.0",
    });
    mcpServer = server;
    applyErrorPatch(server);
    testAdapter.registerTools(server, {
      raw: "text,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["text"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);

    const testClient = new Client({
      name: "db-mcp-test-client-part9",
      version: "1.0.0",
    });
    await testClient.connect(clientTransport);
    client = testClient;
  });

  afterAll(async () => {
    if (client !== undefined) await client.close();
    if (mcpServer !== undefined) await mcpServer.close();
    if (adapter !== undefined) await adapter.disconnect();
    clearToolScopes();
  });

  it("exports non-erased strict tools/list schemas without required fields or defaults", async () => {
    const listed = await getClient().listTools();
    for (const toolName of ["sqlite_fts_search", "sqlite_fts_rebuild"]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool, `${toolName} should be listed`).toBeDefined();

      const schema = tool?.inputSchema as Record<string, unknown>;
      expect(schema["type"]).toBe("object");
      expect(schema["additionalProperties"]).toBe(false);
      expect(schema["required"] ?? []).toEqual([]);

      const props = schema["properties"] as Record<
        string,
        Record<string, unknown>
      >;
      expect(Object.keys(props).length).toBeGreaterThanOrEqual(10);

      for (const [propName, propDef] of Object.entries(props)) {
        expect(
          typeof propDef["description"],
          `${toolName}.${propName}.description`,
        ).toBe("string");
        expect(
          (propDef["description"] as string).trim().length,
          `${toolName}.${propName} non-empty description`,
        ).toBeGreaterThan(0);
        expect(
          "default" in propDef,
          `${toolName}.${propName} should not export default`,
        ).toBe(false);
      }
    }
  });

  it("rejects unknown top-level parameters at MCP boundary due to .strict()", async () => {
    const badSearch = await callMcpTool("sqlite_fts_search", {
      table: "articles_fts",
      query: "SQLite",
      unknownExtraKey: true,
    });
    expect(badSearch.isError).toBe(true);

    const badRebuild = await callMcpTool("sqlite_fts_rebuild", {
      table: "articles_fts",
      unknownExtraKey: true,
    });
    expect(badRebuild.isError).toBe(true);
  });

  describe("sqlite_fts_search", () => {
    it("supports FTS5 syntax, phrases, prefix, boolean NOT, facets, highlights, and < / > content", async () => {
      const syntaxRes = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: 'title:SQLite OR "machine learning" OR index*',
        highlight: true,
        includeFacets: true,
        limit: 10,
      });
      expect(syntaxRes.isError).toBe(false);
      expect(syntaxRes.payload["success"]).toBe(true);
      expect(syntaxRes.payload["rowCount"]).toBe(4);
      expect(syntaxRes.payload["nextCursor"]).toBeUndefined();

      const facets = syntaxRes.payload["facets"] as Record<string, number>;
      expect(facets["title"]).toBeGreaterThanOrEqual(3);
      expect(facets["body"]).toBeGreaterThanOrEqual(2);

      const notRes = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite NOT benchmark",
      });
      expect(notRes.payload["success"]).toBe(true);
      expect(notRes.payload["rowCount"]).toBe(3);

      const angleRes = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: '"script" AND beta',
        highlight: true,
      });
      expect(angleRes.payload["success"]).toBe(true);
      expect(angleRes.payload["rowCount"]).toBe(1);
      const firstAngleRow = (
        angleRes.payload["results"] as Record<string, unknown>[]
      )[0];
      expect(String(firstAngleRow?.["body"])).toContain("&lt;script&gt;");
      expect(String(firstAngleRow?.["body"])).toContain("alpha < beta");
      expect(String(firstAngleRow?.["body"])).toContain("x > y");

      // Long body truncation in highlight snippet
      const longRes = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "title:Benchmark",
        highlight: true,
      });
      expect(longRes.payload["success"]).toBe(true);
      const longRow = (
        longRes.payload["results"] as Record<string, unknown>[]
      )[0];
      expect(typeof longRow?.["snippet"]).toBe("string");
      expect(String(longRow?.["snippet"])).toContain("<b>Benchmark</b>");
    });

    it("supports aliases without default clobbering, cursor/offset pagination, and column projection", async () => {
      const page1 = await callMcpTool("sqlite_fts_search", {
        fts_table: "articles_fts",
        search_term: "SQLite",
        column_names: "title, body",
        max_results: 2,
        include_row_data: false,
        include_facets: true,
      });
      expect(page1.payload["success"]).toBe(true);
      expect(page1.payload["rowCount"]).toBe(2);
      expect(typeof page1.payload["nextCursor"]).toBe("string");

      const firstRows = page1.payload["results"] as Record<string, unknown>[];
      expect(firstRows[0]?.["title"]).toBeUndefined();
      expect(firstRows[0]?.["body"]).toBeUndefined();
      expect(typeof firstRows[0]?.["rowid"]).toBe("number");

      const page2 = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        limit: 2,
        cursor: page1.payload["nextCursor"],
        includeRowData: false,
      });
      expect(page2.payload["success"]).toBe(true);
      expect(page2.payload["rowCount"]).toBe(2);

      // Canonical precedes snake_case alias regardless of property ordering
      const canonicalRes = await callMcpTool("sqlite_fts_search", {
        include_row_data: true,
        includeRowData: false,
        table: "articles_fts",
        query: "BM25",
      });
      expect(canonicalRes.payload["success"]).toBe(true);
      const canonicalRows = canonicalRes.payload["results"] as Record<
        string,
        unknown
      >[];
      expect(canonicalRows[0]?.["body"]).toBeUndefined();

      // Missing column returns COLUMN_NOT_FOUND
      const missingCol = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        columns: ["does_not_exist"],
      });
      expect(missingCol.payload["success"]).toBe(false);
      expect(missingCol.payload["code"]).toBe("COLUMN_NOT_FOUND");
    });

    it("does not hijack named query/columns when query matches a SQLite schema name", async () => {
      const mainArrayCol = await callMcpTool("sqlite_fts_search", {
        table: "schema_word_fts",
        query: "main",
        columns: ["body"],
      });
      expect(mainArrayCol.payload["success"]).toBe(true);
      expect(mainArrayCol.payload["rowCount"]).toBe(1);
      const mainArrayRows = mainArrayCol.payload["results"] as Record<
        string,
        unknown
      >[];
      expect(mainArrayRows[0]?.["rowid"]).toBe(2);
      expect(mainArrayRows[0]?.["title"]).toBe("Entry point");

      const mainStringCol = await callMcpTool("sqlite_fts_search", {
        table: "schema_word_fts",
        query: "main",
        columns: "body",
      });
      expect(mainStringCol.payload["success"]).toBe(true);
      expect(mainStringCol.payload["rowCount"]).toBe(1);
      const mainStringRows = mainStringCol.payload["results"] as Record<
        string,
        unknown
      >[];
      expect(mainStringRows[0]?.["rowid"]).toBe(2);

      const tempQuery = await callMcpTool("sqlite_fts_search", {
        table: "temp_word_fts",
        query: "temp",
        columns: ["body"],
      });
      expect(tempQuery.payload["success"]).toBe(true);
      expect(tempQuery.payload["rowCount"]).toBe(1);
      const tempRows = tempQuery.payload["results"] as Record<
        string,
        unknown
      >[];
      expect(tempRows[0]?.["rowid"]).toBe(2);

      const auxQuery = await callMcpTool("sqlite_fts_search", {
        table: "schema_word_fts",
        query: "aux_db",
        columns: ["body"],
      });
      expect(auxQuery.payload["success"]).toBe(true);
      expect(auxQuery.payload["rowCount"]).toBe(1);

      const mainBadCol = await callMcpTool("sqlite_fts_search", {
        table: "schema_word_fts",
        query: "main",
        columns: ["nonexistent_col"],
      });
      expect(mainBadCol.payload["success"]).toBe(false);
      expect(mainBadCol.payload["code"]).toBe("COLUMN_NOT_FOUND");

      const namedMainTable = await callMcpTool("sqlite_fts_search", {
        table: "main",
        query: "schema_word_fts",
        columns: "main",
      });
      expect(namedMainTable.payload["success"]).toBe(false);
      expect(namedMainTable.payload["code"]).toBe("TABLE_NOT_FOUND");
    });

    it("handles malformed FTS5 queries, invalid cursor, empty query, regular/shadow/SpatiaLite tables, and explicit schema errors", async () => {
      for (const malformed of ['"unclosed', "AND", "badcol:sqlite", "*foo"]) {
        const res = await callMcpTool("sqlite_fts_search", {
          table: "articles_fts",
          query: malformed,
        });
        expect(res.isError).toBe(false);
        expect(res.payload["success"]).toBe(true);
        expect(res.payload["rowCount"]).toBe(0);
      }

      const whitespaceQuery = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "   ",
      });
      expect(whitespaceQuery.payload["success"]).toBe(false);
      expect(whitespaceQuery.payload["code"]).toBe("VALIDATION_ERROR");

      const badCursor = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        cursor: "not-valid-base64!",
      });
      expect(badCursor.payload["success"]).toBe(false);
      expect(badCursor.payload["code"]).toBe("VALIDATION_ERROR");

      const regularTbl = await callMcpTool("sqlite_fts_search", {
        table: "articles",
        query: "SQLite",
      });
      expect(regularTbl.payload["success"]).toBe(false);
      expect(regularTbl.payload["code"]).toBe("VALIDATION_ERROR");

      const missingTbl = await callMcpTool("sqlite_fts_search", {
        table: "missing_fts_tbl",
        query: "SQLite",
      });
      expect(missingTbl.payload["success"]).toBe(false);
      expect(missingTbl.payload["code"]).toBe("TABLE_NOT_FOUND");

      const shadowTbl = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts_data",
        query: "SQLite",
      });
      expect(shadowTbl.payload["success"]).toBe(false);
      expect(shadowTbl.payload["code"]).toBe("SHADOW_TABLE_PROTECTED");

      const spatialTbl = await callMcpTool("sqlite_fts_search", {
        table: "geometry_columns",
        query: "SQLite",
      });
      expect(spatialTbl.payload["success"]).toBe(false);
      expect(spatialTbl.payload["code"]).toBe("SHADOW_TABLE_PROTECTED");

      // Explicit schema cases
      const attachedOk = await callMcpTool("sqlite_fts_search", {
        table: "aux_fts",
        schema: "aux_db",
        query: "Attached",
      });
      expect(attachedOk.payload["success"]).toBe(true);
      expect(attachedOk.payload["rowCount"]).toBe(1);

      const dottedSchema = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        schema: "main.sub",
        query: "SQLite",
      });
      expect(dottedSchema.payload["success"]).toBe(false);
      expect(dottedSchema.payload["code"]).toBe("INVALID_IDENTIFIER");

      const missingDb = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        schema: "nonexistent_db",
        query: "SQLite",
      });
      expect(missingDb.payload["success"]).toBe(false);
      expect(missingDb.payload["code"]).toBe("DATABASE_NOT_FOUND");

      const crossSchemaMissing = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        schema: "aux_db",
        query: "SQLite",
      });
      expect(crossSchemaMissing.payload["success"]).toBe(false);
      expect(crossSchemaMissing.payload["code"]).toBe("TABLE_NOT_FOUND");
    });
  });

  describe("sqlite_fts_rebuild", () => {
    it("rebuilds external-content, standalone, and attached-schema FTS5 tables cleanly", async () => {
      await getAdapter().executeWriteQuery(
        `INSERT INTO articles (id, title, body) VALUES (6, 'Rebuilt Entry', 'Fresh external row prior to FTS rebuild')`,
      );

      const rebuildExt = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles_fts",
      });
      expect(rebuildExt.payload["success"]).toBe(true);
      expect(rebuildExt.payload["tableName"]).toBe("articles_fts");

      const postSearch = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "Rebuilt",
      });
      expect(postSearch.payload["success"]).toBe(true);
      expect(postSearch.payload["rowCount"]).toBe(1);

      const rebuildStandalone = await callMcpTool("sqlite_fts_rebuild", {
        fts_table: "standalone_fts",
      });
      expect(rebuildStandalone.payload["success"]).toBe(true);
      expect(rebuildStandalone.payload["tableName"]).toBe("standalone_fts");

      const rebuildAttached = await callMcpTool("sqlite_fts_rebuild", {
        tableName: "aux_fts",
        database: "aux_db",
      });
      expect(rebuildAttached.payload["success"]).toBe(true);
    });

    it("returns structured errors for contentless, regular, shadow, SpatiaLite, missing, and explicit schema errors", async () => {
      const contentless = await callMcpTool("sqlite_fts_rebuild", {
        table: "contentless_fts",
      });
      expect(contentless.payload["success"]).toBe(false);
      expect(contentless.payload["code"]).toBe("VALIDATION_ERROR");

      const regular = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles",
      });
      expect(regular.payload["success"]).toBe(false);
      expect(regular.payload["code"]).toBe("VALIDATION_ERROR");

      const shadow = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles_fts_data",
      });
      expect(shadow.payload["success"]).toBe(false);
      expect(shadow.payload["code"]).toBe("SHADOW_TABLE_PROTECTED");

      const spatial = await callMcpTool("sqlite_fts_rebuild", {
        table: "geometry_columns",
      });
      expect(spatial.payload["success"]).toBe(false);
      expect(spatial.payload["code"]).toBe("SHADOW_TABLE_PROTECTED");

      const missing = await callMcpTool("sqlite_fts_rebuild", {
        table: "missing_fts_tbl",
      });
      expect(missing.payload["success"]).toBe(false);
      expect(missing.payload["code"]).toBe("TABLE_NOT_FOUND");

      const dottedSchema = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles_fts",
        schema: "main.sub",
      });
      expect(dottedSchema.payload["success"]).toBe(false);
      expect(dottedSchema.payload["code"]).toBe("INVALID_IDENTIFIER");

      const missingDb = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles_fts",
        schema: "nonexistent_db",
      });
      expect(missingDb.payload["success"]).toBe(false);
      expect(missingDb.payload["code"]).toBe("DATABASE_NOT_FOUND");

      const crossSchemaMissing = await callMcpTool("sqlite_fts_rebuild", {
        table: "articles_fts",
        schema: "aux_db",
      });
      expect(crossSchemaMissing.payload["success"]).toBe(false);
      expect(crossSchemaMissing.payload["code"]).toBe("TABLE_NOT_FOUND");
    });

    it("gates Code Mode heuristics behind isCodeMode, handles boundary values, detail=none, and attached external content errors", async () => {
      // Direct MCP does NOT swap schema/table or split table.column or derive omitted table
      const directSearchSwap = await callMcpTool("sqlite_fts_search", {
        table: "main",
        schema: "articles_fts",
        query: "SQLite",
      });
      expect(directSearchSwap.payload["success"]).toBe(false);
      expect(directSearchSwap.payload["code"]).toBe("DATABASE_NOT_FOUND");

      const directRebuildSwap = await callMcpTool("sqlite_fts_rebuild", {
        table: "main",
        schema: "articles_fts",
      });
      expect(directRebuildSwap.payload["success"]).toBe(false);
      expect(directRebuildSwap.payload["code"]).toBe("DATABASE_NOT_FOUND");

      const directDottedTable = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts.title",
        query: "SQLite",
      });
      expect(directDottedTable.payload["success"]).toBe(false);
      expect(directDottedTable.payload["code"]).toBe("TABLE_NOT_FOUND");

      const directOmittedTable = await callMcpTool("sqlite_fts_search", {
        columns: ["articles_fts.title"],
        query: "SQLite",
      });
      expect(directOmittedTable.payload["success"]).toBe(false);
      expect(directOmittedTable.payload["code"]).toBe("VALIDATION_ERROR");

      // Boundary validations return structured VALIDATION_ERROR without leaking raw -32602
      for (const badArgs of [
        { table: "articles_fts", query: "SQLite", limit: -1 },
        { table: "articles_fts", query: "SQLite", limit: 1001 },
        { table: "articles_fts", query: "SQLite", limit: 1.5 },
        { table: "articles_fts", query: "SQLite", offset: -1 },
      ]) {
        const res = await callMcpTool("sqlite_fts_search", badArgs);
        expect(res.rawText).not.toContain("Encountered error in tool execution");
        expect(res.payload["success"]).toBe(false);
        expect(res.payload["code"]).toBe("VALIDATION_ERROR");
      }

      // limit: 0 and columns: [] return empty results cleanly
      const zeroLimit = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        limit: 0,
        includeFacets: true,
      });
      expect(zeroLimit.payload["success"]).toBe(true);
      expect(zeroLimit.payload["rowCount"]).toBe(0);
      expect(zeroLimit.payload["facets"]).toEqual({ title: 0, body: 0 });

      const emptyCols = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        columns: [],
        includeFacets: true,
      });
      expect(emptyCols.payload["success"]).toBe(true);
      expect(emptyCols.payload["rowCount"]).toBe(0);
      expect(emptyCols.payload["facets"]).toEqual({});

      // detail=none: column filter returns VALIDATION_ERROR, whole-table search with highlight/facets succeeds
      const detailNoneCols = await callMcpTool("sqlite_fts_search", {
        table: "detail_none_fts",
        query: "SQLite",
        columns: ["title"],
      });
      expect(detailNoneCols.payload["success"]).toBe(false);
      expect(detailNoneCols.payload["code"]).toBe("VALIDATION_ERROR");

      const detailNoneSearch = await callMcpTool("sqlite_fts_search", {
        table: "detail_none_fts",
        query: "SQLite",
        highlight: true,
        includeFacets: true,
      });
      expect(detailNoneSearch.payload["success"]).toBe(true);
      expect(detailNoneSearch.payload["rowCount"]).toBe(1);

      // Attached DB missing external content table reports TABLE_NOT_FOUND cleanly via resolvedTarget
      const auxDroppedSrcSearch = await callMcpTool("sqlite_fts_search", {
        schema: "aux_db",
        table: "aux_ext_fts",
        query: "Aux",
      });
      expect(auxDroppedSrcSearch.payload["success"]).toBe(false);
      expect(auxDroppedSrcSearch.payload["code"]).toBe("TABLE_NOT_FOUND");

      const auxDroppedSrcRebuild = await callMcpTool("sqlite_fts_rebuild", {
        schema: "aux_db",
        table: "aux_ext_fts",
      });
      expect(auxDroppedSrcRebuild.payload["success"]).toBe(false);
      expect(auxDroppedSrcRebuild.payload["code"]).toBe("TABLE_NOT_FOUND");

      const auxDroppedColSearch = await callMcpTool("sqlite_fts_search", {
        schema: "aux_db",
        table: "aux_ext_col_fts",
        query: "Aux",
      });
      expect(auxDroppedColSearch.payload["success"]).toBe(false);
      expect(auxDroppedColSearch.payload["code"]).toBe("COLUMN_NOT_FOUND");

      const auxDroppedColRebuild = await callMcpTool("sqlite_fts_rebuild", {
        schema: "aux_db",
        table: "aux_ext_col_fts",
      });
      expect(auxDroppedColRebuild.payload["success"]).toBe(false);
      expect(auxDroppedColRebuild.payload["code"]).toBe("COLUMN_NOT_FOUND");

      // Code Mode parity (isCodeMode: true retains swapped schema/table, table.column splitting, and omitted-table derivation)
      const searchHandler = createFtsSearchTool(getAdapter()).handler;
      const rebuildHandler = createFtsRebuildTool(getAdapter()).handler;
      const cmCtx = { timestamp: new Date(), requestId: "cm-p9", isCodeMode: true };

      const cmSearchSwap = (await searchHandler(
        { table: "main", schema: "articles_fts", query: "SQLite" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmSearchSwap["success"]).toBe(true);
      expect(cmSearchSwap["rowCount"]).toBeGreaterThan(0);

      const cmRebuildSwap = (await rebuildHandler(
        { table: "main", schema: "articles_fts" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmRebuildSwap["success"]).toBe(true);

      const cmDottedTable = (await searchHandler(
        { table: "articles_fts.title", query: "SQLite" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmDottedTable["success"]).toBe(true);
      expect(cmDottedTable["rowCount"]).toBeGreaterThan(0);

      const cmOmittedTable = (await searchHandler(
        { columns: ["articles_fts.title"], query: "SQLite" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmOmittedTable["success"]).toBe(true);
      expect(cmOmittedTable["rowCount"]).toBeGreaterThan(0);

      // Direct MCP preserves literal comma-containing column names in array `columns`
      const directCommaColArr = await callMcpTool("sqlite_fts_search", {
        table: "comma_col_fts",
        query: "Comma",
        columns: ["col,comma"],
        includeFacets: true,
      });
      expect(directCommaColArr.isError).toBe(false);
      expect(directCommaColArr.payload["success"]).toBe(true);
      expect(directCommaColArr.payload["rowCount"]).toBe(1);
      expect(directCommaColArr.payload["facets"]).toEqual({ "col,comma": 1 });

      // Direct MCP does not CSV-split inside array elements; Code Mode retains CSV array-element splitting
      const directCsvArrayNoCoerce = await callMcpTool("sqlite_fts_search", {
        table: "articles_fts",
        query: "SQLite",
        columns: ["title, body"],
      });
      expect(directCsvArrayNoCoerce.payload["success"]).toBe(false);
      expect(directCsvArrayNoCoerce.payload["code"]).toBe("COLUMN_NOT_FOUND");

      const cmCsvArrayCoerce = (await searchHandler(
        { table: "articles_fts", query: "SQLite", columns: ["title, body"] },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmCsvArrayCoerce["success"]).toBe(true);
      expect(cmCsvArrayCoerce["rowCount"]).toBeGreaterThan(0);
    });
  });
});
