/**
 * Schema Part 7 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_generate_series` and `sqlite_create_view`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse + validation idempotency (aliases, boolean flags, `null` fallbacks, snake_case)
 * - Exact 64-bit safe-integer `BigInt` series arithmetic across `[MIN_SAFE_INTEGER, MAX_SAFE_INTEGER]`
 * - Angle-bracket (`<` / `>`) `SELECT` / `WITH` CTE / `JOIN` + `GROUP BY` views over MCP
 * - Unattached schema precedence (`ghost_db.views_geometry_columns` -> `DATABASE_NOT_FOUND`)
 * - SpatiaLite & `sqlite_` system view guards, `TEMP` vs `main` cross-schema rules, eager resolution
 * - Structured `VALIDATION_ERROR` on empty `{}` args, unknown keys, and non-plain objects
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CreateViewSchema,
  CreateViewValidationSchema,
  CreateViewCodeModeValidationSchema,
  GenerateSeriesSchema,
  GenerateSeriesValidationSchema,
  GenerateSeriesCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/schema.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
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
  if (!path.endsWith(".properties")) {
    expect("default" in node, `Unexpected "default" property at ${path}`).toBe(
      false,
    );
  }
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

describe("Schema Tools Part 7 (Generate Series & Create View MCP Contract)", () => {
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
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY,
        username TEXT NOT NULL,
        tier TEXT NOT NULL,
        spend REAL NOT NULL
      ) STRICT
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE customer_orders (
        id INTEGER PRIMARY KEY,
        customer_id INTEGER NOT NULL REFERENCES customers(id),
        qty INTEGER NOT NULL,
        total REAL NOT NULL,
        status TEXT NOT NULL
      ) STRICT
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO customers (id, username, tier, spend) VALUES
      (1, 'ada', 'gold', 420.5),
      (2, 'grace', 'silver', 85.0),
      (3, 'linus', 'gold', 910.0)
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO customer_orders (id, customer_id, qty, total, status) VALUES
      (10, 1, 3, 150.5, 'shipped'),
      (11, 1, 5, 270.0, 'completed'),
      (12, 2, 1, 85.0, 'pending'),
      (13, 3, 10, 910.0, 'completed')
    `);

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-schema-part7", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "core,schema,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["core", "schema"]),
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
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
    clearToolScopes();
  });

  it("should expose full MCP JSON Schema properties, descriptions, and additionalProperties: false", async () => {
    expect(GenerateSeriesSchema._zod.def.type).toBe("object");
    expect(CreateViewSchema._zod.def.type).toBe("object");

    const seriesJson = z.toJSONSchema(GenerateSeriesSchema, { io: "input" });
    expect(seriesJson.type).toBe("object");
    expect(seriesJson.additionalProperties).toBe(false);
    expect(seriesJson.required).toBeUndefined();

    const expectedSeriesProps = [
      "by",
      "count",
      "end",
      "from",
      "increment",
      "limit",
      "max",
      "maxResults",
      "maxRows",
      "start",
      "step",
      "stepSize",
      "stop",
      "to",
    ];
    expect(
      seriesJson.properties !== undefined
        ? Object.keys(seriesJson.properties).sort()
        : [],
    ).toEqual(expectedSeriesProps);
    if (isRecord(seriesJson.properties)) {
      for (const propVal of Object.values(seriesJson.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const viewJson = z.toJSONSchema(CreateViewSchema, { io: "input" });
    expect(viewJson.type).toBe("object");
    expect(viewJson.additionalProperties).toBe(false);
    expect(viewJson.required).toBeUndefined();

    const expectedViewProps = [
      "alias",
      "database",
      "db",
      "ifNotExists",
      "name",
      "orReplace",
      "query",
      "replace",
      "schema",
      "select",
      "selectQuery",
      "sql",
      "table",
      "tableName",
      "tbl",
      "temp",
      "temporary",
      "view",
      "viewName",
    ];
    expect(
      viewJson.properties !== undefined
        ? Object.keys(viewJson.properties).sort()
        : [],
    ).toEqual(expectedViewProps);
    if (isRecord(viewJson.properties)) {
      for (const propVal of Object.values(viewJson.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const listResult = await client.listTools();
    const seriesTool = listResult.tools.find(
      (t) => t.name === "sqlite_generate_series",
    );
    const viewTool = listResult.tools.find(
      (t) => t.name === "sqlite_create_view",
    );
    assertNoDefaultOrNullSchema(seriesTool?.inputSchema);
    expect(seriesTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      seriesTool?.inputSchema.properties !== undefined
        ? Object.keys(seriesTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedSeriesProps);
    assertNoDefaultOrNullSchema(viewTool?.inputSchema);
    expect(viewTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      viewTool?.inputSchema.properties !== undefined
        ? Object.keys(viewTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedViewProps);
  });

  it("should preserve alias resolution and defaults across pre-parse + validation schemas without clobbering", () => {
    const seriesPre = GenerateSeriesSchema.parse({
      from: 2,
      end: 10,
      by: 3,
      maxRows: 2,
      start: null,
      stop: null,
      step: null,
      limit: null,
    });
    expect(seriesPre.stop).toBeUndefined();
    expect(seriesPre.step).toBeUndefined();
    expect(seriesPre.limit).toBeUndefined();
    expect(GenerateSeriesValidationSchema.parse(seriesPre)).toMatchObject({
      start: 2,
      stop: 10,
      step: 3,
      limit: 2,
    });

    // Direct registration & validation schemas reject snake_case aliases, string numbers, BigInts, and string booleans
    expect(
      GenerateSeriesSchema.safeParse({ start: "2", stop: 5 }).success,
    ).toBe(false);
    expect(
      GenerateSeriesValidationSchema.safeParse({
        start: 1,
        step_size: 4,
        max_results: 3,
      }).success,
    ).toBe(false);
    expect(
      GenerateSeriesValidationSchema.safeParse({
        start: 1n,
        stop: 5n,
      }).success,
    ).toBe(false);

    // Code Mode validation schema preserves snake_case aliases, BigInt, and quoted numeric strings
    expect(
      GenerateSeriesCodeModeValidationSchema.parse({
        start: 1,
        step_size: 4,
        max_results: 3,
      }),
    ).toMatchObject({ start: 1, stop: 4294967295, step: 4, limit: 3 });

    const viewPre = CreateViewSchema.parse({
      tbl: "v_aliased",
      sql: "SELECT 1 AS ok",
      orReplace: true,
      temp: true,
      database: "temp",
      viewName: null,
      selectQuery: null,
      replace: null,
      temporary: null,
      ifNotExists: null,
      schema: null,
    });
    expect(viewPre.replace).toBeUndefined();
    expect(viewPre.temporary).toBeUndefined();
    expect(CreateViewValidationSchema.parse(viewPre)).toMatchObject({
      viewName: "v_aliased",
      selectQuery: "SELECT 1 AS ok",
      replace: true,
      temporary: true,
      ifNotExists: false,
      schema: "temp",
    });

    expect(
      CreateViewSchema.safeParse({
        viewName: "v_str_bool",
        selectQuery: "SELECT 1",
        replace: "yes",
      }).success,
    ).toBe(false);
    expect(
      CreateViewValidationSchema.safeParse({
        view_name: "v_snake",
        select_query: "SELECT 1",
        or_replace: true,
        if_not_exists: false,
      }).success,
    ).toBe(false);

    expect(
      CreateViewCodeModeValidationSchema.parse({
        view_name: "v_snake",
        select_query: "SELECT 1",
        or_replace: "yes",
        if_not_exists: "off",
      }),
    ).toMatchObject({
      viewName: "v_snake",
      selectQuery: "SELECT 1",
      replace: true,
      ifNotExists: false,
    });
  });

  it("should execute sqlite_generate_series across positive/negative steps, limits, floats, and exact 64-bit safe integer bounds over MCP", async () => {
    expect(
      await callMcp("sqlite_generate_series", { start: 1, stop: 5 }),
    ).toMatchObject({ success: true, count: 5, values: [1, 2, 3, 4, 5] });

    expect(
      await callMcp("sqlite_generate_series", { from: 10, to: 2, by: -2 }),
    ).toMatchObject({ success: true, count: 5, values: [10, 8, 6, 4, 2] });

    expect(
      await callMcp("sqlite_generate_series", { start: 7, stop: 7 }),
    ).toMatchObject({ success: true, count: 1, values: [7] });

    expect(
      await callMcp("sqlite_generate_series", { start: 10, stop: 1, step: 1 }),
    ).toMatchObject({ success: true, count: 0, values: [] });

    expect(
      await callMcp("sqlite_generate_series", { start: -8, stop: 2, step: 3 }),
    ).toMatchObject({ success: true, count: 4, values: [-8, -5, -2, 1] });

    const defaultCap = await callMcp("sqlite_generate_series", { start: 1 });
    expect(defaultCap["success"]).toBe(true);
    expect(defaultCap["count"]).toBe(100);

    const maxCap = await callMcp("sqlite_generate_series", {
      start: 1,
      stop: 5000,
      maxRows: 1000,
    });
    expect(maxCap["success"]).toBe(true);
    expect(maxCap["count"]).toBe(1000);

    // Exact 53-bit safe integer span where float64 stepIndex * step > MAX_SAFE_INTEGER would round off by 1
    expect(
      await callMcp("sqlite_generate_series", {
        start: Number.MIN_SAFE_INTEGER,
        stop: Number.MAX_SAFE_INTEGER,
        step: 3602879701896395,
      }),
    ).toMatchObject({
      success: true,
      count: 6,
      values: [
        -9007199254740991, -5404319552844596, -1801439850948201,
        1801439850948194, 5404319552844589, 9007199254740984,
      ],
    });

    // Fractional steps remain supported while non-integer limit and zero/overflow bounds fail
    expect(
      await callMcp("sqlite_generate_series", {
        start: 1.5,
        stop: 3.0,
        step: 0.5,
      }),
    ).toMatchObject({ success: true, count: 4, values: [1.5, 2, 2.5, 3] });

    for (const badSeries of [
      { start: 1, stop: 10, step: 0 },
      { start: 1, stop: 10, limit: 2.5 },
      { start: 1, stop: 2000, limit: 1001 },
      { start: 9007199254740992, stop: 9007199254740995 },
    ]) {
      expect(
        (await callMcp("sqlite_generate_series", badSeries))["code"],
      ).toBe("VALIDATION_ERROR");
    }
  });

  it("should create views with < and > operators, CTEs, JOINs, aliases, dotted names, and enforce cross-schema/system/collision guards over MCP", async () => {
    // 1. Standard SELECT + CTE + JOIN + GROUP BY with < and > operators
    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: "v_high_value_orders",
          selectQuery: `
            WITH eligible AS (
              SELECT id, customer_id, qty, total, status
              FROM customer_orders
              WHERE qty > 1 AND total < 1000.0 AND status != 'cancelled'
            )
            SELECT c.username, c.tier, COUNT(e.id) AS order_cnt, SUM(e.total) AS sum_total
            FROM customers c
            JOIN eligible e ON e.customer_id = c.id
            GROUP BY c.id, c.username, c.tier
            HAVING SUM(e.total) >= 200.0
          `,
        })
      )["success"],
    ).toBe(true);

    const rows = await adapter.executeReadQuery(
      "SELECT username, order_cnt, sum_total FROM v_high_value_orders ORDER BY sum_total DESC",
    );
    expect(rows.rows).toEqual([
      { username: "linus", order_cnt: 1, sum_total: 910 },
      { username: "ada", order_cnt: 2, sum_total: 420.5 },
    ]);

    // 2. Idempotent ifNotExists: true vs collision ifNotExists: false vs orReplace: true
    const idem = await callMcp("sqlite_create_view", {
      viewName: "v_high_value_orders",
      selectQuery: "SELECT 1 AS ignored",
      ifNotExists: true,
    });
    expect(idem["success"]).toBe(true);
    expect(String(idem["message"])).toContain("already exists");

    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: "v_high_value_orders",
          selectQuery: "SELECT 1 AS ignored",
          ifNotExists: false,
        })
      )["code"],
    ).toBe("VIEW_ALREADY_EXISTS");

    expect(
      (
        await callMcp("sqlite_create_view", {
          view: "v_high_value_orders",
          sql: "SELECT id, username FROM customers WHERE spend > 500",
          orReplace: true,
        })
      )["success"],
    ).toBe(true);

    // 3. Literal dotted view name and TEMP view + cross-schema rules
    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: '"dot.customer_summary"',
          selectQuery: "SELECT id, username FROM customers WHERE id < 3",
        })
      )["success"],
    ).toBe(true);

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_thresholds (min_spend REAL NOT NULL)",
    );
    expect(
      (
        await callMcp("sqlite_create_view", {
          name: "v_temp_cross_ok",
          query:
            "SELECT c.username FROM customers c JOIN temp_thresholds t ON c.spend > t.min_spend",
          temp: true,
        })
      )["success"],
    ).toBe(true);

    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: "v_main_bad_unqual_temp",
          selectQuery: "SELECT min_spend FROM temp_thresholds",
        })
      )["code"],
    ).toBe("INVALID_VIEW_DEFINITION");

    const explicitCross = await callMcp("sqlite_create_view", {
      viewName: "v_main_bad_qual_temp",
      selectQuery: "SELECT min_spend FROM temp.temp_thresholds",
    });
    expect(explicitCross["code"]).toBe("SCHEMA_MISMATCH");
    expect(String(explicitCross["suggestion"])).toContain("Views");

    // 4. Table collision, missing table/column eager rollback, non-SELECT / stacked SQL
    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: "customers",
          selectQuery: "SELECT 1 AS a",
        })
      )["code"],
    ).toBe("TABLE_ALREADY_EXISTS");

    expect(
      (
        await callMcp("sqlite_create_view", {
          viewName: "v_high_value_orders",
          selectQuery: "SELECT missing_col FROM customers",
          replace: true,
        })
      )["code"],
    ).toBe("INVALID_VIEW_DEFINITION");
    // Replaced view was restored intact on eager validation failure
    const stillValid = await adapter.executeReadQuery(
      "SELECT username FROM v_high_value_orders",
    );
    expect(stillValid.rows).toEqual([{ username: "linus" }]);

    for (const badSql of [
      "DELETE FROM customers WHERE id = 1",
      "PRAGMA table_info(customers)",
      "SELECT 1 AS a; DROP TABLE customers",
    ]) {
      expect(
        (
          await callMcp("sqlite_create_view", {
            viewName: "v_rejected_sql",
            selectQuery: badSql,
          })
        )["success"],
      ).toBe(false);
    }

    // 5. Unattached schema precedence BEFORE system view protection
    for (const ghostView of [
      "ghost_db.views_geometry_columns",
      "ghost_db.sqlite_internal_v",
      "ghost_db.regular_view",
    ]) {
      expect(
        (
          await callMcp("sqlite_create_view", {
            viewName: ghostView,
            selectQuery: "SELECT 1 AS a",
          })
        )["code"],
      ).toBe("DATABASE_NOT_FOUND");
    }

    for (const sysView of [
      "sqlite_reserved_view",
      "views_geometry_columns",
      "v_spatial_demo",
      '"main . v_spatial_demo"',
    ]) {
      expect(
        (
          await callMcp("sqlite_create_view", {
            viewName: sysView,
            selectQuery: "SELECT 1 AS a",
          })
        )["code"],
      ).toBe("SYSTEM_VIEW_PROTECTED");
    }
  });

  it("should return structured VALIDATION_ERROR on empty args, unknown keys, and non-plain objects", async () => {
    for (const toolName of ["sqlite_generate_series", "sqlite_create_view"]) {
      const emptyRes = await client.callTool({
        name: toolName,
        arguments: {},
      });
      expect(emptyRes.isError).not.toBe(true);
      expect(extractToolPayload(emptyRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const extraRes = await client.callTool({
        name: toolName,
        arguments: {
          start: 1,
          viewName: "v_extra",
          selectQuery: "SELECT 1",
          unexpectedExtraKey: true,
        },
      });
      expect(extractToolPayload(extraRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const directFn = directTools.get(toolName);
      expect(directFn).toBeDefined();
      for (const nonPlain of [
        undefined,
        null,
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(4),
        [new Date()],
        new Error("boom"),
        new URL("https://example.com"),
      ]) {
        const res = await directFn?.(nonPlain);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true on generate_series and create_view", async () => {
    // 1. Direct MCP does NOT swap { viewName, schema }
    const directSwappedMain = await callMcp("sqlite_create_view", {
      viewName: "main",
      schema: "v_no_direct_swap",
      selectQuery: "SELECT 1 AS ok",
    });
    expect(directSwappedMain).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });
    expect(String(directSwappedMain["error"])).toContain("v_no_direct_swap");

    const directSwappedTbl = await callMcp("sqlite_create_view", {
      viewName: "v_no_direct_swap_tbl",
      schema: "customers",
      selectQuery: "SELECT 1 AS ok",
    });
    expect(directSwappedTbl).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });
    expect(String(directSwappedTbl["error"])).toContain("customers");

    // 2. Direct MCP rejects string numbers, BigInt, snake_case, string booleans, and container inputs
    for (const badDirectSeries of [
      { start: "1", stop: "5" },
      { start: 1, stop: 5, step: "2" },
      { start: 1, stop: 5, limit: "3" },
      { start: 1, step_size: 2, max_results: 3 },
      { start: [1], stop: 5 },
    ]) {
      const res = await callMcp("sqlite_generate_series", badDirectSeries);
      expect(res["success"], JSON.stringify(badDirectSeries)).toBe(false);
      expect(res["code"], JSON.stringify(badDirectSeries)).toBe(
        "VALIDATION_ERROR",
      );
    }

    for (const badDirectView of [
      { view_name: "v_s1", select_query: "SELECT 1" },
      { viewName: "v_s2", selectQuery: "SELECT 1", or_replace: true },
      { viewName: "v_s3", selectQuery: "SELECT 1", if_not_exists: true },
      { viewName: "v_s4", selectQuery: "SELECT 1", replace: "yes" },
      { viewName: "v_s5", selectQuery: "SELECT 1", orReplace: '"true"' },
      { viewName: "v_s6", selectQuery: "SELECT 1", temporary: "on" },
      { viewName: "v_s7", selectQuery: "SELECT 1", ifNotExists: 1 },
      { viewName: ["temp", "v_s8"], selectQuery: "SELECT 1" },
    ]) {
      const res = await callMcp("sqlite_create_view", badDirectView);
      expect(res["success"], JSON.stringify(badDirectView)).toBe(false);
      expect(res["code"], JSON.stringify(badDirectView)).toBe(
        "VALIDATION_ERROR",
      );
    }

    // 3. Dirty containers, non-plain prototypes, Symbols, and own __proto__ fail in BOTH Direct MCP and Code Mode
    const dirtyArr = Object.assign([1, 5], { extra: 1 });
    const dirtySet = Object.assign(new Set([1, 5]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["start", 1]]), { extra: 1 });
    const symObj: Record<string | symbol, unknown> = {
      start: 1,
      viewName: "v_sym",
      selectQuery: "SELECT 1",
      [Symbol("k")]: 1,
    };
    const protoSeries = JSON.parse(
      '{"start":1,"stop":5,"__proto__":{"polluted":true}}',
    ) as unknown;
    const protoView = JSON.parse(
      '{"viewName":"v_p","selectQuery":"SELECT 1","__proto__":{"polluted":true}}',
    ) as unknown;

    const seriesDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_generate_series");
    const viewDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_view");

    for (const [toolName, def, dirtyList] of [
      [
        "sqlite_generate_series",
        seriesDef,
        [
          Object.create({ start: 1, stop: 5 }),
          dirtyArr,
          dirtySet,
          dirtyMap,
          symObj,
          protoSeries,
        ],
      ],
      [
        "sqlite_create_view",
        viewDef,
        [
          Object.create({ viewName: "v_o", selectQuery: "SELECT 1" }),
          dirtyArr,
          dirtySet,
          dirtyMap,
          symObj,
          protoView,
        ],
      ],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of dirtyList) {
        const directRes = (await directFn?.(dirtyInput)) as {
          success: boolean;
          code?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");

        const cmRes = (await def?.handler(dirtyInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
      }
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );

    // Direct MCP also rejects clean containers and BigInts
    const directSeriesTuple = (await directTools.get("sqlite_generate_series")?.(
      [1, 5],
    )) as { success: boolean; code?: string };
    expect(directSeriesTuple).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    const directSeriesBigInt = (await directTools.get(
      "sqlite_generate_series",
    )?.({ start: 1n, stop: 5n })) as { success: boolean; code?: string };
    expect(directSeriesBigInt).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
    const directViewSet = (await directTools.get("sqlite_create_view")?.({
      viewName: "v_direct_set",
      selectQuery: new Set(["SELECT 1"]),
    })) as { success: boolean; code?: string };
    expect(directViewSet).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    // 4. Code Mode retains positional tuples, Maps/Sets, BigInts, string coercions, snake_case, and swapped schema
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmSeries = (await api.schema["generateSeries"]?.(
      "2",
      "8",
      "3",
    )) as { success: boolean; values?: number[] };
    expect(cmSeries.success).toBe(true);
    expect(cmSeries.values).toEqual([2, 5, 8]);

    const cmSeriesMap = (await api.schema["generateSeries"]?.(
      new Map<string, unknown>([
        ["start", 1n],
        ["stop", 5n],
        ["step_size", 2n],
      ]),
    )) as { success: boolean; values?: number[] };
    expect(cmSeriesMap.success).toBe(true);
    expect(cmSeriesMap.values).toEqual([1, 3, 5]);

    const cmViewSwap = (await api.schema["createView"]?.({
      viewName: "temp",
      schema: "cm_swapped_view",
      select_query: "SELECT 42 AS answer",
      or_replace: "yes",
    })) as { success: boolean; sql?: string };
    expect(cmViewSwap.success).toBe(true);
    expect(cmViewSwap.sql).toContain('"temp"."cm_swapped_view"');
  });

  it("should reject blank canonical overrides, cyclic containers, forbidden own keys, and sentinel symbol leaks without regressions", async () => {
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["start"] = cyclicObj;
    cyclicObj["viewName"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("start", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = {
      start: 1,
      stop: 5,
      viewName: "v_ctor",
      selectQuery: "SELECT 1",
    };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = {
      start: 1,
      stop: 5,
      viewName: "v_proto",
      selectQuery: "SELECT 1",
    };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const enumCtor: Record<string, unknown> = {
      start: 1,
      stop: 5,
      viewName: "v_ector",
      selectQuery: "SELECT 1",
      constructor: "bad",
    };
    const enumProto: Record<string, unknown> = {
      start: 1,
      stop: 5,
      viewName: "v_eproto",
      selectQuery: "SELECT 1",
      prototype: "bad",
    };
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["start", 1];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield 1;
      },
    }) as unknown;

    const seriesDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_generate_series");
    const viewDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_view");

    for (const badInput of [
      null,
      undefined,
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ start: 1, stop: 5, viewName: "v_o", selectQuery: "SELECT 1" }),
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      { start: cyclicArr, viewName: cyclicArr, selectQuery: "SELECT 1" },
      { start: cyclicSet, viewName: "v_cs", selectQuery: cyclicSet },
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      enumCtor,
      enumProto,
      spoofedMap,
      spoofedSet,
      { start: Number.NaN, stop: 5, viewName: Number.NaN, selectQuery: "SELECT 1" },
      {
        start: Number.POSITIVE_INFINITY,
        stop: 5,
        viewName: "v_inf",
        selectQuery: Number.POSITIVE_INFINITY,
      },
      { start: { nested: Number.NaN }, viewName: { nested: Number.NaN } },
    ]) {
      for (const toolName of ["sqlite_generate_series", "sqlite_create_view"]) {
        const directRes = (await directTools.get(toolName)?.(badInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const schema of [
        GenerateSeriesValidationSchema,
        GenerateSeriesCodeModeValidationSchema,
        CreateViewValidationSchema,
        CreateViewCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      for (const def of [seriesDef, viewDef]) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Blank canonical overrides and conflicting blank aliases must fail Direct MCP validation
    const blankCreateViewOverrides: Record<string, unknown>[] = [
      { viewName: "", view: "v_blank_canon", selectQuery: "SELECT 1" },
      { viewName: "   ", view: "v_blank_canon", selectQuery: "SELECT 1" },
      { viewName: '""', view: "v_blank_canon", selectQuery: "SELECT 1" },
      { viewName: "v_ok", schema: "", db: "main", selectQuery: "SELECT 1" },
      { viewName: "v_ok", schema: "   ", db: "main", selectQuery: "SELECT 1" },
      { viewName: "v_ok", schema: '""', db: "main", selectQuery: "SELECT 1" },
      { viewName: "v_ok", db: "", database: "main", selectQuery: "SELECT 1" },
      { viewName: "v_ok", alias: "", db: "main", selectQuery: "SELECT 1" },
      { viewName: "v_ok", selectQuery: "", sql: "SELECT 1" },
      { viewName: "v_ok", selectQuery: "   ", query: "SELECT 1" },
      { viewName: "v_ok", selectQuery: "SELECT 1", view: '""' },
    ];
    for (const blankArgs of blankCreateViewOverrides) {
      const mcpRes = await callMcp("sqlite_create_view", blankArgs);
      expect(mcpRes["success"], `create_view ${JSON.stringify(blankArgs)}`).toBe(
        false,
      );
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      expect(CreateViewValidationSchema.safeParse(blankArgs).success).toBe(
        false,
      );
    }

    // Populated canonical fields still prune whitespace-only aliases cleanly
    const validBlankAlias = await callMcp("sqlite_create_view", {
      viewName: "v_populated_canon_ok",
      view: "",
      schema: "main",
      db: "   ",
      selectQuery: "SELECT 1 AS ok",
      sql: "  ",
    });
    expect(validBlankAlias["success"]).toBe(true);

    // Direct MCP normalizes -0 on generate_series and rejects step: -0
    expect(
      await callMcp("sqlite_generate_series", { start: -0, stop: -0 }),
    ).toMatchObject({ success: true, count: 1, values: [0] });
    expect(
      (
        await callMcp("sqlite_generate_series", {
          start: 1,
          stop: 5,
          step: -0,
        })
      )["code"],
    ).toBe("VALIDATION_ERROR");
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 7 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_p7_orders (id INTEGER PRIMARY KEY, tier TEXT NOT NULL, amount REAL NOT NULL) STRICT",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p7_orders (id, tier, amount) VALUES (1, 'gold', 150.0), (2, 'silver', 40.0), (3, 'gold', 220.0)",
        );

        const server = new McpServer({
          name: `schema7-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        adapter.registerTools(server, {
          raw: "schema,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["schema"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });
        const client = new Client({ name: "parity-client", version: "1.0.0" });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const seriesDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_generate_series",
              arguments: { start: 10, stop: 2, step: -4 },
            }),
          );
          expect(seriesDirect).toMatchObject({
            success: true,
            count: 3,
            values: [10, 6, 2],
          });

          const viewDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_create_view",
              arguments: {
                viewName: "v_parity_gold",
                selectQuery:
                  "SELECT id, amount FROM parity_p7_orders WHERE tier = 'gold' AND amount > 100",
              },
            }),
          );
          expect(viewDirect["success"]).toBe(true);

          const badDirectSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_create_view",
              arguments: {
                viewName: "main",
                schema: "v_parity_no_swap",
                selectQuery: "SELECT 1 AS a",
              },
            }),
          );
          expect(badDirectSwap).toMatchObject({
            success: false,
            code: "DATABASE_NOT_FOUND",
          });

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const seriesCm = (await api.schema["generateSeries"]?.(
            10,
            2,
            -4,
          )) as { success: boolean; count?: number; values?: number[] };
          expect(seriesCm).toMatchObject({
            success: true,
            count: 3,
            values: [10, 6, 2],
          });

          const viewCm = (await api.schema["createView"]?.(
            "temp",
            "v_parity_cm_temp",
            "SELECT id FROM parity_p7_orders WHERE amount < 100",
            true,
          )) as { success: boolean; sql?: string };
          expect(viewCm.success).toBe(true);
          expect(viewCm.sql).toContain('"temp"."v_parity_cm_temp"');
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
