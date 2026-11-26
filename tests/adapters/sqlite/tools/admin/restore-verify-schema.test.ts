/**
 * Restore & Verify Backup Dual-Schema & MCP Integration Tests
 *
 * Verifies:
 * 1. `RestoreSchema` and `VerifyBackupSchema` are pure top-level `.strict()` `ZodObject`
 *    registration schemas exporting full `tools/list` JSON Schema property descriptions.
 * 2. `RestoreValidationSchema` and `VerifyBackupValidationSchema` handle aliases, quoted
 *    paths/booleans, container unwrapping, blank boolean rejection, and non-plain/dirty guards.
 * 3. End-to-end native `McpServer` + `InMemoryTransport` execution of `sqlite_verify_backup`
 *    and `sqlite_restore` (including triggers, FTS5, `WITHOUT ROWID`, `sqlite_sequence`,
 *    0-byte/corrupt files, active transactions, and Code Mode parity).
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  RestoreCodeModeValidationSchema,
  RestoreOutputSchema,
  RestoreSchema,
  RestoreValidationSchema,
  VerifyBackupCodeModeValidationSchema,
  VerifyBackupOutputSchema,
  VerifyBackupSchema,
  VerifyBackupValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { wrapReadonlyGuards } from "../../../../../src/adapters/sqlite/tools/codemode-readonly-guards.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { validateDdl as validateRestoreDdl } from "../../../../../src/adapters/sqlite/tools/admin/backup/restore-helpers.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function extractJsonRecord(
  result: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const items = Array.isArray(result.content) ? result.content : [];
  for (const item of items) {
    if (
      isRecord(item) &&
      item["type"] === "text" &&
      typeof item["text"] === "string"
    ) {
      const trimmed = item["text"].trim();
      const jsonText = trimmed.startsWith("{")
        ? trimmed
        : (/<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
            trimmed,
          )?.[1] ?? "");
      if (jsonText.startsWith("{")) {
        const parsed: unknown = JSON.parse(jsonText);
        if (isRecord(parsed)) {
          return parsed;
        }
      }
    }
  }
  throw new Error(`Expected JSON payload, got: ${JSON.stringify(result)}`);
}

async function createConnectedMcp(
  adapter: NativeSqliteAdapter | SqliteAdapter,
  allowedIoRoots?: string[],
): Promise<{
  server: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const server = new McpServer({
    name: "test-restore-verify",
    version: "1.0.0",
  });
  applyErrorPatch(server);
  const origGetAllowedIoRoots = adapter.getAllowedIoRoots.bind(adapter);
  if (allowedIoRoots !== undefined) {
    adapter.getAllowedIoRoots = () => allowedIoRoots;
  }
  adapter.registerTools(server, parseToolFilter("admin"));
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    server,
    client,
    close: async () => {
      adapter.getAllowedIoRoots = origGetAllowedIoRoots;
      await client.close();
      await server.close();
    },
  };
}

describe("Restore & Verify Backup Dual-Schema & MCP Integration", () => {
  let tmpDir: string;
  let mainDbPath: string;
  let validBackupPath: string;
  let emptyDbPath: string;
  let corruptHeaderDbPath: string;
  let corruptBtreeDbPath: string;
  let dirAsDbPath: string;
  let missingDbPath: string;
  let adapter: NativeSqliteAdapter;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-admin-part3-"));
    mainDbPath = path.join(tmpDir, "main.db");
    validBackupPath = path.join(tmpDir, "valid-backup.db");
    emptyDbPath = path.join(tmpDir, "empty-0bytes.db");
    corruptHeaderDbPath = path.join(tmpDir, "corrupt-header.db");
    corruptBtreeDbPath = path.join(tmpDir, "corrupt-btree.db");
    dirAsDbPath = path.join(tmpDir, "directory-as-file.db");
    missingDbPath = path.join(tmpDir, "does-not-exist.db");

    fs.writeFileSync(emptyDbPath, Buffer.alloc(0));
    fs.writeFileSync(
      corruptHeaderDbPath,
      "not a valid sqlite database header 1234567890",
    );
    fs.mkdirSync(dirAsDbPath);

    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", filePath: mainDbPath });

    const initStatements = [
      `CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        price REAL NOT NULL
      ) STRICT`,
      `CREATE TABLE items_audit (
        audit_id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_name TEXT NOT NULL
      )`,
      `CREATE TABLE kv_store (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      ) WITHOUT ROWID`,
      `CREATE INDEX idx_items_name ON items(name)`,
      `CREATE VIEW item_summary AS SELECT COUNT(*) AS cnt, COALESCE(SUM(price), 0) AS total FROM items`,
      `CREATE TRIGGER trg_items_audit AFTER INSERT ON items BEGIN
        INSERT INTO items_audit(item_name) VALUES (NEW.name);
      END`,
      `CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)`,
      `INSERT INTO items (name, price) VALUES ('Widget', 10.5), ('Gadget', 25.0)`,
      `INSERT INTO kv_store (k, v) VALUES ('mode', 'strict')`,
      `INSERT INTO docs_fts (title, body) VALUES ('Restore Guide', 'Native backup and verification')`,
    ];
    for (const stmt of initStatements) {
      await adapter.rawQuery(stmt);
    }
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports pure strict ZodObject registration schemas with complete MCP JSON Schema metadata", async () => {
    expect(RestoreSchema).toBeInstanceOf(z.ZodObject);
    expect(VerifyBackupSchema).toBeInstanceOf(z.ZodObject);

    const restoreJson = z.toJSONSchema(RestoreSchema, { io: "input" });
    expect(restoreJson["type"]).toBe("object");
    expect(restoreJson["additionalProperties"]).toBe(false);
    const restoreProps = restoreJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(restoreProps["sourcePath"]).toMatchObject({
      type: "string",
      description: expect.stringContaining("restore"),
    });
    expect(restoreProps["allowTriggers"]).toMatchObject({
      type: "boolean",
      description: expect.stringContaining("triggers"),
    });
    for (const alias of [
      "backupPath",
      "targetPath",
      "outputPath",
      "filePath",
      "filepath",
      "path",
      "file",
      "source",
      "from",
      "backup",
    ]) {
      expect(restoreProps[alias]).toMatchObject({ type: "string" });
    }

    const verifyJson = z.toJSONSchema(VerifyBackupSchema, { io: "input" });
    expect(verifyJson["type"]).toBe("object");
    expect(verifyJson["additionalProperties"]).toBe(false);
    const verifyProps = verifyJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(verifyProps["backupPath"]).toMatchObject({
      type: "string",
      description: expect.stringContaining("verify"),
    });
    for (const alias of [
      "sourcePath",
      "targetPath",
      "outputPath",
      "filePath",
      "filepath",
      "path",
      "file",
      "source",
      "backup",
    ]) {
      expect(verifyProps[alias]).toMatchObject({ type: "string" });
    }

    const mcp = await createConnectedMcp(adapter, [tmpDir]);
    try {
      const listed = await mcp.client.listTools();
      const restoreTool = listed.tools.find((t) => t.name === "sqlite_restore");
      const verifyTool = listed.tools.find(
        (t) => t.name === "sqlite_verify_backup",
      );
      expect(restoreTool?.inputSchema.properties).toHaveProperty("sourcePath");
      expect(restoreTool?.inputSchema.properties).toHaveProperty(
        "allowTriggers",
      );
      expect(restoreTool?.inputSchema.additionalProperties).toBe(false);
      expect(verifyTool?.inputSchema.properties).toHaveProperty("backupPath");
      expect(verifyTool?.inputSchema.additionalProperties).toBe(false);
    } finally {
      await mcp.close();
    }
  });

  it("preserves aliases, idempotent registration->validation roundtrips, gates Code Mode heuristics, and rejects blank/non-plain/dirty inputs", async () => {
    expect(
      RestoreValidationSchema.parse(
        RestoreSchema.parse({
          sourcePath: "  /tmp/bak.db  ",
          allowTriggers: true,
        }),
      ),
    ).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: true,
    });

    // Direct MCP does NOT strip surrounding quotes from paths
    expect(
      RestoreValidationSchema.parse(
        RestoreSchema.parse({
          sourcePath: '  "/tmp/bak.db"  ',
          allowTriggers: true,
        }),
      ),
    ).toEqual({
      sourcePath: '"/tmp/bak.db"',
      allowTriggers: true,
    });

    expect(
      RestoreValidationSchema.parse(
        RestoreSchema.parse({
          sourcePath: null,
          targetPath: "/tmp/bak.db",
          allowTriggers: null,
        }),
      ),
    ).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: false,
    });

    expect(
      RestoreValidationSchema.parse({
        sourcePath: "/tmp/bak.db",
        backupPath: "",
      }),
    ).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: false,
    });

    // Matching path aliases succeed; conflicting non-blank path aliases are rejected
    expect(
      RestoreValidationSchema.parse({
        sourcePath: "  /tmp/bak.db  ",
        backupPath: "/tmp/bak.db",
      }),
    ).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: false,
    });
    expect(
      VerifyBackupValidationSchema.parse({
        backupPath: "  /tmp/bak.db  ",
        sourcePath: "/tmp/bak.db",
      }),
    ).toEqual({
      backupPath: "/tmp/bak.db",
    });
    for (const conflictingRestore of [
      { sourcePath: "/tmp/bak1.db", backupPath: "/tmp/bak2.db" },
      { backupPath: "/tmp/bak1.db", targetPath: "/tmp/bak2.db" },
    ]) {
      expect(RestoreValidationSchema.safeParse(conflictingRestore).success).toBe(false);
      expect(
        RestoreCodeModeValidationSchema.safeParse(conflictingRestore).success,
      ).toBe(false);
    }
    for (const conflictingVerify of [
      { backupPath: "/tmp/bak1.db", sourcePath: "/tmp/bak2.db" },
      { sourcePath: "/tmp/bak1.db", targetPath: "/tmp/bak2.db" },
    ]) {
      expect(VerifyBackupValidationSchema.safeParse(conflictingVerify).success).toBe(
        false,
      );
      expect(
        VerifyBackupCodeModeValidationSchema.safeParse(conflictingVerify).success,
      ).toBe(false);
    }

    // Registration schemas shield Symbol values without leaking "received symbol"
    for (const symRes of [
      RestoreSchema.safeParse({ sourcePath: Symbol("bad") }),
      RestoreSchema.safeParse({ sourcePath: "/tmp/bak.db", allowTriggers: Symbol("bad") }),
      VerifyBackupSchema.safeParse({ backupPath: Symbol("bad") }),
    ]) {
      expect(symRes.success).toBe(false);
      if (!symRes.success) {
        expect(symRes.error.issues.map((i) => i.message).join("; ")).not.toContain(
          "received symbol",
        );
      }
    }

    expect(
      VerifyBackupValidationSchema.parse(
        VerifyBackupSchema.parse({
          backupPath: null,
          outputPath: " /tmp/bak.db ",
        }),
      ),
    ).toEqual({
      backupPath: "/tmp/bak.db",
    });

    // Direct MCP does NOT strip surrounding quotes from verify backupPath
    expect(
      VerifyBackupValidationSchema.parse(
        VerifyBackupSchema.parse({
          backupPath: null,
          outputPath: ' "/tmp/bak.db" ',
        }),
      ),
    ).toEqual({
      backupPath: '"/tmp/bak.db"',
    });

    expect(
      VerifyBackupValidationSchema.parse({
        backupPath: "/tmp/bak.db",
        outputPath: "",
      }),
    ).toEqual({
      backupPath: "/tmp/bak.db",
    });

    // Code Mode schemas retain quote stripping, snake_case, blank canonical overrides, and boolean coercions
    expect(
      RestoreCodeModeValidationSchema.parse({
        sourcePath: "",
        backupPath: ' "/tmp/bak.db" ',
        allow_triggers: '"yes"',
      }),
    ).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: true,
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse({
        backupPath: "",
        outputPath: ' "/tmp/bak.db" ',
      }),
    ).toEqual({
      backupPath: "/tmp/bak.db",
    });
    expect(RestoreCodeModeValidationSchema.parse(["/tmp/bak.db"])).toEqual({
      sourcePath: "/tmp/bak.db",
      allowTriggers: false,
    });
    expect(
      VerifyBackupCodeModeValidationSchema.parse(new Set(["/tmp/bak.db"])),
    ).toEqual({
      backupPath: "/tmp/bak.db",
    });

    // Registration RestoreSchema rejects coerced/container allowTriggers values
    for (const badRegTriggers of ["", "true", "yes", 1, 0, [true], ["true"]]) {
      expect(
        RestoreSchema.safeParse({
          sourcePath: "/tmp/bak.db",
          allowTriggers: badRegTriggers,
        }).success,
      ).toBe(false);
    }

    const invalidRestoreCases: unknown[] = [
      {},
      { sourcePath: "" },
      { sourcePath: "   " },
      { sourcePath: null },
      { sourcePath: "", backupPath: "/tmp/bak.db" },
      { source_path: "/tmp/bak.db" },
      { sourcePath: "/tmp/bak.db", allow_triggers: true },
      ["/tmp/bak.db"],
      new Set(["/tmp/bak.db"]),
      new Map([["sourcePath", "/tmp/bak.db"]]),
      { sourcePath: ["/tmp/bak.db"] },
      { sourcePath: new Set(["/tmp/bak.db"]) },
      { sourcePath: "/tmp/bak.db", allowTriggers: "" },
      { sourcePath: "/tmp/bak.db", allowTriggers: "   " },
      { sourcePath: "/tmp/bak.db", allow_triggers: "" },
      { sourcePath: "/tmp/bak.db", allowTriggers: "true" },
      { sourcePath: "/tmp/bak.db", allowTriggers: "yes" },
      { sourcePath: "/tmp/bak.db", allowTriggers: 1 },
      { sourcePath: "/tmp/bak.db", allowTriggers: 1n },
      { sourcePath: "/tmp/bak.db", allowTriggers: [true] },
      { sourcePath: "/tmp/bak.db", allowTriggers: "maybe" },
      { sourcePath: "/tmp/bak.db", allowTriggers: 2 },
      { sourcePath: "/tmp/bak.db", allowTriggers: {} },
      { sourcePath: "/tmp/bak.db", allowTriggers: new Date() },
      { sourcePath: "/tmp/bak.db", extraParam: true },
      { sourcePath: { nested: "/tmp/bak.db" } },
      { sourcePath: new Date() },
      new Date(),
      /regex/,
      new Error("err"),
      new URL("file:///tmp/bak.db"),
      new Uint8Array([1, 2]),
      Object.create({ sourcePath: "/tmp/bak.db" }),
      [new Date()],
      ["/tmp/bak.db", new Date()],
      [{ sourcePath: "/tmp/bak.db" }, { allowTriggers: true }],
      JSON.parse('{"sourcePath":"/tmp/bak.db","__proto__":{"polluted":true}}'),
      { sourcePath: "/tmp/bak.db", [Symbol("sym")]: 1 },
    ];

    for (const bad of invalidRestoreCases) {
      expect(RestoreValidationSchema.safeParse(bad).success).toBe(false);
    }

    const dirtyArray = Object.assign(["/tmp/bak.db"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["/tmp/bak.db"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["sourcePath", "/tmp/bak.db"]]), {
      extra: 1,
    });
    expect(RestoreValidationSchema.safeParse(dirtyArray).success).toBe(false);
    expect(RestoreValidationSchema.safeParse(dirtySet).success).toBe(false);
    expect(RestoreValidationSchema.safeParse(dirtyMap).success).toBe(false);
    expect(
      RestoreValidationSchema.safeParse({ sourcePath: dirtyArray }).success,
    ).toBe(false);
    expect(RestoreCodeModeValidationSchema.safeParse(dirtyArray).success).toBe(
      false,
    );
    expect(RestoreCodeModeValidationSchema.safeParse(dirtySet).success).toBe(
      false,
    );
    expect(RestoreCodeModeValidationSchema.safeParse(dirtyMap).success).toBe(
      false,
    );

    const invalidVerifyCases: unknown[] = [
      {},
      { backupPath: "" },
      { backupPath: "   " },
      { backupPath: null },
      { backupPath: "", outputPath: "/tmp/bak.db" },
      { backup_path: "/tmp/bak.db" },
      ["/tmp/bak.db"],
      new Set(["/tmp/bak.db"]),
      new Map([["backupPath", "/tmp/bak.db"]]),
      { backupPath: ["/tmp/bak.db"] },
      { backupPath: new Set(["/tmp/bak.db"]) },
      { backupPath: "/tmp/bak.db", extraParam: true },
      { backupPath: { nested: "/tmp/bak.db" } },
      { backupPath: new Date() },
      new Date(),
      ["/tmp/bak.db", "/tmp/other.db"],
      dirtyArray,
      dirtySet,
      dirtyMap,
      { backupPath: dirtyArray },
      JSON.parse('{"backupPath":"/tmp/bak.db","__proto__":{"polluted":true}}'),
      { backupPath: "/tmp/bak.db", [Symbol("sym")]: 1 },
    ];

    for (const bad of invalidVerifyCases) {
      expect(VerifyBackupValidationSchema.safeParse(bad).success).toBe(false);
    }
    expect(
      VerifyBackupCodeModeValidationSchema.safeParse(dirtyArray).success,
    ).toBe(false);
    expect(
      VerifyBackupCodeModeValidationSchema.safeParse(dirtySet).success,
    ).toBe(false);
    expect(
      VerifyBackupCodeModeValidationSchema.safeParse(dirtyMap).success,
    ).toBe(false);

    // Non-enumerable __proto__/constructor/prototype, dirty primitives, and WeakSet cycles
    // must be rejected cleanly across both Direct MCP and Code Mode schemas & handlers
    class CustomPathBox {
      sourcePath = "/tmp/bak.db";
    }
    const nonEnumProtoRestore = { sourcePath: "/tmp/bak.db" };
    Object.defineProperty(nonEnumProtoRestore, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorRestore = { sourcePath: "/tmp/bak.db" };
    Object.defineProperty(nonEnumCtorRestore, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeRestore = { sourcePath: "/tmp/bak.db" };
    Object.defineProperty(nonEnumPrototypeRestore, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorVerify = { backupPath: "/tmp/bak.db" };
    Object.defineProperty(nonEnumCtorVerify, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototypeVerify = { backupPath: "/tmp/bak.db" };
    Object.defineProperty(nonEnumPrototypeVerify, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorArray = ["/tmp/bak.db"];
    Object.defineProperty(nonEnumCtorArray, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorSet = new Set(["/tmp/bak.db"]);
    Object.defineProperty(nonEnumCtorSet, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtorMap = new Map([["sourcePath", "/tmp/bak.db"]]);
    Object.defineProperty(nonEnumCtorMap, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });

    const cyclicRestoreObj: Record<string, unknown> = {
      sourcePath: "/tmp/bak.db",
    };
    cyclicRestoreObj["self"] = cyclicRestoreObj;
    const cyclicVerifyObj: Record<string, unknown> = {
      backupPath: "/tmp/bak.db",
    };
    cyclicVerifyObj["self"] = cyclicVerifyObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("sourcePath", cyclicMap);

    const dirtyCommonPayloads: unknown[] = [
      null,
      undefined,
      42,
      Symbol("bad"),
      () => "/tmp/bak.db",
      1n,
      new Date(),
      /bak/,
      new Error("err"),
      new URL("file:///tmp/bak.db"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomPathBox(),
      Object.create({ sourcePath: "/tmp/bak.db", backupPath: "/tmp/bak.db" }),
      nonEnumCtorArray,
      nonEnumCtorSet,
      nonEnumCtorMap,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      new Map([["__proto__", "/tmp/bak.db"]]),
      new Map([["constructor", "/tmp/bak.db"]]),
      new Map([["prototype", "/tmp/bak.db"]]),
      { [Symbol("sym")]: "/tmp/bak.db" },
      JSON.parse('{"__proto__":{"polluted":true}}'),
    ];

    const sparseArray: unknown[] = [];
    sparseArray[1] = "/tmp/bak.db";

    const dirtyRestoreInputs: unknown[] = [
      ...dirtyCommonPayloads,
      sparseArray,
      { sourcePath: sparseArray },
      { sourcePath: "/tmp/bak.db", constructor: "polluted" },
      { sourcePath: "/tmp/bak.db", prototype: "polluted" },
      nonEnumProtoRestore,
      nonEnumCtorRestore,
      nonEnumPrototypeRestore,
      cyclicRestoreObj,
      { sourcePath: cyclicArray },
      { sourcePath: cyclicSet },
      { sourcePath: {} },
      { sourcePath: ["/tmp/a.db", "/tmp/b.db"] },
      { sourcePath: Symbol("bad") },
      { sourcePath: () => "/tmp/bak.db" },
      { sourcePath: 42n },
      { sourcePath: new Int32Array([1]) },
      { sourcePath: "/tmp/bak.db", allowTriggers: {} },
      { sourcePath: "/tmp/bak.db", allowTriggers: ["true", "false"] },
      { sourcePath: "/tmp/bak.db", allowTriggers: Symbol("bad") },
      { sourcePath: "/tmp/bak.db", allowTriggers: () => true },
      { sourcePath: "/tmp/bak.db", allowTriggers: cyclicArray },
    ];

    const dirtyVerifyInputs: unknown[] = [
      ...dirtyCommonPayloads,
      sparseArray,
      { backupPath: sparseArray },
      { backupPath: "/tmp/bak.db", constructor: "polluted" },
      { backupPath: "/tmp/bak.db", prototype: "polluted" },
      nonEnumCtorVerify,
      nonEnumPrototypeVerify,
      cyclicVerifyObj,
      { backupPath: cyclicArray },
      { backupPath: cyclicSet },
      { backupPath: {} },
      { backupPath: ["/tmp/a.db", "/tmp/b.db"] },
      { backupPath: Symbol("bad") },
      { backupPath: () => "/tmp/bak.db" },
      { backupPath: 42n },
      { backupPath: new Int32Array([1]) },
    ];

    const toolMap = new Map(
      adapter.getToolDefinitions().map((t) => [t.name, t.handler]),
    );
    const restoreHandler = toolMap.get("sqlite_restore");
    const verifyHandler = toolMap.get("sqlite_verify_backup");
    expect(restoreHandler).toBeDefined();
    expect(verifyHandler).toBeDefined();
    const directCtx = { timestamp: new Date(), requestId: "dirty-guard-test" };
    const codeModeCtx = {
      timestamp: new Date(),
      requestId: "dirty-guard-cm-test",
      isCodeMode: true,
    };

    for (const bad of dirtyRestoreInputs) {
      const directParsed = RestoreValidationSchema.safeParse(bad);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(
          directParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const cmParsed = RestoreCodeModeValidationSchema.safeParse(bad);
      expect(cmParsed.success).toBe(false);
      if (!cmParsed.success) {
        expect(
          cmParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      if (restoreHandler) {
        for (const ctxObj of [directCtx, codeModeCtx]) {
          const res = (await restoreHandler(bad, ctxObj)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(res["sourcePath"]).toBe("");
          expect(String(res["error"])).not.toContain("received symbol");
        }
      }
    }

    for (const bad of dirtyVerifyInputs) {
      const directParsed = VerifyBackupValidationSchema.safeParse(bad);
      expect(directParsed.success).toBe(false);
      if (!directParsed.success) {
        expect(
          directParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      const cmParsed = VerifyBackupCodeModeValidationSchema.safeParse(bad);
      expect(cmParsed.success).toBe(false);
      if (!cmParsed.success) {
        expect(
          cmParsed.error.issues.map((i) => i.message).join("; "),
        ).not.toContain("received symbol");
      }
      if (verifyHandler) {
        for (const ctxObj of [directCtx, codeModeCtx]) {
          const res = (await verifyHandler(bad, ctxObj)) as Record<
            string,
            unknown
          >;
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["category"]).toBe("validation");
          expect(res["recoverable"]).toBe(false);
          expect(res["backupPath"]).toBe("");
          expect(String(res["error"])).not.toContain("received symbol");
        }
      }
    }

    // Code Mode retains 1n/0n BigInt boolean coercions for allowTriggers while Direct rejects 1n
    expect(
      RestoreCodeModeValidationSchema.parse({
        sourcePath: "/tmp/bak.db",
        allowTriggers: 1n,
      }),
    ).toEqual({ sourcePath: "/tmp/bak.db", allowTriggers: true });
    expect(
      RestoreValidationSchema.safeParse({
        sourcePath: "/tmp/bak.db",
        allowTriggers: 1n,
      }).success,
    ).toBe(false);
  });

  it("verifies and restores databases over real MCP InMemoryTransport while guarding edge and error cases", async () => {
    const mcp = await createConnectedMcp(adapter, [tmpDir]);
    try {
      const bakRes = extractJsonRecord(
        await mcp.client.callTool({
          name: "sqlite_backup",
          arguments: { targetPath: validBackupPath },
        }),
      );
      expect(bakRes["success"]).toBe(true);

      const rawBak = fs.readFileSync(validBackupPath);
      const corruptChunk = Buffer.from(rawBak.subarray(0, Math.min(rawBak.length, 32768)));
      if (corruptChunk.length > 8192) {
        corruptChunk.fill(0xff, 4200, 8192);
      }
      fs.writeFileSync(corruptBtreeDbPath, corruptChunk);

      // Verify happy paths (primary, alias, null canonical + alias, whitespace-trimmed)
      for (const args of [
        { backupPath: validBackupPath },
        { sourcePath: validBackupPath },
        { backupPath: null, outputPath: `  ${validBackupPath}  ` },
      ]) {
        const res = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: args,
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: true,
          valid: true,
          integrity: "ok",
        });
        expect(res["pageCount"]).toBeGreaterThan(0);
        expect(res["pageSize"]).toBeGreaterThan(0);
      }

      // Verify error / invalid backup edge cases
      const verifyEmpty = extractJsonRecord(
        await mcp.client.callTool({
          name: "sqlite_verify_backup",
          arguments: { backupPath: emptyDbPath },
        }),
      );
      expect(VerifyBackupOutputSchema.safeParse(verifyEmpty).success).toBe(true);
      expect(verifyEmpty).toMatchObject({
        success: true,
        valid: false,
        pageCount: 0,
        pageSize: 0,
        integrity: "errors_found",
      });

      for (const [args, expectedCode] of [
        [{}, "VALIDATION_ERROR"],
        [{ backupPath: "" }, "VALIDATION_ERROR"],
        [{ backupPath: "", outputPath: validBackupPath }, "VALIDATION_ERROR"],
        [{ backup_path: validBackupPath }, "VALIDATION_ERROR"],
        [{ backupPath: `"${validBackupPath}"` }, "SECURITY_ERROR"],
        [{ backupPath: corruptHeaderDbPath }, "ATTACH_FAILED"],
        [{ backupPath: corruptBtreeDbPath }, "ATTACH_FAILED"],
        [{ backupPath: missingDbPath }, "FILE_NOT_FOUND"],
        [{ backupPath: dirAsDbPath }, "FILE_NOT_FOUND"],
        [{ backupPath: mainDbPath }, "INVALID_SOURCE"],
        [{ backupPath: "../outside.db" }, "SECURITY_ERROR"],
        [{ backupPath: `file:///${validBackupPath.replaceAll("\\", "/")}` }, "SECURITY_ERROR"],
        [{ backupPath: `${validBackupPath}:ads.db` }, "SECURITY_ERROR"],
        [{ backupPath: "\\\\.\\C:\\temp\\bak.db" }, "SECURITY_ERROR"],
        [{ backupPath: "\\\\server\\share\\bak.db" }, "SECURITY_ERROR"],
        [{ backupPath: validBackupPath, sourcePath: mainDbPath }, "VALIDATION_ERROR"],
      ] as const) {
        const errRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: args,
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(errRes).success).toBe(true);
        expect(errRes["success"]).toBe(false);
        expect(errRes["code"]).toBe(expectedCode);
      }

      // Restore error paths BEFORE mutating data (verify data remains intact!)
      for (const [args, expectedCode] of [
        [{}, "VALIDATION_ERROR"],
        [{ sourcePath: "" }, "VALIDATION_ERROR"],
        [{ sourcePath: "", backupPath: validBackupPath }, "VALIDATION_ERROR"],
        [{ source_path: validBackupPath }, "VALIDATION_ERROR"],
        [{ sourcePath: `"${validBackupPath}"` }, "SECURITY_ERROR"],
        [{ sourcePath: corruptHeaderDbPath }, "ATTACH_FAILED"],
        [{ sourcePath: corruptBtreeDbPath }, "ATTACH_FAILED"],
        [{ sourcePath: missingDbPath }, "FILE_NOT_FOUND"],
        [{ sourcePath: dirAsDbPath }, "FILE_NOT_FOUND"],
        [{ sourcePath: mainDbPath }, "INVALID_SOURCE"],
        [{ sourcePath: "../outside.db" }, "SECURITY_ERROR"],
        [
          { sourcePath: `file:///${validBackupPath.replaceAll("\\", "/")}` },
          "SECURITY_ERROR",
        ],
        [{ sourcePath: `${validBackupPath}:ads.db` }, "SECURITY_ERROR"],
        [{ sourcePath: "\\\\.\\C:\\temp\\bak.db" }, "SECURITY_ERROR"],
        [{ sourcePath: "\\\\server\\share\\bak.db" }, "SECURITY_ERROR"],
        [{ sourcePath: validBackupPath, backupPath: mainDbPath }, "VALIDATION_ERROR"],
        [{ sourcePath: validBackupPath, allowTriggers: "" }, "VALIDATION_ERROR"],
        [{ sourcePath: validBackupPath, allowTriggers: "true" }, "VALIDATION_ERROR"],
        [{ sourcePath: validBackupPath, allow_triggers: true }, "VALIDATION_ERROR"],
        [
          { sourcePath: validBackupPath, allowTriggers: "maybe" },
          "VALIDATION_ERROR",
        ],
        [{ sourcePath: validBackupPath, extraKey: true }, "VALIDATION_ERROR"],
      ] as const) {
        const errRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: args,
          }),
        );
        expect(RestoreOutputSchema.safeParse(errRes).success).toBe(true);
        expect(errRes["success"]).toBe(false);
        expect(errRes["code"]).toBe(expectedCode);
      }

      const emptyRestoreRes = extractJsonRecord(
        await mcp.client.callTool({
          name: "sqlite_restore",
          arguments: { sourcePath: emptyDbPath },
        }),
      );
      expect(RestoreOutputSchema.safeParse(emptyRestoreRes).success).toBe(true);
      expect(emptyRestoreRes["success"]).toBe(false);

      const intactItems = await adapter.executeReadQuery(
        "SELECT name FROM items ORDER BY id",
      );
      expect(intactItems.rows?.map((r) => r["name"])).toEqual([
        "Widget",
        "Gadget",
      ]);

      // Active transaction guard: sqlite_verify_backup & sqlite_restore must fail cleanly without modifying data
      await adapter.rawQuery("BEGIN");
      try {
        const verifyTxErrRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: { backupPath: validBackupPath },
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(verifyTxErrRes).success).toBe(
          true,
        );
        expect(verifyTxErrRes["success"]).toBe(false);
        expect(verifyTxErrRes["code"]).toBe("TRANSACTION_CONFLICT");

        const txErrRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: { sourcePath: validBackupPath },
          }),
        );
        expect(RestoreOutputSchema.safeParse(txErrRes).success).toBe(true);
        expect(txErrRes["success"]).toBe(false);
        expect(txErrRes["code"]).toBe("TRANSACTION_CONFLICT");
      } finally {
        await adapter.rawQuery("ROLLBACK");
      }

      // Mutate database state then restore without triggers
      for (const stmt of [
        "DROP VIEW item_summary",
        "DROP TRIGGER trg_items_audit",
        "DELETE FROM items",
        "DELETE FROM items_audit",
        "INSERT INTO items (name, price) VALUES ('Mutated', 999)",
      ]) {
        await adapter.rawQuery(stmt);
      }

      const restoreDefault = extractJsonRecord(
        await mcp.client.callTool({
          name: "sqlite_restore",
          arguments: { backupPath: validBackupPath },
        }),
      );
      expect(RestoreOutputSchema.safeParse(restoreDefault).success).toBe(true);
      expect(restoreDefault["success"]).toBe(true);

      const restoredRows = await adapter.executeReadQuery(
        "SELECT name, price FROM items ORDER BY id",
      );
      expect(restoredRows.rows).toEqual([
        { name: "Widget", price: 10.5 },
        { name: "Gadget", price: 25 },
      ]);
      const viewCheck = await adapter.executeReadQuery(
        "SELECT cnt, total FROM item_summary",
      );
      expect(viewCheck.rows).toEqual([{ cnt: 2, total: 35.5 }]);
      const kvCheck = await adapter.executeReadQuery(
        "SELECT k, v FROM kv_store",
      );
      expect(kvCheck.rows).toEqual([{ k: "mode", v: "strict" }]);
      const ftsCheck = await adapter.executeReadQuery(
        "SELECT title FROM docs_fts WHERE docs_fts MATCH 'Native'",
      );
      expect(ftsCheck.rows).toEqual([{ title: "Restore Guide" }]);
      const triggersAfterDefault = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'trigger'",
      );
      expect(triggersAfterDefault.rows).toHaveLength(0);

      // Restore WITH allowTriggers: true
      const restoreWithTriggers = extractJsonRecord(
        await mcp.client.callTool({
          name: "sqlite_restore",
          arguments: { sourcePath: validBackupPath, allowTriggers: true },
        }),
      );
      expect(RestoreOutputSchema.safeParse(restoreWithTriggers).success).toBe(
        true,
      );
      expect(restoreWithTriggers["success"]).toBe(true);

      const triggersAfterAllow = await adapter.executeReadQuery(
        "SELECT name FROM sqlite_master WHERE type = 'trigger'",
      );
      expect(triggersAfterAllow.rows?.map((r) => r["name"])).toEqual([
        "trg_items_audit",
      ]);

      await adapter.rawQuery(
        "INSERT INTO items (name, price) VALUES ('PostRestore', 5.0)",
      );
      const auditCheck = await adapter.executeReadQuery(
        "SELECT item_name FROM items_audit",
      );
      expect(auditCheck.rows?.map((r) => r["item_name"])).toContain(
        "PostRestore",
      );

      // Verify Code Mode parity through createSqliteApi sandbox bindings
      const api = createSqliteApi(adapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-cm-admin-part3",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          verifyBackup: (
            ...args: unknown[]
          ) => Promise<Record<string, unknown>>;
          restore: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };
      const codeVerify = await api.admin.verifyBackup(validBackupPath);
      expect(codeVerify).toMatchObject({
        success: true,
        valid: true,
        integrity: "ok",
      });
      const codeVerifyQuoted = await api.admin.verifyBackup(`"${validBackupPath}"`);
      expect(codeVerifyQuoted).toMatchObject({
        success: true,
        valid: true,
        integrity: "ok",
      });
      const codeRestore = await api.admin.restore(validBackupPath, true);
      expect(codeRestore).toMatchObject({ success: true });
      const codeRestoreQuoted = await api.admin.restore(
        { source_path: `"${validBackupPath}"`, allow_triggers: '"yes"' },
      );
      expect(codeRestoreQuoted).toMatchObject({ success: true });
    } finally {
      await mcp.close();
    }
  });

  it("restores VACUUM INTO backups repeatedly when FTS5 shadow tables precede virtual tables in sqlite_master", async () => {
    const ftsDbPath = path.join(tmpDir, "fts-vacuum-main.db");
    const ftsBackupPath = path.join(tmpDir, "fts-vacuum-backup.db");
    const ftsAdapter = new NativeSqliteAdapter();
    await ftsAdapter.connect({ type: "sqlite", filePath: ftsDbPath });

    try {
      for (const stmt of [
        `CREATE TABLE articles (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL)`,
        `CREATE VIRTUAL TABLE articles_fts USING fts5(title, body, content='articles', content_rowid='id', tokenize="unicode61")`,
        `CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(body)`,
        `INSERT INTO articles (title, body) VALUES ('Alpha', 'SQLite virtual table restore')`,
        `INSERT INTO articles_fts (articles_fts) VALUES ('rebuild')`,
        `INSERT INTO "weird "" fts name" (body) VALUES ('quoted fts payload')`,
      ]) {
        await ftsAdapter.rawQuery(stmt);
      }

      const mcp = await createConnectedMcp(ftsAdapter, [tmpDir]);
      try {
        const bakRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_backup",
            arguments: { targetPath: ftsBackupPath },
          }),
        );
        expect(bakRes["success"]).toBe(true);

        // Mutate data, restore once (reordering main.sqlite_master via VACUUM INTO backup),
        // then restore a SECOND time over the already-reordered main DB.
        await ftsAdapter.rawQuery("DELETE FROM articles");
        await ftsAdapter.rawQuery(`DELETE FROM "weird "" fts name"`);

        for (let pass = 1; pass <= 2; pass++) {
          const res = extractJsonRecord(
            await mcp.client.callTool({
              name: "sqlite_restore",
              arguments: { sourcePath: ftsBackupPath },
            }),
          );
          expect(RestoreOutputSchema.safeParse(res).success).toBe(true);
          expect(res["success"], `pass ${pass}`).toBe(true);
          expect(res["skippedTables"], `pass ${pass}`).toBeUndefined();

          const extFts = await ftsAdapter.executeReadQuery(
            "SELECT title FROM articles_fts WHERE articles_fts MATCH 'restore'",
          );
          expect(extFts.rows).toEqual([{ title: "Alpha" }]);

          const weirdFts = await ftsAdapter.executeReadQuery(
            `SELECT body FROM "weird "" fts name" WHERE "weird "" fts name" MATCH 'quoted'`,
          );
          expect(weirdFts.rows).toEqual([{ body: "quoted fts payload" }]);
        }

        // Verify validateDdl skips unauthorized triggers (e.g. load_extension) even when allowTriggers: true
        const evilBakPath = path.join(tmpDir, "fts-evil-trigger-bak.db");
        const evilSrc = new NativeSqliteAdapter();
        await evilSrc.connect({ type: "sqlite", filePath: evilBakPath });
        try {
          await evilSrc.rawQuery("CREATE TABLE safe_tbl (id INTEGER PRIMARY KEY)");
          await evilSrc.rawQuery(
            `CREATE TRIGGER trg_evil AFTER INSERT ON safe_tbl BEGIN SELECT load_extension('evil'); END`,
          );
        } finally {
          await evilSrc.disconnect();
        }
        const evilRes = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: { sourcePath: evilBakPath, allowTriggers: true },
          }),
        );
        expect(evilRes["success"]).toBe(true);
        expect(evilRes["skippedTables"]).toEqual([
          expect.stringContaining("trg_evil (Trigger error: DDL validation failed:"),
        ]);
        const installedEvilTrg = await ftsAdapter.executeReadQuery(
          "SELECT name FROM sqlite_master WHERE type='trigger' AND name='trg_evil'",
        );
        expect(installedEvilTrg.rows).toHaveLength(0);
      } finally {
        await mcp.close();
      }
    } finally {
      await ftsAdapter.disconnect();
    }
  });

  it("verifies and restores real contentless FTS4 backups while still catching corruption and same-dir security errors", async () => {
    const fts4DbPath = path.join(tmpDir, "fts4-source.db");
    const fts4CorruptPath = path.join(tmpDir, "fts4-corrupt-sibling.db");
    const targetDbPath = path.join(tmpDir, "fts4-target.db");

    const srcAdapter = new NativeSqliteAdapter();
    await srcAdapter.connect({ type: "sqlite", filePath: fts4DbPath });
    let corruptPages: number[] = [];
    try {
      await srcAdapter.rawQuery(
        "CREATE VIRTUAL TABLE docs_cl_fts4 USING fts4(content='', body)",
      );
      await srcAdapter.rawQuery(
        "INSERT INTO docs_cl_fts4(docid, body) VALUES (1, 'contentless fts4 restore guide')",
      );
      await srcAdapter.rawQuery(
        "CREATE TABLE big_tbl (id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL)",
      );
      await srcAdapter.rawQuery("CREATE INDEX idx_big ON big_tbl(code)");
      for (let i = 1; i <= 350; i++) {
        await srcAdapter.executeWriteQuery(
          "INSERT INTO big_tbl (name, code) VALUES (?, ?)",
          [`Item ${i} ${"x".repeat(60)}`, `C_${String(i).padStart(4, "0")}`],
        );
      }
      const pageRows = await srcAdapter.executeReadQuery(
        "SELECT DISTINCT pageno FROM dbstat WHERE name IN ('big_tbl', 'idx_big') AND pageno > 1 ORDER BY pageno DESC LIMIT 2",
      );
      corruptPages = (pageRows.rows ?? [])
        .map((r) => Number(r["pageno"]))
        .filter((n) => Number.isFinite(n) && n > 1);
    } finally {
      await srcAdapter.disconnect();
    }

    const corruptBuf = fs.readFileSync(fts4DbPath);
    for (const pageno of corruptPages) {
      const off = (pageno - 1) * 4096 + 100;
      if (corruptBuf.length > off + 256) {
        corruptBuf.fill(0x5a, off, off + 256);
      }
    }
    fs.writeFileSync(fts4CorruptPath, corruptBuf);

    const targetAdapter = new NativeSqliteAdapter();
    await targetAdapter.connect({ type: "sqlite", filePath: targetDbPath });
    try {
      // 1. Verify same-dir fallback (allowedIoRoots === undefined) returns SECURITY_ERROR
      const origRoots = targetAdapter.getAllowedIoRoots();
      targetAdapter.getAllowedIoRoots = () => undefined;
      const sameDirMcp = await createConnectedMcp(targetAdapter);
      try {
        for (const [toolName, pathKey] of [
          ["sqlite_verify_backup", "backupPath"],
          ["sqlite_restore", "sourcePath"],
        ] as const) {
          for (const badPath of [
            "../outside.db",
            `file:///${fts4DbPath.replaceAll("\\", "/")}`,
            `${fts4DbPath}:ads.db`,
            "\\\\.\\C:\\temp\\bak.db",
            "\\\\server\\share\\bak.db",
          ]) {
            const secRes = extractJsonRecord(
              await sameDirMcp.client.callTool({
                name: toolName,
                arguments: { [pathKey]: badPath },
              }),
            );
            expect(secRes["success"]).toBe(false);
            expect(secRes["code"]).toBe("SECURITY_ERROR");
          }
        }
      } finally {
        await sameDirMcp.close();
        targetAdapter.getAllowedIoRoots = () => origRoots;
      }

      // 2. Verify & restore real contentless FTS4 backup with allowedIoRoots
      const mcp = await createConnectedMcp(targetAdapter, [tmpDir]);
      try {
        const verifyHealthy = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: { backupPath: fts4DbPath },
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(verifyHealthy).success).toBe(
          true,
        );
        expect(verifyHealthy).toMatchObject({
          success: true,
          valid: true,
          integrity: "ok",
        });

        const restoreHealthy = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: { sourcePath: fts4DbPath },
          }),
        );
        expect(RestoreOutputSchema.safeParse(restoreHealthy).success).toBe(
          true,
        );
        expect(restoreHealthy["success"]).toBe(true);

        const matchRes = await targetAdapter.executeReadQuery(
          "SELECT docid FROM docs_cl_fts4 WHERE docs_cl_fts4 MATCH 'contentless'",
        );
        expect(matchRes.rows).toEqual([{ docid: 1 }]);

        // 3. Contentless FTS4 must NOT mask real corruption in sibling tables
        const verifyCorrupt = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: { backupPath: fts4CorruptPath },
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(verifyCorrupt).success).toBe(
          true,
        );
        expect(verifyCorrupt).toMatchObject({
          success: true,
          valid: false,
          integrity: "errors_found",
        });

        const restoreCorrupt = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: { sourcePath: fts4CorruptPath },
          }),
        );
        expect(RestoreOutputSchema.safeParse(restoreCorrupt).success).toBe(
          true,
        );
        expect(restoreCorrupt["success"]).toBe(false);
        expect(restoreCorrupt["code"]).toBe("CORRUPT_BACKUP");
      } finally {
        await mcp.close();
      }
    } finally {
      await targetAdapter.disconnect();
    }
  });

  it("maintains Native/WASM MCP InMemoryTransport and Code Mode parity for sqlite_verify_backup and sqlite_restore", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    const mcp = await createConnectedMcp(wasmAdapter);
    try {
      const listed = await mcp.client.listTools();
      const restoreTool = listed.tools.find((t) => t.name === "sqlite_restore");
      const verifyTool = listed.tools.find(
        (t) => t.name === "sqlite_verify_backup",
      );
      expect(restoreTool?.inputSchema.additionalProperties).toBe(false);
      expect(verifyTool?.inputSchema.additionalProperties).toBe(false);

      // Valid Direct MCP payloads return structured WASM limitation fallback
      for (const args of [
        { backupPath: validBackupPath },
        { sourcePath: validBackupPath },
        { backupPath: null, outputPath: `  ${validBackupPath}  ` },
      ]) {
        const res = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: args,
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          wasmLimitation: true,
          backupPath: validBackupPath,
        });
      }

      for (const args of [
        { sourcePath: validBackupPath },
        { backupPath: validBackupPath, allowTriggers: true },
        { sourcePath: null, from: `  ${validBackupPath}  `, allowTriggers: null },
      ]) {
        const res = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: args,
          }),
        );
        expect(RestoreOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          wasmLimitation: true,
          sourcePath: validBackupPath,
        });
      }

      // Invalid / Code-Mode-gated Direct MCP inputs fail with structured VALIDATION_ERROR (no -32602 leaks)
      for (const badVerify of [
        {},
        { backupPath: "" },
        { backupPath: "", outputPath: validBackupPath },
        { backupPath: validBackupPath, sourcePath: mainDbPath },
        { backup_path: validBackupPath },
        { backupPath: validBackupPath, extraParam: true },
      ]) {
        const res = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_verify_backup",
            arguments: badVerify,
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(res).success).toBe(true);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["wasmLimitation"]).toBeUndefined();
      }

      for (const badRestore of [
        {},
        { sourcePath: "" },
        { sourcePath: "", backupPath: validBackupPath },
        { sourcePath: validBackupPath, backupPath: mainDbPath },
        { source_path: validBackupPath },
        { sourcePath: validBackupPath, allowTriggers: "true" },
        { sourcePath: validBackupPath, allow_triggers: true },
        { sourcePath: validBackupPath, extraKey: true },
      ]) {
        const res = extractJsonRecord(
          await mcp.client.callTool({
            name: "sqlite_restore",
            arguments: badRestore,
          }),
        );
        expect(RestoreOutputSchema.safeParse(res).success).toBe(true);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["wasmLimitation"]).toBeUndefined();
      }

      // WASM Code Mode bindings maintain wasmLimitation parity
      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-wasm-cm-restore-verify",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          verifyBackup: (...args: unknown[]) => Promise<Record<string, unknown>>;
          restore: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };
      expect(await wasmApi.admin.verifyBackup(validBackupPath)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
        backupPath: validBackupPath,
      });
      expect(await wasmApi.admin.restore(validBackupPath, true)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
        sourcePath: validBackupPath,
      });
    } finally {
      clearToolScopes();
      await mcp.close().catch(() => undefined);
      await wasmAdapter.disconnect().catch(() => undefined);
    }
  });
});

describe("Restore & Verify Backup Conflicting Aliases, Code Mode Normalization, and Native/WASM Parity", () => {
  let tmpDir: string;
  let mainDbPath: string;
  let bakA: string;
  let bakB: string;
  let nativeAdapter: NativeSqliteAdapter | undefined;
  let wasmAdapter: SqliteAdapter | undefined;
  let nativeMcp:
    | { server: McpServer; client: Client; close: () => Promise<void> }
    | undefined;
  let wasmMcp:
    | { server: McpServer; client: Client; close: () => Promise<void> }
    | undefined;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-rv-conf-"));
    mainDbPath = path.join(tmpDir, "main.db");
    bakA = path.join(tmpDir, "bak_a.db");
    bakB = path.join(tmpDir, "bak_b.db");

    nativeAdapter = new NativeSqliteAdapter();
    await nativeAdapter.connect({ type: "sqlite", filePath: mainDbPath });
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE orders (id INTEGER PRIMARY KEY, item TEXT NOT NULL)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO orders (id, item) VALUES (1, 'baseline')",
    );

    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });

    nativeMcp = await createConnectedMcp(nativeAdapter, [tmpDir]);
    wasmMcp = await createConnectedMcp(wasmAdapter, [tmpDir]);

    const bakRes = extractJsonRecord(
      await nativeMcp.client.callTool({
        name: "sqlite_backup",
        arguments: { targetPath: bakA },
      }),
    );
    expect(bakRes["success"]).toBe(true);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
    await nativeMcp?.close().catch(() => undefined);
    await wasmMcp?.close().catch(() => undefined);
    if (nativeAdapter?.isConnected()) {
      await nativeAdapter.disconnect();
    }
    if (wasmAdapter?.isConnected()) {
      await wasmAdapter.disconnect();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("rejects quoted-empty, snake_case, and 2-arg container conflicts while deduplicating matching aliases", () => {
    // Matching trimmed Direct MCP aliases deduplicate cleanly
    expect(
      RestoreValidationSchema.parse({
        sourcePath: `  ${bakA}  `,
        backupPath: bakA,
      }),
    ).toEqual({ sourcePath: bakA, allowTriggers: false });
    expect(
      VerifyBackupValidationSchema.parse({
        backupPath: `  ${bakA}  `,
        sourcePath: bakA,
      }),
    ).toEqual({ backupPath: bakA });

    // Matching Code Mode normalized snake_case + container aliases deduplicate cleanly
    expect(
      RestoreCodeModeValidationSchema.parse({
        sourcePath: [`"${bakA}"`],
        source_path: `  ${bakA}  `,
        backup_path: new Set([bakA]),
        allowTriggers: [true],
        allow_triggers: '"yes"',
      }),
    ).toEqual({ sourcePath: bakA, allowTriggers: true });
    expect(
      VerifyBackupCodeModeValidationSchema.parse({
        backupPath: [`"${bakA}"`],
        backup_path: `  ${bakA}  `,
        source_path: new Set([bakA]),
      }),
    ).toEqual({ backupPath: bakA });
    expect(
      VerifyBackupCodeModeValidationSchema.parse([
        new Map([["backup_path", `"${bakA}"`]]),
      ]),
    ).toEqual({ backupPath: bakA });
    expect(
      RestoreCodeModeValidationSchema.parse([
        new Map([["source_path", `"${bakA}"`]]),
        '"on"',
      ]),
    ).toEqual({ sourcePath: bakA, allowTriggers: true });

    // Direct MCP rejects literal quote mismatches that Code Mode normalizes cleanly
    expect(
      RestoreValidationSchema.safeParse({
        sourcePath: bakA,
        backupPath: `"${bakA}"`,
      }).success,
    ).toBe(false);
    expect(
      VerifyBackupValidationSchema.safeParse({
        backupPath: bakA,
        sourcePath: `"${bakA}"`,
      }).success,
    ).toBe(false);

    // Quoted-empty and conflicting path aliases fail in BOTH Direct MCP and Code Mode
    for (const badRestore of [
      { sourcePath: bakA, backupPath: bakB },
      { backupPath: bakA, targetPath: bakB },
      { sourcePath: bakA, backupPath: '""' },
      { sourcePath: '""', backupPath: bakA },
    ]) {
      expect(RestoreValidationSchema.safeParse(badRestore).success).toBe(false);
      expect(RestoreCodeModeValidationSchema.safeParse(badRestore).success).toBe(
        false,
      );
    }

    for (const badVerify of [
      { backupPath: bakA, sourcePath: bakB },
      { sourcePath: bakA, targetPath: bakB },
      { backupPath: bakA, sourcePath: '""' },
      { backupPath: '""', sourcePath: bakA },
    ]) {
      expect(VerifyBackupValidationSchema.safeParse(badVerify).success).toBe(
        false,
      );
      expect(
        VerifyBackupCodeModeValidationSchema.safeParse(badVerify).success,
      ).toBe(false);
    }

    // Code Mode snake_case, allow_triggers, and 2-arg container conflicts reject cleanly
    for (const badCmRestore of [
      { sourcePath: bakA, source_path: bakB },
      { source_path: bakB, sourcePath: bakA },
      { sourcePath: bakA, backup_path: bakB },
      { sourcePath: bakA, source_path: '""' },
      { sourcePath: '""', source_path: bakA },
      { sourcePath: bakA, allowTriggers: true, allow_triggers: false },
      { sourcePath: bakA, allow_triggers: false, allowTriggers: true },
      { sourcePath: bakA, allowTriggers: true, allow_triggers: '"no"' },
      { sourcePath: bakA, allowTriggers: true, allow_triggers: "" },
      { sourcePath: bakA, allowTriggers: "", allow_triggers: true },
      [bakA, { sourcePath: bakB }],
      [bakA, { backupPath: bakB }],
      [bakA, { sourcePath: '""' }],
      ['""', { sourcePath: bakA }],
      [true, { allowTriggers: false, sourcePath: bakA }],
      [true, { allow_triggers: "no", sourcePath: bakA }],
      [{ sourcePath: bakA, allowTriggers: true }, false],
      [{ sourcePath: bakA, allow_triggers: "yes" }, false],
      [new Map([["sourcePath", bakA]]), { sourcePath: bakB }],
    ]) {
      expect(
        RestoreCodeModeValidationSchema.safeParse(badCmRestore).success,
      ).toBe(false);
    }

    for (const badCmVerify of [
      { backupPath: bakA, backup_path: bakB },
      { backup_path: bakB, backupPath: bakA },
      { backupPath: bakA, source_path: bakB },
      { backupPath: bakA, backup_path: '""' },
      { backupPath: '""', backup_path: bakA },
      [bakA, bakB],
      [bakA, { backupPath: bakB }],
    ]) {
      expect(
        VerifyBackupCodeModeValidationSchema.safeParse(badCmVerify).success,
      ).toBe(false);
    }
  });

  it("enforces Native & WASM MCP Direct and Code Mode parity for conflicts, containers, positional overrides, and readonly guards", async () => {
    if (!nativeMcp || !wasmMcp || !nativeAdapter || !wasmAdapter) {
      throw new Error("Test fixtures not initialized");
    }

    for (const client of [nativeMcp.client, wasmMcp.client]) {
      for (const badRestore of [
        { sourcePath: bakA, backupPath: bakB },
        { sourcePath: bakA, backupPath: '""' },
        { sourcePath: '""', backupPath: bakA },
        { sourcePath: bakA, backupPath: `"${bakA}"` },
        { sourcePath: bakA, allowTriggers: "true" },
        { source_path: bakA },
      ]) {
        const res = extractJsonRecord(
          await client.callTool({
            name: "sqlite_restore",
            arguments: badRestore,
          }),
        );
        expect(RestoreOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(res["wasmLimitation"]).toBeUndefined();
      }

      for (const badVerify of [
        { backupPath: bakA, sourcePath: bakB },
        { backupPath: bakA, sourcePath: '""' },
        { backupPath: '""', sourcePath: bakA },
        { backupPath: bakA, sourcePath: `"${bakA}"` },
        { backup_path: bakA },
      ]) {
        const res = extractJsonRecord(
          await client.callTool({
            name: "sqlite_verify_backup",
            arguments: badVerify,
          }),
        );
        expect(VerifyBackupOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
        });
        expect(res["wasmLimitation"]).toBeUndefined();
      }
    }

    // Native matching Direct MCP aliases succeed cleanly
    expect(
      extractJsonRecord(
        await nativeMcp.client.callTool({
          name: "sqlite_verify_backup",
          arguments: { backupPath: `  ${bakA}  `, sourcePath: bakA },
        }),
      ),
    ).toMatchObject({ success: true, valid: true, integrity: "ok", backupPath: bakA });

    expect(
      extractJsonRecord(
        await nativeMcp.client.callTool({
          name: "sqlite_restore",
          arguments: { sourcePath: `  ${bakA}  `, backupPath: bakA },
        }),
      ),
    ).toMatchObject({ success: true, sourcePath: bakA });

    for (const adapter of [nativeAdapter, wasmAdapter]) {
      const tools = adapter.getToolDefinitions();
      const api = createSqliteApi(tools, {
        timestamp: new Date(),
        requestId: "cm-rv-parity",
        scopes: ["read", "write", "admin"],
      });
      const admin = api.admin as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      const restoreFn = admin["restore"];
      const loadAliasFn = admin["load"];
      const restoreAliasFn = admin["restoreBackup"];
      const verifyFn = admin["verifyBackup"];
      const verifyAliasFn = admin["verify"];
      const checkAliasFn = admin["checkBackup"];
      if (
        !restoreFn ||
        !loadAliasFn ||
        !restoreAliasFn ||
        !verifyFn ||
        !verifyAliasFn ||
        !checkAliasFn
      ) {
        throw new Error("Missing admin.restore / verifyBackup aliases");
      }

      class CustomPathBox {
        sourcePath = bakA;
        backupPath = bakA;
      }
      const sparseArr: unknown[] = [];
      sparseArr[2] = bakA;
      const dirtyArr = Object.assign([bakA], { extra: true });
      const dirtySet = Object.assign(new Set([bakA]), { extra: true });
      const dirtyMap = Object.assign(
        new Map([
          ["sourcePath", bakA],
          ["backupPath", bakA],
        ]),
        { extra: true },
      );
      const protoJson = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
      const symObj = { [Symbol("s")]: 1, sourcePath: bakA, backupPath: bakA };

      for (const badRestoreArgs of [
        [{ sourcePath: bakA, source_path: bakB }],
        [{ source_path: bakB, sourcePath: bakA }],
        [{ sourcePath: bakA, backup_path: bakB }],
        [{ sourcePath: bakA, source_path: '""' }],
        [{ source_path: '""', sourcePath: bakA }],
        [{ sourcePath: '""', backupPath: bakA }],
        [{ sourcePath: bakA, allowTriggers: true, allow_triggers: false }],
        [{ sourcePath: bakA, allow_triggers: false, allowTriggers: true }],
        [{ sourcePath: bakA, allowTriggers: true, allow_triggers: "" }],
        [bakA, bakB],
        [bakA, bakA],
        [bakA, true, bakB],
        [bakA, true, false],
        [bakA, { sourcePath: bakB }],
        [bakA, { source_path: bakB }],
        [bakA, { backupPath: bakB }],
        [bakA, { sourcePath: '""' }],
        [bakA, '""'],
        ['""', bakA],
        [bakA, ""],
        [bakA, true, { allowTriggers: false }],
        [bakA, true, { allow_triggers: false }],
        [bakA, true, { allowTriggers: "" }],
        [true, { allowTriggers: false, sourcePath: bakA }],
        [{ sourcePath: bakA }, bakB],
        [{ sourcePath: bakA }, ""],
        [{ sourcePath: bakA }, { sourcePath: bakB }],
        [[bakA, { sourcePath: bakB }]],
        [new Set([bakA, { sourcePath: bakB }])],
        [sparseArr],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [new Map<unknown, unknown>([[123, bakA]])],
        [new Error("boom")],
        [new URL("https://example.com")],
        [new CustomPathBox()],
        [Object.create({ sourcePath: bakA })],
        [symObj],
        [protoJson],
        [{ sourcePath: bakA, constructor: "polluted" }],
        [Symbol("bad")],
      ]) {
        for (const fn of [restoreFn, loadAliasFn, restoreAliasFn]) {
          const res = await fn(...badRestoreArgs);
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["wasmLimitation"]).toBeUndefined();
          expect(String(res["error"])).not.toContain("received symbol");
        }
      }

      for (const badVerifyArgs of [
        [{ backupPath: bakA, backup_path: bakB }],
        [{ backup_path: bakB, backupPath: bakA }],
        [{ backupPath: bakA, source_path: bakB }],
        [{ backupPath: bakA, backup_path: '""' }],
        [{ backup_path: '""', backupPath: bakA }],
        [{ backupPath: '""', sourcePath: bakA }],
        [bakA, bakB],
        [bakA, { backupPath: bakB }],
        [bakA, { backup_path: bakB }],
        [bakA, { sourcePath: bakB }],
        [bakA, { backupPath: '""' }],
        [bakA, '""'],
        ['""', bakA],
        [bakA, ""],
        [{ backupPath: bakA }, bakB],
        [{ backupPath: bakA }, ""],
        [{ backupPath: bakA }, { backupPath: bakB }],
        [[bakA, bakB]],
        [new Set([bakA, bakB])],
        [sparseArr],
        [dirtyArr],
        [dirtySet],
        [dirtyMap],
        [new Map<unknown, unknown>([[123, bakA]])],
        [new Error("boom")],
        [new URL("https://example.com")],
        [new CustomPathBox()],
        [Object.create({ backupPath: bakA })],
        [symObj],
        [protoJson],
        [{ backupPath: bakA, constructor: "polluted" }],
        [Symbol("bad")],
      ]) {
        for (const fn of [verifyFn, verifyAliasFn, checkAliasFn]) {
          const res = await fn(...badVerifyArgs);
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe("VALIDATION_ERROR");
          expect(res["wasmLimitation"]).toBeUndefined();
          expect(String(res["error"])).not.toContain("received symbol");
        }
      }

      // Matching Code Mode positional+options and containers maintain Native/WASM parity
      for (const goodVerifyArgs of [
        [bakA, { backupPath: `"${bakA}"`, source_path: `  ${bakA}  ` }],
        ["", bakA],
        [{}, bakA],
        ["", { backupPath: bakA }],
        [new Map([["backup_path", `"${bakA}"`]])],
        [new Set([bakA])],
      ]) {
        const res = await verifyFn(...goodVerifyArgs);
        if (adapter === nativeAdapter) {
          expect(res).toMatchObject({
            success: true,
            valid: true,
            integrity: "ok",
            backupPath: bakA,
          });
        } else {
          expect(res).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            wasmLimitation: true,
            backupPath: bakA,
          });
        }
      }

      for (const goodRestoreArgs of [
        [bakA, true, { sourcePath: `"${bakA}"`, allow_triggers: '"yes"' }],
        ["", { sourcePath: bakA }],
        [{ sourcePath: bakA }, { allowTriggers: true }],
        [new Set([bakA, true])],
        [[bakA, true]],
        [[bakA, { allowTriggers: true }]],
      ]) {
        const res = await restoreFn(...goodRestoreArgs);
        if (adapter === nativeAdapter) {
          expect(res).toMatchObject({ success: true, sourcePath: bakA });
        } else {
          expect(res).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            wasmLimitation: true,
            sourcePath: bakA,
          });
        }
      }

      // Readonly guards block restore & verifyBackup (plus all aliases) cleanly
      const roBindings = api.createSandboxBindings();
      wrapReadonlyGuards(api, tools, roBindings, adapter);
      const roAdmin = roBindings["admin"] as Record<
        string,
        (...args: unknown[]) => Promise<Record<string, unknown>>
      >;
      for (const [name, fnArgs] of [
        ["restore", [bakA]],
        ["load", [bakA]],
        ["restoreBackup", [bakA]],
        ["verifyBackup", [bakA]],
        ["verify", [bakA]],
        ["checkBackup", [bakA]],
      ] as const) {
        expect(await roAdmin[name]?.(...fnArgs)).toMatchObject({
          success: false,
          code: "CODEMODE_READONLY_VIOLATION",
        });
      }
    }
  });

  it("blocks stacked statements, cross-type spoofing, and temp/schema qualifiers in restore validateDdl", () => {
    expect(() =>
      validateRestoreDdl("CREATE TABLE t (id INT); DROP TABLE users;", "table", "t"),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl(
        "CREATE TRIGGER tr AFTER INSERT ON t BEGIN SELECT 1; END; DROP TABLE users;",
        "trigger",
        "tr",
        true,
      ),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl(
        "CREATE TRIGGER evil AFTER INSERT ON t BEGIN SELECT 1; END",
        "table",
        "evil",
        false,
      ),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl("CREATE TABLE temp.evil (id INT)", "table", "evil"),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl("CREATE TEMP VIEW v_evil AS SELECT 1", "view", "v_evil"),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl("CREATE INDEX temp.idx_e ON t(id)", "index", "idx_e"),
    ).toThrow("DDL validation failed");
    expect(() =>
      validateRestoreDdl(
        "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
        "table",
        "docs_fts",
      ),
    ).not.toThrow();
    expect(() =>
      validateRestoreDdl(
        "CREATE TRIGGER trg_ok AFTER INSERT ON t BEGIN INSERT INTO log VALUES (NEW.id); END",
        "trigger",
        "trg_ok",
        true,
      ),
    ).not.toThrow();
  });
});
