/**
 * Schema Part 4 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_drop_index` and `sqlite_list_triggers`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse alias idempotency (`name`, `index`, `ignoreMissing`, `tableName`, `tbl`, `database`, `db`, `alias`, `excludeSystem`, `includeSystemTriggers`, `includeSystem`, `null` fallbacks)
 * - `sqlite_drop_index` across regular, literal dotted, and `temp` indexes (`ifExists` / `ignoreMissing`), `RESERVED_NAME` (`sqlite_autoindex_*`), `SYSTEM_INDEX_PROTECTED` (SpatiaLite), `SHADOW_TABLE_PROTECTED` (FTS5/R-Tree shadow tables), `INDEX_NOT_FOUND`, and `DATABASE_NOT_FOUND`
 * - `sqlite_list_triggers` across whole-DB, table/view-scoped, `BEFORE`/`AFTER`/`INSTEAD OF`, `UPDATE OF ...`, `TEMP` triggers, SpatiaLite & virtual-table shadow trigger filtering, `TABLE_NOT_FOUND`, and `DATABASE_NOT_FOUND`
 * - Structured `VALIDATION_ERROR` on unknown keys, empty/whitespace identifiers, and non-plain objects (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  DropIndexSchema,
  DropIndexDirectPostPreprocessSchema,
  DropIndexValidationSchema,
  DropIndexCodeModePostPreprocessSchema,
  DropIndexCodeModeValidationSchema,
  ListTriggersSchema,
  ListTriggersDirectPostPreprocessSchema,
  ListTriggersValidationSchema,
  ListTriggersCodeModePostPreprocessSchema,
  ListTriggersCodeModeValidationSchema,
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

describe("Schema Tools Part 4 (Drop Index & List Triggers MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, status TEXT NOT NULL, qty INTEGER NOT NULL) STRICT",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE audit_log (id INTEGER PRIMARY KEY, note TEXT NOT NULL) STRICT",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.orders" (id INTEGER PRIMARY KEY, val TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_orders AS SELECT id, sku, status, qty FROM orders",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE geometry_columns (f_table_name TEXT, srid INTEGER)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_spatial_ref_sys_auth ON spatial_ref_sys(auth_name)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_user_named_on_sys_tbl ON spatial_ref_sys(srid)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER ggi_orders_geom BEFORE INSERT ON orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER geometry_columns_dim_ins BEFORE INSERT ON geometry_columns BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_shadow_fts_content ON docs_fts_content(c0)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER _mcp_internal_sync AFTER INSERT ON orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE bounds_rtree USING rtree(id, minX, maxX, minY, maxY)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_shadow_rtree_rowid ON bounds_rtree_rowid(nodeno)",
    );

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-schema-part4", version: "1.0.0" });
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
    expect(DropIndexSchema._zod.def.type).toBe("object");
    expect(ListTriggersSchema._zod.def.type).toBe("object");

    const dropJsonSchema = z.toJSONSchema(DropIndexSchema, { io: "input" });
    assertNoDefaultOrNullSchema(dropJsonSchema);
    expect(dropJsonSchema.type).toBe("object");
    expect(dropJsonSchema.additionalProperties).toBe(false);
    expect(dropJsonSchema.required).toBeUndefined();

    const expectedDropProps = [
      "alias",
      "database",
      "db",
      "ifExists",
      "ignoreMissing",
      "index",
      "indexName",
      "name",
      "schema",
    ];
    expect(
      dropJsonSchema.properties !== undefined
        ? Object.keys(dropJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedDropProps);

    if (isRecord(dropJsonSchema.properties)) {
      for (const propVal of Object.values(dropJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const listJsonSchema = z.toJSONSchema(ListTriggersSchema, { io: "input" });
    assertNoDefaultOrNullSchema(listJsonSchema);
    expect(listJsonSchema.type).toBe("object");
    expect(listJsonSchema.additionalProperties).toBe(false);
    expect(listJsonSchema.required).toBeUndefined();

    const expectedListProps = [
      "alias",
      "database",
      "db",
      "excludeSystem",
      "excludeSystemTriggers",
      "includeSystem",
      "includeSystemTriggers",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
    ];
    expect(
      listJsonSchema.properties !== undefined
        ? Object.keys(listJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedListProps);

    if (isRecord(listJsonSchema.properties)) {
      for (const propVal of Object.values(listJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const listResult = await client.listTools();
    const dropTool = listResult.tools.find(
      (t) => t.name === "sqlite_drop_index",
    );
    const listTool = listResult.tools.find(
      (t) => t.name === "sqlite_list_triggers",
    );
    assertNoDefaultOrNullSchema(dropTool?.inputSchema);
    expect(dropTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      dropTool?.inputSchema.properties !== undefined
        ? Object.keys(dropTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedDropProps);
    assertNoDefaultOrNullSchema(listTool?.inputSchema);
    expect(listTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      listTool?.inputSchema.properties !== undefined
        ? Object.keys(listTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedListProps);
  });

  it("should preserve alias resolution and inverted system/ignoreMissing flags across pre-parse + validation schemas", () => {
    const dropPre = DropIndexSchema.parse({
      index: "idx_orders_status",
      ignoreMissing: true,
      database: "temp",
      indexName: null,
      ifExists: null,
      schema: null,
    });
    const dropFinal = DropIndexValidationSchema.parse(dropPre);
    expect(dropFinal.indexName).toBe("idx_orders_status");
    expect(dropFinal.ifExists).toBe(true);
    expect(dropFinal.schema).toBe("temp");

    expect(
      DropIndexValidationSchema.parse(
        DropIndexSchema.parse({ name: "idx_x" }),
      ).ifExists,
    ).toBe(false);

    const listIncPre = ListTriggersSchema.parse({
      includeSystemTriggers: true,
      tableName: "orders",
      database: "main",
      table: null,
      schema: null,
      excludeSystemTriggers: null,
    });
    const listIncFinal = ListTriggersValidationSchema.parse(listIncPre);
    expect(listIncFinal.excludeSystemTriggers).toBe(false);
    expect(listIncFinal.table).toBe("orders");
    expect(listIncFinal.schema).toBe("main");

    const listExclPre = ListTriggersSchema.parse({ excludeSystem: false });
    expect(
      ListTriggersValidationSchema.parse(listExclPre).excludeSystemTriggers,
    ).toBe(false);
    expect(
      ListTriggersValidationSchema.parse(ListTriggersSchema.parse({}))
        .excludeSystemTriggers,
    ).toBe(true);
  });

  it("should drop regular, dotted, and temp indexes and handle ifExists / ignoreMissing over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await adapter.executeWriteQuery(
      'CREATE INDEX "dot.idx_val" ON "dot.orders"(val)',
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_sessions (id INTEGER PRIMARY KEY, token TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX temp.idx_temp_token ON temp_sessions(token)",
    );

    const dropReg = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { indexName: "idx_orders_status", ifExists: false },
      }),
    );
    expect(dropReg["success"]).toBe(true);
    expect(String(dropReg["message"])).toContain("dropped successfully");

    const dropMissingFail = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { indexName: "idx_orders_status", ifExists: false },
      }),
    );
    expect(dropMissingFail["success"]).toBe(false);
    expect(dropMissingFail["code"]).toBe("INDEX_NOT_FOUND");

    const dropMissingOk = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { index: "idx_orders_status", ignoreMissing: true },
      }),
    );
    expect(dropMissingOk["success"]).toBe(true);
    expect(String(dropMissingOk["message"])).toContain("no changes made");

    const dropDot = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { name: '"dot.idx_val"' },
      }),
    );
    expect(dropDot["success"]).toBe(true);

    const dropTemp = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { indexName: "idx_temp_token", database: "temp" },
      }),
    );
    expect(dropTemp["success"]).toBe(true);
  });

  it("should list BEFORE/AFTER/INSTEAD OF/UPDATE OF/TEMP triggers and filter SpatiaLite & shadow triggers over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_orders_bi BEFORE INSERT ON orders WHEN NEW.qty != 0 BEGIN INSERT INTO audit_log(note) VALUES ('bi:' || NEW.sku); END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_orders_au AFTER UPDATE OF status, qty ON orders WHEN NEW.status != OLD.status BEGIN INSERT INTO audit_log(note) VALUES ('au:' || NEW.status); END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_orders_ad AFTER DELETE ON orders BEGIN INSERT INTO audit_log(note) VALUES ('ad:' || OLD.sku); END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_v_orders_io INSTEAD OF INSERT ON v_orders BEGIN INSERT INTO orders(sku, status, qty) VALUES (NEW.sku, NEW.status, NEW.qty); END",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_items (id INTEGER PRIMARY KEY, code TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TRIGGER tr_temp_items_ai AFTER INSERT ON temp_items BEGIN SELECT NEW.code; END",
    );

    const defaultAll = extractToolPayload(
      await client.callTool({ name: "sqlite_list_triggers", arguments: {} }),
    );
    expect(defaultAll["success"]).toBe(true);
    const defaultTriggers = Array.isArray(defaultAll["triggers"])
      ? defaultAll["triggers"]
      : [];
    const defaultNames = defaultTriggers.map((t) =>
      isRecord(t) ? t["name"] : undefined,
    );
    expect(defaultNames).toEqual([
      "tr_orders_ad",
      "tr_orders_au",
      "tr_orders_bi",
      "tr_temp_items_ai",
      "tr_v_orders_io",
    ]);

    for (const sysArgs of [
      { excludeSystemTriggers: false },
      { excludeSystem: false },
      { includeSystemTriggers: true },
      { includeSystem: true },
    ]) {
      const withSystem = extractToolPayload(
        await client.callTool({
          name: "sqlite_list_triggers",
          arguments: sysArgs,
        }),
      );
      expect(withSystem["success"]).toBe(true);
      const sysNames = (
        Array.isArray(withSystem["triggers"]) ? withSystem["triggers"] : []
      ).map((t) => (isRecord(t) ? t["name"] : undefined));
      expect(sysNames).toContain("ggi_orders_geom");
      expect(sysNames).toContain("geometry_columns_dim_ins");
      expect(sysNames).toContain("_mcp_internal_sync");
      expect(sysNames).toContain("tr_orders_bi");
    }

    const viewScoped = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { tableName: "v_orders" },
      }),
    );
    expect(viewScoped["count"]).toBe(1);
    const firstViewTrig = Array.isArray(viewScoped["triggers"])
      ? viewScoped["triggers"][0]
      : undefined;
    expect(isRecord(firstViewTrig) && firstViewTrig["timing"]).toBe(
      "INSTEAD OF",
    );
    expect(isRecord(firstViewTrig) && firstViewTrig["event"]).toBe("INSERT");

    const tempScoped = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { database: "temp" },
      }),
    );
    expect(tempScoped["count"]).toBe(1);
  });

  it("handles padded and quoted table/schema parameters in sqlite_list_triggers and sqlite_drop_index", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE _tmp_pad_orders (id INTEGER PRIMARY KEY, status TEXT)",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.pad_orders" (id INTEGER PRIMARY KEY, status TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_pad_main AFTER INSERT ON _tmp_pad_orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TRIGGER tr_pad_temp AFTER INSERT ON _tmp_pad_orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      'CREATE TRIGGER tr_pad_dot AFTER INSERT ON "dot.pad_orders" BEGIN SELECT 1; END',
    );

    const paddedSchemaOnly = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { schema: ' "main" ' },
      }),
    );
    expect(paddedSchemaOnly["success"]).toBe(true);
    const schemaTriggerNames = Array.isArray(paddedSchemaOnly["triggers"])
      ? paddedSchemaOnly["triggers"].map((t) =>
          isRecord(t) ? t["name"] : undefined,
        )
      : [];
    expect(schemaTriggerNames).toContain("tr_pad_main");
    expect(schemaTriggerNames).toContain("tr_pad_dot");
    expect(schemaTriggerNames).not.toContain("tr_pad_temp");

    const paddedSchemaWithTable = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: "_tmp_pad_orders", schema: ' "main" ' },
      }),
    );
    expect(paddedSchemaWithTable["count"]).toBe(1);
    const firstPadTable = Array.isArray(paddedSchemaWithTable["triggers"])
      ? paddedSchemaWithTable["triggers"][0]
      : undefined;
    expect(isRecord(firstPadTable) && firstPadTable["name"]).toBe("tr_pad_main");

    const paddedTable = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: " _tmp_pad_orders ", schema: "main" },
      }),
    );
    expect(paddedTable["count"]).toBe(1);

    const paddedDotted = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: ' "dot.pad_orders" ', schema: "main" },
      }),
    );
    expect(paddedDotted["count"]).toBe(1);
    const firstDotted = Array.isArray(paddedDotted["triggers"])
      ? paddedDotted["triggers"][0]
      : undefined;
    expect(isRecord(firstDotted) && firstDotted["name"]).toBe("tr_pad_dot");

    const paddedQualified = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: ' "main"."_tmp_pad_orders" ' },
      }),
    );
    expect(paddedQualified["count"]).toBe(1);
    const firstQualified = Array.isArray(paddedQualified["triggers"])
      ? paddedQualified["triggers"][0]
      : undefined;
    expect(isRecord(firstQualified) && firstQualified["name"]).toBe(
      "tr_pad_main",
    );

    const paddedQualifiedWithSchema = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: ' "main"."_tmp_pad_orders" ', schema: "main" },
      }),
    );
    expect(paddedQualifiedWithSchema["count"]).toBe(1);

    const directPaddedSwapped = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: ' "main" ', schema: ' "_tmp_pad_orders" ' },
      }),
    );
    expect(directPaddedSwapped["success"]).toBe(false);
    expect(directPaddedSwapped["code"]).toBe("DATABASE_NOT_FOUND");

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);
    const paddedSwapped = (await api.schema["listTriggers"]?.({
      table: ' "main" ',
      schema: ' "_tmp_pad_orders" ',
    })) as { success: boolean; count?: number; triggers?: { name?: string }[] };
    expect(paddedSwapped.success).toBe(true);
    expect(paddedSwapped.count).toBe(1);
    expect(paddedSwapped.triggers?.[0]?.name).toBe("tr_pad_main");

    const paddedMissingDb = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: ' "missing_db_xyz"."_tmp_pad_orders" ' },
      }),
    );
    expect(paddedMissingDb["success"]).toBe(false);
    expect(paddedMissingDb["code"]).toBe("DATABASE_NOT_FOUND");
    expect(
      isRecord(paddedMissingDb["details"]) &&
        paddedMissingDb["details"]["resourceName"],
    ).toBe("missing_db_xyz");

    const paddedDropIdx = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: {
          indexName: "missing_idx_xyz",
          schema: ' "main" ',
          ifExists: true,
        },
      }),
    );
    expect(paddedDropIdx["success"]).toBe(true);
  });

  it("should enforce autoindex, SpatiaLite, shadow-table, missing-resource, and strict validation errors over MCP", async () => {
    const errorCases: {
      tool: "sqlite_drop_index" | "sqlite_list_triggers";
      args: Record<string, unknown>;
      expectedCode: string;
    }[] = [
      {
        tool: "sqlite_drop_index",
        args: { indexName: "sqlite_autoindex_orders_1", ifExists: true },
        expectedCode: "RESERVED_NAME",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "idx_spatial_ref_sys_auth", ifExists: true },
        expectedCode: "SYSTEM_INDEX_PROTECTED",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "idx_user_named_on_sys_tbl", ifExists: true },
        expectedCode: "SYSTEM_INDEX_PROTECTED",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "idx_shadow_fts_content", ifExists: true },
        expectedCode: "SHADOW_TABLE_PROTECTED",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "idx_shadow_rtree_rowid", ifExists: true },
        expectedCode: "SHADOW_TABLE_PROTECTED",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "missing_idx_xyz" },
        expectedCode: "INDEX_NOT_FOUND",
      },
      {
        tool: "sqlite_drop_index",
        args: {
          indexName: "missing_idx_xyz",
          schema: "missing_db_xyz",
          ifExists: true,
        },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "missing_db_xyz.some_idx", ifExists: true },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_drop_index",
        args: {},
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_drop_index",
        args: { indexName: "   " },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_drop_index",
        args: {
          indexName: "missing_idx_xyz",
          ifExists: true,
          extraUnknownParam: true,
        },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_list_triggers",
        args: { table: "missing_tbl_xyz" },
        expectedCode: "TABLE_NOT_FOUND",
      },
      {
        tool: "sqlite_list_triggers",
        args: { schema: "missing_db_xyz" },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_list_triggers",
        args: { table: "missing_db_xyz.some_tbl" },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_list_triggers",
        args: { table: "   " },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_list_triggers",
        args: { table: "orders", extraUnknownParam: true },
        expectedCode: "VALIDATION_ERROR",
      },
    ];

    for (const c of errorCases) {
      const rawCall = await client.callTool({
        name: c.tool,
        arguments: c.args,
      });
      if (Object.keys(c.args).length === 0 && c.tool === "sqlite_drop_index") {
        expect(rawCall.isError).not.toBe(true);
      }
      const res = extractToolPayload(rawCall);
      expect(res["success"], `${c.tool} ${JSON.stringify(c.args)}`).toBe(false);
      expect(res["code"], `${c.tool} ${JSON.stringify(c.args)}`).toBe(
        c.expectedCode,
      );
    }

    for (const nonPlain of [
      new Date(),
      /pattern/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
    ]) {
      const dropNonPlain = await directTools.get("sqlite_drop_index")?.(
        nonPlain,
      );
      expect(isRecord(dropNonPlain) && dropNonPlain["success"]).toBe(false);
      expect(isRecord(dropNonPlain) && dropNonPlain["code"]).toBe(
        "VALIDATION_ERROR",
      );

      const listNonPlain = await directTools.get("sqlite_list_triggers")?.(
        nonPlain,
      );
      expect(isRecord(listNonPlain) && listNonPlain["success"]).toBe(false);
      expect(isRecord(listNonPlain) && listNonPlain["code"]).toBe(
        "VALIDATION_ERROR",
      );
    }
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true on drop_index and list_triggers", async () => {
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_direct_guard ON orders (status)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_direct_guard AFTER INSERT ON orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_gate_trig_tbl (id INTEGER PRIMARY KEY, code TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TRIGGER tr_temp_gate AFTER INSERT ON temp_gate_trig_tbl BEGIN SELECT 1; END",
    );

    // Direct MCP does NOT swap schema/indexName or schema/table, or treat table:"temp" as schema:"temp"
    const directSwapDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { indexName: "main", schema: "idx_direct_guard" },
      }),
    );
    expect(directSwapDrop["success"]).toBe(false);
    expect(directSwapDrop["code"]).toBe("DATABASE_NOT_FOUND");

    const directDisambigDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: { indexName: "no_such_schema", schema: "idx_direct_guard" },
      }),
    );
    expect(directDisambigDrop["success"]).toBe(false);
    expect(directDisambigDrop["code"]).toBe("DATABASE_NOT_FOUND");
    expect(
      isRecord(directDisambigDrop["details"]) &&
        directDisambigDrop["details"]["resourceName"],
    ).toBe("idx_direct_guard");

    const verifyIdxStillExists = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { table: "orders" },
      }),
    );
    const orderIdxNames = (
      Array.isArray(verifyIdxStillExists["indexes"])
        ? verifyIdxStillExists["indexes"]
        : []
    ).map((i) => (isRecord(i) ? i["name"] : undefined));
    expect(orderIdxNames).toContain("idx_direct_guard");

    const directSwapList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: "main", schema: "orders" },
      }),
    );
    expect(directSwapList["success"]).toBe(false);
    expect(directSwapList["code"]).toBe("DATABASE_NOT_FOUND");

    const directSingleSchemaList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: "temp" },
      }),
    );
    expect(directSingleSchemaList["success"]).toBe(false);
    expect(directSingleSchemaList["code"]).toBe("TABLE_NOT_FOUND");

    const directDottedSwapList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: { table: "orders.main" },
      }),
    );
    expect(directDottedSwapList["success"]).toBe(false);
    expect(directDottedSwapList["code"]).toBe("DATABASE_NOT_FOUND");

    // Direct MCP rejects undocumented snake_case aliases, string/numeric booleans, and containers
    for (const badDirectDrop of [
      { index_name: "idx_direct_guard" },
      { indexName: "idx_direct_guard", if_exists: true },
      { indexName: "idx_direct_guard", ignore_missing: true },
      { indexName: "idx_direct_guard", ifExists: "true" },
      { indexName: "idx_direct_guard", ifExists: "yes" },
      { indexName: "idx_direct_guard", ifExists: 1 },
      { indexName: "idx_direct_guard", ignoreMissing: "on" },
      { indexName: ["idx_direct_guard"] },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_index",
          arguments: badDirectDrop as Record<string, unknown>,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(badDirectDrop)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectDrop)).toBe(
        "VALIDATION_ERROR",
      );
    }

    for (const badDirectList of [
      { table_name: "orders" },
      { exclude_system: false },
      { exclude_system_triggers: false },
      { include_system: true },
      { include_system_triggers: true },
      { excludeSystemTriggers: "false" },
      { excludeSystemTriggers: "no" },
      { excludeSystem: 0 },
      { includeSystemTriggers: "true" },
      { includeSystem: 1 },
      { table: ["orders"] },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_list_triggers",
          arguments: badDirectList as Record<string, unknown>,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(badDirectList)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectList)).toBe(
        "VALIDATION_ERROR",
      );
    }

    // Direct sqlite_list_triggers(undefined) succeeds while sqlite_drop_index(undefined) fails
    const undefList = await directTools.get("sqlite_list_triggers")?.(
      undefined,
    );
    expect(isRecord(undefList) && undefList["success"]).toBe(true);

    const undefDrop = await directTools.get("sqlite_drop_index")?.(undefined);
    expect(isRecord(undefDrop) && undefDrop["success"]).toBe(false);
    expect(isRecord(undefDrop) && undefDrop["code"]).toBe("VALIDATION_ERROR");

    // Dirty containers, Symbols, own __proto__, and non-plain objects rejected on direct handlers
    const dirtyArr = Object.assign(["orders"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "orders"]]), {
      extra: 1,
    });
    const symObj: Record<string | symbol, unknown> = { [Symbol("k")]: 1 };
    const protoObj = JSON.parse(
      '{"indexName":"idx_direct_guard","table":"orders","__proto__":{"polluted":true}}',
    ) as unknown;

    for (const badObj of [
      null,
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ indexName: "idx_direct_guard", table: "orders" }),
      symObj,
      protoObj,
      dirtyArr,
      dirtySet,
      dirtyMap,
      new Map([["table", "orders"]]),
      new Set(["orders"]),
      ["orders"],
    ]) {
      for (const toolName of ["sqlite_drop_index", "sqlite_list_triggers"]) {
        const res = (await directTools.get(toolName)?.(badObj)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    }

    // Code Mode retains full positional/swapped/container/snake_case/string-numeric-BigInt flexibility
    const cmParsedDrop = DropIndexCodeModeValidationSchema.parse({
      index_name: "idx_direct_guard",
      if_exists: "yes",
    });
    expect(cmParsedDrop.indexName).toBe("idx_direct_guard");
    expect(cmParsedDrop.ifExists).toBe(true);

    const cmParsedList = ListTriggersCodeModeValidationSchema.parse({
      table_name: "orders",
      include_system: "yes",
    });
    expect(cmParsedList.table).toBe("orders");
    expect(cmParsedList.excludeSystemTriggers).toBe(false);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmListTemp = (await api.schema["listTriggers"]?.("temp")) as {
      success: boolean;
      triggers?: { name: string }[];
    };
    expect(cmListTemp.success).toBe(true);
    expect(cmListTemp.triggers?.map((t) => t.name)).toContain("tr_temp_gate");

    const cmListSwapped = (await api.schema["listTriggers"]?.(
      "main",
      "orders",
    )) as { success: boolean; triggers?: { name: string }[] };
    expect(cmListSwapped.success).toBe(true);
    expect(cmListSwapped.triggers?.map((t) => t.name)).toContain(
      "tr_direct_guard",
    );

    const cmDropSwapped = (await api.schema["dropIndex"]?.({
      indexName: "main",
      schema: "idx_direct_guard",
      ifExists: "yes",
    })) as { success: boolean };
    expect(cmDropSwapped.success).toBe(true);

    // Dirty containers, Symbols, and own __proto__ are still rejected in Code Mode
    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_index");
    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_triggers");
    for (const dirtyCm of [dirtyArr, dirtySet, dirtyMap, protoObj, symObj]) {
      const r1 = (await dropDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(r1.success).toBe(false);
      expect(r1.code).toBe("VALIDATION_ERROR");

      const r2 = (await listDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(r2.success).toBe(false);
      expect(r2.code).toBe("VALIDATION_ERROR");
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("rejects cycles, sparse arrays, own constructor/prototype keys, spoofed containers, NaN/BigInt, and blank canonical overrides without symbol leaks", async () => {
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_blank_guard ON orders (status)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_blank_guard AFTER INSERT ON orders BEGIN SELECT 1; END",
    );

    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = {
      indexName: "idx_blank_guard",
      table: "orders",
    };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = {
      indexName: "idx_blank_guard",
      table: "orders",
    };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["table", "orders"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "orders";
      },
    }) as unknown;

    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_index");
    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_triggers");

    for (const badInput of [
      null,
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      spoofedMap,
      spoofedSet,
      { indexName: Number.NaN },
      { indexName: Number.POSITIVE_INFINITY },
      { indexName: 1n },
      { indexName: { nested: Number.NaN } },
      { table: Number.NaN },
      { table: Number.POSITIVE_INFINITY },
      { table: 1n },
      { table: { nested: Number.NaN } },
    ]) {
      for (const toolName of ["sqlite_drop_index", "sqlite_list_triggers"]) {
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
        DropIndexValidationSchema,
        ListTriggersValidationSchema,
        DropIndexCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      const listCmParsed = ListTriggersCodeModeValidationSchema.safeParse(
        badInput,
      );
      if (!listCmParsed.success) {
        expect(
          listCmParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }

      for (const def of badInput === null ? [dropDef] : [dropDef, listDef]) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP rejects undefined on dropIndex and BigInt booleans without symbol leaks while Code Mode coerces BigInt
    const undefDrop = DropIndexValidationSchema.safeParse(undefined);
    expect(undefDrop.success).toBe(false);
    if (!undefDrop.success) {
      expect(
        undefDrop.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }

    const directBigIntDrop = (await directTools.get("sqlite_drop_index")?.({
      indexName: "idx_blank_guard",
      ifExists: 1n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntDrop.success).toBe(false);
    expect(directBigIntDrop.code).toBe("VALIDATION_ERROR");
    expect(directBigIntDrop.error ?? "").not.toMatch(/received symbol/i);

    const directBigIntList = (await directTools.get("sqlite_list_triggers")?.({
      excludeSystemTriggers: 0n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntList.success).toBe(false);
    expect(directBigIntList.code).toBe("VALIDATION_ERROR");
    expect(directBigIntList.error ?? "").not.toMatch(/received symbol/i);

    const cmBigIntDrop = (await dropDef?.handler(
      { indexName: "idx_nonexistent_bi_cm", ifExists: 1n },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean };
    expect(cmBigIntDrop.success).toBe(true);

    const cmBigIntList = (await listDef?.handler(
      { excludeSystemTriggers: 0n },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean; triggers?: { name: string }[] };
    expect(cmBigIntList.success).toBe(true);
    expect(cmBigIntList.triggers?.map((t) => t.name)).toContain(
      "ggi_orders_geom",
    );

    // Blank canonical and blank alias overrides must be rejected in Direct MCP without overwriting
    const blankDropOverrides: Record<string, unknown>[] = [
      { indexName: "" },
      { indexName: "   " },
      { indexName: '""' },
      { indexName: "", name: "idx_blank_guard", ifExists: true },
      { indexName: "   ", index: "idx_blank_guard", ifExists: true },
      { indexName: '""', name: "idx_blank_guard", ifExists: true },
      { name: "", index: "idx_blank_guard", ifExists: true },
      { index: "", name: "idx_blank_guard", ifExists: true },
      { indexName: "idx_blank_guard", schema: "", ifExists: true },
      { indexName: "idx_blank_guard", schema: "   ", ifExists: true },
      { indexName: "idx_blank_guard", schema: '""', ifExists: true },
      {
        indexName: "idx_blank_guard",
        schema: "",
        database: "main",
        ifExists: true,
      },
      {
        indexName: "idx_blank_guard",
        schema: "   ",
        database: "main",
        ifExists: true,
      },
      {
        indexName: "idx_blank_guard",
        schema: '""',
        database: "main",
        ifExists: true,
      },
      {
        indexName: "idx_blank_guard",
        db: "",
        database: "main",
        ifExists: true,
      },
      {
        indexName: "idx_blank_guard",
        alias: "",
        db: "main",
        ifExists: true,
      },
    ];
    for (const blankArgs of blankDropOverrides) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_index",
          arguments: blankArgs,
        }),
      );
      expect(mcpRes["success"], `drop_index ${JSON.stringify(blankArgs)}`).toBe(
        false,
      );
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_drop_index")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        DropIndexValidationSchema.safeParse(blankArgs).success,
        `DropIndexValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    const blankListOverrides: Record<string, unknown>[] = [
      { table: "" },
      { table: "   " },
      { table: '""' },
      { table: "", tableName: "orders" },
      { table: "   ", tableName: "orders" },
      { table: '""', tableName: "orders" },
      { name: "", tableName: "orders" },
      { tbl: "", tableName: "orders" },
      { schema: "" },
      { schema: "   " },
      { schema: '""' },
      { table: "orders", schema: "", database: "main" },
      { table: "orders", schema: "   ", database: "main" },
      { table: "orders", schema: '""', database: "main" },
      { table: "orders", db: "", database: "main" },
      { table: "orders", alias: "", db: "main" },
    ];
    for (const blankArgs of blankListOverrides) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_list_triggers",
          arguments: blankArgs,
        }),
      );
      expect(
        mcpRes["success"],
        `list_triggers ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_list_triggers")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        ListTriggersValidationSchema.safeParse(blankArgs).success,
        `ListTriggersValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    // Confirm idx_blank_guard was never dropped and valid canonical + blank alias still passes
    const validBlankAliasList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_triggers",
        arguments: {
          table: "orders",
          tableName: "",
          schema: "main",
          database: "",
        },
      }),
    );
    expect(validBlankAliasList["success"]).toBe(true);
    const listedTriggerNames = (
      Array.isArray(validBlankAliasList["triggers"])
        ? validBlankAliasList["triggers"]
        : []
    ).map((t) => (isRecord(t) ? String(t["name"]) : ""));
    expect(listedTriggerNames).toContain("tr_blank_guard");

    const validBlankAliasDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_index",
        arguments: {
          indexName: "idx_blank_guard",
          name: "",
          schema: "main",
          database: "",
        },
      }),
    );
    expect(validBlankAliasDrop["success"]).toBe(true);
  });

  it("shields Symbol inputs across all DropIndex and ListTriggers registration, post-preprocess, and validation schemas without leaking 'received symbol'", async () => {
    const dropKeys = [
      "indexName",
      "name",
      "index",
      "ifExists",
      "ignoreMissing",
      "schema",
      "database",
      "db",
      "alias",
    ] as const;

    const dropSchemas = [
      DropIndexSchema,
      DropIndexDirectPostPreprocessSchema,
      DropIndexValidationSchema,
      DropIndexCodeModePostPreprocessSchema,
      DropIndexCodeModeValidationSchema,
    ] as const;

    for (const schema of dropSchemas) {
      for (const key of dropKeys) {
        const res = schema.safeParse({ [key]: Symbol("bad") });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const listKeys = [
      "table",
      "tableName",
      "name",
      "tbl",
      "schema",
      "database",
      "db",
      "alias",
      "excludeSystemTriggers",
      "excludeSystem",
      "includeSystemTriggers",
      "includeSystem",
    ] as const;

    const listSchemas = [
      ListTriggersSchema,
      ListTriggersDirectPostPreprocessSchema,
      ListTriggersValidationSchema,
      ListTriggersCodeModePostPreprocessSchema,
      ListTriggersCodeModeValidationSchema,
    ] as const;

    for (const schema of listSchemas) {
      for (const key of listKeys) {
        const res = schema.safeParse({ [key]: Symbol("bad") });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const cmPostSchema of [
      DropIndexCodeModePostPreprocessSchema,
      ListTriggersCodeModePostPreprocessSchema,
    ] as const) {
      for (const wrappedSym of [[Symbol("bad")], new Set([Symbol("bad")])]) {
        const key =
          cmPostSchema === DropIndexCodeModePostPreprocessSchema
            ? "ifExists"
            : "excludeSystemTriggers";
        const res = cmPostSchema.safeParse({ [key]: wrappedSym });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_index");
    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_triggers");

    const dirtySymbolInputs: unknown[] = [
      Symbol("top"),
      { [Symbol("k")]: "orders" },
      [Symbol("arr")],
      new Set([Symbol("set")]),
      new Map<unknown, unknown>([[Symbol("k"), "orders"]]),
      new Map<unknown, unknown>([["indexName", Symbol("v")]]),
      new Map<unknown, unknown>([["table", Symbol("v")]]),
    ];

    for (const bad of dirtySymbolInputs) {
      for (const toolName of ["sqlite_drop_index", "sqlite_list_triggers"]) {
        const directRes = (await directTools.get(toolName)?.(bad)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(directRes.success).toBe(false);
        expect(directRes.code).toBe("VALIDATION_ERROR");
        expect(directRes.error ?? "").not.toMatch(/received symbol/i);
      }

      for (const def of [dropDef, listDef]) {
        const cmRes = (await def?.handler(bad, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 4 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_p4_orders (id INTEGER PRIMARY KEY, sku TEXT UNIQUE NOT NULL, status TEXT NOT NULL) STRICT",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW parity_p4_view AS SELECT id, sku, status FROM parity_p4_orders",
        );
        await adapter.executeWriteQuery(
          "CREATE INDEX idx_parity_p4_status ON parity_p4_orders (status)",
        );
        await adapter.executeWriteQuery(
          "CREATE INDEX idx_parity_p4_cm ON parity_p4_orders (status)",
        );
        await adapter.executeWriteQuery(
          'CREATE INDEX "parity.p4_dot" ON parity_p4_orders (sku)',
        );
        await adapter.executeWriteQuery(
          "CREATE TEMP TABLE parity_p4_temp (id INTEGER PRIMARY KEY, val TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE INDEX temp.idx_parity_p4_temp ON parity_p4_temp (val)",
        );
        await adapter.executeWriteQuery(
          "CREATE TRIGGER tr_parity_p4_ai AFTER INSERT ON parity_p4_orders BEGIN SELECT 1; END",
        );
        await adapter.executeWriteQuery(
          "CREATE TRIGGER tr_parity_p4_io INSTEAD OF INSERT ON parity_p4_view BEGIN SELECT NEW.sku; END",
        );
        await adapter.executeWriteQuery(
          "CREATE TEMP TRIGGER tr_parity_p4_temp AFTER INSERT ON parity_p4_temp BEGIN SELECT NEW.val; END",
        );

        const server = new McpServer({
          name: `schema4-${backend}`,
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
          const listDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_triggers",
              arguments: { table: "parity_p4_orders" },
            }),
          );
          expect(listDirect["success"]).toBe(true);
          expect(listDirect["count"]).toBe(1);

          const listViewDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_triggers",
              arguments: { tableName: "parity_p4_view", schema: "main" },
            }),
          );
          expect(listViewDirect["success"]).toBe(true);
          expect(listViewDirect["count"]).toBe(1);

          const listTempDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_triggers",
              arguments: { database: "temp" },
            }),
          );
          expect(listTempDirect["success"]).toBe(true);
          expect(listTempDirect["count"]).toBe(1);

          const dropDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: {
                indexName: "idx_parity_p4_status",
                ifExists: false,
              },
            }),
          );
          expect(dropDirect["success"]).toBe(true);

          const dropMissingFail = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: { indexName: "idx_parity_p4_status" },
            }),
          );
          expect(dropMissingFail["success"]).toBe(false);
          expect(dropMissingFail["code"]).toBe("INDEX_NOT_FOUND");

          const dropIgnoreMissing = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: {
                index: "idx_parity_p4_status",
                ignoreMissing: true,
              },
            }),
          );
          expect(dropIgnoreMissing["success"]).toBe(true);

          const dropDotted = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: { indexName: '"parity.p4_dot"' },
            }),
          );
          expect(dropDotted["success"]).toBe(true);

          const dropTemp = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: { indexName: "idx_parity_p4_temp", schema: "temp" },
            }),
          );
          expect(dropTemp["success"]).toBe(true);

          const reservedErr = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_index",
              arguments: {
                indexName: "sqlite_autoindex_parity_p4_orders_1",
                ifExists: true,
              },
            }),
          );
          expect(reservedErr["success"]).toBe(false);
          expect(reservedErr["code"]).toBe("RESERVED_NAME");

          const unknownDbErr = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_triggers",
              arguments: { schema: "ghost_db" },
            }),
          );
          expect(unknownDbErr["success"]).toBe(false);
          expect(unknownDbErr["code"]).toBe("DATABASE_NOT_FOUND");

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const listCm = (await api.schema["listTriggers"]?.(
            "main",
            "parity_p4_orders",
          )) as { success: boolean; count: number };
          expect(listCm.success).toBe(true);
          expect(listCm.count).toBe(1);

          const dropCm = (await api.schema["dropIndex"]?.(
            true,
            "main",
            "idx_parity_p4_cm",
          )) as { success: boolean; message?: string };
          expect(dropCm.success).toBe(true);
          expect(dropCm.message).toContain("idx_parity_p4_cm");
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
