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
  DropTriggerSchema,
  DropTriggerValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/schema.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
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
    expect(createTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      createTool?.inputSchema.properties !== undefined
        ? Object.keys(createTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);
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
      timing: " after ",
      event: "update",
      cols: "status, qty",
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
});
