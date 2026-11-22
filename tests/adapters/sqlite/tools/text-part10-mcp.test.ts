/**
 * MCP Protocol End-to-End Tests for `sqlite_fts_match_info` & `sqlite_fts_headline`
 * (and upgraded `sqlite_text_replace` / `sqlite_text_trim`)
 *
 * Tests `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`, verifying:
 * - `tools/list` schema export for all 20 `text`-group tools
 * - `sqlite_fts_match_info` bm25/rank scoring, weights, column filters, FTS5 syntax,
 *   empty/unbalanced queries, pagination, aliases, strict unknown-key rejection
 * - `sqlite_fts_headline` `<mark>`/`</mark>` custom HTML tags and `<`/`>` content,
 *   custom/empty/quoted markers, `snippetWords` bounds, `columns` boundaries,
 *   `columnsize=0` contentless tables, `detail=none`, wildcard `*`
 * - Structured error paths (`VALIDATION_ERROR`, `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`,
 *   `SHADOW_TABLE_PROTECTED`, `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  SqliteAdapter as WasmSqliteAdapter,
  type SqliteAdapter,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createFtsMatchInfoTool } from "../../../../src/adapters/sqlite/tools/text/fts-match-info.js";
import { createFtsHeadlineTool } from "../../../../src/adapters/sqlite/tools/text/fts-headline.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../utils/test-adapter.js";

function parseResponseText(text: string): Record<string, unknown> {
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    text,
  );
  const rawJson = match?.[1] ?? text;
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object response, got: ${rawJson}`);
  }
  return parsed;
}

async function callToolJson(
  client: Client | undefined,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown>; rawText: string }> {
  if (client === undefined) {
    throw new Error("MCP client was not initialized");
  }
  const result = await client.callTool({ name, arguments: args });
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "";
  try {
    return {
      isError: result.isError === true,
      data: parseResponseText(rawText),
      rawText,
    };
  } catch {
    return {
      isError: result.isError === true,
      data: { success: false, rawText },
      rawText,
    };
  }
}

describe("Text Part 10 MCP End-to-End Integration", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE articles_fts USING fts5(title, body)
    `);
    const longFiller =
      "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi ";
    await adapter.executeWriteQuery(
      `INSERT INTO articles_fts (rowid, title, body) VALUES
        (1, 'SQLite Indexing', 'Deep dive into full-text search and B-tree indexing in SQLite databases.'),
        (2, 'BM25 Weighting', '${longFiller}SQLite ranking uses BM25 across title and body tokens.'),
        (3, 'HTML Markup Guide', 'Render <script>alert(1)</script> and <tag> examples safely in SQLite HTML snippets.'),
        (4, 'Café Unicode Search', 'Full-text search handles Café JSON™ tokens seamlessly.')`,
    );

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE cs0_fts USING fts5(title, body, content='', columnsize=0)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO cs0_fts (rowid, title, body) VALUES (1, 'SQLite Zero', 'Contentless snippet behavior check')
    `);

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE detail_none_fts USING fts5(title, body, detail=none)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO detail_none_fts (rowid, title, body) VALUES (1, 'SQLite Minimal', 'No column detail index')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE regular_users (id INTEGER PRIMARY KEY, name TEXT, bio TEXT)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO regular_users (id, name, bio) VALUES (1, '  Alice  ', 'Hello world')
    `);

    const attachTool = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    if (attachTool === undefined) {
      throw new Error("sqlite_attach_database tool missing");
    }
    await attachTool.handler(
      { path: ":memory:", alias: "aux" },
      { timestamp: new Date(), requestId: "part10-attach" },
    );
    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE aux.aux_fts USING fts5(heading, summary)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO aux.aux_fts (rowid, heading, summary) VALUES
        (1, 'Attached SQLite', 'Cross-schema attached FTS5 search document.')
    `);
    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE keyword_fts USING fts5(title, body)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO keyword_fts (rowid, title, body) VALUES
        (1, 'Schema Notes', 'Querying main and aux schemas in body text.')
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE aux.aux_ext_src (id INTEGER PRIMARY KEY, heading TEXT, summary TEXT)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO aux.aux_ext_src (id, heading, summary) VALUES (1, 'Ext', 'Broken column')
    `);
    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE aux.aux_ext_broken_fts USING fts5(heading, summary, content='aux_ext_src', content_rowid='id')
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO aux.aux_ext_broken_fts (rowid, heading, summary) SELECT id, heading, summary FROM aux.aux_ext_src
    `);
    await adapter.executeWriteQuery(`DROP TABLE aux.aux_ext_src`);
    await adapter.executeWriteQuery(`
      CREATE TABLE aux.aux_ext_src (id INTEGER PRIMARY KEY, heading TEXT)
    `);

    mcpServer = new McpServer({
      name: "text-part10-test-server",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "text,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["text"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "text-part10-client", version: "1.0.0" });

    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    await client?.close();
    await mcpServer?.close();
    await adapter?.disconnect();
    clearToolScopes();
  });

  it("exports complete tools/list JSON schemas for all 20 text-group tools", async () => {
    const listed = await client?.listTools();
    expect(listed).toBeDefined();
    if (!listed) return;

    const byName = new Map(listed.tools.map((t) => [t.name, t]));
    const targetNames = [
      "sqlite_regex_extract",
      "sqlite_regex_match",
      "sqlite_text_split",
      "sqlite_text_concat",
      "sqlite_text_replace",
      "sqlite_text_trim",
      "sqlite_text_case",
      "sqlite_text_substring",
      "sqlite_fuzzy_match",
      "sqlite_phonetic_match",
      "sqlite_text_normalize",
      "sqlite_text_validate",
      "sqlite_advanced_search",
      "sqlite_hybrid_search",
      "sqlite_text_sentiment",
      "sqlite_fts_create",
      "sqlite_fts_search",
      "sqlite_fts_rebuild",
      "sqlite_fts_match_info",
      "sqlite_fts_headline",
    ];
    expect(listed.tools.length).toBe(20);

    for (const name of targetNames) {
      const tool = byName.get(name);
      expect(tool, `tools/list missing ${name}`).toBeDefined();
      if (!tool) continue;

      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.required).toBeUndefined();

      const props = tool.inputSchema.properties;
      expect(isRecord(props)).toBe(true);
      if (isRecord(props)) {
        expect(Object.keys(props).length).toBeGreaterThan(0);
        for (const [key, prop] of Object.entries(props)) {
          expect(isRecord(prop), `${name}.properties.${key}`).toBe(true);
          if (isRecord(prop)) {
            expect(
              typeof prop["description"] === "string" &&
                prop["description"].length > 0,
              `${name}.properties.${key}.description`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("executes sqlite_fts_match_info scoring, weights, filters, syntax, aliases, and errors", async () => {
    const bm25Res = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
    });
    expect(bm25Res.isError).toBe(false);
    expect(bm25Res.data["success"]).toBe(true);
    expect(bm25Res.data["rowCount"]).toBe(3);

    const rows = bm25Res.data["results"];
    expect(Array.isArray(rows)).toBe(true);
    if (Array.isArray(rows) && isRecord(rows[0])) {
      expect(typeof rows[0]["bm25"]).toBe("number");
      expect(typeof rows[0]["title"]).toBe("string");
    }

    const rankRes = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: '"full-text search" OR index*',
      format: "rank",
      includeRowData: false,
      limit: 2,
      offset: 0,
    });
    expect(rankRes.data["success"]).toBe(true);
    expect(rankRes.data["rowCount"]).toBe(2);
    const rankRows = rankRes.data["results"];
    if (Array.isArray(rankRows) && isRecord(rankRows[0])) {
      expect(typeof rankRows[0]["rank"]).toBe("number");
      expect(rankRows[0]["title"]).toBeUndefined();
    }

    const weightedTitle = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      bm25Weights: [100, 0.1],
    });
    expect(weightedTitle.data["success"]).toBe(true);
    const weightedRows = weightedTitle.data["results"];
    if (Array.isArray(weightedRows) && isRecord(weightedRows[0])) {
      expect(weightedRows[0]["rowid"]).toBe(1);
    }

    const zeroWeights = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      bm25Weights: [0, 0],
    });
    expect(zeroWeights.data["success"]).toBe(true);
    const zwRows = zeroWeights.data["results"];
    if (Array.isArray(zwRows) && isRecord(zwRows[0])) {
      expect(Object.is(zwRows[0]["bm25"], -0)).toBe(false);
      expect(zwRows[0]["bm25"]).toBe(0);
    }

    const colFilter = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "HTML",
      columns: ["title"],
    });
    expect(colFilter.data["success"]).toBe(true);
    expect(colFilter.data["rowCount"]).toBe(1);

    const aliasRes = await callToolJson(client, "sqlite_fts_match_info", {
      fts_table: "aux_fts",
      database: "aux",
      search_term: "Attached",
      scoring: "rank",
      include_row_data: false,
      max_results: 5,
      skip: 0,
    });
    expect(aliasRes.data["success"]).toBe(true);
    expect(aliasRes.data["rowCount"]).toBe(1);

    const unclosedQuote = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: '"unclosed',
    });
    expect(unclosedQuote.data["success"]).toBe(true);
    expect(unclosedQuote.data["rowCount"]).toBe(0);

    const emptyCols = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      columns: [],
    });
    expect(emptyCols.data["success"]).toBe(true);
    expect(emptyCols.data["rowCount"]).toBe(0);

    // Strict unknown key rejection via MCP SDK
    const unknownKey = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      bogusKey: true,
    });
    expect(unknownKey.isError).toBe(true);

    // Error paths
    const errChecks: readonly [Record<string, unknown>, string][] = [
      [{ table: "regular_users", query: "Alice" }, "VALIDATION_ERROR"],
      [{ table: "missing_fts", query: "SQLite" }, "TABLE_NOT_FOUND"],
      [{ table: "articles_fts_data", query: "SQLite" }, "SHADOW_TABLE_PROTECTED"],
      [{ table: "geometry_columns", query: "SQLite" }, "SHADOW_TABLE_PROTECTED"],
      [
        { table: "articles_fts", query: "SQLite", columns: ["missing_col"] },
        "COLUMN_NOT_FOUND",
      ],
      [
        { table: "detail_none_fts", query: "SQLite", columns: ["title"] },
        "VALIDATION_ERROR",
      ],
      [
        {
          table: "articles_fts",
          query: "SQLite",
          format: "rank",
          bm25Weights: [1, 1],
        },
        "VALIDATION_ERROR",
      ],
      [
        {
          table: "articles_fts",
          query: "SQLite",
          columns: [],
          bm25Weights: [1],
        },
        "VALIDATION_ERROR",
      ],
      [
        { table: "articles_fts", query: "SQLite", format: "title" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "SQLite", schema: "articles_fts", query: "bm25" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { table: "articles_fts", query: "SQLite", bm25Weights: [1] },
        "VALIDATION_ERROR",
      ],
      [
        { table: "articles_fts", schema: "missing_db", query: "SQLite" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { table: "articles_fts", schema: "", query: "SQLite" },
        "INVALID_IDENTIFIER",
      ],
      [
        { table: "articles_fts", schema: "aux", query: "SQLite" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: "aux_ext_broken_fts", schema: "aux", query: "Ext" },
        "COLUMN_NOT_FOUND",
      ],
    ];
    for (const [args, expectedCode] of errChecks) {
      const errRes = await callToolJson(client, "sqlite_fts_match_info", args);
      expect(errRes.data["success"], JSON.stringify(args)).toBe(false);
      expect(errRes.data["code"], JSON.stringify(args)).toBe(expectedCode);
    }
  });

  it("executes sqlite_fts_headline HTML tags, empty/quoted markers, snippetWords bounds, cs0 tables, and errors", async () => {
    const defaultRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      column: "body",
      includeRowData: true,
    });
    expect(defaultRes.isError).toBe(false);
    expect(defaultRes.data["success"]).toBe(true);
    expect(defaultRes.data["rowCount"]).toBe(3);
    const defaultRows = defaultRes.data["results"];
    if (Array.isArray(defaultRows) && isRecord(defaultRows[0])) {
      expect(String(defaultRows[0]["headline"])).toContain("<b>SQLite</b>");
      expect(typeof defaultRows[0]["title"]).toBe("string");
    }

    // Custom HTML <mark> / </mark> tags, benign <tag> pass-through, and <script> prompt-injection escaping
    const htmlTagRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      column: "body",
      startSel: "<mark>",
      stopSel: "</mark>",
      snippetWords: 6,
    });
    expect(htmlTagRes.data["success"]).toBe(true);
    const htmlRows = htmlTagRes.data["results"];
    expect(Array.isArray(htmlRows)).toBe(true);
    if (Array.isArray(htmlRows)) {
      const hasMark = htmlRows.some(
        (r) =>
          isRecord(r) &&
          typeof r["headline"] === "string" &&
          r["headline"].includes("<mark>SQLite</mark>"),
      );
      const hasEscapedScriptAndTag = htmlRows.some(
        (r) =>
          isRecord(r) &&
          typeof r["headline"] === "string" &&
          r["headline"].includes("&lt;script&gt;alert(1)&lt;/script&gt;") &&
          r["headline"].includes("<tag>"),
      );
      expect(hasMark).toBe(true);
      expect(hasEscapedScriptAndTag).toBe(true);
    }

    // Long text snippet window with custom snippetWords and ellipsis
    const longSnippetRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "BM25",
      column: "body",
      snippetWords: 4,
      startSel: "[[",
      stopSel: "]]",
    });
    expect(longSnippetRes.data["success"]).toBe(true);
    const longRows = longSnippetRes.data["results"];
    if (Array.isArray(longRows) && isRecord(longRows[0])) {
      expect(String(longRows[0]["snippet"])).toContain("[[BM25]]");
      expect(String(longRows[0]["snippet"])).toContain("...");
    }

    // Empty markers and single-quote SQL escaping in markers
    const emptyMarkersRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "Café",
      startSel: "",
      stopSel: "",
    });
    expect(emptyMarkersRes.data["success"]).toBe(true);

    const quotedMarkersRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      startSel: "['",
      stopSel: "']",
      limit: 1,
    });
    expect(quotedMarkersRes.data["success"]).toBe(true);
    const qRows = quotedMarkersRes.data["results"];
    if (Array.isArray(qRows) && isRecord(qRows[0])) {
      expect(String(qRows[0]["headline"])).toContain("['SQLite']");
    }

    // Contentless columnsize=0 FTS5 table returns null headline/snippet without SQLITE_CORRUPT_VTAB
    const cs0Res = await callToolJson(client, "sqlite_fts_headline", {
      table: "cs0_fts",
      query: "Zero",
    });
    expect(cs0Res.data["success"]).toBe(true);
    const cs0Rows = cs0Res.data["results"];
    if (Array.isArray(cs0Rows) && isRecord(cs0Rows[0])) {
      expect(cs0Rows[0]["headline"]).toBeNull();
      expect(cs0Rows[0]["snippet"]).toBeNull();
    }

    // Wildcard '*' returns null headline/snippet/rank
    const wildcardRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "*",
      limit: 1,
      includeRowData: true,
    });
    expect(wildcardRes.data["success"]).toBe(true);
    const wRows = wildcardRes.data["results"];
    if (Array.isArray(wRows) && isRecord(wRows[0])) {
      expect(wRows[0]["headline"]).toBeNull();
      expect(wRows[0]["snippet"]).toBeNull();
      expect(wRows[0]["rank"]).toBeNull();
    }

    // Snake_case & alias invocation over attached DB
    const aliasRes = await callToolJson(client, "sqlite_fts_headline", {
      fts_table: "aux_fts",
      database: "aux",
      search_term: "Attached",
      cols: ["heading"],
      open_tag: "<em>",
      close_tag: "</em>",
      context_words: 5,
      full_row: true,
      max_results: 5,
      skip: 0,
    });
    expect(aliasRes.data["success"]).toBe(true);
    const aliasRows = aliasRes.data["results"];
    if (Array.isArray(aliasRows) && isRecord(aliasRows[0])) {
      expect(aliasRows[0]["headline"]).toBe("<em>Attached</em> SQLite");
    }

    // Named queries matching schema names ('main', 'aux') with explicit column must not trigger positional swapping
    const mainKeywordRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "keyword_fts",
      query: "main",
      column: "body",
    });
    expect(mainKeywordRes.data["success"]).toBe(true);
    expect(mainKeywordRes.data["rowCount"]).toBe(1);
    const mainKwRows = mainKeywordRes.data["results"];
    if (Array.isArray(mainKwRows) && isRecord(mainKwRows[0])) {
      expect(mainKwRows[0]["headline"]).toBe(
        "Querying <b>main</b> and aux schemas in body text.",
      );
    }

    const mainKeywordStartSelRes = await callToolJson(
      client,
      "sqlite_fts_headline",
      {
        table: "keyword_fts",
        query: "main",
        column: "body",
        startSel: "<mark>",
      },
    );
    expect(mainKeywordStartSelRes.data["success"]).toBe(true);
    const mainStartRows = mainKeywordStartSelRes.data["results"];
    if (Array.isArray(mainStartRows) && isRecord(mainStartRows[0])) {
      expect(mainStartRows[0]["headline"]).toBe(
        "Querying <mark>main</b> and aux schemas in body text.",
      );
    }

    const auxKeywordRes = await callToolJson(client, "sqlite_fts_headline", {
      table: "keyword_fts",
      query: "aux",
      column: "body",
    });
    expect(auxKeywordRes.data["success"]).toBe(true);
    const auxKwRows = auxKeywordRes.data["results"];
    if (Array.isArray(auxKwRows) && isRecord(auxKwRows[0])) {
      expect(auxKwRows[0]["headline"]).toBe(
        "Querying main and <b>aux</b> schemas in body text.",
      );
    }

    // Strict unknown key rejection via MCP SDK
    const unknownKey = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      ellipsis: "...",
    });
    expect(unknownKey.isError).toBe(true);

    // Boundary & structured error checks
    const errChecks: readonly [Record<string, unknown>, string][] = [
      [
        { table: "articles_fts", query: "SQLite", snippetWords: 0 },
        "VALIDATION_ERROR",
      ],
      [
        { table: "articles_fts", query: "SQLite", snippetWords: 65 },
        "VALIDATION_ERROR",
      ],
      [
        { table: "articles_fts", query: "SQLite", snippetWords: 1.5 },
        "VALIDATION_ERROR",
      ],
      [
        { table: "articles_fts", query: "SQLite", column: "nope" },
        "COLUMN_NOT_FOUND",
      ],
      [
        { table: "keyword_fts", query: "main", column: "nonexistent_col" },
        "COLUMN_NOT_FOUND",
      ],
      [
        { table: "keyword_fts", query: "aux", column: "nonexistent_col" },
        "COLUMN_NOT_FOUND",
      ],
      [{ table: "regular_users", query: "Alice" }, "VALIDATION_ERROR"],
      [{ table: "missing_fts", query: "SQLite" }, "TABLE_NOT_FOUND"],
      [{ table: "articles_fts_data", query: "SQLite" }, "SHADOW_TABLE_PROTECTED"],
      [{ table: "spatial_ref_sys", query: "SQLite" }, "SHADOW_TABLE_PROTECTED"],
      [
        { table: "articles_fts", schema: "missing_db", query: "SQLite" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { table: "articles_fts", schema: "", query: "SQLite" },
        "INVALID_IDENTIFIER",
      ],
      [
        { table: "articles_fts", schema: "aux", query: "SQLite" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: "aux_ext_broken_fts", schema: "aux", query: "Ext" },
        "COLUMN_NOT_FOUND",
      ],
    ];
    for (const [args, expectedCode] of errChecks) {
      const errRes = await callToolJson(client, "sqlite_fts_headline", args);
      expect(errRes.data["success"], JSON.stringify(args)).toBe(false);
      expect(errRes.data["code"], JSON.stringify(args)).toBe(expectedCode);
    }
  });

  it("gates Code Mode heuristics behind isCodeMode, handles boundary values without -32602 leaks, and retains Code Mode parity", async () => {
    // Direct MCP does NOT swap schema/table, split table.column, or derive omitted table
    for (const [toolName, args, expectedCode] of [
      [
        "sqlite_fts_match_info",
        { table: "main", schema: "articles_fts", query: "SQLite" },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_fts_headline",
        { table: "main", schema: "articles_fts", query: "SQLite" },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_fts_match_info",
        { table: "articles_fts.title", query: "SQLite" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_fts_headline",
        { table: "articles_fts.title", query: "SQLite" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_fts_match_info",
        { columns: ["articles_fts.title"], query: "SQLite" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_fts_headline",
        { column: "articles_fts.body", query: "SQLite" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_fts_match_info",
        { table: "articles_fts", query: "SQLite", format: " rank " },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_fts_match_info",
        { table: "articles_fts", query: "SQLite", bm25Weights: "bad" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_fts_match_info",
        { table: "articles_fts", query: "SQLite", bm25Weights: '["2", "1"]' },
        "VALIDATION_ERROR",
      ],
    ] as const) {
      const res = await callToolJson(client, toolName, args);
      expect(res.isError, `${toolName} ${JSON.stringify(args)}`).toBe(false);
      expect(res.data["success"], `${toolName} ${JSON.stringify(args)}`).toBe(
        false,
      );
      expect(res.data["code"], `${toolName} ${JSON.stringify(args)}`).toBe(
        expectedCode,
      );
    }

    // Documented string JSON/CSV bm25Weights still work in Direct MCP
    const strWeightsRes = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      bm25Weights: "[100, 0.1]",
    });
    expect(strWeightsRes.isError).toBe(false);
    expect(strWeightsRes.data["success"]).toBe(true);
    expect(strWeightsRes.data["rowCount"]).toBe(3);

    // Boundary values return structured VALIDATION_ERROR without leaking -32602
    for (const [toolName, badArgs] of [
      ["sqlite_fts_match_info", { table: "articles_fts", query: "SQLite", limit: -1 }],
      ["sqlite_fts_match_info", { table: "articles_fts", query: "SQLite", limit: 1001 }],
      ["sqlite_fts_match_info", { table: "articles_fts", query: "SQLite", limit: 1.5 }],
      ["sqlite_fts_match_info", { table: "articles_fts", query: "SQLite", offset: -1 }],
      ["sqlite_fts_match_info", { table: "articles_fts", query: "SQLite", offset: 1.5 }],
      ["sqlite_fts_match_info", { table: "articles_fts", query: "   " }],
      ["sqlite_fts_headline", { table: "articles_fts", query: "SQLite", limit: -1 }],
      ["sqlite_fts_headline", { table: "articles_fts", query: "SQLite", limit: 1001 }],
      ["sqlite_fts_headline", { table: "articles_fts", query: "SQLite", limit: 1.5 }],
      ["sqlite_fts_headline", { table: "articles_fts", query: "SQLite", offset: -1 }],
      ["sqlite_fts_headline", { table: "articles_fts", query: "SQLite", offset: 1.5 }],
      [
        "sqlite_fts_headline",
        { table: "articles_fts", query: "SQLite", startSel: "x".repeat(101) },
      ],
      [
        "sqlite_fts_headline",
        { table: "articles_fts", query: "SQLite", stopSel: "x".repeat(101) },
      ],
      [
        "sqlite_fts_headline",
        { table: "articles_fts", query: "SQLite", column: ["title", "body"] },
      ],
      [
        "sqlite_fts_headline",
        { table: "articles_fts", query: "SQLite", column: [] },
      ],
    ] as const) {
      const res = await callToolJson(client, toolName, badArgs);
      expect(res.rawText).not.toContain("Encountered error in tool execution");
      expect(res.data["success"]).toBe(false);
      expect(res.data["code"]).toBe("VALIDATION_ERROR");
    }

    // Valid boundary limits and snippetWords
    const zeroLimitMatch = await callToolJson(client, "sqlite_fts_match_info", {
      table: "articles_fts",
      query: "SQLite",
      limit: 0,
    });
    expect(zeroLimitMatch.data["success"]).toBe(true);
    expect(zeroLimitMatch.data["rowCount"]).toBe(0);

    const zeroLimitHead = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      limit: 0,
    });
    expect(zeroLimitHead.data["success"]).toBe(true);
    expect(zeroLimitHead.data["rowCount"]).toBe(0);

    const minMaxSnippet = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      snippetWords: 1,
      limit: 1,
    });
    expect(minMaxSnippet.data["success"]).toBe(true);
    expect(minMaxSnippet.data["rowCount"]).toBe(1);

    const maxSnippet = await callToolJson(client, "sqlite_fts_headline", {
      table: "articles_fts",
      query: "SQLite",
      snippetWords: 64,
      limit: 1,
    });
    expect(maxSnippet.data["success"]).toBe(true);
    expect(maxSnippet.data["rowCount"]).toBe(1);

    // columnsize=0 wildcard scan & detail=none column query restrictions
    const cs0ScanMatch = await callToolJson(client, "sqlite_fts_match_info", {
      table: "cs0_fts",
      query: "*",
    });
    expect(cs0ScanMatch.data["success"]).toBe(false);
    expect(cs0ScanMatch.data["code"]).toBe("FTS_UNSUPPORTED_QUERY");

    const cs0ScanHead = await callToolJson(client, "sqlite_fts_headline", {
      table: "cs0_fts",
      query: "*",
    });
    expect(cs0ScanHead.data["success"]).toBe(false);
    expect(cs0ScanHead.data["code"]).toBe("FTS_UNSUPPORTED_QUERY");

    const detailNoneMatch = await callToolJson(client, "sqlite_fts_match_info", {
      table: "detail_none_fts",
      query: "SQLite",
    });
    expect(detailNoneMatch.data["success"]).toBe(true);
    expect(detailNoneMatch.data["rowCount"]).toBe(1);

    const detailNoneHeadColQuery = await callToolJson(
      client,
      "sqlite_fts_headline",
      {
        table: "detail_none_fts",
        query: "title:SQLite",
      },
    );
    expect(detailNoneHeadColQuery.data["success"]).toBe(false);
    expect(detailNoneHeadColQuery.data["code"]).toBe("FTS_UNSUPPORTED_QUERY");

    // Code Mode parity (isCodeMode: true retains swapped schema/table, table.column splitting, omitted-table derivation, and raw tuples)
    if (!adapter) throw new Error("Adapter missing");
    const matchHandler = createFtsMatchInfoTool(adapter).handler;
    const headlineHandler = createFtsHeadlineTool(adapter).handler;
    const cmCtx = { timestamp: new Date(), requestId: "cm-p10", isCodeMode: true };

    const cmMatchSwap = (await matchHandler(
      { table: "main", schema: "articles_fts", query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmMatchSwap["success"]).toBe(true);

    const cmHeadlineSwap = (await headlineHandler(
      { table: "main", schema: "articles_fts", query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmHeadlineSwap["success"]).toBe(true);

    const cmMatchDotted = (await matchHandler(
      { table: "articles_fts.title", query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmMatchDotted["success"]).toBe(true);

    const cmHeadlineDotted = (await headlineHandler(
      { table: "articles_fts.body", query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmHeadlineDotted["success"]).toBe(true);

    const cmMatchOmitted = (await matchHandler(
      { columns: ["articles_fts.title"], query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmMatchOmitted["success"]).toBe(true);

    const cmHeadlineOmitted = (await headlineHandler(
      { column: "articles_fts.body", query: "SQLite" },
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmHeadlineOmitted["success"]).toBe(true);

    const cmMatchTuple = (await matchHandler(
      ["aux", "aux_fts", "Attached"],
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmMatchTuple["success"]).toBe(true);
    expect(cmMatchTuple["rowCount"]).toBe(1);

    const cmHeadlineTuple = (await headlineHandler(
      ["aux", "aux_fts", "Attached"],
      cmCtx,
    )) as Record<string, unknown>;
    expect(cmHeadlineTuple["success"]).toBe(true);
    expect(cmHeadlineTuple["rowCount"]).toBe(1);
  });

  it("executes upgraded sqlite_text_trim and sqlite_text_replace via MCP InMemoryTransport", async () => {
    const trimRes = await callToolJson(client, "sqlite_text_trim", {
      table_name: "regular_users",
      column_name: "name",
      trim_mode: "both",
      max_results: 5,
    });
    expect(trimRes.data["success"]).toBe(true);
    const trimRows = trimRes.data["results"];
    if (Array.isArray(trimRows) && isRecord(trimRows[0])) {
      expect(trimRows[0]["trimmed"]).toBe("Alice");
    }

    const replaceRes = await callToolJson(client, "sqlite_text_replace", {
      table_name: "regular_users",
      column_name: "bio",
      search_pattern: "world",
      replacement: "",
      where_clause: "id < 10",
    });
    expect(replaceRes.data["success"]).toBe(true);
    expect(replaceRes.data["rowsAffected"]).toBe(1);

    const replaceStrictReject = await callToolJson(
      client,
      "sqlite_text_replace",
      {
        table: "regular_users",
        column: "bio",
        search: "Hello",
        replacement: "Hi",
        bogusUnknown: 123,
      },
    );
    expect(replaceStrictReject.isError).toBe(true);
  });
});

describe("sqlite_text_trim & sqlite_text_replace MCP boundary, schema, and domain errors", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE text_docs (id INTEGER PRIMARY KEY, title TEXT, body TEXT) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO text_docs (id, title, body) VALUES (1, '  Doc One  ', 'Legacy SQLite text'), (2, '  Doc Two  ', 'Second row')",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE text_occ (id INTEGER PRIMARY KEY, body TEXT, _version INTEGER NOT NULL DEFAULT 1) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO text_occ (id, body, _version) VALUES (1, 'draft text', 1)",
    );

    mcpServer = new McpServer({
      name: "text-replace-trim-boundary-server",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "text,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["text"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({
      name: "text-replace-trim-boundary-client",
      version: "1.0.0",
    });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client?.close();
    await mcpServer?.close();
    await adapter?.disconnect();
  });

  it("supports string/map conditions and enforces structured handler errors without raw -32602 leaks", async () => {
    const trimStrCond = await callToolJson(client, "sqlite_text_trim", {
      table: "text_docs",
      column: "title",
      conditions: "id = 1",
    });
    expect(trimStrCond.isError).toBe(false);
    expect(trimStrCond.data).toMatchObject({
      success: true,
      rowCount: 1,
      results: [{ rowid: 1, trimmed: "Doc One" }],
    });

    const replaceStrCond = await callToolJson(client, "sqlite_text_replace", {
      table: "text_docs",
      column: "body",
      search: "Legacy",
      replacement: "Modern",
      conditions: "id = 1",
    });
    expect(replaceStrCond.isError).toBe(false);
    expect(replaceStrCond.data).toMatchObject({
      success: true,
      rowsAffected: 1,
    });

    const trimNegativeCases: readonly [
      string,
      Record<string, unknown>,
      string,
    ][] = [
      ["limit: 0", { table: "text_docs", column: "title", limit: 0 }, "VALIDATION_ERROR"],
      ["limit: 10001", { table: "text_docs", column: "title", limit: 10001 }, "VALIDATION_ERROR"],
      ["limit: 1.5", { table: "text_docs", column: "title", limit: 1.5 }, "VALIDATION_ERROR"],
      ["offset: -1", { table: "text_docs", column: "title", offset: -1 }, "VALIDATION_ERROR"],
      ["offset: 1.5", { table: "text_docs", column: "title", offset: 1.5 }, "VALIDATION_ERROR"],
      ["conditions: []", { table: "text_docs", column: "title", conditions: [] }, "VALIDATION_ERROR"],
      ["conditions: empty str", { table: "text_docs", column: "title", conditions: "" }, "VALIDATION_ERROR"],
      [
        "conditions invalid op",
        {
          table: "text_docs",
          column: "title",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
        "VALIDATION_ERROR",
      ],
      [
        "conditions empty col",
        {
          table: "text_docs",
          column: "title",
          conditions: [{ column: "", operator: "=", value: 1 }],
        },
        "VALIDATION_ERROR",
      ],
      ["invalid mode", { table: "text_docs", column: "title", mode: "center" }, "VALIDATION_ERROR"],
      ["missing schema", { table: "text_docs", schema: "missing_db", column: "title" }, "DATABASE_NOT_FOUND"],
      ["blank schema", { table: "text_docs", schema: "", column: "title" }, "INVALID_IDENTIFIER"],
      ["missing table", { table: "missing_tbl", column: "title" }, "TABLE_NOT_FOUND"],
      ["missing column", { table: "text_docs", column: "missing_col" }, "COLUMN_NOT_FOUND"],
    ];

    for (const [label, args, expectedCode] of trimNegativeCases) {
      const res = await callToolJson(client, "sqlite_text_trim", args);
      expect(res.isError, `trim ${label} isError`).toBe(false);
      expect(res.data["success"], `trim ${label} success`).toBe(false);
      expect(res.data["code"], `trim ${label} code`).toBe(expectedCode);
      expect(typeof res.data["recoverable"], `trim ${label} recoverable`).toBe(
        "boolean",
      );
    }

    const replaceNegativeCases: readonly [
      string,
      Record<string, unknown>,
      string,
    ][] = [
      [
        "conditions: []",
        {
          table: "text_docs",
          column: "body",
          search: "Modern",
          replacement: "New",
          conditions: [],
        },
        "VALIDATION_ERROR",
      ],
      [
        "conditions invalid op",
        {
          table: "text_docs",
          column: "body",
          search: "Modern",
          replacement: "New",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
        "VALIDATION_ERROR",
      ],
      [
        "expectedVersion float",
        {
          table: "text_occ",
          column: "body",
          search: "draft",
          replacement: "final",
          expectedVersion: 1.5,
        },
        "VALIDATION_ERROR",
      ],
      [
        "expectedVersion > MAX_SAFE_INTEGER",
        {
          table: "text_occ",
          column: "body",
          search: "draft",
          replacement: "final",
          expectedVersion: Number.MAX_SAFE_INTEGER + 1,
        },
        "VALIDATION_ERROR",
      ],
      [
        "missing schema",
        {
          table: "text_docs",
          schema: "missing_db",
          column: "body",
          search: "Modern",
          replacement: "2",
        },
        "DATABASE_NOT_FOUND",
      ],
      [
        "system table",
        {
          table: "sqlite_master",
          column: "name",
          search: "text",
          replacement: "prod",
        },
        "VALIDATION_ERROR",
      ],
      [
        "empty search",
        {
          table: "text_docs",
          column: "body",
          search: "",
          replacement: "x",
        },
        "VALIDATION_ERROR",
      ],
    ];

    for (const [label, args, expectedCode] of replaceNegativeCases) {
      const res = await callToolJson(client, "sqlite_text_replace", args);
      expect(res.isError, `replace ${label} isError`).toBe(false);
      expect(res.data["success"], `replace ${label} success`).toBe(false);
      expect(res.data["code"], `replace ${label} code`).toBe(expectedCode);
      expect(
        typeof res.data["recoverable"],
        `replace ${label} recoverable`,
      ).toBe("boolean");
    }

    // Genuine unknown top-level key still rejected by MCP .strict() schema
    const trimUnknown = await callToolJson(client, "sqlite_text_trim", {
      table: "text_docs",
      column: "title",
      bogusUnknown: true,
    });
    expect(trimUnknown.isError).toBe(true);
  });
});

describe.each(["native", "wasm"] as const)(
  "Part 10 Native + WASM Parity & Input Hygiene [%s]",
  (backend) => {
    let parityAdapter: SqliteAdapter | undefined;
    let parityServer: McpServer | undefined;
    let parityClient: Client | undefined;
    let tmpDir: string | undefined;

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(
        path.join(os.tmpdir(), `db-mcp-part10-${backend}-`),
      );
      const dbPath = path.join(tmpDir, "part10-parity.db");

      const seedNative = new NativeSqliteAdapter();
      await seedNative.connect({ type: "sqlite", filePath: dbPath });
      try {
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_articles (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            body TEXT NOT NULL
          ) STRICT
        `);
        await seedNative.executeWriteQuery(`
          INSERT INTO parity_articles (id, title, body) VALUES
            (1, 'SQLite Parity Guide', 'Full text search and BM25 ranking over Native and WASM'),
            (2, 'Second Document', 'Another FTS5 indexed record')
        `);
        await seedNative.executeWriteQuery(`
          CREATE VIRTUAL TABLE parity_articles_fts USING fts5(
            title,
            body,
            content='parity_articles',
            content_rowid='id'
          )
        `);
        await seedNative.executeWriteQuery(
          `INSERT INTO parity_articles_fts(parity_articles_fts) VALUES ('rebuild')`,
        );
      } finally {
        await seedNative.disconnect();
      }

      parityAdapter =
        backend === "native" ? createTestAdapter() : new WasmSqliteAdapter();
      await parityAdapter.connect({ type: "sqlite", filePath: dbPath });

      parityServer = new McpServer({
        name: `db-mcp-part10-parity-${backend}`,
        version: "1.0.0",
      });
      applyErrorPatch(parityServer);
      parityAdapter.registerTools(parityServer, {
        raw: "text,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["text"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await parityServer.connect(serverTransport);
      parityClient = new Client({
        name: `part10-parity-client-${backend}`,
        version: "1.0.0",
      });
      await parityClient.connect(clientTransport);
    });

    afterEach(() => {
      clearToolScopes();
    });

    afterAll(async () => {
      clearToolScopes();
      await parityClient?.close();
      await parityServer?.close();
      await parityAdapter?.disconnect();
      if (tmpDir !== undefined) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("handles Native FTS5 match_info/headline execution and WASM graceful EXTENSION_MISSING fallback", async () => {
      if (parityClient === undefined || parityAdapter === undefined) {
        throw new Error("Parity harness not initialized");
      }
      const listed = await parityClient.listTools();
      const hasMatchInfo = listed.tools.some(
        (t) => t.name === "sqlite_fts_match_info",
      );
      const hasHeadline = listed.tools.some(
        (t) => t.name === "sqlite_fts_headline",
      );

      if (backend === "native") {
        expect(hasMatchInfo).toBe(true);
        expect(hasHeadline).toBe(true);

        const matchOk = await callToolJson(
          parityClient,
          "sqlite_fts_match_info",
          {
            table: "parity_articles_fts",
            query: "Native",
            bm25Weights: [2, 1],
          },
        );
        expect(matchOk.isError).toBe(false);
        expect(matchOk.data["success"]).toBe(true);
        expect(matchOk.data["rowCount"]).toBe(1);

        const headOk = await callToolJson(parityClient, "sqlite_fts_headline", {
          table: "parity_articles_fts",
          query: "Native",
          column: "body",
          startSel: "<mark>",
          stopSel: "</mark>",
        });
        expect(headOk.isError).toBe(false);
        expect(headOk.data["success"]).toBe(true);
        expect(headOk.data["rowCount"]).toBe(1);

        for (const badArgs of [
          { table: "parity_articles_fts", query: "Native", columns: "," },
          { table: "parity_articles_fts", query: "Native", columns: "   ,   " },
          {
            table: "parity_articles_fts",
            query: "Native",
            columns: "title, , body",
          },
          { table: "parity_articles_fts", query: "Native", columns: "title," },
          { table: "parity_articles_fts", query: "Native", bm25Weights: "" },
          { table: "parity_articles_fts", query: "Native", bm25Weights: "   " },
        ]) {
          const badRes = await callToolJson(
            parityClient,
            "sqlite_fts_match_info",
            badArgs,
          );
          expect(badRes.isError, JSON.stringify(badArgs)).toBe(false);
          expect(badRes.data["success"], JSON.stringify(badArgs)).toBe(false);
          expect(badRes.data["code"], JSON.stringify(badArgs)).toBe(
            "VALIDATION_ERROR",
          );
        }
      } else {
        expect(hasMatchInfo).toBe(false);
        expect(hasHeadline).toBe(false);

        const wasmMatchTool = createFtsMatchInfoTool(parityAdapter);
        const wasmHeadlineTool = createFtsHeadlineTool(parityAdapter);
        const directCtx = {
          timestamp: new Date(),
          requestId: "wasm-fts-part10-check",
        };

        for (const [label, handler] of [
          ["sqlite_fts_match_info", wasmMatchTool.handler],
          ["sqlite_fts_headline", wasmHeadlineTool.handler],
        ] as const) {
          const invalidFirst = (await handler(null, directCtx)) as Record<
            string,
            unknown
          >;
          expect(invalidFirst["success"], label).toBe(false);
          expect(invalidFirst["code"], label).toBe("VALIDATION_ERROR");
        }

        const matchUnavailable = (await wasmMatchTool.handler(
          { table: "parity_articles_fts", query: "Native" },
          directCtx,
        )) as Record<string, unknown>;
        expect(matchUnavailable["success"]).toBe(false);
        expect(matchUnavailable["code"]).toBe("EXTENSION_MISSING");
        expect(
          isRecord(matchUnavailable["details"]) &&
            matchUnavailable["details"]["wasmLimitation"],
        ).toBe(true);

        const headUnavailable = (await wasmHeadlineTool.handler(
          { table: "parity_articles_fts", query: "Native" },
          directCtx,
        )) as Record<string, unknown>;
        expect(headUnavailable["success"]).toBe(false);
        expect(headUnavailable["code"]).toBe("EXTENSION_MISSING");
        expect(
          isRecord(headUnavailable["details"]) &&
            headUnavailable["details"]["wasmLimitation"],
        ).toBe(true);
      }
    });

    it("rejects raw null/undefined, non-plain prototypes, Symbol keys, forbidden keys, cycles, and blank overrides without symbol leaks", async () => {
      if (parityAdapter === undefined) {
        throw new Error("Parity adapter not initialized");
      }
      const matchDef = createFtsMatchInfoTool(parityAdapter);
      const headlineDef = createFtsHeadlineTool(parityAdapter);
      const ctx = {
        timestamp: new Date(),
        requestId: `part10-hygiene-${backend}`,
      };

      const cyclic: Record<string, unknown> = {
        table: "parity_articles_fts",
        query: "Native",
      };
      cyclic["self"] = cyclic;

      const sparseCols: string[] = [];
      sparseCols[1] = "title";

      const commonDirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        /pattern/,
        new Error("err"),
        new URL("https://example.com"),
        new Map([["table", "parity_articles_fts"]]),
        new Set(["parity_articles_fts"]),
        ["parity_articles_fts", "Native"],
        new Uint8Array([1, 2]),
        {
          table: "parity_articles_fts",
          query: "Native",
          [Symbol("sym")]: 1,
        },
        Object.defineProperty(
          { table: "parity_articles_fts", query: "Native" },
          "__proto__",
          { value: { admin: true }, enumerable: true, configurable: true },
        ),
        Object.defineProperty(
          { table: "parity_articles_fts", query: "Native" },
          "constructor",
          { value: 1, enumerable: true, configurable: true },
        ),
        Object.defineProperty(
          { table: "parity_articles_fts", query: "Native" },
          "prototype",
          { value: 1, enumerable: true, configurable: true },
        ),
        cyclic,
        {
          table: "",
          tableName: "parity_articles_fts",
          query: "Native",
        },
        {
          table: "parity_articles_fts",
          query: "   ",
          search: "Native",
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          unknownExtra: null,
        },
      ];

      const matchPayloads: unknown[] = [
        ...commonDirtyPayloads,
        {
          table: "parity_articles_fts",
          query: "Native",
          columns: new Uint8Array([1, 2]),
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          bm25Weights: new Float32Array([1, 2]),
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          columns: sparseCols,
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          columns: ",",
          cols: ["title"],
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          bm25Weights: "",
          weights: [1, 2],
        },
      ];

      const headlinePayloads: unknown[] = [
        ...commonDirtyPayloads,
        {
          table: "parity_articles_fts",
          query: "Native",
          column: new Uint8Array([1, 2]),
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          column: "",
          col: "body",
        },
        {
          table: "parity_articles_fts",
          query: "Native",
          column: [],
          col: "body",
        },
      ];

      for (const [label, handler, payloads] of [
        ["sqlite_fts_match_info", matchDef.handler, matchPayloads],
        ["sqlite_fts_headline", headlineDef.handler, headlinePayloads],
      ] as const) {
        for (const payload of payloads) {
          const rawRes = await handler(payload, ctx);
          expect(isRecord(rawRes), `${label} (${backend})`).toBe(true);
          if (!isRecord(rawRes)) continue;
          expect(rawRes["success"], `${label} (${backend})`).toBe(false);
          expect(rawRes["code"], `${label} (${backend})`).toBe(
            "VALIDATION_ERROR",
          );
          expect(rawRes["category"], `${label} (${backend})`).toBe(
            "validation",
          );
          expect(typeof rawRes["recoverable"], `${label} (${backend})`).toBe(
            "boolean",
          );
          expect(String(rawRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }
        const nullRes = (await handler(null, ctx)) as Record<string, unknown>;
        expect(String(nullRes["error"] ?? "")).toContain(
          "Invalid parameters: expected a plain object",
        );
        const undefRes = (await handler(undefined, ctx)) as Record<
          string,
          unknown
        >;
        expect(String(undefRes["error"] ?? "")).toContain(
          "Invalid parameters: expected a plain object",
        );
      }
    });
  },
);
