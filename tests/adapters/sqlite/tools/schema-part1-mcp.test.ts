/**
 * Schema Part 1 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_create_table` and `sqlite_list_tables`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, nested item schemas, field descriptions)
 * - Pre-parse alias idempotency (`tableName`, `name`, `tbl`, `database`, `temp`, `notNull`, `references`, `includeSystemTables`, `pattern`, `like`, `null` fallbacks)
 * - Angle-bracket CHECK constraints (`>`, `<`), `STRICT`, `WITHOUT ROWID`, composite PKs, FK actions, and generated columns over MCP
 * - FTS5, R-Tree shadow table, and SpatiaLite system table filtering + `exactOptionalPropertyTypes` (`rowCount` omitted when undefined)
 * - Structured `VALIDATION_ERROR` and domain error paths on unknown keys, invalid bounds/types, and non-plain objects (`Date`, `RegExp`, `Uint8Array`)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  CreateTableSchema,
  CreateTableValidationSchema,
  ListTablesSchema,
  ListTablesValidationSchema,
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
    expect(ListTablesSchema._zod.def.type).toBe("object");

    const createJsonSchema = z.toJSONSchema(CreateTableSchema, { io: "input" });
    expect(createJsonSchema.type).toBe("object");
    expect(createJsonSchema.additionalProperties).toBe(false);
    expect(createJsonSchema.required).toEqual(["columns"]);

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
      columns: [{ name: "id", type: "INTEGER", notNull: true }],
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
    expect(mcpCreate?.inputSchema.additionalProperties).toBe(false);
    expect(
      mcpCreate?.inputSchema.properties !== undefined
        ? Object.keys(mcpCreate.inputSchema.properties).sort()
        : [],
    ).toEqual(expectedCreateProps);

    const mcpList = listed.tools.find((t) => t.name === "sqlite_list_tables");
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
              notNull: true,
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
              references: "parent_entities(id)",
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
});
