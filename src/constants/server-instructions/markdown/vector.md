# db-mcp Help — Vector/Semantic Search (11 tools)

```javascript
// Create vector table with metadata columns
sqlite_vector_create_table({ tableName: "docs", dimensions: 384, additionalColumns: [{ name: "content", type: "TEXT" }] });

// Store vectors (single and batch)
sqlite_vector_store({ table: "docs", idColumn: "id", vectorColumn: "vector", id: 1, vector: [...] });
sqlite_vector_batch_store({ table: "docs", idColumn: "id", vectorColumn: "vector", items: [{ id: 1, vector: [...] }, { id: 2, vector: [...] }] });

// Search vectors (supports minSimilarity, maxDistance, conditions, returnColumns, and includeVector)
sqlite_vector_search({ table: "docs", vectorColumn: "vector", queryVector: [...], limit: 10, minSimilarity: 0.7, maxDistance: 0.5, returnColumns: ["id", "title"], includeVector: false }); // returns { rows: [...] }

// Retrieve and delete vectors
// Note: sqlite_vector_get returns parsed 'vector' array + additional columns in a 'metadata' object for flexibility
sqlite_vector_get({ table: "docs", idColumn: "id", vectorColumn: "vector", id: 1 });
sqlite_vector_delete({ table: "docs", idColumn: "id", ids: [1, 2, 3] });

// Vector metadata
sqlite_vector_count({ table: "docs" }); // or with dimensions filter: { table: "docs", dimensions: 384, vectorColumn: "vector" }
sqlite_vector_dimensions({ table: "docs", vectorColumn: "vector" });
sqlite_vector_stats({ table: "docs", vectorColumn: "vector" }); // returns sampleSize, magnitudeStats (min/max/avg)

// Utility tools for preprocessing
sqlite_vector_normalize({ vector: [3, 4, 0, 0] }); // returns unit vector [0.6, 0.8, 0, 0]
sqlite_vector_distance({ vector1: [...], vector2: [...], metric: "cosine" }); // returns { distance: <number> }
```

## ⚠️ Vector Gotchas

- **Vector tool schemas**: Vector tools default `vectorColumn` to `'vector'` (specify `vectorColumn` explicitly when querying custom columns like `'embedding'`). Additionally, `sqlite_vector_get` wraps metadata inside a `metadata` object (e.g., `metadata.content`), and `sqlite_vector_stats` returns `sampleSize` and `magnitudeStats` (not `count` and `stats`).
