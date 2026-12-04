import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";


describe("Core Tools - Versioning", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let cmTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    cmTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    // Use scopes that cover both DML (write) and DDL (admin)
    const context = { scopes: ["read", "write", "admin"] };
    const cmContext = { scopes: ["read", "write", "admin"], isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      cmTools.set(tool.name, (params) =>
        tool.handler(params, cmContext as never),
      );
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_enable_versioning", () => {
    it("should add _version column and trigger to table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const result = (await tools.get("sqlite_enable_versioning")?.({
        table: "users",
      })) as { success: boolean };

      expect(result.success).toBe(true);

      // Verify column exists
      const tableInfo = await adapter.executeReadQuery(
        "PRAGMA table_info(users)",
      );
      const hasVersionColumn = tableInfo.rows?.some(
        (r) => r.name === "_version",
      );
      expect(hasVersionColumn).toBe(true);

      // Verify trigger exists
      const triggerInfo = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='users'",
      );
      expect(
        triggerInfo.rows?.some((r) => r.name === "_mcp_version_users"),
      ).toBe(true);
    });

    it("should handle shadowed rowid on keyless tables and reject generated, primary-key, or corrupted _version columns", async () => {
      // 1. Keyless table with user column named "rowid" should fall back to "_rowid_" in trigger
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_rowid_tbl (rowid TEXT, label TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO shadow_rowid_tbl (rowid, label) VALUES ('dup', 'first'), ('dup', 'second'), (NULL, 'null_row')",
      );

      const enShadow = (await tools.get("sqlite_enable_versioning")?.({
        table: "shadow_rowid_tbl",
      })) as { success: boolean; sql?: string };
      expect(enShadow.success).toBe(true);
      expect(enShadow.sql).toContain("_rowid_ = NEW._rowid_");

      await adapter.executeWriteQuery(
        "UPDATE shadow_rowid_tbl SET label = 'first_mod' WHERE label = 'first'",
      );
      await adapter.executeWriteQuery(
        "UPDATE shadow_rowid_tbl SET label = 'null_mod' WHERE label = 'null_row'",
      );

      const shadowRows = await adapter.executeReadQuery(
        "SELECT _rowid_ AS internal_id, rowid, label, _version FROM shadow_rowid_tbl ORDER BY _rowid_",
      );
      expect(shadowRows.rows).toEqual([
        { internal_id: 1, rowid: "dup", label: "first_mod", _version: 2 },
        { internal_id: 2, rowid: "dup", label: "second", _version: 1 },
        { internal_id: 3, rowid: null, label: "null_mod", _version: 2 },
      ]);

      // 2. Keyless table with all three rowid aliases shadowed must fail with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE all_shadowed_tbl (rowid TEXT, _rowid_ TEXT, oid TEXT)",
      );
      const enAllShadowed = (await tools.get("sqlite_enable_versioning")?.({
        table: "all_shadowed_tbl",
      })) as { success: boolean; code?: string };
      expect(enAllShadowed.success).toBe(false);
      expect(enAllShadowed.code).toBe("CONFIG_ERROR");

      // 3. Generated _version column must fail with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE gen_ver_tbl (id INTEGER PRIMARY KEY, _version INTEGER GENERATED ALWAYS AS (1) STORED)",
      );
      const enGenVer = (await tools.get("sqlite_enable_versioning")?.({
        table: "gen_ver_tbl",
      })) as { success: boolean; code?: string };
      expect(enGenVer.success).toBe(false);
      expect(enGenVer.code).toBe("CONFIG_ERROR");

      // 4. Primary key _version column must fail with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE pk_ver_tbl (_version INTEGER PRIMARY KEY, name TEXT)",
      );
      const enPkVer = (await tools.get("sqlite_enable_versioning")?.({
        table: "pk_ver_tbl",
      })) as { success: boolean; code?: string };
      expect(enPkVer.success).toBe(false);
      expect(enPkVer.code).toBe("CONFIG_ERROR");

      // 5. Corrupted non-integer values in pre-existing _version column must fail with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE corrupt_ver_tbl (id INTEGER PRIMARY KEY, _version INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO corrupt_ver_tbl VALUES (1, 'bad_str')",
      );
      const enCorruptVer = (await tools.get("sqlite_enable_versioning")?.({
        table: "corrupt_ver_tbl",
      })) as { success: boolean; code?: string };
      expect(enCorruptVer.success).toBe(false);
      expect(enCorruptVer.code).toBe("CONFIG_ERROR");

      // 6. Nullable composite PK columns on rowid table must increment _version even when a PK column is NULL
      await adapter.executeWriteQuery(
        "CREATE TABLE null_comp_pk (k1 TEXT NOT NULL, k2 TEXT, val TEXT, PRIMARY KEY (k1, k2))",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO null_comp_pk VALUES ('a', NULL, 'v1'), ('a', 'b', 'v1')",
      );
      const enNullComp = (await tools.get("sqlite_enable_versioning")?.({
        table: "null_comp_pk",
      })) as { success: boolean };
      expect(enNullComp.success).toBe(true);
      await adapter.executeWriteQuery(
        "UPDATE null_comp_pk SET val = 'v2' WHERE k1 = 'a'",
      );
      const nullCompRows = await adapter.executeReadQuery(
        "SELECT k1, k2, val, _version FROM null_comp_pk ORDER BY k2",
      );
      expect(nullCompRows.rows).toEqual([
        { k1: "a", k2: null, val: "v2", _version: 2 },
        { k1: "a", k2: "b", val: "v2", _version: 2 },
      ]);

      // 7. Untyped _version column with integer/NULL values succeeds and backfills NULL -> 1; TEXT-typed _version fails
      await adapter.executeWriteQuery(
        "CREATE TABLE untyped_ver_tbl (id INTEGER PRIMARY KEY, val TEXT, _version)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO untyped_ver_tbl VALUES (1, 'v1', NULL), (2, 'v2', 3)",
      );
      const enUntyped = (await tools.get("sqlite_enable_versioning")?.({
        table: "untyped_ver_tbl",
        schema: "main",
      })) as { success: boolean; alreadyEnabled?: boolean; sql?: string };
      expect(enUntyped.success).toBe(true);
      expect(enUntyped.alreadyEnabled).toBe(true);
      expect(enUntyped.sql).toContain('AFTER UPDATE ON "untyped_ver_tbl"');
      expect(enUntyped.sql).not.toContain('AFTER UPDATE ON "main".');

      const untypedRows = await adapter.executeReadQuery(
        "SELECT id, _version FROM untyped_ver_tbl ORDER BY id",
      );
      expect(untypedRows.rows).toEqual([
        { id: 1, _version: 1 },
        { id: 2, _version: 3 },
      ]);

      await adapter.executeWriteQuery(
        "CREATE TABLE text_ver_tbl (id INTEGER PRIMARY KEY, _version TEXT)",
      );
      const enTextVer = (await tools.get("sqlite_enable_versioning")?.({
        table: "text_ver_tbl",
      })) as { success: boolean; code?: string };
      expect(enTextVer.success).toBe(false);
      expect(enTextVer.code).toBe("CONFIG_ERROR");
    });
  });

  describe("sqlite_check_version", () => {
    it("should return the current version of a row", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "items" });
      await adapter.executeWriteQuery(
        "INSERT INTO items (id, value) VALUES (1, 'A')",
      );

      const result = (await tools.get("sqlite_check_version")?.({
        table: "items",
        rowId: 1,
      })) as { success: boolean; version: number | null };

      expect(result.success).toBe(true);
      expect(result.version).toBe(1);
    });

    it("should return null for non-existent row", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, value TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "items" });

      const result = (await tools.get("sqlite_check_version")?.({
        table: "items",
        rowId: 999,
      })) as { success: boolean; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("RESOURCE_NOT_FOUND");
    });
  });

  describe("sqlite_conditional_update", () => {
    it("should succeed and increment version when expectedVersion matches", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "tasks" });
      await adapter.executeWriteQuery(
        "INSERT INTO tasks (id, status) VALUES (1, 'pending')",
      );

      const result = (await tools.get("sqlite_conditional_update")?.({
        table: "tasks",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        expectedVersion: 1,
        data: { status: "done" },
      })) as { success: boolean; rowsAffected: number; currentVersion: number };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(1);
      expect(result.currentVersion).toBe(2);

      const check = await adapter.executeReadQuery(
        "SELECT status, _version FROM tasks WHERE id = 1",
      );
      expect(check.rows?.[0]?.status).toBe("done");
      expect(check.rows?.[0]?._version).toBe(2);
    });

    it("should fail when expectedVersion does not match", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE tasks (id INTEGER PRIMARY KEY, status TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "tasks" });
      await adapter.executeWriteQuery(
        "INSERT INTO tasks (id, status) VALUES (1, 'pending')",
      );
      // Simulate another update
      await adapter.executeWriteQuery(
        "UPDATE tasks SET status = 'in_progress', _version = 2 WHERE id = 1",
      );

      const toolCall = tools.get("sqlite_conditional_update")?.({
        table: "tasks",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        expectedVersion: 1, // Stale version
        data: { status: "done" },
      });

      // The handler wrapper formatHandlerError returns { success: false, code: "CONFLICT_ERROR" }
      const res = (await toolCall) as { success: boolean; code: string };
      expect(res.success).toBe(false);
      expect(res.code).toBe("CONFLICT_ERROR");
    });

    it("should normalize Date values in conditions and update data", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE events (id INTEGER PRIMARY KEY, title TEXT, event_time TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "events" });
      const testDate = new Date("2026-06-15T10:00:00.000Z");
      await adapter.executeWriteQuery(
        "INSERT INTO events (id, title, event_time) VALUES (1, 'Launch', ?)",
        [testDate.toISOString()],
      );

      const updateRes = (await tools.get("sqlite_conditional_update")?.({
        table: "events",
        conditions: [{ column: "event_time", operator: "=", value: testDate }],
        expectedVersion: 1,
        data: { title: "Launch Rescheduled", event_time: new Date("2026-06-16T12:00:00.000Z") },
      })) as { success: boolean; rowsAffected: number; currentVersion: number };

      expect(updateRes.success).toBe(true);
      expect(updateRes.rowsAffected).toBe(1);
      expect(updateRes.currentVersion).toBe(2);
    });

    it("should reject invalid Date in conditions with VALIDATION_ERROR", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE events2 (id INTEGER PRIMARY KEY, title TEXT, event_time TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "events2" });

      const res = (await tools.get("sqlite_conditional_update")?.({
        table: "events2",
        conditions: [{ column: "event_time", operator: "=", value: new Date("invalid-date") }],
        expectedVersion: 1,
        data: { title: "Test" },
      })) as { success: boolean; code?: string };

      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    });

    it("should disallow manual updating of _version column", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE guarded (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "guarded" });

      const res = (await tools.get("sqlite_conditional_update")?.({
        table: "guarded",
        conditions: [{ column: "id", operator: "=", value: 1 }],
        expectedVersion: 1,
        data: { _version: 99, val: "hacked" },
      })) as { success: boolean; code: string };

      expect(res.success).toBe(false);
      expect(res.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("expectedVersion guards in existing tools", () => {
    it("sqlite_write_query should enforce expectedVersion on versioned tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "logs" });
      await adapter.executeWriteQuery(
        "INSERT INTO logs (id, msg) VALUES (1, 'start')",
      );

      // Attempt UPDATE without expectedVersion
      const updateCall = tools.get("sqlite_write_query")?.({
        query: "UPDATE logs SET msg = 'mid' WHERE id = 1",
      });

      const resUpdate = (await updateCall) as {
        success: boolean;
        code: string;
      };
      expect(resUpdate.success).toBe(false);
      expect(resUpdate.code).toBe("CONFLICT_ERROR");

      // Attempt UPDATE with expectedVersion
      const validUpdateCall = tools.get("sqlite_write_query")?.({
        query: "UPDATE logs SET msg = 'mid' WHERE id = 1 AND _version = 1",
        expectedVersion: 1,
      });

      const validUpdateRes = (await validUpdateCall) as { success: boolean };
      expect(validUpdateRes.success).toBe(true);

      // Verify it incremented
      const check = (await tools.get("sqlite_check_version")?.({
        table: "logs",
        rowId: 1,
      })) as { version: number };
      expect(check.version).toBe(2);
    });

    it("sqlite_write_query should enforce expectedVersion case-insensitively and validate top-level WHERE _version", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE logs_case (id INTEGER PRIMARY KEY, msg TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "logs_case" });
      await adapter.executeWriteQuery(
        "INSERT INTO logs_case (id, msg) VALUES (1, 'start')",
      );

      // Uppercase table name without expectedVersion must be blocked
      const upperNoVer = (await tools.get("sqlite_write_query")?.({
        query: "UPDATE LOGS_CASE SET msg = 'bypass' WHERE id = 1",
      })) as { success: boolean; code?: string };
      expect(upperNoVer.success).toBe(false);
      expect(upperNoVer.code).toBe("CONFLICT_ERROR");

      // _version only inside a WHERE subquery must be rejected
      const subqBypass = (await tools.get("sqlite_write_query")?.({
        query:
          "UPDATE logs_case SET msg = 'subq' WHERE id IN (SELECT id FROM logs_case WHERE _version = 1)",
        expectedVersion: 1,
      })) as { success: boolean; code?: string };
      expect(subqBypass.success).toBe(false);
      expect(subqBypass.code).toBe("VALIDATION_ERROR");

      // Quoted "_version" identifier in top-level WHERE with bound param should succeed
      const quotedValid = (await tools.get("sqlite_write_query")?.({
        query: 'UPDATE logs_case SET msg = ? WHERE id = 1 AND "_version" = ?',
        params: ["updated", 1],
        expectedVersion: 1,
      })) as { success: boolean; rowsAffected: number };
      expect(quotedValid.success).toBe(true);
      expect(quotedValid.rowsAffected).toBe(1);
    });

    it("sqlite_upsert should enforce expectedVersion on versioned tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cache (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "cache" });
      await adapter.executeWriteQuery(
        "INSERT INTO cache (id, val) VALUES (1, 'hit')",
      );

      // Attempt UPSERT without expectedVersion
      const upsertCall = tools.get("sqlite_upsert")?.({
        table: "cache",
        conflictColumns: ["id"],
        data: { id: 1, val: "miss" },
      });

      const resUpsert = (await upsertCall) as {
        success: boolean;
        code: string;
      };
      expect(resUpsert.success).toBe(false);
      expect(resUpsert.code).toBe("CONFLICT_ERROR");

      // Attempt UPSERT with valid expectedVersion
      const validUpsertCall = tools.get("sqlite_upsert")?.({
        table: "cache",
        conflictColumns: ["id"],
        data: { id: 1, val: "miss" },
        expectedVersion: 1,
      });

      const validUpsertRes = (await validUpsertCall) as { success: boolean };
      expect(validUpsertRes.success).toBe(true);
    });
  });

  describe("sqlite_disable_versioning", () => {
    it("should remove _version column and trigger from table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE records (id INTEGER PRIMARY KEY, data TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "records" });

      const result = (await tools.get("sqlite_disable_versioning")?.({
        table: "records",
      })) as { success: boolean };

      expect(result.success).toBe(true);

      // Verify column is removed
      const tableInfo = await adapter.executeReadQuery(
        "PRAGMA table_info(records)",
      );
      const hasVersionColumn = tableInfo.rows?.some(
        (r) => r.name === "_version",
      );
      expect(hasVersionColumn).toBe(false);

      // Verify trigger is removed
      const triggerInfo = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='records'",
      );
      expect(
        triggerInfo.rows?.some((r) => r.name === "_mcp_version_records"),
      ).toBe(false);
    });

    it("should handle dotted tables, leading-dot tables, dotted primary key columns, temp tables, and pre-existing NULL _version backfill", async () => {
      // 1. Dotted table with dotted primary key column
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.ver_tbl" ("pk.id" INTEGER PRIMARY KEY, "val.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.ver_tbl" VALUES (1, \'initial\')',
      );

      const enDot = (await tools.get("sqlite_enable_versioning")?.({
        name: "dot.ver_tbl",
      })) as { success: boolean };
      expect(enDot.success).toBe(true);

      // Direct UPDATE should fire the trigger cleanly without failing on dotted PK
      await adapter.executeWriteQuery(
        'UPDATE "dot.ver_tbl" SET "val.col" = \'updated\' WHERE "pk.id" = 1',
      );

      const chkDot = (await tools.get("sqlite_check_version")?.({
        name: "dot.ver_tbl",
        filter: { "pk.id": 1 },
      })) as { success: boolean; version: number };
      expect(chkDot.success).toBe(true);
      expect(chkDot.version).toBe(2);

      // Conditional update on dotted table & column
      const condDot = (await tools.get("sqlite_conditional_update")?.({
        name: "dot.ver_tbl",
        filter: { "pk.id": 1 },
        expectedVersion: 2,
        data: { "val.col": "cond_updated" },
      })) as { success: boolean; currentVersion: number };
      expect(condDot.success).toBe(true);
      expect(condDot.currentVersion).toBe(3);

      const disDot = (await tools.get("sqlite_disable_versioning")?.({
        name: "dot.ver_tbl",
      })) as { success: boolean };
      expect(disDot.success).toBe(true);

      // 2. Leading-dot table
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_ver" (id INTEGER PRIMARY KEY, name TEXT, _version INTEGER)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_ver" (id, name, _version) VALUES (1, \'null_ver\', NULL)',
      );

      // Enabling versioning on table with pre-existing NULL _version should backfill to 1
      const enLead = (await tools.get("sqlite_enable_versioning")?.({
        table: ".lead_ver",
      })) as { success: boolean };
      expect(enLead.success).toBe(true);

      const chkLead = (await tools.get("sqlite_check_version")?.({
        table: ".lead_ver",
        rowId: 1,
      })) as { success: boolean; version: number };
      expect(chkLead.success).toBe(true);
      expect(chkLead.version).toBe(1);

      // 3. Temp table versioning + writeQuery OCC enforcement
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE tmp_ver (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery("INSERT INTO tmp_ver VALUES (1, 'a')");
      const enTmp = (await tools.get("sqlite_enable_versioning")?.({
        table: "tmp_ver",
      })) as { success: boolean };
      expect(enTmp.success).toBe(true);

      const badTmpWrite = (await tools.get("sqlite_write_query")?.({
        query: "UPDATE tmp_ver SET val = 'b' WHERE id = 1",
      })) as { success: boolean; code?: string };
      expect(badTmpWrite.success).toBe(false);
      expect(badTmpWrite.code).toBe("CONFLICT_ERROR");

      // 4. Reject whitespace-only table name
      const badWhitespace = (await tools.get("sqlite_enable_versioning")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(badWhitespace.success).toBe(false);
      expect(badWhitespace.code).toBe("VALIDATION_ERROR");
    });

    it("should isolate triggers across schemas, prevent dotted-vs-underscored collisions, restore trigger on failed DROP COLUMN, and reject system tables", async () => {
      // 1. System tables must be rejected with CONFIG_ERROR even with ifExists: true
      const sysParamsByTool: Record<string, Record<string, unknown>> = {
        sqlite_enable_versioning: { table: "sqlite_master" },
        sqlite_disable_versioning: { table: "sqlite_master", ifExists: true },
        sqlite_check_version: { table: "sqlite_master", rowId: 1 },
      };
      for (const [sysTool, sysArgs] of Object.entries(sysParamsByTool)) {
        const res = (await tools.get(sysTool)?.(sysArgs)) as {
          success: boolean;
          code?: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("CONFIG_ERROR");
      }

      // 2. Cross-schema trigger isolation: temp.shadow_t without versioning must not drop main.shadow_t trigger
      await adapter.executeWriteQuery(
        "CREATE TABLE main.shadow_t (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "main.shadow_t" });
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_t (id INTEGER PRIMARY KEY, val TEXT)",
      );

      const disTemp = (await tools.get("sqlite_disable_versioning")?.({
        table: "shadow_t",
        ifExists: true,
      })) as { success: boolean };
      expect(disTemp.success).toBe(true);

      const mainTrig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='shadow_t'",
      );
      expect(mainTrig.rows?.length).toBe(1);
      await adapter.executeWriteQuery("DROP TABLE temp.shadow_t");

      // 3. Dotted vs underscored table trigger collision
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot_coll" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.coll" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "dot_coll" });

      // Disabling unversioned "dot.coll" with ifExists: true must NOT drop "dot_coll"'s trigger
      const disDotColl = (await tools.get("sqlite_disable_versioning")?.({
        table: "dot.coll",
        ifExists: true,
      })) as { success: boolean };
      expect(disDotColl.success).toBe(true);

      const dotCollTrig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='dot_coll'",
      );
      expect(dotCollTrig.rows?.length).toBe(1);

      // Enabling versioning on "dot.coll" while "dot_coll" is versioned must create a distinct trigger for "dot.coll"
      const enDotColl = (await tools.get("sqlite_enable_versioning")?.({
        table: "dot.coll",
      })) as { success: boolean };
      expect(enDotColl.success).toBe(true);

      const dotLiteralTrig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='dot.coll'",
      );
      expect(dotLiteralTrig.rows?.length).toBe(1);

      // Reverse order: enabling versioning on "dot.rev" first and "dot_rev" second must create triggers for both
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.rev" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot_rev" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "dot.rev" });
      await tools.get("sqlite_enable_versioning")?.({ table: "dot_rev" });
      const revTrigs = await adapter.executeReadQuery(
        "SELECT name, tbl_name FROM sqlite_master WHERE type='trigger' AND tbl_name IN ('dot.rev', 'dot_rev')",
      );
      expect(revTrigs.rows?.length).toBe(2);

      // 4. Restore trigger if ALTER TABLE DROP COLUMN _version fails (e.g. index on _version)
      await adapter.executeWriteQuery(
        "CREATE TABLE idx_guarded (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "idx_guarded" });
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_guarded_ver ON idx_guarded(_version)",
      );

      const failDis = (await tools.get("sqlite_disable_versioning")?.({
        table: "idx_guarded",
      })) as { success: boolean; code?: string };
      expect(failDis.success).toBe(false);
      expect(failDis.code).toBe("DROP_COLUMN_FAILED");

      // Trigger on idx_guarded must have been restored
      const restoredTrig = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='idx_guarded'",
      );
      expect(restoredTrig.rows?.length).toBe(1);

      // 5. Restore trigger in attached database and shadowed main/temp schema when DROP COLUMN fails
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_ver",
      });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_ver.att_guarded (id INTEGER PRIMARY KEY, val TEXT)",
        );
        await tools.get("sqlite_enable_versioning")?.({
          table: "aux_ver.att_guarded",
        });
        await adapter.executeWriteQuery(
          "CREATE INDEX aux_ver.idx_att_ver ON att_guarded(_version)",
        );
        const failAttDis = (await tools.get("sqlite_disable_versioning")?.({
          table: "aux_ver.att_guarded",
        })) as { success: boolean; code?: string };
        expect(failAttDis.success).toBe(false);
        expect(failAttDis.code).toBe("DROP_COLUMN_FAILED");

        const restoredAttTrig = await adapter.executeReadQuery(
          "SELECT name FROM aux_ver.sqlite_schema WHERE type='trigger' AND tbl_name='att_guarded'",
        );
        expect(restoredAttTrig.rows?.length).toBe(1);
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_ver" });
      }

      // Shadowed main table (when temp table of same name exists without _version)
      await adapter.executeWriteQuery(
        "CREATE TABLE main.shadow_guarded (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_guarded (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({
        table: "main.shadow_guarded",
      });
      await adapter.executeWriteQuery(
        "CREATE INDEX main.idx_shadow_ver ON shadow_guarded(_version)",
      );
      const failShadowDis = (await tools.get("sqlite_disable_versioning")?.({
        table: "main.shadow_guarded",
      })) as { success: boolean; code?: string };
      expect(failShadowDis.success).toBe(false);
      expect(failShadowDis.code).toBe("DROP_COLUMN_FAILED");

      const mainShadowTrig = await adapter.executeReadQuery(
        "SELECT name FROM main.sqlite_schema WHERE type='trigger' AND tbl_name='shadow_guarded'",
      );
      const tempShadowTrig = await adapter.executeReadQuery(
        "SELECT name FROM temp.sqlite_schema WHERE type='trigger' AND tbl_name='shadow_guarded'",
      );
      expect(mainShadowTrig.rows?.length).toBe(1);
      expect(tempShadowTrig.rows?.length).toBe(0);
    });

    it("should handle checkVersion with whereClause, NULL conditions, float/non-int _version rejection, and Code Mode positional args", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cv_edge (id INTEGER PRIMARY KEY, tag TEXT, _version NUMERIC DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO cv_edge (id, tag, _version) VALUES (1, NULL, 1), (2, 'float_row', 1.5)",
      );

      // 1. operator "=" with null value in conditions should match NULL row
      const nullCondRes = (await tools.get("sqlite_check_version")?.({
        table: "cv_edge",
        conditions: [{ column: "tag", operator: "=", value: null }],
      })) as { success: boolean; version?: number };
      expect(nullCondRes.success).toBe(true);
      expect(nullCondRes.version).toBe(1);

      // 2. whereClause / where support
      const whereRes = (await tools.get("sqlite_check_version")?.({
        table: "cv_edge",
        where: "id = 1",
      })) as { success: boolean; version?: number };
      expect(whereRes.success).toBe(true);
      expect(whereRes.version).toBe(1);

      // 3. Reject float _version value as corrupted
      const floatRes = (await tools.get("sqlite_check_version")?.({
        table: "cv_edge",
        rowId: 2,
      })) as { success: boolean; code?: string };
      expect(floatRes.success).toBe(false);
      expect(floatRes.code).toBe("CONFIG_ERROR");

      // 4. Reject empty or whitespace-only idColumn with VALIDATION_ERROR
      const emptyIdCol = (await tools.get("sqlite_check_version")?.({
        table: "cv_edge",
        rowId: 1,
        idColumn: "",
      })) as { success: boolean; code?: string };
      expect(emptyIdCol.success).toBe(false);
      expect(emptyIdCol.code).toBe("VALIDATION_ERROR");

      const wsIdCol = (await tools.get("sqlite_check_version")?.({
        table: "cv_edge",
        rowId: 1,
        idColumn: "   ",
      })) as { success: boolean; code?: string };
      expect(wsIdCol.success).toBe(false);
      expect(wsIdCol.code).toBe("VALIDATION_ERROR");

      // 5. Code Mode positional disambiguation for checkVersion
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);
      const posArr = (await api.core["checkVersion"]?.("cv_edge", [
        { column: "id", operator: "=", value: 1 },
      ])) as { success: boolean; version?: number };
      expect(posArr.success).toBe(true);
      expect(posArr.version).toBe(1);

      const posMap = (await api.core["checkVersion"]?.("cv_edge", {
        tag: null,
      })) as { success: boolean; version?: number };
      expect(posMap.success).toBe(true);
      expect(posMap.version).toBe(1);

      const posSqlStr = (await api.core["checkVersion"]?.(
        "cv_edge",
        "id = 1",
      )) as { success: boolean; version?: number };
      expect(posSqlStr.success).toBe(true);
      expect(posSqlStr.version).toBe(1);

      const posJsonStr = (await api.core["checkVersion"]?.(
        "cv_edge",
        '{"id": 1}',
      )) as { success: boolean; version?: number };
      expect(posJsonStr.success).toBe(true);
      expect(posJsonStr.version).toBe(1);
    });

    it("should harden conditionalUpdate against partial NULL/corrupt _version updates, _version key bypasses, DataView conditions, whereClause/rowId, and Code Mode positional args", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE cu_edge (id INTEGER PRIMARY KEY, grp TEXT, name TEXT, raw BLOB, gen_col TEXT GENERATED ALWAYS AS (name || '_gen') VIRTUAL, _version INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO cu_edge (id, grp, name, raw, _version) VALUES (1, 'g1', 'Alice', X'01020304', 1), (2, 'g1', 'Bob', NULL, NULL), (3, 'g2', 'StrVer', NULL, 'not_an_int'), (4, 'g3', 'FloatVer', NULL, 1.5)",
      );

      // 1. Multi-row condition where one row has NULL _version must NOT partially update and must return CONFIG_ERROR
      const partialNullRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        conditions: [{ column: "grp", operator: "=", value: "g1" }],
        expectedVersion: 1,
        data: { name: "PartialShouldNotHappen" },
      })) as { success: boolean; code?: string };
      expect(partialNullRes.success).toBe(false);
      expect(partialNullRes.code).toBe("CONFIG_ERROR");

      const row1Check = await adapter.executeReadQuery(
        "SELECT name, _version FROM cu_edge WHERE id = 1",
      );
      expect(row1Check.rows?.[0]?.["name"]).toBe("Alice");
      expect(row1Check.rows?.[0]?.["_version"]).toBe(1);

      // 2. Corrupted string or float _version must return CONFIG_ERROR instead of CONFLICT_ERROR (version NaN / 1.5)
      const strVerRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        rowId: 3,
        expectedVersion: 1,
        data: { name: "Updated" },
      })) as { success: boolean; code?: string };
      expect(strVerRes.success).toBe(false);
      expect(strVerRes.code).toBe("CONFIG_ERROR");

      const floatVerRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        rowId: 4,
        expectedVersion: 1,
        data: { name: "Updated" },
      })) as { success: boolean; code?: string };
      expect(floatVerRes.success).toBe(false);
      expect(floatVerRes.code).toBe("CONFIG_ERROR");

      // 3. Reject quoted, bracketed, or table-qualified _version in data
      for (const badData of [
        { '"_version"': 99, name: "X" },
        { "[_version]": 99, name: "X" },
        { "cu_edge._version": 99, name: "X" },
      ]) {
        const bypassRes = (await tools.get("sqlite_conditional_update")?.({
          table: "cu_edge",
          rowId: 1,
          expectedVersion: 1,
          data: badData,
        })) as { success: boolean; code?: string };
        expect(bypassRes.success).toBe(false);
        expect(bypassRes.code).toBe("VALIDATION_ERROR");
      }

      // 4. Support DataView in conditions, whereClause/where, and rowId
      const dv = new DataView(new Uint8Array([1, 2, 3, 4]).buffer);
      const dvRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        conditions: [{ column: "raw", operator: "=", value: dv }],
        expectedVersion: 1,
        data: { name: "Alice_v2" },
      })) as { success: boolean; currentVersion?: number };
      expect(dvRes.success).toBe(true);
      expect(dvRes.currentVersion).toBe(2);

      const whereRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        where: "id = 1",
        expectedVersion: 2,
        data: { name: "Alice_v3" },
      })) as { success: boolean; currentVersion?: number };
      expect(whereRes.success).toBe(true);
      expect(whereRes.currentVersion).toBe(3);

      const rowIdRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        rowId: 1,
        expectedVersion: 3,
        data: { name: "Alice_v4" },
      })) as { success: boolean; currentVersion?: number };
      expect(rowIdRes.success).toBe(true);
      expect(rowIdRes.currentVersion).toBe(4);

      // 5. Generated column update should return GENERATED_COLUMN_MODIFICATION
      const genColRes = (await tools.get("sqlite_conditional_update")?.({
        table: "cu_edge",
        rowId: 1,
        expectedVersion: 4,
        data: { gen_col: "illegal" },
      })) as { success: boolean; code?: string };
      expect(genColRes.success).toBe(false);
      expect(genColRes.code).toBe("GENERATED_COLUMN_MODIFICATION");

      // 6. Code Mode positional disambiguation for conditionalUpdate
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);

      // (table, conditionsObject, expectedVersion, data)
      const posObjCond = (await api.core["conditionalUpdate"]?.(
        "cu_edge",
        { id: 1 },
        4,
        { name: "Alice_v5" },
      )) as { success: boolean; currentVersion?: number };
      expect(posObjCond.success).toBe(true);
      expect(posObjCond.currentVersion).toBe(5);

      // (table, data, conditionsMapWithNameKey, expectedVersion)
      const posNameCond = (await api.core["conditionalUpdate"]?.(
        "cu_edge",
        { grp: "g1_updated" },
        { name: "Alice_v5" },
        "5",
      )) as { success: boolean; currentVersion?: number };
      expect(posNameCond.success).toBe(true);
      expect(posNameCond.currentVersion).toBe(6);

      // (table, optionsObject)
      const posOpts = (await api.core["conditionalUpdate"]?.("cu_edge", {
        rowId: 1,
        expectedVersion: 6,
        data: { name: "Alice_v7" },
      })) as { success: boolean; currentVersion?: number };
      expect(posOpts.success).toBe(true);
      expect(posOpts.currentVersion).toBe(7);
    });

    it("should handle keyless shadowed rowid, generated/PK _version columns, case-insensitive _VERSION drop, and positional disambiguation", async () => {
      // 1. Keyless table with shadowed rowid column
      await adapter.executeWriteQuery(
        "CREATE TABLE keyless_shadow (rowid TEXT, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO keyless_shadow (rowid, val) VALUES ('not_a_number', 'v1')",
      );
      const enKeyless = (await tools.get("sqlite_enable_versioning")?.({
        table: "keyless_shadow",
      })) as { success: boolean };
      expect(enKeyless.success).toBe(true);

      // checkVersion with rowId: 1 (and no idColumn) should resolve unshadowed _rowid_
      const chkKeyless = (await tools.get("sqlite_check_version")?.({
        table: "keyless_shadow",
        rowId: 1,
      })) as { success: boolean; version?: number };
      expect(chkKeyless.success).toBe(true);
      expect(chkKeyless.version).toBe(1);

      // conditionalUpdate with rowId: 1 (and no idColumn) should resolve unshadowed _rowid_
      const cuKeyless = (await tools.get("sqlite_conditional_update")?.({
        table: "keyless_shadow",
        rowId: 1,
        expectedVersion: 1,
        data: { val: "v2" },
      })) as { success: boolean; currentVersion?: number };
      expect(cuKeyless.success).toBe(true);
      expect(cuKeyless.currentVersion).toBe(2);

      // 2. Keyless table with all rowid aliases shadowed
      await adapter.executeWriteQuery(
        "CREATE TABLE keyless_all_shadow (rowid TEXT, _rowid_ TEXT, oid TEXT, _version INTEGER DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO keyless_all_shadow VALUES ('a', 'b', 'c', 1)",
      );
      const chkAllShadow = (await tools.get("sqlite_check_version")?.({
        table: "keyless_all_shadow",
        rowId: 1,
      })) as { success: boolean; code?: string };
      expect(chkAllShadow.success).toBe(false);
      expect(chkAllShadow.code).toBe("CONFIG_ERROR");

      const cuAllShadow = (await tools.get("sqlite_conditional_update")?.({
        table: "keyless_all_shadow",
        rowId: 1,
        expectedVersion: 1,
        data: { rowid: "a2" },
      })) as { success: boolean; code?: string };
      expect(cuAllShadow.success).toBe(false);
      expect(cuAllShadow.code).toBe("CONFIG_ERROR");

      // 3. Generated _version column rejected with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE gen_ver_tbl (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER GENERATED ALWAYS AS (1) VIRTUAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO gen_ver_tbl (id, val) VALUES (1, 'a')",
      );
      for (const { toolName, args } of [
        {
          toolName: "sqlite_disable_versioning",
          args: { table: "gen_ver_tbl", ifExists: true },
        },
        {
          toolName: "sqlite_check_version",
          args: { table: "gen_ver_tbl", rowId: 1 },
        },
        {
          toolName: "sqlite_conditional_update",
          args: {
            table: "gen_ver_tbl",
            rowId: 1,
            expectedVersion: 1,
            data: { val: "b" },
          },
        },
      ] as const) {
        const genRes = (await tools.get(toolName)?.(args)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(genRes.success).toBe(false);
        expect(genRes.code).toBe("CONFIG_ERROR");
        expect(genRes.error).toContain("generated");
      }

      // 4. Primary-key _version column rejected with CONFIG_ERROR
      await adapter.executeWriteQuery(
        "CREATE TABLE pk_ver_tbl (_version INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery("INSERT INTO pk_ver_tbl VALUES (1, 'a')");
      for (const { toolName, args } of [
        {
          toolName: "sqlite_disable_versioning",
          args: { table: "pk_ver_tbl", ifExists: true },
        },
        {
          toolName: "sqlite_check_version",
          args: { table: "pk_ver_tbl", rowId: 1 },
        },
        {
          toolName: "sqlite_conditional_update",
          args: {
            table: "pk_ver_tbl",
            rowId: 1,
            expectedVersion: 1,
            data: { val: "b" },
          },
        },
      ] as const) {
        const pkRes = (await tools.get(toolName)?.(args)) as {
          success: boolean;
          code?: string;
          error?: string;
        };
        expect(pkRes.success).toBe(false);
        expect(pkRes.code).toBe("CONFIG_ERROR");
        expect(pkRes.error?.toLowerCase()).toContain("primary key");
      }

      // 5. Case-exact drop of uppercase _VERSION column + ignoreMissing / "1" coercion (Code Mode only)
      await adapter.executeWriteQuery(
        'CREATE TABLE upper_ver_tbl (id INTEGER PRIMARY KEY, val TEXT, "_VERSION" INTEGER DEFAULT 1)',
      );
      const disUpper = (await tools.get("sqlite_disable_versioning")?.({
        table: "upper_ver_tbl",
      })) as { success: boolean };
      expect(disUpper.success).toBe(true);

      const disDirectCoercionErr = (await tools.get("sqlite_disable_versioning")?.({
        table: "upper_ver_tbl",
        ignoreMissing: "1",
      })) as { success: boolean; code?: string };
      expect(disDirectCoercionErr.success).toBe(false);
      expect(disDirectCoercionErr.code).toBe("VALIDATION_ERROR");

      const disIgnoreMissing = (await cmTools.get("sqlite_disable_versioning")?.({
        table: "upper_ver_tbl",
        ignoreMissing: "1",
      })) as { success: boolean };
      expect(disIgnoreMissing.success).toBe(true);

      // 6. Code Mode positional disambiguation: disableVersioning(true, table) and checkVersion(table, idColumn, rowId)
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);

      const posDis = (await api.core["disableVersioning"]?.(
        true,
        "upper_ver_tbl",
      )) as { success: boolean };
      expect(posDis.success).toBe(true);

      await adapter.executeWriteQuery(
        "CREATE TABLE custom_pk_cv (custom_id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 4)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO custom_pk_cv (custom_id, val, _version) VALUES (42, 'x', 4)",
      );
      const posCheck3 = (await api.core["checkVersion"]?.(
        "custom_pk_cv",
        "custom_id",
        42,
      )) as { success: boolean; version?: number };
      expect(posCheck3.success).toBe(true);
      expect(posCheck3.version).toBe(4);

      // 7. conditionalUpdate positional rowId + expectedVersion permutations and duplicate column rejection
      const posCuRow1 = (await api.core["conditionalUpdate"]?.(
        "custom_pk_cv",
        42,
        { val: "x2" },
        4,
      )) as { success: boolean; currentVersion?: number };
      expect(posCuRow1.success).toBe(true);
      expect(posCuRow1.currentVersion).toBe(5);

      const posCuRow2 = (await api.core["conditionalUpdate"]?.(
        "custom_pk_cv",
        42,
        5,
        { val: "x3" },
      )) as { success: boolean; currentVersion?: number };
      expect(posCuRow2.success).toBe(true);
      expect(posCuRow2.currentVersion).toBe(6);

      const posCuRow3 = (await api.core["conditionalUpdate"]?.(
        "custom_pk_cv",
        { val: "x4" },
        42,
        6,
      )) as { success: boolean; currentVersion?: number };
      expect(posCuRow3.success).toBe(true);
      expect(posCuRow3.currentVersion).toBe(7);

      const dupColRes = (await tools.get("sqlite_conditional_update")?.({
        table: "custom_pk_cv",
        rowId: 42,
        expectedVersion: 7,
        data: { val: "a", '"val"': "b" },
      })) as { success: boolean; code?: string; error?: string };
      expect(dupColRes.success).toBe(false);
      expect(dupColRes.code).toBe("VALIDATION_ERROR");
      expect(dupColRes.error).toContain("Duplicate column");

      // 8. Undefined values in data: all-undefined rejected, partial-undefined stripped without NULL overwrite, qualified _version: undefined rejected
      const allUndefRes = (await tools.get("sqlite_conditional_update")?.({
        table: "custom_pk_cv",
        rowId: 42,
        expectedVersion: 7,
        data: { val: undefined },
      })) as { success: boolean; code?: string; error?: string };
      expect(allUndefRes.success).toBe(false);
      expect(allUndefRes.code).toBe("VALIDATION_ERROR");

      const qualUndefVerRes = (await tools.get("sqlite_conditional_update")?.({
        table: "custom_pk_cv",
        rowId: 42,
        expectedVersion: 7,
        data: { "custom_pk_cv._version": undefined, val: "x5" },
      })) as { success: boolean; code?: string };
      expect(qualUndefVerRes.success).toBe(false);
      expect(qualUndefVerRes.code).toBe("VALIDATION_ERROR");

      await adapter.executeWriteQuery(
        "CREATE TABLE str_pk_cu (code TEXT PRIMARY KEY, name TEXT, score INTEGER, _version INTEGER DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO str_pk_cu (code, name, score, _version) VALUES ('B2', 'Bob', 20, 1)",
      );

      const partialUndefRes = (await tools.get("sqlite_conditional_update")?.({
        table: "str_pk_cu",
        rowId: "B2",
        expectedVersion: 1,
        data: { name: "Bob V2", score: undefined },
      })) as {
        success: boolean;
        currentVersion?: number;
        rows?: Record<string, unknown>[];
      };
      expect(partialUndefRes.success).toBe(true);
      expect(partialUndefRes.currentVersion).toBe(2);
      expect(partialUndefRes.rows?.[0]?.["name"]).toBe("Bob V2");
      expect(partialUndefRes.rows?.[0]?.["score"]).toBe(20);

      // 9. Code Mode string rowId and 5-arg idColumn positional permutations
      const posStrRow1 = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        { name: "Bob V3" },
        "B2",
        2,
        "code",
      )) as { success: boolean; currentVersion?: number };
      expect(posStrRow1.success).toBe(true);
      expect(posStrRow1.currentVersion).toBe(3);

      const posStrRow2 = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        "B2",
        { name: "Bob V4" },
        3,
        "code",
      )) as { success: boolean; currentVersion?: number };
      expect(posStrRow2.success).toBe(true);
      expect(posStrRow2.currentVersion).toBe(4);

      const posStrRow3 = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        "B2",
        4,
        { name: "Bob V5" },
        "code",
      )) as { success: boolean; currentVersion?: number };
      expect(posStrRow3.success).toBe(true);
      expect(posStrRow3.currentVersion).toBe(5);

      const posStrRow4 = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        { name: "Bob V6" },
        5,
        "B2",
        "code",
      )) as { success: boolean; currentVersion?: number };
      expect(posStrRow4.success).toBe(true);
      expect(posStrRow4.currentVersion).toBe(6);

      const posStrRow3ArgOpts = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        "B2",
        { data: { name: "Bob V7" }, expectedVersion: 6, idColumn: "code" },
      )) as { success: boolean; currentVersion?: number };
      expect(posStrRow3ArgOpts.success).toBe(true);
      expect(posStrRow3ArgOpts.currentVersion).toBe(7);

      // (table, data, expectedVersion, idLookupRecord)
      const posDataVerIdObj = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        { name: "Bob V8" },
        7,
        { code: "B2" },
      )) as { success: boolean; currentVersion?: number };
      expect(posDataVerIdObj.success).toBe(true);
      expect(posDataVerIdObj.currentVersion).toBe(8);

      // (table, data, expectedVersion, trailingTargetOptions)
      const posDataVerTargetOpts = (await api.core["conditionalUpdate"]?.(
        "str_pk_cu",
        { name: "Bob V9" },
        8,
        { rowId: "B2", idColumn: "code" },
      )) as { success: boolean; currentVersion?: number };
      expect(posDataVerTargetOpts.success).toBe(true);
      expect(posDataVerTargetOpts.currentVersion).toBe(9);

      // (table, rowId, data, trailingVersionOptions)
      const posRowIdDataVerOpts = (await api.core["conditionalUpdate"]?.(
        "custom_pk_cv",
        42,
        { val: "x6" },
        { expectedVersion: 7 },
      )) as { success: boolean; currentVersion?: number };
      expect(posRowIdDataVerOpts.success).toBe(true);
      expect(posRowIdDataVerOpts.currentVersion).toBe(8);

      // (table, data, rowId, trailingVersionOptions)
      const posDataRowIdVerOpts = (await api.core["conditionalUpdate"]?.(
        "custom_pk_cv",
        { val: "x7" },
        42,
        { expectedVersion: 8 },
      )) as { success: boolean; currentVersion?: number };
      expect(posDataRowIdVerOpts.success).toBe(true);
      expect(posDataRowIdVerOpts.currentVersion).toBe(9);
    });

    it("should handle literal table-prefixed columns, 3-part column schema validation, multi-trigger disableVersioning, unsafe integer _version, BigInt rowId, and explicit schema/JSON whereClause", async () => {
      // 1. Literal table-prefixed PK and columns ("lit_tbl.id", "lit_tbl.rowid", "lit_tbl.val")
      await adapter.executeWriteQuery(
        'CREATE TABLE lit_tbl ("lit_tbl.id" INTEGER PRIMARY KEY, "lit_tbl.rowid" TEXT, "lit_tbl.val" TEXT, _version INTEGER DEFAULT 1)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO lit_tbl VALUES (10, 'r_ten', 'v1', 1)",
      );

      // Default PK lookup with literal "lit_tbl.id" PK
      const chkDefaultPk = (await tools.get("sqlite_check_version")?.({
        table: "lit_tbl",
        rowId: 10,
      })) as { success: boolean; version?: number };
      expect(chkDefaultPk.success).toBe(true);
      expect(chkDefaultPk.version).toBe(1);

      // Explicit idColumn with literal "lit_tbl.rowid"
      const chkLitRowid = (await tools.get("sqlite_check_version")?.({
        table: "lit_tbl",
        rowId: "r_ten",
        idColumn: "lit_tbl.rowid",
      })) as { success: boolean; version?: number };
      expect(chkLitRowid.success).toBe(true);
      expect(chkLitRowid.version).toBe(1);

      // Conditions with literal "lit_tbl.id" and "lit_tbl.rowid"
      const chkLitCond = (await tools.get("sqlite_check_version")?.({
        table: "lit_tbl",
        conditions: [
          { column: "lit_tbl.id", operator: "=", value: 10 },
          { column: "lit_tbl.rowid", operator: "=", value: "r_ten" },
        ],
      })) as { success: boolean; version?: number };
      expect(chkLitCond.success).toBe(true);
      expect(chkLitCond.version).toBe(1);

      // conditionalUpdate with literal table-prefixed PK, idColumn, conditions, and data column
      const cuLitDefaultPk = (await tools.get("sqlite_conditional_update")?.({
        table: "lit_tbl",
        rowId: 10,
        expectedVersion: 1,
        data: { "lit_tbl.val": "v2" },
      })) as { success: boolean; currentVersion?: number };
      expect(cuLitDefaultPk.success).toBe(true);
      expect(cuLitDefaultPk.currentVersion).toBe(2);

      // 2. 3-part column schema validation: bogus schema must fail with COLUMN_NOT_FOUND
      const bad3PartIdCol = (await tools.get("sqlite_check_version")?.({
        table: "lit_tbl",
        rowId: 10,
        idColumn: "bogus_schema.lit_tbl.id",
      })) as { success: boolean; code?: string };
      expect(bad3PartIdCol.success).toBe(false);
      expect(bad3PartIdCol.code).toBe("COLUMN_NOT_FOUND");

      const bad3PartCond = (await tools.get("sqlite_check_version")?.({
        table: "lit_tbl",
        conditions: [
          { column: "bogus_schema.lit_tbl.id", operator: "=", value: 10 },
        ],
      })) as { success: boolean; code?: string };
      expect(bad3PartCond.success).toBe(false);
      expect(bad3PartCond.code).toBe("COLUMN_NOT_FOUND");

      const bad3PartData = (await tools.get("sqlite_conditional_update")?.({
        table: "lit_tbl",
        rowId: 10,
        expectedVersion: 2,
        data: { "bogus_schema.lit_tbl.val": "v3" },
      })) as { success: boolean; code?: string };
      expect(bad3PartData.success).toBe(false);
      expect(bad3PartData.code).toBe("COLUMN_NOT_FOUND");

      // 3. Multiple _mcp_version_* triggers on a table dropped cleanly by disableVersioning (and restored on failure)
      await adapter.executeWriteQuery(
        "CREATE TABLE multi_trig_tbl (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({
        table: "multi_trig_tbl",
      });
      await adapter.executeWriteQuery(`
        CREATE TRIGGER _mcp_version_multi_trig_tbl_legacy
        AFTER UPDATE ON multi_trig_tbl
        FOR EACH ROW
        WHEN NEW._version = OLD._version
        BEGIN
          UPDATE multi_trig_tbl SET _version = OLD._version + 1 WHERE id = NEW.id;
        END;
      `);
      // First test restoration of both triggers when DROP COLUMN fails due to index
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_multi_trig_ver ON multi_trig_tbl(_version)",
      );
      const failMultiDis = (await tools.get("sqlite_disable_versioning")?.({
        table: "multi_trig_tbl",
      })) as { success: boolean; code?: string };
      expect(failMultiDis.success).toBe(false);
      expect(failMultiDis.code).toBe("DROP_COLUMN_FAILED");

      const restoredMultiTrigs = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='multi_trig_tbl'",
      );
      expect(restoredMultiTrigs.rows?.length).toBe(2);

      // Now drop the index and verify disableVersioning drops both triggers and _version column
      await adapter.executeWriteQuery("DROP INDEX idx_multi_trig_ver");
      const okMultiDis = (await tools.get("sqlite_disable_versioning")?.({
        table: "multi_trig_tbl",
      })) as { success: boolean };
      expect(okMultiDis.success).toBe(true);

      const remainingMultiTrigs = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='multi_trig_tbl'",
      );
      expect(remainingMultiTrigs.rows?.length).toBe(0);

      // 4. Unsafe integer _version (>= 2^53) rejected with CONFIG_ERROR and BigInt rowId supported
      await adapter.executeWriteQuery(
        "CREATE TABLE bigint_ver_tbl (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bigint_ver_tbl (id, val, _version) VALUES (9007199254740993, 'big_id', 1), (2, 'unsafe_ver', 9007199254740993)",
      );

      // BigInt rowId rejected in Direct MCP checkVersion (use string) and supported in Code Mode
      const chkDirectBigIntErr = (await tools.get("sqlite_check_version")?.({
        table: "bigint_ver_tbl",
        rowId: 9007199254740993n,
      })) as { success: boolean; code?: string };
      expect(chkDirectBigIntErr.success).toBe(false);
      expect(chkDirectBigIntErr.code).toBe("VALIDATION_ERROR");

      const chkDirectStrId = (await tools.get("sqlite_check_version")?.({
        table: "bigint_ver_tbl",
        rowId: "9007199254740993",
      })) as { success: boolean; version?: number };
      expect(chkDirectStrId.success).toBe(true);
      expect(chkDirectStrId.version).toBe(1);

      const chkBigInt = (await cmTools.get("sqlite_check_version")?.({
        table: "bigint_ver_tbl",
        rowId: 9007199254740993n,
      })) as { success: boolean; version?: number };
      expect(chkBigInt.success).toBe(true);
      expect(chkBigInt.version).toBe(1);

      const cuDirectBigIntErr = (await tools.get("sqlite_conditional_update")?.({
        table: "bigint_ver_tbl",
        rowId: 9007199254740993n,
        expectedVersion: 1,
        data: { val: "big_id_v2" },
      })) as { success: boolean; code?: string };
      expect(cuDirectBigIntErr.success).toBe(false);
      expect(cuDirectBigIntErr.code).toBe("VALIDATION_ERROR");

      const cuDirectStrId = (await tools.get("sqlite_conditional_update")?.({
        table: "bigint_ver_tbl",
        rowId: "9007199254740993",
        expectedVersion: 1,
        data: { val: "big_id_v2" },
      })) as { success: boolean; currentVersion?: number };
      expect(cuDirectStrId.success).toBe(true);
      expect(cuDirectStrId.currentVersion).toBe(2);

      const cuBigInt = (await cmTools.get("sqlite_conditional_update")?.({
        table: "bigint_ver_tbl",
        rowId: 9007199254740993n,
        expectedVersion: 2,
        data: { val: "big_id_v3" },
      })) as { success: boolean; currentVersion?: number };
      expect(cuBigInt.success).toBe(true);
      expect(cuBigInt.currentVersion).toBe(3);

      // Unsafe integer _version on row 2 must return CONFIG_ERROR in checkVersion, conditionalUpdate, enableVersioning, and upsert
      const chkUnsafeVer = (await tools.get("sqlite_check_version")?.({
        table: "bigint_ver_tbl",
        rowId: 2,
      })) as { success: boolean; code?: string };
      expect(chkUnsafeVer.success).toBe(false);
      expect(chkUnsafeVer.code).toBe("CONFIG_ERROR");

      const cuUnsafeVer = (await tools.get("sqlite_conditional_update")?.({
        table: "bigint_ver_tbl",
        rowId: 2,
        expectedVersion: 1,
        data: { val: "should_fail" },
      })) as { success: boolean; code?: string };
      expect(cuUnsafeVer.success).toBe(false);
      expect(cuUnsafeVer.code).toBe("CONFIG_ERROR");

      const enUnsafeVer = (await tools.get("sqlite_enable_versioning")?.({
        table: "bigint_ver_tbl",
      })) as { success: boolean; code?: string };
      expect(enUnsafeVer.success).toBe(false);
      expect(enUnsafeVer.code).toBe("CONFIG_ERROR");

      const upsertUnsafeVer = (await tools.get("sqlite_upsert")?.({
        table: "bigint_ver_tbl",
        conflictColumns: ["id"],
        expectedVersion: 1,
        data: { id: 2, val: "should_fail" },
      })) as { success: boolean; code?: string };
      expect(upsertUnsafeVer.success).toBe(false);
      expect(upsertUnsafeVer.code).toBe("CONFIG_ERROR");

      // 5. Explicit schema parameter when shadowed by temp + JSON-encoded whereClause + Code Mode paired options
      await adapter.executeWriteQuery(
        "CREATE TABLE main.schema_param_tbl (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 7)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO main.schema_param_tbl VALUES (1, 'main_row', 7)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE schema_param_tbl (id INTEGER PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 99)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.schema_param_tbl VALUES (1, 'temp_row', 99)",
      );

      const chkDirectExplicitMain = (await tools.get("sqlite_check_version")?.({
        schema: "main",
        table: "schema_param_tbl",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      })) as { success: boolean; version?: number };
      expect(chkDirectExplicitMain.success).toBe(true);
      expect(chkDirectExplicitMain.version).toBe(7);

      const chkDirectJsonWhereErr = (await tools.get("sqlite_check_version")?.({
        schema: "main",
        table: "schema_param_tbl",
        whereClause: '{"id": 1}',
      })) as { success: boolean };
      expect(chkDirectJsonWhereErr.success).toBe(false);

      const chkExplicitMain = (await cmTools.get("sqlite_check_version")?.({
        schema: "main",
        table: "schema_param_tbl",
        whereClause: '{"id": 1}',
      })) as { success: boolean; version?: number };
      expect(chkExplicitMain.success).toBe(true);
      expect(chkExplicitMain.version).toBe(7);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      } as never);

      const cmPairedOpts = (await api.core["checkVersion"]?.(
        "main.schema_param_tbl",
        { rowId: 1, column: "id" },
      )) as { success: boolean; version?: number };
      expect(cmPairedOpts.success).toBe(true);
      expect(cmPairedOpts.version).toBe(7);

      const cmBigIntPos = (await api.core["checkVersion"]?.(
        "bigint_ver_tbl",
        9007199254740993n,
      )) as { success: boolean; version?: number };
      expect(cmBigIntPos.success).toBe(true);
      expect(cmBigIntPos.version).toBe(3);

      // Leading schema positional argument and operator-like string rowId in checkVersion
      const cmLeadingSchema = (await api.core["checkVersion"]?.(
        "main",
        "schema_param_tbl",
        1,
      )) as { success: boolean; version?: number };
      expect(cmLeadingSchema.success).toBe(true);
      expect(cmLeadingSchema.version).toBe(7);

      const cmTrailingSchemaOpt = (await api.core["checkVersion"]?.(
        "schema_param_tbl",
        { rowId: 1, schema: "main" },
      )) as { success: boolean; version?: number };
      expect(cmTrailingSchemaOpt.success).toBe(true);
      expect(cmTrailingSchemaOpt.version).toBe(7);

      await adapter.executeWriteQuery(
        "CREATE TABLE op_str_pk (code TEXT PRIMARY KEY, val TEXT, _version INTEGER DEFAULT 3)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO op_str_pk VALUES ('a = b', 'eq_row', 3)",
      );
      const cmOpStrRowId = (await api.core["checkVersion"]?.(
        "op_str_pk",
        "code",
        "a = b",
      )) as { success: boolean; version?: number };
      expect(cmOpStrRowId.success).toBe(true);
      expect(cmOpStrRowId.version).toBe(3);

      const nullOptCheck = (await tools.get("sqlite_check_version")?.({
        table: "op_str_pk",
        rowId: "a = b",
        idColumn: null,
        conditions: null,
        whereClause: null,
        schema: null,
      })) as { success: boolean; version?: number };
      expect(nullOptCheck.success).toBe(true);
      expect(nullOptCheck.version).toBe(3);

      // 6. Attached-DB Code Mode positional arguments & IS NULL / IS NOT NULL operator shorthand
      await adapter.executeScript("ATTACH DATABASE ':memory:' AS aux_ver");
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_ver.items (id INTEGER PRIMARY KEY, name TEXT, tag TEXT)",
        );
        const enAuxPos = (await api.core["enableVersioning"]?.(
          "aux_ver",
          "items",
        )) as { success: boolean; alreadyEnabled?: boolean };
        expect(enAuxPos.success).toBe(true);
        expect(enAuxPos.alreadyEnabled).toBe(false);

        await adapter.executeWriteQuery(
          "INSERT INTO aux_ver.items (id, name, tag) VALUES (1, 'Box', NULL)",
        );

        const chkAuxScalar = (await api.core["checkVersion"]?.(
          "aux_ver",
          "items",
          1,
        )) as { success: boolean; version?: number };
        expect(chkAuxScalar.success).toBe(true);
        expect(chkAuxScalar.version).toBe(1);

        const chkAux4Arg = (await api.core["checkVersion"]?.(
          "aux_ver",
          "items",
          "id",
          1,
        )) as { success: boolean; version?: number };
        expect(chkAux4Arg.success).toBe(true);
        expect(chkAux4Arg.version).toBe(1);

        const chkAuxCondObj = (await api.core["checkVersion"]?.(
          "aux_ver",
          "items",
          { id: 1 },
        )) as { success: boolean; version?: number };
        expect(chkAuxCondObj.success).toBe(true);
        expect(chkAuxCondObj.version).toBe(1);

        const chkAuxIsNullOp = (await api.core["checkVersion"]?.(
          "aux_ver",
          "items",
          [{ column: "tag", operator: "IS NULL" }],
        )) as { success: boolean; version?: number };
        expect(chkAuxIsNullOp.success).toBe(true);
        expect(chkAuxIsNullOp.version).toBe(1);

        const chkAuxCondStr = (await api.core["checkVersion"]?.(
          "aux_ver",
          "items",
          "id = 1",
        )) as { success: boolean; version?: number };
        expect(chkAuxCondStr.success).toBe(true);
        expect(chkAuxCondStr.version).toBe(1);

        const cuAux5Cond = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          { name: "Box2" },
          { id: 1 },
          1,
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux5Cond.success).toBe(true);
        expect(cuAux5Cond.currentVersion).toBe(2);

        const cuAux5RowId = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          { name: "Box3" },
          1,
          2,
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux5RowId.success).toBe(true);
        expect(cuAux5RowId.currentVersion).toBe(3);

        const cuAux2ArgSchemaOpts = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          {
            table: "items",
            rowId: 1,
            data: { name: "Box4" },
            expectedVersion: 3,
          },
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux2ArgSchemaOpts.success).toBe(true);
        expect(cuAux2ArgSchemaOpts.currentVersion).toBe(4);

        const cuFiveArgIdColFirst = (await api.core["conditionalUpdate"]?.(
          "op_str_pk",
          "code",
          "a = b",
          { val: "eq_row_v2" },
          3,
        )) as { success: boolean; currentVersion?: number };
        expect(cuFiveArgIdColFirst.success).toBe(true);
        expect(cuFiveArgIdColFirst.currentVersion).toBe(4);

        const cuFiveArgDataFirst = (await api.core["conditionalUpdate"]?.(
          "op_str_pk",
          { val: "eq_row_v3" },
          "code",
          "a = b",
          4,
        )) as { success: boolean; currentVersion?: number };
        expect(cuFiveArgDataFirst.success).toBe(true);
        expect(cuFiveArgDataFirst.currentVersion).toBe(5);

        const cuFiveArgSwappedIdCol = (await api.core["conditionalUpdate"]?.(
          "op_str_pk",
          { val: "eq_row_v4" },
          "a = b",
          "code",
          5,
        )) as { success: boolean; currentVersion?: number };
        expect(cuFiveArgSwappedIdCol.success).toBe(true);
        expect(cuFiveArgSwappedIdCol.currentVersion).toBe(6);

        const cuLeadingWhere = (await tools.get("sqlite_conditional_update")?.({
          table: "op_str_pk",
          whereClause: "WHERE code = 'a = b'",
          expectedVersion: 6,
          data: { val: "eq_row_v5" },
        })) as { success: boolean; currentVersion?: number };
        expect(cuLeadingWhere.success).toBe(true);
        expect(cuLeadingWhere.currentVersion).toBe(7);

        const cuBareWhereErr = (await tools.get("sqlite_conditional_update")?.({
          table: "op_str_pk",
          whereClause: "WHERE",
          expectedVersion: 7,
          data: { val: "eq_row_v6" },
        })) as { success: boolean; code?: string };
        expect(cuBareWhereErr.success).toBe(false);
        expect(cuBareWhereErr.code).toBe("VALIDATION_ERROR");

        const cuInvalidSchemaDot = (await tools.get("sqlite_conditional_update")?.({
          schema: "main.",
          table: "op_str_pk",
          rowId: "a = b",
          idColumn: "code",
          expectedVersion: 7,
          data: { val: "eq_row_v6" },
        })) as { success: boolean; code?: string };
        expect(cuInvalidSchemaDot.success).toBe(false);
        expect(cuInvalidSchemaDot.code).toBe("INVALID_IDENTIFIER");

        const disAuxPos = (await api.core["disableVersioning"]?.(
          "aux_ver",
          "items",
        )) as { success: boolean; sql?: string };
        expect(disAuxPos.success).toBe(true);
        expect(disAuxPos.sql).toContain("DROP COLUMN _version");

        const disAuxBigIntIfExists = (await api.core["disableVersioning"]?.(
          "aux_ver",
          "items",
          1n,
        )) as { success: boolean };
        expect(disAuxBigIntIfExists.success).toBe(true);

        const enAuxTwoArgSchemaObj = (await api.core["enableVersioning"]?.(
          "aux_ver",
          { table: "items" },
        )) as { success: boolean; alreadyEnabled?: boolean };
        expect(enAuxTwoArgSchemaObj.success).toBe(true);
        expect(enAuxTwoArgSchemaObj.alreadyEnabled).toBe(false);

        const enAuxOuterQuoted = (await api.core["enableVersioning"]?.(
          '"aux_ver.items"',
        )) as { success: boolean; alreadyEnabled?: boolean };
        expect(enAuxOuterQuoted.success).toBe(true);
        expect(enAuxOuterQuoted.alreadyEnabled).toBe(true);

        const enAuxSetPair = (await api.core["enableVersioning"]?.(
          new Set(["aux_ver", "items"]),
        )) as { success: boolean; alreadyEnabled?: boolean };
        expect(enAuxSetPair.success).toBe(true);
        expect(enAuxSetPair.alreadyEnabled).toBe(true);

        const enDotOnlyErr = (await api.core["enableVersioning"]?.(
          "...",
        )) as { success: boolean; code?: string };
        expect(enDotOnlyErr.success).toBe(false);
        expect(enDotOnlyErr.code).toBe("INVALID_IDENTIFIER");

        // Attached-DB 3-arg and 4-arg positional disambiguation + Set pair + swapped table.schema
        await adapter.executeWriteQuery("INSERT INTO aux_ver.items (id, name) VALUES (10, 'aux_ten')");
        const cuAux3Arg = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          { rowId: 10, data: { name: "aux_ten_v2" }, expectedVersion: 1 },
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux3Arg.success).toBe(true);
        expect(cuAux3Arg.currentVersion).toBe(2);

        const cuAux3ArgSwapped = (await api.core["conditionalUpdate"]?.(
          "items",
          "aux_ver",
          { rowId: 10, data: { name: "aux_ten_v3" }, expectedVersion: 2 },
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux3ArgSwapped.success).toBe(true);
        expect(cuAux3ArgSwapped.currentVersion).toBe(3);

        const cuAux4ArgRowIdOpts = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          10,
          { data: { name: "aux_ten_v4" }, expectedVersion: 3 },
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux4ArgRowIdOpts.success).toBe(true);
        expect(cuAux4ArgRowIdOpts.currentVersion).toBe(4);

        const cuAux4ArgDataOpts = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          { name: "aux_ten_v5" },
          { rowId: 10, expectedVersion: 4 },
        )) as { success: boolean; currentVersion?: number };
        expect(cuAux4ArgDataOpts.success).toBe(true);
        expect(cuAux4ArgDataOpts.currentVersion).toBe(5);

        const cuAuxSetPair = (await api.core["conditionalUpdate"]?.(
          new Set(["aux_ver", "items"]),
          10,
          { name: "aux_ten_v6" },
          5,
        )) as { success: boolean; currentVersion?: number };
        expect(cuAuxSetPair.success).toBe(true);
        expect(cuAuxSetPair.currentVersion).toBe(6);

        const cuAuxSwappedConflict = (await api.core["conditionalUpdate"]?.(
          "items.aux_ver",
          10,
          { name: "stale" },
          1,
        )) as {
          success: boolean;
          code?: string;
          details?: { table?: string };
        };
        expect(cuAuxSwappedConflict.success).toBe(false);
        expect(cuAuxSwappedConflict.code).toBe("CONFLICT_ERROR");
        expect(cuAuxSwappedConflict.details?.table).toBe("aux_ver.items");

        const cuOuterQuotedTblCol = (await api.core["conditionalUpdate"]?.(
          '"op_str_pk.code"',
          "a = b",
          { val: "eq_row_v6" },
          7,
        )) as { success: boolean; currentVersion?: number };
        expect(cuOuterQuotedTblCol.success).toBe(true);
        expect(cuOuterQuotedTblCol.currentVersion).toBe(8);

        const cuOuterQuotedSchemaTblCol = (await api.core["conditionalUpdate"]?.(
          '"main.op_str_pk.code"',
          "a = b",
          { val: "eq_row_v7" },
          8,
        )) as { success: boolean; currentVersion?: number };
        expect(cuOuterQuotedSchemaTblCol.success).toBe(true);
        expect(cuOuterQuotedSchemaTblCol.currentVersion).toBe(9);

        const cu4ArgCondFirst = (await api.core["conditionalUpdate"]?.(
          "aux_ver.items",
          "id = 10",
          { name: "aux_ten_v7" },
          6,
        )) as { success: boolean; currentVersion?: number };
        expect(cu4ArgCondFirst.success).toBe(true);
        expect(cu4ArgCondFirst.currentVersion).toBe(7);

        const cu4ArgDataFirst = (await api.core["conditionalUpdate"]?.(
          "aux_ver.items",
          { name: "aux_ten_v8" },
          "id = 10",
          7,
        )) as { success: boolean; currentVersion?: number };
        expect(cu4ArgDataFirst.success).toBe(true);
        expect(cu4ArgDataFirst.currentVersion).toBe(8);

        const cu5ArgAuxDataCond = (await api.core["conditionalUpdate"]?.(
          "aux_ver",
          "items",
          { name: "aux_ten_v9" },
          "id = 10",
          8,
        )) as { success: boolean; currentVersion?: number };
        expect(cu5ArgAuxDataCond.success).toBe(true);
        expect(cu5ArgAuxDataCond.currentVersion).toBe(9);

        const cu5ArgSwappedMainCond = (await api.core["conditionalUpdate"]?.(
          "op_str_pk",
          "main",
          "code = 'a = b'",
          { val: "eq_row_v8" },
          9,
        )) as { success: boolean; currentVersion?: number };
        expect(cu5ArgSwappedMainCond.success).toBe(true);
        expect(cu5ArgSwappedMainCond.currentVersion).toBe(10);
      } finally {
        await adapter.executeScript("DETACH DATABASE aux_ver");
      }
    });
  });
});



