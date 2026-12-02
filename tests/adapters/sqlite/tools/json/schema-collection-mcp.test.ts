/**
 * Dual-Schema Registration, Preprocessor Guards, MCP InMemoryTransport,
 * and Code Mode Parity Tests for `sqlite_json_analyze_schema` and
 * `sqlite_create_json_collection`.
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
  ANALYZE_SCHEMA_ALIAS_GROUPS,
  AnalyzeJsonSchemaCodeModeValidationSchema,
  AnalyzeJsonSchemaDirectPostPreprocessSchema,
  AnalyzeJsonSchemaPostPreprocessSchema,
  AnalyzeJsonSchemaSchema,
  AnalyzeJsonSchemaValidationSchema,
  CREATE_COLLECTION_ALIAS_GROUPS,
  CreateJsonCollectionCodeModeValidationSchema,
  CreateJsonCollectionDirectPostPreprocessSchema,
  CreateJsonCollectionPostPreprocessSchema,
  CreateJsonCollectionSchema,
  CreateJsonCollectionValidationSchema,
  INVALID_JSON_CORE_INPUT,
  coerceAnalyzeSampleSize,
  coerceCreateCollectionBoolean,
  coerceCreateCollectionIndexes,
  preprocessAnalyzeJsonSchemaDirectInput,
  preprocessAnalyzeJsonSchemaInput,
  preprocessCreateJsonCollectionDirectInput,
  preprocessCreateJsonCollectionInput,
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
      if (isRecord(part) && part["type"] === "text" && typeof part["text"] === "string") {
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
      path.join(os.tmpdir(), "db-mcp-schema-coll-native-"),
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
    name: "db-mcp-schema-coll-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "schema-coll-test-client",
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

describe("Dual-Schema Registration Contracts (AnalyzeJsonSchema & CreateJsonCollection)", () => {
  it("exports pure top-level strict ZodObjects with zero defaults, zero null types, and full descriptions", () => {
    expect(AnalyzeJsonSchemaSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateJsonCollectionSchema).toBeInstanceOf(z.ZodObject);

    const analyzeJson = z.toJSONSchema(AnalyzeJsonSchemaSchema);
    expect(analyzeJson["type"]).toBe("object");
    expect(analyzeJson["additionalProperties"]).toBe(false);
    expect(analyzeJson["required"]).toBeUndefined();
    assertNoDefaultsOrNullTypes(analyzeJson, "AnalyzeJsonSchemaSchema");
    assertAllPropertiesDescribed(analyzeJson["properties"], "AnalyzeJsonSchema");

    const createJson = z.toJSONSchema(CreateJsonCollectionSchema);
    expect(createJson["type"]).toBe("object");
    expect(createJson["additionalProperties"]).toBe(false);
    expect(createJson["required"]).toBeUndefined();
    assertNoDefaultsOrNullTypes(createJson, "CreateJsonCollectionSchema");
    assertAllPropertiesDescribed(createJson["properties"], "CreateJsonCollection");

    if (isRecord(analyzeJson["properties"]) && isRecord(analyzeJson["properties"]["sampleSize"])) {
      expect(analyzeJson["properties"]["sampleSize"]["type"]).toBe("integer");
    }
    if (isRecord(createJson["properties"])) {
      const tsProp = createJson["properties"]["timestamps"];
      const idxProp = createJson["properties"]["indexes"];
      expect(isRecord(tsProp) ? tsProp["type"] : undefined).toBe("boolean");
      expect(isRecord(idxProp) ? idxProp["type"] : undefined).toBe("array");
    }
  });

  it("accepts all documented aliases and empty objects at registration while rejecting unknown keys", () => {
    expect(AnalyzeJsonSchemaSchema.safeParse({}).success).toBe(true);
    expect(CreateJsonCollectionSchema.safeParse({}).success).toBe(true);

    for (const group of ANALYZE_SCHEMA_ALIAS_GROUPS) {
      for (const alias of group.aliases) {
        const sampleVal = group.canonical === "sampleSize" ? 10 : "val";
        expect(
          AnalyzeJsonSchemaSchema.safeParse({ [alias]: sampleVal }).success,
          `Analyze alias ${alias} must pass registration`,
        ).toBe(true);
      }
    }

    for (const group of CREATE_COLLECTION_ALIAS_GROUPS) {
      for (const alias of group.aliases) {
        const sampleVal =
          group.canonical === "timestamps"
            ? false
            : group.canonical === "indexes"
              ? [{ path: "$.a" }]
              : "val";
        expect(
          CreateJsonCollectionSchema.safeParse({ [alias]: sampleVal }).success,
          `CreateCollection alias ${alias} must pass registration`,
        ).toBe(true);
      }
    }

    expect(
      AnalyzeJsonSchemaSchema.safeParse({ table: "t", column: "c", extraBad: 1 })
        .success,
    ).toBe(false);
    expect(
      CreateJsonCollectionSchema.safeParse({ tableName: "t", extraBad: 1 })
        .success,
    ).toBe(false);
  });
});

describe("Preprocessors & Coercers: Idempotency, Precedence, and Dirty-Container Guards", () => {
  it("keeps preprocessors idempotent and honors canonical precedence over aliases", () => {
    const analyzeSamples: unknown[] = [
      { tableName: "docs", column_name: "doc", limit: "25", db: "temp" },
      { table: ["temp", "docs"], field: '["doc"]', max_results: 50n },
      { table: new Map<unknown, unknown>([["collection", "docs"], ["col", "doc"]]) },
      { table: ["docs", "doc", 12] },
    ];
    for (const sample of analyzeSamples) {
      const once = preprocessAnalyzeJsonSchemaInput(sample, true);
      const twice = preprocessAnalyzeJsonSchemaInput(once, true);
      expect(twice).toEqual(once);
    }

    // Direct MCP preprocessing (isCodeMode = false) rejects positional tuples/Maps and preserves literal schema/table
    expect(
      AnalyzeJsonSchemaValidationSchema.safeParse({
        table: ["temp", "docs"],
        column: "doc",
      }).success,
    ).toBe(false);
    expect(
      AnalyzeJsonSchemaValidationSchema.safeParse({
        table: ["docs", "doc", 12],
      }).success,
    ).toBe(false);
    expect(
      AnalyzeJsonSchemaValidationSchema.safeParse({
        table: new Map<unknown, unknown>([
          ["collection", "docs"],
          ["col", "doc"],
        ]),
      }).success,
    ).toBe(false);
    expect(
      AnalyzeJsonSchemaValidationSchema.parse({
        schema: "docs",
        table: "main",
        column: "doc",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      sampleSize: 100,
    });

    const collSamples: unknown[] = [
      {
        collection_name: "items",
        pk: "item_id",
        json_column: "payload",
        with_timestamps: "false",
        indexed_paths: "$.a, $.b",
        database: "temp",
      },
      { tableName: ["temp", "items"], idColumn: new Set(["id"]), timestamps: 0n },
      { tableName: new Map<unknown, unknown>([["name", "items"], ["paths", "$.k"]]) },
    ];
    for (const sample of collSamples) {
      const once = preprocessCreateJsonCollectionInput(sample, true);
      const twice = preprocessCreateJsonCollectionInput(once, true);
      expect(twice).toEqual(once);
    }

    expect(
      CreateJsonCollectionValidationSchema.safeParse({
        tableName: ["temp", "items"],
      }).success,
    ).toBe(false);
    expect(
      CreateJsonCollectionValidationSchema.safeParse({
        tableName: new Map<unknown, unknown>([["name", "items"]]),
      }).success,
    ).toBe(false);

    // Explicit canonical wins over alias (even when null/empty)
    const analyzePref = preprocessAnalyzeJsonSchemaInput({
      table: "canonical_tbl",
      tableName: "alias_tbl",
      column: "",
      columnName: "alias_col",
      sampleSize: 7,
      limit: 99,
    });
    expect(isRecord(analyzePref)).toBe(true);
    if (isRecord(analyzePref)) {
      expect(analyzePref["table"]).toBe("canonical_tbl");
      expect(analyzePref["column"]).toBe("");
      expect(analyzePref["sampleSize"]).toBe(7);
      expect(Object.hasOwn(analyzePref, "tableName")).toBe(false);
      expect(Object.hasOwn(analyzePref, "columnName")).toBe(false);
      expect(Object.hasOwn(analyzePref, "limit")).toBe(false);
    }

    const collPref = preprocessCreateJsonCollectionInput({
      tableName: null,
      table: "alias_tbl",
      idColumn: "cid",
      pk: "alias_pk",
    });
    expect(isRecord(collPref)).toBe(true);
    if (isRecord(collPref)) {
      expect(collPref["tableName"]).toBeNull();
      expect(collPref["idColumn"]).toBe("cid");
      expect(Object.hasOwn(collPref, "table")).toBe(false);
      expect(Object.hasOwn(collPref, "pk")).toBe(false);
    }
  });

  it("rejects non-plain objects, dirty containers, Symbol keys, and own __proto__", () => {
    class CustomBox {
      table = "docs";
      column = "doc";
    }
    const dirtyArr = Object.assign(["docs"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["docs"]), { extra: 1 });
    const dirtyMap = Object.assign(
      new Map<unknown, unknown>([["table", "docs"], ["column", "doc"]]),
      { extra: 1 },
    );
    const symbolRecord: Record<string | symbol, unknown> = {
      table: "docs",
      column: "doc",
      [Symbol("s")]: 1,
    };
    const protoJson: unknown = JSON.parse(
      '{"table":"docs","column":"doc","__proto__":{"polluted":true}}',
    );
    const collProtoJson: unknown = JSON.parse(
      '{"tableName":"docs","__proto__":{"polluted":true}}',
    );

    const invalidAnalyzeInputs: unknown[] = [
      null,
      undefined,
      "docs",
      123,
      ["docs", "doc"],
      new Date(),
      new Map([["table", "docs"]]),
      new Set(["docs"]),
      new CustomBox(),
      symbolRecord,
      protoJson,
      { table: dirtyArr, column: "doc" },
      { table: dirtySet, column: "doc" },
      { table: dirtyMap },
      { table: ["a", "b"], schema: "main", column: "doc" },
      { table: ["a", "b", 10, "extra"] },
    ];
    for (const bad of invalidAnalyzeInputs) {
      expect(preprocessAnalyzeJsonSchemaInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(preprocessAnalyzeJsonSchemaDirectInput(bad)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      for (const schema of [
        AnalyzeJsonSchemaValidationSchema,
        AnalyzeJsonSchemaCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(bad);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    const dirtyIdxArr = Object.assign(["$.a"], { extra: 1 });
    const dirtyIdxSet = Object.assign(new Set(["$.a"]), { extra: 1 });
    const dirtyIdxMap = Object.assign(new Map([["$.a", "idx_a"]]), { extra: 1 });
    const invalidCollInputs: unknown[] = [
      null,
      undefined,
      "coll",
      ["coll"],
      new Map([["tableName", "coll"]]),
      new CustomBox(),
      collProtoJson,
      { tableName: dirtyArr },
      { tableName: dirtySet },
      { tableName: dirtyMap },
      { tableName: ["a", "b"], schema: "temp" },
      { tableName: "coll", indexes: dirtyIdxArr },
      { tableName: "coll", indexes: dirtyIdxSet },
      { tableName: "coll", indexes: dirtyIdxMap },
      { tableName: "coll", indexes: [{ path: "$.a", unknownField: 1 }] },
    ];
    for (const bad of invalidCollInputs) {
      for (const schema of [
        CreateJsonCollectionValidationSchema,
        CreateJsonCollectionCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(bad);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    // Extended input hygiene: non-plain prototypes, non-enumerable constructor/prototype, cycles, sparse arrays, Symbol values, and Direct-vs-Code-Mode gating
    const cyclicTop: Record<string, unknown> = { table: "docs", column: "doc" };
    cyclicTop["self"] = cyclicTop;
    const cyclicCollTop: Record<string, unknown> = { tableName: "coll" };
    cyclicCollTop["self"] = cyclicCollTop;
    const cyclicIdxObj: Record<string, unknown> = { path: "$.a" };
    cyclicIdxObj["self"] = cyclicIdxObj;
    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "doc" },
      "constructor",
      { value: { evil: true }, enumerable: false },
    );
    const nonEnumIdxProto = Object.defineProperty(
      { path: "$.a" },
      "prototype",
      { value: { evil: true }, enumerable: false },
    );
    const sparseArr: unknown[] = ["docs"];
    sparseArr.length = 2;

    for (const extraBadAnalyze of [
      new RegExp("a"),
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      cyclicTop,
      nonEnumProto,
      { table: "docs", column: "doc", prototype: 1 },
      { table: "docs", column: "doc", sampleSize: true },
      { table: "docs", column: "doc", sampleSize: {} },
      { table: "docs", column: "doc", sampleSize: new Date() },
      { table: sparseArr, column: "doc" },
      { table: "", tableName: "docs", column: "doc" },
      { table: "docs", schema: "   ", db: "main", column: "doc" },
    ]) {
      const regRes = AnalyzeJsonSchemaSchema.safeParse(extraBadAnalyze);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      for (const valSchema of [
        AnalyzeJsonSchemaValidationSchema,
        AnalyzeJsonSchemaCodeModeValidationSchema,
      ]) {
        const res = valSchema.safeParse(extraBadAnalyze);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    for (const valSchema of [
      AnalyzeJsonSchemaValidationSchema,
      AnalyzeJsonSchemaCodeModeValidationSchema,
    ]) {
      for (const symBad of [
        INVALID_JSON_CORE_INPUT,
        { table: "docs", column: "doc", sampleSize: Symbol("s") },
      ]) {
        const symRes = valSchema.safeParse(symBad);
        expect(symRes.success).toBe(false);
        if (!symRes.success) {
          expect(
            symRes.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const extraBadColl of [
      new RegExp("a"),
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      cyclicCollTop,
      { tableName: "coll", constructor: 1 },
      { tableName: "coll", prototype: 1 },
      { tableName: "coll", timestamps: {} },
      { tableName: "coll", timestamps: new Date() },
      { tableName: "coll", indexes: new Date() },
      { tableName: "coll", indexes: [cyclicIdxObj] },
      { tableName: "coll", indexes: [nonEnumIdxProto] },
      { tableName: "coll", indexes: [{ path: "$.a" }, undefined] },
      { tableName: "", table: "coll" },
      { tableName: "coll", schema: "   ", db: "main" },
      { tableName: "coll", idColumn: "   ", pk: "cid" },
      { tableName: "coll", dataColumn: "", data: "payload" },
    ]) {
      const regRes = CreateJsonCollectionSchema.safeParse(extraBadColl);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      for (const valSchema of [
        CreateJsonCollectionValidationSchema,
        CreateJsonCollectionCodeModeValidationSchema,
      ]) {
        const res = valSchema.safeParse(extraBadColl);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    for (const valSchema of [
      CreateJsonCollectionValidationSchema,
      CreateJsonCollectionCodeModeValidationSchema,
    ]) {
      for (const symBad of [
        INVALID_JSON_CORE_INPUT,
        { tableName: "coll", timestamps: Symbol("s") },
        { tableName: "coll", indexes: Symbol("s") },
        { tableName: "coll", indexes: [Symbol("s")] },
        { tableName: "coll", indexes: [{ path: Symbol("s") }] },
        { tableName: "coll", indexes: [{ path: "$.a", name: Symbol("s") }] },
      ]) {
        const symRes = valSchema.safeParse(symBad);
        expect(symRes.success).toBe(false);
        if (!symRes.success) {
          expect(
            symRes.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    // Registration and post-preprocess schemas must shield Symbol inputs across every field without leaking "received symbol"
    for (const [schema, symPayload] of [
      [AnalyzeJsonSchemaSchema, { table: Symbol("s") }],
      [AnalyzeJsonSchemaSchema, { schema: Symbol("s") }],
      [AnalyzeJsonSchemaSchema, { column: Symbol("s") }],
      [AnalyzeJsonSchemaSchema, { sampleSize: Symbol("s") }],
      [AnalyzeJsonSchemaDirectPostPreprocessSchema, { table: Symbol("s"), column: "doc" }],
      [AnalyzeJsonSchemaDirectPostPreprocessSchema, { table: "docs", schema: Symbol("s"), column: "doc" }],
      [AnalyzeJsonSchemaDirectPostPreprocessSchema, { table: "docs", column: Symbol("s") }],
      [AnalyzeJsonSchemaDirectPostPreprocessSchema, { table: "docs", column: "doc", sampleSize: Symbol("s") }],
      [AnalyzeJsonSchemaPostPreprocessSchema, { table: Symbol("s"), column: "doc" }],
      [AnalyzeJsonSchemaPostPreprocessSchema, { table: "docs", schema: Symbol("s"), column: "doc" }],
      [AnalyzeJsonSchemaPostPreprocessSchema, { table: "docs", column: Symbol("s") }],
      [AnalyzeJsonSchemaPostPreprocessSchema, { table: "docs", column: "doc", sampleSize: Symbol("s") }],
      [CreateJsonCollectionSchema, { tableName: Symbol("s") }],
      [CreateJsonCollectionSchema, { schema: Symbol("s") }],
      [CreateJsonCollectionSchema, { idColumn: Symbol("s") }],
      [CreateJsonCollectionSchema, { dataColumn: Symbol("s") }],
      [CreateJsonCollectionSchema, { timestamps: Symbol("s") }],
      [CreateJsonCollectionSchema, { indexes: Symbol("s") }],
      [CreateJsonCollectionSchema, { indexes: [Symbol("s")] }],
      [CreateJsonCollectionSchema, { indexes: [{ path: Symbol("s") }] }],
      [CreateJsonCollectionSchema, { indexes: [{ path: "$.a", name: Symbol("s") }] }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", schema: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", idColumn: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", dataColumn: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", timestamps: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", indexes: Symbol("s") }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", indexes: [Symbol("s")] }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", indexes: [{ path: Symbol("s") }] }],
      [CreateJsonCollectionDirectPostPreprocessSchema, { tableName: "coll", indexes: [{ path: "$.a", name: Symbol("s") }] }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", schema: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", idColumn: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", dataColumn: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", timestamps: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", indexes: Symbol("s") }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", indexes: [Symbol("s")] }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", indexes: [{ path: Symbol("s") }] }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", indexes: [{ path: "$.a", name: Symbol("s") }] }],
      [CreateJsonCollectionPostPreprocessSchema, { tableName: "coll", indexes: { "$.a": Symbol("s") } }],
    ] as const) {
      const symRes = schema.safeParse(symPayload);
      expect(symRes.success).toBe(false);
      if (!symRes.success) {
        expect(
          symRes.error.issues.map((i) => i.message).join("; "),
        ).not.toMatch(/received symbol/i);
      }
    }

    // Code Mode coercions rejected in Direct MCP and accepted in Code Mode
    for (const cmAnalyzeOnly of [
      { table: ["docs"], column: "doc" },
      { table: "docs", column: ["doc"] },
      { table: "docs", column: new Set(["doc"]) },
      { table: "docs", column: "doc", sampleSize: "10" },
      { table: "docs", column: "doc", sampleSize: 10n },
    ]) {
      expect(AnalyzeJsonSchemaValidationSchema.safeParse(cmAnalyzeOnly).success).toBe(
        false,
      );
      expect(
        AnalyzeJsonSchemaCodeModeValidationSchema.safeParse(cmAnalyzeOnly).success,
      ).toBe(true);
    }

    expect(
      AnalyzeJsonSchemaValidationSchema.parse({
        table: "docs",
        column: '["doc"]',
      }).column,
    ).toBe('["doc"]');
    expect(
      AnalyzeJsonSchemaCodeModeValidationSchema.parse({
        table: "docs",
        column: '["doc"]',
      }).column,
    ).toBe("doc");

    for (const cmCollOnly of [
      { tableName: ["coll"] },
      { tableName: "coll", idColumn: new Set(["cid"]) },
      { tableName: "coll", dataColumn: ["payload"] },
      { tableName: "coll", timestamps: "false" },
      { tableName: "coll", timestamps: 0 },
      { tableName: "coll", timestamps: 1n },
      { tableName: "coll", indexes: "$.a" },
      { tableName: "coll", indexes: ["$.a"] },
      { tableName: "coll", indexes: '["$.a"]' },
      { tableName: "coll", indexes: { "$.a": "idx_a" } },
      { tableName: "coll", indexes: [{ jsonPath: "$.a", indexName: "idx_a" }] },
    ]) {
      expect(CreateJsonCollectionValidationSchema.safeParse(cmCollOnly).success).toBe(
        false,
      );
      expect(
        CreateJsonCollectionCodeModeValidationSchema.safeParse(cmCollOnly).success,
      ).toBe(true);
    }

    expect(
      CreateJsonCollectionValidationSchema.parse({
        tableName: "coll",
        dataColumn: '["payload"]',
      }).dataColumn,
    ).toBe('["payload"]');
    expect(
      CreateJsonCollectionCodeModeValidationSchema.parse({
        tableName: "coll",
        dataColumn: '["payload"]',
      }).dataColumn,
    ).toBe("payload");

    expect(
      AnalyzeJsonSchemaDirectPostPreprocessSchema.parse({
        table: "docs",
        column: "doc",
      }),
    ).toEqual({ table: "docs", column: "doc", sampleSize: 100 });
    expect(
      CreateJsonCollectionDirectPostPreprocessSchema.parse({
        tableName: "coll",
      }),
    ).toEqual({
      tableName: "coll",
      idColumn: "id",
      dataColumn: "data",
      timestamps: true,
    });
  });

  it("enforces strict coercer edges for sampleSize, timestamps, and indexes", () => {
    expect(coerceAnalyzeSampleSize(" 42 ")).toBe(42);
    expect(coerceAnalyzeSampleSize(42n)).toBe(42);
    expect(coerceAnalyzeSampleSize(-0)).toBe(0);
    expect(coerceAnalyzeSampleSize("0x10")).toBe("0x10");
    expect(coerceAnalyzeSampleSize("")).toBe("");
    expect(coerceAnalyzeSampleSize("   ")).toBe("   ");
    expect(coerceAnalyzeSampleSize(true)).toBe(INVALID_JSON_CORE_INPUT);

    for (const badSample of ["", "   ", "0x10", "0b10", "NaN", NaN, Infinity, 1.5, 0, 10001, -0, true]) {
      expect(
        AnalyzeJsonSchemaValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          sampleSize: badSample,
        }).success,
      ).toBe(false);
    }

    expect(coerceCreateCollectionBoolean('"false"')).toBe(false);
    expect(coerceCreateCollectionBoolean("yes")).toBe(true);
    expect(coerceCreateCollectionBoolean(0n)).toBe(false);
    expect(coerceCreateCollectionBoolean(1n)).toBe(true);
    expect(coerceCreateCollectionBoolean("")).toBe("");
    expect(coerceCreateCollectionBoolean({})).toBe(INVALID_JSON_CORE_INPUT);

    expect(
      coerceCreateCollectionIndexes('{"$.a": "idx_a", "$.b": null}'),
    ).toEqual([{ path: "$.a", name: "idx_a" }, { path: "$.b" }]);
    expect(
      coerceCreateCollectionIndexes('{"$.__proto__": "idx_ok"}'),
    ).toEqual([{ path: "$.__proto__", name: "idx_ok" }]);
    expect(
      CreateJsonCollectionValidationSchema.safeParse({
        tableName: "coll",
        indexes: '{"__proto__": 1}',
      }).success,
    ).toBe(false);
  });
});

describe.each(["native", "wasm"] as const)(
  "MCP InMemoryTransport & Code Mode Parity (%s backend)",
  (backend) => {
    it("round-trips tools/list, happy paths, edge cases, aliases, domain errors, and Code Mode", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // Seed tables, views, WITHOUT ROWID, dotted identifiers, plain text, dates, attached DB
        await adapter.executeScript(`
          CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT, tags TEXT);
          INSERT INTO docs (id, doc, tags) VALUES
            (1, '{"name":"Alice","born":"2024-02-29","items":[{"sku":"A1","qty":2},{"sku":"B2"}]}', '["x","y"]'),
            (2, '{"name":"Bob","born":"2026-02-29","items":[{"sku":"C3"}]}', '["z"]'),
            (3, NULL, NULL);

          CREATE VIEW docs_view AS SELECT id, doc FROM docs WHERE id <= 2;

          CREATE TABLE kv_docs (k TEXT PRIMARY KEY, payload TEXT) WITHOUT ROWID;
          INSERT INTO kv_docs (k, payload) VALUES ('k1', '{"ok":true}'), ('k2', '{"ok":false}');

          CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT);
          INSERT INTO "dot.test" (id, "my.col") VALUES (1, '{"nested":1}');

          CREATE TABLE plain_articles (id INTEGER PRIMARY KEY, title TEXT);
          INSERT INTO plain_articles (id, title) VALUES (1, 'not valid json');

          ATTACH DATABASE ':memory:' AS aux_mem;
          CREATE TABLE aux_mem.aux_docs (id INTEGER PRIMARY KEY, body TEXT);
          INSERT INTO aux_mem.aux_docs (id, body) VALUES (1, '{"source":"aux"}');
        `);

        // 1. Live tools/list JSON Schema contract
        const listed = await pair.client.listTools();
        const analyzeTool = listed.tools.find(
          (t) => t.name === "sqlite_json_analyze_schema",
        );
        const createCollTool = listed.tools.find(
          (t) => t.name === "sqlite_create_json_collection",
        );
        expect(analyzeTool).toBeDefined();
        expect(createCollTool).toBeDefined();
        if (analyzeTool) {
          expect(analyzeTool.inputSchema.additionalProperties).toBe(false);
          expect(analyzeTool.inputSchema.required).toBeUndefined();
          assertNoDefaultsOrNullTypes(analyzeTool.inputSchema, "tools/list.analyze");
          assertAllPropertiesDescribed(analyzeTool.inputSchema.properties);
        }
        if (createCollTool) {
          expect(createCollTool.inputSchema.additionalProperties).toBe(false);
          expect(createCollTool.inputSchema.required).toBeUndefined();
          assertNoDefaultsOrNullTypes(createCollTool.inputSchema, "tools/list.createColl");
          assertAllPropertiesDescribed(createCollTool.inputSchema.properties);
        }

        // 2. sqlite_json_analyze_schema MCP happy paths & edge cases
        const analyzeOk = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_analyze_schema",
            arguments: { table: "docs", column: "doc" },
          }),
        );
        expect(analyzeOk["success"]).toBe(true);
        const schemaObj = analyzeOk["schema"];
        expect(isRecord(schemaObj)).toBe(true);
        if (isRecord(schemaObj)) {
          expect(schemaObj["type"]).toBe("object");
          expect(schemaObj["nullCount"]).toBe(1);
          const props = schemaObj["properties"];
          expect(isRecord(props)).toBe(true);
          if (isRecord(props)) {
            expect(isRecord(props["name"]) ? props["name"]["type"] : undefined).toBe(
              "string",
            );
            // 2024-02-29 is valid ISO calendar date, 2026-02-29 is invalid -> mixed date+string = mixed
            expect(isRecord(props["born"]) ? props["born"]["type"] : undefined).toBe(
              "mixed",
            );
          }
        }

        // Root array, view, WITHOUT ROWID, dotted table+column, attached schema, and aliases
        const analyzeTags = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_analyze_schema",
            arguments: {
              collectionName: "docs",
              column_name: "tags",
              max_results: 2,
            },
          }),
        );
        expect(analyzeTags["success"]).toBe(true);
        expect(
          isRecord(analyzeTags["schema"]) ? analyzeTags["schema"]["type"] : undefined,
        ).toBe("array");

        for (const reqArgs of [
          { table: "docs_view", column: "doc", sampleSize: 1 },
          { table: "kv_docs", column: "payload", sampleSize: 10000 },
          { tableName: "dot.test", field: "my.col" },
          { schema: "aux_mem", table: "aux_docs", column: "body" },
        ]) {
          const res = parseToolResult(
            await pair.client.callTool({
              name: "sqlite_json_analyze_schema",
              arguments: reqArgs,
            }),
          );
          expect(res["success"]).toBe(true);
        }

        // 3. sqlite_json_analyze_schema MCP structured validation & domain errors (zero "received symbol" leaks)
        for (const badCall of [
          { args: {}, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "   ", column: "doc" }, expectedCode: "VALIDATION_ERROR" },
          { args: { schema: "   ", table: "docs", column: "doc" }, expectedCode: "VALIDATION_ERROR" },
          {
            args: { table: "docs", column: "doc", sampleSize: 0 },
            expectedCode: "VALIDATION_ERROR",
            expectedErrorPattern: /at least 1/,
          },
          {
            args: { table: "docs", column: "doc", sampleSize: 10001 },
            expectedCode: "VALIDATION_ERROR",
            expectedErrorPattern: /at most 10000/,
          },
          { args: { table: "docs", column: "doc", sampleSize: true }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", sampleSize: {} }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: "doc", sampleSize: "2" }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: ["tags"] }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "docs", column: '["tags"]' }, expectedCode: "COLUMN_NOT_FOUND" },
          { args: { table: "docs", column: "doc", bogusParam: 1 }, expectedCode: "VALIDATION_ERROR" },
          { args: { table: "no_such_table", column: "doc" }, expectedCode: "TABLE_NOT_FOUND" },
          { args: { table: "docs", column: "no_such_col" }, expectedCode: "COLUMN_NOT_FOUND" },
          { args: { table: "plain_articles", column: "title" }, expectedCode: "MALFORMED_JSON" },
        ] as ReadonlyArray<{
          args: Record<string, unknown>;
          expectedCode: string;
          expectedErrorPattern?: RegExp;
        }>) {
          const mcpRaw = await pair.client.callTool({
            name: "sqlite_json_analyze_schema",
            arguments: badCall.args,
          });
          const parsed = parseToolResult(mcpRaw);
          expect(parsed["success"]).toBe(false);
          expect(parsed["code"]).toBe(badCall.expectedCode);
          if (badCall.expectedErrorPattern) {
            expect(String(parsed["error"] ?? "")).toMatch(
              badCall.expectedErrorPattern,
            );
          }
          expect(String(parsed["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // 4. sqlite_create_json_collection MCP happy paths & aliases
        const collOk = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_create_json_collection",
            arguments: {
              collection_name: "mcp_coll_1",
              pk: "doc_id",
              data_column: "payload",
              with_timestamps: true,
              index_paths: [{ path: "$.title" }, { path: "$.meta.code", name: "idx_mcp_code" }],
            },
          }),
        );
        expect(collOk["success"]).toBe(true);
        expect(collOk["indexCount"]).toBe(2);

        const collTempOk = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_create_json_collection",
            arguments: {
              db: "temp",
              tableName: "mcp_temp_coll",
              timestamps: false,
              indexes: [{ path: "$.alpha" }, { path: "$.beta" }],
            },
          }),
        );
        expect(collTempOk["success"]).toBe(true);
        expect(collTempOk["indexCount"]).toBe(2);

        // 5. sqlite_create_json_collection MCP structured validation & domain errors
        for (const badColl of [
          { args: {}, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "   " }, expectedCode: "VALIDATION_ERROR" },
          { args: { schema: "   ", tableName: "bad_blank_schema" }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_eq", idColumn: "ID", dataColumn: "id" }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_ts", idColumn: "created_at", timestamps: true }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_ts_str", timestamps: "true" }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_ts_obj", timestamps: {} }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_idx_str", indexes: "$.alpha, $.beta" }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_idx_arr_str", indexes: ["$.a"] }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_idx_name", indexes: [{ path: "$.a", name: "" }] }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_extra", bogusParam: 1 }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "mcp_coll_1" }, expectedCode: "TABLE_EXISTS" },
          { args: { tableName: "docs_view" }, expectedCode: "TABLE_EXISTS" },
          { args: { tableName: ["temp", "mcp_tuple_bad"] }, expectedCode: "VALIDATION_ERROR" },
          { args: { tableName: "bad_empty_schema_idx", indexes: [{ path: "$.a", name: "main.   " }] }, expectedCode: "INVALID_IDENTIFIER" },
          { args: { schema: "no_such_schema_xyz", tableName: "temp" }, expectedCode: "DATABASE_NOT_FOUND" },
          { args: { tableName: "bad_path1", indexes: [{ path: "name" }] }, expectedCode: "INVALID_JSON_PATH" },
          { args: { tableName: "bad_path2", indexes: [{ path: "$.tags[*]" }] }, expectedCode: "INVALID_JSON_PATH" },
          { args: { tableName: "dup_path", indexes: [{ path: "$.a" }, { path: "$.a" }] }, expectedCode: "VALIDATION_ERROR" },
          {
            args: {
              tableName: "dup_idx_name",
              indexes: [
                { path: "$.a", name: "IDX_DUP" },
                { path: "$.b", name: "idx_dup" },
              ],
            },
            expectedCode: "INDEX_CREATION_FAILED",
          },
          { args: { tableName: "sqlite_reserved_tbl" }, expectedCode: "VALIDATION_ERROR" },
          {
            args: {
              tableName: "reserved_idx_tbl",
              indexes: [{ path: "$.a", name: "sqlite_bad_idx" }],
            },
            expectedCode: "VALIDATION_ERROR",
          },
          {
            args: { schema: "no_such_schema_xyz", tableName: "coll_x" },
            expectedCode: "DATABASE_NOT_FOUND",
          },
        ]) {
          const mcpRaw = await pair.client.callTool({
            name: "sqlite_create_json_collection",
            arguments: badColl.args,
          });
          const parsed = parseToolResult(mcpRaw);
          expect(
            parsed["success"],
            `Expected failure for ${JSON.stringify(badColl.args)}`,
          ).toBe(false);
          expect(parsed["code"]).toBe(badColl.expectedCode);
          expect(String(parsed["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // 5b. Direct MCP calls must not run Code Mode positional/swapping/tuple heuristics
        for (const [toolName, args, expectedCode] of [
          ["sqlite_json_analyze_schema", { table: "main", column: "docs.doc" }, "TABLE_NOT_FOUND"],
          ["sqlite_json_analyze_schema", { table: "docs.doc", column: "2" }, "TABLE_NOT_FOUND"],
          ["sqlite_json_analyze_schema", { schema: "docs", table: "main", column: "doc" }, "TABLE_NOT_FOUND"],
          ["sqlite_json_analyze_schema", { table: "docs.main", column: "doc" }, "TABLE_NOT_FOUND"],
          ["sqlite_json_analyze_schema", { table: "aux_mem", column: "aux_docs", sampleSize: "body" }, "VALIDATION_ERROR"],
        ] as const) {
          const gatedRes = parseToolResult(
            await pair.client.callTool({
              name: toolName,
              arguments: { ...args },
            }),
          );
          expect(gatedRes["success"]).toBe(false);
          expect(gatedRes["code"]).toBe(expectedCode);
        }

        const directIdMainColl = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_create_json_collection",
            arguments: {
              tableName: "direct_id_main",
              idColumn: "main",
              dataColumn: "payload",
              timestamps: false,
            },
          }),
        );
        expect(directIdMainColl["success"]).toBe(true);
        expect(directIdMainColl["message"]).toBe("Created collection 'direct_id_main'");
        expect(
          Array.isArray(directIdMainColl["sql"]) ? directIdMainColl["sql"][0] : "",
        ).toContain('"main" TEXT PRIMARY KEY');

        const directDotTempColl = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_create_json_collection",
            arguments: {
              tableName: "direct_dot.temp",
              timestamps: false,
            },
          }),
        );
        expect(directDotTempColl["success"]).toBe(true);
        expect(directDotTempColl["message"]).toBe("Created collection 'direct_dot.temp'");
        expect(
          Array.isArray(directDotTempColl["sql"]) ? directDotTempColl["sql"][0] : "",
        ).toContain('CREATE TABLE IF NOT EXISTS "direct_dot.temp"');

        // 6. Direct handler dirty-container/proto rejection + Code Mode parity across native and wasm
        const jsonTools = adapter.getToolDefinitions().filter((t) =>
          t.name === "sqlite_json_analyze_schema" ||
          t.name === "sqlite_create_json_collection",
        );
        const analyzeHandler = jsonTools.find(
          (t) => t.name === "sqlite_json_analyze_schema",
        )?.handler;
        const collHandler = jsonTools.find(
          (t) => t.name === "sqlite_create_json_collection",
        )?.handler;
        expect(analyzeHandler).toBeDefined();
        expect(collHandler).toBeDefined();
        if (analyzeHandler && collHandler) {
          const ctx = {
            scopes: ["read", "write", "admin"],
            timestamp: new Date(),
            requestId: "schema-coll-mcp-test",
          };
          const dirtyAnalyze = await analyzeHandler(
            { table: Object.assign(["docs"], { extra: 1 }), column: "doc" },
            ctx,
          );
          expect(isRecord(dirtyAnalyze) ? dirtyAnalyze["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          expect(
            isRecord(dirtyAnalyze) ? String(dirtyAnalyze["error"] ?? "") : "",
          ).not.toMatch(/received symbol/i);
          const nullAnalyze = await analyzeHandler(null, ctx);
          expect(isRecord(nullAnalyze) ? nullAnalyze["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          expect(
            isRecord(nullAnalyze) ? String(nullAnalyze["error"] ?? "") : "",
          ).not.toMatch(/received symbol/i);

          const dirtyColl = await collHandler(
            {
              tableName: "coll_dirty_idx",
              indexes: Object.assign(["$.a"], { extra: 1 }),
            },
            ctx,
          );
          expect(isRecord(dirtyColl) ? dirtyColl["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          expect(
            isRecord(dirtyColl) ? String(dirtyColl["error"] ?? "") : "",
          ).not.toMatch(/received symbol/i);
          const nullColl = await collHandler(null, ctx);
          expect(isRecord(nullColl) ? nullColl["code"] : undefined).toBe(
            "VALIDATION_ERROR",
          );
          expect(
            isRecord(nullColl) ? String(nullColl["error"] ?? "") : "",
          ).not.toMatch(/received symbol/i);
        }

        const sqliteApi = createSqliteApi(adapter.getToolDefinitions());
        const cmColl: unknown = await sqliteApi.json.createJsonCollection(
          "cm_coll_parity",
          {
            idColumn: "cid",
            dataColumn: "cdata",
            timestamps: false,
            indexes: { "$.kind": "idx_cm_kind" },
          },
        );
        expect(isRecord(cmColl)).toBe(true);
        if (isRecord(cmColl)) {
          expect(cmColl["success"]).toBe(true);
          expect(cmColl["indexCount"]).toBe(1);
        }

        await adapter.executeWriteQuery(
          `INSERT INTO cm_coll_parity (cid, cdata) VALUES ('1', '{"kind":"widget","born":"2024-02-29"}'), ('2', '{"kind":"gadget","born":"2025-02-28"}')`,
        );
        const cmAnalyze: unknown = await sqliteApi.json.analyzeSchema(
          "cm_coll_parity",
          "cdata",
          10,
        );
        expect(isRecord(cmAnalyze)).toBe(true);
        if (isRecord(cmAnalyze)) {
          expect(cmAnalyze["success"]).toBe(true);
          const cmSchema = cmAnalyze["schema"];
          expect(isRecord(cmSchema)).toBe(true);
          if (isRecord(cmSchema) && isRecord(cmSchema["properties"])) {
            expect(
              isRecord(cmSchema["properties"]["born"])
                ? cmSchema["properties"]["born"]["type"]
                : undefined,
            ).toBe("date");
          }
        }

        const cmSwappedColl: unknown = await sqliteApi.json.createJsonCollection(
          "cm_swapped_temp",
          "temp",
          false,
          [{ path: "$.a", name: "temp.idx_cm_a" }],
        );
        expect(isRecord(cmSwappedColl) ? cmSwappedColl["success"] : undefined).toBe(
          true,
        );
        const cmAnalyzeDotted: unknown = await sqliteApi.json.analyzeSchema(
          "main",
          { column: "cm_coll_parity.cdata", sampleSize: '"2"' },
        );
        expect(isRecord(cmAnalyzeDotted) ? cmAnalyzeDotted["success"] : undefined).toBe(
          true,
        );

        const cmAnalyzeCoerced: unknown = await sqliteApi.json.analyzeSchema({
          collectionName: "docs",
          column_name: '["tags"]',
          max_results: "2",
        });
        expect(isRecord(cmAnalyzeCoerced) ? cmAnalyzeCoerced["success"] : undefined).toBe(
          true,
        );
        const cmAnalyzeMinErr: unknown = await sqliteApi.json.analyzeSchema(
          "docs",
          "doc",
          0,
        );
        expect(isRecord(cmAnalyzeMinErr) ? cmAnalyzeMinErr["code"] : undefined).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          isRecord(cmAnalyzeMinErr) ? String(cmAnalyzeMinErr["error"] ?? "") : "",
        ).toMatch(/at least 1/);
        const cmAnalyzeMaxErr: unknown = await sqliteApi.json.analyzeSchema(
          "docs",
          "doc",
          10001,
        );
        expect(isRecord(cmAnalyzeMaxErr) ? cmAnalyzeMaxErr["code"] : undefined).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          isRecord(cmAnalyzeMaxErr) ? String(cmAnalyzeMaxErr["error"] ?? "") : "",
        ).toMatch(/at most 10000/);

        const cmCollCoerced: unknown = await sqliteApi.json.createJsonCollection({
          tableName: "cm_coerced_coll",
          with_timestamps: "true",
          indexes: "$.alpha, $.beta",
        });
        expect(isRecord(cmCollCoerced) ? cmCollCoerced["success"] : undefined).toBe(
          true,
        );
        expect(isRecord(cmCollCoerced) ? cmCollCoerced["indexCount"] : undefined).toBe(
          2,
        );

        await adapter.executeWriteQuery(
          'CREATE TABLE proto_key_docs (id INTEGER PRIMARY KEY, doc TEXT)',
        );
        await adapter.executeWriteQuery(
          `INSERT INTO proto_key_docs (id, doc) VALUES (1, '{"toString":"safe","hasOwnProperty":true}')`,
        );
        const protoMcpRes = parseToolResult(
          await pair.client.callTool({
            name: "sqlite_json_analyze_schema",
            arguments: { table: "proto_key_docs", column: "doc" },
          }),
        );
        expect(protoMcpRes["success"]).toBe(true);
        const protoSchema = protoMcpRes["schema"];
        expect(isRecord(protoSchema)).toBe(true);
        if (isRecord(protoSchema) && isRecord(protoSchema["properties"])) {
          expect(
            isRecord(protoSchema["properties"]["toString"])
              ? protoSchema["properties"]["toString"]["type"]
              : undefined,
          ).toBe("string");
          expect(
            isRecord(protoSchema["properties"]["hasOwnProperty"])
              ? protoSchema["properties"]["hasOwnProperty"]["type"]
              : undefined,
          ).toBe("boolean");
        }

        await adapter.executeScript("DETACH DATABASE aux_mem;");
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
