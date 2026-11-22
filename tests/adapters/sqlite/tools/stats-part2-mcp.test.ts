/**
 * Stats Part 2 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_group_by` and `sqlite_stats_histogram`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in, zero defaults/nulls)
 * - MCP `tools/call` preservation of table/column/groupBy/stat/order/limit/buckets/schema/where
 *   aliases and `<` / `>` filters
 * - Edge cases: NULL group keys, count without valueColumn & on TEXT columns, empty result sets,
 *   all-equal (`min === max`) histogram values, `buckets: 1` & `buckets: 100`, negative/float
 *   bucket sum inclusivity, FTS5 & pure-text VIEW non-numeric rejection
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
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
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

describe("Stats Tools Part 2 (Group By & Histogram MCP Transport)", () => {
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

    mcpServer = new McpServer({ name: "test-stats-part2", version: "1.0.0" });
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

  it("should expose strict tools/list schemas over MCP without required primary lock-in", async () => {
    const listed = await client.listTools();
    const groupByTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_group_by",
    );
    assertNoDefaultOrNullSchema(groupByTool?.inputSchema);
    expect(groupByTool?.inputSchema.additionalProperties).toBe(false);
    expect(groupByTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(groupByTool?.inputSchema.properties ?? {}).length).toBe(
      47,
    );

    const histTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_histogram",
    );
    assertNoDefaultOrNullSchema(histTool?.inputSchema);
    expect(histTool?.inputSchema.additionalProperties).toBe(false);
    expect(histTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(histTool?.inputSchema.properties ?? {}).length).toBe(29);
  });

  it("should accept documented aliases without default clobbering, schema disambiguation, NULL group keys, and < / > filters over MCP tools/call", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (category TEXT, price REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales VALUES ('shadow', 9999.0)",
    );

    // GroupBy with full aliases (tbl, field, by, operation, sortBy, dir, maxGroups, db, where with < and >)
    const gbAliases = await callMcp("sqlite_stats_group_by", {
      tbl: "sales",
      field: "price",
      by: "category",
      operation: "sum",
      sortBy: "value",
      dir: "asc",
      maxGroups: 1,
      db: "main",
      where: "price > 20 AND id < 5",
    });
    assertNoUndefinedValues(gbAliases);
    expect(gbAliases).toEqual({
      success: true,
      statistic: "sum",
      rowCount: 1,
      results: [{ category: "electronics", _mcp_stat_value: 75 }],
    });

    // GroupBy count without valueColumn (includes NULL group key) and on TEXT valueColumn
    const gbCountNullKey = await callMcp("sqlite_stats_group_by", {
      tableName: "sales",
      groupColumn: "category",
      schema: "main",
      orderBy: "value",
      orderDirection: "desc",
    });
    assertNoUndefinedValues(gbCountNullKey);
    expect(gbCountNullKey["success"]).toBe(true);
    expect(gbCountNullKey["statistic"]).toBe("count");
    expect(gbCountNullKey["rowCount"]).toBe(3);
    const nullGroup = Array.isArray(gbCountNullKey["results"])
      ? gbCountNullKey["results"].find(
          (r) => isRecord(r) && r["category"] === null,
        )
      : undefined;
    expect(nullGroup).toEqual({ category: null, _mcp_stat_value: 1 });

    const gbCountTextCol = await callMcp("sqlite_stats_group_by", {
      name: "sales",
      columnName: "product",
      group: "category",
      aggregation: "count",
      database: "main",
    });
    expect(gbCountTextCol["success"]).toBe(true);
    expect(gbCountTextCol["rowCount"]).toBe(3);

    // GroupBy table derived from qualified column when table is genuinely omitted
    const gbColDerived = await callMcp("sqlite_stats_group_by", {
      valueColumn: "main.sales.price",
      groupByColumn: "category",
      stat: "sum",
    });
    expect(gbColDerived["success"]).toBe(true);
    expect(gbColDerived["rowCount"]).toBe(3);

    // Histogram with tableName/columnName/numBuckets/bins aliases
    const histAliases = await callMcp("sqlite_stats_histogram", {
      tableName: "sales",
      columnName: "price",
      numBuckets: 4,
      alias: "main",
      whereClause: "price >= 25 AND price <= 200",
    });
    assertNoUndefinedValues(histAliases);
    expect(histAliases["success"]).toBe(true);
    expect(histAliases["column"]).toBe("price");
    const histBuckets = Array.isArray(histAliases["buckets"])
      ? histAliases["buckets"]
      : [];
    expect(histBuckets.length).toBe(4);
    expect(
      histBuckets.reduce(
        (sum: number, b) =>
          sum + (isRecord(b) && typeof b["count"] === "number" ? b["count"] : 0),
        0,
      ),
    ).toBe(4);

    // Histogram table derived from qualified column when table is genuinely omitted
    const histColDerived = await callMcp("sqlite_stats_histogram", {
      column: "main.sales.price",
      bins: 2,
    });
    expect(histColDerived["success"]).toBe(true);
    expect(
      Array.isArray(histColDerived["buckets"])
        ? histColDerived["buckets"].length
        : 0,
    ).toBe(2);

    // Code Mode trailing `{ operation: "sum" }` vs `{ operation: "insert" }` WHERE map
    await adapter.executeWriteQuery(
      "CREATE TABLE audit_ops (grp TEXT, operation TEXT, latency REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO audit_ops VALUES ('A', 'insert', 10), ('A', 'delete', 90), ('B', 'insert', 20)",
    );
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-part2-op",
    });
    const statsApi = api.createSandboxBindings()["stats"] as Record<
      string,
      (...args: unknown[]) => Promise<unknown>
    >;
    const cmOpStat = (await statsApi["statsGroupBy"]?.("sales", "price", {
      groupBy: "category",
      operation: "sum",
      schema: "main",
    })) as { success: boolean; statistic: string };
    expect(cmOpStat.success).toBe(true);
    expect(cmOpStat.statistic).toBe("sum");

    const cmOpCond = (await statsApi["statsGroupBy"]?.(
      "audit_ops",
      "latency",
      "grp",
      "sum",
      { operation: "insert" },
    )) as { success: boolean; results: Record<string, unknown>[] };
    expect(cmOpCond.success).toBe(true);
    expect(
      cmOpCond.results.find((r) => r["grp"] === "A")?.["_mcp_stat_value"],
    ).toBe(10);
  });

  it("should handle histogram & group_by boundary shapes and reject FTS5 / pure-text VIEW non-numeric columns", async () => {
    // Zero-row filter results
    const emptyGb = await callMcp("sqlite_stats_group_by", {
      table: "sales",
      valueColumn: "price",
      groupByColumn: "category",
      stat: "avg",
      whereClause: "price > 100000",
    });
    assertNoUndefinedValues(emptyGb);
    expect(emptyGb).toEqual({
      success: true,
      statistic: "avg",
      rowCount: 0,
      results: [],
    });

    const emptyHist = await callMcp("sqlite_stats_histogram", {
      table: "sales",
      column: "price",
      whereClause: "price < 0",
    });
    assertNoUndefinedValues(emptyHist);
    expect(emptyHist).toEqual({
      success: true,
      column: "price",
      range: { min: 0, max: 0 },
      bucketSize: 0,
      buckets: [],
    });

    // All-NULL values in histogram -> empty buckets
    const allNullHist = await callMcp("sqlite_stats_histogram", {
      table: "sales",
      column: "price",
      conditions: [{ column: "id", operator: "=", value: 5 }],
    });
    expect(allNullHist["buckets"]).toEqual([]);

    // Uniform values (min === max -> single bucket with full non-null count)
    const uniformHist = await callMcp("sqlite_stats_histogram", {
      table: "sales",
      column: "price",
      buckets: 10,
      conditions: [{ column: "category", operator: "=", value: "office" }],
    });
    assertNoUndefinedValues(uniformHist);
    expect(uniformHist).toEqual({
      success: true,
      column: "price",
      range: { min: 200, max: 200 },
      bucketSize: 0,
      buckets: [{ bucket: 0, min: 200, max: 200, count: 2 }],
    });

    // Negative + floating-point values across buckets: 1 and buckets: 100 (exact max included)
    await adapter.executeWriteQuery("CREATE TABLE temps (reading REAL)");
    await adapter.executeWriteQuery(
      "INSERT INTO temps VALUES (-40.5), (-12.25), (0.0), (18.75), (37.5)",
    );
    for (const bucketCount of [1, 100]) {
      const res = await callMcp("sqlite_stats_histogram", {
        table: "temps",
        column: "reading",
        buckets: bucketCount,
      });
      assertNoUndefinedValues(res);
      expect(res["success"]).toBe(true);
      const bkts = Array.isArray(res["buckets"]) ? res["buckets"] : [];
      expect(bkts.length).toBe(bucketCount);
      const total = bkts.reduce(
        (sum: number, b) =>
          sum + (isRecord(b) && typeof b["count"] === "number" ? b["count"] : 0),
        0,
      );
      expect(total).toBe(5);
      const lastBucket = bkts[bkts.length - 1];
      expect(isRecord(lastBucket) ? lastBucket["count"] : 0).toBeGreaterThanOrEqual(1);
    }

    // FTS5 text vs numeric UNINDEXED and VIEW pure-text vs numeric expression
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, score UNINDEXED)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, body, score) VALUES ('alpha', 'g1', 10), ('beta', 'g1', 30)",
    );

    for (const badFtsCall of [
      callMcp("sqlite_stats_group_by", {
        table: "docs_fts",
        valueColumn: "title",
        groupByColumn: "body",
        stat: "sum",
      }),
      callMcp("sqlite_stats_group_by", {
        table: "docs_fts",
        valueColumn: "title",
        groupByColumn: "body",
        stat: "avg",
        whereClause: "score > 999",
      }),
      callMcp("sqlite_stats_histogram", {
        table: "docs_fts",
        column: "title",
        buckets: 4,
      }),
      callMcp("sqlite_stats_histogram", {
        table: "docs_fts",
        column: "title",
        whereClause: "score > 999",
      }),
    ]) {
      const errRes = await badFtsCall;
      assertNoUndefinedValues(errRes);
      expect(errRes["success"]).toBe(false);
      expect(errRes["code"]).toBe("VALIDATION_ERROR");
    }

    const ftsGbCountOk = await callMcp("sqlite_stats_group_by", {
      table: "docs_fts",
      valueColumn: "title",
      groupByColumn: "body",
      stat: "count",
    });
    expect(ftsGbCountOk["success"]).toBe(true);

    const ftsGbSumScoreOk = await callMcp("sqlite_stats_group_by", {
      table: "docs_fts",
      valueColumn: "score",
      groupByColumn: "body",
      stat: "sum",
    });
    expect(ftsGbSumScoreOk["success"]).toBe(true);
    expect(ftsGbSumScoreOk["results"]).toEqual([
      { body: "g1", _mcp_stat_value: 40 },
    ]);

    const ftsHistScoreOk = await callMcp("sqlite_stats_histogram", {
      table: "docs_fts",
      column: "score",
      buckets: 2,
    });
    expect(ftsHistScoreOk["success"]).toBe(true);

    await adapter.executeWriteQuery(
      "CREATE VIEW v_sales_expr AS SELECT category, UPPER(product) AS upper_prod, price * 2 AS doubled_price FROM sales",
    );
    const viewGbTextErr = await callMcp("sqlite_stats_group_by", {
      table: "v_sales_expr",
      valueColumn: "upper_prod",
      groupByColumn: "category",
      stat: "min",
    });
    expect(viewGbTextErr["success"]).toBe(false);
    expect(viewGbTextErr["code"]).toBe("VALIDATION_ERROR");

    const viewHistTextErr = await callMcp("sqlite_stats_histogram", {
      table: "v_sales_expr",
      column: "upper_prod",
    });
    expect(viewHistTextErr["success"]).toBe(false);
    expect(viewHistTextErr["code"]).toBe("VALIDATION_ERROR");

    const viewGbNumOk = await callMcp("sqlite_stats_group_by", {
      table: "v_sales_expr",
      valueColumn: "doubled_price",
      groupByColumn: "category",
      stat: "sum",
      whereClause: "category = 'electronics'",
    });
    expect(viewGbNumOk["success"]).toBe(true);
    expect(viewGbNumOk["results"]).toEqual([
      { category: "electronics", _mcp_stat_value: 150 },
    ]);

    const viewHistNumOk = await callMcp("sqlite_stats_histogram", {
      table: "v_sales_expr",
      column: "doubled_price",
      buckets: 2,
    });
    expect(viewHistNumOk["success"]).toBe(true);

    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (grp, val)");
    const dynGbOk = await callMcp("sqlite_stats_group_by", {
      table: "dyn_empty",
      valueColumn: "val",
      groupByColumn: "grp",
      stat: "sum",
    });
    expect(dynGbOk["success"]).toBe(true);
    expect(dynGbOk["results"]).toEqual([]);

    const dynHistOk = await callMcp("sqlite_stats_histogram", {
      table: "dyn_empty",
      column: "val",
    });
    expect(dynHistOk["success"]).toBe(true);
    expect(dynHistOk["buckets"]).toEqual([]);
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and strict validation errors", async () => {
    for (const [toolName, baseArgs, colKey] of [
      [
        "sqlite_stats_group_by",
        {
          table: "sales",
          valueColumn: "price",
          groupByColumn: "category",
          stat: "sum",
        },
        "valueColumn",
      ],
      [
        "sqlite_stats_histogram",
        { table: "sales", column: "price", buckets: 4 },
        "column",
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
        [colKey]: "no_such_col",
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
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    // 1. Direct MCP rejects argument swapping, dotted-table splitting, snake_case, containers, and scalar coercions
    for (const [args, expectedCode] of [
      [{ table: "main.sales.category" }, "TABLE_NOT_FOUND"],
      [{ table: "sales.category" }, "TABLE_NOT_FOUND"],
      [{ table: "sales.main", groupByColumn: "category" }, "TABLE_NOT_FOUND"],
      [{ table: '"sales"."main"', groupByColumn: "category" }, "TABLE_NOT_FOUND"],
      [{ table: "sales", valueColumn: "main", groupByColumn: "category" }, "COLUMN_NOT_FOUND"],
      [
        { schema: "sales", table: "main", groupByColumn: "category" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { schema: "main", table: "sales.category" },
        "TABLE_NOT_FOUND",
      ],
      [{ table_name: "sales", group_by_column: "category" }, "VALIDATION_ERROR"],
      [{ table: ["sales"], groupByColumn: "category" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", valueColumn: 1 }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", stat: "mean" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", stat: "cnt" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", stat: " sum " }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", orderBy: "VALUE" }, "VALIDATION_ERROR"],
      [
        { table: "sales", groupByColumn: "category", orderDirection: "ascending" },
        "VALIDATION_ERROR",
      ],
      [{ table: "sales", groupByColumn: "category", limit: "2" }, "VALIDATION_ERROR"],
      [{ valueColumn: "sales.main.price", groupByColumn: "category", stat: "sum" }, "COLUMN_NOT_FOUND"],
      [{ groupByColumn: "sales.main.category" }, "COLUMN_NOT_FOUND"],
      [{ table: "   ", tableName: "sales", groupByColumn: "category" }, "VALIDATION_ERROR"],
      [{ table: '""', tableName: "sales", groupByColumn: "category" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", valueColumn: "   ", col: "price", groupByColumn: "category" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "   ", by: "category" }, "VALIDATION_ERROR"],
      [{ table: "sales", valueColumn: "price", groupByColumn: "category", stat: "   ", agg: "sum" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", orderBy: "   ", sort: "value" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", orderDirection: "   ", sort: "asc" }, "VALIDATION_ERROR"],
      [{ table: "sales", groupByColumn: "category", schema: "   ", db: "main" }, "INVALID_IDENTIFIER"],
    ] as const) {
      const res = await callMcp("sqlite_stats_group_by", args);
      const argLabel = JSON.stringify(args, (_k, v: unknown) =>
        typeof v === "bigint" ? `${v.toString()}n` : v,
      );
      expect(res["success"], argLabel).toBe(false);
      expect(res["code"], argLabel).toBe(expectedCode);
    }

    for (const [args, expectedCode] of [
      [{ table: "main.sales.price" }, "VALIDATION_ERROR"],
      [{ table: "sales.price" }, "VALIDATION_ERROR"],
      [{ table: "sales.main", column: "price" }, "TABLE_NOT_FOUND"],
      [{ table: '"sales"."main"', column: "price" }, "TABLE_NOT_FOUND"],
      [{ table: "main", column: "sales.price" }, "TABLE_NOT_FOUND"],
      [{ schema: "sales", table: "main", column: "price" }, "DATABASE_NOT_FOUND"],
      [{ schema: "main", table: "sales.price" }, "VALIDATION_ERROR"],
      [{ schema: "main", table: "sales.price", column: "price" }, "TABLE_NOT_FOUND"],
      [{ column: "sales.main.price" }, "COLUMN_NOT_FOUND"],
      [{ table_name: "sales", column_name: "price" }, "VALIDATION_ERROR"],
      [{ table: ["sales"], column: "price" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "price", buckets: "2" }, "VALIDATION_ERROR"],
      [{ table: "   ", tableName: "sales", column: "price" }, "VALIDATION_ERROR"],
      [{ table: '""', tableName: "sales", column: "price" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", column: "   ", col: "price" }, "VALIDATION_ERROR"],
      [{ column: "   ", col: "sales.price" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "price", schema: "   ", db: "main" }, "INVALID_IDENTIFIER"],
    ] as const) {
      const res = await callMcp("sqlite_stats_histogram", args);
      const argLabel = JSON.stringify(args);
      expect(res["success"], argLabel).toBe(false);
      expect(res["code"], argLabel).toBe(expectedCode);
    }

    const directBigIntBuckets = (await directTools.get("sqlite_stats_histogram")?.({
      table: "sales",
      column: "price",
      buckets: 2n,
    })) as { success: boolean; code?: string };
    expect(directBigIntBuckets.success).toBe(false);
    expect(directBigIntBuckets.code).toBe("VALIDATION_ERROR");

    for (const blankSortArgs of [
      { table: "sales", groupByColumn: "category", orderBy: "   ", sort: "value" },
      { table: "sales", groupByColumn: "category", orderDirection: "   ", sort: "asc" },
    ]) {
      const res = (await directTools.get("sqlite_stats_group_by")?.(
        blankSortArgs,
      )) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    }

    // Literal dotted column `"main.price"` resolves without swapped-schema interference in Direct MCP
    await adapter.executeWriteQuery(
      'CREATE TABLE lit_dots (id INTEGER PRIMARY KEY, "main.cat" TEXT, "main.price" REAL)',
    );
    await adapter.executeWriteQuery(
      "INSERT INTO lit_dots VALUES (1, 'A', 10.0), (2, 'A', 20.0)",
    );
    const litGb = await callMcp("sqlite_stats_group_by", {
      valueColumn: "lit_dots.main.price",
      groupByColumn: "main.cat",
      stat: "sum",
    });
    expect(litGb["success"]).toBe(true);
    expect(litGb["results"]).toEqual([{ "main.cat": "A", _mcp_stat_value: 30 }]);

    const litHist = await callMcp("sqlite_stats_histogram", {
      column: "lit_dots.main.price",
      buckets: 2,
    });
    expect(litHist["success"]).toBe(true);
    expect(litHist["column"]).toBe("main.price");

    const directMapCond = (await directTools.get("sqlite_stats_group_by")?.({
      table: "sales",
      groupByColumn: "category",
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
      groupByColumn: "category",
      [Symbol("k")]: 1,
    };
    const protoGroupBy = JSON.parse(
      '{"table":"sales","groupByColumn":"category","__proto__":{"polluted":true}}',
    ) as unknown;
    const protoHist = JSON.parse(
      '{"table":"sales","column":"price","__proto__":{"polluted":true}}',
    ) as unknown;
    const ctorInput = {
      table: "sales",
      column: "price",
      groupByColumn: "category",
      constructor: "polluted",
    };
    const prototypeInput = {
      table: "sales",
      column: "price",
      groupByColumn: "category",
      prototype: "polluted",
    };
    const cyclicInput: Record<string, unknown> = {
      table: "sales",
      column: "price",
      groupByColumn: "category",
    };
    cyclicInput["conditions"] = cyclicInput;

    const groupByDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_group_by");
    const histDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_histogram");

    for (const [toolName, def, protoInput] of [
      ["sqlite_stats_group_by", groupByDef, protoGroupBy],
      ["sqlite_stats_histogram", histDef, protoHist],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of [
        null,
        undefined,
        Object.create({ table: "sales", column: "price" }),
        new Error("boom"),
        new URL("https://example.com"),
        dirtyArr,
        dirtySet,
        dirtyMap,
        symObj,
        protoInput,
        ctorInput,
        prototypeInput,
        cyclicInput,
      ]) {
        const directRes = (await directFn?.(dirtyInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);

        const cmRes = (await def?.handler(dirtyInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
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

    const cmGbDotted = (await statsApi["statsGroupBy"]?.({
      table: "sales.category",
      stat: "cnt",
      orderDirection: "ascending",
      limit: "2",
    })) as { success: boolean; statistic?: string; rowCount?: number };
    expect(cmGbDotted.success).toBe(true);
    expect(cmGbDotted.statistic).toBe("count");
    expect(cmGbDotted.rowCount).toBe(2);

    const cmGbSwapped = (await statsApi["statsGroupBy"]?.(
      "sales",
      "main",
      "category",
    )) as { success: boolean; rowCount?: number };
    expect(cmGbSwapped.success).toBe(true);
    expect(cmGbSwapped.rowCount).toBe(3);

    const cmHistDotted = (await statsApi["statsHistogram"]?.({
      table: "main.sales.price",
      bins: "2",
    })) as { success: boolean; buckets?: unknown[] };
    expect(cmHistDotted.success).toBe(true);
    expect(cmHistDotted.buckets).toHaveLength(2);

    const cmHistSwapped = (await statsApi["statsHistogram"]?.(
      "sales",
      "main",
      "price",
      2n,
    )) as { success: boolean; buckets?: unknown[] };
    expect(cmHistSwapped.success).toBe(true);
    expect(cmHistSwapped.buckets).toHaveLength(2);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 2 E2E MCP + Code Mode Parity (%s)",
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
          name: `stats2-${backend}`,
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
          const directGb = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_group_by",
              arguments: {
                table: "parity_orders",
                valueColumn: "amount",
                groupByColumn: "tier",
                stat: "sum",
                orderBy: "value",
                orderDirection: "desc",
                conditions: [{ column: "tier", operator: "IS NOT", value: null }],
              },
            }),
          );
          expect(directGb).toEqual({
            success: true,
            statistic: "sum",
            rowCount: 2,
            results: [
              { tier: "gold", _mcp_stat_value: 300 },
              { tier: "silver", _mcp_stat_value: 50 },
            ],
          });

          const directNoSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_group_by",
              arguments: {
                table: "parity_orders.main",
                groupByColumn: "tier",
              },
            }),
          );
          expect(directNoSwap).toMatchObject({
            success: false,
            code: "TABLE_NOT_FOUND",
          });

          const directHist = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_histogram",
              arguments: {
                table: "parity_orders",
                column: "amount",
                buckets: 2,
              },
            }),
          );
          expect(directHist["success"]).toBe(true);
          expect(directHist["column"]).toBe("amount");
          expect(directHist["range"]).toEqual({ min: 50, max: 200 });
          expect(
            Array.isArray(directHist["buckets"])
              ? directHist["buckets"].length
              : 0,
          ).toBe(2);

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const statsApi = api.stats as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;

          const cmGb = (await statsApi["statsGroupBy"]?.(
            "parity_orders",
            "amount",
            "tier",
            "sum",
            { tier: "gold" },
          )) as {
            success: boolean;
            rowCount?: number;
            results?: Record<string, unknown>[];
          };
          expect(cmGb).toEqual({
            success: true,
            statistic: "sum",
            rowCount: 1,
            results: [{ tier: "gold", _mcp_stat_value: 300 }],
          });

          const cmHist = (await statsApi["statsHistogram"]?.(
            "parity_orders.amount",
            2,
          )) as {
            success: boolean;
            column?: string;
            buckets?: { count: number }[];
          };
          expect(cmHist.success).toBe(true);
          expect(cmHist.column).toBe("amount");
          expect(cmHist.buckets).toHaveLength(2);
          expect(cmHist.buckets?.reduce((s, b) => s + b.count, 0)).toBe(3);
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
