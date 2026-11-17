/**
 * End-to-End MCP Protocol Tests for SQLite Text Part 3
 *
 * Tests `sqlite_text_replace` and `sqlite_text_trim` end-to-end over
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

function getResults(data: Record<string, unknown>): Record<string, unknown>[] {
  const results = data["results"];
  if (!Array.isArray(results)) {
    throw new Error(`Expected results array in: ${JSON.stringify(data)}`);
  }
  return results.filter(isRecord);
}

describe("Text Part 3 — MCP E2E (sqlite_text_replace & sqlite_text_trim)", () => {
  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_users (
        id INTEGER PRIMARY KEY,
        username TEXT,
        email TEXT,
        bio TEXT,
        jdoc BLOB
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, bio, jdoc) VALUES (?, ?, ?, ?, jsonb(?))`,
      [1, "  alice  ", "alice@example.com", "  Legacy bio text  ", '{"msg":"hello world"}'],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, bio, jdoc) VALUES (?, ?, ?, ?, NULL)`,
      [2, "\t\n\r\u00A0bob\u00A0\r\n\t", "bob@test.org", '  {"a":   1}  '],
    );
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_users (id, username, email, bio, jdoc) VALUES (?, ?, ?, ?, NULL)`,
      [3, null, null, `${"x".repeat(9999)}🚀  `],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_occ (
        id INTEGER PRIMARY KEY,
        body TEXT,
        _version INTEGER NOT NULL DEFAULT 1
      ) STRICT
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_occ (id, body, _version) VALUES (1, 'draft v1', 1), (2, 'draft v2', 1)`,
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE mcp_without_rowid (
        k TEXT PRIMARY KEY,
        val TEXT
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO mcp_without_rowid (k, val) VALUES ('k1', '***hello***')`,
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE "dot.table" (
        id INTEGER PRIMARY KEY,
        rowid TEXT,
        "my.col" TEXT,
        "dot.table.col" TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.table" (id, rowid, "my.col", "dot.table.col") VALUES (10, 'shadow', '  dot_val  ', '  prefixed_val  ')`,
    );

    await adapter.executeWriteQuery(`
      CREATE TEMP TABLE temp_notes (
        id INTEGER PRIMARY KEY,
        note TEXT
      )
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO temp_notes (id, note) VALUES (1, '  temp old  ')`,
    );

    mcpServer = new McpServer({ name: "test-text-part3", version: "1.0.0" });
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
    for (const toolName of ["sqlite_text_replace", "sqlite_text_trim"] as const) {
      const tool = tools.find((t) => t.name === toolName);
      expect(tool, toolName).toBeDefined();
      if (!tool) continue;
      expect(tool.inputSchema.additionalProperties, toolName).toBe(false);
      expect(tool.inputSchema.required, toolName).toBeUndefined();
      const props = tool.inputSchema.properties;
      expect(isRecord(props), toolName).toBe(true);
      if (isRecord(props)) {
        for (const [k, def] of Object.entries(props)) {
          expect(isRecord(def), `${toolName}.${k}`).toBe(true);
          if (isRecord(def)) {
            expect(typeof def["description"], `${toolName}.${k}`).toBe("string");
            expect(def["default"], `${toolName}.${k}`).toBeUndefined();
          }
        }
      }
    }
  });

  it("handles sqlite_text_trim modes, Unicode whitespace, JSON-like text, JSONB, shadowed rowid, WITHOUT ROWID, and truncation", async () => {
    const bothTrim = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "username",
      mode: "both",
      limit: 2,
    });
    expect(bothTrim.data["success"]).toBe(true);
    expect(getResults(bothTrim.data)).toEqual([
      { rowid: 1, trimmed: "alice" },
      { rowid: 2, trimmed: "bob" },
    ]);

    const leftJsonText = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "bio",
      mode: "left",
      conditions: { id: 2 },
    });
    expect(getResults(leftJsonText.data)).toEqual([
      { rowid: 2, trimmed: '{"a":   1}  ' },
    ]);

    const nullCell = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "username",
      conditions: { id: 3 },
    });
    expect(getResults(nullCell.data)).toEqual([{ rowid: 3, trimmed: null }]);

    const surrogateTrim = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "bio",
      conditions: { id: 3 },
    });
    const surStr = String(getResults(surrogateTrim.data)[0]?.["trimmed"] ?? "");
    expect(surStr.length).toBe(9999);
    expect(surStr.endsWith("x")).toBe(true);

    const jbTrim = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "jdoc",
      characters: '" ',
      conditions: { id: 1 },
    });
    expect(getResults(jbTrim.data)).toEqual([
      { rowid: 1, trimmed: '{"msg":"hello world"}' },
    ]);

    const wrTrim = await callToolJson("sqlite_text_trim", {
      table: "mcp_without_rowid",
      column: "val",
      chars: "*",
    });
    expect(getResults(wrTrim.data)).toEqual([
      { rowid: "k1", trimmed: "hello" },
    ]);

    const dotPrefixed = await callToolJson("sqlite_text_trim", {
      table: "dot.table",
      column: "dot.table.col",
      mode: "right",
    });
    expect(getResults(dotPrefixed.data)).toEqual([
      { rowid: 10, trimmed: "  prefixed_val" },
    ]);

    const omittedDotted = await callToolJson("sqlite_text_trim", {
      column: "dot.table.my.col",
    });
    expect(getResults(omittedDotted.data)).toEqual([
      { rowid: 10, trimmed: "dot_val" },
    ]);

    const tempTrim = await callToolJson("sqlite_text_trim", {
      table: "temp_notes",
      schema: "temp",
      column: "note",
    });
    expect(getResults(tempTrim.data)).toEqual([
      { rowid: 1, trimmed: "temp old" },
    ]);

    const emptyChars = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "username",
      characters: "",
      conditions: { id: 1 },
    });
    expect(getResults(emptyChars.data)).toEqual([
      { rowid: 1, trimmed: "  alice  " },
    ]);

    const implicitRowid = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "rowid",
      conditions: { id: 1 },
    });
    expect(getResults(implicitRowid.data)).toEqual([{ rowid: 1, trimmed: "1" }]);
  });

  it("handles sqlite_text_replace replacements, empty replacement, JSONB, OCC _version, WITHOUT ROWID, and < 3.45 fallback", async () => {
    const basicReplace = await callToolJson("sqlite_text_replace", {
      table: "mcp_users",
      column: "bio",
      search: "Legacy",
      replacement: "Modern",
      conditions: { id: 1 },
    });
    expect(basicReplace.data).toMatchObject({ success: true, rowsAffected: 1 });

    const emptyReplace = await callToolJson("sqlite_text_replace", {
      table: "mcp_users",
      column: "bio",
      search: " bio",
      replacement: "",
      conditions: { id: 1 },
    });
    expect(emptyReplace.data).toMatchObject({ success: true, rowsAffected: 1 });

    const jbReplace = await callToolJson("sqlite_text_replace", {
      table: "mcp_users",
      column: "jdoc",
      search: "hello",
      replacement: "hi",
      conditions: { id: 1 },
    });
    expect(jbReplace.data).toMatchObject({ success: true, rowsAffected: 1 });
    const jbRow = await adapter.executeReadQuery(
      "SELECT typeof(jdoc) AS t, json_valid(jdoc, 8) AS v8, json(jdoc) AS j FROM mcp_users WHERE id = 1",
    );
    expect(jbRow.rows?.[0]?.["t"]).toBe("blob");
    expect(jbRow.rows?.[0]?.["v8"]).toBe(1);
    expect(jbRow.rows?.[0]?.["j"]).toBe('{"msg":"hi world"}');

    const wrReplace = await callToolJson("sqlite_text_replace", {
      table: "mcp_without_rowid",
      column: "val",
      search: "hello",
      replacement: "world",
    });
    expect(wrReplace.data).toMatchObject({ success: true, rowsAffected: 1 });

    // OCC _version checks
    const occMissingVer = await callToolJson("sqlite_text_replace", {
      table: "mcp_occ",
      column: "body",
      search: "draft",
      replacement: "final",
      conditions: { id: 1 },
    });
    expect(occMissingVer.data["success"]).toBe(false);
    expect(occMissingVer.data["code"]).toBe("CONFLICT_ERROR");

    const occOk = await callToolJson("sqlite_text_replace", {
      table: "mcp_occ",
      column: "body",
      search: "draft",
      replacement: "final",
      conditions: { id: 1 },
      expectedVersion: 1,
    });
    expect(occOk.data).toMatchObject({ success: true, rowsAffected: 1 });

    // Multi-row mismatch triggers CONFLICT_ERROR without partial update
    const occMultiConflict = await callToolJson("sqlite_text_replace", {
      table: "mcp_occ",
      column: "body",
      search: "v",
      replacement: "ver",
      expectedVersion: 2,
    });
    expect(occMultiConflict.data["success"]).toBe(false);
    expect(occMultiConflict.data["code"]).toBe("CONFLICT_ERROR");

    // Non-versioned table with expectedVersion rejects cleanly
    const nonVersioned = await callToolJson("sqlite_text_replace", {
      table: "mcp_users",
      column: "email",
      search: "alice",
      replacement: "bob",
      expectedVersion: 1,
    });
    expect(nonVersioned.data["success"]).toBe(false);
    expect(nonVersioned.data["code"]).toBe("VALIDATION_ERROR");

    // Legacy < 3.45 guard skips json_valid(col, 8)
    const origJsonb = isJsonbSupported();
    setJsonbSupported(false);
    try {
      const legacyTrim = await callToolJson("sqlite_text_trim", {
        table: "temp_notes",
        schema: "temp",
        column: "note",
      });
      expect(legacyTrim.data["success"]).toBe(true);

      const legacyReplace = await callToolJson("sqlite_text_replace", {
        table: "temp_notes",
        schema: "temp",
        column: "note",
        search: "old",
        replacement: "new",
      });
      expect(legacyReplace.data).toMatchObject({ success: true, rowsAffected: 1 });
    } finally {
      setJsonbSupported(origJsonb);
    }
  });

  it("enforces deterministic Direct MCP rejection of Code Mode heuristics and structured domain errors", async () => {
    const emptyTrim = await callToolJson("sqlite_text_trim", {});
    expect(emptyTrim.raw.isError).not.toBe(true);
    expect(emptyTrim.data["success"]).toBe(false);
    expect(emptyTrim.data["code"]).toBe("VALIDATION_ERROR");

    const emptyReplace = await callToolJson("sqlite_text_replace", {});
    expect(emptyReplace.raw.isError).not.toBe(true);
    expect(emptyReplace.data["success"]).toBe(false);
    expect(emptyReplace.data["code"]).toBe("VALIDATION_ERROR");

    const unknownTrim = await callToolJson("sqlite_text_trim", {
      table: "mcp_users",
      column: "username",
      bogus: 1,
    });
    expect(unknownTrim.raw.isError).toBe(true);
    expect(unknownTrim.data["code"]).toBe("VALIDATION_ERROR");

    const unknownReplace = await callToolJson("sqlite_text_replace", {
      table: "mcp_users",
      column: "bio",
      search: "a",
      replacement: "b",
      limit: 5,
    });
    expect(unknownReplace.raw.isError).toBe(true);
    expect(unknownReplace.data["code"]).toBe("VALIDATION_ERROR");

    const badCases: readonly [string, Record<string, unknown>, string][] = [
      ["sqlite_text_trim", { table: "mcp_users", column: "username", mode: "" }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", mode: "   " }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", mode: "center" }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", characters: "x".repeat(1001) }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", limit: 0 }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", limit: 10001 }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", limit: 1.5 }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", offset: -1 }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", conditions: [] }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", conditions: "" }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", whereClause: "1=1; DROP TABLE mcp_users" }, "UNSAFE_WHERE_CLAUSE"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", schema: "missing_db" }, "DATABASE_NOT_FOUND"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", schema: "" }, "INVALID_IDENTIFIER"],
      ["sqlite_text_trim", { table: "mcp_users", column: "username", schema: "temp" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_trim", { table: "mcp_without_rowid", column: "rowid" }, "COLUMN_NOT_FOUND"],
      // Direct MCP must NOT apply Code Mode swapping/shifting heuristics
      ["sqlite_text_trim", { table: "mcp_users.username", column: "left" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_trim", { table: "mcp_users", column: "main", mode: "username" }, "VALIDATION_ERROR"],
      ["sqlite_text_trim", { table: "main", schema: "mcp_users", column: "username" }, "DATABASE_NOT_FOUND"],
      ["sqlite_text_trim", { table: "mcp_users.main", column: "username" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_replace", { table: "mcp_users", column: "bio", search: "", replacement: "b" }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_users", column: "bio", search: "x".repeat(1001), replacement: "b" }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_users", column: "bio", search: "a" }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_users.bio", column: "a", search: "b" }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_users.bio", column: "email", search: "a", replacement: "1" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_replace", { table: "main", schema: "mcp_users", column: "bio", search: "a", replacement: "b" }, "DATABASE_NOT_FOUND"],
      ["sqlite_text_replace", { table: "mcp_users.main", column: "bio", search: "a", replacement: "b" }, "TABLE_NOT_FOUND"],
      ["sqlite_text_replace", { table: "sqlite_master", column: "name", search: "a", replacement: "b" }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_occ", column: "_version", search: "1", replacement: "2", expectedVersion: 1 }, "VALIDATION_ERROR"],
      ["sqlite_text_replace", { table: "mcp_users", column: "rowid", search: "1", replacement: "2" }, "COLUMN_NOT_FOUND"],
      ["sqlite_text_replace", { table: "mcp_users", column: "bio", search: "a", replacement: "b", whereClause: "1=1; DROP TABLE mcp_users" }, "UNSAFE_WHERE_CLAUSE"],
    ];

    for (const [toolName, args, expectedCode] of badCases) {
      const res = await callToolJson(toolName, args);
      expect(res.raw.isError, `${toolName} ${JSON.stringify(args)}`).not.toBe(true);
      expect(res.data["success"], `${toolName} ${JSON.stringify(args)}`).toBe(false);
      expect(res.data["code"], `${toolName} ${JSON.stringify(args)}`).toBe(expectedCode);
      expect(typeof res.data["recoverable"], `${toolName} recoverable`).toBe("boolean");
    }
  });
});
