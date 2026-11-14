/**
 * MCP Protocol End-to-End Tests for `sqlite_fuzzy_match` and `sqlite_phonetic_match`
 *
 * Tests `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`, verifying:
 * - `tools/list` schema export & `.strict()` enforcement
 * - All documented aliases & defaults without pre-parse clobbering
 * - `<` and `>` filters in `whereClause` and `conditions`
 * - `tokenize`, `maxDistance`, `algorithm`, `includeRowData`, pagination, Unicode,
 *   NULLs, BLOBs, 64-bit ints, `WITHOUT ROWID`, `<3.45` JSONB fallback, column collision guards
 * - Phonetic empty-code guard (`"12345"`, `"!!!"`, `""`)
 * - Structured error paths (`DATABASE_NOT_FOUND`, `INVALID_IDENTIFIER`,
 *   `TABLE_NOT_FOUND`, `COLUMN_NOT_FOUND`, `UNSAFE_WHERE_CLAUSE`, `VALIDATION_ERROR`)
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  isJsonbSupported,
  setJsonbSupported,
} from "../../../../src/adapters/sqlite/json-utils.js";
import type { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../utils/test-adapter.js";

function parseResponseText(text: string): Record<string, unknown> {
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    text,
  );
  const rawJson = match?.[1] ?? text;
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object response, got: ${rawJson}`);
  }
  return parsed;
}

async function callToolJson(
  client: Client | undefined,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError: boolean; data: Record<string, unknown>; rawText: string }> {
  if (client === undefined) {
    throw new Error("MCP client was not initialized");
  }
  const result = await client.callTool({ name, arguments: args });
  const content = Array.isArray(result.content) ? result.content : [];
  const first = content[0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "";
  try {
    return {
      isError: result.isError === true,
      data: parseResponseText(rawText),
      rawText,
    };
  } catch {
    return {
      isError: result.isError === true,
      data: { success: false, rawText },
      rawText,
    };
  }
}

describe("Text Part 5 MCP End-to-End Integration", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  beforeAll(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });

    await adapter.executeWriteQuery(`
      CREATE TABLE products (
        id INTEGER PRIMARY KEY,
        name TEXT,
        description TEXT,
        price REAL,
        category TEXT
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO products (id, name, description, price, category) VALUES
        (1, 'Laptop Pro 15', 'High-performance laptop with 15-inch display', 1299.99, 'electronics'),
        (2, 'Desk Lamp', 'Adjustable LED desk lamp', 49.50, 'furniture'),
        (3, 'Café Décor Light', 'Warm café ambiance light', 39.00, 'lighting'),
        (4, 'Smart Watch', 'Fitness tracker and smart watch', 199.00, 'electronics'),
        (5, NULL, NULL, 10.00, 'misc'),
        (6, '12345', '99999 !!!', 5.00, 'numeric'),
        (7, 'Smith', 'Jon Smyth works on databases', 25.00, 'books')
    `);

    const longPrefix = "alpha ".repeat(44);
    await adapter.executeWriteQuery(`
      CREATE TABLE articles (
        id INTEGER PRIMARY KEY,
        body TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO articles (id, body) VALUES (?, ?)",
      [1, `${longPrefix}tailword`],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE special_types (
        id INTEGER PRIMARY KEY,
        big_id INTEGER,
        bin_col BLOB,
        __mcp_rowid__ TEXT,
        __mcp_phonetic_value__ TEXT
      )
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO special_types (id, big_id, bin_col, __mcp_rowid__, __mcp_phonetic_value__) VALUES (?, ?, ?, ?, ?)",
      [
        1,
        9007199254740993n,
        Buffer.from("Smithson", "utf8"),
        "user-rowid-val",
        "user-phonetic-val",
      ],
    );

    await adapter.executeWriteQuery(`
      CREATE TABLE kv_norowid (
        k TEXT PRIMARY KEY,
        v TEXT
      ) WITHOUT ROWID
    `);
    await adapter.executeWriteQuery(
      "INSERT INTO kv_norowid (k, v) VALUES ('k1', 'Smartphone'), ('k2', 'Keyboard')",
    );

    const attachTool = adapter
      .getToolDefinitions()
      .find((t) => t.name === "sqlite_attach_database");
    if (attachTool === undefined) {
      throw new Error("sqlite_attach_database tool missing");
    }
    await attachTool.handler(
      { path: ":memory:", alias: "aux_db" },
      { timestamp: new Date(), requestId: "part5-attach" },
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE aux_db.aux_items (id INTEGER PRIMARY KEY, title TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO aux_db.aux_items (id, title) VALUES (1, 'Metaphone'), (2, 'Telephone'), (3, 'Metafon')",
    );

    mcpServer = new McpServer({ name: "db-mcp-test", version: "1.0.0" });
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
    await mcpServer.connect(serverTransport);
    client = new Client({ name: "part5-test-client", version: "1.0.0" });
    await client.connect(clientTransport);
  });

  afterAll(async () => {
    if (client !== undefined) await client.close();
    if (mcpServer !== undefined) await mcpServer.close();
    if (adapter !== undefined) await adapter.disconnect();
  });

  describe("tools/list schema registration", () => {
    it("exports complete schemas with additionalProperties:false and without defaults or required", async () => {
      if (client === undefined) throw new Error("Client not initialized");
      const list = await client.listTools();
      for (const toolName of ["sqlite_fuzzy_match", "sqlite_phonetic_match"]) {
        const tool = list.tools.find((t) => t.name === toolName);
        expect(tool, `Tool ${toolName} missing from tools/list`).toBeDefined();
        const schema = tool?.inputSchema;
        expect(isRecord(schema)).toBe(true);
        if (!isRecord(schema)) continue;
        expect(schema["additionalProperties"]).toBe(false);
        expect(schema["required"]).toBeUndefined();
        const props = schema["properties"];
        expect(isRecord(props)).toBe(true);
        if (!isRecord(props)) continue;
        expect(Object.keys(props).length).toBeGreaterThan(25);
        for (const [key, prop] of Object.entries(props)) {
          if (isRecord(prop)) {
            expect(
              typeof prop["description"] === "string" &&
                prop["description"].trim().length > 0,
              `${toolName}.${key} missing description`,
            ).toBe(true);
            expect(prop["default"]).toBeUndefined();
          }
        }
      }
    });
  });

  describe("sqlite_fuzzy_match over MCP", () => {
    it("supports tokenize:true, tokenize:false, maxDistance:0 case-insensitive, and sorting", async () => {
      const tokenized = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "lptop",
        maxDistance: 2,
        tokenize: true,
      });
      expect(tokenized.data["success"]).toBe(true);
      expect(tokenized.data["tokenized"]).toBe(true);
      expect(tokenized.data["matchCount"]).toBe(1);
      const matches = tokenized.data["matches"];
      expect(Array.isArray(matches)).toBe(true);
      if (Array.isArray(matches) && isRecord(matches[0])) {
        expect(matches[0]["value"]).toBe("Laptop Pro 15");
        expect(matches[0]["matchedToken"]).toBe("Laptop");
        expect(matches[0]["distance"]).toBe(1);
      }

      const exactZero = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "laptop pro 15",
        maxDistance: 0,
        tokenize: false,
      });
      expect(exactZero.data["success"]).toBe(true);
      expect(exactZero.data["tokenized"]).toBe(false);
      expect(exactZero.data["matchCount"]).toBe(1);
    });

    it("resolves all MCP aliases without default clobbering and supports < and > filters", async () => {
      const aliased = await callToolJson(client, "sqlite_fuzzy_match", {
        tableName: "products",
        col: "name",
        query: "lamp",
        distance: "1",
        tokenized: "false",
        maxResults: "5",
        skip: "0",
        database: "main",
        where: "price > 20 AND price < 100",
      });
      // "Desk Lamp" whole-string distance to "lamp" is 5 > distance:1 -> proves distance:1 & tokenized:false were NOT clobbered!
      expect(aliased.data["success"]).toBe(true);
      expect(aliased.data["tokenized"]).toBe(false);
      expect(aliased.data["matchCount"]).toBe(0);

      const condFiltered = await callToolJson(client, "sqlite_fuzzy_match", {
        tbl: "products",
        columns: ["name"],
        searchTerm: "lamp",
        threshold: 1,
        splitWords: true,
        conditions: [
          { column: "price", operator: ">", value: 20 },
          { column: "price", operator: "<", value: 100 },
        ],
      });
      expect(condFiltered.data["success"]).toBe(true);
      expect(condFiltered.data["matchCount"]).toBe(1);

      const paginated = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "a",
        maxDistance: 4,
        limit: 2,
        offset: 1,
      });
      expect(paginated.data["success"]).toBe(true);
      expect(
        typeof paginated.data["matchCount"] === "number" &&
          paginated.data["matchCount"] > 2,
      ).toBe(true);
      expect(
        Array.isArray(paginated.data["matches"]) &&
          paginated.data["matches"].length === 2,
      ).toBe(true);
    });

    it("handles Unicode, empty/whitespace searches, NULLs, >255 truncation, WITHOUT ROWID, BLOB, 64-bit int, and <3.45 JSONB fallback", async () => {
      const unicode = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "Cafe",
        maxDistance: 1,
      });
      expect(unicode.data["success"]).toBe(true);
      expect(unicode.data["matchCount"]).toBe(1);

      const empty = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "",
        tokenize: false,
        maxDistance: 10,
      });
      expect(empty.data["success"]).toBe(true);
      expect(empty.data["matchCount"]).toBe(0);

      const wsTokenize = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "   ",
        tokenize: true,
      });
      expect(wsTokenize.data["success"]).toBe(true);
      expect(wsTokenize.data["matchCount"]).toBe(0);

      const longText = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "articles",
        column: "body",
        search: "tailword",
        maxDistance: 1,
      });
      expect(longText.data["success"]).toBe(true);
      expect(longText.data["matchCount"]).toBe(1);
      const longMatches = longText.data["matches"];
      if (Array.isArray(longMatches) && isRecord(longMatches[0])) {
        const val = longMatches[0]["value"];
        expect(typeof val === "string" && val.endsWith("...")).toBe(true);
        expect(typeof val === "string" && val.length <= 255).toBe(true);
      }

      const noRowid = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "kv_norowid",
        column: "v",
        search: "Smartfone",
        maxDistance: 2,
      });
      expect(noRowid.data["success"]).toBe(true);
      expect(noRowid.data["matchCount"]).toBe(1);

      const originalJsonb = isJsonbSupported();
      setJsonbSupported(false);
      try {
        const bigIntRes = await callToolJson(client, "sqlite_fuzzy_match", {
          table: "special_types",
          column: "big_id",
          search: "9007199254740993",
          maxDistance: 0,
        });
        expect(bigIntRes.data["success"]).toBe(true);
        expect(bigIntRes.data["matchCount"]).toBe(1);

        const blobRes = await callToolJson(client, "sqlite_fuzzy_match", {
          table: "special_types",
          column: "bin_col",
          search: "Smithson",
          maxDistance: 0,
        });
        expect(blobRes.data["success"]).toBe(true);
        expect(blobRes.data["matchCount"]).toBe(1);
      } finally {
        setJsonbSupported(originalJsonb);
      }
    });

    it("enforces explicit schema, table, column, WHERE, and strict parameter validation errors", async () => {
      const attached = await callToolJson(client, "sqlite_fuzzy_match", {
        schema: "aux_db",
        table: "aux_items",
        column: "title",
        search: "Metapone",
        maxDistance: 1,
      });
      expect(attached.data["success"]).toBe(true);
      expect(attached.data["matchCount"]).toBe(1);

      const missingSchema = await callToolJson(client, "sqlite_fuzzy_match", {
        schema: "nonexistent_db",
        table: "products",
        column: "name",
        search: "laptop",
      });
      expect(missingSchema.data["success"]).toBe(false);
      expect(missingSchema.data["code"]).toBe("DATABASE_NOT_FOUND");

      const schemaMatchingTable = await callToolJson(
        client,
        "sqlite_fuzzy_match",
        {
          schema: "products",
          table: "products",
          column: "name",
          search: "laptop",
        },
      );
      expect(schemaMatchingTable.data["success"]).toBe(false);
      expect(schemaMatchingTable.data["code"]).toBe("DATABASE_NOT_FOUND");

      for (const badSchema of ["", "   ", "main.sub"]) {
        const badSchemaRes = await callToolJson(client, "sqlite_fuzzy_match", {
          schema: badSchema,
          table: "products",
          column: "name",
          search: "laptop",
        });
        expect(badSchemaRes.data["success"]).toBe(false);
        expect(badSchemaRes.data["code"]).toBe("INVALID_IDENTIFIER");
      }

      const crossSchemaMissing = await callToolJson(
        client,
        "sqlite_fuzzy_match",
        {
          schema: "temp",
          table: "products",
          column: "name",
          search: "laptop",
        },
      );
      expect(crossSchemaMissing.data["success"]).toBe(false);
      expect(crossSchemaMissing.data["code"]).toBe("TABLE_NOT_FOUND");

      const badCol = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "missing_col",
        search: "laptop",
      });
      expect(badCol.data["success"]).toBe(false);
      expect(badCol.data["code"]).toBe("COLUMN_NOT_FOUND");

      const unsafeWhere = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "laptop",
        whereClause: "1=1; DROP TABLE products",
      });
      expect(unsafeWhere.data["success"]).toBe(false);
      expect(unsafeWhere.data["code"]).toBe("UNSAFE_WHERE_CLAUSE");

      const badDist = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "laptop",
        maxDistance: 101,
      });
      expect(badDist.isError).toBe(true);
      expect(badDist.data["code"]).toBe("VALIDATION_ERROR");

      const unknownKey = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "laptop",
        includeRowData: true,
      });
      expect(unknownKey.isError).toBe(true);
      expect(unknownKey.data["code"]).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_phonetic_match over MCP", () => {
    it("supports soundex, metaphone, aliases without default clobbering, and includeRowData", async () => {
      const soundexDefault = await callToolJson(client, "sqlite_phonetic_match", {
        table: "products",
        column: "name",
        search: "Smyth",
      });
      expect(soundexDefault.data["success"]).toBe(true);
      expect(soundexDefault.data["searchCode"]).toBe("S530");
      expect(soundexDefault.data["matchCount"]).toBe(1);
      const sm = soundexDefault.data["matches"];
      if (Array.isArray(sm) && isRecord(sm[0])) {
        expect(sm[0]["value"]).toBe("Smith");
        expect(sm[0]["row"]).toBeUndefined();
      }

      const metaphoneAliased = await callToolJson(
        client,
        "sqlite_phonetic_match",
        {
          tableName: "products",
          field: "description",
          query: "John",
          algo: "METAPHONE",
          includeRow: true,
          maxResults: 1,
          skip: 0,
          where: "price < 50",
        },
      );
      expect(metaphoneAliased.data["success"]).toBe(true);
      expect(metaphoneAliased.data["searchCode"]).toBe("JN");
      expect(metaphoneAliased.data["matchCount"]).toBe(1);
      const mm = metaphoneAliased.data["matches"];
      if (Array.isArray(mm) && isRecord(mm[0])) {
        expect(isRecord(mm[0]["row"])).toBe(true);
      }
    });

    it("prevents empty phonetic codes from matching unrelated numeric/punctuation rows", async () => {
      for (const [algo, expectedCode] of [
        ["soundex", "0000"],
        ["metaphone", ""],
      ] as const) {
        for (const nonAlpha of ["12345", "!!!", ""]) {
          const res = await callToolJson(client, "sqlite_phonetic_match", {
            table: "products",
            column: "name",
            search: nonAlpha,
            algorithm: algo,
          });
          expect(res.data["success"]).toBe(true);
          expect(res.data["searchCode"]).toBe(expectedCode);
          expect(res.data["matchCount"]).toBe(0);
          expect(res.data["matches"]).toEqual([]);
        }
      }
    });

    it("preserves __mcp_* user columns in includeRowData and handles Unicode, BLOB, 64-bit int, WITHOUT ROWID, <3.45 JSONB fallback, and pagination", async () => {
      const collision = await callToolJson(client, "sqlite_phonetic_match", {
        table: "special_types",
        column: "__mcp_phonetic_value__",
        search: "user",
        includeRowData: true,
      });
      expect(collision.data["success"]).toBe(true);
      expect(collision.data["matchCount"]).toBe(1);
      const matches = collision.data["matches"];
      if (Array.isArray(matches) && isRecord(matches[0])) {
        const row = matches[0]["row"];
        expect(isRecord(row)).toBe(true);
        if (isRecord(row)) {
          expect(row["__mcp_rowid__"]).toBe("user-rowid-val");
          expect(row["__mcp_phonetic_value__"]).toBe("user-phonetic-val");
          expect(row["big_id"]).toBe("9007199254740993");
        }
      }

      const unicode = await callToolJson(client, "sqlite_phonetic_match", {
        table: "products",
        column: "name",
        search: "café",
        algorithm: "soundex",
      });
      expect(unicode.data["success"]).toBe(true);
      expect(unicode.data["searchCode"]).toBe("C100");
      expect(unicode.data["matchCount"]).toBe(1);

      const originalJsonb = isJsonbSupported();
      setJsonbSupported(false);
      try {
        const blobRes = await callToolJson(client, "sqlite_phonetic_match", {
          table: "special_types",
          column: "bin_col",
          search: "Smithson",
        });
        expect(blobRes.data["success"]).toBe(true);
        expect(blobRes.data["matchCount"]).toBe(1);
      } finally {
        setJsonbSupported(originalJsonb);
      }

      const noRowid = await callToolJson(client, "sqlite_phonetic_match", {
        table: "kv_norowid",
        column: "v",
        search: "Keyboard",
      });
      expect(noRowid.data["success"]).toBe(true);
      expect(noRowid.data["matchCount"]).toBe(1);

      const paginated = await callToolJson(client, "sqlite_phonetic_match", {
        schema: "aux_db",
        table: "aux_items",
        column: "title",
        search: "Metafone",
        algorithm: "metaphone",
        limit: 1,
        offset: 1,
      });
      expect(paginated.data["success"]).toBe(true);
      expect(paginated.data["matchCount"]).toBe(2);
      expect(
        Array.isArray(paginated.data["matches"]) &&
          paginated.data["matches"].length === 1,
      ).toBe(true);
    });

    it("rejects unsupported algorithms, missing explicit schemas, invalid schemas, and unsafe WHERE clauses", async () => {
      const badAlgo = await callToolJson(client, "sqlite_phonetic_match", {
        table: "products",
        column: "name",
        search: "laptop",
        algorithm: "double_metaphone",
      });
      expect(badAlgo.data["success"]).toBe(false);
      expect(badAlgo.data["code"]).toBe("VALIDATION_ERROR");

      const missingDb = await callToolJson(client, "sqlite_phonetic_match", {
        schema: "nonexistent_db",
        table: "products",
        column: "name",
        search: "laptop",
      });
      expect(missingDb.data["success"]).toBe(false);
      expect(missingDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const badSchema = await callToolJson(client, "sqlite_phonetic_match", {
        schema: "main.sub",
        table: "products",
        column: "name",
        search: "laptop",
      });
      expect(badSchema.data["success"]).toBe(false);
      expect(badSchema.data["code"]).toBe("INVALID_IDENTIFIER");

      const badCol = await callToolJson(client, "sqlite_phonetic_match", {
        table: "products",
        column: "missing_col",
        search: "laptop",
      });
      expect(badCol.data["success"]).toBe(false);
      expect(badCol.data["code"]).toBe("COLUMN_NOT_FOUND");

      const unsafeWhere = await callToolJson(client, "sqlite_phonetic_match", {
        table: "products",
        column: "name",
        search: "laptop",
        whereClause: "1=1; DELETE FROM products",
      });
      expect(unsafeWhere.data["success"]).toBe(false);
      expect(unsafeWhere.data["code"]).toBe("UNSAFE_WHERE_CLAUSE");
    });
  });
});
