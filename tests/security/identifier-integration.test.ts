/**
 * Identifier Integration Security Tests
 *
 * Tests that verify identifier validation is correctly applied
 * in tool handlers that have explicit identifier validation.
 *
 * These tests verify the INTEGRATION of identifier validation,
 * confirming that tools properly reject invalid table/column names.
 *
 * Note: Only tests tools that have explicit identifier validation.
 * Tools without validation (like some geo/admin tools) are not tested here.
 *
 * Phase 4 of db-mcp Security Test Coverage Improvement Plan
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestAdapter, type TestAdapter } from "../utils/test-adapter.js";

describe("Security: Identifier Integration", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test tables
    await adapter.executeWriteQuery(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT,
        data TEXT DEFAULT '{"key": "value"}'
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO users (name, email) VALUES
        ('Alice', 'alice@test.com'),
        ('Bob', 'bob@test.com')
    `);

    // Get tools as a map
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

  function getTool(name: string) {
    const tool = tools.get(name);
    if (!tool) {
      throw new Error(`Tool ${name} not found`);
    }
    return tool;
  }

  // ==========================================================================
  // FTS Tools - Identifier Injection (has explicit validation)
  // ==========================================================================

  describe("FTS tools - identifier injection", () => {
    it("should reject FTS table name with SQL injection in create", async () => {
      const result = (await getTool("sqlite_fts_create")({
        tableName: "fts'; DROP TABLE users--",
        sourceTable: "users",
        columns: ["name", "email"],
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject source table name with injection", async () => {
      const result = (await getTool("sqlite_fts_create")({
        tableName: "valid_fts",
        sourceTable: "users'; ATTACH DATABASE--",
        columns: ["name"],
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject column name with injection", async () => {
      const result = (await getTool("sqlite_fts_create")({
        tableName: "valid_fts",
        sourceTable: "users",
        columns: ["name; DROP TABLE--"],
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject FTS search table with injection", async () => {
      const result = (await getTool("sqlite_fts_search")({
        table: "fts_table' UNION SELECT--",
        query: "test",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject FTS rebuild table with injection", async () => {
      const result = (await getTool("sqlite_fts_rebuild")({
        table: "fts_table'; DELETE FROM users--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject FTS match_info table with injection", async () => {
      const result = (await getTool("sqlite_fts_match_info")({
        table: "fts_table'); DROP TABLE--",
        query: "test",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });
  });

  // ==========================================================================
  // Text Tools - Identifier Injection (has explicit validation)
  // ==========================================================================

  describe("text tools - identifier injection", () => {
    it("should reject table name with injection in regex_extract", async () => {
      const result = (await getTool("sqlite_regex_extract")({
        table: "users'; DROP TABLE--",
        column: "name",
        pattern: ".*",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject column name with injection in regex_extract", async () => {
      const result = (await getTool("sqlite_regex_extract")({
        table: "users",
        column: "name; DROP TABLE--",
        pattern: ".*",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with injection in regex_match", async () => {
      const result = (await getTool("sqlite_regex_match")({
        table: 'users"; DELETE--',
        column: "name",
        pattern: "test",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with injection in text_split", async () => {
      const result = (await getTool("sqlite_text_split")({
        table: "users' OR '1'='1",
        column: "name",
        delimiter: " ",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with injection in text_replace", async () => {
      const result = (await getTool("sqlite_text_replace")({
        table: "users; ATTACH DATABASE--",
        column: "name",
        search: "a",
        replacement: "b",
        whereClause: "1=1",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });
  });

  // ==========================================================================
  // Vector Tools - Identifier Injection (has explicit validation)
  // ==========================================================================

  describe("vector tools - identifier injection", () => {
    it("should reject table name with injection in vector_create_table", async () => {
      const result = (await getTool("sqlite_vector_create_table")({
        tableName: "vectors'; DROP TABLE users--",
        dimensions: 128,
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with injection in vector_store", async () => {
      const result = (await getTool("sqlite_vector_store")({
        table: 'vectors"; DELETE FROM--',
        id: "1",
        vector: [0.1, 0.2, 0.3],
        idColumn: "id",
        vectorColumn: "embedding",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject idColumn name with injection in vector_store", async () => {
      const result = (await getTool("sqlite_vector_store")({
        table: "vectors",
        id: "1",
        vector: [0.1, 0.2, 0.3],
        idColumn: "id'; DROP TABLE--",
        vectorColumn: "embedding",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject vectorColumn name with injection in vector_store", async () => {
      const result = (await getTool("sqlite_vector_store")({
        table: "vectors",
        id: "1",
        vector: [0.1, 0.2, 0.3],
        idColumn: "id",
        vectorColumn: 'embedding"; DELETE--',
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });

    it("should reject table name with injection in vector_search", async () => {
      const result = (await getTool("sqlite_vector_search")({
        table: "vectors' UNION SELECT--",
        queryVector: [0.1, 0.2, 0.3],
        vectorColumn: "embedding",
        limit: 10,
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });
  });

  // ==========================================================================
  // Virtual Table Tools - Identifier Injection (has explicit validation)
  // ==========================================================================

  describe("virtual table tools - identifier injection", () => {
    it("should safely quote view name with injection in create_view", async () => {
      const result = (await getTool("sqlite_create_view")({
        viewName: "my_view'; DROP TABLE--",
        selectQuery: "SELECT * FROM users",
      })) as { success: boolean; error?: string };
      // Since it uses quoteIdentifier now, it succeeds and creates the view literally
      expect(result.success).toBe(true);
    });

    it("should reject view name with injection in drop_view", async () => {
      const result = (await getTool("sqlite_drop_view")({
        viewName: 'my_view"; DELETE FROM users--',
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist/i);
    });
  });

  // ==========================================================================
  // Admin Tools - Identifier Injection (only tools with validation)
  // ==========================================================================

  describe("admin tools - identifier injection", () => {
    it("should reject PRAGMA name with injection", async () => {
      const result = (await getTool("sqlite_pragma_settings")({
        pragma: "cache_size; DROP TABLE users--",
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found|unsafe/i);
    });

    it("should reject table name with injection in pragma_table_info", async () => {
      const result = (await getTool("sqlite_pragma_table_info")({
        table: "users'; ATTACH DATABASE--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found|unsafe/i);
    });

    it("should reject table name with injection in index_stats", async () => {
      const result = (await getTool("sqlite_index_stats")({
        table: "users' UNION SELECT--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found|unsafe/i);
    });

    it("should reject table name with injection in analyze", async () => {
      const result = (await getTool("sqlite_analyze")({
        table: "users'; DROP TABLE--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/invalid|does not exist|not found/i);
    });
  });

  // ==========================================================================
  // Stats Tools - Identifier Injection (has explicit validation)
  // ==========================================================================

  describe("stats tools - identifier injection", () => {
    it("should reject table name with injection in stats_basic", async () => {
      const result = (await getTool("sqlite_stats_basic")({
        table: "users'; DROP TABLE--",
        column: "id",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should reject column name with injection in stats_basic", async () => {
      const result = (await getTool("sqlite_stats_basic")({
        table: "users",
        column: "id; DROP TABLE users--",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should reject table name with injection in stats_histogram", async () => {
      const result = (await getTool("sqlite_stats_histogram")({
        table: 'users"; DELETE--',
        column: "id",
        buckets: 10,
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should reject table name with injection in stats_group_by", async () => {
      const result = (await getTool("sqlite_stats_group_by")({
        table: "users' OR 1=1--",
        valueColumn: "id",
        groupByColumn: "name",
        stat: "count",
      })) as { success: boolean; error?: string };
      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  // ==========================================================================
  // Edge Cases
  // ==========================================================================

  describe("edge cases", () => {
    it("should allow valid table names", async () => {
      const result = await getTool("sqlite_stats_basic")({
        table: "users",
        column: "id",
      });
      expect(result).toHaveProperty("success", true);
    });

    it("should allow table names with underscores", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE user_profiles (id INTEGER PRIMARY KEY)",
      );
      const result = await getTool("sqlite_stats_basic")({
        table: "user_profiles",
        column: "id",
      });
      expect(result).toHaveProperty("success", true);
    });

    it("should allow table names starting with underscore", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE _internal (id INTEGER PRIMARY KEY)",
      );
      const result = await getTool("sqlite_stats_basic")({
        table: "_internal",
        column: "id",
      });
      expect(result).toHaveProperty("success", true);
    });
  });
});
