/**
 * Core Tools Tests - DML Edge Cases
 *
 * Regression tests for CTE [NOT] MATERIALIZED parsing, comment-adjacent keyword
 * tokenization, PRAGMA quoting/function-call guards, and stacked VALUES queries.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - DML Edge Cases", () => {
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

  describe("sqlite_read_query edge cases", () => {
    it("should allow WITH ... AS MATERIALIZED and NOT MATERIALIZED CTEs", async () => {
      const matRes = (await tools.get("sqlite_read_query")?.({
        query: "WITH cte AS MATERIALIZED (SELECT 42 AS v) SELECT v FROM cte",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(matRes.success).toBe(true);
      expect(matRes.rows[0]?.["v"]).toBe(42);

      const notMatRes = (await tools.get("sqlite_read_query")?.({
        query:
          "WITH cte AS NOT MATERIALIZED (SELECT 99 AS v) SELECT v FROM cte",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(notMatRes.success).toBe(true);
      expect(notMatRes.rows[0]?.["v"]).toBe(99);

      const leadingSemiMatRes = (await tools.get("sqlite_read_query")?.({
        query:
          "; WITH cte AS MATERIALIZED (SELECT 1 AS v UNION ALL SELECT 2 UNION ALL SELECT 3) SELECT v FROM cte",
        limit: 2,
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
        nextCursor?: string;
      };
      expect(leadingSemiMatRes.success).toBe(true);
      expect(leadingSemiMatRes.rowCount).toBe(2);
      expect(typeof leadingSemiMatRes.nextCursor).toBe("string");

      const leadingSemiPragmaBlock = (await tools.get("sqlite_read_query")?.({
        query: "; PRAGMA unknown_pragma_xyz",
      })) as { success: boolean; code?: string };
      expect(leadingSemiPragmaBlock.success).toBe(false);
      expect(leadingSemiPragmaBlock.code).toBe("VALIDATION_ERROR");
    });

    it("should allow PRAGMA foreign_key_check and bracket-quoted schema PRAGMAs", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE fk_check_tbl (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const fkCheck = (await tools.get("sqlite_read_query")?.({
        query: "PRAGMA foreign_key_check('fk_check_tbl')",
      })) as { success: boolean; rows: unknown[] };
      expect(fkCheck.success).toBe(true);

      const bracketSchema = (await tools.get("sqlite_read_query")?.({
        query: "PRAGMA [main].table_info('fk_check_tbl')",
      })) as { success: boolean; rows: unknown[] };
      expect(bracketSchema.success).toBe(true);
      expect(bracketSchema.rows.length).toBe(2);
    });

    it("should reject mutating function-call form of scalar read-only PRAGMAs", async () => {
      const uvMutate = (await tools.get("sqlite_read_query")?.({
        query: "PRAGMA user_version(999)",
      })) as { success: boolean; code?: string; error?: string };
      expect(uvMutate.success).toBe(false);
      expect(uvMutate.code).toBe("VALIDATION_ERROR");
      expect(uvMutate.error).toContain("user_version");
    });

    it("should preserve token boundaries when stripping inline block comments", async () => {
      const explainRes = (await tools.get("sqlite_read_query")?.({
        query: "EXPLAIN/*comment*/QUERY PLAN SELECT 1",
      })) as { success: boolean; rows: unknown[] };
      expect(explainRes.success).toBe(true);

      const pragmaBypass = (await tools.get("sqlite_read_query")?.({
        query: "PRAGMA/*comment*/writable_schema = 1",
      })) as { success: boolean };
      expect(pragmaBypass.success).toBe(false);
    });

    it("should block stacked VALUES statements with DB_DANGEROUS_PATTERN", async () => {
      const stackedValues = (await tools.get("sqlite_read_query")?.({
        query: "SELECT 1; VALUES (2)",
      })) as { success: boolean; code?: string };
      expect(stackedValues.success).toBe(false);
      expect(stackedValues.code).toBe("DB_DANGEROUS_PATTERN");
    });

    it("should reject unbalanced parentheses subquery breakout and hex limit strings", async () => {
      const breakoutRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT 1 AS id) UNION ALL SELECT 2 WHERE (1=1",
        limit: 1,
      })) as { success: boolean; code?: string; category?: string };
      expect(breakoutRes.success).toBe(false);
      expect(breakoutRes.code).toBe("VALIDATION_ERROR");
      expect(breakoutRes.category).toBe("validation");

      const hexLimitRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT 1",
        limit: "0x10",
      })) as { success: boolean; code?: string; category?: string };
      expect(hexLimitRes.success).toBe(false);
      expect(hexLimitRes.code).toBe("VALIDATION_ERROR");
    });

    it("should preserve VALIDATION_ERROR when query parameters contain an invalid Date", async () => {
      const badDateRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT ?",
        params: [new Date("invalid-date")],
      })) as { success: boolean; code?: string; category?: string };
      expect(badDateRes.success).toBe(false);
      expect(badDateRes.code).toBe("VALIDATION_ERROR");
      expect(badDateRes.category).toBe("validation");
    });

    it("should allow read-only introspection PRAGMAs (function_list, module_list, pragma_list, data_version)", async () => {
      for (const pragmaSql of [
        "PRAGMA function_list",
        "PRAGMA module_list",
        "PRAGMA pragma_list",
        "PRAGMA data_version",
      ]) {
        const res = (await tools.get("sqlite_read_query")?.({
          query: pragmaSql,
        })) as { success: boolean; rows: unknown[] };
        expect(res.success).toBe(true);
        expect(res.rows.length).toBeGreaterThan(0);
      }
    });

    it("should normalize undefined to null, decode serialized Buffer objects, and reject malformed Buffer or circular objects in params", async () => {
      const undefRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT ? AS val, typeof(?) AS t",
        params: [undefined, undefined],
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(undefRes.success).toBe(true);
      expect(undefRes.rows[0]?.["val"]).toBeNull();
      expect(undefRes.rows[0]?.["t"]).toBe("null");

      const bufObjRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT hex(?) AS h, typeof(?) AS t",
        params: [
          { type: "Buffer", data: [1, 2, 255] },
          { type: "Buffer", data: [1, 2, 255] },
        ],
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(bufObjRes.success).toBe(true);
      expect(bufObjRes.rows[0]?.["h"]).toBe("0102FF");
      expect(bufObjRes.rows[0]?.["t"]).toBe("blob");

      for (const badParam of [
        { type: "Buffer", data: [999] },
        { type: "Buffer", data: "not-an-array" },
        { big: BigInt(10) },
      ]) {
        const badRes = (await tools.get("sqlite_read_query")?.({
          query: "SELECT ?",
          params: [badParam],
        })) as { success: boolean; code?: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("VALIDATION_ERROR");
      }

      const circular: Record<string, unknown> = { a: 1 };
      circular["self"] = circular;
      const circRes = (await tools.get("sqlite_read_query")?.({
        query: "SELECT ?",
        params: [circular],
      })) as { success: boolean; code?: string };
      expect(circRes.success).toBe(false);
      expect(circRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_write_query edge cases", () => {
    it("should reject CTE-prefixed SELECT even when CTE name is a DML keyword", async () => {
      const res = (await tools.get("sqlite_write_query")?.({
        query: "WITH replace AS MATERIALIZED (SELECT 1) SELECT * FROM replace",
      })) as { success: boolean; code?: string; error?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
      expect(res.error).toContain("SELECT");
    });

    it("should allow CTE-prefixed DML when CTE uses bracketed keywords or attach/replace identifiers", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cte_dml_edge (id INTEGER PRIMARY KEY, val TEXT)",
      );

      const insRes = (await tools.get("sqlite_write_query")?.({
        query:
          "WITH cte AS (SELECT 1 AS attach, replace('a', 'a', 'b') AS r) INSERT INTO cte_dml_edge (id, val) SELECT attach, r FROM cte",
      })) as { success: boolean; rowsAffected: number };
      expect(insRes.success).toBe(true);
      expect(insRes.rowsAffected).toBe(1);

      const delRes = (await tools.get("sqlite_write_query")?.({
        query:
          "WITH [select] AS MATERIALIZED (SELECT 1 AS id) DELETE FROM cte_dml_edge WHERE id IN (SELECT id FROM [select])",
      })) as { success: boolean; rowsAffected: number };
      expect(delRes.success).toBe(true);
      expect(delRes.rowsAffected).toBe(1);

      const leadingSemiInsRes = (await tools.get("sqlite_write_query")?.({
        query:
          "; WITH cte AS MATERIALIZED (SELECT 2 AS id, 'semi' AS val) INSERT INTO cte_dml_edge (id, val) SELECT id, val FROM cte",
      })) as { success: boolean; rowsAffected: number };
      expect(leadingSemiInsRes.success).toBe(true);
      expect(leadingSemiInsRes.rowsAffected).toBe(1);
    });

    it("should not trigger false-positive OCC ConflictError when string literal mentions a versioned table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE ver_target (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE unver_log (id INTEGER PRIMARY KEY, msg TEXT)",
      );

      const logRes = (await tools.get("sqlite_write_query")?.({
        query:
          "INSERT INTO unver_log (id, msg) VALUES (1, 'Logged: UPDATE ver_target SET val = 1')",
      })) as { success: boolean; rowsAffected: number };
      expect(logRes.success).toBe(true);
      expect(logRes.rowsAffected).toBe(1);
    });

    it("should reject non-positive, hex, or unsafe integer expectedVersion in sqlite_write_query", async () => {
      for (const badVer of [0, -1, "0x10", Number.MAX_SAFE_INTEGER + 10]) {
        const res = (await tools.get("sqlite_write_query")?.({
          query: "UPDATE cte_dml_edge SET val = 'x' WHERE id = 1 AND _version = 1",
          expectedVersion: badVer,
        })) as { success: boolean; code?: string; category?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
        expect(res.category).toBe("validation");
      }
    });

    it("should reject expectedVersion WHERE spoofing on INSERT ... ON CONFLICT DO UPDATE, REPLACE, and plain INSERT", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE occ_spoof (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO occ_spoof (id, val, _version) VALUES (1, 'v2_row', 2), (2, 'v1_row', 1)",
      );

      // 1. SELECT ... WHERE _version = 1 before ON CONFLICT DO UPDATE (without DO UPDATE WHERE) must fail
      const selectWhereSpoof = (await tools.get("sqlite_write_query")?.({
        query:
          "INSERT INTO occ_spoof (id, val) SELECT 1, 'spoof' FROM occ_spoof WHERE id = 2 AND _version = 1 ON CONFLICT(id) DO UPDATE SET val = excluded.val",
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(selectWhereSpoof.success).toBe(false);
      expect(selectWhereSpoof.code).toBe("VALIDATION_ERROR");

      // 2. Conflict-target predicate WHERE _version = 1 before DO UPDATE (without DO UPDATE WHERE) must fail
      const conflictTargetSpoof = (await tools.get("sqlite_write_query")?.({
        query:
          "INSERT INTO occ_spoof (id, val) VALUES (1, 'spoof') ON CONFLICT(id) WHERE _version = 1 DO UPDATE SET val = excluded.val",
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(conflictTargetSpoof.success).toBe(false);
      expect(conflictTargetSpoof.code).toBe("VALIDATION_ERROR");

      // 3. REPLACE INTO / INSERT OR REPLACE / plain INSERT with expectedVersion must fail
      for (const query of [
        "REPLACE INTO occ_spoof (id, val) SELECT 1, 'spoof' FROM occ_spoof WHERE id = 2 AND _version = 1",
        "INSERT OR REPLACE INTO occ_spoof (id, val) SELECT 1, 'spoof' FROM occ_spoof WHERE id = 2 AND _version = 1",
        "INSERT INTO occ_spoof (id, val) SELECT 3, 'spoof' FROM occ_spoof WHERE id = 2 AND _version = 1",
      ]) {
        const repRes = (await tools.get("sqlite_write_query")?.({
          query,
          expectedVersion: 1,
        })) as { success: boolean; code?: string };
        expect(repRes.success).toBe(false);
        expect(repRes.code).toBe("VALIDATION_ERROR");
      }

      // 4. Legitimate ON CONFLICT DO UPDATE with WHERE _version = ? after DO UPDATE should succeed when version matches
      const validDoUpdate = (await tools.get("sqlite_write_query")?.({
        query:
          "INSERT INTO occ_spoof (id, val) VALUES (1, 'updated_v2') ON CONFLICT(id) DO UPDATE SET val = excluded.val, _version = _version + 1 WHERE occ_spoof._version = ?",
        params: [2],
        expectedVersion: 2,
      })) as { success: boolean; rowsAffected: number };
      expect(validDoUpdate.success).toBe(true);
      expect(validDoUpdate.rowsAffected).toBe(1);
    });

    it("should support statement/values/args/version aliases, pre-validate stacked/unsafe queries before OCC checks, and handle escaped-quote table names", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "ver""tbl" (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "set" (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)',
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE plain_target (id INTEGER PRIMARY KEY, val TEXT)",
      );

      // 1. Stacked statements against a versioned table must fail with DB_DANGEROUS_PATTERN (validation), not CONFLICT_ERROR
      const stackedRes = (await tools.get("sqlite_write_query")?.({
        statement:
          'UPDATE "ver""tbl" SET val = \'a\' WHERE id = 1; DELETE FROM "ver""tbl" WHERE id = 1',
      })) as { success: boolean; code?: string; category?: string };
      expect(stackedRes.success).toBe(false);
      expect(stackedRes.code).toBe("DB_DANGEROUS_PATTERN");
      expect(stackedRes.category).toBe("validation");

      // 2. Escaped-quote versioned table without expectedVersion must fail with CONFLICT_ERROR
      const missingVerRes = (await tools.get("sqlite_write_query")?.({
        statement: 'UPDATE "ver""tbl" SET val = ? WHERE id = ?',
        args: ["updated", 1],
      })) as { success: boolean; code?: string };
      expect(missingVerRes.success).toBe(false);
      expect(missingVerRes.code).toBe("CONFLICT_ERROR");

      // 3. ON CONFLICT DO UPDATE SET on an unversioned table must not falsely match versioned table named "set"
      const upsertPlainRes = (await tools.get("sqlite_write_query")?.({
        statement:
          "INSERT INTO plain_target (id, val) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET val = excluded.val",
        values: [1, "first"],
      })) as { success: boolean; rowsAffected: number };
      expect(upsertPlainRes.success).toBe(true);
      expect(upsertPlainRes.rowsAffected).toBe(1);

      // 4. Insert and update using statement/args/version aliases on versioned table
      const insVer = (await tools.get("sqlite_write_query")?.({
        statement: 'INSERT INTO "ver""tbl" (id, val, _version) VALUES (?, ?, 1)',
        args: [1, "init"],
      })) as { success: boolean; rowsAffected: number };
      expect(insVer.success).toBe(true);

      const updVer = (await tools.get("sqlite_write_query")?.({
        statement:
          'UPDATE "ver""tbl" SET val = ?, _version = _version + 1 WHERE id = ? AND _version = ?',
        values: ["next", 1, 1],
        version: 1,
      })) as { success: boolean; rowsAffected: number };
      expect(updVer.success).toBe(true);
      expect(updVer.rowsAffected).toBe(1);

      // 5. INSERT OR REPLACE INTO on a versioned table without expectedVersion must fail with CONFLICT_ERROR
      const insertOrReplaceMissingVer = (await tools.get("sqlite_write_query")?.({
        query: 'INSERT OR REPLACE INTO "ver""tbl" (id, val) VALUES (1, ?)',
        params: ["bypassed"],
      })) as { success: boolean; code?: string; details?: { conflictType?: string } };
      expect(insertOrReplaceMissingVer.success).toBe(false);
      expect(insertOrReplaceMissingVer.code).toBe("CONFLICT_ERROR");
      expect(insertOrReplaceMissingVer.details?.conflictType).toBe("missing_expected_version");
    });
  });
});


