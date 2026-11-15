/**
 * Introspection Part 4 MCP Contract & Regression Tests
 *
 * End-to-end MCP protocol (`McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`)
 * and Dual-Schema verification for `sqlite_migration_risks` and `sqlite_storage_analysis`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MigrationRisksSchema,
  StorageAnalysisSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

describe("Introspection Part 4 MCP Contract (Migration Risks & Storage Analysis)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO departments (id, name) VALUES (1, 'Engineering')",
    );

    mcpServer = new McpServer({
      name: "test-introspection-part4",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "introspection",
      rules: [],
      enabledGroups: new Set(["introspection"]),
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

  it("exposes top-level strict object schemas in tools/list", async () => {
    expect(MigrationRisksSchema._zod.def.type).toBe("object");
    expect(StorageAnalysisSchema._zod.def.type).toBe("object");

    const risksJson = z.toJSONSchema(MigrationRisksSchema, { io: "input" });
    expect(risksJson.additionalProperties).toBe(false);

    const storageJson = z.toJSONSchema(StorageAnalysisSchema, { io: "input" });
    expect(storageJson.additionalProperties).toBe(false);

    const listed = await client.listTools();
    const risksTool = listed.tools.find(
      (t) => t.name === "sqlite_migration_risks",
    );
    const storageTool = listed.tools.find(
      (t) => t.name === "sqlite_storage_analysis",
    );

    expect(risksTool?.inputSchema.type).toBe("object");
    expect(
      Object.keys(risksTool?.inputSchema.properties ?? {}),
    ).toEqual(expect.arrayContaining(["statements", "statement", "sql"]));

    expect(storageTool?.inputSchema.type).toBe("object");
    expect(
      Object.keys(storageTool?.inputSchema.properties ?? {}),
    ).toEqual(
      expect.arrayContaining([
        "excludeSystemTables",
        "includeTableDetails",
        "limit",
      ]),
    );
  });

  it("evaluates ALTER TABLE $ and non-ASCII column risks and structured validation errors over MCP", async () => {
    const ok = await callMcp("sqlite_migration_risks", {
      statements: [
        "ALTER TABLE departments RENAME col$1 TO col$2",
        "ALTER TABLE departments RENAME café TO coffee",
        "ALTER TABLE departments DROP $col",
        "ALTER TABLE departments ALTER $col TYPE TEXT",
        "ALTER TABLE departments MODIFY café TEXT",
      ],
    });
    expect(ok["success"]).toBe(true);
    const summary = isRecord(ok["summary"]) ? ok["summary"] : {};
    expect(summary["totalStatements"]).toBe(5);
    expect(summary["totalRisks"]).toBe(5);
    expect(summary["highestRisk"]).toBe("critical");

    const emptyErr = await callMcp("sqlite_migration_risks", {});
    expect(emptyErr["success"]).toBe(false);
    expect(emptyErr["code"]).toBe("VALIDATION_ERROR");

    const extraFieldErr = await callMcp("sqlite_migration_risks", {
      statements: ["VACUUM"],
      extraField: true,
    });
    expect(extraFieldErr["success"]).toBe(false);
    expect(extraFieldErr["code"]).toBe("VALIDATION_ERROR");
  });

  it("returns storage analysis metrics and structured validation errors over MCP", async () => {
    const ok = await callMcp("sqlite_storage_analysis", {});
    expect(ok["success"]).toBe(true);
    const database = isRecord(ok["database"]) ? ok["database"] : {};
    expect(typeof database["totalSizeBytes"]).toBe("number");
    expect(typeof database["totalPages"]).toBe("number");
    expect(Array.isArray(ok["tables"])).toBe(true);

    const limitErr = await callMcp("sqlite_storage_analysis", { limit: 0 });
    expect(limitErr["success"]).toBe(false);
    expect(limitErr["code"]).toBe("VALIDATION_ERROR");

    const extraFieldErr = await callMcp("sqlite_storage_analysis", {
      extraField: true,
    });
    expect(extraFieldErr["success"]).toBe(false);
    expect(extraFieldErr["code"]).toBe("VALIDATION_ERROR");
  });
});
