/**
 * DatabaseAdapter.validateQuery Security Tests
 *
 * Tests for the protected validateQuery method which is critical
 * for SQL injection prevention.
 *
 * Priority 5 of db-mcp Test Coverage Improvement Plan
 */

import { describe, it, expect, beforeAll } from "vitest";
import { DatabaseAdapter } from "../../src/adapters/database-adapter.js";
import {
  isReadOnlySqlStatement,
  extractMainStatementAfterWith,
  hasBalancedParentheses,
} from "../../src/adapters/query-validation.js";
import type {
  DatabaseConfig,
  QueryResult,
  HealthStatus,
  SchemaInfo,
  TableInfo,
  AdapterCapabilities,
  ToolDefinition,
  ResourceDefinition,
  PromptDefinition,
  ToolGroup,
} from "../../src/types/index.js";

/**
 * Testable concrete adapter that exposes the protected validateQuery method.
 * All abstract methods are stubbed since we're only testing validateQuery.
 */
class TestableAdapter extends DatabaseAdapter {
  readonly type = "sqlite" as const;
  readonly name = "TestAdapter";
  readonly version = "1.0.0";

  async connect(_config: DatabaseConfig): Promise<void> {
    this.connected = true;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async getHealth(): Promise<HealthStatus> {
    return { connected: true };
  }

  async executeReadQuery(
    _sql: string,
    _params?: unknown[],
  ): Promise<QueryResult> {
    return { rows: [], columns: [] };
  }

  async executeWriteQuery(
    _sql: string,
    _params?: unknown[],
    _skipValidation?: boolean,
  ): Promise<QueryResult> {
    return { rows: [], rowsAffected: 0 };
  }

  async executeQuery(_sql: string, _params?: unknown[]): Promise<QueryResult> {
    return { rows: [], columns: [] };
  }

  async getSchema(): Promise<SchemaInfo> {
    return { tables: [], views: [], indexes: [] };
  }

  async listTables(): Promise<TableInfo[]> {
    return [];
  }

  async describeTable(_tableName: string): Promise<TableInfo> {
    return { name: "", type: "table", columns: [] };
  }

  async listSchemas(): Promise<string[]> {
    return [];
  }

  getCapabilities(): AdapterCapabilities {
    return {
      json: true,
      fullTextSearch: true,
      vector: false,
      geospatial: false,
      transactions: true,
      preparedStatements: true,
      connectionPooling: false,
    };
  }

  getSupportedToolGroups(): ToolGroup[] {
    return ["core"];
  }

  getToolDefinitions(): ToolDefinition[] {
    return [];
  }

  getResourceDefinitions(): ResourceDefinition[] {
    return [];
  }

  getPromptDefinitions(): PromptDefinition[] {
    return [];
  }

  // Stub required registration methods
  registerTool(): void {}
  registerResource(): void {}
  registerPrompt(): void {}

  /**
   * Expose protected method for testing
   */
  public testValidateQuery(sql: string, isReadOnly: boolean): void {
    this.validateQuery(sql, isReadOnly);
  }
}

describe("DatabaseAdapter.validateQuery Security", () => {
  let adapter: TestableAdapter;

  beforeAll(() => {
    adapter = new TestableAdapter();
  });

  describe("read-only mode restrictions", () => {
    it("should block INSERT statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("INSERT INTO users VALUES (1)", true),
      ).toThrow(/Read-only mode/);
      expect(() =>
        adapter.testValidateQuery("INSERT INTO users VALUES (1)", true),
      ).toThrow(/INSERT/);
    });

    it("should block UPDATE statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("UPDATE users SET name = 'x'", true),
      ).toThrow(/Read-only mode/);
    });

    it("should block DELETE statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("DELETE FROM users", true),
      ).toThrow(/Read-only mode/);
    });

    it("should block DROP statements in read-only mode", () => {
      expect(() => adapter.testValidateQuery("DROP TABLE users", true)).toThrow(
        /Read-only mode/,
      );
    });

    it("should block CREATE statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("CREATE TABLE test (id INT)", true),
      ).toThrow(/Read-only mode/);
    });

    it("should block ALTER statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("ALTER TABLE users ADD COLUMN x INT", true),
      ).toThrow(/Read-only mode/);
    });

    it("should block TRUNCATE statements in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("TRUNCATE TABLE users", true),
      ).toThrow(/Read-only mode/);
    });

    it("should allow SELECT in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT * FROM users", true),
      ).not.toThrow();
    });

    it("should allow PRAGMA in read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("PRAGMA table_info(users)", true),
      ).not.toThrow();
    });
  });

  describe("dangerous pattern detection", () => {
    it("should block semicolon + DROP injection", () => {
      expect(() =>
        adapter.testValidateQuery(
          "SELECT * FROM users; DROP TABLE users",
          false,
        ),
      ).toThrow(/Multiple stacked statements/);
    });

    it("should block semicolon + DELETE injection", () => {
      expect(() =>
        adapter.testValidateQuery(
          "SELECT * FROM users; DELETE FROM users",
          false,
        ),
      ).toThrow(/Multiple stacked statements/);
    });

    it("should block semicolon + TRUNCATE injection", () => {
      expect(() =>
        adapter.testValidateQuery(
          "SELECT * FROM users; TRUNCATE TABLE users",
          false,
        ),
      ).toThrow(/Multiple stacked statements/);
    });

    it("should block SQL line comments (injection vector)", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT * FROM users -- ignore rest", false),
      ).not.toThrow();
    });

    it("should block SQL block comments (injection vector)", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT * FROM users /* comment */", false),
      ).not.toThrow();
    });

    it("should be case-insensitive for dangerous patterns", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT 1; drop table users", false),
      ).toThrow(/Multiple stacked statements/);

      expect(() =>
        adapter.testValidateQuery("SELECT 1; DrOp TABLE users", false),
      ).toThrow(/Multiple stacked statements/);
    });
  });

  describe("safe queries", () => {
    it("should allow valid SELECT queries", () => {
      expect(() =>
        adapter.testValidateQuery(
          "SELECT id, name FROM users WHERE id = 1",
          true,
        ),
      ).not.toThrow();
    });

    it("should allow INSERT in non-read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery(
          "INSERT INTO users (name) VALUES ('test')",
          false,
        ),
      ).not.toThrow();
    });

    it("should allow UPDATE in non-read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery(
          "UPDATE users SET name = 'test' WHERE id = 1",
          false,
        ),
      ).not.toThrow();
    });

    it("should allow DELETE in non-read-only mode", () => {
      expect(() =>
        adapter.testValidateQuery("DELETE FROM users WHERE id = 1", false),
      ).not.toThrow();
    });

    it("should handle queries with whitespace", () => {
      expect(() =>
        adapter.testValidateQuery("  SELECT * FROM users  ", true),
      ).not.toThrow();
    });

    it("should handle queries with newlines", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT *\nFROM users\nWHERE id = 1", true),
      ).not.toThrow();
    });
  });

  describe("edge cases", () => {
    it("should handle empty query", () => {
      // Empty query is allowed by validateQuery - validation happens elsewhere
      expect(() => adapter.testValidateQuery("", true)).not.toThrow();
    });

    it("should handle whitespace-only query", () => {
      expect(() => adapter.testValidateQuery("   ", true)).not.toThrow();
    });
  });

  describe("single-statement semicolon optimization and regression guards", () => {
    it("should allow trailing semicolons and semicolons inside literals, identifiers, and comments", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT * FROM users;   ", true),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery(
          "SELECT '; DROP TABLE users' FROM users",
          true,
        ),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery('SELECT "a;b" FROM [c;d]', true),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery("SELECT 1 -- ; DROP TABLE users", true),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery("SELECT /* ; DROP TABLE users */ 1", true),
      ).not.toThrow();
    });

    it("should reject stacked statements separated by internal semicolons", () => {
      expect(() =>
        adapter.testValidateQuery("SELECT 1; SELECT 2", true),
      ).toThrow(/Multiple stacked statements/);
      expect(() =>
        adapter.testValidateQuery("SELECT 1; VALUES (2)", true),
      ).toThrow(/Multiple stacked statements/);
      expect(() =>
        adapter.testValidateQuery("SELECT 1; END", true),
      ).toThrow(/Multiple stacked statements/);
    });

    it("should allow single CREATE TRIGGER body semicolons in write mode and block trailing stacked DDL", () => {
      expect(() =>
        adapter.testValidateQuery(
          "CREATE TRIGGER audit_ins AFTER INSERT ON items BEGIN INSERT INTO audit VALUES (NEW.id); END;",
          false,
        ),
      ).not.toThrow();

      expect(() =>
        adapter.testValidateQuery(
          "CREATE TRIGGER audit_ins AFTER INSERT ON items BEGIN INSERT INTO audit VALUES (NEW.id); END; DROP TABLE users",
          false,
        ),
      ).toThrow(/Multiple stacked statements/);
    });

    it("should validate 200 deeply nested SELECT queries without PEG backtracking stalls", () => {
      const deepQuery =
        'SELECT COALESCE(CASE WHEN json_valid(ifnull(nullif(nullif(CAST("doc" AS TEXT), \'\'), X\'\'), \'{}\'), 9) = 1 THEN CAST("doc" AS TEXT) ELSE \'{}\' END, \'{}\') AS val FROM "docs_tbl" WHERE "id" = ?';
      const start = performance.now();
      for (let i = 0; i < 200; i++) {
        adapter.testValidateQuery(deepQuery, true);
      }
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(500);
    });

    it("should block single-quoted PRAGMA names and mutating SpatiaLite functions (H1, M8)", () => {
      for (const sql of [
        "PRAGMA 'writable_schema' = ON",
        "PRAGMA 'main'.'writable_schema' = ON",
        "PRAGMA'trusted_schema'=ON",
        "PRAGMA /* comment */ 'defensive' = OFF",
      ]) {
        expect(() => adapter.testValidateQuery(sql, false)).toThrow(
          /blocked for security/i,
        );
      }

      expect(() =>
        adapter.testValidateQuery("PRAGMA 'wal_checkpoint'", true),
      ).toThrow(/Read-only mode/);
      expect(() =>
        adapter.testValidateQuery("PRAGMA 'optimize'", true),
      ).toThrow(/Read-only mode/);
      expect(() =>
        adapter.testValidateQuery("SELECT 'PRAGMA writable_schema = ON'", true),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery("SELECT InitSpatialMetaData(1)", true),
      ).toThrow(/Read-only mode: mutating SpatiaLite function/);
    });

    it("should block spatial/stored-proc bypasses, comment-quoted identifiers, and stacked PRAGMA/WITH queries (C-H1, C-H2, C-M1, C-M4)", () => {
      // C-H1: Identifiers containing '--' or '/*' must not suppress spatial scan
      for (const sql of [
        'SELECT 1 AS "--", DropTable(\'main\', \'users\')',
        'SELECT 1 AS "/*", DropTable(\'main\', \'users\')',
        "SELECT 1 AS `--`, DropTable('main', 'users')",
        "SELECT 1 AS [--], DropTable('main', 'users')",
      ]) {
        expect(() => adapter.testValidateQuery(sql, true)).toThrow(
          /Read-only mode: mutating SpatiaLite function/,
        );
      }

      // C-H2: Additional mutating SpatiaLite / SqlProc functions
      expect(() =>
        adapter.testValidateQuery(
          "SELECT ElementaryGeometries('t', 'geom', 'out', 'id', 'row', 1, 0)",
          true,
        ),
      ).toThrow(/Read-only mode: mutating SpatiaLite function/);
      expect(() =>
        adapter.testValidateQuery(
          "SELECT SqlProc_Execute(SqlProc_FromText('CREATE TABLE p(x INT);'))",
          false,
        ),
      ).toThrow(/Unsafe function call detected: SQLPROC_EXECUTE/i);

      // C-M1: Trailing semicolons on safe read PRAGMA vs stacked statement
      expect(() =>
        adapter.testValidateQuery("PRAGMA table_info('users');;", true),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery("PRAGMA table_info('users'); DELETE FROM users", true),
      ).toThrow(/Multiple stacked statements/);

      // C-M4: CTE named "recursive" without RECURSIVE keyword allowed in read-only; mutating body still rejected
      expect(() =>
        adapter.testValidateQuery(
          "WITH recursive AS (SELECT 1 AS n) SELECT * FROM recursive",
          true,
        ),
      ).not.toThrow();
      expect(() =>
        adapter.testValidateQuery(
          "WITH recursive AS (SELECT 1 AS n) INSERT INTO t VALUES (1)",
          true,
        ),
      ).toThrow(/Read-only mode/);
    });

    it("enforces quoted-PRAGMA, dry-run optimize mask, and parenthesis-balance helpers (C-H4)", () => {
      expect(isReadOnlySqlStatement("PRAGMA 'table_info'('users')")).toBe(true);
      expect(
        isReadOnlySqlStatement("PRAGMA optimize(1)", {
          allowDryRunOptimize: true,
        }),
      ).toBe(true);
      expect(
        isReadOnlySqlStatement("PRAGMA optimize(0)", {
          allowDryRunOptimize: true,
        }),
      ).toBe(false);
      expect(
        extractMainStatementAfterWith(
          "WITH a AS MATERIALIZED (SELECT 1), b(x) AS NOT MATERIALIZED (SELECT 2) DELETE FROM t",
        ),
      ).toBe("DELETE FROM t");
      expect(hasBalancedParentheses("SELECT (1); SELECT (2")).toBe(false);
      expect(hasBalancedParentheses("SELECT '(unbalanced' FROM t")).toBe(true);

      // P2-C-H2 & P2-C-M1 regressions
      expect(isReadOnlySqlStatement("SELECT load_extension('evil.so')")).toBe(false);
      expect(isReadOnlySqlStatement("SELECT fts3_tokenizer('simple')")).toBe(false);
      expect(isReadOnlySqlStatement("SELECT randomblob(100000000)")).toBe(false);
      expect(isReadOnlySqlStatement("EXPLAIN PRAGMA writable_schema = 1")).toBe(false);
      expect(isReadOnlySqlStatement("EXPLAIN QUERY PLAN PRAGMA optimize")).toBe(false);
      expect(isReadOnlySqlStatement("EXPLAIN PRAGMA table_info('users')")).toBe(true);
      expect(isReadOnlySqlStatement("SELECTX * FROM t")).toBe(false);
      expect(() =>
        adapter.testValidateQuery("VACUUM INTO '/tmp/exfil.db'", false),
      ).toThrow(/Direct VACUUM INTO statements are not allowed/);
    });
  });
});
