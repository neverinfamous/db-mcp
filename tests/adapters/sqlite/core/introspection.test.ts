/**
 * Core Tools Tests - Introspection
 *
 * Tests for SQLite core tools related to database introspection:
 * list_tables, describe_table, get_indexes, and SpatiaLite helpers.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import {
  isSpatialiteSystemIndex,
  isSpatialiteSystemTable,
  isSpatialiteSystemView,
} from "../../../../src/adapters/sqlite/tools/core/index.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Core Tools - Introspection", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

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

  describe("sqlite_list_tables", () => {
    it("should list tables", async () => {
      await adapter.executeWriteQuery("CREATE TABLE products (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE orders (id INTEGER)");

      const result = (await tools.get("sqlite_list_tables")?.({})) as {
        tables: { name: string }[];
      };

      expect(result.tables.map((t) => t.name)).toContain("products");
      expect(result.tables.map((t) => t.name)).toContain("orders");
    });

    it("should filter SpatiaLite system tables when excludeSystemTables is true", async () => {
      // Create a user table and simulate SpatiaLite metadata tables
      await adapter.executeWriteQuery("CREATE TABLE my_data (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TABLE geometry_columns (id INTEGER)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (id INTEGER)",
      );

      // Without filter: should include all tables
      const allResult = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: false,
      })) as {
        tables: { name: string }[];
      };
      expect(allResult.tables.map((t) => t.name)).toContain("geometry_columns");
      expect(allResult.tables.map((t) => t.name)).toContain("spatial_ref_sys");

      // With filter: should exclude SpatiaLite tables
      const filteredResult = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: true,
      })) as {
        tables: { name: string }[];
      };
      expect(filteredResult.tables.map((t) => t.name)).toContain("my_data");
      expect(filteredResult.tables.map((t) => t.name)).not.toContain(
        "geometry_columns",
      );
      expect(filteredResult.tables.map((t) => t.name)).not.toContain(
        "spatial_ref_sys",
      );
    });

    it("should not hide normal user tables ending with _config, _data, _idx, or _node when base user table exists", async () => {
      await adapter.executeWriteQuery("CREATE TABLE users (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE users_config (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE users_data (id INTEGER)");

      const result = (await tools.get("sqlite_list_tables")?.({
        excludeSystemTables: true,
      })) as {
        tables: { name: string }[];
      };
      const names = result.tables.map((t) => t.name);
      expect(names).toContain("users");
      expect(names).toContain("users_config");
      expect(names).toContain("users_data");
    });

    it("should support pattern, filter, like, query, and name aliases for search", async () => {
      await adapter.executeWriteQuery("CREATE TABLE alpha_tbl (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE beta_tbl (id INTEGER)");

      for (const aliasKey of ["pattern", "filter", "like", "query", "name"]) {
        const res = (await tools.get("sqlite_list_tables")?.({
          [aliasKey]: "alpha",
        })) as {
          count: number;
          tables: { name: string }[];
        };
        expect(res.count).toBe(1);
        expect(res.tables[0]?.name).toBe("alpha_tbl");
      }
    });
  });

  describe("sqlite_describe_table", () => {
    it("should describe table columns", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const result = (await tools.get("sqlite_describe_table")?.({
        table: "items",
      })) as { columns: { name: string }[] };

      expect(result.columns.map((c) => c.name)).toContain("id");
      expect(result.columns.map((c) => c.name)).toContain("name");
    });

    it("should return TABLE_NOT_FOUND code for nonexistent table", async () => {
      const result = (await tools.get("sqlite_describe_table")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
        code?: string;
        suggestion?: string;
        columns: unknown[];
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
      expect(result.code).toBe("TABLE_NOT_FOUND");
      expect(result.suggestion).toBeDefined();
      expect(result.columns).toEqual([]);
    });

    it("should describe generated columns correctly", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE gen_tbl (id INTEGER PRIMARY KEY, a INTEGER, b INTEGER GENERATED ALWAYS AS (a * 2) VIRTUAL, c TEXT GENERATED ALWAYS AS (a || 'x') STORED)",
      );

      const result = (await tools.get("sqlite_describe_table")?.({
        table: "gen_tbl",
      })) as { columns: any[] };

      const bCol = result.columns.find((c) => c.name === "b");
      expect(bCol).toBeDefined();
      expect(bCol.isGenerated).toBe(true);
      expect(bCol.generatedType).toBe("VIRTUAL");
      expect(bCol.generatedExpression).toBe("a * 2");

      const cCol = result.columns.find((c) => c.name === "c");
      expect(cCol).toBeDefined();
      expect(cCol.isGenerated).toBe(true);
      expect(cCol.generatedType).toBe("STORED");
      expect(cCol.generatedExpression).toBe("a || 'x'");
    });

    it("should support name and tableName aliases and reject invalid identifiers", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE alias_items (id INTEGER PRIMARY KEY, label TEXT)",
      );

      for (const params of [
        { name: "alias_items" },
        { tableName: "alias_items" },
      ]) {
        const res = (await tools.get("sqlite_describe_table")?.(params)) as {
          success: boolean;
          columns: { name: string }[];
        };
        expect(res.success).toBe(true);
        expect(res.columns.map((c) => c.name)).toEqual(["id", "label"]);
      }

      for (const badTable of ["", "   ", ".", '""', "[]", "main."]) {
        const res = (await tools.get("sqlite_describe_table")?.({
          table: badTable,
        })) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should extract generated expressions for leading-dot tables, TEMP tables, and nested CHECK constraints", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_gen" (id INTEGER PRIMARY KEY, val INTEGER, calc INTEGER CHECK ((val > 0)) GENERATED ALWAYS AS (val + 10) STORED)',
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_gen_tbl (id INTEGER PRIMARY KEY, x INTEGER, y INTEGER GENERATED ALWAYS AS (x * 3) VIRTUAL)",
      );

      const leadRes = (await tools.get("sqlite_describe_table")?.({
        table: ".lead_gen",
      })) as {
        success: boolean;
        columns: {
          name: string;
          isGenerated?: boolean;
          generatedType?: string;
          generatedExpression?: string;
        }[];
      };
      expect(leadRes.success).toBe(true);
      const calcCol = leadRes.columns.find((c) => c.name === "calc");
      expect(calcCol?.isGenerated).toBe(true);
      expect(calcCol?.generatedType).toBe("STORED");
      expect(calcCol?.generatedExpression).toBe("val + 10");

      const tempRes = (await tools.get("sqlite_describe_table")?.({
        table: "temp_gen_tbl",
      })) as {
        success: boolean;
        columns: {
          name: string;
          isGenerated?: boolean;
          generatedType?: string;
          generatedExpression?: string;
        }[];
      };
      expect(tempRes.success).toBe(true);
      const yCol = tempRes.columns.find((c) => c.name === "y");
      expect(yCol?.isGenerated).toBe(true);
      expect(yCol?.generatedType).toBe("VIRTUAL");
      expect(yCol?.generatedExpression).toBe("x * 3");
    });

    it("should resolve strict and withoutRowid flags from TEMP table when shadowing main table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_tbl (id INTEGER PRIMARY KEY, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_tbl (id INTEGER PRIMARY KEY, code TEXT) STRICT, WITHOUT ROWID",
      );

      const unqualified = (await tools.get("sqlite_describe_table")?.({
        table: "shadow_tbl",
      })) as {
        success: boolean;
        strict?: boolean;
        withoutRowid?: boolean;
        columns: { name: string }[];
      };
      expect(unqualified.success).toBe(true);
      expect(unqualified.columns.map((c) => c.name)).toEqual(["id", "code"]);
      expect(unqualified.strict).toBe(true);
      expect(unqualified.withoutRowid).toBe(true);

      const mainQualified = (await tools.get("sqlite_describe_table")?.({
        table: "main.shadow_tbl",
      })) as {
        success: boolean;
        strict?: boolean;
        withoutRowid?: boolean;
        columns: { name: string }[];
      };
      expect(mainQualified.success).toBe(true);
      expect(mainQualified.columns.map((c) => c.name)).toEqual(["id", "name"]);
      expect(mainQualified.strict).toBe(false);
      expect(mainQualified.withoutRowid).toBe(false);
    });
  });

  describe("sqlite_get_indexes", () => {
    it("should list indexes", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE indexed (id INTEGER, name TEXT)",
      );
      await adapter.executeWriteQuery("CREATE INDEX idx_test ON indexed(name)");

      const result = (await tools.get("sqlite_get_indexes")?.({
        table: "indexed",
      })) as { indexes: { name: string }[] };

      expect(result.indexes.length).toBeGreaterThan(0);
    });

    it("should filter system indexes when excludeSystemIndexes is true", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_tbl (id INTEGER, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_user ON test_tbl(name)",
      );
      // Simulate SpatiaLite system index
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_spatial_ref_sys_test ON test_tbl(id)",
      );

      // Without filter
      const allResult = (await tools.get("sqlite_get_indexes")?.({
        table: "test_tbl",
        excludeSystemIndexes: false,
      })) as { indexes: { name: string }[] };
      const allNames = allResult.indexes.map((i) => i.name);
      expect(allNames).toContain("idx_user");
      expect(allNames).toContain("idx_spatial_ref_sys_test");

      // With filter
      const filteredResult = (await tools.get("sqlite_get_indexes")?.({
        table: "test_tbl",
        excludeSystemIndexes: true,
      })) as { indexes: { name: string }[] };
      const filteredNames = filteredResult.indexes.map((i) => i.name);
      expect(filteredNames).toContain("idx_user");
      expect(filteredNames).not.toContain("idx_spatial_ref_sys_test");
    });

    it("should return TABLE_NOT_FOUND for nonexistent table", async () => {
      const result = (await tools.get("sqlite_get_indexes")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
        code?: string;
        indexes: unknown[];
      };

      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
      expect(result.code).toBe("TABLE_NOT_FOUND");
    });

    it("should detect partial indexes with single quotes inside double-quoted identifiers and include temp indexes", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE apo_tbl (id INTEGER, "o\'brien" TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX idx_apo_partial ON apo_tbl("o\'brien") WHERE "o\'brien" IS NOT NULL',
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE tmp_idx_tbl (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX temp.idx_tmp_val ON tmp_idx_tbl(val)",
      );

      const directStrBool = (await tools.get("sqlite_get_indexes")?.({
        excludeSystem: "  false  ",
      })) as { success: boolean; code?: string };
      expect(directStrBool.success).toBe(false);
      expect(directStrBool.code).toBe("VALIDATION_ERROR");

      const allRes = (await codeModeTools.get("sqlite_get_indexes")?.({
        excludeSystem: "  false  ",
      })) as {
        indexes: {
          name: string;
          table: string;
          partial?: boolean;
          sql: string;
        }[];
      };
      const apoIdx = allRes.indexes.find((i) => i.name === "idx_apo_partial");
      expect(apoIdx?.partial).toBe(true);
      expect(apoIdx?.sql).toContain('"o\'brien"');
      expect(allRes.indexes.some((i) => i.name === "idx_tmp_val")).toBe(true);

      const invalidTbl = (await tools.get("sqlite_get_indexes")?.({
        name: "main.",
      })) as { success: boolean; code?: string };
      expect(invalidTbl.success).toBe(false);
      expect(invalidTbl.code).toBe("VALIDATION_ERROR");

      // Exclude internal _mcp_ tables on unfiltered get_indexes when excludeSystemIndexes is true
      await adapter.executeWriteQuery(
        "CREATE TABLE _mcp_internal (id INTEGER, token TEXT UNIQUE)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_mcp_internal_tok ON _mcp_internal(token)",
      );
      const defaultFiltered = (await tools.get("sqlite_get_indexes")?.({})) as {
        indexes: { name: string; table: string }[];
      };
      expect(
        defaultFiltered.indexes.some((i) => i.table === "_mcp_internal"),
      ).toBe(false);

      const explicitMcpTbl = (await tools.get("sqlite_get_indexes")?.({
        table: "_mcp_internal",
      })) as { indexes: { name: string }[] };
      expect(
        explicitMcpTbl.indexes.some((i) => i.name === "idx_mcp_internal_tok"),
      ).toBe(true);

      // Filter by schema parameter (main vs temp vs nonexistent)
      const tempOnly = (await tools.get("sqlite_get_indexes")?.({
        schema: "temp",
      })) as { indexes: { name: string }[] };
      expect(tempOnly.indexes.map((i) => i.name)).toEqual(["idx_tmp_val"]);

      const badSchema = (await tools.get("sqlite_get_indexes")?.({
        database: "nonexistent_db",
      })) as { success: boolean; code?: string };
      expect(badSchema.success).toBe(false);
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");
    });
  });

  describe("sqlite_create_index validation and formatting", () => {
    it("should reject reserved/system index names and validate columns/expressions/WHERE even when ifNotExists hits an existing index", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE idx_val_tbl (id INTEGER, name TEXT)",
      );

      const reservedRes = (await tools.get("sqlite_create_index")?.({
        indexName: "sqlite_custom_idx",
        table: "idx_val_tbl",
        columns: ["name"],
      })) as { success: boolean; code?: string };
      expect(reservedRes.success).toBe(false);
      expect(reservedRes.code).toBe("RESERVED_NAME");

      const sysRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_spatial_ref_sys_custom",
        table: "idx_val_tbl",
        columns: ["name"],
      })) as { success: boolean; code?: string };
      expect(sysRes.success).toBe(false);
      expect(sysRes.code).toBe("SYSTEM_INDEX_PROTECTED");

      await tools.get("sqlite_create_index")?.({
        indexName: "idx_existing",
        table: "idx_val_tbl",
        columns: ["name"],
      });

      const badColRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_existing",
        table: "idx_val_tbl",
        columns: ["nonexistent_col"],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badColRes.success).toBe(false);
      expect(badColRes.code).toBe("COLUMN_NOT_FOUND");

      // Implicit rowid cannot be indexed in SQLite and must fail even when indexExisted is true
      const rowidRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_existing",
        table: "idx_val_tbl",
        columns: ["rowid"],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(rowidRes.success).toBe(false);
      expect(rowidRes.code).toBe("COLUMN_NOT_FOUND");

      // Expressions and WHERE conditions with nonexistent columns must fail even when indexExisted is true
      const badExprRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_existing",
        table: "idx_val_tbl",
        columns: ["lower(nonexistent_col)"],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badExprRes.success).toBe(false);
      expect(badExprRes.code).toBe("COLUMN_NOT_FOUND");

      const badWhereRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_existing",
        table: "idx_val_tbl",
        columns: ["name"],
        condition: "nonexistent_col IS NOT NULL",
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badWhereRes.success).toBe(false);
      expect(badWhereRes.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should support COLLATE/ASC/DESC, table-qualified columns, single-string column coercion, and mixed quotes in WHERE", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE idx_fmt_tbl (id INTEGER, name TEXT, "o\'brien" TEXT)',
      );

      const directStrBoolCreate = (await tools.get("sqlite_create_index")?.({
        name: "my.dotted_idx_direct",
        tableName: "idx_fmt_tbl",
        cols: ["name"],
        ifNotExists: "  true  ",
      })) as { success: boolean; code?: string };
      expect(directStrBoolCreate.success).toBe(false);
      expect(directStrBoolCreate.code).toBe("VALIDATION_ERROR");

      const unquotedDottedErr = (await codeModeTools.get("sqlite_create_index")?.({
        name: "my.dotted_idx",
        tableName: "idx_fmt_tbl",
        cols: ["name"],
      })) as { success: boolean; code?: string };
      expect(unquotedDottedErr.success).toBe(false);
      expect(unquotedDottedErr.code).toBe("DATABASE_NOT_FOUND");

      const createRes = (await codeModeTools.get("sqlite_create_index")?.({
        name: '"my.dotted_idx"',
        tableName: "idx_fmt_tbl",
        cols: [
          "idx_fmt_tbl.name COLLATE NOCASE DESC",
          '"idx_fmt_tbl"."o\'brien" ASC',
          "LOWER(name)",
          "id + 1",
        ],
        whereClause: '"o\'brien" IS NOT NULL AND name != \' select \'',
        ifNotExists: "  true  ",
      })) as { success: boolean; sql?: string };
      expect(createRes.success).toBe(true);
      expect(createRes.sql).toContain('"name" COLLATE NOCASE DESC');
      expect(createRes.sql).toContain('"o\'brien" ASC');

      // Single-string column alias coercion (Code Mode only; direct mode rejects)
      const directSingleCol = (await tools.get("sqlite_create_index")?.({
        index: "idx_single_col_direct",
        table: "idx_fmt_tbl",
        column: "name",
      })) as { success: boolean; code?: string };
      expect(directSingleCol.success).toBe(false);
      expect(directSingleCol.code).toBe("VALIDATION_ERROR");

      const singleColRes = (await codeModeTools.get("sqlite_create_index")?.({
        index: "idx_single_col_coerced",
        table: "idx_fmt_tbl",
        column: "name",
      })) as { success: boolean };
      expect(singleColRes.success).toBe(true);

      // Bare numeric constant literal should be rejected
      const constNumRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_const_num",
        table: "idx_fmt_tbl",
        columns: ["42"],
      })) as { success: boolean; code?: string };
      expect(constNumRes.success).toBe(false);
      expect(constNumRes.code).toBe("INVALID_EXPRESSION");

      // Unknown collation sequence and partial index bind parameters should return VALIDATION_ERROR
      const badCollate = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_bad_coll",
        table: "idx_fmt_tbl",
        columns: ["name COLLATE NO_SUCH_COLLATION"],
      })) as { success: boolean; code?: string };
      expect(badCollate.success).toBe(false);
      expect(badCollate.code).toBe("VALIDATION_ERROR");

      const badParamWhere = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_bad_param",
        table: "idx_fmt_tbl",
        columns: ["name"],
        condition: "id > ?1",
      })) as { success: boolean; code?: string };
      expect(badParamWhere.success).toBe(false);
      expect(badParamWhere.code).toBe("VALIDATION_ERROR");

      // Index name colliding with an existing table name populates resourceName
      const tblCollision = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_fmt_tbl",
        table: "idx_fmt_tbl",
        columns: ["name"],
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(tblCollision.success).toBe(false);
      expect(tblCollision.code).toBe("TABLE_ALREADY_EXISTS");
      expect(tblCollision.details?.resourceName).toBe("idx_fmt_tbl");
    });

    it("should handle literal dotted tables/indexes with explicit schema, system table protection, column string coercion, and 3-part column qualifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.idx_tbl" (id INTEGER PRIMARY KEY, status TEXT, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)',
      );

      // 1. Literal dotted index and table with explicit schema: "main" (CSV string columns in Code Mode)
      const dotIdxRes = (await codeModeTools.get("sqlite_create_index")?.({
        indexName: "dot.idx_1",
        table: "dot.idx_tbl",
        columns: "dot.idx_tbl.status, LOWER(val) DESC",
        schema: "main",
      })) as { success: boolean; sql?: string };
      expect(dotIdxRes.success).toBe(true);
      expect(dotIdxRes.sql).toContain('"dot.idx_1" ON "dot.idx_tbl" ("status", LOWER(val) DESC)');

      // 2. JSON array string columns + 3-part schema.table.column and quoted "table.column" (Code Mode)
      const jsonColRes = (await codeModeTools.get("sqlite_create_index")?.({
        indexName: "idx_json_cols",
        table: "dot.idx_tbl",
        columns: '["main.dot.idx_tbl.status", "\\"dot.idx_tbl.val\\""]',
      })) as { success: boolean; sql?: string };
      expect(jsonColRes.success).toBe(true);
      expect(jsonColRes.sql).toContain('("status", "val")');

      // 3. getIndexes on literal dotted table with schema: "main" vs schema: "temp"
      const getMainDot = (await tools.get("sqlite_get_indexes")?.({
        table: "dot.idx_tbl",
        schema: "main",
      })) as { success: boolean; count?: number };
      expect(getMainDot.success).toBe(true);
      expect(getMainDot.count).toBe(2);

      const getTempDot = (await tools.get("sqlite_get_indexes")?.({
        table: "dot.idx_tbl",
        schema: "temp",
      })) as { success: boolean; code?: string };
      expect(getTempDot.success).toBe(false);
      expect(getTempDot.code).toBe("TABLE_NOT_FOUND");

      // 4. System table protection on sqlite_master and spatial_ref_sys
      const sysMasterRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_sys_master",
        table: "sqlite_master",
        columns: ["name"],
      })) as { success: boolean; code?: string };
      expect(sysMasterRes.success).toBe(false);
      expect(sysMasterRes.code).toBe("SYSTEM_TABLE_PROTECTED");

      const sysSpatiaRes = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_sys_spatia",
        table: "spatial_ref_sys",
        columns: ["auth_name"],
      })) as { success: boolean; code?: string };
      expect(sysSpatiaRes.success).toBe(false);
      expect(sysSpatiaRes.code).toBe("SYSTEM_TABLE_PROTECTED");
    });

    it("should support attached-DB single-target and swapped (schema, table) in get_indexes, positional swap recovery in create_index, and existing-index non-deterministic/collation/parameter validation", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_idx_db");
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_idx_db.aux_tbl (id INTEGER PRIMARY KEY, col_a TEXT, col_b INTEGER)",
      );

      // 1. Swapped positional (indexName, table, column) mapped as { table: indexName, columns: [table], indexName: column } (Code Mode only)
      const directUnswappedCreate = (await tools.get("sqlite_create_index")?.({
        table: "custom_index_one",
        columns: ["aux_idx_db.aux_tbl"],
        indexName: "col_a",
      })) as { success: boolean; code?: string };
      expect(directUnswappedCreate.success).toBe(false);
      expect(directUnswappedCreate.code).toBe("TABLE_NOT_FOUND");

      const swappedCreate = (await codeModeTools.get("sqlite_create_index")?.({
        table: "custom_index_one",
        columns: ["aux_idx_db.aux_tbl"],
        indexName: "col_a",
      })) as { success: boolean; message?: string; sql?: string };
      expect(swappedCreate.success).toBe(true);
      expect(swappedCreate.message).toContain("custom_index_one");
      expect(swappedCreate.sql).toContain('"aux_idx_db"."custom_index_one" ON "aux_tbl" ("col_a")');

      // 2. Existing index (ifNotExists: true) rejects non-deterministic functions, unknown collations, and bind parameters
      const nonDetExisting = (await tools.get("sqlite_create_index")?.({
        indexName: "custom_index_one",
        table: "aux_tbl",
        schema: "aux_idx_db",
        columns: ["random()"],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(nonDetExisting.success).toBe(false);
      expect(nonDetExisting.code).toBe("NON_DETERMINISTIC_FUNCTION");

      const badCollateExisting = (await tools.get("sqlite_create_index")?.({
        indexName: "custom_index_one",
        table: "aux_tbl",
        schema: "aux_idx_db",
        columns: ["col_a COLLATE NO_SUCH_COLLATION"],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badCollateExisting.success).toBe(false);
      expect(badCollateExisting.code).toBe("VALIDATION_ERROR");

      const badParamExisting = (await tools.get("sqlite_create_index")?.({
        indexName: "custom_index_one",
        table: "aux_tbl",
        schema: "aux_idx_db",
        columns: ["col_a"],
        condition: "col_b > ?1",
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badParamExisting.success).toBe(false);
      expect(badParamExisting.code).toBe("VALIDATION_ERROR");

      // 3. get_indexes single-target attached DB fallback ({ table: "aux_idx_db" }) and swapped ({ table: "aux_idx_db", schema: "aux_tbl" }) (Code Mode only)
      const directSingleAux = (await tools.get("sqlite_get_indexes")?.({
        table: "aux_idx_db",
      })) as { success: boolean; code?: string };
      expect(directSingleAux.success).toBe(false);
      expect(directSingleAux.code).toBe("TABLE_NOT_FOUND");

      const directSwappedAux = (await tools.get("sqlite_get_indexes")?.({
        table: "aux_idx_db",
        schema: "aux_tbl",
      })) as { success: boolean; code?: string };
      expect(directSwappedAux.success).toBe(false);
      expect(directSwappedAux.code).toBe("DATABASE_NOT_FOUND");

      const singleTargetAux = (await codeModeTools.get("sqlite_get_indexes")?.({
        table: "aux_idx_db",
      })) as { success: boolean; count?: number; indexes?: { name: string }[] };
      expect(singleTargetAux.success).toBe(true);
      expect(singleTargetAux.count).toBe(1);
      expect(singleTargetAux.indexes?.[0]?.name).toBe("custom_index_one");

      const swappedAux = (await codeModeTools.get("sqlite_get_indexes")?.({
        table: "aux_idx_db",
        schema: "aux_tbl",
      })) as { success: boolean; count?: number; indexes?: { name: string }[] };
      expect(swappedAux.success).toBe(true);
      expect(swappedAux.count).toBe(1);
      expect(swappedAux.indexes?.[0]?.name).toBe("custom_index_one");
    });

    it("should coerce null optional fields, trim padded quoted identifiers, and support schema-first & string-boolean Code Mode positional args", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_pos_db");
      await adapter.executeWriteQuery(
        "CREATE TABLE ws_idx_tbl (id INTEGER PRIMARY KEY, email TEXT, username TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_pos_db.aux_pos_tbl (id INTEGER PRIMARY KEY, code TEXT)",
      );

      // 1. Padded quoted identifiers and null optional fields in create_index / get_indexes / drop_index
      const cNullWs = (await tools.get("sqlite_create_index")?.({
        indexName: '  "idx_ws_email"  ',
        table: '  "ws_idx_tbl"  ',
        columns: ['  "email"  '],
        name: null,
        tableName: null,
        schema: null,
        unique: null,
        ifNotExists: null,
        condition: null,
        where: null,
      })) as { success: boolean; sql?: string };
      expect(cNullWs.success).toBe(true);
      expect(cNullWs.sql).toContain('"idx_ws_email" ON "ws_idx_tbl" ("email")');

      const gNullWs = (await tools.get("sqlite_get_indexes")?.({
        table: '  "ws_idx_tbl"  ',
        tableName: null,
        schema: null,
        excludeSystemIndexes: null,
      })) as { success: boolean; count?: number; indexes?: { name: string }[] };
      expect(gNullWs.success).toBe(true);
      expect(gNullWs.count).toBe(1);
      expect(gNullWs.indexes?.[0]?.name).toBe("idx_ws_email");

      const dNullWs = (await tools.get("sqlite_drop_index")?.({
        indexName: '  "idx_ws_email"  ',
        name: null,
        schema: null,
        ifExists: null,
      })) as { success: boolean };
      expect(dNullWs.success).toBe(true);

      // 2. Code Mode positional permutations: string booleans, schema-first 4-arg, and attached-DB 4th arg
      const api = createSqliteApi(adapter.getToolDefinitions()).createSandboxBindings();
      const schemaApi = api["schema"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;

      const posStrBool = await schemaApi["createIndex"]?.(
        "ws_idx_tbl",
        ["email"],
        "idx_pos_str_bool",
        "true",
        "true",
      );
      expect(posStrBool?.["success"]).toBe(true);
      expect(String(posStrBool?.["sql"])).toContain("CREATE UNIQUE INDEX IF NOT EXISTS");

      const posSchemaFirst1 = await schemaApi["createIndex"]?.(
        "main",
        "ws_idx_tbl",
        ["username"],
        "idx_schema_first_1",
      );
      expect(posSchemaFirst1?.["success"]).toBe(true);
      expect(String(posSchemaFirst1?.["sql"])).toContain('"idx_schema_first_1" ON "ws_idx_tbl" ("username")');

      const posSchemaFirst2 = await schemaApi["createIndex"]?.(
        "main",
        "idx_schema_first_2",
        "ws_idx_tbl",
        ["email", "username"],
      );
      expect(posSchemaFirst2?.["success"]).toBe(true);
      expect(String(posSchemaFirst2?.["sql"])).toContain('"idx_schema_first_2" ON "ws_idx_tbl" ("email", "username")');

      const posAuxFourthArg = await schemaApi["createIndex"]?.(
        "aux_pos_tbl",
        ["code"],
        "idx_aux_fourth",
        "aux_pos_db",
      );
      expect(posAuxFourthArg?.["success"]).toBe(true);
      expect(String(posAuxFourthArg?.["sql"])).toContain('"aux_pos_db"."idx_aux_fourth" ON "aux_pos_tbl" ("code")');
    });
  });
});

describe("SpatiaLite System Helpers", () => {
  describe("isSpatialiteSystemIndex", () => {
    it("should identify SpatiaLite system indexes", () => {
      expect(isSpatialiteSystemIndex("idx_spatial_ref_sys")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_srid_geocols")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_viewsjoin")).toBe(true);
      expect(isSpatialiteSystemIndex("idx_virtssrid")).toBe(true);
      expect(isSpatialiteSystemIndex("sqlite_autoindex_users_1")).toBe(false);
    });

    it("should identify indexes starting with system prefixes", () => {
      expect(isSpatialiteSystemIndex("idx_spatial_ref_sys_test")).toBe(true);
      expect(isSpatialiteSystemIndex("sqlite_autoindex_test")).toBe(false);
    });

    it("should not flag user indexes", () => {
      expect(isSpatialiteSystemIndex("idx_users_name")).toBe(false);
      expect(isSpatialiteSystemIndex("my_index")).toBe(false);
      expect(isSpatialiteSystemIndex("idx_custom")).toBe(false);
    });
  });

  describe("isSpatialiteSystemTable", () => {
    it("should identify SpatiaLite system tables", () => {
      expect(isSpatialiteSystemTable("geometry_columns")).toBe(true);
      expect(isSpatialiteSystemTable("spatial_ref_sys")).toBe(true);
      expect(isSpatialiteSystemTable("spatialite_history")).toBe(true);
    });

    it("should not flag user tables", () => {
      expect(isSpatialiteSystemTable("users")).toBe(false);
      expect(isSpatialiteSystemTable("my_geometry")).toBe(false);
    });
  });

  describe("isSpatialiteSystemView", () => {
    it("should identify SpatiaLite system views", () => {
      expect(isSpatialiteSystemView("geom_cols_ref_sys")).toBe(true);
      expect(isSpatialiteSystemView("spatial_ref_sys_all")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_auth")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_field_infos")).toBe(true);
      expect(isSpatialiteSystemView("vector_layers_statistics")).toBe(true);
    });

    it("should not flag user views", () => {
      expect(isSpatialiteSystemView("my_view")).toBe(false);
      expect(isSpatialiteSystemView("user_layers")).toBe(false);
    });
  });
});
