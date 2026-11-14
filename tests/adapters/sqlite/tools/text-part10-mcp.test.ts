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

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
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
    ];
    for (const [args, expectedCode] of errChecks) {
      const errRes = await callToolJson(client, "sqlite_fts_headline", args);
      expect(errRes.data["success"], JSON.stringify(args)).toBe(false);
      expect(errRes.data["code"], JSON.stringify(args)).toBe(expectedCode);
    }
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
