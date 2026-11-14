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
  SqlDumpSchema,
  SqlDumpValidationSchema,
  VacuumIntoCopySchema,
  VacuumIntoCopyValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/admin.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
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
    const nonPlainTopLevel: unknown[] = [
      new Date(),
      /vac/,
      new Error("err"),
      new URL("https://example.com"),
      new Uint8Array([1, 2]),
      new ArrayBuffer(8),
      new CustomBox(),
      Object.create({ outputPath: vacPath }),
      JSON.parse(`{"__proto__":{"outputPath":${JSON.stringify(vacPath)}}}`),
      { [Symbol("extra")]: vacPath },
      null,
      42,
      [],
      new Set(),
      ["a", "b", "c", "d"],
    ];

    for (const bad of nonPlainTopLevel) {
      expect(VacuumIntoCopyValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(SqlDumpValidationSchema.safeParse(bad).success).toBe(false);

      const vacRes = (await tools.get("sqlite_vacuum_into")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(vacRes["success"]).toBe(false);
      expect(vacRes["code"]).toBe("VALIDATION_ERROR");

      const dumpRes = (await tools.get("sqlite_dump")?.(bad)) as Record<
        string,
        unknown
      >;
      expect(dumpRes["success"]).toBe(false);
      expect(dumpRes["code"]).toBe("VALIDATION_ERROR");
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
  });

  it("supports Code Mode api.admin.vacuumInto and api.admin.dump parity", async () => {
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

    const cmDump1 = path.join(tmpDir, "cm_dump1.sql");
    const cmDump2 = path.join(tmpDir, "cm_dump2.sql");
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
  });
});
