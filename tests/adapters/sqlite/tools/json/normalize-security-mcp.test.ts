/**
 * End-to-End Dual-Schema + MCP Protocol + Code Mode Parity Tests
 * for `sqlite_json_normalize_column` and `sqlite_json_security_scan`.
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
  JSONB_CONVERT_VERSION_ALIASES,
  JSONB_SCHEMA_ALIASES,
  JSONB_TABLE_ALIASES,
  JSONB_WHERE_ALIASES,
  JSON_NORMALIZE_FORMAT_ALIASES,
  JSON_STORAGE_SAMPLE_SIZE_ALIASES,
  JsonNormalizeColumnCodeModeValidationSchema,
  JsonNormalizeColumnDirectPostPreprocessSchema,
  JsonNormalizeColumnPostPreprocessSchema,
  JsonNormalizeColumnSchema,
  JsonNormalizeColumnValidationSchema,
  JsonSecurityScanCodeModeValidationSchema,
  JsonSecurityScanDirectPostPreprocessSchema,
  JsonSecurityScanPostPreprocessSchema,
  JsonSecurityScanSchema,
  JsonSecurityScanValidationSchema,
  prepareJsonNormalizeForShift,
  preprocessJsonNormalizeColumnDirectInput,
  preprocessJsonNormalizeColumnInput,
  preprocessJsonSecurityScanDirectInput,
  preprocessJsonSecurityScanInput,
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

function extractToolPayload(res: unknown): Record<string, unknown> {
  if (isRecord(res)) {
    if (isRecord(res["structuredContent"])) {
      return res["structuredContent"];
    }
    const content = res["content"];
    if (Array.isArray(content)) {
      for (const item of content) {
        if (isRecord(item) && typeof item["text"] === "string") {
          const trimmed = item["text"].trim();
          if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
            const parsed: unknown = JSON.parse(trimmed);
            if (isRecord(parsed)) {
              return parsed;
            }
          }
        }
      }
    }
  }
  return {};
}

function collectSchemaKeys(
  node: unknown,
  keyName: string,
  out: string[] = [],
): string[] {
  if (!isRecord(node) && !Array.isArray(node)) {
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      collectSchemaKeys(item, keyName, out);
    }
    return out;
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === keyName) {
      out.push(String(v));
    }
    collectSchemaKeys(v, keyName, out);
  }
  return out;
}

function hasNullTypeNode(node: unknown): boolean {
  if (!isRecord(node) && !Array.isArray(node)) {
    return false;
  }
  if (Array.isArray(node)) {
    return node.some(hasNullTypeNode);
  }
  const t = node["type"];
  if (
    t === "null" ||
    (Array.isArray(t) && t.some((item) => item === "null"))
  ) {
    return true;
  }
  for (const v of Object.values(node)) {
    if (hasNullTypeNode(v)) {
      return true;
    }
  }
  return false;
}

function assertAllPropertiesDescribed(props: unknown): void {
  expect(isRecord(props)).toBe(true);
  if (!isRecord(props)) {
    return;
  }
  for (const [propName, propDef] of Object.entries(props)) {
    expect(isRecord(propDef), `${propName} should be a schema object`).toBe(
      true,
    );
    if (isRecord(propDef)) {
      expect(
        typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `${propName} should have a non-empty description`,
      ).toBe(true);
    }
  }
}

const tempDirs: string[] = [];
const openAdapters: Array<SqliteAdapter | NativeSqliteAdapter> = [];

async function createBackendAdapter(backend: "native" | "wasm"): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "wasm") {
    const adapter = new SqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    openAdapters.push(adapter);
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
      },
    };
  }
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-norm-sec-"));
  tempDirs.push(tmpDir);
  const dbPath = path.join(tmpDir, "test.db");
  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: dbPath });
  openAdapters.push(adapter);
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

const openPairs: Array<{
  client: Client;
  server: McpServer;
}> = [];

async function createMcpPair(adapter: SqliteAdapter | NativeSqliteAdapter): Promise<{
  client: Client;
  server: McpServer;
}> {
  const server = new McpServer({ name: "test-server", version: "1.0.0" });
  applyErrorPatch(server);
  const filterConfig = parseToolFilter("json");
  adapter.registerTools(server, filterConfig);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  openPairs.push({ client, server });
  return { client, server };
}

afterEach(async () => {
  while (openPairs.length > 0) {
    const pair = openPairs.pop();
    if (pair) {
      await pair.client.close();
      await pair.server.close();
    }
  }
  while (openAdapters.length > 0) {
    const adapter = openAdapters.pop();
    if (adapter) {
      await adapter.disconnect();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  clearToolScopes();
});

describe("JSON Normalize Column & Security Scan Dual-Schema + MCP Protocol", () => {
  it("exposes pure .strict() registration JSON Schemas with zero defaults, null types, or required fields", () => {
    for (const schema of [JsonNormalizeColumnSchema, JsonSecurityScanSchema]) {
      for (const ioMode of [undefined, "input" as const]) {
        const jsonSchema =
          ioMode === "input"
            ? z.toJSONSchema(schema, { io: "input" })
            : z.toJSONSchema(schema);
        expect(jsonSchema.type).toBe("object");
        expect(jsonSchema.additionalProperties).toBe(false);
        expect(jsonSchema.required).toBeUndefined();
        expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
        expect(hasNullTypeNode(jsonSchema)).toBe(false);
        assertAllPropertiesDescribed(jsonSchema["properties"]);
      }

      expect(schema.safeParse({}).success).toBe(true);
      expect(
        schema.safeParse({ table: "docs", column: "doc", bogusKey: 1 }).success,
      ).toBe(false);
    }

    for (const badRegNorm of [
      { table: "docs", column: "doc", expectedVersion: true },
      { table: "docs", column: "doc", expectedVersion: "2" },
      { table: "docs", column: "doc", outputFormat: true },
      { table: "docs", column: "doc", outputFormat: ["text"] },
      { table: "docs", column: "doc", outputFormat: ' "TEXT" ' },
      { table: "docs", column: "doc", outputFormat: "" },
      { table: "docs", column: "doc", conditions: new Date() },
      { table: "docs", column: "doc", where: new Date() },
      { table: ["docs"], column: "doc" },
    ]) {
      const regRes = JsonNormalizeColumnSchema.safeParse(badRegNorm);
      expect(regRes.success, JSON.stringify(badRegNorm)).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
    for (const badRegScan of [
      { table: "docs", column: "doc", sampleSize: true },
      { table: "docs", column: "doc", sampleSize: "25" },
      { table: "docs", column: "doc", conditions: new Date() },
      { table: "docs", column: "doc", where: new Date() },
      { table: ["docs"], column: "doc" },
    ]) {
      const regRes = JsonSecurityScanSchema.safeParse(badRegScan);
      expect(regRes.success, JSON.stringify(badRegScan)).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }

    const normProps = z.toJSONSchema(JsonNormalizeColumnSchema, { io: "input" })[
      "properties"
    ];
    expect(isRecord(normProps)).toBe(true);
    if (isRecord(normProps)) {
      expect(normProps["outputFormat"]).toMatchObject({
        type: "string",
        enum: ["preserve", "text", "jsonb"],
      });
      for (const alias of [
        ...JSONB_TABLE_ALIASES,
        ...JSONB_SCHEMA_ALIASES,
        ...JSONB_COLUMN_ALIASES,
        ...JSON_NORMALIZE_FORMAT_ALIASES,
        ...JSONB_CONDITIONS_ALIASES,
        ...JSONB_WHERE_ALIASES,
        ...JSONB_CONVERT_VERSION_ALIASES,
      ]) {
        expect(Object.hasOwn(normProps, alias)).toBe(true);
      }
    }

    const secProps = z.toJSONSchema(JsonSecurityScanSchema, { io: "input" })[
      "properties"
    ];
    expect(isRecord(secProps)).toBe(true);
    if (isRecord(secProps)) {
      expect(secProps["sampleSize"]).toMatchObject({
        type: "number",
      });
      for (const alias of [
        ...JSONB_TABLE_ALIASES,
        ...JSONB_SCHEMA_ALIASES,
        ...JSONB_COLUMN_ALIASES,
        ...JSON_STORAGE_SAMPLE_SIZE_ALIASES,
        ...JSONB_CONDITIONS_ALIASES,
        ...JSONB_WHERE_ALIASES,
      ]) {
        expect(Object.hasOwn(secProps, alias)).toBe(true);
      }
    }
  });

  it("validates preprocess idempotency, _rawConditionMap preservation, alias normalization, and strict rejections", () => {
    const condArr = [{ column: "id", operator: "=", value: 1 }];
    Object.defineProperty(condArr, "_rawConditionMap", {
      value: { id: 1 },
      enumerable: false,
      configurable: true,
    });

    // Direct MCP strict samples (no array/Set/Map/string-number/quote coercions)
    const directNormSamples: readonly unknown[] = [
      {
        table_name: "docs",
        db: "main",
        column_name: "data",
        format: "text",
        condition: condArr,
        expected_version: 2,
      },
      {
        collectionName: "docs",
        jsonColumn: "data",
        target_format: null,
        expectedVersion: null,
        where: { status: "active" },
      },
    ];

    for (const raw of directNormSamples) {
      const once = preprocessJsonNormalizeColumnDirectInput(raw);
      const twice = preprocessJsonNormalizeColumnDirectInput(once);
      expect(once).not.toBe(INVALID_JSON_CORE_INPUT);
      expect(twice).toEqual(once);
      expect(
        JsonNormalizeColumnDirectPostPreprocessSchema.safeParse(once).success,
      ).toBe(true);
      expect(JsonNormalizeColumnValidationSchema.safeParse(raw).success).toBe(
        true,
      );
    }

    // Code Mode relaxed samples (arrays, Sets, BigInts, string numbers, quoted format)
    const cmNormSamples: readonly unknown[] = [
      {
        table_name: "docs",
        db: "main",
        column_name: "data",
        format: ' "TEXT" ',
        condition: condArr,
        expected_version: 2n,
      },
      {
        table: ["docs"],
        col: new Set(["data"]),
        mode: new Set(["jsonb"]),
        filter: { status: "active" },
        version: "3",
      },
    ];

    for (const raw of cmNormSamples) {
      const once = preprocessJsonNormalizeColumnInput(raw, true);
      const twice = preprocessJsonNormalizeColumnInput(once, true);
      expect(once).not.toBe(INVALID_JSON_CORE_INPUT);
      expect(twice).toEqual(once);
      expect(JsonNormalizeColumnPostPreprocessSchema.safeParse(once).success).toBe(
        true,
      );
      expect(
        JsonNormalizeColumnCodeModeValidationSchema.safeParse(raw).success,
      ).toBe(true);
      expect(JsonNormalizeColumnValidationSchema.safeParse(raw).success).toBe(
        false,
      );
    }

    const withRawNorm = preprocessJsonNormalizeColumnInput(
      {
        table: "docs",
        column: "data",
        conditions: condArr,
      },
      true,
    );
    expect(isRecord(withRawNorm)).toBe(true);
    if (isRecord(withRawNorm) && Array.isArray(withRawNorm["conditions"])) {
      expect(Reflect.get(withRawNorm["conditions"], "_rawConditionMap")).toEqual(
        { id: 1 },
      );
    }

    expect(
      JsonNormalizeColumnValidationSchema.parse({
        table: "docs",
        column: "data",
        format: null,
      }).outputFormat,
    ).toBe("preserve");

    const directSecSamples: readonly unknown[] = [
      {
        tbl: "docs",
        alias: "main",
        field: "data",
        max_results: 25,
        condition: condArr,
      },
      {
        table: "docs",
        column: "data",
        limit: 10,
        where_clause: "WHERE id > 0",
      },
    ];

    for (const raw of directSecSamples) {
      const once = preprocessJsonSecurityScanDirectInput(raw);
      const twice = preprocessJsonSecurityScanDirectInput(once);
      expect(once).not.toBe(INVALID_JSON_CORE_INPUT);
      expect(twice).toEqual(once);
      expect(
        JsonSecurityScanDirectPostPreprocessSchema.safeParse(once).success,
      ).toBe(true);
      expect(JsonSecurityScanValidationSchema.safeParse(raw).success).toBe(
        true,
      );
    }

    const cmSecSamples: readonly unknown[] = [
      {
        tbl: "docs",
        alias: "main",
        field: "data",
        max_results: "25",
        condition: condArr,
      },
      {
        table: ["docs"],
        column: "data",
        limit: 10n,
        where_clause: "id > 0",
      },
    ];

    for (const raw of cmSecSamples) {
      const once = preprocessJsonSecurityScanInput(raw, true);
      const twice = preprocessJsonSecurityScanInput(once, true);
      expect(once).not.toBe(INVALID_JSON_CORE_INPUT);
      expect(twice).toEqual(once);
      expect(JsonSecurityScanPostPreprocessSchema.safeParse(once).success).toBe(
        true,
      );
      expect(
        JsonSecurityScanCodeModeValidationSchema.safeParse(raw).success,
      ).toBe(true);
      expect(JsonSecurityScanValidationSchema.safeParse(raw).success).toBe(
        false,
      );
    }

    // Direct MCP (isCodeMode = false, default) rejects tuples, Maps, [schema, table], Map/Set conditions,
    // and preserves literal schema/table without swapping main/temp.
    for (const directReject of [
      ["docs", "data"],
      new Map<string, unknown>([
        ["tbl", "docs"],
        ["data_column", "data"],
      ]),
      { table: ["main", "docs"], column: "data" },
      {
        table: "docs",
        column: "data",
        conditions: new Map<string, unknown>([["id", 1]]),
      },
      {
        table: "docs",
        column: "data",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
    ]) {
      expect(preprocessJsonNormalizeColumnInput(directReject)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(preprocessJsonSecurityScanInput(directReject)).toBe(
        INVALID_JSON_CORE_INPUT,
      );
      expect(
        JsonNormalizeColumnValidationSchema.safeParse(directReject).success,
      ).toBe(false);
      expect(
        JsonSecurityScanValidationSchema.safeParse(directReject).success,
      ).toBe(false);
    }

    expect(
      preprocessJsonNormalizeColumnInput({
        schema: "docs",
        table: "main",
        column: "data",
      }),
    ).toEqual({
      table: "docs.main",
      column: "data",
    });
    expect(
      preprocessJsonSecurityScanInput({
        schema: "docs",
        table: "main",
        column: "data",
      }),
    ).toEqual({
      table: "docs.main",
      column: "data",
    });

    // Code Mode (isCodeMode = true) unwraps tuples, Maps, [schema, table], and swapped main/temp idempotently
    const unwrappedNormTuple = unwrapCleanJsonTupleOrMap(
      [["docs", "main"], new Set(["data"]), "text", new Map([["id", 1]]), 2n],
      "normalizeColumn",
      unwrapJsonTupleOrMapParams,
    );
    const cmNormOnce = preprocessJsonNormalizeColumnInput(
      unwrappedNormTuple,
      true,
    );
    expect(preprocessJsonNormalizeColumnInput(cmNormOnce, true)).toEqual(
      cmNormOnce,
    );
    expect(JsonNormalizeColumnPostPreprocessSchema.parse(cmNormOnce)).toEqual({
      table: "main.docs",
      column: "data",
      outputFormat: "text",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });

    const cmNormObjSetOnce = preprocessJsonNormalizeColumnInput(
      {
        table: ["docs", "main"],
        column: new Set(["data"]),
        outputFormat: new Set(["text"]),
        conditions: new Map([["id", 1]]),
        expectedVersion: 2n,
      },
      true,
    );
    expect(preprocessJsonNormalizeColumnInput(cmNormObjSetOnce, true)).toEqual(
      cmNormObjSetOnce,
    );
    expect(
      JsonNormalizeColumnPostPreprocessSchema.parse(cmNormObjSetOnce),
    ).toEqual({
      table: "main.docs",
      column: "data",
      outputFormat: "text",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });

    const cmSecMapPre = preprocessJsonSecurityScanInput(
      new Map<string, unknown>([
        ["name", new Set(["docs"])],
        ["database", "main"],
        ["json_column", "data"],
        ["sample", null],
        ["filter", { kind: "event" }],
      ]),
      true,
    );
    expect(preprocessJsonSecurityScanInput(cmSecMapPre, true)).toEqual(
      cmSecMapPre,
    );
    expect(JsonSecurityScanPostPreprocessSchema.parse(cmSecMapPre)).toEqual({
      table: "main.docs",
      column: "data",
      sampleSize: 100,
      conditions: [{ column: "kind", operator: "=", value: "event" }],
    });

    class CustomBox {
      table = "docs";
      column = "data";
    }
    const dirtyArr = Object.assign(["docs", "data"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["docs"]), { extra: 1 });
    const dirtyMap = Object.assign(
      new Map([
        ["table", "docs"],
        ["column", "data"],
      ]),
      { extra: 1 },
    );
    const symObj: Record<string | symbol, unknown> = {
      table: "docs",
      column: "data",
      [Symbol("secret")]: 1,
    };
    const protoObj = JSON.parse(
      '{"table":"docs","column":"data","__proto__":{"polluted":true}}',
    ) as unknown;

    const nonEnumProto = Object.defineProperty(
      { table: "docs", column: "data" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "docs", column: "data" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "docs", column: "data" },
      "prototype",
      { value: 1, enumerable: false },
    );
    const cyclicTop: Record<string, unknown> = { table: "docs", column: "data" };
    cyclicTop["self"] = cyclicTop;
    const cyclicCondVal: Record<string, unknown> = { a: 1 };
    cyclicCondVal["self"] = cyclicCondVal;

    const badShared: readonly unknown[] = [
      {},
      { table: "   ", column: "data" },
      { table: "   ", tableName: "docs", column: "data" },
      { table: "docs", schema: "", column: "data" },
      { table: "docs", schema: "   ", db: "main", column: "data" },
      { table: "docs", column: "   " },
      { table: "docs", column: "   ", col: "data" },
      { table: "docs", column: "data", targetPath: "$.a" },
      { table: "docs", column: "data", conditions: [] },
      { table: "docs", column: "data", conditions: [], filter: { id: 1 } },
      { table: "docs", column: "data", whereClause: "   " },
      { table: "docs", column: "data", whereClause: "   ", where: "id = 1" },
      { table: "docs", column: "data", whereClause: "WHERE" },
      { table: "docs", column: "data", conditions: "WHERE" },
      { table: "docs", column: "data", conditions: "WHERE", whereClause: "id > 0" },
      { table: "docs", column: "data", conditions: new Date() },
      { table: "docs", column: "data", constructor: 1 },
      { table: "docs", column: "data", prototype: 1 },
      { table: "docs", column: "data", conditions: new Array(2) },
      { table: "docs", column: "data", conditions: '{"__proto__":{"bad":1}}' },
      {
        table: "docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: cyclicCondVal }],
      },
      { table: "docs", column: "data", where: { id: cyclicCondVal } },
      {
        table: "docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: new Date("invalid") }],
      },
      {
        table: "docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: new Int32Array([1]) }],
      },
      new Date(),
      /docs/,
      new Uint8Array([1, 2]),
      new CustomBox(),
      Object.assign(Object.create({ inherited: 1 }), {
        table: "docs",
        column: "data",
      }),
      dirtyArr,
      dirtySet,
      dirtyMap,
      symObj,
      protoObj,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicTop,
      "docs",
      123,
    ];

    for (const bad of [
      ...badShared,
      { table: "docs", column: "data", outputFormat: "xml" },
      { table: "docs", column: "data", outputFormat: "" },
      { table: "docs", column: "data", outputFormat: "", format: "text" },
      { table: "docs", column: "data", outputFormat: true },
      { table: "docs", column: "data", outputFormat: 123 },
      { table: "docs", column: "data", outputFormat: [] },
      { table: "docs", column: "data", expectedVersion: 0 },
      { table: "docs", column: "data", expectedVersion: 1.5 },
      { table: "docs", column: "data", expectedVersion: "0x10" },
      { table: "docs", column: "data", expectedVersion: "", version: 2 },
      { table: "docs", column: "data", expectedVersion: true },
      { table: "docs", column: "data", expectedVersion: Number.MAX_SAFE_INTEGER },
    ]) {
      for (const res of [
        JsonNormalizeColumnValidationSchema.safeParse(bad),
        JsonNormalizeColumnCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(res.success, String(bad)).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    for (const bad of [
      ...badShared,
      { table: "docs", column: "data", sampleSize: 0 },
      { table: "docs", column: "data", sampleSize: 10001 },
      { table: "docs", column: "data", sampleSize: 1.5 },
      { table: "docs", column: "data", sampleSize: "0xff" },
      { table: "docs", column: "data", sampleSize: "", max_rows: 10 },
      { table: "docs", column: "data", sampleSize: true },
      { table: "docs", column: "data", sampleSize: [] },
    ]) {
      for (const res of [
        JsonSecurityScanValidationSchema.safeParse(bad),
        JsonSecurityScanCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(res.success, String(bad)).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }
    }

    // Direct-only rejections (Code Mode coercions gated on isCodeMode === true)
    for (const directOnlyBadNorm of [
      { table: "docs", column: "data", expectedVersion: "2" },
      { table: "docs", column: "data", expectedVersion: 2n },
      { table: "docs", column: "data", outputFormat: ' "TEXT" ' },
      { table: "docs", column: "data", outputFormat: ["text"] },
      { table: "docs", column: "data", outputFormat: new Set(["text"]) },
    ]) {
      expect(
        JsonNormalizeColumnValidationSchema.safeParse(directOnlyBadNorm).success,
      ).toBe(false);
      expect(
        JsonNormalizeColumnCodeModeValidationSchema.safeParse(directOnlyBadNorm)
          .success,
      ).toBe(true);
    }
    for (const directOnlyBadScan of [
      { table: "docs", column: "data", sampleSize: "25" },
      { table: "docs", column: "data", sampleSize: 25n },
    ]) {
      expect(
        JsonSecurityScanValidationSchema.safeParse(directOnlyBadScan).success,
      ).toBe(false);
      expect(
        JsonSecurityScanCodeModeValidationSchema.safeParse(directOnlyBadScan)
          .success,
      ).toBe(true);
    }

    // Leading WHERE SQL normalization across Direct and Code Mode
    expect(
      JsonNormalizeColumnValidationSchema.parse({
        table: "docs",
        column: "data",
        whereClause: "WHERE id > 1",
      }).whereClause,
    ).toBe("id > 1");
    expect(
      JsonSecurityScanValidationSchema.parse({
        table: "docs",
        column: "data",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 5",
      }).whereClause,
    ).toBe("(id < 5) AND (id > 1)");
    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });

  for (const backend of ["native", "wasm"] as const) {
    it(`executes full MCP wire lifecycle, aliases, edge tables, OCC, error contracts, and Code Mode parity (${backend})`, async () => {
      const { adapter } = await createBackendAdapter(backend);
      await adapter.executeWriteQuery(
        `CREATE TABLE p12_docs (id INTEGER PRIMARY KEY, doc TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO p12_docs (id, doc) VALUES
          (1, '{"z": 1, "password": "s1", "q": "SELECT * FROM users WHERE 1=1"}'),
          (2, '{"a": 2, "bio": "<script>alert(1)</script>", "cmd": "; cat /etc/passwd"}'),
          (3, '{"safe": true, "count": 42}'),
          (4, '{malformed'),
          (5, NULL)`,
      );

      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.test" ("my.col" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.test" ("my.col") VALUES ('{"z":9,"a":1,"token":"t1"}')`,
      );

      await adapter.executeWriteQuery(
        `CREATE TABLE p12_without_rowid (k TEXT PRIMARY KEY, data TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO p12_without_rowid (k, data) VALUES ('k1', '{"z": 2, "a": 1}')`,
      );

      await adapter.executeWriteQuery(
        `CREATE TABLE p12_occ (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER NOT NULL DEFAULT 1)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO p12_occ (id, doc, _version) VALUES (1, '{"b":2,"a":1}', 1), (2, '{"d":4,"c":3}', 2)`,
      );

      await adapter.executeWriteQuery(
        `CREATE VIEW p12_view AS SELECT id, doc FROM p12_docs`,
      );

      await adapter.executeWriteQuery(
        `CREATE TABLE p12_plain (id INTEGER PRIMARY KEY, label TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO p12_plain (id, label) VALUES (1, 'Widget')`,
      );

      await adapter.executeWriteQuery(
        `CREATE TABLE p12_strict (id INTEGER PRIMARY KEY, text_doc TEXT, blob_doc BLOB, any_doc ANY, num_col INTEGER, gen_col TEXT GENERATED ALWAYS AS (json_extract(any_doc, '$.k')) VIRTUAL) STRICT`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO p12_strict (id, text_doc, blob_doc, any_doc, num_col) VALUES (1, '{"b":2,"a":1}', CAST('{"d":4,"c":3}' AS BLOB), '{"z":1,"k":"v"}', 42)`,
      );
      if (backend === "native") {
        await adapter.executeWriteQuery(
          `CREATE VIRTUAL TABLE p12_fts USING fts5(body)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO p12_fts (body) VALUES ('{"a":1}')`,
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
            requestId: "attach-aux-p12",
            scopes: ["read", "write", "admin"],
          },
        );
        expect(attachRes).toMatchObject({ success: true });
      }
      await adapter.executeWriteQuery(
        `CREATE TABLE auxdb.ext_docs (id INTEGER PRIMARY KEY, payload TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO auxdb.ext_docs (id, payload) VALUES (1, '{"z":1,"a":2,"api_key":"k1"}')`,
      );

      const pair = await createMcpPair(adapter);

      // 1. tools/list JSON Schema metadata check
      const listRes = await pair.client.listTools();
      for (const toolName of [
        "sqlite_json_normalize_column",
        "sqlite_json_security_scan",
      ]) {
        const listed = listRes.tools.find((t) => t.name === toolName);
        expect(listed).toBeDefined();
        if (listed) {
          expect(listed.inputSchema.additionalProperties).toBe(false);
          expect(listed.inputSchema.required).toBeUndefined();
          expect(collectSchemaKeys(listed.inputSchema, "default")).toEqual([]);
          expect(hasNullTypeNode(listed.inputSchema)).toBe(false);
          assertAllPropertiesDescribed(listed.inputSchema.properties);
        }
      }

      // 2. sqlite_json_security_scan happy paths, filters, dotted, WITHOUT ROWID, view, attached
      const scanFull = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: { table_name: "p12_docs", data_column: "doc" },
        }),
      );
      expect(scanFull).toMatchObject({
        success: true,
        scannedRows: 5,
        riskLevel: "high",
      });
      const issues = scanFull["issues"];
      expect(Array.isArray(issues)).toBe(true);
      if (Array.isArray(issues)) {
        const types = new Set(
          issues.map((item) => (isRecord(item) ? String(item["type"]) : "")),
        );
        expect(types.has("sensitive_key")).toBe(true);
        expect(types.has("sql_injection_pattern")).toBe(true);
        expect(types.has("xss_pattern")).toBe(true);
        expect(types.has("cmd_injection_pattern")).toBe(true);
        expect(types.has("malformed_json")).toBe(true);
      }

      const scanSafeRow = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            table: "p12_docs",
            column: "doc",
            filter: { id: 3 },
            max_results: 1,
          },
        }),
      );
      expect(scanSafeRow).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "low",
      });
      expect(scanSafeRow["issues"]).toBeUndefined();

      const scanPlain = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            table: "p12_plain",
            column: "label",
            limit: 5,
          },
        }),
      );
      expect(scanPlain).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "medium",
      });

      const scanDotted = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            table: "dot.test",
            column: "my.col",
          },
        }),
      );
      expect(scanDotted).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "medium",
      });

      const scanWithoutRowid = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            table: "p12_without_rowid",
            column: "data",
          },
        }),
      );
      expect(scanWithoutRowid).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "low",
      });

      const scanView = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            table: "p12_view",
            column: "doc",
            where: "id = 3",
          },
        }),
      );
      expect(scanView).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "low",
      });

      const scanAttached = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_security_scan",
          arguments: {
            schema: "auxdb",
            table: "ext_docs",
            column: "payload",
          },
        }),
      );
      expect(scanAttached).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "medium",
      });

      // 3. sqlite_json_normalize_column happy paths, filters, OCC, dotted, WITHOUT ROWID, attached
      const normFiltered = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            table_name: "p12_docs",
            col: "doc",
            condition: [{ column: "id", operator: "=", value: 1 }],
            format: "text",
          },
        }),
      );
      expect(normFiltered).toMatchObject({
        success: true,
        normalized: 1,
        total: 1,
        outputFormat: "text",
      });

      // Idempotent second pass with preserve default
      const normPreserveRepeat = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            table: "p12_docs",
            column: "doc",
            whereClause: "id = 1",
          },
        }),
      );
      expect(normPreserveRepeat).toMatchObject({
        success: true,
        normalized: 0,
        unchanged: 1,
        outputFormat: "preserve",
      });

      const normDotted = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: { table: "dot.test", column: "my.col" },
        }),
      );
      expect(normDotted).toMatchObject({
        success: true,
        normalized: 1,
        total: 1,
      });

      const normWithoutRowid = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: { table: "p12_without_rowid", column: "data" },
        }),
      );
      expect(normWithoutRowid).toMatchObject({
        success: true,
        normalized: 1,
        total: 1,
      });

      const normAttached = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            db: "auxdb",
            table: "ext_docs",
            column: "payload",
          },
        }),
      );
      expect(normAttached).toMatchObject({
        success: true,
        normalized: 1,
        total: 1,
      });

      // OCC version conflict vs match
      const occConflict = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            table: "p12_occ",
            column: "doc",
            filter: { id: 1 },
            version: 99,
          },
        }),
      );
      expect(occConflict).toMatchObject({
        success: false,
        code: "CONFLICT_ERROR",
      });

      const occOk = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            table: "p12_occ",
            column: "doc",
            filter: { id: 1 },
            expected_version: 1,
          },
        }),
      );
      expect(occOk).toMatchObject({
        success: true,
        normalized: 1,
      });

      // Format conversion to jsonb works on native SQLite 3.53+ (or structured VALIDATION_ERROR on older WASM)
      const jsonbConv = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: {
            table: "p12_docs",
            column: "doc",
            filter: { id: 3 },
            target_format: "jsonb",
          },
        }),
      );
      if (jsonbConv["success"] === true) {
        expect(typeof jsonbConv["normalized"]).toBe("number");
      } else {
        expect(jsonbConv["code"]).toBe("VALIDATION_ERROR");
      }

      // 4. Structured domain errors over MCP wire (no raw -32602 leaks for validation/missing targets)
      const domainErrorCases: ReadonlyArray<{
        name: string;
        args: Record<string, unknown>;
        expectedCode: string;
      }> = [
        { name: "sqlite_json_security_scan", args: {}, expectedCode: "VALIDATION_ERROR" },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", sampleSize: 0 },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", sampleSize: 10001 },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", conditions: [] },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", whereClause: "   " },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: {
            table: "p12_docs",
            column: "doc",
            whereClause: "1=1; DROP TABLE p12_docs",
          },
          expectedCode: "UNSAFE_WHERE_CLAUSE",
        },
        {
          name: "sqlite_json_normalize_column",
          args: {
            table: "p12_docs",
            column: "doc",
            whereClause: "1=1; DROP TABLE p12_docs",
          },
          expectedCode: "UNSAFE_WHERE_CLAUSE",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "missing_tbl", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "missing_col" },
          expectedCode: "COLUMN_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: {},
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", expectedVersion: 0 },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", conditions: [] },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", whereClause: "   " },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_view", column: "doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "sqlite_master", column: "sql" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_occ", column: "_version" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", expectedVersion: 1 },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "missing_tbl", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "missing_col" },
          expectedCode: "COLUMN_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_strict", column: "text_doc", outputFormat: "jsonb" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_strict", column: "blob_doc", outputFormat: "text" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_strict", column: "num_col" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_strict", column: "gen_col" },
          expectedCode: "VALIDATION_ERROR",
        },
        ...(backend === "native"
          ? ([
              {
                name: "sqlite_json_normalize_column",
                args: { table: "p12_fts", column: "body" },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                name: "sqlite_json_normalize_column",
                args: { table: "p12_fts_data", column: "block" },
                expectedCode: "SHADOW_TABLE_PROTECTED",
              },
            ] as const)
          : []),
        {
          name: "sqlite_json_security_scan",
          args: {
            table: "p12_without_rowid",
            column: "data",
            conditions: { rowid: 1 },
          },
          expectedCode: "COLUMN_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: {
            table: "p12_without_rowid",
            column: "data",
            conditions: { rowid: 1 },
          },
          expectedCode: "COLUMN_NOT_FOUND",
        },
        // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs.doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { column: "p12_docs.doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs.doc", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_security_scan",
          args: { schema: "p12_docs", table: "main", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs.main", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "auxdb", column: "ext_docs", sampleSize: "payload" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: ["auxdb", "ext_docs"], column: "payload" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs.doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { column: "p12_docs.doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs.doc", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { schema: "p12_docs", table: "main", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs.main", column: "doc" },
          expectedCode: "TABLE_NOT_FOUND",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: ["auxdb", "ext_docs"], column: "payload" },
          expectedCode: "VALIDATION_ERROR",
        },
        // Direct MCP input hygiene, blank schema/canonical overrides, leading/bare WHERE, and zero symbol leaks
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", schema: "", column: "doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", schema: "   ", column: "doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", sampleSize: "1" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", sampleSize: true },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", whereClause: "WHERE" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_security_scan",
          args: { table: "p12_docs", column: "doc", conditions: "WHERE" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", schema: "", column: "doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", schema: "   ", column: "doc" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", expectedVersion: "1" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", expectedVersion: true },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", outputFormat: ' "TEXT" ' },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", outputFormat: ["text"] },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", outputFormat: true },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", whereClause: "WHERE" },
          expectedCode: "VALIDATION_ERROR",
        },
        {
          name: "sqlite_json_normalize_column",
          args: { table: "p12_docs", column: "doc", conditions: "WHERE" },
          expectedCode: "VALIDATION_ERROR",
        },
      ];

      // STRICT BLOB preserve-affinity normalization & STRICT ANY normalization over MCP wire
      const strictBlobNorm = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: { table: "p12_strict", column: "blob_doc" },
        }),
      );
      expect(strictBlobNorm).toMatchObject({
        success: true,
        normalized: 1,
        outputFormat: "preserve",
      });

      const strictAnyNorm = extractToolPayload(
        await pair.client.callTool({
          name: "sqlite_json_normalize_column",
          arguments: { table: "p12_strict", column: "any_doc", outputFormat: "text" },
        }),
      );
      expect(strictAnyNorm).toMatchObject({
        success: true,
        normalized: 1,
        outputFormat: "text",
      });

      for (const tc of domainErrorCases) {
        const res = extractToolPayload(
          await pair.client.callTool({
            name: tc.name,
            arguments: tc.args,
          }),
        );
        expect(res["success"], JSON.stringify(tc)).toBe(false);
        expect(res["code"], JSON.stringify(tc)).toBe(tc.expectedCode);
        expect(String(res["error"] ?? ""), JSON.stringify(tc)).not.toMatch(
          /received symbol/i,
        );
      }

      // Unknown keys rejected by .strict()
      const strictMcpRes = await pair.client.callTool({
        name: "sqlite_json_normalize_column",
        arguments: {
          table: "p12_docs",
          column: "doc",
          targetPath: "$.a",
        },
      });
      expect(strictMcpRes.isError).toBe(true);

      // 5. Code Mode positional API parity
      const api = createSqliteApi(adapter.getToolDefinitions());
      const jsonApi = api.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const cmScanAttached = await jsonApi["securityScan"]?.(
        "auxdb",
        "ext_docs",
        "payload",
        5,
      );
      expect(cmScanAttached).toMatchObject({
        success: true,
        scannedRows: 1,
        riskLevel: "medium",
      });

      const cmNormAttached = await jsonApi["normalize"]?.(
        "auxdb",
        "ext_docs",
        "payload",
        "text",
      );
      expect(cmNormAttached).toMatchObject({
        success: true,
        outputFormat: "text",
      });

      const cmSetNorm = await jsonApi["normalizeColumn"]?.({
        schema: new Set(["auxdb"]),
        tableName: ["ext_docs"],
        columnName: new Set(["payload"]),
        targetFormat: new Set(["preserve"]),
      });
      expect(cmSetNorm).toMatchObject({
        success: true,
        outputFormat: "preserve",
      });

      const cmInvalidFmt = await jsonApi["normalizeColumn"]?.(
        "p12_docs",
        "doc",
        "bogus",
      );
      expect(cmInvalidFmt).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      const cmDottedNorm = await jsonApi["normalizeColumn"]?.(
        "p12_strict.text_doc",
        "text",
      );
      expect(cmDottedNorm).toMatchObject({
        success: true,
        normalized: 1,
        outputFormat: "text",
      });

      const cmTupleScan = await jsonApi["securityScan"]?.(["p12_docs", "doc", 2]);
      expect(cmTupleScan).toMatchObject({
        success: true,
        scannedRows: 2,
      });

      // 6. Direct handler vs isCodeMode: true gating for tuples, Maps, and swaps
      const tools = adapter.getToolDefinitions();
      const normTool = tools.find(
        (t) => t.name === "sqlite_json_normalize_column",
      );
      const scanTool = tools.find((t) => t.name === "sqlite_json_security_scan");
      expect(normTool).toBeDefined();
      expect(scanTool).toBeDefined();
      const directCtx: RequestContext = {
        timestamp: new Date(),
        requestId: `p12-direct-${backend}`,
      };
      const cmCtx: RequestContext = { ...directCtx, isCodeMode: true };

      if (normTool && scanTool) {
        for (const directScanFail of [
          ["p12_docs", "doc"],
          new Map<string, unknown>([
            ["table", "p12_docs"],
            ["column", "doc"],
          ]),
          {
            table: "p12_docs",
            column: "doc",
            conditions: new Map([["id", 3]]),
          },
          { schema: "p12_docs", table: "main", column: "doc" },
          { table: "auxdb", column: "ext_docs", sampleSize: "payload" },
          { table: "p12_docs", column: "doc", sampleSize: "2" },
          { table: ["p12_docs"], column: new Set(["doc"]), sampleSize: 2n },
        ]) {
          expect(await scanTool.handler(directScanFail, directCtx)).toMatchObject({
            success: false,
          });
          expect(await scanTool.handler(directScanFail, cmCtx)).toMatchObject({
            success: true,
          });
        }

        for (const directNormFail of [
          ["p12_docs", "doc", "preserve", { id: 3 }],
          new Map<string, unknown>([
            ["table", "p12_docs"],
            ["column", "doc"],
            ["conditions", { id: 3 }],
          ]),
          {
            table: "p12_docs",
            column: "doc",
            conditions: new Map([["id", 3]]),
          },
          {
            schema: "p12_docs",
            table: "main",
            column: "doc",
            conditions: { id: 3 },
          },
          { table: "auxdb", column: "ext_docs", outputFormat: "payload" },
          {
            table: "p12_docs",
            column: "doc",
            outputFormat: ' "TEXT" ',
            conditions: { id: 3 },
          },
          {
            table: ["p12_occ"],
            column: new Set(["doc"]),
            outputFormat: new Set(["text"]),
            conditions: { id: 2 },
            expectedVersion: "2",
          },
        ]) {
          expect(await normTool.handler(directNormFail, directCtx)).toMatchObject({
            success: false,
          });
          expect(await normTool.handler(directNormFail, cmCtx)).toMatchObject({
            success: true,
          });
        }

        const protoCmArr = Object.assign(["p12_docs", "doc"], {
          constructor: 1,
        });
        expect(
          prepareJsonNormalizeForShift({ table: "p12_docs", column: "doc" }, true),
        ).toEqual({ table: "p12_docs", column: "doc" });
        expect(await normTool.handler(protoCmArr, cmCtx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
        expect(await scanTool.handler(protoCmArr, cmCtx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }
    });
  }
});
