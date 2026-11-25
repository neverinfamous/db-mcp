import { describe, it, expect, vi, afterEach } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../src/adapters/database-adapter.js";
import type { BackupManager } from "../../src/audit/backup-manager.js";
import {
  splitSqlStatements,
  validateDdl,
} from "../../src/server/registration/audit-tools/helpers.js";
import { registerDiffBackupTool } from "../../src/server/registration/audit-tools/backup/diff-backup.js";
import { registerGetBackupTool } from "../../src/server/registration/audit-tools/backup/get-backup.js";
import { registerRestoreBackupTool } from "../../src/server/registration/audit-tools/backup/restore-backup.js";
import {
  extractToolFailure,
  redactSensitiveKeys,
} from "../../src/audit/interceptor-helpers.js";

type RegisteredToolHandler = (args: unknown) => Promise<{
  content: { type: "text"; text: string }[];
  isError?: boolean;
  structuredContent: Record<string, unknown>;
}>;

function captureToolHandler(
  registerFn: (server: McpServer) => void,
): RegisteredToolHandler {
  let captured: RegisteredToolHandler | undefined;
  const mockServer = {
    registerTool: (
      _name: string,
      _meta: unknown,
      handler: RegisteredToolHandler,
    ) => {
      captured = handler;
    },
  } as unknown as McpServer;
  registerFn(mockServer);
  if (!captured) {
    throw new Error("Expected registerTool callback to be captured");
  }
  return captured;
}

describe("Audit Backup Tool Hardening", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("validateDdl", () => {
    it("allows valid DDL statements", () => {
      expect(() =>
        validateDdl("CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT)"),
      ).not.toThrow();
      expect(() =>
        validateDdl("CREATE INDEX idx_users_email ON users(email)"),
      ).not.toThrow();
      expect(() =>
        validateDdl(
          "CREATE VIEW v_joined AS SELECT a.id FROM a JOIN b ON a.id = b.id",
        ),
      ).not.toThrow();
      expect(() =>
        validateDdl(
          "CREATE TRIGGER tr_audit AFTER INSERT ON users BEGIN INSERT INTO log VALUES (CASE WHEN NEW.id > 0 THEN 1 ELSE 0 END); END",
        ),
      ).not.toThrow();
    });

    it("enforces strict CREATE DDL allowlist and blocks destructive or cross-schema statements", () => {
      expect(() => validateDdl("DROP TABLE users")).toThrow(
        "unauthorized command",
      );
      expect(() => validateDdl("DELETE FROM users")).toThrow(
        "unauthorized command",
      );
      expect(() => validateDdl("UPDATE users SET role = 'admin'")).toThrow(
        "unauthorized command",
      );
      expect(() => validateDdl("VACUUM INTO '/tmp/exfil.db'")).toThrow(
        "unauthorized command",
      );
      expect(() =>
        validateDdl("CREATE TABLE other_db.evil (id INTEGER)"),
      ).toThrow("target a specific database");
      expect(() =>
        validateDdl(
          "CREATE TRIGGER tr AFTER INSERT ON other_db.t BEGIN SELECT 1; END",
        ),
      ).toThrow("target a specific database");
    });

    it("splits SQLite DDL statements preserving trigger bodies, CASE blocks, and quoted semicolons", () => {
      const sql = [
        "CREATE TABLE t (id INT, sep TEXT DEFAULT ';');",
        "CREATE TRIGGER tr AFTER INSERT ON t BEGIN INSERT INTO log VALUES (CASE WHEN NEW.id > 0 THEN 'a;b' ELSE 'c' END); END;",
        "CREATE INDEX idx_t ON t(id);",
      ].join("\n");
      const stmts = splitSqlStatements(sql);
      expect(stmts).toHaveLength(3);
      expect(stmts[0]).toContain("DEFAULT ';'");
      expect(stmts[1]).toContain("BEGIN INSERT INTO log");
      expect(stmts[1]).toContain("END");
      expect(stmts[2]).toBe("CREATE INDEX idx_t ON t(id)");
    });

    it("rejects unauthorized keywords and schema targets with tabs, newlines, quotes, or whitespace", () => {
      expect(() => validateDdl("PRAGMA\nwritable_schema = ON")).toThrow(
        "unauthorized command",
      );
      expect(() => validateDdl("ATTACH\t'/tmp/evil.db' AS evil")).toThrow(
        "unauthorized command",
      );
      expect(() => validateDdl("DETACH\r\nevil")).toThrow(
        "unauthorized command",
      );
      expect(() =>
        validateDdl(
          "CREATE TABLE t (x TEXT DEFAULT (LOAD_EXTENSION ('/tmp/evil.so')))",
        ),
      ).toThrow("unauthorized command");
      expect(() =>
        validateDdl(
          'CREATE TRIGGER tr AFTER INSERT ON "main".t BEGIN SELECT 1; END',
        ),
      ).toThrow("target a specific database");
      expect(() =>
        validateDdl(
          "CREATE TRIGGER tr AFTER INSERT ON\tTEMP.t BEGIN SELECT 1; END",
        ),
      ).toThrow("target a specific database");
    });
  });

  describe("sqlite_audit_get_backup", () => {
    it("redacts SQL string literals in both structuredContent and content text", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: {
            timestamp: "2026-01-01T00:00:00Z",
            tool: "sqlite_drop_table",
            target: "secrets",
            type: "ddl+data",
            requestId: "req-1",
            sizeBytes: 128,
          },
          ddl: "CREATE TABLE secrets (id INT, token TEXT DEFAULT 'top-secret-default');",
          data: "INSERT INTO secrets VALUES (1, 'live-api-key');",
        }),
      } as unknown as BackupManager;

      const handler = captureToolHandler((server) =>
        registerGetBackupTool(server, fakeManager),
      );
      const res = await handler({ filename: "snap.snapshot.json.gz" });

      expect(res.isError).toBeUndefined();
      expect(res.structuredContent["ddl"]).toBe(
        "CREATE TABLE secrets (id INT, token TEXT DEFAULT '***');",
      );
      expect(res.structuredContent["data"]).toBe(
        "INSERT INTO secrets VALUES (1, '***');",
      );
      expect(res.content[0]?.text).not.toContain("top-secret-default");
      expect(res.content[0]?.text).not.toContain("live-api-key");
      expect(res.content[0]?.text).toContain("'***'");
    });
  });

  describe("sqlite_audit_restore_backup", () => {
    it("pre-validates all statements before opening a transaction", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          ddl: "CREATE TABLE safe_t (id INT);\nPRAGMA\nwritable_schema=ON;",
        }),
      } as unknown as BackupManager;

      const executeQuery = vi.fn().mockResolvedValue({ rows: [] });
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeQuery } as unknown as DatabaseAdapter],
      ]);

      const handler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "tampered.snapshot.json.gz" });

      expect(res.isError).toBe(true);
      expect(res.structuredContent["error"]).toContain("unauthorized command");
      expect(executeQuery).not.toHaveBeenCalled();
    });

    it("preserves the original execution error even if ROLLBACK throws", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          ddl: "CREATE TABLE ok_t (id INT);",
        }),
      } as unknown as BackupManager;

      const executeQuery = vi
        .fn()
        .mockResolvedValueOnce({ rows: [] }) // BEGIN IMMEDIATE;
        .mockRejectedValueOnce(new Error("primary DDL failure"))
        .mockRejectedValueOnce(new Error("secondary rollback failure"));
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeQuery } as unknown as DatabaseAdapter],
      ]);

      const handler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "ok.snapshot.json.gz" });

      expect(executeQuery).toHaveBeenNthCalledWith(1, "BEGIN IMMEDIATE;");
      expect(res.isError).toBe(true);
      expect(res.structuredContent["error"]).toContain("primary DDL failure");
      expect(res.structuredContent["error"]).not.toContain(
        "secondary rollback failure",
      );
    });
  });

  describe("sqlite_audit_diff_backup & interceptor-helpers hardening", () => {
    it("redacts SQL string literals in diff_backup definitions", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: { timestamp: "2026-01-01T00:00:00Z", target: "secrets" },
          ddl: "CREATE TABLE secrets (id INT, token TEXT DEFAULT 'old-secret');",
        }),
      } as unknown as BackupManager;
      const executeReadQuery = vi.fn().mockResolvedValue({
        rows: [
          {
            name: "secrets",
            type: "table",
            sql: "CREATE TABLE secrets (id INT, token TEXT DEFAULT 'new-secret')",
          },
        ],
      });
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeReadQuery } as unknown as DatabaseAdapter],
      ]);
      const handler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "s.snapshot.json.gz" });
      expect(res.isError).toBeUndefined();
      const text = res.content[0]?.text ?? "";
      expect(text).not.toContain("old-secret");
      expect(text).not.toContain("new-secret");
      expect(text).toContain("'***'");
    });

    it("short-circuits extractToolFailure on happy-path structuredContent and redacts deep/broad secret keys", () => {
      const parseSpy = vi.spyOn(JSON, "parse");
      const happy = extractToolFailure({
        structuredContent: { success: true, rows: [] },
        content: [{ type: "text", text: "<database_output>{\"success\":true}</database_output>" }],
      });
      expect(happy.failed).toBe(false);
      expect(parseSpy).not.toHaveBeenCalled();

      const redacted = redactSensitiveKeys({
        db_encryption_key: "secret-key",
        authToken: "tok-123",
        tokenEstimate: 42,
        a: { b: { c: { d: { e: { f: { deep: "hidden" } } } } } },
      }) as Record<string, unknown>;
      expect(redacted["db_encryption_key"]).toBe("[REDACTED]");
      expect(redacted["authToken"]).toBe("[REDACTED]");
      expect(redacted["tokenEstimate"]).toBe(42);
      const deepVal = ((((((redacted["a"] as Record<string, unknown>)["b"] as Record<string, unknown>)["c"] as Record<string, unknown>)["d"] as Record<string, unknown>)["e"] as Record<string, unknown>)["f"]);
      expect(deepVal).toBe("[REDACTED_DEPTH]");
    });
  });
});
