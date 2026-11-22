/**
 * End-to-End MCP Protocol Tests for `sqlite_text_case` and `sqlite_text_substring`
 *
 * Tests `tools/list` JSON Schema hygiene, documented aliases, boundary semantics,
 * Unicode/surrogate safety, SQLite < 3.45 JSONB guard, schema validation, and
 * structured error handling over `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  isJsonbSupported,
  setJsonbSupported,
} from "../../../../src/adapters/sqlite/json-utils.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SqliteAdapter,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";

type BackendKind = "native" | "wasm";

let adapter: SqliteAdapterType;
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

function getResults(data: Record<string, unknown>): Record<string, unknown>[] {
  const results = data["results"];
  if (!Array.isArray(results)) {
    throw new Error(`Expected results array in: ${JSON.stringify(data)}`);
  }
  return results.filter(isRecord);
}

describe.each(["native", "wasm"] as const)(
  "Text Part 4 MCP End-to-End Tests (case & substring) [%s]",
  (backend: BackendKind) => {
    let hasJsonb = false;

    beforeAll(async () => {
      adapter =
        backend === "native"
          ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
          : new SqliteAdapter();
      await adapter.connect({ type: "sqlite", database: ":memory:" });
      hasJsonb = isJsonbSupported();

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_users (
        id INTEGER PRIMARY KEY,
        username TEXT,
        email TEXT,
        phone TEXT,
        note TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_users (id, username, email, phone, note) VALUES
        (1, 'johndoe', 'John.Doe@EXAMPLE.com', '+1-555-0101', 'Café Décor'),
        (2, 'janedoe', 'jane.smith@test.org', '+1-555-0102', 'große Straße'),
        (3, 'emojis', '🚀😀😃😄🎉', NULL, 'hi 😀😃😄🎉 end'),
        (4, NULL, NULL, NULL, NULL)
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_wr (
        code TEXT PRIMARY KEY,
        label TEXT NOT NULL
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO mcp_wr (code, label) VALUES
        ('k1', 'AlphaBeta'),
        ('k2', 'GammaDelta')
    `);

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_blobs (
        id INTEGER PRIMARY KEY,
        raw_blob BLOB,
        jdoc BLOB,
        big_int INTEGER
      )
    `);
    await adapter.executeWriteQuery(
      hasJsonb
        ? "INSERT INTO mcp_blobs (id, raw_blob, jdoc, big_int) VALUES (1, X'68656c6c6f', jsonb('{\"k\":\"Val\"}'), 9007199254740993)"
        : "INSERT INTO mcp_blobs (id, raw_blob, jdoc, big_int) VALUES (1, X'68656c6c6f', CAST('{\"k\":\"Val\"}' AS BLOB), 9007199254740993)",
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_shadow (
        id INTEGER PRIMARY KEY,
        __mcp_rowid__ TEXT,
        transformed TEXT,
        substring TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO mcp_shadow (id, __mcp_rowid__, transformed, substring) VALUES (10, 'shadow_rid', 'AbCd', 'XyZ123')",
    );

    const longEmojiPrefix = `${"a".repeat(9999)}😀xyz`;
    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_long (
        id INTEGER PRIMARY KEY,
        body TEXT
      )
    `);
    await adapter.executeWriteQuery("INSERT INTO mcp_long (id, body) VALUES (1, ?)", [
      longEmojiPrefix,
    ]);

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_texts (
        id INTEGER PRIMARY KEY,
        val TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO temp_texts (id, val) VALUES (1, 'TempValue')",
    );

    mcpServer = new McpServer({
      name: "db-mcp-test-text-part4",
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
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes clean strict non-clobbering schemas via tools/list", async () => {
    const { tools } = await client.listTools();
    for (const toolName of ["sqlite_text_case", "sqlite_text_substring"] as const) {
      const tool = tools.find((t) => t.name === toolName);
      expect(tool, toolName).toBeDefined();
      if (!tool) {
        continue;
      }
      const schema = tool.inputSchema;
      expect(schema.additionalProperties, toolName).toBe(false);
      expect(schema.required, toolName).toBeUndefined();
      const props = schema.properties;
      expect(isRecord(props), toolName).toBe(true);
      if (!isRecord(props)) {
        continue;
      }
      for (const [k, def] of Object.entries(props)) {
        expect(isRecord(def), `${toolName}.${k}`).toBe(true);
        if (isRecord(def)) {
          expect(typeof def["description"], `${toolName}.${k}`).toBe("string");
          expect(def["default"], `${toolName}.${k} no default`).toBeUndefined();
        }
      }
    }
  });

  it("handles sqlite_text_case modes, Unicode folding, NULLs, pagination, aliases, and < / > filters", async () => {
    const unicodeUpper = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "note",
      mode: "upper",
      conditions: [
        { column: "id", operator: ">", value: 0 },
        { column: "id", operator: "<", value: 3 },
      ],
    });
    expect(unicodeUpper.data["success"]).toBe(true);
    expect(getResults(unicodeUpper.data)).toEqual([
      { rowid: 1, transformed: "CAFÉ DÉCOR" },
      { rowid: 2, transformed: "GROSSE STRASSE" },
    ]);

    const withNulls = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "phone",
      mode: "lower",
      whereClause: "id > 2 AND id <= 4",
    });
    expect(withNulls.data["success"]).toBe(true);
    expect(getResults(withNulls.data)).toEqual([
      { rowid: 3, transformed: null },
      { rowid: 4, transformed: null },
    ]);

    const aliasRes = await callToolJson("sqlite_text_case", {
      tableName: "mcp_users",
      col: "email",
      caseMode: "lower",
      where: "id > 0 AND id < 4",
      maxResults: 1,
      skip: 1,
    });
    expect(aliasRes.data["success"]).toBe(true);
    expect(aliasRes.data["rowCount"]).toBe(1);
    expect(getResults(aliasRes.data)).toEqual([
      { rowid: 2, transformed: "jane.smith@test.org" },
    ]);

    const emptyRes = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "username",
      mode: "upper",
      whereClause: "id > 9999",
    });
    expect(emptyRes.data["success"]).toBe(true);
    expect(emptyRes.data["rowCount"]).toBe(0);
    expect(getResults(emptyRes.data)).toEqual([]);
  });

  it("handles sqlite_text_substring boundary semantics, Unicode, NULLs, aliases, and < / > filters", async () => {
    const oneBased = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "email",
      start: 1,
      length: 5,
      conditions: [{ column: "id", operator: "<", value: 3 }],
      limit: 1,
      offset: 1,
    });
    expect(oneBased.data["success"]).toBe(true);
    expect(getResults(oneBased.data)).toEqual([
      { rowid: 2, substring: "jane." },
    ]);

    const negStartOmittedLen = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "phone",
      start: -4,
      whereClause: "id IN (1, 3)",
    });
    expect(negStartOmittedLen.data["success"]).toBe(true);
    expect(getResults(negStartOmittedLen.data)).toEqual([
      { rowid: 1, substring: "0101" },
      { rowid: 3, substring: null },
    ]);

    const zeroStart = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      start: 0,
      length: 4,
      whereClause: "id = 1",
    });
    expect(zeroStart.data["success"]).toBe(true);
    expect(getResults(zeroStart.data)).toEqual([
      { rowid: 1, substring: "joh" },
    ]);

    const zeroLen = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      start: 1,
      length: 0,
      whereClause: "id = 1",
    });
    expect(getResults(zeroLen.data)).toEqual([{ rowid: 1, substring: "" }]);

    const negLen = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      start: 6,
      length: -2,
      whereClause: "id = 1",
    });
    expect(getResults(negLen.data)).toEqual([{ rowid: 1, substring: "nd" }]);

    const unicodeSub = await callToolJson("sqlite_text_substring", {
      tbl: "mcp_users",
      field: "email",
      startIndex: 2,
      numChars: 3,
      where: "id > 2 AND id < 4",
    });
    expect(unicodeSub.data["success"]).toBe(true);
    expect(getResults(unicodeSub.data)).toEqual([
      { rowid: 3, substring: "😀😃😄" },
    ]);

    const exceedLen = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      startPos: 5,
      len: 500,
      whereClause: "id = 1",
    });
    expect(getResults(exceedLen.data)).toEqual([{ rowid: 1, substring: "doe" }]);
  });

  it("preserves surrogate-safe truncation, WITHOUT ROWID, BLOBs, 64-bit ints, and SQLite <3.45 JSONB compatibility", async () => {
    const longCase = await callToolJson("sqlite_text_case", {
      table: "mcp_long",
      column: "body",
      mode: "upper",
    });
    expect(longCase.data["success"]).toBe(true);
    const caseStr = getResults(longCase.data)[0]?.["transformed"];
    expect(typeof caseStr).toBe("string");
    if (typeof caseStr === "string") {
      expect(caseStr.length).toBeLessThanOrEqual(10000);
      const lastCode = caseStr.charCodeAt(caseStr.length - 1);
      expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
    }

    const longSub = await callToolJson("sqlite_text_substring", {
      table: "mcp_long",
      column: "body",
      start: 1,
      length: 10000,
    });
    expect(longSub.data["success"]).toBe(true);
    const subStr = getResults(longSub.data)[0]?.["substring"];
    expect(typeof subStr).toBe("string");
    if (typeof subStr === "string") {
      expect(subStr.length).toBeLessThanOrEqual(10000);
      const lastCode = subStr.charCodeAt(subStr.length - 1);
      expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false);
    }

    const wrCase = await callToolJson("sqlite_text_case", {
      table: "mcp_wr",
      column: "label",
      mode: "lower",
      conditions: [{ column: "code", operator: "=", value: "k1" }],
    });
    expect(wrCase.data["success"]).toBe(true);
    expect(getResults(wrCase.data)).toEqual([
      { rowid: "k1", transformed: "alphabeta" },
    ]);

    const blobSub = await callToolJson("sqlite_text_substring", {
      table: "mcp_blobs",
      column: "raw_blob",
      start: 2,
      length: 3,
    });
    expect(blobSub.data["success"]).toBe(true);
    expect(getResults(blobSub.data)).toEqual([{ rowid: 1, substring: "ell" }]);

    const jbCase = await callToolJson("sqlite_text_case", {
      table: "mcp_blobs",
      column: "jdoc",
      mode: "upper",
    });
    expect(jbCase.data["success"]).toBe(true);
    expect(getResults(jbCase.data)).toEqual([
      { rowid: 1, transformed: '{"K":"VAL"}' },
    ]);

    const jbSub = await callToolJson("sqlite_text_substring", {
      table: "mcp_blobs",
      column: "jdoc",
      start: 2,
      length: 5,
    });
    expect(jbSub.data["success"]).toBe(true);
    expect(getResults(jbSub.data)).toEqual([{ rowid: 1, substring: '"k":"' }]);

    const shadowCase = await callToolJson("sqlite_text_case", {
      table: "mcp_shadow",
      column: "transformed",
      mode: "upper",
    });
    expect(shadowCase.data["success"]).toBe(true);
    expect(getResults(shadowCase.data)).toEqual([
      { rowid: 10, transformed: "ABCD" },
    ]);

    const shadowSub = await callToolJson("sqlite_text_substring", {
      table: "mcp_shadow",
      column: "substring",
      start: 1,
      length: 3,
    });
    expect(shadowSub.data["success"]).toBe(true);
    expect(getResults(shadowSub.data)).toEqual([
      { rowid: 10, substring: "XyZ" },
    ]);

    const bigIntCase = await callToolJson("sqlite_text_case", {
      table: "mcp_blobs",
      column: "big_int",
      mode: "upper",
    });
    expect(bigIntCase.data["success"]).toBe(true);
    expect(getResults(bigIntCase.data)).toEqual([
      { rowid: 1, transformed: "9007199254740993" },
    ]);

    // Simulate SQLite < 3.45 / WASM where json_valid(col, 8) is unsupported
    const originalJsonb = isJsonbSupported();
    setJsonbSupported(false);
    try {
      const legacyCase = await callToolJson("sqlite_text_case", {
        table: "mcp_blobs",
        column: "raw_blob",
        mode: "upper",
      });
      expect(legacyCase.data["success"]).toBe(true);
      expect(getResults(legacyCase.data)).toEqual([
        { rowid: 1, transformed: "HELLO" },
      ]);

      const legacySub = await callToolJson("sqlite_text_substring", {
        table: "mcp_blobs",
        column: "raw_blob",
        start: 1,
        length: 2,
      });
      expect(legacySub.data["success"]).toBe(true);
      expect(getResults(legacySub.data)).toEqual([
        { rowid: 1, substring: "he" },
      ]);

      const legacyJsonb = await callToolJson("sqlite_text_case", {
        table: "mcp_blobs",
        column: "jdoc",
        mode: "upper",
      });
      expect(legacyJsonb.data["success"]).toBe(true);
    } finally {
      setJsonbSupported(originalJsonb);
    }
  });

  it("supports snake_case aliases, string/map conditions, and handler VALIDATION_ERROR without raw -32602 leaks", async () => {
    const snakeCaseRes = await callToolJson("sqlite_text_case", {
      table_name: "mcp_users",
      column_name: "email",
      case_mode: "lower",
      where_clause: "id > 0 AND id < 4",
      max_results: 1,
      skip: 1,
    });
    expect(snakeCaseRes.raw.isError).not.toBe(true);
    expect(snakeCaseRes.data["success"]).toBe(true);
    expect(getResults(snakeCaseRes.data)).toEqual([
      { rowid: 2, transformed: "jane.smith@test.org" },
    ]);

    const snakeSubRes = await callToolJson("sqlite_text_substring", {
      table_name: "mcp_users",
      column_name: "username",
      start_index: 1,
      num_chars: 4,
      conditions: "id = 1",
      max_rows: 5,
    });
    expect(snakeSubRes.raw.isError).not.toBe(true);
    expect(snakeSubRes.data["success"]).toBe(true);
    expect(getResults(snakeSubRes.data)).toEqual([
      { rowid: 1, substring: "john" },
    ]);

    const mapCondCase = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "username",
      mode: "upper",
      conditions: { id: 1 },
    });
    expect(mapCondCase.raw.isError).not.toBe(true);
    expect(mapCondCase.data["success"]).toBe(true);
    expect(getResults(mapCondCase.data)).toEqual([
      { rowid: 1, transformed: "JOHNDOE" },
    ]);

    const boundaryCases: readonly [
      "sqlite_text_case" | "sqlite_text_substring",
      string,
      Record<string, unknown>,
    ][] = [
      [
        "sqlite_text_case",
        "limit: 0",
        { table: "mcp_users", column: "username", mode: "upper", limit: 0 },
      ],
      [
        "sqlite_text_case",
        "limit: 10001",
        { table: "mcp_users", column: "username", mode: "upper", limit: 10001 },
      ],
      [
        "sqlite_text_case",
        "limit: 1.5",
        { table: "mcp_users", column: "username", mode: "upper", limit: 1.5 },
      ],
      [
        "sqlite_text_case",
        "offset: -1",
        { table: "mcp_users", column: "username", mode: "upper", offset: -1 },
      ],
      [
        "sqlite_text_case",
        "offset: 1.5",
        { table: "mcp_users", column: "username", mode: "upper", offset: 1.5 },
      ],
      [
        "sqlite_text_case",
        "conditions: []",
        { table: "mcp_users", column: "username", mode: "upper", conditions: [] },
      ],
      [
        "sqlite_text_case",
        "conditions: empty str",
        { table: "mcp_users", column: "username", mode: "upper", conditions: "" },
      ],
      [
        "sqlite_text_case",
        "conditions invalid op",
        {
          table: "mcp_users",
          column: "username",
          mode: "upper",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
      ],
      [
        "sqlite_text_case",
        "conditions empty col",
        {
          table: "mcp_users",
          column: "username",
          mode: "upper",
          conditions: [{ column: "", operator: "=", value: 1 }],
        },
      ],
      [
        "sqlite_text_case",
        "conditions: null + blank where",
        {
          table: "mcp_users",
          column: "username",
          mode: "upper",
          conditions: null,
          where: "   ",
        },
      ],
      [
        "sqlite_text_substring",
        "start: 1.5",
        { table: "mcp_users", column: "username", start: 1.5 },
      ],
      [
        "sqlite_text_substring",
        "start > MAX_SAFE_INTEGER",
        {
          table: "mcp_users",
          column: "username",
          start: Number.MAX_SAFE_INTEGER + 1,
        },
      ],
      [
        "sqlite_text_substring",
        "length: 2.5",
        { table: "mcp_users", column: "username", start: 1, length: 2.5 },
      ],
      [
        "sqlite_text_substring",
        "length > MAX_SAFE_INTEGER",
        {
          table: "mcp_users",
          column: "username",
          start: 1,
          length: Number.MAX_SAFE_INTEGER + 1,
        },
      ],
      [
        "sqlite_text_substring",
        "limit: 0",
        { table: "mcp_users", column: "username", start: 1, limit: 0 },
      ],
      [
        "sqlite_text_substring",
        "offset: -1",
        { table: "mcp_users", column: "username", start: 1, offset: -1 },
      ],
      [
        "sqlite_text_substring",
        "conditions: []",
        { table: "mcp_users", column: "username", start: 1, conditions: [] },
      ],
      [
        "sqlite_text_substring",
        "conditions invalid op",
        {
          table: "mcp_users",
          column: "username",
          start: 1,
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
      ],
    ];

    for (const [toolName, label, args] of boundaryCases) {
      const res = await callToolJson(toolName, args);
      expect(res.raw.isError, `${toolName} ${label} isError`).not.toBe(true);
      expect(res.data["success"], `${toolName} ${label} success`).toBe(false);
      expect(res.data["code"], `${toolName} ${label} code`).toBe(
        "VALIDATION_ERROR",
      );
      expect(
        typeof res.data["recoverable"],
        `${toolName} ${label} recoverable`,
      ).toBe("boolean");
    }
  });

  it("enforces schema resolution and returns structured errors for invalid/missing targets and inputs", async () => {
    const tempCase = await callToolJson("sqlite_text_case", {
      table: "temp_texts",
      column: "val",
      mode: "upper",
      schema: "temp",
    });
    expect(tempCase.data["success"]).toBe(true);
    expect(getResults(tempCase.data)).toEqual([
      { rowid: 1, transformed: "TEMPVALUE" },
    ]);

    const tempSub = await callToolJson("sqlite_text_substring", {
      table: "temp_texts",
      column: "val",
      start: 1,
      length: 4,
      db: "temp",
    });
    expect(tempSub.data["success"]).toBe(true);
    expect(getResults(tempSub.data)).toEqual([
      { rowid: 1, substring: "Temp" },
    ]);

    // Missing explicit schema -> DATABASE_NOT_FOUND (including schema matching a real table name)
    for (const badDb of ["nonexistent_db", "mcp_users"]) {
      const caseMissingDb = await callToolJson("sqlite_text_case", {
        table: "mcp_users",
        column: "username",
        mode: "upper",
        schema: badDb,
      });
      expect(caseMissingDb.data["success"]).toBe(false);
      expect(caseMissingDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const subMissingDb = await callToolJson("sqlite_text_substring", {
        table: "mcp_users",
        column: "username",
        start: 1,
        schema: badDb,
      });
      expect(subMissingDb.data["success"]).toBe(false);
      expect(subMissingDb.data["code"]).toBe("DATABASE_NOT_FOUND");
    }

    // Invalid explicit schema identifier -> INVALID_IDENTIFIER
    for (const badSchema of ["", "   ", "main.sub", "main.", ".main"]) {
      const badCase = await callToolJson("sqlite_text_case", {
        table: "mcp_users",
        column: "username",
        mode: "upper",
        schema: badSchema,
      });
      expect(badCase.data["success"]).toBe(false);
      expect(badCase.data["code"]).toBe("INVALID_IDENTIFIER");

      const badSub = await callToolJson("sqlite_text_substring", {
        table: "mcp_users",
        column: "username",
        start: 1,
        schema: badSchema,
      });
      expect(badSub.data["success"]).toBe(false);
      expect(badSub.data["code"]).toBe("INVALID_IDENTIFIER");
    }

    // Cross-schema valid schema with missing table -> TABLE_NOT_FOUND
    const crossCase = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "username",
      mode: "upper",
      schema: "temp",
    });
    expect(crossCase.data["success"]).toBe(false);
    expect(crossCase.data["code"]).toBe("TABLE_NOT_FOUND");

    // Empty {} and explicit-schema missing mode/start -> handler VALIDATION_ERROR (not -32602)
    for (const [toolName, args] of [
      ["sqlite_text_case", {}],
      ["sqlite_text_substring", {}],
      [
        "sqlite_text_case",
        { schema: "aux_db", table: "users", column: "upper" },
      ],
      [
        "sqlite_text_substring",
        { schema: "aux_db", table: "users", column: "2" },
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "username", mode: "title" },
      ],
    ] as const) {
      const res = await callToolJson(toolName, { ...args });
      expect(res.data["success"], toolName).toBe(false);
      expect(res.data["code"], toolName).toBe("VALIDATION_ERROR");
    }

    // Omitted-table dotted column resolution works in Direct MCP
    const omittedCase = await callToolJson("sqlite_text_case", {
      column: "mcp_users.username",
      mode: "upper",
      conditions: { id: 1 },
    });
    expect(omittedCase.data["success"]).toBe(true);
    expect(getResults(omittedCase.data)).toEqual([
      { rowid: 1, transformed: "JOHNDOE" },
    ]);

    const omittedSub = await callToolJson("sqlite_text_substring", {
      column: "mcp_users.username",
      start: 1,
      length: 4,
      conditions: { id: 1 },
    });
    expect(omittedSub.data["success"]).toBe(true);
    expect(getResults(omittedSub.data)).toEqual([
      { rowid: 1, substring: "john" },
    ]);

    // Direct MCP must NOT apply Code Mode swapping/shifting heuristics
    const directGatedCases: readonly [
      "sqlite_text_case" | "sqlite_text_substring",
      Record<string, unknown>,
      string,
    ][] = [
      [
        "sqlite_text_case",
        { table: "mcp_users.username", column: "upper" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "main", mode: "username" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "main", schema: "mcp_users", column: "username", mode: "upper" },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users.main", column: "username", mode: "upper" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_text_substring",
        { table: "mcp_users.username", column: "2" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_substring",
        { table: "main", schema: "mcp_users", column: "username", start: 1 },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_text_substring",
        { table: "mcp_users.main", column: "username", start: 1 },
        "TABLE_NOT_FOUND",
      ],
    ];
    for (const [toolName, args, expectedCode] of directGatedCases) {
      const res = await callToolJson(toolName, args);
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

    // Wrong JSON types rejected strictly by MCP SDK registration schema / applyErrorPatch
    const badLimitType = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "username",
      mode: "upper",
      limit: "5",
    });
    expect(badLimitType.raw.isError).toBe(true);
    expect(badLimitType.data["code"]).toBe("VALIDATION_ERROR");

    const badStartType = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      start: "1",
    });
    expect(badStartType.raw.isError).toBe(true);
    expect(badStartType.data["code"]).toBe("VALIDATION_ERROR");

    // Missing table, missing column, unsafe whereClause
    const missingTable = await callToolJson("sqlite_text_substring", {
      table: "no_such_table",
      column: "username",
      start: 1,
    });
    expect(missingTable.data["code"]).toBe("TABLE_NOT_FOUND");

    const missingCol = await callToolJson("sqlite_text_case", {
      table: "mcp_users",
      column: "no_such_col",
      mode: "upper",
    });
    expect(missingCol.data["code"]).toBe("COLUMN_NOT_FOUND");

    const unsafeWhere = await callToolJson("sqlite_text_substring", {
      table: "mcp_users",
      column: "username",
      start: 1,
      whereClause: "1=1; DROP TABLE mcp_users",
    });
    expect(unsafeWhere.data["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    // Unknown & cross-tool keys rejected strictly by MCP SDK / applyErrorPatch
    const badExtra = await client.callTool({
      name: "sqlite_text_case",
      arguments: {
        table: "mcp_users",
        column: "username",
        mode: "upper",
        start: 1,
      },
    });
    expect(badExtra.isError).toBe(true);
    const badExtraData = extractJsonRecord(badExtra);
    expect(badExtraData["code"]).toBe("VALIDATION_ERROR");

    // Blank canonical string overrides must NOT fall back to aliases on Direct MCP
    const blankOverridePayloads: readonly [
      "sqlite_text_case" | "sqlite_text_substring",
      Record<string, unknown>,
      string,
    ][] = [
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "username", mode: "", caseMode: "lower" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "username", mode: "   ", case_mode: "upper" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "", tableName: "mcp_users", column: "username", mode: "upper" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "   ", col: "username", mode: "upper" },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_case",
        { table: "mcp_users", column: "username", mode: "upper", schema: "", db: "main" },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_text_case",
        {
          table: "mcp_users",
          column: "username",
          mode: "upper",
          whereClause: "   ",
          where: "id = 1",
        },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_substring",
        { table: "", tableName: "mcp_users", column: "username", start: 1 },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_substring",
        { table: "mcp_users", column: "   ", col: "username", start: 1 },
        "VALIDATION_ERROR",
      ],
      [
        "sqlite_text_substring",
        {
          table: "mcp_users",
          column: "username",
          start: 1,
          schema: "   ",
          db: "main",
        },
        "INVALID_IDENTIFIER",
      ],
      [
        "sqlite_text_substring",
        {
          table: "mcp_users",
          column: "username",
          start: 1,
          conditions: "   ",
          filter: { id: 1 },
        },
        "VALIDATION_ERROR",
      ],
    ];
    for (const [toolName, args, expectedCode] of blankOverridePayloads) {
      const res = await callToolJson(toolName, args);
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
  });

  it("rejects raw null, non-plain prototypes, Symbol keys, forbidden own keys, and cycles without symbol leaks in direct handlers", async () => {
    const toolMap = new Map(
      adapter.getToolDefinitions().map((t) => [t.name, t.handler]),
    );
    const caseHandler = toolMap.get("sqlite_text_case");
    const subHandler = toolMap.get("sqlite_text_substring");
    expect(caseHandler).toBeDefined();
    expect(subHandler).toBeDefined();
    if (!caseHandler || !subHandler) return;

    const ctx = { timestamp: new Date(), requestId: `part4-hygiene-${backend}` };
    const cyclic: Record<string, unknown> = {
      table: "mcp_users",
      column: "username",
      mode: "upper",
      start: 1,
    };
    cyclic["conditions"] = cyclic;

    const dirtyInputs: unknown[] = [
      null,
      undefined,
      new Date(),
      new Error("err"),
      new URL("https://example.com"),
      new Map([["table", "mcp_users"]]),
      new Set(["mcp_users"]),
      ["mcp_users", "username", "upper"],
      {
        table: "mcp_users",
        column: "username",
        mode: "upper",
        start: 1,
        conditions: new Uint8Array([1, 2]),
      },
      {
        table: "mcp_users",
        column: "username",
        mode: "upper",
        start: 1,
        [Symbol("sym")]: 1,
      },
      Object.defineProperty(
        { table: "mcp_users", column: "username", mode: "upper", start: 1 },
        "__proto__",
        { value: { admin: true }, enumerable: true, configurable: true },
      ),
      Object.defineProperty(
        { table: "mcp_users", column: "username", mode: "upper", start: 1 },
        "constructor",
        { value: "evil", enumerable: true, configurable: true },
      ),
      cyclic,
    ];

    for (const [label, handler] of [
      ["sqlite_text_case", caseHandler],
      ["sqlite_text_substring", subHandler],
    ] as const) {
      for (const dirty of dirtyInputs) {
        const res = (await handler(dirty, ctx)) as Record<string, unknown>;
        expect(res["success"], `${label} (${backend})`).toBe(false);
        expect(res["code"], `${label} (${backend})`).toBe("VALIDATION_ERROR");
        expect(typeof res["recoverable"], `${label} (${backend})`).toBe(
          "boolean",
        );
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }
  });
});
