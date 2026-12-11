import { describe, it, expect, vi, afterEach } from "vitest";
import type { McpServer } from "@modelcontextprotocol/server";
import type { DatabaseAdapter } from "../../src/adapters/database-adapter.js";
import type { BackupManager } from "../../src/audit/backup-manager.js";
import {
  redactPayloadStrings,
  redactSqlLiterals,
  splitSqlStatements,
  validateDdl,
} from "../../src/server/registration/audit-tools/helpers.js";
import { registerBuiltInTools } from "../../src/server/registration/built-in-tools.js";
import { registerDiffBackupTool } from "../../src/server/registration/audit-tools/backup/diff-backup.js";
import { registerGetBackupTool } from "../../src/server/registration/audit-tools/backup/get-backup.js";
import { registerListBackupsTool } from "../../src/server/registration/audit-tools/backup/list-backups.js";
import { registerRestoreBackupTool } from "../../src/server/registration/audit-tools/backup/restore-backup.js";
import { registerAuditSearchTool } from "../../src/server/registration/audit-tools/search.js";
import { registerAuditResource } from "../../src/server/registration/audit-tools/resource.js";
import { InsufficientScopeError } from "../../src/auth/errors.js";
import {
  clearToolScopeMap,
  getRequiredScope,
  registerToolScope,
} from "../../src/auth/scope-map.js";
import { clearToolScopes } from "../../src/auth/scopes/enforcement.js";
import type { AuditLogger } from "../../src/audit/logger.js";
import { registerToolImpl } from "../../src/adapters/registration/tools.js";
import { runWithAuthContext } from "../../src/auth/auth-context.js";
import {
  createAuditInterceptor,
  type AuditInterceptor,
} from "../../src/audit/interceptor.js";
import { registerAdminTools } from "../../src/server/registration/admin-tools.js";
import { registerCleanupTool } from "../../src/server/registration/audit-tools/backup/cleanup.js";
import { registerObservabilityResources } from "../../src/server/registration/observability-resources.js";
import { registerHelpResources } from "../../src/server/registration/help-resources.js";
import { parseToolFilter } from "../../src/filtering/tool-filter.js";
import {
  extractToolFailure,
  redactSensitiveKeys,
} from "../../src/audit/interceptor-helpers.js";
import {
  AuditDiffBackupSchema,
  AuditGetBackupSchema,
  AuditListBackupsSchema,
  AuditRestoreBackupSchema,
  AuditRestoreBackupValidationSchema,
  AuditSearchSchema,
  ServerConfigSchema,
} from "../../src/adapters/sqlite/schemas/admin.js";
import {
  redactObject,
  redactRecord,
  redactString,
} from "../../src/utils/redaction.js";

type RegisteredToolHandler = (
  args?: unknown,
  extra?: unknown,
) => Promise<{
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
    clearToolScopes();
    clearToolScopeMap();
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

    it("does not swallow stacked statements on unquoted BEGIN/CASE column names and rejects malformed triggers", () => {
      const validMulti = splitSqlStatements(
        "CREATE TABLE events (id INT, begin TEXT); CREATE INDEX idx_e ON events(id);",
      );
      expect(validMulti).toHaveLength(2);
      expect(() => validateDdl(validMulti[0] ?? "")).not.toThrow();
      expect(() => validateDdl(validMulti[1] ?? "")).not.toThrow();

      const attack = splitSqlStatements(
        "CREATE TABLE t (begin INT); DROP TABLE users;",
      );
      expect(attack).toHaveLength(2);
      expect(() =>
        validateDdl("CREATE TABLE t (begin INT); DROP TABLE users;"),
      ).toThrow("multiple statements");
      expect(() =>
        validateDdl("CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1;"),
      ).toThrow("malformed trigger");
      expect(() =>
        validateDdl(
          "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END DROP TABLE x",
        ),
      ).toThrow("malformed trigger");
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
          'CREATE VIEW v AS SELECT "load_extension"(\'/tmp/evil.so\')',
        ),
      ).toThrow("unauthorized command");
      expect(() =>
        validateDdl(
          "CREATE VIEW v AS SELECT `load_extension`('/tmp/evil.so')",
        ),
      ).toThrow("unauthorized command");
      expect(() =>
        validateDdl(
          "CREATE VIEW v AS SELECT [load_extension]('/tmp/evil.so')",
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

    it("produces valid JSON when snapshot metadata contains apostrophes", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: {
            timestamp: "2026-01-01T00:00:00Z",
            tool: "sqlite_drop_table",
            target: "user's_secrets",
            type: "ddl",
            requestId: "req-apo-1",
            sizeBytes: 64,
            dataSkippedReason: "can't capture oversized table",
          },
          ddl: "CREATE TABLE t (token TEXT DEFAULT 'secret-val');",
        }),
      } as unknown as BackupManager;

      const handler = captureToolHandler((server) =>
        registerGetBackupTool(server, fakeManager),
      );
      const res = await handler({ filename: "apo.snapshot.json.gz" });

      expect(res.isError).toBeUndefined();
      const rawText = res.content[0]?.text ?? "";
      expect(rawText).toContain("<database_output>");
      expect(rawText).toContain("</database_output>");
      const innerJson = rawText
        .replace(/^[\s\S]*?<database_output>\n/, "")
        .replace(/\n<\/database_output>$/, "");
      expect(() => JSON.parse(innerJson)).not.toThrow();
      const parsedText = JSON.parse(innerJson) as {
        ddl?: string;
        metadata?: { target?: string; dataSkippedReason?: string };
      };
      expect(parsedText.ddl).toBe("CREATE TABLE t (token TEXT DEFAULT '***');");
      expect(parsedText.metadata?.target).toBe("user's_secrets");
      expect(parsedText.metadata?.dataSkippedReason).toBe(
        "can't capture oversized table",
      );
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

    it("validates DDL during dryRun and rejects tampered snapshots", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          ddl: "CREATE TABLE t (begin INT); DROP TABLE users;",
        }),
      } as unknown as BackupManager;
      const executeQuery = vi.fn();
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeQuery } as unknown as DatabaseAdapter],
      ]);
      const handler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({
        filename: "tampered.snapshot.json.gz",
        dryRun: true,
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent["error"]).toContain("unauthorized command");
      expect(executeQuery).not.toHaveBeenCalled();
    });
  });

  describe("sqlite_audit_diff_backup & interceptor-helpers hardening", () => {
    it("parses CREATE UNIQUE INDEX, unspaced CREATE TABLE name(...), and escaped quoted names", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: { timestamp: "2026-01-01T00:00:00Z", target: "users" },
          ddl: [
            "CREATE TABLE users(id INT);",
            "CREATE UNIQUE INDEX idx_u ON users(id);",
            'CREATE TABLE "my""tbl"(id INT);',
          ].join("\n"),
        }),
      } as unknown as BackupManager;
      const executeReadQuery = vi.fn().mockResolvedValue({
        rows: [
          { name: "users", type: "table", sql: "CREATE TABLE users(id INT, email TEXT)" },
          { name: "idx_u", type: "index", sql: "CREATE UNIQUE INDEX idx_u ON users(id)" },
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
      const diffs = res.structuredContent["diffs"] as Array<{
        object: string;
        status: string;
      }>;
      expect(diffs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ object: "users", status: "modified" }),
          expect.objectContaining({ object: 'my"tbl', status: "removed" }),
        ]),
      );
      expect(diffs.some((d) => d.object === "idx_u")).toBe(false);
    });

    it("redacts SQL string literals in sqlite_audit_search results", async () => {
      const fakeAuditLogger = {
        search: vi.fn().mockResolvedValue({
          entries: [
            {
              timestamp: "2026-01-01T00:00:00Z",
              requestId: "r-1",
              tool: "sqlite_write_query",
              category: "write",
              scope: "write",
              user: null,
              scopes: [],
              durationMs: 2,
              success: false,
              error: "CHECK failed for 'super-secret-value'",
            },
          ],
          totalCount: 1,
        }),
      } as unknown as AuditLogger;
      const handler = captureToolHandler((server) =>
        registerAuditSearchTool(server, fakeAuditLogger),
      );
      const res = await handler({});
      expect(res.isError).toBeUndefined();
      expect(res.content[0]?.text).not.toContain("super-secret-value");
      expect(res.content[0]?.text).toContain("'***'");
    });

    it("passes skipSnapshot: true to auditInterceptor when direct tool scope is denied", async () => {
      const around = vi.fn(
        async (
          _tool: string,
          _args: unknown,
          _reqId: string,
          fn: () => Promise<unknown>,
        ) => fn(),
      );
      const fakeAdapter = {
        createContext: () => ({ requestId: "req-scope-1", timestamp: new Date() }),
        getAuditInterceptor: () => ({ around }) as unknown as AuditInterceptor,
      };
      const handler = captureToolHandler((server) =>
        registerToolImpl(fakeAdapter, server, {
          name: "sqlite_drop_table",
          description: "Drop table",
          group: "schema",
          requiredScopes: ["admin"],
          handler: vi.fn(),
        }),
      );
      const res = await runWithAuthContext(
        { authenticated: true, scopes: ["read"] },
        () => handler({ table: "users" }),
      );
      expect(res.isError).toBe(true);
      expect(around).toHaveBeenCalledWith(
        "sqlite_drop_table",
        expect.anything(),
        "req-scope-1",
        expect.any(Function),
        { skipSnapshot: true },
      );
    });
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

  describe("sqlite://audit resource scope enforcement", () => {
    it("rejects non-admin auth contexts and allows admin or full scopes", async () => {
      let capturedHandler:
        | (() => Promise<{ contents: { uri: string; text: string }[] }>)
        | undefined;
      const mockServer = {
        registerResource: (
          _name: string,
          _uri: string,
          _meta: unknown,
          handler: () => Promise<{ contents: { uri: string; text: string }[] }>,
        ) => {
          capturedHandler = handler;
        },
      } as unknown as McpServer;
      const fakeAuditLogger = {
        recent: vi.fn().mockResolvedValue([]),
      } as unknown as AuditLogger;

      registerAuditResource(mockServer, fakeAuditLogger, null);
      if (!capturedHandler) {
        throw new Error("Expected registerResource callback to be captured");
      }
      const handler = capturedHandler;

      await expect(
        runWithAuthContext({ authenticated: true, scopes: ["read"] }, () =>
          handler(),
        ),
      ).rejects.toThrow(InsufficientScopeError);

      const adminRes = await runWithAuthContext(
        { authenticated: true, scopes: ["admin"] },
        () => handler(),
      );
      expect(adminRes.contents[0]?.uri).toBe("sqlite://audit");

      const fullRes = await runWithAuthContext(
        { authenticated: true, scopes: ["full"] },
        () => handler(),
      );
      expect(fullRes.contents[0]?.uri).toBe("sqlite://audit");
    });
  });

  describe("new observability & redaction hardening", () => {
    it("redacts quoted credentials in redactString, redactObject, and redactSensitiveKeys", () => {
      const sample =
        'const password = "superSecret123"; secret=\'mySecret\'; {"api_key": "key12345"}; DATABASE_URL="postgres://u:p@h/db"';
      const scrubbed = redactString(sample);
      expect(scrubbed).not.toContain("superSecret123");
      expect(scrubbed).not.toContain("mySecret");
      expect(scrubbed).not.toContain("key12345");
      expect(scrubbed).not.toContain("postgres://u:p@h/db");

      const argsScrubbed = redactSensitiveKeys({
        code: sample,
        nested: { note: "token: 'tokSecret99'" },
      }) as { code: string; nested: { note: string } };
      expect(argsScrubbed.code).not.toContain("superSecret123");
      expect(argsScrubbed.nested.note).not.toContain("tokSecret99");

      const nullProtoView = Object.assign(
        Object.create(null) as Record<string, unknown>,
        new Uint8Array([1, 2]),
      );
      expect(() => redactObject(nullProtoView)).not.toThrow();

      const sharedLeaf = { label: "shared", apiKey: "secret-123" };
      const dag = { first: sharedLeaf, second: sharedLeaf };
      const dagResult = redactObject(dag) as {
        first: Record<string, unknown>;
        second: Record<string, unknown>;
      };
      expect(dagResult.first["label"]).toBe("shared");
      expect(dagResult.first["apiKey"]).toBe("[REDACTED]");
      expect(dagResult.second["label"]).toBe("shared");

      const cyclic: Record<string, unknown> = {
        name: "cycle",
        hexkey: "deadbeef",
        passphrase: "secret",
        when: new Date("2026-01-01T00:00:00.000Z"),
        invalidDate: new Date("invalid"),
        pattern: /secret/,
      };
      cyclic["self"] = cyclic;
      const cyclicResult = redactObject(cyclic) as Record<string, unknown>;
      expect(cyclicResult["hexkey"]).toBe("[REDACTED]");
      expect(cyclicResult["passphrase"]).toBe("[REDACTED]");
      expect(cyclicResult["when"]).toBe("2026-01-01T00:00:00.000Z");
      expect(cyclicResult["invalidDate"]).toBe("[Invalid Date]");
      expect(cyclicResult["pattern"]).toBe("/secret/");
      expect(cyclicResult["self"]).toBe("[Circular]");
    });

    it("distinguishes same-named tables and triggers in sqlite_audit_diff_backup", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: { timestamp: "2026-01-01T00:00:00Z", target: "orders" },
          ddl: [
            "CREATE TABLE orders (id INT);",
            "CREATE TRIGGER orders AFTER INSERT ON orders BEGIN SELECT 1; END;",
          ].join("\n"),
        }),
      } as unknown as BackupManager;
      const executeReadQuery = vi.fn().mockResolvedValue({
        rows: [
          { name: "orders", type: "table", sql: "CREATE TABLE orders (id INT, total REAL)" },
          {
            name: "orders",
            type: "trigger",
            sql: "CREATE TRIGGER orders AFTER INSERT ON orders BEGIN SELECT 1; END",
          },
        ],
      });
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeReadQuery } as unknown as DatabaseAdapter],
      ]);
      const handler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "same-name.snapshot.json.gz" });
      expect(res.isError).toBeUndefined();
      const diffs = res.structuredContent["diffs"] as Array<{
        object: string;
        type: string;
        status: string;
      }>;
      expect(diffs).toEqual([
        expect.objectContaining({ object: "orders", type: "table", status: "modified" }),
      ]);
    });

    it("parses unquoted identifiers containing $ in sqlite_audit_diff_backup", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: { timestamp: "2026-01-01T00:00:00Z", target: "foo$bar" },
          ddl: "CREATE TABLE foo$bar (id INT);",
        }),
      } as unknown as BackupManager;
      const executeReadQuery = vi.fn().mockResolvedValue({
        rows: [
          { name: "foo$bar", type: "table", sql: "CREATE TABLE foo$bar (id INT)" },
        ],
      });
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeReadQuery } as unknown as DatabaseAdapter],
      ]);
      const handler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "dollar.snapshot.json.gz" });
      expect(res.isError).toBeUndefined();
      expect(res.structuredContent["diffs"]).toEqual([]);
    });

    it("parses unspaced quoted and bracketed identifiers in sqlite_audit_diff_backup", async () => {
      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: { timestamp: "2026-01-01T00:00:00Z", target: "users" },
          ddl: 'CREATE TABLE"users"(id INT);\nCREATE TABLE IF NOT EXISTS[items](id INT);',
        }),
      } as unknown as BackupManager;
      const executeReadQuery = vi.fn().mockResolvedValue({
        rows: [
          { name: "users", type: "table", sql: 'CREATE TABLE"users"(id INT)' },
          {
            name: "items",
            type: "table",
            sql: "CREATE TABLE IF NOT EXISTS[items](id INT)",
          },
        ],
      });
      const adapters = new Map<string, DatabaseAdapter>([
        ["default", { executeReadQuery } as unknown as DatabaseAdapter],
      ]);
      const handler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adapters),
      );
      const res = await handler({ filename: "unspaced.snapshot.json.gz" });
      expect(res.isError).toBeUndefined();
      expect(res.structuredContent["diffs"]).toEqual([]);
    });

    it("routes server admin and audit tools through auditInterceptor when wired", async () => {
      const around = vi.fn(
        async (
          _tool: string,
          _args: unknown,
          _reqId: string,
          fn: () => Promise<unknown>,
        ) => fn(),
      );
      const interceptor = { around } as unknown as AuditInterceptor;
      const fakeBackup = {
        cleanup: vi.fn().mockResolvedValue(2),
      } as unknown as BackupManager;

      const configHandler = captureToolHandler((server) =>
        registerAdminTools(server, () => interceptor),
      );
      const cleanupHandler = captureToolHandler((server) =>
        registerCleanupTool(server, fakeBackup, interceptor),
      );

      await configHandler({ action: "get" }, {});
      await cleanupHandler({});

      expect(around).toHaveBeenCalledWith(
        "sqlite_server_config",
        { action: "get" },
        expect.any(String),
        expect.any(Function),
        { skipSnapshot: true },
      );
      expect(around).toHaveBeenCalledWith(
        "sqlite_audit_cleanup",
        undefined,
        expect.any(String),
        expect.any(Function),
        { skipSnapshot: true },
      );
    });

    it("preserves user, scopes, and redacted args on read-only sqlite_execute_code audit entries", async () => {
      registerToolScope("sqlite_execute_code", "read");
      const logged: Record<string, unknown>[] = [];
      const fakeLogger = {
        config: { enabled: true, logPath: "stderr", redact: false, auditReads: false },
        log: vi.fn((entry: Record<string, unknown>) => {
          logged.push(entry);
        }),
      } as unknown as AuditLogger;
      const interceptor = createAuditInterceptor(fakeLogger);

      await runWithAuthContext(
        { authenticated: true, scopes: ["read"], claims: { sub: "reader@example.com" } },
        () =>
          interceptor.around(
            "sqlite_execute_code",
            { code: 'const secret = "hidden123"; return 1;', readonly: true },
            "req-cm-ro",
            () => Promise.resolve({ content: [{ type: "text", text: "1" }] }),
          ),
      );

      expect(logged).toHaveLength(1);
      expect(logged[0]?.["scope"]).toBe("read");
      expect(logged[0]?.["user"]).toBe("reader@example.com");
      expect(logged[0]?.["scopes"]).toEqual(["read"]);
      expect(
        JSON.stringify(logged[0]?.["args"]),
      ).not.toContain("hidden123");
    });

    it("enforces read scope on sqlite://metrics and sqlite://help* when authCtx is present", async () => {
      const resourceHandlers = new Map<string, () => unknown>();
      const mockServer = {
        registerResource: (
          _name: string,
          uri: string,
          _meta: unknown,
          handler: () => unknown,
        ) => {
          resourceHandlers.set(uri, handler);
        },
      } as unknown as McpServer;

      registerObservabilityResources(mockServer);
      registerHelpResources(mockServer, parseToolFilter("core"));

      const metricsHandler = resourceHandlers.get("sqlite://metrics");
      const helpHandler = resourceHandlers.get("sqlite://help");
      expect(metricsHandler).toBeDefined();
      expect(helpHandler).toBeDefined();

      expect(() =>
        runWithAuthContext({ authenticated: true, scopes: [] }, () =>
          metricsHandler?.(),
        ),
      ).toThrow(InsufficientScopeError);
      expect(() =>
        runWithAuthContext({ authenticated: true, scopes: [] }, () =>
          helpHandler?.(),
        ),
      ).toThrow(InsufficientScopeError);
    });

    it("emits embedded YAML _meta.tokenEstimate without top-level _meta or frozen lastModified on sqlite://metrics", () => {
      let registeredMeta: { annotations?: { lastModified?: string } } | undefined;
      let metricsHandler: (() => { contents: Array<{ text: string }>; _meta?: unknown }) | undefined;
      const mockServer = {
        registerResource: (
          _name: string,
          uri: string,
          meta: { annotations?: { lastModified?: string } },
          handler: () => { contents: Array<{ text: string }>; _meta?: unknown },
        ) => {
          if (uri === "sqlite://metrics") {
            registeredMeta = meta;
            metricsHandler = handler;
          }
        },
      } as unknown as McpServer;

      registerObservabilityResources(mockServer);
      expect(registeredMeta?.annotations?.lastModified).toBeUndefined();
      const res = metricsHandler?.();
      expect(res?._meta).toBeUndefined();
      expect(res?.contents[0]?.text).toMatch(/\n_meta:\n {2}tokenEstimate: \d+\n$/);
    });

    it("rejects apostrophe-in-quoted-identifier validateDdl() bypasses and unterminated quotes while allowing valid quoted apostrophes", () => {
      expect(() =>
        validateDdl('CREATE TABLE "o\'reilly" (id INT PRIMARY KEY)'),
      ).not.toThrow();

      expect(() =>
        validateDdl(
          "CREATE TRIGGER \"a'b\" AFTER INSERT ON other.t BEGIN SELECT load_extension('x'); END",
        ),
      ).toThrow(/unauthorized|specific database/i);

      expect(() =>
        validateDdl(
          "CREATE TRIGGER `a'b` AFTER INSERT ON t BEGIN SELECT load_extension('x'); END",
        ),
      ).toThrow(/unauthorized/i);

      expect(() =>
        validateDdl(
          "CREATE TRIGGER [a'b] AFTER INSERT ON t BEGIN SELECT load_extension('x'); END",
        ),
      ).toThrow(/unauthorized/i);

      expect(() =>
        validateDdl('CREATE TABLE "unterminated (id INT)'),
      ).toThrow(/unterminated quote/i);
    });

    it("redacts Bearer tokens, credentials, and __proto__ safely in redactPayloadStrings()", () => {
      const input = JSON.parse(
        '{"msg":"Authorization: Bearer secretTok123 password=\\"pw99\\"","sql":"INSERT INTO t VALUES (\'lit\')","__proto__":{"polluted":true}}',
      ) as Record<string, unknown>;
      const redacted = redactPayloadStrings(input) as Record<string, unknown>;
      expect(redacted["msg"]).not.toContain("secretTok123");
      expect(redacted["msg"]).not.toContain("pw99");
      expect(redacted["sql"]).toBe("INSERT INTO t VALUES ('***')");
      expect(({} as Record<string, unknown>)["polluted"]).toBeUndefined();
    });

    it("handles Uint8Array/Buffer in redactSensitiveKeys() without byte-index expansion", () => {
      const redacted = redactSensitiveKeys({
        payload: Buffer.from("abcd"),
        nested: { token: "secret123" },
      }) as Record<string, unknown>;
      expect(redacted["payload"]).toBe("[Buffer: 61626364]");
      expect((redacted["nested"] as Record<string, unknown>)["token"]).toBe(
        "[REDACTED]",
      );
    });

    it("registers read scope in scope-map for built-in tools so AuditInterceptor does not classify them as admin", () => {
      const mockServer = {
        registerTool: vi.fn(),
      } as unknown as McpServer;
      registerBuiltInTools(
        mockServer,
        new Map(),
        {
          name: "db-mcp-test",
          version: "0.0.0",
          transport: "stdio",
          databases: [],
        },
        parseToolFilter("codemode"),
      );
      expect(getRequiredScope("server_info")).toBe("read");
      expect(getRequiredScope("server_health")).toBe("read");
      expect(getRequiredScope("list_adapters")).toBe("read");
    });

    it("sanitizes raw connectionString from server_info, server_health, and list_adapters responses", async () => {
      const registeredTools = new Map<string, (...args: unknown[]) => unknown>();
      const mockServer = {
        registerTool: vi.fn((name: string, _opts: unknown, handler: (...args: unknown[]) => unknown) => {
          registeredTools.set(name, handler);
        }),
      } as unknown as McpServer;
      const mockAdapter = {
        type: "sqlite",
        name: "Mock SQLite",
        version: "1.0.0",
        isConnected: () => true,
        getInfo: () => ({ type: "sqlite", name: "Mock SQLite", version: "1.0.0" }),
        getHealth: async () => ({ connected: true }),
      };
      const secretPath = "/Users/alice/private/prod-secrets.db";
      const adaptersMap = new Map([[`sqlite:${secretPath}`, mockAdapter as never]]);

      registerBuiltInTools(
        mockServer,
        adaptersMap,
        {
          name: "db-mcp-test",
          version: "0.0.0",
          transport: "stdio",
          databases: [{ type: "sqlite", connectionString: secretPath }],
        },
        parseToolFilter("codemode"),
      );

      const infoRes = (await registeredTools.get("server_info")?.()) as { content: { text: string }[] };
      const healthRes = (await registeredTools.get("server_health")?.()) as { content: { text: string }[] };
      const listRes = (await registeredTools.get("list_adapters")?.()) as { content: { text: string }[] };

      for (const res of [infoRes, healthRes, listRes]) {
        const text = res.content[0]?.text ?? "";
        expect(text).not.toContain(secretPath);
        expect(text).toContain("sqlite:default");
      }
    });

    it("rejects unterminated /* block comments in validateDdl() and masks unterminated single quotes in redactSqlLiterals()", () => {
      expect(() =>
        validateDdl("CREATE TABLE t (id INT) /* unterminated"),
      ).toThrow(/unterminated quote/i);
      expect(() =>
        validateDdl("CREATE VIRTUAL TABLE evil_csv USING csv(filename='/etc/passwd')"),
      ).toThrow(/not permitted during restore/i);
      expect(() =>
        validateDdl("CREATE VIRTUAL TABLE safe_fts USING fts5(content)"),
      ).not.toThrow();
      expect(redactSqlLiterals("INSERT INTO t VALUES ('unterminated-secret")).toBe(
        "INSERT INTO t VALUES ('***'",
      );
    });

    it("redacts sensitive key names, URL credentials, BigInt, and SQL comment secrets across audit payloads and diff/restore dryRun", async () => {
      const redacted = redactPayloadStrings({
        password: "plain-password",
        token: "opaque-token",
        dsn: "postgres://admin:pgSecret@db.internal:5432/app",
        bigId: 9007199254740993n,
        raw: Buffer.from("abcd"),
      }) as Record<string, unknown>;
      expect(redacted["password"]).toBe("[REDACTED]");
      expect(redacted["token"]).toBe("[REDACTED]");
      expect(redacted["dsn"]).toBe("postgres://admin:[REDACTED]@db.internal:5432/app");
      expect(redacted["bigId"]).toBe("9007199254740993");
      expect(redacted["raw"]).toBe("[Buffer: 61626364]");

      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue({
          metadata: {
            timestamp: "2026-01-01T00:00:00Z",
            tool: "sqlite_drop_table",
            target: "password=targetSecret",
            type: "ddl",
            requestId: "req-dry-1",
            sizeBytes: 100,
          },
          ddl: "CREATE TABLE t (id INT) -- api_key=sk_live_commentSecret123\n;",
        }),
      } as unknown as BackupManager;

      const adapters = new Map<string, DatabaseAdapter>([
        [
          "default",
          {
            executeReadQuery: vi.fn().mockResolvedValue({ rows: [] }),
          } as unknown as DatabaseAdapter,
        ],
      ]);

      const restoreHandler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adapters),
      );
      const dryRes = await restoreHandler({
        filename: "snap.snapshot.json.gz",
        dryRun: true,
      });
      expect(dryRes.isError).toBeUndefined();
      expect(String(dryRes.structuredContent["ddl"])).not.toContain(
        "sk_live_commentSecret123",
      );

      const diffHandler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adapters),
      );
      const diffRes = await diffHandler({ filename: "snap.snapshot.json.gz" });
      expect(diffRes.isError).toBeUndefined();
      expect(JSON.stringify(diffRes.structuredContent)).not.toContain(
        "sk_live_commentSecret123",
      );
      expect(JSON.stringify(diffRes.structuredContent)).not.toContain(
        "targetSecret",
      );
    });

    it("handles apostrophes inside SQL comments and BigInt args in redactSensitiveKeys()", () => {
      const scrubbed = redactSensitiveKeys({
        sql: "-- don't leak\nSELECT 'secret-val' FROM t",
        bigArg: 42n,
      }) as Record<string, unknown>;
      expect(scrubbed["sql"]).toBe("-- don't leak\nSELECT '***' FROM t");
      expect(scrubbed["bigArg"]).toBe("42");
    });

    it("suggests valid logLevel 'warning' (not 'warn') when sqlite_server_config set is missing value", async () => {
      const serverConfigHandler = captureToolHandler((server) =>
        registerAdminTools(server, null),
      );
      const res = await serverConfigHandler({
        action: "set",
        setting: "logLevel",
      });
      expect(res.isError).toBe(true);
      expect(res.structuredContent["code"]).toBe("INVALID_CONFIG");
      const suggestion = String(res.structuredContent["suggestion"] ?? "");
      expect(suggestion).toContain('"warning"');
      expect(suggestion).not.toMatch(/"warn"(?!ing)/);
    });

    it("wraps sqlite_audit_list_backups success and validation error outputs in <database_output> fencing", async () => {
      const fakeManager = {
        listSnapshots: vi.fn().mockResolvedValue({
          snapshots: [
            {
              filename: "snap.snapshot.json.gz",
              timestamp: "2026-01-01T00:00:00Z",
              tool: "sqlite_drop_table",
              target: "users",
              type: "ddl",
              sizeBytes: 42,
            },
          ],
          total: 1,
        }),
      } as unknown as BackupManager;

      const listHandler = captureToolHandler((server) =>
        registerListBackupsTool(server, fakeManager),
      );

      const okRes = await listHandler({ limit: 5, offset: 0 });
      expect(okRes.isError).toBeUndefined();
      expect(okRes.content[0]?.text).toContain("<database_output>");
      expect(okRes.content[0]?.text).toContain("</database_output>");
      expect(okRes.structuredContent["count"]).toBe(1);

      const errRes = await listHandler({ limit: "not-a-number" });
      expect(errRes.isError).toBe(true);
      expect(errRes.content[0]?.text).toContain("<database_output>");
      expect(errRes.content[0]?.text).toContain("</database_output>");
      expect(errRes.structuredContent["success"]).toBe(false);
    });

    it("wraps sqlite_audit_cleanup success and error outputs in <database_output> fencing", async () => {
      const okManager = {
        cleanup: vi.fn().mockResolvedValue(2),
      } as unknown as BackupManager;
      const okHandler = captureToolHandler((server) =>
        registerCleanupTool(server, okManager),
      );
      const okRes = await okHandler({});
      expect(okRes.isError).toBeUndefined();
      expect(okRes.content[0]?.text).toContain("<database_output>");
      expect(okRes.content[0]?.text).toContain("</database_output>");
      expect(okRes.structuredContent["success"]).toBe(true);
      expect(okRes.structuredContent["deletedCount"]).toBe(2);

      const failManager = {
        cleanup: vi.fn().mockRejectedValue(new Error("cleanup failed")),
      } as unknown as BackupManager;
      const failHandler = captureToolHandler((server) =>
        registerCleanupTool(server, failManager),
      );
      const failRes = await failHandler({});
      expect(failRes.isError).toBe(true);
      expect(failRes.content[0]?.text).toContain("<database_output>");
      expect(failRes.content[0]?.text).toContain("</database_output>");
      expect(failRes.structuredContent["success"]).toBe(false);
      expect(failRes.structuredContent["error"]).toContain("cleanup failed");
    });

    it("returns fenced structured errors when getSnapshot or listSnapshots rejects", async () => {
      const failGetManager = {
        getSnapshot: vi.fn().mockRejectedValue(new Error("snapshot read failed")),
      } as unknown as BackupManager;
      const getHandler = captureToolHandler((server) =>
        registerGetBackupTool(server, failGetManager),
      );
      const getRes = await getHandler({ filename: "snap.snapshot.json.gz" });
      expect(getRes.isError).toBe(true);
      expect(getRes.content[0]?.text).toContain("<database_output>");
      expect(getRes.structuredContent["success"]).toBe(false);
      expect(getRes.structuredContent["error"]).toContain("snapshot read failed");

      const failListManager = {
        listSnapshots: vi.fn().mockRejectedValue(new Error("list failed")),
      } as unknown as BackupManager;
      const listHandler = captureToolHandler((server) =>
        registerListBackupsTool(server, failListManager),
      );
      const listRes = await listHandler({ limit: 5, offset: 0 });
      expect(listRes.isError).toBe(true);
      expect(listRes.content[0]?.text).toContain("<database_output>");
      expect(listRes.structuredContent["success"]).toBe(false);
      expect(listRes.structuredContent["error"]).toContain("list failed");
    });

    it("rejects sqlite_audit_search with InsufficientScopeError prior to try/catch under non-admin scopes", async () => {
      const fakeLogger = {
        search: vi.fn().mockResolvedValue({ entries: [], totalCount: 0 }),
      } as unknown as AuditLogger;
      const searchHandler = captureToolHandler((server) =>
        registerAuditSearchTool(server, fakeLogger),
      );

      await expect(
        runWithAuthContext({ authenticated: true, scopes: ["read"] }, () =>
          searchHandler({ limit: 5 }),
        ),
      ).rejects.toThrow(InsufficientScopeError);
      expect(fakeLogger.search).not.toHaveBeenCalled();
    });

    it("accepts stringified and out-of-range limit/offset in registration schemas so validation schemas emit structured errors", async () => {
      expect(AuditListBackupsSchema.safeParse({ limit: "5", offset: "0" }).success).toBe(true);
      expect(AuditListBackupsSchema.safeParse({ limit: 999, offset: -1 }).success).toBe(true);
      expect(AuditSearchSchema.safeParse({ limit: "10", offset: "2" }).success).toBe(true);
      expect(AuditSearchSchema.safeParse({ limit: 0, offset: -5 }).success).toBe(true);

      const fakeManager = {
        listSnapshots: vi.fn().mockResolvedValue({ snapshots: [], total: 0 }),
      } as unknown as BackupManager;
      const listHandler = captureToolHandler((server) =>
        registerListBackupsTool(server, fakeManager),
      );

      const coercedList = await listHandler({ limit: "5", offset: "0" });
      expect(coercedList.isError).toBeUndefined();
      expect(fakeManager.listSnapshots).toHaveBeenCalledWith(5, 0);

      const outOfRangeList = await listHandler({ limit: 999 });
      expect(outOfRangeList.isError).toBe(true);
      expect(outOfRangeList.structuredContent["success"]).toBe(false);

      const fakeLogger = {
        search: vi.fn().mockResolvedValue({ entries: [], totalCount: 0 }),
      } as unknown as AuditLogger;
      const searchHandler = captureToolHandler((server) =>
        registerAuditSearchTool(server, fakeLogger),
      );

      const coercedSearch = await searchHandler({ limit: "10", offset: "2" });
      expect(coercedSearch.isError).toBeUndefined();
      expect(fakeLogger.search).toHaveBeenCalledWith(
        expect.objectContaining({ limit: 10, offset: 2 }),
      );

      const invalidSearch = await searchHandler({ limit: "bad-limit" });
      expect(invalidSearch.isError).toBe(true);
      expect(invalidSearch.structuredContent["success"]).toBe(false);
    });

    it("accepts missing/invalid fields in admin & audit registration schemas so handlers return structured errors", async () => {
      expect(ServerConfigSchema.safeParse({}).success).toBe(true);
      expect(ServerConfigSchema.safeParse({ action: "update" }).success).toBe(true);
      expect(ServerConfigSchema.safeParse({ action: "set", setting: "invalid" }).success).toBe(true);
      expect(AuditGetBackupSchema.safeParse({}).success).toBe(true);
      expect(AuditGetBackupSchema.safeParse({ filename: "" }).success).toBe(true);
      expect(AuditDiffBackupSchema.safeParse({}).success).toBe(true);
      expect(AuditDiffBackupSchema.safeParse({ filename: "" }).success).toBe(true);
      expect(AuditRestoreBackupSchema.safeParse({}).success).toBe(true);
      expect(AuditRestoreBackupSchema.safeParse({ filename: "x.gz", dryRun: "true" }).success).toBe(true);
      expect(AuditListBackupsSchema.safeParse({ limit: null, offset: null }).success).toBe(true);
      expect(
        AuditSearchSchema.safeParse({
          category: "invalid",
          success: "true",
          limit: null,
          offset: null,
        }).success,
      ).toBe(true);

      const configHandler = captureToolHandler((server) =>
        registerAdminTools(server),
      );
      const badConfig = await configHandler({});
      expect(badConfig.isError).toBe(true);
      expect(badConfig.structuredContent["success"]).toBe(false);
      expect(badConfig.structuredContent["code"]).toBe("VALIDATION_ERROR");

      const fakeManager = {
        getSnapshot: vi.fn().mockResolvedValue(null),
        listSnapshots: vi.fn().mockResolvedValue({ snapshots: [], total: 0 }),
      } as unknown as BackupManager;
      const adaptersMap = new Map<string, DatabaseAdapter>();

      const getHandler = captureToolHandler((server) =>
        registerGetBackupTool(server, fakeManager),
      );
      const badGet = await getHandler({});
      expect(badGet.isError).toBe(true);
      expect(badGet.structuredContent["success"]).toBe(false);
      expect(badGet.structuredContent["code"]).toBe("VALIDATION_ERROR");

      const diffHandler = captureToolHandler((server) =>
        registerDiffBackupTool(server, fakeManager, adaptersMap),
      );
      const badDiff = await diffHandler({ filename: "" });
      expect(badDiff.isError).toBe(true);
      expect(badDiff.structuredContent["success"]).toBe(false);
      expect(badDiff.structuredContent["code"]).toBe("VALIDATION_ERROR");

      const restoreHandler = captureToolHandler((server) =>
        registerRestoreBackupTool(server, fakeManager, adaptersMap),
      );
      const badRestore = await restoreHandler({ filename: "x.gz", dryRun: "true" });
      expect(badRestore.isError).toBe(true);
      expect(badRestore.structuredContent["success"]).toBe(false);
      expect(badRestore.structuredContent["code"]).toBe("VALIDATION_ERROR");

      const listHandler = captureToolHandler((server) =>
        registerListBackupsTool(server, fakeManager),
      );
      const nullList = await listHandler({ limit: null });
      expect(nullList.isError).toBe(true);
      expect(nullList.structuredContent["success"]).toBe(false);
      expect(nullList.structuredContent["code"]).toBe("VALIDATION_ERROR");

      const fakeLogger = {
        search: vi.fn().mockResolvedValue({ entries: [], totalCount: 0 }),
      } as unknown as AuditLogger;
      const searchHandler = captureToolHandler((server) =>
        registerAuditSearchTool(server, fakeLogger),
      );
      const badSearch = await searchHandler({ category: "invalid" });
      expect(badSearch.isError).toBe(true);
      expect(badSearch.structuredContent["success"]).toBe(false);
      expect(badSearch.structuredContent["code"]).toBe("VALIDATION_ERROR");
      expect(fakeLogger.search).not.toHaveBeenCalled();

      const strSuccessSearch = await searchHandler({ success: "true" });
      expect(strSuccessSearch.isError).toBe(true);
      expect(strSuccessSearch.structuredContent["code"]).toBe("VALIDATION_ERROR");

      await searchHandler({ success: true });
      expect(fakeLogger.search).toHaveBeenLastCalledWith(
        expect.objectContaining({ success: true }),
      );
      await searchHandler({ success: false });
      expect(fakeLogger.search).toHaveBeenLastCalledWith(
        expect.objectContaining({ success: false }),
      );
      const invalidSuccessSearch = await searchHandler({ success: "maybe" });
      expect(invalidSuccessSearch.isError).toBe(true);
      expect(invalidSuccessSearch.structuredContent["code"]).toBe("VALIDATION_ERROR");

      expect(() =>
        AuditRestoreBackupValidationSchema.parse({
          filename: "snap.gz",
          dryRun: false,
          dry_run: true,
        }),
      ).toThrow(/Conflicting values/);
      expect(
        AuditRestoreBackupValidationSchema.parse({
          filename: "snap.gz",
          dry_run: true,
        }),
      ).toEqual({ filename: "snap.gz", dryRun: true });
      expect(
        AuditRestoreBackupValidationSchema.parse({
          filename: "snap.gz",
          dryRun: false,
          dry_run: false,
        }),
      ).toEqual({ filename: "snap.gz", dryRun: false });

      expect(() =>
        validateDdl('CREATE TABLE t AS SELECT "writefile"(\'x\',\'y\');'),
      ).toThrow();
      expect(() =>
        validateDdl('CREATE VIEW v AS SELECT "writefile"(\'a\',\'b\');'),
      ).toThrow();
      expect(() =>
        validateDdl(
          'CREATE TRIGGER tr AFTER UPDATE OF "BEGIN" ON other_db.tbl BEGIN SELECT 1; END',
        ),
      ).toThrow();
      expect(() =>
        validateDdl("CREATE TABLE 'other'.tbl (id INT);"),
      ).toThrow(/target a specific database/);
      expect(() =>
        validateDdl("CREATE TRIGGER tr AFTER INSERT ON 'other'.tbl BEGIN SELECT 1; END"),
      ).toThrow(/target a specific database/);
    });

    it("enforces cycle and node-budget caps in redactPayloadStrings and redactRecord", () => {
      const cyclic: Record<string, unknown> = {
        secret: "hide-me",
        items: [] as unknown[],
      };
      cyclic["self"] = cyclic;
      (cyclic["items"] as unknown[]).push(cyclic);

      const cyclicOut = redactPayloadStrings(cyclic) as Record<string, unknown>;
      expect(cyclicOut["secret"]).toBe("[REDACTED]");
      expect(cyclicOut["self"]).toBe("[Circular]");
      expect(cyclicOut["items"]).toEqual(["[Circular]"]);

      const wideObj = { a: "1", b: "2", c: "3", d: "4" };
      const tightBudget = { remaining: 3 };
      const truncatedPayload = redactPayloadStrings(
        wideObj,
        0,
        undefined,
        new WeakSet(),
        tightBudget,
      ) as Record<string, unknown>;
      expect(truncatedPayload["__truncated__"]).toBe("[REDACTED_BUDGET]");
      expect(Object.keys(truncatedPayload)).not.toContain("d");

      const sensitiveWide = { token: "a", secret: "b", password: "c", apiKey: "d" };
      const recordBudget = { remaining: 2 };
      const truncatedRecord = redactRecord(
        sensitiveWide,
        0,
        15,
        new WeakSet(),
        recordBudget,
      );
      expect(truncatedRecord["token"]).toBe("[REDACTED]");
      expect(truncatedRecord["secret"]).toBe("[REDACTED]");
      expect(truncatedRecord["__truncated__"]).toBe("[REDACTED_BUDGET]");
      expect(Object.keys(truncatedRecord)).not.toContain("apiKey");

      const deepBigint = { level1: { count: 42n } };
      const deepOut = redactObject(deepBigint, 0, 1) as Record<
        string,
        Record<string, unknown>
      >;
      expect(deepOut["level1"]?.["count"]).toBe("42");

      const hugeArray = ["a", "b", "c", "d"];
      const arrBudget = { remaining: 2 };
      const arrOut = redactSensitiveKeys(
        hugeArray,
        0,
        new WeakSet(),
        arrBudget,
      ) as unknown[];
      expect(arrOut).toEqual(["a", "[REDACTED_BUDGET]"]);
    });
  });
});
