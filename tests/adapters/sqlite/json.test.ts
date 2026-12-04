/**
 * JSON Tools Tests
 *
 * Tests for SQLite JSON1 tools.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";

describe("JSON Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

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

    // Create test table with JSON data
    await adapter.executeWriteQuery(`
            CREATE TABLE profiles (
                id INTEGER PRIMARY KEY,
                data TEXT
            )
        `);
    await adapter.executeWriteQuery(`
            INSERT INTO profiles (data) VALUES 
            ('{"name": "Alice", "age": 30, "tags": ["developer", "gamer"]}'),
            ('{"name": "Bob", "age": 25, "tags": ["designer"]}')
        `);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_json_valid", () => {
    it("should validate correct JSON", async () => {
      const result = (await tools.get("sqlite_json_valid")?.({
        json: '{"name": "test"}',
      })) as { valid: boolean };

      expect(result.valid).toBe(true);
    });

    it("should detect invalid JSON", async () => {
      const result = (await tools.get("sqlite_json_valid")?.({
        json: "{invalid json}",
      })) as { valid: boolean };

      expect(result.valid).toBe(false);
    });
  });

  describe("sqlite_json_extract", () => {
    it("should extract JSON values", async () => {
      const result = (await tools.get("sqlite_json_extract")?.({
        table: "profiles",
        column: "data",
        path: "$.name",
      })) as { values: unknown[] };

      expect(result.values).toContain("Alice");
      expect(result.values).toContain("Bob");
    });

    it("should extract nested JSON values", async () => {
      const result = (await tools.get("sqlite_json_extract")?.({
        table: "profiles",
        column: "data",
        path: "$.age",
      })) as { values: unknown[] };

      expect(result.values).toContain(30);
      expect(result.values).toContain(25);
    });
  });

  describe("sqlite_json_set", () => {
    it("should set JSON values", async () => {
      await tools.get("sqlite_json_set")?.({
        table: "profiles",
        column: "data",
        path: "$.country",
        value: "USA",
        whereClause: "id = 1",
      });

      const result = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.country') as country FROM profiles WHERE id = 1",
      );

      expect(result.rows?.[0]?.["country"]).toBe("USA");
    });

    it("should update existing JSON values", async () => {
      await tools.get("sqlite_json_set")?.({
        table: "profiles",
        column: "data",
        path: "$.age",
        value: 31,
        whereClause: "id = 1",
      });

      const result = await adapter.executeReadQuery(
        "SELECT json_extract(data, '$.age') as age FROM profiles WHERE id = 1",
      );

      expect(result.rows?.[0]?.["age"]).toBe(31);
    });
  });

  describe("sqlite_json_array_length", () => {
    it("should get array length", async () => {
      const result = (await tools.get("sqlite_json_array_length")?.({
        table: "profiles",
        column: "data",
        path: "$.tags",
      })) as { lengths: number[] };

      // Alice has 2 tags, Bob has 1
      expect(result.lengths).toContain(2);
      expect(result.lengths).toContain(1);
    });
  });

  describe("sqlite_json_insert", () => {
    it("should insert a new row with JSON data", async () => {
      const result = (await tools.get("sqlite_json_insert")?.({
        table: "profiles",
        column: "data",
        data: { name: "Charlie", age: 40 },
      })) as {
        success: boolean;
        rowsAffected: number;
        lastInsertRowid: number;
      };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);

      const check = await adapter.executeReadQuery(
        `SELECT json_extract(data, '$.age') as age FROM profiles WHERE id = ${result.lastInsertRowid}`,
      );
      expect(check.rows?.[0]?.["age"]).toBe(40);
    });

    it("should fail validation if data is missing", async () => {
      const result = (await tools.get("sqlite_json_insert")?.({
        table: "profiles",
        column: "data",
      })) as { success: boolean; error: string; code: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_json_validate_path", () => {
    it("should validate correct path", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "$.name",
      })) as { valid: boolean };

      expect(result.valid).toBe(true);
    });

    it("should reject invalid path", async () => {
      const result = (await tools.get("sqlite_json_validate_path")?.({
        path: "name", // Missing $
      })) as { valid: boolean; issues: string[] };

      expect(result.valid).toBe(false);
      expect(result.issues).toBeDefined();
    });
  });

  describe("sqlite_json_analyze_schema", () => {
    it("should resolve 2-dot table+column with leading or swapped schema in Code Mode and stay literal in direct mode", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, "my.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.test" ("my.col") VALUES (\'{"k": 1}\')',
      );

      const direct1 = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "main",
        column: "dot.test.my.col",
      })) as { success: boolean; code: string };
      expect(direct1.success).toBe(false);
      expect(direct1.code).toBe("TABLE_NOT_FOUND");

      const direct2 = (await tools.get("sqlite_json_analyze_schema")?.({
        table: "dot.test.my.col",
        column: "main",
      })) as { success: boolean; code: string };
      expect(direct2.success).toBe(false);
      expect(direct2.code).toBe("TABLE_NOT_FOUND");

      const res1 = (await codeModeTools.get("sqlite_json_analyze_schema")?.({
        table: "main",
        column: "dot.test.my.col",
      })) as { success: boolean; schema: { sampleSize: number } };
      expect(res1.success).toBe(true);
      expect(res1.schema.sampleSize).toBe(1);

      const res2 = (await codeModeTools.get("sqlite_json_analyze_schema")?.({
        table: "dot.test.my.col",
        column: "main",
      })) as { success: boolean; schema: { sampleSize: number } };
      expect(res2.success).toBe(true);
      expect(res2.schema.sampleSize).toBe(1);
    });
  });

  describe("sqlite_create_json_collection", () => {
    it("should support unquoted dotted table with swapped schema and qualified index names in Code Mode while keeping direct calls literal", async () => {
      const directBadTs = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "coll.d2_direct_bad",
        idColumn: "temp",
        timestamps: "yes",
        indexes: [{ path: "$.a", name: "idx_direct_a" }],
      })) as { success: boolean; code: string };
      expect(directBadTs.success).toBe(false);
      expect(directBadTs.code).toBe("VALIDATION_ERROR");

      const directRes = (await tools.get("sqlite_create_json_collection")?.({
        tableName: "coll.d2_direct",
        idColumn: "temp",
        timestamps: true,
        indexes: [{ path: "$.a", name: "idx_direct_a" }],
      })) as {
        success: boolean;
        message: string;
        sql: string[];
        indexCount: number;
      };
      expect(directRes.success).toBe(true);
      expect(directRes.message).toContain("'coll.d2_direct'");
      expect(directRes.sql[0]).toContain('"temp" TEXT PRIMARY KEY');
      expect(directRes.indexCount).toBe(1);

      const res = (await codeModeTools.get("sqlite_create_json_collection")?.({
        tableName: "coll.d2",
        idColumn: "temp",
        timestamps: "yes",
        indexes: [{ path: "$.a", name: "temp.idx_qual_a" }, { "$.b": "idx_map_b" }],
      })) as {
        success: boolean;
        message: string;
        indexCount: number;
      };

      expect(res.success).toBe(true);
      expect(res.message).toContain('"temp"."coll.d2"');
      expect(res.indexCount).toBe(2);
    });
  });

  describe("sqlite_json_each and sqlite_json_group_array", () => {
    it("should resolve schema with outer-quoted dotted column and tuple/Map inputs in Code Mode while keeping direct calls literal", async () => {
      const directQuoted = (await tools.get("sqlite_json_each")?.({
        table: "main",
        column: '"profiles.data"',
        path: "$.tags",
      })) as { success: boolean; code: string };
      expect(directQuoted.success).toBe(false);
      expect(directQuoted.code).toBe("TABLE_NOT_FOUND");

      const directMap = (await tools.get("sqlite_json_each")?.(
        new Map<string, unknown>([
          ["table", "profiles"],
          ["column", "data"],
          ["path", "$.tags"],
        ]),
      )) as { success: boolean; code: string };
      expect(directMap.success).toBe(false);
      expect(directMap.code).toBe("VALIDATION_ERROR");

      const resQuoted = (await codeModeTools.get("sqlite_json_each")?.({
        table: "main",
        column: '"profiles.data"',
        path: "$.tags",
      })) as { success: boolean; elements: { value: unknown }[] };
      expect(resQuoted.success).toBe(true);
      expect(resQuoted.elements).toHaveLength(3);

      const resMap = (await codeModeTools.get("sqlite_json_each")?.(
        new Map<string, unknown>([
          ["table", "profiles"],
          ["column", "data"],
          ["path", "$.tags"],
        ]),
      )) as { success: boolean; elements: { value: unknown }[] };
      expect(resMap.success).toBe(true);
      expect(resMap.elements).toHaveLength(3);
    });

    it("should unwrap tuple/Set/Map inputs, schema + outer-quoted dotted column, and omitted-table dotted groupByColumn in Code Mode while keeping direct calls literal in sqlite_json_group_array", async () => {
      const directTuple = (await tools.get("sqlite_json_group_array")?.([
        "profiles",
        "id",
      ])) as { success: boolean; code: string };
      expect(directTuple.success).toBe(false);
      expect(directTuple.code).toBe("VALIDATION_ERROR");

      const directSet = (await tools.get("sqlite_json_group_array")?.(
        new Set(["profiles", "id"]),
      )) as { success: boolean; code: string };
      expect(directSet.success).toBe(false);
      expect(directSet.code).toBe("VALIDATION_ERROR");

      const directMap = (await tools.get("sqlite_json_group_array")?.(
        new Map([
          ["table", "profiles"],
          ["valueColumn", "id"],
        ]),
      )) as { success: boolean; code: string };
      expect(directMap.success).toBe(false);
      expect(directMap.code).toBe("VALIDATION_ERROR");

      const directQuoted = (await tools.get("sqlite_json_group_array")?.({
        table: "main",
        valueColumn: '"profiles.id"',
      })) as { success: boolean; code: string };
      expect(directQuoted.success).toBe(false);
      expect(directQuoted.code).toBe("TABLE_NOT_FOUND");

      const directGroupDotted = (await tools.get("sqlite_json_group_array")?.({
        valueColumn: "id",
        groupByColumn: "profiles.id",
      })) as { success: boolean; code: string };
      expect(directGroupDotted.success).toBe(false);
      expect(directGroupDotted.code).toBe("VALIDATION_ERROR");

      const resTuple = (await codeModeTools.get("sqlite_json_group_array")?.([
        "profiles",
        "id",
      ])) as { success: boolean; rows: { array_result: unknown[] }[] };
      expect(resTuple.success).toBe(true);
      expect(resTuple.rows[0]?.array_result).toEqual([1, 2]);

      const resSet = (await codeModeTools.get("sqlite_json_group_array")?.(
        new Set(["profiles", "id"]),
      )) as { success: boolean; rows: { array_result: unknown[] }[] };
      expect(resSet.success).toBe(true);
      expect(resSet.rows[0]?.array_result).toEqual([1, 2]);

      const resMap = (await codeModeTools.get("sqlite_json_group_array")?.(
        new Map([
          ["table", "profiles"],
          ["valueColumn", "id"],
        ]),
      )) as { success: boolean; rows: { array_result: unknown[] }[] };
      expect(resMap.success).toBe(true);
      expect(resMap.rows[0]?.array_result).toEqual([1, 2]);

      const resQuoted = (await codeModeTools.get("sqlite_json_group_array")?.({
        table: "main",
        valueColumn: '"profiles.id"',
      })) as { success: boolean; rows: { array_result: unknown[] }[] };
      expect(resQuoted.success).toBe(true);
      expect(resQuoted.rows[0]?.array_result).toEqual([1, 2]);

      const resGroupDotted = (await codeModeTools.get(
        "sqlite_json_group_array",
      )?.({
        valueColumn: "id",
        groupByColumn: "profiles.id",
      })) as { success: boolean; rowCount: number };
      expect(resGroupDotted.success).toBe(true);
      expect(resGroupDotted.rowCount).toBe(2);
    });

    it("should reject swapped schema.table in Direct MCP while allowing it in Code Mode for sqlite_json_group_object", async () => {
      const directQuoted = (await tools.get("sqlite_json_group_object")?.({
        table: "main",
        valueColumn: '"profiles.id"',
      })) as { success: boolean; code: string };
      expect(directQuoted.success).toBe(false);
      expect(directQuoted.code).toBe("TABLE_NOT_FOUND");

      const directAgg = (await tools.get("sqlite_json_group_object")?.({
        table: "profiles.main",
        keyColumn: "id",
        aggregateFunction: "COUNT(id)",
        conditions: [{ column: "id", operator: ">", value: 0 }],
      })) as { success: boolean; code: string };
      expect(directAgg.success).toBe(false);
      expect(directAgg.code).toBe("TABLE_NOT_FOUND");

      const resQuoted = (await codeModeTools.get("sqlite_json_group_object")?.({
        table: "main",
        valueColumn: '"profiles.id"',
      })) as { success: boolean; rows: { object_result: Record<string, number> }[] };
      expect(resQuoted.success).toBe(true);
      expect(resQuoted.rows[0]?.object_result).toEqual({ "1": 1, "2": 2 });

      const resAgg = (await codeModeTools.get("sqlite_json_group_object")?.({
        table: "profiles.main",
        keyColumn: "id",
        aggregateFunction: "COUNT(id)",
        conditions: [{ column: "id", operator: ">", value: 0 }],
      })) as { success: boolean; rows: { object_result: Record<string, number> }[] };
      expect(resAgg.success).toBe(true);
      expect(resAgg.rows[0]?.object_result).toEqual({ "1": 1, "2": 1 });
    });
  });

  describe("multi-row OCC atomicity across JSON mutation tools", () => {
    it("fails atomically with CONFLICT_ERROR without partial updates when matched rows have mixed _version values", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE occ_json (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO occ_json (id, doc, _version) VALUES (1, '{"a":1,"arr":[1],"extra":true}', 1), (2, '{"a":2,"arr":[2],"extra":true}', 2)`,
      );

      const cases: [string, Record<string, unknown>][] = [
        [
          "sqlite_json_set",
          { table: "occ_json", column: "doc", path: "$.a", value: 99, whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_json_update",
          { table: "occ_json", column: "doc", path: "$.a", value: 99, whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_json_merge",
          { table: "occ_json", column: "doc", mergeData: { b: 99 }, whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_json_remove",
          { table: "occ_json", column: "doc", path: "$.extra", whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_json_array_append",
          { table: "occ_json", column: "doc", path: "$.arr", value: 99, whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_jsonb_convert",
          { table: "occ_json", column: "doc", whereClause: "id >= 1", expectedVersion: 1 },
        ],
        [
          "sqlite_json_normalize_column",
          { table: "occ_json", column: "doc", whereClause: "id >= 1", expectedVersion: 1 },
        ],
      ];

      for (const [toolName, args] of cases) {
        const res = (await tools.get(toolName)?.(args)) as {
          success: boolean;
          code: string;
        };
        expect(res.success, `${toolName} should fail atomically`).toBe(false);
        expect(res.code, `${toolName} code`).toBe("CONFLICT_ERROR");
      }

      const check = await adapter.executeReadQuery(
        "SELECT id, doc, _version FROM occ_json ORDER BY id",
      );
      expect(check.rows).toEqual([
        { id: 1, doc: '{"a":1,"arr":[1],"extra":true}', _version: 1 },
        { id: 2, doc: '{"a":2,"arr":[2],"extra":true}', _version: 2 },
      ]);
    });
  });
});
