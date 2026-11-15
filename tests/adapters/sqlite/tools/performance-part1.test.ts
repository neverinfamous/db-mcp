/**
 * Performance Part 1 Tools Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and schema
 * contract tests for `sqlite_explain_query` and `sqlite_query_cost`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ExplainQuerySchema,
  ExplainQueryValidationSchema,
  QueryCostSchema,
  QueryCostValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/performance.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    const parsed: unknown = JSON.parse(jsonText);
    if (isRecord(parsed)) {
      return parsed;
    }
  }
  return {};
}

describe("Performance Tools Part 1 (Explain Query & Query Cost MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, category TEXT, val REAL)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_items_category_val ON items(category, val)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO items (category, val) VALUES ('A', 10), ('A', 25), ('B', 50)",
    );

    mcpServer = new McpServer({ name: "test-perf-part1", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "performance,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["performance"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  function assertNoDefaultOrNullSchema(node: unknown): void {
    if (Array.isArray(node)) {
      for (const item of node) {
        assertNoDefaultOrNullSchema(item);
      }
      return;
    }
    if (!isRecord(node)) {
      return;
    }
    expect(Object.prototype.hasOwnProperty.call(node, "default")).toBe(false);
    const schemaType = node["type"];
    expect(schemaType).not.toBe("null");
    if (Array.isArray(schemaType)) {
      expect(schemaType).not.toContain("null");
    }
    for (const [key, value] of Object.entries(node)) {
      if (key !== "description") {
        assertNoDefaultOrNullSchema(value);
      }
    }
  }

  it("should expose full MCP JSON Schema properties and additionalProperties: false without requiring query when aliases exist", async () => {
    expect(ExplainQuerySchema._zod.def.type).toBe("object");
    expect(QueryCostSchema._zod.def.type).toBe("object");
    expect(ExplainQueryValidationSchema._zod.def.type).toBe("object");
    expect(QueryCostValidationSchema._zod.def.type).toBe("object");

    for (const schema of [ExplainQuerySchema, QueryCostSchema]) {
      const jsonSchema = z.toJSONSchema(schema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          Object.keys(jsonSchema.properties).sort(),
      ).toEqual(["parameters", "params", "query", "sql", "statement"]);
      assertNoDefaultOrNullSchema(jsonSchema);

      const aliasPayload = { statement: "SELECT 1", params: [1] };
      const parsedOnce = schema.parse(aliasPayload);
      expect(parsedOnce).toEqual(aliasPayload);
      expect(schema.parse(parsedOnce)).toEqual(aliasPayload);
      expect(
        Object.prototype.hasOwnProperty.call(parsedOnce, "query"),
      ).toBe(false);
    }

    const listed = await client.listTools();
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      assertNoDefaultOrNullSchema(tool?.inputSchema);

      const props = tool?.inputSchema.properties;
      expect(props).toBeDefined();
      expect(props !== undefined ? Object.keys(props).sort() : []).toEqual([
        "parameters",
        "params",
        "query",
        "sql",
        "statement",
      ]);
    }
  });

  it("should accept sql and statement aliases and range comparison operators over MCP tools/call", async () => {
    const explainSqlRes = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        sql: "SELECT category, val FROM items WHERE category = ? AND val > ? AND val <> ?",
        params: ["A", 5, 99],
      },
    });
    expect(explainSqlRes.isError).toBeUndefined();
    const explainSqlPayload = extractToolPayload(explainSqlRes);
    expect(explainSqlPayload["success"]).toBe(true);
    expect(Array.isArray(explainSqlPayload["plan"])).toBe(true);

    const explainStmtRes = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        statement: "SELECT * FROM items WHERE id < :maxId",
        parameters: { maxId: 3 },
      },
    });
    expect(explainStmtRes.isError).toBeUndefined();
    const explainStmtPayload = extractToolPayload(explainStmtRes);
    expect(explainStmtPayload["success"]).toBe(true);

    const costSqlRes = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        sql: "SELECT category, val FROM items WHERE category = ? AND val >= ?",
        params: ["A", 10],
      },
    });
    expect(costSqlRes.isError).toBeUndefined();
    const costSqlPayload = extractToolPayload(costSqlRes);
    expect(costSqlPayload["success"]).toBe(true);
    expect(costSqlPayload["cost"]).toBe(5);

    const costStmtRes = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        query: null,
        statement: "SELECT * FROM items WHERE id = ?",
        parameters: [1],
      },
    });
    expect(costStmtRes.isError).toBeUndefined();
    const costStmtPayload = extractToolPayload(costStmtRes);
    expect(costStmtPayload["success"]).toBe(true);
    expect(costStmtPayload["cost"]).toBe(1);
  });

  it("should explain DML queries without mutating database state", async () => {
    const explainUpdate = await client.callTool({
      name: "sqlite_explain_query",
      arguments: {
        query: "UPDATE items SET val = 999 WHERE id = 1",
      },
    });
    expect(extractToolPayload(explainUpdate)["success"]).toBe(true);

    const costDelete = await client.callTool({
      name: "sqlite_query_cost",
      arguments: {
        query: "DELETE FROM items WHERE id = 1",
      },
    });
    const costDeletePayload = extractToolPayload(costDelete);
    expect(costDeletePayload["success"]).toBe(true);
    expect(costDeletePayload["cost"]).toBe(1);

    const verifyRows = await adapter.executeReadQuery(
      "SELECT COUNT(*) AS cnt, MIN(val) AS minVal FROM items",
    );
    expect(verifyRows.rows?.[0]?.["cnt"]).toBe(3);
    expect(verifyRows.rows?.[0]?.["minVal"]).toBe(10);
  });

  it("should return structured domain and validation errors over MCP without raw -32602", async () => {
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const emptyArgsRes = await client.callTool({
        name: toolName,
        arguments: {},
      });
      const emptyPayload = extractToolPayload(emptyArgsRes);
      expect(emptyPayload["success"]).toBe(false);
      expect(emptyPayload["code"]).toBe("VALIDATION_ERROR");

      const extraKeyRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT 1", unexpectedOption: true },
      });
      expect(extraKeyRes.isError).toBe(true);
      const extraPayload = extractToolPayload(extraKeyRes);
      expect(extraPayload["success"]).toBe(false);
      expect(extraPayload["code"]).toBe("VALIDATION_ERROR");

      const missingTableRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT * FROM missing_audit_table" },
      });
      const missingTablePayload = extractToolPayload(missingTableRes);
      expect(missingTablePayload["success"]).toBe(false);
      expect(missingTablePayload["code"]).toBe("TABLE_NOT_FOUND");

      const missingColRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT missing_col FROM items" },
      });
      const missingColPayload = extractToolPayload(missingColRes);
      expect(missingColPayload["success"]).toBe(false);
      expect(missingColPayload["code"]).toBe("COLUMN_NOT_FOUND");

      const stackedRes = await client.callTool({
        name: toolName,
        arguments: { query: "SELECT 1; DROP TABLE items" },
      });
      const stackedPayload = extractToolPayload(stackedRes);
      expect(stackedPayload["success"]).toBe(false);
      expect(stackedPayload["code"]).toBe("DB_DANGEROUS_PATTERN");
    }

    // Direct handler undefined input fallback
    const toolDefs = adapter.getToolDefinitions();
    const ctx = { timestamp: new Date(), requestId: "undef-check" };
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const def = toolDefs.find((t) => t.name === toolName);
      expect(def).toBeDefined();
      const rawRes = await def?.handler(undefined, ctx);
      expect(isRecord(rawRes) && rawRes["success"]).toBe(false);
      expect(isRecord(rawRes) && rawRes["code"]).toBe("VALIDATION_ERROR");
    }

    // Wrong field types over MCP tools/call return structured VALIDATION_ERROR
    for (const toolName of ["sqlite_explain_query", "sqlite_query_cost"]) {
      const invalidCases: Record<string, unknown>[] = [
        { query: 123 },
        { query: "SELECT 1", parameters: 42 },
      ];
      for (const args of invalidCases) {
        const result = await client.callTool({
          name: toolName,
          arguments: args,
        });
        const firstContent = Array.isArray(result.content)
          ? result.content[0]
          : undefined;
        const text =
          isRecord(firstContent) && typeof firstContent["text"] === "string"
            ? firstContent["text"]
            : "";
        const parsed: unknown = JSON.parse(text);
        expect(isRecord(parsed) && parsed["success"]).toBe(false);
        expect(isRecord(parsed) && parsed["code"]).toBe("VALIDATION_ERROR");
      }
    }
  });
});
