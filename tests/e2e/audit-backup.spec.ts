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

import { randomUUID } from "node:crypto";
import { rm, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import { test, expect } from "@playwright/test";
import {
  startServer,
  stopServer,
  createClient,
  getBaseURL,
  callToolAndParse,
  expectSuccess,
} from "./helpers.js";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";

test.describe.configure({ mode: "serial" });

const BACKUP_PORT_BASE = 3160;
const sharedDir = join(tmpdir(), `sqlite-backup-e2e-${randomUUID()}`);

function isRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null;
}

async function waitForSnapshots(
  client: Client,
  minCount: number,
  maxAttempts = 100,
  intervalMs = 50,
): Promise<Record<string, unknown>> {
  let latest: Record<string, unknown> = {};
  await expect
    .poll(
      async () => {
        latest = await callToolAndParse(client, "sqlite_audit_list_backups", {});
        return typeof latest.count === "number" ? latest.count : -1;
      },
      { timeout: maxAttempts * intervalMs, intervals: [intervalMs] },
    )
    .toBeGreaterThanOrEqual(minCount);
  return latest;
}

test.describe("Audit Log & Backup Integration", () => {
  test.beforeAll(async () => {
    await mkdir(sharedDir, { recursive: true });
    await rm(join(sharedDir, "backups"), { recursive: true, force: true }).catch(
      () => {},
    );
    await mkdir(join(sharedDir, "backups"), { recursive: true });
    const logPath = join(sharedDir, "audit.db");

    await startServer(
      BACKUP_PORT_BASE,
      [
        "--audit-log",
        logPath,
        "--audit-backup",
        "--tool-filter",
        "core,schema,admin",
      ],
      "backup-shared",
    );
  });

  test.afterAll(async () => {
    await stopServer(BACKUP_PORT_BASE);
    await rm(sharedDir, { recursive: true, force: true }).catch(() => {});
  });

  test("truncate produces snapshot and list_backups returns it", async () => {
    const TEMP_TABLE = "e2e_backup_truncate";
    const client = await createClient(`http://127.0.0.1:${BACKUP_PORT_BASE}`);
    try {
      const createRes = await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "val", type: "TEXT" },
        ],
      });
      expectSuccess(createRes);

      const writeRes = await callToolAndParse(client, "sqlite_write_query", {
        query: `INSERT INTO ${TEMP_TABLE} (val) VALUES ('test_data')`,
      });
      expectSuccess(writeRes);

      // Drop triggers a pre-mutation snapshot
      const dropRes = await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });
      expectSuccess(dropRes);

      // Wait for the snapshot to appear
      const listResult = await waitForSnapshots(client, 1);

      expect(listResult.success).toBe(true);
      expect(typeof listResult.count).toBe("number");
      if (typeof listResult.count === "number") {
        expect(listResult.count).toBeGreaterThanOrEqual(1);
      }

      const snapshots = Array.isArray(listResult.snapshots)
        ? listResult.snapshots.filter(isRecord)
        : [];
      expect(snapshots.length).toBeGreaterThanOrEqual(1);

      const snap = snapshots[snapshots.length - 1];
      expect(snap).toBeDefined();
      expect(snap?.["tool"]).toBe("sqlite_drop_table");
      expect(typeof snap?.["target"]).toBe("string");
      expect(typeof snap?.["timestamp"]).toBe("string");
      expect(typeof snap?.["filename"]).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("diff_backup returns snapshot and current DDL for comparison", async () => {
    const TEMP_TABLE = "e2e_backup_diff";
    const client = await createClient(`http://127.0.0.1:${BACKUP_PORT_BASE}`);
    try {
      const createRes = await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "name", type: "TEXT", nullable: false },
        ],
      });
      expectSuccess(createRes);

      const dropRes = await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });
      expectSuccess(dropRes);

      const listResult = await waitForSnapshots(client, 2);
      const snapshots = (
        Array.isArray(listResult.snapshots)
          ? listResult.snapshots.filter(isRecord)
          : []
      ).filter((s) => s["tool"] === "sqlite_drop_table" && s["target"] === TEMP_TABLE);
      expect(snapshots.length).toBeGreaterThanOrEqual(1);

      const filename = snapshots[0]?.["filename"];
      expect(typeof filename).toBe("string");

      const diffResult = await callToolAndParse(
        client,
        "sqlite_audit_diff_backup",
        {
          filename: typeof filename === "string" ? filename : "",
        },
      );

      expect(diffResult.success).toBe(true);
      expect(Array.isArray(diffResult.diffs)).toBe(true);
      expect(typeof diffResult.snapshotTimestamp).toBe("string");
      expect(typeof diffResult.snapshotTarget).toBe("string");

      // Verify diffs array contains our table modifications
      const diffs = Array.isArray(diffResult.diffs)
        ? diffResult.diffs.filter(isRecord)
        : [];
      expect(diffs.length).toBeGreaterThanOrEqual(0);
      const tempTableDiffs = diffs.filter((d) => d["object"] === TEMP_TABLE);
      expect(tempTableDiffs.length).toBeGreaterThan(0);
      expect(tempTableDiffs[0]?.["status"]).toBe("removed");
    } finally {
      await client.close();
    }
  });

  test("restore_backup dryRun previews DDL without executing", async () => {
    const TEMP_TABLE = "e2e_backup_restore";
    const client = await createClient(`http://127.0.0.1:${BACKUP_PORT_BASE}`);
    try {
      const createRes = await callToolAndParse(client, "sqlite_create_table", {
        table: TEMP_TABLE,
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "data", type: "TEXT" },
        ],
      });
      expectSuccess(createRes);

      const dropRes = await callToolAndParse(client, "sqlite_drop_table", { table: TEMP_TABLE });
      expectSuccess(dropRes);

      const listResult = await waitForSnapshots(client, 3);
      const snapshots = (
        Array.isArray(listResult.snapshots)
          ? listResult.snapshots.filter(isRecord)
          : []
      ).filter((s) => s["tool"] === "sqlite_drop_table" && s["target"] === TEMP_TABLE);
      expect(snapshots.length).toBeGreaterThanOrEqual(1);
      const filename = snapshots[0]?.["filename"];
      expect(typeof filename).toBe("string");

      const restoreResult = await callToolAndParse(
        client,
        "sqlite_audit_restore_backup",
        {
          filename: typeof filename === "string" ? filename : "",
          dryRun: true,
        },
      );

      expect(restoreResult.success).toBe(true);
      expect(restoreResult.dryRun).toBe(true);
      expect(typeof restoreResult.ddl).toBe("string");
      if (typeof restoreResult.ddl === "string") {
        expect(restoreResult.ddl.length).toBeGreaterThan(0);
        expect(restoreResult.ddl).toContain("CREATE TABLE");
        expect(restoreResult.ddl).toContain(TEMP_TABLE);
      }

      const descResult = await callToolAndParse(client, "sqlite_describe_table", {
        table: TEMP_TABLE,
      });
      expect(descResult.success).toBe(false);
    } finally {
      await client.close();
    }
  });

  test("audit_get_backup and audit_cleanup manage snapshots when enabled", async () => {
    const client = await createClient(`http://127.0.0.1:${BACKUP_PORT_BASE}`);
    try {
      const listResult = await waitForSnapshots(client, 1);
      const snapshots = Array.isArray(listResult.snapshots)
        ? listResult.snapshots.filter(isRecord)
        : [];
      expect(snapshots.length).toBeGreaterThanOrEqual(1);
      const filename = snapshots[0]?.["filename"];
      expect(typeof filename).toBe("string");

      const getResult = await callToolAndParse(client, "sqlite_audit_get_backup", {
        filename: typeof filename === "string" ? filename : "",
      });
      expectSuccess(getResult);
      expect(typeof getResult.ddl).toBe("string");
      expect(getResult.metadata).toBeDefined();

      const cleanupResult = await callToolAndParse(client, "sqlite_audit_cleanup", {});
      expectSuccess(cleanupResult);
      expect(typeof cleanupResult.deletedCount).toBe("number");

      for (const reqTool of [
        "sqlite_audit_get_backup",
        "sqlite_audit_restore_backup",
        "sqlite_audit_diff_backup",
      ]) {
        const errRes = await callToolAndParse(client, reqTool, {});
        expect(errRes.success).toBe(false);
        expect(typeof errRes.error).toBe("string");
      }
    } finally {
      await client.close();
    }
  });

  test("tools return structured error when backup is not enabled", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const listRes = await client.callTool({ name: "sqlite_audit_list_backups", arguments: {} });
      expect(listRes.isError).toBe(true);
      const firstContent = Array.isArray(listRes.content) ? listRes.content[0] : undefined;
      expect(isRecord(firstContent)).toBe(true);
      if (isRecord(firstContent)) {
        expect(typeof firstContent["text"]).toBe("string");
        expect(firstContent["text"]).toContain("not found");
      }

      const diffRes = await client.callTool({ name: "sqlite_audit_diff_backup", arguments: { filename: "fake.snapshot.json.gz" } });
      expect(diffRes.isError).toBe(true);

      const restoreRes = await client.callTool({ name: "sqlite_audit_restore_backup", arguments: { filename: "fake.snapshot.json.gz" } });
      expect(restoreRes.isError).toBe(true);

      const getRes = await client.callTool({ name: "sqlite_audit_get_backup", arguments: { filename: "fake.snapshot.json.gz" } });
      expect(getRes.isError).toBe(true);

      const cleanupRes = await client.callTool({ name: "sqlite_audit_cleanup", arguments: {} });
      expect(cleanupRes.isError).toBe(true);
    } finally {
      await client.close();
    }
  });
});
