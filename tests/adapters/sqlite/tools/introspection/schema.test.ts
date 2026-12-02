/**
 * Introspection Tools Tests - Schema
 *
 * Tests for SQLite schema introspection tools:
 * dependency_graph, topological_sort, cascade_simulator,
 * schema_snapshot, constraint_analysis, migration_risks.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  CascadeSimulatorSchema,
  CascadeSimulatorValidationSchema,
  ConstraintAnalysisSchema,
  DependencyGraphPostPreprocessSchema,
  DependencyGraphSchema,
  DependencyGraphValidationSchema,
  MigrationRisksSchema,
  SchemaDiffSchema,
  SchemaSnapshotSchema,
  TopologicalSortPostPreprocessSchema,
  TopologicalSortSchema,
  TopologicalSortValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

function parseMcpToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content in MCP tool response");
  }
  const first: unknown = result["content"][0];
  if (
    !isRecord(first) ||
    first["type"] !== "text" ||
    typeof first["text"] !== "string"
  ) {
    throw new Error("Missing text content in MCP tool response");
  }
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    first["text"],
  );
  const rawJson = match?.[1] ?? first["text"];
  const parsed: unknown = JSON.parse(rawJson);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response text");
  }
  return parsed;
}

describe("Introspection Schema Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) =>
        tool.handler(params, codeModeContext as never),
      );
    }

    // Enable foreign keys (required for PRAGMA foreign_key_list)
    await adapter.executeWriteQuery("PRAGMA foreign_keys = ON");

    // Set up schema with FK relationships for introspection
    await adapter.executeWriteQuery(
      "CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      `CREATE TABLE employees (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        dept_id INTEGER REFERENCES departments(id) ON DELETE CASCADE
      )`,
    );
    await adapter.executeWriteQuery(
      `CREATE TABLE projects (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        lead_id INTEGER REFERENCES employees(id) ON DELETE SET NULL
      )`,
    );
    await adapter.executeWriteQuery(
      "INSERT INTO departments (id, name) VALUES (1, 'Engineering'), (2, 'Marketing')",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO employees (id, name, dept_id) VALUES (1, 'Alice', 1), (2, 'Bob', 2)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO projects (id, title, lead_id) VALUES (1, 'Alpha', 1)",
    );
  });

  afterEach(async () => {
    clearToolScopes();
    await adapter.disconnect();
  });

  // ===========================================================================
  // Dependency Graph
  // ===========================================================================

  describe("sqlite_dependency_graph", () => {
    it("should build a FK dependency graph", async () => {
      const result = (await tools.get("sqlite_dependency_graph")?.({})) as {
        success: boolean;
        nodes: { table: string }[];
        edges: { from: string; to: string }[];
        stats: {
          totalTables: number;
          totalRelationships: number;
          rootTables: string[];
          leafTables: string[];
        };
      };

      expect(result.success).toBe(true);
      expect(result.nodes.length).toBeGreaterThanOrEqual(3);
      expect(result.edges.length).toBe(2);
      expect(result.stats.totalTables).toBeGreaterThanOrEqual(3);
      expect(result.stats.totalRelationships).toBe(2);
    });

    it("should identify root and leaf tables", async () => {
      const result = (await tools.get("sqlite_dependency_graph")?.({})) as {
        success: boolean;
        stats: { rootTables: string[]; leafTables: string[] };
      };

      expect(result.success).toBe(true);
      // "root" = referenced by others but doesn't reference anything
      // departments is referenced by employees but has no outgoing FKs → root
      expect(result.stats.rootTables).toContain("departments");
      // "leaf" = references others but isn't referenced by anything
      // projects references employees but nothing references projects → leaf
      expect(result.stats.leafTables).toContain("projects");
      // They should be disjoint
      const intersection = result.stats.rootTables.filter((t: string) =>
        result.stats.leafTables.includes(t),
      );
      expect(intersection).toHaveLength(0);
    });

    it("should resolve literal dotted table names and reject nonexistent schema prefixes", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "org.parent" (id INTEGER PRIMARY KEY)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE "org.child" (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES "org.parent"(id))`,
      );

      const unquotedRes = (await tools.get("sqlite_dependency_graph")?.({
        table: "org.child",
      })) as {
        success: boolean;
        nodes: { table: string }[];
        stats: { rootTables: string[]; leafTables: string[] };
      };
      expect(unquotedRes.success).toBe(true);
      expect(unquotedRes.nodes.map((n) => n.table)).toEqual([
        "org.child",
        "org.parent",
      ]);
      expect(unquotedRes.stats.rootTables).toEqual(["org.parent"]);
      expect(unquotedRes.stats.leafTables).toEqual(["org.child"]);

      const bogusSchemaRes = (await tools.get("sqlite_dependency_graph")?.({
        table: "nonexistent_schema.departments",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(bogusSchemaRes.success).toBe(false);
      expect(bogusSchemaRes.code).toBe("TABLE_NOT_FOUND");

      const directBogusSchemaRes = (await tools.get("sqlite_dependency_graph")?.({
        table: "org.child",
        schema: "nonexistent_schema",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directBogusSchemaRes.success).toBe(false);
      expect(directBogusSchemaRes.code).toBe("VALIDATION_ERROR");

      const bogusSchemaDottedRes = (await codeModeTools.get(
        "sqlite_dependency_graph",
      )?.({
        table: "org.child",
        schema: "nonexistent_schema",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(bogusSchemaDottedRes.success).toBe(false);
      expect(bogusSchemaDottedRes.code).toBe("TABLE_NOT_FOUND");

      const aliasMainRes = (await codeModeTools.get(
        "sqlite_dependency_graph",
      )?.({
        table: "org.child",
        alias: "main",
      })) as {
        success: boolean;
      };
      expect(aliasMainRes.success).toBe(true);
    });

    it("should identify root tables even when they have a self-referencing FK", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE categories (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES categories(id))`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE category_items (id INTEGER PRIMARY KEY, cat_id INTEGER REFERENCES categories(id))`,
      );

      const result = (await tools.get("sqlite_dependency_graph")?.({
        table: "categories",
      })) as {
        success: boolean;
        stats: { rootTables: string[]; leafTables: string[] };
      };
      expect(result.success).toBe(true);
      expect(result.stats.rootTables).toEqual(["categories"]);
      expect(result.stats.leafTables).toEqual(["category_items"]);
    });

    it("should not allow TEMP tables to shadow main table foreign keys or row counts", async () => {
      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE employees (id INTEGER PRIMARY KEY)`,
      );

      const directDgResult = (await tools.get("sqlite_dependency_graph")?.({
        table: "employees",
        includeRowCounts: true,
      })) as {
        success: boolean;
        nodes: { table: string; rowCount?: number }[];
        edges: { from: string; to: string }[];
      };

      expect(directDgResult.success).toBe(true);
      const directEmpNode = directDgResult.nodes.find(
        (n) => n.table === "employees",
      );
      expect(directEmpNode?.rowCount).toBe(2);
      expect(directDgResult.edges).toHaveLength(2);

      const dgResult = (await codeModeTools.get("sqlite_dependency_graph")?.({
        table_name: "employees",
        include_row_counts: "true",
      })) as {
        success: boolean;
        nodes: { table: string; rowCount?: number }[];
        edges: { from: string; to: string }[];
      };

      expect(dgResult.success).toBe(true);
      const empNode = dgResult.nodes.find((n) => n.table === "employees");
      expect(empNode?.rowCount).toBe(2);
      expect(dgResult.edges).toHaveLength(2);

      const directTsResult = (await tools.get("sqlite_topological_sort")?.({
        direction: "create",
        excludeSystemTables: true,
      })) as {
        success: boolean;
        order: { table: string; dependencies: string[] }[];
      };

      expect(directTsResult.success).toBe(true);
      const directEmpOrder = directTsResult.order.find(
        (o) => o.table === "employees",
      );
      expect(directEmpOrder?.dependencies).toEqual(["departments"]);

      const tsResult = (await codeModeTools.get("sqlite_topological_sort")?.({
        dir: "create",
        exclude_system_tables: true,
      })) as {
        success: boolean;
        order: { table: string; dependencies: string[] }[];
      };

      expect(tsResult.success).toBe(true);
      const empOrder = tsResult.order.find((o) => o.table === "employees");
      expect(empOrder?.dependencies).toEqual(["departments"]);

      const directDgNullRes = (await tools.get("sqlite_dependency_graph")?.({
        table: null,
        includeRowCounts: null,
        nodesOnly: null,
        excludeSystemTables: null,
      })) as {
        success: boolean;
        nodes: { table: string; rowCount?: number }[];
      };
      expect(directDgNullRes.success).toBe(true);
      expect(directDgNullRes.nodes.length).toBeGreaterThanOrEqual(3);

      const dgNullIncludeRes = (await codeModeTools.get(
        "sqlite_dependency_graph",
      )?.({
        table: null,
        includeRowCounts: null,
        includeSystemTables: false,
      })) as {
        success: boolean;
        nodes: { table: string; rowCount?: number }[];
      };
      expect(dgNullIncludeRes.success).toBe(true);
      expect(dgNullIncludeRes.nodes.length).toBeGreaterThanOrEqual(3);

      const directTsNullRes = (await tools.get("sqlite_topological_sort")?.({
        direction: null,
        excludeSystemTables: null,
      })) as {
        success: boolean;
        direction: string;
      };
      expect(directTsNullRes.success).toBe(true);
      expect(directTsNullRes.direction).toBe("create");

      const tsNullIncludeRes = (await codeModeTools.get(
        "sqlite_topological_sort",
      )?.({
        direction: null,
        includeSystemTables: false,
      })) as {
        success: boolean;
        direction: string;
      };
      expect(tsNullIncludeRes.success).toBe(true);
      expect(tsNullIncludeRes.direction).toBe("create");
    });

    it("should expose MCP JSON Schema properties and handle undefined params", async () => {
      expect(DependencyGraphSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(DependencyGraphSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          "table" in jsonSchema.properties &&
          "includeRowCounts" in jsonSchema.properties &&
          "nodesOnly" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_dependency_graph")?.(
        undefined,
      )) as {
        success: boolean;
        nodes?: { table: string; rowCount?: number }[];
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.nodes?.length).toBeGreaterThanOrEqual(3);
    });

    it("should handle composite FKs, implicit PK FKs, commented virtual tables, shadow rejections, and empty DBs", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE tenant_orgs (
          tenant_id INTEGER NOT NULL,
          org_code TEXT NOT NULL,
          PRIMARY KEY (tenant_id, org_code)
        )`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE tenant_members (
          id INTEGER PRIMARY KEY,
          tenant_id INTEGER NOT NULL,
          org_code TEXT NOT NULL,
          FOREIGN KEY (tenant_id, org_code) REFERENCES tenant_orgs(tenant_id, org_code) ON DELETE CASCADE
        )`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE member_badges (
          id INTEGER PRIMARY KEY,
          member_id INTEGER REFERENCES tenant_members
        )`,
      );
      await adapter.executeWriteQuery(
        `/* leading comment USING fake */ CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)`,
      );

      const dgRes = (await tools.get("sqlite_dependency_graph")?.({})) as {
        success: boolean;
        nodes: { table: string; rowCount?: number }[];
        edges: {
          from: string;
          to: string;
          fromColumn: string;
          toColumn: string | null;
          onDelete: string;
        }[];
      };
      expect(dgRes.success).toBe(true);
      expect(dgRes.nodes.map((n) => n.table)).toContain("docs_fts");
      expect(dgRes.nodes.map((n) => n.table)).not.toContain("docs_fts_data");
      expect(dgRes.edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: "tenant_members",
            to: "tenant_orgs",
            fromColumn: "tenant_id, org_code",
            toColumn: "tenant_id, org_code",
            onDelete: "CASCADE",
          }),
          expect.objectContaining({
            from: "member_badges",
            to: "tenant_members",
            fromColumn: "member_id",
            toColumn: null,
          }),
        ]),
      );

      const shadowErr = (await tools.get("sqlite_dependency_graph")?.({
        table: "docs_fts_data",
      })) as Record<string, unknown>;
      expect(shadowErr["success"]).toBe(false);
      expect(shadowErr["code"]).toBe("VALIDATION_ERROR");
      expect(shadowErr["recoverable"]).toBe(false);
      expect(String(shadowErr["error"] ?? "")).toContain("shadow table");

      const emptyAdapter = createTestAdapter();
      await emptyAdapter.connect({
        type: "sqlite",
        connectionString: ":memory:",
      });
      try {
        const ctx = { scopes: ["read"] };
        const emptyDg = (await emptyAdapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_dependency_graph")
          ?.handler({}, ctx as never)) as Record<string, unknown>;
        expect(emptyDg["success"]).toBe(true);
        expect(emptyDg["nodes"]).toEqual([]);
        expect(emptyDg["edges"]).toEqual([]);
        expect(emptyDg["stats"]).toEqual({
          totalTables: 0,
          totalRelationships: 0,
          rootTables: [],
          leafTables: [],
        });

        const emptyTs = (await emptyAdapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_topological_sort")
          ?.handler({}, ctx as never)) as Record<string, unknown>;
        expect(emptyTs["success"]).toBe(true);
        expect(emptyTs["order"]).toEqual([]);
        expect(emptyTs["hasCycles"]).toBe(false);
      } finally {
        await emptyAdapter.disconnect();
      }
    });
  });

  // ===========================================================================
  // Topological Sort
  // ===========================================================================

  describe("sqlite_topological_sort", () => {
    it("should return safe creation order", async () => {
      const result = (await tools.get("sqlite_topological_sort")?.({})) as {
        success: boolean;
        order: { table: string; level: number; dependencies: string[] }[];
        hasCycles: boolean;
        direction: string;
      };

      expect(result.success).toBe(true);
      expect(result.hasCycles).toBe(false);
      expect(result.order).toBeInstanceOf(Array);
      expect(result.order.length).toBeGreaterThanOrEqual(3);
      expect(result.direction).toBe("create");

      // departments must appear before employees (FK dependency)
      const tableNames = result.order.map((o) => o.table);
      const deptIdx = tableNames.indexOf("departments");
      const empIdx = tableNames.indexOf("employees");
      expect(deptIdx).toBeLessThan(empIdx);
    });

    it("should support reverse order for drops", async () => {
      const result = (await tools.get("sqlite_topological_sort")?.({
        direction: "drop",
      })) as {
        success: boolean;
        order: { table: string }[];
        direction: string;
      };

      expect(result.success).toBe(true);
      expect(result.direction).toBe("drop");

      // In reverse, employees should come before departments
      const tableNames = result.order.map((o) => o.table);
      const deptIdx = tableNames.indexOf("departments");
      const empIdx = tableNames.indexOf("employees");
      expect(empIdx).toBeLessThan(deptIdx);
    });

    it("should deduplicate dependencies when multiple FKs reference the same table", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE messages (
          id INTEGER PRIMARY KEY,
          sender_id INTEGER REFERENCES employees(id),
          receiver_id INTEGER REFERENCES employees(id)
        )`,
      );

      const result = (await tools.get("sqlite_topological_sort")?.({
        direction: "create",
      })) as {
        success: boolean;
        order: { table: string; dependencies: string[] }[];
      };

      expect(result.success).toBe(true);
      const msgEntry = result.order.find((o) => o.table === "messages");
      expect(msgEntry?.dependencies).toEqual(["employees"]);
    });

    it("should report cycles in dependency direction and place downstream leaves after broken cycles", async () => {
      await adapter.executeWriteQuery("PRAGMA foreign_keys = OFF");
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES cyc_b(id))`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_b (id INTEGER PRIMARY KEY, c_id INTEGER REFERENCES cyc_c(id))`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_c (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES cyc_a(id))`,
      );
      // Named 'a_downstream' so it sorts alphabetically before 'cyc_a'
      await adapter.executeWriteQuery(
        `CREATE TABLE a_downstream (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES cyc_a(id))`,
      );
      await adapter.executeWriteQuery("PRAGMA foreign_keys = ON");

      const dgResult = (await tools.get("sqlite_dependency_graph")?.({
        table: "cyc_a",
      })) as {
        success: boolean;
        circularDependencies?: string[][];
      };
      const tsResult = (await tools.get("sqlite_topological_sort")?.({
        direction: "create",
      })) as {
        success: boolean;
        hasCycles: boolean;
        cycles?: string[][];
        order: { table: string; level: number }[];
      };

      expect(tsResult.success).toBe(true);
      expect(tsResult.hasCycles).toBe(true);
      expect(tsResult.cycles).toEqual(dgResult.circularDependencies);

      const names = tsResult.order.map((o) => o.table);
      expect(names.indexOf("cyc_a")).toBeLessThan(names.indexOf("a_downstream"));
    });

    it("should expose MCP JSON Schema properties and handle undefined params", async () => {
      expect(TopologicalSortSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(TopologicalSortSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          "direction" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_topological_sort")?.(
        undefined,
      )) as {
        success: boolean;
        direction?: string;
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.direction).toBe("create");
    });
  });

  // ===========================================================================
  // Cascade Simulator
  // ===========================================================================

  describe("sqlite_cascade_simulator", () => {
    it("should simulate cascading deletes", async () => {
      const result = (await tools.get("sqlite_cascade_simulator")?.({
        table: "departments",
      })) as {
        success: boolean;
        sourceTable: string;
        affectedTables: { table: string; action: string; depth: number }[];
        severity: string;
      };

      expect(result.success).toBe(true);
      expect(result.sourceTable).toBe("departments");
      // employees CASCADE → should appear
      expect(result.affectedTables.some((t) => t.table === "employees")).toBe(
        true,
      );
    });

    it("should return empty affected list for leaf tables", async () => {
      const result = (await tools.get("sqlite_cascade_simulator")?.({
        table: "projects",
      })) as {
        success: boolean;
        affectedTables: { table: string }[];
      };

      expect(result.success).toBe(true);
      // projects is a leaf — no tables reference it via FK
      expect(result.affectedTables.length).toBe(0);
    });

    it("should handle nonexistent table gracefully", async () => {
      const result = (await tools.get("sqlite_cascade_simulator")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should support includeEstimatedRows option", async () => {
      const withRows = (await tools.get("sqlite_cascade_simulator")?.({
        table: "departments",
        includeEstimatedRows: true,
      })) as {
        success: boolean;
        affectedTables: { table: string; estimatedRows?: number }[];
      };
      expect(withRows.success).toBe(true);
      expect(withRows.affectedTables.length).toBeGreaterThan(0);
      expect(withRows.affectedTables[0]?.estimatedRows).toBeDefined();

      const withoutRows = (await tools.get("sqlite_cascade_simulator")?.({
        table: "departments",
        includeEstimatedRows: false,
      })) as {
        success: boolean;
        affectedTables: { table: string; estimatedRows?: number }[];
      };
      expect(withoutRows.success).toBe(true);
      expect(withoutRows.affectedTables.length).toBeGreaterThan(0);
      expect(withoutRows.affectedTables[0]?.estimatedRows).toBeUndefined();
    });

    it("should support parameter aliases in Code Mode and reject invalid or excluded table identifiers", async () => {
      const directDrop = (await tools.get("sqlite_cascade_simulator")?.({
        table: "departments",
        operation: "DROP",
        compact: true,
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
        affectedTables: { table: string; action: string; path?: string[] }[];
      };
      expect(directDrop.success).toBe(true);
      expect(directDrop.sourceTable).toBe("departments");
      expect(directDrop.operation).toBe("DROP");
      expect(directDrop.affectedTables[0]?.action).toBe(
        "BLOCKED (Schema dependency)",
      );
      expect(directDrop.affectedTables[0]?.path).toBeUndefined();

      const aliased = (await codeModeTools.get("sqlite_cascade_simulator")?.({
        tableName: "departments",
        action: "drop",
        compact: true,
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
        affectedTables: { table: string; action: string; path?: string[] }[];
      };
      expect(aliased.success).toBe(true);
      expect(aliased.sourceTable).toBe("departments");
      expect(aliased.operation).toBe("DROP");
      expect(aliased.affectedTables[0]?.action).toBe(
        "BLOCKED (Schema dependency)",
      );
      expect(aliased.affectedTables[0]?.path).toBeUndefined();

      for (const badTable of [
        "",
        "   ",
        '""',
        "''",
        "main.",
        ".",
        "..",
        '""."departments"',
        '"   "."departments"',
        "sqlite_master",
        "main.sqlite_master",
        "sqlite_schema",
        "users\x00",
      ]) {
        const badRes = (await tools.get("sqlite_cascade_simulator")?.({
          table: badTable,
        })) as { success: boolean; code?: string };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("VALIDATION_ERROR");
      }

      // Nonexistent leading-dot table should not falsely fall back to "departments"
      const dotNotFound = (await tools.get("sqlite_cascade_simulator")?.({
        table: ".departments",
      })) as { success: boolean; code?: string };
      expect(dotNotFound.success).toBe(false);
      expect(dotNotFound.code).toBe("TABLE_NOT_FOUND");

      // Actual leading-dot table in sqlite_master should resolve via unquoted or quoted name
      await adapter.executeWriteQuery(
        `CREATE TABLE ".lead_tbl" (id INTEGER PRIMARY KEY)`,
      );
      const directLeadRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: ".lead_tbl",
        operation: "DELETE",
        includeEstimatedRows: false,
      })) as { success: boolean; sourceTable?: string };
      expect(directLeadRes.success).toBe(true);
      expect(directLeadRes.sourceTable).toBe(".lead_tbl");

      const leadRes = (await codeModeTools.get("sqlite_cascade_simulator")?.({
        name: ".lead_tbl",
        type: "delete",
        includeRows: false,
      })) as { success: boolean; sourceTable?: string };
      expect(leadRes.success).toBe(true);
      expect(leadRes.sourceTable).toBe(".lead_tbl");

      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY)",
      );
      const excludedSys = (await tools.get("sqlite_cascade_simulator")?.({
        table: "spatial_ref_sys",
      })) as { success: boolean; code?: string };
      expect(excludedSys.success).toBe(false);
      expect(excludedSys.code).toBe("VALIDATION_ERROR");

      const directIncludedSys = (await tools.get("sqlite_cascade_simulator")?.({
        table: "spatial_ref_sys",
        excludeSystemTables: false,
      })) as { success: boolean; sourceTable?: string };
      expect(directIncludedSys.success).toBe(true);
      expect(directIncludedSys.sourceTable).toBe("spatial_ref_sys");

      const includedSys = (await codeModeTools.get("sqlite_cascade_simulator")?.({
        target: "spatial_ref_sys",
        excludeSystem: false,
      })) as { success: boolean; sourceTable?: string };
      expect(includedSys.success).toBe(true);
      expect(includedSys.sourceTable).toBe("spatial_ref_sys");
    });

    it("should not report a self-referencing FK as blocking DROP on its own table", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE self_tree (
          id INTEGER PRIMARY KEY,
          parent_id INTEGER REFERENCES self_tree(id) ON DELETE CASCADE
        )`,
      );

      const dropRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: "self_tree",
        operation: "DROP",
      })) as {
        success: boolean;
        affectedTables: { table: string; action: string }[];
        severity: string;
        stats: { blockingActions: number; totalTablesAffected: number };
      };
      expect(dropRes.success).toBe(true);
      expect(dropRes.affectedTables).toHaveLength(0);
      expect(dropRes.stats.blockingActions).toBe(0);
      expect(dropRes.severity).toBe("low");

      // DELETE should still report the self-referencing CASCADE action
      const delRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: "self_tree",
        operation: "DELETE",
      })) as {
        success: boolean;
        affectedTables: { table: string; action: string }[];
        stats: { cascadeActions: number };
      };
      expect(delRes.success).toBe(true);
      expect(delRes.affectedTables).toHaveLength(1);
      expect(delRes.affectedTables[0]?.table).toBe("self_tree");
      expect(delRes.stats.cascadeActions).toBe(1);
    });

    it("should propagate UPDATE cascades only across overlapping referenced columns and expose MCP JSON Schema", async () => {
      expect(CascadeSimulatorSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(CascadeSimulatorSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(CascadeSimulatorSchema.safeParse({}).success).toBe(true);
      expect(CascadeSimulatorValidationSchema.safeParse({}).success).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "table" in jsonSchema.properties &&
          "operation" in jsonSchema.properties &&
          "compact" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties &&
          "includeEstimatedRows" in jsonSchema.properties,
      ).toBe(true);

      await adapter.executeWriteQuery(
        `CREATE TABLE upd_orgs (
          id INTEGER PRIMARY KEY,
          org_code TEXT NOT NULL,
          UNIQUE (id, org_code)
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE upd_depts (
          id INTEGER PRIMARY KEY,
          org_id INTEGER NOT NULL,
          org_code TEXT NOT NULL,
          parent_dept_id INTEGER REFERENCES upd_depts(id) ON DELETE CASCADE,
          FOREIGN KEY (org_id, org_code) REFERENCES upd_orgs(id, org_code)
            ON DELETE CASCADE ON UPDATE CASCADE
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE upd_teams (
          id INTEGER PRIMARY KEY,
          dept_id INTEGER NOT NULL REFERENCES upd_depts(id)
            ON DELETE CASCADE ON UPDATE RESTRICT
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE upd_org_mirrors (
          org_id INTEGER PRIMARY KEY REFERENCES upd_orgs(id) ON UPDATE CASCADE
        ) STRICT`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE upd_mirror_badges (
          id INTEGER PRIMARY KEY,
          mirror_org_id INTEGER NOT NULL REFERENCES upd_org_mirrors ON UPDATE RESTRICT
        ) STRICT`,
      );

      // Updating upd_orgs cascades to upd_depts.(org_id, org_code), NOT upd_depts.id,
      // so upd_teams (referencing upd_depts.id) and upd_depts self-FK must NOT fire;
      // meanwhile upd_org_mirrors.org_id IS upd_org_mirrors's PK, so upd_mirror_badges MUST fire at depth 2.
      const updRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: "upd_orgs",
        operation: "UPDATE",
      })) as {
        success: boolean;
        affectedTables: {
          table: string;
          action: string;
          depth: number;
          path?: string[];
        }[];
        stats: {
          totalTablesAffected: number;
          cascadeActions: number;
          blockingActions: number;
          maxDepth: number;
        };
      };

      expect(updRes.success).toBe(true);
      expect(
        updRes.affectedTables.some((t) => t.table === "upd_teams"),
      ).toBe(false);
      expect(
        updRes.affectedTables.filter((t) => t.table === "upd_depts"),
      ).toHaveLength(1);
      expect(
        updRes.affectedTables.find((t) => t.table === "upd_mirror_badges"),
      ).toMatchObject({
        table: "upd_mirror_badges",
        action: "BLOCKED (RESTRICT)",
        depth: 2,
        path: ["upd_orgs", "upd_org_mirrors", "upd_mirror_badges"],
      });
      expect(updRes.stats).toMatchObject({
        totalTablesAffected: 3,
        cascadeActions: 2,
        blockingActions: 1,
        maxDepth: 2,
      });
    });

    it("should score depth > 2 cascades as critical, stop propagation after SET NULL/SET DEFAULT, handle TRUNCATE, and terminate on FK cycles", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_l0 (id INTEGER PRIMARY KEY)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_l1 (id INTEGER PRIMARY KEY, l0_id INTEGER REFERENCES cas_l0(id) ON DELETE CASCADE)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_l2 (id INTEGER PRIMARY KEY, l1_id INTEGER REFERENCES cas_l1(id) ON DELETE CASCADE)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_l3 (id INTEGER PRIMARY KEY, l2_id INTEGER REFERENCES cas_l2(id) ON DELETE CASCADE)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_set_null (id INTEGER PRIMARY KEY, l3_id INTEGER REFERENCES cas_l3(id) ON DELETE SET NULL)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_after_set_null (id INTEGER PRIMARY KEY, sn_id INTEGER REFERENCES cas_set_null(id) ON DELETE CASCADE)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cas_set_default (id INTEGER PRIMARY KEY, l0_id INTEGER DEFAULT 0 REFERENCES cas_l0(id) ON DELETE SET DEFAULT)`,
      );

      const deepRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: "cas_l0",
        operation: "TRUNCATE",
      })) as {
        success: boolean;
        operation: string;
        severity: string;
        affectedTables: { table: string; action: string; depth: number }[];
        stats: {
          cascadeActions: number;
          setNullActions: number;
          maxDepth: number;
        };
      };
      expect(deepRes.success).toBe(true);
      expect(deepRes.operation).toBe("TRUNCATE");
      expect(deepRes.severity).toBe("critical");
      expect(deepRes.stats.maxDepth).toBe(4);
      expect(deepRes.stats.cascadeActions).toBe(3);
      expect(deepRes.stats.setNullActions).toBe(2);
      expect(
        deepRes.affectedTables.some((t) => t.table === "cas_after_set_null"),
      ).toBe(false);
      expect(
        deepRes.affectedTables.find((t) => t.table === "cas_set_default"),
      ).toMatchObject({ action: "SET DEFAULT", depth: 1 });

      // Cyclic ON DELETE CASCADE between cyc_a and cyc_b must terminate cleanly
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_b (id INTEGER PRIMARY KEY, a_id INTEGER)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES cyc_b(id) ON DELETE CASCADE)`,
      );
      await adapter.executeWriteQuery(`DROP TABLE cyc_b`);
      await adapter.executeWriteQuery(
        `CREATE TABLE cyc_b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES cyc_a(id) ON DELETE CASCADE)`,
      );

      const cycRes = (await tools.get("sqlite_cascade_simulator")?.({
        table: "cyc_a",
        operation: "DELETE",
      })) as {
        success: boolean;
        affectedTables: { table: string; action: string; path?: string[] }[];
        stats: { totalTablesAffected: number; cascadeActions: number };
      };
      expect(cycRes.success).toBe(true);
      expect(cycRes.stats.totalTablesAffected).toBe(2);
      expect(cycRes.stats.cascadeActions).toBe(2);
      expect(cycRes.affectedTables).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            table: "cyc_b",
            action: "CASCADE DELETE",
            path: ["cyc_a", "cyc_b"],
          }),
          expect.objectContaining({
            table: "cyc_a",
            action: "CASCADE DELETE",
            path: ["cyc_a", "cyc_b", "cyc_a"],
          }),
        ]),
      );
    });
  });

  // ===========================================================================
  // Schema Snapshot
  // ===========================================================================

  describe("sqlite_schema_snapshot", () => {
    it("should capture full schema snapshot", async () => {
      const result = (await tools.get("sqlite_schema_snapshot")?.({})) as {
        success: boolean;
        snapshot: {
          tables: { name: string; columnCount: number }[];
        };
        stats: {
          tables: number;
          views: number;
          indexes: number;
          triggers: number;
        };
        generatedAt: string;
      };

      expect(result.success).toBe(true);
      expect(result.snapshot).toBeDefined();
      expect(result.snapshot.tables.length).toBeGreaterThanOrEqual(3);
      expect(result.stats).toBeDefined();
      expect(result.stats.tables).toBeGreaterThanOrEqual(3);
      expect(result.generatedAt).toBeDefined();
    });

    it("should filter sections", async () => {
      const result = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables"],
      })) as {
        success: boolean;
        snapshot: {
          tables: unknown[];
          views?: unknown[];
          indexes?: unknown[];
          triggers?: unknown[];
        };
      };

      expect(result.success).toBe(true);
      expect(result.snapshot).toBeDefined();
      expect(result.snapshot.tables).toBeDefined();
    });

    it("should support compact mode", async () => {
      const full = (await tools.get("sqlite_schema_snapshot")?.({
        compact: false,
      })) as {
        snapshot: {
          tables: { columns?: unknown[] }[];
        };
      };
      const compact = (await tools.get("sqlite_schema_snapshot")?.({
        compact: true,
      })) as {
        snapshot: {
          tables: { columns?: unknown[] }[];
        };
      };

      // Full includes column details, compact omits them
      const fullFirstTable = full.snapshot.tables[0];
      const compactFirstTable = compact.snapshot.tables[0];
      expect(fullFirstTable?.columns).toBeDefined();
      expect(compactFirstTable?.columns).toBeUndefined();
    });

    it("should return validation error for invalid section name", async () => {
      const result = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["invalid_section"],
      })) as {
        success: boolean;
        error?: string;
        code?: string;
      };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VALIDATION_ERROR");
    });

    it("should accurately detect unique vs partial indexes with 'CREATE UNIQUE INDEX' in WHERE clause and support section alias", async () => {
      await adapter.executeWriteQuery(
        `CREATE INDEX idx_partial_nonunique ON employees(name) WHERE name != 'CREATE UNIQUE INDEX'`,
      );
      await adapter.executeWriteQuery(
        `CREATE UNIQUE INDEX idx_real_unique ON departments(name)`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIEW _mcp_internal_view AS SELECT 1`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIEW _MCP_UPPER_VIEW AS SELECT 1`,
      );
      await adapter.executeWriteQuery(
        `CREATE TRIGGER ggi_departments_geom BEFORE INSERT ON departments BEGIN SELECT 1; END`,
      );
      await adapter.executeWriteQuery(
        `CREATE TRIGGER trg_user_departments AFTER INSERT ON departments BEGIN SELECT 1; END`,
      );

      const result = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["indexes", "views", "triggers"],
      })) as {
        success: boolean;
        snapshot: {
          indexes: { name: string; unique: boolean }[];
          views: { name: string }[];
          triggers: { name: string }[];
        };
      };

      expect(result.success).toBe(true);
      const nonUnique = result.snapshot.indexes.find(
        (i) => i.name === "idx_partial_nonunique",
      );
      const realUnique = result.snapshot.indexes.find(
        (i) => i.name === "idx_real_unique",
      );
      expect(nonUnique?.unique).toBe(false);
      expect(realUnique?.unique).toBe(true);
      expect(
        result.snapshot.views.some(
          (v) => v.name === "_mcp_internal_view" || v.name === "_MCP_UPPER_VIEW",
        ),
      ).toBe(false);
      expect(
        result.snapshot.triggers.some((t) => t.name === "ggi_departments_geom"),
      ).toBe(false);
      expect(
        result.snapshot.triggers.some((t) => t.name === "trg_user_departments"),
      ).toBe(true);

      const cmAliasSnap = (await codeModeTools.get("sqlite_schema_snapshot")?.({
        section: "INDEXES, VIEWS, TRIGGERS",
      })) as {
        success: boolean;
        snapshot: {
          indexes: { name: string; unique: boolean }[];
          views: { name: string }[];
          triggers: { name: string }[];
        };
      };
      expect(cmAliasSnap.success).toBe(true);
      expect(
        cmAliasSnap.snapshot.indexes.find(
          (i) => i.name === "idx_partial_nonunique",
        )?.unique,
      ).toBe(false);
      expect(
        cmAliasSnap.snapshot.indexes.find((i) => i.name === "idx_real_unique")
          ?.unique,
      ).toBe(true);

      const withSystem = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["triggers"],
        excludeSystemTables: false,
      })) as {
        success: boolean;
        snapshot: {
          triggers: { name: string }[];
        };
      };
      expect(withSystem.success).toBe(true);
      expect(
        withSystem.snapshot.triggers.some(
          (t) => t.name === "ggi_departments_geom",
        ),
      ).toBe(true);

      const cmWithSystem = (await codeModeTools.get("sqlite_schema_snapshot")?.(
        {
          section: "triggers",
          excludeSystem: false,
        },
      )) as {
        success: boolean;
        snapshot: {
          triggers: { name: string }[];
        };
      };
      expect(cmWithSystem.success).toBe(true);
      expect(
        cmWithSystem.snapshot.triggers.some(
          (t) => t.name === "ggi_departments_geom",
        ),
      ).toBe(true);
    });

    it("should include VIRTUAL and STORED generated columns and support comma-separated section arrays in Code Mode", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE gen_table (
          id INTEGER PRIMARY KEY,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          full_name TEXT GENERATED ALWAYS AS (first_name || ' ' || last_name) VIRTUAL,
          upper_first TEXT GENERATED ALWAYS AS (UPPER(first_name)) STORED
        )`,
      );

      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE gen_table (shadow_col INTEGER)`,
      );

      const directSnap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables", "views"],
        excludeSystemTables: true,
      })) as {
        success: boolean;
        snapshot: {
          tables: {
            name: string;
            columnCount: number;
            columns?: { name: string; type: string }[];
          }[];
          views: unknown[];
          indexes?: unknown[];
        };
      };

      expect(directSnap.success).toBe(true);
      expect(directSnap.snapshot.views).toBeDefined();
      expect(directSnap.snapshot.indexes).toBeUndefined();

      const genTbl = directSnap.snapshot.tables.find(
        (t) => t.name === "gen_table",
      );
      expect(genTbl).toBeDefined();
      expect(genTbl?.columnCount).toBe(5);
      expect(genTbl?.columns?.map((c) => c.name)).toEqual([
        "id",
        "first_name",
        "last_name",
        "full_name",
        "upper_first",
      ]);

      const snap = (await codeModeTools.get("sqlite_schema_snapshot")?.({
        sections: ["tables, views"],
        exclude_system_tables: true,
      })) as {
        success: boolean;
        snapshot: {
          tables: {
            name: string;
            columnCount: number;
            columns?: { name: string; type: string }[];
          }[];
          views: unknown[];
          indexes?: unknown[];
        };
      };
      expect(snap.success).toBe(true);
      expect(snap.snapshot.views).toBeDefined();
      expect(snap.snapshot.indexes).toBeUndefined();

      const aliasedCascade = (await codeModeTools.get(
        "sqlite_cascade_simulator",
      )?.({
        source_table: "departments",
        op: '"DROP"',
        compact: 1n,
        estimated_rows: 0n,
        exclude_system_tables: '"true"',
        schema: "main",
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
        affectedTables: { estimatedRows?: number; path?: string[] }[];
      };
      expect(aliasedCascade.success).toBe(true);
      expect(aliasedCascade.sourceTable).toBe("departments");
      expect(aliasedCascade.operation).toBe("DROP");
      expect(aliasedCascade.affectedTables[0]?.estimatedRows).toBeUndefined();
      expect(aliasedCascade.affectedTables[0]?.path).toBeUndefined();

      const tupleCascade = (await codeModeTools.get(
        "sqlite_cascade_simulator",
      )?.({
        table: ["main", "departments"],
        operation: new Set(["DROP"]),
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
      };
      expect(tupleCascade.success).toBe(true);
      expect(tupleCascade.sourceTable).toBe("departments");
      expect(tupleCascade.operation).toBe("DROP");

      const setAndNullSnap = (await codeModeTools.get(
        "sqlite_schema_snapshot",
      )?.({
        sections: new Set(["tables", "views"]),
        compact: 1n,
        schema: "main",
      })) as {
        success: boolean;
        snapshot: {
          tables: { columns?: unknown[] }[];
          views: unknown[];
          indexes?: unknown[];
        };
      };
      expect(setAndNullSnap.success).toBe(true);
      expect(setAndNullSnap.snapshot.tables[0]?.columns).toBeUndefined();
      expect(setAndNullSnap.snapshot.views).toBeDefined();
      expect(setAndNullSnap.snapshot.indexes).toBeUndefined();

      const nullSectionsSnap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: null,
        compact: null,
        excludeSystemTables: null,
      })) as {
        success: boolean;
        snapshot: {
          tables: unknown[];
          views: unknown[];
          indexes: unknown[];
          triggers: unknown[];
        };
      };
      expect(nullSectionsSnap.success).toBe(true);
      expect(nullSectionsSnap.snapshot.tables).toBeDefined();
      expect(nullSectionsSnap.snapshot.views).toBeDefined();
      expect(nullSectionsSnap.snapshot.indexes).toBeDefined();
      expect(nullSectionsSnap.snapshot.triggers).toBeDefined();

      // User tables named amcp_* or sqlite3_* should NOT be excluded by unescaped _ LIKE wildcards
      await adapter.executeWriteQuery(
        `CREATE TABLE amcp_orders (id INTEGER PRIMARY KEY, note TEXT)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE sqlite3_logs (id INTEGER PRIMARY KEY, order_id INTEGER REFERENCES amcp_orders(id) ON DELETE CASCADE)`,
      );

      const directWildcardSnap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables"],
        excludeSystemTables: true,
      })) as {
        success: boolean;
        snapshot: {
          tables: { name: string }[];
          views?: unknown[];
        };
      };
      expect(directWildcardSnap.success).toBe(true);
      expect(directWildcardSnap.snapshot.views).toBeUndefined();
      expect(
        directWildcardSnap.snapshot.tables.some(
          (t) => t.name === "amcp_orders",
        ),
      ).toBe(true);
      expect(
        directWildcardSnap.snapshot.tables.some(
          (t) => t.name === "sqlite3_logs",
        ),
      ).toBe(true);

      const wildcardSnap = (await codeModeTools.get("sqlite_schema_snapshot")?.(
        {
          section: "table",
          excludeSystemTables: true,
        },
      )) as {
        success: boolean;
        snapshot: {
          tables: { name: string }[];
          views?: unknown[];
        };
      };
      expect(wildcardSnap.success).toBe(true);
      expect(wildcardSnap.snapshot.views).toBeUndefined();
      expect(
        wildcardSnap.snapshot.tables.some((t) => t.name === "amcp_orders"),
      ).toBe(true);
      expect(
        wildcardSnap.snapshot.tables.some((t) => t.name === "sqlite3_logs"),
      ).toBe(true);

      const directWildcardCascade = (await tools.get(
        "sqlite_cascade_simulator",
      )?.({
        table: "amcp_orders",
        operation: "DELETE",
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
        affectedTables: { table: string; action: string }[];
      };
      expect(directWildcardCascade.success).toBe(true);
      expect(directWildcardCascade.sourceTable).toBe("amcp_orders");
      expect(directWildcardCascade.operation).toBe("DELETE");
      expect(
        directWildcardCascade.affectedTables.some(
          (t) => t.table === "sqlite3_logs",
        ),
      ).toBe(true);

      const wildcardCascade = (await codeModeTools.get(
        "sqlite_cascade_simulator",
      )?.({
        table: "main",
        schema: "amcp_orders",
        operation: "DELETE FROM",
      })) as {
        success: boolean;
        sourceTable: string;
        operation: string;
        affectedTables: { table: string; action: string }[];
      };
      expect(wildcardCascade.success).toBe(true);
      expect(wildcardCascade.sourceTable).toBe("amcp_orders");
      expect(wildcardCascade.operation).toBe("DELETE");
      expect(
        wildcardCascade.affectedTables.some((t) => t.table === "sqlite3_logs"),
      ).toBe(true);
    });

    it("should expose MCP JSON Schema properties and handle undefined params", async () => {
      expect(SchemaSnapshotSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(SchemaSnapshotSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          "sections" in jsonSchema.properties &&
          "compact" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_schema_snapshot")?.(
        undefined,
      )) as {
        success: boolean;
        snapshot?: {
          tables?: { name: string; columns?: unknown[] }[];
        };
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.snapshot?.tables?.[0]?.columns).toBeDefined();
    });

    it("should strip comments before extracting virtual table modules and exclude _MCP_* tables even with case_sensitive_like ON", async () => {
      await adapter.executeWriteQuery(
        `/* comment USING bogus */ CREATE VIRTUAL TABLE comment_fts USING fts5(body)`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE _MCP_CASE_INTERNAL (id INTEGER PRIMARY KEY)`,
      );
      await adapter.executeWriteQuery(`PRAGMA case_sensitive_like = ON`);

      const snap = (await tools.get("sqlite_schema_snapshot")?.({
        sections: ["tables"],
      })) as {
        success: boolean;
        snapshot: { tables: { name: string }[] };
      };
      expect(snap.success).toBe(true);
      const tableNames = snap.snapshot.tables.map((t) => t.name);
      expect(tableNames).toContain("comment_fts");
      expect(tableNames).not.toContain("comment_fts_data");
      expect(tableNames).not.toContain("comment_fts_content");
      expect(tableNames).not.toContain("_MCP_CASE_INTERNAL");
    });
  });

  // ===========================================================================
  // Constraint Analysis
  // ===========================================================================

  describe("sqlite_constraint_analysis", () => {
    it("should analyze all constraints", async () => {
      const result = (await tools.get("sqlite_constraint_analysis")?.({})) as {
        success: boolean;
        findings: { type: string; severity: string; table: string }[];
        summary: {
          totalFindings: number;
          byType: Record<string, number>;
          bySeverity: Record<string, number>;
        };
      };

      expect(result.success).toBe(true);
      expect(result.findings).toBeInstanceOf(Array);
      expect(result.summary).toBeDefined();
      expect(result.summary.totalFindings).toBeGreaterThanOrEqual(0);
    });

    it("should analyze specific table", async () => {
      const result = (await tools.get("sqlite_constraint_analysis")?.({
        table: "employees",
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };

      expect(result.success).toBe(true);
      // All findings should relate to the specified table
      for (const finding of result.findings) {
        expect(finding.table).toBe("employees");
      }
    });

    it("should filter by check type", async () => {
      const result = (await tools.get("sqlite_constraint_analysis")?.({
        checks: ["unindexed_fk"],
      })) as {
        success: boolean;
        findings: { type: string }[];
      };

      expect(result.success).toBe(true);
      // All findings should be of the specified type
      for (const finding of result.findings) {
        expect(finding.type).toBe("unindexed_fk");
      }
    });

    it("should resolve case-insensitive, quoted, and dotted table names, and reject views or excluded tables", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE "org.child" (id INTEGER PRIMARY KEY, "parent.ref_id" INTEGER REFERENCES departments(id))`,
      );
      await adapter.executeWriteQuery(
        `CREATE VIEW v_depts AS SELECT * FROM departments`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_id INTEGER)`,
      );

      const directCaseRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "EMPLOYEES",
        checks: ["unindexed_fk", "missing_not_null"],
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };
      expect(directCaseRes.success).toBe(true);
      expect(directCaseRes.findings.every((f) => f.table === "employees")).toBe(
        true,
      );

      const caseRes = (await codeModeTools.get("sqlite_constraint_analysis")?.({
        tableName: "EMPLOYEES",
        check: "UNINDEXED_FK, missing_not_null,",
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };
      expect(caseRes.success).toBe(true);
      expect(caseRes.findings.every((f) => f.table === "employees")).toBe(true);

      const dotRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "org.child",
      })) as {
        success: boolean;
        findings: { type: string; suggestion?: string }[];
      };
      expect(dotRes.success).toBe(true);
      const unindexedFk = dotRes.findings.find((f) => f.type === "unindexed_fk");
      expect(unindexedFk?.suggestion).toBe(
        `CREATE INDEX "idx_org.child_parent.ref_id" ON "org.child"("parent.ref_id")`,
      );

      const viewRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "v_depts",
      })) as { success: boolean; code?: string };
      expect(viewRes.success).toBe(false);
      expect(viewRes.code).toBe("VALIDATION_ERROR");

      const sysExcluded = (await tools.get("sqlite_constraint_analysis")?.({
        table: "spatial_ref_sys",
      })) as { success: boolean; code?: string };
      expect(sysExcluded.success).toBe(false);
      expect(sysExcluded.code).toBe("VALIDATION_ERROR");

      const sysIncluded = (await tools.get("sqlite_constraint_analysis")?.({
        table: "spatial_ref_sys",
        excludeSystemTables: false,
      })) as { success: boolean; findings: { table: string }[] };
      expect(sysIncluded.success).toBe(true);
    });

    it("should handle composite foreign keys and skip generated columns", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE comp_parent (a INT, b INT, PRIMARY KEY (a, b))`,
      );
      await adapter.executeWriteQuery(
        `CREATE TABLE comp_child (
          id INTEGER PRIMARY KEY,
          a_id INT NOT NULL,
          b_id INT NOT NULL,
          gen_id INT GENERATED ALWAYS AS (a_id) VIRTUAL,
          FOREIGN KEY (a_id, b_id) REFERENCES comp_parent(a, b)
        )`,
      );

      // Index only on leading column (a_id) does NOT cover composite FK (a_id, b_id)
      await adapter.executeWriteQuery(
        `CREATE INDEX idx_comp_child_a_only ON comp_child(a_id)`,
      );

      const partialIdxRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "comp_child",
      })) as {
        success: boolean;
        findings: { type: string; description: string; suggestion?: string }[];
      };
      expect(partialIdxRes.success).toBe(true);
      // Should flag composite FK as unindexed, and NOT flag generated column gen_id
      expect(partialIdxRes.findings.map((f) => f.type)).toEqual(["unindexed_fk"]);
      expect(partialIdxRes.findings[0]?.suggestion).toBe(
        `CREATE INDEX "idx_comp_child_a_id_b_id" ON "comp_child"("a_id", "b_id")`,
      );

      // Composite index on (b_id, a_id) covers composite FK (a_id, b_id)
      await adapter.executeWriteQuery(
        `CREATE INDEX idx_comp_child_ba ON comp_child(b_id, a_id)`,
      );
      const coveredRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "comp_child",
      })) as {
        success: boolean;
        findings: unknown[];
      };
      expect(coveredRes.success).toBe(true);
      expect(coveredRes.findings).toHaveLength(0);

      // User tables with _mcp_ in the middle should not be excluded as internal _mcp_* tables
      await adapter.executeWriteQuery(
        `CREATE TABLE app_mcp_clients (id INTEGER PRIMARY KEY, __id INTEGER)`,
      );
      const directMcpMidRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "app_mcp_clients",
        excludeSystemTables: true,
      })) as {
        success: boolean;
        findings: { type: string; suggestion?: string }[];
      };
      expect(directMcpMidRes.success).toBe(true);
      expect(
        directMcpMidRes.findings.find((f) => f.type === "missing_fk")?.suggestion,
      ).toContain(`REFERENCES "parent_table"(id)`);

      const mcpMidRes = (await codeModeTools.get("sqlite_constraint_analysis")?.({
        target: "app_mcp_clients",
        excludeSystem: true,
      })) as {
        success: boolean;
        findings: { type: string; suggestion?: string }[];
      };
      expect(mcpMidRes.success).toBe(true);
      const missingFk = mcpMidRes.findings.find((f) => f.type === "missing_fk");
      expect(missingFk?.suggestion).toContain(`REFERENCES "parent_table"(id)`);
    });

    it("should ignore TEMP table shadowing, ignore partial indexes for FK coverage, and fallback when table arg is a check name", async () => {
      // Create a partial index on employees(dept_id) — should NOT satisfy unindexed_fk
      await adapter.executeWriteQuery(
        `CREATE INDEX idx_emp_dept_partial ON employees(dept_id) WHERE dept_id IS NOT NULL`,
      );
      // Create a TEMP table shadowing 'employees' without FKs
      await adapter.executeWriteQuery(
        `CREATE TEMP TABLE employees (id INTEGER PRIMARY KEY)`,
      );

      const directEmpRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "employees",
        excludeSystemTables: true,
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };
      expect(directEmpRes.success).toBe(true);
      expect(
        directEmpRes.findings.some((f) => f.type === "unindexed_fk"),
      ).toBe(true);
      expect(
        directEmpRes.findings.some((f) => f.type === "missing_fk"),
      ).toBe(false);

      const empRes = (await codeModeTools.get("sqlite_constraint_analysis")?.({
        table_name: "employees",
        exclude_system_tables: true,
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };
      expect(empRes.success).toBe(true);
      expect(empRes.findings.some((f) => f.type === "unindexed_fk")).toBe(true);
      expect(empRes.findings.some((f) => f.type === "missing_fk")).toBe(false);

      // Direct MCP calls validate literal table names strictly (no check-name swapping)
      const directCheckNameRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "unindexed_fk",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directCheckNameRes.success).toBe(false);
      expect(directCheckNameRes.code).toBe("TABLE_NOT_FOUND");

      // Code Mode (isCodeMode === true) preserves swapped check name(s) fallback
      const checkFallbackRes = (await codeModeTools.get("sqlite_constraint_analysis")?.({
        table: "unindexed_fk",
      })) as {
        success: boolean;
        findings: { type: string }[];
      };
      expect(checkFallbackRes.success).toBe(true);
      expect(checkFallbackRes.findings.length).toBeGreaterThan(0);
      expect(
        checkFallbackRes.findings.every((f) => f.type === "unindexed_fk"),
      ).toBe(true);

      // Wildcard table fallback ("all" / "*") in Code Mode and user tables starting with "sqlite" + non-underscore
      await adapter.executeWriteQuery(
        `CREATE TABLE sqlite3_orders (
          id INTEGER PRIMARY KEY,
          dept_id INTEGER NOT NULL REFERENCES departments(id)
        )`,
      );
      const sqlite3FkRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "sqlite3_orders",
      })) as {
        success: boolean;
        findings: { type: string; table: string }[];
      };
      expect(sqlite3FkRes.success).toBe(true);
      expect(sqlite3FkRes.findings.map((f) => f.type)).toEqual(["unindexed_fk"]);

      const directWildcardRes = (await tools.get("sqlite_constraint_analysis")?.({
        table: "all",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(directWildcardRes.success).toBe(false);
      expect(directWildcardRes.code).toBe("TABLE_NOT_FOUND");

      const wildcardTableRes = (await codeModeTools.get("sqlite_constraint_analysis")?.({
        table: "all",
      })) as {
        success: boolean;
        findings: { type: string }[];
      };
      expect(wildcardTableRes.success).toBe(true);
      expect(wildcardTableRes.findings.length).toBeGreaterThan(0);
    });

    it("should expose MCP JSON Schema properties, handle undefined params, and skip missing_not_null on SET NULL FKs", async () => {
      expect(ConstraintAnalysisSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(ConstraintAnalysisSchema, {
        io: "input",
      });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined &&
          "table" in jsonSchema.properties &&
          "checks" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_constraint_analysis")?.(
        undefined,
      )) as {
        success: boolean;
        findings?: { type: string; table: string; description: string }[];
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.findings).toBeDefined();
      // projects.lead_id has ON DELETE SET NULL so adding NOT NULL would break FK cascades
      expect(
        undefRes.findings?.some(
          (f) => f.table === "projects" && f.type === "missing_not_null",
        ),
      ).toBe(false);
      // employees.dept_id has ON DELETE CASCADE so missing_not_null still applies
      expect(
        undefRes.findings?.some(
          (f) => f.table === "employees" && f.type === "missing_not_null",
        ),
      ).toBe(true);
    });
  });

  // ===========================================================================
  // Migration Risks
  // ===========================================================================

  describe("sqlite_migration_risks", () => {
    it("should assess DROP TABLE risks with FK dependents", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["DROP TABLE departments"],
      })) as {
        success: boolean;
        risks: {
          riskLevel: string;
          category: string;
          description: string;
          mitigation?: string;
        }[];
        summary: {
          totalStatements: number;
          totalRisks: number;
          highestRisk: string;
        };
      };

      expect(result.success).toBe(true);
      expect(result.risks.length).toBeGreaterThan(0);
      expect(result.summary.highestRisk).toBe("critical");
      // Should mention dependent tables
      const dropRisk = result.risks.find((r) => r.category === "destructive");
      expect(dropRisk).toBeDefined();
      expect(dropRisk?.description).toContain("departments");
    });

    it("should assess ALTER TABLE DROP COLUMN risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["ALTER TABLE employees DROP COLUMN name"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const alterRisk = result.risks.find(
        (r) => r.category === "alter_limitation",
      );
      expect(alterRisk).toBeDefined();
      expect(alterRisk?.riskLevel).toBe("high");
    });

    it("should assess ALTER TABLE RENAME COLUMN risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["ALTER TABLE employees RENAME COLUMN name TO full_name"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const alterRisk = result.risks.find(
        (r) => r.category === "alter_limitation",
      );
      expect(alterRisk).toBeDefined();
      expect(alterRisk?.riskLevel).toBe("medium");
    });

    it("should assess ADD COLUMN NOT NULL without DEFAULT risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["ALTER TABLE employees ADD COLUMN email TEXT NOT NULL"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const notNullRisk = result.risks.find(
        (r) => r.category === "alter_limitation" && r.riskLevel === "high",
      );
      expect(notNullRisk).toBeDefined();
    });

    it("should assess ADD COLUMN PRIMARY KEY as critical", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["ALTER TABLE employees ADD COLUMN uuid TEXT PRIMARY KEY"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
        summary: { highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.highestRisk).toBe("critical");
    });

    it("should assess ADD COLUMN UNIQUE risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["ALTER TABLE employees ADD COLUMN badge TEXT UNIQUE"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const uniqueRisk = result.risks.find(
        (r) => r.riskLevel === "high" && r.category === "alter_limitation",
      );
      expect(uniqueRisk).toBeDefined();
    });

    it("should assess DROP INDEX risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["DROP INDEX idx_something"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const indexRisk = result.risks.find(
        (r) => r.category === "index_removal",
      );
      expect(indexRisk).toBeDefined();
      expect(indexRisk?.riskLevel).toBe("medium");
    });

    it("should assess DELETE without WHERE as critical", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["DELETE FROM employees"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
        summary: { highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.highestRisk).toBe("critical");
      const deleteRisk = result.risks.find((r) => r.category === "data_loss");
      expect(deleteRisk).toBeDefined();
    });

    it("should assess VACUUM risk", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["VACUUM"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const vacuumRisk = result.risks.find((r) => r.category === "performance");
      expect(vacuumRisk).toBeDefined();
      expect(vacuumRisk?.riskLevel).toBe("medium");
    });

    it("should assess FTS5 virtual table creation", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          "CREATE VIRTUAL TABLE articles_fts USING fts5(title, body)",
        ],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      const ftsRisk = result.risks.find((r) => r.category === "fts5");
      expect(ftsRisk).toBeDefined();
      expect(ftsRisk?.riskLevel).toBe("low");
    });

    it("should assess transaction wrappers", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["BEGIN", "COMMIT", "ROLLBACK"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
        summary: { totalStatements: number };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(3);
      const txnRisks = result.risks.filter((r) => r.category === "transaction");
      expect(txnRisks.length).toBe(3);
      expect(txnRisks.every((r) => r.riskLevel === "low")).toBe(true);
    });

    it("should assess DROP TABLE IF EXISTS for non-existent table", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["DROP TABLE IF EXISTS nonexistent_xyz"],
      })) as {
        success: boolean;
        risks: { riskLevel: string; category: string }[];
      };

      expect(result.success).toBe(true);
      // Should flag as low risk because it doesn't exist
      const dropRisk = result.risks.find((r) => r.category === "destructive");
      expect(dropRisk).toBeDefined();
      expect(dropRisk?.riskLevel).toBe("low");
    });

    it("should handle creating a simple table with multiple statements", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          "CREATE TABLE logs (id INTEGER PRIMARY KEY, msg TEXT)",
          "DROP TABLE departments",
          "ALTER TABLE employees ADD COLUMN email TEXT",
        ],
      })) as {
        success: boolean;
        risks: { statementIndex: number }[];
        summary: { totalStatements: number };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(3);
      expect(result.risks.length).toBeGreaterThanOrEqual(1);
    });

    it("should assess DROP TABLE on pre-existing table as critical even if preceded by CREATE TABLE", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          "CREATE TABLE departments (id INT)",
          "DROP TABLE departments",
        ],
      })) as {
        success: boolean;
        risks: { statementIndex: number; riskLevel: string; category: string }[];
        summary: { highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.highestRisk).toBe("critical");
      const dropRisk = result.risks.find(
        (r) => r.statementIndex === 1 && r.category === "destructive",
      );
      expect(dropRisk).toBeDefined();
      expect(dropRisk?.riskLevel).toBe("critical");
    });

    it("should detect risks with block comments between tokens, quoted identifiers, CTEs, and subquery WHERE clauses", async () => {
      const statements = [
        'DROP/*c*/TABLE "departments"',
        'ALTER/*c*/TABLE "employees" ALTER "name" TYPE TEXT',
        "WITH cte AS (SELECT 1) DELETE FROM employees",
        "UPDATE employees SET name = (SELECT name FROM departments WHERE id = 1)",
        "PRAGMA /*c*/ writable_schema = 1",
        "DELETE FROM /*c*/ main.sqlite_master WHERE type = 'table'",
      ];
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements,
      })) as {
        success: boolean;
        risks: { statementIndex: number; riskLevel: string; category: string }[];
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(6);
      expect(result.summary.totalRisks).toBe(6);
      expect(result.summary.highestRisk).toBe("critical");
      expect(result.risks.every((r) => r.riskLevel === "critical")).toBe(true);

      const cmResult = (await codeModeTools.get("sqlite_migration_risks")?.({
        ddl: statements,
      })) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(cmResult.success).toBe(true);
      expect(cmResult.summary.totalStatements).toBe(6);
      expect(cmResult.summary.totalRisks).toBe(6);
      expect(cmResult.summary.highestRisk).toBe("critical");
    });

    it("should not split CREATE TRIGGER containing an 'end' column identifier and should preserve -- inside quoted table names", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        sql: `CREATE TRIGGER trg_end AFTER INSERT ON employees BEGIN UPDATE departments SET "end" = 1 WHERE id = NEW.id; END; DROP TABLE "my--table";`,
      })) as {
        success: boolean;
        risks: { description: string; riskLevel: string; category: string }[];
        summary: { totalStatements: number; totalRisks: number };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(2);
      expect(result.summary.totalRisks).toBe(1);
      expect(result.risks[0]?.description).toContain("my--table");
    });

    it("should reject whitespace-only strings in statements array", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: ["   "],
      })) as { success: boolean; error?: string };

      expect(result.success).toBe(false);
      expect(result.error).toContain("statements");
    });

    it("should flag keyword prefixes without word boundaries and unsupported non-TABLE ALTER commands", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          "DROPPED TABLE departments",
          "ALTERED TABLE employees ADD COLUMN x INT",
          "ALTER VIEW v_emp RENAME TO v_emp2",
        ],
      })) as {
        success: boolean;
        risks: { statementIndex: number; riskLevel: string; category: string }[];
        summary: { totalRisks: number; highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalRisks).toBe(3);
      expect(result.summary.highestRisk).toBe("critical");
      expect(result.risks[0]?.category).toBe("syntax");
      expect(result.risks[1]?.category).toBe("syntax");
      expect(result.risks[2]?.category).toBe("alter_limitation");
      expect(result.risks[2]?.riskLevel).toBe("critical");
    });

    it("should handle TEMP table creations, TEMP FK shadowing, self-referencing FKs, adjacent quotes, and failed RENAME TO state", async () => {
      // Create a self-referencing table and a TEMP table shadowing employees (without FK)
      await adapter.executeWriteQuery(
        "CREATE TABLE self_ref_tbl (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES self_ref_tbl(id))",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE employees (id INTEGER PRIMARY KEY)",
      );

      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          // 0: CREATE TEMP TABLE with same name as existing main table should NOT flag already exists
          "CREATE TEMP TABLE departments (id INT)",
          // 1: Dropping temp.departments created in same batch is low risk and does not remove main.departments
          "DROP TABLE temp.departments",
          // 2: Dropping main.departments (with adjacent quotes and spaces around dot) still detects employees FK despite temp.employees existing
          'DROP TABLE main . "departments"',
          // 3: Dropping self_ref_tbl should not list self_ref_tbl as an external FK dependent
          'DROP TABLE"self_ref_tbl"',
          // 4: Failed RENAME TO existing table (projects) should not remove employees from existingTables
          'ALTER TABLE"employees"RENAME TO"projects"',
          // 5: Subsequent DROP TABLE employees still recognizes employees as an existing table (critical risk)
          "DROP TABLE employees",
        ],
      })) as {
        success: boolean;
        risks: {
          statementIndex: number;
          riskLevel: string;
          category: string;
          description: string;
        }[];
      };

      expect(result.success).toBe(true);
      // 0 had 0 risks
      expect(result.risks.some((r) => r.statementIndex === 0)).toBe(false);
      // 1 was low risk batch drop
      const r1 = result.risks.find((r) => r.statementIndex === 1);
      expect(r1?.riskLevel).toBe("low");
      // 2 was critical and mentions employees FK dependent
      const r2 = result.risks.find((r) => r.statementIndex === 2);
      expect(r2?.riskLevel).toBe("critical");
      expect(r2?.description).toContain("employees");
      // 3 was critical but does NOT mention self_ref_tbl as FK dependent
      const r3 = result.risks.find((r) => r.statementIndex === 3);
      expect(r3?.riskLevel).toBe("critical");
      expect(r3?.description).not.toContain("Tables with FK references");
      // 4 was high syntax risk (projects already exists)
      const r4 = result.risks.find((r) => r.statementIndex === 4);
      expect(r4?.riskLevel).toBe("high");
      // 5 is still critical because statement 4's rename failed
      const r5 = result.risks.find((r) => r.statementIndex === 5);
      expect(r5?.riskLevel).toBe("critical");
    });

    it("should distinguish DROP TABLE main.tbl from TEMP batch tables, track TEMP RENAME TO, track CREATE VIRTUAL TABLE, flag NOT NULL DEFAULT NULL, and parse $ identifiers", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          // 0: Create TEMP table with same name as existing main table 'departments'
          "CREATE TEMP TABLE departments (id INT)",
          // 1: Explicitly dropping main.departments while temp.departments exists in batch must still be critical
          "DROP TABLE main.departments",
          // 2: Rename temp.departments to temp_depts_renamed and drop it (both low/0 risk)
          "ALTER TABLE temp.departments RENAME TO temp_depts_renamed",
          // 3: Dropping renamed temp table created in same batch is low risk
          "DROP TABLE temp_depts_renamed",
          // 4: CREATE VIRTUAL TABLE tracked in batch so dropping it in statement 5 is low risk
          "CREATE VIRTUAL TABLE batch_fts USING fts5(title)",
          // 5: Dropping virtual table created in same batch is low risk
          "DROP TABLE batch_fts",
          // 6: ADD COLUMN NOT NULL DEFAULT NULL is a high risk alter_limitation
          "ALTER TABLE employees ADD COLUMN bad_col TEXT NOT NULL DEFAULT NULL",
          // 7 & 8: Unquoted table names with $ should not be truncated at $
          "CREATE TABLE tbl$1 (id INT)",
          "CREATE TABLE tbl$2 (id INT)",
        ],
      })) as {
        success: boolean;
        risks: {
          statementIndex: number;
          riskLevel: string;
          category: string;
          description: string;
        }[];
      };

      expect(result.success).toBe(true);
      const r1 = result.risks.find((r) => r.statementIndex === 1);
      expect(r1?.riskLevel).toBe("critical");
      expect(r1?.description).toContain("employees");

      const r3 = result.risks.find((r) => r.statementIndex === 3);
      expect(r3?.riskLevel).toBe("low");
      expect(r3?.category).toBe("destructive");

      const r5 = result.risks.find((r) => r.statementIndex === 5);
      expect(r5?.riskLevel).toBe("low");
      expect(r5?.category).toBe("destructive");

      const r6 = result.risks.find((r) => r.statementIndex === 6);
      expect(r6?.riskLevel).toBe("high");
      expect(r6?.category).toBe("alter_limitation");

      // Statement 8 ('tbl$2') must not collide with statement 7 ('tbl$1')
      expect(result.risks.some((r) => r.statementIndex === 8)).toBe(false);
    });

    it("should detect DROP CONSTRAINT/PRIMARY KEY/FOREIGN KEY, ADD FOREIGN KEY/CHECK, STORED generated columns, non-constant DEFAULT, multi-space FTS5, transaction variants, adjacent quotes on sqlite_master/writable_schema, and null/JSON-array inputs", async () => {
      const migrationBatch = [
        "ALTER TABLE employees DROP CONSTRAINT chk_age",
        "ALTER TABLE employees DROP PRIMARY KEY",
        "ALTER TABLE employees DROP FOREIGN KEY fk_dept",
        "ALTER TABLE employees ADD FOREIGN KEY (department_id) REFERENCES departments(id)",
        "ALTER TABLE employees ADD CHECK (salary > 0)",
        "ALTER TABLE employees ADD COLUMN gen_col TEXT GENERATED ALWAYS AS (name) STORED",
        "ALTER TABLE employees ADD COLUMN created_at TEXT DEFAULT CURRENT_TIMESTAMP",
        "CREATE  VIRTUAL  TABLE docs_fts USING fts5(content)",
        "COMMIT TRANSACTION",
        "ROLLBACK TRANSACTION",
        "END TRANSACTION",
        'DELETE FROM"sqlite_master"',
        'UPDATE"sqlite_master"SET sql = NULL WHERE 1=1',
        "PRAGMA writable_schema = YES",
        'PRAGMA"writable_schema"=1',
      ];
      const directResult = (await tools.get("sqlite_migration_risks")?.({
        statements: migrationBatch,
        statement: null,
        sql: null,
      })) as {
        success: boolean;
        summary: { totalStatements: number };
      };
      expect(directResult.success).toBe(true);
      expect(directResult.summary.totalStatements).toBe(15);

      const result = (await codeModeTools.get("sqlite_migration_risks")?.({
        statements: JSON.stringify(migrationBatch),
        statement: null,
        sql: null,
      })) as {
        success: boolean;
        risks: {
          statementIndex: number;
          riskLevel: string;
          category: string;
          description: string;
        }[];
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(15);
      // 0, 1, 2: DROP CONSTRAINT / PRIMARY KEY / FOREIGN KEY -> critical (not high DROP COLUMN)
      for (const idx of [0, 1, 2, 3, 4, 5]) {
        const risk = result.risks.find((r) => r.statementIndex === idx);
        expect(risk?.riskLevel).toBe("critical");
        expect(risk?.category).toBe("alter_limitation");
      }
      // 6: DEFAULT CURRENT_TIMESTAMP -> high
      const r6 = result.risks.find((r) => r.statementIndex === 6);
      expect(r6?.riskLevel).toBe("high");
      expect(r6?.category).toBe("alter_limitation");
      // 7: multi-space FTS5 -> low
      const r7 = result.risks.find((r) => r.statementIndex === 7);
      expect(r7?.riskLevel).toBe("low");
      expect(r7?.category).toBe("fts5");
      // 8, 9, 10: COMMIT/ROLLBACK/END TRANSACTION -> low
      for (const idx of [8, 9, 10]) {
        const risk = result.risks.find((r) => r.statementIndex === idx);
        expect(risk?.riskLevel).toBe("low");
        expect(risk?.category).toBe("transaction");
      }
      // 11, 12, 13, 14: corruption -> critical
      for (const idx of [11, 12, 13, 14]) {
        const risk = result.risks.find(
          (r) => r.statementIndex === idx && r.category === "corruption",
        );
        expect(risk?.riskLevel).toBe("critical");
      }

      // Direct MCP rejects whitespace statement even when sql is provided
      const directWhitespaceErr = (await tools.get("sqlite_migration_risks")?.({
        statements: null,
        statement: "   ",
        sql: "DROP TABLE departments",
      })) as { success: boolean; code?: string };
      expect(directWhitespaceErr.success).toBe(false);
      expect(directWhitespaceErr.code).toBe("VALIDATION_ERROR");

      // Direct MCP accepts null optional aliases and falls back to sql
      const directFallbackRes = (await tools.get("sqlite_migration_risks")?.({
        statements: null,
        statement: null,
        sql: "DROP TABLE departments",
      })) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(directFallbackRes.success).toBe(true);
      expect(directFallbackRes.summary.totalStatements).toBe(1);
      expect(directFallbackRes.summary.highestRisk).toBe("critical");

      // In Code Mode, verify fallback to sql when statement is whitespace/empty and statements is null
      const fallbackRes = (await codeModeTools.get("sqlite_migration_risks")?.({
        statements: null,
        statement: "   ",
        sql: "DROP TABLE departments",
      })) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.summary.totalStatements).toBe(1);
      expect(fallbackRes.summary.totalRisks).toBe(1);
      expect(fallbackRes.summary.highestRisk).toBe("critical");

      // In Code Mode, verify JSON-array strings and arrays on sql/query/statement aliases
      const sqlJsonArrRes = (await codeModeTools.get("sqlite_migration_risks")?.({
        sql: JSON.stringify(["VACUUM", "BEGIN"]),
      })) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(sqlJsonArrRes.success).toBe(true);
      expect(sqlJsonArrRes.summary.totalStatements).toBe(2);
      expect(sqlJsonArrRes.summary.totalRisks).toBe(2);
      expect(sqlJsonArrRes.summary.highestRisk).toBe("medium");

      const queryArrRes = (await codeModeTools.get("sqlite_migration_risks")?.({
        query: ["VACUUM", "BEGIN"],
      })) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(queryArrRes.success).toBe(true);
      expect(queryArrRes.summary.totalStatements).toBe(2);
      expect(queryArrRes.summary.totalRisks).toBe(2);
    });

    it("should avoid false positives on table/column names like modify/change/drop and parenthesized CHECK (col IS NOT NULL), while catching expression DEFAULTs, invalid CTEs, dotted tables, AmcpB FK dependencies, and surrogate-safe truncation", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE AmcpBparent (id INTEGER PRIMARY KEY)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE AmcpBchild (id INTEGER PRIMARY KEY, p_id INTEGER REFERENCES AmcpBparent(id))",
      );
      await adapter.executeWriteQuery(
        'CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, val TEXT)',
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE modify (id INTEGER PRIMARY KEY, val TEXT)",
      );

      const emojiStmt = `CREATE TABLE ${"a".repeat(86)}😀 (id INT)`;
      const edgeBatch = [
        // 0: Table named 'modify' with ADD COLUMN should NOT trigger MODIFY/CHANGE column risk
        "ALTER TABLE modify ADD COLUMN msg TEXT",
        // 1: Column named 'change' with ADD COLUMN should NOT trigger MODIFY/CHANGE column risk
        "ALTER TABLE employees ADD COLUMN change TEXT",
        // 2: ADD COLUMN with CHECK (discount IS NOT NULL) should NOT trigger NOT NULL without DEFAULT risk
        "ALTER TABLE employees ADD COLUMN discount REAL CHECK (discount IS NOT NULL)",
        // 3: ADD COLUMN with parenthesized expression DEFAULT (datetime('now')) MUST trigger high alter_limitation risk
        "ALTER TABLE employees ADD COLUMN d1 TEXT DEFAULT (datetime('now'))",
        // 4: Incomplete CTE without main command MUST trigger high syntax risk
        "WITH cte AS (SELECT 1)",
        // 5: CTE followed by invalid command MUST trigger high syntax risk
        "WITH cte AS (SELECT 1) INVALID_CMD FROM employees",
        // 6: Unquoted DROP TABLE on existing literal dotted table "dot.table" MUST be critical (not low/nonexistent)
        "DROP TABLE dot.table",
        // 7: DROP TABLE on AmcpBparent MUST detect AmcpBchild FK dependency (not excluded by unescaped _mcp_ LIKE pattern)
        "DROP TABLE AmcpBparent",
        // 8: Statement with emoji straddling 100-char boundary must not produce lone high surrogate when truncated
        `${emojiStmt}; ${emojiStmt}`,
      ];
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: edgeBatch,
      })) as {
        success: boolean;
        risks: {
          statement: string;
          statementIndex: number;
          riskLevel: string;
          category: string;
          description: string;
        }[];
      };

      const cmEdgeResult = (await codeModeTools.get("sqlite_migration_risks")?.({
        statements: [],
        ddl: edgeBatch,
      })) as {
        success: boolean;
        risks: { statementIndex: number }[];
      };
      expect(cmEdgeResult.success).toBe(true);
      expect(cmEdgeResult.risks.length).toBe(result.risks.length);

      expect(result.success).toBe(true);
      // 0, 1, 2: Safe ADD COLUMN statements -> 0 risks
      expect(result.risks.some((r) => r.statementIndex === 0)).toBe(false);
      expect(result.risks.some((r) => r.statementIndex === 1)).toBe(false);
      expect(result.risks.some((r) => r.statementIndex === 2)).toBe(false);

      // 3: Expression DEFAULT -> high alter_limitation
      const r3 = result.risks.find((r) => r.statementIndex === 3);
      expect(r3?.riskLevel).toBe("high");
      expect(r3?.category).toBe("alter_limitation");

      // 4 & 5: Incomplete / invalid CTE -> high syntax
      const r4 = result.risks.find((r) => r.statementIndex === 4);
      expect(r4?.riskLevel).toBe("high");
      expect(r4?.category).toBe("syntax");
      const r5 = result.risks.find((r) => r.statementIndex === 5);
      expect(r5?.riskLevel).toBe("high");
      expect(r5?.category).toBe("syntax");

      // 6: Unquoted dot.table resolved to existing "dot.table" -> critical
      const r6 = result.risks.find((r) => r.statementIndex === 6);
      expect(r6?.riskLevel).toBe("critical");
      expect(r6?.description).toContain("dot.table");

      // 7: AmcpBparent drop detects AmcpBchild FK dependent
      const r7 = result.risks.find((r) => r.statementIndex === 7);
      expect(r7?.riskLevel).toBe("critical");
      expect(r7?.description).toContain("AmcpBchild");

      // 8: Truncated statement must not end with a lone high surrogate (0xD800-0xDBFF)
      const r8 = result.risks.find((r) => r.statementIndex === 8);
      expect(r8).toBeDefined();
      const lastCode = r8?.statement.charCodeAt((r8.statement.length ?? 1) - 1) ?? 0;
      expect(lastCode < 0xd800 || lastCode > 0xdbff).toBe(true);
    });

    it("should expose MCP JSON Schema properties, handle undefined params, and remain idempotent after SDK pre-parse", async () => {
      expect(MigrationRisksSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(MigrationRisksSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "statements" in jsonSchema.properties &&
          "statement" in jsonSchema.properties &&
          "sql" in jsonSchema.properties,
      ).toBe(true);
      if (jsonSchema.properties !== undefined) {
        for (const prop of Object.values(jsonSchema.properties)) {
          if (isRecord(prop)) {
            expect("default" in prop).toBe(false);
          }
        }
      }

      const undefRes = (await tools.get("sqlite_migration_risks")?.(
        undefined,
      )) as {
        success: boolean;
        code?: string;
      };
      expect(undefRes.success).toBe(false);
      expect(undefRes.code).toBe("VALIDATION_ERROR");

      const preParsedStatements = MigrationRisksSchema.parse({
        statements: ["DROP TABLE departments"],
      });
      const stmtsRes = (await tools.get("sqlite_migration_risks")?.(
        preParsedStatements,
      )) as {
        success: boolean;
        summary: { totalStatements: number; highestRisk: string };
      };
      expect(stmtsRes.success).toBe(true);
      expect(stmtsRes.summary.totalStatements).toBe(1);
      expect(stmtsRes.summary.highestRisk).toBe("critical");

      const preParsedSingle = MigrationRisksSchema.parse({
        statement: "ALTER TABLE employees DROP COLUMN name",
      });
      const singleRes = (await tools.get("sqlite_migration_risks")?.(
        preParsedSingle,
      )) as {
        success: boolean;
        summary: { totalStatements: number; highestRisk: string };
      };
      expect(singleRes.success).toBe(true);
      expect(singleRes.summary.totalStatements).toBe(1);
      expect(singleRes.summary.highestRisk).toBe("high");

      const preParsedSql = MigrationRisksSchema.parse({
        sql: "BEGIN; VACUUM; COMMIT;",
      });
      const sqlRes = (await tools.get("sqlite_migration_risks")?.(
        preParsedSql,
      )) as {
        success: boolean;
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };
      expect(sqlRes.success).toBe(true);
      expect(sqlRes.summary.totalStatements).toBe(3);
      expect(sqlRes.summary.totalRisks).toBe(3);
      expect(sqlRes.summary.highestRisk).toBe("medium");
    });

    it("detects ALTER TABLE risks with $ and non-ASCII column identifiers", async () => {
      const result = (await tools.get("sqlite_migration_risks")?.({
        statements: [
          "ALTER TABLE departments RENAME col$1 TO col$2",
          "ALTER TABLE departments RENAME café TO coffee",
          "ALTER TABLE departments DROP $col",
          "ALTER TABLE departments ALTER $col TYPE TEXT",
          "ALTER TABLE departments MODIFY café TEXT",
          "ALTER TABLE departments DROP CONSTRAINT fk_1",
        ],
      })) as {
        success: boolean;
        risks: { statement: string; riskLevel: string; category: string; description: string }[];
        summary: { totalStatements: number; totalRisks: number; highestRisk: string };
      };

      expect(result.success).toBe(true);
      expect(result.summary.totalStatements).toBe(6);
      expect(result.summary.highestRisk).toBe("critical");

      const renameDollar = result.risks.find((r) =>
        r.statement.includes("RENAME col$1 TO col$2"),
      );
      expect(renameDollar?.riskLevel).toBe("medium");
      expect(renameDollar?.category).toBe("alter_limitation");

      const renameUnicode = result.risks.find((r) =>
        r.statement.includes("RENAME café TO coffee"),
      );
      expect(renameUnicode?.riskLevel).toBe("medium");
      expect(renameUnicode?.category).toBe("alter_limitation");

      const dropDollar = result.risks.find((r) =>
        r.statement.includes("DROP $col"),
      );
      expect(dropDollar?.riskLevel).toBe("high");
      expect(dropDollar?.category).toBe("alter_limitation");

      const alterDollar = result.risks.find((r) =>
        r.statement.includes("ALTER $col TYPE TEXT"),
      );
      expect(alterDollar?.riskLevel).toBe("critical");
      expect(alterDollar?.category).toBe("alter_limitation");

      const modifyUnicode = result.risks.find((r) =>
        r.statement.includes("MODIFY café TEXT"),
      );
      expect(modifyUnicode?.riskLevel).toBe("critical");
      expect(modifyUnicode?.category).toBe("alter_limitation");

      const dropConstraint = result.risks.find((r) =>
        r.statement.includes("DROP CONSTRAINT fk_1"),
      );
      expect(dropConstraint?.riskLevel).toBe("critical");
      expect(dropConstraint?.category).toBe("alter_limitation");
    });
  });

  // ===========================================================================
  // Error Handling
  // ===========================================================================

  describe("error handling", () => {
    it("should return structured error for nonexistent cascade table", async () => {
      const result = (await tools.get("sqlite_cascade_simulator")?.({
        table: "nonexistent_table_xyz",
      })) as {
        success: boolean;
        error?: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });
  });

  // ===========================================================================
  // MCP InMemoryTransport Registration & Code Mode Parity
  // ===========================================================================

  describe("MCP InMemoryTransport registration and isCodeMode gating", () => {
    it("should validate literal inputs over MCP transport while keeping Code Mode parity for sqlite_constraint_analysis and sqlite_schema_diff", async () => {
      const mcpServer = new McpServer({
        name: "introspection-part3-test",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, parseToolFilter("introspection"));

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "introspection-part3-client",
        version: "1.0.0",
      });

      await Promise.all([
        mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        // Verify tools/list exposes full JSON Schema properties with additionalProperties: false
        const listRes = await client.listTools();
        const caMeta = listRes.tools.find(
          (t) => t.name === "sqlite_constraint_analysis",
        );
        const sdMeta = listRes.tools.find(
          (t) => t.name === "sqlite_schema_diff",
        );
        expect(caMeta?.inputSchema.type).toBe("object");
        expect(caMeta?.inputSchema.additionalProperties).toBe(false);
        expect(caMeta?.inputSchema.required).toBeUndefined();
        expect(Object.keys(caMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining(["table", "checks", "excludeSystemTables"]),
        );
        expect(sdMeta?.inputSchema.type).toBe("object");
        expect(sdMeta?.inputSchema.additionalProperties).toBe(false);
        expect(sdMeta?.inputSchema.required).toBeUndefined();
        expect(Object.keys(sdMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining([
            "baseline",
            "target",
            "sections",
            "excludeSystemTables",
          ]),
        );

        // Direct MCP rejects check name passed as literal table name
        const directSwappedCheck = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_constraint_analysis",
            arguments: { table: "missing_pk" },
          }),
        );
        expect(directSwappedCheck["success"]).toBe(false);
        expect(directSwappedCheck["code"]).toBe("TABLE_NOT_FOUND");

        // Direct MCP rejects empty/whitespace table via handler domain error (with recoverable: false)
        for (const blankTable of ["", "   "]) {
          const blankRes = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_constraint_analysis",
              arguments: { table: blankTable },
            }),
          );
          expect(blankRes["success"]).toBe(false);
          expect(blankRes["code"]).toBe("VALIDATION_ERROR");
          expect(blankRes["recoverable"]).toBe(false);
        }

        // Direct MCP rejects undocumented aliases, string/numeric booleans, string/CSV/synonym checks, and arrays
        for (const badCaArgs of [
          { tableName: "employees" },
          { table_name: "employees" },
          { tbl: "employees" },
          { target: "employees" },
          { schema: "main", table: "employees" },
          { check: "missing_pk" },
          { checks: "missing_pk" },
          { checks: ["missing-pk"] },
          { checks: ["missing_pk, unindexed_fk"] },
          { checks: ["all"] },
          { checks: ["*"] },
          { excludeSystem: false },
          { exclude_system_tables: true },
          { includeSystemTables: false },
          { excludeSystemTables: "false" },
          { excludeSystemTables: 0 },
          { table: ["employees"] },
          { unknownKey: true },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_constraint_analysis",
              arguments: badCaArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        // Direct MCP rejects undocumented aliases, coercions, and invalid endpoints for sqlite_schema_diff
        for (const badSdArgs of [
          { baseline: "invalid", target: "current" },
          { baseline: "  CURRENT  ", target: "current" },
          { baseline: "'current'", target: "current" },
          { baseline: ["current"], target: "current" },
          { baseline: JSON.stringify({ tables: [] }), target: "current" },
          { from: "current", to: "current" },
          { before: "current", after: "current" },
          { source: "current", destination: "current" },
          { baseline: "current", target: "current", section: "tables" },
          { baseline: "current", target: "current", sections: "tables" },
          { baseline: "current", target: "current", sections: ["table"] },
          {
            baseline: "current",
            target: "current",
            sections: ["tables, views"],
          },
          { baseline: "current", target: "current", sections: ["all"] },
          { baseline: "current", target: "current", sections: ["*"] },
          { baseline: "current", target: "current", excludeSystem: false },
          {
            baseline: "current",
            target: "current",
            exclude_system_tables: true,
          },
          {
            baseline: "current",
            target: "current",
            includeSystemTables: false,
          },
          {
            baseline: "current",
            target: "current",
            excludeSystemTables: "false",
          },
          { baseline: "current", target: "current", excludeSystemTables: 0 },
          {
            baseline: {
              tables: [{ name: "employees", type: "table" }],
            },
            target: "current",
          },
          {
            baseline: {
              tables: [
                { name: "employees", columns: [{ name: "id", pk: true }] },
              ],
            },
            target: "current",
          },
          {
            baseline: {
              tables: [
                {
                  name: "employees",
                  columns: [{ name: "id", unknownColProp: true }],
                },
              ],
            },
            target: "current",
          },
          { baseline: "current", target: "current", unknownKey: null },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_schema_diff",
              arguments: badSdArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        // Direct MCP rejects blank snapshot names and negative/non-int counts via handler domain error (with recoverable: false)
        for (const badInlineSnap of [
          { tables: [{ name: "" }] },
          { tables: [{ name: "   " }] },
          { tables: [{ name: "employees", columns: [{ name: "" }] }] },
          { tables: [{ name: "employees", columnCount: -1 }] },
          { tables: [{ name: "employees", rowCount: 1.5 }] },
          { views: [{ name: "", sql: "SELECT 1" }] },
          {
            indexes: [
              {
                name: "",
                table: "employees",
                sql: "CREATE INDEX idx_e ON employees(id)",
              },
            ],
          },
          {
            triggers: [
              {
                name: "tr_e",
                table: "   ",
                sql: "CREATE TRIGGER tr_e AFTER INSERT ON employees BEGIN SELECT 1; END",
              },
            ],
          },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_schema_diff",
              arguments: {
                baseline: badInlineSnap,
                target: "current",
              },
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["recoverable"]).toBe(false);
        }

        // Direct MCP accepts valid canonical inputs and JSON null optional slots
        const directValid = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_constraint_analysis",
            arguments: {
              table: "employees",
              checks: ["unindexed_fk"],
              excludeSystemTables: null,
            },
          }),
        );
        expect(directValid["success"]).toBe(true);

        const directNullCa = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_constraint_analysis",
            arguments: {
              table: null,
              checks: null,
              excludeSystemTables: null,
            },
          }),
        );
        expect(directNullCa["success"]).toBe(true);

        const diffLive = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_schema_diff",
            arguments: {
              baseline: "current",
              target: "current",
              sections: null,
              excludeSystemTables: null,
            },
          }),
        );
        expect(diffLive["success"]).toBe(true);
        expect(
          (diffLive["summary"] as Record<string, unknown> | undefined)?.[
            "severity"
          ],
        ).toBe("none");

        const diffNullSnap = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_schema_diff",
            arguments: {
              baseline: {
                tables: [
                  {
                    name: "departments",
                    columnCount: null,
                    rowCount: null,
                    columns: [
                      {
                        name: "id",
                        type: null,
                        nullable: null,
                        primaryKey: null,
                        defaultValue: null,
                      },
                    ],
                  },
                ],
                views: null,
                indexes: null,
                triggers: null,
              },
              target: "current",
              sections: ["tables"],
            },
          }),
        );
        expect(diffNullSnap["success"]).toBe(true);

        // Direct handler rejects dirty objects, containers, Symbols, __proto__, and circular snapshots
        const symObj: Record<PropertyKey, unknown> = {
          table: "employees",
          [Symbol("dirty")]: true,
        };
        const protoObj: Record<string, unknown> = {};
        Object.defineProperty(protoObj, "__proto__", {
          value: { polluted: true },
          enumerable: true,
        });
        const sparseChecks: string[] = [];
        sparseChecks[1] = "missing_pk";
        const dirtyChecksArr = ["missing_pk"];
        Object.defineProperty(dirtyChecksArr, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        for (const dirtyInput of [
          null,
          "employees",
          ["employees"],
          new Set(["employees"]),
          new Map([["table", "employees"]]),
          new Date(),
          { excludeSystemTables: 1n },
          { table: new Set(["employees"]) },
          { checks: new Set(["missing_pk"]) },
          { checks: sparseChecks },
          { checks: dirtyChecksArr },
          { table: Number.NaN },
          symObj,
          protoObj,
        ]) {
          const caDirty = (await tools.get("sqlite_constraint_analysis")?.(
            dirtyInput,
          )) as Record<string, unknown>;
          expect(caDirty["success"]).toBe(false);
          expect(caDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(caDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        const circularSnap: Record<string, unknown> = {};
        circularSnap["self"] = circularSnap;
        const diffSymObj: Record<PropertyKey, unknown> = {
          baseline: "current",
          target: "current",
          [Symbol("dirty")]: true,
        };
        const diffProtoObj: Record<string, unknown> = {
          baseline: "current",
          target: "current",
        };
        Object.defineProperty(diffProtoObj, "__proto__", {
          value: { polluted: true },
          enumerable: true,
        });
        const rootCycle: Record<string, unknown> = { target: "current" };
        rootCycle["baseline"] = {
          tables: [
            {
              name: "employees",
              columns: [{ name: "id", defaultValue: rootCycle }],
            },
          ],
        };
        const sparseSections: string[] = [];
        sparseSections[1] = "tables";
        const sparseDefaultArr: unknown[] = [];
        sparseDefaultArr[1] = 1;
        const dirtySectionsArr = ["tables"];
        Object.defineProperty(dirtySectionsArr, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        for (const dirtyDiffInput of [
          undefined,
          null,
          "current",
          ["current"],
          new Set(["current"]),
          new Map([["baseline", "current"]]),
          new Date(),
          { baseline: "current", target: "current", excludeSystemTables: 1n },
          {
            baseline: "current",
            target: "current",
            sections: new Set(["tables"]),
          },
          { baseline: "current", target: "current", sections: sparseSections },
          {
            baseline: "current",
            target: "current",
            sections: dirtySectionsArr,
          },
          { baseline: circularSnap, target: "current" },
          rootCycle,
          {
            baseline: {
              tables: [
                {
                  name: "employees",
                  columns: [{ name: "id", defaultValue: 1n }],
                },
              ],
            },
            target: "current",
          },
          {
            baseline: {
              tables: [
                {
                  name: "employees",
                  columns: [{ name: "id", defaultValue: sparseDefaultArr }],
                },
              ],
            },
            target: "current",
          },
          diffSymObj,
          diffProtoObj,
        ]) {
          const sdDirty = (await tools.get("sqlite_schema_diff")?.(
            dirtyDiffInput,
          )) as Record<string, unknown>;
          expect(sdDirty["success"]).toBe(false);
          expect(sdDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(sdDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Code Mode rejects non-plain objects (Date) and dirty Maps too
        const dirtyCaMap = new Map<string, unknown>([["table", "employees"]]);
        Object.defineProperty(dirtyCaMap, "extra", {
          value: 1,
          enumerable: true,
        });
        const dirtySdMap = new Map<string, unknown>([
          ["baseline", "current"],
          ["target", "current"],
        ]);
        Object.defineProperty(dirtySdMap, "extra", {
          value: 1,
          enumerable: true,
        });
        for (const badCmCa of [new Date(), dirtyCaMap]) {
          const res = (await codeModeTools.get("sqlite_constraint_analysis")?.(
            badCmCa,
          )) as Record<string, unknown>;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }
        for (const badCmSd of [new Date(), dirtySdMap]) {
          const res = (await codeModeTools.get("sqlite_schema_diff")?.(
            badCmSd,
          )) as Record<string, unknown>;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
        }

        // Code Mode parity: positional check name, wildcard, aliases, Set/Map, and endpoint coercions work
        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: "introspection-part3-cm",
          scopes: ["read", "write", "admin"],
        });
        const cmSingleCheck = (await api.introspection.constraintAnalysis(
          "unindexed_fk",
        )) as Record<string, unknown>;
        expect(cmSingleCheck["success"]).toBe(true);
        const cmFindings = cmSingleCheck["findings"] as Array<
          Record<string, unknown>
        >;
        expect(cmFindings.length).toBeGreaterThan(0);
        expect(cmFindings.every((f) => f["type"] === "unindexed_fk")).toBe(
          true,
        );

        const cmCaAlias = (await codeModeTools.get(
          "sqlite_constraint_analysis",
        )?.(
          new Map<string, unknown>([
            ["tableName", new Set(["employees"])],
            ["check", "missing-not-null, unindexed_fk"],
            ["exclude_system_tables", 1n],
          ]),
        )) as Record<string, unknown>;
        expect(cmCaAlias["success"]).toBe(true);

        const cmSdPositional = (await api.introspection.schemaDiff(
          "current",
          "current",
          false,
          ["tables"],
        )) as Record<string, unknown>;
        expect(cmSdPositional["success"]).toBe(true);
        expect(
          (cmSdPositional["summary"] as Record<string, unknown> | undefined)?.[
            "severity"
          ],
        ).toBe("none");
      } finally {
        await Promise.all([client.close(), mcpServer.close()]);
      }
    });

    it("should enforce strict Direct MCP validation and Code Mode parity for sqlite_dependency_graph and sqlite_topological_sort", async () => {
      const mcpServer = new McpServer({
        name: "introspection-part1-test",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, parseToolFilter("introspection"));

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "introspection-part1-client",
        version: "1.0.0",
      });

      await Promise.all([
        mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        // Verify tools/list exposes full JSON Schema properties with additionalProperties: false
        const listRes = await client.listTools();
        const dgMeta = listRes.tools.find(
          (t) => t.name === "sqlite_dependency_graph",
        );
        const tsMeta = listRes.tools.find(
          (t) => t.name === "sqlite_topological_sort",
        );
        expect(dgMeta?.inputSchema.type).toBe("object");
        expect(dgMeta?.inputSchema.additionalProperties).toBe(false);
        expect(Object.keys(dgMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining([
            "table",
            "includeRowCounts",
            "nodesOnly",
            "excludeSystemTables",
          ]),
        );
        expect(tsMeta?.inputSchema.type).toBe("object");
        expect(tsMeta?.inputSchema.additionalProperties).toBe(false);
        expect(Object.keys(tsMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining(["direction", "excludeSystemTables"]),
        );

        // Direct MCP rejects whitespace/empty/quoted-empty table via handler domain error (with recoverable: false)
        for (const badTable of ["", "   ", '""', '"   "', "''", "[]"]) {
          const blankTableRes = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_dependency_graph",
              arguments: { table: badTable },
            }),
          );
          expect(blankTableRes["success"]).toBe(false);
          expect(blankTableRes["code"]).toBe("VALIDATION_ERROR");
          expect(blankTableRes["recoverable"]).toBe(false);
          expect(String(blankTableRes["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Direct MCP rejects blank canonical override with alias
        const blankCanonicalRes = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_dependency_graph",
            arguments: { table: "   ", tableName: "employees" },
          }),
        );
        expect(blankCanonicalRes["success"]).toBe(false);
        expect(blankCanonicalRes["code"]).toBe("VALIDATION_ERROR");

        // Direct MCP rejects undocumented aliases, string/numeric booleans, arrays, and direction synonyms
        for (const badDgArgs of [
          { tableName: "employees" },
          { schema: "main", table: "employees" },
          { includeSystemTables: false },
          { includeRowCounts: "true" },
          { nodesOnly: 1 },
          { table: ["main", "employees"] },
          { unknownKey: null },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_dependency_graph",
              arguments: badDgArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        for (const badTsArgs of [
          { dir: "drop" },
          { excludeSystemTables: "false" },
          { includeSystemTables: false },
          { direction: "DROP" },
          { direction: "create table" },
          { direction: ["drop"] },
          { unknownKey: null },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_topological_sort",
              arguments: badTsArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        // Direct handler rejects dirty objects, containers, Symbols, cyclic structures, and __proto__ without symbol leaks
        const symObj: Record<PropertyKey, unknown> = {
          table: "employees",
          [Symbol("dirty")]: true,
        };
        const protoObj: Record<string, unknown> = {};
        Object.defineProperty(protoObj, "__proto__", {
          value: { polluted: true },
          enumerable: true,
        });
        const ctorObj: Record<string, unknown> = { table: "employees" };
        Object.defineProperty(ctorObj, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        const prototypeObj: Record<string, unknown> = { table: "employees" };
        Object.defineProperty(prototypeObj, "prototype", {
          value: "dirty",
          enumerable: false,
        });
        const cyclicObj: Record<string, unknown> = { table: "employees" };
        cyclicObj["self"] = cyclicObj;
        const cyclicArr: unknown[] = ["employees"];
        cyclicArr.push(cyclicArr);
        const dirtyArr = ["employees"];
        Object.defineProperty(dirtyArr, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        for (const dirtyInput of [
          null,
          "employees",
          ["employees"],
          new Set(["employees"]),
          new Map([["table", "employees"]]),
          new Date(),
          new RegExp("a"),
          new Error("boom"),
          new URL("https://example.com"),
          new Uint8Array([1, 2]),
          new ArrayBuffer(4),
          new WeakSet(),
          { table: cyclicArr },
          { table: dirtyArr },
          { includeRowCounts: 1n },
          { includeRowCounts: Number.NaN },
          { table: new Set(["employees"]) },
          cyclicObj,
          symObj,
          protoObj,
          ctorObj,
          prototypeObj,
        ]) {
          const dgDirty = (await tools.get("sqlite_dependency_graph")?.(
            dirtyInput,
          )) as Record<string, unknown>;
          expect(dgDirty["success"]).toBe(false);
          expect(dgDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(dgDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const tsDirty = (await tools.get("sqlite_topological_sort")?.(
            dirtyInput,
          )) as Record<string, unknown>;
          expect(tsDirty["success"]).toBe(false);
          expect(tsDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(tsDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Code Mode rejects non-plain prototypes, dirty Maps/Sets, cyclic arrays, and symbol Map keys without symbol leaks
        const dirtyMap = new Map<string, unknown>([["table", "employees"]]);
        Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });
        const symKeyMap = new Map<unknown, unknown>([
          [Symbol("k"), "employees"],
        ]);
        const dirtySet = new Set(["employees"]);
        Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });
        const spoofedMap: unknown = Object.create({
          [Symbol.toStringTag]: "Map",
          *[Symbol.iterator]() {
            yield ["table", "employees"];
          },
        });
        const spoofedSet: unknown = Object.create({
          [Symbol.toStringTag]: "Set",
          *[Symbol.iterator]() {
            yield "employees";
          },
        });
        for (const badCmInput of [
          null,
          new Date(),
          new RegExp("a"),
          new Error("boom"),
          new URL("https://example.com"),
          new WeakSet(),
          dirtyMap,
          symKeyMap,
          spoofedMap,
          { table: spoofedSet },
          { table: dirtySet },
          { table: cyclicArr },
          { table: new Date() },
          symObj,
          protoObj,
          ctorObj,
        ]) {
          const cmDgErr = (await codeModeTools.get("sqlite_dependency_graph")?.(
            badCmInput,
          )) as Record<string, unknown>;
          expect(cmDgErr["success"]).toBe(false);
          expect(cmDgErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmDgErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const cmTsErr = (await codeModeTools.get("sqlite_topological_sort")?.(
            badCmInput,
          )) as Record<string, unknown>;
          expect(cmTsErr["success"]).toBe(false);
          expect(cmTsErr["code"]).toBe("VALIDATION_ERROR");
          expect(String(cmTsErr["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Code Mode parity: positional, tuple, Map, BigInt, string-bool, and alias inputs still work
        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: "introspection-part1-cm",
          scopes: ["read", "write", "admin"],
        });

        const cmDgPositional = (await api.introspection.dependencyGraph(
          "main",
          "employees",
        )) as Record<string, unknown>;
        expect(cmDgPositional["success"]).toBe(true);
        expect(
          (cmDgPositional["nodes"] as Array<Record<string, unknown>>).some(
            (n) => n["table"] === "employees",
          ),
        ).toBe(true);

        const cmDgAlias = (await codeModeTools.get(
          "sqlite_dependency_graph",
        )?.(
          new Map<string, unknown>([
            ["table", ["main", "employees"]],
            ["includeRowCounts", 0n],
            ["nodesOnly", '"true"'],
          ]),
        )) as Record<string, unknown>;
        expect(cmDgAlias["success"]).toBe(true);
        expect(cmDgAlias["edges"]).toBeUndefined();
        expect(
          (cmDgAlias["nodes"] as Array<Record<string, unknown>>)[0]?.[
            "rowCount"
          ],
        ).toBeUndefined();

        const cmTsPositional = (await api.introspection.topologicalSort(
          "false",
          "drop",
        )) as Record<string, unknown>;
        expect(cmTsPositional["success"]).toBe(true);
        expect(cmTsPositional["direction"]).toBe("drop");

        const cmTsSynonym = (await codeModeTools.get(
          "sqlite_topological_sort",
        )?.({
          dir: new Set(["DROP TABLE"]),
          exclude_system_tables: 1n,
        })) as Record<string, unknown>;
        expect(cmTsSynonym["success"]).toBe(true);
        expect(cmTsSynonym["direction"]).toBe("drop");

        // Registration and post-preprocess schemas shield Symbol inputs across all fields without leaking "received symbol"
        for (const [schema, payload] of [
          [DependencyGraphSchema, { table: Symbol("bad") }],
          [DependencyGraphSchema, { includeRowCounts: Symbol("bad") }],
          [DependencyGraphSchema, { nodesOnly: Symbol("bad") }],
          [DependencyGraphSchema, { excludeSystemTables: Symbol("bad") }],
          [TopologicalSortSchema, { direction: Symbol("bad") }],
          [TopologicalSortSchema, { excludeSystemTables: Symbol("bad") }],
          [DependencyGraphPostPreprocessSchema, { table: Symbol("bad") }],
          [
            DependencyGraphPostPreprocessSchema,
            { includeRowCounts: Symbol("bad") },
          ],
          [DependencyGraphPostPreprocessSchema, { nodesOnly: Symbol("bad") }],
          [
            DependencyGraphPostPreprocessSchema,
            { excludeSystemTables: Symbol("bad") },
          ],
          [TopologicalSortPostPreprocessSchema, { direction: Symbol("bad") }],
          [
            TopologicalSortPostPreprocessSchema,
            { excludeSystemTables: Symbol("bad") },
          ],
          [DependencyGraphValidationSchema, { table: Symbol("bad") }],
          [TopologicalSortValidationSchema, { direction: Symbol("bad") }],
        ] as const) {
          const symRes = schema.safeParse(payload);
          expect(symRes.success).toBe(false);
          if (!symRes.success) {
            expect(symRes.error.message).not.toMatch(/received symbol/i);
          }
        }
      } finally {
        await Promise.all([client.close(), mcpServer.close()]);
      }
    });

    it("should enforce strict Direct MCP validation and Code Mode parity for sqlite_cascade_simulator and sqlite_schema_snapshot", async () => {
      const mcpServer = new McpServer({
        name: "introspection-part2-test",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, parseToolFilter("introspection"));

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      const client = new Client({
        name: "introspection-part2-client",
        version: "1.0.0",
      });

      await Promise.all([
        mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        // Verify tools/list exposes full JSON Schema properties with additionalProperties: false
        const listRes = await client.listTools();
        const csMeta = listRes.tools.find(
          (t) => t.name === "sqlite_cascade_simulator",
        );
        const ssMeta = listRes.tools.find(
          (t) => t.name === "sqlite_schema_snapshot",
        );
        expect(csMeta?.inputSchema.type).toBe("object");
        expect(csMeta?.inputSchema.additionalProperties).toBe(false);
        expect(csMeta?.inputSchema.required).toBeUndefined();
        expect(Object.keys(csMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining([
            "table",
            "operation",
            "compact",
            "excludeSystemTables",
            "includeEstimatedRows",
          ]),
        );
        expect(ssMeta?.inputSchema.type).toBe("object");
        expect(ssMeta?.inputSchema.additionalProperties).toBe(false);
        expect(ssMeta?.inputSchema.required).toBeUndefined();
        expect(Object.keys(ssMeta?.inputSchema.properties ?? {})).toEqual(
          expect.arrayContaining([
            "sections",
            "compact",
            "excludeSystemTables",
          ]),
        );

        // Direct MCP rejects empty/whitespace table via handler domain error (with recoverable: false)
        for (const blankTable of ["", "   "]) {
          const blankRes = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_cascade_simulator",
              arguments: { table: blankTable },
            }),
          );
          expect(blankRes["success"]).toBe(false);
          expect(blankRes["code"]).toBe("VALIDATION_ERROR");
          expect(blankRes["recoverable"]).toBe(false);
        }

        // Direct MCP rejects undocumented aliases, string/numeric booleans, tuples, and operation/section synonyms
        for (const badCsArgs of [
          { tableName: "departments" },
          { schema: "main", table: "departments" },
          { table: "departments", includeSystemTables: false },
          { table: "departments", compact: "true" },
          { table: "departments", includeEstimatedRows: 0 },
          { table: "departments", operation: "drop" },
          { table: "departments", operation: "DROP TABLE" },
          { table: "departments", operation: ["DROP"] },
          { table: ["main", "departments"] },
          { table: "departments", unknownKey: null },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_cascade_simulator",
              arguments: badCsArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        for (const badSsArgs of [
          { section: "tables" },
          { schema: "main" },
          { excludeSystem: false },
          { exclude_system_tables: true },
          { includeSystemTables: false },
          { compact: "true" },
          { excludeSystemTables: 0 },
          { sections: "tables" },
          { sections: ["table"] },
          { sections: ["tables, views"] },
          { sections: ["all"] },
          { sections: ["*"] },
          { unknownKey: null },
        ]) {
          const res = parseMcpToolResponse(
            await client.callTool({
              name: "sqlite_schema_snapshot",
              arguments: badSsArgs,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
        }

        // Direct MCP accepts canonical arguments and JSON null optional slots
        const csOk = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_cascade_simulator",
            arguments: {
              table: "departments",
              operation: null,
              compact: null,
              excludeSystemTables: null,
              includeEstimatedRows: null,
            },
          }),
        );
        expect(csOk["success"]).toBe(true);
        expect(csOk["operation"]).toBe("DELETE");

        const ssOk = parseMcpToolResponse(
          await client.callTool({
            name: "sqlite_schema_snapshot",
            arguments: {
              sections: ["tables", "indexes"],
              compact: true,
              excludeSystemTables: null,
            },
          }),
        );
        expect(ssOk["success"]).toBe(true);

        // Direct handler rejects dirty objects, containers, Symbols, cyclic structures, and __proto__ without symbol leaks
        const symObj: Record<PropertyKey, unknown> = {
          table: "departments",
          [Symbol("dirty")]: true,
        };
        const protoObj: Record<string, unknown> = {};
        Object.defineProperty(protoObj, "__proto__", {
          value: { polluted: true },
          enumerable: true,
        });
        const ctorObj: Record<string, unknown> = { table: "departments" };
        Object.defineProperty(ctorObj, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        const prototypeObj: Record<string, unknown> = { table: "departments" };
        Object.defineProperty(prototypeObj, "prototype", {
          value: "dirty",
          enumerable: false,
        });
        const cyclicObj: Record<string, unknown> = { table: "departments" };
        cyclicObj["self"] = cyclicObj;
        const cyclicArr: unknown[] = ["tables"];
        cyclicArr.push(cyclicArr);
        const dirtyArr = ["tables"];
        Object.defineProperty(dirtyArr, "constructor", {
          value: "dirty",
          enumerable: false,
        });
        const sparseArr: unknown[] = ["tables"];
        sparseArr.length = 2;
        for (const dirtyInput of [
          null,
          "departments",
          ["departments"],
          new Set(["departments"]),
          new Map([["table", "departments"]]),
          new Date(),
          new RegExp("a"),
          new Error("boom"),
          new URL("https://example.com"),
          new Uint8Array([1, 2]),
          new ArrayBuffer(4),
          new WeakSet(),
          { table: "departments", compact: 1n },
          { compact: Number.NaN },
          { table: new Set(["departments"]) },
          { sections: new Set(["tables"]) },
          { table: cyclicArr },
          { table: dirtyArr },
          { sections: cyclicArr },
          { sections: dirtyArr },
          { sections: sparseArr },
          { sections: [Symbol("dirty")] },
          cyclicObj,
          symObj,
          protoObj,
          ctorObj,
          prototypeObj,
        ]) {
          const csDirty = (await tools.get("sqlite_cascade_simulator")?.(
            dirtyInput,
          )) as Record<string, unknown>;
          expect(csDirty["success"]).toBe(false);
          expect(csDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(csDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const ssDirty = (await tools.get("sqlite_schema_snapshot")?.(
            dirtyInput,
          )) as Record<string, unknown>;
          expect(ssDirty["success"]).toBe(false);
          expect(ssDirty["code"]).toBe("VALIDATION_ERROR");
          expect(String(ssDirty["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Code Mode rejects non-plain prototypes, dirty Maps/Sets, cyclic arrays, and symbol keys without symbol leaks
        const dirtyMap = new Map<string, unknown>([["sections", ["tables"]]]);
        Object.defineProperty(dirtyMap, "extra", {
          value: 1,
          enumerable: true,
        });
        const symKeyMap = new Map<unknown, unknown>([
          [Symbol("k"), "tables"],
        ]);
        const dirtySet = new Set(["tables"]);
        Object.defineProperty(dirtySet, "extra", {
          value: 1,
          enumerable: true,
        });
        const spoofedMap: unknown = Object.create({
          [Symbol.toStringTag]: "Map",
          *[Symbol.iterator]() {
            yield ["sections", ["tables"]];
          },
        });
        const spoofedSet: unknown = Object.create({
          [Symbol.toStringTag]: "Set",
          *[Symbol.iterator]() {
            yield "tables";
          },
        });
        for (const badCmInput of [
          null,
          new Date(),
          new RegExp("a"),
          new Error("boom"),
          new URL("https://example.com"),
          new WeakSet(),
          dirtyMap,
          symKeyMap,
          spoofedMap,
          { sections: spoofedSet },
          { sections: dirtySet },
          { sections: cyclicArr },
          { sections: new Date() },
          symObj,
          protoObj,
          ctorObj,
        ]) {
          const csBadCm = (await codeModeTools.get("sqlite_cascade_simulator")?.(
            badCmInput,
          )) as Record<string, unknown>;
          expect(csBadCm["success"]).toBe(false);
          expect(csBadCm["code"]).toBe("VALIDATION_ERROR");
          expect(String(csBadCm["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );

          const ssBadCm = (await codeModeTools.get("sqlite_schema_snapshot")?.(
            badCmInput,
          )) as Record<string, unknown>;
          expect(ssBadCm["success"]).toBe(false);
          expect(ssBadCm["code"]).toBe("VALIDATION_ERROR");
          expect(String(ssBadCm["error"] ?? "")).not.toMatch(
            /received symbol/i,
          );
        }

        // Code Mode parity: positional, tuple, Set, Map, BigInt, string-bool, and alias inputs still work
        const api = createSqliteApi(adapter.getToolDefinitions(), {
          timestamp: new Date(),
          requestId: "introspection-part2-cm",
          scopes: ["read", "write", "admin"],
        });

        const cmCsPositional = (await api.introspection.cascadeSimulator(
          "main",
          "departments",
          "DROP",
          1n,
        )) as Record<string, unknown>;
        expect(cmCsPositional["success"]).toBe(true);
        expect(cmCsPositional["sourceTable"]).toBe("departments");
        expect(cmCsPositional["operation"]).toBe("DROP");

        const cmCsAlias = (await codeModeTools.get(
          "sqlite_cascade_simulator",
        )?.(
          new Map<string, unknown>([
            ["table", ["main", "departments"]],
            ["op", new Set(["DROP TABLE"])],
            ["compact", '"true"'],
            ["includeEstimatedRows", 0n],
          ]),
        )) as Record<string, unknown>;
        expect(cmCsAlias["success"]).toBe(true);
        expect(cmCsAlias["operation"]).toBe("DROP");

        const cmSsPositional = (await api.introspection.schemaSnapshot(
          new Set(["tables"]),
          1n,
        )) as Record<string, unknown>;
        expect(cmSsPositional["success"]).toBe(true);

        const cmSsAlias = (await codeModeTools.get(
          "sqlite_schema_snapshot",
        )?.(
          new Map<string, unknown>([
            ["section", "table, index"],
            ["compact", "1"],
            ["exclude_system_tables", 1n],
          ]),
        )) as Record<string, unknown>;
        expect(cmSsAlias["success"]).toBe(true);
      } finally {
        await Promise.all([client.close(), mcpServer.close()]);
      }
    });
  });

  describe("Introspection Part 3 MCP Contract (WASM SqliteAdapter)", () => {
    let wasmAdapter: SqliteAdapter;
    let mcpServer: McpServer;
    let client: Client;

    beforeEach(async () => {
      wasmAdapter = new SqliteAdapter();
      await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
      await wasmAdapter.executeWriteQuery("PRAGMA foreign_keys = ON");
      await wasmAdapter.executeWriteQuery(
        "CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
      );
      await wasmAdapter.executeWriteQuery(
        "CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER REFERENCES departments(id) ON DELETE CASCADE)",
      );
      await wasmAdapter.executeWriteQuery(
        "CREATE TABLE no_pk_notes (note TEXT)",
      );
      await wasmAdapter.executeWriteQuery(
        "CREATE VIEW v_employees AS SELECT id, name FROM employees",
      );

      mcpServer = new McpServer({
        name: "introspection-part3-wasm-test",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      wasmAdapter.registerTools(mcpServer, parseToolFilter("introspection"));

      const [clientTransport, serverTransport] =
        InMemoryTransport.createLinkedPair();
      client = new Client({
        name: "introspection-part3-wasm-client",
        version: "1.0.0",
      });

      await Promise.all([
        mcpServer.connect(serverTransport),
        client.connect(clientTransport),
      ]);
    });

    afterEach(async () => {
      clearToolScopes();
      await Promise.all([client.close(), mcpServer.close()]);
      await wasmAdapter.disconnect();
    });

    it("matches Native behavior for sqlite_constraint_analysis and sqlite_schema_diff over MCP", async () => {
      const caRes = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_constraint_analysis",
          arguments: {},
        }),
      );
      expect(caRes["success"]).toBe(true);
      const findings = Array.isArray(caRes["findings"])
        ? (caRes["findings"] as Array<Record<string, unknown>>)
        : [];
      expect(
        findings.some(
          (f) => f["table"] === "no_pk_notes" && f["type"] === "missing_pk",
        ),
      ).toBe(true);
      expect(
        findings.some(
          (f) => f["table"] === "employees" && f["type"] === "unindexed_fk",
        ),
      ).toBe(true);
      expect(
        findings.some(
          (f) => f["table"] === "employees" && f["type"] === "missing_not_null",
        ),
      ).toBe(true);

      const caViewErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_constraint_analysis",
          arguments: { table: "v_employees" },
        }),
      );
      expect(caViewErr["success"]).toBe(false);
      expect(caViewErr["code"]).toBe("VALIDATION_ERROR");
      expect(caViewErr["recoverable"]).toBe(false);

      const caBadAlias = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_constraint_analysis",
          arguments: { tableName: "employees" },
        }),
      );
      expect(caBadAlias["success"]).toBe(false);
      expect(caBadAlias["code"]).toBe("VALIDATION_ERROR");

      const snapRes = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_snapshot",
          arguments: {},
        }),
      );
      expect(snapRes["success"]).toBe(true);

      const diffMatch = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_diff",
          arguments: {
            baseline: snapRes["snapshot"],
            target: "current",
          },
        }),
      );
      expect(diffMatch["success"]).toBe(true);
      expect(
        (diffMatch["summary"] as Record<string, unknown> | undefined)?.[
          "totalChanges"
        ],
      ).toBe(0);

      await wasmAdapter.executeWriteQuery(
        "ALTER TABLE no_pk_notes ADD COLUMN tag TEXT",
      );
      const diffChanged = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_diff",
          arguments: {
            baseline: snapRes["snapshot"],
            target: "current",
          },
        }),
      );
      expect(diffChanged["success"]).toBe(true);
      expect(
        (diffChanged["summary"] as Record<string, unknown> | undefined)?.[
          "modified"
        ],
      ).toBe(1);

      const sdBadCol = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_diff",
          arguments: {
            baseline: {
              tables: [
                { name: "employees", columns: [{ name: "id", pk: true }] },
              ],
            },
            target: "current",
          },
        }),
      );
      expect(sdBadCol["success"]).toBe(false);
      expect(sdBadCol["code"]).toBe("VALIDATION_ERROR");

      const sdBlankName = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_diff",
          arguments: {
            baseline: { tables: [{ name: "   " }] },
            target: "current",
          },
        }),
      );
      expect(sdBlankName["success"]).toBe(false);
      expect(sdBlankName["code"]).toBe("VALIDATION_ERROR");
      expect(sdBlankName["recoverable"]).toBe(false);
    });

    it("matches Native behavior for sqlite_dependency_graph and sqlite_topological_sort over MCP", async () => {
      const dgRes = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_dependency_graph",
          arguments: {},
        }),
      );
      expect(dgRes["success"]).toBe(true);
      const nodes = Array.isArray(dgRes["nodes"])
        ? (dgRes["nodes"] as Array<Record<string, unknown>>)
        : [];
      expect(nodes.map((n) => n["table"])).toEqual(
        expect.arrayContaining(["departments", "employees", "no_pk_notes"]),
      );
      const edges = Array.isArray(dgRes["edges"])
        ? (dgRes["edges"] as Array<Record<string, unknown>>)
        : [];
      expect(edges).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            from: "employees",
            to: "departments",
            fromColumn: "dept_id",
            toColumn: "id",
            onDelete: "CASCADE",
          }),
        ]),
      );

      const dgNodesOnly = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_dependency_graph",
          arguments: {
            table: "employees",
            includeRowCounts: false,
            nodesOnly: true,
          },
        }),
      );
      expect(dgNodesOnly["success"]).toBe(true);
      expect(dgNodesOnly["edges"]).toBeUndefined();
      expect(dgNodesOnly["nodes"]).toEqual([
        { table: "departments" },
        { table: "employees" },
      ]);

      const dgViewErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_dependency_graph",
          arguments: { table: "v_employees" },
        }),
      );
      expect(dgViewErr["success"]).toBe(false);
      expect(dgViewErr["code"]).toBe("VALIDATION_ERROR");
      expect(dgViewErr["recoverable"]).toBe(false);

      const dgBlankErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_dependency_graph",
          arguments: { table: "   " },
        }),
      );
      expect(dgBlankErr["success"]).toBe(false);
      expect(dgBlankErr["code"]).toBe("VALIDATION_ERROR");
      expect(dgBlankErr["recoverable"]).toBe(false);

      const dgMissingErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_dependency_graph",
          arguments: { table: "nonexistent_tbl" },
        }),
      );
      expect(dgMissingErr["success"]).toBe(false);
      expect(dgMissingErr["code"]).toBe("TABLE_NOT_FOUND");

      const tsDrop = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_topological_sort",
          arguments: { direction: "drop" },
        }),
      );
      expect(tsDrop["success"]).toBe(true);
      expect(tsDrop["direction"]).toBe("drop");
      const dropOrder = (
        tsDrop["order"] as Array<Record<string, unknown>>
      ).map((o) => o["table"]);
      expect(dropOrder.indexOf("employees")).toBeLessThan(
        dropOrder.indexOf("departments"),
      );

      const tsBadDir = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_topological_sort",
          arguments: { direction: "invalid" },
        }),
      );
      expect(tsBadDir["success"]).toBe(false);
      expect(tsBadDir["code"]).toBe("VALIDATION_ERROR");
    });

    it("matches Native behavior for sqlite_cascade_simulator and sqlite_schema_snapshot over MCP", async () => {
      const csDelete = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_cascade_simulator",
          arguments: { table: "departments", operation: "DELETE" },
        }),
      );
      expect(csDelete["success"]).toBe(true);
      expect(csDelete["sourceTable"]).toBe("departments");
      expect(csDelete["severity"]).toBe("high");
      expect(csDelete["affectedTables"]).toEqual([
        expect.objectContaining({
          table: "employees",
          action: "CASCADE DELETE",
          path: ["departments", "employees"],
          depth: 1,
          estimatedRows: 0,
        }),
      ]);

      const csCompactDrop = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_cascade_simulator",
          arguments: {
            table: "departments",
            operation: "DROP",
            compact: true,
            includeEstimatedRows: false,
          },
        }),
      );
      expect(csCompactDrop["success"]).toBe(true);
      expect(csCompactDrop["severity"]).toBe("medium");
      const firstDrop = (
        csCompactDrop["affectedTables"] as Array<Record<string, unknown>>
      )[0];
      expect(firstDrop?.["action"]).toBe("BLOCKED (Schema dependency)");
      expect(firstDrop?.["path"]).toBeUndefined();
      expect(firstDrop?.["estimatedRows"]).toBeUndefined();

      const csViewErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_cascade_simulator",
          arguments: { table: "v_employees" },
        }),
      );
      expect(csViewErr["success"]).toBe(false);
      expect(csViewErr["code"]).toBe("VALIDATION_ERROR");
      expect(csViewErr["recoverable"]).toBe(false);

      const csMissingErr = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_cascade_simulator",
          arguments: { table: "nonexistent_tbl" },
        }),
      );
      expect(csMissingErr["success"]).toBe(false);
      expect(csMissingErr["code"]).toBe("TABLE_NOT_FOUND");

      const ssCompact = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_snapshot",
          arguments: { sections: ["tables", "views"], compact: true },
        }),
      );
      expect(ssCompact["success"]).toBe(true);
      const ssSnap = ssCompact["snapshot"] as Record<string, unknown>;
      const ssTables = ssSnap["tables"] as Array<Record<string, unknown>>;
      expect(ssTables.some((t) => t["name"] === "departments")).toBe(true);
      expect(ssTables[0]?.["columns"]).toBeUndefined();
      expect(ssSnap["indexes"]).toBeUndefined();

      const ssBadSection = parseMcpToolResponse(
        await client.callTool({
          name: "sqlite_schema_snapshot",
          arguments: { sections: ["invalid_section"] },
        }),
      );
      expect(ssBadSection["success"]).toBe(false);
      expect(ssBadSection["code"]).toBe("VALIDATION_ERROR");
    });
  });
});
