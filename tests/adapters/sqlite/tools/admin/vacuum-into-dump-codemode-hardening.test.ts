/**
 * Pass 2 Adversarial Code Mode, Schema & Native/WASM Parity Tests
 * for `sqlite_vacuum_into` (`vacuumInto`, `compact`) and
 * `sqlite_dump` (`dump`, `sqlDump`, `exportSql`, `exportDump`).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  SqlDumpCodeModeValidationSchema,
  SqlDumpValidationSchema,
  VacuumIntoCopyCodeModeValidationSchema,
  VacuumIntoCopyValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

type AdminVacDumpBindings = {
  vacuumInto: (...args: unknown[]) => Promise<Record<string, unknown>>;
  compact: (...args: unknown[]) => Promise<Record<string, unknown>>;
  dump: (...args: unknown[]) => Promise<Record<string, unknown>>;
  sqlDump: (...args: unknown[]) => Promise<Record<string, unknown>>;
  exportSql: (...args: unknown[]) => Promise<Record<string, unknown>>;
  exportDump: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

function makeSparseTwo<T>(first: T): unknown[] {
  const arr = new Array<unknown>(2);
  arr[0] = first;
  return arr;
}

function makeSparseOne(): unknown[] {
  return new Array<unknown>(1);
}

function makeSparseLeadingUndefined<T>(val: T): unknown[] {
  const arr = new Array<unknown>(2);
  arr[1] = val;
  return arr;
}

function makeExtraPropArray(items: readonly unknown[]): unknown[] {
  const arr = [...items];
  Object.defineProperty(arr, "extra", { value: 1, enumerable: true });
  return arr;
}

function makeExtraPropSet(items: readonly unknown[]): Set<unknown> {
  const set = new Set<unknown>(items);
  Object.defineProperty(set, "extra", { value: 1, enumerable: true });
  return set;
}

function makeExtraPropMap(
  entries: readonly [unknown, unknown][],
): Map<unknown, unknown> {
  const map = new Map<unknown, unknown>(entries);
  Object.defineProperty(map, "extra", { value: 1, enumerable: true });
  return map;
}

function makeCyclicRecord(seedPath: string): Record<string, unknown> {
  const obj: Record<string, unknown> = { outputPath: seedPath };
  obj["self"] = obj;
  return obj;
}

function makeSymbolKeyedRecord(seedPath: string): Record<string, unknown> {
  const obj: Record<string, unknown> = { outputPath: seedPath };
  Object.defineProperty(obj, Symbol("secret"), {
    value: "leak",
    enumerable: true,
  });
  return obj;
}

function makeProtoPollutedRecord(
  seedPath: string,
  key: "__proto__" | "constructor" | "prototype",
): Record<string, unknown> {
  const obj: Record<string, unknown> = { outputPath: seedPath };
  Object.defineProperty(obj, key, {
    value: { polluted: true },
    enumerable: false,
    configurable: true,
  });
  return obj;
}

class CustomBox {
  outputPath: string;
  constructor(outputPath: string) {
    this.outputPath = outputPath;
  }
}

function makeAdminBindings(adapter: SqliteAdapter | TestAdapter): AdminVacDumpBindings {
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-pass2-vac-dump",
    scopes: ["read", "write", "admin"],
  }).createSandboxBindings();
  const admin = (bindings as { admin: AdminVacDumpBindings }).admin;
  return admin;
}

async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await client.callTool({ name, arguments: args });
  if (isRecord(res.structuredContent)) {
    return res.structuredContent;
  }
  const content = Array.isArray(res.content) ? res.content : [];
  for (const item of content) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) {
        return parsed;
      }
    }
  }
  throw new Error(`Expected JSON tool output for ${name}`);
}

describe("sqlite_vacuum_into and sqlite_dump Pass 2 hardening & parity", () => {
  let adapter: TestAdapter;
  let tmpDir: string;
  let dbPath: string;
  let adminApi: AdminVacDumpBindings;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-p2-vacdump-"));
    dbPath = path.join(tmpDir, "source.db");
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.executeWriteQuery(
      "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT NOT NULL)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO notes (id, body) VALUES (1, 'hello')",
    );
    adminApi = makeAdminBindings(adapter);
  });

  afterEach(() => {
    clearToolScopes();
    vi.restoreAllMocks();
    for (const entry of fs.readdirSync(tmpDir)) {
      if (entry !== "source.db" && !entry.startsWith("source.db-")) {
        fs.rmSync(path.join(tmpDir, entry), { recursive: true, force: true });
      }
    }
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("preserves canonical quoted-empty, [], {}, false, 0 values against sibling aliases", async () => {
    const validVac = path.join(tmpDir, "canon_vac.db");
    const validDump = path.join(tmpDir, "canon_dump.sql");

    for (const badCanon of ['""', "''", "[]", [], {}, false, 0, [undefined], [null]]) {
      // Output path canonical sentinel never overwritten by sibling aliases
      const badVacObj = { outputPath: badCanon, targetPath: validVac };
      const badVacSnake = { outputPath: badCanon, output_path: validVac };
      const badDumpObj = { outputPath: badCanon, dumpPath: validDump };
      const badDumpSnake = { outputPath: badCanon, dump_path: validDump };

      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(badVacObj).success).toBe(false);
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(badVacSnake).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(badDumpObj).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(badDumpSnake).success).toBe(false);

      expect(await adminApi.vacuumInto(badVacObj)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.compact(badVacSnake)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.dump(badDumpObj)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.sqlDump(badDumpSnake)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });

      // Schema canonical sentinel never overwritten by database/alias/db siblings
      const badVacSchema = { outputPath: validVac, schema: badCanon, database: "main" };
      const badDumpSchema = { outputPath: validDump, schema: badCanon, db: "main" };
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(badVacSchema).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(badDumpSchema).success).toBe(false);
      expect(await adminApi.vacuumInto(badVacSchema)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.exportSql(badDumpSchema)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    expect(fs.existsSync(validVac)).toBe(false);
    expect(fs.existsSync(validDump)).toBe(false);
  });

  it("enforces key-order-independent snake_case conflicts across objects, Maps, and multi-arg", async () => {
    const vacA = path.join(tmpDir, "snake_a.db");
    const vacB = path.join(tmpDir, "snake_b.db");
    const dumpA = path.join(tmpDir, "snake_a.sql");
    const dumpB = path.join(tmpDir, "snake_b.sql");

    for (const vacConflict of [
      { outputPath: vacA, output_path: vacB },
      { output_path: vacB, outputPath: vacA },
      { targetPath: vacA, target_path: vacB },
      { target_path: vacB, targetPath: vacA },
      { outputPath: '""', output_path: vacA },
      { output_path: vacA, outputPath: '""' },
      new Map<string, unknown>([
        ["output_path", vacA],
        ["outputPath", vacB],
      ]),
    ]) {
      expect(await adminApi.vacuumInto(vacConflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.vacuumInto("main", vacConflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    for (const dumpConflict of [
      { outputPath: dumpA, output_path: dumpB },
      { output_path: dumpB, outputPath: dumpA },
      { dumpPath: dumpA, dump_path: dumpB },
      { dump_path: dumpB, dumpPath: dumpA },
      { outputPath: '""', dump_path: dumpA },
      { dump_path: dumpA, outputPath: '""' },
    ]) {
      expect(await adminApi.dump(dumpConflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.exportDump("main", dumpConflict)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Key-order-independent matching snake_case + camelCase + unquoted blank alias fallback succeed
    const okVac = path.join(tmpDir, "snake_ok.db");
    const okDump = path.join(tmpDir, "snake_ok.sql");
    expect(
      await adminApi.compact({ output_path: okVac, outputPath: `"${okVac}"` }),
    ).toMatchObject({ success: true, outputPath: okVac });
    expect(
      await adminApi.sqlDump({ dump_path: `"${okDump}"`, dumpPath: okDump, schema: "   ", db: "main" }),
    ).toMatchObject({ success: true, path: okDump });
  });

  it("rejects dirty/sparse/nullish containers, non-plain prototypes, Symbols, __proto__, and cycles", async () => {
    const safeVac = path.join(tmpDir, "dirty_vac.db");
    const safeDump = path.join(tmpDir, "dirty_dump.sql");
    const nonPlainProto = Object.assign(
      Object.create({ inherited: "bad" }) as Record<string, unknown>,
      { outputPath: safeVac },
    );

    const dirtySingleArgs: unknown[] = [
      [],
      new Set(),
      [undefined],
      [null],
      [null, safeVac],
      [safeVac, null],
      [undefined, safeVac],
      new Set([undefined]),
      new Set([null, safeVac]),
      makeSparseOne(),
      makeSparseTwo(safeVac),
      makeSparseLeadingUndefined(safeVac),
      makeExtraPropArray([safeVac]),
      makeExtraPropSet([safeVac]),
      makeExtraPropMap([["outputPath", safeVac]]),
      new Map<unknown, unknown>([[{ badKey: 1 }, safeVac]]),
      new Map<unknown, unknown>([["__proto__", safeVac]]),
      new CustomBox(safeVac),
      nonPlainProto,
      new Date(),
      makeCyclicRecord(safeVac),
      makeSymbolKeyedRecord(safeVac),
      makeProtoPollutedRecord(safeVac, "__proto__"),
      makeProtoPollutedRecord(safeVac, "constructor"),
      makeProtoPollutedRecord(safeVac, "prototype"),
      Symbol("vac"),
      () => safeVac,
      42n,
    ];

    for (const bad of dirtySingleArgs) {
      expect(VacuumIntoCopyValidationSchema.safeParse(bad).success).toBe(false);
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(SqlDumpValidationSchema.safeParse(bad).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(await adminApi.vacuumInto(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.dump(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }

    // Multi-arg slots reject sparse/nullish containers, non-plain opts, excess positionals, and leading nullish
    for (const [args, target] of [
      [[safeVac, [undefined]], "vac"],
      [[safeVac, [null]], "vac"],
      [[safeVac, new Set([undefined])], "vac"],
      [[safeVac, makeSparseOne()], "vac"],
      [[null, safeVac], "vac"],
      [[undefined, safeVac], "vac"],
      [[safeVac, "main", "extra"], "vac"],
      [[safeVac, { outputPath: "" }], "vac"],
      [[safeVac, { outputPath: '""' }], "vac"],
      [[safeVac, nonPlainProto], "vac"],
      [[safeDump, [undefined]], "dump"],
      [[safeDump, [null]], "dump"],
      [[null, safeDump], "dump"],
      [[safeDump, "main", "extra"], "dump"],
      [[safeDump, { dumpPath: "" }], "dump"],
      [[safeDump, makeSymbolKeyedRecord(safeDump)], "dump"],
    ] as const) {
      const res =
        target === "vac"
          ? await adminApi.vacuumInto(...args)
          : await adminApi.dump(...args);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Field-level [undefined]/[null]/empty containers fail `.optional()` outside preprocess boundary
    for (const badField of [
      { outputPath: safeVac, schema: [undefined] },
      { outputPath: safeVac, schema: [null] },
      { outputPath: safeVac, schema: new Set([undefined]) },
      { outputPath: safeVac, schema: [] },
      { outputPath: safeVac, schema: {} },
    ]) {
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(badField).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(badField).success).toBe(false);
      expect(await adminApi.vacuumInto(badField)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
      expect(await adminApi.dump(badField)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    }
  });

  it("handles positional ordering, dotted schema safety, optional trailing nullish, and method aliases", async () => {
    // ("dotted.db", "main.sub") must NOT swap main.sub into outputPath
    const dottedVacPath = path.join(tmpDir, "dotted.db");
    const dottedDumpPath = path.join(tmpDir, "dotted.sql");
    const dottedVac = VacuumIntoCopyCodeModeValidationSchema.parse([
      dottedVacPath,
      "main.sub",
    ]);
    expect(dottedVac.schema).toBe("main.sub");
    const dottedVacRes = await adminApi.vacuumInto(dottedVacPath, "main.sub");
    expect(dottedVacRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      outputPath: dottedVacPath,
    });
    expect(String(dottedVacRes["error"] ?? "")).toContain("main.sub");
    const dottedDumpRes = await adminApi.dump(dottedDumpPath, "main.sub");
    expect(dottedDumpRes).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      path: dottedDumpPath,
    });
    expect(String(dottedDumpRes["error"] ?? "")).toContain("main.sub");

    // Two explicit path positionals reject cleanly
    expect(
      await adminApi.vacuumInto(path.join(tmpDir, "p1.db"), path.join(tmpDir, "p2.db")),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    expect(
      await adminApi.dump(path.join(tmpDir, "d1.sql"), path.join(tmpDir, "d2.sql")),
    ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });

    // Canonical 3-arg, multi-record, swapped, trailing undefined/null, leading undefined+opts succeed
    const v1 = path.join(tmpDir, "pos1.db");
    const v2 = path.join(tmpDir, "pos2.db");
    const v3 = path.join(tmpDir, "pos3.db");
    const v4 = path.join(tmpDir, "pos4.db");
    const v5 = path.join(tmpDir, "pos5.db");
    const d1 = path.join(tmpDir, "pos1.sql");
    const d2 = path.join(tmpDir, "pos2.sql");
    const d3 = path.join(tmpDir, "pos3.sql");
    const d4 = path.join(tmpDir, "pos4.sql");
    const d5 = path.join(tmpDir, "pos5.sql");

    expect(await adminApi.vacuumInto(v1, "main", { schema: "main" })).toMatchObject({
      success: true,
      outputPath: v1,
    });
    expect(await adminApi.compact(v2, undefined)).toMatchObject({
      success: true,
      outputPath: v2,
    });
    expect(await adminApi.vacuumInto(v3, null)).toMatchObject({
      success: true,
      outputPath: v3,
    });
    expect(await adminApi.vacuumInto([{ outputPath: v4 }, { schema: "main" }])).toMatchObject({
      success: true,
      outputPath: v4,
    });
    expect(await adminApi.vacuumInto(undefined, "main", { outputPath: v5 })).toMatchObject({
      success: true,
      outputPath: v5,
    });

    expect(await adminApi.sqlDump(d1, "main", { schema: "main" })).toMatchObject({
      success: true,
      path: d1,
    });
    expect(await adminApi.exportSql(d2, undefined)).toMatchObject({
      success: true,
      path: d2,
    });
    expect(await adminApi.exportDump(d3, null)).toMatchObject({
      success: true,
      path: d3,
    });
    expect(await adminApi.dump([{ dumpPath: d4 }, new Map([["schema", "main"]])]) ).toMatchObject({
      success: true,
      path: d4,
    });
    expect(await adminApi.dump({ schema: "main" }, d5)).toMatchObject({
      success: true,
      path: d5,
    });
    expect(fs.readFileSync(d5, "utf8")).toContain("INSERT INTO");
  });

  it("enforces Win32 ADS/UNC/device/symlink security and Native vs WASM InMemoryTransport parity", async () => {
    for (const unsafePath of [
      path.join(tmpDir, "ads_target.db:stream"),
      "\\\\server\\share\\unc_target.db",
      "\\\\.\\pipe\\vac_dev.db",
      path.join(tmpDir, "..", "escaped_vac.db"),
    ]) {
      expect(await adminApi.vacuumInto(unsafePath)).toMatchObject({
        success: false,
        code: "SECURITY_ERROR",
      });
      expect(await adminApi.dump(unsafePath)).toMatchObject({
        success: false,
        code: "SECURITY_ERROR",
      });
    }

    // Dangling/live symlink target in same-dir mode must be rejected with SECURITY_ERROR
    const symVac = path.join(tmpDir, "dangling_vac.db");
    const symDump = path.join(tmpDir, "dangling_dump.sql");
    const realLstatSync = fs.lstatSync;
    const lstatSpy = vi.spyOn(fs, "lstatSync").mockImplementation((target, opts) => {
      const targetStr = String(target);
      if (targetStr === symVac || targetStr === symDump) {
        return { isSymbolicLink: () => true } as fs.Stats;
      }
      return opts !== undefined
        ? realLstatSync(target, opts)
        : realLstatSync(target);
    });
    try {
      expect(await adminApi.vacuumInto(symVac)).toMatchObject({
        success: false,
        code: "SECURITY_ERROR",
      });
      expect(await adminApi.dump(symDump)).toMatchObject({
        success: false,
        code: "SECURITY_ERROR",
      });
    } finally {
      lstatSpy.mockRestore();
    }

    // Native & WASM McpServer + InMemoryTransport + Code Mode parity
    const nativeServer = new McpServer({ name: "p2-native", version: "1.0.0" });
    applyErrorPatch(nativeServer);
    adapter.registerTools(nativeServer, {
      raw: "admin,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [nClientT, nServerT] = InMemoryTransport.createLinkedPair();
    const nativeClient = new Client({ name: "p2-native-c", version: "1.0.0" });

    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    const wasmServer = new McpServer({ name: "p2-wasm", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p2-wasm-c", version: "1.0.0" });
    const wasmApi = makeAdminBindings(wasmAdapter);

    try {
      await Promise.all([
        nativeServer.connect(nServerT),
        nativeClient.connect(nClientT),
        wasmServer.connect(wServerT),
        wasmClient.connect(wClientT),
      ]);

      const mcpVac = path.join(tmpDir, "mcp_vac.db");
      const mcpDump = path.join(tmpDir, "mcp_dump.sql");
      expect(
        await callToolJson(nativeClient, "sqlite_vacuum_into", { outputPath: mcpVac }),
      ).toMatchObject({ success: true, outputPath: mcpVac });
      expect(
        await callToolJson(nativeClient, "sqlite_dump", { outputPath: mcpDump }),
      ).toMatchObject({ success: true, path: mcpDump });

      // WASM Direct MCP + Code Mode gracefully report wasmLimitation on valid inputs
      expect(
        await callToolJson(wasmClient, "sqlite_vacuum_into", { outputPath: mcpVac }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR", wasmLimitation: true });
      expect(await wasmApi.compact(mcpVac)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
      });
      expect(await wasmApi.sqlDump(mcpDump)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
      });
      // Invalid canonical inputs still fail validation BEFORE wasmLimitation check
      expect(await wasmApi.vacuumInto({ outputPath: '""', targetPath: mcpVac })).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
      });
    } finally {
      await Promise.allSettled([
        nativeClient.close(),
        nativeServer.close(),
        wasmClient.close(),
        wasmServer.close(),
      ]);
      await wasmAdapter.disconnect();
    }
  });
});
