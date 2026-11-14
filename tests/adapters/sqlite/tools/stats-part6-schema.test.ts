/**
 * Stats Part 6 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_stats_outliers`
 * and `sqlite_stats_regression` (`OutlierSchema` / `OutlierValidationSchema`
 * and `RegressionSchema` / `RegressionValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Pre-parse + validation idempotency across aliases, `null` fallbacks, snake_case, and tuples
 * - `Map`, `Set`, tuple, CSV/JSON `columns`, omitted-`table` promotion, and wrapper coercion
 * - Boundary rejection (`threshold <= 0`, `maxOutliers` `< 1` or `> 500`, `limit` `< 1` or `> 1000`,
 *   `degree` `< 1` or `> 3`, hex strings, invalid `columns` arity)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  OutlierSchema,
  OutlierValidationSchema,
  RegressionSchema,
  RegressionValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 6 (Dual Schema & Preprocess Contract)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(OutlierSchema._zod.def.type).toBe("object");
    expect(RegressionSchema._zod.def.type).toBe("object");

    const outlierJson = z.toJSONSchema(OutlierSchema, { io: "input" });
    expect(outlierJson.type).toBe("object");
    expect(outlierJson.additionalProperties).toBe(false);
    expect(outlierJson.required).toBeUndefined();
    expect(Object.keys(outlierJson.properties ?? {}).length).toBe(32);

    for (const noDefaultKey of [
      "method",
      "threshold",
      "limit",
      "maxOutliers",
    ]) {
      const prop = isRecord(outlierJson.properties)
        ? outlierJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `OutlierSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    const maxOutliersProp = isRecord(outlierJson.properties)
      ? outlierJson.properties["maxOutliers"]
      : undefined;
    expect(isRecord(maxOutliersProp) ? maxOutliersProp["maximum"] : 0).toBe(
      500,
    );

    for (const [propName, propDef] of Object.entries(
      outlierJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `OutlierSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const regJson = z.toJSONSchema(RegressionSchema, { io: "input" });
    expect(regJson.type).toBe("object");
    expect(regJson.additionalProperties).toBe(false);
    expect(regJson.required).toBeUndefined();
    expect(Object.keys(regJson.properties ?? {}).length).toBe(44);

    const degreeProp = isRecord(regJson.properties)
      ? regJson.properties["degree"]
      : undefined;
    expect(
      isRecord(degreeProp) && "default" in degreeProp,
      "RegressionSchema 'degree' must not define a pre-parse default",
    ).toBe(false);

    for (const [propName, propDef] of Object.entries(
      regJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `RegressionSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve pre-parse + validation idempotency across aliases, null fallbacks, snake_case, and tuples", () => {
    for (const raw of [
      { tableName: "sales", columnName: "price" },
      {
        tbl: "sales",
        col: "price",
        method: "z-score",
        zThreshold: 2.5,
        max: 15,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        field: "price",
        iqrMultiplier: "1.8",
        maxResults: 200,
        database: "main",
        condition: { category: "office" },
      },
      {
        table: null,
        tableName: "sales",
        column: null,
        valueColumn: "price",
        threshold: null,
        multiplier: 2,
        maxOutliers: null,
        n: 25,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "sales.price", top: 10 },
      { column: "sales.price", count: 8 },
    ]) {
      const preParsed = OutlierSchema.parse(raw);
      expect(OutlierValidationSchema.parse(preParsed)).toEqual(
        OutlierValidationSchema.parse(raw),
      );
    }

    expect(
      OutlierValidationSchema.parse({
        table_name: "sales",
        target_column: "price",
        z_threshold: 2.2,
        max_outliers: 120,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      method: "iqr",
      threshold: 2.2,
      limit: 100,
      maxOutliers: 120,
      whereClause: "id > 0",
    });

    expect(
      OutlierValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["column", new Set(["price"])],
          ["iqr_multiplier", 1.5],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      method: "iqr",
      threshold: 1.5,
      limit: 100,
      maxOutliers: 50,
    });

    for (const raw of [
      { tableName: "sales", x: "quantity", y: "price" },
      {
        tbl: "sales",
        independent: "quantity",
        dependent: "price",
        order: 2,
        db: "main",
        where: "price >= 10",
      },
      {
        name: "sales",
        col1: "quantity",
        col2: "price",
        polyDegree: "3",
        database: "main",
        filter: [{ column: "id", operator: "=", value: 1 }],
      },
      {
        table: "sales",
        columns: ["quantity", "price"],
        type: "quadratic",
      },
      {
        table: null,
        tableName: "sales",
        xColumn: null,
        column1: "quantity",
        yColumn: null,
        column2: "price",
        degree: null,
        polynomialDegree: 3,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { xColumn: "sales.quantity", yColumn: "price" },
      { table: "sales.quantity", yColumn: "price" },
    ]) {
      const preParsed = RegressionSchema.parse(raw);
      expect(RegressionValidationSchema.parse(preParsed)).toEqual(
        RegressionValidationSchema.parse(raw),
      );
    }

    expect(
      RegressionValidationSchema.parse({
        table_name: "sales",
        independent_column: "quantity",
        dependent_column: "price",
        poly_degree: 2,
        where_clause: "price > 0",
      }),
    ).toEqual({
      table: "sales",
      xColumn: "quantity",
      yColumn: "price",
      degree: 2,
      whereClause: "price > 0",
    });

    expect(
      RegressionValidationSchema.parse({
        columns: ["sales", "quantity", "price"],
        polynomial_degree: "cubic",
      }),
    ).toEqual({
      table: "sales",
      xColumn: "quantity",
      yColumn: "price",
      degree: 3,
    });
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects", () => {
    for (const badOutlier of [
      {},
      { table: "sales" },
      { column: "price" },
      { table: "sales", column: "price", method: "bogus" },
      { table: "sales", column: "price", threshold: 0 },
      { table: "sales", column: "price", threshold: -1.5 },
      { table: "sales", column: "price", threshold: "0x02" },
      { table: "sales", column: "price", maxOutliers: 0 },
      { table: "sales", column: "price", maxOutliers: 501 },
      { table: "sales", column: "price", maxOutliers: 2.5 },
      { table: "sales", column: "price", limit: 0 },
      { table: "sales", column: "price", limit: 1001 },
      { table: "sales", column: "price", unexpectedKey: true },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      { table: "sales", column: "price", conditions: new Date() },
      { table: "sales", column: "price", threshold: new Date() },
    ]) {
      expect(
        OutlierValidationSchema.safeParse(badOutlier).success,
        `Expected OutlierValidationSchema to reject ${String(badOutlier)}`,
      ).toBe(false);
    }

    expect(
      OutlierSchema.safeParse({
        table: "sales",
        column: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);

    for (const badReg of [
      {},
      { table: "sales" },
      { table: "sales", xColumn: "quantity" },
      { table: "sales", yColumn: "price" },
      { table: "sales", columns: [] },
      { table: "sales", columns: ["only_one"] },
      { table: "sales", columns: ["a", "b", "c", "d"] },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 0 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 4 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: 1.5 },
      { table: "sales", xColumn: "quantity", yColumn: "price", degree: "0x02" },
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        unexpectedKey: true,
      },
      new Date(),
      /regex/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      [new Date()],
      {
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        conditions: new Date(),
      },
      { table: "sales", columns: new Date() },
    ]) {
      expect(
        RegressionValidationSchema.safeParse(badReg).success,
        `Expected RegressionValidationSchema to reject ${String(badReg)}`,
      ).toBe(false);
    }

    expect(
      RegressionSchema.safeParse({
        table: "sales",
        xColumn: "quantity",
        yColumn: "price",
        unexpectedKey: 1,
      }).success,
    ).toBe(false);
  });
});
