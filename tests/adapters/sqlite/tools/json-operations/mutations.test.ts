/**
 * JSON Operations Tools Tests - Mutations
 *
 * Tests for SQLite JSON1 mutation tools:
 * set, remove, array_append.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Mutations", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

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
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = {
      scopes: ["read", "write", "admin"],
      isCodeMode: true,
    };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }
  });

  afterEach(async () => {
    setJsonbSupported(false);
    clearToolScopes();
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
      // Direct MCP rejects $-keyed object coercion for sets; Code Mode accepts it
      const directMapErr = (await tools.get("sqlite_json_set")?.({
        tableName: "json_docs",
        col: "data",
        updates: { "$.a": 10, "$.b": 20 },
        where: { id: 1 },
      })) as { success: boolean; code: string };
      expect(directMapErr.success).toBe(false);
      expect(directMapErr.code).toBe("VALIDATION_ERROR");

      const mapRes = (await codeModeTools.get("sqlite_json_set")?.({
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

    it("should support Set/Map sets, whitespace-padded paths, and attached-DB schema-first positional calls", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "codemode-p6-test",
        scopes: ["read", "write", "admin"],
      });
      const sqlite = api.createSandboxBindings() as {
        admin: {
          attach: (path: string, alias: string) => Promise<unknown>;
          detach: (alias: string) => Promise<unknown>;
        };
        json: {
          set: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          remove: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
        };
      };

      // Set & Map in options and positional for json.set, plus whitespace-padded paths
      const setOpt = await sqlite.json.set({
        table: "json_docs",
        column: "data",
        sets: new Set([{ path: "  $.fromSet  ", value: 111 }]),
        conditions: { id: 1 },
      });
      expect(setOpt.rowsAffected).toBe(1);

      const mapPos = await sqlite.json.set(
        "json_docs",
        "data",
        new Map([["  $.fromMap  ", 222]]),
        { id: 1 },
      );
      expect(mapPos.rowsAffected).toBe(1);

      // Set in options and positional for json.remove, plus whitespace-padded paths
      const remSetOpt = await sqlite.json.remove({
        table: "json_docs",
        column: "data",
        paths: new Set(["  $.fromSet  "]),
        conditions: { id: 1 },
      });
      expect(remSetOpt.rowsAffected).toBe(1);

      const remSetPos = await sqlite.json.remove(
        "json_docs",
        "data",
        new Set(["  $.fromMap  "]),
        { id: 1 },
      );
      expect(remSetPos.rowsAffected).toBe(1);

      // Attached DB schema-first positional calls with sets and Set paths
      await sqlite.admin.attach(":memory:", "aux_p6");
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_p6.aux_docs (id INTEGER PRIMARY KEY, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO aux_p6.aux_docs (id, doc) VALUES (1, '{"a": 1}')`,
        );

        const rAuxMap = await sqlite.json.set(
          "aux_p6",
          "aux_docs",
          "doc",
          { "$.b": 2 },
          { id: 1 },
        );
        expect(rAuxMap.rowsAffected).toBe(1);

        const rAuxArr = await sqlite.json.set(
          "aux_p6",
          "aux_docs",
          "doc",
          [{ path: "$.c", value: 3 }],
          { id: 1 },
        );
        expect(rAuxArr.rowsAffected).toBe(1);

        const rAux4Arg = await sqlite.json.set("aux_p6", "aux_docs", "doc", {
          "$.d": 4,
        });
        expect(rAux4Arg.rowsAffected).toBe(1);

        const rAuxRemSet = await sqlite.json.remove(
          "aux_p6",
          "aux_docs",
          "doc",
          new Set(["$.b", "$.c"]),
          { id: 1 },
        );
        expect(rAuxRemSet.rowsAffected).toBe(1);

        const checkAux = await adapter.executeReadQuery(
          "SELECT doc FROM aux_p6.aux_docs WHERE id = 1",
        );
        expect(JSON.parse(String(checkAux.rows?.[0]?.doc))).toEqual({
          a: 1,
          d: 4,
        });
      } finally {
        await sqlite.admin.detach("aux_p6");
      }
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

    it("should reject wildcard [*], negative index $[-1], and append [#] paths and block _version modification", async () => {
      const wildRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
        conditions: { id: 999 },
      })) as { success: boolean; code: string; error: string };
      expect(wildRes.success).toBe(false);
      expect(wildRes.code).toBe("INVALID_JSON_PATH");
      expect(wildRes.error).toContain("$[#-1]");

      const negRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        paths: ["$.tags[-1]"],
        conditions: { id: 999 },
      })) as { success: boolean; code: string };
      expect(negRes.success).toBe(false);
      expect(negRes.code).toBe("INVALID_JSON_PATH");

      const appendHashRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[#]",
        conditions: { id: 1 },
      })) as { success: boolean; code: string; error: string };
      expect(appendHashRes.success).toBe(false);
      expect(appendHashRes.code).toBe("INVALID_JSON_PATH");
      expect(appendHashRes.error).toContain("$[#-1]");

      // Should allow $[#-1] to remove last array element and quoted "$."a[#]b"
      const lastElemRes = (await tools.get("sqlite_json_remove")?.({
        table: "json_docs",
        column: "data",
        paths: ["$.tags[#-1]", '$."a[#]b"'],
        conditions: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(lastElemRes.success).toBe(true);
      expect(lastElemRes.rowsAffected).toBe(1);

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

    it("should support parameter aliases, paths string coercion, dotted identifiers, and >100 paths chunking", async () => {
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

      // Chunking >60 sets and >100 remove paths
      const manySets = Array.from({ length: 70 }, (_, i) => ({
        path: `$.k${i}`,
        value: i,
      }));
      const batchSetRes = (await tools.get("sqlite_json_set")?.({
        table: ".lead_rem",
        column: "doc.col",
        sets: manySets,
        conditions: { "row.id": 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(batchSetRes.success).toBe(true);
      expect(batchSetRes.rowsAffected).toBe(1);

      const manyPaths = Array.from({ length: 110 }, (_, i) => `$.k${i}`);
      const batchRemRes = (await tools.get("sqlite_json_remove")?.({
        table: ".lead_rem",
        column: "doc.col",
        paths: manyPaths,
        conditions: { "row.id": 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(batchRemRes.success).toBe(true);
      expect(batchRemRes.rowsAffected).toBe(1);

      const checkAfterBatch = await adapter.executeReadQuery(
        'SELECT "doc.col" as d FROM ".lead_rem" WHERE "row.id" = 1',
      );
      expect(checkAfterBatch.rows?.[0]?.d).toBe('{"c":3}');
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

      // Condition map with common column names like 'type' or 'mode', 3-arg options object, and 4-arg JSON object values with 'sets' / 'path'
      await adapter.executeWriteQuery(`
        CREATE TABLE json_events (
          id INTEGER PRIMARY KEY,
          type TEXT,
          doc TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO json_events (id, type, doc) VALUES
        (1, 'click', '{"a": 1, "b": 2}'),
        (2, 'view', '{"a": 1, "b": 2}')
      `);

      // Positional condition map with { type: 'click' } must NOT drop conditions
      const condTypeSet = await sqlite.json.set(
        "json_events",
        "doc",
        "$.a",
        100,
        { type: "click" },
      );
      expect(condTypeSet.rowsAffected).toBe(1);

      const condTypeRem = await sqlite.json.remove(
        "json_events",
        "doc",
        "$.b",
        { type: "click" },
      );
      expect(condTypeRem.rowsAffected).toBe(1);

      // 3-arg options object with { path, value, conditions } must preserve conditions
      const threeArgSet = await sqlite.json.set("json_events", "doc", {
        path: "$.c",
        value: 300,
        conditions: { id: 1 },
      });
      expect(threeArgSet.rowsAffected).toBe(1);

      // 4-arg JSON object values containing 'sets' or 'value'+'path' keys must be stored intact
      await sqlite.json.set(
        "json_events",
        "doc",
        "$.meta",
        { value: 42, path: "/usr/local" },
        { id: 1 },
      );
      await sqlite.json.set(
        "json_events",
        "doc",
        "$.workout",
        { sets: [1, 2, 3] },
        { id: 1 },
      );

      const checkEvents = await adapter.executeReadQuery(
        "SELECT id, doc FROM json_events ORDER BY id",
      );
      expect(JSON.parse(checkEvents.rows?.[0]?.doc as string)).toEqual({
        a: 100,
        c: 300,
        meta: { value: 42, path: "/usr/local" },
        workout: { sets: [1, 2, 3] },
      });
      expect(JSON.parse(checkEvents.rows?.[1]?.doc as string)).toEqual({
        a: 1,
        b: 2,
      });
    });

    it("should handle literal table-prefixed columns, WITHOUT ROWID rowid conditions, null-byte object keys, CSV/JSON paths, and multi-path positional remove", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "codemode-test-2",
        scopes: ["read", "write", "admin"],
      });
      const sqlite = api.createSandboxBindings() as {
        json: {
          set: (...args: unknown[]) => Promise<{
            success: boolean;
            rowsAffected?: number;
            code?: string;
          }>;
          remove: (...args: unknown[]) => Promise<{
            success: boolean;
            rowsAffected?: number;
            code?: string;
          }>;
        };
      };

      // 1. Literal table-prefixed column name
      await adapter.executeWriteQuery(`
        CREATE TABLE tbl_pref (
          id INTEGER PRIMARY KEY,
          "tbl_pref.col" TEXT,
          "tbl_pref.cond" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO tbl_pref VALUES (1, '{"x": 1, "y": 2, "z": 3}', 'match')
      `);

      const prefSetRes = await sqlite.json.set(
        "tbl_pref",
        "tbl_pref.col",
        { "$.a": 10, "$.b": 20 },
        { "tbl_pref.cond": "match" },
      );
      expect(prefSetRes.rowsAffected).toBe(1);

      // Multi-path positional remove + literal table-prefixed column
      const prefRemRes = await sqlite.json.remove(
        "tbl_pref",
        "tbl_pref.col",
        "$.x",
        "$.y",
        { "tbl_pref.cond": "match" },
      );
      expect(prefRemRes.rowsAffected).toBe(1);

      // CSV path string and JSON array string in remove
      const csvRemRes = (await tools.get("sqlite_json_remove")?.({
        table: "tbl_pref",
        column: "tbl_pref.col",
        paths: "$.a, $.b",
        conditions: { id: 1 },
      })) as { success: boolean; rowsAffected: number };
      expect(csvRemRes.success).toBe(true);
      expect(csvRemRes.rowsAffected).toBe(1);

      const checkPref = await adapter.executeReadQuery(
        'SELECT "tbl_pref.col" AS c FROM tbl_pref WHERE id = 1',
      );
      expect(JSON.parse(checkPref.rows?.[0]?.c as string)).toEqual({ z: 3 });

      // 2. Null-byte object key in sqlite_json_set must be rejected with INVALID_JSON_PATH
      const nullKeyRes = (await tools.get("sqlite_json_set")?.({
        table: "tbl_pref",
        column: "tbl_pref.col",
        path: "$.bad",
        value: { "bad\x00key": 1 },
        conditions: { id: 1 },
      })) as { success: boolean; code: string };
      expect(nullKeyRes.success).toBe(false);
      expect(nullKeyRes.code).toBe("INVALID_JSON_PATH");

      // 3. WITHOUT ROWID table rejecting rowid condition with COLUMN_NOT_FOUND
      await adapter.executeWriteQuery(`
        CREATE TABLE tbl_wo_rowid (
          k TEXT PRIMARY KEY,
          doc TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO tbl_wo_rowid VALUES ('k1', '{"v": 1}')
      `);
      const woSetRes = (await tools.get("sqlite_json_set")?.({
        table: "tbl_wo_rowid",
        column: "doc",
        path: "$.v",
        value: 2,
        conditions: { rowid: 1 },
      })) as { success: boolean; code: string };
      expect(woSetRes.success).toBe(false);
      expect(woSetRes.code).toBe("COLUMN_NOT_FOUND");

      const woRemRes = (await tools.get("sqlite_json_remove")?.({
        table: "tbl_wo_rowid",
        column: "doc",
        path: "$.v",
        conditions: { rowid: 1 },
      })) as { success: boolean; code: string };
      expect(woRemRes.success).toBe(false);
      expect(woRemRes.code).toBe("COLUMN_NOT_FOUND");
    });
  });

  describe("sqlite_json_array_append", () => {
    it("should append value to array and support root '$' and trailing '[#]' paths", async () => {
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

      // Trailing [#] syntax should not double-append [#][#]
      const hashRes = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[#]",
        value: "hash_val",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(hashRes.success).toBe(true);
      expect(hashRes.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.tags') as tags FROM json_docs WHERE id = 1",
      );
      expect(JSON.parse(check.rows?.[0]?.tags as string)).toEqual([
        "a",
        "b",
        "new",
        "hash_val",
      ]);

      // Root '$' array append
      await adapter.executeWriteQuery(
        `INSERT INTO json_docs (id, data) VALUES (10, '[1, 2]')`,
      );
      const rootRes = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$",
        value: { nested: true },
        conditions: [{ column: "id", operator: "=", value: 10 }],
      })) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(rootRes.success).toBe(true);
      expect(rootRes.rowsAffected).toBe(1);
    });

    it("should reject non-array targets and incompatible parent paths, and handle corrupt/empty blobs safely", async () => {
      await adapter.executeWriteQuery(`
        INSERT INTO json_docs (id, data) VALUES
        (20, '["root_arr"]'),
        (21, '123'),
        (22, '{"nested": "scalar"}'),
        (23, X'CC04FFFFFFFF'),
        (24, X'')
      `);

      // Non-array object property ($.name is 'Alice')
      const objTarget = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.name",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string; error: string };
      expect(objTarget.success).toBe(false);
      expect(objTarget.code).toBe("VALIDATION_ERROR");
      expect(objTarget.error).toContain("not an array");

      // Missing object property on a root array ('["root_arr"]')
      const rootArrObjPath = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 20 }],
      })) as { success: boolean; code: string; error: string };
      expect(rootArrObjPath.success).toBe(false);
      expect(rootArrObjPath.code).toBe("VALIDATION_ERROR");
      expect(rootArrObjPath.error).toContain("not an array");

      // Missing object property on a scalar ('123')
      const scalarPath = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 21 }],
      })) as { success: boolean; code: string; error: string };
      expect(scalarPath.success).toBe(false);
      expect(scalarPath.code).toBe("VALIDATION_ERROR");
      expect(scalarPath.error).toContain("not an array");

      // Incompatible scalar parent ('{"nested": "scalar"}' with path '$.nested.tags')
      const scalarParent = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.nested.tags",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 22 }],
      })) as { success: boolean; code: string; error: string };
      expect(scalarParent.success).toBe(false);
      expect(scalarParent.code).toBe("VALIDATION_ERROR");
      expect(scalarParent.error).toContain("not an array");

      // Corrupt JSONB blob should be preserved without crashing UPDATE with MALFORMED_JSON
      const corruptBlob = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 23 }],
      })) as { success: boolean; rowsAffected: number };
      expect(corruptBlob.success).toBe(true);

      // Empty blob X'' should be initialized as JSON text without converting column to binary JSONB
      const emptyBlob = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: "x",
        conditions: [{ column: "id", operator: "=", value: 24 }],
      })) as { success: boolean; rowsAffected: number };
      expect(emptyBlob.success).toBe(true);
      const checkEmptyBlob = await adapter.executeReadQuery(
        "SELECT typeof(data) as t, data FROM json_docs WHERE id = 24",
      );
      expect(checkEmptyBlob.rows?.[0]).toEqual({
        t: "text",
        data: '{"tags":["x"]}',
      });
    });

    it("should reject invalid paths, non-JSON values, and dotted table/column errors cleanly", async () => {
      // Wildcards, negative indices, and mid-path [#]
      for (const badPath of ["$.tags[*]", "$.tags[-1]", "$.tags[#].sub", "$.a..b"]) {
        const res = (await tools.get("sqlite_json_array_append")?.({
          table: "json_docs",
          column: "data",
          path: badPath,
          value: "x",
          conditions: [{ column: "id", operator: "=", value: 999 }],
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("INVALID_JSON_PATH");
      }

      // BigInt value rejection
      const bigIntRes = (await tools.get("sqlite_json_array_append")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        value: 10n,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(bigIntRes.success).toBe(false);
      expect(bigIntRes.code).toBe("VALIDATION_ERROR");

      // Literal dotted table & column name + optimistic locking
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.p8" (id INTEGER PRIMARY KEY, "my.doc" TEXT, _version INTEGER DEFAULT 1)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.p8" (id, "my.doc", _version) VALUES (1, \'{"arr": ["init"]}\', 2)',
      );

      const dotRes = (await tools.get("sqlite_json_array_append")?.({
        table: "dot.p8",
        column: "my.doc",
        path: "$.arr",
        value: "second",
        expectedVersion: 2,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; rowsAffected: number };
      expect(dotRes.success).toBe(true);
      expect(dotRes.rowsAffected).toBe(1);
      const checkVer = await adapter.executeReadQuery(
        'SELECT _version, "my.doc" as doc FROM "dot.p8" WHERE id = 1',
      );
      expect(checkVer.rows?.[0]).toEqual({
        _version: 3,
        doc: '{"arr":["init","second"]}',
      });

      // Direct mutation of _version column is rejected
      const verColRes = (await tools.get("sqlite_json_array_append")?.({
        table: "dot.p8",
        column: "_version",
        path: "$",
        value: 1,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(verColRes.success).toBe(false);
      expect(verColRes.code).toBe("VALIDATION_ERROR");

      // Null-byte object key in appended value is rejected with INVALID_JSON_PATH
      const nullByteKeyRes = (await tools.get("sqlite_json_array_append")?.({
        table: "dot.p8",
        field: "my.doc",
        path: "$.arr",
        value: { ["bad\x00key"]: 1 },
        expectedVersion: 3,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(nullByteKeyRes.success).toBe(false);
      expect(nullByteKeyRes.code).toBe("INVALID_JSON_PATH");

      // Non-integer _version in flexible-affinity column is rejected by OCC check
      await adapter.executeWriteQuery(
        'CREATE TABLE flex_ver_p8 (id INTEGER PRIMARY KEY, doc TEXT, _version)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO flex_ver_p8 (id, doc, _version) VALUES (1, \'["a"]\', 1.0)',
      );
      const floatVerRes = (await tools.get("sqlite_json_array_append")?.({
        table: "flex_ver_p8",
        column: "doc",
        value: "b",
        expectedVersion: 1,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(floatVerRes.success).toBe(false);
      expect(floatVerRes.code).toBe("CONFLICT_ERROR");
    });

    it("should scope positional condition object in Code Mode sqlite.json.arrayAppend / append / keys", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "codemode-p8-test",
        scopes: ["read", "write", "admin"],
      });
      const sqlite = api.createSandboxBindings() as {
        admin: {
          attach: (path: string, alias: string) => Promise<unknown>;
          detach: (alias: string) => Promise<unknown>;
        };
        json: {
          set: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          remove: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          arrayAppend: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          append: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          push: (...args: unknown[]) => Promise<{ rowsAffected: number }>;
          keys: (...args: unknown[]) => Promise<{ keys: string[]; rowCount: number }>;
        };
      };

      // Dotted table.column in object and positional forms for set & remove
      expect(
        (
          await sqlite.json.set({
            table: "json_docs.data",
            path: "$.dotTbl",
            value: 1,
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.set({
            column: "json_docs.data",
            path: "$.dotCol",
            value: 2,
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (await sqlite.json.set("json_docs.data", "$.dotPos", 3, { id: 1 }))
          .rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.set(
            "json_docs.data",
            { "$.dotSetMap": 4 },
            { id: 1 },
          )
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.remove({
            table: "json_docs.data",
            path: "$.dotTbl",
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.remove({
            column: "json_docs.data",
            path: "$.dotCol",
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.set({
            column: '"json_docs.data"',
            path: "$.dotColQuoted",
            value: 5,
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.remove({
            column: '"json_docs.data"',
            path: "$.dotColQuoted",
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.remove(
            "json_docs.data",
            "$.dotPos",
            "$.dotSetMap",
            { id: 1 },
          )
        ).rowsAffected,
      ).toBe(1);

      // Attached schema 2-arg, 3-arg, 4-arg, and dotted table schema-first/swapped for set & remove
      await sqlite.admin.attach(":memory:", "att_j6");
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE att_j6.att_docs (id INTEGER PRIMARY KEY, doc TEXT)",
        );
        await adapter.executeWriteQuery(
          'INSERT INTO att_j6.att_docs (id, doc) VALUES (1, \'{"a":1}\')',
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE att_j6."dot.tbl" (id INTEGER PRIMARY KEY, doc TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO att_j6."dot.tbl" (id, doc) VALUES (1, \'{"a":1,"b":2,"c":3}\')',
        );
        expect(
          (
            await sqlite.json.set("att_j6", "att_docs", "doc", {
              path: "$.b",
              value: 2,
              conditions: { id: 1 },
            })
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.remove("att_j6", {
              table: "att_docs",
              column: "doc",
              path: "$.b",
              conditions: { id: 1 },
            })
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.remove("att_j6", "att_docs", "doc", {
              path: "$.a",
              conditions: { id: 1 },
            })
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.set(
              "dot.tbl",
              "att_j6",
              "doc",
              "$.a",
              10,
              { id: 1 },
            )
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.remove(
              "att_j6",
              "dot.tbl",
              "doc",
              "$.a",
              { id: 1 },
            )
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.remove(
              "dot.tbl",
              "att_j6",
              "doc",
              "$.b",
              { id: 1 },
            )
          ).rowsAffected,
        ).toBe(1);
        expect(
          (
            await sqlite.json.remove("dot.tbl", "att_j6", {
              column: "doc",
              path: "$.c",
              conditions: { id: 1 },
            })
          ).rowsAffected,
        ).toBe(1);
      } finally {
        await sqlite.admin.detach("att_j6");
      }

      // 5th arg condition map on arrayAppend: should only append to row 1
      const appRes = await sqlite.json.arrayAppend(
        "json_docs",
        "data",
        "$.tags",
        "cm_val",
        { id: 1 },
      );
      expect(appRes.rowsAffected).toBe(1);

      // Alias sqlite.json.append with 5th arg condition map on row 2
      const aliasRes = await sqlite.json.append(
        "json_docs",
        "data",
        "$.tags",
        "alias_val",
        { id: 2 },
      );
      expect(aliasRes.rowsAffected).toBe(1);

      // 4-arg omitted-path with trailing options { path, conditions } via push alias
      const pushOptRes = await sqlite.json.push(
        "json_docs",
        "data",
        "push_val",
        { path: "$.tags", conditions: { id: 1 } },
      );
      expect(pushOptRes.rowsAffected).toBe(1);

      const checkRow3 = await adapter.executeReadQuery(
        "SELECT json_array_length(data, '$.tags') as len FROM json_docs WHERE id = 3",
      );
      expect(checkRow3.rows?.[0]?.len).toBe(0);

      // sqlite.json.keys with 3rd arg condition map (omitting path) and 4th arg condition map
      const keysRoot = await sqlite.json.keys("json_docs", "data", { id: 3 });
      expect(keysRoot.keys).toEqual(["name", "age", "tags"]);

      const keysNested = await sqlite.json.keys(
        "json_docs",
        "data",
        "$.nested",
        { id: 1 },
      );
      expect(keysNested.keys).toEqual(["key"]);

      // Schema-prefixed and swapped calls on literal dotted tables and table-prefixed columns for arrayAppend & keys
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.tbl" (id INTEGER PRIMARY KEY, doc TEXT, "dot.tbl.prefixed" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.tbl" VALUES (1, \'{"tags":["a"],"nested":{"k1":1}}\', \'{"tags":["p1"],"nested":{"p_key":1}}\')',
      );
      expect(
        (
          await sqlite.json.arrayAppend(
            "main",
            "dot.tbl",
            "dot.tbl.prefixed",
            "$.tags",
            "p2",
            { id: 1 },
          )
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.arrayAppend(
            "dot.tbl",
            "main",
            "dot.tbl.prefixed",
            "$.tags",
            "p3",
            { id: 1 },
          )
        ).rowsAffected,
      ).toBe(1);
      expect(
        (
          await sqlite.json.arrayAppend("main", "dot.tbl", "doc", {
            path: "$.tags",
            value: "b",
            conditions: { id: 1 },
          })
        ).rowsAffected,
      ).toBe(1);

      const dotKeys1 = await sqlite.json.keys(
        "main",
        "dot.tbl",
        "dot.tbl.prefixed",
      );
      expect(dotKeys1.keys).toEqual(["tags", "nested"]);

      const dotKeys2 = await sqlite.json.keys(
        "dot.tbl",
        "main",
        "dot.tbl.prefixed",
        "$.nested",
        { id: 1 },
      );
      expect(dotKeys2.keys).toEqual(["p_key"]);
    });
  });
});

