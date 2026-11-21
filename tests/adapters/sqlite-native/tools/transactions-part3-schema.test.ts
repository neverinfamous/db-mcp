/**
 * Regression & Contract Suite for `sqlite_transaction_savepoint` and
 * `sqlite_transaction_release` (Dual Schema, Aliases, SQLite Semantics,
 * Domain Errors, & Boundary Validation).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  TransactionReleaseOutputSchema,
  TransactionSavepointOutputSchema,
} from "../../../../src/adapters/sqlite/schemas/native.js";
import {
  SAVEPOINT_ALIAS_KEYS,
  SavepointCodeModeValidationSchema,
  SavepointPostPreprocessSchema,
  SavepointSchema,
  SavepointValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/transaction-schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { ToolDefinition, ToolFilterConfig } from "../../../../src/types/index.js";

class CustomSavepointContainer {
  readonly name = "sp_custom";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonRecord(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isPlainRecord(parsed)) {
    throw new Error(`Expected JSON object payload, received: ${text}`);
  }
  return parsed;
}

function extractMcpToolPayload(
  rawResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (
    "structuredContent" in rawResult &&
    isPlainRecord(rawResult.structuredContent)
  ) {
    return rawResult.structuredContent;
  }
  const content = "content" in rawResult ? rawResult.content : undefined;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (
        isPlainRecord(item) &&
        item["type"] === "text" &&
        typeof item["text"] === "string"
      ) {
        const rawText = item["text"];
        const openTag = "<database_output>";
        const closeTag = "</database_output>";
        const start = rawText.indexOf(openTag);
        const end = rawText.lastIndexOf(closeTag);
        const jsonText =
          start !== -1 && end > start
            ? rawText.slice(start + openTag.length, end).trim()
            : rawText.trim();
        return parseJsonRecord(jsonText);
      }
    }
  }
  throw new Error("Expected JSON or structuredContent in MCP tool result");
}

async function callMcpTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  payload: Record<string, unknown>;
  isError: boolean;
}> {
  const rawResult = await client.callTool({ name, arguments: args });
  const isError = "isError" in rawResult && rawResult.isError === true;
  return {
    payload: extractMcpToolPayload(rawResult),
    isError,
  };
}

function findDirectTool(
  tools: ToolDefinition[],
  name: string,
): ToolDefinition {
  const match = tools.find((tool) => tool.name === name);
  if (match === undefined) {
    throw new Error(`Missing tool definition: ${name}`);
  }
  return match;
}

describe("Transaction Savepoint & Release Dual-Schema Audit (Part 3)", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let toolsByName: Map<string, ToolDefinition>;

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
    await adapter.executeWriteQuery(
      "CREATE TABLE sp_audit (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
    );

    const defs = adapter.getToolDefinitions();
    toolsByName = new Map(defs.map((tool) => [tool.name, tool]));

    mcpServer = new McpServer({ name: "db-mcp-test", version: "1.0.0" });
    applyErrorPatch(mcpServer);

    const txFilter: ToolFilterConfig = {
      raw: "+transactions",
      rules: [{ type: "include", target: "transactions", isGroup: true }],
      enabledGroups: new Set(["transactions"]),
      excludedTools: new Set<string>(),
      includedTools: new Set<string>(),
    };
    adapter.registerTools(mcpServer, txFilter);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client(
      { name: "db-mcp-test-client", version: "1.0.0" },
      { capabilities: {} },
    );
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    if (adapter.isConnected()) {
      await adapter.disconnect();
    }
  });

  describe("JSON Schema Export & tools/list Contract", () => {
    it("exports SavepointSchema properties, descriptions, and strict additionalProperties: false", () => {
      const jsonSchema = z.toJSONSchema(SavepointSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(jsonSchema.required).toBeUndefined();

      const props = jsonSchema.properties;
      expect(isPlainRecord(props)).toBe(true);
      if (!isPlainRecord(props)) {
        return;
      }

      const expectedKeys = ["name", ...SAVEPOINT_ALIAS_KEYS];
      expect(Object.keys(props).sort()).toEqual([...expectedKeys].sort());

      for (const key of expectedKeys) {
        const fieldSchema = props[key];
        expect(isPlainRecord(fieldSchema)).toBe(true);
        if (isPlainRecord(fieldSchema)) {
          expect(fieldSchema["type"]).toBe("string");
          expect(typeof fieldSchema["description"]).toBe("string");
          expect(String(fieldSchema["description"]).length).toBeGreaterThan(0);
        }
      }
    });

    it("publishes complete savepoint schemas via MCP tools/list", async () => {
      const { tools } = await client.listTools();
      const targetNames = [
        "sqlite_transaction_savepoint",
        "sqlite_transaction_release",
        "sqlite_transaction_rollback_to",
      ];
      const expectedKeys = ["name", ...SAVEPOINT_ALIAS_KEYS].sort();

      for (const toolName of targetNames) {
        const listed = tools.find((tool) => tool.name === toolName);
        expect(listed).toBeDefined();
        if (listed === undefined) {
          continue;
        }
        expect(listed.inputSchema.type).toBe("object");
        expect(listed.inputSchema.additionalProperties).toBe(false);
        expect(listed.inputSchema.required).toBeUndefined();

        const props = listed.inputSchema.properties;
        expect(isPlainRecord(props)).toBe(true);
        if (!isPlainRecord(props)) {
          continue;
        }
        expect(Object.keys(props).sort()).toEqual(expectedKeys);
        for (const key of expectedKeys) {
          const prop = props[key];
          expect(isPlainRecord(prop)).toBe(true);
          if (isPlainRecord(prop)) {
            expect(prop["type"]).toBe("string");
            expect(typeof prop["description"]).toBe("string");
            expect(String(prop["description"]).length).toBeGreaterThan(0);
          }
        }
      }
    });
  });

  describe("Savepoint & Release Happy Paths, Aliases, & Quoting via MCP", () => {
    it("creates and releases savepoints inside an explicit transaction and validates output schemas", async () => {
      const beginRes = await callMcpTool(client, "sqlite_transaction_begin", {
        mode: "deferred",
      });
      expect(beginRes.isError).toBe(false);
      expect(beginRes.payload["success"]).toBe(true);

      await adapter.executeWriteQuery(
        "INSERT INTO sp_audit (id, label) VALUES (1, 'before_sp')",
      );

      const spRes = await callMcpTool(client, "sqlite_transaction_savepoint", {
        name: "sp_basic",
      });
      expect(spRes.isError).toBe(false);
      const parsedSp = TransactionSavepointOutputSchema.parse(spRes.payload);
      expect(parsedSp.success).toBe(true);
      expect(parsedSp.name).toBe("sp_basic");
      expect(parsedSp.savepoint).toBe("sp_basic");

      await adapter.executeWriteQuery(
        "INSERT INTO sp_audit (id, label) VALUES (2, 'in_sp')",
      );

      const relRes = await callMcpTool(client, "sqlite_transaction_release", {
        name: "sp_basic",
      });
      expect(relRes.isError).toBe(false);
      const parsedRel = TransactionReleaseOutputSchema.parse(relRes.payload);
      expect(parsedRel.success).toBe(true);
      expect(parsedRel.name).toBe("sp_basic");
      expect(parsedRel.savepoint).toBe("sp_basic");

      const commitRes = await callMcpTool(client, "sqlite_transaction_commit", {});
      expect(commitRes.isError).toBe(false);

      const rows = await adapter.executeReadQuery(
        "SELECT id, label FROM sp_audit ORDER BY id",
      );
      expect(rows.rows).toEqual([
        { id: 1, label: "before_sp" },
        { id: 2, label: "in_sp" },
      ]);
    });

    it("accepts all savepoint aliases across MCP callTool without SDK pre-parse clobbering", async () => {
      await callMcpTool(client, "sqlite_transaction_begin", { mode: "deferred" });

      for (const aliasKey of SAVEPOINT_ALIAS_KEYS) {
        const spName = `sp_alias_${aliasKey}`;
        const created = await callMcpTool(client, "sqlite_transaction_savepoint", {
          [aliasKey]: spName,
        });
        expect(created.isError).toBe(false);
        expect(created.payload["name"]).toBe(spName);
        expect(created.payload["savepoint"]).toBe(spName);

        const released = await callMcpTool(client, "sqlite_transaction_release", {
          [aliasKey]: spName,
        });
        expect(released.isError).toBe(false);
        expect(released.payload["name"]).toBe(spName);
        expect(released.payload["savepoint"]).toBe(spName);
      }

      // Null primary falls back to first valid alias in Direct MCP (matches registration field null->undefined)
      const nullPrimary = await callMcpTool(
        client,
        "sqlite_transaction_savepoint",
        { name: null, savepoint: "sp_null_primary" },
      );
      expect(nullPrimary.isError).toBe(false);
      expect(nullPrimary.payload["name"]).toBe("sp_null_primary");

      const nullPrimaryRelease = await callMcpTool(
        client,
        "sqlite_transaction_release",
        {
          name: null,
          savepointName: "sp_null_primary",
        },
      );
      expect(nullPrimaryRelease.isError).toBe(false);
      expect(nullPrimaryRelease.payload["name"]).toBe("sp_null_primary");

      // Blank/empty-quoted primary in Direct MCP is validated literally (no alias fallback)
      const wsPrimary = await callMcpTool(client, "sqlite_transaction_release", {
        name: "   ",
        savepointName: "sp_null_primary",
      });
      expect(wsPrimary.isError).toBe(false);
      expect(wsPrimary.payload["success"]).toBe(false);
      expect(wsPrimary.payload["code"]).toBe("VALIDATION_ERROR");
      expect(wsPrimary.payload["category"]).toBe("validation");

      await callMcpTool(client, "sqlite_transaction_rollback", {});
    });

    it("unquotes outer identifier quotes, handles embedded quotes/hyphens, and preserves 255-char quoted boundary", async () => {
      await callMcpTool(client, "sqlite_transaction_begin", { mode: "deferred" });

      const outerQuotedCases = [
        { input: '"sp_double"', expected: "sp_double" },
        { input: "'sp_single'", expected: "sp_single" },
        { input: "`sp_backtick`", expected: "sp_backtick" },
        { input: "[sp_bracket]", expected: "sp_bracket" },
        { input: "sp-hyphen-1", expected: "sp-hyphen-1" },
        { input: 'sp"quote', expected: 'sp"quote' },
        { input: "sp with spaces", expected: "sp with spaces" },
      ];

      for (const testCase of outerQuotedCases) {
        const spRes = await callMcpTool(client, "sqlite_transaction_savepoint", {
          name: testCase.input,
        });
        expect(spRes.isError).toBe(false);
        expect(spRes.payload["name"]).toBe(testCase.expected);

        const relRes = await callMcpTool(client, "sqlite_transaction_release", {
          name: testCase.expected,
        });
        expect(relRes.isError).toBe(false);
        expect(relRes.payload["name"]).toBe(testCase.expected);
      }

      const maxName = "a".repeat(255);
      const wrappedMax = `  "${maxName}"  `;
      const maxRes = await callMcpTool(client, "sqlite_transaction_savepoint", {
        name: wrappedMax,
      });
      expect(maxRes.isError).toBe(false);
      expect(maxRes.payload["name"]).toBe(maxName);

      const maxRel = await callMcpTool(client, "sqlite_transaction_release", {
        name: maxName,
      });
      expect(maxRel.isError).toBe(false);
      expect(maxRel.payload["name"]).toBe(maxName);

      await callMcpTool(client, "sqlite_transaction_rollback", {});
    });
  });

  describe("Nested Savepoints, Standalone Lifecycle, & Domain Errors", () => {
    it("releases nested savepoints cleanly and returns structured SAVEPOINT_NOT_FOUND when inner savepoint was collapsed", async () => {
      await callMcpTool(client, "sqlite_transaction_begin", { mode: "deferred" });
      await callMcpTool(client, "sqlite_transaction_savepoint", {
        name: "sp_outer",
      });
      await callMcpTool(client, "sqlite_transaction_savepoint", {
        name: "sp_inner",
      });

      const relOuter = await callMcpTool(client, "sqlite_transaction_release", {
        name: "sp_outer",
      });
      expect(relOuter.isError).toBe(false);
      expect(relOuter.payload["success"]).toBe(true);

      const relCollapsedInner = await callMcpTool(
        client,
        "sqlite_transaction_release",
        { name: "sp_inner" },
      );
      expect(relCollapsedInner.isError).toBe(false);
      const parsedErr = TransactionReleaseOutputSchema.parse(
        relCollapsedInner.payload,
      );
      expect(parsedErr.success).toBe(false);
      expect(parsedErr.code).toBe("SAVEPOINT_NOT_FOUND");
      expect(parsedErr.category).toBe("query");
      expect(parsedErr.recoverable).toBe(false);

      const relMissing = await callMcpTool(client, "sqlite_transaction_release", {
        name: "no_such_sp",
      });
      expect(relMissing.isError).toBe(false);
      const parsedMissing = TransactionReleaseOutputSchema.parse(
        relMissing.payload,
      );
      expect(parsedMissing.success).toBe(false);
      expect(parsedMissing.code).toBe("SAVEPOINT_NOT_FOUND");
      expect(parsedMissing.category).toBe("query");

      await callMcpTool(client, "sqlite_transaction_rollback", {});
    });

    it("tracks implicit transaction lifecycle for standalone savepoints outside explicit BEGIN", async () => {
      const initialStatus = await callMcpTool(
        client,
        "sqlite_transaction_status",
        {},
      );
      expect(initialStatus.payload["active"]).toBe(false);
      expect(adapter.getDatabase().inTransaction).toBe(false);

      const spStandalone = await callMcpTool(
        client,
        "sqlite_transaction_savepoint",
        { name: "sp_standalone" },
      );
      expect(spStandalone.isError).toBe(false);
      expect(adapter.getDatabase().inTransaction).toBe(true);

      const midStatus = await callMcpTool(client, "sqlite_transaction_status", {});
      expect(midStatus.payload["active"]).toBe(true);
      expect(midStatus.payload["status"]).toBe("active");

      const relStandalone = await callMcpTool(
        client,
        "sqlite_transaction_release",
        { name: "sp_standalone" },
      );
      expect(relStandalone.isError).toBe(false);
      expect(adapter.getDatabase().inTransaction).toBe(false);

      const endStatus = await callMcpTool(client, "sqlite_transaction_status", {});
      expect(endStatus.payload["active"]).toBe(false);
      expect(endStatus.payload["status"]).toBe("none");
    });

    it("returns structured DB_NOT_CONNECTED when adapter is disconnected", async () => {
      await adapter.disconnect();
      const ctx = adapter.createContext("test-disconnected");

      const saveTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_savepoint",
      );
      const releaseTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_release",
      );

      const saveRes = await saveTool.handler({ name: "sp_disc" }, ctx);
      const relRes = await releaseTool.handler({ name: "sp_disc" }, ctx);

      expect(isPlainRecord(saveRes)).toBe(true);
      expect(isPlainRecord(relRes)).toBe(true);
      if (isPlainRecord(saveRes) && isPlainRecord(relRes)) {
        expect(saveRes["success"]).toBe(false);
        expect(saveRes["code"]).toBe("DB_NOT_CONNECTED");
        expect(relRes["success"]).toBe(false);
        expect(relRes["code"]).toBe("DB_NOT_CONNECTED");
      }
    });
  });

  describe("Validation, Strict Keys, Non-Plain Objects, & Code Mode Parity", () => {
    it("rejects empty, whitespace, empty-quoted, null-byte, >255 chars, and unknown keys with VALIDATION_ERROR via MCP", async () => {
      const invalidCases: Array<{
        tool: string;
        args: Record<string, unknown>;
        expectIsError: boolean;
      }> = [
        { tool: "sqlite_transaction_savepoint", args: {}, expectIsError: false },
        { tool: "sqlite_transaction_release", args: {}, expectIsError: false },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: "" },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_release",
          args: { name: "   " },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: '""' },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_release",
          args: { name: "''" },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: "``" },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_release",
          args: { name: "[]" },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: null },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: "sp\u0000bad" },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: "a".repeat(256) },
          expectIsError: false,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { name: 123 },
          expectIsError: true,
        },
        {
          tool: "sqlite_transaction_savepoint",
          args: { extra: 1 },
          expectIsError: true,
        },
        {
          tool: "sqlite_transaction_release",
          args: { name: "sp_ok", extra: 1 },
          expectIsError: true,
        },
      ];

      for (const testCase of invalidCases) {
        const res = await callMcpTool(client, testCase.tool, testCase.args);
        expect(res.isError).toBe(testCase.expectIsError);
        expect(res.payload["success"]).toBe(false);
        expect(res.payload["code"]).toBe("VALIDATION_ERROR");
        expect(res.payload["category"]).toBe("validation");
      }
    });

    it("rejects unknown-undefined keys, Symbol keys, dirty containers, and non-plain JS objects in Direct & Code Mode", async () => {
      expect(() =>
        SavepointValidationSchema.parse({ name: "sp_ok", extra: undefined }),
      ).toThrow();
      expect(() =>
        SavepointCodeModeValidationSchema.parse({
          name: "sp_ok",
          extra: undefined,
        }),
      ).toThrow();

      expect(() =>
        SavepointCodeModeValidationSchema.parse(
          new Map<string, unknown>([
            ["name", "sp_ok"],
            ["extra", undefined],
          ]),
        ),
      ).toThrow();

      const symbolObj: Record<string | symbol, unknown> = { name: "sp_sym" };
      symbolObj[Symbol("extra")] = 1;
      expect(() => SavepointValidationSchema.parse(symbolObj)).toThrow();
      expect(() => SavepointCodeModeValidationSchema.parse(symbolObj)).toThrow();

      const protoObj = Object.defineProperty(
        { name: "sp_proto" },
        "__proto__",
        { value: { admin: true }, enumerable: true, configurable: true },
      );
      expect(() => SavepointValidationSchema.parse(protoObj)).toThrow();
      expect(() => SavepointCodeModeValidationSchema.parse(protoObj)).toThrow();

      const dirtyArray = Object.assign(["sp_arr"], { extra: 1 });
      const dirtySet = Object.assign(new Set(["sp_set"]), { extra: 1 });
      const dirtyMap = Object.assign(new Map([["name", "sp_map"]]), {
        extra: 1,
      });

      const nonPlainInputs: unknown[] = [
        new Date(),
        /sp/,
        new Uint8Array([1, 2]),
        Buffer.from("sp"),
        new Int32Array([1]),
        new DataView(new ArrayBuffer(8)),
        new ArrayBuffer(8),
        new SharedArrayBuffer(8),
        new CustomSavepointContainer(),
        new Error("sp"),
        new URL("https://example.com"),
        dirtyArray,
        dirtySet,
        dirtyMap,
      ];

      for (const nonPlain of nonPlainInputs) {
        expect(() => SavepointValidationSchema.parse(nonPlain)).toThrow();
        expect(() => SavepointCodeModeValidationSchema.parse(nonPlain)).toThrow();
      }

      // Direct MCP rejects containers, primitives, field-level arrays/sets/objects, and blank-quoted primary fallback
      const directOnlyRejectedSavepoint: unknown[] = [
        null,
        123,
        "sp_raw_str",
        ["sp_arr"],
        ["", "sp_arr"],
        [null, "sp_arr"],
        [],
        new Set(),
        new Set(["sp_set"]),
        new Map([["name", "sp_map"]]),
        { name: ["sp_field_arr"] },
        { savepoint: new Set(["sp_field_set"]) },
        { name: { savepointName: "sp_nested" } },
        { name: "", savepoint: "sp_fallback" },
        { name: "   ", savepointName: "sp_fallback" },
        { name: '""', savepoint: "sp_fallback" },
        { name: "sp_ok", extra: undefined },
        symbolObj,
        protoObj,
      ];

      const ctx = adapter.createContext("direct-part3");
      const saveTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_savepoint",
      );
      const releaseTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_release",
      );

      for (const badDirect of directOnlyRejectedSavepoint) {
        expect(SavepointValidationSchema.safeParse(badDirect).success).toBe(
          false,
        );
        expect(await saveTool.handler(badDirect, ctx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(await releaseTool.handler(badDirect, ctx)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }

      expect(
        SavepointPostPreprocessSchema.safeParse({
          name: "sp_ok",
          savepoint: "sp_other",
        }).success,
      ).toBe(false);

      // Idempotency between SDK pre-parse (SavepointSchema) and handler validation
      const preParsedNullAlias = SavepointSchema.parse({
        name: null,
        savepoint: "sp_idem",
      });
      expect(SavepointValidationSchema.parse(preParsedNullAlias)).toEqual({
        name: "sp_idem",
      });
    });

    it("gates Code Mode positional, container, and blank-fallback heuristics behind context.isCodeMode === true", async () => {
      const codeModeCases: Array<[unknown, string]> = [
        [["cm_sp_arr"], "cm_sp_arr"],
        [new Set(["cm_sp_set"]), "cm_sp_set"],
        [new Map([["name", "cm_sp_map"]]), "cm_sp_map"],
        [{ name: ["cm_sp_field_arr"] }, "cm_sp_field_arr"],
        [{ savepoint: new Set(["cm_sp_field_set"]) }, "cm_sp_field_set"],
        [{ name: { savepointName: "cm_sp_nested" } }, "cm_sp_nested"],
        [{ name: "   ", savepointName: "cm_sp_ws_fallback" }, "cm_sp_ws_fallback"],
        [{ name: '""', savepoint: "cm_sp_q_fallback" }, "cm_sp_q_fallback"],
      ];

      for (const [input, expectedName] of codeModeCases) {
        expect(SavepointCodeModeValidationSchema.parse(input)).toEqual({
          name: expectedName,
        });
      }

      const dirtyCodeModeInputs: unknown[] = [
        [JSON.parse('{"__proto__":{}}'), "cm_sp_ok"],
        [{ name: "cm_sp_ok" }, { extra: undefined }],
        new Map<unknown, unknown>([
          ["__proto__", {}],
          ["name", "cm_sp_ok"],
        ]),
        new Map<unknown, unknown>([
          ["name", "cm_sp_ok"],
          ["extra", undefined],
        ]),
      ];

      for (const dirty of dirtyCodeModeInputs) {
        expect(SavepointCodeModeValidationSchema.safeParse(dirty).success).toBe(
          false,
        );
      }

      const api = createSqliteApi(
        adapter.getToolDefinitions(),
        adapter.createContext("codemode-part3"),
      );

      const beginRes = await api.transactions.begin({ mode: "deferred" });
      expect(beginRes).toMatchObject({ success: true, mode: "deferred" });

      const spPositional = await api.transactions.savepoint("cm_sp_1");
      expect(spPositional).toMatchObject({
        success: true,
        name: "cm_sp_1",
        savepoint: "cm_sp_1",
      });

      const relPositional = await api.transactions.releaseSavepoint("cm_sp_1");
      expect(relPositional).toMatchObject({
        success: true,
        name: "cm_sp_1",
        savepoint: "cm_sp_1",
      });

      const spAlias = await api.transactions.savepoint({ savepoint: "cm_sp_2" });
      expect(spAlias).toMatchObject({ success: true, name: "cm_sp_2" });

      const relAlias = await api.transactions.releaseSavepoint({
        target: "cm_sp_2",
      });
      expect(relAlias).toMatchObject({ success: true, name: "cm_sp_2" });

      // Code Mode containers & blank-primary fallbacks succeed via isCodeMode === true
      expect(await api.transactions.save(["cm_sp_arr"])).toMatchObject({
        success: true,
        name: "cm_sp_arr",
      });
      expect(
        await api.transactions.release({
          name: "   ",
          savepointName: "cm_sp_arr",
        }),
      ).toMatchObject({
        success: true,
        name: "cm_sp_arr",
      });

      expect(
        await api.transactions.savepoint(new Map([["target", "cm_sp_map"]])),
      ).toMatchObject({
        success: true,
        name: "cm_sp_map",
      });
      expect(
        await api.transactions.release(null, "cm_sp_map"),
      ).toMatchObject({
        success: true,
        name: "cm_sp_map",
      });

      const invalidCm = await api.transactions.savepoint("");
      expect(invalidCm).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const extraCm = await api.transactions.releaseSavepoint({
        name: "cm_sp_x",
        extra: 1,
      });
      expect(extraCm).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      await api.transactions.rollback();
    });

    it("never leaks 'received symbol' on sentinel rejections in Direct MCP or Code Mode", async () => {
      const savepointTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_savepoint",
      );
      const releaseTool = findDirectTool(
        Array.from(toolsByName.values()),
        "sqlite_transaction_release",
      );
      const directCtx = adapter.createContext("sentinel-direct");
      const codeModeCtx = {
        ...adapter.createContext("sentinel-cm"),
        isCodeMode: true,
      };

      const cyclicObj: Record<string, unknown> = { name: "sp_cycle" };
      cyclicObj["self"] = cyclicObj;

      const sparseArr: unknown[] = [];
      sparseArr[2] = "sp_sparse";

      const dirtyArray = Object.assign(["sp_dirty_arr"], { extra: 1 });
      const dirtyMap = Object.assign(new Map([["name", "sp_dirty_map"]]), {
        extra: 1,
      });
      const dirtySet = Object.assign(new Set(["sp_dirty_set"]), { extra: 1 });

      const protoObj = Object.defineProperty({}, "__proto__", {
        value: {},
        enumerable: true,
      });
      const ctorObj = Object.defineProperty({}, "constructor", {
        value: {},
        enumerable: true,
      });
      const prototypeObj = Object.defineProperty({}, "prototype", {
        value: {},
        enumerable: true,
      });
      const symbolKeyObj: Record<PropertyKey, unknown> = {
        name: "sp_sym",
        [Symbol("k")]: 1,
      };

      const sentinelInputs: unknown[] = [
        new Date(),
        /sp_re/,
        new CustomSavepointContainer(),
        cyclicObj,
        sparseArr,
        dirtyArray,
        dirtyMap,
        dirtySet,
        protoObj,
        ctorObj,
        prototypeObj,
        symbolKeyObj,
      ];

      for (const bad of sentinelInputs) {
        const directSchemaRes = SavepointValidationSchema.safeParse(bad);
        expect(directSchemaRes.success).toBe(false);
        if (!directSchemaRes.success) {
          expect(directSchemaRes.error.message).not.toMatch(/received symbol/i);
        }

        const cmSchemaRes = SavepointCodeModeValidationSchema.safeParse(bad);
        expect(cmSchemaRes.success).toBe(false);
        if (!cmSchemaRes.success) {
          expect(cmSchemaRes.error.message).not.toMatch(/received symbol/i);
        }

        const directSp = (await savepointTool.handler(
          bad,
          directCtx,
        )) as Record<string, unknown>;
        expect(directSp).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(String(directSp["error"] ?? "")).not.toMatch(/received symbol/i);

        const directRel = (await releaseTool.handler(
          bad,
          directCtx,
        )) as Record<string, unknown>;
        expect(directRel).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(String(directRel["error"] ?? "")).not.toMatch(
          /received symbol/i,
        );

        const cmSp = (await savepointTool.handler(
          bad,
          codeModeCtx,
        )) as Record<string, unknown>;
        expect(cmSp).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(String(cmSp["error"] ?? "")).not.toMatch(/received symbol/i);

        const cmRel = (await releaseTool.handler(
          bad,
          codeModeCtx,
        )) as Record<string, unknown>;
        expect(cmRel).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(String(cmRel["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    });
  });
});
