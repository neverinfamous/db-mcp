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
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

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

      const schemaVerResult = (await tools.get("sqlite_json_insert")?.({
        table: "doc_extra",
        column: "main.doc_extra._version",
        data: { a: 1 },
      })) as { success: boolean; code: string };
      expect(schemaVerResult.success).toBe(false);
      expect(schemaVerResult.code).toBe("VALIDATION_ERROR");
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

      const nestedNanRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: false },
        otherColumns: { created_at: { nested: Number.NaN } },
      })) as { success: boolean; code: string };
      expect(nestedNanRes.success).toBe(false);
      expect(nestedNanRes.code).toBe("VALIDATION_ERROR");

      const nestedNullKeyRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: false },
        otherColumns: { created_at: { "bad\x00key": 1 } },
      })) as { success: boolean; code: string };
      expect(nestedNullKeyRes.success).toBe(false);
      expect(nestedNullKeyRes.code).toBe("INVALID_JSON_PATH");

      const directJsonStrOtherRes = (await tools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: true },
        otherColumns: '{"created_at":"2026-02-01"}',
      })) as { success: boolean; code: string };
      expect(directJsonStrOtherRes.success).toBe(false);
      expect(directJsonStrOtherRes.code).toBe("VALIDATION_ERROR");

      const jsonStrOtherRes = (await codeModeTools.get("sqlite_json_insert")?.({
        table: "doc_types",
        column: "data",
        data: { ok: true },
        otherColumns: '{"created_at":"2026-02-01"}',
      })) as { success: boolean; rowsAffected: number };
      expect(jsonStrOtherRes.success).toBe(true);
      expect(jsonStrOtherRes.rowsAffected).toBe(1);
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

    it("should support rowid conditions, table-prefixed literal dotted columns, skip corrupt JSONB blobs, and reject invalid mutation paths and null-byte keys", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE tbl_pref (id INTEGER PRIMARY KEY, doc TEXT, "tbl_pref.doc" TEXT, "tbl_pref.rowid" INTEGER)`,
      );

      const insRes = (await tools.get("sqlite_json_insert")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        data: { hello: "world", arr: ["a", "b"] },
        otherColumns: { doc: '{"regular":true}', '"tbl_pref.rowid"': 777 },
      })) as { success: boolean; rowsAffected: number; lastInsertRowid: number };
      expect(insRes.success).toBe(true);
      expect(insRes.rowsAffected).toBe(1);

      const nullKeyIns = (await tools.get("sqlite_json_insert")?.({
        table: "tbl_pref",
        column: "doc",
        data: { "bad\x00key": 1 },
      })) as { success: boolean; code: string };
      expect(nullKeyIns.success).toBe(false);
      expect(nullKeyIns.code).toBe("INVALID_JSON_PATH");

      const updRowid = (await tools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        path: "$.hello",
        value: "updated_via_rowid",
        conditions: [{ column: "rowid", operator: "=", value: insRes.lastInsertRowid }],
      })) as { success: boolean; rowsAffected: number };
      expect(updRowid.success).toBe(true);
      expect(updRowid.rowsAffected).toBe(1);

      const directArrayPathErr = (await tools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        paths: ["$.hello"],
        value: "rejected_array_path",
        conditions: { "tbl_pref.rowid": 777 },
      })) as { success: boolean; code: string };
      expect(directArrayPathErr.success).toBe(false);
      expect(directArrayPathErr.code).toBe("VALIDATION_ERROR");

      const updLiteralRowidCol = (await tools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        paths: "$.hello",
        value: "updated_via_literal_tbl_rowid",
        conditions: { "tbl_pref.rowid": 777 },
      })) as { success: boolean; rowsAffected: number };
      expect(updLiteralRowidCol.success).toBe(true);
      expect(updLiteralRowidCol.rowsAffected).toBe(1);

      const cmArrayPathUpd = (await codeModeTools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        paths: ["$.hello"],
        value: "updated_via_cm_array_path",
        conditions: { "tbl_pref.rowid": 777 },
      })) as { success: boolean; rowsAffected: number };
      expect(cmArrayPathUpd.success).toBe(true);
      expect(cmArrayPathUpd.rowsAffected).toBe(1);

      await adapter.executeWriteQuery(
        'CREATE TABLE "upd_no_rowid" (id INT PRIMARY KEY, doc TEXT) WITHOUT ROWID',
      );
      const withoutRowidErr = (await tools.get("sqlite_json_update")?.({
        table: "upd_no_rowid",
        column: "doc",
        path: "$.hello",
        value: "x",
        conditions: { rowid: 1 },
      })) as { success: boolean; code: string; error: string };
      expect(withoutRowidErr.success).toBe(false);
      expect(withoutRowidErr.code).toBe("COLUMN_NOT_FOUND");
      expect(withoutRowidErr.error).toContain("in table 'upd_no_rowid'");

      await adapter.executeWriteQuery(
        `INSERT INTO tbl_pref (id, "tbl_pref.doc") VALUES (2, X'CC04FFFFFFFF')`,
      );
      const updAllWithCorrupt = (await tools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        path: "$.hello",
        value: "updated_safely_all",
      })) as { success: boolean; rowsAffected: number };
      expect(updAllWithCorrupt.success).toBe(true);
      expect(updAllWithCorrupt.rowsAffected).toBe(1);

      for (const badPath of ["$.arr[*]", "$.arr[-1]", "$.arr[#]"]) {
        const badPathRes = (await tools.get("sqlite_json_update")?.({
          table: "tbl_pref",
          column: '"tbl_pref.doc"',
          path: badPath,
          value: "x",
        })) as { success: boolean; code: string };
        expect(badPathRes.success).toBe(false);
        expect(badPathRes.code).toBe("INVALID_JSON_PATH");
      }

      const nullKeyUpd = (await tools.get("sqlite_json_update")?.({
        table: "tbl_pref",
        column: '"tbl_pref.doc"',
        path: "$.hello",
        value: { "bad\x00key": 1 },
      })) as { success: boolean; code: string };
      expect(nullKeyUpd.success).toBe(false);
      expect(nullKeyUpd.code).toBe("INVALID_JSON_PATH");
    });

    it("should enforce STRICT numeric column, generated column, virtual/shadow table guards, Set/Map serialization, whitespace path trimming, and positional shift recovery", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE strict_json_p1 (
          id INTEGER PRIMARY KEY,
          doc TEXT,
          blob_doc BLOB,
          num_col INTEGER,
          gen_col TEXT GENERATED ALWAYS AS (json_extract(doc, '$.title')) STORED
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIRTUAL TABLE fts_json_p1 USING fts5(title, body)`,
      );

      // 1. Reject Set/Map containers in Direct MCP, and serialize Set & Map in Code Mode
      const mapOther = new Map<string, unknown>([["id", 10]]);
      const directSetMapErr = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "doc",
        data: {
          title: "SetMapDoc",
          tags: new Set(["alpha", "beta"]),
          meta: new Map([["k1", "v1"]]),
        },
        otherColumns: mapOther,
      })) as { success: boolean; code: string };
      expect(directSetMapErr.success).toBe(false);
      expect(directSetMapErr.code).toBe("VALIDATION_ERROR");

      const insSetMap = (await codeModeTools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "doc",
        data: {
          title: "SetMapDoc",
          tags: new Set(["alpha", "beta"]),
          meta: new Map([["k1", "v1"]]),
        },
        otherColumns: mapOther,
      })) as { success: boolean; rowsAffected: number };
      expect(insSetMap.success).toBe(true);
      expect(insSetMap.rowsAffected).toBe(1);

      const checkSetMap = await adapter.executeReadQuery(
        "SELECT json(doc) as doc FROM strict_json_p1 WHERE id = 10",
      );
      expect(JSON.parse(String(checkSetMap.rows?.[0]?.doc))).toEqual({
        title: "SetMapDoc",
        tags: ["alpha", "beta"],
        meta: { k1: "v1" },
      });

      // 2. Reject null-byte key inside Map in data/value (Code Mode)
      const badMapIns = (await codeModeTools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "doc",
        data: new Map([["bad\x00key", 1]]),
      })) as { success: boolean; code: string };
      expect(badMapIns.success).toBe(false);
      expect(badMapIns.code).toBe("INVALID_JSON_PATH");

      // 3. Reject STRICT numeric column in insert and update with DATATYPE_MISMATCH
      const strictNumIns = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "num_col",
        data: 123,
      })) as { success: boolean; code: string };
      expect(strictNumIns.success).toBe(false);
      expect(strictNumIns.code).toBe("DATATYPE_MISMATCH");

      const strictNumUpd = (await tools.get("sqlite_json_update")?.({
        table: "strict_json_p1",
        column: "num_col",
        path: "$",
        value: 456,
        whereClause: "id = 10",
      })) as { success: boolean; code: string };
      expect(strictNumUpd.success).toBe(false);
      expect(strictNumUpd.code).toBe("DATATYPE_MISMATCH");

      // 4. Reject generated column in insert (primary & otherColumns) and update
      const genColIns = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "gen_col",
        data: { a: 1 },
      })) as { success: boolean; code: string };
      expect(genColIns.success).toBe(false);
      expect(genColIns.code).toBe("GENERATED_COLUMN_MODIFICATION");

      const genOtherIns = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_p1",
        column: "doc",
        data: { title: "Gen" },
        otherColumns: { gen_col: "override" },
      })) as { success: boolean; code: string };
      expect(genOtherIns.success).toBe(false);
      expect(genOtherIns.code).toBe("GENERATED_COLUMN_MODIFICATION");

      const genColUpd = (await tools.get("sqlite_json_update")?.({
        table: "strict_json_p1",
        column: "gen_col",
        path: "$",
        value: "override",
      })) as { success: boolean; code: string };
      expect(genColUpd.success).toBe(false);
      expect(genColUpd.code).toBe("GENERATED_COLUMN_MODIFICATION");

      // 5. Reject virtual and shadow tables in insert and update
      for (const [vTbl, expectedCode] of [
        ["fts_json_p1", "VALIDATION_ERROR"],
        ["fts_json_p1_data", "SHADOW_TABLE_PROTECTED"],
      ] as const) {
        const vCol = vTbl === "fts_json_p1" ? "body" : "block";
        const vIns = (await tools.get("sqlite_json_insert")?.({
          table: vTbl,
          column: vCol,
          data: { a: 1 },
        })) as { success: boolean; code: string };
        expect(vIns.success).toBe(false);
        expect(vIns.code).toBe(expectedCode);

        const vUpd = (await tools.get("sqlite_json_update")?.({
          table: vTbl,
          column: vCol,
          path: "$",
          value: { a: 2 },
        })) as { success: boolean; code: string };
        expect(vUpd.success).toBe(false);
        expect(vUpd.code).toBe(expectedCode);
      }

      // 6. Trim whitespace-padded JSON path in update
      const trimUpd = (await tools.get("sqlite_json_update")?.({
        table: "strict_json_p1",
        column: "doc",
        path: "  $.title  ",
        value: "TrimmedTitle",
        whereClause: "id = 10",
      })) as { success: boolean; rowsAffected: number };
      expect(trimUpd.success).toBe(true);
      expect(trimUpd.rowsAffected).toBe(1);

      // 7. Reject shifted dotted table on direct call, and recover in Code Mode
      const directShiftedErr = (await tools.get("sqlite_json_insert")?.({
        table: "strict_json_p1.doc",
        column: "hello_world",
        data: { id: 11 },
      })) as { success: boolean; code: string };
      expect(directShiftedErr.success).toBe(false);
      expect(directShiftedErr.code).toBe("TABLE_NOT_FOUND");

      const shifted4Arg = (await codeModeTools.get("sqlite_json_insert")?.({
        table: "strict_json_p1.doc",
        column: "hello_world",
        data: { id: 11 },
      })) as { success: boolean; rowsAffected: number };
      expect(shifted4Arg.success).toBe(true);
      expect(shifted4Arg.rowsAffected).toBe(1);

      const checkShifted = await adapter.executeReadQuery(
        "SELECT json(doc) as doc FROM strict_json_p1 WHERE id = 11",
      );
      expect(checkShifted.rows?.[0]?.doc).toBe('"hello_world"');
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

    it("should handle dotted identifiers, aliases, and undefined property values in shallow merge", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.merge_tbl" (id INTEGER PRIMARY KEY, "my.doc" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.merge_tbl" (id, "my.doc") VALUES (1, '{"a": 1, "keep": "yes"}')`,
      );

      const result = (await tools.get("sqlite_json_merge")?.({
        tableName: "dot.merge_tbl",
        columnName: "my.doc",
        patch: { a: 2, ignored: undefined },
        where: { id: 1 },
        deepMerge: false,
      })) as {
        success: boolean;
        rowsAffected: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        `SELECT "my.doc" as doc FROM "dot.merge_tbl" WHERE id = 1`,
      );
      const parsed = JSON.parse(check.rows?.[0]?.doc as string);
      expect(parsed).toEqual({ a: 2, keep: "yes" });
    });

    it("should reject _version target column, invalid deep boolean strings, null-byte keys, and invalid conditions/versions", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE ver_merge_tbl (id INTEGER PRIMARY KEY, data TEXT, _version INTEGER DEFAULT 1)`,
      );

      const verColRes = (await tools.get("sqlite_json_merge")?.({
        table: "ver_merge_tbl",
        column: "_version",
        mergeData: { a: 1 },
      })) as { success: boolean; code: string };
      expect(verColRes.success).toBe(false);
      expect(verColRes.code).toBe("VALIDATION_ERROR");

      const badBoolRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { a: 1 },
        deep: "not_a_bool",
      })) as { success: boolean; code: string };
      expect(badBoolRes.success).toBe(false);
      expect(badBoolRes.code).toBe("VALIDATION_ERROR");

      const nullKeyRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { "bad\x00key": 1 },
      })) as { success: boolean; code: string };
      expect(nullKeyRes.success).toBe(false);
      expect(nullKeyRes.code).toBe("INVALID_JSON_PATH");

      const emptyCondRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { a: 1 },
        conditions: [],
      })) as { success: boolean; code: string };
      expect(emptyCondRes.success).toBe(false);
      expect(emptyCondRes.code).toBe("VALIDATION_ERROR");

      const wsWhereRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { a: 1 },
        whereClause: "   ",
      })) as { success: boolean; code: string };
      expect(wsWhereRes.success).toBe(false);
      expect(wsWhereRes.code).toBe("VALIDATION_ERROR");

      const hexVerRes = (await tools.get("sqlite_json_merge")?.({
        table: "ver_merge_tbl",
        column: "data",
        mergeData: { a: 1 },
        expectedVersion: "0x02",
      })) as { success: boolean; code: string };
      expect(hexVerRes.success).toBe(false);
      expect(hexVerRes.code).toBe("VALIDATION_ERROR");

      const nanRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { price: Number.NaN },
      })) as { success: boolean; code: string };
      expect(nanRes.success).toBe(false);
      expect(nanRes.code).toBe("VALIDATION_ERROR");

      const infRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { nested: { val: Number.POSITIVE_INFINITY } },
        deep: true,
      })) as { success: boolean; code: string };
      expect(infRes.success).toBe(false);
      expect(infRes.code).toBe("VALIDATION_ERROR");
    });

    it("should support rowid conditions and coalesce empty string or empty blob target values", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (2, ''), (3, X'')`,
      );

      const shallowEmpty = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { initialized: true },
        conditions: [{ column: "rowid", operator: "=", value: 2 }],
        deep: false,
      })) as { success: boolean; rowsAffected: number };
      expect(shallowEmpty.success).toBe(true);
      expect(shallowEmpty.rowsAffected).toBe(1);

      const deepEmptyBlob = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { deepInit: "yes" },
        conditions: { _rowid_: 3 },
        deep: true,
      })) as { success: boolean; rowsAffected: number };
      expect(deepEmptyBlob.success).toBe(true);
      expect(deepEmptyBlob.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT id, data FROM documents WHERE id IN (2, 3) ORDER BY id",
      );
      expect(JSON.parse(check.rows?.[0]?.data as string)).toEqual({
        initialized: true,
      });
      expect(JSON.parse(check.rows?.[1]?.data as string)).toEqual({
        deepInit: "yes",
      });
    });

    it("should handle literal table-prefixed columns, block _version on unversioned tables, and reject rowid on WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "prefixed_merge" (id INT PRIMARY KEY, "prefixed_merge.doc" TEXT) WITHOUT ROWID',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "prefixed_merge" (id, "prefixed_merge.doc") VALUES (1, \'{"a":1}\')',
      );

      // Block targeting _version even on unversioned table
      const verColErr = (await tools.get("sqlite_json_merge")?.({
        table: "prefixed_merge",
        column: "_version",
        mergeData: { a: 2 },
        whereClause: "id = 1",
      })) as { success: boolean; code: string; error: string };
      expect(verColErr.success).toBe(false);
      expect(verColErr.code).toBe("VALIDATION_ERROR");
      expect(verColErr.error).toContain("_version");

      // Reject rowid condition on WITHOUT ROWID table with COLUMN_NOT_FOUND
      const withoutRowidErr = (await tools.get("sqlite_json_merge")?.({
        table: "prefixed_merge",
        column: "prefixed_merge.doc",
        mergeData: { a: 2 },
        conditions: { rowid: 1 },
      })) as { success: boolean; code: string };
      expect(withoutRowidErr.success).toBe(false);
      expect(withoutRowidErr.code).toBe("COLUMN_NOT_FOUND");

      // Merge into literal "<tableName>.<col>" column and filter on it
      const mergePrefixed = (await tools.get("sqlite_json_merge")?.({
        table: "prefixed_merge",
        column: "prefixed_merge.doc",
        mergeData: { b: 2 },
        conditions: { "prefixed_merge.doc": '{"a":1}' },
      })) as { success: boolean; rowsAffected: number };
      expect(mergePrefixed.success).toBe(true);
      expect(mergePrefixed.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        'SELECT "prefixed_merge.doc" as doc FROM "prefixed_merge" WHERE id = 1',
      );
      expect(JSON.parse(check.rows?.[0]?.doc as string)).toEqual({
        a: 1,
        b: 2,
      });
    });

    it("should skip malformed JSON text and corrupt JSONB blobs during shallow and deep merge", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (2, '{malformed json'), (3, X'DEADBEEF'), (4, X'CC04FFFFFFFF')`,
      );

      // Direct MCP rejects array-wrapped table/column; Code Mode unwraps them
      const directArrErr = (await tools.get("sqlite_json_merge")?.({
        table: ["documents"],
        field: ["data"],
        merge_data: { shallowAdded: true },
        deep: false,
      })) as { success: boolean; code: string };
      expect(directArrErr.success).toBe(false);
      expect(directArrErr.code).toBe("VALIDATION_ERROR");

      // Shallow merge across all rows (valid row 1 + malformed rows 2, 3, 4)
      const shallowRes = (await codeModeTools.get("sqlite_json_merge")?.({
        table: ["documents"],
        field: ["data"],
        merge_data: { shallowAdded: true },
        deep: false,
      })) as { success: boolean; rowsAffected: number };
      expect(shallowRes.success).toBe(true);
      expect(shallowRes.rowsAffected).toBe(4);

      // Deep merge across all rows
      const deepRes = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { deepAdded: 123 },
        deep: true,
      })) as { success: boolean; rowsAffected: number };
      expect(deepRes.success).toBe(true);
      expect(deepRes.rowsAffected).toBe(4);

      const check = await adapter.executeReadQuery(
        "SELECT id, typeof(data) as t, data FROM documents ORDER BY id",
      );
      const row1 = JSON.parse(check.rows?.[0]?.data as string);
      expect(row1).toEqual({
        name: "Product",
        price: 50,
        shallowAdded: true,
        deepAdded: 123,
      });
      // Malformed string and corrupt blobs are preserved untouched
      expect(check.rows?.[1]?.data).toBe("{malformed json");
      expect(check.rows?.[2]?.t).toBe("blob");
      expect(check.rows?.[3]?.t).toBe("blob");
    });

    it("should validate 3-part schema.table.rowid prefixes in conditions for update and merge", async () => {
      const okUpdate = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.price",
        value: 75,
        conditions: [{ column: "main.documents.rowid", operator: "=", value: 1 }],
      })) as { success: boolean; rowsAffected: number };
      expect(okUpdate.success).toBe(true);
      expect(okUpdate.rowsAffected).toBe(1);

      const badSchemaUpdate = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.price",
        value: 80,
        conditions: [
          { column: "badschema.documents.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code: string };
      expect(badSchemaUpdate.success).toBe(false);
      expect(badSchemaUpdate.code).toBe("COLUMN_NOT_FOUND");

      const badSchemaMerge = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { price: 80 },
        conditions: [
          { column: "badschema.documents.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code: string };
      expect(badSchemaMerge.success).toBe(false);
      expect(badSchemaMerge.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should handle STRICT BLOB columns on NULL/empty-blob cells and reject STRICT numeric or generated columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE strict_merge_tbl (
          id INT PRIMARY KEY,
          doc_blob BLOB,
          num_col INT,
          gen_col TEXT GENERATED ALWAYS AS ('{"g":1}') VIRTUAL
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO strict_merge_tbl (id, doc_blob, num_col) VALUES (1, NULL, 10), (2, X'', 20)`,
      );

      // Deep merge into NULL BLOB on STRICT table initializes as JSONB BLOB
      const deepBlobRes = (await tools.get("sqlite_json_merge")?.({
        table: "strict_merge_tbl",
        column: "doc_blob",
        mergeData: { deepStrict: 1 },
        conditions: { id: 1 },
        deep: true,
      })) as { success: boolean; rowsAffected: number };
      expect(deepBlobRes.success).toBe(true);
      expect(deepBlobRes.rowsAffected).toBe(1);

      // Shallow merge into empty X'' BLOB on STRICT table initializes as JSONB BLOB
      const shallowBlobRes = (await tools.get("sqlite_json_merge")?.({
        table: "strict_merge_tbl",
        column: "doc_blob",
        mergeData: { shallowStrict: 2 },
        conditions: { id: 2 },
        deep: false,
      })) as { success: boolean; rowsAffected: number };
      expect(shallowBlobRes.success).toBe(true);
      expect(shallowBlobRes.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT id, typeof(doc_blob) AS t, json(doc_blob) AS j FROM strict_merge_tbl ORDER BY id",
      );
      expect(check.rows?.[0]?.t).toBe("blob");
      expect(JSON.parse(check.rows?.[0]?.j as string)).toEqual({
        deepStrict: 1,
      });
      expect(check.rows?.[1]?.t).toBe("blob");
      expect(JSON.parse(check.rows?.[1]?.j as string)).toEqual({
        shallowStrict: 2,
      });

      // Reject STRICT numeric column with DATATYPE_MISMATCH
      const numColRes = (await tools.get("sqlite_json_merge")?.({
        table: "strict_merge_tbl",
        column: "num_col",
        mergeData: { a: 1 },
      })) as { success: boolean; code: string };
      expect(numColRes.success).toBe(false);
      expect(numColRes.code).toBe("DATATYPE_MISMATCH");

      // Reject generated column with GENERATED_COLUMN_MODIFICATION
      const genColRes = (await tools.get("sqlite_json_merge")?.({
        table: "strict_merge_tbl",
        column: "gen_col",
        mergeData: { a: 1 },
      })) as { success: boolean; code: string };
      expect(genColRes.success).toBe(false);
      expect(genColRes.code).toBe("GENERATED_COLUMN_MODIFICATION");

      // arrayAppend should trim whitespace-padded string paths and gate Set paths/columns behind Code Mode
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES (99, '{"items":["a"]}')`,
      );
      const directSetErr = (await tools.get("sqlite_json_array_append")?.({
        table: "documents",
        column: new Set(["data"]),
        path: new Set(["  $.items  "]),
        value: "b",
        whereClause: null,
        conditions: { id: 99 },
      })) as { success: boolean; code: string };
      expect(directSetErr.success).toBe(false);
      expect(directSetErr.code).toBe("VALIDATION_ERROR");

      const directTrimRes = (await tools.get("sqlite_json_array_append")?.({
        table: "documents",
        column: "data",
        path: "  $.items  ",
        value: "b",
        whereClause: null,
        conditions: { id: 99 },
      })) as { success: boolean; rowsAffected: number; message: string };
      expect(directTrimRes.success).toBe(true);
      expect(directTrimRes.rowsAffected).toBe(1);
      expect(directTrimRes.message).toContain("$.items");

      const appendRes = (await codeModeTools.get("sqlite_json_array_append")?.({
        table: "documents",
        column: new Set(["data"]),
        path: new Set(["  $.items  "]),
        value: "c",
        whereClause: null,
        conditions: { id: 99 },
      })) as { success: boolean; rowsAffected: number; message: string };
      expect(appendRes.success).toBe(true);
      expect(appendRes.rowsAffected).toBe(1);
      expect(appendRes.message).toContain("$.items");
    });

    it("should resolve dotted table.column in insert/update, handle named CHECK json_valid fallback, and allow bracket-quoted special keys in update", async () => {
      // 1. Dotted table.column shorthand is gated to Code Mode
      const directDottedTblErr = (await tools.get("sqlite_json_insert")?.({
        table: "documents.data",
        data: { title: "Rejected" },
      })) as { success: boolean; code: string };
      expect(directDottedTblErr.success).toBe(false);
      expect(directDottedTblErr.code).toBe("VALIDATION_ERROR");

      const insDottedTbl = (await codeModeTools.get("sqlite_json_insert")?.({
        table: "documents.data",
        data: {
          title: "Dotted Insert 1",
          "[*]": { "[-1]": { "[#]": "init" } },
        },
      })) as { success: boolean; rowsAffected: number; lastInsertRowid: number };
      expect(insDottedTbl.success).toBe(true);
      expect(insDottedTbl.rowsAffected).toBe(1);

      const insDottedCol = (await codeModeTools.get("sqlite_json_insert")?.({
        column: "documents.data",
        data: { title: "Dotted Insert 2" },
      })) as { success: boolean; rowsAffected: number };
      expect(insDottedCol.success).toBe(true);

      // 2. Dotted table.column in sqlite_json_update (Code Mode only, including 3-arg shifted form)
      const updDottedTbl = (await codeModeTools.get("sqlite_json_update")?.({
        table: "documents.data",
        path: "$.title",
        value: "Dotted Updated 1",
        conditions: { id: insDottedTbl.lastInsertRowid },
      })) as { success: boolean; rowsAffected: number };
      expect(updDottedTbl.success).toBe(true);
      expect(updDottedTbl.rowsAffected).toBe(1);

      const updShifted = (await codeModeTools.get("sqlite_json_update")?.({
        table: "documents.data",
        column: "$.title",
        path: "Dotted Updated Shifted",
        conditions: { id: insDottedTbl.lastInsertRowid },
      })) as { success: boolean; rowsAffected: number };
      expect(updShifted.success).toBe(true);
      expect(updShifted.rowsAffected).toBe(1);

      // 3. Quoted literal keys like $."[*]"."[-1]"."[#]" in sqlite_json_update
      const updQuotedSpecial = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: '$."[*]"."[-1]"."[#]"',
        value: "specialKeyVal",
        conditions: { id: insDottedTbl.lastInsertRowid },
      })) as { success: boolean; rowsAffected: number };
      expect(updQuotedSpecial.success).toBe(true);
      expect(updQuotedSpecial.rowsAffected).toBe(1);

      // 4. Named CHECK (json_valid(doc)) constraint fallback on non-STRICT table
      await adapter.executeWriteQuery(
        `CREATE TABLE named_chk_tbl (
          id INTEGER PRIMARY KEY,
          doc TEXT,
          CONSTRAINT chk_doc_valid CHECK (json_valid(doc))
        )`,
      );
      const insNamedChk = (await tools.get("sqlite_json_insert")?.({
        table: "named_chk_tbl",
        column: "doc",
        data: { ok: true },
      })) as { success: boolean; rowsAffected: number };
      expect(insNamedChk.success).toBe(true);
      expect(insNamedChk.rowsAffected).toBe(1);

      // 5. Attached database positional/options shift with dotted/hyphenated column and col alias
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_mut",
      });
      try {
        await adapter.executeWriteQuery(
          `CREATE TABLE aux_mut.aux_docs (id INTEGER PRIMARY KEY, "my.col" TEXT, "my-col" TEXT)`,
        );
        // Direct calls must not perform attached-DB positional shifts
        const directAuxErr = (await tools.get("sqlite_json_insert")?.({
          table: "aux_mut",
          column: "aux_docs",
          data: "my.col",
          otherColumns: { a: 1 },
        })) as { success: boolean; code: string };
        expect(directAuxErr.success).toBe(false);
        expect(directAuxErr.code).toBe("TABLE_NOT_FOUND");

        const auxIns1 = (await codeModeTools.get("sqlite_json_insert")?.({
          table: "aux_mut",
          column: "aux_docs",
          data: "my.col",
          otherColumns: { a: 1 },
        })) as { success: boolean; rowsAffected: number };
        expect(auxIns1.success).toBe(true);
        expect(auxIns1.rowsAffected).toBe(1);

        const auxIns2 = (await codeModeTools.get("sqlite_json_insert")?.({
          table: "aux_mut",
          column: "aux_docs",
          data: { col: "my-col", data: { a: 2 }, otherColumns: { id: 10 } },
        })) as { success: boolean; rowsAffected: number };
        expect(auxIns2.success).toBe(true);
        expect(auxIns2.rowsAffected).toBe(1);

        const auxUpd = (await codeModeTools.get("sqlite_json_update")?.({
          table: "aux_mut",
          column: "aux_docs",
          path: "my-col",
          whereClause: "$.a",
          value: 99,
          conditions: { id: 10 },
        })) as { success: boolean; rowsAffected: number };
        expect(auxUpd.success).toBe(true);
        expect(auxUpd.rowsAffected).toBe(1);
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_mut" });
      }

      // 6. Reject non-JSON JS objects (RegExp, Error) in insert, update, and merge
      const insRegex = (await tools.get("sqlite_json_insert")?.({
        table: "documents",
        column: "data",
        data: /abc/,
      })) as { success: boolean; code: string; error: string };
      expect(insRegex.success).toBe(false);
      expect(insRegex.code).toBe("VALIDATION_ERROR");

      const updError = (await tools.get("sqlite_json_update")?.({
        table: "documents",
        column: "data",
        path: "$.title",
        value: new Error("boom"),
      })) as { success: boolean; code: string; error: string };
      expect(updError.success).toBe(false);
      expect(updError.code).toBe("VALIDATION_ERROR");

      const mergeRegex = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { rx: /abc/ },
      })) as { success: boolean; code: string; error: string };
      expect(mergeRegex.success).toBe(false);
      expect(mergeRegex.code).toBe("VALIDATION_ERROR");

      const mergeError = (await tools.get("sqlite_json_merge")?.({
        table: "documents",
        column: "data",
        mergeData: { err: new Error("boom") },
        deep: true,
      })) as { success: boolean; code: string; error: string };
      expect(mergeError.success).toBe(false);
      expect(mergeError.code).toBe("VALIDATION_ERROR");

      // 7. Reject shifted dotted table on direct call, and recover in Code Mode
      const directShiftedMergeErr = (await tools.get("sqlite_json_merge")?.({
        table: "documents.data",
        column: "not json",
        mergeData: { id: 1 },
      })) as { success: boolean; code: string; error: string };
      expect(directShiftedMergeErr.success).toBe(false);
      expect(directShiftedMergeErr.code).toBe("TABLE_NOT_FOUND");

      const shiftedMergeInvalidStr = (await codeModeTools.get("sqlite_json_merge")?.({
        table: "documents.data",
        column: "not json",
        mergeData: { id: 1 },
      })) as { success: boolean; code: string; error: string };
      expect(shiftedMergeInvalidStr.success).toBe(false);
      expect(shiftedMergeInvalidStr.code).toBe("VALIDATION_ERROR");
    });

    it("should preserve CHECK constraint errors on STRICT BLOB columns and omit stale lastInsertRowid on WITHOUT ROWID tables", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE strict_blob_events (
          id INTEGER PRIMARY KEY,
          priority INTEGER NOT NULL DEFAULT 1 CHECK (priority >= 1),
          blob_doc BLOB NOT NULL
        ) STRICT
      `);

      const checkFailRes = (await tools.get("sqlite_json_insert")?.({
        table: "strict_blob_events",
        column: "blob_doc",
        data: { status: "failed" },
        otherColumns: { priority: 0 },
      })) as { success: boolean; code: string; error: string };

      expect(checkFailRes.success).toBe(false);
      expect(checkFailRes.code).toBe("CONSTRAINT_VIOLATION");
      expect(checkFailRes.error).toMatch(/CHECK constraint failed/i);

      const seededRow = (await tools.get("sqlite_json_insert")?.({
        table: "documents",
        column: "data",
        data: { marker: "seed" },
        otherColumns: { id: 777 },
      })) as { success: boolean; lastInsertRowid?: number };
      expect(seededRow.success).toBe(true);
      expect(seededRow.lastInsertRowid).toBe(777);

      await adapter.executeWriteQuery(`
        CREATE TABLE tenant_configs_wr (
          doc_key TEXT PRIMARY KEY,
          config TEXT NOT NULL
        ) STRICT, WITHOUT ROWID
      `);

      const wrRes = (await tools.get("sqlite_json_insert")?.({
        table: "tenant_configs_wr",
        column: "config",
        data: { theme: "dark" },
        otherColumns: { doc_key: "tenant:acme" },
      })) as {
        success: boolean;
        rowsAffected: number;
        lastInsertRowid?: number;
      };

      expect(wrRes.success).toBe(true);
      expect(wrRes.rowsAffected).toBe(1);
      expect(wrRes.lastInsertRowid).toBeUndefined();
    });
  });
});

