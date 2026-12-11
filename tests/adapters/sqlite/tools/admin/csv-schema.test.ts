/**
 * Dual-schema, security hardening, MCP InMemoryTransport wire parity, and
 * Native/WASM/Code Mode tests for `sqlite_create_csv_table` and
 * `sqlite_analyze_csv_schema`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import {
  AnalyzeCsvSchemaCodeModeValidationSchema,
  AnalyzeCsvSchemaDirectPostPreprocessSchema,
  AnalyzeCsvSchemaPostPreprocessSchema,
  AnalyzeCsvSchemaSchema,
  AnalyzeCsvSchemaValidationSchema,
  CreateCsvTableCodeModeValidationSchema,
  CreateCsvTableDirectPostPreprocessSchema,
  CreateCsvTablePostPreprocessSchema,
  CreateCsvTableSchema,
  CreateCsvTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual.js";
import { isBlankCsvFieldValue } from "../../../../../src/adapters/sqlite/schemas/virtual/csv-fields.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import type { RequestContext } from "../../../../../src/types/index.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  tableName = "users_csv";
  filePath = "/data/users.csv";
}

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    throw new Error("Expected MCP callTool result with content array");
  }
  const first: unknown = result["content"][0];
  const rawText =
    isRecord(first) && typeof first["text"] === "string" ? first["text"] : "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
    rawText,
  );
  const jsonText = match?.[1] ?? rawText;
  const parsed: unknown = JSON.parse(jsonText);
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response");
  }
  return parsed;
}

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  name: string,
  allowedIoRoots?: string[],
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({ name, version: "1.0.0" });
  applyErrorPatch(mcpServer);
  const origGetAllowedIoRoots = adapter.getAllowedIoRoots.bind(adapter);
  if (allowedIoRoots !== undefined) {
    adapter.getAllowedIoRoots = () => allowedIoRoots;
  }
  adapter.registerTools(mcpServer, parseToolFilter("admin"));

  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    mcpServer,
    client,
    close: async () => {
      adapter.getAllowedIoRoots = origGetAllowedIoRoots;
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

function makeDirtyArray(values: unknown[]): unknown[] {
  return Object.assign([...values], { extra: "dirty" });
}

function makeDirtySet(values: unknown[]): Set<unknown> {
  return Object.assign(new Set(values), { extra: "dirty" });
}

function makeDirtyMap(entries: [unknown, unknown][]): Map<unknown, unknown> {
  return Object.assign(new Map(entries), { extra: "dirty" });
}

function makeOwnProtoObject(
  base: Record<string, unknown>,
): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  Object.defineProperty(obj, "__proto__", {
    value: { polluted: true },
    enumerable: true,
    configurable: true,
    writable: true,
  });
  return obj;
}

describe("CSV virtual table tools dual-schema contract & MCP integration", () => {
  let tmpDir: string;
  let dbPath: string;
  let sampleCsvPath: string;
  let sampleTsvPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-admin-part9-"));
    dbPath = path.join(tmpDir, "csv-test.db");
    sampleCsvPath = path.join(tmpDir, "users.csv");
    sampleTsvPath = path.join(tmpDir, "users.tsv");

    fs.writeFileSync(
      sampleCsvPath,
      ["id,name,score", "1,Alice,95.5", "2,Bob,88", "3,Charlie,72.25"].join(
        "\n",
      ),
      "utf8",
    );
    fs.writeFileSync(
      sampleTsvPath,
      ["id\tlabel\tactive", "10\talpha\ttrue", "20\tbeta\tfalse"].join("\n"),
      "utf8",
    );

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({
      type: "sqlite",
      filePath: dbPath,
      options: { csv: true },
    });

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports pure top-level strict ZodObjects with full JSON Schema types, bounds, and descriptions", () => {
    expect(CreateCsvTableSchema).toBeInstanceOf(z.ZodObject);
    expect(AnalyzeCsvSchemaSchema).toBeInstanceOf(z.ZodObject);
    expect(CreateCsvTableDirectPostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(AnalyzeCsvSchemaDirectPostPreprocessSchema).toBeInstanceOf(
      z.ZodObject,
    );
    expect(CreateCsvTablePostPreprocessSchema).toBeInstanceOf(z.ZodObject);
    expect(AnalyzeCsvSchemaPostPreprocessSchema).toBeInstanceOf(z.ZodObject);

    const createJson = z.toJSONSchema(CreateCsvTableSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(createJson["additionalProperties"]).toBe(false);
    expect(createJson["required"]).toBeUndefined();
    const createProps = createJson["properties"];
    expect(isRecord(createProps)).toBe(true);
    if (isRecord(createProps)) {
      expect(Object.keys(createProps)).toEqual([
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
        "filePath",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "delimiter",
        "sep",
        "separator",
      ]);
      for (const [key, prop] of Object.entries(createProps)) {
        expect(isRecord(prop)).toBe(true);
        if (isRecord(prop)) {
          expect(typeof prop["description"]).toBe("string");
          expect(String(prop["description"]).length).toBeGreaterThan(0);
          expect(prop["type"]).toBe(
            key === "header" || key === "hasHeader" ? "boolean" : "string",
          );
        }
      }
    }

    const analyzeJson = z.toJSONSchema(AnalyzeCsvSchemaSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(analyzeJson["additionalProperties"]).toBe(false);
    expect(analyzeJson["required"]).toBeUndefined();
    const analyzeProps = analyzeJson["properties"];
    expect(isRecord(analyzeProps)).toBe(true);
    if (isRecord(analyzeProps)) {
      expect(Object.keys(analyzeProps)).toEqual([
        "filePath",
        "filepath",
        "path",
        "file",
        "header",
        "hasHeader",
        "sampleRows",
        "sampleSize",
        "limit",
        "maxRows",
        "delimiter",
        "sep",
        "separator",
      ]);
      for (const [key, prop] of Object.entries(analyzeProps)) {
        expect(isRecord(prop)).toBe(true);
        if (isRecord(prop)) {
          expect(typeof prop["description"]).toBe("string");
          expect(String(prop["description"]).length).toBeGreaterThan(0);
          if (key === "header" || key === "hasHeader") {
            expect(prop["type"]).toBe("boolean");
          } else if (
            key === "sampleRows" ||
            key === "sampleSize" ||
            key === "limit" ||
            key === "maxRows"
          ) {
            expect(prop["type"]).toBe("integer");
            expect(prop["minimum"]).toBe(1);
            expect(prop["maximum"]).toBe(1000);
          } else {
            expect(prop["type"]).toBe("string");
          }
        }
      }
    }

    // Registration schemas accept nullish optional fields cleanly without mutating defaults prematurely
    expect(
      CreateCsvTableSchema.parse({
        tableName: null,
        schema: null,
        filePath: null,
        header: null,
        delimiter: null,
      }),
    ).toEqual({});
    expect(
      AnalyzeCsvSchemaSchema.parse({
        filePath: null,
        header: null,
        sampleRows: null,
        delimiter: null,
      }),
    ).toEqual({});
    expect(
      CreateCsvTableSchema.safeParse({ unknownParam: true }).success,
    ).toBe(false);
    expect(
      AnalyzeCsvSchemaSchema.safeParse({ unknownParam: true }).success,
    ).toBe(false);
    // Registration schemas enforce pure types without Code Mode boolean/number coercions
    expect(
      CreateCsvTableSchema.safeParse({ header: "yes" }).success,
    ).toBe(false);
    expect(
      CreateCsvTableSchema.safeParse({ hasHeader: 1 }).success,
    ).toBe(false);
    expect(
      AnalyzeCsvSchemaSchema.safeParse({ header: "no" }).success,
    ).toBe(false);
    expect(
      AnalyzeCsvSchemaSchema.safeParse({ sampleRows: "25" }).success,
    ).toBe(false);
  });

  it("validates Direct MCP literally and preserves Code Mode containers/coercions", () => {
    expect(
      CreateCsvTableValidationSchema.parse(
        CreateCsvTableSchema.parse({
          tableName: null,
          tbl: "users_csv",
          filePath: null,
          filepath: "/data/users.csv",
          header: null,
          hasHeader: false,
          delimiter: null,
          sep: ";",
          schema: null,
          database: "temp",
        }),
      ),
    ).toEqual({
      tableName: "users_csv",
      schema: "temp",
      filePath: "/data/users.csv",
      header: false,
      delimiter: ";",
    });

    expect(
      AnalyzeCsvSchemaValidationSchema.parse(
        AnalyzeCsvSchemaSchema.parse({
          filePath: null,
          file: "/data/users.csv",
          header: false,
          sampleRows: null,
          limit: 25,
          delimiter: "\t",
        }),
      ),
    ).toEqual({
      filePath: "/data/users.csv",
      header: false,
      sampleRows: 25,
      delimiter: "\t",
    });

    expect(
      CreateCsvTableValidationSchema.parse({
        tableName: "tsv_tbl",
        filePath: "/data/users.tsv",
        delimiter: "\t",
        sep: "",
      }),
    ).toEqual({
      tableName: "tsv_tbl",
      filePath: "/data/users.tsv",
      header: true,
      delimiter: "\t",
    });

    // Direct MCP rejects Code-Mode-only containers, snake_case, blank canonical overrides,
    // quote-wrapped paths/delimiters, tab-escape strings, and boolean/integer coercions
    const createCodeModeOnly: unknown[] = [
      ["users_csv", "/data/users.csv"],
      new Set(["/data/users.csv", "set_tbl", "off", ";", "temp"]),
      new Map<string, unknown>([
        ["tableName", "map_tbl"],
        ["filePath", "/data/users.csv"],
      ]),
      { table_name: "users_csv", filePath: "/data/users.csv" },
      { tableName: "users_csv", file_path: "/data/users.csv" },
      { tableName: "users_csv", filePath: "/data/users.csv", has_header: false },
      { tableName: "", table: "users_csv", filePath: "/data/users.csv" },
      { tableName: "   ", table: "users_csv", filePath: "/data/users.csv" },
      { tableName: "users_csv", filePath: "", path: "/data/users.csv" },
      { tableName: "users_csv", filePath: "   ", path: "/data/users.csv" },
      { tableName: "users_csv", filePath: "/data/users.csv", schema: "", db: "temp" },
      { tableName: "users_csv", filePath: "/data/users.csv", schema: "   ", db: "temp" },
      { tableName: "users_csv", filePath: "/data/users.csv", delimiter: "", sep: ";" },
      { tableName: "users_csv", filePath: "/data/users.csv", delimiter: "   ", sep: ";" },
      { tableName: "users_csv", filePath: "/data/users.csv", db: "" },
      { tableName: ["users_csv"], filePath: "/data/users.csv" },
      { tableName: "users_csv", filePath: "/data/users.csv", header: "no" },
      { tableName: "users_csv", filePath: "/data/users.csv", header: 1n },
      { tableName: "users_csv", filePath: "/data/users.csv", delimiter: '";"' },
      { tableName: "users_csv", filePath: "/data/users.csv", delimiter: "\\t" },
    ];
    for (const cmOnly of createCodeModeOnly) {
      expect(CreateCsvTableValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
    }

    const analyzeCodeModeOnly: unknown[] = [
      ["/data/users.csv", "yes", 2, ";"],
      new Set(["/data/users.csv"]),
      new Map<string, unknown>([["filePath", "/data/users.csv"]]),
      { file_path: "/data/users.csv" },
      { filePath: "/data/users.csv", sample_rows: 10 },
      { filePath: "/data/users.csv", has_header: true },
      { filePath: "", file: "/data/users.csv" },
      { filePath: "   ", file: "/data/users.csv" },
      { filePath: "/data/users.csv", delimiter: "", sep: ";" },
      { filePath: "/data/users.csv", delimiter: "   ", sep: ";" },
      { filePath: ["/data/users.csv"] },
      { filePath: "/data/users.csv", header: "no" },
      { filePath: "/data/users.csv", sampleRows: "25" },
      { filePath: "/data/users.csv", sampleRows: 5n },
      { filePath: "/data/users.csv", delimiter: '";"' },
      { filePath: "/data/users.csv", delimiter: "\\t" },
    ];
    for (const cmOnly of analyzeCodeModeOnly) {
      expect(AnalyzeCsvSchemaValidationSchema.safeParse(cmOnly).success).toBe(
        false,
      );
    }

    // Code Mode retains container unwrapping, quote stripping, snake_case, and coercions
    expect(
      CreateCsvTableCodeModeValidationSchema.parse({
        tableName: null,
        tbl: "users_csv",
        filePath: null,
        filepath: '"/data/users.csv"',
        header: null,
        hasHeader: false,
        delimiter: null,
        sep: '";"',
        schema: null,
        database: "temp",
      }),
    ).toEqual({
      tableName: "users_csv",
      schema: "temp",
      filePath: "/data/users.csv",
      header: false,
      delimiter: ";",
    });

    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse({
        filePath: null,
        file: "/data/users.csv",
        header: "no",
        sampleRows: null,
        limit: "25",
        delimiter: "\\t",
      }),
    ).toEqual({
      filePath: "/data/users.csv",
      header: false,
      sampleRows: 25,
      delimiter: "\t",
    });

    expect(
      CreateCsvTableCodeModeValidationSchema.parse(
        new Set(["/data/users.csv", "set_tbl", "off", ";", "temp"]),
      ),
    ).toEqual({
      tableName: "set_tbl",
      schema: "temp",
      filePath: "/data/users.csv",
      header: false,
      delimiter: ";",
    });

    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse([
        "/data/users.csv",
        "yes",
        2,
        ";",
      ]),
    ).toEqual({
      filePath: "/data/users.csv",
      header: true,
      sampleRows: 2,
      delimiter: ";",
    });

    expect(
      CreateCsvTableCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["table_name", "map_tbl"],
          ["file_path", "/data/users.csv"],
          ["has_header", "off"],
          ["separator", '","'],
        ]),
      ),
    ).toEqual({
      tableName: "map_tbl",
      filePath: "/data/users.csv",
      header: false,
      delimiter: ",",
    });

    // Matching aliases deduplicate cleanly in both Direct MCP and Code Mode
    expect(
      CreateCsvTableValidationSchema.parse({
        tableName: "  users_csv  ",
        table: "users_csv",
        schema: " temp ",
        db: "temp",
        filePath: " /data/users.csv ",
        path: "/data/users.csv",
        header: false,
        hasHeader: false,
        delimiter: ";",
        sep: ";",
      }),
    ).toEqual({
      tableName: "users_csv",
      schema: "temp",
      filePath: "/data/users.csv",
      header: false,
      delimiter: ";",
    });

    expect(
      AnalyzeCsvSchemaValidationSchema.parse({
        filePath: " /data/users.csv ",
        file: "/data/users.csv",
        header: true,
        hasHeader: true,
        sampleRows: 25,
        limit: 25,
        delimiter: "\t",
        separator: "\t",
      }),
    ).toEqual({
      filePath: "/data/users.csv",
      header: true,
      sampleRows: 25,
      delimiter: "\t",
    });

    expect(
      CreateCsvTableCodeModeValidationSchema.parse({
        tableName: ["  users_csv  "],
        table_name: "users_csv",
        schema: new Set(["  temp  "]),
        alias: "temp",
        filePath: '"/data/users.csv"',
        file_path: "/data/users.csv",
        header: "yes",
        has_header: 1n,
        delimiter: "\\t",
        sep: "\t",
      }),
    ).toEqual({
      tableName: "users_csv",
      schema: "temp",
      filePath: "/data/users.csv",
      header: true,
      delimiter: "\t",
    });

    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse({
        filePath: '"/data/users.csv"',
        file_path: ["/data/users.csv"],
        header: "no",
        has_header: 0n,
        sampleRows: "25",
        sample_rows: 25,
        delimiter: '"|"',
        sep: "|",
      }),
    ).toEqual({
      filePath: "/data/users.csv",
      header: false,
      sampleRows: 25,
      delimiter: "|",
    });

    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse([
        "/data/users.csv",
        { filePath: '"/data/users.csv"', header: "off" },
      ]),
    ).toEqual({
      filePath: "/data/users.csv",
      header: false,
      sampleRows: 100,
      delimiter: ",",
    });

    // Conflicting non-nullish aliases fail across both Direct MCP and Code Mode
    const createConflicts: unknown[] = [
      { tableName: "tbl_a", table: "tbl_b", filePath: "/data/u.csv" },
      { table: "tbl_a", tbl: "tbl_b", filePath: "/data/u.csv" },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        schema: "main",
        db: "temp",
      },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        database: "main",
        alias: "temp",
      },
      { tableName: "tbl_a", filePath: "/data/a.csv", path: "/data/b.csv" },
      { tableName: "tbl_a", filepath: "/data/a.csv", file: "/data/b.csv" },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        header: true,
        hasHeader: false,
      },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        delimiter: ",",
        sep: ";",
      },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        sep: ";",
        separator: "|",
      },
    ];
    for (const conflict of createConflicts) {
      expect(CreateCsvTableValidationSchema.safeParse(conflict).success).toBe(
        false,
      );
      expect(
        CreateCsvTableCodeModeValidationSchema.safeParse(conflict).success,
      ).toBe(false);
    }

    for (const cmCreateConflict of [
      { tableName: "tbl_a", table_name: "tbl_b", filePath: "/data/u.csv" },
      {
        tableName: "tbl_a",
        virtual_table: "tbl_b",
        filePath: "/data/u.csv",
      },
      { tableName: "tbl_a", filePath: "/data/a.csv", file_path: "/data/b.csv" },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        header: "yes",
        has_header: 0n,
      },
      {
        tableName: "tbl_a",
        filePath: "/data/u.csv",
        delimiter: '"|"',
        sep: "\\t",
      },
      ["/data/a.csv", { filePath: "/data/b.csv" }],
      [{ filePath: "/data/a.csv" }, "/data/b.csv"],
      ["tbl_a", { tableName: "tbl_b", filePath: "/data/a.csv" }],
      [{ tableName: "tbl_a", filePath: "/data/a.csv" }, "tbl_b"],
    ]) {
      expect(
        CreateCsvTableCodeModeValidationSchema.safeParse(cmCreateConflict)
          .success,
      ).toBe(false);
    }

    const analyzeConflicts: unknown[] = [
      { filePath: "/data/a.csv", file: "/data/b.csv" },
      { filepath: "/data/a.csv", path: "/data/b.csv" },
      { filePath: "/data/a.csv", header: false, hasHeader: true },
      { filePath: "/data/a.csv", sampleRows: 10, limit: 25 },
      { filePath: "/data/a.csv", sampleSize: 10, maxRows: 25 },
      { filePath: "/data/a.csv", delimiter: ",", sep: ";" },
      { filePath: "/data/a.csv", sep: "\t", separator: "|" },
    ];
    for (const conflict of analyzeConflicts) {
      expect(AnalyzeCsvSchemaValidationSchema.safeParse(conflict).success).toBe(
        false,
      );
      expect(
        AnalyzeCsvSchemaCodeModeValidationSchema.safeParse(conflict).success,
      ).toBe(false);
    }

    for (const cmAnalyzeConflict of [
      { filePath: "/data/a.csv", file_path: "/data/b.csv" },
      { filePath: "/data/a.csv", header: "yes", has_header: "no" },
      { filePath: "/data/a.csv", sampleRows: "10", sample_rows: 20 },
      { filePath: "/data/a.csv", sample_size: 10, max_rows: 20 },
      { filePath: "/data/a.csv", delimiter: '"|"', sep: "\\t" },
      ["/data/a.csv", { filePath: "/data/b.csv" }],
      [{ filePath: "/data/a.csv" }, "/data/b.csv"],
    ]) {
      expect(
        AnalyzeCsvSchemaCodeModeValidationSchema.safeParse(cmAnalyzeConflict)
          .success,
      ).toBe(false);
    }
  });

  it("rejects non-plain objects, dirty containers, Symbol/__proto__, blank fields, and out-of-range bounds", () => {
    const protoPayload = makeOwnProtoObject({
      tableName: "users_csv",
      filePath: "/data/users.csv",
    });
    const analyzeProto = makeOwnProtoObject({ filePath: "/data/users.csv" });
    const hiddenProtoCreate = {
      tableName: "users_csv",
      filePath: "/data/users.csv",
    };
    Object.defineProperty(hiddenProtoCreate, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenCtorCreate = {
      tableName: "users_csv",
      filePath: "/data/users.csv",
    };
    Object.defineProperty(hiddenCtorCreate, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenPrototypeCreate = {
      tableName: "users_csv",
      filePath: "/data/users.csv",
    };
    Object.defineProperty(hiddenPrototypeCreate, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenSymbolCreate = {
      tableName: "users_csv",
      filePath: "/data/users.csv",
    };
    Object.defineProperty(hiddenSymbolCreate, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });
    const hiddenProtoAnalyze = { filePath: "/data/users.csv" };
    Object.defineProperty(hiddenProtoAnalyze, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenCtorAnalyze = { filePath: "/data/users.csv" };
    Object.defineProperty(hiddenCtorAnalyze, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenPrototypeAnalyze = { filePath: "/data/users.csv" };
    Object.defineProperty(hiddenPrototypeAnalyze, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenSymbolAnalyze = { filePath: "/data/users.csv" };
    Object.defineProperty(hiddenSymbolAnalyze, Symbol("hidden"), {
      value: "polluted",
      enumerable: false,
    });
    const cyclicCreate: Record<string, unknown> = {
      tableName: "users_csv",
      filePath: "/data/users.csv",
    };
    cyclicCreate["self"] = cyclicCreate;
    const cyclicAnalyze: Record<string, unknown> = {
      filePath: "/data/users.csv",
    };
    cyclicAnalyze["self"] = cyclicAnalyze;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("filePath", cyclicMap);
    const inheritedCreate = Object.create({
      tableName: "users_csv",
      filePath: "/data/users.csv",
    }) as unknown;
    const inheritedAnalyze = Object.create({
      filePath: "/data/users.csv",
    }) as unknown;

    const invalidCreate: unknown[] = [
      undefined,
      null,
      42,
      "users_csv",
      true,
      {},
      [],
      new Set(),
      new Map(),
      new Date(),
      /csv/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      inheritedCreate,
      { tableName: "users_csv", filePath: "/data/users.csv", [Symbol("x")]: 1 },
      hiddenSymbolCreate,
      protoPayload,
      hiddenProtoCreate,
      { tableName: "users_csv", filePath: "/data/users.csv", constructor: "bad" },
      { tableName: "users_csv", filePath: "/data/users.csv", prototype: "bad" },
      hiddenCtorCreate,
      hiddenPrototypeCreate,
      cyclicCreate,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      [hiddenCtorCreate],
      new Set([hiddenPrototypeCreate]),
      new Map<string, unknown>([
        ["tableName", "users_csv"],
        ["filePath", hiddenCtorCreate],
      ]),
      makeDirtyArray(["users_csv", "/data/users.csv"]),
      makeDirtySet(["users_csv", "/data/users.csv"]),
      makeDirtyMap([
        ["tableName", "users_csv"],
        ["filePath", "/data/users.csv"],
      ]),
      { tableName: "t", filePath: "/data/u.csv", unknownParam: true },
      { tableName: () => "t", filePath: "/data/u.csv" },
      { tableName: "", filePath: "/data/u.csv" },
      { tableName: "t", filePath: "" },
      { tableName: "t", filePath: "/data/u.csv", header: "" },
      { tableName: "t", filePath: "/data/u.csv", header: "   " },
      { tableName: "t", filePath: "/data/u.csv", delimiter: "" },
      { tableName: "t", filePath: "/data/u.csv", delimiter: "   " },
      { tableName: "t", filePath: "/data/u.csv", delimiter: " " },
      { tableName: "t", filePath: "/data/u.csv", delimiter: "::" },
      { tableName: "t", filePath: "/data/u.csv", delimiter: '"' },
      { tableName: "t", filePath: "/data/u.csv", schema: "" },
      { tableName: "t", filePath: "/data/u.csv", schema: "   " },
      {
        tableName: makeDirtyArray(["t"]),
        filePath: "/data/u.csv",
      },
      {
        tableName: "t",
        filePath: { nested: "/data/u.csv" },
      },
      {
        tableName: "t",
        filePath: cyclicSet,
      },
      {
        tableName: "t",
        filePath: "/data/u.csv",
        header: makeDirtySet([true]),
      },
    ];

    for (const bad of invalidCreate) {
      const directRes = CreateCsvTableValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = CreateCsvTableCodeModeValidationSchema.safeParse(bad);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    const invalidAnalyze: unknown[] = [
      undefined,
      null,
      42,
      "/data/u.csv",
      false,
      {},
      [],
      new Set(),
      new Map(),
      new Date(),
      /csv/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      inheritedAnalyze,
      { filePath: "/data/u.csv", [Symbol("x")]: 1 },
      hiddenSymbolAnalyze,
      analyzeProto,
      hiddenProtoAnalyze,
      { filePath: "/data/u.csv", constructor: "bad" },
      { filePath: "/data/u.csv", prototype: "bad" },
      hiddenCtorAnalyze,
      hiddenPrototypeAnalyze,
      cyclicAnalyze,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      [hiddenCtorAnalyze],
      new Set([hiddenPrototypeAnalyze]),
      new Map<string, unknown>([["filePath", hiddenCtorAnalyze]]),
      makeDirtyArray(["/data/u.csv"]),
      makeDirtySet(["/data/u.csv"]),
      makeDirtyMap([["filePath", "/data/u.csv"]]),
      { filePath: "/data/u.csv", unknownParam: true },
      { filePath: () => "/data/u.csv" },
      { filePath: "" },
      { filePath: cyclicSet },
      { filePath: "/data/u.csv", header: "" },
      { filePath: "/data/u.csv", header: "invalid" },
      { filePath: "/data/u.csv", delimiter: "" },
      { filePath: "/data/u.csv", delimiter: " " },
      { filePath: "/data/u.csv", delimiter: "::" },
      { filePath: "/data/u.csv", delimiter: '"' },
      { filePath: "/data/u.csv", sampleRows: "" },
      { filePath: "/data/u.csv", sampleRows: "   " },
      { filePath: "/data/u.csv", sampleRows: "0x10" },
      { filePath: "/data/u.csv", sampleRows: 0 },
      { filePath: "/data/u.csv", sampleRows: 1001 },
      { filePath: "/data/u.csv", sampleRows: 1.5 },
      { filePath: "/data/u.csv", sampleRows: true },
      {
        filePath: "/data/u.csv",
        sampleRows: makeDirtyArray([10]),
      },
    ];

    for (const bad of invalidAnalyze) {
      const directRes = AnalyzeCsvSchemaValidationSchema.safeParse(bad);
      expect(directRes.success).toBe(false);
      if (!directRes.success) {
        expect(directRes.error.message).not.toMatch(/received symbol/i);
      }
      const cmRes = AnalyzeCsvSchemaCodeModeValidationSchema.safeParse(bad);
      expect(cmRes.success).toBe(false);
      if (!cmRes.success) {
        expect(cmRes.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Field-level Code Mode schemas also never leak 'received symbol' on sentinel inputs
    const fieldSentinelCases: [z.ZodType, unknown][] = [
      [CreateCsvTablePostPreprocessSchema, {}],
      [
        CreateCsvTablePostPreprocessSchema,
        { tableName: makeDirtyArray(["t"]), filePath: "/data/u.csv" },
      ],
      [
        CreateCsvTablePostPreprocessSchema,
        { tableName: "t", filePath: { nested: "/data/u.csv" } },
      ],
      [
        CreateCsvTablePostPreprocessSchema,
        { tableName: "t", filePath: "/data/u.csv", header: makeDirtySet([true]) },
      ],
      [
        CreateCsvTablePostPreprocessSchema,
        {
          tableName: "t",
          filePath: "/data/u.csv",
          delimiter: makeDirtyArray([","]),
        },
      ],
      [AnalyzeCsvSchemaPostPreprocessSchema, {}],
      [
        AnalyzeCsvSchemaPostPreprocessSchema,
        { filePath: "/data/u.csv", sampleRows: makeDirtyArray([10]) },
      ],
      [
        AnalyzeCsvSchemaPostPreprocessSchema,
        { filePath: "/data/u.csv", header: Symbol("bad") },
      ],
      [
        AnalyzeCsvSchemaPostPreprocessSchema,
        { filePath: "/data/u.csv", delimiter: new Date() },
      ],
    ];
    for (const [postSchema, payload] of fieldSentinelCases) {
      const parsed = postSchema.safeParse(payload);
      expect(parsed.success).toBe(false);
      if (!parsed.success) {
        expect(parsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Code Mode strips empty balanced quote pairs on filePath and rejects them at schema level;
    // Direct MCP preserves literal quotes without stripping so path validation rejects them in handler
    expect(
      CreateCsvTableCodeModeValidationSchema.safeParse({
        tableName: "t",
        filePath: '""',
      }).success,
    ).toBe(false);
    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.safeParse({ filePath: '""' })
        .success,
    ).toBe(false);
    expect(
      CreateCsvTableValidationSchema.parse({
        tableName: "t",
        filePath: ' "" ',
      }).filePath,
    ).toBe('""');
    expect(
      AnalyzeCsvSchemaValidationSchema.parse({ filePath: ' "" ' }).filePath,
    ).toBe('""');
  });

  it("exposes full tools/list schemas and executes cleanly over MCP InMemoryTransport + Code Mode (Native & WASM)", async () => {
    const nativeMcp = await createMcpPair(
      nativeAdapter,
      "test-csv-native",
      [tmpDir],
    );
    try {
      const { tools } = await nativeMcp.client.listTools();
      const createTool = tools.find(
        (t) => t.name === "sqlite_create_csv_table",
      );
      const analyzeTool = tools.find(
        (t) => t.name === "sqlite_analyze_csv_schema",
      );

      expect(createTool).toBeDefined();
      expect(analyzeTool).toBeDefined();
      expect(createTool?.inputSchema.additionalProperties).toBe(false);
      expect(analyzeTool?.inputSchema.additionalProperties).toBe(false);

      const createProps = createTool?.inputSchema.properties;
      expect(isRecord(createProps)).toBe(true);
      if (isRecord(createProps)) {
        expect(Object.keys(createProps)).toContain("tableName");
        expect(Object.keys(createProps)).toContain("filePath");
        expect(createProps["header"]).toMatchObject({ type: "boolean" });
      }

      const analyzeProps = analyzeTool?.inputSchema.properties;
      expect(isRecord(analyzeProps)).toBe(true);
      if (isRecord(analyzeProps)) {
        expect(Object.keys(analyzeProps)).toContain("filePath");
        expect(analyzeProps["sampleRows"]).toMatchObject({
          type: "integer",
          minimum: 1,
          maximum: 1000,
        });
      }

      // Missing required fields & invalid delimiter reach handler and return structured VALIDATION_ERROR
      const emptyCreate = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_create_csv_table",
          arguments: {},
        }),
      );
      expect(emptyCreate["success"]).toBe(false);
      expect(emptyCreate["code"]).toBe("VALIDATION_ERROR");

      const emptyAnalyze = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: {},
        }),
      );
      expect(emptyAnalyze["success"]).toBe(false);
      expect(emptyAnalyze["code"]).toBe("VALIDATION_ERROR");

      const badDelim = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: { filePath: sampleCsvPath, delimiter: "::" },
        }),
      );
      expect(badDelim["success"]).toBe(false);
      expect(badDelim["code"]).toBe("VALIDATION_ERROR");

      // Invalid sampleRows rejected cleanly by SDK + applyErrorPatch
      const badSampleRows = await nativeMcp.client.callTool({
        name: "sqlite_analyze_csv_schema",
        arguments: { filePath: sampleCsvPath, sampleRows: 0 },
      });
      expect(badSampleRows.isError).toBe(true);

      // Happy path analyze via MCP InMemoryTransport (with literal TSV path + aliases)
      const analyzeOk = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: {
            filepath: sampleTsvPath,
            delimiter: "\t",
            limit: 5,
          },
        }),
      );
      if (analyzeOk["success"] === true) {
        expect(analyzeOk["rowCount"]).toBe(2);
        expect(Array.isArray(analyzeOk["columns"])).toBe(true);

        const createOk = parseMcpText(
          await nativeMcp.client.callTool({
            name: "sqlite_create_csv_table",
            arguments: {
              tbl: "mcp_tsv_users",
              file: sampleTsvPath,
              delimiter: "\t",
              schema: "temp",
            },
          }),
        );
        expect(createOk["success"]).toBe(true);
        expect(createOk["columns"]).toEqual(["id", "label", "active"]);

        // Direct MCP does not swap (schema, tableName) or split outer-quoted identifiers
        const directSwappedErr = parseMcpText(
          await nativeMcp.client.callTool({
            name: "sqlite_create_csv_table",
            arguments: {
              tableName: "temp",
              schema: "missing_direct_schema",
              filePath: sampleCsvPath,
            },
          }),
        );
        expect(directSwappedErr["success"]).toBe(false);
        expect(directSwappedErr["code"]).toBe("DATABASE_NOT_FOUND");

        const directOuterQuoted = parseMcpText(
          await nativeMcp.client.callTool({
            name: "sqlite_create_csv_table",
            arguments: {
              tableName: '"temp.direct_literal_tbl"',
              filePath: sampleCsvPath,
            },
          }),
        );
        expect(directOuterQuoted["success"]).toBe(true);
        expect(directOuterQuoted["sql"]).toContain(
          'CREATE VIRTUAL TABLE "temp.direct_literal_tbl"',
        );
        await nativeAdapter.executeWriteQuery(
          'DROP TABLE IF EXISTS "main"."temp.direct_literal_tbl"',
        );
      } else {
        expect(analyzeOk["code"]).toBe("EXTENSION_MISSING");
      }

      // Direct MCP rejects quoted paths, tab-escape strings, and Code Mode coercions
      const directQuotedPathErr = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: { filePath: `"${sampleTsvPath}"` },
        }),
      );
      expect(directQuotedPathErr["success"]).toBe(false);
      expect(directQuotedPathErr["code"]).toBe("VALIDATION_ERROR");

      const directEscapedTabErr = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_create_csv_table",
          arguments: {
            tableName: "direct_escaped_tab",
            filePath: sampleTsvPath,
            delimiter: "\\t",
            schema: "temp",
          },
        }),
      );
      expect(directEscapedTabErr["success"]).toBe(false);
      expect(directEscapedTabErr["code"]).toBe("VALIDATION_ERROR");

      const directCoercedHeaderErr = await nativeMcp.client.callTool({
        name: "sqlite_analyze_csv_schema",
        arguments: { filePath: sampleCsvPath, header: "no" },
      });
      expect(directCoercedHeaderErr.isError).toBe(true);

      // Direct MCP rejects conflicting aliases cleanly over wire
      const directCreateConflictErr = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_create_csv_table",
          arguments: {
            tableName: "temp.conflict_a",
            table: "temp.conflict_b",
            filePath: sampleCsvPath,
          },
        }),
      );
      expect(directCreateConflictErr["success"]).toBe(false);
      expect(directCreateConflictErr["code"]).toBe("VALIDATION_ERROR");

      const directAnalyzeConflictErr = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: {
            filePath: sampleCsvPath,
            sampleRows: 5,
            limit: 10,
          },
        }),
      );
      expect(directAnalyzeConflictErr["success"]).toBe(false);
      expect(directAnalyzeConflictErr["code"]).toBe("VALIDATION_ERROR");

      // Code Mode API parity on Native
      const nativeApi = createSqliteApi(nativeAdapter.getToolDefinitions());
      const codeModeEmpty = (await Reflect.apply(
        nativeApi.admin.analyzeCsvSchema,
        nativeApi.admin,
        [{}],
      )) as Record<string, unknown>;
      expect(codeModeEmpty["success"]).toBe(false);
      expect(codeModeEmpty["code"]).toBe("VALIDATION_ERROR");

      const codeModeConflictCreate = (await Reflect.apply(
        nativeApi.admin.createCsvTable,
        nativeApi.admin,
        [
          {
            tableName: "temp.cm_conflict",
            filePath: sampleCsvPath,
            delimiter: ";",
            sep: "|",
          },
        ],
      )) as Record<string, unknown>;
      expect(codeModeConflictCreate["success"]).toBe(false);
      expect(codeModeConflictCreate["code"]).toBe("VALIDATION_ERROR");

      const codeModeConflictAnalyze = (await Reflect.apply(
        nativeApi.admin.analyzeCsvSchema,
        nativeApi.admin,
        [sampleCsvPath, { filePath: sampleTsvPath }],
      )) as Record<string, unknown>;
      expect(codeModeConflictAnalyze["success"]).toBe(false);
      expect(codeModeConflictAnalyze["code"]).toBe("VALIDATION_ERROR");

      const codeModeConflictAnalyzeSnake = (await Reflect.apply(
        nativeApi.admin.analyzeCsvSchema,
        nativeApi.admin,
        [sampleCsvPath, { file_path: sampleTsvPath }],
      )) as Record<string, unknown>;
      expect(codeModeConflictAnalyzeSnake["success"]).toBe(false);
      expect(codeModeConflictAnalyzeSnake["code"]).toBe("VALIDATION_ERROR");

      const codeModeConflictCreatePos = (await Reflect.apply(
        nativeApi.admin.createCsvTable,
        nativeApi.admin,
        ["temp.cm_pos_conflict", sampleCsvPath, { filePath: sampleTsvPath }],
      )) as Record<string, unknown>;
      expect(codeModeConflictCreatePos["success"]).toBe(false);
      expect(codeModeConflictCreatePos["code"]).toBe("VALIDATION_ERROR");

      const codeModeMatchingPos = (await Reflect.apply(
        nativeApi.admin.analyzeCsvSchema,
        nativeApi.admin,
        [sampleCsvPath, { filePath: `"${sampleCsvPath}"`, header: false }],
      )) as Record<string, unknown>;
      if (analyzeOk["success"] === true) {
        expect(codeModeMatchingPos["success"]).toBe(true);
        expect(codeModeMatchingPos["hasHeader"]).toBe(false);
      } else {
        expect(codeModeMatchingPos["code"]).toBe("EXTENSION_MISSING");
      }

      const codeModeCsv = (await Reflect.apply(
        nativeApi.admin.analyzeCsvSchema,
        nativeApi.admin,
        [sampleCsvPath, true, 10, ","],
      )) as Record<string, unknown>;
      const codeModeCreateQuoted = (await Reflect.apply(
        nativeApi.admin.createCsvTable,
        nativeApi.admin,
        [
          {
            tableName: '"temp.cm_outer_tbl"',
            filePath: `"${sampleTsvPath}"`,
            delimiter: "\\t",
          },
        ],
      )) as Record<string, unknown>;
      if (analyzeOk["success"] === true) {
        expect(codeModeCsv["success"]).toBe(true);
        expect(codeModeCsv["rowCount"]).toBe(3);
        expect(codeModeCreateQuoted["success"]).toBe(true);
        expect(codeModeCreateQuoted["sql"]).toContain(
          'CREATE VIRTUAL TABLE "temp"."cm_outer_tbl"',
        );
      } else {
        expect(codeModeCsv["code"]).toBe("EXTENSION_MISSING");
        expect(codeModeCreateQuoted["code"]).toBe("EXTENSION_MISSING");
      }
    } finally {
      await nativeMcp.close();
    }

    // WASM graceful unavailability
    const wasmMcp = await createMcpPair(wasmAdapter, "test-csv-wasm", [
      tmpDir,
    ]);
    try {
      const wasmCreate = parseMcpText(
        await wasmMcp.client.callTool({
          name: "sqlite_create_csv_table",
          arguments: {
            tableName: "wasm_csv",
            filePath: sampleCsvPath,
          },
        }),
      );
      expect(wasmCreate["success"]).toBe(false);
      expect(wasmCreate["code"]).toBe("EXTENSION_MISSING");

      const wasmAnalyze = parseMcpText(
        await wasmMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: {
            filePath: sampleCsvPath,
          },
        }),
      );
      expect(wasmAnalyze["success"]).toBe(false);
      expect(wasmAnalyze["code"]).toBe("EXTENSION_MISSING");

      // WASM MCP wire parity for conflicting aliases (fails validation before extension check)
      const wasmCreateConflict = parseMcpText(
        await wasmMcp.client.callTool({
          name: "sqlite_create_csv_table",
          arguments: {
            tableName: "wasm_csv",
            filePath: sampleCsvPath,
            header: true,
            hasHeader: false,
          },
        }),
      );
      expect(wasmCreateConflict["success"]).toBe(false);
      expect(wasmCreateConflict["code"]).toBe("VALIDATION_ERROR");

      const wasmAnalyzeConflict = parseMcpText(
        await wasmMcp.client.callTool({
          name: "sqlite_analyze_csv_schema",
          arguments: {
            filePath: sampleCsvPath,
            sampleRows: 5,
            limit: 10,
          },
        }),
      );
      expect(wasmAnalyzeConflict["success"]).toBe(false);
      expect(wasmAnalyzeConflict["code"]).toBe("VALIDATION_ERROR");
    } finally {
      await wasmMcp.close();
    }
  });

  it("enforces handler input-hygiene parity across Native & WASM (Direct + Code Mode)", async () => {
    const directCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "csv-hygiene-direct",
    };
    const cmCtx: RequestContext = {
      timestamp: new Date(),
      requestId: "csv-hygiene-cm",
      isCodeMode: true,
    };

    const hiddenProto = { tableName: "t", filePath: sampleCsvPath };
    Object.defineProperty(hiddenProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenCtor = { tableName: "t", filePath: sampleCsvPath };
    Object.defineProperty(hiddenCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const hiddenPrototype = { tableName: "t", filePath: sampleCsvPath };
    Object.defineProperty(hiddenPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = {
      tableName: "t",
      filePath: sampleCsvPath,
    };
    cyclicObj["self"] = cyclicObj;

    const sharedBad: unknown[] = [
      undefined,
      null,
      new Date(),
      /csv/,
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      { [Symbol("evil")]: "t", filePath: sampleCsvPath },
      makeOwnProtoObject({ tableName: "t", filePath: sampleCsvPath }),
      hiddenProto,
      hiddenCtor,
      hiddenPrototype,
      cyclicObj,
    ];

    const createDirectOnlyBad: unknown[] = [
      { tableName: "", table: "t", filePath: sampleCsvPath },
      { tableName: "t", filePath: "", path: sampleCsvPath },
      { tableName: "t", filePath: sampleCsvPath, schema: "", db: "temp" },
      { tableName: "t", filePath: sampleCsvPath, delimiter: "", sep: ";" },
      { tableName: "t", filePath: sampleCsvPath, header: 1n },
    ];

    const analyzeDirectOnlyBad: unknown[] = [
      { filePath: "", file: sampleCsvPath },
      { filePath: sampleCsvPath, delimiter: "", sep: ";" },
      { filePath: sampleCsvPath, sampleRows: 5n },
    ];

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const createTool = tools.find(
        (t) => t.name === "sqlite_create_csv_table",
      );
      const analyzeTool = tools.find(
        (t) => t.name === "sqlite_analyze_csv_schema",
      );
      expect(createTool).toBeDefined();
      expect(analyzeTool).toBeDefined();

      for (const tool of [createTool, analyzeTool]) {
        for (const payload of sharedBad) {
          for (const ctx of [directCtx, cmCtx]) {
            const res = (await tool?.handler(payload, ctx)) as Record<
              string,
              unknown
            >;
            expect(res["success"]).toBe(false);
            expect(res["code"]).toBe("VALIDATION_ERROR");
            expect(res["category"]).toBe("validation");
            expect(res["recoverable"]).toBe(false);
            expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
          }
        }
      }

      for (const payload of createDirectOnlyBad) {
        const res = (await createTool?.handler(payload, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }

      for (const payload of analyzeDirectOnlyBad) {
        const res = (await analyzeTool?.handler(payload, directCtx)) as Record<
          string,
          unknown
        >;
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["recoverable"]).toBe(false);
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }
  });

  it("preserves backtick-escaped tab delimiters in isBlankCsvFieldValue", () => {
    expect(
      isBlankCsvFieldValue("`\\t`", {
        preserveTab: true,
        treatQuotedEmptyAsBlank: true,
      }),
    ).toBe(false);
    expect(
      isBlankCsvFieldValue("`\t`", {
        preserveTab: true,
        treatQuotedEmptyAsBlank: true,
      }),
    ).toBe(false);
  });
});
