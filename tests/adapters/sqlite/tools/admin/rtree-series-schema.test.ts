/**
 * Admin Part 10 Dual-Schema, Registration & Integration Tests
 *
 * Covers `sqlite_create_rtree_table` and `sqlite_create_series_table` across:
 * 1. Pure top-level `.strict()` `ZodObject` registration schemas & JSON Schema (`tools/list`)
 * 2. Two-phase pre-parse -> `*ValidationSchema` contracts, alias resolution, containers & hardening
 * 3. `McpServer` + `InMemoryTransport` (Native + WASM graceful fallback + Code Mode parity)
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { z } from "zod";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  CreateRtreeTableCodeModeValidationSchema,
  CreateRtreeTableDirectPostPreprocessSchema,
  CreateRtreeTableSchema,
  CreateRtreeTablePostPreprocessSchema,
  CreateRtreeTableValidationSchema,
  CreateSeriesTableCodeModeValidationSchema,
  CreateSeriesTableDirectPostPreprocessSchema,
  CreateSeriesTableSchema,
  CreateSeriesTablePostPreprocessSchema,
  CreateSeriesTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import {
  OptionalNonZeroStepField,
  OptionalRtreeDimensions,
  OptionalSeriesInt,
  RequiredSeriesInt,
  RtreeDimensionsField,
  rtreeSeriesColumnField,
  rtreeSeriesSchemaField,
  rtreeSeriesTableNameField,
  SeriesStepField,
} from "../../../../../src/adapters/sqlite/schemas/virtual/rtree-series-fields.js";
import {
  createRtreeTableTool,
  createSeriesTableTool,
} from "../../../../../src/adapters/sqlite/tools/virtual/extensions.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    return {};
  }
  const content = Array.isArray(result["content"]) ? result["content"] : [];
  const first = content[0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const rawJson = match?.[1] ?? rawText;
  try {
    const parsed: unknown = JSON.parse(rawJson);
    return isRecord(parsed) ? parsed : { rawText };
  } catch {
    return { rawText };
  }
}

async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<{
  isError: boolean;
  data: Record<string, unknown>;
  structured: Record<string, unknown> | undefined;
}> {
  const result = await client.callTool({ name, arguments: args });
  const structuredRaw: unknown = isRecord(result)
    ? result["structuredContent"]
    : undefined;
  return {
    isError: isRecord(result) && result["isError"] === true,
    data: parseMcpText(result),
    structured: isRecord(structuredRaw) ? structuredRaw : undefined,
  };
}

function makeDirtyArray(values: unknown[]): unknown[] {
  const arr = [...values];
  Object.defineProperty(arr, "extra", { value: 1, enumerable: true });
  return arr;
}

function makeDirtySet(values: unknown[]): Set<unknown> {
  const set = new Set(values);
  Object.defineProperty(set, "extra", { value: 1, enumerable: true });
  return set;
}

function makeDirtyMap(entries: [unknown, unknown][]): Map<unknown, unknown> {
  const map = new Map(entries);
  Object.defineProperty(map, "extra", { value: 1, enumerable: true });
  return map;
}

function makeOwnProtoObject(
  base: Record<string, unknown>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, "__proto__", {
    value: "polluted",
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return obj;
}

class CustomBox {
  readonly tableName = "custom_tbl";
}

describe("Admin Part 10 Dual-Schema Registration Contract", () => {
  it("exports pure top-level strict ZodObjects with complete JSON Schema properties and descriptions", () => {
    expect(CreateRtreeTableSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateRtreeTableDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(CreateRtreeTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateSeriesTableSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateSeriesTableDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(CreateSeriesTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const rtreeJson = z.toJSONSchema(CreateRtreeTableSchema, { io: "input" });
    expect(rtreeJson.additionalProperties).toBe(false);
    expect(rtreeJson.required).toBeUndefined();

    const rtreeProps = isRecord(rtreeJson.properties)
      ? rtreeJson.properties
      : {};
    const expectedRtreeKeys = [
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
      "dimensions",
      "dims",
      "dimension",
      "dim",
      "idColumn",
      "idCol",
      "id",
      "pk",
      "primaryKey",
      "column",
      "columnName",
      "col",
      "colName",
      "field",
    ];
    expect(Object.keys(rtreeProps).sort()).toEqual(expectedRtreeKeys.sort());

    for (const key of expectedRtreeKeys) {
      const prop = rtreeProps[key];
      expect(isRecord(prop), key).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect(String(prop["description"]).length).toBeGreaterThan(0);
      }
    }
    for (const dimKey of ["dimensions", "dims", "dimension", "dim"]) {
      const prop = rtreeProps[dimKey];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(prop["type"]).toBe("integer");
        expect(prop["minimum"]).toBe(1);
        expect(prop["maximum"]).toBe(5);
      }
    }

    const seriesJson = z.toJSONSchema(CreateSeriesTableSchema, { io: "input" });
    expect(seriesJson.additionalProperties).toBe(false);
    expect(seriesJson.required).toBeUndefined();

    const seriesProps = isRecord(seriesJson.properties)
      ? seriesJson.properties
      : {};
    const expectedSeriesKeys = [
      "tableName",
      "table",
      "tbl",
      "name",
      "vtable",
      "virtualTable",
      "target",
      "schema",
      "database",
      "db",
      "alias",
      "start",
      "from",
      "stop",
      "to",
      "end",
      "step",
      "increment",
      "by",
      "stepSize",
      "columnName",
      "column",
      "col",
      "colName",
      "field",
      "idColumn",
      "idCol",
      "id",
      "pk",
      "primaryKey",
    ];
    expect(Object.keys(seriesProps).sort()).toEqual(expectedSeriesKeys.sort());

    for (const intKey of [
      "start",
      "from",
      "stop",
      "to",
      "end",
      "step",
      "increment",
      "by",
      "stepSize",
    ]) {
      const prop = seriesProps[intKey];
      expect(isRecord(prop), intKey).toBe(true);
      if (isRecord(prop)) {
        expect(prop["type"]).toBe("integer");
        expect(typeof prop["description"]).toBe("string");
      }
    }
  });

  it("allows {}, aliases without default clobbering, null optional fields, and rejects unknown keys on registration schemas", () => {
    expect(CreateRtreeTableSchema.parse({})).toEqual({});
    expect(CreateSeriesTableSchema.parse({})).toEqual({});

    const rtAliasOnly = CreateRtreeTableSchema.parse({
      table: "rt_x",
      dims: 3,
      id: "pk_col",
    });
    expect(rtAliasOnly).toEqual({ table: "rt_x", dims: 3, id: "pk_col" });
    expect(rtAliasOnly.dimensions).toBeUndefined();
    expect(rtAliasOnly.idColumn).toBeUndefined();

    const rtNulls = CreateRtreeTableSchema.parse({
      tableName: "rt_nulls",
      schema: null,
      dimensions: null,
      idColumn: null,
    });
    expect(rtNulls.tableName).toBe("rt_nulls");
    expect(rtNulls.dimensions).toBeUndefined();
    expect(rtNulls.idColumn).toBeUndefined();

    const serAliasOnly = CreateSeriesTableSchema.parse({
      table: "ser_x",
      from: 1,
      to: 5,
      step: 0,
    });
    expect(serAliasOnly).toEqual({ table: "ser_x", from: 1, to: 5, step: 0 });
    expect(serAliasOnly.columnName).toBeUndefined();

    const serNulls = CreateSeriesTableSchema.parse({
      tableName: "ser_nulls",
      start: 1,
      stop: 3,
      step: null,
      columnName: null,
      schema: null,
    });
    expect(serNulls.step).toBeUndefined();
    expect(serNulls.columnName).toBeUndefined();

    expect(
      CreateRtreeTableSchema.safeParse({ tableName: "rt", bogus: 1 }).success,
    ).toBe(false);
    expect(
      CreateRtreeTableSchema.safeParse({ tableName: "rt", dimensions: "3" })
        .success,
    ).toBe(false);
    expect(
      CreateRtreeTableSchema.safeParse({ tableName: "rt", dims: 2n }).success,
    ).toBe(false);
    expect(
      CreateRtreeTableSchema.safeParse({ tableName: "rt", dimensions: [2] })
        .success,
    ).toBe(false);
    expect(
      CreateRtreeTableSchema.safeParse({ table_name: "rt" }).success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({ tableName: "s", start: 1, stop: 2, bogus: 1 })
        .success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({
        tableName: "s",
        start: "1",
        stop: 2,
      }).success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({
        tableName: "s",
        start: 1,
        stop: 2n,
      }).success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({
        tableName: "s",
        start: [1],
        stop: 2,
      }).success,
    ).toBe(false);
    expect(
      CreateSeriesTableSchema.safeParse({
        table_name: "s",
        start: 1,
        stop: 2,
      }).success,
    ).toBe(false);
  });

  it("validates Direct MCP literally and preserves Code Mode containers/coercions/guards", () => {
    // Direct MCP two-phase pre-parse -> ValidationSchema idempotency
    const preRt = CreateRtreeTableSchema.parse({
      table: "rt_two_phase",
      dims: 4,
      pk: "box_id",
      database: null,
    });
    const valRt = CreateRtreeTableValidationSchema.parse(preRt);
    expect(valRt).toEqual({
      tableName: "rt_two_phase",
      dimensions: 4,
      idColumn: "box_id",
    });
    expect(
      CreateRtreeTableValidationSchema.parse({
        tableName: "rt_blank_alias",
        tbl: "",
        idColumn: "pk_col",
        col: "   ",
      }),
    ).toEqual({
      tableName: "rt_blank_alias",
      dimensions: 2,
      idColumn: "pk_col",
    });

    const preSer = CreateSeriesTableSchema.parse({
      table: "ser_two_phase",
      from: -2,
      to: 4,
      increment: 2,
      col: "n",
      step: null,
    });
    const valSer = CreateSeriesTableValidationSchema.parse(preSer);
    expect(valSer).toEqual({
      tableName: "ser_two_phase",
      start: -2,
      stop: 4,
      step: 2,
      columnName: "n",
    });
    expect(
      CreateSeriesTableValidationSchema.parse({
        tableName: "ser_neg_zero",
        start: -0,
        stop: -0,
        columnName: "seq",
        col: "",
      }),
    ).toEqual({
      tableName: "ser_neg_zero",
      start: 0,
      stop: 0,
      step: 1,
      columnName: "seq",
    });

    // Direct MCP rejects Code-Mode-only containers, snake_case, string/BigInt coercions,
    // blank canonical overrides, and omitted-table dotted derivation
    const rtreeCodeModeOnly: unknown[] = [
      ["pos_rt", 3, "oid", "temp"],
      new Set(["set_rt", 1n]),
      new Map<string, unknown>([["tableName", "map_rt"]]),
      { tableName: ["rt"] },
      { tableName: new Map([["table_name", "map_wrap_rt"]]) },
      { table_name: "rt_snake" },
      { tableName: "rt", id_column: "pk" },
      { tableName: "rt", dimensions: "3" },
      { tableName: "rt", dims: 2n },
      { tableName: "rt", dimensions: new Set([3]) },
      { tableName: "", table: "rt" },
      { tableName: "   ", table: "rt" },
      { tableName: "rt", schema: "", db: "temp" },
      { tableName: "rt", schema: "   ", db: "temp" },
      { tableName: "rt", db: "" },
      { tableName: "rt", idColumn: "", id: "pk" },
      { tableName: "rt", idColumn: "   ", id: "pk" },
      { tableName: "rt", col: "" },
      { idColumn: '"temp"."derived_rt"."spatial_id"' },
    ];
    for (const cmOnly of rtreeCodeModeOnly) {
      expect(
        CreateRtreeTableValidationSchema.safeParse(cmOnly).success,
        `expected Direct MCP rejection for ${String(cmOnly)}`,
      ).toBe(false);
    }

    const seriesCodeModeOnly: unknown[] = [
      ["pos_ser", 1, 5],
      new Set(["set_ser", 1, 5]),
      new Map<string, unknown>([
        ["tableName", "map_ser"],
        ["start", 1],
        ["stop", 5],
      ]),
      { table_name: "ser_snake", start: 1, stop: 5 },
      { tableName: "ser", start: 1, stop: 5, step_size: 1 },
      { tableName: "ser", start: 1, stop: 5, column_name: "n" },
      { tableName: "ser", start: "1", stop: 5 },
      { tableName: "ser", start: 1, stop: "5" },
      { tableName: "ser", start: 1, stop: 5, step: "2" },
      { tableName: "ser", start: 1n, stop: 5 },
      { tableName: "ser", start: [1], stop: 5 },
      { tableName: "ser", start: 1, stop: 5, step: 2, increment: "" },
      { tableName: "", table: "ser", start: 1, stop: 5 },
      { tableName: "   ", table: "ser", start: 1, stop: 5 },
      { tableName: "ser", start: 1, stop: 5, schema: "", db: "temp" },
      { tableName: "ser", start: 1, stop: 5, db: "" },
      { tableName: "ser", start: 1, stop: 5, columnName: "", col: "n" },
      { tableName: "ser", start: 1, stop: 5, col: "" },
      { col: "temp.derived_ser.seq_num", start: 1, stop: 3 },
    ];
    for (const cmOnly of seriesCodeModeOnly) {
      expect(
        CreateSeriesTableValidationSchema.safeParse(cmOnly).success,
        `expected Direct MCP rejection for ${String(cmOnly)}`,
      ).toBe(false);
    }

    // Code Mode retains positional arrays, Set/Map, string/BigInt coercions, snake_case, & dotted col derivation
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse({
        table_name: "rt_cm_snake",
        dims: "4",
        id_column: "box_id",
        database: null,
      }),
    ).toMatchObject({
      tableName: "rt_cm_snake",
      dimensions: 4,
      idColumn: "box_id",
    });
    expect(
      CreateSeriesTableCodeModeValidationSchema.parse({
        table_name: "ser_cm_snake",
        from: "-2",
        to: "4",
        increment: "2",
        col: "n",
      }),
    ).toMatchObject({
      tableName: "ser_cm_snake",
      start: -2,
      stop: 4,
      step: 2,
      columnName: "n",
    });
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse([
        "pos_rt",
        3,
        "oid",
        "temp",
      ]),
    ).toMatchObject({
      tableName: "pos_rt",
      dimensions: 3,
      idColumn: "oid",
      schema: "temp",
    });
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse(new Set(["set_rt", 1n])),
    ).toMatchObject({
      tableName: "set_rt",
      dimensions: 1,
      idColumn: "id",
    });
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse({
        tableName: new Map<string, unknown>([
          ["table_name", "map_wrap_rt"],
          ["id_column", "rec_id"],
        ]),
      }),
    ).toMatchObject({
      tableName: "map_wrap_rt",
      idColumn: "rec_id",
      dimensions: 2,
    });
    expect(
      CreateSeriesTableCodeModeValidationSchema.parse({
        col: "temp.derived_ser.seq_num",
        from: -0,
        to: 3,
      }),
    ).toMatchObject({
      schema: "temp",
      tableName: "derived_ser",
      columnName: "seq_num",
      start: 0,
      stop: 3,
      step: 1,
    });
    expect(
      CreateSeriesTableCodeModeValidationSchema.parse({
        schema: "temp",
        col: '"temp"."derived_ser"."seq_num"',
        start: 1,
        stop: 3,
      }),
    ).toMatchObject({
      schema: "temp",
      tableName: "derived_ser",
      columnName: "seq_num",
    });
    expect(
      CreateSeriesTableCodeModeValidationSchema.parse({
        schema: "main",
        col: '"temp"."derived_ser"."seq_num"',
        start: 1,
        stop: 3,
      }),
    ).toMatchObject({
      schema: "main",
      tableName: "temp.derived_ser",
      columnName: "seq_num",
    });

    // Hardened hostile rejections across both Direct MCP and Code Mode ValidationSchemas
    const symKey: Record<string | symbol, unknown> = {
      tableName: "rt",
      dimensions: 2,
    };
    symKey[Symbol("bad")] = 1;

    const hiddenSymbolRt = { tableName: "rt", dimensions: 2 };
    Object.defineProperty(hiddenSymbolRt, Symbol("hidden"), {
      value: 1,
      enumerable: false,
    });
    const hiddenProtoRt = { tableName: "rt", dimensions: 2 };
    Object.defineProperty(hiddenProtoRt, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenCtorRt = { tableName: "rt", dimensions: 2 };
    Object.defineProperty(hiddenCtorRt, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenPrototypeRt = { tableName: "rt", dimensions: 2 };
    Object.defineProperty(hiddenPrototypeRt, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const dirtyCtorArray = Object.defineProperty(["rt", 2], "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const dirtyProtoSet = Object.defineProperty(
      new Set(["rt", 2]),
      "prototype",
      {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      },
    );
    const dirtyCtorMap = Object.defineProperty(
      new Map([["tableName", "rt"]]),
      "constructor",
      {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      },
    );
    const cyclicObj: Record<string, unknown> = {
      tableName: "rt",
      start: 1,
      stop: 3,
    };
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = ["rt"];
    cyclicArr.push(cyclicArr);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("tableName", cyclicMap);
    const inheritedObj = Object.create({
      tableName: "rt",
      start: 1,
      stop: 3,
    }) as unknown;

    const rtreeInvalidInputs: unknown[] = [
      undefined,
      null,
      "rt_tbl",
      123,
      true,
      new Date(),
      /rtree/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      inheritedObj,
      symKey,
      hiddenSymbolRt,
      makeOwnProtoObject({ tableName: "rt", dimensions: 2 }),
      hiddenProtoRt,
      { tableName: "rt", constructor: "bad" },
      { tableName: "rt", prototype: "bad" },
      hiddenCtorRt,
      hiddenPrototypeRt,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      makeDirtyArray(["rt", 2]),
      dirtyCtorArray,
      makeDirtySet(["rt", 2]),
      dirtyProtoSet,
      makeDirtyMap([["tableName", "rt"]]),
      dirtyCtorMap,
      ["rt", 2, "id", "temp", "excess"],
      { tableName: makeDirtyArray(["rt"]) },
      { tableName: { nested: "rt" } },
      { tableName: () => "rt" },
      { tableName: "rt", dimensions: makeDirtySet([2]) },
      { tableName: "rt", dimensions: 0 },
      { tableName: "rt", dimensions: 6 },
      { tableName: "rt", dimensions: 2.5 },
      { tableName: "rt", dimensions: "0x2" },
      { tableName: "rt", dimensions: "" },
      { tableName: "   " },
      { tableName: "rt", schema: "   " },
      { tableName: "rt", idColumn: "" },
      { tableName: "rt", unknownParam: true },
      Symbol("bad_rt"),
      () => "rt",
      123n,
      { tableName: "rt_a", table: "rt_b" },
      { table: "rt_a", tbl: "rt_b" },
      { tableName: "rt_a", schema: "main", db: "temp" },
      { tableName: "rt_a", dimensions: 2, dims: 3 },
      { tableName: "rt_a", dims: 2, dim: 3 },
      { tableName: "rt_a", idColumn: "pk1", id: "pk2" },
    ];
    for (const bad of rtreeInvalidInputs) {
      const directRes = CreateRtreeTableValidationSchema.safeParse(bad);
      expect(
        directRes.success,
        `expected direct rtree rejection for ${String(bad)}`,
      ).toBe(false);
      if (!directRes.success) {
        expect(
          directRes.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const cmRes = CreateRtreeTableCodeModeValidationSchema.safeParse(bad);
      expect(
        cmRes.success,
        `expected codemode rtree rejection for ${String(bad)}`,
      ).toBe(false);
      if (!cmRes.success) {
        expect(
          cmRes.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
    }

    const seriesInvalidInputs: unknown[] = [
      undefined,
      null,
      "ser_tbl",
      123,
      true,
      new Date(),
      /series/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      inheritedObj,
      symKey,
      hiddenSymbolRt,
      makeOwnProtoObject({ tableName: "ser", start: 1, stop: 3 }),
      hiddenProtoRt,
      { tableName: "ser", start: 1, stop: 3, constructor: "bad" },
      { tableName: "ser", start: 1, stop: 3, prototype: "bad" },
      hiddenCtorRt,
      hiddenPrototypeRt,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      makeDirtyArray(["ser", 1, 3]),
      dirtyCtorArray,
      makeDirtySet(["ser", 1, 3]),
      dirtyProtoSet,
      makeDirtyMap([
        ["tableName", "ser"],
        ["start", 1],
        ["stop", 3],
      ]),
      dirtyCtorMap,
      ["ser", 1, 3, 1, "v", "temp", "excess"],
      { tableName: "ser", start: 1, stop: 3, step: 0 },
      { tableName: "ser", start: 1, stop: 3, step: "0" },
      { tableName: "ser", start: "0x1", stop: 3 },
      { tableName: "ser", start: null, stop: 3 },
      { tableName: "ser", start: 1, stop: 3, columnName: "   " },
      { tableName: "ser", start: 1, stop: 3, schema: "   " },
      { tableName: "   ", start: 1, stop: 3 },
      { tableName: "ser", start: 1, stop: 3, unknownParam: true },
      Symbol("bad_ser"),
      () => "ser",
      123n,
      { tableName: "ser_a", table: "ser_b", start: 1, stop: 5 },
      { tableName: "ser_a", schema: "main", db: "temp", start: 1, stop: 5 },
      { tableName: "ser_a", start: 1, from: 2, stop: 5 },
      { tableName: "ser_a", start: 1, stop: 5, to: 6 },
      { tableName: "ser_a", start: 1, stop: 5, to: 5, end: 6 },
      { tableName: "ser_a", start: 1, stop: 5, step: 2, increment: 3 },
      { tableName: "ser_a", start: 1, stop: 5, step: 0, increment: 2 },
      { tableName: "ser_a", start: 1, stop: 5, columnName: "a", col: "b" },
    ];
    for (const bad of seriesInvalidInputs) {
      const directRes = CreateSeriesTableValidationSchema.safeParse(bad);
      expect(
        directRes.success,
        `expected direct series rejection for ${String(bad)}`,
      ).toBe(false);
      if (!directRes.success) {
        expect(
          directRes.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const cmRes = CreateSeriesTableCodeModeValidationSchema.safeParse(bad);
      expect(
        cmRes.success,
        `expected codemode series rejection for ${String(bad)}`,
      ).toBe(false);
      if (!cmRes.success) {
        expect(
          cmRes.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
    }

    // Code Mode snake_case & dotted-derivation conflicting aliases reject; equivalent aliases deduplicate
    const codeModeConflicts: Array<[z.ZodType, Record<string, unknown>]> = [
      [
        CreateRtreeTableCodeModeValidationSchema,
        { tableName: "rt_a", table_name: "rt_b" },
      ],
      [
        CreateRtreeTableCodeModeValidationSchema,
        { tableName: "rt_a", idColumn: "pk1", id_column: "pk2" },
      ],
      [
        CreateRtreeTableCodeModeValidationSchema,
        { tableName: "rt_a", dimensions: 3, dims: "4" },
      ],
      [
        CreateRtreeTableCodeModeValidationSchema,
        { idColumn: '"temp"."derived_rt"."spatial_id"', col: "other_col" },
      ],
      [
        CreateRtreeTableCodeModeValidationSchema,
        {
          idColumn: '"temp"."derived_rt"."spatial_id"',
          schema: "temp",
          db: "main",
        },
      ],
      [
        CreateSeriesTableCodeModeValidationSchema,
        { tableName: "ser_a", table_name: "ser_b", start: 1, stop: 5 },
      ],
      [
        CreateSeriesTableCodeModeValidationSchema,
        { tableName: "ser_a", start: "1", from: "2", stop: 5 },
      ],
      [
        CreateSeriesTableCodeModeValidationSchema,
        { tableName: "ser_a", start: 1, stop: 5, step: 2, step_size: "3" },
      ],
      [
        CreateSeriesTableCodeModeValidationSchema,
        { tableName: "ser_a", start: 1, stop: 5, columnName: "a", col_name: "b" },
      ],
    ];
    for (const [schema, payload] of codeModeConflicts) {
      const res = schema.safeParse(payload);
      expect(res.success).toBe(false);
    }

    // Equivalent aliases deduplicate cleanly in Direct MCP and Code Mode
    expect(
      CreateRtreeTableValidationSchema.parse({
        tableName: "rt_eq",
        table: "  rt_eq  ",
        schema: "temp",
        db: " temp ",
        dimensions: 3,
        dims: 3,
        idColumn: "pk_eq",
        id: " pk_eq ",
      }),
    ).toEqual({
      tableName: "rt_eq",
      schema: "temp",
      dimensions: 3,
      idColumn: "pk_eq",
    });
    expect(
      CreateSeriesTableValidationSchema.parse({
        tableName: "ser_eq",
        table: " ser_eq ",
        schema: "temp",
        alias: " temp ",
        start: -0,
        from: 0,
        stop: 4,
        to: 4,
        step: 2,
        increment: 2,
        columnName: "v",
        col: " v ",
      }),
    ).toEqual({
      tableName: "ser_eq",
      schema: "temp",
      start: 0,
      stop: 4,
      step: 2,
      columnName: "v",
    });
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse({
        tableName: ["rt_cm_eq"],
        table: "rt_cm_eq",
        dimensions: 3,
        dims: "3",
        idColumn: ["pk"],
        id_column: "pk",
      }),
    ).toMatchObject({
      tableName: "rt_cm_eq",
      dimensions: 3,
      idColumn: "pk",
    });
    expect(
      CreateRtreeTableCodeModeValidationSchema.parse({
        idColumn: '"temp"."derived_eq"."pk"',
        col: "pk",
      }),
    ).toMatchObject({
      schema: "temp",
      tableName: "derived_eq",
      idColumn: "pk",
    });
    expect(
      CreateSeriesTableCodeModeValidationSchema.parse({
        tableName: "ser_cm_eq",
        start: "1",
        from: 1n,
        stop: [4],
        to: "4",
        step: 2,
        step_size: "2",
        columnName: ["n"],
        column_name: "n",
      }),
    ).toMatchObject({
      tableName: "ser_cm_eq",
      start: 1,
      stop: 4,
      step: 2,
      columnName: "n",
    });

    // Field-level schemas also reject Symbol/function/object without "received symbol" leaks
    for (const fieldSchema of [
      OptionalRtreeDimensions,
      RtreeDimensionsField,
      OptionalSeriesInt,
      RequiredSeriesInt,
      OptionalNonZeroStepField,
      SeriesStepField,
      rtreeSeriesTableNameField,
      rtreeSeriesSchemaField,
      rtreeSeriesColumnField,
    ]) {
      for (const badVal of [Symbol("bad_field"), () => "bad", { nested: 1 }]) {
        const res = fieldSchema.safeParse(badVal);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toContain("received symbol");
        }
      }
    }
  });
});

describe("Admin Part 10 McpServer + InMemoryTransport (Native & WASM)", () => {
  let tmpDir: string;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeServer: McpServer | undefined;
  let wasmServer: McpServer | undefined;
  let nativeClient: Client | undefined;
  let wasmClient: Client | undefined;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-part10-"));
    const dbPath = path.join(tmpDir, "native.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: dbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE existing_items (id INTEGER PRIMARY KEY, name TEXT) STRICT",
    );

    const adminFilter = parseToolFilter("admin,-codemode");

    nativeServer = new McpServer({
      name: "part10-native-test",
      version: "1.0.0",
    });
    applyErrorPatch(nativeServer);
    nativeAdapter.registerTools(nativeServer, adminFilter);
    const [ncTransport, nsTransport] = InMemoryTransport.createLinkedPair();
    nativeClient = new Client({ name: "part10-native-client", version: "1.0.0" });
    await nativeServer.connect(nsTransport);
    await nativeClient.connect(ncTransport);

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });

    wasmServer = new McpServer({
      name: "part10-wasm-test",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, adminFilter);
    const [wcTransport, wsTransport] = InMemoryTransport.createLinkedPair();
    wasmClient = new Client({ name: "part10-wasm-client", version: "1.0.0" });
    await wasmServer.connect(wsTransport);
    await wasmClient.connect(wcTransport);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeClient?.close();
    await nativeServer?.close();
    await nativeAdapter?.disconnect();
    await wasmClient?.close();
    await wasmServer?.close();
    await wasmAdapter?.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("advertises full tools/list schemas without required arrays for Part 10 tools", async () => {
    expect(nativeClient).toBeDefined();
    if (!nativeClient) return;

    const listed = await nativeClient.listTools();
    const byName = new Map(listed.tools.map((t) => [t.name, t]));

    for (const toolName of [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
    ]) {
      const tool = byName.get(toolName);
      expect(tool, toolName).toBeDefined();
      if (!tool) continue;
      expect(tool.inputSchema.additionalProperties).toBe(false);
      expect(tool.inputSchema.required).toBeUndefined();
      expect(isRecord(tool.inputSchema.properties)).toBe(true);
      if (isRecord(tool.inputSchema.properties)) {
        expect(Object.keys(tool.inputSchema.properties).length).toBeGreaterThan(
          20,
        );
      }
    }
  });

  it("executes sqlite_create_rtree_table and sqlite_create_series_table via Native MCP", async () => {
    expect(nativeClient).toBeDefined();
    if (!nativeClient) return;

    // Empty {} reaches handler -> structured domain VALIDATION_ERROR with recoverable: false
    for (const toolName of [
      "sqlite_create_rtree_table",
      "sqlite_create_series_table",
    ]) {
      const emptyRes = await callToolJson(nativeClient, toolName, {});
      expect(emptyRes.data["success"]).toBe(false);
      expect(emptyRes.data["code"]).toBe("VALIDATION_ERROR");
      expect(emptyRes.data["category"]).toBe("validation");
      expect(emptyRes.data["recoverable"]).toBe(false);
    }

    // R-Tree alias invocation without default clobbering + null optional handling
    const rtAlias = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        table: "rt_mcp_alias",
        dims: 3,
        id: "box_pk",
        schema: null,
      },
    );
    expect(rtAlias.data["success"]).toBe(true);
    expect(rtAlias.data["columns"]).toEqual([
      "box_pk",
      "minX",
      "maxX",
      "minY",
      "maxY",
      "minZ",
      "maxZ",
    ]);

    const rtTemp = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_mcp_temp",
        schema: "temp",
      },
    );
    expect(rtTemp.data["success"]).toBe(true);
    expect(rtTemp.data["columns"]).toEqual([
      "id",
      "minX",
      "maxX",
      "minY",
      "maxY",
    ]);

    // R-Tree error paths
    const rtDupCol = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_dup_col",
        schema: "temp",
        dimensions: 2,
        idColumn: "minX",
      },
    );
    expect(rtDupCol.data["success"]).toBe(false);
    expect(rtDupCol.data["code"]).toBe("DUPLICATE_COLUMN");

    const rtMissingDb = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_no_db",
        schema: "missing_db",
      },
    );
    expect(rtMissingDb.data["success"]).toBe(false);
    expect(rtMissingDb.data["code"]).toBe("DATABASE_NOT_FOUND");

    const rtDim0 = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_dim0",
        dimensions: 0,
      },
    );
    expect(rtDim0.isError).toBe(true);
    expect(rtDim0.data["code"]).toBe("VALIDATION_ERROR");

    // Series alias invocation + negative step + zero-row + null optional fields
    const serNulls = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mcp_nulls",
        start: 1,
        stop: 4,
        step: null,
        columnName: null,
        schema: null,
      },
    );
    expect(serNulls.data["success"]).toBe(true);
    expect(serNulls.data["rowCount"]).toBe(4);

    const serAlias = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        table: "ser_mcp_alias",
        from: 10,
        to: 2,
        increment: -4,
        col: "desc_num",
        database: "temp",
      },
    );
    expect(serAlias.data["success"]).toBe(true);
    expect(serAlias.data["rowCount"]).toBe(3);

    const serEmpty = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mcp_empty",
        schema: "temp",
        start: 10,
        stop: 1,
        step: 1,
      },
    );
    expect(serEmpty.data["success"]).toBe(true);
    expect(serEmpty.data["rowCount"]).toBe(0);

    // step: 0 reaches handler cleanly -> full structured formatHandlerError payload
    const serStepZero = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_step_zero",
        start: 1,
        stop: 5,
        step: 0,
      },
    );
    expect(serStepZero.data["success"]).toBe(false);
    expect(serStepZero.data["code"]).toBe("VALIDATION_ERROR");
    expect(serStepZero.data["recoverable"]).toBe(false);
    expect(String(serStepZero.data["error"])).toContain("Step cannot be zero");

    const serOverLimit = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_too_big",
        start: 1,
        stop: 100001,
      },
    );
    expect(serOverLimit.data["success"]).toBe(false);
    expect(serOverLimit.data["code"]).toBe("VALIDATION_ERROR");

    const serExists = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "existing_items",
        start: 1,
        stop: 3,
      },
    );
    expect(serExists.data["success"]).toBe(false);
    expect(serExists.data["code"]).toBe("TABLE_ALREADY_EXISTS");

    const serBadIdent = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: '""',
        start: 1,
        stop: 3,
      },
    );
    expect(serBadIdent.data["success"]).toBe(false);
    expect(serBadIdent.data["code"]).toBe("INVALID_IDENTIFIER");

    // Quoted 3-part / 4-part column qualifier rejections & whitespace in 3-part column ref
    const rtMismatched3Part = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_mismatched_3part",
        schema: "temp",
        idColumn: '"temp"."other_tbl"."pk"',
      },
    );
    expect(rtMismatched3Part.data["success"]).toBe(false);
    expect(rtMismatched3Part.data["code"]).toBe("VALIDATION_ERROR");

    const serMismatched3Part = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_mismatched_3part",
        schema: "temp",
        start: 1,
        stop: 3,
        columnName: '"temp"."other_tbl"."val"',
      },
    );
    expect(serMismatched3Part.data["success"]).toBe(false);
    expect(serMismatched3Part.data["code"]).toBe("VALIDATION_ERROR");

    const rtWhitespace3Part = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_ws_3part",
        schema: "temp",
        idColumn: '"temp"."rt_ws_3part"."   "',
      },
    );
    expect(rtWhitespace3Part.data["success"]).toBe(false);
    expect(rtWhitespace3Part.data["code"]).toBe("INVALID_IDENTIFIER");

    const rtFourPart = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_four_part",
        schema: "temp",
        idColumn: '"temp"."rt_four_part"."a"."b"',
      },
    );
    expect(rtFourPart.data["success"]).toBe(false);
    expect(rtFourPart.data["code"]).toBe("VALIDATION_ERROR");

    const rtDerivedConflict = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        schema: "main",
        idColumn: '"temp"."derived_conflict"."pk"',
      },
    );
    expect(rtDerivedConflict.data["success"]).toBe(false);
    expect(rtDerivedConflict.data["code"]).toBe("VALIDATION_ERROR");

    // Safe-integer & 100k-row boundaries + temp-shadowed main series creation
    const serMaxSafe = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_max_safe",
        schema: "temp",
        start: Number.MAX_SAFE_INTEGER - 2,
        stop: Number.MAX_SAFE_INTEGER,
      },
    );
    expect(serMaxSafe.data["success"]).toBe(true);
    expect(serMaxSafe.data["rowCount"]).toBe(3);

    const serMinSafe = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_min_safe",
        schema: "temp",
        start: Number.MIN_SAFE_INTEGER,
        stop: Number.MIN_SAFE_INTEGER + 2,
      },
    );
    expect(serMinSafe.data["success"]).toBe(true);
    expect(serMinSafe.data["rowCount"]).toBe(3);

    const serExtremeStep = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_extreme_step",
        schema: "temp",
        start: Number.MAX_SAFE_INTEGER,
        stop: Number.MIN_SAFE_INTEGER,
        step: -Number.MAX_SAFE_INTEGER,
      },
    );
    expect(serExtremeStep.data["success"]).toBe(true);
    expect(serExtremeStep.data["rowCount"]).toBe(3);

    const serExact100k = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_exact_100k",
        schema: "temp",
        start: 1,
        stop: 100000,
      },
    );
    expect(serExact100k.data["success"]).toBe(true);
    expect(serExact100k.data["rowCount"]).toBe(100000);

    const serTempShadowSetup = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "shadow_target",
        schema: "temp",
        start: 1,
        stop: 2,
      },
    );
    expect(serTempShadowSetup.data["success"]).toBe(true);
    const serMainShadowed = await callToolJson(
      nativeClient,
      "sqlite_create_series_table",
      {
        tableName: "shadow_target",
        start: 1,
        stop: 5,
      },
    );
    expect(serMainShadowed.data["success"]).toBe(true);
    expect(serMainShadowed.data["rowCount"]).toBe(5);
  });

  it("handles WASM graceful R-Tree fallback, WASM Series execution, and Code Mode positional parity", async () => {
    expect(wasmClient).toBeDefined();
    expect(nativeAdapter).toBeDefined();
    if (!wasmClient || !nativeAdapter) return;

    const wasmRtree = await callToolJson(
      wasmClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_wasm_idx",
        dimensions: 2,
      },
    );
    expect(wasmRtree.data["success"]).toBe(false);
    expect(wasmRtree.data["code"]).toBe("EXTENSION_MISSING");
    expect(wasmRtree.data["category"]).toBe("config");
    expect(wasmRtree.data["recoverable"]).toBe(false);
    const wasmDetails = wasmRtree.data["details"];
    expect(isRecord(wasmDetails)).toBe(true);
    if (isRecord(wasmDetails)) {
      expect(wasmDetails["wasmLimitation"]).toBe(true);
    }

    const wasmSeries = await callToolJson(
      wasmClient,
      "sqlite_create_series_table",
      {
        tableName: "ser_wasm_nums",
        start: 1,
        stop: 4,
      },
    );
    expect(wasmSeries.data["success"]).toBe(true);
    expect(wasmSeries.data["rowCount"]).toBe(4);

    // Code Mode parity
    const api = createSqliteApi(nativeAdapter.getToolDefinitions());
    const cmRtree: unknown = await api.admin.createRtreeTable(
      "rt_codemode",
      2,
      "pk_cm",
    );
    expect(isRecord(cmRtree)).toBe(true);
    if (isRecord(cmRtree)) {
      expect(cmRtree["success"]).toBe(true);
      expect(cmRtree["columns"]).toEqual([
        "pk_cm",
        "minX",
        "maxX",
        "minY",
        "maxY",
      ]);
    }

    const cmSeries: unknown = await api.admin.createSeriesTable(
      "ser_codemode",
      1,
      5,
      2,
      "n",
    );
    expect(isRecord(cmSeries)).toBe(true);
    if (isRecord(cmSeries)) {
      expect(cmSeries["success"]).toBe(true);
      expect(cmSeries["rowCount"]).toBe(3);
    }

    // Direct MCP literal validation vs Code Mode attached-DB swapping
    const attachRes = await callToolJson(nativeClient, "sqlite_attach_database", {
      filepath: ":memory:",
      alias: "aux_part10",
    });
    expect(attachRes.data["success"]).toBe(true);
    try {
      const directTempNoDb = await callToolJson(
        nativeClient,
        "sqlite_create_rtree_table",
        { tableName: "temp", schema: "missing_aux_db" },
      );
      expect(directTempNoDb.data["success"]).toBe(false);
      expect(directTempNoDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const directSerTempNoDb = await callToolJson(
        nativeClient,
        "sqlite_create_series_table",
        {
          tableName: "temp",
          schema: "missing_aux_db",
          start: 1,
          stop: 3,
        },
      );
      expect(directSerTempNoDb.data["success"]).toBe(false);
      expect(directSerTempNoDb.data["code"]).toBe("DATABASE_NOT_FOUND");

      const directSerLiteralCol = await callToolJson(
        nativeClient,
        "sqlite_create_series_table",
        {
          tableName: "ser_literal_aux",
          start: 1,
          stop: 3,
          columnName: "aux_part10",
        },
      );
      expect(directSerLiteralCol.data["success"]).toBe(true);
      expect(String(directSerLiteralCol.data["message"])).toContain(
        "Created series table 'ser_literal_aux'",
      );

      const directColCheck = await callToolJson(
        nativeClient,
        "sqlite_pragma_table_info",
        { table: "ser_literal_aux" },
      );
      expect(directColCheck.data["success"]).toBe(true);
      const cols = Array.isArray(directColCheck.data["columns"])
        ? directColCheck.data["columns"]
        : [];
      const firstCol = cols[0];
      expect(isRecord(firstCol) && firstCol["name"]).toBe("aux_part10");

      const cmRtreeAux: unknown = await api.admin.createRtreeTable(
        "rt_cm_swapped",
        "aux_part10",
      );
      expect(isRecord(cmRtreeAux) && cmRtreeAux["success"]).toBe(true);
      expect(
        isRecord(cmRtreeAux) && String(cmRtreeAux["sql"]),
      ).toContain('"aux_part10"."rt_cm_swapped"');

      const cmRtreeConflict: unknown = await api.admin.createRtreeTable(
        "aux_part10",
        "main.rt_conflict",
      );
      expect(isRecord(cmRtreeConflict) && cmRtreeConflict["success"]).toBe(
        false,
      );
      expect(isRecord(cmRtreeConflict) && cmRtreeConflict["code"]).toBe(
        "VALIDATION_ERROR",
      );

      const cmSeriesAux: unknown = await api.admin.createSeriesTable(
        "ser_cm_swapped",
        "aux_part10",
        1,
        5,
      );
      expect(isRecord(cmSeriesAux) && cmSeriesAux["success"]).toBe(true);
      expect(isRecord(cmSeriesAux) && cmSeriesAux["rowCount"]).toBe(5);
    } finally {
      await callToolJson(nativeClient, "sqlite_detach_database", {
        alias: "aux_part10",
      });
    }

    // Direct MCP wire gating: reject string coercions, snake_case, blank canonical overrides,
    // omitted tableName, and outer-quoted schema.table splitting across Native & WASM
    const directWireRejects: Array<[string, Record<string, unknown>]> = [
      ["sqlite_create_rtree_table", { tableName: "rt_str", dimensions: "3" }],
      ["sqlite_create_rtree_table", { table_name: "rt_snake" }],
      ["sqlite_create_rtree_table", { tableName: "", table: "rt_blank" }],
      [
        "sqlite_create_rtree_table",
        { tableName: "rt_blank_id", idColumn: "", id: "pk" },
      ],
      [
        "sqlite_create_rtree_table",
        { tableName: "rt_blank_sch", schema: "", db: "temp" },
      ],
      ["sqlite_create_rtree_table", { tableName: ["rt_arr"] }],
      [
        "sqlite_create_rtree_table",
        { idColumn: '"temp"."derived_rt"."spatial_id"' },
      ],
      [
        "sqlite_create_series_table",
        { tableName: "ser_str", start: "1", stop: 3 },
      ],
      [
        "sqlite_create_series_table",
        { table_name: "ser_snake", start: 1, stop: 3 },
      ],
      [
        "sqlite_create_series_table",
        { tableName: "", table: "ser_blank", start: 1, stop: 3 },
      ],
      [
        "sqlite_create_series_table",
        { tableName: "ser_blank_col", start: 1, stop: 3, columnName: "", col: "n" },
      ],
      [
        "sqlite_create_series_table",
        { col: "temp.derived_ser.seq_num", start: 1, stop: 3 },
      ],
      [
        "sqlite_create_rtree_table",
        { tableName: "rt_conflict_wire", table: "rt_other_wire", schema: "temp" },
      ],
      [
        "sqlite_create_rtree_table",
        { tableName: "rt_dim_conflict", dimensions: 2, dims: 3, schema: "temp" },
      ],
      [
        "sqlite_create_series_table",
        { tableName: "ser_from_conflict", start: 1, from: 2, stop: 4, schema: "temp" },
      ],
      [
        "sqlite_create_series_table",
        { tableName: "ser_step_conflict", start: 1, stop: 4, step: 2, increment: 3, schema: "temp" },
      ],
    ];
    for (const client of [nativeClient, wasmClient]) {
      for (const [toolName, args] of directWireRejects) {
        const res = await callToolJson(client, toolName, args);
        expect(res.data["success"]).toBe(false);
        expect(res.data["code"]).toBe("VALIDATION_ERROR");
        expect(res.data["category"]).toBe("validation");
        expect(String(res.data["error"])).not.toContain("received symbol");
      }
    }

    // Matching equivalent aliases succeed over MCP wire across Native & WASM (graceful fallback on WASM R-Tree)
    const wireEqRtNative = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_wire_eq",
        table: "  rt_wire_eq  ",
        dimensions: 3,
        dims: 3,
        idColumn: "pk_wire",
        id: " pk_wire ",
        schema: "temp",
      },
    );
    expect(wireEqRtNative.data["success"]).toBe(true);
    expect(wireEqRtNative.data["columns"]).toEqual([
      "pk_wire",
      "minX",
      "maxX",
      "minY",
      "maxY",
      "minZ",
      "maxZ",
    ]);

    const wireEqRtWasm = await callToolJson(
      wasmClient,
      "sqlite_create_rtree_table",
      {
        tableName: "rt_wire_eq",
        table: "  rt_wire_eq  ",
        dimensions: 3,
        dims: 3,
        idColumn: "pk_wire",
        id: " pk_wire ",
        schema: "temp",
      },
    );
    expect(wireEqRtWasm.data["success"]).toBe(false);
    expect(wireEqRtWasm.data["code"]).toBe("EXTENSION_MISSING");

    for (const client of [nativeClient, wasmClient]) {
      const wireEqSer = await callToolJson(
        client,
        "sqlite_create_series_table",
        {
          tableName: "ser_wire_eq",
          table: " ser_wire_eq ",
          start: -0,
          from: 0,
          stop: 4,
          to: 4,
          step: 2,
          increment: 2,
          columnName: "v",
          col: " v ",
          schema: "temp",
        },
      );
      expect(wireEqSer.data["success"]).toBe(true);
      expect(wireEqSer.data["rowCount"]).toBe(3);
    }

    // Code Mode positional + conflicting trailing alias rejects cleanly
    const cmPosConflictRt: unknown = await api.admin.createRtreeTable(
      "rt_cm_pos_conflict",
      2,
      { dims: 3, schema: "temp" },
    );
    expect(isRecord(cmPosConflictRt) && cmPosConflictRt["success"]).toBe(false);
    expect(isRecord(cmPosConflictRt) && cmPosConflictRt["code"]).toBe(
      "VALIDATION_ERROR",
    );

    const cmPosConflictSer: unknown = await api.admin.createSeriesTable(
      "ser_cm_pos_conflict",
      1,
      5,
      { from: 2, schema: "temp" },
    );
    expect(isRecord(cmPosConflictSer) && cmPosConflictSer["success"]).toBe(
      false,
    );
    expect(isRecord(cmPosConflictSer) && cmPosConflictSer["code"]).toBe(
      "VALIDATION_ERROR",
    );

    // Direct MCP treats outer-quoted "temp.lit_oq_rt" literally instead of splitting
    const directLiteralOq = await callToolJson(
      nativeClient,
      "sqlite_create_rtree_table",
      { tableName: '"temp.lit_oq_rt"' },
    );
    expect(directLiteralOq.data["success"]).toBe(true);
    expect(directLiteralOq.data["sql"]).toBe(
      'CREATE VIRTUAL TABLE "temp.lit_oq_rt" USING rtree("id", minX, maxX, minY, maxY)',
    );

    // Direct handler hygiene: null, undefined, Symbol, function, bigint, and non-plain objects without "received symbol"
    const rtTool = createRtreeTableTool(nativeAdapter);
    const serTool = createSeriesTableTool(nativeAdapter);
    const directCtx = { timestamp: new Date(), requestId: "part10-hygiene" };
    for (const badRoot of [
      null,
      undefined,
      Symbol("bad_handler"),
      () => "bad",
      123n,
      new Date(),
      new CustomBox(),
    ]) {
      for (const tool of [rtTool, serTool]) {
        const res = (await tool.handler(badRoot, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"])).not.toContain("received symbol");
      }
    }
  });
});
