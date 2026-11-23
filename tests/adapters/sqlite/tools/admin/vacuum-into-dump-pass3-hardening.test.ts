/**
 * Pass 3 Adversarial Hardening & Parity Tests for `sqlite_vacuum_into` (`compact`)
 * and `sqlite_dump` (`sqlDump`, `exportSql`, `exportDump`).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const fsHooks = vi.hoisted(() => ({
  onLstat: undefined as
    | ((p: string, next: typeof import("node:fs").lstatSync) => unknown)
    | undefined,
  onRealpath: undefined as
    | ((p: string, next: typeof import("node:fs").realpathSync) => unknown)
    | undefined,
  calls: [] as string[],
}));

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const wrappedLstatSync = ((...args: Parameters<typeof actual.lstatSync>) => {
    fsHooks.calls.push(`lstatSync:${String(args[0])}`);
    return fsHooks.onLstat
      ? fsHooks.onLstat(String(args[0]), actual.lstatSync)
      : actual.lstatSync(...args);
  }) as typeof actual.lstatSync;
  const wrappedRealpathSync = Object.assign(
    ((...args: Parameters<typeof actual.realpathSync>) => {
      fsHooks.calls.push(`realpathSync:${String(args[0])}`);
      return fsHooks.onRealpath
        ? fsHooks.onRealpath(String(args[0]), actual.realpathSync)
        : actual.realpathSync(...args);
    }) as typeof actual.realpathSync,
    { native: actual.realpathSync.native },
  );
  return {
    ...actual,
    lstatSync: wrappedLstatSync,
    realpathSync: wrappedRealpathSync,
    default: { ...actual, lstatSync: wrappedLstatSync, realpathSync: wrappedRealpathSync },
  };
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ToolDefinition } from "../../../../../src/types/index.js";
import {
  SqlDumpCodeModeValidationSchema,
  SqlDumpValidationSchema,
  VacuumIntoCopyCodeModeValidationSchema,
  VacuumIntoCopyValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { adminOutputPathField } from "../../../../../src/adapters/sqlite/schemas/admin/vacuum-into-dump-preprocess.js";
import { vacuumSchemaField } from "../../../../../src/adapters/sqlite/schemas/admin/vacuum-preprocess.js";
import {
  isAdminDumpMethod,
  isAdminVacuumIntoMethod,
} from "../../../../../src/codemode/normalization/groups/admin/vacuum-into-dump-helpers.js";
import { tryNormalizeAdminSingleArg } from "../../../../../src/codemode/normalization/groups/admin/single-arg-dispatch.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { createVacuumIntoTool } from "../../../../../src/adapters/sqlite/tools/admin/backup/vacuum-into.js";
import { createDumpTool } from "../../../../../src/adapters/sqlite/tools/admin/backup/dump.js";
import { createAttachDatabaseTool } from "../../../../../src/adapters/sqlite/tools/admin/attach-detach.js";
import { getCodeModeTools } from "../../../../../src/adapters/sqlite/tools/index.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";

function parseToolResponse(result: unknown): Record<string, unknown> {
  const rec = result as { content?: { type?: string; text?: string }[] };
  return JSON.parse(rec.content?.[0]?.text ?? "{}") as Record<string, unknown>;
}

function registerToolOnMcp(server: McpServer, tool: ToolDefinition): void {
  const schemaRec = tool.inputSchema as { shape?: Record<string, unknown> };
  const inputShape = (schemaRec.shape ?? tool.inputSchema) as Record<string, never>;
  server.registerTool(
    tool.name,
    { description: tool.description, inputSchema: inputShape },
    async (args: Record<string, unknown>) => ({
      content: [
        {
          type: "text",
          text: JSON.stringify(
            await tool.handler(args, { timestamp: new Date(), requestId: "p3-req" }),
          ),
        },
      ],
    }),
  );
}

async function callMcpTool(
  adapter: SqliteAdapter,
  toolName: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const server = new McpServer({ name: "p3-test", version: "1.0.0" });
  applyErrorPatch(server);
  registerToolOnMcp(server, createVacuumIntoTool(adapter));
  registerToolOnMcp(server, createDumpTool(adapter));
  for (const cmTool of getCodeModeTools(adapter)) {
    registerToolOnMcp(server, cmTool);
  }
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "p3-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    return parseToolResponse(await client.callTool({ name: toolName, arguments: args }));
  } finally {
    await client.close();
    await server.close();
  }
}

async function withDualTempAdapters(
  fn: (ctx: {
    tmpDir: string;
    nativeAdapter: NativeSqliteAdapter;
    nativeDbPath: string;
    wasmAdapter: SqliteAdapter;
    wasmDbPath: string;
  }) => Promise<void>,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-vac-dump-"));
  const nativeDbPath = path.join(tmpDir, "native.db");
  const wasmDbPath = path.join(tmpDir, "wasm.db");
  const nativeAdapter = new NativeSqliteAdapter();
  const wasmAdapter = new SqliteAdapter();
  try {
    await nativeAdapter.connect({ type: "sqlite", connectionString: nativeDbPath });
    await wasmAdapter.connect({ type: "sqlite", connectionString: wasmDbPath });
    await fn({ tmpDir, nativeAdapter, nativeDbPath, wasmAdapter, wasmDbPath });
  } finally {
    await nativeAdapter.disconnect();
    await wasmAdapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("Pass 3 Hardening: sqlite_vacuum_into & sqlite_dump", () => {
  beforeEach(() => {
    fsHooks.onLstat = undefined;
    fsHooks.onRealpath = undefined;
    fsHooks.calls = [];
  });
  afterEach(() => {
    fsHooks.onLstat = undefined;
    fsHooks.onRealpath = undefined;
    fsHooks.calls = [];
  });

  it("Inv 1 & 2: enforces outer .optional(), rejects nullish/sparse containers and double-unwraps", () => {
    expect(adminOutputPathField.optional().safeParse(undefined).success).toBe(true);
    expect(vacuumSchemaField.optional().safeParse(undefined).success).toBe(true);

    // eslint-disable-next-line no-sparse-arrays
    const rejected: unknown[] = [[undefined], [null], new Set([undefined]), new Set([null]), [,], [["nested.db"]], [new Set(["nested.db"])]];
    for (const bad of rejected) {
      expect(adminOutputPathField.safeParse(bad).success).toBe(false);
      expect(vacuumSchemaField.safeParse(bad).success).toBe(false);
    }

    const cmBad: unknown[] = [[["nested.db"]], [new Set(["nested.db"])], { outputPath: [["nested.db"]] }, { schema: new Set([["main"]]), outputPath: "out.db" }];
    for (const bad of cmBad) {
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(bad).success).toBe(false);
    }
    expect(SqlDumpCodeModeValidationSchema.safeParse([["main"], "out.sql"]).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse(["out.sql", new Set(["main"])]).success).toBe(false);
  });

  it("Inv 1 & 2: preserves Direct MCP key-order alias symmetry and canonical empty tokens", () => {
    expect(VacuumIntoCopyValidationSchema.safeParse({ targetPath: "", backupPath: "out.db" }).success).toBe(false);
    expect(VacuumIntoCopyValidationSchema.safeParse({ backupPath: "", targetPath: "out.db" }).success).toBe(false);
    expect(SqlDumpValidationSchema.safeParse({ outputPath: "out.sql", database: "", db: "main" }).success).toBe(false);
    expect(SqlDumpValidationSchema.safeParse({ outputPath: "out.sql", db: "", database: "main" }).success).toBe(false);

    const v1 = VacuumIntoCopyValidationSchema.safeParse({ outputPath: "out.db", targetPath: "" });
    const v2 = VacuumIntoCopyValidationSchema.safeParse({ targetPath: "", outputPath: "out.db" });
    expect(v1.success && v2.success).toBe(true);
    if (v1.success && v2.success) {
      expect(v1.data.outputPath).toBe("out.db");
      expect(v2.data.outputPath).toBe("out.db");
    }

    expect(SqlDumpValidationSchema.safeParse({ outputPath: "out.sql", schema: "main", db: "" }).success).toBe(true);
    expect(SqlDumpValidationSchema.safeParse({ db: "", schema: "main", outputPath: "out.sql" }).success).toBe(true);

    const qp = VacuumIntoCopyValidationSchema.safeParse({ outputPath: '""' });
    expect(qp.success && qp.data.outputPath === '""').toBe(true);
    const qs = SqlDumpValidationSchema.safeParse({ outputPath: "out.sql", schema: '""' });
    expect(qs.success && qs.data.schema === '""').toBe(true);
  });

  it("Inv 3 & 4: guards cyclic containers, forbidden keys, symbols, and blank overrides", () => {
    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    const cycSet = new Set<unknown>();
    cycSet.add(cycSet);

    expect(adminOutputPathField.safeParse(cycArr).success).toBe(false);
    expect(adminOutputPathField.safeParse(cycSet).success).toBe(false);
    expect(vacuumSchemaField.safeParse(cycArr).success).toBe(false);
    expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(cycArr).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse([cycSet]).success).toBe(false);
    expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(normalizeParams("compact", cycArr, "admin")).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse(normalizeParams("dump", [cycSet], "admin")).success).toBe(false);

    class CustomBox { outputPath = "out.db"; }
    expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(new CustomBox()).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse({ outputPath: "out.sql", [Symbol("extra")]: 1 }).success).toBe(false);

    const protoObj: Record<string, unknown> = { outputPath: "out.db" };
    Object.defineProperty(protoObj, "__proto__", { value: { polluted: true }, enumerable: true, configurable: true });
    expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(protoObj).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse({ outputPath: "out.sql", constructor: "bad" }).success).toBe(false);

    const normMap = normalizeParams("sqlDump", [new Map([["dump_path", "d.sql"], ["database", "main"]])], "admin");
    expect(normMap).toEqual({ dumpPath: "d.sql", database: "main" });
    expect(SqlDumpCodeModeValidationSchema.parse(normMap)).toEqual({ outputPath: "d.sql", schema: "main" });
    expect(SqlDumpCodeModeValidationSchema.safeParse([new Map<string, unknown>([["outputPath", [["nested.sql"]]]])]).success).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse([[new Map<string, unknown>([["outputPath", "nested.sql"]])]]).success).toBe(false);

    expect(() => normalizeParams("vacuumInto", ["out.db", { targetPath: "" }], "admin")).toThrow();
    expect(() => normalizeParams("dump", ["out.sql", { db: "" }], "admin")).toThrow();
    expect(() => normalizeParams("vacuumInto", [{ outputPath: "a.db" }, { backup_path: "" }], "admin")).toThrow();
    expect(() => normalizeParams("dump", [{ outputPath: "a.sql", schema: "main" }, { database: "" }], "admin")).toThrow();
  });

  it("Inv 5: isolates vacuumInto/compact and dump aliases to admin group only", () => {
    expect(isAdminVacuumIntoMethod("compact", "core.compact", "core")).toBe(false);
    expect(isAdminVacuumIntoMethod("vacuumInto", "schema.vacuumInto", "schema")).toBe(false);
    expect(isAdminVacuumIntoMethod("compact", "admin.compact", "admin")).toBe(true);
    expect(isAdminVacuumIntoMethod("vacuumInto", undefined, "admin")).toBe(true);

    expect(isAdminDumpMethod("dump", "core.dump", "core")).toBe(false);
    expect(isAdminDumpMethod("sqlDump", "custom.sqlDump", "custom")).toBe(false);
    expect(isAdminDumpMethod("exportSql", "schema.exportSql", "schema")).toBe(false);
    expect(isAdminDumpMethod("exportDump", "introspection.exportDump", "introspection")).toBe(false);
    expect(isAdminDumpMethod("exportSql", "admin.exportSql", "admin")).toBe(true);

    expect(tryNormalizeAdminSingleArg("a.db", "compact", "core.compact", "core")).toEqual({ handled: false });
    expect(tryNormalizeAdminSingleArg("a.sql", "dump", "custom.dump", "custom")).toEqual({ handled: false });
    expect(tryNormalizeAdminSingleArg("a.db", "compact", "admin.compact", "admin")).toEqual({ handled: true, value: { outputPath: "a.db" } });
    expect(tryNormalizeAdminSingleArg("a.sql", "exportDump", "admin.exportDump", "admin")).toEqual({ handled: true, value: { outputPath: "a.sql" } });
    const customCompact = normalizeParams("compact", [new Set(["a.db"])], "custom");
    expect(customCompact).not.toEqual({ outputPath: "a.db" });
    expect((customCompact as Record<string, unknown>).outputPath).toBeInstanceOf(Set);
    expect(normalizeParams("compact", [new Set(["a.db"])], "admin")).toEqual({ outputPath: "a.db" });
    expect(normalizeParams("exportDump", ["main", "a.sql"], "custom")).toEqual({ outputPath: "main", schema: "a.sql" });
    expect(normalizeParams("exportDump", ["main", "a.sql"], "admin")).toEqual({ outputPath: "a.sql", schema: "main" });
    expect(normalizeParams("sqlDump", [{ output_path: "a.sql", outputPath: "b.sql" }], "admin")).toEqual({ outputPath: "b.sql", output_path: "a.sql" });
    expect(normalizeParams("sqlDump", [{ output_path: "a.sql", outputPath: "b.sql" }], "custom")).toEqual({ outputPath: "b.sql" });
  });

  it("Inv 6a: checks lstatSync before realpathSync/ALLOWED_IO_ROOTS and blocks symlink active/attached DBs", async () => {
    await withDualTempAdapters(async ({ tmpDir, nativeAdapter, nativeDbPath }) => {
      const symlinkSameDir = path.join(tmpDir, "sym_same.db");
      fsHooks.onLstat = (p, next) =>
        p.includes("sym_same") ? ({ isSymbolicLink: () => true } as fs.Stats) : next(p, { throwIfNoEntry: false });

      const vacTool = createVacuumIntoTool(nativeAdapter);
      const dumpTool = createDumpTool(nativeAdapter);
      const req = { timestamp: new Date(), requestId: "p3-sec" };

      fsHooks.calls = [];
      const r1 = (await vacTool.handler({ outputPath: symlinkSameDir }, req)) as Record<string, unknown>;
      expect(r1.code).toBe("SECURITY_ERROR");
      expect(fsHooks.calls.some((c) => c.startsWith("realpathSync:"))).toBe(false);

      const origRoots = nativeAdapter.getAllowedIoRoots.bind(nativeAdapter);
      nativeAdapter.getAllowedIoRoots = () => [tmpDir];
      try {
        fsHooks.calls = [];
        const r2 = (await dumpTool.handler({ outputPath: symlinkSameDir }, req)) as Record<string, unknown>;
        expect(r2.code).toBe("SECURITY_ERROR");
        expect(fsHooks.calls.some((c) => c.startsWith("realpathSync:"))).toBe(false);

        fsHooks.onLstat = undefined;
        const linkAliasActive = path.join(tmpDir, "linkdir", "native.db");
        fs.mkdirSync(path.join(tmpDir, "linkdir"), { recursive: true });
        fsHooks.onRealpath = (p, next) =>
          path.normalize(p) === path.normalize(linkAliasActive) ? next(nativeDbPath) : next(p);

        const rVacActive = (await vacTool.handler({ outputPath: linkAliasActive }, req)) as Record<string, unknown>;
        expect(rVacActive.success).toBe(false);
        expect(String(rVacActive.error)).toMatch(/currently active database/i);

        const rDumpActive = (await dumpTool.handler({ outputPath: linkAliasActive }, req)) as Record<string, unknown>;
        expect(rDumpActive.success).toBe(false);
        expect(String(rDumpActive.error)).toMatch(/currently active database/i);

        const extraDbPath = path.join(tmpDir, "extra.db");
        const seedExtra = new NativeSqliteAdapter();
        await seedExtra.connect({ type: "sqlite", connectionString: extraDbPath });
        await seedExtra.executeWriteQuery("CREATE TABLE t (id INTEGER PRIMARY KEY)");
        await seedExtra.disconnect();
        const attachTool = createAttachDatabaseTool(nativeAdapter);
        expect((await attachTool.handler({ filePath: extraDbPath, alias: "aux" }, req) as Record<string, unknown>).success).toBe(true);

        const linkAliasAttached = path.join(tmpDir, "linkdir", "extra.db");
        fsHooks.onRealpath = (p, next) =>
          path.normalize(p) === path.normalize(linkAliasAttached) ? next(extraDbPath) : next(p);
        const rVacAttached = (await vacTool.handler({ outputPath: linkAliasAttached }, req)) as Record<string, unknown>;
        expect(rVacAttached.success).toBe(false);
        expect(String(rVacAttached.error)).toMatch(/currently attached database/i);
      } finally {
        nativeAdapter.getAllowedIoRoots = origRoots;
      }
    });
  });

  it("Inv 6b: rejects unsafe URI/?/null/Win32/traversal syntax before any fs calls", async () => {
    await withDualTempAdapters(async ({ tmpDir, nativeAdapter, nativeDbPath }) => {
      const dumpTool = createDumpTool(nativeAdapter);
      const req = { timestamp: new Date(), requestId: "bad-path" };
      const unsafeSyntaxPaths = [
        `FILE:///${nativeDbPath.replace(/\\/g, "/")}`,
        "file:out.db?mode=ro",
        "out.db?cache=shared",
        "out\0.db",
        path.join(tmpDir, "out.db:ads"),
        "\\\\server\\share\\out.db",
        "\\\\.\\nul",
        "../escape.db",
        `${tmpDir}/../escape.db`,
        `${tmpDir}\\..\\escape.db`,
      ];
      for (const badPath of unsafeSyntaxPaths) {
        fsHooks.calls = [];
        const res = (await dumpTool.handler({ outputPath: badPath }, req)) as Record<string, unknown>;
        expect(res.code).toBe("SECURITY_ERROR");
        expect(fsHooks.calls.length).toBe(0);
      }
      const escapedParent = path.join(tmpDir, "..", "escape.db");
      expect(((await dumpTool.handler({ outputPath: escapedParent }, req)) as Record<string, unknown>).code).toBe("SECURITY_ERROR");
    });
  });

  it("Inv 6c & 7: verifies SQL identifier quoting, Native/WASM/Code Mode parity, and readonly guards", async () => {
    await withDualTempAdapters(async ({ tmpDir, nativeAdapter, wasmAdapter }) => {
      for (const [label, adapter] of [
        ["native", nativeAdapter],
        ["wasm", wasmAdapter],
      ] as const) {
        await adapter.executeQuery('CREATE TABLE "weird.tbl""1 -- x" (id INTEGER PRIMARY KEY, "col""a.b" TEXT)');
        await adapter.executeQuery(`INSERT INTO "weird.tbl""1 -- x" ("col""a.b") VALUES ('x''); DROP TABLE safe; --')`);
        await adapter.executeQuery('CREATE VIEW "v.weird""1" AS SELECT "col""a.b" FROM "weird.tbl""1 -- x"');
        await adapter.executeQuery('CREATE TRIGGER "trg.weird""1" AFTER INSERT ON "weird.tbl""1 -- x" BEGIN SELECT 1; END');

        const vacOut = path.join(tmpDir, `${label}_vac.db`);
        const dumpOut = path.join(tmpDir, `${label}_dump.sql`);
        const vacRes = await callMcpTool(adapter, "sqlite_vacuum_into", { outputPath: vacOut });
        const dumpRes = await callMcpTool(adapter, "sqlite_dump", { outputPath: dumpOut });
        const tools = adapter.getToolDefinitions();
        const api = createSqliteApi(tools);
        const apiAdmin = api.admin as unknown as Record<string, (...a: unknown[]) => Promise<Record<string, unknown>>>;
        const compactRes = await apiAdmin.compact(path.join(tmpDir, `${label}_compact.db`));
        const exportRes = await apiAdmin.exportDump(path.join(tmpDir, `${label}_export.sql`));

        if (label === "native") {
          expect(vacRes.success).toBe(true);
          expect(fs.existsSync(vacOut)).toBe(true);
          expect(dumpRes.success).toBe(true);
          const sqlContent = fs.readFileSync(dumpOut, "utf8");
          expect(sqlContent).toContain('"weird.tbl""1 -- x"');
          expect(sqlContent).toContain('"v.weird""1"');
          expect(sqlContent).toContain('"trg.weird""1"');
          expect(sqlContent).toContain("DROP TABLE safe");
          expect(compactRes.success).toBe(true);
          expect(exportRes.success).toBe(true);
        } else {
          expect(vacRes).toMatchObject({ success: false, wasmLimitation: true });
          expect(dumpRes).toMatchObject({ success: false, wasmLimitation: true });
          expect(compactRes).toMatchObject({ success: false, wasmLimitation: true });
          expect(exportRes).toMatchObject({ success: false, wasmLimitation: true });
        }

        const bindings = api.createSandboxBindings();
        wrapReadonlyGuards(api, tools, bindings, adapter);
        const boundAdmin = bindings["admin"] as Record<string, (...a: unknown[]) => Promise<unknown>> | undefined;
        for (const alias of ["vacuumInto", "compact", "dump", "sqlDump", "exportSql", "exportDump"] as const) {
          const outFile = path.join(tmpDir, `${label}_ro_${alias}.out`);
          await expect(apiAdmin[alias]?.(outFile)).resolves.toMatchObject({
            success: false,
            code: "CODEMODE_READONLY_VIOLATION",
          });
          await expect(boundAdmin?.[alias]?.(outFile)).resolves.toMatchObject({
            success: false,
            code: "CODEMODE_READONLY_VIOLATION",
          });
          const cmRes = await callMcpTool(adapter, "sqlite_execute_code", {
            code: `return await sqlite.admin.${alias}(${JSON.stringify(outFile)});`,
            readonly: true,
          });
          expect(cmRes.success).toBe(true);
          expect(cmRes.result).toMatchObject({
            success: false,
            code: "CODEMODE_READONLY_VIOLATION",
          });
        }
      }
    });
  });
});
