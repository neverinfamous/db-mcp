/**
 * Schema Part 3 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_get_indexes` and `sqlite_create_index`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse alias idempotency (`tableName`, `name`, `tbl`, `database`, `db`, `alias`, `includeSystemIndexes`, `cols`, `column`, `whereClause`, `null` fallbacks)
 * - Angle-bracket partial index `WHERE` clauses (`>`, `<`, `>=`, `<=`), expression indexes (`LOWER(...)`, `json_extract(...)`), composite `COLLATE`/`ASC`/`DESC`, literal dotted names, `STRICT`, `WITHOUT ROWID`, and `temp` schema
 * - FTS5/R-Tree shadow table index filtering (`excludeSystemIndexes` vs `includeSystemIndexes`) and `SHADOW_TABLE_PROTECTED` creation guard
 * - Structured `VALIDATION_ERROR` and domain errors (`INDEX_ALREADY_EXISTS`, `INDEX_EXISTS_ON_DIFFERENT_TABLE`, `CONSTRAINT_VIOLATION`, `RESERVED_NAME`, `SYSTEM_INDEX_PROTECTED`, `SYSTEM_TABLE_PROTECTED`, `NON_DETERMINISTIC_FUNCTION`, `INVALID_EXPRESSION`, `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`, `DATABASE_NOT_FOUND`)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  CreateIndexSchema,
  CreateIndexValidationSchema,
  CreateIndexCodeModeValidationSchema,
  DropIndexValidationSchema,
  GetIndexesSchema,
  GetIndexesValidationSchema,
  GetIndexesCodeModeValidationSchema,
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

describe("Schema Tools Part 3 (Get Indexes & Create Index MCP Contract)", () => {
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
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, email TEXT, status TEXT NOT NULL, amount REAL NOT NULL, score INTEGER NOT NULL, doc TEXT) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO orders (id, email, status, amount, score, doc) VALUES (1, 'a@test.com', 'pending', 25.5, 50, '{\"type\":\"invoice\"}'), (2, 'b@test.com', 'pending', 80.0, 95, '{\"type\":\"receipt\"}')",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE users_unique (id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE kv_without_rowid (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, "my.col" TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_order_emails AS SELECT id, email FROM orders",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_spatial_ref_sys_auth ON spatial_ref_sys(auth_name)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_shadow_fts_content ON docs_fts_content(c0)",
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

    mcpServer = new McpServer({ name: "test-schema-part3", version: "1.0.0" });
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
    expect(GetIndexesSchema._zod.def.type).toBe("object");
    expect(CreateIndexSchema._zod.def.type).toBe("object");

    const getJsonSchema = z.toJSONSchema(GetIndexesSchema, { io: "input" });
    assertNoDefaultOrNullSchema(getJsonSchema);
    expect(getJsonSchema.type).toBe("object");
    expect(getJsonSchema.additionalProperties).toBe(false);
    expect(getJsonSchema.required).toBeUndefined();

    const expectedGetProps = [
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
      getJsonSchema.properties !== undefined
        ? Object.keys(getJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedGetProps);

    if (isRecord(getJsonSchema.properties)) {
      for (const propVal of Object.values(getJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
    }

    const createJsonSchema = z.toJSONSchema(CreateIndexSchema, { io: "input" });
    assertNoDefaultOrNullSchema(createJsonSchema);
    expect(createJsonSchema.type).toBe("object");
    expect(createJsonSchema.additionalProperties).toBe(false);
    expect(createJsonSchema.required).toBeUndefined();

    const expectedCreateProps = [
      "alias",
      "col",
      "cols",
      "column",
      "columns",
      "condition",
      "conditions",
      "database",
      "db",
      "filter",
      "ifNotExists",
      "index",
      "indexName",
      "name",
      "schema",
      "table",
      "tableName",
      "tbl",
      "unique",
      "where",
      "whereClause",
    ];
    expect(
      createJsonSchema.properties !== undefined
        ? Object.keys(createJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);

    if (isRecord(createJsonSchema.properties)) {
      for (const propVal of Object.values(createJsonSchema.properties)) {
        expect(isRecord(propVal) && typeof propVal["description"]).toBe(
          "string",
        );
      }
      const colsSchema = createJsonSchema.properties["columns"];
      expect(isRecord(colsSchema) && colsSchema["type"]).toBe("array");
    }

    const listResult = await client.listTools();
    const getTool = listResult.tools.find(
      (t) => t.name === "sqlite_get_indexes",
    );
    const createTool = listResult.tools.find(
      (t) => t.name === "sqlite_create_index",
    );
    assertNoDefaultOrNullSchema(getTool?.inputSchema);
    expect(getTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      getTool?.inputSchema.properties !== undefined
        ? Object.keys(getTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedGetProps);
    assertNoDefaultOrNullSchema(createTool?.inputSchema);
    expect(createTool?.inputSchema.additionalProperties).toBe(false);
    expect(
      createTool?.inputSchema.properties !== undefined
        ? Object.keys(createTool.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);
  });

  it("should preserve alias resolution and inverted system flags across pre-parse + validation schemas", () => {
    const getIncPre = GetIndexesSchema.parse({
      includeSystemIndexes: true,
      tableName: "orders",
      database: "main",
      table: null,
      schema: null,
      excludeSystemIndexes: null,
    });
    const getIncFinal = GetIndexesValidationSchema.parse(getIncPre);
    expect(getIncFinal.excludeSystemIndexes).toBe(false);
    expect(getIncFinal.table).toBe("orders");
    expect(getIncFinal.schema).toBe("main");

    const getExclPre = GetIndexesSchema.parse({ excludeSystem: false });
    expect(GetIndexesValidationSchema.parse(getExclPre).excludeSystemIndexes).toBe(
      false,
    );
    expect(
      GetIndexesValidationSchema.parse(GetIndexesSchema.parse({})).excludeSystemIndexes,
    ).toBe(true);

    const createPre = CreateIndexSchema.parse({
      name: "idx_orders_amt",
      tableName: "orders",
      cols: ["status", "amount DESC"],
      whereClause: "amount > 0 AND score < 100",
      ifNotExists: false,
      unique: true,
      indexName: null,
      table: null,
      columns: null,
      condition: null,
    });
    const createFinal = CreateIndexValidationSchema.parse(createPre);
    expect(createFinal.indexName).toBe("idx_orders_amt");
    expect(createFinal.table).toBe("orders");
    expect(createFinal.columns).toEqual(["status", "amount DESC"]);
    expect(createFinal.condition).toBe("amount > 0 AND score < 100");
    expect(createFinal.ifNotExists).toBe(false);
    expect(createFinal.unique).toBe(true);
  });

  it("should filter FTS5, R-Tree shadow table, and SpatiaLite system indexes by default and expose them when requested over MCP", async () => {
    const defaultRes = extractToolPayload(
      await client.callTool({ name: "sqlite_get_indexes", arguments: {} }),
    );
    expect(defaultRes["success"]).toBe(true);
    const defaultIndexes = Array.isArray(defaultRes["indexes"])
      ? defaultRes["indexes"]
      : [];
    const defaultNames = defaultIndexes.map((i) =>
      isRecord(i) ? i["name"] : undefined,
    );
    expect(defaultNames).toEqual(["sqlite_autoindex_users_unique_1"]);

    for (const sysArgs of [
      { excludeSystemIndexes: false },
      { includeSystemIndexes: true },
      { includeSystem: true },
    ]) {
      const allRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_get_indexes",
          arguments: sysArgs,
        }),
      );
      expect(allRes["success"]).toBe(true);
      const allNames = (
        Array.isArray(allRes["indexes"]) ? allRes["indexes"] : []
      ).map((i) => (isRecord(i) ? i["name"] : undefined));
      expect(allNames).toContain("sqlite_autoindex_users_unique_1");
      expect(allNames).toContain("idx_spatial_ref_sys_auth");
      expect(allNames).toContain("idx_shadow_fts_content");
      expect(allNames).toContain("idx_shadow_rtree_rowid");
    }

    for (const emptyTarget of [
      "kv_without_rowid",
      '"dot.table"',
      "v_order_emails",
      "docs_fts",
    ]) {
      const scopedRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_get_indexes",
          arguments: { table: emptyTarget },
        }),
      );
      expect(scopedRes["success"]).toBe(true);
      expect(scopedRes["count"]).toBe(0);
    }
  });

  it("should create composite, partial (< and >), expression, dotted, and temp indexes and introspect them over MCP", async () => {
    const partialRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          name: "idx_orders_high_score",
          tableName: "orders",
          cols: ["status COLLATE NOCASE ASC", "amount DESC"],
          whereClause: "amount > 10 AND score < 100",
          unique: true,
        },
      }),
    );
    expect(partialRes["success"]).toBe(true);
    expect(String(partialRes["sql"])).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS "idx_orders_high_score" ON "orders" ("status" COLLATE NOCASE ASC, "amount" DESC) WHERE amount > 10 AND score < 100',
    );

    const exprRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_orders_expr",
          table: "orders",
          columns: ["LOWER(email)", "json_extract(doc, '$.type')"],
          where: "email IS NOT NULL",
        },
      }),
    );
    expect(exprRes["success"]).toBe(true);

    const dotRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: '"dot.idx"',
          table: '"dot.table"',
          columns: ['"my.col"'],
        },
      }),
    );
    expect(dotRes["success"]).toBe(true);

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_events (id INTEGER PRIMARY KEY, kind TEXT)",
    );
    const tempRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_temp_events_kind",
          table: "temp_events",
          columns: ["kind"],
          schema: "temp",
        },
      }),
    );
    expect(tempRes["success"]).toBe(true);

    const ordersIndexes = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { table: "orders" },
      }),
    );
    expect(ordersIndexes["count"]).toBe(2);
    const idxList = Array.isArray(ordersIndexes["indexes"])
      ? ordersIndexes["indexes"]
      : [];
    const highScoreEntry = idxList.find(
      (i) => isRecord(i) && i["name"] === "idx_orders_high_score",
    );
    expect(
      isRecord(highScoreEntry) &&
        highScoreEntry["unique"] === true &&
        highScoreEntry["partial"] === true,
    ).toBe(true);

    const tempList = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { schema: "temp" },
      }),
    );
    expect(tempList["count"]).toBe(1);

    // Schema-qualified indexName resolves main table even when shadowed by a temp table
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE orders (id INTEGER PRIMARY KEY, temp_only TEXT)",
    );
    const shadowedMainRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "main.idx_orders_shadowed_main",
          table: "orders",
          columns: ["email"],
        },
      }),
    );
    expect(shadowedMainRes["success"]).toBe(true);
    expect(String(shadowedMainRes["sql"])).toContain(
      '"main"."idx_orders_shadowed_main" ON "orders" ("email")',
    );

    const shadowedTempOnlyMismatch = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "main.idx_temp_only_mismatch",
          table: "temp_events",
          columns: ["kind"],
        },
      }),
    );
    expect(shadowedTempOnlyMismatch["success"]).toBe(false);
    expect(shadowedTempOnlyMismatch["code"]).toBe("VALIDATION_ERROR");
    expect(String(shadowedTempOnlyMismatch["error"])).toContain("Schema mismatch");

    // Quoted literal dotted indexName and explicit-schema dotted indexName succeed
    const quotedDottedIdx = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: '"ghost_prefix.idx_lit"',
          table: "main.orders",
          columns: ["status"],
        },
      }),
    );
    expect(quotedDottedIdx["success"]).toBe(true);
    expect(String(quotedDottedIdx["sql"])).toContain(
      '"ghost_prefix.idx_lit" ON "orders" ("status")',
    );

    const explicitSchemaDottedIdx = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "ghost_prefix.idx_explicit",
          table: "orders",
          columns: ["amount"],
          schema: "main",
        },
      }),
    );
    expect(explicitSchemaDottedIdx["success"]).toBe(true);
    expect(String(explicitSchemaDottedIdx["sql"])).toContain(
      '"ghost_prefix.idx_explicit" ON "orders" ("amount")',
    );
  });

  it("should enforce idempotency, conflict errors, constraint violations, view/vtable/shadow/system guards, and strict validation errors", async () => {
    await client.callTool({
      name: "sqlite_create_index",
      arguments: {
        indexName: "idx_orders_score",
        table: "orders",
        columns: ["score"],
      },
    });

    const idemRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_orders_score",
          table: "orders",
          columns: ["score"],
          ifNotExists: true,
        },
      }),
    );
    expect(idemRes["success"]).toBe(true);
    expect(String(idemRes["message"])).toContain("no changes made");

    const dupErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_orders_score",
          table: "orders",
          columns: ["score"],
          ifNotExists: false,
        },
      }),
    );
    expect(dupErr["success"]).toBe(false);
    expect(dupErr["code"]).toBe("INDEX_ALREADY_EXISTS");

    const diffTblErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_orders_score",
          table: "users_unique",
          columns: ["username"],
          ifNotExists: true,
        },
      }),
    );
    expect(diffTblErr["success"]).toBe(false);
    expect(diffTblErr["code"]).toBe("INDEX_EXISTS_ON_DIFFERENT_TABLE");

    const uniqueConflict = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_orders_status_uniq",
          table: "orders",
          columns: ["status"],
          unique: true,
        },
      }),
    );
    expect(uniqueConflict["success"]).toBe(false);
    expect(uniqueConflict["code"]).toBe("CONSTRAINT_VIOLATION");

    const errorCases: {
      tool: "sqlite_get_indexes" | "sqlite_create_index";
      args: Record<string, unknown>;
      expectedCode: string;
    }[] = [
      {
        tool: "sqlite_create_index",
        args: { indexName: "idx_v", table: "v_order_emails", columns: ["id"] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: { indexName: "idx_fts", table: "docs_fts", columns: ["title"] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_fts_sh",
          table: "docs_fts_data",
          columns: ["id"],
        },
        expectedCode: "SHADOW_TABLE_PROTECTED",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_rt_sh",
          table: "bounds_rtree_node",
          columns: ["nodeno"],
        },
        expectedCode: "SHADOW_TABLE_PROTECTED",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "sqlite_bad_idx",
          table: "orders",
          columns: ["status"],
        },
        expectedCode: "RESERVED_NAME",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_spatial_ref_sys_x",
          table: "orders",
          columns: ["status"],
        },
        expectedCode: "SYSTEM_INDEX_PROTECTED",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_sys_tbl",
          table: "spatial_ref_sys",
          columns: ["srid"],
        },
        expectedCode: "SYSTEM_TABLE_PROTECTED",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_missing_tbl",
          table: "missing_tbl_xyz",
          columns: ["id"],
        },
        expectedCode: "TABLE_NOT_FOUND",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_missing_col",
          table: "orders",
          columns: ["missing_col_xyz"],
        },
        expectedCode: "COLUMN_NOT_FOUND",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_missing_db",
          table: "orders",
          columns: ["status"],
          schema: "missing_db_xyz",
        },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "missing_db_xyz.idx_unquoted_dot",
          table: "orders",
          columns: ["status"],
        },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_unsafe_where",
          table: "orders",
          columns: ["status"],
          where: "amount > 0; DROP TABLE orders",
        },
        expectedCode: "INVALID_EXPRESSION",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_nondet",
          table: "orders",
          columns: ["datetime('now')"],
        },
        expectedCode: "NON_DETERMINISTIC_FUNCTION",
      },
      {
        tool: "sqlite_create_index",
        args: { indexName: "idx_empty_cols", table: "orders", columns: [] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: { indexName: "", table: "orders", columns: ["status"] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: { name: "", table: "orders", columns: ["status"] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: { indexName: "idx_empty_tbl", table: "", columns: ["status"] },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_empty_tbl_alias",
          tableName: "",
          columns: ["status"],
        },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: {},
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_create_index",
        args: {
          indexName: "idx_unk",
          table: "orders",
          columns: ["status"],
          extraUnknownParam: true,
        },
        expectedCode: "VALIDATION_ERROR",
      },
      {
        tool: "sqlite_get_indexes",
        args: { table: "missing_tbl_xyz" },
        expectedCode: "TABLE_NOT_FOUND",
      },
      {
        tool: "sqlite_get_indexes",
        args: { schema: "missing_db_xyz" },
        expectedCode: "DATABASE_NOT_FOUND",
      },
      {
        tool: "sqlite_get_indexes",
        args: { table: "orders", extraUnknownParam: true },
        expectedCode: "VALIDATION_ERROR",
      },
    ];

    for (const c of errorCases) {
      const rawCall = await client.callTool({
        name: c.tool,
        arguments: c.args,
      });
      if (Object.keys(c.args).length === 0 && c.tool === "sqlite_create_index") {
        expect(rawCall.isError).not.toBe(true);
      }
      const res = extractToolPayload(rawCall);
      expect(res["success"], `${c.tool} ${JSON.stringify(c.args)}`).toBe(false);
      expect(res["code"], `${c.tool} ${JSON.stringify(c.args)}`).toBe(
        c.expectedCode,
      );
      if (c.expectedCode === "SHADOW_TABLE_PROTECTED") {
        const suggestion = String(res["suggestion"] ?? "");
        expect(suggestion).not.toContain("<redacted_path>");
        expect(suggestion).toContain("'_data'/'_idx'/'_config'/'_docsize'");
        expect(suggestion).toContain("'_node'/'_parent'/'_rowid').");
      }
      if (Array.isArray(c.args["columns"]) && c.args["columns"].length === 0) {
        expect(res["error"]).toBe(
          "columns: At least one column is required to create an index",
        );
      }
      if (c.args["indexName"] === "" || c.args["name"] === "") {
        expect(res["error"]).toBe("indexName: Index name cannot be empty");
      }
      if (c.args["table"] === "" || c.args["tableName"] === "") {
        expect(res["error"]).toBe("table: Table name cannot be empty");
      }
    }

    const emptyDropParsed = DropIndexValidationSchema.safeParse({
      indexName: "",
      schema: "main",
    });
    expect(emptyDropParsed.success).toBe(false);
    if (!emptyDropParsed.success) {
      expect(emptyDropParsed.error.issues).toHaveLength(1);
      expect(emptyDropParsed.error.issues[0]?.message).toBe(
        "Index name cannot be empty",
      );
    }

    for (const nonPlain of [
      new Date(),
      /pattern/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
    ]) {
      const getNonPlain = await directTools.get("sqlite_get_indexes")?.(
        nonPlain,
      );
      expect(isRecord(getNonPlain) && getNonPlain["success"]).toBe(false);
      expect(isRecord(getNonPlain) && getNonPlain["code"]).toBe(
        "VALIDATION_ERROR",
      );

      const createNonPlain = await directTools.get("sqlite_create_index")?.(
        nonPlain,
      );
      expect(isRecord(createNonPlain) && createNonPlain["success"]).toBe(false);
      expect(isRecord(createNonPlain) && createNonPlain["code"]).toBe(
        "VALIDATION_ERROR",
      );
    }
  });

  it("should gate Code Mode heuristics behind context.isCodeMode === true on get_indexes and create_index", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_gate_idx_tbl (id INTEGER PRIMARY KEY, kind TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX temp.idx_temp_gate ON temp_gate_idx_tbl (kind)",
    );

    // Direct MCP does NOT swap schema/table/index/column/condition or resolve table:"main"/"temp" as schema
    const directSwapGet = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { table: "main", schema: "orders" },
      }),
    );
    expect(directSwapGet["success"]).toBe(false);
    expect(directSwapGet["code"]).toBe("DATABASE_NOT_FOUND");

    const directSingleSchemaGet = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { table: "temp" },
      }),
    );
    expect(directSingleSchemaGet["success"]).toBe(false);
    expect(directSingleSchemaGet["code"]).toBe("TABLE_NOT_FOUND");

    const directDottedSwapGet = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: { table: "orders.main" },
      }),
    );
    expect(directDottedSwapGet["success"]).toBe(false);
    expect(directDottedSwapGet["code"]).toBe("DATABASE_NOT_FOUND");

    const directSwapCreateSchema = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_no_swap",
          table: "main",
          schema: "orders",
          columns: ["status"],
        },
      }),
    );
    expect(directSwapCreateSchema["success"]).toBe(false);
    expect(directSwapCreateSchema["code"]).toBe("DATABASE_NOT_FOUND");

    const directSwapCreateTbl = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "orders",
          table: "status",
          columns: ["idx_no_swap_tbl"],
        },
      }),
    );
    expect(directSwapCreateTbl["success"]).toBe(false);
    expect(directSwapCreateTbl["code"]).toBe("TABLE_NOT_FOUND");

    const directSwapCreateCol = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "status",
          table: "orders",
          columns: ["idx_no_swap_col"],
        },
      }),
    );
    expect(directSwapCreateCol["success"]).toBe(false);
    expect(directSwapCreateCol["code"]).toBe("COLUMN_NOT_FOUND");

    const directCondAsSchema = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_no_cond_swap",
          table: "orders",
          columns: ["status"],
          condition: "main",
        },
      }),
    );
    expect(directCondAsSchema["success"]).toBe(false);
    expect(directCondAsSchema["code"]).toBe("COLUMN_NOT_FOUND");

    const directLeadSchema = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_no_lead_schema",
          table: "main",
          columns: ["status"],
          condition: "orders",
        },
      }),
    );
    expect(directLeadSchema["success"]).toBe(false);
    expect(directLeadSchema["code"]).toBe("TABLE_NOT_FOUND");

    // Direct MCP rejects undocumented snake_case aliases, string/numeric booleans, and string/CSV/Set columns
    for (const badDirectGet of [
      { table_name: "orders" },
      { exclude_system: false },
      { exclude_system_indexes: false },
      { include_system: true },
      { include_system_indexes: true },
      { excludeSystemIndexes: "false" },
      { excludeSystemIndexes: "no" },
      { includeSystemIndexes: "true" },
      { includeSystem: 1 },
      { table: ["orders"] },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_get_indexes",
          arguments: badDirectGet as Record<string, unknown>,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(badDirectGet)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectGet)).toBe(
        "VALIDATION_ERROR",
      );
    }

    for (const badDirectCreate of [
      { index_name: "idx_s1", table: "orders", columns: ["status"] },
      { indexName: "idx_s2", table_name: "orders", columns: ["status"] },
      {
        indexName: "idx_s3",
        table: "orders",
        columns: ["status"],
        where_clause: "status IS NOT NULL",
      },
      {
        indexName: "idx_s4",
        table: "orders",
        columns: ["status"],
        if_not_exists: true,
      },
      { indexName: "idx_s5", table: "orders", columns: "status" },
      { indexName: "idx_s6", table: "orders", columns: "status, amount" },
      { indexName: "idx_s7", table: "orders", columns: '["status"]' },
      {
        indexName: "idx_s8",
        table: "orders",
        columns: ["status"],
        unique: "true",
      },
      {
        indexName: "idx_s9",
        table: "orders",
        columns: ["status"],
        ifNotExists: "yes",
      },
      {
        indexName: "idx_s10",
        table: "orders",
        columns: ["status"],
        unique: 1,
      },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_create_index",
          arguments: badDirectCreate as Record<string, unknown>,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(badDirectCreate)).toBe(false);
      expect(mcpRes["code"], JSON.stringify(badDirectCreate)).toBe(
        "VALIDATION_ERROR",
      );
    }

    // Direct sqlite_get_indexes(undefined) succeeds while null and non-plain/dirty/container inputs fail
    const undefGet = await directTools.get("sqlite_get_indexes")?.(undefined);
    expect(isRecord(undefGet) && undefGet["success"]).toBe(true);

    const undefCreate = await directTools.get("sqlite_create_index")?.(
      undefined,
    );
    expect(isRecord(undefCreate) && undefCreate["success"]).toBe(false);
    expect(isRecord(undefCreate) && undefCreate["code"]).toBe(
      "VALIDATION_ERROR",
    );

    const dirtyArr = Object.assign(["orders"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "orders"]]), {
      extra: 1,
    });
    const symObj: Record<string | symbol, unknown> = { [Symbol("k")]: 1 };
    const protoObj = JSON.parse(
      '{"indexName":"idx_p","table":"orders","columns":["status"],"__proto__":{"polluted":true}}',
    ) as unknown;

    for (const badObj of [
      null,
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ indexName: "idx_p", table: "orders", columns: ["status"] }),
      symObj,
      protoObj,
      dirtyArr,
      dirtySet,
      dirtyMap,
      new Map([["table", "orders"]]),
      new Set(["orders"]),
      ["orders"],
    ]) {
      for (const toolName of ["sqlite_get_indexes", "sqlite_create_index"]) {
        const res = (await directTools.get(toolName)?.(badObj)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    }

    const directSetCol = (await directTools.get("sqlite_create_index")?.({
      indexName: "idx_set_direct",
      table: "orders",
      columns: new Set(["status"]),
    })) as { success: boolean; code?: string };
    expect(directSetCol.success).toBe(false);
    expect(directSetCol.code).toBe("VALIDATION_ERROR");

    // Code Mode retains full positional/swapped/container/string-boolean/CSV flexibility
    const cmParsedGet = GetIndexesCodeModeValidationSchema.parse({
      table_name: "orders",
      include_system: "yes",
    });
    expect(cmParsedGet.table).toBe("orders");
    expect(cmParsedGet.excludeSystemIndexes).toBe(false);

    const cmParsedCreate = CreateIndexCodeModeValidationSchema.parse({
      index_name: "idx_cm_schema",
      table_name: "orders",
      columns: "status, amount DESC",
      unique: "1",
      if_not_exists: "on",
    });
    expect(cmParsedCreate.indexName).toBe("idx_cm_schema");
    expect(cmParsedCreate.columns).toEqual(["status", "amount DESC"]);
    expect(cmParsedCreate.unique).toBe(true);
    expect(cmParsedCreate.ifNotExists).toBe(true);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);

    const cmCreate = (await api.schema["createIndex"]?.(
      "orders",
      new Set(["status", "score DESC"]),
      "idx_cm_set",
      "false",
      "true",
    )) as { success: boolean; sql?: string };
    expect(cmCreate.success).toBe(true);
    expect(cmCreate.sql).toContain('"idx_cm_set" ON "orders" ("status", "score" DESC)');

    const cmGetSwapped = (await api.schema["getIndexes"]?.(
      "main",
      "orders",
    )) as { success: boolean; count?: number };
    expect(cmGetSwapped.success).toBe(true);
    expect(cmGetSwapped.count).toBeGreaterThanOrEqual(1);

    const cmGetTemp = (await api.schema["getIndexes"]?.("temp")) as {
      success: boolean;
      count?: number;
      indexes?: { name: string }[];
    };
    expect(cmGetTemp.success).toBe(true);
    expect(cmGetTemp.indexes?.map((i) => i.name)).toContain("idx_temp_gate");

    // Code Mode swap recovery still handles literal dotted table placed in indexName
    const cmSwappedDotTbl = (await api.schema["createIndex"]?.({
      indexName: "dot.table",
      table: "idx_cm_swapped_dot",
      columns: ["my.col"],
    })) as { success: boolean; sql?: string };
    expect(cmSwappedDotTbl.success).toBe(true);
    expect(cmSwappedDotTbl.sql).toContain(
      '"idx_cm_swapped_dot" ON "dot.table" ("my.col")',
    );

    // Pre-existing literal dotted index resolves idempotently when ifNotExists is true
    await adapter.executeWriteQuery(
      'CREATE INDEX "pre.lit_idx" ON orders (status)',
    );
    const existingLitDot = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "pre.lit_idx",
          table: "orders",
          columns: ["status"],
          ifNotExists: true,
        },
      }),
    );
    expect(existingLitDot["success"]).toBe(true);
    expect(String(existingLitDot["message"])).toContain("no changes made");

    // Dirty containers, Symbols, and own __proto__ are still rejected in Code Mode
    const getDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_get_indexes");
    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_index");
    for (const dirtyCm of [dirtyArr, dirtySet, dirtyMap, protoObj, symObj]) {
      const r1 = (await getDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string };
      expect(r1.success).toBe(false);
      expect(r1.code).toBe("VALIDATION_ERROR");

      const r2 = (await createDef?.handler(dirtyCm, {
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
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("table", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = { table: "orders" };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = { table: "orders" };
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

    const getDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_get_indexes");
    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_index");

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
      { table: Number.NaN },
      { table: Number.POSITIVE_INFINITY },
      { table: 1n },
      { table: { nested: Number.NaN } },
      { indexName: "idx_cyc_cols", table: "orders", columns: cyclicArr },
      { indexName: "idx_sparse_cols", table: "orders", columns: sparseArr },
    ]) {
      for (const toolName of ["sqlite_get_indexes", "sqlite_create_index"]) {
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
        GetIndexesValidationSchema,
        CreateIndexValidationSchema,
        CreateIndexCodeModeValidationSchema,
      ]) {
        const parsed = schema.safeParse(badInput);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(
            parsed.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }

      const getCmParsed = GetIndexesCodeModeValidationSchema.safeParse(badInput);
      if (!getCmParsed.success) {
        expect(
          getCmParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }

      for (const def of badInput === null ? [createDef] : [getDef, createDef]) {
        const cmRes = (await def?.handler(badInput, {
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never)) as { success: boolean; code?: string; error?: string };
        expect(cmRes.success).toBe(false);
        expect(cmRes.code).toBe("VALIDATION_ERROR");
        expect(cmRes.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP rejects undefined on createIndex and BigInt booleans without symbol leaks while Code Mode coerces BigInt
    const undefCreate = CreateIndexValidationSchema.safeParse(undefined);
    expect(undefCreate.success).toBe(false);
    if (!undefCreate.success) {
      expect(
        undefCreate.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }

    const directBigIntGet = (await directTools.get("sqlite_get_indexes")?.({
      excludeSystemIndexes: 0n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntGet.success).toBe(false);
    expect(directBigIntGet.code).toBe("VALIDATION_ERROR");
    expect(directBigIntGet.error ?? "").not.toMatch(/received symbol/i);

    const directBigIntCreate = (await directTools.get("sqlite_create_index")?.({
      indexName: "idx_bigint_direct",
      table: "orders",
      columns: ["status"],
      unique: 1n,
    })) as { success: boolean; code?: string; error?: string };
    expect(directBigIntCreate.success).toBe(false);
    expect(directBigIntCreate.code).toBe("VALIDATION_ERROR");
    expect(directBigIntCreate.error ?? "").not.toMatch(/received symbol/i);

    const cmBigIntGet = (await getDef?.handler(
      { excludeSystemIndexes: 0n },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean; indexes?: { name: string }[] };
    expect(cmBigIntGet.success).toBe(true);
    expect(cmBigIntGet.indexes?.map((i) => i.name)).toContain(
      "idx_spatial_ref_sys_auth",
    );

    const cmBigIntCreate = (await createDef?.handler(
      {
        indexName: "idx_bigint_cm",
        table: "orders",
        columns: ["score"],
        unique: 1n,
        ifNotExists: 1n,
      },
      { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
    )) as { success: boolean; sql?: string };
    expect(cmBigIntCreate.success).toBe(true);
    expect(cmBigIntCreate.sql).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");

    // Blank canonical and blank alias overrides must be rejected in Direct MCP without overwriting
    const blankGetOverrides: Record<string, unknown>[] = [
      { table: "" },
      { table: "   " },
      { table: '""' },
      { table: "", tableName: "orders" },
      { table: "   ", tableName: "orders" },
      { table: '""', tableName: "orders" },
      { name: "", tableName: "orders" },
      { schema: "" },
      { schema: "   " },
      { schema: '""' },
      { table: "orders", schema: "", database: "main" },
      { table: "orders", schema: "   ", database: "main" },
      { table: "orders", schema: '""', database: "main" },
      { table: "orders", db: "", database: "main" },
    ];
    for (const blankArgs of blankGetOverrides) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_get_indexes",
          arguments: blankArgs,
        }),
      );
      expect(mcpRes["success"], `get_indexes ${JSON.stringify(blankArgs)}`).toBe(
        false,
      );
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_get_indexes")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        GetIndexesValidationSchema.safeParse(blankArgs).success,
        `GetIndexesValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    const blankCreateOverrides: Record<string, unknown>[] = [
      {
        indexName: "",
        name: "idx_blank_1",
        table: "orders",
        columns: ["status"],
      },
      {
        indexName: "   ",
        index: "idx_blank_2",
        table: "orders",
        columns: ["status"],
      },
      {
        indexName: '""',
        name: "idx_blank_3",
        table: "orders",
        columns: ["status"],
      },
      {
        index: "",
        name: "idx_blank_4",
        table: "orders",
        columns: ["status"],
      },
      {
        indexName: "idx_blank_5",
        table: "",
        tableName: "orders",
        columns: ["status"],
      },
      {
        indexName: "idx_blank_6",
        table: "   ",
        tableName: "orders",
        columns: ["status"],
      },
      {
        indexName: "idx_blank_7",
        table: '""',
        tableName: "orders",
        columns: ["status"],
      },
      {
        indexName: "idx_blank_8",
        tbl: "",
        tableName: "orders",
        columns: ["status"],
      },
      {
        indexName: "idx_blank_9",
        table: "orders",
        columns: [],
        cols: ["status"],
      },
      {
        indexName: "idx_blank_10",
        table: "orders",
        cols: [],
        column: ["status"],
      },
      {
        indexName: "idx_blank_11",
        table: "orders",
        cols: ["status"],
        column: [],
      },
      {
        indexName: "idx_blank_12",
        table: "orders",
        columns: [""],
        cols: ["status"],
      },
      {
        indexName: "idx_blank_13",
        table: "orders",
        columns: ['""'],
      },
      {
        indexName: "idx_blank_14",
        table: "orders",
        columns: ["status"],
        schema: "",
        database: "main",
      },
      {
        indexName: "idx_blank_15",
        table: "orders",
        columns: ["status"],
        schema: '""',
        database: "main",
      },
      {
        indexName: "idx_blank_16",
        table: "orders",
        columns: ["status"],
        db: "",
        database: "main",
      },
      {
        indexName: "idx_blank_17",
        table: "orders",
        columns: ["status"],
        condition: "",
        where: "score > 0",
      },
      {
        indexName: "idx_blank_18",
        table: "orders",
        columns: ["status"],
        condition: "   ",
        where: "score > 0",
      },
      {
        indexName: "idx_blank_19",
        table: "orders",
        columns: ["status"],
        where: "",
        whereClause: "score > 0",
      },
      {
        indexName: "idx_blank_20",
        table: "orders",
        columns: ["status"],
        condition: "",
      },
    ];
    for (const blankArgs of blankCreateOverrides) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_create_index",
          arguments: blankArgs,
        }),
      );
      expect(
        mcpRes["success"],
        `create_index ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_create_index")?.(
        blankArgs,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      expect(
        CreateIndexValidationSchema.safeParse(blankArgs).success,
        `CreateIndexValidationSchema ${JSON.stringify(blankArgs)}`,
      ).toBe(false);
    }

    expect(
      CreateIndexCodeModeValidationSchema.safeParse({
        indexName: "idx_blank_cond",
        table: "orders",
        columns: ["status"],
        condition: "   ",
      }).success,
    ).toBe(false);
    expect(
      CreateIndexCodeModeValidationSchema.safeParse({
        indexName: "idx_blank_cond2",
        table: "orders",
        columns: ["status"],
        condition: "",
      }).success,
    ).toBe(false);

    // Confirm none of the blank-override indexes were created, and valid canonical + blank alias still passes
    const validBlankAliasGet = extractToolPayload(
      await client.callTool({
        name: "sqlite_get_indexes",
        arguments: {
          table: "orders",
          tableName: "",
          schema: "main",
          database: "",
        },
      }),
    );
    expect(validBlankAliasGet["success"]).toBe(true);
    const existingOrderIdxNames = (
      Array.isArray(validBlankAliasGet["indexes"])
        ? validBlankAliasGet["indexes"]
        : []
    ).map((i) => (isRecord(i) ? String(i["name"]) : ""));
    expect(
      existingOrderIdxNames.some((n) => n.startsWith("idx_blank_")),
    ).toBe(false);

    const validBlankAliasCreate = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_index",
        arguments: {
          indexName: "idx_valid_blank_alias",
          name: "",
          table: "orders",
          tableName: "",
          columns: ["status"],
          cols: [],
          schema: "main",
          database: "",
          condition: "score > 0",
          where: "",
        },
      }),
    );
    expect(validBlankAliasCreate["success"]).toBe(true);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 3 E2E MCP + Code Mode Parity (%s)",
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
          "CREATE TABLE parity_orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, score INTEGER NOT NULL) STRICT",
        );

        const server = new McpServer({
          name: `schema3-${backend}`,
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
              name: "sqlite_create_index",
              arguments: {
                indexName: "idx_parity_direct",
                table: "parity_orders",
                columns: ["status", "score DESC"],
                condition: "score > 0",
              },
            }),
          );
          expect(createDirect["success"]).toBe(true);

          const getDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_get_indexes",
              arguments: { table: "parity_orders" },
            }),
          );
          expect(getDirect["success"]).toBe(true);
          expect(getDirect["count"]).toBe(1);

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const createCm = (await api.schema["createIndex"]?.(
            "parity_orders",
            ["status"],
            "idx_parity_cm",
          )) as { success: boolean; sql?: string };
          expect(createCm.success).toBe(true);
          expect(createCm.sql).toContain('"idx_parity_cm" ON "parity_orders" ("status")');

          const getCm = (await api.schema["getIndexes"]?.(
            "main",
            "parity_orders",
          )) as { success: boolean; count: number };
          expect(getCm.success).toBe(true);
          expect(getCm.count).toBe(2);
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        await adapter.disconnect();
      }
    });

    it("rejects nonexistent plain, rowid, and double-quoted expression/WHERE columns with COLUMN_NOT_FOUND on both backends", async () => {
      const adapter: SqliteAdapterType =
        backend === "native"
          ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_dqs_orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, doc TEXT) STRICT",
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE parity_dqs_wr (id TEXT PRIMARY KEY, status TEXT) WITHOUT ROWID",
        );

        const server = new McpServer({
          name: `schema3-dqs-${backend}`,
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
        const client = new Client({
          name: "parity-dqs-client",
          version: "1.0.0",
        });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          // Seed one valid index so we also test existing-index (ifNotExists: true) rejection
          const seedOk = extractToolPayload(
            await client.callTool({
              name: "sqlite_create_index",
              arguments: {
                indexName: "idx_dqs_seed",
                table: "parity_dqs_orders",
                columns: ["status"],
              },
            }),
          );
          expect(seedOk["success"]).toBe(true);

          const invalidCases: Record<string, unknown>[] = [
            {
              indexName: "idx_dqs_bad_plain",
              table: "parity_dqs_orders",
              columns: ["missing_col"],
            },
            {
              indexName: "idx_dqs_bad_plain_noif",
              table: "parity_dqs_orders",
              columns: ["missing_col"],
              ifNotExists: false,
            },
            {
              indexName: "idx_dqs_bad_rowid",
              table: "parity_dqs_orders",
              columns: ["rowid"],
            },
            {
              indexName: "idx_dqs_bad_quoted",
              table: "parity_dqs_orders",
              columns: ['"missing_quoted"'],
            },
            {
              indexName: "idx_dqs_bad_expr_q",
              table: "parity_dqs_orders",
              columns: ['lower("missing_expr")'],
            },
            {
              indexName: "idx_dqs_bad_where_q",
              table: "parity_dqs_orders",
              columns: ["status"],
              condition: '"missing_where" IS NOT NULL',
            },
            {
              indexName: "idx_dqs_seed",
              table: "parity_dqs_orders",
              columns: ['lower("missing_expr")'],
              ifNotExists: true,
            },
            {
              indexName: "idx_dqs_seed",
              table: "parity_dqs_orders",
              columns: ["status"],
              condition: '"missing_where" IS NOT NULL',
              ifNotExists: true,
            },
            {
              indexName: "idx_dqs_wr_rowid_where",
              table: "parity_dqs_wr",
              columns: ["status"],
              condition: '"rowid" IS NOT NULL',
            },
          ];

          for (const args of invalidCases) {
            const res = extractToolPayload(
              await client.callTool({
                name: "sqlite_create_index",
                arguments: args,
              }),
            );
            expect(
              res["success"],
              `Expected failure for ${JSON.stringify(args)}`,
            ).toBe(false);
            expect(
              res["code"],
              `Expected COLUMN_NOT_FOUND for ${JSON.stringify(args)}`,
            ).toBe("COLUMN_NOT_FOUND");
          }

          // Valid double-quoted columns, single-quoted JSON keys, and rowid in WHERE on rowid table succeed
          const validQuotedExpr = extractToolPayload(
            await client.callTool({
              name: "sqlite_create_index",
              arguments: {
                indexName: "idx_dqs_valid_expr_where",
                table: "parity_dqs_orders",
                columns: [
                  'lower("status")',
                  'json_extract("doc", \'$."nonexistent_key"\')',
                ],
                condition: '"rowid" > 0 AND "status" != \'"fake"\'',
              },
            }),
          );
          expect(validQuotedExpr["success"]).toBe(true);

          const indexesRes = extractToolPayload(
            await client.callTool({
              name: "sqlite_get_indexes",
              arguments: { table: "parity_dqs_orders" },
            }),
          );
          expect(indexesRes["success"]).toBe(true);
          expect(indexesRes["count"]).toBe(2);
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
