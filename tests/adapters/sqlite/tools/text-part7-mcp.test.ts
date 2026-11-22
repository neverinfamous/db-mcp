/**
 * End-to-End MCP Protocol Tests for `sqlite_advanced_search` and `sqlite_hybrid_search`
 *
 * Tests `tools/list` JSON Schema hygiene, strict unknown-key rejection,
 * documented aliases (without default clobbering), `<`/`>` WHERE filters,
 * boundary/error paths, malformed FTS5 syntax, non-plain-object guards,
 * and explicit `schema` resolution over `McpServer` + `Client` + `InMemoryTransport`.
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
import { createAdvancedSearchTool } from "../../../../src/adapters/sqlite/tools/text/advanced-search.js";
import { createHybridSearchTool } from "../../../../src/adapters/sqlite/tools/text/hybrid-search.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

let adapter: TestAdapter;
let mcpServer: McpServer;
let client: Client;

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
  throw new Error("Expected JSON object in MCP tool response");
}

async function callToolJson(
  name: string,
  args: Record<string, unknown>,
): Promise<{
  raw: Awaited<ReturnType<Client["callTool"]>>;
  data: Record<string, unknown>;
}> {
  const raw = await client.callTool({ name, arguments: args });
  return { raw, data: extractJsonRecord(raw) };
}

function getRecordsArray(
  data: Record<string, unknown>,
  key: string,
): Record<string, unknown>[] {
  const arr = data[key];
  if (!Array.isArray(arr)) {
    throw new Error(`Expected array at '${key}' in: ${JSON.stringify(data)}`);
  }
  return arr.filter(isRecord);
}

describe("Text Part 7 MCP End-to-End Tests (advanced_search & hybrid_search)", () => {
  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_adv_products (
        id INTEGER PRIMARY KEY,
        name TEXT,
        price REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_adv_products (id, name, price) VALUES
        (1, 'Laptop Pro 15', 1499.0),
        (2, 'Wireless Mouse', 49.0),
        (3, NULL, 19.0),
        (4, '${"Notebook ".repeat(14)}Ultra', 899.0),
        (5, 'Stephen Keyboard', 129.0)
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_hyb_docs (
        id INTEGER PRIMARY KEY,
        title TEXT,
        body TEXT,
        score REAL,
        embedding TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_hyb_docs (id, title, body, score, embedding) VALUES
        (1, 'SQLite FTS5 Guide', 'Full text search and vector similarity in SQLite', 9.5, '[1.0, 0.0, 0.0, 0.0]'),
        (2, 'Vector Embeddings', 'Semantic similarity search using cosine distance', 8.2, '[0.8, 0.6, 0.0, 0.0]'),
        (3, 'Database Indexing', 'B-tree index design and query optimization', 5.1, '[0.0, 1.0, 0.0, 0.0]'),
        (4, 'Hybrid Ranking', 'Reciprocal Rank Fusion combines SQLite rankings', 7.4, '[0.0, 0.0, 1.0, 0.0]')
    `);

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE mcp_hyb_docs_fts USING fts5(
        title,
        body,
        content='mcp_hyb_docs',
        content_rowid='id'
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_hyb_docs_fts(mcp_hyb_docs_fts) VALUES ('rebuild')
    `);

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE mcp_hyb_none_fts USING fts5(title, detail=none)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_hyb_none_fts (rowid, title) VALUES (1, 'SQLite query engine')
    `);

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_adv (
        id INTEGER PRIMARY KEY,
        label TEXT,
        vec TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO temp_adv (id, label, vec) VALUES (1, 'Laptop Temp', '[1.0, 0.0, 0.0, 0.0]')
    `);

    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE temp.temp_adv_fts USING fts5(
        label,
        content='temp_adv',
        content_rowid='id'
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO temp.temp_adv_fts(temp_adv_fts) VALUES ('rebuild')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.mcp_hyb" (id INTEGER PRIMARY KEY, "my.vec" TEXT)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO "dot.mcp_hyb" (id, "my.vec") VALUES (1, '[1.0, 0.0, 0.0, 0.0]')
    `);

    mcpServer = new McpServer({
      name: "db-mcp-test-text-part7",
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
    await mcpServer.connect(serverTransport);

    client = new Client({
      name: "db-mcp-test-client-part7",
      version: "1.0.0",
    });
    await client.connect(clientTransport);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
    if (client !== undefined) await client.close();
    if (mcpServer !== undefined) await mcpServer.close();
    if (adapter !== undefined) await adapter.disconnect();
  });

  it("exports complete strict tools/list schemas without required or defaults", async () => {
    const listed = await client.listTools();
    const expectedCounts: Record<string, number> = {
      sqlite_advanced_search: 30,
      sqlite_hybrid_search: 40,
    };

    for (const [toolName, minProps] of Object.entries(expectedCounts)) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      if (!tool) continue;

      const schema = tool.inputSchema;
      expect(schema.type).toBe("object");
      expect(schema.additionalProperties).toBe(false);
      expect(schema.required).toBeUndefined();

      const props = schema.properties;
      expect(isRecord(props)).toBe(true);
      if (!isRecord(props)) continue;

      const entries = Object.entries(props);
      expect(entries.length).toBeGreaterThan(minProps);
      for (const [propName, propDef] of entries) {
        expect(isRecord(propDef), `${toolName}.${propName}`).toBe(true);
        if (!isRecord(propDef)) continue;
        expect(
          typeof propDef["description"],
          `${toolName}.${propName} missing description`,
        ).toBe("string");
        expect(
          String(propDef["description"]).trim().length,
          `${toolName}.${propName} empty description`,
        ).toBeGreaterThan(0);
        expect(
          propDef["default"],
          `${toolName}.${propName} must not emit default on registration schema`,
        ).toBeUndefined();
      }
    }
  });

  it("supports sqlite_advanced_search techniques, thresholds, facets, pagination, NULLs, and truncation", async () => {
    const { data: combined } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "laptob",
      techniques: ["exact", "fuzzy", "phonetic"],
      fuzzyThreshold: 0.4,
      includeFacets: true,
      limit: 5,
      offset: 0,
    });
    expect(combined["success"]).toBe(true);
    expect(combined["matchCount"]).toBe(1);
    const matches = getRecordsArray(combined, "matches");
    expect(matches[0]?.["rowid"]).toBe(1);
    expect(matches[0]?.["bestType"]).toBe("fuzzy");
    expect(combined["facets"]).toEqual({ exact: 0, fuzzy: 1, phonetic: 1 });

    // Individual phonetic-only match
    const { data: phoneticOnly } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "Steven",
      techniques: ["phonetic"],
    });
    expect(phoneticOnly["success"]).toBe(true);
    expect(phoneticOnly["matchCount"]).toBe(1);
    expect(getRecordsArray(phoneticOnly, "matches")[0]?.["rowid"]).toBe(5);

    // Lenient fuzzyThreshold: 0 returns matches, strict 0.8 filters them out
    const { data: zeroThresh } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "Laptop",
      techniques: ["fuzzy"],
      fuzzyThreshold: 0,
      limit: 2,
      offset: 1,
    });
    expect(zeroThresh["success"]).toBe(true);
    expect(Number(zeroThresh["matchCount"])).toBeGreaterThanOrEqual(2);
    expect(getRecordsArray(zeroThresh, "matches")).toHaveLength(2);

    // Long text truncation + NULL column exclusion
    const { data: truncated } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "Notebook",
      techniques: ["exact"],
    });
    expect(truncated["success"]).toBe(true);
    expect(truncated["matchCount"]).toBe(1);
    const truncText = String(getRecordsArray(truncated, "matches")[0]?.["text"]);
    expect(truncText.length).toBeLessThanOrEqual(103);
    expect(truncText.endsWith("...")).toBe(true);

    // Whitespace searchTerm returns 0 matches cleanly
    const { data: emptyTerm } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "   ",
      includeFacets: true,
    });
    expect(emptyTerm["success"]).toBe(true);
    expect(emptyTerm["matchCount"]).toBe(0);
    expect(emptyTerm["facets"]).toEqual({ exact: 0, fuzzy: 0, phonetic: 0 });
  });

  it("preserves documented aliases without default clobbering over MCP", async () => {
    const { data: advAlias } = await callToolJson("sqlite_advanced_search", {
      table_name: "mcp_adv_products",
      column_name: "name",
      search_term: "Wireless",
      technique: "exact",
      fuzzy_threshold: 0.9,
      include_facets: true,
      max_results: 1,
      skip: 0,
      where_clause: "price > 20 AND price < 100",
    });
    expect(advAlias["success"]).toBe(true);
    expect(advAlias["techniques"]).toEqual(["exact"]);
    expect(advAlias["matchCount"]).toBe(1);
    expect(advAlias["facets"]).toEqual({ exact: 1 });

    const { data: hybAlias } = await callToolJson("sqlite_hybrid_search", {
      tableName: "mcp_hyb_docs",
      q: "SQLite",
      fts_index: "mcp_hyb_docs_fts",
      vector: "embedding",
      embedding: [1.0, 0.0, 0.0, 0.0],
      distance_metric: "cos",
      k: 10,
      text_weight: 0.4,
      embedding_weight: 0.6,
      top_k: 2,
      skip: 0,
      where: "score > 6 AND score < 10",
    });
    expect(hybAlias["success"]).toBe(true);
    expect(getRecordsArray(hybAlias, "results").length).toBeLessThanOrEqual(2);
    expect(getRecordsArray(hybAlias, "results")[0]?.["rowid"]).toBe(1);
  });

  it("supports < and > filters in whereClause and conditions on both tools", async () => {
    const { data: advCond } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "Pro",
      conditions: [
        { column: "price", operator: ">", value: 500 },
        { column: "price", operator: "<", value: 2000 },
      ],
    });
    expect(advCond["success"]).toBe(true);
    expect(advCond["matchCount"]).toBe(1);

    const { data: hybCond } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      query: "SQLite",
      conditions: [
        { column: "score", operator: ">", value: 7.0 },
        { column: "score", operator: "<", value: 9.0 },
      ],
    });
    expect(hybCond["success"]).toBe(true);
    expect(hybCond["matchCount"]).toBe(1);
    expect(getRecordsArray(hybCond, "results")[0]?.["rowid"]).toBe(4);

    // Invalid column in whereClause on empty search still returns COLUMN_NOT_FOUND
    const { data: advBadWhere } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      column: "name",
      searchTerm: "",
      whereClause: "nonexistent_col > 1",
    });
    expect(advBadWhere["success"]).toBe(false);
    expect(advBadWhere["code"]).toBe("COLUMN_NOT_FOUND");

    const { data: hybBadWhere } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      query: "zzzz_unmatched_token",
      whereClause: "nonexistent_col < 10",
    });
    expect(hybBadWhere["success"]).toBe(false);
    expect(hybBadWhere["code"]).toBe("COLUMN_NOT_FOUND");
  });

  it("supports sqlite_hybrid_search metrics, inferred/explicit FTS, weights, and error paths", async () => {
    for (const metric of ["cosine", "euclidean", "dot"] as const) {
      const { data } = await callToolJson("sqlite_hybrid_search", {
        table: "mcp_hyb_docs",
        query: "SQLite",
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0, 0.0],
        metric,
        limit: 3,
      });
      expect(data["success"]).toBe(true);
      expect(getRecordsArray(data, "results")[0]?.["rowid"]).toBe(1);
    }

    // ftsWeight: 0 / vectorWeight: 0
    const { data: vecOnlyWeight } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      vectorColumn: "embedding",
      queryVector: [0.0, 1.0, 0.0, 0.0],
      ftsWeight: 0,
      vectorWeight: 1,
    });
    expect(vecOnlyWeight["success"]).toBe(true);
    expect(getRecordsArray(vecOnlyWeight, "results")[0]?.["rowid"]).toBe(3);

    // Zero-norm vector with cosine -> VALIDATION_ERROR; with euclidean -> finite
    const { data: zeroCosine } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      vectorColumn: "embedding",
      queryVector: [0, 0, 0, 0],
      metric: "cosine",
    });
    expect(zeroCosine["success"]).toBe(false);
    expect(zeroCosine["code"]).toBe("VALIDATION_ERROR");

    const { data: zeroEuclidean } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      vectorColumn: "embedding",
      queryVector: [0, 0, 0, 0],
      metric: "euclidean",
    });
    expect(zeroEuclidean["success"]).toBe(true);

    // Dimension mismatch (4 expected on mcp_hyb_docs vs 2 provided)
    const { data: dimMismatch } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      vectorColumn: "embedding",
      queryVector: [1.0, 0.0],
    });
    expect(dimMismatch["success"]).toBe(false);
    expect(dimMismatch["code"]).toBe("DIMENSION_MISMATCH");

    // Non-FTS ftsTable & nonexistent ftsTable
    const { data: nonFts } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      ftsTable: "mcp_adv_products",
      query: "SQLite",
    });
    expect(nonFts["success"]).toBe(false);
    expect(nonFts["code"]).toBe("VALIDATION_ERROR");

    const { data: missingFts } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      ftsTable: "missing_fts_tbl",
      query: "SQLite",
    });
    expect(missingFts["success"]).toBe(false);
    expect(missingFts["code"]).toBe("TABLE_NOT_FOUND");

    // Malformed / unsupported FTS5 queries never leak raw SQLite exception
    const { data: detailNonePhrase } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_none_fts",
      ftsTable: "mcp_hyb_none_fts",
      query: '"SQLite query"',
    });
    expect(detailNonePhrase["success"]).toBe(false);
    expect(detailNonePhrase["code"]).toBe("FTS_UNSUPPORTED_QUERY");

    // Sanitized malformed queries never crash or leak raw SQLite FTS5 errors
    const { data: unclosedQuote } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      ftsTable: "mcp_hyb_docs_fts",
      query: '"SQLite',
    });
    expect(unclosedQuote["success"]).toBe(true);

    const { data: bareAnd } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      ftsTable: "mcp_hyb_docs_fts",
      query: "AND",
    });
    expect(bareAnd["success"]).toBe(true);

    // Zero or negative weights and empty vector -> VALIDATION_ERROR
    const { data: bothZeroWeights } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      query: "SQLite",
      vectorColumn: "embedding",
      queryVector: [1.0, 0.0, 0.0, 0.0],
      ftsWeight: 0,
      vectorWeight: 0,
    });
    expect(bothZeroWeights["success"]).toBe(false);
    expect(bothZeroWeights["code"]).toBe("VALIDATION_ERROR");

    const { raw: negWeightRaw, data: negWeight } = await callToolJson(
      "sqlite_hybrid_search",
      {
        table: "mcp_hyb_docs",
        query: "SQLite",
        ftsWeight: -0.5,
      },
    );
    expect(negWeightRaw.isError).not.toBe(true);
    expect(negWeight["success"]).toBe(false);
    expect(negWeight["code"]).toBe("VALIDATION_ERROR");
    expect(typeof negWeight["recoverable"]).toBe("boolean");

    const { raw: emptyVecRaw, data: emptyVec } = await callToolJson(
      "sqlite_hybrid_search",
      {
        table: "mcp_hyb_docs",
        vectorColumn: "embedding",
        queryVector: [],
      },
    );
    expect(emptyVecRaw.isError).not.toBe(true);
    expect(emptyVec["success"]).toBe(false);
    expect(emptyVec["code"]).toBe("VALIDATION_ERROR");
    expect(typeof emptyVec["recoverable"]).toBe("boolean");

    const { raw: invalidTechRaw, data: invalidTech } = await callToolJson(
      "sqlite_advanced_search",
      {
        table: "mcp_adv_products",
        column: "name",
        searchTerm: "Laptop",
        techniques: ["like"],
      },
    );
    expect(invalidTechRaw.isError).not.toBe(true);
    expect(invalidTech["success"]).toBe(false);
    expect(invalidTech["code"]).toBe("VALIDATION_ERROR");
    expect(typeof invalidTech["recoverable"]).toBe("boolean");

    const { raw: badThresholdRaw, data: badThreshold } = await callToolJson(
      "sqlite_advanced_search",
      {
        table: "mcp_adv_products",
        column: "name",
        searchTerm: "Laptop",
        fuzzyThreshold: 1.5,
      },
    );
    expect(badThresholdRaw.isError).not.toBe(true);
    expect(badThreshold["success"]).toBe(false);
    expect(badThreshold["code"]).toBe("VALIDATION_ERROR");
    expect(typeof badThreshold["recoverable"]).toBe("boolean");

    for (const advBoundaryArgs of [
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", limit: 0 },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", limit: 1001 },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", offset: -1 },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", techniques: [] },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", conditions: [] },
      {
        table: "mcp_adv_products",
        column: "name",
        searchTerm: "Laptop",
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
    ]) {
      const { raw: advRaw, data: advBoundary } = await callToolJson(
        "sqlite_advanced_search",
        advBoundaryArgs,
      );
      expect(advRaw.isError).not.toBe(true);
      expect(advBoundary["success"]).toBe(false);
      expect(advBoundary["code"]).toBe("VALIDATION_ERROR");
      expect(typeof advBoundary["recoverable"]).toBe("boolean");
    }
  });

  it("enforces explicit schema resolution, strict unknown-key rejection, and boundary validations", async () => {
    // Explicit 'temp' schema success
    const { data: tempAdv } = await callToolJson("sqlite_advanced_search", {
      table: "temp_adv",
      schema: "temp",
      column: "label",
      searchTerm: "Laptop",
    });
    expect(tempAdv["success"]).toBe(true);
    expect(tempAdv["matchCount"]).toBe(1);

    const { data: tempHyb } = await callToolJson("sqlite_hybrid_search", {
      table: "temp_adv",
      schema: "temp",
      query: "Laptop",
      vectorColumn: "vec",
      queryVector: [1.0, 0.0, 0.0, 0.0],
    });
    expect(tempHyb["success"]).toBe(true);
    expect(tempHyb["matchCount"]).toBe(1);

    // Cross-schema TABLE_NOT_FOUND (main-only table queried with schema: 'temp')
    const { data: advCrossMissing } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      schema: "temp",
      column: "name",
      searchTerm: "Laptop",
    });
    expect(advCrossMissing["success"]).toBe(false);
    expect(advCrossMissing["code"]).toBe("TABLE_NOT_FOUND");

    const { data: hybCrossMissing } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      schema: "temp",
      query: "SQLite",
    });
    expect(hybCrossMissing["success"]).toBe(false);
    expect(hybCrossMissing["code"]).toBe("TABLE_NOT_FOUND");

    // DATABASE_NOT_FOUND on unknown attached schema (never falls back to table.column)
    const { data: advDbMissing } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      schema: "nonexistent_db",
      column: "name",
      searchTerm: "Laptop",
    });
    expect(advDbMissing["success"]).toBe(false);
    expect(advDbMissing["code"]).toBe("DATABASE_NOT_FOUND");

    const { data: hybDbMissing } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      database: "nonexistent_db",
      query: "SQLite",
    });
    expect(hybDbMissing["success"]).toBe(false);
    expect(hybDbMissing["code"]).toBe("DATABASE_NOT_FOUND");

    // INVALID_IDENTIFIER on blank/dotted schema
    const { data: advBlankSchema } = await callToolJson("sqlite_advanced_search", {
      table: "mcp_adv_products",
      schema: "   ",
      column: "name",
      searchTerm: "Laptop",
    });
    expect(advBlankSchema["success"]).toBe(false);
    expect(advBlankSchema["code"]).toBe("INVALID_IDENTIFIER");

    const { data: hybDottedSchema } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      schema: "main.sub",
      query: "SQLite",
    });
    expect(hybDottedSchema["success"]).toBe(false);
    expect(hybDottedSchema["code"]).toBe("INVALID_IDENTIFIER");

    // Strict unknown key rejection & out-of-range numeric validation
    const { raw: advUnknownRaw, data: advUnknown } = await callToolJson(
      "sqlite_advanced_search",
      {
        table: "mcp_adv_products",
        column: "name",
        searchTerm: "Laptop",
        unexpectedFlag: true,
      },
    );
    expect(advUnknownRaw.isError).toBe(true);
    expect(advUnknown["success"]).toBe(false);
    expect(advUnknown["code"]).toBe("VALIDATION_ERROR");

    const { raw: hybBadKRaw, data: hybBadK } = await callToolJson(
      "sqlite_hybrid_search",
      {
        table: "mcp_hyb_docs",
        query: "SQLite",
        rrfK: 0,
      },
    );
    expect(hybBadKRaw.isError).not.toBe(true);
    expect(hybBadK["success"]).toBe(false);
    expect(hybBadK["code"]).toBe("VALIDATION_ERROR");
    expect(typeof hybBadK["recoverable"]).toBe("boolean");

    for (const hybBoundaryArgs of [
      { table: "mcp_hyb_docs", query: "SQLite", limit: 0 },
      { table: "mcp_hyb_docs", query: "SQLite", offset: -1 },
      { table: "mcp_hyb_docs", query: "SQLite", conditions: [] },
      {
        table: "mcp_hyb_docs",
        query: "SQLite",
        conditions: [{ column: "id", operator: "INVALID", value: 1 }],
      },
    ]) {
      const { raw: hybRaw, data: hybBoundary } = await callToolJson(
        "sqlite_hybrid_search",
        hybBoundaryArgs,
      );
      expect(hybRaw.isError).not.toBe(true);
      expect(hybBoundary["success"]).toBe(false);
      expect(hybBoundary["code"]).toBe("VALIDATION_ERROR");
      expect(typeof hybBoundary["recoverable"]).toBe("boolean");
    }

    const { data: hybUnsafe } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      query: "SQLite",
      whereClause: "id = 1; DROP TABLE mcp_hyb_docs",
    });
    expect(hybUnsafe["success"]).toBe(false);
    expect(hybUnsafe["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    // Dotted main table + unqualified ftsTable should resolve without misinterpreting table prefix as schema
    const { data: hybDottedTable } = await callToolJson("sqlite_hybrid_search", {
      table: "dot.mcp_hyb",
      vectorColumn: "my.vec",
      ftsTable: "mcp_hyb_docs_fts",
      query: "SQLite",
      queryVector: [1.0, 0.0, 0.0, 0.0],
    });
    expect(hybDottedTable["success"]).toBe(true);
    expect(getRecordsArray(hybDottedTable, "results")[0]?.["rowid"]).toBe(1);
    expect(getRecordsArray(hybDottedTable, "results")[0]?.["ftsRank"]).toBe(1);

    // Shadow table as ftsTable -> SHADOW_TABLE_PROTECTED
    const { data: hybShadow } = await callToolJson("sqlite_hybrid_search", {
      table: "mcp_hyb_docs",
      ftsTable: "mcp_hyb_docs_fts_data",
      query: "SQLite",
    });
    expect(hybShadow["success"]).toBe(false);
    expect(hybShadow["code"]).toBe("SHADOW_TABLE_PROTECTED");
  });

  it("rejects Code Mode coercions at registration and gates Code Mode heuristics on Direct MCP", async () => {
    const advCoercions: Record<string, unknown>[] = [
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", fuzzyThreshold: "0.5" },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", includeFacets: "yes" },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", limit: "5" },
      { table: "mcp_adv_products", column: "name", searchTerm: "Laptop", techniques: "exact,fuzzy" },
    ];
    for (const args of advCoercions) {
      const { raw, data } = await callToolJson("sqlite_advanced_search", args);
      expect(raw.isError).toBe(true);
      expect(data["success"]).toBe(false);
      expect(data["code"]).toBe("VALIDATION_ERROR");
    }

    const hybCoercions: Record<string, unknown>[] = [
      { table: "mcp_hyb_docs", query: "SQLite", rrfK: "10" },
      { table: "mcp_hyb_docs", vectorColumn: "embedding", queryVector: "1,0,0,0" },
    ];
    for (const args of hybCoercions) {
      const { raw, data } = await callToolJson("sqlite_hybrid_search", args);
      expect(raw.isError).toBe(true);
      expect(data["success"]).toBe(false);
      expect(data["code"]).toBe("VALIDATION_ERROR");
    }

    // Code Mode heuristics are NOT active over Direct MCP
    const { raw: advSplitOmittedColRaw, data: advSplitOmittedCol } =
      await callToolJson("sqlite_advanced_search", {
        table: "mcp_adv_products.name",
        searchTerm: "Laptop",
      });
    expect(advSplitOmittedColRaw.isError).not.toBe(true);
    expect(advSplitOmittedCol["success"]).toBe(false);
    expect(advSplitOmittedCol["code"]).toBe("VALIDATION_ERROR");

    const { raw: advSplitRaw, data: advSplit } = await callToolJson(
      "sqlite_advanced_search",
      {
        table: "mcp_adv_products.name",
        column: "name",
        searchTerm: "Laptop",
      },
    );
    expect(advSplitRaw.isError).not.toBe(true);
    expect(advSplit["success"]).toBe(false);
    expect(advSplit["code"]).toBe("TABLE_NOT_FOUND");

    const { raw: advSwapRaw, data: advSwap } = await callToolJson(
      "sqlite_advanced_search",
      {
        schema: "mcp_adv_products",
        table: "main",
        column: "name",
        searchTerm: "Laptop",
      },
    );
    expect(advSwapRaw.isError).not.toBe(true);
    expect(advSwap["success"]).toBe(false);
    expect(advSwap["code"]).toBe("DATABASE_NOT_FOUND");

    const { raw: hybSplitRaw, data: hybSplit } = await callToolJson(
      "sqlite_hybrid_search",
      {
        table: "mcp_hyb_docs.embedding",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      },
    );
    expect(hybSplitRaw.isError).not.toBe(true);
    expect(hybSplit["success"]).toBe(false);
    expect(hybSplit["code"]).toBe("TABLE_NOT_FOUND");

    const { raw: hybSwapRaw, data: hybSwap } = await callToolJson(
      "sqlite_hybrid_search",
      {
        table: "mcp_hyb_docs",
        vectorColumn: "SQLite",
        query: "embedding",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      },
    );
    expect(hybSwapRaw.isError).not.toBe(true);
    expect(hybSwap["success"]).toBe(false);
    expect(hybSwap["code"]).toBe("COLUMN_NOT_FOUND");

    // Legitimate omitted-table dotted column targets resolve in Direct MCP
    const { raw: advOmittedRaw, data: advOmitted } = await callToolJson(
      "sqlite_advanced_search",
      {
        column: "mcp_adv_products.name",
        searchTerm: "Laptop",
      },
    );
    expect(advOmittedRaw.isError).not.toBe(true);
    expect(advOmitted["success"]).toBe(true);
    expect(advOmitted["matchCount"]).toBe(1);

    const { raw: hybOmittedRaw, data: hybOmitted } = await callToolJson(
      "sqlite_hybrid_search",
      {
        vectorColumn: "mcp_hyb_docs.embedding",
        ftsTable: "mcp_hyb_docs_fts",
        query: "SQLite",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      },
    );
    expect(hybOmittedRaw.isError).not.toBe(true);
    expect(hybOmitted["success"]).toBe(true);
    expect(getRecordsArray(hybOmitted, "results").length).toBeGreaterThan(0);
  });

  it("rejects non-plain JS objects except TypedArray queryVector slots on direct handler calls", async () => {
    const advTool = createAdvancedSearchTool(adapter);
    const hybTool = createHybridSearchTool(adapter);
    const ctx = { timestamp: new Date(), requestId: "part7-nonplain" };

    const advDate = await advTool.handler(
      {
        table: "mcp_adv_products",
        column: "name",
        searchTerm: "Laptop",
        conditions: [{ column: "name", operator: "=", value: new Date() }],
      },
      ctx,
    );
    expect((advDate as { success: boolean; code?: string }).success).toBe(false);
    expect((advDate as { success: boolean; code?: string }).code).toBe(
      "VALIDATION_ERROR",
    );

    const advRegex = await advTool.handler(
      { table: "mcp_adv_products", column: "name", searchTerm: /lap/i },
      ctx,
    );
    expect((advRegex as { success: boolean; code?: string }).success).toBe(false);
    expect((advRegex as { success: boolean; code?: string }).code).toBe(
      "VALIDATION_ERROR",
    );

    const hybBadTyped = await hybTool.handler(
      {
        table: "mcp_hyb_docs",
        column: new Float32Array([1, 0, 0, 0]),
        query: "SQLite",
      },
      ctx,
    );
    expect((hybBadTyped as { success: boolean; code?: string }).success).toBe(
      false,
    );
    expect((hybBadTyped as { success: boolean; code?: string }).code).toBe(
      "VALIDATION_ERROR",
    );

    const hybVecDate = await hybTool.handler(
      {
        table: "mcp_hyb_docs",
        vectorColumn: "embedding",
        queryVector: new Date(),
      },
      ctx,
    );
    expect((hybVecDate as { success: boolean; code?: string }).success).toBe(
      false,
    );
    expect((hybVecDate as { success: boolean; code?: string }).code).toBe(
      "VALIDATION_ERROR",
    );

    const hybValidTyped = await hybTool.handler(
      {
        table: "mcp_hyb_docs",
        vectorColumn: "embedding",
        queryVector: new Float32Array([1, 0, 0, 0]),
      },
      ctx,
    );
    expect((hybValidTyped as { success: boolean }).success).toBe(true);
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
  "Text Part 7 Native + WASM Parity & Input Hygiene [%s]",
  (backend) => {
    let parityAdapter: SqliteAdapterType | undefined;
    let parityServer: McpServer | undefined;
    let parityClient: Client | undefined;
    let tmpDir: string | undefined;

    beforeAll(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `db-mcp-part7-${backend}-`));
      const ftsDbPath = path.join(tmpDir, "part7-fts.db");

      const seedNative = new NativeSqliteAdapter();
      await seedNative.connect({ type: "sqlite", filePath: ftsDbPath });
      try {
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_products (
            id INTEGER PRIMARY KEY,
            name TEXT,
            price REAL
          )
        `);
        await seedNative.executeWriteQuery(`
          INSERT INTO parity_products (id, name, price) VALUES
            (1, 'Laptop Pro 15', 1499.0),
            (2, 'Wireless Mouse', 49.0),
            (3, NULL, 19.0),
            (4, 'Stephen Keyboard', 129.0)
        `);
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_wr (
            k TEXT PRIMARY KEY,
            v TEXT
          ) WITHOUT ROWID
        `);
        await seedNative.executeWriteQuery(
          "INSERT INTO parity_wr (k, v) VALUES ('k1', 'Smartphone Pro')",
        );
        await seedNative.executeWriteQuery(`
          CREATE TABLE parity_hyb (
            id INTEGER PRIMARY KEY,
            title TEXT,
            score REAL,
            embedding TEXT
          )
        `);
        await seedNative.executeWriteQuery(`
          INSERT INTO parity_hyb (id, title, score, embedding) VALUES
            (1, 'SQLite Vector Guide', 9.5, '[1.0, 0.0, 0.0]'),
            (2, 'Database Optimization', 8.0, '[0.0, 1.0, 0.0]')
        `);
        await seedNative.executeWriteQuery(`
          CREATE VIRTUAL TABLE parity_hyb_fts USING fts5(
            title,
            content='parity_hyb',
            content_rowid='id'
          )
        `);
        await seedNative.executeWriteQuery(
          "INSERT INTO parity_hyb_fts(parity_hyb_fts) VALUES ('rebuild')",
        );
      } finally {
        await seedNative.disconnect();
      }

      parityAdapter =
        backend === "native"
          ? asSqliteAdapter(new NativeSqliteAdapter())
          : new SqliteAdapter();
      await parityAdapter.connect({ type: "sqlite", filePath: ftsDbPath });

      parityServer = new McpServer({
        name: `db-mcp-part7-parity-${backend}`,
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
        name: `part7-parity-client-${backend}`,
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

    it("executes sqlite_advanced_search and vector sqlite_hybrid_search identically over MCP", async () => {
      const adv = await callParityToolJson(
        parityClient,
        "sqlite_advanced_search",
        {
          table: "parity_products",
          column: "name",
          searchTerm: "laptob",
          techniques: ["exact", "fuzzy", "phonetic"],
          fuzzyThreshold: 0.4,
          includeFacets: true,
        },
      );
      expect(adv.raw.isError).not.toBe(true);
      expect(adv.data["success"]).toBe(true);
      expect(adv.data["matchCount"]).toBe(1);
      expect(adv.data["facets"]).toEqual({ exact: 0, fuzzy: 1, phonetic: 1 });

      const advWr = await callParityToolJson(
        parityClient,
        "sqlite_advanced_search",
        {
          table: "parity_wr",
          column: "v",
          searchTerm: "Smartfone",
          techniques: ["fuzzy"],
          fuzzyThreshold: 0.4,
        },
      );
      expect(advWr.data["success"]).toBe(true);
      expect(getRecordsArray(advWr.data, "matches")[0]?.["rowid"]).toBe("k1");

      const advLongWhitespace = await callParityToolJson(
        parityClient,
        "sqlite_advanced_search",
        {
          table: "parity_products",
          column: "name",
          searchTerm: " ".repeat(150),
        },
      );
      expect(advLongWhitespace.data["success"]).toBe(true);
      expect(advLongWhitespace.data["matchCount"]).toBe(0);
      expect(String(advLongWhitespace.data["searchTerm"])).toBe(
        " ".repeat(100) + "...",
      );

      const hybVecOnly = await callParityToolJson(
        parityClient,
        "sqlite_hybrid_search",
        {
          table: "parity_hyb",
          vectorColumn: "embedding",
          queryVector: [1.0, 0.0, 0.0],
          metric: "cosine",
          conditions: [{ column: "score", operator: ">", value: 7.0 }],
        },
      );
      expect(hybVecOnly.raw.isError).not.toBe(true);
      expect(hybVecOnly.data["success"]).toBe(true);
      expect(hybVecOnly.data["matchCount"]).toBe(2);
      expect(getRecordsArray(hybVecOnly.data, "results")[0]?.["rowid"]).toBe(1);

      const hybFts = await callParityToolJson(
        parityClient,
        "sqlite_hybrid_search",
        {
          table: "parity_hyb",
          ftsTable: "parity_hyb_fts",
          query: "SQLite",
          vectorColumn: "embedding",
          queryVector: [1.0, 0.0, 0.0],
        },
      );
      if (backend === "native") {
        expect(hybFts.data["success"]).toBe(true);
        expect(getRecordsArray(hybFts.data, "results")[0]?.["ftsRank"]).toBe(1);
      } else {
        expect(hybFts.data["success"]).toBe(false);
        expect(hybFts.data["code"]).toBe("EXTENSION_MISSING");
        expect(
          isRecord(hybFts.data["details"]) &&
            hybFts.data["details"]["wasmLimitation"],
        ).toBe(true);
      }
    });

    it("rejects dirty registration conditions, raw null/undefined, non-plain prototypes, Symbol keys, cycles, and blank canonical overrides without symbol leaks", async () => {
      for (const [toolName, baseArgs] of [
        [
          "sqlite_advanced_search",
          { table: "parity_products", column: "name", searchTerm: "Laptop" },
        ],
        [
          "sqlite_hybrid_search",
          {
            table: "parity_hyb",
            vectorColumn: "embedding",
            queryVector: [1.0, 0.0, 0.0],
          },
        ],
      ] as const) {
        const regDirty = await callParityToolJson(parityClient, toolName, {
          ...baseArgs,
          conditions: [new Date()],
        });
        expect(regDirty.raw.isError, `${toolName} (${backend}) regDirty`).toBe(
          true,
        );
        expect(regDirty.data["code"], `${toolName} (${backend})`).toBe(
          "VALIDATION_ERROR",
        );
        expect(String(regDirty.data["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
      }

      if (parityAdapter === undefined) {
        throw new Error("Parity adapter not initialized");
      }
      const toolMap = new Map(
        parityAdapter.getToolDefinitions().map((t) => [t.name, t.handler]),
      );
      const advHandler = toolMap.get("sqlite_advanced_search");
      const hybHandler = toolMap.get("sqlite_hybrid_search");
      expect(advHandler).toBeDefined();
      expect(hybHandler).toBeDefined();
      if (!advHandler || !hybHandler) return;

      const ctx = {
        timestamp: new Date(),
        requestId: `part7-hygiene-${backend}`,
      };
      const cyclic: Record<string, unknown> = {
        table: "parity_products",
        column: "name",
        searchTerm: "Laptop",
        vectorColumn: "embedding",
        queryVector: [1.0, 0.0, 0.0],
      };
      cyclic["conditions"] = cyclic;

      const dirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        new Error("err"),
        new URL("https://example.com"),
        new Map([["table", "parity_products"]]),
        new Set(["parity_products"]),
        ["parity_products", "name", "Laptop"],
        {
          table: "parity_products",
          column: "name",
          searchTerm: "Laptop",
          vectorColumn: "embedding",
          queryVector: [1.0, 0.0, 0.0],
          conditions: new Uint8Array([1, 2]),
        },
        {
          table: "parity_products",
          column: "name",
          searchTerm: "Laptop",
          vectorColumn: "embedding",
          queryVector: [1.0, 0.0, 0.0],
          [Symbol("sym")]: 1,
        },
        Object.defineProperty(
          {
            table: "parity_products",
            column: "name",
            searchTerm: "Laptop",
            vectorColumn: "embedding",
            queryVector: [1.0, 0.0, 0.0],
          },
          "__proto__",
          { value: { admin: true }, enumerable: true, configurable: true },
        ),
        cyclic,
        {
          table: "",
          tableName: "parity_products",
          column: "name",
          searchTerm: "Laptop",
          vectorColumn: "embedding",
          queryVector: [1.0, 0.0, 0.0],
        },
        {
          table: "parity_products",
          column: "   ",
          col: "name",
          searchTerm: "Laptop",
          vectorColumn: "   ",
          vecCol: "embedding",
          queryVector: [1.0, 0.0, 0.0],
        },
      ];

      for (const [label, handler] of [
        ["sqlite_advanced_search", advHandler],
        ["sqlite_hybrid_search", hybHandler],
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
