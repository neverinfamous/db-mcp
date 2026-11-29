/**
 * PRAGMA Security Tests
 *
 * Tests for PRAGMA operation security:
 * - PRAGMA name validation (prevent arbitrary PRAGMA execution)
 * - Table name validation in PRAGMA table_info
 * - Safe PRAGMA operations whitelist
 *
 * Phase 1 of db-mcp Security Test Coverage Improvement Plan
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestAdapter, type TestAdapter } from "../utils/test-adapter.js";
import { runWithAuthContext } from "../../src/auth/auth-context.js";

describe("Security: PRAGMA Operations", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test table
    await adapter.executeWriteQuery(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT
      )
    `);

    // Get tools as a map
    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  function getTool(name: string) {
    const tool = tools.get(name);
    if (!tool) {
      throw new Error(`Tool ${name} not found`);
    }
    return tool;
  }

  function getCodeModeTool(name: string) {
    const tool = codeModeTools.get(name);
    if (!tool) {
      throw new Error(`Tool ${name} not found`);
    }
    return tool;
  }

  // ==========================================================================
  // sqlite_pragma_settings - PRAGMA Name Validation
  // ==========================================================================

  describe("sqlite_pragma_settings - name validation", () => {
    it("should reject PRAGMA name with SQL injection (semicolon)", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size; DROP TABLE users--",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should reject PRAGMA name with quotes", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size'",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should reject PRAGMA name with parentheses", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "table_info(users)",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should reject PRAGMA name with spaces", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "cache size",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should reject PRAGMA name starting with number", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "1cache_size",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should allow valid PRAGMA names to read", async () => {
      const result = await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
      });
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("pragma", "cache_size");
    });

    it("should allow valid PRAGMA names with underscores", async () => {
      const result = await getTool("sqlite_pragma_settings")({
        pragma: "journal_mode",
      });
      expect(result).toHaveProperty("success", true);
    });
  });

  // ==========================================================================
  // sqlite_pragma_table_info - Table Name Validation
  // ==========================================================================

  describe("sqlite_pragma_table_info - table name validation", () => {
    it("should reject table name with SQL injection", async () => {
      const result = (await getTool("sqlite_pragma_table_info")({
        table: "users; DROP TABLE users--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with quotes", async () => {
      const result = (await getTool("sqlite_pragma_table_info")({
        table: 'users")',
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with parentheses", async () => {
      const result = (await getTool("sqlite_pragma_table_info")({
        table: "users()",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should allow valid table names", async () => {
      const result = await getTool("sqlite_pragma_table_info")({
        table: "users",
      });
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("columns");
    });
  });

  // ==========================================================================
  // Read-only PRAGMA Tools - Safe Operations
  // ==========================================================================

  describe("read-only PRAGMA tools", () => {
    it("sqlite_pragma_compile_options should work safely", async () => {
      const result = await getTool("sqlite_pragma_compile_options")({});
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("options");
    });

    it("sqlite_pragma_database_list should work safely", async () => {
      const result = await getTool("sqlite_pragma_database_list")({});
      expect(result).toHaveProperty("success", true);
      expect(result).toHaveProperty("databases");
    });
  });

  // ==========================================================================
  // sqlite_pragma_optimize - Mask Validation
  // ==========================================================================

  describe("sqlite_pragma_optimize - safe operation", () => {
    it("should execute with default mask", async () => {
      const result = await getTool("sqlite_pragma_optimize")({});
      expect(result).toHaveProperty("success", true);
    });

    it("should accept valid numeric mask", async () => {
      const result = await getTool("sqlite_pragma_optimize")({
        mask: 0xfffe,
      });
      expect(result).toHaveProperty("success", true);
    });
  });

  // ==========================================================================
  // sqlite_index_stats - Table Filter Validation
  // ==========================================================================

  describe("sqlite_index_stats - table filter validation", () => {
    it("should reject table filter with SQL injection", async () => {
      const result = (await getTool("sqlite_index_stats")({
        table: "users' OR '1'='1",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist/i);
    });

    it("should allow valid table filter", async () => {
      const result = await getTool("sqlite_index_stats")({
        table: "users",
      });
      expect(result).toHaveProperty("success", true);
    });

    it("should work without table filter", async () => {
      const result = await getTool("sqlite_index_stats")({});
      expect(result).toHaveProperty("success", true);
    });
  });

  // ==========================================================================
  // Edge Cases
  // ==========================================================================

  describe("edge cases", () => {
    it("should reject negative optimization mask", async () => {
      const result = (await getTool("sqlite_pragma_optimize")({
        mask: -1,
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Mask must be a non-negative integer/i);
    });

    it("should reject excessively long PRAGMA name", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "a".repeat(101),
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/exceeds maximum allowed length/i);
    });

    it("should handle empty PRAGMA name", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("pragma: PRAGMA name cannot be empty");
    });

    it("should handle PRAGMA value injection attempt", async () => {
      // Setting a PRAGMA value - typed as string or number, limiting injection vectors
      const result = await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
        value: 2000,
      });
      expect(result).toHaveProperty("success", true);
    });

    it("should reject optimization mask exceeding 32-bit signed integer", async () => {
      const result = (await getTool("sqlite_pragma_optimize")({
        mask: 0xffffffff,
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/exceeds maximum 32-bit signed integer/i);
    });

    it("should reject invalid values for writable PRAGMAs", async () => {
      const badJournal = (await getTool("sqlite_pragma_settings")({
        pragma: "journal_mode",
        value: "invalid_mode",
      })) as { success: boolean; error: string };
      expect(badJournal.success).toBe(false);

      const badSync = (await getTool("sqlite_pragma_settings")({
        pragma: "synchronous",
        value: "NORMAL'; DROP TABLE users; --",
      })) as { success: boolean; error: string };
      expect(badSync.success).toBe(false);

      const badTempStore = (await getTool("sqlite_pragma_settings")({
        pragma: "temp_store",
        value: "invalid_store",
      })) as { success: boolean; error: string };
      expect(badTempStore.success).toBe(false);

      const badFk = (await getTool("sqlite_pragma_settings")({
        pragma: "foreign_keys",
        value: "invalid_fk",
      })) as { success: boolean; error: string };
      expect(badFk.success).toBe(false);

      const badPageSize = (await getTool("sqlite_pragma_settings")({
        pragma: "page_size",
        value: 12345,
      })) as { success: boolean; error: string };
      expect(badPageSize.success).toBe(false);

      const badBusy = (await getTool("sqlite_pragma_settings")({
        pragma: "busy_timeout",
        value: -100,
      })) as { success: boolean; error: string };
      expect(badBusy.success).toBe(false);

      const overflowBusy = (await getTool("sqlite_pragma_settings")({
        pragma: "busy_timeout",
        value: 3000000000,
      })) as { success: boolean; error: string };
      expect(overflowBusy.success).toBe(false);
      expect(overflowBusy.error).toMatch(/32-bit signed integer/i);

      const negWalAuto = (await getTool("sqlite_pragma_settings")({
        pragma: "wal_autocheckpoint",
        value: -500,
      })) as { success: boolean; error: string };
      expect(negWalAuto.success).toBe(false);
      expect(negWalAuto.error).toMatch(/non-negative integer/i);

      const overflowCache = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
        value: 3000000000,
      })) as { success: boolean; error: string };
      expect(overflowCache.success).toBe(false);
      expect(overflowCache.error).toMatch(/32-bit signed integer/i);

      const badCache = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
        value: "not_a_number",
      })) as { success: boolean; error: string };
      expect(badCache.success).toBe(false);
    });

    it("should support newValue alias, outer-quoted values, sensitive redaction, and empty array results in pragma_settings", async () => {
      const aliasRes = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
        newValue: -2000,
      })) as { success: boolean; newValue: number };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.newValue).toBe(-2000);

      const quotedValRes = (await getTool("sqlite_pragma_settings")({
        pragma: "synchronous",
        val: "'NORMAL'",
      })) as { success: boolean; newValue: number };
      expect(quotedValRes.success).toBe(true);
      expect(quotedValRes.newValue).toBe(1);

      const fkBoolRes = (await getTool("sqlite_pragma_settings")({
        pragma: "foreign_keys",
        value: true,
      })) as { success: boolean; newValue: number };
      expect(fkBoolRes.success).toBe(true);
      expect(fkBoolRes.newValue).toBe(1);

      const redactedRes = (await getTool("sqlite_pragma_settings")({
        pragma: "key",
      })) as { success: boolean; value: string };
      expect(redactedRes.success).toBe(true);
      expect(redactedRes.value).toBe("[REDACTED]");

      const emptyFkCheck = (await getTool("sqlite_pragma_settings")({
        pragma: "foreign_key_check",
      })) as { success: boolean; value: unknown[] };
      expect(emptyFkCheck.success).toBe(true);
      expect(Array.isArray(emptyFkCheck.value)).toBe(true);
    });

    it("should reject schema-named values literally on direct MCP calls without swapping", async () => {
      const disallowedWriteSchemaVal = (await getTool("sqlite_pragma_settings")({
        pragma: "user_version",
        value: "main",
      })) as { success: boolean; code?: string };
      expect(disallowedWriteSchemaVal.success).toBe(false);
      expect(disallowedWriteSchemaVal.code).toBe("SECURITY_ERROR");

      const invalidJournalSchemaVal = (await getTool("sqlite_pragma_settings")({
        pragma: "journal_mode",
        value: "temp",
      })) as { success: boolean; code?: string };
      expect(invalidJournalSchemaVal.success).toBe(false);
      expect(invalidJournalSchemaVal.code).toBe("VALIDATION_ERROR");

      const invalidCacheSchemaVal = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size",
        value: "main",
      })) as { success: boolean; code?: string };
      expect(invalidCacheSchemaVal.success).toBe(false);
      expect(invalidCacheSchemaVal.code).toBe("VALIDATION_ERROR");
    });

    it("should resolve swapped attached-DB 3-arg and unknown-pragma parameters in Code Mode with canonical PRAGMA names", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS test_pragma_sec");
      try {
        const disallowedRotated = (await getCodeModeTool(
          "sqlite_pragma_settings",
        )({
          pragma: "test_pragma_sec",
          value: "key",
          schema: "secret",
        })) as { success: boolean; error: string };
        expect(disallowedRotated.success).toBe(false);
        expect(disallowedRotated.error).toContain("test_pragma_sec.key");

        const disallowedRotatedNumericStr = (await getCodeModeTool(
          "sqlite_pragma_settings",
        )({
          pragma: "test_pragma_sec",
          value: "user_version",
          schema: "1",
        })) as { success: boolean; error: string };
        expect(disallowedRotatedNumericStr.success).toBe(false);
        expect(disallowedRotatedNumericStr.error).toContain(
          "test_pragma_sec.user_version",
        );

        const unknownSwapped = (await getCodeModeTool(
          "sqlite_pragma_settings",
        )({
          pragma: "test_pragma_sec",
          value: "unknown_pragma_xyz",
        })) as { success: boolean; error: string };
        expect(unknownSwapped.success).toBe(false);
        expect(unknownSwapped.error).toContain(
          "test_pragma_sec.unknown_pragma_xyz",
        );
      } finally {
        await adapter.rawQuery("DETACH DATABASE test_pragma_sec");
      }
    });

    it("should reject PRAGMA and REINDEX write queries for authenticated non-admin callers (C-H4)", async () => {
      await expect(
        runWithAuthContext({ authenticated: true, scopes: ["read", "write"] }, () =>
          adapter.executeWriteQuery("REINDEX"),
        ),
      ).rejects.toThrow(/require 'admin' or 'full' scope/i);

      await expect(
        runWithAuthContext({ authenticated: true, scopes: ["read", "write"] }, () =>
          adapter.executeWriteQuery("PRAGMA optimize"),
        ),
      ).rejects.toThrow(/require 'admin' or 'full' scope/i);

      await expect(
        runWithAuthContext(
          { authenticated: true, scopes: ["read", "write", "admin"] },
          () => adapter.executeWriteQuery("PRAGMA optimize"),
        ),
      ).resolves.toBeDefined();
    });
  });
});

