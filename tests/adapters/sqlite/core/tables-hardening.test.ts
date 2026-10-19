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

    it("should support explicit schema, temporary, and column/FK aliases in create_table", async () => {
      const tempCreate = (await tools.get("sqlite_create_table")?.({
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
    });
  });
});

