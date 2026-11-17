/**
 * End-to-End MCP Protocol Tests for SQLite Text Part 1
 *
 * Tests `sqlite_regex_extract` and `sqlite_regex_match` end-to-end over
 * `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import { createTestAdapter, type TestAdapter } from "../../../utils/test-adapter.js";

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
    if (isRecord(item) && item["type"] === "text" && typeof item["text"] === "string") {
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

function getMatches(data: Record<string, unknown>): Record<string, unknown>[] {
  const matches = data["matches"];
  if (!Array.isArray(matches)) {
    throw new Error(`Expected matches array in: ${JSON.stringify(data)}`);
  }
  return matches.filter((entry): entry is Record<string, unknown> => isRecord(entry));
}

describe("Text Part 1 — MCP E2E (sqlite_regex_extract & sqlite_regex_match)", () => {
  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_users (
        id INTEGER PRIMARY KEY,
        email TEXT,
        bio TEXT,
        payload BLOB,
        jdoc BLOB,
        big_id INTEGER
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, email, bio, payload, jdoc, big_id) VALUES (?, ?, ?, ?, jsonb(?), ?)`,
      [
        1,
        "alice.44@example.com",
        "Line one\nSQLite Engineer",
        new Uint8Array([1, 2, 3, 4]),
        '{"type":"profile","role":"admin"}',
        9007199254740993n,
      ],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, email, bio, payload, jdoc, big_id) VALUES (?, ?, ?, ?, jsonb(?), ?)`,
      [
        2,
        "BOB@EXAMPLE.ORG",
        "Café Décor 😀 specialist",
        new Uint8Array([5, 6]),
        '{"type":"profile","role":"user"}',
        -9007199254740993n,
      ],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, email, bio, payload, jdoc, big_id) VALUES (?, ?, ?, ?, NULL, ?)`,
      [3, "carol-82@sub.test.io", "plain bio", null, 42],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, email, bio, payload, jdoc, big_id) VALUES (?, ?, ?, ?, NULL, ?)`,
      [4, null, "no email user", null, 99],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, email, bio, payload, jdoc, big_id) VALUES (?, ?, ?, ?, NULL, ?)`,
      [5, "no-match-address", "alpha\nbeta", null, 100],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_without_rowid (
        k TEXT PRIMARY KEY,
        data TEXT
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_without_rowid (k, data) VALUES (?, ?)`,
      ["k1", "prefix-x-suffix"],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_long_text (
        id INTEGER PRIMARY KEY,
        body TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_long_text (id, body) VALUES (?, ?)`,
      [1, `TARGET_TOKEN${"A".repeat(510000)}`],
    );

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_notes (
        id INTEGER PRIMARY KEY,
        note TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO temp_notes (id, note) VALUES (?, ?)`,
      [1, "temp-match-77"],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_redos (
        id INTEGER PRIMARY KEY,
        email TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_redos (id, email) VALUES (?, ?)`,
      [1, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa@example.com"],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE "mcp_dot.tbl" (
        id INTEGER PRIMARY KEY,
        "my.col" TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO "mcp_dot.tbl" (id, "my.col") VALUES (?, ?)`,
      [1, "user@dot.dev"],
    );

    mcpServer = new McpServer({ name: "test-text-part1", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "text,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["text"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterAll(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes clean strict non-clobbering schemas via tools/list", async () => {
    const { tools } = await client.listTools();
    for (const toolName of ["sqlite_regex_extract", "sqlite_regex_match"] as const) {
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

  it("handles sqlite_regex_extract capture groups, named groups, optional groups, and unmatched rows", async () => {
    const group0 = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "^([^@]+)@",
    });
    expect(group0.data["success"]).toBe(true);
    const g0Matches = getMatches(group0.data);
    expect(g0Matches.length).toBe(3);
    expect(g0Matches[0]?.["extracted"]).toBe("alice.44@");
    expect(g0Matches[0]?.["id"]).toBe(1);
    expect(g0Matches[0]?.["bio"]).toBe("Line one\nSQLite Engineer");

    const namedGroup = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "@(?<domain>[a-z.]+)$",
      flags: "i",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(namedGroup.data["success"]).toBe(true);
    const namedMatches = getMatches(namedGroup.data);
    expect(namedMatches.map((m) => m["extracted"])).toEqual([
      "example.com",
      "EXAMPLE.ORG",
      "sub.test.io",
    ]);
    expect(namedMatches[0]?.["bio"]).toBeUndefined();

    const optionalGroup = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "^([a-z]+)(?:-(\\d+))?@",
      groupIndex: 2,
      includeRowData: false,
    });
    const optMatches = getMatches(optionalGroup.data);
    expect(optMatches.length).toBe(1);
    expect(optMatches[0]?.["extracted"]).toBe("82");

    const optionalUnmatched = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "^([a-z]+)(?:\\.(\\d+))?(?:-(\\d+))?@",
      groupIndex: 3,
      includeRowData: false,
    });
    const optUnmatchedRows = getMatches(optionalUnmatched.data);
    expect(optUnmatchedRows.map((m) => m["extracted"])).toEqual([null, "82"]);

    const badGroup = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "^([^@]+)@",
      groupIndex: 5,
    });
    expect(badGroup.data["success"]).toBe(false);
    expect(badGroup.data["code"]).toBe("INVALID_GROUP_INDEX");
  });

  it("handles sqlite_regex_match normal and invertMatch modes with NULL exclusion", async () => {
    const normal = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "@",
    });
    expect(normal.data["success"]).toBe(true);
    expect(getMatches(normal.data).length).toBe(3);

    const inverted = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "@",
      invertMatch: true,
    });
    expect(inverted.data["success"]).toBe(true);
    const invMatches = getMatches(inverted.data);
    expect(invMatches.length).toBe(1);
    expect(invMatches[0]?.["id"]).toBe(5);
  });

  it("supports regex flags i, g, gi, m, u, and blank flags", async () => {
    const multiLine = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "bio",
      pattern: "^(sqlite)",
      flags: "mi",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(getMatches(multiLine.data).map((m) => m["extracted"])).toEqual(["SQLite"]);

    const globalExtract = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "([a-z]+)",
      flags: "gi",
      groupIndex: 1,
      whereClause: "id = 1",
      includeRowData: false,
    });
    expect(getMatches(globalExtract.data).length).toBeGreaterThanOrEqual(1);

    const unicodeMatch = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "bio",
      pattern: "\\u{1F600}",
      flags: "u",
      includeRowData: false,
    });
    expect(getMatches(unicodeMatch.data).length).toBe(1);

    const blankFlags = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "alice",
      flags: "",
      includeRowData: false,
    });
    expect(getMatches(blankFlags.data).length).toBe(1);
  });

  it("supports documented aliases without primary keys, null fallbacks, and dotted table.column", async () => {
    const aliasedExtract = await callToolJson("sqlite_regex_extract", {
      tableName: "mcp_users",
      columnName: "email",
      regex: "^([^@]+)@",
      regexFlags: "i",
      group: 1,
      includeRow: false,
      maxRows: 2,
      skip: 1,
      filter: "id >= 1",
    });
    expect(aliasedExtract.data["success"]).toBe(true);
    expect(getMatches(aliasedExtract.data).map((m) => m["extracted"])).toEqual([
      "BOB",
      "carol-82",
    ]);

    const nullFallback = await callToolJson("sqlite_regex_match", {
      table: null,
      tbl: "mcp_users",
      column: null,
      columns: ["email"],
      pattern: null,
      regexp: "no-match",
      invertMatch: null,
      not: true,
      limit: null,
      topK: 2,
      includeRowData: null,
      fullRow: false,
    });
    expect(nullFallback.data["success"]).toBe(true);
    expect(getMatches(nullFallback.data).length).toBe(2);

    const dottedTarget = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "mcp_users.email",
      pattern: "^(alice)",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(dottedTarget.data["success"]).toBe(true);
    expect(getMatches(dottedTarget.data).map((m) => m["extracted"])).toEqual(["alice"]);
  });

  it("supports < and > filters in whereClause and conditions, pagination, empty results, WITHOUT ROWID, BLOB, JSONB, bigint, and long text", async () => {
    const rangeFilter = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: ".*",
      whereClause: "id > 1 AND id < 4",
      limit: 1,
      offset: 1,
    });
    expect(rangeFilter.data["success"]).toBe(true);
    const rangeMatches = getMatches(rangeFilter.data);
    expect(rangeMatches.length).toBe(1);
    expect(rangeMatches[0]?.["id"]).toBe(3);

    const condArray = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "@",
      conditions: [
        { column: "id", operator: ">", value: 0 },
        { column: "id", operator: "<", value: 2 },
      ],
      includeRowData: true,
    });
    const condMatches = getMatches(condArray.data);
    expect(condMatches.length).toBe(1);
    expect(condMatches[0]?.["payload"]).toBe("[Blob: 4 bytes]");
    expect(condMatches[0]?.["big_id"]).toBe("9007199254740993");

    const emptyResult = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "does-not-exist",
    });
    expect(emptyResult.data["success"]).toBe(true);
    expect(getMatches(emptyResult.data)).toEqual([]);

    const withoutRowid = await callToolJson("sqlite_regex_extract", {
      table: "mcp_without_rowid",
      column: "data",
      pattern: "prefix-(.)-suffix",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(withoutRowid.data["success"]).toBe(true);
    expect(getMatches(withoutRowid.data).map((m) => m["extracted"])).toEqual(["x"]);

    const jsonbExtract = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "jdoc",
      pattern: '"role":"([a-z]+)"',
      groupIndex: 1,
      includeRowData: false,
    });
    expect(jsonbExtract.data["success"]).toBe(true);
    expect(getMatches(jsonbExtract.data).map((m) => m["extracted"])).toEqual([
      "admin",
      "user",
    ]);

    const longText = await callToolJson("sqlite_regex_match", {
      table: "mcp_long_text",
      column: "body",
      pattern: "TARGET_TOKEN",
      includeRowData: true,
    });
    expect(longText.data["success"]).toBe(true);
    const longMatches = getMatches(longText.data);
    expect(longMatches.length).toBe(1);
    expect(String(longMatches[0]?.["body"]).length).toBe(500000);
  });

  it("returns structured errors for ReDoS, invalid regex/flags, explicit schema checks, missing tables/columns, unsafe WHERE, and MCP Zod boundary failures", async () => {
    const redosMatch = await callToolJson("sqlite_regex_match", {
      table: "mcp_redos",
      column: "email",
      pattern: "(([a-zA-Z0-9]+)+)+!$",
    });
    expect(redosMatch.data["success"]).toBe(false);
    expect(redosMatch.data["code"]).toBe("REGEX_TIMEOUT");

    const redosExtract = await callToolJson("sqlite_regex_extract", {
      table: "mcp_redos",
      column: "email",
      pattern: "(([a-zA-Z0-9]+)+)+!$",
    });
    expect(redosExtract.data["success"]).toBe(false);
    expect(redosExtract.data["code"]).toBe("REGEX_TIMEOUT");

    const inlineFlag = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "(?i)example",
    });
    expect(inlineFlag.data["success"]).toBe(false);
    expect(inlineFlag.data["code"]).toBe("INVALID_REGEX_PATTERN");
    expect(String(inlineFlag.data["suggestion"])).toContain("(?i)");

    const badFlags = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "example",
      flags: "xyz",
    });
    expect(badFlags.data["success"]).toBe(false);
    expect(badFlags.data["code"]).toBe("INVALID_REGEX_PATTERN");

    const badUnicodeEscape = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "\\a",
      flags: "u",
    });
    expect(badUnicodeEscape.data["success"]).toBe(false);
    expect(badUnicodeEscape.data["code"]).toBe("INVALID_REGEX_PATTERN");

    const validTemp = await callToolJson("sqlite_regex_extract", {
      table: "temp_notes",
      column: "note",
      schema: "temp",
      pattern: "match-(\\d+)",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(validTemp.data["success"]).toBe(true);
    expect(getMatches(validTemp.data).map((m) => m["extracted"])).toEqual(["77"]);

    const missingDb = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      schema: "nonexistent_db",
      pattern: "a",
    });
    expect(missingDb.data["success"]).toBe(false);
    expect(missingDb.data["code"]).toBe("DATABASE_NOT_FOUND");

    for (const badSchema of ["", "   ", "main.sub", "main.", ".main"]) {
      const badSchemaRes = await callToolJson("sqlite_regex_extract", {
        table: "mcp_users",
        column: "email",
        schema: badSchema,
        pattern: "a",
      });
      expect(badSchemaRes.data["success"]).toBe(false);
      expect(badSchemaRes.data["code"]).toBe("INVALID_IDENTIFIER");
    }

    const crossSchemaMissing = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      schema: "temp",
      pattern: "a",
    });
    expect(crossSchemaMissing.data["success"]).toBe(false);
    expect(crossSchemaMissing.data["code"]).toBe("TABLE_NOT_FOUND");

    const missingTable = await callToolJson("sqlite_regex_extract", {
      table: "no_such_table",
      column: "email",
      pattern: "a",
    });
    expect(missingTable.data["success"]).toBe(false);
    expect(missingTable.data["code"]).toBe("TABLE_NOT_FOUND");

    const missingColumn = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "no_such_col",
      pattern: "a",
    });
    expect(missingColumn.data["success"]).toBe(false);
    expect(missingColumn.data["code"]).toBe("COLUMN_NOT_FOUND");

    const unsafeWhere = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "a",
      whereClause: "1=1; DROP TABLE mcp_users",
    });
    expect(unsafeWhere.data["success"]).toBe(false);
    expect(unsafeWhere.data["code"]).toBe("UNSAFE_WHERE_CLAUSE");

    const emptyCall = await callToolJson("sqlite_regex_extract", {});
    expect(emptyCall.raw.isError).not.toBe(true);
    expect(emptyCall.data["success"]).toBe(false);
    expect(emptyCall.data["code"]).toBe("VALIDATION_ERROR");

    const unknownKey = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "a",
      bogus: 1,
    });
    expect(unknownKey.raw.isError).toBe(true);
    expect(unknownKey.data["success"]).toBe(false);
    expect(unknownKey.data["code"]).toBe("VALIDATION_ERROR");

    const crossTool = await callToolJson("sqlite_regex_match", {
      table: "mcp_users",
      column: "email",
      pattern: "a",
      groupIndex: 1,
    });
    expect(crossTool.data["success"]).toBe(false);
    expect(crossTool.data["code"]).toBe("VALIDATION_ERROR");

    const outOfRangeLimit = await callToolJson("sqlite_regex_extract", {
      table: "mcp_users",
      column: "email",
      pattern: "a",
      limit: 1001,
    });
    expect(outOfRangeLimit.raw.isError).not.toBe(true);
    expect(outOfRangeLimit.data["success"]).toBe(false);
    expect(outOfRangeLimit.data["code"]).toBe("VALIDATION_ERROR");
    expect(outOfRangeLimit.data["recoverable"]).toBe(false);

    // Domain boundary inputs must reach handler validation and return structured domain errors
    for (const [toolName, args] of [
      ["sqlite_regex_extract", { table: "mcp_users", column: "email", pattern: "a", limit: 0 }],
      ["sqlite_regex_extract", { table: "mcp_users", column: "email", pattern: "a", limit: 1.5 }],
      ["sqlite_regex_match", { table: "mcp_users", column: "email", pattern: "a", offset: -1 }],
      ["sqlite_regex_extract", { table: "mcp_users", column: "email", pattern: "a", groupIndex: -1 }],
      ["sqlite_regex_match", { table: "mcp_users", column: "email", pattern: "a", flags: "gimsuygimsu" }],
      ["sqlite_regex_match", { table: "mcp_users", column: "email", pattern: "a", conditions: [] }],
      [
        "sqlite_regex_match",
        {
          table: "mcp_users",
          column: "email",
          pattern: "a",
          conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
        },
      ],
      [
        "sqlite_regex_match",
        {
          table: "mcp_users",
          column: "email",
          pattern: "a",
          conditions: [{ column: "", operator: "=", value: 1 }],
        },
      ],
      ["sqlite_regex_match", { table: "mcp_users", column: "email", pattern: "a", whereClause: "" }],
    ] as const) {
      const boundaryRes = await callToolJson(toolName, args);
      expect(boundaryRes.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(true);
      expect(boundaryRes.data["success"]).toBe(false);
      expect(boundaryRes.data["code"]).toBe("VALIDATION_ERROR");
      expect(boundaryRes.data["recoverable"]).toBe(false);
    }

    // Direct MCP must reject swapped schema/table, table.col->pattern shifts, and dotted table->col shifts
    for (const [toolName, args, expectedCode] of [
      [
        "sqlite_regex_match",
        { table: "mcp_users.main", column: "email", pattern: "alice" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_regex_match",
        { schema: "mcp_users", table: "main", column: "email", pattern: "alice" },
        "DATABASE_NOT_FOUND",
      ],
      [
        "sqlite_regex_match",
        { table: "mcp_users.email", column: "^alice", pattern: "i" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_regex_match",
        { table: "mcp_users.email", column: "main", pattern: "@" },
        "TABLE_NOT_FOUND",
      ],
      [
        "sqlite_regex_extract",
        { table: "mcp_users.email", pattern: "@" },
        "VALIDATION_ERROR",
      ],
    ] as const) {
      const rejected = await callToolJson(toolName, args);
      expect(rejected.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(true);
      expect(rejected.data["success"]).toBe(false);
      expect(rejected.data["code"]).toBe(expectedCode);
    }

    const dottedSchemaExplicit = await callToolJson("sqlite_regex_extract", {
      schema: "main",
      table: "mcp_dot.tbl",
      column: "my.col",
      pattern: "@([a-z.]+)$",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(dottedSchemaExplicit.data["success"]).toBe(true);
    expect(
      getMatches(dottedSchemaExplicit.data).map((m) => m["extracted"]),
    ).toEqual(["dot.dev"]);

    const omittedTableDottedCol = await callToolJson("sqlite_regex_extract", {
      column: "mcp_dot.tbl.my.col",
      pattern: "@([a-z.]+)$",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(omittedTableDottedCol.data["success"]).toBe(true);
    expect(
      getMatches(omittedTableDottedCol.data).map((m) => m["extracted"]),
    ).toEqual(["dot.dev"]);

    for (const invalidPatternCall of [
      { table: "main.mcp_users", column: "email", pattern: "" },
      { schema: "main", table: "mcp_users", column: "email", pattern: "" },
      { table: "main.mcp_users", column: "email" },
      { table: "mcp_dot.tbl", column: "my.col", pattern: "" },
      { table: "mcp_dot.tbl", column: "my.col", regex: "" },
      { table: "mcp_dot.tbl", column: "my.col" },
    ]) {
      const invalidExtract = await callToolJson(
        "sqlite_regex_extract",
        invalidPatternCall,
      );
      expect(invalidExtract.data["success"]).toBe(false);
      expect(invalidExtract.data["code"]).toBe("VALIDATION_ERROR");

      const invalidMatch = await callToolJson(
        "sqlite_regex_match",
        invalidPatternCall,
      );
      expect(invalidMatch.data["success"]).toBe(false);
      expect(invalidMatch.data["code"]).toBe("VALIDATION_ERROR");
    }

    const validDotted = await callToolJson("sqlite_regex_extract", {
      table: "mcp_dot.tbl",
      column: "my.col",
      pattern: "@([a-z.]+)$",
      groupIndex: 1,
      includeRowData: false,
    });
    expect(validDotted.data["success"]).toBe(true);
    expect(getMatches(validDotted.data).map((m) => m["extracted"])).toEqual([
      "dot.dev",
    ]);
  });

  it("handles SQLite < 3.45 / WASM fallback when isJsonbSupported() is false without invoking json_valid(col, 8)", async () => {
    const originalJsonb = isJsonbSupported();
    setJsonbSupported(false);
    try {
      const legacyExtractFull = await callToolJson("sqlite_regex_extract", {
        table: "mcp_users",
        column: "big_id",
        pattern: "(\\d{4})$",
        groupIndex: 1,
        includeRowData: true,
        limit: 2,
      });
      expect(legacyExtractFull.data["success"]).toBe(true);
      const extractMatches = getMatches(legacyExtractFull.data);
      expect(extractMatches.length).toBe(2);
      expect(extractMatches[0]?.["big_id"]).toBe("9007199254740993");
      expect(extractMatches[0]?.["extracted"]).toBe("0993");

      const legacyMatchLite = await callToolJson("sqlite_regex_match", {
        table: "mcp_users",
        column: "email",
        pattern: "^alice",
        includeRowData: false,
      });
      expect(legacyMatchLite.data["success"]).toBe(true);
      expect(getMatches(legacyMatchLite.data).length).toBe(1);
    } finally {
      setJsonbSupported(originalJsonb);
    }
  });
});
