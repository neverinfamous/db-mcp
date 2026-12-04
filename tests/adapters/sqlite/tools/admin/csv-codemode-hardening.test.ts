/**
 * Pass 2 Hardening & Parity Tests for CSV Virtual Table Tools
 * (`sqlite_create_csv_table` and `sqlite_analyze_csv_schema`)
 *
 * Covers `[undefined]`/`[null]`/sparse container rejections, canonical `'""'`/`[]`/`{}`/`false`/`0`
 * preservation, `snake_case`/short-alias key-order collisions, whitespace around quoted tabs,
 * positional-vs-options alias conflicts, gated schema-first promotion, swapped `.lead_csv`
 * handling, and Native (`xsv0.dll`) + WASM MCP `InMemoryTransport` + Code Mode parity.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import {
  AnalyzeCsvSchemaCodeModeValidationSchema,
  AnalyzeCsvSchemaPostPreprocessSchema,
  AnalyzeCsvSchemaValidationSchema,
  CreateCsvTableCodeModeValidationSchema,
  CreateCsvTablePostPreprocessSchema,
  CreateCsvTableValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/csv.js";
import { normalizeDelimiterValue } from "../../../../../src/adapters/sqlite/schemas/virtual/csv-fields.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { isCsvModuleAvailable } from "../../../../../src/adapters/sqlite/tools/virtual/analysis.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

class CustomBox {
  tableName = "users_csv";
  filePath = "/data/users.csv";
}

function makeSparseOne(): unknown[] {
  const arr: unknown[] = [];
  arr.length = 1;
  return arr;
}
function makeSparseTwo(first: unknown): unknown[] {
  const arr: unknown[] = [first];
  arr.length = 2;
  return arr;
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
  const parsed: unknown = JSON.parse(match?.[1] ?? rawText);
  if (!isRecord(parsed)) throw new Error("Expected JSON object in MCP tool response");
  return parsed;
}

async function createMcpPair(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  name: string,
  allowedIoRoots?: string[],
): Promise<{ client: Client; close: () => Promise<void> }> {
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
    client,
    close: async () => {
      adapter.getAllowedIoRoots = origGetAllowedIoRoots;
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

describe("CSV Pass 2 Code Mode & Schema Hardening", () => {
  let tmpDir: string;
  let mainDbPath: string;
  let sampleCsvPath: string;
  let sampleTsvPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  const openClosers: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-admin-part9-p2-"));
    mainDbPath = path.join(tmpDir, "csv-p2.db");
    sampleCsvPath = path.join(tmpDir, "sample.csv");
    sampleTsvPath = path.join(tmpDir, "sample.tsv");
    fs.writeFileSync(
      sampleCsvPath,
      "id,name,score\n1,alice,10\n2,bob,25\n3,carol,40\n",
      "utf8",
    );
    fs.writeFileSync(
      sampleTsvPath,
      "id\tlabel\n10\talpha\n20\tbeta\n",
      "utf8",
    );

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({
      type: "sqlite",
      filePath: mainDbPath,
      options: { csv: true },
    });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", filePath: ":memory:" });
  });

  afterEach(async () => {
    clearToolScopes();
    while (openClosers.length > 0) {
      await openClosers.pop()?.();
    }
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects [undefined], [null], Set([undefined/null]), and sparse holes on all CSV schema fields", () => {
    const createPayloads: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      makeSparseTwo("users_csv"),
      ["users_csv", "/data/u.csv", [undefined]],
      ["users_csv", "/data/u.csv", [null]],
      { tableName: [undefined], filePath: "/data/u.csv" },
      { tableName: [null], filePath: "/data/u.csv" },
      { tableName: new Set([undefined]), filePath: "/data/u.csv" },
      { tableName: makeSparseOne(), filePath: "/data/u.csv" },
      { tableName: "t", filePath: [undefined] },
      { tableName: "t", filePath: new Set([null]) },
      { tableName: "t", filePath: "/data/u.csv", schema: [undefined] },
      { tableName: "t", filePath: "/data/u.csv", schema: [null] },
      { tableName: "t", filePath: "/data/u.csv", header: [undefined] },
      { tableName: "t", filePath: "/data/u.csv", header: [null] },
      { tableName: "t", filePath: "/data/u.csv", hasHeader: new Set([undefined]) },
      { tableName: "t", filePath: "/data/u.csv", has_header: makeSparseOne() },
      { tableName: "t", filePath: "/data/u.csv", delimiter: [undefined] },
      { tableName: "t", filePath: "/data/u.csv", delimiter: [null] },
      { tableName: "t", filePath: "/data/u.csv", sep: new Set([null]) },
      { tableName: "t", filePath: "/data/u.csv", separator: makeSparseOne() },
    ];
    for (const bad of createPayloads) {
      expect(CreateCsvTableValidationSchema.safeParse(bad).success).toBe(false);
      expect(CreateCsvTableCodeModeValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      if (isRecord(bad) && !Array.isArray(bad) && !(bad instanceof Set)) {
        expect(CreateCsvTablePostPreprocessSchema.safeParse(bad).success).toBe(
          false,
        );
      }
    }

    const analyzePayloads: unknown[] = [
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      makeSparseOne(),
      ["/data/u.csv", undefined],
      ["/data/u.csv", null],
      ["/data/u.csv", [undefined]],
      ["/data/u.csv", new Set([null])],
      { filePath: [undefined] },
      { filePath: "/data/u.csv", header: [undefined] },
      { filePath: "/data/u.csv", header: [null] },
      { filePath: "/data/u.csv", hasHeader: new Set([null]) },
      { filePath: "/data/u.csv", sampleRows: [undefined] },
      { filePath: "/data/u.csv", sampleRows: [null] },
      { filePath: "/data/u.csv", limit: new Set([undefined]) },
      { filePath: "/data/u.csv", maxRows: makeSparseOne() },
      { filePath: "/data/u.csv", delimiter: [undefined] },
      { filePath: "/data/u.csv", delimiter: [null] },
      { filePath: "/data/u.csv", sep: makeSparseOne() },
    ];
    for (const bad of analyzePayloads) {
      expect(AnalyzeCsvSchemaValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(
        AnalyzeCsvSchemaCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
      if (isRecord(bad) && !Array.isArray(bad) && !(bad instanceof Set)) {
        expect(AnalyzeCsvSchemaPostPreprocessSchema.safeParse(bad).success).toBe(
          false,
        );
      }
    }
  });

  it("preserves canonical quoted-empty/container/false/0 values and snake_case collisions in all key orders", () => {
    const createCollisions: unknown[] = [
      { tableName: '""', table: "users_csv", filePath: "/data/u.csv" },
      { table: "users_csv", tableName: '""', filePath: "/data/u.csv" },
      { tableName: '""', table_name: "users_csv", filePath: "/data/u.csv" },
      { table_name: "users_csv", tableName: '""', filePath: "/data/u.csv" },
      { tableName: [], table: "users_csv", filePath: "/data/u.csv" },
      { tableName: {}, table_name: "users_csv", filePath: "/data/u.csv" },
      { tableName: "a_csv", table_name: "b_csv", filePath: "/data/u.csv" },
      { table_name: "b_csv", tableName: "a_csv", filePath: "/data/u.csv" },
      { virtualTable: "a_csv", virtual_table: "b_csv", filePath: "/data/u.csv" },
      { virtual_table: "b_csv", virtualTable: "a_csv", filePath: "/data/u.csv" },
      { tableName: "t", filePath: '""', path: "/data/u.csv" },
      { tableName: "t", filePath: '""', file_path: "/data/u.csv" },
      { tableName: "t", file_path: "/data/u.csv", filePath: '""' },
      { tableName: "t", filePath: [], file_path: "/data/u.csv" },
      { tableName: "t", filePath: "/data/a.csv", file_path: "/data/b.csv" },
      { tableName: "t", file_path: "/data/b.csv", filePath: "/data/a.csv" },
      { tableName: "t", filePath: "/data/u.csv", schema: '""', db: "temp" },
      { tableName: "t", filePath: "/data/u.csv", delimiter: '""', sep: ";" },
      { tableName: "t", filePath: "/data/u.csv", header: "", hasHeader: false },
      { tableName: "t", filePath: "/data/u.csv", header: false, has_header: true },
      { tableName: "t", filePath: "/data/u.csv", has_header: true, header: false },
    ];

    for (const payload of createCollisions) {
      expect(
        CreateCsvTableCodeModeValidationSchema.safeParse(payload).success,
      ).toBe(false);
    }

    const analyzeCollisions: unknown[] = [
      { filePath: '""', path: "/data/u.csv" },
      { filePath: '""', file_path: "/data/u.csv" },
      { file_path: "/data/u.csv", filePath: '""' },
      { filePath: {}, file_path: "/data/u.csv" },
      { filePath: "/data/a.csv", file_path: "/data/b.csv" },
      { file_path: "/data/b.csv", filePath: "/data/a.csv" },
      { filePath: "/data/u.csv", header: false, has_header: true },
      { filePath: "/data/u.csv", has_header: true, header: false },
      { filePath: "/data/u.csv", hasHeader: false, has_header: true },
      { filePath: "/data/u.csv", has_header: true, hasHeader: false },
      { filePath: "/data/u.csv", header: "", hasHeader: true },
      { filePath: "/data/u.csv", sampleRows: "", limit: 10 },
      { filePath: "/data/u.csv", sampleRows: 0, sample_rows: 10 },
      { filePath: "/data/u.csv", sample_rows: 10, sampleRows: 0 },
      { filePath: "/data/u.csv", sampleRows: 10, sample_rows: 20 },
      { filePath: "/data/u.csv", sample_rows: 20, sampleRows: 10 },
      { filePath: "/data/u.csv", sampleSize: 10, sample_size: 20 },
      { filePath: "/data/u.csv", sample_size: 20, sampleSize: 10 },
      { filePath: "/data/u.csv", maxRows: 10, max_rows: 20 },
      { filePath: "/data/u.csv", max_rows: 20, maxRows: 10 },
      { filePath: "/data/u.csv", delimiter: '""', sep: ";" },
    ];
    for (const payload of analyzeCollisions) {
      expect(
        AnalyzeCsvSchemaCodeModeValidationSchema.safeParse(payload).success,
      ).toBe(false);
    }

    // Delimiter trims outer spaces around quoted tab cleanly
    expect(normalizeDelimiterValue(' "\t" ')).toBe("\t");
    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse({
        filePath: "/data/u.csv",
        delimiter: ' "\t" ',
      }).delimiter,
    ).toBe("\t");

    // Schema container also accepts schema-first 3-5 positional forms
    expect(
      CreateCsvTableCodeModeValidationSchema.parse([
        "temp",
        "my_csv",
        "/data/u.csv",
        "yes",
        ";",
      ]),
    ).toEqual({
      schema: "temp",
      tableName: "my_csv",
      filePath: "/data/u.csv",
      header: true,
      delimiter: ";",
    });
  });

  it("enforces Code Mode positional-options conflicts, gated schema promotion, and container hygiene", () => {
    const conflictCalls: [string, unknown[]][] = [
      ["createCsvTable", ["tbl_a", "/a.csv", { table: "tbl_b" }]],
      ["createCsvTable", ["tbl_a", "/a.csv", { table_name: "tbl_b" }]],
      ["createCsvTable", ["tbl_a", "/a.csv", { file: "/b.csv" }]],
      ["createCsvTable", ["tbl_a", "/a.csv", ";", { sep: "|" }]],
      ["createCsvTable", ["tbl_a", "/a.csv", "yes", { hasHeader: false }]],
      ["createCsvTable", ["other_tbl", { tableName: "my_csv", filePath: "/a.csv" }]],
      ["createCsvTable", ["att_csv", "att_tbl", { filePath: "/a.csv", table: "other" }]],
      ["createCsvTable", ["att_csv", "att_tbl", { filePath: "/a.csv", schema: "other" }]],
      ["createCsvTable", ["t", "/a.csv", "yes", ";", "temp", "extra"]],
      ["createCsvTable", ["t", "/a.csv", new CustomBox()]],
      ["createCsvTable", ["t", "/a.csv", { [Symbol("x")]: 1 }]],
      ["createCsvTable", ["t", "/a.csv", new Set(["a", "b"])]],
      ["analyzeCsvSchema", ["/a.csv", { path: "/b.csv" }]],
      ["analyzeCsvSchema", ["/a.csv", { filePath: '""' }]],
      ["analyzeCsvSchema", ["/a.csv", 10, { limit: 25 }]],
      ["analyzeCsvSchema", ["/a.csv", "yes", { hasHeader: false }]],
      ["analyzeCsvSchema", ["/a.csv", ";", { sep: "|" }]],
      ["analyzeCsvSchema", ["/a.csv", true, 10, ",", "extra"]],
      ["analyzeCsvSchema", ["/a.csv", makeSparseOne()]],
      ["analyzeCsvSchema", ["/a.csv", undefined]],
    ];

    for (const [method, args] of conflictCalls) {
      expect(() => normalizeParams(method, args, "admin")).toThrow();
    }

    // Legitimate disambiguations & promotions remain intact
    expect(
      normalizeParams(
        "createCsvTable",
        ["temp", { tableName: "my_csv", filePath: "/a.csv" }],
        "admin",
      ),
    ).toEqual({ schema: "temp", tableName: "my_csv", filePath: "/a.csv" });

    expect(
      normalizeParams("createCsvTable", ["my_csv", "temp", "/a.csv"], "admin"),
    ).toEqual({ tableName: "my_csv", schema: "temp", filePath: "/a.csv" });

    expect(
      normalizeParams(
        "createCsvTable",
        ["  users_csv  ", "/a.csv", { table: "users_csv", path: '"/a.csv"', sep: "," }],
        "admin",
      ),
    ).toEqual({ table: "users_csv", path: '"/a.csv"', sep: "," });

    expect(
      normalizeParams(
        "analyzeCsvSchema",
        ["/a.csv", "yes", 25, "\\t", { has_header: true, sample_rows: 25, sep: "\t" }],
        "admin",
      ),
    ).toEqual({ hasHeader: true, sampleRows: 25, sep: "\t", filePath: "/a.csv" });
  });

  it("enforces Native + WASM MCP InMemoryTransport and Code Mode parity cleanly", async () => {
    const nativeMcp = await createMcpPair(nativeAdapter, "p9-native", [tmpDir]);
    openClosers.push(nativeMcp.close);
    const wasmMcp = await createMcpPair(wasmAdapter, "p9-wasm", [tmpDir]);
    openClosers.push(wasmMcp.close);

    const nativeOrigRoots = nativeAdapter.getAllowedIoRoots.bind(nativeAdapter);
    const wasmOrigRoots = wasmAdapter.getAllowedIoRoots.bind(wasmAdapter);
    nativeAdapter.getAllowedIoRoots = () => [tmpDir];
    wasmAdapter.getAllowedIoRoots = () => [tmpDir];
    openClosers.push(async () => {
      nativeAdapter.getAllowedIoRoots = nativeOrigRoots;
      wasmAdapter.getAllowedIoRoots = wasmOrigRoots;
    });

    const nativeApi = createSqliteApi(nativeAdapter.getToolDefinitions()).admin;
    const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions()).admin;
    const { available: nativeCsvAvailable } = await isCsvModuleAvailable(nativeAdapter);

    // 1. Native Direct MCP + Code Mode analyze TSV with space-padded quoted tab; WASM fails cleanly
    const nativeMcpAnalyze = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_analyze_csv_schema",
        arguments: { filePath: sampleTsvPath, delimiter: "\t", sampleRows: 2 },
      }),
    );
    const nativeCmAnalyze = (await nativeApi.analyzeCsvSchema(sampleTsvPath, {
      delimiter: ' "\t" ',
      sample_rows: 2,
    })) as Record<string, unknown>;
    for (const res of [nativeMcpAnalyze, nativeCmAnalyze]) {
      if (nativeCsvAvailable) {
        expect(res["success"]).toBe(true);
        expect(res["rowCount"]).toBe(2);
        expect(res["columns"]).toHaveLength(2);
      } else {
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("EXTENSION_MISSING");
      }
    }

    const wasmMcpAnalyze = parseMcpText(
      await wasmMcp.client.callTool({
        name: "sqlite_analyze_csv_schema",
        arguments: { filepath: sampleTsvPath, sep: "\t", limit: 2 },
      }),
    );
    const wasmCmAnalyze = (await wasmApi.analyzeCsv(sampleTsvPath, {
      sep: '"\t"',
      limit: 2,
    })) as Record<string, unknown>;
    for (const res of [wasmMcpAnalyze, wasmCmAnalyze]) {
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("EXTENSION_MISSING");
    }

    // 2. Native Code Mode accepts swapped `{ tableName: "temp", schema: ".lead_csv" }`, Direct MCP rejects
    const directLeadDot = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_create_csv_table",
        arguments: {
          tableName: "temp",
          schema: ".lead_csv",
          filePath: sampleCsvPath,
        },
      }),
    );
    expect(directLeadDot["success"]).toBe(false);
    expect(directLeadDot["code"]).toBe("INVALID_IDENTIFIER");

    const cmLeadDot = (await nativeApi.createCsvTable({
      tableName: "temp",
      schema: ".lead_csv",
      filePath: sampleCsvPath,
    })) as Record<string, unknown>;
    if (nativeCsvAvailable) {
      expect(cmLeadDot["success"]).toBe(true);
      expect(cmLeadDot["sql"]).toContain('"temp".".lead_csv"');
      expect(
        ((await nativeApi.dropVirtualTable('temp.".lead_csv"')) as Record<string, unknown>)["success"],
      ).toBe(true);
    } else {
      expect(cmLeadDot["success"]).toBe(false);
      expect(cmLeadDot["code"]).toBe("EXTENSION_MISSING");
    }

    // 3. Direct MCP and Code Mode parity for valid create+drop + WASM extension-absent + security paths
    const cmCreate = (await nativeApi.createCsv(
      "temp",
      "p9_hardened",
      sampleCsvPath,
      "yes",
      ",",
    )) as Record<string, unknown>;
    if (nativeCsvAvailable) {
      expect(cmCreate["success"]).toBe(true);
      const dropRes = parseMcpText(
        await nativeMcp.client.callTool({
          name: "sqlite_drop_virtual_table",
          arguments: { tableName: "temp.p9_hardened" },
        }),
      );
      expect(dropRes["success"]).toBe(true);
    } else {
      expect(cmCreate["success"]).toBe(false);
      expect(cmCreate["code"]).toBe("EXTENSION_MISSING");
    }

    const wasmMcpCreate = parseMcpText(
      await wasmMcp.client.callTool({
        name: "sqlite_create_csv_table",
        arguments: { tableName: "p9_wasm", filePath: sampleCsvPath },
      }),
    );
    const wasmCmCreate = (await wasmApi.createCsvTable(
      "p9_wasm",
      sampleCsvPath,
    )) as Record<string, unknown>;
    for (const res of [wasmMcpCreate, wasmCmCreate]) {
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("EXTENSION_MISSING");
    }

    // 4. [undefined] / snake_case collision / Win32 ADS rejected live in Code Mode
    for (const [fn, args] of [
      [nativeApi.createCsvTable, [{ tableName: "t", filePath: sampleCsvPath, header: [undefined] }]],
      [nativeApi.createCsvTable, [{ tableName: "t", table_name: "u", filePath: sampleCsvPath }]],
      [nativeApi.analyzeCsvSchema, [{ filePath: sampleCsvPath, sampleRows: [null] }]],
      [nativeApi.analyzeCsvSchema, [sampleCsvPath, 2, { limit: 5 }]],
    ] as [((...a: unknown[]) => Promise<unknown>), unknown[]][]) {
      let rejected = false;
      try {
        const res = (await fn(...args)) as Record<string, unknown>;
        rejected = res["success"] === false;
      } catch {
        rejected = true;
      }
      expect(rejected).toBe(true);
    }

    const adsDirect = parseMcpText(
      await nativeMcp.client.callTool({
        name: "sqlite_analyze_csv_schema",
        arguments: { filePath: `${sampleCsvPath}:ads` },
      }),
    );
    expect(adsDirect["success"]).toBe(false);
    expect(adsDirect["code"]).toBe("SECURITY_ERROR");
  });
});
