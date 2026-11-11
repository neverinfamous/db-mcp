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
  GenerateSeriesSchema,
  GenerateSeriesValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/schema.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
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
    expect(seriesTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      seriesTool?.inputSchema.properties !== undefined
        ? Object.keys(seriesTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedSeriesProps);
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

    expect(
      GenerateSeriesValidationSchema.parse({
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
      CreateViewValidationSchema.parse({
        view_name: "v_snake",
        select_query: "SELECT 1",
        or_replace: true,
        if_not_exists: false,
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
        new Date(),
        /regex/,
        new Uint8Array([1, 2, 3]),
        new ArrayBuffer(4),
        [new Date()],
      ]) {
        const res = await directFn?.(nonPlain);
        expect(isRecord(res) && res["success"]).toBe(false);
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });
});
