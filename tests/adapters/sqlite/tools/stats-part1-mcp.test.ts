/**
 * Stats Part 1 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_basic` and `sqlite_stats_count`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in)
 * - MCP `tools/call` preservation of table/column/schema/where aliases and `<`/`>` filters
 * - Edge cases: empty result sets, NULLs, zero range, FTS5 & VIEW non-numeric rejection
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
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

describe("Stats Tools Part 1 (Basic Stats & Count MCP Transport)", () => {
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
      CREATE TABLE sales (
        id INTEGER PRIMARY KEY,
        product TEXT NOT NULL,
        category TEXT,
        price REAL,
        quantity INTEGER
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO sales (id, product, category, price, quantity) VALUES
      (1, 'Keyboard', 'electronics', 50.0, 2),
      (2, 'Mouse', 'electronics', 25.0, 4),
      (3, 'Desk', 'office', 200.0, 1),
      (4, 'Chair', 'office', 200.0, 1),
      (5, 'Promo', NULL, NULL, 10)
    `);

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-stats-part1", version: "1.0.0" });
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
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose strict tools/list schemas over MCP", async () => {
    const listed = await client.listTools();
    const basicTool = listed.tools.find((t) => t.name === "sqlite_stats_basic");
    expect(basicTool?.inputSchema.additionalProperties).toBe(false);
    expect(basicTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(basicTool?.inputSchema.properties ?? {}).length).toBe(
      19,
    );

    const countTool = listed.tools.find((t) => t.name === "sqlite_stats_count");
    expect(countTool?.inputSchema.additionalProperties).toBe(false);
    expect(countTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(countTool?.inputSchema.properties ?? {}).length).toBe(
      20,
    );
  });

  it("should accept documented aliases, schema disambiguation, and < / > filters over MCP tools/call", async () => {
    await adapter.executeWriteQuery("CREATE TEMP TABLE sales (price REAL)");
    await adapter.executeWriteQuery("INSERT INTO temp.sales VALUES (9999.0)");

    const basicAlias = await callMcp("sqlite_stats_basic", {
      tableName: "sales",
      columnName: "price",
      db: "main",
      where: "price > 25 AND id < 5",
    });
    assertNoUndefinedValues(basicAlias);
    expect(basicAlias).toEqual({
      success: true,
      column: "price",
      stats: {
        count: 3,
        sum: 450,
        avg: 150,
        min: 50,
        max: 200,
        range: 150,
      },
    });

    const basicConstant = await callMcp("sqlite_stats_basic", {
      tbl: "sales",
      field: "price",
      schema: "main",
      conditions: [
        { column: "category", operator: "=", value: "office" },
        { column: "price", operator: ">=", value: 200 },
        { column: "price", operator: "<=", value: 200 },
      ],
    });
    assertNoUndefinedValues(basicConstant);
    expect(basicConstant).toEqual({
      success: true,
      column: "price",
      stats: {
        count: 2,
        sum: 400,
        avg: 200,
        min: 200,
        max: 200,
        range: 0,
      },
    });

    const basicDotted = await callMcp("sqlite_stats_basic", {
      table: "main.sales.price",
    });
    expect(basicDotted["success"]).toBe(true);
    expect(
      isRecord(basicDotted["stats"]) ? basicDotted["stats"]["count"] : 0,
    ).toBe(4);

    const countAll = await callMcp("sqlite_stats_count", {
      tableName: "sales",
      database: "main",
    });
    assertNoUndefinedValues(countAll);
    expect(countAll).toEqual({ success: true, count: 5, distinct: false });

    const countNonNull = await callMcp("sqlite_stats_count", {
      tbl: "sales",
      columnName: "category",
      alias: "main",
    });
    expect(countNonNull).toEqual({ success: true, count: 4, distinct: false });

    const countDistinctFiltered = await callMcp("sqlite_stats_count", {
      name: "sales",
      col: "category",
      distinct: true,
      schema: "main",
      whereClause: "id > 0 AND price < 500",
    });
    assertNoUndefinedValues(countDistinctFiltered);
    expect(countDistinctFiltered).toEqual({
      success: true,
      count: 2,
      distinct: true,
    });

    const countSchemaDotted = await callMcp("sqlite_stats_count", {
      schema: "main",
      table: "sales.category",
      distinct: true,
    });
    expect(countSchemaDotted).toEqual({
      success: true,
      count: 2,
      distinct: true,
    });
  });

  it("should handle empty result sets and reject non-numeric columns including FTS5 and pure-text VIEW expressions", async () => {
    const emptyBasic = await callMcp("sqlite_stats_basic", {
      table: "sales",
      column: "price",
      whereClause: "price > 100000",
    });
    assertNoUndefinedValues(emptyBasic);
    expect(emptyBasic).toEqual({
      success: true,
      column: "price",
      stats: {
        count: 0,
        sum: null,
        avg: null,
        min: null,
        max: null,
        range: null,
      },
    });

    const emptyCount = await callMcp("sqlite_stats_count", {
      table: "sales",
      column: "category",
      distinct: true,
      whereClause: "id < 0",
    });
    expect(emptyCount).toEqual({ success: true, count: 0, distinct: true });

    const textColErr = await callMcp("sqlite_stats_basic", {
      table: "sales",
      column: "product",
    });
    assertNoUndefinedValues(textColErr);
    expect(textColErr["success"]).toBe(false);
    expect(textColErr["code"]).toBe("VALIDATION_ERROR");

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, score UNINDEXED)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, score) VALUES ('alpha', 10), ('beta', 30)",
    );

    const ftsTextErr = await callMcp("sqlite_stats_basic", {
      table: "docs_fts",
      column: "title",
    });
    expect(ftsTextErr["success"]).toBe(false);
    expect(ftsTextErr["code"]).toBe("VALIDATION_ERROR");

    const ftsTextFilteredErr = await callMcp("sqlite_stats_basic", {
      table: "docs_fts",
      column: "title",
      whereClause: "score > 999",
    });
    expect(ftsTextFilteredErr["success"]).toBe(false);
    expect(ftsTextFilteredErr["code"]).toBe("VALIDATION_ERROR");

    const ftsNumOk = await callMcp("sqlite_stats_basic", {
      table: "docs_fts",
      column: "score",
    });
    expect(ftsNumOk["success"]).toBe(true);
    expect(isRecord(ftsNumOk["stats"]) ? ftsNumOk["stats"]["avg"] : null).toBe(
      20,
    );

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE empty_docs_fts USING fts5(title, body)",
    );

    const emptyFtsTextErr = await callMcp("sqlite_stats_basic", {
      table: "empty_docs_fts",
      column: "title",
    });
    expect(emptyFtsTextErr["success"]).toBe(false);
    expect(emptyFtsTextErr["code"]).toBe("VALIDATION_ERROR");

    for (const rowidCol of ["rowid", "_rowid_", "oid"]) {
      const emptyFtsRowidOk = await callMcp("sqlite_stats_basic", {
        table: "empty_docs_fts",
        column: rowidCol,
      });
      expect(emptyFtsRowidOk["success"]).toBe(true);
      expect(
        isRecord(emptyFtsRowidOk["stats"])
          ? emptyFtsRowidOk["stats"]["count"]
          : null,
      ).toBe(0);
    }

    await adapter.executeWriteQuery(
      "CREATE VIEW v_sales_expr AS SELECT UPPER(product) AS upper_prod, price * 2 AS doubled_price FROM sales",
    );
    const viewTextErr = await callMcp("sqlite_stats_basic", {
      table: "v_sales_expr",
      column: "upper_prod",
    });
    expect(viewTextErr["success"]).toBe(false);
    expect(viewTextErr["code"]).toBe("VALIDATION_ERROR");

    const viewNumOk = await callMcp("sqlite_stats_basic", {
      table: "v_sales_expr",
      column: "doubled_price",
    });
    expect(viewNumOk["success"]).toBe(true);
    expect(
      isRecord(viewNumOk["stats"]) ? viewNumOk["stats"]["sum"] : null,
    ).toBe(950);

    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (val)");
    const dynEmptyOk = await callMcp("sqlite_stats_basic", {
      table: "dyn_empty",
      column: "val",
    });
    expect(dynEmptyOk["success"]).toBe(true);
    expect(
      isRecord(dynEmptyOk["stats"]) ? dynEmptyOk["stats"]["count"] : -1,
    ).toBe(0);
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and strict validation errors", async () => {
    for (const [toolName, baseArgs] of [
      ["sqlite_stats_basic", { table: "sales", column: "price" }],
      ["sqlite_stats_count", { table: "sales" }],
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
        table: "main.sales",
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
        whereClause: "1=1; DROP TABLE sales",
      });
      expect(unsafeWhere["success"]).toBe(false);
      expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const emptyCall = await callMcp(toolName, {});
      expect(emptyCall["success"]).toBe(false);
      expect(emptyCall["code"]).toBe("VALIDATION_ERROR");

      const unknownMcp = await client.callTool({
        name: toolName,
        arguments: { ...baseArgs, unexpectedKey: true },
      });
      expect(unknownMcp.isError).toBe(true);
      expect(extractErrorText(unknownMcp)).toContain("unexpectedKey");

      const unknownDirect = (await directTools.get(toolName)?.({
        ...baseArgs,
        unexpectedKey: true,
      })) as { success: boolean; code?: string };
      expect(unknownDirect.success).toBe(false);
      expect(unknownDirect.code).toBe("VALIDATION_ERROR");

      for (const nonPlain of [
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(8),
        [new Date()],
        { ...baseArgs, conditions: new Date() },
      ]) {
        const res = (await directTools.get(toolName)?.(nonPlain)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    }

    for (const badDistinctArgs of [
      { table: "sales", distinct: true },
      { table: "sales", column: "*", distinct: true },
      { table: "sales", column: "1", distinct: true },
      { table: "sales", column: "sales.*", distinct: true },
    ]) {
      const res = await callMcp("sqlite_stats_count", badDistinctArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }
  });
});
