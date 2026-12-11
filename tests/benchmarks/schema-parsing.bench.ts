/**
 * db-mcp - Zod Dual-Schema Parsing Performance Benchmarks
 *
 * Measures real exported dual-schemas from `src/adapters/sqlite/schemas/`:
 * Direct MCP handler validation schemas, Code Mode coercion schemas,
 * registration `z.toJSONSchema()` generation, and early rejection paths.
 *
 * Run: pnpm run bench
 */

import { test, beforeAll } from "vitest";
import { z } from "zod";
import {
  ReadQuerySchema,
  ReadQueryValidationSchema,
  ReadQueryCodeModeValidationSchema,
  WriteQuerySchema,
  WriteQueryValidationSchema,
  WriteQueryCodeModeValidationSchema,
  ListTablesValidationSchema,
  DescribeTableValidationSchema,
  CreateTableSchema,
  CreateTableValidationSchema,
  CreateIndexValidationSchema,
  BatchInsertValidationSchema,
  BatchInsertCodeModeValidationSchema,
  FtsSearchValidationSchema,
  VectorSearchValidationSchema,
  GeoNearbyValidationSchema,
} from "../../src/adapters/sqlite/schemas/index.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  logger.setLevel("emergency");
  return () => {
    logger.setLevel("info");
  };
});

const simpleReadPayload = {
  query: "SELECT * FROM users WHERE id = ?",
  params: [1],
};

const simpleWritePayload = {
  query: "INSERT INTO users (name, email) VALUES (?, ?)",
  params: ["Alice", "alice@example.com"],
};

const describePayload = { table: "users" };

const createTablePayload = {
  table: "test_bench_table",
  columns: [
    { name: "id", type: "INTEGER", primaryKey: true },
    { name: "name", type: "TEXT", nullable: false },
    { name: "email", type: "TEXT", unique: true },
    { name: "created_at", type: "TEXT", defaultValue: "CURRENT_TIMESTAMP" },
    { name: "status", type: "TEXT", defaultValue: "active" },
    { name: "user_id", type: "INTEGER" },
  ],
  ifNotExists: true,
};

const createIndexPayload = {
  indexName: "idx_users_email_status",
  table: "users",
  columns: ["email", "status"],
  unique: true,
};

const batchRowsPayload = {
  table: "products",
  rows: Array.from({ length: 100 }, (_, i) => ({
    name: `Product ${String(i)}`,
    price: i + 0.99,
  })),
};

const ftsPayload = {
  table: "docs_fts",
  query: "sqlite performance",
  limit: 20,
};

const vectorPayload = {
  table: "embeddings",
  queryVector: [0.1, 0.2, 0.3, 0.4],
  limit: 10,
};

const geoNearbyPayload = {
  table: "places",
  latColumn: "lat",
  lonColumn: "lon",
  centerLat: 37.7749,
  centerLon: -122.4194,
  radius: 10,
  limit: 25,
};

// ---------------------------------------------------------------------------
// 1. Simple Dual-Schema Parsing (Direct vs Code Mode)
// ---------------------------------------------------------------------------
test("Simple Schema Parsing (Real)", async ({ bench }) => {
  if (
    !ReadQueryValidationSchema.safeParse(simpleReadPayload).success ||
    !ReadQueryCodeModeValidationSchema.safeParse(simpleReadPayload).success ||
    !WriteQueryValidationSchema.safeParse(simpleWritePayload).success ||
    !ListTablesValidationSchema.safeParse({}).success ||
    !DescribeTableValidationSchema.safeParse(describePayload).success
  ) {
    throw new Error("Pre-flight simple schema parse failed");
  }

  const describePayloads = [describePayload, { ...describePayload }];

  await bench.compare(
    bench("ReadQueryValidationSchema.parse(simple) x50", () => {
      for (let i = 0; i < 50; i++) {
        ReadQueryValidationSchema.parse({
          query: simpleReadPayload.query,
          params: [1],
        });
      }
    }),
    bench("ReadQueryCodeModeValidationSchema.parse(simple) x50", () => {
      for (let i = 0; i < 50; i++) {
        ReadQueryCodeModeValidationSchema.parse({
          query: simpleReadPayload.query,
          params: [1],
        });
      }
    }),
    bench("WriteQueryValidationSchema.parse(simple) x50", () => {
      for (let i = 0; i < 50; i++) {
        WriteQueryValidationSchema.parse({
          query: simpleWritePayload.query,
          params: ["Alice", 1],
        });
      }
    }),
    bench("WriteQueryCodeModeValidationSchema.parse(simple) x50", () => {
      for (let i = 0; i < 50; i++) {
        WriteQueryCodeModeValidationSchema.parse({
          query: simpleWritePayload.query,
          params: ["Alice", 1],
        });
      }
    }),
    bench("ListTablesValidationSchema.parse({}) x50", () => {
      for (let i = 0; i < 50; i++) {
        ListTablesValidationSchema.parse({});
      }
    }),
    bench("DescribeTableValidationSchema.parse(simple) x50", () => {
      for (let i = 0; i < 50; i++) {
        DescribeTableValidationSchema.parse(describePayloads[i & 1]);
      }
    }),
    { iterations: 1000, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. Complex Domain Schemas (Schema, FTS5, Vector, Geo)
// ---------------------------------------------------------------------------
test("Complex Domain Schema Parsing (Real)", async ({ bench }) => {
  const complexChecks = [
    ["CreateTableValidationSchema", CreateTableValidationSchema.safeParse(createTablePayload)],
    ["CreateIndexValidationSchema", CreateIndexValidationSchema.safeParse(createIndexPayload)],
    ["FtsSearchValidationSchema", FtsSearchValidationSchema.safeParse(ftsPayload)],
    ["VectorSearchValidationSchema", VectorSearchValidationSchema.safeParse(vectorPayload)],
    ["GeoNearbyValidationSchema", GeoNearbyValidationSchema.safeParse(geoNearbyPayload)],
  ] as const;
  for (const [label, res] of complexChecks) {
    if (!res.success) {
      throw new Error(`Pre-flight ${label} parse failed: ${res.error.message}`);
    }
  }

  const createTablePayloads = [createTablePayload, { ...createTablePayload }];
  const createIndexPayloads = [createIndexPayload, { ...createIndexPayload }];
  const ftsPayloads = [ftsPayload, { ...ftsPayload }];
  const vectorPayloads = [vectorPayload, { ...vectorPayload }];
  const geoNearbyPayloads = [geoNearbyPayload, { ...geoNearbyPayload }];

  await bench.compare(
    bench("CreateTableValidationSchema.parse(6 columns) x25", () => {
      for (let i = 0; i < 25; i++) {
        CreateTableValidationSchema.parse(createTablePayloads[i & 1]);
      }
    }),
    bench("CreateIndexValidationSchema.parse(2 columns) x25", () => {
      for (let i = 0; i < 25; i++) {
        CreateIndexValidationSchema.parse(createIndexPayloads[i & 1]);
      }
    }),
    bench("FtsSearchValidationSchema.parse() x25", () => {
      for (let i = 0; i < 25; i++) {
        FtsSearchValidationSchema.parse(ftsPayloads[i & 1]);
      }
    }),
    bench("VectorSearchValidationSchema.parse() x25", () => {
      for (let i = 0; i < 25; i++) {
        VectorSearchValidationSchema.parse(vectorPayloads[i & 1]);
      }
    }),
    bench("GeoNearbyValidationSchema.parse() x25", () => {
      for (let i = 0; i < 25; i++) {
        GeoNearbyValidationSchema.parse(geoNearbyPayloads[i & 1]);
      }
    }),
    { iterations: 400, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Large Payload Parsing (Batch Insert 100 Rows)
// ---------------------------------------------------------------------------
test("Large Payload Parsing (Real)", async ({ bench }) => {
  if (
    !BatchInsertValidationSchema.safeParse(batchRowsPayload).success ||
    !BatchInsertCodeModeValidationSchema.safeParse(batchRowsPayload).success
  ) {
    throw new Error("Pre-flight batch insert schema parse failed");
  }

  const batchPool = Array.from({ length: 512 }, () => ({
    table: batchRowsPayload.table,
    rows: batchRowsPayload.rows.map((r) => ({ ...r })),
  }));
  let batchIdx = 0;

  await bench.compare(
    bench("BatchInsertValidationSchema.parse(100 rows)", () => {
      BatchInsertValidationSchema.parse(batchPool[batchIdx++ & 511]);
    }),
    bench("BatchInsertCodeModeValidationSchema.parse(100 rows)", () => {
      BatchInsertCodeModeValidationSchema.parse(batchPool[batchIdx++ & 511]);
    }),
    { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 4. Validation Failure Paths (Rejection Speed)
// ---------------------------------------------------------------------------
test("Validation Failure Paths (Real)", async ({ bench }) => {
  if (
    ReadQueryValidationSchema.safeParse({}).success ||
    CreateTableValidationSchema.safeParse({ table: "test", columns: [] }).success ||
    CreateIndexValidationSchema.safeParse({}).success ||
    WriteQueryValidationSchema.safeParse({ query: 123, params: "bad" }).success
  ) {
    throw new Error("Pre-flight failure-path schema unexpectedly succeeded");
  }
  await bench.compare(
    bench("ReadQueryValidationSchema.safeParse(empty) x50", () => {
      for (let i = 0; i < 50; i++) {
        if (ReadQueryValidationSchema.safeParse({}).success) {
          throw new Error("Expected failure");
        }
      }
    }),
    bench("CreateTableValidationSchema.safeParse(empty columns) x50", () => {
      for (let i = 0; i < 50; i++) {
        if (CreateTableValidationSchema.safeParse({ table: "test", columns: [] }).success) {
          throw new Error("Expected failure");
        }
      }
    }),
    bench("CreateIndexValidationSchema.safeParse(empty) x50", () => {
      for (let i = 0; i < 50; i++) {
        if (CreateIndexValidationSchema.safeParse({}).success) {
          throw new Error("Expected failure");
        }
      }
    }),
    bench("WriteQueryValidationSchema.safeParse(bad types) x50", () => {
      for (let i = 0; i < 50; i++) {
        if (WriteQueryValidationSchema.safeParse({ query: 123, params: "bad" }).success) {
          throw new Error("Expected failure");
        }
      }
    }),
    { iterations: 500, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 5. Real JSON Schema Generation (tools/list registration path)
// ---------------------------------------------------------------------------
test("Real z.toJSONSchema() Registration Conversion", async ({ bench }) => {
  if (
    typeof z.toJSONSchema(ReadQuerySchema, { io: "input" }) !== "object" ||
    typeof z.toJSONSchema(WriteQuerySchema, { io: "input" }) !== "object" ||
    typeof z.toJSONSchema(CreateTableSchema, { io: "input" }) !== "object"
  ) {
    throw new Error("Pre-flight toJSONSchema failed");
  }
  await bench.compare(
    bench("z.toJSONSchema(ReadQuerySchema, input)", () => {
      const schema = z.toJSONSchema(ReadQuerySchema, { io: "input" });
      if (typeof schema !== "object") throw new Error("Expected schema");
    }),
    bench("z.toJSONSchema(WriteQuerySchema, input)", () => {
      const schema = z.toJSONSchema(WriteQuerySchema, { io: "input" });
      if (typeof schema !== "object") throw new Error("Expected schema");
    }),
    bench("z.toJSONSchema(CreateTableSchema, input)", () => {
      const schema = z.toJSONSchema(CreateTableSchema, { io: "input" });
      if (typeof schema !== "object") throw new Error("Expected schema");
    }),
    { iterations: 300, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});
