/**
 * Dual-Schema Registration, Preprocessor Guards, MCP InMemoryTransport,
 * and Code Mode Parity Tests for `sqlite_json_valid` and
 * `sqlite_json_extract`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  INVALID_JSON_CORE_INPUT,
  JSON_EXTRACT_ALIAS_GROUPS,
  JsonExtractCodeModeValidationSchema,
  JsonExtractSchema,
  JsonExtractValidationSchema,
  VALIDATE_JSON_ALIAS_GROUPS,
  ValidateJsonCodeModeValidationSchema,
  ValidateJsonSchema,
  ValidateJsonValidationSchema,
  preprocessJsonExtractDirectInput,
  preprocessJsonExtractInput,
  preprocessValidateJsonDirectInput,
  preprocessValidateJsonInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function assertNoDefaultsOrNullTypes(node: unknown, pointer = "root"): void {
  if (!isRecord(node)) {
    if (Array.isArray(node)) {
      node.forEach((item, index) => {
        assertNoDefaultsOrNullTypes(item, `${pointer}[${index}]`);
      });
    }
    return;
  }
  expect(
    Object.hasOwn(node, "default"),
    `${pointer} must not declare default`,
  ).toBe(false);
  expect(node["type"], `${pointer} must not emit type: "null"`).not.toBe(
    "null",
  );
  if (Array.isArray(node["type"])) {
    expect(node["type"]).not.toContain("null");
  }
  for (const [k, v] of Object.entries(node)) {
    assertNoDefaultsOrNullTypes(v, `${pointer}.${k}`);
  }
}

function assertAllPropertiesDescribed(
  props: unknown,
  pointer = "properties",
): void {
  expect(isRecord(props)).toBe(true);
  if (!isRecord(props)) return;
  for (const [propName, propDef] of Object.entries(props)) {
    expect(
      isRecord(propDef),
      `${pointer}.${propName} must be an object`,
    ).toBe(true);
    if (!isRecord(propDef)) continue;
    const desc = propDef["description"];
    expect(
      typeof desc === "string" && desc.trim().length > 0,
      `${pointer}.${propName} must have a non-empty description`,
    ).toBe(true);
    if (isRecord(propDef["items"]) && isRecord(propDef["items"]["properties"])) {
      assertAllPropertiesDescribed(
        propDef["items"]["properties"],
        `${pointer}.${propName}.items.properties`,
      );
    }
  }
}

function parseToolResult(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Expected MCP tool result record");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  const content = result["content"];
  if (Array.isArray(content)) {
    for (const part of content) {
      if (
        isRecord(part) &&
        part["type"] === "text" &&
        typeof part["text"] === "string"
      ) {
        const parsed: unknown = JSON.parse(part["text"]);
        if (isRecord(parsed)) {
          return parsed;
        }
      }
    }
  }
  throw new Error("Could not parse tool response JSON");
}

async function createBackendAdapter(backend: "native" | "wasm"): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-valid-extract-native-"),
    );
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: path.join(tempDir, "test.db"),
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  }
  const adapter = new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-valid-extract-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "valid-extract-test-client",
    version: "1.0.0",
  });

  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    mcpServer,
    client,
    close: async () => {
      await client.close();
      await mcpServer.close();
    },
  };
}

afterEach(() => {
  clearToolScopes();
});

describe("Dual-Schema Registration Contracts (ValidateJson & JsonExtract)", () => {
  it("exports pure top-level strict ZodObjects with zero defaults, zero null types, and full descriptions", () => {
    expect(ValidateJsonSchema).toBeInstanceOf(z.ZodObject);
    expect(JsonExtractSchema).toBeInstanceOf(z.ZodObject);

    const validJsonSchema = z.toJSONSchema(ValidateJsonSchema);
    expect(validJsonSchema["type"]).toBe("object");
    expect(validJsonSchema["additionalProperties"]).toBe(false);
    expect(validJsonSchema["required"]).toBeUndefined();
    assertNoDefaultsOrNullTypes(validJsonSchema, "ValidateJsonSchema");
    assertAllPropertiesDescribed(validJsonSchema["properties"]);

    const extractJsonSchema = z.toJSONSchema(JsonExtractSchema);
    expect(extractJsonSchema["type"]).toBe("object");
    expect(extractJsonSchema["additionalProperties"]).toBe(false);
    expect(extractJsonSchema["required"]).toBeUndefined();
    assertNoDefaultsOrNullTypes(extractJsonSchema, "JsonExtractSchema");
    assertAllPropertiesDescribed(extractJsonSchema["properties"]);

    const validShapeKeys = Object.keys(ValidateJsonSchema.shape);
    for (const group of VALIDATE_JSON_ALIAS_GROUPS) {
      expect(validShapeKeys).toContain(group.canonical);
      for (const alias of group.aliases) {
        expect(validShapeKeys).toContain(alias);
      }
    }

    const extractShapeKeys = Object.keys(JsonExtractSchema.shape);
    for (const group of JSON_EXTRACT_ALIAS_GROUPS) {
      expect(extractShapeKeys).toContain(group.canonical);
      for (const alias of group.aliases) {
        expect(extractShapeKeys).toContain(alias);
      }
    }

    // Empty object must pass registration so handlers emit structured domain errors
    expect(ValidateJsonSchema.safeParse({}).success).toBe(true);
    expect(JsonExtractSchema.safeParse({}).success).toBe(true);

    // Unknown properties must be rejected at registration
    expect(ValidateJsonSchema.safeParse({ json: "{}", extra: 1 }).success).toBe(
      false,
    );
    expect(
      JsonExtractSchema.safeParse({ table: "docs", column: "doc", extra: 1 })
        .success,
    ).toBe(false);
  });

  it("enforces ValidateJson preprocessor guards, canonical precedence, and null JSON validity", () => {
    expect(preprocessValidateJsonInput({ data: '{"ok":1}' })).toEqual({
      json: '{"ok":1}',
    });
    expect(preprocessValidateJsonInput({ json: null, data: '{"ok":1}' })).toEqual({
      json: null,
    });
    expect(
      preprocessValidateJsonInput({ json: "invalid{", data: '{"ok":1}' }),
    ).toEqual({
      json: "invalid{",
    });
    expect(
      preprocessValidateJsonInput(new Map([["doc", "[1,2]"]])),
    ).toBe(INVALID_JSON_CORE_INPUT);
    expect(
      preprocessValidateJsonInput(new Map([["doc", "[1,2]"]]), true),
    ).toEqual({ json: "[1,2]" });

    const nonEnumProtoValid = Object.defineProperty(
      { json: "{}" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtorValid = Object.defineProperty(
      { json: "{}" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototypeValid = Object.defineProperty(
      { json: "{}" },
      "prototype",
      { value: 1, enumerable: false },
    );
    class CustomValidInput {
      json = "{}";
    }

    for (const invalidInput of [
      null,
      undefined,
      42,
      "raw",
      [],
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new Set(["a"]),
      new Map([["doc", "[1,2]"]]),
      Object.assign(new Map([["json", "{}"]]), { extra: 1 }),
      new CustomValidInput(),
      Object.create({ json: "{}" }),
      nonEnumProtoValid,
      nonEnumCtorValid,
      nonEnumPrototypeValid,
      { json: "{}", [Symbol("sym")]: 1 },
      { json: "{}", constructor: 1 },
      { json: "{}", prototype: 1 },
      JSON.parse('{"__proto__":{"polluted":1},"json":"{}"}') as unknown,
    ]) {
      expect(preprocessValidateJsonDirectInput(invalidInput)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      const res = ValidateJsonValidationSchema.safeParse(invalidInput);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    expect(ValidateJsonValidationSchema.safeParse({}).success).toBe(false);
    expect(
      ValidateJsonValidationSchema.safeParse({ json: "{}", extra: 1 }).success,
    ).toBe(false);
    expect(ValidateJsonValidationSchema.parse({ json: null })).toEqual({
      json: null,
    });
    expect(
      ValidateJsonCodeModeValidationSchema.parse(new Map([["doc", "[1,2]"]])),
    ).toEqual({
      json: "[1,2]",
    });
  });

  it("enforces JsonExtract Direct MCP hygiene vs Code Mode coercions, alias precedence, and numeric bounds", () => {
    expect(
      preprocessJsonExtractDirectInput({
        db: "aux",
        tbl: "docs",
        field: "payload",
        json_path: "  $.title  ",
        where: "WHERE id = 1",
        max_rows: 5,
        page_offset: 2,
      }),
    ).toEqual({
      table: "aux.docs",
      column: "payload",
      path: "$.title",
      whereClause: "id = 1",
      limit: 5,
      offset: 2,
    });

    // Direct MCP keeps JSON-encoded array strings and string/BigInt numbers uncoerced
    expect(
      preprocessJsonExtractDirectInput({
        table: "docs",
        column: "doc",
        json_path: '["$.title"]',
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: '["$.title"]',
    });
    expect(
      JsonExtractValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        max_rows: "5",
      }).success,
    ).toBe(false);
    expect(
      JsonExtractValidationSchema.safeParse({
        table: ["docs"],
        column: "doc",
      }).success,
    ).toBe(false);
    expect(
      JsonExtractValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        path: ["$.title"],
      }).success,
    ).toBe(false);

    // SQL predicate strings in `conditions` merge cleanly with `whereClause` while preserving blank errors
    expect(
      JsonExtractValidationSchema.parse({
        table: "docs",
        column: "doc",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    for (const badFilter of [
      { table: "docs", column: "doc", whereClause: "WHERE" },
      { table: "docs", column: "doc", conditions: "WHERE" },
      { table: "docs", column: "doc", conditions: "id > 1", whereClause: "   " },
      { table: "docs", column: "doc", conditions: "   ", whereClause: "id < 5" },
      { table: "docs", column: "doc", whereClause: "   ", where: "id = 1" },
    ]) {
      expect(JsonExtractValidationSchema.safeParse(badFilter).success).toBe(
        false,
      );
    }

    // Blank canonical overrides never fall back to aliases
    for (const blankOverride of [
      { table: "   ", tableName: "docs", column: "doc" },
      { table: "docs", schema: "   ", db: "main", column: "doc" },
      { table: "docs", column: "   ", col: "doc" },
      { table: "docs", column: "doc", conditions: [], filter: { id: 1 } },
    ]) {
      expect(
        JsonExtractValidationSchema.safeParse(blankOverride).success,
      ).toBe(false);
    }
    expect(
      preprocessJsonExtractDirectInput({
        table: "docs",
        column: "doc",
        path: "   ",
        jsonPath: "$.title",
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: "   ",
    });

    // Direct MCP (isCodeMode = false) preserves literal schema/table and rejects 2-tuples;
    // Code Mode (isCodeMode = true) keeps swapped main/temp, container unwrapping, and string/BigInt coercions.
    expect(
      preprocessJsonExtractDirectInput({
        schema: "docs",
        table: "main",
        column: "doc",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
    });
    expect(
      JsonExtractValidationSchema.safeParse({
        table: ["aux", "docs"],
        column: "doc",
      }).success,
    ).toBe(false);
    expect(
      preprocessJsonExtractInput(
        {
          db: "aux",
          tbl: "docs",
          field: "payload",
          json_path: '["$.title"]',
          where: "id = 1",
          max_rows: "5",
          page_offset: "2",
        },
        true,
      ),
    ).toEqual({
      table: "aux.docs",
      column: "payload",
      path: "$.title",
      whereClause: "id = 1",
      limit: "5",
      offset: "2",
    });
    expect(
      preprocessJsonExtractInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
    });
    expect(
      preprocessJsonExtractInput(
        {
          table: ["aux", "docs"],
          column: new Set(["doc"]),
        },
        true,
      ),
    ).toEqual({
      table: "aux.docs",
      column: "doc",
    });

    // Preserves non-$ bracketed literal string path for MISSING_DOLLAR error
    expect(
      JsonExtractValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "[0]",
      }).path,
    ).toBe("[0]");
    expect(
      JsonExtractValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "  $.title  ",
      }).path,
    ).toBe("$.title");
    expect(
      JsonExtractValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: null,
        conditions: null,
        whereClause: null,
        limit: null,
        offset: null,
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      limit: 100,
      offset: 0,
    });

    const cyclicCond: Record<string, unknown> = { id: 1 };
    cyclicCond["self"] = cyclicCond;
    const cyclicTopExtract: Record<string, unknown> = {
      table: "docs",
      column: "doc",
    };
    cyclicTopExtract["extra"] = cyclicTopExtract;
    const sparseArr = new Array(2);
    const nonEnumCtorExtract = Object.defineProperty(
      { table: "docs", column: "doc" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumProtoExtract = Object.defineProperty(
      { table: "docs", column: "doc" },
      "prototype",
      { value: 1, enumerable: false },
    );
    class CustomExtractInput {
      table = "docs";
      column = "doc";
    }

    // Dirty containers, non-plain prototypes, cycles, Symbols, own __proto__/constructor/prototype, bad ints
    for (const badVal of [
      null,
      undefined,
      [],
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomExtractInput(),
      Object.create({ table: "docs", column: "doc" }),
      cyclicTopExtract,
      nonEnumCtorExtract,
      nonEnumProtoExtract,
      { table: "docs", column: "doc", [Symbol("s")]: 1 },
      { table: "docs", column: "doc", constructor: 1 },
      { table: "docs", column: "doc", prototype: 1 },
      { table: Object.assign(["docs"], { extra: 1 }), column: "doc" },
      { table: new Set(["docs"]), column: "doc" },
      { table: "docs", column: Object.assign(new Set(["doc"]), { [Symbol("s")]: 1 }) },
      { table: "docs", column: "doc", path: Object.assign(["$.a"], { extra: 1 }) },
      { table: "docs", column: "doc", conditions: sparseArr },
      { table: "docs", column: "doc", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
      { table: "docs", column: "doc", conditions: new Map([["id", 1]]) },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: new URL("https://example.com") }] },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: new Int32Array([1]) }] },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] },
      { table: "docs", column: "doc", conditions: cyclicCond },
      JSON.parse('{"__proto__":{"polluted":1},"table":"docs","column":"doc"}') as unknown,
      { table: "docs", column: "doc", limit: "5" },
      { table: "docs", column: "doc", limit: "0x02" },
      { table: "docs", column: "doc", limit: "" },
      { table: "docs", column: "doc", limit: 1.5 },
      { table: "docs", column: "doc", limit: NaN },
      { table: "docs", column: "doc", limit: Infinity },
      { table: "docs", column: "doc", limit: true },
      { table: "docs", column: "doc", limit: 0 },
      { table: "docs", column: "doc", limit: 10001 },
      { table: "docs", column: "doc", limit: 5n },
      { table: "docs", column: "doc", limit: 9007199254740999n },
      { table: "docs", column: "doc", offset: -1 },
      { table: "docs", column: "doc", offset: "2" },
      { table: "docs", column: "doc", offset: 2n },
      { table: "docs", column: "doc", conditions: [] },
      { table: "docs", column: "doc", whereClause: "   " },
      { table: "docs", column: "doc", extra: 1 },
    ]) {
      const res = JsonExtractValidationSchema.safeParse(badVal);
      expect(
        res.success,
        `Expected rejection for ${String(badVal)}`,
      ).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    // -0 normalizes to 0 in Direct MCP; BigInt/string coercions work in Code Mode
    const parsedNegZero = JsonExtractValidationSchema.parse({
      table: "docs",
      column: "doc",
      condition: { id: 1 },
      offset: -0,
      limit: 5,
    });
    expect(parsedNegZero.offset).toBe(0);
    expect(Object.is(parsedNegZero.offset, -0)).toBe(false);
    expect(parsedNegZero.limit).toBe(5);
    expect(parsedNegZero.conditions).toEqual([
      { column: "id", operator: "=", value: 1 },
    ]);

    const parsedCodeMode = JsonExtractCodeModeValidationSchema.parse({
      table: ["docs"],
      column: new Set(["doc"]),
      path: '["$.name"]',
      condition: { id: 1 },
      offset: -0,
      limit: 5n,
    });
    expect(parsedCodeMode).toEqual({
      table: "docs",
      column: "doc",
      path: "$.name",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      offset: 0,
      limit: 5,
    });
  });
});

describe.each(["native", "wasm"] as const)(
  "MCP InMemoryTransport & Code Mode Parity (%s backend)",
  (backend) => {
    it("round-trips tools/list, happy paths, edge cases, aliases, domain errors, and Code Mode", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        await adapter.executeScript(`
          CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT, tags TEXT);
          INSERT INTO docs (id, doc, tags) VALUES
            (1, '{"name":"Alice","views":1250,"nested":{"deep":"ok"},"big":9007199254740993}', '["x","y","z"]'),
            (2, '{"name":"Bob","views":890}', '["a","b"]');

          CREATE VIEW docs_view AS SELECT id, doc FROM docs WHERE id <= 2;

          CREATE TABLE kv_docs (k TEXT PRIMARY KEY, payload TEXT) WITHOUT ROWID;
          INSERT INTO kv_docs (k, payload) VALUES ('k1', '{"ok":true,"arr":[10,20]}');

          CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT);
          INSERT INTO "dot.test" (id, "my.col") VALUES (1, '{"dotted":1}');

          ATTACH DATABASE ':memory:' AS aux_mem;
          CREATE TABLE aux_mem.aux_docs (id INTEGER PRIMARY KEY, body TEXT);
          INSERT INTO aux_mem.aux_docs (id, body) VALUES (1, '{"source":"aux"}');
        `);

        // 1. Live tools/list JSON Schema contract
        const listed = await pair.client.listTools();
        const validTool = listed.tools.find(
          (t) => t.name === "sqlite_json_valid",
        );
        const extractTool = listed.tools.find(
          (t) => t.name === "sqlite_json_extract",
        );
        expect(validTool).toBeDefined();
        expect(extractTool).toBeDefined();
        if (validTool) {
          expect(validTool.inputSchema.additionalProperties).toBe(false);
          expect(validTool.inputSchema.required).toBeUndefined();
          assertNoDefaultsOrNullTypes(validTool.inputSchema, "tools/list.valid");
          assertAllPropertiesDescribed(validTool.inputSchema.properties);
        }
        if (extractTool) {
          expect(extractTool.inputSchema.additionalProperties).toBe(false);
          expect(extractTool.inputSchema.required).toBeUndefined();
          assertNoDefaultsOrNullTypes(extractTool.inputSchema, "tools/list.extract");
          assertAllPropertiesDescribed(extractTool.inputSchema.properties);
        }

        // 2. sqlite_json_valid MCP happy paths, aliases, edge cases & errors
        for (const args of [
          { json: '{"a":1}' },
          { data: "[1,2,3]" },
          { doc: { ok: true } },
          { value: 42 },
          { json: null },
        ]) {
          const res = parseToolResult(
            await pair.client.callTool({
              name: "sqlite_json_valid",
              arguments: args,
            }),
          );
          expect(res["success"]).toBe(true);
          expect(res["valid"]).toBe(true);
        }

        const invalidSyntax = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: { str: '{"a":1,}' },
          }),
        );
        expect(invalidSyntax["success"]).toBe(true);
        expect(invalidSyntax["valid"]).toBe(false);

        const canonicalWinsInvalid = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: { json: "invalid{", data: '{"ok":1}' },
          }),
        );
        expect(canonicalWinsInvalid["success"]).toBe(true);
        expect(canonicalWinsInvalid["valid"]).toBe(false);

        const canonicalNullWins = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: { json: null, data: "invalid{" },
          }),
        );
        expect(canonicalNullWins["success"]).toBe(true);
        expect(canonicalNullWins["valid"]).toBe(true);

        const validBareObjErr = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: { type: "article", text: "Hello world!" },
          }),
        );
        expect(validBareObjErr["success"]).toBe(false);
        expect(validBareObjErr["code"]).toBe("VALIDATION_ERROR");

        const validEmptyErr = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: {},
          }),
        );
        expect(validEmptyErr["success"]).toBe(false);
        expect(validEmptyErr["code"]).toBe("VALIDATION_ERROR");
        expect(String(validEmptyErr["error"])).toContain(
          "Missing required parameter: json",
        );

        const validExtraErr = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_valid",
            arguments: { json: "{}", bogusParam: 1 },
          }),
        );
        expect(validExtraErr["success"]).toBe(false);
        expect(validExtraErr["code"]).toBe("VALIDATION_ERROR");

        // 3. sqlite_json_extract MCP happy paths, aliases & edge cases
        for (const testCase of [
          {
            args: { table: "docs", column: "doc", path: "  $.name  " },
            expectedValues: ["Alice", "Bob"],
          },
          {
            args: {
              tableName: "docs",
              columnName: "doc",
              jsonPath: "$.nested.deep",
              condition: { column: "id", operator: "=", value: 1 },
            },
            expectedValues: ["ok"],
          },
          {
            args: {
              table: "docs",
              column: "tags",
              selectPaths: "$[#-1]",
              where: "id >= 1",
              maxRows: 1,
              skip: 1,
            },
            expectedValues: ["b"],
          },
          {
            args: { table: "docs_view", column: "doc", path: "$.views" },
            expectedValues: [1250, 890],
          },
          {
            args: { table: "kv_docs", column: "payload", path: "$.arr[1]" },
            expectedValues: [20],
          },
          {
            args: { table: "dot.test", column: "my.col", path: "$.dotted" },
            expectedValues: [1],
          },
          {
            args: {
              schema: "aux_mem",
              table: "aux_docs",
              column: "body",
              path: "$.source",
            },
            expectedValues: ["aux"],
          },
          {
            args: {
              table: "docs",
              column: "doc",
              conditions: [{ column: "id", operator: "=", value: 1 }],
              path: "$.big",
            },
            expectedValues: ["9007199254740993"],
          },
          {
            args: {
              table: "docs",
              column: "doc",
              conditions: "id = 1",
              path: "$.name",
            },
            expectedValues: ["Alice"],
          },
          {
            args: {
              table: "docs",
              column: "doc",
              conditions: "WHERE id >= 1",
              whereClause: "WHERE id <= 1",
              path: "$.name",
            },
            expectedValues: ["Alice"],
          },
        ]) {
          const res = parseToolResult(
            await pair.client.callTool({
              name: "sqlite_json_extract",
              arguments: testCase.args,
            }),
          );
          expect(res["success"]).toBe(true);
          expect(res["values"]).toEqual(testCase.expectedValues);
        }

        // Null/omitted path defaults to root $
        const defaultRootRes = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_extract",
            arguments: {
              table: "kv_docs",
              column: "payload",
            },
          }),
        );
        expect(defaultRootRes["success"]).toBe(true);
        expect(defaultRootRes["values"]).toEqual([{ ok: true, arr: [10, 20] }]);

        // 4. sqlite_json_extract MCP structured validation, domain errors & isCodeMode gating
        for (const badCall of [
          { args: {}, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", bogusParam: 1 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", limit: 0 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", limit: 10001 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", offset: -1 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", conditions: [] }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", whereClause: "   " }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", whereClause: "WHERE" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", conditions: "WHERE" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", conditions: "   " }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "   ", tableName: "docs", column: "doc" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", schema: "   ", db: "main", column: "doc" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "   ", col: "doc" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", limit: "5" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: ["docs"], column: "doc" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: '["docs"]', column: "doc", path: "$.name" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: "docs", column: "doc", path: '["$.name"]' }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs", column: "doc", path: "   ", jsonPath: "$.name" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs.doc", path: "$.name", limit: 1 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs.doc", column: "doc", path: "$.name" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: "main", column: "docs", path: "doc" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs", column: "main", path: "doc" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { schema: "docs", table: "main", column: "doc", path: "$.name" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: "docs.main", column: "doc", path: "$.name" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: ["aux_mem", "aux_docs"], column: "body", path: "$.source" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "no_such_tbl", column: "doc" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: "docs", column: "no_such_col" }, expectedCode: "COLUMN_NOT_FOUND" },
          { args: { table: "docs", column: "doc", path: "name" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs", column: "tags", path: "$[*]" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs", column: "tags", path: "$[-1]" }, expectedCode: "INVALID_JSON_PATH" },
          { args: { table: "docs", column: "tags", path: "$[#]" }, expectedCode: "INVALID_JSON_PATH" },
        ]) {
          const parsed = parseToolResult(
            await pair.client.callTool({
              name: "sqlite_json_extract",
              arguments: badCall.args,
            }),
          );
          expect(parsed["success"]).toBe(false);
          expect(parsed["code"]).toBe(badCall.expectedCode);
        }

        // 5. Direct handler dirty-container/proto/gating rejection + Code Mode parity
        const tools = adapter.getToolDefinitions();
        const validHandler = tools.find(
          (t) => t.name === "sqlite_json_valid",
        )?.handler;
        const extractHandler = tools.find(
          (t) => t.name === "sqlite_json_extract",
        )?.handler;
        expect(validHandler).toBeDefined();
        expect(extractHandler).toBeDefined();
        if (validHandler && extractHandler) {
          const ctx = {
            scopes: ["read", "write", "admin"],
            timestamp: new Date(),
            requestId: "valid-extract-mcp-test",
          };
          const dirtyValid = await validHandler(
            { json: "{}", [Symbol("evil")]: 1 },
            ctx,
          );
          expect(isRecord(dirtyValid) ? dirtyValid["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          const directBareValid = await validHandler(
            { type: "article", text: "Hello world!" },
            ctx,
          );
          expect(isRecord(directBareValid) ? directBareValid["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          const dirtyExtract = await extractHandler(
            { table: Object.assign(["docs"], { extra: 1 }), column: "doc" },
            ctx,
          );
          expect(isRecord(dirtyExtract) ? dirtyExtract["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          const directCondCol = await extractHandler(
            { table: "docs.doc", column: [{ column: "id", operator: "=", value: 1 }], path: "$.name" },
            ctx,
          );
          expect(isRecord(directCondCol) ? directCondCol["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          const codeModeCondCol = await extractHandler(
            { table: "docs.doc", column: [{ column: "id", operator: "=", value: 1 }], path: "$.name" },
            { ...ctx, isCodeMode: true },
          );
          expect(isRecord(codeModeCondCol) ? codeModeCondCol["values"] : undefined).toEqual([
            "Alice",
          ]);
          const codeModeSqlStr = await extractHandler(
            {
              table: "docs",
              column: "doc",
              path: "$.name",
              conditions: "WHERE id = 1",
            },
            { ...ctx, isCodeMode: true },
          );
          expect(
            isRecord(codeModeSqlStr) ? codeModeSqlStr["values"] : undefined,
          ).toEqual(["Alice"]);
          const expectDirectRejected = (res: unknown): void => {
            expect(isRecord(res)).toBe(true);
            if (!isRecord(res)) return;
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
            expect(res["category"]).toBe("validation");
            expect(res["recoverable"]).toBe(false);
            expect(String(res["error"])).not.toContain("received symbol");
          };
          const cyclicValid: Record<string, unknown> = { json: "{}" };
          cyclicValid["self"] = cyclicValid;
          const cyclicExtract: Record<string, unknown> = {
            table: "docs",
            column: "doc",
            whereClause: "id = 1",
          };
          cyclicExtract["self"] = cyclicExtract;
          const nonEnumCtor = Object.defineProperty(
            { json: "{}" },
            "constructor",
            { value: 1 },
          );
          const nonEnumProto = Object.defineProperty(
            { table: "docs", column: "doc" },
            "prototype",
            { value: 1 },
          );
          class CustomInput {
            table = "docs";
            column = "doc";
          }
          const badTopLevelInputs: unknown[] = [
            null,
            undefined,
            new Date(),
            new URL("https://example.com"),
            new Int32Array([1]),
            new WeakSet(),
            new CustomInput(),
            nonEnumCtor,
            nonEnumProto,
            cyclicValid,
            cyclicExtract,
          ];
          for (const badInput of badTopLevelInputs) {
            expectDirectRejected(await validHandler(badInput, ctx));
            expectDirectRejected(await extractHandler(badInput, ctx));
          }
          expectDirectRejected(
            await extractHandler(
              {
                table: "docs",
                column: "doc",
                whereClause: "WHERE",
              },
              ctx,
            ),
          );
        }

        const sqliteApi = createSqliteApi(tools);
        const cmValidNull: unknown = await sqliteApi.json.valid(null);
        expect(isRecord(cmValidNull) ? cmValidNull["valid"] : undefined).toBe(
          true,
        );
        const cmValidMulti: unknown = await sqliteApi.json.valid({
          type: "article",
          text: "Hello world!",
        });
        expect(isRecord(cmValidMulti) ? cmValidMulti["valid"] : undefined).toBe(
          true,
        );
        const cmCanonicalWins: unknown = await sqliteApi.json.valid({
          json: "invalid{",
          data: '{"ok":1}',
        });
        expect(isRecord(cmCanonicalWins) ? cmCanonicalWins["success"] : undefined).toBe(
          true,
        );
        expect(isRecord(cmCanonicalWins) ? cmCanonicalWins["valid"] : undefined).toBe(
          false,
        );
        const cmExtractDotted: unknown = await sqliteApi.json.extract(
          "docs.doc",
          { id: 1 },
        );
        expect(isRecord(cmExtractDotted) ? cmExtractDotted["values"] : undefined).toEqual([
          { name: "Alice", views: 1250, nested: { deep: "ok" }, big: "9007199254740993" },
        ]);
        const cmExtractSwapped: unknown = await sqliteApi.json.extract(
          "docs",
          "main",
          "doc",
          "$.name",
          { id: 1 },
        );
        expect(isRecord(cmExtractSwapped) ? cmExtractSwapped["values"] : undefined).toEqual([
          "Alice",
        ]);
        const cmExtractAttached: unknown = await sqliteApi.json.extract(
          "aux_mem",
          "aux_docs",
          "body",
          "$.source",
        );
        expect(isRecord(cmExtractAttached) ? cmExtractAttached["values"] : undefined).toEqual([
          "aux",
        ]);
        const cmExtractSqlCond: unknown = await sqliteApi.json.extract({
          table: "docs",
          column: "doc",
          path: "$.name",
          conditions: "id = 1",
        });
        expect(isRecord(cmExtractSqlCond) ? cmExtractSqlCond["values"] : undefined).toEqual([
          "Alice",
        ]);

        await adapter.executeScript("DETACH DATABASE aux_mem;");
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
