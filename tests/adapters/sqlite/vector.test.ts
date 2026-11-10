/**
 * Vector Tools Tests
 *
 * Tests for SQLite vector similarity search tools.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";
import { createSqliteApi } from "../../../src/codemode/api.js";

describe("Vector Tools", () => {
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

  describe("sqlite_vector_create_table", () => {
    it("should create vector table", async () => {
      const result = await tools.get("sqlite_vector_create_table")?.({
        tableName: "embeddings",
        dimensions: 3,
      });

      expect(result).toHaveProperty("success", true);

      const tables = await adapter.listTables();
      expect(tables.map((t) => t.name)).toContain("embeddings");
    });
  });

  describe("sqlite_vector_store", () => {
    it("should store a vector", async () => {
      await adapter.executeWriteQuery(`
                CREATE TABLE vectors (id INTEGER PRIMARY KEY, embedding TEXT)
            `);

      const result = await tools.get("sqlite_vector_store")?.({
        table: "vectors",
        idColumn: "id",
        vectorColumn: "embedding",
        id: 1,
        vector: [0.1, 0.2, 0.3],
      });

      expect(result).toHaveProperty("success", true);
    });
  });

  describe("sqlite_vector_search", () => {
    it("should find similar vectors", async () => {
      await adapter.executeWriteQuery(`
                CREATE TABLE vectors (id INTEGER PRIMARY KEY, embedding TEXT, label TEXT)
            `);

      // Store some vectors
      await adapter.executeWriteQuery(`
                INSERT INTO vectors (embedding, label) VALUES
                ('[1.0, 0.0, 0.0]', 'x-axis'),
                ('[0.0, 1.0, 0.0]', 'y-axis'),
                ('[0.707, 0.707, 0.0]', 'xy-diagonal')
            `);

      // Search for vector similar to x-axis
      const result = (await tools.get("sqlite_vector_search")?.({
        table: "vectors",
        vectorColumn: "embedding",
        queryVector: [0.9, 0.1, 0.0],
        metric: "cosine",
        limit: 2,
      })) as { rows: { label: string; _similarity: number }[] };

      // x-axis should be most similar
      expect(result.rows[0]?.label).toBe("x-axis");
    });
  });

  describe("sqlite_vector_distance", () => {
    it("should calculate cosine distance", async () => {
      const result = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1, 0, 0],
        vector2: [1, 0, 0],
        metric: "cosine",
      })) as { distance: number };

      expect(result.distance).toBe(0); // Same vector = distance 0
    });

    it("should calculate euclidean distance", async () => {
      const result = (await tools.get("sqlite_vector_distance")?.({
        vector1: [0, 0],
        vector2: [3, 4],
        metric: "euclidean",
      })) as { distance: number };

      expect(result.distance).toBe(5); // 3-4-5 triangle
    });

    it("should handle large and subnormal numbers without overflow or underflow in cosine distance", async () => {
      const largeResult = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1e200, 1e200],
        vector2: [2e200, 2e200],
        metric: "cosine",
      })) as { distance: number };
      expect(largeResult.distance).toBeCloseTo(0, 10);

      const subnormalResult = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1e-200, 1e-200],
        vector2: [2e-200, 2e-200],
        metric: "cosine",
      })) as { distance: number };
      expect(subnormalResult.distance).toBeCloseTo(0, 10);
    });
  });

  describe("sqlite_vector_normalize", () => {
    it("should normalize a vector", async () => {
      const result = (await tools.get("sqlite_vector_normalize")?.({
        vector: [3, 4],
      })) as { normalized: number[] };

      expect(result.normalized[0]).toBeCloseTo(0.6, 5);
      expect(result.normalized[1]).toBeCloseTo(0.8, 5);
    });

    it("should support aliases, DataView/Float32Array inputs, -0 normalization, and extreme float magnitudes without overflow", async () => {
      const negZeroRes = (await tools.get("sqlite_vector_normalize")?.({
        embedding: [-0, 4],
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(negZeroRes.success).toBe(true);
      expect(Object.is(negZeroRes.normalized[0], -0)).toBe(false);
      expect(negZeroRes.normalized[0]).toBe(0);
      expect(negZeroRes.normalized[1]).toBe(1);
      expect(negZeroRes.originalMagnitude).toBe(4);

      const f32 = new Float32Array([3, 4]);
      const dvRes = (await tools.get("sqlite_vector_normalize")?.({
        data: new DataView(f32.buffer),
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(dvRes.success).toBe(true);
      expect(dvRes.normalized[0]).toBeCloseTo(0.6, 5);
      expect(dvRes.normalized[1]).toBeCloseTo(0.8, 5);

      const maxValRes = (await tools.get("sqlite_vector_normalize")?.({
        input: [Number.MAX_VALUE, Number.MAX_VALUE],
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude?: number;
      };
      expect(maxValRes.success).toBe(true);
      expect(maxValRes.normalized[0]).toBeCloseTo(Math.SQRT1_2, 5);
      expect(maxValRes.normalized[1]).toBeCloseTo(Math.SQRT1_2, 5);
      expect(maxValRes.originalMagnitude).toBeUndefined();

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const spreadQuotedRes = (await api.vector["normalize"]?.(
        '"3"',
        "'4'",
      )) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(spreadQuotedRes.success).toBe(true);
      expect(spreadQuotedRes.normalized[0]).toBeCloseTo(0.6, 5);
      expect(spreadQuotedRes.normalized[1]).toBeCloseTo(0.8, 5);
      expect(spreadQuotedRes.originalMagnitude).toBe(5);
    });
  });

  describe("sqlite_vector_dimensions hardening", () => {
    it("should support unquoted/quoted dotted tables, default vectorColumn, quoted/qualified vectorColumn, and mixed/empty dimension fallback", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "dims.vec_tbl",
        dimensions: 4,
        additionalColumns: [{ name: "my.emb", type: "ANY" }],
      });

      // Empty standard vector table with default vectorColumn ("vector") and unquoted dotted table name
      const defaultDims = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
      })) as { success: boolean; dimensions: number | null };
      expect(defaultDims.success).toBe(true);
      expect(defaultDims.dimensions).toBe(4);

      // Quoted dotted table and table-qualified column
      const quotedDims = (await tools.get("sqlite_vector_dimensions")?.({
        tableName: '"dims.vec_tbl"',
        embeddingColumn: '"dims.vec_tbl"."vector"',
      })) as { success: boolean; dimensions: number | null };
      expect(quotedDims.success).toBe(true);
      expect(quotedDims.dimensions).toBe(4);

      // Secondary custom column with no rows yet -> dimensions: null
      const emptyCustomDims = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
        vectorColumn: '"my.emb"',
      })) as { success: boolean; dimensions: number | null; message?: string };
      expect(emptyCustomDims.success).toBe(true);
      expect(emptyCustomDims.dimensions).toBeNull();

      // Store mixed dimensions in custom column (2D and 3D)
      await tools.get("sqlite_vector_batch_store")?.({
        table: "dims.vec_tbl",
        items: [
          { id: 1, vector: [1, 0, 0, 0], metadata: { "my.emb": "[1, 2]" } },
          { id: 2, vector: [0, 1, 0, 0], metadata: { "my.emb": "[1, 2, 3]" } },
        ],
      });

      const mixedCustomDims = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
        col: "my.emb",
      })) as { success: boolean; dimensions: number | null; message?: string };
      expect(mixedCustomDims.success).toBe(true);
      expect(mixedCustomDims.dimensions).toBeNull();
      expect(mixedCustomDims.message).toMatch(/mixed dimensions/i);

      // Reject wrong table-qualified column with COLUMN_NOT_FOUND and trailing-dot/empty column with INVALID_IDENTIFIER
      const wrongQual = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
        vectorColumn: "other_tbl.vector",
      })) as { success: boolean; code?: string };
      expect(wrongQual.success).toBe(false);
      expect(wrongQual.code).toBe("COLUMN_NOT_FOUND");

      const trailingDotCol = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
        vectorColumn: "other_tbl.",
      })) as { success: boolean; code?: string };
      expect(trailingDotCol.success).toBe(false);
      expect(trailingDotCol.code).toBe("INVALID_IDENTIFIER");

      const emptyCol = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dims.vec_tbl",
        vectorColumn: "   ",
      })) as { success: boolean; code?: string };
      expect(emptyCol.success).toBe(false);
      expect(emptyCol.code).toBe("INVALID_IDENTIFIER");

      // Should infer dimensions even when 55+ corrupt/empty-array/non-numeric-JSON/invalid-BLOB rows precede valid vectors
      await adapter.executeWriteQuery(
        `CREATE TABLE corrupt_prefix_vecs (id INTEGER PRIMARY KEY, vector ANY)`,
      );
      const corruptInserts = Array.from({ length: 20 }, (_, i) => `(${i + 1}, '[]')`)
        .concat(
          Array.from({ length: 20 }, (_, i) => `(${i + 21}, '["a", "b"]')`),
        )
        .concat(Array.from({ length: 20 }, (_, i) => `(${i + 41}, X'0102')`))
        .concat([`(61, '[10, 20, 30]')`])
        .join(",");
      await adapter.executeWriteQuery(
        `INSERT INTO corrupt_prefix_vecs (id, vector) VALUES ${corruptInserts}`,
      );
      const afterCorruptDims = (await tools.get("sqlite_vector_dimensions")?.({
        table: "corrupt_prefix_vecs",
      })) as { success: boolean; dimensions: number | null };
      expect(afterCorruptDims.success).toBe(true);
      expect(afterCorruptDims.dimensions).toBe(3);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const twoArgDotDims = (await api.vector["dimensions"]?.(
        "main",
        "dims.vec_tbl.vector",
      )) as { success: boolean; dimensions: number | null };
      expect(twoArgDotDims.success).toBe(true);
      expect(twoArgDotDims.dimensions).toBe(4);

      const missingColTwoArg = (await api.vector["dimensions"]?.(
        "main",
        "dims.vec_tbl.missing_col",
      )) as {
        success: boolean;
        code?: string;
        error?: string;
        details?: { resourceName?: string };
      };
      expect(missingColTwoArg.success).toBe(false);
      expect(missingColTwoArg.code).toBe("COLUMN_NOT_FOUND");
      expect(missingColTwoArg.error).toContain("table 'dims.vec_tbl'");
      expect(missingColTwoArg.details?.resourceName).toBe("missing_col");
    });
  });

  describe("sqlite_vector_distance hardening", () => {
    it("should return exact 2 for opposite vectors across dimensions, support extended metric/vector aliases, tuple and misordered Code Mode positional args, and reject sparse CSV strings", async () => {
      for (const n of [2, 7, 13, 19]) {
        const oppRes = (await tools.get("sqlite_vector_distance")?.({
          vector1: Array(n).fill(1),
          vector2: Array(n).fill(-1),
          metric: "cosine_distance",
        })) as { success: boolean; distance: number; metric: string };
        expect(oppRes.success).toBe(true);
        expect(oppRes.metric).toBe("cosine");
        expect(oppRes.distance).toBe(2);
      }

      const aliasRes = (await tools.get("sqlite_vector_distance")?.({
        first: new Int32Array([1, 2]),
        second: new Int32Array([3, 4]),
        distanceMetric: "dot_product",
      })) as { success: boolean; distance: number; metric: string };
      expect(aliasRes.success).toBe(true);
      expect(aliasRes.metric).toBe("dot");
      expect(aliasRes.distance).toBe(11);

      const tupleObjRes = (await tools.get("sqlite_vector_distance")?.({
        vectors: [
          [3, 4],
          [0, 0],
        ],
        similarityMetric: "l2_distance",
      })) as { success: boolean; distance: number; metric: string };
      expect(tupleObjRes.success).toBe(true);
      expect(tupleObjRes.metric).toBe("euclidean");
      expect(tupleObjRes.distance).toBe(5);

      const sparseCsvRes = (await tools.get("sqlite_vector_distance")?.({
        vector1: "1, , 2",
        vector2: [1, 2],
      })) as { success: boolean; code?: string };
      expect(sparseCsvRes.success).toBe(false);
      expect(sparseCsvRes.code).toBe("VALIDATION_ERROR");

      const emptyUint8Res = (await tools.get("sqlite_vector_distance")?.({
        vector1: new Uint8Array(0),
        vector2: [1, 2],
      })) as { success: boolean; error?: string; code?: string };
      expect(emptyUint8Res.success).toBe(false);
      expect(emptyUint8Res.code).toBe("VALIDATION_ERROR");
      expect(emptyUint8Res.error).toContain("expected array to have >=1 items");

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      const cmTuple = (await api.vector["distance"]?.(
        [
          [3, 4],
          [0, 0],
        ],
        "euclidean",
      )) as { success: boolean; distance: number; metric: string };
      expect(cmTuple.success).toBe(true);
      expect(cmTuple.metric).toBe("euclidean");
      expect(cmTuple.distance).toBe(5);

      const cmMetricFirst = (await api.vector["dist"]?.(
        "euclidean",
        [3, 4],
        [0, 0],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmMetricFirst.success).toBe(true);
      expect(cmMetricFirst.metric).toBe("euclidean");
      expect(cmMetricFirst.distance).toBe(5);

      const cmMetricMiddle = (await api.vector["vectorDistance"]?.(
        [3, 4],
        "dot",
        [1, 2],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmMetricMiddle.success).toBe(true);
      expect(cmMetricMiddle.metric).toBe("dot");
      expect(cmMetricMiddle.distance).toBe(11);

      const cmSetTuple = (await api.vector["distance"]?.(
        new Set([
          new Set([3, 4]),
          new Set([0, -1]),
        ]),
        '"euclidean distance"',
      )) as { success: boolean; distance: number; metric: string };
      expect(cmSetTuple.success).toBe(true);
      expect(cmSetTuple.metric).toBe("euclidean");
      expect(cmSetTuple.distance).toBeCloseTo(Math.sqrt(34));

      const cmJsonTuple = (await api.vector["distance"]?.(
        "[[3, 4], [0, 0]]",
        "'l2 norm'",
      )) as { success: boolean; distance: number; metric: string };
      expect(cmJsonTuple.success).toBe(true);
      expect(cmJsonTuple.metric).toBe("euclidean");
      expect(cmJsonTuple.distance).toBe(5);

      const cmObjPlusMetric = (await api.vector["distance"]?.(
        { a: [1, 2], b: [3, 4] },
        "dot product",
      )) as { success: boolean; distance: number; metric: string };
      expect(cmObjPlusMetric.success).toBe(true);
      expect(cmObjPlusMetric.metric).toBe("dot");
      expect(cmObjPlusMetric.distance).toBe(11);

      const cmMetricPlusTuple = (await api.vector["distance"]?.("euclidean", [
        [3, 4],
        [0, 0],
      ])) as { success: boolean; distance: number; metric: string };
      expect(cmMetricPlusTuple.success).toBe(true);
      expect(cmMetricPlusTuple.metric).toBe("euclidean");
      expect(cmMetricPlusTuple.distance).toBe(5);

      const cmMetricPlusObj = (await api.vector["distance"]?.("dot product", {
        a: [1, 2],
        b: [3, 4],
      })) as { success: boolean; distance: number; metric: string };
      expect(cmMetricPlusObj.success).toBe(true);
      expect(cmMetricPlusObj.metric).toBe("dot");
      expect(cmMetricPlusObj.distance).toBe(11);

      const cmMetricPlusPairObj = (await api.vector["distance"]?.("euclidean", {
        pair: [
          [3, 4],
          [0, 0],
        ],
      })) as { success: boolean; distance: number; metric: string };
      expect(cmMetricPlusPairObj.success).toBe(true);
      expect(cmMetricPlusPairObj.metric).toBe("euclidean");
      expect(cmMetricPlusPairObj.distance).toBe(5);

      const dotIntermediateOverflowCancel = (await api.vector["distance"]?.(
        [1e308, -1e308],
        [2, 2],
        "dot",
      )) as { success: boolean; distance: number; metric: string };
      expect(dotIntermediateOverflowCancel.success).toBe(true);
      expect(dotIntermediateOverflowCancel.distance).toBe(0);

      const dotPartialSumOverflow = (await api.vector["distance"]?.(
        [1e308, 1e308, -1e308],
        [1, 1, 1],
        "dot",
      )) as { success: boolean; distance: number; metric: string };
      expect(dotPartialSumOverflow.success).toBe(true);
      expect(dotPartialSumOverflow.distance).toBe(1e308);

      const dotScaledFinite = (await api.vector["distance"]?.(
        [1e200, 1e200, -1e200],
        [1e108, 1e108, 1e108],
        "dot",
      )) as { success: boolean; distance: number; metric: string };
      expect(dotScaledFinite.success).toBe(true);
      expect(dotScaledFinite.distance).toBeCloseTo(1e308, -295);

      const cmLeadingOptsVecs = (await api.vector["distance"]?.(
        { metric: "euclidean" },
        [0, 0],
        [3, 4],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmLeadingOptsVecs.success).toBe(true);
      expect(cmLeadingOptsVecs.distance).toBe(5);

      const cmMiddleOptsVecs = (await api.vector["distance"]?.(
        [0, 0],
        { metric: "euclidean" },
        [3, 4],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmMiddleOptsVecs.success).toBe(true);
      expect(cmMiddleOptsVecs.distance).toBe(5);

      const cmSingleArg3Elem = (await api.vector["distance"]?.([
        [3, 0],
        [0, 4],
        "euclidean",
      ])) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArg3Elem.success).toBe(true);
      expect(cmSingleArg3Elem.metric).toBe("euclidean");
      expect(cmSingleArg3Elem.distance).toBe(5);

      const cmSingleArg3ElemMetricFirst = (await api.vector["distance"]?.([
        "euclidean",
        [3, 0],
        [0, 4],
      ])) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArg3ElemMetricFirst.success).toBe(true);
      expect(cmSingleArg3ElemMetricFirst.metric).toBe("euclidean");
      expect(cmSingleArg3ElemMetricFirst.distance).toBe(5);

      const cmSingleArgPairAndMetric = (await api.vector["distance"]?.([
        [
          [3, 0],
          [0, 4],
        ],
        "euclidean",
      ])) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArgPairAndMetric.success).toBe(true);
      expect(cmSingleArgPairAndMetric.metric).toBe("euclidean");
      expect(cmSingleArgPairAndMetric.distance).toBe(5);

      const cmSingleArgOptsArr = (await api.vector["distance"]?.([
        { vector1: [3, 0], vector2: [0, 4], metric: "euclidean" },
      ])) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArgOptsArr.success).toBe(true);
      expect(cmSingleArgOptsArr.metric).toBe("euclidean");
      expect(cmSingleArgOptsArr.distance).toBe(5);

      const cmSingleArgOptsSet = (await api.vector["distance"]?.(
        new Set([{ vector1: [3, 0], vector2: [0, 4], metric: "euclidean" }]),
      )) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArgOptsSet.success).toBe(true);
      expect(cmSingleArgOptsSet.metric).toBe("euclidean");
      expect(cmSingleArgOptsSet.distance).toBe(5);

      const cmSingleArg3ElemSet = (await api.vector["distance"]?.(
        new Set([[3, 0], [0, 4], "euclidean"]),
      )) as { success: boolean; distance: number; metric: string };
      expect(cmSingleArg3ElemSet.success).toBe(true);
      expect(cmSingleArg3ElemSet.metric).toBe("euclidean");
      expect(cmSingleArg3ElemSet.distance).toBe(5);

      const cmWrappedVecArr = (await api.vector["distance"]?.(
        [[3, 0]],
        [[0, 4]],
        ["euclidean"],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmWrappedVecArr.success).toBe(true);
      expect(cmWrappedVecArr.metric).toBe("euclidean");
      expect(cmWrappedVecArr.distance).toBe(5);

      const cmMetricSetFirst = (await api.vector["distance"]?.(
        new Set(["l2_distance"]),
        [3, 0],
        [0, 4],
      )) as { success: boolean; distance: number; metric: string };
      expect(cmMetricSetFirst.success).toBe(true);
      expect(cmMetricSetFirst.metric).toBe("euclidean");
      expect(cmMetricSetFirst.distance).toBe(5);

      const cmNullPlaceholders = (await api.vector["distance"]?.(
        [[3, 0], [0, 4]],
        null,
        "euclidean",
      )) as { success: boolean; distance: number; metric: string };
      expect(cmNullPlaceholders.success).toBe(true);
      expect(cmNullPlaceholders.metric).toBe("euclidean");
      expect(cmNullPlaceholders.distance).toBe(5);

      const cmNormWrappedOpts = (await api.vector["normalize"]?.([
        { vector: [3, 4] },
      ])) as { success: boolean; normalized: number[] };
      expect(cmNormWrappedOpts.success).toBe(true);
      expect(cmNormWrappedOpts.normalized[0]).toBeCloseTo(0.6, 5);
      expect(cmNormWrappedOpts.normalized[1]).toBeCloseTo(0.8, 5);
    });
  });
});


