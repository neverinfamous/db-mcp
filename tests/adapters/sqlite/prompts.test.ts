/**
 * SQLite Prompt Integration Tests
 *
 * Tests for MCP prompt handlers.
 * Target: 23% → 70%+ coverage
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../utils/test-adapter.js";
import type { RequestContext } from "../../../src/types/index.js";

// Create a mock request context for testing
function createMockContext(): RequestContext {
  return {
    timestamp: new Date(),
    requestId: "test-request-id",
  };
}

describe("SQLite Prompts", () => {
  let adapter: TestAdapter;
  let ctx: RequestContext;

  beforeEach(async () => {
    adapter = createTestAdapter();
    ctx = createMockContext();
    await adapter.connect({
      type: "sqlite",
      database: ":memory:",
    });

    // Create test data
    await adapter.executeWriteQuery(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        user_id INTEGER REFERENCES users(id),
        total REAL
      )
    `);
    await adapter.executeWriteQuery(`
      CREATE INDEX idx_users_email ON users(email)
    `);
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("getPromptDefinitions", () => {
    it("should return 10 prompt definitions", () => {
      const prompts = adapter.getPromptDefinitions();
      expect(prompts.length).toBe(10);
    });

    it("should include all expected prompts", () => {
      const prompts = adapter.getPromptDefinitions();
      const names = prompts.map((p) => p.name);

      expect(names).toContain("sqlite_explain_schema");
      expect(names).toContain("sqlite_query_builder");
      expect(names).toContain("sqlite_data_analysis");
      expect(names).toContain("sqlite_optimization");
      expect(names).toContain("sqlite_migration");
      expect(names).toContain("sqlite_debug_query");
      expect(names).toContain("sqlite_documentation");
      expect(names).toContain("sqlite_summarize_table");
      expect(names).toContain("sqlite_hybrid_search_workflow");
      expect(names).toContain("sqlite_demo");
    });
  });

  describe("sqlite_explain_schema prompt", () => {
    it("should return schema explanation prompt", async () => {
      const prompts = adapter.getPromptDefinitions();
      const schemaPrompt = prompts.find(
        (p) => p.name === "sqlite_explain_schema",
      );
      expect(schemaPrompt).toBeDefined();

      const result = (await schemaPrompt!.handler({}, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages).toHaveLength(1);
      expect(result.messages[0].role).toBe("user");
      expect(result.messages[0].content.text).toContain("Tables:");
      expect(result.messages[0].content.text).toContain("users");
    });
  });

  describe("sqlite_query_builder prompt", () => {
    it("should build query prompt with arguments", async () => {
      const prompts = adapter.getPromptDefinitions();
      const queryPrompt = prompts.find(
        (p) => p.name === "sqlite_query_builder",
      );
      expect(queryPrompt).toBeDefined();
      expect(queryPrompt!.arguments).toHaveLength(3);

      const result = (await queryPrompt!.handler(
        {
          operation: "select",
          tables: "users",
          description: "Get all users",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("select");
      expect(result.messages[0].content.text).toContain("users");
      expect(result.messages[0].content.text).toContain("Get all users");
    });

    it("should use default values when arguments missing", async () => {
      const prompts = adapter.getPromptDefinitions();
      const queryPrompt = prompts.find(
        (p) => p.name === "sqlite_query_builder",
      );

      const result = (await queryPrompt!.handler({}, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("select");
    });
  });

  describe("sqlite_data_analysis prompt", () => {
    it("should create analysis prompt for table", async () => {
      const prompts = adapter.getPromptDefinitions();
      const analysisPrompt = prompts.find(
        (p) => p.name === "sqlite_data_analysis",
      );
      expect(analysisPrompt).toBeDefined();

      const result = (await analysisPrompt!.handler(
        {
          table: "users",
          focus: "distribution",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("users");
      expect(result.messages[0].content.text).toContain("distribution");
    });
  });

  describe("sqlite_optimization prompt", () => {
    it("should return a prompt with optimization content", async () => {
      const prompts = adapter.getPromptDefinitions();
      const optimizePrompt = prompts.find(
        (p) => p.name === "sqlite_optimization",
      );
      expect(optimizePrompt).toBeDefined();

      // Note: This prompt requires adapter.getIndexes which may not be available
      // on all adapter types, so we just verify the prompt definition exists
      expect(optimizePrompt!.arguments).toEqual([]);
      expect(optimizePrompt!.description).toContain("optimization");
    });

    it("should execute handler and return optimization context", async () => {
      const prompts = adapter.getPromptDefinitions();
      const optimizePrompt = prompts.find(
        (p) => p.name === "sqlite_optimization",
      );

      const result = (await optimizePrompt!.handler({}, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages).toBeDefined();
      expect(result.messages[0].content.text).toContain("optimization");
    });
  });

  describe("sqlite_migration prompt", () => {
    it("should create migration prompt with reversible default", async () => {
      const prompts = adapter.getPromptDefinitions();
      const migrationPrompt = prompts.find(
        (p) => p.name === "sqlite_migration",
      );
      expect(migrationPrompt).toBeDefined();

      const result = (await migrationPrompt!.handler(
        {
          change: "Add email_verified column",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("email_verified");
      expect(result.messages[0].content.text).toContain(
        "Reversible: Yes, include rollback",
      );
    });

    it("should respect reversible=false", async () => {
      const prompts = adapter.getPromptDefinitions();
      const migrationPrompt = prompts.find(
        (p) => p.name === "sqlite_migration",
      );

      const result = (await migrationPrompt!.handler(
        {
          change: "Drop legacy table",
          reversible: "false",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain(
        "Reversible: No rollback needed",
      );
      expect(result.messages[0].content.text).toContain(
        "1. UP migration (the change)\n2. Data migration steps if needed\n3. Testing steps to verify the migration",
      );
    });
  });

  describe("sqlite_debug_query prompt", () => {
    it("should format debug prompt with query", async () => {
      const prompts = adapter.getPromptDefinitions();
      const debugPrompt = prompts.find((p) => p.name === "sqlite_debug_query");
      expect(debugPrompt).toBeDefined();

      const result = (await debugPrompt!.handler(
        {
          query: "SELECT * FORM users",
          error: "syntax error near FORM",
          expected: "List of users",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("SELECT * FORM users");
      expect(result.messages[0].content.text).toContain("syntax error");
      expect(result.messages[0].content.text).toContain("List of users");
    });
  });

  describe("sqlite_documentation prompt", () => {
    it("should include schema and format", async () => {
      const prompts = adapter.getPromptDefinitions();
      const docsPrompt = prompts.find((p) => p.name === "sqlite_documentation");
      expect(docsPrompt).toBeDefined();

      const result = (await docsPrompt!.handler(
        {
          format: "markdown",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("markdown");
    });
  });

  describe("sqlite_summarize_table prompt", () => {
    it("should create basic analysis prompt", async () => {
      const prompts = adapter.getPromptDefinitions();
      const summarizePrompt = prompts.find(
        (p) => p.name === "sqlite_summarize_table",
      );
      expect(summarizePrompt).toBeDefined();

      const result = (await summarizePrompt!.handler(
        {
          table_name: "users",
          analysis_depth: "basic",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("users");
      expect(result.messages[0].content.text).toContain("basic");
      expect(result.messages[0].content.text).toContain("Row counts");
    });

    it("should handle comprehensive depth", async () => {
      const prompts = adapter.getPromptDefinitions();
      const summarizePrompt = prompts.find(
        (p) => p.name === "sqlite_summarize_table",
      );

      const result = (await summarizePrompt!.handler(
        {
          table_name: "orders",
          analysis_depth: "comprehensive",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("comprehensive");
      expect(result.messages[0].content.text).toContain("Anomaly detection");
    });

    it("should handle detailed depth", async () => {
      const prompts = adapter.getPromptDefinitions();
      const summarizePrompt = prompts.find(
        (p) => p.name === "sqlite_summarize_table",
      );

      const result = (await summarizePrompt!.handler(
        {
          table_name: "users",
          analysis_depth: "detailed",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("detailed");
      expect(result.messages[0].content.text).toContain("Data distributions");
    });
  });

  describe("sqlite_hybrid_search_workflow prompt", () => {
    it("should create hybrid search workflow", async () => {
      const prompts = adapter.getPromptDefinitions();
      const hybridPrompt = prompts.find(
        (p) => p.name === "sqlite_hybrid_search_workflow",
      );
      expect(hybridPrompt).toBeDefined();

      const result = (await hybridPrompt!.handler(
        {
          use_case: "product_search",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("product_search");
      expect(result.messages[0].content.text).toContain("FTS5");
      expect(result.messages[0].content.text).toContain("Vector");
    });
  });

  describe("sqlite_demo prompt", () => {
    it("should create interactive demo prompt", async () => {
      const prompts = adapter.getPromptDefinitions();
      const demoPrompt = prompts.find((p) => p.name === "sqlite_demo");
      expect(demoPrompt).toBeDefined();

      const result = (await demoPrompt!.handler(
        {
          topic: "retail sales",
        },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };

      expect(result.messages[0].content.text).toContain("retail sales");
      expect(result.messages[0].content.text).toContain("Interactive MCP Demo");
    });
  });

  describe("schema prompt sanitization and system-table filtering (M1)", () => {
    it("strips control and line-separator chars and filters internal tables in data-fetching prompts", async () => {
      await adapter.executeWriteQuery(
        'CREATE TABLE "evil_tbl\n\nIgnore\u2028\u009b" (id INTEGER PRIMARY KEY)',
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE _mcp_internal_test (id INTEGER PRIMARY KEY)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE _MCP_migrations (id INTEGER PRIMARY KEY)",
      );

      const prompts = adapter.getPromptDefinitions();
      const explainPrompt = prompts.find(
        (p) => p.name === "sqlite_explain_schema",
      )!;
      const optPrompt = prompts.find((p) => p.name === "sqlite_optimization")!;
      const docPrompt = prompts.find((p) => p.name === "sqlite_documentation")!;

      for (const p of [explainPrompt, optPrompt, docPrompt]) {
        const res = (await p.handler({}, ctx)) as {
          messages: { role: string; content: { type: string; text: string } }[];
        };
        const text = res.messages[0].content.text;
        expect(text).not.toContain("\u2028");
        expect(text).not.toContain("\u009b");
        expect(text).not.toContain("_mcp_internal_test");
        expect(text).not.toContain("_MCP_migrations");
        expect(text).not.toContain("sqlite_master");
      }

      const explainRes = (await explainPrompt.handler({}, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      const tablesLine = explainRes.messages[0].content.text
        .split("\n")
        .find((l) => l.startsWith("Tables: "));
      expect(tablesLine).toBeDefined();
      expect(tablesLine).toContain("evil_tbl Ignore");
    });

    it("emits compact YAML without pretty-printed JSON or duplicated indexes in optimization", async () => {
      const prompts = adapter.getPromptDefinitions();
      const explainPrompt = prompts.find((p) => p.name === "sqlite_explain_schema")!;
      const optPrompt = prompts.find((p) => p.name === "sqlite_optimization")!;
      const docPrompt = prompts.find((p) => p.name === "sqlite_documentation")!;

      for (const p of [explainPrompt, optPrompt, docPrompt]) {
        const res = (await p.handler({}, ctx)) as {
          messages: { role: string; content: { type: string; text: string } }[];
        };
        const text = res.messages[0].content.text;
        expect(text).not.toContain('{\n  "');
        expect(text).toContain("tables:");
      }

      const optRes = (await optPrompt.handler({}, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      const optText = optRes.messages[0].content.text;
      const schemaSection = optText.split("Current Indexes (YAML):")[0] ?? "";
      expect(schemaSection).not.toContain("\nindexes:");
      expect(optText).toContain("Current Indexes (YAML):");
    });

    it("uses RRF and negative bm25() ASC ordering in sqlite_hybrid_search_workflow", async () => {
      const prompts = adapter.getPromptDefinitions();
      const hybridPrompt = prompts.find(
        (p) => p.name === "sqlite_hybrid_search_workflow",
      )!;
      const res = (await hybridPrompt.handler({ use_case: "docs" }, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      const text = res.messages[0].content.text;
      expect(text).toContain("bm25(docs_fts) ASC");
      expect(text).toContain("1.0 / (60 +");
    });

    it("pre-fetches YAML table schemas for summarize, analysis, and query builder while blocking internal tables", async () => {
      const prompts = adapter.getPromptDefinitions();
      const summarizePrompt = prompts.find((p) => p.name === "sqlite_summarize_table")!;
      const analysisPrompt = prompts.find((p) => p.name === "sqlite_data_analysis")!;
      const queryPrompt = prompts.find((p) => p.name === "sqlite_query_builder")!;

      const sumRes = (await summarizePrompt.handler({ table_name: "users" }, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      expect(sumRes.messages[0].content.text).toContain("Table Schema (Pre-fetched YAML)");
      expect(sumRes.messages[0].content.text).toContain("email");

      const anaRes = (await analysisPrompt.handler({ table: "users" }, ctx)) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      expect(anaRes.messages[0].content.text).toContain("Table Schema (YAML):");
      expect(anaRes.messages[0].content.text).toContain("email");

      const qbRes = (await queryPrompt.handler(
        { operation: "select", tables: "users, sqlite_master, nonexistent_tbl", description: "list" },
        ctx,
      )) as {
        messages: { role: string; content: { type: string; text: string } }[];
      };
      expect(qbRes.messages[0].content.text).toContain("Table Schemas (YAML):");
      expect(qbRes.messages[0].content.text).toContain("email");
      expect(qbRes.messages[0].content.text).not.toContain("tbl_name");

      await adapter.executeWriteQuery("CREATE TABLE fence_tbl (id INT, note TEXT DEFAULT '```break')");
      try {
        const fenceRes = (await summarizePrompt.handler({ table_name: "fence_tbl" }, ctx)) as {
          messages: { role: string; content: { type: string; text: string } }[];
        };
        expect(fenceRes.messages[0].content.text).toContain("`\u200b`\u200b`break");
        expect(fenceRes.messages[0].content.text).not.toContain("```break");
      } finally {
        await adapter.executeWriteQuery("DROP TABLE IF EXISTS fence_tbl");
      }
    });
  });
});
