import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - Alter Table", () => {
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

  describe("sqlite_alter_table", () => {
    it("should handle invalid inputs", async () => {
      // Invalid alias resolution / parse error
      const result1 = (await tools.get("sqlite_alter_table")?.({
        table: 123,
      })) as { success: boolean; error: string };
      expect(result1.success).toBe(false);

      // Invalid table name
      const result2 = (await tools.get("sqlite_alter_table")?.({
        table: "",
        operation: "add_column",
      })) as { success: boolean; error: string };
      expect(result2.success).toBe(false);

      // Nonexistent table
      const result3 = (await tools.get("sqlite_alter_table")?.({
        table: "nonexistent",
        operation: "add_column",
      })) as { success: boolean; error: string };
      expect(result3.success).toBe(false);
      expect(result3.error).toContain("does not exist");
    });

    describe("add_column", () => {
      beforeEach(async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE test_add (id INTEGER PRIMARY KEY)",
        );
      });

      it("should require column and type", async () => {
        const res1 = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
        })) as { success: boolean };
        expect(res1.success).toBe(false);

        const res2 = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "new_col",
        })) as { success: boolean };
        expect(res2.success).toBe(false);
      });

      it("should prevent adding existing column", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "id",
          type: "INTEGER",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("already exists");
      });

      it("should prevent adding PRIMARY KEY or UNIQUE columns", async () => {
        const res1 = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "pk",
          type: "INTEGER PRIMARY KEY",
        })) as { success: boolean; error: string };
        expect(res1.success).toBe(false);
        expect(res1.error).toContain("PRIMARY KEY");

        const res2 = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "unq",
          type: "INTEGER UNIQUE",
        })) as { success: boolean; error: string };
        expect(res2.success).toBe(false);
        expect(res2.error).toContain("UNIQUE");
      });

      it("should prevent adding NOT NULL column without default", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "nn",
          type: "INTEGER",
          nullable: false,
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("without a non-null default value");
      });

      it("should add a column successfully", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_add",
          operation: "add_column",
          column: "new_col",
          type: "TEXT",
          nullable: false,
          defaultValue: "default_string",
        })) as { success: boolean };
        expect(res.success).toBe(true);

        const colCheck = await adapter.executeReadQuery(
          "PRAGMA table_info(test_add)",
        );
        const cols = colCheck.rows?.map((r: any) => r.name) || [];
        expect(cols).toContain("new_col");
      });
    });

    describe("rename_column", () => {
      beforeEach(async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE test_rename (id INTEGER PRIMARY KEY, old_name TEXT)",
        );
      });

      it("should require column and newName", async () => {
        const res1 = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename",
          operation: "rename_column",
        })) as { success: boolean };
        expect(res1.success).toBe(false);

        const res2 = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename",
          operation: "rename_column",
          column: "old_name",
        })) as { success: boolean };
        expect(res2.success).toBe(false);
      });

      it("should handle nonexistent source column", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename",
          operation: "rename_column",
          column: "nonexistent",
          newName: "new_name",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("does not exist in table");
      });

      it("should handle existing target column", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename",
          operation: "rename_column",
          column: "old_name",
          newName: "id",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("already exists in table");
      });

      it("should rename column successfully", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename",
          operation: "rename_column",
          column: "old_name",
          newName: "new_name",
        })) as { success: boolean };
        expect(res.success).toBe(true);

        const colCheck = await adapter.executeReadQuery(
          "PRAGMA table_info(test_rename)",
        );
        const cols = colCheck.rows?.map((r: any) => r.name) || [];
        expect(cols).toContain("new_name");
        expect(cols).not.toContain("old_name");
      });
    });

    describe("drop_column", () => {
      beforeEach(async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE test_drop (id INTEGER PRIMARY KEY, to_drop TEXT)",
        );
      });

      it("should require column", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_drop",
          operation: "drop_column",
        })) as { success: boolean };
        expect(res.success).toBe(false);
      });

      it("should handle nonexistent column", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_drop",
          operation: "drop_column",
          column: "nonexistent",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("does not exist in table");
      });

      it("should prevent dropping the last column", async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE test_single (id INTEGER)",
        );
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_single",
          operation: "drop_column",
          column: "id",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("Cannot drop the only column");
      });

      it("should drop column successfully", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_drop",
          operation: "drop_column",
          column: "to_drop",
        })) as { success: boolean };
        expect(res.success).toBe(true);

        const colCheck = await adapter.executeReadQuery(
          "PRAGMA table_info(test_drop)",
        );
        const cols = colCheck.rows?.map((r: any) => r.name) || [];
        expect(cols).not.toContain("to_drop");
      });

      it("should report the dependent index when dropping an indexed column", async () => {
        await adapter.executeWriteQuery(
          'CREATE INDEX "idx to drop" ON test_drop (to_drop)',
        );
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_drop",
          operation: "drop_column",
          column: "to_drop",
        })) as { success: boolean; error: string; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("DROP_COLUMN_FAILED");
        expect(res.error).toContain("idx to drop");
        expect(res.error).toContain("depends on it");
      });
    });

    describe("rename_table", () => {
      beforeEach(async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE test_rename_tbl (id INTEGER PRIMARY KEY)",
        );
      });

      it("should require newName", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
        })) as { success: boolean };
        expect(res.success).toBe(false);
      });

      it("should validate newName format", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "invalid\x00table",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("Invalid new table name");
      });

      it("should handle existing target table", async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE existing_tbl (id INTEGER)",
        );
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "existing_tbl",
        })) as { success: boolean; error: string };
        expect(res.success).toBe(false);
        expect(res.error).toContain("already exists");
      });

      it("should name the conflicting object type when target is a view or index", async () => {
        await adapter.executeWriteQuery(
          "CREATE VIEW existing_view AS SELECT 1 AS x",
        );
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "existing_view",
        })) as { success: boolean; error: string; code: string; suggestion: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("TABLE_EXISTS");
        expect(res.error).toBe("View 'existing_view' already exists");
        expect(res.suggestion).toContain("share one namespace");
      });

      it("should rename table successfully", async () => {
        const res = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "renamed_tbl",
        })) as { success: boolean };
        expect(res.success).toBe(true);

        const tables = await adapter.listTables();
        const names = tables.map((t: any) => t.name);
        expect(names).toContain("renamed_tbl");
        expect(names).not.toContain("test_rename_tbl");
      });

      it("should prevent renaming table to its own name or case-variant", async () => {
        const res1 = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "test_rename_tbl",
        })) as { success: boolean; code: string };
        expect(res1.success).toBe(false);
        expect(res1.code).toBe("TABLE_EXISTS");

        const res2 = (await tools.get("sqlite_alter_table")?.({
          table: "test_rename_tbl",
          operation: "rename_table",
          newName: "TEST_RENAME_TBL",
        })) as { success: boolean; code: string };
        expect(res2.success).toBe(false);
        expect(res2.code).toBe("TABLE_EXISTS");
      });
    });

    describe("edge cases and hardening", () => {
      it("should reject whitespace/empty-quoted identifiers and nonexistent schemas with sql: ''", async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE edge_tbl (id INTEGER PRIMARY KEY, name TEXT)",
        );

        for (const badTable of ["   ", '""', ".", "main."]) {
          const res = (await tools.get("sqlite_alter_table")?.({
            table: badTable,
            operation: "add_column",
            column: "col",
            type: "TEXT",
          })) as { success: boolean; code: string; sql: string };
          expect(res.success).toBe(false);
          expect(res.code).toBe("VALIDATION_ERROR");
          expect(res.sql).toBe("");
        }

        const missingSchema = (await tools.get("sqlite_alter_table")?.({
          table: "nonexistent_schema.edge_tbl",
          operation: "add_column",
          column: "col",
          type: "TEXT",
        })) as {
          success: boolean;
          code: string;
          sql: string;
          details?: { resourceName?: string };
        };
        expect(missingSchema.success).toBe(false);
        expect(missingSchema.code).toBe("DATABASE_NOT_FOUND");
        expect(missingSchema.sql).toBe("");
        expect(missingSchema.details?.resourceName).toBe(
          "nonexistent_schema",
        );

        for (const badCol of ["   ", '""']) {
          const res = (await tools.get("sqlite_alter_table")?.({
            table: "edge_tbl",
            operation: "add_column",
            column: badCol,
            type: "TEXT",
          })) as { success: boolean; code: string; sql: string };
          expect(res.success).toBe(false);
          expect(res.code).toBe("VALIDATION_ERROR");
          expect(res.sql).toBe("");
        }
      });

      it("should resolve unquoted dotted and leading-dot tables and unquote outer-quoted columns", async () => {
        await adapter.executeWriteQuery(
          'CREATE TABLE "dot.alter" (id INTEGER PRIMARY KEY)',
        );
        await adapter.executeWriteQuery(
          'CREATE TABLE ".lead_alter" (id INTEGER PRIMARY KEY)',
        );

        const dotRes = (await tools.get("sqlite_alter_table")?.({
          table: "dot.alter",
          operation: "add_column",
          column: '"quoted_col"',
          type: "TEXT",
        })) as { success: boolean };
        expect(dotRes.success).toBe(true);

        const info = await adapter.executeReadQuery(
          'PRAGMA table_info("dot.alter")',
        );
        const cols = (info.rows ?? []).map((r: any) => r.name);
        expect(cols).toContain("quoted_col");

        const leadRes = (await tools.get("sqlite_alter_table")?.({
          table: ".lead_alter",
          operation: "add_column",
          column: "extra",
          type: "INTEGER",
        })) as { success: boolean };
        expect(leadRes.success).toBe(true);
      });

      it("should block altering views, virtual tables, and shadow tables with SQLITE_LIMITATION", async () => {
        await adapter.executeWriteQuery(
          "CREATE VIRTUAL TABLE v_fts USING fts5(title, body)",
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_edge AS SELECT 1 AS id",
        );

        const viewRes = (await tools.get("sqlite_alter_table")?.({
          table: "v_edge",
          operation: "add_column",
          column: "col",
          type: "TEXT",
        })) as { success: boolean; code: string };
        expect(viewRes.success).toBe(false);
        expect(viewRes.code).toBe("SQLITE_LIMITATION");

        const ftsAdd = (await tools.get("sqlite_alter_table")?.({
          table: "v_fts",
          operation: "add_column",
          column: "col",
          type: "TEXT",
        })) as { success: boolean; code: string };
        expect(ftsAdd.success).toBe(false);
        expect(ftsAdd.code).toBe("SQLITE_LIMITATION");

        const shadowAlter = (await tools.get("sqlite_alter_table")?.({
          table: "v_fts_data",
          operation: "add_column",
          column: "col",
          type: "TEXT",
        })) as { success: boolean; code: string };
        expect(shadowAlter.success).toBe(false);
        expect(shadowAlter.code).toBe("SQLITE_LIMITATION");
      });

      it("should reject NOT NULL with 'NULL' string default, non-finite numeric defaults, and same-name rename_column while allowing case-only column rename and aliases", async () => {
        await adapter.executeWriteQuery(
          "CREATE TABLE edge_defaults (id INTEGER PRIMARY KEY, label TEXT)",
        );

        const nullStrDefault = (await tools.get("sqlite_alter_table")?.({
          table: "edge_defaults",
          operation: "add_column",
          column: "nn_col",
          type: "TEXT",
          nullable: false,
          defaultValue: "NULL",
        })) as { success: boolean; code: string };
        expect(nullStrDefault.success).toBe(false);
        expect(nullStrDefault.code).toBe("SQLITE_LIMITATION");

        const infDefault = (await tools.get("sqlite_alter_table")?.({
          table: "edge_defaults",
          operation: "add_column",
          column: "inf_col",
          type: "REAL",
          defaultValue: Infinity,
        })) as { success: boolean; code: string };
        expect(infDefault.success).toBe(false);
        expect(infDefault.code).toBe("VALIDATION_ERROR");

        const sameCol = (await tools.get("sqlite_alter_table")?.({
          table: "edge_defaults",
          operation: "rename_column",
          column: "label",
          newName: "label",
        })) as { success: boolean; code: string };
        expect(sameCol.success).toBe(false);
        expect(sameCol.code).toBe("COLUMN_EXISTS");

        const caseCol = (await tools.get("sqlite_alter_table")?.({
          table: "edge_defaults",
          operation: "rename_column",
          column: "label",
          newName: "LABEL",
        })) as { success: boolean };
        expect(caseCol.success).toBe(true);

        const directCoerced = (await tools.get("sqlite_alter_table")?.({
          tableName: "edge_defaults",
          op: "ADD_COLUMN",
          col: "score",
          dataType: "INTEGER",
          nullable: "false",
          default: 10,
        })) as { success: boolean; code: string };
        expect(directCoerced.success).toBe(false);
        expect(directCoerced.code).toBe("VALIDATION_ERROR");

        const aliasAdd = (await tools.get("sqlite_alter_table")?.({
          tableName: "edge_defaults",
          op: "add_column",
          col: "score",
          dataType: "INTEGER",
          nullable: false,
          default: 10,
        })) as { success: boolean };
        expect(aliasAdd.success).toBe(true);

        const alterDef = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_alter_table");
        const cmAliasAdd = (await alterDef?.handler(
          {
            tableName: "edge_defaults",
            op: "ADD_COLUMN",
            col: "score_cm",
            dataType: "INTEGER",
            nullable: "false",
            default: 20,
          },
          { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
        )) as { success: boolean };
        expect(cmAliasAdd.success).toBe(true);
      });
    });
  });
});
