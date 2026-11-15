/**
 * Stats Part 6 MCP Transport Contract Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and handler
 * regression tests for `sqlite_stats_outliers` and `sqlite_stats_regression`:
 * - `tools/list` schema strictness (`additionalProperties: false`, no required primary lock-in,
 *   no field-level default clobbering)
 * - MCP `tools/call` preservation of table/column/xColumn/yColumn/columns/threshold/maxOutliers/degree/schema/where aliases
 *   (including `maxOutliers > 100` not capped by default `limit: 100`, `independent`/`dependent`, `order`/`polyDegree`/`type`, and `<` / `>` filters)
 * - Edge cases: zero variance (`stdDev === 0`, `iqr === 0`), small samples (`n = 0`, `n = 1`, `n <= degree`),
 *   `NULL` exclusion, self-regression (`slope: 1`, `intercept: 0`, `rSquared: 1`), singular/collinear X (`MATH_SINGULAR`),
 *   pure-text FTS5 / computed `VIEW` rejection (`VALIDATION_ERROR`) vs numeric `UNINDEXED` FTS5 / `VIEW` success
 * - Domain & validation errors: `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, `TABLE_NOT_FOUND`,
 *   `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`, and non-plain object rejection
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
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
    expect(outlierTool?.inputSchema.additionalProperties).toBe(false);
    expect(outlierTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(outlierTool?.inputSchema.properties ?? {}).length).toBe(
      32,
    );

    const regTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_regression",
    );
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

    // Temp schema disambiguation over MCP
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE sales (id INTEGER PRIMARY KEY, x REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.sales VALUES (1, 10), (2, 10), (3, 10), (4, 10), (5, 10), (6, 999)",
    );
    const tempOut = await callMcp("sqlite_stats_outliers", {
      schema: "temp",
      table: "sales.x",
    });
    assertNoUndefinedValues(tempOut);
    expect(tempOut["success"]).toBe(true);
    expect(tempOut["totalRows"]).toBe(6);
    expect(tempOut["outliers"]).toEqual([{ value: 999, rowid: 6 }]);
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
});
