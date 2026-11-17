/**
 * End-to-End MCP Protocol Tests for SQLite Text Part 2
 *
 * Tests `sqlite_text_split` and `sqlite_text_concat` end-to-end over
 * `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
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
  return rows.filter((entry): entry is Record<string, unknown> =>
    isRecord(entry),
  );
}

describe("Text Part 2 — MCP E2E (sqlite_text_split & sqlite_text_concat)", () => {
  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_users (
        id INTEGER PRIMARY KEY,
        username TEXT,
        email TEXT,
        phone TEXT,
        bio TEXT,
        path TEXT,
        payload BLOB,
        jdoc BLOB,
        big_id INTEGER,
        score INTEGER
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, phone, bio, path, payload, jdoc, big_id, score) VALUES (?, ?, ?, ?, ?, ?, ?, jsonb(?), ?, ?)`,
      [
        1,
        "alice_chen",
        "alice.44@example.com",
        "555-0101",
        "  one , two , three , four  ",
        "root.sub.leaf.deep",
        new Uint8Array([65, 66, 64, 67, 68]), // "AB@CD"
        '{"role":"admin"}',
        9007199254740993n,
        10,
      ],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, phone, bio, path, payload, jdoc, big_id, score) VALUES (?, ?, ?, ?, ?, ?, ?, jsonb(?), ?, ?)`,
      [
        2,
        "bob_wilson",
        "BOB@EXAMPLE.ORG",
        null,
        "  alpha ,  beta  ",
        "root.branch",
        new Uint8Array([49, 44, 50]), // "1,2"
        '{"role":"user"}',
        -9007199254740993n,
        50,
      ],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, phone, bio, path, payload, jdoc, big_id, score) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [
        3,
        "carol_ng",
        "carol-82@sub.test.io",
        null,
        "Café , Décor 😀",
        "a.b",
        null,
        42,
        80,
      ],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, phone, bio, path, payload, jdoc, big_id, score) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
      [4, null, null, null, null, "x", null, 100],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_without_rowid (
        k TEXT PRIMARY KEY,
        data TEXT,
        extra TEXT
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_without_rowid (k, data, extra) VALUES (?, ?, ?)`,
      ["k1", "left|right", "tail"],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_long_text (
        id INTEGER PRIMARY KEY,
        body TEXT,
        tail TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_long_text (id, body, tail) VALUES (?, ?, ?)`,
      [1, `${"A".repeat(1500)}|${"B".repeat(504000)}`, "C".repeat(12000)],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.table" (
        id INTEGER PRIMARY KEY,
        left_col TEXT,
        right_col TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.table" (id, left_col, right_col) VALUES (?, ?, ?)`,
      [1, "dot::one", "dot::two"],
    );

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_notes (
        id INTEGER PRIMARY KEY,
        a TEXT,
        b TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO temp_notes (id, a, b) VALUES (?, ?, ?)`,
      [1, "temp-one", "temp-two"],
    );

    mcpServer = new McpServer({ name: "test-text-part2", version: "1.0.0" });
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

  afterAll(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes clean strict non-clobbering schemas via tools/list", async () => {
    const { tools } = await client.listTools();
    for (const toolName of ["sqlite_text_split", "sqlite_text_concat"] as const) {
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

  it("handles sqlite_text_split delimiters, trim, maxSplits, empty delimiter, NULLs, and Unicode", async () => {
    const basic = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "email",
      delimiter: "@",
    });
    expect(basic.data["success"]).toBe(true);
    expect(basic.data["rowCount"]).toBe(4);
    const basicRows = getRows(basic.data);
    expect(basicRows[0]).toEqual({
      rowid: 1,
      parts: ["alice.44", "example.com"],
    });
    expect(basicRows[3]).toEqual({ rowid: 4, parts: [] });

    const trimAndMax = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "bio",
      delimiter: ",",
      maxSplits: 3,
      trim: true,
      limit: 2,
      offset: 0,
    });
    expect(trimAndMax.data["success"]).toBe(true);
    expect(getRows(trimAndMax.data)).toEqual([
      { rowid: 1, parts: ["one", "two", "three"] },
      { rowid: 2, parts: ["alpha", "beta"] },
    ]);

    // Empty delimiter does Unicode code-point character split (surrogate-safe)
    const charSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "bio",
      splitBy: "",
      whereClause: "id = 3",
    });
    expect(charSplit.data["success"]).toBe(true);
    expect(getRows(charSplit.data)[0]).toEqual({
      rowid: 3,
      parts: ["C", "a", "f", "é", " ", ",", " ", "D", "é", "c", "o", "r", " ", "😀"],
    });

    // Multi-char delimiter & WITHOUT ROWID & dotted table
    const multiChar = await callToolJson("sqlite_text_split", {
      table: "dot.table",
      column: "left_col",
      delimiter: "::",
    });
    expect(multiChar.data["success"]).toBe(true);
    expect(getRows(multiChar.data)).toEqual([
      { rowid: 1, parts: ["dot", "one"] },
    ]);

    const withoutRowid = await callToolJson("sqlite_text_split", {
      table: "mcp_without_rowid",
      column: "data",
      delimiter: "|",
    });
    expect(withoutRowid.data["success"]).toBe(true);
    expect(getRows(withoutRowid.data)).toEqual([
      { rowid: "k1", parts: ["left", "right"] },
    ]);
  });

  it("handles sqlite_text_split BLOB, JSONB, 64-bit BigInt, long-text truncation, pagination, and < / > filters", async () => {
    const blobSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "payload",
      delimiter: "@",
      whereClause: "id = 1",
    });
    expect(blobSplit.data["success"]).toBe(true);
    expect(getRows(blobSplit.data)[0]).toEqual({
      rowid: 1,
      parts: ["AB", "CD"],
    });

    const jsonbSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "jdoc",
      delimiter: ":",
      whereClause: "score > 0 AND score < 60",
      limit: 1,
      offset: 1,
    });
    expect(jsonbSplit.data["success"]).toBe(true);
    expect(getRows(jsonbSplit.data)).toEqual([
      { rowid: 2, parts: ['{"role"', '"user"}'] },
    ]);

    const bigIntSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "big_id",
      delimiter: "0",
      conditions: [{ column: "id", operator: "<", value: 3 }],
    });
    expect(bigIntSplit.data["success"]).toBe(true);
    const bigRows = getRows(bigIntSplit.data);
    expect(bigRows[0]?.["parts"]).toEqual(["9", "", "719925474", "993"]);
    expect(bigRows[1]?.["parts"]).toEqual(["-9", "", "719925474", "993"]);

    const longSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_long_text",
      column: "body",
      delimiter: "|",
    });
    expect(longSplit.data["success"]).toBe(true);
    const longParts = getRows(longSplit.data)[0]?.["parts"];
    expect(Array.isArray(longParts)).toBe(true);
    if (Array.isArray(longParts)) {
      expect(String(longParts[0]).length).toBe(1000);
      expect(String(longParts[1]).length).toBe(1000);
    }

    const emptyResult = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "email",
      delimiter: "@",
      whereClause: "id > 9999",
    });
    expect(emptyResult.data).toEqual({
      success: true,
      rowCount: 0,
      rows: [],
    });
  });

  it("handles sqlite_text_concat multi-column, omitted/empty separator, single column, NULLs, BLOB/JSONB/BigInt, and filters", async () => {
    const withSep = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username", "phone", "email"],
      separator: " | ",
    });
    expect(withSep.data["success"]).toBe(true);
    expect(getRows(withSep.data)).toEqual([
      { rowid: 1, value: "alice_chen | 555-0101 | alice.44@example.com" },
      // Row 2 has NULL phone: must skip NULL rather than collapsing row to NULL
      { rowid: 2, value: "bob_wilson | BOB@EXAMPLE.ORG" },
      { rowid: 3, value: "carol_ng | carol-82@sub.test.io" },
      // Row 4 has all NULLs in selected columns: returns empty string
      { rowid: 4, value: "" },
    ]);

    const defaultSep = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username", "id"],
      whereClause: "id < 3",
    });
    expect(defaultSep.data["success"]).toBe(true);
    expect(getRows(defaultSep.data)).toEqual([
      { rowid: 1, value: "alice_chen1" },
      { rowid: 2, value: "bob_wilson2" },
    ]);

    const singleCol = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username"],
      separator: "::",
      limit: 2,
      offset: 1,
    });
    expect(singleCol.data["success"]).toBe(true);
    expect(getRows(singleCol.data)).toEqual([
      { rowid: 2, value: "bob_wilson" },
      { rowid: 3, value: "carol_ng" },
    ]);

    const typedConcat = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["payload", "jdoc", "big_id"],
      separator: " / ",
      conditions: [{ column: "score", operator: ">", value: 5 }],
      limit: 2,
    });
    expect(typedConcat.data["success"]).toBe(true);
    expect(getRows(typedConcat.data)).toEqual([
      { rowid: 1, value: 'AB@CD / {"role":"admin"} / 9007199254740993' },
      { rowid: 2, value: '1,2 / {"role":"user"} / -9007199254740993' },
    ]);

    const withoutRowid = await callToolJson("sqlite_text_concat", {
      table: "mcp_without_rowid",
      columns: ["k", "data", "extra"],
      separator: ":",
    });
    expect(withoutRowid.data["success"]).toBe(true);
    expect(getRows(withoutRowid.data)).toEqual([
      { rowid: "k1", value: "k1:left|right:tail" },
    ]);

    const dottedConcat = await callToolJson("sqlite_text_concat", {
      table: "dot.table",
      columns: ["left_col", "right_col"],
      separator: " + ",
    });
    expect(dottedConcat.data["success"]).toBe(true);
    expect(getRows(dottedConcat.data)).toEqual([
      { rowid: 1, value: "dot::one + dot::two" },
    ]);

    const longConcat = await callToolJson("sqlite_text_concat", {
      table: "mcp_long_text",
      columns: ["body", "tail"],
      separator: "|",
    });
    expect(longConcat.data["success"]).toBe(true);
    expect(String(getRows(longConcat.data)[0]?.["value"]).length).toBe(10000);

    const emptyConcat = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username", "email"],
      whereClause: "id > 9999",
    });
    expect(emptyConcat.data).toEqual({
      success: true,
      rowCount: 0,
      rows: [],
    });
  });

  it("supports all documented parameter aliases end-to-end over MCP", async () => {
    const splitAliasedEmptySkip = await callToolJson("sqlite_text_split", {
      tableName: "mcp_users",
      columnName: "bio",
      delim: ",",
      maxParts: 2,
      trimParts: true,
      maxResults: 1,
      skip: 1,
      condition: { id: 2 },
    });
    expect(splitAliasedEmptySkip.data).toEqual({
      success: true,
      rowCount: 0,
      rows: [],
    });

    const splitAliasedOk = await callToolJson("sqlite_text_split", {
      tableName: "mcp_users",
      col: "bio",
      splitBy: ",",
      maxParts: 2,
      trimParts: true,
      maxResults: 1,
      skip: 1,
      where: "score > 0",
    });
    expect(splitAliasedOk.data["success"]).toBe(true);
    expect(getRows(splitAliasedOk.data)).toEqual([
      { rowid: 2, parts: ["alpha", "beta"] },
    ]);

    const splitSingleAlias = await callToolJson("sqlite_text_split", {
      tbl: "mcp_users",
      field: "path",
      sep: ".",
      condition: { id: 1 },
      topK: 1,
    });
    expect(splitSingleAlias.data["success"]).toBe(true);
    expect(getRows(splitSingleAlias.data)).toEqual([
      { rowid: 1, parts: ["root", "sub", "leaf", "deep"] },
    ]);

    const concatAliased = await callToolJson("sqlite_text_concat", {
      tbl: "mcp_users",
      cols: ["username", "email"],
      sep: " -> ",
      database: "main",
      filter: [{ column: "id", operator: "=", value: 3 }],
      maxRows: 1,
      skip: 0,
    });
    expect(concatAliased.data["success"]).toBe(true);
    expect(getRows(concatAliased.data)).toEqual([
      { rowid: 3, value: "carol_ng -> carol-82@sub.test.io" },
    ]);

    const concatColAlias = await callToolJson("sqlite_text_concat", {
      name: "mcp_users",
      column: "username",
      where: "id = 1",
    });
    expect(concatColAlias.data["success"]).toBe(true);
    expect(getRows(concatColAlias.data)).toEqual([
      { rowid: 1, value: "alice_chen" },
    ]);
  });

  it("enforces explicit schema validation and structured error codes for both tools", async () => {
    const tempSplit = await callToolJson("sqlite_text_split", {
      table: "temp_notes",
      column: "a",
      delimiter: "-",
      schema: "temp",
    });
    expect(tempSplit.data["success"]).toBe(true);
    expect(getRows(tempSplit.data)).toEqual([
      { rowid: 1, parts: ["temp", "one"] },
    ]);

    const tempConcat = await callToolJson("sqlite_text_concat", {
      table: "temp_notes",
      columns: ["a", "b"],
      separator: " / ",
      database: "temp",
    });
    expect(tempConcat.data["success"]).toBe(true);
    expect(getRows(tempConcat.data)).toEqual([
      { rowid: 1, value: "temp-one / temp-two" },
    ]);

    // Missing explicit schema -> DATABASE_NOT_FOUND (including schema matching a real table name!)
    for (const [tool, args] of [
      [
        "sqlite_text_split",
        {
          table: "mcp_users",
          column: "email",
          delimiter: "@",
          schema: "nonexistent_db",
        },
      ],
      [
        "sqlite_text_concat",
        {
          table: "mcp_users",
          columns: ["username", "email"],
          schema: "nonexistent_db",
        },
      ],
      [
        "sqlite_text_concat",
        {
          table: "email",
          columns: ["username"],
          schema: "mcp_users",
        },
      ],
    ] as const) {
      const res = await callToolJson(tool, { ...args });
      expect(res.data["success"], tool).toBe(false);
      expect(res.data["code"], tool).toBe("DATABASE_NOT_FOUND");
    }

    // Invalid explicit schema identifiers -> INVALID_IDENTIFIER
    for (const badSchema of ["", "   ", "main.sub", "main.", ".main"]) {
      const badSplit = await callToolJson("sqlite_text_split", {
        table: "mcp_users",
        column: "email",
        delimiter: "@",
        schema: badSchema,
      });
      expect(badSplit.data["success"]).toBe(false);
      expect(badSplit.data["code"]).toBe("INVALID_IDENTIFIER");

      const badConcat = await callToolJson("sqlite_text_concat", {
        table: "mcp_users",
        columns: ["username", "email"],
        schema: badSchema,
      });
      expect(badConcat.data["success"]).toBe(false);
      expect(badConcat.data["code"]).toBe("INVALID_IDENTIFIER");
    }

    // Cross-schema valid schema with missing table -> TABLE_NOT_FOUND
    const crossSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "email",
      delimiter: "@",
      schema: "temp",
    });
    expect(crossSplit.data["code"]).toBe("TABLE_NOT_FOUND");

    const crossConcat = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username", "email"],
      schema: "temp",
    });
    expect(crossConcat.data["code"]).toBe("TABLE_NOT_FOUND");

    // Table/column/where/validation error paths
    expect(
      (
        await callToolJson("sqlite_text_split", {
          table: "no_such_table",
          column: "email",
          delimiter: "@",
        })
      ).data["code"],
    ).toBe("TABLE_NOT_FOUND");

    expect(
      (
        await callToolJson("sqlite_text_split", {
          table: "mcp_users",
          column: "no_such_col",
          delimiter: "@",
        })
      ).data["code"],
    ).toBe("COLUMN_NOT_FOUND");

    expect(
      (
        await callToolJson("sqlite_text_concat", {
          table: "no_such_table",
          columns: ["username"],
        })
      ).data["code"],
    ).toBe("TABLE_NOT_FOUND");

    expect(
      (
        await callToolJson("sqlite_text_concat", {
          table: "mcp_users",
          columns: ["username", "no_such_col"],
        })
      ).data["code"],
    ).toBe("COLUMN_NOT_FOUND");

    expect(
      (
        await callToolJson("sqlite_text_concat", {
          table: "mcp_users",
          columns: [],
        })
      ).data["code"],
    ).toBe("VALIDATION_ERROR");

    expect(
      (
        await callToolJson("sqlite_text_split", {
          table: "mcp_users",
          column: "email",
          delimiter: "@",
          whereClause: "1=1; DROP TABLE mcp_users",
        })
      ).data["code"],
    ).toBe("UNSAFE_WHERE_CLAUSE");

    expect(
      (
        await callToolJson("sqlite_text_concat", {
          table: "mcp_users",
          columns: ["username"],
          whereClause: "1=1; DROP TABLE mcp_users",
        })
      ).data["code"],
    ).toBe("UNSAFE_WHERE_CLAUSE");

    // Empty {} calls fail in handler with structured VALIDATION_ERROR (not MCP isError: true)
    for (const tool of ["sqlite_text_split", "sqlite_text_concat"] as const) {
      const emptyCall = await callToolJson(tool, {});
      expect(emptyCall.raw.isError, tool).not.toBe(true);
      expect(emptyCall.data["success"], tool).toBe(false);
      expect(emptyCall.data["code"], tool).toBe("VALIDATION_ERROR");
    }

    // Strict unknown keys and cross-tool parameters reject cleanly
    const unknownSplit = await callToolJson("sqlite_text_split", {
      table: "mcp_users",
      column: "email",
      delimiter: "@",
      bogus: 1,
    });
    expect(unknownSplit.raw.isError).toBe(true);
    expect(unknownSplit.data["success"]).toBe(false);
    expect(unknownSplit.data["code"]).toBe("VALIDATION_ERROR");

    const crossToolConcat = await callToolJson("sqlite_text_concat", {
      table: "mcp_users",
      columns: ["username"],
      trim: true,
    });
    expect(crossToolConcat.data["success"]).toBe(false);
    expect(crossToolConcat.data["code"]).toBe("VALIDATION_ERROR");

    // Domain boundary inputs must reach handler validation and return structured errors (not raw -32602)
    for (const [toolName, args] of [
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", limit: 0 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", limit: 10001 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", limit: 1.5 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", offset: -1 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", maxSplits: 0 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", maxSplits: 1001 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", maxSplits: 1.5 }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "x".repeat(1001) }],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", conditions: [] }],
      [
        "sqlite_text_split",
        {
          table: "mcp_users",
          column: "email",
          delimiter: "@",
          conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
        },
      ],
      [
        "sqlite_text_split",
        {
          table: "mcp_users",
          column: "email",
          delimiter: "@",
          conditions: [{ column: "", operator: "=", value: 1 }],
        },
      ],
      ["sqlite_text_split", { table: "mcp_users", column: "email", delimiter: "@", whereClause: "" }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], limit: 0 }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], limit: 10001 }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], limit: 1.5 }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], offset: -1 }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], separator: "x".repeat(1001) }],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], conditions: [] }],
      [
        "sqlite_text_concat",
        {
          table: "mcp_users",
          columns: ["username"],
          conditions: [{ column: "id", operator: "BOGUS", value: 1 }],
        },
      ],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["username"], whereClause: "" }],
      ["sqlite_text_concat", { table: "mcp_users", columns: null }],
    ] as const) {
      const boundaryRes = await callToolJson(toolName, { ...args });
      expect(boundaryRes.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(true);
      expect(boundaryRes.data["success"]).toBe(false);
      expect(boundaryRes.data["code"]).toBe("VALIDATION_ERROR");
      expect(boundaryRes.data["recoverable"]).toBe(false);
    }

    // Direct MCP must reject Code Mode heuristics: swapped schema/table, table->delimiter shift, dropped-schema column, CSV split
    for (const [toolName, args, expectedCode] of [
      ["sqlite_text_split", { table: "mcp_users.main", column: "email", delimiter: "@" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_split", { schema: "mcp_users", table: "main", column: "email", delimiter: "@" }, "DATABASE_NOT_FOUND"],
      ["sqlite_text_split", { table: "mcp_users.email", column: "@" }, "VALIDATION_ERROR"],
      ["sqlite_text_split", { table: "mcp_users.email", column: "email", delimiter: "@" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_split", { table: "mcp_users.email", delimiter: "@" }, "VALIDATION_ERROR"],
      ["sqlite_text_concat", { table: "mcp_users.main", columns: ["username"] }, "TABLE_NOT_FOUND"],
      ["sqlite_text_concat", { schema: "mcp_users", table: "main", columns: ["username"] }, "DATABASE_NOT_FOUND"],
      ["sqlite_text_concat", { table: "mcp_users", columns: ["main", "username"] }, "COLUMN_NOT_FOUND"],
      ["sqlite_text_concat", { table: "mcp_users", columns: "username, email" }, "COLUMN_NOT_FOUND"],
    ] as const) {
      const rejected = await callToolJson(toolName, { ...args });
      expect(rejected.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(true);
      expect(rejected.data["success"]).toBe(false);
      expect(rejected.data["code"]).toBe(expectedCode);
    }

    // Direct MCP supports omitted-table dotted column(s)
    const omittedSplit = await callToolJson("sqlite_text_split", {
      column: "dot.table.left_col",
      delimiter: "::",
    });
    expect(omittedSplit.data["success"]).toBe(true);
    expect(getRows(omittedSplit.data)).toEqual([{ rowid: 1, parts: ["dot", "one"] }]);

    const omittedConcat = await callToolJson("sqlite_text_concat", {
      columns: ["dot.table.left_col", "dot.table.right_col"],
      separator: " + ",
    });
    expect(omittedConcat.data["success"]).toBe(true);
    expect(getRows(omittedConcat.data)).toEqual([{ rowid: 1, value: "dot::one + dot::two" }]);
  });
});
