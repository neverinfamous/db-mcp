/**
 * Schema Part 8 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_list_views` and `sqlite_drop_view`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions, zero defaults/nulls)
 * - Pre-parse + validation idempotency (aliases, inverted boolean flags, `null` fallbacks, direct vs Code Mode schemas)
 * - `sqlite_list_views` SpatiaLite & `_mcp_` system view filtering, pattern/schema aliases, pagination, and `exactOptionalPropertyTypes` cleanliness
 * - `sqlite_drop_view` `DATABASE_NOT_FOUND` precedence before `SYSTEM_VIEW_PROTECTED`, `TABLE_ALREADY_EXISTS` collision rejection (even with `ifExists: true`), cross-schema `temp` table + `main` view resolution, and `brokenDependents` warnings
 * - Strict `isCodeMode === true` gating (direct MCP rejects undocumented aliases, string/numeric booleans, string/BigInt bounds, containers, swapped schema/pattern or schema/viewName, dirty/proto objects)
 * - Native & WASM E2E MCP + Code Mode parity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  DropViewSchema,
  DropViewDirectPostPreprocessSchema,
  DropViewValidationSchema,
  DropViewCodeModePostPreprocessSchema,
  DropViewCodeModeValidationSchema,
  ListViewsSchema,
  ListViewsDirectPostPreprocessSchema,
  ListViewsValidationSchema,
  ListViewsCodeModePostPreprocessSchema,
  ListViewsCodeModeValidationSchema,
  unwrapListViewsParams,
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
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("should expose full MCP JSON Schema properties, descriptions, and additionalProperties: false", async () => {
    expect(ListViewsSchema._zod.def.type).toBe("object");
    expect(ListViewsDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(ListViewsCodeModePostPreprocessSchema._zod.def.type).toBe("object");
    expect(DropViewSchema._zod.def.type).toBe("object");
    expect(DropViewDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(DropViewCodeModePostPreprocessSchema._zod.def.type).toBe("object");

    const listJson = z.toJSONSchema(ListViewsSchema, { io: "input" });
    assertNoDefaultOrNullSchema(listJson);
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
    assertNoDefaultOrNullSchema(dropJson);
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
      assertNoDefaultOrNullSchema(toolDef?.inputSchema);
      expect(toolDef?.inputSchema.additionalProperties).toBe(false);
      expect(Object.keys(toolDef?.inputSchema.properties ?? {}).sort()).toEqual(
        expectedProps,
      );
    }
  });

  it("should preserve aliases, inverted boolean flags, and null fallbacks while gating Code Mode coercions", () => {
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
      ListViewsSchema.safeParse({
        excludeSystemViews: "false",
        limit: "5",
      }).success,
    ).toBe(false);
    expect(
      ListViewsValidationSchema.safeParse({
        include_system_views: true,
        view_name: "v_snake",
      }).success,
    ).toBe(false);

    expect(
      ListViewsCodeModeValidationSchema.parse({
        include_system_views: "yes",
        view_name: "v_snake",
        limit: 2n,
        offset: "1",
      }),
    ).toMatchObject({
      pattern: "v_snake",
      excludeSystemViews: false,
      limit: 2,
      offset: 1,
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
      DropViewSchema.safeParse({
        viewName: "v_str_bool",
        ifExists: "yes",
      }).success,
    ).toBe(false);
    expect(
      DropViewValidationSchema.safeParse({
        view_name: "v_snake_drop",
        ignore_missing: true,
      }).success,
    ).toBe(false);

    expect(
      DropViewCodeModeValidationSchema.parse({
        view_name: "v_snake_drop",
        ignore_missing: "on",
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

    await adapter.executeWriteQuery(
      'CREATE TABLE "temp.literal_tbl_in_main" (id INTEGER PRIMARY KEY) STRICT',
    );
    for (const [tblTarget, schemaArg, ifExists] of [
      ['"main.orders"', "main", false],
      ['"main.orders"', "main", true],
      ['"main . orders"', "main", true],
      ['"main.dot.table"', "main", false],
      ['"main.dot.table"', "main", true],
      ['"temp.literal_tbl_in_main"', "main", true],
    ] as const) {
      const tblRes = await callMcp("sqlite_drop_view", {
        viewName: tblTarget,
        schema: schemaArg,
        ifExists,
      });
      expect(tblRes["success"], `${tblTarget} (${schemaArg})`).toBe(false);
      expect(tblRes["code"], `${tblTarget} (${schemaArg})`).toBe(
        "TABLE_ALREADY_EXISTS",
      );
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

  it("should gate Code Mode heuristics behind context.isCodeMode === true on list_views and drop_view", async () => {
    await callMcp("sqlite_create_view", {
      viewName: "v_gate_main",
      selectQuery: "SELECT id FROM orders",
    });
    await callMcp("sqlite_create_view", {
      viewName: "v_gate_temp",
      selectQuery: "SELECT id FROM orders WHERE id = 1",
      temporary: true,
    });

    // 1. Direct MCP does NOT swap { schema, pattern }, promote { pattern: "temp" }, or swap { viewName, schema }
    const directSwappedList = await callMcp("sqlite_list_views", {
      schema: "v_gate_main",
      pattern: "main",
    });
    expect(directSwappedList).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    const directWildcardSwappedList = await callMcp("sqlite_list_views", {
      schema: "v_%",
      pattern: "main",
    });
    expect(directWildcardSwappedList).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    const directPatternTemp = await callMcp("sqlite_list_views", {
      pattern: "temp",
    });
    expect(directPatternTemp).toMatchObject({
      success: true,
      count: 0,
      views: [],
    });

    const directSwappedDrop = await callMcp("sqlite_drop_view", {
      viewName: "main",
      schema: "v_gate_main",
      ifExists: true,
    });
    expect(directSwappedDrop).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });
    expect(String(directSwappedDrop["error"])).toContain("v_gate_main");

    // 2. Direct MCP rejects undocumented aliases, string/numeric booleans, string/BigInt bounds, and containers
    for (const badDirectList of [
      { view_name: "v_gate_main" },
      { where: "v_gate_%" },
      { whereClause: "v_gate_%" },
      { exclude_system_views: false },
      { include_system_views: true },
      { excludeSystemViews: "false" },
      { excludeSystemViews: 0 },
      { includeSystemViews: "true" },
      { includeSystem: 1 },
      { limit: "5" },
      { offset: "0" },
      { schema: ["main"] },
    ]) {
      const res = await callMcp(
        "sqlite_list_views",
        badDirectList as Record<string, unknown>,
      );
      expect(res["success"], JSON.stringify(badDirectList)).toBe(false);
      expect(res["code"], JSON.stringify(badDirectList)).toBe(
        "VALIDATION_ERROR",
      );
    }

    for (const badDirectDrop of [
      { view_name: "v_gate_main" },
      { viewName: "v_gate_main", if_exists: true },
      { viewName: "v_gate_main", ignore_missing: true },
      { viewName: "v_gate_main", ifExists: "yes" },
      { viewName: "v_gate_main", ifExists: 1 },
      { viewName: "v_gate_main", ignoreMissing: "on" },
      { viewName: ["main", "v_gate_main"] },
    ]) {
      const res = await callMcp(
        "sqlite_drop_view",
        badDirectDrop as Record<string, unknown>,
      );
      expect(res["success"], JSON.stringify(badDirectDrop)).toBe(false);
      expect(res["code"], JSON.stringify(badDirectDrop)).toBe(
        "VALIDATION_ERROR",
      );
    }

    // Direct sqlite_list_views accepts undefined (as {}) and rejects null; sqlite_drop_view rejects both
    const directUndefList = await directTools.get("sqlite_list_views")?.(
      undefined,
    );
    expect(isRecord(directUndefList) && directUndefList["success"]).toBe(true);
    const directNullList = await directTools.get("sqlite_list_views")?.(null);
    expect(isRecord(directNullList) && directNullList["success"]).toBe(false);
    expect(isRecord(directNullList) && directNullList["code"]).toBe(
      "VALIDATION_ERROR",
    );
    for (const badDropVal of [undefined, null]) {
      const res = await directTools.get("sqlite_drop_view")?.(badDropVal);
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
    }

    // 3. Dirty containers, non-plain prototypes, Symbols, and own __proto__ fail in BOTH Direct MCP and Code Mode
    const dirtyArr = Object.assign(["main", "v_gate_%"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["main"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["schema", "main"]]), { extra: 1 });
    const symObj: Record<string | symbol, unknown> = {
      schema: "main",
      viewName: "v_gate_main",
      [Symbol("k")]: 1,
    };
    const protoList = JSON.parse(
      '{"schema":"main","__proto__":{"polluted":true}}',
    ) as unknown;
    const protoDrop = JSON.parse(
      '{"viewName":"v_gate_main","__proto__":{"polluted":true}}',
    ) as unknown;

    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_views");
    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_view");

    for (const [toolName, def, dirtyList] of [
      [
        "sqlite_list_views",
        listDef,
        [
          Object.create({ schema: "main" }),
          new Error("boom"),
          new URL("https://example.com"),
          dirtyArr,
          dirtySet,
          dirtyMap,
          symObj,
          protoList,
        ],
      ],
      [
        "sqlite_drop_view",
        dropDef,
        [
          Object.create({ viewName: "v_gate_main" }),
          new Error("boom"),
          new URL("https://example.com"),
          dirtyArr,
          dirtySet,
          dirtyMap,
          symObj,
          protoDrop,
        ],
      ],
    ] as const) {
      const directFn = directTools.get(toolName);
      for (const dirtyInput of dirtyList) {
        const directRes = (await directFn?.(dirtyInput)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);

        const cmRes = (await def?.handler(dirtyInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );

    // 4. Code Mode retains positional tuples, Maps/Sets, BigInts, string coercions, snake_case, and swapped schemas
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmSwappedList = (await api.schema["listViews"]?.({
      schema: "v_gate_%",
      pattern: "main",
      limit: "1",
    })) as { success: boolean; count?: number; views?: { name: string }[] };
    expect(cmSwappedList.success).toBe(true);
    expect(cmSwappedList.count).toBe(1);
    expect(cmSwappedList.views?.[0]?.name).toBe("v_gate_main");

    const cmTempPromoted = (await api.schema["listViews"]?.({
      pattern: "temp",
    })) as { success: boolean; count?: number; views?: { name: string }[] };
    expect(cmTempPromoted.success).toBe(true);
    expect(cmTempPromoted.count).toBe(1);
    expect(cmTempPromoted.views?.[0]?.name).toBe("temp.v_gate_temp");

    const cmDropSwapped = (await api.schema["dropView"]?.({
      viewName: "main",
      schema: "v_gate_main",
      if_exists: "yes",
    })) as { success: boolean };
    expect(cmDropSwapped.success).toBe(true);

    const cmDropTempPos = (await api.schema["dropView"]?.(
      "temp",
      "v_gate_temp",
      "yes",
    )) as { success: boolean };
    expect(cmDropTempPos.success).toBe(true);
  });

  it("should reject blank canonical overrides, cyclic containers, forbidden own keys, and sentinel symbol leaks without regressions", async () => {
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["pattern"] = cyclicObj;
    cyclicObj["viewName"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("pattern", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = {
      schema: "main",
      viewName: "v_ctor",
    };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = {
      schema: "main",
      viewName: "v_proto",
    };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const enumCtor: Record<string, unknown> = {
      schema: "main",
      viewName: "v_ector",
      constructor: "bad",
    };
    const enumProto: Record<string, unknown> = {
      schema: "main",
      viewName: "v_eproto",
      prototype: "bad",
    };
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["schema", "main"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "main";
      },
    }) as unknown;

    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_views");
    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_view");

    // Direct unwrapListViewsParams calls must terminate safely on cyclic containers
    expect(typeof unwrapListViewsParams(cyclicArr)).toBe("symbol");
    expect(typeof unwrapListViewsParams(cyclicSet)).toBe("symbol");

    for (const badInput of [
      null,
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ schema: "main", viewName: "v_o" }),
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      { pattern: cyclicArr, viewName: cyclicArr },
      { schema: cyclicSet, viewName: cyclicSet },
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      enumCtor,
      enumProto,
      spoofedMap,
      spoofedSet,
      { limit: Number.NaN, viewName: Number.NaN },
      { offset: Number.POSITIVE_INFINITY, viewName: Number.POSITIVE_INFINITY },
      { pattern: { nested: Number.NaN }, viewName: { nested: Number.NaN } },
    ]) {
      for (const toolName of ["sqlite_list_views", "sqlite_drop_view"]) {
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
        ListViewsValidationSchema,
        DropViewValidationSchema,
        DropViewCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      // ListViewsCodeModeValidationSchema accepts null (as {}), rejects all other dirty/cyclic inputs without symbol leaks
      const listCmParsed = ListViewsCodeModeValidationSchema.safeParse(badInput);
      if (badInput === null) {
        expect(listCmParsed.success).toBe(true);
      } else {
        expect(listCmParsed.success).toBe(false);
        if (!listCmParsed.success) {
          expect(
            listCmParsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      for (const [def, allowNull] of [
        [listDef, true],
        [dropDef, false],
      ] as const) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        if (allowNull && badInput === null) {
          expect(cmRes.success).toBe(true);
        } else {
          expect(cmRes.success).toBe(false);
          expect(cmRes.code).toBe("VALIDATION_ERROR");
          expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
        }
      }
    }

    // Direct sqlite_list_views rejects blank schema overrides & blank canonical pattern overrides
    for (const blankListArgs of [
      { schema: "" },
      { schema: "   " },
      { schema: '""' },
      { db: "" },
      { schema: "", db: "main" },
      { schema: "   ", database: "main" },
      { schema: '""', alias: "main" },
      { schema: "main", db: '""' },
      { pattern: "", filter: "v_%" },
      { pattern: "   ", like: "v_%" },
      { pattern: '""', query: "v_%" },
      { filter: "", like: "v_%" },
    ]) {
      const mcpRes = await callMcp("sqlite_list_views", blankListArgs);
      expect(mcpRes["success"], `list_views ${JSON.stringify(blankListArgs)}`).toBe(
        false,
      );
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      expect(ListViewsValidationSchema.safeParse(blankListArgs).success).toBe(
        false,
      );
    }

    // Standalone pattern: "" and populated canonical + whitespace aliases still succeed cleanly
    expect(ListViewsValidationSchema.parse({ pattern: "" })).toMatchObject({
      pattern: "",
    });
    expect(
      await callMcp("sqlite_list_views", {
        pattern: "v_p8_%",
        filter: "   ",
        schema: "main",
        db: "   ",
      }),
    ).toMatchObject({ success: true, count: 0, views: [] });

    // Direct sqlite_list_views normalizes -0 on offset and rejects limit: -0
    const negZeroOffset = ListViewsValidationSchema.parse({ offset: -0 });
    expect(Object.is(negZeroOffset.offset, -0)).toBe(false);
    expect(negZeroOffset.offset).toBe(0);
    expect(ListViewsValidationSchema.safeParse({ limit: -0 }).success).toBe(
      false,
    );

    // Direct sqlite_drop_view rejects blank viewName/schema and blank canonical overrides
    for (const blankDropArgs of [
      { viewName: "" },
      { viewName: "   " },
      { viewName: '""' },
      { viewName: "", name: "v_blank_canon" },
      { viewName: "   ", view: "v_blank_canon" },
      { viewName: '""', name: "v_blank_canon" },
      { view: "", name: "v_blank_canon" },
      { viewName: "v_ok", view: '""' },
      { viewName: "v_ok", schema: "", db: "main" },
      { viewName: "v_ok", schema: "   ", database: "main" },
      { viewName: "v_ok", schema: '""', alias: "main" },
      { viewName: "v_ok", db: "", database: "main" },
      { viewName: "v_ok", schema: "main", db: '""' },
    ]) {
      const mcpRes = await callMcp("sqlite_drop_view", blankDropArgs);
      expect(mcpRes["success"], `drop_view ${JSON.stringify(blankDropArgs)}`).toBe(
        false,
      );
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");
      expect(DropViewValidationSchema.safeParse(blankDropArgs).success).toBe(
        false,
      );
    }

    // Populated canonical fields still prune whitespace-only aliases cleanly on drop_view
    expect(
      await callMcp("sqlite_drop_view", {
        viewName: "v_populated_drop_ok",
        view: "   ",
        schema: "main",
        db: "   ",
        ifExists: true,
      }),
    ).toMatchObject({ success: true });
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 8 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_p8_orders (id INTEGER PRIMARY KEY, tier TEXT NOT NULL, total REAL NOT NULL) STRICT",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO parity_p8_orders (id, tier, total) VALUES (1, 'gold', 150.0), (2, 'silver', 40.0)",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_parity_base AS SELECT id, tier, total FROM parity_p8_orders WHERE total > 50",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_parity_dep AS SELECT id FROM v_parity_base",
        );
        await adapter.executeWriteQuery(
          "CREATE TEMP VIEW v_parity_temp AS SELECT id FROM parity_p8_orders WHERE total < 50",
        );

        const server = new McpServer({
          name: `schema8-${backend}`,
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
          const directList = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_views",
              arguments: { pattern: "v_parity_%" },
            }),
          );
          expect(directList).toMatchObject({ success: true, count: 3 });

          const directNoSwap = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_view",
              arguments: {
                viewName: "main",
                schema: "v_parity_base",
                ifExists: true,
              },
            }),
          );
          expect(directNoSwap).toMatchObject({
            success: false,
            code: "DATABASE_NOT_FOUND",
          });

          const directOuterQuotedTblCollision = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_view",
              arguments: {
                viewName: '"main.parity_p8_orders"',
                schema: "main",
                ifExists: true,
              },
            }),
          );
          expect(directOuterQuotedTblCollision).toMatchObject({
            success: false,
            code: "TABLE_ALREADY_EXISTS",
          });

          const directDropBase = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_view",
              arguments: { viewName: "v_parity_base" },
            }),
          );
          expect(directDropBase).toMatchObject({
            success: true,
            brokenDependents: ["v_parity_dep"],
          });

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const cmListTemp = (await api.schema["listViews"]?.("temp")) as {
            success: boolean;
            count?: number;
            views?: { name: string }[];
          };
          expect(cmListTemp).toMatchObject({ success: true, count: 1 });
          expect(cmListTemp.views?.[0]?.name).toBe("temp.v_parity_temp");

          const cmDropTemp = (await api.schema["dropView"]?.(
            "temp",
            "v_parity_temp",
            true,
          )) as { success: boolean };
          expect(cmDropTemp.success).toBe(true);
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
