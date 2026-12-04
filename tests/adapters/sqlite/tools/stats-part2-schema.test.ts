/**
 * Stats Part 2 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_group_by`
 * and `sqlite_stats_histogram` (`GroupByStatsSchema` / `GroupByStatsValidationSchema` /
 * `GroupByStatsCodeModeValidationSchema` and `HistogramSchema` /
 * `HistogramValidationSchema` / `HistogramCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions, zero defaults/nulls)
 * - Pre-parse + direct validation idempotency across documented aliases and `null` fallbacks
 * - Strict gating of Code Mode coercions (`snake_case`, `Map`, `Set`, tuples, numeric/string/enum coercions, dotted `table` splitting)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`), dirty container, Symbol, and own `__proto__` rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  GroupByStatsSchema,
  GroupByStatsValidationSchema,
  GroupByStatsCodeModeValidationSchema,
  HistogramSchema,
  HistogramValidationSchema,
  HistogramCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

function assertNoDefaultOrNullSchema(node: unknown, path = "root"): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoDefaultOrNullSchema(node[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  expect("default" in node, `Unexpected "default" property at ${path}`).toBe(
    false,
  );
  expect(node["type"] === "null", `Unexpected "null" type at ${path}`).toBe(
    false,
  );
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Unexpected nullable type array at ${path}`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

describe("Stats Tools Part 2 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, zero defaults/nulls, and additionalProperties: false", () => {
    expect(GroupByStatsSchema._zod.def.type).toBe("object");
    expect(HistogramSchema._zod.def.type).toBe("object");

    const groupByJson = z.toJSONSchema(GroupByStatsSchema, { io: "input" });
    assertNoDefaultOrNullSchema(groupByJson);
    expect(groupByJson.type).toBe("object");
    expect(groupByJson.additionalProperties).toBe(false);
    expect(groupByJson.required).toBeUndefined();
    expect(Object.keys(groupByJson.properties ?? {}).length).toBe(47);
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
    assertNoDefaultOrNullSchema(histJson);
    expect(histJson.type).toBe("object");
    expect(histJson.additionalProperties).toBe(false);
    expect(histJson.required).toBeUndefined();
    expect(Object.keys(histJson.properties ?? {}).length).toBe(29);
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

  it("should preserve pre-parse + direct validation idempotency and gate Code Mode coercions", () => {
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
        maxResults: 3,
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
      { valueColumn: "sales.price", groupByColumn: "category", stat: "sum" },
    ]) {
      const preParsed = GroupByStatsSchema.parse(raw);
      expect(GroupByStatsValidationSchema.parse(preParsed)).toEqual(
        GroupByStatsValidationSchema.parse(raw),
      );
    }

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
        bins: 6,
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
      { column: "sales.price", tiles: 3 },
    ]) {
      const preParsed = HistogramSchema.parse(raw);
      expect(HistogramValidationSchema.parse(preParsed)).toEqual(
        HistogramValidationSchema.parse(raw),
      );
    }

    // Registration schemas and Direct validation reject Code Mode coercions & containers
    expect(
      GroupByStatsSchema.safeParse({
        table: ["sales"],
        groupByColumn: "category",
      }).success,
    ).toBe(false);
    expect(
      GroupByStatsSchema.safeParse({
        table: "sales",
        groupByColumn: "category",
        limit: "3",
      }).success,
    ).toBe(false);
    expect(
      GroupByStatsSchema.safeParse({
        table: "sales",
        groupByColumn: "category",
        orderDirection: "ascending",
      }).success,
    ).toBe(false);
    expect(
      GroupByStatsSchema.safeParse({
        table: "sales",
        groupByColumn: "category",
        column: 1,
      }).success,
    ).toBe(false);
    expect(
      HistogramSchema.safeParse({
        table: "sales",
        column: "price",
        bins: "6",
      }).success,
    ).toBe(false);
    expect(
      HistogramSchema.safeParse({
        table: ["sales"],
        column: "price",
      }).success,
    ).toBe(false);

    for (const badDirectGroupBy of [
      { table_name: "sales", group_by_column: "category" },
      { table: "sales", groupByColumn: "category", limit: "3" },
      { table: "sales", groupByColumn: "category", maxGroups: 4n },
      { table: "sales", groupByColumn: "category", orderDirection: "ascending" },
      { table: "sales", groupByColumn: "category", orderBy: "VALUE" },
      { table: "sales", groupByColumn: "category", valueColumn: 1 },
      { table: ["sales"], groupByColumn: "category" },
      { table: "   ", tableName: "sales", groupByColumn: "category" },
      {
        table: "sales",
        valueColumn: "   ",
        col: "price",
        groupByColumn: "category",
      },
      { table: "sales", groupByColumn: "   ", groupBy: "category" },
      {
        table: "sales",
        groupByColumn: "category",
        orderBy: "   ",
        sort: "value",
      },
      {
        table: "sales",
        groupByColumn: "category",
        orderDirection: "   ",
        sort: "asc",
      },
      new Map<string, unknown>([
        ["tableName", "sales"],
        ["groupBy", "category"],
      ]),
      new Set(["sales", "category"]),
      {
        table: "sales",
        groupByColumn: "category",
        conditions: new Map([["id", 1]]),
      },
    ]) {
      expect(
        GroupByStatsValidationSchema.safeParse(badDirectGroupBy).success,
      ).toBe(false);
    }

    for (const badDirectHist of [
      { table: "sales.price" },
      { table_name: "sales", column_name: "price" },
      { table: "sales", column: "price", buckets: "4" },
      { table: "sales", column: "price", numBuckets: 5n },
      { table: ["sales"], column: "price" },
      { table: "   ", tableName: "sales", column: "price" },
      { table: "sales", column: "   ", col: "price" },
      { column: "   ", col: "sales.price" },
      new Set(["sales", "price", 4]),
      { table: "sales", column: "price", where: new Set(["id = 1"]) },
    ]) {
      expect(HistogramValidationSchema.safeParse(badDirectHist).success).toBe(
        false,
      );
    }

    expect(
      GroupByStatsSchema.safeParse({
        table: "sales",
        groupByColumn: "category",
        conditions: new Map([["id", 1]]),
      }).success,
    ).toBe(false);
    expect(
      HistogramSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: new Set(["id = 1"]),
      }).success,
    ).toBe(false);

    // Code Mode schemas retain snake_case, Map/Set/tuples, scalar coercions, and dotted table splitting
    expect(
      GroupByStatsCodeModeValidationSchema.parse({
        table_name: "sales",
        value_column: "price",
        group_by_column: "category",
        order_by: "VALUE",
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
      GroupByStatsCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["groupBy", "category"],
          ["maxRows", "10"],
          ["column", 1],
        ]),
      ),
    ).toEqual({
      table: "sales",
      valueColumn: "1",
      groupByColumn: "category",
      orderBy: "group",
      orderDirection: "desc",
      limit: 10,
    });

    expect(
      HistogramCodeModeValidationSchema.parse({
        table: "sales.price",
        nbins: "5",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      buckets: 5,
    });

    expect(
      HistogramCodeModeValidationSchema.parse({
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
      HistogramCodeModeValidationSchema.parse(new Set(["sales", "price", 4])),
    ).toEqual({
      table: "sales",
      column: "price",
      buckets: 4,
    });
  });

  it("should reject non-plain JS objects, dirty containers, Symbols, cycles, and own __proto__ without received symbol leaks", () => {
    const dirtyArr = Object.assign(["sales", "price"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["sales"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["table", "sales"]]), { extra: 1 });
    const sparseArr: unknown[] = [];
    sparseArr[1] = { column: "id", operator: "=", value: 1 };
    const cyclicObj: Record<string, unknown> = {
      table: "sales",
      column: "price",
      groupByColumn: "category",
    };
    cyclicObj["conditions"] = cyclicObj;
    const symObj: Record<string | symbol, unknown> = {
      table: "sales",
      column: "price",
      [Symbol("k")]: 1,
    };
    const protoObj = JSON.parse(
      '{"table":"sales","column":"price","groupByColumn":"category","__proto__":{"polluted":true}}',
    ) as unknown;

    for (const badInput of [
      null,
      undefined,
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      Object.create({ table: "sales", column: "price" }),
      new Error("boom"),
      new URL("https://example.com"),
      dirtyArr,
      dirtySet,
      dirtyMap,
      { table: "sales", column: "price", groupByColumn: "category", conditions: sparseArr },
      cyclicObj,
      symObj,
      protoObj,
      {
        table: "sales",
        column: "price",
        groupByColumn: "category",
        constructor: "polluted",
      },
      {
        table: "sales",
        column: "price",
        groupByColumn: "category",
        prototype: "polluted",
      },
      {
        table: "sales",
        groupByColumn: "category",
        conditions: new Date(),
      },
      {
        table: "sales",
        column: "price",
        where: new RegExp("x"),
      },
    ]) {
      for (const schema of [
        GroupByStatsValidationSchema,
        GroupByStatsCodeModeValidationSchema,
        HistogramValidationSchema,
        HistogramCodeModeValidationSchema,
      ]) {
        const res = schema.safeParse(badInput);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(res.error.message).not.toMatch(/received symbol/i);
        }
      }
    }

    expect(Object.getOwnPropertyDescriptor(Object.prototype, "polluted")).toBe(
      undefined,
    );
  });
});
