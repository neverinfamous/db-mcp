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

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  isJsonbSupported,
  setJsonbSupported,
} from "../../../../src/adapters/sqlite/json-utils.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SqliteAdapter,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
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
      "INSERT INTO aux_db.aux_items (id, title) VALUES (1, 'Metaphone'), (2, 'Telephone'), (3, 'Metafon'), (4, 'soundex')",
    );

    await adapter.executeWriteQuery(
      `CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "dot.test" (id, "my.col") VALUES (1, 'soundex'), (2, 'metaphone')`,
    );
    await adapter.executeWriteQuery(
      `CREATE TABLE "adv.t5.dot" (id INTEGER PRIMARY KEY, "col.sub" TEXT)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO "adv.t5.dot" (id, "col.sub") VALUES (1, 'soundex')`,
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

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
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
        distance: 1,
        tokenized: false,
        maxResults: 5,
        skip: 0,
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
      expect(badDist.isError).toBe(false);
      expect(badDist.data["success"]).toBe(false);
      expect(badDist.data["code"]).toBe("VALIDATION_ERROR");
      expect(badDist.data["recoverable"]).toBe(false);

      // snake_case & polymorphic SQL string conditions over MCP
      const fuzzySnake = await callToolJson(client, "sqlite_fuzzy_match", {
        table_name: "products",
        column_name: "name",
        search_term: "lamp",
        max_distance: 1,
        split_words: true,
        max_results: 5,
        conditions: "price > 20 AND price < 100",
      });
      expect(fuzzySnake.isError).toBe(false);
      expect(fuzzySnake.data["success"]).toBe(true);
      expect(fuzzySnake.data["matchCount"]).toBe(1);

      // Structured handler VALIDATION_ERROR for boundary/condition/missing-search calls
      const fuzzyValidationCases: readonly [string, Record<string, unknown>][] =
        [
          ["empty {}", {}],
          [
            "maxDistance: -1",
            { table: "products", column: "name", search: "lap", maxDistance: -1 },
          ],
          [
            "maxDistance: 1.5",
            { table: "products", column: "name", search: "lap", maxDistance: 1.5 },
          ],
          [
            "limit: 0",
            { table: "products", column: "name", search: "lap", limit: 0 },
          ],
          [
            "limit: 1001",
            { table: "products", column: "name", search: "lap", limit: 1001 },
          ],
          [
            "limit: 1.5",
            { table: "products", column: "name", search: "lap", limit: 1.5 },
          ],
          [
            "offset: -1",
            { table: "products", column: "name", search: "lap", offset: -1 },
          ],
          [
            "offset: 1.5",
            { table: "products", column: "name", search: "lap", offset: 1.5 },
          ],
          [
            "search > 1000 chars",
            { table: "products", column: "name", search: "x".repeat(1001) },
          ],
          [
            "conditions: []",
            { table: "products", column: "name", search: "lap", conditions: [] },
          ],
          [
            "conditions: empty string",
            { table: "products", column: "name", search: "lap", conditions: "" },
          ],
          [
            "conditions: invalid op",
            {
              table: "products",
              column: "name",
              search: "lap",
              conditions: [{ column: "id", operator: "INVALID", value: 1 }],
            },
          ],
          [
            "conditions: null + whitespace where",
            {
              table: "products",
              column: "name",
              search: "lap",
              conditions: null,
              where: "   ",
            },
          ],
          [
            "explicit attached schema missing search",
            { schema: "aux_db", table: "aux_items", column: "title" },
          ],
          [
            "explicit missing schema missing search",
            { schema: "nonexistent_db", table: "products", column: "name" },
          ],
        ];

      for (const [label, args] of fuzzyValidationCases) {
        const res = await callToolJson(client, "sqlite_fuzzy_match", args);
        expect(res.isError, `fuzzy ${label} isError`).toBe(false);
        expect(res.data["success"], `fuzzy ${label} success`).toBe(false);
        expect(res.data["code"], `fuzzy ${label} code`).toBe(
          "VALIDATION_ERROR",
        );
        expect(typeof res.data["recoverable"], `fuzzy ${label} recoverable`).toBe(
          "boolean",
        );
      }

      const unknownKey = await callToolJson(client, "sqlite_fuzzy_match", {
        table: "products",
        column: "name",
        search: "laptop",
        includeRowData: true,
      });
      expect(unknownKey.isError).toBe(true);
      expect(unknownKey.data["code"]).toBe("VALIDATION_ERROR");

      // Direct MCP supports omitted-table dotted column
      const omittedTable = await callToolJson(client, "sqlite_fuzzy_match", {
        column: "products.name",
        search: "lptop",
        maxDistance: 2,
      });
      expect(omittedTable.isError).toBe(false);
      expect(omittedTable.data["success"]).toBe(true);
      expect(omittedTable.data["matchCount"]).toBe(1);

      // Direct MCP rejects Code Mode coercions strictly
      for (const badTypeArgs of [
        { table: "products", column: "name", search: "laptop", maxDistance: "2" },
        { table: "products", column: "name", search: "laptop", tokenize: "false" },
        { table: "products", column: "name", search: "laptop", limit: "5" },
      ]) {
        const res = await callToolJson(client, "sqlite_fuzzy_match", badTypeArgs);
        expect(res.isError).toBe(true);
        expect(res.data["code"]).toBe("VALIDATION_ERROR");
      }

      // Direct MCP gates Code Mode swapping/shifting heuristics behind isCodeMode
      for (const [args, expectedCode] of [
        [{ table: "products.name", column: "laptop" }, "VALIDATION_ERROR"],
        [
          {
            table: "main",
            column: "products",
            search: "name",
            whereClause: "laptop",
          },
          "TABLE_NOT_FOUND",
        ],
        [
          {
            table: "products",
            column: "main",
            search: "name",
            whereClause: "laptop",
          },
          "COLUMN_NOT_FOUND",
        ],
        [
          { table: "aux_db", column: "aux_items.title", search: "Metapone" },
          "TABLE_NOT_FOUND",
        ],
        [
          { table: "aux_items.title", column: "aux_db", search: "Metapone" },
          "TABLE_NOT_FOUND",
        ],
      ] as const) {
        const res = await callToolJson(client, "sqlite_fuzzy_match", args);
        expect(res.isError).toBe(false);
        expect(res.data["success"]).toBe(false);
        expect(res.data["code"]).toBe(expectedCode);
      }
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

      // Dotted tables and attached DBs searching literally for 'soundex'/'metaphone' without algorithm
      for (const [label, args, expectedCount] of [
        [
          "2-part dotted table soundex",
          { table: "dot.test", column: "my.col", search: "soundex" },
          1,
        ],
        [
          "3-part dotted table soundex",
          { table: "adv.t5.dot", column: "col.sub", search: "soundex" },
          1,
        ],
        [
          "attached schema soundex",
          {
            schema: "aux_db",
            table: "aux_items",
            column: "title",
            search: "soundex",
          },
          1,
        ],
        [
          "qualified attached table metaphone",
          { table: "aux_db.aux_items", column: "title", search: "metaphone" },
          2,
        ],
      ] as const) {
        const res = await callToolJson(client, "sqlite_phonetic_match", args);
        expect(res.isError, label).toBe(false);
        expect(res.data["success"], label).toBe(true);
        expect(res.data["matchCount"], label).toBe(expectedCount);
      }

      // snake_case & SQL-string conditions over MCP
      const phoneticSnake = await callToolJson(client, "sqlite_phonetic_match", {
        table_name: "products",
        column_name: "description",
        search_term: "John",
        phonetic_algorithm: "metaphone",
        include_row_data: true,
        max_results: 5,
        conditions: "price < 50",
      });
      expect(phoneticSnake.isError).toBe(false);
      expect(phoneticSnake.data["success"]).toBe(true);
      expect(phoneticSnake.data["matchCount"]).toBe(1);

      // Missing schema matching real table name with search:'soundex' -> DATABASE_NOT_FOUND
      const missingSchemaSoundex = await callToolJson(
        client,
        "sqlite_phonetic_match",
        {
          schema: "products",
          table: "articles",
          column: "body",
          search: "soundex",
        },
      );
      expect(missingSchemaSoundex.isError).toBe(false);
      expect(missingSchemaSoundex.data["success"]).toBe(false);
      expect(missingSchemaSoundex.data["code"]).toBe("DATABASE_NOT_FOUND");

      // Boundary & condition validation errors return structured handler payloads
      for (const [label, args] of [
        ["empty {}", {}],
        [
          "limit: 0",
          { table: "products", column: "name", search: "Smith", limit: 0 },
        ],
        [
          "limit: 1001",
          { table: "products", column: "name", search: "Smith", limit: 1001 },
        ],
        [
          "offset: -1",
          { table: "products", column: "name", search: "Smith", offset: -1 },
        ],
        [
          "search > 1000",
          {
            table: "products",
            column: "name",
            search: "x".repeat(1001),
          },
        ],
        [
          "conditions: []",
          { table: "products", column: "name", search: "Smith", conditions: [] },
        ],
        [
          "conditions: invalid op",
          {
            table: "products",
            column: "name",
            search: "Smith",
            conditions: [{ column: "id", operator: "INVALID", value: 1 }],
          },
        ],
        [
          "empty algorithm",
          { table: "products", column: "name", search: "Smith", algorithm: "" },
        ],
        [
          "explicit attached schema missing search",
          { schema: "aux_db", table: "aux_items", column: "title" },
        ],
      ] as const) {
        const res = await callToolJson(client, "sqlite_phonetic_match", args);
        expect(res.isError, `phonetic ${label} isError`).toBe(false);
        expect(res.data["success"], `phonetic ${label} success`).toBe(false);
        expect(res.data["code"], `phonetic ${label} code`).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          typeof res.data["recoverable"],
          `phonetic ${label} recoverable`,
        ).toBe("boolean");
      }

      // Direct MCP supports omitted-table dotted column
      const omittedPhonetic = await callToolJson(
        client,
        "sqlite_phonetic_match",
        {
          column: "products.name",
          search: "Smyth",
        },
      );
      expect(omittedPhonetic.isError).toBe(false);
      expect(omittedPhonetic.data["success"]).toBe(true);
      expect(omittedPhonetic.data["matchCount"]).toBe(1);

      // Direct MCP rejects Code Mode coercions strictly
      for (const badTypeArgs of [
        {
          table: "products",
          column: "name",
          search: "Smith",
          includeRowData: "true",
        },
        { table: "products", column: "name", search: "Smith", limit: "5" },
      ]) {
        const res = await callToolJson(
          client,
          "sqlite_phonetic_match",
          badTypeArgs,
        );
        expect(res.isError).toBe(true);
        expect(res.data["code"]).toBe("VALIDATION_ERROR");
      }

      // Direct MCP gates Code Mode swapping/shifting heuristics behind isCodeMode
      for (const [args, expectedCode] of [
        [{ table: "products.name", column: "Smyth" }, "VALIDATION_ERROR"],
        [
          {
            table: "main",
            column: "products",
            search: "name",
            whereClause: "Smyth",
          },
          "TABLE_NOT_FOUND",
        ],
        [
          {
            table: "products",
            column: "main",
            search: "name",
            whereClause: "Smyth",
          },
          "COLUMN_NOT_FOUND",
        ],
        [
          { table: "aux_db", column: "aux_items.title", search: "Metaphone" },
          "TABLE_NOT_FOUND",
        ],
        [
          { table: "aux_items.title", column: "aux_db", search: "Metaphone" },
          "TABLE_NOT_FOUND",
        ],
      ] as const) {
        const res = await callToolJson(client, "sqlite_phonetic_match", args);
        expect(res.isError).toBe(false);
        expect(res.data["success"]).toBe(false);
        expect(res.data["code"]).toBe(expectedCode);
      }
    });
  });

  describe.each(["native", "wasm"] as const)(
    "Native + WASM parity & zero-match WHERE validation [%s]",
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
          CREATE TABLE parity_products (
            id INTEGER PRIMARY KEY,
            name TEXT,
            price REAL
          )
        `);
        await parityAdapter.executeWriteQuery(`
          INSERT INTO parity_products (id, name, price) VALUES
            (1, 'Laptop Pro 15', 1299.99),
            (2, 'Smith Desk', 199.00)
        `);
        await parityAdapter.executeWriteQuery(`
          CREATE TABLE parity_wr (
            k TEXT PRIMARY KEY,
            v TEXT
          ) WITHOUT ROWID
        `);
        await parityAdapter.executeWriteQuery(`
          INSERT INTO parity_wr (k, v) VALUES ('k1', 'Smartphone')
        `);

        parityServer = new McpServer({
          name: `db-mcp-part5-parity-${backend}`,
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
          name: `part5-parity-client-${backend}`,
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

      it("executes fuzzy and phonetic matches identically over MCP", async () => {
        const fuzzy = await callToolJson(parityClient, "sqlite_fuzzy_match", {
          table: "parity_products",
          column: "name",
          search: "lptop",
          maxDistance: 2,
        });
        expect(fuzzy.isError).toBe(false);
        expect(fuzzy.data["success"]).toBe(true);
        expect(fuzzy.data["matchCount"]).toBe(1);

        const phonetic = await callToolJson(
          parityClient,
          "sqlite_phonetic_match",
          {
            table: "parity_products",
            column: "name",
            search: "Smyth",
            algorithm: "metaphone",
            includeRowData: true,
          },
        );
        expect(phonetic.isError).toBe(false);
        expect(phonetic.data["success"]).toBe(true);
        expect(phonetic.data["matchCount"]).toBe(1);

        const wrFuzzy = await callToolJson(parityClient, "sqlite_fuzzy_match", {
          table: "parity_wr",
          column: "v",
          search: "Smartfone",
          maxDistance: 2,
        });
        expect(wrFuzzy.isError).toBe(false);
        expect(wrFuzzy.data["success"]).toBe(true);
        expect(wrFuzzy.data["matchCount"]).toBe(1);
      });

      it("validates whereClause and expression conditions on zero-token and zero-code searches", async () => {
        const errorCases: readonly [
          "sqlite_fuzzy_match" | "sqlite_phonetic_match",
          Record<string, unknown>,
          string,
        ][] = [
          [
            "sqlite_fuzzy_match",
            {
              table: "parity_products",
              column: "name",
              search: "",
              whereClause: "nonexistent_col = 1",
            },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_fuzzy_match",
            {
              table: "parity_products",
              column: "name",
              search: "---",
              tokenize: true,
              whereClause: "nonexistent_col = 1",
            },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_fuzzy_match",
            {
              table: "parity_products",
              column: "name",
              search: "",
              whereClause: "price >",
            },
            "QUERY_ERROR",
          ],
          [
            "sqlite_fuzzy_match",
            {
              table: "parity_products",
              column: "name",
              search: "",
              conditions: [
                {
                  column: "nonexistent_expr_col",
                  operator: "=",
                  value: 1,
                  isExpression: true,
                },
              ],
            },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_phonetic_match",
            {
              table: "parity_products",
              column: "name",
              search: "12345",
              whereClause: "nonexistent_col = 1",
            },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_phonetic_match",
            {
              table: "parity_products",
              column: "name",
              search: "---",
              whereClause: "nonexistent_col = 1",
            },
            "COLUMN_NOT_FOUND",
          ],
          [
            "sqlite_phonetic_match",
            {
              table: "parity_products",
              column: "name",
              search: "",
              whereClause: "price >",
            },
            "QUERY_ERROR",
          ],
          [
            "sqlite_phonetic_match",
            {
              table: "parity_products",
              column: "name",
              search: "12345",
              conditions: [
                {
                  column: "nonexistent_expr_col",
                  operator: "=",
                  value: 1,
                  isExpression: true,
                },
              ],
            },
            "COLUMN_NOT_FOUND",
          ],
        ];

        for (const [toolName, args, expectedCode] of errorCases) {
          const res = await callToolJson(parityClient, toolName, args);
          expect(res.isError, `${toolName} (${backend})`).toBe(false);
          expect(res.data["success"], `${toolName} (${backend})`).toBe(false);
          expect(res.data["code"], `${toolName} (${backend})`).toBe(
            expectedCode,
          );
        }

        const validEmptyFuzzy = await callToolJson(
          parityClient,
          "sqlite_fuzzy_match",
          {
            table: "parity_products",
            column: "name",
            search: "",
            whereClause: "price > 10",
          },
        );
        expect(validEmptyFuzzy.isError).toBe(false);
        expect(validEmptyFuzzy.data["success"]).toBe(true);
        expect(validEmptyFuzzy.data["matchCount"]).toBe(0);

        const validEmptyPhonetic = await callToolJson(
          parityClient,
          "sqlite_phonetic_match",
          {
            table: "parity_products",
            column: "name",
            search: "12345",
            whereClause: "price > 10",
          },
        );
        expect(validEmptyPhonetic.isError).toBe(false);
        expect(validEmptyPhonetic.data["success"]).toBe(true);
        expect(validEmptyPhonetic.data["matchCount"]).toBe(0);
      });

      it("rejects raw null, dirty containers, non-plain prototypes, Symbol keys, and cycles in direct handlers without symbol leaks", async () => {
        if (parityAdapter === undefined) {
          throw new Error("Parity adapter not initialized");
        }
        const toolMap = new Map(
          parityAdapter.getToolDefinitions().map((t) => [t.name, t.handler]),
        );
        const fuzzyHandler = toolMap.get("sqlite_fuzzy_match");
        const phoneticHandler = toolMap.get("sqlite_phonetic_match");
        expect(fuzzyHandler).toBeDefined();
        expect(phoneticHandler).toBeDefined();
        if (!fuzzyHandler || !phoneticHandler) return;

        const ctx = {
          timestamp: new Date(),
          requestId: `part5-hygiene-${backend}`,
        };
        const cyclic: Record<string, unknown> = {
          table: "parity_products",
          column: "name",
          search: "laptop",
        };
        cyclic["conditions"] = cyclic;

        const dirtyPayloads: unknown[] = [
          null,
          undefined,
          new Date(),
          new Error("err"),
          new URL("https://example.com"),
          new Map([["table", "parity_products"]]),
          new Set(["parity_products"]),
          ["parity_products", "name", "laptop"],
          {
            table: "parity_products",
            column: "name",
            search: "laptop",
            conditions: new Uint8Array([1, 2]),
          },
          {
            table: "parity_products",
            column: "name",
            search: "laptop",
            [Symbol("sym")]: 1,
          },
          Object.defineProperty(
            { table: "parity_products", column: "name", search: "laptop" },
            "__proto__",
            { value: { admin: true }, enumerable: true, configurable: true },
          ),
          Object.defineProperty(
            { table: "parity_products", column: "name", search: "laptop" },
            "constructor",
            { value: "evil", enumerable: true, configurable: true },
          ),
          Object.defineProperty(
            { table: "parity_products", column: "name", search: "laptop" },
            "prototype",
            { value: "evil", enumerable: true, configurable: true },
          ),
          cyclic,
          {
            table: "",
            tableName: "parity_products",
            column: "name",
            search: "laptop",
          },
        ];

        for (const [label, handler] of [
          ["sqlite_fuzzy_match", fuzzyHandler],
          ["sqlite_phonetic_match", phoneticHandler],
        ] as const) {
          for (const payload of dirtyPayloads) {
            const rawRes = await handler(payload, ctx);
            expect(isRecord(rawRes), `${label} (${backend}) record`).toBe(true);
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
});
