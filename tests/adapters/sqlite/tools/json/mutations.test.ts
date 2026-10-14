/**
 * JSON Helper Tools Tests - Mutations
 *
 * Tests for SQLite JSON mutation tools:
 * insert, update, merge.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Mutation Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create a test table with JSON column
    await adapter.executeWriteQuery(`
      CREATE TABLE documents (
        id INTEGER PRIMARY KEY,
        data TEXT
      )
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

  describe("sqlite_json_insert", () => {
    it("should insert a new row with JSON data", async () => {
      const result = (await tools.get("sqlite_json_insert")?.({
        table: "documents",
        column: "data",
        data: { title: "New Document", count: 0 },
      })) as {
        success: boolean;
        message: string;
        rowsAffected: number;
        lastInsertRowid: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        `SELECT json_extract(data, '$.title') as title FROM documents WHERE id = ${result.lastInsertRowid}`,
      );
      expect(check.rows?.[0]?.title).toBe("New Document");
    });

    it("should reject missing data", async () => {
      const result = (await tools.get("sqlite_json_insert")?.({
        table: "documents",
        column: "data",
      })) as {
        success: boolean;
        error: string;
        code: string;
      };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });

    it("should handle literal dotted table and column names and otherColumns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.json_tbl" (id INTEGER PRIMARY KEY, "my.doc" TEXT, "my.extra" TEXT)`,
      );

      const result = (await tools.get("sqlite_json_insert")?.({
        table: "dot.json_tbl",
        column: "my.doc",
        data: { title: "Dotted" },
        otherColumns: { "my.extra": "extra_val" },
      })) as {
        success: boolean;
        rowsAffected: number;
        lastInsertRowid: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        `SELECT json_extract("my.doc", '$.title') as title, "my.extra" as extra FROM "dot.json_tbl" WHERE id = ${result.lastInsertRowid}`,
      );
      expect(check.rows?.[0]?.title).toBe("Dotted");
      expect(check.rows?.[0]?.extra).toBe("extra_val");
    });

    it("should fall back to json() on STRICT tables with TEXT columns or json_valid() CHECK constraints", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE strict_json_docs (id INTEGER PRIMARY KEY, doc TEXT CHECK(json_valid(doc))) STRICT`,
      );

      const result = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_docs",
        column: "doc",
        data: { strict: true, count: 5 },
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        `SELECT json_extract(doc, '$.strict') as s FROM strict_json_docs`,
      );
      expect(check.rows?.[0]?.s).toBe(1);
    });

    it("should reject duplicate columns in otherColumns and manual _version overrides", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE doc_extra (id INTEGER PRIMARY KEY, data TEXT, extra TEXT, _version INTEGER DEFAULT 1)`,
      );

      const dupResult = (await tools.get("sqlite_json_insert")?.({
        table: "doc_extra",
        column: "data",
        data: { a: 1 },
        otherColumns: { extra: "one", EXTRA: "two" },
      })) as { success: boolean; code: string };
      expect(dupResult.success).toBe(false);
      expect(dupResult.code).toBe("VALIDATION_ERROR");

      const quotedMainDup = (await tools.get("sqlite_json_insert")?.({
        table: "doc_extra",
        column: "data",
        data: { a: 1 },
        otherColumns: { '"data"': "dup" },
      })) as { success: boolean; code: string };
      expect(quotedMainDup.success).toBe(false);
      expect(quotedMainDup.code).toBe("VALIDATION_ERROR");

      const verResult = (await tools.get("sqlite_json_insert")?.({
        table: "doc_extra",
        column: "data",
        data: { a: 1 },
        otherColumns: { _version: 99 },
      })) as { success: boolean; code: string };
      expect(verResult.success).toBe(false);
      expect(verResult.code).toBe("VALIDATION_ERROR");
    });

    it("should normalize Date and Buffer values in otherColumns and reject invalid Dates or Buffers", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE doc_types (id INTEGER PRIMARY KEY, data TEXT, created_at TEXT, raw_blob BLOB)`,
      );

      const validDate = new Date("2026-01-15T00:00:00.000Z");
      const okRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: true },
        otherColumns: {
          created_at: validDate,
          raw_blob: { type: "Buffer", data: [1, 2, 3] },
        },
      })) as { success: boolean; rowsAffected: number };
      expect(okRes.success).toBe(true);

      const badDateRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: false },
        otherColumns: { created_at: new Date("invalid") },
      })) as { success: boolean; code: string };
      expect(badDateRes.success).toBe(false);
      expect(badDateRes.code).toBe("VALIDATION_ERROR");

      const badBufRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: false },
        otherColumns: { raw_blob: { type: "Buffer", data: [999, -1] } },
      })) as { success: boolean; code: string };
      expect(badBufRes.success).toBe(false);
      expect(badBufRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_json_update", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (1, '{"title": "Old", "count": 0}')`,
      );
    });

    it("should update a string value at JSON path", async () => {
      const result = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "New Title",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        message: string;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.title') as title FROM documents WHERE id = 1",
      );
      expect(check.rows?.[0]?.title).toBe("New Title");
    });

    it("should update a numeric value", async () => {
      const result = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.count",
        value: 42,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);

      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.count') as count FROM documents WHERE id = 1",
      );
      expect(check.rows?.[0]?.count).toBe(42);
    });

    it("should reject paths not starting with $", async () => {
      const result = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "title",
        value: "Bad",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON path must start with $");
    });

    it("should not fail when another row contains malformed JSON", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (2, '{not valid json')`,
      );

      const result = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "Updated Safely",
        conditions: { id: 1 },
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.title') as title FROM documents WHERE id = 1",
      );
      expect(check.rows?.[0]?.title).toBe("Updated Safely");
    });

    it("should reject empty whereClause, empty conditions, and non-integer expectedVersion", async () => {
      const emptyWhere = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "X",
        whereClause: "   ",
      })) as { success: boolean; code: string };
      expect(emptyWhere.success).toBe(false);
      expect(emptyWhere.code).toBe("VALIDATION_ERROR");

      const emptyCond = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "X",
        conditions: [],
      })) as { success: boolean; code: string };
      expect(emptyCond.success).toBe(false);
      expect(emptyCond.code).toBe("VALIDATION_ERROR");

      const floatVer = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "X",
        expectedVersion: 1.5,
      })) as { success: boolean; code: string };
      expect(floatVer.success).toBe(false);
      expect(floatVer.code).toBe("VALIDATION_ERROR");

      const hexVer = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: "X",
        expectedVersion: "0x02",
      })) as { success: boolean; code: string };
      expect(hexVer.success).toBe(false);
      expect(hexVer.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_json_merge", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (1, '{"name": "Product", "price": 50}')`,
      );
    });

    it("should merge JSON data", async () => {
      const result = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { price: 75, inStock: true },
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        message: string;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT data FROM documents WHERE id = 1",
      );
      const parsed = JSON.parse(check.rows?.[0]?.data as string);
      expect(parsed.price).toBe(75);
      expect(parsed.inStock).toBe(true);
      expect(parsed.name).toBe("Product"); // unchanged
    });
  });
});
