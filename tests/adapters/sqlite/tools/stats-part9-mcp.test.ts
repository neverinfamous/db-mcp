/**
 * Stats Part 9 MCP Transport Contract Tests
 *
 * End-to-end MCP (`McpServer` + `InMemoryTransport`) tests for `sqlite_window_running_total`,
 * `sqlite_stats_windowRunningTotal`, `sqlite_window_moving_avg`, and `sqlite_stats_windowMovingAvg`:
 * - Strict `tools/list` schemas (`additionalProperties: false`, no required lock-in, 58 & 74 props)
 * - Cumulative sum (`ROWS UNBOUNDED PRECEDING` tie determinism, partition resets, `NULL` propagation,
 *   `<` and `>` `whereClause` filters, `maxRows > 20`, >53-bit int64 strings, BLOBs, >10-col bloat guard)
 * - Moving average (`windowSize: 1`, `windowSize: 3`, `windowSize > rowCount`, `window` alias without
 *   default-7 clobbering, custom `preceding`/`following`, `NULL` frames, `windowSize <= 0` rejection)
 * - Declared AND dynamic non-numeric column rejection (`TEXT`, `BLOB`, FTS5 text columns, and pure-text
 *   `VIEW` expressions -> `VALIDATION_ERROR`, including 0-row filtered queries) across BOTH native & WASM
 * - Explicit `schema` validation (`DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`),
 *   `COLUMN_NOT_FOUND`, `NATIVE_WINDOW_INVALID_ORDERBY`, `NATIVE_WINDOW_INVALID_PARTITIONBY`, `UNSAFE_WHERE_CLAUSE`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createWindowRunningTotalTool } from "../../../../src/adapters/sqlite/tools/stats/window/running-total.js";
import { createWindowMovingAvgTool } from "../../../../src/adapters/sqlite/tools/stats/window/moving-avg.js";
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

describe("Stats Tools Part 9 (Window Running Total & Moving Average MCP Transport)", () => {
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
      CREATE TABLE ledger (
        id INTEGER PRIMARY KEY,
        dept TEXT,
        label TEXT,
        amount REAL,
        big_id INTEGER,
        payload BLOB
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO ledger (id, dept, label, amount, big_id, payload) VALUES
      (1, 'east', 'E1', NULL,  9007199254740993, X'CAFEBABE'),
      (2, 'east', 'E2', 100.0, 9007199254740995, NULL),
      (3, 'east', 'E3', NULL,  42,               X'0102'),
      (4, 'east', 'E4', 50.0,  43,               NULL),
      (5, 'west', 'W1', 200.0, 44,               NULL),
      (6, 'west', 'W2', 40.0,  45,               X'FFEE')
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

    const wideCols = Array.from({ length: 12 }, (_, i) => `c${i + 1} INTEGER`);
    await adapter.executeWriteQuery(
      `CREATE TABLE wide_metrics (id INTEGER PRIMARY KEY, ${wideCols.join(", ")})`,
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wide_metrics VALUES (1, 10, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)",
    );

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE fts_docs USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO fts_docs (title, body) VALUES ('Intro to SQLite', 'Window functions guide'), ('Advanced Stats', 'Moving averages')",
    );

    await adapter.executeWriteQuery(
      "CREATE VIEW v_text_only AS SELECT id, 'tag_' || id AS lbl FROM ledger",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_numeric AS SELECT id, COALESCE(amount, 0) * 2 AS dbl_amount FROM ledger",
    );
    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (id INTEGER, val)");

    mcpServer = new McpServer({ name: "test-stats-part9", version: "1.0.0" });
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

    for (const toolName of [
      "sqlite_window_running_total",
      "sqlite_stats_windowRunningTotal",
    ]) {
      const rtTool = listed.tools.find((t) => t.name === toolName);
      if (rtTool !== undefined) {
        expect(rtTool.inputSchema.additionalProperties).toBe(false);
        expect(rtTool.inputSchema.required).toBeUndefined();
        expect(Object.keys(rtTool.inputSchema.properties ?? {}).length).toBe(
          58,
        );
      }
    }

    for (const toolName of [
      "sqlite_window_moving_avg",
      "sqlite_stats_windowMovingAvg",
    ]) {
      const maTool = listed.tools.find((t) => t.name === toolName);
      if (maTool !== undefined) {
        expect(maTool.inputSchema.additionalProperties).toBe(false);
        expect(maTool.inputSchema.required).toBeUndefined();
        expect(Object.keys(maTool.inputSchema.properties ?? {}).length).toBe(
          74,
        );
      }
    }
  });

  it("should execute sqlite_window_running_total across partitions, NULLs, tie framing, < / > filters, maxRows > 20, and wide-table bloat guard", async () => {
    // 1. Partitioned running total with NULLs, < and > filter, >53-bit int64 strings, and BLOB formatting
    const rtRes = await callMcp("sqlite_window_running_total", {
      tableName: "ledger",
      valueColumn: "amount",
      orderBy: "id ASC",
      partitionBy: "dept",
      selectColumns: ["id", "dept", "amount", "big_id", "payload"],
      whereClause: "id > 0 AND id < 7",
    });
    assertNoUndefinedValues(rtRes);
    expect(rtRes["success"]).toBe(true);
    expect(rtRes["valueColumn"]).toBe("amount");
    const rtRows = Array.isArray(rtRes["rows"]) ? rtRes["rows"] : [];
    expect(
      rtRows.map((r) => (isRecord(r) ? r["running_total"] : undefined)),
    ).toEqual([null, 100, 100, 150, 200, 240]);
    expect(isRecord(rtRows[0]) ? rtRows[0]["big_id"] : null).toBe(
      "9007199254740993",
    );
    expect(isRecord(rtRows[0]) ? rtRows[0]["payload"] : null).toBe(
      "<Binary Data: 4 bytes>",
    );

    // 2. ROWS UNBOUNDED PRECEDING tie determinism when orderBy has ties (progressive row sums, not RANGE peer grouping)
    const tieRes = await callMcp("sqlite_window_running_total", {
      table: "ledger",
      column: "amount",
      orderBy: "dept ASC",
      selectColumns: ["id", "dept", "amount"],
      whereClause: "amount IS NOT NULL",
    });
    expect(tieRes["success"]).toBe(true);
    const tieRows = Array.isArray(tieRes["rows"]) ? tieRes["rows"] : [];
    const tieTotals = tieRows.map((r) =>
      isRecord(r) ? r["running_total"] : null,
    );
    expect(tieTotals.length).toBe(4);
    expect(new Set(tieTotals).size).toBe(4);

    // 3. maxRows > 20 without default-20 clobbering + long-text exclusion hint + skip
    const over20 = await callMcp("sqlite_window_running_total", {
      table: "seq_30",
      sumColumn: "val",
      orderColumn: "id",
      direction: "ASC",
      maxRows: 25,
      skip: 2,
    });
    assertNoUndefinedValues(over20);
    expect(over20["success"]).toBe(true);
    expect(over20["rowCount"]).toBe(25);
    expect(typeof over20["hint"]).toBe("string");
    const over20Rows = Array.isArray(over20["rows"]) ? over20["rows"] : [];
    expect(over20Rows[0]).toEqual({ id: 3, val: 30, running_total: 60 });

    // 4. Wide table (>10 columns) bloat guard requires selectColumns + empty result set
    const wideRes = await callMcp("sqlite_window_running_total", {
      table: "wide_metrics",
      column: "c1",
      orderBy: "id",
    });
    expect(wideRes["success"]).toBe(false);
    expect(wideRes["code"]).toBe("INVALID_INPUT");

    const wideWithSelect = await callMcp("sqlite_window_running_total", {
      table: "wide_metrics",
      column: "c1",
      orderBy: "id",
      selectColumns: ["id", "c1"],
    });
    expect(wideWithSelect["success"]).toBe(true);

    const emptyRes = await callMcp("sqlite_window_running_total", {
      table: "ledger",
      column: "amount",
      orderBy: "id",
      selectColumns: ["id", "amount"],
      whereClause: "id > 9999",
    });
    expect(emptyRes).toEqual({
      success: true,
      valueColumn: "amount",
      rowCount: 0,
      rows: [],
    });
  });

  it("should execute sqlite_window_moving_avg across windowSize 1/3/100, window alias, preceding/following, NULLs, and maxRows > 20", async () => {
    // 1. windowSize: 1 -> each row's moving_avg equals its own numeric value (or null when NULL)
    const win1 = await callMcp("sqlite_window_moving_avg", {
      table: "ledger",
      column: "amount",
      orderBy: "id ASC",
      windowSize: 1,
      selectColumns: ["id", "amount"],
    });
    assertNoUndefinedValues(win1);
    expect(win1["success"]).toBe(true);
    expect(win1["windowSize"]).toBe(1);
    const win1Rows = Array.isArray(win1["rows"]) ? win1["rows"] : [];
    expect(
      win1Rows.map((r) => (isRecord(r) ? r["moving_avg"] : undefined)),
    ).toEqual([null, 100, null, 50, 200, 40]);

    // 2. window alias (window: 3) + maxRows: 26 without default-7 / default-20 clobbering
    const winAlias = await callMcp("sqlite_window_moving_avg", {
      tableName: "seq_30",
      avgColumn: "val",
      orderBy: "id ASC",
      window: 3,
      maxRows: 26,
      selectColumns: ["id", "val"],
    });
    assertNoUndefinedValues(winAlias);
    expect(winAlias["success"]).toBe(true);
    expect(winAlias["windowSize"]).toBe(3);
    expect(winAlias["rowCount"]).toBe(26);
    const winAliasRows = Array.isArray(winAlias["rows"])
      ? winAlias["rows"]
      : [];
    expect(winAliasRows[0]).toEqual({ id: 1, val: 10, moving_avg: 10 });
    expect(winAliasRows[1]).toEqual({ id: 2, val: 20, moving_avg: 15 });
    expect(winAliasRows[2]).toEqual({ id: 3, val: 30, moving_avg: 20 });

    // 3. windowSize larger than row count + partitionBy + custom preceding/following
    const winLarge = await callMcp("sqlite_window_moving_avg", {
      table: "ledger",
      column: "amount",
      orderBy: "id ASC",
      partitionBy: "dept",
      windowSize: 100,
      selectColumns: ["id", "dept", "amount"],
      whereClause: "amount IS NOT NULL",
    });
    expect(winLarge["success"]).toBe(true);
    const winLargeRows = Array.isArray(winLarge["rows"])
      ? winLarge["rows"]
      : [];
    expect(
      winLargeRows.map((r) => (isRecord(r) ? r["moving_avg"] : null)),
    ).toEqual([100, 75, 200, 120]);

    const winCustomFrame = await callMcp("sqlite_window_moving_avg", {
      table: "seq_30",
      column: "val",
      orderBy: "id ASC",
      before: 1,
      after: 1,
      limit: 3,
      selectColumns: ["id", "val"],
    });
    expect(winCustomFrame["preceding"]).toBe(1);
    expect(winCustomFrame["following"]).toBe(1);
    const cfRows = Array.isArray(winCustomFrame["rows"])
      ? winCustomFrame["rows"]
      : [];
    expect(cfRows[0]).toEqual({ id: 1, val: 10, moving_avg: 15 });
    expect(cfRows[1]).toEqual({ id: 2, val: 20, moving_avg: 20 });
  });

  it("should enforce explicit schema errors, declared & dynamic non-numeric rejection (FTS5/VIEW), clause guards, and shared/WASM parity", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRtTool = createWindowRunningTotalTool(sqliteAdapter);
    const statsMaTool = createWindowMovingAvgTool(sqliteAdapter);
    const ctx = { timestamp: new Date(), requestId: "test-stats-part9-wasm" };

    // 1. Explicit schema validation across native & shared/WASM
    for (const toolName of [
      "sqlite_window_running_total",
      "sqlite_window_moving_avg",
    ]) {
      expect(
        (
          await callMcp(toolName, {
            schema: "nonexistent_db",
            table: "ledger",
            column: "amount",
            orderBy: "id",
          })
        )["code"],
      ).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["", "main.sub", "main.", ".main"]) {
        expect(
          (
            await callMcp(toolName, {
              schema: badSchema,
              table: "ledger",
              column: "amount",
              orderBy: "id",
            })
          )["code"],
        ).toBe("INVALID_IDENTIFIER");
      }

      expect(
        (
          await callMcp(toolName, {
            schema: "temp",
            table: "ledger",
            column: "amount",
            orderBy: "id",
          })
        )["code"],
      ).toBe("TABLE_NOT_FOUND");
    }

    // 2. Declared (TEXT/BLOB) AND Dynamic (FTS5 & VIEW text) non-numeric columns -> VALIDATION_ERROR
    for (const badTarget of [
      { table: "ledger", column: "label", orderBy: "id" },
      { table: "ledger", column: "payload", orderBy: "id" },
      { table: "fts_docs", column: "title", orderBy: "rowid" },
      {
        table: "fts_docs",
        column: "title",
        orderBy: "rowid",
        whereClause: "rowid = -999",
      },
      { table: "v_text_only", column: "lbl", orderBy: "id" },
      {
        table: "v_text_only",
        column: "lbl",
        orderBy: "id",
        whereClause: "id > 9999",
      },
    ]) {
      expect(
        (await callMcp("sqlite_window_running_total", badTarget))["code"],
      ).toBe("VALIDATION_ERROR");
      expect(
        (await callMcp("sqlite_window_moving_avg", badTarget))["code"],
      ).toBe("VALIDATION_ERROR");

      const wasmRtBad = await statsRtTool.handler(badTarget, ctx);
      expect(isRecord(wasmRtBad) ? wasmRtBad["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
      const wasmMaBad = await statsMaTool.handler(badTarget, ctx);
      expect(isRecord(wasmMaBad) ? wasmMaBad["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
    }

    // Numeric VIEW expression & empty untyped table must still succeed cleanly
    expect(
      (
        await callMcp("sqlite_window_running_total", {
          table: "v_numeric",
          column: "dbl_amount",
          orderBy: "id",
          whereClause: "id > 9999",
        })
      )["success"],
    ).toBe(true);
    expect(
      (
        await callMcp("sqlite_window_moving_avg", {
          table: "dyn_empty",
          column: "val",
          orderBy: "id",
        })
      )["success"],
    ).toBe(true);

    // 3. COLUMN_NOT_FOUND, clause guards, UNSAFE_WHERE_CLAUSE, strict keys, windowSize <= 0
    const errorCases: [string, Record<string, unknown>, string][] = [
      ["sqlite_window_running_total", { table: "ledger", column: "missing_col", orderBy: "id" }, "COLUMN_NOT_FOUND"],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", partitionBy: "missing_part" }, "COLUMN_NOT_FOUND"],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id; DROP TABLE ledger" }, "NATIVE_WINDOW_INVALID_ORDERBY"],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", partitionBy: "dept || 'x'" }, "NATIVE_WINDOW_INVALID_PARTITIONBY"],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", whereClause: "1=1; DROP TABLE ledger" }, "UNSAFE_WHERE_CLAUSE"],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", direction: "INVALID" }, "VALIDATION_ERROR"],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", dir: "SIDEWAYS" }, "VALIDATION_ERROR"],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", orderDirection: "SIDEWAYS" }, "VALIDATION_ERROR"],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", dir: '""' }, "VALIDATION_ERROR"],
    ];
    for (const [toolName, args, expectedCode] of errorCases) {
      const payload = await callMcp(toolName, args);
      expect(payload["code"]).toBe(expectedCode);
      expect(String(payload["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    for (const [name, args] of [
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", windowSize: 0 }],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", bogusKey: 1 }],
    ] as const) {
      expect((await client.callTool({ name, arguments: args })).isError).toBe(true);
    }

    // 4. Direct MCP strictly rejects Code Mode coercions, table.column splits, snake_case, and swapped schemas
    for (const [name, args] of [
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", limit: "5" }],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", selectColumns: "id, amount" }],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "id", windowSize: "3" }],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", table_name: "ledger" }],
    ] as const) {
      const res = await client.callTool({ name, arguments: args });
      expect(res.isError).toBe(true);
    }

    for (const [name, args] of [
      ["sqlite_window_running_total", { table: "ledger.amount", orderBy: "id" }],
      ["sqlite_window_moving_avg", { table: "ledger.amount", orderBy: "id", windowSize: 3 }],
      ["sqlite_window_running_total", { table: "ledger", column: "main", orderBy: "amount", partitionBy: "id" }],
      ["sqlite_window_running_total", { table: "ledger", column: "amount", orderBy: "id", dir: "'asc'" }],
      ["sqlite_window_running_total", { table: "", tableName: "ledger", column: "amount", orderBy: "id" }],
      ["sqlite_window_running_total", { table: "ledger", column: "   ", col: "amount", orderBy: "id" }],
      ["sqlite_window_moving_avg", { table: "   ", tableName: "ledger", column: "amount", orderBy: "id" }],
      ["sqlite_window_moving_avg", { table: "ledger", column: "amount", orderBy: "", sortBy: "id" }],
      ["sqlite_window_running_total", { column: "", col: "ledger.amount", orderBy: "id" }],
      ["sqlite_window_moving_avg", { column: "amount", orderBy: "   ", sortBy: "ledger.id" }],
    ] as const) {
      const directErr = await callMcp(name, args);
      expect(directErr["success"]).toBe(false);
      expect(String(directErr["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Omitted-table dotted target still resolves cleanly in Direct MCP
    const directOmittedRt = await callMcp("sqlite_window_running_total", {
      column: "ledger.amount",
      orderBy: "id ASC",
    });
    expect(directOmittedRt["success"]).toBe(true);
    const directOmittedMa = await callMcp("sqlite_window_moving_avg", {
      column: "amount",
      orderBy: "ledger.id ASC",
      windowSize: 2,
    });
    expect(directOmittedMa["success"]).toBe(true);

    // 5. Shared/WASM Direct vs Code Mode parity + clean direction errors (no symbol leak)
    const wasmRtDirErr = await statsRtTool.handler(
      { table: "ledger", column: "amount", orderBy: "id", direction: "INVALID" },
      ctx,
    );
    expect(isRecord(wasmRtDirErr) ? wasmRtDirErr["code"] : "").toBe("VALIDATION_ERROR");
    expect(
      String(isRecord(wasmRtDirErr) ? wasmRtDirErr["error"] : ""),
    ).not.toMatch(/received symbol/i);

    const wasmMaDirErr = await statsMaTool.handler(
      { table: "ledger", column: "amount", orderBy: "id", dir: "SIDEWAYS" },
      ctx,
    );
    expect(isRecord(wasmMaDirErr) ? wasmMaDirErr["code"] : "").toBe("VALIDATION_ERROR");
    expect(
      String(isRecord(wasmMaDirErr) ? wasmMaDirErr["error"] : ""),
    ).not.toMatch(/received symbol/i);

    const wasmDirectTableSplitErr = await statsRtTool.handler(
      { table: "ledger.amount", orderBy: "id" },
      ctx,
    );
    expect(
      isRecord(wasmDirectTableSplitErr)
        ? wasmDirectTableSplitErr["success"]
        : true,
    ).toBe(false);

    const codeCtx = { ...ctx, isCodeMode: true };
    const wasmCodeModeRt = await statsRtTool.handler(
      { table: "ledger.amount", orderBy: "id", selectColumns: "id, amount", limit: "3" },
      codeCtx,
    );
    expect(isRecord(wasmCodeModeRt) ? wasmCodeModeRt["success"] : false).toBe(true);
    expect(isRecord(wasmCodeModeRt) ? wasmCodeModeRt["rowCount"] : 0).toBe(3);

    const wasmCodeModeMa = await statsMaTool.handler(
      { table_name: "ledger", avg_column: "amount", order_by: "id", window_size: "2" },
      codeCtx,
    );
    expect(isRecord(wasmCodeModeMa) ? wasmCodeModeMa["success"] : false).toBe(true);
    expect(isRecord(wasmCodeModeMa) ? wasmCodeModeMa["windowSize"] : 0).toBe(2);

    const wasmCodeModeDirErr = await statsMaTool.handler(
      { table: "ledger", column: "amount", orderBy: "id", direction: "SIDEWAYS" },
      codeCtx,
    );
    expect(
      isRecord(wasmCodeModeDirErr) ? wasmCodeModeDirErr["code"] : "",
    ).toBe("VALIDATION_ERROR");
    expect(
      String(isRecord(wasmCodeModeDirErr) ? wasmCodeModeDirErr["error"] : ""),
    ).not.toMatch(/received symbol/i);

    const wasmRtDbErr = await statsRtTool.handler(
      { schema: "nonexistent_db", table: "ledger", column: "amount", orderBy: "id" },
      ctx,
    );
    expect(isRecord(wasmRtDbErr) ? wasmRtDbErr["code"] : "").toBe("DATABASE_NOT_FOUND");

    const wasmMaOver20 = await statsMaTool.handler(
      { table: "seq_30", avgColumn: "val", orderBy: "id ASC", window: 4, maxRows: 24 },
      ctx,
    );
    expect(isRecord(wasmMaOver20) ? wasmMaOver20["rowCount"] : 0).toBe(24);
    expect(isRecord(wasmMaOver20) ? wasmMaOver20["windowSize"] : 0).toBe(4);
  });

  it("should preserve extreme float overflow recovery, MIN_INT64 precision, and column clash safety across native and shared/WASM", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRtTool = createWindowRunningTotalTool(sqliteAdapter);
    const statsMaTool = createWindowMovingAvgTool(sqliteAdapter);
    const ctx = { timestamp: new Date(), requestId: "test-stats-part9-overflow" };

    await adapter.executeWriteQuery(
      "CREATE TABLE ovf_parity (id INTEGER PRIMARY KEY, pos_flt REAL, neg_flt REAL, min_i INTEGER, max_i INTEGER, running_total REAL, moving_avg REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO ovf_parity VALUES (1, 1e308, -1e308, -9223372036854775808, 9223372036854775807, 999, 888), (2, 1e308, -1e308, 1, 1, 777, 666), (3, -1e308, 1e308, 2, 0, 555, 444)",
    );

    const getRows = (res: unknown): Record<string, unknown>[] => {
      if (!isRecord(res) || !Array.isArray(res["rows"])) return [];
      return res["rows"].filter((r): r is Record<string, unknown> => isRecord(r));
    };

    for (const [col, expected] of [
      ["pos_flt", [1e308, "Infinity", 1e308]],
      ["neg_flt", [-1e308, "-Infinity", -1e308]],
      ["min_i", ["-9223372036854775808", "-9223372036854775807", "-9223372036854775805"]],
    ] as const) {
      const nativeRes = await callMcp("sqlite_window_running_total", {
        table: "ovf_parity",
        column: col,
        orderBy: "id ASC",
        selectColumns: ["id", col],
      });
      const wasmRes = await statsRtTool.handler(
        { table: "ovf_parity", column: col, orderBy: "id ASC", selectColumns: ["id", col] },
        ctx,
      );
      expect(nativeRes["success"]).toBe(true);
      expect(isRecord(wasmRes) ? wasmRes["success"] : false).toBe(true);
      expect(getRows(nativeRes).map((r) => r["running_total"])).toEqual([...expected]);
      expect(getRows(wasmRes).map((r) => r["running_total"])).toEqual([...expected]);
    }

    const wasmMaxIntOvf = await statsRtTool.handler(
      { table: "ovf_parity", column: "max_i", orderBy: "id ASC", selectColumns: ["id", "max_i"] },
      ctx,
    );
    expect(isRecord(wasmMaxIntOvf) ? wasmMaxIntOvf["success"] : false).toBe(true);
    expect(Number(getRows(wasmMaxIntOvf)[1]?.["running_total"])).toBeGreaterThan(9e18);

    await adapter.executeWriteQuery(
      "CREATE TABLE ma_ovf_parity (id INTEGER PRIMARY KEY, pos_flt REAL, neg_flt REAL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO ma_ovf_parity VALUES (1, 1e308, -1e308), (2, 1e308, -1e308), (3, 10, -10)",
    );

    const nativeMaPos = await callMcp("sqlite_window_moving_avg", {
      table: "ma_ovf_parity",
      column: "pos_flt",
      orderBy: "id ASC",
      windowSize: 2,
    });
    const wasmMaPos = await statsMaTool.handler(
      { table: "ma_ovf_parity", column: "pos_flt", orderBy: "id ASC", windowSize: 2 },
      ctx,
    );
    expect(getRows(nativeMaPos).map((r) => r["moving_avg"])).toEqual([1e308, 1e308, 5e307]);
    expect(getRows(wasmMaPos).map((r) => r["moving_avg"])).toEqual([1e308, 1e308, 5e307]);

    const nativeMaNeg = await callMcp("sqlite_window_moving_avg", {
      table: "ma_ovf_parity",
      column: "neg_flt",
      orderBy: "id ASC",
      windowSize: 2,
    });
    const wasmMaNeg = await statsMaTool.handler(
      { table: "ma_ovf_parity", column: "neg_flt", orderBy: "id ASC", windowSize: 2 },
      ctx,
    );
    expect(getRows(nativeMaNeg).map((r) => r["moving_avg"])).toEqual([-1e308, -1e308, -5e307]);
    expect(getRows(wasmMaNeg).map((r) => r["moving_avg"])).toEqual([-1e308, -1e308, -5e307]);

    // Table with columns literally named `running_total` and `moving_avg`
    const rtClash = await statsRtTool.handler(
      { table: "ovf_parity", column: "id", orderBy: "id ASC" },
      ctx,
    );
    expect(getRows(rtClash).map((r) => r["running_total"])).toEqual([1, 3, 6]);
    const maClash = await statsMaTool.handler(
      { table: "ovf_parity", column: "id", orderBy: "id ASC", windowSize: 2 },
      ctx,
    );
    expect(getRows(maClash).map((r) => r["moving_avg"])).toEqual([1, 1.5, 2.5]);
  });

  it("should reject blank/quoted-empty identifiers, swapped-schema refs, and dirty payloads while supporting dotted/embedded-quote identifiers and edge frames across native and shared/WASM", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const statsRtTool = createWindowRunningTotalTool(sqliteAdapter);
    const statsMaTool = createWindowMovingAvgTool(sqliteAdapter);
    const directCtx = {
      timestamp: new Date(),
      requestId: "part9-hardening-direct",
    };

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.part9" (
        "id" INTEGER PRIMARY KEY,
        "my.col" REAL,
        "q""col" TEXT,
        "running_total" REAL,
        "moving_avg" REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO "dot.part9" ("id", "my.col", "q""col", "running_total", "moving_avg") VALUES
        (1, 10, 'g1', 999, 888),
        (2, 20, 'g1', 777, 666),
        (3, 30, 'g2', 555, 444)
    `);

    const getRows = (res: unknown): Record<string, unknown>[] => {
      if (!isRecord(res) || !Array.isArray(res["rows"])) return [];
      return res["rows"].filter((r): r is Record<string, unknown> => isRecord(r));
    };

    // 1. Blank canonical, quoted-empty identifiers, and invalid direction aliases rejected across Native MCP + Shared/WASM
    for (const [toolName, args] of [
      [
        "sqlite_window_running_total",
        { table: '""', column: "amount", orderBy: "id" },
      ],
      [
        "sqlite_window_running_total",
        { table: "ledger", column: "``", orderBy: "id" },
      ],
      [
        "sqlite_window_running_total",
        { table: "ledger", column: "amount", orderBy: "[]" },
      ],
      [
        "sqlite_window_running_total",
        { table: "ledger", column: "amount", orderBy: "id", partitionBy: '""' },
      ],
      [
        "sqlite_window_running_total",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          selectColumns: ['""'],
        },
      ],
      [
        "sqlite_window_running_total",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id"],
          cols: ['""'],
        },
      ],
      [
        "sqlite_window_running_total",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          direction: "ASC",
          dir: "SIDEWAYS",
        },
      ],
      [
        "sqlite_window_running_total",
        { column: "   ", col: "dot.part9.my.col", orderBy: "id" },
      ],
      [
        "sqlite_window_moving_avg",
        { table: '""', column: "amount", orderBy: "id" },
      ],
      [
        "sqlite_window_moving_avg",
        { table: "ledger", column: "``", orderBy: "id" },
      ],
      [
        "sqlite_window_moving_avg",
        { table: "ledger", column: "amount", orderBy: "[]" },
      ],
      [
        "sqlite_window_moving_avg",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id"],
          returnColumns: ["``"],
        },
      ],
      [
        "sqlite_window_moving_avg",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          direction: "DESC",
          orderDirection: '""',
        },
      ],
      [
        "sqlite_window_moving_avg",
        { column: "my.col", orderBy: "   ", sortBy: "dot.part9.id" },
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, args);
      expect(
        mcpRes["success"],
        `${toolName} should reject ${JSON.stringify(args)}`,
      ).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(mcpRes["error"] ?? "")).not.toContain("received symbol");

      const sharedHandler =
        toolName === "sqlite_window_running_total" ? statsRtTool : statsMaTool;
      const sharedRes = await sharedHandler.handler(args, directCtx);
      expect(isRecord(sharedRes) && sharedRes["success"]).toBe(false);
      expect(isRecord(sharedRes) ? sharedRes["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
      expect(
        String(isRecord(sharedRes) ? sharedRes["error"] : ""),
      ).not.toContain("received symbol");
    }

    // 2. Dotted table + dotted column (omitted table), embedded double quotes, and explicit output clash across Native + Shared/WASM
    const dotRtFromCol = await callMcp("sqlite_window_running_total", {
      col: "dot.part9.my.col",
      orderBy: "id ASC",
      selectColumns: ["id", "my.col", 'q"col', "running_total"],
    });
    expect(dotRtFromCol["success"]).toBe(true);
    expect(dotRtFromCol["valueColumn"]).toBe("my.col");
    expect(getRows(dotRtFromCol)).toEqual([
      { id: 1, "my.col": 10, 'q"col': "g1", running_total: 10 },
      { id: 2, "my.col": 20, 'q"col': "g1", running_total: 30 },
      { id: 3, "my.col": 30, 'q"col': "g2", running_total: 60 },
    ]);

    const sharedDotRtFromCol = await statsRtTool.handler(
      {
        col: "dot.part9.my.col",
        orderBy: "id ASC",
        selectColumns: ["id", "my.col", 'q"col', "running_total"],
      },
      directCtx,
    );
    expect(
      isRecord(sharedDotRtFromCol) && sharedDotRtFromCol["success"],
    ).toBe(true);
    expect(getRows(sharedDotRtFromCol)).toEqual(getRows(dotRtFromCol));

    const dotMaFromOrder = await callMcp("sqlite_window_moving_avg", {
      schema: "main",
      column: "my.col",
      sortBy: "dot.part9.my.col",
      direction: "DESC",
      windowSize: 2,
      selectColumns: ["id", "my.col", "moving_avg"],
    });
    expect(dotMaFromOrder["success"]).toBe(true);
    expect(getRows(dotMaFromOrder)).toEqual([
      { id: 3, "my.col": 30, moving_avg: 30 },
      { id: 2, "my.col": 20, moving_avg: 25 },
      { id: 1, "my.col": 10, moving_avg: 15 },
    ]);

    const sharedDotMaFromOrder = await statsMaTool.handler(
      {
        schema: "main",
        column: "my.col",
        sortBy: "dot.part9.my.col",
        direction: "DESC",
        windowSize: 2,
        selectColumns: ["id", "my.col", "moving_avg"],
      },
      directCtx,
    );
    expect(
      isRecord(sharedDotMaFromOrder) && sharedDotMaFromOrder["success"],
    ).toBe(true);
    expect(getRows(sharedDotMaFromOrder)).toEqual(getRows(dotMaFromOrder));

    // Embedded double-quote partitionBy + conditions + preceding:0/following:0 + MAX_SAFE_INTEGER windowSize
    const maZeroFrame = await callMcp("sqlite_window_moving_avg", {
      table: "dot.part9",
      column: "my.col",
      orderBy: "id ASC",
      partitionBy: 'q"col',
      preceding: 0,
      following: 0,
      conditions: [{ column: 'q"col', operator: "=", value: "g1" }],
      whereClause: "id >= 1",
      selectColumns: ["id", 'q"col', "my.col"],
    });
    expect(maZeroFrame["success"]).toBe(true);
    expect(getRows(maZeroFrame)).toEqual([
      { id: 1, 'q"col': "g1", "my.col": 10, moving_avg: 10 },
      { id: 2, 'q"col': "g1", "my.col": 20, moving_avg: 20 },
    ]);

    const sharedMaZeroFrame = await statsMaTool.handler(
      {
        table: "dot.part9",
        column: "my.col",
        orderBy: "id ASC",
        partitionBy: 'q"col',
        preceding: 0,
        following: 0,
        conditions: [{ column: 'q"col', operator: "=", value: "g1" }],
        whereClause: "id >= 1",
        selectColumns: ["id", 'q"col', "my.col"],
      },
      directCtx,
    );
    expect(
      isRecord(sharedMaZeroFrame) && sharedMaZeroFrame["success"],
    ).toBe(true);
    expect(getRows(sharedMaZeroFrame)).toEqual(getRows(maZeroFrame));

    const maMaxWindow = await callMcp("sqlite_window_moving_avg", {
      table: "dot.part9",
      column: "my.col",
      orderBy: "id ASC",
      windowSize: Number.MAX_SAFE_INTEGER,
      selectColumns: ["id", "my.col"],
    });
    expect(maMaxWindow["success"]).toBe(true);
    expect(getRows(maMaxWindow).map((r) => r["moving_avg"])).toEqual([
      10, 15, 20,
    ]);

    // 3. Swapped (table, schema) and swapped selectColumns/condition references rejected in Direct MCP across Native + Shared/WASM
    for (const [toolName, swappedArgs, expectedCode] of [
      [
        "sqlite_window_running_total",
        { table: '"ledger"."main"', column: "amount", orderBy: "id ASC" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_window_moving_avg",
        { table: '"ledger"."main"', column: "amount", orderBy: "id ASC" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_window_running_total",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          selectColumns: ["id", "ledger.main"],
        },
        "COLUMN_NOT_FOUND",
      ],
      [
        "sqlite_window_moving_avg",
        {
          table: "ledger",
          column: "amount",
          orderBy: "id",
          conditions: [{ column: "ledger.main", operator: "=", value: 1 }],
        },
        "COLUMN_NOT_FOUND",
      ],
    ] as const) {
      const mcpRes = await callMcp(toolName, swappedArgs);
      expect(mcpRes["success"]).toBe(false);
      expect(mcpRes["code"]).toBe(expectedCode);

      const sharedHandler =
        toolName === "sqlite_window_running_total" ? statsRtTool : statsMaTool;
      const sharedRes = await sharedHandler.handler(swappedArgs, directCtx);
      expect(isRecord(sharedRes) && sharedRes["success"]).toBe(false);
      expect(isRecord(sharedRes) ? sharedRes["code"] : "").toBe(expectedCode);
    }

    // 4. Direct handler dirty / null / prototype payloads return structured VALIDATION_ERROR without symbol leaks
    const nativeTools = new Map(
      adapter.getToolDefinitions().map((t) => [t.name, t]),
    );
    const nativeRtTool = nativeTools.get("sqlite_window_running_total");
    const nativeMaTool = nativeTools.get("sqlite_window_moving_avg");
    expect(nativeRtTool).toBeDefined();
    expect(nativeMaTool).toBeDefined();

    const cyclic: Record<string, unknown> = {
      table: "ledger",
      column: "amount",
      orderBy: "id",
    };
    cyclic["self"] = cyclic;

    for (const badPayload of [
      null,
      undefined,
      new Date(),
      { table: "ledger", column: Symbol("bad"), orderBy: "id" },
      cyclic,
    ]) {
      for (const tool of [nativeRtTool, nativeMaTool, statsRtTool, statsMaTool]) {
        if (tool === undefined) continue;
        const res = await tool.handler(badPayload, directCtx);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) ? res["code"] : "").toBe("VALIDATION_ERROR");
        expect(String(isRecord(res) ? res["error"] : "")).not.toContain(
          "received symbol",
        );
      }
    }
  });
});
