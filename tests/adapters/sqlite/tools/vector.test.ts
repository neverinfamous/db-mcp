/**
 * Vector Tools Tests
 *
 * Tests for SQLite vector embedding tools:
 * create table, store, batch store, search, get, delete, count, stats,
 * dimensions, normalize, distance.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

describe("Vector Tools", () => {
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

  describe("sqlite_vector_create_table", () => {
    it("should create a vector table", async () => {
      const result = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "embeddings",
        dimensions: 3,
      })) as {
        success: boolean;
        message?: string;
      };

      expect(result.success).toBe(true);
    });

    it("should create with additional columns", async () => {
      const result = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "custom_embeddings",
        dimensions: 4,
        additionalColumns: [{ name: "label", type: "TEXT" }],
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_vector_store", () => {
    it("should store a vector", async () => {
      // First create the table
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "test_vectors",
        dimensions: 3,
      });

      const result = (await tools.get("sqlite_vector_store")?.({
        table: "test_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1.0, 2.0, 3.0],
      })) as {
        success: boolean;
      };

      expect(result.success).toBe(true);
    });
  });

  describe("sqlite_vector_batch_store", () => {
    it("should batch store vectors", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "batch_vectors",
        dimensions: 3,
      });

      const result = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1.0, 0.0, 0.0] },
          { id: 2, vector: [0.0, 1.0, 0.0] },
          { id: 3, vector: [0.0, 0.0, 1.0] },
        ],
      })) as {
        success: boolean;
        stored: number;
      };

      expect(result.success).toBe(true);
      expect(result.stored).toBe(3);
    });
  });

  describe("sqlite_vector_search", () => {
    it("should search for similar vectors", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "search_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_batch_store")?.({
        table: "search_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1.0, 0.0, 0.0] },
          { id: 2, vector: [0.9, 0.1, 0.0] },
          { id: 3, vector: [0.0, 1.0, 0.0] },
        ],
      });

      const result = (await tools.get("sqlite_vector_search")?.({
        table: "search_vectors",
        vectorColumn: "vector",
        queryVector: [1.0, 0.0, 0.0],
        limit: 2,
      })) as {
        success: boolean;
        count: number;
        rows: { id: number; _similarity: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(2);
    });
  });

  describe("sqlite_vector_get", () => {
    it("should get a vector by id", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "get_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_store")?.({
        table: "get_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1.0, 2.0, 3.0],
      });

      const result = (await tools.get("sqlite_vector_get")?.({
        table: "get_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
      })) as {
        success: boolean;
        vector: number[];
      };

      expect(result.success).toBe(true);
      expect(result.vector).toEqual([1.0, 2.0, 3.0]);
    });
  });

  describe("sqlite_vector_delete", () => {
    it("should delete vectors", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "del_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_store")?.({
        table: "del_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1.0, 2.0, 3.0],
      });

      const result = (await tools.get("sqlite_vector_delete")?.({
        table: "del_vectors",
        idColumn: "id",
        ids: [1],
      })) as {
        success: boolean;
        deleted: number;
      };

      expect(result.success).toBe(true);
      expect(result.deleted).toBe(1);
    });
  });

  describe("sqlite_vector_count", () => {
    it("should count vectors", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "count_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_batch_store")?.({
        table: "count_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1.0, 0.0, 0.0] },
          { id: 2, vector: [0.0, 1.0, 0.0] },
        ],
      });

      const result = (await tools.get("sqlite_vector_count")?.({
        table: "count_vectors",
      })) as {
        success: boolean;
        count: number;
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(2);
    });
  });

  describe("sqlite_vector_stats", () => {
    it("should return vector table stats", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "stats_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_store")?.({
        table: "stats_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1.0, 2.0, 3.0],
      });

      const result = (await tools.get("sqlite_vector_stats")?.({
        table: "stats_vectors",
        vectorColumn: "vector",
      })) as {
        success: boolean;
        sampleSize: number;
        dimensions: number;
      };

      expect(result.success).toBe(true);
      expect(result.sampleSize).toBe(1);
      expect(result.dimensions).toBe(3);
    });
  });

  describe("sqlite_vector_dimensions", () => {
    it("should return vector dimensions", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "dim_vectors",
        dimensions: 5,
      });

      await tools.get("sqlite_vector_store")?.({
        table: "dim_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1.0, 2.0, 3.0, 4.0, 5.0],
      });

      const result = (await tools.get("sqlite_vector_dimensions")?.({
        table: "dim_vectors",
        vectorColumn: "vector",
      })) as {
        success: boolean;
        dimensions: number;
      };

      expect(result.success).toBe(true);
      expect(result.dimensions).toBe(5);
    });
  });

  describe("sqlite_vector_normalize", () => {
    it("should normalize a vector", async () => {
      const result = (await tools.get("sqlite_vector_normalize")?.({
        vector: [3.0, 4.0, 0.0], // Length = 5
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };

      expect(result.success).toBe(true);
      expect(result.normalized[0]).toBeCloseTo(0.6);
      expect(result.normalized[1]).toBeCloseTo(0.8);
      expect(result.originalMagnitude).toBeCloseTo(5);
    });
  });

  describe("sqlite_vector_distance", () => {
    it("should calculate distance between two vectors", async () => {
      const result = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1.0, 0.0, 0.0],
        vector2: [0.0, 1.0, 0.0],
        metric: "euclidean",
      })) as {
        success: boolean;
        distance: number;
      };

      expect(result.success).toBe(true);
      expect(result.distance).toBeCloseTo(Math.sqrt(2), 3);
    });

    it("should calculate cosine distance", async () => {
      const result = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1.0, 0.0],
        vector2: [1.0, 0.0],
        metric: "cosine",
      })) as {
        success: boolean;
        distance: number;
      };

      expect(result.success).toBe(true);
      expect(result.distance).toBe(0); // Identical vectors = zero distance
    });

    it("should calculate dot product", async () => {
      const result = (await tools.get("sqlite_vector_distance")?.({
        vector1: [1.0, 2.0, 3.0],
        vector2: [4.0, 5.0, 6.0],
        metric: "dot",
      })) as {
        success: boolean;
        distance: number;
      };

      expect(result.success).toBe(true);
      expect(result.distance).toBeCloseTo(32); // 1*4 + 2*5 + 3*6 = 32
    });
  });

  describe("sqlite_vector_get edge cases", () => {
    it("should handle non-existent vector gracefully", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "edge_vectors",
        dimensions: 3,
      });

      const result = (await tools.get("sqlite_vector_get")?.({
        table: "edge_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        id: 999,
      })) as {
        success: boolean;
        vector: number[] | null;
      };

      // Either returns success with null vector or success:false
      expect(typeof result.success).toBe("boolean");
    });
  });

  describe("sqlite_vector_search metrics", () => {
    it("should search using euclidean distance", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "metric_vectors",
        dimensions: 3,
      });

      await tools.get("sqlite_vector_batch_store")?.({
        table: "metric_vectors",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1.0, 0.0, 0.0] },
          { id: 2, vector: [0.0, 1.0, 0.0] },
        ],
      });

      const result = (await tools.get("sqlite_vector_search")?.({
        table: "metric_vectors",
        vectorColumn: "vector",
        queryVector: [1.0, 0.0, 0.0],
        metric: "euclidean",
        limit: 1,
      })) as {
        success: boolean;
        count: number;
        rows: { id: number }[];
      };

      expect(result.success).toBe(true);
      expect(result.rows[0]?.id).toBe(1);
    });
  });

  describe("sqlite_vector_normalize edge cases", () => {
    it("should handle zero vector", async () => {
      const result = (await tools.get("sqlite_vector_normalize")?.({
        vector: [0.0, 0.0, 0.0],
      })) as {
        success: boolean;
        error?: string;
      };

      expect(result.success).toBe(false);
      expect(String(result.error)).toMatch(/zero vector/i);
    });
  });

  describe("sqlite_vector_create_table and sqlite_vector_store hardening", () => {
    it("should support lowercase idType, dotted table names, default idColumn/vectorColumn, and binary BLOB metadata on STRICT tables", async () => {
      const createRes = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "dot.vec_tbl",
        dimensions: 3,
        idType: "text",
        additionalColumns: [
          { name: "label", type: " TEXT " },
          { name: "raw_blob", type: "BLOB" },
        ],
      })) as { success: boolean };
      expect(createRes.success).toBe(true);

      const storeRes = (await tools.get("sqlite_vector_store")?.({
        table: "dot.vec_tbl",
        id: "doc_1",
        vector: [0.1, 0.2, 0.3],
        metadata: {
          label: "hello",
          raw_blob: new Uint8Array([1, 2, 3, 4]),
        },
      })) as { success: boolean; dimensions: number };
      expect(storeRes.success).toBe(true);
      expect(storeRes.dimensions).toBe(3);

      const getRes = (await tools.get("sqlite_vector_get")?.({
        table: '"dot.vec_tbl"',
        idColumn: "id",
        vectorColumn: "vector",
        id: "doc_1",
      })) as { success: boolean; metadata: Record<string, unknown> };
      expect(getRes.success).toBe(true);
      expect(getRes.metadata["label"]).toBe("hello");
    });

    it("should reject invalid additionalColumns, reserved prefixes, hex dimensions, and invalid metadata", async () => {
      const hexDims = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "hex_vecs",
        dimensions: "0x10",
      })) as { success: boolean };
      expect(hexDims.success).toBe(false);

      const mcpPrefix = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "_mcp_internal_vecs",
        dimensions: 3,
      })) as { success: boolean };
      expect(mcpPrefix.success).toBe(false);

      const quotedReserved = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "res_vecs",
        dimensions: 3,
        additionalColumns: [{ name: '"id"', type: "TEXT" }],
      })) as { success: boolean };
      expect(quotedReserved.success).toBe(false);

      const emptyType = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "empty_type_vecs",
        dimensions: 3,
        additionalColumns: [{ name: "col1", type: "   " }],
      })) as { success: boolean };
      expect(emptyType.success).toBe(false);

      await tools.get("sqlite_vector_create_table")?.({
        tableName: "meta_guard_vecs",
        dimensions: 3,
        additionalColumns: [{ name: "score", type: "REAL" }],
      });

      const nanMeta = (await tools.get("sqlite_vector_store")?.({
        table: "meta_guard_vecs",
        id: 1,
        vector: [0.1, 0.2, 0.3],
        metadata: { score: Number.NaN },
      })) as { success: boolean };
      expect(nanMeta.success).toBe(false);

      const versionMeta = (await tools.get("sqlite_vector_store")?.({
        table: "meta_guard_vecs",
        id: 1,
        vector: [0.1, 0.2, 0.3],
        metadata: { _version: 2 },
      })) as { success: boolean };
      expect(versionMeta.success).toBe(false);

      const quotedCoreMeta = (await tools.get("sqlite_vector_store")?.({
        table: "meta_guard_vecs",
        id: 1,
        vector: [0.1, 0.2, 0.3],
        metadata: { '"id"': 99 },
      })) as { success: boolean };
      expect(quotedCoreMeta.success).toBe(false);

      const hexVec = (await tools.get("sqlite_vector_store")?.({
        table: "meta_guard_vecs",
        id: 1,
        vector: ["0x10", "0.2", "0.3"],
      })) as { success: boolean };
      expect(hexVec.success).toBe(false);
    });
  });

  describe("sqlite_vector_batch_store and sqlite_vector_search hardening", () => {
    it("should support dotted tables, default columns, binary BLOB metadata, dotted returnColumns/conditions, maxDistance=0, and extreme floats", async () => {
      const createRes = (await tools.get("sqlite_vector_create_table")?.({
        tableName: "batch.vec_tbl",
        dimensions: 3,
        additionalColumns: [
          { name: "my.col", type: "TEXT" },
          { name: "raw_blob", type: "BLOB" },
          { name: "score", type: "REAL" },
        ],
      })) as { success: boolean };
      expect(createRes.success).toBe(true);

      const batchRes = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch.vec_tbl",
        items: [
          {
            id: 1,
            vector: [1, 0, 0],
            metadata: {
              "my.col": "dot_val_1",
              raw_blob: new Uint8Array([10, 20, 30]),
              score: 1.5,
              ignored: undefined,
            },
          },
          {
            id: 2,
            vec: [1e308, 0, 0],
            meta: {
              "my.col": "dot_val_2",
              score: 2.5,
            },
          },
        ],
      })) as { success: boolean; stored: number; dimensions: number };
      expect(batchRes.success).toBe(true);
      expect(batchRes.stored).toBe(2);
      expect(batchRes.dimensions).toBe(3);

      // Search with dotted table, omitted vectorColumn, dotted returnColumns, dotted condition, and maxDistance: 0
      const searchRes = (await tools.get("sqlite_vector_search")?.({
        table: "batch.vec_tbl",
        queryVector: [1, 0, 0],
        metric: "cosine",
        maxDistance: 0,
        returnColumns: ["id", "my.col", "raw_blob"],
        conditions: [{ column: "my.col", operator: "=", value: "dot_val_1" }],
      })) as {
        success: boolean;
        count: number;
        rows: Record<string, unknown>[];
      };
      expect(searchRes.success).toBe(true);
      expect(searchRes.count).toBe(1);
      expect(searchRes.rows[0]?.["id"]).toBe(1);
      expect(searchRes.rows[0]?.["my.col"]).toBe("dot_val_1");
      expect(searchRes.rows[0]?.["_distance"]).toBe(0);

      // Search with extreme floats (1e308) using dot product without overflowing to Infinity during rounding
      const extremeRes = (await tools.get("sqlite_vector_search")?.({
        table: "batch.vec_tbl",
        queryVector: [1.5, 0, 0],
        metric: "dot",
        limit: 2,
      })) as {
        success: boolean;
        count: number;
        rows: Record<string, unknown>[];
      };
      expect(extremeRes.success).toBe(true);
      expect(extremeRes.count).toBe(2);
      expect(Number.isFinite(extremeRes.rows[0]?.["_similarity"])).toBe(true);
      expect(Number.isFinite(extremeRes.rows[0]?.["_distance"])).toBe(true);
    });

    it("should reject invalid metadata and column conflicts in sqlite_vector_batch_store", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "batch_guard_vecs",
        dimensions: 3,
        additionalColumns: [{ name: "label", type: "TEXT" }],
      });

      const sameCols = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        idColumn: "id",
        vectorColumn: '"id"',
        items: [{ id: 1, vector: [1, 0, 0] }],
      })) as { success: boolean; code?: string };
      expect(sameCols.success).toBe(false);
      expect(sameCols.code).toBe("INVALID_IDENTIFIER");

      const versionMeta = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        items: [{ id: 1, vector: [1, 0, 0], metadata: { _version: 1 } }],
      })) as { success: boolean; code?: string };
      expect(versionMeta.success).toBe(false);
      expect(versionMeta.code).toBe("INVALID_METADATA");

      const quotedCoreMeta = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        items: [{ id: 1, vector: [1, 0, 0], metadata: { '"id"': 2 } }],
      })) as { success: boolean; code?: string };
      expect(quotedCoreMeta.success).toBe(false);
      expect(quotedCoreMeta.code).toBe("INVALID_METADATA");

      const dupMeta = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        items: [
          {
            id: 1,
            vector: [1, 0, 0],
            metadata: { label: "a", LABEL: "b" },
          },
        ],
      })) as { success: boolean; code?: string };
      expect(dupMeta.success).toBe(false);
      expect(dupMeta.code).toBe("INVALID_METADATA");

      const nanMeta = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        items: [
          {
            id: 1,
            vector: [1, 0, 0],
            metadata: { label: Number.NaN },
          },
        ],
      })) as { success: boolean; code?: string };
      expect(nanMeta.success).toBe(false);
      expect(nanMeta.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("sqlite_vector_get and sqlite_vector_delete hardening", () => {
    it("should support unquoted dotted tables, default idColumn/vectorColumn, qualified columns, and numeric-to-TEXT ID coercion", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "get_del.vec_tbl",
        dimensions: 3,
        idType: "TEXT",
        additionalColumns: [{ name: "label", type: "TEXT" }],
      });

      await tools.get("sqlite_vector_store")?.({
        table: "get_del.vec_tbl",
        id: "100",
        vector: [0.5, 0.5, 0.5],
        metadata: { label: "hundred" },
      });

      // Get with unquoted dotted table, omitted idColumn/vectorColumn, and numeric id: 100 on TEXT ID column
      const getRes = (await tools.get("sqlite_vector_get")?.({
        table: "get_del.vec_tbl",
        id: 100,
      })) as {
        success: boolean;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(getRes.success).toBe(true);
      expect(getRes.vector).toEqual([0.5, 0.5, 0.5]);
      expect(getRes.metadata["label"]).toBe("hundred");
      expect(getRes.metadata["vector"]).toBeUndefined();

      // Get with table-qualified column names and parameter aliases
      const getQualRes = (await tools.get("sqlite_vector_get")?.({
        tableName: "get_del.vec_tbl",
        idCol: '"get_del.vec_tbl".id',
        vectorCol: '"get_del.vec_tbl"."vector"',
        rowId: "100",
      })) as {
        success: boolean;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(getQualRes.success).toBe(true);
      expect(getQualRes.metadata["vector"]).toBeUndefined();

      // Reject same idColumn and vectorColumn in get
      const sameColGet = (await tools.get("sqlite_vector_get")?.({
        table: "get_del.vec_tbl",
        idColumn: "id",
        vectorColumn: '"id"',
        id: "100",
      })) as { success: boolean; code?: string };
      expect(sameColGet.success).toBe(false);
      expect(sameColGet.code).toBe("INVALID_IDENTIFIER");

      // Delete with unquoted dotted table, omitted idColumn, and numeric ids: [100] on TEXT ID column
      const delRes = (await tools.get("sqlite_vector_delete")?.({
        table: "get_del.vec_tbl",
        ids: [100],
      })) as { success: boolean; deleted: number };
      expect(delRes.success).toBe(true);
      expect(delRes.deleted).toBe(1);
    });
  });
});


