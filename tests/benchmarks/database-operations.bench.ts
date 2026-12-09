/**
 * db-mcp - Database Operations Performance Benchmarks
 *
 * Measures real SQLite adapter (Native better-sqlite3 & WASM sql.js) query
 * execution, schema introspection, SchemaManager cache behavior, and JSON
 * query overhead against real temp-directory SQLite databases.
 *
 * Run: pnpm run bench
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { test } from "vitest";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../src/adapters/sqlite/sqlite-adapter.js";
import { SchemaManager } from "../../src/adapters/sqlite/schema-manager.js";
import { ReadWriteLock } from "../../src/adapters/sqlite/read-write-lock.js";
import { logger } from "../../src/utils/logger/index.js";

function createSeedSql(): string[] {
  const statements = [
    "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL)",
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, total REAL NOT NULL, status TEXT NOT NULL, FOREIGN KEY(user_id) REFERENCES users(id))",
    "CREATE INDEX idx_users_status ON users(status)",
    "CREATE INDEX idx_orders_user ON orders(user_id)",
  ];
  const userValues: string[] = [];
  for (let i = 1; i <= 200; i++) {
    userValues.push(
      `(${String(i)}, 'User ${String(i)}', 'user${String(i)}@example.com', '${i % 3 === 0 ? "inactive" : "active"}', '2026-01-01T00:00:00Z')`,
    );
  }
  statements.push(
    `INSERT INTO users (id, name, email, status, created_at) VALUES ${userValues.join(", ")}`,
  );
  const orderValues: string[] = [];
  for (let i = 1; i <= 400; i++) {
    const uid = ((i - 1) % 200) + 1;
    orderValues.push(
      `(${String(i)}, ${String(uid)}, ${((i % 50) + 9.99).toFixed(2)}, 'paid')`,
    );
  }
  statements.push(
    `INSERT INTO orders (id, user_id, total, status) VALUES ${orderValues.join(", ")}`,
  );
  statements.push("ANALYZE");
  statements.push("PRAGMA optimize");
  return statements;
}

async function setupNativeAdapter(dbPath: string): Promise<NativeSqliteAdapter> {
  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: dbPath });
  for (const sql of createSeedSql()) {
    await adapter.executeWriteQuery(sql);
  }
  return adapter;
}

// ---------------------------------------------------------------------------
// 1. Native vs WASM Adapter Query Execution
// ---------------------------------------------------------------------------
test("SQLite Query Execution (Native vs WASM)", async ({ bench }) => {
  logger.setLevel("emergency");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-bench-"));
  const nativePath = path.join(tempDir, `native-${crypto.randomUUID()}.db`);
  const wasmPath = path.join(tempDir, `wasm-${crypto.randomUUID()}.db`);
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let memoryAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;

  try {
    nativeAdapter = await setupNativeAdapter(nativePath);
    memoryAdapter = await setupNativeAdapter(":memory:");
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: wasmPath });
    for (const sql of createSeedSql()) {
      await wasmAdapter.executeWriteQuery(sql);
    }

    const preNative = await nativeAdapter.executeReadQuery(
      "SELECT id, name, email FROM users WHERE id = ?",
      [42],
    );
    const preMemory = await memoryAdapter.executeReadQuery(
      "SELECT id, name, email FROM users WHERE id = ?",
      [42],
    );
    const preWasm = await wasmAdapter.executeReadQuery(
      "SELECT id, name, email FROM users WHERE id = ?",
      [42],
    );
    if (
      (preNative.rows?.length ?? 0) !== 1 ||
      (preMemory.rows?.length ?? 0) !== 1 ||
      (preWasm.rows?.length ?? 0) !== 1
    ) {
      throw new Error("Pre-flight database read check failed");
    }

    let writeCounter = 10_000;

    await bench.compare(
      bench("native: parameterized point read (cached stmt) x25", async () => {
        if (!nativeAdapter) return;
        for (let i = 0; i < 25; i++) {
          const res = await nativeAdapter.executeReadQuery(
            "SELECT id, name, email FROM users WHERE id = ?",
            [42],
          );
          if ((res.rows?.length ?? 0) !== 1) throw new Error("Expected 1 row");
        }
      }),
      bench("native (:memory:): parameterized point read (cached stmt) x25", async () => {
        if (!memoryAdapter) return;
        for (let i = 0; i < 25; i++) {
          const res = await memoryAdapter.executeReadQuery(
            "SELECT id, name, email FROM users WHERE id = ?",
            [42],
          );
          if ((res.rows?.length ?? 0) !== 1) throw new Error("Expected 1 row");
        }
      }),
      bench("native: range read (100 rows)", async () => {
        if (!nativeAdapter) return;
        const res = await nativeAdapter.executeReadQuery(
          "SELECT id, name, email, status, created_at FROM users WHERE status = ? LIMIT 100",
          ["active"],
        );
        if ((res.rows?.length ?? 0) !== 100) throw new Error("Expected 100 rows");
      }),
      bench("native: parameterized write (UPDATE) x25", async () => {
        if (!nativeAdapter) return;
        for (let i = 0; i < 25; i++) {
          writeCounter++;
          const res = await nativeAdapter.executeWriteQuery(
            "UPDATE users SET name = ? WHERE id = ?",
            [`User ${String(writeCounter)}`, (writeCounter % 200) + 1],
          );
          if (res.rowsAffected !== 1) throw new Error("Expected 1 row updated");
        }
      }),
      bench("wasm: parameterized point read x25", async () => {
        if (!wasmAdapter) return;
        for (let i = 0; i < 25; i++) {
          const res = await wasmAdapter.executeReadQuery(
            "SELECT id, name, email FROM users WHERE id = ?",
            [42],
          );
          if ((res.rows?.length ?? 0) !== 1) throw new Error("Expected 1 row");
        }
      }),
      bench("wasm: parameterized write (UPDATE) x10", async () => {
        if (!wasmAdapter) return;
        for (let i = 0; i < 10; i++) {
          writeCounter++;
          const res = await wasmAdapter.executeWriteQuery(
            "UPDATE users SET name = ? WHERE id = ?",
            [`WasmUser ${String(writeCounter)}`, (writeCounter % 200) + 1],
          );
          if (res.rowsAffected !== 1) throw new Error("Expected 1 WASM row updated");
        }
      }),
      { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    if (nativeAdapter) await nativeAdapter.disconnect();
    if (memoryAdapter) await memoryAdapter.disconnect();
    if (wasmAdapter) await wasmAdapter.disconnect();
    fs.rmSync(tempDir, { recursive: true, force: true });
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 2. Schema Introspection & SchemaManager Cache
// ---------------------------------------------------------------------------
test("Schema Introspection & SchemaManager Cache", async ({ bench }) => {
  logger.setLevel("emergency");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-schema-bench-"));
  const dbPath = path.join(tempDir, `schema-${crypto.randomUUID()}.db`);
  let adapter: NativeSqliteAdapter | undefined;

  try {
    adapter = await setupNativeAdapter(dbPath);
    const schemaManager = new SchemaManager(adapter);
    const tables = await schemaManager.listTables();
    await schemaManager.describeTable("users");
    await schemaManager.getAllIndexes();
    if (tables.length < 2) {
      throw new Error("Pre-flight listTables() check failed");
    }

    await bench.compare(
      bench("SchemaManager.listTables() (cache hit x25)", async () => {
        for (let i = 0; i < 25; i++) {
          const t = await schemaManager.listTables();
          if (t.length < 2) throw new Error("Expected >= 2 tables");
        }
      }),
      bench("SchemaManager.describeTable('users') (cache hit x25)", async () => {
        for (let i = 0; i < 25; i++) {
          const d = await schemaManager.describeTable("users");
          if (!d.columns?.length) throw new Error("Expected columns");
        }
      }),
      bench("SchemaManager.getAllIndexes() (cache hit x25)", async () => {
        for (let i = 0; i < 25; i++) {
          const idx = await schemaManager.getAllIndexes();
          if (idx.length === 0) throw new Error("Expected indexes");
        }
      }),
      bench("SchemaManager clearTableCache + describeTable (miss)", async () => {
        schemaManager.clearTableCache("users");
        const d = await schemaManager.describeTable("users");
        if (!d.columns?.length) throw new Error("Expected columns");
      }),
      { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    if (adapter) await adapter.disconnect();
    fs.rmSync(tempDir, { recursive: true, force: true });
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 4. ReadWriteLock Concurrent Burst Contention
// ---------------------------------------------------------------------------
test("ReadWriteLock Concurrent Burst", async ({ bench }) => {
  const lock = new ReadWriteLock();
  let counter = 0;
  await lock.executeWrite(() => {
    counter++;
    return Promise.resolve();
  });
  if (counter !== 1) throw new Error("Pre-flight ReadWriteLock failed");

  await bench.compare(
    bench("ReadWriteLock 4x concurrent reads + 1x write", async () => {
      await Promise.all([
        lock.executeRead(() => Promise.resolve(1)),
        lock.executeRead(() => Promise.resolve(2)),
        lock.executeRead(() => Promise.resolve(3)),
        lock.executeRead(() => Promise.resolve(4)),
        lock.executeWrite(() => {
          counter++;
          return Promise.resolve();
        }),
      ]);
    }),
    { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Real SQLite JSON Query Execution
// ---------------------------------------------------------------------------
test("Real SQLite JSON Operations", async ({ bench }) => {
  logger.setLevel("emergency");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-json-bench-"));
  const dbPath = path.join(tempDir, `json-${crypto.randomUUID()}.db`);
  let adapter: NativeSqliteAdapter | undefined;

  try {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.executeWriteQuery(
      "CREATE TABLE docs (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)",
    );
    for (let i = 1; i <= 100; i++) {
      await adapter.executeWriteQuery(
        `INSERT INTO docs (id, payload) VALUES (?, ?)`,
        [i, `{"user":{"name":"User${String(i)}","role":"admin"},"tags":["sqlite","mcp"]}`],
      );
    }
    await adapter.executeWriteQuery("ANALYZE");
    await adapter.executeWriteQuery("PRAGMA optimize");

    const preJson = await adapter.executeReadQuery(
      "SELECT json_extract(payload, '$.user.name') AS name FROM docs WHERE id = 1",
    );
    if (preJson.rows?.[0]?.["name"] !== "User1") {
      throw new Error("Pre-flight JSON query failed");
    }

    await bench.compare(
      bench("json_valid(payload) query x25", async () => {
        if (!adapter) return;
        for (let i = 0; i < 25; i++) {
          const r = await adapter.executeReadQuery(
            "SELECT json_valid(payload) AS valid FROM docs WHERE id = 1",
          );
          if (r.rows?.[0]?.["valid"] !== 1) throw new Error("Expected valid JSON");
        }
      }),
      bench("json_extract(payload, '$.user.name') query x25", async () => {
        if (!adapter) return;
        for (let i = 0; i < 25; i++) {
          const r = await adapter.executeReadQuery(
            "SELECT json_extract(payload, '$.user.name') AS name FROM docs WHERE id = 1",
          );
          if (r.rows?.[0]?.["name"] !== "User1") throw new Error("Expected User1");
        }
      }),
      { iterations: 300, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    if (adapter) await adapter.disconnect();
    fs.rmSync(tempDir, { recursive: true, force: true });
    logger.setLevel("info");
  }
});

// ---------------------------------------------------------------------------
// 4. ReadWriteLock Concurrent Burst Contention
// ---------------------------------------------------------------------------
test("ReadWriteLock Concurrent Burst", async ({ bench }) => {
  const lock = new ReadWriteLock();
  let counter = 0;
  await lock.executeWrite(() => {
    counter++;
    return Promise.resolve();
  });
  if (counter !== 1) throw new Error("Pre-flight ReadWriteLock failed");

  await bench.compare(
    bench("ReadWriteLock 4x concurrent reads + 1x write", async () => {
      await Promise.all([
        lock.executeRead(() => Promise.resolve(1)),
        lock.executeRead(() => Promise.resolve(2)),
        lock.executeRead(() => Promise.resolve(3)),
        lock.executeRead(() => Promise.resolve(4)),
        lock.executeWrite(() => {
          counter++;
          return Promise.resolve();
        }),
      ]);
    }),
    { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});
