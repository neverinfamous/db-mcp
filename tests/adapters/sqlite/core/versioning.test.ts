import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";


describe("Core Tools - Versioning", () => {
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
    // Use scopes that cover both DML (write) and DDL (admin)
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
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
  });
});

