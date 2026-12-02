/**
 * Unit, Dual-Schema MCP registration, preprocessing, and E2E tests for
 * `sqlite_json_set` and `sqlite_json_remove` across native and WASM backends.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  INVALID_JSON_CORE_INPUT,
  JsonArrayAppendPostPreprocessSchema,
  JsonRemoveCodeModeValidationSchema,
  JsonRemoveDirectPostPreprocessSchema,
  JsonRemovePostPreprocessSchema,
  JsonRemoveSchema,
  JsonRemoveValidationSchema,
  JsonSetCodeModeValidationSchema,
  JsonSetDirectPostPreprocessSchema,
  JsonSetPostPreprocessSchema,
  JsonSetSchema,
  JsonSetValidationSchema,
  preprocessJsonRemoveDirectInput,
  preprocessJsonRemoveInput,
  preprocessJsonSetDirectInput,
  preprocessJsonSetInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import {
  JSON_REMOVE_PATHS_ALIASES,
  JSON_SET_PATH_ALIASES,
  JSON_SET_SETS_ALIASES,
  JSON_SET_VALUE_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/set-remove-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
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
    throw new Error("Missing content array in MCP tool response");
  }
  const textEntry = result["content"].find(
    (entry): entry is { type: "text"; text: string } =>
      isRecord(entry) &&
      entry["type"] === "text" &&
      typeof entry["text"] === "string",
  );
  if (!textEntry) {
    throw new Error("Missing text entry in MCP tool response");
  }
  const parsed: unknown = JSON.parse(textEntry.text);
  if (!isRecord(parsed)) {
    throw new Error("Tool response JSON did not parse to an object");
  }
  return parsed;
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

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-set-remove-native-"),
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
    name: "db-mcp-set-remove-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "set-remove-test-client",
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

describe("Dual-schema MCP registration contracts (set & remove)", () => {
  it("JsonSetSchema emits strict JSON Schema with zero defaults, zero null types, all descriptions, and all aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonSetSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(jsonSchema["required"]).toBeUndefined();
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) {
      throw new Error("Missing properties in JsonSetSchema");
    }

    const expectedKeys = [
      "table",
      ...JSON_MERGE_TABLE_ALIASES,
      "schema",
      ...JSON_MERGE_SCHEMA_ALIASES,
      "column",
      ...JSON_MERGE_COLUMN_ALIASES,
      "path",
      ...JSON_SET_PATH_ALIASES,
      "value",
      ...JSON_SET_VALUE_ALIASES,
      "sets",
      ...JSON_SET_SETS_ALIASES,
      "conditions",
      ...JSON_MERGE_CONDITIONS_ALIASES,
      "whereClause",
      ...JSON_MERGE_WHERE_ALIASES,
      "expectedVersion",
      ...JSON_MERGE_VERSION_ALIASES,
    ];
    for (const key of expectedKeys) {
      const prop = props[key];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
      }
    }

    const setsProp = props["sets"];
    expect(isRecord(setsProp)).toBe(true);
    if (isRecord(setsProp)) {
      expect(setsProp["type"]).toBe("array");
      const items = setsProp["items"];
      expect(isRecord(items)).toBe(true);
      if (isRecord(items) && isRecord(items["properties"])) {
        expect(items["additionalProperties"]).toBe(false);
        expect(items["required"]).toEqual(["path", "value"]);
        const itemPath = items["properties"]["path"];
        const itemVal = items["properties"]["value"];
        expect(isRecord(itemPath) && typeof itemPath["description"]).toBe(
          "string",
        );
        expect(isRecord(itemVal) && typeof itemVal["description"]).toBe(
          "string",
        );
      }
    }

    expect(
      JsonSetSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        unknownParam: true,
      }).success,
    ).toBe(false);
    expect(JsonSetSchema.safeParse({}).success).toBe(true);
    expect(
      JsonSetSchema.safeParse({
        table: "docs.doc",
        path: "$.a",
        value: null,
        whereClause: null,
        expectedVersion: null,
      }).success,
    ).toBe(true);
  });

  it("JsonRemoveSchema emits strict JSON Schema with zero defaults, zero null types, all descriptions, and all aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonRemoveSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(jsonSchema["required"]).toBeUndefined();
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) {
      throw new Error("Missing properties in JsonRemoveSchema");
    }

    const expectedKeys = [
      "table",
      ...JSON_MERGE_TABLE_ALIASES,
      "schema",
      ...JSON_MERGE_SCHEMA_ALIASES,
      "column",
      ...JSON_MERGE_COLUMN_ALIASES,
      "path",
      ...JSON_SET_PATH_ALIASES,
      "paths",
      ...JSON_REMOVE_PATHS_ALIASES,
      "conditions",
      ...JSON_MERGE_CONDITIONS_ALIASES,
      "whereClause",
      ...JSON_MERGE_WHERE_ALIASES,
      "expectedVersion",
      ...JSON_MERGE_VERSION_ALIASES,
    ];
    for (const key of expectedKeys) {
      const prop = props[key];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
      }
    }

    expect(
      JsonRemoveSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        extraKey: 123,
      }).success,
    ).toBe(false);
    expect(JsonRemoveSchema.safeParse({}).success).toBe(true);
    expect(
      JsonRemoveSchema.safeParse({
        table: "docs.doc",
        paths: ["$.a", "$.b"],
        whereClause: null,
        expectedVersion: null,
      }).success,
    ).toBe(true);
  });

  it("preprocessors separate Direct MCP vs Code Mode, preserve value:null & _rawConditionMap, enforce canonical precedence, and reject dirty inputs without symbol leaks", () => {
    const setRaw = {
      tableName: ["docs"],
      database: new Set(["main"]),
      col: ["doc"],
      json_path: "  $.title  ",
      newValue: null,
      filter: [{ column: "id", operator: "=", value: 1 }],
      expected_version: "2",
    };
    // Direct MCP rejects Code Mode containers and string expectedVersion
    expect(JsonSetValidationSchema.safeParse(setRaw).success).toBe(false);
    const setOnce = preprocessJsonSetInput(setRaw, true);
    expect(setOnce).not.toBe(INVALID_JSON_CORE_INPUT);
    expect(setOnce).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.title",
      value: null,
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });
    expect(preprocessJsonSetInput(setOnce, true)).toEqual(setOnce);
    expect(JsonSetPostPreprocessSchema.safeParse(setOnce).success).toBe(true);
    expect(JsonSetCodeModeValidationSchema.parse(setRaw)).toEqual(setOnce);

    // Direct MCP literal normalization & idempotence
    const directSetRaw = {
      tableName: "docs",
      database: "main",
      col: "doc",
      json_path: "  $.title  ",
      newValue: null,
      filter: [{ column: "id", operator: "=", value: 1 }],
      expected_version: 2,
      sets: [{ path: "  $.extra  ", value: { ok: true } }],
    };
    const directSetOnce = preprocessJsonSetDirectInput(directSetRaw);
    expect(directSetOnce).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.title",
      value: null,
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
      sets: [{ path: "$.extra", value: { ok: true } }],
    });
    expect(preprocessJsonSetDirectInput(directSetOnce)).toEqual(directSetOnce);
    expect(JsonSetDirectPostPreprocessSchema.safeParse(directSetOnce).success).toBe(true);
    expect(JsonSetValidationSchema.parse(directSetRaw)).toEqual(directSetOnce);

    // Non-enumerable _rawConditionMap survives preprocessing
    const condArr = [{ column: "id", operator: "=", value: 1 }];
    Object.defineProperty(condArr, "_rawConditionMap", {
      value: { id: 1 },
      enumerable: false,
    });
    const setWithRaw = preprocessJsonSetInput({
      table: "docs",
      column: "doc",
      path: "$.a",
      value: 1,
      conditions: condArr,
    });
    expect(isRecord(setWithRaw)).toBe(true);
    if (isRecord(setWithRaw) && Array.isArray(setWithRaw["conditions"])) {
      expect(
        Reflect.get(setWithRaw["conditions"], "_rawConditionMap"),
      ).toEqual({ id: 1 });
    }

    // Remove Code Mode preprocessor handles CSV / JSON-string / Set / array path and BigInt version;
    // Direct MCP rejects Set/BigInt while allowing documented CSV string `paths`
    const remRaw = {
      tbl: "docs",
      field: "doc",
      path: new Set(["  $.a  ", "$.b"]),
      where: "id > 0",
      version: 3n,
    };
    expect(JsonRemoveValidationSchema.safeParse(remRaw).success).toBe(false);
    const remOnce = preprocessJsonRemoveInput(remRaw, true);
    expect(remOnce).toEqual({
      table: "docs",
      column: "doc",
      paths: ["$.a", "$.b"],
      whereClause: "id > 0",
      expectedVersion: 3,
    });
    expect(preprocessJsonRemoveInput(remOnce, true)).toEqual(remOnce);
    expect(JsonRemovePostPreprocessSchema.safeParse(remOnce).success).toBe(
      true,
    );
    expect(JsonRemoveCodeModeValidationSchema.parse(remRaw)).toEqual(remOnce);

    const directRemRaw = {
      tbl: "docs",
      field: "doc",
      paths: "  $.a  , $.b",
      where: "WHERE id > 0",
      version: 3,
    };
    const directRemOnce = preprocessJsonRemoveDirectInput(directRemRaw);
    expect(directRemOnce).toEqual({
      table: "docs",
      column: "doc",
      paths: ["$.a", "$.b"],
      whereClause: "id > 0",
      expectedVersion: 3,
    });
    expect(preprocessJsonRemoveDirectInput(directRemOnce)).toEqual(directRemOnce);
    expect(JsonRemoveValidationSchema.parse(directRemRaw)).toEqual(directRemOnce);

    // SQL predicate strings in `conditions` merge cleanly with `whereClause`; bare WHERE and blanks fail
    expect(
      JsonSetValidationSchema.parse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    for (const badFilter of [
      { table: "docs", column: "doc", path: "$.a", value: 1, whereClause: "WHERE" },
      { table: "docs", column: "doc", path: "$.a", value: 1, conditions: "WHERE" },
      { table: "docs", column: "doc", path: "$.a", value: 1, conditions: "id > 1", whereClause: "   " },
      { table: "docs", column: "doc", path: "$.a", value: 1, conditions: "   ", whereClause: "id < 5" },
      { table: "docs", column: "doc", path: "$.a", value: 1, whereClause: "   ", where: "id = 1" },
    ]) {
      expect(JsonSetValidationSchema.safeParse(badFilter).success).toBe(false);
    }

    // Blank canonical overrides never fall back to aliases in Direct MCP
    for (const blankOverride of [
      { table: "   ", tableName: "docs", column: "doc", path: "$.a", value: 1 },
      { table: "docs", schema: "   ", db: "main", column: "doc", path: "$.a", value: 1 },
      { table: "docs", column: "   ", col: "doc", path: "$.a", value: 1 },
      { table: "docs", column: "doc", path: "$.a", value: 1, conditions: [], filter: { id: 1 } },
      { table: "docs", column: "doc", sets: [], updates: [{ path: "$.a", value: 1 }] },
    ]) {
      expect(JsonSetValidationSchema.safeParse(blankOverride).success).toBe(false);
    }
    expect(
      preprocessJsonSetDirectInput({
        table: "docs",
        column: "doc",
        path: "   ",
        jsonPath: "$.a",
        value: 1,
      }),
    ).toEqual({
      table: "docs",
      column: "doc",
      path: "   ",
      value: 1,
    });
    expect(
      JsonRemoveValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        paths: [],
        keys: ["$.a"],
      }).success,
    ).toBe(false);

    // Direct MCP preserves literal schema/table; Code Mode allows main/temp swap
    expect(
      preprocessJsonSetDirectInput({
        schema: "docs",
        table: "main",
        column: "doc",
        path: "$.a",
        value: 1,
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      path: "$.a",
      value: 1,
    });
    expect(
      preprocessJsonSetInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
          path: "$.a",
          value: 1,
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.a",
      value: 1,
    });
    expect(
      preprocessJsonRemoveDirectInput({
        schema: "docs",
        table: "main",
        column: "doc",
        path: "$.a",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      path: "$.a",
    });
    expect(
      preprocessJsonRemoveInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
          path: "$.a",
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.a",
    });

    // Non-plain prototypes, dirty containers, own __proto__/constructor/prototype, Symbols, and WeakSet cycles rejected without symbol leaks
    const sym = Symbol("extra");
    const dirtyArr = Object.assign(["docs"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["$.a"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["$.a", 1]]), { [sym]: 1 });
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const protoEntry = JSON.parse(
      '{"__proto__":{"polluted":true},"path":"$.a","value":1}',
    ) as unknown;
    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "doc", path: "$.a", value: 1 },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "docs", column: "doc", path: "$.a", value: 1 },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "docs", column: "doc", path: "$.a", value: 1 },
      "prototype",
      { value: 1, enumerable: false },
    );
    class CustomInput {
      table = "docs";
      column = "doc";
      path = "$.a";
      value = 1;
    }
    const cyclicTop: Record<string, unknown> = {
      table: "docs",
      column: "doc",
      path: "$.a",
      value: 1,
    };
    cyclicTop["extra"] = cyclicTop;
    const cyclicVal: Record<string, unknown> = { a: 1 };
    cyclicVal["self"] = cyclicVal;
    const cyclicCond: Record<string, unknown> = { id: 1 };
    cyclicCond["self"] = cyclicCond;
    const cyclicSetItem: Record<string, unknown> = { path: "$.a" };
    cyclicSetItem["value"] = cyclicSetItem;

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
      new CustomInput(),
      Object.create({ table: "docs", column: "doc", path: "$.a", value: 1 }),
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      { [sym]: 1 },
      { table: "docs", column: "doc", path: "$.a", value: 1, constructor: 1 },
      { table: "docs", column: "doc", path: "$.a", value: 1, prototype: 1 },
      protoObj,
      { table: dirtyArr, column: "doc", path: "$.a", value: 1 },
      { table: ["docs"], column: "doc", path: "$.a", value: 1 },
      { table: "docs", column: new Set(["doc"]), path: "$.a", value: 1 },
      { table: "docs", column: "doc", path: ["$.a"], value: 1 },
      { table: "docs", column: "doc", path: "$.a", value: new Date() },
      { table: "docs", column: "doc", path: "$.a", value: new URL("https://example.com") },
      { table: "docs", column: "doc", path: "$.a", value: new Int32Array([1]) },
      { table: "docs", column: "doc", path: "$.a", value: { constructor: 1 } },
      { table: "docs", column: "doc", path: "$.a", value: cyclicVal },
      { table: "docs", column: "doc", sets: dirtyMap },
      { table: "docs", column: "doc", sets: { "$.a": 1 } },
      { table: "docs", column: "doc", sets: '[{"path":"$.a","value":1}]' },
      { table: "docs", column: "doc", sets: new Set([{ path: "$.a", value: 1 }]) },
      { table: "docs", column: "doc", sets: [protoEntry] },
      { table: "docs", column: "doc", sets: [{ path: "$.a", value: { prototype: 1 } }] },
      { table: "docs", column: "doc", sets: [{ path: "$.a", value: new Date() }] },
      { table: "docs", column: "doc", sets: [cyclicSetItem] },
      { table: "docs", column: "doc", sets: new Array(2) },
      { table: "docs", column: "doc", path: new Date(), value: 1 },
      { table: "docs", column: "doc", conditions: new Date(), path: "$.a", value: 1 },
      { table: "docs", column: "doc", conditions: new Set([{ column: "id", operator: "=", value: 1 }]), path: "$.a", value: 1 },
      { table: "docs", column: "doc", conditions: new Map([["id", 1]]), path: "$.a", value: 1 },
      { table: "docs", column: "doc", conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }], path: "$.a", value: 1 },
      { table: "docs", column: "doc", conditions: cyclicCond, path: "$.a", value: 1 },
    ]) {
      const res = JsonSetValidationSchema.safeParse(bad);
      expect(res.success, `Expected JsonSetValidationSchema rejection for ${String(bad)}`).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    for (const badRem of [
      null,
      undefined,
      [],
      new Date(),
      /rx/,
      new URL("https://example.com"),
      new WeakSet(),
      new CustomInput(),
      Object.create({ table: "docs", column: "doc", path: "$.a" }),
      { table: "docs", column: "doc", path: "$.a", [sym]: 1 },
      { table: "docs", column: "doc", path: "$.a", constructor: 1 },
      { table: "docs", column: "doc", path: "$.a", prototype: 1 },
      protoObj,
      { table: "docs", column: "doc", paths: dirtySet },
      { table: "docs", column: "doc", paths: new Set(["$.a"]) },
      { table: "docs", column: "doc", paths: new Array(2) },
      { table: "docs", column: "doc", path: dirtyArr },
      { table: "docs", column: "doc", path: ["$.a"] },
      { table: "docs", column: "doc", path: "$.a", conditions: cyclicCond },
    ]) {
      const res = JsonRemoveValidationSchema.safeParse(badRem);
      expect(res.success, `Expected JsonRemoveValidationSchema rejection for ${String(badRem)}`).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    // sets item validation and expectedVersion edge rejections
    expect(
      JsonSetValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sets: [{ path: "$.a", value: 1, extraProp: true }],
      }).success,
    ).toBe(false);
    expect(
      JsonSetValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sets: [{ path: "$.a" }],
      }).success,
    ).toBe(false);

    for (const badVer of [
      0,
      -1,
      1.5,
      "",
      "   ",
      "1",
      "0x10",
      1n,
      true,
      {},
      Number.MAX_SAFE_INTEGER,
    ]) {
      expect(
        JsonSetValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          path: "$.a",
          value: 1,
          expectedVersion: badVer,
        }).success,
      ).toBe(false);
      expect(
        JsonRemoveValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          path: "$.a",
          expectedVersion: badVer,
        }).success,
      ).toBe(false);
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    it("exposes strict tools/list schemas and handles happy paths, edge cases, domain errors, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. tools/list verification
        const listed = await pair.client.listTools();
        for (const name of ["sqlite_json_set", "sqlite_json_remove"] as const) {
          const tool = listed.tools.find((t) => t.name === name);
          expect(tool).toBeDefined();
          expect(tool?.inputSchema.additionalProperties).toBe(false);
          expect(tool?.inputSchema.required).toBeUndefined();
          expect(collectSchemaKeys(tool?.inputSchema, "default")).toEqual([]);
          expect(hasNullTypeNode(tool?.inputSchema)).toBe(false);
        }

        // 2. Seed fixtures
        await adapter.executeWriteQuery(
          "CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT, metadata TEXT, tags TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO docs (id, doc, metadata, tags) VALUES
            (1, '{"title":"Intro","views":10,"nested":{"a":1}}', NULL, '["a","b"]'),
            (2, '', '{"version":1}', '[]')`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE wr_docs (id TEXT PRIMARY KEY, data TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO wr_docs (id, data) VALUES ('k1', '{"ok":true}')`,
        );
        await adapter.executeWriteQuery(
          `CREATE TABLE strict_docs (
            id INTEGER PRIMARY KEY,
            num_col INT,
            any_col ANY,
            gen_col TEXT GENERATED ALWAYS AS (json_object('g', id)) VIRTUAL
          ) STRICT`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO strict_docs (id, num_col, any_col) VALUES (1, 5, '{"v":1}')`,
        );
        await adapter.executeWriteQuery(
          `CREATE TABLE ver_docs (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER DEFAULT 1)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO ver_docs (id, doc, _version) VALUES (1, '{"status":"draft"}', 1)`,
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_docs AS SELECT id, doc FROM docs",
        );
        if (backend === "native") {
          await adapter.executeWriteQuery(
            "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO docs_fts (title, body) VALUES ('Hello', 'World')",
          );
        }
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
          `CREATE TABLE auxdb.aux_docs (id INTEGER PRIMARY KEY, doc TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO auxdb.aux_docs (id, doc) VALUES (1, '{"env":"aux"}')`,
        );

        // 3. sqlite_json_set & sqlite_json_remove happy paths + aliases + null preservation + root & missingParent
        const setSingle = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              tableName: "docs",
              col: "doc",
              jsonPath: "$.missingParent.child",
              newValue: 42,
              filter: { id: 1 },
            },
          }),
        );
        expect(setSingle).toMatchObject({ success: true, rowsAffected: 1 });

        const setNull = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.nullable",
              newValue: null,
              whereClause: null,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setNull).toMatchObject({ success: true, rowsAffected: 1 });

        const setSetsObj = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              sets: [
                { path: "$.f", value: false },
                { path: "$.z", value: 0 },
                { path: "$.e", value: "" },
              ],
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setSetsObj).toMatchObject({ success: true, rowsAffected: 1 });

        // NULL & empty string initialization
        const initNull = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$.init",
              value: true,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(initNull).toMatchObject({ success: true, rowsAffected: 1 });

        const initEmpty = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.emptyInit",
              value: "ok",
              conditions: [{ column: "id", operator: "=", value: 2 }],
            },
          }),
        );
        expect(initEmpty).toMatchObject({ success: true, rowsAffected: 1 });

        // Root '$' replace via remove then set
        const removeRoot = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$",
              whereClause: "id = 1",
            },
          }),
        );
        expect(removeRoot).toMatchObject({ success: true, rowsAffected: 1 });

        const verifyRootNull = await adapter.executeReadQuery(
          "SELECT metadata FROM docs WHERE id = 1",
        );
        expect(verifyRootNull.rows?.[0]?.["metadata"]).toBeNull();

        const setRoot = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$",
              value: { replaced: true },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setRoot).toMatchObject({ success: true, rowsAffected: 1 });

        // Array append ([#]) and multi-path remove via CSV string
        const appendArr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "tags",
              path: "$[#]",
              value: "c",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(appendArr).toMatchObject({ success: true, rowsAffected: 1 });

        const removeMulti = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              tableName: "docs",
              col: "doc",
              paths: "$.missingParent, $.nullable, $.f, $.z, $.e",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(removeMulti).toMatchObject({ success: true, rowsAffected: 1 });

        // Attached DB schema + table + alias
        const auxSet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              database: "auxdb",
              tbl: "aux_docs",
              field: "doc",
              path: "$.updated",
              value: 1,
              where: "id = 1",
            },
          }),
        );
        expect(auxSet).toMatchObject({ success: true, rowsAffected: 1 });

        // OCC version checks
        const missingOcc = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              value: "live",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(missingOcc).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        const okOccSet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              value: "live",
              expected_version: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(okOccSet).toMatchObject({ success: true, rowsAffected: 1 });

        const okOccRem = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              version: 2,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(okOccRem).toMatchObject({ success: true, rowsAffected: 1 });

        const staleOcc = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              expectedVersion: 2,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(staleOcc).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        // 4. Guards: WITHOUT ROWID, STRICT numeric, generated, view, virtual, shadow, invalid paths, unknown params
        const wrOk = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "wr_docs",
              column: "data",
              path: "$.extra",
              value: 2,
              conditions: [{ column: "id", operator: "=", value: "k1" }],
            },
          }),
        );
        expect(wrOk).toMatchObject({ success: true, rowsAffected: 1 });

        const wrRowidErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "wr_docs",
              column: "data",
              path: "$.extra",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
          }),
        );
        expect(wrRowidErr["success"]).toBe(false);
        expect(wrRowidErr["code"]).toBe("COLUMN_NOT_FOUND");

        for (const guardCase of [
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "strict_docs",
              column: "num_col",
              path: "$.a",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "strict_docs",
              column: "gen_col",
              path: "$.g",
              value: 2,
            },
            code: "VALIDATION_ERROR",
          },
          ...(backend === "native"
            ? [
                {
                  tool: "sqlite_json_set" as const,
                  args: {
                    table: "docs_fts",
                    column: "title",
                    path: "$.a",
                    value: 1,
                  },
                  code: "VALIDATION_ERROR",
                },
                {
                  tool: "sqlite_json_remove" as const,
                  args: {
                    table: "docs_fts",
                    column: "title",
                    path: "$.a",
                  },
                  code: "VALIDATION_ERROR",
                },
                {
                  tool: "sqlite_json_remove" as const,
                  args: {
                    table: "docs_fts_data",
                    column: "block",
                    path: "$.a",
                  },
                  code: "SHADOW_TABLE_PROTECTED",
                },
              ]
            : []),
          {
            tool: "sqlite_json_set" as const,
            args: { table: "v_docs", column: "doc", path: "$.a", value: 1 },
            code: "VIEW_MODIFICATION_FAILED",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "v_docs", column: "doc", path: "$.a" },
            code: "VIEW_MODIFICATION_FAILED",
          },
          {
            tool: "sqlite_json_set" as const,
            args: { table: "missing_tbl", column: "doc", path: "$.a", value: 1 },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "docs", column: "missing_col", path: "$.a" },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: { table: "docs", column: "doc", path: "$.", value: 1 },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "docs", column: "doc", path: "$.tags[#]" },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: { ["bad\x00key"]: 1 },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {},
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              bogusParam: true,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs",
              column: "doc",
              paths: [],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              whereClause: "1=1; DROP TABLE docs",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.doc",
              path: "$.a",
              value: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              column: "docs.doc",
              path: "$.a",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.doc",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              schema: "docs",
              table: "main",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.main",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "auxdb",
              column: "aux_docs",
              path: "doc",
              value: "$.a",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: '[{"path":"$.a","value":1}]',
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              sets: [{ path: "$.a" }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              expectedVersion: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              expectedVersion: 0,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.doc",
              path: "$.a",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              column: "docs.doc",
              path: "$.a",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.doc",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              schema: "docs",
              table: "main",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.main",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "auxdb",
              column: "aux_docs",
              path: "doc",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a, $.b",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs",
              column: "doc",
              paths: '["$.a"]',
            },
            code: "INVALID_JSON_PATH",
          },
        ]) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: guardCase.tool,
              arguments: guardCase.args,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe(guardCase.code);
        }

        // Direct MCP rejects Code Mode containers, $-map sets, string expectedVersion, dirty condition values, & bare WHERE without symbol leaks
        for (const badWireCall of [
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              sets: { "$.f": false },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              sets: '[{"path":"$.a","value":1}]',
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              sets: [{ path: "$.a", value: { constructor: 1 } }],
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: ["docs"],
              column: "doc",
              path: "$.a",
              value: 1,
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              path: ["$.a"],
              value: 1,
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              value: "live",
              expected_version: "1",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              conditions: [
                { column: "id", operator: "=", value: { constructor: 1 } },
              ],
            },
          },
          {
            name: "sqlite_json_set" as const,
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              whereClause: "WHERE",
            },
          },
          {
            name: "sqlite_json_remove" as const,
            arguments: {
              table: "docs",
              column: "doc",
              paths: "",
            },
          },
          {
            name: "sqlite_json_remove" as const,
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.a",
              whereClause: "WHERE",
            },
          },
        ]) {
          const res = parseToolResponse(await pair.client.callTool(badWireCall));
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // Direct handler parity checks for non-plain prototypes, cycles, dirty keys, & blank canonical overrides
        const directSetTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_set");
        const directRemoveTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_remove");
        if (directSetTool === undefined || directRemoveTool === undefined) {
          throw new Error("Expected json set/remove tool definitions");
        }
        const cyclicPayload: Record<string, unknown> = { a: 1 };
        cyclicPayload["self"] = cyclicPayload;
        const hiddenCtorPayload: Record<string, unknown> = { ok: 1 };
        Object.defineProperty(hiddenCtorPayload, "constructor", {
          value: 1,
          enumerable: false,
        });
        const hiddenProtoRemove: Record<string, unknown> = {
          table: "docs",
          column: "doc",
          path: "$.a",
        };
        Object.defineProperty(hiddenProtoRemove, "prototype", {
          value: 1,
          enumerable: false,
        });

        for (const badDirectHandlerCall of [
          () =>
            directSetTool.handler(null, {
              timestamp: new Date(),
              requestId: "null-set",
              scopes: ["write"],
            }),
          () =>
            directSetTool.handler(
              { table: "docs", column: "doc", path: "$.a", value: new Date() },
              {
                timestamp: new Date(),
                requestId: "date-set",
                scopes: ["write"],
              },
            ),
          () =>
            directSetTool.handler(
              {
                table: "docs",
                column: "doc",
                path: "$.a",
                value: new URL("https://example.com"),
              },
              {
                timestamp: new Date(),
                requestId: "url-set",
                scopes: ["write"],
              },
            ),
          () =>
            directSetTool.handler(
              {
                table: "docs",
                column: "doc",
                sets: [{ path: "$.a", value: new WeakSet() }],
              },
              {
                timestamp: new Date(),
                requestId: "weakset-set",
                scopes: ["write"],
              },
            ),
          () =>
            directSetTool.handler(
              {
                table: "docs",
                column: "doc",
                path: "$.a",
                value: cyclicPayload,
              },
              {
                timestamp: new Date(),
                requestId: "cycle-set",
                scopes: ["write"],
              },
            ),
          () =>
            directSetTool.handler(
              {
                table: "docs",
                column: "doc",
                path: "$.a",
                value: hiddenCtorPayload,
              },
              {
                timestamp: new Date(),
                requestId: "hidden-ctor-set",
                scopes: ["write"],
              },
            ),
          () =>
            directSetTool.handler(
              {
                table: "docs",
                column: "doc",
                path: "   ",
                jsonPath: "$.a",
                value: 1,
              },
              {
                timestamp: new Date(),
                requestId: "blank-path-set",
                scopes: ["write"],
              },
            ),
          () =>
            directRemoveTool.handler(hiddenProtoRemove, {
              timestamp: new Date(),
              requestId: "hidden-proto-rem",
              scopes: ["write"],
            }),
          () =>
            directRemoveTool.handler(
              {
                table: "docs",
                column: "doc",
                paths: [""],
              },
              {
                timestamp: new Date(),
                requestId: "blank-paths-rem",
                scopes: ["write"],
              },
            ),
        ]) {
          const handlerRes = (await badDirectHandlerCall()) as Record<
            string,
            unknown
          >;
          expect(handlerRes["success"]).toBe(false);
          expect(String(handlerRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // 5. Code Mode parity (positional, dotted, swapped schema, attached DB, containers, & payload preservation)
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmSet = (await api.json.set(
          "docs",
          "doc",
          "$.meta",
          { value: 42, path: "/usr/local" },
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmMapSet = (await api.json.set({
          table: "docs",
          column: "doc",
          sets: { "$.cm_map": true },
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmMapSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmSetContainer = (await api.json.set({
          table: "docs",
          column: "doc",
          sets: new Set([{ path: "$.cm_set", value: "ok" }]),
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmSetContainer).toMatchObject({ success: true, rowsAffected: 1 });

        const cmMapContainer = (await api.json.set({
          table: "docs",
          column: "doc",
          sets: new Map([["$.cm_kv", 123]]),
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmMapContainer).toMatchObject({ success: true, rowsAffected: 1 });

        const cmOccSet = (await api.json.set({
          table: "ver_docs",
          column: "doc",
          path: "$.cm_ver",
          value: "str-ok",
          expected_version: "3",
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmOccSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmOccBigIntSet = (await api.json.set({
          table: "ver_docs",
          column: "doc",
          path: "$.cm_ver2",
          value: "bigint-ok",
          version: 4n,
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmOccBigIntSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmDotSet = (await api.json.set({
          table: "docs.doc",
          path: "$.cm_dot",
          value: 7,
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmDotSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmSwappedSet = (await api.json.set(
          "docs",
          "main",
          "doc",
          "$.cm_swap",
          8,
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSwappedSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmAuxSet = (await api.json.set(
          "auxdb",
          "aux_docs",
          "doc",
          "$.cm_aux",
          9,
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmAuxSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmDel = (await api.json.delete(
          "docs",
          "doc",
          ["$.meta"],
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmDel).toMatchObject({ success: true, rowsAffected: 1 });

        const cmJsonStrRem = (await api.json.remove({
          table: "docs",
          column: "doc",
          paths: '["$.cm_map", "$.cm_set", "$.cm_kv"]',
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmJsonStrRem).toMatchObject({ success: true, rowsAffected: 1 });

        const cmSwappedRem = (await api.json.remove(
          "docs",
          "main",
          "doc",
          "$.cm_dot, $.cm_swap",
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSwappedRem).toMatchObject({ success: true, rowsAffected: 1 });

        const cmAuxRem = (await api.json.remove(
          "auxdb",
          "aux_docs",
          "doc",
          "$.cm_aux",
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmAuxRem).toMatchObject({ success: true, rowsAffected: 1 });
      } finally {
        await pair.close();
        await cleanup();
      }
    });

    it("does not leak received symbol from Registration or PostPreprocess schemas on direct safeParse", () => {
      const sentinelExpectations = [
        JsonSetPostPreprocessSchema.safeParse({
          table: "t",
          column: "c",
          path: "$.a",
          value: 1,
          expectedVersion: {},
        }),
        JsonSetPostPreprocessSchema.safeParse({
          table: "t",
          column: "c",
          path: "$.a",
          value: 1,
          expectedVersion: true,
        }),
        JsonRemovePostPreprocessSchema.safeParse({
          table: "t",
          column: "c",
          paths: new Date(),
        }),
        JsonArrayAppendPostPreprocessSchema.safeParse({
          table: "t",
          column: "c",
          path: "$.a",
          value: 1,
          expectedVersion: {},
        }),
      ];
      for (const res of sentinelExpectations) {
        expect(res.success).toBe(false);
        if (!res.success) {
          const msg = res.error.issues.map((i) => i.message).join("; ");
          expect(msg.toLowerCase()).not.toContain("received symbol");
        }
      }

      const sym = Symbol("s");
      for (const [schema, symPayload] of [
        [JsonSetSchema, { table: sym }],
        [JsonSetSchema, { schema: sym }],
        [JsonSetSchema, { column: sym }],
        [JsonSetSchema, { path: sym }],
        [JsonSetSchema, { sets: sym }],
        [JsonSetSchema, { sets: [sym] }],
        [JsonSetSchema, { sets: [{ path: sym, value: 1 }] }],
        [JsonSetSchema, { conditions: sym }],
        [JsonSetSchema, { conditions: [sym] }],
        [JsonSetSchema, { whereClause: sym }],
        [JsonSetSchema, { expectedVersion: sym }],
        [JsonRemoveSchema, { table: sym }],
        [JsonRemoveSchema, { schema: sym }],
        [JsonRemoveSchema, { column: sym }],
        [JsonRemoveSchema, { path: sym }],
        [JsonRemoveSchema, { paths: sym }],
        [JsonRemoveSchema, { paths: [sym] }],
        [JsonRemoveSchema, { conditions: sym }],
        [JsonRemoveSchema, { conditions: [sym] }],
        [JsonRemoveSchema, { whereClause: sym }],
        [JsonRemoveSchema, { expectedVersion: sym }],
        [JsonSetDirectPostPreprocessSchema, { table: sym, column: "c", path: "$.a", value: 1 }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", schema: sym, column: "c", path: "$.a", value: 1 }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: sym, path: "$.a", value: 1 }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", path: sym, value: 1 }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", sets: sym }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", sets: [sym] }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", sets: [{ path: sym, value: 1 }] }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, conditions: sym }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, conditions: [sym] }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, whereClause: sym }],
        [JsonSetDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, expectedVersion: sym }],
        [JsonSetPostPreprocessSchema, { table: sym, column: "c", path: "$.a", value: 1 }],
        [JsonSetPostPreprocessSchema, { table: "t", schema: sym, column: "c", path: "$.a", value: 1 }],
        [JsonSetPostPreprocessSchema, { table: "t", column: sym, path: "$.a", value: 1 }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", path: sym, value: 1 }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", sets: sym }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", sets: [sym] }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", sets: [{ path: sym, value: 1 }] }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, conditions: sym }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, conditions: [sym] }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, whereClause: sym }],
        [JsonSetPostPreprocessSchema, { table: "t", column: "c", path: "$.a", value: 1, expectedVersion: sym }],
        [JsonRemoveDirectPostPreprocessSchema, { table: sym, column: "c", path: "$.a" }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", schema: sym, column: "c", path: "$.a" }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: sym, path: "$.a" }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", path: sym }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", paths: sym }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", paths: [sym] }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", conditions: sym }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", conditions: [sym] }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", whereClause: sym }],
        [JsonRemoveDirectPostPreprocessSchema, { table: "t", column: "c", path: "$.a", expectedVersion: sym }],
        [JsonRemovePostPreprocessSchema, { table: sym, column: "c", path: "$.a" }],
        [JsonRemovePostPreprocessSchema, { table: "t", schema: sym, column: "c", path: "$.a" }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: sym, path: "$.a" }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", path: sym }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", paths: sym }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", paths: [sym] }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", path: "$.a", conditions: sym }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", path: "$.a", conditions: [sym] }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", path: "$.a", whereClause: sym }],
        [JsonRemovePostPreprocessSchema, { table: "t", column: "c", path: "$.a", expectedVersion: sym }],
      ] as const) {
        const symRes = schema.safeParse(symPayload);
        expect(symRes.success).toBe(false);
        if (!symRes.success) {
          expect(
            symRes.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    });
  },
);
