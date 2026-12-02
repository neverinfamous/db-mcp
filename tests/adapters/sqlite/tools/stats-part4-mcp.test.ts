/**
 * Stats Part 4 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_top_n` and `sqlite_stats_distinct`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   no field-level default clobbering)
 * - MCP `tools/call` preservation of table/column/n/limit/orderDirection/selectColumns/schema/where
 *   aliases and `<` / `>` filters
 * - Edge cases: NULLS LAST ordering (`asc` & `desc`), long-content auto-exclusion + `hint`,
 *   BLOB formatting (`<Binary Data: N bytes>`), 64-bit integer string preservation, JSON strings,
 *   `limit` truncation (`distinctCount > values.length`), empty datasets, FTS5 & `WITHOUT ROWID`
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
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

describe("Stats Tools Part 4 (Top N & Distinct MCP Transport)", () => {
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
        description TEXT,
        raw_blob BLOB
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO products (id, name, category, price, description, raw_blob) VALUES
      (1, 'Laptop', 'electronics', 1299.99, 'Long laptop description', X'CAFEBABE'),
      (2, 'Monitor', 'electronics', 399.50, 'Long monitor description', X'DEADBEEF'),
      (3, 'Desk', 'furniture', 249.00, 'Long desk description', NULL),
      (4, 'Pen', 'office', 2.50, 'Long pen description', X'0102'),
      (5, 'SampleNull', NULL, NULL, 'Null price item', NULL)`,
    );

    directTools = new Map();
    const context: RequestContext = {
      timestamp: new Date(),
      requestId: "test-part4",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context));
    }

    mcpServer = new McpServer({ name: "test-stats-part4", version: "1.0.0" });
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
    const topNTool = listed.tools.find((t) => t.name === "sqlite_stats_top_n");
    expect(topNTool?.inputSchema.additionalProperties).toBe(false);
    expect(topNTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(topNTool?.inputSchema.properties ?? {}).length).toBe(42);
    assertNoDefaultOrNullSchema(topNTool?.inputSchema);

    const distinctTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_distinct",
    );
    expect(distinctTool?.inputSchema.additionalProperties).toBe(false);
    expect(distinctTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(distinctTool?.inputSchema.properties ?? {}).length).toBe(
      26,
    );
    assertNoDefaultOrNullSchema(distinctTool?.inputSchema);
  });

  it("should accept documented aliases, < / > filters, NULLS LAST, BLOB/64-bit formatting, and schema disambiguation in sqlite_stats_top_n over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE products (id INTEGER PRIMARY KEY, name TEXT, price REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.products VALUES (1, 'TempOnly', 9999.0), (2, 'TempTwo', 8888.0)",
    );

    // Documented aliases (tableName, columnName, limit, direction, includeColumns, db, where with > / <)
    const ascAliases = await callMcp("sqlite_stats_top_n", {
      tableName: "products",
      columnName: "price",
      limit: 3,
      direction: "asc",
      includeColumns: ["id", "name", "price"],
      db: "main",
      where: "price > 1 AND price < 1000",
    });
    assertNoUndefinedValues(ascAliases);
    expect(ascAliases["success"]).toBe(true);
    expect(ascAliases["direction"]).toBe("asc");
    expect(ascAliases["count"]).toBe(3);
    const ascRows = Array.isArray(ascAliases["rows"]) ? ascAliases["rows"] : [];
    expect(
      ascRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
    ).toEqual([2.5, 249.0, 399.5]);

    // NULLS LAST on both asc and desc + auto-exclusion hint (description + raw_blob excluded)
    const allAscWithNull = await callMcp("sqlite_stats_top_n", {
      tbl: "products",
      field: "price",
      top: 5,
      sortDirection: "asc",
      database: "main",
    });
    assertNoUndefinedValues(allAscWithNull);
    expect(allAscWithNull["success"]).toBe(true);
    expect(typeof allAscWithNull["hint"]).toBe("string");
    const allAscRows = Array.isArray(allAscWithNull["rows"])
      ? allAscWithNull["rows"]
      : [];
    expect(
      allAscRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
    ).toEqual([2.5, 249.0, 399.5, 1299.99, null]);

    const allDescWithNull = await callMcp("sqlite_stats_top_n", {
      name: "products",
      valueColumn: "price",
      count: 5,
      order: "desc",
      schema: "main",
      columns: ["name", "price", "raw_blob"],
    });
    assertNoUndefinedValues(allDescWithNull);
    const allDescRows = Array.isArray(allDescWithNull["rows"])
      ? allDescWithNull["rows"]
      : [];
    expect(
      allDescRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
    ).toEqual([1299.99, 399.5, 249.0, 2.5, null]);
    expect(isRecord(allDescRows[0]) ? allDescRows[0]["raw_blob"] : null).toBe(
      "<Binary Data: 4 bytes>",
    );

    // Temp schema disambiguation + dotted column shorthand
    const tempTop = await callMcp("sqlite_stats_top_n", {
      column: "products.price",
      schema: "temp",
      maxResults: 1,
    });
    assertNoUndefinedValues(tempTop);
    expect(tempTop["success"]).toBe(true);
    const tempRows = Array.isArray(tempTop["rows"]) ? tempTop["rows"] : [];
    expect(isRecord(tempRows[0]) ? tempRows[0]["price"] : null).toBe(9999.0);

    // Empty filtered dataset returns count: 0, rows: []
    const emptyTop = await callMcp("sqlite_stats_top_n", {
      table: "products",
      column: "price",
      schema: "main",
      whereClause: "price > 999999",
    });
    assertNoUndefinedValues(emptyTop);
    expect(emptyTop).toEqual({
      success: true,
      column: "price",
      direction: "desc",
      count: 0,
      rows: [],
      hint: "Excluded 2 long-content column(s) (description, raw_blob) to reduce payload. Use selectColumns to override.",
    });

    // Wildcard selectColumns: ["*"] includes excluded long-content columns, duplicate case-insensitive columns, >10 columns, WITHOUT ROWID
    const starTop = await callMcp("sqlite_stats_top_n", {
      table: "products",
      schema: "main",
      column: "price",
      n: 1,
      selectColumns: ["*"],
    });
    assertNoUndefinedValues(starTop);
    expect(starTop["success"]).toBe(true);
    expect(starTop["hint"]).toBeUndefined();
    const starRows = Array.isArray(starTop["rows"]) ? starTop["rows"] : [];
    expect(isRecord(starRows[0]) ? starRows[0]["description"] : null).toBe(
      "Long laptop description",
    );

    const dupColsTop = await callMcp("sqlite_stats_top_n", {
      table: "products",
      schema: "main",
      column: "price",
      n: 1,
      selectColumns: ["id", "ID", "name", "price"],
    });
    assertNoUndefinedValues(dupColsTop);
    expect(dupColsTop["success"]).toBe(true);
    const dupRows = Array.isArray(dupColsTop["rows"]) ? dupColsTop["rows"] : [];
    expect(isRecord(dupRows[0]) ? dupRows[0]["name"] : null).toBe("Laptop");

    await adapter.executeWriteQuery(`
      CREATE TABLE wide_p4 (
        id INTEGER PRIMARY KEY, c1 INT, c2 INT, c3 INT, c4 INT, c5 INT,
        c6 INT, c7 INT, c8 INT, c9 INT, c10 INT, c11 TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO wide_p4 VALUES (1, 1,2,3,4,5,6,7,8,9,10,'eleven')",
    );
    const wideTop = await callMcp("sqlite_stats_top_n", {
      table: "wide_p4",
      column: "c5",
      n: 1,
    });
    expect(wideTop["success"]).toBe(false);
    expect(wideTop["code"]).toBe("VALIDATION_ERROR");

    const wideSelected = await callMcp("sqlite_stats_top_n", {
      table: "wide_p4",
      column: "c5",
      n: 1,
      selectColumns: ["id", "c5", "c11"],
    });
    assertNoUndefinedValues(wideSelected);
    expect(wideSelected["success"]).toBe(true);
    const wideRows = Array.isArray(wideSelected["rows"])
      ? wideSelected["rows"]
      : [];
    expect(isRecord(wideRows[0]) ? wideRows[0]["c11"] : null).toBe("eleven");

    await adapter.executeWriteQuery(
      "CREATE TABLE wr_p4 (id TEXT PRIMARY KEY, val INTEGER) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wr_p4 VALUES ('a', 42), ('b', 10)",
    );
    const wrOk = await callMcp("sqlite_stats_top_n", {
      table: "wr_p4",
      column: "val",
      n: 1,
    });
    expect(wrOk["success"]).toBe(true);
    const wrRowid = await callMcp("sqlite_stats_top_n", {
      table: "wr_p4",
      column: "rowid",
      n: 1,
    });
    expect(wrRowid["success"]).toBe(false);
    expect(wrRowid["code"]).toBe("COLUMN_NOT_FOUND");
  });

  it("should accept documented aliases, limit truncation, NULL/JSON/BLOB/64-bit values, and Code Mode calls in sqlite_stats_distinct over MCP", async () => {
    await adapter.executeWriteQuery(`
      CREATE TABLE big_events (
        id INTEGER PRIMARY KEY,
        big_id INTEGER,
        payload TEXT,
        sig BLOB
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO big_events (big_id, payload, sig) VALUES
      (9007199254740993, '{"evt":"a"}', X'AABB'),
      (9007199254740995, '{"evt":"b"}', X'CCDD'),
      (9007199254740993, '{"evt":"a"}', X'AABB'),
      (NULL, NULL, NULL)`,
    );

    // Documented aliases (tableName, columnName, n -> limit) + truncation (distinctCount > values.length)
    const distCat = await callMcp("sqlite_stats_distinct", {
      tableName: "products",
      columnName: "category",
      n: 2,
      db: "main",
    });
    assertNoUndefinedValues(distCat);
    expect(distCat["success"]).toBe(true);
    expect(distCat["distinctCount"]).toBe(4);
    expect(distCat["values"]).toEqual([null, "electronics"]);

    // > / < filter + 64-bit integer string preservation
    const distBig = await callMcp("sqlite_stats_distinct", {
      tbl: "big_events",
      field: "big_id",
      top: 5,
      whereClause: "id > 0 AND id < 10",
    });
    assertNoUndefinedValues(distBig);
    expect(distBig["distinctCount"]).toBe(3);
    expect(distBig["values"]).toEqual([
      null,
      "9007199254740993",
      "9007199254740995",
    ]);

    // BLOB distinct formatting via omitted-table dotted column
    const distBlob = await callMcp("sqlite_stats_distinct", {
      column: "big_events.sig",
      maxResults: 5,
    });
    assertNoUndefinedValues(distBlob);
    expect(distBlob["distinctCount"]).toBe(3);
    expect(distBlob["values"]).toEqual([
      null,
      "<Binary Data: 2 bytes>",
      "<Binary Data: 2 bytes>",
    ]);

    // Empty filtered dataset
    const distEmpty = await callMcp("sqlite_stats_distinct", {
      table: "big_events",
      column: "payload",
      filter: [{ column: "id", operator: ">", value: 999 }],
    });
    assertNoUndefinedValues(distEmpty);
    expect(distEmpty).toEqual({
      success: true,
      column: "payload",
      distinctCount: 0,
      values: [],
    });

    // Attached DB + Code Mode positional calls
    await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p4");
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_p4.items (id INTEGER PRIMARY KEY, tag TEXT, score REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_p4.items (tag, score) VALUES ('x', 10), ('y', 30), ('x', 20)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-cm-p4",
    });
    const bindings = api.createSandboxBindings();
    const statsGroup = isRecord(bindings["stats"]) ? bindings["stats"] : {};
    const topNFn = statsGroup["topN"];
    const distinctFn = statsGroup["distinct"];
    expect(typeof topNFn).toBe("function");
    expect(typeof distinctFn).toBe("function");
    if (typeof topNFn === "function" && typeof distinctFn === "function") {
      const cmTop = await topNFn("aux_p4", "items.score", 2, "asc", [
        "tag",
        "score",
      ]);
      expect(isRecord(cmTop) && cmTop["success"]).toBe(true);
      expect(isRecord(cmTop) ? cmTop["count"] : 0).toBe(2);

      const cmDist = await distinctFn("aux_p4", "items.tag", 5);
      expect(isRecord(cmDist) && cmDist["success"]).toBe(true);
      expect(isRecord(cmDist) ? cmDist["values"] : []).toEqual(["x", "y"]);
    }
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and strict validation errors", async () => {
    for (const [toolName, baseArgs] of [
      ["sqlite_stats_top_n", { table: "products", column: "price", n: 2 }],
      [
        "sqlite_stats_distinct",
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

      const missingCol = await callMcp(toolName, {
        ...baseArgs,
        column: "no_such_col",
      });
      expect(missingCol["success"]).toBe(false);
      expect(missingCol["code"]).toBe("COLUMN_NOT_FOUND");

      const unsafeWhere = await callMcp(toolName, {
        ...baseArgs,
        whereClause: "1=1; DROP TABLE products",
      });
      expect(unsafeWhere["success"]).toBe(false);
      expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const emptyArgs = await callMcp(toolName, {});
      expect(emptyArgs["success"]).toBe(false);
      expect(emptyArgs["code"]).toBe("VALIDATION_ERROR");

      // Unsplit existing schema.table without column must fail with VALIDATION_ERROR
      const unsplitMissingCol = await callMcp(toolName, {
        table: "main.products",
      });
      expect(unsplitMissingCol["success"]).toBe(false);
      expect(unsplitMissingCol["code"]).toBe("VALIDATION_ERROR");

      const unsplitExplicitSchema = await callMcp(toolName, {
        schema: "main",
        table: "products",
      });
      expect(unsplitExplicitSchema["success"]).toBe(false);
      expect(unsplitExplicitSchema["code"]).toBe("VALIDATION_ERROR");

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

    // Nonexistent selectColumns -> COLUMN_NOT_FOUND
    const badSelCol = await callMcp("sqlite_stats_top_n", {
      table: "products",
      column: "price",
      selectColumns: ["id", "ghost_col"],
    });
    expect(badSelCol["success"]).toBe(false);
    expect(badSelCol["code"]).toBe("COLUMN_NOT_FOUND");

    // Empty selectColumns -> VALIDATION_ERROR
    const emptySelCol = await callMcp("sqlite_stats_top_n", {
      table: "products",
      column: "price",
      selectColumns: [],
    });
    expect(emptySelCol["success"]).toBe(false);
    expect(emptySelCol["code"]).toBe("VALIDATION_ERROR");
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    // Direct MCP rejects dotted table without column, swapped table.schema, scalar coercions, snake_case
    for (const [toolName, payload, expectedCode] of [
      ["sqlite_stats_top_n", { table: "products.price" }, "VALIDATION_ERROR"],
      [
        "sqlite_stats_top_n",
        { table: "products.main", column: "price" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_stats_top_n",
        { table: "products", column: "price", n: "3" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table: "products", column: "price", orderDirection: "ascending" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table: "products", column: "price", selectColumns: "id, price" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table_name: "products", column_name: "price" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table: "   ", tableName: "products", column: "price" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table: "products", column: "   ", col: "price" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { table: '""', tableName: "products", column: "price" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_top_n",
        { table: "products", column: "price", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_top_n",
        { column: "   ", columnName: "products.price" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_top_n",
        { column: "products.price", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_distinct",
        { table: "products.category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { table: "products.main", column: "category" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_stats_distinct",
        { table: "products", column: "category", limit: "5" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { table_name: "products", column_name: "category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { table: "   ", tableName: "products", column: "category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { table: "products", column: "   ", col: "category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { table: '""', tableName: "products", column: "category" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_distinct",
        { table: "products", column: "category", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_stats_distinct",
        { column: "   ", columnName: "products.category" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_stats_distinct",
        { column: "products.category", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, payload);
      expect(mcpRes["success"]).toBe(false);
      expect(mcpRes["code"]).toBe(expectedCode);
    }

    // Handler with isCodeMode: true accepts Code Mode heuristics while direct handler rejects them
    const cmCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "test-cm-gated",
      isCodeMode: true,
    };
    const cmTools = new Map<string, (params: unknown) => Promise<unknown>>();
    for (const def of adapter.getToolDefinitions()) {
      cmTools.set(def.name, (p) => def.handler(p, cmCtx));
    }

    const cmTopDot = await cmTools.get("sqlite_stats_top_n")?.({
      table: "products.price",
      n: "2",
      orderDirection: "ascending",
      selectColumns: "id, price",
    });
    expect(isRecord(cmTopDot) && cmTopDot["success"]).toBe(true);
    expect(isRecord(cmTopDot) ? cmTopDot["count"] : 0).toBe(2);

    const cmTopSwap = await cmTools.get("sqlite_stats_top_n")?.({
      table: "products.main",
      column: "price",
      n: 1,
    });
    expect(isRecord(cmTopSwap) && cmTopSwap["success"]).toBe(true);

    const cmDistSnake = await cmTools.get("sqlite_stats_distinct")?.({
      table_name: "products",
      column_name: "category",
      max_results: "2",
    });
    expect(isRecord(cmDistSnake) && cmDistSnake["success"]).toBe(true);
    expect(isRecord(cmDistSnake) ? cmDistSnake["distinctCount"] : 0).toBe(4);

    // Dirty containers, Symbols, cycles, sparse arrays, and own __proto__/constructor/prototype are rejected in BOTH Direct and Code Mode
    const dirtyArr = Object.assign(["id"], { extra: true });
    const dirtySet = Object.assign(new Set(["products"]), { extra: true });
    const dirtyMap = Object.assign(
      new Map([
        ["table", "products"],
        ["column", "price"],
      ]),
      { extra: true },
    );
    const sparseConds: unknown[] = [];
    sparseConds[1] = { column: "id", operator: "=", value: 1 };
    const cyclicPayload: Record<string, unknown> = {
      table: "products",
      column: "price",
    };
    cyclicPayload["conditions"] = cyclicPayload;
    const ownProto: Record<string, unknown> = {
      table: "products",
      column: "price",
    };
    Object.defineProperty(ownProto, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    const ctorPayload = {
      table: "products",
      column: "price",
      constructor: "polluted",
    };
    const prototypePayload = {
      table: "products",
      column: "price",
      prototype: "polluted",
    };
    const symPayload = { table: "products", column: "price", [Symbol("k")]: 1 };
    const symField = Symbol("bad");

    for (const toolName of [
      "sqlite_stats_top_n",
      "sqlite_stats_distinct",
    ] as const) {
      for (const dirty of [
        symField,
        new Date(),
        Object.create({ table: "products", column: "price" }),
        new Error("boom"),
        new URL("https://example.com"),
        dirtySet,
        dirtyMap,
        { table: "products", column: "price", conditions: sparseConds },
        cyclicPayload,
        ownProto,
        ctorPayload,
        prototypePayload,
        symPayload,
        { table: symField, column: "price" },
        { table: "products", column: symField },
        {
          table: "products",
          column: "price",
          n: symField,
          limit: symField,
          orderDirection: symField,
          selectColumns: [symField],
        },
      ]) {
        const directErr = await directTools.get(toolName)?.(dirty);
        const cmErr = await cmTools.get(toolName)?.(dirty);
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
    }

    const dirtySelectCols = {
      table: "products",
      column: "price",
      selectColumns: dirtyArr,
    };
    const directSelErr = await directTools.get("sqlite_stats_top_n")?.(
      dirtySelectCols,
    );
    const cmSelErr = await cmTools.get("sqlite_stats_top_n")?.(dirtySelectCols);
    expect(isRecord(directSelErr) ? directSelErr["code"] : "").toBe(
      "VALIDATION_ERROR",
    );
    expect(isRecord(cmSelErr) ? cmSelErr["code"] : "").toBe("VALIDATION_ERROR");
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 4 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes tools/list, Direct MCP, and Code Mode parity cleanly", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const mcpServer = new McpServer({
        name: `e2e-stats-p4-${backend}`,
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
            notes TEXT,
            raw_blob BLOB
          )
        `);
        await adapter.executeWriteQuery(`
          INSERT INTO items VALUES
            (1, 'electronics', 999.5, 'Flagship notes', X'CAFE'),
            (2, 'office', 5.25, 'Basic notes', NULL),
            (3, 'electronics', 150.0, 'Mid notes', X'BEEF'),
            (4, NULL, NULL, 'Missing fields', NULL)
        `);
        await adapter.executeWriteQuery(
          "CREATE TABLE kv_wr (k TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO kv_wr VALUES ('a', 20), ('b', 5)",
        );

        const listed = await client.listTools();
        const topNTool = listed.tools.find(
          (t) => t.name === "sqlite_stats_top_n",
        );
        const distTool = listed.tools.find(
          (t) => t.name === "sqlite_stats_distinct",
        );
        expect(topNTool?.inputSchema.additionalProperties).toBe(false);
        expect(topNTool?.inputSchema.required).toBeUndefined();
        assertNoDefaultOrNullSchema(topNTool?.inputSchema);
        expect(distTool?.inputSchema.additionalProperties).toBe(false);
        expect(distTool?.inputSchema.required).toBeUndefined();
        assertNoDefaultOrNullSchema(distTool?.inputSchema);

        const callMcp = async (
          name: string,
          args: Record<string, unknown>,
        ): Promise<Record<string, unknown>> =>
          extractToolPayload(await client.callTool({ name, arguments: args }));

        // Direct MCP Top N (NULLS LAST + wildcard override)
        const topAsc = await callMcp("sqlite_stats_top_n", {
          table: "items",
          column: "price",
          n: 4,
          orderDirection: "asc",
        });
        expect(topAsc["success"]).toBe(true);
        const topAscRows = Array.isArray(topAsc["rows"]) ? topAsc["rows"] : [];
        expect(
          topAscRows.map((r) => (isRecord(r) ? r["price"] : undefined)),
        ).toEqual([5.25, 150, 999.5, null]);
        expect(typeof topAsc["hint"]).toBe("string");

        const topStar = await callMcp("sqlite_stats_top_n", {
          table: "items",
          column: "price",
          n: 1,
          selectColumns: ["*"],
        });
        expect(topStar["success"]).toBe(true);
        const starRows = Array.isArray(topStar["rows"]) ? topStar["rows"] : [];
        expect(
          isRecord(starRows[0]) ? starRows[0]["raw_blob"] : null,
        ).toBe("<Binary Data: 2 bytes>");

        // Direct MCP Distinct (truncation + NULL)
        const distRes = await callMcp("sqlite_stats_distinct", {
          table: "items",
          column: "category",
          limit: 2,
        });
        expect(distRes["success"]).toBe(true);
        expect(distRes["distinctCount"]).toBe(3);
        expect(distRes["values"]).toEqual([null, "electronics"]);

        // WITHOUT ROWID & strict gating
        const wrRes = await callMcp("sqlite_stats_top_n", {
          table: "kv_wr",
          column: "v",
          n: 1,
        });
        expect(wrRes["success"]).toBe(true);
        const dottedReject = await callMcp("sqlite_stats_top_n", {
          table: "items.price",
        });
        expect(dottedReject["success"]).toBe(false);
        expect(dottedReject["code"]).toBe("VALIDATION_ERROR");

        // Empty table, all-NULL, zero-variance/ties, Infinity/-Infinity/-0/INT64 bounds,
        // reserved keywords, embedded quotes, dotted identifiers, and implicit rowid parity
        await adapter.executeWriteQuery(
          "CREATE TABLE empty_p4 (id INTEGER PRIMARY KEY, score REAL)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE all_null_p4 (id INTEGER PRIMARY KEY, score REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO all_null_p4 VALUES (1, NULL), (2, NULL)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE extreme_p4 (id INTEGER PRIMARY KEY, val REAL, big INTEGER)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO extreme_p4 VALUES (1, -0.0, 9007199254740991), (2, 1e999, 9223372036854775807), (3, -1e999, -9223372036854775808), (4, 5.0, 9007199254740992), (5, 5.0, -9007199254740992), (6, NULL, NULL)",
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "order" ("select" TEXT, "weird "" col" INTEGER)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "order" VALUES (\'b\', 10), (\'a\', 20)',
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.p4" ("my.col" REAL, label TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "dot.p4" VALUES (1.5, \'x\'), (3.5, \'y\')',
        );

        const emptyTop = await callMcp("sqlite_stats_top_n", {
          table: "empty_p4",
          column: "score",
          n: 5,
        });
        expect(emptyTop).toEqual({
          success: true,
          column: "score",
          direction: "desc",
          count: 0,
          rows: [],
        });
        const emptyDist = await callMcp("sqlite_stats_distinct", {
          table: "empty_p4",
          column: "score",
          limit: 5,
        });
        expect(emptyDist).toEqual({
          success: true,
          column: "score",
          distinctCount: 0,
          values: [],
        });

        const allNullTop = await callMcp("sqlite_stats_top_n", {
          table: "all_null_p4",
          column: "score",
          n: 5,
        });
        expect(allNullTop["success"]).toBe(true);
        expect(allNullTop["count"]).toBe(2);
        const allNullDist = await callMcp("sqlite_stats_distinct", {
          table: "all_null_p4",
          column: "score",
          limit: 5,
        });
        expect(allNullDist).toEqual({
          success: true,
          column: "score",
          distinctCount: 1,
          values: [null],
        });

        const extTop = await callMcp("sqlite_stats_top_n", {
          table: "extreme_p4",
          column: "val",
          n: 6,
          orderDirection: "desc",
          selectColumns: ["id", "val", "big"],
        });
        expect(extTop["success"]).toBe(true);
        const extRows = Array.isArray(extTop["rows"]) ? extTop["rows"] : [];
        expect(
          extRows.map((r) => (isRecord(r) ? r["val"] : undefined)),
        ).toEqual(["Infinity", 5, 5, 0, "-Infinity", null]);
        expect(
          extRows.map((r) => (isRecord(r) ? r["big"] : undefined)),
        ).toEqual([
          "9223372036854775807",
          "9007199254740992",
          "-9007199254740992",
          9007199254740991,
          "-9223372036854775808",
          null,
        ]);

        const extDist = await callMcp("sqlite_stats_distinct", {
          table: "extreme_p4",
          column: "big",
          limit: 10,
        });
        expect(extDist).toEqual({
          success: true,
          column: "big",
          distinctCount: 6,
          values: [
            null,
            "-9223372036854775808",
            "-9007199254740992",
            9007199254740991,
            "9007199254740992",
            "9223372036854775807",
          ],
        });

        const kwTop = await callMcp("sqlite_stats_top_n", {
          table: "order",
          column: "weird \" col",
          n: 2,
          selectColumns: ["rowid", "select", "weird \" col"],
        });
        expect(kwTop["success"]).toBe(true);
        expect(kwTop["rows"]).toEqual([
          { rowid: 2, select: "a", 'weird " col': 20 },
          { rowid: 1, select: "b", 'weird " col': 10 },
        ]);

        const dotTop = await callMcp("sqlite_stats_top_n", {
          column: "dot.p4.my.col",
          n: 1,
        });
        expect(dotTop["success"]).toBe(true);
        expect(dotTop["rows"]).toEqual([{ "my.col": 3.5, label: "y" }]);
        const dotDist = await callMcp("sqlite_stats_distinct", {
          column: "dot.p4.my.col",
          limit: 5,
        });
        expect(dotDist).toEqual({
          success: true,
          column: "my.col",
          distinctCount: 2,
          values: [1.5, 3.5],
        });

        // Swapped schema rejected in Direct MCP, and null/undefined top-level inputs fail cleanly
        const swappedDirectTop = await callMcp("sqlite_stats_top_n", {
          table: "items.main",
          column: "price",
        });
        expect(swappedDirectTop["success"]).toBe(false);
        expect(swappedDirectTop["code"]).toBe("TABLE_NOT_FOUND");
        const swappedDirectDist = await callMcp("sqlite_stats_distinct", {
          table: "items.main",
          column: "category",
        });
        expect(swappedDirectDist["success"]).toBe(false);
        expect(swappedDirectDist["code"]).toBe("TABLE_NOT_FOUND");

        const handlerCtx: RequestContext = {
          timestamp: new Date(),
          requestId: `e2e-direct-${backend}`,
        };
        for (const def of adapter.getToolDefinitions()) {
          if (
            def.name === "sqlite_stats_top_n" ||
            def.name === "sqlite_stats_distinct"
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

        // Code Mode parity
        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: `e2e-cm-${backend}`,
        });
        const bindings = api.createSandboxBindings();
        const stats = isRecord(bindings["stats"]) ? bindings["stats"] : {};
        const topNFn = stats["topN"];
        const distinctFn = stats["distinct"];
        expect(typeof topNFn).toBe("function");
        expect(typeof distinctFn).toBe("function");
        if (typeof topNFn === "function" && typeof distinctFn === "function") {
          const cmTop = await topNFn("items.price", 2, "asc", ["id", "price"]);
          expect(isRecord(cmTop) && cmTop["success"]).toBe(true);
          expect(isRecord(cmTop) ? cmTop["count"] : 0).toBe(2);

          const cmDist = await distinctFn("items.category", 2);
          expect(isRecord(cmDist) && cmDist["success"]).toBe(true);
          expect(isRecord(cmDist) ? cmDist["distinctCount"] : 0).toBe(3);

          const cmSwapped = await topNFn({
            table: "items.main",
            column: "price",
            n: 1,
          });
          expect(isRecord(cmSwapped) && cmSwapped["success"]).toBe(true);
        }
      } finally {
        await client.close();
        await mcpServer.close();
        await cleanup();
      }
    });
  },
);
