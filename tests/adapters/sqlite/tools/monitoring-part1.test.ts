import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  ActiveLocksSchema,
  WalSizeSchema,
} from "../../../../src/adapters/sqlite/schemas/monitoring.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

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

describe("Monitoring Tools Part 1 (Active Locks & WAL Size)", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = {
      timestamp: new Date(),
      requestId: "test-req-part1",
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context));
    }
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  it("should expose MCP JSON Schema properties and additionalProperties: false in tools/list", async () => {
    expect(ActiveLocksSchema._zod.def.type).toBe("object");
    expect(WalSizeSchema._zod.def.type).toBe("object");

    const activeLocksJsonSchema = z.toJSONSchema(ActiveLocksSchema, {
      io: "input",
    });
    expect(activeLocksJsonSchema.type).toBe("object");
    expect(activeLocksJsonSchema.additionalProperties).toBe(false);

    const walSizeJsonSchema = z.toJSONSchema(WalSizeSchema, {
      io: "input",
    });
    expect(walSizeJsonSchema.type).toBe("object");
    expect(walSizeJsonSchema.required).toBeUndefined();
    expect(walSizeJsonSchema.additionalProperties).toBe(false);
    expect(
      walSizeJsonSchema.properties !== undefined &&
        "database" in walSizeJsonSchema.properties,
    ).toBe(true);

    const mcpServer = new McpServer({ name: "test", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "monitoring,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["monitoring"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);

    try {
      const listed = await client.listTools();
      const activeLocksTool = listed.tools.find(
        (t) => t.name === "sqlite_active_locks",
      );
      const walSizeTool = listed.tools.find(
        (t) => t.name === "sqlite_wal_size",
      );

      expect(activeLocksTool?.inputSchema.additionalProperties).toBe(false);
      expect(walSizeTool?.inputSchema.additionalProperties).toBe(false);

      const walProps = walSizeTool?.inputSchema.properties;
      expect(walProps).toBeDefined();
      expect(walProps !== undefined && "database" in walProps).toBe(true);

      const mcpLocksRes = await client.callTool({
        name: "sqlite_active_locks",
        arguments: {},
      });
      expect(mcpLocksRes.isError).toBeUndefined();

      const mcpLocksErr = await client.callTool({
        name: "sqlite_active_locks",
        arguments: { extra: true },
      });
      expect(mcpLocksErr.isError).toBe(true);
      expect(extractToolPayload(mcpLocksErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpWalRes = await client.callTool({
        name: "sqlite_wal_size",
        arguments: { database: "  temp  " },
      });
      expect(mcpWalRes.isError).toBeUndefined();
      expect(extractToolPayload(mcpWalRes)).toMatchObject({
        success: true,
        walSizeBytes: 0,
      });

      const mcpWalErr = await client.callTool({
        name: "sqlite_wal_size",
        arguments: { database: "" },
      });
      expect(mcpWalErr.isError).toBe(true);
      expect(extractToolPayload(mcpWalErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpWalNotFound = await client.callTool({
        name: "sqlite_wal_size",
        arguments: { database: "nonexistent_db" },
      });
      expect(extractToolPayload(mcpWalNotFound)).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        category: "resource",
      });

      const mcpWalInvalidIdent = await client.callTool({
        name: "sqlite_wal_size",
        arguments: { database: "main.sub" },
      });
      expect(extractToolPayload(mcpWalInvalidIdent)).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
        category: "validation",
      });
    } finally {
      await client.close();
      await mcpServer.close();
    }

    const preParsedLocks = ActiveLocksSchema.parse({});
    const locksAfterPreParse = (await tools.get("sqlite_active_locks")?.(
      preParsedLocks,
    )) as { success: boolean };
    expect(locksAfterPreParse.success).toBe(true);

    const preParsedWal = WalSizeSchema.parse({ database: "  main  " });
    const walAfterPreParse = (await tools.get("sqlite_wal_size")?.(
      preParsedWal,
    )) as { success: boolean; walSizeBytes?: number };
    expect(walAfterPreParse.success).toBe(true);
    expect(walAfterPreParse.walSizeBytes).toBe(0);
  });

  it("should map PRAGMA lock_status rows cleanly without attaching an undefined message", async () => {
    const spy = vi
      .spyOn(adapter, "executeReadQuery")
      .mockResolvedValueOnce({
        rows: [
          { database: "main", status: "shared" },
          { database: "temp", status: "unlocked" },
        ],
        rowCount: 2,
      });

    try {
      const res = (await tools.get("sqlite_active_locks")?.({})) as Record<
        string,
        unknown
      >;
      expect(res["success"]).toBe(true);
      expect(res["locks"]).toEqual([
        { database: "main", status: "shared" },
        { database: "temp", status: "unlocked" },
      ]);
      expect("message" in res).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it("should report exact WAL file byte size on file-backed and attached WAL databases", async () => {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "db-mcp-wal-test-"),
    );
    const mainDbPath = path.join(tmpDir, "main.db");
    const attachedDbPath = path.join(tmpDir, "attached.db");
    const fileAdapter = createTestAdapter();

    try {
      await fileAdapter.connect({
        type: "sqlite",
        connectionString: mainDbPath,
      });

      const fileTools = new Map<string, (params: unknown) => Promise<unknown>>();
      const ctx = { timestamp: new Date(), requestId: "wal-file-test" };
      for (const tool of fileAdapter.getToolDefinitions()) {
        fileTools.set(tool.name, (params) => tool.handler(params, ctx));
      }

      // Switch to DELETE mode first to verify non-WAL file-backed DB returns 0 bytes
      await fileAdapter.rawQuery("PRAGMA journal_mode = DELETE");
      await fileAdapter.executeQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, payload TEXT) STRICT",
      );
      const deleteModeRes = (await fileTools.get("sqlite_wal_size")?.({})) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(deleteModeRes.success).toBe(true);
      expect(deleteModeRes.walSizeBytes).toBe(0);

      // Enable WAL mode and write rows so main.db-wal is populated on disk
      await fileAdapter.rawQuery("PRAGMA journal_mode = WAL");
      await fileAdapter.executeQuery(
        "INSERT INTO items (payload) VALUES ('alpha'), ('beta'), ('gamma')",
      );

      const expectedMainWalSize = fs.statSync(`${mainDbPath}-wal`).size;
      expect(expectedMainWalSize).toBeGreaterThan(0);

      const walModeRes = (await fileTools.get("sqlite_wal_size")?.({
        database: "main",
      })) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(walModeRes.success).toBe(true);
      expect(walModeRes.walSizeBytes).toBe(expectedMainWalSize);

      // Attach a second database, enable WAL on it, and verify attached WAL size
      const escapedAttached = attachedDbPath.replace(/'/g, "''");
      await fileAdapter.rawQuery(
        `ATTACH DATABASE '${escapedAttached}' AS attached_wal`,
      );
      await fileAdapter.rawQuery("PRAGMA attached_wal.journal_mode = WAL");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_wal.logs (id INTEGER PRIMARY KEY, entry TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_wal.logs (entry) VALUES ('attached-entry-1')",
      );

      const expectedAttachedWalSize = fs.statSync(`${attachedDbPath}-wal`).size;
      expect(expectedAttachedWalSize).toBeGreaterThan(0);

      const attachedWalRes = (await fileTools.get("sqlite_wal_size")?.({
        database: "attached_wal",
      })) as {
        success: boolean;
        walSizeBytes?: number;
      };
      expect(attachedWalRes.success).toBe(true);
      expect(attachedWalRes.walSizeBytes).toBe(expectedAttachedWalSize);
    } finally {
      await fileAdapter.disconnect();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
