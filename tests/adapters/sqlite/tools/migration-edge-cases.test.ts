/**
 * Migration Tools Edge Case Tests
 *
 * Tests for SQLite migration init & record validation, temp table shadowing,
 * trigger SQL parsing, CR normalization, timestamp validation, and re-record behavior.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Migration Tools Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("temp._mcp_migrations shadowing protection", () => {
    it("should ignore temp._mcp_migrations during init, record, status, history, and rollback", async () => {
      // Create a shadowing temp table with wrong schema
      await adapter.executeQuery(
        "CREATE TEMP TABLE _mcp_migrations (wrong_col TEXT)",
      );

      const initResult = (await tools.get("sqlite_migration_init")?.({})) as {
        success: boolean;
        tableCreated: boolean;
      };
      expect(initResult.success).toBe(true);
      expect(initResult.tableCreated).toBe(true);

      // Second init should detect main._mcp_migrations is already initialized
      const initAgain = (await tools.get("sqlite_migration_init")?.({})) as {
        success: boolean;
        tableCreated: boolean;
      };
      expect(initAgain.success).toBe(true);
      expect(initAgain.tableCreated).toBe(false);

      // Record should write to main._mcp_migrations, not temp._mcp_migrations
      const recordResult = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE users (id INTEGER PRIMARY KEY)",
        rollbackSql: "DROP TABLE users",
      })) as {
        success: boolean;
        record: { id: number; version: string };
      };
      expect(recordResult.success).toBe(true);
      expect(recordResult.record.version).toBe("1.0.0");

      const statusResult = (await tools.get("sqlite_migration_status")?.(
        {},
      )) as {
        success: boolean;
        initialized: boolean;
        counts: { total: number; recorded: number };
      };
      expect(statusResult.success).toBe(true);
      expect(statusResult.initialized).toBe(true);
      expect(statusResult.counts.recorded).toBe(1);

      const historyResult = (await tools.get("sqlite_migration_history")?.(
        {},
      )) as {
        success: boolean;
        total: number;
      };
      expect(historyResult.success).toBe(true);
      expect(historyResult.total).toBe(1);

      const rollbackResult = (await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0",
      })) as {
        success: boolean;
        record: { status: string };
      };
      expect(rollbackResult.success).toBe(true);
      expect(rollbackResult.record.status).toBe("rolled_back");
    });
  });

  describe("SQL validation edge cases in sqlite_migration_record", () => {
    beforeEach(async () => {
      await tools.get("sqlite_migration_init")?.({});
    });

    it("should allow CREATE TRIGGER referencing a column named 'end'", async () => {
      const triggerSql =
        "CREATE TRIGGER tr_update AFTER INSERT ON items BEGIN UPDATE ranges SET start_val = 0 WHERE range_end = end; INSERT INTO log VALUES (1); END;";
      const result = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: triggerSql,
      })) as {
        success: boolean;
        record?: { version: string };
        error?: string;
      };

      expect(result.success).toBe(true);
      expect(result.record?.version).toBe("1.0.0");
    });

    it("should reject semicolon-only SQL and unclosed block comments", async () => {
      const semiResult = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: ";;; ; ;",
      })) as {
        success: boolean;
        code: string;
      };
      expect(semiResult.success).toBe(false);
      expect(semiResult.code).toBe("VALIDATION_ERROR");

      const unclosedComment = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "/* unclosed comment CREATE TABLE x (id INT)",
      })) as {
        success: boolean;
        code: string;
      };
      expect(unclosedComment.success).toBe(false);
      expect(unclosedComment.code).toBe("VALIDATION_ERROR");
    });

    it("should reject VACUUM and quoted/spaced references to _mcp_migrations", async () => {
      const vacuumResult = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "VACUUM INTO '/tmp/evil.db'",
      })) as {
        success: boolean;
        code: string;
      };
      expect(vacuumResult.success).toBe(false);
      expect(vacuumResult.code).toBe("VALIDATION_ERROR");

      const singleQuoteRef = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "DELETE FROM '_mcp_migrations'",
      })) as {
        success: boolean;
        code: string;
      };
      expect(singleQuoteRef.success).toBe(false);
      expect(singleQuoteRef.code).toBe("VALIDATION_ERROR");

      const bracketSpacedRef = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: "SELECT * FROM [ _mcp_migrations ]",
      })) as {
        success: boolean;
        code: string;
      };
      expect(bracketSpacedRef.success).toBe(false);
      expect(bracketSpacedRef.code).toBe("VALIDATION_ERROR");
    });

    it("should reject empty or whitespace rollbackSql and conflicting sql/migrationSql", async () => {
      const emptyRollback = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE t1 (id INT)",
        rollbackSql: "",
      })) as {
        success: boolean;
        code: string;
      };
      expect(emptyRollback.success).toBe(false);

      const conflictSql = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "CREATE TABLE t1 (id INT)",
        migrationSql: "CREATE TABLE t2 (id INT)",
      })) as {
        success: boolean;
        error: string;
      };
      expect(conflictSql.success).toBe(false);
      expect(conflictSql.error).toContain("Conflicting");

      // Should succeed when migrationSql is whitespace-only and sql is valid
      const fallbackSql = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: "CREATE TABLE t3 (id INT)",
        migrationSql: "   ",
      })) as {
        success: boolean;
      };
      expect(fallbackSql.success).toBe(true);
    });

    it("should normalize CR-only line endings when hashing migrations", async () => {
      await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE cr_test (\n  id INT\n)",
      });

      const dupCr = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "CREATE TABLE cr_test (\r  id INT\r)",
      })) as {
        success: boolean;
        code: string;
      };
      expect(dupCr.success).toBe(false);
      expect(dupCr.code).toBe("DUPLICATE_MIGRATION");
    });

    it("should strictly validate appliedAt timestamps and reject non-ISO garbage or impossible calendar dates", async () => {
      const garbageDate = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE d1 (id INT)",
        appliedAt: "hello 1",
      })) as {
        success: boolean;
      };
      expect(garbageDate.success).toBe(false);

      const rolloverDate = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.1",
        sql: "CREATE TABLE d2 (id INT)",
        appliedAt: "2024-02-30T00:00:00Z",
      })) as {
        success: boolean;
      };
      expect(rolloverDate.success).toBe(false);

      const validSqlDate = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.2",
        sql: "CREATE TABLE d3 (id INT)",
        appliedAt: "2024-02-29 12:30:00Z",
      })) as {
        success: boolean;
        record: { appliedAt: string };
      };
      expect(validSqlDate.success).toBe(true);
      expect(validSqlDate.record.appliedAt).toBe("2024-02-29T12:30:00.000Z");
    });

    it("should preserve rollback_sql when re-recording a rolled_back migration without passing rollbackSql", async () => {
      await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE rerecord_test (id INT)",
        rollbackSql: "DROP TABLE rerecord_test",
      });

      await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0",
      });

      // Re-record without rollbackSql
      const rerecorded = (await tools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE rerecord_test (id INT)",
      })) as {
        success: boolean;
        record: { status: string };
      };
      expect(rerecorded.success).toBe(true);
      expect(rerecorded.record.status).toBe("recorded");

      // Verify rollback_sql was preserved in main._mcp_migrations
      const row = await adapter.executeReadQuery(
        'SELECT rollback_sql FROM "main"."_mcp_migrations" WHERE version = ?',
        ["1.0.0"],
      );
      expect(row.rows?.[0]?.["rollback_sql"]).toBe("DROP TABLE rerecord_test");
    });
  });
});
