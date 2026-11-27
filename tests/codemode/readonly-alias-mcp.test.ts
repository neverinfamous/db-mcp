/**
 * Code Mode MCP Wire Tests — Readonly Aliases & Validation Contract
 *
 * Tests `sqlite_execute_code` end-to-end through `McpServer` + `InMemoryTransport`
 * + `applyErrorPatch`, verifying:
 * 1. `readOnly: true` and `read_only: true` enforce fail-closed readonly mode and block writes.
 * 2. Canonical `readonly: true` permits read queries.
 * 3. Out-of-bounds `timeout` (e.g. `100`) returns structured `CODEMODE_VALIDATION_FAILED`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { SqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { cleanupCodeMode } from "../../src/adapters/sqlite/tools/codemode.js";
import { wrapReadonlyGuards } from "../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../src/codemode/api.js";
import { clearToolScopes } from "../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../src/server/patches.js";
import type { ToolFilterConfig } from "../../src/types/index.js";

const CODEMODE_CORE_FILTER: ToolFilterConfig = {
  raw: "core,codemode",
  rules: [],
  enabledGroups: new Set(["core", "codemode"]),
  excludedTools: new Set(),
  includedTools: new Set(),
};

function parseToolPayload(result: unknown): Record<string, unknown> {
  const res = result as {
    structuredContent?: Record<string, unknown>;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (
    res.structuredContent !== undefined &&
    res.structuredContent !== null &&
    Object.keys(res.structuredContent).length > 0
  ) {
    return res.structuredContent;
  }
  const rawText = res.content?.[0]?.text ?? "{}";
  const tagged = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const jsonText = tagged?.[1] ?? rawText;
  return JSON.parse(jsonText) as Record<string, unknown>;
}

describe("sqlite_execute_code MCP Wire Contract — readonly Aliases & Timeout Bounds", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  beforeEach(async () => {
    const currentAdapter = new SqliteAdapter();
    adapter = currentAdapter;
    await currentAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    const currentServer = new McpServer({
      name: "test-codemode-readonly-alias",
      version: "1.0.0",
    });
    mcpServer = currentServer;
    applyErrorPatch(currentServer);
    currentAdapter.registerTools(currentServer, CODEMODE_CORE_FILTER);

    const currentClient = new Client({ name: "test-client", version: "1.0.0" });
    client = currentClient;
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      currentServer.connect(serverTransport),
      currentClient.connect(clientTransport),
    ]);
  });

  afterEach(async () => {
    clearToolScopes();
    cleanupCodeMode();
    await client?.close().catch(() => undefined);
    await mcpServer?.close().catch(() => undefined);
    await adapter?.disconnect().catch(() => undefined);
  });

  it("blocks writes when readOnly: true (camelCase alias) is passed over MCP", async () => {
    if (!client || !adapter) throw new Error("Test setup incomplete");

    const res = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: 'return await sqlite.core.writeQuery({ query: "CREATE TABLE alias_ro_camel (id INT)" });',
        readOnly: true,
      },
    });

    const payload = parseToolPayload(res);
    const resultObj = (payload["result"] ?? payload) as Record<string, unknown>;
    expect(resultObj["success"]).toBe(false);

    const tables = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='alias_ro_camel'",
    );
    expect(tables.rows ?? []).toHaveLength(0);
  });

  it("blocks writes when read_only: true (snake_case alias) is passed over MCP", async () => {
    if (!client || !adapter) throw new Error("Test setup incomplete");

    const res = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: 'return await sqlite.core.writeQuery({ query: "CREATE TABLE alias_ro_snake (id INT)" });',
        read_only: true,
      },
    });

    const payload = parseToolPayload(res);
    const resultObj = (payload["result"] ?? payload) as Record<string, unknown>;
    expect(resultObj["success"]).toBe(false);

    const tables = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='alias_ro_snake'",
    );
    expect(tables.rows ?? []).toHaveLength(0);
  });

  it("permits read queries when readonly: true is passed over MCP", async () => {
    if (!client) throw new Error("Test setup incomplete");

    const res = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: 'return await sqlite.core.readQuery({ query: "SELECT 42 AS answer" });',
        readonly: true,
      },
    });

    const payload = parseToolPayload(res);
    expect(payload["success"]).toBe(true);
    const inner = payload["result"] as {
      success?: boolean;
      rows?: Array<{ answer?: number }>;
    };
    expect(inner?.success).toBe(true);
    expect(inner?.rows?.[0]?.answer).toBe(42);
  });

  it("returns structured CODEMODE_VALIDATION_FAILED when timeout is below minimum (100ms)", async () => {
    if (!client) throw new Error("Test setup incomplete");

    const res = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: 'return await sqlite.core.readQuery({ query: "SELECT 1" });',
        timeout: 100,
      },
    });

    const payload = parseToolPayload(res);
    expect(payload["success"]).toBe(false);
    expect(payload["code"]).toBe("CODEMODE_VALIDATION_FAILED");
    expect(payload["category"]).toBe("validation");
  });

  it("returns structured CODEMODE_VALIDATION_FAILED (not raw -32602) on non-boolean readonly/readOnly/read_only over MCP", async () => {
    if (!client || !adapter) throw new Error("Test setup incomplete");

    for (const badArgs of [
      {
        code: 'return await sqlite.core.writeQuery({ query: "CREATE TABLE alias_bad_ro1 (id INT)" });',
        readonly: "false",
      },
      {
        code: 'return await sqlite.core.writeQuery({ query: "CREATE TABLE alias_bad_ro2 (id INT)" });',
        readOnly: "false",
      },
      {
        code: 'return await sqlite.core.writeQuery({ query: "CREATE TABLE alias_bad_ro3 (id INT)" });',
        read_only: 0,
      },
    ]) {
      const res = await client.callTool({
        name: "sqlite_execute_code",
        arguments: badArgs,
      });
      const rawText =
        (res.content?.[0] as { text?: string } | undefined)?.text ?? "";
      expect(rawText).not.toContain("-32602");
      const payload = parseToolPayload(res);
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");
      expect(payload["category"]).toBe("validation");
    }

    const tables = await adapter.executeReadQuery(
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'alias_bad_ro%'",
    );
    expect(tables.rows ?? []).toHaveLength(0);
  });

  it("returns structured VALIDATION_ERROR (not raw -32602) on null code/timeout or non-string code", async () => {
    if (!client) throw new Error("Test setup incomplete");

    const nullCodeRes = await client.callTool({
      name: "sqlite_execute_code",
      arguments: { code: null },
    });
    const nullCodePayload = parseToolPayload(nullCodeRes);
    expect(nullCodePayload["success"]).toBe(false);
    expect(nullCodePayload["code"]).toBe("VALIDATION_ERROR");

    const numCodeRes = await client.callTool({
      name: "sqlite_execute_code",
      arguments: { code: 123 as unknown as string },
    });
    const numCodePayload = parseToolPayload(numCodeRes);
    expect(numCodePayload["success"]).toBe(false);
    expect(numCodePayload["code"]).toBe("VALIDATION_ERROR");
    expect(String(numCodePayload["error"])).not.toContain("Code cannot be empty");

    const nullTimeoutRes = await client.callTool({
      name: "sqlite_execute_code",
      arguments: {
        code: 'return await sqlite.core.readQuery({ query: "SELECT 7 AS val" });',
        timeout: null,
      },
    });
    const nullTimeoutPayload = parseToolPayload(nullTimeoutRes);
    expect(nullTimeoutPayload["success"]).toBe(true);
  });

  it("wrapReadonlyGuards is idempotent and does not double-wrap conditional guards", () => {
    if (!adapter) throw new Error("Test setup incomplete");
    const tools = adapter.getToolDefinitions();
    const api = createSqliteApi(tools);
    wrapReadonlyGuards(api, tools, {}, adapter);
    const firstOptimize = api.admin.pragmaOptimize;
    const firstSettings = api.admin.pragmaSettings;

    const bindings = api.createSandboxBindings();
    wrapReadonlyGuards(api, tools, bindings, adapter);
    const adminBindings = bindings["admin"] as Record<string, unknown>;
    expect(api.admin.pragmaOptimize).toBe(firstOptimize);
    expect(api.admin.pragmaSettings).toBe(firstSettings);
    expect(adminBindings["pragmaOptimize"]).toBe(firstOptimize);
    expect(adminBindings["pragmaSettings"]).toBe(firstSettings);
  });
});
