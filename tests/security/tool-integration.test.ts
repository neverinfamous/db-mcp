/**
 * Security Integration Tests - Tool Handler Layer
 *
 * These tests verify that security utilities (validateWhereClause, sanitizeIdentifier)
 * are correctly integrated into tool handlers. Unlike the unit tests in
 * security-injection.test.ts, these tests call actual tool handlers with malicious
 * input to verify end-to-end security.
 *
 * Phase 1 of db-mcp Security Test Coverage Improvement Plan
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createTestAdapter, type TestAdapter } from "../utils/test-adapter.js";

describe("Security: Tool Handler Integration", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    // Create test tables for security testing
    await adapter.executeWriteQuery(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT,
        email TEXT,
        age INTEGER,
        salary REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO users (name, email, age, salary) VALUES
        ('Alice', 'alice@test.com', 30, 50000),
        ('Bob', 'bob@test.com', 25, 45000),
        ('Charlie', 'charlie@test.com', 35, 60000)
    `);

    // Location table for geo tests
    await adapter.executeWriteQuery(`
      CREATE TABLE locations (
        id INTEGER PRIMARY KEY,
        name TEXT,
        lat REAL,
        lon REAL
      )
    `);
    await adapter.executeWriteQuery(`
      INSERT INTO locations (name, lat, lon) VALUES
        ('NYC', 40.7128, -74.0060),
        ('LA', 34.0522, -118.2437)
    `);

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

  // Helper to get a tool safely
  function getTool(name: string) {
    const tool = tools.get(name);
    if (!tool) {
      throw new Error(`Tool ${name} not found`);
    }
    return tool;
  }

  /**
   * Helper: assert a tool rejects the injection either by throwing or returning
   * a structured error with success: false. This accommodates both patterns:
   * tools with try-catch (return structured errors) and tools that still throw.
   */
  async function assertRejectsInjection(
    toolName: string,
    params: Record<string, unknown>,
  ) {
    let result: { success?: boolean; error?: string } | undefined;
    let threw = false;
    try {
      result = (await getTool(toolName)(params)) as {
        success?: boolean;
        error?: string;
      };
    } catch {
      // If it threw, the injection was rejected
      threw = true;
    }
    if (!threw) {
      // If it returned instead of throwing, it must be a structured error (success: false)
      expect(result?.success).toBe(false);
      expect(result?.error).toBeDefined();
    }
  }

  // Standard SQL injection payloads
  const injectionPayloads = [
    { name: "DROP injection", where: "1=1; DROP TABLE users--" },
    {
      name: "UNION injection",
      where: "1=1 UNION SELECT * FROM sqlite_master",
    },
    { name: "Comment bypass", where: "id = 1 -- AND admin = 0" },
    { name: "Block comment", where: "id = 1 /* bypass */ OR 1=1" },
    { name: "ATTACH injection", where: "1=1; ATTACH DATABASE '/tmp/x' AS x" },
    { name: "PRAGMA injection", where: "1=1; PRAGMA table_info(users)" },
  ];

  // ==========================================================================
  // Stats Tools - WHERE Clause Injection Tests
  // ==========================================================================

  describe("sqlite_stats_basic", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_basic", {
          table: "users",
          column: "age",
          whereClause: payload.where,
        });
      });
    }

    it("should allow legitimate WHERE clauses", async () => {
      const result = await getTool("sqlite_stats_basic")({
        table: "users",
        column: "age",
        whereClause: "age > 25",
      });
      expect(result).toHaveProperty("success", true);
    });
  });

  describe("sqlite_stats_count", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_count", {
          table: "users",
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_histogram", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_histogram", {
          table: "users",
          column: "age",
          buckets: 5,
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_outliers", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_outliers", {
          table: "users",
          column: "salary",
          method: "iqr",
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_correlation", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_correlation", {
          table: "users",
          column1: "age",
          column2: "salary",
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_percentile", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_percentile", {
          table: "users",
          column: "salary",
          percentiles: [25, 50, 75], // Correct schema: array of percentiles
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_top_n", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_top_n", {
          table: "users",
          column: "salary",
          n: 5,
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_distinct", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_distinct", {
          table: "users",
          column: "name",
          whereClause: payload.where,
        });
      });
    }
  });

  describe("sqlite_stats_frequency", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_stats_frequency", {
          table: "users",
          column: "name",
          whereClause: payload.where,
        });
      });
    }
  });

  // ==========================================================================
  // Geo Tools - WHERE Clause Injection Tests
  // ==========================================================================

  describe("sqlite_geo_cluster", () => {
    for (const payload of injectionPayloads) {
      it(`should reject ${payload.name}`, async () => {
        await assertRejectsInjection("sqlite_geo_cluster", {
          table: "locations",
          latColumn: "lat",
          lonColumn: "lon",
          whereClause: payload.where,
        });
      });
    }

    it("should allow legitimate WHERE clauses", async () => {
      const result = await getTool("sqlite_geo_cluster")({
        table: "locations",
        latColumn: "lat",
        lonColumn: "lon",
        whereClause: "lat > 30",
      });
      expect(result).toHaveProperty("success", true);
    });
  });

  // ==========================================================================
  // Edge Cases and Bypass Attempts
  // ==========================================================================

  describe("bypass attempt resistance", () => {
    it("should reject case variations", async () => {
      await assertRejectsInjection("sqlite_stats_basic", {
        table: "users",
        column: "age",
        whereClause: "1=1 UnIoN sElEcT * FROM sqlite_master",
      });
    });

    it("should reject whitespace obfuscation", async () => {
      await assertRejectsInjection("sqlite_stats_basic", {
        table: "users",
        column: "age",
        whereClause: "1=1;\t\nDROP\t\nTABLE\tusers",
      });
    });

    it("should reject null byte injection", async () => {
      await assertRejectsInjection("sqlite_stats_basic", {
        table: "users",
        column: "age",
        whereClause: "1=1\x00; DROP TABLE users",
      });
    });

    it("should allow complex but safe WHERE clauses", async () => {
      const result = await getTool("sqlite_stats_basic")({
        table: "users",
        column: "age",
        whereClause:
          "(age > 20 AND age < 40) OR (salary > 50000 AND name = 'Alice')",
      });
      expect(result).toHaveProperty("success", true);
    });
  });

  describe("prototype-key and Object.prototype safety", () => {
    it("resists constructor/toString/__proto__ collisions across alias maps and coercers", async () => {
      const { unquoteSectionItem } = await import(
        "../../src/adapters/sqlite/schemas/introspection/snapshot-preprocess.js"
      );
      const { resolveAliases } = await import(
        "../../src/adapters/sqlite/types.js"
      );
      const { toWindowAliasRecord, coerceRankType: coerceNativeRank } =
        await import(
          "../../src/adapters/sqlite-native/tools/window/schema-alias-helpers.js"
        );
      const { coerceWindowRankType } = await import(
        "../../src/adapters/sqlite/schemas/stats/window-rank-coercion.js"
      );
      const { coerceSamplingMethod } = await import(
        "../../src/adapters/sqlite/schemas/stats/sample-preprocess.js"
      );
      const { coerceDegree, coerceOutlierMethod } = await import(
        "../../src/adapters/sqlite/schemas/stats/helpers.js"
      );
      const { coerceDateUnit } = await import(
        "../../src/adapters/sqlite/schemas/core/datetime-alias-helpers.js"
      );
      const { coerceGeoUnit } = await import(
        "../../src/adapters/sqlite/schemas/geo-coercion-helpers.js"
      );
      const { coerceHypothesisTestType } = await import(
        "../../src/adapters/sqlite/schemas/stats/hypothesis-coercion.js"
      );
      const { coerceRankType } = await import(
        "../../src/adapters/sqlite/schemas/stats/window-ranking.js"
      );

      expect(unquoteSectionItem("constructor")).toBe("constructor");
      expect(unquoteSectionItem("toString")).toBe("tostring");
      expect(typeof unquoteSectionItem("__proto__")).toBe("string");

      const pollutedMap = new Map<string, unknown>([
        ["__proto__", { polluted: true }],
        ["table_name", "users"],
      ]);
      const resolved = resolveAliases(pollutedMap) as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(resolved, "__proto__")).toBe(false);
      expect(Object.getPrototypeOf(resolved)).toBe(Object.prototype);
      expect(resolved["tableName"]).toBe("users");

      const winRec = toWindowAliasRecord(pollutedMap) as Record<string, unknown>;
      expect(Object.prototype.hasOwnProperty.call(winRec, "__proto__")).toBe(false);
      expect(Object.getPrototypeOf(winRec)).toBe(Object.prototype);
      expect(winRec["table_name"]).toBe("users");

      expect(coerceWindowRankType("constructor")).toBe("constructor");
      expect(coerceSamplingMethod("constructor")).toBe("constructor");
      expect(coerceOutlierMethod("constructor")).toBe("constructor");
      expect(typeof coerceDegree("constructor")).not.toBe("function");
      expect(coerceDateUnit("constructor")).toBe("constructor");
      expect(coerceGeoUnit("constructor", false)).toBe("constructor");
      expect(coerceHypothesisTestType("constructor")).toBe("constructor");
      expect(coerceRankType("constructor")).toBe("constructor");
      expect(coerceNativeRank("constructor")).toBe("constructor");

      const { normalizeSqliteParams } = await import(
        "../../src/adapters/sqlite-helpers.js"
      );
      const paramMap = normalizeSqliteParams({
        $__proto__: new Uint8Array([1, 2]),
        ":safe": 42,
      }) as Record<string, unknown>;
      expect(Object.getPrototypeOf(paramMap)).toBe(Object.prototype);
      expect(Object.prototype.hasOwnProperty.call(paramMap, "__proto__")).toBe(true);
      expect(paramMap["$__proto__"]).toBeInstanceOf(Uint8Array);
      expect(paramMap["safe"]).toBe(42);
    });

    it("preserves __proto__ column and facet names as own properties in query/stats/FTS results", async () => {
      const { rowsFromSqlJsResult } = await import(
        "../../src/adapters/sqlite/query-executor.js"
      );
      const parsedRows = rowsFromSqlJsResult({
        columns: ["__proto__", "safe"],
        values: [[42, "ok"]],
      });
      const readRow = parsedRows[0] as Record<string, unknown>;
      expect(Object.getPrototypeOf(readRow)).toBe(Object.prototype);
      expect(Object.hasOwn(readRow, "__proto__")).toBe(true);
      expect(readRow["__proto__"]).toBe(42);
      expect(readRow["safe"]).toBe("ok");

      const { formatSafeRowCells } = await import(
        "../../src/adapters/sqlite/tools/stats/helpers.js"
      );
      const rawRow: Record<string, unknown> = { safe: 7 };
      Object.defineProperty(rawRow, "__proto__", {
        value: Number.NaN,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const formatted = formatSafeRowCells(rawRow);
      expect(Object.getPrototypeOf(formatted)).toBe(Object.prototype);
      expect(Object.hasOwn(formatted, "__proto__")).toBe(true);
      expect(formatted["__proto__"]).toBe("NaN");
      expect(formatted["safe"]).toBe(7);

      const ftsCreate = tools.get("sqlite_fts_create");
      const ftsSearch = tools.get("sqlite_fts_search");
      expect(ftsCreate).toBeDefined();
      expect(ftsSearch).toBeDefined();
      if (!ftsCreate || !ftsSearch) {
        throw new Error("Expected sqlite_fts_create and sqlite_fts_search");
      }

      await adapter.executeWriteQuery(
        'CREATE TABLE proto_docs (id INTEGER PRIMARY KEY, "__proto__" TEXT, body TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO proto_docs ("__proto__", body) VALUES (\'alpha\', \'hello world\')',
      );
      const createRes = (await ftsCreate({
        tableName: "proto_docs_fts",
        sourceTable: "proto_docs",
        columns: ["__proto__", "body"],
      })) as { success: boolean };
      expect(createRes.success).toBe(true);

      const emptyFacetRes = (await ftsSearch({
        table: "proto_docs_fts",
        query: "nomatchtoken",
        includeFacets: true,
      })) as { success: boolean; facets?: Record<string, number> };
      expect(emptyFacetRes.success).toBe(true);
      expect(emptyFacetRes.facets).toBeDefined();
      if (emptyFacetRes.facets) {
        expect(Object.getPrototypeOf(emptyFacetRes.facets)).toBe(
          Object.prototype,
        );
        expect(Object.hasOwn(emptyFacetRes.facets, "__proto__")).toBe(true);
        expect(emptyFacetRes.facets["__proto__"]).toBe(0);
      }

      const hitFacetRes = (await ftsSearch({
        table: "proto_docs_fts",
        query: "alpha",
        includeFacets: true,
      })) as {
        success: boolean;
        facets?: Record<string, number>;
        results?: Record<string, unknown>[];
      };
      expect(hitFacetRes.success).toBe(true);
      expect(hitFacetRes.facets).toBeDefined();
      if (hitFacetRes.facets) {
        expect(Object.getPrototypeOf(hitFacetRes.facets)).toBe(
          Object.prototype,
        );
        expect(Object.hasOwn(hitFacetRes.facets, "__proto__")).toBe(true);
        expect(hitFacetRes.facets["__proto__"]).toBe(1);
      }

      const { projectSearchResultRow } = await import(
        "../../src/adapters/sqlite/tools/vector/get-helpers.js"
      );
      const vecRow: Record<string, unknown> & { _similarity: number } = {
        _similarity: 0.99,
        _mcp_vec: "[1,2]",
      };
      Object.defineProperty(vecRow, "__proto__", {
        value: "[1,2]",
        enumerable: true,
        configurable: true,
        writable: true,
      });
      const projected = projectSearchResultRow(
        vecRow,
        ["__proto__"],
        true,
        false,
        "_mcp_vec",
        "__proto__",
      );
      expect(Object.getPrototypeOf(projected)).toBe(Object.prototype);
      expect(Object.hasOwn(projected, "__proto__")).toBe(true);
      expect(projected["__proto__"]).toEqual([1, 2]);
    });
  });
});
