/**
 * Dual-Schema Registration, Direct Boundary & Code Mode Preprocessing Tests for
 * Text Part 7 Tools (`sqlite_advanced_search`, `sqlite_hybrid_search`).
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AdvancedSearchCodeModeValidationSchema,
  AdvancedSearchDirectPostPreprocessSchema,
  AdvancedSearchPostPreprocessSchema,
  AdvancedSearchSchema,
  AdvancedSearchValidationSchema,
  INVALID_ADVANCED_HYBRID_INPUT,
  extractDirectAdvancedDottedContext,
  preprocessAdvancedDirectParams,
  resolveAdvancedSearchAliases,
} from "../../../../src/adapters/sqlite/schemas/text/search-advanced.js";
import {
  HybridSearchCodeModeValidationSchema,
  HybridSearchDirectPostPreprocessSchema,
  HybridSearchPostPreprocessSchema,
  HybridSearchSchema,
  HybridSearchValidationSchema,
  extractDirectHybridDottedContext,
  preprocessHybridDirectParams,
  resolveHybridSearchAliases,
} from "../../../../src/adapters/sqlite/schemas/text/search-hybrid.js";
import {
  preprocessAdvancedToolInput,
  preprocessHybridToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/search-advanced-hybrid-preprocess.js";
import { getTextTools } from "../../../../src/adapters/sqlite/tools/text/index.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import type { ToolDefinition } from "../../../../src/types/index.js";
import { createTestAdapter, type TestAdapter } from "../../../utils/test-adapter.js";

function getJsonSchemaProperties(schema: z.ZodType): {
  schemaType: unknown;
  additionalProperties: unknown;
  required: unknown;
  properties: Record<string, Record<string, unknown>>;
} {
  const json = z.toJSONSchema(schema, { unrepresentable: "any" });
  const props = json["properties"];
  if (props === null || typeof props !== "object" || Array.isArray(props)) {
    throw new Error("Expected properties object in JSON Schema");
  }
  return {
    schemaType: json["type"],
    additionalProperties: json["additionalProperties"],
    required: json["required"],
    properties: props as Record<string, Record<string, unknown>>,
  };
}

describe("Text Part 7 Dual-Schema & Isolation Guards", () => {
  describe("MCP Registration Schema JSON Schema Hygiene", () => {
    it("emits complete top-level object JSON Schema for AdvancedSearchSchema", () => {
      const { schemaType, additionalProperties, required, properties } =
        getJsonSchemaProperties(AdvancedSearchSchema);
      expect(schemaType).toBe("object");
      expect(additionalProperties).toBe(false);
      expect(required).toBeUndefined();

      for (const expectedProp of [
        "table",
        "tableName",
        "schema",
        "column",
        "col",
        "searchTerm",
        "query",
        "techniques",
        "technique",
        "fuzzyThreshold",
        "conditions",
        "whereClause",
        "limit",
        "offset",
        "includeFacets",
      ]) {
        expect(properties[expectedProp]).toBeDefined();
        expect(properties[expectedProp]?.["default"]).toBeUndefined();
        expect(typeof properties[expectedProp]?.["description"]).toBe("string");
        expect(
          String(properties[expectedProp]?.["description"]).trim().length,
        ).toBeGreaterThan(0);
      }

      expect(
        AdvancedSearchSchema instanceof z.ZodObject &&
          AdvancedSearchSchema.shape !== undefined,
      ).toBe(true);
    });

    it("emits complete top-level object JSON Schema for HybridSearchSchema", () => {
      const { schemaType, additionalProperties, required, properties } =
        getJsonSchemaProperties(HybridSearchSchema);
      expect(schemaType).toBe("object");
      expect(additionalProperties).toBe(false);
      expect(required).toBeUndefined();

      for (const expectedProp of [
        "table",
        "schema",
        "query",
        "searchTerm",
        "vectorColumn",
        "vector_col",
        "vector",
        "queryVector",
        "query_vector",
        "ftsTable",
        "fts_index",
        "metric",
        "distance_metric",
        "rrfK",
        "ftsWeight",
        "vectorWeight",
        "limit",
        "offset",
        "conditions",
        "whereClause",
      ]) {
        expect(properties[expectedProp]).toBeDefined();
        expect(properties[expectedProp]?.["default"]).toBeUndefined();
        expect(typeof properties[expectedProp]?.["description"]).toBe("string");
        expect(
          String(properties[expectedProp]?.["description"]).trim().length,
        ).toBeGreaterThan(0);
      }

      expect(
        HybridSearchSchema instanceof z.ZodObject &&
          HybridSearchSchema.shape !== undefined,
      ).toBe(true);
    });

    it("forwards domain bounds and invalid conditions on registration schemas so handlers return structured errors", () => {
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          fuzzyThreshold: 1.5,
          limit: 0,
          offset: -1,
          techniques: [],
          conditions: [],
        }).success,
      ).toBe(true);

      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        }).success,
      ).toBe(true);

      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          rrfK: 0,
          limit: 1001,
          offset: -5,
          ftsWeight: -0.5,
          vectorWeight: -1,
          queryVector: [],
          conditions: [{ column: "id", operator: "BAD_OP", value: 1 }],
        }).success,
      ).toBe(true);
    });

    it("rejects mismatched JSON types, stringified Code Mode coercions, and container objects on Direct registration", () => {
      // AdvancedSearchSchema rejections
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          fuzzyThreshold: "0.5",
        }).success,
      ).toBe(false);
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          includeFacets: "yes",
        }).success,
      ).toBe(false);
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          limit: "10",
        }).success,
      ).toBe(false);
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          techniques: "exact,fuzzy",
        }).success,
      ).toBe(false);
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          techniques: new Set(["exact"]),
        }).success,
      ).toBe(false);
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          unknownProp: true,
        }).success,
      ).toBe(false);

      // Singular technique alias IS permitted over Direct MCP (string or string[])
      expect(
        AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          technique: "exact",
        }).success,
      ).toBe(true);

      // HybridSearchSchema rejections
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          rrfK: "10",
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          ftsWeight: "1.0",
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          vectorColumn: "embedding",
          queryVector: "1,0,0,0",
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          vectorColumn: "embedding",
          queryVector: ["1", "0", "0", "0"],
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          conditions: { id: 1 },
        }).success,
      ).toBe(true);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          conditions: 123,
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          conditions: [123],
        }).success,
      ).toBe(false);
      expect(
        HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          extraUnknown: 123,
        }).success,
      ).toBe(false);

      // Dirty registration conditions must never leak "received symbol"
      for (const dirtyCond of [
        new Date(),
        [new Date()],
        new Set(["x"]),
        new Map([["id", 1]]),
        [Symbol("bad")],
      ]) {
        const advDirtyCond = AdvancedSearchSchema.safeParse({
          table: "test_products",
          column: "name",
          searchTerm: "Laptop",
          conditions: dirtyCond,
        });
        expect(advDirtyCond.success).toBe(false);
        if (!advDirtyCond.success) {
          const msg = advDirtyCond.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }

        const hybDirtyCond = HybridSearchSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          conditions: dirtyCond,
        });
        expect(hybDirtyCond.success).toBe(false);
        if (!hybDirtyCond.success) {
          const msg = hybDirtyCond.error.issues.map((i) => i.message).join("; ");
          expect(msg).not.toMatch(/received symbol/i);
        }
      }
    });
  });

  describe("Direct MCP Preprocessors & Dotted Context Extraction", () => {
    it("preprocessAdvancedDirectParams preserves camelCase precedence, splits omitted-table dotted column, strips nulls, and rejects dirty inputs", () => {
      const aliased = preprocessAdvancedDirectParams({
        tableName: "t_alias",
        table: "t_main",
        column: "c_main",
        col: "c_alias",
        searchTerm: "laptop",
        technique: "fuzzy",
        fuzzyThreshold: -0,
        limit: null,
        offset: undefined,
      }) as Record<string, unknown>;
      expect(aliased["table"]).toBe("t_main");
      expect(aliased["column"]).toBe("c_main");
      expect(aliased["techniques"]).toEqual(["fuzzy"]);
      expect(Object.is(aliased["fuzzyThreshold"], 0)).toBe(true);
      expect("limit" in aliased).toBe(false);
      expect("offset" in aliased).toBe(false);

      const omittedTable = preprocessAdvancedDirectParams({
        column: "test_products.name",
        searchTerm: "Laptop",
      }) as Record<string, unknown>;
      expect(omittedTable["table"]).toBe("test_products");
      expect(omittedTable["column"]).toBe("name");

      const schemaFolded = preprocessAdvancedDirectParams({
        schema: "main",
        table: "test_products",
        column: "name",
        searchTerm: "Laptop",
      }) as Record<string, unknown>;
      expect(schemaFolded["table"]).toBe("main.test_products");
      expect(schemaFolded["schema"]).toBe("main");

      // Idempotency
      const once = preprocessAdvancedDirectParams({
        table_name: "test_products",
        col: "name",
        q: "Laptop",
        include_facets: true,
        where: "price > 10",
      });
      expect(preprocessAdvancedDirectParams(once)).toEqual(once);

      // Dotted context extraction skips schema folding heuristics when table is present
      expect(
        extractDirectAdvancedDottedContext({
          schema: "main",
          table: "test_products",
          column: "name",
        }),
      ).toEqual({
        hasTable: true,
        schemaHint: "main",
        dottedCol: undefined,
      });
      expect(
        extractDirectAdvancedDottedContext({
          cols: ["main.test_products.name"],
        }),
      ).toEqual({
        hasTable: false,
        schemaHint: undefined,
        dottedCol: "main.test_products.name",
      });

      // Dirty values blocked
      expect(preprocessAdvancedDirectParams(null)).toBe(
        INVALID_ADVANCED_HYBRID_INPUT,
      );
      expect(preprocessAdvancedDirectParams("bad")).toBe(
        INVALID_ADVANCED_HYBRID_INPUT,
      );
      expect(
        preprocessAdvancedDirectParams({
          table: "test_products",
          column: "name",
          searchTerm: new Date(),
        }),
      ).toBe(INVALID_ADVANCED_HYBRID_INPUT);
      expect(
        preprocessAdvancedDirectParams({
          table: "test_products",
          column: "name",
          searchTerm: "x",
          extra: new Set([1]),
        }),
      ).toBe(INVALID_ADVANCED_HYBRID_INPUT);
    });

    it("preprocessHybridDirectParams accepts numeric TypedArrays only in vector slots and rejects Code Mode string/container leaks", () => {
      const typedVec = preprocessHybridDirectParams({
        table: "test_embeddings",
        vectorColumn: "embedding",
        queryVector: new Float32Array([-0, 0.5, 1]),
      }) as Record<string, unknown>;
      expect(Array.isArray(typedVec["queryVector"])).toBe(true);
      expect(Object.is((typedVec["queryVector"] as number[])[0], 0)).toBe(true);
      expect(typedVec["queryVector"]).toEqual([0, 0.5, 1]);

      // Non-vector slot must NOT accept TypedArray
      expect(
        preprocessHybridDirectParams({
          table: "test_embeddings",
          column: new Float32Array([1, 2]),
        }),
      ).toBe(INVALID_ADVANCED_HYBRID_INPUT);

      // Uint8Array is rejected on Direct MCP vector slot (requires Uint8Array Code Mode decoding)
      expect(
        preprocessHybridDirectParams({
          table: "test_embeddings",
          vectorColumn: "embedding",
          queryVector: new Uint8Array([1, 2, 3, 4]),
        }),
      ).toBe(INVALID_ADVANCED_HYBRID_INPUT);

      // Omitted table splits dotted column alias
      const omitted = preprocessHybridDirectParams({
        vec_col: "test_embeddings.embedding",
        queryVector: [1, 0, 0, 0],
      }) as Record<string, unknown>;
      expect(omitted["table"]).toBe("test_embeddings");
      expect(omitted["vectorColumn"]).toBe("embedding");

      // Polymorphic vector alias routes string to vectorColumn and array/TypedArray to queryVector
      const polyStr = preprocessHybridDirectParams({
        table: "test_embeddings",
        vector: "embedding",
        query: "SQLite",
      }) as Record<string, unknown>;
      expect(polyStr["vectorColumn"]).toBe("embedding");
      expect("queryVector" in polyStr).toBe(false);

      const polyArr = preprocessHybridDirectParams({
        table: "test_embeddings",
        vector: [1, 0, 0, 0],
      }) as Record<string, unknown>;
      expect(polyArr["queryVector"]).toEqual([1, 0, 0, 0]);
      expect("vectorColumn" in polyArr).toBe(false);

      // Direct validation rejects stringified Code Mode coercions
      expect(
        HybridSearchValidationSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          metric: "  'cosine' ",
        }).success,
      ).toBe(true); // metric trimming happens at Direct schema without quote stripping
      expect(
        HybridSearchValidationSchema.safeParse({
          table: "test_embeddings",
          query: "SQLite",
          rrfK: "20",
        }).success,
      ).toBe(false);
      expect(
        HybridSearchValidationSchema.safeParse({
          table: "test_embeddings",
          vectorColumn: "embedding",
          queryVector: "1,0,0,0",
        }).success,
      ).toBe(false);

      expect(
        extractDirectHybridDottedContext({
          ftsIndex: "main.fts",
          vector: "main.test_embeddings.embedding",
        }),
      ).toEqual({
        hasTable: false,
        schemaHint: undefined,
        dottedCol: "main.test_embeddings.embedding",
      });
    });

    it("rejects out-of-range domain bounds via Direct ValidationSchemas", () => {
      const advMinTech = AdvancedSearchValidationSchema.safeParse({
        table: "test_products",
        column: "name",
        searchTerm: "Laptop",
        techniques: [],
      });
      expect(advMinTech.success).toBe(false);

      const advMaxThresh = AdvancedSearchDirectPostPreprocessSchema.safeParse({
        table: "test_products",
        column: "name",
        searchTerm: "Laptop",
        fuzzyThreshold: 1.5,
      });
      expect(advMaxThresh.success).toBe(false);

      const advNegOffset = AdvancedSearchValidationSchema.safeParse({
        table: "test_products",
        column: "name",
        searchTerm: "Laptop",
        offset: -1,
      });
      expect(advNegOffset.success).toBe(false);

      const hybZeroK = HybridSearchDirectPostPreprocessSchema.safeParse({
        table: "test_embeddings",
        query: "SQLite",
        rrfK: 0,
      });
      expect(hybZeroK.success).toBe(false);

      const hybEmptyVec = HybridSearchValidationSchema.safeParse({
        table: "test_embeddings",
        vectorColumn: "embedding",
        queryVector: [],
      });
      expect(hybEmptyVec.success).toBe(false);

      const hybNegWeight = HybridSearchValidationSchema.safeParse({
        table: "test_embeddings",
        query: "SQLite",
        ftsWeight: -0.1,
      });
      expect(hybNegWeight.success).toBe(false);
    });
  });

  describe("Code Mode Preprocessing & ValidationSchemas", () => {
    it("preprocessAdvancedToolInput supports camelCase precedence, container unwrapping, idempotency, and Code Mode coercions", () => {
      expect(resolveAdvancedSearchAliases).toBe(preprocessAdvancedToolInput);

      const mapInput = new Map<string, unknown>([
        ["table_name", "legacy_tbl"],
        ["table", "test_products"],
        ["col", "name"],
        ["search_term", "Laptop"],
        ["techniques", "exact,fuzzy"],
        ["fuzzy_threshold", "0.45"],
        ["include_facets", "yes"],
        ["limit", "15"],
      ]);
      const normalized = preprocessAdvancedToolInput(mapInput) as Record<
        string,
        unknown
      >;
      expect(normalized["table"]).toBe("test_products");
      expect(normalized["column"]).toBe("name");
      expect(normalized["searchTerm"]).toBe("Laptop");
      expect(preprocessAdvancedToolInput(normalized)).toEqual(normalized);

      const parsed = AdvancedSearchCodeModeValidationSchema.safeParse(mapInput);
      expect(parsed.success).toBe(true);
      if (parsed.success) {
        expect(parsed.data.table).toBe("test_products");
        expect(parsed.data.techniques).toEqual(["exact", "fuzzy"]);
        expect(parsed.data.fuzzyThreshold).toBe(0.45);
        expect(parsed.data.includeFacets).toBe(true);
        expect(parsed.data.limit).toBe(15);
      }

      // Dirty symbols / Date / invalid primitive rejected cleanly
      expect(preprocessAdvancedToolInput(Symbol("bad"))).toBe(
        INVALID_ADVANCED_HYBRID_INPUT,
      );
      expect(
        AdvancedSearchPostPreprocessSchema.safeParse({
          table: " ",
          column: "name",
          searchTerm: "x",
        }).success,
      ).toBe(false);
    });

    it("preprocessHybridToolInput supports positional args, metric quote normalization, CSV vector coercions, and schema parsing", () => {
      expect(resolveHybridSearchAliases).toBe(preprocessHybridToolInput);

      const pos2 = preprocessHybridToolInput(["test_embeddings", "embedding"]) as
        | Record<string, unknown>
        | undefined;
      expect(pos2?.["table"]).toBe("test_embeddings");
      expect(pos2?.["vectorColumn"]).toBe("embedding");

      const pos3 = preprocessHybridToolInput([
        "test_embeddings",
        "embedding",
        "SQLite",
      ]) as Record<string, unknown> | undefined;
      expect(pos3?.["table"]).toBe("test_embeddings");
      expect(pos3?.["vectorColumn"]).toBe("embedding");
      expect(pos3?.["query"]).toBe("SQLite");

      const codeParsed = HybridSearchCodeModeValidationSchema.safeParse({
        table: "test_embeddings",
        query: "SQLite",
        vector_col: "embedding",
        query_vector: "1, 0, 0, 0",
        distance_metric: " 'cosine' ",
        rrf_k: "20",
        fts_weight: "1.5",
        vector_weight: "0.5",
        top_k: "5",
      });
      expect(codeParsed.success).toBe(true);
      if (codeParsed.success) {
        expect(codeParsed.data.vectorColumn).toBe("embedding");
        expect(codeParsed.data.queryVector).toEqual([1, 0, 0, 0]);
        expect(codeParsed.data.metric).toBe("cosine");
        expect(codeParsed.data.rrfK).toBe(20);
        expect(codeParsed.data.ftsWeight).toBe(1.5);
        expect(codeParsed.data.vectorWeight).toBe(0.5);
        expect(codeParsed.data.limit).toBe(5);
      }

      expect(preprocessHybridToolInput(normalizedOrIdempotent())).toEqual(
        normalizedOrIdempotent(),
      );

      expect(
        HybridSearchPostPreprocessSchema.safeParse({
          table: " ",
          query: "SQLite",
        }).success,
      ).toBe(false);
    });
  });

  describe("Handler Direct vs Code Mode Runtime Gating", () => {
    let adapter: TestAdapter;
    let tools: Map<string, ToolDefinition>;

    beforeAll(async () => {
      adapter = createTestAdapter();
      await adapter.connect({
        type: "sqlite",
        database: ":memory:",
      });
      await adapter.executeWriteQuery(
        "CREATE TABLE prod_items (id INTEGER PRIMARY KEY, name TEXT)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO prod_items (name) VALUES ('Laptop'), ('Phone')",
      );
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE emb_fts USING fts5(content)",
      );
      await adapter.executeWriteQuery(
        "CREATE TABLE emb_docs (id INTEGER PRIMARY KEY, content TEXT, embedding BLOB)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO emb_docs (id, content, embedding) VALUES (1, 'SQLite vector', '[1,0,0,0]')",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO emb_fts (rowid, content) VALUES (1, 'SQLite vector')",
      );
      tools = new Map(
        getTextTools(adapter).map((tool) => [tool.name, tool]),
      );
    });

    afterEach(() => {
      clearToolScopes();
    });

    afterAll(async () => {
      await adapter.disconnect();
    });

    it("gates dotted-table/column-split and schema/table-swap heuristics to Code Mode only", async () => {
      const advTool = tools.get("sqlite_advanced_search");
      const hybTool = tools.get("sqlite_hybrid_search");
      expect(advTool).toBeDefined();
      expect(hybTool).toBeDefined();
      if (!advTool || !hybTool) return;

      const ctx = {
        timestamp: new Date(),
        requestId: "part7-schema-test",
      };

      // Direct MCP (no isCodeMode): table: "prod_items.name" must NOT auto-split into table/column
      const directAdvDottedOmittedCol = (await advTool.handler(
        { table: "prod_items.name", searchTerm: "Laptop" },
        ctx,
      )) as Record<string, unknown>;
      expect(directAdvDottedOmittedCol["success"]).toBe(false);
      expect(directAdvDottedOmittedCol["code"]).toBe("VALIDATION_ERROR");
      expect(directAdvDottedOmittedCol["recoverable"]).toBe(false);

      const directAdvDottedTable = (await advTool.handler(
        { table: "prod_items.name", column: "name", searchTerm: "Laptop" },
        ctx,
      )) as Record<string, unknown>;
      expect(directAdvDottedTable["success"]).toBe(false);
      expect(directAdvDottedTable["code"]).toBe("TABLE_NOT_FOUND");
      expect(directAdvDottedTable["recoverable"]).toBe(false);

      // Direct MCP (no isCodeMode): schema: "prod_items", table: "main" must NOT swap
      const directAdvSchemaSwap = (await advTool.handler(
        { schema: "prod_items", table: "main", column: "name", searchTerm: "Laptop" },
        ctx,
      )) as Record<string, unknown>;
      expect(directAdvSchemaSwap["success"]).toBe(false);
      expect(directAdvSchemaSwap["code"]).toBe("DATABASE_NOT_FOUND");

      // Direct MCP: omitted table with dotted column DOES resolve legitimately
      const directAdvOmittedTable = (await advTool.handler(
        { column: "prod_items.name", searchTerm: "Laptop" },
        ctx,
      )) as Record<string, unknown>;
      expect(directAdvOmittedTable["success"]).toBe(true);

      // Direct MCP: hybrid schema-in-vectorColumn & positional swap are NOT applied
      const directHybSchemaInVec = (await hybTool.handler(
        {
          table: "emb_docs",
          vectorColumn: "main",
          query: "embedding",
          queryVector: [1, 0, 0, 0],
        },
        ctx,
      )) as Record<string, unknown>;
      expect(directHybSchemaInVec["success"]).toBe(false);
      expect(directHybSchemaInVec["code"]).toBe("COLUMN_NOT_FOUND");

      const directHybPositional = (await hybTool.handler(
        ["emb_docs", "SQLite", "embedding", [1, 0, 0, 0], { ftsTable: "emb_fts" }],
        ctx,
      )) as Record<string, unknown>;
      expect(directHybPositional["success"]).toBe(false);
      expect(directHybPositional["code"]).toBe("VALIDATION_ERROR");

      // Direct MCP: boundary VALIDATION_ERROR carries structured shape
      const directAdvBoundary = (await advTool.handler(
        {
          table: "prod_items",
          column: "name",
          searchTerm: "Laptop",
          fuzzyThreshold: 1.5,
        },
        ctx,
      )) as Record<string, unknown>;
      expect(directAdvBoundary["success"]).toBe(false);
      expect(directAdvBoundary["code"]).toBe("VALIDATION_ERROR");
      expect(directAdvBoundary["recoverable"]).toBe(false);

      const directHybBoundary = (await hybTool.handler(
        {
          table: "emb_docs",
          query: "SQLite",
          rrfK: 0,
        },
        ctx,
      )) as Record<string, unknown>;
      expect(directHybBoundary["success"]).toBe(false);
      expect(directHybBoundary["code"]).toBe("VALIDATION_ERROR");
      expect(directHybBoundary["recoverable"]).toBe(false);

      // Code Mode: heuristics succeed when isCodeMode === true
      const cmCtx = { ...ctx, isCodeMode: true };
      const cmAdvDotted = (await advTool.handler(
        { table: "prod_items.name", column: "name", searchTerm: "Laptop" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmAdvDotted["success"]).toBe(true);

      const cmAdvSchemaSwap = (await advTool.handler(
        { schema: "prod_items", table: "main", column: "name", searchTerm: "Laptop" },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmAdvSchemaSwap["success"]).toBe(true);

      const cmHybSchemaInVec = (await hybTool.handler(
        {
          table: "emb_docs",
          vectorColumn: "main",
          query: "embedding",
          queryVector: [1, 0, 0, 0],
        },
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmHybSchemaInVec["success"]).toBe(true);

      const cmHybPositionalSwap = (await hybTool.handler(
        ["emb_docs", "SQLite", "embedding", [1, 0, 0, 0], { ftsTable: "emb_fts" }],
        cmCtx,
      )) as Record<string, unknown>;
      expect(cmHybPositionalSwap["success"]).toBe(true);
    });

    it("never leaks 'received symbol' on sentinel rejections and rejects blank canonical overrides, cycles, sparse arrays, extra container props, and own constructor/prototype keys", async () => {
      const advTool = tools.get("sqlite_advanced_search");
      const hybTool = tools.get("sqlite_hybrid_search");
      expect(advTool).toBeDefined();
      expect(hybTool).toBeDefined();
      if (!advTool || !hybTool) return;

      const ctx = {
        timestamp: new Date(),
        requestId: "part7-hygiene-test",
      };
      const cmCtx = { ...ctx, isCodeMode: true };

      // 1. Blank canonical overrides must NOT fall back to aliases on Direct MCP
      const blankTableAdv = (await advTool.handler(
        {
          table: "   ",
          tableName: "prod_items",
          column: "name",
          searchTerm: "Laptop",
        },
        ctx,
      )) as Record<string, unknown>;
      expect(blankTableAdv["success"]).toBe(false);
      expect(blankTableAdv["code"]).toBe("VALIDATION_ERROR");

      const blankColAdv = (await advTool.handler(
        {
          table: "prod_items",
          column: "",
          col: "name",
          searchTerm: "Laptop",
        },
        ctx,
      )) as Record<string, unknown>;
      expect(blankColAdv["success"]).toBe(false);
      expect(blankColAdv["code"]).toBe("VALIDATION_ERROR");

      const blankVecColHyb = (await hybTool.handler(
        {
          table: "emb_docs",
          vectorColumn: "   ",
          vector: "embedding",
          queryVector: [1, 0, 0, 0],
        },
        ctx,
      )) as Record<string, unknown>;
      expect(blankVecColHyb["success"]).toBe(false);
      expect(blankVecColHyb["code"]).toBe("VALIDATION_ERROR");

      // 2. Dirty inputs (non-plain prototypes, own constructor/prototype, cycles, sparse arrays, polluted TypedArrays)
      const cyclic: Record<string, unknown> = {
        table: "prod_items",
        column: "name",
        searchTerm: "Laptop",
      };
      cyclic["conditions"] = cyclic;

      const sparseArr: unknown[] = [];
      sparseArr[2] = "exact";

      const pollutedTyped = new Float32Array([1, 0, 0, 0]);
      Object.defineProperty(pollutedTyped, "extra", {
        value: 1,
        enumerable: true,
      });

      const ownCtor = Object.defineProperty(
        { table: "emb_docs", query: "SQLite" },
        "constructor",
        { value: "evil", enumerable: true },
      );
      const ownProtoKey = Object.defineProperty(
        { table: "emb_docs", query: "SQLite" },
        "prototype",
        { value: "evil", enumerable: true },
      );

      const dirtySet = new Set(["exact"]);
      Object.defineProperty(dirtySet, "extra", { value: 1, enumerable: true });

      const dirtyMap = new Map<string, unknown>([
        ["table", "prod_items"],
        ["column", "name"],
        ["searchTerm", "Laptop"],
      ]);
      Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });

      const advPayloads: unknown[] = [
        new Date(),
        Symbol("bad"),
        cyclic,
        { table: "prod_items", column: "name", searchTerm: "Laptop", techniques: sparseArr },
        ownCtor,
        ownProtoKey,
        dirtyMap,
        { table: "prod_items", column: "name", searchTerm: "Laptop", techniques: dirtySet },
      ];

      for (const payload of advPayloads) {
        const directRes = (await advTool.handler(payload, ctx)) as Record<string, unknown>;
        expect(directRes["success"]).toBe(false);
        expect(directRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(directRes["error"] ?? "")).not.toMatch(/received symbol/i);

        const cmRes = (await advTool.handler(payload, cmCtx)) as Record<string, unknown>;
        expect(cmRes["success"]).toBe(false);
        expect(cmRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      const hybPayloads: unknown[] = [
        new Date(),
        Symbol("bad"),
        cyclic,
        { table: "emb_docs", vectorColumn: "embedding", queryVector: sparseArr },
        { table: "emb_docs", vectorColumn: "embedding", queryVector: pollutedTyped },
        ownCtor,
        ownProtoKey,
        dirtyMap,
      ];

      for (const payload of hybPayloads) {
        const directRes = (await hybTool.handler(payload, ctx)) as Record<string, unknown>;
        expect(directRes["success"]).toBe(false);
        expect(directRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(directRes["error"] ?? "")).not.toMatch(/received symbol/i);

        const cmRes = (await hybTool.handler(payload, cmCtx)) as Record<string, unknown>;
        expect(cmRes["success"]).toBe(false);
        expect(cmRes["code"]).toBe("VALIDATION_ERROR");
        expect(String(cmRes["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    });
  });
});

function normalizedOrIdempotent(): Record<string, unknown> {
  return {
    table: "test_embeddings",
    query: "SQLite",
    metric: "cosine",
    rrfK: 60,
  };
}
