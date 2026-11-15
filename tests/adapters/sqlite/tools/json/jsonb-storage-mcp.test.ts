/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_jsonb_convert` and
 * `sqlite_json_storage_info` across both Native and WASM SQLite adapters.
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
  JSONB_COLUMN_ALIASES,
  JSONB_CONDITIONS_ALIASES,
  JSONB_CONVERT_ALIAS_GROUPS,
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  JSON_STORAGE_INFO_ALIAS_GROUPS,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  JsonStorageInfoPostPreprocessSchema,
  JsonStorageInfoSchema,
  JsonStorageInfoValidationSchema,
  JsonbConvertPostPreprocessSchema,
  JsonbConvertSchema,
  JsonbConvertValidationSchema,
  preprocessJsonStorageInfoInput,
  preprocessJsonbConvertInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content in MCP tool response");
  }
  const first: unknown = result["content"][0];
  if (
    !isRecord(first) ||
    first["type"] !== "text" ||
    typeof first["text"] !== "string"
  ) {
    throw new Error("Missing text content in MCP tool response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response text");
  }
  return parsed;
}

function collectSchemaKeys(node: unknown, targetKey: string): unknown[] {
  const hits: unknown[] = [];
  if (Array.isArray(node)) {
    for (const item of node) {
      hits.push(...collectSchemaKeys(item, targetKey));
    }
    return hits;
  }
  if (!isRecord(node)) {
    return hits;
  }
  for (const [key, val] of Object.entries(node)) {
    if (key === targetKey) {
      hits.push(val);
    }
    hits.push(...collectSchemaKeys(val, targetKey));
  }
  return hits;
}

function hasNullTypeNode(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => hasNullTypeNode(item));
  }
  if (!isRecord(node)) {
    return false;
  }
  if (node["type"] === "null") {
    return true;
  }
  if (Array.isArray(node["type"]) && node["type"].includes("null")) {
    return true;
  }
  return Object.values(node).some((val) => hasNullTypeNode(val));
}

function assertAllPropertiesDescribed(
  props: unknown,
  pointer = "properties",
): void {
  expect(isRecord(props), `${pointer} must be a record`).toBe(true);
  if (!isRecord(props)) return;
  for (const [propName, propDef] of Object.entries(props)) {
    expect(isRecord(propDef), `${pointer}.${propName} must be a record`).toBe(
      true,
    );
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

async function createBackendAdapter(backend: "native" | "wasm"): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-jsonb-storage-native-"),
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

async function createMcpPair(adapter: SqliteAdapter | NativeSqliteAdapter): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-jsonb-storage-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "jsonb-storage-test-client",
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

describe("Dual-Schema JSON Schema & Alias Contracts", () => {
  it("exposes strict JsonbConvertSchema with all aliases, descriptions, zero defaults, and zero null types", () => {
    for (const jsonSchema of [
      z.toJSONSchema(JsonbConvertSchema),
      z.toJSONSchema(JsonbConvertSchema, { io: "input" }),
    ]) {
      expect(jsonSchema["additionalProperties"]).toBe(false);
      expect(jsonSchema["required"]).toBeUndefined();
      expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
      expect(hasNullTypeNode(jsonSchema)).toBe(false);
      assertAllPropertiesDescribed(jsonSchema["properties"]);

      const props = jsonSchema["properties"];
      expect(isRecord(props)).toBe(true);
      if (isRecord(props)) {
        const expectedVersionSchema = props["expectedVersion"];
        expect(isRecord(expectedVersionSchema)).toBe(true);
        if (isRecord(expectedVersionSchema)) {
          expect(expectedVersionSchema["type"]).toBe("number");
        }
        for (const alias of [
          ...JSONB_TABLE_ALIASES,
          ...JSONB_SCHEMA_ALIASES,
          ...JSONB_COLUMN_ALIASES,
          ...JSONB_CONDITIONS_ALIASES,
          ...JSONB_WHERE_ALIASES,
          ...JSONB_CONVERT_VERSION_ALIASES,
        ]) {
          expect(Object.hasOwn(props, alias)).toBe(true);
        }
      }
    }

    expect(JsonbConvertSchema.safeParse({}).success).toBe(true);
    expect(
      JsonbConvertSchema.safeParse({
        table: "docs",
        column: "doc",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
    expect(JSONB_CONVERT_ALIAS_GROUPS.length).toBe(6);
  });

  it("exposes strict JsonStorageInfoSchema with all aliases, descriptions, zero defaults, and zero null types", () => {
    for (const jsonSchema of [
      z.toJSONSchema(JsonStorageInfoSchema),
      z.toJSONSchema(JsonStorageInfoSchema, { io: "input" }),
    ]) {
      expect(jsonSchema["additionalProperties"]).toBe(false);
      expect(jsonSchema["required"]).toBeUndefined();
      expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
      expect(hasNullTypeNode(jsonSchema)).toBe(false);
      assertAllPropertiesDescribed(jsonSchema["properties"]);

      const props = jsonSchema["properties"];
      expect(isRecord(props)).toBe(true);
      if (isRecord(props)) {
        const sampleSizeSchema = props["sampleSize"];
        expect(isRecord(sampleSizeSchema)).toBe(true);
        if (isRecord(sampleSizeSchema)) {
          expect(sampleSizeSchema["type"]).toBe("number");
        }
        for (const alias of [
          ...JSONB_TABLE_ALIASES,
          ...JSONB_SCHEMA_ALIASES,
          ...JSONB_COLUMN_ALIASES,
          ...JSON_STORAGE_SAMPLE_SIZE_ALIASES,
          ...JSONB_CONDITIONS_ALIASES,
          ...JSONB_WHERE_ALIASES,
        ]) {
          expect(Object.hasOwn(props, alias)).toBe(true);
        }
      }
    }

    expect(JsonStorageInfoSchema.safeParse({}).success).toBe(true);
    expect(
      JsonStorageInfoSchema.safeParse({
        table: "docs",
        column: "doc",
        unknownFlag: true,
      }).success,
    ).toBe(false);
    expect(JSON_STORAGE_INFO_ALIAS_GROUPS.length).toBe(6);
  });
});

describe("JsonbConvert & JsonStorageInfo Preprocessors and Validation Guards", () => {
  it("rejects non-plain objects, dirty containers, Symbols, and own __proto__ without prototype pollution", () => {
    class CustomBox {
      table = "docs";
      column = "doc";
    }
    const dirtyArray = ["jsonbConvert", "docs", "doc"];
    Object.defineProperty(dirtyArray, "extra", { value: 1, enumerable: true });

    const dirtySet = new Set(["docs"]);
    Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });

    const dirtyMap = new Map<string, unknown>([
      ["table", "docs"],
      ["column", "doc"],
    ]);
    Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });

    const symObj: Record<string | symbol, unknown> = {
      table: "docs",
      column: "doc",
    };
    symObj[Symbol("k")] = "x";

    const protoPayload = JSON.parse(
      '{"table":"docs","column":"doc","__proto__":{"polluted":true}}',
    ) as unknown;

    const nestedProtoCond = JSON.parse(
      '{"table":"docs","column":"doc","conditions":{"__proto__":{"bad":1}}}',
    ) as unknown;

    for (const bad of [
      null,
      undefined,
      "docs",
      42,
      [],
      [new Date()],
      new Date(),
      new CustomBox(),
      new Set(["docs", "doc"]),
      dirtyArray,
      dirtyMap,
      { table: dirtySet, column: "doc" },
      { table: new Map([[{}, "val"]]), column: "doc" },
      symObj,
      protoPayload,
      nestedProtoCond,
    ]) {
      expect(preprocessJsonbConvertInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(preprocessJsonStorageInfoInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(JsonbConvertValidationSchema.safeParse(bad).success).toBe(false);
      expect(JsonStorageInfoValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("handles tuples, Maps, single-element containers, schema+table, null aliases, polymorphism, and strict coercion idempotently", () => {
    // Clean positional tuple + Set + schema swap + Map conditions + string version
    const tupleConvert = preprocessJsonbConvertInput([
      ["docs", "main"],
      new Set(["doc"]),
      new Map<string, unknown>([["id", 1]]),
      "3",
    ]);
    const parsedTupleConvert = JsonbConvertValidationSchema.parse(tupleConvert);
    expect(parsedTupleConvert).toEqual({
      table: "main.docs",
      column: "doc",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 3,
    });

    // Idempotent second pass
    expect(
      JsonbConvertPostPreprocessSchema.parse(
        preprocessJsonbConvertInput(tupleConvert),
      ),
    ).toEqual(parsedTupleConvert);

    // Null canonical precedence + snake_case aliases + where object polymorphism
    const aliasedStorage = JsonStorageInfoValidationSchema.parse({
      table: null,
      collection_name: '["docs"]',
      column: null,
      json_column: "doc",
      sampleSize: null,
      max_rows: "25",
      where: { status: "active" },
    });
    expect(aliasedStorage).toEqual({
      table: "docs",
      column: "doc",
      sampleSize: 25,
      conditions: [{ column: "status", operator: "=", value: "active" }],
    });

    // Clean Map with condition SQL string polymorphism
    const mapStorage = JsonStorageInfoValidationSchema.parse(
      new Map<string, unknown>([
        ["database", "main"],
        ["tbl", "docs"],
        ["col", "doc"],
        ["conditions", "id > 0"],
      ]),
    );
    expect(mapStorage).toEqual({
      table: "main.docs",
      column: "doc",
      sampleSize: 100,
      whereClause: "id > 0",
    });

    // Strict rejection on blank strings, floats, hex, out-of-range, objects/booleans
    for (const badVersion of [
      "",
      "   ",
      "0x10",
      "1.5",
      0,
      -1,
      Number.MAX_SAFE_INTEGER,
      Infinity,
      true,
      {},
      [],
    ]) {
      expect(
        JsonbConvertValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          expectedVersion: badVersion,
        }).success,
      ).toBe(false);
    }

    for (const badSample of [
      "",
      "   ",
      "0x10",
      "1.5",
      0,
      10001,
      -2,
      Infinity,
      false,
      {},
      [],
    ]) {
      expect(
        JsonStorageInfoValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          sampleSize: badSample,
        }).success,
      ).toBe(false);
    }

    for (const badWhere of ["", "   "]) {
      expect(
        JsonbConvertValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          whereClause: badWhere,
        }).success,
      ).toBe(false);
      expect(
        JsonStorageInfoValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          whereClause: badWhere,
        }).success,
      ).toBe(false);
    }

    expect(
      JsonbConvertValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        conditions: [],
      }).success,
    ).toBe(false);
    expect(
      JsonStorageInfoValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        conditions: [],
      }).success,
    ).toBe(false);

    // Explicit preprocessor idempotency across representative shapes
    for (const sample of [
      {},
      { tableName: "docs", col: "doc", version: "2", filter: { id: 1 } },
      { database: "main", table: "docs", json_column: "doc", where: "id = 1" },
      ["docs", "doc"],
      new Map<string, unknown>([
        ["collection", "docs"],
        ["dataColumn", "doc"],
      ]),
      INVALID_JSON_CORE_INPUT,
    ]) {
      const onceConv = preprocessJsonbConvertInput(sample);
      expect(preprocessJsonbConvertInput(onceConv)).toEqual(onceConv);
      const onceInfo = preprocessJsonStorageInfoInput(sample);
      expect(preprocessJsonStorageInfoInput(onceInfo)).toEqual(onceInfo);
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    it("serves clean MCP schemas, handles aliases/dotted/attached/OCC flows, and returns structured domain errors", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. Live tools/list inspection
        const listed = await pair.client.listTools();
        const convertToolMeta = listed.tools.find(
          (t) => t.name === "sqlite_jsonb_convert",
        );
        const storageToolMeta = listed.tools.find(
          (t) => t.name === "sqlite_json_storage_info",
        );
        expect(convertToolMeta?.inputSchema.additionalProperties).toBe(false);
        expect(storageToolMeta?.inputSchema.additionalProperties).toBe(false);
        expect(
          collectSchemaKeys(convertToolMeta?.inputSchema, "default"),
        ).toEqual([]);
        expect(
          collectSchemaKeys(storageToolMeta?.inputSchema, "default"),
        ).toEqual([]);
        expect(hasNullTypeNode(convertToolMeta?.inputSchema)).toBe(false);
        expect(hasNullTypeNode(storageToolMeta?.inputSchema)).toBe(false);
        assertAllPropertiesDescribed(convertToolMeta?.inputSchema.properties);
        assertAllPropertiesDescribed(storageToolMeta?.inputSchema.properties);

        // 2. Seed fixtures
        await adapter.executeWriteQuery(
          "CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO docs (id, doc) VALUES
            (1, '{"name":"Alice","role":"admin"}'),
            (2, '{"name":"Bob","role":"user"}'),
            (3, NULL),
            (4, 'not-valid-json')`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE versioned_docs (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER DEFAULT 1)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO versioned_docs (id, doc, _version) VALUES
            (1, '{"k":1}', 1),
            (2, '{"k":2}', 1)`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE no_rowid_docs (k TEXT PRIMARY KEY, data TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO no_rowid_docs (k, data) VALUES ('r1', '{"ok":true}')`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE \"dot.test\" (id INTEGER PRIMARY KEY, \"my.col\" TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO "dot.test" (id, "my.col") VALUES (1, '{"dotted":true}')`,
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_docs AS SELECT id, doc FROM docs",
        );

        const attachTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_attach_database");
        expect(attachTool).toBeDefined();
        if (attachTool) {
          const attachRes = await attachTool.handler(
            { path: ":memory:", alias: "auxdb" },
            {
              timestamp: new Date(),
              requestId: "attach-aux-p11",
              scopes: ["read", "write", "admin"],
            },
          );
          expect(attachRes).toMatchObject({ success: true });
          await adapter.executeWriteQuery(
            "CREATE TABLE auxdb.aux_docs (id INTEGER PRIMARY KEY, doc TEXT)",
          );
          await adapter.executeWriteQuery(
            `INSERT INTO auxdb.aux_docs (id, doc) VALUES (1, '{"env":"stage"}')`,
          );
        }

        const api = createSqliteApi(adapter.getToolDefinitions());
        const jsonApi = api.json as Record<
          string,
          (...args: unknown[]) => Promise<unknown>
        >;

        // 3. sqlite_json_storage_info MCP wire tests
        const fullInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { table: "docs", column: "doc" },
          }),
        );
        expect(fullInfo).toMatchObject({
          success: true,
          formats: { text: 2, jsonb: 0, null: 1, invalid: 1 },
          sampleSize: 4,
        });

        const limitedInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: {
              collection_name: "docs",
              data_column: "doc",
              max_rows: 2,
              where: { id: 1 },
            },
          }),
        );
        expect(limitedInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 0, null: 0, invalid: 0 },
          sampleSize: 1,
        });

        const dottedInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { table: "dot.test", column: "my.col" },
          }),
        );
        expect(dottedInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 0, null: 0, invalid: 0 },
          sampleSize: 1,
        });

        const inferredNullTblInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { schema: "main", column: "docs.doc", sample: 1 },
          }),
        );
        expect(inferredNullTblInfo).toMatchObject({
          success: true,
          sampleSize: 1,
        });

        const auxInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: {
              database: "auxdb",
              table: "aux_docs",
              column: "doc",
            },
          }),
        );
        expect(auxInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 0, null: 0, invalid: 0 },
          sampleSize: 1,
        });

        const emptyFilterInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: {
              table: "docs",
              column: "doc",
              whereClause: "id = 9999",
            },
          }),
        );
        expect(emptyFilterInfo).toMatchObject({
          success: true,
          formats: { text: 0, jsonb: 0, null: 0, invalid: 0 },
          sampleSize: 0,
        });

        // 4. sqlite_jsonb_convert MCP wire tests
        const partialConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: {
              tableName: "docs",
              columnName: "doc",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(partialConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        // Verify storage-info reflects 1 jsonb + 1 text row now
        const mixedInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { table: "docs", column: "doc" },
          }),
        );
        expect(mixedInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 1, null: 1, invalid: 1 },
          sampleSize: 4,
        });

        // Idempotent re-convert of already JSONB row -> 0 rowsAffected
        const idemConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: {
              table: "docs",
              column: "doc",
              conditions: "id = 1",
            },
          }),
        );
        expect(idemConvert).toMatchObject({
          success: true,
          rowsAffected: 0,
        });

        // OCC expectedVersion happy path & conflict
        const occOk = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: {
              table: "versioned_docs",
              column: "doc",
              conditions: { id: 1 },
              expected_version: 1,
            },
          }),
        );
        expect(occOk).toMatchObject({ success: true, rowsAffected: 1 });

        const occConflict = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: {
              table: "versioned_docs",
              column: "doc",
              conditions: { id: 1 },
              version: 1,
            },
          }),
        );
        expect(occConflict).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        // Dotted and attached conversions
        const dottedConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: { table: "dot.test", column: "my.col" },
          }),
        );
        expect(dottedConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const auxConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: {
              schema: "auxdb",
              table: "aux_docs",
              column: "doc",
            },
          }),
        );
        expect(auxConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        // 5. Code Mode parity checks
        const cmStorage = (await jsonApi["storage"]?.(
          "auxdb",
          "aux_docs",
          "doc",
          5,
        )) as Record<string, unknown>;
        expect(cmStorage).toMatchObject({
          success: true,
          formats: { text: 0, jsonb: 1, null: 0, invalid: 0 },
          sampleSize: 1,
        });

        const cmConvert = (await jsonApi["convert"]?.(
          "versioned_docs",
          "doc",
          { id: 2 },
          1,
        )) as Record<string, unknown>;
        expect(cmConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        // 6. Structured errors over MCP wire (no raw -32602 leaks for domain/empty/out-of-range args)
        for (const badStorageArgs of [
          {},
          { table: "   ", column: "doc" },
          { table: "docs", column: "doc", sampleSize: 0 },
          { table: "docs", column: "doc", sampleSize: 10001 },
          { table: "docs", column: "doc", conditions: [] },
          { table: "docs", column: "doc", whereClause: "   " },
          { table: "missing_tbl", column: "doc" },
          { table: "docs", column: "missing_col" },
          {
            table: "no_rowid_docs",
            column: "data",
            conditions: { rowid: 1 },
          },
          { table: "docs", column: "doc", whereClause: "bad == sql )" },
        ]) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_json_storage_info",
              arguments: badStorageArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(typeof res["code"]).toBe("string");
        }

        for (const badConvertArgs of [
          {},
          { table: "   ", column: "doc" },
          { table: "docs", column: "doc", expectedVersion: 0 },
          { table: "docs", column: "doc", conditions: [] },
          { table: "docs", column: "doc", whereClause: "   " },
          { table: "missing_tbl", column: "doc" },
          { table: "docs", column: "missing_col" },
          { table: "v_docs", column: "doc" },
          { table: "sqlite_master", column: "sql" },
          {
            table: "no_rowid_docs",
            column: "data",
            conditions: { rowid: 1 },
          },
          { table: "docs", column: "doc", expectedVersion: 1 },
          { table: "docs", column: "doc", whereClause: "bad == sql )" },
        ]) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_jsonb_convert",
              arguments: badConvertArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(typeof res["code"]).toBe("string");
        }
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
