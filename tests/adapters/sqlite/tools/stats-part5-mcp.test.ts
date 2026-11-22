/**
 * Stats Part 5 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_summary` and `sqlite_stats_frequency`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   zero defaults/nulls, no field-level default clobbering)
 * - MCP `tools/call` preservation of table/columns/column/limit/schema/where aliases and `<` / `>` filters
 * - Edge cases: auto-discovered numeric columns, pure-text FTS5 / `WITHOUT ROWID` / `VIEW` handling,
 *   explicit non-numeric `{ column, error: "Not numeric" }` reporting, single-row & zero-row datasets,
 *   64-bit integer string preservation, `NULL` bucket & `limit` truncation (`distinctValues > distribution.length`),
 *   BLOB (`<Binary Data: N bytes>`) and >256-char surrogate-safe truncation
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 * - Strict `context.isCodeMode === true` gating (direct MCP rejects Code Mode coercions,
 *   containers, snake_case, dotted-table splitting, and argument swapping)
 * - Native & WASM E2E MCP + Code Mode parity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SqliteAdapter as SqliteAdapterClass,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import type { RequestContext } from "../../../../src/types/index.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

type BackendKind = "native" | "wasm";

function assertNoDefaultOrNullSchema(node: unknown, path = "root"): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoDefaultOrNullSchema(node[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  expect(
    "default" in node,
    `Schema node at ${path} must not define a default`,
  ).toBe(false);
  expect(
    node["type"] === "null",
    `Schema node at ${path} must not allow null type`,
  ).toBe(false);
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Schema node at ${path} must not include null type`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

async function createBackendAdapter(
  backend: BackendKind,
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapterClass();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      if (adapter.isConnected()) {
        await adapter.disconnect();
      }
    },
  };
}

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
    clearToolScopes();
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
    assertNoDefaultOrNullSchema(summaryTool?.inputSchema);

    const freqTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_frequency",
    );
    expect(freqTool?.inputSchema.additionalProperties).toBe(false);
    expect(freqTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(freqTool?.inputSchema.properties ?? {}).length).toBe(26);
    assertNoDefaultOrNullSchema(freqTool?.inputSchema);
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

    // >256-char text truncation + BLOB formatting (via omitted-table dotted column)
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
      column: "events_freq.payload",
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

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    for (const [toolName, payload, expectedCode] of [
      ["sqlite_stats_summary", { table: "products.price" }, "TABLE_NOT_FOUND"],
      [
        "sqlite_stats_summary",
        { table: "products.main", columns: ["price"] },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_stats_summary",
        { table: "products", columns: ["main", "price"] },
        "COLUMN_NOT_FOUND",
      ],
      [
        "sqlite_stats_summary",
        { schema: "temp", table: "products.price" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_stats_summary",
        { table: "products", columns: "price, stock" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_summary",
        { columns: ["products", "price"] },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_summary",
        { table_name: "products", column_names: ["price"] },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_frequency",
        { table: "products.category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_frequency",
        { table: "products.main", column: "category" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_stats_summary",
        { table: "   ", tableName: "products" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_summary",
        { table: "products", schema: "   ", database: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_frequency",
        { table: "products", column: "category", limit: "5" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_frequency",
        { table: "products", column: "   ", col: "category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_frequency",
        { table: "products", column: "category", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_frequency",
        { table_name: "products", column_name: "category" },
        "VALIDATION_ERROR",
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, payload);
      expect(mcpRes["success"], JSON.stringify(payload)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(payload)).toBe(expectedCode);
    }

    const cmCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "test-cm-p5-gated",
      isCodeMode: true,
    };
    const cmTools = new Map<string, (params: unknown) => Promise<unknown>>();
    for (const def of adapter.getToolDefinitions()) {
      cmTools.set(def.name, (p) => def.handler(p, cmCtx));
    }

    const cmSumDot = await cmTools.get("sqlite_stats_summary")?.({
      table: "products.price",
    });
    expect(isRecord(cmSumDot) && cmSumDot["success"]).toBe(true);

    const cmSumSwap = await cmTools.get("sqlite_stats_summary")?.({
      table: "products.main",
      columns: ["price"],
    });
    expect(isRecord(cmSumSwap) && cmSumSwap["success"]).toBe(true);

    const cmSumSnake = await cmTools.get("sqlite_stats_summary")?.({
      table_name: "products",
      column_names: "price, stock",
    });
    expect(isRecord(cmSumSnake) && cmSumSnake["success"]).toBe(true);

    const cmFreqDot = await cmTools.get("sqlite_stats_frequency")?.({
      table: "products.category",
      limit: "2",
    });
    expect(isRecord(cmFreqDot) && cmFreqDot["success"]).toBe(true);
    expect(isRecord(cmFreqDot) ? cmFreqDot["distinctValues"] : 0).toBe(4);

    const cmFreqSwap = await cmTools.get("sqlite_stats_frequency")?.({
      table: "products.main",
      column: "category",
    });
    expect(isRecord(cmFreqSwap) && cmFreqSwap["success"]).toBe(true);

    const dirtyArr = Object.assign(["price"], { extra: true });
    const dirtySet = Object.assign(new Set(["products"]), { extra: true });
    const dirtyMap = Object.assign(
      new Map([
        ["table", "products"],
        ["column", "category"],
      ]),
      { extra: true },
    );
    const sparseConds: unknown[] = [];
    sparseConds[1] = { column: "id", operator: "=", value: 1 };
    const cyclicSum: Record<string, unknown> = {
      table: "products",
      columns: ["price"],
    };
    cyclicSum["conditions"] = cyclicSum;
    const cyclicFreq: Record<string, unknown> = {
      table: "products",
      column: "category",
    };
    cyclicFreq["conditions"] = cyclicFreq;
    const ownProtoSum: Record<string, unknown> = {
      table: "products",
      columns: ["price"],
    };
    Object.defineProperty(ownProtoSum, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    const ownProtoFreq: Record<string, unknown> = {
      table: "products",
      column: "category",
    };
    Object.defineProperty(ownProtoFreq, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });

    for (const dirty of [
      new Date(),
      Object.create({ table: "products", columns: ["price"] }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtySet,
      dirtyMap,
      { table: "products", columns: dirtyArr },
      { table: "products", columns: ["price"], conditions: sparseConds },
      cyclicSum,
      ownProtoSum,
      { table: "products", columns: ["price"], constructor: "polluted" },
      { table: "products", columns: ["price"], prototype: "polluted" },
      { table: "products", columns: ["price"], [Symbol("k")]: 1 },
    ]) {
      const directErr = await directTools.get("sqlite_stats_summary")?.(dirty);
      const cmErr = await cmTools.get("sqlite_stats_summary")?.(dirty);
      expect(isRecord(directErr) && directErr["success"]).toBe(false);
      expect(isRecord(directErr) ? directErr["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
      expect(
        isRecord(directErr) ? String(directErr["error"] ?? "") : "",
      ).not.toContain("received symbol");
      expect(isRecord(cmErr) && cmErr["success"]).toBe(false);
      expect(isRecord(cmErr) ? cmErr["code"] : "").toBe("VALIDATION_ERROR");
      expect(
        isRecord(cmErr) ? String(cmErr["error"] ?? "") : "",
      ).not.toContain("received symbol");
    }

    for (const dirty of [
      new Date(),
      /regex/,
      Object.create({ table: "products", column: "category" }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtySet,
      dirtyMap,
      { table: "products", column: "category", conditions: sparseConds },
      cyclicFreq,
      ownProtoFreq,
      { table: "products", column: "category", constructor: "polluted" },
      { table: "products", column: "category", prototype: "polluted" },
      { table: "products", column: "category", [Symbol("k")]: 1 },
    ]) {
      const directErr = await directTools.get("sqlite_stats_frequency")?.(
        dirty,
      );
      const cmErr = await cmTools.get("sqlite_stats_frequency")?.(dirty);
      expect(isRecord(directErr) && directErr["success"]).toBe(false);
      expect(isRecord(directErr) ? directErr["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
      expect(
        isRecord(directErr) ? String(directErr["error"] ?? "") : "",
      ).not.toContain("received symbol");
      expect(isRecord(cmErr) && cmErr["success"]).toBe(false);
      expect(isRecord(cmErr) ? cmErr["code"] : "").toBe("VALIDATION_ERROR");
      expect(
        isRecord(cmErr) ? String(cmErr["error"] ?? "") : "",
      ).not.toContain("received symbol");
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 5 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes tools/list, Direct MCP, and Code Mode parity cleanly", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const mcpServer = new McpServer({
        name: `e2e-stats-p5-${backend}`,
        version: "1.0.0",
      });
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
      const client = new Client({
        name: `e2e-client-${backend}`,
        version: "1.0.0",
      });
      await mcpServer.connect(serverTransport);
      await client.connect(clientTransport);

      try {
        await adapter.executeWriteQuery(`
          CREATE TABLE items (
            id INTEGER PRIMARY KEY,
            category TEXT,
            price REAL,
            stock INTEGER
          )
        `);
        await adapter.executeWriteQuery(`
          INSERT INTO items VALUES
            (1, 'electronics', 100.0, 10),
            (2, 'electronics', 200.0, 20),
            (3, 'office', 50.0, 30),
            (4, NULL, NULL, 0)
        `);
        await adapter.executeWriteQuery(
          "CREATE TABLE kv_wr (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO kv_wr VALUES ('a', 'alpha')",
        );

        const listed = await client.listTools();
        const sumTool = listed.tools.find(
          (t) => t.name === "sqlite_stats_summary",
        );
        const freqTool = listed.tools.find(
          (t) => t.name === "sqlite_stats_frequency",
        );
        expect(sumTool?.inputSchema.additionalProperties).toBe(false);
        expect(sumTool?.inputSchema.required).toBeUndefined();
        assertNoDefaultOrNullSchema(sumTool?.inputSchema);
        expect(freqTool?.inputSchema.additionalProperties).toBe(false);
        expect(freqTool?.inputSchema.required).toBeUndefined();
        assertNoDefaultOrNullSchema(freqTool?.inputSchema);

        const callMcp = async (
          name: string,
          args: Record<string, unknown>,
        ): Promise<Record<string, unknown>> =>
          extractToolPayload(await client.callTool({ name, arguments: args }));

        const sumRes = await callMcp("sqlite_stats_summary", {
          table: "items",
          columns: ["price", "category"],
        });
        expect(sumRes["success"]).toBe(true);
        expect(sumRes["summaries"]).toEqual([
          { column: "price", count: 3, avg: 116.66666666666667, min: 50, max: 200 },
          { column: "category", error: "Not numeric" },
        ]);

        const wrRes = await callMcp("sqlite_stats_summary", {
          table: "kv_wr",
        });
        expect(wrRes).toEqual({
          success: true,
          table: "kv_wr",
          summaries: [],
        });

        const freqRes = await callMcp("sqlite_stats_frequency", {
          table: "items",
          column: "category",
          limit: 2,
        });
        expect(freqRes["success"]).toBe(true);
        expect(freqRes["distinctValues"]).toBe(3);
        expect(Array.isArray(freqRes["distribution"])).toBe(true);
        expect((freqRes["distribution"] as unknown[]).length).toBe(2);

        const gatedReject = await callMcp("sqlite_stats_frequency", {
          table: "items.category",
        });
        expect(gatedReject["success"]).toBe(false);
        expect(gatedReject["code"]).toBe("VALIDATION_ERROR");

        // Empty table, all-NULL, zero-variance/ties, Infinity/-Infinity/-0/1e308/INT64 bounds,
        // reserved keywords, embedded quotes, dotted identifiers, attached DB, and swapped-schema/null gating
        await adapter.executeWriteQuery(
          "CREATE TABLE empty_p5 (id INTEGER PRIMARY KEY, score REAL, label TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE all_null_p5 (id INTEGER PRIMARY KEY, score REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO all_null_p5 VALUES (1, NULL), (2, NULL)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE extreme_p5 (id INTEGER PRIMARY KEY, val REAL, big INTEGER, huge REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO extreme_p5 VALUES (1, -0.0, 9007199254740991, 1e308), (2, 1e999, 9223372036854775807, 1e308), (3, -1e999, -9223372036854775808, NULL), (4, 5.0, 9007199254740992, NULL), (5, 5.0, -9007199254740992, NULL), (6, NULL, NULL, NULL)",
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "order" ("select" TEXT, "weird "" col" INTEGER)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "order" VALUES (\'b\', 10), (\'a\', 20), (\'a\', 30)',
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.p5" ("my.col" REAL, label TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "dot.p5" VALUES (1.5, \'x\'), (3.5, \'y\')',
        );
        await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p5_e2e");
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_p5_e2e.readings (id INTEGER PRIMARY KEY, val REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO aux_p5_e2e.readings VALUES (1, 10.0), (2, 30.0)",
        );

        const emptySum = await callMcp("sqlite_stats_summary", {
          table: "empty_p5",
          columns: ["score", "label"],
        });
        expect(emptySum).toEqual({
          success: true,
          table: "empty_p5",
          summaries: [
            { column: "score", count: 0, avg: null, min: null, max: null },
            { column: "label", error: "Not numeric" },
          ],
        });
        const emptyFreq = await callMcp("sqlite_stats_frequency", {
          table: "empty_p5",
          column: "score",
          limit: 5,
        });
        expect(emptyFreq).toEqual({
          success: true,
          column: "score",
          distinctValues: 0,
          distribution: [],
        });

        const allNullSum = await callMcp("sqlite_stats_summary", {
          table: "all_null_p5",
          columns: ["score"],
        });
        expect(allNullSum).toEqual({
          success: true,
          table: "all_null_p5",
          summaries: [
            { column: "score", count: 0, avg: null, min: null, max: null },
          ],
        });
        const allNullFreq = await callMcp("sqlite_stats_frequency", {
          table: "all_null_p5",
          column: "score",
          limit: 5,
        });
        expect(allNullFreq).toEqual({
          success: true,
          column: "score",
          distinctValues: 1,
          distribution: [{ value: null, frequency: 2 }],
        });

        const extSum = await callMcp("sqlite_stats_summary", {
          table: "extreme_p5",
          columns: ["val", "big", "huge"],
        });
        expect(extSum["success"]).toBe(true);
        const extSummaries = Array.isArray(extSum["summaries"])
          ? extSum["summaries"]
          : [];
        expect(extSummaries).toHaveLength(3);
        expect(extSummaries[0]).toMatchObject({
          column: "val",
          count: 3,
          min: 0,
          max: 5,
        });
        expect(
          Object.is(
            isRecord(extSummaries[0]) ? extSummaries[0]["min"] : -0,
            -0,
          ),
        ).toBe(false);
        expect(extSummaries[1]).toMatchObject({
          column: "big",
          count: 5,
          min: "-9223372036854775808",
          max: "9223372036854775807",
        });
        expect(extSummaries[2]).toEqual({
          column: "huge",
          count: 2,
          avg: 1e308,
          min: 1e308,
          max: 1e308,
        });

        const extFreq = await callMcp("sqlite_stats_frequency", {
          table: "extreme_p5",
          column: "val",
          limit: 10,
        });
        expect(extFreq["success"]).toBe(true);
        expect(extFreq["distinctValues"]).toBe(5);
        const extDist = Array.isArray(extFreq["distribution"])
          ? extFreq["distribution"]
          : [];
        expect(extDist[0]).toEqual({ value: 5, frequency: 2 });
        const distValues = new Set(
          extDist.map((d) => (isRecord(d) ? d["value"] : undefined)),
        );
        expect(distValues).toEqual(
          new Set([5, 0, "Infinity", "-Infinity", null]),
        );

        const kwSum = await callMcp("sqlite_stats_summary", {
          table: "order",
          columns: ["rowid", "select", 'weird " col'],
        });
        expect(kwSum).toEqual({
          success: true,
          table: "order",
          summaries: [
            { column: "rowid", count: 3, avg: 2, min: 1, max: 3 },
            { column: "select", error: "Not numeric" },
            { column: 'weird " col', count: 3, avg: 20, min: 10, max: 30 },
          ],
        });
        const kwFreq = await callMcp("sqlite_stats_frequency", {
          table: "order",
          column: "select",
          limit: 5,
        });
        expect(kwFreq).toEqual({
          success: true,
          column: "select",
          distinctValues: 2,
          distribution: [
            { value: "a", frequency: 2 },
            { value: "b", frequency: 1 },
          ],
        });

        const dotSum = await callMcp("sqlite_stats_summary", {
          columns: ["dot.p5.my.col"],
        });
        expect(dotSum).toEqual({
          success: true,
          table: "dot.p5",
          summaries: [{ column: "my.col", count: 2, avg: 2.5, min: 1.5, max: 3.5 }],
        });
        const dotFreq = await callMcp("sqlite_stats_frequency", {
          column: "dot.p5.my.col",
          limit: 5,
        });
        expect(dotFreq["success"]).toBe(true);
        expect(dotFreq["column"]).toBe("my.col");
        expect(dotFreq["distinctValues"]).toBe(2);

        const auxSum = await callMcp("sqlite_stats_summary", {
          schema: "aux_p5_e2e",
          table: "readings",
          columns: ["val"],
        });
        expect(auxSum).toEqual({
          success: true,
          table: "aux_p5_e2e.readings",
          summaries: [{ column: "val", count: 2, avg: 20, min: 10, max: 30 }],
        });

        const swappedDirectSum = await callMcp("sqlite_stats_summary", {
          table: "items.main",
          columns: ["price"],
        });
        expect(swappedDirectSum["success"]).toBe(false);
        expect(swappedDirectSum["code"]).toBe("TABLE_NOT_FOUND");
        const swappedDirectFreq = await callMcp("sqlite_stats_frequency", {
          table: "items.main",
          column: "category",
        });
        expect(swappedDirectFreq["success"]).toBe(false);
        expect(swappedDirectFreq["code"]).toBe("TABLE_NOT_FOUND");

        const handlerCtx: RequestContext = {
          timestamp: new Date(),
          requestId: `e2e-direct-${backend}`,
        };
        for (const def of adapter.getToolDefinitions()) {
          if (
            def.name === "sqlite_stats_summary" ||
            def.name === "sqlite_stats_frequency"
          ) {
            for (const rawBad of [null, undefined]) {
              const res = await def.handler(rawBad, handlerCtx);
              expect(isRecord(res) && res["success"]).toBe(false);
              expect(isRecord(res) ? res["code"] : "").toBe(
                "VALIDATION_ERROR",
              );
              expect(
                isRecord(res) ? String(res["error"] ?? "") : "",
              ).not.toContain("received symbol");
            }
          }
        }

        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: `e2e-cm-p5-${backend}`,
        });
        const bindings = api.createSandboxBindings();
        const stats = isRecord(bindings["stats"]) ? bindings["stats"] : {};
        const sumFn = stats["summary"];
        const freqFn = stats["frequency"];
        expect(typeof sumFn).toBe("function");
        expect(typeof freqFn).toBe("function");
        if (typeof sumFn === "function" && typeof freqFn === "function") {
          const cmSum = await sumFn("items", "price, stock");
          expect(isRecord(cmSum) && cmSum["success"]).toBe(true);

          const cmFreq = await freqFn("items.category", 2);
          expect(isRecord(cmFreq) && cmFreq["success"]).toBe(true);
          expect(isRecord(cmFreq) ? cmFreq["distinctValues"] : 0).toBe(3);
        }
      } finally {
        await client.close();
        await mcpServer.close();
        await cleanup();
      }
    });
  },
);
