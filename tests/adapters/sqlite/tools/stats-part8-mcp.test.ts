/**
 * Stats Part 8 MCP Transport Contract Tests
 *
 * End-to-end MCP (`McpServer` + `InMemoryTransport`) tests for `sqlite_window_rank`,
 * `sqlite_stats_windowRank`, `sqlite_window_lag_lead`, and `sqlite_stats_windowLagLead`:
 * - Strict `tools/list` schemas (`additionalProperties: false`, no required lock-in, 63 & 67 props)
 * - `rank`, `dense_rank`, `percent_rank` (tie gaps vs consecutive vs [0, 1], single-row partition === 0),
 *   and `cume_dist`
 * - `lag` & `lead` with `offset` (`0`, `1`, `2`), `defaultValue` (number, boolean, `null`, single-quoted
 *   SQL string), `direction` vs `orderDirection`, `maxRows > 20` without default clobbering, `<` / `>` filters
 * - Explicit `schema` validation (`DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`),
 *   `COLUMN_NOT_FOUND`, `NATIVE_WINDOW_INVALID_ORDERBY`, `NATIVE_WINDOW_INVALID_PARTITIONBY`,
 *   `UNSAFE_WHERE_CLAUSE`, empty result sets, BLOB/long-text/int64 formatting, and shared/WASM parity.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { createWindowRankTool } from "../../../../src/adapters/sqlite/tools/stats/window/rank.js";
import { createWindowLagLeadTool } from "../../../../src/adapters/sqlite/tools/stats/window/lag-lead.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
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

describe("Stats Tools Part 8 (Window Rank & Lag/Lead MCP Transport)", () => {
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
      CREATE TABLE ranked_sales (
        id INTEGER PRIMARY KEY,
        dept TEXT,
        rep TEXT,
        score REAL,
        big_id INTEGER,
        payload BLOB
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO ranked_sales (id, dept, rep, score, big_id, payload) VALUES
      (1, 'east', 'Alice', 100.0, 9007199254740993, X'CAFEBABE'),
      (2, 'east', 'Bob',   100.0, 9007199254740995, NULL),
      (3, 'east', 'Cara',   80.0, 42,               X'0102'),
      (4, 'east', 'Dan',    50.0, 43,               NULL),
      (5, 'west', 'Eve',    90.0, 44,               NULL),
      (6, 'solo', 'Frank',  75.0, 45,               NULL),
      (7, 'west', 'Grace', 120.0, 46,               X'FFEE')
    `);

    await adapter.executeWriteQuery(
      "CREATE TABLE seq_30 (id INTEGER PRIMARY KEY, val INTEGER, body TEXT)",
    );
    const vals30 = Array.from(
      { length: 30 },
      (_, i) => `(${i + 1}, ${(i + 1) * 10}, '${"x".repeat(300)}')`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO seq_30 VALUES ${vals30.join(",")}`,
    );

    mcpServer = new McpServer({ name: "test-stats-part8", version: "1.0.0" });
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

    for (const toolName of ["sqlite_window_rank", "sqlite_stats_windowRank"]) {
      const rankTool = listed.tools.find((t) => t.name === toolName);
      if (rankTool !== undefined) {
        expect(rankTool.inputSchema.additionalProperties).toBe(false);
        expect(rankTool.inputSchema.required).toBeUndefined();
        expect(Object.keys(rankTool.inputSchema.properties ?? {}).length).toBe(
          63,
        );
      }
    }

    for (const toolName of [
      "sqlite_window_lag_lead",
      "sqlite_stats_windowLagLead",
    ]) {
      const lagTool = listed.tools.find((t) => t.name === toolName);
      if (lagTool !== undefined) {
        expect(lagTool.inputSchema.additionalProperties).toBe(false);
        expect(lagTool.inputSchema.required).toBeUndefined();
        expect(Object.keys(lagTool.inputSchema.properties ?? {}).length).toBe(
          67,
        );
      }
    }
  });

  it("should execute sqlite_window_rank across rank/dense_rank/percent_rank/cume_dist, ties, single-row partition, maxRows > 20, and < / > filters", async () => {
    // 1. RANK tie gaps (1, 1, 3, 4) with < and > whereClause + >53-bit int64 preservation
    const rankRes = await callMcp("sqlite_window_rank", {
      tableName: "ranked_sales",
      orderBy: "score DESC",
      partitionBy: "dept",
      selectColumns: ["id", "dept", "score", "big_id", "payload"],
      whereClause: "id > 0 AND id < 7",
    });
    assertNoUndefinedValues(rankRes);
    expect(rankRes["success"]).toBe(true);
    expect(rankRes["rankType"]).toBe("rank");
    const rankRows = Array.isArray(rankRes["rows"]) ? rankRes["rows"] : [];
    const eastRanks = rankRows
      .filter((r) => isRecord(r) && r["dept"] === "east")
      .map((r) => (isRecord(r) ? r["rank"] : null));
    expect(eastRanks).toEqual([1, 1, 3, 4]);
    const firstEast = rankRows.find((r) => isRecord(r) && r["id"] === 1);
    expect(isRecord(firstEast) ? firstEast["big_id"] : null).toBe(
      "9007199254740993",
    );

    // 2. DENSE_RANK consecutive ties (1, 1, 2, 3) via alias `type`
    const denseRes = await callMcp("sqlite_window_rank", {
      tbl: "ranked_sales",
      orderColumn: "score",
      direction: "DESC",
      type: "dense_rank",
      partition: "dept",
      selectColumns: ["id", "dept", "score"],
      where: "dept = 'east'",
    });
    expect(denseRes["rankType"]).toBe("dense_rank");
    const denseRows = Array.isArray(denseRes["rows"]) ? denseRes["rows"] : [];
    expect(denseRows.map((r) => (isRecord(r) ? r["dense_rank"] : null))).toEqual(
      [1, 1, 2, 3],
    );

    // 3. PERCENT_RANK [0, 1] ties (0, 0, 2/3, 1) AND single-row partition ('solo' -> 0)
    const pctRes = await callMcp("sqlite_window_rank", {
      table: "ranked_sales",
      orderBy: "score DESC",
      partitionBy: "dept",
      method: "percent_rank",
      selectColumns: ["id", "dept", "score"],
      whereClause: "dept IN ('east', 'solo')",
    });
    expect(pctRes["rankType"]).toBe("percent_rank");
    const pctRows = Array.isArray(pctRes["rows"]) ? pctRes["rows"] : [];
    const eastPct = pctRows
      .filter((r) => isRecord(r) && r["dept"] === "east")
      .map((r) => Number(isRecord(r) ? r["percent_rank"] : -1));
    expect(eastPct[0]).toBe(0);
    expect(eastPct[1]).toBe(0);
    expect(eastPct[2]).toBeCloseTo(2 / 3, 6);
    expect(eastPct[3]).toBe(1);
    const soloRow = pctRows.find((r) => isRecord(r) && r["dept"] === "solo");
    expect(isRecord(soloRow) ? soloRow["percent_rank"] : null).toBe(0);

    // 4. CUME_DIST + pagination skip + maxRows > 20 without default clobbering + long-text hint
    const cumeOver20 = await callMcp("sqlite_window_rank", {
      table: "seq_30",
      orderBy: "val ASC",
      func: "cume_dist",
      maxRows: 26,
      skip: 2,
    });
    assertNoUndefinedValues(cumeOver20);
    expect(cumeOver20["success"]).toBe(true);
    expect(cumeOver20["rankType"]).toBe("cume_dist");
    expect(cumeOver20["rowCount"]).toBe(26);
    expect(typeof cumeOver20["hint"]).toBe("string");

    // 5. Empty result set
    const emptyRank = await callMcp("sqlite_window_rank", {
      table: "ranked_sales",
      orderBy: "score DESC",
      selectColumns: ["id", "score"],
      whereClause: "id > 9999",
    });
    expect(emptyRank).toEqual({
      success: true,
      rankType: "rank",
      rowCount: 0,
      rows: [],
    });
  });

  it("should execute sqlite_window_lag_lead across lag/lead, offsets, single-quoted defaultValue, direction vs orderDirection, and maxRows > 20", async () => {
    // 1. LAG partitioned with defaultValue: 0 and < / > filter
    const lagRes = await callMcp("sqlite_window_lag_lead", {
      tableName: "ranked_sales",
      valueColumn: "score",
      orderBy: "id ASC",
      partitionBy: "dept",
      defaultValue: 0,
      selectColumns: ["id", "dept", "score"],
      whereClause: "dept = 'east' AND id > 0 AND id < 5",
    });
    assertNoUndefinedValues(lagRes);
    expect(lagRes["success"]).toBe(true);
    expect(lagRes["direction"]).toBe("lag");
    expect(lagRes["offset"]).toBe(1);
    const lagRows = Array.isArray(lagRes["rows"]) ? lagRes["rows"] : [];
    expect(lagRows.map((r) => (isRecord(r) ? r["lag_value"] : null))).toEqual([
      0, 100, 100, 80,
    ]);

    // 2. LEAD with offset: 2 and single-quoted string defaultValue (parameterized SQL safety)
    const leadRes = await callMcp("sqlite_window_lag_lead", {
      table: "ranked_sales",
      column: "rep",
      orderColumn: "id",
      orderDirection: "ASC",
      direction: "lead",
      offset: 2,
      defaultValue: "N/A ('end'); DROP TABLE ranked_sales;--",
      selectColumns: ["id", "rep"],
      whereClause: "dept = 'east'",
    });
    assertNoUndefinedValues(leadRes);
    expect(leadRes["success"]).toBe(true);
    expect(leadRes["direction"]).toBe("lead");
    expect(leadRes["offset"]).toBe(2);
    const leadRows = Array.isArray(leadRes["rows"]) ? leadRes["rows"] : [];
    expect(leadRows.map((r) => (isRecord(r) ? r["lead_value"] : null))).toEqual(
      [
        "Cara",
        "Dan",
        "N/A ('end'); DROP TABLE ranked_sales;--",
        "N/A ('end'); DROP TABLE ranked_sales;--",
      ],
    );

    // 3. offset: 0 returns current row value; maxRows > 20 without default 20 cap; skip alias
    const offsetZeroOver20 = await callMcp("sqlite_window_lag_lead", {
      table: "seq_30",
      column: "val",
      orderBy: "id",
      direction: "DESC",
      func: "lead",
      step: 0,
      maxRows: 25,
      skip: 2,
    });
    assertNoUndefinedValues(offsetZeroOver20);
    expect(offsetZeroOver20["success"]).toBe(true);
    expect(offsetZeroOver20["direction"]).toBe("lead");
    expect(offsetZeroOver20["offset"]).toBe(0);
    expect(offsetZeroOver20["rowCount"]).toBe(25);
    const ozRows = Array.isArray(offsetZeroOver20["rows"])
      ? offsetZeroOver20["rows"]
      : [];
    expect(ozRows[0]).toEqual({ id: 28, val: 280, lead_value: 280 });

    // 4. Empty result set with defaultValue: null
    const emptyLag = await callMcp("sqlite_window_lag_lead", {
      table: "ranked_sales",
      column: "score",
      orderBy: "id ASC",
      defaultValue: null,
      selectColumns: ["id", "score"],
      whereClause: "id > 9999",
    });
    expect(emptyLag).toEqual({
      success: true,
      direction: "lag",
      offset: 1,
      rowCount: 0,
      rows: [],
    });
  });

  it("should enforce explicit schema errors, column/clause errors, injection guards, and shared/WASM parity", async () => {
    // 1. Explicit schema validation on sqlite_window_rank & sqlite_window_lag_lead
    expect(
      (
        await callMcp("sqlite_window_rank", {
          schema: "nonexistent_db",
          table: "ranked_sales",
          orderBy: "score DESC",
        })
      )["code"],
    ).toBe("DATABASE_NOT_FOUND");

    expect(
      (
        await callMcp("sqlite_window_lag_lead", {
          db: "nonexistent_db",
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
        })
      )["code"],
    ).toBe("DATABASE_NOT_FOUND");

    for (const badSchema of ["main.sub", "main.", ".main"]) {
      expect(
        (
          await callMcp("sqlite_window_rank", {
            schema: badSchema,
            table: "ranked_sales",
            orderBy: "score",
          })
        )["code"],
      ).toBe("INVALID_IDENTIFIER");

      expect(
        (
          await callMcp("sqlite_window_lag_lead", {
            schema: badSchema,
            table: "ranked_sales",
            column: "score",
            orderBy: "id",
          })
        )["code"],
      ).toBe("INVALID_IDENTIFIER");
    }

    expect(
      (
        await callMcp("sqlite_window_rank", {
          schema: "temp",
          table: "ranked_sales",
          orderBy: "score",
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");

    expect(
      (
        await callMcp("sqlite_window_lag_lead", {
          schema: "temp",
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");

    // 2. COLUMN_NOT_FOUND, NATIVE_WINDOW_INVALID_ORDERBY/PARTITIONBY, UNSAFE_WHERE_CLAUSE
    expect(
      (
        await callMcp("sqlite_window_rank", {
          table: "ranked_sales",
          orderBy: "missing_col",
        })
      )["code"],
    ).toBe("COLUMN_NOT_FOUND");

    expect(
      (
        await callMcp("sqlite_window_lag_lead", {
          table: "ranked_sales",
          column: "missing_col",
          orderBy: "id",
        })
      )["code"],
    ).toBe("COLUMN_NOT_FOUND");

    expect(
      (
        await callMcp("sqlite_window_rank", {
          table: "ranked_sales",
          orderBy: "score DESC; DROP TABLE ranked_sales",
        })
      )["code"],
    ).toBe("NATIVE_WINDOW_INVALID_ORDERBY");

    expect(
      (
        await callMcp("sqlite_window_rank", {
          table: "ranked_sales",
          orderBy: "score DESC",
          partitionBy: "dept || 'x'",
        })
      )["code"],
    ).toBe("NATIVE_WINDOW_INVALID_PARTITIONBY");

    expect(
      (
        await callMcp("sqlite_window_lag_lead", {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          whereClause: "1=1; DROP TABLE ranked_sales",
        })
      )["code"],
    ).toBe("UNSAFE_WHERE_CLAUSE");

    // 3. Strict unknown-key & invalid-enum rejection at MCP boundary
    expect(
      (
        await client.callTool({
          name: "sqlite_window_rank",
          arguments: { table: "ranked_sales", orderBy: "score", bogusKey: 1 },
        })
      ).isError,
    ).toBe(true);

    expect(
      (
        await client.callTool({
          name: "sqlite_window_lag_lead",
          arguments: {
            table: "ranked_sales",
            column: "score",
            orderBy: "id",
            bogusKey: 1,
          },
        })
      ).isError,
    ).toBe(true);

    // 4. Shared WASM/stats sqlite_stats_windowRank & sqlite_stats_windowLagLead parity
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRankTool = createWindowRankTool(sqliteAdapter);
    const statsLagTool = createWindowLagLeadTool(sqliteAdapter);
    const ctx = { timestamp: new Date(), requestId: "test-stats-part8-wasm" };

    const wasmRankOver20 = await statsRankTool.handler(
      { table: "seq_30", orderBy: "val DESC", type: "dense_rank", maxRows: 24 },
      ctx,
    );
    expect(isRecord(wasmRankOver20) ? wasmRankOver20["rowCount"] : 0).toBe(24);

    const wasmRankDbErr = await statsRankTool.handler(
      { schema: "nonexistent_db", table: "ranked_sales", orderBy: "score" },
      ctx,
    );
    expect(isRecord(wasmRankDbErr) ? wasmRankDbErr["code"] : "").toBe(
      "DATABASE_NOT_FOUND",
    );

    const wasmLagOver20 = await statsLagTool.handler(
      {
        table: "seq_30",
        column: "val",
        orderBy: "id",
        direction: "ASC",
        func: "lead",
        maxRows: 23,
      },
      ctx,
    );
    expect(isRecord(wasmLagOver20) ? wasmLagOver20["rowCount"] : 0).toBe(23);

    const wasmLagDbErr = await statsLagTool.handler(
      {
        schema: "nonexistent_db",
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
      },
      ctx,
    );
    expect(isRecord(wasmLagDbErr) ? wasmLagDbErr["code"] : "").toBe(
      "DATABASE_NOT_FOUND",
    );
  });

  it("should reject invalid sort direction modifiers in both rank and lag_lead over MCP and WASM handlers", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRankTool = createWindowRankTool(sqliteAdapter);
    const statsLagTool = createWindowLagLeadTool(sqliteAdapter);
    const ctx = { timestamp: new Date(), requestId: "part8-dir-parity" };

    for (const badArgs of [
      { table: "ranked_sales", orderBy: "score", direction: "INVALID_DIR" },
      {
        table: "ranked_sales",
        orderBy: "score",
        orderDirection: "ASC; DROP TABLE ranked_sales",
      },
      { table: "ranked_sales", orderBy: "score", sortOrder: "ASC NULLS" },
      { table: "ranked_sales", orderBy: "score", dir: '""' },
    ]) {
      const res = await callMcp("sqlite_window_rank", badArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");

      const wasmRes = await statsRankTool.handler(badArgs, ctx);
      expect(isRecord(wasmRes) && wasmRes["success"]).toBe(false);
      expect(isRecord(wasmRes) ? wasmRes["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
    }

    const blankRankRes = await callMcp("sqlite_window_rank", {
      table: "ranked_sales",
      orderBy: "score",
      direction: "   ",
    });
    expect(blankRankRes["success"]).toBe(true);

    const wasmBlankRankRes = await statsRankTool.handler(
      { table: "ranked_sales", orderBy: "score", direction: "   " },
      ctx,
    );
    expect(isRecord(wasmBlankRankRes) && wasmBlankRankRes["success"]).toBe(
      true,
    );

    for (const badArgs of [
      {
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
        orderDirection: "INVALID_DIR",
      },
      {
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
        sortOrder: "ASC; DROP TABLE ranked_sales",
      },
      {
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
        orderDirection: "ASC NULLS",
      },
      {
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
        sortOrder: '""',
      },
    ]) {
      const res = await callMcp("sqlite_window_lag_lead", badArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");

      const wasmRes = await statsLagTool.handler(badArgs, ctx);
      expect(isRecord(wasmRes) && wasmRes["success"]).toBe(false);
      expect(isRecord(wasmRes) ? wasmRes["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
    }

    const blankLagRes = await callMcp("sqlite_window_lag_lead", {
      table: "ranked_sales",
      column: "score",
      orderBy: "id",
      orderDirection: "   ",
    });
    expect(blankLagRes["success"]).toBe(true);

    const wasmBlankLagRes = await statsLagTool.handler(
      {
        table: "ranked_sales",
        column: "score",
        orderBy: "id",
        orderDirection: "   ",
      },
      ctx,
    );
    expect(isRecord(wasmBlankLagRes) && wasmBlankLagRes["success"]).toBe(true);
  });

  it("should gate Code Mode coercions over Direct MCP while preserving Code Mode parity without symbol leaks", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRankTool = createWindowRankTool(sqliteAdapter);
    const statsLagTool = createWindowLagLeadTool(sqliteAdapter);
    const directCtx = {
      timestamp: new Date(),
      requestId: "part8-direct-gating",
    };
    const codeModeCtx = {
      timestamp: new Date(),
      requestId: "part8-codemode-parity",
      isCodeMode: true,
    };

    // 1. Direct MCP rejects Code Mode synonyms, string numbers, snake_case, CSV lists, dotted table splitting, and swapped partition/schema
    for (const [toolName, badDirect] of [
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", rankType: "pct" },
      ],
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", limit: "5" },
      ],
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", selectColumns: "id, score" },
      ],
      [
        "sqlite_window_rank",
        { table: "ranked_sales.score", direction: "DESC" },
      ],
      [
        "sqlite_window_rank",
        { table_name: "ranked_sales", order_by: "score" },
      ],
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", partitionBy: "main" },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          direction: "LEAD",
        },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          limit: "5",
        },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          selectColumns: "id, score",
        },
      ],
      [
        "sqlite_window_lag_lead",
        { table: "ranked_sales.score", orderBy: "id" },
      ],
      [
        "sqlite_window_lag_lead",
        { table_name: "ranked_sales", column: "score", order_by: "id" },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          partitionBy: "main",
        },
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, badDirect);
      expect(mcpRes["success"]).toBe(false);
    }

    // Shared WASM handlers also gate Code Mode heuristics when isCodeMode is false/omitted
    for (const [handler, badDirect] of [
      [statsRankTool, { table: "ranked_sales", orderBy: "score", rankType: "pct" }],
      [statsRankTool, { table: "ranked_sales.score", direction: "DESC" }],
      [
        statsLagTool,
        { table: "ranked_sales", column: "score", orderBy: "id", limit: "5" },
      ],
      [statsLagTool, { table: "ranked_sales.score", orderBy: "id" }],
    ] as const) {
      const res = await handler.handler(badDirect, directCtx);
      expect(isRecord(res) && res["success"]).toBe(false);
    }

    // 2. Code Mode retains synonym, CSV, dotted-table, snake_case, and swapped-schema parity
    const cmRes = await callMcp("sqlite_window_rank", {
      table: "ranked_sales",
      orderBy: "score",
      selectColumns: ["id", "score"],
      limit: 2,
    });
    expect(cmRes["success"]).toBe(true);
    const wasmRankCm = await statsRankTool.handler(
      {
        table_name: "ranked_sales.score",
        direction: "DESC",
        mode: "pct",
        include_columns: "id, score",
        max_rows: "3",
      },
      codeModeCtx,
    );
    expect(isRecord(wasmRankCm) && wasmRankCm["success"]).toBe(true);
    expect(isRecord(wasmRankCm) ? wasmRankCm["rankType"] : "").toBe(
      "percent_rank",
    );
    expect(isRecord(wasmRankCm) ? wasmRankCm["rowCount"] : 0).toBe(3);

    const wasmLagCm = await statsLagTool.handler(
      {
        table_name: "ranked_sales.score",
        order_by: "id",
        order_direction: "ASC",
        operation: "LEAD",
        include_columns: "id, score",
        max_rows: "3",
      },
      codeModeCtx,
    );
    expect(isRecord(wasmLagCm) && wasmLagCm["success"]).toBe(true);
    expect(isRecord(wasmLagCm) ? wasmLagCm["direction"] : "").toBe("lead");
    expect(isRecord(wasmLagCm) ? wasmLagCm["rowCount"] : 0).toBe(3);

    // 3. Regression: invalid direction/rankType/non-plain inputs never leak 'received symbol'
    for (const [toolName, badArgs] of [
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", direction: "SIDEWAYS" },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          direction: "SIDEWAYS",
        },
      ],
    ] as const) {
      const res = await callMcp(toolName, badArgs);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(String(res["error"] ?? "")).not.toContain("received symbol");
    }

    for (const [sharedHandler, badArgs] of [
      [
        statsRankTool,
        { table: "ranked_sales", orderBy: "score", direction: "SIDEWAYS" },
      ],
      [
        statsLagTool,
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          orderDirection: "SIDEWAYS",
        },
      ],
    ] as const) {
      const res = await sharedHandler.handler(badArgs, directCtx);
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) ? res["code"] : "").toBe("VALIDATION_ERROR");
      expect(
        String(isRecord(res) ? (res["error"] ?? "") : ""),
      ).not.toContain("received symbol");
    }
  });

  it("should reject blank-canonical/quoted-empty identifiers and handle dotted, embedded-quote, collision, int64 lag, and swapped-schema parity", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRankTool = createWindowRankTool(sqliteAdapter);
    const statsLagTool = createWindowLagLeadTool(sqliteAdapter);
    const directCtx = {
      timestamp: new Date(),
      requestId: "part8-hardening-direct",
    };

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.part8" (
        "id" INTEGER PRIMARY KEY,
        "my.col" INTEGER,
        "q""col" TEXT,
        "rank" TEXT,
        "lag_value" TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO "dot.part8" ("id", "my.col", "q""col", "rank", "lag_value") VALUES
        (1, 30, 'a', 'orig_r1', 'orig_l1'),
        (2, 10, 'b', 'orig_r2', 'orig_l2'),
        (3, 20, 'c', 'orig_r3', 'orig_l3')
    `);

    // 1. Blank canonical & quoted-empty identifier rejections across Native MCP + Shared/WASM
    for (const [toolName, args] of [
      ["sqlite_window_rank", { table: '""', orderBy: "score" }],
      ["sqlite_window_rank", { table: "ranked_sales", orderBy: "``" }],
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", partitionBy: "[]" },
      ],
      [
        "sqlite_window_rank",
        { table: "ranked_sales", orderBy: "score", selectColumns: ['""'] },
      ],
      [
        "sqlite_window_rank",
        {
          table: "ranked_sales",
          orderBy: "score",
          selectColumns: ["id"],
          cols: ['""'],
        },
      ],
      [
        "sqlite_window_rank",
        { orderBy: "   ", column: "ranked_sales.score", direction: "DESC" },
      ],
      [
        "sqlite_window_lag_lead",
        { table: '""', column: "score", orderBy: "id" },
      ],
      [
        "sqlite_window_lag_lead",
        { table: "ranked_sales", column: "``", orderBy: "id" },
      ],
      [
        "sqlite_window_lag_lead",
        { table: "ranked_sales", column: "score", orderBy: "[]" },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          selectColumns: ['""'],
        },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: "ranked_sales",
          column: "score",
          orderBy: "id",
          selectColumns: ["id"],
          returnColumns: ["``"],
        },
      ],
      [
        "sqlite_window_lag_lead",
        { column: "   ", col: "ranked_sales.score", orderBy: "id" },
      ],
      [
        "sqlite_window_lag_lead",
        { column: "score", orderBy: "   ", sortBy: "ranked_sales.id" },
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, args);
      expect(mcpRes["success"], `${toolName} should reject ${JSON.stringify(args)}`).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const sharedHandler =
        toolName === "sqlite_window_rank" ? statsRankTool : statsLagTool;
      const sharedRes = await sharedHandler.handler(args, directCtx);
      expect(isRecord(sharedRes) && sharedRes["success"]).toBe(false);
      expect(isRecord(sharedRes) ? sharedRes["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
    }

    // 2. Dotted column on dotted table when table is omitted + embedded double quotes + output alias collision
    const dotRankRes = await callMcp("sqlite_window_rank", {
      orderBy: "dot.part8.my.col DESC",
      selectColumns: ["id", "my.col", 'q"col', "rank"],
    });
    expect(dotRankRes["success"]).toBe(true);
    const dotRankRows = Array.isArray(dotRankRes["rows"])
      ? dotRankRes["rows"]
      : [];
    expect(dotRankRows).toEqual([
      { id: 1, "my.col": 30, 'q"col': "a", rank: 1 },
      { id: 3, "my.col": 20, 'q"col': "c", rank: 2 },
      { id: 2, "my.col": 10, 'q"col': "b", rank: 3 },
    ]);

    const dotLagFromOrderRes = await callMcp("sqlite_window_lag_lead", {
      column: "my.col",
      orderBy: "dot.part8.my.col ASC",
      defaultValue: false,
      selectColumns: ["id", "my.col", "lag_value"],
    });
    expect(dotLagFromOrderRes["success"]).toBe(true);
    const dotLagRows = Array.isArray(dotLagFromOrderRes["rows"])
      ? dotLagFromOrderRes["rows"]
      : [];
    expect(dotLagRows).toEqual([
      { id: 2, "my.col": 10, lag_value: 0 },
      { id: 3, "my.col": 20, lag_value: 10 },
      { id: 1, "my.col": 30, lag_value: 20 },
    ]);

    const sharedDotLag = await statsLagTool.handler(
      {
        column: "my.col",
        orderBy: "dot.part8.my.col ASC",
        defaultValue: false,
        selectColumns: ["id", "my.col", "lag_value"],
      },
      directCtx,
    );
    expect(isRecord(sharedDotLag) && sharedDotLag["success"]).toBe(true);
    expect(isRecord(sharedDotLag) ? sharedDotLag["rows"] : []).toEqual(
      dotLagRows,
    );

    // 3. >53-bit integer preservation inside lag_value
    const bigLagRes = await callMcp("sqlite_window_lag_lead", {
      table: "ranked_sales",
      column: "big_id",
      orderBy: "id ASC",
      whereClause: "dept = 'east'",
      selectColumns: ["id", "big_id"],
    });
    expect(bigLagRes["success"]).toBe(true);
    const bigRows = Array.isArray(bigLagRes["rows"]) ? bigLagRes["rows"] : [];
    expect(isRecord(bigRows[1]) ? bigRows[1]["lag_value"] : null).toBe(
      "9007199254740993",
    );

    // 4. Swapped (table, schema) references rejected in Direct MCP across Native + Shared/WASM
    for (const [toolName, swappedArgs] of [
      [
        "sqlite_window_rank",
        { table: '"ranked_sales"."main"', orderBy: "score DESC" },
      ],
      [
        "sqlite_window_lag_lead",
        {
          table: '"ranked_sales"."main"',
          column: "score",
          orderBy: "id ASC",
        },
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, swappedArgs);
      expect(mcpRes["success"]).toBe(false);
      expect(mcpRes["code"]).toBe("TABLE_NOT_FOUND");

      const sharedHandler =
        toolName === "sqlite_window_rank" ? statsRankTool : statsLagTool;
      const sharedRes = await sharedHandler.handler(swappedArgs, directCtx);
      expect(isRecord(sharedRes) && sharedRes["success"]).toBe(false);
      expect(isRecord(sharedRes) ? sharedRes["code"] : "").toBe(
        "TABLE_NOT_FOUND",
      );
    }
  });
});
