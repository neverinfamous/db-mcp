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

interface SchemaRiskTableEntry {
  name: string;
  rowCount: number;
  columnCount: number;
  indexCount: number;
  hasPrimaryKey: boolean;
  foreignKeyCount: number;
  unindexedForeignKeys: string[];
  riskScore: number;
  riskLevel: string;
  factors: {
    missingFkIndexes: number;
    wideTable: number;
    noPrimaryKey: number;
    largeUnindexed: number;
  };
  recommendations: string[];
}

interface SchemaRisksResponse {
  success: boolean;
  tables: SchemaRiskTableEntry[];
  highRiskCount: number;
  totalAnalyzed: number;
  summary: string;
  error?: string;
  code?: string;
}

interface BloatTableEntry {
  name: string;
  sizeBytes: number;
  pageCount: number;
  rowCount: number;
  pctOfTotal: number;
  riskScore: number;
  riskLevel: string;
  factors: {
    fragmentation: number;
    tableSizeImpact: number;
    autoVacuumStatus: number;
    journalMode: number;
  };
  recommendations: string[];
}

interface BloatResponse {
  success: boolean;
  database: {
    totalSizeBytes: number;
    pageSize: number;
    totalPages: number;
    freePages: number;
    fragmentationPct: number;
    journalMode: string;
    autoVacuum: string;
  };
  tables: BloatTableEntry[];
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
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE parent_composite (
        org_id INTEGER,
        dept_id INTEGER,
        name TEXT,
        PRIMARY KEY (org_id, dept_id)
      )
    `);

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
      await adapter.executeWriteQuery(`
        CREATE TABLE child_unindexed (
          id INTEGER PRIMARY KEY,
          org_id INTEGER,
          dept_id INTEGER,
          FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id)
        )
      `);

      // 2. Single-column index on leading FK column only (insufficient for 2-col FK)
      await adapter.executeWriteQuery(`
        CREATE TABLE child_half_indexed (
          id INTEGER PRIMARY KEY,
          org_id INTEGER,
          dept_id INTEGER,
          FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id)
        )
      `);
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_half_org ON child_half_indexed(org_id)",
      );

      // 3. Partial (WHERE) index on both FK columns (insufficient for general FK checks)
      await adapter.executeWriteQuery(`
        CREATE TABLE child_partial_idx (
          id INTEGER PRIMARY KEY,
          org_id INTEGER,
          dept_id INTEGER,
          FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id)
        )
      `);
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_partial_fk ON child_partial_idx(org_id, dept_id) WHERE org_id > 0",
      );

      // 4. Full non-partial composite index covering (org_id, dept_id)
      await adapter.executeWriteQuery(`
        CREATE TABLE child_covered_idx (
          id INTEGER PRIMARY KEY,
          org_id INTEGER,
          dept_id INTEGER,
          FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id)
        )
      `);
      await adapter.executeWriteQuery(
        "CREATE INDEX idx_full_fk ON child_covered_idx(org_id, dept_id)",
      );

      // 5. Composite PRIMARY KEY covering (org_id, dept_id) as leading prefix
      await adapter.executeWriteQuery(`
        CREATE TABLE child_covered_pk (
          org_id INTEGER,
          dept_id INTEGER,
          seq_no INTEGER,
          PRIMARY KEY (org_id, dept_id, seq_no),
          FOREIGN KEY (org_id, dept_id) REFERENCES parent_composite(org_id, dept_id)
        )
      `);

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
  });

  describe("sqlite_detect_bloat_risk", () => {
    it("should not be poisoned by a temp.dbstat table and should exclude _mcp_* tables", async () => {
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
    it("should support boolean and number positional arguments for detectSchemaRisks and detectBloatRisk", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE risky_nopk (a TEXT, b INTEGER)",
      );

      // Single boolean arg -> { includeZeroRisk: true }
      const risksBool = (await api.performance.detectSchemaRisks(
        true,
      )) as SchemaRisksResponse;
      expect(risksBool.success).toBe(true);
      expect(risksBool.tables.some((t) => t.riskScore === 0)).toBe(true);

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

      // Multi-arg (limit, includeZeroRisk, excludeSystemTables) for detectBloatRisk
      const bloatMulti = (await api.performance.detectBloatRisk(
        1,
        true,
        false,
      )) as BloatResponse;
      expect(bloatMulti.success).toBe(true);
      expect(bloatMulti.tables.length).toBe(1);
    });
  });
});
