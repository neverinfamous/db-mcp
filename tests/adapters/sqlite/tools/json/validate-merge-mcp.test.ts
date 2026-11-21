/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * and Code Mode parity tests for `sqlite_json_validate_path` and `sqlite_json_merge`
 * across both Native and WASM SQLite adapters.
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
  JsonMergeCodeModeValidationSchema,
  JsonMergeDirectPostPreprocessSchema,
  JsonMergePostPreprocessSchema,
  JsonMergeSchema,
  JsonMergeValidationSchema,
  JsonValidatePathCodeModeValidationSchema,
  JsonValidatePathPostPreprocessSchema,
  JsonValidatePathSchema,
  JsonValidatePathValidationSchema,
  preprocessJsonMergeDirectInput,
  preprocessJsonMergeInput,
  preprocessJsonValidatePathDirectInput,
  preprocessJsonValidatePathInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_DATA_ALIASES,
  JSON_MERGE_DEEP_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
  JSON_VALIDATE_PATH_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/validate-merge-preprocess.js";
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
  for (const val of Object.values(node)) {
    if (hasNullTypeNode(val)) {
      return true;
    }
  }
  return false;
}

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-validate-merge-native-"),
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
    name: "db-mcp-validate-merge-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "validate-merge-test-client",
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
      await Promise.all([client.close(), mcpServer.close()]);
    },
  };
}

afterEach(() => {
  clearToolScopes();
});

describe("Dual-schema MCP registration contracts (validatePath & merge)", () => {
  it("JsonValidatePathSchema emits strict JSON Schema with descriptions, zero defaults, zero null types, and all 13 aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonValidatePathSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) return;

    const expectedKeys = ["path", ...JSON_VALIDATE_PATH_ALIASES];
    expect(Object.keys(props).sort()).toEqual([...expectedKeys].sort());
    for (const key of expectedKeys) {
      const prop = props[key];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect(String(prop["description"]).length).toBeGreaterThan(0);
      }
      expect(JsonValidatePathSchema.safeParse({ [key]: "$.a" }).success).toBe(
        true,
      );
    }

    // Empty object and null path pass registration so handler emits structured VALIDATION_ERROR
    expect(JsonValidatePathSchema.safeParse({}).success).toBe(true);
    expect(JsonValidatePathSchema.safeParse({ path: null }).success).toBe(true);
    // Unknown parameters still rejected at registration
    expect(
      JsonValidatePathSchema.safeParse({ path: "$.a", unknownField: 1 }).success,
    ).toBe(false);
  });

  it("JsonMergeSchema emits strict JSON Schema with descriptions, zero defaults, zero null types, and all aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonMergeSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) return;

    for (const [key, prop] of Object.entries(props)) {
      expect(isRecord(prop), `Expected property schema for ${key}`).toBe(true);
      if (isRecord(prop)) {
        expect(
          typeof prop["description"] === "string" &&
            prop["description"].length > 0,
          `Expected non-empty description on ${key}`,
        ).toBe(true);
      }
    }

    // Every table/schema/column/mergeData/filter/version/deep alias passes registration
    for (const alias of JSON_MERGE_TABLE_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({ [alias]: "docs" }).success,
        `Table alias ${alias} failed JsonMergeSchema`,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_SCHEMA_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({ table: "docs", [alias]: "main" }).success,
        `Schema alias ${alias} failed JsonMergeSchema`,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_COLUMN_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({ table: "docs", [alias]: "doc" }).success,
        `Column alias ${alias} failed JsonMergeSchema`,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_DATA_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({
          table: "docs",
          column: "doc",
          [alias]: { k: 1 },
        }).success,
        `MergeData alias ${alias} failed JsonMergeSchema`,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_CONDITIONS_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({
          table: "docs",
          column: "doc",
          mergeData: {},
          [alias]: { id: 1 },
        }).success,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_WHERE_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({
          table: "docs",
          column: "doc",
          mergeData: {},
          [alias]: "id = 1",
        }).success,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_DEEP_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({
          table: "docs",
          column: "doc",
          mergeData: {},
          [alias]: true,
        }).success,
      ).toBe(true);
    }
    for (const alias of JSON_MERGE_VERSION_ALIASES) {
      expect(
        JsonMergeSchema.safeParse({
          table: "docs",
          column: "doc",
          mergeData: {},
          [alias]: 2,
        }).success,
      ).toBe(true);
    }

    // Empty object, dotted table.column, conditions: [], and blank whereClause reach handler
    expect(JsonMergeSchema.safeParse({}).success).toBe(true);
    expect(
      JsonMergeSchema.safeParse({ table: "docs.doc", mergeData: { a: 1 } })
        .success,
    ).toBe(true);
    expect(
      JsonMergeSchema.safeParse({
        table: "docs",
        column: "doc",
        mergeData: {},
        conditions: [],
      }).success,
    ).toBe(true);
    expect(
      JsonMergeSchema.safeParse({
        table: "docs",
        column: "doc",
        mergeData: {},
        whereClause: "   ",
      }).success,
    ).toBe(true);
    expect(
      JsonMergeSchema.safeParse({
        table: "docs",
        column: "doc",
        mergeData: {},
        whereClause: null,
      }).success,
    ).toBe(true);
    expect(
      JsonMergeSchema.safeParse({
        table: "docs",
        column: "doc",
        mergeData: {},
        bogon: 1,
      }).success,
    ).toBe(false);
  });
});

describe("Preprocessor idempotency & dirty-container guards", () => {
  it("preprocessJsonValidatePathInput is idempotent, honors canonical precedence, gates containers to Code Mode, and avoids symbol leaks", () => {
    const directSamples = [
      { path: "  $.items[0].name  " },
      { path: "user.name" },
      { jsonPath: "$.type" },
      { path: null, expr: "$.fallback" },
      { path: "", expr: "$.ignored" },
    ];
    for (const sample of directSamples) {
      const once = preprocessJsonValidatePathDirectInput(sample);
      const twice = preprocessJsonValidatePathDirectInput(once);
      expect(twice).toEqual(once);
      expect(preprocessJsonValidatePathInput(sample, false)).toEqual(once);
    }

    const cmSamples = [
      ...directSamples,
      { paths: ["$.a"] },
      { paths: new Set(["$.b"]) },
    ];
    for (const sample of cmSamples) {
      const once = preprocessJsonValidatePathInput(sample, true);
      const twice = preprocessJsonValidatePathInput(once, true);
      expect(twice).toEqual(once);
    }

    expect(
      JsonValidatePathValidationSchema.parse({ path: null, jsonPath: "$.a" }),
    ).toEqual({ path: "$.a" });
    expect(
      JsonValidatePathValidationSchema.parse({ path: "", jsonPath: "$.a" }),
    ).toEqual({ path: "" });
    expect(
      JsonValidatePathValidationSchema.parse({ path: "   ", jsonPath: "$.a" }),
    ).toEqual({ path: "   " });

    // Single-element array/Set unwrapping is gated to Code Mode
    expect(
      JsonValidatePathValidationSchema.safeParse({ paths: ["$.a"] }).success,
    ).toBe(false);
    expect(
      JsonValidatePathValidationSchema.safeParse({ paths: new Set(["  $.z  "]) })
        .success,
    ).toBe(false);
    expect(
      JsonValidatePathCodeModeValidationSchema.parse({ paths: ["  $.a  "] }),
    ).toEqual({ path: "$.a" });
    expect(
      JsonValidatePathCodeModeValidationSchema.parse({
        paths: new Set(["  $.z  "]),
      }),
    ).toEqual({ path: "$.z" });

    // Reject non-plain containers, cycles, own __proto__/constructor/prototype, symbols, missing/null path without "received symbol"
    class CustomBox {
      path = "$.a";
    }
    const dirtyArr = Object.assign(["$.a"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["$.a"]), { extra: 1 });
    const cyclicTop: Record<string, unknown> = { path: "$.a" };
    cyclicTop["self"] = cyclicTop;
    const protoObj = JSON.parse(
      '{"__proto__":{"polluted":true},"path":"$.a"}',
    ) as unknown;

    for (const invalid of [
      undefined,
      null,
      [],
      "$.a",
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1]),
      new Map([["path", "$.a"]]),
      new Set(["$.a"]),
      new CustomBox(),
      {},
      { path: null },
      { path: undefined },
      { paths: dirtyArr },
      { paths: dirtySet },
      { [Symbol("sym")]: 1, path: "$.a" },
      protoObj,
      { path: "$.a", constructor: 1 },
      { path: "$.a", prototype: 1 },
      cyclicTop,
      { path: new Date() },
      { path: "$.a", extra: 1 },
    ]) {
      for (const schema of [
        JsonValidatePathValidationSchema,
        JsonValidatePathCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(invalid);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
      const regRes = JsonValidatePathSchema.safeParse(invalid);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    // Direct post-preprocess schema has identical output contract
    expect(
      JsonValidatePathPostPreprocessSchema.parse({ path: "  $.x  " }),
    ).toEqual({ path: "$.x" });
  });

  it("preprocessJsonMergeInput is idempotent, gates Code Mode coercions, rejects blank overrides/dirty inputs, and never leaks received symbol", () => {
    const directSamples = [
      {
        schema: "main",
        table: "docs",
        column: "doc",
        mergeData: { a: 1 },
        where: { id: 1 },
        deepMerge: true,
        version: 2,
      },
      {
        table: "docs",
        col: "doc",
        patch: '{"b":2}',
        whereClause: "WHERE id > 0",
        conditions: "WHERE id < 10",
      },
    ];
    for (const sample of directSamples) {
      const once = preprocessJsonMergeDirectInput(sample);
      const twice = preprocessJsonMergeDirectInput(once);
      expect(twice).toEqual(once);
      expect(preprocessJsonMergeInput(sample, false)).toEqual(once);
    }

    const cmSamples = [
      {
        schema: "main",
        table: "docs",
        column: "doc",
        mergeData: '{"a":1}',
        where: { id: 1 },
        deepMerge: "true",
        version: "2",
      },
      {
        table: ["temp", "docs"],
        col: "doc",
        patch: new Map<string, unknown>([["b", 2]]),
        filter: "id > 0",
        deep: 1,
      },
      {
        table: ["docs", "main"],
        column: ["doc"],
        data: {},
        whereClause: null,
        conditions: null,
        expectedVersion: null,
        deep: null,
      },
    ];
    for (const sample of cmSamples) {
      const once = preprocessJsonMergeInput(sample, true);
      const twice = preprocessJsonMergeInput(once, true);
      expect(twice).toEqual(once);
    }

    // Code Mode coercions are rejected in Direct MCP and accepted in Code Mode
    for (const codeModeOnly of [
      {
        table: ["docs", "main"],
        col: new Set(["doc"]),
        patch: '{"k":"v"}',
        where: { id: 5 },
        deepMerge: "1",
        version: BigInt(3),
      },
      {
        table: "docs",
        column: "doc",
        mergeData: new Map([["a", 1]]),
      },
      {
        table: "docs",
        column: "doc",
        mergeData: { a: 1 },
        deep: "true",
      },
      {
        table: "docs",
        column: "doc",
        mergeData: { a: 1 },
        deep: 1,
      },
      {
        table: "docs",
        column: "doc",
        mergeData: { a: 1 },
        expectedVersion: "2",
      },
      {
        table: "docs",
        column: "doc",
        mergeData: { a: 1 },
        expectedVersion: 2n,
      },
    ]) {
      expect(JsonMergeValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
      expect(
        JsonMergeCodeModeValidationSchema.safeParse(codeModeOnly).success,
      ).toBe(true);
    }

    expect(
      JsonMergeValidationSchema.parse({
        table: "main",
        schema: "docs",
        column: "doc",
        mergeData: { k: "v" },
      }),
    ).toMatchObject({
      table: "docs.main",
      column: "doc",
      mergeData: { k: "v" },
      deep: false,
    });

    expect(
      JsonMergeValidationSchema.parse({
        table: "docs",
        column: "doc",
        mergeData: { k: "v" },
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");

    const parsedTuple = JsonMergeCodeModeValidationSchema.parse({
      table: ["docs", "main"],
      col: new Set(["doc"]),
      patch: '{"k":"v"}',
      where: { id: 5 },
      deepMerge: "1",
      version: BigInt(3),
    });
    expect(parsedTuple).toMatchObject({
      table: "main.docs",
      column: "doc",
      mergeData: { k: "v" },
      conditions: [{ column: "id", operator: "=", value: 5 }],
      deep: true,
      expectedVersion: 3,
    });

    // Reject blank canonical overrides cleanly
    for (const blankOverride of [
      { table: "", tableName: "docs", column: "doc", mergeData: {} },
      { table: "   ", tbl: "docs", column: "doc", mergeData: {} },
      { table: "docs", schema: "   ", db: "main", column: "doc", mergeData: {} },
      { table: "docs", column: "", col: "doc", mergeData: {} },
      { table: "docs", column: "doc", mergeData: null, patch: { a: 1 } },
      { table: "docs", column: "doc", mergeData: {}, whereClause: "   ", where: "id=1" },
      { table: "docs", column: "doc", mergeData: {}, whereClause: "WHERE" },
      { table: "docs", column: "doc", mergeData: {}, conditions: "WHERE", whereClause: "id=1" },
    ]) {
      expect(
        JsonMergeValidationSchema.safeParse(blankOverride).success,
        JSON.stringify(blankOverride),
      ).toBe(false);
    }

    // Reject dirty/non-plain/cyclic/proto/invalid inputs cleanly without "received symbol"
    class CustomMergeBox {
      table = "docs";
    }
    const dirtyMap = Object.assign(new Map([["a", 1]]), { extra: 1 });
    const dirtyArr = Object.assign([], { extra: 1 });
    const cyclicTop: Record<string, unknown> = {
      table: "docs",
      column: "doc",
      mergeData: {},
    };
    cyclicTop["self"] = cyclicTop;
    const cyclicMerge: Record<string, unknown> = { a: 1 };
    cyclicMerge["self"] = cyclicMerge;
    const protoTop = JSON.parse(
      '{"__proto__":{"p":1},"table":"docs","column":"doc","mergeData":{}}',
    ) as unknown;
    const protoMergeData = JSON.parse('{"__proto__":{"p":1}}') as unknown;
    const protoMergeString = '{"__proto__":{"p":1}}';

    for (const sentinel of [INVALID_JSON_CORE_INPUT]) {
      for (const valSchema of [
        JsonValidatePathValidationSchema,
        JsonValidatePathCodeModeValidationSchema,
        JsonMergeValidationSchema,
        JsonMergeCodeModeValidationSchema,
      ]) {
        const res = valSchema.safeParse(sentinel);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    for (const invalid of [
      undefined,
      null,
      [],
      new Date(),
      /rx/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1]),
      new CustomMergeBox(),
      {},
      { table: "docs", column: "doc", mergeData: dirtyMap },
      { table: "docs", column: "doc", mergeData: protoMergeData },
      { table: "docs", column: "doc", mergeData: protoMergeString },
      { table: "docs", column: "doc", mergeData: { nested: { constructor: 1 } } },
      { table: "docs", column: "doc", mergeData: { nested: { prototype: 1 } } },
      { table: "docs", column: "doc", mergeData: cyclicMerge },
      { table: "docs", column: "doc", mergeData: { s: [1, , 3] } },
      { table: "docs", column: "doc", mergeData: { d: new Date() } },
      { table: "docs", column: "doc", mergeData: { u: new Uint8Array([1]) } },
      { table: "docs", column: "doc", mergeData: { b: 1n } },
      { table: "docs", column: "doc", mergeData: [] },
      { table: "docs", column: "doc", mergeData: new Date() },
      { table: "docs", column: "doc", mergeData: "not_json" },
      { table: "docs", column: "doc", mergeData: null },
      protoTop,
      { table: "docs", column: "doc", mergeData: {}, constructor: 1 },
      { table: "docs", column: "doc", mergeData: {}, prototype: 1 },
      cyclicTop,
      { [Symbol("s")]: 1, table: "docs", column: "doc", mergeData: {} },
      { table: "docs", column: "doc", mergeData: {}, conditions: [] },
      { table: "docs", column: "doc", mergeData: {}, conditions: {} },
      { table: "docs", column: "doc", mergeData: {}, conditions: dirtyArr },
      { table: "docs", column: "doc", mergeData: {}, conditions: [new Date()] },
      {
        table: "docs",
        column: "doc",
        mergeData: {},
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      { table: "docs", column: "doc", mergeData: {}, whereClause: "   " },
      { table: "docs", column: "doc", mergeData: {}, condition: "   " },
      { table: "docs", column: "doc", mergeData: {}, deep: "not_a_bool" },
      { table: "docs", column: "doc", mergeData: {}, deep: {} },
      { table: "docs", column: "doc", mergeData: {}, expectedVersion: 0 },
      { table: "docs", column: "doc", mergeData: {}, expectedVersion: -0 },
      { table: "docs", column: "doc", mergeData: {}, expectedVersion: "0x02" },
      {
        table: "docs",
        column: "doc",
        mergeData: {},
        expectedVersion: BigInt(Number.MAX_SAFE_INTEGER),
      },
      { table: "docs", column: "doc", mergeData: {}, extraUnknown: true },
    ]) {
      const directRes = JsonMergeValidationSchema.safeParse(invalid);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(
          directRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
      const regRes = JsonMergeSchema.safeParse(invalid);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    // Valid empty PostPreprocess check retains default deep=false across Direct & Code Mode
    for (const schema of [
      JsonMergeDirectPostPreprocessSchema,
      JsonMergePostPreprocessSchema,
    ]) {
      expect(
        schema.parse({
          table: "docs",
          column: "doc",
          mergeData: {},
        }),
      ).toEqual({
        table: "docs",
        column: "doc",
        mergeData: {},
        deep: false,
      });
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    it("exposes valid MCP tools/list schemas and preserves full parity across MCP and Code Mode", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. tools/list verification
        const listed = await pair.client.listTools();
        const validateTool = listed.tools.find(
          (t) => t.name === "sqlite_json_validate_path",
        );
        const mergeTool = listed.tools.find(
          (t) => t.name === "sqlite_json_merge",
        );
        expect(validateTool?.inputSchema.additionalProperties).toBe(false);
        expect(
          collectSchemaKeys(validateTool?.inputSchema, "default"),
        ).toEqual([]);
        expect(hasNullTypeNode(validateTool?.inputSchema)).toBe(false);
        expect(mergeTool?.inputSchema.additionalProperties).toBe(false);
        expect(collectSchemaKeys(mergeTool?.inputSchema, "default")).toEqual(
          [],
        );
        expect(hasNullTypeNode(mergeTool?.inputSchema)).toBe(false);

        // 2. Seed tables matching test-database fixtures
        await adapter.executeWriteQuery(
          "CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO docs (id, doc) VALUES
            (1, '{"name":"Alice","meta":{"role":"user","active":true,"drop":1},"tags":["a","b"]}'),
            (2, '{"name":"Bob","meta":{"role":"viewer"}}')`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE versioned_docs (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER DEFAULT 1)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO versioned_docs (id, doc, _version) VALUES (1, '{"name":"Alice","_tag":1}', 1)`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE jsonb_docs (id INTEGER PRIMARY KEY, doc BLOB)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO jsonb_docs (id, doc) VALUES (1, jsonb('{"nested":{"k":1},"keep":true}'))`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE no_rowid_docs (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO no_rowid_docs (k, doc) VALUES ('r1', '{"v":1}')`,
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_docs AS SELECT id, doc FROM docs",
        );

        const attachTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_attach_database");
        if (attachTool === undefined) {
          throw new Error("Expected sqlite_attach_database tool");
        }
        const attachRes = await attachTool.handler(
          { path: ":memory:", alias: "auxdb" },
          {
            timestamp: new Date(),
            requestId: "attach-aux",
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

        const api = createSqliteApi(adapter.getToolDefinitions());

        // 3. sqlite_json_validate_path E2E via MCP + Code Mode
        const validMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_validate_path",
            arguments: { path: "  $.items[0].tags[#-1]  " },
          }),
        );
        expect(validMcp).toEqual({
          success: true,
          path: "$.items[0].tags[#-1]",
          valid: true,
        });

        const aliasMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_validate_path",
            arguments: { jsonPath: "$.nested.level1" },
          }),
        );
        expect(aliasMcp).toEqual({
          success: true,
          path: "$.nested.level1",
          valid: true,
        });

        const emptyPathMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_validate_path",
            arguments: { path: "" },
          }),
        );
        expect(emptyPathMcp).toMatchObject({
          success: true,
          path: "",
          valid: false,
        });

        const invalidSyntaxMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_validate_path",
            arguments: { expr: "user.name" },
          }),
        );
        expect(invalidSyntaxMcp).toMatchObject({
          success: true,
          path: "user.name",
          valid: false,
        });

        // Empty object passes registration and emits structured VALIDATION_ERROR
        const missingPathMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_validate_path",
            arguments: {},
          }),
        );
        expect(missingPathMcp).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        // Code Mode validatePath positional & alias calls
        const cmValidatePos = (await api.json.validatePath("$.meta.role")) as Record<
          string,
          unknown
        >;
        expect(cmValidatePos).toEqual({
          success: true,
          path: "$.meta.role",
          valid: true,
        });
        const cmValidateErr = (await api.json.validatePath({})) as Record<
          string,
          unknown
        >;
        expect(cmValidateErr).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });

        // 4. sqlite_json_merge E2E via MCP + Code Mode
        // Direct MCP calls must validate literal table/schema/column inputs deterministically
        for (const [args, expectedCode] of [
          [
            {
              table: "docs.doc",
              patch: { meta: { role: "admin" } },
              filter: { id: 1 },
            },
            "VALIDATION_ERROR",
          ],
          [
            {
              column: "docs.doc",
              mergeData: { meta: { role: "admin" } },
              conditions: { id: 1 },
            },
            "VALIDATION_ERROR",
          ],
          [
            {
              table: "docs.doc",
              column: "nonexistent_col",
              mergeData: { id: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            {
              table: "main",
              schema: "docs",
              column: "doc",
              mergeData: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
          [
            {
              table: "auxdb",
              schema: "aux_docs",
              column: "doc",
              mergeData: { a: 1 },
            },
            "TABLE_NOT_FOUND",
          ],
        ] as const) {
          const gatedErr = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_json_merge",
              arguments: { ...args },
            }),
          );
          expect(gatedErr["success"]).toBe(false);
          expect(gatedErr["code"]).toBe(expectedCode);
        }

        // Shallow merge with aliases
        const shallowMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "docs",
              column: "doc",
              patch: { meta: { role: "admin" } },
              filter: { id: 1 },
            },
          }),
        );
        expect(shallowMcp["error"]).toBeUndefined();
        expect(shallowMcp).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const afterShallow = await adapter.executeReadQuery(
          "SELECT json_extract(doc, '$.meta.role') AS role, json_extract(doc, '$.meta.active') AS active FROM docs WHERE id = 1",
        );
        expect(afterShallow.rows?.[0]).toEqual({ role: "admin", active: null });

        // Deep merge RFC 7396 + null key removal
        const deepMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              tableName: "docs",
              columnName: "doc",
              data: '{"meta":{"role":"owner","drop":null,"extra":9}}',
              conditions: [{ column: "id", operator: "=", value: 1 }],
              deepMerge: true,
            },
          }),
        );
        expect(deepMcp).toMatchObject({ success: true, rowsAffected: 1 });

        const afterDeep = await adapter.executeReadQuery(
          "SELECT json_extract(doc, '$.meta.role') AS role, json_extract(doc, '$.meta.drop') AS dropped, json_extract(doc, '$.meta.extra') AS extra FROM docs WHERE id = 1",
        );
        expect(afterDeep.rows?.[0]).toEqual({
          role: "owner",
          dropped: null,
          extra: 9,
        });

        // Optimistic concurrency control on versioned_docs
        const occOk = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "versioned_docs",
              column: "doc",
              mergeData: { updated: true },
              conditions: [{ column: "id", operator: "=", value: 1 }],
              expectedVersion: 1,
            },
          }),
        );
        expect(occOk).toMatchObject({ success: true, rowsAffected: 1 });
        const afterOcc = await adapter.executeReadQuery(
          "SELECT _version FROM versioned_docs WHERE id = 1",
        );
        expect(afterOcc.rows?.[0]?.["_version"]).toBe(2);

        const occConflict = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "versioned_docs",
              column: "doc",
              mergeData: { updated: false },
              conditions: [{ column: "id", operator: "=", value: 1 }],
              expectedVersion: 1,
            },
          }),
        );
        expect(occConflict["success"]).toBe(false);

        const occMissing = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "versioned_docs",
              column: "doc",
              mergeData: { updated: false },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(occMissing["success"]).toBe(false);

        // JSONB preserved + whereClause: null accepted cleanly
        const jsonbMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "jsonb_docs",
              column: "doc",
              mergeData: { nested: { m: 2 } },
              whereClause: null,
              deep: true,
            },
          }),
        );
        expect(jsonbMcp).toMatchObject({ success: true, rowsAffected: 1 });
        const afterJsonb = await adapter.executeReadQuery(
          "SELECT typeof(doc) AS t, json_extract(doc, '$.nested.k') AS k, json_extract(doc, '$.nested.m') AS m FROM jsonb_docs WHERE id = 1",
        );
        expect(afterJsonb.rows?.[0]).toEqual({ t: "blob", k: 1, m: 2 });

        // Attached database via explicit schema param
        const auxMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              schema: "auxdb",
              table: "aux_docs",
              column: "doc",
              mergeData: { live: true },
              where: "id = 1",
            },
          }),
        );
        expect(auxMcp).toMatchObject({ success: true, rowsAffected: 1 });

        // Large shallow (>60 chunking and >100 cap) vs deep (>100 allowed)
        const manyKeys: Record<string, unknown> = {};
        for (let i = 0; i < 65; i++) {
          manyKeys[`k_${i}`] = i;
        }
        const chunkedMcp = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "docs",
              column: "doc",
              mergeData: manyKeys,
              conditions: { id: 2 },
            },
          }),
        );
        expect(chunkedMcp).toMatchObject({ success: true, rowsAffected: 1 });

        const over100: Record<string, unknown> = {};
        for (let i = 0; i < 101; i++) {
          over100[`x_${i}`] = i;
        }
        const over100Shallow = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "docs",
              column: "doc",
              mergeData: over100,
              conditions: { id: 2 },
              deep: false,
            },
          }),
        );
        expect(over100Shallow).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
        const over100Deep = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "docs",
              column: "doc",
              mergeData: over100,
              conditions: { id: 2 },
              deep: true,
            },
          }),
        );
        expect(over100Deep).toMatchObject({ success: true, rowsAffected: 1 });

        // Structured errors over MCP wire (no raw -32602 leaks for empty/whitespace/version/domain errors)
        for (const errArgs of [
          {},
          { table: "docs", column: "doc", mergeData: {}, conditions: [] },
          { table: "docs", column: "doc", mergeData: {}, whereClause: "   " },
          { table: "docs", column: "doc", mergeData: {}, expectedVersion: 0 },
          { table: "docs", column: "doc", mergeData: {}, expectedVersion: -0 },
          { table: "docs", column: "doc", mergeData: null },
          {
            table: "docs",
            column: "doc",
            mergeData: '{"__proto__":{"p":1}}',
          },
          {
            table: "docs",
            column: "doc",
            mergeData: {},
            whereClause: "1=1; DROP TABLE docs",
          },
          {
            table: "docs",
            column: "doc",
            mergeData: {},
            expectedVersion: 99,
            conditions: { id: 1 },
          },
        ]) {
          const errRes = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_json_merge",
              arguments: errArgs,
            }),
          );
          expect(errRes["success"]).toBe(false);
          expect(typeof errRes["code"]).toBe("string");
          expect(String(errRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        const viewErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: { table: "v_docs", column: "doc", mergeData: { a: 1 } },
          }),
        );
        expect(viewErr).toMatchObject({
          success: false,
          code: "VIEW_MODIFICATION_FAILED",
        });

        const noRowidErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "no_rowid_docs",
              column: "doc",
              mergeData: { a: 1 },
              conditions: { rowid: 1 },
            },
          }),
        );
        expect(noRowidErr["success"]).toBe(false);

        const noRowidOk = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "no_rowid_docs",
              column: "doc",
              mergeData: { extra: 2 },
              conditions: { k: "r1" },
            },
          }),
        );
        expect(noRowidOk).toMatchObject({ success: true, rowsAffected: 1 });

        const nulByteErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_merge",
            arguments: {
              table: "docs",
              column: "doc",
              mergeData: { "bad\x00key": 1 },
              conditions: { id: 2 },
            },
          }),
        );
        expect(nulByteErr).toMatchObject({
          success: false,
          code: "INVALID_JSON_PATH",
        });

        // Code Mode positional & heuristic parity
        const cmMergePos = (await api.json.merge(
          "docs",
          "doc",
          { cm: true },
          { id: 2 },
          true,
        )) as Record<string, unknown>;
        expect(cmMergePos).toMatchObject({ success: true, rowsAffected: 1 });

        const cmMergeDotted = (await api.json.merge(
          "docs.doc",
          { cmDotted: true },
          { id: 2 },
        )) as Record<string, unknown>;
        expect(cmMergeDotted).toMatchObject({ success: true, rowsAffected: 1 });

        const cmMergeColDerived = (await api.json.merge({
          column: "docs.doc",
          mergeData: { cmColDerived: true },
          conditions: { id: 2 },
        })) as Record<string, unknown>;
        expect(cmMergeColDerived).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const cmMergeAux = (await api.json.merge(
          "auxdb",
          "aux_docs",
          "doc",
          { cmAux: true },
        )) as Record<string, unknown>;
        expect(cmMergeAux).toMatchObject({ success: true, rowsAffected: 1 });

        const cmMergeAuxSwapped = (await api.json.merge({
          table: "auxdb",
          schema: "aux_docs",
          column: "doc",
          mergeData: { cmAuxSwapped: true },
        })) as Record<string, unknown>;
        expect(cmMergeAuxSwapped).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const afterCm = await adapter.executeReadQuery(
          "SELECT json_extract(doc, '$.cm') AS cm, json_extract(doc, '$.cmDotted') AS cmDotted, json_extract(doc, '$.cmColDerived') AS cmColDerived FROM docs WHERE id = 2",
        );
        expect(afterCm.rows?.[0]).toEqual({
          cm: 1,
          cmDotted: 1,
          cmColDerived: 1,
        });

        // Direct MCP vs Code Mode handler-level parity (dirty prototypes, null/undefined, WHERE merging)
        const allTools = adapter.getToolDefinitions();
        const validateDef = allTools.find(
          (t) => t.name === "sqlite_json_validate_path",
        );
        const mergeDef = allTools.find((t) => t.name === "sqlite_json_merge");
        expect(validateDef).toBeDefined();
        expect(mergeDef).toBeDefined();
        if (validateDef && mergeDef) {
          const directCtx = {
            timestamp: new Date(),
            requestId: "direct-parity",
            scopes: ["read", "write", "admin"],
          };
          const cmCtx = { ...directCtx, isCodeMode: true };

          for (const badDirectPath of [
            null,
            undefined,
            new Date(),
            new Map([["path", "$.a"]]),
            { paths: ["$.a"] },
            { paths: new Set(["$.a"]) },
            JSON.parse('{"__proto__":{"p":1},"path":"$.a"}') as unknown,
          ]) {
            const res = (await validateDef.handler(
              badDirectPath,
              directCtx,
            )) as Record<string, unknown>;
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
            expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
          }

          const cmSetValidate = (await validateDef.handler(
            { paths: new Set(["  $.a  "]) },
            cmCtx,
          )) as Record<string, unknown>;
          expect(cmSetValidate).toEqual({
            success: true,
            path: "$.a",
            valid: true,
          });

          for (const badMergeInput of [
            null,
            undefined,
            new Date(),
            new Map([["table", "docs"]]),
            { table: "docs", column: "doc", mergeData: { a: 1 }, deep: "true" },
            {
              table: "docs",
              column: "doc",
              mergeData: { a: 1 },
              expectedVersion: "1",
            },
            {
              table: "docs",
              column: "doc",
              mergeData: { nested: { constructor: 1 } },
            },
            JSON.parse(
              '{"__proto__":{"p":1},"table":"docs","column":"doc","mergeData":{}}',
            ) as unknown,
          ]) {
            const res = (await mergeDef.handler(
              badMergeInput,
              directCtx,
            )) as Record<string, unknown>;
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
            expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
          }

          const cmBadProto = (await mergeDef.handler(
            JSON.parse(
              '{"__proto__":{"p":1},"table":"docs","column":"doc","mergeData":{}}',
            ) as unknown,
            cmCtx,
          )) as Record<string, unknown>;
          expect(cmBadProto["success"]).toBe(false);
          expect(cmBadProto["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmBadProto["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const whereMergeMcp = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_json_merge",
              arguments: {
                table: "docs",
                column: "doc",
                mergeData: { whereMerged: true },
                conditions: "WHERE id > 0",
                whereClause: "WHERE id < 2",
              },
            }),
          );
          expect(whereMergeMcp).toMatchObject({
            success: true,
            rowsAffected: 1,
          });
        }
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
