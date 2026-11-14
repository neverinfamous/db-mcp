/**
 * Stats Part 7 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_hypothesis`,
 * `sqlite_window_row_number`, and `sqlite_stats_windowRowNumber`
 * (`HypothesisSchema` / `HypothesisValidationSchema` and
 * `WindowRowNumberSchema` / `RowNumberSchema` / `WindowRowNumberValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `columns`, `direction` modifier, and omitted-`table` promotion
 * - Boundary rejection (`limit < 1` or `> 1000`, `offset < 0`, `selectColumns: []`, hex strings,
 *   invalid `testType`, invalid `columns` arity, unknown keys)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  HypothesisSchema,
  HypothesisValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import {
  WindowRowNumberSchema,
  WindowRowNumberValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  RowNumberSchema,
  RowNumberValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 7 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(HypothesisSchema._zod.def.type).toBe("object");
    expect(WindowRowNumberSchema._zod.def.type).toBe("object");
    expect(RowNumberSchema).toBe(WindowRowNumberSchema);
    expect(RowNumberValidationSchema).toBe(WindowRowNumberValidationSchema);

    const hypJson = z.toJSONSchema(HypothesisSchema, { io: "input" });
    expect(hypJson.type).toBe("object");
    expect(hypJson.additionalProperties).toBe(false);
    expect(hypJson.required).toBeUndefined();
    expect(Object.keys(hypJson.properties ?? {}).length).toBe(43);

    for (const noDefaultKey of ["testType", "expectedMean", "mu"]) {
      const prop = isRecord(hypJson.properties)
        ? hypJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `HypothesisSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      hypJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `HypothesisSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const rnJson = z.toJSONSchema(WindowRowNumberSchema, { io: "input" });
    expect(rnJson.type).toBe("object");
    expect(rnJson.additionalProperties).toBe(false);
    expect(rnJson.required).toBeUndefined();
    expect(Object.keys(rnJson.properties ?? {}).length).toBe(52);

    for (const noDefaultKey of ["limit", "n", "top", "offset"]) {
      const prop = isRecord(rnJson.properties)
        ? rnJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowRowNumberSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      rnJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowRowNumberSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and containers", () => {
    for (const raw of [
      {
        tableName: "sales",
        col: "price",
        test: "one_sample_ttest",
        mu: 25,
      },
      {
        tbl: "sales",
        col1: "price",
        col2: "quantity",
        type: "2_sample_ttest",
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        groupBy: "category",
        testType: "ttest_two",
        database: "main",
        condition: { category: "office" },
      },
      {
        table: "sales",
        columns: ["category", "status"],
        test: "chi2",
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        expectedMean: null,
        hypothesizedMean: 12.5,
        testType: null,
        type: "ttest_one",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price", testType: "ttest_one", mean: "15" },
      { column: "sales.price", testType: "ttest_one", targetMean: 0 },
    ]) {
      const preParsed = HypothesisSchema.parse(raw);
      expect(HypothesisValidationSchema.parse(preParsed)).toEqual(
        HypothesisValidationSchema.parse(raw),
      );
    }

    expect(
      HypothesisValidationSchema.parse({
        table_name: "sales",
        target_column: "price",
        group_by_column: "category",
        test_type: "two_sample_t",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      groupColumn: "category",
      testType: "ttest_two",
      whereClause: "id > 0",
    });

    expect(
      HypothesisValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["column", new Set(["price"])],
          ["test_type", "ttest_one"],
          ["hypothesized_mean", 50],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      testType: "ttest_one",
      expectedMean: 50,
    });

    for (const raw of [
      { tableName: "sales", sortBy: "price DESC", n: 5 },
      {
        tbl: "sales",
        orderColumn: "price",
        direction: "DESC",
        partitionColumn: "category",
        includeColumns: ["id", "price"],
        maxRows: 35,
        skip: 2,
        db: "main",
        where: "price >= 10",
      },
      {
        table: null,
        tableName: "sales",
        orderBy: null,
        column: "price ASC",
        partitionBy: null,
        groupBy: "category",
        selectColumns: null,
        cols: ["id", "category"],
        limit: null,
        top: 12,
        offset: null,
        pageOffset: 4,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price DESC", count: 8 },
      { orderBy: "sales.price DESC", max: 6 },
    ]) {
      const preParsed = WindowRowNumberSchema.parse(raw);
      expect(WindowRowNumberValidationSchema.parse(preParsed)).toEqual(
        WindowRowNumberValidationSchema.parse(raw),
      );
    }

    expect(
      WindowRowNumberValidationSchema.parse({
        table_name: "sales",
        order_column: "price",
        order_direction: "DESC NULLS LAST",
        partition_by: ["category", "region"],
        include_columns: "id, price",
        max_rows: 40,
        page_offset: 5,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      orderBy: "price DESC NULLS LAST",
      partitionBy: "category, region",
      selectColumns: ["id", "price"],
      limit: 40,
      offset: 5,
      whereClause: "id > 0",
    });
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects", () => {
    for (const badHyp of [
      {},
      { table: "sales", column: "price" },
      { table: "sales", column: "price", testType: "anova" },
      { table: "sales", column: "price", testType: "ttest_one", expectedMean: "0x10" },
      { table: "sales", columns: ["a", "b"], testType: "ttest_one" },
      { table: "sales", columns: ["a", "b", "c", "d"], testType: "ttest_two" },
      { table: "sales", column: "price", testType: "ttest_one", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      { table: new Date(), column: "price", testType: "ttest_one" },
      { table: "sales", column: "price", testType: "ttest_one", expectedMean: new Date() },
    ]) {
      expect(
        () => HypothesisValidationSchema.parse(badHyp),
        `Expected HypothesisValidationSchema to reject ${String(badHyp)}`,
      ).toThrow();
    }

    expect(() =>
      HypothesisSchema.parse({
        table: "sales",
        column: "price",
        testType: "ttest_one",
        unexpectedParam: true,
      }),
    ).toThrow();

    for (const badRn of [
      {},
      { table: "sales" },
      { orderBy: "price" },
      { table: "sales", orderBy: "price", limit: 0 },
      { table: "sales", orderBy: "price", limit: 1001 },
      { table: "sales", orderBy: "price", limit: "0x10" },
      { table: "sales", orderBy: "price", offset: -1 },
      { table: "sales", orderBy: "price", selectColumns: [] },
      { table: "sales", orderBy: "price", selectColumns: "   " },
      { table: "sales", orderBy: "price", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      { table: "sales", orderBy: new Date() },
      { table: "sales", orderBy: "price", direction: new Date() },
    ]) {
      expect(
        () => WindowRowNumberValidationSchema.parse(badRn),
        `Expected WindowRowNumberValidationSchema to reject ${String(badRn)}`,
      ).toThrow();
    }

    expect(() =>
      WindowRowNumberSchema.parse({
        table: "sales",
        orderBy: "price",
        unexpectedParam: true,
      }),
    ).toThrow();
  });
});
