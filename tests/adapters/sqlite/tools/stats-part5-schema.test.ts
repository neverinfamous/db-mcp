/**
 * Stats Part 5 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_summary`
 * and `sqlite_stats_frequency` (`SummaryStatsSchema` / `SummaryStatsValidationSchema`
 * and `FrequencySchema` / `FrequencyValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `columns`, omitted-`table` promotion, and wrapper coercion
 * - Boundary rejection (`limit` `<= 0` or `> 1000`, `columns: []`, hex strings)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  FrequencySchema,
  FrequencyValidationSchema,
  SummaryStatsSchema,
  SummaryStatsValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 5 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(SummaryStatsSchema._zod.def.type).toBe("object");
    expect(FrequencySchema._zod.def.type).toBe("object");

    const summaryJson = z.toJSONSchema(SummaryStatsSchema, { io: "input" });
    expect(summaryJson.type).toBe("object");
    expect(summaryJson.additionalProperties).toBe(false);
    expect(summaryJson.required).toBeUndefined();
    expect(Object.keys(summaryJson.properties ?? {}).length).toBe(26);
    const colsProp = isRecord(summaryJson.properties)
      ? summaryJson.properties["columns"]
      : undefined;
    expect(
      isRecord(colsProp) && "default" in colsProp,
      "SummaryStatsSchema 'columns' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      summaryJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `SummaryStatsSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const freqJson = z.toJSONSchema(FrequencySchema, { io: "input" });
    expect(freqJson.type).toBe("object");
    expect(freqJson.additionalProperties).toBe(false);
    expect(freqJson.required).toBeUndefined();
    expect(Object.keys(freqJson.properties ?? {}).length).toBe(26);
    const limitProp = isRecord(freqJson.properties)
      ? freqJson.properties["limit"]
      : undefined;
    expect(
      isRecord(limitProp) && "default" in limitProp,
      "FrequencySchema 'limit' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      freqJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `FrequencySchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and tuples", () => {
    for (const raw of [
      { tableName: "sales" },
      {
        tbl: "sales",
        cols: ["price", "quantity"],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        fields: "price, quantity",
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        columns: null,
        columnNames: '["price", "quantity"]',
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { columns: ["sales.price"] },
      { column: "sales.price", schema: "temp" },
    ]) {
      const preParsed = SummaryStatsSchema.parse(raw);
      expect(SummaryStatsValidationSchema.parse(preParsed)).toEqual(
        SummaryStatsValidationSchema.parse(raw),
      );
    }

    expect(
      SummaryStatsValidationSchema.parse({
        table_name: "sales",
        column_names: ["price", "quantity"],
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      columns: ["price", "quantity"],
      whereClause: "id = 1",
    });

    expect(
      SummaryStatsValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["columns", new Set(["price, quantity"])],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      columns: ["price", "quantity"],
    });

    for (const raw of [
      { tableName: "sales", columnName: "category" },
      {
        tbl: "sales",
        field: "category",
        n: 5,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "category",
        top: "10",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "category",
        limit: null,
        maxResults: 8n,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.category", count: 3 },
      { column: "sales.category", maxRows: 4 },
    ]) {
      const preParsed = FrequencySchema.parse(raw);
      expect(FrequencyValidationSchema.parse(preParsed)).toEqual(
        FrequencyValidationSchema.parse(raw),
      );
    }

    expect(
      FrequencyValidationSchema.parse({
        table_name: "sales",
        target_column: "category",
        max_rows: 15,
        where_clause: "price > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "category",
      limit: 15,
      whereClause: "price > 0",
    });

    expect(
      FrequencyValidationSchema.parse({
        table: ["main", "sales"],
        column: "category",
      }),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "category",
      limit: 20,
    });
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects", () => {
    for (const badSummary of [
      {},
      { table: "   " },
      { table: "sales", columns: [] },
      { table: "sales", columns: "   " },
      { table: "sales", columns: Array.from({ length: 101 }, (_, i) => `c${i}`) },
      { table: "sales", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", conditions: new Date() },
      { table: "sales", where: /x/ },
      { table: "sales", columns: new Date() },
      { table: "sales", columns: [new Date()] },
    ]) {
      expect(
        SummaryStatsValidationSchema.safeParse(badSummary).success,
        `Expected SummaryStatsValidationSchema to reject ${String(badSummary)}`,
      ).toBe(false);
    }

    expect(
      SummaryStatsSchema.safeParse({
        table: "sales",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    for (const badFreq of [
      {},
      { table: "sales" },
      { column: "category" },
      { table: "sales", column: "category", limit: 0 },
      { table: "sales", column: "category", limit: -1 },
      { table: "sales", column: "category", limit: 1001 },
      { table: "sales", column: "category", limit: 2.5 },
      { table: "sales", column: "category", limit: "0x10" },
      { table: "sales", column: "category", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "category", conditions: new Date() },
      { table: "sales", column: "category", filter: new Uint8Array([1]) },
    ]) {
      expect(
        FrequencyValidationSchema.safeParse(badFreq).success,
        `Expected FrequencyValidationSchema to reject ${String(badFreq)}`,
      ).toBe(false);
    }

    expect(
      FrequencySchema.safeParse({
        table: "sales",
        column: "category",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
  });
});
