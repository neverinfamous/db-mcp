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
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { parseVector } from "../../../../src/adapters/sqlite/tools/vector/helpers.js";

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
        code?: string;
        error?: string;
      };

      expect(result.success).toBe(false);
      expect(result.code).toBe("VECTOR_NOT_FOUND");
      expect(typeof result.error).toBe("string");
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

      const rowidMetaStore = (await tools.get("sqlite_vector_store")?.({
        table: "batch_guard_vecs",
        id: 1,
        vector: [1, 0, 0],
        metadata: { rowid: 999 },
      })) as { success: boolean; code?: string };
      expect(rowidMetaStore.success).toBe(false);
      expect(rowidMetaStore.code).toBe("INVALID_METADATA");

      const rowidMetaBatch = (await tools.get("sqlite_vector_batch_store")?.({
        table: "batch_guard_vecs",
        items: [{ id: 1, vector: [1, 0, 0], metadata: { _rowid_: 999 } }],
      })) as { success: boolean; code?: string };
      expect(rowidMetaBatch.success).toBe(false);
      expect(rowidMetaBatch.code).toBe("INVALID_METADATA");
    });

    it("fails closed with CONFLICT_ERROR when writing or deleting on OCC-versioned tables", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE occ_vecs (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER, _version INTEGER NOT NULL DEFAULT 1)",
      );
      await adapter.executeWriteQuery(
        `INSERT INTO occ_vecs (id, vector, dimensions, _version) VALUES (1, '[1,0,0]', 3, 2)`,
      );

      const storeRes = (await tools.get("sqlite_vector_store")?.({
        table: "occ_vecs",
        id: 1,
        vector: [0, 1, 0],
      })) as { success: boolean; code?: string };
      expect(storeRes.success).toBe(false);
      expect(storeRes.code).toBe("CONFLICT_ERROR");

      const batchRes = (await tools.get("sqlite_vector_batch_store")?.({
        table: "occ_vecs",
        items: [{ id: 1, vector: [0, 1, 0] }],
      })) as { success: boolean; code?: string };
      expect(batchRes.success).toBe(false);
      expect(batchRes.code).toBe("CONFLICT_ERROR");

      const delRes = (await tools.get("sqlite_vector_delete")?.({
        table: "occ_vecs",
        ids: [1],
      })) as { success: boolean; code?: string };
      expect(delRes.success).toBe(false);
      expect(delRes.code).toBe("CONFLICT_ERROR");

      const rowRes = await adapter.executeReadQuery(
        "SELECT id, vector, _version FROM occ_vecs WHERE id = 1",
      );
      expect(rowRes.rows).toEqual([{ id: 1, vector: "[1,0,0]", _version: 2 }]);
    });

    it("should preserve write order for duplicate IDs across metadata groups, support 3-part column identifiers, printable-ASCII Float32 buffers, and returnColumns/rowid/wildcard/aliases in search", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "order_vec_tbl",
        dimensions: 3,
        additionalColumns: [
          { name: "label", type: "TEXT" },
          { name: "score", type: "REAL" },
        ],
      });

      const f32Ascii = new Float32Array([0.65, 0.65, 0.65]);
      const u8Ascii = new Uint8Array(f32Ascii.buffer);

      // Item 0 (group ["label"]) -> Item 1 (group ["score"]) -> Item 2 (group ["label"])
      const batchRes = (await tools.get("sqlite_vector_batch_store")?.({
        table: "main.order_vec_tbl",
        idColumn: "main.order_vec_tbl.id",
        vectorColumn: "main.order_vec_tbl.vector",
        items: [
          {
            id: 1,
            vector: [1, 0, 0],
            metadata: { "main.order_vec_tbl.label": "first" },
          },
          {
            id: 1,
            vector: [0, 1, 0],
            metadata: { "main.order_vec_tbl.score": 10 },
          },
          {
            id: 1,
            vector: [0, 0, 1],
            metadata: { label: "third" },
          },
          {
            id: 2,
            vector: u8Ascii,
            metadata: { label: "ascii_float32", score: 20 },
          },
        ],
      })) as { success: boolean; stored: number };
      expect(batchRes.success).toBe(true);
      expect(batchRes.stored).toBe(4);

      const getId1 = (await tools.get("sqlite_vector_get")?.({
        table: "order_vec_tbl",
        id: 1,
      })) as {
        success: boolean;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(getId1.success).toBe(true);
      expect(getId1.vector).toEqual([0, 0, 1]);
      expect(getId1.metadata["label"]).toBe("third");
      expect(getId1.metadata["score"]).toBe(10);

      // Search with binary Uint8Array whose Float32 bytes are printable ASCII, 3-part columns, rowid/_rowid_/oid in returnColumns, and filter alias
      const searchRowid = (await tools.get("sqlite_vector_search")?.({
        table: "main.order_vec_tbl",
        vectorColumn: "main.order_vec_tbl.vector",
        queryVector: u8Ascii,
        returnColumns: [
          "rowid",
          "_rowid_",
          "oid",
          "main.order_vec_tbl.id",
          "main.order_vec_tbl.label",
        ],
        filter: { "main.order_vec_tbl.id": 2 },
      })) as {
        success: boolean;
        count: number;
        rows: Record<string, unknown>[];
      };
      expect(searchRowid.success).toBe(true);
      expect(searchRowid.count).toBe(1);
      expect(searchRowid.rows[0]?.["rowid"]).toBe(2);
      expect(searchRowid.rows[0]?.["_rowid_"]).toBe(2);
      expect(searchRowid.rows[0]?.["oid"]).toBe(2);
      expect(searchRowid.rows[0]?.["id"]).toBe(2);
      expect(searchRowid.rows[0]?.["label"]).toBe("ascii_float32");

      // Search with comma-separated returnColumns string and wildcard ["*"]
      const searchCsvCols = (await tools.get("sqlite_vector_search")?.({
        table: "order_vec_tbl",
        queryVector: [0, 0, 1],
        returnColumns: "id, label",
        limit: 1,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(searchCsvCols.success).toBe(true);
      expect(searchCsvCols.rows[0]?.["id"]).toBe(1);
      expect(searchCsvCols.rows[0]?.["label"]).toBe("third");
      expect(searchCsvCols.rows[0]?.["score"]).toBeUndefined();

      const searchStarCols = (await tools.get("sqlite_vector_search")?.({
        table: "order_vec_tbl",
        queryVector: [0, 0, 1],
        returnColumns: ["*", "rowid"],
        conditions: [{ column: "label", value: "third" }],
        limit: 1,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(searchStarCols.success).toBe(true);
      expect(searchStarCols.rows[0]?.["id"]).toBe(1);
      expect(searchStarCols.rows[0]?.["rowid"]).toBe(1);
      expect(searchStarCols.rows[0]?.["label"]).toBe("third");
      expect(searchStarCols.rows[0]?.["score"]).toBe(10);

      // Search with single condition object omitting operator and 64-bit integer ID preservation
      await tools.get("sqlite_vector_batch_store")?.({
        table: "order_vec_tbl",
        items: [
          {
            id: "9007199254740993",
            vector: [0, 1, 0],
            metadata: { label: "bigint_search", score: 99 },
          },
        ],
      });
      const searchBigInt = (await tools.get("sqlite_vector_search")?.({
        table: "order_vec_tbl",
        queryVector: [0, 1, 0],
        conditions: { column: "label", value: "bigint_search" },
        limit: 1,
      })) as {
        success: boolean;
        rows: Record<string, unknown>[];
      };
      expect(searchBigInt.success).toBe(true);
      expect(searchBigInt.rows[0]?.["id"]).toBe("9007199254740993");

      // Code Mode supports JS BigInt IDs in vector.batchStore
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const cmBigIntBatch = (await api.vector["batchStore"]?.("order_vec_tbl", [
        {
          id: 9007199254740994n,
          vector: [0, 1, 0],
          metadata: { label: "bigint_cm", score: 100 },
        },
      ])) as { success: boolean; stored: number };
      expect(cmBigIntBatch.success).toBe(true);
      expect(cmBigIntBatch.stored).toBe(1);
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

    it("should support string-to-number ID coercion on ANY columns, literal table-prefixed columns, nonexistent column validation, and Code Mode positional args", async () => {
      // 1. ANY PK table: numeric ID stored, queried/deleted via string ID, CSV IDs, and bracketed IDs
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "any_pk_vecs",
        dimensions: 2,
        idType: "ANY",
      });

      await tools.get("sqlite_vector_batch_store")?.({
        table: "any_pk_vecs",
        items: [
          { id: 200, vector: [1, 2] },
          { id: 300, vector: [3, 4] },
          { id: 400, vector: [5, 6] },
          { id: 500, vector: [7, 8] },
        ],
      });

      const getStrNum = (await tools.get("sqlite_vector_get")?.({
        table: "any_pk_vecs",
        id: "200",
      })) as { success: boolean; vector: number[] };
      expect(getStrNum.success).toBe(true);
      expect(getStrNum.vector).toEqual([1, 2]);

      const delStrNum = (await tools.get("sqlite_vector_delete")?.({
        table: "any_pk_vecs",
        ids: ["200"],
      })) as { success: boolean; deleted: number };
      expect(delStrNum.success).toBe(true);
      expect(delStrNum.deleted).toBe(1);

      const delCsv = (await tools.get("sqlite_vector_delete")?.({
        table: "any_pk_vecs",
        ids: "300, 400",
      })) as { success: boolean; deleted: number };
      expect(delCsv.success).toBe(true);
      expect(delCsv.deleted).toBe(2);

      const directBadBracket = (await tools.get("sqlite_vector_delete")?.({
        table: "any_pk_vecs",
        ids: "[500,]",
      })) as { success: boolean; code?: string };
      expect(directBadBracket.success).toBe(false);
      expect(directBadBracket.code).toBe("VALIDATION_ERROR");

      const cmApiForBracket = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const delBracket = (await cmApiForBracket.vector["delete"]?.(
        "any_pk_vecs",
        "[500,]",
      )) as { success: boolean; deleted: number };
      expect(delBracket.success).toBe(true);
      expect(delBracket.deleted).toBe(1);

      // 2. Nonexistent idColumn / vectorColumn validation (including on WASM sql.js)
      const badVecCol = (await tools.get("sqlite_vector_get")?.({
        table: "any_pk_vecs",
        vectorColumn: "nonexistent_vec",
        id: 999,
      })) as { success: boolean; code?: string; error?: string };
      expect(badVecCol.success).toBe(false);
      expect(badVecCol.code).toBe("VALIDATION_ERROR");
      expect(badVecCol.error).toContain("Available columns");

      const badIdColGet = (await tools.get("sqlite_vector_get")?.({
        table: "any_pk_vecs",
        idColumn: "nonexistent_id",
        id: 999,
      })) as { success: boolean; code?: string };
      expect(badIdColGet.success).toBe(false);
      expect(badIdColGet.code).toBe("COLUMN_NOT_FOUND");

      const badIdColDel = (await tools.get("sqlite_vector_delete")?.({
        table: "any_pk_vecs",
        idColumn: "nonexistent_id",
        ids: [999],
      })) as { success: boolean; code?: string };
      expect(badIdColDel.success).toBe(false);
      expect(badIdColDel.code).toBe("COLUMN_NOT_FOUND");

      // 3. Literal table-prefixed column names ("lit_col_tbl.id", "lit_col_tbl.vec")
      await adapter.executeQuery(
        'CREATE TABLE "lit_col_tbl" ("lit_col_tbl.id" INTEGER PRIMARY KEY, "lit_col_tbl.vec" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "lit_col_tbl" VALUES (1, \'[0.25, 0.75]\')',
      );

      const getLitCol = (await tools.get("sqlite_vector_get")?.({
        table: "lit_col_tbl",
        idColumn: "lit_col_tbl.id",
        vectorColumn: "lit_col_tbl.vec",
        id: 1,
      })) as { success: boolean; vector: number[] };
      expect(getLitCol.success).toBe(true);
      expect(getLitCol.vector).toEqual([0.25, 0.75]);

      const delLitCol = (await tools.get("sqlite_vector_delete")?.({
        table: "lit_col_tbl",
        idColumn: "lit_col_tbl.id",
        ids: [1],
      })) as { success: boolean; deleted: number };
      expect(delLitCol.success).toBe(true);
      expect(delLitCol.deleted).toBe(1);

      // 4. Code Mode positional disambiguation for vector.get and vector.delete
      await adapter.executeQuery(
        "CREATE TABLE cm_custom_vecs (doc_id INTEGER PRIMARY KEY, embedding TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO cm_custom_vecs VALUES (10, '[1, 0]'), (20, '[0, 1]'), (30, '[1, 1]')",
      );

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      const cmGet3Opts = (await api.vector["get"]?.(
        "cm_custom_vecs",
        "embedding",
        { idColumn: "doc_id", id: 10 },
      )) as { success: boolean; vector: number[] };
      expect(cmGet3Opts.success).toBe(true);
      expect(cmGet3Opts.vector).toEqual([1, 0]);

      const cmGet4Opts = (await api.vector["get"]?.(
        "cm_custom_vecs",
        "embedding",
        20,
        { idColumn: "doc_id" },
      )) as { success: boolean; vector: number[] };
      expect(cmGet4Opts.success).toBe(true);
      expect(cmGet4Opts.vector).toEqual([0, 1]);

      const cmDelColVariadic = (await api.vector["delete"]?.(
        "cm_custom_vecs",
        "doc_id",
        10,
        20,
      )) as { success: boolean; deleted: number };
      expect(cmDelColVariadic.success).toBe(true);
      expect(cmDelColVariadic.deleted).toBe(2);

      // 5. Code Mode positional vector.get with string IDs and non-heuristic custom column names
      await adapter.executeQuery(
        "CREATE TABLE cm_str_vecs (doc_id TEXT PRIMARY KEY, Embedding TEXT, features TEXT, vid INTEGER, vector TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO cm_str_vecs VALUES ('csv_row', '[1.25, 2.5]', '[9, 8]', 10, '[3, 4]')",
      );

      // 4-arg (table, idColumn, stringId, vectorColumn)
      const cmGet4StrMid = (await api.vector["get"]?.(
        "cm_str_vecs",
        "doc_id",
        "csv_row",
        "Embedding",
      )) as { success: boolean; id: string; vector: number[] };
      expect(cmGet4StrMid.success).toBe(true);
      expect(cmGet4StrMid.id).toBe("csv_row");
      expect(cmGet4StrMid.vector).toEqual([1.25, 2.5]);

      // 4-arg (table, stringId, idColumn, vectorColumn)
      const cmGet4StrFirst = (await api.vector["get"]?.(
        "cm_str_vecs",
        "csv_row",
        "doc_id",
        "Embedding",
      )) as { success: boolean; id: string; vector: number[] };
      expect(cmGet4StrFirst.success).toBe(true);
      expect(cmGet4StrFirst.id).toBe("csv_row");
      expect(cmGet4StrFirst.vector).toEqual([1.25, 2.5]);

      // 4-arg with non-heuristic vectorColumn ("features") and string ID in position 2
      const cmGet4CustomCols = (await api.vector["get"]?.(
        "cm_str_vecs",
        "doc_id",
        "csv_row",
        "features",
      )) as { success: boolean; id: string; vector: number[] };
      expect(cmGet4CustomCols.success).toBe(true);
      expect(cmGet4CustomCols.id).toBe("csv_row");
      expect(cmGet4CustomCols.vector).toEqual([9, 8]);

      // 3-arg (table, nonHeuristicIdColumn, numericId) where table has default "vector" column
      const cmGet3CustomIdCol = (await api.vector["get"]?.(
        "cm_str_vecs",
        "vid",
        10,
      )) as { success: boolean; id: number; vector: number[] };
      expect(cmGet3CustomIdCol.success).toBe(true);
      expect(cmGet3CustomIdCol.id).toBe(10);
      expect(cmGet3CustomIdCol.vector).toEqual([3, 4]);
    });
  });

  describe("sqlite_vector_count and sqlite_vector_stats hardening", () => {
    it("should support unquoted dotted tables, dotted/quoted/qualified vectorColumn, default vectorColumn in stats, and WHERE conditions", async () => {
      await tools.get("sqlite_vector_create_table")?.({
        tableName: "count_stats.vec_tbl",
        dimensions: 3,
        additionalColumns: [
          { name: "my.vec", type: "ANY" },
          { name: "category", type: "TEXT" },
        ],
      });

      await tools.get("sqlite_vector_batch_store")?.({
        table: "count_stats.vec_tbl",
        items: [
          {
            id: 1,
            vector: [3, 4, 0],
            metadata: { "my.vec": "[1, 0, 0]", category: "A" },
          },
          {
            id: 2,
            vector: [0, 6, 8],
            metadata: { "my.vec": "[0, 1, 0, 0]", category: "B" },
          },
          {
            id: 3,
            vector: [0, 0, 5],
            metadata: { "my.vec": '{"not": "an_array"}', category: "A" },
          },
        ],
      });

      // Count with unquoted dotted table and WHERE conditions
      const countCond = (await tools.get("sqlite_vector_count")?.({
        table: "count_stats.vec_tbl",
        conditions: [{ column: "category", operator: "=", value: "A" }],
      })) as { success: boolean; count: number };
      expect(countCond.success).toBe(true);
      expect(countCond.count).toBe(2);

      // Count on custom dotted vectorColumn (ignores JSON object row 3)
      const countCustomVec = (await tools.get("sqlite_vector_count")?.({
        table: "count_stats.vec_tbl",
        vectorColumn: '"count_stats.vec_tbl"."my.vec"',
      })) as { success: boolean; count: number };
      expect(countCustomVec.success).toBe(true);
      expect(countCustomVec.count).toBe(2);

      // Count on custom dotted vectorColumn filtered by 4 dimensions
      const countCustomDims = (await tools.get("sqlite_vector_count")?.({
        table: "count_stats.vec_tbl",
        vectorColumn: "my.vec",
        dimensions: 4,
      })) as { success: boolean; count: number };
      expect(countCustomDims.success).toBe(true);
      expect(countCustomDims.count).toBe(1);

      // Stats with omitted vectorColumn (defaults to 'vector') and unquoted dotted table
      const statsDefault = (await tools.get("sqlite_vector_stats")?.({
        table: "count_stats.vec_tbl",
      })) as {
        success: boolean;
        sampleSize: number;
        dimensions: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(statsDefault.success).toBe(true);
      expect(statsDefault.sampleSize).toBe(3);
      expect(statsDefault.dimensions).toBe(3);
      expect(statsDefault.magnitudeStats.min).toBeCloseTo(5);
      expect(statsDefault.magnitudeStats.max).toBeCloseTo(10);

      // Stats on secondary column with mixed dimensions (3D and 4D) -> dimensions is undefined
      const statsMixed = (await tools.get("sqlite_vector_stats")?.({
        table: "count_stats.vec_tbl",
        vectorColumn: '"my.vec"',
      })) as {
        success: boolean;
        sampleSize: number;
        dimensions?: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(statsMixed.success).toBe(true);
      expect(statsMixed.sampleSize).toBe(2);
      expect(statsMixed.dimensions).toBeUndefined();
      expect(statsMixed.magnitudeStats.min).toBeCloseTo(1);
      expect(statsMixed.magnitudeStats.max).toBeCloseTo(1);
    });

    it("should return TABLE_NOT_FOUND for nonexistent table with dimensions filter, and INVALID_IDENTIFIER for empty/whitespace identifiers", async () => {
      const missingTblDims = (await tools.get("sqlite_vector_count")?.({
        table: "nonexistent_vec_table_xyz",
        dimensions: 3,
      })) as { success: boolean; code?: string };
      expect(missingTblDims.success).toBe(false);
      expect(missingTblDims.code).toBe("TABLE_NOT_FOUND");

      const emptyVecCol = (await tools.get("sqlite_vector_count")?.({
        table: "nonexistent_vec_table_xyz",
        vectorColumn: "",
      })) as { success: boolean; code?: string };
      expect(emptyVecCol.success).toBe(false);
      expect(emptyVecCol.code).toBe("INVALID_IDENTIFIER");

      const wsTblStats = (await tools.get("sqlite_vector_stats")?.({
        table: "   ",
      })) as { success: boolean; code?: string };
      expect(wsTblStats.success).toBe(false);
      expect(wsTblStats.code).toBe("INVALID_IDENTIFIER");
    });

    it("should exclude JSONB non-array objects and invalid binary BLOBs, support leading-dot tables, and filter dimensions on 'vector' column when vectorColumn is omitted", async () => {
      // Create a leading-dot table via raw SQL containing JSONB objects, NaN/Infinity Float32 blobs, ASCII text blobs, and valid vectors
      await adapter.executeQuery(
        'CREATE TABLE ".lead_vec" (id INTEGER PRIMARY KEY, vector ANY, dimensions INTEGER, category TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_vec" (id, vector, dimensions, category) VALUES ' +
          "(1, '[3, 4, 0]', 3, 'valid_json'), " +
          "(2, jsonb('[0, 6, 8, 0]'), NULL, 'valid_jsonb_array'), " +
          "(3, jsonb('{\"a\": 1234}'), NULL, 'jsonb_object'), " +
          "(4, CAST('not_a_vector' AS BLOB), NULL, 'ascii_blob')",
      );

      const nanBuf = new Uint8Array(new Float32Array([Number.NaN, 1, 2]).buffer);
      const infBuf = new Uint8Array(
        new Float32Array([Number.POSITIVE_INFINITY, 1, 2]).buffer,
      );
      const validBuf = new Uint8Array(new Float32Array([1, 2, 2]).buffer);
      await adapter.executeWriteQuery(
        'INSERT INTO ".lead_vec" (id, vector, dimensions, category) VALUES (?, ?, NULL, ?), (?, ?, NULL, ?), (?, ?, 3, ?)',
        [5, nanBuf, "nan_blob", 6, infBuf, "inf_blob", 7, validBuf, "valid_blob"],
      );

      // Total valid vectors in ".lead_vec" should be 3 (ids 1, 2, 7)
      const countAll = (await tools.get("sqlite_vector_count")?.({
        table: ".lead_vec",
        vectorColumn: "vector",
      })) as { success: boolean; count: number };
      expect(countAll.success).toBe(true);
      expect(countAll.count).toBe(3);

      // Dimensions filter with omitted vectorColumn should inspect `vector` column when `dimensions IS NULL` (id 2 is 4D)
      const count4D = (await tools.get("sqlite_vector_count")?.({
        table: ".lead_vec",
        dimensions: 4,
      })) as { success: boolean; count: number };
      expect(count4D.success).toBe(true);
      expect(count4D.count).toBe(1);

      const count3D = (await tools.get("sqlite_vector_count")?.({
        table: ".lead_vec",
        dimensions: 3,
      })) as { success: boolean; count: number };
      expect(count3D.success).toBe(true);
      expect(count3D.count).toBe(2);

      // Stats on ".lead_vec" should sample only the 3 valid vectors and support condition/filter/where aliases
      const statsAll = (await tools.get("sqlite_vector_stats")?.({
        table: ".lead_vec",
      })) as {
        success: boolean;
        sampleSize: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(statsAll.success).toBe(true);
      expect(statsAll.sampleSize).toBe(3);
      expect(statsAll.magnitudeStats.min).toBeCloseTo(3);
      expect(statsAll.magnitudeStats.max).toBeCloseTo(10);

      const statsFiltered = (await tools.get("sqlite_vector_stats")?.({
        table: ".lead_vec",
        where: "category = 'valid_blob'",
      })) as {
        success: boolean;
        sampleSize: number;
        dimensions: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(statsFiltered.success).toBe(true);
      expect(statsFiltered.sampleSize).toBe(1);
      expect(statsFiltered.dimensions).toBe(3);
      expect(statsFiltered.magnitudeStats.avg).toBeCloseTo(3);

      // Test Code Mode positional disambiguation for vector.count and vector.stats
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const cmCountWhere = (await api.vector["count"]?.(
        ".lead_vec",
        "category = 'valid_json'",
      )) as { success: boolean; count: number };
      expect(cmCountWhere.success).toBe(true);
      expect(cmCountWhere.count).toBe(1);

      const cmCountObj = (await api.vector["count"]?.(".lead_vec", {
        category: "valid_blob",
      })) as { success: boolean; count: number };
      expect(cmCountObj.success).toBe(true);
      expect(cmCountObj.count).toBe(1);

      const cmCount4Args = (await api.vector["count"]?.(
        ".lead_vec",
        3,
        "vector",
        "id = 1",
      )) as { success: boolean; count: number };
      expect(cmCount4Args.success).toBe(true);
      expect(cmCount4Args.count).toBe(1);

      const cmStatsWhere = (await api.vector["stats"]?.(
        ".lead_vec",
        "vector",
        "id = 1",
      )) as { success: boolean; sampleSize: number };
      expect(cmStatsWhere.success).toBe(true);
      expect(cmStatsWhere.sampleSize).toBe(1);

      const cmStats4Args = (await api.vector["stats"]?.(
        ".lead_vec",
        "vector",
        10,
        { category: "valid_blob" },
      )) as { success: boolean; sampleSize: number };
      expect(cmStats4Args.success).toBe(true);
      expect(cmStats4Args.sampleSize).toBe(1);
    });

    it("should resolve literal table-prefixed columns, reject nonexistent columns on WASM DQS, and exclude corrupt vectors with default dimensions", async () => {
      await adapter.executeQuery(
        'CREATE TABLE "lit_vec_tbl" (id INTEGER PRIMARY KEY, "lit_vec_tbl.vec" TEXT, "lit_vec_tbl.cat" TEXT)',
      );
      await adapter.executeWriteQuery(
        'INSERT INTO "lit_vec_tbl" VALUES (1, \'[3, 4, 0]\', \'a\'), (2, \'[0, 6, 8]\', \'b\')',
      );

      // Literal table-prefixed vectorColumn and conditions in count, stats, dimensions, and search
      const litCount = (await tools.get("sqlite_vector_count")?.({
        table: "lit_vec_tbl",
        vectorColumn: "lit_vec_tbl.vec",
        conditions: [{ column: "lit_vec_tbl.cat", operator: "=", value: "a" }],
      })) as { success: boolean; count: number };
      expect(litCount.success).toBe(true);
      expect(litCount.count).toBe(1);

      const litStats = (await tools.get("sqlite_vector_stats")?.({
        table: "lit_vec_tbl",
        vectorColumn: '"lit_vec_tbl.vec"',
        conditions: [{ column: "lit_vec_tbl.cat", operator: "=", value: "b" }],
      })) as {
        success: boolean;
        sampleSize: number;
        dimensions: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(litStats.success).toBe(true);
      expect(litStats.sampleSize).toBe(1);
      expect(litStats.dimensions).toBe(3);
      expect(litStats.magnitudeStats.avg).toBeCloseTo(10);

      const litDims = (await tools.get("sqlite_vector_dimensions")?.({
        table: "lit_vec_tbl",
        vectorColumn: "lit_vec_tbl.vec",
      })) as { success: boolean; dimensions: number };
      expect(litDims.success).toBe(true);
      expect(litDims.dimensions).toBe(3);

      const litSearch = (await tools.get("sqlite_vector_search")?.({
        table: "lit_vec_tbl",
        vectorColumn: "lit_vec_tbl.vec",
        queryVector: [3, 4, 0],
        returnColumns: ["id", "lit_vec_tbl.cat"],
        conditions: [{ column: "lit_vec_tbl.cat", operator: "=", value: "a" }],
      })) as { success: boolean; count: number; rows: Record<string, unknown>[] };
      expect(litSearch.success).toBe(true);
      expect(litSearch.count).toBe(1);
      expect(litSearch.rows[0]?.["lit_vec_tbl.cat"]).toBe("a");

      // Nonexistent vectorColumn and condition columns must return COLUMN_NOT_FOUND even on sql.js WASM (SQLITE_DQS)
      const badVecColCount = (await tools.get("sqlite_vector_count")?.({
        table: "lit_vec_tbl",
        vectorColumn: "nonexistent_col",
      })) as { success: boolean; code?: string };
      expect(badVecColCount.success).toBe(false);
      expect(badVecColCount.code).toBe("COLUMN_NOT_FOUND");

      const badCondColCount = (await tools.get("sqlite_vector_count")?.({
        table: "lit_vec_tbl",
        conditions: [{ column: "nonexistent_cond", operator: "=", value: "a" }],
      })) as { success: boolean; code?: string };
      expect(badCondColCount.success).toBe(false);
      expect(badCondColCount.code).toBe("COLUMN_NOT_FOUND");

      const badVecColStats = (await tools.get("sqlite_vector_stats")?.({
        table: "lit_vec_tbl",
        vectorColumn: "nonexistent_col",
      })) as { success: boolean; code?: string };
      expect(badVecColStats.success).toBe(false);
      expect(badVecColStats.code).toBe("COLUMN_NOT_FOUND");

      // Corrupt vectors that still have non-null dimensions = 3 (e.g. from DEFAULT 3) must be excluded when filtering by dimensions
      await adapter.executeQuery(
        'CREATE TABLE "corrupt_default_dims" (id INTEGER PRIMARY KEY, vector ANY, dimensions INTEGER DEFAULT 3)',
      );
      const nanBlob = new Uint8Array(new Float32Array([Number.NaN, 1, 2]).buffer);
      await adapter.executeWriteQuery(
        'INSERT INTO "corrupt_default_dims" (id, vector, dimensions) VALUES (1, \'[1, 2, 3]\', 3), (2, \'[]\', 3), (3, \'not_json\', 3), (4, \'[1, "bad", 3]\', 3), (5, \'{"a":1}\', 3), (6, ?, 3)',
        [nanBlob],
      );

      const corruptDimCount = (await tools.get("sqlite_vector_count")?.({
        table: "corrupt_default_dims",
        dimensions: 3,
      })) as { success: boolean; count: number };
      expect(corruptDimCount.success).toBe(true);
      expect(corruptDimCount.count).toBe(1);
    });
  });

  describe("sqlite_vector_dimensions and sqlite_vector_normalize hardening", () => {
    it("should normalize integer TypedArrays as numeric arrays instead of raw Float32 bytes, and support Code Mode variadic normalize(x, y)", async () => {
      const i32Res = (await tools.get("sqlite_vector_normalize")?.({
        vector: new Int32Array([3, 4]),
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(i32Res.success).toBe(true);
      expect(i32Res.originalMagnitude).toBe(5);
      expect(i32Res.normalized[0]).toBeCloseTo(0.6);
      expect(i32Res.normalized[1]).toBeCloseTo(0.8);

      const i16Res = (await tools.get("sqlite_vector_normalize")?.({
        vector: new Int16Array([3, 4, 0]),
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(i16Res.success).toBe(true);
      expect(i16Res.originalMagnitude).toBe(5);
      expect(i16Res.normalized[0]).toBeCloseTo(0.6);
      expect(i16Res.normalized[1]).toBeCloseTo(0.8);
      expect(i16Res.normalized[2]).toBe(0);

      const i8Res = (await tools.get("sqlite_vector_normalize")?.({
        vector: new Int8Array([-6, 8]),
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(i8Res.success).toBe(true);
      expect(i8Res.originalMagnitude).toBe(10);
      expect(i8Res.normalized[0]).toBeCloseTo(-0.6);
      expect(i8Res.normalized[1]).toBeCloseTo(0.8);

      const u8cRes = (await tools.get("sqlite_vector_normalize")?.({
        vector: new Uint8ClampedArray([0, 5]),
      })) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(u8cRes.success).toBe(true);
      expect(u8cRes.originalMagnitude).toBe(5);
      expect(u8cRes.normalized[0]).toBe(0);
      expect(u8cRes.normalized[1]).toBe(1);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const cmNorm = (await api.vector["normalize"]?.(3, 4)) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(cmNorm.success).toBe(true);
      expect(cmNorm.originalMagnitude).toBe(5);
      expect(cmNorm.normalized).toEqual([0.6, 0.8]);
    });

    it("should detect dimensions on VIRTUAL/STORED generated columns, ignore corrupt rows with non-null dimensions column, and support whitespace-padded qualified columns and Code Mode 3-arg dimensions", async () => {
      await adapter.executeQuery(
        "CREATE TABLE gen_vec_tbl (id INTEGER PRIMARY KEY, raw_vec TEXT, gen_vec TEXT GENERATED ALWAYS AS (raw_vec) VIRTUAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO gen_vec_tbl (id, raw_vec) VALUES (1, '[0.1, 0.2, 0.3, 0.4]')",
      );

      const genDimRes = (await tools.get("sqlite_vector_dimensions")?.({
        table: "gen_vec_tbl",
        vectorColumn: "gen_vec",
      })) as { success: boolean; dimensions: number | null };
      expect(genDimRes.success).toBe(true);
      expect(genDimRes.dimensions).toBe(4);

      const wsQualDimRes = (await tools.get("sqlite_vector_dimensions")?.({
        table: "gen_vec_tbl",
        vectorColumn: '  "gen_vec_tbl"."gen_vec"  ',
      })) as { success: boolean; dimensions: number | null };
      expect(wsQualDimRes.success).toBe(true);
      expect(wsQualDimRes.dimensions).toBe(4);

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);
      const cmDim3Args = (await api.vector["dimensions"]?.(
        "main",
        "gen_vec_tbl",
        "gen_vec",
      )) as { success: boolean; dimensions: number | null };
      expect(cmDim3Args.success).toBe(true);
      expect(cmDim3Args.dimensions).toBe(4);

      await adapter.executeQuery(
        "CREATE TABLE corrupt_only_dims (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO corrupt_only_dims (id, vector, dimensions) VALUES (1, 'not_a_vector', 3), (2, '[]', 3)",
      );

      const corruptDimsRes = (await tools.get("sqlite_vector_dimensions")?.({
        table: "corrupt_only_dims",
        vectorColumn: "vector",
      })) as { success: boolean; dimensions: number | null; message?: string };
      expect(corruptDimsRes.success).toBe(true);
      expect(corruptDimsRes.dimensions).toBeNull();
    });
  });

  describe("sqlite_vector_create_table and sqlite_vector_store hardening", () => {
    it("should support shorthand additionalColumns formats, validate existing table columns, and handle Code Mode createTable positional variants", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. Shorthand additionalColumns: string specs, single column object, column map object, fields alias, and null defaults
      const strColsRes = (await api.vector["createTable"]?.({
        table: "vec_shorthand_str",
        dims: 3,
        idType: null,
        fields: ["title TEXT", "score REAL", "tag"],
      })) as { success: boolean; sql?: string };
      expect(strColsRes.success).toBe(true);
      expect(strColsRes.sql).toContain('"title" TEXT');
      expect(strColsRes.sql).toContain('"score" REAL');
      expect(strColsRes.sql).toContain('"tag" TEXT');

      const singleColRes = (await api.vector["createTable"]?.(
        "vec_shorthand_single",
        "TEXT",
        2,
        { column: "category", dataType: "TEXT" },
      )) as { success: boolean; sql?: string };
      expect(singleColRes.success).toBe(true);
      expect(singleColRes.sql).toContain("id TEXT PRIMARY KEY");
      expect(singleColRes.sql).toContain('"category" TEXT');

      const mapColRes = (await api.vector["createTable"]?.(
        "vec_shorthand_map",
        2,
        { author: "TEXT", count: "INTEGER" },
        "ANY",
      )) as { success: boolean; sql?: string };
      expect(mapColRes.success).toBe(true);
      expect(mapColRes.sql).toContain('"author" TEXT');
      expect(mapColRes.sql).toContain('"count" INTEGER');

      // 2. Existing table missing requested additionalColumns or missing id/vector even when dimensions column matches
      const missingAddColRes = (await api.vector["createTable"]?.({
        tableName: "vec_shorthand_str",
        dimensions: 3,
        additionalColumns: [{ name: "missing_col", type: "TEXT" }],
      })) as { success: boolean; error?: string };
      expect(missingAddColRes.success).toBe(false);
      expect(missingAddColRes.error).toContain("missing_col");

      await adapter.executeQuery(
        "CREATE TABLE fake_vec_with_dims (other_id INTEGER PRIMARY KEY, dimensions INTEGER DEFAULT 3)",
      );
      const fakeVecRes = (await api.vector["createTable"]?.({
        tableName: "fake_vec_with_dims",
        dimensions: 3,
      })) as { success: boolean; error?: string };
      expect(fakeVecRes.success).toBe(false);
      expect(fakeVecRes.error).toContain("not a valid vector table");
    });

    it("should resolve literal table-prefixed columns, fallback on non-unique idColumn, and support Code Mode store trailing options", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. Literal table-prefixed columns in store and batchStore
      await adapter.executeQuery(
        'CREATE TABLE "lit_store_tbl" ("lit_store_tbl.id" INTEGER PRIMARY KEY, "lit_store_tbl.vec" TEXT, "lit_store_tbl.meta" TEXT)',
      );
      const litStoreRes = (await api.vector["store"]?.(
        "lit_store_tbl",
        1n,
        [0.5, 0.5],
        {
          idColumn: "lit_store_tbl.id",
          vectorColumn: "lit_store_tbl.vec",
          metadata: { "lit_store_tbl.meta": "first" },
        },
      )) as { success: boolean; id: number; dimensions: number };
      expect(litStoreRes.success).toBe(true);
      expect(litStoreRes.id).toBe(1);

      const litBatchRes = (await api.vector["batchStore"]?.({
        table: "lit_store_tbl",
        idColumn: "lit_store_tbl.id",
        vectorColumn: "lit_store_tbl.vec",
        items: [
          {
            id: 2n,
            vector: [0.1, 0.9],
            metadata: { "lit_store_tbl.meta": "second" },
          },
        ],
      })) as { success: boolean; stored: number };
      expect(litBatchRes.success).toBe(true);
      expect(litBatchRes.stored).toBe(1);

      const litGet = (await api.vector["get"]?.("lit_store_tbl", 1, {
        idColumn: "lit_store_tbl.id",
        vectorColumn: "lit_store_tbl.vec",
      })) as {
        success: boolean;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(litGet.success).toBe(true);
      expect(litGet.vector).toEqual([0.5, 0.5]);
      expect(litGet.metadata["lit_store_tbl.meta"]).toBe("first");

      // 2. Custom table with non-unique idColumn fallback for store and batchStore
      await adapter.executeQuery(
        "CREATE TABLE custom_nonunique_vec (doc_id INTEGER, emb TEXT, dimensions INTEGER DEFAULT 2, tag TEXT)",
      );
      const nonUniqueInsert = (await api.vector["store"]?.(
        "custom_nonunique_vec",
        10,
        [1, 2],
        {
          idColumn: "doc_id",
          vectorColumn: "emb",
          meta: { tag: "v1" },
        },
      )) as { success: boolean };
      expect(nonUniqueInsert.success).toBe(true);

      const nonUniqueUpdate = (await api.vector["store"]?.(
        "custom_nonunique_vec",
        10,
        [3, 4],
        "doc_id",
        "emb",
        { tag: "v2" },
      )) as { success: boolean };
      expect(nonUniqueUpdate.success).toBe(true);

      const nonUniqueBatch = (await api.vector["batchStore"]?.({
        table: "custom_nonunique_vec",
        idColumn: "doc_id",
        vectorColumn: "emb",
        items: [
          { id: 10, vector: [5, 6], metadata: { tag: "v3" } },
          { id: 20, vector: [7, 8], metadata: { tag: "new" } },
        ],
      })) as { success: boolean; stored: number };
      expect(nonUniqueBatch.success).toBe(true);
      expect(nonUniqueBatch.stored).toBe(2);

      const rows = await adapter.executeReadQuery(
        "SELECT doc_id, emb, tag FROM custom_nonunique_vec ORDER BY doc_id",
      );
      expect(rows.rows).toEqual([
        { doc_id: 10, emb: "[5,6]", tag: "v3" },
        { doc_id: 20, emb: "[7,8]", tag: "new" },
      ]);

      // 3. Invalid Date in metadata should return VALIDATION_ERROR in store
      const badDateStore = (await api.vector["store"]?.(
        "custom_nonunique_vec",
        30,
        [1, 1],
        {
          idColumn: "doc_id",
          vectorColumn: "emb",
          metadata: { tag: new Date("invalid-date") },
        },
      )) as { success: boolean; code?: string };
      expect(badDateStore.success).toBe(false);
      expect(badDateStore.code).toBe("VALIDATION_ERROR");
    });

    it("should preserve 64-bit integer ID precision and support BigInt/aliases in sqlite_vector_get and sqlite_vector_delete", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. INTEGER PRIMARY KEY table with adjacent >53-bit integers (2^53 and 2^53 + 1)
      await adapter.executeQuery(
        "CREATE TABLE vec_int64_pk (id INTEGER PRIMARY KEY, vector TEXT, big_meta INTEGER)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_int64_pk VALUES (9007199254740992, '[1, 0]', 9007199254740992), (9007199254740993, '[0, 1]', 9007199254740995)",
      );

      const getInt64 = (await api.vector["get"]?.({
        table_name: "vec_int64_pk",
        row_id: 9007199254740993n,
        id_column: null,
        vector_column: null,
      })) as {
        success: boolean;
        id: string | number;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(getInt64.success).toBe(true);
      expect(getInt64.id).toBe("9007199254740993");
      expect(getInt64.vector).toEqual([0, 1]);
      expect(getInt64.metadata["id"]).toBe("9007199254740993");
      expect(getInt64.metadata["big_meta"]).toBe("9007199254740995");

      // Delete only 9007199254740993 via JSON array string; 9007199254740992 must remain
      const delInt64 = (await api.vector["delete"]?.({
        table_name: "vec_int64_pk",
        row_ids: "[9007199254740993]",
        id_column: null,
      })) as { success: boolean; deleted: number };
      expect(delInt64.success).toBe(true);
      expect(delInt64.deleted).toBe(1);

      const remainingInt64 = await adapter.executeReadQuery(
        "SELECT CAST(id AS TEXT) AS id_str FROM vec_int64_pk",
      );
      expect(remainingInt64.rows).toEqual([{ id_str: "9007199254740992" }]);

      // 2. ANY PRIMARY KEY table with integer-stored >53-bit IDs
      await adapter.executeQuery(
        "CREATE TABLE vec_any64_pk (doc_id ANY PRIMARY KEY, vector TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_any64_pk VALUES (9007199254740992, '[1, 0]'), (9007199254740993, '[0, 1]')",
      );

      const getAny64 = (await api.vector["get"]?.("vec_any64_pk", 9007199254740993n, {
        idColumn: "doc_id",
      })) as { success: boolean; vector: number[]; metadata: Record<string, unknown> };
      expect(getAny64.success).toBe(true);
      expect(getAny64.vector).toEqual([0, 1]);
      expect(getAny64.metadata["doc_id"]).toBe("9007199254740993");

      const delAny64 = (await api.vector["delete"]?.(
        "vec_any64_pk",
        9007199254740993n,
        { idColumn: "doc_id" },
      )) as { success: boolean; deleted: number };
      expect(delAny64.success).toBe(true);
      expect(delAny64.deleted).toBe(1);

      const remainingAny64 = await adapter.executeReadQuery(
        "SELECT CAST(doc_id AS TEXT) AS id_str FROM vec_any64_pk",
      );
      expect(remainingAny64.rows).toEqual([{ id_str: "9007199254740992" }]);

      // 3. Code Mode vector.delete with multiple string IDs and trailing { idColumn }
      await adapter.executeWriteQuery(
        "INSERT INTO vec_any64_pk VALUES ('str_a', '[1, 1]'), ('str_b', '[2, 2]')",
      );
      const delMultiStrOpts = (await api.vector["delete"]?.(
        "vec_any64_pk",
        "str_a",
        "str_b",
        { idColumn: "doc_id" },
      )) as { success: boolean; deleted: number };
      expect(delMultiStrOpts.success).toBe(true);
      expect(delMultiStrOpts.deleted).toBe(2);

      // 4. Out-of-range >64-bit BigInt rejected with VALIDATION_ERROR, nonexistent dotted table returns TABLE_NOT_FOUND
      const outOfRangeGet = (await api.vector["get"]?.(
        "vec_int64_pk",
        999999999999999999999n,
      )) as { success: boolean; code?: string };
      expect(outOfRangeGet.success).toBe(false);
      expect(outOfRangeGet.code).toBe("VALIDATION_ERROR");

      const missingDottedGet = (await api.vector["get"]?.(
        "nonexistent_schema.missing_tbl",
        1,
      )) as { success: boolean; code?: string };
      expect(missingDottedGet.success).toBe(false);
      expect(missingDottedGet.code).toBe("TABLE_NOT_FOUND");
    });

    it("should handle null optional fields, schema scoping, positional undefined/null disambiguation, small sampleSize past NaN BLOBs, and stale default dimensions", async () => {
      await adapter.executeQuery(
        "CREATE TABLE vec_adv_p4 (id INTEGER PRIMARY KEY, vector ANY, dimensions INTEGER DEFAULT 3, category TEXT)",
      );
      const nanBuf = new Uint8Array(new Float32Array([Number.NaN, 1, 2]).buffer);
      const infBuf = new Uint8Array(
        new Float32Array([Number.POSITIVE_INFINITY, 1, 2]).buffer,
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_adv_p4 (id, vector, dimensions, category) VALUES (?, ?, 3, 'nan'), (?, ?, 3, 'inf'), (3, '[3, 4, 0]', 3, 'valid3'), (4, '[1, 2, 2, 4]', 3, 'stale_dim4')",
        [1, nanBuf, 2, infBuf],
      );

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. Null optional fields in count and stats
      const nullCount = (await api.vector["count"]?.({
        table: "vec_adv_p4",
        vectorColumn: null,
        dimensions: null,
        conditions: null,
        whereClause: null,
      })) as { success: boolean; count: number };
      expect(nullCount.success).toBe(true);
      expect(nullCount.count).toBe(4);

      const nullStats = (await api.vector["stats"]?.({
        table: "vec_adv_p4",
        vectorColumn: null,
        sampleSize: null,
        conditions: null,
        whereClause: null,
      })) as { success: boolean; sampleSize: number };
      expect(nullStats.success).toBe(true);
      expect(nullStats.sampleSize).toBe(1);

      // 2. Small sampleSize=1 skips leading NaN/Infinity BLOBs and finds valid vector
      const smallSampleStats = (await api.vector["stats"]?.({
        table: "vec_adv_p4",
        sampleSize: 1,
      })) as {
        success: boolean;
        sampleSize: number;
        magnitudeStats: { min: number; max: number; avg: number };
      };
      expect(smallSampleStats.success).toBe(true);
      expect(smallSampleStats.sampleSize).toBe(1);
      expect(smallSampleStats.magnitudeStats.avg).toBeCloseTo(5);

      // 3. Stale default dimensions=3 on 4D vector is still counted when filtering by dimensions=4
      const staleDim4Count = (await api.vector["count"]?.({
        table: "vec_adv_p4",
        dimensions: 4,
      })) as { success: boolean; count: number };
      expect(staleDim4Count.success).toBe(true);
      expect(staleDim4Count.count).toBe(1);

      // 4. Positional undefined/null disambiguation in Code Mode
      const posUndefCount = (await api.vector["count"]?.(
        "vec_adv_p4",
        undefined,
        3,
      )) as { success: boolean; count: number };
      expect(posUndefCount.success).toBe(true);
      expect(posUndefCount.count).toBe(1);

      const posNullStats = (await api.vector["stats"]?.(
        "vec_adv_p4",
        null,
        "vector",
        1,
      )) as { success: boolean; sampleSize: number };
      expect(posNullStats.success).toBe(true);
      expect(posNullStats.sampleSize).toBe(1);

      // 5. Schema parameter scoping and trailing options with schema
      const badSchemaCount = (await api.vector["count"]?.({
        schema: "nonexistent_schema",
        table: "vec_adv_p4",
      })) as { success: boolean; code?: string };
      expect(badSchemaCount.success).toBe(false);
      expect(badSchemaCount.code).toBe("DATABASE_NOT_FOUND");

      const trailingSchemaStats = (await api.vector["stats"]?.("vec_adv_p4", {
        schema: "main",
        vectorColumn: "vector",
        sampleSize: 1,
      })) as { success: boolean; sampleSize: number };
      expect(trailingSchemaStats.success).toBe(true);
      expect(trailingSchemaStats.sampleSize).toBe(1);

      const posSchemaStats = (await api.vector["stats"]?.(
        "main",
        "vec_adv_p4",
        "vector",
        1,
      )) as { success: boolean; sampleSize: number };
      expect(posSchemaStats.success).toBe(true);
      expect(posSchemaStats.sampleSize).toBe(1);

      // 6. 2-arg and 3-arg positional schema resolution in count and stats
      const count2ArgSchemaFirst = (await api.vector["count"]?.(
        "main",
        "vec_adv_p4",
      )) as { success: boolean; count: number };
      expect(count2ArgSchemaFirst.success).toBe(true);
      expect(count2ArgSchemaFirst.count).toBe(4);

      const count2ArgSchemaSecond = (await api.vector["count"]?.(
        "vec_adv_p4",
        "main",
      )) as { success: boolean; count: number };
      expect(count2ArgSchemaSecond.success).toBe(true);
      expect(count2ArgSchemaSecond.count).toBe(4);

      const count3ArgDims = (await api.vector["count"]?.(
        "main",
        "vec_adv_p4",
        3,
      )) as { success: boolean; count: number };
      expect(count3ArgDims.success).toBe(true);
      expect(count3ArgDims.count).toBe(1);

      const count3ArgCond = (await api.vector["count"]?.(
        "main",
        "vec_adv_p4",
        { category: "valid3" },
      )) as { success: boolean; count: number };
      expect(count3ArgCond.success).toBe(true);
      expect(count3ArgCond.count).toBe(1);

      const count3ArgOpts = (await api.vector["count"]?.(
        "main",
        "vec_adv_p4",
        { vectorColumn: "vector", dimensions: 4 },
      )) as { success: boolean; count: number };
      expect(count3ArgOpts.success).toBe(true);
      expect(count3ArgOpts.count).toBe(1);

      const stats2ArgSchemaFirst = (await api.vector["stats"]?.(
        "main",
        "vec_adv_p4",
      )) as { success: boolean; sampleSize: number };
      expect(stats2ArgSchemaFirst.success).toBe(true);
      expect(stats2ArgSchemaFirst.sampleSize).toBe(1);

      const stats2ArgSchemaSecond = (await api.vector["stats"]?.(
        "vec_adv_p4",
        "main",
      )) as { success: boolean; sampleSize: number };
      expect(stats2ArgSchemaSecond.success).toBe(true);
      expect(stats2ArgSchemaSecond.sampleSize).toBe(1);

      const stats3ArgSample = (await api.vector["stats"]?.(
        "main",
        "vec_adv_p4",
        1,
      )) as { success: boolean; sampleSize: number };
      expect(stats3ArgSample.success).toBe(true);
      expect(stats3ArgSample.sampleSize).toBe(1);

      const stats3ArgCond = (await api.vector["stats"]?.(
        "main",
        "vec_adv_p4",
        { category: "valid3" },
      )) as { success: boolean; sampleSize: number };
      expect(stats3ArgCond.success).toBe(true);
      expect(stats3ArgCond.sampleSize).toBe(1);

      const stats3ArgOpts = (await api.vector["stats"]?.(
        "main",
        "vec_adv_p4",
        { vectorColumn: "vector", sampleSize: 1 },
      )) as { success: boolean; sampleSize: number };
      expect(stats3ArgOpts.success).toBe(true);
      expect(stats3ArgOpts.sampleSize).toBe(1);

      // 7. WITHOUT ROWID table rejects rowid in conditions for count and stats
      await adapter.executeQuery(
        "CREATE TABLE vec_adv_p4_nr (k TEXT PRIMARY KEY, vector TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_adv_p4_nr (k, vector) VALUES ('a', '[3, 4]')",
      );
      const countNrRowid = (await api.vector["count"]?.({
        table: "vec_adv_p4_nr",
        conditions: { rowid: "rowid" },
      })) as { success: boolean; code?: string };
      expect(countNrRowid.success).toBe(false);
      expect(countNrRowid.code).toBe("COLUMN_NOT_FOUND");

      const statsNrRowid = (await api.vector["stats"]?.({
        table: "vec_adv_p4_nr",
        conditions: { _rowid_: "_rowid_" },
      })) as { success: boolean; code?: string };
      expect(statsNrRowid.success).toBe(false);
      expect(statsNrRowid.code).toBe("COLUMN_NOT_FOUND");
    });

    it("handles dimensions 2-arg/3-arg schema resolution, 3-part wrong-schema column rejection, and multi-line ASCII buffer rejection in normalize", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE vec_adv_p5 (id INTEGER PRIMARY KEY, vector TEXT, emb TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_adv_p5 (id, vector, emb) VALUES (1, '[1, 2, 3]', '[4, 5, 6, 7]')",
      );

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. 2-arg ("main", "vec_adv_p5") and ("vec_adv_p5", "main") positional schema resolution
      const dimSchemaFirst = (await api.vector["dimensions"]?.(
        "main",
        "vec_adv_p5",
      )) as { success: boolean; dimensions: number | null };
      expect(dimSchemaFirst.success).toBe(true);
      expect(dimSchemaFirst.dimensions).toBe(3);

      const dimSchemaSecond = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        "main",
      )) as { success: boolean; dimensions: number | null };
      expect(dimSchemaSecond.success).toBe(true);
      expect(dimSchemaSecond.dimensions).toBe(3);

      // 2. 3-arg ("main", "vec_adv_p5", { vectorColumn: "emb" }) and redundant positional+options resolution
      const dim3ArgOpts = (await api.vector["dimensions"]?.(
        "main",
        "vec_adv_p5",
        { vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dim3ArgOpts.success).toBe(true);
      expect(dim3ArgOpts.dimensions).toBe(4);

      const dimSameTable2Arg = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        { table: "vec_adv_p5", vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimSameTable2Arg.success).toBe(true);
      expect(dimSameTable2Arg.dimensions).toBe(4);

      const dimSameTableSchema2Arg = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        { table: "vec_adv_p5", schema: "main", vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimSameTableSchema2Arg.success).toBe(true);
      expect(dimSameTableSchema2Arg.dimensions).toBe(4);

      const dimSameSchema2Arg = (await api.vector["dimensions"]?.("main", {
        table: "vec_adv_p5",
        schema: "main",
        vectorColumn: "emb",
      })) as { success: boolean; dimensions: number | null };
      expect(dimSameSchema2Arg.success).toBe(true);
      expect(dimSameSchema2Arg.dimensions).toBe(4);

      const dimRedundantVecCol3Arg = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        "emb",
        { vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimRedundantVecCol3Arg.success).toBe(true);
      expect(dimRedundantVecCol3Arg.dimensions).toBe(4);

      const dimRedundantTableVecCol3Arg = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        "emb",
        { table: "vec_adv_p5", vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimRedundantTableVecCol3Arg.success).toBe(true);
      expect(dimRedundantTableVecCol3Arg.dimensions).toBe(4);

      const dimPosUndef = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        undefined,
        "emb",
      )) as { success: boolean; dimensions: number | null };
      expect(dimPosUndef.success).toBe(true);
      expect(dimPosUndef.dimensions).toBe(4);

      const dimPosNull = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        null,
        "emb",
      )) as { success: boolean; dimensions: number | null };
      expect(dimPosNull.success).toBe(true);
      expect(dimPosNull.dimensions).toBe(4);

      const dimLeadingUndef = (await api.vector["dimensions"]?.(
        undefined,
        "vec_adv_p5",
        "emb",
      )) as { success: boolean; dimensions: number | null };
      expect(dimLeadingUndef.success).toBe(true);
      expect(dimLeadingUndef.dimensions).toBe(4);

      const dimSchemaTableRedundantOpts1 = (await api.vector["dimensions"]?.(
        "main",
        "vec_adv_p5",
        { table: "vec_adv_p5", vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimSchemaTableRedundantOpts1.success).toBe(true);
      expect(dimSchemaTableRedundantOpts1.dimensions).toBe(4);

      const dimSchemaTableRedundantOpts2 = (await api.vector["dimensions"]?.(
        "vec_adv_p5",
        "main",
        { table: "vec_adv_p5", vectorColumn: "emb" },
      )) as { success: boolean; dimensions: number | null };
      expect(dimSchemaTableRedundantOpts2.success).toBe(true);
      expect(dimSchemaTableRedundantOpts2.dimensions).toBe(4);

      const dimMapTop = (await api.vector["dimensions"]?.(
        new Map([
          ["table", "vec_adv_p5"],
          ["vectorColumn", "emb"],
        ]),
      )) as { success: boolean; dimensions: number | null };
      expect(dimMapTop.success).toBe(true);
      expect(dimMapTop.dimensions).toBe(4);

      const dimSetPair = (await api.vector["dimensions"]?.(
        new Set(["vec_adv_p5", "emb"]),
      )) as { success: boolean; dimensions: number | null };
      expect(dimSetPair.success).toBe(true);
      expect(dimSetPair.dimensions).toBe(4);

      const dimSetFields = (await api.vector["dimensions"]?.({
        table: new Set(["vec_adv_p5"]),
        vectorColumn: new Set(["emb"]),
      })) as { success: boolean; dimensions: number | null };
      expect(dimSetFields.success).toBe(true);
      expect(dimSetFields.dimensions).toBe(4);

      const dimJsonObjStr = (await api.vector["dimensions"]?.(
        '{"table": "vec_adv_p5", "vectorColumn": "emb"}',
      )) as { success: boolean; dimensions: number | null };
      expect(dimJsonObjStr.success).toBe(true);
      expect(dimJsonObjStr.dimensions).toBe(4);

      // 3. 3-part schema.table.column with wrong schema is rejected even when table is unprefixed
      const wrongSchemaCol = (await api.vector["dimensions"]?.({
        table: "vec_adv_p5",
        vectorColumn: "wrong_schema.vec_adv_p5.vector",
      })) as { success: boolean; code?: string };
      expect(wrongSchemaCol.success).toBe(false);
      expect(wrongSchemaCol.code).toBe("COLUMN_NOT_FOUND");

      // Valid 3-part main.vec_adv_p5.emb succeeds
      const validSchemaCol = (await api.vector["dimensions"]?.({
        table: "vec_adv_p5",
        vectorColumn: "main.vec_adv_p5.emb",
      })) as { success: boolean; dimensions: number | null };
      expect(validSchemaCol.success).toBe(true);
      expect(validSchemaCol.dimensions).toBe(4);

      // 4. Multi-line ASCII malformed JSON / text in 8-byte or 12-byte Uint8Array is rejected (not decoded as Float32Array)
      const multilineInvalidBuf = new TextEncoder().encode("[\n  1, 2"); // 8 bytes (multiple of 4)
      const normInvalidBuf = (await api.vector["normalize"]?.(
        multilineInvalidBuf,
      )) as { success: boolean; error?: string };
      expect(normInvalidBuf.success).toBe(false);

      expect(() => parseVector(multilineInvalidBuf)).toThrow(
        /Invalid vector format/,
      );

      // Valid multi-line JSON in 8-byte Uint8Array still parses as JSON
      const multilineValidBuf = new TextEncoder().encode("[\n 3, 4]"); // 8 bytes
      const normValidBuf = (await api.vector["normalize"]?.(
        multilineValidBuf,
      )) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(normValidBuf.success).toBe(true);
      expect(normValidBuf.originalMagnitude).toBeCloseTo(5);
      expect(normValidBuf.normalized[0]).toBeCloseTo(0.6);
      expect(normValidBuf.normalized[1]).toBeCloseTo(0.8);

      // 5. Exact Pythagorean triple precision, Map/JSON-object/chained inputs, and leading undefined/null in normalize
      const normExact724 = (await api.vector["normalize"]?.([7, 24])) as {
        success: boolean;
        normalized: number[];
        originalMagnitude: number;
      };
      expect(normExact724.success).toBe(true);
      expect(normExact724.originalMagnitude).toBe(25);
      expect(normExact724.normalized).toEqual([0.28, 0.96]);

      const normMap = (await api.vector["normalize"]?.(
        new Map([["vector", [3, 4]]]),
      )) as { success: boolean; normalized: number[] };
      expect(normMap.success).toBe(true);
      expect(normMap.normalized).toEqual([0.6, 0.8]);

      const normJsonObjStr = (await api.vector["normalize"]?.(
        '{"vector": [3, 4]}',
      )) as { success: boolean; normalized: number[] };
      expect(normJsonObjStr.success).toBe(true);
      expect(normJsonObjStr.normalized).toEqual([0.6, 0.8]);

      const normChained = (await api.vector["normalize"]?.(normMap)) as {
        success: boolean;
        normalized: number[];
      };
      expect(normChained.success).toBe(true);
      expect(normChained.normalized).toEqual([0.6, 0.8]);

      const normLeadingUndef = (await api.vector["normalize"]?.(
        undefined,
        [3, 4],
      )) as { success: boolean; normalized: number[] };
      expect(normLeadingUndef.success).toBe(true);
      expect(normLeadingUndef.normalized).toEqual([0.6, 0.8]);
    });

    it("handles vector.get and vector.delete cross-type ID coercion, -0 normalization, schema-first positional mapping, Set/TypedArray IDs, and WITHOUT ROWID validation", async () => {
      await adapter.executeWriteQuery(
        "CREATE TABLE vec_adv_p3_strict (id TEXT PRIMARY KEY, vector TEXT) STRICT",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_adv_p3_strict (id, vector) VALUES ('88', '[-0.0, 1.5]'), ('77.0', '[2.5, 3.5]'), ('0', '[-0.0, 0.0]'), ('1', '[1, 0]'), ('2', '[0, 1]'), ('3', '[1, 1]'), ('4', '[2, 2]')",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE vec_adv_p3_nr (k TEXT PRIMARY KEY, vector TEXT) WITHOUT ROWID",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO vec_adv_p3_nr (k, vector) VALUES ('a', '[1, 2]')",
      );

      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. Cross-type numeric string IDs ("  88  ", "+88", "88.0") on STRICT TEXT PK + -0 vector normalization
      for (const queryId of ["  88  ", "+88", "88.0"]) {
        const getRes = (await api.vector["get"]?.(
          "vec_adv_p3_strict",
          queryId,
        )) as {
          success: boolean;
          id: unknown;
          vector: number[];
        };
        expect(getRes.success).toBe(true);
        expect(getRes.id).toBe(queryId);
        expect(Object.is(getRes.vector[0], -0)).toBe(false);
        expect(getRes.vector).toEqual([0, 1.5]);
      }

      // -0 ID normalization
      const getNegZero = (await api.vector["get"]?.(
        "vec_adv_p3_strict",
        -0,
      )) as {
        success: boolean;
        id: unknown;
        vector: number[];
      };
      expect(getNegZero.success).toBe(true);
      expect(Object.is(getNegZero.id, -0)).toBe(false);
      expect(getNegZero.id).toBe(0);
      expect(Object.is(getNegZero.vector[0], -0)).toBe(false);

      // Integer 77 matching '77.0' in get
      const getFloatStr = (await api.vector["get"]?.(
        "vec_adv_p3_strict",
        77,
      )) as {
        success: boolean;
        id: unknown;
      };
      expect(getFloatStr.success).toBe(true);
      expect(getFloatStr.id).toBe(77);

      // 2. Schema-first positional mapping for get & delete
      const getSchemaFirst = (await api.vector["get"]?.(
        "main",
        "vec_adv_p3_strict",
        "vector",
        "88",
      )) as { success: boolean; id: unknown };
      expect(getSchemaFirst.success).toBe(true);
      expect(getSchemaFirst.id).toBe("88");

      // 3. Variadic numeric string IDs ("1", "2") and Set / TypedArray in delete
      const delVariadicStr = (await api.vector["delete"]?.(
        "vec_adv_p3_strict",
        "1",
        "2",
      )) as { success: boolean; deleted: number };
      expect(delVariadicStr.success).toBe(true);
      expect(delVariadicStr.deleted).toBe(2);

      const delSet = (await api.vector["delete"]?.(
        "main",
        "vec_adv_p3_strict",
        new Set(["  88  ", 77]),
      )) as { success: boolean; deleted: number };
      expect(delSet.success).toBe(true);
      expect(delSet.deleted).toBe(2);

      const delTypedArr = (await api.vector["delete"]?.(
        "vec_adv_p3_strict",
        new Int32Array([3, 4]),
      )) as { success: boolean; deleted: number };
      expect(delTypedArr.success).toBe(true);
      expect(delTypedArr.deleted).toBe(2);

      // 4. WITHOUT ROWID implicit rowid rejection & DQS nonexistent column rejection
      const getWithoutRowid = (await api.vector["get"]?.({
        table: "vec_adv_p3_nr",
        idColumn: "rowid",
        id: 1,
      })) as { success: boolean; code?: string };
      expect(getWithoutRowid.success).toBe(false);
      expect(getWithoutRowid.code).toBe("COLUMN_NOT_FOUND");

      const delWithoutRowid = (await api.vector["delete"]?.({
        table: "vec_adv_p3_nr",
        idColumn: "rowid",
        ids: [1],
      })) as { success: boolean; code?: string };
      expect(delWithoutRowid.success).toBe(false);
      expect(delWithoutRowid.code).toBe("COLUMN_NOT_FOUND");

      const delDqsBadCol = (await api.vector["delete"]?.({
        table: "vec_adv_p3_nr",
        idColumn: "nonexistent_col",
        ids: ["nonexistent_col"],
      })) as { success: boolean; code?: string };
      expect(delDqsBadCol.success).toBe(false);
      expect(delDqsBadCol.code).toBe("COLUMN_NOT_FOUND");
    });

    it("handles vector.createTable and vector.store advanced edge cases (BigInt dims/elements, CSV/JSON/map additionalColumns, explicit schema validation, schema-first positional args, outer-quoted refs, and TEXT/64-bit integer ID binding)", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        scopes: ["read", "write", "admin"],
      } as never);

      // 1. Safe BigInt dimensions, single-col object without type, CSV string additionalColumns, and column-map with 'type' key
      const ctBigInt = (await api.vector["createTable"]?.(
        "vec_adv_p1_bi",
        3n,
        { name: "meta_col" },
      )) as { success: boolean; sql: string };
      expect(ctBigInt.success).toBe(true);
      expect(ctBigInt.sql).toContain('"meta_col"');

      const ctCsv = (await api.vector["createTable"]?.(
        "vec_adv_p1_csv",
        3,
        "title TEXT, score REAL",
        "TEXT",
      )) as { success: boolean; sql: string };
      expect(ctCsv.success).toBe(true);
      expect(ctCsv.sql).toContain('"title" TEXT');
      expect(ctCsv.sql).toContain('"score" REAL');

      const ctMapWithTypeKey = (await api.vector["createTable"]?.(
        "vec_adv_p1_map",
        3,
        { title: "TEXT", type: "TEXT" },
      )) as { success: boolean; sql: string };
      expect(ctMapWithTypeKey.success).toBe(true);
      expect(ctMapWithTypeKey.sql).toContain('"title" TEXT');
      expect(ctMapWithTypeKey.sql).toContain('"type" TEXT');

      // 2. Explicit nonexistent schema in createTable is rejected (not silently treated as literal dotted table in main)
      const ctBadSchema = (await api.vector["createTable"]?.({
        schema: "nonexistent_schema",
        tableName: "vec_adv_p1_bad",
        dimensions: 3,
      })) as { success: boolean; error?: string };
      expect(ctBadSchema.success).toBe(false);

      // 3. Schema-first positional store ("main", table, id, vector), BigInt vector elements, and outer-quoted "main.table"
      const storeSchemaFirst = (await api.vector["store"]?.(
        "main",
        "vec_adv_p1_bi",
        1n,
        [1n, 2n, 3n],
        { meta_col: "from_schema_first" },
      )) as { success: boolean; dimensions: number };
      expect(storeSchemaFirst.success).toBe(true);
      expect(storeSchemaFirst.dimensions).toBe(3);

      const storeOuterQuoted = (await api.vector["store"]?.(
        '"main.vec_adv_p1_bi"',
        1,
        [4, 5, 6],
        { meta_col: "updated_via_outer_quoted" },
      )) as { success: boolean };
      expect(storeOuterQuoted.success).toBe(true);

      const countBi = (await api.vector["count"]?.("vec_adv_p1_bi")) as {
        success: boolean;
        count: number;
      };
      expect(countBi.count).toBe(1);

      // 4. Cross-type numeric ID on TEXT PK upserts "200" instead of inserting "200.0"
      await api.vector["store"]?.(
        "vec_adv_p1_csv",
        "200",
        [0.1, 0.2, 0.3],
        { title: "str200", score: 1.5 },
      );
      await api.vector["store"]?.(
        "vec_adv_p1_csv",
        200,
        [0.4, 0.5, 0.6],
        { title: "num200", score: 2.5 },
      );
      const countCsv = (await api.vector["count"]?.("vec_adv_p1_csv")) as {
        success: boolean;
        count: number;
      };
      expect(countCsv.count).toBe(1);
      const getCsv = (await api.vector["get"]?.("vec_adv_p1_csv", "200")) as {
        success: boolean;
        vector: number[];
        metadata: Record<string, unknown>;
      };
      expect(getCsv.success).toBe(true);
      expect(getCsv.vector).toEqual([0.4, 0.5, 0.6]);
      expect(getCsv.metadata["title"]).toBe("num200");

      // 5. 64-bit BigInt ID (> MAX_SAFE_INTEGER) on STRICT INTEGER PK and ANY PK
      await adapter.executeWriteQuery(
        "CREATE TABLE vec_adv_p1_strict_int (id INTEGER PRIMARY KEY, vector TEXT, dimensions INTEGER DEFAULT 3) STRICT",
      );
      const storeBigIntStrict = (await api.vector["store"]?.(
        "vec_adv_p1_strict_int",
        9007199254740995n,
        [1, 0, 0],
      )) as { success: boolean; id: unknown };
      expect(storeBigIntStrict.success).toBe(true);
      expect(storeBigIntStrict.id).toBe("9007199254740995");
    });

    it("should resolve attached database positional calls for store, batchStore, search, get, and delete", async () => {
      const { createSqliteApi } = await import("../../../../src/codemode/api.js");
      const api = createSqliteApi(adapter.getToolDefinitions());

      await api.admin["attach"]?.(":memory:", "aux_vec_db");
      try {
        await api.vector["createTable"]?.("aux_vec_db.aux_vecs", 3, [
          { name: "label", type: "TEXT" },
        ]);

        const storeRes = (await api.vector["store"]?.(
          "aux_vec_db",
          "aux_vecs",
          1,
          [1, 0, 0],
          { label: "first" },
        )) as { success: boolean; id: unknown };
        expect(storeRes.success).toBe(true);
        expect(storeRes.id).toBe(1);

        const batchRes = (await api.vector["batchStore"]?.(
          "aux_vec_db",
          "aux_vecs",
          [
            { id: 2, vector: [0, 1, 0], metadata: { label: "second" } },
            { id: 3, vector: [0, 0, 1], metadata: { label: "third" } },
          ],
        )) as { success: boolean; stored: number };
        expect(batchRes.success).toBe(true);
        expect(batchRes.stored).toBe(2);

        const searchRes = (await api.vector["search"]?.(
          "aux_vec_db",
          "aux_vecs",
          [0, 0, 1],
          2,
        )) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(searchRes.success).toBe(true);
        expect(searchRes.count).toBe(2);
        expect(searchRes.rows[0]?.["id"]).toBe(3);

        const getRes = (await api.vector["get"]?.(
          "aux_vec_db",
          "aux_vecs",
          2,
        )) as {
          success: boolean;
          vector: number[];
          metadata: Record<string, unknown>;
        };
        expect(getRes.success).toBe(true);
        expect(getRes.vector).toEqual([0, 1, 0]);
        expect(getRes.metadata["label"]).toBe("second");

        const delRes = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_vecs",
          [1, 2],
        )) as { success: boolean; deleted: number };
        expect(delRes.success).toBe(true);
        expect(delRes.deleted).toBe(2);

        // Additional custom idColumn + vectorColumn + swapped (table, schema) positional permutations
        await api.schema["createTable"]?.({
          schema: "aux_vec_db",
          table: "aux_custom_vecs",
          columns: [
            { name: "id", type: "INTEGER", primaryKey: true },
            { name: "doc_id", type: "INTEGER" },
            { name: "vector", type: "TEXT" },
            { name: "emb", type: "TEXT" },
          ],
        });
        await api.core["writeQuery"]?.(
          "INSERT INTO aux_vec_db.aux_custom_vecs (id, doc_id, vector, emb) VALUES (1, 101, '[1, 0]', '[0, 1]'), (997, 997, '[1, 1]', '[1, 1]'), (998, 998, '[1, 1]', '[1, 1]'), (999, 999, '[1, 1]', '[1, 1]')",
        );

        const getByDocId = (await api.vector["get"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          "doc_id",
          101,
        )) as { success: boolean; vector: number[] };
        expect(getByDocId.success).toBe(true);
        expect(getByDocId.vector).toEqual([1, 0]);

        const getByIdAndEmb = (await api.vector["get"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          1,
          "emb",
        )) as { success: boolean; vector: number[] };
        expect(getByIdAndEmb.success).toBe(true);
        expect(getByIdAndEmb.vector).toEqual([0, 1]);

        const getSwappedTableSchema = (await api.vector["get"]?.(
          "aux_custom_vecs",
          "aux_vec_db",
          1,
        )) as { success: boolean; vector: number[] };
        expect(getSwappedTableSchema.success).toBe(true);
        expect(getSwappedTableSchema.vector).toEqual([1, 0]);

        const delSwappedTableSchema = (await api.vector["delete"]?.(
          "aux_custom_vecs",
          "aux_vec_db",
          [999],
        )) as { success: boolean; deleted: number };
        expect(delSwappedTableSchema.success).toBe(true);
        expect(delSwappedTableSchema.deleted).toBe(1);

        const delVariadicNum = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          997,
          998,
        )) as { success: boolean; deleted: number };
        expect(delVariadicNum.success).toBe(true);
        expect(delVariadicNum.deleted).toBe(2);

        const delArrThenIdCol = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          [101],
          "doc_id",
        )) as { success: boolean; deleted: number };
        expect(delArrThenIdCol.success).toBe(true);
        expect(delArrThenIdCol.deleted).toBe(1);

        // Schema-first options object (schema, { table, ... }) for count and stats
        const countSchemaFirstOpts = (await api.vector["count"]?.(
          "aux_vec_db",
          {
            table: "aux_vecs",
            dimensions: 3,
          },
        )) as { success: boolean; count: number };
        expect(countSchemaFirstOpts.success).toBe(true);
        expect(countSchemaFirstOpts.count).toBe(1);

        const statsSchemaFirstOpts = (await api.vector["stats"]?.(
          "aux_vec_db",
          {
            table: "aux_vecs",
            sampleSize: 1,
          },
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(statsSchemaFirstOpts.success).toBe(true);
        expect(statsSchemaFirstOpts.sampleSize).toBe(1);
        expect(statsSchemaFirstOpts.dimensions).toBe(3);

        // Nonexistent schema returns DATABASE_NOT_FOUND for count/stats (and TABLE_NOT_FOUND for dimensions)
        const countMissingSchema = (await api.vector["count"]?.({
          schema: "nonexistent_schema_xyz",
          table: "aux_vecs",
          vectorColumn: "vector",
        })) as { success: boolean; code: string };
        expect(countMissingSchema.success).toBe(false);
        expect(countMissingSchema.code).toBe("DATABASE_NOT_FOUND");

        const statsMissingSchema = (await api.vector["stats"]?.({
          schema: "nonexistent_schema_xyz",
          table: "aux_vecs",
        })) as { success: boolean; code: string };
        expect(statsMissingSchema.success).toBe(false);
        expect(statsMissingSchema.code).toBe("DATABASE_NOT_FOUND");

        const dimsMissingSchema = (await api.vector["dimensions"]?.({
          schema: "nonexistent_schema_xyz",
          table: "aux_vecs",
        })) as { success: boolean; code: string };
        expect(dimsMissingSchema.success).toBe(false);
        expect(dimsMissingSchema.code).toBe("DATABASE_NOT_FOUND");

        // Nonexistent JSON-array-like column name on SQLITE_DQS still returns COLUMN_NOT_FOUND
        const countJsonColLiteral = (await api.vector["count"]?.({
          schema: "aux_vec_db",
          table: "aux_vecs",
          vectorColumn: "[1, 2, 3]",
        })) as { success: boolean; code: string };
        expect(countJsonColLiteral.success).toBe(false);
        expect(countJsonColLiteral.code).toBe("COLUMN_NOT_FOUND");

        const statsJsonColLiteral = (await api.vector["stats"]?.({
          schema: "aux_vec_db",
          table: "aux_vecs",
          vectorColumn: "[1, 2, 3]",
        })) as { success: boolean; code: string };
        expect(statsJsonColLiteral.success).toBe(false);
        expect(statsJsonColLiteral.code).toBe("COLUMN_NOT_FOUND");

        // Schema-first (schema, optionsObj) and swapped (tableName, schema, ...) for createTable + Set/Map additionalColumns + Set vector
        const ctSchemaOpts = (await api.vector["createTable"]?.("aux_vec_db", {
          tableName: "aux_schema_opts_vecs",
          dimensions: 3,
          additionalColumns: new Set([{ name: "tag", type: "TEXT" }]),
        })) as { success: boolean; sql: string };
        expect(ctSchemaOpts.success).toBe(true);
        expect(ctSchemaOpts.sql).toContain('"aux_vec_db"."aux_schema_opts_vecs"');
        expect(ctSchemaOpts.sql).toContain('"tag" TEXT');

        const ctSwappedAttached = (await api.vector["createTable"]?.(
          "aux_swapped_vecs",
          "aux_vec_db",
          3,
          new Map([["score", "REAL"]]),
        )) as { success: boolean; sql: string };
        expect(ctSwappedAttached.success).toBe(true);
        expect(ctSwappedAttached.sql).toContain('"aux_vec_db"."aux_swapped_vecs"');
        expect(ctSwappedAttached.sql).toContain('"score" REAL');

        const storeSwappedAttached = (await api.vector["store"]?.(
          "aux_swapped_vecs",
          "aux_vec_db",
          1,
          new Set([0.2, 0.4, 0.6]),
          { score: 9.5 },
        )) as { success: boolean; dimensions: number };
        expect(storeSwappedAttached.success).toBe(true);
        expect(storeSwappedAttached.dimensions).toBe(3);

        const ctSwappedTemp = (await api.vector["createTable"]?.(
          "vec_swapped_temp_p1",
          "temp",
          3,
          [{ name: "note", type: "TEXT" }],
        )) as { success: boolean; sql: string };
        expect(ctSwappedTemp.success).toBe(true);
        expect(ctSwappedTemp.sql).toContain('"temp"."vec_swapped_temp_p1"');

        const storeSwappedTemp = (await api.vector["store"]?.(
          "vec_swapped_temp_p1",
          "temp",
          1,
          [0.1, 0.2, 0.3],
          { note: "temp_swapped" },
        )) as { success: boolean; dimensions: number };
        expect(storeSwappedTemp.success).toBe(true);
        expect(storeSwappedTemp.dimensions).toBe(3);

        // batchStore: Set, Map, tuple items, JSON-stringified items, single item, ID->vec map, flat item, and 4-arg (schema, table, items, { idColumn, vectorColumn })
        const bsSet = (await api.vector["batchStore"]?.(
          "aux_vec_db.aux_vecs",
          new Set([{ id: 10, vector: [1, 0, 0] }]),
        )) as { success: boolean; stored: number };
        expect(bsSet.success).toBe(true);
        expect(bsSet.stored).toBe(1);

        const bsMap = (await api.vector["batchStore"]?.(
          "aux_vec_db.aux_vecs",
          new Map([[11, [0, 1, 0]]]),
        )) as { success: boolean; stored: number };
        expect(bsMap.success).toBe(true);
        expect(bsMap.stored).toBe(1);

        const bsTuples = (await api.vector["batchStore"]?.({
          table: "aux_vec_db.aux_vecs",
          items: [
            [12, [0, 0, 1]],
            JSON.stringify({ id: 13, vector: [1, 1, 0] }),
          ],
        })) as { success: boolean; stored: number };
        expect(bsTuples.success).toBe(true);
        expect(bsTuples.stored).toBe(2);

        const bsSingleItem = (await api.vector["batchStore"]?.({
          table: "aux_vec_db.aux_vecs",
          items: { id: 14, vector: [0, 1, 1] },
        })) as { success: boolean; stored: number };
        expect(bsSingleItem.success).toBe(true);
        expect(bsSingleItem.stored).toBe(1);

        const bsIdMap = (await api.vector["batchStore"]?.({
          table: "aux_vec_db.aux_vecs",
          items: { "15": [1, 0, 1] },
        })) as { success: boolean; stored: number };
        expect(bsIdMap.success).toBe(true);
        expect(bsIdMap.stored).toBe(1);

        const bsFlat = (await api.vector["batchStore"]?.({
          table: "aux_vec_db.aux_vecs",
          id: 16,
          vector: [1, 1, 1],
        })) as { success: boolean; stored: number };
        expect(bsFlat.success).toBe(true);
        expect(bsFlat.stored).toBe(1);

        const bsCustom4Arg = (await api.vector["batchStore"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          [{ id: 202, vector: [0, 1] }],
          { idColumn: "doc_id", vectorColumn: "emb" },
        )) as { success: boolean; stored: number };
        expect(bsCustom4Arg.success).toBe(true);
        expect(bsCustom4Arg.stored).toBe(1);

        const bsEmptyBadCol = (await api.vector["batchStore"]?.({
          table: "aux_vec_db.aux_vecs",
          idColumn: "nonexistent_id_col",
          items: [],
        })) as { success: boolean; code: string };
        expect(bsEmptyBadCol.success).toBe(false);
        expect(bsEmptyBadCol.code).toBe("COLUMN_NOT_FOUND");

        // search: positional SQL WHERE, returnColumns array, float minSimilarity, boolean includeVector, and attached DB + trailing { vectorColumn }
        const sPosWhere = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          "id >= 10",
        )) as { success: boolean; count: number };
        expect(sPosWhere.success).toBe(true);
        expect(sPosWhere.count).toBeGreaterThan(0);

        const sPosLimWhere = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          3,
          "id = 10",
        )) as { success: boolean; count: number };
        expect(sPosLimWhere.success).toBe(true);
        expect(sPosLimWhere.count).toBe(1);

        const sPosRetCols = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          2,
          ["id"],
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(sPosRetCols.success).toBe(true);
        expect(sPosRetCols.rows[0]?.["id"]).toBeDefined();

        const sPosLimMinSim = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          5,
          0.99,
        )) as { success: boolean; rows: { _similarity: number }[] };
        expect(sPosLimMinSim.success).toBe(true);
        expect(
          sPosLimMinSim.rows.every((r) => r._similarity >= 0.99),
        ).toBe(true);

        const sPosFloatMinSim = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          0.99,
        )) as { success: boolean; rows: { _similarity: number }[] };
        expect(sPosFloatMinSim.success).toBe(true);
        expect(
          sPosFloatMinSim.rows.every((r) => r._similarity >= 0.99),
        ).toBe(true);

        const sPosIncVec = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          2,
          true,
        )) as { success: boolean; rows: Record<string, unknown>[] };
        expect(sPosIncVec.success).toBe(true);
        expect(sPosIncVec.rows[0]?.["vector"]).toBeDefined();

        const sAttachedCustomVec = (await api.vector["search"]?.(
          "aux_vec_db",
          "aux_custom_vecs",
          [0, 1],
          { vectorColumn: "emb" },
        )) as { success: boolean; count: number };
        expect(sAttachedCustomVec.success).toBe(true);
        expect(sAttachedCustomVec.count).toBeGreaterThan(0);

        const sBadVecCol = (await api.vector["search"]?.({
          table: "aux_vec_db.aux_vecs",
          vectorColumn: "nonexistent_vec_col",
          queryVector: [1, 0, 0],
        })) as { success: boolean; code: string };
        expect(sBadVecCol.success).toBe(false);
        expect(sBadVecCol.code).toBe("COLUMN_NOT_FOUND");

        const sBadRetCol = (await api.vector["search"]?.({
          table: "aux_vec_db.aux_vecs",
          queryVector: [1, 0, 0],
          returnColumns: ["nonexistent_ret_col"],
        })) as { success: boolean; code: string };
        expect(sBadRetCol.success).toBe(false);
        expect(sBadRetCol.code).toBe("COLUMN_NOT_FOUND");

        // get and delete on attached custom tables without a standard 'vector' column and with trailing options
        await api.schema["createTable"]?.({
          schema: "aux_vec_db",
          table: "aux_no_vec_col",
          columns: [
            { name: "doc_id", type: "TEXT", primaryKey: true },
            { name: "emb", type: "TEXT" },
          ],
        });
        await api.core["writeQuery"]?.(
          "INSERT INTO aux_vec_db.aux_no_vec_col (doc_id, emb) VALUES ('r1', '[1, 0, 0]'), ('r2', '[0, 1, 0]'), ('r3', '[0, 0, 1]')",
        );

        const getAttached3Opts = (await api.vector["get"]?.(
          "aux_vec_db",
          "aux_no_vec_col",
          { id: "r1", idCol: "doc_id", vecCol: "emb" },
        )) as { success: boolean; vector: number[] };
        expect(getAttached3Opts.success).toBe(true);
        expect(getAttached3Opts.vector).toEqual([1, 0, 0]);

        const getAttached4Opts = (await api.vector["get"]?.(
          "aux_vec_db",
          "aux_no_vec_col",
          "r2",
          { idCol: "doc_id", vecCol: "emb" },
        )) as { success: boolean; vector: number[] };
        expect(getAttached4Opts.success).toBe(true);
        expect(getAttached4Opts.vector).toEqual([0, 1, 0]);

        const delAttached3Opts = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_no_vec_col",
          { idCol: "doc_id", ids: ["r1"] },
        )) as { success: boolean; deleted: number };
        expect(delAttached3Opts.success).toBe(true);
        expect(delAttached3Opts.deleted).toBe(1);

        const delAttached4Opts = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_no_vec_col",
          ["r2"],
          { idCol: "doc_id" },
        )) as { success: boolean; deleted: number };
        expect(delAttached4Opts.success).toBe(true);
        expect(delAttached4Opts.deleted).toBe(1);

        const delAttachedStrId = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_no_vec_col",
          "doc_id",
          "r3",
        )) as { success: boolean; deleted: number };
        expect(delAttachedStrId.success).toBe(true);
        expect(delAttachedStrId.deleted).toBe(1);

        // delete(schema, table, ids) on attached table with id PK and non-standard vector column name
        await api.schema["createTable"]?.({
          schema: "aux_vec_db",
          table: "aux_id_emb_only",
          columns: [
            { name: "id", type: "INTEGER", primaryKey: true },
            { name: "emb", type: "TEXT" },
          ],
        });
        await api.core["writeQuery"]?.(
          "INSERT INTO aux_vec_db.aux_id_emb_only (id, emb) VALUES (1, '[1, 0]'), (2, '[0, 1]')",
        );
        const delAttachedIdEmb = (await api.vector["delete"]?.(
          "aux_vec_db",
          "aux_id_emb_only",
          [1],
        )) as { success: boolean; deleted: number };
        expect(delAttachedIdEmb.success).toBe(true);
        expect(delAttachedIdEmb.deleted).toBe(1);

        // 2-arg schema-first (schema, optionsObj) for get and delete
        const getSchemaFirst2Arg = (await api.vector["get"]?.("aux_vec_db", {
          table: "aux_vecs",
          vecCol: "vector",
          id: 3,
        })) as { success: boolean; vector: number[] };
        expect(getSchemaFirst2Arg.success).toBe(true);
        expect(getSchemaFirst2Arg.vector).toEqual([0, 0, 1]);

        const delSchemaFirst2Arg = (await api.vector["delete"]?.(
          "aux_vec_db",
          {
            table: "aux_vecs",
            idCol: "id",
            ids: [999999],
          },
        )) as { success: boolean; deleted: number };
        expect(delSchemaFirst2Arg.success).toBe(true);
        expect(delSchemaFirst2Arg.deleted).toBe(0);

        // Positional dictionary maps, variadic items/tuples after schema/col, wildcard returnColumns validation/vector inclusion, and non-positive minSimilarity before integer limit
        const bsPosDict = (await api.vector["batchStore"]?.(
          "aux_vec_db.aux_vecs",
          {
            "20": [1, 0, 0],
            "21": { vector: [0, 1, 0], metadata: { label: "dict_meta" } },
          },
        )) as { success: boolean; stored: number };
        expect(bsPosDict.success).toBe(true);
        expect(bsPosDict.stored).toBe(2);

        const bsPosVariadic = (await api.vector["batchStore"]?.(
          "temp",
          "vec_swapped_temp_p1",
          { id: 22, vector: [0, 0, 1] },
          { id: 23, vector: [1, 1, 0] },
        )) as { success: boolean; stored: number };
        expect(bsPosVariadic.success).toBe(true);
        expect(bsPosVariadic.stored).toBe(2);

        const bsPosSingleTuple = (await api.vector["batchStore"]?.(
          "aux_vec_db.aux_vecs",
          [24, [1, 0, 1], { label: "single_tuple" }],
        )) as { success: boolean; stored: number };
        expect(bsPosSingleTuple.success).toBe(true);
        expect(bsPosSingleTuple.stored).toBe(1);

        const bsPosColItem = (await api.vector["batchStore"]?.(
          "aux_vec_db.aux_vecs",
          "vector",
          { id: 25, vector: [0, 1, 1] },
        )) as { success: boolean; stored: number };
        expect(bsPosColItem.success).toBe(true);
        expect(bsPosColItem.stored).toBe(1);

        const sWildcardBadCol = (await api.vector["search"]?.({
          table: "aux_vec_db.aux_vecs",
          queryVector: [1, 0, 0],
          returnColumns: ["*", "nonexistent_wildcard_col"],
        })) as { success: boolean; code: string };
        expect(sWildcardBadCol.success).toBe(false);
        expect(sWildcardBadCol.code).toBe("COLUMN_NOT_FOUND");

        const sWildcardWithVec = (await api.vector["search"]?.({
          table: "aux_vec_db.aux_vecs",
          queryVector: [1, 0, 0],
          returnColumns: ["*", "vector"],
          includeVector: false,
          limit: 1,
        })) as { success: boolean; rows: Record<string, unknown>[] };
        expect(sWildcardWithVec.success).toBe(true);
        expect(Array.isArray(sWildcardWithVec.rows[0]?.["vector"])).toBe(true);

        const sZeroMinSimThenLimit = (await api.vector["search"]?.(
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          0,
          2,
        )) as { success: boolean; count: number };
        expect(sZeroMinSimThenLimit.success).toBe(true);
        expect(sZeroMinSimThenLimit.count).toBe(2);

        const cntSwappedTableSchema = (await api.vector["count"]?.({
          table: "aux_vecs.aux_vec_db",
        })) as { success: boolean; count: number };
        expect(cntSwappedTableSchema.success).toBe(true);
        expect(cntSwappedTableSchema.count).toBeGreaterThan(0);

        const cntSwappedTableSchemaDims = (await api.vector["count"]?.({
          table: "aux_vecs.aux_vec_db",
          dimensions: 3,
        })) as { success: boolean; count: number };
        expect(cntSwappedTableSchemaDims.success).toBe(true);
        expect(cntSwappedTableSchemaDims.count).toBeGreaterThan(0);

        const cntMissingQualifiedWithDims = (await api.vector["count"]?.({
          table: "nonexistent_db.some_table",
          dimensions: 3,
        })) as { success: boolean; code: string };
        expect(cntMissingQualifiedWithDims.success).toBe(false);
        expect(cntMissingQualifiedWithDims.code).toBe("TABLE_NOT_FOUND");

        // Quoted dimensions/idType, tuple additionalColumns, and redundant table. column prefix in createTable
        const ctQuotedTuple = (await api.vector["createTable"]?.(
          "quoted_tuple_vecs",
          '"TEXT"',
          '"3"',
          [
            ["title", "TEXT"],
            ["score", "REAL"],
            { name: "quoted_tuple_vecs.tag", type: "TEXT" },
          ],
        )) as { success: boolean };
        expect(ctQuotedTuple.success).toBe(true);

        // Map metadata in store
        const stMapMeta = (await api.vector["store"]?.(
          "quoted_tuple_vecs",
          "m1",
          [0.1, 0.2, 0.3],
          new Map<string, unknown>([
            ["title", "from_map"],
            ["score", 1.5],
            ["tag", "t1"],
          ]),
        )) as { success: boolean };
        expect(stMapMeta.success).toBe(true);

        // 3-arg (schema, table, optionsObj) and swapped (table, schema, optionsObj) in store
        const st3ArgSchemaTbl = (await api.vector["store"]?.(
          "temp",
          "vec_swapped_temp_p1",
          { id: 901, vector: [1, 0, 0] },
        )) as { success: boolean };
        expect(st3ArgSchemaTbl.success).toBe(true);

        const st3ArgTblSchema = (await api.vector["store"]?.(
          "vec_swapped_temp_p1",
          "temp",
          { id: 902, vector: [0, 1, 0] },
        )) as { success: boolean };
        expect(st3ArgTblSchema.success).toBe(true);

        // 2-part "table.vectorColumn" and 3-part "schema.table.vectorColumn" in table parameter of store
        const st2PartDotCol = (await api.vector["store"]?.(
          "quoted_tuple_vecs.vector",
          "m2",
          [0.4, 0.5, 0.6],
        )) as { success: boolean };
        expect(st2PartDotCol.success).toBe(true);

        const st3PartDotCol = (await api.vector["store"]?.(
          "aux_vec_db.aux_id_emb_only.emb",
          10,
          [1, 0],
        )) as { success: boolean };
        expect(st3PartDotCol.success).toBe(true);

        // Multi-dot and leading-dot table creation, batchStore variadic/Map/3-arg options, search positional 0 minSimilarity, and sub-0.0001 tie-breaker
        const ctMultiDot = (await api.vector["createTable"]?.({
          tableName: "dot.vec.p2",
          dimensions: 3,
          additionalColumns: "label TEXT",
        })) as { success: boolean };
        expect(ctMultiDot.success).toBe(true);

        const ctLeadingDot = (await api.vector["createTable"]?.({
          tableName: ".lead_vec_p2",
          dimensions: 2,
          additionalColumns: "label TEXT",
        })) as { success: boolean };
        expect(ctLeadingDot.success).toBe(true);

        const bsDotVariadic = (await api.vector["batchStore"]?.(
          "dot.vec.p2",
          { id: 1, vector: [1e-300, -1e-300, 0], metadata: { label: "tiny" } },
          [2, [0, 0, 0], { label: "zero" }],
        )) as { success: boolean; stored: number };
        expect(bsDotVariadic.success).toBe(true);
        expect(bsDotVariadic.stored).toBe(2);

        const bsLeadMap = (await api.vector["batchStore"]?.(
          ".lead_vec_p2",
          new Map<number, unknown>([
            [1, { vector: [1, 0], metadata: { label: "l1" } }],
            [2, [0, 1]],
          ]),
        )) as { success: boolean; stored: number };
        expect(bsLeadMap.success).toBe(true);
        expect(bsLeadMap.stored).toBe(2);

        const bs3ArgSchemaOpts = (await api.vector["batchStore"]?.(
          "temp",
          "vec_swapped_temp_p1",
          { data: [{ id: 903, vector: [0, 0, 1] }] },
        )) as { success: boolean; stored: number };
        expect(bs3ArgSchemaOpts.success).toBe(true);
        expect(bs3ArgSchemaOpts.stored).toBe(1);

        const bs3ArgSwappedOpts = (await api.vector["batchStore"]?.(
          "vec_swapped_temp_p1",
          "temp",
          { items: [{ id: 904, vector: [1, 1, 0] }] },
        )) as { success: boolean; stored: number };
        expect(bs3ArgSwappedOpts.success).toBe(true);
        expect(bs3ArgSwappedOpts.stored).toBe(1);

        const sTieBreaker = (await api.vector["search"]?.({
          table: "dot.vec.p2",
          queryVector: [0, 0, 0],
          metric: "euclidean",
        })) as {
          success: boolean;
          count: number;
          rows: { id: number; _similarity: number; _distance: number }[];
        };
        expect(sTieBreaker.success).toBe(true);
        expect(sTieBreaker.count).toBe(2);
        expect(sTieBreaker.rows[0]?.id).toBe(2);
        expect(sTieBreaker.rows[1]?.id).toBe(1);

        const sLeadZeroMinSim = (await api.vector["search"]?.(
          ".lead_vec_p2",
          [1, 0],
          "inner_product",
          0,
          { label: "l1" },
        )) as { success: boolean; count: number; metric: string };
        expect(sLeadZeroMinSim.success).toBe(true);
        expect(sLeadZeroMinSim.count).toBe(1);
        expect(sLeadZeroMinSim.metric).toBe("dot");

        const sSwappedSchema = (await api.vector["search"]?.(
          "vec_swapped_temp_p1",
          "temp",
          [1, 0, 0],
          1,
        )) as { success: boolean; count: number };
        expect(sSwappedSchema.success).toBe(true);
        expect(sSwappedSchema.count).toBe(1);

        // Part 3: vector.get and vector.delete edge cases
        await adapter.executeQuery(`
          CREATE TABLE p3_custom_vecs (
            doc_key TEXT PRIMARY KEY,
            custom_code TEXT,
            emb_data TEXT
          )
        `);
        await adapter.executeWriteQuery(
          `INSERT INTO p3_custom_vecs (doc_key, custom_code, emb_data) VALUES
           ('k1', 'c1', '[0.1, 0.2, 0.3]'),
           ('k2', 'c2', '[0.4, 0.5, 0.6]'),
           ('k3', 'c3', '[0.7, 0.8, 0.9]'),
           ('k4', 'c4', '[1.0, 0.0, 0.0]'),
           ('k5', 'c5', '[0.0, 1.0, 0.0]')`,
        );

        // 1. table omitted or set to schema ("main") with 2-part/3-part qualified columns in get & delete
        const getOmittedTable2Part = (await api.vector["get"]?.({
          idColumn: "p3_custom_vecs.doc_key",
          vectorColumn: "p3_custom_vecs.emb_data",
          id: "k1",
        })) as { success: boolean; id: string; vector: number[] };
        expect(getOmittedTable2Part.success).toBe(true);
        expect(getOmittedTable2Part.id).toBe("k1");
        expect(getOmittedTable2Part.vector).toEqual([0.1, 0.2, 0.3]);

        const getSchemaInTable2Part = (await api.vector["get"]?.({
          table: "main",
          idColumn: "p3_custom_vecs.doc_key",
          vectorColumn: "p3_custom_vecs.emb_data",
          id: "k1",
        })) as { success: boolean; id: string };
        expect(getSchemaInTable2Part.success).toBe(true);
        expect(getSchemaInTable2Part.id).toBe("k1");

        const getTableHasVecCol = (await api.vector["get"]?.({
          table: "p3_custom_vecs.emb_data",
          idColumn: "doc_key",
          id: "k1",
        })) as { success: boolean; id: string };
        expect(getTableHasVecCol.success).toBe(true);

        const getSwappedSchema4Arg = (await api.vector["get"]?.(
          "p3_custom_vecs",
          "main",
          "doc_key",
          "emb_data",
          "k1",
        )) as { success: boolean; id: string };
        expect(getSwappedSchema4Arg.success).toBe(true);

        const getTrailingUndef = (await api.vector["get"]?.(
          "vec_swapped_temp_p1",
          901,
          undefined,
        )) as { success: boolean; id: number };
        expect(getTrailingUndef.success).toBe(true);
        expect(getTrailingUndef.id).toBe(901);

        // 2. delete with Uint8Array, swapped schema, custom idColumn + variadic string IDs, and undefined placeholders
        const delUint8 = (await api.vector["delete"]?.(
          "vec_swapped_temp_p1",
          new Uint8Array([1, 2]),
        )) as { success: boolean; deleted: number };
        expect(delUint8.success).toBe(true);

        const delUndefIdColVariadic = (await api.vector["delete"]?.(
          "vec_swapped_temp_p1",
          undefined,
          901,
          902,
        )) as { success: boolean; deleted: number };
        expect(delUndefIdColVariadic.success).toBe(true);
        expect(delUndefIdColVariadic.deleted).toBe(2);

        const delTrailingNull = (await api.vector["delete"]?.(
          "vec_swapped_temp_p1",
          [903],
          null,
        )) as { success: boolean; deleted: number };
        expect(delTrailingNull.success).toBe(true);
        expect(delTrailingNull.deleted).toBe(1);

        const delSwappedSchema4Arg = (await api.vector["delete"]?.(
          "p3_custom_vecs",
          "main",
          "doc_key",
          "k1",
        )) as { success: boolean; deleted: number };
        expect(delSwappedSchema4Arg.success).toBe(true);
        expect(delSwappedSchema4Arg.deleted).toBe(1);

        const delCustomKeyColVariadicStr = (await api.vector["delete"]?.(
          "p3_custom_vecs",
          "doc_key",
          "k2",
          "k3",
        )) as { success: boolean; deleted: number };
        expect(delCustomKeyColVariadicStr.success).toBe(true);
        expect(delCustomKeyColVariadicStr.deleted).toBe(2);

        const delArbitraryColVariadicStr = (await api.vector["delete"]?.(
          "p3_custom_vecs",
          "custom_code",
          "c4",
          "c5",
        )) as { success: boolean; deleted: number };
        expect(delArbitraryColVariadicStr.success).toBe(true);
        expect(delArbitraryColVariadicStr.deleted).toBe(2);

        const delSchemaInTable2Part = (await api.vector["delete"]?.({
          table: "main",
          idColumn: "p3_custom_vecs.doc_key",
          ids: ["non_existent"],
        })) as { success: boolean; deleted: number };
        expect(delSchemaInTable2Part.success).toBe(true);
        expect(delSchemaInTable2Part.deleted).toBe(0);

        // 3. Hardened get & delete custom column permutations, 2-part table.vecCol with coexisting vector column, and 3-arg variadic/swapped delete
        await adapter.executeQuery(`
          CREATE TABLE p3_nonheur_vecs (
            my_code TEXT PRIMARY KEY,
            num_code INTEGER,
            my_features TEXT,
            vector TEXT
          )
        `);
        await adapter.executeWriteQuery(
          `INSERT INTO p3_nonheur_vecs (my_code, num_code, my_features, vector) VALUES
           ('item_1', 101, '[0.25, 0.75]', '[1.0, 0.0]'),
           ('item_2', 102, '[0.5, 0.5]', '[0.0, 1.0]')`,
        );

        // 2-part table.vecCol on table with custom PK (no "id" col) AND coexisting "vector" col
        const get2PartWithVectorCol = (await api.vector["get"]?.(
          "p3_nonheur_vecs.my_features",
          "my_code",
          "item_1",
        )) as { success: boolean; id: string; vector: number[] };
        expect(get2PartWithVectorCol.success).toBe(true);
        expect(get2PartWithVectorCol.id).toBe("item_1");
        expect(get2PartWithVectorCol.vector).toEqual([0.25, 0.75]);

        // All 4-arg positional permutations with non-heuristic column names (my_code, my_features)
        const getPermVecIdColStr = (await api.vector["get"]?.(
          "p3_nonheur_vecs",
          "my_features",
          "my_code",
          "item_1",
        )) as { success: boolean; id: string; vector: number[] };
        expect(getPermVecIdColStr.success).toBe(true);
        expect(getPermVecIdColStr.vector).toEqual([0.25, 0.75]);

        const getPermVecIdColNum = (await api.vector["get"]?.(
          "p3_nonheur_vecs",
          "my_features",
          "num_code",
          101,
        )) as { success: boolean; id: number; vector: number[] };
        expect(getPermVecIdColNum.success).toBe(true);
        expect(getPermVecIdColNum.vector).toEqual([0.25, 0.75]);

        const getPermStrIdColVec = (await api.vector["get"]?.(
          "p3_nonheur_vecs",
          "item_1",
          "my_code",
          "my_features",
        )) as { success: boolean; id: string; vector: number[] };
        expect(getPermStrIdColVec.success).toBe(true);
        expect(getPermStrIdColVec.vector).toEqual([0.25, 0.75]);

        const getPermVecStrIdCol = (await api.vector["get"]?.(
          "p3_nonheur_vecs",
          "my_features",
          "item_1",
          "my_code",
        )) as { success: boolean; id: string; vector: number[] };
        expect(getPermVecStrIdCol.success).toBe(true);
        expect(getPermVecStrIdCol.vector).toEqual([0.25, 0.75]);

        // Table with both "id" and custom column + "vector" column
        await adapter.executeQuery(`
          CREATE TABLE p3_dual_id_vecs (
            id TEXT PRIMARY KEY,
            custom_code TEXT,
            doc_id INTEGER,
            vector TEXT
          )
        `);
        await adapter.executeWriteQuery(
          `INSERT INTO p3_dual_id_vecs (id, custom_code, doc_id, vector) VALUES
           ('doc_alpha', 'c1', 10, '[1, 2]'),
           ('doc_beta', 'c2', 20, '[3, 4]'),
           ('doc_gamma', 'c3', 30, '[5, 6]'),
           ('doc_delta', 'c4', 40, '[7, 8]')`,
        );

        const getDualIdCustomCol = (await api.vector["get"]?.(
          "p3_dual_id_vecs",
          "custom_code",
          "c1",
        )) as { success: boolean; id: string; vector: number[] };
        expect(getDualIdCustomCol.success).toBe(true);
        expect(getDualIdCustomCol.id).toBe("c1");
        expect(getDualIdCustomCol.vector).toEqual([1, 2]);

        // 3-arg variadic string IDs on default "id" column
        const del3ArgVariadicStrIds = (await api.vector["delete"]?.(
          "p3_dual_id_vecs",
          "doc_alpha",
          "doc_beta",
        )) as { success: boolean; deleted: number };
        expect(del3ArgVariadicStrIds.success).toBe(true);
        expect(del3ArgVariadicStrIds.deleted).toBe(2);

        // 3-arg numeric ID + trailing heuristic idColumn
        const del3ArgNumTrailingHeurCol = (await api.vector["delete"]?.(
          "p3_dual_id_vecs",
          30,
          "doc_id",
        )) as { success: boolean; deleted: number };
        expect(del3ArgNumTrailingHeurCol.success).toBe(true);
        expect(del3ArgNumTrailingHeurCol.deleted).toBe(1);

        // 3-arg string ID + trailing non-heuristic idColumn
        const del3ArgStrTrailingCustomCol = (await api.vector["delete"]?.(
          "p3_dual_id_vecs",
          "c4",
          "custom_code",
        )) as { success: boolean; deleted: number };
        expect(del3ArgStrTrailingCustomCol.success).toBe(true);
        expect(del3ArgStrTrailingCustomCol.deleted).toBe(1);

        // Part 4: vector.count and vector.stats edge cases
        await adapter.executeQuery(`
          CREATE TABLE p4_custom_vecs (
            id INTEGER PRIMARY KEY,
            category TEXT,
            emb_data TEXT,
            dimensions INTEGER DEFAULT 3
          )
        `);
        await adapter.executeWriteQuery(
          `INSERT INTO p4_custom_vecs (id, category, emb_data, dimensions) VALUES
           (1, 'catA', '[3, 4, 0]', 3),
           (2, 'catA', '[0, 6, 8]', 3),
           (3, 'catB', '[1, 2, 3, 4]', 4)`,
        );

        // 1. 2-part "table.vectorColumn" and 3-part "schema.table.vectorColumn" in count, stats, and dimensions
        const cnt2PartDotCol = (await api.vector["count"]?.(
          "p4_custom_vecs.emb_data",
          3,
        )) as { success: boolean; count: number };
        expect(cnt2PartDotCol.success).toBe(true);
        expect(cnt2PartDotCol.count).toBe(2);

        const cnt3PartDotCol = (await api.vector["count"]?.(
          "main.p4_custom_vecs.emb_data",
          4,
        )) as { success: boolean; count: number };
        expect(cnt3PartDotCol.success).toBe(true);
        expect(cnt3PartDotCol.count).toBe(1);

        const st2PartDotColStats = (await api.vector["stats"]?.(
          "p4_custom_vecs.emb_data",
          { category: "catA" },
        )) as {
          success: boolean;
          sampleSize: number;
          dimensions: number;
          magnitudeStats: { min: number; max: number; avg: number };
        };
        expect(st2PartDotColStats.success).toBe(true);
        expect(st2PartDotColStats.sampleSize).toBe(2);
        expect(st2PartDotColStats.dimensions).toBe(3);
        expect(st2PartDotColStats.magnitudeStats.min).toBeCloseTo(5);
        expect(st2PartDotColStats.magnitudeStats.max).toBeCloseTo(10);

        const st3PartDotColStats = (await api.vector["stats"]?.(
          "aux_vec_db.aux_id_emb_only.emb",
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(st3PartDotColStats.success).toBe(true);
        expect(st3PartDotColStats.sampleSize).toBe(2);
        expect(st3PartDotColStats.dimensions).toBe(2);

        const dims2PartDotCol = (await api.vector["dimensions"]?.(
          "p4_custom_vecs.emb_data",
        )) as { success: boolean; dimensions: number | null };
        expect(dims2PartDotCol.success).toBe(true);
        expect(dims2PartDotCol.dimensions).toBeNull(); // mixed 3D and 4D

        // 2. Omitted or null table with 2-part/3-part or outer-quoted vectorColumn, and table="main" + 2-part vectorColumn
        const cntOmittedTbl = (await api.vector["count"]?.({
          table: null,
          vectorColumn: '"p4_custom_vecs.emb_data"',
          dimensions: 3,
        })) as { success: boolean; count: number };
        expect(cntOmittedTbl.success).toBe(true);
        expect(cntOmittedTbl.count).toBe(2);

        const stSchemaInTbl2Part = (await api.vector["stats"]?.({
          table: "main",
          vectorColumn: "p4_custom_vecs.emb_data",
          conditions: { category: "catA" },
        })) as { success: boolean; sampleSize: number };
        expect(stSchemaInTbl2Part.success).toBe(true);
        expect(stSchemaInTbl2Part.sampleSize).toBe(2);

        // 3. Positional Set/Map conditions, redundant vectorColumn in trailing options, vecCol/sample_size aliases, and 4-arg (schema, table, dims/sampleSize, conditions)
        const cntPosMap = (await api.vector["count"]?.(
          "p4_custom_vecs",
          "emb_data",
          new Map([["category", "catA"]]),
        )) as { success: boolean; count: number };
        expect(cntPosMap.success).toBe(true);
        expect(cntPosMap.count).toBe(2);

        const stPosSet = (await api.vector["stats"]?.(
          "p4_custom_vecs",
          "emb_data",
          new Set([{ column: "category", operator: "=", value: "catA" }]),
        )) as { success: boolean; sampleSize: number };
        expect(stPosSet.success).toBe(true);
        expect(stPosSet.sampleSize).toBe(2);

        const stRedundantVecColOpt = (await api.vector["stats"]?.(
          "p4_custom_vecs",
          "emb_data",
          {
            vectorColumn: "emb_data",
            sample_size: 1,
            conditions: { category: "catA" },
          },
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(stRedundantVecColOpt.success).toBe(true);
        expect(stRedundantVecColOpt.sampleSize).toBe(1);
        expect(stRedundantVecColOpt.dimensions).toBe(3);

        const cntRedundantVecColOpt = (await api.vector["count"]?.(
          "p4_custom_vecs",
          "emb_data",
          {
            vecCol: "emb_data",
            dims: 3,
          },
        )) as { success: boolean; count: number };
        expect(cntRedundantVecColOpt.success).toBe(true);
        expect(cntRedundantVecColOpt.count).toBe(2);

        const cntSchemaTblDimsCond = (await api.vector["count"]?.(
          "main",
          "p4_custom_vecs",
          3,
          { category: "catA" },
        )) as { success: boolean; count: number };
        expect(cntSchemaTblDimsCond.success).toBe(true);
        expect(cntSchemaTblDimsCond.count).toBe(2);

        const stSwappedSchemaSampleCond = (await api.vector["stats"]?.(
          "aux_vecs",
          "aux_vec_db",
          1,
          "id >= 1",
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(stSwappedSchemaSampleCond.success).toBe(true);
        expect(stSwappedSchemaSampleCond.sampleSize).toBe(1);
        expect(stSwappedSchemaSampleCond.dimensions).toBe(3);

        // 4. Set and quote-aware CSV returnColumns in vector.search, plus 5-arg attached-DB batchStore with trailing column options
        await api.schema["createTable"]?.({
          schema: "aux_vec_db",
          tableName: "aux_cust_vecs",
          columns: [
            { name: "doc_id", type: "INTEGER", primaryKey: true },
            { name: "emb", type: "TEXT" },
            { name: "col,with,comma", type: "TEXT" },
          ],
        });
        const bsAttachedOpts = (await api.vector["batchStore"]?.(
          "aux_vec_db",
          "aux_cust_vecs",
          "emb",
          [
            {
              id: 10,
              vector: [1, 0],
              metadata: { "col,with,comma": "comma_val" },
            },
          ],
          { idColumn: "doc_id" },
        )) as { success: boolean; stored: number };
        expect(bsAttachedOpts.success).toBe(true);
        expect(bsAttachedOpts.stored).toBe(1);

        const sSetOpt = (await api.vector["search"]?.({
          schema: "aux_vec_db",
          table: "aux_cust_vecs",
          vectorColumn: "emb",
          queryVector: [1, 0],
          returnColumns: new Set(["doc_id", "col,with,comma"]),
        })) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(sSetOpt.success).toBe(true);
        expect(sSetOpt.rows[0]?.["doc_id"]).toBe(10);
        expect(sSetOpt.rows[0]?.["col,with,comma"]).toBe("comma_val");

        const sSetPos = (await api.vector["search"]?.(
          "aux_vec_db",
          "aux_cust_vecs",
          "emb",
          [1, 0],
          new Set(["doc_id", "col,with,comma"]),
        )) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(sSetPos.success).toBe(true);
        expect(sSetPos.rows[0]?.["doc_id"]).toBe(10);
        expect(sSetPos.rows[0]?.["col,with,comma"]).toBe("comma_val");

        const sQuotedCsv = (await api.vector["search"]?.({
          schema: "aux_vec_db",
          table: "aux_cust_vecs",
          vectorColumn: "emb",
          queryVector: [1, 0],
          returnColumns: '"doc_id", "col,with,comma"',
        })) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(sQuotedCsv.success).toBe(true);
        expect(sQuotedCsv.rows[0]?.["doc_id"]).toBe(10);
        expect(sQuotedCsv.rows[0]?.["col,with,comma"]).toBe("comma_val");

        // 5. Multi-dot table.column / schema.table.column, swapped (dottedTable, schema), ("temp", "vector"), and condition map column-key traps
        await adapter.executeQuery(
          'CREATE TABLE "dot.tbl" (id INTEGER PRIMARY KEY, "vec.col" TEXT, vec TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO "dot.tbl" VALUES (1, \'[1, 2, 3]\', \'[4, 5]\')',
        );
        await adapter.executeQuery(
          'CREATE TABLE norm_dot_tbl (id INTEGER PRIMARY KEY, "vec.col" TEXT)',
        );
        await adapter.executeWriteQuery(
          "INSERT INTO norm_dot_tbl VALUES (1, '[1, 2]')",
        );
        await adapter.executeQuery(
          'CREATE TABLE aux_vec_db."aux.dot.tbl" (id INTEGER PRIMARY KEY, vector TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO aux_vec_db."aux.dot.tbl" VALUES (1, \'[7, 8, 9]\')',
        );
        await adapter.executeQuery(
          'CREATE TEMP TABLE "vector" (id INTEGER PRIMARY KEY, vector TEXT)',
        );
        await adapter.executeWriteQuery(
          'INSERT INTO temp."vector" VALUES (1, \'[10, 20]\')',
        );
        await adapter.executeQuery(
          'CREATE TABLE cond_col_trap (id INTEGER PRIMARY KEY, vector TEXT, col TEXT, "column" TEXT, dims INTEGER, "limit" INTEGER)',
        );
        await adapter.executeWriteQuery(
          "INSERT INTO cond_col_trap VALUES (1, '[1, 0]', 'target', 'c1', 99, 10), (2, '[0, 1]', 'other', 'c2', 10, 20)",
        );

        // Multi-dot 1-arg and 2-arg count & stats
        const cntDotBoth1Arg = (await api.vector["count"]?.(
          "dot.tbl.vec.col",
        )) as { success: boolean; count: number };
        expect(cntDotBoth1Arg.success).toBe(true);
        expect(cntDotBoth1Arg.count).toBe(1);

        const stDotBoth1Arg = (await api.vector["stats"]?.(
          "dot.tbl.vec.col",
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(stDotBoth1Arg.success).toBe(true);
        expect(stDotBoth1Arg.dimensions).toBe(3);

        const cntDotBoth2Arg = (await api.vector["count"]?.(
          "main",
          "dot.tbl.vec.col",
        )) as { success: boolean; count: number };
        expect(cntDotBoth2Arg.success).toBe(true);
        expect(cntDotBoth2Arg.count).toBe(1);

        const stDotBoth2Arg = (await api.vector["stats"]?.(
          "main",
          "dot.tbl.vec.col",
        )) as { success: boolean; sampleSize: number; dimensions: number };
        expect(stDotBoth2Arg.success).toBe(true);
        expect(stDotBoth2Arg.dimensions).toBe(3);

        const cntDotTblNormCol1Arg = (await api.vector["count"]?.(
          "dot.tbl.vec",
        )) as { success: boolean; count: number };
        expect(cntDotTblNormCol1Arg.success).toBe(true);
        expect(cntDotTblNormCol1Arg.count).toBe(1);

        const stNormTblDotCol1Arg = (await api.vector["stats"]?.(
          "norm_dot_tbl.vec.col",
        )) as { success: boolean; dimensions: number };
        expect(stNormTblDotCol1Arg.success).toBe(true);
        expect(stNormTblDotCol1Arg.dimensions).toBe(2);

        // Swapped (dottedTable, schema) in 2-arg and 3-arg count & stats
        const cntSwappedDot2Arg = (await api.vector["count"]?.(
          "aux.dot.tbl",
          "aux_vec_db",
        )) as { success: boolean; count: number };
        expect(cntSwappedDot2Arg.success).toBe(true);
        expect(cntSwappedDot2Arg.count).toBe(1);

        const stSwappedDot2Arg = (await api.vector["stats"]?.(
          "aux.dot.tbl",
          "aux_vec_db",
        )) as { success: boolean; dimensions: number };
        expect(stSwappedDot2Arg.success).toBe(true);
        expect(stSwappedDot2Arg.dimensions).toBe(3);

        const cntSwappedDot3Arg = (await api.vector["count"]?.(
          "aux.dot.tbl",
          "aux_vec_db",
          "vector",
        )) as { success: boolean; count: number };
        expect(cntSwappedDot3Arg.success).toBe(true);
        expect(cntSwappedDot3Arg.count).toBe(1);

        const stSwappedDot3Arg = (await api.vector["stats"]?.(
          "aux.dot.tbl",
          "aux_vec_db",
          "vector",
        )) as { success: boolean; dimensions: number };
        expect(stSwappedDot3Arg.success).toBe(true);
        expect(stSwappedDot3Arg.dimensions).toBe(3);

        // Schema-first ("temp", "vector") when table is literally named "vector"
        const cntTempVectorTbl = (await api.vector["count"]?.(
          "temp",
          "vector",
        )) as { success: boolean; count: number };
        expect(cntTempVectorTbl.success).toBe(true);
        expect(cntTempVectorTbl.count).toBe(1);

        const stTempVectorTbl = (await api.vector["stats"]?.(
          "temp",
          "vector",
        )) as { success: boolean; dimensions: number };
        expect(stTempVectorTbl.success).toBe(true);
        expect(stTempVectorTbl.dimensions).toBe(2);

        const dimTempVectorTbl = (await api.vector["dimensions"]?.(
          "temp",
          "vector",
        )) as { success: boolean; dimensions: number };
        expect(dimTempVectorTbl.success).toBe(true);
        expect(dimTempVectorTbl.dimensions).toBe(2);

        // Condition maps with column names "col", "column", "dims", "limit" after positional args
        const cntCondCol = (await api.vector["count"]?.(
          "cond_col_trap",
          "vector",
          { col: "target" },
        )) as { success: boolean; count: number };
        expect(cntCondCol.success).toBe(true);
        expect(cntCondCol.count).toBe(1);

        const cntCondColumn = (await api.vector["count"]?.(
          "cond_col_trap",
          "vector",
          { column: "c1" },
        )) as { success: boolean; count: number };
        expect(cntCondColumn.success).toBe(true);
        expect(cntCondColumn.count).toBe(1);

        const stCondCol = (await api.vector["stats"]?.(
          "cond_col_trap",
          "vector",
          { col: "target" },
        )) as { success: boolean; sampleSize: number };
        expect(stCondCol.success).toBe(true);
        expect(stCondCol.sampleSize).toBe(1);

        const cntCondDimsCol = (await api.vector["count"]?.(
          "cond_col_trap",
          "vector",
          2,
          { dims: 99 },
        )) as { success: boolean; count: number };
        expect(cntCondDimsCol.success).toBe(true);
        expect(cntCondDimsCol.count).toBe(1);

        const stCondLimitCol = (await api.vector["stats"]?.(
          "cond_col_trap",
          "vector",
          5,
          { limit: 10 },
        )) as { success: boolean; sampleSize: number };
        expect(stCondLimitCol.success).toBe(true);
        expect(stCondLimitCol.sampleSize).toBe(1);

        // 6. Map/JSON-string alias unwrapping (dims, limit, sample, filter, where), leading undefined/null, and 3-arg redundant table options in count/stats/dimensions
        const cntMapAliases = (await api.vector["count"]?.(
          new Map<string, unknown>([
            ["tbl", "p4_custom_vecs"],
            ["col", "emb_data"],
            ["dims", 4],
          ]),
        )) as { success: boolean; count: number };
        expect(cntMapAliases.success).toBe(true);
        expect(cntMapAliases.count).toBe(1);

        const cntJsonAliases = (await api.vector["count"]?.(
          JSON.stringify({
            tbl: "p4_custom_vecs",
            col: "emb_data",
            dims: 3,
            filter: { category: "catA" },
          }),
        )) as { success: boolean; count: number };
        expect(cntJsonAliases.success).toBe(true);
        expect(cntJsonAliases.count).toBe(2);

        const stMapAliases = (await api.vector["stats"]?.(
          new Map<string, unknown>([
            ["tbl", "p4_custom_vecs"],
            ["col", "emb_data"],
            ["limit", 1],
            ["filter", { category: "catA" }],
          ]),
        )) as { success: boolean; sampleSize: number };
        expect(stMapAliases.success).toBe(true);
        expect(stMapAliases.sampleSize).toBe(1);

        const stJsonAliases = (await api.vector["stats"]?.(
          JSON.stringify({
            tbl: "p4_custom_vecs",
            col: "emb_data",
            sample: 1,
            where: "id <= 2",
          }),
        )) as { success: boolean; sampleSize: number };
        expect(stJsonAliases.success).toBe(true);
        expect(stJsonAliases.sampleSize).toBe(1);

        const cntLeadingUndef = (await api.vector["count"]?.(
          undefined,
          "p4_custom_vecs",
          "emb_data",
          3,
        )) as { success: boolean; count: number };
        expect(cntLeadingUndef.success).toBe(true);
        expect(cntLeadingUndef.count).toBe(2);

        const stLeadingNull = (await api.vector["stats"]?.(
          null,
          "p4_custom_vecs",
          "emb_data",
          1,
        )) as { success: boolean; sampleSize: number };
        expect(stLeadingNull.success).toBe(true);
        expect(stLeadingNull.sampleSize).toBe(1);

        const cntRedundantSchemaTblOpts1 = (await api.vector["count"]?.(
          "aux_vec_db",
          "aux_cust_vecs",
          { table: "aux_cust_vecs", vectorColumn: "emb", dimensions: 2 },
        )) as { success: boolean; count: number };
        expect(cntRedundantSchemaTblOpts1.success).toBe(true);
        expect(cntRedundantSchemaTblOpts1.count).toBe(1);

        const cntRedundantSchemaTblOpts2 = (await api.vector["count"]?.(
          "aux_cust_vecs",
          "aux_vec_db",
          { table: "aux_cust_vecs", vectorColumn: "emb", dimensions: 2 },
        )) as { success: boolean; count: number };
        expect(cntRedundantSchemaTblOpts2.success).toBe(true);
        expect(cntRedundantSchemaTblOpts2.count).toBe(1);

        const stRedundantSchemaTblOpts1 = (await api.vector["stats"]?.(
          "aux_vec_db",
          "aux_cust_vecs",
          { table: "aux_cust_vecs", vectorColumn: "emb", sampleSize: 1 },
        )) as { success: boolean; sampleSize: number };
        expect(stRedundantSchemaTblOpts1.success).toBe(true);
        expect(stRedundantSchemaTblOpts1.sampleSize).toBe(1);

        const stRedundantSchemaTblOpts2 = (await api.vector["stats"]?.(
          "aux_cust_vecs",
          "aux_vec_db",
          { table: "aux_cust_vecs", vectorColumn: "emb", sampleSize: 1 },
        )) as { success: boolean; sampleSize: number };
        expect(stRedundantSchemaTblOpts2.success).toBe(true);
        expect(stRedundantSchemaTblOpts2.sampleSize).toBe(1);

        const dimRedundantSchemaTblOptsAttached = (await api.vector[
          "dimensions"
        ]?.("aux_cust_vecs", "aux_vec_db", {
          table: "aux_cust_vecs",
          vectorColumn: "emb",
        })) as { success: boolean; dimensions: number };
        expect(dimRedundantSchemaTblOptsAttached.success).toBe(true);
        expect(dimRedundantSchemaTblOptsAttached.dimensions).toBe(2);

        const cntUnqualPosQualOpt = (await api.vector["count"]?.(
          "p4_custom_vecs",
          {
            table: "main.p4_custom_vecs",
            vectorColumn: "emb_data",
            dimensions: 3,
          },
        )) as { success: boolean; count: number };
        expect(cntUnqualPosQualOpt.success).toBe(true);
        expect(cntUnqualPosQualOpt.count).toBe(2);

        // Single-arg tuple/Set/Map and Set-tuple item unwrapping for batchStore and search
        const bsSingleTuple = (await api.vector["batchStore"]?.([
          "aux_vec_db.aux_vecs",
          [
            new Set([101, [1, 0, 0]]),
            new Map<string, unknown>([
              ["id", 102],
              ["vector", [0, 1, 0]],
            ]),
          ],
        ])) as { success: boolean; stored: number };
        expect(bsSingleTuple.success).toBe(true);
        expect(bsSingleTuple.stored).toBe(2);

        const bsSingleSet = (await api.vector["batchStore"]?.(
          new Set(["aux_vec_db.aux_vecs", new Set([103, [0, 0, 1]])]),
        )) as { success: boolean; stored: number };
        expect(bsSingleSet.success).toBe(true);
        expect(bsSingleSet.stored).toBe(1);

        const bsTableTupleWithSibling = (await api.vector["batchStore"]?.({
          table: ["p4_custom_vecs", "id", "emb_data"],
          items: [{ id: 104, vector: [0.5, 0.5, 0], metadata: { category: "catC" } }],
        })) as { success: boolean; stored: number };
        expect(bsTableTupleWithSibling.success).toBe(true);
        expect(bsTableTupleWithSibling.stored).toBe(1);

        const searchSingleTuple = (await api.vector["search"]?.([
          "aux_vec_db.aux_vecs",
          [1, 0, 0],
          "yes",
        ])) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(searchSingleTuple.success).toBe(true);
        expect(Array.isArray(searchSingleTuple.rows[0]?.["vector"])).toBe(true);

        const searchSingleSet = (await api.vector["search"]?.(
          new Set(["aux_vec_db.aux_vecs", [1, 0, 0]]),
        )) as { success: boolean; count: number };
        expect(searchSingleSet.success).toBe(true);
        expect(searchSingleSet.count).toBeGreaterThan(0);

        const searchTableWrappedTuple = (await api.vector["search"]?.({
          table: ["aux_vec_db.aux_vecs", [1, 0, 0]],
          metric: new Set(["cosine"]),
          limit: [2],
          includeVector: [1],
        })) as {
          success: boolean;
          count: number;
          rows: Record<string, unknown>[];
        };
        expect(searchTableWrappedTuple.success).toBe(true);
        expect(searchTableWrappedTuple.count).toBe(2);
        expect(Array.isArray(searchTableWrappedTuple.rows[0]?.["vector"])).toBe(
          true,
        );

        // Single-arg tuple/Set/1-element Set object unwrapping for get and delete
        const getSingleTuple = (await api.vector["get"]?.([
          "p4_custom_vecs",
          "emb_data",
          1,
        ])) as { success: boolean; id: number; vector: number[] };
        expect(getSingleTuple.success).toBe(true);
        expect(getSingleTuple.id).toBe(1);

        const getSingleSetTuple = (await api.vector["get"]?.(
          new Set(["p4_custom_vecs", "emb_data", 1]),
        )) as { success: boolean; id: number; vector: number[] };
        expect(getSingleSetTuple.success).toBe(true);
        expect(getSingleSetTuple.id).toBe(1);

        const getSingleSetObj = (await api.vector["get"]?.(
          new Set([
            { table: "p4_custom_vecs", vectorColumn: "emb_data", id: 1 },
          ]),
        )) as { success: boolean; id: number; vector: number[] };
        expect(getSingleSetObj.success).toBe(true);

        const delSingleTuple = (await api.vector["delete"]?.([
          "aux_vec_db.aux_vecs",
          [101],
        ])) as { success: boolean; deleted: number };
        expect(delSingleTuple.success).toBe(true);
        expect(delSingleTuple.deleted).toBe(1);

        const delSingleSetTuple = (await api.vector["delete"]?.(
          new Set(["aux_vec_db.aux_vecs", [102]]),
        )) as { success: boolean; deleted: number };
        expect(delSingleSetTuple.success).toBe(true);
        expect(delSingleSetTuple.deleted).toBe(1);

        const delSingleSetObj = (await api.vector["delete"]?.(
          new Set([{ table: "aux_vec_db.aux_vecs", ids: [103] }]),
        )) as { success: boolean; deleted: number };
        expect(delSingleSetObj.success).toBe(true);
        expect(delSingleSetObj.deleted).toBe(1);

        // rowid lookup when lookupId string ("1") matches a column name in the table
        await adapter.executeWriteQuery(
          `CREATE TABLE rowid_col_shadow ("1" TEXT, vec TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO rowid_col_shadow ("1", vec) VALUES ('val', '[0.5, 0.5]')`,
        );
        const rowidShadowGet = (await api.vector["get"]?.(
          "rowid_col_shadow",
          "rowid",
          "vec",
          "1",
        )) as { success: boolean; vector: number[] };
        expect(rowidShadowGet.success).toBe(true);
        expect(rowidShadowGet.vector).toEqual([0.5, 0.5]);

        // Attached DB schema-first and swapped get/delete with string IDs when table exists in both main and attached DB
        await adapter.executeWriteQuery(
          `CREATE TABLE main.shared_str_vecs (id TEXT PRIMARY KEY, slug TEXT, vector TEXT, features TEXT)`,
        );
        await adapter.executeWriteQuery(
          `CREATE TABLE aux_vec_db.shared_str_vecs (id TEXT PRIMARY KEY, slug TEXT, vector TEXT, features TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO main.shared_str_vecs VALUES ('s1', 'main_s1', '[1, 0]', '[10, 20]')`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO aux_vec_db.shared_str_vecs VALUES ('s1', 'aux_s1', '[0, 1]', '[30, 40]'), ('s2', 'aux_s2', '[0, 2]', '[50, 60]'), ('s3', 'aux_s3', '[0, 3]', '[70, 80]')`,
        );

        const getAttached4SchemaFirstStrId = (await api.vector["get"]?.(
          "aux_vec_db",
          "shared_str_vecs",
          "s1",
          "features",
        )) as { success: boolean; vector: number[] };
        expect(getAttached4SchemaFirstStrId.success).toBe(true);
        expect(getAttached4SchemaFirstStrId.vector).toEqual([30, 40]);

        const getAttached4SwappedStrId = (await api.vector["get"]?.(
          "shared_str_vecs",
          "aux_vec_db",
          "s1",
          "features",
        )) as { success: boolean; vector: number[] };
        expect(getAttached4SwappedStrId.success).toBe(true);
        expect(getAttached4SwappedStrId.vector).toEqual([30, 40]);

        const delAttachedSwappedStrId = (await api.vector["delete"]?.(
          "shared_str_vecs",
          "aux_vec_db",
          "s1",
        )) as { success: boolean; deleted: number };
        expect(delAttachedSwappedStrId.success).toBe(true);
        expect(delAttachedSwappedStrId.deleted).toBe(1);

        const mainStillExists = await adapter.executeReadQuery(
          `SELECT COUNT(*) AS cnt FROM main.shared_str_vecs WHERE id = 's1'`,
        );
        expect(mainStillExists.rows?.[0]?.["cnt"]).toBe(1);

        const delAttachedSchemaFirstCustomColStrIds = (await api.vector[
          "delete"
        ]?.(
          "aux_vec_db",
          "shared_str_vecs",
          "slug",
          "aux_s2",
          "aux_s3",
        )) as { success: boolean; deleted: number };
        expect(delAttachedSchemaFirstCustomColStrIds.success).toBe(true);
        expect(delAttachedSchemaFirstCustomColStrIds.deleted).toBe(2);
      } finally {
        await api.admin["detach"]?.("aux_vec_db");
      }
    });
  });
});

