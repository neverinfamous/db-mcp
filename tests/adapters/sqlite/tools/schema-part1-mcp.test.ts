/**
 * Schema Part 1 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_create_table` and `sqlite_list_tables`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, nested item schemas, field descriptions, zero defaults/nulls)
 * - Pre-parse alias idempotency (`tableName`, `name`, `tbl`, `database`, `temp`, `nullable`, `targetTable`, `includeSystemTables`, `pattern`, `like`, `null` fallbacks)
 * - Angle-bracket CHECK constraints (`>`, `<`), `STRICT`, `WITHOUT ROWID`, composite PKs, FK actions, and generated columns over MCP
 * - FTS5, R-Tree shadow table, and SpatiaLite system table filtering + `exactOptionalPropertyTypes` (`rowCount` omitted when undefined)
 * - Strict `isCodeMode === true` gating (direct MCP rejects undocumented aliases, containers, swapped schema/table, dirty/proto objects)
 * - Native & WASM E2E MCP + Code Mode parity
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CreateTableSchema,
  CreateTableDirectPostPreprocessSchema,
  CreateTableValidationSchema,
  CreateTableCodeModePostPreprocessSchema,
  CreateTableCodeModeValidationSchema,
  ListTablesSchema,
  ListTablesDirectPostPreprocessSchema,
  ListTablesValidationSchema,
  ListTablesCodeModePostPreprocessSchema,
  ListTablesCodeModeValidationSchema,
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

describe("Schema Tools Part 1 (Create Table & List Tables MCP Contract)", () => {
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
      "CREATE TABLE parent_entities (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL)",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, note TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_parent_emails AS SELECT id, email FROM parent_entities",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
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

    mcpServer = new McpServer({ name: "test-schema-part1", version: "1.0.0" });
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

  it("should expose full MCP JSON Schema properties, nested item descriptions, and additionalProperties: false", async () => {
    expect(CreateTableSchema._zod.def.type).toBe("object");
    expect(CreateTableDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(CreateTableCodeModePostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(ListTablesSchema._zod.def.type).toBe("object");
    expect(ListTablesDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(ListTablesCodeModePostPreprocessSchema._zod.def.type).toBe("object");

    const createJsonSchema = z.toJSONSchema(CreateTableSchema, { io: "input" });
    assertNoDefaultOrNullSchema(createJsonSchema);
    expect(createJsonSchema.type).toBe("object");
    expect(createJsonSchema.additionalProperties).toBe(false);
    expect(createJsonSchema.required).toBeUndefined();
    expect(CreateTableSchema.safeParse({}).success).toBe(true);
    expect(CreateTableValidationSchema.safeParse({}).success).toBe(false);

    const expectedCreateProps = [
      "alias",
      "checkConstraints",
      "columns",
      "database",
      "db",
      "foreignKeys",
      "ifNotExists",
      "name",
      "primaryKey",
      "schema",
      "strict",
      "table",
      "tableName",
      "tbl",
      "temp",
      "temporary",
      "withoutRowid",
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
      const colItems = isRecord(colsSchema) ? colsSchema["items"] : undefined;
      expect(isRecord(colItems) && colItems["additionalProperties"]).toBe(
        false,
      );
      expect(isRecord(colItems) ? colItems["required"] : undefined).toEqual([
        "name",
        "type",
      ]);
      if (isRecord(colItems) && isRecord(colItems["properties"])) {
        for (const colProp of Object.values(colItems["properties"])) {
          expect(isRecord(colProp) && typeof colProp["description"]).toBe(
            "string",
          );
        }
      }

      const fksSchema = createJsonSchema.properties["foreignKeys"];
      const fkItems = isRecord(fksSchema) ? fksSchema["items"] : undefined;
      expect(isRecord(fkItems) && fkItems["additionalProperties"]).toBe(false);
      if (isRecord(fkItems) && isRecord(fkItems["properties"])) {
        for (const fkProp of Object.values(fkItems["properties"])) {
          expect(isRecord(fkProp) && typeof fkProp["description"]).toBe(
            "string",
          );
        }
      }
    }

    const listJsonSchema = z.toJSONSchema(ListTablesSchema, { io: "input" });
    assertNoDefaultOrNullSchema(listJsonSchema);
    expect(listJsonSchema.type).toBe("object");
    expect(listJsonSchema.additionalProperties).toBe(false);
    expect(listJsonSchema.required).toBeUndefined();

    const expectedListProps = [
      "alias",
      "database",
      "db",
      "excludeSystem",
      "excludeSystemTables",
      "filter",
      "includeSystem",
      "includeSystemTables",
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
    ];
    expect(
      listJsonSchema.properties !== undefined
        ? Object.keys(listJsonSchema.properties).sort()
        : [],
    ).toEqual(expectedListProps);

    // Pre-parse idempotency check
    const preCreate = CreateTableSchema.parse({
      tableName: "alias_tbl",
      temp: true,
      ifNotExists: false,
      columns: [{ name: "id", type: "INTEGER", nullable: false }],
    });
    const finalCreate = CreateTableValidationSchema.parse(preCreate);
    expect(finalCreate.table).toBe("alias_tbl");
    expect(finalCreate.temporary).toBe(true);
    expect(finalCreate.ifNotExists).toBe(false);
    expect(finalCreate.columns[0]?.nullable).toBe(false);

    const preList = ListTablesSchema.parse({
      includeSystemTables: true,
      pattern: "spatial_%",
      database: "main",
    });
    const finalList = ListTablesValidationSchema.parse(preList);
    expect(finalList.excludeSystemTables).toBe(false);
    expect(finalList.search).toBe("spatial_%");
    expect(finalList.schema).toBe("main");

    const listed = await client.listTools();
    const mcpCreate = listed.tools.find(
      (t) => t.name === "sqlite_create_table",
    );
    assertNoDefaultOrNullSchema(mcpCreate?.inputSchema);
    expect(mcpCreate?.inputSchema.additionalProperties).toBe(false);
    expect(
      mcpCreate?.inputSchema.properties !== undefined
        ? Object.keys(mcpCreate.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);

    const mcpList = listed.tools.find((t) => t.name === "sqlite_list_tables");
    assertNoDefaultOrNullSchema(mcpList?.inputSchema);
    expect(mcpList?.inputSchema.additionalProperties).toBe(false);
    expect(
      mcpList?.inputSchema.properties !== undefined
        ? Object.keys(mcpList.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedListProps);
  });

  it("should support angle-bracket CHECK constraints, STRICT, WITHOUT ROWID, FKs, generated columns, and aliases over live MCP", async () => {
    const childRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          tableName: "mcp_orders",
          ifNotExists: false,
          columns: [
            {
              name: "id",
              type: "INTEGER",
              primaryKey: true,
              autoIncrement: true,
            },
            {
              name: "parent_id",
              type: "INTEGER",
              nullable: false,
            },
            {
              name: "price",
              type: "REAL",
              nullable: false,
              defaultValue: 9.99,
              check: "price > 0 AND price < 100000",
            },
            {
              name: "qty",
              type: "INTEGER",
              nullable: false,
              defaultValue: 1,
            },
            {
              name: "active",
              type: "INTEGER",
              defaultValue: true,
            },
            {
              name: "notes",
              type: "TEXT",
              defaultValue: null,
            },
            {
              name: "created_at",
              type: "TEXT",
              defaultValue: "CURRENT_TIMESTAMP",
            },
            {
              name: "line_total",
              type: "REAL",
              generatedAs: "price * qty",
              generatedType: "STORED",
            },
          ],
          foreignKeys: [
            {
              column: "parent_id",
              targetTable: "parent_entities",
              targetColumn: "id",
              onDelete: "CASCADE",
              onUpdate: "RESTRICT",
            },
          ],
          checkConstraints: ["qty > 0 AND qty < 1000"],
        },
      }),
    );
    expect(childRes["success"]).toBe(true);
    expect(String(childRes["sql"])).toContain(
      "CHECK (price > 0 AND price < 100000)",
    );
    expect(String(childRes["sql"])).toContain("CHECK (qty > 0 AND qty < 1000)");
    expect(String(childRes["sql"])).toContain(
      'FOREIGN KEY ("parent_id") REFERENCES "parent_entities"("id") ON DELETE CASCADE ON UPDATE RESTRICT',
    );

    const strictWorRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "mcp_strict_kv",
          strict: true,
          withoutRowid: true,
          columns: [
            { name: "ns", type: "TEXT", nullable: false },
            { name: "k", type: "TEXT", nullable: false },
            { name: "v", type: "ANY" },
          ],
          primaryKey: ["ns", "k"],
        },
      }),
    );
    expect(strictWorRes["success"]).toBe(true);

    const descWor = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "mcp_strict_kv" },
      }),
    );
    expect(descWor["success"]).toBe(true);
    expect(descWor["strict"]).toBe(true);
    expect(descWor["withoutRowid"]).toBe(true);

    const tempAliasRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: null,
          name: "mcp_temp_tbl",
          temp: true,
          columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        },
      }),
    );
    expect(tempAliasRes["success"]).toBe(true);
    expect(String(tempAliasRes["sql"])).toContain('"temp"."mcp_temp_tbl"');
  });

  it("should filter FTS5, R-Tree shadow tables, and SpatiaLite system tables in sqlite_list_tables and omit undefined rowCount", async () => {
    const defaultList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: {},
      }),
    );
    expect(defaultList["success"]).toBe(true);
    const tables = Array.isArray(defaultList["tables"])
      ? defaultList["tables"].filter(isRecord)
      : [];
    const names = tables.map((t) => t["name"]);

    expect(names).toContain("parent_entities");
    expect(names).toContain('"dot.table"');
    expect(names).toContain("v_parent_emails");
    expect(names).toContain("bounds_rtree");
    expect(names).not.toContain("bounds_rtree_node");
    expect(names).not.toContain("bounds_rtree_rowid");
    expect(names).not.toContain("bounds_rtree_parent");
    expect(names).not.toContain("docs_fts");
    expect(names).not.toContain("docs_fts_data");
    expect(names).not.toContain("spatial_ref_sys");

    for (const entry of tables) {
      expect("rowCount" in entry).toBe(false);
      expect(typeof entry["columnCount"]).toBe("number");
    }

    // Verify direct handler return object also omits rowCount: undefined own-property
    const directRes = await directTools.get("sqlite_list_tables")?.({});
    if (isRecord(directRes) && Array.isArray(directRes["tables"])) {
      for (const item of directRes["tables"]) {
        expect(isRecord(item) && "rowCount" in item).toBe(false);
      }
    }

    const withSysList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: {
          excludeSystemTables: null,
          includeSystemTables: true,
          pattern: "spatial_%",
        },
      }),
    );
    expect(withSysList["success"]).toBe(true);
    expect(withSysList["count"]).toBe(1);
  });

  it("should return structured domain and VALIDATION_ERROR payloads on invalid inputs, unknown keys, and non-plain objects", async () => {
    // Domain error paths on sqlite_create_table
    const existsErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "parent_entities",
          ifNotExists: false,
          columns: [{ name: "id", type: "INTEGER" }],
        },
      }),
    );
    expect(existsErr["success"]).toBe(false);
    expect(existsErr["code"]).toBe("TABLE_ALREADY_EXISTS");

    const viewErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "v_parent_emails",
          ifNotExists: true,
          columns: [{ name: "id", type: "INTEGER" }],
        },
      }),
    );
    expect(viewErr["success"]).toBe(false);
    expect(viewErr["code"]).toBe("VIEW_ALREADY_EXISTS");

    const missingPkErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "bad_wor_no_pk",
          withoutRowid: true,
          columns: [{ name: "id", type: "INTEGER" }],
        },
      }),
    );
    expect(missingPkErr["success"]).toBe(false);
    expect(missingPkErr["code"]).toBe("MISSING_PRIMARY_KEY");

    const strictTypeErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "bad_strict_type",
          strict: true,
          columns: [{ name: "label", type: "VARCHAR(50)" }],
        },
      }),
    );
    expect(strictTypeErr["success"]).toBe(false);
    expect(strictTypeErr["code"]).toBe("INVALID_DATATYPE");

    for (const badCreateArgs of [
      {},
      { table: "t_extra", columns: [{ name: "id", type: "INTEGER" }], extraTop: 1 },
      {
        table: "t_col_extra",
        columns: [{ name: "id", type: "INTEGER", extraCol: true }],
      },
      {
        table: "t_fk_extra",
        columns: [{ name: "pid", type: "INTEGER" }],
        foreignKeys: [
          { column: "pid", targetTable: "parent_entities", extraFk: "nope" },
        ],
      },
      { table: "t_empty_cols", columns: [] },
      { table: "sqlite_reserved", columns: [{ name: "id", type: "INTEGER" }] },
    ]) {
      const mcpRes = await client.callTool({
        name: "sqlite_create_table",
        arguments: badCreateArgs,
      });
      const payload = extractToolPayload(mcpRes);
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");

      const directRes = await directTools.get("sqlite_create_table")?.(
        badCreateArgs,
      );
      expect(isRecord(directRes) && directRes["success"]).toBe(false);
      expect(isRecord(directRes) && directRes["code"]).toBe("VALIDATION_ERROR");
    }

    for (const badListArgs of [
      { unknownExtraKey: 123 },
      { includeViews: false },
      { limit: 0 },
      { limit: 1001 },
      { offset: -1 },
      { excludeSystemTables: "not_a_bool" },
    ]) {
      const mcpRes = await client.callTool({
        name: "sqlite_list_tables",
        arguments: badListArgs,
      });
      const payload = extractToolPayload(mcpRes);
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");

      const directRes = await directTools.get("sqlite_list_tables")?.(
        badListArgs,
      );
      expect(isRecord(directRes) && directRes["success"]).toBe(false);
      expect(isRecord(directRes) && directRes["code"]).toBe("VALIDATION_ERROR");
    }

    const dbNotFoundList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: { schema: "nonexistent_db" },
      }),
    );
    expect(dbNotFoundList["success"]).toBe(false);
    expect(dbNotFoundList["code"]).toBe("DATABASE_NOT_FOUND");

    for (const nonPlain of [new Date(), /abc/, new Uint8Array([1, 2])]) {
      for (const toolName of ["sqlite_create_table", "sqlite_list_tables"]) {
        const directNonPlain = await directTools.get(toolName)?.(nonPlain);
        expect(isRecord(directNonPlain) && directNonPlain["success"]).toBe(
          false,
        );
        expect(isRecord(directNonPlain) && directNonPlain["code"]).toBe(
          "VALIDATION_ERROR",
        );
      }
    }

    const undefList = await directTools.get("sqlite_list_tables")?.(undefined);
    expect(isRecord(undefList) && undefList["success"]).toBe(true);
  });

  it("handles padded quoted/schema-qualified table names, sqlite_ bypass, and NUL search bytes", async () => {
    const createWsQuoted = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: '  "_tmp_ws_q"  ',
          columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        },
      }),
    );
    expect(createWsQuoted["success"]).toBe(true);
    expect(createWsQuoted["sql"]).toContain('"_tmp_ws_q"');

    const descWsQuoted = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: '  "_tmp_ws_q"  ' },
      }),
    );
    expect(descWsQuoted["success"]).toBe(true);

    const createWsDot = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "main . _tmp_ws_dot",
          columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        },
      }),
    );
    expect(createWsDot["success"]).toBe(true);
    expect(createWsDot["sql"]).toContain('"main"."_tmp_ws_dot"');

    const descWsDot = extractToolPayload(
      await client.callTool({
        name: "sqlite_describe_table",
        arguments: { table: "main . _tmp_ws_dot" },
      }),
    );
    expect(descWsDot["success"]).toBe(true);

    const sqliteBypass = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: '  "sqlite_bypass"  ',
          columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        },
      }),
    );
    expect(sqliteBypass["success"]).toBe(false);
    expect(sqliteBypass["code"]).toBe("VALIDATION_ERROR");

    const directNulSearch = await directTools.get("sqlite_list_tables")?.({
      search: "test\x00bad",
    });
    expect(isRecord(directNulSearch) && directNulSearch["success"]).toBe(
      false,
    );
    expect(isRecord(directNulSearch) && directNulSearch["code"]).toBe(
      "VALIDATION_ERROR",
    );

    const mcpNulSearch = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: { search: "test\x00bad" },
      }),
    );
    expect(mcpNulSearch["success"]).toBe(false);
    expect(mcpNulSearch["code"]).toBe("VALIDATION_ERROR");
  });

  it("should gate Code Mode heuristics behind isCodeMode: true and reject dirty/prototype inputs", async () => {
    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_gate_only (id INTEGER PRIMARY KEY)",
    );

    // Direct MCP rejects undocumented aliases, string/container coercions, and swaps
    for (const badDirectCreate of [
      {
        table: "bad_not_null",
        columns: [{ name: "id", type: "INTEGER", notNull: true }],
      },
      {
        table: "bad_refs",
        columns: [{ name: "pid", type: "INTEGER" }],
        foreignKeys: [{ column: "pid", references: "parent_entities(id)" }],
      },
      {
        table: "bad_str_cols",
        columns: '[{"name":"id","type":"INTEGER"}]',
      },
      {
        table: "bad_str_pk",
        columns: [{ name: "id", type: "INTEGER" }],
        primaryKey: "id",
      },
      {
        table: "bad_str_bool",
        columns: [{ name: "id", type: "INTEGER" }],
        strict: "yes",
      },
      {
        table_name: "bad_snake",
        columns: [{ name: "id", type: "INTEGER" }],
      },
    ]) {
      const mcpRes = await client.callTool({
        name: "sqlite_create_table",
        arguments: badDirectCreate as Record<string, unknown>,
      });
      const payload = extractToolPayload(mcpRes);
      expect(payload["success"], JSON.stringify(badDirectCreate)).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_create_table")?.(
        badDirectCreate,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");
    }

    const directSwapCreate = extractToolPayload(
      await client.callTool({
        name: "sqlite_create_table",
        arguments: {
          table: "temp",
          schema: "direct_no_swap",
          columns: [{ name: "id", type: "INTEGER" }],
        },
      }),
    );
    expect(directSwapCreate["success"]).toBe(false);
    expect(directSwapCreate["code"]).toBe("DATABASE_NOT_FOUND");

    // Direct MCP does not swap schema/search or promote search:"temp" to schema:"temp"
    const directSwapList = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: { schema: "parent_entities", search: "temp" },
      }),
    );
    expect(directSwapList["success"]).toBe(false);
    expect(directSwapList["code"]).toBe("DATABASE_NOT_FOUND");

    const directSearchTemp = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: { search: "temp" },
      }),
    );
    expect(directSearchTemp["success"]).toBe(true);
    expect(directSearchTemp["count"]).toBe(0);

    const directQualSearch = extractToolPayload(
      await client.callTool({
        name: "sqlite_list_tables",
        arguments: { search: "temp.temp_gate_only" },
      }),
    );
    expect(directQualSearch["success"]).toBe(true);
    expect(directQualSearch["count"]).toBe(0);

    for (const badDirectList of [
      { limit: "5" },
      { excludeSystemTables: "true" },
      { exclude_system: true },
      { excludeSystemTables: [true] },
    ]) {
      const mcpRes = await client.callTool({
        name: "sqlite_list_tables",
        arguments: badDirectList as Record<string, unknown>,
      });
      const payload = extractToolPayload(mcpRes);
      expect(payload["success"], JSON.stringify(badDirectList)).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");
    }

    // Dirty containers, Symbols, own __proto__, non-plain objects, and circular/RegExp defaultValue
    const dirtyArr = Object.assign(["temp"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["temp"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["search", "temp"]]), { extra: 1 });
    const symObj: Record<string | symbol, unknown> = { [Symbol("k")]: 1 };
    const protoObj = JSON.parse(
      '{"table":"proto_tbl","columns":[{"name":"id","type":"INTEGER"}],"__proto__":{"polluted":true}}',
    ) as unknown;
    const circularDef: Record<string, unknown> = {};
    circularDef["self"] = circularDef;

    for (const badObj of [
      null,
      new Error("boom"),
      new URL("https://example.com"),
      Object.create({ table: "x", columns: [{ name: "id", type: "INTEGER" }] }),
      symObj,
      protoObj,
      dirtyArr,
      dirtySet,
      dirtyMap,
      new Map([["table", "map_tbl"]]),
      new Set(["temp"]),
      ["temp"],
    ]) {
      for (const toolName of ["sqlite_create_table", "sqlite_list_tables"]) {
        const res = (await directTools.get(toolName)?.(badObj)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.error ?? "").not.toMatch(/received symbol/i);
      }
    }

    for (const badDef of [/regex/, new Error("def"), circularDef]) {
      const res = (await directTools.get("sqlite_create_table")?.({
        table: "bad_def_obj",
        columns: [{ name: "id", type: "INTEGER", defaultValue: badDef }],
      })) as { success: boolean; code?: string; error?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
      expect(res.error ?? "").not.toMatch(/received symbol/i);
    }

    // Code Mode retains full flexibility while still blocking dirty/proto inputs
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    } as never);
    const cmCreate = (await api.schema["createTable"]?.({
      table: "temp",
      schema: "cm_gate_tbl",
      columns: new Set([{ col: "id", dataType: "INTEGER", pk: true, notNull: true }]),
    })) as { success: boolean; sql?: string };
    expect(cmCreate.success).toBe(true);
    expect(cmCreate.sql).toContain('"temp"."cm_gate_tbl"');

    const cmList = (await api.schema["listTables"]?.("temp", "cm_gate_%")) as {
      success: boolean;
      tables: { name: string }[];
    };
    expect(cmList.success).toBe(true);
    expect(cmList.tables.map((t) => t.name)).toEqual(["cm_gate_tbl"]);

    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_table");
    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_tables");
    for (const dirtyCm of [dirtyArr, dirtySet, dirtyMap, protoObj, symObj]) {
      const r1 = (await createDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string; error?: string };
      expect(r1.success).toBe(false);
      expect(r1.code).toBe("VALIDATION_ERROR");
      expect(r1.error ?? "").not.toMatch(/received symbol/i);
      const r2 = (await listDef?.handler(dirtyCm, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string; error?: string };
      expect(r2.success).toBe(false);
      expect(r2.code).toBe("VALIDATION_ERROR");
      expect(r2.error ?? "").not.toMatch(/received symbol/i);
    }
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("rejects cycles, sparse arrays, own constructor/prototype keys, spoofed containers, NaN, and blank canonical overrides without symbol leaks", async () => {
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("search", cyclicMap);
    const sparseArr = new Array<unknown>(2);
    const nonEnumCtor: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["search", "parent_%"];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield "main";
      },
    }) as unknown;

    for (const badInput of [
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      spoofedMap,
      spoofedSet,
      { limit: Number.NaN },
      { limit: Number.POSITIVE_INFINITY },
      { limit: 2n },
      { search: { nested: Number.NaN } },
    ]) {
      const listDirect = (await directTools.get("sqlite_list_tables")?.(
        badInput,
      )) as { success: boolean; code?: string; error?: string };
      expect(listDirect.success).toBe(false);
      expect(listDirect.code).toBe("VALIDATION_ERROR");
      expect(listDirect.error ?? "").not.toMatch(/received symbol/i);

      const listCm = ListTablesCodeModeValidationSchema.safeParse(badInput);
      if (!listCm.success) {
        expect(
          listCm.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    // Code Mode specifically must reject cyclic, sparse, spoofed, and non-plain column/FK inputs cleanly
    const listDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_list_tables");
    const createDef = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_create_table");
    for (const badCmOnly of [
      cyclicArr,
      cyclicObj,
      cyclicSet,
      cyclicMap,
      sparseArr,
      nonEnumCtor,
      nonEnumProto,
      spoofedMap,
      spoofedSet,
      { limit: Number.NaN },
    ]) {
      const cmListRes = (await listDef?.handler(badCmOnly, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string; error?: string };
      expect(cmListRes.success).toBe(false);
      expect(cmListRes.code).toBe("VALIDATION_ERROR");
      expect(cmListRes.error ?? "").not.toMatch(/received symbol/i);

      const cmCreateRes = (await createDef?.handler(badCmOnly, {
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      } as never)) as { success: boolean; code?: string; error?: string };
      expect(cmCreateRes.success).toBe(false);
      expect(cmCreateRes.code).toBe("VALIDATION_ERROR");
      expect(cmCreateRes.error ?? "").not.toMatch(/received symbol/i);
    }

    const badColCm = CreateTableCodeModeValidationSchema.safeParse({
      table: "cm_bad_col",
      columns: [new Date()],
    });
    expect(badColCm.success).toBe(false);
    if (!badColCm.success) {
      expect(
        badColCm.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }

    const badFkCm = CreateTableCodeModeValidationSchema.safeParse({
      table: "cm_bad_fk",
      columns: [{ name: "id", type: "INTEGER" }],
      foreignKeys: [new Date()],
    });
    expect(badFkCm.success).toBe(false);
    if (!badFkCm.success) {
      expect(
        badFkCm.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }

    // Shared non-cyclic DAG object in defaultValue must still pass
    const sharedDefault = { ok: true };
    const dagCreate = (await directTools.get("sqlite_create_table")?.({
      table: "dag_default_tbl",
      columns: [
        { name: "a", type: "TEXT", defaultValue: sharedDefault },
        { name: "b", type: "TEXT", defaultValue: sharedDefault },
      ],
    })) as { success: boolean };
    expect(dagCreate.success).toBe(true);

    // Nested NaN in defaultValue must be rejected cleanly
    const nanNested = (await directTools.get("sqlite_create_table")?.({
      table: "bad_nested_nan",
      columns: [
        { name: "a", type: "TEXT", defaultValue: { nested: Number.NaN } },
      ],
    })) as { success: boolean; code?: string; error?: string };
    expect(nanNested.success).toBe(false);
    expect(nanNested.code).toBe("VALIDATION_ERROR");
    expect(nanNested.error ?? "").not.toMatch(/received symbol/i);

    // Blank canonical overrides must be rejected in Direct MCP (both wire and direct handler)
    for (const blankCreate of [
      {
        table: "",
        tableName: "blank_canon_create",
        columns: [{ name: "id", type: "INTEGER" }],
      },
      {
        table: '""',
        tableName: "blank_quoted_canon_create",
        columns: [{ name: "id", type: "INTEGER" }],
      },
      {
        table: "blank_schema_canon_create",
        schema: "",
        database: "temp",
        columns: [{ name: "id", type: "INTEGER" }],
      },
      {
        table: "blank_quoted_schema_canon_create",
        schema: '""',
        database: "temp",
        columns: [{ name: "id", type: "INTEGER" }],
      },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_create_table",
          arguments: blankCreate,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(blankCreate)).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_create_table")?.(
        blankCreate,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");
    }

    for (const blankList of [
      { schema: "", database: "temp" },
      { schema: '""', database: "temp" },
      { search: "", pattern: "parent_%" },
      { search: '""', filter: "parent_%" },
      { pattern: "", like: "parent_%" },
    ]) {
      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_list_tables",
          arguments: blankList,
        }),
      );
      expect(mcpRes["success"], JSON.stringify(blankList)).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const directRes = (await directTools.get("sqlite_list_tables")?.(
        blankList,
      )) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");
    }
    expect(CreateTableValidationSchema.safeParse(null).success).toBe(false);
    expect(ListTablesValidationSchema.safeParse(null).success).toBe(false);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "Schema Tools Part 1 E2E MCP + Code Mode Parity (%s)",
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
        const server = new McpServer({
          name: `schema1-${backend}`,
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
              name: "sqlite_create_table",
              arguments: {
                table: "parity_items",
                strict: true,
                columns: [
                  { name: "id", type: "INTEGER", primaryKey: true },
                  { name: "label", type: "TEXT", nullable: false },
                ],
              },
            }),
          );
          expect(createDirect["success"]).toBe(true);

          const listDirect = extractToolPayload(
            await client.callTool({
              name: "sqlite_list_tables",
              arguments: { search: "parity_%" },
            }),
          );
          expect(listDirect["success"]).toBe(true);
          expect(listDirect["count"]).toBe(1);

          const api = createSqliteApi(adapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            isCodeMode: true,
          } as never);
          const createCm = (await api.schema["createTable"]?.(
            "temp",
            "parity_cm",
            [{ name: "id", type: "INTEGER", primaryKey: true }],
            true,
            true,
          )) as { success: boolean; sql?: string };
          expect(createCm.success).toBe(true);
          expect(createCm.sql).toContain('"temp"."parity_cm"');

          const listCm = (await api.schema["listTables"]?.(
            "temp",
            "parity_%",
          )) as { success: boolean; count: number };
          expect(listCm.success).toBe(true);
          expect(listCm.count).toBe(1);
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
