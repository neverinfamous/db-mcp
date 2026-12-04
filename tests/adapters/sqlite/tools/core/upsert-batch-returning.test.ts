/**
 * Native + WASM parity regression tests for `returning` column validation
 * in `sqlite_upsert` and `sqlite_batch_insert`.
 *
 * Ensures double-quoted nonexistent column names in `returning` fail closed
 * with `COLUMN_NOT_FOUND` (without inserting rows) on both Native (DQS=0)
 * and WASM/sql.js (DQS_DML enabled).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content in MCP tool response");
  }
  const first: unknown = result["content"][0];
  if (
    !isRecord(first) ||
    first["type"] !== "text" ||
    typeof first["text"] !== "string"
  ) {
    throw new Error("Missing text content in MCP tool response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response text");
  }
  return parsed;
}

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-returning-native-"),
    );
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: path.join(tempDir, "test.db"),
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  }
  const adapter = new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<{
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-returning-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("core"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "returning-test-client",
    version: "1.0.0",
  });

  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    client,
    close: async () => {
      await Promise.all([client.close(), mcpServer.close()]);
    },
  };
}

afterEach(() => {
  clearToolScopes();
});

describe.each(["wasm", "native"] as const)(
  "sqlite_upsert & sqlite_batch_insert returning column validation (%s)",
  (backend) => {
    it("rejects nonexistent returning columns with COLUMN_NOT_FOUND without mutating rows", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await adapter.executeQuery(
          "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
        );
        const { client, close } = await createMcpPair(adapter);
        try {
          const upsertRaw = await client.callTool({
            name: "sqlite_upsert",
            arguments: {
              table: "items",
              data: { id: 1, name: "Widget" },
              conflictColumns: ["id"],
              returning: ["nonexistent_col"],
            },
          });
          const upsertRes = parseToolResponse(upsertRaw);
          expect(upsertRes["success"]).toBe(false);
          expect(upsertRes["code"]).toBe("COLUMN_NOT_FOUND");
          expect(upsertRes["rowsAffected"]).toBe(0);

          const batchRaw = await client.callTool({
            name: "sqlite_batch_insert",
            arguments: {
              table: "items",
              rows: [{ id: 2, name: "Gadget" }],
              returning: ["nonexistent_col"],
            },
          });
          const batchRes = parseToolResponse(batchRaw);
          expect(batchRes["success"]).toBe(false);
          expect(batchRes["code"]).toBe("COLUMN_NOT_FOUND");
          expect(batchRes["rowsAffected"]).toBe(0);

          const countRes = await adapter.executeReadQuery(
            "SELECT COUNT(*) AS cnt FROM items",
          );
          expect(countRes.rows?.[0]?.["cnt"]).toBe(0);
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });

    it("allows wildcard, valid columns, and implicit rowid on rowid tables while rejecting rowid on WITHOUT ROWID tables", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      try {
        await adapter.executeQuery(
          "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
        );
        await adapter.executeQuery(
          "CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
        );
        const { client, close } = await createMcpPair(adapter);
        try {
          const upsertStar = parseToolResponse(
            await client.callTool({
              name: "sqlite_upsert",
              arguments: {
                table: "items",
                data: { id: 10, name: "Alpha" },
                conflictColumns: ["id"],
                returning: ["*"],
              },
            }),
          );
          expect(upsertStar["success"]).toBe(true);
          expect(upsertStar["rowsAffected"]).toBe(1);

          const batchRowid = parseToolResponse(
            await client.callTool({
              name: "sqlite_batch_insert",
              arguments: {
                table: "items",
                rows: [{ id: 11, name: "Beta" }],
                returning: ["rowid", "name"],
              },
            }),
          );
          expect(batchRowid["success"]).toBe(true);
          expect(batchRowid["rowsAffected"]).toBe(1);

          const wrRowidErr = parseToolResponse(
            await client.callTool({
              name: "sqlite_upsert",
              arguments: {
                table: "kv",
                data: { k: "a", v: "1" },
                conflictColumns: ["k"],
                returning: ["rowid"],
              },
            }),
          );
          expect(wrRowidErr["success"]).toBe(false);
          expect(wrRowidErr["code"]).toBe("COLUMN_NOT_FOUND");
        } finally {
          await close();
        }
      } finally {
        await cleanup();
      }
    });
  },
);
