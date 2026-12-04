/**
 * Schema, Preprocessing & Full 20-Tool `text` Group Sweep Tests (Text Part 10)
 *
 * Audits `FtsMatchInfoSchema`, `FtsHeadlineSchema`, `TextReplaceSchema`,
 * `TextTrimSchema`, their `*PostPreprocessSchema` and `*ValidationSchema`
 * companions, AND performs a full registration schema sweep across ALL 20
 * `text`-group tools on both `SqliteAdapter` (15 tools) and `NativeSqliteAdapter`
 * (20 tools, including all 5 FTS5 tools).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  FtsHeadlineCodeModeValidationSchema,
  FtsHeadlineDirectPostPreprocessSchema,
  FtsHeadlinePostPreprocessSchema,
  FtsHeadlineSchema,
  FtsHeadlineValidationSchema,
  FtsMatchInfoCodeModeValidationSchema,
  FtsMatchInfoDirectPostPreprocessSchema,
  FtsMatchInfoPostPreprocessSchema,
  FtsMatchInfoSchema,
  FtsMatchInfoValidationSchema,
  INVALID_FTS_HEADLINE_INPUT,
  INVALID_FTS_MATCH_INFO_INPUT,
  preprocessFtsHeadlineDirectParams,
  preprocessFtsMatchInfoDirectParams,
} from "../../../../src/adapters/sqlite/schemas/fts.js";
import { preprocessFtsMatchInfoInput } from "../../../../src/adapters/sqlite/schemas/fts/match-info-preprocess.js";
import { preprocessFtsHeadlineInput } from "../../../../src/adapters/sqlite/schemas/text/search-headline-preprocess.js";
import {
  INVALID_REPLACE_TRIM_INPUT,
  TextReplacePostPreprocessSchema,
  TextReplaceSchema,
  TextReplaceValidationSchema,
  TextTrimPostPreprocessSchema,
  TextTrimSchema,
  TextTrimValidationSchema,
  preprocessReplaceToolInput,
  preprocessTrimToolInput,
} from "../../../../src/adapters/sqlite/schemas/text.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import type { ToolDefinition } from "../../../../src/types/index.js";

function toInputJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: "input" });
  if (!isRecord(json)) {
    throw new Error("Expected JSON Schema object");
  }
  return json;
}

function assertRegistrationJsonSchemaHygiene(
  schema: z.ZodType,
  label: string,
  expectedKeys: readonly string[],
): void {
  const json = toInputJsonSchema(schema);
  expect(json["type"], `${label}.type`).toBe("object");
  expect(
    json["additionalProperties"],
    `${label}.additionalProperties`,
  ).toBe(false);
  const required = json["required"];
  expect(
    required === undefined ||
      (Array.isArray(required) && required.length === 0),
    `${label}.required should be absent or empty`,
  ).toBe(true);

  const props = json["properties"];
  expect(isRecord(props), `${label}.properties`).toBe(true);
  if (!isRecord(props)) return;

  expect(
    Object.keys(props).length,
    `${label} should expose non-empty properties`,
  ).toBeGreaterThan(0);

  for (const key of expectedKeys) {
    expect(props[key], `${label} missing property '${key}'`).toBeDefined();
  }

  for (const [key, prop] of Object.entries(props)) {
    expect(isRecord(prop), `${label}.properties.${key}`).toBe(true);
    if (!isRecord(prop)) continue;
    expect(
      typeof prop["description"] === "string" &&
        prop["description"].trim().length > 0,
      `${label}.properties.${key} must have a non-empty description`,
    ).toBe(true);
    expect(
      prop["default"],
      `${label}.properties.${key} must not inject a registration default`,
    ).toBeUndefined();
  }
}

describe("Text Part 10 Registration & Dual-Schema Audits", () => {
  describe("sqlite_fts_match_info Dual-Schema Contract", () => {
    const expectedMatchInfoKeys = [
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
      "format",
      "scoring",
      "mode",
      "rankFormat",
      "rank_format",
      "bm25Weights",
      "bm25_weights",
      "weights",
      "columnWeights",
      "column_weights",
      "includeRowData",
      "include_row_data",
      "includeRow",
      "include_row",
      "returnRowData",
      "return_row_data",
      "fullRow",
      "full_row",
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

    it("exports strict non-erased default-free registration schema", () => {
      assertRegistrationJsonSchemaHygiene(
        FtsMatchInfoSchema,
        "FtsMatchInfoSchema",
        expectedMatchInfoKeys,
      );

      const regParsed = FtsMatchInfoSchema.parse({
        tableName: "articles_fts",
        search_term: "sqlite",
        maxResults: 5,
      });
      expect(regParsed["limit"]).toBeUndefined();
      expect(regParsed["format"]).toBeUndefined();
      expect(regParsed["includeRowData"]).toBeUndefined();
      expect(regParsed["tableName"]).toBe("articles_fts");
      expect(regParsed["search_term"]).toBe("sqlite");

      expect(
        FtsMatchInfoSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          unknownProp: true,
        }).success,
      ).toBe(false);
    });

    it("enforces strict Direct MCP literal types, alias precedence, null fallback, and rejects containers/coercions", () => {
      const defaultsParsed = FtsMatchInfoValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
      });
      expect(defaultsParsed).toEqual({
        table: "articles_fts",
        query: "sqlite",
        format: "bm25",
        includeRowData: true,
        limit: 100,
      });

      const order1 = FtsMatchInfoValidationSchema.parse({
        fts_table: "wrong_fts",
        table: "right_fts",
        search_term: "wrong_q",
        query: "right_q",
        scoring: "rank",
        format: "bm25",
        weights: [9, 9],
        bm25Weights: [2, 1],
        max_results: 50,
        limit: 10,
      });
      const order2 = FtsMatchInfoValidationSchema.parse({
        table: "right_fts",
        fts_table: "wrong_fts",
        query: "right_q",
        search_term: "wrong_q",
        format: "bm25",
        scoring: "rank",
        bm25Weights: [2, 1],
        weights: [9, 9],
        limit: 10,
        max_results: 50,
      });
      expect(order1).toEqual({
        table: "right_fts",
        query: "right_q",
        format: "bm25",
        bm25Weights: [2, 1],
        includeRowData: true,
        limit: 10,
      });
      expect(order2).toEqual(order1);

      const directNullFallback = FtsMatchInfoValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
        schema: null,
        database: "aux",
        format: null,
        scoring: "rank",
        includeRowData: null,
        include_row: false,
        bm25Weights: null,
        column_weights: "[3, -0]",
        columns: "title, body",
        limit: null,
        top_k: -0,
        offset: null,
        skip: -0,
      });
      expect(directNullFallback).toEqual({
        table: "articles_fts",
        schema: "aux",
        query: "sqlite",
        columns: ["title", "body"],
        format: "rank",
        bm25Weights: [3, 0],
        includeRowData: false,
        limit: 0,
        offset: 0,
      });
      expect(Object.is(directNullFallback.limit, 0)).toBe(true);
      expect(Object.is(directNullFallback.offset, 0)).toBe(true);
      expect(Object.is(directNullFallback.bm25Weights?.[1], 0)).toBe(true);

      const onceDirect = preprocessFtsMatchInfoDirectParams({
        fts_table: "articles_fts",
        database: "aux",
        q: "sqlite",
        bm25Weights: "2, 1",
        max_results: 5,
      });
      expect(preprocessFtsMatchInfoDirectParams(onceDirect)).toEqual(onceDirect);

      // Direct MCP rejects Code Mode coercions, containers, tuples, padded enums, and omitted-table derivation
      for (const nonDirect of [
        ["articles_fts", "sqlite"],
        new Set(["articles_fts", "sqlite"]),
        new Map([["table", "articles_fts"], ["query", "sqlite"]]),
        { table: ["articles_fts"], query: "sqlite" },
        { table: "articles_fts", query: "sqlite", format: " rank " },
        { table: "articles_fts", query: "sqlite", bm25Weights: new Float32Array([2, 1]) },
        { table: "articles_fts", query: "sqlite", bm25Weights: new BigInt64Array([2n, 1n]) },
        { table: "articles_fts", query: "sqlite", bm25Weights: new Set([2, 1]) },
        { table: "articles_fts", query: "sqlite", bm25Weights: '["2", "1"]' },
        { table: "articles_fts", query: "sqlite", bm25Weights: [2n, 1n] },
        { table: "articles_fts", query: "sqlite", columns: new Set(["title"]) },
        { table: "articles_fts", query: "sqlite", limit: "10" },
        { table: "articles_fts", query: "sqlite", limit: 10n },
        { table: "articles_fts", query: "sqlite", includeRowData: "false" },
        { table: "articles_fts", query: "sqlite", includeRowData: 1 },
        { columns: ['"aux"."articles_fts"."title"'], q: "sqlite" },
        { table: "articles_fts", query: "sqlite", [Symbol("s")]: 1 },
      ]) {
        expect(
          FtsMatchInfoValidationSchema.safeParse(nonDirect).success,
          `Direct FtsMatchInfoValidationSchema should reject ${String(nonDirect)}`,
        ).toBe(false);
      }

      expect(
        FtsMatchInfoDirectPostPreprocessSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          tableName: "leftover",
        }).success,
      ).toBe(false);

      // Blank canonical overrides and malformed CSV/non-finite inputs must fail validation instead of falling back
      for (const blankOverride of [
        { table: "", tableName: "articles_fts", query: "sqlite" },
        { table: "   ", fts_table: "articles_fts", query: "sqlite" },
        { table: "articles_fts", query: "", search: "sqlite" },
        { table: "articles_fts", query: "   ", search_term: "sqlite" },
        { table: "articles_fts", query: "sqlite", format: "   ", scoring: "rank" },
        { table: "articles_fts", query: "sqlite", columns: "", cols: ["title"] },
        { table: "articles_fts", query: "sqlite", columns: ",", cols: ["title"] },
        { table: "articles_fts", query: "sqlite", columns: "   ,   " },
        { table: "articles_fts", query: "sqlite", columns: "title, , body" },
        { table: "articles_fts", query: "sqlite", columns: "title," },
        { table: "articles_fts", query: "sqlite", bm25Weights: "", weights: [1, 2] },
        { table: "articles_fts", query: "sqlite", bm25Weights: "   " },
        { table: "articles_fts", query: "sqlite", bm25Weights: [Infinity, 1] },
        { table: "articles_fts", query: "sqlite", bm25Weights: [Number.NaN, 1] },
      ]) {
        expect(
          FtsMatchInfoValidationSchema.safeParse(blankOverride).success,
          `Direct FtsMatchInfoValidationSchema should reject blank override ${JSON.stringify(blankOverride)}`,
        ).toBe(false);
      }

      for (const bad of [
        null,
        undefined,
        { table: new Date(), query: "sqlite" },
        { table: "articles_fts", query: /sqlite/ },
        { table: "articles_fts", query: "sqlite", columns: [new Uint8Array([1])] },
        { table: "articles_fts", query: "sqlite", extra: new ArrayBuffer(4) },
        { table: "articles_fts", query: "sqlite", bm25Weights: new Float32Array([1]) },
      ]) {
        expect(preprocessFtsMatchInfoDirectParams(bad)).toBe(
          INVALID_FTS_MATCH_INFO_INPUT,
        );
        const parsed = FtsMatchInfoValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toContain("received symbol");
        }
      }
    });

    it("enforces Code Mode alias precedence, null fallback, coercions, TypedArrays, non-plain guards, and idempotency", () => {
      const nullFallback = FtsMatchInfoCodeModeValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
        schema: null,
        database: "aux",
        format: null,
        scoring: " rank ",
        includeRowData: null,
        include_row: false,
        bm25Weights: null,
        column_weights: new Float32Array([3, 1]),
        columns: "title, body",
        limit: null,
        top_k: 4,
        offset: null,
        skip: 2,
      });
      expect(nullFallback).toEqual({
        table: "articles_fts",
        schema: "aux",
        query: "sqlite",
        columns: ["title", "body"],
        format: "rank",
        bm25Weights: [3, 1],
        includeRowData: false,
        limit: 4,
        offset: 2,
      });

      const qualifiedDerived = FtsMatchInfoCodeModeValidationSchema.parse({
        columns: ['"aux"."articles_fts"."title"'],
        q: "sqlite",
      });
      expect(qualifiedDerived.table).toBe('"aux"."articles_fts"');
      expect(qualifiedDerived.columns).toEqual([
        '"aux"."articles_fts"."title"',
      ]);

      const outerQuotedDerived = FtsMatchInfoCodeModeValidationSchema.parse({
        columns: ['"aux.articles_fts.title"'],
        q: "sqlite",
      });
      expect(outerQuotedDerived.table).toBe("aux.articles_fts");
      expect(outerQuotedDerived.columns).toEqual(["title"]);

      const idempotentSecond = FtsMatchInfoCodeModeValidationSchema.parse(nullFallback);
      expect(idempotentSecond).toEqual(nullFallback);

      expect(
        FtsMatchInfoCodeModeValidationSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          extraField: "nope",
        }).success,
      ).toBe(false);

      expect(
        FtsMatchInfoPostPreprocessSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          tableName: "leftover",
        }).success,
      ).toBe(false);

      const cyclicMatchInfo: Record<string, unknown> = {
        table: "articles_fts",
        query: "sqlite",
      };
      cyclicMatchInfo["self"] = cyclicMatchInfo;
      const sparseCols: unknown[] = ["title"];
      sparseCols.length = 2;
      const dirtyMap = new Map<unknown, unknown>([
        ["constructor", "articles_fts"],
        ["query", "sqlite"],
      ]);

      for (const bad of [
        { table: new Date(), query: "sqlite" },
        { table: "articles_fts", query: /sqlite/ },
        { table: "articles_fts", query: "sqlite", columns: [new Uint8Array([1])] },
        { table: "articles_fts", query: "sqlite", extra: new ArrayBuffer(4) },
        cyclicMatchInfo,
        { table: "articles_fts", query: "sqlite", columns: sparseCols },
        dirtyMap,
      ]) {
        expect(preprocessFtsMatchInfoInput(bad)).toBe(
          INVALID_FTS_MATCH_INFO_INPUT,
        );
        const parsed = FtsMatchInfoCodeModeValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toContain("received symbol");
        }
      }

      // Numeric/BigInt TypedArrays remain permitted strictly on bm25Weights aliases in Code Mode
      const typedWeightsParsed = FtsMatchInfoCodeModeValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
        weights: new BigInt64Array([2n, 1n]),
      });
      expect(typedWeightsParsed.bm25Weights).toEqual([2, 1]);
    });
  });

  describe("sqlite_fts_headline Dual-Schema Contract", () => {
    const expectedHeadlineKeys = [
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
      "startSel",
      "start_sel",
      "startMarker",
      "start_marker",
      "openTag",
      "open_tag",
      "startTag",
      "start_tag",
      "stopSel",
      "stop_sel",
      "stopMarker",
      "stop_marker",
      "endSel",
      "end_sel",
      "closeTag",
      "close_tag",
      "stopTag",
      "stop_tag",
      "snippetWords",
      "snippet_words",
      "maxWords",
      "max_words",
      "maxTokens",
      "max_tokens",
      "words",
      "tokens",
      "snippetTokens",
      "snippet_tokens",
      "contextWords",
      "context_words",
      "limit",
      "maxResults",
      "max_results",
      "maxRows",
      "max_rows",
      "topK",
      "top_k",
      "offset",
      "skip",
      "includeRowData",
      "include_row_data",
      "includeRow",
      "include_row",
      "returnRowData",
      "return_row_data",
      "fullRow",
      "full_row",
    ] as const;

    it("exports strict non-erased default-free registration schema", () => {
      assertRegistrationJsonSchemaHygiene(
        FtsHeadlineSchema,
        "FtsHeadlineSchema",
        expectedHeadlineKeys,
      );

      const regParsed = FtsHeadlineSchema.parse({
        fts_table: "articles_fts",
        search_term: "sqlite",
        columns: ["body"],
      });
      expect(regParsed["startSel"]).toBeUndefined();
      expect(regParsed["stopSel"]).toBeUndefined();
      expect(regParsed["snippetWords"]).toBeUndefined();
      expect(regParsed["limit"]).toBeUndefined();
      expect(regParsed["includeRowData"]).toBeUndefined();

      expect(
        FtsHeadlineSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          ellipsis: "...",
        }).success,
      ).toBe(false);
    });

    it("enforces strict Direct MCP literal types, alias precedence, empty marker preservation, and rejects containers/coercions", () => {
      const defaultsParsed = FtsHeadlineValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
      });
      expect(defaultsParsed).toEqual({
        table: "articles_fts",
        query: "sqlite",
        startSel: "<b>",
        stopSel: "</b>",
        snippetWords: 10,
        limit: 100,
        includeRowData: false,
      });

      const emptyMarkers = FtsHeadlineValidationSchema.parse({
        table: "articles_fts",
        query: "sqlite",
        startSel: "",
        startMarker: "[",
        stopSel: "",
        stopMarker: "]",
      });
      expect(emptyMarkers.startSel).toBe("");
      expect(emptyMarkers.stopSel).toBe("");

      const nullFallback = FtsHeadlineValidationSchema.parse({
        fts_table: "articles_fts",
        search_term: "sqlite",
        database: "aux",
        column: null,
        columns: ["body"],
        startSel: null,
        open_tag: "<mark>",
        stopSel: null,
        close_tag: "</mark>",
        snippetWords: null,
        context_words: 6,
        limit: null,
        max_rows: -0,
        offset: null,
        skip: -0,
        includeRowData: null,
        full_row: true,
      });
      expect(nullFallback).toEqual({
        table: "articles_fts",
        schema: "aux",
        query: "sqlite",
        column: "body",
        startSel: "<mark>",
        stopSel: "</mark>",
        snippetWords: 6,
        limit: 0,
        offset: 0,
        includeRowData: true,
      });
      expect(Object.is(nullFallback.limit, 0)).toBe(true);
      expect(Object.is(nullFallback.offset, 0)).toBe(true);
      expect(FtsHeadlineValidationSchema.parse(nullFallback)).toEqual(
        nullFallback,
      );

      const onceDirect = preprocessFtsHeadlineDirectParams({
        fts_table: "articles_fts",
        search_term: "sqlite",
        cols: ["body"],
        open_tag: "<mark>",
        close_tag: "</mark>",
      });
      expect(preprocessFtsHeadlineDirectParams(onceDirect)).toEqual(onceDirect);

      // Direct MCP rejects Code Mode coercions, containers, tuples, and omitted-table derivation
      for (const nonDirect of [
        ["articles_fts", "sqlite"],
        new Set(["articles_fts", "sqlite"]),
        new Map([["table", "articles_fts"], ["query", "sqlite"]]),
        { table: ["articles_fts"], query: "sqlite" },
        { table: "articles_fts", query: "sqlite", column: new Set(["body"]) },
        { table: "articles_fts", query: "sqlite", snippetWords: "6" },
        { table: "articles_fts", query: "sqlite", snippetWords: 6n },
        { table: "articles_fts", query: "sqlite", limit: "10" },
        { table: "articles_fts", query: "sqlite", limit: 10n },
        { table: "articles_fts", query: "sqlite", includeRowData: "true" },
        { table: "articles_fts", query: "sqlite", includeRowData: 1 },
        { column: "articles_fts.body", query: "sqlite" },
        { table: "articles_fts", query: "sqlite", [Symbol("s")]: 1 },
      ]) {
        expect(
          FtsHeadlineValidationSchema.safeParse(nonDirect).success,
          `Direct FtsHeadlineValidationSchema should reject ${String(nonDirect)}`,
        ).toBe(false);
      }

      // Empty/multi-column rejections
      expect(
        FtsHeadlineValidationSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          column: "",
        }).success,
      ).toBe(false);
      expect(
        FtsHeadlineValidationSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          columns: [],
        }).success,
      ).toBe(false);
      expect(
        FtsHeadlineValidationSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          columns: ["title", "body"],
        }).success,
      ).toBe(false);

      expect(
        FtsHeadlineDirectPostPreprocessSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          openTag: "<mark>",
        }).success,
      ).toBe(false);

      // Blank canonical overrides must fail validation instead of silently falling back to aliases
      for (const blankOverride of [
        { table: "", tableName: "articles_fts", query: "sqlite" },
        { table: "   ", fts_table: "articles_fts", query: "sqlite" },
        { table: "articles_fts", query: "", search: "sqlite" },
        { table: "articles_fts", query: "   ", search_term: "sqlite" },
        { table: "articles_fts", query: "sqlite", column: "", col: "body" },
        { table: "articles_fts", query: "sqlite", column: "   ", columns: ["body"] },
        { table: "articles_fts", query: "sqlite", column: [], col: "body" },
      ]) {
        expect(
          FtsHeadlineValidationSchema.safeParse(blankOverride).success,
          `Direct FtsHeadlineValidationSchema should reject blank override ${JSON.stringify(blankOverride)}`,
        ).toBe(false);
      }

      for (const bad of [
        null,
        undefined,
        { table: new Date(), query: "sqlite" },
        { table: "articles_fts", query: "sqlite", startSel: /tag/ },
        { table: "articles_fts", query: "sqlite", unknownArr: new Uint8Array([1]) },
      ]) {
        expect(preprocessFtsHeadlineDirectParams(bad)).toBe(
          INVALID_FTS_HEADLINE_INPUT,
        );
        const parsed = FtsHeadlineValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toContain("received symbol");
        }
      }
    });

    it("enforces Code Mode alias precedence, dotted-table derivation, column validation, non-plain guards, and idempotency", () => {
      const nullFallback = FtsHeadlineCodeModeValidationSchema.parse({
        fts_table: "articles_fts",
        search_term: "sqlite",
        database: "aux",
        column: null,
        columns: new Set(["body"]),
        startSel: null,
        open_tag: "<mark>",
        stopSel: null,
        close_tag: "</mark>",
        snippetWords: null,
        context_words: "6",
        limit: null,
        max_rows: 8n,
        offset: null,
        skip: 1,
        includeRowData: null,
        full_row: "yes",
      });
      expect(nullFallback).toEqual({
        table: "articles_fts",
        schema: "aux",
        query: "sqlite",
        column: "body",
        startSel: "<mark>",
        stopSel: "</mark>",
        snippetWords: 6,
        limit: 8,
        offset: 1,
        includeRowData: true,
      });

      expect(FtsHeadlineCodeModeValidationSchema.parse(nullFallback)).toEqual(
        nullFallback,
      );

      // Dotted table without column must not split table name
      const dottedTable = FtsHeadlineCodeModeValidationSchema.parse({
        table: "dot.fts",
        query: "sqlite",
      });
      expect(dottedTable.table).toBe("dot.fts");
      expect(dottedTable.column).toBeUndefined();

      // Omitted table with qualified column derives table in Code Mode
      const derivedTable = FtsHeadlineCodeModeValidationSchema.parse({
        column: "articles_fts.body",
        query: "sqlite",
      });
      expect(derivedTable.table).toBe("articles_fts");
      expect(derivedTable.column).toBe("body");

      expect(
        FtsHeadlinePostPreprocessSchema.safeParse({
          table: "articles_fts",
          query: "sqlite",
          openTag: "<mark>",
        }).success,
      ).toBe(false);

      for (const bad of [
        { table: new Date(), query: "sqlite" },
        { table: "articles_fts", query: "sqlite", startSel: /tag/ },
        { table: "articles_fts", query: "sqlite", unknownArr: new Uint8Array([1]) },
      ]) {
        expect(preprocessFtsHeadlineInput(bad)).toBe(INVALID_FTS_HEADLINE_INPUT);
        const parsed = FtsHeadlineCodeModeValidationSchema.safeParse(bad);
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toContain("received symbol");
        }
      }
    });
  });

  describe("TextReplace & TextTrim Dual-Schema Contracts", () => {
    it("exports strict default-free registration schemas for TextReplaceSchema and TextTrimSchema", () => {
      assertRegistrationJsonSchemaHygiene(TextReplaceSchema, "TextReplaceSchema", [
        "table",
        "tableName",
        "table_name",
        "schema",
        "database",
        "column",
        "columnName",
        "column_name",
        "search",
        "searchPattern",
        "search_pattern",
        "replacement",
        "replaceWith",
        "replace_with",
        "conditions",
        "whereClause",
        "where_clause",
        "expectedVersion",
        "expected_version",
        "version",
      ]);

      assertRegistrationJsonSchemaHygiene(TextTrimSchema, "TextTrimSchema", [
        "table",
        "tableName",
        "table_name",
        "schema",
        "database",
        "column",
        "columnName",
        "column_name",
        "mode",
        "trimMode",
        "trim_mode",
        "characters",
        "chars",
        "trimChars",
        "trim_chars",
        "conditions",
        "whereClause",
        "where_clause",
        "limit",
        "maxResults",
        "max_results",
        "offset",
        "skip",
      ]);

      const trimRegParsed = TextTrimSchema.parse({
        table_name: "users",
        column_name: "name",
      });
      expect(trimRegParsed["mode"]).toBeUndefined();
      expect(trimRegParsed["limit"]).toBeUndefined();

      // Registration schemas must forward boundary/domain-invalid numbers and conditions
      // variants to the handler rather than rejecting with raw MCP -32602 frames.
      for (const regInput of [
        { table: "users", column: "name", limit: 0 },
        { table: "users", column: "name", limit: 10001 },
        { table: "users", column: "name", limit: 1.5 },
        { table: "users", column: "name", offset: -1 },
        { table: "users", column: "name", offset: 1.5 },
        { table: "users", column: "name", conditions: [] },
        { table: "users", column: "name", conditions: "id = 1" },
        { table: "users", column: "name", conditions: { id: 1 } },
        {
          table: "users",
          column: "name",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
        {
          table: "users",
          column: "name",
          conditions: [{ column: "", operator: "=", value: 1 }],
        },
      ]) {
        expect(
          TextTrimSchema.safeParse(regInput).success,
          JSON.stringify(regInput),
        ).toBe(true);
      }

      for (const regReplaceInput of [
        {
          table: "users",
          column: "name",
          search: "a",
          replacement: "b",
          expectedVersion: 1.5,
        },
        {
          table: "users",
          column: "name",
          search: "a",
          replacement: "b",
          expectedVersion: Number.MAX_SAFE_INTEGER + 1,
        },
        {
          table: "users",
          column: "name",
          search: "a",
          replacement: "b",
          conditions: [],
        },
        {
          table: "users",
          column: "name",
          search: "a",
          replacement: "b",
          conditions: "id = 1",
        },
        {
          table: "users",
          column: "name",
          search: "a",
          replacement: "b",
          conditions: [{ column: "id", operator: "INVALID", value: 1 }],
        },
      ]) {
        expect(
          TextReplaceSchema.safeParse(regReplaceInput).success,
          JSON.stringify(regReplaceInput),
        ).toBe(true);
      }
    });

    it("normalizes aliases, empty replacement preservation, unknown keys, non-plain guards, and idempotency", () => {
      const replaceEmpty = TextReplaceValidationSchema.parse({
        table_name: "articles",
        column_name: "body",
        search_pattern: "draft",
        replacement: "",
        replaceWith: "ignored",
        expected_version: 2,
      });
      expect(replaceEmpty).toEqual({
        table: "articles",
        column: "body",
        search: "draft",
        replacement: "",
        expectedVersion: 2,
      });
      expect(TextReplaceValidationSchema.parse(replaceEmpty)).toEqual(
        replaceEmpty,
      );

      const replaceNullFallback = TextReplaceValidationSchema.parse({
        table: "articles",
        column: "body",
        database: "temp",
        search: "a",
        replacement: null,
        replace_with: "b",
        conditions: null,
        filter: { id: 1 },
        expectedVersion: null,
      });
      expect(replaceNullFallback).toEqual({
        table: "temp.articles",
        schema: "temp",
        column: "body",
        search: "a",
        replacement: "b",
        conditions: [{ column: "id", operator: "=", value: 1 }],
      });

      expect(
        TextReplaceValidationSchema.safeParse({
          table: "articles",
          column: "body",
          search: "a",
          replacement: "b",
          limit: 5,
        }).success,
      ).toBe(false);
      expect(
        TextReplacePostPreprocessSchema.safeParse({
          table: "articles",
          column: "body",
          search: "a",
          replacement: "b",
          replaceWith: "c",
        }).success,
      ).toBe(false);

      const trimParsed = TextTrimValidationSchema.parse({
        table_name: "articles",
        column_name: "title",
        trim_mode: "left",
        trim_chars: " ",
        max_results: 25,
        skip: 5,
      });
      expect(trimParsed).toEqual({
        table: "articles",
        column: "title",
        mode: "left",
        characters: " ",
        limit: 25,
        offset: 5,
      });
      expect(TextTrimValidationSchema.parse(trimParsed)).toEqual(trimParsed);

      expect(
        TextTrimPostPreprocessSchema.safeParse({
          table: "articles",
          column: "title",
          trimMode: "both",
        }).success,
      ).toBe(false);

      for (const bad of [
        { table: new Date(), column: "c", search: "a", replacement: "b" },
        { table: "t", column: "c", search: /a/, replacement: "b" },
      ]) {
        expect(preprocessReplaceToolInput(bad)).toBe(INVALID_REPLACE_TRIM_INPUT);
        expect(TextReplaceValidationSchema.safeParse(bad).success).toBe(false);
      }

      expect(
        preprocessTrimToolInput({
          table: "t",
          column: new Uint8Array([1]),
        }),
      ).toBe(INVALID_REPLACE_TRIM_INPUT);
    });
  });

  describe("Full 20-Tool `text` Group Registration Schema Sweep", () => {
    let wasmAdapter: SqliteAdapter | undefined;
    let nativeAdapter: NativeSqliteAdapter | undefined;
    let wasmTools: ToolDefinition[] = [];
    let nativeTools: ToolDefinition[] = [];

    const NON_FTS_TEXT_TOOLS = [
      "sqlite_regex_extract",
      "sqlite_regex_match",
      "sqlite_text_split",
      "sqlite_text_concat",
      "sqlite_text_replace",
      "sqlite_text_trim",
      "sqlite_text_case",
      "sqlite_text_substring",
      "sqlite_fuzzy_match",
      "sqlite_phonetic_match",
      "sqlite_text_normalize",
      "sqlite_text_validate",
      "sqlite_advanced_search",
      "sqlite_hybrid_search",
      "sqlite_text_sentiment",
    ] as const;

    const FTS5_TEXT_TOOLS = [
      "sqlite_fts_create",
      "sqlite_fts_search",
      "sqlite_fts_rebuild",
      "sqlite_fts_match_info",
      "sqlite_fts_headline",
    ] as const;

    beforeAll(async () => {
      wasmAdapter = new SqliteAdapter();
      await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
      wasmTools = wasmAdapter
        .getToolDefinitions()
        .filter((tool) => tool.group === "text");

      nativeAdapter = new NativeSqliteAdapter();
      await nativeAdapter.connect({ type: "sqlite", database: ":memory:" });
      nativeTools = nativeAdapter
        .getToolDefinitions()
        .filter((tool) => tool.group === "text");
    });

    afterAll(async () => {
      if (wasmAdapter !== undefined) {
        await wasmAdapter.disconnect();
      }
      if (nativeAdapter !== undefined) {
        await nativeAdapter.disconnect();
      }
    });

    it("registers all 15 non-FTS text tools on SqliteAdapter and all 20 text tools on NativeSqliteAdapter", () => {
      const wasmNames = wasmTools.map((t) => t.name).sort();
      const nativeNames = nativeTools.map((t) => t.name).sort();

      expect(wasmNames).toEqual([...NON_FTS_TEXT_TOOLS].sort());
      expect(nativeNames).toEqual(
        [...NON_FTS_TEXT_TOOLS, ...FTS5_TEXT_TOOLS].sort(),
      );
      expect(wasmTools.length).toBe(15);
      expect(nativeTools.length).toBe(20);
    });

    it("exports type: object, non-empty described properties, additionalProperties: false, zero required fields, and zero defaults across all 20 text tools", () => {
      for (const tool of nativeTools) {
        expect(
          tool.inputSchema instanceof z.ZodType,
          `${tool.name} inputSchema must be a ZodType`,
        ).toBe(true);
        if (!(tool.inputSchema instanceof z.ZodType)) continue;
        assertRegistrationJsonSchemaHygiene(
          tool.inputSchema,
          `NativeSqliteAdapter:${tool.name}`,
          [],
        );
      }

      for (const tool of wasmTools) {
        expect(
          tool.inputSchema instanceof z.ZodType,
          `${tool.name} inputSchema must be a ZodType`,
        ).toBe(true);
        if (!(tool.inputSchema instanceof z.ZodType)) continue;
        assertRegistrationJsonSchemaHygiene(
          tool.inputSchema,
          `SqliteAdapter:${tool.name}`,
          [],
        );
      }
    });

    it("returns structured VALIDATION_ERROR on empty {} and Date inputs across all 20 text handlers", async () => {
      for (const tool of nativeTools) {
        const emptyRes = await tool.handler(
          {},
          { requestId: "sweep-empty", timestamp: new Date() },
        );
        expect(isRecord(emptyRes), `${tool.name}({})`).toBe(true);
        if (isRecord(emptyRes)) {
          expect(emptyRes["success"], `${tool.name}({})`).toBe(false);
          expect(emptyRes["category"], `${tool.name}({})`).toBe("validation");
        }

        const dateRes = await tool.handler(
          { table: new Date() },
          { requestId: "sweep-date", timestamp: new Date() },
        );
        expect(isRecord(dateRes), `${tool.name}(Date)`).toBe(true);
        if (isRecord(dateRes)) {
          expect(dateRes["success"], `${tool.name}(Date)`).toBe(false);
          expect(dateRes["category"], `${tool.name}(Date)`).toBe("validation");
        }
      }
    });
  });
});
