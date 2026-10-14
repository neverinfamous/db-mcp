/**
 * JSON Operations Tools Tests - Aggregation
 *
 * Tests for SQLite JSON1 aggregation tools:
 * group_array, group_object.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Aggregation", () => {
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
      CREATE TABLE json_docs (
        id INTEGER PRIMARY KEY,
        data TEXT
      )
    `);

    // Insert test data
    await adapter.executeWriteQuery(`
      INSERT INTO json_docs (id, data) VALUES 
      (1, '{"name": "Alice", "age": 30, "tags": ["a", "b"], "nested": {"key": "val"}}'),
      (2, '{"name": "Bob", "age": 25, "tags": ["x", "y", "z"], "nested": {"key": "other"}}'),
      (3, '{"name": "Charlie", "age": 35, "tags": []}')
    `);

    // Get tools as a map for easy access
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

  describe("sqlite_json_group_array", () => {
    it("should aggregate values into array", async () => {
      const result = (await tools.get("sqlite_json_group_array")?.({
        table: "json_docs",
        valueColumn: "id",
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rows.length).toBe(1);

      const arr = result.rows[0]?.array_result as unknown[];
      expect(arr).toContain(1);
      expect(arr).toContain(2);
      expect(arr).toContain(3);
    });

    it("should support dotted tables, _rowid_ columns, offset, and reject invalid expressions/groupBy", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.agg" (id INTEGER PRIMARY KEY, "my.val" TEXT, cat TEXT)
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.agg" VALUES (1, 'a', 'x'), (2, 'b', 'x'), (3, 'c', 'y')
      `);

      // Dotted table and dotted column + groupByColumn
      const dottedRes = (await tools.get("sqlite_json_group_array")?.({
        table: "dot.agg",
        valueColumn: "my.val",
        groupByColumn: "dot.agg.cat",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rows.length).toBe(2);

      // _rowid_ as valueColumn and groupByColumn
      const rowidRes = (await tools.get("sqlite_json_group_array")?.({
        table: "json_docs",
        valueColumn: "_rowid_",
        groupByColumn: "oid",
        limit: 2,
        offset: 1,
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(rowidRes.success).toBe(true);
      expect(rowidRes.rows.length).toBe(2);

      // Reject empty groupByColumn
      const emptyGroup = (await tools.get("sqlite_json_group_array")?.({
        table: "json_docs",
        valueColumn: "id",
        groupByColumn: "",
      })) as { success: boolean; code?: string };
      expect(emptyGroup.success).toBe(false);

      // Reject aggregate expression and unbalanced parens when allowExpressions=true
      const aggExpr = (await tools.get("sqlite_json_group_array")?.({
        table: "json_docs",
        valueColumn: "COUNT(*)",
        allowExpressions: true,
      })) as { success: boolean; code?: string };
      expect(aggExpr.success).toBe(false);

      const unbalExpr = (await tools.get("sqlite_json_group_array")?.({
        table: "json_docs",
        valueColumn: "json_extract(data, '$.name'",
        allowExpressions: true,
      })) as { success: boolean; code?: string };
      expect(unbalExpr.success).toBe(false);
    });
  });

  describe("sqlite_json_each", () => {
    it("should reject wildcard/negative/append paths, skip corrupt JSONB, and handle shadowed rowid on WITHOUT ROWID", async () => {
      // Wildcard, negative index, and append syntax rejected cleanly
      for (const badPath of ["$.tags[*]", "$.tags[-1]", "$.tags[#]"]) {
        const res = (await tools.get("sqlite_json_each")?.({
          table: "json_docs",
          column: "data",
          path: badPath,
        })) as { success: boolean; code?: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_JSON_PATH");
      }

      // Corrupt JSONB skipped and shadowed TEXT rowid on WITHOUT ROWID omitted from row_id
      await adapter.executeWriteQuery(`
        CREATE TABLE shadow_each (
          k TEXT PRIMARY KEY,
          rowid TEXT,
          doc BLOB
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO shadow_each VALUES ('k1', 'text-shadow', '{"a": 1}'), ('k2', 'text-shadow-2', X'CC04FFFFFFFF')
      `);

      const shadowRes = (await tools.get("sqlite_json_each")?.({
        table: "shadow_each",
        column: "doc",
      })) as {
        success: boolean;
        rowCount: number;
        elements: Record<string, unknown>[];
      };
      expect(shadowRes.success).toBe(true);
      expect(shadowRes.rowCount).toBe(1);
      expect(shadowRes.elements[0]?.row_id).toBeUndefined();
      expect(shadowRes.elements[0]?.key).toBe("a");
    });
  });

  describe("sqlite_json_group_object", () => {
    it("should create object from key-value columns", async () => {
      // Create a simple key-value table
      await adapter.executeWriteQuery(`
        CREATE TABLE settings (key TEXT, value TEXT)
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO settings (key, value) VALUES 
        ('theme', 'dark'),
        ('lang', 'en'),
        ('timezone', 'UTC')
      `);

      const result = (await tools.get("sqlite_json_group_object")?.({
        table: "settings",
        keyColumn: "key",
        valueColumn: "value",
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rows.length).toBe(1);

      const obj = result.rows[0]?.object_result as Record<string, unknown>;
      expect(obj.theme).toBe("dark");
      expect(obj.lang).toBe("en");
    });
  });
});
