import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Core Tools - Convenience", () => {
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

  describe("sqlite_batch_insert", () => {
    it("should insert multiple rows successfully", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE batch_test (id INTEGER PRIMARY KEY, name TEXT)",
      );

      const result = (await tools.get("sqlite_batch_insert")?.({
        table: "batch_test",
        rows: [
          { id: 1, name: "Alice" },
          { id: 2, name: "Bob" },
        ],
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      expect(result.rowsAffected).toBe(2);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM batch_test ORDER BY id",
      );
      expect(selectResult.rows?.length).toBe(2);
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice");
    });

    it("should handle dotted table names and special column identifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.batch" ("id.col" INTEGER PRIMARY KEY, "my-name" TEXT, "space col" TEXT)',
      );

      const resQuoted = (await tools.get("sqlite_batch_insert")?.({
        table: '"dot.batch"',
        rows: [{ "id.col": 1, "my-name": "A", "space col": "S1" }],
        returning: ["id.col", "my-name", "space col"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resQuoted.success).toBe(true);
      expect(resQuoted.rows?.[0]?.["my-name"]).toBe("A");

      const resUnquoted = (await tools.get("sqlite_batch_insert")?.({
        table: "dot.batch",
        rows: [{ "id.col": 2, "my-name": "B", "space col": "S2" }],
        returning: ["id.col", "my-name", "space col"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };
      expect(resUnquoted.success).toBe(true);
      expect(resUnquoted.rows?.[0]?.["my-name"]).toBe("B");
    });
  });

  describe("sqlite_upsert", () => {
    it("should fallback to INSERT OR REPLACE if no conflict columns provided", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_test (id INTEGER PRIMARY KEY, name TEXT)",
      );

      await tools.get("sqlite_upsert")?.({
        table: "upsert_test",
        data: { id: 1, name: "Alice" },
      });

      const result = (await tools.get("sqlite_upsert")?.({
        table: "upsert_test",
        data: { id: 1, name: "Alice Updated" },
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      // Depending on SQLite version/internal state, rowsAffected can be 1 or 2 on REPLACE
      expect(result.rowsAffected).toBeGreaterThan(0);

      const selectResult = await adapter.executeReadQuery(
        "SELECT name FROM upsert_test WHERE id = 1",
      );
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice Updated");
    });

    it("should use ON CONFLICT DO UPDATE when conflict columns provided", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_conflict (id INTEGER PRIMARY KEY, name TEXT, age INTEGER)",
      );

      await adapter.executeWriteQuery(
        "INSERT INTO upsert_conflict VALUES (1, 'Alice', 30)",
      );

      const result = (await tools.get("sqlite_upsert")?.({
        table: "upsert_conflict",
        data: { id: 1, name: "Alice Updated", age: 31 },
        conflictColumns: ["id"],
        updateColumns: ["name"],
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM upsert_conflict WHERE id = 1",
      );
      expect(selectResult.rows?.[0]?.["name"]).toBe("Alice Updated");
      expect(selectResult.rows?.[0]?.["age"]).toBe(30); // age should not be updated
    });

    it("should omit undefined data keys, match updateColumns case-insensitively, and support dotted/special identifiers", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.upsert" ("id.col" INTEGER PRIMARY KEY, "my-name" TEXT NOT NULL DEFAULT \'anon\', "score" INTEGER)',
      );

      const resInsert = (await tools.get("sqlite_upsert")?.({
        table: "dot.upsert",
        data: { "id.col": 1, "my-name": undefined, Score: 10 },
        conflictColumns: ["id.col"],
        updateColumn: "score",
        returning: ["id.col", "my-name", "score"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resInsert.success).toBe(true);
      expect(resInsert.rows?.[0]?.["my-name"]).toBe("anon");
      expect(resInsert.rows?.[0]?.["score"]).toBe(10);

      const resAllUndef = (await tools.get("sqlite_upsert")?.({
        table: "dot.upsert",
        data: { "my-name": undefined },
      })) as { success: boolean; code?: string };
      expect(resAllUndef.success).toBe(false);
      expect(resAllUndef.code).toBe("VALIDATION_ERROR");
    });

    it("should not leak _version into returning rows on OCC upsert unless requested", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE upsert_occ_ret (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await tools.get("sqlite_enable_versioning")?.({ table: "upsert_occ_ret" });

      const resSpecific = (await tools.get("sqlite_upsert")?.({
        table: "upsert_occ_ret",
        data: { id: 1, val: "v1" },
        conflictColumns: ["id"],
        expectedVersion: 0,
        returning: ["val"],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resSpecific.success).toBe(true);
      expect(resSpecific.rows?.[0]).toEqual({ val: "v1" });

      const resEmptyArr = (await tools.get("sqlite_upsert")?.({
        table: "upsert_occ_ret",
        data: { id: 1, val: "v2" },
        conflictColumns: ["id"],
        expectedVersion: 1,
        returning: [],
      })) as { success: boolean; rows?: Record<string, unknown>[] };

      expect(resEmptyArr.success).toBe(true);
      expect(resEmptyArr.rows).toEqual([]);
    });
  });

  describe("sqlite_count", () => {
    it("should count all rows", async () => {
      await adapter.executeWriteQuery("CREATE TABLE count_test (id INTEGER)");
      await adapter.executeWriteQuery(
        "INSERT INTO count_test VALUES (1), (2), (3)",
      );

      const result = (await tools.get("sqlite_count")?.({
        table: "count_test",
      })) as { success: boolean; count: number };

      expect(result.success).toBe(true);
      expect(result.count).toBe(3);
    });

    it("should count rows with condition", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE count_cond (id INTEGER, val INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO count_cond VALUES (1, 10), (2, 20), (3, 10)",
      );

      const result = (await tools.get("sqlite_count")?.({
        table: "count_cond",
        conditions: [{ column: "val", operator: "=", value: 10 }],
      })) as { success: boolean; count: number };

      expect(result.success).toBe(true);
      expect(result.count).toBe(2);
    });

    it("should support dotted/leading-dot table and column names, null map conditions, and condition aliases", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.count_tbl" ("id" INTEGER PRIMARY KEY, "my.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO "dot.count_tbl" ("id", "my.col") VALUES (1, 'a'), (2, 'b'), (3, 'a'), (4, NULL)`,
      );

      const resUnquoted = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "my.col",
        distinct: true,
      })) as { success: boolean; count: number };
      expect(resUnquoted.success).toBe(true);
      expect(resUnquoted.count).toBe(2);

      const resDottedCond = (await tools.get("sqlite_count")?.({
        name: "dot.count_tbl",
        conditions: [{ column: "my.col", operator: "=", value: "a" }],
      })) as { success: boolean; count: number };
      expect(resDottedCond.success).toBe(true);
      expect(resDottedCond.count).toBe(2);

      const resNullMap = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        conditions: { "my.col": null },
      })) as { success: boolean; count: number };
      expect(resNullMap.success).toBe(true);
      expect(resNullMap.count).toBe(1);

      const resFilterStr = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        filter: '"id" <= 2',
      })) as { success: boolean; count: number };
      expect(resFilterStr.success).toBe(true);
      expect(resFilterStr.count).toBe(2);

      const resEmptyCol = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "",
      })) as { success: boolean; code?: string };
      expect(resEmptyCol.success).toBe(false);
      expect(resEmptyCol.code).toBe("VALIDATION_ERROR");

      const resDistinct1 = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl",
        column: "1",
        distinct: true,
      })) as { success: boolean; code?: string };
      expect(resDistinct1.success).toBe(false);
      expect(resDistinct1.code).toBe("VALIDATION_ERROR");

      const resNullByte = (await tools.get("sqlite_count")?.({
        table: "dot.count_tbl\x00",
      })) as { success: boolean; code?: string };
      expect(resNullByte.success).toBe(false);
      expect(resNullByte.code).toBe("INVALID_IDENTIFIER");
    });
  });

  describe("sqlite_exists", () => {
    it("should return true when rows exist", async () => {
      await adapter.executeWriteQuery("CREATE TABLE exists_test (id INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO exists_test VALUES (1)");

      const result = (await tools.get("sqlite_exists")?.({
        table: "exists_test",
      })) as { success: boolean; exists: boolean };

      expect(result.success).toBe(true);
      expect(result.exists).toBe(true);
    });

    it("should return false when rows do not exist", async () => {
      await adapter.executeWriteQuery("CREATE TABLE exists_empty (id INTEGER)");

      const result = (await tools.get("sqlite_exists")?.({
        table: "exists_empty",
      })) as { success: boolean; exists: boolean };

      expect(result.success).toBe(true);
      expect(result.exists).toBe(false);
    });

    it("should support dotted/leading-dot tables, dotted columns in conditions, and validation errors", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_exists" ("id" INTEGER PRIMARY KEY, "my.col" TEXT)',
      );
      await adapter.executeWriteQuery(
        `INSERT INTO ".lead_exists" ("id", "my.col") VALUES (1, 'present')`,
      );

      const resHit = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        where: { "my.col": "present" },
      })) as { success: boolean; exists: boolean };
      expect(resHit.success).toBe(true);
      expect(resHit.exists).toBe(true);

      const resMiss = (await tools.get("sqlite_exists")?.({
        table: ".lead_exists",
        condition: '"my.col" = \'absent\'',
      })) as { success: boolean; exists: boolean };
      expect(resMiss.success).toBe(true);
      expect(resMiss.exists).toBe(false);

      const resTrailingDot = (await tools.get("sqlite_exists")?.({
        table: "main.",
      })) as { success: boolean; code?: string };
      expect(resTrailingDot.success).toBe(false);
      expect(resTrailingDot.code).toBe("INVALID_IDENTIFIER");
    });
  });

  describe("sqlite_truncate", () => {
    it("should delete all rows from a table", async () => {
      await adapter.executeWriteQuery("CREATE TABLE trunc_test (id INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO trunc_test VALUES (1), (2)");

      const result = (await tools.get("sqlite_truncate")?.({
        table: "trunc_test",
      })) as { success: boolean; rowsAffected: number };

      expect(result.success).toBe(true);
      // DELETE FROM returns rows affected
      expect(result.rowsAffected).toBe(2);

      const selectResult = await adapter.executeReadQuery(
        "SELECT * FROM trunc_test",
      );
      expect(selectResult.rows?.length).toBe(0);
    });

    it("should restart identity in main even when temp.sqlite_sequence exists, and handle dotted and attached tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_seq_shadow (id INTEGER PRIMARY KEY AUTOINCREMENT, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.temp_seq_shadow (val) VALUES ('t1')",
      );

      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.trunc_seq" (id INTEGER PRIMARY KEY AUTOINCREMENT, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m1\'), (\'m2\')',
      );

      const truncRes = (await tools.get("sqlite_truncate")?.({
        name: "dot.trunc_seq",
        resetIdentity: true,
      })) as { success: boolean; rowsAffected: number };
      expect(truncRes.success).toBe(true);
      expect(truncRes.rowsAffected).toBe(2);

      await adapter.executeWriteQuery(
        'INSERT INTO "dot.trunc_seq" (val) VALUES (\'m3\')',
      );
      const nextMainRow = await adapter.executeReadQuery(
        'SELECT id FROM "dot.trunc_seq"',
      );
      expect(nextMainRow.rows?.[0]?.["id"]).toBe(1);

      const wsErr = (await tools.get("sqlite_truncate")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(wsErr.success).toBe(false);
      expect(wsErr.code).toBe("VALIDATION_ERROR");

      const emptyQuoteErr = (await tools.get("sqlite_truncate")?.({
        table: '""',
      })) as { success: boolean; code?: string };
      expect(emptyQuoteErr.success).toBe(false);
      expect(emptyQuoteErr.code).toBe("INVALID_IDENTIFIER");
    });
  });
});
