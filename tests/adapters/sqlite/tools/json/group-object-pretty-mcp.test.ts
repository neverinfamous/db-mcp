/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM parity, and Code Mode parity tests for `sqlite_json_group_object`
 * and `sqlite_json_pretty`.
 */

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonGroupObjectCodeModeValidationSchema,
  JsonGroupObjectDirectPostPreprocessSchema,
  JsonGroupObjectPostPreprocessSchema,
  JsonGroupObjectSchema,
  JsonGroupObjectValidationSchema,
  JsonPrettyCodeModeValidationSchema,
  JsonPrettyDirectPostPreprocessSchema,
  JsonPrettyPostPreprocessSchema,
  JsonPrettySchema,
  JsonPrettyValidationSchema,
  preprocessJsonGroupObjectDirectInput,
  preprocessJsonGroupObjectInput,
  preprocessJsonPrettyDirectInput,
  preprocessJsonPrettyInput,
  unwrapCleanJsonTupleOrMap,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function expectRecord(val: unknown): Record<string, unknown> {
  if (!isRecord(val)) {
    throw new Error(`Expected record payload, received ${typeof val}`);
  }
  return val;
}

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
    name: "json-part10-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({
    name: "json-part10-client",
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

async function seedPart10Fixtures(adapter: SqliteAdapterType): Promise<void> {
  await adapter.executeWriteQuery(`
    CREATE TABLE items_tbl (
      id INTEGER PRIMARY KEY,
      category TEXT NOT NULL,
      name TEXT NOT NULL,
      price REAL NOT NULL,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO items_tbl (id, category, name, price, doc) VALUES
      (1, 'tech', 'Keyboard', 99.5, '{"title":"Keyboard","tier":"pro"}'),
      (2, 'tech', 'Mouse', 49.5, '{"title":"Mouse","tier":"std"}'),
      (3, 'office', 'Desk', 300.0, '{"title":"Desk","tier":"pro"}'),
      (4, 'office', 'Chair', 200.0, '{"title":"Chair","tier":"std"}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE "dot.items" (
      id INTEGER PRIMARY KEY,
      "k.name" TEXT NOT NULL,
      val INTEGER NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO "dot.items" (id, "k.name", val) VALUES
      (1, 'alpha', 10),
      (2, 'beta', 20);
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE kv_without_rowid (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL,
      grp TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO kv_without_rowid (k, v, grp) VALUES
      ('k1', 'v1', 'g1'),
      ('k2', 'v2', 'g1'),
      ('k3', 'v3', 'g2');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE strict_jsonb_tbl (
      id INTEGER PRIMARY KEY,
      big_id INTEGER NOT NULL,
      label TEXT NOT NULL,
      doc_blob BLOB NOT NULL,
      gen_tier TEXT GENERATED ALWAYS AS (json_extract(doc_blob, '$.tier')) VIRTUAL
    ) STRICT;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO strict_jsonb_tbl (id, big_id, label, doc_blob) VALUES
      (1, 9007199254740993, 'big_pos', jsonb('{"tier":"gold","n":9007199254740993}')),
      (2, -9007199254740995, 'big_neg', jsonb('{"tier":"silver","n":-9007199254740995}'));
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE shadow_alias_tbl (
      id INTEGER PRIMARY KEY,
      object_result TEXT NOT NULL,
      group_key TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO shadow_alias_tbl (id, object_result, group_key) VALUES
      (1, 'v_one', 'gk1'),
      (2, 'v_two', 'gk1');
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW items_view AS
    SELECT id, category, name, price FROM items_tbl;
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
    CREATE TABLE aux.aux_items (
      id INTEGER PRIMARY KEY,
      k TEXT NOT NULL,
      v INTEGER NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux.aux_items (id, k, v) VALUES (1, 'ax1', 11), (2, 'ax2', 22);
  `);
}

afterEach(() => {
  clearToolScopes();
});

describe("Dual-Schema JSON Schema & tools/list Invariants (Part 10)", () => {
  it("exports pure strict ZodObjects for JsonGroupObjectSchema and JsonPrettySchema with zero defaults/nulls and full descriptions", () => {
    const groupObjJson = getJsonSchemaRecord(JsonGroupObjectSchema);
    expect(groupObjJson["type"]).toBe("object");
    expect(groupObjJson["additionalProperties"]).toBe(false);
    expect(
      groupObjJson["required"] === undefined ||
        (Array.isArray(groupObjJson["required"]) &&
          groupObjJson["required"].length === 0),
    ).toBe(true);
    expect(collectSchemaKeys(groupObjJson, "default")).toEqual([]);
    expect(hasNullTypeNode(groupObjJson)).toBe(false);

    const groupObjProps = getPropertiesMap(groupObjJson);
    const expectedGroupObjProps = [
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
      "keyColumn",
      "key_column",
      "key",
      "keyCol",
      "key_col",
      "keyColumnName",
      "key_column_name",
      "valueColumn",
      "value_column",
      "value",
      "valColumn",
      "val_column",
      "valueCol",
      "value_col",
      "valueColumnName",
      "value_column_name",
      "column",
      "columnName",
      "column_name",
      "col",
      "field",
      "groupByColumn",
      "group_by_column",
      "groupBy",
      "group_by",
      "groupColumn",
      "group_column",
      "group",
      "aggregateFunction",
      "aggregate_function",
      "aggregate",
      "agg",
      "aggFunction",
      "agg_function",
      "allowExpressions",
      "allow_expressions",
      "allowExpression",
      "allow_expression",
      "expressions",
      "rawExpression",
      "raw_expression",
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
    ];
    for (const propName of expectedGroupObjProps) {
      const prop = groupObjProps[propName];
      expect(prop, `Missing schema prop: ${propName}`).toBeDefined();
      expect(typeof prop?.["description"]).toBe("string");
      expect(String(prop?.["description"]).trim().length).toBeGreaterThan(0);
    }

    const prettyJson = getJsonSchemaRecord(JsonPrettySchema);
    expect(prettyJson["type"]).toBe("object");
    expect(prettyJson["additionalProperties"]).toBe(false);
    expect(
      prettyJson["required"] === undefined ||
        (Array.isArray(prettyJson["required"]) &&
          prettyJson["required"].length === 0),
    ).toBe(true);
    expect(collectSchemaKeys(prettyJson, "default")).toEqual([]);
    expect(hasNullTypeNode(prettyJson)).toBe(false);

    const prettyProps = getPropertiesMap(prettyJson);
    for (const propName of [
      "json",
      "data",
      "value",
      "text",
      "str",
      "input",
      "doc",
      "document",
    ]) {
      const prop = prettyProps[propName];
      expect(prop, `Missing pretty prop: ${propName}`).toBeDefined();
      expect(typeof prop?.["description"]).toBe("string");
      expect(String(prop?.["description"]).trim().length).toBeGreaterThan(0);
    }

    // Verify Direct and Code Mode PostPreprocessSchemas are also strict
    expect(getJsonSchemaRecord(JsonGroupObjectDirectPostPreprocessSchema)["additionalProperties"]).toBe(false);
    expect(getJsonSchemaRecord(JsonGroupObjectPostPreprocessSchema)["additionalProperties"]).toBe(false);
    expect(getJsonSchemaRecord(JsonPrettyDirectPostPreprocessSchema)["additionalProperties"]).toBe(false);
    expect(getJsonSchemaRecord(JsonPrettyPostPreprocessSchema)["additionalProperties"]).toBe(false);
  });

  it("preserves clean registration schemas on live MCP tools/list", async () => {
    const { adapter, cleanup } = await createBackendAdapter("wasm");
    const mcp = await createMcpPair(adapter);
    try {
      const listed = await mcp.client.listTools();
      for (const toolName of ["sqlite_json_group_object", "sqlite_json_pretty"]) {
        const found = listed.tools.find((t) => t.name === toolName);
        expect(found, `Expected ${toolName} in tools/list`).toBeDefined();
        const schemaObj: unknown = found?.inputSchema;
        expect(isRecord(schemaObj)).toBe(true);
        if (isRecord(schemaObj)) {
          expect(schemaObj["additionalProperties"]).toBe(false);
          expect(collectSchemaKeys(schemaObj, "default")).toEqual([]);
          expect(hasNullTypeNode(schemaObj)).toBe(false);
          const props = getPropertiesMap(schemaObj);
          for (const [k, v] of Object.entries(props)) {
            expect(typeof v["description"], `${toolName}.${k} description`).toBe("string");
            expect(String(v["description"]).trim().length).toBeGreaterThan(0);
          }
        }
      }
    } finally {
      await mcp.close();
      await cleanup();
    }
  });
});

describe("Dual-Schema Preprocessing, Guardrails & Idempotency (Part 10)", () => {
  it("preprocessJsonPrettyInput + JsonPrettyValidationSchema handle aliases, bare objects, strict rejection, dirty containers, and idempotency", () => {
    expect(preprocessJsonPrettyInput(undefined)).toEqual({});
    expect(preprocessJsonPrettyInput({})).toEqual({});
    expect(JsonPrettyValidationSchema.safeParse({}).success).toBe(false);
    expect(JsonPrettyValidationSchema.safeParse({ json: undefined }).success).toBe(false);
    expect(JsonPrettyValidationSchema.safeParse({ data: undefined }).success).toBe(false);

    // Primitives & non-plain containers rejected
    for (const bad of [null, 123, '{"a":1}', true, [1, 2], new Date(), /re/, new Set([1]), new Map([["a", 1]])]) {
      expect(preprocessJsonPrettyInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(JsonPrettyValidationSchema.safeParse(bad).success).toBe(false);
    }

    // Symbol keys, non-plain prototypes, own __proto__ rejected
    const withSym: Record<PropertyKey, unknown> = { json: '{"a":1}' };
    withSym[Symbol("dirty")] = true;
    expect(preprocessJsonPrettyInput(withSym)).toBe(INVALID_JSON_CORE_INPUT);
    expect(JsonPrettyValidationSchema.safeParse(withSym).success).toBe(false);

    const ownProto = JSON.parse('{"json":"{}","__proto__":{"polluted":true}}') as unknown;
    expect(preprocessJsonPrettyDirectInput(ownProto)).toBe(INVALID_JSON_CORE_INPUT);
    expect(preprocessJsonPrettyInput(ownProto)).toBe(INVALID_JSON_CORE_INPUT);
    const ownProtoRes = JsonPrettyValidationSchema.safeParse(ownProto);
    expect(ownProtoRes.success).toBe(false);
    if (!ownProtoRes.success) {
      expect(ownProtoRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
    }

    class CustomBox {
      json = '{"a":1}';
    }
    const cyclicTop: Record<string, unknown> = { json: "{}" };
    cyclicTop["self"] = cyclicTop;
    const cyclicNested: Record<string, unknown> = { a: 1 };
    cyclicNested["self"] = cyclicNested;
    const nonEnumProtoPretty = Object.defineProperty({ json: "{}" }, "__proto__", { value: {}, enumerable: false });
    const nonEnumCtorPretty = Object.defineProperty({ json: "{}" }, "constructor", { value: 1, enumerable: false });
    const nonEnumPrototypePretty = Object.defineProperty({ json: "{}" }, "prototype", { value: 1, enumerable: false });

    for (const invalidPretty of [
      null,
      123,
      '{"a":1}',
      true,
      [1, 2],
      new Date(),
      /re/,
      new Set([1]),
      new Map([["a", 1]]),
      new CustomBox(),
      Object.assign(Object.create({ inherited: 1 }), { json: '{"a":1}' }),
      cyclicTop,
      nonEnumProtoPretty,
      nonEnumCtorPretty,
      nonEnumPrototypePretty,
      { json: "{}", constructor: 1 },
      { json: "{}", prototype: 1 },
      { json: { constructor: 1 } },
      { json: { prototype: 1 } },
      { json: JSON.parse('{"__proto__":1}') as unknown },
      { json: { [Symbol("nested")]: 1 } },
      { json: new CustomBox() },
      { json: Object.assign(Object.create({ inherited: 1 }), { a: 1 }) },
      { json: new Array(2) },
      { json: Object.assign([1], { extra: 1 }) },
      { json: Object.assign(new Set([1]), { extra: 1 }) },
      { json: Object.assign(new Map([["k", 1]]), { extra: 1 }) },
      { json: Object.assign(Buffer.from("{}"), { extra: 1 }) },
      { json: cyclicNested },
    ]) {
      expect(preprocessJsonPrettyDirectInput(invalidPretty)).toBe(INVALID_JSON_CORE_INPUT);
      const parsedBad = JsonPrettyValidationSchema.safeParse(invalidPretty);
      expect(parsedBad.success).toBe(false);
      if (!parsedBad.success) {
        expect(parsedBad.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
      }
      const cmBad = JsonPrettyCodeModeValidationSchema.safeParse(invalidPretty);
      expect(cmBad.success).toBe(false);
      if (!cmBad.success) {
        expect(cmBad.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
      }
    }

    // Canonical wins even when null or blank string (no fallback to aliases)
    expect(preprocessJsonPrettyDirectInput({ json: null, data: '{"a":1}' })).toEqual({ json: null });
    expect(preprocessJsonPrettyDirectInput({ json: "", data: '{"a":1}' })).toEqual({ json: "" });
    expect(preprocessJsonPrettyInput({ json: null, data: '{"a":1}' }, true)).toEqual({ json: null });
    expect(preprocessJsonPrettyInput({ json: "", data: '{"a":1}' }, true)).toEqual({ json: "" });

    // Aliases promote cleanly and remove alias keys
    for (const alias of ["data", "value", "text", "str", "input", "doc", "document"]) {
      const parsed = JsonPrettyValidationSchema.safeParse({ [alias]: '{"k":1}' });
      expect(parsed.success, `alias ${alias}`).toBe(true);
      if (parsed.success) {
        expect(parsed.data).toEqual({ json: '{"k":1}' });
      }
    }

    // Bare non-option plain objects stay unwrapped (rejected) in direct mode, and wrap cleanly in Code Mode
    expect(JsonPrettyValidationSchema.safeParse({ a: 1 }).success).toBe(false);
    expect(JsonPrettyValidationSchema.safeParse({ a: 1, b: 2 }).success).toBe(false);
    expect(preprocessJsonPrettyInput({ a: 1 }, true)).toEqual({ json: { a: 1 } });
    expect(preprocessJsonPrettyInput({ a: 1, b: 2 }, true)).toEqual({
      json: { a: 1, b: 2 },
    });
    expect(JsonPrettyCodeModeValidationSchema.safeParse({ constructor: 1 }).success).toBe(false);
    expect(JsonPrettyCodeModeValidationSchema.safeParse(cyclicNested).success).toBe(false);

    // Option key + unknown key rejected by strict post-preprocess schema
    expect(
      JsonPrettyValidationSchema.safeParse({ json: '{"a":1}', unknownOpt: true }).success,
    ).toBe(false);
    expect(
      JsonPrettyValidationSchema.safeParse({ data: '{"a":1}', unknownOpt: true }).success,
    ).toBe(false);

    // Idempotency
    const samples: unknown[] = [
      undefined,
      {},
      { json: '{"a":1}' },
      { data: '{"a":1}' },
      { a: 1, b: 2 },
      { json: null },
      INVALID_JSON_CORE_INPUT,
    ];
    for (const sample of samples) {
      const onceDirect = preprocessJsonPrettyInput(sample);
      expect(preprocessJsonPrettyInput(onceDirect)).toEqual(onceDirect);
      const onceCm = preprocessJsonPrettyInput(sample, true);
      expect(preprocessJsonPrettyInput(onceCm, true)).toEqual(onceCm);
    }
  });

  it("preprocessJsonGroupObjectInput + JsonGroupObjectValidationSchema handle aliases, generic cols, dirty containers, bounds, polymorphism, and idempotency", () => {
    expect(preprocessJsonGroupObjectDirectInput(undefined)).toBe(INVALID_JSON_CORE_INPUT);
    expect(preprocessJsonGroupObjectInput(undefined)).toBe(INVALID_JSON_CORE_INPUT);
    expect(preprocessJsonGroupObjectInput(undefined, true)).toEqual({});
    for (const badEmpty of [undefined, {}, { table: "   " }, { table: "items_tbl", extraUnknown: 1 }]) {
      const res = JsonGroupObjectValidationSchema.safeParse(badEmpty);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
      }
    }

    // Dirty containers, non-plain prototypes, Symbols, cycles, own __proto__/constructor/prototype
    const symObj: Record<PropertyKey, unknown> = { table: "items_tbl" };
    symObj[Symbol("x")] = 1;
    expect(preprocessJsonGroupObjectDirectInput(symObj)).toBe(INVALID_JSON_CORE_INPUT);
    expect(JsonGroupObjectValidationSchema.safeParse(symObj).success).toBe(false);

    const dirtyTuple = Object.assign(["items_tbl", "name", "price"], { dirty: true });
    expect(unwrapCleanJsonTupleOrMap(dirtyTuple, "groupObject")).toBe(INVALID_JSON_CORE_INPUT);
    expect(JsonGroupObjectValidationSchema.safeParse(dirtyTuple).success).toBe(false);

    const ownProto = JSON.parse('{"table":"items_tbl","__proto__":{"p":1}}') as unknown;
    expect(preprocessJsonGroupObjectDirectInput(ownProto)).toBe(INVALID_JSON_CORE_INPUT);

    const cyclicTop: Record<string, unknown> = { table: "items_tbl" };
    cyclicTop["self"] = cyclicTop;
    const cyclicCondVal: Record<string, unknown> = { a: 1 };
    cyclicCondVal["self"] = cyclicCondVal;
    class CustomGroupBox {
      table = "items_tbl";
    }
    const nonEnumProto = Object.defineProperty({ table: "items_tbl" }, "__proto__", { value: {}, enumerable: false });
    const nonEnumCtor = Object.defineProperty({ table: "items_tbl" }, "constructor", { value: 1, enumerable: false });
    const nonEnumPrototype = Object.defineProperty({ table: "items_tbl" }, "prototype", { value: 1, enumerable: false });

    for (const dirtyInput of [
      null,
      123,
      "items_tbl",
      new Date(),
      /rx/,
      new CustomGroupBox(),
      Object.assign(Object.create({ inherited: 1 }), { table: "items_tbl" }),
      cyclicTop,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { table: "items_tbl", constructor: 1 },
      { table: "items_tbl", prototype: 1 },
      {
        table: "items_tbl",
        conditions: [Object.assign({ column: "id", operator: "=", value: 1 }, { [Symbol("d")]: 1 })],
      },
      {
        table: "items_tbl",
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "items_tbl",
        conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }],
      },
      {
        table: "items_tbl",
        conditions: [{ column: "id", operator: "=", value: cyclicCondVal }],
      },
      {
        table: "items_tbl",
        conditions: new Array(2),
      },
    ]) {
      expect(preprocessJsonGroupObjectDirectInput(dirtyInput)).toBe(INVALID_JSON_CORE_INPUT);
      const directRes = JsonGroupObjectValidationSchema.safeParse(dirtyInput);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
      }
      expect(preprocessJsonGroupObjectInput(dirtyInput, true)).toBe(INVALID_JSON_CORE_INPUT);
      const cmRes = JsonGroupObjectCodeModeValidationSchema.safeParse(dirtyInput);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(/received symbol/i);
      }
    }

    // Direct MCP alias promotion with native types + generic column disambiguation
    const directAliased = JsonGroupObjectValidationSchema.safeParse({
      tableName: "items_tbl",
      database: "main",
      key: "name",
      col: "price",
      group: "category",
      agg: "COUNT(*)",
      allow_expressions: true,
      filter: { category: "tech" },
      maxResults: 10,
      skip: 2,
    });
    expect(directAliased.success).toBe(true);
    if (directAliased.success) {
      expect(directAliased.data.table).toBe("main.items_tbl");
      expect(directAliased.data.keyColumn).toBe("name");
      expect(directAliased.data.valueColumn).toBe("price");
      expect(directAliased.data.groupByColumn).toBe("category");
      expect(directAliased.data.aggregateFunction).toBe("COUNT(*)");
      expect(directAliased.data.allowExpressions).toBe(true);
      expect(directAliased.data.limit).toBe(10);
      expect(directAliased.data.offset).toBe(2);
      expect(directAliased.data.conditions).toBeDefined();
    }

    // Code Mode relaxed coercions ("yes", "10", "2", 2n) gated on Code Mode
    const relaxedPayload = {
      tableName: "items_tbl",
      database: "main",
      key: "name",
      col: "price",
      group: "category",
      agg: "COUNT(*)",
      allow_expressions: "yes",
      filter: { category: "tech" },
      maxResults: "10",
      skip: "2",
    };
    expect(JsonGroupObjectValidationSchema.safeParse(relaxedPayload).success).toBe(false);
    const cmAliased = JsonGroupObjectCodeModeValidationSchema.safeParse(relaxedPayload);
    expect(cmAliased.success).toBe(true);
    if (cmAliased.success) {
      expect(cmAliased.data.table).toBe("main.items_tbl");
      expect(cmAliased.data.allowExpressions).toBe(true);
      expect(cmAliased.data.limit).toBe(10);
      expect(cmAliased.data.offset).toBe(2);
    }
    expect(
      JsonGroupObjectValidationSchema.safeParse({
        table: "items_tbl",
        valueColumn: "price",
        offset: 2n,
      }).success,
    ).toBe(false);
    expect(
      JsonGroupObjectCodeModeValidationSchema.parse({
        table: "items_tbl",
        valueColumn: "price",
        offset: 2n,
      }).offset,
    ).toBe(2);

    // Blank canonical overrides must fail rather than falling back to aliases
    for (const blankOverride of [
      { table: "   ", tableName: "items_tbl", valueColumn: "price" },
      { table: "items_tbl", schema: "", db: "main", valueColumn: "price" },
      { table: "items_tbl", keyColumn: "   ", field: "name", valueColumn: "price" },
      { table: "items_tbl", valueColumn: "   ", col: "price" },
      { table: "items_tbl", valueColumn: "price", conditions: [], filter: { category: "tech" } },
      { table: "items_tbl", valueColumn: "price", whereClause: "   ", where: "category = 'tech'" },
    ]) {
      expect(JsonGroupObjectValidationSchema.safeParse(blankOverride).success).toBe(false);
    }

    // Leading WHERE normalization and bare WHERE rejection
    expect(
      JsonGroupObjectValidationSchema.parse({
        table: "items_tbl",
        valueColumn: "price",
        whereClause: "WHERE category = 'office'",
      }).whereClause,
    ).toBe("category = 'office'");
    expect(
      JsonGroupObjectValidationSchema.parse({
        table: "items_tbl",
        valueColumn: "price",
        conditions: "WHERE category = 'office'",
        whereClause: "WHERE price > 100",
      }).whereClause,
    ).toBe("(price > 100) AND (category = 'office')");
    for (const bareWhere of [
      { table: "items_tbl", valueColumn: "price", whereClause: "WHERE" },
      { table: "items_tbl", valueColumn: "price", conditions: "WHERE" },
    ]) {
      expect(JsonGroupObjectValidationSchema.safeParse(bareWhere).success).toBe(false);
      expect(JsonGroupObjectCodeModeValidationSchema.safeParse(bareWhere).success).toBe(false);
    }

    // Generic col -> keyColumn when valueColumn/aggregateFunction is set and keyColumn omitted
    const genToKey = JsonGroupObjectValidationSchema.safeParse({
      table: "items_tbl",
      valueColumn: "price",
      field: "name",
    });
    expect(genToKey.success).toBe(true);
    if (genToKey.success) {
      expect(genToKey.data.keyColumn).toBe("name");
      expect(genToKey.data.valueColumn).toBe("price");
    }

    // Direct mode rejects Tuples, Maps, swapped (table, main), and option-conditions; Code Mode accepts them
    expect(
      JsonGroupObjectValidationSchema.safeParse(["items_tbl", "name", "price"])
        .success,
    ).toBe(false);

    const mapInput = new Map<unknown, unknown>([
      ["tbl", "items_tbl"],
      ["keyCol", "name"],
      ["valColumn", "price"],
      ["topK", 5],
    ]);
    expect(preprocessJsonGroupObjectInput(mapInput)).toBe(
      INVALID_JSON_CORE_INPUT,
    );
    expect(JsonGroupObjectValidationSchema.safeParse(mapInput).success).toBe(
      false,
    );
    const cmMapPre = preprocessJsonGroupObjectInput(mapInput, true);
    const cmMapParsed = JsonGroupObjectPostPreprocessSchema.safeParse(cmMapPre);
    expect(cmMapParsed.success).toBe(true);
    if (cmMapParsed.success) {
      expect(cmMapParsed.data).toMatchObject({
        table: "items_tbl",
        keyColumn: "name",
        valueColumn: "price",
        limit: 5,
      });
    }

    expect(
      JsonGroupObjectValidationSchema.parse({
        schema: "items_tbl",
        table: "main",
        valueColumn: "price",
      }).table,
    ).toBe("items_tbl.main");
    expect(
      JsonGroupObjectPostPreprocessSchema.parse(
        preprocessJsonGroupObjectInput(
          { schema: "items_tbl", table: "main", valueColumn: "price" },
          true,
        ),
      ).table,
    ).toBe("main.items_tbl");

    expect(
      JsonGroupObjectValidationSchema.safeParse({
        table: "items_tbl",
        conditions: { col: "price", limit: 2 },
      }).success,
    ).toBe(true);
    expect(
      JsonGroupObjectValidationSchema.parse({
        table: "items_tbl",
        conditions: { col: "price", limit: 2 },
      }).valueColumn,
    ).toBeUndefined();
    expect(
      JsonGroupObjectPostPreprocessSchema.parse(
        preprocessJsonGroupObjectInput(
          { table: "items_tbl", conditions: { col: "price", limit: 2 } },
          true,
        ),
      ),
    ).toMatchObject({
      table: "items_tbl",
      valueColumn: "price",
      limit: 2,
    });

    // Null optionals strip cleanly without error
    const nullOptionals = JsonGroupObjectValidationSchema.safeParse({
      table: "items_tbl",
      schema: null,
      keyColumn: null,
      valueColumn: null,
      groupByColumn: null,
      conditions: null,
      whereClause: null,
      aggregateFunction: null,
      allowExpressions: null,
      limit: null,
      offset: null,
    });
    expect(nullOptionals.success).toBe(true);

    // Blank schema preservation and explicit blank canonical protection in Direct mode
    const blankSchemaDirect = preprocessJsonGroupObjectInput({
      table: "items_tbl",
      schema: "   ",
      valueColumn: "price",
    });
    expect(blankSchemaDirect).toEqual({
      table: "items_tbl",
      schema: "   ",
      valueColumn: "price",
    });
    expect(JsonGroupObjectValidationSchema.safeParse(blankSchemaDirect).success).toBe(false);
    expect(
      JsonGroupObjectValidationSchema.safeParse({
        table: "items_tbl",
        schema: "",
        db: "main",
        valueColumn: "price",
      }).success,
    ).toBe(false);
    expect(
      JsonGroupObjectPostPreprocessSchema.safeParse(
        preprocessJsonGroupObjectInput(
          { table: "items_tbl", schema: "", db: "main", valueColumn: "price" },
          true,
        ),
      ).success,
    ).toBe(true);

    // Direct mode rejects container shorthands while Code Mode unwraps them
    for (const directContainerInput of [
      { table: ["items_tbl"], keyColumn: "name", valueColumn: "price" },
      { table: "items_tbl", keyColumn: new Set(["name"]), valueColumn: "price" },
      { table: "items_tbl", keyColumn: "name", valueColumn: new Set(["price"]) },
      { table: "items_tbl", keyColumn: "name", valueColumn: "price", groupByColumn: ["category"] },
      { table: "items_tbl", keyColumn: "name", aggregateFunction: ["COUNT(*)"] },
      { table: "items_tbl", keyColumn: "name", valueColumn: "price", whereClause: ["category = 'office'"] },
      {
        table: "items_tbl",
        keyColumn: "name",
        valueColumn: "price",
        conditions: new Set([{ column: "category", operator: "=", value: "office" }]),
      },
    ]) {
      expect(preprocessJsonGroupObjectInput(directContainerInput)).toBe(INVALID_JSON_CORE_INPUT);
      expect(JsonGroupObjectValidationSchema.safeParse(directContainerInput).success).toBe(false);
      const cmPre = preprocessJsonGroupObjectInput(directContainerInput, true);
      expect(JsonGroupObjectPostPreprocessSchema.safeParse(cmPre).success).toBe(true);
    }

    // Invalid bounds & blank values fail at PostPreprocessSchema (not registration)
    for (const invalidInput of [
      { table: "items_tbl", limit: 0 },
      { table: "items_tbl", limit: 10001 },
      { table: "items_tbl", limit: 1.5 },
      { table: "items_tbl", offset: -1 },
      { table: "items_tbl", offset: 1e22 },
      { table: "items_tbl", schema: "   ", valueColumn: "price" },
      { table: "items_tbl", conditions: [] },
      { table: "items_tbl", whereClause: "   " },
      { table: "items_tbl", allowExpressions: "maybe" },
    ]) {
      expect(
        JsonGroupObjectSchema.safeParse(invalidInput).success === true ||
          invalidInput["allowExpressions"] === "maybe",
      ).toBe(true);
      expect(JsonGroupObjectValidationSchema.safeParse(invalidInput).success).toBe(false);
    }

    // Idempotency check
    const idempSamples: unknown[] = [
      undefined,
      {},
      { tableName: "items_tbl", key: "name", col: "price", database: "main" },
      { table: "items_tbl", where: { category: "tech" }, maxRows: "5", expressions: "true" },
      ["items_tbl", "name", "price"],
      new Map<unknown, unknown>([["tbl", "items_tbl"], ["skip", 1]]),
      INVALID_JSON_CORE_INPUT,
    ];
    for (const s of idempSamples) {
      const onceDirect = preprocessJsonGroupObjectInput(s);
      expect(preprocessJsonGroupObjectInput(onceDirect)).toEqual(onceDirect);
      const onceCm = preprocessJsonGroupObjectInput(s, true);
      expect(preprocessJsonGroupObjectInput(onceCm, true)).toEqual(onceCm);
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E MCP InMemoryTransport & Code Mode Parity (%s backend)",
  (backend) => {
    it("executes sqlite_json_group_object across MCP happy paths, edge schemas, aliases, and structured errors", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedPart10Fixtures(adapter);
      const mcp = await createMcpPair(adapter);

      try {
        // 1. Empty {} reaches handler -> structured VALIDATION_ERROR (NOT SDK -32602 frame)
        const emptyRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {},
        });
        expect(emptyRes.isError ?? false).toBe(false);
        const emptyPayload = extractToolPayload(emptyRes);
        expect(emptyPayload["success"]).toBe(false);
        expect(emptyPayload["code"]).toBe("VALIDATION_ERROR");

        // 2. Aliases + null optionals + native scalar types over MCP
        const aliasRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {
            tableName: "items_tbl",
            key: "name",
            valColumn: "price",
            schema: null,
            groupByColumn: null,
            aggregateFunction: null,
            whereClause: null,
            allow_expressions: false,
            filter: [{ column: "category", operator: "=", value: "tech" }],
            maxResults: 2,
            skip: 0,
          },
        });
        expect(aliasRes.isError ?? false).toBe(false);
        const aliasPayload = extractToolPayload(aliasRes);
        expect(aliasPayload["success"]).toBe(true);
        expect(aliasPayload["rows"]).toEqual([
          { object_result: { Keyboard: 99.5, Mouse: 49.5 } },
        ]);

        // 3. Domain-invalid bounds & blank where / empty conditions reach handler -> structured VALIDATION_ERROR
        for (const args of [
          { table: "items_tbl", keyColumn: "name", valueColumn: "price", limit: 0 },
          { table: "items_tbl", keyColumn: "name", valueColumn: "price", limit: 10001 },
          { table: "items_tbl", keyColumn: "name", valueColumn: "price", offset: -1 },
          { table: "items_tbl", keyColumn: "name", valueColumn: "price", conditions: [] },
          { table: "items_tbl", keyColumn: "name", valueColumn: "price", whereClause: "   " },
        ]) {
          const badRes = await mcp.client.callTool({
            name: "sqlite_json_group_object",
            arguments: args,
          });
          expect(badRes.isError ?? false).toBe(false);
          const badPayload = extractToolPayload(badRes);
          expect(badPayload["success"]).toBe(false);
          expect(badPayload["code"]).toBe("VALIDATION_ERROR");
        }

        // 4. Dotted table, dotted column, view, STRICT + JSONB + generated column + 64-bit integer precision
        const dottedRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: { table: "dot.items", keyColumn: "k.name", valueColumn: "val" },
        });
        expect(extractToolPayload(dottedRes)["rows"]).toEqual([
          { object_result: { alpha: 10, beta: 20 } },
        ]);

        const viewRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {
            table: "items_view",
            groupByColumn: "category",
            keyColumn: "name",
            valueColumn: "price",
          },
        });
        expect(extractToolPayload(viewRes)["rowCount"]).toBe(2);

        const strictRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {
            table: "strict_jsonb_tbl",
            keyColumn: "label",
            valueColumn: "gen_tier",
          },
        });
        expect(extractToolPayload(strict_jsonb_tblFix(strictRes))).toBeDefined();

        const bigIntGroupRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {
            table: "strict_jsonb_tbl",
            groupByColumn: "big_id",
            aggregateFunction: "COUNT(*)",
          },
        });
        const bigPayload = extractToolPayload(bigIntGroupRes);
        expect(bigPayload["success"]).toBe(true);
        const rows = bigPayload["rows"];
        expect(Array.isArray(rows)).toBe(true);
        if (Array.isArray(rows)) {
          const groupKeys = rows.map((r) => (isRecord(r) ? r["big_id"] : undefined));
          expect(groupKeys).toContain("9007199254740993");
          expect(groupKeys).toContain("-9007199254740995");
        }

        // 5. Attached database + schema alias + column named object_result + WITHOUT ROWID
        const auxRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: { schema: "aux", table: "aux_items", keyColumn: "k", valueColumn: "v" },
        });
        expect(extractToolPayload(auxRes)["rows"]).toEqual([
          { object_result: { ax1: 11, ax2: 22 } },
        ]);

        const shadowRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: {
            table: "shadow_alias_tbl",
            groupByColumn: "group_key",
            keyColumn: "id",
            valueColumn: "object_result",
          },
        });
        expect(extractToolPayload(shadowRes)["rows"]).toEqual([
          { group_key: "gk1", object_result: { "1": "v_one", "2": "v_two" } },
        ]);

        const withoutRowidRes = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: { table: "kv_without_rowid", valueColumn: "v" },
        });
        expect(extractToolPayload(withoutRowidRes)["success"]).toBe(false);

        // 6. Strict unknown key rejection + domain error paths + direct MCP gating over MCP
        const strictReject = await mcp.client.callTool({
          name: "sqlite_json_group_object",
          arguments: { table: "items_tbl", extraUnknown: true },
        });
        expect(strictReject.isError).toBe(true);

        for (const [args, expectedCode] of [
          [{ table: "missing_tbl", valueColumn: "price" }, "TABLE_NOT_FOUND"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "missing_col" }, "COLUMN_NOT_FOUND"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", aggregateFunction: "COUNT(*)" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", aggregateFunction: "SUM(*)" }, "INVALID_AGGREGATE_FUNCTION"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", whereClause: "1=1; DROP TABLE items_tbl" }, "UNSAFE_WHERE_CLAUSE"],
          [{ table: "strict_jsonb_tbl", groupByColumn: "doc_blob", aggregateFunction: "COUNT(*)" }, "JSON_PARSE_ERROR"],
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          [{ table: "items_tbl.price" }, "VALIDATION_ERROR"],
          [{ valueColumn: "items_tbl.price" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl.price", valueColumn: "price" }, "TABLE_NOT_FOUND"],
          [{ schema: "items_tbl", table: "main", valueColumn: "price" }, "TABLE_NOT_FOUND"],
          [{ table: "items_tbl.main", valueColumn: "price" }, "TABLE_NOT_FOUND"],
          [{ table: "aux", valueColumn: "aux_items", groupByColumn: "k" }, "TABLE_NOT_FOUND"],
          [{ table: ["aux", "aux_items"], keyColumn: "k", valueColumn: "v" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", schema: "", keyColumn: "name", valueColumn: "price" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", schema: "   ", keyColumn: "name", valueColumn: "price" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", offset: 1e22 }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", conditions: { col: "price", limit: 2 } }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", whereClause: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", conditions: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }] }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", allow_expressions: "false" }, "VALIDATION_ERROR"],
          [{ table: "items_tbl", keyColumn: "name", valueColumn: "price", maxResults: "2" }, "VALIDATION_ERROR"],
        ] as const) {
          const negRes = await mcp.client.callTool({
            name: "sqlite_json_group_object",
            arguments: { ...args },
          });
          const negPayload = extractToolPayload(negRes);
          expect(negPayload["success"], JSON.stringify(args)).toBe(false);
          expect(negPayload["code"], JSON.stringify(args)).toBe(expectedCode);
          expect(String(negPayload["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // Direct handler rejects tuple/Map/option-conditions while Code Mode accepts them
        const groupObjTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_group_object");
        expect(groupObjTool).toBeDefined();
        const directCtx: RequestContext = {
          timestamp: new Date(),
          requestId: `test-go-direct-${backend}`,
        };
        if (groupObjTool !== undefined) {
          const directTupleErr = expectRecord(
            await groupObjTool.handler(["items_tbl", "name", "price"], directCtx),
          );
          expect(directTupleErr["success"]).toBe(false);
          expect(directTupleErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(directTupleErr["error"] ?? "")).not.toMatch(/received symbol/i);

          const directUndefinedErr = expectRecord(
            await groupObjTool.handler(undefined, directCtx),
          );
          expect(directUndefinedErr["success"]).toBe(false);
          expect(directUndefinedErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(directUndefinedErr["error"] ?? "")).not.toMatch(/received symbol/i);

          const directMapCondErr = expectRecord(
            await groupObjTool.handler(
              {
                table: "items_tbl",
                keyColumn: "name",
                valueColumn: "price",
                conditions: new Map([["category", "office"]]),
              },
              directCtx,
            ),
          );
          expect(directMapCondErr["success"]).toBe(false);
          expect(directMapCondErr["code"]).toBe("VALIDATION_ERROR");

          const cmMapCondRes = expectRecord(
            await groupObjTool.handler(
              {
                table: "items_tbl",
                keyColumn: "name",
                valueColumn: "price",
                conditions: new Map([["category", "office"]]),
              },
              { ...directCtx, isCodeMode: true },
            ),
          );
          expect(cmMapCondRes["success"]).toBe(true);
          expect(cmMapCondRes["rows"]).toEqual([
            { object_result: { Desk: 300, Chair: 200 } },
          ]);

          for (const [directGatedObj, expectedCmRows] of [
            [
              {
                table: ["items_tbl"],
                keyColumn: "name",
                valueColumn: "price",
                conditions: [{ column: "category", operator: "=", value: "office" }],
              },
              [{ object_result: { Desk: 300, Chair: 200 } }],
            ],
            [
              {
                table: "items_tbl",
                keyColumn: new Set(["name"]),
                valueColumn: new Set(["price"]),
                conditions: new Set([{ column: "category", operator: "=", value: "office" }]),
              },
              [{ object_result: { Desk: 300, Chair: 200 } }],
            ],
            [
              {
                table: "items_tbl",
                keyColumn: "name",
                valueColumn: "price",
                groupByColumn: ["category"],
                whereClause: ["category = 'office'"],
              },
              [{ category: "office", object_result: { Desk: 300, Chair: 200 } }],
            ],
            [
              {
                table: "items_tbl",
                keyColumn: "category",
                aggregateFunction: ["COUNT(*)"],
                conditions: [{ column: "category", operator: "=", value: "office" }],
              },
              [{ object_result: { office: 2 } }],
            ],
          ] as const) {
            const directRejected = expectRecord(
              await groupObjTool.handler(directGatedObj, directCtx),
            );
            expect(directRejected["success"]).toBe(false);
            expect(directRejected["code"]).toBe("VALIDATION_ERROR");

            const cmAccepted = expectRecord(
              await groupObjTool.handler(directGatedObj, {
                ...directCtx,
                isCodeMode: true,
              }),
            );
            expect(cmAccepted["success"]).toBe(true);
            expect(cmAccepted["rows"]).toEqual(expectedCmRows);
          }
        }

        // 7. Code Mode parity
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmTuple = expectRecord(
          await api.json.groupObject("items_tbl", "name", "price", {
            conditions: [{ column: "category", operator: "=", value: "office" }],
          }),
        );
        expect(cmTuple["success"]).toBe(true);
        expect(cmTuple["rows"]).toEqual([
          { object_result: { Desk: 300, Chair: 200 } },
        ]);

        const cmDotted = expectRecord(
          await api.json.groupObject("items_tbl.price", { category: "office" }),
        );
        expect(cmDotted["success"]).toBe(true);
        expect(cmDotted["rows"]).toEqual([
          { object_result: { "3": 300, "4": 200 } },
        ]);

        const cmSwapped = expectRecord(
          await api.json.groupObject("items_tbl", "main", "name", "price", {
            category: "office",
          }),
        );
        expect(cmSwapped["success"]).toBe(true);
        expect(cmSwapped["rows"]).toEqual([
          { object_result: { Desk: 300, Chair: 200 } },
        ]);

        const cmAux = expectRecord(
          await api.json.groupObject("aux", "aux_items", "k", "v"),
        );
        expect(cmAux["success"]).toBe(true);
        expect(cmAux["rows"]).toEqual([
          { object_result: { ax1: 11, ax2: 22 } },
        ]);
      } finally {
        await mcp.close();
        await cleanup();
      }
    });

    it("executes sqlite_json_pretty across MCP happy paths, aliases, binary/JSONB, 64-bit precision, structured errors, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedPart10Fixtures(adapter);
      const mcp = await createMcpPair(adapter);

      try {
        // 1. Empty {} reaches handler -> structured VALIDATION_ERROR (NOT SDK -32602 frame)
        const emptyRes = await mcp.client.callTool({
          name: "sqlite_json_pretty",
          arguments: {},
        });
        expect(emptyRes.isError ?? false).toBe(false);
        const emptyPayload = extractToolPayload(emptyRes);
        expect(emptyPayload["success"]).toBe(false);
        expect(emptyPayload["code"]).toBe("VALIDATION_ERROR");

        // 2. All 7 aliases work cleanly over MCP
        for (const alias of [
          "data",
          "value",
          "text",
          "str",
          "input",
          "doc",
          "document",
        ]) {
          const aliasRes = await mcp.client.callTool({
            name: "sqlite_json_pretty",
            arguments: {
              [alias]: '{"big":9007199254740993,"neg":-9007199254740995}',
            },
          });
          expect(aliasRes.isError ?? false).toBe(false);
          const payload = extractToolPayload(aliasRes);
          expect(payload["success"]).toBe(true);
          expect(payload["formatted"]).toContain("9007199254740993");
          expect(payload["formatted"]).toContain("-9007199254740995");
        }

        // 3. Structured domain errors over MCP
        for (const [args, expectedCode] of [
          [{ json: null }, "VALIDATION_ERROR"],
          [{ data: null }, "VALIDATION_ERROR"],
          [{ json: "" }, "MALFORMED_JSON"],
          [{ json: "{bad-json" }, "MALFORMED_JSON"],
        ] as const) {
          const errRes = await mcp.client.callTool({
            name: "sqlite_json_pretty",
            arguments: { ...args },
          });
          expect(errRes.isError ?? false).toBe(false);
          const errPayload = extractToolPayload(errRes);
          expect(errPayload["success"]).toBe(false);
          expect(errPayload["code"]).toBe(expectedCode);
        }

        // 4. Strict unknown key rejection over MCP
        const strictReject = await mcp.client.callTool({
          name: "sqlite_json_pretty",
          arguments: { json: '{"a":1}', extraUnknown: true },
        });
        expect(strictReject.isError).toBe(true);

        // 5. Direct handler binary/JSONB/Map/Set/corrupt buffer edge cases
        const prettyTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_pretty");
        expect(prettyTool).toBeDefined();
        const ctx: RequestContext = {
          timestamp: new Date(),
          requestId: `test-pretty-${backend}`,
        };

        if (prettyTool !== undefined) {
          const blobRow = await adapter.executeReadQuery(
            "SELECT doc_blob FROM strict_jsonb_tbl WHERE id = 1",
          );
          const rawBlob = blobRow.rows?.[0]?.["doc_blob"];
          const blobRes = expectRecord(
            await prettyTool.handler({ json: rawBlob }, ctx),
          );
          expect(blobRes["success"]).toBe(true);
          expect(blobRes["formatted"]).toContain("9007199254740993");

          const corruptRes = expectRecord(
            await prettyTool.handler(
              { json: Buffer.from([0xff, 0x00, 0xfe]) },
              ctx,
            ),
          );
          expect(corruptRes["success"]).toBe(false);
          expect(corruptRes["code"]).toBe("MALFORMED_JSON");

          const emptyBufRes = expectRecord(
            await prettyTool.handler({ json: Buffer.alloc(0) }, ctx),
          );
          expect(emptyBufRes["success"]).toBe(false);
          expect(emptyBufRes["code"]).toBe("MALFORMED_JSON");

          const mapRes = expectRecord(
            await prettyTool.handler(
              { json: new Map<unknown, unknown>([["k", 1]]) },
              ctx,
            ),
          );
          expect(mapRes["success"]).toBe(true);
          expect(mapRes["formatted"]).toBe('{\n  "k": 1\n}');

          const setRes = expectRecord(
            await prettyTool.handler({ json: new Set([1, 2]) }, ctx),
          );
          expect(setRes["success"]).toBe(true);
          expect(setRes["formatted"]).toBe("[\n  1,\n  2\n]");

          // Direct mode rejects bare objects / option+unknown objects / unwrapped Set/Map
          const directBare = expectRecord(
            await prettyTool.handler({ a: 1, b: 2 }, ctx),
          );
          expect(directBare["success"]).toBe(false);
          expect(directBare["code"]).toBe("VALIDATION_ERROR");

          const directDataMeta = expectRecord(
            await prettyTool.handler({ data: 1, meta: "ok" }, ctx),
          );
          expect(directDataMeta["success"]).toBe(false);
          expect(directDataMeta["code"]).toBe("VALIDATION_ERROR");

          const directBareSet = expectRecord(
            await prettyTool.handler(new Set([1, 2]), ctx),
          );
          expect(directBareSet["success"]).toBe(false);
          expect(directBareSet["code"]).toBe("VALIDATION_ERROR");
          expect(String(directBareSet["error"] ?? "")).not.toMatch(/received symbol/i);

          const directPrettyCtor = expectRecord(
            await prettyTool.handler({ json: { constructor: 1 } }, ctx),
          );
          expect(directPrettyCtor["success"]).toBe(false);
          expect(directPrettyCtor["code"]).toBe("VALIDATION_ERROR");
          expect(String(directPrettyCtor["error"] ?? "")).not.toMatch(/received symbol/i);

          const directPrettyNullOverride = expectRecord(
            await prettyTool.handler({ json: null, data: '{"a":1}' }, ctx),
          );
          expect(directPrettyNullOverride["success"]).toBe(false);
          expect(directPrettyNullOverride["code"]).toBe("VALIDATION_ERROR");

          // Code Mode handler accepts bare objects, option-keyed objects, and unwrapped containers
          const cmBareHandler = expectRecord(
            await prettyTool.handler(
              { data: 1, meta: "ok" },
              { ...ctx, isCodeMode: true },
            ),
          );
          expect(cmBareHandler["success"]).toBe(true);
          expect(cmBareHandler["formatted"]).toBe(
            '{\n  "data": 1,\n  "meta": "ok"\n}',
          );

          const cmCtorErr = expectRecord(
            await prettyTool.handler({ constructor: 1 }, { ...ctx, isCodeMode: true }),
          );
          expect(cmCtorErr["success"]).toBe(false);
          expect(cmCtorErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmCtorErr["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // 6. Code Mode parity (string, raw object with option-named key, array, Set, Map, Buffer, alias)
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmRaw = expectRecord(
          await api.json.pretty({ data: 1, meta: "ok" }),
        );
        expect(cmRaw["success"]).toBe(true);
        expect(cmRaw["formatted"]).toBe('{\n  "data": 1,\n  "meta": "ok"\n}');

        const cmArr = expectRecord(await api.json.pretty([10, 20]));
        expect(cmArr["success"]).toBe(true);
        expect(cmArr["formatted"]).toBe("[\n  10,\n  20\n]");

        const cmAlias = expectRecord(await api.json.pretty({ doc: '{"x":2}' }));
        expect(cmAlias["success"]).toBe(true);
        expect(cmAlias["formatted"]).toBe('{\n  "x": 2\n}');

        const cmEmpty = expectRecord(await api.json.pretty({}));
        expect(cmEmpty["success"]).toBe(false);
        expect(cmEmpty["code"]).toBe("VALIDATION_ERROR");
      } finally {
        await mcp.close();
        await cleanup();
      }
    });
  },
);

function strict_jsonb_tblFix(
  res: Awaited<ReturnType<Client["callTool"]>>,
): Awaited<ReturnType<Client["callTool"]>> {
  expect(res.isError ?? false).toBe(false);
  const payload = extractToolPayload(res);
  expect(payload["success"]).toBe(true);
  expect(payload["rows"]).toEqual([
    { object_result: { big_pos: "gold", big_neg: "silver" } },
  ]);
  return res;
}
