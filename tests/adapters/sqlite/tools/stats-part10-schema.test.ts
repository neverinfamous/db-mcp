/**
 * Stats Part 10 Schema, Preprocess & Full-Group Registration Audit Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_window_ntile`,
 * `sqlite_stats_windowNtile`, and `sqlite_stats_sample`, plus a final group-wide
 * registration schema audit verifying that EVERY `stats` tool across both
 * `SqliteAdapter` and `NativeSqliteAdapter` exports a strict, non-erased,
 * fully described MCP JSON Schema.
 */

import { describe, it, expect } from "vitest";
import { z } from "zod";
import {
  WindowNtileSchema,
  WindowNtileValidationSchema,
  StatsSampleSchema,
  StatsSampleValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  NtileSchema,
  NtileValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { getStatsTools } from "../../../../src/adapters/sqlite/tools/stats/index.js";
import { getWindowTools } from "../../../../src/adapters/sqlite-native/tools/window/index.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 10 (Dual Schema, Preprocess & Group-Wide Audit)", () => {
  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering on WindowNtileSchema and StatsSampleSchema", () => {
    expect(WindowNtileSchema._zod.def.type).toBe("object");
    expect(StatsSampleSchema._zod.def.type).toBe("object");
    expect(NtileSchema).toBe(WindowNtileSchema);
    expect(NtileValidationSchema).toBe(WindowNtileValidationSchema);

    const ntileJson = z.toJSONSchema(WindowNtileSchema, { io: "input" });
    expect(ntileJson.type).toBe("object");
    expect(ntileJson.additionalProperties).toBe(false);
    expect(ntileJson.required).toBeUndefined();
    expect(Object.keys(ntileJson.properties ?? {}).length).toBeGreaterThanOrEqual(
      50,
    );

    for (const noDefaultKey of [
      "buckets",
      "numBuckets",
      "n",
      "limit",
      "maxRows",
      "offset",
      "pageOffset",
    ]) {
      const prop = isRecord(ntileJson.properties)
        ? ntileJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowNtileSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      ntileJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowNtileSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const sampleJson = z.toJSONSchema(StatsSampleSchema, { io: "input" });
    expect(sampleJson.type).toBe("object");
    expect(sampleJson.additionalProperties).toBe(false);
    expect(sampleJson.required).toBeUndefined();
    expect(
      Object.keys(sampleJson.properties ?? {}).length,
    ).toBeGreaterThanOrEqual(55);

    for (const noDefaultKey of [
      "sampleSize",
      "size",
      "n",
      "limit",
      "maxRows",
      "method",
      "samplingMethod",
      "type",
      "fraction",
      "percentage",
      "seed",
    ]) {
      const prop = isRecord(sampleJson.properties)
        ? sampleJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `StatsSampleSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      sampleJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `StatsSampleSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should pass strict MCP JSON Schema export audit across ALL stats-group tools in SqliteAdapter and NativeSqliteAdapter", () => {
    const wasmAdapter = new SqliteAdapter();
    const nativeAdapter = new NativeSqliteAdapter();
    const allStatsTools = [
      ...getStatsTools(wasmAdapter),
      ...getWindowTools(nativeAdapter),
    ];
    expect(allStatsTools.length).toBe(26);

    for (const tool of allStatsTools) {
      expect(tool.group).toBe("stats");
      expect(
        tool.inputSchema,
        `${tool.name} must define inputSchema`,
      ).toBeDefined();
      if (!(tool.inputSchema instanceof z.ZodType)) {
        throw new Error(`${tool.name} inputSchema is not a ZodType`);
      }

      const jsonSchema = z.toJSONSchema(tool.inputSchema, { io: "input" });
      expect(
        jsonSchema.type,
        `${tool.name} JSON Schema must have type 'object'`,
      ).toBe("object");
      expect(
        jsonSchema.additionalProperties,
        `${tool.name} JSON Schema must enforce additionalProperties: false`,
      ).toBe(false);

      const propEntries = Object.entries(jsonSchema.properties ?? {});
      expect(
        propEntries.length,
        `${tool.name} JSON Schema must not be erased to empty properties`,
      ).toBeGreaterThan(0);

      for (const [propName, propDef] of propEntries) {
        expect(
          isRecord(propDef) &&
            typeof propDef["description"] === "string" &&
            propDef["description"].trim().length > 0,
          `${tool.name} property '${propName}' must have a non-empty description`,
        ).toBe(true);
      }
    }
  });

  it("should preserve pre-parse + validation idempotency for WindowNtile across aliases, n precedence, null fallbacks, snake_case, and swapped args", () => {
    for (const raw of [
      {
        tableName: "products",
        numBuckets: 4,
        orderColumn: "price",
        direction: "DESC",
        maxRows: 30,
      },
      {
        tbl: "products",
        n: 10,
        sortBy: "price ASC",
        partitionColumn: "category",
        includeColumns: ["id", "price"],
        top: 15,
        skip: 2,
        db: "main",
        where: "price >= 10",
      },
      {
        table: "products",
        buckets: 4,
        orderBy: "price DESC",
        n: 12,
      },
      {
        table: null,
        name: "products",
        buckets: null,
        tiles: 5,
        orderBy: null,
        valueColumn: "price",
        partitionBy: null,
        groupBy: "category",
        selectColumns: null,
        cols: ["id", "category"],
        limit: null,
        maxResults: 25,
        offset: null,
        pageOffset: 3,
        schema: null,
        alias: "main",
        whereClause: null,
      },
      { table: "products.price", quantiles: 4, dir: "DESC" },
      { table: '"dot.test"."my.col"', buckets: 2 },
    ]) {
      const preParsed = WindowNtileSchema.parse(raw);
      expect(WindowNtileValidationSchema.parse(preParsed)).toEqual(
        WindowNtileValidationSchema.parse(raw),
      );
    }

    // `n` resolves to `buckets` (even > 1000) when `buckets` is unset, and to `limit` when `buckets` is set
    expect(
      WindowNtileValidationSchema.parse({
        table: "products",
        orderBy: "id",
        n: 2000,
      }),
    ).toMatchObject({
      table: "products",
      orderBy: "id",
      buckets: 2000,
      limit: 20,
    });

    expect(
      WindowNtileValidationSchema.parse({
        table: "products",
        buckets: 4,
        orderBy: "id",
        n: 12,
      }),
    ).toMatchObject({
      table: "products",
      orderBy: "id",
      buckets: 4,
      limit: 12,
    });

    // Swapped numeric table and string buckets (Code Mode tolerance)
    expect(
      WindowNtileValidationSchema.parse({
        table: 3,
        buckets: "products",
        orderBy: "price DESC",
      }),
    ).toMatchObject({
      table: "products",
      buckets: 3,
      orderBy: "price DESC",
      limit: 20,
    });

    expect(
      WindowNtileValidationSchema.parse({
        table_name: "products",
        num_buckets: 4,
        order_by: "price",
        order_direction: "DESC",
        partition_by: "category",
        select_columns: "id, price",
        max_rows: 28,
        page_offset: 1,
        where_clause: "id >= 1",
      }),
    ).toMatchObject({
      table: "products",
      buckets: 4,
      orderBy: "price DESC",
      partitionBy: "category",
      selectColumns: ["id", "price"],
      limit: 28,
      offset: 1,
      whereClause: "id >= 1",
    });
  });

  it("should preserve pre-parse + validation idempotency for StatsSample across method/size/strata/column aliases, null fallbacks, snake_case, and Sets", () => {
    for (const raw of [
      {
        tableName: "orders",
        size: 10,
        samplingMethod: "systematic",
        randomSeed: 42,
      },
      {
        tbl: "orders",
        n: 8,
        type: "stratified",
        column: "status",
        rngSeed: 7,
        db: "main",
      },
      {
        table: "orders",
        count: 6,
        column: ["id", "status"],
      },
      {
        table: "orders",
        limit: 6,
        column: "id, status",
      },
      {
        table: null,
        name: "orders",
        sampleSize: null,
        maxRows: 15,
        method: null,
        mode: "bernoulli",
        fraction: null,
        ratio: 0.25,
        percentage: null,
        strataColumn: null,
        seed: null,
        selectColumns: null,
        returnColumns: ["id", "total_price"],
        schema: null,
        database: "main",
        whereClause: null,
      },
      { strataColumn: "orders.status", method: "stratified", pct: 20 },
    ]) {
      const preParsed = StatsSampleSchema.parse(raw);
      expect(StatsSampleValidationSchema.parse(preParsed)).toEqual(
        StatsSampleValidationSchema.parse(raw),
      );
    }

    expect(
      StatsSampleValidationSchema.parse({
        table_name: "orders",
        sample_size: 12,
        sampling_method: "stratified",
        strata_column: "status",
        random_seed: 99,
        select_columns: "id, status",
        where_clause: "id >= 1",
      }),
    ).toMatchObject({
      table: "orders",
      sampleSize: 12,
      method: "stratified",
      strataColumn: "status",
      seed: 99,
      selectColumns: ["id", "status"],
      whereClause: "id >= 1",
    });

    expect(
      StatsSampleValidationSchema.parse({
        table: new Set(["orders"]),
        strataColumn: new Set(["status"]),
        method: new Set(["stratified"]),
        sampleSize: 4,
        schema: new Set(["main"]),
      }),
    ).toMatchObject({
      schema: "main",
      table: "orders",
      strataColumn: "status",
      method: "stratified",
      sampleSize: 4,
    });

    // Default method is 'random' when omitted
    expect(StatsSampleValidationSchema.parse({ table: "orders" })).toMatchObject(
      {
        table: "orders",
        method: "random",
      },
    );
  });

  it("should reject boundary violations, unknown strict keys, hex strings, out-of-range BigInts, and non-plain JS objects", () => {
    const outOfInt64 = 1n << 64n;

    for (const invalidNtile of [
      { table: "products", buckets: 4 }, // missing orderBy
      { table: "products", orderBy: "price" }, // missing buckets
      { buckets: 4, orderBy: "price" }, // missing table
      { table: "products", buckets: 0, orderBy: "price" },
      { table: "products", buckets: -2, orderBy: "price" },
      { table: "products", buckets: 2.5, orderBy: "price" },
      { table: "products", buckets: "0x4", orderBy: "price" },
      { table: "products", buckets: Number.NaN, orderBy: "price" },
      { table: "products", buckets: outOfInt64, orderBy: "price" },
      { table: "products", buckets: 4, orderBy: "price", limit: 0 },
      { table: "products", buckets: 4, orderBy: "price", limit: 1001 },
      { table: "products", buckets: 4, orderBy: "price", n: 1001 },
      { table: "products", buckets: 4, orderBy: "price", offset: -1 },
      { table: "products", buckets: 4, orderBy: "price", selectColumns: [] },
      { table: "products", buckets: 4, orderBy: "price", extraUnknown: 1 },
    ]) {
      expect(WindowNtileValidationSchema.safeParse(invalidNtile).success).toBe(
        false,
      );
    }

    for (const invalidSample of [
      {}, // missing table
      { table: "orders", sampleSize: 0 },
      { table: "orders", size: -5 },
      { table: "orders", sampleSize: 3.5 },
      { table: "orders", sampleSize: "0x10" },
      { table: "orders", sampleSize: Number.NaN },
      { table: "orders", sampleSize: outOfInt64 },
      { table: "orders", fraction: 0 },
      { table: "orders", fraction: -0.1 },
      { table: "orders", fraction: 1.01 },
      { table: "orders", percentage: 0 },
      { table: "orders", percentage: 100.5 },
      { table: "orders", method: "bogus_method" },
      { table: "orders", seed: Number.POSITIVE_INFINITY },
      { table: "orders", selectColumns: [] },
      { table: "orders", bogusKey: true },
    ]) {
      expect(StatsSampleValidationSchema.safeParse(invalidSample).success).toBe(
        false,
      );
    }

    expect(
      WindowNtileSchema.safeParse({
        table: "products",
        buckets: 4,
        orderBy: "price",
        bogusKey: 1,
      }).success,
    ).toBe(false);

    expect(
      StatsSampleSchema.safeParse({
        table: "orders",
        sampleSize: 5,
        bogusKey: 1,
      }).success,
    ).toBe(false);

    for (const nonPlain of [
      new Date(),
      /pattern/,
      new Uint8Array([1, 2, 3]),
      new ArrayBuffer(8),
      { table: new Date(), buckets: 4, orderBy: "price" },
      { table: "products", buckets: /x/, orderBy: "price" },
      { table: "products", buckets: 4, orderBy: new Uint8Array([1]) },
      { table: new Date(), sampleSize: 5 },
      { table: "orders", method: /random/ },
      { table: "orders", strataColumn: new Uint8Array([1]) },
    ]) {
      expect(WindowNtileValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
      expect(StatsSampleValidationSchema.safeParse(nonPlain).success).toBe(
        false,
      );
    }
  });
});
