/**
 * SQLite Admin Tools — Reindex & WAL Dual-Schema, Hardening, and MCP Transport Tests
 *
 * Covers:
 * - Pure .strict() ZodObject registration schemas (ReindexSchema, WalSchema)
 * - JSON Schema & MCP tools/list metadata preservation (no top-level z.preprocess / .default)
 * - ReindexValidationSchema & WalValidationSchema input coercion, aliases, tuple forms, and hardening
 * - End-to-end McpServer + InMemoryTransport + applyErrorPatch on NativeSqliteAdapter & WASM createTestAdapter()
 * - Code Mode api.admin.reindex / api.admin.wal and wrapReadonlyGuards parity
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import {
  ReindexCodeModeValidationSchema,
  ReindexDirectPostPreprocessSchema,
  ReindexPostPreprocessSchema,
  ReindexSchema,
  ReindexValidationSchema,
  WalCodeModeValidationSchema,
  WalDirectPostPreprocessSchema,
  WalPostPreprocessSchema,
  WalSchema,
  WalValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  target = "test_orders";
  action = "status";
}

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  return {};
}

function getSchemaProps(
  jsonSchema: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const props = jsonSchema["properties"];
  if (!isRecord(props)) {
    return {};
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [k, v] of Object.entries(props)) {
    if (isRecord(v)) {
      out[k] = v;
    }
  }
  return out;
}

describe("Dual-Schema Registration Metadata (ReindexSchema & WalSchema)", () => {
  it("keeps ReindexSchema and WalSchema as pure top-level strict ZodObjects", () => {
    expect(ReindexSchema).toBeInstanceOf(z.ZodObject);
    expect(ReindexDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(ReindexPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(WalSchema).toBeInstanceOf(z.ZodObject);
    expect(WalDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(WalPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const regReindex = ReindexSchema.parse({
      target: null,
      table: "orders",
      schema: null,
      db: "main",
    });
    expect(ReindexValidationSchema.parse(regReindex)).toEqual({
      target: "orders",
      schema: "main",
    });

    const regWal = WalSchema.parse({
      action: null,
      operation: "checkpoint",
      checkpointMode: null,
      mode: "FULL",
      schema: null,
      alias: "main",
    });
    expect(WalValidationSchema.parse(regWal)).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });

    expect(WalSchema.safeParse({ action: "  STATUS  " }).success).toBe(false);
    expect(WalSchema.safeParse({ action: '"status"' }).success).toBe(false);
    expect(
      WalSchema.safeParse({ action: "checkpoint", mode: "truncate" }).success,
    ).toBe(false);
  });

  it("emits non-empty properties, descriptions, enums, additionalProperties=false, and no default lock-in in z.toJSONSchema", () => {
    const reindexJson = z.toJSONSchema(ReindexSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(reindexJson["additionalProperties"]).toBe(false);
    expect(reindexJson["required"]).toBeUndefined();
    const reindexProps = getSchemaProps(reindexJson);
    expect(Object.keys(reindexProps).sort()).toEqual(
      [
        "alias",
        "collation",
        "database",
        "db",
        "index",
        "indexName",
        "name",
        "schema",
        "table",
        "tableName",
        "target",
        "tbl",
      ].sort(),
    );
    for (const [key, prop] of Object.entries(reindexProps)) {
      expect(prop["type"], `ReindexSchema.${key} type`).toBe("string");
      expect(
        typeof prop["description"] === "string" &&
          prop["description"].length > 0,
        `ReindexSchema.${key} description`,
      ).toBe(true);
    }

    const walJson = z.toJSONSchema(WalSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(walJson["additionalProperties"]).toBe(false);
    expect(walJson["required"]).toBeUndefined();
    const walProps = getSchemaProps(walJson);
    expect(Object.keys(walProps).sort()).toEqual(
      [
        "action",
        "alias",
        "checkpointMode",
        "database",
        "db",
        "mode",
        "operation",
        "schema",
      ].sort(),
    );
    for (const schKey of ["schema", "database", "alias", "db"]) {
      expect(walProps[schKey]?.["type"]).toBe("string");
      expect(walProps[schKey]?.["description"]).toBeTruthy();
    }
    for (const actKey of ["action", "operation"]) {
      expect(walProps[actKey]?.["type"]).toBe("string");
      expect(walProps[actKey]?.["enum"]).toEqual([
        "status",
        "enable",
        "disable",
        "checkpoint",
      ]);
      expect(walProps[actKey]?.["description"]).toBeTruthy();
    }
    for (const modeKey of ["checkpointMode", "mode"]) {
      expect(walProps[modeKey]?.["type"]).toBe("string");
      expect(walProps[modeKey]?.["enum"]).toEqual([
        "PASSIVE",
        "FULL",
        "RESTART",
        "TRUNCATE",
      ]);
      expect(walProps[modeKey]?.["default"]).toBeUndefined();
      expect(walProps[modeKey]?.["description"]).toBeTruthy();
    }
  });
});

describe("ReindexValidationSchema & WalValidationSchema Hardening", () => {
  it("validates ReindexValidationSchema literally in Direct MCP and gates Code Mode containers/coercions", () => {
    expect(ReindexValidationSchema.parse(undefined)).toEqual({});
    expect(ReindexValidationSchema.parse({})).toEqual({});
    expect(
      ReindexValidationSchema.parse({ target: null, schema: null }),
    ).toEqual({});
    expect(
      ReindexValidationSchema.parse({ table: "orders", db: "main" }),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexValidationSchema.parse({
        target: "orders",
        table: "",
        schema: "main",
        alias: "  ",
      }),
    ).toEqual({ target: "orders", schema: "main" });

    for (const cmOnlyReindex of [
      { target: "", table: "orders" },
      { target: "orders", schema: "", alias: "main" },
      { table_name: "orders" },
      { index_name: "idx_orders" },
      { target: ["orders"] },
      { schema: new Set(["main"]) },
      new Map([
        ["indexName", "idx_orders"],
        ["database", "main"],
      ]),
      new Set(["orders", "main"]),
      ["main", "orders"],
      ["att", "att.orders"],
      ["orders", { schema: "main" }],
      ["main", { table: "orders" }],
    ]) {
      expect(ReindexValidationSchema.safeParse(cmOnlyReindex).success).toBe(
        false,
      );
    }

    expect(
      ReindexCodeModeValidationSchema.parse({
        target: "",
        table: "orders",
        schema: "  ",
        alias: "main",
      }),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexCodeModeValidationSchema.parse({
        table_name: "orders",
        db: "main",
      }),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexCodeModeValidationSchema.parse(
        new Map([
          ["indexName", "idx_orders"],
          ["database", "main"],
        ]),
      ),
    ).toEqual({ target: "idx_orders", schema: "main" });
    expect(
      ReindexCodeModeValidationSchema.parse(new Set(["orders", "main"])),
    ).toEqual({ target: "orders", schema: "main" });
    expect(ReindexCodeModeValidationSchema.parse(["main", "orders"])).toEqual({
      schema: "main",
      target: "orders",
    });
    expect(
      ReindexCodeModeValidationSchema.parse(["att", "att.orders"]),
    ).toEqual({
      schema: "att",
      target: "att.orders",
    });
    expect(
      ReindexCodeModeValidationSchema.parse(["orders", { schema: "main" }]),
    ).toEqual({ target: "orders", schema: "main" });
    expect(
      ReindexCodeModeValidationSchema.parse(["main", { table: "orders" }]),
    ).toEqual({ schema: "main", target: "orders" });
  });

  it("rejects non-plain, null/primitive, dirty container, Symbol, __proto__, and oversized inputs on Reindex schemas", () => {
    const withOwnProto = Object.defineProperty({}, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const jsonProto = JSON.parse(
      '{"target":"orders","__proto__":{"polluted":true}}',
    ) as unknown;
    const nestedJsonProto = JSON.parse(
      '{"schema":"main","__proto__":{"polluted":true}}',
    ) as unknown;
    const dirtyArray = Object.assign(["orders"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["orders"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["target", "orders"]]), {
      extra: 1,
    });
    const nonEnumProto = { target: "orders" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { target: "orders" };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { target: "orders" };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorArray = ["orders"];
    Object.defineProperty(nonEnumCtorArray, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["orders"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorMap = new Map([["target", "orders"]]);
    Object.defineProperty(nonEnumCtorMap, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = { target: "orders" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("target", cyclicMap);

    const sparseReindexArr: unknown[] = [];
    sparseReindexArr[1] = "orders";

    const invalidInputs: unknown[] = [
      null,
      "orders",
      123,
      true,
      1n,
      () => "orders",
      Symbol("x"),
      new Date(),
      /regex/,
      new Error("err"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      new CustomBox(),
      Object.create({ target: "orders" }),
      { target: "orders", [Symbol("s")]: 1 },
      { [Symbol("s")]: 1 },
      withOwnProto,
      jsonProto,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { target: "orders", constructor: "polluted" },
      { target: "orders", prototype: "polluted" },
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      dirtyArray,
      dirtySet,
      dirtyMap,
      sparseReindexArr,
      { target: sparseReindexArr },
      { schema: sparseReindexArr },
      nonEnumCtorArray,
      nonEnumCtorSet,
      nonEnumCtorMap,
      new Map([[123 as unknown as string, "orders"]]),
      new Map([["__proto__", {}]]),
      new Map([["constructor", "polluted"]]),
      ["a", "b", "c"],
      new Set(["a", "b", "c"]),
      [new Date()],
      ["orders", new Date()],
      ["orders", nestedJsonProto],
      ["orders", nonEnumCtor],
      ["orders", 1n],
      [{ target: "orders" }, "main"],
      { target: "" },
      { target: 1n },
      { target: () => "orders" },
      { target: Symbol("sym_target") },
      { schema: Symbol("sym_schema") },
      { target: new Uint8Array([1]) },
      { target: Object.assign(["orders"], { extra: 1 }) },
      { target: { nested: 1 } },
      { schema: { nested: 1 } },
      { schema: new Date() },
      { unknownParam: true },
    ];

    for (const bad of invalidInputs) {
      const directRes = ReindexValidationSchema.safeParse(bad);
      expect(
        directRes.success,
        `Expected ReindexValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = ReindexCodeModeValidationSchema.safeParse(bad);
      expect(
        cmRes.success,
        `Expected ReindexCodeModeValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badPost of [
      { target: Symbol("sym_target") },
      { schema: Symbol("sym_schema") },
      { target: { nested: 1 } },
      { schema: { nested: 1 } },
    ]) {
      const postRes = ReindexPostPreprocessSchema.safeParse(badPost);
      expect(postRes.success).toBe(false);
      if (!postRes.success) {
        expect(postRes.error.message).not.toMatch(/received symbol/i);
      }
    }
  });

  it("validates WalValidationSchema literally in Direct MCP and gates Code Mode containers/coercions", () => {
    expect(WalValidationSchema.parse({ action: "status" })).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalValidationSchema.parse({
        operation: "checkpoint",
        mode: "FULL",
        db: "main",
      }),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalValidationSchema.parse({
        action: null,
        operation: "status",
        checkpointMode: null,
        schema: null,
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalValidationSchema.parse({
        action: "status",
        schema: "main",
        db: "  ",
      }),
    ).toEqual({
      action: "status",
      schema: "main",
      checkpointMode: "PASSIVE",
    });

    for (const cmOnlyWal of [
      { action: "  STATUS  " },
      { action: '"status"' },
      { action: "", operation: "status" },
      { action: "checkpoint", checkpointMode: "", mode: "FULL" },
      { operation: "checkpoint", mode: "full", db: "main" },
      { action: "checkpoint", checkpoint_mode: "PASSIVE" },
      { action: "status", schema: "", db: "main" },
      { action: ["status"] },
      { action: "status", schema: new Set(["main"]) },
      new Map([
        ["action", "checkpoint"],
        ["checkpoint_mode", "truncate"],
        ["alias", "main"],
      ]),
      new Set(["checkpoint", "restart", "main"]),
      ["FULL", "checkpoint", "main"],
      ["main", "checkpoint", "FULL"],
      ["checkpoint", { schema: "main", mode: "FULL" }],
    ]) {
      expect(WalValidationSchema.safeParse(cmOnlyWal).success).toBe(false);
    }

    expect(
      WalCodeModeValidationSchema.parse({
        action: "",
        operation: "status",
        schema: " ",
        db: "main",
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse({
        action: "checkpoint",
        checkpointMode: "",
        mode: "FULL",
      }),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
    });

    expect(WalCodeModeValidationSchema.parse({ action: "  STATUS  " })).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalCodeModeValidationSchema.parse({
        operation: "checkpoint",
        mode: "full",
        db: "main",
      }),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse({
        action: null,
        operation: "status",
        checkpointMode: null,
        schema: null,
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
    });
    expect(
      WalCodeModeValidationSchema.parse(
        new Map([
          ["action", "checkpoint"],
          ["checkpoint_mode", "truncate"],
          ["alias", "main"],
        ]),
      ),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "TRUNCATE",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse(
        new Set(["checkpoint", "restart", "main"]),
      ),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "RESTART",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse(["FULL", "checkpoint", "main"]),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse(["main", "checkpoint", "FULL"]),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse([
        "checkpoint",
        { schema: "main", mode: "FULL" },
      ]),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
  });

  it("rejects non-plain, null/undefined/primitive, dirty container, Symbol, __proto__, and oversized inputs on Wal schemas", () => {
    const withOwnProto = Object.defineProperty({}, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const jsonProto = JSON.parse(
      '{"action":"status","__proto__":{"polluted":true}}',
    ) as unknown;
    const nestedJsonProto = JSON.parse('{"__proto__":{"x":1}}') as unknown;
    const dirtyArray = Object.assign(["status"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["status"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["action", "status"]]), {
      extra: 1,
    });
    const nonEnumProto = { action: "status" };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { action: "status" };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { action: "status" };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorArray = ["status"];
    Object.defineProperty(nonEnumCtorArray, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["status"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorMap = new Map([["action", "status"]]);
    Object.defineProperty(nonEnumCtorMap, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = { action: "status" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("action", cyclicMap);

    const sparseWalArr: unknown[] = [];
    sparseWalArr[1] = "status";

    const invalidInputs: unknown[] = [
      undefined,
      null,
      {},
      [],
      new Set(),
      new Map(),
      "status",
      123,
      true,
      1n,
      () => "status",
      Symbol("s"),
      new Date(),
      /regex/,
      new Error("err"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new DataView(new ArrayBuffer(8)),
      new CustomBox(),
      Object.create({ action: "status" }),
      { action: "status", [Symbol("s")]: 1 },
      { [Symbol("s")]: 1 },
      withOwnProto,
      jsonProto,
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      { action: "status", constructor: "polluted" },
      { action: "status", prototype: "polluted" },
      cyclicObj,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      dirtyArray,
      dirtySet,
      dirtyMap,
      sparseWalArr,
      { action: sparseWalArr },
      { action: "status", schema: sparseWalArr },
      { action: "checkpoint", checkpointMode: sparseWalArr },
      nonEnumCtorArray,
      nonEnumCtorSet,
      nonEnumCtorMap,
      new Map([[123 as unknown as string, "status"]]),
      new Map([["__proto__", {}]]),
      new Map([["constructor", "polluted"]]),
      ["status", "main", "PASSIVE", "extra"],
      new Set(["checkpoint", "FULL", "main", "extra"]),
      ["status", "main", "PASSIVE"],
      ["checkpoint", { schema: "main" }, "PASSIVE"],
      [new Date()],
      ["status", new Date()],
      ["status", nonEnumCtor],
      ["status", 1n],
      ["checkpoint", "FULL", new Date()],
      ["checkpoint", "FULL", nestedJsonProto],
      [{ action: "status" }, "main"],
      { action: null },
      { action: "invalid" },
      { action: () => "status" },
      { action: Symbol("sym_action") },
      { action: { nested: 1 } },
      { action: new Uint8Array([1]) },
      { action: Object.assign(["status"], { extra: 1 }) },
      { action: "checkpoint", checkpointMode: "INVALID" },
      { action: "checkpoint", checkpointMode: Symbol("sym_mode") },
      { action: "checkpoint", checkpointMode: { nested: 1 } },
      {
        action: "checkpoint",
        checkpointMode: Object.assign(["FULL"], { extra: 1 }),
      },
      { action: "status", schema: "" },
      { action: "status", schema: 1n },
      { action: "status", schema: Symbol("sym_schema") },
      { action: "status", schema: { nested: 1 } },
      { action: "status", unknownParam: true },
    ];

    for (const bad of invalidInputs) {
      const directRes = WalValidationSchema.safeParse(bad);
      expect(
        directRes.success,
        `Expected WalValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = WalCodeModeValidationSchema.safeParse(bad);
      expect(
        cmRes.success,
        `Expected WalCodeModeValidationSchema to reject ${String(bad)}`,
      ).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badPost of [
      { action: Symbol("sym_action") },
      { action: { nested: 1 } },
      { action: "status", schema: Symbol("sym_schema") },
      { action: "status", schema: { nested: 1 } },
      { action: "checkpoint", checkpointMode: Symbol("sym_mode") },
      { action: "checkpoint", checkpointMode: { nested: 1 } },
    ]) {
      const postRes = WalPostPreprocessSchema.safeParse(badPost);
      expect(postRes.success).toBe(false);
      if (!postRes.success) {
        expect(postRes.error.message).not.toMatch(/received symbol/i);
      }
    }
  });
});

describe("MCP Transport End-to-End (NativeSqliteAdapter — sqlite_reindex & sqlite_wal)", () => {
  let tmpDir: string;
  let dbPath: string;
  let adapter: NativeSqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (!client) {
      throw new Error("MCP client not initialized");
    }
    return extractToolPayload(await client.callTool({ name, arguments: args }));
  };

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-reindex-wal-"));
    dbPath = path.join(tmpDir, "test.db");
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });

    await adapter.executeWriteQuery(
      "CREATE TABLE test_orders (id INTEGER PRIMARY KEY, order_date TEXT COLLATE NOCASE)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_orders_date ON test_orders(order_date)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO test_orders VALUES (1, '2026-01-01')",
    );
    await adapter.executeWriteQuery(
      'CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, v TEXT)',
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE test_without_rowid (k TEXT PRIMARY KEY, v INT) WITHOUT ROWID",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW test_view AS SELECT id FROM test_orders",
    );
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS mem_aux");
    await adapter.rawQuery(
      "CREATE TABLE mem_aux.aux_tbl (id INTEGER PRIMARY KEY)",
    );

    mcpServer = new McpServer({ name: "test-admin-part13", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client?.close();
    await mcpServer?.close();
    if (adapter?.isConnected()) {
      await adapter.disconnect();
    }
    client = undefined;
    mcpServer = undefined;
    adapter = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exposes strict tools/list schemas with all parameters, descriptions, and enums", async () => {
    if (!client) throw new Error("MCP client not initialized");
    const listed = await client.listTools();
    const reindexTool = listed.tools.find((t) => t.name === "sqlite_reindex");
    const walTool = listed.tools.find((t) => t.name === "sqlite_wal");

    expect(reindexTool).toBeDefined();
    expect(reindexTool?.inputSchema.additionalProperties).toBe(false);
    expect(reindexTool?.inputSchema.required).toBeUndefined();
    expect(
      Object.keys(reindexTool?.inputSchema.properties ?? {}).length,
    ).toBeGreaterThanOrEqual(12);

    expect(walTool).toBeDefined();
    expect(walTool?.inputSchema.additionalProperties).toBe(false);
    expect(walTool?.inputSchema.required).toBeUndefined();
    const walProps = walTool?.inputSchema.properties as
      | Record<string, Record<string, unknown>>
      | undefined;
    expect(walProps?.["action"]?.["enum"]).toEqual([
      "status",
      "enable",
      "disable",
      "checkpoint",
    ]);
    expect(walProps?.["checkpointMode"]?.["enum"]).toEqual([
      "PASSIVE",
      "FULL",
      "RESTART",
      "TRUNCATE",
    ]);
    expect(walProps?.["checkpointMode"]?.["default"]).toBeUndefined();
  });

  it("executes sqlite_reindex happy paths and structured errors over MCP", async () => {
    expect(await callMcp("sqlite_reindex", {})).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(
      await callMcp("sqlite_reindex", { target: "test_orders" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "test_orders"' });
    expect(
      await callMcp("sqlite_reindex", { target: "idx_orders_date" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "idx_orders_date"' });
    expect(
      await callMcp("sqlite_reindex", { target: "dot.test" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "dot.test"' });
    expect(
      await callMcp("sqlite_reindex", { target: "test_without_rowid" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "test_view" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "sqlite_master" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_reindex", { target: "test_orders", schema: "main" }),
    ).toMatchObject({
      success: true,
      sql: 'REINDEX "main"."test_orders"',
    });
    expect(
      await callMcp("sqlite_reindex", { collation: "NOCASE" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "NOCASE"' });
    expect(
      await callMcp("sqlite_reindex", { target: null, schema: null }),
    ).toMatchObject({ success: true, sql: "REINDEX" });
    expect(
      await callMcp("sqlite_reindex", { target: "test_orders", table: "" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "test_orders"' });

    // Direct MCP gating: blank canonical override, swapped (schema, target), outer-quoted splitting
    expect(
      await callMcp("sqlite_reindex", { target: "", table: "test_orders" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: "",
        db: "main",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "main",
        schema: "test_orders",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceName: "test_orders",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", { target: '"main.test_orders"' }),
    ).toMatchObject({
      success: false,
      code: "RESOURCE_NOT_FOUND",
      category: "resource",
    });

    // Structured handler errors (including recoverable: false on empty target)
    expect(await callMcp("sqlite_reindex", { target: "" })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(await callMcp("sqlite_reindex", { schema: "main" })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", { target: "nonexistent_table" }),
    ).toMatchObject({
      success: false,
      code: "RESOURCE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceName: "nonexistent_table",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: "nonexistent_db",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceName: "nonexistent_db",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: "a'b",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: "a'b",
      }),
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "test_orders",
        schema: '""',
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      suggestion: expect.stringMatching(/schema/i),
    });
    expect(
      await callMcp("sqlite_reindex", { target: "main." }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_reindex", { unknownParam: true }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  });

  it("executes sqlite_wal happy paths, aliases, lifecycle transitions, and structured errors over MCP", async () => {
    expect(
      await callMcp("sqlite_wal", { action: "status" }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        database: '"main"',
      }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: "main",
        db: "",
      }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: null,
        operation: "status",
        db: "main",
      }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "temp" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "mem_aux" }),
    ).toMatchObject({ success: true, journalMode: "memory" });

    expect(
      await callMcp("sqlite_wal", { action: "checkpoint" }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: "FULL",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        mode: "TRUNCATE",
        alias: "main",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: null,
        schema: null,
      }),
    ).toMatchObject({ success: true });

    // Direct MCP gating rejects Code-Mode-only enum case/whitespace/quotes, snake_case, blank canonical, and mode-as-schema fallback
    for (const directBad of [
      { action: "  STATUS  ", database: '"main"' },
      { action: '"status"' },
      { action: "checkpoint", mode: "truncate", alias: "main" },
      { action: "checkpoint", checkpoint_mode: "PASSIVE" },
      { action: "checkpoint", mode: "mem_aux" },
      { action: "status", schema: "", db: "main" },
    ]) {
      expect(await callMcp("sqlite_wal", directBad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    }

    // Transition WAL -> DELETE -> WAL
    expect(
      await callMcp("sqlite_wal", { action: "disable" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        schema: "main",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", { action: "checkpoint" }),
    ).toMatchObject({
      success: true,
      message: expect.stringMatching(/skipped/i),
    });
    expect(
      await callMcp("sqlite_wal", { action: "enable" }),
    ).toMatchObject({ success: true, journalMode: "wal" });

    // Error paths
    expect(
      await callMcp("sqlite_wal", { action: "enable", schema: "mem_aux" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: "missing_db",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      details: expect.objectContaining({
        resourceName: "missing_db",
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: "a'b",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: "a'b",
      }),
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: '""' }),
    ).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
      suggestion: expect.stringMatching(/schema/i),
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", schema: "main." }),
    ).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });
    // Missing required action now reaches WalValidationSchema and returns recoverable: false
    expect(await callMcp("sqlite_wal", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(await callMcp("sqlite_wal", { action: null })).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(
      await callMcp("sqlite_wal", { action: "invalid_action" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callMcp("sqlite_wal", { action: "status", unknownParam: true }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  });

  it("hardens wal handler fallback against dirty Maps and prototype-inherited objects while preserving attached-DB positional fallback", async () => {
    if (!adapter) throw new Error("Adapter not initialized");
    const tools = adapter.getToolDefinitions();
    const walTool = tools.find((t) => t.name === "sqlite_wal");
    expect(walTool).toBeDefined();
    if (!walTool) return;

    const ctx = { timestamp: new Date(), requestId: "req-1" };
    const cmCtx = { timestamp: new Date(), requestId: "req-cm", isCodeMode: true };

    // Direct MCP rejects attached-DB mode fallback literally
    const directModeErr = await walTool.handler(
      { action: "checkpoint", mode: "mem_aux" },
      ctx,
    );
    expect(directModeErr).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });

    // Code Mode retains positional mode -> attached DB fallback (even with blank canonical checkpointMode)
    const attResult = await walTool.handler(
      { action: "checkpoint", mode: "mem_aux" },
      cmCtx,
    );
    expect(attResult).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/mem_aux.*memory/i),
    });
    const attBlankCanonResult = await walTool.handler(
      { action: "checkpoint", checkpointMode: "", mode: "mem_aux" },
      cmCtx,
    );
    expect(attBlankCanonResult).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      error: expect.stringMatching(/mem_aux.*memory/i),
    });

    // Non-enumerable constructor/prototype and cycles must fail cleanly in both modes
    const nonEnumCtorWal = { action: "status" };
    Object.defineProperty(nonEnumCtorWal, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicWal: Record<string, unknown> = { action: "status" };
    cyclicWal["self"] = cyclicWal;
    const sparseWalHandlerArr: unknown[] = [];
    sparseWalHandlerArr[1] = "status";
    for (const badHandlerInput of [
      nonEnumCtorWal,
      cyclicWal,
      new Uint8Array([1, 2]),
      new DataView(new ArrayBuffer(8)),
      new Date(),
      Symbol("sym_wal"),
      42n,
      () => "status",
      sparseWalHandlerArr,
      { action: { nested: 1 } },
      { action: "status", schema: { nested: 1 } },
      { action: "checkpoint", checkpointMode: { nested: 1 } },
      null,
    ]) {
      const directWalErr = await walTool.handler(badHandlerInput, ctx);
      expect(directWalErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(JSON.stringify(directWalErr)).not.toMatch(/received symbol/i);

      const cmWalErr = await walTool.handler(badHandlerInput, cmCtx);
      expect(cmWalErr).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(JSON.stringify(cmWalErr)).not.toMatch(/received symbol/i);
    }

    const reindexTool = tools.find((t) => t.name === "sqlite_reindex");
    expect(reindexTool).toBeDefined();
    if (reindexTool) {
      const nonEnumCtorReindex = { target: "test_orders" };
      Object.defineProperty(nonEnumCtorReindex, "constructor", {
        value: "polluted",
        enumerable: false,
        configurable: true,
        writable: true,
      });
      const cyclicReindex: Record<string, unknown> = { target: "test_orders" };
      cyclicReindex["self"] = cyclicReindex;
      const sparseReindexHandlerArr: unknown[] = [];
      sparseReindexHandlerArr[1] = "test_orders";
      for (const badReindexInput of [
        nonEnumCtorReindex,
        cyclicReindex,
        new Uint8Array([1, 2]),
        new DataView(new ArrayBuffer(8)),
        new Date(),
        Symbol("sym_reindex"),
        42n,
        () => "test_orders",
        sparseReindexHandlerArr,
        { target: { nested: 1 } },
        { schema: { nested: 1 } },
        null,
      ]) {
        const directReindexErr = await reindexTool.handler(badReindexInput, ctx);
        expect(directReindexErr).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(directReindexErr)).not.toMatch(/received symbol/i);

        const cmReindexErr = await reindexTool.handler(badReindexInput, cmCtx);
        expect(cmReindexErr).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(cmReindexErr)).not.toMatch(/received symbol/i);
      }
    }

    // Dirty Map must not pass via Object.fromEntries stripping
    const dirtyMap = Object.assign(
      new Map([
        ["action", "status"],
        ["schema", "main"],
      ]),
      { extra: 1 },
    );
    expect(await walTool.handler(dirtyMap, ctx)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });

    // Prototype-inherited object must not pass
    const inherited = Object.create({ action: "status" }) as unknown;
    expect(await walTool.handler(inherited, ctx)).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });

    // Dirty mode array must not rewrite into schema
    const dirtyModeArr = Object.assign(["mem_aux"], { extra: 1 });
    expect(
      await walTool.handler(
        { action: "checkpoint", mode: dirtyModeArr },
        ctx,
      ),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      recoverable: false,
    });
  });

  it("supports Code Mode api.admin.reindex/wal and enforces wrapReadonlyGuards", async () => {
    if (!adapter) throw new Error("Adapter not initialized");
    const allTools = adapter.getToolDefinitions();
    const context = { timestamp: new Date(), requestId: "cm-test" };
    const api = createSqliteApi(allTools, context);

    expect(await api.admin.reindex()).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(await api.admin.reindex("test_orders")).toMatchObject({
      success: true,
      sql: 'REINDEX "test_orders"',
    });
    expect(await api.admin.reindex(null)).toMatchObject({
      success: true,
      sql: "REINDEX",
    });
    expect(
      await api.admin.reindex({ target: "main", schema: "test_orders" }),
    ).toMatchObject({
      success: true,
      sql: 'REINDEX "main"."test_orders"',
    });
    expect(
      await api.admin.reindex({ target: '"main.test_orders"' }),
    ).toMatchObject({
      success: true,
      sql: 'REINDEX "main"."test_orders"',
    });
    expect(await api.admin.wal("status")).toMatchObject({
      success: true,
      journalMode: "wal",
    });
    expect(
      await api.admin.wal({
        action: "checkpoint",
        checkpoint_mode: "truncate",
        schema: "",
        db: "main",
      }),
    ).toMatchObject({
      success: true,
      journalMode: "wal",
    });

    const bindings = api.createSandboxBindings();
    wrapReadonlyGuards(api, allTools, bindings, adapter);
    const adminApi = bindings["admin"] as {
      reindex: (...args: unknown[]) => Promise<unknown>;
      wal: (...args: unknown[]) => Promise<unknown>;
    };

    expect(await adminApi.wal("status")).toMatchObject({
      success: true,
      journalMode: "wal",
    });
    expect(await adminApi.wal("  STATUS  ")).toMatchObject({
      success: true,
      journalMode: "wal",
    });
    expect(
      await adminApi.wal(new Map([["action", "status"]])),
    ).toMatchObject({
      success: true,
      journalMode: "wal",
    });
    expect(await adminApi.wal("enable")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.wal("disable")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.wal("checkpoint")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(
      await adminApi.wal({ action: "checkpoint", checkpoint_mode: "PASSIVE" }),
    ).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(
      await adminApi.wal(new Map([["action", "checkpoint"]])),
    ).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
    expect(await adminApi.reindex("test_orders")).toMatchObject({
      success: false,
      error: expect.stringMatching(/read-?only/i),
    });
  });
});

describe("MCP Transport End-to-End (WASM SqliteAdapter — sqlite_reindex & sqlite_wal)", () => {
  let adapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (!client) {
      throw new Error("WASM MCP client not initialized");
    }
    return extractToolPayload(await client.callTool({ name, arguments: args }));
  };

  beforeEach(async () => {
    adapter = new SqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE wasm_items (id INTEGER PRIMARY KEY, label TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wasm_label ON wasm_items(label)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wasm_items VALUES (1, 'alpha')",
    );

    mcpServer = new McpServer({ name: "test-wasm-part13", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-wasm-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client?.close();
    await mcpServer?.close();
    await adapter?.disconnect();
    client = undefined;
    mcpServer = undefined;
    adapter = undefined;
  });

  it("handles sqlite_reindex and sqlite_wal cleanly on WASM :memory: over MCP", async () => {
    if (!client) throw new Error("WASM MCP client not initialized");
    const listed = await client.listTools();
    const reindexTool = listed.tools.find((t) => t.name === "sqlite_reindex");
    const walTool = listed.tools.find((t) => t.name === "sqlite_wal");
    expect(reindexTool?.inputSchema.additionalProperties).toBe(false);
    expect(reindexTool?.inputSchema.required).toBeUndefined();
    expect(walTool?.inputSchema.additionalProperties).toBe(false);
    expect(walTool?.inputSchema.required).toBeUndefined();
    expect(
      await callMcp("sqlite_reindex", { target: "wasm_items" }),
    ).toMatchObject({ success: true, sql: 'REINDEX "wasm_items"' });
    expect(
      await callMcp("sqlite_reindex", { schema: "main" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    expect(
      await callMcp("sqlite_wal", { action: "status" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "enable" }),
    ).toMatchObject({ success: true, journalMode: "wal" });
    expect(
      await callMcp("sqlite_wal", {
        action: "checkpoint",
        checkpointMode: "PASSIVE",
      }),
    ).toMatchObject({ success: true });
    expect(
      await callMcp("sqlite_wal", { action: "disable" }),
    ).toMatchObject({ success: true, journalMode: "delete" });
    expect(
      await callMcp("sqlite_wal", { action: "enable", schema: "temp" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(await callMcp("sqlite_wal", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
      recoverable: false,
    });
    expect(
      await callMcp("sqlite_reindex", {
        target: "wasm_items",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });
    expect(
      await callMcp("sqlite_wal", {
        action: "status",
        schema: 'a"b',
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      category: "resource",
      details: expect.objectContaining({
        resourceType: "database",
        resourceName: 'a"b',
      }),
    });

    // Verify WASM handler parity for disallowed primitives, non-plain objects, and zero "received symbol" leaks
    if (adapter) {
      const wasmTools = adapter.getToolDefinitions();
      const wasmReindex = wasmTools.find((t) => t.name === "sqlite_reindex");
      const wasmWal = wasmTools.find((t) => t.name === "sqlite_wal");
      expect(wasmReindex).toBeDefined();
      expect(wasmWal).toBeDefined();
      const wasmCtx = { timestamp: new Date(), requestId: "wasm-direct" };
      const wasmCmCtx = {
        timestamp: new Date(),
        requestId: "wasm-cm",
        isCodeMode: true,
      };
      for (const bad of [
        Symbol("wasm_sym"),
        new Date(),
        new Uint8Array([1, 2]),
        42n,
        null,
      ]) {
        if (wasmReindex) {
          const dErr = await wasmReindex.handler(bad, wasmCtx);
          expect(dErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
          expect(JSON.stringify(dErr)).not.toMatch(/received symbol/i);

          const cErr = await wasmReindex.handler(bad, wasmCmCtx);
          expect(cErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
          expect(JSON.stringify(cErr)).not.toMatch(/received symbol/i);
        }
        if (wasmWal) {
          const dErr = await wasmWal.handler(bad, wasmCtx);
          expect(dErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
          expect(JSON.stringify(dErr)).not.toMatch(/received symbol/i);

          const cErr = await wasmWal.handler(bad, wasmCmCtx);
          expect(cErr).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
            recoverable: false,
          });
          expect(JSON.stringify(cErr)).not.toMatch(/received symbol/i);
        }
      }
      if (wasmReindex && wasmWal) {
        const cmNestedReindex = await wasmReindex.handler(
          { target: { nested: 1 } },
          wasmCmCtx,
        );
        expect(cmNestedReindex).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(cmNestedReindex)).not.toMatch(/received symbol/i);

        const cmNestedWal = await wasmWal.handler(
          { action: { nested: 1 } },
          wasmCmCtx,
        );
        expect(cmNestedWal).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
        });
        expect(JSON.stringify(cmNestedWal)).not.toMatch(/received symbol/i);
      }
    }
  });
});

describe("Reindex & WAL Conflicting Aliases, Positional Overrides, and Native/WASM Parity", () => {
  let tmpDir: string;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeServer: McpServer | undefined;
  let wasmServer: McpServer | undefined;
  let nativeClient: Client | undefined;
  let wasmClient: Client | undefined;

  const callJson = async (
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-reindex-wal-conf-"));
    const dbPath = path.join(tmpDir, "test.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", connectionString: dbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE test_orders (id INTEGER PRIMARY KEY, status TEXT)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON test_orders(status)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE test_users (id INTEGER PRIMARY KEY, email TEXT)",
    );

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE test_orders (id INTEGER PRIMARY KEY, status TEXT)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE INDEX idx_orders_status ON test_orders(status)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE test_users (id INTEGER PRIMARY KEY, email TEXT)",
    );

    const filterConfig = {
      raw: "admin",
      rules: [],
      enabledGroups: new Set(["admin"] as const),
      excludedTools: new Set<string>(),
      includedTools: new Set<string>(),
    };

    nativeServer = new McpServer({ name: "conf-native", version: "1.0.0" });
    applyErrorPatch(nativeServer);
    nativeAdapter.registerTools(nativeServer, filterConfig);
    const [nClientT, nServerT] = InMemoryTransport.createLinkedPair();
    nativeClient = new Client({ name: "conf-native-client", version: "1.0.0" });
    await nativeServer.connect(nServerT);
    await nativeClient.connect(nClientT);

    wasmServer = new McpServer({ name: "conf-wasm", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, filterConfig);
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    wasmClient = new Client({ name: "conf-wasm-client", version: "1.0.0" });
    await wasmServer.connect(wServerT);
    await wasmClient.connect(wClientT);
  });

  afterEach(async () => {
    clearToolScopes();
    await nativeClient?.close();
    await wasmClient?.close();
    await nativeServer?.close();
    await wasmServer?.close();
    if (nativeAdapter?.isConnected()) {
      await nativeAdapter.disconnect();
    }
    if (wasmAdapter?.isConnected()) {
      await wasmAdapter.disconnect();
    }
    nativeClient = undefined;
    wasmClient = undefined;
    nativeServer = undefined;
    wasmServer = undefined;
    nativeAdapter = undefined;
    wasmAdapter = undefined;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects conflicting aliases in Direct MCP & Code Mode schemas while deduplicating equivalent aliases", () => {
    // Matching trimmed Direct MCP aliases deduplicate cleanly
    expect(
      ReindexValidationSchema.parse({
        target: "  test_orders  ",
        table: "test_orders",
        schema: "  main  ",
        db: "main",
      }),
    ).toEqual({ target: "test_orders", schema: "main" });
    expect(
      WalValidationSchema.parse({
        action: "status",
        operation: "status",
        schema: "  main  ",
        database: "main",
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
      schema: "main",
    });
    expect(
      WalValidationSchema.parse({
        action: "checkpoint",
        checkpointMode: "FULL",
        mode: "FULL",
      }),
    ).toEqual({ action: "checkpoint", checkpointMode: "FULL" });

    // Matching Code Mode normalized aliases deduplicate cleanly
    expect(
      ReindexCodeModeValidationSchema.parse({
        target: ["test_orders"],
        table_name: "  test_orders  ",
        schema: new Set(["  main  "]),
        db: "main",
      }),
    ).toEqual({ target: "test_orders", schema: "main" });
    expect(
      WalCodeModeValidationSchema.parse({
        action: "  STATUS  ",
        operation: '"status"',
        schema: ["  main  "],
        alias: "main",
      }),
    ).toEqual({
      action: "status",
      checkpointMode: "PASSIVE",
      schema: "main",
    });
    expect(
      WalCodeModeValidationSchema.parse({
        action: "checkpoint",
        checkpointMode: "FULL",
        checkpoint_mode: "full",
        mode: '"FULL"',
      }),
    ).toEqual({ action: "checkpoint", checkpointMode: "FULL" });

    // Direct MCP rejects literal quote mismatch that Code Mode normalizes cleanly
    expect(
      WalValidationSchema.safeParse({
        action: "status",
        operation: '"status"',
      }).success,
    ).toBe(false);

    const directReindexConflicts: Record<string, unknown>[] = [
      { target: "test_orders", table: "test_users" },
      { table: "test_orders", index: "idx_orders_status" },
      { target: "test_orders", table: '""' },
      { target: "test_orders", schema: "main", db: "temp" },
      { target: "test_orders", database: "main", alias: "temp" },
      { target: "test_orders", schema: "main", db: '""' },
    ];
    for (const bad of directReindexConflicts) {
      expect(ReindexValidationSchema.safeParse(bad).success).toBe(false);
      expect(ReindexCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    const directWalConflicts: Record<string, unknown>[] = [
      { action: "status", operation: "enable" },
      { action: "checkpoint", checkpointMode: "PASSIVE", mode: "TRUNCATE" },
      { action: "checkpoint", checkpointMode: "PASSIVE", mode: '""' },
      { action: "status", checkpointMode: "PASSIVE", mode: "FULL" },
      { action: "status", schema: "main", db: "temp" },
      { action: "status", database: "main", alias: "temp" },
      { action: "status", schema: "main", db: '""' },
    ];
    for (const bad of directWalConflicts) {
      expect(WalValidationSchema.safeParse(bad).success).toBe(false);
      expect(WalCodeModeValidationSchema.safeParse(bad).success).toBe(false);
    }

    // Code Mode snake_case and tuple conflicts fail cleanly
    for (const badCmReindex of [
      { target: "test_orders", table_name: "test_users" },
      { target: "test_orders", index_name: "idx_orders_status" },
      { table: "test_orders", table_name: "test_users" },
      ["test_orders", { target: "test_users" }],
      ["test_orders", { table: "test_users" }],
      ["main", { schema: "temp", table: "test_orders" }],
      ["main", { schema: "temp" }],
      ["test_orders", { schema: "main", target: "test_users" }],
    ]) {
      expect(
        ReindexCodeModeValidationSchema.safeParse(badCmReindex).success,
      ).toBe(false);
    }
    for (const badCmWal of [
      { action: "checkpoint", checkpointMode: "PASSIVE", checkpoint_mode: "TRUNCATE" },
      { action: "checkpoint", mode: "FULL", checkpoint_mode: "TRUNCATE" },
      ["status", { action: "enable" }],
      ["checkpoint", { action: "status" }],
      ["checkpoint", "FULL", { mode: "TRUNCATE" }],
      ["FULL", "checkpoint", { checkpointMode: "PASSIVE" }],
      ["main", "checkpoint", { schema: "temp" }],
    ]) {
      expect(WalCodeModeValidationSchema.safeParse(badCmWal).success).toBe(
        false,
      );
    }

    // Matching Code Mode tuples succeed cleanly
    expect(
      ReindexCodeModeValidationSchema.parse([
        "test_orders",
        { target: "  test_orders  " },
      ]),
    ).toEqual({ target: "test_orders" });
    expect(
      ReindexCodeModeValidationSchema.parse([
        "main",
        { schema: "main", table: "test_orders" },
      ]),
    ).toEqual({ target: "test_orders", schema: "main" });
    expect(
      WalCodeModeValidationSchema.parse([
        "checkpoint",
        "FULL",
        { checkpoint_mode: "full", schema: "main" },
      ]),
    ).toEqual({
      action: "checkpoint",
      checkpointMode: "FULL",
      schema: "main",
    });
  });

  it("enforces Native & WASM MCP Direct and Code Mode parity for conflicting aliases and positional+options overrides", async () => {
    if (!nativeClient || !wasmClient || !nativeAdapter || !wasmAdapter) {
      throw new Error("Test fixtures not initialized");
    }

    const directReindexConflicts: Record<string, unknown>[] = [
      { target: "test_orders", table: "test_users" },
      { table: "test_orders", index: "idx_orders_status" },
      { target: "test_orders", schema: "main", db: "temp" },
      { target: "test_orders", table: '""' },
    ];
    const directWalConflicts: Record<string, unknown>[] = [
      { action: "status", operation: "enable" },
      { action: "checkpoint", checkpointMode: "PASSIVE", mode: "TRUNCATE" },
      { action: "status", schema: "main", db: "temp" },
      { action: "checkpoint", checkpointMode: "PASSIVE", mode: '""' },
    ];

    for (const client of [nativeClient, wasmClient]) {
      for (const bad of directReindexConflicts) {
        expect(await callJson(client, "sqlite_reindex", bad)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }
      for (const bad of directWalConflicts) {
        expect(await callJson(client, "sqlite_wal", bad)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
      }
      expect(
        await callJson(client, "sqlite_reindex", {
          target: "  test_orders  ",
          table: "test_orders",
          schema: "  main  ",
          db: "main",
        }),
      ).toMatchObject({ success: true, sql: 'REINDEX "main"."test_orders"' });
      expect(
        await callJson(client, "sqlite_wal", {
          action: "status",
          operation: "status",
          schema: "  main  ",
          db: "main",
        }),
      ).toMatchObject({ success: true });
    }

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools, {
        timestamp: new Date(),
        requestId: "cm-parity",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const reindexFn = admin["reindex"];
      const walFn = admin["wal"];
      if (!reindexFn || !walFn) {
        throw new Error("Missing admin.reindex or admin.wal");
      }

      for (const badArgs of [
        ["test_orders", { target: "test_users" }],
        ["test_orders", { table: "test_users" }],
        ["test_orders", { target: "test_users", schema: "main" }],
        ["main", { schema: "temp", table: "test_orders" }],
        ["main", "test_orders", { schema: "temp" }],
        ["main", "test_orders", { target: "test_users" }],
        ["main", "test_orders", { table_name: "test_users" }],
        [{ target: "test_orders", schema: "main" }, "temp"],
        [{ target: "test_orders", table_name: "test_users" }],
        [{ tableName: "test_orders", table_name: "test_users" }],
        [{ target: "test_orders", index_name: "idx_orders_status" }],
      ]) {
        expect(await reindexFn(...badArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      for (const badArgs of [
        ["enable", { action: "status" }],
        [{ action: "status" }, "enable"],
        ["status", { operation: "enable" }],
        ["main", { action: "status", schema: "temp" }],
        ["TRUNCATE", { action: "checkpoint", mode: "PASSIVE" }],
        ["checkpoint", "FULL", { checkpointMode: "TRUNCATE" }],
        ["checkpoint", "FULL", { checkpoint_mode: "TRUNCATE" }],
        ["checkpoint", "FULL", { mode: "TRUNCATE" }],
        ["status", "main", { schema: "temp" }],
        ["status", "main", { db: "temp" }],
        ["PASSIVE", "main", "checkpoint", { action: "status" }],
        [{ action: "checkpoint", checkpointMode: "PASSIVE", checkpoint_mode: "TRUNCATE" }],
      ]) {
        expect(await walFn(...badArgs)).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
        });
      }

      // Matching Code Mode positional+options succeed cleanly
      expect(
        await reindexFn("main", "test_orders", {
          db: "main",
          table_name: "test_orders",
        }),
      ).toMatchObject({ success: true, sql: 'REINDEX "main"."test_orders"' });
      expect(
        await reindexFn("main", { schema: "main", table: "test_orders" }),
      ).toMatchObject({ success: true, sql: 'REINDEX "main"."test_orders"' });
      expect(
        await walFn("main", { action: "status", schema: "main" }),
      ).toMatchObject({ success: true });
      expect(
        await walFn("TRUNCATE", { action: "checkpoint", mode: "truncate" }),
      ).toMatchObject({ success: true });
      expect(
        await walFn("checkpoint", "FULL", { checkpoint_mode: "full" }),
      ).toMatchObject({ success: true });

      // Readonly guard blocks conflicting wal positional+options
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roWal = (
        roBindings["admin"] as Record<
          string,
          (...args: unknown[]) => Promise<Record<string, unknown>>
        >
      )["wal"];
      expect(await roWal?.("status", { action: "enable" })).toMatchObject({
        success: false,
        code: "CODEMODE_READONLY_VIOLATION",
      });
    }
  });
});
