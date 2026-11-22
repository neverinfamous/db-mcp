/**
 * Stats Part 10 MCP Transport Contract Tests
 *
 * End-to-end MCP (`McpServer` + `InMemoryTransport`) tests for `sqlite_window_ntile`,
 * `sqlite_stats_windowNtile`, and `sqlite_stats_sample`:
 * - Strict `tools/list` schemas (`additionalProperties: false`, no required lock-in, non-empty `properties`)
 * - `sqlite_window_ntile` / `sqlite_stats_windowNtile`: `buckets` 1/2/4/50 (> rowCount), `numBuckets`/`n`
 *   aliases, `orderBy` + `direction` + `NULLS LAST`, `partitionBy` resets, `<` and `>` `whereClause` filters,
 *   `maxRows > 20` without default-20 clobbering, `skip`, >53-bit `int64` strings, BLOBs, long-text `hint`,
 *   >10-col bloat guard, empty result sets, `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`
 * - `sqlite_stats_sample`: `random`, `systematic`, `stratified`, `bernoulli`, `reservoir`, deterministic `seed`,
 *   `fraction`/`percentage`, `sampleSize > totalRows`, `sampleSize > 50` cap `hint`, `<` and `>` `whereClause`
 *   filters, empty result set, >53-bit `int64` strings, BLOBs, long-text `hint`, >10-col bloat guard,
 *   `DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`, cross-schema `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createWindowNtileTool } from "../../../../src/adapters/sqlite/tools/stats/window/ntile.js";
import { createSampleTool } from "../../../../src/adapters/sqlite/tools/stats/sample.js";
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

describe("Stats Tools Part 10 (Window NTILE & Stats Sample MCP Transport)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let ntileToolName: string;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE catalog (
        id INTEGER PRIMARY KEY,
        dept TEXT,
        price REAL,
        big_id INTEGER,
        payload BLOB
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO catalog (id, dept, price, big_id, payload) VALUES
      (1, 'east', 10.0, 9007199254740993, X'CAFEBABE'),
      (2, 'east', 20.0, 9007199254740995, NULL),
      (3, 'east', NULL, 42,               X'0102'),
      (4, 'east', 40.0, 43,               NULL),
      (5, 'west', 50.0, 44,               NULL),
      (6, 'west', 60.0, 45,               X'FFEE'),
      (7, 'west', 70.0, 46,               NULL),
      (8, 'west', 80.0, 47,               NULL)
    `);

    await adapter.executeWriteQuery(
      "CREATE TABLE seq_60 (id INTEGER PRIMARY KEY, tier TEXT, val INTEGER, body TEXT)",
    );
    const vals60 = Array.from(
      { length: 60 },
      (_, i) =>
        `(${i + 1}, '${i % 3 === 0 ? "gold" : i % 3 === 1 ? "silver" : "bronze"}', ${(i + 1) * 5}, '${"x".repeat(300)}')`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO seq_60 VALUES ${vals60.join(",")}`,
    );

    const wideCols = Array.from({ length: 12 }, (_, i) => `c${i + 1} INTEGER`);
    await adapter.executeWriteQuery(
      `CREATE TABLE wide_table (id INTEGER PRIMARY KEY, ${wideCols.join(", ")})`,
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wide_table VALUES (1, 10, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12)",
    );

    mcpServer = new McpServer({ name: "test-stats-part10", version: "1.0.0" });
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

    const listed = await client.listTools();
    ntileToolName = listed.tools.some((t) => t.name === "sqlite_window_ntile")
      ? "sqlite_window_ntile"
      : "sqlite_stats_windowNtile";
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose strict tools/list schemas over MCP without required primary lock-in or default clobbering", async () => {
    const listed = await client.listTools();

    for (const toolName of [ntileToolName, "sqlite_stats_sample"]) {
      const toolDef = listed.tools.find((t) => t.name === toolName);
      expect(toolDef).toBeDefined();
      if (toolDef !== undefined) {
        expect(toolDef.inputSchema.additionalProperties).toBe(false);
        expect(toolDef.inputSchema.required).toBeUndefined();
        const propKeys = Object.keys(toolDef.inputSchema.properties ?? {});
        expect(propKeys.length).toBeGreaterThan(30);
      }
    }
  });

  it("should execute window ntile across buckets 1/2/4/50, aliases, partitions, NULLS LAST, < / > filters, maxRows > 20, and wide-table guard", async () => {
    // 1. Quartiles (buckets: 4) with < and > whereClause, NULLS LAST, >53-bit int64 strings, and BLOB formatting
    const q4 = await callMcp(ntileToolName, {
      tableName: "catalog",
      orderBy: "price ASC NULLS LAST, id ASC",
      buckets: 4,
      selectColumns: ["id", "dept", "price", "big_id", "payload"],
      whereClause: "id > 0 AND id < 9",
    });
    assertNoUndefinedValues(q4);
    expect(q4["success"]).toBe(true);
    expect(q4["buckets"]).toBe(4);
    expect(q4["rowCount"]).toBe(8);
    const q4Rows = Array.isArray(q4["rows"]) ? q4["rows"] : [];
    expect(
      q4Rows.map((r) => (isRecord(r) ? r["ntile"] : undefined)),
    ).toEqual([1, 1, 2, 2, 3, 3, 4, 4]);
    expect(isRecord(q4Rows[0]) ? q4Rows[0]["big_id"] : null).toBe(
      "9007199254740993",
    );
    expect(isRecord(q4Rows[0]) ? q4Rows[0]["payload"] : null).toBe(
      "<Binary Data: 4 bytes>",
    );
    // NULLS LAST put id=3 (price=NULL) in the final bucket
    expect(isRecord(q4Rows[7]) ? q4Rows[7]["id"] : null).toBe(3);

    // 2. buckets: 1, buckets > rowCount (50 -> 1..8), and partitionBy resetting buckets
    const b1 = await callMcp(ntileToolName, {
      table: "catalog",
      orderBy: "id ASC",
      numBuckets: 1,
      selectColumns: ["id"],
    });
    const b1Rows = Array.isArray(b1["rows"]) ? b1["rows"] : [];
    expect(new Set(b1Rows.map((r) => (isRecord(r) ? r["ntile"] : 0)))).toEqual(
      new Set([1]),
    );

    const b50 = await callMcp(ntileToolName, {
      table: "catalog",
      orderBy: "id ASC",
      n: 50,
      selectColumns: ["id"],
    });
    expect(b50["buckets"]).toBe(50);
    const b50Rows = Array.isArray(b50["rows"]) ? b50["rows"] : [];
    expect(b50Rows.map((r) => (isRecord(r) ? r["ntile"] : 0))).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8,
    ]);

    const partRes = await callMcp(ntileToolName, {
      table: "catalog",
      partitionBy: "dept",
      orderBy: "id ASC",
      buckets: 2,
      selectColumns: ["id", "dept"],
    });
    const partRows = Array.isArray(partRes["rows"]) ? partRes["rows"] : [];
    expect(partRows.map((r) => (isRecord(r) ? r["ntile"] : 0))).toEqual([
      1, 1, 2, 2, 1, 1, 2, 2,
    ]);

    // 3. maxRows > 20 without default-20 clobbering + long-text exclusion hint + skip
    const over20 = await callMcp(ntileToolName, {
      table: "seq_60",
      orderColumn: "id",
      direction: "ASC",
      buckets: 3,
      maxRows: 25,
      skip: 20,
    });
    assertNoUndefinedValues(over20);
    expect(over20["success"]).toBe(true);
    expect(over20["rowCount"]).toBe(25);
    expect(typeof over20["hint"]).toBe("string");
    const over20Rows = Array.isArray(over20["rows"]) ? over20["rows"] : [];
    expect(over20Rows[0]).toEqual({
      id: 21,
      tier: "bronze",
      val: 105,
      ntile: 2,
    });

    // 4. Wide table (>10 columns) bloat guard & empty result set
    const wideErr = await callMcp(ntileToolName, {
      table: "wide_table",
      orderBy: "id",
      buckets: 2,
    });
    expect(wideErr["code"]).toBe("INVALID_INPUT");

    const wideOk = await callMcp(ntileToolName, {
      table: "wide_table",
      orderBy: "id",
      buckets: 2,
      selectColumns: ["id", "c1"],
    });
    expect(wideOk["success"]).toBe(true);

    const emptyRes = await callMcp(ntileToolName, {
      table: "catalog",
      orderBy: "id",
      buckets: 4,
      selectColumns: ["id"],
      whereClause: "id > 9999",
    });
    expect(emptyRes).toEqual({
      success: true,
      buckets: 4,
      rowCount: 0,
      rows: [],
    });
  });

  it("should execute sqlite_stats_sample across all 5 methods, deterministic seed, sampleSize > totalRows, > 50 cap hint, < / > filters, and formatting", async () => {
    // 1. Deterministic seeded random sampling + >53-bit int64 strings + BLOB formatting + < / > filter
    const s1 = await callMcp("sqlite_stats_sample", {
      tableName: "catalog",
      size: 4,
      randomSeed: 42,
      columns: ["id", "dept", "price", "big_id", "payload"],
      whereClause: "id > 0 AND id < 9",
    });
    const s2 = await callMcp("sqlite_stats_sample", {
      table: "catalog",
      sampleSize: 4,
      seed: 42,
      selectColumns: ["id", "dept", "price", "big_id", "payload"],
      whereClause: "id > 0 AND id < 9",
    });
    assertNoUndefinedValues(s1);
    expect(s1["success"]).toBe(true);
    expect(s1["method"]).toBe("random");
    expect(s1["sampleSize"]).toBe(4);
    expect(s1["totalRows"]).toBe(8);
    expect(s1["rows"]).toEqual(s2["rows"]);

    // Verify int64 string & BLOB formatting when sampleSize > totalRows returns all 8 rows
    const allCatalog = await callMcp("sqlite_stats_sample", {
      table: "catalog",
      sampleSize: 25,
      selectColumns: ["id", "big_id", "payload"],
    });
    assertNoUndefinedValues(allCatalog);
    expect(allCatalog["sampleSize"]).toBe(8);
    expect(allCatalog["totalRows"]).toBe(8);
    const catRows = Array.isArray(allCatalog["rows"]) ? allCatalog["rows"] : [];
    const row1 = catRows.find((r) => isRecord(r) && r["id"] === 1);
    expect(isRecord(row1) ? row1["big_id"] : null).toBe("9007199254740993");
    expect(isRecord(row1) ? row1["payload"] : null).toBe(
      "<Binary Data: 4 bytes>",
    );

    // 2. Systematic, stratified (stratifyBy alias), bernoulli (fraction), and reservoir sampling
    const sysRes = await callMcp("sqlite_stats_sample", {
      table: "seq_60",
      method: "systematic",
      count: 6,
      selectColumns: ["id", "tier"],
    });
    expect(sysRes["method"]).toBe("systematic");
    expect(sysRes["sampleSize"]).toBe(6);

    const stratRes = await callMcp("sqlite_stats_sample", {
      table: "seq_60",
      samplingMethod: "stratified",
      stratifyBy: "tier",
      sampleSize: 9,
      seed: 7,
      selectColumns: ["id", "tier"],
    });
    assertNoUndefinedValues(stratRes);
    expect(stratRes["method"]).toBe("stratified");
    expect(stratRes["sampleSize"]).toBe(9);
    const stratRows = Array.isArray(stratRes["rows"]) ? stratRes["rows"] : [];
    const tierSet = new Set(
      stratRows.map((r) => (isRecord(r) ? r["tier"] : "")),
    );
    expect(tierSet).toEqual(new Set(["gold", "silver", "bronze"]));

    const bernRes = await callMcp("sqlite_stats_sample", {
      table: "seq_60",
      type: "bernoulli",
      fraction: 0.25,
      seed: 123,
      selectColumns: ["id"],
    });
    expect(bernRes["method"]).toBe("bernoulli");
    expect(bernRes["totalRows"]).toBe(60);

    const resvRes = await callMcp("sqlite_stats_sample", {
      table: "seq_60",
      algorithm: "reservoir",
      n: 5,
      seed: 99,
      selectColumns: ["id", "val"],
    });
    expect(resvRes["method"]).toBe("reservoir");
    expect(resvRes["sampleSize"]).toBe(5);

    // 3. sampleSize > 50 cap hint + long-text exclusion hint + wide-table bloat guard + empty result set
    const capRes = await callMcp("sqlite_stats_sample", {
      table: "seq_60",
      sampleSize: 55,
      seed: 1,
    });
    assertNoUndefinedValues(capRes);
    expect(capRes["sampleSize"]).toBe(50);
    expect(typeof capRes["hint"]).toBe("string");
    expect(String(capRes["hint"])).toContain(
      "capped at maximum allowed limit of 50",
    );
    expect(String(capRes["hint"])).toContain("body");

    const wideSampleErr = await callMcp("sqlite_stats_sample", {
      table: "wide_table",
      sampleSize: 1,
    });
    expect(wideSampleErr["code"]).toBe("VALIDATION_ERROR");

    const wideSampleStar = await callMcp("sqlite_stats_sample", {
      table: "wide_table",
      sampleSize: 1,
      selectColumns: ["*"],
    });
    expect(wideSampleStar["success"]).toBe(true);

    const emptySample = await callMcp("sqlite_stats_sample", {
      table: "catalog",
      sampleSize: 5,
      selectColumns: ["id"],
      whereClause: "id > 9999",
    });
    expect(emptySample).toEqual({
      success: true,
      table: "catalog",
      method: "random",
      sampleSize: 0,
      totalRows: 0,
      rows: [],
    });
  });

  it("should enforce explicit schema validation (DATABASE_NOT_FOUND, INVALID_IDENTIFIER, cross-schema TABLE_NOT_FOUND), error codes, and shared/WASM parity", async () => {
    const sqliteAdapter = asSqliteAdapter(adapter);
    const wasmNtileTool = createWindowNtileTool(sqliteAdapter);
    const ctx = { timestamp: new Date(), requestId: "test-stats-part10-wasm" };

    // 1. Explicit schema validation across MCP ntile, MCP sample, and shared/WASM ntile
    for (const [toolName, baseArgs] of [
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2 }],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: 2 }],
    ] as const) {
      expect(
        (await callMcp(toolName, { ...baseArgs, schema: "nonexistent_db" }))[
          "code"
        ],
      ).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["", "main.sub", "main.", ".main"]) {
        expect(
          (await callMcp(toolName, { ...baseArgs, schema: badSchema }))["code"],
        ).toBe("INVALID_IDENTIFIER");
      }

      expect(
        (await callMcp(toolName, { ...baseArgs, schema: "temp" }))["code"],
      ).toBe("TABLE_NOT_FOUND");
    }

    for (const [schema, expectedCode] of [
      ["nonexistent_db", "DATABASE_NOT_FOUND"],
      ["", "INVALID_IDENTIFIER"],
      ["main.sub", "INVALID_IDENTIFIER"],
      ["main.", "INVALID_IDENTIFIER"],
      [".main", "INVALID_IDENTIFIER"],
      ["temp", "TABLE_NOT_FOUND"],
    ] as const) {
      const wasmRes = await wasmNtileTool.handler(
        { schema, table: "catalog", orderBy: "id", buckets: 2 },
        ctx,
      );
      expect(isRecord(wasmRes) ? wasmRes["code"] : "").toBe(expectedCode);
    }

    // 2. Shared/WASM ntile alias & maxRows > 20 parity
    const wasmOver20 = await wasmNtileTool.handler(
      { tableName: "seq_60", orderColumn: "id", direction: "ASC", numBuckets: 4, maxRows: 24 },
      ctx,
    );
    assertNoUndefinedValues(wasmOver20);
    expect(isRecord(wasmOver20) ? wasmOver20["buckets"] : 0).toBe(4);
    expect(isRecord(wasmOver20) ? wasmOver20["rowCount"] : 0).toBe(24);

    // 3. Handler & validation error codes
    const errorCases: [string, Record<string, unknown>, string][] = [
      [ntileToolName, { table: "catalog", orderBy: "missing_col", buckets: 2 }, "COLUMN_NOT_FOUND"],
      [ntileToolName, { table: "catalog", orderBy: "id", partitionBy: "missing_part", buckets: 2 }, "COLUMN_NOT_FOUND"],
      [ntileToolName, { table: "catalog", orderBy: "id; DROP TABLE catalog", buckets: 2 }, "NATIVE_WINDOW_INVALID_ORDERBY"],
      [ntileToolName, { table: "catalog", orderBy: "id", partitionBy: "dept || 'x'", buckets: 2 }, "NATIVE_WINDOW_INVALID_PARTITIONBY"],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, whereClause: "1=1; DROP TABLE catalog" }, "UNSAFE_WHERE_CLAUSE"],
      ["sqlite_stats_sample", { table: "nonexistent_tbl", sampleSize: 5 }, "TABLE_NOT_FOUND"],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: 3, selectColumns: ["id", "missing_col"] }, "COLUMN_NOT_FOUND"],
      ["sqlite_stats_sample", { table: "catalog", method: "stratified", sampleSize: 4 }, "VALIDATION_ERROR"],
      ["sqlite_stats_sample", { table: "catalog", method: "stratified", strataColumn: "missing_col", sampleSize: 4 }, "COLUMN_NOT_FOUND"],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: 3, whereClause: "1=1; DROP TABLE catalog" }, "UNSAFE_WHERE_CLAUSE"],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, direction: "INVALID" }, "VALIDATION_ERROR"],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, dir: "SIDEWAYS" }, "VALIDATION_ERROR"],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, orderDirection: "SIDEWAYS" }, "VALIDATION_ERROR"],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, dir: "'asc'" }, "VALIDATION_ERROR"],
    ];
    for (const [toolName, args, expectedCode] of errorCases) {
      const errPayload = await callMcp(toolName, args);
      expect(errPayload["code"]).toBe(expectedCode);
      expect(String(errPayload["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    for (const [name, args] of [
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 0 }],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, bogus: 1 }],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: "4" }],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, limit: "5" }],
      [ntileToolName, { table: "catalog", orderBy: "id", buckets: 2, selectColumns: "id, price" }],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: 0 }],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: 2, bogus: 1 }],
      ["sqlite_stats_sample", { table: "catalog", sampleSize: "5" }],
      ["sqlite_stats_sample", { table: "catalog", selectColumns: "id, price" }],
      ["sqlite_stats_sample", { table: "catalog", method: "'systematic'" }],
    ] as const) {
      const callRes = await client.callTool({ name, arguments: args });
      expect(callRes.isError).toBe(true);
      const errText = JSON.stringify(callRes);
      expect(errText).not.toContain("received symbol");
    }

    // Direct MCP rejects un-gated table.column splits, blank canonical overrides, quoted-empty identifiers, and swapped schema recovery cleanly
    for (const [name, args] of [
      [ntileToolName, { table: "", tableName: "catalog", orderBy: "id", buckets: 4 }],
      [ntileToolName, { table: "catalog", orderBy: "   ", column: "id", buckets: 4 }],
      [ntileToolName, { orderBy: "", column: "catalog.id", buckets: 4 }],
      [ntileToolName, { table: "catalog", orderBy: '""', buckets: 4 }],
      [ntileToolName, { table: "catalog", orderBy: "id", partitionBy: "``", buckets: 4 }],
      [ntileToolName, { table: "catalog", orderBy: "id", selectColumns: ['""'], buckets: 4 }],
      [ntileToolName, { table: "catalog", orderBy: "id", selectColumns: ["id"], cols: ['""'], buckets: 4 }],
      ["sqlite_stats_sample", { table: "", tableName: "catalog", sampleSize: 3 }],
      ["sqlite_stats_sample", { table: "catalog", method: "stratified", strataColumn: "   ", strata: "dept" }],
      ["sqlite_stats_sample", { method: "stratified", strataColumn: "", strata: "catalog.dept" }],
      ["sqlite_stats_sample", { table: "catalog", method: "stratified", strataColumn: '""', sampleSize: 3 }],
      ["sqlite_stats_sample", { table: "catalog", method: "random", column: '""', sampleSize: 3 }],
      ["sqlite_stats_sample", { table: "catalog", selectColumns: ["id"], cols: ['""'], sampleSize: 3 }],
      ["sqlite_stats_sample", { table: "catalog", selectColumns: ["id"], column: '""', sampleSize: 3 }],
      ["sqlite_stats_sample", { table: "catalog", selectColumns: ["id"], column: ['""'], sampleSize: 3 }],
    ] as const) {
      const blankOverrideRes = await callMcp(name, args);
      expect(blankOverrideRes["success"]).toBe(false);
      expect(blankOverrideRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(blankOverrideRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );
    }

    // Blank whitespace direction aliases are stripped cleanly in Direct MCP
    const blankOrderDirRes = await callMcp(ntileToolName, {
      table: "catalog",
      orderBy: "id",
      buckets: 2,
      direction: "DESC",
      orderDirection: "   ",
      selectColumns: ["id"],
    });
    expect(blankOrderDirRes["success"]).toBe(true);
    const blankOrderDirRows = Array.isArray(blankOrderDirRes["rows"])
      ? blankOrderDirRes["rows"]
      : [];
    expect(isRecord(blankOrderDirRows[0]) ? blankOrderDirRows[0]["id"] : 0).toBe(8);

    // Direct MCP resolves omitted-table dotted table.column and schema+dotted table across Native and Shared/WASM
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.part10" (id INTEGER PRIMARY KEY, "my.col" REAL, "my.grp" TEXT)',
    );
    await adapter.executeWriteQuery(
      'INSERT INTO "dot.part10" VALUES (1, 10, \'A\'), (2, 20, \'A\'), (3, 30, \'B\'), (4, 40, \'B\')',
    );
    const dottedDirectNtile = await callMcp(ntileToolName, {
      orderBy: "dot.part10.my.col DESC",
      buckets: 2,
      selectColumns: ["id", "my.col"],
    });
    expect(dottedDirectNtile["success"]).toBe(true);
    expect(dottedDirectNtile["rowCount"]).toBe(4);
    const dottedDirectSample = await callMcp("sqlite_stats_sample", {
      method: "stratified",
      strataColumn: "dot.part10.my.grp",
      sampleSize: 2,
      seed: 1,
      selectColumns: ["id", "my.grp"],
    });
    expect(dottedDirectSample["success"]).toBe(true);
    expect(dottedDirectSample["strataColumn"]).toBe("my.grp");

    const wasmDottedDirectNtile = await wasmNtileTool.handler(
      { orderBy: "dot.part10.my.col DESC", buckets: 2, selectColumns: ["id", "my.col"] },
      ctx,
    );
    expect(
      isRecord(wasmDottedDirectNtile) ? wasmDottedDirectNtile["success"] : false,
    ).toBe(true);

    const wasmBlankColsErr = await wasmNtileTool.handler(
      { table: "catalog", orderBy: "id", selectColumns: ["id"], cols: ['""'], buckets: 2 },
      ctx,
    );
    expect(isRecord(wasmBlankColsErr) ? wasmBlankColsErr["code"] : "").toBe(
      "VALIDATION_ERROR",
    );

    const wasmBlankOrderDir = await wasmNtileTool.handler(
      {
        table: "catalog",
        orderBy: "id",
        buckets: 2,
        direction: "DESC",
        orderDirection: "   ",
        selectColumns: ["id"],
      },
      ctx,
    );
    expect(
      isRecord(wasmBlankOrderDir) ? wasmBlankOrderDir["success"] : false,
    ).toBe(true);

    expect(
      (await callMcp(ntileToolName, { table: "catalog.price", buckets: 4 }))[
        "code"
      ],
    ).toBe("VALIDATION_ERROR");
    expect(
      (
        await callMcp("sqlite_stats_sample", {
          table: "catalog.dept",
          method: "random",
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");

    // Direct MCP rejects swapped args without schema-swap recovery
    expect(
      (
        await callMcp(ntileToolName, {
          table: "catalog",
          buckets: 4,
          orderBy: "main",
          partitionBy: "price",
        })
      )["code"],
    ).toBe("COLUMN_NOT_FOUND");
    expect(
      (
        await callMcp(ntileToolName, {
          table: '"catalog"."main"',
          buckets: 4,
          orderBy: "id",
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");
    expect(
      (
        await callMcp("sqlite_stats_sample", {
          table: "main",
          selectColumns: ["catalog"],
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");
    expect(
      (
        await callMcp("sqlite_stats_sample", {
          table: '"catalog"."main"',
          sampleSize: 2,
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");

    const explicitSchemaDottedNtile = await callMcp(ntileToolName, {
      schema: "main",
      table: "dot.part10",
      orderBy: "my.col DESC",
      buckets: 2,
    });
    expect(explicitSchemaDottedNtile["success"]).toBe(true);
    expect(explicitSchemaDottedNtile["rowCount"]).toBe(4);

    const wasmExplicitSchemaDottedNtile = await wasmNtileTool.handler(
      {
        schema: "main",
        table: "dot.part10",
        orderBy: "my.col DESC",
        buckets: 2,
      },
      ctx,
    );
    expect(
      isRecord(wasmExplicitSchemaDottedNtile)
        ? wasmExplicitSchemaDottedNtile["success"]
        : false,
    ).toBe(true);

    const explicitSchemaDottedSample = await callMcp("sqlite_stats_sample", {
      schema: "main",
      table: "dot.part10",
      method: "stratified",
      strataColumn: "my.grp",
      sampleSize: 2,
      seed: 1,
    });
    expect(explicitSchemaDottedSample["success"]).toBe(true);
    expect(explicitSchemaDottedSample["strataColumn"]).toBe("my.grp");

    // 4. Direct vs Code Mode gating parity across native/WASM ntile and stats_sample
    const nativeNtileTool = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_window_ntile");
    expect(nativeNtileTool).toBeDefined();
    const sampleTool = createSampleTool(sqliteAdapter);

    // Non-plain / dirty inputs return structured VALIDATION_ERROR without leaking Symbol in Direct and Code Mode
    for (const badInput of [
      new Date(),
      { table: new Date(), buckets: 4, orderBy: "id" },
      { table: "catalog", buckets: 4, orderBy: "id", direction: "INVALID" },
      { table: "catalog", buckets: 4, orderBy: "id", direction: 123 },
    ]) {
      const dRes = await nativeNtileTool?.handler(badInput, ctx);
      const cmRes = await nativeNtileTool?.handler(badInput, {
        ...ctx,
        isCodeMode: true,
      });
      const wRes = await wasmNtileTool.handler(badInput, ctx);
      const wCmRes = await wasmNtileTool.handler(badInput, {
        ...ctx,
        isCodeMode: true,
      });
      for (const r of [dRes, cmRes, wRes, wCmRes]) {
        expect(isRecord(r) ? r["success"] : true).toBe(false);
        expect(isRecord(r) ? r["code"] : "").toBe("VALIDATION_ERROR");
        expect(JSON.stringify(r)).not.toContain("received symbol");
      }
    }

    for (const badSample of [
      new Date(),
      { table: "catalog", method: /random/ },
      { table: "catalog", method: "bogus" },
    ]) {
      const sDirect = await sampleTool.handler(badSample, ctx);
      const sCodeMode = await sampleTool.handler(badSample, {
        ...ctx,
        isCodeMode: true,
      });
      for (const r of [sDirect, sCodeMode]) {
        expect(isRecord(r) ? r["success"] : true).toBe(false);
        expect(isRecord(r) ? r["code"] : "").toBe("VALIDATION_ERROR");
        expect(JSON.stringify(r)).not.toContain("received symbol");
      }
    }

    const directRejectNtile = await nativeNtileTool?.handler(
      { table: "catalog.price", buckets: 2 },
      ctx,
    );
    expect(isRecord(directRejectNtile) ? directRejectNtile["success"] : true).toBe(
      false,
    );
    const codeModeNtile = await nativeNtileTool?.handler(
      { table: "catalog.price", buckets: 2 },
      { ...ctx, isCodeMode: true },
    );
    expect(isRecord(codeModeNtile) ? codeModeNtile["success"] : false).toBe(
      true,
    );

    const wasmDirectInvalidDir = await wasmNtileTool.handler(
      { table: "catalog", orderBy: "id", buckets: 2, direction: "INVALID" },
      ctx,
    );
    expect(
      isRecord(wasmDirectInvalidDir) ? wasmDirectInvalidDir["success"] : true,
    ).toBe(false);
    const wasmCodeModeSplit = await wasmNtileTool.handler(
      { table: "catalog.price", buckets: 2 },
      { ...ctx, isCodeMode: true },
    );
    expect(
      isRecord(wasmCodeModeSplit) ? wasmCodeModeSplit["success"] : false,
    ).toBe(true);

    const directRejectSample = await sampleTool.handler(
      { table: "catalog", sampleSize: "3" },
      ctx,
    );
    expect(
      isRecord(directRejectSample) ? directRejectSample["success"] : true,
    ).toBe(false);
    const codeModeSample = await sampleTool.handler(
      { table: "catalog", sampleSize: "3" },
      { ...ctx, isCodeMode: true },
    );
    expect(isRecord(codeModeSample) ? codeModeSample["success"] : false).toBe(
      true,
    );
  });
});
