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
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };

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

    it("should accept snake_case and alias parameters in Code Mode while rejecting them in Direct MCP for migrationApply and migrationRollback", async () => {
      // Direct MCP rejects snake_case aliases and string-to-number/boolean coercions
      for (const badDirectApply of [
        {
          version: "1.0.0-direct-snake",
          migration_sql: "CREATE TABLE direct_snake_t (id INT PRIMARY KEY)",
        },
        {
          version: "1.0.0-direct-origin",
          sql: "CREATE TABLE direct_origin_t (id INT PRIMARY KEY)",
          origin: "ci",
        },
      ]) {
        const directApplyErr = (await tools.get("sqlite_migration_apply")?.(
          badDirectApply,
        )) as { success: boolean; code: string };
        expect(directApplyErr.success).toBe(false);
        expect(directApplyErr.code).toBe("VALIDATION_ERROR");
      }

      for (const badDirectRollback of [
        { migration_id: "1", dry_run: "true" },
        { migrationId: 1, dryRun: true },
        { id: "1" },
        { version: "1.0.0-snake", dryRun: "true" },
      ]) {
        const directRbErr = (await tools.get("sqlite_migration_rollback")?.(
          badDirectRollback,
        )) as { success: boolean; code: string };
        expect(directRbErr.success).toBe(false);
        expect(directRbErr.code).toBe("VALIDATION_ERROR");
      }

      // Code Mode accepts snake_case, aliases, and numeric/boolean string coercions
      const applied = (await codeModeTools.get("sqlite_migration_apply")?.({
        version: "1.0.0-snake",
        migration_sql: "CREATE TABLE snake_t (id INT PRIMARY KEY)",
        rollback_sql: "DROP TABLE snake_t",
        source_system: "ci",
        applied_by: "bot",
        applied_at: "2026-01-15T10:00:00Z",
      })) as {
        success: boolean;
        record: {
          version: string;
          sourceSystem: string;
          appliedBy: string;
          appliedAt: string;
          status: string;
        };
      };
      expect(applied.success).toBe(true);
      expect(applied.record.sourceSystem).toBe("ci");
      expect(applied.record.appliedBy).toBe("bot");
      expect(applied.record.appliedAt).toBe("2026-01-15T10:00:00.000Z");

      const dryRunResult = (await codeModeTools.get("sqlite_migration_rollback")?.({
        migration_id: "1",
        dry_run: "true",
      })) as {
        success: boolean;
        dryRun: boolean;
        rollbackSql: string;
      };
      expect(dryRunResult.success).toBe(true);
      expect(dryRunResult.dryRun).toBe(true);
      expect(dryRunResult.rollbackSql).toBe("DROP TABLE snake_t");

      const nullVersionDryRun = (await codeModeTools.get("sqlite_migration_rollback")?.({
        id: null,
        migrationId: 1,
        version: null,
        dryRun: null,
        dry_run: true,
      })) as {
        success: boolean;
        dryRun: boolean;
        rollbackSql: string;
      };
      expect(nullVersionDryRun.success).toBe(true);
      expect(nullVersionDryRun.dryRun).toBe(true);
      expect(nullVersionDryRun.rollbackSql).toBe("DROP TABLE snake_t");

      // Both Direct MCP and Code Mode strip explicit nulls on id/version and reject empty selector
      for (const targetMap of [tools, codeModeTools]) {
        const bothNullRes = (await targetMap.get("sqlite_migration_rollback")?.({
          id: null,
          version: null,
        })) as {
          success: boolean;
          code: string;
          error: string;
        };
        expect(bothNullRes.success).toBe(false);
        expect(bothNullRes.code).toBe("VALIDATION_ERROR");
        expect(bothNullRes.error).toContain("Either id or version must be provided");
      }
    });

    it("should reject non-positive, float, or hex id in migrationRollback across Direct MCP and Code Mode", async () => {
      for (const targetMap of [tools, codeModeTools]) {
        for (const badId of [0, -0, -1, 1.5, NaN, "0x10", "Infinity"]) {
          const res = (await targetMap.get("sqlite_migration_rollback")?.({
            id: badId,
          })) as {
            success: boolean;
            code: string;
          };
          expect(res.success).toBe(false);
          expect(res.code).toBe("VALIDATION_ERROR");
        }
      }
    });

    it("should allow CREATE TRIGGER with CASE referencing an 'end' column in migrationApply", async () => {
      const res = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0-trig-end",
        migrationSql: `
          CREATE TABLE periods (id INT PRIMARY KEY, start INT, end INT, valid INT);
          CREATE TRIGGER tr_periods_end AFTER INSERT ON periods
          BEGIN
            UPDATE periods SET valid = CASE WHEN NEW.end > NEW.start THEN 1 WHEN end = 0 THEN 0 ELSE -1 END WHERE id = NEW.id;
          END;
        `,
        rollbackSql: "DROP TRIGGER tr_periods_end; DROP TABLE periods;",
      })) as {
        success: boolean;
      };
      expect(res.success).toBe(true);
    });

    it("should preserve original constraint error when ON CONFLICT ROLLBACK aborts savepoint in apply and rollback", async () => {
      const failedApply = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0-abort",
        migrationSql: `
          CREATE TABLE abort_t (id INT PRIMARY KEY);
          INSERT INTO abort_t VALUES (1);
          INSERT OR ROLLBACK INTO abort_t VALUES (1);
        `,
      })) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(failedApply.success).toBe(false);
      expect(failedApply.code).toBe("MIGRATION_EXECUTION_FAILED");
      expect(failedApply.error).toContain("UNIQUE constraint failed");
      expect(failedApply.error).not.toContain("no such savepoint");

      // Also test dryRun validation when rollback_sql in DB contains unauthorized SQL
      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0-corrupt-rb",
        migrationSql: "CREATE TABLE corrupt_rb_t (id INT)",
        rollbackSql: "DROP TABLE corrupt_rb_t",
      });
      await adapter.executeQuery(
        'UPDATE "main"."_mcp_migrations" SET rollback_sql = ? WHERE version = ?',
        ["PRAGMA foreign_keys = OFF; DROP TABLE corrupt_rb_t", "1.0.0-corrupt-rb"],
      );
      const dryRunCorrupt = (await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0-corrupt-rb",
        dryRun: true,
      })) as {
        success: boolean;
        code: string;
      };
      expect(dryRunCorrupt.success).toBe(false);
      expect(dryRunCorrupt.code).toBe("VALIDATION_ERROR");
    });

    it("should detect case-variant _MCP_MIGRATIONS object in isMigrationTableInitialized", async () => {
      await adapter.executeWriteQuery("DROP TABLE _mcp_migrations");
      await adapter.executeWriteQuery("CREATE VIEW _MCP_MIGRATIONS AS SELECT 1 AS id");

      const res = (await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0",
        migrationSql: "CREATE TABLE t_case (id INT)",
      })) as {
        success: boolean;
        code: string;
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    });

    it("should support rolledBack/rolled-back status coercion and source_system/source aliases in Code Mode migrationHistory while rejecting them in Direct MCP", async () => {
      await tools.get("sqlite_migration_apply")?.({
        version: "1.0.0-hist",
        migrationSql: "CREATE TABLE hist_t1 (id INT)",
        rollbackSql: "DROP TABLE hist_t1",
        sourceSystem: "  agent  ",
      });
      await tools.get("sqlite_migration_rollback")?.({
        version: "1.0.0-hist",
      });

      // Direct MCP rejects aliases, fuzzy status strings, string limits, and string booleans
      for (const badDirect of [
        { status: "rolledBack", source_system: "agent" },
        { status: " ROLLED-BACK ", source: "  agent ", compact: "true", limit: "5" },
        { limit: "5" },
        { compact: "true" },
      ]) {
        const directErr = (await tools.get("sqlite_migration_history")?.(
          badDirect,
        )) as { success: boolean; code: string };
        expect(directErr.success).toBe(false);
        expect(directErr.code).toBe("VALIDATION_ERROR");
      }

      const byCamelStatus = (await codeModeTools.get("sqlite_migration_history")?.({
        status: "rolledBack",
        source_system: "agent",
      })) as {
        success: boolean;
        total: number;
        records: { version: string; status: string }[];
      };
      expect(byCamelStatus.success).toBe(true);
      expect(byCamelStatus.total).toBe(1);
      expect(byCamelStatus.records[0]?.status).toBe("rolled_back");

      const byHyphenStatus = (await codeModeTools.get("sqlite_migration_history")?.({
        status: " ROLLED-BACK ",
        source: "  agent ",
        compact: "true",
        limit: "5",
      })) as {
        success: boolean;
        total: number;
        records: Record<string, unknown>[];
      };
      expect(byHyphenStatus.success).toBe(true);
      expect(byHyphenStatus.total).toBe(1);
      expect(byHyphenStatus.records[0]).not.toHaveProperty("migrationHash");
      expect(byHyphenStatus.records[0]).not.toHaveProperty("sourceSystem");
    });

    it("should order latestVersion chronologically via julianday(applied_at) and exclude blank sourceSystems in migrationStatus", async () => {
      await tools.get("sqlite_migration_record")?.({
        version: "1.0.0-blank-src",
        sql: "CREATE TABLE src_t1 (id INT)",
        sourceSystem: "   ",
        appliedAt: "2025-01-01T10:00:00Z",
      });

      // Manually insert a row with space-separated SQLite timestamp that is 2 hours LATER than 10:00:00Z
      // (ASCII ' ' < 'T', so naive string sort would rank 10:00:00Z above 12:00:00)
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, migration_hash, source_system, applied_at, status)
         VALUES ('2.0.0-space-ts', 'CREATE TABLE src_t2 (id INT)', 'hash_space_ts', '', '2025-01-01 12:00:00', '  RECORDED  ')`,
      );
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, migration_hash, source_system, applied_at, status)
         VALUES ('3.0.0-dirty-rb', 'CREATE TABLE src_t3 (id INT)', 'hash_dirty_rb', '  prisma  ', '2025-01-01 14:00:00', 'ROLLED-BACK')`,
      );

      const status = (await tools.get("sqlite_migration_status")?.({})) as {
        success: boolean;
        latestVersion: string;
        sourceSystems: string[];
        counts: { total: number; recorded: number; rolledBack: number };
      };
      expect(status.success).toBe(true);
      expect(status.latestVersion).toBe("2.0.0-space-ts");
      expect(status.sourceSystems).toEqual(["manual", "prisma"]);
      expect(status.counts.total).toBe(3);
      expect(status.counts.recorded).toBe(2);
      expect(status.counts.rolledBack).toBe(1);

      const dirtyHist = (await tools.get("sqlite_migration_history")?.({
        status: "rolled_back",
        sourceSystem: "prisma",
      })) as {
        success: boolean;
        total: number;
        records: { version: string; status: string; sourceSystem: string }[];
      };
      expect(dirtyHist.success).toBe(true);
      expect(dirtyHist.total).toBe(1);
      expect(dirtyHist.records[0]?.version).toBe("3.0.0-dirty-rb");
      expect(dirtyHist.records[0]?.status).toBe("rolled_back");
      expect(dirtyHist.records[0]?.sourceSystem).toBe("prisma");
    });

    it("should handle -0, BigInt, null optional fields, pagination aliases, and space-separated 'rolled back' status in Code Mode while rejecting aliases/BigInt/string coercions in Direct MCP", async () => {
      await adapter.executeQuery(
        `INSERT INTO "main"."_mcp_migrations" (version, migration_sql, migration_hash, source_system, applied_at, status)
         VALUES ('1.0.0-space-rb', 'CREATE TABLE sp_rb (id INT)', 'hash_sp_rb', 'cli', '2026-01-01 00:00:00', 'rolled back')`,
      );

      const statusRes = (await tools.get("sqlite_migration_status")?.(
        undefined,
      )) as {
        success: boolean;
        counts: { total: number; rolledBack: number };
      };
      expect(statusRes.success).toBe(true);
      expect(statusRes.counts.total).toBe(1);
      expect(statusRes.counts.rolledBack).toBe(1);

      const histRes = (await codeModeTools.get("sqlite_migration_history")?.({
        status: '"rolled back"',
        origin: "cli",
        maxResults: 5n,
        skip: -0,
        compact: null,
      })) as {
        success: boolean;
        total: number;
        limit: number;
        offset: number;
        records: { version: string; status: string }[];
      };
      expect(histRes.success).toBe(true);
      expect(histRes.total).toBe(1);
      expect(histRes.limit).toBe(5);
      expect(Object.is(histRes.offset, 0)).toBe(true);
      expect(histRes.records[0]?.status).toBe("rolled_back");

      const nullOptsRes = (await codeModeTools.get("sqlite_migration_history")?.({
        status: null,
        sourceSystem: null,
        limit: null,
        offset: "-0",
        compact: '"true"',
      })) as {
        success: boolean;
        offset: number;
        records: Record<string, unknown>[];
      };
      expect(nullOptsRes.success).toBe(true);
      expect(Object.is(nullOptsRes.offset, 0)).toBe(true);
      expect(nullOptsRes.records[0]).not.toHaveProperty("migrationHash");

      // Direct MCP accepts null optional fields and normalizes -0 offset, while rejecting BigInt/aliases/string coercions
      const directNullRes = (await tools.get("sqlite_migration_history")?.({
        status: null,
        sourceSystem: null,
        limit: null,
        offset: -0,
        compact: null,
      })) as {
        success: boolean;
        offset: number;
        total: number;
      };
      expect(directNullRes.success).toBe(true);
      expect(Object.is(directNullRes.offset, 0)).toBe(true);
      expect(directNullRes.total).toBe(1);

      for (const badDirect of [
        { origin: "cli" },
        { maxResults: 5 },
        { skip: 0 },
        { limit: 5n },
        { offset: "-0" },
        { compact: '"true"' },
        { status: '"rolled back"' },
      ]) {
        const err = (await tools.get("sqlite_migration_history")?.(badDirect)) as {
          success: boolean;
          code: string;
        };
        expect(err.success).toBe(false);
        expect(err.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should reject inherited Object.prototype keys in Code Mode record and rollback normalization", async () => {
      await codeModeTools.get("sqlite_migration_init")?.({});

      const recordRes = (await codeModeTools.get("sqlite_migration_record")?.({
        version: "1.0.0",
        sql: "CREATE TABLE proto_test (id INT)",
        toString: null,
      })) as { success: boolean; code?: string; error?: string };
      expect(recordRes.success).toBe(false);
      expect(recordRes.code).toBe("VALIDATION_ERROR");

      const rollbackRes = (await codeModeTools.get("sqlite_migration_rollback")?.({
        id: 1,
        valueOf: null,
      })) as { success: boolean; code?: string; error?: string };
      expect(rollbackRes.success).toBe(false);
      expect(rollbackRes.code).toBe("VALIDATION_ERROR");
    });
  });
});


