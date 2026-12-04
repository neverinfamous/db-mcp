/**
 * Pass 3 Hardening & Parity Tests for CSV Virtual Table Tools
 * (`sqlite_create_csv_table` and `sqlite_analyze_csv_schema`)
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  const lstatSync = vi.fn((...args: Parameters<typeof actual.lstatSync>) => actual.lstatSync(...args));
  const realpathSync = Object.assign(
    vi.fn((...args: Parameters<typeof actual.realpathSync>) => actual.realpathSync(...args)),
    { native: actual.realpathSync.native },
  );
  return { ...actual, lstatSync, realpathSync, default: { ...actual, lstatSync, realpathSync } };
});
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { McpServer } from "@modelcontextprotocol/server";
import {
  AnalyzeCsvSchemaCodeModeValidationSchema,
  CreateCsvTableCodeModeValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/virtual/csv.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { cleanupCodeMode, getCodeModeTools } from "../../../../../src/adapters/sqlite/tools/codemode.js";
import { validateCsvFilePathSecurity } from "../../../../../src/adapters/sqlite/tools/virtual/vtable/csv-path-security.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { isCsvModuleAvailable } from "../../../../../src/adapters/sqlite/tools/virtual/analysis.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  isAdminAnalyzeCsvMethod,
  isAdminCreateCsvMethod,
} from "../../../../../src/codemode/normalization/groups/admin/csv-helpers.js";
import { runInReadonlyContext } from "../../../../../src/codemode/readonly-context.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseMcpText(result: unknown): Record<string, unknown> {
  if (!isRecord(result) || !Array.isArray(result["content"])) {
    throw new Error("Expected MCP callTool result with content array");
  }
  const first: unknown = result["content"][0];
  const rawText = isRecord(first) && typeof first["text"] === "string" ? first["text"] : "{}";
  const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(rawText);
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
  const origRoots = adapter.getAllowedIoRoots.bind(adapter);
  if (allowedIoRoots !== undefined) adapter.getAllowedIoRoots = () => allowedIoRoots;
  adapter.registerTools(mcpServer, parseToolFilter("admin"));
  const client = new Client({ name: `${name}-client`, version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      adapter.getAllowedIoRoots = origRoots;
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

describe("CSV Pass 3 Hardening & Security Parity", () => {
  let tmpDir: string;
  let mainDbPath: string;
  let sampleCsvPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  const openClosers: (() => Promise<void>)[] = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-admin-part9-p3-"));
    mainDbPath = path.join(tmpDir, "csv-p3.db");
    sampleCsvPath = path.join(tmpDir, "sample.csv");
    fs.writeFileSync(sampleCsvPath, "id,name,score\n1,alice,10\n2,bob,25\n", "utf8");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: mainDbPath, options: { csv: true } });
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", filePath: ":memory:" });
  });

  afterEach(async () => {
    cleanupCodeMode();
    clearToolScopes();
    vi.restoreAllMocks();
    while (openClosers.length > 0) await openClosers.pop()?.();
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("blocks cyclic 1-element Array/Set, double-unwrap containers, and forbidden own keys cleanly", () => {
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);

    const protoObj = Object.create({ tableName: "t", filePath: "/a.csv" }) as unknown;
    const withProtoOwn = Object.defineProperty({ tableName: "t", filePath: "/a.csv" }, "__proto__", {
      value: "evil",
      enumerable: false,
      configurable: true,
    });
    const arrWithCtor = Object.defineProperty(["t"], "constructor", {
      value: "evil",
      enumerable: false,
      configurable: true,
    });
    const mapWithProto = new Map<unknown, unknown>([["filePath", "/a.csv"], ["__proto__", "evil"]]);

    const checkRejects = (
      schema: typeof CreateCsvTableCodeModeValidationSchema | typeof AnalyzeCsvSchemaCodeModeValidationSchema,
      input: unknown,
      label: string,
    ): void => {
      let threw = false;
      try {
        schema.parse(input);
      } catch {
        threw = true;
      }
      expect(threw, `Expected rejection for ${label}`).toBe(true);
    };

    for (const method of [
      "createCsvTable",
      "createCsv",
      "csvTable",
      "analyzeCsvSchema",
      "analyzeCsv",
      "csvSchema",
    ]) {
      const schema =
        method.includes("CsvSchema") || method === "csvSchema" || method === "analyzeCsv"
          ? AnalyzeCsvSchemaCodeModeValidationSchema
          : CreateCsvTableCodeModeValidationSchema;
      const badPayloads: [string, unknown][] = [
        ["cyclicArr", cyclicArr],
        ["cyclicSet", cyclicSet],
        ["nestedArr", [["/a.csv"]]],
        ["arrWithSet", [new Set(["/a.csv"])]],
        ["setWithArr", new Set([["/a.csv"]])],
        ["nestedSet", new Set([new Set(["/a.csv"])])],
        ["protoObj", protoObj],
        ["withProtoOwn", withProtoOwn],
        ["mapWithProto", mapWithProto],
      ];
      for (const [label, bad] of badPayloads) {
        checkRejects(schema, normalizeParams(method, [bad], "admin"), `${method}:${label}`);
      }
      expect(() => normalizeParams(method, [cyclicArr, "/a.csv"], "admin")).toThrow();
      expect(() => normalizeParams(method, [cyclicSet, "/a.csv"], "admin")).toThrow();
    }

    expect(() => CreateCsvTableCodeModeValidationSchema.parse({ tableName: arrWithCtor, filePath: "/a.csv" })).toThrow();
    expect(() => CreateCsvTableCodeModeValidationSchema.parse({ tableName: [["t"]], filePath: "/a.csv" })).toThrow();
    expect(() => AnalyzeCsvSchemaCodeModeValidationSchema.parse({ filePath: [new Set(["/a.csv"])] })).toThrow();
  });

  it("enforces key-order-independent snake_case/alias/Map resolution plus positional and multi-record blank rejection", () => {
    const objA = normalizeParams("createCsvTable", [{ file_path: "/a.csv", filePath: "", table_name: "t", tableName: "" }], "admin");
    const objB = normalizeParams("createCsvTable", [new Map([["tableName", ""], ["table_name", "t"], ["filePath", ""], ["file_path", "/a.csv"]])], "admin");
    expect(CreateCsvTableCodeModeValidationSchema.parse(objA)).toMatchObject({ tableName: "t", filePath: "/a.csv" });
    expect(CreateCsvTableCodeModeValidationSchema.parse(objB)).toMatchObject({ tableName: "t", filePath: "/a.csv" });

    for (const conflictObj of [
      { filePath: "/a.csv", file_path: '""' },
      { file_path: '""', filePath: "/a.csv" },
      new Map([["file_path", "''"], ["filePath", "/a.csv"]]),
      { sampleRows: 10, sample_rows: "" },
      { sample_rows: "", sampleRows: 10 },
      { has_header: true, hasHeader: false },
      { hasHeader: false, has_header: true },
    ]) {
      expect(() => AnalyzeCsvSchemaCodeModeValidationSchema.parse(normalizeParams("analyzeCsvSchema", [conflictObj], "admin"))).toThrow();
    }

    const badPosAndBlank: [string, unknown[]][] = [
      ["createCsvTable", ["my_tbl", "/a.csv", { db: "" }]],
      ["createCsvTable", ["my_tbl", "/a.csv", { schema: "" }]],
      ["createCsvTable", ["my_tbl", "/a.csv", { sep: "" }]],
      ["createCsvTable", ["my_tbl", "/a.csv", { tbl: "" }]],
      ["createCsvTable", ["my_tbl", "/a.csv", { path: "" }]],
      ["createCsvTable", ["my_tbl", { filePath: "/a.csv", db: "" }]],
      ["createCsvTable", [["my_tbl", { filePath: "/a.csv", sep: "" }]]],
      ["analyzeCsvSchema", ["/a.csv", { sep: "" }]],
      ["analyzeCsvSchema", ["/a.csv", { path: "" }]],
      ["analyzeCsvSchema", ["/a.csv", { sample_rows: "" }]],
      ["analyzeCsvSchema", ["/a.csv", { has_header: "" }]],
      ["analyzeCsvSchema", [["/a.csv", { sep: "" }]]],
    ];
    for (const [method, args] of badPosAndBlank) {
      expect(() => {
        const schema = method.startsWith("analyze") ? AnalyzeCsvSchemaCodeModeValidationSchema : CreateCsvTableCodeModeValidationSchema;
        schema.parse(normalizeParams(method, args, "admin"));
      }).toThrow();
    }

    for (const [method, args] of [
      ["createCsvTable", [{ tableName: "t", filePath: "/a.csv" }, { tableName: "" }]],
      ["createCsvTable", [{ tableName: "" }, { tableName: "t", filePath: "/a.csv" }]],
      ["createCsvTable", [{ tableName: "t", filePath: "/a.csv" }, { tbl: "" }]],
      ["createCsvTable", [{ tableName: "t", filePath: "/a.csv" }, { db: "" }]],
      ["createCsvTable", [{ tableName: "t", filePath: "/a.csv" }, { sep: "" }]],
      ["analyzeCsvSchema", [{ filePath: "/a.csv" }, { path: "" }]],
      ["analyzeCsvSchema", [{ filePath: "/a.csv" }, { sep: "" }]],
      ["analyzeCsvSchema", [{ sep: "" }, { filePath: "/a.csv" }]],
    ] as [string, unknown[]][]) {
      expect(() => normalizeParams(method, args, "admin")).toThrow();
    }

    expect(
      CreateCsvTableCodeModeValidationSchema.parse(
        normalizeParams(
          "createCsvTable",
          [new Map([["table_name", "t"], ["file_path", '"/a.csv"']]), { tbl: " t ", path: "/a.csv", sep: "\t" }, { delimiter: "\\t" }],
          "admin",
        ),
      ),
    ).toMatchObject({ tableName: "t", filePath: "/a.csv", delimiter: "\t" });

    expect(
      AnalyzeCsvSchemaCodeModeValidationSchema.parse(normalizeParams("analyzeCsvSchema", ["/a.csv", { sep: "\t" }], "admin")),
    ).toMatchObject({ filePath: "/a.csv", delimiter: "\t" });
  });

  it("isolates CSV single-arg/multi-arg normalization strictly to admin group", () => {
    for (const m of ["createCsvTable", "createCsv", "csvTable", "analyzeCsvSchema", "analyzeCsv", "csvSchema"]) {
      expect(isAdminCreateCsvMethod(m, `schema.${m}`, "schema")).toBe(false);
      expect(isAdminCreateCsvMethod(m, undefined, "core")).toBe(false);
      expect(isAdminAnalyzeCsvMethod(m, `custom.${m}`, "custom")).toBe(false);
      expect(isAdminAnalyzeCsvMethod(m, undefined, "schema")).toBe(false);

      expect(normalizeParams(m, [new Set(["/a.csv"])], "custom")).toEqual(expect.not.objectContaining({ filePath: "/a.csv" }));
      if (m.startsWith("create") || m === "csvTable") {
        expect(normalizeParams(m, [new Set(["/a.csv"])], "schema")).toEqual(expect.not.objectContaining({ filePath: "/a.csv" }));
        expect(normalizeParams(m, ["my_tbl", "temp", "/a.csv"], "schema")).not.toEqual({ tableName: "my_tbl", schema: "temp", filePath: "/a.csv" });
      }
    }
    expect(isAdminCreateCsvMethod("createCsvTable", "admin.createCsvTable", "admin")).toBe(true);
    expect(isAdminAnalyzeCsvMethod("analyzeCsvSchema", "admin.analyzeCsvSchema", "admin")).toBe(true);
  });

  it("rejects symlinks via lstatSync ahead of realpathSync/ALLOWED_IO_ROOTS, unsafe Win32 paths, and CSV SQL injection", async () => {
    const symlinkPath = path.join(tmpDir, "sym-link.csv");
    const callOrder: string[] = [];
    const actualFs = await vi.importActual<typeof import("node:fs")>("node:fs");

    try {
      vi.mocked(fs.lstatSync).mockImplementation(((p: fs.PathLike, opts?: fs.StatOptions) => {
        callOrder.push(`lstat:${String(p)}`);
        if (path.resolve(String(p)) === path.resolve(symlinkPath)) {
          return { isSymbolicLink: () => true } as fs.Stats;
        }
        return actualFs.lstatSync(p, opts as never);
      }) as typeof fs.lstatSync);
      vi.mocked(fs.realpathSync).mockImplementation(((p: fs.PathLike) => {
        callOrder.push(`realpath:${String(p)}`);
        return actualFs.realpathSync(p);
      }) as typeof fs.realpathSync);

      const prevRoots = nativeAdapter.getAllowedIoRoots.bind(nativeAdapter);
      for (const roots of [[tmpDir], undefined] as const) {
        nativeAdapter.getAllowedIoRoots = () => (roots ? [...roots] : undefined);
        callOrder.length = 0;
        expect(() => validateCsvFilePathSecurity(nativeAdapter, symlinkPath)).toThrow(/Symbolic links/i);
        expect(callOrder.some((e) => e.startsWith("lstat:"))).toBe(true);
        expect(callOrder.some((e) => e.startsWith("realpath:"))).toBe(false);
      }
      nativeAdapter.getAllowedIoRoots = prevRoots;

      const mcpPair = await createMcpPair(nativeAdapter, "p9-p3-sec", [tmpDir]);
      openClosers.push(mcpPair.close);
      const adminApi = createSqliteApi(nativeAdapter.getToolDefinitions()).admin;

      for (const unsafePath of [
        `${sampleCsvPath}:stream`,
        "\\\\server\\share\\sample.csv",
        "\\\\.\\C:\\sample.csv",
        `${tmpDir}${path.sep}..${path.sep}${path.basename(tmpDir)}${path.sep}sample.csv`,
        `${tmpDir}/../outside/sample.csv`,
        `file:///${sampleCsvPath.replace(/\\/g, "/")}`,
        `FILE:///${sampleCsvPath.replace(/\\/g, "/")}`,
      ]) {
        const directRes = parseMcpText(await mcpPair.client.callTool({ name: "sqlite_analyze_csv_schema", arguments: { filePath: unsafePath } }));
        expect(directRes["success"]).toBe(false);
        expect(directRes["code"]).toBe("SECURITY_ERROR");

        const cmRes = (await adminApi.analyzeCsvSchema(unsafePath)) as Record<string, unknown>;
        expect(cmRes["success"]).toBe(false);
        expect(cmRes["code"]).toBe("SECURITY_ERROR");
      }

      const symRes = (await adminApi.createCsvTable("sym_tbl", symlinkPath)) as Record<string, unknown>;
      expect(symRes["success"]).toBe(false);
      expect(symRes["code"]).toBe("SECURITY_ERROR");

      // CSV SQL identifier injection safely quoted (canary table survives) & null/invalid identifiers rejected
      const { available: nativeCsvAvailable } = await isCsvModuleAvailable(nativeAdapter);
      await nativeAdapter.executeWriteQuery('CREATE TABLE IF NOT EXISTS "temp"."p3_canary" (id INTEGER)');
      try {
        const quotedInj = parseMcpText(
          await mcpPair.client.callTool({
            name: "sqlite_create_csv_table",
            arguments: { tableName: 'evil"); DROP TABLE temp.p3_canary; --', schema: "temp", filePath: sampleCsvPath },
          }),
        );
        if (nativeCsvAvailable) {
          expect(quotedInj["success"]).toBe(true);
          expect(String(quotedInj["sql"])).toContain('"temp"."evil""); DROP TABLE temp.p3_canary; --"');
        } else {
          expect(quotedInj["success"]).toBe(false);
          expect(quotedInj["code"]).toBe("EXTENSION_MISSING");
        }
        const canary = await nativeAdapter.executeReadQuery("SELECT name FROM temp.sqlite_master WHERE name = 'p3_canary'");
        expect(canary.rows).toHaveLength(1);
        await nativeAdapter.executeWriteQuery('DROP TABLE IF EXISTS "temp"."evil""); DROP TABLE temp.p3_canary; --"');
      } finally {
        await nativeAdapter.executeWriteQuery('DROP TABLE IF EXISTS "temp"."p3_canary"');
      }

      for (const badId of ["bad\x00tbl", '""', "main."]) {
        const badRes = parseMcpText(
          await mcpPair.client.callTool({
            name: "sqlite_create_csv_table",
            arguments: { tableName: badId, filePath: sampleCsvPath },
          }),
        );
        expect(badRes["success"]).toBe(false);
        expect(badRes["code"]).toBe("INVALID_IDENTIFIER");
      }
    } finally {
      vi.mocked(fs.lstatSync).mockImplementation((...args) => actualFs.lstatSync(...args));
      vi.mocked(fs.realpathSync).mockImplementation((...args) => actualFs.realpathSync(...args));
    }
  });

  it("enforces readonly guards and sqlite_execute_code({ readonly: true }) across Native & WASM", async () => {
    const { available: nativeCsvAvailable } = await isCsvModuleAvailable(nativeAdapter);
    for (const [label, adapter, expectAnalyzeSuccess] of [
      ["native", nativeAdapter, nativeCsvAvailable],
      ["wasm", wasmAdapter, false],
    ] as const) {
      const origRoots = adapter.getAllowedIoRoots.bind(adapter);
      adapter.getAllowedIoRoots = () => [tmpDir];
      try {
        const tools = adapter.getToolDefinitions();
        const api = createSqliteApi(tools);
        const bindings = api.createSandboxBindings();
        wrapReadonlyGuards(api, tools, bindings);
        const boundAdmin = bindings["admin"] as Record<string, unknown> | undefined;
        expect(boundAdmin, `${label}:bindings.admin`).toBeDefined();

        await runInReadonlyContext(async () => {
          for (const method of ["analyzeCsvSchema", "analyzeCsv", "csvSchema"] as const) {
            const adminRes = (await api.admin[method](sampleCsvPath, { sampleRows: 2 })) as Record<string, unknown>;
            const boundFn = boundAdmin?.[method] as ((...a: unknown[]) => Promise<unknown>) | undefined;
            expect(typeof boundFn, `${label}:${method}`).toBe("function");
            const boundRes = (await boundFn?.(sampleCsvPath)) as Record<string, unknown>;
            for (const res of [adminRes, boundRes]) {
              if (expectAnalyzeSuccess) {
                expect(res["success"]).toBe(true);
                expect(res["columns"]).toHaveLength(3);
              } else {
                expect(res["success"]).toBe(false);
                expect(res["code"]).toBe("EXTENSION_MISSING");
              }
            }
          }

          for (const method of ["createCsvTable", "createCsv", "csvTable"] as const) {
            const adminRes = (await api.admin[method]("ro_blocked", sampleCsvPath)) as Record<string, unknown>;
            expect(adminRes["success"]).toBe(false);
            expect(adminRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");

            const boundFn = boundAdmin?.[method] as ((...a: unknown[]) => Promise<unknown>) | undefined;
            const boundRes = (await boundFn?.("ro_blocked", sampleCsvPath)) as Record<string, unknown>;
            expect(boundRes["success"]).toBe(false);
            expect(boundRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");
          }
        });
      } finally {
        adapter.getAllowedIoRoots = origRoots;
      }
    }

    // End-to-end sqlite_execute_code({ readonly: true }) verification on Native
    const origNativeRoots = nativeAdapter.getAllowedIoRoots.bind(nativeAdapter);
    nativeAdapter.getAllowedIoRoots = () => [tmpDir];
    try {
      const execTool = getCodeModeTools(nativeAdapter)[0];
      expect(execTool).toBeDefined();
      const roAnalyze = (await execTool?.handler(
        {
          readonly: true,
          code: `return await sqlite.admin.analyzeCsv(${JSON.stringify(sampleCsvPath)}, { sampleRows: 2 });`,
        },
        { timestamp: new Date(), requestId: "p3-ro-analyze" },
      )) as { success: boolean; result?: Record<string, unknown> };
      expect(roAnalyze.success).toBe(true);
      if (nativeCsvAvailable) {
        expect(roAnalyze.result?.["success"]).toBe(true);
        expect(roAnalyze.result?.["columns"]).toHaveLength(3);
      } else {
        expect(roAnalyze.result?.["success"]).toBe(false);
        expect(roAnalyze.result?.["code"]).toBe("EXTENSION_MISSING");
      }

      const roCreate = (await execTool?.handler(
        {
          readonly: true,
          code: `return await sqlite.admin.createCsv("ro_blocked", ${JSON.stringify(sampleCsvPath)});`,
        },
        { timestamp: new Date(), requestId: "p3-ro-create" },
      )) as { success: boolean; result?: Record<string, unknown> };
      expect(roCreate.result?.["success"]).toBe(false);
      expect(roCreate.result?.["code"]).toBe("CODEMODE_READONLY_VIOLATION");
    } finally {
      nativeAdapter.getAllowedIoRoots = origNativeRoots;
    }
  });
});
