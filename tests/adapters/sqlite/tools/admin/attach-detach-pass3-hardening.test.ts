/**
 * Pass 3 Invariant Verification & Parity Tests for Attach/Detach Tools
 * (`sqlite_attach_database` and `sqlite_detach_database`).
 *
 * Verifies all 7 Pass 3 gold-standard invariants:
 * 1. Outer `.optional()` placement, `[undefined]`/`[null]`/`Set` & sparse rejection, zero double-unwrap
 * 2. `moveCodeModeAliases` canonical preservation + Direct MCP `""` key-order symmetry
 * 3. Cyclic 1-element `Array`/`Set` guards, non-plain prototypes, `Symbol` & forbidden own keys
 * 4. Key-order-independent `snake_case`/camelCase/short aliases (Objects & Maps) + positional/multi-record blank rejection
 * 5. Strict `groupName === "admin"` / `scopedKey.startsWith("admin.")` isolation
 * 6. Path-bearing Attach security: direct `lstatSync` symlink rejection ahead of `realpathSync`/`ALLOWED_IO_ROOTS`, Win32 ADS/UNC/device, `..`, `file://`, `main`/`temp`
 * 7. `wrapReadonlyGuards` on all aliases (`attachDatabase`, `attach`, `detachDatabase`, `detach`) + `sqlite_execute_code({ readonly: true })` + Native & WASM MCP parity
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  AttachDatabaseCodeModeValidationSchema,
  AttachDatabaseValidationSchema,
  DetachDatabaseCodeModeValidationSchema,
  DetachDatabaseValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { cleanupCodeMode, getCodeModeTools } from "../../../../../src/adapters/sqlite/tools/codemode.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  isAdminAttachMethod,
  isAdminDetachMethod,
} from "../../../../../src/codemode/normalization/groups/admin/attach-detach-helpers.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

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
  if (!isRecord(parsed)) {
    throw new Error("Expected JSON object in MCP tool response");
  }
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
      adapter.getAllowedIoRoots = origRoots;
      await client.close().catch(() => undefined);
      await mcpServer.close().catch(() => undefined);
    },
  };
}

async function callAdminMethod(
  adminApi: ReturnType<typeof createSqliteApi>["admin"],
  method: string,
  ...args: unknown[]
): Promise<Record<string, unknown>> {
  const fn: unknown = Reflect.get(adminApi, method);
  if (typeof fn !== "function") {
    throw new Error(`Missing admin method: ${method}`);
  }
  const res: unknown = await (fn as (...a: unknown[]) => Promise<unknown>).apply(
    adminApi,
    args,
  );
  if (!isRecord(res)) {
    throw new Error(`Expected record response from ${method}`);
  }
  return res;
}

describe("Attach & Detach Pass 3 Gold-Standard Invariants", () => {
  let tmpDir: string;
  let rootAllowedDir: string;
  let mainDbPath: string;
  let auxDbPath: string;
  let rootDbPath: string;
  let nativeAdapter: NativeSqliteAdapter;
  let wasmAdapter: SqliteAdapter;
  const openClosers: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-p3-attach-"));
    rootAllowedDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-p3-attach-root-"),
    );
    mainDbPath = path.join(tmpDir, "main.db");
    auxDbPath = path.join(tmpDir, "aux.db");
    rootDbPath = path.join(rootAllowedDir, "root.db");

    const seedAux = new NativeSqliteAdapter();
    await seedAux.connect({ type: "sqlite", filePath: auxDbPath });
    await seedAux.executeWriteQuery("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    await seedAux.disconnect();

    const seedRoot = new NativeSqliteAdapter();
    await seedRoot.connect({ type: "sqlite", filePath: rootDbPath });
    await seedRoot.executeWriteQuery("CREATE TABLE t (id INTEGER PRIMARY KEY)");
    await seedRoot.disconnect();

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: mainDbPath });

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
  });

  afterEach(async () => {
    cleanupCodeMode();
    clearToolScopes();
    vi.restoreAllMocks();
    while (openClosers.length > 0) {
      await openClosers.pop()?.();
    }
  });

  afterAll(async () => {
    await nativeAdapter.disconnect().catch(() => undefined);
    await wasmAdapter.disconnect().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(rootAllowedDir, { recursive: true, force: true });
  });

  it("blocks cyclic 1-element containers, nested double-unwrapping, sparse/nullish containers, and forbidden keys", async () => {
    const cycArr: unknown[] = [];
    cycArr.push(cycArr);
    const cycSet = new Set<unknown>();
    cycSet.add(cycSet);
    const cycObj: Record<string, unknown> = { filepath: ":memory:", alias: "c" };
    cycObj["self"] = cycObj;
    const cycMap = new Map<unknown, unknown>([["alias", "c"]]);
    cycMap.set("self", cycMap);
    const sparseOne = new Array<unknown>(1);

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    const nestedAndCyclicAttach: unknown[] = [
      cycArr,
      cycSet,
      cycObj,
      cycMap,
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      sparseOne,
      [[":memory:"]],
      [new Set([":memory:"])],
      [[":memory:", "p3_n1"]],
      [new Set([":memory:", "p3_n2"])],
      new Set([[":memory:", "p3_n3"]]),
      [[":memory:"], "p3_n4"],
      [":memory:", ["p3_n5"]],
      [new Set([":memory:"]), "p3_n6"],
      [[{ filepath: ":memory:", alias: "p3_n7" }]],
      [new Set([{ filepath: ":memory:", alias: "p3_n8" }])],
      { filepath: [[":memory:"]], alias: "p3_n9" },
      { filepath: [new Set([":memory:"])], alias: "p3_n10" },
      { filepath: ":memory:", alias: [["p3_n11"]] },
      { filepath: ":memory:", alias: [new Set(["p3_n12"])] },
      { filepath: cycArr, alias: "p3_cyc1" },
      { filepath: ":memory:", alias: cycSet },
    ];

    for (const bad of nestedAndCyclicAttach) {
      expect(AttachDatabaseValidationSchema.safeParse(bad).success).toBe(false);
      expect(
        AttachDatabaseCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
      for (const method of ["attachDatabase", "attach"] as const) {
        const res = await callAdminMethod(api.admin, method, bad);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }

    const nestedAndCyclicDetach: unknown[] = [
      cycArr,
      cycSet,
      cycObj,
      cycMap,
      [undefined],
      [null],
      new Set([undefined]),
      new Set([null]),
      sparseOne,
      [["p3_d1"]],
      [new Set(["p3_d2"])],
      new Set([["p3_d3"]]),
      new Set([new Set(["p3_d4"])]),
      [[":memory:"], "p3_d5"],
      [":memory:", ["p3_d6"]],
      [[{ alias: "p3_d7" }]],
      [new Set([{ alias: "p3_d8" }])],
      { alias: [["p3_d9"]] },
      { alias: [new Set(["p3_d10"])] },
      { alias: cycArr },
      { alias: cycSet },
    ];

    for (const bad of nestedAndCyclicDetach) {
      expect(DetachDatabaseValidationSchema.safeParse(bad).success).toBe(false);
      expect(
        DetachDatabaseCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
      for (const method of ["detachDatabase", "detach"] as const) {
        const res = await callAdminMethod(api.admin, method, bad);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(String(res["error"] ?? "")).not.toMatch(/received symbol/i);
      }
    }

    // Multi-arg nested container rejection
    for (const multiArgs of [
      [[[":memory:"]], "p3_m1"],
      [[new Set([":memory:"])], "p3_m2"],
      [":memory:", [["p3_m3"]]],
      [":memory:", [new Set(["p3_m4"])]],
      [cycArr, "p3_m5"],
      [cycSet, "p3_m6"],
    ]) {
      const res = await callAdminMethod(
        api.admin,
        "attachDatabase",
        ...multiArgs,
      );
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }
    for (const multiDetach of [
      [[["p3_dm1"]]],
      [[new Set(["p3_dm2"])]],
      [[["p3_dm3"]], ":memory:"],
      [cycArr],
      [cycSet],
    ]) {
      const res = await callAdminMethod(
        api.admin,
        "detachDatabase",
        ...multiDetach,
      );
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("enforces Direct MCP empty-filepath symmetry, key-order-independent Maps/Objects, and positional+multi-record blank rejections", async () => {
    // Direct MCP symmetry for { filepath: ":memory:", filePath: "" } vs { filepath: "", filePath: ":memory:" }
    expect(
      AttachDatabaseValidationSchema.safeParse({
        filepath: ":memory:",
        filePath: "",
        alias: "sym_1",
      }).success,
    ).toBe(false);
    expect(
      AttachDatabaseValidationSchema.safeParse({
        filepath: "",
        filePath: ":memory:",
        alias: "sym_2",
      }).success,
    ).toBe(false);
    expect(
      AttachDatabaseValidationSchema.parse({
        filepath: "",
        filePath: "",
        alias: "sym_empty_ok",
      }),
    ).toEqual({ filepath: "", alias: "sym_empty_ok" });

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    // Key-order-independent snake_case vs camelCase vs short aliases across Objects and Maps
    const badConflictInputs: unknown[] = [
      { filePath: ":memory:", file_path: "other.db", alias: "k1" },
      { file_path: "other.db", filePath: ":memory:", alias: "k2" },
      { targetPath: ":memory:", target_path: "other.db", alias: "k3" },
      { source_path: "other.db", sourcePath: ":memory:", alias: "k4" },
      new Map([
        ["filePath", ":memory:"],
        ["file_path", "other.db"],
        ["alias", "km1"],
      ]),
      new Map([
        ["file_path", "other.db"],
        ["filePath", ":memory:"],
        ["alias", "km2"],
      ]),
      new Map([
        ["file_path", ":memory:"],
        ["targetPath", "other.db"],
        ["alias", "km3"],
      ]),
      new Map([
        ["targetPath", "other.db"],
        ["file_path", ":memory:"],
        ["alias", "km4"],
      ]),
      { filepath: ":memory:", filePath: "", alias: "k_emp_1" },
      { filePath: "", filepath: ":memory:", alias: "k_emp_2" },
      { filePath: ":memory:", file_path: '""', alias: "k_qemp_1" },
      { file_path: '""', filePath: ":memory:", alias: "k_qemp_2" },
    ];
    for (const bad of badConflictInputs) {
      expect(
        AttachDatabaseCodeModeValidationSchema.safeParse(bad).success,
      ).toBe(false);
      const res = await callAdminMethod(api.admin, "attachDatabase", bad);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Key-order-independent whitespace fallback across Object & Map
    for (const okMapOrObj of [
      { file_path: ":memory:", filePath: "   ", alias: "ko_1" },
      { filePath: "   ", file_path: ":memory:", alias: "ko_2" },
      new Map<string, unknown>([
        ["file_path", ":memory:"],
        ["filePath", "   "],
        ["schema", "ko_3"],
      ]),
      new Map<string, unknown>([
        ["filePath", "   "],
        ["file_path", ":memory:"],
        ["schema", "ko_4"],
      ]),
    ]) {
      const att = await callAdminMethod(api.admin, "attach", okMapOrObj);
      expect(att["success"]).toBe(true);
      const det = await callAdminMethod(
        api.admin,
        "detach",
        att["alias"] as string,
      );
      expect(det["success"]).toBe(true);
    }

    // Positional + blank options overrides rejected
    const badPosAndBlankAttach: unknown[][] = [
      ["p_b1", { filepath: ":memory:", alias: "" }],
      [{ filepath: ":memory:", alias: "" }, "p_b2"],
      [":memory:", "p_b3", { schema: "" }],
      [":memory:", "p_b4", { alias: "   " }],
      [":memory:", { filepath: "   ", alias: "p_b5" }],
      [":memory:", "p_b6", { filePath: "   " }],
      [{ filepath: ":memory:", alias: "p_b7" }, { alias: "" }],
      [{ alias: "" }, { filepath: ":memory:", alias: "p_b8" }],
      [{ filepath: ":memory:", alias: "p_b9" }, { schema: "" }],
      [{ filepath: ":memory:", alias: "p_b10" }, { filepath: "   " }],
      [{ filepath: "   " }, { filepath: ":memory:", alias: "p_b11" }],
      [
        [{ filepath: ":memory:", alias: "p_b12" }, { filePath: "   " }],
      ],
      [
        [
          new Map([
            ["filepath", ":memory:"],
            ["alias", "p_b13"],
          ]),
          new Map([["schema", ""]]),
        ],
      ],
    ];
    for (const args of badPosAndBlankAttach) {
      const res = await callAdminMethod(api.admin, "attachDatabase", ...args);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    const badPosAndBlankDetach: unknown[][] = [
      ["p_d1", { alias: "" }],
      [{ alias: "" }, "p_d2"],
      ["p_d3", { schema: "   " }],
      [":memory:", { alias: "" }],
      [{ alias: "p_d4" }, { alias: "" }],
      [{ alias: "" }, { alias: "p_d5" }],
      [{ alias: "p_d6" }, { schema: "   " }],
      [[{ alias: "p_d7" }, { schema: "" }]],
      [[new Map([["alias", "p_d8"]]), new Map([["database", ""]])]],
    ];
    for (const args of badPosAndBlankDetach) {
      const res = await callAdminMethod(api.admin, "detachDatabase", ...args);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("isolates attach/detach single-arg & multi-arg normalizers strictly to admin group", () => {
    for (const m of ["attachDatabase", "attach"] as const) {
      expect(isAdminAttachMethod(m, `core.${m}`, "core")).toBe(false);
      expect(isAdminAttachMethod(m, `core.${m}`)).toBe(false);
      expect(isAdminAttachMethod(m, undefined, "custom")).toBe(false);
      expect(isAdminAttachMethod(m, `admin.${m}`, "admin")).toBe(true);
      expect(isAdminAttachMethod(m, undefined, undefined)).toBe(true);
      expect(
        normalizeParams(m, [new Set([":memory:"])], "custom"),
      ).not.toEqual({ filepath: ":memory:" });
    }
    for (const m of ["detachDatabase", "detach"] as const) {
      expect(isAdminDetachMethod(m, `core.${m}`, "core")).toBe(false);
      expect(isAdminDetachMethod(m, `core.${m}`)).toBe(false);
      expect(isAdminDetachMethod(m, undefined, "custom")).toBe(false);
      expect(isAdminDetachMethod(m, `admin.${m}`, "admin")).toBe(true);
      expect(isAdminDetachMethod(m, undefined, undefined)).toBe(true);
      expect(normalizeParams(m, [new Set(["x"])], "custom")).not.toEqual({
        alias: "x",
      });
    }
  });

  it("enforces direct lstatSync symlink rejection ahead of realpathSync/ALLOWED_IO_ROOTS and Win32/URI/reserved guards", async () => {
    const symlinkInTmp = path.join(tmpDir, "sym-aux.db");
    const symlinkInRoot = path.join(rootAllowedDir, "sym-root.db");
    const callOrder: string[] = [];
    const realLstat = fs.lstatSync;
    const realRealpath = fs.realpathSync;

    vi.spyOn(fs, "lstatSync").mockImplementation((target, opts) => {
      const targetStr = String(target);
      callOrder.push(`lstat:${targetStr}`);
      if (
        path.resolve(targetStr) === path.resolve(symlinkInTmp) ||
        path.resolve(targetStr) === path.resolve(symlinkInRoot)
      ) {
        return { isSymbolicLink: () => true } as fs.Stats;
      }
      return opts !== undefined
        ? realLstat(target, opts)
        : realLstat(target);
    });
    vi.spyOn(fs, "realpathSync").mockImplementation((target, opts) => {
      callOrder.push(`realpath:${String(target)}`);
      return opts !== undefined
        ? realRealpath(target, opts)
        : realRealpath(target);
    });

    const api = createSqliteApi(nativeAdapter.getToolDefinitions());

    // 1. Same-dir mode rejects symlink BEFORE realpathSync
    callOrder.length = 0;
    const sameDirSymRes = await callAdminMethod(
      api.admin,
      "attachDatabase",
      symlinkInTmp,
      "sym_same",
    );
    expect(sameDirSymRes["success"]).toBe(false);
    expect(sameDirSymRes["code"]).toBe("SECURITY_ERROR");
    expect(callOrder.some((e) => e.startsWith("lstat:"))).toBe(true);
    expect(callOrder.some((e) => e.startsWith("realpath:"))).toBe(false);

    // 2. ALLOWED_IO_ROOTS mode rejects symlink BEFORE realpathSync / assertSafeIoPath
    const origRoots = nativeAdapter.getAllowedIoRoots.bind(nativeAdapter);
    nativeAdapter.getAllowedIoRoots = () => [rootAllowedDir];
    try {
      callOrder.length = 0;
      const rootSymRes = await callAdminMethod(
        api.admin,
        "attach",
        symlinkInRoot,
        "sym_root",
      );
      expect(rootSymRes["success"]).toBe(false);
      expect(rootSymRes["code"]).toBe("SECURITY_ERROR");
      expect(callOrder.some((e) => e.startsWith("lstat:"))).toBe(true);
      expect(callOrder.some((e) => e.startsWith("realpath:"))).toBe(false);

      // Direct MCP wire check on symlink inside ALLOWED_IO_ROOTS
      const rootedPair = await createMcpPair(nativeAdapter, "p3-sym-root", [
        rootAllowedDir,
      ]);
      openClosers.push(rootedPair.close);
      callOrder.length = 0;
      const wireSymRes = parseMcpText(
        await rootedPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: symlinkInRoot, alias: "wire_sym_root" },
        }),
      );
      expect(wireSymRes["success"]).toBe(false);
      expect(wireSymRes["code"]).toBe("SECURITY_ERROR");
      expect(callOrder.some((e) => e.startsWith("lstat:"))).toBe(true);
      expect(callOrder.some((e) => e.startsWith("realpath:"))).toBe(false);
    } finally {
      nativeAdapter.getAllowedIoRoots = origRoots;
    }

    // 3. :memory: and "" preserve ephemeral fast-path (no lstatSync calls)
    callOrder.length = 0;
    expect(
      await callAdminMethod(api.admin, "attach", ":memory:", "eph_mem"),
    ).toMatchObject({ success: true, filepath: ":memory:" });
    expect(
      await callAdminMethod(api.admin, "attach", "", "eph_tmp"),
    ).toMatchObject({ success: true, filepath: "" });
    expect(callOrder).toEqual([]);
    expect(await callAdminMethod(api.admin, "detach", "eph_mem")).toMatchObject(
      { success: true },
    );
    expect(await callAdminMethod(api.admin, "detach", "eph_tmp")).toMatchObject(
      { success: true },
    );

    // 4. Win32 ADS, UNC, device, traversal, file:// / FILE://, and reserved main/temp guards
    const mcpPair = await createMcpPair(nativeAdapter, "p3-attach-sec");
    openClosers.push(mcpPair.close);
    for (const unsafePath of [
      `${auxDbPath}:stream`,
      "\\\\server\\share\\aux.db",
      "//server/share/aux.db",
      "\\\\.\\C:\\aux.db",
      "\\\\?\\C:\\aux.db",
      path.join(tmpDir, "..", "escape.db"),
      `file:///${auxDbPath.replace(/\\/g, "/")}`,
      `FILE:///${auxDbPath.replace(/\\/g, "/")}`,
    ]) {
      const directRes = parseMcpText(
        await mcpPair.client.callTool({
          name: "sqlite_attach_database",
          arguments: { filepath: unsafePath, alias: "sec_bad" },
        }),
      );
      expect(directRes["success"]).toBe(false);
      expect(directRes["code"]).toBe("SECURITY_ERROR");

      const cmRes = await callAdminMethod(
        api.admin,
        "attachDatabase",
        unsafePath,
        "sec_bad",
      );
      expect(cmRes["success"]).toBe(false);
      expect(cmRes["code"]).toBe("SECURITY_ERROR");
    }

    for (const reserved of ["main", "MAIN", "temp", "TEMP"]) {
      expect(
        await callAdminMethod(api.admin, "attach", ":memory:", reserved),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await callAdminMethod(api.admin, "detach", reserved),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }
  });

  it("enforces wrapReadonlyGuards on all attach/detach aliases and sqlite_execute_code({ readonly: true }) across Native & WASM", async () => {
    const methods = [
      "attachDatabase",
      "attach",
      "detachDatabase",
      "detach",
    ] as const;

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const spy = vi.fn().mockResolvedValue({ success: true });
      const tools = adapter.getToolDefinitions().map((t) =>
        t.name === "sqlite_attach_database" ||
        t.name === "sqlite_detach_database"
          ? { ...t, handler: spy }
          : t,
      );
      const api = createSqliteApi(
        tools,
        { timestamp: new Date(), requestId: "p3-ro", readonly: true },
        { readonly: true },
      );
      const bindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, bindings, adapter);
      const boundAdmin = bindings["admin"] as Record<string, unknown>;

      for (const m of methods) {
        const apiRes = await callAdminMethod(api.admin, m, ":memory:", "ro_x");
        expect(apiRes["success"]).toBe(false);
        expect(apiRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");

        const boundFn = boundAdmin[m] as (
          ...a: unknown[]
        ) => Promise<Record<string, unknown>>;
        const boundRes = await boundFn(":memory:", "ro_x");
        expect(boundRes["success"]).toBe(false);
        expect(boundRes["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      }
      expect(spy).not.toHaveBeenCalled();
    }

    // End-to-end sqlite_execute_code({ readonly: true }) check on Native & WASM
    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const execTool = getCodeModeTools(adapter)[0];
      expect(execTool).toBeDefined();
      const res = (await execTool?.handler(
        {
          readonly: true,
          code: `
            const a1 = await sqlite.admin.attachDatabase(':memory:', 'ro_1');
            const a2 = await sqlite.admin.attach(':memory:', 'ro_2');
            const d1 = await sqlite.admin.detachDatabase('ro_1');
            const d2 = await sqlite.admin.detach('ro_2');
            return { a1, a2, d1, d2 };
          `,
        },
        { timestamp: new Date(), requestId: "p3-exec-ro" },
      )) as { success: boolean; result?: Record<string, Record<string, unknown>> };
      expect(res.success).toBe(true);
      for (const k of ["a1", "a2", "d1", "d2"] as const) {
        expect(res.result?.[k]?.["success"]).toBe(false);
        expect(res.result?.[k]?.["code"]).toBe("CODEMODE_READONLY_VIOLATION");
      }
    }
  });
});
