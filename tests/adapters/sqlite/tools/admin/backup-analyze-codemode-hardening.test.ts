/**
 * Pass 3 Adversarial Code Mode, Schema, Symlink & Native/WASM Parity Tests
 * for `sqlite_backup` (`admin.backup`) and `sqlite_analyze` (`admin.analyze`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  AnalyzeCodeModeValidationSchema,
  AnalyzeValidationSchema,
  BackupCodeModeValidationSchema,
  BackupValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminBakAnBindings = {
  backup: (...args: unknown[]) => Promise<Record<string, unknown>>;
  analyze: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

function makeAdminBindings(
  adapter: SqliteAdapter | TestAdapter,
): AdminBakAnBindings {
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-p3-bak-an",
    scopes: ["read", "write", "admin"],
  }).createSandboxBindings();
  return bindings["admin"] as AdminBakAnBindings;
}

describe("sqlite_backup and sqlite_analyze Pass 3 sentinel & snake_case hardening", () => {
  let adapter: TestAdapter;
  let tmpDir: string;
  let dbPath: string;
  let adminApi: AdminBakAnBindings;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-p3-bak-an-"));
    dbPath = path.join(tmpDir, "source.db");
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON orders(status)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO orders (id, status) VALUES (1, 'paid')",
    );

    adminApi = makeAdminBindings(adapter);
  });

  afterEach(() => {
    for (const entry of fs.readdirSync(tmpDir)) {
      if (entry !== "source.db" && !entry.startsWith("source.db-")) {
        fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
      }
    }
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("preserves canonical sentinels against sibling and snake_case aliases in Direct MCP and Code Mode", async () => {
    const validBak = path.join(tmpDir, "sentinel_bak.db");
    const sentinels = ['""', "''", "[]", [], {}, false, 0, [undefined], [null]];

    for (const s of sentinels) {
      for (const badBak of [
        { targetPath: s, backupPath: validBak },
        { targetPath: s, target_path: validBak },
        { targetPath: s, backup_path: validBak },
      ]) {
        expect(BackupValidationSchema.safeParse(badBak).success).toBe(false);
        expect(BackupCodeModeValidationSchema.safeParse(badBak).success).toBe(
          false,
        );
        expect(await adminApi.backup(badBak)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      for (const badAn of [
        { table: s, tableName: "orders" },
        { table: s, table_name: "orders" },
        { schema: s, db: "main", table: "orders" },
      ]) {
        expect(AnalyzeValidationSchema.safeParse(badAn).success).toBe(false);
        expect(AnalyzeCodeModeValidationSchema.safeParse(badAn).success).toBe(
          false,
        );
        expect(await adminApi.analyze(badAn)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }
    }

    expect(fs.existsSync(validBak)).toBe(false);
  });

  it("handles snake_case collisions and unquoted-blank fallbacks independent of key order", async () => {
    const bakA = path.join(tmpDir, "snake_a.db");
    const bakB = path.join(tmpDir, "snake_b.db");

    for (const badBak of [
      { targetPath: bakA, target_path: bakB },
      { target_path: bakB, targetPath: bakA },
      { targetPath: '""', target_path: bakA },
      { target_path: bakA, targetPath: '""' },
      { backupPath: '""', backup_path: bakA },
      { backup_path: bakA, backupPath: '""' },
      new Map<string, unknown>([
        ["target_path", bakA],
        ["targetPath", bakB],
      ]),
    ]) {
      expect(await adminApi.backup(badBak)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const badAn of [
      { table: "orders", table_name: "users" },
      { table_name: "users", table: "orders" },
      { table: '""', table_name: "orders" },
      { table_name: "orders", table: '""' },
      { tableName: '""', table_name: "orders" },
      { table_name: "orders", tableName: '""' },
      { indexName: "idx_orders_status", index_name: "orders" },
      { index_name: "orders", indexName: "idx_orders_status" },
    ]) {
      expect(await adminApi.analyze(badAn)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.analyze("main", badAn)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    const okBak1 = path.join(tmpDir, "snake_ok1.db");
    const okBak2 = path.join(tmpDir, "snake_ok2.db");
    expect(
      await adminApi.backup({ targetPath: "", target_path: okBak1 }),
    ).toMatchObject({ success: true, path: okBak1 });
    expect(
      await adminApi.backup({ target_path: okBak2, targetPath: "   " }),
    ).toMatchObject({ success: true, path: okBak2 });

    for (const goodAn of [
      { table: "", table_name: "orders" },
      { table_name: "orders", table: "" },
      { tableName: null, table_name: "orders" },
      { table_name: undefined, tableName: "orders" },
    ]) {
      expect(await adminApi.analyze(goodAn)).toMatchObject({
        success: true,
        message: "Table 'orders' analyzed",
      });
    }
  });
});
