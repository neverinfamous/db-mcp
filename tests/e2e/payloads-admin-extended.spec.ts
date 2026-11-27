/**
 * Payload Contract Tests: Admin Extended
 *
 * Validates response shapes for admin tools not covered in payloads-admin.spec.ts:
 * analyze, optimize, pragma_compile_options, pragma_optimize,
 * pragma_settings, pragma_table_info, index_stats, append_insight.
 *
 * Write-heavy tools (backup, restore, verify_backup) are platform-dependent
 * and tested conditionally via WASM limitations.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";
import {
  createClient,
  getBaseURL,
  callToolAndParse,
  expectSuccess,
  expectHandlerError,
} from "./helpers.js";

test.describe.configure({ mode: "serial" });

test.describe("Payload Contracts: Admin Extended", () => {
  test("sqlite_analyze returns { success, message, durationMs }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_analyze", {
        table: "test_products",
      });

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
      expect(typeof payload.durationMs).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_optimize returns { success, message, operations[], durationMs }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_optimize", {
        analyze: true,
        reindex: false,
      });

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
      expect(Array.isArray(payload.operations)).toBe(true);
      expect(typeof payload.durationMs).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_pragma_compile_options returns { success, options[] }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_pragma_compile_options",
        {},
      );

      expectSuccess(payload);
      expect(Array.isArray(payload.options)).toBe(true);
      expect((payload.options as string[]).length).toBeGreaterThan(0);
    } finally {
      await client.close();
    }
  });

  test("sqlite_pragma_compile_options with filter", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_pragma_compile_options",
        {
          filter: "THREAD",
        },
      );

      expectSuccess(payload);
      expect(Array.isArray(payload.options)).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("sqlite_pragma_optimize returns { success, message, durationMs }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_pragma_optimize",
        {},
      );

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
      expect(typeof payload.durationMs).toBe("number");
    } finally {
      await client.close();
    }
  });

  test("sqlite_pragma_settings returns { success, pragma, value }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_pragma_settings", {
        pragma: "journal_mode",
      });

      expectSuccess(payload);
      expect(payload.pragma).toBe("journal_mode");
      expect(payload.value).toBeDefined();
    } finally {
      await client.close();
    }
  });

  test("sqlite_pragma_table_info returns { success, table, columns[] }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_pragma_table_info",
        {
          table: "test_products",
        },
      );

      expectSuccess(payload);
      expect(payload.table).toBe("test_products");
      expect(Array.isArray(payload.columns)).toBe(true);

      const cols = payload.columns as Record<string, unknown>[];
      expect(cols.length).toBeGreaterThan(0);
      expect(typeof cols[0].name).toBe("string");
      expect(typeof cols[0].type).toBe("string");
      expect(typeof cols[0].notNull).toBe("boolean");
    } finally {
      await client.close();
    }
  });

  test("sqlite_index_stats returns { success, indexes[] }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_index_stats", {
        table: "test_products",
      });

      expectSuccess(payload);
      expect(Array.isArray(payload.indexes)).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("sqlite_backup returns success on Native or WASM limitation", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    const isWasm = testInfo.project.name === "wasm";
    const backupPath = path.join(
      process.cwd(),
      ".test-output",
      `e2e-backup-${randomUUID()}.db`,
    );
    try {
      const payload = await callToolAndParse(client, "sqlite_backup", {
        targetPath: backupPath,
      });

      if (isWasm) {
        expectHandlerError(payload);
        expect(payload.wasmLimitation).toBe(true);
      } else {
        expectSuccess(payload);
        expect(payload.path).toBe(backupPath);
        expect(fs.existsSync(backupPath)).toBe(true);
      }
    } finally {
      fs.rmSync(backupPath, { force: true });
      await client.close();
    }
  });
});

// =============================================================================
// Admin Write Lifecycle Tests (missing payload coverage)
// =============================================================================

test.describe("Payload Contracts: Admin Lifecycle", () => {
  // --- Views ---
  test("sqlite_create_view returns { success, message }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      // Cleanup
      await callToolAndParse(client, "sqlite_drop_view", {
        viewName: "_e2e_test_view",
      });

      const payload = await callToolAndParse(client, "sqlite_create_view", {
        viewName: "_e2e_test_view",
        selectQuery:
          "SELECT id, name, price FROM test_products WHERE price > 50",
      });

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("verify view appears in list_views", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_list_views", {});

      expectSuccess(payload);
      expect(Array.isArray(payload.views)).toBe(true);
      const views = payload.views as Record<string, unknown>[];
      const found = views.some((v) => v.name === "_e2e_test_view" || v.name === '"_e2e_test_view"');
      expect(found).toBe(true);
    } finally {
      await client.close();
    }
  });

  test("sqlite_drop_view returns { success, message }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_drop_view", {
        viewName: "_e2e_test_view",
      });

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
    } finally {
      await client.close();
    }
  });

  // --- Virtual Tables ---
  test("sqlite_create_rtree_table returns success or WASM limitation", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      await callToolAndParse(client, "sqlite_drop_virtual_table", {
        tableName: "_e2e_rtree_test",
      });

      const payload = await callToolAndParse(
        client,
        "sqlite_create_rtree_table",
        {
          tableName: "_e2e_rtree_test",
          dimensions: 2,
        },
      );

      if (testInfo.project.name === "wasm") {
        expectHandlerError(payload);
      } else {
        expectSuccess(payload);
        expect(typeof payload.message).toBe("string");
      }
    } finally {
      await client.close();
    }
  });

  test("sqlite_virtual_table_info returns { success, name, module } on Native or error on WASM", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_virtual_table_info",
        {
          tableName: "_e2e_rtree_test",
        },
      );

      // If R-Tree was created (native), info should succeed
      // If WASM, table doesn't exist so it errors cleanly
      if (testInfo.project.name === "wasm") {
        expectHandlerError(payload);
      } else {
        expectSuccess(payload);
        expect(payload.name).toBe("main._e2e_rtree_test");
        expect(typeof payload.module).toBe("string");
      }
    } finally {
      await client.close();
    }
  });

  test("sqlite_drop_virtual_table returns { success, message }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(
        client,
        "sqlite_drop_virtual_table",
        {
          tableName: "_e2e_rtree_test",
          ifExists: true,
        },
      );

      expectSuccess(payload);
    } finally {
      await client.close();
    }
  });

  test("sqlite_create_series_table returns { success, message, rowCount }", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      await callToolAndParse(client, "sqlite_drop_table", {
        table: "_e2e_series_test",
      });

      const payload = await callToolAndParse(
        client,
        "sqlite_create_series_table",
        {
          tableName: "_e2e_series_test",
          start: 1,
          stop: 10,
          step: 1,
        },
      );

      expectSuccess(payload);
      expect(typeof payload.message).toBe("string");
      expect(payload.rowCount).toBe(10);
    } finally {
      // create_series_table makes a regular table, not virtual
      await callToolAndParse(client, "sqlite_drop_table", {
        table: "_e2e_series_test",
      });
      await client.close();
    }
  });

  // --- Backup/Restore lifecycle ---
  test("sqlite_verify_backup returns structured error on missing file or WASM limitation", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_verify_backup", {
        backupPath: "/tmp/test-backup.db",
      });

      expect(payload.success).toBe(false);
      expect(typeof payload.error).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("sqlite_restore returns structured error on missing file or WASM limitation", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_restore", {
        sourcePath: "/tmp/test-backup.db",
      });

      expect(payload.success).toBe(false);
      expect(typeof payload.error).toBe("string");
    } finally {
      await client.close();
    }
  });

  // --- Triggers & Constraints (Schema group) ---
  test("sqlite_create_trigger, list_triggers, drop_trigger lifecycle", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    const triggerName = "_e2e_test_trig";
    try {
      await callToolAndParse(client, "sqlite_drop_trigger", { name: triggerName });

      const createPayload = await callToolAndParse(client, "sqlite_create_trigger", {
        name: triggerName,
        table: "test_products",
        timing: "AFTER",
        event: "INSERT",
        body: "SELECT 1;",
      });
      expectSuccess(createPayload);
      expect(typeof createPayload.sql).toBe("string");

      const listPayload = await callToolAndParse(client, "sqlite_list_triggers", {
        table: "test_products",
      });
      expectSuccess(listPayload);
      expect(Array.isArray(listPayload.triggers)).toBe(true);
      const triggers = listPayload.triggers as Record<string, unknown>[];
      expect(triggers.some((t) => t.name === triggerName)).toBe(true);

      const dropPayload = await callToolAndParse(client, "sqlite_drop_trigger", {
        name: triggerName,
      });
      expectSuccess(dropPayload);
    } finally {
      await callToolAndParse(client, "sqlite_drop_trigger", { name: triggerName });
      await client.close();
    }
  });

  test("sqlite_list_constraints returns table constraints", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const payload = await callToolAndParse(client, "sqlite_list_constraints", {
        table: "test_orders",
      });
      expectSuccess(payload);
      expect(Array.isArray(payload.primaryKey)).toBe(true);
      expect(Array.isArray(payload.foreignKeys)).toBe(true);
      expect(Array.isArray(payload.uniqueIndexes)).toBe(true);
      expect(Array.isArray(payload.checkConstraints)).toBe(true);
    } finally {
      await client.close();
    }
  });

  // --- Remaining Admin tools (reindex, wal, vacuum_into, dump, attach/detach) ---
  test("sqlite_reindex and sqlite_wal status succeed", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const reindexPayload = await callToolAndParse(client, "sqlite_reindex", {});
      expectSuccess(reindexPayload);
      expect(typeof reindexPayload.message).toBe("string");

      const walPayload = await callToolAndParse(client, "sqlite_wal", {
        action: "status",
      });
      expectSuccess(walPayload);
      expect(typeof walPayload.journalMode).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("sqlite_vacuum_into, sqlite_dump, sqlite_attach_database, sqlite_detach_database enforce Native vs WASM behavior", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    const isWasm = testInfo.project.name === "wasm";
    const id = randomUUID();
    const outDir = path.join(process.cwd(), ".test-output");
    const vacPath = path.join(outDir, `e2e-vac-${id}.db`);
    const dumpPath = path.join(outDir, `e2e-dump-${id}.sql`);
    try {
      const vacPayload = await callToolAndParse(client, "sqlite_vacuum_into", {
        outputPath: vacPath,
      });
      const dumpPayload = await callToolAndParse(client, "sqlite_dump", {
        outputPath: dumpPath,
      });

      if (isWasm) {
        expect(vacPayload.success).toBe(false);
        expect(vacPayload.wasmLimitation).toBe(true);
        expect(dumpPayload.success).toBe(false);
        expect(dumpPayload.wasmLimitation).toBe(true);

        const attachPayload = await callToolAndParse(client, "sqlite_attach_database", {
          filepath: vacPath,
          alias: "aux_e2e",
        });
        expect(attachPayload.success).toBe(false);
        expect(attachPayload.wasmLimitation).toBe(true);

        const detachPayload = await callToolAndParse(client, "sqlite_detach_database", {
          alias: "aux_e2e",
        });
        expect(detachPayload.success).toBe(false);
        expect(typeof detachPayload.error).toBe("string");
      } else {
        expectSuccess(vacPayload);
        expect(fs.existsSync(vacPath)).toBe(true);
        expectSuccess(dumpPayload);
        expect(fs.existsSync(dumpPath)).toBe(true);

        const attachPayload = await callToolAndParse(client, "sqlite_attach_database", {
          filepath: vacPath,
          alias: "aux_e2e",
        });
        expectSuccess(attachPayload);
        expect(attachPayload.alias).toBe("aux_e2e");

        const detachPayload = await callToolAndParse(client, "sqlite_detach_database", {
          alias: "aux_e2e",
        });
        expectSuccess(detachPayload);
      }
    } finally {
      await callToolAndParse(client, "sqlite_detach_database", {
        alias: "aux_e2e",
      }).catch(() => {});
      fs.rmSync(vacPath, { force: true });
      fs.rmSync(dumpPath, { force: true });
      await client.close();
    }
  });

  test("sqlite_alter_table adds a column cleanly and reflects in sqlite_describe_table", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    const tableName = `_e2e_alter_${randomUUID().slice(0, 8)}`;
    try {
      const created = await callToolAndParse(client, "sqlite_create_table", {
        table: tableName,
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      });
      expectSuccess(created);

      const altered = await callToolAndParse(client, "sqlite_alter_table", {
        table: tableName,
        operation: "add_column",
        column: "note",
        type: "TEXT",
      });
      expectSuccess(altered);
      expect(typeof altered.message).toBe("string");

      const described = await callToolAndParse(client, "sqlite_describe_table", {
        tableName,
      });
      expectSuccess(described);
      const cols = described.columns as { name: string }[];
      expect(cols.some((c) => c.name === "note")).toBe(true);
    } finally {
      await callToolAndParse(client, "sqlite_drop_table", {
        table: tableName,
        ifExists: true,
      }).catch(() => {});
      await client.close();
    }
  });
});
