/**
 * Schema Part 5 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_create_trigger` and `sqlite_drop_trigger`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CreateTriggerSchema,
  CreateTriggerValidationSchema,
  CreateTriggerCodeModeValidationSchema,
  DropTriggerSchema,
  DropTriggerValidationSchema,
  DropTriggerCodeModeValidationSchema,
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
    try {
      const parsed: unknown = JSON.parse(match?.[1] ?? raw);
      if (isRecord(parsed)) return parsed;
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

describe("Schema Tools Part 5 (Create Trigger & Drop Trigger MCP Contract)", () => {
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

    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, sku TEXT NOT NULL, status TEXT NOT NULL, qty INTEGER NOT NULL, updated_count INTEGER NOT NULL DEFAULT 0) STRICT",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE audit_log (id INTEGER PRIMARY KEY, event_type TEXT NOT NULL, tier TEXT NOT NULL, qty_delta INTEGER NOT NULL) STRICT",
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
      "CREATE TRIGGER ggs_orders_geom BEFORE INSERT ON orders BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER usr_trig_on_sys_tbl BEFORE INSERT ON spatial_ref_sys BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE docs_fts_segments (blockid INTEGER PRIMARY KEY, block BLOB)",
    );
    await adapter.executeWriteQuery(
      "CREATE TRIGGER trig_shadow_fts_segments AFTER INSERT ON docs_fts_segments BEGIN SELECT 1; END",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE bounds_rtree USING rtree(id, minX, maxX, minY, maxY)",
    );

    directTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
    }

    mcpServer = new McpServer({ name: "test-schema-part5", version: "1.0.0" });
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
    expect(CreateTriggerSchema._zod.def.type).toBe("object");
    expect(DropTriggerSchema._zod.def.type).toBe("object");

    const createJson = z.toJSONSchema(CreateTriggerSchema, { io: "input" });
    assertNoDefaultOrNullSchema(createJson);
    expect(createJson.type).toBe("object");
    expect(createJson.additionalProperties).toBe(false);
    expect(createJson.required).toBeUndefined();

    const expectedCreateProps = [
      "action", "alias", "body", "col", "cols", "column", "columns",
      "condition", "database", "db", "event", "forEachRow", "ifNotExists",
      "name", "schema", "sql", "statement", "statements", "table",
      "tableName", "tbl", "temp", "temporary", "timing", "trigger",
      "triggerName", "updateColumns", "when", "whenClause", "where",
      "whereClause",
    ];
    expect(
      createJson.properties !== undefined
        ? Object.keys(createJson.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);
    if (isRecord(createJson.properties)) {
      for (const propVal of Object.values(createJson.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe("string");
      }
    }

    const dropJson = z.toJSONSchema(DropTriggerSchema, { io: "input" });
    assertNoDefaultOrNullSchema(dropJson);
    expect(dropJson.type).toBe("object");
    expect(dropJson.additionalProperties).toBe(false);
    expect(dropJson.required).toBeUndefined();

    const expectedDropProps = [
      "alias", "database", "db", "ifExists", "ignoreMissing",
      "name", "schema", "target", "trigger", "triggerName",
    ];
    expect(
      dropJson.properties !== undefined
        ? Object.keys(dropJson.properties).sort()
        : [],
    ).toEqual(expectedDropProps);
    if (isRecord(dropJson.properties)) {
      for (const propVal of Object.values(dropJson.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe("string");
      }
    }

    const listResult = await client.listTools();
    const createTool = listResult.tools.find((t) => t.name === "sqlite_create_trigger");
    const dropTool = listResult.tools.find((t) => t.name === "sqlite_drop_trigger");
    assertNoDefaultOrNullSchema(createTool?.inputSchema);
    expect(createTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      createTool?.inputSchema.properties !== undefined
        ? Object.keys(createTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);
    assertNoDefaultOrNullSchema(dropTool?.inputSchema);
    expect(dropTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      dropTool?.inputSchema.properties !== undefined
        ? Object.keys(dropTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedDropProps);
  });

  it("should preserve alias resolution and boolean flags across pre-parse + validation schemas", () => {
    const createPre = CreateTriggerSchema.parse({
      triggerName: "trg_alias_check",
      tableName: "orders",
      timing: "AFTER",
      event: "UPDATE",
      cols: ["status", "qty"],
      whereClause: "NEW.qty > OLD.qty",
      action: "SELECT 1;",
      temp: true,
      ifNotExists: false,
      database: "temp",
      name: null,
      table: null,
      body: null,
      columns: null,
      whenClause: null,
      temporary: null,
      schema: null,
    });
    const createFinal = CreateTriggerValidationSchema.parse(createPre);
    expect(createFinal).toMatchObject({
      name: "trg_alias_check",
      table: "orders",
      timing: "AFTER",
      event: "UPDATE",
      columns: ["status", "qty"],
      whenClause: "NEW.qty > OLD.qty",
      body: "SELECT 1;",
      temporary: true,
      ifNotExists: false,
      forEachRow: true,
      schema: "temp",
    });

    const dropPre = DropTriggerSchema.parse({
      target: "trg_alias_check",
      ignoreMissing: true,
      db: "temp",
      name: null,
      ifExists: null,
      schema: null,
    });
    expect(DropTriggerValidationSchema.parse(dropPre)).toMatchObject({
      name: "trg_alias_check",
      ifExists: true,
      schema: "temp",
    });
  });

  it("should create, fire, and drop BEFORE/AFTER/INSTEAD OF/TEMP/dotted triggers with < and > operators via MCP", async () => {
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_orders_reject_neg",
          table: "orders",
          timing: "BEFORE",
          event: "INSERT",
          whenClause: "NEW.qty < 0",
          body: "SELECT RAISE(ABORT, 'Negative quantity prohibited');",
          ifNotExists: false,
        })
      )["success"],
    ).toBe(true);

    await expect(
      adapter.executeWriteQuery(
        "INSERT INTO orders (id, sku, status, qty) VALUES (1, 'A1', 'new', -5)",
      ),
    ).rejects.toThrow(/Negative quantity prohibited/);

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          triggerName: "trg_orders_after_ins",
          tableName: "orders",
          timing: "AFTER",
          event: "INSERT",
          when: "NEW.qty > 0",
          action:
            "INSERT INTO audit_log (event_type, tier, qty_delta) VALUES ('INSERT', CASE WHEN NEW.qty >= 10 THEN 'bulk' ELSE 'std' END, NEW.qty); UPDATE orders SET updated_count = updated_count + 1 WHERE id = NEW.id;",
        })
      )["success"],
    ).toBe(true);

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_orders_upd_of",
          table: "orders",
          timing: "AFTER",
          event: "UPDATE",
          columns: ["status", "qty"],
          whenClause: "NEW.qty > OLD.qty OR NEW.status != OLD.status",
          body: "INSERT INTO audit_log (event_type, tier, qty_delta) VALUES ('UPDATE', CASE WHEN NEW.qty >= 10 THEN 'bulk' ELSE 'std' END, NEW.qty - OLD.qty);",
        })
      )["success"],
    ).toBe(true);

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_v_orders_ins",
          table: "v_orders",
          timing: "INSTEAD OF",
          event: "INSERT",
          body: "INSERT INTO orders (id, sku, status, qty) VALUES (NEW.id, NEW.sku, NEW.status, NEW.qty);",
        })
      )["success"],
    ).toBe(true);

    await adapter.executeWriteQuery(
      "INSERT INTO v_orders (id, sku, status, qty) VALUES (1, 'SKU-1', 'open', 4)",
    );
    await adapter.executeWriteQuery(
      "UPDATE orders SET qty = 12, status = 'shipped' WHERE id = 1",
    );
    const auditRows = await adapter.executeReadQuery(
      "SELECT event_type, tier, qty_delta FROM audit_log ORDER BY id",
    );
    expect(auditRows.rows).toEqual([
      { event_type: "INSERT", tier: "std", qty_delta: 4 },
      { event_type: "UPDATE", tier: "bulk", qty_delta: 8 },
    ]);

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_temp_del",
          table: "orders",
          timing: "BEFORE",
          event: "DELETE",
          temp: true,
          body: "INSERT INTO audit_log (event_type, tier, qty_delta) VALUES ('DELETE', 'temp', -OLD.qty);",
        })
      )["success"],
    ).toBe(true);

    // Unquoted unknown prefix is DATABASE_NOT_FOUND; quoted literal dotted trigger succeeds
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "dot.trig",
          table: '"dot.orders"',
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("DATABASE_NOT_FOUND");

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: '"dot.trig"',
          table: '"dot.orders"',
          timing: "AFTER",
          event: "INSERT",
          ifNotExists: true,
          body: "SELECT 1;",
        })
      )["success"],
    ).toBe(true);

    const idemRes = await callMcp("sqlite_create_trigger", {
      name: '"dot.trig"',
      table: '"dot.orders"',
      timing: "AFTER",
      event: "INSERT",
      ifNotExists: true,
      body: "SELECT 1;",
    });
    expect(idemRes["success"]).toBe(true);
    expect(String(idemRes["message"])).toContain("already exists");

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_orders_reject_neg",
          table: "orders",
          event: "INSERT",
          body: "SELECT 1;",
          ifNotExists: false,
        })
      )["code"],
    ).toBe("TRIGGER_ALREADY_EXISTS");

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_orders_reject_neg",
          table: "audit_log",
          event: "INSERT",
          body: "SELECT 1;",
          ifNotExists: true,
        })
      )["code"],
    ).toBe("TRIGGER_EXISTS_ON_DIFFERENT_TABLE");

    expect((await callMcp("sqlite_drop_trigger", { name: '"dot.trig"' }))["success"]).toBe(true);
    expect(
      (await callMcp("sqlite_drop_trigger", { triggerName: "trg_temp_del", schema: "temp" }))["success"],
    ).toBe(true);
    expect(
      (await callMcp("sqlite_drop_trigger", { name: "trg_does_not_exist", ifExists: false }))["code"],
    ).toBe("TRIGGER_NOT_FOUND");
    expect(
      (await callMcp("sqlite_drop_trigger", { trigger: "trg_does_not_exist", ignoreMissing: true }))["success"],
    ).toBe(true);
  });

  it("should enforce system, shadow, reserved, SQLite limitation, and unsafe body guards across create_trigger and drop_trigger", async () => {
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_bad_instead",
          table: "orders",
          timing: "INSTEAD OF",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("SQLITE_LIMITATION");
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_bad_before_view",
          table: "v_orders",
          timing: "BEFORE",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("SQLITE_LIMITATION");
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "sqlite_internal_trg",
          table: "orders",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("RESERVED_NAME");
    expect(
      (
        await callMcp("sqlite_drop_trigger", {
          name: "sqlite_internal_trg",
          ifExists: true,
        })
      )["code"],
    ).toBe("RESERVED_NAME");

    for (const sysPrefix of [
      "ggs_test_locations_geom",
      "ggd_test_locations_geom",
      "giu_test_locations_geom",
      "gcau_f_geometry_column_insert",
      "iso_metadata_reference_row_id_value_insert",
    ]) {
      expect(
        (
          await callMcp("sqlite_create_trigger", {
            name: sysPrefix,
            table: "orders",
            event: "INSERT",
            body: "SELECT 1;",
          })
        )["code"],
      ).toBe("SYSTEM_TRIGGER_PROTECTED");
      expect(
        (await callMcp("sqlite_drop_trigger", { name: sysPrefix, ifExists: true }))["code"],
      ).toBe("SYSTEM_TRIGGER_PROTECTED");
    }

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "usr_trig_2",
          table: "spatial_ref_sys",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("SYSTEM_TABLE_PROTECTED");
    expect(
      (await callMcp("sqlite_drop_trigger", { name: "usr_trig_on_sys_tbl", ifExists: true }))["code"],
    ).toBe("SYSTEM_TRIGGER_PROTECTED");

    for (const shadowTable of ["docs_fts_data", "bounds_rtree_node"]) {
      expect(
        (
          await callMcp("sqlite_create_trigger", {
            name: "trg_on_shadow",
            table: shadowTable,
            event: "INSERT",
            body: "SELECT 1;",
          })
        )["code"],
      ).toBe("SHADOW_TABLE_PROTECTED");
    }
    expect(
      (await callMcp("sqlite_drop_trigger", { name: "trig_shadow_fts_segments", ifExists: true }))["code"],
    ).toBe("SHADOW_TABLE_PROTECTED");

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_no_tbl",
          table: "nonexistent_table",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("TABLE_NOT_FOUND");
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_no_col",
          table: "orders",
          event: "UPDATE",
          columns: ["missing_col"],
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("COLUMN_NOT_FOUND");
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_no_db",
          table: "orders",
          schema: "missing_db",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("DATABASE_NOT_FOUND");
    expect(
      (await callMcp("sqlite_drop_trigger", { name: "any_trig", schema: "missing_db", ifExists: true }))["code"],
    ).toBe("DATABASE_NOT_FOUND");
    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_bad_old",
          table: "orders",
          event: "INSERT",
          whenClause: "OLD.qty > 0",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("INVALID_TRIGGER_REFERENCE");

    for (const unsafeBody of [
      "DROP TABLE audit_log;",
      "PRAGMA writable_schema = 1;",
      "ATTACH DATABASE ':memory:' AS rogue;",
    ]) {
      expect(
        (
          await callMcp("sqlite_create_trigger", {
            name: "trg_unsafe_body",
            table: "orders",
            event: "INSERT",
            body: unsafeBody,
          })
        )["success"],
      ).toBe(false);
    }
  });

  it("should return structured VALIDATION_ERROR for empty args, unknown keys, whitespace names, and non-plain objects", async () => {
    const emptyCreate = await client.callTool({ name: "sqlite_create_trigger", arguments: {} });
    expect(emptyCreate.isError).not.toBe(true);
    expect(extractToolPayload(emptyCreate)["code"]).toBe("VALIDATION_ERROR");

    const emptyDrop = await client.callTool({ name: "sqlite_drop_trigger", arguments: {} });
    expect(emptyDrop.isError).not.toBe(true);
    expect(extractToolPayload(emptyDrop)["code"]).toBe("VALIDATION_ERROR");

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "   ",
          table: "orders",
          event: "INSERT",
          body: "SELECT 1;",
        })
      )["code"],
    ).toBe("VALIDATION_ERROR");
    expect((await callMcp("sqlite_drop_trigger", { name: "   " }))["code"]).toBe(
      "VALIDATION_ERROR",
    );

    expect(
      (
        await callMcp("sqlite_create_trigger", {
          name: "trg_unknown",
          table: "orders",
          event: "INSERT",
          body: "SELECT 1;",
          extraUnknownKey: true,
        })
      )["code"],
    ).toBe("VALIDATION_ERROR");
    expect(
      (await callMcp("sqlite_drop_trigger", { name: "trg_unknown", extraUnknownKey: true }))["code"],
    ).toBe("VALIDATION_ERROR");

    for (const bad of [new Date(), /regex/, new Uint8Array([1, 2, 3]), new ArrayBuffer(4)]) {
      const createBad = await directTools.get("sqlite_create_trigger")?.(bad);
      expect(isRecord(createBad) && createBad["code"]).toBe("VALIDATION_ERROR");
      const dropBad = await directTools.get("sqlite_drop_trigger")?.(bad);
      expect(isRecord(dropBad) && dropBad["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("should normalize padded quoted trigger, table, and schema identifiers in create_trigger and drop_trigger", async () => {
    const createOuterQuoted = await callMcp("sqlite_create_trigger", {
      name: ' "main._tmp_pad_tr_outer" ',
      table: ' "main"."orders" ',
      schema: ' "main" ',
      timing: "AFTER",
      event: "INSERT",
      body: "INSERT INTO audit_log(event_type, tier, qty_delta) VALUES ('pad_ins', NEW.sku, NEW.qty);",
    });
    expect(createOuterQuoted["success"]).toBe(true);
    expect(String(createOuterQuoted["sql"])).toContain('"main"."_tmp_pad_tr_outer"');
    expect(String(createOuterQuoted["sql"])).toContain('"main"."orders"');

    const outerCheck = await adapter.executeReadQuery(
      "SELECT name, tbl_name FROM sqlite_master WHERE type='trigger' AND name = ?",
      ["_tmp_pad_tr_outer"],
    );
    expect(outerCheck.rows?.length).toBe(1);

    await adapter.executeWriteQuery(
      "INSERT INTO orders (id, sku, status, qty) VALUES (901, 'PAD-SKU', 'new', 3)",
    );
    const auditRes = await adapter.executeReadQuery(
      "SELECT event_type, tier, qty_delta FROM audit_log WHERE tier = 'PAD-SKU'",
    );
    expect(auditRes.rows).toEqual([{ event_type: "pad_ins", tier: "PAD-SKU", qty_delta: 3 }]);

    const createPaddedSingle = await callMcp("sqlite_create_trigger", {
      name: ' "_tmp_pad_tr_single" ',
      table: ' "dot.orders" ',
      timing: "BEFORE",
      event: "UPDATE",
      columns: ["val"],
      body: "SELECT 1;",
    });
    expect(createPaddedSingle["success"]).toBe(true);
    expect(String(createPaddedSingle["sql"])).toContain('"_tmp_pad_tr_single"');
    expect(String(createPaddedSingle["sql"])).toContain('"dot.orders"');

    const singleCheck = await adapter.executeReadQuery(
      "SELECT name, tbl_name FROM sqlite_master WHERE type='trigger' AND name = ?",
      ["_tmp_pad_tr_single"],
    );
    expect(singleCheck.rows?.length).toBe(1);

    const reservedCreate = await callMcp("sqlite_create_trigger", {
      name: ' "main.sqlite_pad" ',
      table: "orders",
      event: "INSERT",
      body: "SELECT 1;",
    });
    expect(reservedCreate["code"]).toBe("RESERVED_NAME");

    const reservedDrop = await callMcp("sqlite_drop_trigger", {
      name: ' "main.sqlite_pad" ',
      ifExists: true,
    });
    expect(reservedDrop["code"]).toBe("RESERVED_NAME");

    const systemDrop = await callMcp("sqlite_drop_trigger", {
      name: ' "main.ggs_pad" ',
      ifExists: true,
    });
    expect(systemDrop["code"]).toBe("SYSTEM_TRIGGER_PROTECTED");

    const mismatchDrop = await callMcp("sqlite_drop_trigger", {
      name: ' "temp._tmp_pad_tr_outer" ',
      schema: ' "main" ',
      ifExists: true,
    });
    expect(mismatchDrop["code"]).toBe("VALIDATION_ERROR");

    const dropOuter = await callMcp("sqlite_drop_trigger", {
      name: ' "main._tmp_pad_tr_outer" ',
      schema: ' "main" ',
    });
    expect(dropOuter["success"]).toBe(true);

    const dropSingle = await callMcp("sqlite_drop_trigger", {
      name: ' "main"."_tmp_pad_tr_single" ',
      schema: ' "main" ',
    });
    expect(dropSingle["success"]).toBe(true);

    const remaining = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND name IN ('_tmp_pad_tr_outer', '_tmp_pad_tr_single')",
    );
    expect(remaining.rows?.length ?? 0).toBe(0);
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true on create_trigger and drop_trigger", async () => {
    await adapter.executeWriteQuery(
      "CREATE TRIGGER tr_direct_drop_guard AFTER INSERT ON orders BEGIN SELECT 1; END",
    );

    // Direct MCP does NOT swap (name, schema), (table, schema), table.schema, or turn whenClause into schema
    const directSwapCreateName = await callMcp("sqlite_create_trigger", {
      name: "main",
      table: "orders",
      schema: "tr_should_not_swap_name",
      event: "INSERT",
      body: "SELECT 1;",
    });
    expect(directSwapCreateName["success"]).toBe(false);
    expect(directSwapCreateName["code"]).toBe("DATABASE_NOT_FOUND");

    const directSwapCreateTbl = await callMcp("sqlite_create_trigger", {
      name: "tr_should_not_swap_tbl",
      table: "main",
      schema: "orders",
      event: "INSERT",
      body: "SELECT 1;",
    });
    expect(directSwapCreateTbl["success"]).toBe(false);
    expect(directSwapCreateTbl["code"]).toBe("DATABASE_NOT_FOUND");

    const directWhenMain = await callMcp("sqlite_create_trigger", {
      name: "tr_when_literal_main",
      table: "orders",
      event: "INSERT",
      whenClause: "main",
      body: "SELECT 1;",
    });
    expect(directWhenMain["success"]).toBe(true);
    expect(String(directWhenMain["sql"])).toContain("WHEN main");
    expect(String(directWhenMain["sql"])).not.toContain(
      '"main"."tr_when_literal_main"',
    );
    await expect(
      adapter.executeWriteQuery(
        "INSERT INTO orders (id, sku, status, qty) VALUES (999, 'W1', 'new', 1)",
      ),
    ).rejects.toThrow(/Column 'main' not found/);
    await callMcp("sqlite_drop_trigger", { name: "tr_when_literal_main" });

    const directDottedSwapTbl = await callMcp("sqlite_create_trigger", {
      name: "tr_dotted_swap_tbl",
      table: "orders.main",
      event: "INSERT",
      body: "SELECT 1;",
    });
    expect(directDottedSwapTbl["success"]).toBe(false);
    expect(directDottedSwapTbl["code"]).toBe("DATABASE_NOT_FOUND");

    const directCsvColElem = await callMcp("sqlite_create_trigger", {
      name: "tr_csv_elem_direct",
      table: "orders",
      event: "UPDATE",
      columns: ["status, qty"],
      body: "SELECT 1;",
    });
    expect(directCsvColElem["success"]).toBe(false);
    expect(directCsvColElem["code"]).toBe("COLUMN_NOT_FOUND");

    const directSwapDrop = await callMcp("sqlite_drop_trigger", {
      name: "main",
      schema: "tr_direct_drop_guard",
    });
    expect(directSwapDrop["success"]).toBe(false);
    expect(directSwapDrop["code"]).toBe("DATABASE_NOT_FOUND");

    const directDisambigDrop = await callMcp("sqlite_drop_trigger", {
      name: "no_such_schema",
      schema: "tr_direct_drop_guard",
    });
    expect(directDisambigDrop["success"]).toBe(false);
    expect(directDisambigDrop["code"]).toBe("DATABASE_NOT_FOUND");
    expect(
      isRecord(directDisambigDrop["details"]) &&
        directDisambigDrop["details"]["resourceName"],
    ).toBe("tr_direct_drop_guard");

    // Direct MCP rejects snake_case aliases, string/numeric booleans, lowercase/underscored enums, and string/Set columns
    for (const badDirectCreate of [
      { trigger_name: "tr_s1", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "tr_s2", table_name: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "tr_s3", table: "orders", event: "UPDATE", update_columns: ["status"], body: "SELECT 1;" },
      { name: "tr_s4", table: "orders", event: "INSERT", when_clause: "NEW.qty > 0", body: "SELECT 1;" },
      { name: "tr_s5", table: "orders", event: "INSERT", if_not_exists: true, body: "SELECT 1;" },
      { name: "tr_s6", table: "orders", event: "INSERT", for_each_row: true, body: "SELECT 1;" },
      { name: "tr_s7", table: "orders", timing: " after ", event: "INSERT", body: "SELECT 1;" },
      { name: "tr_s8", table: "orders", timing: "instead_of", event: "INSERT", body: "SELECT 1;" },
      { name: "tr_s9", table: "orders", event: "insert", body: "SELECT 1;" },
      { name: "tr_s10", table: "orders", event: "UPDATE", columns: "status, qty", body: "SELECT 1;" },
      { name: "tr_s11", table: "orders", event: "UPDATE", columns: '["status"]', body: "SELECT 1;" },
      { name: "tr_s12", table: "orders", event: "INSERT", temporary: "yes", body: "SELECT 1;" },
      { name: "tr_s13", table: "orders", event: "INSERT", temp: 1, body: "SELECT 1;" },
      { name: "tr_s14", table: "orders", event: "INSERT", ifNotExists: "true", body: "SELECT 1;" },
      { name: "tr_s15", table: "orders", event: "INSERT", forEachRow: 0, body: "SELECT 1;" },
      { name: ["tr_s16"], table: "orders", event: "INSERT", body: "SELECT 1;" },
    ]) {
      const mcpRes = await callMcp("sqlite_create_trigger", badDirectCreate);
      expect(mcpRes["success"], JSON.stringify(badDirectCreate)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectCreate)).toBe("VALIDATION_ERROR");
    }

    for (const badDirectDrop of [
      { trigger_name: "tr_direct_drop_guard" },
      { name: "tr_direct_drop_guard", if_exists: true },
      { name: "tr_direct_drop_guard", ignore_missing: true },
      { name: "tr_direct_drop_guard", ifExists: "true" },
      { name: "tr_direct_drop_guard", ifExists: "yes" },
      { name: "tr_direct_drop_guard", ifExists: 1 },
      { name: "tr_direct_drop_guard", ignoreMissing: "on" },
      { name: ["tr_direct_drop_guard"] },
    ]) {
      const mcpRes = await callMcp("sqlite_drop_trigger", badDirectDrop);
      expect(mcpRes["success"], JSON.stringify(badDirectDrop)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectDrop)).toBe("VALIDATION_ERROR");
    }

    const undefCreate = await directTools.get("sqlite_create_trigger")?.(undefined);
    expect(isRecord(undefCreate) && undefCreate["success"]).toBe(false);
    expect(isRecord(undefCreate) && undefCreate["code"]).toBe("VALIDATION_ERROR");

    const undefDrop = await directTools.get("sqlite_drop_trigger")?.(undefined);
    expect(isRecord(undefDrop) && undefDrop["success"]).toBe(false);
    expect(isRecord(undefDrop) && undefDrop["code"]).toBe("VALIDATION_ERROR");

    const dirtyArr = Object.assign(["tr_p"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["tr_p"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["name", "tr_p"]]), { extra: 1 });
    const symObj: Record<string | symbol, unknown> = { [Symbol("k")]: 1 };
    const protoObj = JSON.parse(
      '{"name":"tr_p","table":"orders","event":"INSERT","body":"SELECT 1;","__proto__":{"polluted":true}}',
    ) as unknown;

    for (const badObj of [
      null,
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ name: "tr_p", table: "orders", event: "INSERT", body: "SELECT 1;" }),
      symObj,
      protoObj,
      dirtyArr,
      dirtySet,
      dirtyMap,
      new Map([["name", "tr_p"]]),
      new Set(["tr_p"]),
      ["tr_p"],
    ]) {
      for (const toolName of ["sqlite_create_trigger", "sqlite_drop_trigger"]) {
        const res = (await directTools.get(toolName)?.(badObj)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    }

    // Code Mode retains full positional/swapped/container/string-boolean/CSV/lowercase flexibility
    const cmParsedCreate = CreateTriggerCodeModeValidationSchema.parse({
      trigger_name: "tr_cm_schema",
      table_name: "orders",
      timing: " after ",
      event: "update",
      cols: "status, qty",
      where_clause: "NEW.qty > OLD.qty",
      action: "SELECT 1;",
      temp: "yes",
      if_not_exists: 0n,
      for_each_row: "on",
    });
    expect(cmParsedCreate).toMatchObject({
      name: "tr_cm_schema",
      table: "orders",
      timing: "AFTER",
      event: "UPDATE",
      columns: ["status", "qty"],
      whenClause: "NEW.qty > OLD.qty",
      body: "SELECT 1;",
      temporary: true,
      ifNotExists: false,
      forEachRow: true,
    });

    const cmParsedDrop = DropTriggerCodeModeValidationSchema.parse({
      trigger_name: "tr_cm_schema",
      if_exists: "yes",
    });
    expect(cmParsedDrop.name).toBe("tr_cm_schema");
    expect(cmParsedDrop.ifExists).toBe(true);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmCreate = (await api.schema["createTrigger"]?.(
      "tr_cm_api",
      "orders",
      "after",
      "update",
      "SELECT NEW.qty;",
      new Set(["status, qty"]),
      "NEW.qty > 0",
      "yes",
      "no",
    )) as { success: boolean; sql?: string };
    expect(cmCreate.success).toBe(true);
    expect(cmCreate.sql).toContain('UPDATE OF "status", "qty"');
    expect(cmCreate.sql).toContain("WHEN NEW.qty > 0");

    const cmDropSwapped = (await api.schema["dropTrigger"]?.({
      name: "main",
      schema: "tr_direct_drop_guard",
      ifExists: "yes",
    })) as { success: boolean };
    expect(cmDropSwapped.success).toBe(true);

    // Dirty containers, Symbols, and own __proto__ are still rejected in Code Mode
    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_trigger");
    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_trigger");
    for (const dirtyCm of [dirtyArr, dirtySet, dirtyMap, protoObj, symObj]) {
      const r1 = (await createDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(r1.success).toBe(false);
      expect(r1.code).toBe("VALIDATION_ERROR");

      const r2 = (await dropDef?.handler(dirtyCm, {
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
      "CREATE TRIGGER tr_blank_guard AFTER INSERT ON orders BEGIN SELECT 1; END",
    );

    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("name", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = {
      name: "tr_blank_guard",
      table: "orders",
      event: "INSERT",
      body: "SELECT 1;",
    };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = {
      name: "tr_blank_guard",
      table: "orders",
      event: "INSERT",
      body: "SELECT 1;",
    };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["name", "tr_blank_guard"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "tr_blank_guard";
      },
    }) as unknown;

    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_trigger");
    const dropDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_drop_trigger");

    for (const badInput of [
      null,
      undefined,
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
      { name: Number.NaN, table: "orders", event: "INSERT", body: "SELECT 1;" },
      {
        name: Number.POSITIVE_INFINITY,
        table: "orders",
        event: "INSERT",
        body: "SELECT 1;",
      },
      { name: 1n, table: "orders", event: "INSERT", body: "SELECT 1;" },
      {
        name: { nested: Number.NaN },
        table: "orders",
        event: "INSERT",
        body: "SELECT 1;",
      },
      { name: Number.NaN },
      { name: Number.POSITIVE_INFINITY },
      { name: 1n },
      { name: { nested: Number.NaN } },
    ]) {
      for (const toolName of ["sqlite_create_trigger", "sqlite_drop_trigger"]) {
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
        CreateTriggerValidationSchema,
        DropTriggerValidationSchema,
        CreateTriggerCodeModeValidationSchema,
        DropTriggerCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      for (const def of [createDef, dropDef]) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP rejects BigInt booleans without symbol leaks while Code Mode coerces BigInt booleans
    const directBigIntCreate = (await directTools.get("sqlite_create_trigger")?.({
      name: "trg_bigint_direct",
      table: "orders",
      event: "INSERT",
      body: "SELECT 1;",
      temporary: 1n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntCreate.success).toBe(false);
    expect(directBigIntCreate.code).toBe("VALIDATION_ERROR");
    expect(directBigIntCreate.error ?? "").not.toMatch(/received symbol/i);

    const directBigIntDrop = (await directTools.get("sqlite_drop_trigger")?.({
      name: "tr_blank_guard",
      ifExists: 1n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntDrop.success).toBe(false);
    expect(directBigIntDrop.code).toBe("VALIDATION_ERROR");
    expect(directBigIntDrop.error ?? "").not.toMatch(/received symbol/i);

    const cmBigIntCreate = (await createDef?.handler(
      {
        name: "trg_bigint_cm",
        table: "orders",
        event: "INSERT",
        body: "SELECT 1;",
        temporary: 1n,
        ifNotExists: 1n,
        forEachRow: 1n,
      },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean };
    expect(cmBigIntCreate.success).toBe(true);

    const cmBigIntDrop = (await dropDef?.handler(
      { name: "trg_bigint_cm", schema: "temp", ifExists: 1n },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean };
    expect(cmBigIntDrop.success).toBe(true);

    // Blank canonical and blank alias overrides must be rejected in Direct MCP without overwriting
    const blankCreateOverrides: Record<string, unknown>[] = [
      { name: "", triggerName: "trg_blank_1", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "   ", trigger: "trg_blank_2", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: '""', triggerName: "trg_blank_3", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { trigger: "", triggerName: "trg_blank_4", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { triggerName: "", trigger: "trg_blank_5", table: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "trg_blank_6", table: "", tableName: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "trg_blank_7", table: "   ", tableName: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "trg_blank_8", table: '""', tableName: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "trg_blank_9", tbl: "", tableName: "orders", event: "INSERT", body: "SELECT 1;" },
      { name: "trg_blank_10", table: "orders", event: "UPDATE", columns: [], updateColumns: ["status"], body: "SELECT 1;" },
      { name: "trg_blank_11", table: "orders", event: "UPDATE", cols: [], column: ["status"], body: "SELECT 1;" },
      { name: "trg_blank_12", table: "orders", event: "UPDATE", cols: ["status"], column: [], body: "SELECT 1;" },
      { name: "trg_blank_13", table: "orders", event: "UPDATE", columns: [""], cols: ["status"], body: "SELECT 1;" },
      { name: "trg_blank_14", table: "orders", event: "UPDATE", columns: ['""'], body: "SELECT 1;" },
      { name: "trg_blank_15", table: "orders", event: "INSERT", schema: "", database: "main", body: "SELECT 1;" },
      { name: "trg_blank_16", table: "orders", event: "INSERT", schema: '""', database: "main", body: "SELECT 1;" },
      { name: "trg_blank_17", table: "orders", event: "INSERT", db: "", database: "main", body: "SELECT 1;" },
      { name: "trg_blank_18", table: "orders", event: "INSERT", body: "", action: "SELECT 1;" },
      { name: "trg_blank_19", table: "orders", event: "INSERT", body: "   ", sql: "SELECT 1;" },
      { name: "trg_blank_20", table: "orders", event: "INSERT", action: "", statement: "SELECT 1;" },
      { name: "trg_blank_21", table: "orders", event: "INSERT", body: "SELECT 1;", whenClause: "", when: "NEW.qty > 0" },
      { name: "trg_blank_22", table: "orders", event: "INSERT", body: "SELECT 1;", whenClause: "   ", when: "NEW.qty > 0" },
      { name: "trg_blank_23", table: "orders", event: "INSERT", body: "SELECT 1;", when: "", whereClause: "NEW.qty > 0" },
      { name: "trg_blank_24", table: "orders", event: "INSERT", body: "SELECT 1;", whenClause: "" },
    ];
    for (const blankArgs of blankCreateOverrides) {
      const mcpRes = await callMcp("sqlite_create_trigger", blankArgs);
      expect(mcpRes["success"], `create_trigger ${JSON.stringify(blankArgs)}`).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_create_trigger")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        CreateTriggerValidationSchema.safeParse(blankArgs).success,
        `CreateTriggerValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    const blankDropOverrides: Record<string, unknown>[] = [
      { name: "" },
      { name: "   " },
      { name: '""' },
      { name: "", triggerName: "tr_blank_guard", ifExists: true },
      { name: "   ", trigger: "tr_blank_guard", ifExists: true },
      { name: '""', target: "tr_blank_guard", ifExists: true },
      { trigger: "", target: "tr_blank_guard", ifExists: true },
      { triggerName: "", trigger: "tr_blank_guard", ifExists: true },
      { triggerName: "", target: "tr_blank_guard", ifExists: true },
      { name: "tr_blank_guard", schema: "", ifExists: true },
      { name: "tr_blank_guard", schema: "   ", ifExists: true },
      { name: "tr_blank_guard", schema: '""', ifExists: true },
      { name: "tr_blank_guard", schema: "", database: "main", ifExists: true },
      { name: "tr_blank_guard", schema: "   ", database: "main", ifExists: true },
      { name: "tr_blank_guard", schema: '""', database: "main", ifExists: true },
      { name: "tr_blank_guard", db: "", database: "main", ifExists: true },
      { name: "tr_blank_guard", alias: "", db: "main", ifExists: true },
    ];
    for (const blankArgs of blankDropOverrides) {
      const mcpRes = await callMcp("sqlite_drop_trigger", blankArgs);
      expect(mcpRes["success"], `drop_trigger ${JSON.stringify(blankArgs)}`).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_drop_trigger")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        DropTriggerValidationSchema.safeParse(blankArgs).success,
        `DropTriggerValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    // Confirm no blank-override trigger was created, tr_blank_guard was never dropped, and valid canonical + blank alias still passes
    const existingTriggers = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='trigger'",
    );
    const existingNames = (existingTriggers.rows ?? []).map((r) =>
      String(r["name"]),
    );
    expect(existingNames.some((n) => n.startsWith("trg_blank_"))).toBe(false);
    expect(existingNames).toContain("tr_blank_guard");

    const validBlankAliasCreate = await callMcp("sqlite_create_trigger", {
      name: "trg_valid_blank_alias",
      triggerName: "",
      table: "orders",
      tableName: "",
      event: "UPDATE",
      columns: ["status"],
      cols: [],
      schema: "main",
      database: "",
      whenClause: "NEW.qty > 0",
      when: "",
      body: "SELECT 1;",
      action: "",
    });
    expect(validBlankAliasCreate["success"]).toBe(true);

    const validBlankAliasDrop = await callMcp("sqlite_drop_trigger", {
      name: "trg_valid_blank_alias",
      triggerName: "",
      schema: "main",
      database: "",
    });
    expect(validBlankAliasDrop["success"]).toBe(true);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 5 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_p5_orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, qty INTEGER NOT NULL) STRICT",
        );

        const server = new McpServer({
          name: `schema5-${backend}`,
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
          const createDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_create_trigger",
              arguments: {
                name: "tr_parity_p5_direct",
                table: "parity_p5_orders",
                timing: "AFTER",
                event: "UPDATE",
                columns: ["status"],
                whenClause: "NEW.qty > 0",
                body: "SELECT NEW.status;",
              },
            }),
          );
          expect(createDirect["success"]).toBe(true);
          expect(String(createDirect["sql"])).toContain('UPDATE OF "status"');

          const dropDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_drop_trigger",
              arguments: { name: "tr_parity_p5_direct", ifExists: false },
            }),
          );
          expect(dropDirect["success"]).toBe(true);

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const createCm = (await api.schema["createTrigger"]?.(
            "tr_parity_p5_cm",
            "parity_p5_orders",
            "AFTER",
            "INSERT",
            "SELECT NEW.id;",
          )) as { success: boolean; sql?: string };
          expect(createCm.success).toBe(true);
          expect(createCm.sql).toContain('"tr_parity_p5_cm"');

          const dropCm = (await api.schema["dropTrigger"]?.(
            true,
            "main",
            "tr_parity_p5_cm",
          )) as { success: boolean; message?: string };
          expect(dropCm.success).toBe(true);
          expect(dropCm.message).toContain("tr_parity_p5_cm");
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
