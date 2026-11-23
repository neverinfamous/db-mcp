/**
 * Pass 3 Adversarial Code Mode, Dual-Schema, Symlink, Group-Isolation &
 * Native/WASM Parity Tests for `sqlite_restore` and `sqlite_verify_backup`.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  RestoreCodeModeValidationSchema,
  RestoreValidationSchema,
  VerifyBackupCodeModeValidationSchema,
  VerifyBackupValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { normalizeParams } from "../../../../../src/codemode/normalization/index.js";
import {
  isAdminRestoreMethod,
  isAdminVerifyBackupMethod,
} from "../../../../../src/codemode/normalization/groups/admin/restore-verify-helpers.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import { createTestAdapter, type TestAdapter } from "../../../../utils/test-adapter.js";

type AdminRvBindings = {
  restore: (...args: unknown[]) => Promise<Record<string, unknown>>;
  load: (...args: unknown[]) => Promise<Record<string, unknown>>;
  restoreBackup: (...args: unknown[]) => Promise<Record<string, unknown>>;
  verifyBackup: (...args: unknown[]) => Promise<Record<string, unknown>>;
  verify: (...args: unknown[]) => Promise<Record<string, unknown>>;
  checkBackup: (...args: unknown[]) => Promise<Record<string, unknown>>;
  backup: (...args: unknown[]) => Promise<Record<string, unknown>>;
};

const makeSparseOne = (): unknown[] => new Array<unknown>(1);
const makeSparseTwo = (first: unknown): unknown[] => {
  const arr = new Array<unknown>(2);
  arr[0] = first;
  return arr;
};
const makeExtraPropArray = (items: readonly unknown[]): unknown[] =>
  Object.defineProperty([...items], "extra", { value: 1, enumerable: true });
const makeExtraPropSet = (items: readonly unknown[]): Set<unknown> =>
  Object.defineProperty(new Set<unknown>(items), "extra", { value: 1, enumerable: true });
const makeExtraPropMap = (entries: readonly [unknown, unknown][]): Map<unknown, unknown> =>
  Object.defineProperty(new Map<unknown, unknown>(entries), "extra", { value: 1, enumerable: true });
const makeSymbolRecord = (seed: Record<string, unknown>): Record<string, unknown> =>
  Object.defineProperty({ ...seed }, Symbol("secret"), { value: "leak", enumerable: true });
const makeForbiddenKeyRecord = (
  seed: Record<string, unknown>,
  key: "__proto__" | "constructor" | "prototype",
): Record<string, unknown> =>
  Object.defineProperty({ ...seed }, key, { value: { polluted: true }, enumerable: false, configurable: true });

class CustomBox {
  sourcePath: string;
  backupPath: string;
  constructor(val: string) {
    this.sourcePath = val;
    this.backupPath = val;
  }
}

function makeAdminBindings(adapter: SqliteAdapter | TestAdapter): AdminRvBindings {
  const bindings = createSqliteApi(adapter.getToolDefinitions(), {
    timestamp: new Date(),
    requestId: "test-p3-rv-hardening",
    scopes: ["read", "write", "admin"],
  }).createSandboxBindings();
  return bindings["admin"] as AdminRvBindings;
}

async function callJsonTool(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await client.callTool({ name, arguments: args });
  if (isRecord(res.structuredContent)) return res.structuredContent;
  const content = Array.isArray(res.content) ? res.content : [];
  for (const item of content) {
    if (isRecord(item) && item["type"] === "text" && typeof item["text"] === "string") {
      const parsed: unknown = JSON.parse(item["text"]);
      if (isRecord(parsed)) return parsed;
    }
  }
  throw new Error(`Expected JSON response from ${name}`);
}

describe("sqlite_restore and sqlite_verify_backup Pass 3 hardening & parity", () => {
  let adapter: TestAdapter;
  let tmpDir: string;
  let dbPath: string;
  let bakA: string;
  let adminApi: AdminRvBindings;
  let roAdminApi: AdminRvBindings;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmcp-p3-rv-"));
    dbPath = path.join(tmpDir, "main.db");
    bakA = path.join(tmpDir, "bak_a.db");
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });
    await adapter.executeWriteQuery("CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL)");
    await adapter.executeWriteQuery("INSERT INTO orders (id, status) VALUES (1, 'paid')");

    adminApi = makeAdminBindings(adapter);
    expect((await adminApi.backup(bakA))["success"]).toBe(true);

    const allTools = adapter.getToolDefinitions();
    const roApi = createSqliteApi(allTools, {
      timestamp: new Date(),
      requestId: "test-p3-rv-ro",
      scopes: ["read", "write", "admin"],
    });
    const roBindings = roApi.createSandboxBindings();
    wrapReadonlyGuards(roApi, allTools, roBindings, adapter);
    roAdminApi = roBindings["admin"] as AdminRvBindings;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects cyclic 1-element Array/Set, [undefined], [null], nested, sparse-1, dirty, and outer optional/default containers without stack overflow", async () => {
    const cyclicObj: Record<string, unknown> = { sourcePath: bakA, backupPath: bakA };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<unknown, unknown>();
    cyclicMap.set("sourcePath", cyclicMap);
    cyclicMap.set("backupPath", cyclicMap);

    const badRestoreContainers: unknown[] = [
      [], new Set(), [undefined], [null], new Set([undefined]), new Set([null]),
      [null, bakA], [undefined, bakA], [bakA, null], [bakA, undefined], new Set([null, bakA]),
      [[bakA]], [new Set([bakA])], [[bakA], true], [bakA, [true]], ["true", "false"], [true, "no"],
      makeSparseOne(), makeSparseTwo(bakA), cyclicArray, cyclicSet, cyclicMap, cyclicObj,
      makeExtraPropArray([bakA]), makeExtraPropSet([bakA]), makeExtraPropMap([["sourcePath", bakA]]),
      new Map<unknown, unknown>([[123, bakA]]), new Map<unknown, unknown>([["__proto__", bakA]]),
      { sourcePath: [undefined] }, { sourcePath: [null] },
      { sourcePath: bakA, allowTriggers: [undefined] }, { sourcePath: bakA, allowTriggers: [null] },
      { sourcePath: bakA, allowTriggers: new Set([undefined]) }, { sourcePath: bakA, allowTriggers: new Set([null]) },
      { sourcePath: bakA, allow_triggers: [undefined] }, { sourcePath: bakA, allow_triggers: [null] },
      makeSymbolRecord({ sourcePath: bakA }),
      makeForbiddenKeyRecord({ sourcePath: bakA }, "__proto__"),
      makeForbiddenKeyRecord({ sourcePath: bakA }, "constructor"),
      makeForbiddenKeyRecord({ sourcePath: bakA }, "prototype"),
      new CustomBox(bakA),
    ];

    for (const bad of badRestoreContainers) {
      expect(RestoreCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      for (const fn of [adminApi.restore, adminApi.load, adminApi.restoreBackup]) {
        expect(await fn(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
      for (const roFn of [roAdminApi.restore, roAdminApi.load, roAdminApi.restoreBackup]) {
        expect(await roFn(bad)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      }
    }

    const badVerifyContainers: unknown[] = [
      [], new Set(), [undefined], [null], new Set([undefined]), new Set([null]),
      [null, bakA], [undefined, bakA], [bakA, null], [bakA, undefined], new Set([null, bakA]),
      [[bakA]], [new Set([bakA])], makeSparseOne(), makeSparseTwo(bakA),
      cyclicArray, cyclicSet, cyclicMap, cyclicObj,
      makeExtraPropArray([bakA]), makeExtraPropSet([bakA]), makeExtraPropMap([["backupPath", bakA]]),
      new Map<unknown, unknown>([[123, bakA]]), new Map<unknown, unknown>([["__proto__", bakA]]),
      { backupPath: [undefined] }, { backupPath: [null] },
      makeSymbolRecord({ backupPath: bakA }),
      makeForbiddenKeyRecord({ backupPath: bakA }, "__proto__"),
      makeForbiddenKeyRecord({ backupPath: bakA }, "constructor"),
      makeForbiddenKeyRecord({ backupPath: bakA }, "prototype"),
      new CustomBox(bakA), 42n,
    ];

    for (const bad of badVerifyContainers) {
      expect(VerifyBackupCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      for (const fn of [adminApi.verifyBackup, adminApi.verify, adminApi.checkBackup]) {
        expect(await fn(bad)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
      for (const roFn of [roAdminApi.verifyBackup, roAdminApi.verify, roAdminApi.checkBackup]) {
        expect(await roFn(bad)).toMatchObject({ success: false, code: "CODEMODE_READONLY_VIOLATION" });
      }
    }
  });

  it("handles canonical sentinels, key-order-independent snake_case collisions, and blank overrides", async () => {
    const sentinels = ['""', "''", "[]", [], {}, false, 0, [undefined], [null]];
    for (const s of sentinels) {
      for (const badRestore of [
        { sourcePath: s, backupPath: bakA },
        { sourcePath: s, source_path: bakA },
        { sourcePath: s, backup_path: bakA },
      ]) {
        expect(RestoreValidationSchema.safeParse(badRestore).success).toBe(false);
        expect(RestoreCodeModeValidationSchema.safeParse(badRestore).success).toBe(false);
        expect(await adminApi.restore(badRestore)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }

      for (const badVerify of [
        { backupPath: s, sourcePath: bakA },
        { backupPath: s, backup_path: bakA },
        { backupPath: s, source_path: bakA },
      ]) {
        expect(VerifyBackupValidationSchema.safeParse(badVerify).success).toBe(false);
        expect(VerifyBackupCodeModeValidationSchema.safeParse(badVerify).success).toBe(false);
        expect(await adminApi.verifyBackup(badVerify)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      }
    }

    for (const badMultiRestore of [
      [null, bakA], [undefined, bakA], [null, bakA, true], [undefined, bakA, true],
      [bakA, null, true], [bakA, [undefined]], [bakA, [null]], [[undefined], bakA],
      [bakA, { sourcePath: "" }], [bakA, { backupPath: "" }], [bakA, { source_path: "" }],
      [{ sourcePath: "" }, bakA], [{ backupPath: "" }, bakA],
      [{ sourcePath: bakA }, { sourcePath: "" }], [{ sourcePath: bakA }, { backupPath: "" }],
      [{ sourcePath: bakA, allowTriggers: "" }, true], [{ sourcePath: bakA }, { allowTriggers: "" }],
      [{ sourcePath: bakA, allow_triggers: "" }, { allowTriggers: true }],
      [{ sourcePath: bakA, allowTriggers: true }, { allowTriggers: "" }],
    ]) {
      expect(await adminApi.restore(...badMultiRestore)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }

    for (const badMultiVerify of [
      [null, bakA], [undefined, bakA], [null, { backupPath: bakA }],
      [bakA, [undefined]], [bakA, [null]], [[undefined], bakA],
      [bakA, { backupPath: "" }], [bakA, { sourcePath: "" }], [bakA, { backup_path: "" }],
      [{ backupPath: "" }, bakA], [{ sourcePath: "" }, bakA],
      [{ backupPath: bakA }, { backupPath: "" }], [{ backupPath: bakA }, { sourcePath: "" }],
    ]) {
      expect(await adminApi.verifyBackup(...badMultiVerify)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    }

    for (const goodVerifyArgs of [
      [{ backupPath: "", backup_path: bakA }],
      [{ backup_path: bakA, backupPath: "" }],
      [undefined, { backupPath: bakA }],
      [bakA, undefined],
      [bakA, { backupPath: `"${bakA}"`, sourcePath: "" }],
    ]) {
      expect(await adminApi.verifyBackup(...goodVerifyArgs)).toMatchObject({
        success: true, valid: true, integrity: "ok", backupPath: bakA,
      });
    }

    for (const goodRestoreArgs of [
      [{ sourcePath: "", source_path: bakA }],
      [{ source_path: bakA, sourcePath: "" }],
      [undefined, { sourcePath: bakA }],
      [bakA, undefined],
      [bakA, null],
      [bakA, undefined, true],
      [bakA, { sourcePath: `"${bakA}"`, backupPath: "" }, { allowTriggers: "yes" }],
    ]) {
      expect(await adminApi.restore(...goodRestoreArgs)).toMatchObject({ success: true, sourcePath: bakA });
    }
  });

  it("enforces live lstatSync symlink rejection, strict group isolation, and Native/WASM parity", async () => {
    expect(isAdminRestoreMethod("load", "geo.load", "geo")).toBe(false);
    expect(isAdminRestoreMethod("restore", "custom.restore", "custom")).toBe(false);
    expect(isAdminVerifyBackupMethod("verify", "custom.verify", "custom")).toBe(false);
    expect(isAdminVerifyBackupMethod("verifyBackup", "custom.verifyBackup", "custom")).toBe(false);
    expect(normalizeParams("load", [true], "geo")).toEqual({ forceReload: true });
    expect(normalizeParams("load", ["bak.db"], "admin")).toEqual({ sourcePath: "bak.db" });
    expect(normalizeParams("restore", ["other.db", "extra"], "custom")).toEqual({
      sourcePath: "other.db",
      allowTriggers: "extra",
    });
    expect(normalizeParams("verifyBackup", ["other.db", "extra"], "custom")).toEqual({ backupPath: "other.db" });

    const symPath = path.join(tmpDir, "sym_link_bak.db");
    const realLstatSync = fs.lstatSync;
    const lstatSpy = vi.spyOn(fs, "lstatSync").mockImplementation((target, opts) => {
      if (String(target) === symPath) return { isSymbolicLink: () => true } as fs.Stats;
      return opts !== undefined ? realLstatSync(target, opts) : realLstatSync(target);
    });
    try {
      expect(await adminApi.verifyBackup(symPath)).toMatchObject({
        success: false, code: "SECURITY_ERROR", backupPath: symPath,
      });
      expect(await adminApi.restore(symPath)).toMatchObject({
        success: false, code: "SECURITY_ERROR", sourcePath: symPath,
      });
    } finally {
      lstatSpy.mockRestore();
    }

    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    const wasmServer = new McpServer({ name: "p3-wasm-rv", version: "1.0.0" });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin", rules: [], enabledGroups: new Set(["admin"]), excludedTools: new Set(), includedTools: new Set(),
    });
    const [wClientT, wServerT] = InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({ name: "p3-wasm-rv-c", version: "1.0.0" });
    const wasmApi = makeAdminBindings(wasmAdapter);

    try {
      await Promise.all([wasmServer.connect(wServerT), wasmClient.connect(wClientT)]);
      expect(await callJsonTool(wasmClient, "sqlite_verify_backup", { backupPath: bakA })).toMatchObject({
        success: false, code: "VALIDATION_ERROR", wasmLimitation: true, backupPath: bakA,
      });
      expect(await callJsonTool(wasmClient, "sqlite_restore", { sourcePath: bakA })).toMatchObject({
        success: false, code: "VALIDATION_ERROR", wasmLimitation: true, sourcePath: bakA,
      });
      expect(await wasmApi.verifyBackup([undefined])).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmApi.restore([null])).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmApi.restore({ sourcePath: bakA, allowTriggers: [undefined] })).toMatchObject({
        success: false, code: "VALIDATION_ERROR",
      });
      expect(await wasmApi.verifyBackup(null, bakA)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(await wasmApi.restore(null, bakA)).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    } finally {
      clearToolScopes();
      await Promise.allSettled([wasmClient.close(), wasmServer.close()]);
      await wasmAdapter.disconnect();
    }
  });
});
