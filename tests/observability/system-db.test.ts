import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { SystemDb } from "../../../src/observability/system-db.ts";
import { InternalError } from "../../../src/utils/errors/classes.ts";


const { mockPragma, mockExec, mockClose } = vi.hoisted(() => ({
  mockPragma: vi.fn(),
  mockExec: vi.fn(),
  mockClose: vi.fn(),
}));

vi.mock("better-sqlite3", () => {
  return {
    default: class MockDb {
      pragma = mockPragma;
      exec = mockExec;
      close = mockClose;
    },
  };
});

vi.mock("better-sqlite3-multiple-ciphers", () => {
  return {
    default: class MockEncryptedDb {
      pragma = mockPragma;
      exec = mockExec;
      close = mockClose;
    },
  };
});

vi.mock("fs", () => ({
  default: { mkdirSync: vi.fn() },
  mkdirSync: vi.fn(),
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
      ]);
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("idx_audit_logs_request_id"),
      );
      expect(db.exec).toHaveBeenCalledWith(
        expect.stringContaining("idx_metrics_snapshots_tool"),
      );
    });

    it("should initialize with file path and create directories", async () => {
      systemDb = new SystemDb({ dbPath: "path/to/db.sqlite" });
      await expect(systemDb.init()).resolves.not.toThrow();
    });

    it("should apply escaped SQLCipher key pragma before schema pragmas when DB_ENCRYPTION_KEY is set", async () => {
      process.env["DB_ENCRYPTION_KEY"] = 'test"key';
      systemDb = new SystemDb({ dbPath: "path/to/encrypted.sqlite" });
      await expect(systemDb.init()).resolves.not.toThrow();
      expect(mockPragma.mock.calls.map(([sql]) => sql)).toEqual([
        'key = "test""key"',
        "trusted_schema = OFF",
        "busy_timeout = 5000",
        "journal_mode = WAL",
        "synchronous = NORMAL",
      ]);
    });

    it("closes and nulls db handle if schema initialization throws", async () => {
      mockExec.mockImplementationOnce(() => {
        throw new Error("schema boom");
      });

      await expect(systemDb.init()).rejects.toThrow("schema boom");
      expect(mockClose).toHaveBeenCalledTimes(1);
      expect(() => systemDb.getDb()).toThrow(InternalError);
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
