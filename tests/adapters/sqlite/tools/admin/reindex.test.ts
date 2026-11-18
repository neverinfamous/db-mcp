import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

describe("Admin Tools - Reindex", () => {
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
    const context = { scopes: ["read", "write", "admin"] };
    const cmContext = { scopes: ["read", "write", "admin"], isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      cmTools.set(tool.name, (params) =>
        tool.handler(params, cmContext as never),
      );
    }

    await adapter.executeWriteQuery(
      "CREATE TABLE test_table (id INTEGER PRIMARY KEY, name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX test_idx ON test_table(name)",
    );
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_reindex", () => {
    it("should reindex entire database without target", async () => {
      const res = (await tools.get("sqlite_reindex")?.({})) as {
        success: boolean;
        message: string;
      };
      expect(res.success).toBe(true);
      expect(res.message).toContain("entire database");
    });

    it("should reindex specific table", async () => {
      const res = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
      })) as { success: boolean; message: string };
      expect(res.success).toBe(true);
      expect(res.message).toContain("Reindexed 'test_table'");
    });

    it("should reindex specific index", async () => {
      const res = (await tools.get("sqlite_reindex")?.({
        target: "test_idx",
      })) as { success: boolean; message: string };
      expect(res.success).toBe(true);
      expect(res.message).toContain("Reindexed 'test_idx'");
    });

    it("should reject invalid target format (SQL injection prevention)", async () => {
      const res = (await tools.get("sqlite_reindex")?.({
        target: "test_table; DROP TABLE test_table",
      })) as { success: boolean; code: string; error: string };
      expect(res.success).toBe(false);
      expect(res.code).toMatch(/VALIDATION_ERROR|RESOURCE_NOT_FOUND/);
      expect(String(res.error)).toMatch(/Table .* does not exist|Column .* not found in table|no such index|no such table|Invalid identifier|Object not found|unable to identify the object/i);
    });

    it("should fail gracefully on nonexistent target", async () => {
      // Reindex on nonexistent target throws an error in SQLite
      const res = (await tools.get("sqlite_reindex")?.({
        target: "nonexistent",
      })) as { success: boolean; details?: { resourceName?: string } };
      expect(res.success).toBe(false);
      expect(res.details?.resourceName).toBe("nonexistent");
    });

    it("should support documented target/index aliases in Direct MCP and gate snake_case aliases behind isCodeMode", async () => {
      for (const key of ["table", "tableName", "tbl", "name"]) {
        const res = (await tools.get("sqlite_reindex")?.({
          [key]: "test_table",
        })) as { success: boolean; sql: string };
        expect(res.success).toBe(true);
        expect(res.sql).toBe('REINDEX "test_table"');
      }
      for (const key of ["index", "indexName"]) {
        const res = (await tools.get("sqlite_reindex")?.({
          [key]: "test_idx",
        })) as { success: boolean; sql: string };
        expect(res.success).toBe(true);
        expect(res.sql).toBe('REINDEX "test_idx"');
      }
      for (const [key, val] of [
        ["table_name", "test_table"],
        ["index_name", "test_idx"],
      ] as const) {
        const directErr = (await tools.get("sqlite_reindex")?.({
          [key]: val,
        })) as { success: boolean; code: string };
        expect(directErr.success).toBe(false);
        expect(directErr.code).toBe("VALIDATION_ERROR");

        const cmOk = (await cmTools.get("sqlite_reindex")?.({
          [key]: val,
        })) as { success: boolean; sql: string };
        expect(cmOk.success).toBe(true);
        expect(cmOk.sql).toBe(`REINDEX "${val}"`);
      }
    });

    it("should strip null optional fields and support Code Mode schema + options object", async () => {
      const nullTarget = (await tools.get("sqlite_reindex")?.({
        target: null,
        schema: null,
      })) as { success: boolean; sql: string };
      expect(nullTarget.success).toBe(true);
      expect(nullTarget.sql).toBe("REINDEX");

      const nullSchema = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
        schema: null,
      })) as { success: boolean; sql: string };
      expect(nullSchema.success).toBe(true);
      expect(nullSchema.sql).toBe('REINDEX "test_table"');

      const api = createSqliteApi(adapter.getToolDefinitions());
      const adminGroup = api.createSandboxBindings()["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const reindexFn = adminGroup["reindex"];

      const cmNull = (await reindexFn?.(null)) as {
        success: boolean;
        sql: string;
      };
      expect(cmNull.success).toBe(true);
      expect(cmNull.sql).toBe("REINDEX");

      const cmTrailingOpts = (await reindexFn?.("main", {
        table: "test_table",
      })) as { success: boolean; sql: string };
      expect(cmTrailingOpts.success).toBe(true);
      expect(cmTrailingOpts.sql).toBe('REINDEX "main"."test_table"');

      const cmLeadingOpts = (await reindexFn?.(
        { target: "test_table" },
        "main",
      )) as { success: boolean; sql: string };
      expect(cmLeadingOpts.success).toBe(true);
      expect(cmLeadingOpts.sql).toBe('REINDEX "main"."test_table"');

      const cmUndefFirst = (await reindexFn?.(
        undefined,
        "test_table",
      )) as { success: boolean; sql: string };
      expect(cmUndefFirst.success).toBe(true);
      expect(cmUndefFirst.sql).toBe('REINDEX "test_table"');

      const cmNullFirst = (await reindexFn?.(
        null,
        "test_table",
      )) as { success: boolean; sql: string };
      expect(cmNullFirst.success).toBe(true);
      expect(cmNullFirst.sql).toBe('REINDEX "test_table"');
    });

    it("should support unquoted dotted table and index names in main and temp schemas", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX "dot.idx" ON "dot.table"(val)',
      );
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "temp_dot.table" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX temp."temp_dot.idx" ON "temp_dot.table"(val)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE ".leading_dot" (id INTEGER PRIMARY KEY, val TEXT)',
      );

      const r1 = (await tools.get("sqlite_reindex")?.({
        target: "dot.table",
      })) as { success: boolean; sql: string };
      expect(r1.success).toBe(true);
      expect(r1.sql).toBe('REINDEX "dot.table"');

      const r2 = (await tools.get("sqlite_reindex")?.({
        target: "dot.idx",
      })) as { success: boolean; sql: string };
      expect(r2.success).toBe(true);
      expect(r2.sql).toBe('REINDEX "dot.idx"');

      const r3 = (await tools.get("sqlite_reindex")?.({
        target: "temp_dot.table",
      })) as { success: boolean; sql: string };
      expect(r3.success).toBe(true);
      expect(r3.sql).toBe('REINDEX "temp"."temp_dot.table"');

      const r4 = (await tools.get("sqlite_reindex")?.({
        target: "temp_dot.idx",
      })) as { success: boolean; sql: string };
      expect(r4.success).toBe(true);
      expect(r4.sql).toBe('REINDEX "temp"."temp_dot.idx"');

      const r5 = (await tools.get("sqlite_reindex")?.({
        target: ".leading_dot",
      })) as { success: boolean; sql: string };
      expect(r5.success).toBe(true);
      expect(r5.sql).toBe('REINDEX ".leading_dot"');
    });

    it("should support explicit schema parameter and reject schema without target", async () => {
      const res = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
        schema: "main",
      })) as { success: boolean; sql: string };
      expect(res.success).toBe(true);
      expect(res.sql).toBe('REINDEX "main"."test_table"');

      const noTarget = (await tools.get("sqlite_reindex")?.({
        schema: "main",
      })) as { success: boolean; code: string };
      expect(noTarget.success).toBe(false);
      expect(noTarget.code).toBe("VALIDATION_ERROR");
    });

    it("should reject quoted empty, quoted whitespace, and trailing-dot identifiers with VALIDATION_ERROR", async () => {
      const r1 = (await tools.get("sqlite_reindex")?.({
        target: '""',
      })) as { success: boolean; code: string };
      expect(r1.success).toBe(false);
      expect(r1.code).toBe("VALIDATION_ERROR");

      const r2 = (await tools.get("sqlite_reindex")?.({
        target: "main.",
      })) as { success: boolean; code: string };
      expect(r2.success).toBe(false);
      expect(r2.code).toBe("VALIDATION_ERROR");

      const r3 = (await tools.get("sqlite_reindex")?.({
        target: '"   "',
      })) as { success: boolean; code: string };
      expect(r3.success).toBe(false);
      expect(r3.code).toBe("VALIDATION_ERROR");

      const r4 = (await tools.get("sqlite_reindex")?.({
        target: '""."test_table"',
      })) as { success: boolean; code: string };
      expect(r4.success).toBe(false);
      expect(r4.code).toBe("VALIDATION_ERROR");

      const r5 = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
        schema: "main.",
      })) as { success: boolean; code: string };
      expect(r5.success).toBe(false);
      expect(r5.code).toBe("VALIDATION_ERROR");

      const r6 = (await tools.get("sqlite_reindex")?.({
        target: "..",
      })) as { success: boolean; code: string };
      expect(r6.success).toBe(false);
      expect(r6.code).toBe("VALIDATION_ERROR");
    });

    it("should support collation, db, and alias parameters and literal schema-prefixed table names", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "main.dot_reindex" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "temp.in_main_reindex" (id INTEGER PRIMARY KEY, val TEXT)',
      );

      const rMainDot = (await tools.get("sqlite_reindex")?.({
        target: "main.dot_reindex",
      })) as { success: boolean; sql: string };
      expect(rMainDot.success).toBe(true);
      expect(rMainDot.sql).toBe('REINDEX "main.dot_reindex"');

      const rTempInMain = (await tools.get("sqlite_reindex")?.({
        target: "temp.in_main_reindex",
      })) as { success: boolean; sql: string };
      expect(rTempInMain.success).toBe(true);
      expect(rTempInMain.sql).toBe('REINDEX "temp.in_main_reindex"');

      const rCollation = (await tools.get("sqlite_reindex")?.({
        collation: "NOCASE",
      })) as { success: boolean; sql: string };
      expect(rCollation.success).toBe(true);
      expect(rCollation.sql).toBe('REINDEX "NOCASE"');

      const rDb = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
        db: "main",
      })) as { success: boolean; sql: string };
      expect(rDb.success).toBe(true);
      expect(rDb.sql).toBe('REINDEX "main"."test_table"');

      const rAlias = (await tools.get("sqlite_reindex")?.({
        target: "test_table",
        alias: "main",
      })) as { success: boolean; sql: string };
      expect(rAlias.success).toBe(true);
      expect(rAlias.sql).toBe('REINDEX "main"."test_table"');

      await adapter.rawQuery("ATTACH DATABASE ':memory:' AS att_db");
      await adapter.executeWriteQuery(
        'CREATE TABLE att_db."dot.tbl" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      const directSwappedErr = (await tools.get("sqlite_reindex")?.({
        target: "att_db",
        schema: "dot.tbl",
      })) as { success: boolean; code: string };
      expect(directSwappedErr.success).toBe(false);
      expect(directSwappedErr.code).toBe("VALIDATION_ERROR");

      const rSwappedDotted = (await cmTools.get("sqlite_reindex")?.({
        target: "att_db",
        schema: "dot.tbl",
      })) as { success: boolean; sql: string };
      expect(rSwappedDotted.success).toBe(true);
      expect(rSwappedDotted.sql).toBe('REINDEX "att_db"."dot.tbl"');
      await adapter.rawQuery("DETACH DATABASE att_db");

      const directSwappedMainErr = (await tools.get("sqlite_reindex")?.({
        target: "main",
        schema: "main.dot_reindex",
      })) as { success: boolean; code: string };
      expect(directSwappedMainErr.success).toBe(false);
      expect(directSwappedMainErr.code).toBe("VALIDATION_ERROR");

      const rSwappedMainDotted = (await cmTools.get("sqlite_reindex")?.({
        target: "main",
        schema: "main.dot_reindex",
      })) as { success: boolean; sql: string };
      expect(rSwappedMainDotted.success).toBe(true);
      expect(rSwappedMainDotted.sql).toBe('REINDEX "main"."main.dot_reindex"');
    });
  });
});
