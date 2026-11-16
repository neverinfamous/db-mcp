/**
 * Dual-Schema Unit Tests for `sqlite_fuzzy_match` and `sqlite_phonetic_match`
 *
 * Verifies MCP SDK `tools/list` JSON Schema export (no top-level `z.preprocess`
 * erasure, `.strict()` / `additionalProperties: false`, complete `.describe()`,
 * no `.default()` masking), alias resolution & deletion, `snake_case` &
 * polymorphic WHERE normalization, idempotency, and non-plain object guards.
 */

import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FuzzyMatchPostPreprocessSchema,
  FuzzyMatchSchema,
  FuzzyMatchValidationSchema,
  PhoneticMatchPostPreprocessSchema,
  PhoneticMatchSchema,
  PhoneticMatchValidationSchema,
  resolveFuzzyMatchAliases,
  resolvePhoneticMatchAliases,
} from "../../../../src/adapters/sqlite/schemas/text/search-fuzzy-phonetic.js";
import {
  INVALID_FUZZY_PHONETIC_INPUT,
  preprocessFuzzyToolInput,
  preprocessPhoneticToolInput,
} from "../../../../src/adapters/sqlite/schemas/text/fuzzy-phonetic-preprocess.js";
import { getTextTools } from "../../../../src/adapters/sqlite/tools/text/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import { createTestAdapter } from "../../../utils/test-adapter.js";

function assertJsonSchemaHygiene(
  schema: z.ZodType,
  expectedKeys: readonly string[],
): Record<string, unknown> {
  const jsonSchema = z.toJSONSchema(schema);
  expect(isRecord(jsonSchema)).toBe(true);
  if (!isRecord(jsonSchema)) throw new Error("Expected JSON Schema object");

  expect(jsonSchema["type"]).toBe("object");
  expect(jsonSchema["additionalProperties"]).toBe(false);
  expect(jsonSchema["required"]).toBeUndefined();

  const props = jsonSchema["properties"];
  expect(isRecord(props)).toBe(true);
  if (!isRecord(props)) throw new Error("Expected JSON Schema properties");

  for (const key of expectedKeys) {
    expect(props[key], `Missing property '${key}'`).toBeDefined();
    const prop = props[key];
    expect(isRecord(prop), `Expected object schema for '${key}'`).toBe(true);
    if (isRecord(prop)) {
      expect(
        typeof prop["description"] === "string" &&
          prop["description"].trim().length > 0,
        `Property '${key}' must have a non-empty description`,
      ).toBe(true);
      expect(
        prop["default"],
        `Registration property '${key}' must not have default`,
      ).toBeUndefined();
    }
  }

  for (const [key, prop] of Object.entries(props)) {
    expect(isRecord(prop), `Expected object schema for '${key}'`).toBe(true);
    if (isRecord(prop)) {
      expect(
        typeof prop["description"] === "string" &&
          prop["description"].trim().length > 0,
        `Property '${key}' must have a non-empty description`,
      ).toBe(true);
    }
  }

  return jsonSchema;
}

const COMMON_KEYS = [
  "table",
  "tableName",
  "table_name",
  "name",
  "tbl",
  "column",
  "columnName",
  "column_name",
  "col",
  "field",
  "columns",
  "columnNames",
  "column_names",
  "cols",
  "fields",
  "schema",
  "database",
  "db",
  "alias",
  "search",
  "query",
  "searchTerm",
  "search_term",
  "term",
  "pattern",
  "text",
  "value",
  "conditions",
  "condition",
  "filter",
  "whereClause",
  "where_clause",
  "where",
  "limit",
  "maxResults",
  "max_results",
  "maxRows",
  "max_rows",
  "topK",
  "top_k",
  "offset",
  "skip",
] as const;

describe("Text Part 5 Dual-Schema Architecture", () => {
  describe("MCP Registration Schema & tools/list JSON Schema Hygiene", () => {
    it("exports full strict JSON Schema for FuzzyMatchSchema without defaults or required fields", () => {
      assertJsonSchemaHygiene(FuzzyMatchSchema, [
        ...COMMON_KEYS,
        "maxDistance",
        "max_distance",
        "distance",
        "maxDist",
        "max_dist",
        "editDistance",
        "edit_distance",
        "threshold",
        "tokenize",
        "tokenized",
        "splitWords",
        "split_words",
      ]);
    });

    it("exports full strict JSON Schema for PhoneticMatchSchema without defaults or required fields", () => {
      assertJsonSchemaHygiene(PhoneticMatchSchema, [
        ...COMMON_KEYS,
        "algorithm",
        "algo",
        "phoneticAlgorithm",
        "phonetic_algorithm",
        "method",
        "type",
        "mode",
        "includeRowData",
        "include_row_data",
        "includeRow",
        "include_row",
        "returnRowData",
        "return_row_data",
        "fullRow",
        "full_row",
      ]);
    });

    it("wires FuzzyMatchSchema and PhoneticMatchSchema as tool inputSchemas with readOnly annotations", () => {
      const adapter = createTestAdapter();
      const tools = getTextTools(adapter);
      const fuzzy = tools.find((t) => t.name === "sqlite_fuzzy_match");
      const phonetic = tools.find((t) => t.name === "sqlite_phonetic_match");

      expect(fuzzy?.inputSchema).toBe(FuzzyMatchSchema);
      expect(fuzzy?.annotations?.readOnlyHint).toBe(true);
      expect(phonetic?.inputSchema).toBe(PhoneticMatchSchema);
      expect(phonetic?.annotations?.readOnlyHint).toBe(true);
    });

    it("accepts alias-only inputs on registration schemas without injecting defaults", () => {
      const fuzzyRes = FuzzyMatchSchema.safeParse({
        tableName: "products",
        col: "name",
        query: "laptop",
        distance: "2",
        tokenized: "false",
        maxResults: "5",
        skip: "1",
        database: "main",
        where: "id = 1",
      });
      expect(fuzzyRes.success).toBe(true);
      if (fuzzyRes.success) {
        expect(fuzzyRes.data.maxDistance).toBeUndefined();
        expect(fuzzyRes.data.tokenize).toBeUndefined();
        expect(fuzzyRes.data.limit).toBeUndefined();
        expect(fuzzyRes.data.distance).toBe(2);
        expect(fuzzyRes.data.tokenized).toBe(false);
        expect(fuzzyRes.data.maxResults).toBe(5);
        expect(fuzzyRes.data.skip).toBe(1);
      }

      const phoneticRes = PhoneticMatchSchema.safeParse({
        tbl: "products",
        field: "name",
        term: "laptop",
        algo: "metaphone",
        includeRow: "true",
        topK: "7",
        alias: "main",
      });
      expect(phoneticRes.success).toBe(true);
      if (phoneticRes.success) {
        expect(phoneticRes.data.algorithm).toBeUndefined();
        expect(phoneticRes.data.includeRowData).toBeUndefined();
        expect(phoneticRes.data.limit).toBeUndefined();
        expect(phoneticRes.data.algo).toBe("metaphone");
        expect(phoneticRes.data.includeRow).toBe(true);
        expect(phoneticRes.data.topK).toBe(7);
      }
    });

    it("strictly rejects unknown keys and cross-tool keys on registration schemas", () => {
      expect(
        FuzzyMatchSchema.safeParse({
          table: "t",
          column: "c",
          search: "s",
          includeRowData: true,
        }).success,
      ).toBe(false);

      expect(
        PhoneticMatchSchema.safeParse({
          table: "t",
          column: "c",
          search: "s",
          maxDistance: 2,
        }).success,
      ).toBe(false);

      expect(
        FuzzyMatchSchema.safeParse({
          table: "t",
          column: "c",
          search: "s",
          unknownProp: 1,
        }).success,
      ).toBe(false);
    });

    it("accepts snake_case, boundary numbers, and polymorphic conditions on registration schemas so handler emits structured errors", () => {
      expect(
        FuzzyMatchSchema.safeParse({
          table_name: "products",
          column_name: "name",
          search_term: "lap",
          max_distance: 101,
          split_words: false,
          max_results: 0,
          offset: -1,
          conditions: "price > 10",
        }).success,
      ).toBe(true);

      expect(
        FuzzyMatchSchema.safeParse({
          table: "products",
          column: "name",
          search: "lap",
          conditions: [],
        }).success,
      ).toBe(true);

      expect(
        FuzzyMatchSchema.safeParse({
          table: "products",
          column: "name",
          search: "lap",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        }).success,
      ).toBe(true);

      expect(
        PhoneticMatchSchema.safeParse({
          table_name: "users",
          column_name: "username",
          search_term: "jon",
          phonetic_algorithm: "metaphone",
          include_row_data: true,
          top_k: 1001,
          where_clause: "id > 0",
          conditions: { active: 1 },
        }).success,
      ).toBe(true);

      expect(
        FuzzyMatchSchema.safeParse({
          table: "products",
          column: "name",
          search: "lap",
          conditions: [new Date()],
        }).success,
      ).toBe(false);
    });
  });

  describe("FuzzyMatchValidationSchema & Preprocessing", () => {
    it("applies canonical defaults and resolves all fuzzy aliases while deleting consumed keys", () => {
      const defaults = FuzzyMatchValidationSchema.parse({
        table: "products",
        column: "name",
        search: "laptop",
      });
      expect(defaults).toEqual({
        table: "products",
        column: "name",
        search: "laptop",
        maxDistance: 3,
        tokenize: true,
        limit: 10,
      });

      const aliased = FuzzyMatchValidationSchema.parse({
        tbl: "products",
        columns: ["name"],
        database: "main",
        searchTerm: "laptop",
        editDistance: "1",
        splitWords: "false",
        maxRows: "4",
        skip: "2",
        condition: { column: "category", operator: "=", value: "tech" },
      });
      expect(aliased).toEqual({
        schema: "main",
        table: "main.products",
        column: "name",
        search: "laptop",
        maxDistance: 1,
        tokenize: false,
        limit: 4,
        offset: 2,
        conditions: [{ column: "category", operator: "=", value: "tech" }],
      });
      expect(
        FuzzyMatchPostPreprocessSchema.safeParse(aliased).success,
      ).toBe(true);
    });

    it("supports snake_case keys, polymorphic where maps, null optional stripping, and canonical precedence", () => {
      const snake = FuzzyMatchValidationSchema.parse({
        table_name: "products",
        column_name: "name",
        search_term: "lap",
        max_distance: 2,
        split_words: false,
        max_results: 8,
        where_clause: "price = 10",
      });
      expect(snake).toEqual({
        table: "products",
        column: "name",
        search: "lap",
        maxDistance: 2,
        tokenize: false,
        limit: 8,
        whereClause: "price = 10",
      });

      const precedence = FuzzyMatchValidationSchema.parse({
        table: "canonical_tbl",
        tableName: "alias_tbl",
        column: "canonical_col",
        col: "alias_col",
        search: "canonical",
        query: "alias",
        maxDistance: 2,
        distance: 9,
        where: { category: "electronics" },
        schema: null,
        offset: null,
      });
      expect(precedence).toEqual({
        table: "canonical_tbl",
        column: "canonical_col",
        search: "canonical",
        maxDistance: 2,
        tokenize: true,
        limit: 10,
        conditions: [{ column: "category", operator: "=", value: "electronics" }],
      });
    });

    it("gives canonical fields precedence and strips null optional aliases cleanly", () => {
      const res = FuzzyMatchValidationSchema.parse({
        table: "canonical_tbl",
        tableName: "alias_tbl",
        column: "canonical_col",
        col: "alias_col",
        search: "canonical",
        query: "alias",
        maxDistance: 2,
        distance: 9,
        tokenize: false,
        tokenized: true,
        limit: 6,
        maxResults: 20,
        schema: null,
        offset: null,
        whereClause: null,
        where: { category: "electronics" },
      });
      expect(res).toEqual({
        table: "canonical_tbl",
        column: "canonical_col",
        search: "canonical",
        maxDistance: 2,
        tokenize: false,
        limit: 6,
        conditions: [{ column: "category", operator: "=", value: "electronics" }],
      });
    });

    it("derives table from qualified column and keeps preprocessFuzzyToolInput idempotent", () => {
      const inputs = [
        {
          database: "main",
          tableName: "products",
          columns: ["name"],
          query: "lap",
          threshold: 2,
          tokenized: false,
          topK: 5,
          skip: 1,
          where: "id = 1",
        },
        {
          col: "products.name",
          pattern: "lamp",
          filter: [{ column: "active", operator: "=", value: 1 }],
        },
        {
          schema: "   ",
          table: "products",
          column: "name",
          search: "lamp",
        },
      ];

      for (const raw of inputs) {
        const once = preprocessFuzzyToolInput(raw);
        const twice = preprocessFuzzyToolInput(once);
        expect(twice).toEqual(once);
        expect(resolveFuzzyMatchAliases(raw)).toEqual(once);
      }
    });

    it("rejects non-plain JS objects recursively and invalid boundaries", () => {
      const nonPlain = [
        new Date(),
        { table: "t", column: "c", search: "s", where: new Date() },
        { table: "t", column: "c", search: "s", filter: /abc/ },
        {
          table: "t",
          column: "c",
          search: "s",
          conditions: [{ column: "a", operator: "=", value: new Uint8Array(2) }],
        },
        {
          table: "t",
          column: "c",
          search: "s",
          condition: { nested: [new ArrayBuffer(4)] },
        },
      ];
      for (const payload of nonPlain) {
        expect(preprocessFuzzyToolInput(payload)).toBe(
          INVALID_FUZZY_PHONETIC_INPUT,
        );
        expect(FuzzyMatchValidationSchema.safeParse(payload).success).toBe(
          false,
        );
      }

      const invalidPayloads = [
        {},
        { table: "   ", column: "name", search: "a" },
        { table: "products", column: "", search: "a" },
        { table: "products", column: "name", search: "x".repeat(1001) },
        { table: "products", column: "name", search: "a", maxDistance: -1 },
        { table: "products", column: "name", search: "a", maxDistance: 101 },
        { table: "products", column: "name", search: "a", maxDistance: 1.5 },
        { table: "products", column: "name", search: "a", limit: 0 },
        { table: "products", column: "name", search: "a", limit: 1001 },
        { table: "products", column: "name", search: "a", offset: -1 },
        { table: "products", column: "name", search: "a", where: "   " },
        { table: "products", column: "name", search: "a", conditions: [] },
        { table: "products", column: "name", search: "a", bogusKey: 1 },
      ];
      for (const bad of invalidPayloads) {
        expect(FuzzyMatchValidationSchema.safeParse(bad).success).toBe(false);
      }
    });
  });

  describe("PhoneticMatchValidationSchema & Preprocessing", () => {
    it("applies canonical defaults and resolves all phonetic aliases while deleting consumed keys", () => {
      const defaults = PhoneticMatchValidationSchema.parse({
        table: "users",
        column: "last_name",
        search: "Smith",
      });
      expect(defaults).toEqual({
        table: "users",
        column: "last_name",
        search: "Smith",
        algorithm: "soundex",
        includeRowData: false,
        limit: 100,
      });

      const aliased = PhoneticMatchValidationSchema.parse({
        name: "users",
        field: "last_name",
        db: "main",
        value: "Smythe",
        phoneticAlgorithm: "metaphone",
        returnRowData: "true",
        maxResults: 15,
        skip: 3,
        where: "active = 1",
      });
      expect(aliased).toEqual({
        schema: "main",
        table: "main.users",
        column: "last_name",
        search: "Smythe",
        algorithm: "metaphone",
        includeRowData: true,
        limit: 15,
        offset: 3,
        whereClause: "active = 1",
      });
      expect(
        PhoneticMatchPostPreprocessSchema.safeParse(aliased).success,
      ).toBe(true);
    });

    it("supports snake_case keys, idempotency, and recursive non-plain object rejection", () => {
      const snake = PhoneticMatchValidationSchema.parse({
        table_name: "users",
        column_name: "username",
        search_term: "jon",
        algorithm: "metaphone",
        include_row_data: true,
        max_results: 25,
      });
      expect(snake).toEqual({
        table: "users",
        column: "username",
        search: "jon",
        algorithm: "metaphone",
        includeRowData: true,
        limit: 25,
      });

      const raw = {
        alias: "main",
        tbl: "users",
        cols: ["username"],
        text: "jon",
        mode: "metaphone",
        fullRow: true,
        topK: 12,
        skip: 2,
      };
      const once = preprocessPhoneticToolInput(raw);
      const twice = preprocessPhoneticToolInput(once);
      expect(twice).toEqual(once);
      expect(resolvePhoneticMatchAliases(raw)).toEqual(once);

      expect(
        preprocessPhoneticToolInput({
          table: "users",
          column: "username",
          search: "jon",
          where: new RegExp("abc"),
        }),
      ).toBe(INVALID_FUZZY_PHONETIC_INPUT);
    });
  });
});
