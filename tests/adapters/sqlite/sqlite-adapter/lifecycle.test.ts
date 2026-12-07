/**
 * WASM SQLite Lifecycle Tests
 *
 * Tests for the connect/disconnect lifecycle of the WASM (sql.js) adapter,
 * including file path handling, option application, and error wrapping.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  connectSqliteDatabase,
  disconnectSqliteDatabase,
} from "../../../../src/adapters/sqlite/sqlite-adapter/lifecycle.js";
import type { SqliteConfig } from "../../../../src/adapters/sqlite/types.js";
import fs from "node:fs";

// =============================================================================
// Helpers
// =============================================================================

function createMockAdapter() {
  return {
    executeReadQuery: vi.fn(),
    executeWriteQuery: vi.fn(),
    executeQuery: vi.fn(),
    listTables: vi.fn().mockResolvedValue([]),
    describeTable: vi.fn(),
    getSchema: vi.fn(),
    isNativeBackend: vi.fn().mockReturnValue(false),
    getConfiguredPath: vi.fn().mockReturnValue(":memory:"),
  };
}

// =============================================================================
// connectSqliteDatabase
// =============================================================================

describe("connectSqliteDatabase", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should connect to an in-memory database", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = {
      type: "sqlite",
      filePath: ":memory:",
    };

    const result = await connectSqliteDatabase(adapter as never, config);

    expect(result.db).toBeDefined();
    expect(result.sqlJsInstance).toBeDefined();
    expect(result.schemaManager).toBeDefined();
  });

  it("should use connectionString when filePath is not provided", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = {
      type: "sqlite",
      connectionString: ":memory:",
    };

    const result = await connectSqliteDatabase(adapter as never, config);
    expect(result.db).toBeDefined();
  });

  it("should default to :memory: when no path is provided", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = {
      type: "sqlite",
    };

    const result = await connectSqliteDatabase(adapter as never, config);
    expect(result.db).toBeDefined();
  });

  it("should reject non-sqlite config type", async () => {
    const adapter = createMockAdapter();
    const config = {
      type: "postgres",
      connectionString: "postgres://localhost",
    };

    await expect(
      connectSqliteDatabase(adapter as never, config as never),
    ).rejects.toThrow("Invalid database type");
  });

  it("should apply options when provided", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = {
      type: "sqlite",
      filePath: ":memory:",
      options: {
        foreignKeys: true,
        busyTimeout: 5000,
      },
    };

    const result = await connectSqliteDatabase(adapter as never, config);
    expect(result.db).toBeDefined();
  });

  it("should load database from existing file", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: "existing.db" };

    const existSpy = vi.spyOn(fs, "existsSync").mockReturnValue(true);
    const readSpy = vi
      .spyOn(fs.promises, "readFile")
      .mockResolvedValue(new Uint8Array([1, 2, 3]));
    try {
      const result = await connectSqliteDatabase(adapter as never, config);
      expect(result.db).toBeDefined();
    } finally {
      existSpy.mockRestore();
      readSpy.mockRestore();
    }
  });

  it("should create new database if file doesn't exist", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: "new.db" };

    const existSpy = vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const readSpy = vi
      .spyOn(fs.promises, "readFile")
      .mockImplementation(() => undefined as any);
    try {
      const result = await connectSqliteDatabase(adapter as never, config);
      expect(result.db).toBeDefined();
    } finally {
      existSpy.mockRestore();
      readSpy.mockRestore();
    }
  });

  it("should propagate readFile errors other than ENOENT during connect", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: "error.db" };

    const readSpy = vi
      .spyOn(fs.promises, "readFile")
      .mockRejectedValue(
        Object.assign(new Error("EACCES: permission denied"), {
          code: "EACCES",
        }),
      );
    try {
      await expect(
        connectSqliteDatabase(adapter as never, config),
      ).rejects.toThrow("SQLite connection failed: EACCES: permission denied");
    } finally {
      readSpy.mockRestore();
    }
  });

  it("should catch and wrap initial connection errors", async () => {
    const adapter = createMockAdapter();
    const config = {
      type: "sqlite",
      get filePath(): string {
        throw new Error("Simulated connection error");
      },
    } as unknown as SqliteConfig;

    await expect(
      connectSqliteDatabase(adapter as never, config),
    ).rejects.toThrow("SQLite connection failed: Simulated connection error");
  });
});

// =============================================================================
// disconnectSqliteDatabase
// =============================================================================

describe("disconnectSqliteDatabase", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("should close in-memory database without saving", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: ":memory:" };
    const writeSpy = vi.spyOn(fs.promises, "writeFile");
    const { db } = await connectSqliteDatabase(adapter as never, config);

    await expect(disconnectSqliteDatabase(db, config)).resolves.toBeUndefined();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("should close database when config has no filePath", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite" };
    const writeSpy = vi.spyOn(fs.promises, "writeFile");
    const { db } = await connectSqliteDatabase(adapter as never, config);

    await expect(disconnectSqliteDatabase(db, config)).resolves.toBeUndefined();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("should close database when config is null", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite" };
    const writeSpy = vi.spyOn(fs.promises, "writeFile");
    const { db } = await connectSqliteDatabase(adapter as never, config);

    await expect(disconnectSqliteDatabase(db, null)).resolves.toBeUndefined();
    expect(writeSpy).not.toHaveBeenCalled();
  });

  it("should save database to file atomically via temp write and rename if path is not :memory:", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: "test.db" };

    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    vi.spyOn(fs.promises, "readFile").mockImplementation(() => undefined as any);
    const writeSpy = vi
      .spyOn(fs.promises, "writeFile")
      .mockResolvedValue(undefined);
    const renameSpy = vi
      .spyOn(fs.promises, "rename")
      .mockResolvedValue(undefined);

    const { db } = await connectSqliteDatabase(adapter as never, config);
    // Overwrite the export method for testing
    db.export = vi.fn().mockReturnValue(new Uint8Array([1, 2, 3]));

    await disconnectSqliteDatabase(db, config);

    expect(writeSpy).toHaveBeenCalledWith(
      expect.stringContaining("test.db.tmp-"),
      expect.any(Buffer),
      expect.objectContaining({ flag: "wx", mode: 0o600 }),
    );
    expect(renameSpy).toHaveBeenCalledWith(
      expect.stringContaining("test.db.tmp-"),
      "test.db",
    );
  });

  it("should handle error when saving database to file and clean up temp file", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = { type: "sqlite", filePath: "test.db" };

    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const writeSpy = vi
      .spyOn(fs.promises, "writeFile")
      .mockRejectedValue(new Error("Save failed"));
    const unlinkSpy = vi
      .spyOn(fs.promises, "unlink")
      .mockResolvedValue(undefined);

    const { db } = await connectSqliteDatabase(adapter as never, config);
    await expect(disconnectSqliteDatabase(db, config)).resolves.toBeUndefined();
    expect(writeSpy).toHaveBeenCalledOnce();
    expect(unlinkSpy).toHaveBeenCalledWith(
      expect.stringContaining("test.db.tmp-"),
    );
  });

  it("enforces PRAGMA trusted_schema = OFF on newly connected WASM databases", async () => {
    const adapter = createMockAdapter();
    const { db } = await connectSqliteDatabase(adapter as never, {
      type: "sqlite",
      filePath: ":memory:",
    });

    const pragmaResult = db.exec("PRAGMA trusted_schema");
    expect(pragmaResult[0]?.values[0]?.[0]).toBe(0);
    await disconnectSqliteDatabase(db, null);
  });

  it("saves WASM database opened via connectionString on disconnect (M6)", async () => {
    const adapter = createMockAdapter();
    const config: SqliteConfig = {
      type: "sqlite",
      connectionString: "conn-save.db",
    };

    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    const writeSpy = vi
      .spyOn(fs.promises, "writeFile")
      .mockResolvedValue(undefined);
    const renameSpy = vi
      .spyOn(fs.promises, "rename")
      .mockResolvedValue(undefined);

    const { db } = await connectSqliteDatabase(adapter as never, config);
    db.export = vi.fn().mockReturnValue(new Uint8Array([1, 2, 3]));

    await disconnectSqliteDatabase(db, config);
    expect(writeSpy).toHaveBeenCalledWith(
      expect.stringContaining("conn-save.db.tmp-"),
      expect.any(Buffer),
      expect.objectContaining({ flag: "wx", mode: 0o600 }),
    );
    expect(renameSpy).toHaveBeenCalledWith(
      expect.stringContaining("conn-save.db.tmp-"),
      "conn-save.db",
    );
  });
});
