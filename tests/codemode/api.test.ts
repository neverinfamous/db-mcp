import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  toolNameToMethodName,
  createSqliteApi,
} from "../../src/codemode/api.js";
import {
  StatsSampleCodeModeValidationSchema,
  StatsSampleSchema,
} from "../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  NtileCodeModeValidationSchema,
  NtileSchema,
} from "../../src/adapters/sqlite-native/tools/window/schemas.js";
import { VacuumCodeModeValidationSchema } from "../../src/adapters/sqlite/schemas/admin/ops.js";
import { ListVirtualTablesCodeModeValidationSchema } from "../../src/adapters/sqlite/schemas/virtual.js";
import type { ToolDefinition } from "../../src/types/index.js";

describe("codemode api", () => {
  describe("toolNameToMethodName", () => {
    it("should remove sqlite_ prefix and convert to camelCase", () => {
      expect(toolNameToMethodName("sqlite_read_query", "core")).toBe(
        "readQuery",
      );
      expect(toolNameToMethodName("sqlite_json_extract", "json")).toBe(
        "extract",
      );
    });

    it("should handle groups where prefix is kept", () => {
      // Admin group keeps its prefix according to KEEP_PREFIX_GROUPS
      expect(toolNameToMethodName("sqlite_backup", "admin")).toBe("backup");
      expect(toolNameToMethodName("sqlite_transaction_begin", "admin")).toBe(
        "transactionBegin",
      );
    });

    it("should handle groups with custom prefixes", () => {
      // Depending on POSITIONAL_PARAM_MAP and KEEP_PREFIX_GROUPS, stats might keep its prefix
      expect(toolNameToMethodName("sqlite_stats_basic", "stats")).toBe(
        "statsBasic",
      );
      // 'vector' might drop 'vector_' or keep it
      expect(toolNameToMethodName("sqlite_vector_search", "vector")).toBe(
        "search",
      );
    });
  });

  describe("SqliteApi", () => {
    const mockCoreTool: ToolDefinition = {
      name: "sqlite_read_query",
      description: "Read query",
      group: "core",
      handler: vi.fn().mockResolvedValue({ result: "core_success" }),
    };

    const mockStatsTool: ToolDefinition = {
      name: "sqlite_stats_basic",
      description: "Basic stats",
      group: "stats",
      handler: vi.fn().mockResolvedValue({ result: "stats_success" }),
    };

    const mockAdminTool: ToolDefinition = {
      name: "sqlite_backup",
      description: "Backup database",
      group: "admin",
      handler: vi.fn().mockResolvedValue({ result: "admin_success" }),
    };

    const mockCodemodeTool: ToolDefinition = {
      name: "sqlite_execute_code",
      description: "Should be skipped",
      group: "codemode",
      handler: vi.fn(),
    };

    it("should filter out codemode tools and group others correctly", () => {
      const api = createSqliteApi([
        mockCoreTool,
        mockStatsTool,
        mockAdminTool,
        mockCodemodeTool,
      ]);

      const groups = api.getGroups();
      expect(groups).toContain("core");
      expect(groups).toContain("stats");
      expect(groups).toContain("admin");
      expect(groups).not.toContain("codemode");
    });

    it("should create method wrappers that call the underlying handler", async () => {
      const api = createSqliteApi([mockCoreTool]);

      // Call the method
      const result = await api.core.readQuery({ sql: "SELECT 1" });

      expect(result).toEqual({ result: "core_success" });
      expect(mockCoreTool.handler).toHaveBeenCalledWith(
        { sql: "SELECT 1" },
        expect.objectContaining({
          timestamp: expect.any(Date),
          requestId: expect.any(String),
        }),
      );
    });

    it("should provide a help() method for each group", async () => {
      const api = createSqliteApi([mockCoreTool]);
      const helpResult = await api.core.help();

      expect(helpResult.group).toBe("core");
      expect(helpResult.methods).toContain("readQuery");
      // Alias 'query' might also be present if defined in METHOD_ALIASES
    });

    it("should generate sandbox bindings with top-level aliases", async () => {
      const api = createSqliteApi([mockCoreTool]);
      const bindings = api.createSandboxBindings();

      expect(bindings.core).toBeDefined();
      expect(bindings.readQuery).toBeDefined();
      expect(typeof bindings.help).toBe("function");

      const topLevelHelp = await (bindings.help as Function)();
      expect(topLevelHelp.groups).toContain("core");
      expect(topLevelHelp.totalMethods).toBeGreaterThan(0);
    });
  });

  describe("API Method Parameter Normalization", () => {
    // We are testing normalizeParams implicitly through the generated method
    const mockTool: ToolDefinition = {
      name: "sqlite_describe_table", 
      description: "Describe table",
      group: "core",
      handler: vi.fn().mockResolvedValue({}),
    };

    beforeEach(() => {
      (mockTool.handler as any).mockClear();
    });

    it("should normalize single string positional argument", async () => {
      const api = createSqliteApi([mockTool]);
      await api.core.describeTable("users");

      expect(mockTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({ table: "users" }),
        expect.any(Object),
      );
    });

    it("should merge trailing options object for named parameters", async () => {
      const api = createSqliteApi([mockTool]);
      await api.core.describeTable("users", {
        extra: true,
      });

      expect(mockTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "users",
          extra: true,
        }),
        expect.any(Object),
      );
    });

    it("should pass through object arguments unchanged", async () => {
      const api = createSqliteApi([mockTool]);
      const arg = { table: "users", extra: false };
      await api.core.describeTable(arg);

      expect(mockTool.handler).toHaveBeenCalledWith(arg, expect.any(Object));
    });

    it("should handle number positional argument", async () => {
      const numberTool: ToolDefinition = {
        name: "sqlite_stats_histogram",
        description: "Histogram",
        group: "stats",
        handler: vi.fn().mockResolvedValue({}),
      };
      (numberTool.handler as any).mockClear();

      const api = createSqliteApi([numberTool]);
      // Call with a number — should map to positional param if defined
      await api.stats.statsHistogram(10);

      expect(numberTool.handler).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
      );
    });

    it("should handle boolean positional argument", async () => {
      const boolTool: ToolDefinition = {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        handler: vi.fn().mockResolvedValue({}),
      };

      const api = createSqliteApi([boolTool]);
      // Boolean primitive gets mapped through positional params
      await api.core.readQuery(true);

      expect(boolTool.handler).toHaveBeenCalledWith(
        expect.any(Object),
        expect.any(Object),
      );
    });

    it("should handle listVirtualTables positional argument", async () => {
      const vtableTool: ToolDefinition = {
        name: "sqlite_list_virtual_tables",
        description: "List virtual tables",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vtableTool]);
      await api.admin.listVirtualTables("fts_%");

      expect(vtableTool.handler).toHaveBeenCalledWith(
        { pattern: "fts_%" },
        expect.any(Object),
      );
    });

    it("should handle introspection positional arguments for dependencyGraph and topologicalSort", async () => {
      const depGraphTool: ToolDefinition = {
        name: "sqlite_dependency_graph",
        description: "Dependency graph",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const topoTool: ToolDefinition = {
        name: "sqlite_topological_sort",
        description: "Topological sort",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([depGraphTool, topoTool]);

      await api.introspection.dependencyGraph("test_orders");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { table: "test_orders" },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph(false, true);
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { includeRowCounts: false, nodesOnly: true },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph(false, "test_orders");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { includeRowCounts: false, table: "test_orders" },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph("false", "true");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { includeRowCounts: "false", nodesOnly: "true" },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph(0n);
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { includeRowCounts: 0n },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph('"false"');
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { includeRowCounts: '"false"' },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph("main", "test_orders");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { table: "test_orders" },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph("test_orders", "main");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { table: "test_orders" },
        expect.any(Object),
      );

      await api.introspection.dependencyGraph("main");
      expect(depGraphTool.handler).toHaveBeenCalledWith(
        { schema: "main" },
        expect.any(Object),
      );

      await api.introspection.topologicalSort("drop");
      expect(topoTool.handler).toHaveBeenCalledWith(
        { direction: "drop" },
        expect.any(Object),
      );

      await api.introspection.topologicalSort(false, "drop");
      expect(topoTool.handler).toHaveBeenCalledWith(
        { excludeSystemTables: false, direction: "drop" },
        expect.any(Object),
      );

      await api.introspection.topologicalSort("false", "drop");
      expect(topoTool.handler).toHaveBeenCalledWith(
        { excludeSystemTables: "false", direction: "drop" },
        expect.any(Object),
      );

      await api.introspection.topologicalSort(1n);
      expect(topoTool.handler).toHaveBeenCalledWith(
        { excludeSystemTables: 1n },
        expect.any(Object),
      );

      await api.introspection.topologicalSort('"true"', "drop");
      expect(topoTool.handler).toHaveBeenCalledWith(
        { excludeSystemTables: '"true"', direction: "drop" },
        expect.any(Object),
      );

      await api.introspection.topologicalSort("main", "drop");
      expect(topoTool.handler).toHaveBeenCalledWith(
        { schema: "main", direction: "drop" },
        expect.any(Object),
      );
    });

    it("should handle introspection positional arguments for cascadeSimulator, schemaSnapshot, schemaDiff, and constraintAnalysis", async () => {
      const cascadeTool: ToolDefinition = {
        name: "sqlite_cascade_simulator",
        description: "Cascade simulator",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const snapshotTool: ToolDefinition = {
        name: "sqlite_schema_snapshot",
        description: "Schema snapshot",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const diffTool: ToolDefinition = {
        name: "sqlite_schema_diff",
        description: "Schema diff",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const constraintTool: ToolDefinition = {
        name: "sqlite_constraint_analysis",
        description: "Constraint analysis",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([cascadeTool, snapshotTool, diffTool, constraintTool]);

      await api.introspection.cascadeSimulator("test_products");
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { table: "test_products" },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator("test_products", "DROP", true);
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { table: "test_products", operation: "DROP", compact: true },
        expect.any(Object),
      );

      await api.introspection.cascade("test_products", true);
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { table: "test_products", compact: true },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator("main", "test_products", "DROP", 1n);
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { table: "test_products", operation: "DROP", compact: 1n },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator("test_products", "main");
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { table: "test_products" },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator("DROP", {
        table: "test_products",
        compact: true,
      });
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        { operation: "DROP", table: "test_products", compact: true },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator(
        "test_products",
        true,
        undefined,
        false,
      );
      expect(cascadeTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          compact: true,
          includeEstimatedRows: false,
        },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator(undefined, "test_products");
      expect(cascadeTool.handler).toHaveBeenLastCalledWith(
        { table: "test_products" },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator(
        null,
        "test_products",
        "DROP",
      );
      expect(cascadeTool.handler).toHaveBeenLastCalledWith(
        { table: "test_products", operation: "DROP" },
        expect.any(Object),
      );

      await api.introspection.cascadeSimulator(
        { compact: true },
        "test_products",
      );
      expect(cascadeTool.handler).toHaveBeenLastCalledWith(
        { table: "test_products", compact: true },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(["tables", "indexes"]);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { sections: ["tables", "indexes"] },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(
        { compact: true },
        "tables",
      );
      expect(snapshotTool.handler).toHaveBeenLastCalledWith(
        { compact: true, sections: "tables" },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(["tables"], undefined, false);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { sections: ["tables"], excludeSystemTables: false },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot("main", true);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { schema: "main", compact: true },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(new Set(["tables"]), 1n);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { sections: new Set(["tables"]), compact: 1n },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(["tables"], true);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { sections: ["tables"], compact: true },
        expect.any(Object),
      );

      await api.introspection.schemaSnapshot(true);
      expect(snapshotTool.handler).toHaveBeenCalledWith(
        { compact: true },
        expect.any(Object),
      );

      await api.introspection.schemaDiff("current", "current");
      expect(diffTool.handler).toHaveBeenCalledWith(
        { baseline: "current", target: "current" },
        expect.any(Object),
      );

      await api.introspection.schemaDiff(null, "current", {
        baseline: "current",
        sections: ["tables"],
      });
      expect(diffTool.handler).toHaveBeenLastCalledWith(
        { baseline: "current", target: "current", sections: ["tables"] },
        expect.any(Object),
      );

      await api.introspection.constraintAnalysis("test_orders");
      expect(constraintTool.handler).toHaveBeenCalledWith(
        { table: "test_orders" },
        expect.any(Object),
      );

      await api.introspection.constraintAnalysis(
        "test_orders",
        "missing_pk",
        "unindexed_fk",
      );
      expect(constraintTool.handler).toHaveBeenLastCalledWith(
        { table: "test_orders", checks: ["missing_pk", "unindexed_fk"] },
        expect.any(Object),
      );

      await api.introspection.constraintAnalysis(
        undefined,
        ["missing_pk"],
        true,
      );
      expect(constraintTool.handler).toHaveBeenLastCalledWith(
        {
          table: undefined,
          checks: ["missing_pk"],
          excludeSystemTables: true,
        },
        expect.any(Object),
      );

      await api.introspection.constraintAnalysis(null, "unindexed_fk", false);
      expect(constraintTool.handler).toHaveBeenLastCalledWith(
        { table: null, checks: "unindexed_fk", excludeSystemTables: false },
        expect.any(Object),
      );
    });

    it("should handle introspection positional arguments for storageAnalysis and migrationRisks", async () => {
      const storageTool: ToolDefinition = {
        name: "sqlite_storage_analysis",
        description: "Storage analysis",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const risksTool: ToolDefinition = {
        name: "sqlite_migration_risks",
        description: "Migration risks",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([storageTool, risksTool]);

      await api.introspection.storageAnalysis(false);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: false },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis("false");
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: "false" },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis("'false'");
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: "'false'" },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(false, 10);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: false, limit: 10 },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis("false", 5);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: "false", limit: 5 },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis("'false'", "'5'");
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: "'false'", limit: "'5'" },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(undefined, false);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: false },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(undefined, 5);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { limit: 5 },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(null, 5);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: null, limit: 5 },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(0, 5);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: 0, limit: 5 },
        expect.any(Object),
      );

      await api.introspection.storageAnalysis(1, 5);
      expect(storageTool.handler).toHaveBeenCalledWith(
        { includeTableDetails: 1, limit: 5 },
        expect.any(Object),
      );

      await api.introspection.migrationRisks(
        "DROP TABLE test_users",
        "VACUUM",
      );
      expect(risksTool.handler).toHaveBeenCalledWith(
        { statements: ["DROP TABLE test_users", "VACUUM"] },
        expect.any(Object),
      );

      await api.introspection.migrationRisks(
        null,
        "DROP TABLE test_users",
      );
      expect(risksTool.handler).toHaveBeenCalledWith(
        { statements: ["DROP TABLE test_users"] },
        expect.any(Object),
      );

      await api.introspection.migrationRisks(
        '["DROP TABLE test_users", "VACUUM"]',
        "BEGIN",
      );
      expect(risksTool.handler).toHaveBeenCalledWith(
        { statements: ["DROP TABLE test_users", "VACUUM", "BEGIN"] },
        expect.any(Object),
      );

      await api.introspection.migrationRisks(
        ["DROP TABLE test_users"],
        "VACUUM",
      );
      expect(risksTool.handler).toHaveBeenCalledWith(
        { statements: ["DROP TABLE test_users", "VACUUM"] },
        expect.any(Object),
      );

      await api.introspection.migrationRisks(
        new Set(["DROP TABLE test_users"]),
        "VACUUM",
      );
      expect(risksTool.handler).toHaveBeenCalledWith(
        { statements: ["DROP TABLE test_users", "VACUUM"] },
        expect.any(Object),
      );
    });

    it("should handle vacuum positional arguments", async () => {
      const vacuumTool: ToolDefinition = {
        name: "sqlite_vacuum",
        description: "Vacuum",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vacuumTool]);

      // string positional arg -> schema
      await api.admin.vacuum("main");
      expect(vacuumTool.handler).toHaveBeenCalledWith(
        { schema: "main" },
        expect.any(Object),
      );

      // boolean positional arg -> analyze
      await api.admin.vacuum(false);
      expect(vacuumTool.handler).toHaveBeenCalledWith(
        { analyze: false },
        expect.any(Object),
      );

      // multi-arg -> schema and analyze
      await api.admin.vacuum("archive", false);
      expect(vacuumTool.handler).toHaveBeenCalledWith(
        { schema: "archive", analyze: false },
        expect.any(Object),
      );

      // (optionsObj, primitive) and (null/undefined, schema)
      await api.admin.vacuum({ analyze: false }, "main");
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", analyze: false },
        expect.any(Object),
      );

      await api.admin.vacuum({ schema: "main" }, false);
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", analyze: false },
        expect.any(Object),
      );

      await api.admin.vacuum(null, "main");
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { schema: "main" },
        expect.any(Object),
      );

      const listVtablesTool: ToolDefinition = {
        name: "sqlite_list_virtual_tables",
        description: "List virtual tables",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const vtableApi = createSqliteApi([listVtablesTool]);

      await vtableApi.admin.listVirtualTables({ pattern: "test_%" }, "main");
      expect(listVtablesTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", pattern: "test_%" },
        expect.any(Object),
      );

      await vtableApi.admin.listVirtualTables({ schema: "main" }, "test_%");
      expect(listVtablesTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", pattern: "test_%" },
        expect.any(Object),
      );

      await vtableApi.admin.listVirtualTables(null, "test_%");
      expect(listVtablesTool.handler).toHaveBeenLastCalledWith(
        { pattern: "test_%" },
        expect.any(Object),
      );

      await vtableApi.admin.listVirtualTables("myvtable", "nonexistent_db");
      expect(listVtablesTool.handler).toHaveBeenLastCalledWith(
        { pattern: "myvtable", schema: "nonexistent_db" },
        expect.any(Object),
      );
    });

    it("should handle indexStats positional arguments", async () => {
      const indexStatsTool: ToolDefinition = {
        name: "sqlite_index_stats",
        description: "Index stats",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([indexStatsTool]);

      // string positional arg -> table
      await api.admin.indexStats("test_users");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { table: "test_users" },
        expect.any(Object),
      );

      // boolean positional arg -> excludeSystemIndexes
      await api.admin.indexStats(false);
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { excludeSystemIndexes: false },
        expect.any(Object),
      );

      // multi-arg -> table and excludeSystemIndexes
      await api.admin.indexStats("test_users", false);
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { table: "test_users", excludeSystemIndexes: false },
        expect.any(Object),
      );

      // multi-arg -> (excludeSystemIndexes, table, schema)
      await api.admin.indexStats(false, "test_users", "temp");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { excludeSystemIndexes: false, table: "test_users", schema: "temp" },
        expect.any(Object),
      );

      // multi-arg -> (table, schema, excludeSystemIndexes)
      await api.admin.indexStats("test_users", "temp", false);
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { table: "test_users", schema: "temp", excludeSystemIndexes: false },
        expect.any(Object),
      );

      // single-arg schema -> { schema }
      await api.admin.indexStats("temp");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { schema: "temp" },
        expect.any(Object),
      );

      // multi-arg -> (schema, table) and (excludeSystemIndexes, schema)
      await api.admin.indexStats("temp", "test_users");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { schema: "temp", table: "test_users" },
        expect.any(Object),
      );

      await api.admin.indexStats(false, "main");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { excludeSystemIndexes: false, schema: "main" },
        expect.any(Object),
      );
    });

    it("should handle json.diff positional arguments", async () => {
      const diffTool: ToolDefinition = {
        name: "sqlite_json_diff",
        description: "Diff",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([diffTool]);
      await api.json.diff("test_jsonb_docs", "doc", "$", "$");
      expect(diffTool.handler).toHaveBeenCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          path1: "$",
          path2: "$",
        },
        expect.any(Object),
      );

      await api.json.diff(
        "test_jsonb_docs",
        "doc",
        "$.a",
        "$.b",
        { id: 1 },
        true,
        10,
        2,
      );
      expect(diffTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          path1: "$.a",
          path2: "$.b",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          onlyDifferences: true,
          limit: 10,
          offset: 2,
        },
        expect.any(Object),
      );

      await api.json.diff("test_jsonb_docs", "doc", ["$.a", "$.b"], true, 5);
      expect(diffTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          path1: "$.a",
          path2: "$.b",
          onlyDifferences: true,
          limit: 5,
        },
        expect.any(Object),
      );

      await (api.json as Record<string, (...args: unknown[]) => Promise<unknown>>).compare!(
        "test_jsonb_docs",
        "doc",
        '["$.a", "$.b"]',
        "true",
        "3",
        "1",
      );
      expect(diffTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          path1: "$.a",
          path2: "$.b",
          onlyDifferences: "true",
          limit: "3",
          offset: "1",
        },
        expect.any(Object),
      );
    });

    it("should handle zero arguments", async () => {
      const noArgTool: ToolDefinition = {
        name: "sqlite_list_tables",
        description: "List tables",
        group: "core",
        handler: vi.fn().mockResolvedValue({}),
      };

      const api = createSqliteApi([noArgTool]);
      await api.core.listTables();

      // Should pass undefined/empty params
      expect(noArgTool.handler).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Object),
      );
    });

    it("should throw when positional arguments are not supported", async () => {
      const noPosTool: ToolDefinition = {
        name: "sqlite_unsupported_tool",
        description: "Unsupported",
        group: "core",
        handler: vi.fn().mockResolvedValue({}),
      };

      const api = createSqliteApi([noPosTool]);

      // Should resolve with error for single primitive
      const res1 = await api.core.unsupportedTool("value");
      expect(res1.success).toBe(false);
      expect((res1 as any).error).toContain(
        "Positional arguments are not supported for method: unsupportedTool",
      );

      // Should resolve with error for null positional argument
      const resNull = await api.core.unsupportedTool(null);
      expect(resNull.success).toBe(false);
      expect((resNull as any).error).toContain(
        "Positional arguments are not supported for method: unsupportedTool",
      );

      // Should resolve with error for multiple args
      const res2 = await api.core.unsupportedTool("val1", "val2");
      expect(res2.success).toBe(false);
      expect((res2 as any).error).toContain(
        "Positional arguments are not supported for method: unsupportedTool",
      );
    });

    it("should merge trailing options correctly for array mappings", async () => {
      const arrTool: ToolDefinition = {
        name: "sqlite_text_split", // Maps to 'split' where POSITIONAL_PARAM_MAP["split"] = ["table", "column", "delimiter"]
        description: "Split",
        group: "text",
        handler: vi.fn().mockResolvedValue({}),
      };

      const api = createSqliteApi([arrTool]);
      await api.text.split("users", "email", ",", { limit: 10 });

      expect(arrTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "users",
          column: "email",
          delimiter: ",",
          limit: 10,
        }),
        expect.any(Object),
      );
    });

    it("should resolve group-scoped positional mappings", async () => {
      const vecCreateTool: ToolDefinition = {
        name: "sqlite_vector_create_table",
        description: "Create vector table",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const vecStoreTool: ToolDefinition = {
        name: "sqlite_vector_store",
        description: "Store vector",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const vecGetTool: ToolDefinition = {
        name: "sqlite_vector_get",
        description: "Get vector",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const vecDeleteTool: ToolDefinition = {
        name: "sqlite_vector_delete",
        description: "Delete vectors",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const vecBatchStoreTool: ToolDefinition = {
        name: "sqlite_vector_batch_store",
        description: "Batch store vectors",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const vecSearchTool: ToolDefinition = {
        name: "sqlite_vector_search",
        description: "Search vectors",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([
        vecCreateTool,
        vecStoreTool,
        vecGetTool,
        vecDeleteTool,
        vecBatchStoreTool,
        vecSearchTool,
      ]);

      await api.vector.createTable("my_vectors", 128);
      expect(vecCreateTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          tableName: "my_vectors",
          dimensions: 128,
        }),
        expect.any(Object),
      );

      await api.vector.store("my_vectors", "id", "emb", 1, [0.1, 0.2]);
      expect(vecStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          idColumn: "id",
          vectorColumn: "emb",
          id: 1,
          vector: [0.1, 0.2],
        }),
        expect.any(Object),
      );

      await api.vector.store("my_vectors", "doc_1", "[0.1, 0.2]", {
        tag: "t1",
      });
      expect(vecStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          id: "doc_1",
          vector: "[0.1, 0.2]",
          metadata: { tag: "t1" },
        }),
        expect.any(Object),
      );

      await api.vector.store("my_vectors", "emb", "doc_2", [0.1, 0.2], {
        tag: "t2",
      });
      expect(vecStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          vectorColumn: "emb",
          id: "doc_2",
          vector: [0.1, 0.2],
          metadata: { tag: "t2" },
        }),
        expect.any(Object),
      );

      await api.vector.get("my_vectors", 1);
      expect(vecGetTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          id: 1,
        }),
        expect.any(Object),
      );

      await api.vector.get("my_vectors", "emb", 1);
      expect(vecGetTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          vectorColumn: "emb",
          id: 1,
        }),
        expect.any(Object),
      );

      await api.vector.delete("my_vectors", [1, 2]);
      expect(vecDeleteTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          ids: [1, 2],
        }),
        expect.any(Object),
      );

      await api.vector.batchStore("my_vectors", "emb", [
        { id: 1, vector: [0.1, 0.2] },
      ]);
      expect(vecBatchStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          vectorColumn: "emb",
          items: [{ id: 1, vector: [0.1, 0.2] }],
        }),
        expect.any(Object),
      );

      await api.vector.batchStore(
        "my_vectors",
        "doc_key",
        [{ id: "dk1", vector: [0.1, 0.2] }],
        { vectorColumn: "emb" },
      );
      expect(vecBatchStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          idColumn: "doc_key",
          vectorColumn: "emb",
          items: [{ id: "dk1", vector: [0.1, 0.2] }],
        }),
        expect.any(Object),
      );

      await api.vector.batchStore("temp", "my_vectors", [
        { id: 1, vector: [0.1, 0.2] },
      ]);
      expect(vecBatchStoreTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: "temp",
          table: "my_vectors",
          items: [{ id: 1, vector: [0.1, 0.2] }],
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", [1, 0, 0], 2);
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          queryVector: [1, 0, 0],
          limit: 2,
        }),
        expect.any(Object),
      );

      await api.vector.search("temp", "my_vectors", [1, 0, 0], { limit: 1 });
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: "temp",
          table: "my_vectors",
          queryVector: [1, 0, 0],
          limit: 1,
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", [1, 0, 0], {
        schema: "temp",
        limit: 1,
      });
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: "temp",
          table: "my_vectors",
          queryVector: [1, 0, 0],
          limit: 1,
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", [1, 0, 0], {
        column: "category",
        value: "B",
      });
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          queryVector: [1, 0, 0],
          conditions: [{ column: "category", value: "B" }],
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", "emb", [1, 0, 0], "euclidean", 2);
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          vectorColumn: "emb",
          queryVector: [1, 0, 0],
          metric: "euclidean",
          limit: 2,
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", [1, 0, 0], { category: "B" });
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          queryVector: [1, 0, 0],
          conditions: [{ column: "category", operator: "=", value: "B" }],
        }),
        expect.any(Object),
      );

      await api.vector.search("my_vectors", "emb", [1, 0, 0], 10, {
        includeVector: true,
      });
      expect(vecSearchTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "my_vectors",
          vectorColumn: "emb",
          queryVector: [1, 0, 0],
          limit: 10,
          includeVector: true,
        }),
        expect.any(Object),
      );
    });

    it("should support positional arguments for spatialiteImport", async () => {
      const geoImportTool: ToolDefinition = {
        name: "sqlite_spatialite_import",
        description: "Import spatial data",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true, rowsAffected: 1 }),
      };

      const api = createSqliteApi([geoImportTool]);

      // 4 positional args: tableName, format, data, additionalData
      await api.geo.spatialiteImport(
        "places",
        "wkt",
        "POINT(-73.9855 40.7580)",
        { name: "Times Square", score: 9.5 },
      );

      expect(geoImportTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          tableName: "places",
          format: "wkt",
          data: "POINT(-73.9855 40.7580)",
          additionalData: { name: "Times Square", score: 9.5 },
        }),
        expect.any(Object),
      );

      // 4 args with options object (srid only)
      await api.geo.spatialiteImport(
        "places",
        "wkt",
        "POINT(-73.9855 40.7580)",
        { srid: 4326 },
      );

      expect(geoImportTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          tableName: "places",
          format: "wkt",
          data: "POINT(-73.9855 40.7580)",
          srid: 4326,
        }),
        expect.any(Object),
      );

      // 5 positional args: tableName, format, data, additionalData, options
      await api.geo.spatialiteImport(
        "places",
        "wkt",
        "POINT(-73.9855 40.7580)",
        { name: "Times Square" },
        { srid: 4326 },
      );

      expect(geoImportTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          tableName: "places",
          format: "wkt",
          data: "POINT(-73.9855 40.7580)",
          additionalData: { name: "Times Square" },
          srid: 4326,
        }),
        expect.any(Object),
      );

      // Reversed 2nd/3rd args (tableName, data, format) + 4th/5th positional srid & geometryColumn
      await api.geo.import(
        "places",
        "POINT(-73.9855 40.7580)",
        "wkt",
        4326,
        "geom",
      );

      expect(geoImportTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          tableName: "places",
          data: "POINT(-73.9855 40.7580)",
          format: "wkt",
          srid: 4326,
          geometryColumn: "geom",
        }),
        expect.any(Object),
      );
    });

    it("should correctly map windowRunningTotal and windowMovingAvg positional arguments", async () => {
      const runningTotalTool: ToolDefinition = {
        name: "sqlite_window_running_total",
        description: "Running total",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const movingAvgTool: ToolDefinition = {
        name: "sqlite_window_moving_avg",
        description: "Moving avg",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([runningTotalTool, movingAvgTool]);

      // 3 args for windowRunningTotal: table, column, orderBy
      await (api.stats as any).windowRunningTotal(
        "test_measurements",
        "temperature",
        "id ASC",
      );
      expect(runningTotalTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_measurements",
          column: "temperature",
          orderBy: "id ASC",
        }),
        expect.any(Object),
      );

      // 4 args for windowRunningTotal: table, column, partitionBy, orderBy
      await (api.stats as any).windowRunningTotal(
        "test_measurements",
        "temperature",
        "sensor_id",
        "id ASC",
      );
      expect(runningTotalTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_measurements",
          column: "temperature",
          partitionBy: "sensor_id",
          orderBy: "id ASC",
        }),
        expect.any(Object),
      );

      // 4 args for windowMovingAvg: table, column, orderBy, windowSize
      await (api.stats as any).windowMovingAvg(
        "test_measurements",
        "temperature",
        "id ASC",
        5,
      );
      expect(movingAvgTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_measurements",
          column: "temperature",
          orderBy: "id ASC",
          windowSize: 5,
        }),
        expect.any(Object),
      );

      // Condition polymorphism for plain object
      await (api.stats as any).windowRunningTotal({
        table: "test_measurements",
        column: "temperature",
        orderBy: "id ASC",
        conditions: { sensor_id: 1 },
      });
      expect(runningTotalTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_measurements",
          column: "temperature",
          orderBy: "id ASC",
          conditions: [{ column: "sensor_id", operator: "=", value: 1 }],
        }),
        expect.any(Object),
      );
    });

    it("should correctly map windowNtile and statsSample positional arguments", async () => {
      const ntileTool: ToolDefinition = {
        name: "sqlite_window_ntile",
        description: "Window Ntile",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const sampleTool: ToolDefinition = {
        name: "sqlite_stats_sample",
        description: "Random sample",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([ntileTool, sampleTool]);

      // 3 args for windowNtile: table, buckets, orderBy
      await (api.stats as any).windowNtile(
        "test_products",
        4,
        "price DESC",
      );
      expect(ntileTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          buckets: 4,
          orderBy: "price DESC",
        }),
        expect.any(Object),
      );

      // 4 args for windowNtile: table, buckets, partitionBy, orderBy
      await (api.stats as any).windowNtile(
        "test_products",
        4,
        "category",
        "price DESC",
      );
      expect(ntileTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          buckets: 4,
          partitionBy: "category",
          orderBy: "price DESC",
        }),
        expect.any(Object),
      );

      // 4 args for windowNtile with orderBy first: table, buckets, orderBy, partitionBy
      await (api.stats as any).windowNtile(
        "test_products",
        4,
        "price DESC",
        "category",
      );
      expect(ntileTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          buckets: 4,
          orderBy: "price DESC",
          partitionBy: "category",
        }),
        expect.any(Object),
      );

      // 2 args for statsSample: table, sampleSize
      await (api.stats as any).statsSample("test_products", 5);
      expect(sampleTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          sampleSize: 5,
        }),
        expect.any(Object),
      );

      // sample alias: table, sampleSize
      await (api.stats as any).sample("test_products", 10);
      expect(sampleTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          sampleSize: 10,
        }),
        expect.any(Object),
      );

      // Condition polymorphism for plain object
      await (api.stats as any).statsSample({
        table: "test_products",
        conditions: { category: "electronics" },
      });
      expect(sampleTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_products",
          conditions: [{ column: "category", operator: "=", value: "electronics" }],
        }),
        expect.any(Object),
      );
    });

    it("should handle text.case and text.substring positional arguments", async () => {
      const caseTool: ToolDefinition = {
        name: "sqlite_text_case",
        description: "Case",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const substringTool: ToolDefinition = {
        name: "sqlite_text_substring",
        description: "Substring",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([caseTool, substringTool]);

      await (api.text as any).case("test_users", "username", "upper");
      expect(caseTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "username",
          mode: "upper",
        }),
        expect.any(Object),
      );

      await (api.text as any).substring("test_users", "email", 1, 4);
      expect(substringTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "email",
          start: 1,
          length: 4,
        }),
        expect.any(Object),
      );

      const replaceTool: ToolDefinition = {
        name: "sqlite_text_replace",
        description: "Replace",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const trimTool: ToolDefinition = {
        name: "sqlite_text_trim",
        description: "Trim",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api2 = createSqliteApi([replaceTool, trimTool]);

      await (api2.text as any).replace("test_users", "bio", "old", "new", { id: 1 }, 2);
      expect(replaceTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 2,
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("test_users", "bio", "old", "new", { type: "click" }, "3");
      expect(replaceTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
          conditions: [{ column: "type", operator: "=", value: "click" }],
          expectedVersion: "3",
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("test_users", "name", { id: 1 });
      expect(trimTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "name",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("test_users", "name", "both", " = ", { type: "click", mode: "dark" }, "5", "1");
      expect(trimTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "name",
          mode: "both",
          characters: " = ",
          conditions: [
            { column: "type", operator: "=", value: "click" },
            { column: "mode", operator: "=", value: "dark" },
          ],
          limit: "5",
          offset: "1",
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("test_users", "name", 5, 1);
      expect(trimTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "name",
          limit: 5,
          offset: 1,
        }),
        expect.any(Object),
      );

      // Attached-DB schema-first positional arguments for replace & trim
      await (api2.text as any).replace("aux_db", "test_users", "bio", "old", "new", { id: 1 }, 2);
      expect(replaceTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 2,
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("aux_db", "test_users", "name", "left", " _", 10, 2);
      expect(trimTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "name",
          mode: "left",
          characters: " _",
          limit: 10,
          offset: 2,
        }),
        expect.any(Object),
      );

      // 5-arg replace with SQL WHERE string should NOT treat 1st arg as schema
      await (api2.text as any).replace("test_users", "bio", "old", "new", "id = 1");
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
          whereClause: "id = 1",
        }),
        expect.any(Object),
      );

      // 5-arg replace on attached DB with numeric replacement string
      await (api2.text as any).replace("aux_db", "test_users", "bio", "old", "999");
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "999",
        }),
        expect.any(Object),
      );

      // 2-arg and 3-arg schema + options object for replace and trim, plus "table.column" shorthand
      await (api2.text as any).replace("aux_db", {
        table: "test_users",
        column: "bio",
        search: "old",
        replacement: "new",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("aux_db", "test_users", {
        column: "bio",
        search: "old",
        replacement: "new",
        whereClause: "id = 1",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
          whereClause: "id = 1",
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("test_users.bio", "old", "new", "id = 1");
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          column: "test_users.bio",
          search: "old",
          replacement: "new",
          whereClause: "id = 1",
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("main", "test_users", {
        column: "name",
        limit: 1,
      });
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "main",
          table: "test_users",
          column: "name",
          limit: 1,
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("aux_db", {
        table: "test_users",
        column: "name",
        mode: "left",
      });
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_users",
          column: "name",
          mode: "left",
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("test_users.name", "both", "*#");
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          column: "test_users.name",
          mode: "both",
          characters: "*#",
        }),
        expect.any(Object),
      );

      await (api2.text as any).trim("test_users.name");
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          column: "test_users.name",
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("test_users.bio", {
        search: "old",
        replacement: "new",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          column: "test_users.bio",
          search: "old",
          replacement: "new",
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("test_users.bio", "old", {
        replacement: "new",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          column: "test_users.bio",
          search: "old",
          replacement: "new",
        }),
        expect.any(Object),
      );

      await (api2.text as any).replace("test_users", "bio", "old", {
        replacement: "new",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_users",
          column: "bio",
          search: "old",
          replacement: "new",
        }),
        expect.any(Object),
      );
    });

    it("should handle transactions.execute and exec positional arguments", async () => {
      const executeTool: ToolDefinition = {
        name: "sqlite_transaction_execute",
        description: "Execute",
        group: "transactions",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([executeTool]);
      const txApi = api.transactions as Record<string, (...args: unknown[]) => Promise<unknown>>;

      // 1 positional arg: statements
      await txApi["execute"]?.(["SELECT 1"]);
      expect(executeTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          statements: ["SELECT 1"],
        }),
        expect.any(Object),
      );

      // 2 positional args: statements, rollbackOnError
      await txApi["execute"]?.(["SELECT 1", "SELECT 2"], false);
      expect(executeTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          statements: ["SELECT 1", "SELECT 2"],
          rollbackOnError: false,
        }),
        expect.any(Object),
      );

      // Positional args via alias 'exec'
      await txApi["exec"]?.(["SELECT 1"], false);
      expect(executeTool.handler).toHaveBeenCalledWith(
        expect.objectContaining({
          statements: ["SELECT 1"],
          rollbackOnError: false,
        }),
        expect.any(Object),
      );
    });

    it("should disambiguate readQuery and writeQuery positional args and trailing options objects", async () => {
      const readTool: ToolDefinition = {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        handler: vi.fn().mockResolvedValue({ success: true, rows: [] }),
      };
      const writeTool: ToolDefinition = {
        name: "sqlite_write_query",
        description: "Write",
        group: "core",
        handler: vi.fn().mockResolvedValue({ success: true, rowsAffected: 1 }),
      };

      const api = createSqliteApi([readTool, writeTool]);
      const coreApi = api.core as Record<string, (...args: unknown[]) => Promise<unknown>>;

      // 2nd arg as options object { limit: 5 }
      await coreApi["readQuery"]?.("SELECT * FROM test_users", { limit: 5 });
      expect(readTool.handler).toHaveBeenCalledWith(
        { query: "SELECT * FROM test_users", limit: 5 },
        expect.any(Object),
      );

      // 2nd arg as numeric limit
      await coreApi["readQuery"]?.("SELECT * FROM test_users", 5);
      expect(readTool.handler).toHaveBeenCalledWith(
        { query: "SELECT * FROM test_users", limit: 5 },
        expect.any(Object),
      );

      // 3 positional args: query, params, limit
      await coreApi["readQuery"]?.("SELECT * FROM test_users WHERE id > ?", [1], 3);
      expect(readTool.handler).toHaveBeenCalledWith(
        { query: "SELECT * FROM test_users WHERE id > ?", params: [1], limit: 3 },
        expect.any(Object),
      );

      // 2nd arg as named SQL bind parameter when placeholder :limit is present in query
      await coreApi["readQuery"]?.("SELECT * FROM test_users WHERE id = :limit", { limit: 5 });
      expect(readTool.handler).toHaveBeenCalledWith(
        { query: "SELECT * FROM test_users WHERE id = :limit", params: { limit: 5 } },
        expect.any(Object),
      );

      // writeQuery with 2nd arg as options object { expectedVersion: 1 }
      await coreApi["writeQuery"]?.("UPDATE t SET v = 'x' WHERE id = 1 AND _version = 1", { expectedVersion: 1 });
      expect(writeTool.handler).toHaveBeenCalledWith(
        { query: "UPDATE t SET v = 'x' WHERE id = 1 AND _version = 1", expectedVersion: 1 },
        expect.any(Object),
      );

      // writeQuery with 2nd arg as numeric expectedVersion
      await coreApi["writeQuery"]?.("UPDATE t SET v = 'x' WHERE id = 1 AND _version = 1", 1);
      expect(writeTool.handler).toHaveBeenCalledWith(
        { query: "UPDATE t SET v = 'x' WHERE id = 1 AND _version = 1", expectedVersion: 1 },
        expect.any(Object),
      );
    });

    it("should disambiguate core.count and core.exists positional args and condition objects", async () => {
      const countTool: ToolDefinition = {
        name: "sqlite_count",
        description: "Count",
        group: "core",
        handler: vi.fn().mockResolvedValue({ success: true, count: 1 }),
      };
      const existsTool: ToolDefinition = {
        name: "sqlite_exists",
        description: "Exists",
        group: "core",
        handler: vi.fn().mockResolvedValue({ success: true, exists: true }),
      };

      const api = createSqliteApi([countTool, existsTool]);
      const coreApi = api.core as Record<string, (...args: unknown[]) => Promise<unknown>>;

      // count("test_users", "username") -> { table: "test_users", column: "username" }
      await coreApi["count"]?.("test_users", "username");
      expect(countTool.handler).toHaveBeenCalledWith(
        { table: "test_users", column: "username" },
        expect.any(Object),
      );

      // count("test_orders", "status", true) -> { table: "test_orders", column: "status", distinct: true }
      await coreApi["count"]?.("test_orders", "status", true);
      expect(countTool.handler).toHaveBeenCalledWith(
        { table: "test_orders", column: "status", distinct: true },
        expect.any(Object),
      );

      // count("test_orders", "quantity > 1", "status", true) -> { table: "test_orders", whereClause: "quantity > 1", column: "status", distinct: true }
      await coreApi["count"]?.("test_orders", "quantity > 1", "status", true);
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_orders",
          whereClause: "quantity > 1",
          column: "status",
          distinct: true,
        },
        expect.any(Object),
      );

      // count("test_users", { username: "alice", phone: null }) -> condition map
      await coreApi["count"]?.("test_users", { username: "alice", phone: null });
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_users",
          conditions: [
            { column: "username", operator: "=", value: "alice" },
            { column: "phone", operator: "IS", value: null },
          ],
        },
        expect.any(Object),
      );

      // count("test_users", { column: "username", distinct: true }) -> options object
      await coreApi["count"]?.("test_users", { column: "username", distinct: true });
      expect(countTool.handler).toHaveBeenCalledWith(
        { table: "test_users", column: "username", distinct: true },
        expect.any(Object),
      );

      // count("test_without_rowid", { data: "nonexistent" }) -> condition map (not stripped as tool options)
      await coreApi["count"]?.("test_without_rowid", { data: "nonexistent" });
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_without_rowid",
          conditions: [{ column: "data", operator: "=", value: "nonexistent" }],
        },
        expect.any(Object),
      );

      // count("dot.tbl", '"my.col"') -> quoted column identifier
      await coreApi["count"]?.("dot.tbl", '"my.col"');
      expect(countTool.handler).toHaveBeenCalledWith(
        { table: "dot.tbl", column: '"my.col"' },
        expect.any(Object),
      );

      // count("test_orders", "status", { user_id: 1 }) -> column + condition map
      await coreApi["count"]?.("test_orders", "status", { user_id: 1 });
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_orders",
          column: "status",
          conditions: [{ column: "user_id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // count("test_orders", "status = 'completed'", false) -> whereClause + distinct
      await coreApi["count"]?.("test_orders", "status = 'completed'", false);
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_orders",
          whereClause: "status = 'completed'",
          distinct: false,
        },
        expect.any(Object),
      );

      // count("test_orders", "status", true, { user_id: 1 }) -> column + distinct + conditions
      await coreApi["count"]?.("test_orders", "status", true, { user_id: 1 });
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_orders",
          column: "status",
          distinct: true,
          conditions: [{ column: "user_id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // count("test_orders", { user_id: 1 }, true, "status") -> conditions + distinct + column
      await coreApi["count"]?.("test_orders", { user_id: 1 }, true, "status");
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_orders",
          conditions: [{ column: "user_id", operator: "=", value: 1 }],
          distinct: true,
          column: "status",
        },
        expect.any(Object),
      );

      // count("test_users", '[{"column":"role","operator":"IN","value":["admin","user"]}]') -> JSON condition string mapped to conditions
      await coreApi["count"]?.(
        "test_users",
        '[{"column":"role","operator":"IN","value":["admin","user"]}]',
      );
      expect(countTool.handler).toHaveBeenCalledWith(
        {
          table: "test_users",
          conditions:
            '[{"column":"role","operator":"IN","value":["admin","user"]}]',
        },
        expect.any(Object),
      );

      // exists("test_users", { column: "username", operator: "=", value: "alice" }) -> single WhereCondition object
      await coreApi["exists"]?.("test_users", {
        column: "username",
        operator: "=",
        value: "alice",
      });
      expect(existsTool.handler).toHaveBeenCalledWith(
        {
          table: "test_users",
          conditions: [{ column: "username", operator: "=", value: "alice" }],
        },
        expect.any(Object),
      );

      // exists("test_users", { username: "alice" }) -> condition map
      await coreApi["exists"]?.("test_users", { username: "alice" });
      expect(existsTool.handler).toHaveBeenCalledWith(
        {
          table: "test_users",
          conditions: [{ column: "username", operator: "=", value: "alice" }],
        },
        expect.any(Object),
      );
    });

    it("should disambiguate introspection.schemaDiff and introspection.constraintAnalysis positional args", async () => {
      const diffTool: ToolDefinition = {
        name: "sqlite_schema_diff",
        description: "Diff",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const constraintsTool: ToolDefinition = {
        name: "sqlite_constraint_analysis",
        description: "Constraints",
        group: "introspection",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([diffTool, constraintsTool]);
      const introApi = api.introspection as Record<string, (...args: unknown[]) => Promise<unknown>>;

      const snapA = { tables: [{ name: "t1", columnCount: 1 }] };
      const snapB = { tables: [{ name: "t1", columnCount: 2 }] };

      // 2 object snapshots: schemaDiff(snapA, snapB)
      await introApi["schemaDiff"]?.(snapA, snapB);
      expect(diffTool.handler).toHaveBeenCalledWith(
        { baseline: snapA, target: snapB },
        expect.any(Object),
      );

      // diff alias with "current", snapB, boolean excludeSystemTables
      await introApi["diff"]?.("current", snapB, false);
      expect(diffTool.handler).toHaveBeenCalledWith(
        { baseline: "current", target: snapB, excludeSystemTables: false },
        expect.any(Object),
      );

      // constraintAnalysis with single array arg -> { checks }
      await introApi["constraintAnalysis"]?.(["missing_pk", "unindexed_fk"]);
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { checks: ["missing_pk", "unindexed_fk"] },
        expect.any(Object),
      );

      // constraints alias with single boolean arg -> { excludeSystemTables }
      await introApi["constraints"]?.(false);
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { excludeSystemTables: false },
        expect.any(Object),
      );

      // constraintAnalysis(table, excludeSystemTables) -> { table, excludeSystemTables }
      await introApi["constraintAnalysis"]?.("orders", false);
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { table: "orders", excludeSystemTables: false },
        expect.any(Object),
      );

      // schemaDiff with 4 args: (baseline, target, excludeSystemTables, sections)
      await introApi["schemaDiff"]?.("current", snapB, false, ["tables"]);
      expect(diffTool.handler).toHaveBeenCalledWith(
        {
          baseline: "current",
          target: snapB,
          excludeSystemTables: false,
          sections: ["tables"],
        },
        expect.any(Object),
      );

      // constraintAnalysis with multiple check strings -> { checks }
      await introApi["constraintAnalysis"]?.("missing_pk", "unindexed_fk", false);
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        {
          checks: ["missing_pk", "unindexed_fk"],
          excludeSystemTables: false,
        },
        expect.any(Object),
      );

      // constraintAnalysis("main") -> { schema: "main" }
      await introApi["constraintAnalysis"]?.("main");
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { schema: "main" },
        expect.any(Object),
      );

      // constraintAnalysis("main", ["missing_pk"]) -> { schema: "main", checks: ["missing_pk"] }
      await introApi["constraintAnalysis"]?.("main", ["missing_pk"]);
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { schema: "main", checks: ["missing_pk"] },
        expect.any(Object),
      );
    });

    it("should handle json.insert and json.update positional arguments and object disambiguation", async () => {
      const insertTool: ToolDefinition = {
        name: "sqlite_json_insert",
        description: "JSON insert",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const updateTool: ToolDefinition = {
        name: "sqlite_json_update",
        description: "JSON update",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([insertTool, updateTool]);
      const jsonApi = api.json as Record<string, (...args: unknown[]) => Promise<unknown>>;

      // 4 positional args: insert(table, column, data, otherColumns)
      await jsonApi["insert"]?.("docs", "data", { title: "Hello" }, { extra: "val", num: 1 });
      expect(insertTool.handler).toHaveBeenCalledWith(
        { table: "docs", column: "data", data: { title: "Hello" }, otherColumns: { extra: "val", num: 1 } },
        expect.any(Object),
      );

      // 4 positional args with object value: update(table, column, path, objectValue)
      await jsonApi["update"]?.("docs", "data", "$.meta", { views: 20, likes: 5 });
      expect(updateTool.handler).toHaveBeenCalledWith(
        { table: "docs", column: "data", path: "$.meta", value: { views: 20, likes: 5 } },
        expect.any(Object),
      );

      // 5 positional args with condition map: update(table, column, path, value, conditions)
      await jsonApi["update"]?.("docs", "data", "$.title", "New", { id: 1 });
      expect(updateTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          path: "$.title",
          value: "New",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // 5 positional args with SQL whereClause string: update(table, column, path, value, whereClause)
      await jsonApi["update"]?.("docs", "data", "$.title", "New", "id = 1");
      expect(updateTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          path: "$.title",
          value: "New",
          whereClause: "id = 1",
        },
        expect.any(Object),
      );

      // 4 positional args + trailing options object: update(table, column, path, value, { whereClause, expectedVersion })
      await jsonApi["update"]?.("docs", "data", "$.title", "New", {
        whereClause: "id = 1",
        expectedVersion: 2,
      });
      expect(updateTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          path: "$.title",
          value: "New",
          whereClause: "id = 1",
          expectedVersion: 2,
        },
        expect.any(Object),
      );
    });

    it("should handle json.storageInfo and json.jsonbConvert positional arguments and aliases", async () => {
      const storageTool: ToolDefinition = {
        name: "sqlite_json_storage_info",
        description: "Storage info",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const convertTool: ToolDefinition = {
        name: "sqlite_jsonb_convert",
        description: "JSONB convert",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([storageTool, convertTool]);
      const jsonApi = api.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // storage(table, column, sampleSize, conditions)
      await jsonApi["storage"]?.("docs", "data", 15, { id: 1 });
      expect(storageTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          sampleSize: 15,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // storageInfo(table, column, conditions)
      await jsonApi["storageInfo"]?.("docs", "data", "id = 1");
      expect(storageTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          whereClause: "id = 1",
        },
        expect.any(Object),
      );

      // convert(table, column, conditions, expectedVersion)
      await jsonApi["convert"]?.("docs", "data", { id: 1 }, 2);
      expect(convertTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 2,
        },
        expect.any(Object),
      );

      // toJsonb(table, column, { whereClause, expectedVersion })
      await jsonApi["toJsonb"]?.("docs", "data", {
        whereClause: "id = 1",
        expectedVersion: 3,
      });
      expect(convertTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          whereClause: "id = 1",
          expectedVersion: 3,
        },
        expect.any(Object),
      );
    });

    it("should handle migrationRecord, migrationApply, and migrationRollback positional arguments", async () => {
      const recordTool: ToolDefinition = {
        name: "sqlite_migration_record",
        description: "Migration record",
        group: "migration",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const applyTool: ToolDefinition = {
        name: "sqlite_migration_apply",
        description: "Migration apply",
        group: "migration",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const rollbackTool: ToolDefinition = {
        name: "sqlite_migration_rollback",
        description: "Migration rollback",
        group: "migration",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([recordTool, applyTool, rollbackTool]);
      const migrationApi = api.migration as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await migrationApi["migrationRecord"]?.(
        "1.0.0",
        "CREATE TABLE t (id INT)",
        "Initial schema",
        "DROP TABLE t",
        "prisma",
        "ci-bot",
        "2024-01-01T00:00:00.000Z",
      );
      expect(recordTool.handler).toHaveBeenCalledWith(
        {
          version: "1.0.0",
          sql: "CREATE TABLE t (id INT)",
          description: "Initial schema",
          rollbackSql: "DROP TABLE t",
          sourceSystem: "prisma",
          appliedBy: "ci-bot",
          appliedAt: "2024-01-01T00:00:00.000Z",
        },
        expect.any(Object),
      );

      await migrationApi["apply"]?.(
        "2.0.0",
        "CREATE TABLE t2 (id INT)",
        "Second schema",
        "DROP TABLE t2",
        "drizzle",
        "deploy-agent",
        "2024-02-01T00:00:00.000Z",
      );
      expect(applyTool.handler).toHaveBeenCalledWith(
        {
          version: "2.0.0",
          sql: "CREATE TABLE t2 (id INT)",
          description: "Second schema",
          rollbackSql: "DROP TABLE t2",
          sourceSystem: "drizzle",
          appliedBy: "deploy-agent",
          appliedAt: "2024-02-01T00:00:00.000Z",
        },
        expect.any(Object),
      );

      await migrationApi["migrationRollback"]?.("2.0.0");
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { version: "2.0.0" },
        expect.any(Object),
      );

      await migrationApi["rollback"]?.(1);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { id: 1 },
        expect.any(Object),
      );

      await migrationApi["undo"]?.("2.0.0", true);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { version: "2.0.0", dryRun: true },
        expect.any(Object),
      );

      await migrationApi["migrationRollback"]?.(1, true);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { id: 1, dryRun: true },
        expect.any(Object),
      );

      await migrationApi["migrationRollback"]?.(1, "2.0.0", true);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { id: 1, version: "2.0.0", dryRun: true },
        expect.any(Object),
      );

      await migrationApi["migrationRollback"]?.("2.0.0", null, true);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { version: "2.0.0", id: null, dryRun: true },
        expect.any(Object),
      );

      const historyTool: ToolDefinition = {
        name: "sqlite_migration_history",
        description: "Migration history",
        group: "migration",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const apiWithHistory = createSqliteApi([historyTool]);
      const histApi = apiWithHistory.migration as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await histApi["migrationHistory"]?.(10);
      expect(historyTool.handler).toHaveBeenCalledWith(
        { limit: 10 },
        expect.any(Object),
      );

      await histApi["history"]?.(true);
      expect(historyTool.handler).toHaveBeenCalledWith(
        { compact: true },
        expect.any(Object),
      );

      await histApi["log"]?.("applied", "agent", 5, 10, true);
      expect(historyTool.handler).toHaveBeenCalledWith(
        {
          status: "applied",
          sourceSystem: "agent",
          limit: 5,
          offset: 10,
          compact: true,
        },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.(undefined, "prisma");
      expect(historyTool.handler).toHaveBeenCalledWith(
        { sourceSystem: "prisma" },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.("25");
      expect(historyTool.handler).toHaveBeenCalledWith(
        { limit: "25" },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.("true");
      expect(historyTool.handler).toHaveBeenCalledWith(
        { compact: "true" },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.(10n);
      expect(historyTool.handler).toHaveBeenCalledWith(
        { limit: 10n },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.("agent", "applied", 5n);
      expect(historyTool.handler).toHaveBeenCalledWith(
        { sourceSystem: "agent", status: "applied", limit: 5n },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.("agent", {
        status: "applied",
        limit: 5,
      });
      expect(historyTool.handler).toHaveBeenCalledWith(
        { sourceSystem: "agent", status: "applied", limit: 5 },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.(5, { limit: 10, compact: true });
      expect(historyTool.handler).toHaveBeenCalledWith(
        { offset: 5, limit: 10, compact: true },
        expect.any(Object),
      );

      await histApi["migrationHistory"]?.(new Set([{ compact: true }]));
      expect(historyTool.handler).toHaveBeenCalledWith(
        { compact: true },
        expect.any(Object),
      );

      await migrationApi["migrationRollback"]?.(1n, true);
      expect(rollbackTool.handler).toHaveBeenCalledWith(
        { id: 1n, dryRun: true },
        expect.any(Object),
      );
    });

    it("should disambiguate schema.alterTable positional arguments by operation", async () => {
      const alterTool: ToolDefinition = {
        name: "sqlite_alter_table",
        description: "Alter table",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const constraintsTool: ToolDefinition = {
        name: "sqlite_list_constraints",
        description: "List constraints",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([alterTool, constraintsTool]);
      const schemaApi = api.schema as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await schemaApi["alterTable"]?.(
        "users",
        "add_column",
        "age",
        "INTEGER",
        false,
        0,
      );
      expect(alterTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          operation: "add_column",
          column: "age",
          type: "INTEGER",
          nullable: false,
          defaultValue: 0,
        },
        expect.any(Object),
      );

      await schemaApi["alter"]?.("users", "rename_column", "age", "user_age");
      expect(alterTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          operation: "rename_column",
          column: "age",
          newName: "user_age",
        },
        expect.any(Object),
      );

      await schemaApi["alterTable"]?.("users", "drop_column", "user_age");
      expect(alterTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          operation: "drop_column",
          column: "user_age",
        },
        expect.any(Object),
      );

      await schemaApi["alterTable"]?.("users", "rename_table", "accounts");
      expect(alterTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          operation: "rename_table",
          newName: "accounts",
        },
        expect.any(Object),
      );

      await schemaApi["constraints"]?.("accounts");
      expect(constraintsTool.handler).toHaveBeenCalledWith(
        { table: "accounts" },
        expect.any(Object),
      );
    });

    it("should normalize positional arguments and aliases for statsTopN and statsDistinct", async () => {
      const topNTool: ToolDefinition = {
        name: "sqlite_stats_top_n",
        description: "Top N",
        group: "stats",
        handler: vi.fn().mockResolvedValue({}),
      };
      const distinctTool: ToolDefinition = {
        name: "sqlite_stats_distinct",
        description: "Distinct",
        group: "stats",
        handler: vi.fn().mockResolvedValue({}),
      };
      const api = createSqliteApi([topNTool, distinctTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await statsApi["topN"]?.("sales", "price", 3, ["id", "price"]);
      expect(topNTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "price",
          n: 3,
          selectColumns: ["id", "price"],
        },
        expect.any(Object),
      );

      await statsApi["top"]?.("sales", "price", "asc", [
        { column: "category", operator: "=", value: "Fruit" },
      ]);
      expect(topNTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "price",
          orderDirection: "asc",
          conditions: [{ column: "category", operator: "=", value: "Fruit" }],
        },
        expect.any(Object),
      );

      await statsApi["distinct"]?.("sales", "category", [
        { column: "price", operator: ">", value: 1 },
      ]);
      expect(distinctTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "category",
          conditions: [{ column: "price", operator: ">", value: 1 }],
        },
        expect.any(Object),
      );
    });

    it("should normalize positional arguments and aliases for statsOutliers and statsRegression", async () => {
      const outliersTool: ToolDefinition = {
        name: "sqlite_stats_outliers",
        description: "Outliers",
        group: "stats",
        handler: vi.fn().mockResolvedValue({}),
      };
      const regressionTool: ToolDefinition = {
        name: "sqlite_stats_regression",
        description: "Regression",
        group: "stats",
        handler: vi.fn().mockResolvedValue({}),
      };
      const api = createSqliteApi([outliersTool, regressionTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await statsApi["outliers"]?.("sales", "price", "zscore", 2.0, 10);
      expect(outliersTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "price",
          method: "zscore",
          threshold: 2.0,
          maxOutliers: 10,
        },
        expect.any(Object),
      );

      await statsApi["outlier"]?.("sales", "price", "price > 1");
      expect(outliersTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "price",
          whereClause: "price > 1",
        },
        expect.any(Object),
      );

      await statsApi["regression"]?.("sales", "quantity", "price", 2);
      expect(regressionTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          xColumn: "quantity",
          yColumn: "price",
          degree: 2,
        },
        expect.any(Object),
      );

      await statsApi["regress"]?.("sales", ["quantity", "price"], 3, "price > 0");
      expect(regressionTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          columns: ["quantity", "price"],
          degree: 3,
          whereClause: "price > 0",
        },
        expect.any(Object),
      );
    });

    it("should disambiguate windowRunningTotal and windowMovingAvg positional arguments and aliases", async () => {
      const rtTool: ToolDefinition = {
        name: "sqlite_window_running_total",
        description: "Running total",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const maTool: ToolDefinition = {
        name: "sqlite_window_moving_avg",
        description: "Moving avg",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([rtTool, maTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await statsApi["windowRunningTotal"]?.("sales", "amount", "id", 10, 5);
      expect(rtTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          limit: 10,
          offset: 5,
        },
        expect.any(Object),
      );

      await statsApi["cumsum"]?.("sales", "amount", "region", "id DESC", 10);
      expect(rtTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          partitionBy: "region",
          orderBy: "id DESC",
          limit: 10,
        },
        expect.any(Object),
      );

      await statsApi["windowMovingAvg"]?.("sales", "amount", "id", 3, "region", 10, 2);
      expect(maTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          windowSize: 3,
          partitionBy: "region",
          limit: 10,
          offset: 2,
        },
        expect.any(Object),
      );

      await statsApi["rollingAvg"]?.("sales", "amount", "region", "id DESC", 3, 10);
      expect(maTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          partitionBy: "region",
          orderBy: "id DESC",
          windowSize: 3,
          limit: 10,
        },
        expect.any(Object),
      );

      await statsApi["movingAvg"]?.("sales", "amount", "id", { windowSize: 4, preceding: 2 });
      expect(maTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          orderBy: "id",
          windowSize: 4,
          preceding: 2,
        },
        expect.any(Object),
      );

      await statsApi["windowRunningTotal"]?.("sales", "amount", "region", { orderBy: "id DESC", limit: 3 });
      expect(rtTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          partitionBy: "region",
          orderBy: "id DESC",
          limit: 3,
        },
        expect.any(Object),
      );

      await statsApi["windowMovingAvg"]?.("sales", "amount", 3, "id DESC");
      expect(maTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          windowSize: 3,
          orderBy: "id DESC",
        },
        expect.any(Object),
      );

      await statsApi["windowMovingAvg"]?.("sales", "amount", "region", { orderBy: "id DESC", windowSize: 3 });
      expect(maTool.handler).toHaveBeenCalledWith(
        {
          table: "sales",
          column: "amount",
          partitionBy: "region",
          orderBy: "id DESC",
          windowSize: 3,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments for text.split and text.concat", async () => {
      const splitTool: ToolDefinition = {
        name: "sqlite_text_split",
        description: "Split",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const concatTool: ToolDefinition = {
        name: "sqlite_text_concat",
        description: "Concat",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([splitTool, concatTool]);
      const textApi = api.text as Record<string, (...args: unknown[]) => Promise<unknown>>;

      await textApi["split"]?.("users", "tags", ",", 10, 5, 3, true);
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "tags",
          delimiter: ",",
          limit: 10,
          offset: 5,
          maxSplits: 3,
          trim: true,
        },
        expect.any(Object),
      );

      await textApi["split"]?.("users", "tags", ",", { id: 1 }, 5);
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "tags",
          delimiter: ",",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["split"]?.("users", "tags", ",", { trim: true, maxSplits: 2 });
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "tags",
          delimiter: ",",
          trim: true,
          maxSplits: 2,
        },
        expect.any(Object),
      );

      await textApi["concat"]?.("users", ["first", "last"], " ", { id: 1 }, 10, 2);
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          columns: ["first", "last"],
          separator: " ",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 10,
          offset: 2,
        },
        expect.any(Object),
      );

      await textApi["concat"]?.("users", ["first", "last"], 10);
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          columns: ["first", "last"],
          limit: 10,
        },
        expect.any(Object),
      );

      await textApi["concat"]?.("users", "first", "last", " ");
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          columns: ["first", "last"],
          separator: " ",
        },
        expect.any(Object),
      );

      await textApi["concat"]?.("dot.split_tbl", "my.col", '"other.col"', " | ");
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          table: "dot.split_tbl",
          columns: ["my.col", '"other.col"'],
          separator: " | ",
        },
        expect.any(Object),
      );

      // Schema-first & trailing options & 2-part column-only & Set disambiguation
      await textApi["split"]?.("main", "users", { column: "email", delimiter: "@" });
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          schema: "main",
          table: "users",
          column: "email",
          delimiter: "@",
        },
        expect.any(Object),
      );

      await textApi["split"]?.("aux_db", "items", "a", ",", { id: 1 }, 5, 0, 2, true);
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          schema: "aux_db",
          table: "items",
          column: "a",
          delimiter: ",",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
          offset: 0,
          maxSplits: 2,
          trim: true,
        },
        expect.any(Object),
      );

      await textApi["split"]?.("users.email", "@");
      expect(splitTool.handler).toHaveBeenCalledWith(
        {
          column: "users.email",
          delimiter: "@",
        },
        expect.any(Object),
      );

      await textApi["concat"]?.("aux_db", "items", new Set(["a", "b"]), "|", { id: 1 }, 5, 0);
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          schema: "aux_db",
          table: "items",
          columns: ["a", "b"],
          separator: "|",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
          offset: 0,
        },
        expect.any(Object),
      );

      await textApi["concat"]?.(["users.first", "users.last"], ":");
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          columns: ["users.first", "users.last"],
          separator: ":",
        },
        expect.any(Object),
      );

      await textApi["concat"]?.(["users.first", "users.last"]);
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          columns: ["users.first", "users.last"],
        },
        expect.any(Object),
      );

      const colSet = new Set(["users.first", "users.last"]);
      await textApi["concat"]?.(colSet);
      expect(concatTool.handler).toHaveBeenCalledWith(
        {
          columns: colSet,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments for text.case, text.upper, text.lower, and text.substring", async () => {
      const caseTool: ToolDefinition = {
        name: "sqlite_text_case",
        description: "Case",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const substringTool: ToolDefinition = {
        name: "sqlite_text_substring",
        description: "Substring",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([caseTool, substringTool]);
      const textApi = api.text as Record<string, (...args: unknown[]) => Promise<unknown>>;

      await textApi["case"]?.("users", "name", "upper", { id: 1 }, 5, 2);
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
          offset: 2,
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("users", "name", { id: 2 }, 3);
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          conditions: [{ column: "id", operator: "=", value: 2 }],
          limit: 3,
        },
        expect.any(Object),
      );

      await textApi["lower"]?.("users", "name", 10);
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "lower",
          limit: 10,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users", "email", 1, 5, { id: 1 }, 10, 0);
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "email",
          start: 1,
          length: 5,
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 10,
          offset: 0,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users", "email", -3, { id: 1 }, 5);
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "email",
          start: -3,
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users", "email", 2, { length: 4, limit: 5 });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "email",
          start: 2,
          length: 4,
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["case"]?.("users", "name", "upper", {
        type: "vip",
        mode: "fast",
        size: "large",
      });
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          conditions: [
            { column: "type", operator: "=", value: "vip" },
            { column: "mode", operator: "=", value: "fast" },
            { column: "size", operator: "=", value: "large" },
          ],
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("users", "name", { mode: "fast", type: "vip" });
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          conditions: [
            { column: "mode", operator: "=", value: "fast" },
            { column: "type", operator: "=", value: "vip" },
          ],
        },
        expect.any(Object),
      );

      await textApi["case"]?.("users", "name", "upper", '{"id":1}');
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          conditions: '{"id":1}',
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users", "email", 1, 5, {
        type: "vip",
        mode: "fast",
        size: "large",
      });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "email",
          start: 1,
          length: 5,
          conditions: [
            { column: "type", operator: "=", value: "vip" },
            { column: "mode", operator: "=", value: "fast" },
            { column: "size", operator: "=", value: "large" },
          ],
        },
        expect.any(Object),
      );

      await textApi["substr"]?.("users", "email", 1, 5, '{"id":1}');
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "email",
          start: 1,
          length: 5,
          conditions: '{"id":1}',
        },
        expect.any(Object),
      );

      // Qualified column positional calls & numeric string limit in fixed-mode methods
      await textApi["case"]?.("users.name", "upper", 5);
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          column: "users.name",
          mode: "upper",
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("users.name", 5);
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          column: "users.name",
          mode: "upper",
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("users", "name", "10");
      expect(caseTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "name",
          mode: "upper",
          limit: "10",
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users.email", 1, 4, { limit: 2 });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          column: "users.email",
          start: 1,
          length: 4,
          limit: 2,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("users.email", { start: 1, length: 4 });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          column: "users.email",
          start: 1,
          length: 4,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate schema-first, qualified-column, and trailing options for text.fuzzyMatch and text.phoneticMatch", async () => {
      const fuzzyTool: ToolDefinition = {
        name: "sqlite_fuzzy_match",
        description: "Fuzzy match",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const phoneticTool: ToolDefinition = {
        name: "sqlite_phonetic_match",
        description: "Phonetic match",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([fuzzyTool, phoneticTool]);
      const textApi = api.text as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await textApi["fuzzyMatch"]?.("main", "users", {
        column: "name",
        search: "Alice",
        maxDistance: 2,
      });
      expect(fuzzyTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "name",
          search: "Alice",
          maxDistance: 2,
        },
        expect.any(Object),
      );

      await textApi["fuzzy"]?.("main", "users", "name", {
        search: "Alice",
        tokenize: false,
      });
      expect(fuzzyTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "name",
          search: "Alice",
          tokenize: false,
        },
        expect.any(Object),
      );

      await textApi["fuzzyMatch"]?.("users.name", "Alice", 2, false);
      expect(fuzzyTool.handler).toHaveBeenLastCalledWith(
        {
          column: "users.name",
          search: "Alice",
          maxDistance: 2,
          tokenize: false,
        },
        expect.any(Object),
      );

      await textApi["fuzzy"]?.("users.name", {
        query: "Alice",
        maxDistance: 1,
      });
      expect(fuzzyTool.handler).toHaveBeenLastCalledWith(
        {
          column: "users.name",
          query: "Alice",
          maxDistance: 1,
        },
        expect.any(Object),
      );

      await textApi["phoneticMatch"]?.("main", "users", {
        column: "name",
        search: "Stephen",
        method: "metaphone",
      });
      expect(phoneticTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "name",
          search: "Stephen",
          method: "metaphone",
        },
        expect.any(Object),
      );

      await textApi["phonetic"]?.("main", "users", "name", {
        search: "Stephen",
        algorithm: "soundex",
        includeRowData: true,
      });
      expect(phoneticTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "name",
          search: "Stephen",
          algorithm: "soundex",
          includeRowData: true,
        },
        expect.any(Object),
      );

      await textApi["phoneticMatch"]?.(
        "users.name",
        "Stephen",
        "metaphone",
        { id: 1 },
        5,
        0,
        true,
      );
      expect(phoneticTool.handler).toHaveBeenLastCalledWith(
        {
          column: "users.name",
          search: "Stephen",
          algorithm: "metaphone",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
          offset: 0,
          includeRowData: true,
        },
        expect.any(Object),
      );

      await textApi["phonetic"]?.("users.name", {
        query: "Stephen",
        method: "metaphone",
      });
      expect(phoneticTool.handler).toHaveBeenLastCalledWith(
        {
          column: "users.name",
          query: "Stephen",
          method: "metaphone",
        },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments for vector.count and vector.stats", async () => {
      const vecCountTool: ToolDefinition = {
        name: "sqlite_vector_count",
        description: "Vector count",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true, count: 1 }),
      };
      const vecStatsTool: ToolDefinition = {
        name: "sqlite_vector_stats",
        description: "Vector stats",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true, sampleSize: 1 }),
      };

      const api = createSqliteApi([vecCountTool, vecStatsTool]);
      const vecApi = api.vector as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // count("docs", 3) -> { table: "docs", dimensions: 3 }
      await vecApi["count"]?.("docs", 3);
      expect(vecCountTool.handler).toHaveBeenCalledWith(
        { table: "docs", dimensions: 3 },
        expect.any(Object),
      );

      // count("docs", "embedding") -> { table: "docs", vectorColumn: "embedding" }
      await vecApi["count"]?.("docs", "embedding");
      expect(vecCountTool.handler).toHaveBeenCalledWith(
        { table: "docs", vectorColumn: "embedding" },
        expect.any(Object),
      );

      // count("docs", "embedding", 8) -> { table: "docs", vectorColumn: "embedding", dimensions: 8 }
      await vecApi["count"]?.("docs", "embedding", 8);
      expect(vecCountTool.handler).toHaveBeenCalledWith(
        { table: "docs", vectorColumn: "embedding", dimensions: 8 },
        expect.any(Object),
      );

      // stats("docs", 25) -> { table: "docs", sampleSize: 25 }
      await vecApi["stats"]?.("docs", 25);
      expect(vecStatsTool.handler).toHaveBeenCalledWith(
        { table: "docs", sampleSize: 25 },
        expect.any(Object),
      );

      // stats("docs", "embedding", 25) -> { table: "docs", vectorColumn: "embedding", sampleSize: 25 }
      await vecApi["stats"]?.("docs", "embedding", 25);
      expect(vecStatsTool.handler).toHaveBeenCalledWith(
        { table: "docs", vectorColumn: "embedding", sampleSize: 25 },
        expect.any(Object),
      );

      // vectorStats("docs", 25, "embedding") -> { table: "docs", sampleSize: 25, vectorColumn: "embedding" }
      await vecApi["vectorStats"]?.("docs", 25, "embedding");
      expect(vecStatsTool.handler).toHaveBeenCalledWith(
        { table: "docs", sampleSize: 25, vectorColumn: "embedding" },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments and aliases for admin.virtualTableInfo and admin.dropVirtualTable", async () => {
      const vtInfoTool: ToolDefinition = {
        name: "sqlite_virtual_table_info",
        description: "Virtual table info",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const dropVtTool: ToolDefinition = {
        name: "sqlite_drop_virtual_table",
        description: "Drop virtual table",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vtInfoTool, dropVtTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // virtualTableInfo("fts_docs", "temp") -> { tableName: "fts_docs", schema: "temp" }
      await adminApi["virtualTableInfo"]?.("fts_docs", "temp");
      expect(vtInfoTool.handler).toHaveBeenCalledWith(
        { tableName: "fts_docs", schema: "temp" },
        expect.any(Object),
      );

      // vtableInfo("temp", "fts_docs") -> { schema: "temp", tableName: "fts_docs" }
      await adminApi["vtableInfo"]?.("temp", "fts_docs");
      expect(vtInfoTool.handler).toHaveBeenCalledWith(
        { schema: "temp", tableName: "fts_docs" },
        expect.any(Object),
      );

      // dropVirtualTable("fts_docs", true) -> { tableName: "fts_docs", ifExists: true }
      await adminApi["dropVirtualTable"]?.("fts_docs", true);
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { tableName: "fts_docs", ifExists: true },
        expect.any(Object),
      );

      // dropVirtualTable("fts_docs", "temp") -> { tableName: "fts_docs", schema: "temp" }
      await adminApi["dropVirtualTable"]?.("fts_docs", "temp");
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { tableName: "fts_docs", schema: "temp" },
        expect.any(Object),
      );

      // dropVtable("fts_docs", "temp", true) -> { tableName: "fts_docs", schema: "temp", ifExists: true }
      await adminApi["dropVtable"]?.("fts_docs", "temp", true);
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { tableName: "fts_docs", schema: "temp", ifExists: true },
        expect.any(Object),
      );

      // dropVirtualTable("temp", "fts_docs", false) -> { schema: "temp", tableName: "fts_docs", ifExists: false }
      await adminApi["dropVirtualTable"]?.("temp", "fts_docs", false);
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { schema: "temp", tableName: "fts_docs", ifExists: false },
        expect.any(Object),
      );

      // dropVirtualTable("temp", true, "fts_docs") -> { schema: "temp", ifExists: true, tableName: "fts_docs" }
      await adminApi["dropVirtualTable"]?.("temp", true, "fts_docs");
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { schema: "temp", ifExists: true, tableName: "fts_docs" },
        expect.any(Object),
      );

      // dropVirtualTable(true, "fts_docs") -> { ifExists: true, tableName: "fts_docs" }
      await adminApi["dropVirtualTable"]?.(true, "fts_docs");
      expect(dropVtTool.handler).toHaveBeenCalledWith(
        { ifExists: true, tableName: "fts_docs" },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments and aliases for admin.vacuum and admin.listVirtualTables", async () => {
      const vacuumTool: ToolDefinition = {
        name: "sqlite_vacuum",
        description: "Vacuum database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const listVtTool: ToolDefinition = {
        name: "sqlite_list_virtual_tables",
        description: "List virtual tables",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vacuumTool, listVtTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // vacuum("false") -> { analyze: "false" }
      await adminApi["vacuum"]?.("false");
      expect(vacuumTool.handler).toHaveBeenCalledWith(
        { analyze: "false" },
        expect.any(Object),
      );

      // vacuum(0, "main") -> { analyze: 0, schema: "main" }
      await adminApi["vacuum"]?.(0, "main");
      expect(vacuumTool.handler).toHaveBeenCalledWith(
        { analyze: 0, schema: "main" },
        expect.any(Object),
      );

      // listVirtualTables('"main"') -> { schema: '"main"' }
      await adminApi["listVirtualTables"]?.('"main"');
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { schema: '"main"' },
        expect.any(Object),
      );

      // vtables("main", "test_articles*") -> { schema: "main", pattern: "test_articles*" }
      await adminApi["vtables"]?.("main", "test_articles*");
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { schema: "main", pattern: "test_articles*" },
        expect.any(Object),
      );

      // listVtables("test_articles*", "main") -> { pattern: "test_articles*", schema: "main" }
      await adminApi["listVtables"]?.("test_articles*", "main");
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { pattern: "test_articles*", schema: "main" },
        expect.any(Object),
      );

      // listVirtualTables("att_db", "dot.rtree") -> { schema: "att_db", pattern: "dot.rtree" }
      await adminApi["listVirtualTables"]?.("att_db", "dot.rtree");
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { schema: "att_db", pattern: "dot.rtree" },
        expect.any(Object),
      );

      // listVirtualTables("main", { pattern: "%fts%" }) -> { schema: "main", pattern: "%fts%" }
      await adminApi["listVirtualTables"]?.("main", { pattern: "%fts%" });
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { schema: "main", pattern: "%fts%" },
        expect.any(Object),
      );

      // listVirtualTables("att_db", { filter: "%rtree%" }) -> { schema: "att_db", filter: "%rtree%" }
      await adminApi["listVirtualTables"]?.("att_db", { filter: "%rtree%" });
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { schema: "att_db", filter: "%rtree%" },
        expect.any(Object),
      );

      // listVirtualTables("%fts%", { schema: "main" }) -> { pattern: "%fts%", schema: "main" }
      await adminApi["listVirtualTables"]?.("%fts%", { schema: "main" });
      expect(listVtTool.handler).toHaveBeenCalledWith(
        { pattern: "%fts%", schema: "main" },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments for admin.attachDatabase and admin.detachDatabase", async () => {
      const attachTool: ToolDefinition = {
        name: "sqlite_attach_database",
        description: "Attach database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const detachTool: ToolDefinition = {
        name: "sqlite_detach_database",
        description: "Detach database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([attachTool, detachTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Standard order: (filepath, alias)
      await adminApi["attachDatabase"]?.(":memory:", "mem_db");
      expect(attachTool.handler).toHaveBeenCalledWith(
        { filepath: ":memory:", alias: "mem_db" },
        expect.any(Object),
      );

      // Reversed order with :memory:: (alias, filepath)
      await adminApi["attach"]?.("mem_db", ":memory:");
      expect(attachTool.handler).toHaveBeenCalledWith(
        { alias: "mem_db", filepath: ":memory:" },
        expect.any(Object),
      );

      // Reversed order with empty string "" (unnamed temp DB): (alias, filepath)
      await adminApi["attachDatabase"]?.("temp_db", "");
      expect(attachTool.handler).toHaveBeenCalledWith(
        { alias: "temp_db", filepath: "" },
        expect.any(Object),
      );

      // Reversed order with non-db file extension: (alias, filepath)
      await adminApi["attachDatabase"]?.("bad_db", "dump.sql");
      expect(attachTool.handler).toHaveBeenCalledWith(
        { alias: "bad_db", filepath: "dump.sql" },
        expect.any(Object),
      );

      // Single positional for detachDatabase / detach
      await adminApi["detachDatabase"]?.("mem_db");
      expect(detachTool.handler).toHaveBeenCalledWith(
        { alias: "mem_db" },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments and condition maps for geo.distance and geo.nearby", async () => {
      const distTool: ToolDefinition = {
        name: "sqlite_geo_distance",
        description: "Geo distance",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const nearbyTool: ToolDefinition = {
        name: "sqlite_geo_nearby",
        description: "Geo nearby",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([distTool, nearbyTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // distance with two point objects + unit
      await geoApi["distance"]?.(
        { lat: 40.7128, lon: -74.006 },
        { latitude: 34.0522, longitude: -118.2437 },
        "miles",
      );
      expect(distTool.handler).toHaveBeenCalledWith(
        {
          lat1: 40.7128,
          lon1: -74.006,
          lat2: 34.0522,
          lon2: -118.2437,
          unit: "miles",
        },
        expect.any(Object),
      );

      // nearby with positional condition map containing 'type' column (should not be dropped as tool option)
      await geoApi["nearby"]?.(
        "test_locations",
        "latitude",
        "longitude",
        48.8566,
        2.3522,
        10,
        { type: "museum" },
      );
      expect(nearbyTool.handler).toHaveBeenCalledWith(
        {
          table: "test_locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 48.8566,
          centerLon: 2.3522,
          radius: 10,
          conditions: [{ column: "type", operator: "=", value: "museum" }],
        },
        expect.any(Object),
      );

      // nearby with positional SQL whereClause string at 7th arg
      await geoApi["nearby"]?.(
        "test_locations",
        "latitude",
        "longitude",
        48.8566,
        2.3522,
        10,
        "type = 'museum'",
      );
      expect(nearbyTool.handler).toHaveBeenCalledWith(
        {
          table: "test_locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 48.8566,
          centerLon: 2.3522,
          radius: 10,
          whereClause: "type = 'museum'",
        },
        expect.any(Object),
      );

      // nearby with positional unit + SQL whereClause string at 8th arg
      await geoApi["nearby"]?.(
        "test_locations",
        "latitude",
        "longitude",
        48.8566,
        2.3522,
        10,
        "km",
        "type = 'museum'",
      );
      expect(nearbyTool.handler).toHaveBeenCalledWith(
        {
          table: "test_locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 48.8566,
          centerLon: 2.3522,
          radius: 10,
          unit: "km",
          whereClause: "type = 'museum'",
        },
        expect.any(Object),
      );

      // nearby with trailing options object { unit: "miles", limit: 5 }
      await geoApi["nearby"]?.(
        "test_locations",
        "latitude",
        "longitude",
        48.8566,
        2.3522,
        10,
        { unit: "miles", limit: 5 },
      );
      expect(nearbyTool.handler).toHaveBeenCalledWith(
        {
          table: "test_locations",
          latColumn: "latitude",
          lonColumn: "longitude",
          centerLat: 48.8566,
          centerLon: 2.3522,
          radius: 10,
          unit: "miles",
          limit: 5,
        },
        expect.any(Object),
      );

      // spatialiteAnalyze and spatialiteQuery positional mapping
      const analyzeTool: ToolDefinition = {
        name: "sqlite_spatialite_analyze",
        description: "Spatialite Analyze",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const queryTool: ToolDefinition = {
        name: "sqlite_spatialite_query",
        description: "Spatialite Query",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const spApi = createSqliteApi([analyzeTool, queryTool]).geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // point_in_polygon: single boolean maps to includeGeometry
      await spApi["spatialiteAnalyze"]?.(
        "point_in_polygon",
        "pts",
        "polys",
        "geom",
        "poly_geom",
        10,
        true,
      );
      expect(analyzeTool.handler).toHaveBeenCalledWith(
        {
          analysisType: "point_in_polygon",
          sourceTable: "pts",
          targetTable: "polys",
          geometryColumn: "geom",
          targetGeometryColumn: "poly_geom",
          limit: 10,
          includeGeometry: true,
        },
        expect.any(Object),
      );

      // nearest_neighbor with null placeholder for targetTable
      await spApi["spatialiteAnalyze"]?.(
        "nearest_neighbor",
        "pts",
        null,
        "geom",
        5,
        false,
        true,
      );
      expect(analyzeTool.handler).toHaveBeenCalledWith(
        {
          analysisType: "nearest_neighbor",
          sourceTable: "pts",
          targetTable: null,
          geometryColumn: "geom",
          limit: 5,
          excludeSelf: false,
          includeGeometry: true,
        },
        expect.any(Object),
      );

      // spatialiteQuery with trailing { maxRows: 5 } options object
      await spApi["spatialiteQuery"]?.("SELECT 1", { maxRows: 5 });
      expect(queryTool.handler).toHaveBeenCalledWith(
        {
          query: "SELECT 1",
          maxRows: 5,
        },
        expect.any(Object),
      );

      // spatialiteQuery with (query, limit, params) including numeric-string and BigInt limit
      await spApi["spatialiteQuery"]?.("SELECT ? AS x", 5, [42]);
      expect(queryTool.handler).toHaveBeenCalledWith(
        {
          query: "SELECT ? AS x",
          limit: 5,
          params: [42],
        },
        expect.any(Object),
      );
      await spApi["spatialiteQuery"]?.("SELECT 1", "10");
      expect(queryTool.handler).toHaveBeenCalledWith(
        {
          query: "SELECT 1",
          limit: "10",
        },
        expect.any(Object),
      );

      // spatialiteAnalyze with hyphenated analysisType, numeric-string limit, and boolean-string flags
      await spApi["spatialiteAnalyze"]?.(
        "spatial-extent",
        "pts",
        "geom",
        "5",
        "true",
      );
      expect(analyzeTool.handler).toHaveBeenCalledWith(
        {
          analysisType: "spatial-extent",
          sourceTable: "pts",
          geometryColumn: "geom",
          limit: "5",
          includeGeometry: "true",
        },
        expect.any(Object),
      );

      // spatialiteTransform with positional GeoJSON objects and swapped (geometry1, operation)
      const transformTool: ToolDefinition = {
        name: "sqlite_spatialite_transform",
        description: "Spatialite Transform",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const indexTool: ToolDefinition = {
        name: "sqlite_spatialite_index",
        description: "Spatialite Index",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const spGeoApi = createSqliteApi([transformTool, indexTool]).geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;
      const ptObj = { type: "Point", coordinates: [5, 5] };
      const polyObj = {
        type: "Polygon",
        coordinates: [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]],
      };
      await spGeoApi["spatialiteTransform"]?.("centroid", ptObj);
      expect(transformTool.handler).toHaveBeenCalledWith(
        {
          operation: "centroid",
          geometry1: ptObj,
        },
        expect.any(Object),
      );

      await spGeoApi["spatialiteTransform"]?.("intersection", ptObj, polyObj);
      expect(transformTool.handler).toHaveBeenCalledWith(
        {
          operation: "intersection",
          geometry1: ptObj,
          geometry2: polyObj,
        },
        expect.any(Object),
      );

      await spGeoApi["spatialiteTransform"]?.("POINT(0 0)", "buffer", 10);
      expect(transformTool.handler).toHaveBeenCalledWith(
        {
          geometry1: "POINT(0 0)",
          operation: "buffer",
          distance: 10,
        },
        expect.any(Object),
      );

      await spGeoApi["spatialiteIndex"]?.("places", "check", { column: "geom" });
      expect(indexTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          action: "check",
          column: "geom",
        },
        expect.any(Object),
      );
    });

    it("should normalize json.select and json.query positional arguments including JSON strings, whereClause, and condition objects", async () => {
      const jsonSelectTool: ToolDefinition = {
        name: "sqlite_json_select",
        description: "JSON select",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const jsonQueryTool: ToolDefinition = {
        name: "sqlite_json_query",
        description: "JSON query",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([jsonSelectTool, jsonQueryTool]);
      const jsonApi = api.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await jsonApi["select"]?.(
        "docs",
        "data",
        '["$.role","$.score"]',
        [{ column: "id", operator: ">=", value: 1 }],
        "id = 2",
        "5",
        "1",
      );
      expect(jsonSelectTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          paths: '["$.role","$.score"]',
          conditions: [{ column: "id", operator: ">=", value: 1 }],
          whereClause: "id = 2",
          limit: "5",
          offset: "1",
        },
        expect.any(Object),
      );

      await jsonApi["select"]?.("docs", "data", ["$.role"], {
        name: "alice",
        type: "admin",
      });
      expect(jsonSelectTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          paths: ["$.role"],
          conditions: [
            { column: "name", operator: "=", value: "alice" },
            { column: "type", operator: "=", value: "admin" },
          ],
        },
        expect.any(Object),
      );

      await jsonApi["query"]?.(
        "docs",
        "data",
        '{"$.role":"admin"}',
        '["$.score"]',
        undefined,
        "id = 1",
        "10",
        "0",
      );
      expect(jsonQueryTool.handler).toHaveBeenCalledWith(
        {
          table: "docs",
          column: "data",
          filterPaths: '{"$.role":"admin"}',
          selectPaths: '["$.score"]',
          conditions: undefined,
          whereClause: "id = 1",
          limit: "10",
          offset: "0",
        },
        expect.any(Object),
      );

      await jsonApi["select"]?.("main", "docs", "data", ["$.role"], 5);
      expect(jsonSelectTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "data",
          paths: ["$.role"],
          limit: 5,
        },
        expect.any(Object),
      );

      await jsonApi["query"]?.(
        "temp",
        "docs",
        "data",
        { "$.role": "admin" },
        ["$.score"],
        { alias: "temp", maxResults: 3 },
      );
      expect(jsonQueryTool.handler).toHaveBeenLastCalledWith(
        {
          table: "temp.docs",
          column: "data",
          filterPaths: { "$.role": "admin" },
          selectPaths: ["$.score"],
          alias: "temp",
          maxResults: 3,
        },
        expect.any(Object),
      );
    });

    it("should handle listConstraints and alterTable positional arguments with schema and defaultValue disambiguation", async () => {
      const listConstraintsTool: ToolDefinition = {
        name: "sqlite_list_constraints",
        description: "List constraints",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const alterTableTool: ToolDefinition = {
        name: "sqlite_alter_table",
        description: "Alter table",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([listConstraintsTool, alterTableTool]);
      const schemaApi = api.schema as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;

      await schemaApi["listConstraints"]?.("users", "main");
      expect(listConstraintsTool.handler).toHaveBeenCalledWith(
        { table: "users", schema: "main" },
        expect.any(Object),
      );

      await schemaApi["listConstraints"]?.("temp", "users");
      expect(listConstraintsTool.handler).toHaveBeenCalledWith(
        { schema: "temp", table: "users" },
        expect.any(Object),
      );

      await schemaApi["alterTable"]?.(
        "users",
        "add_column",
        "score",
        "INTEGER",
        42,
        "main",
      );
      expect(alterTableTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          operation: "add_column",
          column: "score",
          type: "INTEGER",
          defaultValue: 42,
          schema: "main",
        },
        expect.any(Object),
      );

      await schemaApi["alterTable"]?.(
        "temp",
        "users",
        "drop_column",
        "old_col",
      );
      expect(alterTableTool.handler).toHaveBeenCalledWith(
        {
          schema: "temp",
          table: "users",
          operation: "drop_column",
          column: "old_col",
        },
        expect.any(Object),
      );
    });

    it("should handle windowRank and windowLagLead positional arguments, method aliases, and trailing condition maps", async () => {
      const windowRankTool: ToolDefinition = {
        name: "sqlite_window_rank",
        description: "Window rank",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const windowLagLeadTool: ToolDefinition = {
        name: "sqlite_window_lag_lead",
        description: "Window lag/lead",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([windowRankTool, windowLagLeadTool]);
      const statsApi = api.stats as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;

      // Positional selectColumns array and limit
      await statsApi["windowRank"]?.(
        "test_measurements",
        "value DESC",
        ["id", "value"],
        5,
      );
      expect(windowRankTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          orderBy: "value DESC",
          selectColumns: ["id", "value"],
          limit: 5,
        },
        expect.any(Object),
      );

      // Positional partitionBy before rankType
      await statsApi["windowRank"]?.(
        "test_measurements",
        "value DESC",
        "sensor_id",
        "dense_rank",
        5,
      );
      expect(windowRankTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          orderBy: "value DESC",
          partitionBy: "sensor_id",
          rankType: "dense_rank",
          limit: 5,
        },
        expect.any(Object),
      );

      // Trailing condition map with column named "value" vs trailing options object
      await statsApi["windowRank"]?.("test_measurements", "value DESC", {
        value: 10,
      });
      expect(windowRankTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          orderBy: "value DESC",
          conditions: [{ column: "value", operator: "=", value: 10 }],
        },
        expect.any(Object),
      );

      await statsApi["windowRank"]?.("test_measurements", "value DESC", {
        limit: 5,
        rankType: "dense_rank",
      });
      expect(windowRankTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          orderBy: "value DESC",
          limit: 5,
          rankType: "dense_rank",
        },
        expect.any(Object),
      );

      // Method alias denseRank with positional partitionBy and limit
      await statsApi["denseRank"]?.(
        "test_measurements",
        "value DESC",
        "sensor_id",
        5,
      );
      expect(windowRankTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          orderBy: "value DESC",
          partitionBy: "sensor_id",
          limit: 5,
          rankType: "dense_rank",
        },
        expect.any(Object),
      );

      // windowLagLead with direction, offset, defaultValue, limit
      await statsApi["windowLagLead"]?.(
        "test_measurements",
        "value",
        "measured_at",
        "lead",
        2,
        -1,
        5,
      );
      expect(windowLagLeadTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          column: "value",
          orderBy: "measured_at",
          direction: "lead",
          offset: 2,
          defaultValue: -1,
          limit: 5,
        },
        expect.any(Object),
      );

      // lead alias with dir: "ASC" should preserve direction: "lead"
      await statsApi["lead"]?.({
        table: "test_measurements",
        column: "value",
        orderColumn: "measured_at",
        dir: "ASC",
      });
      expect(windowLagLeadTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          column: "value",
          orderColumn: "measured_at",
          dir: "ASC",
          direction: "lead",
        },
        expect.any(Object),
      );

      // windowLagLead with trailing condition map { value: 10 }
      await statsApi["windowLagLead"]?.(
        "test_measurements",
        "value",
        "measured_at",
        { value: 10 },
      );
      expect(windowLagLeadTool.handler).toHaveBeenCalledWith(
        {
          table: "test_measurements",
          column: "value",
          orderBy: "measured_at",
          conditions: [{ column: "value", operator: "=", value: 10 }],
        },
        expect.any(Object),
      );
    });

    it("should handle windowNtile and statsSample positional arguments, trailing options objects, and condition maps", async () => {
      const windowNtileTool: ToolDefinition = {
        name: "sqlite_window_ntile",
        description: "Window ntile",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const statsSampleTool: ToolDefinition = {
        name: "sqlite_stats_sample",
        description: "Stats sample",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([windowNtileTool, statsSampleTool]);
      const statsApi = api.stats as Record<
        string,
        (...a: unknown[]) => Promise<unknown>
      >;

      // windowNtile 2-arg (table, orderBy) + trailing options object { tiles: 4, dir: "desc" }
      await statsApi["windowNtile"]?.("test_products", "price", {
        tiles: 4,
        dir: "desc",
      });
      expect(windowNtileTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          orderBy: "price",
          tiles: 4,
          dir: "desc",
        },
        expect.any(Object),
      );

      // windowNtile 2-arg (table, buckets) + trailing options object { orderBy: "price" }
      await statsApi["windowNtile"]?.("test_products", 4, {
        orderBy: "price",
      });
      expect(windowNtileTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          buckets: 4,
          orderBy: "price",
        },
        expect.any(Object),
      );

      // windowNtile 4-arg swapped (table, partitionBy, buckets, orderBy) + limit
      await statsApi["ntile"]?.(
        "test_products",
        "category",
        3,
        "price DESC",
        5,
      );
      expect(windowNtileTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          partitionBy: "category",
          buckets: 3,
          orderBy: "price DESC",
          limit: 5,
        },
        expect.any(Object),
      );

      // statsSample with trailing options object { method: "systematic", seed: 99 }
      await statsApi["sample"]?.("test_products", 4, {
        method: "systematic",
        seed: 99,
      });
      expect(statsSampleTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          sampleSize: 4,
          method: "systematic",
          seed: 99,
        },
        expect.any(Object),
      );

      // statsSample with trailing condition map { type: "table" } on sqlite_master
      await statsApi["sample"]?.("sqlite_master", 5, {
        type: "table",
      });
      expect(statsSampleTool.handler).toHaveBeenCalledWith(
        {
          table: "sqlite_master",
          sampleSize: 5,
          conditions: [{ column: "type", operator: "=", value: "table" }],
        },
        expect.any(Object),
      );

      // statsSample with positional conditions array + trailing options object
      await statsApi["statsSample"]?.(
        "test_products",
        4,
        "stratified",
        "category",
        [{ column: "price", operator: ">", value: 10 }],
        { seed: 42 },
      );
      expect(statsSampleTool.handler).toHaveBeenCalledWith(
        {
          table: "test_products",
          sampleSize: 4,
          method: "stratified",
          strataColumn: "category",
          conditions: [{ column: "price", operator: ">", value: 10 }],
          seed: 42,
        },
        expect.any(Object),
      );

      // statsSample with schema-first positional args
      await statsApi["statsSample"]?.("main", "test_products", 3);
      expect(statsSampleTool.handler).toHaveBeenCalledWith(
        {
          table: "main.test_products",
          sampleSize: 3,
        },
        expect.any(Object),
      );

      // statsSample (table, method, strataColumn, seed) positional signature + trailing sampleSize
      await statsApi["statsSample"]?.(
        "test_products",
        "stratified",
        "category",
        42,
        { sampleSize: 6 },
      );
      expect(statsSampleTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          method: "stratified",
          strataColumn: "category",
          seed: 42,
          sampleSize: 6,
        },
        expect.any(Object),
      );

      // statsSample custom schema-first and Set selectColumns
      const colSet = new Set(["id", "price"]);
      await statsApi["statsSample"]?.("adv_aux", "aux_products", 5, colSet);
      expect(statsSampleTool.handler).toHaveBeenLastCalledWith(
        {
          table: "adv_aux.aux_products",
          sampleSize: 5,
          selectColumns: colSet,
        },
        expect.any(Object),
      );

      // windowNtile Set selectColumns and custom schema-first
      await statsApi["windowNtile"]?.("test_products", 4, "price", colSet);
      expect(windowNtileTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          buckets: 4,
          orderBy: "price",
          selectColumns: colSet,
        },
        expect.any(Object),
      );

      // Direct MCP schemas reject Set inputs; Code Mode validation schemas coerce Sets
      expect(
        StatsSampleSchema.safeParse({
          table: "test_products",
          selectColumns: colSet,
        }).success,
      ).toBe(false);
      expect(
        NtileSchema.safeParse({
          table: "test_products",
          buckets: 4,
          orderBy: new Set(["price", "id"]),
          partitionBy: new Set(["category"]),
          selectColumns: colSet,
        }).success,
      ).toBe(false);

      expect(
        StatsSampleCodeModeValidationSchema.parse({
          table: "test_products",
          selectColumns: colSet,
        }).selectColumns,
      ).toEqual(["id", "price"]);

      const parsedNtile = NtileCodeModeValidationSchema.parse({
        table: "test_products",
        buckets: 4,
        orderBy: new Set(["price", "id"]),
        partitionBy: new Set(["category"]),
        selectColumns: colSet,
      });
      expect(parsedNtile.orderBy).toBe("price, id");
      expect(parsedNtile.partitionBy).toBe("category");
      expect(parsedNtile.selectColumns).toEqual(["id", "price"]);

      // Dotted table.column, swapped (table, schema), and standalone direction for windowNtile & statsSample
      await statsApi["windowNtile"]?.("test_products.price", 4);
      expect(windowNtileTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          orderBy: "price",
          buckets: 4,
        },
        expect.any(Object),
      );

      await statsApi["windowNtile"]?.("test_products", "main", "price DESC", 4);
      expect(windowNtileTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.test_products",
          orderBy: "price DESC",
          buckets: 4,
        },
        expect.any(Object),
      );

      await statsApi["windowNtile"]?.("test_products", "price", 4, "DESC");
      expect(windowNtileTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          orderBy: "price",
          buckets: 4,
          direction: "DESC",
        },
        expect.any(Object),
      );

      await statsApi["windowNtile"]?.("test_products", 4, "price", "DESC");
      expect(windowNtileTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          buckets: 4,
          orderBy: "price",
          direction: "DESC",
        },
        expect.any(Object),
      );

      await statsApi["statsSample"]?.("test_products", "main", 3);
      expect(statsSampleTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.test_products",
          sampleSize: 3,
        },
        expect.any(Object),
      );

      expect(
        StatsSampleSchema.safeParse({
          table: "test_products",
          selectColumns: [],
        }).success,
      ).toBe(false);
    });

    it("should normalize single-argument boolean strings for admin.indexStats", async () => {
      const indexStatsTool: ToolDefinition = {
        name: "sqlite_index_stats",
        description: "Index stats",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([indexStatsTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await adminApi["indexStats"]?.("false");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { excludeSystemIndexes: false },
        expect.any(Object),
      );

      await adminApi["indexStats"]?.("true");
      expect(indexStatsTool.handler).toHaveBeenCalledWith(
        { excludeSystemIndexes: true },
        expect.any(Object),
      );
    });

    it("should disambiguate swapped geometryType/geometryColumn and single-column objects for spatialiteCreateTable", async () => {
      const createTableTool: ToolDefinition = {
        name: "sqlite_spatialite_create_table",
        description: "Create spatial table",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([createTableTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Swapped (tableName, geometryType, geometryColumn, srid, dimension)
      await geoApi["spatialiteCreateTable"]?.(
        "places",
        "POLYGON",
        "boundary",
        4326,
        "XYZ",
      );
      expect(createTableTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          geometryType: "POLYGON",
          geometryColumn: "boundary",
          srid: 4326,
          dimension: "XYZ",
        },
        expect.any(Object),
      );

      // Positional single column definition object at 6th position
      await geoApi["spatialiteCreateTable"]?.(
        "places",
        "geom",
        "POINT",
        4326,
        "XY",
        { column: "label", type: "TEXT" },
      );
      expect(createTableTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          geometryColumn: "geom",
          geometryType: "POINT",
          srid: 4326,
          dimension: "XY",
          additionalColumns: { column: "label", type: "TEXT" },
        },
        expect.any(Object),
      );

      // Positional (tableName, srid, geometryColumn, geometryType) and (tableName, srid, geometryType, geometryColumn)
      await geoApi["spatialiteCreateTable"]?.(
        "places",
        3857,
        "pt_geom",
        "POLYGON",
      );
      expect(createTableTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          srid: 3857,
          geometryColumn: "pt_geom",
          geometryType: "POLYGON",
        },
        expect.any(Object),
      );

      await geoApi["spatialiteCreateTable"]?.(
        "places",
        3857,
        "POLYGON",
        "pt_geom",
      );
      expect(createTableTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          srid: 3857,
          geometryType: "POLYGON",
          geometryColumn: "pt_geom",
        },
        expect.any(Object),
      );
    });

    it("should disambiguate spatialiteImport spaced EWKT, string srid, and additionalData records with option-like column names", async () => {
      const importTool: ToolDefinition = {
        name: "sqlite_spatialite_import",
        description: "Import spatial data",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([importTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Spaced EWKT with omitted format
      await geoApi["spatialiteImport"]?.(
        "places",
        "SRID = 4326; POINT(1 2)",
        "geom",
        "4326",
      );
      expect(importTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          data: "SRID = 4326; POINT(1 2)",
          geometryColumn: "geom",
          srid: "4326",
        },
        expect.any(Object),
      );

      // Positional additionalData containing keys like "type", "extra", or "values"
      await geoApi["spatialiteImport"]?.(
        "places",
        "wkt",
        "POINT(1 2)",
        { type: "park", extra: "bench", values: "100" },
      );
      expect(importTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          format: "wkt",
          data: "POINT(1 2)",
          additionalData: { type: "park", extra: "bench", values: "100" },
        },
        expect.any(Object),
      );

      // Trailing options object with valid option value types
      await geoApi["spatialiteImport"]?.(
        "places",
        "wkt",
        "POINT(1 2)",
        { geometryColumn: "geom", srid: 4326, extra: { label: "HQ" } },
      );
      expect(importTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          format: "wkt",
          data: "POINT(1 2)",
          geometryColumn: "geom",
          srid: 4326,
          extra: { label: "HQ" },
        },
        expect.any(Object),
      );

      // 2-arg call: tableName + trailing options object containing data
      await geoApi["spatialiteImport"]?.("places", {
        format: "wkt",
        data: "POINT(1 2)",
        additionalData: { name: "FromOptions" },
      });
      expect(importTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          format: "wkt",
          data: "POINT(1 2)",
          additionalData: { name: "FromOptions" },
        },
        expect.any(Object),
      );

      // Positional geometryColumn before format and data
      await geoApi["spatialiteImport"]?.(
        "places",
        "geom",
        "wkt",
        "POINT(3 4)",
        { name: "WithGeomCol" },
      );
      expect(importTool.handler).toHaveBeenCalledWith(
        {
          tableName: "places",
          geometryColumn: "geom",
          format: "wkt",
          data: "POINT(3 4)",
          additionalData: { name: "WithGeomCol" },
        },
        expect.any(Object),
      );
    });

    it("should disambiguate text.case and text.substring trailing option aliases vs condition maps", async () => {
      const caseTool: ToolDefinition = {
        name: "sqlite_text_case",
        description: "Text case",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const substringTool: ToolDefinition = {
        name: "sqlite_text_substring",
        description: "Text substring",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([caseTool, substringTool]);
      const textApi = api.text as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 2 positional args + { case: "upper", limit: 2 } -> options object, not conditions
      await textApi["case"]?.("users", "username", {
        case: "upper",
        limit: 2,
      });
      expect(caseTool.handler).toHaveBeenCalledWith(
        { table: "users", column: "username", case: "upper", limit: 2 },
        expect.any(Object),
      );

      // 2 positional args + { caseMode: "lower" } -> options object
      await textApi["case"]?.("users", "username", {
        caseMode: "lower",
      });
      expect(caseTool.handler).toHaveBeenCalledWith(
        { table: "users", column: "username", caseMode: "lower" },
        expect.any(Object),
      );

      // 3 positional args + { startIndex, numChars, limit } in substring
      await textApi["substring"]?.("users", "username", {
        startIndex: 1,
        numChars: 4,
        limit: 2,
      });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "username",
          startIndex: 1,
          numChars: 4,
          limit: 2,
        },
        expect.any(Object),
      );

      // 3 positional args (table, column, start) + { size: 3 } numeric length alias
      await textApi["substring"]?.("users", "username", 1, {
        size: 3,
      });
      expect(substringTool.handler).toHaveBeenCalledWith(
        {
          table: "users",
          column: "username",
          start: 1,
          size: 3,
        },
        expect.any(Object),
      );

      // Schema-first (attached DB & main) positional and trailing-options permutations for case/upper/substring
      await textApi["case"]?.("aux_db", "aux_items", "label", "upper", {
        limit: 3,
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "aux_db",
          table: "aux_items",
          column: "label",
          mode: "upper",
          limit: 3,
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("aux_db", "aux_items", "label", 2);
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "aux_db",
          table: "aux_items",
          column: "label",
          mode: "upper",
          limit: 2,
        },
        expect.any(Object),
      );

      await textApi["case"]?.("main", "users", {
        column: "username",
        mode: "lower",
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "username",
          mode: "lower",
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("aux_db", "aux_items", {
        column: "label",
        limit: 1,
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "aux_db",
          table: "aux_items",
          column: "label",
          mode: "upper",
          limit: 1,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("aux_db", "aux_items", "label", 1, 5, {
        limit: 2,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "aux_db",
          table: "aux_items",
          column: "label",
          start: 1,
          length: 5,
          limit: 2,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("main", "users", {
        column: "username",
        start: 1,
        length: 3,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "users",
          column: "username",
          start: 1,
          length: 3,
        },
        expect.any(Object),
      );

      await textApi["substr"]?.("aux_db", "aux_items", {
        col: "label",
        startPos: 2,
        numChars: 4,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "aux_db",
          table: "aux_items",
          col: "label",
          startPos: 2,
          numChars: 4,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate json.merge 3-arg mergeData documents vs tool option wrappers and 4-arg condition maps", async () => {
      const mergeTool: ToolDefinition = {
        name: "sqlite_json_merge",
        description: "JSON merge",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([mergeTool]);
      const jsonApi = api.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 1. 3rd arg has extra keys outside option keys -> treated as mergeData document
      await jsonApi["merge"]?.("docs", "data", {
        data: { a: 1 },
        deep: true,
        author: "Alice",
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { data: { a: 1 }, deep: true, author: "Alice" },
        },
        expect.any(Object),
      );

      // 2. 3rd arg has non-integer version string -> treated as mergeData document
      await jsonApi["merge"]?.("docs", "data", {
        data: { a: 1 },
        version: "2.0.0",
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { data: { a: 1 }, version: "2.0.0" },
        },
        expect.any(Object),
      );

      // 3. 3rd arg has non-boolean deep string -> treated as mergeData document
      await jsonApi["merge"]?.("docs", "data", {
        data: { a: 1 },
        deep: "ocean",
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { data: { a: 1 }, deep: "ocean" },
        },
        expect.any(Object),
      );

      // 4. 3rd arg has scalar value -> treated as mergeData document
      await jsonApi["merge"]?.("docs", "data", {
        value: 42,
        deep: true,
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { value: 42, deep: true },
        },
        expect.any(Object),
      );

      // 5. 3rd arg has plain word filter -> treated as mergeData document
      await jsonApi["merge"]?.("docs", "data", {
        value: { a: 1 },
        filter: "active",
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { value: { a: 1 }, filter: "active" },
        },
        expect.any(Object),
      );

      // 6. 3rd arg is a genuine tool options wrapper -> unwrapped as tool options
      await jsonApi["merge"]?.("docs", "data", {
        data: { a: 1 },
        deep: true,
        where: "id = 1",
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          data: { a: 1 },
          deep: true,
          whereClause: "id = 1",
        },
        expect.any(Object),
      );

      // 7. 4th arg with non-integer version or non-boolean deep -> treated as condition map
      await jsonApi["merge"]?.(
        "docs",
        "data",
        { a: 1 },
        { version: "v1" },
      );
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { a: 1 },
          conditions: [{ column: "version", operator: "=", value: "v1" }],
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.(
        "docs",
        "data",
        { a: 1 },
        { deep: "sub" },
      );
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          mergeData: { a: 1 },
          conditions: [{ column: "deep", operator: "=", value: "sub" }],
        },
        expect.any(Object),
      );
    });

    it("should handle geo.spatialiteIndex and geo.spatialiteTransform positional permutations", async () => {
      const idxTool: ToolDefinition = {
        name: "sqlite_spatialite_index",
        description: "Spatialite Index",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const transformTool: ToolDefinition = {
        name: "sqlite_spatialite_transform",
        description: "Spatialite Transform",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([idxTool, transformTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 1. Swapped 3-arg: spatialiteIndex(tableName, action, geometryColumn)
      await geoApi["spatialiteIndex"]?.("places", "check", "location_pt");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "places",
          action: "check",
          geometryColumn: "location_pt",
        },
        expect.any(Object),
      );

      // 2. Leading schema arg: spatialiteIndex("main", tableName, geometryColumn, action)
      await geoApi["index"]?.("main", "places", "geom", "check");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "main.places",
          geometryColumn: "geom",
          action: "check",
        },
        expect.any(Object),
      );

      // 3. Action-first arg: spatialiteIndex(action, tableName, geometryColumn)
      await geoApi["spatialiteIndex"]?.("drop", "places", "geom");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          action: "drop",
          tableName: "places",
          geometryColumn: "geom",
        },
        expect.any(Object),
      );

      // 4. 3-arg binary transform with operation third: spatialiteTransform(geom1, geom2, operation, srid)
      await geoApi["transform"]?.("POINT(0 0)", "POINT(1 1)", "union", 4326);
      expect(transformTool.handler).toHaveBeenLastCalledWith(
        {
          geometry1: "POINT(0 0)",
          geometry2: "POINT(1 1)",
          operation: "union",
          srid: 4326,
        },
        expect.any(Object),
      );

      // 5. Schema-first + action-second: spatialiteIndex("main", "check", "places", "geom")
      await geoApi["spatialiteIndex"]?.("main", "check", "places", "geom");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          action: "check",
          tableName: "main.places",
          geometryColumn: "geom",
        },
        expect.any(Object),
      );

      // 6. 4-arg buffer with decimal simplifyTolerance in 4th slot: spatialiteTransform("buffer", geom1, distance, simplifyTolerance)
      await geoApi["spatialiteTransform"]?.("buffer", "POINT(0 0)", 1, 0.1);
      expect(transformTool.handler).toHaveBeenLastCalledWith(
        {
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: 1,
          simplifyTolerance: 0.1,
        },
        expect.any(Object),
      );

      // 7. 4-arg geometry-first buffer with decimal simplifyTolerance in 4th slot
      await geoApi["transform"]?.("POINT(0 0)", "buffer", 1, 0.05);
      expect(transformTool.handler).toHaveBeenLastCalledWith(
        {
          geometry1: "POINT(0 0)",
          operation: "buffer",
          distance: 1,
          simplifyTolerance: 0.05,
        },
        expect.any(Object),
      );
    });

    it("should handle statsTopN and statsDistinct multi-arg positional permutations and schema-first rewrites", async () => {
      const topNTool: ToolDefinition = {
        name: "sqlite_stats_top_n",
        description: "Top N",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const distinctTool: ToolDefinition = {
        name: "sqlite_stats_distinct",
        description: "Distinct values",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([topNTool, distinctTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 1. statsTopN(table, column, n, whereString, selectColumns)
      await statsApi["statsTopN"]?.(
        "test_products",
        "price",
        2,
        "price > 50",
        ["id", "price"],
      );
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "price",
          n: 2,
          whereClause: "price > 50",
          selectColumns: ["id", "price"],
        },
        expect.any(Object),
      );

      // 2. statsTopN(table, column, n, condObject, selectColumns, direction)
      await statsApi["statsTopN"]?.(
        "test_products",
        "price",
        2,
        { category: "electronics" },
        ["id", "price"],
        "ascending",
      );
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "price",
          n: 2,
          conditions: [
            { column: "category", operator: "=", value: "electronics" },
          ],
          selectColumns: ["id", "price"],
          orderDirection: "ascending",
        },
        expect.any(Object),
      );

      // 3. statsTopN(table, column, whereString, n, direction, selectColumns)
      await statsApi["statsTopN"]?.(
        "test_products",
        "price",
        "price > 50",
        2,
        "asc",
        ["id", "price"],
      );
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "price",
          whereClause: "price > 50",
          n: 2,
          orderDirection: "asc",
          selectColumns: ["id", "price"],
        },
        expect.any(Object),
      );

      // 4. statsTopN(table, column, "*", n)
      await statsApi["statsTopN"]?.("test_products", "price", "*", 3);
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "price",
          selectColumns: "*",
          n: 3,
        },
        expect.any(Object),
      );

      // 5. statsTopN(schema, table, column, n) with main and attached DB
      await statsApi["statsTopN"]?.("main", "test_products", "price", 3);
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.test_products",
          column: "price",
          n: 3,
        },
        expect.any(Object),
      );

      await statsApi["statsTopN"]?.(
        "adv_aux",
        "aux_items",
        "score",
        2,
        "asc",
      );
      expect(topNTool.handler).toHaveBeenLastCalledWith(
        {
          table: "adv_aux.aux_items",
          column: "score",
          n: 2,
          orderDirection: "asc",
        },
        expect.any(Object),
      );

      // 6. statsDistinct(schema, table, column, limit) with attached DB
      await statsApi["statsDistinct"]?.("adv_aux", "aux_items", "tag", 2);
      expect(distinctTool.handler).toHaveBeenLastCalledWith(
        {
          table: "adv_aux.aux_items",
          column: "tag",
          limit: 2,
        },
        expect.any(Object),
      );
    });

    it("should handle dropIndex, dropTrigger, listTriggers, and getIndexes numeric/BigInt boolean and trailing-option positional permutations", async () => {
      const dropIndexTool: ToolDefinition = {
        name: "sqlite_drop_index",
        description: "Drop index",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const dropTriggerTool: ToolDefinition = {
        name: "sqlite_drop_trigger",
        description: "Drop trigger",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const listTriggersTool: ToolDefinition = {
        name: "sqlite_list_triggers",
        description: "List triggers",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const getIndexesTool: ToolDefinition = {
        name: "sqlite_get_indexes",
        description: "Get indexes",
        group: "schema",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([
        dropIndexTool,
        dropTriggerTool,
        listTriggersTool,
        getIndexesTool,
      ]);
      const schemaApi = api.schema as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await schemaApi["dropIndex"]?.(1n, "idx_test");
      expect(dropIndexTool.handler).toHaveBeenLastCalledWith(
        { ifExists: 1n, indexName: "idx_test" },
        expect.any(Object),
      );

      await schemaApi["dropIndex"]?.("1", "idx_test");
      expect(dropIndexTool.handler).toHaveBeenLastCalledWith(
        { ifExists: "1", indexName: "idx_test" },
        expect.any(Object),
      );

      await schemaApi["dropIndex"]?.("main", { indexName: "idx_test" });
      expect(dropIndexTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", indexName: "idx_test" },
        expect.any(Object),
      );

      await schemaApi["dropTrigger"]?.(1, "tr_test");
      expect(dropTriggerTool.handler).toHaveBeenLastCalledWith(
        { ifExists: 1, name: "tr_test" },
        expect.any(Object),
      );

      await schemaApi["listTriggers"]?.(0n);
      expect(listTriggersTool.handler).toHaveBeenLastCalledWith(
        { excludeSystemTriggers: 0n },
        expect.any(Object),
      );

      await schemaApi["listTriggers"]?.(0, "my_tbl");
      expect(listTriggersTool.handler).toHaveBeenLastCalledWith(
        { excludeSystemTriggers: 0, table: "my_tbl" },
        expect.any(Object),
      );

      await schemaApi["listTriggers"]?.("aux_db", { table: "my_tbl" });
      expect(listTriggersTool.handler).toHaveBeenLastCalledWith(
        { schema: "aux_db", table: "my_tbl" },
        expect.any(Object),
      );

      await schemaApi["getIndexes"]?.("aux_db", { table: "my_tbl" });
      expect(getIndexesTool.handler).toHaveBeenLastCalledWith(
        { schema: "aux_db", table: "my_tbl" },
        expect.any(Object),
      );
    });

    it("should normalize TypedArray and Set percentiles and correlation Set/semicolon whereClause args", async () => {
      const pctTool: ToolDefinition = {
        name: "sqlite_stats_percentile",
        description: "Percentile",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const corrTool: ToolDefinition = {
        name: "sqlite_stats_correlation",
        description: "Correlation",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([pctTool, corrTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const f64 = new Float64Array([25, 50, 75]);
      await statsApi["statsPercentile"]?.("sales", "price", f64);
      expect(pctTool.handler).toHaveBeenLastCalledWith(
        { table: "sales", column: "price", percentiles: f64 },
        expect.any(Object),
      );

      const pctSet = new Set([25, 50, 75]);
      await statsApi["statsPercentile"]?.("sales", "price", pctSet);
      expect(pctTool.handler).toHaveBeenLastCalledWith(
        { table: "sales", column: "price", percentiles: pctSet },
        expect.any(Object),
      );

      await statsApi["statsCorrelation"]?.(
        "sales",
        "price",
        "quantity",
        "1=1; DROP TABLE sales",
      );
      expect(corrTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          column1: "price",
          column2: "quantity",
          whereClause: "1=1; DROP TABLE sales",
        },
        expect.any(Object),
      );

      const colSet = new Set(["price", "quantity"]);
      await statsApi["statsCorrelation"]?.("sales", colSet, "price > 0");
      expect(corrTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          columns: colSet,
          whereClause: "price > 0",
        },
        expect.any(Object),
      );
    });

    it("should normalize statsSummary Set columns, custom schema-first args, and alias options for statsSummary and statsFrequency", async () => {
      const summaryTool: ToolDefinition = {
        name: "sqlite_stats_summary",
        description: "Summary",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const freqTool: ToolDefinition = {
        name: "sqlite_stats_frequency",
        description: "Frequency",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([summaryTool, freqTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const colSet = new Set(["price", "quantity"]);
      await statsApi["statsSummary"]?.("sales", colSet, "price > 10");
      expect(summaryTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          columns: colSet,
          whereClause: "price > 10",
        },
        expect.any(Object),
      );

      await statsApi["statsSummary"]?.("adv_aux", "aux_sales", [
        "price",
        "quantity",
      ]);
      expect(summaryTool.handler).toHaveBeenLastCalledWith(
        {
          table: "adv_aux.aux_sales",
          columns: ["price", "quantity"],
        },
        expect.any(Object),
      );

      await statsApi["statsSummary"]?.("sales", {
        alias: "main",
        columns: ["price"],
      });
      expect(summaryTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          alias: "main",
          columns: ["price"],
        },
        expect.any(Object),
      );

      await statsApi["statsFrequency"]?.("sales", "category", {
        alias: "main",
        limit: 5,
      });
      expect(freqTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          column: "category",
          alias: "main",
          limit: 5,
        },
        expect.any(Object),
      );
    });

    it("should allow trailing options object to override undefined or null first positional arg for single-string paramMapping", async () => {
      const beginTool: ToolDefinition = {
        name: "sqlite_transaction_begin",
        description: "Begin transaction",
        group: "transactions",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([beginTool]);
      const txApi = api.transactions as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await txApi["begin"]?.(undefined, { mode: "exclusive" });
      expect(beginTool.handler).toHaveBeenLastCalledWith(
        { mode: "exclusive" },
        expect.any(Object),
      );

      await txApi["begin"]?.(null, { mode: "immediate" });
      expect(beginTool.handler).toHaveBeenLastCalledWith(
        { mode: "immediate" },
        expect.any(Object),
      );

      await txApi["begin"]?.("immediate", { mode: "exclusive" });
      expect(beginTool.handler).toHaveBeenLastCalledWith(
        { mode: "immediate" },
        expect.any(Object),
      );
    });

    it("should disambiguate attachDatabase reversed (alias, optionsObj) and allow trailing options to override null/undefined positional placeholders", async () => {
      const attachTool: ToolDefinition = {
        name: "sqlite_attach_database",
        description: "Attach database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([attachTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await adminApi["attachDatabase"]?.("analytics", {
        filepath: ":memory:",
      });
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { alias: "analytics", filepath: ":memory:" },
        expect.any(Object),
      );

      await adminApi["attach"]?.("analytics", { file: ":memory:" });
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { alias: "analytics", file: ":memory:" },
        expect.any(Object),
      );

      await adminApi["attachDatabase"]?.(":memory:", null, {
        alias: "analytics",
      });
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { filepath: ":memory:", alias: "analytics" },
        expect.any(Object),
      );

      await adminApi["attachDatabase"]?.(undefined, "analytics", {
        filepath: ":memory:",
      });
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { filepath: ":memory:", alias: "analytics" },
        expect.any(Object),
      );

      await adminApi["attachDatabase"]?.(
        { filepath: ":memory:" },
        "analytics",
      );
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { filepath: ":memory:", alias: "analytics" },
        expect.any(Object),
      );

      await adminApi["attach"]?.({ alias: "analytics" }, ":memory:");
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { alias: "analytics", filepath: ":memory:" },
        expect.any(Object),
      );

      await adminApi["attachDatabase"]?.("analytics", "''");
      expect(attachTool.handler).toHaveBeenLastCalledWith(
        { filepath: "''", alias: "analytics" },
        expect.any(Object),
      );

      const detachTool: ToolDefinition = {
        name: "sqlite_detach_database",
        description: "Detach database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const apiWithDetach = createSqliteApi([attachTool, detachTool]);
      const detachAdminApi = apiWithDetach.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await detachAdminApi["detachDatabase"]?.(":memory:", "analytics");
      expect(detachTool.handler).toHaveBeenLastCalledWith(
        { alias: "analytics" },
        expect.any(Object),
      );

      await detachAdminApi["detach"]?.({ filepath: ":memory:" }, "analytics");
      expect(detachTool.handler).toHaveBeenLastCalledWith(
        { alias: "analytics" },
        expect.any(Object),
      );
    });

    it("should normalize schema-first and trailing options for json.insert and json.update", async () => {
      const insertTool: ToolDefinition = {
        name: "sqlite_json_insert",
        description: "JSON insert",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const updateTool: ToolDefinition = {
        name: "sqlite_json_update",
        description: "JSON update",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const mergeTool: ToolDefinition = {
        name: "sqlite_json_merge",
        description: "JSON merge",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([insertTool, updateTool, mergeTool]);
      const jsonApi = api.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await jsonApi["insert"]?.(
        "main",
        "docs",
        "data",
        { a: 1 },
        { extra: "x" },
      );
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "data",
          data: { a: 1 },
          otherColumns: { extra: "x" },
        },
        expect.any(Object),
      );

      await jsonApi["insert"]?.("main", {
        table: "docs",
        column: "data",
        data: { a: 2 },
      });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "docs",
          column: "data",
          data: { a: 2 },
        },
        expect.any(Object),
      );

      // 3-arg insert where data object contains keys like 'col'/'data' or 'field'/'value'
      await jsonApi["insert"]?.("docs", "data", {
        col: "A",
        data: 123,
      });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          data: { col: "A", data: 123 },
        },
        expect.any(Object),
      );

      await jsonApi["insert"]?.("docs", "data", {
        field: "x",
        value: 1,
        extraProp: true,
      });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          data: { field: "x", value: 1, extraProp: true },
        },
        expect.any(Object),
      );

      await jsonApi["update"]?.("docs", {
        column: "data",
        path: "$.count",
        value: 23,
        conditions: { id: 1 },
      });
      expect(updateTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          path: "$.count",
          value: 23,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi["update"]?.("main", "docs", {
        column: "data",
        path: "$.count",
        value: 21,
        conditions: { id: 1 },
      });
      expect(updateTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "data",
          path: "$.count",
          value: 21,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi["update"]?.("main", {
        table: "docs",
        column: "data",
        path: "$.count",
        value: 22,
        conditions: { id: 1 },
      });
      expect(updateTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "docs",
          column: "data",
          path: "$.count",
          value: 22,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.(
        "main",
        "docs",
        "data",
        { a: 1 },
        { id: 1 },
        true,
        2,
      );
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "data",
          mergeData: { a: 1 },
          conditions: [{ column: "id", operator: "=", value: 1 }],
          deep: true,
          expectedVersion: 2,
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.("main", "docs", {
        column: "data",
        mergeData: { a: 2 },
        deep: true,
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "data",
          mergeData: { a: 2 },
          deep: true,
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.("main", {
        table: "docs",
        column: "data",
        mergeData: { a: 3 },
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "docs",
          column: "data",
          mergeData: { a: 3 },
        },
        expect.any(Object),
      );

      const arrayAppendTool: ToolDefinition = {
        name: "sqlite_json_array_append",
        description: "JSON array append",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const keysTool: ToolDefinition = {
        name: "sqlite_json_keys",
        description: "JSON keys",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api2 = createSqliteApi([arrayAppendTool, keysTool]);
      const jsonApi2 = api2.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 2-arg schema-first (schema, optionsObj) for arrayAppend and keys
      await jsonApi2["arrayAppend"]?.("main", {
        table: "docs",
        column: "tags",
        path: "$.items",
        value: "v1",
        conditions: { id: 1 },
      });
      expect(arrayAppendTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "docs",
          column: "tags",
          path: "$.items",
          value: "v1",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi2["keys"]?.("main", {
        table: "docs",
        column: "data",
        path: "$.meta",
        conditions: { id: 1 },
      });
      expect(keysTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "docs",
          column: "data",
          path: "$.meta",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // Appending null with omitted path and 4th-arg conditions
      await jsonApi2["arrayAppend"]?.("docs", "tags", null, { id: 1 });
      expect(arrayAppendTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "tags",
          value: null,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      // Set path in arrayAppend and keys
      await jsonApi2["push"]?.(
        "docs",
        "tags",
        new Set(["$.items"]),
        "v2",
        { id: 1 },
      );
      expect(arrayAppendTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "tags",
          path: new Set(["$.items"]),
          value: "v2",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi2["keys"]?.("docs", "data", new Set(["$.meta"]), { id: 1 });
      expect(keysTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs",
          column: "data",
          path: new Set(["$.meta"]),
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      const storageInfoTool: ToolDefinition = {
        name: "sqlite_json_storage_info",
        description: "JSON storage info",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const jsonbConvertTool: ToolDefinition = {
        name: "sqlite_jsonb_convert",
        description: "JSONB convert",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const normalizeColTool: ToolDefinition = {
        name: "sqlite_json_normalize_column",
        description: "JSON normalize column",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api3 = createSqliteApi([
        storageInfoTool,
        jsonbConvertTool,
        normalizeColTool,
      ]);
      const jsonApi3 = api3.json as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Attached-DB 3+-arg positional calls
      await jsonApi3["storageInfo"]?.("att_db", "docs", "data", 5, { id: 1 });
      expect(storageInfoTool.handler).toHaveBeenLastCalledWith(
        {
          table: "att_db.docs",
          column: "data",
          sampleSize: 5,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi3["jsonbConvert"]?.("att_db", "docs", "data", { id: 1 }, 2);
      expect(jsonbConvertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "att_db.docs",
          column: "data",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 2,
        },
        expect.any(Object),
      );

      await jsonApi3["normalizeColumn"]?.(
        "att_db",
        "docs",
        "data",
        "jsonb",
        { id: 1 },
        3,
      );
      expect(normalizeColTool.handler).toHaveBeenLastCalledWith(
        {
          table: "att_db.docs",
          column: "data",
          outputFormat: "jsonb",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 3,
        },
        expect.any(Object),
      );

      // 2-arg (schema, optionsObj) and 3-arg (schema, table, optionsObj)
      await jsonApi3["storage"]?.("att_db", {
        table: "docs",
        column: "data",
        sampleSize: 10,
      });
      expect(storageInfoTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "att_db",
          table: "docs",
          column: "data",
          sampleSize: 10,
        },
        expect.any(Object),
      );

      await jsonApi3["storageInfo"]?.("att_db", "docs", {
        column: "data",
        sampleSize: 10,
      });
      expect(storageInfoTool.handler).toHaveBeenLastCalledWith(
        {
          table: "att_db.docs",
          column: "data",
          sampleSize: 10,
        },
        expect.any(Object),
      );

      await jsonApi3["convert"]?.("att_db", {
        table: "docs",
        column: "data",
        expectedVersion: 1,
      });
      expect(jsonbConvertTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "att_db",
          table: "docs",
          column: "data",
          expectedVersion: 1,
        },
        expect.any(Object),
      );

      await jsonApi3["toJsonb"]?.("att_db", "docs", {
        column: "data",
        expectedVersion: 1,
      });
      expect(jsonbConvertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "att_db.docs",
          column: "data",
          expectedVersion: 1,
        },
        expect.any(Object),
      );

      // Dotted table.column positional calls with non-column 2nd arg
      await jsonApi3["storageInfo"]?.("docs.data", 5, { id: 1 });
      expect(storageInfoTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs.data",
          sampleSize: 5,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi3["jsonbConvert"]?.("docs.data", { id: 1 }, 2);
      expect(jsonbConvertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs.data",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 2,
        },
        expect.any(Object),
      );

      await jsonApi3["normalizeColumn"]?.("docs.data", "jsonb", { id: 1 }, 3);
      expect(normalizeColTool.handler).toHaveBeenLastCalledWith(
        {
          table: "docs.data",
          outputFormat: "jsonb",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          expectedVersion: 3,
        },
        expect.any(Object),
      );
    });

    it("should handle spatialiteImport attached-schema 3-identifier positional args, trailing schema options, and Map/null additionalData", async () => {
      const importTool: ToolDefinition = {
        name: "sqlite_spatialite_import",
        description: "SpatiaLite import",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([importTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 5-arg (schema, tableName, geometryColumn, format, data)
      await geoApi["spatialiteImport"]?.(
        "aux_imp",
        "places",
        "geom",
        "wkt",
        "POINT(1 2)",
      );
      expect(importTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "aux_imp.places",
          geometryColumn: "geom",
          format: "wkt",
          data: "POINT(1 2)",
        },
        expect.any(Object),
      );

      // 4-arg (schema, tableName, geometryColumn, data) with auto-detected format
      await geoApi["spatialiteImport"]?.(
        "aux_imp",
        "places",
        "geom",
        "POINT(3 4)",
      );
      expect(importTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "aux_imp.places",
          geometryColumn: "geom",
          data: "POINT(3 4)",
        },
        expect.any(Object),
      );

      // Trailing options object with schema and srid
      await geoApi["spatialiteImport"]?.("places", "wkt", "POINT(5 6)", {
        schema: "temp",
        srid: 4326,
      });
      expect(importTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "places",
          format: "wkt",
          data: "POINT(5 6)",
          schema: "temp",
          srid: 4326,
        },
        expect.any(Object),
      );

      // 2-arg + trailing { schema: "temp" }
      await geoApi["spatialiteImport"]?.("places", "POINT(7 8)", {
        schema: "temp",
      });
      expect(importTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "places",
          data: "POINT(7 8)",
          schema: "temp",
        },
        expect.any(Object),
      );

      // Map instance as additionalData
      const addMap = new Map<string, unknown>([["name", "MapPt"]]);
      await geoApi["spatialiteImport"]?.(
        "places",
        "wkt",
        "POINT(9 10)",
        addMap,
      );
      expect(importTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "places",
          format: "wkt",
          data: "POINT(9 10)",
          additionalData: addMap,
        },
        expect.any(Object),
      );
    });
  });

  describe("getGroupMethods", () => {
    it("should return empty array for invalid group", () => {
      const api = createSqliteApi([]);
      const methods = api.getGroupMethods("nonexistent" as any);
      expect(methods).toEqual([]);
    });

    it("should exclude help from method listing", () => {
      const tool: ToolDefinition = {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        handler: vi.fn(),
      };

      const api = createSqliteApi([tool]);
      const methods = api.getGroupMethods("core");
      expect(methods).toContain("readQuery");
      expect(methods).not.toContain("help");
    });

    it("should map 2-arg dotted table.column with condition object vs options object on json.extract", async () => {
      const extractTool: ToolDefinition = {
        name: "sqlite_json_extract",
        description: "Extract",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([extractTool]);
      await api.json.extract("test_jsonb_docs.doc", { id: 1 });
      expect(extractTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs.doc",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await api.json.extract("test_jsonb_docs.doc", {
        column: "id",
        operator: "=",
        value: 1,
      });
      expect(extractTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs.doc",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await api.json.extract("test_jsonb_docs.doc", {
        path: "$.title",
        limit: 2,
      });
      expect(extractTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs.doc",
          path: "$.title",
          limit: 2,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate schema.table vs table.column with trailing options and swapped (table, schema) in text.replace and text.trim", async () => {
      const replaceTool: ToolDefinition = {
        name: "sqlite_text_replace",
        description: "Replace",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const trimTool: ToolDefinition = {
        name: "sqlite_text_trim",
        description: "Trim",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([replaceTool, trimTool]);

      // text.replace("aux_p3.items", { column: "name", search: "old", replacement: "new" })
      await api.text.replace("aux_p3.items", {
        column: "name",
        search: "old",
        replacement: "new",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        {
          table: "aux_p3.items",
          column: "name",
          search: "old",
          replacement: "new",
        },
        expect.any(Object),
      );

      // text.replace("aux_p3.items", "name", "old", { replacement: "new2" })
      await api.text.replace("aux_p3.items", "name", "old", {
        replacement: "new2",
      });
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        {
          table: "aux_p3.items",
          column: "name",
          search: "old",
          replacement: "new2",
        },
        expect.any(Object),
      );

      // Swapped (table, "temp", column, search, replacement)
      await api.text.replace("t_p3", "temp", "col", "val_1", "val_2");
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "t_p3",
          table: "temp",
          column: "col",
          search: "val_1",
          replacement: "val_2",
        },
        expect.any(Object),
      );

      // text.trim("temp.stress_trim_bug", { column: "txt", mode: "left" })
      await api.text.trim("temp.stress_trim_bug", {
        column: "txt",
        mode: "left",
      });
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "temp.stress_trim_bug",
          column: "txt",
          mode: "left",
        },
        expect.any(Object),
      );

      // text.trim("aux_p3.items", { column: "name", mode: "left" })
      await api.text.trim("aux_p3.items", {
        column: "name",
        mode: "left",
      });
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "aux_p3.items",
          column: "name",
          mode: "left",
        },
        expect.any(Object),
      );

      // Swapped (table, "temp", column, mode)
      await api.text.trim("t_p3", "temp", "col", "both");
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "t_p3",
          table: "temp",
          column: "col",
          mode: "both",
        },
        expect.any(Object),
      );
    });

    it("should apply fixed-mode defaults on 1-arg dotted column calls and disambiguate swapped (table, schema) in text.case, text.upper, text.lower, and text.substring", async () => {
      const caseTool: ToolDefinition = {
        name: "sqlite_text_case",
        description: "Case",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const substringTool: ToolDefinition = {
        name: "sqlite_text_substring",
        description: "Substring",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([caseTool, substringTool]);
      const textApi = api.text as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // 1-arg fixed-mode dotted column calls
      await textApi["upper"]?.("test_products.name");
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          column: "test_products.name",
          mode: "upper",
        },
        expect.any(Object),
      );

      await textApi["lower"]?.("main.test_products.name");
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          column: "main.test_products.name",
          mode: "lower",
        },
        expect.any(Object),
      );

      // Fixed-mode aliases toUpper / toLower (positional & object)
      await textApi["toUpper"]?.("test_products", "name");
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "name",
          mode: "upper",
        },
        expect.any(Object),
      );

      await textApi["toUpper"]?.({ table: "test_products", column: "name" });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "name",
          mode: "upper",
        },
        expect.any(Object),
      );

      await textApi["toLower"]?.("test_products", "name", { id: 1 }, 5);
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "name",
          mode: "lower",
          conditions: [{ column: "id", operator: "=", value: 1 }],
          limit: 5,
        },
        expect.any(Object),
      );

      await textApi["toLower"]?.({ table: "test_products", column: "name" });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_products",
          column: "name",
          mode: "lower",
        },
        expect.any(Object),
      );

      // Swapped (table, schema, column, mode) on text.case and text.upper
      await textApi["case"]?.("test_products", "main", "name", "upper", {
        id: 1,
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          mode: "upper",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await textApi["upper"]?.("test_products", "main", "name", { id: 1 });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          mode: "upper",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await textApi["case"]?.("test_products", "main", {
        column: "name",
        mode: "upper",
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          mode: "upper",
        },
        expect.any(Object),
      );

      // 2-part schema.table with trailing options object
      await textApi["case"]?.("temp.stress_case_tbl", {
        column: "txt",
        mode: "lower",
      });
      expect(caseTool.handler).toHaveBeenLastCalledWith(
        {
          table: "temp.stress_case_tbl",
          column: "txt",
          mode: "lower",
        },
        expect.any(Object),
      );

      // Swapped (table, schema) on text.substring
      await textApi["substring"]?.("test_products", "main", "name", 1, 5, {
        id: 1,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          start: 1,
          length: 5,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("test_products", "main", {
        column: "name",
        start: 1,
        length: 5,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          start: 1,
          length: 5,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("test_products", "main", "name", {
        start: 1,
        length: 5,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "test_products",
          table: "main",
          column: "name",
          start: 1,
          length: 5,
        },
        expect.any(Object),
      );

      await textApi["substring"]?.("temp.stress_sub_tbl", {
        column: "txt",
        start: 2,
        length: 4,
      });
      expect(substringTool.handler).toHaveBeenLastCalledWith(
        {
          table: "temp.stress_sub_tbl",
          column: "txt",
          start: 2,
          length: 4,
        },
        expect.any(Object),
      );
    });

    it("should disambiguate positional arguments for admin.analyzeCsvSchema and admin.createCsvTable", async () => {
      const analyzeTool: ToolDefinition = {
        name: "sqlite_analyze_csv_schema",
        description: "Analyze CSV",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const createTool: ToolDefinition = {
        name: "sqlite_create_csv_table",
        description: "Create CSV table",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([analyzeTool, createTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      // Single integer 1 with delimiter maps to sampleRows, not header
      await adminApi["analyzeCsvSchema"]?.("/data/pipe.csv", 1, "|");
      expect(analyzeTool.handler).toHaveBeenLastCalledWith(
        {
          filePath: "/data/pipe.csv",
          sampleRows: 1,
          delimiter: "|",
        },
        expect.any(Object),
      );

      // Two integers: first 1 maps to header, second maps to sampleRows
      await adminApi["analyzeCsv"]?.("/data/pipe.csv", 1, 10, "|");
      expect(analyzeTool.handler).toHaveBeenLastCalledWith(
        {
          filePath: "/data/pipe.csv",
          header: 1,
          sampleRows: 10,
          delimiter: "|",
        },
        expect.any(Object),
      );

      // 3-arg (schema, tableName, optionsObj) and quoted delimiter positional arg
      await adminApi["createCsvTable"]?.("att_csv", "att_tbl", {
        filePath: "/data/pipe.csv",
        delimiter: "|",
      });
      expect(createTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "att_csv",
          tableName: "att_tbl",
          filePath: "/data/pipe.csv",
          delimiter: "|",
        },
        expect.any(Object),
      );

      await adminApi["createCsv"]?.(
        "csv_tbl",
        "/data/pipe.csv",
        '"|"',
        "temp",
      );
      expect(createTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "csv_tbl",
          filePath: "/data/pipe.csv",
          delimiter: '"|"',
          schema: "temp",
        },
        expect.any(Object),
      );
    });

    it("should normalize dotted table.column and swapped schema positional args for statsPercentile and statsCorrelation", async () => {
      const pctTool: ToolDefinition = {
        name: "sqlite_stats_percentile",
        description: "Percentile",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const corrTool: ToolDefinition = {
        name: "sqlite_stats_correlation",
        description: "Correlation",
        group: "stats",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([pctTool, corrTool]);
      const statsApi = api.stats as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await statsApi["statsPercentile"]?.("sales.price", [25, 50, 75]);
      expect(pctTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          column: "price",
          percentiles: [25, 50, 75],
        },
        expect.any(Object),
      );

      await statsApi["statsPercentile"]?.("sales.price", 25, 50, 75);
      expect(pctTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          column: "price",
          percentiles: [25, 50, 75],
        },
        expect.any(Object),
      );

      await statsApi["statsPercentile"]?.("sales", "main", "price", [50]);
      expect(pctTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.sales",
          column: "price",
          percentiles: [50],
        },
        expect.any(Object),
      );

      await statsApi["statsCorrelation"]?.("sales.price", "quantity");
      expect(corrTool.handler).toHaveBeenLastCalledWith(
        {
          table: "sales",
          column1: "price",
          column2: "quantity",
        },
        expect.any(Object),
      );

      await statsApi["statsCorrelation"]?.("sales", "main", "price", "quantity");
      expect(corrTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.sales",
          column1: "price",
          column2: "quantity",
        },
        expect.any(Object),
      );

      await statsApi["statsCorrelation"]?.("sales.price, quantity");
      expect(corrTool.handler).toHaveBeenLastCalledWith(
        {
          columns: "sales.price, quantity",
        },
        expect.any(Object),
      );
    });

    it("should map Set and Map positional conditions in text.trim", async () => {
      const trimTool: ToolDefinition = {
        name: "sqlite_text_trim",
        description: "Trim",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([trimTool]);
      const textApi = api.text as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await textApi["trim"]?.(
        "users",
        "name",
        new Map([["id", 1]]),
      );
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "users",
          column: "name",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await textApi["trim"]?.(
        "users",
        "name",
        new Set([{ column: "id", operator: "=", value: 2 }]),
      );
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "users",
          column: "name",
          conditions: [{ column: "id", operator: "=", value: 2 }],
        },
        expect.any(Object),
      );

      await textApi["trim"]?.("test_jsonb_docs", "doc", "both", "{}");
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          mode: "both",
          characters: "{}",
        },
        expect.any(Object),
      );

      await textApi["trim"]?.("test_jsonb_docs", "doc", "both", '{"a":1}', {
        id: 1,
      });
      expect(trimTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_jsonb_docs",
          column: "doc",
          mode: "both",
          characters: '{"a":1}',
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      const replaceTool: ToolDefinition = {
        name: "sqlite_text_replace",
        description: "Replace",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const apiWithReplace = createSqliteApi([replaceTool]);
      const replaceTextApi = apiWithReplace.text as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await replaceTextApi["replace"]?.(
        "main",
        "test_jsonb_docs",
        "doc",
        '{"old":1}',
        "{}",
      );
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "test_jsonb_docs",
          column: "doc",
          search: '{"old":1}',
          replacement: "{}",
        },
        expect.any(Object),
      );

      await replaceTextApi["replace"]?.(
        "main",
        "test_jsonb_docs",
        "doc",
        '{"old":1}',
        '{"status":"active"}',
      );
      expect(replaceTool.handler).toHaveBeenLastCalledWith(
        {
          schema: "main",
          table: "test_jsonb_docs",
          column: "doc",
          search: '{"old":1}',
          replacement: '{"status":"active"}',
        },
        expect.any(Object),
      );
    });

    it("should normalize spatialiteIndex and spatialiteTransform positional and trailing options signatures", async () => {
      const idxTool: ToolDefinition = {
        name: "sqlite_spatialite_index",
        description: "Spatialite index",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const txTool: ToolDefinition = {
        name: "sqlite_spatialite_transform",
        description: "Spatialite transform",
        group: "geo",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([idxTool, txTool]);
      const geoApi = api.geo as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await geoApi["spatialiteIndex"]?.("check", {
        tableName: "places",
        geometryColumn: "geom",
      });
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          action: "check",
          tableName: "places",
          geometryColumn: "geom",
        },
        expect.any(Object),
      );

      await geoApi["spatialiteIndex"]?.("check", "main", "places", "geom");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          action: "check",
          tableName: "main.places",
          geometryColumn: "geom",
        },
        expect.any(Object),
      );

      await geoApi["spatialiteIndex"]?.("places", "main", "check");
      expect(idxTool.handler).toHaveBeenLastCalledWith(
        {
          tableName: "main.places",
          action: "check",
        },
        expect.any(Object),
      );

      await geoApi["spatialiteTransform"]?.("POINT(0 0)", {
        operation: "buffer",
        distance: 1,
      });
      expect(txTool.handler).toHaveBeenLastCalledWith(
        {
          geometry1: "POINT(0 0)",
          operation: "buffer",
          distance: 1,
        },
        expect.any(Object),
      );

      await geoApi["spatialiteTransform"]?.(
        "POLYGON((0 0,0 2,2 2,2 0,0 0))",
        "POLYGON((1 1,1 3,3 3,3 1,1 1))",
        { op: "intersection" },
      );
      expect(txTool.handler).toHaveBeenLastCalledWith(
        {
          geometry1: "POLYGON((0 0,0 2,2 2,2 0,0 0))",
          geometry2: "POLYGON((1 1,1 3,3 3,3 1,1 1))",
          op: "intersection",
        },
        expect.any(Object),
      );

      await geoApi["spatialiteTransform"]?.(
        "buffer",
        "POINT(0 0)",
        1,
        "'0.05'",
      );
      expect(txTool.handler).toHaveBeenLastCalledWith(
        {
          operation: "buffer",
          geometry1: "POINT(0 0)",
          distance: 1,
          simplifyTolerance: "'0.05'",
        },
        expect.any(Object),
      );
    });

    it("should normalize json.insert and json.update outer-quoted dotted and swapped schema positional arguments", async () => {
      const insertTool: ToolDefinition = {
        name: "sqlite_json_insert",
        description: "JSON insert",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const updateTool: ToolDefinition = {
        name: "sqlite_json_update",
        description: "JSON update",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const mergeTool: ToolDefinition = {
        name: "sqlite_json_merge",
        description: "JSON merge",
        group: "json",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([insertTool, updateTool, mergeTool]);
      const jsonApi = api.json as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await jsonApi["insert"]?.('"docs.data"', { a: 1 }, { id: 5 });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"docs.data"',
          data: { a: 1 },
          otherColumns: { id: 5 },
        },
        expect.any(Object),
      );

      await jsonApi["insert"]?.('"main.docs.data"', { a: 2 });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"main.docs.data"',
          data: { a: 2 },
        },
        expect.any(Object),
      );

      await jsonApi["insert"]?.("docs", "main", "my.col", { a: 3 }, { id: 6 });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: "main.docs",
          column: "my.col",
          data: { a: 3 },
          otherColumns: { id: 6 },
        },
        expect.any(Object),
      );

      await jsonApi["insert"]?.("aux-docs", "aux_db", "my-col", { a: 4 });
      expect(insertTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"aux_db"."aux-docs"',
          column: "my-col",
          data: { a: 4 },
        },
        expect.any(Object),
      );

      await jsonApi["update"]?.('"docs.data"', "$.a", { x: 1 }, "id = 1");
      expect(updateTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"docs.data"',
          path: "$.a",
          value: { x: 1 },
          whereClause: "id = 1",
        },
        expect.any(Object),
      );

      await jsonApi["update"]?.("aux-docs", "aux_db", "my-col", "$.a", 99, {
        id: 1,
      });
      expect(updateTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"aux_db"."aux-docs"',
          column: "my-col",
          path: "$.a",
          value: 99,
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.('"docs.data"', { a: 1 });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"docs.data"',
          mergeData: { a: 1 },
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.('"main.docs.data"', { a: 2 });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"main.docs.data"',
          mergeData: { a: 2 },
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.("aux.docs", "aux_db", "my.col", { a: 3 }, {
        id: 1,
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"aux_db"."aux.docs"',
          column: "my.col",
          mergeData: { a: 3 },
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );

      await jsonApi["merge"]?.("aux.docs", "aux_db", {
        column: "my.col",
        mergeData: { a: 4 },
        conditions: { id: 1 },
      });
      expect(mergeTool.handler).toHaveBeenLastCalledWith(
        {
          table: '"aux_db"."aux.docs"',
          column: "my.col",
          mergeData: { a: 4 },
          conditions: [{ column: "id", operator: "=", value: 1 }],
        },
        expect.any(Object),
      );
    });

    it("normalizes virtualTableInfo and dropVirtualTable nullish placeholders and leading options objects", async () => {
      const vtableInfoTool: ToolDefinition = {
        name: "sqlite_virtual_table_info",
        description: "Virtual table info",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const dropVtableTool: ToolDefinition = {
        name: "sqlite_drop_virtual_table",
        description: "Drop virtual table",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vtableInfoTool, dropVtableTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await adminApi["virtualTableInfo"]?.(undefined, "test_articles_fts");
      expect(vtableInfoTool.handler).toHaveBeenLastCalledWith(
        { tableName: "test_articles_fts" },
        expect.any(Object),
      );

      await adminApi["virtualTableInfo"]?.(
        { tableName: "test_articles_fts" },
        "main",
      );
      expect(vtableInfoTool.handler).toHaveBeenLastCalledWith(
        { tableName: "test_articles_fts", schema: "main" },
        expect.any(Object),
      );

      await adminApi["dropVirtualTable"]?.(undefined, "missing_vt", true);
      expect(dropVtableTool.handler).toHaveBeenLastCalledWith(
        { tableName: "missing_vt", ifExists: true },
        expect.any(Object),
      );

      await adminApi["dropVirtualTable"]?.(
        { tableName: "missing_vt" },
        "main",
        true,
      );
      expect(dropVtableTool.handler).toHaveBeenLastCalledWith(
        { tableName: "missing_vt", schema: "main", ifExists: true },
        expect.any(Object),
      );

      await adminApi["virtualTableInfo"]?.(["main", "test_articles_fts"]);
      expect(vtableInfoTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", tableName: "test_articles_fts" },
        expect.any(Object),
      );

      await adminApi["dropVirtualTable"]?.("missing_vt", "yes");
      expect(dropVtableTool.handler).toHaveBeenLastCalledWith(
        { tableName: "missing_vt", ifExists: "yes" },
        expect.any(Object),
      );

      await adminApi["dropVirtualTable"]?.(["temp", "missing_vt", "on"]);
      expect(dropVtableTool.handler).toHaveBeenLastCalledWith(
        { schema: "temp", tableName: "missing_vt", ifExists: "on" },
        expect.any(Object),
      );
    });

    it("normalizes vector.search positional (minSimilarity, maxDistance, limit) when maxDistance is an integer-valued float and quoted boolean/numeric strings", async () => {
      const searchTool: ToolDefinition = {
        name: "sqlite_vector_search",
        description: "Vector search",
        group: "vector",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([searchTool]);
      const vectorApi = api.vector as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await vectorApi["search"]?.(
        "test_embeddings",
        "embedding",
        [0.1, 0.2],
        "l2_distance",
        "id, category",
        { category: "tech" },
        0.01,
        10.0,
        2,
        true,
      );
      expect(searchTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_embeddings",
          vectorColumn: "embedding",
          queryVector: [0.1, 0.2],
          metric: "l2_distance",
          returnColumns: "id, category",
          conditions: [{ column: "category", operator: "=", value: "tech" }],
          minSimilarity: 0.01,
          maxDistance: 10.0,
          limit: 2,
          includeVector: true,
        },
        expect.any(Object),
      );

      await vectorApi["search"]?.(
        "test_embeddings",
        [0.1, 0.2],
        '"0.5"',
        '"10"',
        '"3"',
        '"true"',
      );
      expect(searchTool.handler).toHaveBeenLastCalledWith(
        {
          table: "test_embeddings",
          queryVector: [0.1, 0.2],
          minSimilarity: '"0.5"',
          maxDistance: '"10"',
          limit: '"3"',
          includeVector: '"true"',
        },
        expect.any(Object),
      );
    });

    it("normalizes admin.vacuum and admin.listVirtualTables Map/Set/Array and yes/no/on/off boolean inputs", async () => {
      const vacuumTool: ToolDefinition = {
        name: "sqlite_vacuum",
        description: "Vacuum database",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const listVtableTool: ToolDefinition = {
        name: "sqlite_list_virtual_tables",
        description: "List virtual tables",
        group: "admin",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([vacuumTool, listVtableTool]);
      const adminApi = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await adminApi["vacuum"]?.("no");
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { analyze: "no" },
        expect.any(Object),
      );

      await adminApi["vacuum"]?.(
        new Map<string, unknown>([
          ["schema", "main"],
          ["analyze", "off"],
        ]),
      );
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", analyze: "off" },
        expect.any(Object),
      );

      await adminApi["vacuum"]?.(new Set(["main", false]));
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", analyze: false },
        expect.any(Object),
      );

      await adminApi["vacuum"]?.(new Set());
      expect(vacuumTool.handler).toHaveBeenLastCalledWith(
        {},
        expect.any(Object),
      );

      await adminApi["listVirtualTables"]?.(new Set(["main", "test_%"]));
      expect(listVtableTool.handler).toHaveBeenLastCalledWith(
        { schema: "main", pattern: "test_%" },
        expect.any(Object),
      );

      expect(
        VacuumCodeModeValidationSchema.parse({ analyze: "no", schema: "main" }),
      ).toEqual({
        analyze: false,
        schema: "main",
      });
      expect(
        VacuumCodeModeValidationSchema.parse(new Set(["main", "off"])),
      ).toEqual({
        analyze: false,
        schema: "main",
      });
      expect(
        ListVirtualTablesCodeModeValidationSchema.parse(
          new Set(["main", "test_%"]),
        ),
      ).toEqual({
        schema: "main",
        pattern: "test_%",
      });
    });

    it("should preserve trailing options for text.toUpper and text.toLower aliases", async () => {
      const textCaseTool: ToolDefinition = {
        name: "sqlite_text_case",
        description: "Text case",
        group: "text",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };

      const api = createSqliteApi([textCaseTool]);
      const textApi = api.text as unknown as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await textApi["toUpper"]?.("users", "name", {
        limit: 5,
      });
      expect(textCaseTool.handler).toHaveBeenLastCalledWith(
        { table: "users", column: "name", mode: "upper", limit: 5 },
        expect.any(Object),
      );

      await textApi["toLower"]?.("users", "name", {
        where: "id > 0",
      });
      expect(textCaseTool.handler).toHaveBeenLastCalledWith(
        { table: "users", column: "name", mode: "lower", whereClause: "id > 0" },
        expect.any(Object),
      );
    });

    it("should avoid Object.prototype collisions while failing closed on forbidden keys and dirty containers", async () => {
      const mockTool: ToolDefinition = {
        name: "sqlite_read_query",
        description: "Read",
        group: "core",
        handler: vi.fn().mockResolvedValue({ success: true }),
      };
      const api = createSqliteApi([mockTool]);
      await api.core.readQuery({ query: "SELECT 1", to_string: "ok" });

      const captured = vi.mocked(mockTool.handler).mock.calls[0]?.[0] as Record<
        string,
        unknown
      >;
      expect(captured["query"]).toBe("SELECT 1");
      expect(Object.hasOwn(captured, "toString")).toBe(true);
      expect(captured["toString"]).toBe("ok");

      const forbiddenPayload = JSON.parse(
        '{"query":"SELECT 1","__proto__":{"polluted":true},"constructor":"bad"}',
      ) as Record<string, unknown>;
      const badRes = await api.core.readQuery(forbiddenPayload);
      expect(badRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      class CustomParamBox {
        query = "SELECT 1";
      }
      expect(await api.core.readQuery(new CustomParamBox())).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(
        await api.core.readQuery({ query: "SELECT 1", [Symbol("s")]: 1 }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      const dirtyMap = Object.assign(new Map([["query", "SELECT 1"]]), { extra: 1 });
      expect(await api.core.readQuery(dirtyMap)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      const dirtySet = Object.assign(new Set(["SELECT 1"]), { extra: 1 });
      expect(await api.core.readQuery(dirtySet)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(vi.mocked(mockTool.handler)).toHaveBeenCalledTimes(1);
    });
  });
});
