import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MemoryUsageSchema,
  DatabaseStatsSchema,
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

describe("Monitoring Tools Part 2 (Memory Usage & Database Stats)", () => {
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
      requestId: "test-req-part2",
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
    expect(MemoryUsageSchema._zod.def.type).toBe("object");
    expect(DatabaseStatsSchema._zod.def.type).toBe("object");

    const memoryUsageJsonSchema = z.toJSONSchema(MemoryUsageSchema, {
      io: "input",
    });
    expect(memoryUsageJsonSchema.type).toBe("object");
    expect(memoryUsageJsonSchema.required).toBeUndefined();
    expect(memoryUsageJsonSchema.additionalProperties).toBe(false);
    expect(
      memoryUsageJsonSchema.properties !== undefined &&
        "database" in memoryUsageJsonSchema.properties,
    ).toBe(true);

    const databaseStatsJsonSchema = z.toJSONSchema(DatabaseStatsSchema, {
      io: "input",
    });
    expect(databaseStatsJsonSchema.type).toBe("object");
    expect(databaseStatsJsonSchema.required).toBeUndefined();
    expect(databaseStatsJsonSchema.additionalProperties).toBe(false);
    expect(
      databaseStatsJsonSchema.properties !== undefined &&
        "database" in databaseStatsJsonSchema.properties,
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
      const memTool = listed.tools.find(
        (t) => t.name === "sqlite_memory_usage",
      );
      const statsTool = listed.tools.find(
        (t) => t.name === "sqlite_database_stats",
      );

      expect(memTool?.inputSchema.additionalProperties).toBe(false);
      expect(statsTool?.inputSchema.additionalProperties).toBe(false);

      const memProps = memTool?.inputSchema.properties;
      expect(memProps).toBeDefined();
      expect(memProps !== undefined && "database" in memProps).toBe(true);

      const statsProps = statsTool?.inputSchema.properties;
      expect(statsProps).toBeDefined();
      expect(statsProps !== undefined && "database" in statsProps).toBe(true);

      const mcpMemRes = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { database: "  temp  " },
      });
      expect(mcpMemRes.isError).toBeUndefined();
      expect(extractToolPayload(mcpMemRes)).toMatchObject({
        success: true,
        pageCount: 0,
      });

      const mcpMemExtraErr = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { extra: true },
      });
      expect(mcpMemExtraErr.isError).toBe(true);
      expect(extractToolPayload(mcpMemExtraErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpMemEmptyErr = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { database: "" },
      });
      expect(mcpMemEmptyErr.isError).toBe(true);
      expect(extractToolPayload(mcpMemEmptyErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpMemTooLongErr = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { database: "a".repeat(101) },
      });
      expect(mcpMemTooLongErr.isError).toBe(true);
      expect(extractToolPayload(mcpMemTooLongErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpMemNotFound = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { database: "nonexistent_db" },
      });
      expect(extractToolPayload(mcpMemNotFound)).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        category: "resource",
      });

      const mcpMemInvalidIdent = await client.callTool({
        name: "sqlite_memory_usage",
        arguments: { database: "main.sub" },
      });
      expect(extractToolPayload(mcpMemInvalidIdent)).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
        category: "validation",
      });

      const mcpStatsRes = await client.callTool({
        name: "sqlite_database_stats",
        arguments: { database: "  temp  " },
      });
      expect(mcpStatsRes.isError).toBeUndefined();
      expect(extractToolPayload(mcpStatsRes)).toMatchObject({
        success: true,
        stats: {
          dbSizeBytes: 0,
          journalMode: "delete",
        },
      });

      const mcpStatsExtraErr = await client.callTool({
        name: "sqlite_database_stats",
        arguments: { extra: true },
      });
      expect(mcpStatsExtraErr.isError).toBe(true);
      expect(extractToolPayload(mcpStatsExtraErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpStatsEmptyErr = await client.callTool({
        name: "sqlite_database_stats",
        arguments: { database: "   " },
      });
      expect(mcpStatsEmptyErr.isError).toBe(true);
      expect(extractToolPayload(mcpStatsEmptyErr)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const mcpStatsNotFound = await client.callTool({
        name: "sqlite_database_stats",
        arguments: { database: "a".repeat(100) },
      });
      expect(extractToolPayload(mcpStatsNotFound)).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        category: "resource",
      });

      const mcpStatsInvalidIdent = await client.callTool({
        name: "sqlite_database_stats",
        arguments: { database: "main\x00" },
      });
      expect(extractToolPayload(mcpStatsInvalidIdent)).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
        category: "validation",
      });
    } finally {
      await client.close();
      await mcpServer.close();
    }

    const preParsedMem = MemoryUsageSchema.parse({ database: "  main  " });
    const memAfterPreParse = (await tools.get("sqlite_memory_usage")?.(
      preParsedMem,
    )) as Record<string, unknown>;
    expect(memAfterPreParse["success"]).toBe(true);
    expect("message" in memAfterPreParse).toBe(false);

    const preParsedStats = DatabaseStatsSchema.parse({ database: "  main  " });
    const statsAfterPreParse = (await tools.get("sqlite_database_stats")?.(
      preParsedStats,
    )) as Record<string, unknown>;
    expect(statsAfterPreParse["success"]).toBe(true);
    expect("message" in statsAfterPreParse).toBe(false);
  });

  it("should accurately compute file-backed vs memory-backed memory usage and database stats across attached databases", async () => {
    const tmpDir = await fs.promises.mkdtemp(
      path.join(os.tmpdir(), "db-mcp-mon-part2-"),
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
      const ctx = { timestamp: new Date(), requestId: "mon-part2-file-test" };
      for (const tool of fileAdapter.getToolDefinitions()) {
        fileTools.set(tool.name, (params) => tool.handler(params, ctx));
      }

      await fileAdapter.rawQuery("PRAGMA journal_mode = WAL");
      await fileAdapter.executeQuery(
        "CREATE TABLE records (id INTEGER PRIMARY KEY, body TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO records (body) VALUES ('row-1'), ('row-2'), ('row-3')",
      );

      // Positive cache_size (in pages): 2 pages -> cacheSizeBytes = 2 * pageSize
      await fileAdapter.rawQuery("PRAGMA main.cache_size = 2");
      const mainMemSmallCache = (await fileTools.get("sqlite_memory_usage")?.({
        database: "main",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        cacheSizeBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(mainMemSmallCache.success).toBe(true);
      expect(mainMemSmallCache.pageSize).toBeGreaterThan(0);
      expect(mainMemSmallCache.pageCount).toBeGreaterThanOrEqual(2);
      expect(mainMemSmallCache.cacheSizeBytes).toBe(
        2 * (mainMemSmallCache.pageSize ?? 0),
      );
      expect(mainMemSmallCache.estimatedMemoryBytes).toBe(
        Math.min(
          (mainMemSmallCache.pageCount ?? 0) *
            (mainMemSmallCache.pageSize ?? 0),
          mainMemSmallCache.cacheSizeBytes ?? 0,
        ),
      );

      const mainStats = (await fileTools.get("sqlite_database_stats")?.({
        database: "main",
      })) as {
        success: boolean;
        stats?: {
          version: string;
          dbSizeBytes: number;
          journalMode: string;
          compileOptions: string[];
        };
      };
      expect(mainStats.success).toBe(true);
      expect(mainStats.stats?.journalMode.toLowerCase()).toBe("wal");
      expect(mainStats.stats?.dbSizeBytes).toBe(
        (mainMemSmallCache.pageCount ?? 0) * (mainMemSmallCache.pageSize ?? 0),
      );
      expect(mainStats.stats?.compileOptions.length).toBeGreaterThan(0);

      // Attach a second file-backed database with negative cache_size (in KiB)
      const escapedAttached = attachedDbPath.replace(/'/g, "''");
      await fileAdapter.rawQuery(
        `ATTACH DATABASE '${escapedAttached}' AS attached_metrics`,
      );
      await fileAdapter.rawQuery("PRAGMA attached_metrics.journal_mode = DELETE");
      await fileAdapter.rawQuery("PRAGMA attached_metrics.cache_size = -64");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_metrics.events (id INTEGER PRIMARY KEY, label TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_metrics.events (label) VALUES ('ev-1')",
      );

      const attachedMem = (await fileTools.get("sqlite_memory_usage")?.({
        database: "attached_metrics",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        cacheSizeBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(attachedMem.success).toBe(true);
      expect(attachedMem.cacheSizeBytes).toBe(64 * 1024);
      expect(attachedMem.estimatedMemoryBytes).toBe(
        (attachedMem.pageCount ?? 0) * (attachedMem.pageSize ?? 0),
      );

      const attachedStats = (await fileTools.get("sqlite_database_stats")?.({
        database: "attached_metrics",
      })) as {
        success: boolean;
        stats?: {
          version: string;
          dbSizeBytes: number;
          journalMode: string;
          compileOptions: string[];
        };
      };
      expect(attachedStats.success).toBe(true);
      expect(attachedStats.stats?.journalMode.toLowerCase()).toBe("delete");
      expect(attachedStats.stats?.dbSizeBytes).toBe(
        (attachedMem.pageCount ?? 0) * (attachedMem.pageSize ?? 0),
      );

      // Populate temp database and attach an in-memory database to verify memory-backed estimation
      await fileAdapter.executeQuery(
        "CREATE TEMP TABLE temp_metrics (id INTEGER PRIMARY KEY, val TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO temp_metrics (val) VALUES ('tmp-1'), ('tmp-2')",
      );
      const populatedTempMem = (await fileTools.get("sqlite_memory_usage")?.({
        database: "temp",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(populatedTempMem.success).toBe(true);
      expect(populatedTempMem.pageCount).toBeGreaterThan(0);
      expect(populatedTempMem.estimatedMemoryBytes).toBe(
        (populatedTempMem.pageCount ?? 0) * (populatedTempMem.pageSize ?? 0),
      );

      await fileAdapter.rawQuery("ATTACH DATABASE ':memory:' AS attached_mem");
      await fileAdapter.executeQuery(
        "CREATE TABLE attached_mem.items (id INTEGER PRIMARY KEY, label TEXT) STRICT",
      );
      await fileAdapter.executeQuery(
        "INSERT INTO attached_mem.items (label) VALUES ('mem-1')",
      );
      const attachedInMemory = (await fileTools.get("sqlite_memory_usage")?.({
        database: "attached_mem",
      })) as {
        success: boolean;
        estimatedMemoryBytes?: number;
        pageCount?: number;
        pageSize?: number;
      };
      expect(attachedInMemory.success).toBe(true);
      expect(attachedInMemory.pageCount).toBeGreaterThan(0);
      expect(attachedInMemory.estimatedMemoryBytes).toBe(
        (attachedInMemory.pageCount ?? 0) * (attachedInMemory.pageSize ?? 0),
      );

      const attachedInMemoryStats = (await fileTools.get(
        "sqlite_database_stats",
      )?.({
        database: "attached_mem",
      })) as {
        success: boolean;
        stats?: { dbSizeBytes: number; journalMode: string };
      };
      expect(attachedInMemoryStats.success).toBe(true);
      expect(attachedInMemoryStats.stats?.journalMode.toLowerCase()).toBe(
        "memory",
      );
      expect(attachedInMemoryStats.stats?.dbSizeBytes).toBe(
        (attachedInMemory.pageCount ?? 0) * (attachedInMemory.pageSize ?? 0),
      );
    } finally {
      await fileAdapter.disconnect();
      await fs.promises.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
