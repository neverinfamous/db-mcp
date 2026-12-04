import { describe, it, expect } from "vitest";
import {
  VectorStoreValidationSchema,
  VectorBatchStoreValidationSchema,
  VectorCountValidationSchema,
  VectorStatsValidationSchema,
  VectorDimensionsValidationSchema,
  VectorDeleteValidationSchema,
  VectorCreateTableValidationSchema,
  VectorGetValidationSchema,
  VectorDistanceValidationSchema,
  VectorNormalizeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/vector.js";

describe("Vector Schemas Coercion", () => {
  it("should coerce number arrays", () => {
    // stringified JSON array
    const result = VectorStoreValidationSchema.parse({
      table: "t",
      idColumn: "id",
      vectorColumn: "v",
      id: "1",
      vector: "[1, 2, 3]",
    });
    expect(result.vector).toEqual([1, 2, 3]);

    // Already array
    const result2 = VectorStoreValidationSchema.parse({
      table: "t",
      idColumn: "id",
      vectorColumn: "v",
      id: "1",
      vector: [1, 2, 3],
    });
    expect(result2.vector).toEqual([1, 2, 3]);

    // Invalid JSON defaults back to original value (which throws ZodError in parse, so let's use safeParse)
    const badParse = VectorStoreValidationSchema.safeParse({
      table: "t",
      idColumn: "id",
      vectorColumn: "v",
      id: "1",
      vector: "invalid-json",
    });
    expect(badParse.success).toBe(false);
  });

  it("should coerce plain arrays", () => {
    // Stringified array
    const result = VectorBatchStoreValidationSchema.parse({
      table: "t",
      idColumn: "id",
      vectorColumn: "v",
      items: '[{"id": 1, "vector": [1,2]}]',
    });
    expect(result.items).toEqual([{ id: 1, vector: [1, 2] }]);

    // Invalid JSON for array coercion
    const badParse = VectorBatchStoreValidationSchema.safeParse({
      table: "t",
      idColumn: "id",
      vectorColumn: "v",
      items: "invalid-json",
    });
    expect(badParse.success).toBe(false);
    
    // Array coercion for ids
    const deleteResult = VectorDeleteValidationSchema.parse({
      table: "t",
      idColumn: "id",
      ids: '["a", "b"]'
    });
    expect(deleteResult.ids).toEqual(["a", "b"]);
  });

  it("should coerce numbers", () => {
    // Stringified number
    const result = VectorCountValidationSchema.parse({
      table: "t",
      dimensions: "100",
    });
    expect(result.dimensions).toBe(100);

    // Blank string rejected rather than silently dropped
    const blankParse = VectorCountValidationSchema.safeParse({
      table: "t",
      dimensions: " ",
    });
    expect(blankParse.success).toBe(false);

    // Invalid number string
    const badParse = VectorCountValidationSchema.safeParse({
      table: "t",
      dimensions: "not-a-number",
    });
    expect(badParse.success).toBe(false);

    // VectorCreateTableSchema string dimension coercion
    const createResult = VectorCreateTableValidationSchema.parse({
      tableName: "t",
      dimensions: "256",
    });
    expect(createResult.dimensions).toBe(256);
  });

  it("should resolve table and tableName aliases", () => {
    // VectorCreateTableSchema: table -> tableName
    const createResult = VectorCreateTableValidationSchema.parse({
      table: "alias_table",
      dimensions: 128,
    });
    expect(createResult.tableName).toBe("alias_table");

    // VectorCreateTableSchema: schema + table alias -> scoped tableName
    const createScopedAlias = VectorCreateTableValidationSchema.parse({
      schema: "temp",
      table: "alias_table",
      dims: 6n,
    });
    expect(createScopedAlias.tableName).toBe("temp.alias_table");
    expect(createScopedAlias.dimensions).toBe(6);

    // VectorStoreSchema: tableName -> table
    const storeResult = VectorStoreValidationSchema.parse({
      tableName: "alias_store",
      idColumn: "id",
      vectorColumn: "vec",
      id: 1,
      vector: [0.1, 0.2],
    });
    expect(storeResult.table).toBe("alias_store");

    // VectorGetValidationSchema: tableName -> table, id_column -> idColumn, vector_column -> vectorColumn
    const getResult = VectorGetValidationSchema.parse({
      tableName: "alias_get",
      id_column: "row_id",
      vector_column: "emb",
      id: 42,
    });
    expect(getResult.table).toBe("alias_get");
    expect(getResult.idColumn).toBe("row_id");
    expect(getResult.vectorColumn).toBe("emb");
    expect(getResult.id).toBe(42);

    // VectorDeleteValidationSchema: tableName -> table, id_column -> idColumn, id -> ids
    const deleteResult1 = VectorDeleteValidationSchema.parse({
      tableName: "alias_del",
      id_column: "row_id",
      id: 99,
    });
    expect(deleteResult1.table).toBe("alias_del");
    expect(deleteResult1.idColumn).toBe("row_id");
    expect(deleteResult1.ids).toEqual([99]);

    // VectorDeleteValidationSchema: single string id coercion
    const deleteResult2 = VectorDeleteValidationSchema.parse({
      table: "t",
      idColumn: "id",
      ids: "single_id",
    });
    expect(deleteResult2.ids).toEqual(["single_id"]);

    // VectorNormalizeValidationSchema: vec -> vector
    const normResult = VectorNormalizeValidationSchema.parse({
      vec: [1, 2, 3],
    });
    expect(normResult.vector).toEqual([1, 2, 3]);

    // VectorDistanceValidationSchema: v1/v2, vec1/vec2, a/b, metric trimming
    const distResult1 = VectorDistanceValidationSchema.parse({
      v1: [1, 2],
      v2: [3, 4],
      metric: "  Euclidean  ",
    });
    expect(distResult1.vector1).toEqual([1, 2]);
    expect(distResult1.vector2).toEqual([3, 4]);
    expect(distResult1.metric).toBe("euclidean");

    const distResult2 = VectorDistanceValidationSchema.parse({
      a: ["1", "2"],
      b: "3, 4",
    });
    expect(distResult2.vector1).toEqual([1, 2]);
    expect(distResult2.vector2).toEqual([3, 4]);
    expect(distResult2.metric).toBe("cosine");

    const distMapResult = VectorDistanceValidationSchema.parse(
      new Map<string, unknown>([
        ["v1", [0, 0]],
        ["v2", [3, 4]],
        ["metric", "`euclid`"],
      ]),
    );
    expect(distMapResult.vector1).toEqual([0, 0]);
    expect(distMapResult.vector2).toEqual([3, 4]);
    expect(distMapResult.metric).toBe("euclidean");

    const distJsonObjResult = VectorDistanceValidationSchema.parse(
      '{"left":[1,0],"right":[0,1],"type":"cos_sim"}',
    );
    expect(distJsonObjResult.vector1).toEqual([1, 0]);
    expect(distJsonObjResult.vector2).toEqual([0, 1]);
    expect(distJsonObjResult.metric).toBe("cosine");

    const distWrappedResult = VectorDistanceValidationSchema.parse({
      vector1: { vector: [0, 0], dimensions: 2 },
      vector2: { normalized: [3, 4], originalMagnitude: 5 },
      metric: "scalar_product",
    });
    expect(distWrappedResult.vector1).toEqual([0, 0]);
    expect(distWrappedResult.vector2).toEqual([3, 4]);
    expect(distWrappedResult.metric).toBe("dot");

    // VectorCountSchema: name -> table, embeddingColumn -> vectorColumn, dims -> dimensions
    const countResult = VectorCountValidationSchema.parse({
      name: "alias_count",
      embeddingColumn: "emb",
      dims: "8",
      conditions: [{ column: "category", operator: "=", value: "tech" }],
    });
    expect(countResult.table).toBe("alias_count");
    expect(countResult.vectorColumn).toBe("emb");
    expect(countResult.dimensions).toBe(8);
    expect(countResult.conditions).toHaveLength(1);

    // VectorStatsSchema: default vectorColumn ("vector") and aliases
    const statsDefault = VectorStatsValidationSchema.parse({
      table: "default_stats_tbl",
    });
    expect(statsDefault.vectorColumn).toBe("vector");
    expect(statsDefault.sampleSize).toBe(100);

    const statsAliases = VectorStatsValidationSchema.parse({
      name: "alias_stats",
      col: "embedding",
      limit: "25",
    });
    expect(statsAliases.table).toBe("alias_stats");
    expect(statsAliases.vectorColumn).toBe("embedding");
    expect(statsAliases.sampleSize).toBe(25);

    // VectorDimensionsValidationSchema: default vectorColumn ("vector") and aliases
    const dimsDefault = VectorDimensionsValidationSchema.parse({
      table: "default_dims_tbl",
    });
    expect(dimsDefault.vectorColumn).toBe("vector");

    const dimsAliases = VectorDimensionsValidationSchema.parse({
      name: "alias_dims",
      embeddingColumn: "emb_col",
    });
    expect(dimsAliases.table).toBe("alias_dims");
    expect(dimsAliases.vectorColumn).toBe("emb_col");

    // VectorCountSchema and VectorStatsSchema: condition/filter/where aliases
    expect(
      VectorCountValidationSchema.parse({
        table: "t",
        where: "category = 'tech'",
      }).whereClause,
    ).toBe("category = 'tech'");
    expect(
      VectorCountValidationSchema.parse({
        table: "t",
        filter: { category: "tech" },
      }).conditions,
    ).toEqual([{ column: "category", operator: "=", value: "tech" }]);
    expect(
      VectorStatsValidationSchema.parse({
        table: "t",
        condition: "id > 5",
      }).whereClause,
    ).toBe("id > 5");
    expect(
      VectorStatsValidationSchema.parse({
        table: "t",
        where: { category: "science" },
      }).conditions,
    ).toEqual([{ column: "category", operator: "=", value: "science" }]);

    // VectorNormalizeValidationSchema: embedding/values/data/input aliases and DataView/bracketed CSV coercion
    expect(VectorNormalizeValidationSchema.parse({ embedding: [3, 4] }).vector).toEqual([
      3, 4,
    ]);
    expect(VectorNormalizeValidationSchema.parse({ values: "[3, 4,]" }).vector).toEqual([
      3, 4,
    ]);
    const f32 = new Float32Array([3, 4]);
    const dv = new DataView(f32.buffer);
    expect(VectorNormalizeValidationSchema.parse({ data: dv }).vector).toEqual([3, 4]);
    expect(
      VectorNormalizeValidationSchema.safeParse({ input: "[3, 4" }).success,
    ).toBe(false);

    // vecCol, vec_col, embeddingCol, embedding_col, id_col aliases
    const getVecCol = VectorGetValidationSchema.parse({
      tableName: "test_embeddings",
      id_col: "doc_id",
      vecCol: "embedding",
      rowId: "1",
      db: "main",
    });
    expect(getVecCol.table).toBe("main.test_embeddings");
    expect(getVecCol.idColumn).toBe("doc_id");
    expect(getVecCol.vectorColumn).toBe("embedding");
    expect(getVecCol.id).toBe("1");

    const getEmbCol = VectorGetValidationSchema.parse({
      table: "test_embeddings",
      embedding_col: "emb_vec",
      id: 2,
    });
    expect(getEmbCol.vectorColumn).toBe("emb_vec");

    const delIdCol = VectorDeleteValidationSchema.parse({
      table: "test_embeddings",
      id_col: "doc_id",
      ids: [1, 2],
    });
    expect(delIdCol.idColumn).toBe("doc_id");

    // VectorGetValidationSchema: single-element array/Set/Uint8Array/TypedArray coercion and ids/rowIds/vectorIds aliases
    expect(
      VectorGetValidationSchema.parse({
        table: "test_embeddings",
        ids: [42],
      }).id,
    ).toBe(42);
    expect(
      VectorGetValidationSchema.parse({
        table: "test_embeddings",
        rowIds: new Set(["doc_alpha"]),
      }).id,
    ).toBe("doc_alpha");
    expect(
      VectorGetValidationSchema.parse({
        table: "test_embeddings",
        vectorIds: new Uint8Array([9]),
      }).id,
    ).toBe(9);
    expect(
      VectorGetValidationSchema.parse({
        table: "test_embeddings",
        id: new Int32Array([15]),
      }).id,
    ).toBe(15);
    expect(
      VectorGetValidationSchema.safeParse({
        table: "test_embeddings",
        id: [],
      }).success,
    ).toBe(false);
    expect(
      VectorGetValidationSchema.safeParse({
        table: "test_embeddings",
        id: [1, 2],
      }).success,
    ).toBe(false);

    // VectorDistanceValidationSchema: wrapped document objects with metadata keys colliding with generic aliases (type, mode, source, items, values)
    const wrappedDoc1 = {
      id: 1,
      type: "article",
      mode: "draft",
      source: "Smith, John",
      items: ["tag1", "tag2"],
      values: "alpha, beta",
      vector: [3, 0],
    };
    const wrappedDoc2 = {
      id: 2,
      type: "article",
      mode: "published",
      source: "wikipedia",
      x: 10,
      y: 20,
      vector: [0, 4],
    };
    const distWrappedDocs = VectorDistanceValidationSchema.parse({
      vector1: wrappedDoc1,
      vector2: wrappedDoc2,
    });
    expect(distWrappedDocs.vector1).toEqual([3, 0]);
    expect(distWrappedDocs.vector2).toEqual([0, 4]);
    expect(distWrappedDocs.metric).toBe("cosine");

    const distWrappedValidGenericMetric = VectorDistanceValidationSchema.parse({
      vector1: { vector: [3, 0], type: "l2_distance" },
      vector2: { vector: [0, 4], mode: "draft" },
    });
    expect(distWrappedValidGenericMetric.metric).toBe("euclidean");

    expect(
      VectorDistanceValidationSchema.safeParse({
        vector1: { vector: [3, 0], metric: "invalid_metric" },
        vector2: { vector: [0, 4] },
      }).success,
    ).toBe(false);

    // Tuple of wrapped vectors preserving embedded metric
    const distTupleWrappedMetric = VectorDistanceValidationSchema.parse([
      { vector: [3, 0], metric: "l2_distance" },
      { vector: [0, 4] },
    ]);
    expect(distTupleWrappedMetric.vector1).toEqual([3, 0]);
    expect(distTupleWrappedMetric.vector2).toEqual([0, 4]);
    expect(distTupleWrappedMetric.metric).toBe("euclidean");
  });
});

