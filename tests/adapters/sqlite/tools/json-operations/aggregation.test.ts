/**
 * JSON Operations Tools Tests - Aggregation
 *
 * Tests for SQLite JSON1 aggregation tools:
 * group_array, group_object.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setJsonbSupported } from "../../../../../src/adapters/sqlite/json-utils.js";
import { SqliteApi } from "../../../../../src/codemode/api.js";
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

      // Reject aggregate expression, unbalanced parens, top-level comma, and AS alias when allowExpressions=true
      for (const badExpr of [
        "COUNT(*)",
        "json_extract(data, '$.name'",
        "id, data",
        "id AS alias",
        "row_number() OVER ()",
      ]) {
        const badRes = (await tools.get("sqlite_json_group_array")?.({
          table: "json_docs",
          valueColumn: badExpr,
          allowExpressions: true,
        })) as { success: boolean; code?: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("INVALID_EXPRESSION");
      }

      // Literal table-prefixed column, hyphenated/spaced columns, and Code Mode positional args
      await adapter.executeWriteQuery(`
        CREATE TABLE edge_agg (
          id INTEGER PRIMARY KEY,
          "edge_agg.val" TEXT,
          "col-with-dash" TEXT,
          "col with space" TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO edge_agg VALUES
        (1, 'v1', 'd1', 's1'),
        (2, 'v2', 'd2', 's1'),
        (3, 'v3', 'd3', 's2')
      `);

      const litPrefixRes = (await tools.get("sqlite_json_group_array")?.({
        table: "edge_agg",
        valueColumn: "edge_agg.val",
        conditions: [{ column: "edge_agg.val", operator: "!=", value: "v3" }],
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(litPrefixRes.success).toBe(true);
      expect(litPrefixRes.rows[0]?.array_result).toEqual(["v1", "v2"]);

      const dashSpaceRes = (await tools.get("sqlite_json_group_array")?.({
        table: "edge_agg",
        valueColumn: "col-with-dash",
        groupByColumn: "col with space",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(dashSpaceRes.success).toBe(true);
      expect(dashSpaceRes.rows.length).toBe(2);

      // Direct MCP rejects single-element array containers on groupByColumn/table aliases
      const directArrGroupErr = (await tools.get("sqlite_json_group_array")?.({
        table: "edge_agg",
        valueColumn: "col-with-dash",
        groupByColumn: ["col with space"],
      })) as { success: boolean; code?: string };
      expect(directArrGroupErr.success).toBe(false);
      expect(directArrGroupErr.code).toBe("VALIDATION_ERROR");

      const api = new SqliteApi(adapter.getToolDefinitions());
      const groupArrFn = (
        api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
      )["groupArray"];
      const posJsonCondRes = (await groupArrFn?.(
        "edge_agg",
        "col-with-dash",
        '{"col with space": "s1"}',
        "1",
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posJsonCondRes.success).toBe(true);
      expect(posJsonCondRes.rows[0]?.array_result).toEqual(["d1"]);

      const posCaseGroupRes = (await groupArrFn?.(
        "edge_agg",
        "col-with-dash",
        "CASE WHEN id <= 2 THEN 'low' ELSE 'high' END",
        { allowExpressions: true },
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posCaseGroupRes.success).toBe(true);
      expect(posCaseGroupRes.rows.length).toBe(2);

      // 64-bit integer groupByColumn, tbl/schema/maxResults/skip aliases, and Code Mode { type: ... } condition map
      await adapter.executeWriteQuery(
        `CREATE TABLE big_agg (id INTEGER PRIMARY KEY, big_grp INTEGER, type TEXT, val TEXT)`,
      );
      await adapter.executeWriteQuery(
        `INSERT INTO big_agg VALUES (1, 9007199254740993, 'article', 'a1'), (2, -9007199254740993, 'note', 'n1')`,
      );
      const bigGrpRes = (await tools.get("sqlite_json_group_array")?.({
        tbl: "big_agg",
        schema: "main",
        valueColumn: "val",
        groupByColumn: "big_grp",
        maxResults: 2,
        skip: 0,
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(bigGrpRes.success).toBe(true);
      expect(bigGrpRes.rows[0]?.big_grp).toBe("-9007199254740993");
      expect(bigGrpRes.rows[1]?.big_grp).toBe("9007199254740993");

      const directArrTblErr = (await tools.get("sqlite_json_group_array")?.({
        tbl: ["big_agg"],
        schema: "main",
        valueColumn: "val",
      })) as { success: boolean; code?: string };
      expect(directArrTblErr.success).toBe(false);
      expect(directArrTblErr.code).toBe("VALIDATION_ERROR");

      const groupArrayTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_json_group_array");
      const cmArrRes = (await groupArrayTool?.handler(
        {
          tbl: ["big_agg"],
          schema: "main",
          valueColumn: "val",
          groupByColumn: ["big_grp"],
          maxResults: 2,
          skip: 0,
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(cmArrRes.success).toBe(true);
      expect(cmArrRes.rows[0]?.big_grp).toBe("-9007199254740993");

      const typeCondRes = (await groupArrFn?.("big_agg", "val", { type: "article" })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(typeCondRes.success).toBe(true);
      expect(typeCondRes.rows[0]?.array_result).toEqual(["a1"]);
    }, 30000);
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
          "shadow_each.arr" TEXT,
          doc BLOB
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO shadow_each VALUES ('k1', 'text-shadow', '[9007199254740993, {"big": -9007199254740995}]', '{"a": 1}'), ('k2', 'text-shadow-2', 'invalid', X'CC04FFFFFFFF')
      `);

      const shadowRes = (await tools.get("sqlite_json_each")?.({
        table: "shadow_each",
        column: "doc",
      })) as { success: boolean; rowCount: number; elements: Record<string, unknown>[] };
      expect(shadowRes.success).toBe(true);
      expect(shadowRes.rowCount).toBe(1);
      expect(shadowRes.elements[0]?.row_id).toBeUndefined();
      expect(shadowRes.elements[0]?.key).toBe("a");

      // Direct MCP keeps JSON-encoded array path strings literal; Code Mode unwraps them
      const directJsonStrPathErr = (await tools.get("sqlite_json_each")?.({
        table: "shadow_each",
        field: "shadow_each.arr",
        path: '["$"]',
      })) as { success: boolean; code?: string };
      expect(directJsonStrPathErr.success).toBe(false);
      expect(directJsonStrPathErr.code).toBe("INVALID_JSON_PATH");

      // Literal table-prefixed column, field alias, and 64-bit integer preservation
      const litEachRes = (await tools.get("sqlite_json_each")?.({
        table: "shadow_each",
        field: "shadow_each.arr",
        path: "$",
      })) as { success: boolean; rowCount: number; elements: Record<string, unknown>[] };
      expect(litEachRes.success).toBe(true);
      expect(litEachRes.rowCount).toBe(2);
      expect(litEachRes.elements[0]?.value).toBe("9007199254740993");
      expect(litEachRes.elements[1]?.value).toEqual({ big: "-9007199254740995" });

      const eachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_json_each");
      const cmJsonStrPathRes = (await eachTool?.handler(
        {
          table: "shadow_each",
          field: "shadow_each.arr",
          path: '["$"]',
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; rowCount: number; elements: Record<string, unknown>[] };
      expect(cmJsonStrPathRes.success).toBe(true);
      expect(cmJsonStrPathRes.rowCount).toBe(2);
      expect(cmJsonStrPathRes.elements[0]?.value).toBe("9007199254740993");
      expect(cmJsonStrPathRes.elements[1]?.value).toEqual({
        big: "-9007199254740995",
      });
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

    it("should support dotted identifiers, aliases, DISTINCT/json_extract aggregates, group_val shadowing prevention, and Code Mode positional args", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE "dot.obj" (
          id INTEGER PRIMARY KEY,
          "my.key" TEXT,
          "my.val" INTEGER,
          cat TEXT,
          group_val TEXT,
          doc TEXT
        )
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO "dot.obj" VALUES
        (1, 'k1', 10, 'A', 'constant_shadow', '{"views": 5}'),
        (2, 'k2', 20, 'A', 'constant_shadow', '{"views": 15}'),
        (3, 'k1', 30, 'B', 'constant_shadow', '{"views": 25}')
      `);

      // 1. Dotted table, dotted keyColumn/valueColumn, table-qualified groupByColumn, and aliases
      const dottedRes = (await tools.get("sqlite_json_group_object")?.({
        tableName: "dot.obj",
        key: "my.key",
        value: "my.val",
        groupBy: "dot.obj.cat",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.rows.length).toBe(2);

      // 2. Expression groupBy should not be shadowed when table has a column named group_val
      const shadowGroupRes = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: '"my.key"',
        valueColumn: '"my.val"',
        groupByColumn: "UPPER(cat)",
        allowExpressions: true,
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(shadowGroupRes.success).toBe(true);
      expect(shadowGroupRes.rows.length).toBe(2);

      // 3. Aggregate functions with DISTINCT, dotted columns, and json_extract
      const distinctAgg = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: "COUNT(DISTINCT cat)",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(distinctAgg.success).toBe(true);
      expect(distinctAgg.rows[0]?.object_result).toEqual({ A: 1, B: 1 });

      const jsonExtractAgg = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: "SUM(json_extract(doc, '$.views'))",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(jsonExtractAgg.success).toBe(true);
      expect(jsonExtractAgg.rows[0]?.object_result).toEqual({ A: 20, B: 25 });

      // 4. Code Mode positional arguments (both valueColumn and aggregateFunction)
      const api = new SqliteApi(adapter.getToolDefinitions());
      const groupObjFn = (api.json as Record<string, (...args: unknown[]) => Promise<unknown>>)["groupObject"];
      const posValRes = (await groupObjFn?.(
        "dot.obj",
        "my.key",
        "my.val",
        "cat",
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posValRes.success).toBe(true);
      expect(posValRes.rows.length).toBe(2);

      const posAggRes = (await groupObjFn?.(
        "dot.obj",
        "cat",
        "SUM(my.val)",
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posAggRes.success).toBe(true);
      expect(posAggRes.rows[0]?.object_result).toEqual({ A: 30, B: 30 });

      // 5. Quoted table-qualified json_extract inside aggregateFunction
      const quotedExtractAgg = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: 'SUM(json_extract("dot.obj"."doc", \'$.views\'))',
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(quotedExtractAgg.success).toBe(true);
      expect(quotedExtractAgg.rows[0]?.object_result).toEqual({ A: 20, B: 25 });

      // 6. Reject SUM(*) and GROUP_CONCAT(DISTINCT col, ', ') with INVALID_AGGREGATE_FUNCTION
      const sumStarRes = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: "SUM(*)",
      })) as { success: boolean; code?: string };
      expect(sumStarRes.success).toBe(false);
      expect(sumStarRes.code).toBe("INVALID_AGGREGATE_FUNCTION");

      const distinctSepRes = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: "GROUP_CONCAT(DISTINCT cat, ', ')",
      })) as { success: boolean; code?: string };
      expect(distinctSepRes.success).toBe(false);
      expect(distinctSepRes.code).toBe("INVALID_AGGREGATE_FUNCTION");

      // 7. WITHOUT ROWID table with '$.oid' / '$.rowid' in string literal should not prepend oid/rowid
      await adapter.executeWriteQuery(`
        CREATE TABLE without_rowid_obj (
          k TEXT PRIMARY KEY,
          data TEXT
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO without_rowid_obj VALUES ('k1', '{"oid": "v1", "rowid": 10}')
      `);
      const withoutRowidRes = (await tools.get("sqlite_json_group_object")?.({
        table: "without_rowid_obj",
        keyColumn: "k",
        valueColumn: "json_extract(data, '$.oid')",
        allowExpressions: true,
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(withoutRowidRes.success).toBe(true);
      expect(withoutRowidRes.rows[0]?.object_result).toEqual({ k1: "v1" });

      // 8. Code Mode 2-arg positional (defaulting keyColumn to rowid) and omitted groupByColumn disambiguation
      const twoArgVal = (await groupObjFn?.("dot.obj", "my.val")) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(twoArgVal.success).toBe(true);
      expect(twoArgVal.rows[0]?.object_result).toEqual({
        "1": 10,
        "2": 20,
        "3": 30,
      });

      const omittedGroupCondLimit = (await groupObjFn?.(
        "dot.obj",
        "my.key",
        "my.val",
        { cat: "A" },
        1,
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(omittedGroupCondLimit.success).toBe(true);
      expect(omittedGroupCondLimit.rows[0]?.object_result).toEqual({ k1: 10 });

      // 9. GROUP_CONCAT with json_extract + custom separator, and quoted column containing comma
      await adapter.executeWriteQuery(`
        ALTER TABLE "dot.obj" ADD COLUMN "col,comma" TEXT DEFAULT 'x'
      `);
      const groupConcatExtractSep = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: "GROUP_CONCAT(json_extract(doc, '$.views'), '|')",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(groupConcatExtractSep.success).toBe(true);
      expect(groupConcatExtractSep.rows[0]?.object_result).toEqual({
        A: "5|15",
        B: "25",
      });

      const groupConcatCommaCol = (await tools.get("sqlite_json_group_object")?.({
        table: "dot.obj",
        keyColumn: "cat",
        aggregateFunction: 'GROUP_CONCAT("col,comma", \'-\')',
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(groupConcatCommaCol.success).toBe(true);
      expect(groupConcatCommaCol.rows[0]?.object_result).toEqual({
        A: "x-x",
        B: "x",
      });

      // 10. Literal table-prefixed "table.rowid" column resolution and WITHOUT ROWID explicit rowid pre-validation
      await adapter.executeWriteQuery(`
        CREATE TABLE nr_pfx (
          k TEXT PRIMARY KEY,
          "nr_pfx.rowid" TEXT,
          val INTEGER
        ) WITHOUT ROWID
      `);
      await adapter.executeWriteQuery(`
        INSERT INTO nr_pfx VALUES ('k1', 'lit-rowid-1', 100), ('k2', 'lit-rowid-2', 200)
      `);
      const litPrefixedRowid = (await tools.get("sqlite_json_group_object")?.({
        table: "nr_pfx",
        keyColumn: "nr_pfx.rowid",
        valueColumn: "val",
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(litPrefixedRowid.success).toBe(true);
      expect(litPrefixedRowid.rows[0]?.object_result).toEqual({
        "lit-rowid-1": 100,
        "lit-rowid-2": 200,
      });

      const missingRowidOnWithoutRowid = (await tools.get("sqlite_json_group_object")?.({
        table: "nr_pfx",
        keyColumn: "rowid",
        valueColumn: "val",
      })) as {
        success: boolean;
        code?: string;
        details?: Record<string, unknown>;
      };
      expect(missingRowidOnWithoutRowid.success).toBe(false);
      expect(missingRowidOnWithoutRowid.code).toBe("COLUMN_NOT_FOUND");
      expect(missingRowidOnWithoutRowid.details?.sql).toBeUndefined();

      // 11. Code Mode positional aggregate as 2nd arg with groupByColumn as 3rd arg, and JSON condition string + string limit
      const posOmittedKeyAgg = (await groupObjFn?.(
        "dot.obj",
        "COUNT(*)",
        "cat",
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posOmittedKeyAgg.success).toBe(true);
      expect(posOmittedKeyAgg.rows.length).toBe(2);

      const posJsonCondLimit = (await groupObjFn?.(
        "dot.obj",
        "my.key",
        "my.val",
        '{"cat": "A"}',
        "1",
      )) as { success: boolean; rows: Record<string, unknown>[] };
      expect(posJsonCondLimit.success).toBe(true);
      expect(posJsonCondLimit.rows[0]?.object_result).toEqual({ k1: 10 });

      // 12. Schema-first options object, attached DB positional variants, and dotted table.column shorthand
      const mainSchemaOptsRes = (await groupObjFn?.("main", "dot.obj", {
        keyColumn: "my.key",
        valueColumn: "my.val",
        limit: 1,
      })) as { success: boolean; rows: Record<string, unknown>[] };
      expect(mainSchemaOptsRes.success).toBe(true);
      expect(mainSchemaOptsRes.rows[0]?.object_result).toEqual({ k1: 10 });

      const dottedOneArg = (await groupObjFn?.('"dot.obj".cat')) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(dottedOneArg.success).toBe(true);
      expect(dottedOneArg.rows[0]?.object_result).toEqual({
        "1": "A",
        "2": "A",
        "3": "B",
      });

      const dottedTwoArgs = (await groupObjFn?.(
        '"dot.obj"."my.key"',
        "my.val",
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(dottedTwoArgs.success).toBe(true);
      expect(dottedTwoArgs.rows[0]?.object_result).toEqual({
        k1: 30,
        k2: 20,
      });

      const unquotedDottedColOneArg = (await groupObjFn?.(
        '"dot.obj".my.val',
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(unquotedDottedColOneArg.success).toBe(true);
      expect(unquotedDottedColOneArg.rows[0]?.object_result).toEqual({
        "1": 10,
        "2": 20,
        "3": 30,
      });

      const schemaUnquotedDottedColAgg = (await groupObjFn?.(
        "main",
        '"dot.obj".my.key',
        "SUM(my.val)",
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(schemaUnquotedDottedColAgg.success).toBe(true);
      expect(schemaUnquotedDottedColAgg.rows[0]?.object_result).toEqual({
        k1: 40,
        k2: 20,
      });

      const directOmittedTable = (await tools.get(
        "sqlite_json_group_object",
      )?.({
        valueColumn: '"dot.obj".my.val',
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directOmittedTable.success).toBe(false);
      expect(directOmittedTable.code).toBe("VALIDATION_ERROR");

      const groupObjTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_json_group_object");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true };
      const omittedTableUnquotedDottedCol = (await groupObjTool?.handler(
        { valueColumn: '"dot.obj".my.val' },
        cmCtx as never,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(omittedTableUnquotedDottedCol.success).toBe(true);
      expect(omittedTableUnquotedDottedCol.rows[0]?.object_result).toEqual({
        "1": 10,
        "2": 20,
        "3": 30,
      });

      const directSchemaTableKey = (await tools.get(
        "sqlite_json_group_object",
      )?.({
        table: "main",
        keyColumn: '"dot.obj".my.key',
        aggregateFunction: "SUM(my.val)",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directSchemaTableKey.success).toBe(false);
      expect(directSchemaTableKey.code).toBe("TABLE_NOT_FOUND");

      const schemaTableKeyDottedCol = (await groupObjTool?.handler(
        {
          table: "main",
          keyColumn: '"dot.obj".my.key',
          aggregateFunction: "SUM(my.val)",
        },
        cmCtx as never,
      )) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(schemaTableKeyDottedCol.success).toBe(true);
      expect(schemaTableKeyDottedCol.rows[0]?.object_result).toEqual({
        k1: 40,
        k2: 20,
      });

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_go",
      });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_go.items (id INTEGER PRIMARY KEY, k TEXT, v INTEGER, grp TEXT)",
        );
        await adapter.executeWriteQuery(
          "INSERT INTO aux_go.items VALUES (1, 'a', 10, 'g1'), (2, 'b', 20, 'g1')",
        );
        const auxFourArgs = (await groupObjFn?.(
          "aux_go",
          "items",
          "k",
          "v",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(auxFourArgs.success).toBe(true);
        expect(auxFourArgs.rows[0]?.object_result).toEqual({ a: 10, b: 20 });

        const auxThreeArgsOmittedKey = (await groupObjFn?.(
          "aux_go",
          "items",
          "v",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(auxThreeArgsOmittedKey.success).toBe(true);
        expect(auxThreeArgsOmittedKey.rows[0]?.object_result).toEqual({
          "1": 10,
          "2": 20,
        });

        const auxFourArgsAgg = (await groupObjFn?.(
          "aux_go",
          "items",
          "k",
          "SUM(v)",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(auxFourArgsAgg.success).toBe(true);
        expect(auxFourArgsAgg.rows[0]?.object_result).toEqual({ a: 10, b: 20 });

        const auxThreeArgsOpts = (await groupObjFn?.("aux_go", "items", {
          keyColumn: "k",
          valueColumn: "v",
        })) as { success: boolean; rows: Record<string, unknown>[] };
        expect(auxThreeArgsOpts.success).toBe(true);
        expect(auxThreeArgsOpts.rows[0]?.object_result).toEqual({
          a: 10,
          b: 20,
        });

        const groupArrFn = (
          api.json as Record<string, (...args: unknown[]) => Promise<unknown>>
        )["groupArray"];
        const gaQualThreeArgs = (await groupArrFn?.(
          "aux_go.items",
          "v",
          "grp",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(gaQualThreeArgs.success).toBe(true);
        expect(gaQualThreeArgs.rows[0]?.array_result).toEqual([10, 20]);

        const gaDotTableThreeArgs = (await groupArrFn?.(
          "dot.obj",
          "id",
          "cat",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(gaDotTableThreeArgs.success).toBe(true);
        expect(gaDotTableThreeArgs.rows.length).toBe(2);

        const gaTblQualValCol = (await groupArrFn?.(
          "aux_go",
          "items.v",
          "grp",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(gaTblQualValCol.success).toBe(true);
        expect(gaTblQualValCol.rows[0]?.array_result).toEqual([10, 20]);

        const gaSwappedDottedValCol = (await groupArrFn?.(
          "items.v",
          "aux_go",
          "grp",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(gaSwappedDottedValCol.success).toBe(true);
        expect(gaSwappedDottedValCol.rows[0]?.array_result).toEqual([10, 20]);

        const goDotTableSimpleKey = (await groupObjFn?.(
          "dot.obj",
          "id",
          "cat",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(goDotTableSimpleKey.success).toBe(true);
        expect(goDotTableSimpleKey.rows[0]?.object_result).toEqual({
          "1": "A",
          "2": "A",
          "3": "B",
        });

        const goAuxDottedKey = (await groupObjFn?.(
          "aux_go",
          "items.k",
          "v",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(goAuxDottedKey.success).toBe(true);
        expect(goAuxDottedKey.rows[0]?.object_result).toEqual({ a: 10, b: 20 });

        const goSwappedAuxDottedKey = (await groupObjFn?.(
          "items.k",
          "aux_go",
          "v",
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(goSwappedAuxDottedKey.success).toBe(true);
        expect(goSwappedAuxDottedKey.rows[0]?.object_result).toEqual({
          a: 10,
          b: 20,
        });
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_go" });
      }
    }, 30000);
  });
});
