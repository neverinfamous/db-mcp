import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SystemDb } from "../../../src/observability/system-db.ts";
import { InternalError } from "../../../src/utils/errors/classes.ts";
import { redactString } from "../../../src/utils/redaction.ts";


const { mockPragma, mockExec, mockClose, mockImmediate, mockTransaction } =
  vi.hoisted(() => {
    const immediate = vi.fn();
    const transaction = vi.fn((fn: () => void) => {
      immediate.mockImplementation(fn);
      return { immediate };
    });
    return {
      mockPragma: vi.fn(),
      mockExec: vi.fn(),
      mockClose: vi.fn(),
      mockImmediate: immediate,
      mockTransaction: transaction,
    };
  });

vi.mock("better-sqlite3", () => {
  return {
    default: class MockDb {
      pragma = mockPragma;
      exec = mockExec;
      close = mockClose;
      transaction = mockTransaction;
    },
  };
});

vi.mock("better-sqlite3-multiple-ciphers", () => {
  return {
    default: class MockEncryptedDb {
      pragma = mockPragma;
      exec = mockExec;
      close = mockClose;
      transaction = mockTransaction;
    },
  };
});

vi.mock("node:fs/promises", () => ({
  mkdir: vi.fn().mockResolvedValue(undefined),
}));

describe("SystemDb", () => {
  let systemDb: SystemDb;
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = { ...originalEnv };
    systemDb = new SystemDb({ dbPath: ":memory:" });
  });

  afterEach(() => {
    process.env = originalEnv;
    vi.clearAllMocks();
  });

  describe("init", () => {
    it("should initialize with in-memory db and apply safety pragmas before WAL", async () => {
      await expect(systemDb.init()).resolves.not.toThrow();
      const db = systemDb.getDb();
      expect(db).toBeDefined();
      expect(mockPragma.mock.calls.map(([sql]) => sql)).toEqual([
        "trusted_schema = OFF",
        "busy_timeout = 5000",
        "journal_mode = WAL",
        "synchronous = NORMAL",
        "foreign_keys = ON",
        "user_version",
        "user_version",
        "table_info(metrics_snapshots)",
        "user_version = 4",
        "optimize",
      ]);
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("idx_audit_logs_request_id"),
      );
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("idx_audit_logs_tool_ts"),
      );
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("idx_metrics_snapshots_tool"),
      );
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("inputTokens INTEGER"),
      );
    });

    it("should reject blank dbPath fail-closed", async () => {
      const blankDb = new SystemDb({ dbPath: "   " });
      await expect(blankDb.init()).rejects.toThrow(/dbPath cannot be empty/i);
    });

    it("skips DDL and column migration on warm opens when user_version is already >= 4", async () => {
      mockPragma.mockImplementation((sql: string) => {
        if (sql === "user_version") {
          return 4;
        }
        return undefined;
      });
      await expect(systemDb.init()).resolves.not.toThrow();
      expect(mockExec).not.toHaveBeenCalled();
      expect(mockTransaction).not.toHaveBeenCalled();
      expect(mockPragma.mock.calls.map(([sql]) => sql)).toEqual([
        "trusted_schema = OFF",
        "busy_timeout = 5000",
        "journal_mode = WAL",
        "synchronous = NORMAL",
        "foreign_keys = ON",
        "user_version",
      ]);
    });

    it("upgrades v3 metrics_snapshots tables by adding total_duration_ms and recreating covering index", async () => {
      const execCalls: string[] = [];
      mockExec.mockImplementation((sql: string) => {
        execCalls.push(sql);
      });
      mockPragma.mockImplementation((sql: string) => {
        if (sql === "user_version") {
          return 3;
        }
        if (sql === "table_info(metrics_snapshots)") {
          return [
            { name: "id" },
            { name: "tool" },
            { name: "tokens" },
            { name: "inputTokens" },
            { name: "outputTokens" },
          ];
        }
        return undefined;
      });

      await expect(systemDb.init()).resolves.not.toThrow();
      const addDurationIdx = execCalls.indexOf(
        "ALTER TABLE metrics_snapshots ADD COLUMN total_duration_ms REAL NOT NULL DEFAULT 0",
      );
      const coveringIdxPos = execCalls.findIndex(
        (sql) =>
          sql.includes("DROP INDEX IF EXISTS idx_metrics_snapshots_tool_cov") &&
          sql.includes("total_duration_ms"),
      );
      expect(addDurationIdx).toBeGreaterThan(-1);
      expect(coveringIdxPos).toBeGreaterThan(addDurationIdx);
      expect(mockPragma).toHaveBeenCalledWith("user_version = 4");
    });

    it("migrates legacy metrics_snapshots tables missing inputTokens/outputTokens inside an immediate transaction before creating covering index", async () => {
      const execCalls: string[] = [];
      mockExec.mockImplementation((sql: string) => {
        execCalls.push(sql);
      });
      mockPragma.mockImplementation((sql: string) => {
        if (sql === "table_info(metrics_snapshots)") {
          return [{ name: "id" }, { name: "tool" }, { name: "tokens" }];
        }
        return undefined;
      });
      await expect(systemDb.init()).resolves.not.toThrow();
      expect(mockTransaction).toHaveBeenCalledTimes(1);
      expect(mockImmediate).toHaveBeenCalledTimes(1);

      const addInputIdx = execCalls.indexOf(
        "ALTER TABLE metrics_snapshots ADD COLUMN inputTokens INTEGER",
      );
      const addOutputIdx = execCalls.indexOf(
        "ALTER TABLE metrics_snapshots ADD COLUMN outputTokens INTEGER",
      );
      const addDurationIdx = execCalls.indexOf(
        "ALTER TABLE metrics_snapshots ADD COLUMN total_duration_ms REAL NOT NULL DEFAULT 0",
      );
      const coveringIdxPos = execCalls.findIndex((sql) =>
        sql.includes("idx_metrics_snapshots_tool_cov"),
      );

      expect(addInputIdx).toBeGreaterThan(-1);
      expect(addOutputIdx).toBeGreaterThan(-1);
      expect(addDurationIdx).toBeGreaterThan(-1);
      expect(coveringIdxPos).toBeGreaterThan(addInputIdx);
      expect(coveringIdxPos).toBeGreaterThan(addOutputIdx);
      expect(coveringIdxPos).toBeGreaterThan(addDurationIdx);
    });

    it("checks table_info inside the immediate transaction to prevent cold-start races", async () => {
      const events: string[] = [];
      mockTransaction.mockImplementationOnce((fn: () => void) => {
        events.push("transaction");
        mockImmediate.mockImplementationOnce(() => {
          events.push("immediate:start");
          fn();
          events.push("immediate:end");
        });
        return { immediate: mockImmediate };
      });
      mockPragma.mockImplementation((sql: string) => {
        if (sql === "table_info(metrics_snapshots)") {
          events.push("pragma:table_info");
          return [
            { name: "id" },
            { name: "tool" },
            { name: "inputTokens" },
            { name: "outputTokens" },
          ];
        }
        return undefined;
      });

      await systemDb.init();
      expect(events).toEqual([
        "transaction",
        "immediate:start",
        "pragma:table_info",
        "immediate:end",
      ]);
    });

    it("should initialize with file path and create directories", async () => {
      systemDb = new SystemDb({ dbPath: "path/to/db.sqlite" });
      await expect(systemDb.init()).resolves.not.toThrow();
    });

    it("should apply escaped SQLCipher key pragma before schema pragmas when DB_ENCRYPTION_KEY is set", async () => {
      process.env["DB_ENCRYPTION_KEY"] = "test'\"key";
      systemDb = new SystemDb({ dbPath: "path/to/encrypted.sqlite" });
      await expect(systemDb.init()).resolves.not.toThrow();
      expect(mockPragma.mock.calls.map(([sql]) => sql)).toEqual([
        "key = 'test''\"key'",
        "trusted_schema = OFF",
        "busy_timeout = 5000",
        "journal_mode = WAL",
        "synchronous = NORMAL",
        "foreign_keys = ON",
        "user_version",
        "user_version",
        "table_info(metrics_snapshots)",
        "user_version = 4",
        "optimize",
      ]);
    });

    it("closes and nulls db handle if schema initialization throws and redacts secrets in error", async () => {
      mockExec.mockImplementationOnce(() => {
        throw new Error('schema boom token="superSecret99"');
      });

      await expect(systemDb.init()).rejects.toThrow("schema boom [REDACTED]");
      expect(mockClose).toHaveBeenCalledTimes(1);
      expect(() => systemDb.getDb()).toThrow(InternalError);
    });

    it("redacts DB_ENCRYPTION_KEY and PRAGMA key strings without redacting benign JSON key fields", async () => {
      process.env["DB_ENCRYPTION_KEY"] = "superSecretDbKey42";
      systemDb = new SystemDb({ dbPath: "path/to/encrypted-err.sqlite" });
      mockPragma.mockImplementationOnce(() => {
        throw new Error('PRAGMA key = "superSecretDbKey42" failed');
      });

      await expect(systemDb.init()).rejects.toSatisfy((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return !msg.includes("superSecretDbKey42") && msg.includes("[REDACTED]");
      });

      expect(redactString('DB_ENCRYPTION_KEY="myKey99"')).toBe("[REDACTED]");
      expect(redactString('encryption_key=myKey99')).toBe("[REDACTED]");
      expect(redactString('{"key": "hello"}')).toBe('{"key": "hello"}');
    });

    it("should apply PRAGMA hexkey before schema pragmas when DB_ENCRYPTION_KEY uses x'<64-hex>' format", async () => {
      const rawHex = "0123456789abcdef".repeat(4);
      process.env["DB_ENCRYPTION_KEY"] = `x'${rawHex}'`;
      systemDb = new SystemDb({ dbPath: "path/to/encrypted-hex.sqlite" });
      await expect(systemDb.init()).resolves.not.toThrow();
      expect(mockPragma.mock.calls.map(([sql]) => sql)).toEqual([
        `hexkey = '${rawHex}'`,
        "trusted_schema = OFF",
        "busy_timeout = 5000",
        "journal_mode = WAL",
        "synchronous = NORMAL",
        "foreign_keys = ON",
        "user_version",
        "user_version",
        "table_info(metrics_snapshots)",
        "user_version = 4",
        "optimize",
      ]);
    });

    it("redacts both x'...' literal and bare 64-hex payload when PRAGMA hexkey fails", async () => {
      const rawHex = "fedcba9876543210".repeat(4);
      process.env["DB_ENCRYPTION_KEY"] = `X'${rawHex}'`;
      systemDb = new SystemDb({ dbPath: "path/to/encrypted-hex-err.sqlite" });
      mockPragma.mockImplementationOnce(() => {
        throw new Error(`hexkey failure for ${rawHex} and X'${rawHex}'`);
      });

      await expect(systemDb.init()).rejects.toSatisfy((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        return !msg.includes(rawHex) && msg.includes("[REDACTED]");
      });
    });
  });

  describe("getDb", () => {
    it("should throw InternalError if not initialized", () => {
      expect(() => systemDb.getDb()).toThrow(InternalError);
    });

    it("should return db instance if initialized", async () => {
      await systemDb.init();
      expect(systemDb.getDb()).toBeDefined();
    });
  });

  describe("close", () => {
    it("should close the database", async () => {
      await systemDb.init();
      const db = systemDb.getDb();
      systemDb.close();
      expect(db.close).toHaveBeenCalled();
      expect(() => systemDb.getDb()).toThrow(InternalError);
    });

    it("should safely handle close when not initialized", () => {
      expect(() => systemDb.close()).not.toThrow();
    });
  });
});
