/**
 * JSON Operations Tools Tests - Mutations
 *
 * Tests for SQLite JSON1 mutation tools:
 * set, remove, array_append.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Mutations", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    setJsonbSupported(true);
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

  describe("sqlite_json_set", () => {
    it("should set a value at path", async () => {
      const result = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.status",
        value: "active",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      // Verify
      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.status') as status FROM json_docs WHERE id = 1",
      );
      expect(check.rows?.[0]?.status).toBe("active");
    });

    it("should update existing value", async () => {
      const result = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.age",
        value: 31,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);

      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.age') as age FROM json_docs WHERE id = 1",
      );
      expect(check.rows?.[0]?.age).toBe(31);
    });

    it("should initialize NULL, empty string, and empty blob rows without converting TEXT column to BLOB", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE json_nulls (
          id INTEGER PRIMARY KEY,
          doc TEXT NOT NULL DEFAULT ''
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO json_nulls (id, doc) VALUES (1, ''), (2, X''), (3, '{bad json')
      `);

      const res = (await tools.get("sqlite_json_set")?.({
        table: "json_nulls",
        column: "doc",
        path: "$.initialized",
        value: true,
      })) as { success: boolean; rowsAffected: number };
      expect(res.success).toBe(true);
      expect(res.rowsAffected).toBe(3);

      const check = await adapter.executeReadQuery(
        "SELECT id, doc, typeof(doc) as t FROM json_nulls ORDER BY id",
      );
      expect(check.rows?.[0]).toEqual({
        id: 1,
        doc: '{"initialized":true}',
        t: "text",
      });
      expect(check.rows?.[1]).toEqual({
        id: 2,
        doc: '{"initialized":true}',
        t: "text",
      });
      expect(check.rows?.[2]).toEqual({
        id: 3,
        doc: "{bad json",
        t: "text",
      });
    });

    it("should preserve corrupt JSONB blobs without crashing UPDATE", async () => {
      await adapter.executeWriteQuery(
        "INSERT INTO json_docs (id, data) VALUES (4, X'CC04FFFFFFFF')",
      );

      const res = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.safe",
        value: 1,
      })) as { success: boolean; rowsAffected: number };
      expect(res.success).toBe(true);
      expect(res.rowsAffected).toBe(4);

      const check = await adapter.executeReadQuery(
        "SELECT typeof(data) as t, hex(data) as h FROM json_docs WHERE id = 4",
      );
      expect(check.rows?.[0]).toEqual({ t: "blob", h: "CC04FFFFFFFF" });
    });

    it("should support unquoted dotted/leading-dot identifiers and table-qualified columns", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.json_p6" (
          "my.id" INTEGER PRIMARY KEY,
          "my.doc" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.json_p6" ("my.id", "my.doc") VALUES (1, '{"x": 1}')
      `);

      const res = (await tools.get("sqlite_json_set")?.({
        table: "dot.json_p6",
        column: "my.doc",
        path: "$.y",
        value: 2,
        conditions: { "my.id": 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(res.success).toBe(true);
      expect(res.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        'SELECT json_extract("my.doc", \'$.y\') as y FROM "dot.json_p6" WHERE "my.id" = 1',
      );
      expect(check.rows?.[0]?.y).toBe(2);
    });

    it("should reject wildcard [*] and negative index $[-1] paths even when 0 rows match", async () => {
      const wildRes = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
        value: "x",
        conditions: { id: 999 },
      })) as { success: boolean; code: string };
      expect(wildRes.success).toBe(false);
      expect(wildRes.code).toBe("INVALID_JSON_PATH");

      const negRes = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[-1]",
        value: "x",
        conditions: { id: 999 },
      })) as { success: boolean; code: string };
      expect(negRes.success).toBe(false);
      expect(negRes.code).toBe("INVALID_JSON_PATH");

      // Should allow $[#-1] and quoted "$."*"
      const validHashRes = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        sets: [
          { path: "$.tags[#-1]", value: "last" },
          { path: '$."*".a', value: 42 },
        ],
        conditions: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(validHashRes.success).toBe(true);
      expect(validHashRes.rowsAffected).toBe(1);
    });

    it("should enforce OCC _version column protection and expectedVersion validation", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE json_ver (
          id INTEGER PRIMARY KEY,
          data TEXT,
          _version INTEGER NOT NULL DEFAULT 1
        )
      `);
      await adapter.executeWriteQuery(
        `INSERT INTO json_ver (id, data, _version) VALUES (1, '{"a":1}', 1)`,
      );

      // Direct modification of _version blocked
      const directVer = (await tools.get("sqlite_json_set")?.({
        table: "json_ver",
        column: "_version",
        path: "$",
        value: 99,
        expectedVersion: 1,
      })) as { success: boolean; code: string };
      expect(directVer.success).toBe(false);
      expect(directVer.code).toBe("VALIDATION_ERROR");

      // Missing expectedVersion on versioned table -> CONFLICT_ERROR
      const missingVer = (await tools.get("sqlite_json_set")?.({
        table: "json_ver",
        column: "data",
        path: "$.a",
        value: 2,
        conditions: { id: 1 },
      })) as { success: boolean; code: string };
      expect(missingVer.success).toBe(false);
      expect(missingVer.code).toBe("CONFLICT_ERROR");

      // Float / 0 / hex expectedVersion -> VALIDATION_ERROR
      for (const badVer of [0, -1, 1.5, "0x10", Number.MAX_SAFE_INTEGER]) {
        const badRes = (await tools.get("sqlite_json_set")?.({
          table: "json_ver",
          column: "data",
          path: "$.a",
          value: 2,
          conditions: { id: 1 },
          expectedVersion: badVer,
        })) as { success: boolean; code: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("VALIDATION_ERROR");
      }

      // Valid expectedVersion updates and increments _version
      const okVer = (await tools.get("sqlite_json_set")?.({
        table: "json_ver",
        column: "data",
        path: "$.a",
        value: 2,
        conditions: { id: 1 },
        expectedVersion: 1,
      })) as { success: boolean; rowsAffected: number };
      expect(okVer.success).toBe(true);
      expect(okVer.rowsAffected).toBe(1);
    });

    it("should support parameter aliases, sets object/map coercion, and reject empty conditions/whereClause", async () => {
      // $-keyed map for sets + aliases
      const mapRes = (await tools.get("sqlite_json_set")?.({
        tableName: "json_docs",
        col: "data",
        updates: { "$.a": 10, "$.b": 20 },
        where: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(mapRes.success).toBe(true);
      expect(mapRes.rowsAffected).toBe(1);

      // Empty conditions array or whitespace whereClause rejected
      const emptyCond = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.a",
        value: 1,
        conditions: [],
      })) as { success: boolean; code: string };
      expect(emptyCond.success).toBe(false);
      expect(emptyCond.code).toBe("VALIDATION_ERROR");

      const emptyWhere = (await tools.get("sqlite_json_set")?.({
        table: "json_docs",
        column: "data",
        path: "$.a",
        value: 1,
        whereClause: "   ",
      })) as { success: boolean; code: string };
      expect(emptyWhere.success).toBe(false);
      expect(emptyWhere.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_json_remove", () => {
    it("should remove a key from JSON", async () => {
      const result = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        path: "$.age",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      // Verify key is removed
      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.age') as age FROM json_docs WHERE id = 1",
      );
      expect(check.rows?.[0]?.age).toBeNull();
    });

    it("should preserve empty string, empty blob, NULL, and corrupt JSONB on NOT NULL columns without crashing", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE json_remove_edge (
          id INTEGER PRIMARY KEY,
          doc TEXT NOT NULL DEFAULT ''
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO json_remove_edge (id, doc) VALUES
        (1, ''),
        (2, X''),
        (3, '{invalid'),
        (4, X'CC04FFFFFFFF'),
        (5, '{"keep": 1, "drop": 2}')
      `);

      const res = (await tools.get("sqlite_json_remove")?.({
        table: "json_remove_edge",
        column: "doc",
        path: "$.drop",
      })) as { success: boolean; rowsAffected: number };

      expect(res.success).toBe(true);
      expect(res.rowsAffected).toBe(5);

      const check = await adapter.executeReadQuery(
        "SELECT id, doc, typeof(doc) as t, hex(doc) as h FROM json_remove_edge ORDER BY id",
      );
      expect(check.rows?.[0]).toMatchObject({ id: 1, doc: "", t: "text" });
      expect(check.rows?.[1]).toMatchObject({ id: 2, t: "blob", h: "" });
      expect(check.rows?.[2]).toMatchObject({
        id: 3,
        doc: "{invalid",
        t: "text",
      });
      expect(check.rows?.[3]).toMatchObject({
        id: 4,
        t: "blob",
        h: "CC04FFFFFFFF",
      });
      expect(check.rows?.[4]).toMatchObject({
        id: 5,
        doc: '{"keep":1}',
        t: "text",
      });
    });

    it("should reject wildcard [*] and negative index $[-1] paths and block _version modification", async () => {
      const wildRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
        conditions: { id: 999 },
      })) as { success: boolean; code: string };
      expect(wildRes.success).toBe(false);
      expect(wildRes.code).toBe("INVALID_JSON_PATH");

      const negRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        paths: ["$.tags[-1]"],
        conditions: { id: 999 },
      })) as { success: boolean; code: string };
      expect(negRes.success).toBe(false);
      expect(negRes.code).toBe("INVALID_JSON_PATH");

      await adapter.executeWriteQuery(`
        CREATE TABLE json_rem_ver (
          id INTEGER PRIMARY KEY,
          data TEXT,
          _version INTEGER NOT NULL DEFAULT 1
        )
      `);
      const verColRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_rem_ver",
        column: "_version",
        path: "$.x",
        expectedVersion: 1,
      })) as { success: boolean; code: string };
      expect(verColRes.success).toBe(false);
      expect(verColRes.code).toBe("VALIDATION_ERROR");
    });

    it("should support parameter aliases, paths string coercion, and dotted identifiers", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE ".lead_rem" (
          "row.id" INTEGER PRIMARY KEY,
          "doc.col" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO ".lead_rem" ("row.id", "doc.col") VALUES (1, '{"a": 1, "b": 2, "c": 3}')
      `);

      const res = (await tools.get("sqlite_json_remove")?.({
        tableName: ".lead_rem",
        col: "doc.col",
        keys: ["$.a", "$.b"],
        filter: { "row.id": 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(res.success).toBe(true);
      expect(res.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        'SELECT "doc.col" as d FROM ".lead_rem" WHERE "row.id" = 1',
      );
      expect(check.rows?.[0]?.d).toBe('{"c":3}');
    });
  });

  describe("Code Mode positional & alias bindings (sqlite.json.set / remove)", () => {
    it("should scope positional condition object in sqlite.json.set and sqlite.json.remove without mutating all rows", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "codemode-test",
        scopes: ["read", "write", "admin"],
      });
      const sqlite = api.createSandboxBindings() as {
        json: {
          set: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          put: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          remove: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          delete: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
        };
      };

      // 5th arg condition map on set: should only update row 1, NOT rows 2 and 3!
      const setRes = await sqlite.json.set(
        "json_docs",
        "data",
        "$.scoped",
        "only_row_1",
        { id: 1 },
      );
      expect(setRes.rowsAffected).toBe(1);

      const checkSet = await adapter.executeReadQuery(
        "SELECT id, json_extract(data, '$.scoped') as s FROM json_docs ORDER BY id",
      );
      expect(checkSet.rows).toEqual([
        { id: 1, s: "only_row_1" },
        { id: 2, s: null },
        { id: 3, s: null },
      ]);

      // Positional sets array on put: sqlite.json.put(table, col, setsArray, conditions)
      const putRes = await sqlite.json.put(
        "json_docs",
        "data",
        [
          { path: "$.multi1", value: 10 },
          { path: "$.multi2", value: { sets: "nested_value" } },
        ],
        { id: 2 },
      );
      expect(putRes.rowsAffected).toBe(1);

      // 4th arg condition map on remove: should only remove from row 1!
      const remRes = await sqlite.json.remove("json_docs", "data", "$.name", {
        id: 1,
      });
      expect(remRes.rowsAffected).toBe(1);

      const checkRem = await adapter.executeReadQuery(
        "SELECT id, json_extract(data, '$.name') as n FROM json_docs ORDER BY id",
      );
      expect(checkRem.rows).toEqual([
        { id: 1, n: null },
        { id: 2, n: "Bob" },
        { id: 3, n: "Charlie" },
      ]);

      // Positional paths array on delete: sqlite.json.delete(table, col, pathsArray, conditions)
      const delRes = await sqlite.json.delete(
        "json_docs",
        "data",
        ["$.multi1", "$.multi2"],
        { id: 2 },
      );
      expect(delRes.rowsAffected).toBe(1);
    });
  });

  describe("sqlite_json_array_append", () => {
    it("should append value to array", async () => {
      const result = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: "new",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      // Verify
      const check = await adapter.executeReadQuery(
        "SELECT json_array_length(data, '$.tags') as len FROM json_docs WHERE id = 1",
      );
      expect(check.rows?.[0]?.len).toBe(3);
    });
  });
});
