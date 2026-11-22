/**
 * Part 9 FTS Search & FTS Rebuild Schema Contract Tests
 *
 * Verifies:
 * - Zero top-level z.preprocess schema erasure in JSON Schema export
 * - Top-level .strict() (additionalProperties: false), zero required fields, zero defaults
 * - Complete camelCase & snake_case alias descriptions on registration schemas
 * - Alias resolution, canonical precedence regardless of key order, null fallback, idempotency
 * - Recursive non-plain JS object rejection & handler structured VALIDATION_ERROR responses
 */

import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  FtsSearchSchema,
  FtsSearchDirectPostPreprocessSchema,
  FtsSearchPostPreprocessSchema,
  FtsSearchValidationSchema,
  FtsSearchCodeModeValidationSchema,
  FtsRebuildSchema,
  FtsRebuildPostPreprocessSchema,
  FtsRebuildValidationSchema,
  FtsRebuildCodeModeValidationSchema,
  INVALID_FTS_SEARCH_INPUT,
  INVALID_FTS_REBUILD_INPUT,
  preprocessFtsSearchDirectParams,
  preprocessFtsRebuildDirectParams,
} from "../../../../src/adapters/sqlite/schemas/fts.js";
import { preprocessFtsSearchInput } from "../../../../src/adapters/sqlite/schemas/fts/search-preprocess.js";
import { preprocessFtsRebuildInput } from "../../../../src/adapters/sqlite/schemas/fts/rebuild-preprocess.js";
import { getFtsTools } from "../../../../src/adapters/sqlite/tools/fts.js";
import type { ToolDefinition } from "../../../../src/types/index.js";

function toJsonSchemaObj(schema: z.ZodType): Record<string, unknown> {
  const converted = z.toJSONSchema(schema);
  if (typeof converted !== "object" || converted === null) {
    throw new Error("Expected z.toJSONSchema() to return an object");
  }
  return converted as Record<string, unknown>;
}

const EXPECTED_SEARCH_PROPERTIES = [
  "table",
  "tableName",
  "ftsTable",
  "table_name",
  "fts_table",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
  "query",
  "search",
  "searchTerm",
  "search_term",
  "term",
  "q",
  "text",
  "match",
  "columns",
  "cols",
  "columnNames",
  "column_names",
  "column",
  "col",
  "field",
  "fields",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
  "cursor",
  "highlight",
  "snippets",
  "includeHighlight",
  "include_highlight",
  "includeRowData",
  "include_row_data",
  "includeRow",
  "include_row",
  "returnRowData",
  "return_row_data",
  "fullRow",
  "full_row",
  "includeFacets",
  "include_facets",
  "facets",
  "returnFacets",
  "return_facets",
] as const;

const EXPECTED_REBUILD_PROPERTIES = [
  "table",
  "tableName",
  "ftsTable",
  "table_name",
  "fts_table",
  "name",
  "tbl",
  "schema",
  "database",
  "db",
  "alias",
] as const;

describe("Part 9 FTS Search & Rebuild Dual-Schema Contract", () => {
  it("exports complete non-erased strict JSON schemas with descriptions and zero required/default fields", () => {
    const cases = [
      {
        label: "FtsSearchSchema",
        schema: FtsSearchSchema,
        expectedKeys: EXPECTED_SEARCH_PROPERTIES,
      },
      {
        label: "FtsRebuildSchema",
        schema: FtsRebuildSchema,
        expectedKeys: EXPECTED_REBUILD_PROPERTIES,
      },
    ];

    for (const { label, schema, expectedKeys } of cases) {
      const json = toJsonSchemaObj(schema);
      expect(json["type"], `${label}.type`).toBe("object");
      expect(json["additionalProperties"], `${label}.additionalProperties`).toBe(
        false,
      );

      const required = json["required"];
      expect(
        required === undefined ||
          (Array.isArray(required) && required.length === 0),
        `${label}.required should be empty or absent`,
      ).toBe(true);

      const props = json["properties"] as Record<
        string,
        Record<string, unknown>
      >;
      expect(props, `${label}.properties`).toBeDefined();
      expect(Object.keys(props).sort()).toEqual([...expectedKeys].sort());

      for (const key of expectedKeys) {
        const prop = props[key];
        expect(prop, `${label}.properties.${key}`).toBeDefined();
        expect(
          typeof prop?.["description"],
          `${label}.properties.${key}.description`,
        ).toBe("string");
        expect(
          (prop?.["description"] as string).trim().length,
          `${label}.properties.${key}.description non-empty`,
        ).toBeGreaterThan(0);
        expect(
          prop?.["default"],
          `${label}.properties.${key}.default should be absent`,
        ).toBeUndefined();
      }
    }
  });

  it("enforces .strict() on registration schemas without injecting defaults", () => {
    const emptySearch = FtsSearchSchema.safeParse({});
    expect(emptySearch.success).toBe(true);
    if (emptySearch.success) {
      expect(emptySearch.data).toEqual({});
    }

    const emptyRebuild = FtsRebuildSchema.safeParse({});
    expect(emptyRebuild.success).toBe(true);
    if (emptyRebuild.success) {
      expect(emptyRebuild.data).toEqual({});
    }

    expect(
      FtsSearchSchema.safeParse({
        table: "test_articles_fts",
        query: "SQLite",
        unknownField: 123,
      }).success,
    ).toBe(false);

    expect(
      FtsRebuildSchema.safeParse({
        table: "test_articles_fts",
        query: "SQLite",
      }).success,
    ).toBe(false);
  });

  it("applies defaults only in PostPreprocess schemas and rejects unstripped aliases", () => {
    const searchParsed = FtsSearchPostPreprocessSchema.parse({
      table: "test_articles_fts",
      query: "SQLite",
    });
    expect(searchParsed).toEqual({
      table: "test_articles_fts",
      query: "SQLite",
      limit: 100,
      highlight: false,
      includeRowData: true,
      includeFacets: false,
    });

    expect(
      FtsSearchDirectPostPreprocessSchema.safeParse({
        table: "test_articles_fts",
        query: "SQLite",
        tableName: "alias_leaked",
      }).success,
    ).toBe(false);

    expect(
      FtsSearchPostPreprocessSchema.safeParse({
        table: "test_articles_fts",
        query: "SQLite",
        tableName: "alias_leaked",
      }).success,
    ).toBe(false);

    expect(
      FtsRebuildPostPreprocessSchema.safeParse({
        table: "test_articles_fts",
        ftsTable: "alias_leaked",
      }).success,
    ).toBe(false);
  });

  it("enforces strict plain-object literal types on Direct FtsSearchValidationSchema and FtsRebuildValidationSchema", () => {
    const directSearch = FtsSearchValidationSchema.parse({
      fts_table: "test_articles_fts",
      database: "main",
      search_term: "SQLite",
      column_names: "title, body",
      max_results: 25,
      skip: 5,
      include_highlight: true,
      include_row_data: false,
      include_facets: true,
      cursor: null,
    });
    expect(directSearch).toEqual({
      table: "test_articles_fts",
      schema: "main",
      query: "SQLite",
      columns: ["title", "body"],
      limit: 25,
      offset: 5,
      highlight: true,
      includeRowData: false,
      includeFacets: true,
    });

    // Canonical wins over alias regardless of insertion order; null falls back; -0 normalizes to 0
    const canonicalDirect = FtsSearchValidationSchema.parse({
      include_row_data: true,
      includeRowData: false,
      max_results: 50,
      limit: -0,
      offset: -0,
      table: null,
      table_name: "test_articles_fts",
      query: null,
      q: "SQLite",
    });
    expect(canonicalDirect.table).toBe("test_articles_fts");
    expect(canonicalDirect.query).toBe("SQLite");
    expect(canonicalDirect.includeRowData).toBe(false);
    expect(Object.is(canonicalDirect.limit, 0)).toBe(true);
    expect(Object.is(canonicalDirect.offset, 0)).toBe(true);

    // Direct MCP preserves literal comma-containing column names inside arrays (no CSV splitting inside array elements)
    const directArrayLiteralComma = FtsSearchValidationSchema.parse({
      table: "big_fts",
      query: "SQLite",
      columns: ["col,comma", "col.dot"],
    });
    expect(directArrayLiteralComma.columns).toEqual(["col,comma", "col.dot"]);

    // Direct MCP rejects Code Mode coercions, containers, tuples, and omitted-table derivation
    for (const nonDirect of [
      ["test_articles_fts", "SQLite"],
      new Set(["test_articles_fts", "SQLite"]),
      new Map([["table", "test_articles_fts"], ["query", "SQLite"]]),
      { table: ["test_articles_fts"], query: "SQLite" },
      { table: "test_articles_fts", query: "SQLite", columns: new Set(["title"]) },
      { table: "test_articles_fts", query: "SQLite", limit: "25" },
      { table: "test_articles_fts", query: "SQLite", limit: 5n },
      { table: "test_articles_fts", query: "SQLite", highlight: "true" },
      { table: "test_articles_fts", query: "SQLite", includeFacets: 1 },
      { table: "test_articles_fts", query: "SQLite", includeRowData: "false" },
      { columns: ["test_articles_fts.title"], query: "SQLite" },
      { table: "test_articles_fts", query: "SQLite", [Symbol("s")]: 1 },
    ]) {
      expect(
        FtsSearchValidationSchema.safeParse(nonDirect).success,
        `Direct FtsSearchValidationSchema should reject ${String(nonDirect)}`,
      ).toBe(false);
    }

    const directRebuild = FtsRebuildValidationSchema.parse({
      table: null,
      fts_table: "test_articles_fts",
      database: "main",
    });
    expect(directRebuild).toEqual({
      table: "test_articles_fts",
      schema: "main",
    });

    for (const nonDirectRebuild of [
      ["test_articles_fts"],
      new Set(["test_articles_fts"]),
      new Map([["table", "test_articles_fts"]]),
      { table: ["test_articles_fts"] },
      { table: new Set(["test_articles_fts"]) },
      { table: "test_articles_fts", [Symbol("s")]: 1 },
    ]) {
      expect(
        FtsRebuildValidationSchema.safeParse(nonDirectRebuild).success,
        `Direct FtsRebuildValidationSchema should reject ${String(nonDirectRebuild)}`,
      ).toBe(false);
    }

    // Direct preprocessors are idempotent
    const directSearchSample = {
      fts_table: "test_articles_fts",
      db: "main",
      search: "SQLite",
      cols: '["title"]',
      max_results: 5,
    };
    const onceDirectSearch = preprocessFtsSearchDirectParams(directSearchSample);
    expect(preprocessFtsSearchDirectParams(onceDirectSearch)).toEqual(onceDirectSearch);

    const directRebuildSample = { ftsTable: "test_articles_fts", alias: "temp" };
    const onceDirectRebuild = preprocessFtsRebuildDirectParams(directRebuildSample);
    expect(preprocessFtsRebuildDirectParams(onceDirectRebuild)).toEqual(onceDirectRebuild);
  });

  it("normalizes FtsSearchCodeModeValidationSchema aliases, canonical precedence, null fallback, qualified columns, and tuples", () => {
    // Snake_case and camelCase aliases normalize cleanly
    const fromAliases = FtsSearchCodeModeValidationSchema.parse({
      fts_table: "test_articles_fts",
      database: "main",
      search_term: "SQLite",
      column_names: "title, body",
      max_results: "25",
      skip: 5,
      include_highlight: "true",
      include_row_data: "false",
      include_facets: true,
      cursor: null,
    });
    expect(fromAliases).toEqual({
      table: "test_articles_fts",
      schema: "main",
      query: "SQLite",
      columns: ["title", "body"],
      limit: 25,
      offset: 5,
      highlight: true,
      includeRowData: false,
      includeFacets: true,
    });

    // Canonical camelCase key wins regardless of insertion order
    const canonicalPrecedence = FtsSearchCodeModeValidationSchema.parse({
      include_row_data: true,
      includeRowData: false,
      max_results: 50,
      limit: 10,
      table_name: "other_fts",
      table: "test_articles_fts",
      search: "ignored",
      query: "SQLite",
    });
    expect(canonicalPrecedence.table).toBe("test_articles_fts");
    expect(canonicalPrecedence.query).toBe("SQLite");
    expect(canonicalPrecedence.includeRowData).toBe(false);
    expect(canonicalPrecedence.limit).toBe(10);

    // Null on canonical key falls back cleanly to non-null alias; optional nulls reset to defaults
    const nullFallback = FtsSearchCodeModeValidationSchema.parse({
      table: null,
      tableName: "test_articles_fts",
      query: null,
      q: "SQLite",
      schema: null,
      limit: null,
      offset: null,
      highlight: null,
      includeRowData: null,
      includeFacets: null,
      columns: null,
      cursor: null,
    });
    expect(nullFallback).toEqual({
      table: "test_articles_fts",
      query: "SQLite",
      limit: 100,
      highlight: false,
      includeRowData: true,
      includeFacets: false,
    });

    // Qualified column derives table when omitted, and Set/JSON columns normalize
    const derived = FtsSearchCodeModeValidationSchema.parse({
      columns: ['"docs_fts.title"'],
      query: "SQLite",
    });
    expect(derived.table).toBe("docs_fts");
    expect(derived.columns).toEqual(["title"]);

    const derivedQualified = FtsSearchCodeModeValidationSchema.parse({
      columns: ["main.test_articles_fts.title"],
      query: "SQLite",
    });
    expect(derivedQualified.table).toBe("main.test_articles_fts");

    const setCols = FtsSearchCodeModeValidationSchema.parse({
      table: "test_articles_fts",
      query: "SQLite",
      columns: new Set(["title", "body"]),
    });
    expect(setCols.columns).toEqual(["title", "body"]);

    // Preserves explicit empty schema string so handler raises INVALID_IDENTIFIER
    const emptySchema = FtsSearchCodeModeValidationSchema.parse({
      table: "test_articles_fts",
      query: "SQLite",
      schema: "   ",
    });
    expect(emptySchema.schema).toBe("   ");

    // Map / tuple unwrapping works
    const mapInput = FtsSearchCodeModeValidationSchema.parse(
      new Map<string, unknown>([
        ["tableName", "test_articles_fts"],
        ["search", "SQLite"],
        ["limit", 3],
      ]),
    );
    expect(mapInput.table).toBe("test_articles_fts");
    expect(mapInput.query).toBe("SQLite");
    expect(mapInput.limit).toBe(3);

    // Unrecognized key still fails .strict()
    expect(
      FtsSearchCodeModeValidationSchema.safeParse({
        table: "test_articles_fts",
        query: "SQLite",
        bogus_extra: 1,
      }).success,
    ).toBe(false);

    // Preprocessing is idempotent
    const sample = {
      fts_table: "test_articles_fts",
      db: "temp",
      search: "SQLite",
      cols: '["title"]',
      max_results: 5,
      include_row_data: false,
    };
    const once = preprocessFtsSearchInput(sample);
    const twice = preprocessFtsSearchInput(once);
    expect(twice).toEqual(once);
  });

  it("normalizes FtsRebuildCodeModeValidationSchema aliases, null fallback, tuples, and idempotency", () => {
    const parsed = FtsRebuildCodeModeValidationSchema.parse({
      table: null,
      fts_table: "test_articles_fts",
      database: "main",
    });
    expect(parsed).toEqual({
      table: "test_articles_fts",
      schema: "main",
    });

    const tupleParsed = FtsRebuildCodeModeValidationSchema.parse(["test_articles_fts"]);
    expect(tupleParsed).toEqual({ table: "test_articles_fts" });

    const emptySchema = FtsRebuildCodeModeValidationSchema.parse({
      table: "test_articles_fts",
      schema: "",
    });
    expect(emptySchema.schema).toBe("");

    const sample = { ftsTable: "test_articles_fts", alias: "temp" };
    const once = preprocessFtsRebuildInput(sample);
    expect(preprocessFtsRebuildInput(once)).toEqual(once);
  });

  it("rejects non-plain JS objects recursively with sentinel symbols", () => {
    const nonPlainPayloads: unknown[] = [
      new Date(),
      /abc/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      { table: new Date(), query: "x" },
      { table: "t", query: /abc/ },
      { table: "t", query: "x", columns: [new Uint8Array([1])] },
      { table: "t", query: "x", columns: new Set([new Date()]) },
      new Map<string, unknown>([["table", new ArrayBuffer(8)]]),
    ];

    for (const payload of nonPlainPayloads) {
      expect(preprocessFtsSearchDirectParams(payload)).toBe(INVALID_FTS_SEARCH_INPUT);
      expect(preprocessFtsSearchInput(payload)).toBe(INVALID_FTS_SEARCH_INPUT);
      const directRes = FtsSearchValidationSchema.safeParse(payload);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.issues[0]?.message).not.toContain("received symbol");
      }
      const cmRes = FtsSearchCodeModeValidationSchema.safeParse(payload);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.issues[0]?.message).not.toContain("received symbol");
      }
    }

    const nonPlainRebuildPayloads: unknown[] = [
      new Date(),
      /abc/,
      new Uint8Array([1]),
      { table: new Date() },
      { table: "t", schema: new ArrayBuffer(4) },
      new Map<string, unknown>([["table", /re/]]),
    ];

    for (const payload of nonPlainRebuildPayloads) {
      expect(preprocessFtsRebuildDirectParams(payload)).toBe(
        INVALID_FTS_REBUILD_INPUT,
      );
      expect(preprocessFtsRebuildInput(payload)).toBe(
        INVALID_FTS_REBUILD_INPUT,
      );
      const directRes = FtsRebuildValidationSchema.safeParse(payload);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.issues[0]?.message).not.toContain("received symbol");
      }
      const cmRes = FtsRebuildCodeModeValidationSchema.safeParse(payload);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.issues[0]?.message).not.toContain("received symbol");
      }
    }
  });

  it("rejects blank canonical overrides without falling back to aliases in Direct MCP", () => {
    for (const badSearch of [
      { table: "", tableName: "test_articles_fts", query: "SQLite" },
      { table: "   ", fts_table: "test_articles_fts", query: "SQLite" },
      { table: "test_articles_fts", query: "", search: "SQLite" },
      { table: "test_articles_fts", query: "   ", search_term: "SQLite" },
      { table: "test_articles_fts", query: "SQLite", columns: "", cols: ["title"] },
      { table: "test_articles_fts", query: "SQLite", columns: "   ", column_names: "title" },
      { table: "test_articles_fts", query: "SQLite", columns: ",", cols: ["title"] },
      { table: "test_articles_fts", query: "SQLite", columns: "   ,   " },
      { table: "test_articles_fts", query: "SQLite", columns: "title, , body" },
      { table: "test_articles_fts", query: "SQLite", columns: "title," },
      { table: "test_articles_fts", query: "SQLite", unknownExtra: null },
      { table: "test_articles_fts", query: "SQLite", unknownExtra: undefined },
    ]) {
      expect(
        FtsSearchValidationSchema.safeParse(badSearch).success,
        `Direct FtsSearchValidationSchema should reject blank canonical override ${JSON.stringify(badSearch)}`,
      ).toBe(false);
    }

    // Blank canonical schema is preserved rather than silently falling back to alias
    const blankSchemaSearch = FtsSearchValidationSchema.parse({
      table: "test_articles_fts",
      query: "SQLite",
      schema: "",
      database: "main",
    });
    expect(blankSchemaSearch.schema).toBe("");

    for (const badRebuild of [
      { table: "", tableName: "test_articles_fts" },
      { table: "   ", fts_table: "test_articles_fts" },
      { tableName: "", table_name: "test_articles_fts" },
    ]) {
      expect(
        FtsRebuildValidationSchema.safeParse(badRebuild).success,
        `Direct FtsRebuildValidationSchema should reject blank canonical override ${JSON.stringify(badRebuild)}`,
      ).toBe(false);
    }

    const blankSchemaRebuild = FtsRebuildValidationSchema.parse({
      table: "test_articles_fts",
      schema: "",
      database: "main",
    });
    expect(blankSchemaRebuild.schema).toBe("");
  });
});

describe("Part 9 FTS Handler Validation Error Surface", () => {
  let adapter: SqliteAdapter;
  let tools: Map<string, ToolDefinition["handler"]>;

  beforeAll(async () => {
    adapter = new SqliteAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    tools = new Map(
      getFtsTools(adapter).map((tool) => [tool.name, tool.handler]),
    );
  });

  afterAll(async () => {
    await adapter.disconnect();
  });

  it("returns structured VALIDATION_ERROR on invalid inputs without throwing", async () => {
    const searchHandler = tools.get("sqlite_fts_search");
    const rebuildHandler = tools.get("sqlite_fts_rebuild");
    expect(searchHandler).toBeDefined();
    expect(rebuildHandler).toBeDefined();

    const dummyCtx = { timestamp: new Date(), requestId: "test-req" };

    const cyclicSearch: Record<string, unknown> = {
      table: "test_articles_fts",
      query: "SQLite",
    };
    cyclicSearch["self"] = cyclicSearch;
    const sparseCols: string[] = [];
    sparseCols[1] = "title";
    const protoSearch: Record<string, unknown> = {
      table: "test_articles_fts",
      query: "SQLite",
    };
    Object.defineProperty(protoSearch, "__proto__", {
      value: {},
      enumerable: true,
    });

    for (const badSearch of [
      null,
      undefined,
      {},
      new Date(),
      /pattern/,
      new Error("err"),
      new URL("https://example.com"),
      cyclicSearch,
      protoSearch,
      Object.defineProperty(
        { table: "test_articles_fts", query: "SQLite" },
        "constructor",
        { value: 1, enumerable: true },
      ),
      Object.defineProperty(
        { table: "test_articles_fts", query: "SQLite" },
        "prototype",
        { value: 1, enumerable: true },
      ),
      { table: "test_articles_fts", query: "SQLite", columns: sparseCols },
      { table: "test_articles_fts", query: "SQLite", columns: "," },
      { table: "test_articles_fts", query: "SQLite", columns: "title, , body" },
      { table: "", tableName: "test_articles_fts", query: "SQLite" },
      { table: "test_articles_fts", query: "   " },
      { table: "test_articles_fts", query: "SQLite", limit: -1 },
      { table: "test_articles_fts", query: "SQLite", unknownExtra: null },
      { table: "test_articles_fts", query: "SQLite", extraBadKey: true },
    ]) {
      const res = (await searchHandler!(badSearch, dummyCtx)) as Record<
        string,
        unknown
      >;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(typeof res["recoverable"]).toBe("boolean");
      expect(String(res["error"])).not.toContain("received symbol");
      if (badSearch === null || badSearch === undefined) {
        expect(String(res["error"])).toContain("expected a plain object");
      }
    }

    const cyclicRebuild: Record<string, unknown> = {
      table: "test_articles_fts",
    };
    cyclicRebuild["self"] = cyclicRebuild;

    for (const badRebuild of [
      null,
      undefined,
      {},
      new Date(),
      /pattern/,
      new Error("err"),
      new URL("https://example.com"),
      cyclicRebuild,
      Object.defineProperty(
        { table: "test_articles_fts" },
        "__proto__",
        { value: {}, enumerable: true },
      ),
      Object.defineProperty(
        { table: "test_articles_fts" },
        "constructor",
        { value: 1, enumerable: true },
      ),
      { table: "", tableName: "test_articles_fts" },
      { table: "   " },
      { table: "test_articles_fts", unknownExtra: null },
      { table: "test_articles_fts", extraBadKey: true },
    ]) {
      const res = (await rebuildHandler!(badRebuild, dummyCtx)) as Record<
        string,
        unknown
      >;
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
      expect(res["category"]).toBe("validation");
      expect(typeof res["recoverable"]).toBe("boolean");
      expect(String(res["error"])).not.toContain("received symbol");
      if (badRebuild === null || badRebuild === undefined) {
        expect(String(res["error"])).toContain("expected a plain object");
      }
    }
  });
});
