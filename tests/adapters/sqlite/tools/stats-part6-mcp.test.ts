/**
 * Stats Part 6 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_outliers` and `sqlite_stats_regression`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   zero defaults/nulls, no field-level default clobbering)
 * - MCP `tools/call` preservation of table/column/xColumn/yColumn/columns/threshold/maxOutliers/degree/schema/where aliases
 *   (including `maxOutliers > 100` not capped by default `limit: 100`, `independent`/`dependent`, `order`/`polyDegree`/`type`, and `<` / `>` filters)
 * - Edge cases: zero variance (`stdDev === 0`, `iqr === 0`), small samples (`n = 0`, `n = 1`, `n <= degree`),
 *   `NULL` exclusion, self-regression (`slope: 1`, `intercept: 0`, `rSquared: 1`), singular/collinear X (`MATH_SINGULAR`),
 *   pure-text FTS5 / computed `VIEW` rejection (`VALIDATION_ERROR`) vs numeric `UNINDEXED` FTS5 / `VIEW` success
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
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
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

describe("Stats Tools Part 6 (Outliers & Regression MCP Transport)", () => {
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
        category TEXT,
        x REAL,
        y_lin REAL,
        y_quad REAL,
        y_cub REAL,
        const_val REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO sales (id, category, x, y_lin, y_quad, y_cub, const_val) VALUES
      (1, 'normal', 1, 5, 4, 2, 42),
      (2, 'normal', 2, 8, 9, 9, 42),
      (3, 'normal', 3, 11, 16, 28, 42),
      (4, 'normal', 4, 14, 25, 65, 42),
      (5, 'normal', 5, 17, 36, 126, 42),
      (6, 'normal', 6, 20, 49, 217, 42),
      (7, 'normal', 7, 23, 64, 344, 42),
      (8, 'normal', 8, 26, 81, 513, 42),
      (9, 'outlier', 9, 29, 100, 730, 42),
      (10, 'outlier', 500, 1502, 250501, 125000001, 42),
      (11, 'null_row', NULL, NULL, NULL, NULL, NULL)
    `);

    directTools = new Map();
    const context: RequestContext = {
      timestamp: new Date(),
      requestId: "test-part6",
    };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context));
    }

    mcpServer = new McpServer({ name: "test-stats-part6", version: "1.0.0" });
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
    const outlierTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_outliers",
    );
    assertNoDefaultOrNullSchema(outlierTool?.inputSchema);
    expect(outlierTool?.inputSchema.additionalProperties).toBe(false);
    expect(outlierTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(outlierTool?.inputSchema.properties ?? {}).length).toBe(
      32,
    );

    const regTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_regression",
    );
    assertNoDefaultOrNullSchema(regTool?.inputSchema);
    expect(regTool?.inputSchema.additionalProperties).toBe(false);
    expect(regTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(regTool?.inputSchema.properties ?? {}).length).toBe(44);
  });

  it("should accept documented aliases, maxOutliers > 100 without default limit cap, < / > filters, zero variance, and schema disambiguation in sqlite_stats_outliers over MCP", async () => {
    // Aliases over MCP: tableName + col + iqrMultiplier + maxResults + db + where (< / >)
    const iqrAlias = await callMcp("sqlite_stats_outliers", {
      tableName: "sales",
      col: "x",
      iqrMultiplier: 1.5,
      maxResults: 5,
      db: "main",
      where: "id > 0 AND id < 100",
    });
    assertNoUndefinedValues(iqrAlias);
    expect(iqrAlias["success"]).toBe(true);
    expect(iqrAlias["method"]).toBe("iqr");
    expect(iqrAlias["totalRows"]).toBe(10);
    expect(iqrAlias["outlierCount"]).toBe(1);
    expect(iqrAlias["outliers"]).toEqual([{ value: 500, rowid: 10 }]);
    expect("truncated" in iqrAlias).toBe(false);

    // Z-score alias zThreshold + max: 1 truncation over MCP
    await adapter.executeWriteQuery(
      "INSERT INTO sales (id, category, x, const_val) VALUES (12, 'outlier', 600, 42)",
    );
    const zTrunc = await callMcp("sqlite_stats_outliers", {
      tbl: "sales",
      field: "x",
      method: "zscore",
      zThreshold: 1.5,
      max: 1,
    });
    assertNoUndefinedValues(zTrunc);
    expect(zTrunc["success"]).toBe(true);
    expect(zTrunc["method"]).toBe("zscore");
    expect(zTrunc["outlierCount"]).toBe(2);
    expect(zTrunc["totalOutliers"]).toBe(2);
    expect(zTrunc["truncated"]).toBe(true);
    expect(Array.isArray(zTrunc["outliers"]) ? zTrunc["outliers"].length : 0).toBe(
      1,
    );

    // maxOutliers > 100 over MCP must NOT be silently capped by default limit: 100
    await adapter.executeWriteQuery(
      "CREATE TABLE many_outliers (id INTEGER PRIMARY KEY, val REAL)",
    );
    const normalRows = Array.from({ length: 500 }, (_, i) => `(${i + 1}, 10.0)`);
    const extremeRows = Array.from(
      { length: 130 },
      (_, i) => `(${501 + i}, 9999.0)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO many_outliers VALUES ${[...normalRows, ...extremeRows].join(",")}`,
    );
    const over100Res = await callMcp("sqlite_stats_outliers", {
      table: "many_outliers",
      column: "val",
      maxOutliers: 150,
    });
    assertNoUndefinedValues(over100Res);
    expect(over100Res["success"]).toBe(true);
    expect(over100Res["outlierCount"]).toBe(130);
    expect(
      Array.isArray(over100Res["outliers"]) ? over100Res["outliers"].length : 0,
    ).toBe(130);
    expect("truncated" in over100Res).toBe(false);

    // Zero variance (stdDev === 0 and iqr === 0) and single-row (n = 1) produce finite bounds without NaN/Infinity
    const constZ = await callMcp("sqlite_stats_outliers", {
      table: "sales",
      column: "const_val",
      method: "zscore",
    });
    assertNoUndefinedValues(constZ);
    expect(constZ["success"]).toBe(true);
    expect(constZ["outlierCount"]).toBe(0);
    expect(constZ["stats"]).toEqual({
      mean: 42,
      stdDev: 0,
      lowerBound: 42,
      upperBound: 42,
    });

    const singleIqr = await callMcp("sqlite_stats_outliers", {
      table: "sales",
      column: "x",
      whereClause: "id = 1",
    });
    assertNoUndefinedValues(singleIqr);
    expect(singleIqr["success"]).toBe(true);
    expect(singleIqr["totalRows"]).toBe(1);
    expect(singleIqr["stats"]).toEqual({
      q1: 1,
      q3: 1,
      iqr: 0,
      lowerBound: 1,
      upperBound: 1,
    });

    // Temp schema disambiguation over MCP (both explicit table+column and omitted-table dotted column)
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (id INTEGER PRIMARY KEY, x REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales VALUES (1, 10), (2, 10), (3, 10), (4, 10), (5, 10), (6, 999)",
    );
    const tempOutExplicit = await callMcp("sqlite_stats_outliers", {
      schema: "temp",
      table: "sales",
      column: "x",
    });
    assertNoUndefinedValues(tempOutExplicit);
    expect(tempOutExplicit["success"]).toBe(true);
    expect(tempOutExplicit["totalRows"]).toBe(6);
    expect(tempOutExplicit["outliers"]).toEqual([{ value: 999, rowid: 6 }]);

    const tempOutDerived = await callMcp("sqlite_stats_outliers", {
      schema: "temp",
      column: "sales.x",
    });
    assertNoUndefinedValues(tempOutDerived);
    expect(tempOutDerived["success"]).toBe(true);
    expect(tempOutDerived["totalRows"]).toBe(6);
    expect(tempOutDerived["outliers"]).toEqual([{ value: 999, rowid: 6 }]);
  });

  it("should accept documented aliases, degrees 1..3, self-regression, singular handling, and schema disambiguation in sqlite_stats_regression over MCP", async () => {
    // Linear regression with independent / dependent + < / > filter over MCP (y = 3x + 2)
    const linRes = await callMcp("sqlite_stats_regression", {
      tableName: "sales",
      independent: "x",
      dependent: "y_lin",
      db: "main",
      where: "x >= 1 AND x < 100",
    });
    assertNoUndefinedValues(linRes);
    expect(linRes["success"]).toBe(true);
    expect(linRes["type"]).toBe("linear");
    expect(linRes["sampleSize"]).toBe(9);
    expect(linRes["rSquared"]).toBe(1);
    const linCoefs = isRecord(linRes["coefficients"])
      ? linRes["coefficients"]
      : {};
    expect(Number(linCoefs["intercept"])).toBeCloseTo(2, 4);
    expect(Number(linCoefs["linear"])).toBeCloseTo(3, 4);

    // Degree 2 via order + columns 2-tuple (y = x^2 + 2x + 1)
    const quadRes = await callMcp("sqlite_stats_regression", {
      tbl: "sales",
      columns: ["x", "y_quad"],
      order: 2,
      whereClause: "x < 100",
    });
    assertNoUndefinedValues(quadRes);
    expect(quadRes["success"]).toBe(true);
    expect(quadRes["type"]).toBe("polynomial_2");
    expect(quadRes["rSquared"]).toBe(1);
    const quadCoefs = isRecord(quadRes["coefficients"])
      ? quadRes["coefficients"]
      : {};
    expect(Number(quadCoefs["intercept"])).toBeCloseTo(1, 4);
    expect(Number(quadCoefs["linear"])).toBeCloseTo(2, 4);
    expect(Number(quadCoefs["quadratic"])).toBeCloseTo(1, 4);

    // Degree 3 via polyDegree (y = x^3 + 1)
    const cubRes = await callMcp("sqlite_stats_regression", {
      name: "sales",
      col1: "x",
      col2: "y_cub",
      polyDegree: 3,
      whereClause: "x < 100",
    });
    assertNoUndefinedValues(cubRes);
    expect(cubRes["success"]).toBe(true);
    expect(cubRes["type"]).toBe("polynomial_3");
    expect(cubRes["rSquared"]).toBe(1);
    const cubCoefs = isRecord(cubRes["coefficients"])
      ? cubRes["coefficients"]
      : {};
    expect(Number(cubCoefs["intercept"])).toBeCloseTo(1, 4);
    expect(Number(cubCoefs["cubic"])).toBeCloseTo(1, 4);

    // Self-regression -> slope 1, intercept 0, rSquared 1
    const selfReg = await callMcp("sqlite_stats_regression", {
      table: "sales",
      x: "x",
      y: "x",
    });
    assertNoUndefinedValues(selfReg);
    expect(selfReg["success"]).toBe(true);
    expect(selfReg["rSquared"]).toBe(1);
    expect(selfReg["coefficients"]).toEqual({ intercept: 0, linear: 1 });

    // Constant X and insufficient distinct X for degree 2 -> MATH_SINGULAR (no NaN/Infinity)
    const constX = await callMcp("sqlite_stats_regression", {
      table: "sales",
      xColumn: "const_val",
      yColumn: "y_lin",
    });
    expect(constX["success"]).toBe(false);
    expect(constX["code"]).toBe("MATH_SINGULAR");

    await adapter.executeWriteQuery(
      "CREATE TABLE two_x_vals (x REAL, y REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO two_x_vals VALUES (1, 2), (1, 3), (2, 5), (2, 6)",
    );
    const rankDeficient = await callMcp("sqlite_stats_regression", {
      table: "two_x_vals",
      xColumn: "x",
      yColumn: "y",
      degree: 2,
    });
    expect(rankDeficient["success"]).toBe(false);
    expect(rankDeficient["code"]).toBe("MATH_SINGULAR");

    // Insufficient sample sizes (n = 0 and n <= degree) -> STATS_INSUFFICIENT_SAMPLE
    const zeroRows = await callMcp("sqlite_stats_regression", {
      table: "sales",
      xColumn: "x",
      yColumn: "y_lin",
      whereClause: "id = 9999",
    });
    expect(zeroRows["success"]).toBe(false);
    expect(zeroRows["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");

    const tooFewCubic = await callMcp("sqlite_stats_regression", {
      table: "sales",
      xColumn: "x",
      yColumn: "y_cub",
      degree: 3,
      whereClause: "id <= 3",
    });
    expect(tooFewCubic["success"]).toBe(false);
    expect(tooFewCubic["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");
  });

  it("should reject pure-text FTS5 and VIEW columns with VALIDATION_ERROR while allowing numeric UNINDEXED FTS5 and numeric VIEW columns", async () => {
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, score UNINDEXED)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (rowid, title, score) VALUES (1, 'alpha', 10), (2, 'beta', 11), (3, 'gamma', 10), (4, 'delta', 12), (5, 'eps', 11), (6, 'zeta', 500)",
    );

    await adapter.executeWriteQuery(
      "CREATE VIEW v_sales_expr AS SELECT UPPER(category) AS upper_cat, x * 2 AS x2, y_lin AS yl FROM sales WHERE x IS NOT NULL",
    );

    for (const badCall of [
      callMcp("sqlite_stats_outliers", { table: "docs_fts", column: "title" }),
      callMcp("sqlite_stats_outliers", {
        table: "docs_fts",
        column: "title",
        whereClause: "score > 9999",
      }),
      callMcp("sqlite_stats_outliers", {
        table: "v_sales_expr",
        column: "upper_cat",
      }),
      callMcp("sqlite_stats_regression", {
        table: "docs_fts",
        xColumn: "title",
        yColumn: "score",
      }),
      callMcp("sqlite_stats_regression", {
        table: "docs_fts",
        xColumn: "rowid",
        yColumn: "title",
      }),
      callMcp("sqlite_stats_regression", {
        table: "docs_fts",
        xColumn: "rowid",
        yColumn: "title",
        whereClause: "score > 9999",
      }),
      callMcp("sqlite_stats_regression", {
        table: "v_sales_expr",
        xColumn: "upper_cat",
        yColumn: "yl",
      }),
      callMcp("sqlite_stats_regression", {
        table: "v_sales_expr",
        xColumn: "x2",
        yColumn: "upper_cat",
      }),
    ]) {
      const errRes = await badCall;
      assertNoUndefinedValues(errRes);
      expect(errRes["success"]).toBe(false);
      expect(errRes["code"]).toBe("VALIDATION_ERROR");
    }

    const ftsOutOk = await callMcp("sqlite_stats_outliers", {
      table: "docs_fts",
      column: "score",
    });
    expect(ftsOutOk["success"]).toBe(true);
    expect(ftsOutOk["outlierCount"]).toBe(1);

    const ftsRegOk = await callMcp("sqlite_stats_regression", {
      table: "docs_fts",
      xColumn: "rowid",
      yColumn: "score",
    });
    expect(ftsRegOk["success"]).toBe(true);

    const viewOutOk = await callMcp("sqlite_stats_outliers", {
      table: "v_sales_expr",
      column: "x2",
    });
    expect(viewOutOk["success"]).toBe(true);
    expect(viewOutOk["outlierCount"]).toBe(1);

    const viewRegOk = await callMcp("sqlite_stats_regression", {
      table: "v_sales_expr",
      xColumn: "x2",
      yColumn: "yl",
    });
    expect(viewRegOk["success"]).toBe(true);
    expect(viewRegOk["rSquared"]).toBe(1);

    // Empty untyped table returns STATS_INSUFFICIENT_SAMPLE (not VALIDATION_ERROR)
    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (x, y)");
    const dynOut = await callMcp("sqlite_stats_outliers", {
      table: "dyn_empty",
      column: "x",
    });
    expect(dynOut["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");
    const dynReg = await callMcp("sqlite_stats_regression", {
      table: "dyn_empty",
      xColumn: "x",
      yColumn: "y",
    });
    expect(dynReg["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");

    // Empty FTS5 virtual table: rowid returns STATS_INSUFFICIENT_SAMPLE while text columns return VALIDATION_ERROR
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts_empty USING fts5(title, score UNINDEXED)",
    );
    const ftsEmptyRowid = await callMcp("sqlite_stats_outliers", {
      table: "docs_fts_empty",
      column: "rowid",
    });
    expect(ftsEmptyRowid["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");
    const ftsEmptyText = await callMcp("sqlite_stats_outliers", {
      table: "docs_fts_empty",
      column: "title",
    });
    expect(ftsEmptyText["code"]).toBe("VALIDATION_ERROR");
  });

  it("should enforce DATABASE_NOT_FOUND, INVALID_IDENTIFIER, TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE, and non-plain object rejection", async () => {
    for (const [toolName, baseArgs, colKey] of [
      [
        "sqlite_stats_outliers",
        { table: "sales", column: "x" },
        "column",
      ],
      [
        "sqlite_stats_regression",
        { table: "sales", xColumn: "x", yColumn: "y_lin" },
        "yColumn",
      ],
    ] as const) {
      const ghostSchema = await callMcp(toolName, {
        ...baseArgs,
        schema: "ghost_db",
      });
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

      const textCol = await callMcp(toolName, {
        ...baseArgs,
        [colKey]: "category",
      });
      expect(textCol["success"]).toBe(false);
      expect(textCol["code"]).toBe("VALIDATION_ERROR");

      const unsafeWhere = await callMcp(toolName, {
        ...baseArgs,
        whereClause: "1=1; DROP TABLE sales",
      });
      expect(unsafeWhere["success"]).toBe(false);
      expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const emptyArgs = await callMcp(toolName, {});
      expect(emptyArgs["success"]).toBe(false);
      expect(emptyArgs["code"]).toBe("VALIDATION_ERROR");

      const rawUnknownCall = await client.callTool({
        name: toolName,
        arguments: { ...baseArgs, unexpectedKey: true },
      });
      const unknownPayload = extractToolPayload(rawUnknownCall);
      expect(
        rawUnknownCall.isError === true || unknownPayload["success"] === false,
      ).toBe(true);
      expect(
        extractErrorText(rawUnknownCall) || String(unknownPayload["error"]),
      ).toMatch(/unrecognized|unexpectedKey|VALIDATION_ERROR/i);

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
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true and reject dirty inputs in both modes", async () => {
    // 1. Direct MCP rejects argument swapping, dotted-table splitting, snake_case, containers, blank canonical overrides, and scalar/enum coercions
    for (const [args, expectedCode] of [
      [{ table: "main.sales.x" }, "VALIDATION_ERROR"],
      [{ table: "sales.x" }, "VALIDATION_ERROR"],
      [{ schema: "main", table: "sales.x" }, "VALIDATION_ERROR"],
      [{ table: "   ", tableName: "sales", column: "x" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "   ", col: "x" }, "VALIDATION_ERROR"],
      [{ column: "   ", col: "sales.x" }, "VALIDATION_ERROR"],
      [
        { table: "sales", column: "x", schema: "   ", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [{ table: "sales.main", column: "x" }, "TABLE_NOT_FOUND"],
      [{ table: '"sales"."main"', column: "x" }, "TABLE_NOT_FOUND"],
      [{ table: "main", column: "sales.x" }, "TABLE_NOT_FOUND"],
      [{ schema: "sales", table: "main", column: "x" }, "DATABASE_NOT_FOUND"],
      [{ table: "sales", column: "x", method: "z-score" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "x", threshold: "1.5" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "x", maxOutliers: "10" }, "VALIDATION_ERROR"],
      [{ table: "sales", column: "x", limit: "10" }, "VALIDATION_ERROR"],
      [{ table_name: "sales", column_name: "x" }, "VALIDATION_ERROR"],
      [{ table: ["sales"], column: "x" }, "VALIDATION_ERROR"],
    ] as const) {
      const res = await callMcp("sqlite_stats_outliers", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    for (const [args, expectedCode] of [
      [{ table: "sales.x", yColumn: "y_lin" }, "VALIDATION_ERROR"],
      [{ table: "sales.x", xColumn: "y_lin" }, "VALIDATION_ERROR"],
      [
        { table: "   ", tableName: "sales", xColumn: "x", yColumn: "y_lin" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", xColumn: "   ", col1: "x", yColumn: "y_lin" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", xColumn: "x", yColumn: "   ", col2: "y_lin" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", xColumn: "   ", columns: ["x", "y_lin"] },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", yColumn: "   ", columns: ["x", "y_lin"] },
        "VALIDATION_ERROR",
      ],
      [
        { xColumn: "   ", col1: "sales.x", yColumn: "y_lin" },
        "VALIDATION_ERROR",
      ],
      [
        { xColumn: "   ", columns: ["sales.x", "y_lin"] },
        "VALIDATION_ERROR",
      ],
      [
        { yColumn: "   ", col2: "sales.y_lin", xColumn: "x" },
        "VALIDATION_ERROR",
      ],
      [
        { yColumn: "   ", columns: ["x", "sales.y_lin"] },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", xColumn: "x", yColumn: "y_lin", columns: ['""', '""'] },
        "VALIDATION_ERROR",
      ],
      [
        {
          table: "sales",
          xColumn: "x",
          yColumn: "y_lin",
          schema: "   ",
          db: "main",
        },
        "INVALID_IDENTIFIER",
      ],
      [
        { table: "sales.main", xColumn: "x", yColumn: "y_lin" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: '"sales"."main"', xColumn: "x", yColumn: "y_lin" },
        "TABLE_NOT_FOUND",
      ],
      [
        { table: "main", xColumn: "sales.x", yColumn: "y_lin" },
        "TABLE_NOT_FOUND",
      ],
      [
        { schema: "sales", table: "main", xColumn: "x", yColumn: "y_lin" },
        "DATABASE_NOT_FOUND",
      ],
      [
        { table: "sales", xColumn: "main", yColumn: "y_lin" },
        "COLUMN_NOT_FOUND",
      ],
      [{ columns: ["sales", "x", "y_lin"] }, "VALIDATION_ERROR"],
      [{ table: "sales", columns: "x, y_lin" }, "VALIDATION_ERROR"],
      [{ table: "sales", cols: "x, y_lin" }, "VALIDATION_ERROR"],
      [
        { table: "sales", xColumn: "x", yColumn: "y_lin", degree: "2" },
        "VALIDATION_ERROR",
      ],
      [
        { table: "sales", xColumn: "x", yColumn: "y_lin", type: "quadratic" },
        "VALIDATION_ERROR",
      ],
      [
        { table_name: "sales", x_column: "x", y_column: "y_lin" },
        "VALIDATION_ERROR",
      ],
      [
        { table: ["sales"], xColumn: "x", yColumn: "y_lin" },
        "VALIDATION_ERROR",
      ],
    ] as const) {
      const res = await callMcp("sqlite_stats_regression", args);
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    const directMapCond = (await directTools.get("sqlite_stats_outliers")?.({
      table: "sales",
      column: "x",
      conditions: new Map([["category", "normal"]]),
    })) as { success: boolean; code?: string };
    expect(directMapCond.success).toBe(false);
    expect(directMapCond.code).toBe("VALIDATION_ERROR");

    const directSetCols = (await directTools.get("sqlite_stats_regression")?.({
      table: "sales",
      columns: new Set(["x", "y_lin"]),
    })) as { success: boolean; code?: string };
    expect(directSetCols.success).toBe(false);
    expect(directSetCols.code).toBe("VALIDATION_ERROR");

    // 2. Dirty containers, non-plain prototypes, Symbols, and own __proto__ fail in BOTH Direct MCP and Code Mode
    const dirtyArr = Object.assign(["sales", "x"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["sales", "x"]), { extra: 1 });
    const dirtyMap = Object.assign(
      new Map([
        ["table", "sales"],
        ["column", "x"],
      ]),
      { extra: 1 },
    );
    const symObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "x",
      xColumn: "x",
      yColumn: "y_lin",
      [Symbol("k")]: 1,
    };
    const protoOut = JSON.parse(
      '{"table":"sales","column":"x","__proto__":{"polluted":true}}',
    ) as unknown;
    const protoReg = JSON.parse(
      '{"table":"sales","xColumn":"x","yColumn":"y_lin","__proto__":{"polluted":true}}',
    ) as unknown;

    const outDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_outliers");
    const regDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_stats_regression");

    for (const [toolName, def, protoInput] of [
      ["sqlite_stats_outliers", outDef, protoOut],
      ["sqlite_stats_regression", regDef, protoReg],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of [
        null,
        undefined,
        123,
        "sales",
        Object.create({ table: "sales", column: "x" }),
        new Error("boom"),
        new URL("https://example.com"),
        dirtyArr,
        dirtySet,
        dirtyMap,
        symObj,
        protoInput,
      ]) {
        const directRes = (await directFn?.(dirtyInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(String(directRes.error ?? "")).not.toContain("received symbol");

        const cmRes = (await def?.handler(dirtyInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(String(cmRes.error ?? "")).not.toContain("received symbol");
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

    const cmOutDotted = (await statsApi["statsOutliers"]?.({
      table: "main.sales.x",
      method: "z-score",
      z_threshold: "1.5",
    })) as { success: boolean; method?: string; outlierCount?: number };
    expect(cmOutDotted.success).toBe(true);
    expect(cmOutDotted.method).toBe("zscore");
    expect(cmOutDotted.outlierCount).toBe(1);

    const cmOutSwapped = (await statsApi["statsOutliers"]?.(
      "sales",
      "main",
      "x",
    )) as { success: boolean; outlierCount?: number };
    expect(cmOutSwapped.success).toBe(true);
    expect(cmOutSwapped.outlierCount).toBe(1);

    const cmRegDotted = (await statsApi["statsRegression"]?.({
      table: "sales.x",
      xColumn: "y_quad",
      type: "quadratic",
      where: "x < 100",
    })) as { success: boolean; type?: string; rSquared?: number };
    expect(cmRegDotted.success).toBe(true);
    expect(cmRegDotted.type).toBe("polynomial_2");
    expect(cmRegDotted.rSquared).toBe(1);

    const cmRegSwapped = (await statsApi["statsRegression"]?.(
      "sales",
      "main",
      "x",
      "y_lin",
    )) as { success: boolean; rSquared?: number };
    expect(cmRegSwapped.success).toBe(true);
    expect(cmRegSwapped.rSquared).toBe(1);

    const cmRegCsvCols = (await statsApi["statsRegression"]?.({
      table_name: "sales",
      cols: "x, y_lin",
      where_clause: "x < 100",
    })) as { success: boolean; sampleSize?: number; rSquared?: number };
    expect(cmRegCsvCols.success).toBe(true);
    expect(cmRegCsvCols.sampleSize).toBe(9);
    expect(cmRegCsvCols.rSquared).toBe(1);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 6 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_series (id INTEGER PRIMARY KEY, tier TEXT, x REAL, y REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_series (id, tier, x, y) VALUES (1, 'gold', 1.0, 3.0), (2, 'gold', 2.0, 5.0), (3, 'gold', 3.0, 7.0), (4, 'gold', 4.0, 9.0), (5, 'gold', 5.0, 11.0), (6, 'gold', 100.0, 201.0)",
        );

        const server = new McpServer({
          name: `stats6-${backend}`,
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
          const directOut = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_outliers",
              arguments: {
                table: "parity_series",
                column: "x",
                method: "iqr",
                conditions: [{ column: "tier", operator: "=", value: "gold" }],
              },
            }),
          );
          expect(directOut).toMatchObject({
            success: true,
            method: "iqr",
            outlierCount: 1,
            totalRows: 6,
            outliers: [{ value: 100, rowid: 6 }],
          });

          const directNoSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_outliers",
              arguments: {
                table: "parity_series.main",
                column: "x",
              },
            }),
          );
          expect(directNoSwap).toMatchObject({
            success: false,
            code: "TABLE_NOT_FOUND",
          });

          const directReg = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_regression",
              arguments: {
                table: "parity_series",
                xColumn: "x",
                yColumn: "y",
                degree: 1,
              },
            }),
          );
          expect(directReg).toMatchObject({
            success: true,
            type: "linear",
            sampleSize: 6,
            rSquared: 1,
          });

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const statsApi = api.stats as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;

          const cmOut = (await statsApi["statsOutliers"]?.(
            "parity_series.x",
            "iqr",
            { tier: "gold" },
          )) as {
            success: boolean;
            method?: string;
            outlierCount?: number;
            outliers?: unknown[];
          };
          expect(cmOut).toMatchObject({
            success: true,
            method: "iqr",
            outlierCount: 1,
            outliers: [{ value: 100, rowid: 6 }],
          });

          const cmReg = (await statsApi["statsRegression"]?.(
            "parity_series",
            "x, y",
            "linear",
            { tier: "gold" },
          )) as {
            success: boolean;
            type?: string;
            sampleSize?: number;
            rSquared?: number;
          };
          expect(cmReg).toMatchObject({
            success: true,
            type: "linear",
            sampleSize: 6,
            rSquared: 1,
          });

          // Empty table, all-NULL, zero-variance/single-row, -0.0/Infinity/-Infinity/1e308/INT64 bounds,
          // reserved keywords, embedded quotes, dotted identifiers, WITHOUT ROWID, and attached DB parity
          await adapter.executeWriteQuery(
            "CREATE TABLE empty_p6 (id INTEGER PRIMARY KEY, x REAL, y REAL)",
          );
          await adapter.executeWriteQuery(
            "CREATE TABLE all_null_p6 (id INTEGER PRIMARY KEY, x REAL, y REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO all_null_p6 VALUES (1, NULL, NULL), (2, NULL, NULL)",
          );
          await adapter.executeWriteQuery(
            "CREATE TABLE const_p6 (id INTEGER PRIMARY KEY, x REAL, y REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO const_p6 VALUES (1, 42.0, 1.0), (2, 42.0, 2.0), (3, 42.0, 3.0)",
          );
          await adapter.executeWriteQuery(
            "CREATE TABLE extreme_p6 (id INTEGER PRIMARY KEY, val REAL, big INTEGER, sx REAL, sy REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO extreme_p6 VALUES (1, -0.0, 9223372036854775807, -1.5e308, -1.5e308), (2, 1e999, 9223372036854775807, -1.5e308, -1.5e308), (3, -1e999, 9223372036854775807, 1.5e308, 1.5e308), (4, 10.0, 9223372036854775807, NULL, NULL), (5, 10.0, 9223372036854775800, NULL, NULL), (6, 10.0, NULL, NULL, NULL), (7, 10.0, NULL, NULL, NULL)",
          );
          await adapter.executeWriteQuery(
            'CREATE TABLE "order" ("select" TEXT, "weird "" col" REAL, "y "" col" REAL)',
          );
          await adapter.executeWriteQuery(
            'INSERT INTO "order" VALUES (\'a\', 1.0, 3.0), (\'b\', 2.0, 5.0), (\'c\', 3.0, 7.0), (\'d\', 4.0, 9.0), (\'e\', 50.0, 101.0)',
          );
          await adapter.executeWriteQuery(
            'CREATE TABLE "dot.p6" ("my.col" REAL, "y.col" REAL)',
          );
          await adapter.executeWriteQuery(
            'INSERT INTO "dot.p6" VALUES (1.0, 2.0), (2.0, 4.0), (3.0, 6.0), (4.0, 8.0), (100.0, 200.0)',
          );
          await adapter.executeWriteQuery(
            "CREATE TABLE wr_p6 (k TEXT PRIMARY KEY, val REAL) WITHOUT ROWID",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO wr_p6 VALUES ('a', 10), ('b', 11), ('c', 10), ('d', 12), ('e', 500)",
          );
          await adapter.executeScript(
            "ATTACH DATABASE ':memory:' AS aux_p6_e2e",
          );
          await adapter.executeWriteQuery(
            "CREATE TABLE aux_p6_e2e.readings (id INTEGER PRIMARY KEY, x REAL, y REAL)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO aux_p6_e2e.readings VALUES (1, 1.0, 2.0), (2, 2.0, 4.0), (3, 3.0, 6.0), (4, 4.0, 8.0), (5, 100.0, 200.0)",
          );

          const callParityMcp = async (
            name: string,
            args: Record<string, unknown>,
          ): Promise<Record<string, unknown>> =>
            extractToolPayload(await client.callTool({ name, arguments: args }));

          expect(
            await callParityMcp("sqlite_stats_outliers", {
              table: "empty_p6",
              column: "x",
            }),
          ).toMatchObject({
            success: false,
            code: "STATS_INSUFFICIENT_SAMPLE",
          });
          expect(
            await callParityMcp("sqlite_stats_regression", {
              table: "empty_p6",
              xColumn: "x",
              yColumn: "y",
            }),
          ).toMatchObject({
            success: false,
            code: "STATS_INSUFFICIENT_SAMPLE",
          });

          expect(
            await callParityMcp("sqlite_stats_outliers", {
              table: "all_null_p6",
              column: "x",
            }),
          ).toMatchObject({
            success: false,
            code: "STATS_INSUFFICIENT_SAMPLE",
          });
          expect(
            await callParityMcp("sqlite_stats_regression", {
              table: "all_null_p6",
              xColumn: "x",
              yColumn: "y",
            }),
          ).toMatchObject({
            success: false,
            code: "STATS_INSUFFICIENT_SAMPLE",
          });

          const constOutZ = await callParityMcp("sqlite_stats_outliers", {
            table: "const_p6",
            column: "x",
            method: "zscore",
          });
          expect(constOutZ).toMatchObject({
            success: true,
            outlierCount: 0,
            totalRows: 3,
            stats: { mean: 42, stdDev: 0, lowerBound: 42, upperBound: 42 },
          });
          expect(
            await callParityMcp("sqlite_stats_regression", {
              table: "const_p6",
              xColumn: "x",
              yColumn: "y",
            }),
          ).toMatchObject({ success: false, code: "MATH_SINGULAR" });

          const extZeroOut = await callParityMcp("sqlite_stats_outliers", {
            table: "extreme_p6",
            column: "val",
            method: "iqr",
          });
          expect(extZeroOut).toMatchObject({
            success: true,
            totalRows: 5,
            outlierCount: 1,
            outliers: [{ value: 0, rowid: 1 }],
          });
          const extOutliers = Array.isArray(extZeroOut["outliers"])
            ? extZeroOut["outliers"]
            : [];
          expect(
            Object.is(
              isRecord(extOutliers[0]) ? extOutliers[0]["value"] : -0,
              -0,
            ),
          ).toBe(false);

          const int64Out = await callParityMcp("sqlite_stats_outliers", {
            table: "extreme_p6",
            column: "big",
            method: "iqr",
          });
          expect(int64Out).toMatchObject({
            success: true,
            totalRows: 5,
            outlierCount: 1,
            outliers: [{ value: 9223372036854776000, rowid: 5 }],
          });

          const spreadReg = await callParityMcp("sqlite_stats_regression", {
            table: "extreme_p6",
            xColumn: "sx",
            yColumn: "sy",
            degree: 1,
          });
          expect(spreadReg).toMatchObject({
            success: true,
            type: "linear",
            sampleSize: 3,
            rSquared: 1,
          });
          const spreadCoefs = isRecord(spreadReg["coefficients"])
            ? spreadReg["coefficients"]
            : {};
          expect(Number(spreadCoefs["linear"])).toBeCloseTo(1, 5);

          const kwOut = await callParityMcp("sqlite_stats_outliers", {
            table: "order",
            column: 'weird " col',
            method: "iqr",
          });
          expect(kwOut).toMatchObject({
            success: true,
            outlierCount: 1,
            outliers: [{ value: 50, rowid: 5 }],
          });
          const kwReg = await callParityMcp("sqlite_stats_regression", {
            table: "order",
            xColumn: 'weird " col',
            yColumn: 'y " col',
          });
          expect(kwReg).toMatchObject({
            success: true,
            sampleSize: 5,
            rSquared: 1,
          });

          const dotOutDirect = await callParityMcp("sqlite_stats_outliers", {
            column: '"dot.p6"."my.col"',
          });
          expect(dotOutDirect).toMatchObject({
            success: true,
            outlierCount: 1,
            outliers: [{ value: 100, rowid: 5 }],
          });
          const dotRegDirect = await callParityMcp("sqlite_stats_regression", {
            xColumn: '"dot.p6"."my.col"',
            yColumn: "y.col",
          });
          expect(dotRegDirect).toMatchObject({
            success: true,
            sampleSize: 5,
            rSquared: 1,
          });

          const wrOut = await callParityMcp("sqlite_stats_outliers", {
            table: "wr_p6",
            column: "val",
            method: "iqr",
          });
          expect(wrOut).toMatchObject({
            success: true,
            outlierCount: 1,
            outliers: [{ value: 500 }],
          });
          expect(
            await callParityMcp("sqlite_stats_outliers", {
              table: "wr_p6",
              column: "rowid",
            }),
          ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });

          const auxOut = await callParityMcp("sqlite_stats_outliers", {
            schema: "aux_p6_e2e",
            table: "readings",
            column: "x",
          });
          expect(auxOut).toMatchObject({
            success: true,
            outlierCount: 1,
            outliers: [{ value: 100, rowid: 5 }],
          });
          const auxReg = await callParityMcp("sqlite_stats_regression", {
            schema: "aux_p6_e2e",
            table: "readings",
            xColumn: "x",
            yColumn: "y",
          });
          expect(auxReg).toMatchObject({
            success: true,
            sampleSize: 5,
            rSquared: 1,
          });
          expect(
            await callParityMcp("sqlite_stats_outliers", {
              schema: "temp",
              table: "main.parity_series",
              column: "x",
            }),
          ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
          expect(
            await callParityMcp("sqlite_stats_outliers", {
              table: "readings.aux_p6_e2e",
              column: "x",
            }),
          ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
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
