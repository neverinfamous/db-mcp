/**
 * Dual-Schema, Alias Normalization, MCP Protocol & Code Mode Tests
 * for `sqlite_read_query` and `sqlite_write_query`.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  INVALID_CORE_QUERY_INPUT,
  preprocessReadQueryInput,
  preprocessWriteQueryInput,
} from "../../../../../src/adapters/sqlite/schemas/core/queries-preprocess.js";
import {
  preprocessReadQueryDirectInput,
  preprocessWriteQueryDirectInput,
} from "../../../../../src/adapters/sqlite/schemas/core/queries-direct-preprocess.js";
import {
  ReadQueryCodeModeValidationSchema,
  ReadQueryDirectPostPreprocessSchema,
  ReadQueryPostPreprocessSchema,
  ReadQuerySchema,
  ReadQueryValidationSchema,
  WriteQueryCodeModeValidationSchema,
  WriteQueryDirectPostPreprocessSchema,
  WriteQueryPostPreprocessSchema,
  WriteQuerySchema,
  WriteQueryValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
import { getCoreTools } from "../../../../../src/adapters/sqlite/tools/core/index.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

function toJsonSchemaRecord(schema: z.ZodType): Record<string, unknown> {
  const raw: unknown = z.toJSONSchema(schema, { io: "input" });
  if (!isRecord(raw)) {
    throw new Error("Expected JSON Schema object");
  }
  return raw;
}

function extractMcpJsonRecord(
  result: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const content = Array.isArray(result.content) ? result.content : [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) {
        return parsed;
      }
    }
  }
  throw new Error("Expected JSON object in MCP tool response");
}

describe("Core Query Dual-Schema Contract (sqlite_read_query & sqlite_write_query)", () => {
  it("exports pure top-level .strict() ZodObjects with complete JSON Schema properties and zero defaults", () => {
    expect(ReadQuerySchema._zod.def.type).toBe("object");
    expect(WriteQuerySchema._zod.def.type).toBe("object");
    expect(ReadQueryDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(WriteQueryDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(ReadQueryPostPreprocessSchema._zod.def.type).toBe("object");
    expect(WriteQueryPostPreprocessSchema._zod.def.type).toBe("object");

    const readJson = toJsonSchemaRecord(ReadQuerySchema);
    const writeJson = toJsonSchemaRecord(WriteQuerySchema);

    const readExpectedKeys = [
      "query",
      "sql",
      "statement",
      "q",
      "sqlQuery",
      "sql_query",
      "params",
      "parameters",
      "values",
      "args",
      "queryParams",
      "query_params",
      "cursor",
      "stream",
      "chunkSize",
      "chunk_size",
      "limit",
      "maxRows",
      "max_rows",
      "maxResults",
      "max_results",
    ];
    const writeExpectedKeys = [
      "query",
      "sql",
      "statement",
      "q",
      "sqlQuery",
      "sql_query",
      "params",
      "parameters",
      "values",
      "args",
      "queryParams",
      "query_params",
      "expectedVersion",
      "version",
      "expected_version",
    ];

    for (const [label, jsonSchema, expectedKeys] of [
      ["ReadQuerySchema", readJson, readExpectedKeys],
      ["WriteQuerySchema", writeJson, writeExpectedKeys],
    ] as const) {
      expect(jsonSchema["type"], label).toBe("object");
      expect(jsonSchema["additionalProperties"], label).toBe(false);
      expect(jsonSchema["required"], label).toBeUndefined();

      const props = jsonSchema["properties"];
      expect(isRecord(props), `${label}.properties`).toBe(true);
      if (!isRecord(props)) {
        continue;
      }

      expect(Object.keys(props).sort(), `${label} keys`).toEqual(
        [...expectedKeys].sort(),
      );

      for (const [key, propDef] of Object.entries(props)) {
        expect(isRecord(propDef), `${label}.${key}`).toBe(true);
        if (!isRecord(propDef)) {
          continue;
        }
        expect(
          typeof propDef["description"] === "string" &&
            propDef["description"].trim().length > 0,
          `${label}.${key} description`,
        ).toBe(true);
        expect(
          propDef["default"],
          `${label}.${key} must not inject JSON Schema default`,
        ).toBeUndefined();
      }
    }

    const readProps = readJson["properties"];
    if (isRecord(readProps) && isRecord(readProps["limit"])) {
      expect(readProps["limit"]["type"]).toBe("integer");
      expect(readProps["limit"]["minimum"]).toBe(1);
      expect(readProps["limit"]["maximum"]).toBe(2000);
    }
    if (isRecord(readProps) && isRecord(readProps["stream"])) {
      expect(readProps["stream"]["type"]).toBe("boolean");
    }
    if (isRecord(readProps) && isRecord(readProps["chunkSize"])) {
      expect(readProps["chunkSize"]["type"]).toBe("integer");
      expect(readProps["chunkSize"]["minimum"]).toBe(1);
    }

    const writeProps = writeJson["properties"];
    if (isRecord(writeProps) && isRecord(writeProps["expectedVersion"])) {
      expect(writeProps["expectedVersion"]["type"]).toBe("integer");
      expect(writeProps["expectedVersion"]["minimum"]).toBe(1);
    }

    expect(
      ReadQuerySchema.safeParse({ query: "SELECT 1", bogusParam: 123 }).success,
    ).toBe(false);
    expect(
      WriteQuerySchema.safeParse({
        query: "INSERT INTO t VALUES (1)",
        bogusParam: 123,
      }).success,
    ).toBe(false);

    const wasmAdapter = createTestAdapter();
    const wasmTools = getCoreTools(wasmAdapter);
    expect(
      wasmTools.find((t) => t.name === "sqlite_read_query")?.inputSchema,
    ).toBe(ReadQuerySchema);
    expect(
      wasmTools.find((t) => t.name === "sqlite_write_query")?.inputSchema,
    ).toBe(WriteQuerySchema);

    const nativeAdapter = new NativeSqliteAdapter();
    const nativeTools = nativeAdapter.getToolDefinitions();
    expect(
      nativeTools.find((t) => t.name === "sqlite_read_query")?.inputSchema,
    ).toBe(ReadQuerySchema);
    expect(
      nativeTools.find((t) => t.name === "sqlite_write_query")?.inputSchema,
    ).toBe(WriteQuerySchema);
  });

  it("validates Direct MCP literally in ReadQueryValidationSchema/WriteQueryValidationSchema while gating Code Mode coercions behind *CodeModeValidationSchema", () => {
    for (const [aliasKey, value] of [
      ["sql", "SELECT 1"],
      ["statement", "SELECT 2"],
      ["q", "SELECT 3"],
      ["sqlQuery", "SELECT 4"],
      ["sql_query", "SELECT 5"],
    ] as const) {
      const parsed = ReadQueryValidationSchema.parse({ [aliasKey]: value });
      expect(parsed).toEqual({ query: value, stream: false, limit: 50 });
      expect(ReadQuerySchema.parse(parsed)).toEqual(parsed);
      expect(ReadQueryValidationSchema.parse(parsed)).toEqual(parsed);
    }

    // Canonical wins when non-blank; blank canonical is rejected and never overridden by alias
    expect(
      ReadQueryValidationSchema.parse({
        query: "SELECT 1",
        sql: "BAD SQL",
      }).query,
    ).toBe("SELECT 1");
    expect(
      ReadQueryValidationSchema.safeParse({
        query: "",
        sql: "SELECT 9",
      }).success,
    ).toBe(false);
    expect(
      ReadQueryValidationSchema.safeParse({
        query: "   ",
        sql: "SELECT 9",
      }).success,
    ).toBe(false);
    expect(ReadQueryValidationSchema.safeParse({ query: "" }).success).toBe(
      false,
    );
    expect(
      WriteQueryValidationSchema.safeParse({
        query: "",
        sql: "INSERT INTO t VALUES (1)",
      }).success,
    ).toBe(false);

    // Missing query produces message containing "required"
    const missingRead = ReadQueryValidationSchema.safeParse({});
    expect(missingRead.success).toBe(false);
    if (!missingRead.success) {
      expect(missingRead.error.issues[0]?.message.toLowerCase()).toContain(
        "required",
      );
    }

    // Invalid canonical type is not masked by alias
    expect(
      ReadQueryValidationSchema.safeParse({ query: 123, sql: "SELECT 1" })
        .success,
    ).toBe(false);

    // Null fallbacks + literal values across Direct MCP ReadQuery and WriteQuery aliases
    const complexDirectRead = ReadQueryValidationSchema.parse({
      query: "SELECT ? AS a, ? AS b, ? AS c",
      params: null,
      parameters: [1, Buffer.from("ab"), new Date("2025-01-01T00:00:00Z")],
      limit: null,
      max_rows: 15,
      stream: true,
      chunkSize: null,
      chunk_size: 4,
      cursor: null,
    });
    expect(complexDirectRead).toEqual({
      query: "SELECT ? AS a, ? AS b, ? AS c",
      params: [1, Buffer.from("ab"), new Date("2025-01-01T00:00:00Z")],
      limit: 15,
      stream: true,
      chunkSize: 4,
    });
    expect(ReadQuerySchema.parse(complexDirectRead)).toEqual(complexDirectRead);
    expect(ReadQueryValidationSchema.parse(complexDirectRead)).toEqual(
      complexDirectRead,
    );

    const directWrite = WriteQueryValidationSchema.parse({
      sql_query: "UPDATE t SET v = :v WHERE id = :id AND _version = :ver",
      query_params: { v: "ok", id: 1, ver: 2 },
      expected_version: 3,
    });
    expect(directWrite).toEqual({
      query: "UPDATE t SET v = :v WHERE id = :id AND _version = :ver",
      params: { v: "ok", id: 1, ver: 2 },
      expectedVersion: 3,
    });
    expect(WriteQuerySchema.parse(directWrite)).toEqual(directWrite);

    // Direct MCP rejects Code Mode scalar/JSON/container coercions
    for (const cmOnlyRead of [
      new Map([["query", "SELECT 1"]]),
      { query: "SELECT ?", params: "[1, 2]" },
      { query: "SELECT ?", params: "" },
      { query: "SELECT ?", args: new Set(["a", "b"]) },
      { query: "SELECT :a", query_params: new Map([["a", 1]]) },
      { query: "SELECT ?", values: new Int32Array([7, 8]) },
      { query: "SELECT 1", max_rows: "15" },
      { query: "SELECT 1", limit: "" },
      { query: "SELECT 1", maxResults: 10n },
      { query: "SELECT 1", stream: "yes" },
      { query: "SELECT 1", stream: 1 },
      { query: "SELECT 1", stream: 0n },
      { query: "SELECT 1", stream: "" },
      { query: "SELECT 1", chunk_size: "4" },
      { query: "SELECT 1", chunkSize: "" },
    ]) {
      expect(
        ReadQueryValidationSchema.safeParse(cmOnlyRead).success,
        `Direct ReadQueryValidationSchema unexpectedly accepted ${String(cmOnlyRead)}`,
      ).toBe(false);
    }

    for (const cmOnlyWrite of [
      new Map([["query", "INSERT INTO t VALUES (1)"]]),
      { query: "INSERT INTO t VALUES (?)", parameters: "[1]" },
      { query: "UPDATE t SET x = 1 WHERE _version = 1", expectedVersion: "1" },
      { query: "UPDATE t SET x = 1 WHERE _version = 1", expected_version: "'3'" },
      { query: "UPDATE t SET x = 1 WHERE _version = 1", version: 1n },
      { query: "UPDATE t SET x = 1 WHERE _version = 1", expectedVersion: "" },
    ]) {
      expect(
        WriteQueryValidationSchema.safeParse(cmOnlyWrite).success,
        `Direct WriteQueryValidationSchema unexpectedly accepted ${String(cmOnlyWrite)}`,
      ).toBe(false);
    }

    // Code Mode schemas preserve blank-canonical fallback, Set/Map/Int32Array, JSON string params, and scalar coercions
    expect(
      ReadQueryCodeModeValidationSchema.parse({
        query: "",
        sql: "SELECT 9",
      }).query,
    ).toBe("SELECT 9");

    const complexCodeModeRead = ReadQueryCodeModeValidationSchema.parse({
      query: "SELECT ? AS a, ? AS b",
      params: null,
      parameters: "[1, 2]",
      limit: null,
      max_rows: "15",
      stream: "yes",
      chunkSize: null,
      chunk_size: "4",
      cursor: null,
    });
    expect(complexCodeModeRead).toEqual({
      query: "SELECT ? AS a, ? AS b",
      params: [1, 2],
      limit: 15,
      stream: true,
      chunkSize: 4,
    });

    expect(
      ReadQueryCodeModeValidationSchema.parse({
        query: "SELECT ?",
        args: new Set(["a", "b"]),
        maxResults: 10n,
        stream: 0n,
      }),
    ).toEqual({
      query: "SELECT ?",
      params: ["a", "b"],
      limit: 10,
      stream: false,
    });
    expect(
      WriteQueryCodeModeValidationSchema.parse({
        sql_query: "UPDATE t SET v = :v WHERE id = :id AND _version = :ver",
        query_params: new Map<string, unknown>([
          ["v", "ok"],
          ["id", 1],
          ["ver", 2],
        ]),
        expected_version: "'3'",
      }),
    ).toEqual({
      query: "UPDATE t SET v = :v WHERE id = :id AND _version = :ver",
      params: { v: "ok", id: 1, ver: 2 },
      expectedVersion: 3,
    });
    expect(
      ReadQueryCodeModeValidationSchema.parse({
        query: "SELECT ?",
        values: new Int32Array([7, 8]),
      }).params,
    ).toEqual([7, 8]);
  });

  it("rejects non-plain objects, dirty containers, unsafe keys, cyclic objects, hex/out-of-range numbers, and unknown keys", () => {
    expect(preprocessReadQueryDirectInput(new Date())).toBe(
      INVALID_CORE_QUERY_INPUT,
    );
    expect(preprocessWriteQueryDirectInput(/sql/i)).toBe(
      INVALID_CORE_QUERY_INPUT,
    );
    expect(preprocessReadQueryInput(new Date())).toBe(INVALID_CORE_QUERY_INPUT);
    expect(preprocessWriteQueryInput(/sql/i)).toBe(INVALID_CORE_QUERY_INPUT);

    class CustomQuery {
      query = "SELECT 1";
    }
    const cyclicTop: Record<string, unknown> = { query: "SELECT 1" };
    cyclicTop["self"] = cyclicTop;
    const cyclicParamObj: Record<string, unknown> = { a: 1 };
    cyclicParamObj["self"] = cyclicParamObj;
    const cyclicParamArr: unknown[] = [];
    cyclicParamArr.push(cyclicParamArr);

    const symObj = { query: "SELECT 1", [Symbol("secret")]: 1 };
    const protoObj = Object.defineProperty(
      { query: "SELECT 1" },
      "__proto__",
      { value: {}, enumerable: true },
    );
    const nonEnumProtoObj = Object.defineProperty(
      { query: "SELECT 1" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const ctorObj = { query: "SELECT 1", constructor: 1 };
    const prototypeObj = { query: "SELECT 1", prototype: 1 };
    const dirtyArr = Object.assign([1], { extra: "nope" });
    const dirtyBuf = Object.assign(Buffer.from("abc"), { extra: 1 });
    const dirtyDate = Object.assign(new Date("2025-01-01T00:00:00Z"), {
      extra: 1,
    });
    const sparseArr: unknown[] = [];
    sparseArr[2] = 1;

    for (const badTop of [
      undefined,
      null,
      "SELECT 1",
      42,
      true,
      Symbol("bad"),
      10n,
      () => "SELECT 1",
      new Date(),
      /sql/i,
      new Error("boom"),
      new URL("https://example.com"),
      new Map([["query", "SELECT 1"]]),
      new Set(["SELECT 1"]),
      ["SELECT 1"],
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      Buffer.from("abc"),
      new DataView(new ArrayBuffer(4)),
      new ArrayBuffer(4),
      new CustomQuery(),
      symObj,
      protoObj,
      nonEnumProtoObj,
      ctorObj,
      prototypeObj,
      cyclicTop,
    ]) {
      const rParsed = ReadQueryValidationSchema.safeParse(badTop);
      const wParsed = WriteQueryValidationSchema.safeParse(badTop);
      expect(rParsed.success).toBe(false);
      expect(wParsed.success).toBe(false);
      if (!rParsed.success) {
        expect(rParsed.error.message).not.toMatch(/received symbol/i);
      }
      if (!wParsed.success) {
        expect(wParsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badReg of [
      undefined,
      null,
      "SELECT 1",
      42,
      true,
      ["SELECT 1"],
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      Buffer.from("abc"),
      ctorObj,
      prototypeObj,
      cyclicTop,
      { query: "SELECT 1", unknownField: true },
      { query: "SELECT ?", params: "[1]" },
      { query: "SELECT ?", params: new Set([1]) },
    ]) {
      const rReg = ReadQuerySchema.safeParse(badReg);
      const wReg = WriteQuerySchema.safeParse(badReg);
      expect(rReg.success).toBe(false);
      expect(wReg.success).toBe(false);
      if (!rReg.success) {
        expect(rReg.error.message).not.toMatch(/received symbol/i);
      }
      if (!wReg.success) {
        expect(wReg.error.message).not.toMatch(/received symbol/i);
      }
    }
    const badRegLimit = ReadQuerySchema.safeParse({ query: "SELECT 1", limit: "15" });
    const badRegStream = ReadQuerySchema.safeParse({ query: "SELECT 1", stream: "yes" });
    const badRegVer = WriteQuerySchema.safeParse({ query: "UPDATE t SET x=1", expectedVersion: "1" });
    expect(badRegLimit.success).toBe(false);
    expect(badRegStream.success).toBe(false);
    expect(badRegVer.success).toBe(false);
    if (!badRegLimit.success) {
      expect(badRegLimit.error.message).not.toMatch(/received symbol/i);
    }
    if (!badRegVer.success) {
      expect(badRegVer.error.message).not.toMatch(/received symbol/i);
    }

    // Registration schemas shield Symbol inputs across every optional field without leaking 'received symbol'
    for (const [schema, payload] of [
      [ReadQuerySchema, { query: Symbol("bad") }],
      [ReadQuerySchema, { sql: Symbol("bad") }],
      [ReadQuerySchema, { cursor: Symbol("bad") }],
      [ReadQuerySchema, { stream: Symbol("bad") }],
      [ReadQuerySchema, { limit: Symbol("bad") }],
      [ReadQuerySchema, { maxRows: Symbol("bad") }],
      [ReadQuerySchema, { chunkSize: Symbol("bad") }],
      [ReadQuerySchema, { params: Symbol("bad") }],
      [ReadQuerySchema, { parameters: Symbol("bad") }],
      [WriteQuerySchema, { query: Symbol("bad") }],
      [WriteQuerySchema, { params: Symbol("bad") }],
      [WriteQuerySchema, { expectedVersion: Symbol("bad") }],
      [WriteQuerySchema, { version: Symbol("bad") }],
      [ReadQueryDirectPostPreprocessSchema, { query: Symbol("bad") }],
      [ReadQueryDirectPostPreprocessSchema, { query: "SELECT 1", cursor: Symbol("bad") }],
      [ReadQueryDirectPostPreprocessSchema, { query: "SELECT 1", stream: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT ?", params: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT 1", cursor: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT 1", stream: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT 1", chunkSize: Symbol("bad") }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT 1", limit: Symbol("bad") }],
      [WriteQueryDirectPostPreprocessSchema, { query: Symbol("bad") }],
      [WriteQueryPostPreprocessSchema, { query: Symbol("bad") }],
      [WriteQueryPostPreprocessSchema, { query: "INSERT INTO t VALUES (?)", params: Symbol("bad") }],
      [WriteQueryPostPreprocessSchema, { query: "UPDATE t SET x=1", expectedVersion: Symbol("bad") }],
    ] as const) {
      const symRes = schema.safeParse(payload);
      expect(symRes.success).toBe(false);
      if (!symRes.success) {
        expect(symRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Dirty Map / Symbol key / own __proto__/constructor/prototype / cycles / sparse arrays also rejected in Code Mode without leaking 'received symbol'
    const dirtyMap = Object.assign(new Map([["query", "SELECT 1"]]), {
      extra: 1,
    });
    for (const badCodeMode of [
      null,
      Symbol("bad"),
      10n,
      () => "SELECT 1",
      dirtyMap,
      symObj,
      protoObj,
      nonEnumProtoObj,
      ctorObj,
      prototypeObj,
      cyclicTop,
      new Map([["__proto__", 1]]),
      new Map([["constructor", 1]]),
      { query: "SELECT ?", params: dirtyArr },
      { query: "SELECT ?", params: sparseArr },
      { query: "SELECT ?", params: [cyclicParamObj] },
      { query: "SELECT ?", params: cyclicParamArr },
      { query: "SELECT ?", params: '{"__proto__": 1}' },
      { query: "SELECT ?", params: new Date() },
      { query: "SELECT ?", params: new Uint8Array([1, 2]) },
    ]) {
      const rCm = ReadQueryCodeModeValidationSchema.safeParse(badCodeMode);
      const wCm = WriteQueryCodeModeValidationSchema.safeParse(badCodeMode);
      expect(rCm.success).toBe(false);
      expect(wCm.success).toBe(false);
      if (!rCm.success) {
        expect(rCm.error.message).not.toMatch(/received symbol/i);
      }
      if (!wCm.success) {
        expect(wCm.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Unsafe/dirty containers inside Direct MCP bind params (including sparse arrays)
    for (const badDirectParams of [
      dirtyArr,
      sparseArr,
      [sparseArr],
      new Date(),
      Buffer.from("abc"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new Error("err"),
      new URL("https://example.com"),
      /re/,
      [new CustomQuery()],
      [new Set([1])],
      [new Map([["a", 1]])],
      [new Error("err")],
      [new URL("https://example.com")],
      [/re/],
      [new Int32Array([1])],
      [dirtyBuf],
      [dirtyDate],
      [new Date("invalid-date")],
      [cyclicParamObj],
      cyclicParamArr,
      [{ [Symbol("nested")]: 1 }],
      [{ constructor: 1 }],
      [{ prototype: 1 }],
      JSON.parse('{"__proto__": 1}'),
    ]) {
      const directParamRes = ReadQueryValidationSchema.safeParse({
        query: "SELECT ?",
        params: badDirectParams,
      });
      expect(directParamRes.success).toBe(false);
      if (!directParamRes.success) {
        expect(directParamRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Bounds, hex/octal/binary, and unknown keys never leak 'received symbol'
    for (const badRead of [
      { query: "SELECT 1", unknownField: true },
      { sql: "SELECT 1", unknownField: true },
      { query: "SELECT 1", limit: 0 },
      { query: "SELECT 1", limit: -0 },
      { query: "SELECT 1", limit: 2001 },
      { query: "SELECT 1", limit: "0x10" },
      { query: "SELECT 1", limit: "15" },
      { query: "SELECT 1", chunkSize: 0 },
      { query: "SELECT 1", chunkSize: 1.5 },
      { query: "SELECT 1", chunkSize: "4" },
      { query: "SELECT 1", params: 42 },
      { query: "SELECT 1", params: "[unclosed" },
    ]) {
      const rBad = ReadQueryValidationSchema.safeParse(badRead);
      expect(rBad.success).toBe(false);
      if (!rBad.success) {
        expect(rBad.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badWrite of [
      {},
      { query: "INSERT INTO t VALUES (1)", unknownField: true },
      { query: "UPDATE t SET x = 1", expectedVersion: 0 },
      { query: "UPDATE t SET x = 1", expectedVersion: -0 },
      { query: "UPDATE t SET x = 1", expectedVersion: 1.5 },
      { query: "UPDATE t SET x = 1", expectedVersion: "0x10" },
      { query: "UPDATE t SET x = 1", expectedVersion: "1" },
      {
        query: "UPDATE t SET x = 1",
        expectedVersion: Number.MAX_SAFE_INTEGER,
      },
    ]) {
      const wBad = WriteQueryValidationSchema.safeParse(badWrite);
      expect(wBad.success).toBe(false);
      if (!wBad.success) {
        expect(wBad.error.message).not.toMatch(/received symbol/i);
      }
    }
  });
});

describe("Core Query MCP End-to-End Parity (Native + WASM + Code Mode)", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
    clearToolScopes();
    vi.restoreAllMocks();
  });

  async function createMcpHarness(backend: "wasm" | "native") {
    let adapter: TestAdapter | NativeSqliteAdapter;
    if (backend === "native") {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const native = new NativeSqliteAdapter();
      await native.connect({ type: "sqlite", filePath: ":memory:" });
      adapter = native;
    } else {
      const wasm = createTestAdapter();
      await wasm.connect({ type: "sqlite", connectionString: ":memory:" });
      adapter = wasm;
    }

    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price REAL NOT NULL, tag TEXT)",
    );
    await adapter.executeWriteQuery(
      `INSERT INTO items (name, price, tag) VALUES
        ('Widget A', 10.5, 'alpha'),
        ('Café Décor', 25.0, 'beta'),
        ('Gadget C', 15.0, 'alpha'),
        ('Gizmo D', 40.0, 'gamma'),
        ('Thingamajig E', 5.5, 'alpha')`,
    );

    const mcpServer = new McpServer({
      name: `test-core-${backend}`,
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, parseToolFilter("core,-codemode"));

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    cleanups.push(async () => {
      await client.close();
      await mcpServer.close();
      await adapter.disconnect();
    });

    return { adapter, client };
  }

  it.each(["wasm", "native"] as const)(
    "executes full MCP tools/list, happy paths, OCC, streaming, aliases, and structured errors (%s backend)",
    async (backend) => {
      const { client } = await createMcpHarness(backend);

      // 1. tools/list verification
      const { tools } = await client.listTools();
      for (const toolName of ["sqlite_read_query", "sqlite_write_query"]) {
        const listed = tools.find((t) => t.name === toolName);
        expect(listed, toolName).toBeDefined();
        if (!listed) continue;
        expect(listed.inputSchema.additionalProperties).toBe(false);
        expect(listed.inputSchema.required).toBeUndefined();
        expect(isRecord(listed.inputSchema.properties)).toBe(true);
        if (isRecord(listed.inputSchema.properties)) {
          expect(Object.keys(listed.inputSchema.properties).length).toBeGreaterThanOrEqual(15);
          for (const [k, def] of Object.entries(listed.inputSchema.properties)) {
            if (isRecord(def)) {
              expect(typeof def["description"], `${toolName}.${k}`).toBe("string");
              expect(def["default"], `${toolName}.${k}`).toBeUndefined();
            }
          }
        }
      }

      // 2. Read happy paths: CTE, EXPLAIN, PRAGMA, VALUES, bound SQLi, pagination, streaming
      const cteRes = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            query:
              "WITH stats AS (SELECT tag, COUNT(*) AS cnt FROM items GROUP BY tag) SELECT tag, cnt FROM stats WHERE tag = :tag",
            params: { tag: "alpha" },
          },
        }),
      );
      expect(cteRes["success"]).toBe(true);
      expect(cteRes["rows"]).toEqual([{ tag: "alpha", cnt: 3 }]);

      const explainRes = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            sql: "EXPLAIN QUERY PLAN SELECT * FROM items WHERE id = ?",
            params: [1],
          },
        }),
      );
      expect(explainRes["success"]).toBe(true);
      expect((explainRes["rowCount"] as number) >= 1).toBe(true);

      const valuesRes = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            statement: "VALUES (1, 'v') /* trailing */",
          },
        }),
      );
      expect(valuesRes["success"]).toBe(true);
      expect(valuesRes["rowCount"]).toBe(1);

      const pragmaRes = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { q: "PRAGMA table_info('items')" },
        }),
      );
      expect(pragmaRes["success"]).toBe(true);
      expect(pragmaRes["rowCount"]).toBe(4);

      const page1 = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            sqlQuery: "SELECT id, name FROM items ORDER BY id",
            max_rows: 2,
          },
        }),
      );
      expect(page1["success"]).toBe(true);
      expect(page1["rowCount"]).toBe(2);
      expect(typeof page1["nextCursor"]).toBe("string");

      const page2 = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            query: "SELECT id, name FROM items ORDER BY id",
            limit: 4,
            cursor: page1["nextCursor"],
          },
        }),
      );
      expect(page2["success"]).toBe(true);
      expect(page2["rowCount"]).toBe(3);
      expect(page2["nextCursor"]).toBeUndefined();

      // Streaming with progressToken emits notifications
      const progressEvents: number[] = [];
      const streamRes = extractMcpJsonRecord(
        await client.callTool(
          {
            name: "sqlite_read_query",
            arguments: {
              query: "SELECT id, name FROM items ORDER BY id",
              stream: true,
              chunkSize: 2,
            },
          },
          {
            onprogress: (p) => {
              progressEvents.push(p.progress);
            },
          },
        ),
      );
      expect(streamRes["success"]).toBe(true);
      expect(streamRes["streamed"]).toBe(true);
      expect(streamRes["chunksEmitted"]).toBe(3);
      expect(streamRes["rows"]).toBeUndefined();
      expect(progressEvents.length).toBe(3);

      // 3. Write happy paths + OCC versioning via MCP (strict literal inputs in Direct MCP)
      const insRes = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {
            query:
              "INSERT INTO items (name, price, tag) VALUES (?, ?, ?) RETURNING id, name",
            parameters: ["'; DROP TABLE items;--", 9.99, "sec"],
          },
        }),
      );
      expect(insRes["success"]).toBe(true);
      expect(insRes["rowsAffected"]).toBe(1);
      expect(insRes["rows"]).toEqual([{ id: 6, name: "'; DROP TABLE items;--" }]);

      const verEnable = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_enable_versioning",
          arguments: { table: "items" },
        }),
      );
      expect(verEnable["success"]).toBe(true);

      const missingOcc = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {
            query: "UPDATE items SET price = 12.0 WHERE id = ?",
            params: [1],
          },
        }),
      );
      expect(missingOcc["success"]).toBe(false);
      expect(missingOcc["code"]).toBe("CONFLICT_ERROR");

      const okOcc = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {
            statement:
              "UPDATE items SET price = ?, _version = _version + 1 WHERE id = ? AND _version = ? RETURNING id, _version",
            args: [12.5, 1, 1],
            expected_version: 1,
          },
        }),
      );
      expect(okOcc["success"]).toBe(true);
      expect(okOcc["rowsAffected"]).toBe(1);
      expect(okOcc["rows"]).toEqual([{ id: 1, _version: 2 }]);

      // Direct MCP rejects Code Mode string/JSON coercions and blank canonical overrides cleanly
      for (const [toolName, args] of [
        ["sqlite_read_query", { query: "SELECT 1", limit: "5" }],
        ["sqlite_read_query", { query: "SELECT 1", stream: "yes" }],
        ["sqlite_read_query", { query: "SELECT ?", params: "[1]" }],
        ["sqlite_read_query", { query: "", sql: "SELECT 1" }],
        [
          "sqlite_write_query",
          {
            query: "UPDATE items SET price = 12.5 WHERE id = ? AND _version = ?",
            params: [1, 2],
            expected_version: "2",
          },
        ],
        [
          "sqlite_write_query",
          { query: "INSERT INTO items (name, price) VALUES (?, ?)", parameters: '["x", 1]' },
        ],
      ] as const) {
        const res = extractMcpJsonRecord(
          await client.callTool({ name: toolName, arguments: args }),
        );
        expect(res["success"], `${toolName} ${JSON.stringify(args)}`).toBe(false);
        expect(res["code"], `${toolName} ${JSON.stringify(args)}`).toBe(
          "VALIDATION_ERROR",
        );
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // 4. Structured error paths (strict rejection + domain errors, never raw -32602)
      const unknownRead = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { query: "SELECT 1", bogusParam: 123 },
        }),
      );
      expect(unknownRead["success"]).toBe(false);
      expect(unknownRead["code"]).toBe("VALIDATION_ERROR");

      const unknownWrite = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {
            query: "DELETE FROM items WHERE id = -999",
            bogusParam: 123,
          },
        }),
      );
      expect(unknownWrite["success"]).toBe(false);
      expect(unknownWrite["code"]).toBe("VALIDATION_ERROR");

      const emptyReadObj = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {},
        }),
      );
      expect(emptyReadObj["success"]).toBe(false);
      expect(emptyReadObj["code"]).toBe("VALIDATION_ERROR");
      expect(String(emptyReadObj["error"]).toLowerCase()).toContain("required");

      const emptyWriteObj = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {},
        }),
      );
      expect(emptyWriteObj["success"]).toBe(false);
      expect(emptyWriteObj["code"]).toBe("VALIDATION_ERROR");

      const commentWrite = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: { query: "-- comment only" },
        }),
      );
      expect(commentWrite["success"]).toBe(false);
      expect(commentWrite["code"]).toBe("VALIDATION_ERROR");

      const stackedRead = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { query: "SELECT 1; SELECT 2" },
        }),
      );
      expect(stackedRead["success"]).toBe(false);
      expect(stackedRead["code"]).toBe("DB_DANGEROUS_PATTERN");

      const badLimit = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { query: "SELECT 1", limit: 2001 },
        }),
      );
      expect(badLimit["success"]).toBe(false);
      expect(badLimit["code"]).toBe("VALIDATION_ERROR");

      const missingTable = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { query: "SELECT * FROM no_such_table_xyz" },
        }),
      );
      expect(missingTable["success"]).toBe(false);
      expect(missingTable["code"]).toBe("TABLE_NOT_FOUND");

      const constraintErr = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_write_query",
          arguments: {
            query: "INSERT INTO items (name, price) VALUES (NULL, 1.0)",
          },
        }),
      );
      expect(constraintErr["success"]).toBe(false);
      expect(constraintErr["code"]).toBe("CONSTRAINT_VIOLATION");

      const mismatchErr = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: { query: "SELECT ? + ?", params: [1] },
        }),
      );
      expect(mismatchErr["success"]).toBe(false);
      expect(mismatchErr["code"]).toBe("PARAMETER_MISMATCH");

      const streamFallback = extractMcpJsonRecord(
        await client.callTool({
          name: "sqlite_read_query",
          arguments: {
            query: "SELECT id FROM items ORDER BY id",
            stream: true,
            limit: 2,
          },
        }),
      );
      expect(streamFallback["success"]).toBe(true);
      expect(streamFallback["streamed"]).toBeUndefined();
      expect(streamFallback["rowCount"]).toBe(2);
    },
  );

  it("supports Code Mode sqlite.core.readQuery and writeQuery aliases and coercions and rejects dirty/invalid inputs", async () => {
    const adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    cleanups.push(async () => {
      await adapter.disconnect();
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE cm_items (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)",
    );

    const api = createSqliteApi(adapter.getToolDefinitions());
    const coreApi = api.core as Record<
      string,
      (...args: unknown[]) => Promise<Record<string, unknown>>
    >;

    const ins = await coreApi["writeQuery"]?.(
      "INSERT INTO cm_items (id, val) VALUES (?, ?)",
      [1, "hello"],
    );
    expect(ins?.["success"]).toBe(true);
    expect(ins?.["rowsAffected"]).toBe(1);

    const cmCoercedWrite = await coreApi["writeQuery"]?.({
      query:
        "UPDATE cm_items SET val = ?, _version = _version + 1 WHERE id = ? AND _version = ?",
      parameters: JSON.stringify(["world", 1, 1]),
      expected_version: "1",
    });
    expect(cmCoercedWrite?.["success"]).toBe(true);
    expect(cmCoercedWrite?.["rowsAffected"]).toBe(1);

    const byQ = await coreApi["readQuery"]?.({
      q: "SELECT id, val FROM cm_items",
      max_rows: "1",
    });
    expect(byQ?.["success"]).toBe(true);
    expect(byQ?.["rows"]).toEqual([{ id: 1, val: "world" }]);

    const posRead = await coreApi["readQuery"]?.(
      "SELECT id FROM cm_items WHERE id = :limit",
      { limit: 1 },
    );
    expect(posRead?.["success"]).toBe(true);
    expect(posRead?.["rows"]).toEqual([{ id: 1 }]);

    const badObj = await coreApi["readQuery"]?.({
      query: "SELECT 1",
      bogus: true,
    });
    expect(badObj?.["success"]).toBe(false);
    expect(badObj?.["code"]).toBe("VALIDATION_ERROR");
    expect(String(badObj?.["error"] ?? "")).not.toMatch(/received symbol/i);

    const readTool = getCoreTools(adapter).find(
      (t) => t.name === "sqlite_read_query",
    );
    const writeTool = getCoreTools(adapter).find(
      (t) => t.name === "sqlite_write_query",
    );
    expect(readTool).toBeDefined();
    expect(writeTool).toBeDefined();

    // Code Mode handler rejects dirty/sentinel inputs cleanly without 'received symbol'
    const cmCtx = {
      timestamp: new Date(),
      requestId: "req-cm",
      isCodeMode: true,
    };
    const cmDirtyArr = Object.assign([1], { extra: 1 });
    for (const badCmRaw of [
      null,
      Symbol("bad"),
      10n,
      new Date(),
      { query: "SELECT 1", constructor: 1 },
      { query: "SELECT ?", params: cmDirtyArr },
      { query: "SELECT ?", params: new Date() },
      { query: "SELECT ?", params: '{"__proto__": 1}' },
    ]) {
      const rCmRes = (await readTool?.handler(badCmRaw, cmCtx)) as Record<
        string,
        unknown
      >;
      expect(rCmRes["success"]).toBe(false);
      expect(rCmRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(rCmRes["error"] ?? "")).not.toMatch(/received symbol/i);

      const wCmRes = (await writeTool?.handler(badCmRaw, cmCtx)) as Record<
        string,
        unknown
      >;
      expect(wCmRes["success"]).toBe(false);
      expect(wCmRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(wCmRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Post-preprocess schemas also never leak 'received symbol' on invalid field types
    for (const [schema, payload] of [
      [ReadQueryDirectPostPreprocessSchema, { query: "SELECT 1", limit: "15" }],
      [ReadQueryDirectPostPreprocessSchema, { query: "SELECT 1", chunkSize: "4" }],
      [ReadQueryDirectPostPreprocessSchema, { query: "SELECT ?", params: "[1]" }],
      [WriteQueryDirectPostPreprocessSchema, { query: "UPDATE t SET x=1", expectedVersion: "1" }],
      [WriteQueryDirectPostPreprocessSchema, { query: "INSERT INTO t VALUES (?)", params: "[1]" }],
      [ReadQueryPostPreprocessSchema, { query: "SELECT ?", params: new Date() }],
      [WriteQueryPostPreprocessSchema, { query: "INSERT INTO t VALUES (?)", params: '{"__proto__": 1}' }],
    ] as const) {
      const parsed = schema.safeParse(payload);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Direct handler calls (non-Code Mode) reject null, undefined, and non-plain objects with structured VALIDATION_ERROR
    const directCtx = { timestamp: new Date(), requestId: "req-direct" };
    for (const badRaw of [
      null,
      undefined,
      new Date(),
      /sql/,
      new Error("err"),
      new URL("https://example.com"),
      new Map([["query", "SELECT 1"]]),
      new Set(["SELECT 1"]),
      ["SELECT 1"],
      new Int32Array([1]),
      { query: "SELECT 1", constructor: 1 },
      { query: "", sql: "SELECT 1" },
    ]) {
      const rRes = (await readTool?.handler(badRaw, directCtx)) as Record<
        string,
        unknown
      >;
      expect(rRes["success"]).toBe(false);
      expect(rRes["code"]).toBe("VALIDATION_ERROR");
      expect(rRes["category"]).toBe("validation");
      expect(rRes["recoverable"]).toBe(false);
      expect(String(rRes["error"] ?? "")).not.toMatch(/received symbol/i);

      const wRes = (await writeTool?.handler(badRaw, directCtx)) as Record<
        string,
        unknown
      >;
      expect(wRes["success"]).toBe(false);
      expect(wRes["code"]).toBe("VALIDATION_ERROR");
      expect(wRes["category"]).toBe("validation");
      expect(wRes["recoverable"]).toBe(false);
      expect(String(wRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }
  });

  it.each(["wasm", "native"] as const)(
    "blocks sqlite_write_query when context.readonly is true while allowing sqlite_read_query (%s backend)",
    async (backend) => {
      let adapter: TestAdapter | NativeSqliteAdapter;
      if (backend === "native") {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const native = new NativeSqliteAdapter();
        await native.connect({ type: "sqlite", filePath: ":memory:" });
        adapter = native;
      } else {
        const wasm = createTestAdapter();
        await wasm.connect({ type: "sqlite", connectionString: ":memory:" });
        adapter = wasm;
      }
      cleanups.push(async () => {
        await adapter.disconnect();
      });

      await adapter.executeWriteQuery(
        "CREATE TABLE ro_items (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO ro_items (id, val) VALUES (1, 'initial')",
      );

      const coreTools = getCoreTools(adapter);
      const readTool = coreTools.find((t) => t.name === "sqlite_read_query");
      const writeTool = coreTools.find((t) => t.name === "sqlite_write_query");
      expect(readTool).toBeDefined();
      expect(writeTool).toBeDefined();
      if (!readTool || !writeTool) return;

      const roDirectCtx = {
        timestamp: new Date(),
        requestId: `ro-direct-${backend}`,
        readonly: true,
      };
      const roCodeModeCtx = {
        timestamp: new Date(),
        requestId: `ro-cm-${backend}`,
        isCodeMode: true,
        readonly: true,
      };

      for (const ctx of [roDirectCtx, roCodeModeCtx]) {
        const writeRes = await writeTool.handler(
          { query: "INSERT INTO ro_items (id, val) VALUES (2, 'blocked')" },
          ctx,
        );
        expect(isRecord(writeRes)).toBe(true);
        if (isRecord(writeRes)) {
          expect(writeRes["success"]).toBe(false);
          expect(writeRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");
          expect(writeRes["category"]).toBe("permission");
          expect(writeRes["recoverable"]).toBe(false);
          expect(writeRes["rowsAffected"]).toBe(0);
        }

        const readRes = await readTool.handler(
          { query: "SELECT id, val FROM ro_items ORDER BY id" },
          ctx,
        );
        expect(isRecord(readRes)).toBe(true);
        if (isRecord(readRes)) {
          expect(readRes["success"]).toBe(true);
          expect(readRes["rows"]).toEqual([{ id: 1, val: "initial" }]);
        }
      }
    },
  );
});
