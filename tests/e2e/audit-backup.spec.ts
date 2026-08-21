/**
 * E2E Tests: Audit Backup Snapshots
 *
 * Spawns a server with --audit-backup enabled and verifies:
 * 1. DDL tool calls produce pre-mutation snapshots on disk
 * 2. sqlite_audit_list_backups returns available snapshots
 * 3. sqlite_audit_diff_backup detects schema drift after drop
 * 4. sqlite_audit_restore_backup dryRun previews DDL without executing
 * 5. Tools return structured error when backup is not enabled
 */

import { rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

import { test, expect } from "@playwright/test";
import {
  startServer,
  stopServer,
  createClient,
  callToolAndParse,
  expectHandlerError,
} from "./helpers.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

test.describe.configure({ mode: "serial" });

let BACKUP_PORT_BASE = 3160;

function auditDir(suffix: string): string {
  return join(tmpdir(), `sqlite-backup-e2e-${suffix}-${Date.now()}`);
}

async function waitForSnapshots(
  client: Client,
  minCount: number,
  maxAttempts = 20,
  intervalMs = 500,
): Promise<Record<string, unknown>> {
  for (let i = 0; i < maxAttempts; i++) {
    const result = await callToolAndParse(client, "sqlite_audit_list_backups", {});
    if (typeof result.count === "number" && result.count >= minCount) {
      return result;
    }
    await delay(intervalMs);
  }
  throw new Error(
    `Expected at least ${minCount} snapshot(s) after ${maxAttempts * intervalMs}ms`,
  );
}

test.describe("Audit Log & Backup Integration", () => {
  test.beforeAll(({}, testInfo) => {
    const isNative = testInfo.project.name === "native";
    BACKUP_PORT_BASE = isNative ? 3260 : 3160;
  });

  test("truncate produces snapshot and list_backups returns it", async () => {
    const TEMP_TABLE = "e2e_backup_truncate";
    const port = BACKUP_PORT_BASE;
    const dir = auditDir("list");
    await mkdir(dir, { recursive: true });
    // Note: audit-log uses .db file, but backup snapshots are stored in the dir alongside it
    const logPath = join(dir, "audit.db");

    await startServer(
      port,
      [
        "--audit-log",
        logPath,
        "--audit-backup",
        "--tool-filter",
        "core,schema,admin",
      ],
      "backup-list",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "val", type: "TEXT" },
        ],
      });

      await callToolAndParse(client, "sqlite_write_query", {
        query: `INSERT INTO ${TEMP_TABLE} (val) VALUES ('test_data')`,
      });

      // Drop triggers a pre-mutation snapshot
      await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });

      // Wait for the snapshot to appear
      const listResult = await waitForSnapshots(client, 1);

      expect(listResult.success).toBe(true);
      expect(typeof listResult.count).toBe("number");
      expect(listResult.count as number).toBeGreaterThanOrEqual(1);

      const snapshots = listResult.snapshots as Array<Record<string, unknown>>;
      expect(snapshots.length).toBeGreaterThanOrEqual(1);

      const snap = snapshots[snapshots.length - 1]!;
      expect(snap.tool).toBe("sqlite_drop_table");
      expect(typeof snap.target).toBe("string");
      expect(typeof snap.timestamp).toBe("string");
      expect(typeof snap.filename).toBe("string");

      const filtered = await callToolAndParse(client, "sqlite_audit_list_backups", {
        tool: "sqlite_drop_table",
      });
      expect(filtered.success).toBe(true);
      expect(filtered.count as number).toBeGreaterThanOrEqual(1);
    } finally {
      try {
        if (client) {
          await callToolAndParse(client, "sqlite_drop_table", {
            table: TEMP_TABLE,
          });
        }
      } catch {
        // ignore
      }
      if (client) await client.close();
      stopServer(port);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("diff_backup returns snapshot and current DDL for comparison", async () => {
    const TEMP_TABLE = "e2e_backup_diff";
    const port = BACKUP_PORT_BASE + 1;
    const dir = auditDir("diff");
    await mkdir(dir, { recursive: true });
    const logPath = join(dir, "audit.db");

    await startServer(
      port,
      [
        "--audit-log",
        logPath,
        "--audit-backup",
        "--tool-filter",
        "core,schema,admin",
      ],
      "backup-diff",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "name", type: "TEXT", notNull: true },
        ],
      });

      await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });

      const listResult = await waitForSnapshots(client, 1);
      const snapshots = (
        listResult.snapshots as Array<Record<string, unknown>>
      ).filter((s) => s.tool === "sqlite_drop_table");
      expect(snapshots.length).toBeGreaterThanOrEqual(1);

      const filename = snapshots[snapshots.length - 1]!.filename as string;

      const diffResult = await callToolAndParse(
        client,
        "sqlite_audit_diff_backup",
        {
          filename,
          compact: false,
        },
      );

      expect(diffResult.success).toBe(true);
      expect(Array.isArray(diffResult.diffs)).toBe(true);
      expect((diffResult.diffs as any[]).length).toBeGreaterThanOrEqual(0);
      expect(typeof diffResult.snapshotTimestamp).toBe("string");
      expect(typeof diffResult.snapshotTarget).toBe("string");

      // Verify diffs array contains our table modifications
      const diffs = diffResult.diffs as any[];
      const tempTableDiffs = diffs.filter(d => d.object === TEMP_TABLE);
      expect(tempTableDiffs.length).toBeGreaterThan(0);
    } finally {
      try {
        if (client) {
          await callToolAndParse(client, "sqlite_drop_table", {
            table: TEMP_TABLE,
          });
        }
      } catch {
        // ignore
      }
      if (client) await client.close();
      stopServer(port);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("restore_backup dryRun previews DDL without executing", async () => {
    const TEMP_TABLE = "e2e_backup_restore";
    const port = BACKUP_PORT_BASE + 2;
    const dir = auditDir("restore");
    await mkdir(dir, { recursive: true });
    const logPath = join(dir, "audit.db");

    await startServer(
      port,
      [
        "--audit-log",
        logPath,
        "--audit-backup",
        "--tool-filter",
        "core,schema,admin",
      ],
      "backup-restore",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "data", type: "TEXT" },
        ],
      });

      await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });

      const listResult = await waitForSnapshots(client, 1);
      const snapshots = (
        listResult.snapshots as Array<Record<string, unknown>>
      ).filter((s) => s.tool === "sqlite_drop_table");
      const filename = snapshots[snapshots.length - 1]!.filename as string;

      const restoreResult = await callToolAndParse(
        client,
        "sqlite_audit_restore_backup",
        { filename, dryRun: true },
      );

      expect(restoreResult.success).toBe(true);
      expect(restoreResult.dryRun).toBe(true);
      expect(typeof restoreResult.ddl).toBe("string");
      expect((restoreResult.ddl as string).length).toBeGreaterThan(0);

      const descResult = await callToolAndParse(client, "sqlite_describe_table", {
        table: TEMP_TABLE,
      });
      expect(descResult.success).toBe(false);
    } finally {
      if (client) await client.close();
      stopServer(port);
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  test("tools return structured error when backup is not enabled", async () => {
    const port = BACKUP_PORT_BASE + 3;

    await startServer(
      port,
      ["--tool-filter", "core,schema,admin"],
      "backup-disabled",
    );

    let client: Client | undefined;
    try {
      client = await createClient(`http://127.0.0.1:${port}`);

      const listRes = await client.callTool({ name: "sqlite_audit_list_backups", arguments: {} });
      expect(listRes.isError).toBe(true);
      expect((listRes.content[0] as any).text).toContain("not found");

      const diffRes = await client.callTool({ name: "sqlite_audit_diff_backup", arguments: { filename: "fake.snapshot.json.gz" } });
      expect(diffRes.isError).toBe(true);

      const restoreRes = await client.callTool({ name: "sqlite_audit_restore_backup", arguments: { filename: "fake.snapshot.json.gz" } });
      expect(restoreRes.isError).toBe(true);
    } finally {
      if (client) await client.close();
      stopServer(port);
    }
  });


});
