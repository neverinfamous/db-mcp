/**
 * Schema Part 2 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_describe_table` and `sqlite_drop_table`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse alias idempotency (`tableName`, `name`, `tbl`, `database`, `db`, `alias`, `ignoreMissing`, `null` fallbacks)
 * - `sqlite_describe_table` across regular, `STRICT`, `WITHOUT ROWID`, composite PK, FK, `VIRTUAL`/`STORED` generated columns, views, FTS5/R-Tree, dotted names, and `temp` schema
 * - `sqlite_drop_table` across `ifExists`, `ignoreMissing`, FK parent constraints, view rejection (`VIEW_ALREADY_EXISTS` including `ifExists: true` and `temp` view shadowing `main` table), shadow/system protection, and `DATABASE_NOT_FOUND`
 * - Structured `VALIDATION_ERROR` on unknown keys, empty/whitespace identifiers, and non-plain objects (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  DescribeTableSchema,
  DescribeTableValidationSchema,
  DropTableSchema,
  DropTableValidationSchema,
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

describe("Schema Tools Part 2 (Describe Table & Drop Table MCP Contract)", () => {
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

    await adapter.executeWriteQuery("PRAGMA foreign_keys = ON");
    await adapter.executeWriteQuery(
      "CREATE TABLE parent_entities (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, status TEXT DEFAULT 'active')",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, "my.col" TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_parent_emails AS SELECT id, email FROM parent_entities",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_spatial_demo AS SELECT srid FROM spatial_ref_sys",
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

    mcpServer = new McpServer({ name: "test-schema-part2", version: "1.0.0" });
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
    expect(DescribeTableSchema._zod.def.type).toBe("object");
    expect(DropTableSchema._zod.def.type).toBe("object");

    const describeJsonSchema = z.toJSONSchema(DescribeTableSchema, {
      io: "input",
    });
    expect(describeJsonSchema.type).toBe("object");
    expect(describeJsonSchema.additionalProperties).toBe(false);
    expect(describeJsonSchema.required).toBeUndefined();

    const expectedDescribeProps = [
      "alias",
      "database",
      "db",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
    ];
    expect(
      describeJsonSchema.properties !== undefined
        ? Object.keys(describeJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedDescribeProps);

    if (isRecord(describeJsonSchema.properties)) {
      for (const propVal of Object.values(describeJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const dropJsonSchema = z.toJSONSchema(DropTableSchema, { io: "input" });
    expect(dropJsonSchema.type).toBe("object");
    expect(dropJsonSchema.additionalProperties).toBe(false);
    expect(dropJsonSchema.required).toBeUndefined();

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

    // Pre-parse idempotency check (ensuring ignoreMissing is not clobbered by ifExists default)
    const preDescribe = DescribeTableSchema.parse({
      table: null,
      tableName: "parent_entities",
      database: "main",
    });
    const finalDescribe = DescribeTableValidationSchema.parse(preDescribe);
    expect(finalDescribe.table).toBe("parent_entities");
    expect(finalDescribe.schema).toBe("main");

    const preDrop = DropTableSchema.parse({
      tbl: "missing_tbl",
      ignoreMissing: true,
      db: "temp",
    });
    const finalDrop = DropTableValidationSchema.parse(preDrop);
    expect(finalDrop.table).toBe("missing_tbl");
    expect(finalDrop.ifExists).toBe(true);
    expect(finalDrop.schema).toBe("temp");

    const listed = await client.listTools();
    const mcpDescribe = listed.tools.find(
      (t) => t.name === "sqlite_describe_table",
    );
    expect(mcpDescribe?.inputSchema.additionalProperties).toBe(false);
    expect(
      mcpDescribe?.inputSchema.properties !== undefined
        ? Object.keys(mcpDescribe.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedDescribeProps);

    const mcpDrop = listed.tools.find((t) => t.name === "sqlite_drop_table");
    expect(mcpDrop?.inputSchema.additionalProperties).toBe(false);
    expect(
      mcpDrop?.inputSchema.properties !== undefined
        ? Object.keys(mcpDrop.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedDropProps);
  });

  it("should describe regular, STRICT/WITHOUT ROWID/generated, dotted, view, FTS5/R-Tree, and temp tables over MCP", async () => {
    await client.callTool({
      name: "sqlite_create_table",
      arguments: {
        table: "composite_gen_tbl",
        strict: true,
        withoutRowid: true,
        primaryKey: ["org_id", "item_code"],
        foreignKeys: [
          {
            column: "org_id",
            targetTable: "parent_entities",
            targetColumn: "id",
            onDelete: "CASCADE",
          },
        ],
        columns: [
          { name: "org_id", type: "INTEGER", nullable: false },
          { name: "item_code", type: "TEXT", nullable: false },
          { name: "qty", type: "INTEGER", nullable: false, defaultValue: 1 },
          { name: "unit_cents", type: "INTEGER", nullable: false },
          {
            name: "subtotal",
            type: "INTEGER",
            generatedAs: "qty * unit_cents",
            generatedType: "VIRTUAL",
          },
          {
            name: "sku_key",
            type: "TEXT",
            generatedAs: "org_id || '-' || item_code",
            generatedType: "STORED",
          },
        ],
      },
    });

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_session_items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
    );

    const regularRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "parent_entities", schema: "main" },
      }),
    );
    expect(regularRes["success"]).toBe(true);
    expect(regularRes["strict"]).toBe(false);
    expect(regularRes["withoutRowid"]).toBe(false);

    const genRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { tableName: "composite_gen_tbl", database: "main" },
      }),
    );
    expect(genRes["success"]).toBe(true);
    expect(genRes["strict"]).toBe(true);
    expect(genRes["withoutRowid"]).toBe(true);
    const cols = Array.isArray(genRes["columns"]) ? genRes["columns"] : [];
    expect(cols).toHaveLength(6);
    for (const col of cols) {
      if (isRecord(col)) {
        for (const v of Object.values(col)) {
          expect(v).not.toBeUndefined();
        }
      }
    }
    const subtotalCol = cols.find(
      (c) => isRecord(c) && c["name"] === "subtotal",
    );
    expect(subtotalCol).toMatchObject({
      name: "subtotal",
      isGenerated: true,
      generatedType: "VIRTUAL",
      generatedExpression: "qty * unit_cents",
    });
    const skuCol = cols.find((c) => isRecord(c) && c["name"] === "sku_key");
    expect(skuCol).toMatchObject({
      name: "sku_key",
      isGenerated: true,
      generatedType: "STORED",
      generatedExpression: "org_id || '-' || item_code",
    });

    for (const dottedArg of ['"dot.table"', "dot.table"]) {
      const dotRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_describe_table",
          arguments: { table: dottedArg },
        }),
      );
      expect(dotRes["success"]).toBe(true);
      const dotCols = Array.isArray(dotRes["columns"]) ? dotRes["columns"] : [];
      expect(dotCols.some((c) => isRecord(c) && c["name"] === "my.col")).toBe(
        true,
      );
    }

    for (const specialTarget of ["v_parent_emails", "docs_fts", "bounds_rtree"]) {
      const res = extractToolPayload(
        await client.callTool({
          name: "sqlite_describe_table",
          arguments: { name: specialTarget },
        }),
      );
      expect(res["success"]).toBe(true);
      expect(Array.isArray(res["columns"]) && res["columns"].length).toBeGreaterThan(0);
    }

    const tempRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { tbl: "temp_session_items", db: "temp" },
      }),
    );
    expect(tempRes["success"]).toBe(true);
  });

  it("should enforce strict validation and structured errors on sqlite_describe_table", async () => {
    const unknownKeyRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "parent_entities", extraUnknownParam: true },
      }),
    );
    expect(unknownKeyRes["success"]).toBe(false);
    expect(unknownKeyRes["code"]).toBe("VALIDATION_ERROR");

    const emptyRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "   " },
      }),
    );
    expect(emptyRes["success"]).toBe(false);
    expect(emptyRes["code"]).toBe("VALIDATION_ERROR");

    const missingTblRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "does_not_exist" },
      }),
    );
    expect(missingTblRes["success"]).toBe(false);
    expect(missingTblRes["code"]).toBe("TABLE_NOT_FOUND");

    for (const badDbArgs of [
      { table: "parent_entities", schema: "missing_db" },
      { table: "missing_prefix.some_tbl" },
    ]) {
      const dbMissingRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_describe_table",
          arguments: badDbArgs,
        }),
      );
      expect(dbMissingRes["success"]).toBe(false);
      expect(dbMissingRes["code"]).toBe("DATABASE_NOT_FOUND");
    }

    const describeDirect = directTools.get("sqlite_describe_table");
    for (const nonPlain of [
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      [new Date()],
    ]) {
      const res = await describeDirect?.(nonPlain);
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("should drop regular, STRICT, temp, dotted, and virtual tables and honor ifExists / ignoreMissing over MCP", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE drop_strict (id INTEGER PRIMARY KEY, code TEXT NOT NULL) STRICT, WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE drop_temp (id INTEGER PRIMARY KEY)",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.drop" (id INTEGER PRIMARY KEY)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE drop_fts USING fts5(content)",
    );

    for (const args of [
      { table: "drop_strict" },
      { tableName: "drop_temp", database: "temp" },
      { name: '"dot.drop"' },
      { tbl: "drop_fts" },
    ]) {
      const dropRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: args,
        }),
      );
      expect(dropRes["success"]).toBe(true);
    }

    const missingFail = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "already_gone", ifExists: false },
      }),
    );
    expect(missingFail["success"]).toBe(false);
    expect(missingFail["code"]).toBe("TABLE_NOT_FOUND");

    for (const okMissingArgs of [
      { table: "already_gone", ifExists: true },
      { tableName: "already_gone", ignoreMissing: true },
    ]) {
      const missingOk = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: okMissingArgs,
        }),
      );
      expect(missingOk["success"]).toBe(true);
      expect(String(missingOk["message"])).toContain("does not exist");
    }
  });

  it("should reject dropping views (even with ifExists: true) and protect main tables shadowed by temp views", async () => {
    for (const ifExists of [false, true]) {
      const viewErr = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: { table: "v_parent_emails", ifExists },
        }),
      );
      expect(viewErr["success"]).toBe(false);
      expect(viewErr["code"]).toBe("VIEW_ALREADY_EXISTS");
      expect(String(viewErr["error"])).toContain("use DROP VIEW");
    }

    // Shadowing test: TEMP VIEW `shadow_target` over MAIN TABLE `shadow_target`
    await adapter.executeWriteQuery(
      "CREATE TABLE shadow_target (id INTEGER PRIMARY KEY, val TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO shadow_target (id, val) VALUES (1, 'keep_me')",
    );
    await adapter.executeWriteQuery(
      "CREATE TEMP VIEW shadow_target AS SELECT id, val FROM main.shadow_target",
    );

    const unqualifiedShadowDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "shadow_target", ifExists: true },
      }),
    );
    expect(unqualifiedShadowDrop["success"]).toBe(false);
    expect(unqualifiedShadowDrop["code"]).toBe("VIEW_ALREADY_EXISTS");

    // Verify main.shadow_target was NOT dropped
    const mainRows = await adapter.executeReadQuery(
      "SELECT val FROM main.shadow_target WHERE id = 1",
    );
    expect(mainRows.rows?.[0]?.["val"]).toBe("keep_me");

    // Explicit schema: "main" drops the main table cleanly while temp view stays
    const explicitMainDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "shadow_target", schema: "main" },
      }),
    );
    expect(explicitMainDrop["success"]).toBe(true);
  });

  it("should enforce FK parent constraints, shadow/system protections, DATABASE_NOT_FOUND, and strict Zod errors on sqlite_drop_table", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE fk_parent (id INTEGER PRIMARY KEY)",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE fk_child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES fk_parent(id))",
    );
    await adapter.executeWriteQuery("INSERT INTO fk_parent (id) VALUES (10)");
    await adapter.executeWriteQuery(
      "INSERT INTO fk_child (id, parent_id) VALUES (1, 10)",
    );

    const fkBlocked = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "fk_parent" },
      }),
    );
    expect(fkBlocked["success"]).toBe(false);
    expect(fkBlocked["code"]).toBe("CONSTRAINT_VIOLATION");
    expect(String(fkBlocked["error"])).toMatch(/FOREIGN KEY constraint failed/i);

    await adapter.executeWriteQuery("DELETE FROM fk_child");
    await adapter.executeWriteQuery("DELETE FROM fk_parent");
    const fkEmptyParentDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "fk_parent" },
      }),
    );
    expect(fkEmptyParentDrop["success"]).toBe(true);

    const shadowDrop = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "docs_fts_data" },
      }),
    );
    expect(shadowDrop["success"]).toBe(false);
    expect(shadowDrop["code"]).toBe("SHADOW_TABLE_PROTECTED");

    for (const sysName of ["sqlite_master", "spatial_ref_sys", "v_spatial_demo"]) {
      const sysDrop = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: { table: sysName, ifExists: true },
        }),
      );
      expect(sysDrop["success"]).toBe(false);
      expect(sysDrop["code"]).toBe("SYSTEM_TABLE_PROTECTED");
    }

    for (const badDbArgs of [
      { table: "missing_tbl", schema: "no_such_db", ifExists: true },
      { table: "no_such_db.missing_tbl", ifExists: true },
    ]) {
      const dbErr = extractToolPayload(
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: badDbArgs,
        }),
      );
      expect(dbErr["success"]).toBe(false);
      expect(dbErr["code"]).toBe("DATABASE_NOT_FOUND");
    }

    const conflictErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: { table: "temp.missing_tbl", schema: "main", ifExists: true },
      }),
    );
    expect(conflictErr["success"]).toBe(false);
    expect(conflictErr["code"]).toBe("VALIDATION_ERROR");

    const unknownKeyErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_drop_table",
        arguments: {
          table: "missing_tbl",
          ifExists: true,
          extraUnknownParam: true,
        },
      }),
    );
    expect(unknownKeyErr["success"]).toBe(false);
    expect(unknownKeyErr["code"]).toBe("VALIDATION_ERROR");

    const dropDirect = directTools.get("sqlite_drop_table");
    for (const nonPlain of [
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      [new Date()],
    ]) {
      const res = await dropDirect?.(nonPlain);
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
    }
  });
});
