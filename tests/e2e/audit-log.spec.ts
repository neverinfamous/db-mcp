/**
 * E2E Tests: Audit Log
 *
 * Spawns a server with --audit-log enabled and verifies:
 * 1. Write-scoped tool calls produce SystemDb audit entries
 * 2. Read-scoped tool calls (core group) are NOT logged
 * 3. sqlite://audit resource returns recent entries
 * 4. --audit-redact omits tool arguments from entries
 */

import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { test, expect } from "@playwright/test";
import {
  startServer,
  stopServer,
  createClient,
  callToolRaw,
} from "./helpers.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import Database from "better-sqlite3";

test.describe.configure({ mode: "serial" });

let AUDIT_PORT_BASE = 3150;
const AUDIT_FILTER = "core,transactions,schema";

function auditLogPath(suffix: string): string {
  return join(tmpdir(), `sqlite-audit-e2e-${suffix}-${Date.now()}.db`);
}

async function readAuditLogWithRetry(
  path: string,
  maxAttempts = 15,
  intervalMs = 500,
): Promise<Array<Record<string, unknown>>> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const db = new Database(path, { readonly: true });
      const stmt = db.prepare("SELECT * FROM audit_logs ORDER BY timestamp ASC");
      const rows = stmt.all() as any[];
      db.close();
      if (rows.length > 0) {
        return rows.map(r => ({
          ...r,
          args: r.argsJson ? JSON.parse(r.argsJson) : undefined,
          scopes: r.scopesJson ? JSON.parse(r.scopesJson) : undefined
        }));
      }
    } catch {
      // DB might not be created yet, or table might not exist
    }
    await delay(intervalMs);
  }
  throw new Error(`Audit log DB ${path} not found or empty after ${maxAttempts * intervalMs}ms`);
}

test.describe("Audit Log", () => {
  test.beforeAll(({}, testInfo) => {
    const isNative = testInfo.project.name === "native";
    AUDIT_PORT_BASE = isNative ? 3250 : 3150;
  });

  test("write-scoped tool calls produce audit entries", async () => {
    const port = AUDIT_PORT_BASE;
    const logPath = auditLogPath("write");

    await startServer(
      port,
      ["--audit-log", logPath, "--tool-filter", AUDIT_FILTER],
      "audit-write",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      // Execute write query (write scope) — should be logged
      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });

      const entries = await readAuditLogWithRetry(logPath);
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const entry = entries[entries.length - 1]!;
      expect(entry.tool).toBe("sqlite_write_query");
      expect(entry.category).toBe("write");
      expect(entry.success).toBe(1);
      expect(typeof entry.timestamp).toBe("string");
      expect(typeof entry.durationMs).toBe("number");
      expect(entry.args).toBeUndefined();


    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });

  test("read-scoped tool calls are NOT logged", async () => {
    const port = AUDIT_PORT_BASE + 1;
    const logPath = auditLogPath("readonly");

    await startServer(
      port,
      ["--audit-log", logPath, "--tool-filter", AUDIT_FILTER],
      "audit-readonly",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      // Execute only read-scope tools
      await callToolRaw(client, "sqlite_read_query", { query: "SELECT 1 AS n" });
      await callToolRaw(client, "sqlite_list_tables", {});

      await delay(2000);

      let entries = [];
      try {
        const db = new Database(logPath, { readonly: true });
        entries = db.prepare("SELECT * FROM audit_logs").all();
        db.close();
      } catch {
        // Table or DB might not exist, which is also fine
      }
      expect(entries.length).toBe(0);
    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });

  test("sqlite://audit resource returns recent entries", async () => {
    const port = AUDIT_PORT_BASE + 2;
    const logPath = auditLogPath("resource");

    await startServer(
      port,
      ["--audit-log", logPath, "--tool-filter", AUDIT_FILTER],
      "audit-resource",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });
      await readAuditLogWithRetry(logPath);

      // Read the audit resource
      const resource = await client.readResource({ uri: "sqlite://audit" });
      expect(resource.contents).toBeDefined();
      expect(resource.contents.length).toBeGreaterThan(0);

      const text = (resource.contents[0] as any).text!;
      const body = JSON.parse(text.replace(/[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/, '$1')) as {
        entries: Array<Record<string, unknown>>;
        stats: { totalEntries: number };
      };
      expect(body.entries.length).toBeGreaterThanOrEqual(1);
      expect(body.stats.totalEntries).toBeGreaterThanOrEqual(1);
      expect(body.entries[body.entries.length - 1]!.tool).toBe("sqlite_write_query");


    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });

  test("--audit-redact omits tool arguments from entries", async () => {
    const port = AUDIT_PORT_BASE + 3;
    const logPath = auditLogPath("redact");

    await startServer(
      port,
      ["--audit-log", logPath, "--audit-redact", "--tool-filter", AUDIT_FILTER],
      "audit-redact",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });

      const entries = await readAuditLogWithRetry(logPath);
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const entry = entries[entries.length - 1]!;
      expect(entry.tool).toBe("sqlite_write_query");
      expect(entry.success).toBe(1);
      expect(entry.args).toBeUndefined();


    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });

  test("--audit-reads logs read-scoped tools with compact entries", async () => {
    const port = AUDIT_PORT_BASE + 4;
    const logPath = auditLogPath("reads");

    await startServer(
      port,
      ["--audit-log", logPath, "--audit-reads", "--tool-filter", AUDIT_FILTER],
      "audit-reads",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolRaw(client, "sqlite_read_query", { query: "SELECT 1 AS n" });

      const entries = await readAuditLogWithRetry(logPath);
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const readEntry = entries.find((e) => e.tool === "sqlite_read_query");
      expect(readEntry).toBeDefined();
      expect(readEntry!.category).toBe("read");
      expect(readEntry!.success).toBe(1);
      expect(readEntry!.args).toBeUndefined();
    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });

  test("audit entries include tokenEstimate > 0", async () => {
    const port = AUDIT_PORT_BASE + 5;
    const logPath = auditLogPath("tokens");

    await startServer(
      port,
      ["--audit-log", logPath, "--tool-filter", AUDIT_FILTER],
      "audit-tokens",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });

      const entries = await readAuditLogWithRetry(logPath);
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const entry = entries[entries.length - 1]!;
      expect(entry.tool).toBe("sqlite_write_query");
      expect(typeof entry.tokenEstimate).toBe("number");
      expect(entry.tokenEstimate as number).toBeGreaterThan(0);


    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(logPath, { force: true }).catch(() => {});
    }
  });


});
