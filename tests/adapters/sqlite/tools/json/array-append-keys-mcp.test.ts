/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM parity, and Code Mode parity tests for `sqlite_json_array_append`
 * and `sqlite_json_keys`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  INVALID_JSON_CORE_INPUT,
  JSON_ARRAY_APPEND_PATH_ALIASES,
  JSON_ARRAY_APPEND_VALUE_ALIASES,
  JsonArrayAppendCodeModeValidationSchema,
  JsonArrayAppendDirectPostPreprocessSchema,
  JsonArrayAppendPostPreprocessSchema,
  JsonArrayAppendSchema,
  JsonArrayAppendValidationSchema,
  JsonKeysCodeModeValidationSchema,
  JsonKeysDirectPostPreprocessSchema,
  JsonKeysPostPreprocessSchema,
  JsonKeysSchema,
  JsonKeysValidationSchema,
  preprocessJsonArrayAppendDirectInput,
  preprocessJsonArrayAppendInput,
  preprocessJsonKeysDirectInput,
  preprocessJsonKeysInput,
  unwrapCleanJsonTupleOrMap,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/validate-merge-preprocess.js";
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

function collectSchemaKeys(
  node: unknown,
  targetKey: string,
  results: string[] = [],
  trail = "$",
): string[] {
  if (Array.isArray(node)) {
    node.forEach((item, idx) =>
      collectSchemaKeys(item, targetKey, results, `${trail}[${idx}]`),
    );
    return results;
  }
  if (!isRecord(node)) {
    return results;
  }
  for (const [k, v] of Object.entries(node)) {
    const nextTrail = `${trail}.${k}`;
    if (k === targetKey) {
      results.push(nextTrail);
    }
    collectSchemaKeys(v, targetKey, results, nextTrail);
  }
  return results;
}

function hasNullTypeNode(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => hasNullTypeNode(item));
  }
  if (!isRecord(node)) {
    return false;
  }
  const typeVal = node["type"];
  if (
    typeVal === "null" ||
    (Array.isArray(typeVal) && typeVal.includes("null"))
  ) {
    return true;
  }
  return Object.values(node).some((val) => hasNullTypeNode(val));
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
    name: "json-part8-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({
    name: "json-part8-client",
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

async function seedPart8Fixtures(
  adapter: SqliteAdapterType,
  backend: "native" | "wasm",
): Promise<void> {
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
      (1, 'alpha', '{"title":"One","items":[1,2],"nested":{"level1":{"leaf":"x"}},"scalar":42,"obj":{"k":1}}', '["a","b","c"]'),
      (2, 'alpha', '{"title":"Two","items":[],"extra":"z"}', '[]'),
      (3, 'beta', '[10,20]', '["solo"]'),
      (4, 'beta', '42', NULL),
      (5, 'gamma', '{bad-json', '{bad-tags');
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
      (1, jsonb('{"items":["j1"],"nested":{"bKey":1}}'), jsonb('["t1","t2"]')),
      (2, jsonb('{"other":2,"nested":{"bKey2":2}}'), jsonb('[]'));
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE kv_without_rowid (
      k TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO kv_without_rowid (k, payload) VALUES
      ('k1', '{"tags":["x","y"],"meta":{"count":2}}'),
      ('k2', '{"tags":[],"meta":{"extra":1}}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE occ_docs (
      id INTEGER PRIMARY KEY,
      doc TEXT NOT NULL,
      _version INTEGER NOT NULL DEFAULT 1
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO occ_docs (id, doc, _version) VALUES (1, '{"items":["init"]}', 1);
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE strict_docs (
      id INTEGER PRIMARY KEY,
      doc_text TEXT,
      doc_blob BLOB,
      num_col INTEGER,
      gen_col TEXT GENERATED ALWAYS AS (json_extract(doc_text, '$.items')) VIRTUAL
    ) STRICT;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO strict_docs (id, doc_text, doc_blob, num_col)
    VALUES (1, '{"items":[1]}', jsonb('{"items":["b1"]}'), 10);
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE "dot.docs" (
      id INTEGER PRIMARY KEY,
      "my.col" TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO "dot.docs" (id, "my.col") VALUES (1, '{"items":[100],"nested":{"dotKey":true}}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE empty_docs (
      id INTEGER PRIMARY KEY,
      doc TEXT
    );
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW v_docs_alpha AS
    SELECT id, doc FROM docs_tbl WHERE category = 'alpha';
  `);

  if (backend === "native") {
    await adapter.executeWriteQuery(`
      CREATE VIRTUAL TABLE fts_docs USING fts5(title, body);
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO fts_docs (title, body) VALUES ('t1', '{"items":[1]}');
    `);
  }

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
      payload TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux.ext_docs (id, payload) VALUES (1, '{"items":["aux1"],"auxKey":true}');
  `);
}

const EXPECTED_ARRAY_APPEND_PROPS = [
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "column",
  ...JSON_MERGE_COLUMN_ALIASES,
  "path",
  ...JSON_ARRAY_APPEND_PATH_ALIASES,
  "value",
  ...JSON_ARRAY_APPEND_VALUE_ALIASES,
  "conditions",
  ...JSON_MERGE_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
  "expectedVersion",
  ...JSON_MERGE_VERSION_ALIASES,
] as const;

const EXPECTED_KEYS_PROPS = [
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "column",
  ...JSON_MERGE_COLUMN_ALIASES,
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
  ...JSON_MERGE_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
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

afterEach(() => {
  clearToolScopes();
});

describe("Dual-schema MCP registration contracts (array_append & keys)", () => {
  it("JsonArrayAppendSchema and JsonKeysSchema emit strict JSON Schema with zero defaults, zero nulls, descriptions, and all aliases", () => {
    const entries = [
      {
        name: "JsonArrayAppendSchema",
        schema: JsonArrayAppendSchema,
        expectedKeys: EXPECTED_ARRAY_APPEND_PROPS,
        expectedPathDesc: "Path to array (defaults to $)",
      },
      {
        name: "JsonKeysSchema",
        schema: JsonKeysSchema,
        expectedKeys: EXPECTED_KEYS_PROPS,
        expectedPathDesc: "Path to object (defaults to $)",
      },
    ] as const;

    for (const entry of entries) {
      const jsonSchema = getJsonSchemaRecord(entry.schema);
      expect(jsonSchema["type"], entry.name).toBe("object");
      expect(jsonSchema["additionalProperties"], entry.name).toBe(false);
      expect(jsonSchema["required"], entry.name).toBeUndefined();
      expect(collectSchemaKeys(jsonSchema, "default"), entry.name).toEqual([]);
      expect(hasNullTypeNode(jsonSchema), entry.name).toBe(false);

      const props = getPropertiesMap(jsonSchema);
      for (const key of entry.expectedKeys) {
        const prop = props[key];
        expect(prop, `${entry.name} missing prop ${key}`).toBeDefined();
        expect(
          typeof prop?.["description"],
          `${entry.name}.${key} should have description`,
        ).toBe("string");
        expect(
          String(prop?.["description"] ?? "").length,
          `${entry.name}.${key} description non-empty`,
        ).toBeGreaterThan(0);
      }

      expect(props["path"]?.["description"]).toBe(entry.expectedPathDesc);
      expect(entry.schema.safeParse({}).success, `${entry.name} {}`).toBe(true);
      expect(
        entry.schema.safeParse({
          table: "docs",
          column: "doc",
          unknownField: 123,
        }).success,
        `${entry.name} strict unknown`,
      ).toBe(false);
    }

    expect(
      JsonArrayAppendSchema.safeParse({
        table: "docs.doc",
        path: null,
        value: null,
        whereClause: null,
        expectedVersion: null,
        conditions: [],
      }).success,
    ).toBe(true);

    expect(
      JsonKeysSchema.safeParse({
        table: "docs.doc",
        path: null,
        whereClause: null,
        where: "   ",
      }).success,
    ).toBe(true);

    // Registration schemas must reject Code Mode containers, string numbers, and BigInts cleanly without symbol leaks
    for (const regReject of [
      { schema: JsonArrayAppendSchema, input: { table: ["docs"], column: "doc", value: 1 } },
      { schema: JsonArrayAppendSchema, input: { table: "docs", column: "doc", path: ["$.items"], value: 1 } },
      { schema: JsonArrayAppendSchema, input: { table: "docs", column: "doc", expectedVersion: "2", value: 1 } },
      { schema: JsonArrayAppendSchema, input: { table: "docs", column: "doc", expectedVersion: 2n, value: 1 } },
      { schema: JsonKeysSchema, input: { table: ["docs"], column: "doc" } },
      { schema: JsonKeysSchema, input: { table: "docs", column: "doc", path: ["$.a"] } },
      { schema: JsonKeysSchema, input: { table: "docs", column: "doc", limit: "5" } },
      { schema: JsonKeysSchema, input: { table: "docs", column: "doc", limit: true } },
      { schema: JsonKeysSchema, input: { table: "docs", column: "doc", conditions: new Set() } },
      { schema: JsonKeysSchema, input: { table: "docs", column: "doc", conditions: new Map() } },
    ]) {
      const regRes = regReject.schema.safeParse(regReject.input);
      expect(regRes.success).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
  });

  it("preprocessors are idempotent, preserve value:null & _rawConditionMap, unpack option-conditions, and reject dirty containers", () => {
    const appendRaw = {
      tableName: ["docs"],
      database: new Set(["main"]),
      field: ["doc"],
      array_path: "  $.items  ",
      item: null,
      filter: [{ column: "id", operator: "=", value: 1 }],
      version: "2",
    };
    // Direct MCP rejects JS Array/Set container shorthands; Code Mode accepts them
    expect(preprocessJsonArrayAppendInput(appendRaw)).toBe(
      INVALID_JSON_CORE_INPUT,
    );
    const appendOnce = preprocessJsonArrayAppendInput(appendRaw, true);
    expect(appendOnce).not.toBe(INVALID_JSON_CORE_INPUT);
    expect(appendOnce).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.items",
      value: null,
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });
    expect(preprocessJsonArrayAppendInput(appendOnce)).toEqual(appendOnce);
    expect(JsonArrayAppendPostPreprocessSchema.safeParse(appendOnce).success).toBe(
      true,
    );

    const directUnpackedConds = preprocessJsonArrayAppendInput({
      table: "aux.ext_docs",
      conditions: { column: "payload", path: "$.items", value: "v1" },
    });
    expect(
      JsonArrayAppendPostPreprocessSchema.safeParse(directUnpackedConds).success,
    ).toBe(false);

    const unpackedConds = preprocessJsonArrayAppendInput(
      {
        table: "aux.ext_docs",
        conditions: { column: "payload", path: "$.items", value: "v1" },
      },
      true,
    );
    expect(unpackedConds).toEqual({
      table: "aux.ext_docs",
      column: "payload",
      path: "$.items",
      value: "v1",
    });
    expect(
      JsonArrayAppendPostPreprocessSchema.safeParse(unpackedConds).success,
    ).toBe(true);

    // Direct MCP (isCodeMode = false) preserves literal schema/table and rejects 2-tuples;
    // Code Mode (isCodeMode = true) swaps main/temp and unpacks [schema, table] 2-tuples.
    expect(
      preprocessJsonArrayAppendInput({
        schema: "docs",
        table: "main",
        column: "doc",
        path: "$.items",
        value: 1,
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      path: "$.items",
      value: 1,
    });
    expect(
      preprocessJsonArrayAppendInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
          path: "$.items",
          value: 1,
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.items",
      value: 1,
    });
    expect(
      preprocessJsonKeysInput({
        schema: "docs",
        table: "main",
        column: "doc",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
    });
    expect(
      preprocessJsonKeysInput(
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
      JsonKeysValidationSchema.safeParse({
        table: ["aux", "ext_docs"],
        column: "payload",
      }).success,
    ).toBe(false);
    expect(
      preprocessJsonKeysInput(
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

    const condArr = [{ column: "id", operator: "=", value: 1 }];
    Object.defineProperty(condArr, "_rawConditionMap", {
      value: { id: 1 },
      enumerable: false,
    });
    const withRawMap = preprocessJsonArrayAppendInput({
      table: "docs",
      column: "doc",
      value: 42,
      conditions: condArr,
    });
    expect(isRecord(withRawMap)).toBe(true);
    if (isRecord(withRawMap) && Array.isArray(withRawMap["conditions"])) {
      expect(
        Reflect.get(withRawMap["conditions"], "_rawConditionMap"),
      ).toEqual({ id: 1 });
    }

    // Direct MCP keeps JSON-encoded array path strings literal; Code Mode unwraps them
    expect(
      preprocessJsonArrayAppendDirectInput({
        table: "docs",
        column: "doc",
        path: '["  $.tags  "]',
        new_value: "x",
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: '["  $.tags  "]',
      value: "x",
    });
    const jsonStringPath = preprocessJsonArrayAppendInput(
      {
        table: "docs",
        column: "doc",
        path: '["  $.tags  "]',
        new_value: "x",
      },
      true,
    );
    expect(jsonStringPath).toEqual({
      table: "docs",
      column: "doc",
      path: "$.tags",
      value: "x",
    });

    const directAppendRaw = {
      tableName: "docs",
      database: "main",
      field: "doc",
      array_path: "  $.items  ",
      item: null,
      filter: [{ column: "id", operator: "=", value: 1 }],
      version: 2,
    };
    const directAppendOnce = preprocessJsonArrayAppendDirectInput(directAppendRaw);
    expect(directAppendOnce).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.items",
      value: null,
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });
    expect(preprocessJsonArrayAppendDirectInput(directAppendOnce)).toEqual(
      directAppendOnce,
    );
    expect(
      JsonArrayAppendDirectPostPreprocessSchema.safeParse(directAppendOnce)
        .success,
    ).toBe(true);
    expect(JsonArrayAppendValidationSchema.parse(directAppendRaw)).toEqual(
      directAppendOnce,
    );
    expect(JsonArrayAppendCodeModeValidationSchema.parse(appendRaw)).toEqual(
      appendOnce,
    );

    const missingValue = JsonArrayAppendValidationSchema.safeParse({
      table: "docs",
      column: "doc",
      path: "$.items",
    });
    expect(missingValue.success).toBe(false);
    if (!missingValue.success) {
      expect(missingValue.error.issues[0]?.message).toContain("value");
    }

    const keysRaw = {
      tbl: ["docs"],
      db: "aux",
      col: ["doc"],
      array_path: "  $.nested  ",
      max_results: "5",
      page_offset: 1n,
      where_clause: null,
    };
    // Direct MCP rejects JS Array container shorthands and string/BigInt numbers; Code Mode accepts them
    expect(preprocessJsonKeysInput(keysRaw)).toBe(INVALID_JSON_CORE_INPUT);
    expect(JsonKeysValidationSchema.safeParse(keysRaw).success).toBe(false);
    const keysOnce = preprocessJsonKeysInput(keysRaw, true);
    expect(keysOnce).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "  $.nested  ",
      limit: "5",
      offset: 1n,
    });
    expect(preprocessJsonKeysInput(keysOnce, true)).toEqual(keysOnce);
    expect(JsonKeysPostPreprocessSchema.parse(keysOnce)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 1,
    });
    expect(JsonKeysCodeModeValidationSchema.parse(keysRaw)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 1,
    });

    const directKeysRaw = {
      tbl: "docs",
      db: "aux",
      col: "doc",
      array_path: "  $.nested  ",
      max_results: 5,
      page_offset: -0,
      where_clause: null,
    };
    const directKeysOnce = preprocessJsonKeysDirectInput(directKeysRaw);
    expect(preprocessJsonKeysDirectInput(directKeysOnce)).toEqual(directKeysOnce);
    expect(JsonKeysDirectPostPreprocessSchema.parse(directKeysOnce)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 0,
    });
    expect(JsonKeysValidationSchema.parse(directKeysRaw)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 0,
    });
    expect(
      JsonKeysValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        max_results: "5",
      }).success,
    ).toBe(false);
    expect(
      JsonKeysValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        page_offset: 1n,
      }).success,
    ).toBe(false);

    // SQL predicate strings in `conditions` merge cleanly with `whereClause`; bare WHERE & blank overrides fail
    expect(
      JsonArrayAppendValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "$.items",
        value: 1,
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    expect(
      JsonKeysValidationSchema.parse({
        table: "docs",
        column: "doc",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");

    for (const blankOverride of [
      { table: "   ", tableName: "docs", column: "doc", value: 1 },
      { table: "docs", schema: "   ", db: "main", column: "doc", value: 1 },
      { table: "docs", column: "   ", col: "doc", value: 1 },
      { table: "docs", column: "doc", value: 1, conditions: [], filter: { id: 1 } },
      { table: "docs", column: "doc", value: 1, whereClause: "   ", where: "id = 1" },
      { table: "docs", column: "doc", value: 1, whereClause: "WHERE" },
      { table: "docs", column: "doc", value: 1, conditions: "WHERE" },
      { table: "docs", column: "doc", value: 1, conditions: "id > 1", whereClause: "   " },
      { table: "docs", column: "doc", value: 1, conditions: "   ", whereClause: "id < 5" },
    ]) {
      expect(JsonArrayAppendValidationSchema.safeParse(blankOverride).success).toBe(
        false,
      );
    }

    for (const blankKeyOverride of [
      { table: "   ", tableName: "docs", column: "doc" },
      { table: "docs", schema: "   ", db: "main", column: "doc" },
      { table: "docs", column: "   ", col: "doc" },
      { table: "docs", column: "doc", conditions: [], filter: { id: 1 } },
      { table: "docs", column: "doc", whereClause: "   ", where: "id = 1" },
      { table: "docs", column: "doc", whereClause: "WHERE" },
      { table: "docs", column: "doc", conditions: "WHERE" },
      { table: "docs", column: "doc", conditions: "id > 1", whereClause: "   " },
      { table: "docs", column: "doc", conditions: "   ", whereClause: "id < 5" },
    ]) {
      expect(JsonKeysValidationSchema.safeParse(blankKeyOverride).success).toBe(
        false,
      );
    }

    const sym = Symbol("extra");
    const dirtyArr = Object.assign(["docs"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["$.a"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["id", 1]]), { [sym]: 1 });
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "doc", value: 1 },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "docs", column: "doc", value: 1 },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "docs", column: "doc", value: 1 },
      "prototype",
      { value: 1, enumerable: false },
    );
    class CustomAppendInput {
      table = "docs";
      column = "doc";
      value = 1;
    }
    const cyclicTop: Record<string, unknown> = {
      table: "docs",
      column: "doc",
      value: 1,
    };
    cyclicTop["extra"] = cyclicTop;
    const cyclicVal: Record<string, unknown> = { a: 1 };
    cyclicVal["self"] = cyclicVal;
    const cyclicCond: Record<string, unknown> = { id: 1 };
    cyclicCond["self"] = cyclicCond;

    for (const bad of [
      null,
      undefined,
      [],
      "docs",
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomAppendInput(),
      Object.create({ table: "docs", column: "doc", value: 1 }),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      { [sym]: 1 },
      { table: "docs", column: "doc", value: 1, constructor: 1 },
      { table: "docs", column: "doc", value: 1, prototype: 1 },
      protoObj,
      { table: dirtyArr, column: "doc", value: 1 },
      { table: ["docs"], column: "doc", value: 1 },
      { table: "docs", column: dirtySet, value: 1 },
      { table: "docs", column: "doc", path: dirtySet, value: 1 },
      { table: "docs", column: "doc", path: ["$.items"], value: 1 },
      { table: "docs", column: "doc", path: new Date(), value: 1 },
      { table: "docs", column: "doc", value: new Date() },
      { table: "docs", column: "doc", value: new URL("https://example.com") },
      { table: "docs", column: "doc", value: new Int32Array([1]) },
      { table: "docs", column: "doc", value: { constructor: 1 } },
      { table: "docs", column: "doc", value: cyclicVal },
      { table: "docs", column: "doc", value: [1, , 2] },
      { table: "docs", column: "doc", conditions: dirtyMap, value: 1 },
      { table: "docs", column: "doc", conditions: new Map([["id", 1]]), value: 1 },
      { table: "docs", column: "doc", conditions: new Set([{ column: "id", operator: "=", value: 1 }]), value: 1 },
      { table: "docs", column: "doc", conditions: cyclicCond, value: 1 },
      { table: "docs", column: "doc", conditions: new Array(2), value: 1 },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }], value: 1 },
      { table: "docs", column: "doc", value: 1, expectedVersion: "2" },
      { table: "docs", column: "doc", value: 1, expectedVersion: 2n },
    ]) {
      const res = JsonArrayAppendValidationSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badKeyInput of [
      null,
      undefined,
      [],
      "docs",
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomAppendInput(),
      Object.create({ table: "docs", column: "doc" }),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      protoObj,
      { [sym]: 1 },
      { table: "docs", column: "doc", constructor: 1 },
      { table: "docs", column: "doc", prototype: 1 },
      { table: dirtyArr, column: "doc" },
      { table: ["docs"], column: "doc" },
      { table: "docs", column: new Set(["doc"]) },
      { table: "docs", column: "doc", path: dirtySet },
      { table: "docs", column: "doc", path: ["$.a"] },
      { table: "docs", column: "doc", conditions: dirtyMap },
      { table: "docs", column: "doc", conditions: new Map([["id", 1]]) },
      { table: "docs", column: "doc", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
      { table: "docs", column: "doc", conditions: cyclicCond },
      { table: "docs", column: "doc", conditions: new Array(2) },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] },
      { table: "docs", column: "doc", conditions: [] },
      { table: "docs", column: "doc", whereClause: "   " },
      { table: "docs", column: "doc", limit: 0 },
      { table: "docs", column: "doc", limit: 10001 },
      { table: "docs", column: "doc", limit: 2.5 },
      { table: "docs", column: "doc", limit: "5" },
      { table: "docs", column: "doc", limit: 5n },
      { table: "docs", column: "doc", offset: -1 },
      { table: "docs", column: "doc", offset: 1.5 },
      { table: "docs", column: "doc", offset: "1" },
      { table: "docs", column: "doc", offset: 1n },
    ]) {
      const res = JsonKeysValidationSchema.safeParse(badKeyInput);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badCodeMode of [
      null,
      new Date(),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      protoObj,
      { [sym]: 1 },
      { table: "docs", column: "doc", constructor: 1, value: 1 },
      { table: "docs", column: "doc", prototype: 1, value: 1 },
      { table: "docs", column: "doc", conditions: cyclicCond, value: 1 },
      { table: "docs", column: "doc", whereClause: "WHERE", value: 1 },
    ]) {
      const cmAppend = JsonArrayAppendCodeModeValidationSchema.safeParse(badCodeMode);
      expect(cmAppend.success).toBe(false);
      if (!cmAppend.success) {
        expect(cmAppend.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      const cmKeys = JsonKeysCodeModeValidationSchema.safeParse(badCodeMode);
      expect(cmKeys.success).toBe(false);
      if (!cmKeys.success) {
        expect(cmKeys.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badTuple of [
      [],
      new Set(),
      Object.assign(["docs", "doc"], { extra: 1 }),
      { table: Object.assign(new Set(["docs", "doc"]), { extra: 1 }) },
      Object.assign(new Map([["table", "docs"]]), { [sym]: 1 }),
      new Set([new Date()]),
      protoObj,
    ]) {
      expect(unwrapCleanJsonTupleOrMap(badTuple, "keys")).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(unwrapCleanJsonTupleOrMap(badTuple, "arrayAppend")).toBe(
        INVALID_JSON_CORE_INPUT,
      );
    }

    for (const badVer of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, "0x1", "NaN", "1", 1n, true]) {
      const verRes = JsonArrayAppendValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        value: 1,
        expectedVersion: badVer,
      });
      expect(verRes.success).toBe(false);
      if (!verRes.success) {
        expect(verRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E sqlite_json_array_append & sqlite_json_keys (%s)",
  (backend) => {
    it("enforces live MCP schemas, executes happy paths/edge cases/domain errors, and maintains Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedPart8Fixtures(adapter, backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. Live tools/list JSON Schema audit
        const listed = await pair.client.listTools();
        for (const toolName of [
          "sqlite_json_array_append",
          "sqlite_json_keys",
        ] as const) {
          const toolEntry = listed.tools.find((t) => t.name === toolName);
          expect(toolEntry, `Missing ${toolName} in tools/list`).toBeDefined();
          if (toolEntry) {
            expect(toolEntry.inputSchema.additionalProperties).toBe(false);
            expect(toolEntry.inputSchema.required).toBeUndefined();
            expect(collectSchemaKeys(toolEntry.inputSchema, "default")).toEqual(
              [],
            );
            expect(hasNullTypeNode(toolEntry.inputSchema)).toBe(false);
          }
        }

        // 2. Empty object {} reaches handler and returns structured VALIDATION_ERROR; unknown key fails .strict()
        for (const toolName of [
          "sqlite_json_array_append",
          "sqlite_json_keys",
        ] as const) {
          const emptyRes = extractToolPayload(
            await pair.client.callTool({ name: toolName, arguments: {} }),
          );
          expect(emptyRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
          });

          const strictRes = await pair.client.callTool({
            name: toolName,
            arguments: { table: "docs_tbl", column: "doc", bogusParam: true },
          });
          expect(strictRes.isError).toBe(true);
          expect(extractToolPayload(strictRes)).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 3. sqlite_json_keys happy paths & edge cases
        const rootKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(rootKeys).toMatchObject({
          success: true,
          rowCount: 5,
          keys: ["title", "items", "nested", "scalar", "obj"],
        });

        const paginatedKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              tbl: "docs_tbl",
              field: "doc",
              maxResults: 2,
              skip: 1,
            },
          }),
        );
        expect(paginatedKeys).toMatchObject({
          success: true,
          rowCount: 2,
        });
        expect(Array.isArray(paginatedKeys["keys"])).toBe(true);
        expect((paginatedKeys["keys"] as unknown[]).length).toBe(2);

        const pastEndKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: { table: "docs_tbl", column: "doc", offset: 100 },
          }),
        );
        expect(pastEndKeys).toMatchObject({
          success: true,
          rowCount: 0,
          keys: [],
        });

        const arrayIndexKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: { table: "docs_tbl", column: "tags", whereClause: "id = 1" },
          }),
        );
        expect(arrayIndexKeys).toMatchObject({
          success: true,
          rowCount: 3,
          keys: [0, 1, 2],
        });

        const scalarEmptyKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "  $.scalar  ",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(scalarEmptyKeys).toMatchObject({
          success: true,
          rowCount: 0,
          keys: [],
        });

        const jsonbKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              table: "jsonb_docs",
              column: "doc",
              path: "$.nested",
            },
          }),
        );
        expect(jsonbKeys).toMatchObject({
          success: true,
          rowCount: 2,
          keys: ["bKey", "bKey2"],
        });

        const dotKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              table: "dot.docs",
              column: "my.col",
              path: "$.nested",
            },
          }),
        );
        expect(dotKeys).toMatchObject({
          success: true,
          rowCount: 1,
          keys: ["dotKey"],
        });

        const viewKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: { table: "v_docs_alpha", column: "doc", path: null },
          }),
        );
        expect(viewKeys["success"]).toBe(true);
        expect(viewKeys["keys"]).toContain("extra");

        const auxKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: { schema: "aux", table: "ext_docs", column: "payload" },
          }),
        );
        expect(auxKeys).toMatchObject({
          success: true,
          keys: ["items", "auxKey"],
        });

        const sqlCondKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              conditions: "id = 1",
            },
          }),
        );
        expect(sqlCondKeys).toMatchObject({
          success: true,
          rowCount: 5,
          keys: ["title", "items", "nested", "scalar", "obj"],
        });

        const emptyTableKeys = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_keys",
            arguments: { table: "empty_docs", column: "doc" },
          }),
        );
        expect(emptyTableKeys).toMatchObject({
          success: true,
          rowCount: 0,
          keys: [],
        });

        // 4. sqlite_json_array_append happy paths & edge cases
        const appendRoot = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: null,
              value: null,
              whereClause: null,
              conditions: [{ column: "id", operator: "=", value: 3 }],
            },
          }),
        );
        expect(appendRoot).toMatchObject({ success: true, rowsAffected: 1 });

        const appendNested = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              tableName: "docs_tbl",
              col: "doc",
              jsonPath: "$.items[#]",
              item: 3,
              filter: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(appendNested).toMatchObject({ success: true, rowsAffected: 1 });

        const appendMissingPath = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.createdArr",
              newValue: { ok: true },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(appendMissingPath).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const zeroMatchAppend = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 99,
              conditions: [{ column: "id", operator: "=", value: 9999 }],
            },
          }),
        );
        expect(zeroMatchAppend).toMatchObject({
          success: true,
          rowsAffected: 0,
        });
        expect(typeof zeroMatchAppend["warning"]).toBe("string");

        const jsonbAppend = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "jsonb_docs",
              column: "doc",
              path: "$.items",
              value: "j2",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(jsonbAppend).toMatchObject({ success: true, rowsAffected: 1 });

        const strictOk = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "strict_docs",
              column: "doc_blob",
              path: "$.items",
              value: "b2",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(strictOk).toMatchObject({ success: true, rowsAffected: 1 });

        const auxAppend = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              database: "aux",
              table: "ext_docs",
              column: "payload",
              path: "$.items",
              element: "aux2",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(auxAppend).toMatchObject({ success: true, rowsAffected: 1 });

        const dotAppend = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "dot.docs",
              column: "my.col",
              path: "$.items",
              value: 200,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(dotAppend).toMatchObject({ success: true, rowsAffected: 1 });

        const withoutRowidAppend = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "kv_without_rowid",
              column: "payload",
              path: "$.tags",
              value: "z",
              conditions: [{ column: "k", operator: "=", value: "k1" }],
            },
          }),
        );
        expect(withoutRowidAppend).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        // OCC checks on occ_docs
        const occMissing = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: "$.items",
              value: "v2",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(occMissing).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        const occStale = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: "$.items",
              value: "v2",
              expectedVersion: 99,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(occStale).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        const occValid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_array_append",
            arguments: {
              table: "occ_docs",
              column: "doc",
              path: "$.items",
              value: "v2",
              expectedVersion: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(occValid).toMatchObject({ success: true, rowsAffected: 1 });

        // 5. Negative domain errors via MCP
        const negativeCases = [
          {
            tool: "sqlite_json_array_append" as const,
            args: { table: "missing_tbl", column: "doc", value: 1 },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: { table: "docs_tbl", column: "missing_col", value: 1 },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "kv_without_rowid",
              column: "payload",
              value: "x",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.scalar",
              value: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.obj",
              value: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              expectedVersion: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "strict_docs",
              column: "num_col",
              path: "$.items",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "strict_docs",
              column: "gen_col",
              path: "$",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          ...(backend === "native"
            ? [
                {
                  tool: "sqlite_json_array_append" as const,
                  args: {
                    table: "fts_docs",
                    column: "body",
                    path: "$.items",
                    value: 2,
                  },
                  code: "VALIDATION_ERROR",
                },
                {
                  tool: "sqlite_json_array_append" as const,
                  args: {
                    table: "fts_docs_data",
                    column: "block",
                    path: "$",
                    value: 2,
                  },
                  code: "SHADOW_TABLE_PROTECTED",
                },
              ]
            : []),
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "v_docs_alpha",
              column: "doc",
              path: "$.items",
              value: 1,
            },
            code: "VIEW_MODIFICATION_FAILED",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              conditions: [],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              whereClause: "1=1; DROP TABLE docs_tbl",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              expectedVersion: 0,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              expectedVersion: -1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              expectedVersion: 1.5,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              expectedVersion: Number.MAX_SAFE_INTEGER,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              conditions: {},
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              conditions: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              schema: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", limit: 0 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", limit: 10001 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", limit: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", offset: -1 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", offset: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", conditions: [] },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", conditions: {} },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", conditions: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", schema: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "missing_tbl", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "missing_col" },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: {
              table: "kv_without_rowid",
              column: "payload",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              whereClause: "1=1; DROP TABLE docs_tbl",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl.doc",
              path: "$.items",
              value: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              column: "docs_tbl.doc",
              path: "$.items",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl.doc",
              column: "doc",
              path: "$.items",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              schema: "docs_tbl",
              table: "main",
              column: "doc",
              path: "$.items",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl.main",
              column: "doc",
              path: "$.items",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "aux",
              column: "ext_docs",
              path: "payload",
              value: "v1",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: ["aux", "ext_docs"],
              column: "payload",
              value: "v1",
            },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl.doc" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { column: "docs_tbl.doc" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl.doc", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { schema: "docs_tbl", table: "main", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl.main", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "aux", column: "ext_docs", path: "payload" },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: ["aux", "ext_docs"], column: "payload" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", path: '["$.nested"]' },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", limit: "5" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_keys" as const,
            args: { table: "docs_tbl", column: "doc", whereClause: "WHERE" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_keys" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: '["$.items"]',
              value: 1,
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "occ_docs",
              column: "doc",
              path: "$.items",
              value: "v3",
              expectedVersion: "1",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: { constructor: 1 },
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_array_append" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 1,
              whereClause: "WHERE",
            },
            code: "VALIDATION_ERROR",
          },
        ];

        for (const tc of negativeCases) {
          const callRes = await pair.client.callTool({
            name: tc.tool,
            arguments: tc.args,
          });
          const res = extractToolPayload(callRes);
          expect(res["success"], `${tc.tool} ${tc.code}`).toBe(false);
          expect(res["code"], `${tc.tool} expected ${tc.code}`).toBe(tc.code);
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
          if ("wireTypeMismatch" in tc && tc.wireTypeMismatch) {
            expect(callRes.isError, `${tc.tool} wire type mismatch`).toBe(true);
          } else {
            expect(callRes.isError ?? false, `${tc.tool} ${tc.code} isError`).toBe(
              false,
            );
            expect(
              typeof res["recoverable"],
              `${tc.tool} ${tc.code} recoverable`,
            ).toBe("boolean");
          }
        }

        for (const badAppendPath of [
          "",
          "   ",
          "items",
          "$.items[*]",
          "$.items[-1]",
          "$.items[#].sub",
        ]) {
          const res = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_array_append",
              arguments: {
                table: "docs_tbl",
                column: "doc",
                path: badAppendPath,
                value: 1,
              },
            }),
          );
          expect(res).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });
        }

        for (const badKeysPath of [
          "",
          "   ",
          "title",
          "$.a[*]",
          "$.a[-1]",
          "$.a[#]",
        ]) {
          const res = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_keys",
              arguments: {
                table: "docs_tbl",
                column: "doc",
                path: badKeysPath,
              },
            }),
          );
          expect(res).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });
        }

        // 6. Direct handler container safety & Code Mode parity
        const tools = adapter.getToolDefinitions();
        const appendTool = tools.find(
          (t) => t.name === "sqlite_json_array_append",
        );
        const keysTool = tools.find((t) => t.name === "sqlite_json_keys");
        expect(appendTool).toBeDefined();
        expect(keysTool).toBeDefined();

        const ctx: RequestContext = {
          timestamp: new Date(),
          requestId: "part8-direct-ctx",
        };
        if (appendTool && keysTool) {
          const nullByteRes = await appendTool.handler(
            {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: { ["bad\x00key"]: 1 },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            ctx,
          );
          expect(nullByteRes).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });

          const pollutedTuple = await keysTool.handler(
            Object.assign(["docs_tbl", "doc"], { extra: 1 }),
            { ...ctx, isCodeMode: true },
          );
          expect(pollutedTuple).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          for (const forbiddenKey of ["__proto__", "constructor", "prototype"]) {
            const badDirectAppend = Object.defineProperty(
              { table: "docs_tbl", column: "doc", value: 1 },
              forbiddenKey,
              { value: {}, enumerable: false },
            );
            const badDirectKeys = Object.defineProperty(
              { table: "docs_tbl", column: "doc" },
              forbiddenKey,
              { value: {}, enumerable: false },
            );
            for (const modeCtx of [ctx, { ...ctx, isCodeMode: true }]) {
              const appendRes = (await appendTool.handler(
                badDirectAppend,
                modeCtx,
              )) as Record<string, unknown>;
              expect(appendRes).toMatchObject({
                success: false,
                code: "VALIDATION_ERROR",
              });
              expect(String(appendRes["error"] ?? "")).not.toMatch(
                /received symbol/i,
              );

              const keysRes = (await keysTool.handler(
                badDirectKeys,
                modeCtx,
              )) as Record<string, unknown>;
              expect(keysRes).toMatchObject({
                success: false,
                code: "VALIDATION_ERROR",
              });
              expect(String(keysRes["error"] ?? "")).not.toMatch(
                /received symbol/i,
              );
            }
          }

          const directTupleKeysErr = await keysTool.handler(
            ["docs_tbl", "doc", "$.nested"],
            ctx,
          );
          expect(directTupleKeysErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const directDottedMapKeysErr = await keysTool.handler(
            {
              table: "docs_tbl.doc",
              column: "$.nested",
              conditions: new Map([["id", 1]]),
            },
            ctx,
          );
          expect(directDottedMapKeysErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const cleanTupleKeys = await keysTool.handler(
            ["docs_tbl", "doc", "$.nested"],
            { ...ctx, isCodeMode: true },
          );
          expect(cleanTupleKeys).toMatchObject({
            success: true,
            keys: ["level1"],
          });

          const codeModeDottedMapKeys = await keysTool.handler(
            {
              table: "docs_tbl.doc",
              column: "$.nested",
              conditions: new Map([["id", 1]]),
            },
            { ...ctx, isCodeMode: true },
          );
          expect(codeModeDottedMapKeys).toMatchObject({
            success: true,
            keys: ["level1"],
          });

          const directTupleAppendErr = await appendTool.handler(
            ["docs_tbl", "doc", "$.items", 4, { id: 1 }],
            ctx,
          );
          expect(directTupleAppendErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const directDottedMapAppendErr = await appendTool.handler(
            {
              table: "docs_tbl.doc",
              path: "$.items",
              value: 4,
              conditions: new Map([["id", 1]]),
            },
            ctx,
          );
          expect(directDottedMapAppendErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const cleanTupleAppend = await appendTool.handler(
            ["docs_tbl", "doc", "$.items", 4, { id: 1 }],
            { ...ctx, isCodeMode: true },
          );
          expect(cleanTupleAppend).toMatchObject({
            success: true,
            rowsAffected: 1,
          });

          const codeModeDottedMapAppend = await appendTool.handler(
            {
              table: "docs_tbl.doc",
              path: "$.items",
              value: 41,
              conditions: new Map([["id", 1]]),
            },
            { ...ctx, isCodeMode: true },
          );
          expect(codeModeDottedMapAppend).toMatchObject({
            success: true,
            rowsAffected: 1,
          });

          // Direct MCP must reject Set/Map and single-element Array container shorthands
          for (const directGatedKeys of [
            { table: ["docs_tbl"], column: "doc", path: "$.nested" },
            { table: "docs_tbl", column: new Set(["doc"]), path: "$.nested" },
            { table: "docs_tbl", column: "doc", path: new Set(["$.nested"]) },
            {
              table: "docs_tbl",
              column: "doc",
              path: "$.nested",
              conditions: new Map([["id", 1]]),
            },
            {
              table: "docs_tbl",
              column: "doc",
              path: "$.nested",
              conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
            },
          ]) {
            expect(await keysTool.handler(directGatedKeys, ctx)).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
            });
            expect(
              await keysTool.handler(directGatedKeys, {
                ...ctx,
                isCodeMode: true,
              }),
            ).toMatchObject({
              success: true,
              keys: ["level1"],
            });
          }

          for (const directGatedAppend of [
            {
              table: ["docs_tbl"],
              column: "doc",
              path: "$.items",
              value: 42,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            {
              table: "docs_tbl",
              column: new Set(["doc"]),
              path: new Set(["$.items"]),
              value: 43,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 44,
              conditions: new Map([["id", 1]]),
            },
            {
              table: "docs_tbl",
              column: "doc",
              path: "$.items",
              value: 45,
              conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
            },
          ]) {
            expect(
              await appendTool.handler(directGatedAppend, ctx),
            ).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
            });
            expect(
              await appendTool.handler(directGatedAppend, {
                ...ctx,
                isCodeMode: true,
              }),
            ).toMatchObject({
              success: true,
              rowsAffected: 1,
            });
          }
        }

        const api = createSqliteApi(tools);
        const cmKeys = await api.json.keys("docs_tbl", "doc", "$.nested", {
          id: 1,
        });
        expect(cmKeys).toMatchObject({ success: true, keys: ["level1"] });

        const cmDottedKeys = await api.json.keys("docs_tbl.doc", "$.nested", {
          id: 1,
        });
        expect(cmDottedKeys).toMatchObject({
          success: true,
          keys: ["level1"],
        });

        const cmSwappedKeys = await api.json.keys(
          "docs_tbl",
          "main",
          "doc",
          "$.nested",
          { id: 1 },
        );
        expect(cmSwappedKeys).toMatchObject({
          success: true,
          keys: ["level1"],
        });

        const cmAuxKeys = await api.json.keys("aux", "ext_docs", "payload");
        expect(cmAuxKeys).toMatchObject({
          success: true,
          keys: ["items", "auxKey"],
        });

        const cmAppend = await api.json.append(
          "docs_tbl",
          "doc",
          "$.items",
          5,
          { id: 1 },
        );
        expect(cmAppend).toMatchObject({ success: true, rowsAffected: 1 });

        const cmPush = await api.json.push("docs_tbl", "doc", "$.items", 6, {
          id: 1,
        });
        expect(cmPush).toMatchObject({ success: true, rowsAffected: 1 });

        const cmDottedAppend = await api.json.arrayAppend(
          "docs_tbl.doc",
          "$.items",
          7,
          { id: 1 },
        );
        expect(cmDottedAppend).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmSwappedAppend = await api.json.arrayAppend(
          "docs_tbl",
          "main",
          "doc",
          "$.items",
          8,
          { id: 1 },
        );
        expect(cmSwappedAppend).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmAuxAppend = await api.json.arrayAppend(
          "aux",
          "ext_docs",
          "payload",
          "$.items",
          "aux3",
          { id: 1 },
        );
        expect(cmAuxAppend).toMatchObject({
          success: true,
          rowsAffected: 1,
        });
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
