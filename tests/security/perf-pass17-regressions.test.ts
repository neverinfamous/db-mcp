import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { applyCommonPragmas, autoEnableWal } from "../../src/adapters/sqlite-helpers.js";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SandboxPool } from "../../src/codemode/sandbox-pool.js";
import { AuditLogger } from "../../src/audit/logger.js";
import { SystemDb } from "../../src/observability/system-db.js";
import { createModuleLogger } from "../../src/utils/logger/index.js";

describe("Pass 17 Performance Audit Regressions", () => {
  it("emits PRAGMA synchronous = NORMAL immediately after journal_mode = WAL", () => {
    const pragmas: string[] = [];
    const executor = { runPragma: (p: string) => pragmas.push(p) };
    applyCommonPragmas(executor, { walMode: true });
    expect(pragmas).toEqual(["journal_mode = WAL", "synchronous = NORMAL"]);

    const autoPragmas: string[] = [];
    const autoExecutor = { runPragma: (p: string) => autoPragmas.push(p) };
    autoEnableWal(autoExecutor, "test.db", undefined, createModuleLogger("SQLITE"));
    expect(autoPragmas).toEqual(["journal_mode = WAL", "synchronous = NORMAL"]);
  });

  it("memoizes sqlite://schema YAML on cache hit and invalidates on schema change", async () => {
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      await adapter.executeWriteQuery("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)");
      const schemaRes = adapter.getResourceDefinitions().find((r) => r.uri === "sqlite://schema");
      expect(schemaRes).toBeDefined();
      if (!schemaRes) return;

      const ctx = adapter.createContext("test-res");
      const getSchemaSpy = vi.spyOn(adapter, "getSchema");
      const first = await schemaRes.handler(schemaRes.uri, ctx);
      const second = await schemaRes.handler(schemaRes.uri, ctx);
      expect(first).toBe(second);
      expect(getSchemaSpy).toHaveBeenCalledTimes(2);

      await adapter.executeWriteQuery("CREATE TABLE extra (id INTEGER PRIMARY KEY)");
      const third = await schemaRes.handler(schemaRes.uri, ctx);
      expect(third).not.toBe(first);
      expect(third).toContain("extra");
    } finally {
      await adapter.disconnect();
    }
  });

  it("preserves SchemaManager cache across DML-only transactions", async () => {
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    try {
      await adapter.executeWriteQuery("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT)");
      await adapter.listTables();
      const schemaSpy = vi.fn();
      adapter.on("schemaChanged", schemaSpy);

      adapter.beginTransaction();
      await adapter.executeWriteQuery("INSERT INTO items (id, val) VALUES (1, 'a')");
      expect(adapter.isInTransaction()).toBe(true);
      adapter.commitTransaction();

      expect(schemaSpy).not.toHaveBeenCalled();
    } finally {
      await adapter.disconnect();
    }
  });

  it("executes Code Mode via SandboxPool snapshot + async prewarm cleanly", async () => {
    const pool = new SandboxPool({ minInstances: 1, maxInstances: 2 });
    try {
      await pool.initialize();
      const res1 = await pool.execute("console.log('snap'); return 21 * 2;", {});
      expect(res1.success).toBe(true);
      expect(res1.result).toBe(42);
      expect(res1.logs).toEqual(["snap"]);

      const res2 = await pool.execute("return 7 + 8;", {});
      expect(res2.success).toBe(true);
      expect(res2.result).toBe(15);
    } finally {
      pool.dispose();
    }
  });

  it("skips COUNT(*) in AuditLogger.search when offset === 0 and rows < limit", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-audit-reg-"));
    const dbPath = path.join(tempDir, `sys-${crypto.randomUUID()}.db`);
    const sysDb = new SystemDb({ dbPath });
    let auditLogger: AuditLogger | undefined;
    try {
      await sysDb.init();
      auditLogger = new AuditLogger(
        { enabled: true, logPath: dbPath, redact: false, auditReads: false, maxSizeBytes: 0 },
        sysDb,
      );
      await auditLogger.log({
        timestamp: new Date().toISOString(),
        requestId: "req-unique-1",
        tool: "sqlite_write_query",
        category: "write",
        scope: "write",
        durationMs: 2,
        success: true,
      });
      await auditLogger.flush();

      const res = await auditLogger.search({ requestId: "req-unique-1", limit: 25 });
      expect(res.totalCount).toBe(1);
      expect(res.entries.length).toBe(1);
    } finally {
      if (auditLogger) await auditLogger.close();
      sysDb.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
