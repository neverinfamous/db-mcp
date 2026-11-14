/**
 * Stats Part 4 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_top_n`
 * and `sqlite_stats_distinct` (`TopNSchema` / `TopNValidationSchema` and
 * `DistinctValuesSchema` / `DistinctValuesValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `selectColumns`, and single-element wrapper coercion
 * - Boundary rejection (`n` / `limit` `<= 0` or `> 1000`, `selectColumns: []`, hex strings)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  DistinctValuesSchema,
  DistinctValuesValidationSchema,
  TopNSchema,
  TopNValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 4 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(TopNSchema._zod.def.type).toBe("object");
    expect(DistinctValuesSchema._zod.def.type).toBe("object");

    const topNJson = z.toJSONSchema(TopNSchema, { io: "input" });
    expect(topNJson.type).toBe("object");
    expect(topNJson.additionalProperties).toBe(false);
    expect(topNJson.required).toBeUndefined();
    expect(Object.keys(topNJson.properties ?? {}).length).toBe(42);
    for (const defKey of ["n", "orderDirection", "selectColumns"]) {
      const prop = isRecord(topNJson.properties)
        ? topNJson.properties[defKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `TopNSchema '${defKey}' must not define a pre-parse default`,
      ).toBe(false);
    }
    for (const [propName, propDef] of Object.entries(
      topNJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `TopNSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const distinctJson = z.toJSONSchema(DistinctValuesSchema, { io: "input" });
    expect(distinctJson.type).toBe("object");
    expect(distinctJson.additionalProperties).toBe(false);
    expect(distinctJson.required).toBeUndefined();
    expect(Object.keys(distinctJson.properties ?? {}).length).toBe(26);
    const limitProp = isRecord(distinctJson.properties)
      ? distinctJson.properties["limit"]
      : undefined;
    expect(
      isRecord(limitProp) && "default" in limitProp,
      "DistinctValuesSchema 'limit' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      distinctJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `DistinctValuesSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and tuples", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        limit: 3,
        direction: "asc",
        columns: ["id", "price"],
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        top: "5",
        sortDirection: "ascending",
        includeColumns: "id, product, price",
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        n: null,
        count: 4n,
        orderDirection: null,
        order: "descending",
        selectColumns: null,
        returnColumns: '["id", "price"]',
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price", maxRows: 2, dir: "asc" },
      { column: "sales.price", maxResults: 3, sortOrder: "desc" },
    ]) {
      const preParsed = TopNSchema.parse(raw);
      expect(TopNValidationSchema.parse(preParsed)).toEqual(
        TopNValidationSchema.parse(raw),
      );
    }

    expect(
      TopNValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        max_results: 4,
        sort_direction: "asc",
        include_columns: ["id", "price"],
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      n: 4,
      orderDirection: "asc",
      selectColumns: ["id", "price"],
      whereClause: "id = 1",
    });

    expect(
      TopNValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["sales", "price"]],
          ["n", new Set([2])],
          ["direction", ["asc"]],
          ["selectColumns", new Set(["id, category"])],
        ]),
      ),
    ).toEqual({
      table: "sales",
      column: "price",
      n: 2,
      orderDirection: "asc",
      selectColumns: ["id", "category"],
    });

    expect(
      TopNValidationSchema.parse({
        table: ["main", "sales"],
        column: "price",
      }),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      n: 10,
      orderDirection: "desc",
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
      const preParsed = DistinctValuesSchema.parse(raw);
      expect(DistinctValuesValidationSchema.parse(preParsed)).toEqual(
        DistinctValuesValidationSchema.parse(raw),
      );
    }

    expect(
      DistinctValuesValidationSchema.parse({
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
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects", () => {
    for (const badTopN of [
      {},
      { table: "sales" },
      { column: "price" },
      { table: "sales", column: "price", n: 0 },
      { table: "sales", column: "price", n: -5 },
      { table: "sales", column: "price", n: 1001 },
      { table: "sales", column: "price", n: 1.5 },
      { table: "sales", column: "price", n: "0x10" },
      { table: "sales", column: "price", orderDirection: "sideways" },
      { table: "sales", column: "price", selectColumns: [] },
      { table: "sales", column: "price", selectColumns: "   " },
      { table: "sales", column: "price", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "price", conditions: new Date() },
      { table: "sales", column: "price", where: /x/ },
      { table: "sales", column: "price", selectColumns: new Date() },
      { table: "sales", column: "price", selectColumns: [new Date()] },
    ]) {
      expect(
        TopNValidationSchema.safeParse(badTopN).success,
        `Expected TopNValidationSchema to reject ${String(badTopN)}`,
      ).toBe(false);
    }

    expect(
      TopNSchema.safeParse({
        table: "sales",
        column: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    for (const badDistinct of [
      {},
      { table: "sales" },
      { column: "category" },
      { table: "sales", column: "category", limit: 0 },
      { table: "sales", column: "category", limit: -1 },
      { table: "sales", column: "category", limit: 1001 },
      { table: "sales", column: "category", limit: 2.5 },
      { table: "sales", column: "category", limit: "0b10" },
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
        DistinctValuesValidationSchema.safeParse(badDistinct).success,
        `Expected DistinctValuesValidationSchema to reject ${String(badDistinct)}`,
      ).toBe(false);
    }

    expect(
      DistinctValuesSchema.safeParse({
        table: "sales",
        column: "category",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
  });
});
