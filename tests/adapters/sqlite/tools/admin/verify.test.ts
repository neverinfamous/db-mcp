/**
 * Admin Verify Tool Tests
 *
 * Tests createVerifyBackupTool and createIndexStatsTool
 * using a mock adapter.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";

// Mock fs.existsSync for file existence checks
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return {
    ...actual,
    default: {
      ...actual,
      existsSync: vi.fn(),
      statSync: vi.fn(),
    },
  };
});

import {
  createVerifyBackupTool,
  createIndexStatsTool,
} from "../../../../../src/adapters/sqlite/tools/admin/verify.js";
import {
  RestoreCodeModeValidationSchema,
  RestoreValidationSchema,
  VerifyBackupCodeModeValidationSchema,
  VerifyBackupValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";

const ctx = { timestamp: new Date(), requestId: "test" };

function createMockAdapter(isNative = true) {
  const executeReadQuery = vi.fn();
  return {
    executeReadQuery,
    executeWriteQuery: vi.fn(),
    executeQuery: executeReadQuery,
    rawQuery: vi.fn(),
    isNativeBackend: vi.fn().mockReturnValue(isNative),
    getConfiguredPath: vi.fn().mockReturnValue("/tmp/test.db"),
    getAllowedIoRoots: vi.fn().mockReturnValue(undefined),
  } as any;
}

// =============================================================================
// sqlite_verify_backup
// =============================================================================

describe("createVerifyBackupTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return metadata", () => {
    const tool = createVerifyBackupTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_verify_backup");
    expect(tool.group).toBe("admin");
  });

  it("should reject in WASM mode", async () => {
    const adapter = createMockAdapter(false);
    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.wasmLimitation).toBe(true);
  });

  it("should reject empty backupPath", async () => {
    const adapter = createMockAdapter();
    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler({ backupPath: "  " }, ctx)) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("VALIDATION_ERROR");
  });

  it("should reject when file not found", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(false);
    const adapter = createMockAdapter();
    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/missing.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("FILE_NOT_FOUND");
  });

  it("should verify valid backup", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.rawQuery.mockResolvedValue({ rows: [] }); // ATTACH/DETACH
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("page_count"))
        return Promise.resolve({ rows: [{ page_count: 100 }] });
      if (sql.includes("page_size"))
        return Promise.resolve({ rows: [{ page_size: 4096 }] });
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      return Promise.resolve({ rows: [] });
    });

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.valid).toBe(true);
    expect(result.integrity).toBe("ok");
    expect(result.pageCount).toBe(100);
  });

  it("should detect invalid backup", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.rawQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("page_count"))
        return Promise.resolve({ rows: [{ page_count: 50 }] });
      if (sql.includes("page_size"))
        return Promise.resolve({ rows: [{ page_size: 4096 }] });
      if (sql.includes("integrity_check")) {
        return Promise.resolve({
          rows: [
            { integrity_check: "*** in table test: row 1 wrong" },
            { integrity_check: "*** in table test: row 2 wrong" },
          ],
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.integrity).toBe("errors_found");
    expect(result.messages).toHaveLength(2);
  });

  it("should detect foreign key violations in backup (M11)", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.rawQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("page_count"))
        return Promise.resolve({ rows: [{ page_count: 10 }] });
      if (sql.includes("page_size"))
        return Promise.resolve({ rows: [{ page_size: 4096 }] });
      if (sql.includes("integrity_check"))
        return Promise.resolve({ rows: [{ integrity_check: "ok" }] });
      if (sql.includes("foreign_key_check"))
        return Promise.resolve({
          rows: [{ table: "orders", rowid: 7, parent: "users", fkid: 0 }],
        });
      return Promise.resolve({ rows: [] });
    });

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/fk_bad.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.valid).toBe(false);
    expect(result.integrity).toBe("errors_found");
    expect(result.messages?.[0]).toContain("Foreign key violation in table 'orders'");
  });

  it("should handle ATTACH failure", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.rawQuery.mockRejectedValueOnce(new Error("ATTACH failed: locked"));

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("ATTACH_FAILED");
  });

  it("should reject when a transaction is active", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.getDatabase = vi.fn().mockReturnValue({ inTransaction: true });

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("TRANSACTION_CONFLICT");
    expect(adapter.rawQuery).not.toHaveBeenCalled();
  });

  it("should flag 0-byte empty backup file as invalid without attaching", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const statSpy = vi.spyOn(fs, "statSync").mockReturnValue({
      isDirectory: () => false,
      isFile: () => true,
      size: 0,
    } as any);
    try {
      const adapter = createMockAdapter();
      const tool = createVerifyBackupTool(adapter);
      const result = (await tool.handler(
        { sourcePath: "/tmp/empty.db" },
        ctx,
      )) as any;
      expect(result.success).toBe(true);
      expect(result.valid).toBe(false);
      expect(result.integrity).toBe("errors_found");
      expect(result.pageCount).toBe(0);
      expect(result.messages?.[0]).toContain("empty (0 bytes)");
      expect(adapter.rawQuery).not.toHaveBeenCalled();
    } finally {
      statSpy.mockRestore();
    }
  });

  it("should coerce quoted booleans, snake_case aliases, and Code Mode positional permutations for restore and verifyBackup", () => {
    expect(
      RestoreCodeModeValidationSchema.parse({
        source_path: "/tmp/backup.db",
        allow_triggers: '"true"',
      }),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse({
        backup_path: "/tmp/backup.db",
        allowTriggers: "'0'",
      }),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: false,
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse({
        backup_path: '"/tmp/backup.db"',
        source_path: null,
      }),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });

    // Direct MCP validation rejects snake_case, containers, and coerced booleans
    expect(
      RestoreValidationSchema.safeParse({
        source_path: "/tmp/backup.db",
      }).success,
    ).toBe(false);
    expect(
      RestoreValidationSchema.safeParse({
        sourcePath: "/tmp/backup.db",
        allowTriggers: '"true"',
      }).success,
    ).toBe(false);
    expect(
      VerifyBackupValidationSchema.safeParse({
        backup_path: "/tmp/backup.db",
      }).success,
    ).toBe(false);

    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams("restore", ['"true"', "/tmp/backup.db"], "admin"),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams("restore", ["/tmp/backup.db", '"true"'], "admin"),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams(
          "restore",
          [{ allowTriggers: true }, "/tmp/backup.db"],
          "admin",
        ),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(
        normalizeParams("verifyBackup", [{}, "/tmp/backup.db"], "admin"),
      ),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(
        normalizeParams("verifyBackup", ["", "/tmp/backup.db"], "admin"),
      ),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(
        normalizeParams(
          "verifyBackup",
          [{ backupPath: "/tmp/backup.db" }, undefined],
          "admin",
        ),
      ),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(
        normalizeParams(
          "verifyBackup",
          [new Map([["backup_path", "/tmp/backup.db"]])],
          "admin",
        ),
      ),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(
        normalizeParams("verifyBackup", [new Set(["/tmp/backup.db"])], "admin"),
      ),
    ).toEqual({
      backupPath: "/tmp/backup.db",
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams(
          "restore",
          [new Map<string, unknown>([["source_path", "/tmp/backup.db"], ["allow_triggers", "yes"]])],
          "admin",
        ),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams("restore", [new Set(["/tmp/backup.db"])], "admin"),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: false,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams("restore", [["/tmp/backup.db", "on"]], "admin"),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams(
          "restore",
          ["/tmp/backup.db", undefined, true],
          "admin",
        ),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: true,
    });
    expect(
      RestoreCodeModeValidationSchema.parse(
        normalizeParams(
          "restore",
          [{ sourcePath: "/tmp/backup.db" }, undefined],
          "admin",
        ),
      ),
    ).toEqual({
      sourcePath: "/tmp/backup.db",
      allowTriggers: false,
    });
  });

  it("should fall back to quick_check when integrity_check fails on contentless FTS4 table", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 49152,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    adapter.rawQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("page_count"))
        return Promise.resolve({ rows: [{ page_count: 12 }] });
      if (sql.includes("page_size"))
        return Promise.resolve({ rows: [{ page_size: 4096 }] });
      if (sql.includes("integrity_check")) {
        return Promise.reject(
          new Error(
            "unable to validate the inverted index for FTS4 table backup_verify.fts4_cl: SQL logic error",
          ),
        );
      }
      if (sql.includes("quick_check")) {
        return Promise.resolve({ rows: [{ quick_check: "ok" }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/fts4_backup.db" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.valid).toBe(true);
    expect(result.integrity).toBe("ok");
  });

  it("should reject sqlite_verify_backup when a transaction is active (D-H2)", async () => {
    vi.mocked(fs.existsSync).mockReturnValue(true);
    vi.mocked(fs.statSync).mockReturnValue({
      size: 4096,
      isDirectory: () => false,
      isFile: () => true,
    } as fs.Stats);
    const adapter = createMockAdapter();
    (adapter as Record<string, unknown>)["getDatabase"] = () => ({
      inTransaction: true,
    });
    const tool = createVerifyBackupTool(adapter);
    const result = (await tool.handler(
      { backupPath: "/tmp/tx_active.db" },
      ctx,
    )) as { success: boolean; code?: string };

    expect(result.success).toBe(false);
    expect(result.code).toBe("TRANSACTION_CONFLICT");
    expect(adapter.rawQuery).not.toHaveBeenCalled();
  });
});

// =============================================================================
// sqlite_index_stats
// =============================================================================

describe("createIndexStatsTool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("should return metadata", () => {
    const tool = createIndexStatsTool(createMockAdapter());
    expect(tool.name).toBe("sqlite_index_stats");
    expect(tool.group).toBe("admin");
  });

  it("should return index statistics", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_index_info") || sql.includes("pragma_index_list")) {
        return Promise.reject(new Error("Table-valued functions not supported in mock"));
      }
      if (sql.includes("pragma database_list")) return Promise.resolve({ rows: [{ name: "main" }] });
        if (sql.includes("sqlite_master")) {
        return Promise.resolve({
          rows: [
            {
              schema: "main",
                name: "idx_name",
                table: "users",
              sql: "CREATE INDEX idx_name ON users(name)",
            },
            {
              schema: "main",
                name: "idx_email",
                table: "users",
              sql: "CREATE UNIQUE INDEX idx_email ON users(email)",
            },
          ],
        });
      }
      if (sql.includes("index_info")) {
        return Promise.resolve({
          rows: [{ name: "name", seqno: 0 }, { name: "email", seqno: 0 }],
        });
      }
      if (sql.includes("index_list")) {
        return Promise.resolve({
          rows: [
            { name: "idx_email", unique: 1, partial: 0 },
            { name: "idx_name", unique: 0, partial: 0 }
          ]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createIndexStatsTool(adapter);
    const result = (await tool.handler({}, ctx)) as any;
    expect(result.success).toBe(true);
    expect(result.indexes).toHaveLength(2);
    expect(result.indexes[1].unique).toBe(true);
  });

  it("should filter by table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list")) return Promise.resolve({ rows: [{ schema: "main", name: "users" }] });
      if (sql.includes("SELECT 1 FROM sqlite_master")) return Promise.resolve({ rows: [{ "1": 1 }] });
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createIndexStatsTool(adapter);
    const result = (await tool.handler({ table: "users" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"tbl_name" = ?'),
      ["users"],
    );
  });

  it("should accept tableName alias when filtering by table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list")) return Promise.resolve({ rows: [{ schema: "main", name: "users" }] });
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createIndexStatsTool(adapter);
    const result = (await tool.handler({ tableName: "users" }, ctx)) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"tbl_name" = ?'),
      ["users"],
    );
  });

  it("should detect partial indexes", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_index_info") || sql.includes("pragma_index_list")) return Promise.reject(new Error("Table-valued functions not supported in mock"));
      if (sql.includes("pragma database_list")) return Promise.resolve({ rows: [{ name: "main" }] });
        if (sql.includes("sqlite_master")) {
        return Promise.resolve({
          rows: [
            {
              schema: "main",
                name: "idx_active",
                table: "users",
              sql: "CREATE INDEX idx_active ON users(active) WHERE active = 1",
            },
          ],
        });
      }
      if (sql.includes("index_info")) {
        return Promise.resolve({ rows: [{ name: "active", seqno: 0 }] });
      }
      if (sql.includes("index_list")) {
        return Promise.resolve({
          rows: [
            { name: "idx_active", unique: 0, partial: 1 }
          ]
        });
      }
      return Promise.resolve({ rows: [] });
    });

    const tool = createIndexStatsTool(adapter);
    const result = (await tool.handler({}, ctx)) as any;
      if (!result.success) console.error("TEST FAILED RESULT:", result);
    expect(result.indexes[0].partial).toBe(true);
  });

  it("should move snake_case aliases and avoid duplicate error messages on invalid alias values", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation((sql: string) => {
      if (sql.includes("pragma_table_list"))
        return Promise.resolve({ rows: [{ schema: "main", name: "users" }] });
      if (sql.includes("sqlite_master")) return Promise.resolve({ rows: [] });
      return Promise.resolve({ rows: [] });
    });
    const tool = createIndexStatsTool(adapter);

    const directSnakeResult = (await tool.handler(
      { table_name: "users", exclude_system_indexes: false },
      ctx,
    )) as any;
    expect(directSnakeResult.success).toBe(false);
    expect(directSnakeResult.code).toBe("VALIDATION_ERROR");

    const snakeResult = (await tool.handler(
      { table_name: "users", exclude_system_indexes: false },
      { ...ctx, isCodeMode: true } as never,
    )) as any;
    expect(snakeResult.success).toBe(true);

    const invalidAliasResult = (await tool.handler(
      { tableName: "" },
      ctx,
    )) as any;
    expect(invalidAliasResult.success).toBe(false);
    expect(invalidAliasResult.code).toBe("VALIDATION_ERROR");
    expect(invalidAliasResult.error).toBe("table: Table name cannot be empty");
  });
});
