/**
 * Stats Part 3 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_percentile` and `sqlite_stats_correlation`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   zero defaults/nulls, no field-level default clobbering)
 * - MCP `tools/call` preservation of table/column/percentiles/x/y/columns/schema/where aliases
 *   and `<` / `>` filters
 * - Edge cases: default `[25, 50, 75]` & `[0, ..., 99.9, 100]` percentiles, single-row & empty
 *   result sets, NULL pairwise handling, self-correlation (`1`), negative correlation (`-1`),
 *   zero-variance (`correlation: null` without `NaN` or `undefined` properties), `n < 2`
 *   insufficient points, and FTS5 / pure-text VIEW dynamic non-numeric rejection
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 * - Strict `context.isCodeMode === true` gating (direct MCP rejects Code Mode coercions,
 *   containers, snake_case, dotted-table splitting, and argument swapping)
 * - Native & WASM E2E MCP + Code Mode parity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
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

describe("Stats Tools Part 3 (Percentile & Correlation MCP Transport)", () => {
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
      (1, 'A', 'electronics', 10.0, 100),
      (2, 'B', 'electronics', 20.0, 80),
      (3, 'C', 'office', 30.0, 60),
      (4, 'D', 'office', 40.0, 40),
      (5, 'NullPrice', NULL, NULL, 999),
      (6, 'NullQty', 'office', 50.0, NULL)
    `);

    directTools = new Map();
    const context: RequestContext = {
      timestamp: new Date(),
      requestId: "test-part3",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context));
    }

    mcpServer = new McpServer({ name: "test-stats-part3", version: "1.0.0" });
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
    const pctTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_percentile",
    );
    assertNoDefaultOrNullSchema(pctTool?.inputSchema);
    expect(pctTool?.inputSchema.additionalProperties).toBe(false);
    expect(pctTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(pctTool?.inputSchema.properties ?? {}).length).toBe(28);

    const corrTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_correlation",
    );
    assertNoDefaultOrNullSchema(corrTool?.inputSchema);
    expect(corrTool?.inputSchema.additionalProperties).toBe(false);
    expect(corrTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(corrTool?.inputSchema.properties ?? {}).length).toBe(37);
  });

  it("should accept documented aliases, default quartiles, < / > filters, schema disambiguation, and Code Mode calls over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (price REAL, quantity INTEGER)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales VALUES (9999.0, 1), (8888.0, 2)",
    );

    // Percentile with omitted percentiles (default [25, 50, 75]) + aliases + db: "main"
    const defaultPct = await callMcp("sqlite_stats_percentile", {
      tableName: "sales",
      field: "price",
      db: "main",
    });
    assertNoUndefinedValues(defaultPct);
    expect(defaultPct).toEqual({
      success: true,
      column: "price",
      count: 5,
      percentiles: [
        { percentile: 25, value: 20 },
        { percentile: 50, value: 30 },
        { percentile: 75, value: 40 },
      ],
    });

    // Percentile with 0, 100, fractional 99.9, p alias, and < / > where filter
    const boundPct = await callMcp("sqlite_stats_percentile", {
      tbl: "sales",
      valueColumn: "price",
      p: [0, 25, 50, 75, 90, 95, 99, 99.9, 100],
      database: "main",
      where: "price > 10 AND price < 50",
    });
    assertNoUndefinedValues(boundPct);
    expect(boundPct["success"]).toBe(true);
    expect(boundPct["count"]).toBe(3);
    expect(boundPct["percentiles"]).toEqual([
      { percentile: 0, value: 20 },
      { percentile: 25, value: 20 },
      { percentile: 50, value: 30 },
      { percentile: 75, value: 40 },
      { percentile: 90, value: 40 },
      { percentile: 95, value: 40 },
      { percentile: 99, value: 40 },
      { percentile: 99.9, value: 40 },
      { percentile: 100, value: 40 },
    ]);

    // Table derived from qualified column when table is genuinely omitted over MCP
    const dottedPct = await callMcp("sqlite_stats_percentile", {
      column: "main.sales.price",
      quantiles: [0, 100],
    });
    expect(dottedPct["percentiles"]).toEqual([
      { percentile: 0, value: 10 },
      { percentile: 100, value: 50 },
    ]);

    // Correlation with aliases (tbl, xColumn, yColumn, alias, where) + pairwise NULL exclusion
    // Rows 1..4 have paired non-null (price, quantity) = (10,100), (20,80), (30,60), (40,40) -> exact r = -1
    // Row 5 (price=NULL) and Row 6 (quantity=NULL) are excluded pairwise -> n = 4
    const negCorr = await callMcp("sqlite_stats_correlation", {
      tbl: "sales",
      xColumn: "price",
      yColumn: "quantity",
      alias: "main",
      where: "id > 0 AND id < 10",
    });
    assertNoUndefinedValues(negCorr);
    expect(negCorr).toEqual({
      success: true,
      column1: "price",
      column2: "quantity",
      n: 4,
      sampleSize: 4,
      correlation: -1,
      strength: "very strong",
      direction: "negative",
    });

    // Correlation with columns tuple + self-correlation -> r = 1 (n = 5 non-null prices!)
    const selfCorr = await callMcp("sqlite_stats_correlation", {
      tableName: "sales",
      columns: ["price", "price"],
      schema: "main",
    });
    assertNoUndefinedValues(selfCorr);
    expect(selfCorr).toEqual({
      success: true,
      column1: "price",
      column2: "price",
      n: 5,
      sampleSize: 5,
      correlation: 1,
      strength: "very strong",
      direction: "positive",
    });

    // Attached database explicit schema + table-prefixed columns (table genuinely omitted) + Code Mode bindings
    await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_stats");
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_stats.aux_sales (x REAL, y REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_stats.aux_sales VALUES (1, 2), (2, 4), (3, 6)",
    );
    const auxCorr = await callMcp("sqlite_stats_correlation", {
      schema: "aux_stats",
      column1: "aux_sales.x",
      column2: "aux_sales.y",
    });
    expect(auxCorr["correlation"]).toBe(1);
    expect(auxCorr["n"]).toBe(3);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-part3-cm",
      isCodeMode: true,
    });
    const statsBindings = api.createSandboxBindings()["stats"];
    if (isRecord(statsBindings)) {
      const pctFn = statsBindings["statsPercentile"];
      if (typeof pctFn === "function") {
        const cmRes = await pctFn("aux_stats", "aux_sales", "x");
        expect(isRecord(cmRes) && cmRes["success"]).toBe(true);
        expect(isRecord(cmRes) ? cmRes["percentiles"] : undefined).toEqual([
          { percentile: 25, value: 1 },
          { percentile: 50, value: 2 },
          { percentile: 75, value: 3 },
        ]);

        const cmSwapped = await pctFn("aux_sales", "aux_stats", "x");
        expect(isRecord(cmSwapped) && cmSwapped["success"]).toBe(true);

        const cmBadPct = await pctFn("sales", "price", "bad_pct");
        expect(isRecord(cmBadPct) && cmBadPct["success"]).toBe(false);
        expect(isRecord(cmBadPct) ? cmBadPct["code"] : undefined).toBe(
          "VALIDATION_ERROR",
        );
      }
    }
  });

  it("should handle single-row, zero-row, constant/zero-variance columns, and reject FTS5 / pure-text VIEW non-numeric columns", async () => {
    // Single-row percentile
    const singlePct = await callMcp("sqlite_stats_percentile", {
      table: "sales",
      column: "price",
      percentiles: [0, 50, 100],
      whereClause: "id = 1",
    });
    assertNoUndefinedValues(singlePct);
    expect(singlePct).toEqual({
      success: true,
      column: "price",
      count: 1,
      percentiles: [
        { percentile: 0, value: 10 },
        { percentile: 50, value: 10 },
        { percentile: 100, value: 10 },
      ],
    });

    // Zero matching rows & all-NULL percentile -> value: null
    const emptyPct = await callMcp("sqlite_stats_percentile", {
      table: "sales",
      column: "price",
      percentiles: [25, 75],
      whereClause: "id = 5",
    });
    assertNoUndefinedValues(emptyPct);
    expect(emptyPct).toEqual({
      success: true,
      column: "price",
      count: 0,
      percentiles: [
        { percentile: 25, value: null },
        { percentile: 75, value: null },
      ],
    });

    // Insufficient paired observations (n = 1 and n = 0)
    const onePointCorr = await callMcp("sqlite_stats_correlation", {
      table: "sales",
      column1: "price",
      column2: "quantity",
      whereClause: "id = 1",
    });
    assertNoUndefinedValues(onePointCorr);
    expect(onePointCorr).toEqual({
      success: true,
      column1: "price",
      column2: "quantity",
      n: 1,
      sampleSize: 1,
      correlation: null,
      message: "Need at least 2 data points",
    });

    // Constant / zero-variance column -> correlation: null without NaN or undefined properties
    await adapter.executeWriteQuery(
      "CREATE TABLE const_metrics (const_col REAL, varying_col REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO const_metrics VALUES (42.0, 1.0), (42.0, 2.0), (42.0, 3.0)",
    );
    const zeroVarCorr = await callMcp("sqlite_stats_correlation", {
      table: "const_metrics",
      column1: "const_col",
      column2: "varying_col",
    });
    assertNoUndefinedValues(zeroVarCorr);
    expect(zeroVarCorr).toEqual({
      success: true,
      column1: "const_col",
      column2: "varying_col",
      n: 3,
      sampleSize: 3,
      correlation: null,
    });
    expect("strength" in zeroVarCorr).toBe(false);
    expect("direction" in zeroVarCorr).toBe(false);

    // FTS5 text vs numeric UNINDEXED and VIEW pure-text vs numeric expression
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body, score UNINDEXED)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, body, score) VALUES ('alpha', 'g1', 10), ('beta', 'g1', 30)",
    );

    for (const badFtsCall of [
      callMcp("sqlite_stats_percentile", {
        table: "docs_fts",
        column: "title",
        percentiles: [50],
      }),
      callMcp("sqlite_stats_percentile", {
        table: "docs_fts",
        column: "title",
        whereClause: "score > 999",
      }),
      callMcp("sqlite_stats_correlation", {
        table: "docs_fts",
        column1: "title",
        column2: "score",
      }),
      callMcp("sqlite_stats_correlation", {
        table: "docs_fts",
        column1: "score",
        column2: "title",
      }),
      callMcp("sqlite_stats_correlation", {
        table: "docs_fts",
        column1: "rowid",
        column2: "title",
        whereClause: "score > 999",
      }),
    ]) {
      const errRes = await badFtsCall;
      assertNoUndefinedValues(errRes);
      expect(errRes["success"]).toBe(false);
      expect(errRes["code"]).toBe("VALIDATION_ERROR");
    }

    const ftsPctScoreOk = await callMcp("sqlite_stats_percentile", {
      table: "docs_fts",
      column: "score",
      percentiles: [50],
    });
    expect(ftsPctScoreOk["success"]).toBe(true);
    expect(ftsPctScoreOk["percentiles"]).toEqual([{ percentile: 50, value: 10 }]);

    const ftsCorrScoreOk = await callMcp("sqlite_stats_correlation", {
      table: "docs_fts",
      column1: "rowid",
      column2: "score",
    });
    expect(ftsCorrScoreOk["success"]).toBe(true);
    expect(ftsCorrScoreOk["correlation"]).toBe(1);

    await adapter.executeWriteQuery(
      "CREATE VIEW v_sales_expr AS SELECT UPPER(product) AS upper_prod, price * 2 AS doubled_price, quantity AS qty FROM sales",
    );
    for (const badViewCall of [
      callMcp("sqlite_stats_percentile", {
        table: "v_sales_expr",
        column: "upper_prod",
      }),
      callMcp("sqlite_stats_correlation", {
        table: "v_sales_expr",
        column1: "upper_prod",
        column2: "doubled_price",
      }),
      callMcp("sqlite_stats_correlation", {
        table: "v_sales_expr",
        column1: "doubled_price",
        column2: "upper_prod",
      }),
    ]) {
      const errRes = await badViewCall;
      expect(errRes["success"]).toBe(false);
      expect(errRes["code"]).toBe("VALIDATION_ERROR");
    }

    const viewPctOk = await callMcp("sqlite_stats_percentile", {
      table: "v_sales_expr",
      column: "doubled_price",
      percentiles: [50],
    });
    expect(viewPctOk["success"]).toBe(true);
    expect(viewPctOk["percentiles"]).toEqual([{ percentile: 50, value: 60 }]);

    const viewCorrOk = await callMcp("sqlite_stats_correlation", {
      table: "v_sales_expr",
      column1: "doubled_price",
      column2: "qty",
    });
    expect(viewCorrOk["success"]).toBe(true);
    expect(viewCorrOk["correlation"]).toBe(-1);

    // Empty untyped table succeeds cleanly
    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (x, y)");
    const dynPctOk = await callMcp("sqlite_stats_percentile", {
      table: "dyn_empty",
      column: "x",
    });
    expect(dynPctOk["success"]).toBe(true);
    expect(dynPctOk["count"]).toBe(0);

    const dynCorrOk = await callMcp("sqlite_stats_correlation", {
      table: "dyn_empty",
      column1: "x",
      column2: "y",
    });
    expect(dynCorrOk["success"]).toBe(true);
    expect(dynCorrOk["n"]).toBe(0);

    // Reserved SQL keywords, embedded quotes, ties, negative/-0 values, Infinity exclusion, and INT64_MIN + (-0.5) overflow guard
    await adapter.executeWriteQuery(
      'CREATE TABLE "order" ("select" REAL, "val""q" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "order" VALUES (-10.0, 100.0), (-0.0, 50.0), (-0.0, 50.0), (10.0, 0.0), (9e999, 999.0)',
    );
    const kwPct = await callMcp("sqlite_stats_percentile", {
      table: "order",
      column: "select",
      percentiles: [-0, 50, 100],
    });
    assertNoUndefinedValues(kwPct);
    expect(kwPct).toEqual({
      success: true,
      column: "select",
      count: 4,
      percentiles: [
        { percentile: 0, value: -10 },
        { percentile: 50, value: 0 },
        { percentile: 100, value: 10 },
      ],
    });
    expect(
      Object.is(
        (kwPct["percentiles"] as { percentile: number; value: number }[])[1]
          ?.value,
        -0,
      ),
    ).toBe(false);

    const kwCorr = await callMcp("sqlite_stats_correlation", {
      table: "order",
      column1: "select",
      column2: 'val"q',
    });
    assertNoUndefinedValues(kwCorr);
    expect(kwCorr).toEqual({
      success: true,
      column1: "select",
      column2: 'val"q',
      n: 4,
      sampleSize: 4,
      correlation: -1,
      strength: "very strong",
      direction: "negative",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE int64_edge (big_x ANY, small_y REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO int64_edge VALUES (-9223372036854775808, 1.0), (-0.5, 2.0)",
    );
    const int64SubunitCorr = await callMcp("sqlite_stats_correlation", {
      table: "int64_edge",
      column1: "big_x",
      column2: "small_y",
    });
    assertNoUndefinedValues(int64SubunitCorr);
    expect(int64SubunitCorr).toMatchObject({
      success: true,
      n: 2,
      correlation: 1,
    });
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and strict validation errors", async () => {
    for (const [toolName, baseArgs, colKey] of [
      [
        "sqlite_stats_percentile",
        { table: "sales", column: "price", percentiles: [50] },
        "column",
      ],
      [
        "sqlite_stats_correlation",
        { table: "sales", column1: "price", column2: "quantity" },
        "column2",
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

      const textColErr = await callMcp(toolName, {
        ...baseArgs,
        [colKey]: "product",
      });
      expect(textColErr["success"]).toBe(false);
      expect(textColErr["code"]).toBe("VALIDATION_ERROR");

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

      const unknownDirect = await directTools.get(toolName)?.({
        ...baseArgs,
        unexpectedKey: true,
      });
      expect(isRecord(unknownDirect) && unknownDirect["success"]).toBe(false);
      expect(isRecord(unknownDirect) ? unknownDirect["code"] : undefined).toBe(
        "VALIDATION_ERROR",
      );

      for (const nonPlain of [
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(8),
        [new Date()],
        { ...baseArgs, conditions: new Date() },
      ]) {
        const res = await directTools.get(toolName)?.(nonPlain);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) ? res["code"] : undefined).toBe(
          "VALIDATION_ERROR",
        );
      }
    }

    // Tool-specific validation errors over MCP
    for (const badPctArgs of [
      { table: "sales", column: "price", percentiles: [] },
      { table: "sales", column: "price", percentiles: [-1] },
      { table: "sales", column: "price", percentiles: [100.5] },
    ]) {
      const res = await callMcp("sqlite_stats_percentile", badPctArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    const oneElemCols = await callMcp("sqlite_stats_correlation", {
      table: "sales",
      columns: ["price"],
    });
    expect(oneElemCols["success"]).toBe(false);
    expect(oneElemCols["code"]).toBe("VALIDATION_ERROR");
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    // 1. Direct MCP rejects argument swapping, dotted-table splitting, snake_case, containers, and scalar/string coercions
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
      [{ schema: "sales", column: "main.price" }, "DATABASE_NOT_FOUND"],
      [{ table_name: "sales", column_name: "price" }, "VALIDATION_ERROR"],
      [{ table: ["sales"], column: "price" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "price", percentiles: 50 }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "price", pct: "25, 75" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "price", percentiles: ["50"] }, "VALIDATION_ERROR"],
      [{ table: "   ", tableName: "sales", column: "price" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "   ", col: "price" }, "VALIDATION_ERROR"],
      [{ table: '""', tableName: "sales", column: "price" }, "INVALID_IDENTIFIER"],
      [{ table: "sales", column: "price", schema: "   ", db: "main" }, "INVALID_IDENTIFIER"],
    ] as const) {
      const res = await callMcp("sqlite_stats_percentile", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    for (const [args, expectedCode] of [
      [{ table: "sales.price", column1: "quantity" }, "VALIDATION_ERROR"],
      [
        { table: "sales.main", column1: "price", column2: "quantity" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: '"sales"."main"', column1: "price", column2: "quantity" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: "main", column1: "sales.price", column2: "quantity" },
        "TABLE_NOT_FOUND",
      ],
      [
        {
          schema: "sales",
          table: "main",
          column1: "price",
          column2: "quantity",
        },
        "DATABASE_NOT_FOUND",
      ],
      [
        { column1: "sales.main.price", column2: "quantity" },
        "COLUMN_NOT_FOUND",
      ],
      [
        { schema: "sales", column1: "main.price", column2: "quantity" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { table: "sales", column1: "main", column2: "quantity" },
        "COLUMN_NOT_FOUND",
      ],
      [
        { table_name: "sales", x_column: "price", y_column: "quantity" },
        "VALIDATION_ERROR",
      ],
      [
        { table: ["sales"], column1: "price", column2: "quantity" },
        "VALIDATION_ERROR",
      ],
      [{ table: "sales", columns: "price, quantity" }, "VALIDATION_ERROR"],
      [{ table: "sales", cols: "price, quantity" }, "VALIDATION_ERROR"],
      [
        { table: "   ", tableName: "sales", column1: "price", column2: "quantity" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", column1: "   ", xColumn: "price", column2: "quantity" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", column1: "price", column2: "   ", yColumn: "quantity" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", column1: "   ", columns: ["price", "quantity"] },
        "VALIDATION_ERROR",
      ],
      [
        { table: '""', tableName: "sales", column1: "price", column2: "quantity" },
        "INVALID_IDENTIFIER",
      ],
      [
        {
          table: "sales",
          column1: "price",
          column2: "quantity",
          schema: "   ",
          db: "main",
        },
        "INVALID_IDENTIFIER",
      ],
    ] as const) {
      const res = await callMcp("sqlite_stats_correlation", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    const directMapCond = (await directTools.get("sqlite_stats_percentile")?.({
      table: "sales",
      column: "price",
      conditions: new Map([["category", "office"]]),
    })) as { success: boolean; code?: string };
    expect(directMapCond.success).toBe(false);
    expect(directMapCond.code).toBe("VALIDATION_ERROR");

    const directSetCols = (await directTools.get("sqlite_stats_correlation")?.({
      table: "sales",
      columns: new Set(["price", "quantity"]),
    })) as { success: boolean; code?: string };
    expect(directSetCols.success).toBe(false);
    expect(directSetCols.code).toBe("VALIDATION_ERROR");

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
      column1: "price",
      column2: "quantity",
      [Symbol("k")]: 1,
    };
    const protoPct = JSON.parse(
      '{"table":"sales","column":"price","__proto__":{"polluted":true}}',
    ) as unknown;
    const protoCorr = JSON.parse(
      '{"table":"sales","column1":"price","column2":"quantity","__proto__":{"polluted":true}}',
    ) as unknown;
    const ctorInput = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
      constructor: "polluted",
    };
    const prototypeInput = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
      prototype: "polluted",
    };
    const cyclicInput: Record<string, unknown> = {
      table: "sales",
      column: "price",
      column1: "price",
      column2: "quantity",
    };
    cyclicInput["conditions"] = cyclicInput;

    const pctDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_percentile");
    const corrDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_correlation");

    for (const [toolName, def, protoInput] of [
      ["sqlite_stats_percentile", pctDef, protoPct],
      ["sqlite_stats_correlation", corrDef, protoCorr],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of [
        Symbol("top"),
        Object.create({ table: "sales", column: "price" }),
        new Error("boom"),
        new URL("https://example.com"),
        dirtyArr,
        dirtySet,
        dirtyMap,
        symObj,
        { table: Symbol("bad"), column: "price", column1: "price", column2: "quantity" },
        { table: "sales", column: Symbol("bad"), column1: Symbol("bad"), column2: "quantity" },
        { table: "sales", column: "price", percentiles: [Symbol("bad")], columns: [Symbol("bad"), "quantity"] },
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

    const cmPctDotted = (await statsApi["statsPercentile"]?.({
      table: "main.sales.price",
      pct: "25, 75",
    })) as { success: boolean; count?: number; percentiles?: unknown[] };
    expect(cmPctDotted.success).toBe(true);
    expect(cmPctDotted.count).toBe(5);
    expect(cmPctDotted.percentiles).toEqual([
      { percentile: 25, value: 20 },
      { percentile: 75, value: 40 },
    ]);

    const cmPctSwapped = (await statsApi["statsPercentile"]?.(
      "sales",
      "main",
      "price",
      50,
    )) as { success: boolean; count?: number };
    expect(cmPctSwapped.success).toBe(true);
    expect(cmPctSwapped.count).toBe(5);

    const cmCorrDotted = (await statsApi["statsCorrelation"]?.({
      table: "sales.price",
      column1: "quantity",
    })) as { success: boolean; n?: number; correlation?: number };
    expect(cmCorrDotted.success).toBe(true);
    expect(cmCorrDotted.n).toBe(4);
    expect(cmCorrDotted.correlation).toBe(-1);

    const cmCorrSwapped = (await statsApi["statsCorrelation"]?.(
      "sales",
      "main",
      "price",
      "quantity",
    )) as { success: boolean; n?: number; correlation?: number };
    expect(cmCorrSwapped.success).toBe(true);
    expect(cmCorrSwapped.n).toBe(4);
    expect(cmCorrSwapped.correlation).toBe(-1);

    const cmCorrCsvCols = (await statsApi["statsCorrelation"]?.({
      table_name: "sales",
      cols: "price, quantity",
    })) as { success: boolean; n?: number; correlation?: number };
    expect(cmCorrCsvCols.success).toBe(true);
    expect(cmCorrCsvCols.n).toBe(4);
    expect(cmCorrCsvCols.correlation).toBe(-1);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 3 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_metrics (id INTEGER PRIMARY KEY, tier TEXT, x REAL, y REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_metrics (id, tier, x, y) VALUES (1, 'gold', 10.0, 100.0), (2, 'gold', 20.0, 200.0), (3, 'gold', 30.0, 300.0), (4, 'silver', NULL, 999.0)",
        );

        const server = new McpServer({
          name: `stats3-${backend}`,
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
          const directPct = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_percentile",
              arguments: {
                table: "parity_metrics",
                column: "x",
                percentiles: [0, 50, 100],
              },
            }),
          );
          expect(directPct).toEqual({
            success: true,
            column: "x",
            count: 3,
            percentiles: [
              { percentile: 0, value: 10 },
              { percentile: 50, value: 20 },
              { percentile: 100, value: 30 },
            ],
          });

          const directNoSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_percentile",
              arguments: {
                table: "parity_metrics.main",
                column: "x",
              },
            }),
          );
          expect(directNoSwap).toMatchObject({
            success: false,
            code: "TABLE_NOT_FOUND",
          });

          const directCorr = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_correlation",
              arguments: {
                table: "parity_metrics",
                column1: "x",
                column2: "y",
              },
            }),
          );
          expect(directCorr).toEqual({
            success: true,
            column1: "x",
            column2: "y",
            n: 3,
            sampleSize: 3,
            correlation: 1,
            strength: "very strong",
            direction: "positive",
          });

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const statsApi = api.stats as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;

          const cmPct = (await statsApi["statsPercentile"]?.(
            "parity_metrics.x",
            0,
            50,
            100,
          )) as {
            success: boolean;
            column?: string;
            count?: number;
            percentiles?: unknown[];
          };
          expect(cmPct).toEqual({
            success: true,
            column: "x",
            count: 3,
            percentiles: [
              { percentile: 0, value: 10 },
              { percentile: 50, value: 20 },
              { percentile: 100, value: 30 },
            ],
          });

          const cmCorr = (await statsApi["statsCorrelation"]?.(
            "parity_metrics",
            "x, y",
            { tier: "gold" },
          )) as {
            success: boolean;
            n?: number;
            correlation?: number | null;
          };
          expect(cmCorr).toMatchObject({
            success: true,
            n: 3,
            correlation: 1,
          });

          // INT64_MIN + (-0.5) overflow guard and tight INT64_MIN cluster precision parity
          await adapter.executeWriteQuery(
            "CREATE TABLE int64_parity (x ANY, y REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO int64_parity VALUES (-9223372036854775808, 1.0), (-0.5, 2.0)",
          );
          const int64Subunit = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_correlation",
              arguments: {
                table: "int64_parity",
                column1: "x",
                column2: "y",
              },
            }),
          );
          expect(int64Subunit).toMatchObject({
            success: true,
            n: 2,
            correlation: 1,
          });

          await adapter.executeWriteQuery(
            "CREATE TABLE int64_cluster (x INTEGER, y INTEGER)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO int64_cluster VALUES (-9223372036854775808, 3), (-9223372036854775807, 2), (-9223372036854775806, 1)",
          );
          const int64Cluster = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_correlation",
              arguments: {
                table: "int64_cluster",
                column1: "x",
                column2: "y",
              },
            }),
          );
          expect(int64Cluster).toMatchObject({
            success: true,
            n: 3,
            correlation: -1,
          });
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
