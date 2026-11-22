/**
 * Stats Part 1 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_basic` and `sqlite_stats_count`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in, zero defaults/nulls)
 * - MCP `tools/call` preservation of table/column/schema/where aliases and `<`/`>` filters
 * - Edge cases: empty result sets, NULLs, zero range, FTS5 & VIEW non-numeric rejection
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
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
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
  expect("default" in node, `Unexpected "default" property at ${path}`).toBe(
    false,
  );
  expect(node["type"] === "null", `Unexpected "null" type at ${path}`).toBe(
    false,
  );
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Unexpected nullable type array at ${path}`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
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
    assertNoDefaultOrNullSchema(basicTool?.inputSchema);
    expect(basicTool?.inputSchema.additionalProperties).toBe(false);
    expect(basicTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(basicTool?.inputSchema.properties ?? {}).length).toBe(
      19,
    );

    const countTool = listed.tools.find((t) => t.name === "sqlite_stats_count");
    assertNoDefaultOrNullSchema(countTool?.inputSchema);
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

    const basicColDerived = await callMcp("sqlite_stats_basic", {
      column: "main.sales.price",
    });
    expect(basicColDerived["success"]).toBe(true);
    expect(
      isRecord(basicColDerived["stats"]) ? basicColDerived["stats"]["count"] : 0,
    ).toBe(4);

    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.stats" ("my.val" REAL, "my.cat" TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "dot.stats" VALUES (10.5, \'a\'), (20.5, \'a\'), (30.0, \'b\')',
    );

    const basicDottedDerived = await callMcp("sqlite_stats_basic", {
      column: "dot.stats.my.val",
    });
    expect(basicDottedDerived).toEqual({
      success: true,
      column: "my.val",
      stats: {
        count: 3,
        sum: 61,
        avg: 61 / 3,
        min: 10.5,
        max: 30,
        range: 19.5,
      },
    });

    const basicDottedWithSchema = await callMcp("sqlite_stats_basic", {
      schema: "main",
      col: "dot.stats.my.val",
      where: { "my.cat": "a" },
    });
    expect(basicDottedWithSchema).toEqual({
      success: true,
      column: "my.val",
      stats: {
        count: 2,
        sum: 31,
        avg: 15.5,
        min: 10.5,
        max: 20.5,
        range: 10,
      },
    });

    const countDottedDerived = await callMcp("sqlite_stats_count", {
      column: "dot.stats.my.cat",
      distinct: true,
    });
    expect(countDottedDerived).toEqual({
      success: true,
      count: 2,
      distinct: true,
    });

    const countDottedSchemaPrefix = await callMcp("sqlite_stats_count", {
      col: "main.dot.stats.my.cat",
      schema: "main",
      distinct: true,
    });
    expect(countDottedSchemaPrefix).toEqual({
      success: true,
      count: 2,
      distinct: true,
    });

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

    // All-NULL numeric column, all-NULL dynamic column, Inf filtering, and WITHOUT ROWID
    await adapter.executeWriteQuery(
      "CREATE TABLE edge_vals (num_all_null REAL, dyn_all_null, inf_mix REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO edge_vals VALUES (NULL, NULL, 9e999), (NULL, NULL, -9e999), (NULL, NULL, 25.0)",
    );
    const allNullNum = await callMcp("sqlite_stats_basic", {
      table: "edge_vals",
      column: "num_all_null",
    });
    expect(allNullNum).toEqual({
      success: true,
      column: "num_all_null",
      stats: {
        count: 0,
        sum: null,
        avg: null,
        min: null,
        max: null,
        range: null,
      },
    });
    const allNullDyn = await callMcp("sqlite_stats_basic", {
      table: "edge_vals",
      column: "dyn_all_null",
    });
    expect(allNullDyn["success"]).toBe(true);
    expect(
      isRecord(allNullDyn["stats"]) ? allNullDyn["stats"]["count"] : -1,
    ).toBe(0);

    const infMixed = await callMcp("sqlite_stats_basic", {
      table: "edge_vals",
      column: "inf_mix",
    });
    expect(infMixed).toEqual({
      success: true,
      column: "inf_mix",
      stats: {
        count: 1,
        sum: 25,
        avg: 25,
        min: 25,
        max: 25,
        range: 0,
      },
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE no_rowid_tbl (id TEXT PRIMARY KEY, val REAL) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO no_rowid_tbl (id, val) VALUES ('k1', 10), ('k2', 30)",
    );
    const noRowidErr = await callMcp("sqlite_stats_basic", {
      table: "no_rowid_tbl",
      column: "rowid",
    });
    expect(noRowidErr["success"]).toBe(false);
    expect(noRowidErr["code"]).toBe("COLUMN_NOT_FOUND");
    const noRowidCount = await callMcp("sqlite_stats_count", {
      table: "no_rowid_tbl",
      column: "id",
      distinct: true,
    });
    expect(noRowidCount).toEqual({ success: true, count: 2, distinct: true });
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

      for (const badExplicitTbl of [".", "main.", '""."sales"', "sales\x00"]) {
        const badExplicitTable = await callMcp(toolName, {
          ...baseArgs,
          schema: "main",
          table: badExplicitTbl,
        });
        expect(badExplicitTable["success"]).toBe(false);
        expect(badExplicitTable["code"]).toBe("INVALID_IDENTIFIER");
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

      for (const badCondArgs of [
        { ...baseArgs, conditions: ["bad"] },
        { ...baseArgs, conditions: [null] },
        { ...baseArgs, condition: ["bad"] },
        { ...baseArgs, where: [null] },
        { ...baseArgs, filter: [123] },
      ]) {
        const mcpBadCond = await client.callTool({
          name: toolName,
          arguments: badCondArgs,
        });
        if ("conditions" in badCondArgs) {
          expect(mcpBadCond.isError).toBe(true);
        }
        const mcpPayload = extractToolPayload(mcpBadCond);
        expect(mcpPayload["success"]).toBe(false);
        expect(mcpPayload["code"]).toBe("VALIDATION_ERROR");
        expect(String(mcpPayload["error"] ?? "")).not.toContain(
          "received symbol",
        );
        expect(extractErrorText(mcpBadCond)).not.toContain("received symbol");

        const directBadCond = (await directTools.get(toolName)?.(
          badCondArgs,
        )) as { success: boolean; code?: string; error?: string };
        expect(directBadCond.success).toBe(false);
        expect(directBadCond.code).toBe("VALIDATION_ERROR");
        expect(directBadCond.error ?? "").not.toContain("received symbol");
      }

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

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    // 1. Direct MCP rejects argument swapping, dotted-table splitting, snake_case, containers, and scalar coercions
    for (const [args, expectedCode] of [
      [{ table: "main.sales.price" }, "VALIDATION_ERROR"],
      [{ table: "sales.price" }, "VALIDATION_ERROR"],
      [{ table: "sales.main", column: "price" }, "TABLE_NOT_FOUND"],
      [{ table: '"sales"."main"', column: "price" }, "TABLE_NOT_FOUND"],
      [{ table: "main", column: "sales.price" }, "TABLE_NOT_FOUND"],
      [{ schema: "sales", table: "main", column: "price" }, "DATABASE_NOT_FOUND"],
      [{ column: "sales.main.price" }, "COLUMN_NOT_FOUND"],
      [{ schema: "sales", column: "main.price" }, "DATABASE_NOT_FOUND"],
      [{ table_name: "sales", column_name: "price" }, "VALIDATION_ERROR"],
      [{ table: ["sales"], column: "price" }, "VALIDATION_ERROR"],
      [{ table: "   ", tableName: "sales", column: "price" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "   ", col: "price" }, "VALIDATION_ERROR"],
      [{ table: '""', tableName: "sales", column: "price" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", column: "price", schema: "   ", db: "main" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", column: "price", distinct: null }, "VALIDATION_ERROR"],
      [{ column: "sales.price", distinct: null }, "VALIDATION_ERROR"],
    ] as const) {
      const res = await callMcp("sqlite_stats_basic", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    for (const badBasicDistinct of [
      { table: "sales", column: "price", distinct: null },
      { column: "sales.price", distinct: null },
    ]) {
      const res = (await directTools.get("sqlite_stats_basic")?.(
        badBasicDistinct,
      )) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    }

    for (const [args, expectedCode] of [
      [{ table: "sales", column: "main" }, "COLUMN_NOT_FOUND"],
      [{ table: "main", column: "sales" }, "TABLE_NOT_FOUND"],
      [{ table: "sales.main" }, "TABLE_NOT_FOUND"],
      [{ schema: "main", table: "sales.category", distinct: true }, "TABLE_NOT_FOUND"],
      [{ schema: "sales", table: "main" }, "DATABASE_NOT_FOUND"],
      [{ column: "sales.main.category" }, "COLUMN_NOT_FOUND"],
      [{ schema: "sales", column: "main.category" }, "DATABASE_NOT_FOUND"],
      [{ table_name: "sales" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: 1 }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "category", distinct: "yes" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "category", distinct: 1 }, "VALIDATION_ERROR"],
      [{ table: ["sales"] }, "VALIDATION_ERROR"],
      [{ table: "   ", tableName: "sales" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "   ", col: "category" }, "VALIDATION_ERROR"],
      [{ table: '""', tableName: "sales" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", column: '""', col: "category" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", schema: "   ", db: "main" }, "INVALID_IDENTIFIER"],
    ] as const) {
      const res = await callMcp("sqlite_stats_count", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    const directMapCond = (await directTools.get("sqlite_stats_basic")?.({
      table: "sales",
      column: "price",
      conditions: new Map([["category", "office"]]),
    })) as { success: boolean; code?: string };
    expect(directMapCond.success).toBe(false);
    expect(directMapCond.code).toBe("VALIDATION_ERROR");

    // 2. Dirty containers, non-plain prototypes, Symbols, and own __proto__ fail in BOTH Direct MCP and Code Mode
    const dirtyArr = Object.assign(["sales", "price"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["sales"]), { extra: 1 });
    const dirtyMap = Object.assign(
      new Map([
        ["table", "sales"],
        ["column", "price"],
      ]),
      { extra: 1 },
    );
    const symObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "price",
      [Symbol("k")]: 1,
    };
    const protoBasic = JSON.parse(
      '{"table":"sales","column":"price","__proto__":{"polluted":true}}',
    ) as unknown;
    const protoCount = JSON.parse(
      '{"table":"sales","__proto__":{"polluted":true}}',
    ) as unknown;
    const ctorBasic = {
      table: "sales",
      column: "price",
      constructor: "polluted",
    };
    const prototypeCount = {
      table: "sales",
      prototype: "polluted",
    };
    const cyclicBasic: Record<string, unknown> = {
      table: "sales",
      column: "price",
    };
    cyclicBasic["conditions"] = cyclicBasic;

    const basicDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_basic");
    const countDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_count");

    for (const [toolName, def, protoInput] of [
      ["sqlite_stats_basic", basicDef, protoBasic],
      ["sqlite_stats_count", countDef, protoCount],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of [
        Object.create({ table: "sales", column: "price" }),
        new Error("boom"),
        new URL("https://example.com"),
        dirtyArr,
        dirtySet,
        dirtyMap,
        symObj,
        protoInput,
        ctorBasic,
        prototypeCount,
        cyclicBasic,
      ]) {
        const directRes = (await directFn?.(dirtyInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toContain("received symbol");

        const cmRes = (await def?.handler(dirtyInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toContain("received symbol");
      }
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );

    // 3. Code Mode retains positional, dotted-table splitting, swapped schema, snake_case, and coercions
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);
    const statsApi = api.stats as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;

    const cmBasicDotted = (await statsApi["statsBasic"]?.({
      table: "main.sales.price",
    })) as { success: boolean; stats?: { count: number } };
    expect(cmBasicDotted.success).toBe(true);
    expect(cmBasicDotted.stats?.count).toBe(4);

    const cmBasicSwapped = (await statsApi["statsBasic"]?.(
      "sales",
      "main",
      "price",
    )) as { success: boolean; stats?: { count: number } };
    expect(cmBasicSwapped.success).toBe(true);
    expect(cmBasicSwapped.stats?.count).toBe(4);

    const cmCountSchemaDotted = (await statsApi["statsCount"]?.({
      schema: "main",
      table: "sales.category",
      distinct: "yes",
    })) as { success: boolean; count?: number; distinct?: boolean };
    expect(cmCountSchemaDotted.success).toBe(true);
    expect(cmCountSchemaDotted.count).toBe(2);
    expect(cmCountSchemaDotted.distinct).toBe(true);

    const cmCountSwapped = (await statsApi["statsCount"]?.(
      "sales",
      "main",
      1,
    )) as { success: boolean; count?: number; distinct?: boolean };
    expect(cmCountSwapped.success).toBe(true);
    expect(cmCountSwapped.count).toBe(5);
    expect(cmCountSwapped.distinct).toBe(false);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 1 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes direct MCP calls and Code Mode positional calls consistently", async () => {
      const adapter: SqliteAdapterType =
        backend === "native"
          ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_orders (id INTEGER PRIMARY KEY, tier TEXT, amount REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_orders (id, tier, amount) VALUES (1, 'gold', 100.0), (2, 'gold', 200.0), (3, 'silver', 50.0), (4, NULL, NULL)",
        );

        const server = new McpServer({
          name: `stats1-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        adapter.registerTools(server, {
          raw: "stats,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["stats"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });
        const client = new Client({ name: "parity-client", version: "1.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const directBasic = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_basic",
              arguments: {
                table: "parity_orders",
                column: "amount",
                conditions: [{ column: "tier", operator: "=", value: "gold" }],
              },
            }),
          );
          expect(directBasic).toMatchObject({
            success: true,
            column: "amount",
            stats: { count: 2, sum: 300, avg: 150, min: 100, max: 200, range: 100 },
          });

          const directNoSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_count",
              arguments: { table: "parity_orders", column: "main" },
            }),
          );
          expect(directNoSwap).toMatchObject({
            success: false,
            code: "COLUMN_NOT_FOUND",
          });

          const directCountDistinct = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_count",
              arguments: {
                table: "parity_orders",
                column: "tier",
                distinct: true,
              },
            }),
          );
          expect(directCountDistinct).toEqual({
            success: true,
            count: 2,
            distinct: true,
          });

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const statsApi = api.stats as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;

          const cmBasic = (await statsApi["statsBasic"]?.(
            "parity_orders",
            "amount",
            { tier: "gold" },
          )) as { success: boolean; stats?: { sum: number } };
          expect(cmBasic.success).toBe(true);
          expect(cmBasic.stats?.sum).toBe(300);

          const cmCount = (await statsApi["statsCount"]?.(
            "parity_orders",
            "tier",
            "yes",
          )) as { success: boolean; count?: number; distinct?: boolean };
          expect(cmCount).toEqual({
            success: true,
            count: 2,
            distinct: true,
          });

          // Attached database parity across Native + WASM (Direct MCP + Code Mode)
          await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_p1");
          await adapter.executeWriteQuery(
            "CREATE TABLE aux_p1.aux_orders (id INTEGER PRIMARY KEY, tier TEXT, amount REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO aux_p1.aux_orders (tier, amount) VALUES ('vip', 40.0), ('vip', 60.0), ('std', 10.0)",
          );

          const auxDirectBasic = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_basic",
              arguments: {
                schema: "aux_p1",
                table: "aux_orders",
                column: "amount",
                conditions: [{ column: "tier", operator: "=", value: "vip" }],
              },
            }),
          );
          expect(auxDirectBasic).toEqual({
            success: true,
            column: "amount",
            stats: { count: 2, sum: 100, avg: 50, min: 40, max: 60, range: 20 },
          });

          const auxDirectCount = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_count",
              arguments: {
                schema: "aux_p1",
                table: "aux_orders",
                column: "tier",
                distinct: true,
              },
            }),
          );
          expect(auxDirectCount).toEqual({
            success: true,
            count: 2,
            distinct: true,
          });

          const auxCmBasic = (await statsApi["statsBasic"]?.(
            "aux_p1",
            "aux_orders",
            "amount",
          )) as { success: boolean; stats?: { sum: number } };
          expect(auxCmBasic.success).toBe(true);
          expect(auxCmBasic.stats?.sum).toBe(110);
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        await adapter.disconnect();
      }
    });
  },
);
