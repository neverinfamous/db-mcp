/**
 * db-mcp - Utility Functions Performance Benchmarks
 *
 * Measures overhead of hot-path utilities: identifier sanitization,
 * WHERE clause validation, SQL query validation/scanning, token estimation,
 * and SchemaManager metadata caching.
 *
 * Run: pnpm run bench
 */

import { test, beforeAll } from "vitest";
import {
  validateIdentifier,
  sanitizeIdentifier,
  quoteIdentifier,
  sanitizeTableName,
  createColumnList,
  needsQuoting,
} from "../../src/utils/identifiers.js";
import { sanitizeWhereClause } from "../../src/utils/where-clause.js";
import {
  validateQuery,
  validateAdapterQuery,
} from "../../src/adapters/query-validation.js";
import { scanSqlCommentsAndLiterals } from "../../src/adapters/query-validation-scanner.js";
import { estimateTokens } from "../../src/utils/tokens.js";
import { SchemaManager } from "../../src/adapters/sqlite/schema-manager.js";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  const savedEncKey = process.env["DB_ENCRYPTION_KEY"];
  delete process.env["DB_ENCRYPTION_KEY"];
  logger.setLevel("emergency");
  return () => {
    if (savedEncKey !== undefined) {
      process.env["DB_ENCRYPTION_KEY"] = savedEncKey;
    }
    logger.setLevel("info");
  };
});

// ---------------------------------------------------------------------------
// 1. Identifier Sanitization
// ---------------------------------------------------------------------------
test("Identifier Sanitization", async ({ bench }) => {
  await bench.compare(
    bench('validateIdentifier("users")', () => {
      validateIdentifier("users");
    }),
    bench('sanitizeIdentifier("user_profiles")', () => {
      sanitizeIdentifier("user_profiles");
    }),
    bench('quoteIdentifier("outer") — reserved keyword', () => {
      quoteIdentifier("outer");
    }),
    bench('sanitizeTableName("users")', () => {
      sanitizeTableName("users");
    }),
    bench("createColumnList(10 columns)", () => {
      createColumnList([
        "id",
        "name",
        "email",
        "created_at",
        "updated_at",
        "status",
        "role",
        "bio",
        "avatar",
        "score",
      ]);
    }),
    bench("needsQuoting() x6 identifiers", () => {
      const ids = [
        "users",
        "UserProfile",
        "_private",
        "select",
        "normal_table",
        "create",
      ];
      for (const id of ids) needsQuoting(id);
    }),
    { iterations: 3000, warmupIterations: 30, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. WHERE Clause Validation
// ---------------------------------------------------------------------------
test("WHERE Clause Validation", async ({ bench }) => {
  await bench.compare(
    bench("sanitizeWhereClause(simple)", () => {
      sanitizeWhereClause("price > 10");
    }),
    bench("sanitizeWhereClause(complex, ~110 chars)", () => {
      sanitizeWhereClause(
        "status = 'active' AND created_at > '2025-01-01' AND (role = 'admin' OR role = 'moderator') AND deleted_at IS NULL",
      );
    }),
    bench("sanitizeWhereClause(quoted identifiers, ~110 chars)", () => {
      sanitizeWhereClause(
        '"status" = \'active\' AND "created_at" > \'2025-01-01\' AND ("role" = \'admin\' OR "role" = \'moderator\') AND "deleted_at" IS NULL',
      );
    }),
    bench("sanitizeWhereClause(two conditions)", () => {
      sanitizeWhereClause("id = 1 AND active = 1");
    }),
    bench("sanitizeWhereClause(blocked — early rejection)", () => {
      try {
        sanitizeWhereClause("1=1; DROP TABLE users;--");
      } catch {
        // Expected
      }
    }),
    { iterations: 5000, warmupIterations: 50, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Real SQL Query Validation & Zero-Copy Comment/Literal Scanner
// ---------------------------------------------------------------------------
test("SQL Query Validation (Real)", async ({ bench }) => {
  const simpleRead = "SELECT * FROM users WHERE id = ?";
  const complexRead =
    "SELECT u.id, u.name, (SELECT COUNT(*) FROM orders o WHERE o.user_id = u.id) as order_count FROM users u WHERE u.active = 1 ORDER BY u.created_at DESC LIMIT 50";
  const insertSql = "INSERT INTO users (name, email) VALUES (?, ?)";
  const blockedWrite = "DELETE FROM users WHERE id = 1";
  const adapterOpts = {
    readonlyContextActive: false,
    onWriteBlocked: () => {
      throw new Error("Write blocked");
    },
  };

  validateQuery(simpleRead, true);
  validateAdapterQuery(complexRead, "read", adapterOpts);

  await bench.compare(
    bench("validateQuery(simple SELECT)", () => {
      validateQuery(simpleRead, true);
    }),
    bench("validateAdapterQuery(complex SELECT, single-scan)", () => {
      validateAdapterQuery(complexRead, "read", adapterOpts);
    }),
    bench("validateQuery(INSERT, write mode)", () => {
      validateQuery(insertSql, false);
    }),
    bench("validateQuery(blocked write in read mode)", () => {
      try {
        validateQuery(blockedWrite, true);
      } catch {
        // Expected rejection
      }
    }),
    bench("scanSqlCommentsAndLiterals(complex SELECT)", () => {
      scanSqlCommentsAndLiterals(complexRead);
    }),
    { iterations: 2000, warmupIterations: 30, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 4. Token Estimation & Real SchemaManager Caching
// ---------------------------------------------------------------------------
test("Token Estimation & SchemaManager Cache", async ({ bench }) => {
  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });

  try {
    await adapter.executeWriteQuery(
      "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT)",
    );
    const schemaManager = new SchemaManager(adapter);
    await schemaManager.listTables();
    await schemaManager.describeTable("users");
    const jsonSample = JSON.stringify({
      success: true,
      rows: Array.from({ length: 25 }, (_, i) => ({
        id: i + 1,
        name: `User ${String(i + 1)}`,
      })),
    });

    await bench.compare(
      bench("estimateTokens(json payload)", () => {
        estimateTokens(jsonSample, "json");
      }),
      bench("SchemaManager.describeTable('users') (cache hit)", async () => {
        await schemaManager.describeTable("users");
      }),
      bench("SchemaManager invalidate + listTables (miss)", async () => {
        schemaManager.clearCache();
        await schemaManager.listTables();
      }),
      { iterations: 500, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    await adapter.disconnect();
  }
});
