/**
 * Stats Part 5 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_summary` and `sqlite_stats_frequency`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   no field-level default clobbering)
 * - MCP `tools/call` preservation of table/columns/column/limit/schema/where aliases and `<` / `>` filters
 * - Edge cases: auto-discovered numeric columns, pure-text FTS5 / `WITHOUT ROWID` / `VIEW` handling,
 *   explicit non-numeric `{ column, error: "Not numeric" }` reporting, single-row & zero-row datasets,
 *   64-bit integer string preservation, `NULL` bucket & `limit` truncation (`distinctValues > distribution.length`),
 *   BLOB (`<Binary Data: N bytes>`) and >256-char surrogate-safe truncation
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import type { RequestContext } from "../../../../src/types/index.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

function extractErrorText(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): string {
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  return isRecord(first) && typeof first["text"] === "string"
    ? first["text"]
    : "";
}

function assertNoUndefinedValues(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoUndefinedValues(item);
    }
    return;
  }
  if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) {
      expect(v, `Property '${k}' should not be undefined`).not.toBeUndefined();
      assertNoUndefinedValues(v);
    }
  }
}

describe("Stats Tools Part 5 (Summary & Frequency MCP Transport)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE products (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT,
        price REAL,
        stock INTEGER,
        raw_blob BLOB
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO products (id, name, category, price, stock, raw_blob) VALUES
      (1, 'Laptop', 'electronics', 1299.99, 10, X'CAFEBABE'),
      (2, 'Monitor', 'electronics', 399.50, 25, X'DEADBEEF'),
      (3, 'Desk', 'furniture', 249.00, 5, NULL),
      (4, 'Pen', 'office', 2.50, 100, X'CAFEBABE'),
      (5, 'SampleNull', NULL, NULL, 0, NULL)`,
    );

    directTools = new Map();
    const context: RequestContext = {
      timestamp: new Date(),
      requestId: "test-part5",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context));
    }

    mcpServer = new McpServer({ name: "test-stats-part5", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "stats,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["stats"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose strict tools/list schemas over MCP without required primary lock-in", async () => {
    const listed = await client.listTools();
    const summaryTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_summary",
    );
    expect(summaryTool?.inputSchema.additionalProperties).toBe(false);
    expect(summaryTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(summaryTool?.inputSchema.properties ?? {}).length).toBe(
      26,
    );

    const freqTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_frequency",
    );
    expect(freqTool?.inputSchema.additionalProperties).toBe(false);
    expect(freqTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(freqTool?.inputSchema.properties ?? {}).length).toBe(26);
  });

  it("should accept documented aliases, < / > filters, pure-text/VIEW/FTS5/WITHOUT ROWID edge cases, and schema disambiguation in sqlite_stats_summary over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE products (id INTEGER PRIMARY KEY, price REAL, stock INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.products VALUES (1, 5000.0, 2), (2, 7000.0, 4)",
    );

    // Documented tableName + cols + db + where (< / >) aliases over MCP
    const aliasRes = await callMcp("sqlite_stats_summary", {
      tableName: "products",
      cols: ["price", "name", "stock"],
      db: "main",
      where: "price > 10 AND price < 1000",
    });
    assertNoUndefinedValues(aliasRes);
    expect(aliasRes["success"]).toBe(true);
    expect(aliasRes["table"]).toBe("products");
    expect(aliasRes["summaries"]).toEqual([
      { column: "price", count: 2, avg: 324.25, min: 249.0, max: 399.5 },
      { column: "name", error: "Not numeric" },
      { column: "stock", count: 2, avg: 15, min: 5, max: 25 },
    ]);

    // Temp schema disambiguation + omitted table with dotted columns over MCP
    const tempDotted = await callMcp("sqlite_stats_summary", {
      schema: "temp",
      columns: ["products.price", "products.stock"],
    });
    assertNoUndefinedValues(tempDotted);
    expect(tempDotted["success"]).toBe(true);
    expect(tempDotted["table"]).toBe("temp.products");
    expect(tempDotted["summaries"]).toEqual([
      { column: "price", count: 2, avg: 6000, min: 5000, max: 7000 },
      { column: "stock", count: 2, avg: 3, min: 2, max: 4 },
    ]);

    // Pure-text WITHOUT ROWID table and FTS5 virtual table auto-discovery -> summaries: []
    await adapter.executeWriteQuery(
      "CREATE TABLE kv_text (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO kv_text VALUES ('a', 'alpha'), ('b', 'beta')",
    );
    const kvAuto = await callMcp("sqlite_stats_summary", {
      tbl: "kv_text",
    });
    assertNoUndefinedValues(kvAuto);
    expect(kvAuto).toEqual({
      success: true,
      table: "kv_text",
      summaries: [],
    });

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, body) VALUES ('Hello', 'World')",
    );
    const ftsAuto = await callMcp("sqlite_stats_summary", {
      name: "docs_fts",
    });
    assertNoUndefinedValues(ftsAuto);
    expect(ftsAuto).toEqual({
      success: true,
      table: "docs_fts",
      summaries: [],
    });

    // View with untyped text expression + numeric expression under single-row and zero-row filters
    await adapter.executeWriteQuery(
      "CREATE VIEW v_prod_calc AS SELECT id, UPPER(name) AS upper_name, price * 2.0 AS double_price FROM main.products",
    );
    const viewSingleRow = await callMcp("sqlite_stats_summary", {
      table: "v_prod_calc",
      field: ["upper_name", "double_price"],
      whereClause: "id = 4",
    });
    assertNoUndefinedValues(viewSingleRow);
    expect(viewSingleRow["summaries"]).toEqual([
      { column: "upper_name", error: "Not numeric" },
      { column: "double_price", count: 1, avg: 5, min: 5, max: 5 },
    ]);

    const viewZeroRow = await callMcp("sqlite_stats_summary", {
      table: "v_prod_calc",
      whereClause: "id > 9999",
    });
    assertNoUndefinedValues(viewZeroRow);
    expect(viewZeroRow["summaries"]).toEqual([
      { column: "id", count: 0, avg: null, min: null, max: null },
      { column: "double_price", count: 0, avg: null, min: null, max: null },
    ]);
  });

  it("should accept documented aliases, NULL buckets, limit truncation, BLOB/long-text/64-bit formatting, and Code Mode calls in sqlite_stats_frequency over MCP", async () => {
    const longText = `${"A".repeat(260)}😀tail`;
    await adapter.executeWriteQuery(`
      CREATE TABLE events_freq (
        id INTEGER PRIMARY KEY,
        big_id INTEGER,
        note TEXT,
        payload BLOB
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO events_freq (big_id, note, payload) VALUES
      (9007199254740993, ?, X'CAFEBABE'),
      (9007199254740993, ?, X'CAFEBABE'),
      (9007199254740995, 'short', X'0102'),
      (NULL, NULL, NULL)`,
      [longText, longText],
    );

    // Documented aliases (tableName, columnName, n -> limit, db) + truncation (distinctValues > distribution.length)
    const freqAlias = await callMcp("sqlite_stats_frequency", {
      tableName: "products",
      columnName: "category",
      n: 2,
      db: "main",
    });
    assertNoUndefinedValues(freqAlias);
    expect(freqAlias["success"]).toBe(true);
    expect(freqAlias["column"]).toBe("category");
    expect(freqAlias["distinctValues"]).toBe(4);
    const aliasDist = Array.isArray(freqAlias["distribution"])
      ? freqAlias["distribution"]
      : [];
    expect(aliasDist).toHaveLength(2);
    expect(aliasDist[0]).toEqual({ value: "electronics", frequency: 2 });
    expect(isRecord(aliasDist[1]) ? aliasDist[1]["frequency"] : 0).toBe(1);

    // < / > filter + 64-bit integer string preservation + NULL bucket
    const freqBig = await callMcp("sqlite_stats_frequency", {
      tbl: "events_freq",
      field: "big_id",
      top: 10,
      whereClause: "id > 0 AND id < 10",
    });
    assertNoUndefinedValues(freqBig);
    expect(freqBig["distinctValues"]).toBe(3);
    expect(freqBig["distribution"]).toEqual([
      { value: "9007199254740993", frequency: 2 },
      { value: "9007199254740995", frequency: 1 },
      { value: null, frequency: 1 },
    ]);

    // >256-char text truncation + BLOB formatting
    const freqLong = await callMcp("sqlite_stats_frequency", {
      name: "events_freq",
      valueColumn: "note",
      maxResults: 1,
    });
    assertNoUndefinedValues(freqLong);
    const distLong = Array.isArray(freqLong["distribution"])
      ? freqLong["distribution"]
      : [];
    const topNote = isRecord(distLong[0]) ? distLong[0]["value"] : "";
    expect(typeof topNote).toBe("string");
    expect(String(topNote).endsWith("... (truncated)")).toBe(true);

    const freqBlob = await callMcp("sqlite_stats_frequency", {
      table: "events_freq.payload",
      count: 2,
    });
    assertNoUndefinedValues(freqBlob);
    expect(freqBlob["distinctValues"]).toBe(3);
    expect(freqBlob["distribution"]).toEqual([
      { value: "<Binary Data: 4 bytes>", frequency: 2 },
      { value: "<Binary Data: 2 bytes>", frequency: 1 },
    ]);

    // Zero-row filtered dataset returns distinctValues: 0, distribution: []
    const freqEmpty = await callMcp("sqlite_stats_frequency", {
      table: "events_freq",
      column: "note",
      filter: [{ column: "id", operator: ">", value: 999 }],
    });
    assertNoUndefinedValues(freqEmpty);
    expect(freqEmpty).toEqual({
      success: true,
      column: "note",
      distinctValues: 0,
      distribution: [],
    });

    // Attached DB + Code Mode positional calls
    await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p5_mcp");
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p5_mcp.metrics (id INTEGER PRIMARY KEY, tag TEXT, val REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_p5_mcp.metrics (tag, val) VALUES ('a', 10), ('a', 20), ('b', 30)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-cm-p5",
    });
    const bindings = api.createSandboxBindings();
    const statsGroup = isRecord(bindings["stats"]) ? bindings["stats"] : {};
    const summaryFn = statsGroup["summary"];
    const freqFn = statsGroup["frequency"];
    expect(typeof summaryFn).toBe("function");
    expect(typeof freqFn).toBe("function");
    if (typeof summaryFn === "function" && typeof freqFn === "function") {
      const cmSum = await summaryFn("aux_p5_mcp", "metrics", ["val"]);
      expect(isRecord(cmSum) && cmSum["success"]).toBe(true);

      const cmFreq = await freqFn("aux_p5_mcp", "metrics.tag", 5);
      expect(isRecord(cmFreq) && cmFreq["success"]).toBe(true);
      expect(isRecord(cmFreq) ? cmFreq["distinctValues"] : 0).toBe(2);
    }
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and strict validation errors", async () => {
    for (const [toolName, baseArgs] of [
      ["sqlite_stats_summary", { table: "products", columns: ["price"] }],
      [
        "sqlite_stats_frequency",
        { table: "products", column: "category", limit: 5 },
      ],
    ] as const) {
      const ghostSchema = await callMcp(toolName, {
        ...baseArgs,
        schema: "ghost_db",
      });
      assertNoUndefinedValues(ghostSchema);
      expect(ghostSchema["success"]).toBe(false);
      expect(ghostSchema["code"]).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["main.sub", "main.", ".main", "   ", '""']) {
        const badSchemaRes = await callMcp(toolName, {
          ...baseArgs,
          schema: badSchema,
        });
        expect(badSchemaRes["success"]).toBe(false);
        expect(badSchemaRes["code"]).toBe("INVALID_IDENTIFIER");
      }

      const crossSchemaMissing = await callMcp(toolName, {
        ...baseArgs,
        schema: "temp",
        table: "main.products",
      });
      expect(crossSchemaMissing["success"]).toBe(false);
      expect(crossSchemaMissing["code"]).toBe("TABLE_NOT_FOUND");

      const missingTable = await callMcp(toolName, {
        ...baseArgs,
        table: "no_such_table",
      });
      expect(missingTable["success"]).toBe(false);
      expect(missingTable["code"]).toBe("TABLE_NOT_FOUND");

      const unsafeWhere = await callMcp(toolName, {
        ...baseArgs,
        whereClause: "1=1; DROP TABLE products",
      });
      expect(unsafeWhere["success"]).toBe(false);
      expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const emptyArgs = await callMcp(toolName, {});
      expect(emptyArgs["success"]).toBe(false);
      expect(emptyArgs["code"]).toBe("VALIDATION_ERROR");

      // Unknown property rejected over MCP
      const rawUnknownCall = await client.callTool({
        name: toolName,
        arguments: { ...baseArgs, unexpectedKey: true },
      });
      const unknownPayload = extractToolPayload(rawUnknownCall);
      const isRejected =
        rawUnknownCall.isError === true || unknownPayload["success"] === false;
      expect(isRejected).toBe(true);
      expect(
        extractErrorText(rawUnknownCall) || String(unknownPayload["error"]),
      ).toMatch(/unrecognized|unexpectedKey|VALIDATION_ERROR/i);

      // Direct handler non-plain JS object rejection
      const handler = directTools.get(toolName);
      expect(handler).toBeDefined();
      if (handler !== undefined) {
        for (const nonPlain of [
          new Date(),
          /regex/,
          new Uint8Array([1, 2]),
          new ArrayBuffer(4),
          [new Date()],
          { ...baseArgs, conditions: new Date() },
        ]) {
          const res = await handler(nonPlain);
          expect(isRecord(res) && res["success"]).toBe(false);
          expect(isRecord(res) ? res["code"] : "").toBe("VALIDATION_ERROR");
        }
      }
    }

    // Summary nonexistent column -> COLUMN_NOT_FOUND; empty columns -> VALIDATION_ERROR
    const sumMissingCol = await callMcp("sqlite_stats_summary", {
      table: "products",
      columns: ["price", "no_such_col"],
    });
    expect(sumMissingCol["success"]).toBe(false);
    expect(sumMissingCol["code"]).toBe("COLUMN_NOT_FOUND");

    const sumEmptyCols = await callMcp("sqlite_stats_summary", {
      table: "products",
      columns: [],
    });
    expect(sumEmptyCols["success"]).toBe(false);
    expect(sumEmptyCols["code"]).toBe("VALIDATION_ERROR");

    // Frequency nonexistent column -> COLUMN_NOT_FOUND; missing column on unsplit table -> VALIDATION_ERROR
    const freqMissingCol = await callMcp("sqlite_stats_frequency", {
      table: "products",
      column: "no_such_col",
    });
    expect(freqMissingCol["success"]).toBe(false);
    expect(freqMissingCol["code"]).toBe("COLUMN_NOT_FOUND");

    const freqUnsplit = await callMcp("sqlite_stats_frequency", {
      table: "main.products",
    });
    expect(freqUnsplit["success"]).toBe(false);
    expect(freqUnsplit["code"]).toBe("VALIDATION_ERROR");

    const freqUnsplitExplicit = await callMcp("sqlite_stats_frequency", {
      schema: "main",
      table: "products",
    });
    expect(freqUnsplitExplicit["success"]).toBe(false);
    expect(freqUnsplitExplicit["code"]).toBe("VALIDATION_ERROR");
  });
});
