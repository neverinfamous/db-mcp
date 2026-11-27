/**
 * E2E Tests: Audit Log
 *
 * Spawns a server with --audit-log enabled and verifies:
 * 1. Write-scoped tool calls produce SystemDb audit entries
 * 2. Read-scoped tool calls (core group) are NOT logged
 * 3. sqlite://audit resource returns recent entries
 * 4. --audit-redact omits tool arguments from entries
 */

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import yaml from "yaml";
import { test, expect } from "@playwright/test";
import {
  startServer,
  stopServer,
  createClient,
  callToolRaw,
} from "./helpers.js";
import Database from "better-sqlite3";

test.describe.configure({ mode: "serial" });

const AUDIT_PORT_BASE = 3150;
const AUDIT_FILTER = "core,transactions,schema";
let writeLogPath = "";
let redactLogPath = "";
let readsLogPath = "";

function clearAuditDb(path: string): void {
  const db = new Database(path, { timeout: 5000 });
  try {
    db.exec("DELETE FROM audit_logs");
  } finally {
    db.close();
  }
}

async function readAuditLogWithRetry(
  path: string,
  predicate?: (entry: Record<string, unknown>) => boolean,
  maxAttempts = 100,
  intervalMs = 50,
): Promise<Array<Record<string, unknown>>> {
  let matchedEntries: Array<Record<string, unknown>> = [];
  await expect
    .poll(
      () => {
        try {
          const db = new Database(path, { readonly: true, timeout: 1000 });
          let rows: any[] = [];
          try {
            const stmt = db.prepare("SELECT * FROM audit_logs ORDER BY timestamp ASC");
            rows = stmt.all() as any[];
          } finally {
            db.close();
          }
          if (rows.length > 0) {
            const mapped: Array<Record<string, unknown>> = rows.map((r) => ({
              ...r,
              args: r.argsJson ? JSON.parse(r.argsJson) : undefined,
              scopes: r.scopesJson ? JSON.parse(r.scopesJson) : undefined,
            }));
            if (!predicate || mapped.some(predicate)) {
              matchedEntries = mapped;
              return true;
            }
          }
        } catch {
          // DB might not be created yet, or table might not exist
        }
        return false;
      },
      {
        message: `Audit log DB ${path} not found or matching entry missing after ${maxAttempts * intervalMs}ms`,
        timeout: maxAttempts * intervalMs,
        intervals: [intervalMs],
      },
    )
    .toBe(true);
  return matchedEntries;
}

test.describe("Audit Log", () => {
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    const runId = randomUUID();
    writeLogPath = join(tmpdir(), `sqlite-audit-e2e-write-${runId}.db`);
    redactLogPath = join(tmpdir(), `sqlite-audit-e2e-redact-${runId}.db`);
    readsLogPath = join(tmpdir(), `sqlite-audit-e2e-reads-${runId}.db`);
    await Promise.all([
      startServer(
        AUDIT_PORT_BASE,
        ["--audit-log", writeLogPath, "--tool-filter", AUDIT_FILTER],
        "audit-write",
      ),
      startServer(
        AUDIT_PORT_BASE + 1,
        ["--audit-log", redactLogPath, "--audit-redact", "--tool-filter", AUDIT_FILTER],
        "audit-redact",
      ),
      startServer(
        AUDIT_PORT_BASE + 2,
        ["--audit-log", readsLogPath, "--audit-reads", "--tool-filter", AUDIT_FILTER],
        "audit-reads",
      ),
    ]);
    const [writeClient, redactClient] = await Promise.all([
      createClient(`http://127.0.0.1:${AUDIT_PORT_BASE}`),
      createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 1}`),
    ]);
    try {
      await Promise.all([
        callToolRaw(writeClient, "sqlite_create_table", {
          table: "test_audit",
          columns: [{ name: "id", type: "INTEGER" }],
          ifNotExists: true,
        }),
        callToolRaw(redactClient, "sqlite_create_table", {
          table: "test_audit",
          columns: [{ name: "id", type: "INTEGER" }],
          ifNotExists: true,
        }),
      ]);
      // Ensure setup DDL audit entries flush before clearing so Test 2 sees an empty log
      await Promise.all([
        readAuditLogWithRetry(writeLogPath, (e) => e["tool"] === "sqlite_create_table"),
        readAuditLogWithRetry(redactLogPath, (e) => e["tool"] === "sqlite_create_table"),
      ]);
    } finally {
      await Promise.all([writeClient.close(), redactClient.close()]);
    }

    clearAuditDb(writeLogPath);
    clearAuditDb(redactLogPath);
  });

  test.afterAll(async () => {
    await Promise.all([
      stopServer(AUDIT_PORT_BASE),
      stopServer(AUDIT_PORT_BASE + 1),
      stopServer(AUDIT_PORT_BASE + 2),
    ]);
    const cleanupPaths = [writeLogPath, redactLogPath, readsLogPath]
      .filter((base) => base.length > 0)
      .flatMap((base) => ["", "-wal", "-shm"].map((suffix) => `${base}${suffix}`));
    await Promise.all(
      cleanupPaths.map((p) => rm(p, { force: true }).catch(() => {})),
    );
  });

  test("write-scoped tool calls produce audit entries", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE}`);
    try {
      // Execute write query (write scope) — should be logged
      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });

      const entries = await readAuditLogWithRetry(
        writeLogPath,
        (e) => e["tool"] === "sqlite_write_query",
      );
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const entry = entries[entries.length - 1]!;
      expect(entry.tool).toBe("sqlite_write_query");
      expect(entry.category).toBe("write");
      expect(entry.success).toBe(1);
      expect(typeof entry.timestamp).toBe("string");
      expect(typeof entry.durationMs).toBe("number");
      expect(entry.args).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  test("read-scoped tool calls are NOT logged", async () => {
    // Runs on AUDIT_PORT_BASE + 1 before any write query is sent to it
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 1}`);
    try {
      // Execute only read-scope tools, then issue a write flush sentinel (FIFO ordering ensures prior reads would already be flushed)
      await callToolRaw(client, "sqlite_read_query", { query: "SELECT 1 AS n" });
      await callToolRaw(client, "sqlite_list_tables", {});
      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (999)" });

      const entries = await readAuditLogWithRetry(
        redactLogPath,
        (e) => e["tool"] === "sqlite_write_query",
      );
      expect(entries.some((e) => e["tool"] === "sqlite_read_query")).toBe(false);
      expect(entries.some((e) => e["tool"] === "sqlite_list_tables")).toBe(false);
    } finally {
      await client.close();
    }
  });

  test("sqlite://audit resource returns recent entries", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE}`);
    try {
      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });
      await readAuditLogWithRetry(
        writeLogPath,
        (e) => e["tool"] === "sqlite_write_query",
      );

      // Read the audit resource
      const resource = await client.readResource({ uri: "sqlite://audit" });
      expect(resource.contents).toBeDefined();
      expect(resource.contents.length).toBeGreaterThan(0);

      const text = (resource.contents[0] as any).text!;
      const body = yaml.parse(text) as {
        entries: Array<Record<string, unknown>>;
        stats: { totalEntries: number };
      };
      expect(body.entries.length).toBeGreaterThanOrEqual(1);
      expect(body.stats.totalEntries).toBeGreaterThanOrEqual(1);
      expect(body.entries[body.entries.length - 1]!.tool).toBe("sqlite_write_query");
    } finally {
      await client.close();
    }
  });

  test("--audit-redact omits tool arguments from entries", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 1}`);
    try {
      await callToolRaw(client, "sqlite_write_query", { query: "INSERT INTO test_audit (id) VALUES (1)" });

      const entries = await readAuditLogWithRetry(
        redactLogPath,
        (e) => e["tool"] === "sqlite_write_query",
      );
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const entry = entries[entries.length - 1]!;
      expect(entry.tool).toBe("sqlite_write_query");
      expect(entry.success).toBe(1);
      expect(entry.args).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  test("--audit-reads logs read-scoped tools with compact entries", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 2}`);
    try {
      await callToolRaw(client, "sqlite_read_query", { query: "SELECT 1 AS n" });

      const entries = await readAuditLogWithRetry(
        readsLogPath,
        (e) => e["tool"] === "sqlite_read_query",
      );
      expect(entries.length).toBeGreaterThanOrEqual(1);

      const readEntry = entries.find((e) => e.tool === "sqlite_read_query");
      expect(readEntry).toBeDefined();
      expect(readEntry!.category).toBe("read");
      expect(readEntry!.success).toBe(1);
      expect(readEntry!.args).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  test("audit entries include tokenEstimate > 0", async () => {
    const entries = await readAuditLogWithRetry(
      writeLogPath,
      (e) => e["tool"] === "sqlite_write_query",
    );
    expect(entries.length).toBeGreaterThanOrEqual(1);

    const entry = entries[entries.length - 1]!;
    expect(entry.tool).toBe("sqlite_write_query");
    expect(typeof entry.tokenEstimate).toBe("number");
    expect(entry.tokenEstimate as number).toBeGreaterThan(0);
  });
});
