/**
 * Admin Tools Tests
 *
 * Tests for SQLite admin tools: PRAGMA, analyze, integrity check, optimize, insights.
 * Focuses on tools that can be tested in-memory without file system access.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Admin Tools", () => {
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

  describe("sqlite_analyze", () => {
    it("should analyze all tables", async () => {
      await adapter.executeWriteQuery("CREATE TABLE test1 (id INTEGER)");
      await adapter.executeWriteQuery("CREATE TABLE test2 (id INTEGER)");

      const result = (await tools.get("sqlite_analyze")?.({})) as {
        success: boolean;
        message: string;
        durationMs: number;
      };

      expect(result.success).toBe(true);
      expect(result.message).toBe("All tables analyzed");
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("should analyze a specific table", async () => {
      await adapter.executeWriteQuery("CREATE TABLE specific (id INTEGER)");

      const result = (await tools.get("sqlite_analyze")?.({
        table: "specific",
      })) as {
        success: boolean;
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.message).toBe("Table 'specific' analyzed");
    });

    it("should return structured error for nonexistent table", async () => {
      const result = (await tools.get("sqlite_analyze")?.({
        table: "nonexistent_table_xyz",
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should return accurate DATABASE_NOT_FOUND resourceName for schema-prefixed table", async () => {
      const badDbRes = (await tools.get("sqlite_analyze")?.({
        table: "no_such_db.users",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(badDbRes.success).toBe(false);
      expect(badDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badDbRes.details?.resourceName).toBe("no_such_db");
    });
  });

  describe("sqlite_integrity_check", () => {
    it("should pass integrity check on healthy database", async () => {
      await adapter.executeWriteQuery("CREATE TABLE healthy (id INTEGER)");
      await adapter.executeWriteQuery("INSERT INTO healthy VALUES (1), (2)");

      const result = (await tools.get("sqlite_integrity_check")?.({})) as {
        success: boolean;
        integrity: string;
        errorCount: number;
      };

      expect(result.success).toBe(true);
      expect(result.integrity).toBe("ok");
      expect(result.errorCount).toBe(0);
    });

    it("should accept maxErrors parameter", async () => {
      const result = (await tools.get("sqlite_integrity_check")?.({
        maxErrors: 10,
      })) as {
        success: boolean;
        integrity: string;
      };

      expect(result.success).toBe(true);
      expect(result.integrity).toBe("ok");
    });

    it("should support leading-dot and temp dotted table names, aliases, and reject hex maxErrors", async () => {
      await adapter.executeWriteQuery('CREATE TABLE ".lead_ic" (id INTEGER)');
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "temp_dot.ic" (id INTEGER)',
      );

      const leadRes = (await tools.get("sqlite_integrity_check")?.({
        target: ".lead_ic",
      })) as { success: boolean; integrity?: string };
      expect(leadRes.success).toBe(true);
      expect(leadRes.integrity).toBe("ok");

      const tempDotRes = (await tools.get("sqlite_integrity_check")?.({
        name: "temp_dot.ic",
      })) as { success: boolean; integrity?: string };
      expect(tempDotRes.success).toBe(true);
      expect(tempDotRes.integrity).toBe("ok");

      const schemaRes = (await tools.get("sqlite_integrity_check")?.({
        database: "main",
        maxErrors: 5,
      })) as { success: boolean; integrity?: string };
      expect(schemaRes.success).toBe(true);
      expect(schemaRes.integrity).toBe("ok");

      const hexRes = (await tools.get("sqlite_integrity_check")?.({
        maxErrors: "0x10",
      })) as { success: boolean; code?: string };
      expect(hexRes.success).toBe(false);
      expect(hexRes.code).toBe("VALIDATION_ERROR");

      const badDbRes = (await tools.get("sqlite_integrity_check")?.({
        table: "no_such_db.users",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(badDbRes.success).toBe(false);
      expect(badDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badDbRes.details?.resourceName).toBe("no_such_db");

      const dbAliasRes = (await tools.get("sqlite_integrity_check")?.({
        db: "main",
        limit: 5,
      })) as { success: boolean; integrity?: string };
      expect(dbAliasRes.success).toBe(true);
      expect(dbAliasRes.integrity).toBe("ok");

      const aliasMaxRes = (await tools.get("sqlite_integrity_check")?.({
        alias: "temp",
        max: 3,
      })) as { success: boolean; integrity?: string };
      expect(aliasMaxRes.success).toBe(true);
      expect(aliasMaxRes.integrity).toBe("ok");

      const dotBoundedSchemaRes = (await tools.get("sqlite_integrity_check")?.({
        schema: "main.",
      })) as { success: boolean; code?: string };
      expect(dotBoundedSchemaRes.success).toBe(false);
      expect(dotBoundedSchemaRes.code).toBe("INVALID_IDENTIFIER");

      const leadDotSchemaRes = (await tools.get("sqlite_integrity_check")?.({
        schema: ".main",
      })) as { success: boolean; code?: string };
      expect(leadDotSchemaRes.success).toBe(false);
      expect(leadDotSchemaRes.code).toBe("INVALID_IDENTIFIER");

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_ic",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_ic.aux_tbl (id INTEGER PRIMARY KEY, val TEXT)",
      );

      const auxSchemaAsTargetRes = (await tools.get("sqlite_integrity_check")?.({
        tableName: "aux_ic",
        maxErrors: 5,
      })) as { success: boolean; code?: string };
      expect(auxSchemaAsTargetRes.success).toBe(false);
      expect(auxSchemaAsTargetRes.code).toBe("TABLE_NOT_FOUND");

      const auxSwappedPositionalRes = (await tools.get(
        "sqlite_integrity_check",
      )?.({
        tableName: "aux_ic",
        schema: "aux_tbl",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(auxSwappedPositionalRes.success).toBe(false);
      expect(auxSwappedPositionalRes.code).toBe("DATABASE_NOT_FOUND");
      expect(auxSwappedPositionalRes.details?.resourceName).toBe("aux_tbl");

      const nullFieldsRes = (await tools.get("sqlite_integrity_check")?.({
        tableName: null,
        schema: null,
        maxErrors: null,
      })) as { success: boolean; integrity?: string };
      expect(nullFieldsRes.success).toBe(true);
      expect(nullFieldsRes.integrity).toBe("ok");

      const undefRes = (await tools.get("sqlite_integrity_check")?.(
        undefined,
      )) as { success: boolean; integrity?: string };
      expect(undefRes.success).toBe(true);
      expect(undefRes.integrity).toBe("ok");

      const directTblRes = (await tools.get("sqlite_integrity_check")?.({
        tbl: "aux_tbl",
        schema: "aux_ic",
        maxResults: 5,
      })) as { success: boolean; integrity?: string };
      expect(directTblRes.success).toBe(true);
      expect(directTblRes.integrity).toBe("ok");

      const directBigIntRes = (await tools.get("sqlite_integrity_check")?.({
        tbl: "aux_tbl",
        schema: "aux_ic",
        maxResults: 5n,
      })) as { success: boolean; code?: string };
      expect(directBigIntRes.success).toBe(false);
      expect(directBigIntRes.code).toBe("VALIDATION_ERROR");

      const directSnakeRes = (await tools.get("sqlite_integrity_check")?.({
        table_name: "aux_tbl",
        schema: "aux_ic",
        max_rows: 5,
      })) as { success: boolean; code?: string };
      expect(directSnakeRes.success).toBe(false);
      expect(directSnakeRes.code).toBe("VALIDATION_ERROR");

      const integrityTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_integrity_check");
      const cmCtx = {
        timestamp: new Date(),
        requestId: "test-cm-ic",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      expect(
        await integrityTool?.handler(
          { tableName: "aux_ic", maxErrors: 5 },
          cmCtx as never,
        ),
      ).toMatchObject({ success: true, integrity: "ok" });
      expect(
        await integrityTool?.handler(
          { tableName: "aux_ic", schema: "aux_tbl" },
          cmCtx as never,
        ),
      ).toMatchObject({ success: true, integrity: "ok" });
      expect(
        await integrityTool?.handler(
          { tbl: "aux_tbl", schema: "aux_ic", maxResults: 5n },
          cmCtx as never,
        ),
      ).toMatchObject({ success: true, integrity: "ok" });
      expect(
        await integrityTool?.handler(
          { table_name: "aux_tbl", schema: "aux_ic", max_rows: 5 },
          cmCtx as never,
        ),
      ).toMatchObject({ success: true, integrity: "ok" });

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          integrityCheck: (...args: unknown[]) => Promise<{
            success: boolean;
            integrity?: string;
          }>;
        };
      };
      const cmBigIntRes = await api.admin.integrityCheck(10n);
      expect(cmBigIntRes.success).toBe(true);
      expect(cmBigIntRes.integrity).toBe("ok");

      const cmPosAttachedRes = await api.admin.integrityCheck(
        "aux_ic",
        "aux_tbl",
        { maxErrors: 5 },
      );
      expect(cmPosAttachedRes.success).toBe(true);
      expect(cmPosAttachedRes.integrity).toBe("ok");

      const cmMainTrailingOptsRes = await api.admin.integrityCheck("main", {
        table: ".lead_ic",
        maxErrors: 5,
      });
      expect(cmMainTrailingOptsRes.success).toBe(true);
      expect(cmMainTrailingOptsRes.integrity).toBe("ok");

      const cmConflictTrailingOptsRes = (await api.admin.integrityCheck(
        "aux_ic",
        {
          table: "aux_tbl",
          maxErrors: 5,
        },
      )) as { success: boolean; code?: string };
      expect(cmConflictTrailingOptsRes.success).toBe(false);
      expect(cmConflictTrailingOptsRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_optimize", () => {
    it("should run optimize with default settings (analyze only)", async () => {
      await adapter.executeWriteQuery("CREATE TABLE opt_test (id INTEGER)");

      const result = (await tools.get("sqlite_optimize")?.({})) as {
        success: boolean;
        message: string;
        operations: string[];
        durationMs: number;
      };

      expect(result.success).toBe(true);
      expect(result.operations).toContain("analyzed all");
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("should run optimize with reindex", async () => {
      await adapter.executeWriteQuery("CREATE TABLE reindex_test (id INTEGER)");
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_reindex ON reindex_test(id)",
      );

      const result = (await tools.get("sqlite_optimize")?.({
        reindex: true,
        analyze: true,
      })) as {
        success: boolean;
        operations: string[];
      };

      expect(result.success).toBe(true);
      expect(result.operations).toContain("reindexed all");
      expect(result.operations).toContain("analyzed all");
    });

    it("should optimize specific table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE specific_opt (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_spec ON specific_opt(val)",
      );

      const result = (await tools.get("sqlite_optimize")?.({
        table: "specific_opt",
        reindex: true,
        analyze: true,
      })) as {
        success: boolean;
        operations: string[];
      };

      expect(result.success).toBe(true);
      expect(result.operations).toContain("reindexed specific_opt");
      expect(result.operations).toContain("analyzed specific_opt");
    });

    it("should skip operations when disabled", async () => {
      const result = (await tools.get("sqlite_optimize")?.({
        reindex: false,
        analyze: false,
      })) as {
        success: boolean;
        operations: string[];
        message: string;
      };

      expect(result.success).toBe(true);
      expect(result.operations).toHaveLength(0);
      expect(result.message).toContain("no operations performed");
    });

    it("should support leading-dot and temp dotted tables, schema param, and accurate DATABASE_NOT_FOUND errors", async () => {
      await adapter.executeWriteQuery('CREATE TABLE ".lead_opt" (id INTEGER)');
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "temp_dot.opt" (id INTEGER)',
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_plain_opt (id INTEGER)",
      );

      const leadRes = (await tools.get("sqlite_optimize")?.({
        target: ".lead_opt",
        reindex: true,
        analyze: true,
      })) as { success: boolean; operations: string[] };
      expect(leadRes.success).toBe(true);
      expect(leadRes.operations).toContain("reindexed .lead_opt");

      const tempDotRes = (await tools.get("sqlite_optimize")?.({
        name: "temp_dot.opt",
        reindex: false,
        analyze: false,
      })) as { success: boolean; operations: string[] };
      expect(tempDotRes.success).toBe(true);

      const tempPlainNoOp = (await tools.get("sqlite_optimize")?.({
        table: "temp_plain_opt",
        reindex: false,
        analyze: false,
      })) as { success: boolean; operations: string[] };
      expect(tempPlainNoOp.success).toBe(true);

      const badDbNoOp = (await tools.get("sqlite_optimize")?.({
        table: "no_such_db.users",
        reindex: false,
        analyze: false,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(badDbNoOp.success).toBe(false);
      expect(badDbNoOp.code).toBe("DATABASE_NOT_FOUND");
      expect(badDbNoOp.details?.resourceName).toBe("no_such_db");

      const missingTblReindex = (await tools.get("sqlite_optimize")?.({
        table: "nonexistent_table_xyz",
        reindex: true,
        analyze: true,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(missingTblReindex.success).toBe(false);
      expect(missingTblReindex.code).toBe("TABLE_NOT_FOUND");
      expect(missingTblReindex.details?.resourceName).toBe(
        "nonexistent_table_xyz",
      );

      const schemaReindexRes = (await tools.get("sqlite_optimize")?.({
        schema: "temp",
        reindex: true,
        analyze: true,
      })) as { success: boolean; operations: string[] };
      expect(schemaReindexRes.success).toBe(true);
      expect(schemaReindexRes.operations).toEqual([
        "reindexed temp",
        "analyzed temp",
      ]);

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_opt",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE aux_opt.aux_tbl (id INTEGER PRIMARY KEY, val TEXT)",
      );

      const auxSchemaAsTargetRes = (await tools.get("sqlite_optimize")?.({
        table: "aux_opt",
        reindex: true,
        analyze: true,
      })) as { success: boolean; code?: string };
      expect(auxSchemaAsTargetRes.success).toBe(false);
      expect(auxSchemaAsTargetRes.code).toBe("TABLE_NOT_FOUND");

      const auxSwappedPositionalRes = (await tools.get("sqlite_optimize")?.({
        table: "aux_opt",
        schema: "aux_tbl",
        reindex: true,
        analyze: true,
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(auxSwappedPositionalRes.success).toBe(false);
      expect(auxSwappedPositionalRes.code).toBe("DATABASE_NOT_FOUND");
      expect(auxSwappedPositionalRes.details?.resourceName).toBe("aux_tbl");

      const dotBoundedSchemaRes = (await tools.get("sqlite_optimize")?.({
        schema: "main.",
      })) as { success: boolean; code?: string };
      expect(dotBoundedSchemaRes.success).toBe(false);
      expect(dotBoundedSchemaRes.code).toBe("INVALID_IDENTIFIER");

      const nullFieldsRes = (await tools.get("sqlite_optimize")?.({
        table: null,
        schema: null,
        reindex: null,
        analyze: null,
      })) as { success: boolean; operations: string[] };
      expect(nullFieldsRes.success).toBe(true);
      expect(nullFieldsRes.operations).toContain("analyzed all");

      const undefRes = (await tools.get("sqlite_optimize")?.(undefined)) as {
        success: boolean;
        operations: string[];
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.operations).toContain("analyzed all");

      await adapter.executeWriteQuery(
        "CREATE INDEX aux_opt.idx_aux_tbl ON aux_tbl(val)",
      );
      const indexAliasDirectRes = (await tools.get("sqlite_optimize")?.({
        index: "idx_aux_tbl",
        schema: "aux_opt",
        reindex: true,
        analyze: false,
      })) as { success: boolean; operations: string[] };
      expect(indexAliasDirectRes.success).toBe(true);
      expect(indexAliasDirectRes.operations).toEqual([
        "reindexed aux_opt.idx_aux_tbl",
      ]);

      const directBigIntBoolRes = (await tools.get("sqlite_optimize")?.({
        index: "idx_aux_tbl",
        schema: "aux_opt",
        reindex: 1n,
        analyze: 0n,
      })) as { success: boolean; code?: string };
      expect(directBigIntBoolRes.success).toBe(false);
      expect(directBigIntBoolRes.code).toBe("VALIDATION_ERROR");

      const tblAliasRes = (await tools.get("sqlite_optimize")?.({
        tbl: "aux_tbl",
        schema: "aux_opt",
        reindex: true,
        analyze: false,
      })) as { success: boolean; operations: string[] };
      expect(tblAliasRes.success).toBe(true);
      expect(tblAliasRes.operations).toEqual(["reindexed aux_opt.aux_tbl"]);

      const optimizeTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_optimize");
      const cmOptCtx = {
        timestamp: new Date(),
        requestId: "test-cm-opt",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      expect(
        await optimizeTool?.handler(
          { table: "aux_opt", reindex: true, analyze: true },
          cmOptCtx as never,
        ),
      ).toMatchObject({
        success: true,
        operations: ["reindexed aux_opt", "analyzed aux_opt"],
      });
      expect(
        await optimizeTool?.handler(
          { table: "aux_opt", schema: "aux_tbl", reindex: true, analyze: true },
          cmOptCtx as never,
        ),
      ).toMatchObject({
        success: true,
        operations: ["reindexed aux_opt.aux_tbl", "analyzed aux_opt.aux_tbl"],
      });
      expect(
        await optimizeTool?.handler(
          {
            index: "idx_aux_tbl",
            schema: "aux_opt",
            reindex: 1n,
            analyze: 0n,
          },
          cmOptCtx as never,
        ),
      ).toMatchObject({
        success: true,
        operations: ["reindexed aux_opt.idx_aux_tbl"],
      });
      expect(
        await optimizeTool?.handler(
          {
            table_name: "aux_tbl",
            schema: "aux_opt",
            reindex: "true",
            analyze: "false",
          },
          cmOptCtx as never,
        ),
      ).toMatchObject({
        success: true,
        operations: ["reindexed aux_opt.aux_tbl"],
      });

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          optimize: (...args: unknown[]) => Promise<{
            success: boolean;
            operations: string[];
          }>;
        };
      };
      const cmBigIntRes = await api.admin.optimize(1n);
      expect(cmBigIntRes.success).toBe(true);
      expect(cmBigIntRes.operations).toContain("reindexed all");

      const cmPosAttachedRes = await api.admin.optimize(
        "aux_opt",
        "aux_tbl",
        true,
        false,
      );
      expect(cmPosAttachedRes.success).toBe(true);
      expect(cmPosAttachedRes.operations).toEqual(["reindexed aux_opt.aux_tbl"]);

      const cmMainTrailingOptsRes = await api.admin.optimize("main", {
        table: ".lead_opt",
        reindex: true,
        analyze: false,
      });
      expect(cmMainTrailingOptsRes.success).toBe(true);
      expect(cmMainTrailingOptsRes.operations).toEqual([
        "reindexed main..lead_opt",
      ]);

      const cmConflictTrailingOptsRes = (await api.admin.optimize("aux_opt", {
        table: "aux_tbl",
        reindex: true,
        analyze: false,
      })) as { success: boolean; code?: string };
      expect(cmConflictTrailingOptsRes.success).toBe(false);
      expect(cmConflictTrailingOptsRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_index_stats", () => {
    it("should list all indexes", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE idx_test (id INTEGER, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_name ON idx_test(name)",
      );
      await adapter.executeWriteQuery(
        "CREATE UNIQUE INDEX idx_unique ON idx_test(id)",
      );

      const result = (await tools.get("sqlite_index_stats")?.({
        excludeSystemIndexes: false,
      })) as {
        success: boolean;
        indexes: {
          name: string;
          table: string;
          unique: boolean;
          columns: { name: string }[];
        }[];
      };

      expect(result.success).toBe(true);

      const names = result.indexes.map((i) => i.name);
      expect(names).toContain("idx_name");
      expect(names).toContain("idx_unique");

      const uniqueIdx = result.indexes.find((i) => i.name === "idx_unique");
      expect(uniqueIdx?.unique).toBe(true);
    });

    it("should filter by table", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE table1 (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery("CREATE TABLE table2 (id INTEGER)");
      await adapter.executeWriteQuery("CREATE INDEX idx_t1 ON table1(val)");
      await adapter.executeWriteQuery("CREATE INDEX idx_t2 ON table2(id)");

      const result = (await tools.get("sqlite_index_stats")?.({
        table: "table1",
        excludeSystemIndexes: false,
      })) as {
        success: boolean;
        indexes: { name: string; table: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.indexes.every((i) => i.table === "table1")).toBe(true);
      expect(result.indexes.map((i) => i.name)).toContain("idx_t1");
      expect(result.indexes.map((i) => i.name)).not.toContain("idx_t2");
    });

    it("should exclude system indexes by default", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE sys_test (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_valid ON sys_test(val)",
      );
      // Simulate a SpatiaLite index name
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_spatial_ref_sys_test ON sys_test(id)",
      );

      const result = (await tools.get("sqlite_index_stats")?.({})) as {
        success: boolean;
        indexes: { name: string }[];
      };

      expect(result.success).toBe(true);
      const names = result.indexes.map((i) => i.name);
      expect(names).toContain("idx_valid");
      expect(names).not.toContain("idx_spatial_ref_sys_test");
    });

    it("should isolate cross-schema tables and indexes with identical names and support parameter aliases", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_tbl (a INTEGER, b TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX same_idx ON shadow_tbl(a)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_tbl (x TEXT, y INTEGER)",
      );
      await adapter.executeWriteQuery(
        "CREATE UNIQUE INDEX temp.same_idx ON shadow_tbl(x) WHERE y > 0",
      );

      // Query main shadow_tbl via tableName alias and schema="main"
      const mainRes = (await tools.get("sqlite_index_stats")?.({
        tableName: "shadow_tbl",
        schema: "main",
      })) as {
        success: boolean;
        indexes: {
          name: string;
          table: string;
          unique: boolean;
          partial: boolean;
          columns: { name: string }[];
        }[];
      };
      expect(mainRes.success).toBe(true);
      expect(mainRes.indexes).toHaveLength(1);
      expect(mainRes.indexes[0]?.unique).toBe(false);
      expect(mainRes.indexes[0]?.partial).toBe(false);
      expect(mainRes.indexes[0]?.columns.map((c) => c.name)).toEqual(["a"]);

      // Query temp shadow_tbl via target alias and database="temp"
      const tempRes = (await tools.get("sqlite_index_stats")?.({
        target: "shadow_tbl",
        database: "temp",
      })) as {
        success: boolean;
        indexes: {
          name: string;
          table: string;
          unique: boolean;
          partial: boolean;
          columns: { name: string }[];
        }[];
      };
      expect(tempRes.success).toBe(true);
      expect(tempRes.indexes).toHaveLength(1);
      expect(tempRes.indexes[0]?.unique).toBe(true);
      expect(tempRes.indexes[0]?.partial).toBe(true);
      expect(tempRes.indexes[0]?.columns.map((c) => c.name)).toEqual(["x"]);

      // Unknown schema returns DATABASE_NOT_FOUND
      const badSchemaRes = (await tools.get("sqlite_index_stats")?.({
        schema: "no_such_schema",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(badSchemaRes.success).toBe(false);
      expect(badSchemaRes.code).toBe("DATABASE_NOT_FOUND");
      expect(badSchemaRes.details?.resourceName).toBe("no_such_schema");

      // Unquoted dot-bounded schema returns INVALID_IDENTIFIER
      const dotSchemaRes = (await tools.get("sqlite_index_stats")?.({
        schema: "main.",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(dotSchemaRes.success).toBe(false);
      expect(dotSchemaRes.code).toBe("INVALID_IDENTIFIER");

      // WITHOUT ROWID table includes PK autoindex when includeSystemIndexes: true
      await adapter.executeWriteQuery(
        "CREATE TABLE without_rowid_idx (id TEXT PRIMARY KEY, val TEXT) WITHOUT ROWID",
      );
      const wrRes = (await tools.get("sqlite_index_stats")?.({
        table: "without_rowid_idx",
        includeSystemIndexes: true,
      })) as {
        success: boolean;
        indexes: { name: string; unique: boolean; columns: { name: string }[] }[];
      };
      expect(wrRes.success).toBe(true);
      expect(wrRes.indexes).toHaveLength(1);
      expect(wrRes.indexes[0]?.name).toBe("sqlite_autoindex_without_rowid_idx_1");
      expect(wrRes.indexes[0]?.unique).toBe(true);
      expect(wrRes.indexes[0]?.columns.map((c) => c.name)).toEqual(["id"]);

      // WITHOUT ROWID PK autoindex is also included when table is omitted and includeSystemIndexes: true
      const wrAllRes = (await tools.get("sqlite_index_stats")?.({
        schema: "main",
        includeSystemIndexes: true,
      })) as {
        success: boolean;
        indexes: { name: string; table: string }[];
      };
      expect(wrAllRes.success).toBe(true);
      expect(
        wrAllRes.indexes.some(
          (i) =>
            i.name === "sqlite_autoindex_without_rowid_idx_1" &&
            i.table === "without_rowid_idx",
        ),
      ).toBe(true);

      // Attached database: swapped (schema, table) and single-argument attached DB name
      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_idx_db",
      });
      try {
        await adapter.executeWriteQuery(
          "CREATE TABLE aux_idx_db.aux_items (id INTEGER PRIMARY KEY, code TEXT)",
        );
        await adapter.executeWriteQuery(
          "CREATE UNIQUE INDEX aux_idx_db.idx_aux_code ON aux_items(code)",
        );

        const swappedDirectRes = (await tools.get("sqlite_index_stats")?.({
          table: "aux_idx_db",
          schema: "aux_items",
        })) as {
          success: boolean;
          code?: string;
        };
        expect(swappedDirectRes.success).toBe(false);
        expect(swappedDirectRes.code).toBe("DATABASE_NOT_FOUND");

        const singleAttachedDirectRes = (await tools.get("sqlite_index_stats")?.({
          table: "aux_idx_db",
        })) as {
          success: boolean;
          code?: string;
        };
        expect(singleAttachedDirectRes.success).toBe(false);
        expect(singleAttachedDirectRes.code).toBe("TABLE_NOT_FOUND");

        const indexStatsTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_index_stats");
        const cmIdxCtx = {
          timestamp: new Date(),
          requestId: "test-cm-idx",
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        };

        const swappedRes = (await indexStatsTool?.handler(
          {
            table: "aux_idx_db",
            schema: "aux_items",
          },
          cmIdxCtx as never,
        )) as {
          success: boolean;
          indexes: { schema: string; name: string; table: string; unique: boolean }[];
        };
        expect(swappedRes.success).toBe(true);
        expect(swappedRes.indexes).toHaveLength(1);
        expect(swappedRes.indexes[0]).toMatchObject({
          schema: "aux_idx_db",
          name: "idx_aux_code",
          table: "aux_items",
          unique: true,
        });

        const singleAttachedRes = (await indexStatsTool?.handler(
          {
            table: "aux_idx_db",
          },
          cmIdxCtx as never,
        )) as {
          success: boolean;
          indexes: { schema: string; name: string; table: string }[];
        };
        expect(singleAttachedRes.success).toBe(true);
        expect(singleAttachedRes.indexes).toHaveLength(1);
        expect(singleAttachedRes.indexes[0]?.schema).toBe("aux_idx_db");
        expect(singleAttachedRes.indexes[0]?.name).toBe("idx_aux_code");

        const snakeCmRes = (await indexStatsTool?.handler(
          {
            table_name: "aux_items",
            schema: "aux_idx_db",
            exclude_system_indexes: "false",
          },
          cmIdxCtx as never,
        )) as {
          success: boolean;
          indexes: { schema: string; name: string; table: string }[];
        };
        expect(snakeCmRes.success).toBe(true);
        expect(snakeCmRes.indexes).toHaveLength(1);
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_idx_db" });
      }
    });
  });

  describe("sqlite_pragma_compile_options", () => {
    it("should return compile options", async () => {
      const result = (await tools.get("sqlite_pragma_compile_options")?.(
        {},
      )) as {
        success: boolean;
        options: string[];
      };

      expect(result.success).toBe(true);
      expect(Array.isArray(result.options)).toBe(true);
      expect(result.options.length).toBeGreaterThan(0);
    });

    it("should filter options by substring", async () => {
      const result = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: "ENABLE",
      })) as {
        success: boolean;
        options: string[];
      };

      expect(result.success).toBe(true);
      // All options should contain "ENABLE" (case-insensitive)
      for (const opt of result.options) {
        expect(opt.toUpperCase()).toContain("ENABLE");
      }
    });

    it("should filter case-insensitively", async () => {
      const resultLower = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: "enable",
      })) as { options: string[] };

      const resultUpper = (await tools.get("sqlite_pragma_compile_options")?.({
        filter: "ENABLE",
      })) as { options: string[] };

      expect(resultLower.options).toEqual(resultUpper.options);
    });
  });

  describe("sqlite_pragma_database_list", () => {
    it("should list attached databases", async () => {
      const result = (await tools.get("sqlite_pragma_database_list")?.({})) as {
        success: boolean;
        databases: { seq: number; name: string; file: string }[];
      };

      expect(result.success).toBe(true);
      expect(Array.isArray(result.databases)).toBe(true);
      // Should have at least the main database
      expect(result.databases.length).toBeGreaterThan(0);
      expect(result.databases[0].name).toBe("main");

      // Should also accept undefined input directly and reject null or unknown keys
      const undefRes = (await tools.get("sqlite_pragma_database_list")?.(
        undefined,
      )) as { success: boolean };
      expect(undefRes.success).toBe(true);

      const nullRes = (await tools.get("sqlite_pragma_database_list")?.(
        null,
      )) as { success: boolean; code?: string };
      expect(nullRes.success).toBe(false);
      expect(nullRes.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_pragma_optimize", () => {
    it("should run PRAGMA optimize", async () => {
      await adapter.executeWriteQuery("CREATE TABLE prag_opt (id INTEGER)");

      const result = (await tools.get("sqlite_pragma_optimize")?.({})) as {
        success: boolean;
        message: string;
        durationMs: number;
      };

      expect(result.success).toBe(true);
      expect(result.message).toBe("Database optimized");
      expect(result.durationMs).toBeGreaterThanOrEqual(0);
    });

    it("should accept optimization mask", async () => {
      const result = (await tools.get("sqlite_pragma_optimize")?.({
        mask: 0xfffe,
      })) as {
        success: boolean;
        durationMs: number;
      };

      expect(result.success).toBe(true);
    });

    it("should accept schema parameter and reject nonexistent database", async () => {
      const mainRes = (await tools.get("sqlite_pragma_optimize")?.({
        mask: 1,
        schema: "main",
      })) as {
        success: boolean;
        message: string;
        queries?: string[];
      };
      expect(mainRes.success).toBe(true);
      expect(mainRes.message).toBe("Optimization analysis complete");
      expect(Array.isArray(mainRes.queries)).toBe(true);

      const missingRes = (await tools.get("sqlite_pragma_optimize")?.({
        mask: 1,
        database: "no_such_db",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
        details?: { resourceName?: string };
      };
      expect(missingRes.success).toBe(false);
      expect(missingRes.code).toBe("DATABASE_NOT_FOUND");
      expect(missingRes.category).toBe("resource");
      expect(missingRes.details?.resourceName).toBe("no_such_db");

      const nullFieldsRes = (await tools.get("sqlite_pragma_optimize")?.({
        mask: null,
        schema: null,
      })) as { success: boolean; message: string };
      expect(nullFieldsRes.success).toBe(true);
      expect(nullFieldsRes.message).toBe("Database optimized");

      const undefRes = (await tools.get("sqlite_pragma_optimize")?.(
        undefined,
      )) as { success: boolean; message: string };
      expect(undefRes.success).toBe(true);
      expect(undefRes.message).toBe("Database optimized");

      const directBigIntRes = (await tools.get("sqlite_pragma_optimize")?.({
        mask: 1n,
        db: "main",
      })) as { success: boolean; code?: string };
      expect(directBigIntRes.success).toBe(false);
      expect(directBigIntRes.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-pragma-opt-cm",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          pragmaOptimize: (params: unknown) => Promise<{
            success: boolean;
            queries?: string[];
          }>;
        };
      };
      const bigIntRes = await api.admin.pragmaOptimize({
        mask: 1n,
        db: "main",
      });
      expect(bigIntRes.success).toBe(true);
      expect(Array.isArray(bigIntRes.queries)).toBe(true);
    });
  });

  describe("sqlite_pragma_settings", () => {
    it("should read a PRAGMA value", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "cache_size",
      })) as {
        success: boolean;
        pragma: string;
        value: unknown;
      };

      expect(result.success).toBe(true);
      expect(result.pragma).toBe("cache_size");
      expect(result.value).toBeDefined();
    });

    it("should support schema parameter, parameter aliases, and balanced outer quotes", async () => {
      const aliasRes = (await tools.get("sqlite_pragma_settings")?.({
        name: '"journal_mode"',
        database: '"temp"',
      })) as {
        success: boolean;
        pragma: string;
        value: string;
      };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.pragma).toBe("temp.journal_mode");
      expect(typeof aliasRes.value).toBe("string");

      const fnListRes = (await tools.get("sqlite_pragma_settings")?.({
        setting: "function_list",
      })) as {
        success: boolean;
        value: { name: string; builtin?: number }[];
      };
      expect(fnListRes.success).toBe(true);
      expect(Array.isArray(fnListRes.value)).toBe(true);
      const names = fnListRes.value.map((r) => r.name.toLowerCase());
      expect(new Set(names).size).toBe(names.length);

      const missingDbRes = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "no_such_db.key",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };
      expect(missingDbRes.success).toBe(false);
      expect(missingDbRes.code).toBe("DATABASE_NOT_FOUND");
      expect(missingDbRes.category).toBe("resource");

      const nullOptRes = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "journal_mode",
        value: null,
        schema: null,
      })) as { success: boolean; pragma: string };
      expect(nullOptRes.success).toBe(true);
      expect(nullOptRes.pragma).toBe("journal_mode");

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_ps",
      });
      try {
        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: "test",
          scopes: ["read", "write", "admin"],
        }).createSandboxBindings() as {
          admin: {
            pragmaSettings: (...args: unknown[]) => Promise<{
              success: boolean;
              pragma?: string;
              value?: unknown;
              newValue?: unknown;
            }>;
          };
        };

        const trailingOptsRes = await api.admin.pragmaSettings("journal_mode", {
          schema: "main",
        });
        expect(trailingOptsRes.success).toBe(true);
        expect(trailingOptsRes.pragma).toBe("main.journal_mode");

        const posAttached1 = await api.admin.pragmaSettings(
          "page_count",
          "aux_ps",
        );
        expect(posAttached1.success).toBe(true);
        expect(posAttached1.pragma).toBe("aux_ps.page_count");

        const posAttached2 = await api.admin.pragmaSettings(
          "aux_ps",
          "page_count",
        );
        expect(posAttached2.success).toBe(true);
        expect(posAttached2.pragma).toBe("aux_ps.page_count");

        const posAttachedWrite = await api.admin.pragmaSettings(
          "aux_ps",
          "cache_size",
          -1000n,
        );
        expect(posAttachedWrite.success).toBe(true);
        expect(posAttachedWrite.pragma).toBe("aux_ps.cache_size");
        expect(posAttachedWrite.newValue).toBe(-1000);
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_ps" });
      }
    });

    it("should reject invalid PRAGMA names", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "DROP TABLE; --",
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should reject PRAGMA names with special characters", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "cache-size",
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toBe("Invalid PRAGMA name");
    });

    it("should return structured error for nonexistent pragma", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "nonexistent_pragma_xyz",
      })) as { success: boolean; error: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("Unknown or write-only PRAGMA");
      expect(result.error).toContain("nonexistent_pragma_xyz");
    });
  });

  describe("sqlite_pragma_table_info", () => {
    it("should return column information", async () => {
      await adapter.executeWriteQuery(`
        CREATE TABLE info_test (
          id INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          email TEXT,
          score REAL DEFAULT 0.0
        )
      `);

      const result = (await tools.get("sqlite_pragma_table_info")?.({
        table: "info_test",
      })) as {
        success: boolean;
        table: string;
        columns: {
          cid: number;
          name: string;
          type: string;
          notNull: boolean;
          defaultValue: unknown;
          pk: number;
        }[];
      };

      expect(result.success).toBe(true);
      expect(result.table).toBe("info_test");
      expect(result.columns).toHaveLength(4);

      const idCol = result.columns.find((c) => c.name === "id");
      expect(idCol?.type).toBe("INTEGER");
      expect(idCol?.pk).toBe(1);

      const nameCol = result.columns.find((c) => c.name === "name");
      expect(nameCol?.notNull).toBe(true);

      const scoreCol = result.columns.find((c) => c.name === "score");
      expect(scoreCol?.defaultValue).toBe("0.0");
    });

    it("should support tableName alias, schema parameter, and dotted table names", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, label TEXT)',
      );

      const aliasRes = (await tools.get("sqlite_pragma_table_info")?.({
        tableName: "dot.table",
        schema: "main",
      })) as {
        success: boolean;
        columns: { name: string }[];
      };

      expect(aliasRes.success).toBe(true);
      expect(aliasRes.columns.map((c) => c.name)).toEqual(["id", "label"]);

      const unquotedRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "dot.table",
      })) as {
        success: boolean;
        columns: { name: string }[];
      };

      expect(unquotedRes.success).toBe(true);
      expect(unquotedRes.columns).toHaveLength(2);
    });

    it("should reject table names containing null bytes or control characters", async () => {
      const res = (await tools.get("sqlite_pragma_table_info")?.({
        table: "users\x00evil",
      })) as {
        success: boolean;
        code?: string;
        category?: string;
      };

      expect(res.success).toBe(false);
      expect(res.code).toBe("INVALID_IDENTIFIER");
      expect(res.category).toBe("validation");
    });

    it("should support leading-dot tables, temp dotted tables, target/name/database aliases, quoted schemas, and redundant schema prefixes", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE ".lead_ti" (id INTEGER PRIMARY KEY, label TEXT)',
      );
      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "temp.dot.ti" (id INTEGER PRIMARY KEY, val TEXT)',
      );

      const leadRes = (await tools.get("sqlite_pragma_table_info")?.({
        target: ".lead_ti",
      })) as { success: boolean; columns: { name: string }[] };
      expect(leadRes.success).toBe(true);
      expect(leadRes.columns.map((c) => c.name)).toEqual(["id", "label"]);

      const tempDotRes = (await tools.get("sqlite_pragma_table_info")?.({
        name: "temp.dot.ti",
      })) as { success: boolean; columns: { name: string }[] };
      expect(tempDotRes.success).toBe(true);
      expect(tempDotRes.columns.map((c) => c.name)).toEqual(["id", "val"]);

      const quotedSchemaRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "main..lead_ti",
        database: '"main"',
      })) as { success: boolean; columns: { name: string }[] };
      expect(quotedSchemaRes.success).toBe(true);
      expect(quotedSchemaRes.columns.map((c) => c.name)).toEqual(["id", "label"]);

      const emptySchemaRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: ".lead_ti",
        schema: '""',
      })) as { success: boolean; code?: string };
      expect(emptySchemaRes.success).toBe(false);
      expect(emptySchemaRes.code).toBe("INVALID_IDENTIFIER");

      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE gen_cols_ti (id INTEGER PRIMARY KEY, a INT NOT NULL, b INT GENERATED ALWAYS AS (a * 2) STORED, c TEXT GENERATED ALWAYS AS ('v_' || a) VIRTUAL)",
      );
      const genRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "gen_cols_ti",
        db: "temp",
      })) as {
        success: boolean;
        columns: { name: string; type: string }[];
      };
      expect(genRes.success).toBe(true);
      expect(genRes.columns.map((c) => c.name)).toEqual(["id", "a", "b", "c"]);

      const aliasSchemaRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: ".lead_ti",
        alias: "main",
      })) as { success: boolean; columns: { name: string }[] };
      expect(aliasSchemaRes.success).toBe(true);
      expect(aliasSchemaRes.columns.map((c) => c.name)).toEqual(["id", "label"]);

      await tools.get("sqlite_attach_database")?.({
        path: ":memory:",
        alias: "aux_ti",
      });
      const tableInfoTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_pragma_table_info");
      const cmTiCtx = {
        timestamp: new Date(),
        requestId: "test-cm-ti",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };
      try {
        await adapter.executeWriteQuery(
          'CREATE TABLE aux_ti."dot.ti" (id INTEGER PRIMARY KEY, ext_col TEXT)',
        );
        const swappedDirectDotErr = (await tools.get(
          "sqlite_pragma_table_info",
        )?.({
          table: "aux_ti",
          schema: "dot.ti",
        })) as { success: boolean; code?: string };
        expect(swappedDirectDotErr.success).toBe(false);
        expect(swappedDirectDotErr.code).toBe("INVALID_IDENTIFIER");

        const swappedDirectMissingErr = (await tools.get(
          "sqlite_pragma_table_info",
        )?.({
          table: "aux_ti",
          schema: "missing_in_aux",
        })) as { success: boolean; code?: string };
        expect(swappedDirectMissingErr.success).toBe(false);
        expect(swappedDirectMissingErr.code).toBe("DATABASE_NOT_FOUND");

        const swappedRes = (await tableInfoTool?.handler(
          {
            table: "aux_ti",
            schema: "dot.ti",
          },
          cmTiCtx as never,
        )) as {
          success: boolean;
          table: string;
          columns: { name: string }[];
        };
        expect(swappedRes.success).toBe(true);
        expect(swappedRes.table).toBe("dot.ti");
        expect(swappedRes.columns.map((c) => c.name)).toEqual(["id", "ext_col"]);

        const swappedMissingRes = (await tableInfoTool?.handler(
          {
            table: "aux_ti",
            schema: "missing_in_aux",
          },
          cmTiCtx as never,
        )) as {
          success: boolean;
          code?: string;
          details?: { resourceName?: string };
        };
        expect(swappedMissingRes.success).toBe(false);
        expect(swappedMissingRes.code).toBe("TABLE_NOT_FOUND");
        expect(swappedMissingRes.details?.resourceName).toBe("missing_in_aux");
      } finally {
        await tools.get("sqlite_detach_database")?.({ alias: "aux_ti" });
      }

      const tblAliasDirectErr = (await tools.get(
        "sqlite_pragma_table_info",
      )?.({
        tbl: ".lead_ti",
        schema: null,
        table_name: null,
        tableName: "",
        db: "   ",
      })) as { success: boolean; code?: string };
      expect(tblAliasDirectErr.success).toBe(false);
      expect(tblAliasDirectErr.code).toBe("VALIDATION_ERROR");

      const tblAliasNullSchemaRes = (await tableInfoTool?.handler(
        {
          tbl: ".lead_ti",
          schema: null,
          table_name: null,
          tableName: "",
          db: "   ",
        },
        cmTiCtx as never,
      )) as { success: boolean; columns: { name: string }[] };
      expect(tblAliasNullSchemaRes.success).toBe(true);
      expect(tblAliasNullSchemaRes.columns.map((c) => c.name)).toEqual([
        "id",
        "label",
      ]);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-dbstat-cm",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          dbstat: (...args: unknown[]) => Promise<{
            success: boolean;
            summarized?: boolean;
            stats?: Record<string, unknown>[];
            objects?: { name: string }[];
          }>;
        };
      };
      const cmQuotedBoolNum = await api.admin.dbstat(".lead_ti", '"false"', '"5"');
      expect(cmQuotedBoolNum.success).toBe(true);
      expect(Array.isArray(cmQuotedBoolNum.stats)).toBe(true);
    });
  });

  describe("sqlite_backup", () => {
    it("should enforce sandbox boundary on unauthorized backup path", async () => {
      const uniquePath = `/tmp/backup_${Date.now()}.db`;
      const result = (await tools.get("sqlite_backup")?.({
        targetPath: uniquePath,
      })) as {
        success: boolean;
        path?: string;
        error?: string;
        code?: string;
      };

      expect(result.success).toBe(false);
      expect(typeof result.error).toBe("string");
    });
  });

  describe("audit schemas dual-contract boundary", () => {
    it("accepts null/string inputs in registration schemas while validation schemas reject them", async () => {
      const {
        AuditListBackupsSchema,
        AuditListBackupsValidationSchema,
        AuditRestoreBackupSchema,
        AuditRestoreBackupValidationSchema,
        AuditSearchSchema,
        AuditSearchValidationSchema,
      } = await import("../../../../src/adapters/sqlite/schemas/admin/audit.js");

      expect(
        AuditListBackupsSchema.safeParse({ limit: null, offset: null }).success,
      ).toBe(true);
      expect(
        AuditListBackupsValidationSchema.safeParse({ limit: null }).success,
      ).toBe(false);
      expect(
        AuditListBackupsValidationSchema.safeParse({ offset: null }).success,
      ).toBe(false);

      expect(
        AuditRestoreBackupSchema.safeParse({
          filename: "snap.db",
          dryRun: "true",
        }).success,
      ).toBe(true);
      expect(
        AuditRestoreBackupValidationSchema.safeParse({
          filename: "snap.db",
          dryRun: "true",
        }).success,
      ).toBe(false);
      expect(
        AuditRestoreBackupValidationSchema.safeParse({
          filename: "snap.db",
          dry_run: "false",
        }).success,
      ).toBe(false);

      expect(
        AuditSearchSchema.safeParse({ success: "true", limit: null }).success,
      ).toBe(true);
      expect(
        AuditSearchValidationSchema.safeParse({ success: "true" }).success,
      ).toBe(false);
      expect(
        AuditSearchValidationSchema.safeParse({ limit: null }).success,
      ).toBe(false);
    });
  });

  describe("sqlite_restore", () => {
    it("should handle restore request", async () => {
      // Create a table first
      await adapter.executeWriteQuery("CREATE TABLE restore_test (id INTEGER)");

      const result = (await tools.get("sqlite_restore")?.({
        sourcePath: "/tmp/nonexistent.db",
      })) as {
        success: boolean;
        error?: string;
        wasmLimitation?: boolean;
      };

      expect(result.success).toBe(false);
      expect(typeof result.error).toBe("string");
    });
  });

  describe("sqlite_verify_backup", () => {
    it("should handle verify backup request", async () => {
      const result = (await tools.get("sqlite_verify_backup")?.({
        backupPath: "/this/path/definitely/does/not/exist/backup.db",
      })) as {
        success: boolean;
        message?: string;
        wasmLimitation?: boolean;
      };

      // Should return structured error (not throw) — WASM limitation or file not found
      expect(result.success).toBe(false);
    });
  });

  describe("sqlite_pragma_table_info edge cases", () => {
    it("should return false if table does not exist or has no columns", async () => {
      const result = (await tools.get("sqlite_pragma_table_info")?.({
        table: "nonexistent_table_xyz",
      })) as { success: boolean; error: string; code?: string };

      expect(result.success).toBe(false);
      expect(result.code).toBe("TABLE_NOT_FOUND");
      expect(result.error).toContain("not found or has no columns");
    });

    it("should return DATABASE_NOT_FOUND when schema does not exist", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE IF NOT EXISTS info_edge_test (id INTEGER PRIMARY KEY)",
      );

      const explicitSchemaRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "info_edge_test",
        schema: "no_such_db",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(explicitSchemaRes.success).toBe(false);
      expect(explicitSchemaRes.code).toBe("DATABASE_NOT_FOUND");
      expect(explicitSchemaRes.details?.resourceType).toBe("database");
      expect(explicitSchemaRes.details?.resourceName).toBe("no_such_db");

      const prefixedTableRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "no_such_db.info_edge_test",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(prefixedTableRes.success).toBe(false);
      expect(prefixedTableRes.code).toBe("DATABASE_NOT_FOUND");
      expect(prefixedTableRes.details?.resourceName).toBe("no_such_db");

      const swappedDirectRes = (await tools.get("sqlite_pragma_table_info")?.({
        table: "no_such_db",
        schema: "info_edge_test",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(swappedDirectRes.success).toBe(false);
      expect(swappedDirectRes.code).toBe("DATABASE_NOT_FOUND");
      expect(swappedDirectRes.details?.resourceName).toBe("info_edge_test");

      const tableInfoTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_pragma_table_info");
      const swappedSchemaRes = (await tableInfoTool?.handler(
        {
          table: "no_such_db",
          schema: "info_edge_test",
        },
        {
          timestamp: new Date(),
          requestId: "test-cm-ti-edge",
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never,
      )) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(swappedSchemaRes.success).toBe(false);
      expect(swappedSchemaRes.code).toBe("DATABASE_NOT_FOUND");
      expect(swappedSchemaRes.details?.resourceName).toBe("no_such_db");
    });
  });

  describe("sqlite_attach_database and sqlite_detach_database", () => {
    it("should reject attaching as main or temp", async () => {
      const resultMain = (await tools.get("sqlite_attach_database")?.({
        filepath: "some.db",
        alias: "main",
      })) as { success: boolean; error: string };
      expect(resultMain.success).toBe(false);
      expect(resultMain.error).toContain("reserved alias");

      const resultTemp = (await tools.get("sqlite_attach_database")?.({
        filepath: "some.db",
        alias: "temp",
      })) as { success: boolean; error: string };
      expect(resultTemp.success).toBe(false);
    });

    it("should reject detaching main or temp", async () => {
      const resultMain = (await tools.get("sqlite_detach_database")?.({
        alias: "main",
      })) as { success: boolean; error: string };
      expect(resultMain.success).toBe(false);
      expect(resultMain.error).toContain("reserved schema");
    });

    it("should support parameter aliases, whitespace-trimmed, and outer-quoted aliases and filepaths for :memory: and temp attach/detach", async () => {
      const attachRes = (await tools.get("sqlite_attach_database")?.({
        filePath: ":memory:",
        schema: "  mem_test  ",
      })) as { success: boolean; alias?: string };
      expect(attachRes.success).toBe(true);
      expect(attachRes.alias).toBe("mem_test");

      // Duplicate attach should enrich DATABASE_ALREADY_ATTACHED resourceName
      const dupRes = (await tools.get("sqlite_attach_database")?.({
        filepath: ":memory:",
        alias: "mem_test",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceType?: string; resourceName?: string };
      };
      expect(dupRes.success).toBe(false);
      expect(dupRes.code).toBe("DATABASE_ALREADY_ATTACHED");
      expect(dupRes.details?.resourceType).toBe("database");
      expect(dupRes.details?.resourceName).toBe("mem_test");

      const detachRes = (await tools.get("sqlite_detach_database")?.({
        database: "  mem_test  ",
      })) as { success: boolean; alias?: string };
      expect(detachRes.success).toBe(true);
      expect(detachRes.alias).toBe("mem_test");

      const attachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_attach_database");
      const detachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_detach_database");
      const cmCtx = {
        timestamp: new Date(),
        requestId: "test-cm-attach-detach",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      // Direct MCP rejects Code-Mode-only quote stripping, blank canonical overrides, and shared filepath on detach
      const directQuotedAttach = (await tools.get("sqlite_attach_database")?.({
        targetPath: "':memory:'",
        db: '"quoted_mem"',
      })) as { success: boolean; code?: string };
      expect(directQuotedAttach.success).toBe(false);
      expect(directQuotedAttach.code).toBe("VALIDATION_ERROR");

      const directQuotedFilepathOnly = (await tools.get(
        "sqlite_attach_database",
      )?.({
        filepath: "':memory:'",
        alias: "direct_qfp",
      })) as { success: boolean; code?: string };
      expect(directQuotedFilepathOnly.success).toBe(false);
      expect(directQuotedFilepathOnly.code).toBe("SECURITY_ERROR");

      const directQuotedTempOnly = (await tools.get(
        "sqlite_attach_database",
      )?.({
        filepath: "''",
        alias: "direct_qtmp",
      })) as { success: boolean; code?: string };
      expect(directQuotedTempOnly.success).toBe(false);
      expect(directQuotedTempOnly.code).toBe("SECURITY_ERROR");

      const directDetachWithFilepath = (await tools.get(
        "sqlite_detach_database",
      )?.({
        filepath: ":memory:",
        target: "mem_test",
      })) as { success: boolean; code?: string };
      expect(directDetachWithFilepath.success).toBe(false);
      expect(directDetachWithFilepath.code).toBe("VALIDATION_ERROR");

      // Code Mode retains outer-quoted values, outer-quoted empty temp DB ("''"), and shared { filepath, alias } detach objects
      const quotedAttachRes = (await attachTool?.handler(
        {
          targetPath: "':memory:'",
          db: '"quoted_mem"',
        },
        cmCtx as never,
      )) as { success: boolean; alias?: string };
      expect(quotedAttachRes.success).toBe(true);
      expect(quotedAttachRes.alias).toBe("quoted_mem");

      const quotedDetachRes = (await detachTool?.handler(
        {
          filepath: ":memory:",
          target: "[quoted_mem]",
        },
        cmCtx as never,
      )) as { success: boolean; alias?: string };
      expect(quotedDetachRes.success).toBe(true);
      expect(quotedDetachRes.alias).toBe("quoted_mem");

      const quotedTempAttachRes = (await attachTool?.handler(
        {
          filepath: "''",
          alias: "temp_quoted_db",
        },
        cmCtx as never,
      )) as { success: boolean; alias?: string };
      expect(quotedTempAttachRes.success).toBe(true);
      expect(quotedTempAttachRes.alias).toBe("temp_quoted_db");

      await tools.get("sqlite_detach_database")?.({
        alias: "temp_quoted_db",
      });

      // Whitespace-only filepath ("   ") should fail validation instead of attaching unnamed temp DB
      const whitespaceFilepathRes = (await tools.get("sqlite_attach_database")?.({
        filepath: "   ",
        alias: "ws_db",
      })) as { success: boolean; code?: string };
      expect(whitespaceFilepathRes.success).toBe(false);
      expect(whitespaceFilepathRes.code).toBe("VALIDATION_ERROR");

      const fileAliasAttachRes = (await tools.get("sqlite_attach_database")?.({
        file: ":memory:",
        name: "file_alias_mem",
        file_path: null,
      })) as { success: boolean; alias?: string };
      expect(fileAliasAttachRes.success).toBe(true);
      expect(fileAliasAttachRes.alias).toBe("file_alias_mem");

      const fileAliasDetachRes = (await tools.get("sqlite_detach_database")?.({
        name: "file_alias_mem",
      })) as { success: boolean; alias?: string };
      expect(fileAliasDetachRes.success).toBe(true);
      expect(fileAliasDetachRes.alias).toBe("file_alias_mem");
    });

    it("should reject non-database file extensions (.sql, .csv) and non-existent database files without overwriting file resourceName", async () => {
      const origGetAllowedIoRoots = adapter.getAllowedIoRoots.bind(adapter);
      adapter.getAllowedIoRoots = () => [process.cwd()];
      try {
        const csvRes = (await tools.get("sqlite_attach_database")?.({
          filepath: "some_data.csv",
          alias: "csv_db",
        })) as { success: boolean; code?: string; error?: string };
        expect(csvRes.success).toBe(false);
        expect(csvRes.code).toBe("INVALID_DATABASE_FILE");

        const missingRes = (await tools.get("sqlite_attach_database")?.({
          filepath: "nonexistent_attach_target_xyz.db",
          name: "missing_db",
        })) as {
          success: boolean;
          code?: string;
          error?: string;
          details?: { resourceType?: string; resourceName?: string };
        };
        expect(missingRes.success).toBe(false);
        expect(missingRes.code).toBe("FILE_NOT_FOUND");
        expect(missingRes.details?.resourceType).toBe("file");
        expect(missingRes.details?.resourceName).toContain(
          "nonexistent_attach_target_xyz.db",
        );
      } finally {
        adapter.getAllowedIoRoots = origGetAllowedIoRoots;
      }
    });

    it("should return DATABASE_NOT_FOUND with alias as resourceName when detaching unknown database (and gate quoted unquoting to Code Mode)", async () => {
      const directQuotedRes = (await tools.get("sqlite_detach_database")?.({
        alias: '  "ghost_db"  ',
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directQuotedRes.success).toBe(false);
      expect(directQuotedRes.code).toBe("VALIDATION_ERROR");

      const directTrimmedRes = (await tools.get("sqlite_detach_database")?.({
        alias: "  ghost_db  ",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(directTrimmedRes.success).toBe(false);
      expect(directTrimmedRes.code).toBe("DATABASE_NOT_FOUND");
      expect(directTrimmedRes.details?.resourceName).toBe("ghost_db");

      const detachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_detach_database");
      const res = (await detachTool?.handler(
        {
          alias: '  "ghost_db"  ',
        },
        {
          timestamp: new Date(),
          requestId: "test-cm-detach-ghost",
          scopes: ["read", "write", "admin"],
          isCodeMode: true,
        } as never,
      )) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(res.success).toBe(false);
      expect(res.code).toBe("DATABASE_NOT_FOUND");
      expect(res.details?.resourceName).toBe("ghost_db");

      // Conflicting secondary schema alias fails validation; matching/alias-only preserves resourceName
      const resWithConflictingSchema = (await tools.get(
        "sqlite_detach_database",
      )?.({
        alias: "ghost_canonical",
        schema: "ignored_schema_name",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(resWithConflictingSchema.success).toBe(false);
      expect(resWithConflictingSchema.code).toBe("VALIDATION_ERROR");

      const resWithSchemaAlias = (await tools.get("sqlite_detach_database")?.({
        schema: "ghost_canonical",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(resWithSchemaAlias.success).toBe(false);
      expect(resWithSchemaAlias.code).toBe("DATABASE_NOT_FOUND");
      expect(resWithSchemaAlias.details?.resourceName).toBe("ghost_canonical");
    });

    it("should strip blank secondary aliases and gate quoted-empty canonical fallbacks + hybrid positional/object patterns behind Code Mode", async () => {
      const attBlankSec = (await tools.get("sqlite_attach_database")?.({
        filepath: ":memory:",
        alias: "blank_sec_db",
        schema: "",
        filePath: "   ",
      })) as { success: boolean; alias?: string };
      expect(attBlankSec.success).toBe(true);
      expect(attBlankSec.alias).toBe("blank_sec_db");

      const dupWithConflictingSchema = (await tools.get(
        "sqlite_attach_database",
      )?.({
        filepath: ":memory:",
        alias: "blank_sec_db",
        schema: "wrong_ignored_schema",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(dupWithConflictingSchema.success).toBe(false);
      expect(dupWithConflictingSchema.code).toBe("VALIDATION_ERROR");

      const dupWithMatchingSchema = (await tools.get(
        "sqlite_attach_database",
      )?.({
        filepath: ":memory:",
        schema: "blank_sec_db",
      })) as {
        success: boolean;
        code?: string;
        details?: { resourceName?: string };
      };
      expect(dupWithMatchingSchema.success).toBe(false);
      expect(dupWithMatchingSchema.code).toBe("DATABASE_ALREADY_ATTACHED");
      expect(dupWithMatchingSchema.details?.resourceName).toBe("blank_sec_db");

      const detBlankSec = (await tools.get("sqlite_detach_database")?.({
        alias: "blank_sec_db",
        schema: "",
      })) as { success: boolean; alias?: string };
      expect(detBlankSec.success).toBe(true);
      expect(detBlankSec.alias).toBe("blank_sec_db");

      // Direct MCP rejects quoted-empty or blank canonical alias overrides
      const directQuotedEmptyAtt = (await tools.get(
        "sqlite_attach_database",
      )?.({
        filepath: ":memory:",
        alias: '""',
        schema: "from_schema_fallback",
      })) as { success: boolean; code?: string };
      expect(directQuotedEmptyAtt.success).toBe(false);
      expect(directQuotedEmptyAtt.code).toBe("VALIDATION_ERROR");

      const directQuotedEmptyDet = (await tools.get(
        "sqlite_detach_database",
      )?.({
        alias: "[]",
        schema: "from_schema_fallback",
      })) as { success: boolean; code?: string };
      expect(directQuotedEmptyDet.success).toBe(false);
      expect(directQuotedEmptyDet.code).toBe("VALIDATION_ERROR");

      const attachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_attach_database");
      const detachTool = adapter
        .getToolDefinitions()
        .find((t) => t.name === "sqlite_detach_database");
      const cmCtx = {
        timestamp: new Date(),
        requestId: "test-cm-quoted-empty",
        scopes: ["read", "write", "admin"],
        isCodeMode: true,
      };

      const attQuotedEmptyPrimary = (await attachTool?.handler(
        {
          filepath: ":memory:",
          alias: '""',
          schema: "from_schema_fallback",
        },
        cmCtx as never,
      )) as { success: boolean; code?: string };
      expect(attQuotedEmptyPrimary.success).toBe(false);
      expect(attQuotedEmptyPrimary.code).toBe("VALIDATION_ERROR");

      const detQuotedEmptyPrimary = (await detachTool?.handler(
        {
          alias: "[]",
          schema: "from_schema_fallback",
        },
        cmCtx as never,
      )) as { success: boolean; code?: string };
      expect(detQuotedEmptyPrimary.success).toBe(false);
      expect(detQuotedEmptyPrimary.code).toBe("VALIDATION_ERROR");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-attach-detach-cm",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          attachDatabase: (...args: unknown[]) => Promise<{
            success: boolean;
            alias?: string;
          }>;
          detachDatabase: (...args: unknown[]) => Promise<{
            success: boolean;
            alias?: string;
          }>;
        };
      };

      // Positional + blank options overrides must fail validation cleanly
      const cmAtt1BlankErr = (await api.admin.attachDatabase("cm_att_1", {
        filePath: ":memory:",
        alias: "",
      })) as { success: boolean; code?: string };
      expect(cmAtt1BlankErr.success).toBe(false);
      expect(cmAtt1BlankErr.code).toBe("VALIDATION_ERROR");

      const cmAtt1 = await api.admin.attachDatabase("cm_att_1", {
        filePath: ":memory:",
      });
      expect(cmAtt1.success).toBe(true);
      expect(cmAtt1.alias).toBe("cm_att_1");

      const cmDet1 = await api.admin.detachDatabase(
        { alias: "cm_att_1" },
        ":memory:",
      );
      expect(cmDet1.success).toBe(true);
      expect(cmDet1.alias).toBe("cm_att_1");

      const cmAtt2BlankErr = (await api.admin.attachDatabase(
        { filePath: ":memory:", alias: "" },
        "cm_att_2",
      )) as { success: boolean; code?: string };
      expect(cmAtt2BlankErr.success).toBe(false);
      expect(cmAtt2BlankErr.code).toBe("VALIDATION_ERROR");

      const cmAtt2 = await api.admin.attachDatabase(
        { filePath: ":memory:" },
        "cm_att_2",
      );
      expect(cmAtt2.success).toBe(true);
      expect(cmAtt2.alias).toBe("cm_att_2");

      const cmDet2BlankErr = (await api.admin.detachDatabase(
        { alias: "" },
        "cm_att_2",
      )) as { success: boolean; code?: string };
      expect(cmDet2BlankErr.success).toBe(false);
      expect(cmDet2BlankErr.code).toBe("VALIDATION_ERROR");

      const cmDet2 = await api.admin.detachDatabase("cm_att_2");
      expect(cmDet2.success).toBe(true);
      expect(cmDet2.alias).toBe("cm_att_2");

      const cmAtt3 = await api.admin.attachDatabase(null, ":memory:", {
        alias: "cm_att_3",
      });
      expect(cmAtt3.success).toBe(true);
      expect(cmAtt3.alias).toBe("cm_att_3");

      const cmDet3 = await api.admin.detachDatabase(":memory:", {
        alias: "cm_att_3",
      });
      expect(cmDet3.success).toBe(true);
      expect(cmDet3.alias).toBe("cm_att_3");

      const cmAtt4BlankErr = (await api.admin.attachDatabase(
        ":memory:",
        "cm_att_4",
        { schema: "" },
      )) as { success: boolean; code?: string };
      expect(cmAtt4BlankErr.success).toBe(false);
      expect(cmAtt4BlankErr.code).toBe("VALIDATION_ERROR");

      const cmAtt4 = await api.admin.attachDatabase(":memory:", "cm_att_4", {
        schema: null,
      });
      expect(cmAtt4.success).toBe(true);
      expect(cmAtt4.alias).toBe("cm_att_4");

      const cmDet4 = await api.admin.detachDatabase(null, "cm_att_4");
      expect(cmDet4.success).toBe(true);
      expect(cmDet4.alias).toBe("cm_att_4");

      const cmAtt5 = await api.admin.attachDatabase([":memory:", "cm_att_5"]);
      expect(cmAtt5.success).toBe(true);
      expect(cmAtt5.alias).toBe("cm_att_5");

      const cmDet5 = await api.admin.detachDatabase(["cm_att_5"]);
      expect(cmDet5.success).toBe(true);
      expect(cmDet5.alias).toBe("cm_att_5");

      const cmAtt6 = await api.admin.attachDatabase(
        new Set(["cm_att_6", ":memory:"]),
      );
      expect(cmAtt6.success).toBe(true);
      expect(cmAtt6.alias).toBe("cm_att_6");

      const cmDet6 = await api.admin.detachDatabase([":memory:", "cm_att_6"]);
      expect(cmDet6.success).toBe(true);
      expect(cmDet6.alias).toBe("cm_att_6");

      const cmAtt7 = await api.admin.attachDatabase(
        new Map([
          ["filepath", [":memory:"]],
          ["alias", new Set(['"[cm_att_7]"'])],
        ]),
      );
      expect(cmAtt7.success).toBe(true);
      expect(cmAtt7.alias).toBe("cm_att_7");

      const cmDet7 = await api.admin.detachDatabase(
        new Map([["alias", ["cm_att_7"]]]),
      );
      expect(cmDet7.success).toBe(true);
      expect(cmDet7.alias).toBe("cm_att_7");

      const cmAtt8 = await api.admin.attachDatabase({
        filepath: "   ",
        filePath: ":memory:",
        alias: "cm_att_8",
      });
      expect(cmAtt8.success).toBe(true);
      expect(cmAtt8.alias).toBe("cm_att_8");

      const cmDet8 = await api.admin.detachDatabase(null, undefined, ["cm_att_8"]);
      expect(cmDet8.success).toBe(true);
      expect(cmDet8.alias).toBe("cm_att_8");
    });

    it("should reject setting unsafe pragma", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "writable_schema",
        value: 1
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toContain("Mutating PRAGMA 'writable_schema' is not permitted");
    });

    it("should write allowed pragma safely", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "cache_size",
        value: -2000
      })) as { success: boolean; pragma: string; newValue: unknown };
      expect(result.success).toBe(true);
      expect(result.pragma).toBe("cache_size");
      // Could verify value was set correctly if needed
    });
  });

  describe("Error branches for PRAGMA tools", () => {
    it("should handle error in sqlite_pragma_compile_options", async () => {
      // Temporarily mock the adapter to throw
      const originalExecute = adapter.executeReadQuery;
      adapter.executeReadQuery = () => Promise.reject(new Error("simulated error"));
      const result = (await tools.get("sqlite_pragma_compile_options")?.({})) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("simulated error");
      adapter.executeReadQuery = originalExecute;
    });

    it("should handle error in sqlite_pragma_database_list", async () => {
      const originalExecute = adapter.executeReadQuery;
      adapter.executeReadQuery = () => Promise.reject(new Error("simulated error list"));
      const result = (await tools.get("sqlite_pragma_database_list")?.({})) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("simulated error list");
      adapter.executeReadQuery = originalExecute;
    });

    it("should handle error in sqlite_pragma_optimize", async () => {
      const originalExecute = adapter.executeQuery;
      adapter.executeQuery = () => Promise.reject(new Error("simulated error opt"));
      const result = (await tools.get("sqlite_pragma_optimize")?.({})) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      expect(result.error).toBe("simulated error opt");
      adapter.executeQuery = originalExecute;
    });

    it("should handle error in pragma schema invalid format", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        // Missing pragma field
      })) as { success: boolean; error: string };
      expect(result.success).toBe(false);
      // Schema validation error
    });

    it("should reject sqlite_pragma_settings targeting an unattached database schema (D-M5)", async () => {
      const result = (await tools.get("sqlite_pragma_settings")?.({
        pragma: "unknown_schema.cache_size",
      })) as { success: boolean; code?: string };
      expect(result.success).toBe(false);
      expect(result.code).toBe("DATABASE_NOT_FOUND");
    });
  });
});

