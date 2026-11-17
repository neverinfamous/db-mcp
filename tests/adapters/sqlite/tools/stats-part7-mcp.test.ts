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
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createWindowRowNumberTool } from "../../../../src/adapters/sqlite/tools/stats/window/row-number.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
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
    expect(hypTool?.inputSchema.additionalProperties).toBe(false);
    expect(hypTool?.inputSchema.required).toBeUndefined();
    expect(Object.keys(hypTool?.inputSchema.properties ?? {}).length).toBe(43);

    for (const toolName of [
      "sqlite_window_row_number",
      "sqlite_stats_windowRowNumber",
    ]) {
      const winTool = listed.tools.find((t) => t.name === toolName);
      if (winTool !== undefined) {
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
  });
});
