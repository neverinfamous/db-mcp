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
    });
  });
});
