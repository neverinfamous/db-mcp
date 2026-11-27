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
  JsonStorageInfoCodeModeValidationSchema,
  JsonStorageInfoDirectPostPreprocessSchema,
  JsonStorageInfoPostPreprocessSchema,
  JsonStorageInfoSchema,
  JsonStorageInfoValidationSchema,
  JsonbConvertCodeModeValidationSchema,
  JsonbConvertDirectPostPreprocessSchema,
  JsonbConvertPostPreprocessSchema,
  JsonbConvertSchema,
  JsonbConvertValidationSchema,
  preprocessJsonStorageInfoDirectInput,
  preprocessJsonStorageInfoInput,
  preprocessJsonbConvertDirectInput,
  preprocessJsonbConvertInput,
  unwrapCleanJsonTupleOrMap,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { unwrapJsonTupleOrMapParams } from "../../../../../src/adapters/sqlite/tools/json-operations/helpers.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import type { RequestContext } from "../../../../../src/types/index.js";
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
    expect(
      JsonbConvertDirectPostPreprocessSchema.safeParse({
        table: "docs",
        column: "doc",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
    for (const badReg of [
      { table: "docs", column: "doc", expectedVersion: true },
      { table: "docs", column: "doc", expectedVersion: "2" },
      { table: "docs", column: "doc", conditions: new Date() },
      { table: "docs", column: "doc", where: new Date() },
      { table: ["docs"], column: "doc" },
    ]) {
      const regRes = JsonbConvertSchema.safeParse(badReg);
      expect(regRes.success, JSON.stringify(badReg)).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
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
    expect(
      JsonStorageInfoDirectPostPreprocessSchema.safeParse({
        table: "docs",
        column: "doc",
        unknownFlag: true,
      }).success,
    ).toBe(false);
    for (const badReg of [
      { table: "docs", column: "doc", sampleSize: true },
      { table: "docs", column: "doc", sampleSize: "25" },
      { table: "docs", column: "doc", conditions: new Date() },
      { table: "docs", column: "doc", where: new Date() },
      { table: ["docs"], column: "doc" },
    ]) {
      const regRes = JsonStorageInfoSchema.safeParse(badReg);
      expect(regRes.success, JSON.stringify(badReg)).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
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

    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "doc" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "docs", column: "doc" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "docs", column: "doc" },
      "prototype",
      { value: 1, enumerable: false },
    );
    const cyclicTop: Record<string, unknown> = { table: "docs", column: "doc" };
    cyclicTop["self"] = cyclicTop;
    const cyclicCondVal: Record<string, unknown> = { a: 1 };
    cyclicCondVal["self"] = cyclicCondVal;

    for (const bad of [
      null,
      undefined,
      "docs",
      42,
      [],
      [new Date()],
      new Date(),
      new CustomBox(),
      Object.assign(Object.create({ inherited: 1 }), {
        table: "docs",
        column: "doc",
      }),
      new Set(["docs", "doc"]),
      dirtyArray,
      dirtyMap,
      { table: dirtySet, column: "doc" },
      { table: new Map([[{}, "val"]]), column: "doc" },
      symObj,
      protoPayload,
      nestedProtoCond,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { table: "docs", column: "doc", constructor: 1 },
      { table: "docs", column: "doc", prototype: 1 },
      cyclicTop,
      {
        table: "docs",
        column: "doc",
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "docs",
        column: "doc",
        conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }],
      },
      {
        table: "docs",
        column: "doc",
        conditions: [{ column: "id", operator: "=", value: cyclicCondVal }],
      },
      {
        table: "docs",
        column: "doc",
        where: { id: cyclicCondVal },
      },
      { table: "docs", column: "doc", conditions: new Array(2) },
      { table: "docs", column: "doc", conditions: '{"__proto__":{"bad":1}}' },
      {
        table: "docs",
        column: "doc",
        conditions: [{ column: "id", operator: "=", value: new Date("invalid") }],
      },
      {
        table: "docs",
        column: "doc",
        conditions: [{ column: "id", operator: "=", value: new Int32Array([1]) }],
      },
    ]) {
      expect(preprocessJsonbConvertDirectInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(preprocessJsonStorageInfoDirectInput(bad)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(preprocessJsonbConvertInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(preprocessJsonStorageInfoInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      for (const res of [
        JsonbConvertValidationSchema.safeParse(bad),
        JsonStorageInfoValidationSchema.safeParse(bad),
        JsonbConvertCodeModeValidationSchema.safeParse(bad),
        JsonStorageInfoCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(res.success, `Expected failure for ${String(bad)}`).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  it("handles tuples, Maps, single-element containers, schema+table, null aliases, polymorphism, and strict direct vs Code Mode gating idempotently", () => {
    // Direct MCP (isCodeMode = false, default) rejects tuples, Maps, [schema, table], and Map/Set conditions;
    // preserves literal schema/table without swapping main/temp.
    expect(preprocessJsonbConvertInput(["docs", "doc"])).toBe(
      INVALID_JSON_CORE_INPUT,
    );
    expect(preprocessJsonStorageInfoInput(["docs", "doc"])).toBe(
      INVALID_JSON_CORE_INPUT,
    );
    expect(
      preprocessJsonStorageInfoInput(
        new Map<string, unknown>([
          ["table", "docs"],
          ["column", "doc"],
        ]),
      ),
    ).toBe(INVALID_JSON_CORE_INPUT);
    expect(
      preprocessJsonbConvertInput({
        table: ["aux", "docs"],
        column: "doc",
      }),
    ).toBe(INVALID_JSON_CORE_INPUT);
    expect(
      preprocessJsonbConvertInput({
        table: "docs",
        column: "doc",
        conditions: new Map<string, unknown>([["id", 1]]),
      }),
    ).toBe(INVALID_JSON_CORE_INPUT);
    expect(
      preprocessJsonStorageInfoInput({
        schema: "docs",
        table: "main",
        column: "doc",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
    });

    // Code Mode (isCodeMode = true) unwraps tuples, Maps, Set, [schema, table], and swapped main/temp
    const unwrappedTuple = unwrapCleanJsonTupleOrMap(
      [["docs", "main"], new Set(["doc"]), new Map<string, unknown>([["id", 1]]), "3"],
      "jsonbConvert",
      unwrapJsonTupleOrMapParams,
    );
    const tupleConvert = preprocessJsonbConvertInput(unwrappedTuple, true);
    const parsedTupleConvert = JsonbConvertPostPreprocessSchema.parse(tupleConvert);
    expect(parsedTupleConvert).toEqual({
      table: "main.docs",
      column: "doc",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 3,
    });

    // Idempotent second pass in Code Mode
    expect(
      JsonbConvertPostPreprocessSchema.parse(
        preprocessJsonbConvertInput(tupleConvert, true),
      ),
    ).toEqual(parsedTupleConvert);

    // Null canonical precedence + snake_case aliases + where object polymorphism (Direct MCP vs Code Mode)
    const directAliasedStorage = JsonStorageInfoValidationSchema.parse({
      table: null,
      collection_name: "docs",
      column: null,
      json_column: "doc",
      sampleSize: null,
      max_rows: 25,
      where: { status: "active" },
    });
    expect(directAliasedStorage).toEqual({
      table: "docs",
      column: "doc",
      sampleSize: 25,
      conditions: [{ column: "status", operator: "=", value: "active" }],
    });

    // Code Mode relaxed coercions ("25", 25n, '["docs"]', "3", 3n) gated on Code Mode
    expect(
      JsonStorageInfoValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sampleSize: "25",
      }).success,
    ).toBe(false);
    expect(
      JsonStorageInfoValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sampleSize: 25n,
      }).success,
    ).toBe(false);
    expect(
      JsonbConvertValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        expectedVersion: "2",
      }).success,
    ).toBe(false);
    expect(
      JsonbConvertValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        expectedVersion: 2n,
      }).success,
    ).toBe(false);

    const cmAliasedStorage = JsonStorageInfoCodeModeValidationSchema.parse({
      table: null,
      collection_name: '["docs"]',
      column: null,
      json_column: "doc",
      sampleSize: null,
      max_rows: "25",
      where: { status: "active" },
    });
    expect(cmAliasedStorage).toEqual({
      table: "docs",
      column: "doc",
      sampleSize: 25,
      conditions: [{ column: "status", operator: "=", value: "active" }],
    });
    expect(
      JsonbConvertCodeModeValidationSchema.parse({
        tableName: ["docs"],
        database: new Set(["main"]),
        col: "doc",
        expected_version: 2n,
      }),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      expectedVersion: 2,
    });

    // Blank canonical overrides must fail rather than falling back to aliases
    for (const blankOverride of [
      { table: "   ", tableName: "docs", column: "doc" },
      { table: "docs", schema: "   ", db: "main", column: "doc" },
      { table: "docs", column: "   ", col: "doc" },
      { table: "docs", column: "doc", conditions: [], filter: { id: 1 } },
      { table: "docs", column: "doc", whereClause: "   ", where: "id = 1" },
    ]) {
      expect(JsonbConvertValidationSchema.safeParse(blankOverride).success).toBe(
        false,
      );
      expect(JsonStorageInfoValidationSchema.safeParse(blankOverride).success).toBe(
        false,
      );
    }
    expect(
      JsonbConvertValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        expectedVersion: "",
        version: 2,
      }).success,
    ).toBe(false);
    expect(
      JsonStorageInfoValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sampleSize: "",
        max_rows: 10,
      }).success,
    ).toBe(false);

    // Leading WHERE SQL normalization and bare WHERE rejection
    expect(
      JsonbConvertValidationSchema.parse({
        table: "docs",
        column: "doc",
        whereClause: "WHERE id > 1",
      }).whereClause,
    ).toBe("id > 1");
    expect(
      JsonStorageInfoValidationSchema.parse({
        table: "docs",
        column: "doc",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    for (const bareWhere of [
      { table: "docs", column: "doc", whereClause: "WHERE" },
      { table: "docs", column: "doc", conditions: "WHERE" },
      { table: "docs", column: "doc", conditions: "WHERE", whereClause: "id > 0" },
    ]) {
      expect(JsonbConvertValidationSchema.safeParse(bareWhere).success).toBe(
        false,
      );
      expect(JsonStorageInfoValidationSchema.safeParse(bareWhere).success).toBe(
        false,
      );
      expect(
        JsonbConvertCodeModeValidationSchema.safeParse(bareWhere).success,
      ).toBe(false);
      expect(
        JsonStorageInfoCodeModeValidationSchema.safeParse(bareWhere).success,
      ).toBe(false);
    }

    // Clean Map with condition SQL string polymorphism (Code Mode)
    const mapStoragePre = preprocessJsonStorageInfoInput(
      new Map<string, unknown>([
        ["database", "main"],
        ["tbl", "docs"],
        ["col", "doc"],
        ["conditions", "id > 0"],
      ]),
      true,
    );
    const mapStorage = JsonStorageInfoPostPreprocessSchema.parse(mapStoragePre);
    expect(mapStorage).toEqual({
      table: "main.docs",
      column: "doc",
      sampleSize: 100,
      whereClause: "id > 0",
    });

    expect(
      preprocessJsonStorageInfoInput(
        { schema: "docs", table: "main", column: "doc" },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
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
      INVALID_JSON_CORE_INPUT,
    ]) {
      const onceConv = preprocessJsonbConvertInput(sample);
      expect(preprocessJsonbConvertInput(onceConv)).toEqual(onceConv);
      const onceInfo = preprocessJsonStorageInfoInput(sample);
      expect(preprocessJsonStorageInfoInput(onceInfo)).toEqual(onceInfo);
    }

    for (const cmSample of [
      { table: ["main", "docs"], column: "doc" },
      new Map<string, unknown>([
        ["collection", "docs"],
        ["dataColumn", "doc"],
      ]),
    ]) {
      expect(preprocessJsonbConvertInput(cmSample)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(preprocessJsonStorageInfoInput(cmSample)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      const cmConvOnce = preprocessJsonbConvertInput(cmSample, true);
      expect(preprocessJsonbConvertInput(cmConvOnce, true)).toEqual(cmConvOnce);
      const cmInfoOnce = preprocessJsonStorageInfoInput(cmSample, true);
      expect(preprocessJsonStorageInfoInput(cmInfoOnce, true)).toEqual(
        cmInfoOnce,
      );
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
        await adapter.executeWriteQuery(
          "CREATE TABLE strict_docs (id INTEGER PRIMARY KEY, text_doc TEXT, any_doc ANY, blob_doc BLOB, gen_col TEXT GENERATED ALWAYS AS (json_extract(any_doc, '$.k')) VIRTUAL) STRICT",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO strict_docs (id, text_doc, any_doc, blob_doc) VALUES (1, '{"s":1}', '{"k":"v","a":1}', CAST('{"b":2}' AS BLOB))`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE mixed_docs (id INTEGER PRIMARY KEY, doc ANY)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO mixed_docs (id, doc) VALUES (1, 123), (2, '{"ok":1}'), (3, NULL), (4, 'not-json')`,
        );
        if (backend === "native") {
          await adapter.executeWriteQuery(
            "CREATE VIRTUAL TABLE fts_docs USING fts5(body)",
          );
          await adapter.executeWriteQuery(
            `INSERT INTO fts_docs (body) VALUES ('{"a":1}')`,
          );
        }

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

        const strictTextInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { table: "strict_docs", column: "text_doc" },
          }),
        );
        expect(strictTextInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 0, null: 0, unknown: 0, invalid: 0 },
          sampleSize: 1,
        });
        expect(String(strictTextInfo["recommendation"])).toContain("STRICT");

        const mixedTypesInfo = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_storage_info",
            arguments: { table: "mixed_docs", column: "doc" },
          }),
        );
        expect(mixedTypesInfo).toMatchObject({
          success: true,
          formats: { text: 1, jsonb: 0, null: 1, unknown: 1, invalid: 1 },
          sampleSize: 4,
        });
        expect(String(mixedTypesInfo["recommendation"])).toContain("malformed JSON");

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

        const strictAnyConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: { table: "strict_docs", column: "any_doc" },
          }),
        );
        expect(strictAnyConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const strictBlobConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: { table: "strict_docs", column: "blob_doc" },
          }),
        );
        expect(strictBlobConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });

        const malformedHintConvert = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_jsonb_convert",
            arguments: { table: "mixed_docs", column: "doc" },
          }),
        );
        expect(malformedHintConvert).toMatchObject({
          success: true,
          rowsAffected: 1,
        });
        expect(String(malformedHintConvert["hint"])).toContain("Skipped 1 rows");

        // 5. Code Mode parity checks (including heuristics gated behind isCodeMode: true)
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

        const cmDottedColStorage = (await jsonApi["storageInfo"]?.({
          schema: "main",
          column: "docs.doc",
          sample: 1,
        })) as Record<string, unknown>;
        expect(cmDottedColStorage).toMatchObject({
          success: true,
          sampleSize: 1,
        });

        const cmSwappedStorage = (await jsonApi["storageInfo"]?.(
          "docs",
          "main",
          "doc",
          2,
        )) as Record<string, unknown>;
        expect(cmSwappedStorage).toMatchObject({
          success: true,
          sampleSize: 2,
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

        const cmToJsonb = (await jsonApi["toJsonb"]?.(
          "auxdb",
          "aux_docs",
          "doc",
        )) as Record<string, unknown>;
        expect(cmToJsonb).toMatchObject({
          success: true,
          rowsAffected: 0,
        });

        // 6. Strict unknown-key rejection, Direct MCP gating, & structured errors over MCP wire
        for (const toolName of [
          "sqlite_json_storage_info",
          "sqlite_jsonb_convert",
        ] as const) {
          const strictReject = await pair.client.callTool({
            name: toolName,
            arguments: { table: "docs", column: "doc", extraUnknown: true },
          });
          expect(strictReject.isError).toBe(true);
        }

        for (const [badStorageArgs, expectedCode] of [
          [{}, "VALIDATION_ERROR"],
          [{ table: "   ", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", schema: "", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", schema: "   ", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", sampleSize: 0 }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", sampleSize: 10001 }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", sampleSize: "2" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", sampleSize: true }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", conditions: [] }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", whereClause: "   " }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", whereClause: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", conditions: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "missing_tbl", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "docs", column: "missing_col" }, "COLUMN_NOT_FOUND"],
          [
            {
              table: "no_rowid_docs",
              column: "data",
              conditions: { rowid: 1 },
            },
            "COLUMN_NOT_FOUND",
          ],
          [{ table: "docs", column: "doc", whereClause: "bad == sql )" }, "UNSAFE_WHERE_CLAUSE"],
          [{ table: "docs", column: "doc", whereClause: "1=1; DROP TABLE docs" }, "UNSAFE_WHERE_CLAUSE"],
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          [{ table: "docs.doc" }, "VALIDATION_ERROR"],
          [{ column: "docs.doc" }, "VALIDATION_ERROR"],
          [{ schema: "main", column: "docs.doc", sample: 1 }, "VALIDATION_ERROR"],
          [{ table: "docs.doc", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "docs.doc", column: "2" }, "TABLE_NOT_FOUND"],
          [{ schema: "docs", table: "main", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "docs.main", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "auxdb", column: "aux_docs", sampleSize: "doc" }, "VALIDATION_ERROR"],
          [{ table: ["auxdb", "aux_docs"], column: "doc" }, "VALIDATION_ERROR"],
        ] as const) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_json_storage_info",
              arguments: { ...badStorageArgs },
            }),
          );
          expect(res["success"], JSON.stringify(badStorageArgs)).toBe(false);
          expect(res["code"], JSON.stringify(badStorageArgs)).toBe(expectedCode);
        }

        for (const [badConvertArgs, expectedCode] of [
          [{}, "VALIDATION_ERROR"],
          [{ table: "   ", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", schema: "", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", schema: "   ", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", expectedVersion: 0 }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", expectedVersion: "1" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", expectedVersion: true }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", conditions: [] }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", whereClause: "   " }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", whereClause: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", conditions: "WHERE" }, "VALIDATION_ERROR"],
          [{ table: "missing_tbl", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "docs", column: "missing_col" }, "COLUMN_NOT_FOUND"],
          [{ table: "v_docs", column: "doc" }, "VALIDATION_ERROR"],
          [{ table: "sqlite_master", column: "sql" }, "VALIDATION_ERROR"],
          [{ table: "versioned_docs", column: "_version" }, "VALIDATION_ERROR"],
          [{ table: "versioned_docs", column: "doc" }, "CONFLICT_ERROR"],
          [{ table: "strict_docs", column: "text_doc" }, "VALIDATION_ERROR"],
          [{ table: "strict_docs", column: "gen_col" }, "VALIDATION_ERROR"],
          ...(backend === "native"
            ? ([
                [{ table: "fts_docs", column: "body" }, "VALIDATION_ERROR"],
                [{ table: "fts_docs_data", column: "block" }, "SHADOW_TABLE_PROTECTED"],
              ] as const)
            : []),
          [
            {
              table: "no_rowid_docs",
              column: "data",
              conditions: { rowid: 1 },
            },
            "COLUMN_NOT_FOUND",
          ],
          [{ table: "docs", column: "doc", expectedVersion: 1 }, "VALIDATION_ERROR"],
          [{ table: "docs", column: "doc", whereClause: "bad == sql )" }, "UNSAFE_WHERE_CLAUSE"],
          [{ table: "docs", column: "doc", whereClause: "1=1; DROP TABLE docs" }, "UNSAFE_WHERE_CLAUSE"],
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          [{ table: "docs.doc" }, "VALIDATION_ERROR"],
          [{ column: "docs.doc" }, "VALIDATION_ERROR"],
          [{ table: "docs.doc", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ schema: "docs", table: "main", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "docs.main", column: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: "auxdb", column: "aux_docs", whereClause: "doc" }, "TABLE_NOT_FOUND"],
          [{ table: ["auxdb", "aux_docs"], column: "doc" }, "VALIDATION_ERROR"],
        ] as const) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: "sqlite_jsonb_convert",
              arguments: { ...badConvertArgs },
            }),
          );
          expect(res["success"], JSON.stringify(badConvertArgs)).toBe(false);
          expect(res["code"], JSON.stringify(badConvertArgs)).toBe(expectedCode);
        }

        // 7. Direct handler vs isCodeMode: true gating for tuples, Maps, and swaps
        const tools = adapter.getToolDefinitions();
        const storageTool = tools.find(
          (t) => t.name === "sqlite_json_storage_info",
        );
        const convertTool = tools.find(
          (t) => t.name === "sqlite_jsonb_convert",
        );
        expect(storageTool).toBeDefined();
        expect(convertTool).toBeDefined();
        const directCtx: RequestContext = {
          timestamp: new Date(),
          requestId: `p11-direct-${backend}`,
        };
        const cmCtx: RequestContext = { ...directCtx, isCodeMode: true };

        if (storageTool && convertTool) {
          for (const directOnlyFail of [
            ["docs", "doc"],
            new Map<string, unknown>([
              ["table", "docs"],
              ["column", "doc"],
            ]),
            {
              table: "docs",
              column: "doc",
              conditions: new Map([["id", 1]]),
            },
            { schema: "docs", table: "main", column: "doc" },
            { table: "auxdb", column: "aux_docs", sampleSize: "doc" },
            { table: "docs", column: "doc", sampleSize: "2" },
            { table: ["docs"], column: new Set(["doc"]), sampleSize: 2n },
          ]) {
            expect(
              await storageTool.handler(directOnlyFail, directCtx),
            ).toMatchObject({ success: false });
            expect(await storageTool.handler(directOnlyFail, cmCtx)).toMatchObject({
              success: true,
            });
          }

          for (const directConvertFail of [
            ["docs", "doc", { id: 2 }],
            new Map<string, unknown>([
              ["table", "docs"],
              ["column", "doc"],
              ["conditions", { id: 2 }],
            ]),
            {
              table: "docs",
              column: "doc",
              conditions: new Map([["id", 2]]),
            },
            { schema: "docs", table: "main", column: "doc", whereClause: "id = 2" },
            { table: "auxdb", column: "aux_docs", whereClause: "doc" },
            {
              table: ["versioned_docs"],
              column: new Set(["doc"]),
              conditions: { id: 2 },
              expectedVersion: "2",
            },
          ]) {
            expect(
              await convertTool.handler(directConvertFail, directCtx),
            ).toMatchObject({ success: false });
            expect(
              await convertTool.handler(directConvertFail, cmCtx),
            ).toMatchObject({ success: true });
          }
        }
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
