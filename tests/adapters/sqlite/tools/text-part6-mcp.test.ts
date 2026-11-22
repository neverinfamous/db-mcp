/**
 * End-to-End MCP Protocol Tests for `sqlite_text_normalize` and `sqlite_text_validate`
 *
 * Tests `tools/list` JSON Schema hygiene, documented aliases, Unicode modes,
 * validation patterns, `<`/`>` WHERE filters, surrogate safety, SQLite < 3.45
 * JSONB guard, schema validation, and structured error handling over
 * `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  isJsonbSupported,
  setJsonbSupported,
} from "../../../../src/adapters/sqlite/json-utils.js";
import {
  SqliteAdapter,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

let adapter: TestAdapter;
let mcpServer: McpServer;
let client: Client;

function extractJsonRecord(
  result: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) {
        return parsed;
      }
    }
  }
  throw new Error("Expected JSON object in MCP tool response");
}

async function callToolJson(
  name: string,
  args: Record<string, unknown>,
): Promise<{
  raw: Awaited<ReturnType<Client["callTool"]>>;
  data: Record<string, unknown>;
}> {
  const raw = await client.callTool({ name, arguments: args });
  return { raw, data: extractJsonRecord(raw) };
}

function getRows(data: Record<string, unknown>): Record<string, unknown>[] {
  const rows = data["rows"];
  if (!Array.isArray(rows)) {
    throw new Error(`Expected rows array in: ${JSON.stringify(data)}`);
  }
  return rows.filter(isRecord);
}

describe("Text Part 6 MCP End-to-End Tests (normalize & validate)", () => {
  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_norm_users (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT,
        phone TEXT,
        url TEXT,
        uuid_col TEXT,
        ip TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_norm_users (id, name, email, phone, url, uuid_col, ip) VALUES
        (1, 'Café Décor Light', 'john.doe@example.com', '+1-555-010-1234', 'https://example.com/docs', '550e8400-e29b-41d4-a716-446655440000', '192.168.1.1'),
        (2, 'Cafe\u0301 ﬁle', 'jane.smith@company.org', '(555) 234-5678', 'http://localhost:8080/api', '123e4567-e89b-12d3-a456-426614174000', '10.0.0.255'),
        (3, NULL, 'not-an-email', NULL, 'ftp://invalid url ', 'not-a-uuid', '999.0.0.1'),
        (4, '${"a".repeat(99)}🚀tail', 'ALICE@UNIVERSITY.EDU', '+44 20 7946 0958', 'https://sub.domain.org/path?q=1', 'A0EEBC99-9C0B-4EF8-BB6D-6BB9BD380A11', '255.255.255.255')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_wr (
        k1 TEXT,
        k2 BLOB,
        txt TEXT,
        PRIMARY KEY (k1, k2)
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_wr (k1, k2, txt) VALUES
        ('r1', X'ABCD', 'Café'),
        ('r2', X'1234', 'bad-val')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_collision (
        id INTEGER PRIMARY KEY,
        __mcp_norm_value__ TEXT,
        __mcp_val_value__ TEXT,
        __mcp_rowid__ TEXT,
        big_num INTEGER,
        raw_blob BLOB
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO mcp_collision VALUES (1, 'Café', 'invalid_email', 'user_col', 9007199254740993, X'68656c6c6f')",
    );

    await adapter.executeWriteQuery(`
      CREATE VIEW mcp_keyless_view AS
      SELECT 'user_rowid' AS __mcp_rowid__, 'bad-email' AS email
    `);

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_norm (
        id INTEGER PRIMARY KEY,
        val TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO temp_norm (id, val) VALUES (1, 'temp@example.com')",
    );

    mcpServer = new McpServer({
      name: "db-mcp-test-text-part6",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "text,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["text"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client-part6", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes strict non-clobbering JSON Schemas via tools/list", async () => {
    const { tools } = await client.listTools();
    for (const toolName of ["sqlite_text_normalize", "sqlite_text_validate"]) {
      const tool = tools.find((t) => t.name === toolName);
      expect(tool, toolName).toBeDefined();
      const inputSchema = tool?.inputSchema;
      expect(inputSchema?.additionalProperties, toolName).toBe(false);
      const required = inputSchema?.required;
      expect(
        required === undefined || required.length === 0,
        `${toolName}.required`,
      ).toBe(true);
      const props = inputSchema?.properties;
      expect(isRecord(props), `${toolName}.properties`).toBe(true);
      if (isRecord(props)) {
        for (const [propKey, propVal] of Object.entries(props)) {
          expect(isRecord(propVal), `${toolName}.${propKey}`).toBe(true);
          if (isRecord(propVal)) {
            expect(propVal["default"], `${toolName}.${propKey}.default`).toBeUndefined();
            expect(
              typeof propVal["description"] === "string" &&
                propVal["description"].length > 0,
              `${toolName}.${propKey}.description`,
            ).toBe(true);
          }
        }
      }
    }
  });

  it("sqlite_text_normalize handles all modes, Unicode combining marks, accents alias, NULLs, pagination, and aliases", async () => {
    // NFC vs NFD on combining mark ('Cafe\u0301 ﬁle' on id = 2)
    const { data: nfcRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfc",
      whereClause: "id = 2",
    });
    expect(nfcRes["success"]).toBe(true);
    const nfcRows = getRows(nfcRes);
    expect(nfcRows[0]?.["normalized"]).toBe("Café ﬁle");
    expect(nfcRows[0]?.["matches"]).toBe(false);

    const { data: nfdRes } = await callToolJson("sqlite_text_normalize", {
      tableName: "mcp_norm_users",
      columnName: "name",
      form: "nfd",
      conditions: [{ column: "id", operator: "=", value: 1 }],
    });
    expect(nfdRes["success"]).toBe(true);
    expect(getRows(nfdRes)[0]?.["normalized"]).toBe("Cafe\u0301 De\u0301cor Light");

    // NFKC / NFKD ligature expansion on 'ﬁ'
    const { data: nfkcRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfkc",
      whereClause: "id = 2",
    });
    expect(getRows(nfkcRes)[0]?.["normalized"]).toBe("Café file");

    const { data: nfkdRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfkd",
      whereClause: "id = 2",
    });
    expect(getRows(nfkdRes)[0]?.["normalized"]).toBe("Cafe\u0301 file");

    // strip_accents & accents alias
    const { data: stripRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "strip_accents",
      whereClause: "id = 1",
    });
    expect(getRows(stripRes)[0]?.["normalized"]).toBe("Cafe Decor Light");

    const { data: aliasAccentsRes } = await callToolJson("sqlite_text_normalize", {
      tbl: "mcp_norm_users",
      col: "name",
      normalization: "accents",
      where: "id < 2",
    });
    expect(aliasAccentsRes["success"]).toBe(true);
    expect(getRows(aliasAccentsRes)[0]?.["normalized"]).toBe("Cafe Decor Light");

    // NULL handling, surrogate-safe 100-char truncation, pagination, and empty result
    const { data: nullRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfc",
      conditions: [
        { column: "id", operator: ">", value: 2 },
        { column: "id", operator: "<=", value: 4 },
      ],
      limit: 1,
      offset: 0,
    });
    expect(getRows(nullRes)[0]).toEqual({
      rowid: 3,
      normalized: null,
      matches: true,
    });

    const { data: truncRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfc",
      whereClause: "id = 4",
    });
    expect(getRows(truncRes)[0]?.["normalized"]).toBe("a".repeat(99) + "...");

    const { data: emptyRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfc",
      whereClause: "id > 999",
    });
    expect(emptyRes).toEqual({
      success: true,
      rowCount: 0,
      rows: [],
    });
  });

  it("sqlite_text_validate handles all built-in patterns, custom regex, NULLs, < / > WHERE filters, pagination, and aliases", async () => {
    const { data: emailRes } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "email",
    });
    expect(emailRes["success"]).toBe(true);
    expect(emailRes["totalRows"]).toBe(4);
    expect(emailRes["validCount"]).toBe(3);
    expect(emailRes["invalidCount"]).toBe(1);

    const { data: phoneRes } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "phone",
      pattern: "phone",
    });
    expect(phoneRes["success"]).toBe(true);
    expect(phoneRes["validCount"]).toBe(3);
    expect(phoneRes["invalidCount"]).toBe(1);
    expect(phoneRes["invalidRows"]).toEqual([{ value: null, rowid: 3 }]);

    const { data: urlRes } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "url",
      pattern: "url",
    });
    expect(urlRes["validCount"]).toBe(3);
    expect(urlRes["invalidCount"]).toBe(1);

    const { data: uuidRes } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "uuid_col",
      pattern: "uuid",
    });
    expect(uuidRes["validCount"]).toBe(3);
    expect(uuidRes["invalidCount"]).toBe(1);

    const { data: ipv4Res } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "ip",
      pattern: "ipv4",
    });
    expect(ipv4Res["validCount"]).toBe(3);
    expect(ipv4Res["invalidCount"]).toBe(1);

    // Custom pattern + flags + maxErrors alias + < / > conditions + pagination
    const { data: customRes } = await callToolJson("sqlite_text_validate", {
      tbl: "mcp_norm_users",
      col: "email",
      validationType: "custom",
      regex: "^[A-Z.]+@",
      flags: "i",
      maxErrors: 1,
      maxRows: 3,
      skip: 1,
      conditions: [{ column: "id", operator: "<", value: 5 }],
    });
    expect(customRes["success"]).toBe(true);
    expect(customRes["totalRows"]).toBe(3);
    expect(customRes["validCount"]).toBe(2);
    expect(customRes["invalidCount"]).toBe(1);
    expect(customRes["truncated"]).toBeUndefined();

    // maxInvalid truncation + maxInvalid: 0
    const { data: truncZero } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "custom",
      customPattern: "^nope$",
      maxInvalid: 0,
    });
    expect(truncZero["invalidCount"]).toBe(4);
    expect(truncZero["invalidRows"]).toEqual([]);
    expect(truncZero["truncated"]).toBe(true);

    // Empty result set
    const { data: emptyVal } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "email",
      whereClause: "id > 999",
    });
    expect(emptyVal).toEqual({
      success: true,
      totalRows: 0,
      validCount: 0,
      invalidCount: 0,
      invalidRows: [],
    });
  });

  it("handles WITHOUT ROWID, 64-bit ints, internal column collisions, keyless views, and SQLite < 3.45 JSONB guard", async () => {
    const { data: wrNorm } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_wr",
      column: "txt",
      mode: "strip_accents",
    });
    expect(wrNorm["success"]).toBe(true);
    expect(getRows(wrNorm)[0]?.["rowid"]).toBe(`["r1","X'ABCD'"]`);

    const { data: collisionNorm } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_collision",
      column: "__mcp_norm_value__",
      mode: "strip_accents",
    });
    expect(collisionNorm["success"]).toBe(true);
    expect(getRows(collisionNorm)[0]).toEqual({
      rowid: 1,
      original: "Café",
      normalized: "Cafe",
      matches: false,
    });

    const { data: bigVal } = await callToolJson("sqlite_text_validate", {
      table: "mcp_collision",
      column: "big_num",
      pattern: "custom",
      customPattern: "^9007199254740993$",
    });
    expect(bigVal["validCount"]).toBe(1);

    const { data: keylessViewVal } = await callToolJson("sqlite_text_validate", {
      table: "mcp_keyless_view",
      column: "email",
      pattern: "email",
    });
    expect(keylessViewVal["success"]).toBe(true);
    expect(keylessViewVal["invalidRows"]).toEqual([{ value: "bad-email" }]);

    // SQLite < 3.45 JSONB compatibility guard
    const prevJsonb = isJsonbSupported();
    setJsonbSupported(false);
    try {
      const { data: legacyNorm } = await callToolJson("sqlite_text_normalize", {
        table: "mcp_collision",
        column: "raw_blob",
        mode: "nfc",
      });
      expect(legacyNorm["success"]).toBe(true);
      expect(getRows(legacyNorm)[0]?.["normalized"]).toBe("hello");

      const { data: legacyVal } = await callToolJson("sqlite_text_validate", {
        table: "mcp_collision",
        column: "raw_blob",
        pattern: "custom",
        customPattern: "^hello$",
      });
      expect(legacyVal["success"]).toBe(true);
      expect(legacyVal["validCount"]).toBe(1);
    } finally {
      setJsonbSupported(prevJsonb);
    }
  });

  it("enforces explicit schema resolution, strict unknown-key rejection, and structured error codes", async () => {
    const { data: tempVal } = await callToolJson("sqlite_text_validate", {
      table: "temp_norm",
      schema: "temp",
      column: "val",
      pattern: "email",
    });
    expect(tempVal["success"]).toBe(true);
    expect(tempVal["validCount"]).toBe(1);

    // Cross-schema TABLE_NOT_FOUND (main-only table queried with schema: 'temp')
    const { data: crossSchemaMissing } = await callToolJson(
      "sqlite_text_normalize",
      {
        table: "mcp_norm_users",
        schema: "temp",
        column: "name",
        mode: "nfc",
      },
    );
    expect(crossSchemaMissing["success"]).toBe(false);
    expect(crossSchemaMissing["code"]).toBe("TABLE_NOT_FOUND");

    // DATABASE_NOT_FOUND on unknown attached schema
    const { data: dbNotFound } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      schema: "nonexistent_db",
      column: "email",
      pattern: "email",
    });
    expect(dbNotFound["success"]).toBe(false);
    expect(dbNotFound["code"]).toBe("DATABASE_NOT_FOUND");

    // INVALID_IDENTIFIER on blank schema
    const { data: badSchemaId } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      schema: "   ",
      column: "name",
      mode: "nfc",
    });
    expect(badSchemaId["success"]).toBe(false);
    expect(badSchemaId["code"]).toBe("INVALID_IDENTIFIER");

    // TABLE_NOT_FOUND, COLUMN_NOT_FOUND, UNSAFE_WHERE_CLAUSE
    const { data: tblNotFound } = await callToolJson("sqlite_text_normalize", {
      table: "missing_tbl",
      column: "name",
      mode: "nfc",
    });
    expect(tblNotFound["code"]).toBe("TABLE_NOT_FOUND");

    const { data: colNotFound } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "missing_col",
      pattern: "email",
    });
    expect(colNotFound["code"]).toBe("COLUMN_NOT_FOUND");

    const { data: unsafeWhere } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "email",
      whereClause: "1=1; DROP TABLE mcp_norm_users",
    });
    expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    // Missing customPattern, invalid regex syntax, inline flag (?i), invalid mode, ReDoS timeout
    const { data: missingCustom } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "custom",
    });
    expect(missingCustom["code"]).toBe("VALIDATION_ERROR");

    const { data: invalidRegex } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "custom",
      customPattern: "[unterminated(",
    });
    expect(invalidRegex["code"]).toBe("INVALID_REGEX_PATTERN");

    const { data: inlineMod } = await callToolJson("sqlite_text_validate", {
      table: "mcp_norm_users",
      column: "email",
      pattern: "custom",
      customPattern: "(?i)^john",
    });
    expect(inlineMod["code"]).toBe("INVALID_REGEX_PATTERN");

    const { data: invalidMode } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "bad_mode",
    });
    expect(invalidMode["code"]).toBe("VALIDATION_ERROR");

    // Unknown MCP argument rejected by top-level .strict() registration schema
    const { raw: unknownKeyRes } = await callToolJson("sqlite_text_normalize", {
      table: "mcp_norm_users",
      column: "name",
      mode: "nfc",
      unknownField: 123,
    });
    expect(unknownKeyRes.isError).toBe(true);

    // ReDoS timeout protection
    await adapter.executeWriteQuery(
      "CREATE TABLE mcp_redos (id INTEGER PRIMARY KEY, txt TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO mcp_redos VALUES (1, ?)",
      ["aaaaaaaaaaaaaaaaaaaaaaaaaaaa!"],
    );
    const { data: redosRes } = await callToolJson("sqlite_text_validate", {
      table: "mcp_redos",
      column: "txt",
      pattern: "custom",
      customPattern: "^(a+)+$",
    });
    expect(redosRes["success"]).toBe(false);
    expect(redosRes["code"]).toBe("REGEX_TIMEOUT");
  });

  it("supports snake_case aliases and omitted-table dotted columns while gating Code Mode heuristics and emitting structured boundary errors", async () => {
    const snakeNorm = await callToolJson("sqlite_text_normalize", {
      table_name: "mcp_norm_users",
      column_name: "name",
      mode: "strip_accents",
      where_clause: "id = 1",
      max_results: 5,
    });
    expect(snakeNorm.raw.isError).not.toBe(true);
    expect(snakeNorm.data["success"]).toBe(true);
    expect(getRows(snakeNorm.data)[0]?.["normalized"]).toBe("Cafe Decor Light");

    const snakeVal = await callToolJson("sqlite_text_validate", {
      table_name: "mcp_norm_users",
      column_name: "email",
      validation_type: "custom",
      custom_pattern: "^[A-Z.]+@",
      custom_flags: "i",
      max_invalid: 2,
      max_rows: 3,
      conditions: { id: 1 },
    });
    expect(snakeVal.raw.isError).not.toBe(true);
    expect(snakeVal.data["success"]).toBe(true);
    expect(snakeVal.data["validCount"]).toBe(1);

    // Omitted-table dotted column works in Direct MCP
    const omittedNorm = await callToolJson("sqlite_text_normalize", {
      column: "mcp_norm_users.name",
      mode: "strip_accents",
      conditions: { id: 1 },
    });
    expect(omittedNorm.raw.isError).not.toBe(true);
    expect(omittedNorm.data["success"]).toBe(true);
    expect(getRows(omittedNorm.data)[0]?.["normalized"]).toBe("Cafe Decor Light");

    const omittedVal = await callToolJson("sqlite_text_validate", {
      column: "mcp_norm_users.email",
      pattern: "email",
      conditions: { id: 1 },
    });
    expect(omittedVal.raw.isError).not.toBe(true);
    expect(omittedVal.data["success"]).toBe(true);
    expect(omittedVal.data["validCount"]).toBe(1);

    // Boundary & condition validation errors return structured handler payloads (not -32602)
    for (const [toolName, args] of [
      ["sqlite_text_normalize", {}],
      ["sqlite_text_validate", {}],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users", column: "name", mode: "nfc", limit: 0 },
      ],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users", column: "name", mode: "nfc", limit: 10001 },
      ],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users", column: "name", mode: "nfc", offset: -1 },
      ],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users", column: "name", mode: "nfc", conditions: [] },
      ],
      [
        "sqlite_text_normalize",
        {
          table: "mcp_norm_users",
          column: "name",
          mode: "nfc",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "custom",
          customPattern: "^a",
          customFlags: "z",
        },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "custom",
          customPattern: "a".repeat(201),
        },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "email",
          maxInvalid: -1,
        },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "email",
          limit: 10001,
        },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "email",
          conditions: [],
        },
      ],
    ] as const) {
      const res = await callToolJson(toolName, { ...args });
      expect(res.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(
        true,
      );
      expect(res.data["success"], `${toolName} ${JSON.stringify(args)}`).toBe(
        false,
      );
      expect(res.data["code"], `${toolName} ${JSON.stringify(args)}`).toBe(
        "VALIDATION_ERROR",
      );
      expect(
        typeof res.data["recoverable"],
        `${toolName} ${JSON.stringify(args)} recoverable`,
      ).toBe("boolean");
    }

    // Direct MCP gates Code Mode swapped-schema and table.column->mode/pattern heuristics
    for (const [toolName, args, expectedCode] of [
      [
        "sqlite_text_normalize",
        {
          table: "main",
          schema: "mcp_norm_users",
          column: "name",
          mode: "nfc",
        },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_text_validate",
        {
          table: "main",
          schema: "mcp_norm_users",
          column: "email",
          pattern: "email",
        },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users.name", column: "nfc" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_validate",
        { table: "mcp_norm_users.email", column: "email" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users.name", column: "name", mode: "nfc" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_text_validate",
        { table: "mcp_norm_users.email", column: "email", pattern: "email" },
        "TABLE_NOT_FOUND",
      ],
    ] as const) {
      const res = await callToolJson(toolName, { ...args });
      expect(res.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(
        true,
      );
      expect(res.data["success"], `${toolName} ${JSON.stringify(args)}`).toBe(
        false,
      );
      expect(res.data["code"], `${toolName} ${JSON.stringify(args)}`).toBe(
        expectedCode,
      );
    }

    // Direct MCP rejects Code Mode stringified numeric coercions at registration boundary
    for (const [toolName, args] of [
      [
        "sqlite_text_normalize",
        { table: "mcp_norm_users", column: "name", mode: "nfc", limit: "5" },
      ],
      [
        "sqlite_text_validate",
        {
          table: "mcp_norm_users",
          column: "email",
          pattern: "email",
          maxInvalid: "1",
        },
      ],
    ] as const) {
      const res = await callToolJson(toolName, { ...args });
      expect(res.raw.isError, `${toolName} ${JSON.stringify(args)}`).toBe(true);
      expect(res.data["code"], `${toolName} ${JSON.stringify(args)}`).toBe(
        "VALIDATION_ERROR",
      );
    }
  });
});

async function callParityToolJson(
  targetClient: Client | undefined,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  raw: Awaited<ReturnType<Client["callTool"]>>;
  data: Record<string, unknown>;
}> {
  if (targetClient === undefined) {
    throw new Error("Parity MCP client not initialized");
  }
  const raw = await targetClient.callTool({ name, arguments: args });
  return { raw, data: extractJsonRecord(raw) };
}

describe.each(["native", "wasm"] as const)(
  "Text Part 6 Native + WASM Parity & Input Hygiene [%s]",
  (backend) => {
    let parityAdapter: SqliteAdapterType | undefined;
    let parityServer: McpServer | undefined;
    let parityClient: Client | undefined;

    beforeAll(async () => {
      parityAdapter =
        backend === "native"
          ? asSqliteAdapter(new NativeSqliteAdapter())
          : new SqliteAdapter();
      await parityAdapter.connect({ type: "sqlite", database: ":memory:" });

      await parityAdapter.executeWriteQuery(`
        CREATE TABLE parity_texts (
          id INTEGER PRIMARY KEY,
          name TEXT,
          email TEXT,
          phone TEXT,
          big_int INTEGER,
          raw_blob BLOB
        )
      `);
      await parityAdapter.executeWriteQuery(`
        INSERT INTO parity_texts (id, name, email, phone, big_int, raw_blob) VALUES
          (1, 'Café', 'alice@example.com', '+1 (555) 123-4567', 9007199254740993, X'68656c6c6f'),
          (2, 'Cafe\u0301 ﬁle', 'invalid-email', NULL, -9007199254740993, NULL)
      `);

      await parityAdapter.executeWriteQuery(`
        CREATE TABLE parity_wr (
          k TEXT PRIMARY KEY,
          v TEXT
        ) WITHOUT ROWID
      `);
      await parityAdapter.executeWriteQuery(
        "INSERT INTO parity_wr (k, v) VALUES ('k1', 'Café'), ('k2', 'bad')",
      );

      await parityAdapter.executeWriteQuery(`
        CREATE VIEW parity_keyless_view AS
        SELECT 'user_rowid' AS __mcp_rowid__, 'not-an-email' AS email
      `);

      parityServer = new McpServer({
        name: `db-mcp-part6-parity-${backend}`,
        version: "1.0.0",
      });
      applyErrorPatch(parityServer);
      parityAdapter.registerTools(parityServer, {
        raw: "text,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["text"]),
        excludedTools: new Set(),
        includedTools: new Set(),
      });

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      await parityServer.connect(serverTransport);
      parityClient = new Client({
        name: `part6-parity-client-${backend}`,
        version: "1.0.0",
      });
      await parityClient.connect(clientTransport);
    });

    afterEach(() => {
      clearToolScopes();
    });

    afterAll(async () => {
      clearToolScopes();
      if (parityClient !== undefined) await parityClient.close();
      if (parityServer !== undefined) await parityServer.close();
      if (parityAdapter !== undefined) await parityAdapter.disconnect();
    });

    it("executes sqlite_text_normalize and sqlite_text_validate identically over MCP", async () => {
      const normRes = await callParityToolJson(
        parityClient,
        "sqlite_text_normalize",
        {
          table: "parity_texts",
          column: "name",
          mode: "strip_accents",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
      );
      expect(normRes.raw.isError).not.toBe(true);
      expect(normRes.data["success"]).toBe(true);
      expect(getRows(normRes.data)).toEqual([
        { rowid: 1, original: "Café", normalized: "Cafe", matches: false },
      ]);

      const nfkcRes = await callParityToolJson(
        parityClient,
        "sqlite_text_normalize",
        {
          table: "parity_texts",
          column: "name",
          mode: "nfkc",
          whereClause: "id = 2",
        },
      );
      expect(nfkcRes.data["success"]).toBe(true);
      expect(getRows(nfkcRes.data)[0]?.["normalized"]).toBe("Café file");

      const blobNormRes = await callParityToolJson(
        parityClient,
        "sqlite_text_normalize",
        {
          table: "parity_texts",
          column: "raw_blob",
          mode: "nfc",
        },
      );
      expect(blobNormRes.data["success"]).toBe(true);
      expect(getRows(blobNormRes.data)).toEqual([
        { rowid: 1, normalized: "hello", matches: true },
        { rowid: 2, normalized: null, matches: true },
      ]);

      const valEmail = await callParityToolJson(
        parityClient,
        "sqlite_text_validate",
        {
          table: "parity_texts",
          column: "email",
          pattern: "email",
        },
      );
      expect(valEmail.raw.isError).not.toBe(true);
      expect(valEmail.data).toEqual({
        success: true,
        totalRows: 2,
        validCount: 1,
        invalidCount: 1,
        invalidRows: [{ value: "invalid-email", rowid: 2 }],
      });

      const valPhone = await callParityToolJson(
        parityClient,
        "sqlite_text_validate",
        {
          table: "parity_texts",
          column: "phone",
          pattern: "phone",
        },
      );
      expect(valPhone.data).toEqual({
        success: true,
        totalRows: 2,
        validCount: 1,
        invalidCount: 1,
        invalidRows: [{ value: null, rowid: 2 }],
      });

      const valBigInt = await callParityToolJson(
        parityClient,
        "sqlite_text_validate",
        {
          table: "parity_texts",
          column: "big_int",
          pattern: "custom",
          customPattern: "^-?9007199254740993$",
        },
      );
      expect(valBigInt.data["validCount"]).toBe(2);
      expect(valBigInt.data["invalidCount"]).toBe(0);

      const valWr = await callParityToolJson(
        parityClient,
        "sqlite_text_validate",
        {
          table: "parity_wr",
          column: "v",
          pattern: "custom",
          customPattern: "^Café$",
        },
      );
      expect(valWr.data["validCount"]).toBe(1);
      expect(valWr.data["invalidRows"]).toEqual([{ value: "bad", rowid: "k2" }]);

      const valKeylessView = await callParityToolJson(
        parityClient,
        "sqlite_text_validate",
        {
          table: "parity_keyless_view",
          column: "email",
          pattern: "email",
        },
      );
      expect(valKeylessView.data["invalidRows"]).toEqual([
        { value: "not-an-email" },
      ]);
    });

    it("rejects dirty registration conditions, raw null/undefined, non-plain prototypes, containers, Symbol keys, cycles, and blank canonical overrides without symbol leaks", async () => {
      for (const [toolName, baseArgs] of [
        [
          "sqlite_text_normalize",
          { table: "parity_texts", column: "name", mode: "nfc" },
        ],
        [
          "sqlite_text_validate",
          { table: "parity_texts", column: "email", pattern: "email" },
        ],
      ] as const) {
        const regDirty = await callParityToolJson(parityClient, toolName, {
          ...baseArgs,
          conditions: [new Date()],
        });
        expect(regDirty.raw.isError, `${toolName} (${backend}) regDirty`).toBe(
          true,
        );
        expect(regDirty.data["code"], `${toolName} (${backend})`).toBe(
          "VALIDATION_ERROR",
        );
        expect(String(regDirty.data["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );
      }

      if (parityAdapter === undefined) {
        throw new Error("Parity adapter not initialized");
      }
      const toolMap = new Map(
        parityAdapter.getToolDefinitions().map((t) => [t.name, t.handler]),
      );
      const normHandler = toolMap.get("sqlite_text_normalize");
      const valHandler = toolMap.get("sqlite_text_validate");
      expect(normHandler).toBeDefined();
      expect(valHandler).toBeDefined();
      if (!normHandler || !valHandler) return;

      const ctx = {
        timestamp: new Date(),
        requestId: `part6-hygiene-${backend}`,
      };
      const cyclic: Record<string, unknown> = {
        table: "parity_texts",
        column: "name",
        mode: "nfc",
        pattern: "email",
      };
      cyclic["conditions"] = cyclic;

      const dirtyPayloads: unknown[] = [
        null,
        undefined,
        new Date(),
        new Error("err"),
        new URL("https://example.com"),
        new Map([["table", "parity_texts"]]),
        new Set(["parity_texts"]),
        ["parity_texts", "name", "nfc"],
        {
          table: "parity_texts",
          column: "name",
          mode: "nfc",
          pattern: "email",
          conditions: new Uint8Array([1, 2]),
        },
        {
          table: "parity_texts",
          column: "name",
          mode: "nfc",
          pattern: "email",
          [Symbol("sym")]: 1,
        },
        Object.defineProperty(
          {
            table: "parity_texts",
            column: "name",
            mode: "nfc",
            pattern: "email",
          },
          "__proto__",
          { value: { admin: true }, enumerable: true, configurable: true },
        ),
        Object.defineProperty(
          {
            table: "parity_texts",
            column: "name",
            mode: "nfc",
            pattern: "email",
          },
          "constructor",
          { value: "evil", enumerable: true, configurable: true },
        ),
        Object.defineProperty(
          {
            table: "parity_texts",
            column: "name",
            mode: "nfc",
            pattern: "email",
          },
          "prototype",
          { value: "evil", enumerable: true, configurable: true },
        ),
        cyclic,
        {
          table: "",
          tableName: "parity_texts",
          column: "name",
          mode: "nfc",
          pattern: "email",
        },
        {
          table: "parity_texts",
          column: "   ",
          col: "name",
          mode: "nfc",
          pattern: "email",
        },
      ];

      for (const [label, handler] of [
        ["sqlite_text_normalize", normHandler],
        ["sqlite_text_validate", valHandler],
      ] as const) {
        for (const payload of dirtyPayloads) {
          const rawRes = await handler(payload, ctx);
          expect(isRecord(rawRes), `${label} (${backend})`).toBe(true);
          if (!isRecord(rawRes)) continue;
          expect(rawRes["success"], `${label} (${backend})`).toBe(false);
          expect(rawRes["code"], `${label} (${backend})`).toBe(
            "VALIDATION_ERROR",
          );
          expect(typeof rawRes["recoverable"], `${label} (${backend})`).toBe(
            "boolean",
          );
          expect(String(rawRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    });
  },
);
