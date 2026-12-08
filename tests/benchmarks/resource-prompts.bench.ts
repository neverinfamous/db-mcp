/**
 * db-mcp - Resource & Prompt Generation Performance Benchmarks
 *
 * Measures real MCP resource URI handler execution (`sqlite://schema`,
 * `sqlite://tables`, `sqlite://indexes`, `sqlite://meta`) and real MCP prompt
 * assembly via `NativeSqliteAdapter`.
 *
 * Run: pnpm run bench
 */

import { test, beforeAll } from "vitest";
import { NativeSqliteAdapter } from "../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { RequestContext, ResourceDefinition, PromptDefinition } from "../../src/types/index.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  logger.setLevel("emergency");
  return () => {
    logger.setLevel("info");
  };
});

async function setupResourcePromptAdapter(): Promise<{
  adapter: NativeSqliteAdapter;
  byUri: Map<string, ResourceDefinition>;
  byPrompt: Map<string, PromptDefinition>;
  ctx: RequestContext;
}> {
  const adapter = new NativeSqliteAdapter();
  await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
  await adapter.executeWriteQuery(
    "CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL, status TEXT)",
  );
  await adapter.executeWriteQuery(
    "CREATE TABLE orders (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, total REAL, FOREIGN KEY(user_id) REFERENCES users(id))",
  );
  await adapter.executeWriteQuery(
    "CREATE INDEX idx_users_status ON users(status)",
  );
  await adapter.executeWriteQuery(
    "INSERT INTO users (name, email, status) VALUES ('Alice', 'a@test.com', 'active'), ('Bob', 'b@test.com', 'inactive')",
  );
  for (let i = 1; i <= 8; i++) {
    await adapter.executeWriteQuery(
      `CREATE TABLE catalog_${String(i)} (id INTEGER PRIMARY KEY, code TEXT NOT NULL, score REAL)`,
    );
    await adapter.executeWriteQuery(
      `CREATE INDEX idx_catalog_${String(i)}_code ON catalog_${String(i)}(code)`,
    );
  }
  await adapter.executeWriteQuery("ANALYZE");
  await adapter.executeWriteQuery("PRAGMA optimize");

  const byUri = new Map<string, ResourceDefinition>();
  for (const res of adapter.getResourceDefinitions()) {
    byUri.set(res.uri, res);
  }
  const byPrompt = new Map<string, PromptDefinition>();
  for (const prompt of adapter.getPromptDefinitions()) {
    byPrompt.set(prompt.name, prompt);
  }
  const ctx: RequestContext = {
    timestamp: new Date(),
    requestId: "bench-resources-prompts",
  };
  return { adapter, byUri, byPrompt, ctx };
}

// ---------------------------------------------------------------------------
// 1. Real Resource Definition Lookup & Content Execution
// ---------------------------------------------------------------------------
test("Real Resource Handlers (sqlite://schema, tables, indexes, meta)", async ({ bench }) => {
  const { adapter, byUri, ctx } = await setupResourcePromptAdapter();
  try {
    const schemaRes = byUri.get("sqlite://schema");
    const tablesRes = byUri.get("sqlite://tables");
    const indexesRes = byUri.get("sqlite://indexes");
    const metaRes = byUri.get("sqlite://meta");
    if (!schemaRes || !tablesRes || !indexesRes || !metaRes) {
      throw new Error("Expected core SQLite resource definitions to exist");
    }

    const preSchema = await schemaRes.handler(schemaRes.uri, ctx);
    const preTables = await tablesRes.handler(tablesRes.uri, ctx);
    const preIndexes = await indexesRes.handler(indexesRes.uri, ctx);
    const preMeta = await metaRes.handler(metaRes.uri, ctx);
    if (
      preSchema === undefined ||
      preTables === undefined ||
      preIndexes === undefined ||
      preMeta === undefined
    ) {
      throw new Error("Pre-flight resource handler check failed");
    }

    await bench.compare(
      bench("sqlite://schema handler (cached schema + YAML)", async () => {
        const res = await schemaRes.handler(schemaRes.uri, ctx);
        if (res === undefined) throw new Error("Expected schema resource");
      }),
      bench("sqlite://schema handler (cold cache + YAML)", async () => {
        adapter.clearSchemaCache();
        const res = await schemaRes.handler(schemaRes.uri, ctx);
        if (res === undefined) throw new Error("Expected schema resource");
      }),
      bench("sqlite://tables handler (YAML)", async () => {
        const res = await tablesRes.handler(tablesRes.uri, ctx);
        if (res === undefined) throw new Error("Expected tables resource");
      }),
      bench("sqlite://indexes handler (YAML)", async () => {
        const res = await indexesRes.handler(indexesRes.uri, ctx);
        if (res === undefined) throw new Error("Expected indexes resource");
      }),
      bench("sqlite://meta handler (YAML)", async () => {
        const res = await metaRes.handler(metaRes.uri, ctx);
        if (res === undefined) throw new Error("Expected meta resource");
      }),
      { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    await adapter.disconnect();
  }
});

// ---------------------------------------------------------------------------
// 2. Real Prompt Handlers & Tool Definition Lookup
// ---------------------------------------------------------------------------
test("Real Prompt Handlers & Tool Definition Assembly", async ({ bench }) => {
  const { adapter, byPrompt, ctx } = await setupResourcePromptAdapter();
  try {
    const explainPrompt = byPrompt.get("sqlite_explain_schema");
    const queryBuilderPrompt = byPrompt.get("sqlite_query_builder");
    const optimizationPrompt = byPrompt.get("sqlite_optimization");
    if (!explainPrompt || !queryBuilderPrompt || !optimizationPrompt) {
      throw new Error("Expected core SQLite prompt definitions to exist");
    }

    const preExplain = await explainPrompt.handler({}, ctx);
    const preBuilder = await queryBuilderPrompt.handler(
      { operation: "select", tables: "users", description: "active users" },
      ctx,
    );
    const preOptimization = await optimizationPrompt.handler(
      { table: "users" },
      ctx,
    );
    if (
      preExplain === undefined ||
      preBuilder === undefined ||
      preOptimization === undefined
    ) {
      throw new Error("Pre-flight prompt handler check failed");
    }

    const tools = adapter.getToolDefinitions();
    if (tools.length === 0) {
      throw new Error("Expected non-empty tool definitions");
    }

    await bench.compare(
      bench("prompt: sqlite_explain_schema (with live DB introspection)", async () => {
        const res = await explainPrompt.handler({}, ctx);
        if (res === undefined) throw new Error("Expected explain prompt");
      }),
      bench("prompt: sqlite_query_builder", async () => {
        const res = await queryBuilderPrompt.handler(
          { operation: "select", tables: "users, orders", description: "recent orders per user" },
          ctx,
        );
        if (res === undefined) throw new Error("Expected query builder prompt");
      }),
      bench("prompt: sqlite_optimization", async () => {
        const res = await optimizationPrompt.handler({ table: "users" }, ctx);
        if (res === undefined) throw new Error("Expected optimization prompt");
      }),
      bench("adapter.getToolDefinitions() (cached catalog) x500", () => {
        for (let i = 0; i < 500; i++) {
          const defs = adapter.getToolDefinitions();
          if (defs.length === 0) throw new Error("Expected tool definitions");
        }
      }),
      { iterations: 200, warmupIterations: 20, time: 100, warmupTime: 20 },
    );
  } finally {
    await adapter.disconnect();
  }
});
