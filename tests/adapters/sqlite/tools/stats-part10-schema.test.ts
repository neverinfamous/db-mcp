/**
 * Stats Part 10 Schema, Preprocess & Full-Group Registration Audit Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_window_ntile`,
 * `sqlite_stats_windowNtile`, and `sqlite_stats_sample`, plus a final group-wide
 * registration schema audit verifying that EVERY `stats` tool across both
 * `SqliteAdapter` and `NativeSqliteAdapter` exports a strict, non-erased,
 * fully described MCP JSON Schema.
 */

import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  WindowNtileSchema,
  WindowNtileValidationSchema,
  WindowNtileCodeModeValidationSchema,
  StatsSampleSchema,
  StatsSampleValidationSchema,
  StatsSampleCodeModeValidationSchema,
  preprocessWindowNtileDirectBase,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  NtileSchema,
  NtileValidationSchema,
  NtileCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { getStatsTools } from "../../../../src/adapters/sqlite/tools/stats/index.js";
import { getWindowTools } from "../../../../src/adapters/sqlite-native/tools/window/index.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 10 (Dual Schema, Preprocess & Group-Wide Audit)", () => {
  afterEach(() => {
    clearToolScopes();
  });

  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering on WindowNtileSchema and StatsSampleSchema", () => {
    expect(WindowNtileSchema._zod.def.type).toBe("object");
    expect(StatsSampleSchema._zod.def.type).toBe("object");
    expect(NtileSchema).toBe(WindowNtileSchema);
    expect(NtileValidationSchema).toBe(WindowNtileValidationSchema);
    expect(NtileCodeModeValidationSchema).toBe(
      WindowNtileCodeModeValidationSchema,
    );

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

  it("should preserve pre-parse + validation idempotency for WindowNtile in Direct MCP vs Code Mode", () => {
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
    ]) {
      const preParsed = WindowNtileSchema.parse(raw);
      expect(WindowNtileValidationSchema.parse(preParsed)).toEqual(
        WindowNtileValidationSchema.parse(raw),
      );
      expect(WindowNtileCodeModeValidationSchema.parse(preParsed)).toEqual(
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

    // Direct MCP rejects Code Mode coercions, snake_case, dotted table.col splits, quoted direction, Sets, and swapped args
    for (const codeModeOnly of [
      { table: "products.price", quantiles: 4, dir: "DESC" },
      { table: '"dot.test"."my.col"', buckets: 2 },
      { table: 3, buckets: "products", orderBy: "price DESC" },
      { table: "products", buckets: "4", orderBy: "price" },
      { table: "products", buckets: 4, orderBy: "price", limit: "10" },
      { table: "products", buckets: 4, orderBy: "price", dir: "'asc'" },
      { table: "products", buckets: 4, orderBy: "price", selectColumns: "id, price" },
      { table: "products", buckets: 4, orderBy: "price", selectColumns: new Set(["id"]) },
      { table_name: "products", num_buckets: 4, order_by: "price" },
    ]) {
      expect(WindowNtileValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
    }

    // Code Mode validation schema handles dotted splits, swaps, snake_case, quoted direction, CSV selectColumns, and string numbers
    expect(
      WindowNtileCodeModeValidationSchema.parse({
        table: "products.price",
        quantiles: 4,
        dir: "'desc'",
      }),
    ).toMatchObject({
      table: "products",
      orderBy: "price DESC",
      buckets: 4,
    });

    expect(
      WindowNtileCodeModeValidationSchema.parse({
        table: '"dot.test"."my.col"',
        buckets: 2,
      }),
    ).toMatchObject({
      table: '"dot.test"',
      orderBy: '"my.col"',
      buckets: 2,
    });

    expect(
      WindowNtileCodeModeValidationSchema.parse({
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
      WindowNtileCodeModeValidationSchema.parse({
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

  it("should preserve pre-parse + validation idempotency for StatsSample in Direct MCP vs Code Mode", () => {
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
    ]) {
      const preParsed = StatsSampleSchema.parse(raw);
      expect(StatsSampleValidationSchema.parse(preParsed)).toEqual(
        StatsSampleValidationSchema.parse(raw),
      );
      expect(StatsSampleCodeModeValidationSchema.parse(preParsed)).toEqual(
        StatsSampleValidationSchema.parse(raw),
      );
    }

    expect(
      StatsSampleCodeModeValidationSchema.parse({
        strataColumn: "orders.status",
        method: "stratified",
        pct: 20,
      }),
    ).toMatchObject({
      table: "orders",
      strataColumn: "status",
      method: "stratified",
      percentage: 20,
    });

    expect(
      StatsSampleValidationSchema.parse({
        table: "orders",
        method: "random",
        column: "status",
      }),
    ).toMatchObject({
      table: "orders",
      method: "random",
      selectColumns: ["status"],
    });

    // Direct MCP does not CSV-split `column` when mapping to `selectColumns`
    expect(
      StatsSampleValidationSchema.parse({
        table: "orders",
        limit: 6,
        column: "id, status",
      }),
    ).toMatchObject({
      table: "orders",
      sampleSize: 6,
      selectColumns: ["id, status"],
    });

    // Direct MCP rejects Code Mode coercions, snake_case, CSV strings, quoted enum strings, and Sets
    for (const codeModeOnly of [
      { table: "orders", selectColumns: "id, status" },
      { table: "orders", sampleSize: "5" },
      { table: "orders", method: "'systematic'" },
      { table: "orders", method: "random_sampling" },
      { table: "orders", selectColumns: new Set(["id"]) },
      { table_name: "orders", sample_size: 5 },
    ]) {
      expect(StatsSampleValidationSchema.safeParse(codeModeOnly).success).toBe(
        false,
      );
    }

    expect(
      StatsSampleCodeModeValidationSchema.parse({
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
      StatsSampleCodeModeValidationSchema.parse({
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
      { table: "products", buckets: 4, orderBy: "price", direction: "INVALID" },
      { table: "products", buckets: 4, orderBy: "price", dir: "'asc'" },
      { table: "products", buckets: 4, orderBy: "price", extraUnknown: 1 },
    ]) {
      const directRes = WindowNtileValidationSchema.safeParse(invalidNtile);
      expect(directRes.success).toBe(false);
    }
    for (const invalidCodeModeNtile of [
      { table: "products", buckets: 4, orderBy: "price", direction: "INVALID" },
      { table: "products", buckets: 4, orderBy: "price", direction: 123 },
    ]) {
      const cmRes = WindowNtileCodeModeValidationSchema.safeParse(
        invalidCodeModeNtile,
      );
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toContain("received symbol");
      }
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
      WindowNtileSchema.safeParse({
        table: "products",
        buckets: 4,
        orderBy: "price",
        conditions: new Set([{ column: "price", operator: ">", value: 10 }]),
      }).success,
    ).toBe(false);

    expect(
      StatsSampleSchema.safeParse({
        table: "orders",
        sampleSize: 5,
        bogusKey: 1,
      }).success,
    ).toBe(false);

    expect(
      StatsSampleSchema.safeParse({
        table: "orders",
        sampleSize: 5,
        conditions: new Set([{ column: "id", operator: ">", value: 1 }]),
      }).success,
    ).toBe(false);

    const circularObj: Record<string, unknown> = {
      table: "products",
      buckets: 4,
      orderBy: "price",
    };
    circularObj["self"] = circularObj;

    // Symbol-leak and blank canonical override regressions across Direct MCP and Code Mode schemas
    for (const [schemaName, schema, badInput] of [
      [
        "WindowNtileValidationSchema (non-plain Date)",
        WindowNtileValidationSchema,
        new Date(),
      ],
      [
        "WindowNtileCodeModeValidationSchema (non-plain Date)",
        WindowNtileCodeModeValidationSchema,
        new Date(),
      ],
      [
        "StatsSampleValidationSchema (non-plain RegExp)",
        StatsSampleValidationSchema,
        /pattern/,
      ],
      [
        "StatsSampleCodeModeValidationSchema (non-plain Uint8Array)",
        StatsSampleCodeModeValidationSchema,
        new Uint8Array([1, 2, 3]),
      ],
      [
        "WindowNtileValidationSchema (dirty Symbol)",
        WindowNtileValidationSchema,
        { table: "products", buckets: 4, orderBy: Symbol("bad") },
      ],
      [
        "WindowNtileCodeModeValidationSchema (dirty Symbol)",
        WindowNtileCodeModeValidationSchema,
        { table: "products", buckets: 4, orderBy: Symbol("bad") },
      ],
      [
        "StatsSampleValidationSchema (dirty Symbol)",
        StatsSampleValidationSchema,
        { table: "orders", method: Symbol("bad") },
      ],
      [
        "StatsSampleCodeModeValidationSchema (dirty Symbol)",
        StatsSampleCodeModeValidationSchema,
        { table: "orders", method: Symbol("bad") },
      ],
      [
        "WindowNtileValidationSchema (circular object)",
        WindowNtileValidationSchema,
        circularObj,
      ],
      [
        "StatsSampleCodeModeValidationSchema (circular object)",
        StatsSampleCodeModeValidationSchema,
        circularObj,
      ],
      [
        "WindowNtileValidationSchema (blank canonical table override)",
        WindowNtileValidationSchema,
        { table: "", tableName: "products", buckets: 4, orderBy: "price" },
      ],
      [
        "WindowNtileValidationSchema (blank canonical orderBy override)",
        WindowNtileValidationSchema,
        { table: "products", buckets: 4, orderBy: "   ", column: "price" },
      ],
      [
        "WindowNtileValidationSchema (blank canonical partitionBy override)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          partitionBy: "",
          groupBy: "category",
        },
      ],
      [
        "WindowNtileValidationSchema (blank canonical direction override)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          direction: "",
          dir: "DESC",
        },
      ],
      [
        "WindowNtileValidationSchema (blank canonical orderBy with dotted column alias)",
        WindowNtileValidationSchema,
        { buckets: 4, orderBy: "", column: "products.price" },
      ],
      [
        "StatsSampleValidationSchema (blank canonical table override)",
        StatsSampleValidationSchema,
        { table: "   ", tableName: "orders", sampleSize: 5 },
      ],
      [
        "StatsSampleValidationSchema (blank canonical method override)",
        StatsSampleValidationSchema,
        { table: "orders", method: "", type: "systematic" },
      ],
      [
        "StatsSampleValidationSchema (blank canonical strataColumn override)",
        StatsSampleValidationSchema,
        {
          table: "orders",
          method: "stratified",
          strataColumn: "   ",
          strata: "status",
        },
      ],
      [
        "StatsSampleValidationSchema (blank ambiguous column override)",
        StatsSampleValidationSchema,
        { table: "orders", column: "   ", col: "status" },
      ],
    ] as const) {
      const parsed = schema.safeParse(badInput);
      expect(parsed.success, `Expected ${schemaName} to reject`).toBe(false);
      if (!parsed.success) {
        const msg = parsed.error.issues.map((i) => i.message).join("; ");
        expect(msg, `${schemaName} must not leak symbol`).not.toContain(
          "received symbol",
        );
      }
    }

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
      for (const s of [
        WindowNtileValidationSchema,
        StatsSampleValidationSchema,
        WindowNtileCodeModeValidationSchema,
        StatsSampleCodeModeValidationSchema,
      ]) {
        const res = s.safeParse(nonPlain);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toContain("received symbol");
        }
      }
    }
  });

  it("should reject quoted-empty identifiers, blank aliases, invalid direction aliases, and dirty prototypes without symbol leaks", () => {
    expect(
      WindowNtileValidationSchema.parse({
        table: "products",
        buckets: 4,
        orderBy: "price",
        direction: "   ",
      }).orderBy,
    ).toBe("price");

    expect(
      WindowNtileValidationSchema.parse({
        table: "products",
        buckets: 4,
        orderBy: "price",
        orderDirection: "   ",
        sortOrder: "  ",
      }).orderBy,
    ).toBe("price");

    expect(
      WindowNtileValidationSchema.parse({
        table: "products",
        buckets: 4,
        orderBy: "price",
        direction: "DESC",
        orderDirection: "   ",
      }).orderBy,
    ).toBe("price DESC");

    expect(
      preprocessWindowNtileDirectBase({
        orderBy: "   ",
        column: "products.price",
        buckets: 4,
        direction: "DESC",
      }),
    ).toEqual({
      orderBy: "   ",
      column: "products.price",
      buckets: 4,
      direction: "DESC",
    });

    for (const [label, schema, badInput] of [
      [
        "WindowNtileValidationSchema (quoted-empty table)",
        WindowNtileValidationSchema,
        { table: '""', buckets: 4, orderBy: "price" },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty orderBy)",
        WindowNtileValidationSchema,
        { table: "products", buckets: 4, orderBy: "``" },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty partitionBy)",
        WindowNtileValidationSchema,
        { table: "products", buckets: 4, orderBy: "price", partitionBy: "[]" },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty selectColumns)",
        WindowNtileValidationSchema,
        { table: "products", buckets: 4, orderBy: "price", selectColumns: ['""'] },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty cols alias alongside selectColumns)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          selectColumns: ["id"],
          cols: ['""'],
        },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty tableName alias alongside table)",
        WindowNtileValidationSchema,
        {
          table: "products",
          tableName: '""',
          buckets: 4,
          orderBy: "price",
        },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty sortBy alias alongside orderBy)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          sortBy: "``",
        },
      ],
      [
        "WindowNtileValidationSchema (invalid dir alias alongside canonical direction)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          direction: "ASC",
          dir: "SIDEWAYS",
        },
      ],
      [
        "WindowNtileValidationSchema (quoted-empty orderDirection alongside direction)",
        WindowNtileValidationSchema,
        {
          table: "products",
          buckets: 4,
          orderBy: "price",
          direction: "DESC",
          orderDirection: '""',
        },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty table)",
        StatsSampleValidationSchema,
        { table: '""', sampleSize: 5 },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty strataColumn)",
        StatsSampleValidationSchema,
        { table: "orders", method: "stratified", strataColumn: '""' },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty selectColumns)",
        StatsSampleValidationSchema,
        { table: "orders", selectColumns: ["id", "``"] },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty cols alias alongside selectColumns)",
        StatsSampleValidationSchema,
        { table: "orders", selectColumns: ["id"], cols: ['""'] },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty column string alongside selectColumns)",
        StatsSampleValidationSchema,
        { table: "orders", selectColumns: ["id"], column: '""' },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty column array alongside selectColumns)",
        StatsSampleValidationSchema,
        { table: "orders", selectColumns: ["id"], column: ['""'] },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty column string alongside stratified strataColumn)",
        StatsSampleValidationSchema,
        {
          table: "orders",
          method: "stratified",
          strataColumn: "status",
          column: '""',
        },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty strata alias alongside strataColumn)",
        StatsSampleValidationSchema,
        {
          table: "orders",
          method: "stratified",
          strataColumn: "status",
          strata: "[]",
        },
      ],
      [
        "StatsSampleValidationSchema (quoted-empty tableName alias alongside table)",
        StatsSampleValidationSchema,
        { table: "orders", tableName: '""', sampleSize: 3 },
      ],
    ] as const) {
      const res = schema.safeParse(badInput);
      expect(res.success, `Expected ${label} to reject`).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg, `${label} must not leak symbol`).not.toContain(
          "received symbol",
        );
      }
    }

    class CustomBox {
      table = "orders";
    }
    const symKeyObj: Record<string | symbol, unknown> = {
      table: "orders",
      buckets: 4,
      orderBy: "id",
      [Symbol("dirty")]: 1,
    };
    const ownProtoObj = Object.create(Object.prototype) as Record<
      string,
      unknown
    >;
    ownProtoObj["table"] = "orders";
    ownProtoObj["buckets"] = 4;
    ownProtoObj["orderBy"] = "id";
    Object.defineProperty(ownProtoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
      configurable: true,
    });
    const sparseCols: unknown[] = [];
    sparseCols[1] = "id";

    for (const dirty of [
      null,
      undefined,
      123,
      "orders",
      new Error("boom"),
      new URL("https://example.com"),
      new CustomBox(),
      Object.create({ table: "orders", buckets: 4, orderBy: "id" }),
      symKeyObj,
      ownProtoObj,
      { table: "orders", buckets: 4, orderBy: "id", constructor: "polluted" },
      { table: "orders", buckets: 4, orderBy: "id", prototype: "polluted" },
      { table: "orders", buckets: 4, orderBy: "id", selectColumns: sparseCols },
    ]) {
      for (const [label, schema] of [
        ["WindowNtileValidationSchema", WindowNtileValidationSchema],
        [
          "WindowNtileCodeModeValidationSchema",
          WindowNtileCodeModeValidationSchema,
        ],
        ["StatsSampleValidationSchema", StatsSampleValidationSchema],
        [
          "StatsSampleCodeModeValidationSchema",
          StatsSampleCodeModeValidationSchema,
        ],
      ] as const) {
        const res = schema.safeParse(dirty);
        expect(res.success, `${label} should reject dirty input`).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
            `${label} must not leak symbol`,
          ).not.toContain("received symbol");
        }
      }
    }
  });
});
