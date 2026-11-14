/**
 * Stats Part 3 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_percentile`
 * and `sqlite_stats_correlation` (`PercentileSchema` / `PercentileValidationSchema`
 * and `CorrelationSchema` / `CorrelationValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, `TypedArray`, tuple, and single-element wrapper coercion
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  CorrelationSchema,
  CorrelationValidationSchema,
  PercentileSchema,
  PercentileValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 3 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(PercentileSchema._zod.def.type).toBe("object");
    expect(CorrelationSchema._zod.def.type).toBe("object");

    const pctJson = z.toJSONSchema(PercentileSchema, { io: "input" });
    expect(pctJson.type).toBe("object");
    expect(pctJson.additionalProperties).toBe(false);
    expect(pctJson.required).toBeUndefined();
    expect(Object.keys(pctJson.properties ?? {}).length).toBe(28);
    const pctProp = isRecord(pctJson.properties)
      ? pctJson.properties["percentiles"]
      : undefined;
    expect(
      isRecord(pctProp) && "default" in pctProp,
      "PercentileSchema 'percentiles' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      pctJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `PercentileSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const corrJson = z.toJSONSchema(CorrelationSchema, { io: "input" });
    expect(corrJson.type).toBe("object");
    expect(corrJson.additionalProperties).toBe(false);
    expect(corrJson.required).toBeUndefined();
    expect(Object.keys(corrJson.properties ?? {}).length).toBe(37);
    for (const [propName, propDef] of Object.entries(
      corrJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `CorrelationSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, TypedArrays, and tuples", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        p: [0, 25, 50, 75, 99.9, 100],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        quantiles: new Float64Array([10, 50, 90]),
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        percentiles: null,
        pct: "25, 75",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price" },
      { column: "sales.price", quantile: 50 },
    ]) {
      const preParsed = PercentileSchema.parse(raw);
      expect(PercentileValidationSchema.parse(preParsed)).toEqual(
        PercentileValidationSchema.parse(raw),
      );
    }

    expect(
      PercentileValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [25, 50, 75],
      whereClause: "id = 1",
    });

    expect(
      PercentileValidationSchema.parse([
        "sales",
        "price",
        new Float64Array([-0, 50, 100]),
      ]),
    ).toEqual({
      table: "sales",
      column: "price",
      percentiles: [0, 50, 100],
    });

    for (const raw of [
      { tableName: "sales", col1: "price", col2: "quantity" },
      {
        tbl: "sales",
        xColumn: "price",
        yColumn: "quantity",
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        field1: "price",
        field2: "quantity",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column1: null,
        columnX: "price",
        column2: null,
        columnY: "quantity",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales", columns: ["price", "quantity"] },
      { tableName: "sales", cols: "price, quantity" },
      { column1: "sales.price", column2: "quantity" },
      { columns: ["sales.price", "quantity"] },
      { table: "sales.price", column1: "quantity" },
    ]) {
      const preParsed = CorrelationSchema.parse(raw);
      expect(CorrelationValidationSchema.parse(preParsed)).toEqual(
        CorrelationValidationSchema.parse(raw),
      );
    }

    expect(
      CorrelationValidationSchema.parse({
        table_name: "sales",
        x_column: "price",
        y_column: "quantity",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
      whereClause: "id > 0",
    });

    expect(
      CorrelationValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["x", "price"],
          ["y", "quantity"],
        ]),
      ),
    ).toEqual({
      table: "sales",
      column1: "price",
      column2: "quantity",
    });
  });

  it("should reject out-of-range/empty percentiles, invalid columns lengths, and non-plain JS objects", () => {
    for (const badPct of [
      {},
      { table: "sales", column: "price", percentiles: [] },
      { table: "sales", column: "price", percentiles: [-0.1] },
      { table: "sales", column: "price", percentiles: [100.1] },
      { table: "sales", column: "price", percentiles: ["0x10"] },
      { table: "sales", column: "price", percentiles: "abc" },
      { table: "sales", column: "price", percentiles: [null] },
    ]) {
      expect(PercentileValidationSchema.safeParse(badPct).success).toBe(false);
    }

    for (const badCorr of [
      {},
      { table: "sales", columns: [] },
      { table: "sales", columns: ["price"] },
      { table: "sales", columns: ["id", "price", "quantity"] },
    ]) {
      expect(CorrelationValidationSchema.safeParse(badCorr).success).toBe(
        false,
      );
    }

    for (const nonPlain of [
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
    ]) {
      expect(PercentileValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
      expect(CorrelationValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
    }

    expect(
      PercentileValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: new Date(),
      }).success,
    ).toBe(false);

    expect(
      CorrelationValidationSchema.safeParse({
        table: "sales",
        column1: "price",
        column2: "quantity",
        where: new RegExp("x"),
      }).success,
    ).toBe(false);
  });
});
