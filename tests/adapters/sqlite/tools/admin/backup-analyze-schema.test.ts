/**
 * Dual-Schema MCP Protocol & Hardening Tests for `sqlite_backup` and `sqlite_analyze`
 *
 * Verifies:
 * 1. `BackupSchema` and `AnalyzeSchema` are pure top-level `.strict()` `ZodObject`s.
 * 2. `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch` exposes all documented
 *    properties, descriptions, and types via `tools/list` and handles valid/invalid `tools/call`.
 * 3. `BackupValidationSchema` and `AnalyzeValidationSchema` preserve aliases, `null` coercions,
 *    pre-parse -> validation idempotency, and reject non-plain JS objects / dirty containers /
 *    Symbol keys / own `__proto__`.
 * 4. Code Mode `api.admin.analyze` and `api.admin.backup` parity.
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
  AnalyzeCodeModeValidationSchema,
  AnalyzeSchema,
  AnalyzeValidationSchema,
  BackupCodeModeValidationSchema,
  BackupSchema,
  BackupValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import { createTestAdapter, type TestAdapter } from "../../../../utils/test-adapter.js";

function extractJsonRecord(
  result: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(result.structuredContent)) {
    return result.structuredContent;
  }
  const content = Array.isArray(result.content) ? result.content : [];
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
  throw new Error("Expected JSON object in MCP tool response");
}

async function callToolJson(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const raw = await client.callTool({ name, arguments: args });
  return extractJsonRecord(raw);
}

describe("Admin Backup & Analyze Dual-Schema and MCP E2E", () => {
  let tmpDir: string;
  let dbPath: string;
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-backup-analyze-"));
    dbPath = path.join(tmpDir, "source.db");

    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });

    await adapter.executeWriteQuery(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        status TEXT NOT NULL
      )
    `);
    await adapter.executeWriteQuery(
      `CREATE INDEX idx_orders_status ON orders (status)`,
    );
    await adapter.executeWriteQuery(
      `INSERT INTO orders (id, status) VALUES (1, 'paid'), (2, 'pending')`,
    );
    await adapter.executeWriteQuery(
      `CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, label TEXT)`,
    );

    tools = new Map();
    for (const def of adapter.getToolDefinitions()) {
      tools.set(def.name, (params: unknown) =>
        def.handler(params, {
          timestamp: new Date(),
          requestId: "test-req",
        }),
      );
    }

    mcpServer = new McpServer({
      name: "test-admin-backup-analyze",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "admin,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await Promise.all([
      mcpServer.connect(serverTransport),
      client.connect(clientTransport),
    ]);
  });

  afterEach(() => {
    clearToolScopes();
  });

  afterAll(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("exports pure strict ZodObject registration schemas for BackupSchema and AnalyzeSchema", () => {
    expect(BackupSchema._zod.def.type).toBe("object");
    expect(AnalyzeSchema._zod.def.type).toBe("object");

    const backupJson = z.toJSONSchema(BackupSchema, { io: "input" }) as Record<
      string,
      unknown
    >;
    expect(backupJson["type"]).toBe("object");
    expect(backupJson["additionalProperties"]).toBe(false);
    expect(backupJson["required"]).toBeUndefined();
    const backupProps = backupJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(backupProps)).toEqual([
      "targetPath",
      "backupPath",
      "outputPath",
      "filePath",
      "filepath",
      "path",
      "file",
      "destination",
      "dest",
    ]);
    for (const [k, prop] of Object.entries(backupProps)) {
      expect(prop["type"], k).toBe("string");
      expect(typeof prop["description"], k).toBe("string");
    }

    const analyzeJson = z.toJSONSchema(AnalyzeSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(analyzeJson["type"]).toBe("object");
    expect(analyzeJson["additionalProperties"]).toBe(false);
    expect(analyzeJson["required"]).toBeUndefined();
    const analyzeProps = analyzeJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(analyzeProps)).toEqual([
      "table",
      "tableName",
      "tbl",
      "target",
      "index",
      "indexName",
      "name",
      "schema",
      "database",
      "db",
      "alias",
    ]);
    for (const [k, prop] of Object.entries(analyzeProps)) {
      expect(prop["type"], k).toBe("string");
      expect(typeof prop["description"], k).toBe("string");
    }
  });

  it("publishes full input schemas for sqlite_backup and sqlite_analyze via MCP tools/list", async () => {
    const { tools: listedTools } = await client.listTools();

    const backupTool = listedTools.find((t) => t.name === "sqlite_backup");
    expect(backupTool).toBeDefined();
    expect(backupTool?.inputSchema.additionalProperties).toBe(false);
    expect(backupTool?.inputSchema.required).toBeUndefined();
    const backupListedProps = backupTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(backupListedProps)).toContain("targetPath");
    expect(Object.keys(backupListedProps)).toContain("outputPath");
    expect(backupListedProps["targetPath"]?.["type"]).toBe("string");
    expect(backupListedProps["targetPath"]?.["description"]).toBe(
      "Path for backup file",
    );

    const analyzeTool = listedTools.find((t) => t.name === "sqlite_analyze");
    expect(analyzeTool).toBeDefined();
    expect(analyzeTool?.inputSchema.additionalProperties).toBe(false);
    expect(analyzeTool?.inputSchema.required).toBeUndefined();
    const analyzeListedProps = analyzeTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(analyzeListedProps)).toContain("table");
    expect(Object.keys(analyzeListedProps)).toContain("schema");
    expect(analyzeListedProps["table"]?.["type"]).toBe("string");
    expect(typeof analyzeListedProps["table"]?.["description"]).toBe("string");
  });

  it("handles sqlite_analyze happy paths, aliases, null optionals, and errors via MCP callTool", async () => {
    expect(await callToolJson(client, "sqlite_analyze", {})).toMatchObject({
      success: true,
      message: "All tables analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { table: "orders" }),
    ).toMatchObject({
      success: true,
      message: "Table 'orders' analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", {
        table: "idx_orders_status",
      }),
    ).toMatchObject({
      success: true,
      message: "Table 'idx_orders_status' analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { table: "dot.test" }),
    ).toMatchObject({
      success: true,
      message: "Table 'dot.test' analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { schema: "main" }),
    ).toMatchObject({
      success: true,
      message: "Table 'main' analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", {
        db: "main",
        tbl: "orders",
      }),
    ).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", {
        schema: null,
        table: null,
      }),
    ).toMatchObject({
      success: true,
      message: "All tables analyzed",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", {
        table: "nonexistent_tbl",
      }),
    ).toMatchObject({
      success: false,
      code: "TABLE_NOT_FOUND",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { schema: "badschema" }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { table: "main." }),
    ).toMatchObject({
      success: false,
      code: "INVALID_IDENTIFIER",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", { table: "" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_analyze", {
        table: "orders",
        extraParam: true,
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("handles sqlite_backup happy paths, aliases, null fallback, and errors via MCP callTool", async () => {
    const bak1 = path.join(tmpDir, "bak1.db");
    const bak2 = path.join(tmpDir, "bak2.sqlite");
    const bak3 = path.join(tmpDir, "bak3.db");

    const res1 = await callToolJson(client, "sqlite_backup", {
      targetPath: bak1,
    });
    expect(res1["success"]).toBe(true);
    expect(res1["path"]).toBe(bak1);
    expect(Number(res1["sizeBytes"])).toBeGreaterThan(0);
    expect(fs.existsSync(bak1)).toBe(true);

    const res2 = await callToolJson(client, "sqlite_backup", {
      outputPath: bak2,
    });
    expect(res2["success"]).toBe(true);
    expect(res2["path"]).toBe(bak2);

    const res3 = await callToolJson(client, "sqlite_backup", {
      targetPath: null,
      backupPath: bak3,
    });
    expect(res3["success"]).toBe(true);
    expect(res3["path"]).toBe(bak3);

    expect(await callToolJson(client, "sqlite_backup", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      path: "",
    });

    expect(
      await callToolJson(client, "sqlite_backup", { targetPath: "" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      path: "",
    });

    expect(
      await callToolJson(client, "sqlite_backup", { targetPath: dbPath }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_backup", {
        targetPath: path.join(tmpDir, "missing_dir", "bak.db"),
      }),
    ).toMatchObject({
      success: false,
      code: "SECURITY_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_backup", {
        targetPath: path.join(tmpDir, "bak.sql"),
      }),
    ).toMatchObject({
      success: false,
      code: "INVALID_DATABASE_FILE",
    });

    expect(
      await callToolJson(client, "sqlite_backup", {
        targetPath: "../outside.db",
      }),
    ).toMatchObject({
      success: false,
      code: "SECURITY_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_backup", {
        targetPath: bak1,
        extraKey: true,
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("maintains pre-parse -> validation idempotency and rejects non-plain objects, dirty containers, Symbols, and __proto__", async () => {
    const regAnalyze = AnalyzeSchema.parse({
      db: "main",
      tableName: "orders",
      index: null,
    });
    expect(AnalyzeValidationSchema.parse(regAnalyze)).toEqual({
      schema: "main",
      table: "orders",
    });

    const bakPath = path.join(tmpDir, "idempotent.db");
    const regBackup = BackupSchema.parse({
      targetPath: null,
      outputPath: bakPath,
    });
    expect(BackupValidationSchema.parse(regBackup)).toEqual({
      targetPath: bakPath,
    });

    class CustomBox {
      value = "orders";
    }
    const nonEnumProto = { table: "orders", targetPath: bakPath };
    Object.defineProperty(nonEnumProto, "__proto__", {
      value: { polluted: true },
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumCtor = { table: "orders", targetPath: bakPath };
    Object.defineProperty(nonEnumCtor, "constructor", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const nonEnumPrototype = { table: "orders", targetPath: bakPath };
    Object.defineProperty(nonEnumPrototype, "prototype", {
      value: "polluted",
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const cyclicObj: Record<string, unknown> = {
      table: "orders",
      targetPath: bakPath,
    };
    cyclicObj["self"] = cyclicObj;
    const cyclicArray: unknown[] = [];
    cyclicArray.push(cyclicArray);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("targetPath", cyclicMap);

    const sparseBakArray: unknown[] = [];
    sparseBakArray[2] = bakPath;
    const sparseAnalyzeArray: unknown[] = [];
    sparseAnalyzeArray[2] = "orders";

    const nonPlainTopLevel: unknown[] = [
      new Date(),
      /orders/,
      new Error("err"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ table: "orders" }),
      JSON.parse('{"__proto__":{"table":"orders"}}'),
      { table: "orders", targetPath: bakPath, constructor: "polluted" },
      { table: "orders", targetPath: bakPath, prototype: "polluted" },
      nonEnumProto,
      nonEnumCtor,
      nonEnumPrototype,
      cyclicObj,
      { [Symbol("extra")]: "orders" },
      { targetPath: Symbol("bad"), table: Symbol("bad") },
      { targetPath: () => bakPath, table: () => "orders" },
      { targetPath: 42n, table: 42n },
      Symbol("bad"),
      () => bakPath,
      42n,
      null,
      42,
    ];

    for (const bad of nonPlainTopLevel) {
      const aDirect = AnalyzeValidationSchema.safeParse(bad);
      const bDirect = BackupValidationSchema.safeParse(bad);
      const aCm = AnalyzeCodeModeValidationSchema.safeParse(bad);
      const bCm = BackupCodeModeValidationSchema.safeParse(bad);
      expect(aDirect.success).toBe(false);
      expect(bDirect.success).toBe(false);
      expect(aCm.success).toBe(false);
      expect(bCm.success).toBe(false);
      if (!aDirect.success) {
        expect(aDirect.error.message).not.toMatch(/received symbol/i);
      }
      if (!bDirect.success) {
        expect(bDirect.error.message).not.toMatch(/received symbol/i);
      }
      if (!aCm.success) {
        expect(aCm.error.message).not.toMatch(/received symbol/i);
      }
      if (!bCm.success) {
        expect(bCm.error.message).not.toMatch(/received symbol/i);
      }

      const analyzeRes = (await tools.get("sqlite_analyze")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(analyzeRes["success"]).toBe(false);
      expect(analyzeRes["code"]).toBe("VALIDATION_ERROR");
      expect(analyzeRes["category"]).toBe("validation");
      expect(analyzeRes["recoverable"]).toBe(false);
      expect(String(analyzeRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );

      const backupRes = (await tools.get("sqlite_backup")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(backupRes["success"]).toBe(false);
      expect(backupRes["code"]).toBe("VALIDATION_ERROR");
      expect(backupRes["category"]).toBe("validation");
      expect(backupRes["recoverable"]).toBe(false);
      expect(backupRes["path"]).toBe("");
      expect(String(backupRes["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const dirtyArray = Object.assign([bakPath], { extra: "bad" });
    const dirtySet = Object.assign(new Set([bakPath]), { extra: "bad" });
    const dirtyMap = Object.assign(new Map([["targetPath", bakPath]]), {
      extra: "bad",
    });

    for (const badContainer of [
      dirtyArray,
      dirtySet,
      dirtyMap,
      cyclicArray,
      cyclicSet,
      cyclicMap,
      sparseBakArray,
      { targetPath: sparseBakArray },
      { targetPath: dirtyArray },
      { targetPath: cyclicArray },
      { targetPath: cyclicSet },
      { targetPath: new Date() },
      { targetPath: new Int32Array([1]) },
      { targetPath: { nested: 1 } },
      { targetPath: [bakPath, "other.db"] },
      { targetPath: new Set([bakPath, "other.db"]) },
    ]) {
      const bDirect = BackupValidationSchema.safeParse(badContainer);
      const bCm = BackupCodeModeValidationSchema.safeParse(badContainer);
      expect(bDirect.success).toBe(false);
      expect(bCm.success).toBe(false);
      if (!bDirect.success) {
        expect(bDirect.error.message).not.toMatch(/received symbol/i);
      }
      if (!bCm.success) {
        expect(bCm.error.message).not.toMatch(/received symbol/i);
      }
    }
    for (const badAnalyzeField of [
      { table: sparseAnalyzeArray },
      { table: dirtyArray },
      { table: cyclicArray },
      { table: cyclicSet },
      { table: new Date() },
      { table: new Int32Array([1]) },
      { table: { nested: 1 } },
      { table: ["orders", "other"] },
      { schema: ["main", "temp"] },
      { schema: { nested: 1 } },
    ]) {
      const aDirect = AnalyzeValidationSchema.safeParse(badAnalyzeField);
      const aCm = AnalyzeCodeModeValidationSchema.safeParse(badAnalyzeField);
      expect(aDirect.success).toBe(false);
      expect(aCm.success).toBe(false);
      if (!aDirect.success) {
        expect(aDirect.error.message).not.toMatch(/received symbol/i);
      }
      if (!aCm.success) {
        expect(aCm.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badBackupReg of [
      { targetPath: Symbol("bad") },
      { backupPath: Symbol("bad") },
      { targetPath: bakPath, outputPath: Symbol("bad") },
    ]) {
      const regParsed = BackupSchema.safeParse(badBackupReg);
      expect(regParsed.success).toBe(false);
      if (!regParsed.success) {
        expect(regParsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    for (const badAnalyzeReg of [
      { table: Symbol("bad") },
      { tableName: Symbol("bad") },
      { schema: Symbol("bad") },
      { table: "orders", db: Symbol("bad") },
    ]) {
      const regParsed = AnalyzeSchema.safeParse(badAnalyzeReg);
      expect(regParsed.success).toBe(false);
      if (!regParsed.success) {
        expect(regParsed.error.message).not.toMatch(/received symbol/i);
      }
    }
  });

  it("supports Code Mode api.admin.analyze and api.admin.backup parity", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-cm-admin",
      scopes: ["read", "write", "admin"],
    }).createSandboxBindings() as {
      admin: {
        analyze: (...args: unknown[]) => Promise<Record<string, unknown>>;
        backup: (...args: unknown[]) => Promise<Record<string, unknown>>;
      };
    };

    expect(await api.admin.analyze()).toMatchObject({
      success: true,
      message: "All tables analyzed",
    });
    expect(await api.admin.analyze("orders")).toMatchObject({
      success: true,
      message: "Table 'orders' analyzed",
    });
    expect(await api.admin.analyze("main", "orders")).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });

    const cmBak = path.join(tmpDir, "codemode_bak.db");
    expect(await api.admin.backup(cmBak)).toMatchObject({
      success: true,
      path: cmBak,
    });
    expect(fs.existsSync(cmBak)).toBe(true);

    // Code Mode accepts swapped schema/table, outer-quoted schema.table, snake_case, and containers
    expect(await api.admin.analyze("orders", "main")).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });
    expect(
      await api.admin.analyze({ table: "main", schema: "orders" }),
    ).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });
    expect(await api.admin.analyze({ table: '"main.orders"' })).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });
    expect(await api.admin.analyze({ table_name: "orders" })).toMatchObject({
      success: true,
      message: "Table 'orders' analyzed",
    });
    expect(
      await api.admin.analyze({
        table: ["orders"],
        schema: new Set(["main"]),
      }),
    ).toMatchObject({
      success: true,
      message: "Table 'main.orders' analyzed",
    });

    const cmBakSnake = path.join(tmpDir, "codemode_snake.db");
    expect(await api.admin.backup({ target_path: cmBakSnake })).toMatchObject({
      success: true,
      path: cmBakSnake,
    });
    expect(fs.existsSync(cmBakSnake)).toBe(true);

    const cmBakSet = path.join(tmpDir, "codemode_set.db");
    expect(await api.admin.backup(new Set([cmBakSet]))).toMatchObject({
      success: true,
      path: cmBakSet,
    });
    expect(fs.existsSync(cmBakSet)).toBe(true);

    const cmBakQuoted = path.join(tmpDir, "codemode_quoted.db");
    expect(await api.admin.backup(`"${cmBakQuoted}"`)).toMatchObject({
      success: true,
    });
    expect(fs.existsSync(cmBakQuoted)).toBe(true);
  });

  it("gates Code Mode heuristics behind context.isCodeMode === true on Direct MCP", async () => {
    const validBak = path.join(tmpDir, "direct_gate.db");

    // Direct MCP ValidationSchemas reject containers, snake_case, and blank canonical overrides
    expect(BackupValidationSchema.safeParse([validBak]).success).toBe(false);
    expect(BackupValidationSchema.safeParse(new Set([validBak])).success).toBe(
      false,
    );
    expect(
      BackupValidationSchema.safeParse(new Map([["targetPath", validBak]]))
        .success,
    ).toBe(false);
    expect(
      BackupValidationSchema.safeParse({ targetPath: [validBak] }).success,
    ).toBe(false);
    expect(
      BackupValidationSchema.safeParse({ targetPath: new Set([validBak]) })
        .success,
    ).toBe(false);
    expect(
      BackupValidationSchema.safeParse({ target_path: validBak }).success,
    ).toBe(false);
    expect(
      BackupValidationSchema.safeParse({ targetPath: "", backupPath: validBak })
        .success,
    ).toBe(false);

    expect(AnalyzeValidationSchema.safeParse(["orders"]).success).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse(new Set(["orders"])).success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse(new Map([["table", "orders"]])).success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse({ table: ["orders"] }).success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse({ schema: new Set(["main"]) }).success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse({ table_name: "orders" }).success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse({ index_name: "idx_orders_status" })
        .success,
    ).toBe(false);
    expect(
      AnalyzeValidationSchema.safeParse({ table: "", tableName: "orders" })
        .success,
    ).toBe(false);

    // CodeModeValidationSchemas accept containers, quotes, and snake_case
    expect(BackupCodeModeValidationSchema.parse([validBak])).toEqual({
      targetPath: validBak,
    });
    expect(BackupCodeModeValidationSchema.parse(new Set([validBak]))).toEqual({
      targetPath: validBak,
    });
    expect(
      BackupCodeModeValidationSchema.parse(new Map([["targetPath", validBak]])),
    ).toEqual({ targetPath: validBak });
    expect(
      BackupCodeModeValidationSchema.parse({ targetPath: [validBak] }),
    ).toEqual({ targetPath: validBak });
    expect(
      BackupCodeModeValidationSchema.parse({ target_path: validBak }),
    ).toEqual({ targetPath: validBak });
    expect(
      BackupCodeModeValidationSchema.parse({ targetPath: `"${validBak}"` }),
    ).toEqual({ targetPath: validBak });

    expect(
      AnalyzeCodeModeValidationSchema.parse({
        table: ["orders"],
        schema: new Set(["main"]),
      }),
    ).toEqual({ table: "orders", schema: "main" });
    expect(
      AnalyzeCodeModeValidationSchema.parse({ table_name: "orders" }),
    ).toEqual({ table: "orders" });

    // Direct MCP handler does not swap schema/table, split outer-quoted schema.table, or strip quotes
    expect(
      await callToolJson(client, "sqlite_analyze", {
        table: "main",
        schema: "orders",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
      details: { resourceName: "orders" },
    });
    expect(
      await callToolJson(client, "sqlite_analyze", {
        table: '"main.orders"',
      }),
    ).toMatchObject({
      success: false,
      code: "TABLE_NOT_FOUND",
    });

    const quotedUncreated = path.join(tmpDir, "should_not_exist.db");
    const directQuotedBak = (await tools.get("sqlite_backup")?.({
      targetPath: `"${quotedUncreated}"`,
    })) as Record<string, unknown>;
    expect(directQuotedBak["success"]).toBe(false);
    expect(directQuotedBak["code"]).toBe("SECURITY_ERROR");
    expect(fs.existsSync(quotedUncreated)).toBe(false);

    const directSnakeBak = await callToolJson(client, "sqlite_backup", {
      target_path: quotedUncreated,
    });
    expect(directSnakeBak["success"]).toBe(false);
    expect(directSnakeBak["code"]).toBe("VALIDATION_ERROR");

    const directSnakeAnalyze = await callToolJson(client, "sqlite_analyze", {
      table_name: "orders",
    });
    expect(directSnakeAnalyze["success"]).toBe(false);
    expect(directSnakeAnalyze["code"]).toBe("VALIDATION_ERROR");
  });

  it("maintains Native/WASM MCP InMemoryTransport and Code Mode parity for sqlite_analyze and sqlite_backup", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(`
      CREATE TABLE orders (
        id INTEGER PRIMARY KEY,
        status TEXT NOT NULL
      )
    `);
    await wasmAdapter.executeWriteQuery(
      `CREATE INDEX idx_orders_status ON orders (status)`,
    );
    await wasmAdapter.executeWriteQuery(
      `INSERT INTO orders (id, status) VALUES (1, 'paid'), (2, 'pending')`,
    );
    await wasmAdapter.executeWriteQuery(
      `CREATE TABLE "dot.test" (id INTEGER PRIMARY KEY, label TEXT)`,
    );

    const wasmServer = new McpServer({
      name: "test-wasm-admin-backup-analyze",
      version: "1.0.0",
    });
    applyErrorPatch(wasmServer);
    wasmAdapter.registerTools(wasmServer, {
      raw: "admin,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["admin"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const wasmClient = new Client({
      name: "test-wasm-client",
      version: "1.0.0",
    });

    try {
      await Promise.all([
        wasmServer.connect(serverTransport),
        wasmClient.connect(clientTransport),
      ]);

      // 1. sqlite_analyze WASM parity (happy paths, dotted tables, aliases, null optionals, blank alias)
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {}),
      ).toMatchObject({
        success: true,
        message: "All tables analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", { table: "orders" }),
      ).toMatchObject({
        success: true,
        message: "Table 'orders' analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          index: "idx_orders_status",
        }),
      ).toMatchObject({
        success: true,
        message: "Table 'idx_orders_status' analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "dot.test",
        }),
      ).toMatchObject({
        success: true,
        message: "Table 'dot.test' analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          db: "main",
          tbl: "orders",
        }),
      ).toMatchObject({
        success: true,
        message: "Table 'main.orders' analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          schema: null,
          table: null,
        }),
      ).toMatchObject({
        success: true,
        message: "All tables analyzed",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "orders",
          tableName: "",
          schema: "main",
          db: "",
        }),
      ).toMatchObject({
        success: true,
        message: "Table 'main.orders' analyzed",
      });

      // 2. sqlite_analyze WASM structured errors & Direct MCP gating (no raw -32602 leaks)
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "nonexistent_tbl",
        }),
      ).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
        category: "resource",
        recoverable: false,
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          schema: "badschema",
        }),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        category: "resource",
        recoverable: false,
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", { table: "main." }),
      ).toMatchObject({
        success: false,
        code: "INVALID_IDENTIFIER",
        category: "validation",
        recoverable: false,
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "",
          tableName: "orders",
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "main",
          schema: "orders",
        }),
      ).toMatchObject({
        success: false,
        code: "DATABASE_NOT_FOUND",
        details: { resourceName: "orders" },
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: '"main.orders"',
        }),
      ).toMatchObject({
        success: false,
        code: "TABLE_NOT_FOUND",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table_name: "orders",
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_analyze", {
          table: "orders",
          extraParam: true,
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      // 3. sqlite_backup WASM graceful fallback + Direct MCP validation parity
      const wasmBakPath = path.join(tmpDir, "wasm_noop.db");
      expect(
        await callToolJson(wasmClient, "sqlite_backup", {
          targetPath: wasmBakPath,
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
        wasmLimitation: true,
        path: wasmBakPath,
      });
      expect(
        await callToolJson(wasmClient, "sqlite_backup", {}),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
        path: "",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_backup", {
          targetPath: "",
          backupPath: wasmBakPath,
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
        recoverable: false,
        path: "",
      });
      expect(
        await callToolJson(wasmClient, "sqlite_backup", {
          target_path: wasmBakPath,
        }),
      ).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      // 4. WASM Code Mode parity
      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-wasm-cm-admin",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          analyze: (...args: unknown[]) => Promise<Record<string, unknown>>;
          backup: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };
      expect(
        await wasmApi.admin.analyze({ table: "main", schema: "orders" }),
      ).toMatchObject({
        success: true,
        message: "Table 'main.orders' analyzed",
      });
      expect(await wasmApi.admin.backup(wasmBakPath)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        wasmLimitation: true,
        path: wasmBakPath,
      });
    } finally {
      clearToolScopes();
      await wasmClient.close().catch(() => undefined);
      await wasmServer.close().catch(() => undefined);
      await wasmAdapter.disconnect().catch(() => undefined);
    }
  });
});
