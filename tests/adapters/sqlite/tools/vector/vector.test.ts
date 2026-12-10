/**
 * Vector Tool Tests (Mock-based)
 *
 * Tests: vector_search, vector_get, vector_create_table,
 *        vector_store, vector_batch_store, vector_delete
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  createVectorSearchTool,
  createVectorGetTool,
} from "../../../../../src/adapters/sqlite/tools/vector/search.js";
import {
  createVectorCreateTableTool,
  createVectorStoreTool,
  createVectorBatchStoreTool,
  createVectorDeleteTool,
} from "../../../../../src/adapters/sqlite/tools/vector/storage.js";

const ctx = { timestamp: new Date(), requestId: "test" };

function createMockAdapter() {
  return {
    executeReadQuery: vi.fn().mockResolvedValue({ rows: [] }),
    executeWriteQuery: vi.fn(),
    executeQuery: vi.fn(),
    getCapabilities: vi.fn().mockReturnValue({ transactions: true }),
  } as any;
}

// =============================================================================
// sqlite_vector_search
// =============================================================================

describe("createVectorSearchTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should search by cosine similarity", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { id: 1, vector: "[1,0,0]", __db_mcp_vector_data__: "[1,0,0]" },
        { id: 2, vector: "[0,1,0]", __db_mcp_vector_data__: "[0,1,0]" },
      ];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0, 0],
        metric: "cosine",
        limit: 10,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.count).toBe(2);
    expect(result.rows[0]._similarity).toBeDefined();
  });

  it("should search by euclidean distance", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, vector: "[1,0]", __db_mcp_vector_data__: "[1,0]" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "euclidean",
        limit: 5,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should search by dot product", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, vector: "[1,2,3]", __db_mcp_vector_data__: "[1,2,3]" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 2, 3],
        metric: "dot",
        limit: 5,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject empty queryVector", async () => {
    const tool = createVectorSearchTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [],
        metric: "cosine",
        limit: 10,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should support whereClause", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        limit: 5,
        conditions: [{ column: "category", operator: "=", value: "test" }],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"category" = ?'),
      expect.anything(),
    );
  });

  it("should support returnColumns", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, name: "test", vector: "[1,0]", __db_mcp_vector_data__: "[1,0]" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        limit: 5,
        returnColumns: ["id", "name"],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rows[0]).toHaveProperty("_similarity");
  });

  it("should skip invalid vectors and report warning", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { id: 1, vector: "[1,0]", __db_mcp_vector_data__: "[1,0]" },
        { id: 2, vector: "invalid", __db_mcp_vector_data__: "invalid" },
      ];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        limit: 10,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.skipped).toBe(1);
    expect(result.warning).toContain("skipped");
  });

  it("should handle query error", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("fail"));
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "t",
        vectorColumn: "v",
        queryVector: [1],
        metric: "cosine",
        limit: 5,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should accept conditions as an object", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      return { rows: [] };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        limit: 5,
        conditions: { category: "tech" },
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining('"category" = ?'),
      expect.anything(),
    );
  });

  it("should filter by minSimilarity and maxDistance thresholds", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { id: 1, vector: "[1, 0]", [alias]: "[1, 0]" }, // sim = 1.0, dist = 0.0
        { id: 2, vector: "[0, 1]", [alias]: "[0, 1]" }, // sim = 0.0, dist = 1.0
      ];
      return { rows };
    });
    const tool = createVectorSearchTool(adapter);
    const resultMinSim = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        minSimilarity: 0.5,
      },
      ctx,
    )) as any;
    expect(resultMinSim.success).toBe(true);
    expect(resultMinSim.count).toBe(1);
    expect(resultMinSim.rows[0].id).toBe(1);

    const resultMaxDist = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        maxDistance: 0.1,
      },
      ctx,
    )) as any;
    expect(resultMaxDist.success).toBe(true);
    expect(resultMaxDist.count).toBe(1);
    expect(resultMaxDist.rows[0].id).toBe(1);
  });

  it("should return parsed vector array when includeVector is true", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, name: "item1", vector: "[1, 0]", [alias]: "[1, 0]" }];
      return { rows };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        includeVector: true,
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rows[0].vector).toEqual([1, 0]);
  });

  it("should correctly rank euclidean metric results by lowest distance first", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { id: 1, vector: "[10, 0]", [alias]: "[10, 0]" }, // far: dist = 9
        { id: 2, vector: "[2, 0]", [alias]: "[2, 0]" },   // close: dist = 1
        { id: 3, vector: "[1, 0]", [alias]: "[1, 0]" },   // exact: dist = 0
      ];
      return { rows };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "euclidean",
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rows[0].id).toBe(3); // closest first
    expect(result.rows[1].id).toBe(2);
    expect(result.rows[2].id).toBe(1);
    expect(result.rows[0]._distance).toBe(0);
  });
});

// =============================================================================
// sqlite_vector_get
// =============================================================================

describe("createVectorGetTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should get vector by numeric ID", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, vector: "[1,2,3]", __db_mcp_vector_data__: "[1,2,3]", name: "test" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorGetTool(adapter);
    const result = (await tool.handler(
      { table: "vectors", idColumn: "id", vectorColumn: "vector", id: 1 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.dimensions).toBe(3);
    expect(result.vector).toEqual([1, 2, 3]);
  });

  it("should get vector by string ID", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: "abc", vector: "[1,0]", __db_mcp_vector_data__: "[1,0]" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorGetTool(adapter);
    const result = (await tool.handler(
      { table: "vectors", idColumn: "id", vectorColumn: "vector", id: "abc" },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeReadQuery).toHaveBeenCalledWith(
      expect.stringContaining("= ?"),
      ["abc"],
    );
  });

  it("should return not found", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorGetTool(adapter);
    const result = (await tool.handler(
      { table: "vectors", idColumn: "id", vectorColumn: "vector", id: 999 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("VECTOR_NOT_FOUND");
  });

  it("should handle null vector column", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ id: 1, vector: null, __db_mcp_vector_data__: null }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorGetTool(adapter);
    const result = (await tool.handler(
      { table: "vectors", idColumn: "id", vectorColumn: "vector", id: 1 },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("NULL");
  });
});

// =============================================================================
// sqlite_vector_create_table
// =============================================================================

describe("createVectorCreateTableTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should create vector table", async () => {
    const adapter = createMockAdapter();
    adapter.executeQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorCreateTableTool(adapter);
    const result = (await tool.handler(
      {
        tableName: "embeddings",
        dimensions: 384,
        additionalColumns: [{ name: "label", type: "TEXT" }],
      },
      ctx,
    )) as any;
    if (!result.success) console.log(result);
    expect(result.success).toBe(true);
    expect(result.sql).toContain("CREATE TABLE");
    expect(result.sql).toContain("384");
    expect(result.sql).toContain("label");
  });

  it("should reject zero dimensions", async () => {
    const tool = createVectorCreateTableTool(createMockAdapter());
    const result = (await tool.handler(
      { tableName: "vecs", dimensions: 0, additionalColumns: [] },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("dimensions: Too small");
  });

  it("should create without additional columns", async () => {
    const adapter = createMockAdapter();
    adapter.executeQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorCreateTableTool(adapter);
    const result = (await tool.handler(
      { tableName: "vecs", dimensions: 128, additionalColumns: [] },
      ctx,
    )) as any;
    if (!result.success) console.log(result);
    expect(result.success).toBe(true);
  });

  it("should allow whitespace-padded quoted table names and schema-qualified quoted table names", async () => {
    const adapter = createMockAdapter();
    adapter.executeQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockResolvedValue({ rows: [] });
    const tool = createVectorCreateTableTool(adapter);

    const wsRes = (await tool.handler(
      { tableName: '  "my-quoted.vecs"  ', dimensions: 3 },
      ctx,
    )) as any;
    expect(wsRes.success).toBe(true);
    expect(wsRes.sql).toContain('CREATE TABLE IF NOT EXISTS "my-quoted.vecs"');

    const schemaQuotedRes = (await tool.handler(
      { tableName: 'temp."my-dash-vecs"', dimensions: 4 },
      ctx,
    )) as any;
    expect(schemaQuotedRes.success).toBe(true);
    expect(schemaQuotedRes.sql).toContain(
      'CREATE TABLE IF NOT EXISTS "temp"."my-dash-vecs"',
    );
  });

  it("should query only sqlite_master when schema is explicitly main", async () => {
    const adapter = createMockAdapter();
    adapter.executeQuery.mockResolvedValue({ rows: [] });
    adapter.executeReadQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("sqlite_temp_master")) {
        return { rows: [{ type: "table", name: "shadow_vecs" }] };
      }
      return { rows: [] };
    });
    const tool = createVectorCreateTableTool(adapter);
    const result = (await tool.handler(
      { tableName: "main.shadow_vecs", dimensions: 5 },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.sql).toContain(
      'CREATE TABLE IF NOT EXISTS "main"."shadow_vecs"',
    );
  });
});

// =============================================================================
// sqlite_vector_store
// =============================================================================

describe("createVectorStoreTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should store vector (insert when update returns 0)", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        {
          sql: "CREATE TABLE vecs (id INTEGER, vector TEXT, dimensions INTEGER DEFAULT 3)",
        },
      ];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    adapter.executeWriteQuery
      .mockResolvedValueOnce({ rowsAffected: 0 }) // update
      .mockResolvedValueOnce({ rowsAffected: 1 }); // insert
    const tool = createVectorStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1, 2, 3],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.dimensions).toBe(3);
  });

  it("should update existing vector", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ sql: "CREATE TABLE vecs (id, vector)" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createVectorStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1, 0],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });

  it("should reject empty vector", async () => {
    const tool = createVectorStoreTool(createMockAdapter());
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("should detect dimension mismatch", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("PRAGMA table_info") || sql.includes("table_xinfo")) {
        return { rows: [{ name: "dimensions", dflt_value: "3" }] };
      }
      return {
        rows: [
          {
            sql: "CREATE TABLE vecs (id INTEGER, vector TEXT, dimensions INTEGER DEFAULT 3)",
          },
        ],
      };
    });
    const tool = createVectorStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        id: 1,
        vector: [1, 2], // 2 dims, table expects 3
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("DIMENSION_MISMATCH");
  });

  it("should store with string ID", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ sql: "CREATE TABLE vecs (id, vector)" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createVectorStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        id: "abc",
        vector: [1, 0],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
  });
});

// =============================================================================
// sqlite_vector_batch_store
// =============================================================================

describe("createVectorBatchStoreTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should batch store vectors", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { sql: "CREATE TABLE vecs (id, vector, dimensions INTEGER DEFAULT 2)" },
      ];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createVectorBatchStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1, 0] },
          { id: 2, vector: [0, 1] },
        ],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.stored).toBe(2);
  });

  it("should handle empty items with existing table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ name: "vecs" }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorBatchStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        items: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.stored).toBe(0);
  });

  it("should reject empty items with missing table", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockRejectedValue(new Error("no such table"));
    const tool = createVectorBatchStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "nonexistent",
        idColumn: "id",
        vectorColumn: "vector",
        items: [],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.error).toContain("does not exist");
  });

  it("should detect dimension mismatch in batch", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [
        { sql: "CREATE TABLE vecs (id, vector, dimensions INTEGER DEFAULT 3)" },
      ];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorBatchStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1, 2, 3] },
          { id: 2, vector: [1, 2] }, // wrong dims
        ],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
    expect(result.code).toBe("DIMENSION_MISMATCH");
  });

  it("should wrap WASM batch stores in a SAVEPOINT and roll back on failure", async () => {
    const adapter = createMockAdapter();
    adapter.getCapabilities.mockReturnValue({ transactions: false });
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      return {
        rows: [{ sql: "CREATE TABLE vecs (id, vector, meta, dimensions INTEGER DEFAULT 2)" }],
      };
    });
    adapter.executeWriteQuery
      .mockResolvedValueOnce({ rowsAffected: 0 }) // SAVEPOINT
      .mockResolvedValueOnce({ rowsAffected: 1 }) // group 1 write
      .mockRejectedValueOnce(new Error("UNIQUE constraint failed")); // group 2 write

    const tool = createVectorBatchStoreTool(adapter);
    const result = (await tool.handler(
      {
        table: "vecs",
        idColumn: "id",
        vectorColumn: "vector",
        items: [
          { id: 1, vector: [1, 0] },
          { id: 2, vector: [0, 1], metadata: { meta: "a" } },
        ],
      },
      ctx,
    )) as any;

    expect(result.success).toBe(false);
    const writeSqls = adapter.executeWriteQuery.mock.calls.map(
      (c: unknown[]) => String(c[0]),
    );
    expect(writeSqls.some((s) => s.startsWith("SAVEPOINT vec_batch_"))).toBe(true);
    expect(writeSqls.some((s) => s.startsWith("ROLLBACK TO SAVEPOINT vec_batch_"))).toBe(true);
    expect(writeSqls.some((s) => s.startsWith("RELEASE SAVEPOINT vec_batch_"))).toBe(true);
  });
});

// =============================================================================
// sqlite_vector_delete
// =============================================================================

describe("createVectorDeleteTool", () => {
  beforeEach(() => vi.clearAllMocks());

  it("should delete vectors by IDs", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 2 });
    const tool = createVectorDeleteTool(adapter);
    const result = (await tool.handler(
      { table: "vecs", idColumn: "id", ids: [1, 2] },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.deleted).toBe(2);
  });

  it("should handle empty IDs array", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      const rows = [{ "1": 1 }];
      return { 
        rows: rows.map(r => { 
          if(r.__db_mcp_vector_data__ !== undefined) { 
            r[alias] = r.__db_mcp_vector_data__; 
            delete r.__db_mcp_vector_data__; 
          } 
          return r; 
        }) 
      };
    });
    const tool = createVectorDeleteTool(adapter);
    const result = (await tool.handler(
      { table: "vecs", idColumn: "id", ids: [] },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.deleted).toBe(0);
  });

  it("should handle string IDs", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockResolvedValue({ rowsAffected: 1 });
    const tool = createVectorDeleteTool(adapter);
    const result = (await tool.handler(
      { table: "vecs", idColumn: "id", ids: ["abc", "def"] },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(adapter.executeWriteQuery).toHaveBeenCalledWith(
      expect.stringContaining("IN (SELECT value FROM json_each(?))"),
      [JSON.stringify(["abc", "def"])],
    );
  });

  it("should handle delete error", async () => {
    const adapter = createMockAdapter();
    adapter.executeWriteQuery.mockRejectedValue(new Error("fail"));
    const tool = createVectorDeleteTool(adapter);
    const result = (await tool.handler(
      { table: "t", idColumn: "id", ids: [1] },
      ctx,
    )) as any;
    expect(result.success).toBe(false);
  });

  it("hydrates keyset-scanned top rows even when a later chunk falls back to offset", async () => {
    const adapter = createMockAdapter();
    adapter.executeReadQuery.mockImplementation(async (sql) => {
      if (
        sql &&
        (sql.includes("type = 'shadow'") ||
          sql.endsWith("WHERE type = 'table'") ||
          sql.includes("'_version'"))
      ) {
        return { rows: [] };
      }
      if (sql && sql.includes("PRAGMA table_info")) {
        return {
          rows: [
            { name: "id", pk: 1, type: "INTEGER" },
            { name: "vector", pk: 0, type: "TEXT" },
            { name: "title", pk: 0, type: "TEXT" },
          ],
        };
      }
      if (sql && sql.includes("IN (") && sql.includes("__mcp_scan_rowid__")) {
        return {
          rows: [{ __mcp_scan_rowid__: 1, id: 1, title: "hydrated-first" }],
        };
      }
      const match = sql ? sql.match(/as (__mcp_vec_[a-z0-9]+)/) : null;
      const alias = match ? match[1] : "__db_mcp_vector_data__";
      if (sql && sql.includes("OFFSET")) {
        return {
          rows: [{ id: 1001, title: "offset-row", [alias]: "[0.9,0.1]" }],
        };
      }
      const limitMatch = sql ? sql.match(/LIMIT (\d+)/) : null;
      const chunkSize = limitMatch ? Number(limitMatch[1]) : 1000;
      return {
        rows: Array.from({ length: chunkSize }, (_, i) => ({
          __mcp_scan_rowid__: i === chunkSize - 1 ? null : i + 1,
          [alias]: i === 0 ? "[1,0]" : "[0,1]",
        })),
      };
    });
    const tool = createVectorSearchTool(adapter);
    const result = (await tool.handler(
      {
        table: "vectors",
        vectorColumn: "vector",
        queryVector: [1, 0],
        metric: "cosine",
        limit: 2,
        returnColumns: ["id", "title"],
      },
      ctx,
    )) as any;
    expect(result.success).toBe(true);
    expect(result.rows[0].title).toBe("hydrated-first");
    expect(result.rows[1].title).toBe("offset-row");
  });
});
