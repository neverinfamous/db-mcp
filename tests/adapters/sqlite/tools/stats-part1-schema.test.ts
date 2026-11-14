/**
 * Stats Part 1 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_basic` and
 * `sqlite_stats_count` (`BasicStatsSchema` / `BasicStatsValidationSchema` and
 * `StatsCountSchema` / `StatsCountValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, and snake_case
 * - `Map`, `Set`, tuple, and single-element wrapper coercion
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  BasicStatsSchema,
  BasicStatsValidationSchema,
  StatsCountSchema,
  StatsCountValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 1 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, and additionalProperties: false", () => {
    expect(BasicStatsSchema._zod.def.type).toBe("object");
    expect(StatsCountSchema._zod.def.type).toBe("object");

    const expectedBasicProps = [
      "alias",
      "col",
      "column",
      "columnName",
      "condition",
      "conditions",
      "database",
      "db",
      "field",
      "filter",
      "name",
      "schema",
      "table",
      "tableName",
      "targetColumn",
      "tbl",
      "valueColumn",
      "where",
      "whereClause",
    ];
    const expectedCountProps = [...expectedBasicProps, "distinct"].sort();

    const basicJson = z.toJSONSchema(BasicStatsSchema, { io: "input" });
    expect(basicJson.type).toBe("object");
    expect(basicJson.additionalProperties).toBe(false);
    expect(basicJson.required).toBeUndefined();
    expect(Object.keys(basicJson.properties ?? {}).sort()).toEqual(
      expectedBasicProps,
    );
    for (const [propName, propDef] of Object.entries(
      basicJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `BasicStatsSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const countJson = z.toJSONSchema(StatsCountSchema, { io: "input" });
    expect(countJson.type).toBe("object");
    expect(countJson.additionalProperties).toBe(false);
    expect(countJson.required).toBeUndefined();
    expect(Object.keys(countJson.properties ?? {}).sort()).toEqual(
      expectedCountProps,
    );
    const distinctJson = isRecord(countJson.properties)
      ? countJson.properties["distinct"]
      : undefined;
    expect(isRecord(distinctJson) && "default" in distinctJson).toBe(false);
    for (const [propName, propDef] of Object.entries(
      countJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `StatsCountSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and tuples", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        field: "price",
        db: "main",
        where: "price >= 25",
      },
      {
        name: "sales",
        valueColumn: "price",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        targetColumn: "price",
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price" },
      { column: "sales.price" },
    ]) {
      const preParsed = BasicStatsSchema.parse(raw);
      expect(BasicStatsValidationSchema.parse(preParsed)).toEqual(
        BasicStatsValidationSchema.parse(raw),
      );
    }

    expect(
      BasicStatsValidationSchema.parse({
        table_name: "sales",
        column_name: "price",
        where_clause: "id = 1",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      whereClause: "id = 1",
    });

    expect(
      BasicStatsValidationSchema.parse(
        new Map<string, unknown>([
          ["tableName", "sales"],
          ["valueColumn", "price"],
        ]),
      ),
    ).toEqual({ table: "sales", column: "price" });

    for (const raw of [
      { tableName: "sales" },
      {
        tbl: "sales",
        col: "category",
        distinct: null,
        db: "main",
        where: "id >= 1",
      },
      {
        name: "sales",
        targetColumn: "category",
        distinct: 1,
        condition: { category: "office" },
      },
    ]) {
      const preParsed = StatsCountSchema.parse(raw);
      expect(StatsCountValidationSchema.parse(preParsed)).toEqual(
        StatsCountValidationSchema.parse(raw),
      );
    }

    expect(
      StatsCountValidationSchema.parse({
        table_name: "sales",
        target_column: "category",
        distinct: "yes",
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "category",
      distinct: true,
      whereClause: "id > 0",
    });

    expect(
      StatsCountValidationSchema.parse(new Set(["sales", "category"])),
    ).toEqual({
      table: "sales",
      column: "category",
      distinct: false,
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
      expect(BasicStatsValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
      expect(StatsCountValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
    }

    expect(
      BasicStatsValidationSchema.safeParse({
        table: "sales",
        column: "price",
        conditions: new Date(),
      }).success,
    ).toBe(false);

    expect(
      StatsCountValidationSchema.safeParse({
        table: "sales",
        where: new RegExp("x"),
      }).success,
    ).toBe(false);
  });
});
