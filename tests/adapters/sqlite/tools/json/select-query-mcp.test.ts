/**
 * Dual-schema MCP registration, preprocessing edge cases, E2E InMemoryTransport,
 * Native/WASM backend parity, and Code Mode tests for `sqlite_json_select` and
 * `sqlite_json_query`.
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
import {
  JsonSelectSchema,
  JsonSelectValidationSchema,
  JsonSelectCodeModeValidationSchema,
  JsonQuerySchema,
  JsonQueryValidationSchema,
  JsonQueryCodeModeValidationSchema,
  preprocessJsonSelectDirectInput,
  preprocessJsonQueryDirectInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import { INVALID_JSON_CORE_INPUT } from "../../../../../src/adapters/sqlite/schemas/json/core-preprocess.js";
import {
  preprocessJsonSelectInput,
  preprocessJsonQueryInput,
} from "../../../../../src/adapters/sqlite/schemas/json/select-query-preprocess.js";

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
    name: "json-part2-mcp-test",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  adapter.registerTools(server, parseToolFilter("json"));

  const client = new Client({ name: "json-part2-client", version: "1.0.0" });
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

describe("sqlite_json_select & sqlite_json_query Dual-Schema & MCP Parity", () => {
  afterEach(() => {
    clearToolScopes();
  });

  describe("Registration JSON Schema Contract (tools/list)", () => {
    it("exports pure .strict() ZodObjects without defaults or null anyOf", () => {
      for (const [name, schema] of [
        ["JsonSelectSchema", JsonSelectSchema],
        ["JsonQuerySchema", JsonQuerySchema],
      ] as const) {
        expect(
          schema instanceof z.ZodObject,
          `${name} must be a top-level ZodObject`,
        ).toBe(true);
        const jsonSchema = z.toJSONSchema(schema);
        expect(jsonSchema["additionalProperties"]).toBe(false);
        expect(isRecord(jsonSchema["properties"])).toBe(true);
        const props = jsonSchema["properties"];
        if (isRecord(props)) {
          for (const [propName, propDef] of Object.entries(props)) {
            expect(isRecord(propDef)).toBe(true);
            if (isRecord(propDef)) {
              expect(
                typeof propDef["description"],
                `${name}.${propName} missing description`,
              ).toBe("string");
              expect(
                String(propDef["description"]).trim().length,
                `${name}.${propName} empty description`,
              ).toBeGreaterThan(0);
              expect(
                "default" in propDef,
                `${name}.${propName} must not emit default in registration schema`,
              ).toBe(false);
              expect(
                JSON.stringify(propDef),
                `${name}.${propName} must not emit null type in JSON Schema`,
              ).not.toContain('"type":"null"');
            }
          }
        }
      }
    });

    it("exposes documented aliases on JsonSelectSchema and JsonQuerySchema", () => {
      const selectKeys = Object.keys(JsonSelectSchema.shape);
      expect(selectKeys).toEqual(
        expect.arrayContaining([
          "table",
          "tableName",
          "table_name",
          "name",
          "tbl",
          "schema",
          "database",
          "db",
          "alias",
          "column",
          "columnName",
          "col",
          "paths",
          "path",
          "selectPaths",
          "selectPath",
          "keys",
          "conditions",
          "condition",
          "filter",
          "whereClause",
          "where",
          "limit",
          "maxResults",
          "maxRows",
          "topK",
          "offset",
          "skip",
          "pageOffset",
        ]),
      );

      const queryKeys = Object.keys(JsonQuerySchema.shape);
      expect(queryKeys).toEqual(
        expect.arrayContaining([
          "table",
          "tableName",
          "schema",
          "column",
          "col",
          "filterPaths",
          "filters",
          "filter_paths",
          "selectPaths",
          "paths",
          "path",
          "selectPath",
          "conditions",
          "condition",
          "filter",
          "whereClause",
          "where",
          "limit",
          "maxResults",
          "offset",
          "skip",
        ]),
      );
    });
  });

  describe("Preprocessor & Validation Edge Cases", () => {
    it("rejects non-plain top-level values, prototypes, cycles, and own __proto__/constructor/prototype without symbol leaks", () => {
      class CustomBox {
        table = "docs";
        column = "doc";
      }
      const symObj: Record<string | symbol, unknown> = {
        table: "docs",
        column: "doc",
        [Symbol("k")]: 1,
      };
      const cyclicTop: Record<string, unknown> = {
        table: "docs",
        column: "doc",
      };
      cyclicTop["self"] = cyclicTop;
      const cyclicFilter: Record<string, unknown> = { a: 1 };
      cyclicFilter["self"] = cyclicFilter;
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
      const protoPayload: unknown = JSON.parse(
        '{"table":"docs","column":"doc","__proto__":{"polluted":true}}',
      );
      const nestedFilterProto: unknown = JSON.parse(
        '{"table":"docs","column":"doc","filterPaths":{"$.a":{"__proto__":{"bad":1}}}}',
      );

      for (const badTop of [
        null,
        undefined,
        [],
        "str",
        42,
        new Date(),
        /rx/,
        new Error("boom"),
        new URL("https://example.com"),
        new Set(["docs"]),
        new Map([["table", "docs"]]),
        new CustomBox(),
        symObj,
        cyclicTop,
        nonEnumProto,
        nonEnumCtor,
        nonEnumPrototype,
        protoPayload,
        { table: "docs", column: "doc", constructor: 1 },
        { table: "docs", column: "doc", prototype: 1 },
      ]) {
        expect(preprocessJsonSelectInput(badTop)).toBe(INVALID_JSON_CORE_INPUT);
        expect(preprocessJsonQueryInput(badTop)).toBe(INVALID_JSON_CORE_INPUT);
        expect(preprocessJsonSelectDirectInput(badTop)).toBe(
          INVALID_JSON_CORE_INPUT,
        );
        expect(preprocessJsonQueryDirectInput(badTop)).toBe(
          INVALID_JSON_CORE_INPUT,
        );
        for (const schema of [
          JsonSelectValidationSchema,
          JsonQueryValidationSchema,
          JsonSelectCodeModeValidationSchema,
          JsonQueryCodeModeValidationSchema,
        ]) {
          const parsed = schema.safeParse(badTop);
          expect(parsed.success).toBe(false);
          if (!parsed.success) {
            expect(
              parsed.error.issues.map((i) => i.message).join("; "),
            ).not.toMatch(/received symbol/i);
          }
        }
      }

      for (const badQueryOnly of [
        nestedFilterProto,
        { table: "docs", column: "doc", filterPaths: { "$.a": cyclicFilter } },
        { table: "docs", column: "doc", filterPaths: { "$.a": { constructor: 1 } } },
        { table: "docs", column: "doc", filterPaths: { "$.a": { prototype: 1 } } },
      ]) {
        const res = JsonQueryValidationSchema.safeParse(badQueryOnly);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }

      const withUnknown = preprocessJsonSelectInput({
        table: "docs",
        column: "doc",
        unknownParam: 123,
      });
      expect(withUnknown).not.toBe(INVALID_JSON_CORE_INPUT);
      const unknownParsed = JsonSelectValidationSchema.safeParse(withUnknown);
      expect(unknownParsed.success).toBe(false);
    });

    it("resolves canonical precedence, gates Code Mode coercions, strips leading WHERE, and rejects blank canonical overrides", () => {
      const directAliased = preprocessJsonSelectDirectInput({
        table: null,
        tableName: "docs",
        col: "doc",
        selectPath: "$.title",
        where: "WHERE id > 0",
        maxResults: 5,
        skip: 2,
      });
      expect(preprocessJsonSelectDirectInput(directAliased)).toEqual(
        directAliased,
      );
      expect(JsonSelectValidationSchema.parse(directAliased)).toEqual({
        table: "docs",
        column: "doc",
        paths: ["$.title"],
        whereClause: "id > 0",
        limit: 5,
        offset: 2,
      });

      const cmAliased = {
        table: null,
        tableName: ["docs"],
        col: new Set(["doc"]),
        selectPath: "$.title",
        where: "id > 0",
        maxResults: "5",
        skip: 2n,
      };
      expect(JsonSelectSchema.safeParse(cmAliased).success).toBe(false);
      expect(JsonSelectValidationSchema.safeParse(cmAliased).success).toBe(
        false,
      );
      expect(JsonSelectCodeModeValidationSchema.parse(cmAliased)).toEqual({
        table: "docs",
        column: "doc",
        paths: ["$.title"],
        whereClause: "id > 0",
        limit: 5,
        offset: 2,
      });

      for (const blankOverride of [
        { table: "", tableName: "docs", column: "doc" },
        { table: "   ", tbl: "docs", column: "doc" },
        { table: "docs", schema: "   ", db: "main", column: "doc" },
        { table: "docs", column: "", col: "doc" },
        { table: "docs", column: "doc", paths: "", path: "$.title" },
        { table: "docs", column: "doc", conditions: [], filter: { id: 1 } },
        { table: "docs", column: "doc", conditions: {}, filter: { id: 1 } },
        { table: "docs", column: "doc", whereClause: "", where: "id = 1" },
        { table: "docs", column: "doc", whereClause: "WHERE" },
        { table: "docs", column: "doc", conditions: "WHERE" },
        { table: "docs", column: "doc", conditions: "WHERE", whereClause: "id > 0" },
      ]) {
        expect(
          JsonSelectValidationSchema.safeParse(blankOverride).success,
          JSON.stringify(blankOverride),
        ).toBe(false);
        expect(
          JsonSelectCodeModeValidationSchema.safeParse(blankOverride).success,
          `cm ${JSON.stringify(blankOverride)}`,
        ).toBe(false);
      }
      expect(
        JsonQueryValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          selectPaths: "",
          path: "$.title",
        }).success,
      ).toBe(false);

      expect(
        JsonSelectValidationSchema.parse({
          table: "docs",
          column: "doc",
          conditions: "WHERE id > 1",
          whereClause: "WHERE id < 5",
        }).whereClause,
      ).toBe("(id < 5) AND (id > 1)");

      const canonicalWins = preprocessJsonQueryInput({
        table: "canonical_tbl",
        tableName: "alias_tbl",
        column: "doc",
        filters: { "$.a": 1 },
        paths: ["$.a"],
        limit: -0,
        offset: -0,
      });
      expect(canonicalWins).not.toBe(INVALID_JSON_CORE_INPUT);
      if (canonicalWins !== INVALID_JSON_CORE_INPUT) {
        expect(canonicalWins["table"]).toBe("canonical_tbl");
      }
      expect(JsonQueryValidationSchema.safeParse(canonicalWins).success).toBe(
        false,
      );

      for (const badLimit of [0, -1, 10001, 2.5, "5", "0x02", "", "   ", NaN]) {
        expect(
          JsonSelectValidationSchema.safeParse({
            table: "docs",
            column: "doc",
            limit: badLimit,
          }).success,
        ).toBe(false);
      }

      for (const badOffset of [-1, 1.5, "2", "0x01", "", NaN, 2n ** 60n]) {
        expect(
          JsonSelectValidationSchema.safeParse({
            table: "docs",
            column: "doc",
            offset: badOffset,
          }).success,
        ).toBe(false);
      }
    });

    it("rejects dirty containers and non-plain prototypes without leaking received symbol in registration or validation", () => {
      for (const badPaths of [
        new Date(),
        /rx/,
        new Set(["$.a"]),
        { a: 1 },
        123,
        ["a", 2],
        "",
        "   ",
      ]) {
        const reg = JsonSelectSchema.safeParse({
          table: "docs",
          column: "doc",
          paths: badPaths,
        });
        if (!reg.success) {
          expect(reg.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
        const val = JsonSelectValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          paths: badPaths,
        });
        expect(val.success).toBe(false);
        if (!val.success) {
          expect(val.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }

      const tooManyPaths = Array.from({ length: 101 }, (_, i) => `$.k${i}`);
      expect(
        JsonSelectValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          paths: tooManyPaths,
        }).success,
      ).toBe(false);

      for (const badFilterPaths of [
        new Date(),
        /rx/,
        [1, 2],
        new Set(["a"]),
        new Map([["$.a", 1]]),
        "not json",
        '{"$.a":1}',
        123,
        { "$.d": new Date() },
        { "$.u": new Uint8Array([1, 2]) },
        { "$.b": 1n },
      ]) {
        const reg = JsonQuerySchema.safeParse({
          table: "docs",
          column: "doc",
          filterPaths: badFilterPaths,
        });
        expect(reg.success, String(badFilterPaths)).toBe(false);
        if (!reg.success) {
          expect(reg.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
        const val = JsonQueryValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          filterPaths: badFilterPaths,
        });
        expect(val.success, String(badFilterPaths)).toBe(false);
        if (!val.success) {
          expect(val.error.issues.map((i) => i.message).join("; ")).not.toMatch(
            /received symbol/i,
          );
        }
      }

      for (const badCond of [[], {}, "", "   ", new Date(), 42, new Set([{ id: 1 }])]) {
        expect(
          JsonSelectValidationSchema.safeParse({
            table: "docs",
            column: "doc",
            conditions: badCond,
          }).success,
        ).toBe(false);
      }

      for (const badWhere of ["", "   ", "WHERE", 123, new Date()]) {
        expect(
          JsonQueryValidationSchema.safeParse({
            table: "docs",
            column: "doc",
            whereClause: badWhere,
          }).success,
        ).toBe(false);
      }
    });
  });

  describe.each<BackendKind>(["native", "wasm"])(
    "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
    (backend) => {
      it("enforces tools/list strictness, executes alias/dotted/filterPaths MCP calls, and matches Code Mode", async () => {
        const { adapter, cleanup } = await createBackendAdapter(backend);
        try {
          await adapter.executeWriteQuery(`
            CREATE TABLE docs (
              id INTEGER PRIMARY KEY,
              doc TEXT NOT NULL,
              tags TEXT NOT NULL
            )
          `);
          await adapter.executeWriteQuery(`
            CREATE TABLE empty_docs (id INTEGER PRIMARY KEY, doc TEXT)
          `);
          await adapter.executeWriteQuery(`
            CREATE TABLE wr_docs (id TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID
          `);
          await adapter.executeWriteQuery(`
            CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT)
          `);
          await adapter.executeWriteQuery(`
            CREATE TABLE docs_jsonb (id INTEGER PRIMARY KEY, doc BLOB)
          `);
          await adapter.executeWriteQuery(`
            INSERT INTO docs (id, doc, tags) VALUES
              (1, '{"type":"article","title":"Intro","views":1250,"nested":{"level2":"deep"}}', '["sqlite","json"]'),
              (2, '{"type":"video","title":"MCP","views":5400}', '["mcp","video"]'),
              (3, '{"type":"article","title":"Perf","views":890}', '["sqlite","perf"]')
          `);
          await adapter.executeWriteQuery(
            `INSERT INTO wr_docs (id, doc) VALUES ('k1', '{"ok":true}')`,
          );
          await adapter.executeWriteQuery(
            `INSERT INTO "dot.test" (id, "my.col") VALUES (1, '{"dotted":true,"label":"dot"}')`,
          );
          await adapter.executeWriteQuery(`
            INSERT INTO docs_jsonb (id, doc) VALUES
              (1, jsonb('{"ok":true,"disabled":false,"big":9007199254740993,"tag":"jb"}')),
              (2, NULL),
              (3, X'DEADBEEF')
          `);

          const pair = await createMcpPair(adapter);
          try {
            // 1. tools/list schema assertions
            const listRes = await pair.client.listTools();
            for (const toolName of [
              "sqlite_json_select",
              "sqlite_json_query",
            ]) {
              const toolDef = listRes.tools.find((t) => t.name === toolName);
              expect(toolDef, `${toolName} missing from tools/list`).toBeDefined();
              expect(toolDef?.inputSchema.additionalProperties).toBe(false);
              const props = toolDef?.inputSchema.properties;
              expect(isRecord(props)).toBe(true);
              if (isRecord(props)) {
                expect(JSON.stringify(props)).not.toContain('"default":');
                expect(JSON.stringify(props)).not.toContain('"type":"null"');
              }
            }

            // 2. Empty {} returns structured VALIDATION_ERROR (not raw -32602 text)
            for (const toolName of [
              "sqlite_json_select",
              "sqlite_json_query",
            ]) {
              const emptyRes = extractToolPayload(
                await pair.client.callTool({ name: toolName, arguments: {} }),
              );
              expect(emptyRes["success"]).toBe(false);
              expect(emptyRes["code"]).toBe("VALIDATION_ERROR");
            }

            // 3. Unknown parameter rejected strictly on MCP wire
            for (const toolName of [
              "sqlite_json_select",
              "sqlite_json_query",
            ]) {
              const unknownRes = extractToolPayload(
                await pair.client.callTool({
                  name: toolName,
                  arguments: {
                    table: "docs",
                    column: "doc",
                    unknownParam: 123,
                  },
                }),
              );
              expect(unknownRes["success"]).toBe(false);
              expect(unknownRes["code"]).toBe("VALIDATION_ERROR");
            }

            // Top-level own __proto__ rejected by tool handlers directly, and nested __proto__ in filterPaths rejected over MCP wire
            const filterProtoArg: unknown = JSON.parse('{"__proto__": "x"}');
            if (!isRecord(filterProtoArg)) {
              throw new Error("Expected plain record for filterProtoArg");
            }
            const wireFilterProto = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  filterPaths: filterProtoArg,
                },
              }),
            );
            expect(wireFilterProto["success"]).toBe(false);
            expect(wireFilterProto["code"]).toBe("VALIDATION_ERROR");
            expect(String(wireFilterProto["error"] ?? "")).not.toMatch(
              /received symbol/i,
            );

            for (const badWireCall of [
              {
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  filterPaths: [1, 2],
                },
              },
              {
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  paths: 123,
                },
              },
              {
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  limit: "5",
                },
              },
            ]) {
              const wireErr = extractToolPayload(
                await pair.client.callTool(badWireCall),
              );
              expect(wireErr["success"]).toBe(false);
              expect(wireErr["code"]).toBe("VALIDATION_ERROR");
              expect(String(wireErr["error"] ?? "")).not.toMatch(
                /received symbol/i,
              );
            }

            const badFilterKey = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  filterPaths: { bad_path: "x" },
                },
              }),
            );
            expect(badFilterKey["success"]).toBe(false);
            expect(badFilterKey["code"]).toBe("INVALID_JSON_PATH");

            const protoArg: unknown = JSON.parse(
              '{"table":"docs","column":"doc","__proto__":{"polluted":true}}',
            );
            for (const toolDef of adapter
              .getToolDefinitions()
              .filter(
                (t) =>
                  t.name === "sqlite_json_select" ||
                  t.name === "sqlite_json_query",
              )) {
              const handlerProtoRes = await toolDef.handler(protoArg, {
                timestamp: new Date(),
                requestId: "proto-test",
              });
              expect(isRecord(handlerProtoRes)).toBe(true);
              if (isRecord(handlerProtoRes)) {
                expect(handlerProtoRes["success"]).toBe(false);
                expect(handlerProtoRes["code"]).toBe("VALIDATION_ERROR");
              }
            }

            // 4. Aliases are preserved (never stripped) on MCP wire for sqlite_json_select
            const aliasSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  tableName: "docs",
                  columnName: "doc",
                  selectPath: "$.title",
                  where: "id >= 1",
                  maxResults: 1,
                  skip: 1,
                },
              }),
            );
            expect(aliasSelect["success"]).toBe(true);
            expect(aliasSelect["rowCount"]).toBe(1);
            expect(aliasSelect["rows"]).toEqual([{ title: "MCP" }]);

            // 5. Literal dotted identifiers & polymorphic JSON conditions on MCP wire
            const literalSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  paths: "$.title, $.nested.level2",
                  conditions: { id: 1 },
                },
              }),
            );
            expect(literalSelect["success"]).toBe(true);
            expect(literalSelect["rows"]).toEqual([
              { title: "Intro", level2: "deep" },
            ]);

            const literalDottedIdent = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "dot.test",
                  column: "my.col",
                  paths: ["$.dotted", "$.label"],
                },
              }),
            );
            expect(literalDottedIdent["success"]).toBe(true);
            expect(literalDottedIdent["rows"]).toEqual([
              { dotted: true, label: "dot" },
            ]);

            const whereObjectSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  paths: ["$.title"],
                  where: { id: 1 },
                },
              }),
            );
            expect(whereObjectSelect["success"]).toBe(true);
            expect(whereObjectSelect["rows"]).toEqual([{ title: "Intro" }]);

            const mergedWhereSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  paths: ["$.title"],
                  conditions: "WHERE id > 1",
                  whereClause: "WHERE id < 3",
                },
              }),
            );
            expect(mergedWhereSelect["success"]).toBe(true);
            expect(mergedWhereSelect["rows"]).toEqual([{ title: "MCP" }]);

            const jsonbSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "docs_jsonb",
                  column: "doc",
                  paths: ["$.ok", "$.disabled", "$.big", "$.tag"],
                },
              }),
            );
            expect(jsonbSelect["success"]).toBe(true);
            expect(jsonbSelect["rows"]).toEqual([
              {
                ok: true,
                disabled: false,
                big: "9007199254740993",
                tag: "jb",
              },
              { ok: null, disabled: null, big: null, tag: null },
              { ok: null, disabled: null, big: null, tag: null },
            ]);

            const jsonbQuery = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs_jsonb",
                  column: "doc",
                  filterPaths: { "$.ok": true, "$.disabled": false },
                  selectPaths: ["$.tag"],
                  where: [{ column: "id", operator: "=", value: 1 }],
                },
              }),
            );
            expect(jsonbQuery["success"]).toBe(true);
            expect(jsonbQuery["rows"]).toEqual([{ tag: "jb" }]);

            // 6. Nullable optional fields pass cleanly on MCP wire
            const nullableSelect = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "docs",
                  column: "doc",
                  paths: null,
                  conditions: null,
                  whereClause: null,
                  limit: 1,
                  offset: null,
                  schema: null,
                },
              }),
            );
            expect(nullableSelect["success"]).toBe(true);
            expect(nullableSelect["rowCount"]).toBe(1);

            // 7. sqlite_json_query with filterPaths ($ keys, nested object, arrays, aliases) over MCP wire
            const queryFilterDollar = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  filterPaths: { "$.type": "article", "$.views": 1250 },
                  selectPaths: ["$.title"],
                },
              }),
            );
            expect(queryFilterDollar["success"]).toBe(true);
            expect(queryFilterDollar["rowCount"]).toBe(1);
            expect(queryFilterDollar["rows"]).toEqual([{ title: "Intro" }]);

            const queryArrayAlias = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  tbl: "docs",
                  col: "tags",
                  filters: { "$": ["sqlite", "perf"] },
                  paths: "$[0]",
                  maxResults: 5,
                  skip: 0,
                },
              }),
            );
            expect(queryArrayAlias["success"]).toBe(true);
            expect(queryArrayAlias["rows"]).toEqual([{ item_0: "sqlite" }]);

            const queryNestedRoot = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  filterPaths: {
                    $: {
                      type: "video",
                      title: "MCP",
                      views: 5400,
                    },
                  },
                  selectPaths: ["$.title"],
                },
              }),
            );
            expect(queryNestedRoot["success"]).toBe(true);
            expect(queryNestedRoot["rows"]).toEqual([{ title: "MCP" }]);

            // 8. Domain & validation errors on MCP wire
            const emptyTbl = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: { table: "empty_docs", column: "doc" },
              }),
            );
            expect(emptyTbl["success"]).toBe(true);
            expect(emptyTbl["rowCount"]).toBe(0);

            const noRowidCond = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_select",
                arguments: {
                  table: "wr_docs",
                  column: "doc",
                  conditions: [{ column: "rowid", operator: "=", value: 1 }],
                },
              }),
            );
            expect(noRowidCond["success"]).toBe(false);
            expect(noRowidCond["code"]).toBe("COLUMN_NOT_FOUND");

            const badPath = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  selectPaths: ["$[*]"],
                },
              }),
            );
            expect(badPath["success"]).toBe(false);
            expect(badPath["code"]).toBe("INVALID_JSON_PATH");

            const unsafeWhere = extractToolPayload(
              await pair.client.callTool({
                name: "sqlite_json_query",
                arguments: {
                  table: "docs",
                  column: "doc",
                  whereClause: "1=1; DROP TABLE docs",
                },
              }),
            );
            expect(unsafeWhere["success"]).toBe(false);
            expect(unsafeWhere["code"]).toBe("UNSAFE_WHERE_CLAUSE");

            const wsWhereCall = await pair.client.callTool({
              name: "sqlite_json_query",
              arguments: {
                table: "docs",
                column: "doc",
                whereClause: "   ",
              },
            });
            expect(wsWhereCall.isError ?? false).toBe(false);
            const wsWhere = extractToolPayload(wsWhereCall);
            expect(wsWhere["success"]).toBe(false);
            expect(wsWhere["code"]).toBe("VALIDATION_ERROR");
            expect(typeof wsWhere["recoverable"]).toBe("boolean");

            const tooManyFilters: Record<string, unknown> = {};
            for (let i = 0; i < 51; i++) {
              tooManyFilters[`$.k${i}`] = i;
            }
            const overLimitCall = await pair.client.callTool({
              name: "sqlite_json_query",
              arguments: {
                table: "docs",
                column: "doc",
                filterPaths: tooManyFilters,
              },
            });
            expect(overLimitCall.isError ?? false).toBe(false);
            const overLimitFilters = extractToolPayload(overLimitCall);
            expect(overLimitFilters["success"]).toBe(false);
            expect(overLimitFilters["code"]).toBe("VALIDATION_ERROR");
            expect(typeof overLimitFilters["recoverable"]).toBe("boolean");

            // 8b. Domain-invalid bounds must bypass -32602 and return structured errors on MCP wire
            const tooManySelectPaths = Array.from(
              { length: 101 },
              (_, i) => `$.k${i}`,
            );
            const structuredWireCases: ReadonlyArray<{
              label: string;
              toolName: "sqlite_json_select" | "sqlite_json_query";
              args: Record<string, unknown>;
              expectedCode: string;
            }> = [
              {
                label: "select limit 0",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", limit: 0 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select limit 10001",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", limit: 10001 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select limit float",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", limit: 1.5 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select offset -1",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", offset: -1 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select conditions []",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", conditions: [] },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select conditions {}",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", conditions: {} },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select conditions blank",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", conditions: "   " },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select whereClause blank",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", whereClause: "   " },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select >100 paths",
                toolName: "sqlite_json_select",
                args: {
                  table: "docs",
                  column: "doc",
                  paths: tooManySelectPaths,
                },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select blank schema",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", schema: "   " },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select dotted table.column rejected on Direct MCP",
                toolName: "sqlite_json_select",
                args: { table: "docs.doc", paths: ["$.title"] },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select dotted table.column + path-in-column rejected",
                toolName: "sqlite_json_select",
                args: { table: "docs.doc", column: "$.title" },
                expectedCode: "TABLE_NOT_FOUND",
              },
              {
                label: "select swapped table.schema docs.main rejected",
                toolName: "sqlite_json_select",
                args: { table: "docs.main", column: "doc" },
                expectedCode: "TABLE_NOT_FOUND",
              },
              {
                label: "select swapped schema/table rejected",
                toolName: "sqlite_json_select",
                args: { schema: "docs", table: "main", column: "doc" },
                expectedCode: "TABLE_NOT_FOUND",
              },
              {
                label: "select option-object inside conditions rejected",
                toolName: "sqlite_json_select",
                args: {
                  table: "docs",
                  conditions: { column: "doc", paths: ["$.title"] },
                },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query limit 0",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", limit: 0 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query limit 10001",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", limit: 10001 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query limit float",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", limit: 1.5 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query offset -1",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", offset: -1 },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query conditions []",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", conditions: [] },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query conditions {}",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", conditions: {} },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query >100 selectPaths",
                toolName: "sqlite_json_query",
                args: {
                  table: "docs",
                  column: "doc",
                  selectPaths: tooManySelectPaths,
                },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query blank schema",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", schema: "   " },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select bare WHERE clause",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", whereClause: "WHERE" },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query bare WHERE conditions",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", conditions: "WHERE" },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "select blank paths string",
                toolName: "sqlite_json_select",
                args: { table: "docs", column: "doc", paths: "   " },
                expectedCode: "VALIDATION_ERROR",
              },
              {
                label: "query blank selectPaths string",
                toolName: "sqlite_json_query",
                args: { table: "docs", column: "doc", selectPaths: "" },
                expectedCode: "VALIDATION_ERROR",
              },
            ];

            for (const tc of structuredWireCases) {
              const callRes = await pair.client.callTool({
                name: tc.toolName,
                arguments: tc.args,
              });
              expect(callRes.isError ?? false, `${tc.label} isError`).toBe(
                false,
              );
              const payload = extractToolPayload(callRes);
              expect(payload["success"], `${tc.label} success`).toBe(false);
              expect(payload["code"], `${tc.label} code`).toBe(
                tc.expectedCode,
              );
              expect(typeof payload["recoverable"], `${tc.label} recoverable`).toBe(
                "boolean",
              );
              expect(String(payload["error"] ?? "")).not.toMatch(
                /received symbol/i,
              );
            }

            // 8c. Explicit directCtx vs cmCtx (isCodeMode: true) gating on handlers
            const directCtx = {
              timestamp: new Date(),
              requestId: "direct-ctx",
              isCodeMode: false,
            };
            const cmCtx = {
              timestamp: new Date(),
              requestId: "cm-ctx",
              isCodeMode: true,
            };
            const selectTool = adapter
              .getToolDefinitions()
              .find((t) => t.name === "sqlite_json_select");
            const queryTool = adapter
              .getToolDefinitions()
              .find((t) => t.name === "sqlite_json_query");
            expect(selectTool).toBeDefined();
            expect(queryTool).toBeDefined();
            if (!selectTool || !queryTool) {
              throw new Error("Expected sqlite_json_select and sqlite_json_query");
            }

            const gatingCases: ReadonlyArray<{
              label: string;
              tool: typeof selectTool;
              args: unknown;
            }> = [
              {
                label: "select positional tuple",
                tool: selectTool,
                args: ["docs", "doc", ["$.title"], { id: 1 }],
              },
              {
                label: "select top-level Map",
                tool: selectTool,
                args: new Map<string, unknown>([
                  ["table", "docs"],
                  ["column", "doc"],
                  ["paths", ["$.title"]],
                  ["conditions", { id: 1 }],
                ]),
              },
              {
                label: "select [schema, table] 2-tuple",
                tool: selectTool,
                args: {
                  table: ["main", "docs"],
                  column: "doc",
                  paths: ["$.title"],
                  conditions: { id: 1 },
                },
              },
              {
                label: "select Set/Map conditions and Set paths",
                tool: selectTool,
                args: {
                  table: "docs",
                  column: "doc",
                  paths: new Set(["$.title"]),
                  conditions: new Set([
                    new Map<string, unknown>([
                      ["column", "id"],
                      ["operator", "="],
                      ["value", 1],
                    ]),
                  ]),
                },
              },
              {
                label: "select swapped main/docs schema",
                tool: selectTool,
                args: {
                  schema: "docs",
                  table: "main",
                  column: "doc",
                  paths: ["$.title"],
                  conditions: { id: 1 },
                },
              },
              {
                label: "select swapped docs.main table",
                tool: selectTool,
                args: {
                  table: "docs.main",
                  column: "doc",
                  paths: ["$.title"],
                  conditions: { id: 1 },
                },
              },
              {
                label: "select option-object inside conditions",
                tool: selectTool,
                args: {
                  table: "docs",
                  conditions: { column: "doc", paths: ["$.title"], limit: 1 },
                },
              },
              {
                label: "select dotted table.column",
                tool: selectTool,
                args: {
                  table: "docs.doc",
                  paths: "$.title",
                  conditions: { id: 1 },
                },
              },
              {
                label: "query positional tuple",
                tool: queryTool,
                args: ["docs", "doc", { "$.type": "article" }, ["$.title"], 1],
              },
              {
                label: "query top-level Map and Map filterPaths",
                tool: queryTool,
                args: new Map<string, unknown>([
                  ["table", "docs"],
                  ["column", "doc"],
                  ["filterPaths", new Map<string, unknown>([["$.type", "article"]])],
                  ["selectPaths", new Set(["$.title"])],
                  ["limit", 1],
                ]),
              },
              {
                label: "query [schema, table] 2-tuple",
                tool: queryTool,
                args: {
                  table: ["main", "docs"],
                  column: "doc",
                  filterPaths: { "$.type": "article" },
                  selectPaths: ["$.title"],
                  limit: 1,
                },
              },
              {
                label: "query swapped docs.main",
                tool: queryTool,
                args: {
                  table: "docs.main",
                  column: "doc",
                  filterPaths: { "$.type": "article" },
                  selectPaths: ["$.title"],
                  limit: 1,
                },
              },
              {
                label: "query dotted table.column",
                tool: queryTool,
                args: {
                  table: "docs.doc",
                  filterPaths: { "$.type": "article" },
                  selectPaths: ["$.title"],
                  limit: 1,
                },
              },
            ];

            for (const gc of gatingCases) {
              const directOut = await gc.tool.handler(gc.args, directCtx);
              expect(isRecord(directOut), `${gc.label} direct record`).toBe(
                true,
              );
              if (isRecord(directOut)) {
                expect(directOut["success"], `${gc.label} direct fails`).toBe(
                  false,
                );
              }
              const cmOut = await gc.tool.handler(gc.args, cmCtx);
              expect(isRecord(cmOut), `${gc.label} cm record`).toBe(true);
              if (isRecord(cmOut)) {
                expect(cmOut["success"], `${gc.label} cm succeeds`).toBe(true);
              }
            }

            // 9. Code Mode API parity (positional, Set/Map, dotted, schema-qualified)
            const api = createSqliteApi(adapter.getToolDefinitions());
            const cmSelect = await api.json.select({
              table: "docs",
              column: "doc",
              paths: new Set(["$.title"]),
              conditions: "id = 2",
            });
            expect(cmSelect).toMatchObject({
              success: true,
              rowCount: 1,
              rows: [{ title: "MCP" }],
            });

            const cmPositionalSelect = await (
              api.json.select as (...args: unknown[]) => Promise<unknown>
            )("docs", "doc", ["$.title"], { id: 1 });
            expect(cmPositionalSelect).toMatchObject({
              success: true,
              rowCount: 1,
              rows: [{ title: "Intro" }],
            });

            const cmDottedSelect = await api.json.select({
              table: "dot.test",
              column: "my.col",
              paths: ["$.dotted"],
            });
            expect(cmDottedSelect).toMatchObject({
              success: true,
              rowCount: 1,
              rows: [{ dotted: true }],
            });

            const cmQuery = await api.json.query({
              table: "docs",
              column: "doc",
              filterPaths: new Map<string, unknown>([["$.type", "article"]]),
              selectPaths: ["$.title"],
              limit: 2,
              offset: 1,
            });
            expect(cmQuery).toMatchObject({
              success: true,
              rowCount: 1,
              rows: [{ title: "Perf" }],
            });

            const cmPositionalQuery = await (
              api.json.query as (...args: unknown[]) => Promise<unknown>
            )("docs", "doc", { "$.type": "video" }, ["$.title"]);
            expect(cmPositionalQuery).toMatchObject({
              success: true,
              rowCount: 1,
              rows: [{ title: "MCP" }],
            });
          } finally {
            await pair.close();
          }
        } finally {
          await cleanup();
        }
      });
    },
  );
});
