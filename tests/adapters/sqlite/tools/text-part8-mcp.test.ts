/**
 * MCP Protocol & Dual-Schema Tests for Text Part 8 (`sqlite_text_sentiment`, `sqlite_fts_create`)
 *
 * Tests `tools/list` JSON Schema hygiene, strict unknown-key rejection,
 * zero default clobbering across aliases, `<`/`>` filter predicates,
 * explicit `schema` validation, SpatiaLite/view/`WITHOUT ROWID` guards,
 * and non-plain JS object guards over `McpServer` + `Client` + `InMemoryTransport`.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  SqliteAdapter,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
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

async function callParityToolJson(
  targetClient: Client | undefined,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  raw: Awaited<ReturnType<Client["callTool"]>>;
  data: Record<string, unknown>;
}> {
  if (targetClient === undefined) {
    throw new Error("Parity MCP client not initialized");
  }
  const raw = await targetClient.callTool({ name, arguments: args });
  return { raw, data: extractJsonRecord(raw) };
}

describe.each(["native", "wasm"] as const)(
  "Text Part 8 Native + WASM Parity & Input Hygiene [%s]",
  (backend) => {
    let parityAdapter: SqliteAdapterType | undefined;
    let parityServer: McpServer | undefined;
    let parityClient: Client | undefined;
    let tmpDir: string | undefined;

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `db-mcp-part8-${backend}-`));
      const dbPath = path.join(tmpDir, "part8-parity.db");

      const seedNative = new NativeSqliteAdapter();
      await seedNative.connect({ type: "sqlite", filePath: dbPath });
      try {
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_reviews (
            id INTEGER PRIMARY KEY,
            body TEXT,
            big_id INTEGER,
            raw_blob BLOB
          )
        `);
        await seedNative.executeWriteQuery(`
          INSERT INTO parity_reviews (id, body, big_id, raw_blob) VALUES
            (1, 'Amazing fast service', 9007199254740993, X'616d617a696e67'),
            (2, 'Terrible slow bug', -9007199254740993, NULL),
            (3, NULL, 10, NULL)
        `);
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_wr (
            k TEXT PRIMARY KEY,
            v TEXT
          ) WITHOUT ROWID
        `);
        await seedNative.executeWriteQuery(
          "INSERT INTO parity_wr (k, v) VALUES ('k1', 'Excellent brilliant result')",
        );
        await seedNative.executeWriteQuery(`
          CREATE VIEW parity_view AS
          SELECT 'Great view output' AS msg
        `);
        await seedNative.executeWriteQuery(`
          CREATE TABLE "dot.reviews" (
            id INTEGER PRIMARY KEY,
            "my.msg" TEXT
          )
        `);
        await seedNative.executeWriteQuery(
          `INSERT INTO "dot.reviews" (id, "my.msg") VALUES (1, 'Awesome dotted review')`,
        );
      } finally {
        await seedNative.disconnect();
      }

      parityAdapter =
        backend === "native"
          ? asSqliteAdapter(new NativeSqliteAdapter())
          : new SqliteAdapter();
      await parityAdapter.connect({ type: "sqlite", filePath: dbPath });

      parityServer = new McpServer({
        name: `db-mcp-part8-parity-${backend}`,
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
        name: `part8-parity-client-${backend}`,
        version: "1.0.0",
      });
      await parityClient.connect(clientTransport);
    });

    afterEach(() => {
      clearToolScopes();
    });

    afterAll(async () => {
      clearToolScopes();
      if (parityClient !== undefined) await parityClient.close();
      if (parityServer !== undefined) await parityServer.close();
      if (parityAdapter !== undefined) await parityAdapter.disconnect();
      if (tmpDir !== undefined) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("executes sqlite_text_sentiment identically across Native and WASM over MCP", async () => {
      const standalone = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          text: "Wonderful design but slow setup",
          returnWords: true,
        },
      );
      expect(standalone.raw.isError).not.toBe(true);
      expect(standalone.data["success"]).toBe(true);
      expect(standalone.data["sentiment"]).toBe("neutral");
      expect(standalone.data["matchedPositive"]).toEqual(["wonderful"]);
      expect(standalone.data["matchedNegative"]).toEqual(["slow"]);

      const blobRes = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          table: "parity_reviews",
          column: "raw_blob",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          returnWords: true,
        },
      );
      expect(blobRes.data["success"]).toBe(true);
      const blobRows = blobRes.data["results"] as Array<Record<string, unknown>>;
      expect(blobRows[0]?.["sentiment"]).toBe("positive");
      expect(blobRows[0]?.["matchedPositive"]).toEqual(["amazing"]);

      const kvCondRes = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          table: "parity_reviews",
          column: "body",
          conditions: { id: 2 },
          returnWords: true,
        },
      );
      expect(kvCondRes.data["success"]).toBe(true);
      expect(kvCondRes.data["rowCount"]).toBe(1);
      const kvRows = kvCondRes.data["results"] as Array<Record<string, unknown>>;
      expect(kvRows[0]?.["sentiment"]).toBe("negative");

      const wrRes = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          table: "parity_wr",
          column: "v",
          returnWords: true,
        },
      );
      expect(wrRes.data["success"]).toBe(true);
      const wrRows = wrRes.data["results"] as Array<Record<string, unknown>>;
      expect(wrRows[0]?.["rowid"]).toBe("k1");
      expect(wrRows[0]?.["sentiment"]).toBe("positive");

      const viewRes = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          table: "parity_view",
          column: "msg",
        },
      );
      expect(viewRes.data["success"]).toBe(true);
      const viewRows = viewRes.data["results"] as Array<Record<string, unknown>>;
      expect(viewRows[0]?.["rowid"]).toBe(0);
      expect(viewRows[0]?.["sentiment"]).toBe("positive");

      const dottedColOnly = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          column: "main.dot.reviews.my.msg",
          returnWords: true,
        },
      );
      expect(dottedColOnly.data["success"]).toBe(true);
      expect(dottedColOnly.data["rowCount"]).toBe(1);

      const errChecks: Array<[Record<string, unknown>, string]> = [
        [
          { schema: "missing_db", table: "parity_reviews", column: "body" },
          "DATABASE_NOT_FOUND",
        ],
        [
          { table: "missing_tbl", column: "body" },
          "TABLE_NOT_FOUND",
        ],
        [
          { table: "parity_reviews", column: "missing_col" },
          "COLUMN_NOT_FOUND",
        ],
        [
          { schema: "   ", table: "parity_reviews", column: "body" },
          "INVALID_IDENTIFIER",
        ],
        [
          {
            table: "parity_reviews",
            column: "body",
            whereClause: "1=1; DROP TABLE parity_reviews",
          },
          "UNSAFE_WHERE_CLAUSE",
        ],
        [
          { text: "great", table: "parity_reviews", column: "body" },
          "VALIDATION_ERROR",
        ],
      ];
      for (const [args, expectedCode] of errChecks) {
        const errRes = await callParityToolJson(
          parityClient,
          "sqlite_text_sentiment",
          args,
        );
        expect(errRes.raw.isError).not.toBe(true);
        expect(errRes.data["success"]).toBe(false);
        expect(errRes.data["code"]).toBe(expectedCode);
        expect(typeof errRes.data["recoverable"]).toBe("boolean");
      }
    });

    it("handles sqlite_fts_create Native temp-schema trigger sync and WASM graceful fallback", async () => {
      if (parityClient === undefined || parityAdapter === undefined) {
        throw new Error("Parity harness not initialized");
      }
      const listed = await parityClient.listTools();
      const hasFtsCreate = listed.tools.some(
        (t) => t.name === "sqlite_fts_create",
      );

      if (backend === "native") {
        expect(hasFtsCreate).toBe(true);
        await parityAdapter.executeWriteQuery(
          `CREATE TEMP TABLE temp_src (id INTEGER PRIMARY KEY, title TEXT, body TEXT)`,
        );
        await parityAdapter.executeWriteQuery(
          `INSERT INTO temp_src (title, body) VALUES ('Initial Row', 'Baseline indexed content')`,
        );

        const created = await callParityToolJson(
          parityClient,
          "sqlite_fts_create",
          {
            schema: "temp",
            tableName: "temp_parity_fts",
            sourceTable: "temp_src",
            columns: ["title", "body"],
            createTriggers: true,
          },
        );
        expect(created.raw.isError).not.toBe(true);
        expect(created.data["success"]).toBe(true);
        expect(created.data["triggersCreated"]).toEqual([
          "temp.temp_parity_fts_ai",
          "temp.temp_parity_fts_ad",
          "temp.temp_parity_fts_au",
        ]);

        await parityAdapter.executeWriteQuery(
          `INSERT INTO temp_src (title, body) VALUES ('Live Sync', 'Synced via temp trigger')`,
        );
        const inserted = await parityAdapter.executeReadQuery(
          `SELECT COUNT(*) AS cnt FROM temp.temp_parity_fts WHERE temp_parity_fts MATCH 'Synced'`,
        );
        expect(inserted.rows?.[0]?.["cnt"]).toBe(1);

        await parityAdapter.executeWriteQuery(
          `UPDATE temp_src SET body = 'Updated temp content' WHERE title = 'Live Sync'`,
        );
        const updated = await parityAdapter.executeReadQuery(
          `SELECT COUNT(*) AS cnt FROM temp.temp_parity_fts WHERE temp_parity_fts MATCH 'Updated'`,
        );
        expect(updated.rows?.[0]?.["cnt"]).toBe(1);

        await parityAdapter.executeWriteQuery(
          `DELETE FROM temp_src WHERE title = 'Live Sync'`,
        );
        const deleted = await parityAdapter.executeReadQuery(
          `SELECT COUNT(*) AS cnt FROM temp.temp_parity_fts WHERE temp_parity_fts MATCH 'Updated'`,
        );
        expect(deleted.rows?.[0]?.["cnt"]).toBe(0);

        const trigram = await callParityToolJson(
          parityClient,
          "sqlite_fts_create",
          {
            schema: "temp",
            tableName: "temp_trigram_fts",
            columns: "body",
            tokenizer: "trigram",
            detail: "none",
            columnsize: 0,
          },
        );
        expect(trigram.data["success"]).toBe(true);
      } else {
        expect(hasFtsCreate).toBe(false);

        const wasmFtsTool = createFtsCreateTool(parityAdapter);
        const directCtx = { timestamp: new Date(), requestId: "wasm-fts-check" };

        const invalidFirst = (await wasmFtsTool.handler(
          null,
          directCtx,
        )) as Record<string, unknown>;
        expect(invalidFirst["success"]).toBe(false);
        expect(invalidFirst["code"]).toBe("VALIDATION_ERROR");

        const unavailable = (await wasmFtsTool.handler(
          {
            schema: "temp",
            tableName: "wasm_no_fts",
            columns: ["title"],
          },
          directCtx,
        )) as Record<string, unknown>;
        expect(unavailable["success"]).toBe(false);
        expect(unavailable["code"]).toBe("EXTENSION_MISSING");
        expect(
          isRecord(unavailable["details"]) &&
            unavailable["details"]["wasmLimitation"],
        ).toBe(true);
      }
    });

    it("rejects dirty registration inputs, raw null/undefined, non-plain prototypes, Symbol keys, cycles, and blank canonical overrides without symbol leaks", async () => {
      const regDirty = await callParityToolJson(
        parityClient,
        "sqlite_text_sentiment",
        {
          table: "parity_reviews",
          column: "body",
          conditions: [new Date()],
        },
      );
      expect(regDirty.raw.isError).toBe(true);
      expect(regDirty.data["code"]).toBe("VALIDATION_ERROR");
      expect(String(regDirty.data["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );

      if (parityAdapter === undefined) {
        throw new Error("Parity adapter not initialized");
      }
      const sentimentDef = createTextSentimentTool(parityAdapter);
      const ftsCreateDef = createFtsCreateTool(parityAdapter);
      const ctx = {
        timestamp: new Date(),
        requestId: `part8-hygiene-${backend}`,
      };
      const cyclic: Record<string, unknown> = {
        table: "parity_reviews",
        column: "body",
        tableName: "cyclic_fts",
        columns: ["body"],
      };
      cyclic["conditions"] = cyclic;

      const dirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        /pattern/,
        new Error("err"),
        new URL("https://example.com"),
        new Map([["table", "parity_reviews"]]),
        new Set(["parity_reviews"]),
        ["parity_reviews", "body"],
        {
          table: "parity_reviews",
          column: "body",
          tableName: "u8_fts",
          columns: ["body"],
          conditions: new Uint8Array([1, 2]),
          prefix: new Uint8Array([2]),
        },
        {
          table: "parity_reviews",
          column: "body",
          tableName: "sym_fts",
          columns: ["body"],
          [Symbol("sym")]: 1,
        },
        Object.defineProperty(
          {
            table: "parity_reviews",
            column: "body",
            tableName: "proto_fts",
            columns: ["body"],
          },
          "__proto__",
          { value: { admin: true }, enumerable: true, configurable: true },
        ),
        cyclic,
        {
          table: "",
          tableName: "parity_reviews",
          column: "body",
          columns: ["body"],
          unknownExtra: null,
        },
        {
          table: "parity_reviews",
          column: "   ",
          col: "body",
          tableName: "   ",
          ftsTable: "valid_fts",
          columns: ["body"],
        },
      ];

      for (const [label, handler] of [
        ["sqlite_text_sentiment", sentimentDef.handler],
        ["sqlite_fts_create", ftsCreateDef.handler],
      ] as const) {
        for (const payload of dirtyPayloads) {
          const rawRes = await handler(payload, ctx);
          expect(isRecord(rawRes), `${label} (${backend})`).toBe(true);
          if (!isRecord(rawRes)) continue;
          expect(rawRes["success"], `${label} (${backend})`).toBe(false);
          expect(rawRes["code"], `${label} (${backend})`).toBe(
            "VALIDATION_ERROR",
          );
          expect(typeof rawRes["recoverable"], `${label} (${backend})`).toBe(
            "boolean",
          );
          expect(String(rawRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    });
  },
);
