/**
 * Stats Part 2 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_group_by`
 * and `sqlite_stats_histogram` (`GroupByStatsSchema` / `GroupByStatsValidationSchema`
 * and `HistogramSchema` / `HistogramValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, and single-element wrapper coercion
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  GroupByStatsSchema,
  GroupByStatsValidationSchema,
  HistogramSchema,
  HistogramValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 2 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(GroupByStatsSchema._zod.def.type).toBe("object");
    expect(HistogramSchema._zod.def.type).toBe("object");

    const groupByJson = z.toJSONSchema(GroupByStatsSchema, { io: "input" });
    expect(groupByJson.type).toBe("object");
    expect(groupByJson.additionalProperties).toBe(false);
    expect(groupByJson.required).toBeUndefined();
    expect(Object.keys(groupByJson.properties ?? {}).length).toBe(47);
    for (const defaultFreeKey of ["orderBy", "orderDirection", "limit"]) {
      const prop = isRecord(groupByJson.properties)
        ? groupByJson.properties[defaultFreeKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `GroupByStatsSchema '${defaultFreeKey}' must not define a pre-parse default`,
      ).toBe(false);
    }
    for (const [propName, propDef] of Object.entries(
      groupByJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `GroupByStatsSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const histJson = z.toJSONSchema(HistogramSchema, { io: "input" });
    expect(histJson.type).toBe("object");
    expect(histJson.additionalProperties).toBe(false);
    expect(histJson.required).toBeUndefined();
    expect(Object.keys(histJson.properties ?? {}).length).toBe(29);
    const bucketsProp = isRecord(histJson.properties)
      ? histJson.properties["buckets"]
      : undefined;
    expect(
      isRecord(bucketsProp) && "default" in bucketsProp,
      "HistogramSchema 'buckets' must not define a pre-parse default",
    ).toBe(false);
    for (const [propName, propDef] of Object.entries(
      histJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `HistogramSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and tuples", () => {
    for (const raw of [
      { tableName: "sales", groupBy: "category" },
      {
        tbl: "sales",
        field: "price",
        by: "category",
        aggregation: "sum",
        sortBy: "value",
        dir: "asc",
        maxGroups: 5,
        db: "main",
        where: "price >= 25",
      },
      {
        name: "sales",
        columnName: "price",
        groupColumn: "category",
        operation: "avg",
        sort: "asc",
        order: "value",
        maxResults: "3",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        valueColumn: null,
        targetColumn: "price",
        groupByColumn: null,
        group: "category",
        stat: null,
        fn: "max",
        orderBy: null,
        orderDirection: null,
        limit: null,
        top: 2,
        schema: null,
        alias: "main",
        whereClause: null,
      },
    ]) {
      const preParsed = GroupByStatsSchema.parse(raw);
      expect(GroupByStatsValidationSchema.parse(preParsed)).toEqual(
        GroupByStatsValidationSchema.parse(raw),
      );
    }

    expect(
      GroupByStatsValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        group_by_column: "category",
        order_by: "value",
        order_direction: "ascending",
        max_groups: 4n,
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      valueColumn: "price",
      groupByColumn: "category",
      orderBy: "value",
      orderDirection: "asc",
      limit: 4,
      whereClause: "id = 1",
    });

    expect(
      GroupByStatsValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["groupBy", "category"],
          ["maxRows", 10],
        ]),
      ),
    ).toEqual({
      table: "sales",
      groupByColumn: "category",
      orderBy: "group",
      orderDirection: "desc",
      limit: 10,
    });

    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        numBuckets: 4,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        valueColumn: "price",
        bins: "6",
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        buckets: null,
        binCount: 8,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price", nbins: 5 },
      { column: "sales.price", tiles: 3 },
    ]) {
      const preParsed = HistogramSchema.parse(raw);
      expect(HistogramValidationSchema.parse(preParsed)).toEqual(
        HistogramValidationSchema.parse(raw),
      );
    }

    expect(
      HistogramValidationSchema.parse({
        table_name: "sales",
        column_name: "price",
        num_buckets: 5n,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      buckets: 5,
      whereClause: "id > 0",
    });

    expect(
      HistogramValidationSchema.parse(new Set(["sales", "price", 4])),
    ).toEqual({
      table: "sales",
      column: "price",
      buckets: 4,
    });
  });

  it("should reject non-plain JS objects at top level and inside conditions", () => {
    for (const nonPlain of [
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
    ]) {
      expect(GroupByStatsValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
      expect(HistogramValidationSchema.safeParse(nonPlain).success).toBe(false);
    }

    expect(
      GroupByStatsValidationSchema.safeParse({
        table: "sales",
        groupByColumn: "category",
        conditions: new Date(),
      }).success,
    ).toBe(false);

    expect(
      HistogramValidationSchema.safeParse({
        table: "sales",
        column: "price",
        where: new RegExp("x"),
      }).success,
    ).toBe(false);
  });
});
