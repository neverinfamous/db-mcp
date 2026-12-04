/**
 * Introspection Tools Tests - Queries & Profiling
 *
 * Tests for SQLite DB profiling and query analysis tools:
 * storage_analysis, index_audit, query_plan.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import {
  IndexAuditSchema,
  QueryPlanSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import { createTestAdapter, type TestAdapter } from "../../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";

describe("Introspection Query Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

    tools = new Map();
    codeModeTools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };
    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
      codeModeTools.set(tool.name, (params) => tool.handler(params, codeModeContext as never));
    }

    await adapter.executeWriteQuery("PRAGMA foreign_keys = ON");
    await adapter.executeWriteQuery("CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    await adapter.executeWriteQuery(
      `CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER REFERENCES departments(id) ON DELETE CASCADE)`,
    );
    await adapter.executeWriteQuery(
      `CREATE TABLE projects (id INTEGER PRIMARY KEY, title TEXT NOT NULL, lead_id INTEGER REFERENCES employees(id) ON DELETE SET NULL)`,
    );
    await adapter.executeWriteQuery("INSERT INTO departments (id, name) VALUES (1, 'Engineering'), (2, 'Marketing')");
    await adapter.executeWriteQuery("INSERT INTO employees (id, name, dept_id) VALUES (1, 'Alice', 1), (2, 'Bob', 2)");
    await adapter.executeWriteQuery("INSERT INTO projects (id, title, lead_id) VALUES (1, 'Alpha', 1)");
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  // ===========================================================================
  // Storage Analysis
  // ===========================================================================

  describe("sqlite_storage_analysis", () => {
    it("should return database-level metrics", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({})) as {
        success: boolean;
        database: { totalSizeBytes: number; pageSize: number; totalPages: number; freePages: number; fragmentationPct: number; journalMode: string; autoVacuum: string };
        recommendations: { type: string; severity: string; message: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.database).toBeDefined();
      expect(result.database.pageSize).toBeGreaterThan(0);
      expect(result.database.totalPages).toBeGreaterThan(0);
      expect(result.database.totalSizeBytes).toBe(result.database.pageSize * result.database.totalPages);
      expect(result.database.journalMode).toBeDefined();
      expect(result.database.autoVacuum).toBeDefined();
    });

    it("should include per-table breakdown by default", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({})) as {
        success: boolean;
        tables: { name: string; sizeBytes: number; rowCount: number; pctOfTotal: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.tables).toBeDefined();
      expect(result.tables.length).toBeGreaterThanOrEqual(3);
      const names = result.tables.map((t) => t.name);
      expect(names).toContain("departments");
      expect(names).toContain("employees");
    });

    it("should omit tables when includeTableDetails is false", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({ includeTableDetails: false })) as {
        success: boolean;
        tables?: unknown[];
      };

      expect(result.success).toBe(true);
      expect(result.tables).toBeUndefined();
    });

    it("should generate recommendations", async () => {
      const result = (await tools.get("sqlite_storage_analysis")?.({})) as {
        success: boolean;
        recommendations: { type: string; severity: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.recommendations).toBeInstanceOf(Array);
    });
  });

  // ===========================================================================
  // Index Audit
  // ===========================================================================

  describe("sqlite_index_audit", () => {
    it("should detect missing FK indexes", async () => {
      const result = (await tools.get("sqlite_index_audit")?.({})) as {
        success: boolean;
        totalIndexes: number;
        findings: { type: string; table: string; column?: string; suggestion: string }[];
        summary: { redundant: number; missingFk: number; total: number };
      };

      expect(result.success).toBe(true);
      expect(result.findings).toBeInstanceOf(Array);
      const missingFk = result.findings.filter((f) => f.type === "missing_fk_index");
      expect(missingFk.length).toBeGreaterThanOrEqual(1);
      expect(result.summary.missingFk).toBeGreaterThanOrEqual(1);
    });

    it("should detect redundant indexes", async () => {
      await adapter.executeWriteQuery(`CREATE INDEX idx_emp_dept ON employees(dept_id)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_emp_dept_name ON employees(dept_id, name)`);

      const result = (await tools.get("sqlite_index_audit")?.({})) as {
        success: boolean;
        findings: { type: string; index?: string; redundantOf?: string }[];
        summary: { redundant: number };
      };

      expect(result.success).toBe(true);
      const redundant = result.findings.filter((f) => f.type === "redundant");
      expect(redundant.length).toBeGreaterThanOrEqual(1);
      expect(redundant[0]?.index).toBe("idx_emp_dept");
      expect(redundant[0]?.redundantOf).toBe("idx_emp_dept_name");
    });

    it("should filter by table name", async () => {
      const result = (await tools.get("sqlite_index_audit")?.({ table: "employees" })) as {
        success: boolean;
        findings: { table: string }[];
      };

      expect(result.success).toBe(true);
      for (const finding of result.findings) {
        expect(finding.table).toBe("employees");
      }
    });

    it("should recommend composite indexes for analyzed queries", async () => {
      const result = (await tools.get("sqlite_index_audit")?.({
        recommendComposite: true,
        queriesToAnalyze: ["SELECT * FROM employees WHERE dept_id = 1 AND name = 'Alice'"],
      })) as any;

      expect(result.success).toBe(true);
      const recommendations = result.findings.filter(
        (f: { type: string }) => f.type === "missing_composite_index",
      );
      expect(recommendations.length).toBeGreaterThanOrEqual(1);
      expect(recommendations[0].table).toBe("employees");
      expect(recommendations[0].suggestion).toContain("composite");
    });

    it("should not misclassify columns named unique_code or where, and should deduplicate redundant findings", async () => {
      await adapter.executeWriteQuery(`CREATE TABLE edge_idx (id INTEGER PRIMARY KEY, unique_code TEXT, "where" TEXT, extra TEXT)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_edge_1 ON edge_idx(unique_code)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_edge_2 ON edge_idx(unique_code, "where")`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_edge_3 ON edge_idx(unique_code, extra)`);

      const result = (await tools.get("sqlite_index_audit")?.({ table: "EDGE_IDX", minSeverity: "warning" })) as {
        success: boolean;
        findings: { type: string; index?: string; redundantOf?: string }[];
      };

      expect(result.success).toBe(true);
      const redundant = result.findings.filter((f) => f.type === "redundant" && f.index === "idx_edge_1");
      expect(redundant).toHaveLength(1);
      expect(redundant[0]?.redundantOf).toBe("idx_edge_2");

      const directUpperErr = (await tools.get("sqlite_index_audit")?.({ table: "EDGE_IDX", minSeverity: "WARNING" })) as {
        success: boolean;
        code?: string;
      };
      expect(directUpperErr.success).toBe(false);
      expect(directUpperErr.code).toBe("VALIDATION_ERROR");

      const cmUpperRes = (await codeModeTools.get("sqlite_index_audit")?.({ table: "EDGE_IDX", minSeverity: "WARNING" })) as {
        success: boolean;
        findings: { type: string; index?: string; redundantOf?: string }[];
      };
      expect(cmUpperRes.success).toBe(true);
      expect(cmUpperRes.findings.filter((f) => f.type === "redundant" && f.index === "idx_edge_1")).toHaveLength(1);
    });

    it("should handle case-insensitive FK columns and reject partial indexes as FK coverage", async () => {
      await adapter.executeWriteQuery(
        `CREATE TABLE fk_case (id INTEGER PRIMARY KEY, DEPT_ID INTEGER REFERENCES departments(id), lead_id INTEGER REFERENCES employees(id))`,
      );
      await adapter.executeWriteQuery(`CREATE INDEX idx_fk_dept_lower ON fk_case(dept_id)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_fk_lead_partial ON fk_case(lead_id) WHERE lead_id IS NOT NULL`);

      const result = (await tools.get("sqlite_index_audit")?.({ table: "fk_case" })) as {
        success: boolean;
        findings: { type: string; column?: string }[];
      };

      expect(result.success).toBe(true);
      const missingFkCols = result.findings.filter((f) => f.type === "missing_fk_index").map((f) => f.column);
      expect(missingFkCols).not.toContain("DEPT_ID");
      expect(missingFkCols).toContain("lead_id");
    });

    it("should audit dotted table names, outer-quoted schemas, collations, and reject views or invalid identifiers", async () => {
      await adapter.executeWriteQuery(`CREATE TABLE "dot.table" (id INTEGER PRIMARY KEY, val TEXT)`);
      await adapter.executeWriteQuery(`CREATE VIEW emp_view AS SELECT * FROM employees`);

      const dotRes = (await tools.get("sqlite_index_audit")?.({ table: "dot.table" })) as { success: boolean };
      expect(dotRes.success).toBe(true);

      const outerSchemaRes = (await tools.get("sqlite_index_audit")?.({ table: '"main.employees"' })) as { success: boolean };
      expect(outerSchemaRes.success).toBe(true);

      const viewRes = (await tools.get("sqlite_index_audit")?.({ table: "emp_view" })) as { success: boolean; code?: string };
      expect(viewRes.success).toBe(false);
      expect(viewRes.code).toBe("VALIDATION_ERROR");

      const missingDotRes = (await tools.get("sqlite_index_audit")?.({ table: "nonexistent.table" })) as { success: boolean; code?: string };
      expect(missingDotRes.success).toBe(false);
      expect(missingDotRes.code).toBe("TABLE_NOT_FOUND");

      await adapter.executeWriteQuery(`CREATE TABLE ".lead_audit" (id INTEGER PRIMARY KEY, code TEXT UNIQUE, email TEXT, name TEXT)`);
      await adapter.executeWriteQuery(`CREATE INDEX aaa_code_idx ON ".lead_audit"(code)`);
      await adapter.executeWriteQuery(`CREATE INDEX bbb_email_idx ON ".lead_audit"(email)`);
      await adapter.executeWriteQuery(`CREATE UNIQUE INDEX zzz_email_unique_idx ON ".lead_audit"(email)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_name_bin ON ".lead_audit"(name)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_name_nocase ON ".lead_audit"(name COLLATE NOCASE)`);
      await adapter.executeWriteQuery(`CREATE INDEX idx_name_nocase_code ON ".lead_audit"(name COLLATE NOCASE, code)`);

      const leadRes = (await tools.get("sqlite_index_audit")?.({ table: ".lead_audit", minSeverity: null, queriesToAnalyze: null })) as {
        success: boolean;
        findings: { type: string; index?: string; redundantOf?: string }[];
      };
      expect(leadRes.success).toBe(true);
      const redundantMap = new Map(leadRes.findings.filter((f) => f.type === "redundant").map((f) => [f.index, f.redundantOf]));
      expect(redundantMap.get("aaa_code_idx")).toMatch(/^sqlite_autoindex_/);
      expect(redundantMap.get("bbb_email_idx")).toBe("zzz_email_unique_idx");
      expect(redundantMap.has("idx_name_bin")).toBe(false);
      expect(redundantMap.get("idx_name_nocase")).toBe("idx_name_nocase_code");

      const directAliasErr = (await tools.get("sqlite_index_audit")?.({ table_name: ".lead_audit" })) as {
        success: boolean;
        code?: string;
      };
      expect(directAliasErr.success).toBe(false);
      expect(directAliasErr.code).toBe("VALIDATION_ERROR");

      const cmLeadRes = (await codeModeTools.get("sqlite_index_audit")?.({ table_name: ".lead_audit", min_severity: null, queries_to_analyze: null })) as {
        success: boolean;
        findings: { type: string; index?: string; redundantOf?: string }[];
      };
      expect(cmLeadRes.success).toBe(true);

      const suppressedComp = (await tools.get("sqlite_index_audit")?.({
        table: null, recommendComposite: false, queriesToAnalyze: [{ sql: "SELECT * FROM employees WHERE name = ?", parameters: ["Alice"] }],
      })) as { success: boolean; summary: { missingComposite: number } };
      expect(suppressedComp.success).toBe(true);
      expect(suppressedComp.summary.missingComposite).toBe(0);

      const cmSuppressedComp = (await codeModeTools.get("sqlite_index_audit")?.({
        table: null, recommend_composite: false, queries_to_analyze: [{ query: "SELECT * FROM employees WHERE name = ?", values: ["Alice"] }],
      })) as { success: boolean; summary: { missingComposite: number } };
      expect(cmSuppressedComp.success).toBe(true);
      expect(cmSuppressedComp.summary.missingComposite).toBe(0);

      const dotOnlyRes = (await tools.get("sqlite_index_audit")?.({ table: '"."' })) as { success: boolean; code?: string };
      expect(dotOnlyRes.code).toBe("VALIDATION_ERROR");

      const catalogRes = (await tools.get("sqlite_index_audit")?.({ table: "main.sqlite_master" })) as { success: boolean; code?: string };
      expect(catalogRes.code).toBe("VALIDATION_ERROR");

      const outerCatalogRes = (await tools.get("sqlite_index_audit")?.({ table: '"main.sqlite_master"' })) as { success: boolean; code?: string };
      expect(outerCatalogRes.code).toBe("VALIDATION_ERROR");

      // Direct MCP rejects severity/schema/SQL fallbacks on `table` and swapped `(schema, table)`
      const directSevErr = (await tools.get("sqlite_index_audit")?.({ table: "warning" })) as { success: boolean; code?: string };
      expect(directSevErr.success).toBe(false);
      expect(directSevErr.code).toBe("TABLE_NOT_FOUND");

      const cmSevFallback = (await codeModeTools.get("sqlite_index_audit")?.({ table: "warning" })) as { success: boolean };
      expect(cmSevFallback.success).toBe(true);

      await adapter.executeWriteQuery(`CREATE TABLE "table using index" (id INTEGER PRIMARY KEY, val TEXT)`);
      const directQuotedKeywordsAudit = (await tools.get("sqlite_index_audit")?.({
        table: '"table using index"', minSeverity: "warning", recommendComposite: true,
        queriesToAnalyze: [`SELECT * FROM main."table using index" WHERE val = 'x'`],
      })) as { success: boolean; summary: { missingComposite: number } };
      expect(directQuotedKeywordsAudit.success).toBe(true);
      expect(directQuotedKeywordsAudit.summary.missingComposite).toBe(1);

      const cmQuotedKeywordsAudit = (await codeModeTools.get("sqlite_index_audit")?.({
        table: '"table using index"', minSeverity: "'warning'", recommendComposite: true,
        queriesToAnalyze: new Set([`SELECT * FROM main."table using index" WHERE val = 'x'`]),
      })) as { success: boolean; summary: { missingComposite: number } };
      expect(cmQuotedKeywordsAudit.success).toBe(true);
      expect(cmQuotedKeywordsAudit.summary.missingComposite).toBe(1);

      const badSchemaRes = (await tools.get("sqlite_index_audit")?.({ schema: "nonexistent_schema_xyz" })) as { success: boolean; code?: string };
      expect(badSchemaRes.success).toBe(false);
      expect(badSchemaRes.code).toBe("DATABASE_NOT_FOUND");

      const directSwappedErr = (await tools.get("sqlite_index_audit")?.({ schema: "employees", table: "main" })) as { success: boolean; code?: string };
      expect(directSwappedErr.success).toBe(false);
      expect(directSwappedErr.code).toBe("DATABASE_NOT_FOUND");

      const cmSwappedSchemaRes = (await codeModeTools.get("sqlite_index_audit")?.({ schema: "employees", table: "main" })) as { success: boolean };
      expect(cmSwappedSchemaRes.success).toBe(true);

      const directSchemaFallbackErr = (await tools.get("sqlite_index_audit")?.({ table: "main" })) as { success: boolean; code?: string };
      expect(directSchemaFallbackErr.success).toBe(false);
      expect(directSchemaFallbackErr.code).toBe("TABLE_NOT_FOUND");

      const cmSingleSchemaFallbackRes = (await codeModeTools.get("sqlite_index_audit")?.({ table: "main" })) as { success: boolean };
      expect(cmSingleSchemaFallbackRes.success).toBe(true);

      const directTopLevelParamsErr = (await tools.get("sqlite_index_audit")?.({
        queriesToAnalyze: null, query: "", sql: "SELECT * FROM employees WHERE dept_id = ?", parameters: "[1]",
      })) as { success: boolean; code?: string };
      expect(directTopLevelParamsErr.success).toBe(false);
      expect(directTopLevelParamsErr.code).toBe("VALIDATION_ERROR");

      const cmTopLevelParamsAudit = (await codeModeTools.get("sqlite_index_audit")?.({
        queriesToAnalyze: null, query: "", sql: "SELECT * FROM employees WHERE dept_id = ?", parameters: "[1]",
      })) as { success: boolean; summary: { missingComposite: number } };
      expect(cmTopLevelParamsAudit.success).toBe(true);
      expect(cmTopLevelParamsAudit.summary.missingComposite).toBeGreaterThanOrEqual(1);

      await adapter.executeWriteQuery(`CREATE TABLE sqlite3_child (id INTEGER PRIMARY KEY, dept_id INTEGER REFERENCES departments(id))`);
      await adapter.executeWriteQuery(`CREATE TABLE amcp_orders (id INTEGER PRIMARY KEY, dept_id INTEGER REFERENCES departments(id))`);
      const wildcardFkRes = (await tools.get("sqlite_index_audit")?.({ table: "sqlite3_child" })) as { success: boolean; summary: { missingFk: number } };
      expect(wildcardFkRes.summary.missingFk).toBe(1);
      const amcpFkRes = (await tools.get("sqlite_index_audit")?.({ table: "amcp_orders" })) as { success: boolean; summary: { missingFk: number } };
      expect(amcpFkRes.summary.missingFk).toBe(1);

      const api = createSqliteApi(adapter.getToolDefinitions());
      const auditFn = api.introspection["indexAudit"] as (...a: unknown[]) => Promise<{ success: boolean; summary: { missingComposite: number } }>;
      const cmPaired = await auditFn("SELECT * FROM employees WHERE dept_id = ?", 1);
      expect(cmPaired.success).toBe(true);
      expect(cmPaired.summary.missingComposite).toBeGreaterThanOrEqual(1);
      const cmMulti = await auditFn("SELECT * FROM employees WHERE dept_id = 1", "SELECT * FROM projects WHERE lead_id = 1");
      expect(cmMulti.success).toBe(true);
      expect(cmMulti.summary.missingComposite).toBeGreaterThanOrEqual(2);
    });

    it("should expose MCP JSON Schema properties, handle undefined params, and remain idempotent after SDK pre-parse", async () => {
      expect(IndexAuditSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(IndexAuditSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.required).toBeUndefined();
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "table" in jsonSchema.properties &&
          "schema" in jsonSchema.properties &&
          "excludeSystemTables" in jsonSchema.properties &&
          "minSeverity" in jsonSchema.properties &&
          "recommendComposite" in jsonSchema.properties &&
          "queriesToAnalyze" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_index_audit")?.(undefined)) as {
        success: boolean;
        totalIndexes?: number;
      };
      expect(undefRes.success).toBe(true);
      expect(undefRes.totalIndexes).toBeDefined();

      const preParsed = IndexAuditSchema.parse({
        table: "employees",
        schema: "main",
        excludeSystemTables: true,
        minSeverity: "warning",
        recommendComposite: true,
        queriesToAnalyze: [
          {
            sql: "SELECT * FROM employees WHERE dept_id = ?",
            parameters: [1],
          },
        ],
      });
      const preParsedRes = (await tools.get("sqlite_index_audit")?.(preParsed)) as {
        success: boolean;
        summary?: { missingFk: number; missingComposite: number };
      };
      expect(preParsedRes.success).toBe(true);
      expect(preParsedRes.summary?.missingFk).toBeGreaterThanOrEqual(1);
      expect(preParsedRes.summary?.missingComposite).toBeGreaterThanOrEqual(1);
    });
  });

  // ===========================================================================
  // Query Plan
  // ===========================================================================

  describe("sqlite_query_plan", () => {
    it("should analyze a SELECT query", async () => {
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM employees WHERE dept_id = 1",
      })) as {
        success: boolean;
        sql: string;
        plan: { id: number; detail: string; scanType?: string }[];
        analysis: { fullScans: string[]; indexScans: string[]; estimatedEfficiency: string };
      };

      expect(result.success).toBe(true);
      expect(result.sql).toContain("SELECT");
      expect(result.plan).toBeInstanceOf(Array);
      expect(result.plan.length).toBeGreaterThan(0);
      expect(result.analysis).toBeDefined();
      expect(result.analysis.fullScans).toContain("employees");
    });

    it("should detect index usage", async () => {
      await adapter.executeWriteQuery(`CREATE INDEX idx_emp_dept ON employees(dept_id)`);

      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM employees WHERE dept_id = 1",
      })) as {
        success: boolean;
        analysis: { indexScans: string[]; fullScans: string[] };
      };

      expect(result.success).toBe(true);
      expect(result.analysis.fullScans).not.toContain("employees");
    });

    it("should reject non-DML queries including CTE-prefixed DDL", async () => {
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "CREATE TABLE t (id INT)",
      })) as {
        success: boolean;
        error?: string;
      };

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();

      const cteDdl = (await tools.get("sqlite_query_plan")?.({
        sql: "WITH c AS (SELECT 1) DROP TABLE employees",
      })) as {
        success: boolean;
        code?: string;
      };
      expect(cteDdl.success).toBe(false);
      expect(cteDdl.code).toBe("VALIDATION_ERROR");
    });

    it("should strip LEFT-JOIN and EXISTS suffixes and resolve aliases accurately", async () => {
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "EXPLAIN /* c */ QUERY PLAN SELECT e.name AS p, p.title, 'hello p' FROM employees e LEFT JOIN projects p ON p.lead_id >= e.id WHERE EXISTS (SELECT 1 FROM departments d WHERE d.name LIKE '%Eng%')",
      })) as {
        success: boolean;
        plan: { detail: string; table?: string; scanType?: string }[];
        analysis: { fullScans: string[] };
      };

      expect(result.success).toBe(true);
      expect(result.analysis.fullScans).toContain("employees");
      expect(result.analysis.fullScans).toContain("projects");
      expect(result.analysis.fullScans).toContain("departments");
      for (const scanTable of result.analysis.fullScans) {
        expect(scanTable).not.toMatch(/LEFT-JOIN|EXISTS|hello|name/i);
      }
    });

    it("should generate suggestions for full scans", async () => {
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM employees WHERE name = 'Alice'",
      })) as {
        success: boolean;
        suggestions?: string[];
      };

      expect(result.success).toBe(true);
      expect(result.suggestions).toBeDefined();
      expect(result.suggestions?.length).toBeGreaterThan(0);
    });

    it("should handle CTE (WITH) queries and compound INTERSECT/EXCEPT", async () => {
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: "WITH dept_counts AS (SELECT dept_id, COUNT(*) as cnt FROM employees GROUP BY dept_id) SELECT dept_id FROM dept_counts INTERSECT SELECT id FROM departments",
      })) as {
        success: boolean;
        plan: { detail: string; scanType?: string }[];
      };

      expect(result.success).toBe(true);
      expect(result.plan.length).toBeGreaterThan(0);
      expect(result.plan.some((p) => p.scanType === "compound")).toBe(true);
    });

    it("should resolve table aliases in comma-joins after post-alias NOT INDEXED / INDEXED BY and not misclassify table names containing scan", async () => {
      await adapter.executeWriteQuery(`CREATE INDEX idx_emp_dept_comma ON employees(dept_id)`);
      const result = (await tools.get("sqlite_query_plan")?.({
        sql: null,
        query: "SELECT * FROM departments d NOT INDEXED, employees e INDEXED BY idx_emp_dept_comma WHERE e.dept_id = d.id",
        parameters: null,
      })) as { success: boolean; plan: { detail: string; table?: string }[] };
      expect(result.success).toBe(true);
      const tables = result.plan.map((p) => p.table).filter(Boolean);
      expect(tables).toContain("departments");
      expect(tables).toContain("employees");
      expect(tables).not.toContain("e");

      await adapter.executeWriteQuery(`CREATE TABLE scan_logs (id INTEGER PRIMARY KEY, msg TEXT)`);
      const directPkPlan = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM scan_logs WHERE id = ?",
        parameters: [1],
      })) as {
        success: boolean;
        plan: { scanType?: string }[];
        analysis: { fullScans: string[]; indexScans: string[]; estimatedEfficiency: string };
      };
      expect(directPkPlan.success).toBe(true);
      expect(directPkPlan.plan[0]?.scanType).toBe("search");
      expect(directPkPlan.analysis.fullScans).toEqual([]);
      expect(directPkPlan.analysis.indexScans).toContain("scan_logs");
      expect(directPkPlan.analysis.estimatedEfficiency).toBe("good");

      const cmPkPlan = (await codeModeTools.get("sqlite_query_plan")?.({
        statement: "SELECT * FROM scan_logs WHERE id = ?",
        values: [1],
      })) as {
        success: boolean;
        plan: { scanType?: string }[];
        analysis: { fullScans: string[]; indexScans: string[]; estimatedEfficiency: string };
      };
      expect(cmPkPlan.success).toBe(true);
      expect(cmPkPlan.plan[0]?.scanType).toBe("search");

      await adapter.executeWriteQuery(`CREATE TABLE "table using index" (id INTEGER PRIMARY KEY, val TEXT)`);
      const weirdPlan = (await tools.get("sqlite_query_plan")?.({
        sql: `SELECT * FROM main."table using index" WHERE val = ?`,
        parameters: ["x"],
      })) as { success: boolean; analysis: { fullScans: string[] } };
      expect(weirdPlan.success).toBe(true);
      expect(weirdPlan.analysis.fullScans).toContain("table using index");

      const cmWeirdPlan = (await codeModeTools.get("sqlite_query_plan")?.({
        sql: `SELECT * FROM main."table using index" WHERE val = ?`,
        parameters: new Set(["x"]),
      })) as { success: boolean; analysis: { fullScans: string[] } };
      expect(cmWeirdPlan.success).toBe(true);
      expect(cmWeirdPlan.analysis.fullScans).toContain("table using index");

      const directMapParamsPlan = (await tools.get("sqlite_query_plan")?.({
        query: "SELECT * FROM employees WHERE name = :name", parameters: { name: "Alice" },
      })) as { success: boolean };
      expect(directMapParamsPlan.success).toBe(true);

      const cmMapParamsPlan = (await codeModeTools.get("sqlite_query_plan")?.({
        sql: "   ", query: "SELECT * FROM employees WHERE name = :name", parameters: new Map([["name", "Alice"]]),
      })) as { success: boolean };
      expect(cmMapParamsPlan.success).toBe(true);

      const directJsonStrErr = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM employees WHERE id = ?", parameters: "[1]",
      })) as { success: boolean; code?: string };
      expect(directJsonStrErr.success).toBe(false);
      expect(directJsonStrErr.code).toBe("VALIDATION_ERROR");

      const cmJsonStrParamsPlan = (await codeModeTools.get("sqlite_query_plan")?.({
        q: "SELECT * FROM employees WHERE id = ?", parameters: "[1]",
      })) as { success: boolean };
      expect(cmJsonStrParamsPlan.success).toBe(true);

      const surrogateErrPlan = (await tools.get("sqlite_query_plan")?.({
        sql: "DROP TABLE test_use🚀rs",
      })) as { success: boolean; error: string };
      expect(surrogateErrPlan.success).toBe(false);
      expect(surrogateErrPlan.error).toContain("Received: DROP TABLE test_use");
      expect(surrogateErrPlan.error.endsWith("\ud83d")).toBe(false);

      const api = createSqliteApi(adapter.getToolDefinitions());
      const planFn = api.introspection["queryPlan"] as (...a: unknown[]) => Promise<{ success: boolean }>;
      const cmScalarPlan = await planFn("SELECT * FROM employees WHERE id = ? AND name = ?", 1, "Alice");
      expect(cmScalarPlan.success).toBe(true);

      const synthAutoCover = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT * FROM projects p JOIN (SELECT title, COUNT(*) AS cnt FROM projects GROUP BY title) sub ON p.title = sub.title",
      })) as {
        success: boolean;
        plan: { detail: string; scanType?: string; table?: string }[];
        analysis: { coveringIndexes: string[] };
      };
      expect(synthAutoCover.success).toBe(true);
      const subSearchStep = synthAutoCover.plan.find((p) => p.table === "sub" && /AUTOMATIC COVERING INDEX/i.test(p.detail));
      expect(subSearchStep?.scanType).toBe("covering_index");
      expect(synthAutoCover.analysis.coveringIndexes).not.toContain("sub");

      await adapter.executeWriteQuery(`CREATE TABLE "TABLE" (id INTEGER PRIMARY KEY, val TEXT)`);
      await adapter.executeWriteQuery(`CREATE INDEX "idx space name" ON "TABLE"(val)`);
      const upperKeywordTablePkPlan = (await tools.get("sqlite_query_plan")?.({
        sql: `SELECT * FROM "TABLE" WHERE id > 0`,
      })) as {
        success: boolean;
        plan: { scanType?: string; table?: string }[];
        analysis: { indexScans: string[]; fullScans: string[] };
      };
      expect(upperKeywordTablePkPlan.success).toBe(true);
      expect(upperKeywordTablePkPlan.plan[0]?.table).toBe("TABLE");
      expect(upperKeywordTablePkPlan.plan[0]?.scanType).toBe("search");
      expect(upperKeywordTablePkPlan.analysis.indexScans).toContain("TABLE");
      expect(upperKeywordTablePkPlan.analysis.fullScans).toEqual([]);

      const upperKeywordTableCoverPlan = (await tools.get("sqlite_query_plan")?.({
        sql: `SELECT val FROM "TABLE" INDEXED BY "idx space name" WHERE val = 'abc'`,
      })) as {
        success: boolean;
        plan: { scanType?: string; table?: string }[];
        analysis: { coveringIndexes: string[]; indexScans: string[] };
      };
      expect(upperKeywordTableCoverPlan.success).toBe(true);
      expect(upperKeywordTableCoverPlan.plan[0]?.table).toBe("TABLE");
      expect(upperKeywordTableCoverPlan.plan[0]?.scanType).toBe("covering_index");
      expect(upperKeywordTableCoverPlan.analysis.coveringIndexes).toContain("idx space name");
    });

    it("should expose MCP JSON Schema properties, handle undefined params, and remain idempotent after SDK pre-parse", async () => {
      expect(QueryPlanSchema._zod.def.type).toBe("object");
      const jsonSchema = z.toJSONSchema(QueryPlanSchema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(
        jsonSchema.properties !== undefined &&
          "sql" in jsonSchema.properties &&
          "query" in jsonSchema.properties &&
          "parameters" in jsonSchema.properties,
      ).toBe(true);

      const undefRes = (await tools.get("sqlite_query_plan")?.(undefined)) as {
        success: boolean;
        code?: string;
        error?: string;
      };
      expect(undefRes.success).toBe(false);
      expect(undefRes.code).toBe("VALIDATION_ERROR");
      expect(undefRes.error).toContain("sql");

      const preParsed = QueryPlanSchema.parse({
        query: "SELECT * FROM employees WHERE id = :id",
        parameters: { id: 1 },
      });
      const preParsedRes = (await tools.get("sqlite_query_plan")?.(preParsed)) as {
        success: boolean;
        analysis?: { indexScans: string[] };
      };
      expect(preParsedRes.success).toBe(true);
      expect(preParsedRes.analysis?.indexScans).toContain("employees");

      const bareSearchPlan = (await tools.get("sqlite_query_plan")?.({
        sql: "SELECT MAX(name) FROM employees WHERE dept_id = 1",
      })) as {
        success: boolean;
        plan: { detail: string; scanType?: string; table?: string }[];
        analysis: { indexScans: string[]; coveringIndexes: string[] };
      };
      expect(bareSearchPlan.success).toBe(true);
      expect(bareSearchPlan.plan[0]?.scanType).toBe("search");
      expect(bareSearchPlan.plan[0]?.table).toBe("employees");
      expect(bareSearchPlan.analysis.indexScans).toEqual([]);
      expect(bareSearchPlan.analysis.coveringIndexes).toEqual([]);
    });
  });
});
