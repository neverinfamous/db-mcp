/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM parity, and Code Mode parity tests for `sqlite_json_type`
 * and `sqlite_json_array_length`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  JsonArrayLengthPostPreprocessSchema,
  JsonArrayLengthSchema,
  JsonArrayLengthValidationSchema,
  JsonTypePostPreprocessSchema,
  JsonTypeSchema,
  JsonTypeValidationSchema,
  preprocessJsonArrayLengthInput,
  preprocessJsonTypeInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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

function getJsonSchemaRecord(schema: z.ZodType): Record<string, unknown> {
  const converted: unknown = z.toJSONSchema(schema);
  if (!isRecord(converted)) {
    throw new Error("Expected z.toJSONSchema to return a record");
  }
  return converted;
}

function getPropertiesMap(
  jsonSchema: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const props = jsonSchema["properties"];
  if (!isRecord(props)) {
    throw new Error("Expected JSON schema properties object");
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [key, val] of Object.entries(props)) {
    if (isRecord(val)) {
      out[key] = val;
    }
  }
  return out;
}

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    filePath: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(adapter: SqliteAdapterType): Promise<{
  client: Client;
  server: McpServer;
  close: () => Promise<void>;
}> {
  const server = new McpServer({
    name: "json-part7-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({
    name: "json-part7-client",
    version: "1.0.0",
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    server,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

async function seedInspectFixtures(adapter: SqliteAdapterType): Promise<void> {
  await adapter.executeWriteQuery(`
    CREATE TABLE docs_tbl (
      id INTEGER PRIMARY KEY,
      category TEXT NOT NULL,
      doc TEXT,
      tags TEXT
    );
  `);

  await adapter.executeWriteQuery(`
    INSERT INTO docs_tbl (id, category, doc, tags) VALUES
      (1, 'alpha', '{"title":"One","views":10,"rating":4.5,"active":true,"archived":false,"note":null,"nested":{"level1":{"level2":"leaf"}},"arr":[1,2,3]}', '["a","b","c"]'),
      (2, 'alpha', '{"title":"Two","views":20,"rating":3.25,"active":false}', '[]'),
      (3, 'beta', '[100,200]', '["x"]'),
      (4, 'beta', '"plain-text"', NULL),
      (5, 'gamma', '42', '["y","z"]'),
      (6, 'gamma', NULL, NULL),
      (7, 'delta', '{bad-json', '{bad-tags');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE jsonb_docs (
      id INTEGER PRIMARY KEY,
      doc BLOB,
      tags BLOB
    );
  `);

  await adapter.executeWriteQuery(`
    INSERT INTO jsonb_docs (id, doc, tags) VALUES
      (1, jsonb('{"title":"B1","views":5,"rating":2.5,"flag":true}'), jsonb('["j1","j2","j3"]')),
      (2, jsonb('{"title":"B2","flag":false,"empty":null}'), jsonb('["j4"]')),
      (3, NULL, NULL);
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE kv_without_rowid (
      k TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO kv_without_rowid (k, payload) VALUES
      ('k1', '{"items":["u","v"],"meta":{"count":2}}'),
      ('k2', '{"items":[],"meta":{"count":0}}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE empty_docs (
      id INTEGER PRIMARY KEY,
      doc TEXT
    );
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE "dot.docs" (
      id INTEGER PRIMARY KEY,
      doc TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO "dot.docs" (id, doc) VALUES (1, '{"items":[10,20,30,40]}');
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW v_docs_alpha AS
    SELECT id, doc, tags FROM docs_tbl WHERE category = 'alpha';
  `);

  const attachTool = adapter
    .getToolDefinitions()
    .find((t) => t.name === "sqlite_attach_database");
  if (attachTool === undefined) {
    throw new Error("Expected sqlite_attach_database tool definition");
  }
  const attachRes = await attachTool.handler(
    { path: ":memory:", alias: "aux" },
    {
      timestamp: new Date(),
      requestId: "attach-aux",
      scopes: ["read", "write", "admin"],
    },
  );
  if (!isRecord(attachRes) || attachRes["success"] !== true) {
    throw new Error("Failed to attach aux database");
  }
  await adapter.executeWriteQuery(`
    CREATE TABLE aux.ext_docs (
      id INTEGER PRIMARY KEY,
      payload TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux.ext_docs (id, payload) VALUES
      (1, '{"arr":["aux1","aux2"],"ok":true}');
  `);
}

afterEach(() => {
  clearToolScopes();
});

const EXPECTED_INSPECT_PROPS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "collection",
  "collectionName",
  "collection_name",
  "schema",
  "database",
  "db",
  "alias",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "jsonColumn",
  "json_column",
  "dataColumn",
  "data_column",
  "path",
  "jsonPath",
  "json_path",
  "selectPath",
  "select_path",
  "selectPaths",
  "select_paths",
  "paths",
  "expr",
  "expression",
  "targetPath",
  "target_path",
  "objectPath",
  "object_path",
  "arrayPath",
  "array_path",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where",
  "where_clause",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
  "pageOffset",
  "page_offset",
] as const;

describe("Dual-Schema JSON Type & ArrayLength Contracts", () => {
  it("exposes top-level strict registration schemas with descriptions, zero defaults, zero nulls, and complete alias coverage", () => {
    const schemas = [
      {
        name: "JsonTypeSchema",
        schema: JsonTypeSchema,
        expectedPathDesc: "JSON path (defaults to $)",
      },
      {
        name: "JsonArrayLengthSchema",
        schema: JsonArrayLengthSchema,
        expectedPathDesc: "Path to array (defaults to $)",
      },
    ] as const;

    for (const entry of schemas) {
      const jsonSchema = getJsonSchemaRecord(entry.schema);
      expect(jsonSchema["type"], entry.name).toBe("object");
      expect(jsonSchema["additionalProperties"], entry.name).toBe(false);
      expect(jsonSchema["required"], entry.name).toBeUndefined();

      const props = getPropertiesMap(jsonSchema);
      for (const key of EXPECTED_INSPECT_PROPS) {
        const prop = props[key];
        expect(prop, `${entry.name} missing prop: ${key}`).toBeDefined();
        expect(
          prop?.["default"],
          `${entry.name}.${key} should have no default`,
        ).toBeUndefined();
        expect(
          typeof prop?.["description"],
          `${entry.name}.${key} should have description`,
        ).toBe("string");
        expect(
          String(prop?.["description"] ?? "").length,
          `${entry.name}.${key} description should be non-empty`,
        ).toBeGreaterThan(0);
        expect(prop?.["type"], `${entry.name}.${key} must not emit null union`).not.toEqual([
          "string",
          "null",
        ]);
      }

      expect(props["path"]?.["description"]).toBe(entry.expectedPathDesc);
      // Registration schema allows {} so handler ValidationSchema can return domain VALIDATION_ERROR
      expect(entry.schema.safeParse({}).success).toBe(true);
    }
  });

  it("validates, preprocesses, normalizes aliases, and rejects malformed or polluted inputs", () => {
    const suites = [
      {
        name: "JsonType",
        preprocess: preprocessJsonTypeInput,
        postSchema: JsonTypePostPreprocessSchema,
        validationSchema: JsonTypeValidationSchema,
      },
      {
        name: "JsonArrayLength",
        preprocess: preprocessJsonArrayLengthInput,
        postSchema: JsonArrayLengthPostPreprocessSchema,
        validationSchema: JsonArrayLengthValidationSchema,
      },
    ] as const;

    for (const suite of suites) {
      // Invalid shapes & polluted containers rejected
      const sym = Symbol("polluted");
      const dirtyArray = Object.assign(["docs_tbl", "doc"], { extra: 1 });
      const dirtySet = Object.assign(new Set(["docs_tbl", "doc"]), { extra: 1 });
      const dirtyMapCond = Object.assign(new Map([["id", 1]]), { extra: 1 });
      const symbolRecord = { table: "docs_tbl", column: "doc", [sym]: true };

      for (const badInput of [
        {},
        [],
        new Set(["docs_tbl", "doc"]),
        new Date(),
        "docs_tbl",
        42,
        null,
        dirtyArray,
        dirtySet,
        symbolRecord,
        { table: "", column: "doc" },
        { table: "   ", column: "doc" },
        { table: "docs_tbl", column: "" },
        { table: "docs_tbl", column: "   " },
        { table: "docs_tbl", column: "doc", conditions: [] },
        { table: "docs_tbl", column: "doc", conditions: dirtyMapCond },
        { table: "docs_tbl", column: "doc", conditions: new Map() },
        { table: "docs_tbl", column: "doc", whereClause: "" },
        { table: "docs_tbl", column: "doc", whereClause: "   " },
        { table: "docs_tbl", column: "doc", limit: 0 },
        { table: "docs_tbl", column: "doc", limit: 10001 },
        { table: "docs_tbl", column: "doc", limit: 2.5 },
        { table: "docs_tbl", column: "doc", offset: -1 },
        { table: "docs_tbl", column: "doc", offset: 1.5 },
        { table: "docs_tbl", column: "doc", unknownKey: "x" },
      ]) {
        const res = suite.validationSchema.safeParse(badInput);
        expect(
          res.success,
          `${suite.name} should reject ${String(badInput)}`,
        ).toBe(false);
      }

      // Valid aliases, schema folding, null optionals, and integer coercion
      const parsedAliases = suite.validationSchema.parse({
        schema: "main",
        tbl: "docs_tbl",
        col: "doc",
        jsonPath: "  $.title  ",
        condition: { column: "id", operator: "=", value: 1 },
        maxResults: "15",
        skip: "2",
      });
      expect(parsedAliases).toEqual({
        table: "main.docs_tbl",
        column: "doc",
        path: "$.title",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        limit: 15,
        offset: 2,
      });

      // Null optional scalars become undefined; blank path stays blank for domain path validator
      const parsedNulls = suite.validationSchema.parse({
        tableName: "docs_tbl",
        dataColumn: "doc",
        path: null,
        whereClause: null,
        limit: null,
        offset: null,
      });
      expect(parsedNulls).toEqual({
        table: "docs_tbl",
        column: "doc",
        limit: 100,
        offset: 0,
      });

      const preBlankPath = suite.preprocess({
        table: "docs_tbl",
        column: "doc",
        path: "   ",
      });
      const parsedBlankPath = suite.postSchema.parse(preBlankPath);
      expect(parsedBlankPath.path).toBe("   ");

      // Direct MCP (isCodeMode = false) preserves literal schema/table and rejects 2-tuples;
      // Code Mode (isCodeMode = true) swaps main/temp and unpacks [schema, table] 2-tuples.
      expect(
        suite.preprocess({
          schema: "docs_tbl",
          table: "main",
          column: "doc",
        }),
      ).toEqual({
        table: "docs_tbl.main",
        column: "doc",
      });
      expect(
        suite.preprocess(
          {
            schema: "docs_tbl",
            table: "main",
            column: "doc",
          },
          true,
        ),
      ).toEqual({
        table: "main.docs_tbl",
        column: "doc",
      });
      expect(
        typeof suite.preprocess({
          table: ["aux", "ext_docs"],
          column: "payload",
        }),
      ).toBe("symbol");
      expect(
        suite.preprocess(
          {
            table: ["aux", "ext_docs"],
            column: "payload",
          },
          true,
        ),
      ).toEqual({
        table: "aux.ext_docs",
        column: "payload",
      });
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "MCP InMemoryTransport & Code Mode Parity (%s backend)",
  (backend) => {
    it("round-trips tools/list, happy paths, edge cases, aliases, container guards, domain errors, and Code Mode", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedInspectFixtures(adapter);
      const pair = await createMcpPair(adapter);

      try {
        // 1. tools/list JSON Schema audit
        const listed = await pair.client.listTools();
        const typeToolMeta = listed.tools.find(
          (t) => t.name === "sqlite_json_type",
        );
        const lenToolMeta = listed.tools.find(
          (t) => t.name === "sqlite_json_array_length",
        );
        expect(typeToolMeta).toBeDefined();
        expect(lenToolMeta).toBeDefined();

        for (const toolMeta of [typeToolMeta, lenToolMeta]) {
          const schema = toolMeta?.inputSchema;
          expect(schema?.type).toBe("object");
          expect(schema?.additionalProperties).toBe(false);
          expect(schema?.required).toBeUndefined();
          const props = schema?.properties;
          expect(isRecord(props)).toBe(true);
          if (isRecord(props)) {
            const limitProp = props["limit"];
            const offsetProp = props["offset"];
            expect(
              isRecord(limitProp) && typeof limitProp["description"] === "string",
            ).toBe(true);
            expect(isRecord(limitProp) ? limitProp["default"] : undefined).toBeUndefined();
            expect(
              isRecord(offsetProp) && typeof offsetProp["description"] === "string",
            ).toBe(true);
            expect(isRecord(offsetProp) ? offsetProp["default"] : undefined).toBeUndefined();
          }
        }

        // 2. Empty {} returns structured VALIDATION_ERROR (not raw MCP error)
        const emptyTypeRes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {},
          }),
        );
        expect(emptyTypeRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });

        const emptyLenRes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {},
          }),
        );
        expect(emptyLenRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });

        // Unknown top-level key rejected at MCP schema boundary (.strict())
        const unknownKeyRes = await pair.client.callTool({
          name: "sqlite_json_type",
          arguments: {
            table: "docs_tbl",
            column: "doc",
            bogusField: true,
          },
        });
        expect(unknownKeyRes.isError).toBe(true);
        expect(extractToolPayload(unknownKeyRes)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        // 3. sqlite_json_type happy paths & SQLite JSON type coverage
        const rootTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: { table: "docs_tbl", column: "doc" },
          }),
        );
        expect(rootTypes).toMatchObject({
          success: true,
          rowCount: 7,
          types: ["object", "object", "array", "text", "integer", null, "invalid"],
        });

        const realType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.rating",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(realType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["real"],
        });

        const boolTrueType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.active",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(boolTrueType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["true"],
        });

        const boolFalseType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.archived",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(boolFalseType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["false"],
        });

        const jsonNullType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.note",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(jsonNullType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["null"],
        });

        const nestedLeafType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.nested.level1.level2",
              limit: 2,
              offset: 0,
              whereClause: "id = 1",
            },
          }),
        );
        expect(nestedLeafType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["text"],
        });

        // Null path/whereClause + aliases + pagination
        const aliasedType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              tableName: "docs_tbl",
              col: "doc",
              jsonPath: null,
              where: null,
              maxResults: 2,
              skip: 1,
            },
          }),
        );
        expect(aliasedType).toMatchObject({
          success: true,
          rowCount: 2,
          types: ["object", "array"],
        });

        // JSONB BLOB column, WITHOUT ROWID, View, Empty table, Dotted identifiers, Attached DB
        const jsonbTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: { table: "jsonb_docs", column: "doc", path: "$.flag" },
          }),
        );
        expect(jsonbTypes).toMatchObject({
          success: true,
          rowCount: 3,
          types: ["true", "false", null],
        });

        const withoutRowidTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "kv_without_rowid",
              column: "payload",
              path: "$.meta.count",
            },
          }),
        );
        expect(withoutRowidTypes).toMatchObject({
          success: true,
          rowCount: 2,
          types: ["integer", "integer"],
        });

        const viewTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "v_docs_alpha",
              column: "doc",
              path: "$.title",
            },
          }),
        );
        expect(viewTypes).toMatchObject({
          success: true,
          rowCount: 2,
          types: ["text", "text"],
        });

        const emptyTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: { table: "empty_docs", column: "doc" },
          }),
        );
        expect(emptyTypes).toMatchObject({
          success: true,
          rowCount: 0,
          types: [],
        });

        // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
        for (const directGuard of [
          {
            name: "sqlite_json_type" as const,
            args: { table: "docs_tbl.doc" },
            expectedCode: "VALIDATION_ERROR",
          },
          {
            name: "sqlite_json_type" as const,
            args: { table: "docs_tbl.doc", column: "doc" },
            expectedCode: "TABLE_NOT_FOUND",
          },
          {
            name: "sqlite_json_type" as const,
            args: { schema: "docs_tbl", table: "main", column: "doc" },
            expectedCode: "TABLE_NOT_FOUND",
          },
          {
            name: "sqlite_json_type" as const,
            args: { table: "docs_tbl.main", column: "doc" },
            expectedCode: "TABLE_NOT_FOUND",
          },
          {
            name: "sqlite_json_type" as const,
            args: { table: "aux", column: "ext_docs", path: "payload" },
            expectedCode: "INVALID_JSON_PATH",
          },
          {
            name: "sqlite_json_type" as const,
            args: { table: ["aux", "ext_docs"], column: "payload" },
            expectedCode: "VALIDATION_ERROR",
          },
          {
            name: "sqlite_json_array_length" as const,
            args: { table: "docs_tbl.tags" },
            expectedCode: "VALIDATION_ERROR",
          },
          {
            name: "sqlite_json_array_length" as const,
            args: { schema: "docs_tbl", table: "main", column: "tags" },
            expectedCode: "TABLE_NOT_FOUND",
          },
          {
            name: "sqlite_json_array_length" as const,
            args: { table: "docs_tbl.main", column: "tags" },
            expectedCode: "TABLE_NOT_FOUND",
          },
          {
            name: "sqlite_json_array_length" as const,
            args: { table: "aux", column: "ext_docs", path: "payload" },
            expectedCode: "INVALID_JSON_PATH",
          },
        ]) {
          const guardRes = extractToolPayload(
            await pair.client.callTool({
              name: directGuard.name,
              arguments: directGuard.args,
            }),
          );
          expect(guardRes, JSON.stringify(directGuard)).toMatchObject({
            success: false,
            code: directGuard.expectedCode,
          });
        }

        // Attached DB explicit schema works in direct MCP
        const attachedDirectType = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: { schema: "aux", table: "ext_docs", column: "payload" },
          }),
        );
        expect(attachedDirectType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["object"],
        });

        const attachedDirectLen = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {
              schema: "aux",
              table: "ext_docs",
              column: "payload",
              path: "$.arr",
            },
          }),
        );
        expect(attachedDirectLen).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [2],
        });

        // Dotted table.column shorthand with clean Map conditions is gated behind isCodeMode: true
        const directTools = adapter.getToolDefinitions();
        const directType = directTools.find(
          (t) => t.name === "sqlite_json_type",
        );
        const directLen = directTools.find(
          (t) => t.name === "sqlite_json_array_length",
        );
        const directCtx: RequestContext = {
          timestamp: new Date(),
          requestId: "test-map-cond",
        };
        if (directType && directLen) {
          const directDottedTypeErr = await directType.handler(
            {
              table: "docs_tbl.doc",
              column: "$.arr",
              conditions: new Map([["id", 1]]),
            },
            directCtx,
          );
          expect(directDottedTypeErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const mapCondType = await directType.handler(
            {
              table: "docs_tbl.doc",
              column: "$.arr",
              conditions: new Map([["id", 1]]),
            },
            { ...directCtx, isCodeMode: true },
          );
          expect(mapCondType).toMatchObject({
            success: true,
            rowCount: 1,
            types: ["array"],
          });

          const directDottedLenErr = await directLen.handler(
            {
              table: "docs_tbl.doc",
              column: "$.arr",
              conditions: new Map([["id", 1]]),
            },
            directCtx,
          );
          expect(directDottedLenErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const mapCondLen = await directLen.handler(
            {
              table: "docs_tbl.doc",
              column: "$.arr",
              conditions: new Map([["id", 1]]),
            },
            { ...directCtx, isCodeMode: true },
          );
          expect(mapCondLen).toMatchObject({
            success: true,
            rowCount: 1,
            lengths: [3],
          });
        }

        // 4. sqlite_json_array_length happy paths & edge cases
        const lengthsRes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: { table: "docs_tbl", column: "tags" },
          }),
        );
        expect(lengthsRes).toMatchObject({
          success: true,
          rowCount: 7,
          lengths: [3, 0, 1, null, 2, null, null],
        });

        const nonArrayLengths = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.title",
              conditions: [{ column: "id", operator: "IN", value: [1, 2] }],
            },
          }),
        );
        expect(nonArrayLengths).toMatchObject({
          success: true,
          rowCount: 2,
          lengths: [0, 0],
        });

        const dotTableLength = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {
              table: "dot.docs",
              column: "doc",
              path: "$.items",
            },
          }),
        );
        expect(dotTableLength).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [4],
        });

        const withoutRowidLength = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {
              tbl: "kv_without_rowid",
              field: "payload",
              arrayPath: "$.items",
              topK: 1,
              pageOffset: 1,
            },
          }),
        );
        expect(withoutRowidLength).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [0],
        });

        const pastEndLength = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: {
              table: "jsonb_docs",
              column: "tags",
              offset: 100,
            },
          }),
        );
        expect(pastEndLength).toMatchObject({
          success: true,
          rowCount: 0,
          lengths: [],
        });

        // 5. Negative domain errors
        for (const badPath of ["", "   ", "title", "$.tags[*]", "$.tags[-1]"]) {
          const badTypePath = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_type",
              arguments: {
                table: "docs_tbl",
                column: "doc",
                path: badPath,
              },
            }),
          );
          expect(badTypePath, `type path ${badPath}`).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });
        }

        for (const badPath of ["", "title", "$.tags[*]", "$.tags[#]"]) {
          const badLenPath = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_array_length",
              arguments: {
                table: "docs_tbl",
                column: "tags",
                path: badPath,
              },
            }),
          );
          expect(badLenPath, `len path ${badPath}`).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });
        }

        const missingTableRes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: { table: "nonexistent_tbl_xyz", column: "doc" },
          }),
        );
        expect(missingTableRes).toMatchObject({
          success: false,
          code: "TABLE_NOT_FOUND",
        });

        const missingColumnRes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_length",
            arguments: { table: "docs_tbl", column: "nonexistent_col_xyz" },
          }),
        );
        expect(missingColumnRes).toMatchObject({
          success: false,
          code: "COLUMN_NOT_FOUND",
        });

        const withoutRowidBadCond = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_type",
            arguments: {
              table: "kv_without_rowid",
              column: "payload",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
          }),
        );
        expect(withoutRowidBadCond).toMatchObject({
          success: false,
          code: "COLUMN_NOT_FOUND",
        });

        // 6. Direct handler tuple / container safety
        const tools = adapter.getToolDefinitions();
        const typeTool = tools.find((t) => t.name === "sqlite_json_type");
        const lenTool = tools.find((t) => t.name === "sqlite_json_array_length");
        expect(typeTool).toBeDefined();
        expect(lenTool).toBeDefined();

        const ctx: RequestContext = {
          timestamp: new Date(),
          requestId: "test-inspect-direct",
        };
        if (typeTool && lenTool) {
          const directTupleErr = await typeTool.handler(
            ["docs_tbl", "doc", "$.views"],
            ctx,
          );
          expect(directTupleErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const tupleRes = await typeTool.handler(
            ["docs_tbl", "doc", "$.views"],
            { ...ctx, isCodeMode: true },
          );
          expect(tupleRes).toMatchObject({
            success: true,
            rowCount: 7,
            types: ["integer", "integer", null, null, null, null, "invalid"],
          });

          const directSetErr = await lenTool.handler(
            { table: new Set(["docs_tbl", "tags", "$"]) },
            ctx,
          );
          expect(directSetErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const setRes = await lenTool.handler(
            { table: new Set(["docs_tbl", "tags", "$"]) },
            { ...ctx, isCodeMode: true },
          );
          expect(setRes).toMatchObject({
            success: true,
            rowCount: 7,
            lengths: [3, 0, 1, null, 2, null, null],
          });

          const singleListRes = await typeTool.handler(
            { table: ["docs_tbl"], column: "doc", path: "$.title" },
            ctx,
          );
          expect(singleListRes).toMatchObject({
            success: true,
            rowCount: 7,
          });

          const pollutedArrayRes = await typeTool.handler(
            Object.assign(["docs_tbl", "doc"], { extra: 1 }),
            { ...ctx, isCodeMode: true },
          );
          expect(pollutedArrayRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const pollutedSetRes = await lenTool.handler(
            {
              table: Object.assign(new Set(["docs_tbl", "tags", "$"]), {
                extra: 1,
              }),
            },
            { ...ctx, isCodeMode: true },
          );
          expect(pollutedSetRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 7. Code Mode parity
        const api = createSqliteApi(tools);
        const cmType = await api.json.type("docs_tbl", "doc", "$.views", undefined, 2, 0);
        expect(cmType).toMatchObject({
          success: true,
          rowCount: 2,
          types: ["integer", "integer"],
        });

        const cmDottedType = await api.json.type("docs_tbl.doc", "$.arr", { id: 1 });
        expect(cmDottedType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["array"],
        });

        const cmSwappedType = await api.json.type(
          "docs_tbl",
          "main",
          "doc",
          "$.title",
          { id: 1 },
        );
        expect(cmSwappedType).toMatchObject({
          success: true,
          rowCount: 1,
          types: ["text"],
        });

        const cmAuxLen = await api.json.arrayLength(
          "aux",
          "ext_docs",
          "payload",
          "$.arr",
        );
        expect(cmAuxLen).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [2],
        });

        const cmDottedLen = await api.json.arrayLength("docs_tbl.tags", { id: 1 });
        expect(cmDottedLen).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [3],
        });

        const cmSwappedLen = await api.json.arrayLength(
          "docs_tbl",
          "main",
          "tags",
          "$",
          { id: 1 },
        );
        expect(cmSwappedLen).toMatchObject({
          success: true,
          rowCount: 1,
          lengths: [3],
        });

        const cmEmpty = await api.json.type({});
        expect(cmEmpty).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
