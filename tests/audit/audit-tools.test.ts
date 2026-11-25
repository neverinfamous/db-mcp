import { describe, it, expect, vi, afterEach } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { DatabaseAdapter } from "../../src/adapters/database-adapter.js";
import type { BackupManager } from "../../src/audit/backup-manager.js";
import { validateDdl } from "../../src/server/registration/audit-tools/helpers.js";
import { registerGetBackupTool } from "../../src/server/registration/audit-tools/backup/get-backup.js";
import { registerRestoreBackupTool } from "../../src/server/registration/audit-tools/backup/restore-backup.js";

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
        .mockResolvedValueOnce({ rows: [] }) // BEGIN TRANSACTION;
        .mockRejectedValueOnce(new Error("primary DDL failure"))
        .mockRejectedValueOnce(new Error("secondary rollback failure"));
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeQuery } as unknown as DatabaseAdapter],
      ]);

      const handler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "ok.snapshot.json.gz" });

      expect(res.isError).toBe(true);
      expect(res.structuredContent["error"]).toContain("primary DDL failure");
      expect(res.structuredContent["error"]).not.toContain(
        "secondary rollback failure",
      );
    });
  });
});
