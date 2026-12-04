/**
 * Stats Part 8 Schema & Preprocess Contract Tests
 *
 * Synchronous Zod schema and preprocessing tests for `sqlite_window_rank`,
 * `sqlite_stats_windowRank`, `sqlite_window_lag_lead`, and `sqlite_stats_windowLagLead`
 * (`WindowRankSchema` / `RankSchema` / `WindowRankValidationSchema` / `WindowRankCodeModeValidationSchema`
 * and `WindowLagLeadSchema` / `LagLeadSchema` / `WindowLagLeadValidationSchema` / `WindowLagLeadCodeModeValidationSchema`):
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, field descriptions,
 *   no required lock-in, and no field-level `default` clobbering)
 * - Direct MCP idempotency vs Code Mode gating (synonyms, string numbers, BigInts, CSV lists,
 *   `snake_case`, containers, and `table.column` splitting)
 * - `direction` vs `orderDirection` disambiguation in `lag_lead` and `defaultValue` coercion
 * - Boundary rejection (`limit < 1` or `> 1000`, `offset < 0`, `pageOffset < 0`, `selectColumns: []`,
 *   hex strings, invalid `rankType`/`direction`, out-of-int64 `bigint`, `NaN`, unknown keys)
 * - Non-plain JS object (`Date`, `RegExp`, `Uint8Array`, `ArrayBuffer`) rejection without `received symbol` leaks
 */

import { describe, it, expect, afterEach } from "vitest";
import { z } from "zod";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  WindowRankSchema,
  WindowRankValidationSchema,
  WindowRankCodeModeValidationSchema,
  WindowLagLeadSchema,
  WindowLagLeadValidationSchema,
  WindowLagLeadCodeModeValidationSchema,
  preprocessWindowRankDirectBase,
  preprocessWindowLagLeadDirectBase,
} from "../../../../src/adapters/sqlite/schemas/stats/advanced.js";
import {
  RankSchema,
  RankValidationSchema,
  RankCodeModeValidationSchema,
  LagLeadSchema,
  LagLeadValidationSchema,
  LagLeadCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/window/schemas.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

describe("Stats Tools Part 8 (Dual Schema & Preprocess Contract)", () => {
  afterEach(() => {
    clearToolScopes();
  });

  it("should expose full MCP JSON Schema properties, descriptions, additionalProperties: false, and no default clobbering", () => {
    expect(WindowRankSchema._zod.def.type).toBe("object");
    expect(WindowLagLeadSchema._zod.def.type).toBe("object");
    expect(RankSchema).toBe(WindowRankSchema);
    expect(RankValidationSchema).toBe(WindowRankValidationSchema);
    expect(RankCodeModeValidationSchema).toBe(
      WindowRankCodeModeValidationSchema,
    );
    expect(LagLeadSchema).toBe(WindowLagLeadSchema);
    expect(LagLeadValidationSchema).toBe(WindowLagLeadValidationSchema);
    expect(LagLeadCodeModeValidationSchema).toBe(
      WindowLagLeadCodeModeValidationSchema,
    );

    const rankJson = z.toJSONSchema(WindowRankSchema, { io: "input" });
    expect(rankJson.type).toBe("object");
    expect(rankJson.additionalProperties).toBe(false);
    expect(rankJson.required).toBeUndefined();
    expect(Object.keys(rankJson.properties ?? {}).length).toBe(63);

    for (const noDefaultKey of [
      "rankType",
      "type",
      "method",
      "limit",
      "maxRows",
      "offset",
    ]) {
      const prop = isRecord(rankJson.properties)
        ? rankJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowRankSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      rankJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowRankSchema property '${propName}' must have a description`,
      ).toBe(true);
    }

    const lagJson = z.toJSONSchema(WindowLagLeadSchema, { io: "input" });
    expect(lagJson.type).toBe("object");
    expect(lagJson.additionalProperties).toBe(false);
    expect(lagJson.required).toBeUndefined();
    expect(Object.keys(lagJson.properties ?? {}).length).toBe(67);

    for (const noDefaultKey of [
      "direction",
      "operation",
      "func",
      "offset",
      "lagOffset",
      "defaultValue",
      "limit",
      "maxRows",
      "pageOffset",
    ]) {
      const prop = isRecord(lagJson.properties)
        ? lagJson.properties[noDefaultKey]
        : undefined;
      expect(
        isRecord(prop) && "default" in prop,
        `WindowLagLeadSchema '${noDefaultKey}' must not define a pre-parse default`,
      ).toBe(false);
    }

    for (const [propName, propDef] of Object.entries(
      lagJson.properties ?? {},
    )) {
      expect(
        isRecord(propDef) &&
          typeof propDef["description"] === "string" &&
          propDef["description"].trim().length > 0,
        `WindowLagLeadSchema property '${propName}' must have a description`,
      ).toBe(true);
    }
  });

  it("should preserve Direct MCP idempotency for WindowRank while gating Code Mode coercions and containers", () => {
    for (const directRank of [
      { tableName: "sales", rankColumn: "price DESC", type: "dense_rank", n: 5 },
      {
        tbl: "sales",
        orderColumn: "price",
        direction: "DESC",
        method: "percent_rank",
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
        valueColumn: "price ASC",
        rankType: null,
        func: "cume_dist",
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
      { orderBy: "sales.price DESC", rank: "cume_dist", max: 6 },
    ]) {
      const preParsed = WindowRankSchema.parse(directRank);
      expect(WindowRankValidationSchema.parse(preParsed)).toEqual(
        WindowRankValidationSchema.parse(directRank),
      );
    }

    // Direct MCP rejects Code Mode synonyms, quoted strings, string ints, BigInts, CSV lists, snake_case, containers, and dotted table splitting
    for (const codeModeOnlyRank of [
      { table: "sales.price", direction: "DESC", mode: "dense", count: 8 },
      { table: "sales", orderBy: "price", rankType: "pct" },
      { table: "sales", orderBy: "price", method: "pct_rank" },
      { table: "sales", orderBy: "price", type: "dense-rank" },
      { table: "sales", orderBy: "price", func: "cumulative_dist" },
      { table: "sales", orderBy: "price", rank: "cume" },
      { table: "sales", orderBy: "price", rankType: "'rank'" },
      { table: "sales", orderBy: "price", dir: "'asc'" },
      { table: "sales", orderBy: ["price DESC", "id ASC"] },
      { table: "sales", orderBy: "price", partitionBy: ["category", "region"] },
      { table: "sales", orderBy: "price", includeColumns: "id, price" },
      { table: "sales", orderBy: "price", limit: "25" },
      { table: "sales", orderBy: "price", offset: 2n },
      { table_name: "sales", order_by: "price" },
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["order_by", new Set(["price DESC"])],
      ]),
    ]) {
      expect(
        WindowRankValidationSchema.safeParse(codeModeOnlyRank).success,
      ).toBe(false);
    }

    // Code Mode retains full synonym/container/snake_case/dotted-table parity
    for (const codeModeRaw of [
      { table: "sales.price", direction: "DESC", mode: "dense", count: 8 },
      { orderBy: "sales.price DESC", rank: "cume", max: 6 },
      {
        tbl: "sales",
        orderColumn: "price",
        direction: "DESC",
        method: "pct_rank",
        partitionColumn: "category",
        includeColumns: ["id", "price"],
        maxRows: 35,
        skip: 2,
        db: "main",
        where: "price >= 10",
      },
    ]) {
      expect(
        WindowRankCodeModeValidationSchema.safeParse(codeModeRaw).success,
      ).toBe(true);
    }

    expect(
      WindowRankCodeModeValidationSchema.parse({
        table_name: "sales",
        rank_column: "price",
        order_direction: "DESC NULLS LAST",
        rank_function: "dense_rank",
        partition_by: ["category", "region"],
        include_columns: "id, price",
        max_rows: 40,
        page_offset: 5,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      orderBy: "price DESC NULLS LAST",
      rankType: "dense_rank",
      partitionBy: "category, region",
      selectColumns: ["id", "price"],
      limit: 40,
      offset: 5,
      whereClause: "id > 0",
    });

    expect(
      WindowRankCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["order_by", new Set(["price DESC"])],
          ["rank_type", "percent"],
          ["max_results", 25],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      orderBy: "price DESC",
      rankType: "percent_rank",
      limit: 25,
    });
  });

  it("should preserve Direct MCP idempotency for WindowLagLead while gating Code Mode coercions and containers", () => {
    for (const directLag of [
      {
        tableName: "sales",
        valueColumn: "price",
        sortBy: "id ASC",
        operation: "lead",
        leadOffset: 2,
        fallback: "N/A ('end')",
        maxRows: 30,
        skip: 3,
      },
      {
        tbl: "sales",
        col: "price",
        orderColumn: "price",
        direction: "DESC",
        func: "lead",
        step: 0,
        default: 0,
        partitionColumn: "category",
        includeColumns: ["id", "price"],
        db: "main",
        where: "price >= 10",
      },
      {
        table: null,
        name: "sales",
        column: null,
        targetColumn: "price",
        orderBy: null,
        order: "id",
        orderDirection: "ASC NULLS FIRST",
        direction: null,
        type: "lag",
        offset: null,
        shift: 3,
        defaultValue: null,
        partitionBy: null,
        groupBy: "category",
        selectColumns: null,
        returnColumns: ["id", "price"],
        limit: null,
        count: 15,
        pageOffset: null,
        skip: 1,
        schema: null,
        database: "main",
        whereClause: null,
      },
      { column: "sales.price", orderBy: "id ASC", defaultValue: "" },
    ]) {
      const preParsed = WindowLagLeadSchema.parse(directLag);
      expect(WindowLagLeadValidationSchema.parse(preParsed)).toEqual(
        WindowLagLeadValidationSchema.parse(directLag),
      );
    }

    // Direct MCP rejects Code Mode containers, string ints, BigInts, CSV lists, quoted strings, snake_case, and dotted table splitting
    for (const codeModeOnlyLag of [
      { table: "sales.price", orderBy: "id", dir: "DESC", defaultValue: false },
      { table: "sales", column: "price", orderBy: "id", direction: "LEAD" },
      { table: "sales", column: "price", orderBy: "id", direction: "'lag'" },
      { table: "sales", column: "price", orderBy: "id", limit: "15" },
      { table: "sales", column: "price", orderBy: "id", offset: "2" },
      { table: "sales", column: "price", orderBy: "id", defaultValue: 42n },
      { table: "sales", column: "price", orderBy: "id", selectColumns: "id, price" },
      { table: "sales", column: "price", orderBy: ["id ASC"], partitionBy: ["category"] },
      { table_name: "sales", target_column: "price", order_column: "id" },
      new Map<string, unknown>([
        ["table", ["main", "sales"]],
        ["column", new Set(["price"])],
        ["order_by", "id ASC"],
      ]),
    ]) {
      expect(
        WindowLagLeadValidationSchema.safeParse(codeModeOnlyLag).success,
      ).toBe(false);
    }

    expect(
      WindowLagLeadCodeModeValidationSchema.parse({
        table_name: "sales",
        target_column: "price",
        order_column: "id",
        order_direction: "DESC",
        lead_offset: 2,
        default_value: 9007199254740993n,
        partition_by: ["category"],
        select_columns: "id, price",
        max_rows: 28,
        page_offset: 4,
        where_clause: "id > 0",
      }),
    ).toEqual({
      table: "sales",
      column: "price",
      orderBy: "id DESC",
      direction: "lag",
      offset: 2,
      defaultValue: "9007199254740993",
      partitionBy: "category",
      selectColumns: ["id", "price"],
      limit: 28,
      pageOffset: 4,
      whereClause: "id > 0",
    });

    expect(
      WindowLagLeadCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table", ["main", "sales"]],
          ["column", new Set(["price"])],
          ["order_by", "id ASC"],
          ["operation", "LEAD"],
          ["default_value", -0],
        ]),
      ),
    ).toEqual({
      schema: "main",
      table: "sales",
      column: "price",
      orderBy: "id ASC",
      direction: "lead",
      offset: 1,
      defaultValue: 0,
      limit: 20,
    });
  });

  it("should reject boundary violations, unknown keys, and non-plain JS objects without symbol leaks", () => {
    for (const badRank of [
      {},
      { table: "sales" },
      { orderBy: "price" },
      { table: "sales", orderBy: "price", rankType: "ntile" },
      { table: "sales", orderBy: "price", limit: 0 },
      { table: "sales", orderBy: "price", limit: 1001 },
      { table: "sales", orderBy: "price", offset: -1 },
      { table: "sales", orderBy: "price", limit: "0x10" },
      { table: "sales", orderBy: "price", selectColumns: [] },
      { table: "sales", orderBy: "price", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
      { table: new Date(), orderBy: "price" },
      { table: "sales", orderBy: "price", rankType: new Date() },
      { table: "sales", orderBy: "price", direction: "INVALID_DIR" },
      {
        table: "sales",
        orderBy: "price",
        orderDirection: "ASC; DROP TABLE sales",
      },
      { table: "sales", orderBy: "price", sortOrder: "ASC NULLS" },
      { table: "sales", orderBy: "price", dir: '""' },
    ]) {
      expect(WindowRankValidationSchema.safeParse(badRank).success).toBe(false);
      expect(
        WindowRankCodeModeValidationSchema.safeParse(badRank).success,
      ).toBe(false);
    }
    expect(
      WindowRankSchema.safeParse({
        table: "sales",
        orderBy: "price",
        extraField: true,
      }).success,
    ).toBe(false);
    expect(
      WindowRankSchema.safeParse({
        table: "sales",
        orderBy: "price",
        rankType: "invalid_rank",
      }).success,
    ).toBe(false);
    expect(
      WindowRankSchema.safeParse({
        table: "sales",
        orderBy: "price",
        conditions: new Set([{ column: "price", operator: ">", value: 10 }]),
      }).success,
    ).toBe(false);

    for (const badLag of [
      {},
      { table: "sales", column: "price" },
      { table: "sales", orderBy: "id" },
      { table: "sales", column: "price", orderBy: "id", direction: "sideways" },
      { table: "sales", column: "price", orderBy: "id", offset: -1 },
      { table: "sales", column: "price", orderBy: "id", pageOffset: -1 },
      { table: "sales", column: "price", orderBy: "id", limit: 0 },
      { table: "sales", column: "price", orderBy: "id", limit: 1001 },
      { table: "sales", column: "price", orderBy: "id", offset: "0x2" },
      { table: "sales", column: "price", orderBy: "id", selectColumns: [] },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        defaultValue: Number.NaN,
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        defaultValue: 9223372036854775808n,
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        defaultValue: new Date(),
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        orderDirection: "INVALID_DIR",
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        sortOrder: "ASC; DROP TABLE sales",
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        orderDirection: "ASC NULLS",
      },
      {
        table: "sales",
        column: "price",
        orderBy: "id",
        sortOrder: '""',
      },
      { table: "sales", column: "price", orderBy: "id", unknownKey: 1 },
      new Date(),
      /regex/,
      new Uint8Array([1, 2]),
      new ArrayBuffer(4),
    ]) {
      expect(WindowLagLeadValidationSchema.safeParse(badLag).success).toBe(
        false,
      );
      expect(
        WindowLagLeadCodeModeValidationSchema.safeParse(badLag).success,
      ).toBe(false);
    }
    expect(
      WindowLagLeadSchema.safeParse({
        table: "sales",
        column: "price",
        orderBy: "id",
        extraField: true,
      }).success,
    ).toBe(false);
    expect(
      WindowLagLeadSchema.safeParse({
        table: "sales",
        column: "price",
        orderBy: "id",
        direction: "invalid_dir",
      }).success,
    ).toBe(false);
    expect(
      WindowLagLeadSchema.safeParse({
        table: "sales",
        column: "price",
        orderBy: "id",
        conditions: new Set([{ column: "price", operator: ">", value: 10 }]),
      }).success,
    ).toBe(false);

    // Symbol-leak regressions across Direct MCP and Code Mode schemas
    for (const [schemaName, schema, badInput] of [
      [
        "WindowRankValidationSchema (direction)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "price", direction: "SIDEWAYS" },
      ],
      [
        "WindowRankCodeModeValidationSchema (direction)",
        WindowRankCodeModeValidationSchema,
        { table: "sales", orderBy: "price", direction: "SIDEWAYS" },
      ],
      [
        "WindowRankValidationSchema (rankType)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "price", rankType: "ntile" },
      ],
      [
        "WindowRankCodeModeValidationSchema (rankType)",
        WindowRankCodeModeValidationSchema,
        { table: "sales", orderBy: "price", rankType: "ntile" },
      ],
      [
        "WindowLagLeadValidationSchema (direction)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "price", orderBy: "id", direction: "sideways" },
      ],
      [
        "WindowLagLeadCodeModeValidationSchema (direction)",
        WindowLagLeadCodeModeValidationSchema,
        { table: "sales", column: "price", orderBy: "id", direction: "sideways" },
      ],
      [
        "WindowLagLeadValidationSchema (orderDirection)",
        WindowLagLeadValidationSchema,
        {
          table: "sales",
          column: "price",
          orderBy: "id",
          orderDirection: "SIDEWAYS",
        },
      ],
      [
        "WindowLagLeadCodeModeValidationSchema (orderDirection)",
        WindowLagLeadCodeModeValidationSchema,
        {
          table: "sales",
          column: "price",
          orderBy: "id",
          orderDirection: "SIDEWAYS",
        },
      ],
      [
        "WindowRankValidationSchema (non-plain Date)",
        WindowRankValidationSchema,
        new Date(),
      ],
      [
        "WindowRankCodeModeValidationSchema (dirty Symbol)",
        WindowRankCodeModeValidationSchema,
        { table: "sales", orderBy: Symbol("bad") },
      ],
      [
        "WindowLagLeadValidationSchema (non-plain Date)",
        WindowLagLeadValidationSchema,
        new Date(),
      ],
      [
        "WindowLagLeadCodeModeValidationSchema (dirty Symbol)",
        WindowLagLeadCodeModeValidationSchema,
        { table: "sales", column: Symbol("bad"), orderBy: "id" },
      ],
      [
        "WindowRankValidationSchema (blank canonical table override)",
        WindowRankValidationSchema,
        { table: "", tableName: "sales", orderBy: "price" },
      ],
      [
        "WindowRankValidationSchema (blank canonical orderBy override)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "   ", column: "price" },
      ],
      [
        "WindowRankValidationSchema (blank canonical rankType override)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "price", rankType: "", type: "dense_rank" },
      ],
      [
        "WindowLagLeadValidationSchema (blank canonical table override)",
        WindowLagLeadValidationSchema,
        { table: "", tableName: "sales", column: "price", orderBy: "id" },
      ],
      [
        "WindowLagLeadValidationSchema (blank canonical column override)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "   ", col: "price", orderBy: "id" },
      ],
      [
        "WindowLagLeadValidationSchema (blank canonical orderBy override)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "price", orderBy: "", sortBy: "id" },
      ],
      [
        "WindowLagLeadValidationSchema (blank canonical direction override)",
        WindowLagLeadValidationSchema,
        {
          table: "sales",
          column: "price",
          orderBy: "id",
          direction: "",
          operation: "lead",
        },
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

    const blankRankDir = WindowRankValidationSchema.parse({
      table: "sales",
      orderBy: "price",
      direction: "   ",
    });
    expect(blankRankDir.orderBy).toBe("price");

    const blankLagOrderDir = WindowLagLeadValidationSchema.parse({
      table: "sales",
      column: "price",
      orderBy: "id",
      orderDirection: "   ",
      sortOrder: "  ",
    });
    expect(blankLagOrderDir.orderBy).toBe("id");

    // Post-alias Direct base preprocessors preserve blank canonical overrides and quoted-empty rejection
    expect(
      preprocessWindowRankDirectBase({
        orderBy: "   ",
        column: "sales.price",
        direction: "DESC",
      }),
    ).toEqual({
      orderBy: "   ",
      column: "sales.price",
      direction: "DESC",
    });

    expect(
      preprocessWindowLagLeadDirectBase({
        column: "",
        col: "sales.price",
        orderBy: "id",
      }),
    ).toEqual({
      column: "",
      col: "sales.price",
      orderBy: "id",
    });

    for (const [label, schema, badBlankIdent] of [
      [
        "WindowRankValidationSchema (quoted-empty table)",
        WindowRankValidationSchema,
        { table: '""', orderBy: "price" },
      ],
      [
        "WindowRankValidationSchema (quoted-empty orderBy)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "``" },
      ],
      [
        "WindowRankValidationSchema (quoted-empty partitionBy)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "price", partitionBy: "[]" },
      ],
      [
        "WindowRankValidationSchema (quoted-empty selectColumns)",
        WindowRankValidationSchema,
        { table: "sales", orderBy: "price", selectColumns: ["id", '""'] },
      ],
      [
        "WindowRankValidationSchema (quoted-empty cols alias alongside selectColumns)",
        WindowRankValidationSchema,
        {
          table: "sales",
          orderBy: "price",
          selectColumns: ["id"],
          cols: ['""'],
        },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty table)",
        WindowLagLeadValidationSchema,
        { table: '""', column: "price", orderBy: "id" },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty column)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "``", orderBy: "id" },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty orderBy)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "price", orderBy: "[]" },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty partitionBy)",
        WindowLagLeadValidationSchema,
        { table: "sales", column: "price", orderBy: "id", partitionBy: '""' },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty selectColumns)",
        WindowLagLeadValidationSchema,
        {
          table: "sales",
          column: "price",
          orderBy: "id",
          selectColumns: ['""'],
        },
      ],
      [
        "WindowLagLeadValidationSchema (quoted-empty returnColumns alias alongside selectColumns)",
        WindowLagLeadValidationSchema,
        {
          table: "sales",
          column: "price",
          orderBy: "id",
          selectColumns: ["id"],
          returnColumns: ["``"],
        },
      ],
    ] as const) {
      const res = schema.safeParse(badBlankIdent);
      expect(res.success, `Expected ${label} to reject`).toBe(false);
      if (!res.success) {
        const msg = res.error.issues.map((i) => i.message).join("; ");
        expect(msg, `${label} must not leak symbol`).not.toContain(
          "received symbol",
        );
      }
    }
  });
});
