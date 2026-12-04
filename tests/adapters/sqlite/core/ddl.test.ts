/**
 * Core Tools Tests - DDL
 *
 * Tests for SQLite core tools related to Data Definition Language:
 * create_table, drop_table, create_index, drop_index.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - DDL", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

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

  describe("sqlite_create_table", () => {
    it("should create a table", async () => {
      const result = await tools.get("sqlite_create_table")?.({
        table: "users",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "name", type: "TEXT" },
        ],
      });

      expect(result).toHaveProperty("success", true);

      const tables = await adapter.listTables();
      expect(tables.map((t) => t.name)).toContain("users");
    });

    it("should handle SQL expression default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "events",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "created_at", type: "TEXT", defaultValue: "datetime('now')" },
          {
            name: "updated_at",
            type: "TEXT",
            defaultValue: "CURRENT_TIMESTAMP",
          },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("(datetime('now'))");
      expect(result.sql).toContain("(CURRENT_TIMESTAMP)");
    });

    it("should handle string literal default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "configs",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "status", type: "TEXT", defaultValue: "pending" },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("DEFAULT 'pending'");
    });

    it("should handle numeric default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "limits",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "max_count", type: "INTEGER", defaultValue: 100 },
          { name: "ratio", type: "REAL", defaultValue: 0.5 },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("DEFAULT 100");
      expect(result.sql).toContain("DEFAULT 0.5");
    });

    it("should handle boolean default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "flags",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "enabled", type: "INTEGER", defaultValue: true },
          { name: "visible", type: "INTEGER", defaultValue: false },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("DEFAULT true");
      expect(result.sql).toContain("DEFAULT false");
    });

    it("should handle null default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "optionals",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "optional_field", type: "TEXT", defaultValue: null },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("DEFAULT NULL");
    });

    it("should handle object default values as JSON", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "jsondata",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "metadata", type: "TEXT", defaultValue: { key: "value" } },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain('DEFAULT \'{"key":"value"}\'');
    });

    it("should escape quotes in string default values", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "quoted",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "message", type: "TEXT", defaultValue: "it's working" },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("DEFAULT 'it''s working'");
    });

    it("should report existing table when using IF NOT EXISTS", async () => {
      await tools.get("sqlite_create_table")?.({
        table: "existing",
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        ifNotExists: true,
      });

      const result = (await tools.get("sqlite_create_table")?.({
        table: "existing",
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
        ifNotExists: true,
      })) as { success: boolean; message: string };

      expect(result.success).toBe(true);
      expect(result.message).toContain("already exists");
    });

    it("should return validation error for invalid table name", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "invalid\x00table",
        columns: [{ name: "id", type: "INTEGER" }],
      })) as { success: boolean; error: string };

      console.log(result); expect(result.success).toBe(false);
      expect(result.error).toContain("Invalid table name");
    });

    it("should return validation error for empty columns array", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "empty_cols",
        columns: [],
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain(
        "At least one column definition is required",
      );
    });

    it("should create table with foreign keys", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE parent (id INTEGER PRIMARY KEY)",
      );

      const result = (await tools.get("sqlite_create_table")?.({
        table: "child",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "parent_id", type: "INTEGER" },
        ],
        foreignKeys: [
          {
            column: "parent_id",
            targetTable: "parent",
            targetColumn: "id",
            onDelete: "CASCADE",
            onUpdate: "RESTRICT",
          },
        ],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("FOREIGN KEY");
      expect(result.sql).toContain("REFERENCES");
      expect(result.sql).toContain("ON DELETE CASCADE");
    });

    it("should create table with check constraints", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "checked_table",
        columns: [{ name: "age", type: "INTEGER" }],
        checkConstraints: ["age >= 18"],
      })) as { success: boolean; sql: string };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("CHECK (age >= 18)");
    });

    it("should reject table creation with invalid check constraint syntax", async () => {
      const result = (await tools.get("sqlite_create_table")?.({
        table: "bad_check",
        columns: [{ name: "age", type: "INTEGER" }],
        checkConstraints: ["age >= "],
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      // SQLite throws a syntax error when it encounters an invalid expression inside CHECK()
      expect(result.error).toMatch(/syntax error|Write query failed/i);
    });

    it("should handle dotted and leading-dot table and column names", async () => {
      // Unquoted prefix.name with an unattached prefix is rejected (no silent literal table)
      const unquoted = (await tools.get("sqlite_create_table")?.({
        table: "my.dotted_table",
        columns: [{ name: "id", type: "INTEGER" }],
      })) as { success: boolean; code: string };
      expect(unquoted.success).toBe(false);
      expect(unquoted.code).toBe("DATABASE_NOT_FOUND");

      const res1 = (await tools.get("sqlite_create_table")?.({
        table: '"my.dotted_table"',
        columns: [
          { name: "user.id", type: "INTEGER" },
          { name: "user.name", type: "TEXT" },
        ],
        primaryKey: ["user.id"],
      })) as { success: boolean; sql: string };
      expect(res1.success).toBe(true);
      expect(res1.sql).toContain('"my.dotted_table"');
      expect(res1.sql).toContain('"user.id"');

      // Idempotent re-creation with ifNotExists: true (unquoted resolves to the existing literal table)
      const res1Repeat = (await tools.get("sqlite_create_table")?.({
        table: "my.dotted_table",
        columns: [{ name: "user.id", type: "INTEGER" }],
        ifNotExists: true,
      })) as { success: boolean; message: string };
      expect(res1Repeat.success).toBe(true);
      expect(res1Repeat.message).toContain("already exists");

      const res2 = (await tools.get("sqlite_create_table")?.({
        table: ".leading_dot",
        columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
      })) as { success: boolean; sql: string };
      expect(res2.success).toBe(true);
      expect(res2.sql).toContain('".leading_dot"');

      const drop1 = (await tools.get("sqlite_drop_table")?.({
        table: "my.dotted_table",
      })) as { success: boolean };
      expect(drop1.success).toBe(true);

      const drop2 = (await tools.get("sqlite_drop_table")?.({
        table: ".leading_dot",
      })) as { success: boolean };
      expect(drop2.success).toBe(true);
    });

    it("should reject empty-quoted, whitespace, trailing-dot, and reserved sqlite_ table or column names", async () => {
      for (const badTable of ['""', "   ", ".", "main.", '"".foo', "sqlite_reserved"]) {
        const res = (await tools.get("sqlite_create_table")?.({
          table: badTable,
          columns: [{ name: "id", type: "INTEGER" }],
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }

      for (const badCol of ['""', "   ", "col\x00name"]) {
        const res = (await tools.get("sqlite_create_table")?.({
          table: "valid_tbl",
          columns: [{ name: badCol, type: "INTEGER" }],
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should reject AUTOINCREMENT on WITHOUT ROWID tables and non-finite numeric defaultValue", async () => {
      const resAuto = (await tools.get("sqlite_create_table")?.({
        table: "bad_wor_auto",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true, autoIncrement: true },
        ],
        withoutRowid: true,
      })) as { success: boolean; code: string };
      expect(resAuto.success).toBe(false);
      expect(resAuto.code).toBe("VALIDATION_ERROR");

      for (const badNum of [Infinity, -Infinity, NaN]) {
        const resInf = (await tools.get("sqlite_create_table")?.({
          table: "bad_num_def",
          columns: [{ name: "val", type: "REAL", defaultValue: badNum }],
        })) as { success: boolean; code: string };
        expect(resInf.success).toBe(false);
        expect(resInf.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should accept referencesTable and referencesColumn aliases in foreignKeys under Code Mode and reject them in direct mode", async () => {
      await adapter.executeWriteQuery("CREATE TABLE ref_parent (id INTEGER PRIMARY KEY)");
      const directRes = (await tools.get("sqlite_create_table")?.({
        name: "ref_child_direct",
        columns: [
          { name: "id", type: "INTEGER", primaryKey: true },
          { name: "p_id", type: "INTEGER" },
        ],
        foreignKeys: [
          {
            column: "p_id",
            referencesTable: "ref_parent",
            referencesColumn: "id",
          },
        ],
      })) as { success: boolean; code?: string };
      expect(directRes.success).toBe(false);
      expect(directRes.code).toBe("VALIDATION_ERROR");

      const createToolDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_create_table");
      const res = (await createToolDef?.handler(
        {
          name: "ref_child",
          columns: [
            { name: "id", type: "INTEGER", primaryKey: true },
            { name: "p_id", type: "INTEGER" },
          ],
          foreignKeys: [
            {
              column: "p_id",
              referencesTable: "ref_parent",
              referencesColumn: "id",
            },
          ],
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; sql: string };
      expect(res.success).toBe(true);
      expect(res.sql).toContain('REFERENCES "ref_parent"("id")');
    });
  });

  describe("sqlite_create_index", () => {
    it("should create an index", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE indexed (id INTEGER, name TEXT)",
      );

      const result = await tools.get("sqlite_create_index")?.({
        indexName: "idx_name",
        table: "indexed",
        columns: ["name"],
      });

      expect(result).toHaveProperty("success", true);
    });

    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_create_index")?.({
        indexName: "idx_bad",
        table: "nonexistent_table_xyz",
        columns: ["col"],
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  describe("sqlite_drop_table", () => {
    it("should drop a table", async () => {
      await adapter.executeWriteQuery("CREATE TABLE todrop (id INTEGER)");

      let tables = await adapter.listTables();
      expect(tables.map((t) => t.name)).toContain("todrop");

      await tools.get("sqlite_drop_table")?.({ table: "todrop" });

      tables = await adapter.listTables();
      expect(tables.map((t) => t.name)).not.toContain("todrop");
    });

    it("should return informative message when table does not exist with ifExists", async () => {
      const result = (await tools.get("sqlite_drop_table")?.({
        table: "nonexistent_table_xyz",
        ifExists: true,
      })) as { success: boolean; message: string };

      expect(result.success).toBe(true);
      expect(result.message).toContain("does not exist");
    });

    it("should return error when table does not exist without ifExists", async () => {
      const result = (await tools.get("sqlite_drop_table")?.({
        table: "nonexistent_table_xyz",
        ifExists: false,
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
    });

    it("should return validation error for invalid table name", async () => {
      for (const badTable of ["invalid\x00table", ".", '""', "   ", "main."]) {
        const result = (await tools.get("sqlite_drop_table")?.({
          table: badTable,
        })) as { success: boolean; code: string; error: string };

        expect(result.success).toBe(false);
        expect(result.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should drop unqualified TEMP tables and support name alias", async () => {
      await adapter.executeWriteQuery("CREATE TEMP TABLE temp_to_drop (id INTEGER)");
      const res = (await tools.get("sqlite_drop_table")?.({
        name: "temp_to_drop",
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const check = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_temp_master WHERE type='table' AND name='temp_to_drop'",
      );
      expect(check.rows?.length ?? 0).toBe(0);
    });

    it("should clean up FTS triggers on drop including case-insensitive table names", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE search_data (id INTEGER, text TEXT)",
      );
      // Create a dummy trigger simulating an FTS5 trigger that inserts into the table
      await adapter.executeWriteQuery(`
        CREATE TRIGGER search_data_ai AFTER INSERT ON search_data
        BEGIN
          INSERT INTO "search_data" (id) VALUES (new.id);
        END;
      `);

      const result = (await tools.get("sqlite_drop_table")?.({
        table: "SEARCH_DATA",
      })) as { success: boolean };

      expect(result.success).toBe(true);

      const triggers = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger'",
      );
      expect(triggers.rows?.map((r) => r.name)).not.toContain("search_data_ai");
    });

    it("should resolve TEMP before main for unqualified drop_table and preserve unrelated triggers", async () => {
      await adapter.executeWriteQuery("CREATE TABLE shared_tbl (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE audit_log (id INTEGER)");
      await adapter.executeWriteQuery(`
        CREATE TRIGGER shared_tbl_ai AFTER INSERT ON shared_tbl
        BEGIN
          INSERT INTO audit_log (id) VALUES (new.id);
        END;
      `);
      await adapter.executeWriteQuery("CREATE TEMP TABLE shared_tbl (temp_id INTEGER)");

      // Dropping unqualified shared_tbl should drop temp.shared_tbl first and leave main.shared_tbl + trigger intact
      const dropTemp = (await tools.get("sqlite_drop_table")?.({
        table: "shared_tbl",
      })) as { success: boolean };
      expect(dropTemp.success).toBe(true);

      const mainTables = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='shared_tbl'",
      );
      expect(mainTables.rows?.length).toBe(1);

      const mainTriggers = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND name='shared_tbl_ai'",
      );
      expect(mainTriggers.rows?.length).toBe(1);

      // Also verify that an unrelated trigger named audit_log_ai on another table is not dropped when audit_log is dropped
      await adapter.executeWriteQuery(`
        CREATE TRIGGER audit_log_ai AFTER INSERT ON shared_tbl
        BEGIN
          SELECT 1;
        END;
      `);
      const dropAudit = (await tools.get("sqlite_drop_table")?.({
        table: "audit_log",
      })) as { success: boolean };
      expect(dropAudit.success).toBe(true);

      const preservedTrigger = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND name='audit_log_ai'",
      );
      expect(preservedTrigger.rows?.length).toBe(1);
    });

    it("should support explicit schema parameter, literal dotted names, and conflict detection in describe_table and drop_table", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "main.dot_tbl" (id INTEGER PRIMARY KEY)');
      await adapter.executeWriteQuery('CREATE TEMP TABLE "main.dot_in_temp" (tid INTEGER)');
      await adapter.executeWriteQuery("CREATE TEMP TABLE explicit_temp_tbl (val TEXT)");

      const descDotMain = (await tools.get("sqlite_describe_table")?.({
        table: '"main.dot_tbl"',
      })) as { success: boolean; columns: { name: string }[] };
      expect(descDotMain.success).toBe(true);
      expect(descDotMain.columns.map((c) => c.name)).toEqual(["id"]);

      const descDotTemp = (await tools.get("sqlite_describe_table")?.({
        table: '"main.dot_in_temp"',
      })) as { success: boolean; columns: { name: string }[] };
      expect(descDotTemp.success).toBe(true);
      expect(descDotTemp.columns.map((c) => c.name)).toEqual(["tid"]);

      const descExplicitTemp = (await tools.get("sqlite_describe_table")?.({
        table: "explicit_temp_tbl",
        schema: "temp",
      })) as { success: boolean; columns: { name: string }[] };
      expect(descExplicitTemp.success).toBe(true);
      expect(descExplicitTemp.columns.map((c) => c.name)).toEqual(["val"]);

      const descConflict = (await tools.get("sqlite_describe_table")?.({
        table: "temp.explicit_temp_tbl",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(descConflict.success).toBe(false);
      expect(descConflict.code).toBe("VALIDATION_ERROR");

      const descMissingDb = (await tools.get("sqlite_describe_table")?.({
        table: "explicit_temp_tbl",
        schema: "nonexistent_db",
      })) as { success: boolean; code: string };
      expect(descMissingDb.success).toBe(false);
      expect(descMissingDb.code).toBe("DATABASE_NOT_FOUND");

      const dropDotMain = (await tools.get("sqlite_drop_table")?.({
        table: '"main.dot_tbl"',
      })) as { success: boolean };
      expect(dropDotMain.success).toBe(true);

      const dropDotTemp = (await tools.get("sqlite_drop_table")?.({
        table: '"main.dot_in_temp"',
      })) as { success: boolean };
      expect(dropDotTemp.success).toBe(true);

      const dropConflict = (await tools.get("sqlite_drop_table")?.({
        table: "temp.explicit_temp_tbl",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(dropConflict.success).toBe(false);
      expect(dropConflict.code).toBe("VALIDATION_ERROR");

      const dropExplicitTemp = (await tools.get("sqlite_drop_table")?.({
        table: "explicit_temp_tbl",
        schema: "temp",
      })) as { success: boolean };
      expect(dropExplicitTemp.success).toBe(true);
    });
  });

  describe("sqlite_drop_index", () => {
    it("should drop an index", async () => {
      await adapter.executeWriteQuery("CREATE TABLE idx_test (id INTEGER, name TEXT)");
      await adapter.executeWriteQuery("CREATE INDEX idx_to_drop ON idx_test(name)");

      const result = (await tools.get("sqlite_drop_index")?.({ indexName: "idx_to_drop" })) as {
        success: boolean;
        message: string;
      };
      expect(result.success).toBe(true);
      expect(result.message).toContain("dropped successfully");

      const indexes = (await tools.get("sqlite_get_indexes")?.({ table: "idx_test" })) as {
        indexes: { name: string }[];
      };
      expect(indexes.indexes.map((i) => i.name)).not.toContain("idx_to_drop");
    });

    it("should return informative message when index does not exist with ifExists", async () => {
      const result = (await tools.get("sqlite_drop_index")?.({
        indexName: "nonexistent_index_xyz",
        ifExists: true,
      })) as { success: boolean; message: string };
      expect(result.success).toBe(true);
      expect(result.message).toContain("does not exist");
    });

    it("should return error when index does not exist without ifExists", async () => {
      const result = (await tools.get("sqlite_drop_index")?.({
        indexName: "nonexistent_index_xyz",
        ifExists: false,
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toContain("does not exist");
    });

    it("should handle single-quoted schema prefixes, dotted names with explicit schema, and system table protection in drop_index", async () => {
      await adapter.executeWriteQuery("CREATE TABLE idx_edge (id INTEGER)");
      await adapter.executeWriteQuery('CREATE INDEX "main.lit_idx" ON idx_edge(id)');
      await adapter.executeWriteQuery('CREATE INDEX "dot.explicit_idx" ON idx_edge(id)');

      const dropLit = (await tools.get("sqlite_drop_index")?.({ indexName: '"main.lit_idx"' })) as {
        success: boolean;
      };
      expect(dropLit.success).toBe(true);

      const dropDotWithSchema = (await tools.get("sqlite_drop_index")?.({
        indexName: "dot.explicit_idx",
        schema: "main",
      })) as { success: boolean };
      expect(dropDotWithSchema.success).toBe(true);

      const badSchema = (await tools.get("sqlite_drop_index")?.({ indexName: '"bad\'schema".some_idx' })) as {
        success: boolean;
        code: string;
      };
      expect(badSchema.success).toBe(false);
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");

      await adapter.executeWriteQuery('CREATE INDEX "temp.lit_in_main" ON idx_edge(id)');
      const directSnake = (await tools.get("sqlite_drop_index")?.({
        index_name: "temp.lit_in_main",
        schema: "main",
      })) as { success: boolean; code?: string };
      expect(directSnake.success).toBe(false);
      expect(directSnake.code).toBe("VALIDATION_ERROR");

      const directStrBool = (await tools.get("sqlite_drop_index")?.({
        indexName: "sqlite_autoindex_idx_edge_1",
        if_exists: "1",
      })) as { success: boolean; code?: string };
      expect(directStrBool.success).toBe(false);
      expect(directStrBool.code).toBe("VALIDATION_ERROR");

      const dropIdxDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_drop_index");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true } as never;

      const dropTempPrefixInMain = (await dropIdxDef?.handler(
        {
          index_name: "temp.lit_in_main",
          schema: "main",
        },
        cmCtx,
      )) as { success: boolean };
      expect(dropTempPrefixInMain.success).toBe(true);

      const reservedDrop = (await dropIdxDef?.handler(
        {
          indexName: "sqlite_autoindex_idx_edge_1",
          if_exists: "1",
        },
        cmCtx,
      )) as { success: boolean; code: string };
      expect(reservedDrop.success).toBe(false);
      expect(reservedDrop.code).toBe("RESERVED_NAME");
    });
  });
});
