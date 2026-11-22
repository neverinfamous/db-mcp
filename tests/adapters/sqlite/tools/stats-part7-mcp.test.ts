/**
 * Stats Part 7 MCP Transport Contract Tests
 *
 * End-to-end MCP (`McpServer` + `InMemoryTransport`) tests for `sqlite_stats_hypothesis`,
 * `sqlite_window_row_number`, and `sqlite_stats_windowRowNumber` (strict `tools/list` schemas,
 * grouped & two-column `ttest_two`, `ttest_one`, `chi_square`, FTS5/VIEW non-numeric rejection,
 * `limit`/`offset` aliases, long-content/BLOB payload caps, and explicit `schema` validation).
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
import { createWindowRowNumberTool } from "../../../../src/adapters/sqlite/tools/stats/window/row-number.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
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

describe("Stats Tools Part 7 (Hypothesis & Window RowNumber MCP Transport)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE trials (
        id INTEGER PRIMARY KEY,
        cohort TEXT,
        region TEXT,
        outcome TEXT,
        score REAL,
        baseline REAL,
        const_score REAL,
        notes TEXT,
        payload BLOB
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO trials (id, cohort, region, outcome, score, baseline, const_score, notes, payload) VALUES
      (1, 'control', 'north', 'pass', 10.0, 9.0, 50.0, 'short', X'CAFEBABE'),
      (2, 'control', 'north', 'fail', 12.0, 11.0, 50.0, NULL, NULL),
      (3, 'control', 'south', 'fail', 14.0, 10.0, 50.0, 'ok', X'0102'),
      (4, 'treatment', 'north', 'pass', 24.0, 10.0, 50.0, 'good', NULL),
      (5, 'treatment', 'south', 'pass', 26.0, 11.0, 50.0, NULL, NULL),
      (6, 'treatment', 'south', 'pass', 28.0, 9.0, 50.0, 'great', X'FFEE'),
      (7, NULL, 'west', 'pass', 999.0, 10.0, 50.0, 'ignored_null_group', NULL)
    `);

    mcpServer = new McpServer({ name: "test-stats-part7", version: "1.0.0" });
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

  it("should expose strict tools/list schemas over MCP without required primary lock-in or default clobbering", async () => {
    const listed = await client.listTools();
    const hypTool = listed.tools.find(
      (t) => t.name === "sqlite_stats_hypothesis",
    );
    assertNoDefaultOrNullSchema(hypTool?.inputSchema);
    expect(hypTool?.inputSchema.additionalProperties).toBe(false);
    expect(hypTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(hypTool?.inputSchema.properties ?? {}).length).toBe(43);

    for (const toolName of [
      "sqlite_window_row_number",
      "sqlite_stats_windowRowNumber",
    ]) {
      const winTool = listed.tools.find((t) => t.name === toolName);
      if (winTool !== undefined) {
        assertNoDefaultOrNullSchema(winTool.inputSchema);
        expect(winTool.inputSchema.additionalProperties).toBe(false);
        expect(winTool.inputSchema.required).toBeUndefined();
        expect(Object.keys(winTool.inputSchema.properties ?? {}).length).toBe(
          52,
        );
      }
    }
  });

  it("should execute ttest_one, two-column & grouped ttest_two, and chi_square with aliases and < / > filters over MCP", async () => {
    // 1. ttest_one with aliases (tableName, col, test, mu, db, where with < and >)
    const oneRes = await callMcp("sqlite_stats_hypothesis", {
      tableName: "trials",
      col: "score",
      test: "ttest_one",
      mu: 2,
      db: "main",
      where: "id > 0 AND id < 7",
    });
    assertNoUndefinedValues(oneRes);
    expect(oneRes["success"]).toBe(true);
    expect(oneRes["testType"]).toBe("ttest_one");
    expect(oneRes["degreesOfFreedom"]).toBe(5);
    expect(Number.isFinite(Number(oneRes["statistic"]))).toBe(true);
    expect(oneRes["significant"]).toBe(true);
    expect(
      isRecord(oneRes["details"]) ? oneRes["details"]["expectedMean"] : null,
    ).toBe(2);

    // 2. Two-column ttest_two (col1 + col2)
    const twoColRes = await callMcp("sqlite_stats_hypothesis", {
      tbl: "trials",
      col1: "score",
      col2: "baseline",
      type: "ttest_two",
      whereClause: "id < 7",
    });
    assertNoUndefinedValues(twoColRes);
    expect(twoColRes["success"]).toBe(true);
    expect(twoColRes["testType"]).toBe("ttest_two");
    expect(Number(twoColRes["statistic"])).toBeGreaterThan(2);

    // 3. Grouped 2-category ttest_two (groupColumn = 'cohort', excluding NULL cohort row id=7)
    const groupedRes = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "score",
      groupColumn: "cohort",
      testType: "ttest_two",
    });
    assertNoUndefinedValues(groupedRes);
    expect(groupedRes["success"]).toBe(true);
    expect(groupedRes["testType"]).toBe("ttest_two");
    // control = [10,12,14] (mean=12, var=4), treatment = [24,26,28] (mean=26, var=4)
    // Welch t = (12 - 26) / sqrt(4/3 + 4/3) = -14 / sqrt(8/3) = -8.5732, df = 4
    expect(Number(groupedRes["statistic"])).toBeCloseTo(-8.5732, 3);
    expect(Number(groupedRes["degreesOfFreedom"])).toBeCloseTo(4, 2);
    expect(groupedRes["significant"]).toBe(true);
    const details = isRecord(groupedRes["details"]) ? groupedRes["details"] : {};
    expect(details["groupColumn"]).toBe("cohort");
    expect(isRecord(details["group1"]) ? details["group1"]["group"] : "").toBe(
      "control",
    );
    expect(isRecord(details["group2"]) ? details["group2"]["group"] : "").toBe(
      "treatment",
    );

    // 4. chi_square contingency table on categorical text columns
    const chiRes = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "cohort",
      groupBy: "outcome",
      testType: "chi_square",
    });
    assertNoUndefinedValues(chiRes);
    expect(chiRes["success"]).toBe(true);
    expect(chiRes["testType"]).toBe("chi_square");
    expect(chiRes["degreesOfFreedom"]).toBe(1);
    expect(Number.isFinite(Number(chiRes["statistic"]))).toBe(true);
  });

  it("should enforce zero-variance, sample-size, group-count, FTS5/VIEW non-numeric, and explicit schema errors in sqlite_stats_hypothesis", async () => {
    // Zero variance in ttest_one (both equal to and different from expectedMean -> no NaN/Infinity)
    for (const expectedMean of [50, 40]) {
      const zeroVar = await callMcp("sqlite_stats_hypothesis", {
        table: "trials",
        column: "const_score",
        testType: "ttest_one",
        expectedMean,
      });
      expect(zeroVar["success"]).toBe(false);
      expect(zeroVar["code"]).toBe("STATS_COMPUTATION_FAILED");
    }

    // Small sample n = 1 -> STATS_INSUFFICIENT_SAMPLE
    const smallSample = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "score",
      testType: "ttest_one",
      whereClause: "id = 1",
    });
    expect(smallSample["success"]).toBe(false);
    expect(smallSample["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");

    // Grouped ttest_two with 3 distinct groups -> STATS_INVALID_GROUPS
    const threeGroups = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "score",
      groupColumn: "region",
      testType: "ttest_two",
    });
    expect(threeGroups["success"]).toBe(false);
    expect(threeGroups["code"]).toBe("STATS_INVALID_GROUPS");

    // Grouped ttest_two with insufficient sample in one group (n = 1) -> STATS_INSUFFICIENT_SAMPLE
    const smallGroup = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "score",
      groupColumn: "cohort",
      testType: "ttest_two",
      whereClause: "id IN (1, 4, 5)",
    });
    expect(smallGroup["success"]).toBe(false);
    expect(smallGroup["code"]).toBe("STATS_INSUFFICIENT_SAMPLE");

    // Grouped ttest_two with zero variance in both groups -> STATS_COMPUTATION_FAILED
    const zeroGroupVar = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "const_score",
      groupColumn: "cohort",
      testType: "ttest_two",
    });
    expect(zeroGroupVar["success"]).toBe(false);
    expect(zeroGroupVar["code"]).toBe("STATS_COMPUTATION_FAILED");

    // chi_square single category & empty dataset -> STATS_INSUFFICIENT_CATEGORIES
    const singleCat = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "cohort",
      groupColumn: "outcome",
      testType: "chi_square",
      whereClause: "cohort = 'treatment'",
    });
    expect(singleCat["success"]).toBe(false);
    expect(singleCat["code"]).toBe("STATS_INSUFFICIENT_CATEGORIES");

    // FTS5 virtual text column & pure-text VIEW -> VALIDATION_ERROR ("not numeric"), while UNINDEXED numeric succeeds
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, rating UNINDEXED)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, rating) VALUES ('alpha', 10), ('beta', 20), ('gamma', 30)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_trial_views AS SELECT cohort || '_txt' AS txt_expr, score * 2 AS dbl_score FROM trials WHERE cohort IS NOT NULL",
    );

    const ftsTextErr = await callMcp("sqlite_stats_hypothesis", {
      table: "docs_fts",
      column: "title",
      testType: "ttest_one",
    });
    expect(ftsTextErr["success"]).toBe(false);
    expect(ftsTextErr["code"]).toBe("VALIDATION_ERROR");
    expect(String(ftsTextErr["error"])).toContain("not numeric");

    const viewTextErr = await callMcp("sqlite_stats_hypothesis", {
      table: "v_trial_views",
      column: "txt_expr",
      testType: "ttest_one",
    });
    expect(viewTextErr["success"]).toBe(false);
    expect(viewTextErr["code"]).toBe("VALIDATION_ERROR");

    const ftsNumOk = await callMcp("sqlite_stats_hypothesis", {
      table: "docs_fts",
      column: "rating",
      testType: "ttest_one",
      expectedMean: 15,
    });
    expect(ftsNumOk["success"]).toBe(true);

    const viewNumOk = await callMcp("sqlite_stats_hypothesis", {
      table: "v_trial_views",
      column: "dbl_score",
      testType: "ttest_one",
      expectedMean: 20,
    });
    expect(viewNumOk["success"]).toBe(true);

    // Explicit schema errors: DATABASE_NOT_FOUND, INVALID_IDENTIFIER, cross-schema TABLE_NOT_FOUND
    const dbNotFound = await callMcp("sqlite_stats_hypothesis", {
      schema: "nonexistent_db",
      table: "trials",
      column: "score",
      testType: "ttest_one",
    });
    expect(dbNotFound["code"]).toBe("DATABASE_NOT_FOUND");

    for (const badSchema of ["main.sub", "main.", ".main"]) {
      const badIdent = await callMcp("sqlite_stats_hypothesis", {
        schema: badSchema,
        table: "trials",
        column: "score",
        testType: "ttest_one",
      });
      expect(badIdent["code"]).toBe("INVALID_IDENTIFIER");
    }

    const crossSchemaMissing = await callMcp("sqlite_stats_hypothesis", {
      schema: "temp",
      table: "trials",
      column: "score",
      testType: "ttest_one",
    });
    expect(crossSchemaMissing["code"]).toBe("TABLE_NOT_FOUND");

    // Unknown argument rejected by MCP strict schema
    const unknownArg = await client.callTool({
      name: "sqlite_stats_hypothesis",
      arguments: {
        table: "trials",
        column: "score",
        testType: "ttest_one",
        bogusParam: 123,
      },
    });
    expect(unknownArg.isError).toBe(true);
  });

  it("should execute sqlite_window_row_number with aliases, maxRows > 20 without default clobbering, NULL ordering, payloads, and error guards over MCP", async () => {
    // 1. Multi-column orderBy + partitionBy + selectColumns + skip + < / > filter
    const partRes = await callMcp("sqlite_window_row_number", {
      tableName: "trials",
      orderBy: "score DESC, id ASC",
      partitionBy: "cohort",
      selectColumns: ["id", "cohort", "score", "payload"],
      n: 4,
      skip: 1,
      whereClause: "id > 0 AND id < 7",
    });
    assertNoUndefinedValues(partRes);
    expect(partRes["success"]).toBe(true);
    expect(partRes["rowCount"]).toBe(4);
    const rows = Array.isArray(partRes["rows"]) ? partRes["rows"] : [];
    expect(rows[0]).toMatchObject({
      id: 2,
      cohort: "control",
      score: 12,
      row_number: 2,
    });

    // 2. maxRows > 20 must NOT be capped by default limit: 20
    await adapter.executeWriteQuery(
      "CREATE TABLE seq_30 (id INTEGER PRIMARY KEY, body TEXT)",
    );
    const vals30 = Array.from(
      { length: 30 },
      (_, i) => `(${i + 1}, '${"x".repeat(300)}')`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO seq_30 VALUES ${vals30.join(",")}`,
    );
    const over20 = await callMcp("sqlite_window_row_number", {
      table: "seq_30",
      orderColumn: "id",
      direction: "ASC",
      maxRows: 28,
    });
    assertNoUndefinedValues(over20);
    expect(over20["success"]).toBe(true);
    expect(over20["rowCount"]).toBe(28);
    expect(typeof over20["hint"]).toBe("string");

    // 3. NULLS FIRST + empty result set
    const nullsFirst = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "notes ASC NULLS FIRST, id ASC",
      selectColumns: ["id", "notes"],
      limit: 2,
    });
    const nfRows = Array.isArray(nullsFirst["rows"]) ? nullsFirst["rows"] : [];
    expect(nfRows[0]).toEqual({ id: 2, notes: null, row_number: 1 });

    const emptyRes = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "id ASC",
      selectColumns: ["id", "score"],
      whereClause: "id > 9999",
    });
    expect(emptyRes).toEqual({ success: true, rowCount: 0, rows: [] });

    // 4. Explicit schema & clause validation errors
    const dbNotFound = await callMcp("sqlite_window_row_number", {
      schema: "nonexistent_db",
      table: "trials",
      orderBy: "id",
    });
    expect(dbNotFound["code"]).toBe("DATABASE_NOT_FOUND");

    for (const badSchema of ["main.sub", "main.", ".main"]) {
      const badIdent = await callMcp("sqlite_window_row_number", {
        schema: badSchema,
        table: "trials",
        orderBy: "id",
      });
      expect(badIdent["code"]).toBe("INVALID_IDENTIFIER");
    }

    const badCol = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "id",
      selectColumns: ["missing_col"],
    });
    expect(badCol["code"]).toBe("COLUMN_NOT_FOUND");

    const badOrder = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "score; DROP TABLE trials",
    });
    expect(badOrder["code"]).toBe("NATIVE_WINDOW_INVALID_ORDERBY");

    const unsafeWhere = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "id",
      whereClause: "1=1; DROP TABLE trials",
    });
    expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    const unknownArg = await client.callTool({
      name: "sqlite_window_row_number",
      arguments: { table: "trials", orderBy: "id", bogusKey: true },
    });
    expect(unknownArg.isError).toBe(true);

    // 5. Shared WASM/stats sqlite_stats_windowRowNumber handler parity (maxRows > 20 + DATABASE_NOT_FOUND)
    const statsWinTool = createWindowRowNumberTool(asSqliteAdapter(adapter));
    const ctx = { timestamp: new Date(), requestId: "test-stats-win-rn" };
    const statsWinOver20 = await statsWinTool.handler(
      {
        table: "seq_30",
        orderColumn: "id",
        direction: "ASC",
        maxRows: 26,
      },
      ctx,
    );
    expect(isRecord(statsWinOver20) ? statsWinOver20["rowCount"] : 0).toBe(26);

    const statsWinDbMissing = await statsWinTool.handler(
      { schema: "nonexistent_db", table: "trials", orderBy: "id" },
      ctx,
    );
    expect(
      isRecord(statsWinDbMissing) ? statsWinDbMissing["code"] : "",
    ).toBe("DATABASE_NOT_FOUND");
  });

  it("should gate Code Mode coercions and reject invalid columns/direction without symbol leaks", async () => {
    // 1. Direct MCP rejects Code Mode synonyms, string numbers, snake_case, CSV lists, and table.column splitting
    for (const [toolName, directRejected] of [
      [
        "sqlite_stats_hypothesis",
        {
          table: "trials",
          column: "score",
          test: "one_sample_ttest",
          expectedMean: 2,
        },
      ],
      [
        "sqlite_stats_hypothesis",
        {
          table: "trials",
          column: "score",
          testType: "ttest_one",
          expectedMean: "2",
        },
      ],
      [
        "sqlite_stats_hypothesis",
        { table_name: "trials", column: "score", testType: "ttest_one" },
      ],
      [
        "sqlite_stats_hypothesis",
        { table: "trials.score", testType: "ttest_one" },
      ],
      [
        "sqlite_window_row_number",
        { table: "seq_30", orderBy: "id", selectColumns: "id, label" },
      ],
      [
        "sqlite_window_row_number",
        { table: "seq_30", orderBy: "id", limit: "5" },
      ],
      [
        "sqlite_window_row_number",
        { table: "seq_30.id", direction: "ASC" },
      ],
    ] as const) {
      const res = await callMcp(toolName, directRejected);
      expect(res["success"]).toBe(false);
    }

    // 2. Regression: invalid `columns` tuple/arity must report readable field errors (no `received symbol`)
    for (const badColsArgs of [
      { table: "trials", testType: "ttest_one", columns: ["score", "baseline"] },
      { table: "trials", testType: "ttest_one", columns: [] },
      { table: "trials", testType: "ttest_two", columns: ["score", "baseline", "cohort"] },
    ]) {
      const res = await callMcp("sqlite_stats_hypothesis", badColsArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toContain("received symbol");
    }

    // 3. Regression: invalid `direction` must report readable direction error (no `received symbol`)
    const badNativeDir = await callMcp("sqlite_window_row_number", {
      table: "seq_30",
      orderBy: "id",
      direction: "SIDEWAYS",
    });
    expect(badNativeDir["success"]).toBe(false);
    expect(badNativeDir["code"]).toBe("VALIDATION_ERROR");
    expect(String(badNativeDir["error"] ?? "")).toContain("direction");
    expect(String(badNativeDir["error"] ?? "")).not.toContain("received symbol");

    const statsWinTool = createWindowRowNumberTool(asSqliteAdapter(adapter));
    const badStatsDir = await statsWinTool.handler(
      { table: "seq_30", orderBy: "id", direction: "SIDEWAYS" },
      { timestamp: new Date(), requestId: "test-bad-stats-dir" },
    );
    expect(isRecord(badStatsDir) && badStatsDir["success"]).toBe(false);
    expect(isRecord(badStatsDir) ? badStatsDir["code"] : "").toBe(
      "VALIDATION_ERROR",
    );
    expect(isRecord(badStatsDir) ? String(badStatsDir["error"] ?? "") : "").toContain(
      "direction",
    );
    expect(
      isRecord(badStatsDir) ? String(badStatsDir["error"] ?? "") : "",
    ).not.toContain("received symbol");

    // 4. Blank canonical overrides, dotted aliases, blank schema, and swapped schema rejection in Direct MCP
    for (const [toolName, badBlankArgs] of [
      [
        "sqlite_stats_hypothesis",
        { column: "   ", col: "trials.score", testType: "ttest_one" },
      ],
      [
        "sqlite_stats_hypothesis",
        {
          column: "   ",
          columns: ["trials.score", "trials.baseline"],
          testType: "ttest_two",
        },
      ],
      [
        "sqlite_stats_hypothesis",
        {
          column: "trials.score",
          column2: "   ",
          col2: "trials.baseline",
          testType: "ttest_two",
        },
      ],
      [
        "sqlite_window_row_number",
        { orderBy: "   ", col: "trials.score" },
      ],
      [
        "sqlite_window_row_number",
        { orderBy: "   ", orderColumn: "trials.score", direction: "DESC" },
      ],
      [
        "sqlite_window_row_number",
        { table: "trials", orderBy: "score", selectColumns: ['""'] },
      ],
      [
        "sqlite_window_row_number",
        { table: "trials", orderBy: "score", selectColumns: ["id"], cols: ['""'] },
      ],
    ] as const) {
      const res = await callMcp(toolName, badBlankArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toContain("received symbol");
    }

    for (const badBlankWin of [
      { orderBy: "   ", col: "trials.score" },
      { orderBy: "   ", orderColumn: "trials.score", direction: "DESC" },
      { table: "trials", orderBy: "score", selectColumns: ['""'] },
    ]) {
      const res = await statsWinTool.handler(badBlankWin, {
        timestamp: new Date(),
        requestId: "test-stats-win-blank",
      });
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) ? res["code"] : "").toBe("VALIDATION_ERROR");
    }

    const blankSchemaHyp = await callMcp("sqlite_stats_hypothesis", {
      table: "trials",
      column: "score",
      testType: "ttest_one",
      schema: "   ",
      db: "main",
    });
    expect(blankSchemaHyp["code"]).toBe("INVALID_IDENTIFIER");

    const blankSchemaRn = await callMcp("sqlite_window_row_number", {
      table: "trials",
      orderBy: "score",
      schema: "   ",
      db: "main",
    });
    expect(blankSchemaRn["code"]).toBe("INVALID_IDENTIFIER");

    // 5. Embedded quotes, reserved keywords, dotted identifiers, WITHOUT ROWID, and swapped-schema rejection
    await adapter.executeWriteQuery(
      'CREATE TABLE "order" ("select" TEXT, "weird "" col" REAL, "y "" col" REAL)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "order" VALUES (\'a\', 10.0, 12.0), (\'a\', 20.0, 22.0), (\'b\', 30.0, 32.0), (\'b\', 40.0, 42.0)',
    );
    const kwHyp = await callMcp("sqlite_stats_hypothesis", {
      table: "order",
      column: 'weird " col',
      groupColumn: "select",
      testType: "ttest_two",
    });
    expect(kwHyp["success"]).toBe(true);

    const kwRn = await callMcp("sqlite_window_row_number", {
      table: "order",
      orderBy: 'weird " col DESC',
      partitionBy: "select",
      selectColumns: ["select", 'weird " col'],
    });
    expect(kwRn["success"]).toBe(true);
    expect(kwRn["rowCount"]).toBe(4);
    const kwRows = Array.isArray(kwRn["rows"]) ? kwRn["rows"] : [];
    expect(kwRows[0]).toEqual({
      select: "a",
      'weird " col': 20,
      row_number: 1,
    });

    const kwStatsWin = await statsWinTool.handler(
      {
        table: "order",
        orderBy: 'weird " col DESC',
        partitionBy: "select",
        selectColumns: ["select", 'weird " col'],
      },
      { timestamp: new Date(), requestId: "test-kw-stats-win" },
    );
    expect(isRecord(kwStatsWin) && kwStatsWin["success"]).toBe(true);
    expect(isRecord(kwStatsWin) ? kwStatsWin["rowCount"] : 0).toBe(4);

    expect(
      await callMcp("sqlite_stats_hypothesis", {
        table: "trials.main",
        column: "score",
        testType: "ttest_one",
      }),
    ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
    expect(
      await callMcp("sqlite_window_row_number", {
        table: "trials.main",
        orderBy: "score",
      }),
    ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
    expect(
      await statsWinTool.handler(
        { table: "trials.main", orderBy: "score" },
        { timestamp: new Date(), requestId: "test-swapped-stats-win" },
      ),
    ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Stats Tools Part 7 E2E MCP + Code Mode Parity (%s)",
  (backend) => {
    afterEach(() => {
      clearToolScopes();
    });

    it("executes direct MCP and Code Mode parity checks across edge schemas and extreme values", async () => {
      const adapter: SqliteAdapterType =
        backend === "native"
          ? asSqliteAdapter(new NativeSqliteAdapter())
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE empty_p7 (id INTEGER PRIMARY KEY, x REAL, y REAL, grp TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE all_null_p7 (id INTEGER PRIMARY KEY, x REAL, y REAL, grp TEXT)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO all_null_p7 VALUES (1, NULL, NULL, NULL), (2, NULL, NULL, NULL)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE const_p7 (id INTEGER PRIMARY KEY, x REAL, y REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO const_p7 VALUES (1, 42.0, 1.0), (2, 42.0, 2.0), (3, 42.0, 3.0)",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE extreme_p7 (id INTEGER PRIMARY KEY, grp TEXT, val REAL, big INTEGER, sx REAL, sy REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO extreme_p7 VALUES " +
            "(1, 'a', -0.0, 9223372036854775807, -1.5e308, -1.5e308), " +
            "(2, 'a', 1.0, 9223372036854775805, -1.5e308, 1.5e308), " +
            "(3, 'a', 1e999, 9223372036854775803, 1.5e308, -1.5e308), " +
            "(4, 'b', -1e999, -9223372036854775808, NULL, NULL), " +
            "(5, 'b', 10.0, -9223372036854775806, NULL, NULL), " +
            "(6, 'b', 14.0, -9223372036854775804, NULL, NULL)",
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "order" ("select" TEXT, "weird "" col" REAL, "y "" col" REAL)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "order" VALUES (\'a\', 1.0, 3.0), (\'a\', 2.0, 5.0), (\'b\', 3.0, 7.0), (\'b\', 4.0, 9.0)',
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.p7" ("my.col" REAL, "y.col" REAL)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "dot.p7" VALUES (1.0, 2.0), (2.0, 4.0), (3.0, 6.0), (4.0, 8.0)',
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE wr_p7 (k TEXT PRIMARY KEY, val REAL) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO wr_p7 VALUES ('a', 10), ('b', 20), ('c', 30), ('d', 40)",
        );
        await adapter.executeScript(
          "ATTACH DATABASE ':memory:' AS aux_p7_e2e",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_p7_e2e.readings (id INTEGER PRIMARY KEY, grp TEXT, x REAL, y REAL)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO aux_p7_e2e.readings VALUES (1, 'a', 10, 1), (2, 'a', 12, 2), (3, 'b', 24, 3), (4, 'b', 26, 4)",
        );

        const server = new McpServer({
          name: `stats7-${backend}`,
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
        const parityClient = new Client({
          name: "parity-client",
          version: "1.0.0",
        });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), parityClient.connect(ct)]);

        try {
          const callParityMcp = async (
            name: string,
            args: Record<string, unknown>,
          ): Promise<Record<string, unknown>> =>
            extractToolPayload(
              await parityClient.callTool({ name, arguments: args }),
            );

          // Empty & all-NULL tables
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "empty_p7",
              column: "x",
              testType: "ttest_one",
            }),
          ).toMatchObject({ success: false, code: "STATS_INSUFFICIENT_SAMPLE" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "all_null_p7",
              column: "x",
              testType: "ttest_one",
            }),
          ).toMatchObject({ success: false, code: "STATS_INSUFFICIENT_SAMPLE" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "const_p7",
              column: "x",
              testType: "ttest_one",
              expectedMean: 42,
            }),
          ).toMatchObject({ success: false, code: "STATS_COMPUTATION_FAILED" });

          // Extreme floats + grouped Welch ttest_two with conditions
          const extOne = await callParityMcp("sqlite_stats_hypothesis", {
            table: "extreme_p7",
            column: "sx",
            testType: "ttest_one",
            expectedMean: 0,
          });
          expect(extOne["success"]).toBe(true);
          expect(Number.isFinite(Number(extOne["statistic"]))).toBe(true);

          const groupedCond = await callParityMcp("sqlite_stats_hypothesis", {
            table: "extreme_p7",
            column: "val",
            groupColumn: "grp",
            testType: "ttest_two",
            conditions: [{ column: "id", operator: ">", value: 0 }],
          });
          expect(groupedCond["success"]).toBe(true);
          expect(groupedCond["testType"]).toBe("ttest_two");

          // -0.0 normalization
          const negZero = await callParityMcp("sqlite_stats_hypothesis", {
            table: "extreme_p7",
            column: "val",
            testType: "ttest_one",
            whereClause: "id IN (1, 2)",
            expectedMean: -0,
          });
          expect(negZero["success"]).toBe(true);
          const nzDetails = isRecord(negZero["details"])
            ? negZero["details"]
            : {};
          expect(Object.is(nzDetails["expectedMean"], -0)).toBe(false);

          // Quoted/reserved keywords, dotted tables, WITHOUT ROWID, and attached DBs
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "order",
              column: 'weird " col',
              column2: 'y " col',
              testType: "ttest_two",
            }),
          ).toMatchObject({ success: true, testType: "ttest_two" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              column: '"dot.p7"."my.col"',
              testType: "ttest_one",
              expectedMean: 0,
            }),
          ).toMatchObject({ success: true, testType: "ttest_one" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "wr_p7",
              column: "val",
              testType: "ttest_one",
              expectedMean: 10,
            }),
          ).toMatchObject({ success: true, testType: "ttest_one" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "wr_p7",
              column: "rowid",
              testType: "ttest_one",
            }),
          ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              schema: "aux_p7_e2e",
              table: "readings",
              column: "x",
              groupColumn: "grp",
              testType: "ttest_two",
            }),
          ).toMatchObject({ success: true, testType: "ttest_two" });
          expect(
            await callParityMcp("sqlite_stats_hypothesis", {
              table: "readings.aux_p7_e2e",
              column: "x",
              testType: "ttest_one",
            }),
          ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

          // Code Mode parity
          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const statsApi = api.stats as Record<
            string,
            (...args: unknown[]) => Promise<unknown>
          >;
          const cmHyp = (await statsApi["statsHypothesis"]?.(
            "aux_p7_e2e.readings",
            "x",
            "ttest_one",
            10,
          )) as { success: boolean; testType?: string };
          expect(cmHyp).toMatchObject({
            success: true,
            testType: "ttest_one",
          });

          // Window RowNumber checks (shared tool on both Native/WASM + native MCP tool on Native)
          const statsWinTool = createWindowRowNumberTool(adapter);
          const directCtx = {
            timestamp: new Date(),
            requestId: `parity-rn-${backend}`,
          };
          const invokeRowNumber = async (
            args: Record<string, unknown>,
          ): Promise<Record<string, unknown>> => {
            if (backend === "native") {
              return callParityMcp("sqlite_window_row_number", args);
            }
            const res = await statsWinTool.handler(args, directCtx);
            return isRecord(res) ? res : {};
          };

          expect(
            await invokeRowNumber({
              table: "empty_p7",
              orderBy: "id",
            }),
          ).toEqual({ success: true, rowCount: 0, rows: [] });
          expect(
            await invokeRowNumber({
              table: "all_null_p7",
              orderBy: "x ASC NULLS FIRST, id ASC",
            }),
          ).toMatchObject({ success: true, rowCount: 2 });
          expect(
            await invokeRowNumber({
              table: "extreme_p7",
              orderBy: "id ASC",
              selectColumns: ["id", "big"],
              limit: 2,
            }),
          ).toMatchObject({
            success: true,
            rowCount: 2,
            rows: [
              { id: 1, big: "9223372036854775807", row_number: 1 },
              { id: 2, big: "9223372036854775805", row_number: 2 },
            ],
          });
          expect(
            await invokeRowNumber({
              table: "order",
              orderBy: 'weird " col DESC',
              partitionBy: "select",
              selectColumns: ["select", 'weird " col'],
            }),
          ).toMatchObject({ success: true, rowCount: 4 });
          expect(
            await invokeRowNumber({
              orderBy: '"dot.p7"."my.col" DESC',
              limit: 2,
            }),
          ).toMatchObject({ success: true, rowCount: 2 });
          expect(
            await invokeRowNumber({
              table: "wr_p7",
              orderBy: "val DESC",
              selectColumns: ["k", "val"],
            }),
          ).toMatchObject({ success: true, rowCount: 4 });
          expect(
            await invokeRowNumber({
              table: "wr_p7",
              orderBy: "rowid",
            }),
          ).toMatchObject({ success: false, code: "COLUMN_NOT_FOUND" });
          expect(
            await invokeRowNumber({
              schema: "aux_p7_e2e",
              table: "readings",
              orderBy: "x DESC",
            }),
          ).toMatchObject({ success: true, rowCount: 4 });
          expect(
            await invokeRowNumber({
              table: "readings.aux_p7_e2e",
              orderBy: "x",
            }),
          ).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });
        } finally {
          await parityClient.close();
          await server.close();
        }
      } finally {
        await adapter.disconnect();
      }
    });
  },
);
