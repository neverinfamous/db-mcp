import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - Triggers", () => {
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

  describe("sqlite_list_triggers", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_table (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery(`
        CREATE TRIGGER update_val AFTER UPDATE ON test_table
        BEGIN
          UPDATE test_table SET val = 'updated' WHERE id = NEW.id;
        END;
      `);
      await adapter.executeWriteQuery(`
        CREATE TRIGGER insert_val BEFORE INSERT ON test_table
        BEGIN
          SELECT 1;
        END;
      `);
    });

    it("should list all triggers", async () => {
      const res = (await tools.get("sqlite_list_triggers")?.({})) as {
        success: boolean;
        triggers: any[];
      };
      expect(res.success).toBe(true);
      expect(res.triggers.length).toBeGreaterThanOrEqual(2);

      const names = res.triggers.map((t: any) => t.name);
      expect(names).toContain("update_val");
      expect(names).toContain("insert_val");

      const updateTrigger = res.triggers.find(
        (t: any) => t.name === "update_val",
      );
      expect(updateTrigger.event).toBe("UPDATE");
      expect(updateTrigger.timing).toBe("AFTER");
    });

    it("should list triggers for specific table", async () => {
      await adapter.executeWriteQuery("CREATE TABLE other_table (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TRIGGER other_trig AFTER DELETE ON other_table BEGIN SELECT 1; END;",
      );

      const res = (await tools.get("sqlite_list_triggers")?.({
        table: "test_table",
      })) as { success: boolean; triggers: any[] };
      expect(res.success).toBe(true);
      expect(res.triggers).toHaveLength(2);
      const names = res.triggers.map((t: any) => t.name);
      expect(names).not.toContain("other_trig");
    });

    it("should handle nonexistent table", async () => {
      const res = (await tools.get("sqlite_list_triggers")?.({
        table: "nonexistent",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("does not exist");
    });

    it("should support dotted and leading-dot table names, escaped-quote trigger names, and aliases", async () => {
      await adapter.executeWriteQuery('CREATE TABLE "my.dotted_tbl" (id INTEGER)');
      await adapter.executeWriteQuery('CREATE TABLE ".lead_tbl" (id INTEGER)');
      await adapter.executeWriteQuery(
        'CREATE TRIGGER "tr"" DELETE" AFTER UPDATE ON "my.dotted_tbl" BEGIN SELECT 1; END;',
      );
      await adapter.executeWriteQuery(
        'CREATE TRIGGER ".lead_tr" BEFORE INSERT ON ".lead_tbl" BEGIN SELECT 1; END;',
      );

      const dottedRes = (await tools.get("sqlite_list_triggers")?.({
        name: "my.dotted_tbl",
        excludeSystem: true,
      })) as { success: boolean; triggers: Array<{ name: string; timing: string; event: string }> };
      expect(dottedRes.success).toBe(true);
      expect(dottedRes.triggers).toHaveLength(1);
      expect(dottedRes.triggers[0]?.name).toBe('tr" DELETE');
      expect(dottedRes.triggers[0]?.timing).toBe("AFTER");
      expect(dottedRes.triggers[0]?.event).toBe("UPDATE");

      const directStrBool = (await tools.get("sqlite_list_triggers")?.({
        name: "my.dotted_tbl",
        excludeSystem: " true ",
      })) as { success: boolean; code?: string };
      expect(directStrBool.success).toBe(false);
      expect(directStrBool.code).toBe("VALIDATION_ERROR");

      const leadRes = (await tools.get("sqlite_list_triggers")?.({
        table: ".lead_tbl",
      })) as { success: boolean; triggers: Array<{ name: string; timing: string; event: string }> };
      expect(leadRes.success).toBe(true);
      expect(leadRes.triggers).toHaveLength(1);
      expect(leadRes.triggers[0]?.name).toBe(".lead_tr");
      expect(leadRes.triggers[0]?.timing).toBe("BEFORE");
      expect(leadRes.triggers[0]?.event).toBe("INSERT");
    });

    it("should return VALIDATION_ERROR for empty-quoted or dot-only table identifiers", async () => {
      for (const badTable of ['""', ".", "main.", '"".foo', "   "]) {
        const res = (await tools.get("sqlite_list_triggers")?.({
          table: badTable,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should support explicit schema parameter, database alias, and dotted table names with schema", async () => {
      await adapter.executeWriteQuery("CREATE TEMP TABLE temp_tr_tbl (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TEMP TRIGGER temp_only_tr AFTER INSERT ON temp_tr_tbl BEGIN SELECT 1; END;",
      );
      await adapter.executeWriteQuery('CREATE TABLE "dot.schema_tbl" (id INTEGER)');
      await adapter.executeWriteQuery(
        'CREATE TRIGGER "dot.schema_tr" AFTER DELETE ON "dot.schema_tbl" BEGIN SELECT 1; END;',
      );

      const tempRes = (await tools.get("sqlite_list_triggers")?.({
        database: "temp",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(tempRes.success).toBe(true);
      expect(tempRes.triggers.map((t) => t.name)).toEqual(["temp_only_tr"]);

      const dotWithSchema = (await tools.get("sqlite_list_triggers")?.({
        table: "dot.schema_tbl",
        schema: "main",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(dotWithSchema.success).toBe(true);
      expect(dotWithSchema.triggers.map((t) => t.name)).toEqual(["dot.schema_tr"]);

      const mismatchRes = (await tools.get("sqlite_list_triggers")?.({
        table: "temp.temp_tr_tbl",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(mismatchRes.success).toBe(false);
      expect(mismatchRes.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        "CREATE TEMP TRIGGER temp_on_main_tr AFTER INSERT ON test_table BEGIN SELECT 1; END;",
      );
      const tempOnMainRes = (await tools.get("sqlite_list_triggers")?.({
        tbl: "test_table",
        schema: "temp",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(tempOnMainRes.success).toBe(true);
      expect(tempOnMainRes.triggers.map((t) => t.name)).toEqual(["temp_on_main_tr"]);

      const tempOnQualMainRes = (await tools.get("sqlite_list_triggers")?.({
        table: "main.test_table",
        schema: "temp",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(tempOnQualMainRes.success).toBe(true);
      expect(tempOnQualMainRes.triggers.map((t) => t.name)).toEqual(["temp_on_main_tr"]);

      await adapter.executeWriteQuery('CREATE TABLE "temp.lit_main_tbl" (id INTEGER)');
      await adapter.executeWriteQuery(
        'CREATE TRIGGER "temp.lit_main_tr" AFTER INSERT ON "temp.lit_main_tbl" BEGIN SELECT 1; END;',
      );
      const litTempInMainRes = (await tools.get("sqlite_list_triggers")?.({
        table: "temp.lit_main_tbl",
        schema: "main",
        includeSystemTriggers: false,
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(litTempInMainRes.success).toBe(true);
      expect(litTempInMainRes.triggers.map((t) => t.name)).toEqual(["temp.lit_main_tr"]);

      const directNumBool = (await tools.get("sqlite_list_triggers")?.({
        table: "temp.lit_main_tbl",
        schema: "main",
        includeSystemTriggers: 0,
      })) as { success: boolean; code?: string };
      expect(directNumBool.success).toBe(false);
      expect(directNumBool.code).toBe("VALIDATION_ERROR");

      const listDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_list_triggers");
      const cmStrRes = (await listDef?.handler(
        {
          table: "temp.lit_main_tbl",
          schema: "main",
          includeSystemTriggers: 0,
        },
        { scopes: ["read", "write", "admin"], isCodeMode: true } as never,
      )) as { success: boolean; triggers: Array<{ name: string }> };
      expect(cmStrRes.success).toBe(true);
      expect(cmStrRes.triggers.map((t) => t.name)).toEqual(["temp.lit_main_tr"]);
    });

    it("should scope unqualified table filters to the resolved schema (plus temp) and not leak same-named attached tables", async () => {
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux_scope");
      await adapter.executeWriteQuery("CREATE TABLE aux_scope.test_table (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TRIGGER aux_scope.aux_only_tr AFTER INSERT ON test_table BEGIN SELECT 1; END;",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TRIGGER temp_scope_tr AFTER DELETE ON main.test_table BEGIN SELECT 1; END;",
      );

      const unqualified = (await tools.get("sqlite_list_triggers")?.({
        table: "test_table",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(unqualified.success).toBe(true);
      const names = unqualified.triggers.map((t) => t.name).sort();
      expect(names).toEqual(["insert_val", "temp_scope_tr", "update_val"]);

      const auxQualified = (await tools.get("sqlite_list_triggers")?.({
        table: "aux_scope.test_table",
      })) as { success: boolean; triggers: Array<{ name: string }> };
      expect(auxQualified.success).toBe(true);
      expect(auxQualified.triggers.map((t) => t.name)).toEqual(["aux_only_tr"]);

      const unfiltered = (await tools.get("sqlite_list_triggers")?.({})) as {
        success: boolean;
        triggers: Array<{ name: string }>;
      };
      expect(unfiltered.triggers.map((t) => t.name)).toContain("aux_only_tr");
      await adapter.rawQuery("DETACH DATABASE aux_scope");
    });
  });

  describe("sqlite_create_trigger", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE test_create (id INTEGER, ts TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE VIEW test_view AS SELECT * FROM test_create",
      );
    });

    it("should require name, table, event, timing, body", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        table: "test_create",
        event: "INSERT",
        timing: "AFTER",
        body: "SELECT 1;",
      })) as { success: boolean };
      expect(res.success).toBe(false); // missing name
    });

    it("should validate trigger name", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "",
        table: "test_create",
        event: "INSERT",
        timing: "AFTER",
        body: "SELECT 1;",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/Invalid trigger name|Too small/);
    });

    it("should reject INSTEAD OF on tables", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig",
        table: "test_create",
        event: "INSERT",
        timing: "INSTEAD OF",
        body: "SELECT 1;",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("only be created on views");
    });

    it("should allow INSTEAD OF on views", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_view",
        table: "test_view",
        event: "INSERT",
        timing: "INSTEAD OF",
        body: "INSERT INTO test_create (id) VALUES (NEW.id);",
      })) as { success: boolean };
      expect(res.success).toBe(true);
    });

    it("should reject columns on non-UPDATE events", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig",
        table: "test_create",
        event: "INSERT",
        timing: "AFTER",
        columns: ["ts"],
        body: "SELECT 1;",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("only be specified for UPDATE");
    });

    it("should create trigger successfully", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_success",
        table: "test_create",
        event: "UPDATE",
        timing: "AFTER",
        columns: ["ts"],
        whenClause: "NEW.ts IS NOT NULL",
        forEachRow: true,
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(res.success).toBe(true);
      expect(res.sql).toContain("UPDATE OF");
      expect(res.sql).toContain("FOR EACH ROW");
      expect(res.sql).toContain("WHEN NEW.ts IS NOT NULL");
    });

    it("should support updateColumns and when parameter aliases", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_aliases",
        table: "test_create",
        event: "UPDATE",
        timing: "AFTER",
        updateColumns: ["ts"],
        when: "NEW.ts IS NOT NULL",
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(res.success).toBe(true);
      expect(res.sql).toContain('UPDATE OF "ts"');
      expect(res.sql).toContain("WHEN NEW.ts IS NOT NULL");
    });

    it("should return COLUMN_NOT_FOUND if column in updateColumns does not exist", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_bad_col",
        table: "test_create",
        event: "UPDATE",
        updateColumns: ["nonexistent_col"],
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("COLUMN_NOT_FOUND");
    });

    it("should reject NEW/OLD references to unknown columns in WHEN clause and body", async () => {
      const whenRes = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_bad_when_ref",
        table: "test_create",
        event: "INSERT",
        whenClause: "NEW.ghost = 1",
        body: "SELECT 1;",
      })) as { success: boolean; code: string; error: string };
      expect(whenRes.success).toBe(false);
      expect(whenRes.code).toBe("COLUMN_NOT_FOUND");
      expect(whenRes.error).toContain("WHEN clause");

      const bodyRes = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_bad_body_ref",
        table: "test_create",
        event: "UPDATE",
        body: "SELECT NEW.\"ghost col\";",
      })) as { success: boolean; code: string; error: string };
      expect(bodyRes.success).toBe(false);
      expect(bodyRes.code).toBe("COLUMN_NOT_FOUND");
      expect(bodyRes.error).toContain("ghost col");
    });

    it("should reject OLD in INSERT and NEW in DELETE triggers", async () => {
      const oldRes = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_old_ins",
        table: "test_create",
        event: "INSERT",
        body: "SELECT OLD.id;",
      })) as { success: boolean; code: string };
      expect(oldRes.success).toBe(false);
      expect(oldRes.code).toBe("INVALID_TRIGGER_REFERENCE");

      const newRes = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_new_del",
        table: "test_create",
        event: "DELETE",
        whenClause: "new.id > 0",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(newRes.success).toBe(false);
      expect(newRes.code).toBe("INVALID_TRIGGER_REFERENCE");
    });

    it("should ignore NEW/OLD text in string literals/comments and allow rowid aliases", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_ref_ok",
        table: "test_create",
        event: "UPDATE",
        whenClause: "NEW.rowid > 0 AND OLD.ID IS NOT NULL",
        body: "SELECT 'OLD.ghost', NEW.ts; -- NEW.nothing\n/* OLD.nope */",
      })) as { success: boolean };
      expect(res.success).toBe(true);
    });

    it("should de-duplicate UPDATE OF columns case-insensitively", async () => {
      const res = (await tools.get("sqlite_create_trigger")?.({
        name: "test_trig_dup_cols",
        table: "test_create",
        event: "UPDATE",
        columns: ["ts", "TS"],
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(res.success).toBe(true);
      expect(res.sql).toContain('UPDATE OF "ts"\n');
    });

    it("should preserve dotted column names in UPDATE OF and gate INSTEAD_OF / single-string columns behind isCodeMode", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE dotted_col_tbl (id INTEGER, "my.col" TEXT)',
      );
      const directBadTiming = (await tools.get("sqlite_create_trigger")?.({
        trigger: "test_dotted_col_trig",
        table: "dotted_col_tbl",
        event: " update ",
        timing: " instead_of ",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(directBadTiming.success).toBe(false);
      expect(directBadTiming.code).toBe("VALIDATION_ERROR");

      const directStrCol = (await tools.get("sqlite_create_trigger")?.({
        trigger: "test_dotted_col_trig",
        table: "dotted_col_tbl",
        event: "UPDATE",
        timing: "AFTER",
        columns: "my.col",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(directStrCol.success).toBe(false);
      expect(directStrCol.code).toBe("VALIDATION_ERROR");

      const directUpdateRes = (await tools.get("sqlite_create_trigger")?.({
        trigger: "test_dotted_col_trig_direct",
        table: "dotted_col_tbl",
        event: "UPDATE",
        timing: "AFTER",
        columns: ["my.col"],
        whenClause: 'WHEN NEW."my.col" IS NOT NULL',
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(directUpdateRes.success).toBe(true);
      expect(directUpdateRes.sql).toContain('UPDATE OF "my.col"');
      expect(directUpdateRes.sql).toContain('WHEN NEW."my.col" IS NOT NULL');
      expect(directUpdateRes.sql).not.toContain("WHEN WHEN");

      const createDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_create_trigger");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true } as never;

      const res = (await createDef?.handler(
        {
          trigger: "test_dotted_col_trig",
          table: "dotted_col_tbl",
          event: " update ",
          timing: " instead_of ",
          body: "SELECT 1;",
        },
        cmCtx,
      )) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("SQLITE_LIMITATION");

      const updateRes = (await createDef?.handler(
        {
          trigger: "test_dotted_col_trig",
          table: "dotted_col_tbl",
          event: " update ",
          timing: " after ",
          columns: "my.col",
          whenClause: 'WHEN NEW."my.col" IS NOT NULL',
          body: "SELECT 1;",
        },
        cmCtx,
      )) as { success: boolean; sql: string };
      expect(updateRes.success).toBe(true);
      expect(updateRes.sql).toContain('UPDATE OF "my.col"');
      expect(updateRes.sql).toContain('WHEN NEW."my.col" IS NOT NULL');
      expect(updateRes.sql).not.toContain("WHEN WHEN");
    });

    it("should reject comment-only or semicolon-only trigger bodies and empty WHEN clauses", async () => {
      for (const badBody of ["-- just a comment", "/* block comment */", " ; ; "]) {
        const res = (await tools.get("sqlite_create_trigger")?.({
          name: "bad_body_trig",
          table: "test_create",
          event: "INSERT",
          body: badBody,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }

      const badWhen = (await tools.get("sqlite_create_trigger")?.({
        name: "bad_when_trig",
        table: "test_create",
        event: "INSERT",
        whenClause: "WHEN   ",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(badWhen.success).toBe(false);
      expect(badWhen.code).toBe("VALIDATION_ERROR");
    });

    it("should detect cross-table collisions and temp/main separation with ifNotExists", async () => {
      await adapter.executeWriteQuery("CREATE TABLE other_tbl (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TRIGGER shared_trig AFTER INSERT ON test_create BEGIN SELECT 1; END;",
      );

      const crossTable = (await tools.get("sqlite_create_trigger")?.({
        name: "shared_trig",
        table: "other_tbl",
        event: "INSERT",
        ifNotExists: true,
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(crossTable.success).toBe(false);
      expect(crossTable.code).toBe("TRIGGER_EXISTS_ON_DIFFERENT_TABLE");

      await adapter.executeWriteQuery(
        "CREATE TEMP TRIGGER temp_only_trig AFTER INSERT ON test_create BEGIN SELECT 1; END;",
      );
      const mainCreate = (await tools.get("sqlite_create_trigger")?.({
        name: "temp_only_trig",
        table: "test_create",
        event: "INSERT",
        ifNotExists: true,
        temporary: false,
        body: "SELECT 1;",
      })) as { success: boolean; message: string };
      expect(mainCreate.success).toBe(true);
      expect(mainCreate.message).toContain("created on table");

      await adapter.executeWriteQuery(
        'CREATE TRIGGER "my.dotted.trig" AFTER INSERT ON test_create BEGIN SELECT 1; END;',
      );
      const dottedIdempotent = (await tools.get("sqlite_create_trigger")?.({
        name: "my.dotted.trig",
        table: "test_create",
        event: "INSERT",
        ifNotExists: true,
        body: "SELECT 1;",
      })) as { success: boolean; message: string };
      expect(dottedIdempotent.success).toBe(true);
      expect(dottedIdempotent.message).toContain("already exists");
    });

    it("should block SpatiaLite system trigger prefixes, system tables, and shadow tables", async () => {
      for (const sysTrig of ["ggi_custom", "gcau_custom", "vwgc_custom", "vtgc_custom", "geometry_columns_custom"]) {
        const res = (await tools.get("sqlite_create_trigger")?.({
          name: sysTrig,
          table: "test_create",
          event: "INSERT",
          body: "SELECT 1;",
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("SYSTEM_TRIGGER_PROTECTED");
      }

      await adapter.executeWriteQuery("CREATE TABLE spatial_ref_sys (srid INTEGER)");
      const sysTblRes = (await tools.get("sqlite_create_trigger")?.({
        name: "usr_trig",
        table: "spatial_ref_sys",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(sysTblRes.success).toBe(false);
      expect(sysTblRes.code).toBe("SYSTEM_TABLE_PROTECTED");

      await adapter.executeWriteQuery("CREATE VIRTUAL TABLE fts_test USING fts5(content)");
      const shadowRes = (await tools.get("sqlite_create_trigger")?.({
        name: "shadow_trig",
        table: "fts_test_content",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(shadowRes.success).toBe(false);
      expect(shadowRes.code).toBe("SHADOW_TABLE_PROTECTED");

      const reservedRes = (await tools.get("sqlite_create_trigger")?.({
        name: "sqlite_reserved_trig",
        table: "test_create",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(reservedRes.success).toBe(false);
      expect(reservedRes.code).toBe("RESERVED_NAME");
    });

    it("should resolve UPDATE OF columns on dotted tables and literal table-prefixed columns so triggers fire", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.t3" (id INTEGER PRIMARY KEY, val TEXT, hit INTEGER DEFAULT 0)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE t3_pref (id INTEGER PRIMARY KEY, "t3_pref.col" TEXT, hit INTEGER DEFAULT 0)',
      );

      const dotTableTrig = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_dot_t3",
        table: "dot.t3",
        timing: "AFTER",
        event: "UPDATE",
        columns: ["dot.t3.val"],
        body: 'UPDATE "dot.t3" SET hit = hit + 1 WHERE id = NEW.id;',
      })) as { success: boolean; sql: string };
      expect(dotTableTrig.success).toBe(true);
      expect(dotTableTrig.sql).toContain('UPDATE OF "val"');

      await adapter.executeWriteQuery('INSERT INTO "dot.t3" (id, val) VALUES (1, \'a\')');
      await adapter.executeWriteQuery('UPDATE "dot.t3" SET val = \'b\' WHERE id = 1');
      const dotCheck = await adapter.executeReadQuery('SELECT hit FROM "dot.t3" WHERE id = 1');
      expect(dotCheck.rows?.[0]?.["hit"]).toBe(1);

      const litColTrig = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_t3_pref",
        table: "t3_pref",
        timing: "AFTER",
        event: "UPDATE",
        columns: ["t3_pref.col"],
        body: "UPDATE t3_pref SET hit = hit + 1 WHERE id = NEW.id;",
      })) as { success: boolean; sql: string };
      expect(litColTrig.success).toBe(true);
      expect(litColTrig.sql).toContain('UPDATE OF "t3_pref.col"');

      await adapter.executeWriteQuery('INSERT INTO t3_pref (id, "t3_pref.col") VALUES (1, \'a\')');
      await adapter.executeWriteQuery('UPDATE t3_pref SET "t3_pref.col" = \'b\' WHERE id = 1');
      const litCheck = await adapter.executeReadQuery("SELECT hit FROM t3_pref WHERE id = 1");
      expect(litCheck.rows?.[0]?.["hit"]).toBe(1);
    });

    it("should reject comment-only, semicolon-containing, or unbalanced WHEN clauses and unclosed quotes in body", async () => {
      for (const badWhen of [
        "WHEN -- comment only",
        "/* block comment only */",
        "NEW.id > 0; DROP TABLE test_create",
        "(NEW.id > 0",
        "NEW.id > 0)",
        "NEW.ts = 'unclosed",
      ]) {
        const res = (await tools.get("sqlite_create_trigger")?.({
          name: "bad_when_lex_trig",
          table: "test_create",
          event: "INSERT",
          whenClause: badWhen,
          body: "SELECT 1;",
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }

      for (const badBody of ["SELECT 'unclosed;", "SELECT /* unclosed comment"]) {
        const res = (await tools.get("sqlite_create_trigger")?.({
          name: "bad_body_lex_trig",
          table: "test_create",
          event: "INSERT",
          body: badBody,
        })) as { success: boolean; code: string };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should support schema parameter, temp. prefix with temporary: true, and reject nonexistent or mismatched schemas", async () => {
      const tempQual = (await tools.get("sqlite_create_trigger")?.({
        name: "temp.temp_qual_trig",
        table: "test_create",
        event: "INSERT",
        temporary: true,
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(tempQual.success).toBe(true);
      expect(tempQual.sql).toContain('CREATE\nTEMP\nTRIGGER\nIF NOT EXISTS\n"temp_qual_trig"');

      const badTempQual = (await tools.get("sqlite_create_trigger")?.({
        name: "main.temp_qual_trig2",
        table: "test_create",
        event: "INSERT",
        temporary: true,
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(badTempQual.success).toBe(false);
      expect(badTempQual.code).toBe("VALIDATION_ERROR");

      const noSchema = (await tools.get("sqlite_create_trigger")?.({
        name: "no_such_db.trig",
        table: "test_create",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(noSchema.success).toBe(false);
      expect(noSchema.code).toBe("DATABASE_NOT_FOUND");

      const noExplicitSchema = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_explicit_bad",
        table: "test_create",
        event: "INSERT",
        schema: "no_such_db",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(noExplicitSchema.success).toBe(false);
      expect(noExplicitSchema.code).toBe("DATABASE_NOT_FOUND");

      const mismatchSchema = (await tools.get("sqlite_create_trigger")?.({
        name: "temp.trig_mismatch",
        table: "test_create",
        event: "INSERT",
        schema: "main",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(mismatchSchema.success).toBe(false);
      expect(mismatchSchema.code).toBe("VALIDATION_ERROR");
    });

    it("should coerce comma-separated and JSON-array columns in Code Mode while rejecting them in direct mode, resolve shadowed schema types, and qualify attached DB triggers", async () => {
      const directCsvCols = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_csv_cols_direct",
        table: "test_create",
        event: "UPDATE",
        timing: "AFTER",
        columns: "id, ts",
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(directCsvCols.success).toBe(false);
      expect(directCsvCols.code).toBe("VALIDATION_ERROR");

      const directJsonCols = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_json_cols_direct",
        table: "test_create",
        event: "UPDATE",
        timing: "AFTER",
        updateColumns: '["main.test_create.id", "ts"]',
        body: "SELECT 1;",
      })) as { success: boolean; code: string };
      expect(directJsonCols.success).toBe(false);
      expect(directJsonCols.code).toBe("VALIDATION_ERROR");

      const createDef = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_create_trigger");
      const cmCtx = { scopes: ["read", "write", "admin"], isCodeMode: true } as never;

      const csvCols = (await createDef?.handler(
        {
          name: "trig_csv_cols",
          table: "test_create",
          event: "UPDATE",
          timing: "AFTER",
          columns: "id, ts",
          body: "SELECT 1;",
        },
        cmCtx,
      )) as { success: boolean; sql: string };
      expect(csvCols.success).toBe(true);
      expect(csvCols.sql).toContain('UPDATE OF "id", "ts"');

      const jsonCols = (await createDef?.handler(
        {
          name: "trig_json_cols",
          table: "test_create",
          event: "UPDATE",
          timing: "AFTER",
          updateColumns: '["main.test_create.id", "ts"]',
          body: "SELECT 1;",
        },
        cmCtx,
      )) as { success: boolean; sql: string };
      expect(jsonCols.success).toBe(true);
      expect(jsonCols.sql).toContain('UPDATE OF "id", "ts"');

      // Shadowing: temp has a VIEW named shadow_vt while main has a TABLE named shadow_vt
      await adapter.executeWriteQuery("CREATE TABLE main.shadow_vt (id INTEGER, val TEXT)");
      await adapter.executeWriteQuery("CREATE TEMP VIEW shadow_vt AS SELECT id, val FROM main.shadow_vt");

      const shadowedMainTableTrig = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_on_shadowed_main_tbl",
        schema: "main",
        table: "shadow_vt",
        timing: "BEFORE",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(shadowedMainTableTrig.success).toBe(true);

      // Literal table "temp.lit_main_tbl" in main with schema: "main"
      await adapter.executeWriteQuery('CREATE TABLE "temp.lit_main_tbl" (id INTEGER, val TEXT)');
      const litTblTrig = (await tools.get("sqlite_create_trigger")?.({
        name: '"temp.lit_main_tr"',
        table: "temp.lit_main_tbl",
        schema: "main",
        timing: "AFTER",
        event: "UPDATE",
        columns: ["val"],
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(litTblTrig.success).toBe(true);

      const litTblTrigIdempotent = (await tools.get("sqlite_create_trigger")?.({
        name: "temp.lit_main_tr",
        table: "temp.lit_main_tbl",
        schema: "main",
        ifNotExists: true,
        timing: "AFTER",
        event: "UPDATE",
        columns: ["val"],
        body: "SELECT 1;",
      })) as { success: boolean; message: string };
      expect(litTblTrigIdempotent.success).toBe(true);
      expect(litTblTrigIdempotent.message).toContain("already exists");

      // Attached database table with table: "aux.aux_tbl" and no schema param
      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux");
      await adapter.executeWriteQuery("CREATE TABLE aux.aux_tbl (id INTEGER, val TEXT)");
      const auxTablePrefixTrig = (await tools.get("sqlite_create_trigger")?.({
        name: "trig_in_aux",
        table: "aux.aux_tbl",
        timing: "AFTER",
        event: "INSERT",
        body: "SELECT 1;",
      })) as { success: boolean; sql: string };
      expect(auxTablePrefixTrig.success).toBe(true);
      expect(auxTablePrefixTrig.sql).toContain('"aux"."trig_in_aux"');
    });

    it("should reject implicit rowid aliases on WITHOUT ROWID tables and views unless explicitly projected", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE wr_tbl (k TEXT PRIMARY KEY, val TEXT) WITHOUT ROWID",
      );
      const wrRowidRes = (await tools.get("sqlite_create_trigger")?.({
        name: "wr_rowid_trig",
        table: "wr_tbl",
        event: "INSERT",
        timing: "AFTER",
        body: "SELECT NEW.rowid;",
      })) as { success: boolean; code: string };
      expect(wrRowidRes.success).toBe(false);
      expect(wrRowidRes.code).toBe("COLUMN_NOT_FOUND");

      const viewRowidRes = (await tools.get("sqlite_create_trigger")?.({
        name: "view_rowid_trig",
        table: "test_view",
        event: "INSERT",
        timing: "INSTEAD OF",
        body: "SELECT NEW._rowid_;",
      })) as { success: boolean; code: string };
      expect(viewRowidRes.success).toBe(false);
      expect(viewRowidRes.code).toBe("COLUMN_NOT_FOUND");

      await adapter.executeWriteQuery(
        "CREATE VIEW view_with_rowid AS SELECT rowid, id FROM test_create",
      );
      const explicitViewRowidRes = (await tools.get("sqlite_create_trigger")?.({
        name: "view_explicit_rowid_trig",
        table: "view_with_rowid",
        event: "INSERT",
        timing: "INSTEAD OF",
        body: "SELECT NEW.rowid;",
      })) as { success: boolean };
      expect(explicitViewRowidRes.success).toBe(true);
    });

    it("should not allow column aliases AS new/old to bypass pseudo-row validation, and should strip WHEN(...) without space", async () => {
      const colAliasBypass = (await tools.get("sqlite_create_trigger")?.({
        name: "col_alias_new_del",
        table: "test_create",
        event: "DELETE",
        timing: "AFTER",
        body: "SELECT OLD.id AS new, NEW.id;",
      })) as { success: boolean; code: string };
      expect(colAliasBypass.success).toBe(false);
      expect(colAliasBypass.code).toBe("INVALID_TRIGGER_REFERENCE");

      const colAliasBadCol = (await tools.get("sqlite_create_trigger")?.({
        name: "col_alias_bad_col",
        table: "test_create",
        event: "INSERT",
        timing: "AFTER",
        body: "SELECT 1 AS new, NEW.missing_col;",
      })) as { success: boolean; code: string };
      expect(colAliasBadCol.success).toBe(false);
      expect(colAliasBadCol.code).toBe("COLUMN_NOT_FOUND");

      const tableAliasOk = (await tools.get("sqlite_create_trigger")?.({
        name: "tbl_alias_new_ok",
        table: "test_create",
        event: "DELETE",
        timing: "AFTER",
        whenClause: "WHEN(OLD.id > 0)",
        body: "SELECT new.id FROM test_create AS new WHERE new.id = OLD.id;",
      })) as { success: boolean; sql: string };
      expect(tableAliasOk.success).toBe(true);
      expect(tableAliasOk.sql).toContain("WHEN (OLD.id > 0)");
      expect(tableAliasOk.sql).not.toContain("WHEN WHEN");
    });
  });

  describe("sqlite_drop_trigger", () => {
    beforeEach(async () => {
      await adapter.executeWriteQuery("CREATE TABLE test_drop (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE TRIGGER to_drop AFTER DELETE ON test_drop BEGIN SELECT 1; END;",
      );
    });

    it("should require name", async () => {
      const res = (await tools.get("sqlite_drop_trigger")?.({})) as {
        success: boolean;
      };
      expect(res.success).toBe(false);
    });

    it("should handle nonexistent trigger", async () => {
      const res = (await tools.get("sqlite_drop_trigger")?.({
        name: "nonexistent",
      })) as { success: boolean; error: string };
      expect(res.success).toBe(false);
      expect(res.error).toContain("does not exist");
    });

    it("should handle nonexistent trigger with ifExists", async () => {
      const res = (await tools.get("sqlite_drop_trigger")?.({
        name: "nonexistent",
        ifExists: true,
      })) as { success: boolean; message: string };
      expect(res.success).toBe(true);
      expect(res.message).toContain("no changes made");
    });

    it("should drop trigger successfully", async () => {
      const res = (await tools.get("sqlite_drop_trigger")?.({
        name: "to_drop",
      })) as { success: boolean };
      expect(res.success).toBe(true);

      const triggerCheck = await adapter.executeReadQuery(
        "SELECT * FROM sqlite_master WHERE type='trigger' AND name='to_drop'",
      );
      expect(triggerCheck.rows).toHaveLength(0);
    });

    it("should drop dotted and leading-dot triggers and handle quoted schema prefixes safely", async () => {
      await adapter.executeWriteQuery(
        'CREATE TRIGGER "my.dotted.trig" AFTER DELETE ON test_drop BEGIN SELECT 1; END;',
      );
      await adapter.executeWriteQuery(
        'CREATE TRIGGER ".lead_trig" AFTER DELETE ON test_drop BEGIN SELECT 1; END;',
      );

      const dropDotted = (await tools.get("sqlite_drop_trigger")?.({
        name: '"my.dotted.trig"',
      })) as { success: boolean };
      expect(dropDotted.success).toBe(true);

      const dropLead = (await tools.get("sqlite_drop_trigger")?.({
        name: ".lead_trig",
      })) as { success: boolean };
      expect(dropLead.success).toBe(true);

      const badSchema = (await tools.get("sqlite_drop_trigger")?.({
        name: '"bad\'schema".some_trig',
      })) as { success: boolean; code: string };
      expect(badSchema.success).toBe(false);
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");

      const explicitBadSchema = (await tools.get("sqlite_drop_trigger")?.({
        name: "to_drop",
        schema: "no_such_schema",
        ifExists: true,
      })) as { success: boolean; code: string };
      expect(explicitBadSchema.success).toBe(false);
      expect(explicitBadSchema.code).toBe("DATABASE_NOT_FOUND");

      const mismatchDropSchema = (await tools.get("sqlite_drop_trigger")?.({
        name: "temp.to_drop",
        schema: "main",
      })) as { success: boolean; code: string };
      expect(mismatchDropSchema.success).toBe(false);
      expect(mismatchDropSchema.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        'CREATE TRIGGER "temp.lit_in_main" AFTER DELETE ON test_drop BEGIN SELECT 1; END;',
      );
      const dropLitTempInMain = (await tools.get("sqlite_drop_trigger")?.({
        name: "temp.lit_in_main",
        schema: "main",
      })) as { success: boolean };
      expect(dropLitTempInMain.success).toBe(true);

      const dropOuterQuotedSchemaTrig = (await tools.get("sqlite_drop_trigger")?.({
        name: '"main.to_drop"',
      })) as { success: boolean };
      expect(dropOuterQuotedSchemaTrig.success).toBe(true);

      const reservedDrop = (await tools.get("sqlite_drop_trigger")?.({
        name: "sqlite_reserved_tr",
        ifExists: true,
      })) as { success: boolean; code: string };
      expect(reservedDrop.success).toBe(false);
      expect(reservedDrop.code).toBe("RESERVED_NAME");

      const wsSchema = (await tools.get("sqlite_drop_trigger")?.({
        name: '"   ".some_trig',
      })) as { success: boolean; code: string };
      expect(wsSchema.success).toBe(false);
      expect(wsSchema.code).toBe("VALIDATION_ERROR");

      for (const sysTrig of ["gcau_geometry_columns", "vwgc_views_geometry_columns", "vtgc_virts_geometry_columns"]) {
        const sysDrop = (await tools.get("sqlite_drop_trigger")?.({
          name: sysTrig,
          ifExists: true,
        })) as { success: boolean; code: string };
        expect(sysDrop.success).toBe(false);
        expect(sysDrop.code).toBe("SYSTEM_TRIGGER_PROTECTED");
      }
    });
  });
});
