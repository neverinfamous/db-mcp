/**
 * JSON Helper Tools Tests - Queries
 *
 * Tests for SQLite JSON query tools:
 * select, query, validate path.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("JSON Query Tools", () => {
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
    const codeModeContext = { ...context, isCodeMode: true };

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

  describe("sqlite_json_select", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"user": {"name": "Alice", "email": "alice@test.com"}, "active": true}'),
         (2, '{"user": {"name": "Bob", "email": "bob@test.com"}, "active": false}')`,
      );
    });

    it("should select full JSON column", async () => {
      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });

    it("should extract specific paths", async () => {
      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["$.user.name", "$.active"],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
      // Should have extracted columns with unique names
      expect(result.rows[0]).toHaveProperty("name");
      expect(result.rows[0]).toHaveProperty("active");
    });

    it("should filter with where clause", async () => {
      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["$.user.name"],
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0]?.name).toBe("Alice");
    });

    it("should reject invalid paths", async () => {
      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["user.name"],
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON path must start with $");
    });

    it("should handle duplicate path column names", async () => {
      // Both paths extract 'name', should get name and name_2
      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["$.user.name", "$.user.name"],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
      // Should have unique column names
      expect(result.rows[0]).toHaveProperty("name");
      expect(result.rows[0]).toHaveProperty("name_2");
    });

    it("should handle array index paths", async () => {
      // Insert data with array
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (3, '{"items": [{"n": "first"}, {"n": "second"}]}')`,
      );

      const result = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["$.items[0].n", "$[0]"],
        conditions: [{ column: "id", operator: "=", value: 3 }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
    });

    it("should support single-string paths, aliases, and special JSONPath column names", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (4, '{"@id": "u4", "$schema": "v1", "arr": [10, 20], "a\\"b": "quoted"}')`,
      );

      const singlePathRes = (await tools.get("sqlite_json_select")?.({
        tableName: "documents",
        columnName: "data",
        selectPath: "$.@id",
        where: "id = 4",
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(singlePathRes.success).toBe(true);
      expect(singlePathRes.rows[0]?.["@id"]).toBe("u4");

      const specialAliasesRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: ["$.@id", "$.$schema", "$.arr[#-1]", '$."a\\"b"'],
        conditions: "id = 4",
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(specialAliasesRes.success).toBe(true);
      expect(specialAliasesRes.rows[0]).toEqual({
        "@id": "u4",
        $schema: "v1",
        "item_#-1": 20,
        'a"b': "quoted",
      });
    });

    it("should handle dotted tables, dotted columns, table-qualified columns, and corrupt blobs", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "dot.docs" (id INTEGER PRIMARY KEY, "my.data" BLOB)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.docs" (id, "my.data") VALUES (1, '{"ok": true}'), (2, X'FF00FF00')`,
      );

      const dottedRes = (await tools.get("sqlite_json_select")?.({
        table: "dot.docs",
        column: "my.data",
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rowCount).toBe(2);
      expect(dottedRes.rows[0]?.["my.data"]).toEqual({ ok: true });
      expect(dottedRes.rows[1]?.["my.data"]).toBeNull();

      const qualifiedRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "documents.data",
        conditions: [{ column: "documents.id", operator: "=", value: 1 }],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(qualifiedRes.success).toBe(true);
      expect(qualifiedRes.rowCount).toBe(1);
    });

    it("should reject hex limit, empty conditions, whitespace whereClause, and nonexistent condition column", async () => {
      const hexLimit = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        limit: "0x02",
      })) as { success: boolean; code: string };
      expect(hexLimit.success).toBe(false);
      expect(hexLimit.code).toBe("VALIDATION_ERROR");

      const emptyConds = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        conditions: [],
      })) as { success: boolean; code: string };
      expect(emptyConds.success).toBe(false);
      expect(emptyConds.code).toBe("VALIDATION_ERROR");

      const wsWhere = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        whereClause: "   ",
      })) as { success: boolean; code: string };
      expect(wsWhere.success).toBe(false);
      expect(wsWhere.code).toBe("VALIDATION_ERROR");

      const badCondCol = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        conditions: [{ column: "missing_col", operator: "=", value: 1 }],
      })) as { success: boolean; code: string };
      expect(badCondCol.success).toBe(false);
      expect(badCondCol.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should support rowid conditions on rowid tables, reject rowid on WITHOUT ROWID/views, and resolve literal table-prefixed dotted columns", async () => {
      const rowidRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: "$.user.name, $.active",
        conditions: { rowid: 1 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(rowidRes.success).toBe(true);
      expect(rowidRes.rowCount).toBe(1);
      expect(rowidRes.rows[0]).toEqual({ name: "Alice", active: true });

      const jsonArrayPathsRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: '["$.user.name","$.active"]',
        conditions: { _rowid_: 2 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(jsonArrayPathsRes.success).toBe(true);
      expect(jsonArrayPathsRes.rowCount).toBe(1);
      expect(jsonArrayPathsRes.rows[0]).toEqual({ name: "Bob", active: false });

      await adapter.executeWriteQuery(
        `CREATE TABLE no_rowid_docs (id INT PRIMARY KEY, data TEXT) WITHOUT ROWID`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO no_rowid_docs VALUES (1, '{"ok":true}')`,
      );
      const noRowidRes = (await tools.get("sqlite_json_select")?.({
        table: "no_rowid_docs",
        column: "data",
        conditions: { rowid: 1 },
      })) as { success: boolean; code: string };
      expect(noRowidRes.success).toBe(false);
      expect(noRowidRes.code).toBe("COLUMN_NOT_FOUND");

      await adapter.executeWriteQuery(
        `CREATE TABLE "pref.tbl" (id INT, data TEXT, "pref.tbl.data" TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "pref.tbl" VALUES (1, '{"src":"plain"}', '{"src":"dotted"}')`,
      );
      const literalDottedRes = (await tools.get("sqlite_json_select")?.({
        table: "pref.tbl",
        column: '"pref.tbl.data"',
        paths: ["$.src"],
        conditions: [
          { column: '"pref.tbl.data"', operator: "LIKE", value: "%dotted%" },
        ],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(literalDottedRes.success).toBe(true);
      expect(literalDottedRes.rowCount).toBe(1);
      expect(literalDottedRes.rows[0]?.src).toBe("dotted");

      for (const badPath of ["$.items[*]", "$.items[-1]", "$.items[#]"]) {
        const badRes = (await tools.get("sqlite_json_select")?.({
          table: "documents",
          column: "data",
          paths: [badPath],
        })) as { success: boolean; code: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("INVALID_JSON_PATH");
      }
    });

    it("should handle Object.prototype keys, hyphenated keys, suffix collisions, quote-aware CSV paths, and 64-bit integers", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (10, '{"toString": "ts", "valueOf": "vo", "__proto__": {"p": 1}, "-dash": 42, "a,b": "comma", "a": 1, "a_2": 2, "b": {"a": 3}, "big": 9007199254740993}')`,
      );

      const protoRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: [
          "$.toString",
          "$.valueOf",
          "$.__proto__",
          "$.-dash",
          "$.a",
          "$.a_2",
          "$.b.a",
          "$.big",
        ],
        conditions: { id: 10 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(protoRes.success).toBe(true);
      expect(protoRes.rowCount).toBe(1);
      expect(protoRes.rows[0]?.["toString"]).toBe("ts");
      expect(protoRes.rows[0]?.["valueOf"]).toBe("vo");
      expect(protoRes.rows[0]?.["__proto__"]).toEqual({ p: 1 });
      expect(protoRes.rows[0]?.["-dash"]).toBe(42);
      expect(protoRes.rows[0]?.["a"]).toBe(1);
      expect(protoRes.rows[0]?.["a_2"]).toBe(2);
      expect(protoRes.rows[0]?.["a_3"]).toBe(3);
      expect(protoRes.rows[0]?.["big"]).toBe("9007199254740993");

      const csvQuotedRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: '  $."a,b" , $."-dash"  ',
        conditions: { id: 10 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(csvQuotedRes.success).toBe(true);
      expect(csvQuotedRes.rows[0]).toEqual({
        "a,b": "comma",
        "-dash": 42,
      });

      const fullDocRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        conditions: { id: 10 },
      })) as {
        success: boolean;
        rows: { data: Record<string, unknown> }[];
      };
      expect(fullDocRes.success).toBe(true);
      expect(fullDocRes.rows[0]?.data["big"]).toBe("9007199254740993");

      const directArrayWrapReject = (await tools.get("sqlite_json_select")?.({
        tbl: ["documents"],
        schema: "main",
        jsonColumn: ["data"],
      })) as { success: boolean; code?: string };
      expect(directArrayWrapReject.success).toBe(false);
      expect(directArrayWrapReject.code).toBe("VALIDATION_ERROR");

      const directSchemaAliasRes = (await tools.get("sqlite_json_select")?.({
        tbl: "documents",
        schema: "main",
        jsonColumn: "data",
        paths: null,
        conditions: null,
        whereClause: null,
        maxResults: 1,
        skip: 0,
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(directSchemaAliasRes.success).toBe(true);
      expect(directSchemaAliasRes.rowCount).toBe(1);

      const schemaAliasRes = (await codeModeTools.get("sqlite_json_select")?.({
        tbl: ["documents"],
        schema: "main",
        jsonColumn: ["data"],
        paths: null,
        conditions: null,
        whereClause: null,
        maxResults: 1n,
        skip: -0,
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(schemaAliasRes.success).toBe(true);
      expect(schemaAliasRes.rowCount).toBe(1);

      const badSchemaRes = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        schema: "missing_schema",
        column: "data",
      })) as { success: boolean; code: string };
      expect(badSchemaRes.success).toBe(false);
      expect(badSchemaRes.code).toBe("TABLE_NOT_FOUND");
    });
  });

  describe("sqlite_json_query", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (1, '{"category": "tech", "price": 100}'),
         (2, '{"category": "books", "price": 25}'),
         (3, '{"category": "tech", "price": 200}')`,
      );
    });

    it("should query with filter paths", async () => {
      const result = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.category": "tech" },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });

    it("should select specific paths", async () => {
      const result = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        selectPaths: ["$.price"],
        filterPaths: { "$.category": "books" },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(1);
      expect(result.rows[0]?.price).toBe(25);
    });

    it("should apply limit", async () => {
      const result = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        limit: 2,
      })) as {
        success: boolean;
        rowCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowCount).toBe(2);
    });

    it("should reject invalid selectPaths", async () => {
      const result = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        selectPaths: ["price"], // missing $ prefix
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON path must start with $");
    });

    it("should reject invalid filterPaths", async () => {
      const result = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { category: "tech" }, // missing $ prefix
      })) as {
        success: boolean;
        error: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("JSON path must start with $");
    });

    it("should unwrap double-quoted $-prefixed filterPaths keys from MCP host bridges while rejecting invalid quoted keys", async () => {
      const validQuoted = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { '"$.category"': "tech" },
        selectPaths: ["$.category"],
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(validQuoted.success).toBe(true);
      expect(validQuoted.rowCount).toBe(2);
      expect(validQuoted.rows[0]?.category).toBe("tech");

      const invalidNonDollar = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { '"category"': "tech" },
      })) as {
        success: boolean;
        code: string;
        error: string;
      };
      expect(invalidNonDollar.success).toBe(false);
      expect(invalidNonDollar.code).toBe("INVALID_JSON_PATH");
      expect(invalidNonDollar.error).toContain("JSON path must start with $");

      const invalidWildcard = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { '"$.items[*]"': "tech" },
      })) as {
        success: boolean;
        code: string;
      };
      expect(invalidWildcard.success).toBe(false);
      expect(invalidWildcard.code).toBe("INVALID_JSON_PATH");
    });

    it("should match object filterPaths regardless of key order and reject non-finite numbers", async () => {
      const keyOrderRes = (await tools.get("sqlite_json_query")?.({
        tableName: "documents",
        columnName: "documents.data",
        filters: { $: { price: 100, category: "tech" } },
        paths: "$.category",
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(keyOrderRes.success).toBe(true);
      expect(keyOrderRes.rowCount).toBe(1);
      expect(keyOrderRes.rows[0]?.category).toBe("tech");

      const nanFilter = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.price": Number.NaN },
      })) as { success: boolean; code: string };
      expect(nanFilter.success).toBe(false);
      expect(nanFilter.code).toBe("VALIDATION_ERROR");

      const infFilter = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.price": Number.POSITIVE_INFINITY },
      })) as { success: boolean; code: string };
      expect(infFilter.success).toBe(false);
      expect(infFilter.code).toBe("VALIDATION_ERROR");

      const nullByteKeyFilter = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.meta": { "a\x00b": 1 } },
      })) as { success: boolean; code: string };
      expect(nullByteKeyFilter.success).toBe(false);
      expect(nullByteKeyFilter.code).toBe("INVALID_JSON_PATH");

      const wildcardFilter = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.items[*]": "tech" },
      })) as { success: boolean; code: string };
      expect(wildcardFilter.success).toBe(false);
      expect(wildcardFilter.code).toBe("INVALID_JSON_PATH");

      const rowidQueryRes = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.category": "tech" },
        selectPaths: "$.category, $.price",
        conditions: { rowid: 3 },
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(rowidQueryRes.success).toBe(true);
      expect(rowidQueryRes.rowCount).toBe(1);
      expect(rowidQueryRes.rows[0]).toEqual({ category: "tech", price: 200 });
    });

    it("should match arrays with floats/unordered objects in Direct MCP and gate 64-bit BigInts and byte buffers in filterPaths behind Code Mode", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (20, '{"nums": [1.0, 2], "objArr": [{"b": 2, "a": 1}], "big": 9007199254740993, "bytes": [1, 2]}')`,
      );

      const directArrMatch = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: {
          "$.nums": [1, 2],
          "$.objArr": [{ a: 1, b: 2 }],
        },
        selectPaths: '$."big", $.nums',
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(directArrMatch.success).toBe(true);
      expect(directArrMatch.rowCount).toBe(1);
      expect(directArrMatch.rows[0]).toEqual({
        big: "9007199254740993",
        nums: [1, 2],
      });

      const directBigIntReject = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.big": 9007199254740993n },
      })) as { success: boolean; code: string };
      expect(directBigIntReject.success).toBe(false);
      expect(directBigIntReject.code).toBe("VALIDATION_ERROR");

      const directTypedArrayReject = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.bytes": new Uint8Array([1, 2]) },
      })) as { success: boolean; code: string };
      expect(directTypedArrayReject.success).toBe(false);
      expect(directTypedArrayReject.code).toBe("VALIDATION_ERROR");

      const arrMatch = (await codeModeTools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: {
          "$.nums": [1, 2],
          "$.objArr": [{ a: 1, b: 2 }],
          "$.big": 9007199254740993n,
          "$.bytes": new Uint8Array([1, 2]),
        },
        selectPaths: '$."big", $.nums',
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(arrMatch.success).toBe(true);
      expect(arrMatch.rowCount).toBe(1);
      expect(arrMatch.rows[0]).toEqual({
        big: "9007199254740993",
        nums: [1, 2],
      });

      const outOfRangeBigInt = (await codeModeTools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        filterPaths: { "$.big": 9223372036854775808n },
      })) as { success: boolean; code: string };
      expect(outOfRangeBigInt.success).toBe(false);
      expect(outOfRangeBigInt.code).toBe("VALIDATION_ERROR");

      const directQueryArrayWrapReject = (await tools.get(
        "sqlite_json_query",
      )?.({
        tbl: ["documents"],
        db: "main",
        dataColumn: ["data"],
      })) as { success: boolean; code?: string };
      expect(directQueryArrayWrapReject.success).toBe(false);
      expect(directQueryArrayWrapReject.code).toBe("VALIDATION_ERROR");

      const directQuerySchemaAliasRes = (await tools.get(
        "sqlite_json_query",
      )?.({
        tbl: "documents",
        db: "main",
        dataColumn: "data",
        filterPaths: null,
        selectPaths: null,
        conditions: null,
        whereClause: null,
        maxRows: 2,
        pageOffset: 0,
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(directQuerySchemaAliasRes.success).toBe(true);
      expect(directQuerySchemaAliasRes.rowCount).toBe(2);

      const querySchemaAliasRes = (await codeModeTools.get(
        "sqlite_json_query",
      )?.({
        tbl: ["documents"],
        db: "main",
        dataColumn: ["data"],
        filterPaths: null,
        selectPaths: null,
        conditions: null,
        whereClause: null,
        maxRows: 2n,
        pageOffset: -0,
      })) as {
        success: boolean;
        rowCount: number;
      };
      expect(querySchemaAliasRes.success).toBe(true);
      expect(querySchemaAliasRes.rowCount).toBe(2);

      const queryBadSchemaRes = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        schema: "missing_schema",
        column: "data",
      })) as { success: boolean; code: string };
      expect(queryBadSchemaRes.success).toBe(false);
      expect(queryBadSchemaRes.code).toBe("TABLE_NOT_FOUND");
    });

    it("should gate Set/Map container coercion behind Code Mode for paths, conditions, and filterPaths", async () => {
      await adapter.executeWriteQuery(
        `INSERT INTO documents (id, data) VALUES
         (30, '{"tags": ["x", "y"], "meta": {"k": 1}, "bigs": [1, 9007199254740993]}'),
         (31, '{"tags": {}, "meta": {}, "bigs": []}')`,
      );

      const directSetReject = (await tools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: new Set(["$.tags", "$.meta.k"]),
        conditions: new Set([{ column: "id", operator: "=", value: 30 }]),
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directSetReject.success).toBe(false);
      expect(directSetReject.code).toBe("VALIDATION_ERROR");

      const directMapReject = (await tools.get("sqlite_json_query")?.({
        table: "documents",
        column: "data",
        selectPaths: new Set(["$.meta.k"]),
        filterPaths: new Map<string, unknown>([
          ["$.tags", new Set(["x", "y"])],
        ]),
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directMapReject.success).toBe(false);
      expect(directMapReject.code).toBe("VALIDATION_ERROR");

      const selectWithSet = (await codeModeTools.get("sqlite_json_select")?.({
        table: "documents",
        column: "data",
        paths: new Set(["$.tags", "$.meta.k"]),
        conditions: new Set([{ column: "id", operator: "=", value: 30 }]),
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(selectWithSet.success).toBe(true);
      expect(selectWithSet.rowCount).toBe(1);
      expect(selectWithSet.rows[0]).toEqual({ tags: ["x", "y"], k: 1 });

      const queryWithSetMapTyped = (await codeModeTools.get(
        "sqlite_json_query",
      )?.({
        table: "documents",
        column: "data",
        selectPaths: new Set(["$.meta.k"]),
        filterPaths: new Map<string, unknown>([
          ["$.tags", new Set(["x", "y"])],
          ["$.meta", new Map([["k", 1]])],
          ["$.bigs", new BigInt64Array([1n, 9007199254740993n])],
        ]),
      })) as {
        success: boolean;
        rowCount: number;
        rows: Record<string, unknown>[];
      };
      expect(queryWithSetMapTyped.success).toBe(true);
      expect(queryWithSetMapTyped.rowCount).toBe(1);
      expect(queryWithSetMapTyped.rows[0]).toEqual({ k: 1 });
    });
  });

  describe("sqlite_json_validate_path", () => {
    it("should validate correct paths", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.user.name",
      })) as {
        success: boolean;
        path: string;
        valid: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(true);
    });

    it("should validate array index paths", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.items[0].price",
      })) as {
        success: boolean;
        valid: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(true);
    });

    it("should validate wildcard paths", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "$[*].name",
      })) as {
        success: boolean;
        valid: boolean;
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(true);
    });

    it("should validate quoted keys", async () => {
      const doubleQuoted = (await tools.get("sqlite_json_validate_path")?.({
        path: '$."special key"',
      })) as { success: boolean; valid: boolean };
      expect(doubleQuoted.success).toBe(true);
      expect(doubleQuoted.valid).toBe(true);

      const singleQuoted = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.'another key'",
      })) as { success: boolean; valid: boolean };
      expect(singleQuoted.success).toBe(true);
      expect(singleQuoted.valid).toBe(true);
    });

    it("should reject paths not starting with $", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "user.name",
      })) as {
        success: boolean;
        valid: boolean;
        issues: string[];
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(false);
      expect(result.issues).toContain("JSON path must start with $");
    });

    it("should reject invalid syntax", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.user..name",
      })) as {
        success: boolean;
        valid: boolean;
        issues: string[];
      };

      expect(result.success).toBe(true);
      expect(result.valid).toBe(false);
    });

    it("should reject null bytes inside quoted keys, support aliases, and truncate echoed long paths", async () => {
      const nullByteRes = (await tools.get("sqlite_json_validate_path")?.({
        jsonPath: '$."a\x00b"',
      })) as {
        success: boolean;
        valid: boolean;
        issues: string[];
      };
      expect(nullByteRes.success).toBe(true);
      expect(nullByteRes.valid).toBe(false);
      expect(nullByteRes.issues).toContain(
        "JSON path cannot contain null bytes",
      );

      const longInvalidPath = "no_dollar_" + "x".repeat(1000);
      const longRes = (await tools.get("sqlite_json_validate_path")?.({
        expr: longInvalidPath,
      })) as {
        success: boolean;
        path: string;
        valid: boolean;
      };
      expect(longRes.success).toBe(true);
      expect(longRes.valid).toBe(false);
      expect(longRes.path.length).toBeLessThanOrEqual(503);
      expect(longRes.path.endsWith("...")).toBe(true);
    });

    it("should reject unquoted negative array indices like $[-1] while allowing $[#-1] and quoted '[-1]'", async () => {
      const negIdx = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.items[-1].name",
      })) as {
        success: boolean;
        valid: boolean;
        issues?: string[];
      };
      expect(negIdx.success).toBe(true);
      expect(negIdx.valid).toBe(false);
      expect(negIdx.issues?.[0]).toContain("negative array indices");

      const hashNegIdx = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.items[#-1].name",
      })) as {
        success: boolean;
        valid: boolean;
      };
      expect(hashNegIdx.success).toBe(true);
      expect(hashNegIdx.valid).toBe(true);

      const quotedNegIdx = (await tools.get("sqlite_json_validate_path")?.({
        path: '$."[-1]"',
      })) as {
        success: boolean;
        valid: boolean;
      };
      expect(quotedNegIdx.success).toBe(true);
      expect(quotedNegIdx.valid).toBe(true);
    });
  });
});
