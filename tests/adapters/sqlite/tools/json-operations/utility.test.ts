/**
 * JSON Operations Tools Tests - Utility
 *
 * Tests for SQLite JSON1 utility tools:
 * array_length, keys, each, pretty, jsonb_convert, storage_info, normalize_column.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Utility", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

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

      const directArrPathErr = (await tools.get("sqlite_json_array_length")?.({
        tableName: "dot.len_tbl",
        columnName: "my.doc",
        arrayPath: ["$.tags"],
      })) as { success: boolean; code: string };
      expect(directArrPathErr.success).toBe(false);
      expect(directArrPathErr.code).toBe("VALIDATION_ERROR");

      const dottedRes = (await tools.get("sqlite_json_array_length")?.({
        tableName: "dot.len_tbl",
        columnName: "my.doc",
        arrayPath: "$.tags",
      })) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rowCount).toBe(4);
      expect(dottedRes.lengths).toEqual([3, null, null, null]);

      const cmDottedArrPath = (await codeModeTools.get("sqlite_json_array_length")?.({
        tableName: "dot.len_tbl",
        columnName: "my.doc",
        arrayPath: ["$.tags"],
      })) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(cmDottedArrPath.success).toBe(true);
      expect(cmDottedArrPath.rowCount).toBe(4);
      expect(cmDottedArrPath.lengths).toEqual([3, null, null, null]);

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

      const cmCondStr = (await api.json["arrayLength"]?.(
        ".lead_len",
        "doc",
        "id = 1",
      )) as {
        success: boolean;
        lengths: (number | null)[];
      };
      expect(cmCondStr.success).toBe(true);
      expect(cmCondStr.lengths).toEqual([4]);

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

    it("should resolve literal table-prefixed columns, 3-part schema.table.column refs, WITHOUT ROWID rowid errors, and positional condition keys", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE pfx_len_tbl (id INTEGER PRIMARY KEY, "pfx_len_tbl.doc" TEXT, "pfx_len_tbl.tag" TEXT, mode TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_len_tbl VALUES (1, '{"arr": [1, 2]}', 'alpha', 'fast'), (2, '{"arr": [1, 2, 3, 4]}', 'beta', 'slow')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE nr_len_tbl (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO nr_len_tbl VALUES ('k1', '[1, 2]')`,
      );

      // Literal table-prefixed column + condition
      const pfxRes = (await tools.get("sqlite_json_array_length")?.({
        table: "pfx_len_tbl",
        column: "pfx_len_tbl.doc",
        path: "$.arr",
        conditions: [{ column: "pfx_len_tbl.tag", operator: "=", value: "alpha" }],
      })) as {
        success: boolean;
        lengths: (number | null)[];
      };
      expect(pfxRes.success).toBe(true);
      expect(pfxRes.lengths).toEqual([2]);

      // 3-part schema.table.column reference (literal path in Direct MCP; JSON-encoded array path in Code Mode)
      const directJsonStrPathErr = (await tools.get("sqlite_json_array_length")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: '["$.tags"]',
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 2 }],
      })) as { success: boolean; code: string };
      expect(directJsonStrPathErr.success).toBe(false);
      expect(directJsonStrPathErr.code).toBe("INVALID_JSON_PATH");

      const threePartRes = (await tools.get("sqlite_json_array_length")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: "$.tags",
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        lengths: (number | null)[];
      };
      expect(threePartRes.success).toBe(true);
      expect(threePartRes.lengths).toEqual([3]);

      const cmThreePartRes = (await codeModeTools.get("sqlite_json_array_length")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: '["$.tags"]',
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        lengths: (number | null)[];
      };
      expect(cmThreePartRes.success).toBe(true);
      expect(cmThreePartRes.lengths).toEqual([3]);

      // WITHOUT ROWID rowid condition pre-validation
      const nrRes = (await tools.get("sqlite_json_array_length")?.({
        table: "nr_len_tbl",
        column: "doc",
        conditions: { rowid: 1 },
      })) as {
        success: boolean;
        code: string;
        details?: Record<string, unknown>;
      };
      expect(nrRes.success).toBe(false);
      expect(nrRes.code).toBe("COLUMN_NOT_FOUND");
      expect(nrRes.details?.["sql"]).toBeUndefined();

      // Code Mode positional condition map with { mode: "slow" } and multi-path array rejection
      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmModeFilter = (await api.json["arrayLength"]?.(
        "pfx_len_tbl",
        "pfx_len_tbl.doc",
        "$.arr",
        { mode: "slow" },
      )) as {
        success: boolean;
        rowCount: number;
        lengths: (number | null)[];
      };
      expect(cmModeFilter.success).toBe(true);
      expect(cmModeFilter.rowCount).toBe(1);
      expect(cmModeFilter.lengths).toEqual([4]);

      const cmMultiPath = (await api.json["arrayLength"]?.(
        "json_docs",
        "data",
        ["$.tags", "$.other"],
      )) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(cmMultiPath.success).toBe(false);
      expect(cmMultiPath.code).toBe("VALIDATION_ERROR");
      expect(cmMultiPath.error).toContain("path:");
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

    it("should resolve literal table-prefixed columns, JSON-encoded single-element path strings, WITHOUT ROWID rowid errors, and field/arrayPath aliases", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE pfx_keys_tbl (id INTEGER PRIMARY KEY, "pfx_keys_tbl.doc" TEXT, "pfx_keys_tbl.tag" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_keys_tbl VALUES (1, '{"nested": {"k1": 1, "k2": 2}}', 'alpha'), (2, '{"nested": {"k3": 3}}', 'beta')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE nr_keys_tbl (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO nr_keys_tbl VALUES ('k1', '{"x": 1}')`,
      );

      // Direct MCP keeps JSON-encoded array strings literal; Code Mode unwraps them
      const directJsonStrPathErr = (await tools.get("sqlite_json_keys")?.({
        table: "pfx_keys_tbl",
        field: "pfx_keys_tbl.doc",
        arrayPath: '["$.nested"]',
        conditions: [
          { column: "pfx_keys_tbl.tag", operator: "=", value: "alpha" },
        ],
      })) as {
        success: boolean;
        code: string;
      };
      expect(directJsonStrPathErr.success).toBe(false);
      expect(directJsonStrPathErr.code).toBe("INVALID_JSON_PATH");

      const pfxRes = (await tools.get("sqlite_json_keys")?.({
        table: "pfx_keys_tbl",
        field: "pfx_keys_tbl.doc",
        arrayPath: "$.nested",
        conditions: [
          { column: "pfx_keys_tbl.tag", operator: "=", value: "alpha" },
        ],
      })) as {
        success: boolean;
        keys: string[];
      };
      expect(pfxRes.success).toBe(true);
      expect(pfxRes.keys).toEqual(["k1", "k2"]);

      const cmPfxRes = (await codeModeTools.get("sqlite_json_keys")?.({
        table: "pfx_keys_tbl",
        field: "pfx_keys_tbl.doc",
        arrayPath: '["$.nested"]',
        conditions: [
          { column: "pfx_keys_tbl.tag", operator: "=", value: "alpha" },
        ],
      })) as {
        success: boolean;
        keys: string[];
      };
      expect(cmPfxRes.success).toBe(true);
      expect(cmPfxRes.keys).toEqual(["k1", "k2"]);

      const nrRes = (await tools.get("sqlite_json_keys")?.({
        table: "nr_keys_tbl",
        column: "doc",
        conditions: { rowid: 1 },
      })) as {
        success: boolean;
        code: string;
        details?: Record<string, unknown>;
      };
      expect(nrRes.success).toBe(false);
      expect(nrRes.code).toBe("COLUMN_NOT_FOUND");
      expect(nrRes.details?.["sql"]).toBeUndefined();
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

      // Binary JSONB scalar blobs (jsonb('100') and jsonb('1.5')) should not corrupt header byte as ASCII digit
      const jsonbRows = await adapter.executeReadQuery(
        "SELECT jsonb('100') as b_int, jsonb('1.5') as b_float",
      );
      const bInt = jsonbRows.rows?.[0]?.["b_int"];
      const bFloat = jsonbRows.rows?.[0]?.["b_float"];
      const prettyInt = (await tools.get("sqlite_json_pretty")?.({
        json: bInt,
      })) as { success: boolean; formatted: string };
      expect(prettyInt.success).toBe(true);
      expect(prettyInt.formatted).toBe("100");

      const prettyFloat = (await tools.get("sqlite_json_pretty")?.({
        json: bFloat,
      })) as { success: boolean; formatted: string };
      expect(prettyFloat.success).toBe(true);
      expect(prettyFloat.formatted).toBe("1.5");

      // Invalid JSON5 inside Buffer should be rejected with MALFORMED_JSON
      const json5Buf = (await tools.get("sqlite_json_pretty")?.({
        json: Buffer.from("{a: 1}"),
      })) as { success: boolean; code?: string };
      expect(json5Buf.success).toBe(false);
      expect(json5Buf.code).toBe("MALFORMED_JSON");

      // Top-level Set and Map instances
      const setRes = (await formatFn?.(new Set([1, 2, 3]))) as {
        success: boolean;
        formatted: string;
      };
      expect(setRes.success).toBe(true);
      expect(JSON.parse(setRes.formatted)).toEqual([1, 2, 3]);

      const mapRes = (await formatFn?.(new Map([["k", 42]]))) as {
        success: boolean;
        formatted: string;
      };
      expect(mapRes.success).toBe(true);
      expect(JSON.parse(mapRes.formatted)).toEqual({ k: 42 });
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

    it("should handle corrupt JSONB blobs, preserve SQL numeric/Infinity values, support dotted identifiers, OCC, and Code Mode positional args", async () => {
      setJsonbSupported(true);
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.j11_tbl" (id INTEGER PRIMARY KEY, "my.doc" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.j11_tbl" (id, "my.doc") VALUES (1, '{"a":1}'), (2, X'CC04FFFFFFFF'), (3, 'not json'), (4, 42), (5, 1e999), (6, NULL)`,
      );

      // Code Mode 3rd positional condition map should filter to id=1 only
      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmConvert = (await (
        api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
      )["convert"]?.("dot.j11_tbl", "my.doc", { id: 1 })) as {
        success: boolean;
        rowsAffected: number;
        hint?: string;
      };
      expect(cmConvert.success).toBe(true);
      expect(cmConvert.rowsAffected).toBe(1);
      expect(cmConvert.hint).toBeUndefined();

      // Convert remaining table with table-qualified dotted column
      const fullConvert = (await tools.get("sqlite_jsonb_convert")?.({
        tableName: "dot.j11_tbl",
        columnName: '"dot.j11_tbl"."my.doc"',
      })) as {
        success: boolean;
        rowsAffected: number;
        hint?: string;
      };
      expect(fullConvert.success).toBe(true);
      expect(fullConvert.rowsAffected).toBe(0);
      expect(fullConvert.hint).toBe("Skipped 2 rows with malformed JSON.");

      // Verify SQL integer (id=4) and Infinity real (id=5) were NOT overwritten as blobs
      const typeCheck = await adapter.executeReadQuery(
        `SELECT id, typeof("my.doc") as t FROM "dot.j11_tbl" WHERE id IN (4, 5) ORDER BY id`,
      );
      expect(typeCheck.rows).toEqual([
        { id: 4, t: "integer" },
        { id: 5, t: "real" },
      ]);

      // OCC protection: cannot convert _version column and requires expectedVersion
      await adapter.executeWriteQuery(
        `CREATE TABLE occ_j11 (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER DEFAULT 1)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO occ_j11 (id, doc, _version) VALUES (1, '{"x":1}', 2)`,
      );

      const convertVersionCol = (await tools.get("sqlite_jsonb_convert")?.({
        table: "occ_j11",
        column: "_version",
      })) as { success: boolean; code?: string };
      expect(convertVersionCol.success).toBe(false);
      expect(convertVersionCol.code).toBe("VALIDATION_ERROR");

      const missingVer = (await tools.get("sqlite_jsonb_convert")?.({
        table: "occ_j11",
        column: "doc",
        where: { id: 1 },
      })) as {
        success: boolean;
        code?: string;
        details?: { conflictType?: string };
      };
      expect(missingVer.success).toBe(false);
      expect(missingVer.code).toBe("CONFLICT_ERROR");
      expect(missingVer.details?.conflictType).toBe("missing_expected_version");

      const mismatchVer = (await tools.get("sqlite_jsonb_convert")?.({
        table: "occ_j11",
        column: "doc",
        where: { id: 1 },
        expectedVersion: 1,
      })) as {
        success: boolean;
        code?: string;
        details?: { conflictType?: string };
      };
      expect(mismatchVer.success).toBe(false);
      expect(mismatchVer.code).toBe("CONFLICT_ERROR");
      expect(mismatchVer.details?.conflictType).toBe(
        "version_mismatch_or_not_found",
      );

      const validOcc = (await tools.get("sqlite_jsonb_convert")?.({
        table: "occ_j11",
        column: "doc",
        where: { id: 1 },
        expectedVersion: 2,
      })) as { success: boolean; rowsAffected: number };
      expect(validOcc.success).toBe(true);
      expect(validOcc.rowsAffected).toBe(1);

      // Re-running on already-JSONB row with matching expectedVersion (3) should succeed with rowsAffected: 0
      const idempotentOcc = (await tools.get("sqlite_jsonb_convert")?.({
        table: "occ_j11",
        column: "doc",
        where: { id: 1 },
        expectedVersion: 3,
      })) as { success: boolean; rowsAffected: number };
      expect(idempotentOcc.success).toBe(true);
      expect(idempotentOcc.rowsAffected).toBe(0);

      // Code Mode positional condition map with "type" column key and numeric string expectedVersion
      await adapter.executeWriteQuery(
        `CREATE TABLE occ_type_j11 (id INTEGER PRIMARY KEY, type TEXT, doc BLOB, _version INTEGER DEFAULT 1)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO occ_type_j11 (id, type, doc, _version) VALUES (1, 'article', '{"a":1}', 2), (2, 'note', '{"b":2}', 2)`,
      );
      const cmConvertType = (await (
        api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
      )["jsonbConvert"]?.("occ_type_j11", "doc", { type: "article" }, "2")) as {
        success: boolean;
        rowsAffected: number;
      };
      expect(cmConvertType.success).toBe(true);
      expect(cmConvertType.rowsAffected).toBe(1);

      // Literal table-prefixed columns, 3-part schema.table.column, WITHOUT ROWID rowid error, corrupted _version, and "version" condition map
      await adapter.executeWriteQuery(
        `CREATE TABLE pfx_conv_j11 (id INTEGER PRIMARY KEY, version TEXT, "pfx_conv_j11.doc" BLOB, "pfx_conv_j11.tag" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_conv_j11 VALUES (1, 'v1', '{"a":1}', 'alpha'), (2, 'v2', '{"b":2}', 'beta')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE nr_conv_j11 (k TEXT PRIMARY KEY, doc BLOB) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO nr_conv_j11 VALUES ('k1', '{"a":1}')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE bad_occ_j11 (id INTEGER PRIMARY KEY, doc BLOB, _version TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO bad_occ_j11 VALUES (1, '{"a":1}', '1')`,
      );

      // Convert literal table-prefixed column with condition on literal table-prefixed column
      const pfxConvRes = (await tools.get("sqlite_jsonb_convert")?.({
        table: "pfx_conv_j11",
        field: "pfx_conv_j11.doc",
        conditions: [
          { column: "pfx_conv_j11.tag", operator: "=", value: "alpha" },
        ],
      })) as { success: boolean; rowsAffected: number };
      expect(pfxConvRes.success).toBe(true);
      expect(pfxConvRes.rowsAffected).toBe(1);

      // Code Mode positional condition map with column named "version" (non-numeric value 'v2')
      const cmVersionColRes = (await api.json["jsonbConvert"]?.(
        "pfx_conv_j11",
        "pfx_conv_j11.doc",
        { version: "v2" },
      )) as { success: boolean; rowsAffected: number };
      expect(cmVersionColRes.success).toBe(true);
      expect(cmVersionColRes.rowsAffected).toBe(1);

      // 3-part schema.table.column reference (literal string in Direct MCP; array container gated to Code Mode)
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_conv_j11 VALUES (3, 'v3', '{"c":3}', 'gamma'), (4, 'v4', '{"d":4}', 'delta')`,
      );
      const directArrColErr = (await tools.get("sqlite_jsonb_convert")?.({
        table: "main.pfx_conv_j11",
        column: ["main.pfx_conv_j11.pfx_conv_j11.doc"],
        conditions: [{ column: "main.pfx_conv_j11.id", operator: "=", value: 3 }],
      })) as { success: boolean; code?: string };
      expect(directArrColErr.success).toBe(false);
      expect(directArrColErr.code).toBe("VALIDATION_ERROR");

      const threePartConvRes = (await tools.get("sqlite_jsonb_convert")?.({
        table: "main.pfx_conv_j11",
        column: "main.pfx_conv_j11.pfx_conv_j11.doc",
        conditions: [{ column: "main.pfx_conv_j11.id", operator: "=", value: 3 }],
      })) as { success: boolean; rowsAffected: number };
      expect(threePartConvRes.success).toBe(true);
      expect(threePartConvRes.rowsAffected).toBe(1);

      const cmThreePartConvRes = (await codeModeTools.get(
        "sqlite_jsonb_convert",
      )?.({
        table: "main.pfx_conv_j11",
        column: ["main.pfx_conv_j11.pfx_conv_j11.doc"],
        conditions: [{ column: "main.pfx_conv_j11.id", operator: "=", value: 4 }],
      })) as { success: boolean; rowsAffected: number };
      expect(cmThreePartConvRes.success).toBe(true);
      expect(cmThreePartConvRes.rowsAffected).toBe(1);

      // WITHOUT ROWID rowid condition pre-validation (no details.sql leaked)
      const nrConvRes = (await tools.get("sqlite_jsonb_convert")?.({
        table: "nr_conv_j11",
        column: "doc",
        conditions: { rowid: 1 },
      })) as {
        success: boolean;
        code: string;
        details?: Record<string, unknown>;
      };
      expect(nrConvRes.success).toBe(false);
      expect(nrConvRes.code).toBe("COLUMN_NOT_FOUND");
      expect(nrConvRes.details?.["sql"]).toBeUndefined();

      // Corrupted text _version should not match integer expectedVersion
      const badOccRes = (await tools.get("sqlite_jsonb_convert")?.({
        table: "bad_occ_j11",
        column: "doc",
        where: { id: 1 },
        expectedVersion: 1,
      })) as {
        success: boolean;
        code?: string;
        details?: { conflictType?: string };
      };
      expect(badOccRes.success).toBe(false);
      expect(badOccRes.code).toBe("CONFLICT_ERROR");
      expect(badOccRes.details?.conflictType).toBe(
        "version_mismatch_or_not_found",
      );

      // STRICT table TEXT column and generated column rejection, wrong-schema rowid condition, null optionals, and Code Mode ("main", table, col)
      await adapter.executeWriteQuery(
        `CREATE TABLE strict_conv_j11 (id INT PRIMARY KEY, doc TEXT, any_doc ANY) STRICT`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO strict_conv_j11 VALUES (1, '{"a":1}', '{"b":2}')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE gen_conv_j11 (id INTEGER PRIMARY KEY, doc TEXT, gen_doc TEXT GENERATED ALWAYS AS (doc) VIRTUAL)`,
      );

      const strictTextConv = (await tools.get("sqlite_jsonb_convert")?.({
        tbl: "strict_conv_j11",
        dataColumn: "doc",
        schema: "main",
        conditions: null,
        whereClause: null,
        expectedVersion: null,
      })) as { success: boolean; code?: string };
      expect(strictTextConv.success).toBe(false);
      expect(strictTextConv.code).toBe("VALIDATION_ERROR");

      const strictAnyConv = (await api.json["jsonbConvert"]?.(
        "main",
        "strict_conv_j11",
        "any_doc",
      )) as { success: boolean; rowsAffected: number };
      expect(strictAnyConv.success).toBe(true);
      expect(strictAnyConv.rowsAffected).toBe(1);

      const genColConv = (await tools.get("sqlite_jsonb_convert")?.({
        table: "gen_conv_j11",
        column: "gen_doc",
      })) as { success: boolean; code?: string };
      expect(genColConv.success).toBe(false);
      expect(genColConv.code).toBe("VALIDATION_ERROR");

      const wrongSchemaRowidConv = (await tools.get("sqlite_jsonb_convert")?.({
        table: "main.pfx_conv_j11",
        column: "pfx_conv_j11.doc",
        conditions: [
          { column: "temp.pfx_conv_j11.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code?: string };
      expect(wrongSchemaRowidConv.success).toBe(false);
      expect(wrongSchemaRowidConv.code).toBe("COLUMN_NOT_FOUND");

      // Dotted table.column single-arg/2-arg and collection alias support
      await adapter.executeWriteQuery(
        `INSERT INTO strict_conv_j11 VALUES (2, '{"a":2}', '{"b":3}'), (3, '{"a":3}', '{"b":4}')`,
      );
      const dottedConvRes = (await api.json["jsonbConvert"]?.(
        "strict_conv_j11.any_doc",
        { id: 2 },
      )) as { success: boolean; rowsAffected: number };
      expect(dottedConvRes.success).toBe(true);
      expect(dottedConvRes.rowsAffected).toBe(1);

      const collAliasConvRes = (await api.json["jsonbConvert"]?.("main", {
        collection: "strict_conv_j11",
        column: "any_doc",
        where: { id: 3 },
      })) as { success: boolean; rowsAffected: number };
      expect(collAliasConvRes.success).toBe(true);
      expect(collAliasConvRes.rowsAffected).toBe(1);

      // Single WhereCondition object in 3-arg and 2-arg dotted positional calls, tuple/Map unwrapping, and table: null fallback
      await adapter.executeWriteQuery(
        `INSERT INTO strict_conv_j11 VALUES (4, '{"a":4}', '{"b":5}'), (5, '{"a":5}', '{"b":6}'), (6, '{"a":6}', '{"b":7}'), (7, '{"a":7}', '{"b":8}')`,
      );
      const wc3ArgConvRes = (await api.json["jsonbConvert"]?.(
        "strict_conv_j11",
        "any_doc",
        { column: "id", operator: "=", value: 4 },
      )) as { success: boolean; rowsAffected: number };
      expect(wc3ArgConvRes.success).toBe(true);
      expect(wc3ArgConvRes.rowsAffected).toBe(1);

      const wc2ArgDottedConvRes = (await api.json["jsonbConvert"]?.(
        '"strict_conv_j11.any_doc"',
        { column: "id", operator: "=", value: 5 },
      )) as { success: boolean; rowsAffected: number };
      expect(wc2ArgDottedConvRes.success).toBe(true);
      expect(wc2ArgDottedConvRes.rowsAffected).toBe(1);

      const tupleConvRes = (await api.json["jsonbConvert"]?.([
        "strict_conv_j11",
        "any_doc",
        { id: 6 },
      ])) as { success: boolean; rowsAffected: number };
      expect(tupleConvRes.success).toBe(true);
      expect(tupleConvRes.rowsAffected).toBe(1);

      const nullTblDottedConvRes = (await api.json["jsonbConvert"]?.({
        table: null,
        column: "strict_conv_j11.any_doc",
        where: { id: 7 },
      })) as { success: boolean; rowsAffected: number };
      expect(nullTblDottedConvRes.success).toBe(true);
      expect(nullTblDottedConvRes.rowsAffected).toBe(1);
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

    it("should classify corrupt JSONB blobs as invalid, support dotted identifiers, conditions, and Code Mode positional args", async () => {
      setJsonbSupported(true);
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.info_tbl" (id INTEGER PRIMARY KEY, type TEXT, "my.doc" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.info_tbl" (id, type, "my.doc") VALUES (1, 'article', '{"a":1}'), (2, 'note', jsonb('{"b":2}')), (3, 'other', X'CC04FFFFFFFF'), (4, 'other', 'broken'), (5, 'other', 42), (6, 'other', NULL)`,
      );

      const infoRes = (await tools.get("sqlite_json_storage_info")?.({
        tableName: "dot.info_tbl",
        columnName: '"dot.info_tbl"."my.doc"',
      })) as {
        success: boolean;
        sampleSize: number;
        formats: {
          text: number;
          jsonb: number;
          null: number;
          invalid: number;
          unknown: number;
        };
      };
      expect(infoRes.success).toBe(true);
      expect(infoRes.sampleSize).toBe(6);
      expect(infoRes.formats).toEqual({
        text: 1,
        jsonb: 1,
        null: 1,
        invalid: 2,
        unknown: 1,
      });

      // Hex string sampleSize should fail validation
      const hexRes = (await tools.get("sqlite_json_storage_info")?.({
        table: "json_docs",
        column: "data",
        sampleSize: "0x10",
      })) as { success: boolean; code?: string };
      expect(hexRes.success).toBe(false);
      expect(hexRes.code).toBe("VALIDATION_ERROR");

      // Code Mode storage alias with positional sampleSize and condition map (including "type" key)
      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmStorage = (await (
        api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
      )["storage"]?.("dot.info_tbl", "my.doc", 10, { type: "note" })) as {
        success: boolean;
        sampleSize: number;
        formats: { jsonb: number };
      };
      expect(cmStorage.success).toBe(true);
      expect(cmStorage.sampleSize).toBe(1);
      expect(cmStorage.formats.jsonb).toBe(1);

      const cmStorageCondOnly = (await api.json["storageInfo"]?.(
        "dot.info_tbl",
        "my.doc",
        { type: "article" },
      )) as {
        success: boolean;
        sampleSize: number;
        formats: { text: number };
      };
      expect(cmStorageCondOnly.success).toBe(true);
      expect(cmStorageCondOnly.sampleSize).toBe(1);
      expect(cmStorageCondOnly.formats.text).toBe(1);

      // Literal table-prefixed columns, 3-part schema.table.column, WITHOUT ROWID rowid error, and "sample"/"limit" condition map
      await adapter.executeWriteQuery(
        `CREATE TABLE pfx_info_j11 (id INTEGER PRIMARY KEY, sample TEXT, "pfx_info_j11.doc" BLOB, "pfx_info_j11.tag" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_info_j11 VALUES (1, 's1', '{"a":1}', 'alpha'), (2, 's2', jsonb('{"b":2}'), 'beta')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE nr_info_j11 (k TEXT PRIMARY KEY, doc BLOB) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO nr_info_j11 VALUES ('k1', '{"a":1}')`,
      );

      const pfxInfoRes = (await tools.get("sqlite_json_storage_info")?.({
        table: "pfx_info_j11",
        field: "pfx_info_j11.doc",
        conditions: [
          { column: "pfx_info_j11.tag", operator: "=", value: "alpha" },
        ],
      })) as {
        success: boolean;
        sampleSize: number;
        formats: { text: number };
      };
      expect(pfxInfoRes.success).toBe(true);
      expect(pfxInfoRes.sampleSize).toBe(1);
      expect(pfxInfoRes.formats.text).toBe(1);

      // 3-part schema.table.column reference (literal string in Direct MCP; array container gated to Code Mode)
      const directInfoArrColErr = (await tools.get(
        "sqlite_json_storage_info",
      )?.({
        table: "main.pfx_info_j11",
        column: ["main.pfx_info_j11.pfx_info_j11.doc"],
        conditions: [{ column: "main.pfx_info_j11.id", operator: "=", value: 2 }],
      })) as { success: boolean; code?: string };
      expect(directInfoArrColErr.success).toBe(false);
      expect(directInfoArrColErr.code).toBe("VALIDATION_ERROR");

      const threePartInfoRes = (await tools.get("sqlite_json_storage_info")?.({
        table: "main.pfx_info_j11",
        column: "main.pfx_info_j11.pfx_info_j11.doc",
        conditions: [{ column: "main.pfx_info_j11.id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        sampleSize: number;
        formats: { jsonb: number };
      };
      expect(threePartInfoRes.success).toBe(true);
      expect(threePartInfoRes.sampleSize).toBe(1);
      expect(threePartInfoRes.formats.jsonb).toBe(1);

      const cmThreePartInfoRes = (await codeModeTools.get(
        "sqlite_json_storage_info",
      )?.({
        table: "main.pfx_info_j11",
        column: ["main.pfx_info_j11.pfx_info_j11.doc"],
        conditions: [{ column: "main.pfx_info_j11.id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        sampleSize: number;
        formats: { jsonb: number };
      };
      expect(cmThreePartInfoRes.success).toBe(true);
      expect(cmThreePartInfoRes.sampleSize).toBe(1);
      expect(cmThreePartInfoRes.formats.jsonb).toBe(1);

      // Code Mode positional condition map with column named "sample" (non-numeric value 's2')
      const cmSampleColRes = (await api.json["storageInfo"]?.(
        "pfx_info_j11",
        "pfx_info_j11.doc",
        { sample: "s2" },
      )) as {
        success: boolean;
        sampleSize: number;
        formats: { jsonb: number };
      };
      expect(cmSampleColRes.success).toBe(true);
      expect(cmSampleColRes.sampleSize).toBe(1);
      expect(cmSampleColRes.formats.jsonb).toBe(1);

      // WITHOUT ROWID rowid condition pre-validation (no details.sql leaked)
      const nrInfoRes = (await tools.get("sqlite_json_storage_info")?.({
        table: "nr_info_j11",
        column: "doc",
        conditions: { rowid: 1 },
      })) as {
        success: boolean;
        code: string;
        details?: Record<string, unknown>;
      };
      expect(nrInfoRes.success).toBe(false);
      expect(nrInfoRes.code).toBe("COLUMN_NOT_FOUND");
      expect(nrInfoRes.details?.["sql"]).toBeUndefined();

      // STRICT TEXT column recommendation, tbl/dataColumn/schema/maxResults aliases, null optionals, wrong-schema rowid condition, and Code Mode ("main", table, col)
      await adapter.executeWriteQuery(
        `CREATE TABLE strict_info_j11 (id INT PRIMARY KEY, doc TEXT) STRICT`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO strict_info_j11 VALUES (1, '{"a":1}')`,
      );
      const strictInfoRes = (await tools.get("sqlite_json_storage_info")?.({
        tbl: "strict_info_j11",
        dataColumn: "doc",
        schema: "main",
        maxResults: 5,
        conditions: null,
        whereClause: null,
      })) as {
        success: boolean;
        sampleSize: number;
        recommendation: string;
      };
      expect(strictInfoRes.success).toBe(true);
      expect(strictInfoRes.sampleSize).toBe(1);
      expect(strictInfoRes.recommendation).toContain("STRICT");

      const cmMainInfoRes = (await api.json["storageInfo"]?.(
        "main",
        "strict_info_j11",
        "doc",
      )) as {
        success: boolean;
        sampleSize: number;
      };
      expect(cmMainInfoRes.success).toBe(true);
      expect(cmMainInfoRes.sampleSize).toBe(1);

      const wrongSchemaRowidInfo = (await tools.get(
        "sqlite_json_storage_info",
      )?.({
        table: "main.pfx_info_j11",
        column: "pfx_info_j11.doc",
        conditions: [
          { column: "temp.pfx_info_j11.rowid", operator: "=", value: 1 },
        ],
      })) as { success: boolean; code?: string };
      expect(wrongSchemaRowidInfo.success).toBe(false);
      expect(wrongSchemaRowidInfo.code).toBe("COLUMN_NOT_FOUND");

      // Dotted table.column single-arg/2-arg and collection alias support
      const dottedInfoRes = (await api.json["storageInfo"]?.(
        "strict_info_j11.doc",
        5,
        { id: 1 },
      )) as { success: boolean; sampleSize: number };
      expect(dottedInfoRes.success).toBe(true);
      expect(dottedInfoRes.sampleSize).toBe(1);

      const collAliasInfoRes = (await api.json["storageInfo"]?.("main", {
        collection: "strict_info_j11",
        column: "doc",
      })) as { success: boolean; sampleSize: number };
      expect(collAliasInfoRes.success).toBe(true);
      expect(collAliasInfoRes.sampleSize).toBe(1);

      const colOnlyDottedInfoRes = (await api.json["storageInfo"]?.({
        schema: "main",
        column: "strict_info_j11.doc",
      })) as { success: boolean; sampleSize: number };
      expect(colOnlyDottedInfoRes.success).toBe(true);
      expect(colOnlyDottedInfoRes.sampleSize).toBe(1);

      // Single WhereCondition object in 3-arg and 2-arg dotted positional calls, tuple/Map unwrapping, and table: null fallback
      const wc3ArgInfoRes = (await api.json["storageInfo"]?.(
        "strict_info_j11",
        "doc",
        { column: "id", operator: "=", value: 1 },
      )) as { success: boolean; sampleSize: number };
      expect(wc3ArgInfoRes.success).toBe(true);
      expect(wc3ArgInfoRes.sampleSize).toBe(1);

      const wc2ArgDottedInfoRes = (await api.json["storageInfo"]?.(
        '"strict_info_j11.doc"',
        { column: "id", operator: "=", value: 1 },
      )) as { success: boolean; sampleSize: number };
      expect(wc2ArgDottedInfoRes.success).toBe(true);
      expect(wc2ArgDottedInfoRes.sampleSize).toBe(1);

      const tupleInfoRes = (await api.json["storageInfo"]?.([
        "strict_info_j11",
        "doc",
        5,
      ])) as { success: boolean; sampleSize: number };
      expect(tupleInfoRes.success).toBe(true);
      expect(tupleInfoRes.sampleSize).toBe(1);

      const nullTblDottedInfoRes = (await api.json["storageInfo"]?.({
        table: null,
        column: "strict_info_j11.doc",
      })) as { success: boolean; sampleSize: number };
      expect(nullTblDottedInfoRes.success).toBe(true);
      expect(nullTblDottedInfoRes.sampleSize).toBe(1);
    });
  });

  describe("sqlite_json_normalize_column", () => {
    it("should normalize JSON column with default preserve format", async () => {
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
      })) as {
        success: boolean;
        suggestions?: unknown[];
        message?: string;
      };

      expect(result.success).toBe(true);
    });

    it("should normalize JSON column with explicit preserve outputFormat", async () => {
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
        outputFormat: "preserve",
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });

    it("should preserve 64-bit integer precision during normalization", async () => {
      await adapter.executeWriteQuery(`
        INSERT INTO json_docs (id, data) VALUES
        (10, '{"z": 1, "big": 9007199254740993, "neg": -9007199254740993, "arr": [9007199254740995, {"k": 9007199254740997}]}')
      `);
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 10 }],
      })) as {
        success: boolean;
        normalized: number;
      };
      expect(result.success).toBe(true);
      expect(result.normalized).toBe(1);

      const check = await adapter.executeReadQuery(
        "SELECT data FROM json_docs WHERE id = 10",
      );
      expect(check.rows?.[0]?.["data"]).toBe(
        '{"arr":[9007199254740995,{"k":9007199254740997}],"big":9007199254740993,"neg":-9007199254740993,"z":1}',
      );
    });

    it("should safely record corrupt JSONB blobs and malformed text as errors without crashing", async () => {
      await adapter.executeWriteQuery(`
        INSERT INTO json_docs (id, data) VALUES
        (20, X'CC04FFFFFFFF'),
        (21, '{invalid json'),
        (22, '{"b": 1, "a": 2}')
      `);
      const result = (await tools.get("sqlite_json_normalize_column")?.({
        table: "json_docs",
        column: "data",
        whereClause: "id IN (20, 21, 22)",
      })) as {
        success: boolean;
        normalized: number;
        errors: number;
      };
      expect(result.success).toBe(true);
      expect(result.normalized).toBe(1);
      expect(result.errors).toBe(2);
    });

    it("should support dotted tables/columns, OCC expectedVersion, NULL text PKs, and Code Mode aliases", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.norm_tbl" (
          "pk.id" TEXT PRIMARY KEY,
          "my.doc" TEXT,
          _version INTEGER DEFAULT 1
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.norm_tbl" ("pk.id", "my.doc", _version) VALUES
        ('r1', '{"b": 1, "a": 2}', 1),
        (NULL, '{"y": 1, "x": 2}', 1)
      `);

      // OCC conflict check
      const conflict = (await tools.get("sqlite_json_normalize_column")?.({
        table: "dot.norm_tbl",
        column: "my.doc",
        conditions: { "pk.id": "r1" },
        expectedVersion: 99,
      })) as {
        success: boolean;
        code?: string;
      };
      expect(conflict.success).toBe(false);
      expect(conflict.code).toBe("CONFLICT_ERROR");

      // OCC success + _version increment
      const ok = (await tools.get("sqlite_json_normalize_column")?.({
        table: "dot.norm_tbl",
        column: "my.doc",
        conditions: { "pk.id": "r1" },
        expectedVersion: 1,
      })) as {
        success: boolean;
        normalized: number;
      };
      expect(ok.success).toBe(true);
      expect(ok.normalized).toBe(1);

      const verCheck = await adapter.executeReadQuery(
        'SELECT _version FROM "dot.norm_tbl" WHERE "pk.id" = \'r1\'',
      );
      expect(verCheck.rows?.[0]?.["_version"]).toBe(2);

      // Multiple NULL PK rows via Code Mode normalize alias with positional outputFormat, conditions, and expectedVersion
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.norm_tbl" ("pk.id", "my.doc", _version) VALUES
        (NULL, '{"d": 1, "c": 2}', 1)
      `);
      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmRes = (await (
        api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
      )["normalize"]?.(
        "dot.norm_tbl",
        "my.doc",
        "TEXT",
        '"pk.id" IS NULL',
        1,
      )) as {
        success: boolean;
        normalized: number;
        unchanged: number;
      };
      expect(cmRes.success).toBe(true);
      expect(cmRes.normalized).toBe(2);
      expect(cmRes.unchanged).toBe(0);

      const nullPkRows = await adapter.executeReadQuery(
        'SELECT "my.doc" FROM "dot.norm_tbl" WHERE "pk.id" IS NULL ORDER BY _rowid_',
      );
      expect(nullPkRows.rows).toEqual([
        { "my.doc": '{"x":2,"y":1}' },
        { "my.doc": '{"c":2,"d":1}' },
      ]);

      // Invalid positional outputFormat string in Code Mode should fail with VALIDATION_ERROR, not COLUMN_NOT_FOUND or TABLE_NOT_FOUND
      const cmInvalidFmt = (await api.json["normalizeColumn"]?.(
        "dot.norm_tbl",
        "my.doc",
        "invalid_format",
      )) as {
        success: boolean;
        code?: string;
      };
      expect(cmInvalidFmt.success).toBe(false);
      expect(cmInvalidFmt.code).toBe("VALIDATION_ERROR");

      const cmInvalidFmtSimpleTbl = (await api.json["normalizeColumn"]?.(
        "json_docs",
        "data",
        "xml",
      )) as {
        success: boolean;
        code?: string;
      };
      expect(cmInvalidFmtSimpleTbl.success).toBe(false);
      expect(cmInvalidFmtSimpleTbl.code).toBe("VALIDATION_ERROR");

      // 3-arg attached-DB positional call and Set/Array schema+table+column+outputFormat unwrapping
      const rawDb = (
        adapter as unknown as { db: { exec: (sql: string) => void } }
      ).db;
      rawDb.exec(`ATTACH DATABASE ':memory:' AS aux_norm`);
      await adapter.executeWriteQuery(
        `CREATE TABLE aux_norm.aux_tbl (id INTEGER PRIMARY KEY, doc BLOB)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO aux_norm.aux_tbl VALUES (1, '{"b": 1, "a": 2}')`,
      );
      const cmAuxNorm = (await api.json["normalizeColumn"]?.(
        "aux_norm",
        "aux_tbl",
        "doc",
      )) as {
        success: boolean;
        normalized: number;
      };
      expect(cmAuxNorm.success).toBe(true);
      expect(cmAuxNorm.normalized).toBe(1);

      const cmSetNorm = (await api.json["normalizeColumn"]?.({
        schema: new Set(["aux_norm"]),
        tableName: ["aux_tbl"],
        columnName: new Set(["doc"]),
        targetFormat: new Set(["jsonb"]),
      })) as {
        success: boolean;
        normalized: number;
        outputFormat: string;
      };
      expect(cmSetNorm.success).toBe(true);
      expect(cmSetNorm.normalized).toBe(1);
      expect(cmSetNorm.outputFormat).toBe("jsonb");
      rawDb.exec(`DETACH DATABASE aux_norm`);

      // Keyless table with shadowed _rowid_ column should use unshadowed rowid alias without overwriting duplicate rows
      await adapter.executeWriteQuery(`
        CREATE TABLE shadow_rowid_norm (
          _rowid_ TEXT,
          doc TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO shadow_rowid_norm (_rowid_, doc) VALUES
        ('same', '{"b": 1, "a": 2}'),
        ('same', '{"d": 3, "c": 4}')
      `);
      const shadowRes = (await tools.get("sqlite_json_normalize_column")?.({
        table: "shadow_rowid_norm",
        column: "doc",
      })) as {
        success: boolean;
        normalized: number;
      };
      expect(shadowRes.success).toBe(true);
      expect(shadowRes.normalized).toBe(2);

      const shadowRows = await adapter.executeReadQuery(
        "SELECT rowid, doc FROM shadow_rowid_norm ORDER BY rowid",
      );
      expect(shadowRows.rows).toEqual([
        { rowid: 1, doc: '{"a":2,"b":1}' },
        { rowid: 2, doc: '{"c":4,"d":3}' },
      ]);

      // 64-bit integer primary keys exceeding Number.MAX_SAFE_INTEGER
      await adapter.executeWriteQuery(`
        CREATE TABLE bigint_pk_norm (
          id INTEGER PRIMARY KEY,
          doc TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO bigint_pk_norm (id, doc) VALUES
        (9007199254740993, '{"b": 1, "a": 2}'),
        (-9007199254740993, '{"d": 3, "c": 4}')
      `);
      const bigintPkRes = (await tools.get("sqlite_json_normalize_column")?.({
        table: "bigint_pk_norm",
        column: "doc",
      })) as {
        success: boolean;
        normalized: number;
      };
      expect(bigintPkRes.success).toBe(true);
      expect(bigintPkRes.normalized).toBe(2);

      const bigintCheck = await adapter.executeReadQuery(
        "SELECT CAST(id AS TEXT) AS id_str, doc FROM bigint_pk_norm ORDER BY id",
      );
      expect(bigintCheck.rows).toEqual([
        { id_str: "-9007199254740993", doc: '{"c":4,"d":3}' },
        { id_str: "9007199254740993", doc: '{"a":2,"b":1}' },
      ]);

      // Keyless table with all rowid aliases (rowid, _rowid_, oid) shadowed
      await adapter.executeWriteQuery(`
        CREATE TABLE all_shadowed_norm (
          rowid TEXT,
          _rowid_ TEXT,
          oid TEXT,
          doc TEXT
        )
      `);
      const allShadowedRes = (await tools.get("sqlite_json_normalize_column")?.(
        {
          table: "all_shadowed_norm",
          column: "doc",
        },
      )) as {
        success: boolean;
        code?: string;
      };
      expect(allShadowedRes.success).toBe(false);
      expect(allShadowedRes.code).toBe("VALIDATION_ERROR");
    });
  });
});

