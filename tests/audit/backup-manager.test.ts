import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  BackupManager,
  type SnapshotQueryAdapter,
} from "../../../src/audit/backup-manager.js";
import { join } from "node:path";
import * as fs from "node:fs/promises";

vi.mock("node:zlib", () => ({
  gzip: (buf: Buffer, cb: (err: any, result: Buffer) => void) => cb(null, buf),
  gunzip: (
    buf: Buffer,
    _opts: unknown,
    cb?: (err: any, result: Buffer) => void,
  ) => {
    const callback = typeof _opts === "function" ? _opts : cb;
    callback?.(null, buf);
  },
}));

vi.mock("node:fs/promises", () => ({
  chmod: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
  rename: vi.fn(),
  readdir: vi.fn(),
  unlink: vi.fn(),
  readFile: vi.fn(),
  open: vi.fn(),
  stat: vi.fn(),
  lstat: vi.fn(),
  mkdtemp: vi.fn(),
  rm: vi.fn(),
}));

describe("BackupManager", () => {
  const auditLogPath = "/mock/audit.log";
  const snapshotDir = join("/mock", "snapshots");

  beforeEach(() => {
    vi.mocked(fs.chmod).mockResolvedValue(undefined as never);
    vi.mocked(fs.mkdir).mockResolvedValue(undefined as never);
    vi.mocked(fs.writeFile).mockResolvedValue(undefined as never);
    vi.mocked(fs.rename).mockResolvedValue(undefined as never);
    vi.mocked(fs.readdir).mockResolvedValue([]);
    vi.mocked(fs.unlink).mockResolvedValue(undefined as never);
    vi.mocked(fs.lstat).mockResolvedValue({
      isSymbolicLink: () => false,
      isFile: () => true,
    } as never);
    vi.mocked(fs.open).mockImplementation(async (p) => {
      const st = await fs.lstat(p as string);
      return {
        stat: () => Promise.resolve(st),
        readFile: () => fs.readFile(p as string),
        close: () => Promise.resolve(),
      } as never;
    });
    vi.mocked(fs.mkdtemp).mockResolvedValue(join(snapshotDir, ".tmp-abc123"));
    vi.mocked(fs.rm).mockResolvedValue(undefined as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should list snapshots and skip corrupt files", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );

    // Mock readdir to return some valid and corrupt files
    vi.mocked(fs.readdir).mockResolvedValue([
      "audit_snapshot_2.snapshot.json.gz",
      "audit_snapshot_1.snapshot.json",
      "corrupt.snapshot.json.gz",
      "ignored.txt",
    ] as any);

    // Mock readFile behavior
    vi.mocked(fs.readFile).mockImplementation(
      async (path: string | Buffer | URL) => {
        const p = path.toString();
        if (p.includes("audit_snapshot_2"))
          return Buffer.from(
            JSON.stringify({
              metadata: { timestamp: "2024-01-02", target: "t1" },
            }),
          );
        if (p.includes("audit_snapshot_1"))
          return Buffer.from(
            JSON.stringify({
              metadata: { timestamp: "2024-01-01", target: "t2" },
            }),
          );
        if (p.includes("corrupt")) throw new Error("corrupt file");
        return Buffer.from("");
      },
    );

    const { snapshots, total } = await manager.listSnapshots();
    expect(snapshots.length).toBe(2);
    expect(total).toBe(3);
    // Should sort newest first
    expect(snapshots[0].target).toBe("t1");
  });

  it("should handle error in captureObjectSnapshot gracefully", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );

    // Inject a failure
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async () => {
        throw new Error("Query Failed");
      },
    };

    // Intercept process.stderr.write to keep test output clean
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    const result = await manager.createSnapshot(
      "sqlite_drop_table",
      { table: "test" },
      "req-1",
      mockAdapter,
    );

    // Because snapshot failures are non-throwing, it should complete and write an empty snapshot
    expect(result).toBeDefined();

    stderrSpy.mockRestore();
  });

  it("should format table data correctly for backups", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );

    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string) => {
        if (sql.includes("type FROM sqlite_master")) {
          return { rows: [{ type: "table" }] };
        }
        if (sql.includes("pragma_page_count")) {
          return { rows: [{ total_size: 1024 }] };
        }
        if (sql.includes("SELECT * FROM")) {
          return {
            rows: [
              {
                id: 1,
                name: "foo",
                active: true,
                nothing: null,
                obj: { a: 1 },
              },
              {
                id: 2,
                name: "O'Hara",
                active: false,
                nothing: null,
                obj: [1, 2],
              },
            ],
          };
        }
        if (sql.includes("sql FROM sqlite_master")) {
          return { rows: [{ sql: "CREATE TABLE t (id INT)" }] };
        }
        return { rows: [] };
      },
    };

    let writtenContent = "";
    vi.mocked(fs.writeFile).mockImplementation(async (p, data) => {
      writtenContent = data.toString();
    });

    await manager.createSnapshot(
      "sqlite_drop_table",
      { table: "test" },
      "req-1",
      mockAdapter,
    );

    // Verify JSON serialization includes data formatting
    expect(writtenContent).toContain("INSERT INTO");
    expect(writtenContent).toContain("O''Hara");
    expect(writtenContent).toContain("NULL");
  });

  it("should skip table data if it exceeds max size limit", async () => {
    const manager = new BackupManager(
      {
        enabled: true,
        maxAgeDays: 7,
        maxCount: 10,
        includeData: true,
        maxDataSizeBytes: 1000,
      },
      auditLogPath,
    );

    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string) => {
        if (sql.includes("type FROM sqlite_master")) {
          return { rows: [{ type: "table" }] };
        }
        if (sql.includes("pragma_page_count")) {
          return { rows: [{ total_size: 5000 }] }; // Exceeds limit
        }
        if (sql.includes("SELECT COUNT(*)")) {
          return { rows: [{ row_count: 50 }] };
        }
        return { rows: [{ sql: "CREATE TABLE t" }] };
      },
    };

    let writtenContent = "";
    vi.mocked(fs.writeFile).mockImplementation(async (p, data) => {
      writtenContent = data.toString();
    });

    await manager.createSnapshot(
      "sqlite_drop_table",
      { table: "test" },
      "req-1",
      mockAdapter,
    );

    const parsed = JSON.parse(writtenContent);
    expect(parsed.metadata.dataSkipped).toBe(true);
    expect(parsed.metadata.dataSkippedReason).toContain("exceeds");
    expect(parsed.data).toBeUndefined();
  });

  it("should cleanup snapshots based on count and age", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 2, includeData: true },
      auditLogPath,
    );

    vi.mocked(fs.readdir).mockResolvedValue([
      "f1.snapshot.json.gz",
      "f2.snapshot.json.gz",
      "f3.snapshot.json.gz",
      "f4.snapshot.json.gz",
    ] as any);

    const now = Date.now();
    vi.mocked(fs.lstat).mockImplementation(
      async (path: string | Buffer | URL) => {
        const p = path.toString();
        const base = { isSymbolicLink: () => false, isFile: () => true };
        // f1 is very old (10 days)
        if (p.includes("f1"))
          return { ...base, mtime: new Date(now - 10 * 24 * 3600 * 1000) } as any;
        // f2 is moderately old, but max count is 2, so it might be deleted
        if (p.includes("f2"))
          return { ...base, mtime: new Date(now - 2 * 24 * 3600 * 1000) } as any;
        if (p.includes("f3"))
          return { ...base, mtime: new Date(now - 1 * 24 * 3600 * 1000) } as any;
        if (p.includes("f4")) return { ...base, mtime: new Date(now) } as any;
        throw new Error();
      },
    );

    const unlinkSpy = vi
      .mocked(fs.unlink)
      .mockResolvedValue(undefined as never);

    // Mute stderr for cleanup logs
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);

    const deletedCount = await manager.cleanup();

    expect(deletedCount).toBe(2);
    // f1 deleted for age, f2 deleted for count
    expect(unlinkSpy).toHaveBeenCalledTimes(2);

    stderrSpy.mockRestore();
  });

  it("should not cleanup if disabled", async () => {
    const manager = new BackupManager(
      { enabled: false, maxAgeDays: 7, maxCount: 2, includeData: true },
      auditLogPath,
    );
    const deletedCount = await manager.cleanup();
    expect(deletedCount).toBe(0);
  });

  it("resolves canonical and alias target keys across all snapshotted DDL and backup tools", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );

    const queriedObjects: string[] = [];
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string, params?: unknown[]) => {
        if (sql.includes("sql FROM sqlite_master") && typeof params?.[0] === "string") {
          queriedObjects.push(params[0]);
          return { rows: [{ sql: `CREATE INDEX "${params[0]}" ON t(c)` }] };
        }
        return { rows: [] };
      },
    };

    const writtenTargets: string[] = [];
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      const parsed = JSON.parse(data.toString()) as { metadata?: { target?: string } };
      if (parsed.metadata?.target !== undefined) {
        writtenTargets.push(parsed.metadata.target);
      }
    });

    const idxPath = await manager.createSnapshot(
      "sqlite_drop_index",
      { indexName: "idx_orders_user" },
      "req-idx",
      mockAdapter,
    );
    const tblPath = await manager.createSnapshot(
      "sqlite_drop_table",
      { tableName: "orders_archive" },
      "req-tbl",
      mockAdapter,
    );
    const viewPath = await manager.createSnapshot(
      "sqlite_drop_view",
      { view: "v_active_users" },
      "req-view",
      mockAdapter,
    );
    const backupPath = await manager.createSnapshot(
      "sqlite_backup",
      { backupPath: "/tmp/out.db" },
      "req-bkp",
      mockAdapter,
    );

    expect(idxPath).toContain("idx_orders_user");
    expect(tblPath).toContain("orders_archive");
    expect(viewPath).toContain("v_active_users");
    expect(backupPath).toBeDefined();
    expect(writtenTargets).toEqual([
      "idx_orders_user",
      "orders_archive",
      "v_active_users",
      "/tmp/out.db",
    ]);
    expect(queriedObjects).toEqual([
      "idx_orders_user",
      "orders_archive",
      "v_active_users",
    ]);
  });

  it("escapes embedded double quotes in table and column identifiers during backup capture", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );

    const executedSql: string[] = [];
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string) => {
        executedSql.push(sql);
        if (sql.includes("type FROM sqlite_master")) {
          return { rows: [{ type: "table" }] };
        }
        if (sql.includes("pragma_page_count")) {
          return { rows: [{ total_size: 1024 }] };
        }
        if (sql.includes("SELECT COUNT(*)")) {
          return { rows: [{ row_count: 1 }] };
        }
        if (sql.includes("SELECT * FROM")) {
          return { rows: [{ 'col"1': "val" }] };
        }
        return { rows: [{ sql: 'CREATE TABLE "bad""tbl" ("col""1" TEXT)' }] };
      },
    };

    let writtenContent = "";
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      writtenContent = data.toString();
    });

    await manager.createSnapshot(
      "sqlite_drop_table",
      { tableName: 'bad"tbl' },
      "req-quote",
      mockAdapter,
    );

    expect(executedSql.some((s) => s.includes('FROM "bad""tbl"'))).toBe(true);
    expect(writtenContent).toContain('INSERT INTO \\"bad\\"\\"tbl\\" (\\"col\\"\\"1\\")');
  });

  it("breaks cleanup snapshot mtime ties deterministically by filename", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 1, includeData: true },
      auditLogPath,
    );

    vi.mocked(fs.readdir).mockResolvedValue([
      "z_snap.snapshot.json.gz",
      "a_snap.snapshot.json.gz",
    ] as any);

    const sameMtime = new Date(Date.now() - 1000);
    vi.mocked(fs.lstat).mockResolvedValue({
      mtime: sameMtime,
      isSymbolicLink: () => false,
      isFile: () => true,
    } as any);
    const unlinkSpy = vi.mocked(fs.unlink).mockResolvedValue(undefined as never);
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const deletedCount = await manager.cleanup();
    expect(deletedCount).toBe(1);
    expect(unlinkSpy).toHaveBeenCalledWith(join(snapshotDir, "a_snap.snapshot.json.gz"));

    stderrSpy.mockRestore();
  });

  it("resolves Code Mode snake_case target keys across all 5 snapshotted tools", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 20, includeData: false },
      auditLogPath,
    );

    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string, params?: unknown[]) => {
        if (sql.includes("sql FROM sqlite_master") && typeof params?.[0] === "string") {
          return { rows: [{ sql: `CREATE TABLE "${params[0]}" (id INT)` }] };
        }
        return { rows: [] };
      },
    };

    const writtenTargets: string[] = [];
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      const parsed = JSON.parse(data.toString()) as { metadata?: { target?: string } };
      if (parsed.metadata?.target !== undefined) {
        writtenTargets.push(parsed.metadata.target);
      }
    });

    await manager.createSnapshot("sqlite_drop_table", { table_name: "snake_tbl" }, "r1", mockAdapter);
    await manager.createSnapshot("sqlite_drop_index", { index_name: "snake_idx" }, "r2", mockAdapter);
    await manager.createSnapshot("sqlite_drop_view", { view_name: "snake_view" }, "r3", mockAdapter);
    await manager.createSnapshot("sqlite_create_csv_table", { table_name: "snake_csv_tbl" }, "r4", mockAdapter);
    await manager.createSnapshot("sqlite_create_csv_table", { virtual_table: "snake_vtable" }, "r5", mockAdapter);
    await manager.createSnapshot("sqlite_backup", { target_path: "/tmp/t.db" }, "r6", mockAdapter);
    await manager.createSnapshot("sqlite_backup", { backup_path: "/tmp/b.db" }, "r7", mockAdapter);
    await manager.createSnapshot("sqlite_backup", { output_path: "/tmp/o.db" }, "r8", mockAdapter);
    await manager.createSnapshot("sqlite_backup", { file_path: "/tmp/f.db" }, "r9", mockAdapter);

    expect(writtenTargets).toEqual([
      "snake_tbl",
      "snake_idx",
      "snake_view",
      "snake_csv_tbl",
      "snake_vtable",
      "/tmp/t.db",
      "/tmp/b.db",
      "/tmp/o.db",
      "/tmp/f.db",
    ]);
  });

  it("cleans up temp directory in finally when writeFile or rename fails", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async () => ({ rows: [{ sql: "CREATE TABLE t (id INT)" }] }),
    };
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("rename failed"));

    await manager.createSnapshot("sqlite_drop_table", { table: "t" }, "req-rm", mockAdapter);
    await manager.flush();

    expect(fs.rm).toHaveBeenCalledWith(join(snapshotDir, ".tmp-abc123"), {
      recursive: true,
      force: true,
    });
    stderrSpy.mockRestore();
  });

  it("rejects non-snapshot filenames and symlinks in getSnapshot", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );

    expect(await manager.getSnapshot("../etc/passwd")).toBeNull();
    expect(await manager.getSnapshot("notes.json")).toBeNull();
    expect(fs.readFile).not.toHaveBeenCalled();

    vi.mocked(fs.lstat).mockResolvedValueOnce({
      isSymbolicLink: () => true,
      isFile: () => false,
    } as never);
    expect(await manager.getSnapshot("evil.snapshot.json.gz")).toBeNull();
    expect(fs.readFile).not.toHaveBeenCalled();

    // Oversized file rejected before readFile
    vi.mocked(fs.lstat).mockResolvedValueOnce({
      isSymbolicLink: () => false,
      isFile: () => true,
      size: 101 * 1024 * 1024,
    } as never);
    expect(await manager.getSnapshot("huge.snapshot.json")).toBeNull();
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it("formats BLOBs as hex literals and safely handles BigInt, NaN, and undefined values", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string) => {
        if (sql.includes("type FROM sqlite_master")) return { rows: [{ type: "table" }] };
        if (sql.includes("pragma_page_count")) return { rows: [{ total_size: 1024 }] };
        if (sql.includes("SELECT * FROM")) {
          return {
            rows: [
              {
                bin: Buffer.from([0xde, 0xad, 0xbe, 0xef]),
                big: 9007199254740993n,
                badNum: Number.NaN,
                missing: undefined,
              },
            ],
          };
        }
        return { rows: [{ sql: "CREATE TABLE b (bin BLOB)" }] };
      },
    };
    let writtenContent = "";
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      writtenContent = data.toString();
    });

    const fname = await manager.createSnapshot(
      "sqlite_drop_table",
      { table: "a".repeat(120) },
      "req-blob-1",
      mockAdapter,
    );
    await manager.flush();
    expect(fname).toBeDefined();
    expect((fname ?? "").length).toBeLessThan(160);
    expect(writtenContent).toContain("X'deadbeef'");
    expect(writtenContent).toContain("9007199254740993");
    expect(writtenContent).toContain("NULL, NULL");
  });

  it("flushes pending writes before getSnapshot and ignores symlinks in getStats", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );
    let releaseRename!: () => void;
    let markRenameStarted!: () => void;
    const renameStarted = new Promise<void>((resolve) => {
      markRenameStarted = resolve;
    });
    let renamed = false;
    vi.mocked(fs.rename).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          markRenameStarted();
          releaseRename = () => {
            renamed = true;
            resolve();
          };
        }),
    );
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async () => ({ rows: [{ sql: "CREATE TABLE t (id INT)" }] }),
    };

    const createPromise = manager.createSnapshot("sqlite_drop_table", { table: "t" }, "req-1", mockAdapter);
    await renameStarted;
    vi.mocked(fs.readFile).mockResolvedValueOnce(
      Buffer.from(JSON.stringify({ metadata: { timestamp: "2026-01-01", target: "t" }, ddl: "CREATE TABLE t (id INT)" })),
    );
    let listSettled = false;
    const listPromise = manager.listSnapshots().then((res) => {
      listSettled = true;
      return res;
    });
    await Promise.resolve();
    expect(renamed).toBe(false);
    expect(listSettled).toBe(false);
    releaseRename();
    const fname = await createPromise;
    await listPromise;
    expect(renamed).toBe(true);
    expect(listSettled).toBe(true);
    const snap = await manager.getSnapshot(fname ?? "");
    expect(snap?.metadata.target).toBe("t");

    // Symlink skipped in getStats
    vi.mocked(fs.readdir).mockResolvedValueOnce([
      "real.snapshot.json.gz",
      "link.snapshot.json.gz",
    ] as never);
    vi.mocked(fs.lstat)
      .mockResolvedValueOnce({
        isSymbolicLink: () => false,
        isFile: () => true,
        size: 2048,
        mtime: new Date("2026-01-01T00:00:00Z"),
      } as never)
      .mockResolvedValueOnce({
        isSymbolicLink: () => true,
        isFile: () => false,
        size: 999999,
        mtime: new Date("2020-01-01T00:00:00Z"),
      } as never);
    const stats = await manager.getStats();
    expect(stats.count).toBe(1);
    expect(stats.totalSizeKB).toBe(2);
  });

  it("excludes symlinks and non-files from listSnapshots total count", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );

    vi.mocked(fs.readdir).mockResolvedValueOnce([
      "valid.snapshot.json.gz",
      "symlink.snapshot.json.gz",
      "dir.snapshot.json",
    ] as never);
    vi.mocked(fs.lstat).mockImplementation(async (p) => {
      const s = p.toString();
      if (s.includes("symlink")) {
        return { isSymbolicLink: () => true, isFile: () => false } as never;
      }
      if (s.includes("dir")) {
        return { isSymbolicLink: () => false, isFile: () => false } as never;
      }
      return { isSymbolicLink: () => false, isFile: () => true } as never;
    });
    vi.mocked(fs.readFile).mockResolvedValueOnce(
      Buffer.from(
        JSON.stringify({
          metadata: { timestamp: "2026-01-01", target: "t" },
          ddl: "CREATE TABLE t (id INT)",
        }),
      ),
    );

    const { snapshots, total } = await manager.listSnapshots();
    expect(snapshots).toHaveLength(1);
    expect(total).toBe(1);
  });

  it("queries sqlite_master with explicit type filter so triggers cannot shadow tables", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: true },
      auditLogPath,
    );
    const seenSql: string[] = [];
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string) => {
        seenSql.push(sql);
        if (sql.includes("type FROM sqlite_master")) {
          return { rows: [{ type: "table" }] };
        }
        if (sql.includes("pragma_page_count")) {
          return { rows: [{ total_size: 512 }] };
        }
        if (sql.includes("SELECT COUNT(*)")) {
          return { rows: [{ row_count: 0 }] };
        }
        if (sql.includes("sql FROM sqlite_master")) {
          return { rows: [{ sql: "CREATE TABLE orders (id INT)" }] };
        }
        return { rows: [] };
      },
    };

    await manager.createSnapshot(
      "sqlite_drop_table",
      { table: "orders" },
      "req-trigger-shadow",
      mockAdapter,
    );
    expect(seenSql.some((s) => s.includes("AND type = ?"))).toBe(true);
    expect(seenSql.some((s) => s.includes("type = 'table'"))).toBe(true);
  });

  it("strips newlines and redacts secrets from non-existent objectName in buildDdl() fallback comment", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async () => ({ rows: [] }),
    };

    let writtenContent = "";
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      writtenContent = data.toString();
    });

    await manager.createSnapshot(
      "sqlite_drop_table",
      { table: 'foo\ntoken="superSecret99"\nCREATE TABLE injected(x INT); --' },
      "req-nl-breakout",
      mockAdapter,
    );

    const parsed = JSON.parse(writtenContent) as { ddl: string };
    expect(parsed.ddl).not.toContain("\nCREATE TABLE injected");
    expect(parsed.ddl).not.toContain("superSecret99");
    expect(parsed.ddl).toContain("[REDACTED]");
    expect(parsed.ddl.startsWith("-- Object ")).toBe(true);
  });

  it("rejects stderr as auditLogPath when constructing BackupManager (M4)", () => {
    expect(
      () =>
        new BackupManager(
          { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
          "stderr",
        ),
    ).toThrow(/file-backed audit logPath/i);
  });

  it("returns undefined when snapshot persistence fails instead of logging a phantom path (M4)", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );
    const stderrSpy = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("ENOSPC: disk full"));
    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async () => ({ rows: [{ sql: "CREATE TABLE t (id INT)" }] }),
    };

    try {
      const fname = await manager.createSnapshot(
        "sqlite_drop_table",
        { table: "t" },
        "req-fail-1",
        mockAdapter,
      );
      expect(fname).toBeUndefined();
      expect(stderrSpy).toHaveBeenCalledWith(
        expect.stringContaining("[AUDIT-BACKUP] Snapshot write failed"),
      );
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("returns empty on ENOENT but propagates non-ENOENT errors from listSnapshots (H2)", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );

    const enoent = Object.assign(new Error("ENOENT: no such directory"), {
      code: "ENOENT",
    });
    vi.mocked(fs.readdir).mockRejectedValueOnce(enoent);
    await expect(manager.listSnapshots()).resolves.toEqual({
      snapshots: [],
      total: 0,
    });

    const eacces = Object.assign(new Error("EACCES: permission denied"), {
      code: "EACCES",
    });
    vi.mocked(fs.readdir).mockRejectedValueOnce(eacces);
    await expect(manager.listSnapshots()).rejects.toThrow(/EACCES/);
  });

  it("filters sqlite_master by expected object type so same-named tables do not shadow indexes", async () => {
    const manager = new BackupManager(
      { enabled: true, maxAgeDays: 7, maxCount: 10, includeData: false },
      auditLogPath,
    );

    const mockAdapter: SnapshotQueryAdapter = {
      executeQuery: async (sql: string, params?: unknown[]) => {
        if (sql.includes("AND type = ?") && params?.[1] === "index") {
          return {
            rows: [
              {
                type: "index",
                sql: "CREATE INDEX shared_name ON items(id)",
              },
            ],
          };
        }
        return {
          rows: [
            {
              type: "table",
              sql: "CREATE TABLE shared_name (id INT)",
            },
          ],
        };
      },
    };

    let writtenJson = "";
    vi.mocked(fs.writeFile).mockImplementation(async (_p, data) => {
      writtenJson = data.toString();
    });

    await manager.createSnapshot(
      "sqlite_drop_index",
      { indexName: "shared_name" },
      "req-same-name",
      mockAdapter,
    );

    expect(writtenJson).toContain("CREATE INDEX shared_name ON items(id)");
    expect(writtenJson).not.toContain("CREATE TABLE shared_name");
  });
});
