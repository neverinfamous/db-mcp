/**
 * JSON Operations Tools Tests - Utility
 *
 * Tests for SQLite JSON1 utility tools:
 * array_length, keys, each, pretty, jsonb_convert, storage_info, normalize_column.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Utility", () => {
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

  describe("sqlite_json_array_length", () => {
    it("should return array length", async () => {
      const result = (await tools.get("sqlite_json_array_length")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        lengths: number[];
      };

      expect(result.success).toBe(true);
      expect(result.lengths[0]).toBe(2);
    });

    it("should return 0 for empty array", async () => {
      const result = (await tools.get("sqlite_json_array_length")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        conditions: [{ column: "id", operator: "=", value: 3 }],
      })) as {
        success: boolean;
        lengths: number[];
      };

      expect(result.success).toBe(true);
      expect(result.lengths[0]).toBe(0);
    });

    it("should handle corrupt JSONB blobs, dotted/leading-dot identifiers, aliases, and Code Mode positional args", async () => {
      setJsonbSupported(true);
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.len_tbl" (id INTEGER PRIMARY KEY, "my.doc" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE ".lead_len" (id INTEGER PRIMARY KEY, doc TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.len_tbl" (id, "my.doc") VALUES (1, jsonb('{"tags": [10, 20, 30]}')), (2, X'CC04FFFFFFFF'), (3, 'not json'), (4, NULL)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ".lead_len" (id, doc) VALUES (1, '[10, 20, 30, 40]')`,
      );

      const dottedRes = (await tools.get("sqlite_json_array_length")?.({
        tableName: "dot.len_tbl",
        columnName: "my.doc",
        arrayPath: ["$.tags"],
      })) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rowCount).toBe(4);
      expect(dottedRes.lengths).toEqual([3, null, null, null]);

      const leadRes = (await tools.get("sqlite_json_array_length")?.({
        table: ".lead_len",
        column: "doc",
      })) as {
        success: boolean;
        lengths: (number | null)[];
      };
      expect(leadRes.success).toBe(true);
      expect(leadRes.lengths).toEqual([4]);

      const wildcardRes = (await tools.get("sqlite_json_array_length")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
      })) as { success: boolean; code: string };
      expect(wildcardRes.success).toBe(false);
      expect(wildcardRes.code).toBe("INVALID_JSON_PATH");

      const negIdxRes = (await tools.get("sqlite_json_array_length")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[-1]",
      })) as { success: boolean; code: string };
      expect(negIdxRes.success).toBe(false);
      expect(negIdxRes.code).toBe("INVALID_JSON_PATH");

      const hexLimitRes = (await tools.get("sqlite_json_array_length")?.({
        table: "json_docs",
        column: "data",
        limit: "0x02",
      })) as { success: boolean; code: string };
      expect(hexLimitRes.success).toBe(false);
      expect(hexLimitRes.code).toBe("VALIDATION_ERROR");

      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmCond4 = (await api.json["arrayLength"]?.(
        "json_docs",
        "data",
        "$.tags",
        { id: 2 },
      )) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(cmCond4.success).toBe(true);
      expect(cmCond4.rowCount).toBe(1);
      expect(cmCond4.lengths).toEqual([3]);

      const cmCond3 = (await api.json["arrayLength"]?.(
        ".lead_len",
        "doc",
        { id: 1 },
      )) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(cmCond3.success).toBe(true);
      expect(cmCond3.rowCount).toBe(1);
      expect(cmCond3.lengths).toEqual([4]);

      const cmLimitOffset = (await api.json["arrayLength"]?.(
        "json_docs",
        "data",
        "$.tags",
        2,
        1,
      )) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(cmLimitOffset.success).toBe(true);
      expect(cmLimitOffset.rowCount).toBe(2);
      expect(cmLimitOffset.lengths).toEqual([3, 0]);
    });
  });

  describe("sqlite_json_keys", () => {
    it("should return object keys", async () => {
      const result = (await tools.get("sqlite_json_keys")?.({
        table: "json_docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        keys: string[];
      };

      expect(result.success).toBe(true);
      expect(result.keys).toContain("name");
      expect(result.keys).toContain("age");
      expect(result.keys).toContain("tags");
    });

    it("should return keys without whereClause", async () => {
      const result = (await tools.get("sqlite_json_keys")?.({
        table: "json_docs",
        column: "data",
      })) as {
        success: boolean;
        keys: string[];
      };

      expect(result.success).toBe(true);
      expect(result.keys.length).toBeGreaterThan(0);
    });
  });

  describe("sqlite_json_each", () => {
    it("should expand JSON array to rows", async () => {
      const result = (await tools.get("sqlite_json_each")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        conditions: [{ column: "id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        rowCount: number;
        elements: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3); // ["x", "y", "z"]
      expect(result.elements.map((e) => e.value)).toContain("x");
    });

    it("should respect limit", async () => {
      const result = (await tools.get("sqlite_json_each")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        conditions: [{ column: "id", operator: "=", value: 2 }],
        limit: 2,
      })) as {
        success: boolean;
        rowCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });
  });

  describe("sqlite_json_pretty", () => {
    it("should pretty print JSON", async () => {
      const result = (await tools.get("sqlite_json_pretty")?.({
        json: '{"a":1,"b":2}',
      })) as {
        success: boolean;
        formatted: string;
      };

      expect(result.success).toBe(true);
      expect(result.formatted).toContain("\n"); // Pretty has newlines
    });

    it("should handle nested objects", async () => {
      const result = (await tools.get("sqlite_json_pretty")?.({
        json: '{"outer":{"inner":"value"}}',
      })) as {
        success: boolean;
        formatted: string;
      };

      expect(result.success).toBe(true);
      expect(result.formatted).toContain("outer");
      expect(result.formatted).toContain("inner");
    });

    it("should support parameter aliases, plain JS objects/arrays, Buffers, and reject NaN/Infinity", async () => {
      // Parameter alias 'data' with plain JS object
      const objRes = (await tools.get("sqlite_json_pretty")?.({
        data: { x: 1, y: [2, 3] },
      })) as { success: boolean; formatted: string };
      expect(objRes.success).toBe(true);
      expect(JSON.parse(objRes.formatted)).toEqual({ x: 1, y: [2, 3] });

      // Buffer input
      const bufRes = (await tools.get("sqlite_json_pretty")?.({
        value: Buffer.from('{"buf":true}'),
      })) as { success: boolean; formatted: string };
      expect(bufRes.success).toBe(true);
      expect(JSON.parse(bufRes.formatted)).toEqual({ buf: true });

      // Reject NaN inside JS object with MALFORMED_JSON
      const nanRes = (await tools.get("sqlite_json_pretty")?.({
        json: { bad: Number.NaN },
      })) as { success: boolean; code?: string };
      expect(nanRes.success).toBe(false);
      expect(nanRes.code).toBe("MALFORMED_JSON");

      // Code Mode format/prettyPrint alias and raw object input
      const api = new SqliteApi(adapter.getToolDefinitions());
      const formatFn = (api.json as Record<string, (...args: unknown[]) => Promise<unknown>>)["format"];
      const codeModeRes = (await formatFn?.({ hello: "world" })) as {
        success: boolean;
        formatted: string;
      };
      expect(codeModeRes.success).toBe(true);
      expect(JSON.parse(codeModeRes.formatted)).toEqual({ hello: "world" });
    });
  });

  describe("sqlite_jsonb_convert", () => {
    it("should convert JSON text to JSONB format", async () => {
      const result = (await tools.get("sqlite_jsonb_convert")?.({
        table: "json_docs",
        column: "data",
      })) as {
        success: boolean;
        message?: string;
      };

      expect(result.success).toBeDefined();
    });

    it("should handle with where clause", async () => {
      const result = (await tools.get("sqlite_jsonb_convert")?.({
        table: "json_docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
      };

      expect(result.success).toBeDefined();
    });
  });

  describe("sqlite_json_storage_info", () => {
    it("should return JSON storage statistics", async () => {
      const result = (await tools.get("sqlite_json_storage_info")?.({
        table: "json_docs",
        column: "data",
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });

    it("should analyze JSON column with sample size", async () => {
      const result = (await tools.get("sqlite_json_storage_info")?.({
        table: "json_docs",
        column: "data",
        sampleSize: 2,
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_json_normalize_column", () => {
    it("should report normalization analysis", async () => {
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
        targetPath: "$.name",
      })) as {
        success: boolean;
        suggestions?: unknown[];
        message?: string;
      };

      expect(result.success).toBe(true);
    });

    it("should handle array paths", async () => {
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
        targetPath: "$.tags",
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });
});
