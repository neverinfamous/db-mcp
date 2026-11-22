/**
 * Transactions Group Part 4 MCP Registration & Code Mode Audit Tests
 *
 * Covers `sqlite_transaction_rollback_to`, `sqlite_transaction_execute` dual-schema
 * refactor, nested savepoint atomicity, SQL comparison operators, disconnected
 * error handling, Code Mode container/non-plain-object guards, and a full
 * 8-tool `transactions` group `McpServer` `listTools()` registration sweep.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createNativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { registerToolImpl } from "../../../../src/adapters/registration/tools.js";
import {
  ExecuteInTransactionCodeModeValidationSchema,
  ExecuteInTransactionDirectPostPreprocessSchema,
  ExecuteInTransactionSchema,
  ExecuteInTransactionValidationSchema,
  SavepointCodeModeValidationSchema,
  SavepointSchema,
  SavepointValidationSchema,
  getTransactionTools,
} from "../../../../src/adapters/sqlite-native/tools/transactions.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import type { SqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";

function getStructuredJson(result: unknown): Record<string, unknown> {
  if (typeof result !== "object" || result === null) {
    throw new Error("Expected object result from MCP tool call");
  }
  const obj = result as Record<string, unknown>;
  if (typeof obj["structuredContent"] === "object" && obj["structuredContent"] !== null) {
    return obj["structuredContent"] as Record<string, unknown>;
  }
  const content = obj["content"];
  if (Array.isArray(content) && content.length > 0) {
    const first = content[0] as Record<string, unknown> | undefined;
    if (first && typeof first["text"] === "string") {
      return JSON.parse(first["text"]) as Record<string, unknown>;
    }
  }
  throw new Error("Missing structuredContent or JSON text content in MCP tool result");
}

function getIsError(result: unknown): boolean {
  if (typeof result !== "object" || result === null) {
    return false;
  }
  return Boolean((result as Record<string, unknown>)["isError"]);
}

class CustomBox {
  readonly statements = ["SELECT 1"];
  readonly name = "sp_custom";
}

describe("Transactions Part 4 - rollback_to, execute & 8-tool MCP sweep", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let api: SqliteApi;

  beforeEach(async () => {
    adapter = createNativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL, score INTEGER NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO items (id, label, score) VALUES (1, 'alpha', 10), (2, 'beta', 20)",
    );

    mcpServer = new McpServer({ name: "db-mcp-test", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    const tools = getTransactionTools(adapter);
    for (const tool of tools) {
      registerToolImpl(adapter, mcpServer, tool);
    }

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    api = createSqliteApi(tools, adapter.createContext());
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
  });

  describe("Full 8-tool transactions group MCP registration sweep", () => {
    it("exports clean JSON Schemas with additionalProperties: false for all 8 tools", async () => {
      const listed = await client.listTools();
      const expectedNames = [
        "sqlite_transaction_begin",
        "sqlite_transaction_status",
        "sqlite_transaction_commit",
        "sqlite_transaction_rollback",
        "sqlite_transaction_savepoint",
        "sqlite_transaction_release",
        "sqlite_transaction_rollback_to",
        "sqlite_transaction_execute",
      ];
      expect(listed.tools.map((t) => t.name).sort()).toEqual(
        [...expectedNames].sort(),
      );

      const expectedProps: Record<string, string[]> = {
        sqlite_transaction_begin: [
          "mode",
          "type",
          "transactionMode",
          "transaction_mode",
          "lockMode",
          "lock_mode",
          "isolation",
          "isolationLevel",
          "isolation_level",
        ],
        sqlite_transaction_status: [],
        sqlite_transaction_commit: [],
        sqlite_transaction_rollback: [],
        sqlite_transaction_savepoint: [
          "name",
          "savepoint",
          "savepointName",
          "savepoint_name",
          "target",
          "to",
        ],
        sqlite_transaction_release: [
          "name",
          "savepoint",
          "savepointName",
          "savepoint_name",
          "target",
          "to",
        ],
        sqlite_transaction_rollback_to: [
          "name",
          "savepoint",
          "savepointName",
          "savepoint_name",
          "target",
          "to",
        ],
        sqlite_transaction_execute: [
          "statements",
          "queries",
          "sql",
          "query",
          "statement",
          "rollbackOnError",
          "rollback_on_error",
          "atomic",
          "allOrNothing",
          "all_or_nothing",
        ],
      };

      for (const tool of listed.tools) {
        const schema = tool.inputSchema as {
          type?: unknown;
          additionalProperties?: unknown;
          required?: unknown;
          properties?: Record<
            string,
            {
              description?: unknown;
              type?: unknown;
              anyOf?: unknown;
              default?: unknown;
            }
          >;
        };
        expect(schema.type).toBe("object");
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toBeUndefined();

        const props = schema.properties ?? {};
        expect(Object.keys(props).sort()).toEqual(
          [...(expectedProps[tool.name] ?? [])].sort(),
        );
        for (const propSchema of Object.values(props)) {
          expect(typeof propSchema.description).toBe("string");
          expect(String(propSchema.description).length).toBeGreaterThan(0);
          expect(propSchema.default).toBeUndefined();
          expect(JSON.stringify(propSchema)).not.toContain('"type":"null"');
        }

        if (tool.name === "sqlite_transaction_execute") {
          for (const arrayOnlyKey of ["statements", "queries"]) {
            expect(props[arrayOnlyKey]?.type).toBe("array");
          }
          for (const unionKey of ["sql", "query", "statement"]) {
            expect(props[unionKey]?.anyOf).toEqual([
              { type: "string" },
              { type: "array", items: { type: "string" } },
            ]);
          }
          for (const boolKey of [
            "rollbackOnError",
            "rollback_on_error",
            "atomic",
            "allOrNothing",
            "all_or_nothing",
          ]) {
            expect(props[boolKey]?.type).toBe("boolean");
          }
        }
      }
    });

    it("exports ExecuteInTransactionSchema and SavepointSchema with expected structure", () => {
      expect(ExecuteInTransactionSchema).toBeDefined();
      expect(SavepointSchema).toBeDefined();
    });
  });

  describe("sqlite_transaction_rollback_to", () => {
    it("rolls back intermediate writes while keeping savepoint and outer transaction active", async () => {
      await client.callTool({
        name: "sqlite_transaction_begin",
        arguments: { mode: "immediate" },
      });
      await client.callTool({
        name: "sqlite_transaction_savepoint",
        arguments: { name: "sp1" },
      });
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, label, score) VALUES (3, 'temp_one', 30)",
      );

      const rb1 = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_rollback_to",
          arguments: { name: "sp1" },
        }),
      );
      expect(rb1["success"]).toBe(true);
      expect(rb1["name"]).toBe("sp1");
      expect(rb1["savepoint"]).toBe("sp1");

      // Insert again after first rollback_to, then rollback_to a second time via alias
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, label, score) VALUES (4, 'temp_two', 40)",
      );
      const rb2 = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_rollback_to",
          arguments: { target: "sp1" },
        }),
      );
      expect(rb2["success"]).toBe(true);

      // Savepoint must still exist so releasing it succeeds
      const rel = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_release",
          arguments: { to: "sp1" },
        }),
      );
      expect(rel["success"]).toBe(true);

      await client.callTool({ name: "sqlite_transaction_commit", arguments: {} });
      const rows = await adapter.executeReadQuery("SELECT id FROM items ORDER BY id");
      expect(rows.rows?.map((r) => r["id"])).toEqual([1, 2]);
    });

    it("discards nested inner savepoints when rolling back to outer savepoint", async () => {
      await client.callTool({
        name: "sqlite_transaction_begin",
        arguments: { mode: "immediate" },
      });
      await client.callTool({
        name: "sqlite_transaction_savepoint",
        arguments: { name: "sp_outer" },
      });
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, label, score) VALUES (3, 'outer_temp', 30)",
      );
      await client.callTool({
        name: "sqlite_transaction_savepoint",
        arguments: { name: "sp_inner" },
      });
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, label, score) VALUES (4, 'inner_temp', 40)",
      );

      const rbOuter = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_rollback_to",
          arguments: { savepoint_name: "sp_outer" },
        }),
      );
      expect(rbOuter["success"]).toBe(true);

      const rbInner = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_rollback_to",
          arguments: { name: "sp_inner" },
        }),
      );
      expect(rbInner["success"]).toBe(false);
      expect(rbInner["code"]).toBe("SAVEPOINT_NOT_FOUND");

      await client.callTool({ name: "sqlite_transaction_rollback", arguments: {} });
    });

    it("supports all aliases and rejects invalid names / unknown keys / non-plain values", async () => {
      await client.callTool({ name: "sqlite_transaction_begin", arguments: {} });
      for (const aliasPayload of [
        { savepoint: "sp_a" },
        { savepointName: "sp_a" },
        { savepoint_name: "sp_a" },
        { target: "sp_a" },
        { to: "sp_a" },
      ]) {
        await client.callTool({
          name: "sqlite_transaction_savepoint",
          arguments: { name: "sp_a" },
        });
        const res = getStructuredJson(
          await client.callTool({
            name: "sqlite_transaction_rollback_to",
            arguments: aliasPayload,
          }),
        );
        expect(res["success"]).toBe(true);
        expect(res["name"]).toBe("sp_a");
      }
      await client.callTool({ name: "sqlite_transaction_rollback", arguments: {} });

      for (const badSdkArgs of [
        { name: "sp", extra: 1 },
        { name: "sp", extra: undefined },
        { name: 123 },
      ]) {
        const res = await client.callTool({
          name: "sqlite_transaction_rollback_to",
          arguments: badSdkArgs,
        });
        expect(getIsError(res)).toBe(true);
        expect(getStructuredJson(res)["code"]).toBe("VALIDATION_ERROR");
      }

      for (const badHandlerArgs of [
        {},
        { name: "" },
        { name: "   " },
        { name: '""' },
        { name: "a".repeat(256) },
        { name: "sp\0bad" },
      ]) {
        const res = getStructuredJson(
          await client.callTool({
            name: "sqlite_transaction_rollback_to",
            arguments: badHandlerArgs,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
      }

      const protoObj = Object.defineProperty({ name: "sp1" }, "__proto__", {
        value: { extra: 1 },
        enumerable: true,
      });
      expect(() => SavepointValidationSchema.parse(protoObj)).toThrow();
      expect(() => SavepointValidationSchema.parse(new Date())).toThrow();
      expect(() => SavepointValidationSchema.parse(/sp1/)).toThrow();
      expect(() => SavepointValidationSchema.parse(new CustomBox())).toThrow();
      expect(() =>
        SavepointValidationSchema.parse(Object.assign(["sp1"], { extra: 1 })),
      ).toThrow();
      expect(() =>
        SavepointValidationSchema.parse({ name: "sp1", [Symbol("x")]: 1 }),
      ).toThrow();
      expect(() =>
        SavepointValidationSchema.parse({ name: "sp1", extra: undefined }),
      ).toThrow();

      // Direct MCP rejects Code Mode containers, nested objects, and blank-primary fallback
      const directCtx: RequestContext = {
        requestId: "direct-rollback-to",
        timestamp: new Date(),
      };
      const rbTool = getTransactionTools(adapter).find(
        (t) => t.name === "sqlite_transaction_rollback_to",
      )!;
      for (const badDirect of [
        ["sp_cm"],
        new Set(["sp_cm"]),
        new Map([["name", "sp_cm"]]),
        { name: ["sp_cm"] },
        { name: { savepointName: "sp_cm" } },
        { name: "   ", savepoint: "sp_cm" },
      ]) {
        expect(SavepointValidationSchema.safeParse(badDirect).success).toBe(
          false,
        );
        expect(await rbTool.handler(badDirect, directCtx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }

      // Code Mode (isCodeMode === true) preserves those heuristics
      expect(
        SavepointCodeModeValidationSchema.parse({
          name: "   ",
          savepoint: "sp_cm",
        }),
      ).toEqual({ name: "sp_cm" });
      await client.callTool({ name: "sqlite_transaction_begin", arguments: {} });
      await client.callTool({
        name: "sqlite_transaction_savepoint",
        arguments: { name: "sp_cm" },
      });
      await expect(
        api.transactions["rollbackTo"]?.({ name: "   ", savepoint: "sp_cm" }),
      ).resolves.toMatchObject({ success: true, name: "sp_cm" });
      await client.callTool({ name: "sqlite_transaction_rollback", arguments: {} });
    });
  });

  describe("sqlite_transaction_execute", () => {
    it("supports statement and rollbackOnError aliases via MCP without default clobbering", async () => {
      // atomic: false must NOT be overwritten by default rollbackOnError: true
      const partialRes = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: {
            queries: [
              "INSERT INTO items (id, label, score) VALUES (3, 'gamma', 30)",
              "INSERT INTO missing_tbl (id) VALUES (1)",
              "INSERT INTO items (id, label, score) VALUES (4, 'delta', 40)",
            ],
            atomic: false,
          },
        }),
      );
      expect(partialRes["success"]).toBe(false);
      expect(partialRes["code"]).toBe("TRANSACTION_ERROR");
      expect(partialRes["statementsExecuted"]).toBe(3);

      const rowsAfterPartial = await adapter.executeReadQuery(
        "SELECT id FROM items ORDER BY id",
      );
      expect(rowsAfterPartial.rows?.map((r) => r["id"])).toEqual([1, 2, 3, 4]);

      // Documented Direct MCP aliases (single-string sql/query/statement, array queries, literal booleans, null primary fallback)
      for (const args of [
        { sql: "SELECT id, label FROM items WHERE score > 15 AND score < 35 ORDER BY id" },
        { query: "SELECT id FROM items WHERE id >= 2 AND id <= 3 ORDER BY id" },
        { statement: "SELECT id FROM items WHERE id <> 1 ORDER BY id" },
        { queries: ["SELECT COUNT(*) AS cnt FROM items"], allOrNothing: true },
        {
          statements: null,
          query: "SELECT COUNT(*) AS cnt FROM items",
          all_or_nothing: false,
        },
        {
          statements: ["SELECT COUNT(*) AS cnt FROM items"],
          rollback_on_error: false,
        },
      ]) {
        const res = getStructuredJson(
          await client.callTool({
            name: "sqlite_transaction_execute",
            arguments: args,
          }),
        );
        expect(res["success"]).toBe(true);
        expect(res["statementsExecuted"]).toBe(1);
      }

      // Idempotency between registration schema pre-parse and handler validation
      const preParsedSingleSql = ExecuteInTransactionSchema.parse({
        sql: "SELECT 1",
      });
      expect(preParsedSingleSql).toEqual({ sql: "SELECT 1" });
      expect(ExecuteInTransactionValidationSchema.parse(preParsedSingleSql)).toEqual({
        statements: ["SELECT 1"],
        rollbackOnError: true,
      });

      const preParsedNullAlias = ExecuteInTransactionSchema.parse({
        statements: null,
        query: "SELECT 1",
        rollbackOnError: null,
        atomic: false,
      });
      expect(preParsedNullAlias).toEqual({
        query: "SELECT 1",
        atomic: false,
      });
      expect(ExecuteInTransactionValidationSchema.parse(preParsedNullAlias)).toEqual({
        statements: ["SELECT 1"],
        rollbackOnError: false,
      });
      expect(
        ExecuteInTransactionDirectPostPreprocessSchema.safeParse({
          statements: ["SELECT 1"],
          queries: ["SELECT 2"],
        }).success,
      ).toBe(false);
    });

    it("rolls back atomically when rollbackOnError: true and preserves outer tx when nested", async () => {
      // Top-level atomic rollback
      const atomicFail = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: {
            statements: [
              "INSERT INTO items (id, label, score) VALUES (10, 'rolled_back', 100)",
              "INSERT INTO items (id, label, score) VALUES (1, 'dup_pk', 999)",
            ],
            rollbackOnError: true,
          },
        }),
      );
      expect(atomicFail["success"]).toBe(false);
      expect(atomicFail["statementsExecuted"]).toBe(2);
      const rows1 = await adapter.executeReadQuery("SELECT id FROM items ORDER BY id");
      expect(rows1.rows?.map((r) => r["id"])).toEqual([1, 2]);

      // Nested inside active outer transaction
      await client.callTool({ name: "sqlite_transaction_begin", arguments: {} });
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, label, score) VALUES (5, 'outer_kept', 50)",
      );

      const nestedFail = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: {
            statements: [
              "INSERT INTO items (id, label, score) VALUES (6, 'inner_rolled_back', 60)",
              "INVALID SQL SYNTAX",
            ],
          },
        }),
      );
      expect(nestedFail["success"]).toBe(false);
      expect(String(nestedFail["message"])).toContain("Savepoint rolled back:");

      const statusMid = getStructuredJson(
        await client.callTool({ name: "sqlite_transaction_status", arguments: {} }),
      );
      expect(statusMid["active"]).toBe(true);

      await client.callTool({ name: "sqlite_transaction_commit", arguments: {} });
      const rows2 = await adapter.executeReadQuery("SELECT id FROM items ORDER BY id");
      expect(rows2.rows?.map((r) => r["id"])).toEqual([1, 2, 5]);
    });

    it("handles SQLite OR ROLLBACK auto-abort inside nested savepoint", async () => {
      await client.callTool({ name: "sqlite_transaction_begin", arguments: {} });
      const abortRes = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: {
            statements: [
              "INSERT OR ROLLBACK INTO items (id, label, score) VALUES (1, 'dup', 99)",
              "SELECT 1",
            ],
            rollbackOnError: false,
          },
        }),
      );
      expect(abortRes["success"]).toBe(false);
      expect(abortRes["code"]).toBe("TRANSACTION_ABORTED");
      expect(adapter.getDatabase().inTransaction).toBe(false);
    });

    it("truncates >50 rows per result and >50 statement results", async () => {
      const bigRead = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: {
            sql: "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq LIMIT 60) SELECT n FROM seq",
          },
        }),
      );
      expect(bigRead["success"]).toBe(true);
      const firstResult = (bigRead["results"] as Record<string, unknown>[])[0] ?? {};
      expect(firstResult["rowCount"]).toBe(60);
      expect((firstResult["rows"] as unknown[]).length).toBe(50);
      expect(String(firstResult["error"])).toContain("Result truncated to 50 rows");

      const manyStmts = Array.from({ length: 55 }, (_, i) => `SELECT ${i + 1} AS v`);
      const manyRes = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: { statements: manyStmts },
        }),
      );
      expect(manyRes["success"]).toBe(true);
      expect(manyRes["statementsExecuted"]).toBe(55);
      const manyResults = manyRes["results"] as Record<string, unknown>[];
      expect(manyResults.length).toBe(51);
      expect(manyResults[50]?.["statement"]).toBe("TRUNCATED");
    });

    it("rejects empty, blank, tx-control, stacked, and malformed inputs cleanly", async () => {
      // Schema-level rejections via MCP callTool (including Code Mode coercions rejected in Direct MCP)
      for (const badSdkArgs of [
        { statements: [123] },
        { statements: 123 },
        { statements: "[]" },
        { queries: '["SELECT 1"]', allOrNothing: "yes" },
        { statements: ["SELECT 1"], rollbackOnError: "maybe" },
        { statements: ["SELECT 1"], rollback_on_error: "false" },
        { statements: ["SELECT 1"], all_or_nothing: 0 },
        { statements: ["SELECT 1"], rollbackOnError: "   " },
        { statements: ["SELECT 1"], extra: 1 },
        { statements: ["SELECT 1"], extra: undefined },
      ]) {
        const res = await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: badSdkArgs,
        });
        expect(getIsError(res)).toBe(true);
        expect(getStructuredJson(res)["code"]).toBe("VALIDATION_ERROR");
      }

      // Handler-level rejections (including blank-primary fallbacks staying literal in Direct MCP)
      for (const [args, expectedCode] of [
        [{}, "VALIDATION_ERROR"],
        [{ statements: [] }, "VALIDATION_ERROR"],
        [{ statements: [], queries: ["SELECT 1"] }, "VALIDATION_ERROR"],
        [{ statements: null }, "VALIDATION_ERROR"],
        [{ statements: ["   "] }, "EMPTY_STATEMENT"],
        [{ statements: ["   "], query: ["SELECT 1"] }, "EMPTY_STATEMENT"],
        [{ statements: ["-- comment only;"] }, "EMPTY_STATEMENT"],
        [{ statements: ["/* block */ ;;"] }, "EMPTY_STATEMENT"],
        [{ statements: ["BEGIN IMMEDIATE"] }, "VALIDATION_ERROR"],
        [{ statements: ["-- lead\nSAVEPOINT sp"] }, "VALIDATION_ERROR"],
        [{ statements: ["COMMIT"] }, "VALIDATION_ERROR"],
        [{ statements: ["ROLLBACK"] }, "VALIDATION_ERROR"],
        [{ statements: ["RELEASE sp"] }, "VALIDATION_ERROR"],
        [{ statements: ["END"] }, "VALIDATION_ERROR"],
        [{ statements: ["SELECT 1; SELECT 2"] }, "DB_DANGEROUS_PATTERN"],
      ] as const) {
        const res = getStructuredJson(
          await client.callTool({
            name: "sqlite_transaction_execute",
            arguments: args,
          }),
        );
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe(expectedCode);
        expect(res["statementsExecuted"]).toBe(0);
      }
    });

    it("rejects non-plain JS objects, dirty containers, Symbol keys, and own __proto__ in direct & Code Mode", async () => {
      const dirtyArray = Object.assign(["SELECT 1"], { extra: 1 });
      const dirtySet = Object.assign(new Set(["SELECT 1"]), { extra: 1 });
      const dirtyMap = Object.assign(new Map([["statements", ["SELECT 1"]]]), {
        extra: 1,
      });
      const protoPayload = Object.defineProperty(
        { statements: ["SELECT 1"] },
        "__proto__",
        { value: { extra: 1 }, enumerable: true },
      );
      const constructorPayload = Object.defineProperty(
        { statements: ["SELECT 1"] },
        "constructor",
        { value: { extra: 1 }, enumerable: true },
      );
      const prototypePayload = Object.defineProperty(
        { statements: ["SELECT 1"] },
        "prototype",
        { value: { extra: 1 }, enumerable: true },
      );
      const cyclicPayload: Record<string, unknown> = { statements: ["SELECT 1"] };
      cyclicPayload["self"] = cyclicPayload;
      const sparseArray = new Array<string>(2);
      sparseArray[1] = "SELECT 1";

      for (const badInput of [
        new Date(),
        /select/,
        new Uint8Array([1, 2]),
        new ArrayBuffer(8),
        new DataView(new ArrayBuffer(4)),
        new CustomBox(),
        dirtyArray,
        dirtySet,
        dirtyMap,
        { statements: ["SELECT 1"], [Symbol("x")]: 1 },
        { statements: [new Date()] },
        { statements: sparseArray },
        sparseArray,
        { statements: ["SELECT 1"], extra: undefined },
        new Map([[Symbol("x"), ["SELECT 1"]]]),
        new Map([[{}, ["SELECT 1"]]]),
        new Map([["__proto__", {}]]),
        new Map([["constructor", {}]]),
        new Map([["prototype", {}]]),
        new Map<string, unknown>([
          ["statements", ["SELECT 1"]],
          ["extra", undefined],
        ]),
        protoPayload,
        constructorPayload,
        prototypePayload,
        cyclicPayload,
      ]) {
        const directParsed = ExecuteInTransactionValidationSchema.safeParse(badInput);
        expect(directParsed.success).toBe(false);
        if (!directParsed.success) {
          expect(directParsed.error.issues[0]?.message ?? "").not.toMatch(/received symbol/i);
        }
        const cmParsed = ExecuteInTransactionCodeModeValidationSchema.safeParse(badInput);
        expect(cmParsed.success).toBe(false);
        if (!cmParsed.success) {
          expect(cmParsed.error.issues[0]?.message ?? "").not.toMatch(/received symbol/i);
        }
        const apiRes = (await api.transactions.execute(badInput)) as Record<string, unknown>;
        expect(apiRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          statementsExecuted: 0,
          results: [],
        });
        expect(String(apiRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Direct MCP rejects Code Mode containers, positional inputs, JSON strings, and boolean coercions
      const directCtx: RequestContext = {
        requestId: "direct-execute",
        timestamp: new Date(),
      };
      const execTool = getTransactionTools(adapter).find(
        (t) => t.name === "sqlite_transaction_execute",
      )!;
      for (const directRejected of [
        null,
        "SELECT 1",
        ["SELECT 1"],
        new Set(["SELECT 1"]),
        new Map([["statements", ["SELECT 1"]]]),
        { statements: new Set(["SELECT 1"]) },
        { statements: [["SELECT 1"]] },
        { statements: "[]" },
        { queries: '["SELECT 1"]' },
        { statements: ["SELECT 1"], rollbackOnError: "yes" },
        { statements: ["SELECT 1"], rollback_on_error: '"false"' },
        { statements: ["SELECT 1"], allOrNothing: 0 },
        { statements: ["SELECT 1"], atomic: 0n },
        { statements: ["SELECT 1"], rollbackOnError: [true] },
        { statements: ["SELECT 1"], rollbackOnError: "   ", atomic: false },
        { statements: ["SELECT 1"], extra: undefined },
      ]) {
        const directParsed = ExecuteInTransactionValidationSchema.safeParse(directRejected);
        expect(directParsed.success).toBe(false);
        if (!directParsed.success) {
          expect(directParsed.error.issues[0]?.message ?? "").not.toMatch(/received symbol/i);
        }
        const directRes = (await execTool.handler(directRejected, directCtx)) as Record<string, unknown>;
        expect(directRes).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          statementsExecuted: 0,
          results: [],
        });
        expect(String(directRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      // Multi-arg Code Mode must also preserve and reject non-plain / dirty args
      await expect(
        api.transactions.execute(["SELECT 1"], new Date()),
      ).resolves.toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      await expect(
        api.transactions.execute(dirtySet, false),
      ).resolves.toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      // Code Mode valid Map, Set, JSON-string, boolean-coercion, and blank-fallback calls
      const mapResult = (await api.transactions.execute(
        new Map<string, unknown>([
          ["queries", ["SELECT COUNT(*) AS cnt FROM items"]],
          ["atomic", "yes"],
        ]),
      )) as Record<string, unknown>;
      expect(mapResult["success"]).toBe(true);
      expect(mapResult["statementsExecuted"]).toBe(1);

      expect(
        ExecuteInTransactionCodeModeValidationSchema.parse({
          statements: "   ",
          queries: '["SELECT 1"]',
          rollbackOnError: "   ",
          all_or_nothing: 0,
        }),
      ).toEqual({
        statements: ["SELECT 1"],
        rollbackOnError: false,
      });
    });

    it("returns structured DB_NOT_CONNECTED error when adapter is disconnected", async () => {
      await adapter.disconnect();
      const res = getStructuredJson(
        await client.callTool({
          name: "sqlite_transaction_execute",
          arguments: { statements: ["SELECT 1"] },
        }),
      );
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("DB_NOT_CONNECTED");
      expect(res["statementsExecuted"]).toBe(0);
      expect(res["results"]).toEqual([]);
      expect(String(res["message"])).toContain("Transaction failed to start:");
    });
  });
});
