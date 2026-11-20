/**
 * Performance Part 2 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_index_hit_rate` and `sqlite_detect_query_anomalies`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, all properties listed)
 * - MCP `tools/call` acceptance of `tableName`/`tbl`/`name`/dotted-column aliases
 * - Strict rejection of unknown keys and missing/null table inputs
 * - Exclusion of FTS5 shadow table indexes when `excludeSystemIndexes: true`
 * - FTS5 text column and untyped pure-text VIEW column handling in anomaly detection
 * - `<`, `>`, `<=`, `>=`, `<>` comparison operators in `conditions` and `whereClause`
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  IndexHitRateSchema,
  IndexHitRateDirectValidationSchema,
  IndexHitRateDirectPostPreprocessSchema,
  IndexHitRateCodeModeValidationSchema,
  DetectAnomaliesSchema,
  DetectAnomaliesValidationSchema,
  DetectAnomaliesDirectPostPreprocessSchema,
  DetectAnomaliesCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/performance.js";
import { preprocessDetectAnomaliesInput } from "../../../../src/adapters/sqlite/tools/performance/anomaly-preprocess.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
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
  expect(
    "default" in node,
    `Unexpected "default" property at ${path}`,
  ).toBe(false);
  expect(
    node["type"] === "null",
    `Unexpected "null" type at ${path}`,
  ).toBe(false);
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
  const first = content[0];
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
  const first = content[0];
  return isRecord(first) && typeof first["text"] === "string"
    ? first["text"]
    : "";
}

describe("Performance Tools Part 2 (Index Hit Rate & Detect Query Anomalies MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE sales (id INTEGER PRIMARY KEY, sku TEXT UNIQUE, product TEXT, price REAL, quantity INTEGER)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_sales_price ON sales(price)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO sales (id, sku, product, price, quantity) VALUES " +
        "(1,'S1','A',10.0,5),(2,'S2','B',10.5,6),(3,'S3','C',9.8,5)," +
        "(4,'S4','D',10.2,5),(5,'S5','E',10.1,6),(6,'S6','F',9.9,5)," +
        "(7,'S7','G',10.0,5),(8,'S8','H',10.3,6),(9,'S9','I',9.7,5)," +
        "(10,'S10','J',500.0,100)",
    );

    await adapter.executeWriteQuery(
      "CREATE TABLE wor_metrics (code TEXT PRIMARY KEY, latency REAL) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wor_metrics VALUES ('m1', 12.5), ('m2', 13.0)",
    );

    await adapter.executeWriteQuery(
      "CREATE TABLE audit_fts_logs (id INTEGER PRIMARY KEY, msg TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_audit_fts_msg ON audit_fts_logs(msg)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO audit_fts_logs VALUES (1, 'ok')",
    );

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, body) VALUES ('sqlite guide', 'wal mode indexing'), ('query tuning', 'covering index stats')",
    );

    await adapter.executeWriteQuery("ANALYZE");

    directTools = new Map();
    codeModeTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { scopes: ["read", "write", "admin"], isCodeMode: true };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
      codeModeTools.set(def.name, (p) => def.handler(p, codeModeContext as never));
    }

    mcpServer = new McpServer({ name: "test-perf-part2", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "performance,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["performance"]),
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

  it("should expose full MCP JSON Schema properties and additionalProperties: false on both tools", async () => {
    expect(IndexHitRateSchema._zod.def.type).toBe("object");
    expect(DetectAnomaliesSchema._zod.def.type).toBe("object");

    const hitRateJson = z.toJSONSchema(IndexHitRateSchema, { io: "input" });
    assertNoDefaultOrNullSchema(hitRateJson);
    expect(hitRateJson.type).toBe("object");
    expect(hitRateJson.additionalProperties).toBe(false);
    expect(hitRateJson.required).toBeUndefined();
    const expectedHitRateProps = [
      "alias",
      "database",
      "db",
      "excludeSystem",
      "excludeSystemIndexes",
      "includeSystem",
      "includeSystemIndexes",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
    ];
    expect(
      hitRateJson.properties !== undefined
        ? Object.keys(hitRateJson.properties).sort()
        : [],
    ).toEqual(expectedHitRateProps);

    const anomaliesJson = z.toJSONSchema(DetectAnomaliesSchema, {
      io: "input",
    });
    assertNoDefaultOrNullSchema(anomaliesJson);
    expect(anomaliesJson.type).toBe("object");
    expect(anomaliesJson.additionalProperties).toBe(false);
    expect(anomaliesJson.required).toBeUndefined();
    const expectedAnomaliesProps = [
      "alias",
      "col",
      "column",
      "columnName",
      "columns",
      "condition",
      "conditions",
      "database",
      "db",
      "filter",
      "limit",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
      "threshold",
      "where",
      "whereClause",
    ];
    expect(
      anomaliesJson.properties !== undefined
        ? Object.keys(anomaliesJson.properties).sort()
        : [],
    ).toEqual(expectedAnomaliesProps);

    // Pre-parse idempotency & strict Direct vs Code Mode Dual-Schema parity
    const preHitRate = IndexHitRateSchema.parse({
      table: null,
      tableName: "sales",
      excludeSystemIndexes: true,
    });
    expect(IndexHitRateDirectValidationSchema.parse(preHitRate)).toEqual({
      tableName: "sales",
      excludeSystemIndexes: true,
    });
    expect(IndexHitRateDirectPostPreprocessSchema.parse(preHitRate)).toEqual({
      tableName: "sales",
      excludeSystemIndexes: true,
    });

    for (const nonBool of ["true", "yes", 1, new Set([true])]) {
      expect(() =>
        IndexHitRateSchema.parse({ table: "sales", excludeSystemIndexes: nonBool }),
      ).toThrow();
      expect(() =>
        IndexHitRateDirectValidationSchema.parse({ table: "sales", excludeSystemIndexes: nonBool }),
      ).toThrow();
      expect(
        IndexHitRateCodeModeValidationSchema.parse({ table: "sales", excludeSystemIndexes: nonBool }),
      ).toMatchObject({ table: "sales", excludeSystemIndexes: true });
    }
    expect(
      IndexHitRateCodeModeValidationSchema.parse({ table: "", tableName: "sales" }),
    ).toMatchObject({ table: "", tableName: "sales" });

    const preAnom = DetectAnomaliesSchema.parse({
      table: null,
      tableName: "sales",
      column: "price",
      threshold: null,
      limit: null,
    });
    expect(preAnom).toEqual({
      tableName: "sales",
      column: "price",
    });
    const parsedDirectAnom = DetectAnomaliesValidationSchema.parse(preAnom);
    expect(parsedDirectAnom).toEqual({
      table: "sales",
      tableName: "sales",
      column: "price",
      threshold: 2.0,
      limit: 50,
    });
    expect(DetectAnomaliesSchema.parse(parsedDirectAnom)).toEqual(parsedDirectAnom);
    expect(
      DetectAnomaliesDirectPostPreprocessSchema.parse(
        preprocessDetectAnomaliesInput(preAnom, false),
      ),
    ).toEqual(parsedDirectAnom);

    for (const badDirectAnom of [
      { table: "sales", threshold: "1.5" },
      { table: "sales", threshold: 2n },
      { table: "sales", limit: "5" },
      { table: "sales", limit: 5n },
      { table: "sales", whereClause: { id: 1 } },
      { table: "sales", whereClause: ["id > 0"] },
      { table: "sales", conditions: new Set(["id > 0"]) },
      { table: "sales", conditions: new Map([["id", 1]]) },
    ]) {
      expect(() => DetectAnomaliesSchema.parse(badDirectAnom)).toThrow();
      expect(() => DetectAnomaliesValidationSchema.parse(badDirectAnom)).toThrow();
    }
    expect(
      DetectAnomaliesCodeModeValidationSchema.parse({
        table: "sales",
        threshold: "1.5",
        limit: 5n,
        conditions: new Map([["id", 1]]),
      }),
    ).toMatchObject({ table: "sales", threshold: 1.5, limit: 5 });

    const listed = await client.listTools();
    const hitRateTool = listed.tools.find(
      (t) => t.name === "sqlite_index_hit_rate",
    );
    assertNoDefaultOrNullSchema(hitRateTool?.inputSchema);
    expect(hitRateTool?.inputSchema.additionalProperties).toBe(false);
    expect(hitRateTool?.inputSchema.required).toBeUndefined();
    expect(
      hitRateTool?.inputSchema.properties !== undefined
        ? Object.keys(hitRateTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedHitRateProps);

    const anomaliesTool = listed.tools.find(
      (t) => t.name === "sqlite_detect_query_anomalies",
    );
    assertNoDefaultOrNullSchema(anomaliesTool?.inputSchema);
    expect(anomaliesTool?.inputSchema.additionalProperties).toBe(false);
    expect(anomaliesTool?.inputSchema.required).toBeUndefined();
    expect(
      anomaliesTool?.inputSchema.properties !== undefined
        ? Object.keys(anomaliesTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedAnomaliesProps);
  });

  it("should exclude FTS5 shadow table indexes when excludeSystemIndexes is true while preserving WITHOUT ROWID and *_fts* user tables", async () => {
    const rawAll = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_hit_rate",
        arguments: {},
      }),
    );
    expect(rawAll["success"]).toBe(true);
    const rawRates = Array.isArray(rawAll["hitRates"])
      ? (rawAll["hitRates"] as Record<string, unknown>[])
      : [];
    expect(
      rawRates.some(
        (r) =>
          typeof r["table"] === "string" && r["table"].startsWith("docs_fts_"),
      ),
    ).toBe(true);

    for (const args of [
      { excludeSystemIndexes: true },
      { excludeSystem: true },
      { includeSystemIndexes: false },
      { includeSystem: false },
    ]) {
      const filtered = extractToolPayload(
        await client.callTool({
          name: "sqlite_index_hit_rate",
          arguments: args,
        }),
      );
      expect(filtered["success"]).toBe(true);
      const rates = Array.isArray(filtered["hitRates"])
        ? (filtered["hitRates"] as Record<string, unknown>[])
        : [];
      const indexNames = rates.map((r) => r["index"]);
      const tableNames = rates.map((r) => r["table"]);

      expect(indexNames).toContain("idx_sales_price");
      expect(indexNames).toContain("idx_audit_fts_msg");
      expect(tableNames).toContain("wor_metrics");
      expect(
        rates.some(
          (r) =>
            r["index"] === null ||
            (typeof r["index"] === "string" &&
              r["index"].startsWith("sqlite_autoindex_")) ||
            (typeof r["table"] === "string" &&
              r["table"].startsWith("docs_fts_")),
        ),
      ).toBe(false);
    }
  });

  it("should accept table aliases over MCP tools/call and reject missing or unknown properties on both tools", async () => {
    for (const args of [
      { tableName: "sales", column: "price" },
      { tbl: "sales", col: "price" },
      { name: "sales", columnName: "price" },
      { table: null, tableName: "sales", column: "price" },
      { column: "sales.price" },
      { columns: ["sales.price", "sales.quantity"] },
    ]) {
      const callRes = await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: args,
      });
      expect(callRes.isError).not.toBe(true);
      const payload = extractToolPayload(callRes);
      expect(payload["success"]).toBe(true);
      expect(Number(payload["totalAnomalies"])).toBeGreaterThanOrEqual(1);
    }

    for (const badArgs of [{}, { table: null }]) {
      const emptyCall = await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: badArgs,
      });
      const payload = extractToolPayload(emptyCall);
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");
    }

    const directNull = (await directTools.get("sqlite_detect_query_anomalies")?.({
      table: null,
    })) as { success: boolean; code?: string };
    expect(directNull.success).toBe(false);
    expect(directNull.code).toBe("VALIDATION_ERROR");

    for (const [toolName, args] of [
      ["sqlite_index_hit_rate", { table: "sales", unexpectedKey: true }],
      [
        "sqlite_detect_query_anomalies",
        { table: "sales", unexpectedKey: true },
      ],
    ] as const) {
      const mcpUnknown = await client.callTool({
        name: toolName,
        arguments: args,
      });
      expect(mcpUnknown.isError).toBe(true);
      expect(extractErrorText(mcpUnknown)).toContain("unexpectedKey");

      const directUnknown = (await directTools.get(toolName)?.(args)) as {
        success: boolean;
        code?: string;
      };
      expect(directUnknown.success).toBe(false);
      expect(directUnknown.code).toBe("VALIDATION_ERROR");
    }
  });

  it("should support <, >, <=, >=, and <> comparison operators in conditions and whereClause over MCP", async () => {
    const condRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: {
          table: "sales",
          column: "price",
          threshold: 1.5,
          conditions: [
            { column: "id", operator: ">=", value: 1 },
            { column: "id", operator: "<=", value: 10 },
            { column: "quantity", operator: "<>", value: 0 },
            { column: "price", operator: ">", value: 0 },
          ],
        },
      }),
    );
    expect(condRes["success"]).toBe(true);
    expect(condRes["totalAnomalies"]).toBe(1);

    const whereRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: {
          table: "sales",
          column: "price",
          threshold: 2.0,
          whereClause: "price < 100 AND id > 0",
        },
      }),
    );
    expect(whereRes["success"]).toBe(true);
    expect(whereRes["totalAnomalies"]).toBe(0);
  });

  it("should exclude FTS5 text columns and pure-text VIEW expression columns while preserving numeric UNINDEXED FTS5 and empty dynamic tables", async () => {
    const ftsAuto = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "docs_fts" },
      }),
    );
    expect(ftsAuto["success"]).toBe(true);
    expect(ftsAuto["totalColumnsAnalyzed"]).toBe(0);
    expect(ftsAuto["summary"]).toBe("No numeric columns found to analyze.");

    const ftsExplicit = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "docs_fts", column: "title" },
      }),
    );
    expect(ftsExplicit["success"]).toBe(false);
    expect(ftsExplicit["code"]).toBe("VALIDATION_ERROR");

    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts_num USING fts5(title, score UNINDEXED)",
    );
    for (let i = 1; i <= 10; i++) {
      await adapter.executeWriteQuery(
        `INSERT INTO docs_fts_num (title, score) VALUES ('doc_${String(i)}', 10)`,
      );
    }
    await adapter.executeWriteQuery(
      "INSERT INTO docs_fts_num (title, score) VALUES ('outlier_doc', 500)",
    );

    const ftsUnindexedAuto = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "docs_fts_num" },
      }),
    );
    expect(ftsUnindexedAuto["success"]).toBe(true);
    expect(ftsUnindexedAuto["totalColumnsAnalyzed"]).toBe(1);
    expect(ftsUnindexedAuto["totalAnomalies"]).toBe(1);

    await adapter.executeWriteQuery(
      "CREATE VIEW v_sales_expr AS SELECT id, UPPER(product) AS upper_prod, price * 2 AS double_price FROM sales",
    );
    const viewAuto = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "v_sales_expr" },
      }),
    );
    expect(viewAuto["success"]).toBe(true);
    expect(viewAuto["totalColumnsAnalyzed"]).toBe(2);
    expect(viewAuto["totalAnomalies"]).toBe(1);

    const viewWildcard = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "v_sales_expr", column: "*" },
      }),
    );
    expect(viewWildcard["success"]).toBe(true);
    expect(viewWildcard["totalColumnsAnalyzed"]).toBe(2);

    await adapter.executeWriteQuery("CREATE TABLE dyn_empty (val)");
    const dynAuto = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { table: "dyn_empty" },
      }),
    );
    expect(dynAuto["success"]).toBe(true);
    expect(dynAuto["totalColumnsAnalyzed"]).toBe(1);
    expect(dynAuto["totalAnomalies"]).toBe(0);
  });

  it("should gate Code Mode positional, argument-swapping, and container heuristics behind isCodeMode: true", async () => {
    // Direct MCP rejects schema-in-table and swapped (schema, table) on sqlite_index_hit_rate
    const directHitTableMain = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_hit_rate",
        arguments: { table: "main" },
      }),
    );
    expect(directHitTableMain["success"]).toBe(false);
    expect(directHitTableMain["code"]).toBe("TABLE_NOT_FOUND");

    const directHitSwapped = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_hit_rate",
        arguments: { schema: "sales", table: "main" },
      }),
    );
    expect(directHitSwapped["success"]).toBe(false);
    expect(directHitSwapped["code"]).toBe("DATABASE_NOT_FOUND");

    const directHitBoolArr = await client.callTool({
      name: "sqlite_index_hit_rate",
      arguments: { excludeSystemIndexes: [true] as unknown as boolean },
    });
    expect(directHitBoolArr.isError).toBe(true);

    // Direct MCP rejects Code Mode heuristics on sqlite_detect_query_anomalies
    for (const [args, expectedCode] of [
      [{ table: "sales.price" }, "TABLE_NOT_FOUND"],
      [{ schema: "main", table: "sales.price" }, "TABLE_NOT_FOUND"],
      [{ schema: "sales", table: "main" }, "DATABASE_NOT_FOUND"],
      [{ table: "main", column: "sales" }, "TABLE_NOT_FOUND"],
      [{ table: "sales", column: "main" }, "COLUMN_NOT_FOUND"],
      [{ table: "sales", column: "price, quantity" }, "COLUMN_NOT_FOUND"],
      [{ table: "sales", column: '["price"]' }, "COLUMN_NOT_FOUND"],
    ] as const) {
      const res = extractToolPayload(
        await client.callTool({
          name: "sqlite_detect_query_anomalies",
          arguments: args,
        }),
      );
      expect(res["success"], JSON.stringify(args)).toBe(false);
      expect(res["code"], JSON.stringify(args)).toBe(expectedCode);
    }

    const directColsNoTable = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_query_anomalies",
        arguments: { columns: ["sales", "price"] },
      }),
    );
    expect(directColsNoTable["success"]).toBe(false);
    expect(directColsNoTable["code"]).toBe("VALIDATION_ERROR");

    const directThresholdArr = await client.callTool({
      name: "sqlite_detect_query_anomalies",
      arguments: { table: "sales", threshold: [1.5] as unknown as number },
    });
    expect(directThresholdArr.isError).toBe(true);

    // Direct & Code Mode handlers reject dirty inputs/containers/cycles without Symbol leaks
    const symKeyObj: Record<string | symbol, unknown> = {
      table: "sales",
      [Symbol("extra")]: 1,
    };
    const symValObj = { table: "sales", schema: Symbol("s") };
    const enumProtoObj = JSON.parse(
      '{"table":"sales","__proto__":{"polluted":true}}',
    ) as unknown;
    const nonEnumProtoObj: Record<string, unknown> = { table: "sales" };
    Object.defineProperty(nonEnumProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
    });
    const ctorObj = { table: "sales", constructor: { evil: true } };
    const protoKeyObj = { table: "sales", prototype: { evil: true } };
    const nonPlainProto = Object.assign(Object.create({ inherited: 1 }), {
      table: "sales",
    });
    const dirtyArr = Object.assign(["sales"], { extra: 1 });
    const sparseArr: unknown[] = [];
    sparseArr[1] = "sales";
    const dirtySet = Object.assign(new Set(["sales"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "sales"]]), { extra: 1 });
    const fakeTagMap = Object.create(
      Object.defineProperty({}, Symbol.toStringTag, { value: "Map" }),
    ) as unknown;
    const cyclicObj: Record<string, unknown> = { table: "sales" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);
    const nonStringKeyMap = new Map<unknown, unknown>([[123, "sales"]]);
    const protoKeyMap = new Map<unknown, unknown>([["__proto__", "sales"]]);

    const commonDirtyInputs: unknown[] = [
      42,
      true,
      Symbol("x"),
      () => {},
      1n,
      NaN,
      new Date(),
      /abc/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new WeakMap(),
      nonPlainProto,
      symKeyObj,
      symValObj,
      enumProtoObj,
      nonEnumProtoObj,
      ctorObj,
      protoKeyObj,
      dirtyArr,
      sparseArr,
      dirtySet,
      dirtyMap,
      fakeTagMap,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
    ];

    for (const toolName of [
      "sqlite_index_hit_rate",
      "sqlite_detect_query_anomalies",
    ] as const) {
      for (const badInput of [
        null,
        ["sales"],
        new Set(["sales"]),
        new Map([["table", "sales"]]),
        ...commonDirtyInputs,
      ]) {
        const res = (await directTools.get(toolName)?.(badInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const badCmInput of [
        ...commonDirtyInputs,
        nonStringKeyMap,
        protoKeyMap,
      ]) {
        const res = (await codeModeTools.get(toolName)?.(badCmInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Object.create(null) plain containers succeed in Direct MCP
    const nullProtoHitRate = (await directTools.get("sqlite_index_hit_rate")?.(
      Object.assign(Object.create(null) as Record<string, unknown>, {
        table: "sales",
      }),
    )) as { success: boolean };
    expect(nullProtoHitRate.success).toBe(true);
    const nullProtoAnom = (await directTools.get(
      "sqlite_detect_query_anomalies",
    )?.(
      Object.assign(Object.create(null) as Record<string, unknown>, {
        table: "sales",
        column: "price",
      }),
    )) as { success: boolean };
    expect(nullProtoAnom.success).toBe(true);

    // Condition slot hygiene & JSON __proto__ guards in both modes
    for (const badCondPayload of [
      { table: "sales", column: "price", conditions: new Set(["id > 0"]) },
      { table: "sales", column: "price", conditions: new Map([["id", 1]]) },
      {
        table: "sales",
        column: "price",
        conditions: Object.assign([], { extra: 1 }),
      },
      {
        table: "sales",
        column: "price",
        whereClause: '{"__proto__":{"polluted":true}}',
      },
    ]) {
      const res = (await directTools.get("sqlite_detect_query_anomalies")?.(
        badCondPayload,
      )) as { success: boolean; code?: string; error?: string };
      expect(res.success).toBe(false);
      expect(res.error ?? "").not.toMatch(/received symbol/i);
    }
    const cmJsonProto = (await codeModeTools.get(
      "sqlite_detect_query_anomalies",
    )?.({
      table: "sales",
      column: "price",
      conditions: '[{"__proto__":{"polluted":true}}]',
    })) as { success: boolean; code?: string; error?: string };
    expect(cmJsonProto.success).toBe(false);
    expect(cmJsonProto.code).toBe("VALIDATION_ERROR");
    expect(cmJsonProto.error ?? "").not.toMatch(/received symbol/i);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Performance Tools Part 2 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE items (id INTEGER PRIMARY KEY, price REAL, qty INTEGER)",
        );
        await adapter.executeWriteQuery(
          "CREATE INDEX idx_items_price ON items(price)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO items VALUES (1,10,5),(2,10,5),(3,10,5),(4,10,5),(5,10,5),(6,10,5),(7,10,5),(8,10,5),(9,10,5),(10,500,100)",
        );
        await adapter.executeWriteQuery("ANALYZE");

        const server = new McpServer({
          name: `perf2-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        adapter.registerTools(server, {
          raw: "performance,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["performance"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });
        const client = new Client({ name: "parity-client", version: "1.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const hitDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_index_hit_rate",
              arguments: { table: "items", excludeSystemIndexes: true },
            }),
          );
          expect(hitDirect["success"]).toBe(true);
          expect(
            Array.isArray(hitDirect["hitRates"]) &&
              hitDirect["hitRates"].length === 1,
          ).toBe(true);

          const anomDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_detect_query_anomalies",
              arguments: { table: "items", column: "price", threshold: 1.5 },
            }),
          );
          expect(anomDirect["success"]).toBe(true);
          expect(anomDirect["totalAnomalies"]).toBe(1);

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const hitCm = (await api.performance["indexHitRate"]?.(
            "main",
            "items",
            true,
          )) as { success: boolean; hitRates: unknown[] };
          expect(hitCm.success).toBe(true);
          expect(hitCm.hitRates.length).toBe(1);

          const anomCm = (await api.performance["detectQueryAnomalies"]?.(
            "items.price",
            1.5,
          )) as { success: boolean; totalAnomalies: number };
          expect(anomCm.success).toBe(true);
          expect(anomCm.totalAnomalies).toBe(1);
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
