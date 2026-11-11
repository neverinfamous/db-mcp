/**
 * Schema Part 8 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_list_views` and `sqlite_drop_view`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse + validation idempotency (aliases, inverted boolean flags, `null` fallbacks, snake_case)
 * - `sqlite_list_views` SpatiaLite & `_mcp_` system view filtering, pattern/schema aliases, pagination, and `exactOptionalPropertyTypes` cleanliness
 * - `sqlite_drop_view` `DATABASE_NOT_FOUND` precedence before `SYSTEM_VIEW_PROTECTED`, `TABLE_ALREADY_EXISTS` collision rejection (even with `ifExists: true`), cross-schema `temp` table + `main` view resolution, and `brokenDependents` warnings
 * - Structured `VALIDATION_ERROR` on empty `{}` args (`sqlite_drop_view`), unknown keys, invalid bounds, and non-plain objects
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  DropViewSchema,
  DropViewValidationSchema,
  ListViewsSchema,
  ListViewsValidationSchema,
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

describe("Schema Tools Part 8 (List Views & Drop View MCP Contract)", () => {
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
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        customer TEXT NOT NULL,
        total REAL NOT NULL,
        status TEXT NOT NULL
      ) STRICT
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.table" (
        id INTEGER PRIMARY KEY,
        note TEXT NOT NULL
      ) STRICT
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO orders (id, customer, total, status) VALUES
      (1, 'ada', 125.0, 'completed'),
      (2, 'grace', 40.0, 'pending'),
      (3, 'linus', 510.0, 'completed')
    `);

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-schema-part8", version: "1.0.0" });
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
    expect(ListViewsSchema._zod.def.type).toBe("object");
    expect(DropViewSchema._zod.def.type).toBe("object");

    const listJson = z.toJSONSchema(ListViewsSchema, { io: "input" });
    expect(listJson.type).toBe("object");
    expect(listJson.additionalProperties).toBe(false);
    expect(listJson.required).toBeUndefined();

    const expectedListProps = [
      "alias",
      "database",
      "db",
      "excludeSystem",
      "excludeSystemTables",
      "excludeSystemViews",
      "filter",
      "includeSystem",
      "includeSystemTables",
      "includeSystemViews",
      "like",
      "limit",
      "name",
      "offset",
      "pattern",
      "query",
      "schema",
      "search",
      "table",
      "tableName",
      "tbl",
      "view",
      "viewName",
    ];
    expect(Object.keys(listJson.properties ?? {}).sort()).toEqual(
      expectedListProps,
    );

    const dropJson = z.toJSONSchema(DropViewSchema, { io: "input" });
    expect(dropJson.type).toBe("object");
    expect(dropJson.additionalProperties).toBe(false);
    expect(dropJson.required).toBeUndefined();

    const expectedDropProps = [
      "alias",
      "database",
      "db",
      "ifExists",
      "ignoreMissing",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
      "view",
      "viewName",
    ];
    expect(Object.keys(dropJson.properties ?? {}).sort()).toEqual(
      expectedDropProps,
    );

    for (const props of [listJson.properties, dropJson.properties]) {
      expect(isRecord(props)).toBe(true);
      if (isRecord(props)) {
        for (const [key, fieldSchema] of Object.entries(props)) {
          expect(
            isRecord(fieldSchema) &&
              typeof fieldSchema["description"] === "string" &&
              fieldSchema["description"].length > 0,
            `Property '${key}' is missing a description`,
          ).toBe(true);
        }
      }
    }

    const listed = await client.listTools();
    for (const [toolName, expectedProps] of [
      ["sqlite_list_views", expectedListProps],
      ["sqlite_drop_view", expectedDropProps],
    ] as const) {
      const toolDef = listed.tools.find((t) => t.name === toolName);
      expect(toolDef).toBeDefined();
      expect(toolDef?.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(toolDef?.inputSchema.properties ?? {}).sort()).toEqual(
        expectedProps,
      );
    }
  });

  it("should preserve aliases, inverted boolean flags, null fallbacks, and snake_case across pre-parse + validation", () => {
    const listPreParsed = ListViewsSchema.parse({
      filter: "v_order_%",
      database: "main",
      includeSystemViews: true,
      limit: null,
      offset: null,
    });
    const listValidated = ListViewsValidationSchema.parse(listPreParsed);
    expect(listValidated).toMatchObject({
      pattern: "v_order_%",
      schema: "main",
      excludeSystemViews: false,
      limit: 100,
      offset: 0,
    });

    expect(
      ListViewsValidationSchema.parse(
        ListViewsSchema.parse({
          includeSystem: true,
          tbl: "v_custom",
        }),
      ),
    ).toMatchObject({
      pattern: "v_custom",
      excludeSystemViews: false,
    });

    expect(
      ListViewsValidationSchema.parse({
        include_system_views: true,
        view_name: "v_snake",
      }),
    ).toMatchObject({
      pattern: "v_snake",
      excludeSystemViews: false,
    });

    const dropPreParsed = DropViewSchema.parse({
      viewName: null,
      name: "v_target",
      db: "temp",
      ifExists: null,
      ignoreMissing: true,
    });
    const dropValidated = DropViewValidationSchema.parse(dropPreParsed);
    expect(dropValidated).toMatchObject({
      viewName: "v_target",
      schema: "temp",
      ifExists: true,
    });

    expect(
      DropViewValidationSchema.parse({
        view_name: "v_snake_drop",
        ignore_missing: true,
      }),
    ).toMatchObject({
      viewName: "v_snake_drop",
      ifExists: true,
    });
  });

  it("should list views over MCP with SpatiaLite system view filtering, pattern/schema aliases, pagination, and clean own properties", async () => {
    await callMcp("sqlite_create_view", {
      viewName: "v_completed_orders",
      selectQuery:
        "SELECT id, customer, total FROM orders WHERE status = 'completed' AND total > 100",
    });
    await callMcp("sqlite_create_view", {
      viewName: "v_pending_orders",
      selectQuery: "SELECT id, customer FROM orders WHERE status = 'pending'",
    });
    await callMcp("sqlite_create_view", {
      viewName: "v_temp_orders",
      selectQuery: "SELECT id FROM orders WHERE id < 3",
      temporary: true,
    });
    await callMcp("sqlite_create_view", {
      viewName: '"dot.orders_view"',
      selectQuery: "SELECT id FROM orders",
    });

    for (const sysView of [
      "geom_cols_ref_sys",
      "spatial_ref_sys_all",
      "spatial_ref_sys_aux",
      "views_geometry_columns",
      "views_geometry_columns_statistics",
      "virts_geometry_columns_auth",
      "vector_layers_custom_meta",
      "v_spatial_custom",
      "_mcp_internal_view",
    ]) {
      await adapter.executeWriteQuery(`CREATE VIEW ${sysView} AS SELECT 1 AS x`);
    }

    // 1. Default excludeSystemViews: true hides all SpatiaLite + _mcp_ views
    const defaultList = await callMcp("sqlite_list_views", {});
    expect(defaultList["success"]).toBe(true);
    expect(defaultList["count"]).toBe(4);
    const defaultViews = defaultList["views"] as {
      name: string;
      sql: string | null;
    }[];
    expect(defaultViews.map((v) => v.name)).toEqual([
      '"dot.orders_view"',
      "v_completed_orders",
      "v_pending_orders",
      "temp.v_temp_orders",
    ]);
    for (const item of defaultViews) {
      for (const [, val] of Object.entries(item)) {
        expect(val).not.toBeUndefined();
      }
    }

    // 2. Inverted aliases includeSystemViews / includeSystem / excludeSystemViews: false
    for (const sysArgs of [
      { excludeSystemViews: false },
      { includeSystemViews: true },
      { includeSystem: true },
      { includeSystemTables: true },
    ]) {
      const allViews = await callMcp("sqlite_list_views", sysArgs);
      expect(allViews["success"]).toBe(true);
      expect(allViews["count"]).toBe(13);
    }

    // 3. Pattern aliases, pagination, and schema filtering
    const paged = await callMcp("sqlite_list_views", {
      filter: "%orders%",
      limit: 2,
      offset: 1,
    });
    expect(paged["success"]).toBe(true);
    expect(paged["count"]).toBe(4);
    expect((paged["views"] as { name: string }[]).map((v) => v.name)).toEqual([
      "v_completed_orders",
      "v_pending_orders",
    ]);

    const tempOnly = await callMcp("sqlite_list_views", { database: "temp" });
    expect(tempOnly["success"]).toBe(true);
    expect(tempOnly["count"]).toBe(1);
    expect((tempOnly["views"] as { name: string }[])[0]?.name).toBe(
      "temp.v_temp_orders",
    );

    const missingDb = await callMcp("sqlite_list_views", {
      schema: "ghost_db",
    });
    expect(missingDb["success"]).toBe(false);
    expect(missingDb["code"]).toBe("DATABASE_NOT_FOUND");
  });

  it("should enforce DATABASE_NOT_FOUND precedence, SYSTEM_VIEW_PROTECTED, TABLE_ALREADY_EXISTS, and brokenDependents in sqlite_drop_view", async () => {
    // 1. DATABASE_NOT_FOUND takes precedence over SYSTEM_VIEW_PROTECTED and ifExists: true
    for (const ghostTarget of [
      "ghost_db.views_geometry_columns",
      "ghost_db.geom_cols_ref_sys",
      "ghost_db.sqlite_internal_v",
      "ghost_db.missing_view",
    ]) {
      const ghostRes = await callMcp("sqlite_drop_view", {
        viewName: ghostTarget,
        ifExists: true,
      });
      expect(ghostRes["success"]).toBe(false);
      expect(ghostRes["code"]).toBe("DATABASE_NOT_FOUND");
    }

    // 2. SYSTEM_VIEW_PROTECTED even with ifExists: true and outer/schema quoting
    for (const sysTarget of [
      "geom_cols_ref_sys",
      '"geom_cols_ref_sys"',
      "main.geom_cols_ref_sys",
      '"main"."geom_cols_ref_sys"',
      "spatial_ref_sys_aux",
      "views_geometry_columns_statistics",
      "virts_geometry_columns_field_infos",
      "vector_layers_extra",
      "sqlite_master_v",
      '"main . v_spatial_demo"',
    ]) {
      const sysRes = await callMcp("sqlite_drop_view", {
        viewName: sysTarget,
        ifExists: true,
      });
      expect(sysRes["success"]).toBe(false);
      expect(sysRes["code"]).toBe("SYSTEM_VIEW_PROTECTED");
    }

    // 3. TABLE_ALREADY_EXISTS when targeting existing regular/dotted/schema-qualified tables (even with ifExists: true)
    for (const [tblTarget, ifExists] of [
      ["orders", false],
      ["orders", true],
      ["main.orders", true],
      ['"main"."orders"', true],
      ['"main.orders"', true],
      ['"dot.table"', false],
      ['"dot.table"', true],
      ["dot.table", false],
      ["dot.table", true],
    ] as const) {
      const tblRes = await callMcp("sqlite_drop_view", {
        viewName: tblTarget,
        ifExists,
      });
      expect(tblRes["success"]).toBe(false);
      expect(tblRes["code"]).toBe("TABLE_ALREADY_EXISTS");
      expect(String(tblRes["error"] ?? "")).toContain(
        "use DROP TABLE to delete table",
      );
      expect(String(tblRes["suggestion"] ?? "")).toContain("sqlite_drop_table");
    }

    // 4. Cross-schema temp table shadowing main view: unqualified dropView drops main view, then subsequent dropView hits TABLE_ALREADY_EXISTS
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE shadowed_obj (id INTEGER)",
    );
    await callMcp("sqlite_create_view", {
      viewName: "shadowed_obj",
      schema: "main",
      selectQuery: "SELECT id FROM orders",
    });

    const explicitTempTable = await callMcp("sqlite_drop_view", {
      viewName: "shadowed_obj",
      schema: "temp",
      ifExists: true,
    });
    expect(explicitTempTable["success"]).toBe(false);
    expect(explicitTempTable["code"]).toBe("TABLE_ALREADY_EXISTS");

    const dropMainShadowedView = await callMcp("sqlite_drop_view", {
      viewName: "shadowed_obj",
    });
    expect(dropMainShadowedView["success"]).toBe(true);

    const dropRemainingTempTable = await callMcp("sqlite_drop_view", {
      viewName: "shadowed_obj",
      ifExists: true,
    });
    expect(dropRemainingTempTable["success"]).toBe(false);
    expect(dropRemainingTempTable["code"]).toBe("TABLE_ALREADY_EXISTS");

    // 5. Dependent views brokenDependents + warning, and missing view ifExists false vs true
    await callMcp("sqlite_create_view", {
      viewName: "v_base_orders",
      selectQuery: "SELECT id, total FROM orders WHERE total > 50",
    });
    await callMcp("sqlite_create_view", {
      viewName: "v_dep_orders",
      selectQuery: "SELECT id FROM v_base_orders",
    });

    const dropBase = await callMcp("sqlite_drop_view", {
      name: "v_base_orders",
    });
    expect(dropBase["success"]).toBe(true);
    expect(dropBase["brokenDependents"]).toEqual(["v_dep_orders"]);
    expect(String(dropBase["warning"] ?? "")).toContain("v_dep_orders");

    const dropMissingStrict = await callMcp("sqlite_drop_view", {
      viewName: "v_does_not_exist",
      ifExists: false,
    });
    expect(dropMissingStrict["success"]).toBe(false);
    expect(dropMissingStrict["code"]).toBe("VIEW_NOT_FOUND");

    const dropMissingLenient = await callMcp("sqlite_drop_view", {
      view: "v_does_not_exist",
      ignoreMissing: true,
    });
    expect(dropMissingLenient["success"]).toBe(true);
    expect(String(dropMissingLenient["message"] ?? "")).toContain(
      "did not exist",
    );
  });

  it("should return structured VALIDATION_ERROR on invalid inputs, unknown keys, and non-plain objects", async () => {
    const emptyDropRes = await client.callTool({
      name: "sqlite_drop_view",
      arguments: {},
    });
    expect(emptyDropRes.isError).not.toBe(true);
    expect(extractToolPayload(emptyDropRes)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    for (const [toolName, handlerBadArgs] of [
      ["sqlite_list_views", { schema: "main.sub" }],
      ["sqlite_drop_view", { viewName: "   " }],
      ["sqlite_drop_view", { viewName: "temp.v_one", schema: "main" }],
    ] as const) {
      const badRes = await client.callTool({
        name: toolName,
        arguments: handlerBadArgs,
      });
      expect(badRes.isError).not.toBe(true);
      expect(extractToolPayload(badRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const [toolName, schemaBadArgs] of [
      ["sqlite_list_views", { unexpectedExtraKey: true }],
      ["sqlite_list_views", { limit: 0 }],
      ["sqlite_list_views", { limit: 1001 }],
      ["sqlite_list_views", { offset: -1 }],
      ["sqlite_drop_view", { viewName: "v_extra", unexpectedExtraKey: true }],
    ] as const) {
      const badRes = await client.callTool({
        name: toolName,
        arguments: schemaBadArgs,
      });
      expect(extractToolPayload(badRes)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const toolName of ["sqlite_list_views", "sqlite_drop_view"]) {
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
