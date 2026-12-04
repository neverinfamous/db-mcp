/**
 * Restore Tool Tests (Mock-based)
 *
 * Tests createRestoreTool with mocked adapter and fs.
 * The restore handler has the most uncovered lines in the backup module.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

// Mock fs.existsSync and fs.statSync (delegating to existsSync for mocked /tmp/*.db paths)
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  const existsSyncMock = vi.fn();
  const statSyncMock = vi.fn((p: fs.PathLike, opts?: fs.StatSyncOptions) => {
    const str = String(p).replace(/\\/g, "/");
    if (str.endsWith("/tmp/backup.db") || str.endsWith("/tmp/missing.db") || str.endsWith("/tmp/empty.db")) {
      if (existsSyncMock(p)) {
        return {
          isFile: () => true,
          isDirectory: () => false,
          size: 4096,
          dev: 1,
          ino: 100,
        };
      }
      if (opts?.throwIfNoEntry === false) {
        return undefined;
      }
      throw Object.assign(new Error(`ENOENT: ${str}`), { code: "ENOENT" });
    }
    return actual.statSync(p, opts);
  });
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: existsSyncMock,
      statSync: statSyncMock,
    },
  };
});

import { createRestoreTool } from "../../../../../../src/adapters/sqlite/tools/admin/backup/restore.js";

const ctx = { timestamp: new Date(), requestId: "test" };

function createMockAdapter(isNative = true) {
  const executeReadQuery = vi.fn().mockResolvedValue({ rows: [] });
  return {
    executeReadQuery,
    executeWriteQuery: vi.fn().mockResolvedValue({ rows: [] }),
    rawQuery: vi.fn().mockResolvedValue({ rows: [] }),
    executeQuery: executeReadQuery,
    executeScript: vi.fn().mockResolvedValue(undefined),
    isNativeBackend: vi.fn().mockReturnValue(isNative),
    getConfiguredPath: vi.fn().mockReturnValue("/tmp/test.db"),
    getAllowedIoRoots: vi.fn().mockReturnValue(undefined),
  } as any;
}

// =============================================================================
// Metadata & basic validation
// =============================================================================

describe("createRestoreTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return correct metadata", () => {
    const tool = createRestoreTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_restore");
    expect(tool.group).toBe("admin");
  });

  it("should reject in WASM mode", async () => {
    const adapter = createMockAdapter(false);
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.wasmLimitation).toBe(true);
  });

  it("should reject empty sourcePath", async () => {
    const adapter = createMockAdapter();
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler({ sourcePath: "  " }, ctx)) as any;
    expect(result.success).toBe(false);
  });

  it("should reject when file not found", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const adapter = createMockAdapter();
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/missing.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("not found");
  });

  it("should handle ATTACH failure", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockResolvedValue({
      rows: [{ integrity_check: "ok" }],
    });
    adapter.rawQuery.mockRejectedValueOnce(new Error("ATTACH failed"));

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });
});

// =============================================================================
// Successful restore flow
// =============================================================================

describe("restore - successful flow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should restore database from backup (native)", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    // Track which SQL queries are made
    const queries: string[] = [];
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      queries.push(sql);
      // integrity check
      if (sql.includes("integrity_check")) {
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      }
      // virtual tables in main
      if (
        sql.includes("sqlite_master") &&
        sql.includes("VIRTUAL TABLE") &&
        !sql.includes("backup_source")
      ) {
        return Promise.resolve({ rows: [] });
      }
      // tables from backup
      if (
        sql.includes("backup_source.sqlite_master") &&
        sql.includes("NOT LIKE") &&
        sql.includes("VIRTUAL TABLE")
      ) {
        return Promise.resolve({ rows: [] }); // no virtual tables in backup
      }
      if (
        sql.includes("backup_source") &&
        sql.includes("sqlite_master") &&
        sql.includes("type='table'")
      ) {
        return Promise.resolve({
          rows: [
            {
              name: "users",
              sql: 'CREATE TABLE "users" (id INTEGER PRIMARY KEY, name TEXT)',
            },
            {
              name: "orders",
              sql: 'CREATE TABLE "orders" (id INTEGER PRIMARY KEY, user_id INTEGER)',
            },
          ],
        });
      }
      // indexes
      if (sql.includes("type='index'")) {
        return Promise.resolve({
          rows: [
            {
              name: "idx_user_name",
              sql: "CREATE INDEX idx_user_name ON users(name)",
            },
          ],
        });
      }
      // views
      if (sql.includes("type='view'")) {
        return Promise.resolve({
          rows: [
            {
              name: "user_view",
              sql: "CREATE VIEW user_view AS SELECT * FROM users",
            },
          ],
        });
      }
      // triggers
      if (sql.includes("type='trigger'")) {
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [] });
    });

    adapter.rawQuery.mockResolvedValue({ rows: [] });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.sourcePath).toBe("/tmp/backup.db");
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("should handle skipped virtual tables", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) {
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      }
      if (sql.includes("backup_source") && sql.includes("sqlite_master")) {
        return Promise.resolve({
          rows: [
            {
              name: "fts_index",
              sql: "CREATE VIRTUAL TABLE fts_index USING fts5(content)",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    // Make the virtual table creation fail (module not available)
    let writeCallCount = 0;
    adapter.rawQuery.mockImplementation((sql: string) => {
      if (typeof sql === "string" && sql.includes("CREATE VIRTUAL TABLE fts_index")) {
        return Promise.reject(new Error("no such module: fts5"));
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeDefined();
    expect(result.skippedTables.length).toBeGreaterThan(0);
    expect(result.note).toContain("missing modules");
  });

  it("should handle tables with no createSql", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("VIRTUAL TABLE") && !sql.includes("backup_source"))
        return Promise.resolve({ rows: [] });
      if (sql.includes("backup_source") && sql.includes("VIRTUAL TABLE"))
        return Promise.resolve({ rows: [] });
      if (
        sql.includes("backup_source") &&
        sql.includes("sqlite_master") &&
        sql.includes("type='table'")
      ) {
        return Promise.resolve({
          rows: [
            { name: "tbl", sql: null }, // null createSql, should be skipped
          ],
        });
      }
      if (
        sql.includes("type='index'") ||
        sql.includes("type='view'") ||
        sql.includes("type='trigger'")
      ) {
        return Promise.resolve({ rows: [] });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.rawQuery.mockResolvedValue({ rows: [] });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should restore views and handle view errors gracefully", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("VIRTUAL TABLE")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='table'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='index'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='view'")) {
        return Promise.resolve({
          rows: [
            {
              name: "my_view",
              sql: "CREATE VIEW my_view AS SELECT * FROM missing_table",
            },
          ],
        });
      }
      if (sql.includes("type='trigger'")) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [] });
    });

    // View creation will fail (missing table) — should be gracefully handled
    adapter.rawQuery.mockImplementation((sql: string) => {
      if (sql === "CREATE VIEW my_view AS SELECT * FROM missing_table") {
        return Promise.reject(new Error("no such table: missing_table"));
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    // Should not fail even if view creation fails
    expect(result.success).toBe(true);
  });

  it("should restore triggers and handle trigger errors gracefully", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("VIRTUAL TABLE")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='table'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='index'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='view'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='trigger'")) {
        return Promise.resolve({
          rows: [
            {
              name: "trg",
              sql: "CREATE TRIGGER trg AFTER INSERT ON missing_table BEGIN END",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    adapter.rawQuery.mockImplementation((sql: string) => {
      if (sql.includes("CREATE TRIGGER")) {
        return Promise.reject(new Error("no such table"));
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should restore indexes and handle index errors gracefully", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("VIRTUAL TABLE")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='table'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='index'")) {
        return Promise.resolve({
          rows: [
            {
              name: "idx_test",
              sql: "CREATE INDEX idx_test ON missing_table(col)",
            },
            { name: "idx_null", sql: null }, // null sql, should skip
          ],
        });
      }
      if (sql.includes("type='view'")) return Promise.resolve({ rows: [] });
      if (sql.includes("type='trigger'")) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [] });
    });

    adapter.rawQuery.mockImplementation((sql: string) => {
      if (sql.includes("CREATE INDEX")) {
        return Promise.reject(new Error("no such table"));
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should restore triggers when allowTriggers is true", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("type='trigger'")) {
        return Promise.resolve({
          rows: [
            {
              name: "trg_val_check",
              sql: "CREATE TRIGGER trg_val_check BEFORE INSERT ON tbl FOR EACH ROW BEGIN SELECT RAISE(ABORT, 'invalid') WHERE NEW.val < 0; END",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db", allowTriggers: true },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeUndefined();
    expect(adapter.executeScript).toHaveBeenCalledWith(
      expect.stringContaining('DROP TRIGGER IF EXISTS main."trg_val_check"'),
    );
  });

  it("should reject triggers with unauthorized commands when allowTriggers is true", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("type='trigger'")) {
        return Promise.resolve({
          rows: [
            {
              name: "trg_bad",
              sql: "CREATE TRIGGER trg_bad AFTER INSERT ON tbl FOR EACH ROW BEGIN ATTACH DATABASE 'bad.db' AS bad; END",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db", allowTriggers: true },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeDefined();
    expect(result.skippedTables[0]).toContain("DDL validation failed");
  });

  it("should reject restore when a transaction is active", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    adapter.getDatabase = vi.fn().mockReturnValue({ inTransaction: true });
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler({ sourcePath: "/tmp/backup.db" }, ctx)) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("TRANSACTION_CONFLICT");
  });

  it("should preserve WITHOUT ROWID after '--' literal and restore contentless FTS5", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("table_xinfo('wor')")) return Promise.resolve({ rows: [{ name: "id", hidden: 0 }, { name: "commit", hidden: 0 }] });
      if (sql.includes("backup_source") && sql.includes("type='table'") && sql.includes("NOT LIKE")) {
        return Promise.resolve({
          rows: [
            { name: "wor", sql: `CREATE TABLE wor (id TEXT PRIMARY KEY ON CONFLICT ROLLBACK, "commit" TEXT DEFAULT '---') WITHOUT ROWID` },
            { name: "fts_cl", sql: `CREATE VIRTUAL TABLE fts_cl USING fts5(title, content='')` },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler({ sourcePath: "/tmp/backup.db" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeScript).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO main."wor" ("id", "commit")'));
    expect(adapter.rawQuery).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO main."fts_cl_data"'), undefined);
  });

  it("should handle empty column names, trailing line comments, path aliases, and FTS5 columnsize=0", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    adapter.rawQuery.mockImplementation((sql: string) => {
      if (sql.includes("_docsize")) {
        return Promise.reject(new Error("no such table: main.fts_cs0_docsize"));
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("table_xinfo('empty_col_tbl')")) {
        return Promise.resolve({ rows: [{ name: "id", hidden: 0 }, { name: "", hidden: 0 }] });
      }
      if (sql.includes("backup_source") && sql.includes("type='table'") && sql.includes("NOT LIKE")) {
        return Promise.resolve({
          rows: [
            { name: "empty_col_tbl", sql: `CREATE TABLE empty_col_tbl (id INT, "" TEXT) -- table comment` },
            { name: "fts_cs0", sql: `CREATE VIRTUAL TABLE fts_cs0 USING fts5(body, content='', columnsize=0)` },
            { name: "fts_ext", sql: `CREATE VIRTUAL TABLE fts_ext USING fts5(body, content='empty_col_tbl', content_rowid='id')` },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler({ backupPath: "/tmp/backup.db" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeUndefined();
    expect(adapter.executeScript).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."empty_col_tbl" (rowid, "id", "") SELECT rowid, "id", ""'),
    );
    expect(adapter.rawQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."fts_cs0_config"'),
      undefined,
    );
    expect(adapter.rawQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."fts_ext_data"'),
      undefined,
    );
  });

  it("should reject 0-byte empty backup file with CORRUPT_BACKUP", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValueOnce({
      isDirectory: () => false,
      isFile: () => true,
      size: 0,
    } as any);
    const adapter = createMockAdapter(true);
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler({ sourcePath: "/tmp/empty.db" }, ctx)) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("CORRUPT_BACKUP");
  });

  it("should handle unquoted FTS5 content=, USING csv in quoted table names, FTS4 shadow tables, dotted main. triggers, and main. DDL qualification", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) {
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      }
      if (sql.includes("table_xinfo('table USING csv')")) {
        return Promise.resolve({ rows: [{ name: "body", hidden: 0 }] });
      }
      if (sql.includes("backup_source") && sql.includes("type='table'") && sql.includes("NOT LIKE")) {
        return Promise.resolve({
          rows: [
            {
              name: "fts_unquoted_ext",
              sql: "CREATE VIRTUAL TABLE fts_unquoted_ext USING fts5(title, content=articles, content_rowid=id)",
            },
            {
              name: "table USING csv",
              sql: 'CREATE VIRTUAL TABLE "table USING csv" USING fts5(body)',
            },
            {
              name: "fts4_tbl",
              sql: "CREATE VIRTUAL TABLE fts4_tbl USING fts4(body)",
            },
            {
              name: "fts4_tbl_segments",
              sql: "CREATE TABLE 'fts4_tbl_segments'(blockid INTEGER PRIMARY KEY, block BLOB)",
            },
            {
              name: "fts4_tbl_segdir",
              sql: "CREATE TABLE 'fts4_tbl_segdir'(level INTEGER, idx INTEGER, PRIMARY KEY(level, idx))",
            },
            {
              name: "fts4_tbl_stat",
              sql: "CREATE TABLE 'fts4_tbl_stat'(id INTEGER PRIMARY KEY, value BLOB)",
            },
          ],
        });
      }
      if (sql.includes("type='index'")) {
        return Promise.resolve({
          rows: [
            {
              name: "idx_shadow_safe",
              sql: "CREATE UNIQUE INDEX idx_shadow_safe ON articles(title)",
            },
          ],
        });
      }
      if (sql.includes("sqlite_sequence") && sql.includes("sqlite_stat1")) {
        return Promise.resolve({
          rows: [
            { name: "sqlite_stat1", sql: "CREATE TABLE sqlite_stat1(tbl,idx,stat)" },
            { name: "sqlite_stat4", sql: "CREATE TABLE sqlite_stat4(tbl,idx,neq,nlt,ndlt,sample)" },
          ],
        });
      }
      if (sql.includes("type='trigger'")) {
        return Promise.resolve({
          rows: [
            {
              name: "tr_dotted_main",
              sql: 'CREATE TRIGGER tr_dotted_main AFTER INSERT ON "main.orders" BEGIN SELECT 1; END',
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db", allowTriggers: true },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeUndefined();
    const analyzeCalls = adapter.rawQuery.mock.calls.filter(
      (c: unknown[]) => c[0] === "ANALYZE main",
    );
    expect(analyzeCalls).toHaveLength(1);
    expect(adapter.rawQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."fts_unquoted_ext_data"'),
      undefined,
    );
    expect(adapter.rawQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."table USING csv" (rowid, "body")'),
    );
    expect(adapter.executeScript).toHaveBeenCalledWith(
      expect.stringContaining("CREATE UNIQUE INDEX main.idx_shadow_safe ON articles(title);"),
    );
    expect(adapter.executeScript).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TRIGGER main.tr_dotted_main AFTER INSERT ON "main.orders"'),
    );
  });

  it("should escape underscore in NOT LIKE 'sqlite\\_%' and restore contentless FTS4 shadow tables", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    const queries: string[] = [];
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      queries.push(sql);
      if (sql.includes("integrity_check")) {
        return Promise.reject(
          new Error(
            "unable to validate the inverted index for FTS4 table backup_source.fts4_cl: SQL logic error",
          ),
        );
      }
      if (sql.includes("quick_check")) {
        return Promise.resolve({ rows: [{ quick_check: "ok" }] });
      }
      if (sql.includes("table_list")) {
        return Promise.resolve({
          rows: [
            { name: "fts4_cl_segdir", type: "shadow" },
            { name: "fts4_cl_segments", type: "shadow" },
            { name: "fts4_cl_stat", type: "shadow" },
            { name: "fts4_cl_matchinfo", type: "shadow" },
          ],
        });
      }
      if (sql.includes("table_xinfo('sqlite3_logs')")) {
        return Promise.resolve({ rows: [{ name: "id", hidden: 0 }] });
      }
      if (
        sql.includes("backup_source") &&
        sql.includes("type='table'") &&
        sql.includes("NOT LIKE")
      ) {
        return Promise.resolve({
          rows: [
            {
              name: "sqlite3_logs",
              sql: "CREATE TABLE sqlite3_logs (id INTEGER PRIMARY KEY)",
            },
            {
              name: "fts4_cl",
              sql: "CREATE VIRTUAL TABLE fts4_cl USING fts4(content='', body)",
            },
            {
              name: "fts4_cl_matchinfo",
              sql: "CREATE TABLE 'fts4_cl_matchinfo'(id INTEGER PRIMARY KEY, info BLOB)",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skippedTables).toBeUndefined();
    expect(
      queries.some((q) => q.includes("NOT LIKE 'sqlite\\_%' ESCAPE '\\'")),
    ).toBe(true);
    expect(adapter.executeScript).toHaveBeenCalledWith(
      expect.stringContaining('CREATE TABLE sqlite3_logs (id INTEGER PRIMARY KEY);'),
    );
    expect(adapter.executeScript).not.toHaveBeenCalledWith(
      expect.stringContaining("fts4_cl_matchinfo"),
    );
    expect(adapter.rawQuery).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO main."fts4_cl_segdir"'),
      undefined,
    );
  });

  it("should skip disallowed virtual table modules (csv, quoted csv, arbitrary extensions) before DROP/CREATE", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    const rawQueries: string[] = [];

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) {
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      }
      if (
        sql.includes("backup_source") &&
        sql.includes("sqlite_master") &&
        sql.includes("type='table'")
      ) {
        return Promise.resolve({
          rows: [
            {
              name: "evil_csv",
              sql: "CREATE VIRTUAL TABLE evil_csv USING csv(filename='/etc/passwd')",
            },
            {
              name: "evil_quoted_csv",
              sql: 'CREATE VIRTUAL TABLE evil_quoted_csv USING "csv"(filename=\'/etc/shadow\')',
            },
            {
              name: "table USING fts5",
              sql: 'CREATE VIRTUAL TABLE "table USING fts5" USING csv(filename=\'/etc/hosts\')',
            },
            {
              name: "evil_ext",
              sql: "CREATE VIRTUAL TABLE evil_ext USING zipfile('/tmp/a.zip')",
            },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    adapter.rawQuery.mockImplementation((sql: string) => {
      rawQueries.push(sql);
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;

    expect(result.success).toBe(true);
    expect(result.skippedTables).toHaveLength(4);
    expect(result.skippedTables[0]).toContain("evil_csv (csv:");
    expect(result.skippedTables[1]).toContain("evil_quoted_csv (csv:");
    expect(result.skippedTables[2]).toContain("table USING fts5 (csv:");
    expect(result.skippedTables[3]).toContain("evil_ext (zipfile:");
    expect(
      rawQueries.some(
        (q) =>
          q.includes("evil_csv") ||
          q.includes("evil_quoted_csv") ||
          q.includes("table USING fts5") ||
          q.includes("evil_ext"),
      ),
    ).toBe(false);
  });

  it("should reject quoted-identifier writefile/readfile/sqlite_exec bypasses in validateDdl", async () => {
    const { validateDdl } = await import(
      "../../../../../../src/adapters/sqlite/tools/admin/backup/restore-helpers.js"
    );
    expect(() =>
      validateDdl('CREATE VIEW v AS SELECT "writefile"("/tmp/pwn", "x")', "view", "v"),
    ).toThrow(/unauthorized command/i);
    expect(() =>
      validateDdl("CREATE VIEW v2 AS SELECT [readfile]('/etc/passwd')", "view", "v2"),
    ).toThrow(/unauthorized command/i);
    expect(() =>
      validateDdl("CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT `sqlite_exec`('SELECT 1'); END", "trigger", "tr", true),
    ).toThrow(/unauthorized command/i);
  });

  it("should use BEGIN IMMEDIATE and report foreign_key_check violations during restore (M10, M11)", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    const rawSqls: string[] = [];

    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("integrity_check")) {
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      }
      if (sql.includes("foreign_key_check")) {
        return Promise.resolve({
          rows: [{ table: "orders", rowid: 42, parent: "users", fkid: 0 }],
        });
      }
      return Promise.resolve({ rows: [] });
    });
    adapter.rawQuery.mockImplementation((sql: string) => {
      rawSqls.push(sql);
      return Promise.resolve({ rows: [] });
    });

    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as any;

    expect(result.success).toBe(true);
    expect(rawSqls).toContain("BEGIN IMMEDIATE");
    expect(rawSqls).not.toContain("BEGIN TRANSACTION");
    expect(result.note).toContain("Foreign key check reported 1 violation(s)");
  });

  it("should reject sqlite_restore when a database transaction is already active (D-H2)", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    const adapter = createMockAdapter(true);
    (adapter as Record<string, unknown>)["getDatabase"] = () => ({
      inTransaction: true,
    });
    const tool = createRestoreTool(adapter);
    const result = (await tool.handler(
      { sourcePath: "/tmp/backup.db" },
      ctx,
    )) as { success: boolean; code?: string };

    expect(result.success).toBe(false);
    expect(result.code).toBe("TRANSACTION_CONFLICT");
    expect(adapter.rawQuery).not.toHaveBeenCalled();
  });
});


