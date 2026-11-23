/**
 * Dual-Schema MCP Protocol & Hardening Tests for `sqlite_vacuum_into` and `sqlite_dump`
 *
 * Verifies:
 * 1. `VacuumIntoCopySchema` and `SqlDumpSchema` are pure top-level `.strict()` `ZodObject`s.
 * 2. `McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch` exposes all documented
 *    properties, descriptions, and types via `tools/list` and handles valid/invalid `tools/call`.
 * 3. `VacuumIntoCopyValidationSchema` and `SqlDumpValidationSchema` preserve aliases, `null` coercions,
 *    pre-parse -> validation idempotency, and reject non-plain JS objects / dirty containers /
 *    Symbol keys / own `__proto__`.
 * 4. Code Mode `api.admin.vacuumInto` and `api.admin.dump` parity.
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
  SqlDumpCodeModeValidationSchema,
  SqlDumpOutputSchema,
  SqlDumpSchema,
  SqlDumpValidationSchema,
  VacuumIntoCopyCodeModeValidationSchema,
  VacuumIntoCopyOutputSchema,
  VacuumIntoCopySchema,
  VacuumIntoCopyValidationSchema,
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

describe("Admin VACUUM INTO & SQL Dump Dual-Schema and MCP E2E", () => {
  let tmpDir: string;
  let dbPath: string;
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-vacuum-dump-"));
    dbPath = path.join(tmpDir, "source.db");

    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: dbPath });

    await adapter.executeWriteQuery(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        label TEXT NOT NULL
      ) STRICT
    `);
    await adapter.executeWriteQuery(
      `INSERT INTO items (id, label) VALUES (1, 'alpha'), (2, 'beta')`,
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
      name: "test-admin-vacuum-dump",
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

  it("exports pure strict ZodObject registration schemas for VacuumIntoCopySchema and SqlDumpSchema", () => {
    expect(VacuumIntoCopySchema._zod.def.type).toBe("object");
    expect(SqlDumpSchema._zod.def.type).toBe("object");

    const vacJson = z.toJSONSchema(VacuumIntoCopySchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(vacJson["type"]).toBe("object");
    expect(vacJson["additionalProperties"]).toBe(false);
    expect(vacJson["required"]).toBeUndefined();
    const vacProps = vacJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(vacProps)).toEqual([
      "schema",
      "database",
      "alias",
      "db",
      "outputPath",
      "targetPath",
      "backupPath",
      "filePath",
      "filepath",
      "path",
      "file",
      "destination",
      "dest",
    ]);
    for (const [k, prop] of Object.entries(vacProps)) {
      expect(prop["type"], k).toBe("string");
      expect(typeof prop["description"], k).toBe("string");
    }

    const dumpJson = z.toJSONSchema(SqlDumpSchema, {
      io: "input",
    }) as Record<string, unknown>;
    expect(dumpJson["type"]).toBe("object");
    expect(dumpJson["additionalProperties"]).toBe(false);
    expect(dumpJson["required"]).toBeUndefined();
    const dumpProps = dumpJson["properties"] as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(dumpProps)).toEqual([
      "schema",
      "database",
      "alias",
      "db",
      "outputPath",
      "targetPath",
      "backupPath",
      "dumpPath",
      "sqlPath",
      "exportPath",
      "filePath",
      "filepath",
      "path",
      "file",
      "destination",
      "dest",
    ]);
    for (const [k, prop] of Object.entries(dumpProps)) {
      expect(prop["type"], k).toBe("string");
      expect(typeof prop["description"], k).toBe("string");
    }
  });

  it("publishes full input schemas for sqlite_vacuum_into and sqlite_dump via MCP tools/list", async () => {
    const { tools: listedTools } = await client.listTools();

    const vacTool = listedTools.find((t) => t.name === "sqlite_vacuum_into");
    expect(vacTool).toBeDefined();
    expect(vacTool?.inputSchema.additionalProperties).toBe(false);
    expect(vacTool?.inputSchema.required).toBeUndefined();
    const vacListedProps = vacTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(vacListedProps)).toContain("outputPath");
    expect(Object.keys(vacListedProps)).toContain("schema");
    expect(vacListedProps["outputPath"]?.["type"]).toBe("string");
    expect(vacListedProps["outputPath"]?.["description"]).toBe(
      "Path for the output database file. Creates a compacted copy of the database.",
    );

    const dumpTool = listedTools.find((t) => t.name === "sqlite_dump");
    expect(dumpTool).toBeDefined();
    expect(dumpTool?.inputSchema.additionalProperties).toBe(false);
    expect(dumpTool?.inputSchema.required).toBeUndefined();
    const dumpListedProps = dumpTool?.inputSchema.properties as Record<
      string,
      Record<string, unknown>
    >;
    expect(Object.keys(dumpListedProps)).toContain("outputPath");
    expect(Object.keys(dumpListedProps)).toContain("dumpPath");
    expect(Object.keys(dumpListedProps)).toContain("schema");
    expect(dumpListedProps["outputPath"]?.["type"]).toBe("string");
    expect(dumpListedProps["outputPath"]?.["description"]).toBe(
      "Absolute path where the SQL text dump file will be written (e.g. '/path/to/dump.sql')",
    );
  });

  it("handles sqlite_vacuum_into happy paths, aliases, null optionals, and errors via MCP callTool", async () => {
    const vac1 = path.join(tmpDir, "vac1.db");
    const vac2 = path.join(tmpDir, "vac2.sqlite");
    const vac3 = path.join(tmpDir, "vac3.db");

    const res1 = await callToolJson(client, "sqlite_vacuum_into", {
      outputPath: vac1,
      schema: null,
    });
    expect(res1["success"]).toBe(true);
    expect(res1["outputPath"]).toBe(vac1);
    expect(Number(res1["sizeBytes"])).toBeGreaterThan(0);
    expect(fs.existsSync(vac1)).toBe(true);

    const res2 = await callToolJson(client, "sqlite_vacuum_into", {
      db: "main",
      targetPath: vac2,
    });
    expect(res2["success"]).toBe(true);
    expect(res2["outputPath"]).toBe(vac2);
    expect(fs.existsSync(vac2)).toBe(true);

    const res3 = await callToolJson(client, "sqlite_vacuum_into", {
      outputPath: null,
      backupPath: vac3,
    });
    expect(res3["success"]).toBe(true);
    expect(res3["outputPath"]).toBe(vac3);

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {}),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", { outputPath: "" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", { outputPath: dbPath }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: path.join(tmpDir, "bad.sql"),
      }),
    ).toMatchObject({
      success: false,
      code: "INVALID_DATABASE_FILE",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: "../outside.db",
      }),
    ).toMatchObject({
      success: false,
      code: "SECURITY_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: path.join(tmpDir, "vac_temp.db"),
        schema: "temp",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: path.join(tmpDir, "vac_dot.db"),
        schema: "main.sub",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: path.join(tmpDir, "vac_missing.db"),
        schema: "nonexistent_schema",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    expect(
      await callToolJson(client, "sqlite_vacuum_into", {
        outputPath: path.join(tmpDir, "vac_extra.db"),
        extraKey: true,
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("handles sqlite_dump happy paths, aliases, null optionals, and errors via MCP callTool", async () => {
    const dump1 = path.join(tmpDir, "dump1.sql");
    const dump2 = path.join(tmpDir, "dump2.sql");
    const dump3 = path.join(tmpDir, "dump3.sql");
    const dumpTemp = path.join(tmpDir, "dump_temp.sql");

    const res1 = await callToolJson(client, "sqlite_dump", {
      outputPath: dump1,
      schema: null,
    });
    expect(res1["success"]).toBe(true);
    expect(res1["path"]).toBe(dump1);
    expect(fs.readFileSync(dump1, "utf8")).toContain(
      `INSERT INTO "items" ("id", "label") VALUES (1, 'alpha'), (2, 'beta');`,
    );

    const res2 = await callToolJson(client, "sqlite_dump", {
      database: "main",
      dumpPath: dump2,
    });
    expect(res2["success"]).toBe(true);
    expect(res2["path"]).toBe(dump2);

    const res3 = await callToolJson(client, "sqlite_dump", {
      outputPath: null,
      sqlPath: dump3,
    });
    expect(res3["success"]).toBe(true);
    expect(res3["path"]).toBe(dump3);

    await adapter.executeWriteQuery(
      "CREATE TEMP TABLE temp_dump_only (id INTEGER PRIMARY KEY, note TEXT)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO temp.temp_dump_only VALUES (9, 'scratch')",
    );
    const resTemp = await callToolJson(client, "sqlite_dump", {
      outputPath: dumpTemp,
      schema: "temp",
    });
    expect(resTemp["success"]).toBe(true);
    expect(fs.readFileSync(dumpTemp, "utf8")).toContain(
      `INSERT INTO "temp_dump_only" ("id", "note") VALUES (9, 'scratch');`,
    );

    expect(await callToolJson(client, "sqlite_dump", {})).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_dump", { outputPath: "" }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_dump", { outputPath: dbPath }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_dump", {
        outputPath: path.join(tmpDir, "bad.db"),
      }),
    ).toMatchObject({
      success: false,
      code: "INVALID_DUMP_FILE",
    });

    expect(
      await callToolJson(client, "sqlite_dump", {
        outputPath: "../outside.sql",
      }),
    ).toMatchObject({
      success: false,
      code: "SECURITY_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_dump", {
        outputPath: path.join(tmpDir, "dump_dot.sql"),
        schema: "main.sub",
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });

    expect(
      await callToolJson(client, "sqlite_dump", {
        outputPath: path.join(tmpDir, "dump_missing.sql"),
        schema: "nonexistent_schema",
      }),
    ).toMatchObject({
      success: false,
      code: "DATABASE_NOT_FOUND",
    });

    expect(
      await callToolJson(client, "sqlite_dump", {
        outputPath: path.join(tmpDir, "dump_extra.sql"),
        extraKey: true,
      }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
    });
  });

  it("maintains pre-parse -> validation idempotency and rejects non-plain objects, dirty containers, Symbols, and __proto__", async () => {
    const vacPath = path.join(tmpDir, "idempotent.db");
    const regVac = VacuumIntoCopySchema.parse({
      outputPath: null,
      targetPath: vacPath,
      schema: null,
    });
    expect(VacuumIntoCopyValidationSchema.parse(regVac)).toEqual({
      outputPath: vacPath,
    });

    const dumpPath = path.join(tmpDir, "idempotent.sql");
    const regDump = SqlDumpSchema.parse({
      outputPath: null,
      dumpPath,
      db: "main",
    });
    expect(SqlDumpValidationSchema.parse(regDump)).toEqual({
      outputPath: dumpPath,
      schema: "main",
    });

    class CustomBox {
      outputPath = vacPath;
    }
    const nonEnumCtorObj = Object.defineProperty(
      { outputPath: vacPath },
      "constructor",
      { value: "bad", enumerable: false },
    );
    const nonEnumProtoPropObj = Object.defineProperty(
      { outputPath: vacPath },
      "prototype",
      { value: "bad", enumerable: false },
    );
    const nonEnumDunderProtoObj = Object.defineProperty(
      { outputPath: vacPath },
      "__proto__",
      { value: "bad", enumerable: false },
    );
    const nonEnumCtorArr = Object.defineProperty([vacPath], "constructor", {
      value: "bad",
      enumerable: false,
    });
    const nonEnumCtorSet = Object.defineProperty(
      new Set([vacPath]),
      "constructor",
      { value: "bad", enumerable: false },
    );
    const nonEnumCtorMap = Object.defineProperty(
      new Map([["outputPath", vacPath]]),
      "constructor",
      { value: "bad", enumerable: false },
    );
    const cyclicObj: Record<string, unknown> = { outputPath: vacPath };
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>([["outputPath", vacPath]]);
    cyclicMap.set("self", cyclicMap);

    const nonPlainTopLevel: unknown[] = [
      new Date(),
      /vac/,
      new Error("err"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new Int32Array([1, 2]),
      new DataView(new ArrayBuffer(8)),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ outputPath: vacPath }),
      JSON.parse(`{"__proto__":{"outputPath":${JSON.stringify(vacPath)}}}`),
      nonEnumCtorObj,
      nonEnumProtoPropObj,
      nonEnumDunderProtoObj,
      nonEnumCtorArr,
      nonEnumCtorSet,
      nonEnumCtorMap,
      cyclicObj,
      cyclicArr,
      cyclicSet,
      cyclicMap,
      new Map([
        ["outputPath", vacPath],
        ["constructor", "bad"],
      ]),
      new Map([
        ["outputPath", vacPath],
        ["prototype", "bad"],
      ]),
      new Map([
        ["outputPath", vacPath],
        ["__proto__", "bad"],
      ]),
      { [Symbol("extra")]: vacPath },
      { outputPath: vacPath, extra: Symbol("s") },
      { outputPath: vacPath, extra: () => "fn" },
      { outputPath: vacPath, extra: 1n },
      Symbol("top"),
      () => vacPath,
      1n,
      null,
      42,
      [],
      new Set(),
      ["a", "b", "c", "d"],
    ];

    for (const bad of nonPlainTopLevel) {
      for (const parsed of [
        VacuumIntoCopyValidationSchema.safeParse(bad),
        VacuumIntoCopyCodeModeValidationSchema.safeParse(bad),
        SqlDumpValidationSchema.safeParse(bad),
        SqlDumpCodeModeValidationSchema.safeParse(bad),
      ]) {
        expect(parsed.success).toBe(false);
        if (!parsed.success) {
          expect(parsed.error.message).not.toMatch(/received symbol/i);
        }
      }

      const vacRes = (await tools.get("sqlite_vacuum_into")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(vacRes["success"]).toBe(false);
      expect(vacRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(vacRes["error"])).not.toMatch(/received symbol/i);

      const dumpRes = (await tools.get("sqlite_dump")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(dumpRes["success"]).toBe(false);
      expect(dumpRes["code"]).toBe("VALIDATION_ERROR");
      expect(String(dumpRes["error"])).not.toMatch(/received symbol/i);
    }

    for (const symParsed of [
      VacuumIntoCopySchema.safeParse({ outputPath: Symbol("s") }),
      VacuumIntoCopySchema.safeParse({ schema: Symbol("s") }),
      SqlDumpSchema.safeParse({ outputPath: Symbol("s") }),
      SqlDumpSchema.safeParse({ schema: Symbol("s") }),
      VacuumIntoCopyCodeModeValidationSchema.safeParse({ outputPath: {} }),
      VacuumIntoCopyCodeModeValidationSchema.safeParse({ outputPath: new Date() }),
      SqlDumpCodeModeValidationSchema.safeParse({ outputPath: {} }),
      SqlDumpCodeModeValidationSchema.safeParse({ outputPath: new Date() }),
    ]) {
      expect(symParsed.success).toBe(false);
      if (!symParsed.success) {
        expect(symParsed.error.message).not.toMatch(/received symbol/i);
      }
    }

    const dirtyArray = Object.assign([vacPath], { extra: "bad" });
    const dirtySet = Object.assign(new Set([vacPath]), { extra: "bad" });
    const dirtyMap = Object.assign(new Map([["outputPath", vacPath]]), {
      extra: "bad",
    });

    expect(VacuumIntoCopyValidationSchema.safeParse(dirtyArray).success).toBe(
      false,
    );
    expect(VacuumIntoCopyValidationSchema.safeParse(dirtySet).success).toBe(
      false,
    );
    expect(VacuumIntoCopyValidationSchema.safeParse(dirtyMap).success).toBe(
      false,
    );
    expect(
      VacuumIntoCopyValidationSchema.safeParse({ outputPath: dirtyArray })
        .success,
    ).toBe(false);
    expect(
      VacuumIntoCopyValidationSchema.safeParse({ outputPath: new Date() })
        .success,
    ).toBe(false);
    expect(
      VacuumIntoCopyValidationSchema.safeParse({
        outputPath: vacPath,
        schema: new Date(),
      }).success,
    ).toBe(false);
    expect(
      VacuumIntoCopyCodeModeValidationSchema.safeParse(dirtyArray).success,
    ).toBe(false);
    expect(
      VacuumIntoCopyCodeModeValidationSchema.safeParse(dirtySet).success,
    ).toBe(false);
    expect(
      VacuumIntoCopyCodeModeValidationSchema.safeParse(dirtyMap).success,
    ).toBe(false);

    expect(SqlDumpValidationSchema.safeParse(dirtyArray).success).toBe(false);
    expect(SqlDumpValidationSchema.safeParse(dirtySet).success).toBe(false);
    expect(SqlDumpValidationSchema.safeParse(dirtyMap).success).toBe(false);
    expect(
      SqlDumpValidationSchema.safeParse({ outputPath: dirtyArray }).success,
    ).toBe(false);
    expect(
      SqlDumpValidationSchema.safeParse({ outputPath: new Date() }).success,
    ).toBe(false);
    expect(
      SqlDumpValidationSchema.safeParse({
        outputPath: dumpPath,
        schema: new Date(),
      }).success,
    ).toBe(false);
    expect(
      SqlDumpCodeModeValidationSchema.safeParse(dirtyArray).success,
    ).toBe(false);
    expect(SqlDumpCodeModeValidationSchema.safeParse(dirtySet).success).toBe(
      false,
    );
    expect(SqlDumpCodeModeValidationSchema.safeParse(dirtyMap).success).toBe(
      false,
    );
  });

  it("gates Code Mode heuristics behind context.isCodeMode === true on Direct MCP and supports full Code Mode parity", async () => {
    const directVacPath = path.join(tmpDir, "direct_gate.db");
    const directDumpPath = path.join(tmpDir, "direct_gate.sql");

    // Direct MCP ValidationSchemas reject containers, snake_case, and blank canonical overrides
    for (const cmOnlyVac of [
      [directVacPath],
      ["main", directVacPath],
      new Set([directVacPath]),
      new Map([["outputPath", directVacPath]]),
      { outputPath: [directVacPath] },
      { outputPath: new Set([directVacPath]) },
      { outputPath: directVacPath, schema: ["main"] },
      { output_path: directVacPath },
      { target_path: directVacPath },
      { outputPath: "", targetPath: directVacPath },
      { outputPath: directVacPath, schema: "", database: "main" },
    ]) {
      expect(VacuumIntoCopyValidationSchema.safeParse(cmOnlyVac).success).toBe(
        false,
      );
    }

    for (const cmOnlyDump of [
      [directDumpPath],
      ["main", directDumpPath],
      new Set([directDumpPath]),
      new Map([["outputPath", directDumpPath]]),
      { outputPath: [directDumpPath] },
      { outputPath: new Set([directDumpPath]) },
      { outputPath: directDumpPath, schema: ["main"] },
      { dump_path: directDumpPath },
      { sql_path: directDumpPath },
      { output_path: directDumpPath },
      { outputPath: "", dumpPath: directDumpPath },
      { outputPath: directDumpPath, schema: "", database: "main" },
    ]) {
      expect(SqlDumpValidationSchema.safeParse(cmOnlyDump).success).toBe(false);
    }

    // CodeModeValidationSchemas retain containers, quotes, snake_case, and blank canonical overrides
    expect(
      VacuumIntoCopyCodeModeValidationSchema.parse(["main", directVacPath]),
    ).toEqual({ schema: "main", outputPath: directVacPath });
    expect(
      VacuumIntoCopyCodeModeValidationSchema.parse({
        target_path: `"${directVacPath}"`,
        schema: "",
        database: new Set(["main"]),
      }),
    ).toEqual({ outputPath: directVacPath, schema: "main" });
    expect(
      SqlDumpCodeModeValidationSchema.parse(
        new Map<string, unknown>([
          ["dump_path", new Set([`"${directDumpPath}"`])],
          ["schema", ""],
          ["db", ["main"]],
        ]),
      ),
    ).toEqual({ outputPath: directDumpPath, schema: "main" });
    expect(
      VacuumIntoCopyCodeModeValidationSchema.safeParse({
        target_path: `"${directVacPath}"`,
        schema: "[]",
        database: new Set(["main"]),
      }).success,
    ).toBe(false);
    expect(
      SqlDumpCodeModeValidationSchema.safeParse(
        new Map<string, unknown>([
          ["dump_path", new Set([`"${directDumpPath}"`])],
          ["schema", "[]"],
          ["db", ["main"]],
        ]),
      ).success,
    ).toBe(false);

    // Direct MCP callTool rejects quoted paths with SECURITY_ERROR and snake_case/blank canonical with VALIDATION_ERROR
    const directQuotedVac = await callToolJson(client, "sqlite_vacuum_into", {
      outputPath: `"${directVacPath}"`,
    });
    expect(VacuumIntoCopyOutputSchema.safeParse(directQuotedVac).success).toBe(
      true,
    );
    expect(directQuotedVac["success"]).toBe(false);
    expect(directQuotedVac["code"]).toBe("SECURITY_ERROR");
    expect(fs.existsSync(directVacPath)).toBe(false);

    const directQuotedDump = await callToolJson(client, "sqlite_dump", {
      outputPath: `"${directDumpPath}"`,
    });
    expect(SqlDumpOutputSchema.safeParse(directQuotedDump).success).toBe(true);
    expect(directQuotedDump["success"]).toBe(false);
    expect(directQuotedDump["code"]).toBe("SECURITY_ERROR");
    expect(fs.existsSync(directDumpPath)).toBe(false);

    for (const [tool, args] of [
      ["sqlite_vacuum_into", { output_path: directVacPath }],
      ["sqlite_vacuum_into", { outputPath: "", targetPath: directVacPath }],
      [
        "sqlite_vacuum_into",
        { outputPath: directVacPath, schema: "", database: "main" },
      ],
      ["sqlite_dump", { dump_path: directDumpPath }],
      ["sqlite_dump", { outputPath: "", dumpPath: directDumpPath }],
      [
        "sqlite_dump",
        { outputPath: directDumpPath, schema: "", database: "main" },
      ],
    ] as const) {
      const res = await callToolJson(client, tool, args);
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-cm-vac-dump",
      scopes: ["read", "write", "admin"],
    }).createSandboxBindings() as {
      admin: {
        vacuumInto: (...args: unknown[]) => Promise<Record<string, unknown>>;
        dump: (...args: unknown[]) => Promise<Record<string, unknown>>;
      };
    };

    const cmVac1 = path.join(tmpDir, "cm_vac1.db");
    const cmVac2 = path.join(tmpDir, "cm_vac2.db");
    const cmVac3 = path.join(tmpDir, "cm_vac3.db");
    expect(await api.admin.vacuumInto(cmVac1)).toMatchObject({
      success: true,
      outputPath: cmVac1,
    });
    expect(fs.existsSync(cmVac1)).toBe(true);

    expect(await api.admin.vacuumInto("main", cmVac2)).toMatchObject({
      success: true,
      outputPath: cmVac2,
    });
    expect(fs.existsSync(cmVac2)).toBe(true);

    expect(
      await api.admin.vacuumInto({
        output_path: `"${cmVac3}"`,
        schema: "",
        database: new Set(["main"]),
      }),
    ).toMatchObject({
      success: true,
      outputPath: cmVac3,
    });
    expect(fs.existsSync(cmVac3)).toBe(true);

    const cmDump1 = path.join(tmpDir, "cm_dump1.sql");
    const cmDump2 = path.join(tmpDir, "cm_dump2.sql");
    const cmDump3 = path.join(tmpDir, "cm_dump3.sql");
    expect(await api.admin.dump(cmDump1)).toMatchObject({
      success: true,
      path: cmDump1,
    });
    expect(fs.existsSync(cmDump1)).toBe(true);

    expect(await api.admin.dump("main", cmDump2)).toMatchObject({
      success: true,
      path: cmDump2,
    });
    expect(fs.existsSync(cmDump2)).toBe(true);

    expect(
      await api.admin.dump({
        dump_path: new Set([`"${cmDump3}"`]),
        schema: "",
        db: ["main"],
      }),
    ).toMatchObject({
      success: true,
      path: cmDump3,
    });
    expect(fs.existsSync(cmDump3)).toBe(true);

    // IS_DIRECTORY parity across sqlite_vacuum_into and sqlite_dump
    const dirVac = path.join(tmpDir, "dir_target.db");
    const dirDump = path.join(tmpDir, "dir_target.sql");
    fs.mkdirSync(dirVac, { recursive: true });
    fs.mkdirSync(dirDump, { recursive: true });
    expect(
      await callToolJson(client, "sqlite_vacuum_into", { outputPath: dirVac }),
    ).toMatchObject({
      success: false,
      code: "IS_DIRECTORY",
      category: "validation",
      recoverable: false,
      outputPath: dirVac,
    });
    expect(
      await callToolJson(client, "sqlite_dump", { outputPath: dirDump }),
    ).toMatchObject({
      success: false,
      code: "IS_DIRECTORY",
      category: "validation",
      recoverable: false,
      path: dirDump,
    });
  });

  it("maintains Native/WASM MCP InMemoryTransport and Code Mode parity for sqlite_vacuum_into and sqlite_dump", async () => {
    const wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE items (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
    );

    const wasmServer = new McpServer({
      name: "test-wasm-admin-vacuum-dump",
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

      const listed = await wasmClient.listTools();
      const vacTool = listed.tools.find(
        (t) => t.name === "sqlite_vacuum_into",
      );
      const dumpTool = listed.tools.find((t) => t.name === "sqlite_dump");
      expect(vacTool?.inputSchema.additionalProperties).toBe(false);
      expect(dumpTool?.inputSchema.additionalProperties).toBe(false);

      const wasmVacPath = path.join(tmpDir, "wasm_vac.db");
      const wasmDumpPath = path.join(tmpDir, "wasm_dump.sql");

      for (const args of [
        { outputPath: wasmVacPath },
        { targetPath: `  ${wasmVacPath}  `, db: "main" },
        { outputPath: null, backupPath: wasmVacPath, schema: null },
      ]) {
        const res = await callToolJson(wasmClient, "sqlite_vacuum_into", args);
        expect(VacuumIntoCopyOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          wasmLimitation: true,
          outputPath: wasmVacPath,
        });
      }

      for (const args of [
        { outputPath: wasmDumpPath },
        { dumpPath: `  ${wasmDumpPath}  `, database: "main" },
        { outputPath: null, sqlPath: wasmDumpPath, schema: null },
      ]) {
        const res = await callToolJson(wasmClient, "sqlite_dump", args);
        expect(SqlDumpOutputSchema.safeParse(res).success).toBe(true);
        expect(res).toMatchObject({
          success: false,
          code: "VALIDATION_ERROR",
          category: "validation",
          recoverable: false,
          wasmLimitation: true,
          path: wasmDumpPath,
        });
      }

      for (const [tool, badArgs] of [
        ["sqlite_vacuum_into", {}],
        ["sqlite_vacuum_into", { outputPath: "" }],
        [
          "sqlite_vacuum_into",
          { outputPath: "", targetPath: wasmVacPath },
        ],
        ["sqlite_vacuum_into", { output_path: wasmVacPath }],
        [
          "sqlite_vacuum_into",
          { outputPath: wasmVacPath, extraParam: true },
        ],
        ["sqlite_dump", {}],
        ["sqlite_dump", { outputPath: "" }],
        ["sqlite_dump", { outputPath: "", dumpPath: wasmDumpPath }],
        ["sqlite_dump", { dump_path: wasmDumpPath }],
        ["sqlite_dump", { outputPath: wasmDumpPath, extraParam: true }],
      ] as const) {
        const res = await callToolJson(wasmClient, tool, badArgs);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["category"]).toBe("validation");
        expect(res["wasmLimitation"]).toBeUndefined();
      }

      const wasmApi = createSqliteApi(wasmAdapter.getToolDefinitions(), {
        timestamp: new Date(),
        requestId: "test-wasm-cm-vac-dump",
        scopes: ["read", "write", "admin"],
      }).createSandboxBindings() as {
        admin: {
          vacuumInto: (...args: unknown[]) => Promise<Record<string, unknown>>;
          dump: (...args: unknown[]) => Promise<Record<string, unknown>>;
        };
      };
      expect(await wasmApi.admin.vacuumInto("main", wasmVacPath)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        recoverable: false,
        wasmLimitation: true,
        outputPath: wasmVacPath,
      });
      expect(await wasmApi.admin.dump("main", wasmDumpPath)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        recoverable: false,
        wasmLimitation: true,
        path: wasmDumpPath,
      });

      // WASM MCP parity for conflicting aliases + Code Mode positional/options conflicts
      for (const [tool, conflictArgs] of [
        ["sqlite_vacuum_into", { outputPath: wasmVacPath, targetPath: path.join(tmpDir, "wasm_vac_2.db") }],
        ["sqlite_vacuum_into", { outputPath: wasmVacPath, schema: "main", db: "temp" }],
        ["sqlite_dump", { outputPath: wasmDumpPath, dumpPath: path.join(tmpDir, "wasm_dump_2.sql") }],
        ["sqlite_dump", { outputPath: wasmDumpPath, schema: "main", database: "temp" }],
      ] as const) {
        const res = await callToolJson(wasmClient, tool, conflictArgs);
        expect(res["success"]).toBe(false);
        expect(res["code"]).toBe("VALIDATION_ERROR");
        expect(res["wasmLimitation"]).toBeUndefined();
      }
      expect(
        await wasmApi.admin.vacuumInto(wasmVacPath, { outputPath: path.join(tmpDir, "wasm_vac_2.db") }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
      expect(
        await wasmApi.admin.dump("main", wasmDumpPath, { schema: "temp" }),
      ).toMatchObject({ success: false, code: "VALIDATION_ERROR" });
    } finally {
      clearToolScopes();
      await wasmClient.close().catch(() => undefined);
      await wasmServer.close().catch(() => undefined);
      await wasmAdapter.disconnect().catch(() => undefined);
    }
  });

  it("rejects conflicting path and schema aliases in Direct MCP and Code Mode while deduplicating matching aliases and supporting attached schemas", async () => {
    const vacA = path.join(tmpDir, "conflict_a.db");
    const vacB = path.join(tmpDir, "conflict_b.db");
    const dumpA = path.join(tmpDir, "conflict_a.sql");
    const dumpB = path.join(tmpDir, "conflict_b.sql");

    // Matching trimmed Direct MCP aliases deduplicate cleanly
    expect(
      VacuumIntoCopyValidationSchema.parse({
        outputPath: `  ${vacA}  `,
        targetPath: vacA,
        schema: "  main  ",
        db: "main",
      }),
    ).toEqual({ outputPath: vacA, schema: "main" });
    expect(
      SqlDumpValidationSchema.parse({
        outputPath: `  ${dumpA}  `,
        dumpPath: dumpA,
        schema: "  main  ",
        database: "main",
      }),
    ).toEqual({ outputPath: dumpA, schema: "main" });

    // Matching Code Mode normalized container/quoted/snake_case aliases deduplicate cleanly
    expect(
      VacuumIntoCopyCodeModeValidationSchema.parse({
        outputPath: [`"${vacA}"`],
        target_path: `  ${vacA}  `,
        schema: new Set(["  main  "]),
        db: "main",
      }),
    ).toEqual({ outputPath: vacA, schema: "main" });
    expect(
      SqlDumpCodeModeValidationSchema.parse({
        outputPath: [`"${dumpA}"`],
        dump_path: `  ${dumpA}  `,
        schema: ["  main  "],
        alias: "main",
      }),
    ).toEqual({ outputPath: dumpA, schema: "main" });

    // Direct MCP rejects literal quote mismatch that Code Mode normalizes cleanly
    expect(
      VacuumIntoCopyValidationSchema.safeParse({
        outputPath: vacA,
        targetPath: `"${vacA}"`,
      }).success,
    ).toBe(false);
    expect(
      SqlDumpValidationSchema.safeParse({
        outputPath: dumpA,
        dumpPath: `"${dumpA}"`,
      }).success,
    ).toBe(false);

    const directVacConflicts: Record<string, unknown>[] = [
      { outputPath: vacA, targetPath: vacB },
      { targetPath: vacA, backupPath: vacB },
      { outputPath: vacA, targetPath: '""' },
      { outputPath: vacA, schema: "main", db: "temp" },
      { outputPath: vacA, database: "main", alias: "other" },
      { outputPath: vacA, schema: "main", db: '""' },
    ];
    const directDumpConflicts: Record<string, unknown>[] = [
      { outputPath: dumpA, dumpPath: dumpB },
      { dumpPath: dumpA, sqlPath: dumpB },
      { outputPath: dumpA, exportPath: '""' },
      { outputPath: dumpA, schema: "main", db: "temp" },
      { outputPath: dumpA, database: "main", alias: "other" },
      { outputPath: dumpA, schema: "main", db: '""' },
    ];

    for (const bad of directVacConflicts) {
      expect(VacuumIntoCopyValidationSchema.safeParse(bad).success).toBe(false);
      expect(VacuumIntoCopyCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      const wireRes = await callToolJson(client, "sqlite_vacuum_into", bad);
      expect(wireRes["success"]).toBe(false);
      expect(wireRes["code"]).toBe("VALIDATION_ERROR");
      expect(fs.existsSync(vacA)).toBe(false);
      expect(fs.existsSync(vacB)).toBe(false);
    }
    for (const bad of directDumpConflicts) {
      expect(SqlDumpValidationSchema.safeParse(bad).success).toBe(false);
      expect(SqlDumpCodeModeValidationSchema.safeParse(bad).success).toBe(false);
      const wireRes = await callToolJson(client, "sqlite_dump", bad);
      expect(wireRes["success"]).toBe(false);
      expect(wireRes["code"]).toBe("VALIDATION_ERROR");
      expect(fs.existsSync(dumpA)).toBe(false);
      expect(fs.existsSync(dumpB)).toBe(false);
    }

    // Code Mode schema-level snake_case and positional+options conflicts fail cleanly
    for (const badCmVac of [
      { outputPath: vacA, output_path: vacB },
      { outputPath: vacA, target_path: vacB },
      [vacA, { outputPath: vacB }],
      ["main", vacA, { schema: "temp" }],
      ["main", vacA, { outputPath: vacB }],
      [{ outputPath: vacA }, vacB],
      ["main", { outputPath: vacA, schema: "temp" }],
      [{ outputPath: vacA, schema: "main" }, "temp"],
    ]) {
      expect(
        VacuumIntoCopyCodeModeValidationSchema.safeParse(badCmVac).success,
      ).toBe(false);
    }
    for (const badCmDump of [
      { outputPath: dumpA, output_path: dumpB },
      { outputPath: dumpA, dump_path: dumpB },
      { outputPath: dumpA, sql_path: dumpB },
      [dumpA, { dumpPath: dumpB }],
      ["main", dumpA, { schema: "temp" }],
      ["main", dumpA, { outputPath: dumpB }],
      [{ dumpPath: dumpA }, dumpB],
      ["main", { outputPath: dumpA, schema: "temp" }],
      [{ outputPath: dumpA, schema: "main" }, "temp"],
    ]) {
      expect(SqlDumpCodeModeValidationSchema.safeParse(badCmDump).success).toBe(
        false,
      );
    }

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "test-cm-conflicts",
      scopes: ["read", "write", "admin"],
    }).createSandboxBindings() as {
      admin: {
        vacuumInto: (...args: unknown[]) => Promise<Record<string, unknown>>;
        dump: (...args: unknown[]) => Promise<Record<string, unknown>>;
      };
    };

    for (const res of [
      await api.admin.vacuumInto(vacA, { outputPath: vacB }),
      await api.admin.vacuumInto(vacA, { output_path: vacB }),
      await api.admin.vacuumInto(vacA, { targetPath: vacB }),
      await api.admin.vacuumInto("main", vacA, { schema: "temp" }),
      await api.admin.vacuumInto("main", vacA, { outputPath: vacB }),
      await api.admin.vacuumInto({ outputPath: vacA }, vacB),
      await api.admin.vacuumInto("main", { outputPath: vacA, schema: "temp" }),
      await api.admin.vacuumInto({ outputPath: vacA, output_path: vacB }),
      await api.admin.dump(dumpA, { outputPath: dumpB }),
      await api.admin.dump(dumpA, { dump_path: dumpB }),
      await api.admin.dump(dumpA, { sqlPath: dumpB }),
      await api.admin.dump("main", dumpA, { schema: "temp" }),
      await api.admin.dump("main", dumpA, { outputPath: dumpB }),
      await api.admin.dump({ dumpPath: dumpA }, dumpB),
      await api.admin.dump("main", { outputPath: dumpA, schema: "temp" }),
      await api.admin.dump({ outputPath: dumpA, output_path: dumpB }),
    ]) {
      expect(res["success"]).toBe(false);
      expect(res["code"]).toBe("VALIDATION_ERROR");
    }

    // Matching Code Mode positional+options succeed cleanly
    const vacMatch = path.join(tmpDir, "cm_match.db");
    const dumpMatch = path.join(tmpDir, "cm_match.sql");
    expect(
      await api.admin.vacuumInto("main", vacMatch, {
        outputPath: `"${vacMatch}"`,
        schema: "  main  ",
      }),
    ).toMatchObject({ success: true, outputPath: vacMatch });
    expect(fs.existsSync(vacMatch)).toBe(true);
    expect(
      await api.admin.dump("main", dumpMatch, {
        dump_path: `"${dumpMatch}"`,
        database: "main",
      }),
    ).toMatchObject({ success: true, path: dumpMatch });
    expect(fs.existsSync(dumpMatch)).toBe(true);

    // Attached database schema works for both sqlite_vacuum_into and sqlite_dump
    const attachedDbPath = path.join(tmpDir, "attached_src.db");
    const seedAttached = createTestAdapter();
    await seedAttached.connect({ type: "sqlite", connectionString: attachedDbPath });
    await seedAttached.executeWriteQuery(
      "CREATE TABLE arch_items (id INTEGER PRIMARY KEY, tag TEXT NOT NULL)",
    );
    await seedAttached.executeWriteQuery(
      "INSERT INTO arch_items (id, tag) VALUES (7, 'archived')",
    );
    await seedAttached.disconnect();

    expect(
      await callToolJson(client, "sqlite_attach_database", {
        filepath: attachedDbPath,
        alias: "arch",
      }),
    ).toMatchObject({ success: true });
    try {
      const vacArch = path.join(tmpDir, "vac_arch.db");
      const dumpArch = path.join(tmpDir, "dump_arch.sql");
      expect(
        await callToolJson(client, "sqlite_vacuum_into", {
          outputPath: vacArch,
          schema: "arch",
        }),
      ).toMatchObject({ success: true, outputPath: vacArch });
      expect(fs.existsSync(vacArch)).toBe(true);

      expect(
        await callToolJson(client, "sqlite_dump", {
          outputPath: dumpArch,
          schema: "arch",
        }),
      ).toMatchObject({ success: true, path: dumpArch });
      const archSql = fs.readFileSync(dumpArch, "utf8");
      expect(archSql).toContain("CREATE TABLE arch_items");
      expect(archSql).toContain(
        `INSERT INTO "arch_items" ("id", "tag") VALUES (7, 'archived');`,
      );
      expect(archSql).not.toContain(`INSERT INTO "items"`);
    } finally {
      await callToolJson(client, "sqlite_detach_database", { alias: "arch" });
    }
  });
});
