/**
 * Core & Schema Tools Hardening Tests - Tables
 *
 * Regression tests for edge cases in sqlite_create_table, sqlite_list_tables,
 * and Code Mode normalization for schema.createTable / schema.listTables.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Schema Tables Hardening", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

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

  describe("sqlite_create_table hardening", () => {
    it("should reject DDL breakout via unbalanced parentheses in check and generatedAs", async () => {
      const checkBreakout = (await tools.get("sqlite_create_table")?.({
        table: "breakout_check",
        columns: [
          {
            name: "id",
            type: "INTEGER",
            check: "id > 0), injected_col TEXT DEFAULT 'pwned' CHECK (1=1",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(checkBreakout.success).toBe(false);
      expect(checkBreakout.code).toBe("VALIDATION_ERROR");

      const genBreakout = (await tools.get("sqlite_create_table")?.({
        table: "breakout_gen",
        columns: [
          { name: "id", type: "INTEGER" },
          {
            name: "g",
            type: "INTEGER",
            generatedAs: "id * 2) VIRTUAL, injected_gen TEXT AS (id",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(genBreakout.success).toBe(false);
      expect(genBreakout.code).toBe("VALIDATION_ERROR");

      const tblCheckBreakout = (await tools.get("sqlite_create_table")?.({
        table: "breakout_tbl_check",
        columns: [{ name: "id", type: "INTEGER" }],
        checkConstraints: ["id > 0), injected_col TEXT CHECK (1=1"],
      })) as { success: boolean; code?: string };
      expect(tblCheckBreakout.success).toBe(false);
      expect(tblCheckBreakout.code).toBe("VALIDATION_ERROR");

      const balancedCommaBreakout = (await tools.get("sqlite_create_table")?.({
        table: "breakout_balanced_comma",
        columns: [
          {
            name: "id",
            type: "INTEGER",
            check: "(id > 0), injected_col TEXT DEFAULT (1)",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(balancedCommaBreakout.success).toBe(false);
      expect(balancedCommaBreakout.code).toBe("DB_DANGEROUS_PATTERN");
    });

    it("should unwrap redundant outer CHECK (...) and GENERATED ALWAYS AS (...) wrappers and handle defaultValue edge cases", async () => {
      const wrappedRes = (await tools.get("sqlite_create_table")?.({
        table: "wrapped_constraints_tbl",
        columns: [
          {
            name: "id",
            type: "INTEGER",
            primaryKey: true,
            check: "CHECK (id > 0)",
          },
          {
            name: "calc",
            type: "INTEGER",
            generatedAs: "GENERATED ALWAYS AS (id * 2) STORED",
          },
          {
            name: "calc_paren",
            type: "INTEGER",
            generatedAs: "(id * 3) STORED",
          },
          {
            name: "expr_def",
            type: "INTEGER",
            defaultValue: "(1) + (2)",
            nullable: null,
          },
        ],
        checkConstraints: ["CHECK (id < 1000)"],
        schema: null,
        ifNotExists: null,
      })) as { success: boolean; sql?: string };
      expect(wrappedRes.success).toBe(true);
      expect(wrappedRes.sql).toContain("CHECK (id > 0)");
      expect(wrappedRes.sql).not.toContain("CHECK (CHECK");
      expect(wrappedRes.sql).toContain("GENERATED ALWAYS AS (id * 2) STORED");
      expect(wrappedRes.sql).toContain("GENERATED ALWAYS AS (id * 3) STORED");
      expect(wrappedRes.sql).toContain("DEFAULT ((1) + (2))");

      const conflictingGenType = (await tools.get("sqlite_create_table")?.({
        table: "bad_gen_conflict",
        columns: [
          { name: "id", type: "INTEGER" },
          {
            name: "calc",
            type: "INTEGER",
            generatedAs: "GENERATED ALWAYS AS (id * 2) STORED",
            generatedType: "VIRTUAL",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(conflictingGenType.success).toBe(false);
      expect(conflictingGenType.code).toBe("VALIDATION_ERROR");

      const subqueryDefault = (await tools.get("sqlite_create_table")?.({
        table: "bad_subquery_def",
        columns: [
          {
            name: "id",
            type: "INTEGER",
            defaultValue: "(SELECT 1)",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(subqueryDefault.success).toBe(false);
      expect(subqueryDefault.code).toBe("VALIDATION_ERROR");

      const nullByteDefault = (await tools.get("sqlite_create_table")?.({
        table: "bad_null_def",
        columns: [
          {
            name: "label",
            type: "TEXT",
            defaultValue: "abc\x00def",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(nullByteDefault.success).toBe(false);
      expect(nullByteDefault.code).toBe("VALIDATION_ERROR");
    });

    it("should strip redundant table/schema qualifiers in primaryKey and foreignKeys and reject cross-schema foreignKeys", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE parent_ref (id INTEGER PRIMARY KEY)",
      );

      const qualifiedConstraints = (await tools.get("sqlite_create_table")?.({
        table: "child_ref",
        columns: [
          { name: "id", type: "INTEGER" },
          { name: "parent_id", type: "INTEGER" },
        ],
        primaryKey: ["child_ref.id"],
        foreignKeys: [
          {
            column: "main.child_ref.parent_id",
            targetTable: "main.parent_ref",
            targetColumn: "parent_ref.id",
            onDelete: null,
            onUpdate: null,
          },
        ],
      })) as { success: boolean; sql?: string };
      expect(qualifiedConstraints.success).toBe(true);
      expect(qualifiedConstraints.sql).toContain('PRIMARY KEY ("id")');
      expect(qualifiedConstraints.sql).toContain(
        'FOREIGN KEY ("parent_id") REFERENCES "parent_ref"("id")',
      );

      const crossSchemaFk = (await tools.get("sqlite_create_table")?.({
        table: "temp_child_fk",
        schema: "temp",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "parent_id", type: "INTEGER" },
        ],
        foreignKeys: [
          {
            column: "parent_id",
            targetTable: "main.parent_ref",
            targetColumn: "id",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(crossSchemaFk.success).toBe(false);
      expect(crossSchemaFk.code).toBe("VALIDATION_ERROR");
    });

    it("should reject creating a table with the same name as an existing view even when ifNotExists is true", async () => {
      await adapter.executeWriteQuery("CREATE TABLE base_t (id INTEGER)");
      await adapter.executeWriteQuery("CREATE VIEW existing_view AS SELECT id FROM base_t");

      const res = (await tools.get("sqlite_create_table")?.({
        table: "existing_view",
        columns: [{ name: "id", type: "INTEGER" }],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VIEW_ALREADY_EXISTS");
    });

    it("should validate schema rules before returning early on existing table with ifNotExists: true", async () => {
      await adapter.executeWriteQuery("CREATE TABLE existing_tbl (id INTEGER PRIMARY KEY)");

      const dupCol = (await tools.get("sqlite_create_table")?.({
        table: "existing_tbl",
        columns: [
          { name: "id", type: "INTEGER" },
          { name: "ID", type: "TEXT" },
        ],
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(dupCol.success).toBe(false);
      expect(dupCol.code).toBe("DUPLICATE_COLUMN");

      const badStrict = (await tools.get("sqlite_create_table")?.({
        table: "existing_tbl",
        columns: [{ name: "id", type: "VARCHAR(50)" }],
        strict: true,
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(badStrict.success).toBe(false);
      expect(badStrict.code).toBe("INVALID_DATATYPE");

      const noPkWithoutRowid = (await tools.get("sqlite_create_table")?.({
        table: "existing_tbl",
        columns: [{ name: "id", type: "INTEGER" }],
        withoutRowid: true,
        ifNotExists: true,
      })) as { success: boolean; code?: string };
      expect(noPkWithoutRowid.success).toBe(false);
      expect(noPkWithoutRowid.code).toBe("MISSING_PRIMARY_KEY");
    });

    it("should deduplicate inline PRIMARY KEY / AUTOINCREMENT / NOT NULL / UNIQUE in column type", async () => {
      const res = (await tools.get("sqlite_create_table")?.({
        table: "inline_mods_tbl",
        columns: [
          {
            name: "id",
            type: "INTEGER PRIMARY KEY AUTOINCREMENT",
            primaryKey: true,
            autoIncrement: true,
          },
          {
            name: "code",
            type: "TEXT NOT NULL UNIQUE",
            nullable: false,
            unique: true,
          },
        ],
        strict: true,
      })) as { success: boolean; sql?: string };
      expect(res.success).toBe(true);
      expect(res.sql).not.toContain("PRIMARY KEY PRIMARY KEY");
      expect(res.sql).not.toContain("AUTOINCREMENT AUTOINCREMENT");
      expect(res.sql).not.toContain("NOT NULL NOT NULL");
      expect(res.sql).not.toContain("UNIQUE UNIQUE");
    });

    it("should protect SpatiaLite system tables", async () => {
      const res = (await tools.get("sqlite_create_table")?.({
        table: "spatial_ref_sys",
        columns: [{ name: "srid", type: "INTEGER" }],
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SYSTEM_TABLE_PROTECTED");
    });

    it("should support 64-bit signed BigInt defaultValue and reject out-of-range BigInt", async () => {
      const validBigInt = (await tools.get("sqlite_create_table")?.({
        table: "bigint_def_tbl",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "big_val", type: "INTEGER", defaultValue: 9007199254740993n },
        ],
      })) as { success: boolean; sql?: string };
      expect(validBigInt.success).toBe(true);
      expect(validBigInt.sql).toContain("DEFAULT 9007199254740993");

      const outOfRangeBigInt = (await tools.get("sqlite_create_table")?.({
        table: "bigint_bad_tbl",
        columns: [
          {
            name: "big_val",
            type: "INTEGER",
            defaultValue: 999999999999999999999999999n,
          },
        ],
      })) as { success: boolean; code?: string };
      expect(outOfRangeBigInt.success).toBe(false);
      expect(outOfRangeBigInt.code).toBe("VALIDATION_ERROR");
    });

    it("should support explicit schema, temporary, and column/FK aliases in Code Mode create_table while keeping direct mode strict", async () => {
      const directUndocCol = (await tools.get("sqlite_create_table")?.({
        table: "temp_scoped_direct_reject",
        schema: "temp",
        columns: [
          {
            col: "id",
            dataType: "INTEGER",
            pk: true,
            notNull: true,
          },
        ],
      })) as { success: boolean; code?: string };
      expect(directUndocCol.success).toBe(false);
      expect(directUndocCol.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions());
      const tempCreate = (await api.schema.createTable({
        table: "temp_scoped_tbl",
        schema: "temp",
        columns: [
          {
            col: "id",
            dataType: "INTEGER",
            pk: true,
            notNull: true,
          },
          {
            column: "val",
            columnType: "INTEGER",
            default: 10,
          },
          {
            name: "doubled",
            type: "INTEGER",
            as: "val * 2",
            generatedType: "stored",
          },
        ],
      })) as { success: boolean; sql?: string };
      expect(tempCreate.success).toBe(true);
      expect(tempCreate.sql).toContain('"temp"."temp_scoped_tbl"');
      expect(tempCreate.sql).toContain("GENERATED ALWAYS AS (val * 2) STORED");

      const badSchema = (await tools.get("sqlite_create_table")?.({
        table: "bad_schema_tbl",
        schema: "nonexistent_db",
        columns: [{ name: "id", type: "INTEGER" }],
      })) as { success: boolean; code?: string };
      expect(badSchema.success).toBe(false);
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");

      const conflictSchema = (await tools.get("sqlite_create_table")?.({
        table: "main.conflict_tbl",
        schema: "temp",
        columns: [{ name: "id", type: "INTEGER" }],
      })) as { success: boolean; code?: string };
      expect(conflictSchema.success).toBe(false);
      expect(conflictSchema.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_list_tables and Code Mode normalization", () => {
    it("should preserve filter alias and support positional combinations in Code Mode", async () => {
      await adapter.executeWriteQuery("CREATE TABLE alpha_tbl (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE beta_tbl (id INTEGER)");

      const api = createSqliteApi(adapter.getToolDefinitions());

      const byFilter = (await api.schema.listTables({
        filter: "alpha_%",
      })) as { count: number; tables: { name: string }[] };
      expect(byFilter.count).toBe(1);
      expect(byFilter.tables[0]?.name).toBe("alpha_tbl");

      const byTableAlias = (await api.schema.listTables({
        table: "beta_%",
      })) as { count: number; tables: { name: string }[] };
      expect(byTableAlias.count).toBe(1);
      expect(byTableAlias.tables[0]?.name).toBe("beta_tbl");

      const posLimitBool = (await api.schema.listTables(1, true)) as {
        count: number;
        tables: { name: string }[];
      };
      expect(posLimitBool.count).toBe(2);
      expect(posLimitBool.tables.length).toBe(1);
      expect(posLimitBool.tables[0]?.name).toBe("alpha_tbl");

      const posBoolLimitOffset = (await api.schema.listTables(
        true,
        1,
        1,
      )) as { count: number; tables: { name: string }[] };
      expect(posBoolLimitOffset.count).toBe(2);
      expect(posBoolLimitOffset.tables.length).toBe(1);
      expect(posBoolLimitOffset.tables[0]?.name).toBe("beta_tbl");

      const createPos = (await api.schema.createTable(
        "gamma_strict_wr",
        [{ name: "id", type: "INTEGER", primaryKey: true }],
        true,
        true,
        true,
      )) as { success: boolean; sql?: string };
      expect(createPos.success).toBe(true);
      expect(createPos.sql).toContain("STRICT");
      expect(createPos.sql).toContain("WITHOUT ROWID");
    });

    it("should reject hex strings for numeric limit in list_tables", async () => {
      const res = (await tools.get("sqlite_list_tables")?.({
        limit: "0x10",
      })) as { success: boolean; code?: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    });

    it("should support explicit schema filtering and includeSystemTables inverted alias in list_tables", async () => {
      await adapter.executeWriteQuery("CREATE TABLE main_only_tbl (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_only_tbl (id INTEGER, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (srid INTEGER)",
      );

      const tempList = (await tools.get("sqlite_list_tables")?.({
        schema: "temp",
      })) as {
        success: boolean;
        count: number;
        tables: { name: string; columnCount: number }[];
      };
      expect(tempList.success).toBe(true);
      expect(tempList.tables.map((t) => t.name)).toContain("temp_only_tbl");
      expect(tempList.tables.map((t) => t.name)).not.toContain("main_only_tbl");
      expect(
        tempList.tables.find((t) => t.name === "temp_only_tbl")?.columnCount,
      ).toBe(2);

      const badSchemaList = (await tools.get("sqlite_list_tables")?.({
        schema: "nonexistent_db",
      })) as { success: boolean; code?: string };
      expect(badSchemaList.success).toBe(false);
      expect(badSchemaList.code).toBe("DATABASE_NOT_FOUND");

      const includeSys = (await tools.get("sqlite_list_tables")?.({
        includeSystemTables: true,
      })) as { success: boolean; tables: { name: string }[] };
      expect(includeSys.success).toBe(true);
      expect(includeSys.tables.map((t) => t.name)).toContain("spatial_ref_sys");

      // Normal table with VIRTUAL TABLE ... using fts5 in default value should NOT be hidden as FTS5
      await adapter.executeWriteQuery(
        "CREATE TABLE fake_fts_comment (id INTEGER PRIMARY KEY, note TEXT DEFAULT 'CREATE VIRTUAL TABLE x using fts5(a)')",
      );
      const listWithFakeFts = (await tools.get("sqlite_list_tables")?.({
        search: "fake_fts_%",
      })) as { success: boolean; count: number; tables: { name: string }[] };
      expect(listWithFakeFts.success).toBe(true);
      expect(listWithFakeFts.tables.map((t) => t.name)).toContain(
        "fake_fts_comment",
      );

      // Single-character '_' LIKE wildcard and schema-qualified search
      const underscoreSearch = (await tools.get("sqlite_list_tables")?.({
        search: "main_only_tb_",
        schema: null,
        limit: null,
        offset: null,
      })) as { success: boolean; tables: { name: string }[] };
      expect(underscoreSearch.success).toBe(true);
      expect(underscoreSearch.tables.map((t) => t.name)).toContain(
        "main_only_tbl",
      );

      const api = createSqliteApi(adapter.getToolDefinitions());
      const singleArgTemp = (await api.schema.listTables("temp")) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(singleArgTemp.success).toBe(true);
      expect(singleArgTemp.tables.map((t) => t.name)).toContain(
        "temp_only_tbl",
      );

      const swappedSearchSchema = (await api.schema.listTables(
        "temp",
        "temp_only_%",
      )) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(swappedSearchSchema.success).toBe(true);
      expect(swappedSearchSchema.tables.map((t) => t.name)).toEqual([
        "temp_only_tbl",
      ]);

      const redundantQualifiedSearch = (await api.schema.listTables({
        schema: "temp",
        search: "temp.temp_only_%",
      })) as {
        success: boolean;
        tables: { name: string }[];
      };
      expect(redundantQualifiedSearch.success).toBe(true);
      expect(redundantQualifiedSearch.tables.map((t) => t.name)).toEqual([
        "temp_only_tbl",
      ]);

      const schemaFirstCreate = (await api.schema.createTable(
        "temp",
        "temp_pos_created",
        [{ name: "id", type: "INTEGER", primaryKey: true }],
        true,
      )) as { success: boolean; sql?: string };
      expect(schemaFirstCreate.success).toBe(true);
      expect(schemaFirstCreate.sql).toContain('"temp"."temp_pos_created"');
    });
  });

  describe("sqlite_describe_table and sqlite_drop_table hardening", () => {
    it("should extract generated expressions for Unicode column names, deeply nested CHECK constraints, and ignore spoofed string literals", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE gen_edge_tbl (
          a TEXT DEFAULT ', e INT GENERATED ALWAYS AS (999)',
          가격 INTEGER DEFAULT 10,
          합계 INTEGER GENERATED ALWAYS AS (가격 * 2) STORED,
          deep_col INTEGER CHECK (((가격 > 0))) GENERATED ALWAYS AS (가격 + 1) VIRTUAL,
          e INTEGER GENERATED ALWAYS AS (1 + 1) VIRTUAL
        )`,
      );

      const desc = (await tools.get("sqlite_describe_table")?.({
        table: "gen_edge_tbl",
      })) as {
        success: boolean;
        columns: {
          name: string;
          isGenerated?: boolean;
          generatedType?: string;
          generatedExpression?: string;
        }[];
      };
      expect(desc.success).toBe(true);

      const unicodeCol = desc.columns.find((c) => c.name === "합계");
      expect(unicodeCol?.isGenerated).toBe(true);
      expect(unicodeCol?.generatedType).toBe("STORED");
      expect(unicodeCol?.generatedExpression).toBe("가격 * 2");

      const deepCol = desc.columns.find((c) => c.name === "deep_col");
      expect(deepCol?.isGenerated).toBe(true);
      expect(deepCol?.generatedType).toBe("VIRTUAL");
      expect(deepCol?.generatedExpression).toBe("가격 + 1");

      const spoofedTarget = desc.columns.find((c) => c.name === "e");
      expect(spoofedTarget?.isGenerated).toBe(true);
      expect(spoofedTarget?.generatedExpression).toBe("1 + 1");
    });

    it("should support swapped (schema, table) positional arguments for attached databases in describeTable and dropTable", async () => {
      await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_db");
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_db.aux_only_tbl (id INTEGER PRIMARY KEY, label TEXT)",
      );

      const api = createSqliteApi(adapter.getToolDefinitions());

      const descSwapped = (await api.schema.describeTable(
        "aux_db",
        "aux_only_tbl",
      )) as {
        success: boolean;
        table: string;
        columns: { name: string }[];
      };
      expect(descSwapped.success).toBe(true);
      expect(descSwapped.table).toBe("aux_only_tbl");
      expect(descSwapped.columns.map((c) => c.name)).toEqual(["id", "label"]);

      const dropSwapped = (await api.schema.dropTable(
        "aux_db",
        "aux_only_tbl",
      )) as {
        success: boolean;
        message?: string;
      };
      expect(dropSwapped.success).toBe(true);
      expect(dropSwapped.message).toContain("aux_only_tbl");

      await adapter.executeWriteQuery(
        'CREATE TABLE aux_db.".lead_aux_tbl" (id INTEGER PRIMARY KEY)',
      );
      const descLeadSwapped = (await api.schema.describeTable(
        "aux_db",
        ".lead_aux_tbl",
      )) as {
        success: boolean;
        table: string;
      };
      expect(descLeadSwapped.success).toBe(true);
      expect(descLeadSwapped.table).toBe(".lead_aux_tbl");

      const dropBoolFirst = (await api.schema.dropTable(
        true,
        "aux_db",
        ".lead_aux_tbl",
      )) as {
        success: boolean;
        message?: string;
      };
      expect(dropBoolFirst.success).toBe(true);
      expect(dropBoolFirst.message).toContain(".lead_aux_tbl");

      const dropBoolFirstMissing = (await api.schema.dropTable(
        true,
        "nonexistent_bool_first",
      )) as {
        success: boolean;
        message?: string;
      };
      expect(dropBoolFirstMissing.success).toBe(true);
      expect(dropBoolFirstMissing.message).toContain("does not exist");

      const dropSchemaBoolTable = (await api.schema.dropTable(
        "main",
        true,
        "nonexistent_schema_bool_tbl",
      )) as {
        success: boolean;
        message?: string;
      };
      expect(dropSchemaBoolTable.success).toBe(true);
      expect(dropSchemaBoolTable.message).toContain("does not exist");

      await adapter.executeScript("DETACH DATABASE aux_db");
    });

    it("should format clean TABLE_NOT_FOUND errors and schema-aware suggestions for describeTable and dropTable", async () => {
      await adapter.executeWriteQuery("CREATE TABLE users_main (id INTEGER)");

      const descMissingWithSchema = (await tools.get("sqlite_describe_table")?.({
        table: "nonexistent_xyz",
        schema: "main",
      })) as {
        success: boolean;
        error?: string;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(descMissingWithSchema.success).toBe(false);
      expect(descMissingWithSchema.code).toBe("TABLE_NOT_FOUND");
      expect(descMissingWithSchema.error).toBe(
        "Table 'nonexistent_xyz' does not exist",
      );
      expect(descMissingWithSchema.details?.resourceName).toBe(
        "nonexistent_xyz",
      );

      const dropQualifiedTypo = (await tools.get("sqlite_drop_table")?.({
        table: "main.users_mai",
        ifExists: false,
      })) as {
        success: boolean;
        code?: string;
        suggestion?: string;
      };
      expect(dropQualifiedTypo.success).toBe(false);
      expect(dropQualifiedTypo.code).toBe("TABLE_NOT_FOUND");
      expect(dropQualifiedTypo.suggestion).toContain("users_main");
    });

    it("handles pathological SQL wildcard search patterns in bounded linear time (no ReDoS)", async () => {
      await adapter.executeWriteQuery("CREATE TABLE re_dos_tbl_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaac (id INTEGER)");
      const evilSearch = "%a".repeat(30) + "b";
      const start = performance.now();
      const res = (await tools.get("sqlite_list_tables")?.({
        search: evilSearch,
      })) as { success: boolean; tables: unknown[] };
      expect(res.success).toBe(true);
      expect(res.tables).toEqual([]);
      expect(performance.now() - start).toBeLessThan(200);
    });

    it("protects virtual-table shadow tables in sqlite_drop_table while permitting dropping the parent virtual table", async () => {
      await adapter.executeWriteQuery("CREATE VIRTUAL TABLE docs_fts USING fts5(body)");
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE geo_rtree USING rtree(id, minX, maxX, minY, maxY)",
      );

      const dropFtsShadow = (await tools.get("sqlite_drop_table")?.({
        table: "docs_fts_data",
      })) as { success: boolean; code?: string };
      expect(dropFtsShadow.success).toBe(false);
      expect(dropFtsShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const dropRtreeShadow = (await tools.get("sqlite_drop_table")?.({
        table: "geo_rtree_node",
      })) as { success: boolean; code?: string };
      expect(dropRtreeShadow.success).toBe(false);
      expect(dropRtreeShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const dropParentVtable = (await tools.get("sqlite_drop_table")?.({
        table: "docs_fts",
      })) as { success: boolean };
      expect(dropParentVtable.success).toBe(true);
    });

    it("protects virtual-table shadow tables across truncate, batch_insert, upsert, text_replace, and vector_delete", async () => {
      await adapter.executeWriteQuery("CREATE VIRTUAL TABLE mut_fts USING fts5(body)");
      await adapter.executeWriteQuery("INSERT INTO mut_fts(body) VALUES ('hello world')");

      const truncateShadow = (await tools.get("sqlite_truncate")?.({
        table: "MUT_FTS_DATA",
      })) as { success: boolean; code?: string };
      expect(truncateShadow.success).toBe(false);
      expect(truncateShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const batchInsertShadow = (await tools.get("sqlite_batch_insert")?.({
        table: "mut_fts_data",
        rows: [{ id: 999, block: "bad" }],
      })) as { success: boolean; code?: string };
      expect(batchInsertShadow.success).toBe(false);
      expect(batchInsertShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const upsertShadow = (await tools.get("sqlite_upsert")?.({
        table: "mut_fts_data",
        data: { id: 999, block: "bad" },
      })) as { success: boolean; code?: string };
      expect(upsertShadow.success).toBe(false);
      expect(upsertShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const replaceShadow = (await tools.get("sqlite_text_replace")?.({
        table: "mut_fts_config",
        column: "k",
        search: "version",
        replacement: "broken",
      })) as { success: boolean; code?: string };
      expect(replaceShadow.success).toBe(false);
      expect(replaceShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const vecDeleteShadow = (await tools.get("sqlite_vector_delete")?.({
        table: "mut_fts_data",
        ids: [1],
      })) as { success: boolean; code?: string };
      expect(vecDeleteShadow.success).toBe(false);
      expect(vecDeleteShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const vecStoreShadow = (await tools.get("sqlite_vector_store")?.({
        table: "mut_fts_data",
        id: 999,
        vector: [1, 0],
        vectorColumn: "block",
      })) as { success: boolean; code?: string };
      expect(vecStoreShadow.success).toBe(false);
      expect(vecStoreShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const vecBatchStoreShadow = (await tools.get("sqlite_vector_batch_store")?.({
        table: "mut_fts_data",
        vectorColumn: "block",
        items: [{ id: 999, vector: [1, 0] }],
      })) as { success: boolean; code?: string };
      expect(vecBatchStoreShadow.success).toBe(false);
      expect(vecBatchStoreShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const jsonSetShadow = (await tools.get("sqlite_json_set")?.({
        table: "mut_fts_data",
        column: "block",
        path: "$.a",
        value: 1,
      })) as { success: boolean; code?: string };
      expect(jsonSetShadow.success).toBe(false);
      expect(jsonSetShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const jsonUpdateShadow = (await tools.get("sqlite_json_update")?.({
        table: "mut_fts_data",
        column: "block",
        path: "$.a",
        value: 1,
      })) as { success: boolean; code?: string };
      expect(jsonUpdateShadow.success).toBe(false);
      expect(jsonUpdateShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const jsonInsertShadow = (await tools.get("sqlite_json_insert")?.({
        table: "mut_fts_data",
        column: "block",
        data: { a: 1 },
      })) as { success: boolean; code?: string };
      expect(jsonInsertShadow.success).toBe(false);
      expect(jsonInsertShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const jsonbConvertShadow = (await tools.get("sqlite_jsonb_convert")?.({
        table: "mut_fts_data",
        column: "block",
      })) as { success: boolean; code?: string };
      expect(jsonbConvertShadow.success).toBe(false);
      expect(jsonbConvertShadow.code).toBe("SHADOW_TABLE_PROTECTED");

      const jsonNormShadow = (await tools.get("sqlite_json_normalize_column")?.({
        table: "mut_fts_data",
        column: "block",
      })) as { success: boolean; code?: string };
      expect(jsonNormShadow.success).toBe(false);
      expect(jsonNormShadow.code).toBe("SHADOW_TABLE_PROTECTED");
    });

    it("enforces OCC _version on swapped Code Mode targets in sqlite_json_set and sqlite_json_update", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE occ_json_docs (id INTEGER PRIMARY KEY, data TEXT, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO occ_json_docs (id, data, _version) VALUES (1, '{"a":1}', 1)`,
      );

      const api = createSqliteApi(adapter.getToolDefinitions());
      const missingVerSet = (await api.json.set({
        table: "occ_json_docs.main",
        column: "data",
        path: "$.a",
        value: 2,
      })) as { success: boolean; code?: string; details?: { conflictType?: string } };
      expect(missingVerSet.success).toBe(false);
      expect(missingVerSet.code).toBe("CONFLICT_ERROR");
      expect(missingVerSet.details?.conflictType).toBe("missing_expected_version");

      const missingVerUpdate = (await api.json.update({
        table: "occ_json_docs.main",
        column: "data",
        path: "$.a",
        value: 2,
      })) as { success: boolean; code?: string; details?: { conflictType?: string } };
      expect(missingVerUpdate.success).toBe(false);
      expect(missingVerUpdate.code).toBe("CONFLICT_ERROR");
      expect(missingVerUpdate.details?.conflictType).toBe("missing_expected_version");

      const validSwappedSet = (await api.json.set({
        table: "occ_json_docs.main",
        column: "data",
        path: "$.b",
        value: 9,
        expectedVersion: 1,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; rowsAffected?: number };
      expect(validSwappedSet.success).toBe(true);
      expect(validSwappedSet.rowsAffected).toBe(1);

      const okSwappedInsert = (await api.json.insert({
        table: "occ_json_docs.main",
        column: "data",
        data: { ok: 1 },
        otherColumns: { id: 99 },
      })) as { success: boolean; rowsAffected?: number };
      expect(okSwappedInsert.success).toBe(true);

      const okSwappedInspect = (await api.json.type({
        table: "occ_json_docs.main",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; types?: unknown[] };
      expect(okSwappedInspect.success).toBe(true);

      const missingVerNorm = (await api.json.normalizeColumn({
        table: "occ_json_docs.main",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; code?: string; details?: { conflictType?: string } };
      expect(missingVerNorm.success).toBe(false);
      expect(missingVerNorm.code).toBe("CONFLICT_ERROR");
      expect(missingVerNorm.details?.conflictType).toBe("missing_expected_version");

      const validSwappedNorm = (await api.json.normalizeColumn({
        table: "occ_json_docs.main",
        column: "data",
        expectedVersion: 2,
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean };
      expect(validSwappedNorm.success).toBe(true);

      const missingVerJsonb = (await api.json.jsonbConvert({
        table: "occ_json_docs.main",
        column: "data",
        conditions: [{ column: "id", operator: "=", value: 99 }],
      })) as { success: boolean; code?: string; details?: { conflictType?: string } };
      expect(missingVerJsonb.success).toBe(false);
      expect(missingVerJsonb.code).toBe("CONFLICT_ERROR");
      expect(missingVerJsonb.details?.conflictType).toBe("missing_expected_version");
    });

    it("resolves columns and conditions on swapped Code Mode tables across count, exists, batchInsert, versioning, and anomaly detection", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE swapped_metrics (id INTEGER PRIMARY KEY, score REAL NOT NULL, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO swapped_metrics (id, score, _version) VALUES (1, 10.5, 1), (2, 12.0, 1), (3, 99.0, 1)",
      );

      const api = createSqliteApi(adapter.getToolDefinitions());

      const countRes = (await api.core.count({
        table: "swapped_metrics.main",
        column: "score",
        conditions: [{ column: "id", operator: ">=", value: 2 }],
      })) as { success: boolean; count: number };
      expect(countRes.success).toBe(true);
      expect(countRes.count).toBe(2);

      const existsRes = (await api.core.exists({
        table: "swapped_metrics.main",
        conditions: [{ column: "score", operator: "=", value: 99 }],
      })) as { success: boolean; exists: boolean };
      expect(existsRes.success).toBe(true);
      expect(existsRes.exists).toBe(true);

      const emptyBatchRes = (await api.core.batchInsert({
        table: "swapped_metrics.main",
        rows: [],
        returning: ["score"],
      })) as { success: boolean; rowsAffected: number };
      expect(emptyBatchRes.success).toBe(true);
      expect(emptyBatchRes.rowsAffected).toBe(0);

      const checkVerRes = (await api.core.checkVersion({
        table: "swapped_metrics.main",
        rowId: 1,
        idColumn: "id",
      })) as { success: boolean; version: number };
      expect(checkVerRes.success).toBe(true);
      expect(checkVerRes.version).toBe(1);

      const condUpdRes = (await api.core.conditionalUpdate({
        table: "swapped_metrics.main",
        data: { score: 11.0 },
        conditions: [{ column: "id", operator: "=", value: 1 }],
        expectedVersion: 1,
      })) as { success: boolean; rowsAffected: number; newVersion: number };
      expect(condUpdRes.success).toBe(true);
      expect(condUpdRes.rowsAffected).toBe(1);
      expect(condUpdRes.newVersion).toBe(2);

      const anomalyRes = (await api.performance.detectQueryAnomalies({
        table: "swapped_metrics.main",
        column: "score",
        conditions: [{ column: "id", operator: ">=", value: 1 }],
      })) as { success: boolean };
      expect(anomalyRes.success).toBe(true);
    });

    it("fails closed with CONFLICT_ERROR when truncating a table that has a _version column", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE trunc_occ (id INTEGER PRIMARY KEY, note TEXT, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO trunc_occ (id, note, _version) VALUES (1, 'keep', 3)",
      );

      const api = createSqliteApi(adapter.getToolDefinitions());
      const truncRes = (await api.core.truncate({
        table: "trunc_occ",
      })) as { success: boolean; code?: string; rowsAffected?: number };
      expect(truncRes.success).toBe(false);
      expect(truncRes.code).toBe("CONFLICT_ERROR");
      expect(truncRes.rowsAffected).toBe(0);

      const check = await adapter.executeReadQuery("SELECT id, note, _version FROM trunc_occ");
      expect(check.rows).toEqual([{ id: 1, note: "keep", _version: 3 }]);
    });
  });
});

