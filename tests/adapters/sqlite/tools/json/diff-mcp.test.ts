/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM backend parity, and Code Mode tests for `sqlite_json_diff`.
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
  JsonDiffSchema,
  JsonDiffDirectPostPreprocessSchema,
  JsonDiffPostPreprocessSchema,
  JsonDiffValidationSchema,
  JsonDiffCodeModeValidationSchema,
  JSON_DIFF_TABLE_ALIASES,
  JSON_DIFF_SCHEMA_ALIASES,
  JSON_DIFF_COLUMN_ALIASES,
  JSON_DIFF_PATH1_ALIASES,
  JSON_DIFF_PATH2_ALIASES,
  JSON_DIFF_PATHS_ALIASES,
  JSON_DIFF_CONDITIONS_ALIASES,
  JSON_DIFF_WHERE_ALIASES,
  JSON_DIFF_LIMIT_ALIASES,
  JSON_DIFF_OFFSET_ALIASES,
  JSON_DIFF_ONLY_DIFF_ALIASES,
  prepareJsonDiffForShift,
  preprocessJsonDiffDirectInput,
  preprocessJsonDiffInput,
  unwrapCleanJsonTupleOrMap,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { unwrapJsonTupleOrMapParams } from "../../../../../src/adapters/sqlite/tools/json-operations/helpers.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";

type BackendKind = "native" | "wasm";

const EXPECTED_DIFF_PROPS = [
  "table",
  ...JSON_DIFF_TABLE_ALIASES,
  "schema",
  ...JSON_DIFF_SCHEMA_ALIASES,
  "column",
  ...JSON_DIFF_COLUMN_ALIASES,
  "path1",
  ...JSON_DIFF_PATH1_ALIASES,
  "path2",
  ...JSON_DIFF_PATH2_ALIASES,
  "paths",
  ...JSON_DIFF_PATHS_ALIASES,
  "conditions",
  ...JSON_DIFF_CONDITIONS_ALIASES,
  "whereClause",
  ...JSON_DIFF_WHERE_ALIASES,
  "limit",
  ...JSON_DIFF_LIMIT_ALIASES,
  "offset",
  ...JSON_DIFF_OFFSET_ALIASES,
  "onlyDifferences",
  ...JSON_DIFF_ONLY_DIFF_ALIASES,
] as const;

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
    name: "json-diff-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({ name: "json-diff-client", version: "1.0.0" });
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

function expectRecord(val: unknown): Record<string, unknown> {
  if (!isRecord(val)) {
    throw new Error(`Expected plain record, got: ${JSON.stringify(val)}`);
  }
  return val;
}

async function seedDiffFixtures(adapter: SqliteAdapterType): Promise<void> {
  await adapter.executeWriteQuery(`
    CREATE TABLE diff_docs (
      id INTEGER PRIMARY KEY,
      category TEXT NOT NULL,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO diff_docs (id, category, doc) VALUES
      (1, 'same', '{"before":{"x":1,"y":[10,20]},"after":{"y":[10,20],"x":1},"big":9007199254740993,"bigSame":9007199254740993}'),
      (2, 'diff', '{"before":{"v":1,"items":[1,2]},"after":{"v":"1","items":[1,3]},"big":9007199254740993,"bigSame":9007199254740992}'),
      (3, 'nulls', '{"before":null,"after":null,"flagA":true,"flagB":false}'),
      (4, 'missing', '{"before":"only_before"}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE diff_jsonb_docs (
      id INTEGER PRIMARY KEY,
      doc BLOB NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO diff_jsonb_docs (id, doc) VALUES
      (1, jsonb('{"before":{"k":"v"},"after":{"k":"v"}}')),
      (2, jsonb('{"before":{"k":1},"after":{"k":2}}'));
  `);

  await adapter.executeWriteQuery(`
    CREATE VIEW diff_view AS
    SELECT id, category, doc FROM diff_docs WHERE id <= 3;
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE diff_kv (
      k TEXT PRIMARY KEY,
      payload TEXT NOT NULL
    ) WITHOUT ROWID;
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO diff_kv (k, payload) VALUES
      ('row-a', '{"before":1,"after":2}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE "dot.diff" (
      id INTEGER PRIMARY KEY,
      "my.doc" TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO "dot.diff" (id, "my.doc") VALUES
      (1, '{"before":"alpha","after":"beta"}');
  `);

  await adapter.executeWriteQuery(`
    CREATE TABLE bad_json_docs (
      id INTEGER PRIMARY KEY,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO bad_json_docs (id, doc) VALUES (1, '{not valid json');
  `);

  const attachTool = adapter
    .getToolDefinitions()
    .find((t) => t.name === "sqlite_attach_database");
  if (attachTool === undefined) {
    throw new Error("Expected sqlite_attach_database tool definition");
  }
  const attachRes = await attachTool.handler(
    { path: ":memory:", alias: "aux_diff" },
    {
      timestamp: new Date(),
      requestId: "attach-aux-diff",
    } as RequestContext,
  );
  if (!isRecord(attachRes) || attachRes["success"] !== true) {
    throw new Error(`Attach failed: ${JSON.stringify(attachRes)}`);
  }

  await adapter.executeWriteQuery(`
    CREATE TABLE aux_diff.aux_docs (
      id INTEGER PRIMARY KEY,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux_diff.aux_docs (id, doc) VALUES
      (1, '{"before":10,"after":20}'),
      (2, '{"before":30,"after":30}');
  `);
  await adapter.executeWriteQuery(`
    CREATE TABLE aux_diff."aux.dot_docs" (
      id INTEGER PRIMARY KEY,
      doc TEXT NOT NULL
    );
  `);
  await adapter.executeWriteQuery(`
    INSERT INTO aux_diff."aux.dot_docs" (id, doc) VALUES
      (1, '{"before":"x","after":"y"}');
  `);
}

afterEach(() => {
  clearToolScopes();
});

describe("Dual-schema MCP registration contract (sqlite_json_diff)", () => {
  it("JsonDiffSchema emits pure strict JSON Schema with zero defaults, zero nulls, descriptions, and all aliases", () => {
    expect(JsonDiffSchema instanceof z.ZodObject).toBe(true);
    expect(JsonDiffDirectPostPreprocessSchema instanceof z.ZodObject).toBe(
      true,
    );
    expect(JsonDiffPostPreprocessSchema instanceof z.ZodObject).toBe(true);

    for (const jsonSchema of [
      z.toJSONSchema(JsonDiffSchema),
      z.toJSONSchema(JsonDiffSchema, { io: "input" }),
    ]) {
      expect(jsonSchema["type"]).toBe("object");
      expect(jsonSchema["additionalProperties"]).toBe(false);
      expect(jsonSchema["required"]).toBeUndefined();
      expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
      expect(hasNullTypeNode(jsonSchema)).toBe(false);

      const props = jsonSchema["properties"];
      expect(isRecord(props)).toBe(true);
      if (isRecord(props)) {
        for (const key of EXPECTED_DIFF_PROPS) {
          const prop = props[key];
          expect(isRecord(prop), `missing prop ${key}`).toBe(true);
          if (isRecord(prop)) {
            expect(
              typeof prop["description"],
              `${key} description type`,
            ).toBe("string");
            expect(
              String(prop["description"] ?? "").length,
              `${key} non-empty description`,
            ).toBeGreaterThan(0);
          }
        }
      }
    }

    expect(JsonDiffSchema.safeParse({}).success).toBe(true);
    expect(
      JsonDiffSchema.safeParse({
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        limit: 0,
        offset: -1,
        conditions: [],
        whereClause: "   ",
      }).success,
    ).toBe(true);
    expect(
      JsonDiffSchema.safeParse({
        table: "diff_docs",
        conditions: null,
        whereClause: null,
        schema: null,
        limit: null,
        offset: null,
        onlyDifferences: null,
        paths: null,
      }).success,
    ).toBe(true);
    expect(
      JsonDiffSchema.safeParse({
        table: "diff_docs",
        unknownFlag: true,
      }).success,
    ).toBe(false);

    // Direct MCP registration schema keeps Code Mode coercions gated and never leaks "received symbol"
    for (const badRegInput of [
      { table: ["diff_docs"], column: "doc", path1: "$.a", path2: "$.b" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", limit: "10" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", limit: true },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", offset: "2" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", onlyDifferences: "true" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", onlyDifferences: 1 },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", paths: new Set(["$.a", "$.b"]) },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", conditions: new Date() },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", where: new Date() },
    ]) {
      const regRes = JsonDiffSchema.safeParse(badRegInput);
      expect(regRes.success, JSON.stringify(badRegInput)).toBe(false);
      if (!regRes.success) {
        expect(regRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
    }
  });

  it("preprocessJsonDiffInput is idempotent and enforces Direct MCP vs Code Mode parity, blank overrides, WHERE stripping, and dirty/proto rejection", () => {
    const directAliasInput = {
      tbl: "diff_docs",
      database: "aux_diff",
      col: "doc",
      paths: "$.before, $.after",
      filter: { category: "diff" },
      where: null,
      maxRows: 10,
      skip: 2,
      diffOnly: true,
    };

    const once = preprocessJsonDiffDirectInput(directAliasInput);
    const twice = preprocessJsonDiffDirectInput(once);
    expect(twice).toEqual(once);
    expect(preprocessJsonDiffInput(directAliasInput)).toEqual(once);
    expect(once).toEqual({
      table: "aux_diff.diff_docs",
      column: "doc",
      path1: "$.before",
      path2: "$.after",
      conditions: { category: "diff" },
      limit: 10,
      offset: 2,
      onlyDifferences: true,
    });

    const parsed = JsonDiffValidationSchema.parse(directAliasInput);
    expect(parsed.conditions).toEqual([
      { column: "category", operator: "=", value: "diff" },
    ]);
    expect(parsed.limit).toBe(10);
    expect(parsed.offset).toBe(2);
    expect(parsed.onlyDifferences).toBe(true);
    expect(parsed.path1).toBe("$.before");
    expect(parsed.path2).toBe("$.after");

    // Code Mode relaxed inputs succeed in Code Mode validation and stay rejected in Direct MCP
    const cmRelaxedInputs: readonly Record<string, unknown>[] = [
      {
        tbl: "diff_docs",
        database: "aux_diff",
        col: "doc",
        paths: "$.before, $.after",
        filter: { category: "diff" },
        maxRows: "10",
        skip: 2n,
        diffOnly: "yes",
      },
      {
        table: ["diff_docs"],
        column: "doc",
        paths: new Set(["  $.before  ", "  $.after  "]),
        only_differences: 1n,
      },
      {
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        onlyDifferences: 1,
      },
    ];
    for (const cmRaw of cmRelaxedInputs) {
      const cmPre = preprocessJsonDiffInput(cmRaw, true);
      expect(preprocessJsonDiffInput(cmPre, true)).toEqual(cmPre);
      expect(JsonDiffCodeModeValidationSchema.safeParse(cmRaw).success).toBe(
        true,
      );
      expect(JsonDiffValidationSchema.safeParse(cmRaw).success).toBe(false);
    }

    // Blank canonical overrides are never masked by aliases; null canonical allows alias fallback
    expect(
      preprocessJsonDiffDirectInput({
        schema: "",
        db: "main",
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      }),
    ).toMatchObject({
      schema: "",
      table: "diff_docs",
    });
    expect(
      preprocessJsonDiffDirectInput({
        schema: null,
        db: "main",
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      }),
    ).toEqual({
      table: "main.diff_docs",
      column: "doc",
      path1: "$.before",
      path2: "$.after",
    });
    for (const blankOverride of [
      {
        schema: "",
        db: "main",
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      },
      {
        table: "",
        tbl: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      },
      {
        table: "diff_docs",
        column: "",
        col: "doc",
        path1: "$.before",
        path2: "$.after",
      },
      {
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        whereClause: "",
        where: "id > 0",
      },
    ]) {
      expect(
        JsonDiffValidationSchema.safeParse(blankOverride).success,
        JSON.stringify(blankOverride),
      ).toBe(false);
      expect(
        JsonDiffCodeModeValidationSchema.safeParse(blankOverride).success,
        `cm ${JSON.stringify(blankOverride)}`,
      ).toBe(false);
    }

    // Direct MCP (isCodeMode = false) rejects tuples, Maps, [schema, table], Map/Set conditions,
    // and preserves literal schema/table without swapping main/temp.
    for (const directReject of [
      ["diff_docs", "doc", "$.before", "$.after"],
      new Map<string, unknown>([
        ["table", "diff_docs"],
        ["column", "doc"],
        ["paths", '["$.a","$.b"]'],
      ]),
      {
        table: ["aux_diff", "aux_docs"],
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      },
      {
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        conditions: new Map<string, unknown>([["id", 1]]),
      },
      {
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        conditions: new Set([{ column: "id", operator: "=", value: 1 }]),
      },
      {
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        whereClause: new Map<string, unknown>([["id", 1]]),
      },
    ]) {
      expect(JsonDiffValidationSchema.safeParse(directReject).success).toBe(
        false,
      );
    }

    expect(
      preprocessJsonDiffInput({
        schema: "diff_docs",
        table: "main",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
      }),
    ).toEqual({
      table: "diff_docs.main",
      column: "doc",
      path1: "$.before",
      path2: "$.after",
    });

    // Direct mode does not unpack trailing option objects out of conditions
    expect(
      JsonDiffValidationSchema.safeParse({
        table: "diff_docs",
        conditions: { column: "doc", path1: "$.before", path2: "$.after" },
      }).success,
    ).toBe(false);

    // Combining SQL `conditions` + `whereClause` preserves both clauses & strips leading WHERE
    expect(
      JsonDiffValidationSchema.parse({
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        conditions: "WHERE id > 1",
        whereClause: "WHERE id < 4",
      }).whereClause,
    ).toBe("(id < 4) AND (id > 1)");

    // Blank `whereClause` or blank `conditions` is never masked by combining
    expect(
      JsonDiffValidationSchema.safeParse({
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        conditions: "id > 1",
        whereClause: "   ",
      }).success,
    ).toBe(false);
    expect(
      JsonDiffValidationSchema.safeParse({
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        conditions: "   ",
        whereClause: "id < 4",
      }).success,
    ).toBe(false);
    expect(
      JsonDiffValidationSchema.safeParse({
        table: "diff_docs",
        column: "doc",
        path1: "$.before",
        path2: "$.after",
        offset: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);

    // Code Mode (isCodeMode = true) unwraps Maps, tuples, [schema, table], Map/Set conditions, and swaps main/temp idempotently
    const unwrappedMap = unwrapCleanJsonTupleOrMap(
      new Map<string, unknown>([
        ["schema", "diff_docs"],
        ["table", "main"],
        ["column", "doc"],
        ["paths", '["$.a","$.b"]'],
        ["conditions", new Map<string, unknown>([["id", 1]])],
        ["onlyDifferences", "off"],
        ["offset", -0],
      ]),
      "diff",
      unwrapJsonTupleOrMapParams,
    );
    const cmMapPre = preprocessJsonDiffInput(unwrappedMap, true);
    expect(preprocessJsonDiffInput(cmMapPre, true)).toEqual(cmMapPre);
    const mapParsed = JsonDiffPostPreprocessSchema.parse(cmMapPre);
    expect(mapParsed).toMatchObject({
      table: "main.diff_docs",
      column: "doc",
      path1: "$.a",
      path2: "$.b",
      conditions: [{ column: "id", operator: "=", value: 1 }],
      onlyDifferences: false,
      offset: 0,
    });
    expect(Object.is(mapParsed.offset, 0)).toBe(true);

    const unwrappedTuple = unwrapCleanJsonTupleOrMap(
      [["aux_diff", "aux_docs"], "doc", "$.before", "$.after"],
      "diff",
      unwrapJsonTupleOrMapParams,
    );
    const cmTuplePre = preprocessJsonDiffInput(unwrappedTuple, true);
    expect(preprocessJsonDiffInput(cmTuplePre, true)).toEqual(cmTuplePre);
    expect(JsonDiffPostPreprocessSchema.parse(cmTuplePre)).toMatchObject({
      table: "aux_diff.aux_docs",
      column: "doc",
      path1: "$.before",
      path2: "$.after",
    });

    // Rejects wrong paths length cleanly via Zod
    const badPathsLen1 = JsonDiffValidationSchema.safeParse({
      table: "diff_docs",
      column: "doc",
      paths: ["$.onlyOne"],
    });
    expect(badPathsLen1.success).toBe(false);

    const badPathsLen3 = JsonDiffValidationSchema.safeParse({
      table: "diff_docs",
      column: "doc",
      paths: ["$.a", "$.b", "$.c"],
    });
    expect(badPathsLen3.success).toBe(false);

    // Rejects invalid coercions cleanly
    for (const invalidInput of [
      { table: "t", column: "c", path1: "$.a", path2: "$.b", limit: "" },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", limit: "0x10" },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", limit: 1.5 },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", offset: "1.2" },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        onlyDifferences: "",
      },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        onlyDifferences: "maybe",
      },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", schema: "   " },
    ]) {
      expect(
        JsonDiffValidationSchema.safeParse(invalidInput).success,
        JSON.stringify(invalidInput),
      ).toBe(false);
    }

    // Dirty container, non-plain prototype, own Symbol, cycle, sparse array, and own __proto__/constructor/prototype guards
    const dirtyArr = Object.assign(["$.a", "$.b"], { extraProp: 1 });
    const symObj: Record<string | symbol, unknown> = {
      table: "t",
      column: "c",
      path1: "$.a",
      path2: "$.b",
      [Symbol("secret")]: true,
    };
    const protoObj = JSON.parse(
      '{"table":"t","column":"c","path1":"$.a","path2":"$.b","__proto__":{"polluted":true}}',
    ) as unknown;
    const cyclicTop: Record<string, unknown> = {
      table: "t",
      column: "c",
      path1: "$.a",
      path2: "$.b",
    };
    cyclicTop["self"] = cyclicTop;
    const cyclicCond: Record<string, unknown> = { a: 1 };
    cyclicCond["self"] = cyclicCond;
    const nonEnumProto = Object.defineProperty(
      { table: "t", column: "c", path1: "$.a", path2: "$.b" },
      "__proto__",
      { value: {}, enumerable: false },
    );
    const nonEnumCtor = Object.defineProperty(
      { table: "t", column: "c", path1: "$.a", path2: "$.b" },
      "constructor",
      { value: 1, enumerable: false },
    );
    const nonEnumPrototype = Object.defineProperty(
      { table: "t", column: "c", path1: "$.a", path2: "$.b" },
      "prototype",
      { value: 1, enumerable: false },
    );

    for (const dirtyInput of [
      new Date(),
      /abc/,
      new Uint8Array([1, 2]),
      { table: "t", column: "c", paths: dirtyArr },
      { table: "t", column: "c", paths: new Array(2) },
      { table: "t", column: "c", paths: '[{"constructor":1},"$.b"]' },
      symObj,
      protoObj,
      cyclicTop,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { table: "t", column: "c", path1: "$.a", path2: "$.b", constructor: 1 },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", prototype: 1 },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
      },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: "=", value: { prototype: 1 } }],
      },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: "=", value: cyclicCond }],
      },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "created_at", operator: ">", value: new Date("invalid") }],
      },
      {
        table: "t",
        column: "c",
        path1: "$.a",
        path2: "$.b",
        conditions: [{ column: "id", operator: "=", value: new Int32Array([1]) }],
      },
      { table: "t", column: "c", path1: "$.a", path2: "$.b", extraKey: 1 },
    ]) {
      const pre = prepareJsonDiffForShift(dirtyInput);
      const res = JsonDiffValidationSchema.safeParse(dirtyInput);
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      const cmRes = JsonDiffCodeModeValidationSchema.safeParse(dirtyInput);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.issues.map((i) => i.message).join("; ")).not.toMatch(
          /received symbol/i,
        );
      }
      if (dirtyInput !== null && typeof dirtyInput === "object" && !("extraKey" in dirtyInput)) {
        expect(pre).toBe(INVALID_JSON_CORE_INPUT);
      }
    }

    // Bare WHERE rejects cleanly with VALIDATION_ERROR in both Direct and Code Mode
    for (const bareWhere of [
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", whereClause: "WHERE" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", conditions: "WHERE" },
      { table: "diff_docs", column: "doc", path1: "$.a", path2: "$.b", where: "WHERE" },
    ]) {
      expect(JsonDiffValidationSchema.safeParse(bareWhere).success).toBe(false);
      expect(JsonDiffCodeModeValidationSchema.safeParse(bareWhere).success).toBe(false);
    }

    // Allows Date bind values legitimately inside conditions
    const dateCond = JsonDiffValidationSchema.safeParse({
      table: "diff_docs",
      column: "doc",
      path1: "$.before",
      path2: "$.after",
      conditions: [{ column: "created_at", operator: ">", value: new Date() }],
    });
    expect(dateCond.success).toBe(true);
  });
});

describe.each<BackendKind>(["native", "wasm"])(
  "E2E MCP InMemoryTransport + Code Mode parity (%s)",
  (backend) => {
    it("handles tools/list metadata, happy paths, aliases, attached DBs, JSONB, WITHOUT ROWID, structured domain errors, and Code Mode", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      await seedDiffFixtures(adapter);
      const mcp = await createMcpPair(adapter);

      try {
        // 1. tools/list wire schema check
        const listRes = await mcp.client.listTools();
        const diffToolMeta = listRes.tools.find(
          (t) => t.name === "sqlite_json_diff",
        );
        expect(diffToolMeta).toBeDefined();
        if (diffToolMeta !== undefined) {
          expect(diffToolMeta.inputSchema.additionalProperties).toBe(false);
          expect(diffToolMeta.inputSchema.required).toBeUndefined();
          expect(collectSchemaKeys(diffToolMeta.inputSchema, "default")).toEqual(
            [],
          );
          expect(hasNullTypeNode(diffToolMeta.inputSchema)).toBe(false);
          const props = diffToolMeta.inputSchema.properties;
          expect(isRecord(props)).toBe(true);
          if (isRecord(props)) {
            for (const key of EXPECTED_DIFF_PROPS) {
              expect(isRecord(props[key]), `tools/list missing ${key}`).toBe(
                true,
              );
            }
          }
        }

        // 2. Canonical happy paths: key-order-insensitive objects, type mismatch, 64-bit ints, nulls, missing paths
        const allRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_docs",
              column: "doc",
              path1: "  $.before  ",
              path2: "  $.after  ",
            },
          }),
        );
        expect(allRes).toMatchObject({
          success: true,
          rowCount: 4,
        });
        const diffs = allRes["diffs"];
        expect(Array.isArray(diffs)).toBe(true);
        if (Array.isArray(diffs)) {
          expect(diffs[0]).toMatchObject({ rowid: 1, identical: true });
          expect(diffs[1]).toMatchObject({ rowid: 2, identical: false });
          expect(diffs[2]).toMatchObject({ rowid: 3, identical: true });
          expect(diffs[3]).toMatchObject({
            rowid: 4,
            path1Value: "only_before",
            identical: false,
          });
        }

        // onlyDifferences + limit: 1000 clamping + BigInt precision + JSONB + View + WITHOUT ROWID + Dotted table/col
        const diffOnlyRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              tbl: "diff_docs",
              col: "doc",
              paths: ["$.before", "$.after"],
              diffOnly: true,
              maxRows: 1000,
            },
          }),
        );
        expect(diffOnlyRes["success"]).toBe(true);
        expect(diffOnlyRes["rowCount"]).toBe(2);

        const bigIntRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              tableName: "diff_docs",
              columnName: "doc",
              firstPath: "$.big",
              secondPath: "$.bigSame",
              filter: { id: 2 },
            },
          }),
        );
        expect(bigIntRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [
            {
              rowid: 2,
              path1Value: "9007199254740993",
              path2Value: "9007199254740992",
              identical: false,
            },
          ],
        });

        const jsonbRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_jsonb_docs",
              column: "doc",
              paths: "$.before, $.after",
              only_differences: true,
            },
          }),
        );
        expect(jsonbRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: 2, path1Value: { k: 1 }, path2Value: { k: 2 }, identical: false }],
        });

        const viewRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_view",
              column: "doc",
              p1: "$.flagA",
              p2: "$.flagB",
              where: "id = 3",
            },
          }),
        );
        expect(viewRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: 3, path1Value: true, path2Value: false, identical: false }],
        });

        const withoutRowidRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_kv",
              column: "payload",
              path1: "$.before",
              path2: "$.after",
            },
          }),
        );
        expect(withoutRowidRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: "row-a", path1Value: 1, path2Value: 2, identical: false }],
        });

        const dottedRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "dot.diff",
              column: "my.doc",
              paths: '["$.before","$.after"]',
            },
          }),
        );
        expect(dottedRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [
            {
              rowid: 1,
              path1Value: "alpha",
              path2Value: "beta",
              identical: false,
            },
          ],
        });

        // Attached DB via explicit schema / database aliases + null optional params
        const auxRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              schema: "aux_diff",
              table: "aux_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: null,
              whereClause: null,
              limit: null,
              offset: null,
              onlyDifferences: null,
              paths: null,
            },
          }),
        );
        expect(auxRes).toMatchObject({
          success: true,
          rowCount: 2,
        });

        const auxDotRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              db: "aux_diff",
              table: "aux.dot_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
          }),
        );
        expect(auxDotRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: 1, path1Value: "x", path2Value: "y", identical: false }],
        });

        // Combined SQL string `filter` + `where` preserves both conditions instead of overwriting
        const combinedSqlRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              filter: "WHERE id > 1",
              where: "WHERE id < 4",
            },
          }),
        );
        expect(combinedSqlRes).toMatchObject({
          success: true,
          rowCount: 2,
          diffs: [
            { rowid: 2, identical: false },
            { rowid: 3, identical: true },
          ],
        });

        // Safe integer MAX_SAFE_INTEGER offset succeeds cleanly for both onlyDifferences modes
        for (const onlyDiffFlag of [false, true]) {
          const maxOffsetRes = extractToolPayload(
            await mcp.client.callTool({
              name: "sqlite_json_diff",
              arguments: {
                table: "diff_docs",
                column: "doc",
                path1: "$.before",
                path2: "$.after",
                offset: Number.MAX_SAFE_INTEGER,
                onlyDifferences: onlyDiffFlag,
              },
            }),
          );
          expect(maxOffsetRes).toMatchObject({
            success: true,
            rowCount: 0,
            diffs: [],
          });
        }

        // 3. Structured domain & validation errors over MCP (must NOT leak raw SDK -32602 frames)
        const negativeCases: {
          label: string;
          args: Record<string, unknown>;
          code: string;
        }[] = [
          { label: "empty {}", args: {}, code: "VALIDATION_ERROR" },
          {
            label: "limit: 0",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              limit: 0,
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "offset: -1",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              offset: -1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "limit float",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              limit: 1.5,
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "empty conditions",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: [],
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "blank whereClause",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "paths len 1",
            args: {
              table: "diff_docs",
              column: "doc",
              paths: ["$.before"],
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "blank schema",
            args: {
              schema: "   ",
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "missing table",
            args: {
              table: "nonexistent_tbl",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            label: "missing column",
            args: {
              table: "diff_docs",
              column: "missing_col",
              path1: "$.before",
              path2: "$.after",
            },
            code: "COLUMN_NOT_FOUND",
          },
          {
            label: "rowid on WITHOUT ROWID",
            args: {
              table: "diff_kv",
              column: "payload",
              path1: "$.before",
              path2: "$.after",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
            code: "COLUMN_NOT_FOUND",
          },
          {
            label: "wildcard json path",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$[*]",
              path2: "$.after",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            label: "no dollar json path",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "before",
              path2: "$.after",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            label: "unsafe whereClause",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              whereClause: "1=1; DROP TABLE diff_docs",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            label: "malformed json",
            args: {
              table: "bad_json_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "MALFORMED_JSON",
          },
          {
            label: "direct MCP rejects shifted dotted table.column",
            args: {
              table: "diff_docs.doc",
              column: "$.before",
              path1: "$.after",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "direct MCP rejects omitted-column dotted table.column",
            args: {
              table: "diff_docs.doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "direct MCP rejects swapped table.main",
            args: {
              table: "diff_docs.main",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            label: "direct MCP rejects swapped schema+main",
            args: {
              schema: "diff_docs",
              table: "main",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            label: "unsafe whereClause not masked by SQL conditions",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: "id > 1",
              whereClause: "1=1; DROP TABLE diff_docs",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            label: "blank whereClause not masked by SQL conditions",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: "id > 1",
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "unbalanced parens across conditions + whereClause",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: "id < 4)",
              whereClause: "(id > 1",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          {
            label: "offset exceeding MAX_SAFE_INTEGER",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              offset: Number.MAX_SAFE_INTEGER + 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "bare WHERE in whereClause",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              whereClause: "WHERE",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "bare WHERE in conditions",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: "WHERE",
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "forbidden constructor key in condition value",
            args: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: [{ column: "id", operator: "=", value: { constructor: 1 } }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            label: "blank canonical schema not masked by db alias",
            args: {
              schema: "",
              db: "main",
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            code: "VALIDATION_ERROR",
          },
        ];

        for (const tc of negativeCases) {
          const callRes = await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: tc.args,
          });
          expect(callRes.isError ?? false, `${tc.label} isError`).toBe(false);
          const payload = extractToolPayload(callRes);
          expect(payload["success"], `${tc.label} success`).toBe(false);
          expect(payload["code"], `${tc.label} code`).toBe(tc.code);
          expect(String(payload["error"] ?? "")).not.toMatch(/received symbol/i);
          expect(typeof payload["recoverable"], `${tc.label} recoverable`).toBe(
            "boolean",
          );
        }

        // Direct MCP registration rejects Code Mode string/array/numeric-bool coercions cleanly
        for (const regReject of [
          {
            table: ["diff_docs"],
            column: "doc",
            path1: "$.before",
            path2: "$.after",
          },
          {
            table: "diff_docs",
            column: "doc",
            path1: "$.before",
            path2: "$.after",
            limit: "10",
          },
          {
            table: "diff_docs",
            column: "doc",
            path1: "$.before",
            path2: "$.after",
            onlyDifferences: "true",
          },
          {
            table: "diff_docs",
            column: "doc",
            path1: "$.before",
            path2: "$.after",
            onlyDifferences: 1,
          },
        ]) {
          const regCallRes = await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: regReject,
          });
          expect(regCallRes.isError).toBe(true);
        }

        // where object polymorphism works on Direct MCP
        const whereObjRes = extractToolPayload(
          await mcp.client.callTool({
            name: "sqlite_json_diff",
            arguments: {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              where: { id: 2 },
            },
          }),
        );
        expect(whereObjRes).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: 2, identical: false }],
        });

        // 4. Genuine unknown key still rejected by MCP .strict() registration
        const unknownKeyRes = await mcp.client.callTool({
          name: "sqlite_json_diff",
          arguments: {
            table: "diff_docs",
            column: "doc",
            path1: "$.before",
            path2: "$.after",
            bogusUnknownKey: 123,
          },
        });
        expect(unknownKeyRes.isError).toBe(true);

        // 5. Code Mode parity (positional, Set paths, schema-first & swapped attached DB, table.column)
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmPos = expectRecord(
          await api.json.diff(
            "diff_docs",
            "doc",
            "$.before",
            "$.after",
            { id: 2 },
            true,
            5,
            0,
          ),
        );
        expect(cmPos["rowCount"]).toBe(1);

        const cmSchemaFirst = expectRecord(
          await api.json.diff(
            "aux_diff",
            "aux_docs",
            "doc",
            new Set(["$.before", "$.after"]),
          ),
        );
        expect(cmSchemaFirst["rowCount"]).toBe(2);

        const cmSwappedDotted = expectRecord(
          await api.json.diff("aux.dot_docs", "aux_diff", "doc", [
            "$.before",
            "$.after",
          ]),
        );
        expect(cmSwappedDotted).toMatchObject({
          success: true,
          rowCount: 1,
          diffs: [{ rowid: 1, path1Value: "x", path2Value: "y", identical: false }],
        });

        const cmDottedCol = expectRecord(
          await api.json.diff("diff_docs.doc", "$.before", "$.after", true),
        );
        expect(cmDottedCol["rowCount"]).toBe(2);

        const cmCombinedWhere = expectRecord(
          await api.json.diff("diff_docs", "doc", "$.before", "$.after", {
            conditions: "id > 1",
            whereClause: "id < 4",
          }),
        );
        expect(cmCombinedWhere["rowCount"]).toBe(2);

        // 6. Direct handler vs isCodeMode: true gating for tuples, Maps, dotted table.column, and swapped schemas
        const diffTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_json_diff");
        expect(diffTool).toBeDefined();
        const directCtx: RequestContext = {
          timestamp: new Date(),
          requestId: `diff-direct-${backend}`,
        };
        const cmCtx: RequestContext = { ...directCtx, isCodeMode: true };
        if (diffTool) {
          for (const gatedCase of [
            ["diff_docs", "doc", "$.before", "$.after"],
            new Map<string, unknown>([
              ["table", "diff_docs"],
              ["column", "doc"],
              ["path1", "$.before"],
              ["path2", "$.after"],
            ]),
            {
              table: ["aux_diff", "aux_docs"],
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: new Map<string, unknown>([["id", 2]]),
            },
            {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              conditions: new Set([{ column: "id", operator: "=", value: 2 }]),
            },
            {
              schema: "diff_docs",
              table: "main",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            {
              table: "diff_docs.main",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
            },
            {
              table: "diff_docs.doc",
              column: "$.before",
              path1: "$.after",
            },
            {
              table: "diff_docs.doc",
              path1: "$.before",
              path2: "$.after",
            },
          ]) {
            expect(
              await diffTool.handler(gatedCase, directCtx),
              `direct reject: ${JSON.stringify(gatedCase)}`,
            ).toMatchObject({ success: false });
            expect(
              await diffTool.handler(gatedCase, cmCtx),
              `code mode accept: ${JSON.stringify(gatedCase)}`,
            ).toMatchObject({ success: true });
          }

          // Code Mode pre-unwrap forbidden own-key check & strict scalar coercion gating
          for (const cmScalarGated of [
            {
              table: ["diff_docs"],
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              limit: "2",
              onlyDifferences: "true",
            },
            {
              table: "diff_docs",
              column: "doc",
              paths: new Set(["$.before", "$.after"]),
              onlyDifferences: 1n,
              offset: 0n,
            },
          ]) {
            const directRes = (await diffTool.handler(
              cmScalarGated,
              directCtx,
            )) as Record<string, unknown>;
            expect(directRes["success"]).toBe(false);
            expect(directRes["code"]).toBe("VALIDATION_ERROR");
            expect(
              await diffTool.handler(cmScalarGated, cmCtx),
            ).toMatchObject({ success: true });
          }

          const forbiddenTuple = Object.assign(
            ["diff_docs", "doc", "$.before", "$.after"],
            { constructor: 1 },
          );
          for (const badForbidden of [
            { constructor: 1 },
            { prototype: 1 },
            {
              table: "diff_docs",
              column: "doc",
              path1: "$.before",
              path2: "$.after",
              constructor: 1,
            },
            forbiddenTuple,
          ]) {
            for (const ctxMode of [directCtx, cmCtx]) {
              const res = (await diffTool.handler(
                badForbidden,
                ctxMode,
              )) as Record<string, unknown>;
              expect(res["success"]).toBe(false);
              expect(res["code"]).toBe("VALIDATION_ERROR");
              expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
            }
          }
        }
      } finally {
        await mcp.close();
        await cleanup();
      }
    });
  },
);
