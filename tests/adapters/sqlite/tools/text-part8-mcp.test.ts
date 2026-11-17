/**
 * MCP Protocol & Dual-Schema Tests for Text Part 8 (`sqlite_text_sentiment`, `sqlite_fts_create`)
 *
 * Tests `tools/list` JSON Schema hygiene, strict unknown-key rejection,
 * zero default clobbering across aliases, `<`/`>` filter predicates,
 * explicit `schema` validation, SpatiaLite/view/`WITHOUT ROWID` guards,
 * and non-plain JS object guards over `McpServer` + `Client` + `InMemoryTransport`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createFtsCreateTool } from "../../../../src/adapters/sqlite/tools/text/fts-create.js";
import { createTextSentimentTool } from "../../../../src/adapters/sqlite/tools/text/sentiment.js";
import {
  isJsonbSupported,
  setJsonbSupported,
} from "../../../../src/adapters/sqlite/json-utils.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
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

function extractJsonRecord(
  result: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) {
        return parsed;
      }
    }
  }
  return {};
}

describe("Text Part 8 MCP Protocol & Schema Tests", () => {
  beforeAll(async () => {
    const testAdapter = createTestAdapter();
    adapter = testAdapter;
    await testAdapter.connect({ type: "sqlite", filePath: ":memory:" });

    await testAdapter.executeWriteQuery(`
      CREATE TABLE reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        body TEXT,
        category TEXT
      )
    `);
    await testAdapter.executeWriteQuery(`
      INSERT INTO reviews (body, category) VALUES
        ('This is awesome, fast, and reliable.', 'tech'),
        ('Terrible, broken, awful slow experience.', 'tech'),
        (NULL, 'misc'),
        ('', 'misc'),
        ('${"good ".repeat(2600)}', 'long')
    `);

    await testAdapter.executeWriteQuery(`
      CREATE TABLE articles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        body TEXT NOT NULL
      )
    `);
    await testAdapter.executeWriteQuery(`
      INSERT INTO articles (title, body) VALUES
        ('SQLite FTS5 Guide', 'Full text search optimization and indexing'),
        ('Porter Stemming', 'Running searches cleanly')
    `);

    await testAdapter.executeWriteQuery(
      `CREATE VIEW reviews_view AS SELECT id, body FROM reviews`,
    );
    await testAdapter.executeWriteQuery(`
      CREATE TABLE reviews_wr (
        id TEXT PRIMARY KEY,
        body TEXT
      ) WITHOUT ROWID
    `);
    await testAdapter.executeWriteQuery(
      `INSERT INTO reviews_wr (id, body) VALUES ('wr_1', 'Great product!')`,
    );

    await testAdapter.executeScript(`ATTACH DATABASE ':memory:' AS aux_db`);
    await testAdapter.executeWriteQuery(
      `CREATE TABLE aux_db.aux_articles (id INTEGER PRIMARY KEY, title TEXT, body TEXT)`,
    );
    await testAdapter.executeWriteQuery(
      `INSERT INTO aux_db.aux_articles (title, body) VALUES ('Aux Title', 'Excellent attached content')`,
    );

    const server = new McpServer({
      name: "db-mcp-test-part8",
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
      name: "db-mcp-test-client-part8",
      version: "1.0.0",
    });
    await testClient.connect(clientTransport);
    client = testClient;
  });

  afterAll(async () => {
    clearToolScopes();
    if (client !== undefined) await client.close();
    if (mcpServer !== undefined) await mcpServer.close();
    if (adapter !== undefined) await adapter.disconnect();
  });

  it("exports complete strict tools/list schemas without required fields or defaults", async () => {
    const listed = await getClient().listTools();
    const minPropertyCounts: Record<string, number> = {
      sqlite_text_sentiment: 30,
      sqlite_fts_create: 25,
    };

    for (const [toolName, minProps] of Object.entries(minPropertyCounts)) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      const schema = tool?.inputSchema as Record<string, unknown>;
      expect(schema["type"]).toBe("object");
      expect(schema["additionalProperties"]).toBe(false);
      expect(schema["required"] ?? []).toEqual([]);

      const props = schema["properties"] as Record<
        string,
        Record<string, unknown>
      >;
      expect(Object.keys(props).length).toBeGreaterThanOrEqual(minProps);
      for (const [propName, propDef] of Object.entries(props)) {
        expect(
          typeof propDef["description"] === "string" &&
            propDef["description"].trim().length > 0,
          `${toolName}.${propName} missing description`,
        ).toBe(true);
        expect(
          "default" in propDef,
          `${toolName}.${propName} should not export default`,
        ).toBe(false);
      }
    }
  });

  it("rejects unknown parameters via .strict() on both part8 MCP tools", async () => {
    const activeClient = getClient();
    const sentRes = await activeClient.callTool({
      name: "sqlite_text_sentiment",
      arguments: { text: "Great!", unknownExtraField: 123 },
    });
    expect(sentRes.isError).toBe(true);
    const sentPayload = extractJsonRecord(sentRes);
    expect(sentPayload["code"]).toBe("VALIDATION_ERROR");

    const ftsRes = await activeClient.callTool({
      name: "sqlite_fts_create",
      arguments: {
        tableName: "bad_extra_fts",
        columns: ["title"],
        unknownExtraField: 123,
      },
    });
    expect(ftsRes.isError).toBe(true);
    const ftsPayload = extractJsonRecord(ftsRes);
    expect(ftsPayload["code"]).toBe("VALIDATION_ERROR");
  });

  describe("sqlite_text_sentiment over MCP", () => {
    it("supports standalone text, empty string, and returnWords aliases without default clobbering", async () => {
      const activeClient = getClient();
      const resWordsAlias = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            text: "Excellent design, great performance, bad bug.",
            words: true,
          },
        }),
      );
      expect(resWordsAlias["success"]).toBe(true);
      expect(resWordsAlias["sentiment"]).toBe("positive");
      expect(resWordsAlias["matchedPositive"]).toEqual(["excellent", "great"]);
      expect(resWordsAlias["matchedNegative"]).toEqual(["bad"]);

      const resEmpty = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: { text: "", return_words: true },
        }),
      );
      expect(resEmpty["success"]).toBe(true);
      expect(resEmpty["sentiment"]).toBe("neutral");
      expect(resEmpty["matchedPositive"]).toEqual([]);

      const tooLong = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: { text: "a".repeat(10001) },
        }),
      );
      expect(tooLong["success"]).toBe(false);
      expect(tooLong["code"]).toBe("VALIDATION_ERROR");
    });

    it("handles < and > filters, aliases, NULL/long-text rows, and WITHOUT ROWID tables", async () => {
      const activeClient = getClient();
      const condRange = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            tableName: "reviews",
            col: "body",
            conditions: [
              { column: "id", operator: ">", value: 1 },
              { column: "id", operator: "<", value: 5 },
            ],
            maxResults: 5,
            includeWords: true,
          },
        }),
      );
      expect(condRange["success"]).toBe(true);
      expect(condRange["rowCount"]).toBe(3);

      const whereRange = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            table: "reviews",
            column: "body",
            where: "id > 0 AND id < 6",
            limit: 1,
            skip: 4,
            returnWords: true,
          },
        }),
      );
      expect(whereRange["success"]).toBe(true);
      expect(whereRange["rowCount"]).toBe(1);
      const longResults = whereRange["results"] as Array<
        Record<string, unknown>
      >;
      expect(longResults[0]?.["sentiment"]).toBe("very_positive");
      expect(longResults[0]?.["positiveCount"]).toBe(2000);
      expect(longResults[0]?.["matchedPositive"]).toEqual(["good"]);

      const wrRes = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            table_name: "reviews_wr",
            column_name: "body",
            return_words: true,
          },
        }),
      );
      expect(wrRes["success"]).toBe(true);
      expect(wrRes["rowCount"]).toBe(1);
      const wrRows = wrRes["results"] as Array<Record<string, unknown>>;
      expect(wrRows[0]?.["rowid"]).toBe("wr_1");
      expect(wrRows[0]?.["sentiment"]).toBe("positive");
    });

    it("enforces explicit schema validation and error codes over MCP", async () => {
      const activeClient = getClient();
      const auxOk = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            schema: "aux_db",
            table: "aux_articles",
            column: "body",
            returnWords: true,
          },
        }),
      );
      expect(auxOk["success"]).toBe(true);
      expect(auxOk["rowCount"]).toBe(1);

      const badDb = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            database: "nonexistent_db",
            table: "reviews",
            column: "body",
          },
        }),
      );
      expect(badDb["success"]).toBe(false);
      expect(badDb["code"]).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["", "   ", "main.extra"]) {
        const invalidId = extractJsonRecord(
          await activeClient.callTool({
            name: "sqlite_text_sentiment",
            arguments: {
              schema: badSchema,
              table: "reviews",
              column: "body",
            },
          }),
        );
        expect(invalidId["success"]).toBe(false);
        expect(invalidId["code"]).toBe("INVALID_IDENTIFIER");
      }

      const crossSchemaMissing = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            schema: "aux_db",
            table: "reviews",
            column: "body",
          },
        }),
      );
      expect(crossSchemaMissing["success"]).toBe(false);
      expect(crossSchemaMissing["code"]).toBe("TABLE_NOT_FOUND");

      const emptyArgs = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {},
        }),
      );
      expect(emptyArgs["success"]).toBe(false);
      expect(emptyArgs["code"]).toBe("VALIDATION_ERROR");

      const unsafeWhere = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_text_sentiment",
          arguments: {
            table: "reviews",
            column: "body",
            whereClause: "1=1; DROP TABLE reviews",
          },
        }),
      );
      expect(unsafeWhere["success"]).toBe(false);
      expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");
    });

    it("guards json_valid(col, 8) when JSONB is unsupported (< 3.45)", async () => {
      const activeClient = getClient();
      const prevJsonb = isJsonbSupported();
      setJsonbSupported(false);
      try {
        const res = extractJsonRecord(
          await activeClient.callTool({
            name: "sqlite_text_sentiment",
            arguments: {
              table: "reviews",
              column: "body",
              limit: 2,
              returnWords: true,
            },
          }),
        );
        expect(res["success"]).toBe(true);
        expect(res["rowCount"]).toBe(2);
      } finally {
        setJsonbSupported(prevJsonb);
      }
    });
  });

  describe("sqlite_fts_create over MCP", () => {
    it("creates external-content FTS5 with aliases and auto-sync triggers without default clobbering", async () => {
      const activeClient = getClient();
      const activeAdapter = getAdapter();
      const created = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            ftsTable: "mcp_articles_fts",
            contentTable: "articles",
            cols: ["title", "body"],
            tokenize: "porter",
            prefix: [2, 3],
            detail: "column",
            column_size: 0,
            create_triggers: true,
          },
        }),
      );
      expect(created["success"]).toBe(true);
      expect(created["tableName"]).toBe("mcp_articles_fts");
      expect(created["triggersCreated"]).toEqual([
        "mcp_articles_fts_ai",
        "mcp_articles_fts_ad",
        "mcp_articles_fts_au",
      ]);

      await activeAdapter.executeWriteQuery(
        `INSERT INTO articles (title, body) VALUES ('Dynamic Trigger', 'Inserted row synced automatically')`,
      );
      const synced = await activeAdapter.executeReadQuery(
        `SELECT COUNT(*) AS cnt FROM mcp_articles_fts WHERE mcp_articles_fts MATCH 'automatically'`,
      );
      expect(synced.rows?.[0]?.["cnt"]).toBe(1);

      const recreated = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "mcp_articles_fts",
            source: "articles",
            fields: "title, body",
            tokenize: "unicode61",
            triggers: false,
          },
        }),
      );
      expect(recreated["success"]).toBe(true);
      expect(recreated["triggersCreated"]).toBeUndefined();
    });

    it("enforces schema validation, views, WITHOUT ROWID, SpatiaLite, and empty columns", async () => {
      const activeClient = getClient();
      const badSchema = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            schema: "nonexistent_db",
            tableName: "mcp_bad_schema_fts",
            columns: ["title"],
          },
        }),
      );
      expect(badSchema["success"]).toBe(false);
      expect(badSchema["code"]).toBe("DATABASE_NOT_FOUND");

      for (const badIdSchema of ["", "   ", "main.sub"]) {
        const invalidId = extractJsonRecord(
          await activeClient.callTool({
            name: "sqlite_fts_create",
            arguments: {
              schema: badIdSchema,
              tableName: "mcp_bad_id_fts",
              columns: ["title"],
            },
          }),
        );
        expect(invalidId["success"]).toBe(false);
        expect(invalidId["code"]).toBe("INVALID_IDENTIFIER");
      }

      const emptyCols = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "mcp_empty_cols_fts",
            columns: [],
          },
        }),
      );
      expect(emptyCols["success"]).toBe(false);
      expect(emptyCols["code"]).toBe("VALIDATION_ERROR");

      const viewErr = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "mcp_view_fts",
            sourceTable: "reviews_view",
            columns: ["body"],
          },
        }),
      );
      expect(viewErr["success"]).toBe(false);
      expect(viewErr["code"]).toBe("VALIDATION_ERROR");

      const wrErr = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "mcp_wr_fts",
            sourceTable: "reviews_wr",
            columns: ["body"],
          },
        }),
      );
      expect(wrErr["success"]).toBe(false);
      expect(wrErr["code"]).toBe("VALIDATION_ERROR");

      const spatialErr = extractJsonRecord(
        await activeClient.callTool({
          name: "sqlite_fts_create",
          arguments: {
            tableName: "geometry_columns",
            columns: ["f_table_name"],
          },
        }),
      );
      expect(spatialErr["success"]).toBe(false);
      expect(spatialErr["code"]).toBe("SHADOW_TABLE_PROTECTED");
    });

    it("rejects non-plain JS objects via ValidationSchemas while allowing TypedArray prefix", async () => {
      const activeAdapter = getAdapter();
      const sentHandler = createTextSentimentTool(activeAdapter).handler;
      const ftsHandler = createFtsCreateTool(activeAdapter).handler;
      const ctx = { timestamp: new Date(), requestId: "part8-guard" };

      for (const nonPlain of [
        new Date(),
        /pattern/,
        new Uint8Array([1, 2]),
        new ArrayBuffer(4),
      ]) {
        const sRes = (await sentHandler(
          { text: "good", bad: nonPlain },
          ctx,
        )) as Record<string, unknown>;
        expect(sRes["success"]).toBe(false);
        expect(sRes["code"]).toBe("VALIDATION_ERROR");

        const fRes = (await ftsHandler(
          { tableName: "np_fts", columns: ["a"], extra: nonPlain },
          ctx,
        )) as Record<string, unknown>;
        expect(fRes["success"]).toBe(false);
        expect(fRes["code"]).toBe("VALIDATION_ERROR");
      }

      const typedPrefixDirectFail = (await ftsHandler(
        {
          tableName: "mcp_typed_prefix_fts",
          columns: ["title"],
          prefix: new Uint32Array([2, 3]),
        },
        ctx,
      )) as Record<string, unknown>;
      expect(typedPrefixDirectFail["success"]).toBe(false);
      expect(typedPrefixDirectFail["code"]).toBe("VALIDATION_ERROR");

      const typedPrefixOk = (await ftsHandler(
        {
          tableName: "mcp_typed_prefix_fts",
          columns: ["title"],
          prefix: new Uint32Array([2, 3]),
        },
        { ...ctx, isCodeMode: true },
      )) as Record<string, unknown>;
      expect(typedPrefixOk["success"]).toBe(true);
    });

    it("resolves dotted sourceTable in explicit schema even when shadowed by temp table", async () => {
      const activeClient = getClient();
      const activeAdapter = getAdapter();

      await activeAdapter.executeWriteQuery(
        `CREATE TABLE "dot.src" (id INTEGER PRIMARY KEY, "dot.col" TEXT)`,
      );
      await activeAdapter.executeWriteQuery(
        `INSERT INTO "dot.src" ("dot.col") VALUES ('main dotted source row')`,
      );
      await activeAdapter.executeWriteQuery(
        `CREATE TEMP TABLE "dot.src" (id INTEGER PRIMARY KEY, "dot.col" TEXT)`,
      );
      await activeAdapter.executeWriteQuery(
        `INSERT INTO temp."dot.src" ("dot.col") VALUES ('temp dotted source row')`,
      );

      try {
        const created = extractJsonRecord(
          await activeClient.callTool({
            name: "sqlite_fts_create",
            arguments: {
              schema: "main",
              tableName: "dot_shadowed_main_fts",
              sourceTable: "dot.src",
              columns: ["dot.col"],
              createTriggers: true,
            },
          }),
        );
        expect(created["success"]).toBe(true);
        expect(created["tableName"]).toBe("dot_shadowed_main_fts");

        const indexed = await activeAdapter.executeReadQuery(
          `SELECT "dot.col" FROM main.dot_shadowed_main_fts WHERE dot_shadowed_main_fts MATCH 'main'`,
        );
        expect(indexed.rows?.length).toBe(1);

        const crossSchemaErr = extractJsonRecord(
          await activeClient.callTool({
            name: "sqlite_fts_create",
            arguments: {
              schema: "main",
              tableName: "dot_cross_schema_fts",
              sourceTable: "temp.dot.src",
              columns: ["dot.col"],
            },
          }),
        );
        expect(crossSchemaErr["success"]).toBe(false);
        expect(crossSchemaErr["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await activeAdapter.executeWriteQuery(`DROP TABLE IF EXISTS temp."dot.src"`);
        await activeAdapter.executeWriteQuery(
          `DROP TABLE IF EXISTS main.dot_shadowed_main_fts`,
        );
        await activeAdapter.executeWriteQuery(`DROP TABLE IF EXISTS main."dot.src"`);
      }
    });
  });
});
