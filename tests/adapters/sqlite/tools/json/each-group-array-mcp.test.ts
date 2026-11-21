/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM backend parity, and Code Mode tests for `sqlite_json_each` and
 * `sqlite_json_group_array`.
 */

import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import {
  JsonEachSchema,
  JsonEachDirectPostPreprocessSchema,
  JsonEachPostPreprocessSchema,
  JsonEachValidationSchema,
  JsonEachCodeModeValidationSchema,
  JsonGroupArraySchema,
  JsonGroupArrayDirectPostPreprocessSchema,
  JsonGroupArrayPostPreprocessSchema,
  JsonGroupArrayValidationSchema,
  JsonGroupArrayCodeModeValidationSchema,
  preprocessJsonEachDirectInput,
  preprocessJsonEachInput,
  preprocessJsonGroupArrayDirectInput,
  preprocessJsonGroupArrayInput,
  unwrapCleanJsonTupleOrMap,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";
import {
  JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  JSON_GROUP_ARRAY_LIMIT_ALIASES,
  JSON_GROUP_ARRAY_OFFSET_ALIASES,
  JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/aggregations-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/validate-merge-preprocess.js";

type BackendKind = "native" | "wasm";

async function createBackendAdapter(
  backend: BackendKind,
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
    name: "json-part9-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({ name: "json-part9-client", version: "1.0.0" });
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

function extractToolPayload(response: unknown): Record<string, unknown> {
  if (!isRecord(response) || !Array.isArray(response["content"])) {
    throw new Error(`Unexpected tool response: ${JSON.stringify(response)}`);
  }
  const first = response["content"][0];
  if (!isRecord(first) || typeof first["text"] !== "string") {
    throw new Error(`Missing text content: ${JSON.stringify(response)}`);
  }
  const rawText = first["text"].replace(
    /[\s\S]*<database_output>\n?([\s\S]*?)\n?<\/database_output>[\s\S]*/,
    "$1",
  );
  const parsed: unknown = JSON.parse(rawText);
  if (!isRecord(parsed)) {
    throw new Error(`Expected JSON object payload, got: ${rawText}`);
  }
  return parsed;
}

function collectSchemaKeys(node: unknown, targetKey: string): unknown[] {
  const matches: unknown[] = [];
  if (Array.isArray(node)) {
    for (const item of node) {
      matches.push(...collectSchemaKeys(item, targetKey));
    }
    return matches;
  }
  if (isRecord(node)) {
    for (const [k, v] of Object.entries(node)) {
      if (k === targetKey) {
        matches.push(v);
      }
      matches.push(...collectSchemaKeys(v, targetKey));
    }
  }
  return matches;
}

function hasNullTypeNode(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some(hasNullTypeNode);
  }
  if (isRecord(node)) {
    const t = node["type"];
    if (t === "null" || (Array.isArray(t) && t.includes("null"))) {
      return true;
    }
    return Object.values(node).some(hasNullTypeNode);
  }
  return false;
}

async function seedPart9Fixtures(
  adapter: SqliteAdapterType,
  backend: BackendKind,
): Promise<void> {
  await adapter.executeWriteQuery(`
    CREATE TABLE docs_tbl (
      id INTEGER PRIMARY KEY,
      category TEXT NOT NULL,
      doc TEXT NOT NULL,
      tags TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO docs_tbl (id, category, doc, tags) VALUES
      (1, 'alpha', '{"title":"First","active":true,"disabled":false,"empty":null,"nested":{"level1":{"level2":"deep"}},"big":"9007199254740993"}', '["sqlite","json"]'),
      (2, 'alpha', '{"title":"Second","nested":{"num":42}}', '["alpha","beta","gamma"]'),
      (3, 'beta', 'not valid json', '[]'),
      (9007199254740995, 'big', '{"bigNum":-9007199254740995,"flag":true}', '["last"]');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE events_tbl (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      meta TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO events_tbl (id, user_id, event_type, meta) VALUES
      (1, 10, 'click', '{"author":"Alice","kind":"article"}'),
      (2, 20, 'login', '{"author":"Bob","kind":"article"}'),
      (3, 30, 'click', '{"author":"Carol","kind":"video"}'),
      (4, 40, 'purchase', '{"author":"Alice","kind":"article"}'),
      (5, 50, 'click', '{"author":"Eve","kind":"podcast"}');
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
    VALUES (1, '{"items":[1,2]}', jsonb('{"items":["b1"],"author":"Zoe"}'), 10);
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE "dot.docs" (
      id INTEGER PRIMARY KEY,
      "my.col" TEXT,
      cat TEXT
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO "dot.docs" (id, "my.col", cat) VALUES
      (1, '{"a":1,"b":2}', 'g1'),
      (2, '{"c":3}', 'g1'),
      (3, '{"d":4}', 'g2');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE kv_without_rowid (
      k TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO kv_without_rowid (k, payload) VALUES ('k1', '{"a":1,"tags":["x","y"]}');
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW v_docs_alpha AS
    SELECT id, doc, tags FROM docs_tbl WHERE category = 'alpha';
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE shadowed_rowid_docs (
      rowid TEXT NOT NULL,
      grp TEXT NOT NULL,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO shadowed_rowid_docs (rowid, grp, doc) VALUES
      ('r-one', 'g1', '{"items":[10]}'),
      ('r-two', 'g1', '{"items":[20]}');
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW v_shadowed_rowid AS
    SELECT id AS rowid, category FROM docs_tbl WHERE category = 'alpha';
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE kv_quoted_rowid_col (
      k TEXT PRIMARY KEY,
      "my rowid" TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO kv_quoted_rowid_col (k, "my rowid") VALUES ('k1', '{"val":7}');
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
      requestId: "attach-aux-p9",
      scopes: ["read", "write", "admin"],
    },
  );
  if (!isRecord(attachRes) || attachRes["success"] !== true) {
    throw new Error("Failed to attach aux database");
  }
  await adapter.executeWriteQuery(`
    CREATE TABLE aux.ext_docs (
      id INTEGER PRIMARY KEY,
      grp TEXT NOT NULL,
      payload TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux.ext_docs (id, grp, payload) VALUES
      (1, 'A', '{"k":"v1","items":["aux1"]}'),
      (2, 'A', '{"k":"v2"}');
  `);
}

const EXPECTED_EACH_PROPS = [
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
  ...JSON_GROUP_ARRAY_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_ARRAY_OFFSET_ALIASES,
] as const;

const EXPECTED_GROUP_ARRAY_PROPS = [
  "table",
  ...JSON_MERGE_TABLE_ALIASES,
  "schema",
  ...JSON_MERGE_SCHEMA_ALIASES,
  "valueColumn",
  ...JSON_GROUP_ARRAY_VALUE_COLUMN_ALIASES,
  "groupByColumn",
  ...JSON_GROUP_ARRAY_GROUP_BY_ALIASES,
  "allowExpressions",
  ...JSON_GROUP_ARRAY_ALLOW_EXPRESSIONS_ALIASES,
  "conditions",
  ...JSON_MERGE_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_MERGE_WHERE_ALIASES,
  "limit",
  ...JSON_GROUP_ARRAY_LIMIT_ALIASES,
  "offset",
  ...JSON_GROUP_ARRAY_OFFSET_ALIASES,
] as const;

afterEach(() => {
  clearToolScopes();
});

describe("Dual-schema MCP registration contracts (each & group_array)", () => {
  it("JsonEachSchema and JsonGroupArraySchema emit strict JSON Schema with zero defaults, zero nulls, descriptions, and all aliases", () => {
    for (const entry of [
      {
        name: "JsonEachSchema",
        schema: JsonEachSchema,
        expectedKeys: EXPECTED_EACH_PROPS,
      },
      {
        name: "JsonGroupArraySchema",
        schema: JsonGroupArraySchema,
        expectedKeys: EXPECTED_GROUP_ARRAY_PROPS,
      },
    ] as const) {
      expect(entry.schema instanceof z.ZodObject, entry.name).toBe(true);
      const jsonSchema = z.toJSONSchema(entry.schema);
      expect(jsonSchema["type"], entry.name).toBe("object");
      expect(jsonSchema["additionalProperties"], entry.name).toBe(false);
      expect(jsonSchema["required"], entry.name).toBeUndefined();
      expect(collectSchemaKeys(jsonSchema, "default"), entry.name).toEqual([]);
      expect(hasNullTypeNode(jsonSchema), entry.name).toBe(false);

      const props = jsonSchema["properties"];
      expect(isRecord(props), `${entry.name} properties`).toBe(true);
      if (isRecord(props)) {
        for (const key of entry.expectedKeys) {
          const prop = props[key];
          expect(isRecord(prop), `${entry.name} missing prop ${key}`).toBe(true);
          if (isRecord(prop)) {
            expect(
              typeof prop["description"],
              `${entry.name}.${key} should have description`,
            ).toBe("string");
            expect(
              String(prop["description"] ?? "").length,
              `${entry.name}.${key} non-empty description`,
            ).toBeGreaterThan(0);
          }
        }
        if (entry.name === "JsonEachSchema" && isRecord(props["path"])) {
          expect(props["path"]["description"]).toBe(
            "Path to expand (defaults to $)",
          );
        }
      }

      expect(entry.schema.safeParse({}).success, `${entry.name} {}`).toBe(true);
      expect(
        entry.schema.safeParse({
          table: "docs_tbl",
          bogusParam: true,
        }).success,
        `${entry.name} rejects unknown`,
      ).toBe(false);
    }

    expect(
      JsonEachSchema.safeParse({
        table: "docs_tbl.doc",
        path: null,
        whereClause: null,
        where: "   ",
      }).success,
    ).toBe(true);

    expect(
      JsonGroupArraySchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        groupByColumn: null,
        allowExpressions: null,
        whereClause: null,
        where: "   ",
        limit: null,
        offset: null,
      }).success,
    ).toBe(true);

    // Registration schemas must reject Code Mode containers, string numbers/booleans, and BigInts without symbol leaks
    for (const regReject of [
      { schema: JsonEachSchema, input: { table: ["docs_tbl"], column: "doc" } },
      { schema: JsonEachSchema, input: { table: "docs_tbl", column: "doc", path: ["$.a"] } },
      { schema: JsonEachSchema, input: { table: "docs_tbl", column: "doc", limit: "5" } },
      { schema: JsonEachSchema, input: { table: "docs_tbl", column: "doc", limit: {} } },
      { schema: JsonEachSchema, input: { table: "docs_tbl", column: "doc", conditions: new Set() } },
      { schema: JsonEachSchema, input: { table: "docs_tbl", column: "doc", conditions: new Map() } },
      { schema: JsonGroupArraySchema, input: { table: ["events_tbl"], valueColumn: "user_id" } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: new Set(["user_id"]) } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", allowExpressions: "0" } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", allowExpressions: "yes" } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", allowExpressions: {} } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", limit: "5" } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", limit: {} } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", offset: 1n } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", conditions: new Set() } },
      { schema: JsonGroupArraySchema, input: { table: "events_tbl", valueColumn: "user_id", conditions: new Map() } },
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

  it("preprocessors are idempotent, preserve _rawConditionMap, unpack option-conditions, coerce booleans/ints, and reject dirty containers", () => {
    const eachRaw = {
      tbl: ["docs"],
      db: "aux",
      col: ["doc"],
      array_path: "  $.nested  ",
      max_results: "5",
      page_offset: 1n,
      where_clause: null,
    };
    expect(preprocessJsonEachInput(eachRaw, false)).toBe(INVALID_JSON_CORE_INPUT);
    const eachOnce = preprocessJsonEachInput(eachRaw, true);
    expect(eachOnce).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "  $.nested  ",
      limit: "5",
      offset: 1n,
    });
    expect(preprocessJsonEachInput(eachOnce, true)).toEqual(eachOnce);
    expect(JsonEachPostPreprocessSchema.parse(eachOnce)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 1,
    });
    expect(JsonEachCodeModeValidationSchema.parse(eachRaw)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 1,
    });

    const directEachRaw = {
      tbl: "docs",
      db: "aux",
      col: "doc",
      array_path: "  $.nested  ",
      max_results: 5,
      page_offset: -0,
      where_clause: null,
    };
    const directEachOnce = preprocessJsonEachDirectInput(directEachRaw);
    expect(preprocessJsonEachDirectInput(directEachOnce)).toEqual(directEachOnce);
    expect(JsonEachDirectPostPreprocessSchema.parse(directEachOnce)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 0,
    });
    expect(JsonEachValidationSchema.parse(directEachRaw)).toEqual({
      table: "aux.docs",
      column: "doc",
      path: "$.nested",
      limit: 5,
      offset: 0,
    });
    expect(
      JsonEachValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        max_results: "5",
      }).success,
    ).toBe(false);
    expect(
      JsonEachValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        page_offset: 1n,
      }).success,
    ).toBe(false);

    const eachSqlCond = JsonEachValidationSchema.parse({
      table: "docs",
      column: "tags",
      filter: "id <= 2",
    });
    expect(eachSqlCond).toMatchObject({
      table: "docs",
      column: "tags",
      whereClause: "id <= 2",
      limit: 100,
      offset: 0,
    });

    const directEachUnpacked = preprocessJsonEachInput({
      table: "docs",
      conditions: { col: "tags", jsonPath: "$.items" },
    });
    expect(
      JsonEachDirectPostPreprocessSchema.safeParse(directEachUnpacked).success,
    ).toBe(false);

    const eachUnpacked = preprocessJsonEachInput(
      {
        table: "docs",
        conditions: { col: "tags", jsonPath: "$.items" },
      },
      true,
    );
    expect(eachUnpacked).toEqual({
      table: "docs",
      column: "tags",
      path: "$.items",
    });

    const gaRaw = {
      tableName: ["events_tbl"],
      database: new Set(["main"]),
      valColumn: ["user_id"],
      group: ["event_type"],
      allowExpression: "yes",
      max_rows: "15",
      skip: 2n,
      where_clause: null,
    };
    expect(preprocessJsonGroupArrayInput(gaRaw, false)).toBe(
      INVALID_JSON_CORE_INPUT,
    );
    const gaOnce = preprocessJsonGroupArrayInput(gaRaw, true);
    expect(gaOnce).toEqual({
      table: "main.events_tbl",
      valueColumn: "user_id",
      groupByColumn: "event_type",
      allowExpressions: "yes",
      limit: "15",
      offset: 2n,
    });
    expect(preprocessJsonGroupArrayInput(gaOnce, true)).toEqual(gaOnce);
    expect(JsonGroupArrayPostPreprocessSchema.parse(gaOnce)).toEqual({
      table: "main.events_tbl",
      valueColumn: "user_id",
      groupByColumn: "event_type",
      allowExpressions: true,
      limit: 15,
      offset: 2,
    });
    expect(JsonGroupArrayCodeModeValidationSchema.parse(gaRaw)).toEqual({
      table: "main.events_tbl",
      valueColumn: "user_id",
      groupByColumn: "event_type",
      allowExpressions: true,
      limit: 15,
      offset: 2,
    });

    const gaBlankSchema = preprocessJsonGroupArrayInput({
      table: "events_tbl",
      schema: "   ",
      valueColumn: "user_id",
    });
    expect(gaBlankSchema).toEqual({
      table: "events_tbl",
      schema: "   ",
      valueColumn: "user_id",
    });
    expect(JsonGroupArrayValidationSchema.safeParse(gaBlankSchema).success).toBe(
      false,
    );

    const gaDirectLiteral = preprocessJsonGroupArrayDirectInput({
      schema: "events_tbl",
      table: "main",
      col: "user_id",
      allowExpressions: false,
      offset: -0,
    });
    expect(preprocessJsonGroupArrayDirectInput(gaDirectLiteral)).toEqual(
      gaDirectLiteral,
    );
    expect(JsonGroupArrayDirectPostPreprocessSchema.parse(gaDirectLiteral)).toEqual(
      {
        table: "events_tbl.main",
        valueColumn: "user_id",
        allowExpressions: false,
        limit: 100,
        offset: 0,
      },
    );
    expect(JsonGroupArrayValidationSchema.parse(gaDirectLiteral)).toEqual({
      table: "events_tbl.main",
      valueColumn: "user_id",
      allowExpressions: false,
      limit: 100,
      offset: 0,
    });
    expect(
      JsonGroupArrayValidationSchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        allowExpressions: "0",
      }).success,
    ).toBe(false);
    expect(
      JsonGroupArrayValidationSchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        limit: "5",
      }).success,
    ).toBe(false);
    expect(
      JsonGroupArrayValidationSchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        offset: 1n,
      }).success,
    ).toBe(false);

    const gaSwapped = preprocessJsonGroupArrayInput(
      {
        schema: "events_tbl",
        table: "main",
        col: "user_id",
        allowExpressions: "0",
        offset: -0,
      },
      true,
    );
    expect(JsonGroupArrayPostPreprocessSchema.parse(gaSwapped)).toEqual({
      table: "main.events_tbl",
      valueColumn: "user_id",
      allowExpressions: false,
      limit: 100,
      offset: 0,
    });
    expect(
      JsonGroupArrayCodeModeValidationSchema.parse({
        schema: "events_tbl",
        table: "main",
        col: "user_id",
        allowExpressions: "0",
        offset: -0,
      }),
    ).toEqual({
      table: "main.events_tbl",
      valueColumn: "user_id",
      allowExpressions: false,
      limit: 100,
      offset: 0,
    });

    const directGaUnpacked = preprocessJsonGroupArrayInput({
      table: "events_tbl",
      conditions: { col: "user_id", groupBy: "event_type", topK: "3" },
    });
    expect(
      JsonGroupArrayDirectPostPreprocessSchema.safeParse(directGaUnpacked).success,
    ).toBe(false);

    const gaUnpacked = preprocessJsonGroupArrayInput(
      {
        table: "events_tbl",
        conditions: { col: "user_id", groupBy: "event_type", topK: "3" },
      },
      true,
    );
    expect(JsonGroupArrayPostPreprocessSchema.parse(gaUnpacked)).toEqual({
      table: "events_tbl",
      valueColumn: "user_id",
      groupByColumn: "event_type",
      allowExpressions: false,
      limit: 3,
      offset: 0,
    });

    expect(
      JsonEachValidationSchema.safeParse({
        table: ["aux", "ext_docs"],
        column: "payload",
      }).success,
    ).toBe(false);
    expect(
      preprocessJsonEachInput(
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

    expect(
      preprocessJsonGroupArrayInput(
        new Map([
          ["table", "events_tbl"],
          ["valueColumn", "user_id"],
        ]),
      ),
    ).toBe(INVALID_JSON_CORE_INPUT);
    expect(
      preprocessJsonGroupArrayInput(
        new Map([
          ["table", "events_tbl"],
          ["valueColumn", "user_id"],
        ]),
        true,
      ),
    ).toEqual({
      table: "events_tbl",
      valueColumn: "user_id",
    });

    const condArr = [{ column: "id", operator: "=", value: 1 }];
    Object.defineProperty(condArr, "_rawConditionMap", {
      value: { id: 1 },
      enumerable: false,
    });
    const gaWithRaw = preprocessJsonGroupArrayInput({
      table: "events_tbl",
      valueColumn: "user_id",
      conditions: condArr,
    });
    expect(isRecord(gaWithRaw)).toBe(true);
    if (isRecord(gaWithRaw) && Array.isArray(gaWithRaw["conditions"])) {
      expect(Reflect.get(gaWithRaw["conditions"], "_rawConditionMap")).toEqual({
        id: 1,
      });
    }

    // Leading WHERE normalization and blank canonical precedence
    expect(
      JsonEachValidationSchema.parse({
        table: "docs_tbl",
        column: "doc",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    expect(
      JsonGroupArrayValidationSchema.parse({
        table: "events_tbl",
        valueColumn: "user_id",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");

    for (const blankEachOverride of [
      { table: "   ", tableName: "docs_tbl", column: "doc" },
      { table: "docs_tbl", schema: "   ", db: "main", column: "doc" },
      { table: "docs_tbl", column: "   ", col: "doc" },
      { table: "docs_tbl", column: "doc", conditions: [], filter: { id: 1 } },
      { table: "docs_tbl", column: "doc", whereClause: "   ", where: "id = 1" },
      { table: "docs_tbl", column: "doc", whereClause: "WHERE" },
      { table: "docs_tbl", column: "doc", conditions: "WHERE" },
      { table: "docs_tbl", column: "doc", conditions: "id > 1", whereClause: "   " },
      { table: "docs_tbl", column: "doc", conditions: "   ", whereClause: "id < 5" },
    ]) {
      expect(JsonEachValidationSchema.safeParse(blankEachOverride).success).toBe(
        false,
      );
    }

    for (const blankGaOverride of [
      { table: "   ", tableName: "events_tbl", valueColumn: "user_id" },
      { table: "events_tbl", schema: "   ", db: "main", valueColumn: "user_id" },
      { table: "events_tbl", valueColumn: "   ", col: "user_id" },
      { table: "events_tbl", valueColumn: "user_id", groupByColumn: "   ", groupBy: "event_type" },
      { table: "events_tbl", valueColumn: "user_id", conditions: [], filter: { id: 1 } },
      { table: "events_tbl", valueColumn: "user_id", whereClause: "   ", where: "id = 1" },
      { table: "events_tbl", valueColumn: "user_id", whereClause: "WHERE" },
      { table: "events_tbl", valueColumn: "user_id", conditions: "WHERE" },
      { table: "events_tbl", valueColumn: "user_id", conditions: "id > 1", whereClause: "   " },
      { table: "events_tbl", valueColumn: "user_id", conditions: "   ", whereClause: "id < 5" },
    ]) {
      expect(
        JsonGroupArrayValidationSchema.safeParse(blankGaOverride).success,
      ).toBe(false);
    }
    expect(
      JsonGroupArrayCodeModeValidationSchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        whereClause: "WHERE",
      }).success,
    ).toBe(false);
    expect(
      JsonGroupArrayCodeModeValidationSchema.safeParse({
        table: "events_tbl",
        valueColumn: "user_id",
        conditions: "WHERE",
      }).success,
    ).toBe(false);

    const sym = Symbol("extra");
    const dirtyArr = Object.assign(["events_tbl"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["user_id"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["id", 1]]), { [sym]: 1 });
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const nonEnumProto = Object.defineProperty(
      { table: "events_tbl", valueColumn: "user_id", column: "doc" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "events_tbl", valueColumn: "user_id", column: "doc" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "events_tbl", valueColumn: "user_id", column: "doc" },
      "prototype",
      { value: 1, enumerable: false },
    );
    class CustomInput {
      table = "events_tbl";
      column = "doc";
      valueColumn = "user_id";
    }
    const cyclicTop: Record<string, unknown> = {
      table: "events_tbl",
      column: "doc",
      valueColumn: "user_id",
    };
    cyclicTop["extra"] = cyclicTop;
    const cyclicCond: Record<string, unknown> = { id: 1 };
    cyclicCond["self"] = cyclicCond;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);

    for (const bad of [
      null,
      undefined,
      [],
      "events_tbl",
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomInput(),
      Object.create({ table: "events_tbl", valueColumn: "user_id" }),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      { [sym]: 1 },
      { table: "events_tbl", valueColumn: "user_id", constructor: 1 },
      { table: "events_tbl", valueColumn: "user_id", prototype: 1 },
      protoObj,
      { table: dirtyArr, valueColumn: "user_id" },
      { table: "events_tbl", valueColumn: dirtySet },
      { table: "events_tbl", valueColumn: new Set(["user_id"]) },
      { table: "events_tbl", valueColumn: "user_id", conditions: dirtyMap },
      { table: "events_tbl", valueColumn: "user_id", conditions: new Map([["id", 1]]) },
      { table: "events_tbl", valueColumn: "user_id", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
      { table: "events_tbl", valueColumn: "user_id", conditions: cyclicCond },
      { table: "events_tbl", valueColumn: "user_id", conditions: cyclicArr },
      { table: "events_tbl", valueColumn: "user_id", conditions: new Array(2) },
      { table: "events_tbl", valueColumn: "user_id", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] },
      { table: "events_tbl", valueColumn: "user_id", allowExpressions: {} },
      { table: "events_tbl", valueColumn: "user_id", limit: {} },
    ]) {
      expect(preprocessJsonGroupArrayInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      const res = JsonGroupArrayValidationSchema.safeParse(bad);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badEach of [
      null,
      undefined,
      [],
      "docs_tbl",
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new WeakSet(),
      new Uint8Array([1]),
      new Int32Array([1]),
      new CustomInput(),
      Object.create({ table: "docs_tbl", column: "doc" }),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      protoObj,
      { [sym]: 1 },
      { table: "docs_tbl", column: "doc", constructor: 1 },
      { table: "docs_tbl", column: "doc", prototype: 1 },
      { table: dirtyArr, column: "doc" },
      { table: "docs_tbl", column: new Set(["doc"]) },
      { table: "docs_tbl", column: "doc", path: dirtySet },
      { table: "docs_tbl", column: "doc", conditions: dirtyMap },
      { table: "docs_tbl", column: "doc", conditions: new Map([["id", 1]]) },
      { table: "docs_tbl", column: "doc", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
      { table: "docs_tbl", column: "doc", conditions: cyclicCond },
      { table: "docs_tbl", column: "doc", conditions: cyclicArr },
      { table: "docs_tbl", column: "doc", conditions: new Array(2) },
      { table: "docs_tbl", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] },
    ]) {
      expect(preprocessJsonEachInput(badEach)).toBe(INVALID_JSON_CORE_INPUT);
      const res = JsonEachValidationSchema.safeParse(badEach);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badEachCleanArr of [
      { table: ["docs_tbl"], column: "doc" },
      { table: "docs_tbl", column: "doc", path: ["$.nested"] },
      { table: "docs_tbl", column: "doc", limit: "5" },
      { table: "docs_tbl", column: "doc", offset: "1" },
    ]) {
      const res = JsonEachValidationSchema.safeParse(badEachCleanArr);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    // Code Mode validation must also reject cycles and nested forbidden keys cleanly without symbol leaks
    for (const badCm of [
      cyclicTop,
      cyclicArr,
      { table: "events_tbl", valueColumn: "user_id", column: "doc", conditions: cyclicCond },
      { table: "events_tbl", valueColumn: "user_id", column: "doc", conditions: cyclicArr },
      { table: "events_tbl", valueColumn: "user_id", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] },
    ]) {
      const eachCmRes = JsonEachCodeModeValidationSchema.safeParse(badCm);
      expect(eachCmRes.success).toBe(false);
      if (!eachCmRes.success) {
        expect(eachCmRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      const gaCmRes = JsonGroupArrayCodeModeValidationSchema.safeParse(badCm);
      expect(gaCmRes.success).toBe(false);
      if (!gaCmRes.success) {
        expect(gaCmRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badGaValues of [
      { table: ["events_tbl"], valueColumn: "user_id" },
      { table: "events_tbl", valueColumn: "user_id", conditions: [] },
      { table: "events_tbl", valueColumn: "user_id", whereClause: "   " },
      { table: "events_tbl", valueColumn: "user_id", groupByColumn: "   " },
      { table: "events_tbl", valueColumn: "user_id", allowExpressions: "" },
      {
        table: "events_tbl",
        valueColumn: "user_id",
        allowExpressions: "invalid",
      },
      { table: "events_tbl", valueColumn: "user_id", limit: 0 },
      { table: "events_tbl", valueColumn: "user_id", limit: 10001 },
      { table: "events_tbl", valueColumn: "user_id", limit: 2.5 },
      { table: "events_tbl", valueColumn: "user_id", limit: "" },
      { table: "events_tbl", valueColumn: "user_id", limit: "0x10" },
      { table: "events_tbl", valueColumn: "user_id", offset: -1 },
      { table: "events_tbl", valueColumn: "user_id", offset: 1.5 },
      { table: "events_tbl", valueColumn: "user_id", unknownExtra: 1 },
    ]) {
      expect(JsonGroupArrayValidationSchema.safeParse(badGaValues).success).toBe(
        false,
      );
    }

    for (const badTuple of [
      [],
      new Set(),
      cyclicArr,
      Object.assign(["docs_tbl", "doc"], { extra: 1 }),
      { table: Object.assign(new Set(["docs_tbl", "doc"]), { extra: 1 }) },
      Object.assign(new Map([["table", "docs_tbl"]]), { [sym]: 1 }),
      new Set([new Date()]),
      protoObj,
    ]) {
      expect(unwrapCleanJsonTupleOrMap(badTuple, "each")).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(unwrapCleanJsonTupleOrMap(badTuple, "groupArray")).toBe(
        INVALID_JSON_CORE_INPUT,
      );
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E sqlite_json_each & sqlite_json_group_array (%s)",
  (backend) => {
    it("enforces live MCP schemas, executes happy paths/edge cases/domain errors, and maintains Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedPart9Fixtures(adapter, backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. Live tools/list JSON Schema audit
        const listed = await pair.client.listTools();
        for (const toolName of [
          "sqlite_json_each",
          "sqlite_json_group_array",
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
          "sqlite_json_each",
          "sqlite_json_group_array",
        ] as const) {
          const emptyRes = extractToolPayload(
            await pair.client.callTool({ name: toolName, arguments: {} }),
          );
          expect(emptyRes).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });

          const strictRes = await pair.client.callTool({
            name: toolName,
            arguments: { table: "docs_tbl", bogusParam: true },
          });
          expect(strictRes.isError).toBe(true);
          expect(extractToolPayload(strictRes)).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });
        }

        // 3. sqlite_json_each happy paths & edge cases
        const eachNested = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.nested.level1",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(eachNested).toMatchObject({
          success: true,
          rowCount: 1,
          elements: [
            { row_id: 1, key: "level2", value: "deep", type: "text" },
          ],
        });

        const eachTypes = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              tableName: "docs_tbl",
              col: "doc",
              where: "id = 1",
              maxResults: 6,
            },
          }),
        );
        expect(eachTypes["success"]).toBe(true);
        expect(eachTypes["elements"]).toEqual([
          { row_id: 1, key: "title", value: "First", type: "text" },
          { row_id: 1, key: "active", value: true, type: "true" },
          { row_id: 1, key: "disabled", value: false, type: "false" },
          { row_id: 1, key: "empty", value: null, type: "null" },
          {
            row_id: 1,
            key: "nested",
            value: { level1: { level2: "deep" } },
            type: "object",
          },
          { row_id: 1, key: "big", value: "9007199254740993", type: "text" },
        ]);

        const eachBigIntRow = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "docs_tbl",
              column: "doc",
              path: "$.bigNum",
              conditions: [{ column: "category", operator: "=", value: "big" }],
            },
          }),
        );
        expect(eachBigIntRow).toMatchObject({
          success: true,
          rowCount: 1,
          elements: [
            {
              row_id: "9007199254740995",
              key: null,
              value: "-9007199254740995",
              type: "integer",
            },
          ],
        });

        const eachLastArray = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              tbl: "docs_tbl",
              field: "tags",
              array_path: "$[#-1]",
              whereClause: "id = 2",
              limit: 2,
              offset: 0,
            },
          }),
        );
        expect(eachLastArray).toMatchObject({
          success: true,
          rowCount: 1,
          elements: [{ row_id: 2, key: null, value: "gamma", type: "text" }],
        });

        // STRICT table JSONB blob + generated column + dot.docs + WITHOUT ROWID + view + aux DB
        const eachJsonb = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "strict_docs",
              column: "doc_blob",
              path: "$.items",
            },
          }),
        );
        expect(eachJsonb).toMatchObject({
          success: true,
          rowCount: 1,
          elements: [{ row_id: 1, key: 0, value: "b1", type: "text" }],
        });

        const eachGenCol = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: { table: "strict_docs", column: "gen_col" },
          }),
        );
        expect(eachGenCol).toMatchObject({
          success: true,
          rowCount: 2,
          elements: [
            { row_id: 1, key: 0, value: 1, type: "integer" },
            { row_id: 1, key: 1, value: 2, type: "integer" },
          ],
        });

        const eachWithoutRowid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: { table: "kv_without_rowid", column: "payload" },
          }),
        );
        expect(eachWithoutRowid).toMatchObject({
          success: true,
          rowCount: 2,
          elements: [
            { key: "a", value: 1, type: "integer" },
            { key: "tags", value: ["x", "y"], type: "array" },
          ],
        });
        expect(
          Array.isArray(eachWithoutRowid["elements"]) &&
            eachWithoutRowid["elements"].every(
              (el) => isRecord(el) && !Object.hasOwn(el, "row_id"),
            ),
        ).toBe(true);

        const eachView = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "v_docs_alpha",
              column: "tags",
              limit: 2,
              offset: 1,
            },
          }),
        );
        expect(eachView).toMatchObject({
          success: true,
          rowCount: 2,
          elements: [
            { key: 1, value: "json", type: "text" },
            { key: 0, value: "alpha", type: "text" },
          ],
        });
        expect(
          Array.isArray(eachView["elements"]) &&
            eachView["elements"].every(
              (el) => isRecord(el) && !Object.hasOwn(el, "row_id"),
            ),
        ).toBe(true);

        const eachDotAndAux = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              schema: "aux",
              table: "ext_docs",
              column: "payload",
              path: "$.items",
            },
          }),
        );
        expect(eachDotAndAux).toMatchObject({
          success: true,
          rowCount: 1,
          elements: [{ row_id: 1, key: 0, value: "aux1", type: "text" }],
        });

        const eachDotted = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "dot.docs",
              column: "my.col",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(eachDotted).toMatchObject({
          success: true,
          rowCount: 2,
          elements: [
            { row_id: 1, key: "a", value: 1, type: "integer" },
            { row_id: 1, key: "b", value: 2, type: "integer" },
          ],
        });

        // 4. sqlite_json_group_array happy paths & edge cases
        const gaGrouped = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              tableName: "events_tbl",
              valColumn: "user_id",
              groupBy: "event_type",
              conditions: [
                { column: "event_type", operator: "IN", value: ["click", "login"] },
              ],
            },
          }),
        );
        expect(gaGrouped).toMatchObject({
          success: true,
          rowCount: 2,
          rows: [
            { event_type: "click", array_result: [10, 30, 50] },
            { event_type: "login", array_result: [20] },
          ],
        });

        const gaExpressions = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "events_tbl",
              column: "json_extract(meta, '$.author')",
              groupColumn: "json_extract(meta, '$.kind')",
              allowExpression: true,
              conditions: [{ column: "id", operator: "<=", value: 3 }],
              limit: 2,
              offset: 1,
            },
          }),
        );
        expect(gaExpressions).toMatchObject({
          success: true,
          rowCount: 2,
          rows: [
            { group_val: "article", array_result: ["Bob"] },
            { group_val: "video", array_result: ["Carol"] },
          ],
        });

        const gaAux = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              db: "aux",
              table: "ext_docs",
              valueColumn: "id",
              groupByColumn: "grp",
            },
          }),
        );
        expect(gaAux).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ grp: "A", array_result: [1, 2] }],
        });

        const gaDotted = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "dot.docs",
              valueColumn: "my.col",
              groupByColumn: "dot.docs.cat",
            },
          }),
        );
        expect(gaDotted).toMatchObject({
          success: true,
          rowCount: 2,
          rows: [
            { cat: "g1", array_result: ['{"a":1,"b":2}', '{"c":3}'] },
            { cat: "g2", array_result: ['{"d":4}'] },
          ],
        });

        const gaEmptyFilter = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "events_tbl",
              valueColumn: "user_id",
              where: "event_type = 'none'",
            },
          }),
        );
        expect(gaEmptyFilter).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ array_result: [] }],
        });

        const gaJsonbBlobVal = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "strict_docs",
              valueColumn: "doc_blob",
            },
          }),
        );
        expect(gaJsonbBlobVal).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ array_result: [{ items: ["b1"], author: "Zoe" }] }],
        });

        // Shadowed rowid columns on tables and views, unshadowed _rowid_, and quoted column names containing 'rowid'
        const eachShadowedRowid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_each",
            arguments: {
              table: "shadowed_rowid_docs",
              column: "doc",
              path: "$.items",
            },
          }),
        );
        expect(eachShadowedRowid).toMatchObject({
          success: true,
          rowCount: 2,
          elements: [
            { row_id: 1, key: 0, value: 10, type: "integer" },
            { row_id: 2, key: 0, value: 20, type: "integer" },
          ],
        });

        const gaShadowedRowidVal = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "shadowed_rowid_docs",
              valueColumn: "rowid",
              groupByColumn: "grp",
            },
          }),
        );
        expect(gaShadowedRowidVal).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ grp: "g1", array_result: ["r-one", "r-two"] }],
        });

        const gaShadowedRowidExpr = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "shadowed_rowid_docs",
              valueColumn: "UPPER(rowid)",
              groupByColumn: "rowid",
              allowExpressions: true,
            },
          }),
        );
        expect(gaShadowedRowidExpr).toMatchObject({
          success: true,
          rowCount: 2,
          rows: [
            { group_val: "r-one", array_result: ["R-ONE"] },
            { group_val: "r-two", array_result: ["R-TWO"] },
          ],
        });

        const gaUnshadowedOid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "shadowed_rowid_docs",
              valueColumn: "oid",
            },
          }),
        );
        expect(gaUnshadowedOid).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ array_result: [1, 2] }],
        });

        const gaViewShadowedRowid = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "v_shadowed_rowid",
              valueColumn: "rowid",
              groupByColumn: "category",
            },
          }),
        );
        expect(gaViewShadowedRowid).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ category: "alpha", array_result: [1, 2] }],
        });

        const gaWithoutRowidQuotedName = extractToolPayload(
          await pair.client.callTool({
            name: "sqlite_json_group_array",
            arguments: {
              table: "kv_quoted_rowid_col",
              valueColumn: 'json_extract("my rowid", \'$.val\')',
              allowExpressions: true,
            },
          }),
        );
        expect(gaWithoutRowidQuotedName).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ array_result: [7] }],
        });

        // 5. Domain & validation errors
        const negativeCases = [
          {
            tool: "sqlite_json_each" as const,
            args: { table: "missing_tbl", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "missing_col" },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: {
              table: "kv_without_rowid",
              column: "payload",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", whereClause: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              whereClause: "1=1; DROP TABLE docs_tbl",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "missing_tbl", valueColumn: "user_id" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "missing_col" },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "json_extract(meta, '$.author')",
              allowExpressions: false,
            },
            code: "INVALID_IDENTIFIER",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "COUNT(*)",
              allowExpressions: true,
            },
            code: "INVALID_EXPRESSION",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "(SELECT 1)",
              allowExpressions: true,
            },
            code: "INVALID_EXPRESSION",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              groupByColumn: "COUNT(*)",
              allowExpressions: true,
            },
            code: "INVALID_EXPRESSION",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              groupByColumn: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              whereClause: "1=1; DROP TABLE events_tbl",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "strict_docs",
              valueColumn: "id",
              groupByColumn: "doc_blob",
            },
            code: "JSON_PARSE_ERROR",
          },
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl.doc" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { column: "docs_tbl.doc" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl.doc", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { schema: "docs_tbl", table: "main", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl.main", column: "doc" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "aux", column: "ext_docs", path: "payload" },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: ["aux", "ext_docs"], column: "payload" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", limit: 0 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", limit: 10001 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", limit: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", offset: -1 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", offset: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", offset: 1e22 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", conditions: [] },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", conditions: {} },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", conditions: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", schema: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl.user_id" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { valueColumn: "events_tbl.user_id" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl.user_id", valueColumn: "user_id" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              schema: "events_tbl",
              table: "main",
              valueColumn: "user_id",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl.main", valueColumn: "user_id" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "aux", valueColumn: "ext_docs", groupByColumn: "id" },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", limit: 0 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", limit: 10001 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", limit: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", offset: -1 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", offset: 1.5 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", offset: 1e22 },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", conditions: [] },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", conditions: {} },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", conditions: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", schema: "   " },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: ["aux", "ext_docs"], valueColumn: "payload" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_each" as const,
            args: {
              table: "docs_tbl",
              conditions: { col: "tags", jsonPath: "$.items" },
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              conditions: { col: "user_id", groupBy: "event_type" },
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", path: '["$.nested"]' },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", limit: "2" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", whereClause: "WHERE" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: { table: "docs_tbl", column: "doc", conditions: "WHERE" },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_each" as const,
            args: {
              table: "docs_tbl",
              column: "doc",
              conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: { table: "events_tbl", valueColumn: "user_id", limit: "5" },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              allowExpressions: "0",
            },
            code: "VALIDATION_ERROR",
            wireTypeMismatch: true,
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              whereClause: "WHERE",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              conditions: "WHERE",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_group_array" as const,
            args: {
              table: "events_tbl",
              valueColumn: "user_id",
              conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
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

        for (const badPath of [
          "",
          "   ",
          "missing_dollar",
          "$.a[*]",
          "$[-1]",
          "$[#]",
        ]) {
          const res = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_each",
              arguments: {
                table: "docs_tbl",
                column: "doc",
                path: badPath,
              },
            }),
          );
          expect(res).toMatchObject({
            success: false,
            code: "INVALID_JSON_PATH",
          });
        }

        if (backend === "native") {
          const ftsEach = extractToolPayload(
            await pair.client.callTool({
              name: "sqlite_json_each",
              arguments: {
                table: "fts_docs",
                column: "body",
                path: "$.items",
              },
            }),
          );
          expect(ftsEach).toMatchObject({
            success: true,
            rowCount: 1,
            elements: [{ key: 0, value: 1, type: "integer" }],
          });
        }

        // 6. Direct handler container safety & Code Mode parity
        const tools = adapter.getToolDefinitions();
        const eachTool = tools.find((t) => t.name === "sqlite_json_each");
        const gaTool = tools.find((t) => t.name === "sqlite_json_group_array");
        expect(eachTool).toBeDefined();
        expect(gaTool).toBeDefined();

        const ctx: RequestContext = {
          timestamp: new Date(),
          requestId: "part9-direct-ctx",
        };
        if (eachTool && gaTool) {
          const dirtyEachTuple = await eachTool.handler(
            Object.assign(["docs_tbl", "doc"], { extra: 1 }),
            { ...ctx, isCodeMode: true },
          );
          expect(dirtyEachTuple).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const dirtyGaTuple = await gaTool.handler(
            Object.assign(["events_tbl", "user_id"], { extra: 1 }),
            { ...ctx, isCodeMode: true },
          );
          expect(dirtyGaTuple).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const directEachTupleErr = await eachTool.handler(
            ["docs_tbl", "doc", "$.nested.level1", { id: 1 }],
            ctx,
          );
          expect(directEachTupleErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const directEachDottedMapErr = await eachTool.handler(
            {
              table: "docs_tbl.doc",
              column: "$.nested.level1",
              conditions: new Map([["id", 1]]),
            },
            ctx,
          );
          expect(directEachDottedMapErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const cleanEachTuple = await eachTool.handler(
            ["docs_tbl", "doc", "$.nested.level1", { id: 1 }],
            { ...ctx, isCodeMode: true },
          );
          expect(cleanEachTuple).toEqual({
            success: true,
            rowCount: 1,
            elements: [
              { row_id: 1, key: "level2", value: "deep", type: "text" },
            ],
          });

          const codeModeEachDottedMap = await eachTool.handler(
            {
              table: "docs_tbl.doc",
              column: "$.nested.level1",
              conditions: new Map([["id", 1]]),
            },
            { ...ctx, isCodeMode: true },
          );
          expect(codeModeEachDottedMap).toEqual({
            success: true,
            rowCount: 1,
            elements: [
              { row_id: 1, key: "level2", value: "deep", type: "text" },
            ],
          });

          const directGaTupleErr = await gaTool.handler(
            ["events_tbl", "user_id", "event_type", { id: 1 }],
            ctx,
          );
          expect(directGaTupleErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const directGaDottedMapErr = await gaTool.handler(
            {
              table: "events_tbl.user_id",
              valueColumn: "event_type",
              conditions: new Map([["id", 1]]),
            },
            ctx,
          );
          expect(directGaDottedMapErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
          });

          const cleanGaTuple = await gaTool.handler(
            ["events_tbl", "user_id", "event_type", { id: 1 }],
            { ...ctx, isCodeMode: true },
          );
          expect(cleanGaTuple).toEqual({
            success: true,
            rowCount: 1,
            rows: [{ event_type: "click", array_result: [10] }],
          });

          const codeModeGaDottedMap = await gaTool.handler(
            {
              table: "events_tbl.user_id",
              valueColumn: "event_type",
              conditions: new Map([["id", 1]]),
            },
            { ...ctx, isCodeMode: true },
          );
          expect(codeModeGaDottedMap).toEqual({
            success: true,
            rowCount: 1,
            rows: [{ event_type: "click", array_result: [10] }],
          });

          // Direct MCP must reject Set/Map and single-element Array container shorthands
          for (const directGatedEach of [
            { table: ["docs_tbl"], column: "doc", path: "$.nested.level1", conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "docs_tbl", column: new Set(["doc"]), path: "$.nested.level1", conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "docs_tbl", column: "doc", path: new Set(["$.nested.level1"]), conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "docs_tbl", column: "doc", path: "$.nested.level1", conditions: new Map([["id", 1]]) },
            { table: "docs_tbl", column: "doc", path: "$.nested.level1", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
          ]) {
            expect(await eachTool.handler(directGatedEach, ctx)).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
            });
            expect(
              await eachTool.handler(directGatedEach, {
                ...ctx,
                isCodeMode: true,
              }),
            ).toEqual({
              success: true,
              rowCount: 1,
              elements: [
                { row_id: 1, key: "level2", value: "deep", type: "text" },
              ],
            });
          }

          for (const directGatedGa of [
            { table: ["events_tbl"], valueColumn: "user_id", groupByColumn: "event_type", conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "events_tbl", valueColumn: new Set(["user_id"]), groupByColumn: "event_type", conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "events_tbl", valueColumn: "user_id", groupByColumn: new Set(["event_type"]), conditions: [{ column: "id", operator: "=", value: 1 }] },
            { table: "events_tbl", valueColumn: "user_id", groupByColumn: "event_type", conditions: new Map([["id", 1]]) },
            { table: "events_tbl", valueColumn: "user_id", groupByColumn: "event_type", conditions: new Set([{ column: "id", operator: "=", value: 1 }]) },
            { table: "events_tbl", valueColumn: "user_id", groupByColumn: "event_type", whereClause: ["id = 1"] },
          ]) {
            expect(await gaTool.handler(directGatedGa, ctx)).toMatchObject({
              success: false,
              code: "VALIDATION_ERROR",
            });
            expect(
              await gaTool.handler(directGatedGa, {
                ...ctx,
                isCodeMode: true,
              }),
            ).toEqual({
              success: true,
              rowCount: 1,
              rows: [{ event_type: "click", array_result: [10] }],
            });
          }
        }

        const api = createSqliteApi(tools);
        const cmEach = await api.json.each(
          "docs_tbl",
          "doc",
          "$.nested.level1",
          { id: 1 },
        );
        expect(cmEach).toEqual({
          success: true,
          rowCount: 1,
          elements: [
            { row_id: 1, key: "level2", value: "deep", type: "text" },
          ],
        });

        const cmEachDotted = await api.json.each(
          "docs_tbl.doc",
          "$.nested.level1",
          { id: 1 },
        );
        expect(cmEachDotted).toEqual({
          success: true,
          rowCount: 1,
          elements: [
            { row_id: 1, key: "level2", value: "deep", type: "text" },
          ],
        });

        const cmEachSwapped = await api.json.each(
          "docs_tbl",
          "main",
          "doc",
          "$.nested.level1",
          { id: 1 },
        );
        expect(cmEachSwapped).toEqual({
          success: true,
          rowCount: 1,
          elements: [
            { row_id: 1, key: "level2", value: "deep", type: "text" },
          ],
        });

        const cmEachAux = await api.json.each("aux", "ext_docs", "payload", "$.items");
        expect(cmEachAux).toEqual({
          success: true,
          rowCount: 1,
          elements: [{ row_id: 1, key: 0, value: "aux1", type: "text" }],
        });

        const cmGa = await api.json.groupArray(
          "events_tbl",
          "user_id",
          "event_type",
          [{ column: "event_type", operator: "IN", value: ["click", "login"] }],
        );
        expect(cmGa).toEqual({
          success: true,
          rowCount: 2,
          rows: [
            { event_type: "click", array_result: [10, 30, 50] },
            { event_type: "login", array_result: [20] },
          ],
        });

        const cmGaDotted = await api.json.groupArray(
          "events_tbl.user_id",
          "event_type",
          { id: 1 },
        );
        expect(cmGaDotted).toEqual({
          success: true,
          rowCount: 1,
          rows: [{ event_type: "click", array_result: [10] }],
        });

        const cmGaSwapped = await api.json.groupArray(
          "events_tbl",
          "main",
          "user_id",
          "event_type",
        );
        expect(cmGaSwapped).toMatchObject({
          success: true,
          rowCount: 3,
        });

        const cmGaAux = await api.json.groupArray("aux", "ext_docs", "id", "grp");
        expect(cmGaAux).toEqual({
          success: true,
          rowCount: 1,
          rows: [{ grp: "A", array_result: [1, 2] }],
        });

        const cmEachCoerced = await api.json.each({
          tbl: "docs_tbl",
          field: "tags",
          array_path: '["$[#-1]"]',
          whereClause: "id = 2",
          limit: "2",
          offset: 0n,
        });
        expect(cmEachCoerced).toEqual({
          success: true,
          rowCount: 1,
          elements: [{ row_id: 2, key: null, value: "gamma", type: "text" }],
        });

        const cmGaCoerced = await api.json.groupArray({
          table: "events_tbl",
          valueColumn: "user_id",
          groupByColumn: "event_type",
          allowExpressions: "0",
          limit: "1",
          offset: 0n,
        });
        expect(cmGaCoerced).toMatchObject({
          success: true,
          rowCount: 1,
          rows: [{ event_type: "click", array_result: [10] }],
        });

        if (eachTool && gaTool) {
          for (const badDirectObj of [
            { table: "docs_tbl", column: "doc", constructor: 1 },
            { table: "docs_tbl", column: "doc", conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }] },
            new Date(),
          ]) {
            const eachDirectErr = (await eachTool.handler(badDirectObj, ctx)) as Record<string, unknown>;
            expect(eachDirectErr["success"]).toBe(false);
            expect(eachDirectErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(eachDirectErr["error"] ?? "")).not.toMatch(/received symbol/i);

            const gaDirectErr = (await gaTool.handler(
              badDirectObj instanceof Date
                ? badDirectObj
                : { ...badDirectObj, valueColumn: "user_id" },
              ctx,
            )) as Record<string, unknown>;
            expect(gaDirectErr["success"]).toBe(false);
            expect(gaDirectErr["code"]).toBe("VALIDATION_ERROR");
            expect(String(gaDirectErr["error"] ?? "")).not.toMatch(/received symbol/i);
          }
        }
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
