/**
 * Performance Part 3 Tools Tests
 *
 * Tests for sqlite_detect_bloat_risk and sqlite_detect_schema_risks edge cases:
 * - Composite foreign key index prefix coverage vs partial-column indexes
 * - Partial (WHERE) index exclusion from foreign key coverage
 * - Internal _mcp_* metadata table and FTS/R-Tree shadow table exclusion
 * - Explicit index counting on user tables matching *_fts* patterns
 * - Generated columns and large-unindexed table recommendation alignment
 * - temp.dbstat shadowing protection and case-insensitive index joins
 * - Parameter aliases (maxTables, excludeSystem, includeZero) and coercion
 * - Code Mode positional argument disambiguation (number + booleans)
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { SqliteApi } from "../../../../src/codemode/api.js";

interface SchemaRisksResponse {
  success: boolean;
  tables: {
    name: string;
    rowCount: number;
    columnCount: number;
    indexCount: number;
    hasPrimaryKey: boolean;
    foreignKeyCount: number;
    unindexedForeignKeys: string[];
    riskScore: number;
    riskLevel: string;
    factors: Record<string, number>;
    recommendations: string[];
  }[];
  highRiskCount: number;
  totalAnalyzed: number;
  summary: string;
  error?: string;
  code?: string;
}

interface BloatResponse {
  success: boolean;
  database: Record<string, unknown>;
  tables: {
    name: string;
    sizeBytes: number;
    pageCount: number;
    rowCount: number;
    pctOfTotal: number;
    riskScore: number;
    riskLevel: string;
    factors: Record<string, number>;
    recommendations: string[];
  }[];
  highRiskCount: number;
  totalAnalyzed: number;
  summary: string;
  error?: string;
  code?: string;
}

describe("Performance Part 3 Tools", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;
  let api: SqliteApi;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE parent_composite (org_id INTEGER, dept_id INTEGER, name TEXT, PRIMARY KEY (org_id, dept_id))",
    );
    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };
    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
    api = new SqliteApi(toolDefs, context as never);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_detect_schema_risks", () => {
    it("should detect unindexed composite foreign keys and require full prefix coverage on non-partial indexes", async () => {
      // 1. Unindexed composite FK
      await adapter.executeWriteQuery(
        "CREATE TABLE child_unindexed (id INTEGER PRIMARY KEY, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      // 2. Single-column index on leading FK column only (insufficient for 2-col FK)
      await adapter.executeWriteQuery(
        "CREATE TABLE child_half_indexed (id INTEGER PRIMARY KEY, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_half_org ON child_half_indexed(org_id)",
      );
      // 3. Partial (WHERE) index on both FK columns (insufficient for general FK checks)
      await adapter.executeWriteQuery(
        "CREATE TABLE child_partial_idx (id INTEGER PRIMARY KEY, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_partial_fk ON child_partial_idx(org_id, dept_id) WHERE org_id > 0",
      );
      // 4. Full non-partial composite index covering (org_id, dept_id)
      await adapter.executeWriteQuery(
        "CREATE TABLE child_covered_idx (id INTEGER PRIMARY KEY, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_full_fk ON child_covered_idx(org_id, dept_id)",
      );
      // 5. Composite PRIMARY KEY covering (org_id, dept_id) as leading prefix
      await adapter.executeWriteQuery(
        "CREATE TABLE child_covered_pk (org_id INTEGER, dept_id INTEGER, seq_no INTEGER, PRIMARY KEY (org_id, dept_id, seq_no), FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );

      const res = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as SchemaRisksResponse;

      expect(res.success).toBe(true);

      const unindexed = res.tables.find((t) => t.name === "child_unindexed");
      expect(unindexed?.foreignKeyCount).toBe(1);
      expect(unindexed?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
      expect(unindexed?.factors.missingFkIndexes).toBe(21);

      const halfIndexed = res.tables.find((t) => t.name === "child_half_indexed");
      expect(halfIndexed?.foreignKeyCount).toBe(1);
      expect(halfIndexed?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
      expect(halfIndexed?.riskScore).toBe(21);

      const partialIdx = res.tables.find((t) => t.name === "child_partial_idx");
      expect(partialIdx?.foreignKeyCount).toBe(1);
      expect(partialIdx?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
      expect(partialIdx?.indexCount).toBe(1);

      const coveredIdx = res.tables.find((t) => t.name === "child_covered_idx");
      expect(coveredIdx?.foreignKeyCount).toBe(1);
      expect(coveredIdx?.unindexedForeignKeys).toEqual([]);
      expect(coveredIdx?.riskScore).toBe(0);

      const coveredPk = res.tables.find((t) => t.name === "child_covered_pk");
      expect(coveredPk?.foreignKeyCount).toBe(1);
      expect(coveredPk?.unindexedForeignKeys).toEqual([]);
      expect(coveredPk?.riskScore).toBe(0);
    });

    it("should exclude internal _mcp_* tables and count explicit indexes on user tables matching *_fts*", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE _mcp_migrations (id INTEGER PRIMARY KEY, version TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE audit_fts_logs (id INTEGER PRIMARY KEY, msg TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_audit_fts_msg ON audit_fts_logs(msg)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (srid INTEGER, auth_name TEXT)",
      );

      const resExcluded = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
        excludeSystemTables: true,
      })) as SchemaRisksResponse;

      expect(resExcluded.success).toBe(true);
      expect(resExcluded.tables.find((t) => t.name === "_mcp_migrations")).toBeUndefined();
      expect(resExcluded.tables.find((t) => t.name === "spatial_ref_sys")).toBeUndefined();

      const ftsNamed = resExcluded.tables.find((t) => t.name === "audit_fts_logs");
      expect(ftsNamed).toBeDefined();
      expect(ftsNamed?.indexCount).toBe(1);

      // Using excludeSystem alias = false includes SpatiaLite table but still excludes _mcp_migrations
      const resIncluded = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZero: true,
        excludeSystem: false,
      })) as SchemaRisksResponse;

      expect(resIncluded.success).toBe(true);
      expect(resIncluded.tables.find((t) => t.name === "_mcp_migrations")).toBeUndefined();
      expect(resIncluded.tables.find((t) => t.name === "spatial_ref_sys")).toBeDefined();
    });

    it("should align largeUnindexed recommendations with largeUnindexedScore > 0", async () => {
      // Table WITH primary key, 0 extra indexes, and 1100 rows -> largeUnindexedScore is 0
      await adapter.executeWriteQuery(
        "CREATE TABLE pk_medium_table (id INTEGER PRIMARY KEY, val TEXT)",
      );
      await adapter.executeWriteQuery(
        `WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 1100)
         INSERT INTO pk_medium_table (id, val) SELECT x, 'v' || x FROM seq`,
      );

      // Table WITHOUT primary key, 0 indexes, and 1100 rows -> largeUnindexedScore is 60
      await adapter.executeWriteQuery(
        "CREATE TABLE nopk_medium_table (id INTEGER, val TEXT)",
      );
      await adapter.executeWriteQuery(
        `WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 1100)
         INSERT INTO nopk_medium_table (id, val) SELECT x, 'v' || x FROM seq`,
      );

      const res = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as SchemaRisksResponse;

      expect(res.success).toBe(true);

      const pkMedium = res.tables.find((t) => t.name === "pk_medium_table");
      expect(pkMedium?.riskScore).toBe(0);
      expect(pkMedium?.recommendations).toEqual([]);

      const noPkMedium = res.tables.find((t) => t.name === "nopk_medium_table");
      expect(noPkMedium?.factors.largeUnindexed).toBe(15);
      expect(
        noPkMedium?.recommendations.some((r) => r.includes("1100 rows but no indexes")),
      ).toBe(true);
    });

    it("should not treat an expression-prefixed index as covering a foreign key column", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE child_expr_prefix (id INTEGER PRIMARY KEY, label TEXT, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_expr_first ON child_expr_prefix(lower(label), org_id, dept_id)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE child_col_prefix (id INTEGER PRIMARY KEY, label TEXT, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_col_first ON child_col_prefix(org_id, dept_id, lower(label))",
      );

      const res = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as SchemaRisksResponse;
      expect(res.success).toBe(true);
      const exprFirst = res.tables.find((t) => t.name === "child_expr_prefix");
      expect(exprFirst?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
      expect(exprFirst?.riskScore).toBeGreaterThan(0);
      const colFirst = res.tables.find((t) => t.name === "child_col_prefix");
      expect(colFirst?.unindexedForeignKeys).toEqual([]);
      expect(colFirst?.riskScore).toBe(0);
    });

    it("should not allow a temp table with the same name to shadow main table metadata or row counts", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE shadow_victim (id INTEGER PRIMARY KEY, org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO main.shadow_victim (id, org_id, dept_id) VALUES (1, null, null), (2, null, null)",
      );
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE shadow_victim (only_col TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.shadow_victim VALUES ('a'), ('b'), ('c'), ('d'), ('e')",
      );

      const res = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as SchemaRisksResponse;
      expect(res.success).toBe(true);
      const victim = res.tables.find((t) => t.name === "shadow_victim");
      expect(victim).toBeDefined();
      expect(victim?.rowCount).toBe(2);
      expect(victim?.columnCount).toBe(3);
      expect(victim?.hasPrimaryKey).toBe(true);
      expect(victim?.foreignKeyCount).toBe(1);
      expect(victim?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
    });

    it("should not falsely exclude regular B-tree tables whose DDL contains 'virtual table' in string literals or comments", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE btree_with_vtable_literal (note TEXT DEFAULT 'not a virtual table', org_id INTEGER, dept_id INTEGER, FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id))",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE real_vtable_fts USING fts5(content)",
      );

      const res = (await tools.get("sqlite_detect_schema_risks")?.({
        includeZeroRisk: true,
      })) as SchemaRisksResponse;
      expect(res.success).toBe(true);
      expect(res.tables.find((t) => t.name === "real_vtable_fts")).toBeUndefined();
      const btreeTbl = res.tables.find((t) => t.name === "btree_with_vtable_literal");
      expect(btreeTbl).toBeDefined();
      expect(btreeTbl?.hasPrimaryKey).toBe(false);
      expect(btreeTbl?.foreignKeyCount).toBe(1);
      expect(btreeTbl?.unindexedForeignKeys).toEqual(["org_id", "dept_id"]);
    });
  });

  describe("sqlite_detect_bloat_risk", () => {
    it("should not be poisoned by a temp.dbstat table or temp table row count shadowing and should exclude _mcp_* tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE _mcp_migrations (id INTEGER PRIMARY KEY, version TEXT)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE bloat_target (id INTEGER PRIMARY KEY, payload TEXT)",
      );
      await adapter.executeWriteQuery(
        'CREATE INDEX idx_bloat_payload ON "BLOAT_TARGET"(payload)',
      );
      await adapter.executeWriteQuery(
        "INSERT INTO bloat_target (payload) VALUES ('hello'), ('world')",
      );

      // Create a shadowing temp.bloat_target table with 5 rows
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE bloat_target (payload TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.bloat_target VALUES ('1'), ('2'), ('3'), ('4'), ('5')",
      );

      // Create a malicious/shadowing temp.dbstat table with bogus schema/values
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE dbstat (name TEXT, pgsize INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO temp.dbstat VALUES ('bloat_target', 999999999), ('fake_shadow_table', 999999999)",
      );

      const res = (await tools.get("sqlite_detect_bloat_risk")?.({
        includeZero: true,
        maxTables: 10,
      })) as BloatResponse;

      expect(res.success).toBe(true);
      expect(res.tables.find((t) => t.name === "_mcp_migrations")).toBeUndefined();
      expect(res.tables.find((t) => t.name === "fake_shadow_table")).toBeUndefined();

      const target = res.tables.find((t) => t.name === "bloat_target");
      expect(target).toBeDefined();
      expect(target?.rowCount).toBe(2);
      expect(target?.sizeBytes).toBeGreaterThan(0);
      expect(target?.sizeBytes).toBeLessThan(999999999);
      expect(target?.pctOfTotal).toBeLessThanOrEqual(100);
    });
  });

  describe("Code Mode positional arguments and aliases", () => {
    it("should support boolean, string-boolean, undefined placeholder, and number positional arguments for detectSchemaRisks and detectBloatRisk", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE risky_nopk (a TEXT, b INTEGER)",
      );

      // Single boolean arg -> { includeZeroRisk: true }
      const risksBool = (await api.performance.detectSchemaRisks(
        true,
      )) as SchemaRisksResponse;
      expect(risksBool.success).toBe(true);
      expect(risksBool.tables.some((t) => t.riskScore === 0)).toBe(true);

      // Single string-boolean arg -> { includeZeroRisk: "true" }
      const risksStrBool = (await api.performance.detectSchemaRisks(
        "true",
      )) as SchemaRisksResponse;
      expect(risksStrBool.success).toBe(true);
      expect(risksStrBool.tables.some((t) => t.riskScore === 0)).toBe(true);

      // Undefined first positional arg -> { includeZeroRisk: true }
      const risksUndefBool = (await api.performance.detectSchemaRisks(
        undefined,
        true,
      )) as SchemaRisksResponse;
      expect(risksUndefBool.success).toBe(true);
      expect(risksUndefBool.tables.some((t) => t.riskScore === 0)).toBe(true);

      // Multi-arg (limit, includeZeroRisk, excludeSystemTables) via alias
      const risksMulti = (await api.performance.schemaRisks(
        1,
        true,
        false,
      )) as SchemaRisksResponse;
      expect(risksMulti.success).toBe(true);
      expect(risksMulti.tables.length).toBe(1);

      // Single boolean arg for bloat -> { includeZeroRisk: true }
      const bloatBool = (await api.performance.bloat(true)) as BloatResponse;
      expect(bloatBool.success).toBe(true);
      expect(bloatBool.tables.length).toBeGreaterThan(0);

      // Single string-boolean arg for bloat -> { includeZeroRisk: "true" }
      const bloatStrBool = (await api.performance.detectBloatRisk(
        "true",
      )) as BloatResponse;
      expect(bloatStrBool.success).toBe(true);
      expect(bloatStrBool.tables.length).toBeGreaterThan(0);

      // Undefined first positional arg for bloat -> { includeZeroRisk: true }
      const bloatUndefBool = (await api.performance.detectBloatRisk(
        undefined,
        true,
      )) as BloatResponse;
      expect(bloatUndefBool.success).toBe(true);
      expect(bloatUndefBool.tables.length).toBeGreaterThan(0);

      // Multi-arg (limit, includeZeroRisk, excludeSystemTables) for detectBloatRisk
      const bloatMulti = (await api.performance.detectBloatRisk(
        1,
        true,
        false,
      )) as BloatResponse;
      expect(bloatMulti.success).toBe(true);
      expect(bloatMulti.tables.length).toBe(1);

      // Quoted string-boolean and quoted string-number positional args
      const bloatQuotedBool = (await api.performance.detectBloatRisk(
        '"true"',
      )) as BloatResponse;
      expect(bloatQuotedBool.success).toBe(true);
      expect(bloatQuotedBool.tables.length).toBeGreaterThan(0);

      const risksQuotedMulti = (await api.performance.detectSchemaRisks(
        '"true"',
        undefined,
        '"1"',
      )) as SchemaRisksResponse;
      expect(risksQuotedMulti.success).toBe(true);
      expect(risksQuotedMulti.tables.length).toBe(1);

      // Inverted includeSystemTables / includeSystem and maxResults / maxRows aliases
      await adapter.executeWriteQuery(
        "CREATE TABLE spatial_ref_sys (srid INTEGER, auth_name TEXT)",
      );
      const bloatIncSys = (await api.performance.detectBloatRisk({
        includeSystemTables: true,
        includeZeroRisk: '""',
        includeZero: true,
        limit: '""',
        maxResults: 2,
      })) as BloatResponse;
      expect(bloatIncSys.success).toBe(true);
      expect(bloatIncSys.totalAnalyzed).toBe(3);
      expect(bloatIncSys.tables.length).toBe(2);

      const risksIncSys = (await api.performance.detectSchemaRisks({
        includeSystem: true,
        includeZeroRisk: '""',
        includeZero: true,
        limit: '""',
        maxRows: 2,
      })) as SchemaRisksResponse;
      expect(risksIncSys.success).toBe(true);
      expect(risksIncSys.totalAnalyzed).toBe(3);
      expect(risksIncSys.tables.length).toBe(2);

      // Map, Set, Array, JSON string, "yes"/"no"/"on"/"off", and leading options object
      const bloatMap = (await api.performance.detectBloatRisk(
        new Map<string, unknown>([
          ["maxTables", 2],
          ["includeZeroRisk", "yes"],
          ["excludeSystemTables", "no"],
        ]),
      )) as BloatResponse;
      expect(bloatMap.success).toBe(true);
      expect(bloatMap.totalAnalyzed).toBe(3);
      expect(bloatMap.tables.length).toBe(2);

      const risksSet = (await api.performance.detectSchemaRisks(
        new Set([2, "on", "off"]),
      )) as SchemaRisksResponse;
      expect(risksSet.success).toBe(true);
      expect(risksSet.totalAnalyzed).toBe(3);
      expect(risksSet.tables.length).toBe(2);

      const bloatArr = (await api.performance.detectBloatRisk([
        "yes",
        2,
      ])) as BloatResponse;
      expect(bloatArr.success).toBe(true);
      expect(bloatArr.tables.length).toBe(2);

      const risksLeadingOpts = (await api.performance.detectSchemaRisks(
        { includeZeroRisk: new Set(["yes"]), includeSystemTables: [true] },
        2,
      )) as SchemaRisksResponse;
      expect(risksLeadingOpts.success).toBe(true);
      expect(risksLeadingOpts.totalAnalyzed).toBe(3);
      expect(risksLeadingOpts.tables.length).toBe(2);

      const bloatJsonStr = (await api.performance.detectBloatRisk(
        '{"max_results": 2, "include_zero_risk": "on", "exclude_system_tables": "off"}',
      )) as BloatResponse;
      expect(bloatJsonStr.success).toBe(true);
      expect(bloatJsonStr.totalAnalyzed).toBe(3);
      expect(bloatJsonStr.tables.length).toBe(2);
    });
  });
});
