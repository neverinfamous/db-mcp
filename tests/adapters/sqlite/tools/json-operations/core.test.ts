/**
 * JSON Operations Tools Tests - Core
 *
 * Tests for SQLite JSON1 core operation tools:
 * validate, extract, type.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Operations Tools - Core", () => {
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

  describe("sqlite_json_valid", () => {
    it("should validate valid JSON", async () => {
      const result = (await tools.get("sqlite_json_valid")?.({
        json: '{"valid": true}',
      })) as {
        success: boolean;
        valid: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(true);
      expect(result.message).toBe("Valid JSON");
    });

    it("should reject invalid JSON", async () => {
      const result = (await tools.get("sqlite_json_valid")?.({
        json: "{invalid}",
      })) as {
        success: boolean;
        valid: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(false);
      expect(result.message).toBeDefined();
    });

    it("should validate array JSON", async () => {
      const result = (await tools.get("sqlite_json_valid")?.({
        json: "[1, 2, 3]",
      })) as {
        success: boolean;
        valid: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(true);
    });

    it("should reject corrupt JSONB blobs, JSON5 strings with error positions, and NaN/Infinity/Invalid Date", async () => {
      setJsonbSupported(true);

      const corruptJsonb = (await tools.get("sqlite_json_valid")?.({
        json: new Uint8Array([0xcc, 0x04, 0xff, 0xff, 0xff, 0xff]),
      })) as { success: boolean; valid: boolean; message: string };
      expect(corruptJsonb.success).toBe(true);
      expect(corruptJsonb.valid).toBe(false);
      expect(corruptJsonb.message).toContain("character 3");

      const json5Trailing = (await tools.get("sqlite_json_valid")?.({
        json: '{"a": 1,}',
      })) as { success: boolean; valid: boolean; message: string };
      expect(json5Trailing.success).toBe(true);
      expect(json5Trailing.valid).toBe(false);
      expect(json5Trailing.message).toMatch(/character \d+/);

      const json5Plus = (await tools.get("sqlite_json_valid")?.({
        json: '{"a": +1}',
      })) as { success: boolean; valid: boolean; message: string };
      expect(json5Plus.success).toBe(true);
      expect(json5Plus.valid).toBe(false);
      expect(json5Plus.message).toMatch(/character \d+/);

      const nanRes = (await tools.get("sqlite_json_valid")?.({
        json: NaN,
      })) as { success: boolean; valid: boolean; message: string };
      expect(nanRes.success).toBe(true);
      expect(nanRes.valid).toBe(false);

      const infRes = (await tools.get("sqlite_json_valid")?.({
        json: { nested: [1, Infinity] },
      })) as { success: boolean; valid: boolean; message: string };
      expect(infRes.success).toBe(true);
      expect(infRes.valid).toBe(false);

      const badDateRes = (await tools.get("sqlite_json_valid")?.({
        json: new Date("invalid"),
      })) as { success: boolean; valid: boolean; message: string };
      expect(badDateRes.success).toBe(true);
      expect(badDateRes.valid).toBe(false);

      const emptyObjRes = (await tools.get("sqlite_json_valid")?.({})) as {
        success: boolean;
        code: string;
        error: string;
        suggestion?: string;
      };
      expect(emptyObjRes.success).toBe(false);
      expect(emptyObjRes.code).toBe("VALIDATION_ERROR");
      expect(emptyObjRes.error).toContain("Missing required parameter: json");
      expect(emptyObjRes.suggestion).toBeDefined();

      const aliasRes = (await tools.get("sqlite_json_valid")?.({
        data: '{"ok":1}',
      })) as { success: boolean; valid: boolean };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.valid).toBe(true);

      const canonicalWinsRes = (await tools.get("sqlite_json_valid")?.({
        json: "invalid{",
        data: '{"ok":1}',
      })) as { success: boolean; valid: boolean };
      expect(canonicalWinsRes.success).toBe(true);
      expect(canonicalWinsRes.valid).toBe(false);

      const directBareObjErr = (await tools.get("sqlite_json_valid")?.({
        type: "article",
        text: "Hello world!",
      })) as { success: boolean; code: string };
      expect(directBareObjErr.success).toBe(false);
      expect(directBareObjErr.code).toBe("VALIDATION_ERROR");

      const multiKeyWithAlias = (await codeModeTools.get("sqlite_json_valid")?.({
        type: "article",
        text: "Hello world!",
      })) as { success: boolean; valid: boolean };
      expect(multiKeyWithAlias.success).toBe(true);
      expect(multiKeyWithAlias.valid).toBe(true);

      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmNull = (await api.json["valid"]?.(null)) as {
        success: boolean;
        valid: boolean;
      };
      expect(cmNull.success).toBe(true);
      expect(cmNull.valid).toBe(true);

      const cmBytes = (await api.json["valid"]?.(
        new Uint8Array([123, 125]),
      )) as {
        success: boolean;
        valid: boolean;
      };
      expect(cmBytes.success).toBe(true);
      expect(cmBytes.valid).toBe(true);

      const cmDirectObj = (await api.json["valid"]?.({ a: 1, b: 2 })) as {
        success: boolean;
        valid: boolean;
      };
      expect(cmDirectObj.success).toBe(true);
      expect(cmDirectObj.valid).toBe(true);

      const cmMultiKeyAlias = (await api.json["valid"]?.({
        type: "article",
        text: "Hello world!",
      })) as {
        success: boolean;
        valid: boolean;
      };
      expect(cmMultiKeyAlias.success).toBe(true);
      expect(cmMultiKeyAlias.valid).toBe(true);

      const bigIntRes = (await api.json["valid"]?.({
        nested: 9007199254740993n,
      })) as {
        success: boolean;
        valid: boolean;
        message: string;
      };
      expect(bigIntRes.success).toBe(true);
      expect(bigIntRes.valid).toBe(false);
      expect(bigIntRes.message).toContain("bigint");

      const circularObj: Record<string, unknown> = { a: 1 };
      circularObj["self"] = circularObj;
      const circularRes = (await api.json["valid"]?.(circularObj)) as {
        success: boolean;
        valid: boolean;
        message: string;
      };
      expect(circularRes.success).toBe(true);
      expect(circularRes.valid).toBe(false);
      expect(circularRes.message).toContain("Circular reference");

      const errorRes = (await api.json["valid"]?.(new Error("boom"))) as {
        success: boolean;
        valid: boolean;
        message: string;
      };
      expect(errorRes.success).toBe(true);
      expect(errorRes.valid).toBe(false);
      expect(errorRes.message).toContain("Error");

      const regexRes = (await api.json["valid"]?.(/abc/g)) as {
        success: boolean;
        valid: boolean;
        message: string;
      };
      expect(regexRes.success).toBe(true);
      expect(regexRes.valid).toBe(false);
      expect(regexRes.message).toContain("RegExp");

      const extraOptInvalidRes = (await api.json["valid"]?.("{invalid_json}", {
        someOpt: true,
      })) as {
        success: boolean;
        valid: boolean;
      };
      expect(extraOptInvalidRes.success).toBe(true);
      expect(extraOptInvalidRes.valid).toBe(false);
    });
  });

  describe("sqlite_json_extract", () => {
    it("should extract nested value", async () => {
      const result = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.name",
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(3);
      expect(result.values[0]).toBe("Alice");
    });

    it("should extract with where clause", async () => {
      const result = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.age",
        conditions: [{ column: "id", operator: "=", value: 2 }],
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.values[0]).toBe(25);
    });

    it("should extract nested object", async () => {
      const result = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.nested.key",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        values: unknown[];
      };

      expect(result.success).toBe(true);
      expect(result.values[0]).toBe("val");
    });

    it("should handle corrupt JSONB blobs, dotted identifiers, aliases, and Code Mode positional args", async () => {
      setJsonbSupported(true);
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.extract_tbl" (id INTEGER PRIMARY KEY, "my.doc" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.extract_tbl" (id, "my.doc") VALUES (1, jsonb('{"a": 42}')), (2, X'CC04FFFFFFFF'), (3, 'not json')`,
      );

      const dottedRes = (await tools.get("sqlite_json_extract")?.({
        tableName: "dot.extract_tbl",
        columnName: "my.doc",
        jsonPath: "$.a",
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rowCount).toBe(3);
      expect(dottedRes.values).toEqual([42, null, null]);

      const wildcardRes = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
      })) as { success: boolean; code: string };
      expect(wildcardRes.success).toBe(false);
      expect(wildcardRes.code).toBe("INVALID_JSON_PATH");

      const negIdxRes = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[-1]",
      })) as { success: boolean; code: string };
      expect(negIdxRes.success).toBe(false);
      expect(negIdxRes.code).toBe("INVALID_JSON_PATH");

      const appendIdxRes = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[#]",
      })) as { success: boolean; code: string };
      expect(appendIdxRes.success).toBe(false);
      expect(appendIdxRes.code).toBe("INVALID_JSON_PATH");

      const rowidCondRes = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.name",
        conditions: [{ column: "rowid", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(rowidCondRes.success).toBe(true);
      expect(rowidCondRes.rowCount).toBe(1);
      expect(rowidCondRes.values).toEqual(["Alice"]);

      const hexLimitRes = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.name",
        limit: "0x02",
      })) as { success: boolean; code: string };
      expect(hexLimitRes.success).toBe(false);
      expect(hexLimitRes.code).toBe("VALIDATION_ERROR");

      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmCondObj = (await api.json["extract"]?.(
        "json_docs",
        "data",
        "$.name",
        { id: 2 },
      )) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(cmCondObj.success).toBe(true);
      expect(cmCondObj.rowCount).toBe(1);
      expect(cmCondObj.values).toEqual(["Bob"]);

      const cmLimitOffset = (await api.json["extract"]?.(
        "json_docs",
        "data",
        "$.name",
        2,
        1,
      )) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(cmLimitOffset.success).toBe(true);
      expect(cmLimitOffset.rowCount).toBe(2);
      expect(cmLimitOffset.values).toEqual(["Bob", "Charlie"]);

      const cmStrLimitOffset = (await api.json["extract"]?.(
        "json_docs",
        "data",
        "$.name",
        "2",
        "1",
      )) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(cmStrLimitOffset.success).toBe(true);
      expect(cmStrLimitOffset.rowCount).toBe(2);
      expect(cmStrLimitOffset.values).toEqual(["Bob", "Charlie"]);

      const cmQuotedLimitOffset = (await api.json["extract"]?.(
        "json_docs",
        "data",
        "$.name",
        '"2"',
        "'1'",
      )) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(cmQuotedLimitOffset.success).toBe(true);
      expect(cmQuotedLimitOffset.rowCount).toBe(2);
      expect(cmQuotedLimitOffset.values).toEqual(["Bob", "Charlie"]);
    });

    it("should preserve 64-bit integer precision and support field/jsonColumn/targetPath aliases", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO json_docs (id, data) VALUES (99, '{"big": 9007199254740993, "negBig": -9007199254740993, "huge": 999999999999999999999, "safe": 9007199254740991}')`,
      );

      const directContainerErr = (await tools.get("sqlite_json_extract")?.({
        table: ["json_docs"],
        field: ["data"],
        targetPath: "$.big",
        conditions: { id: 99 },
      })) as {
        success: boolean;
        code: string;
      };
      expect(directContainerErr.success).toBe(false);
      expect(directContainerErr.code).toBe("VALIDATION_ERROR");

      const directBigIntErr = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.huge",
        conditions: { id: 99 },
        limit: null,
        offset: 0n,
      })) as {
        success: boolean;
        code: string;
      };
      expect(directBigIntErr.success).toBe(false);
      expect(directBigIntErr.code).toBe("VALIDATION_ERROR");

      const scalarBig = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        field: "data",
        targetPath: "$.big",
        conditions: { id: 99 },
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(scalarBig.success).toBe(true);
      expect(scalarBig.values).toEqual(["9007199254740993"]);

      const scalarHuge = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        path: "$.huge",
        conditions: { id: 99 },
        limit: null,
        offset: 0,
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(scalarHuge.success).toBe(true);
      expect(scalarHuge.values).toEqual(["999999999999999999999"]);

      const cmContainerBig = (await codeModeTools.get("sqlite_json_extract")?.({
        table: ["json_docs"],
        field: ["data"],
        targetPath: "$.big",
        conditions: { id: 99 },
        offset: 0n,
      })) as {
        success: boolean;
        values: unknown[];
      };
      expect(cmContainerBig.success).toBe(true);
      expect(cmContainerBig.values).toEqual(["9007199254740993"]);

      const scalarNegBig = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        jsonColumn: "data",
        objectPath: "$.negBig",
        conditions: { id: 99 },
      })) as {
        success: boolean;
        rowCount: number;
        values: unknown[];
      };
      expect(scalarNegBig.success).toBe(true);
      expect(scalarNegBig.values).toEqual(["-9007199254740993"]);

      const rootObj = (await tools.get("sqlite_json_extract")?.({
        table: "json_docs",
        column: "data",
        conditions: { id: 99 },
      })) as {
        success: boolean;
        rowCount: number;
        values: Record<string, unknown>[];
      };
      expect(rootObj.success).toBe(true);
      expect(rootObj.values[0]).toEqual({
        big: "9007199254740993",
        negBig: "-9007199254740993",
        huge: "999999999999999999999",
        safe: 9007199254740991,
      });

      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmSchemaFirst = (await api.json["extract"]?.(
        "main",
        "json_docs",
        "data",
        "$.name",
        { id: 1 },
      )) as {
        success: boolean;
        values: unknown[];
      };
      expect(cmSchemaFirst.success).toBe(true);
      expect(cmSchemaFirst.values).toEqual(["Alice"]);

      const cmOmittedPath = (await api.json["extract"]?.(
        "json_docs",
        "data",
        { id: 1 },
      )) as {
        success: boolean;
        values: Record<string, unknown>[];
      };
      expect(cmOmittedPath.success).toBe(true);
      expect(cmOmittedPath.values[0]?.["name"]).toBe("Alice");

      const cmSwappedSchema = (await api.json["extract"]?.(
        "json_docs",
        "main",
        "data",
        "$.name",
        "id = 1",
      )) as {
        success: boolean;
        values: unknown[];
      };
      expect(cmSwappedSchema.success).toBe(true);
      expect(cmSwappedSchema.values).toEqual(["Alice"]);

      const cmSwappedSchemaOpts = (await api.json["extract"]?.(
        "json_docs",
        "main",
        { column: "data", path: "$.name", conditions: { id: 1 } },
      )) as {
        success: boolean;
        values: unknown[];
      };
      expect(cmSwappedSchemaOpts.success).toBe(true);
      expect(cmSwappedSchemaOpts.values).toEqual(["Alice"]);

      const cmNonExistentDotted = (await api.json["extract"]?.(
        "no_such_table.data",
      )) as {
        success: boolean;
        code: string;
      };
      expect(cmNonExistentDotted.success).toBe(false);
      expect(cmNonExistentDotted.code).toBe("TABLE_NOT_FOUND");
    });
  });

  describe("sqlite_json_type", () => {
    it("should return object type for root", async () => {
      const result = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        types: string[];
      };

      expect(result.success).toBe(true);
      expect(result.types[0]).toBe("object");
    });

    it("should return type for nested path", async () => {
      const result = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        types: string[];
      };

      expect(result.success).toBe(true);
      expect(result.types[0]).toBe("array");
    });

    it("should return text for string values", async () => {
      const result = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        path: "$.name",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        types: string[];
      };

      expect(result.success).toBe(true);
      expect(result.types[0]).toBe("text");
    });

    it("should handle corrupt JSONB blobs, dotted/leading-dot identifiers, aliases, and Code Mode positional args", async () => {
      setJsonbSupported(true);
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.type_tbl" (id INTEGER PRIMARY KEY, "my.doc" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE ".lead_type" (id INTEGER PRIMARY KEY, doc TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.type_tbl" (id, "my.doc") VALUES (1, jsonb('{"a": 42, "tags": [1, 2]}')), (2, X'CC04FFFFFFFF'), (3, 'not json'), (4, NULL)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ".lead_type" (id, doc) VALUES (1, '[10, 20]')`,
      );

      const directArrPathErr = (await tools.get("sqlite_json_type")?.({
        tableName: "dot.type_tbl",
        columnName: "my.doc",
        jsonPath: ["$.a"],
      })) as { success: boolean; code: string };
      expect(directArrPathErr.success).toBe(false);
      expect(directArrPathErr.code).toBe("VALIDATION_ERROR");

      const dottedRes = (await tools.get("sqlite_json_type")?.({
        tableName: "dot.type_tbl",
        columnName: "my.doc",
        jsonPath: "$.a",
      })) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rowCount).toBe(4);
      expect(dottedRes.types).toEqual(["integer", "invalid", "invalid", null]);

      const cmDottedArrPath = (await codeModeTools.get("sqlite_json_type")?.({
        tableName: "dot.type_tbl",
        columnName: "my.doc",
        jsonPath: ["$.a"],
      })) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmDottedArrPath.success).toBe(true);
      expect(cmDottedArrPath.rowCount).toBe(4);
      expect(cmDottedArrPath.types).toEqual(["integer", "invalid", "invalid", null]);

      const leadRes = (await tools.get("sqlite_json_type")?.({
        table: ".lead_type",
        column: "doc",
      })) as {
        success: boolean;
        types: (string | null)[];
      };
      expect(leadRes.success).toBe(true);
      expect(leadRes.types).toEqual(["array"]);

      const wildcardRes = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[*]",
      })) as { success: boolean; code: string };
      expect(wildcardRes.success).toBe(false);
      expect(wildcardRes.code).toBe("INVALID_JSON_PATH");

      const negIdxRes = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[-1]",
      })) as { success: boolean; code: string };
      expect(negIdxRes.success).toBe(false);
      expect(negIdxRes.code).toBe("INVALID_JSON_PATH");

      const appendIdxRes = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        path: "$.tags[#]",
      })) as { success: boolean; code: string };
      expect(appendIdxRes.success).toBe(false);
      expect(appendIdxRes.code).toBe("INVALID_JSON_PATH");

      const hexLimitRes = (await tools.get("sqlite_json_type")?.({
        table: "json_docs",
        column: "data",
        limit: "0x02",
      })) as { success: boolean; code: string };
      expect(hexLimitRes.success).toBe(false);
      expect(hexLimitRes.code).toBe("VALIDATION_ERROR");

      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmCond4 = (await api.json["type"]?.(
        "json_docs",
        "data",
        "$.age",
        { id: 2 },
      )) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmCond4.success).toBe(true);
      expect(cmCond4.rowCount).toBe(1);
      expect(cmCond4.types).toEqual(["integer"]);

      const cmCond3 = (await api.json["type"]?.("json_docs", "data", {
        id: 1,
      })) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmCond3.success).toBe(true);
      expect(cmCond3.rowCount).toBe(1);
      expect(cmCond3.types).toEqual(["object"]);

      const cmCondStr = (await api.json["type"]?.(
        "json_docs",
        "data",
        "id = 1",
      )) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmCondStr.success).toBe(true);
      expect(cmCondStr.types).toEqual(["object"]);

      const cmLimitOffset = (await api.json["type"]?.(
        "json_docs",
        "data",
        "$.tags",
        2,
        1,
      )) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmLimitOffset.success).toBe(true);
      expect(cmLimitOffset.rowCount).toBe(2);
      expect(cmLimitOffset.types).toEqual(["array", "array"]);
    });

    it("should resolve literal table-prefixed columns, 3-part schema.table.column refs, WITHOUT ROWID rowid errors, and positional condition keys", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE pfx_type_tbl (id INTEGER PRIMARY KEY, "pfx_type_tbl.doc" TEXT, "pfx_type_tbl.tag" TEXT, type TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO pfx_type_tbl VALUES (1, '{"x": 10}', 'alpha', 'article'), (2, '{"x": "hi"}', 'beta', 'video')`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE nr_type_tbl (k TEXT PRIMARY KEY, doc TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO nr_type_tbl VALUES ('k1', '{"x": 1}')`,
      );

      // Literal table-prefixed column + condition
      const pfxRes = (await tools.get("sqlite_json_type")?.({
        table: "pfx_type_tbl",
        column: "pfx_type_tbl.doc",
        path: "$.x",
        conditions: [{ column: "pfx_type_tbl.tag", operator: "=", value: "alpha" }],
      })) as {
        success: boolean;
        types: (string | null)[];
      };
      expect(pfxRes.success).toBe(true);
      expect(pfxRes.types).toEqual(["integer"]);

      // 3-part schema.table.column reference (literal path in Direct MCP; JSON-encoded array path in Code Mode)
      const directJsonStrPathErr = (await tools.get("sqlite_json_type")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: '["$.age"]',
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(directJsonStrPathErr.success).toBe(false);
      expect(directJsonStrPathErr.code).toBe("INVALID_JSON_PATH");

      const threePartRes = (await tools.get("sqlite_json_type")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: "$.age",
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        types: (string | null)[];
      };
      expect(threePartRes.success).toBe(true);
      expect(threePartRes.types).toEqual(["integer"]);

      const cmThreePartRes = (await codeModeTools.get("sqlite_json_type")?.({
        table: "main.json_docs",
        column: "main.json_docs.data",
        path: '["$.age"]',
        conditions: [{ column: "main.json_docs.id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        types: (string | null)[];
      };
      expect(cmThreePartRes.success).toBe(true);
      expect(cmThreePartRes.types).toEqual(["integer"]);

      // WITHOUT ROWID rowid condition pre-validation
      const nrRes = (await tools.get("sqlite_json_type")?.({
        table: "nr_type_tbl",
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

      // Code Mode positional condition map with { type: "article" } and multi-path array rejection
      const api = new SqliteApi(adapter.getToolDefinitions());
      const cmTypeFilter = (await api.json["type"]?.(
        "pfx_type_tbl",
        "pfx_type_tbl.doc",
        "$.x",
        { type: "video" },
      )) as {
        success: boolean;
        rowCount: number;
        types: (string | null)[];
      };
      expect(cmTypeFilter.success).toBe(true);
      expect(cmTypeFilter.rowCount).toBe(1);
      expect(cmTypeFilter.types).toEqual(["text"]);

      const cmMultiPath = (await api.json["type"]?.("json_docs", "data", [
        "$.age",
        "$.name",
      ])) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(cmMultiPath.success).toBe(false);
      expect(cmMultiPath.code).toBe("VALIDATION_ERROR");
      expect(cmMultiPath.error).toContain("path:");
    });
  });
});
