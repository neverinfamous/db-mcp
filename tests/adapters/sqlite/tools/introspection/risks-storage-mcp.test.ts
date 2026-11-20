/**
 * Introspection Part 4 MCP Contract & Regression Tests
 *
 * End-to-end MCP protocol (`McpServer` + `Client` + `InMemoryTransport` + `applyErrorPatch`),
 * Dual-Schema verification, Direct MCP vs Code Mode `isCodeMode` gating, and Native/WASM parity
 * for `sqlite_migration_risks` and `sqlite_storage_analysis`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  MigrationRisksSchema,
  MigrationRisksValidationSchema,
  StorageAnalysisSchema,
  StorageAnalysisValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first: unknown = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (isRecord(parsed)) {
        return parsed;
      }
    } catch {
      return { rawText: raw };
    }
  }
  return {};
}

describe("Introspection Part 4 MCP Contract (Migration Risks & Storage Analysis)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> =>
    extractToolPayload(await client.callTool({ name, arguments: args }));

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL) STRICT",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER REFERENCES departments(id)) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO departments (id, name) VALUES (1, 'Engineering')",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO employees (id, name, dept_id) VALUES (1, 'Alice', 1)",
    );

    directTools = new Map();
    codeModeTools = new Map();
    const directCtx = { scopes: ["read", "write", "admin"] };
    const codeModeCtx = { ...directCtx, isCodeMode: true };
    for (const tool of adapter.getToolDefinitions()) {
      directTools.set(tool.name, (p) => tool.handler(p, directCtx as never));
      codeModeTools.set(tool.name, (p) => tool.handler(p, codeModeCtx as never));
    }

    mcpServer = new McpServer({
      name: "test-introspection-part4",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "introspection",
      rules: [],
      enabledGroups: new Set(["introspection"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await adapter.disconnect();
  });

  it("exposes top-level strict object schemas in tools/list", async () => {
    expect(MigrationRisksSchema._zod.def.type).toBe("object");
    expect(StorageAnalysisSchema._zod.def.type).toBe("object");

    const risksJson = z.toJSONSchema(MigrationRisksSchema, { io: "input" });
    expect(risksJson.additionalProperties).toBe(false);

    const storageJson = z.toJSONSchema(StorageAnalysisSchema, { io: "input" });
    expect(storageJson.additionalProperties).toBe(false);

    const listed = await client.listTools();
    const risksTool = listed.tools.find(
      (t) => t.name === "sqlite_migration_risks",
    );
    const storageTool = listed.tools.find(
      (t) => t.name === "sqlite_storage_analysis",
    );

    expect(risksTool?.inputSchema.type).toBe("object");
    expect(risksTool?.inputSchema.additionalProperties).toBe(false);
    expect(risksTool?.inputSchema.required).toBeUndefined();
    expect(
      Object.keys(risksTool?.inputSchema.properties ?? {}),
    ).toEqual(expect.arrayContaining(["statements", "statement", "sql"]));

    expect(storageTool?.inputSchema.type).toBe("object");
    expect(storageTool?.inputSchema.additionalProperties).toBe(false);
    expect(storageTool?.inputSchema.required).toBeUndefined();
    expect(
      Object.keys(storageTool?.inputSchema.properties ?? {}),
    ).toEqual(
      expect.arrayContaining([
        "excludeSystemTables",
        "includeTableDetails",
        "limit",
      ]),
    );

    for (const toolMeta of [risksTool, storageTool]) {
      const props = toolMeta?.inputSchema.properties;
      expect(props).toBeDefined();
      if (isRecord(props)) {
        for (const propSchema of Object.values(props)) {
          if (isRecord(propSchema)) {
            expect("default" in propSchema).toBe(false);
          }
        }
      }
    }

    expect(StorageAnalysisValidationSchema.parse(undefined)).toEqual({});
    expect(() => MigrationRisksValidationSchema.parse(undefined)).toThrow();
    expect(
      MigrationRisksValidationSchema.parse({ sql: "VACUUM" }),
    ).toEqual({ sql: "VACUUM" });
  });

  it("evaluates ALTER TABLE $ and non-ASCII column risks and strict Direct MCP validation over MCP", async () => {
    const ok = await callMcp("sqlite_migration_risks", {
      statements: [
        "ALTER TABLE departments RENAME col$1 TO col$2",
        "ALTER TABLE departments RENAME café TO coffee",
        "ALTER TABLE departments DROP $col",
        "ALTER TABLE departments ALTER $col TYPE TEXT",
        "ALTER TABLE departments MODIFY café TEXT",
      ],
    });
    expect(ok["success"]).toBe(true);
    const summary = isRecord(ok["summary"]) ? ok["summary"] : {};
    expect(summary["totalStatements"]).toBe(5);
    expect(summary["totalRisks"]).toBe(5);
    expect(summary["highestRisk"]).toBe("critical");

    // Empty {} reaches handler and returns structured domain error with recoverable: false
    const emptyErr = await callMcp("sqlite_migration_risks", {});
    expect(emptyErr["success"]).toBe(false);
    expect(emptyErr["code"]).toBe("VALIDATION_ERROR");
    expect(emptyErr["recoverable"]).toBe(false);

    // Direct MCP rejects empty/whitespace inputs, aliases, non-array statements, and unknown keys
    for (const badRisksArgs of [
      { statements: [] },
      { statements: ["   "] },
      { statements: [""] },
      { statement: "" },
      { statement: "   " },
      { sql: "" },
      { sql: "   " },
      { statements: [], sql: "VACUUM" },
      { statements: null, statement: "   ", sql: "DROP TABLE departments" },
      { statements: ["VACUUM"], statement: "" },
      { statements: ["VACUUM"], sql: "   " },
      { ddl: ["VACUUM"] },
      { query: "VACUUM" },
      { queries: ["VACUUM"] },
      { statements: "VACUUM" },
      { statements: ["VACUUM"], extraField: true },
    ]) {
      const err = await callMcp("sqlite_migration_risks", badRisksArgs);
      expect(err["success"]).toBe(false);
      expect(err["code"]).toBe("VALIDATION_ERROR");
      expect(String(err["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const emptyArrErr = await callMcp("sqlite_migration_risks", {
      statements: [],
    });
    expect(emptyArrErr["success"]).toBe(false);
    expect(emptyArrErr["error"]).toBe(
      "statements: statements array cannot be empty",
    );

    // Detects DEFAULT(...) without whitespace and adjacent single-quoted ALTER TABLE identifiers
    const alterEdgeRes = await callMcp("sqlite_migration_risks", {
      statements: [
        "ALTER TABLE employees ADD COLUMN created_at TEXT DEFAULT(datetime('now'))",
        "ALTER TABLE'employees'DROP COLUMN name",
        "ALTER TABLE employees ADD COLUMN'req_col'TEXT NOT NULL",
        "ALTER TABLE employees RENAME'name'TO'full_name'",
      ],
    });
    expect(alterEdgeRes["success"]).toBe(true);
    const alterEdgeSummary = isRecord(alterEdgeRes["summary"])
      ? alterEdgeRes["summary"]
      : {};
    expect(alterEdgeSummary["totalStatements"]).toBe(4);
    expect(alterEdgeSummary["totalRisks"]).toBe(4);
    expect(alterEdgeSummary["highestRisk"]).toBe("high");

    // In Direct MCP, JSON-array strings in `sql` are treated as literal SQL (1 invalid-syntax statement), not split into array
    const literalSqlJson = await callMcp("sqlite_migration_risks", {
      sql: JSON.stringify(["VACUUM", "BEGIN"]),
    });
    expect(literalSqlJson["success"]).toBe(true);
    expect(
      (literalSqlJson["summary"] as Record<string, unknown>)["totalStatements"],
    ).toBe(1);
    expect(
      (literalSqlJson["risks"] as Array<Record<string, unknown>>)[0]?.[
        "category"
      ],
    ).toBe("syntax");
  });

  it("returns storage analysis metrics and enforces strict Direct MCP validation over MCP", async () => {
    const ok = await callMcp("sqlite_storage_analysis", {});
    expect(ok["success"]).toBe(true);
    const database = isRecord(ok["database"]) ? ok["database"] : {};
    expect(typeof database["totalSizeBytes"]).toBe("number");
    expect(typeof database["totalPages"]).toBe("number");
    expect(Array.isArray(ok["tables"])).toBe(true);

    const nullOk = await callMcp("sqlite_storage_analysis", {
      includeTableDetails: null,
      excludeSystemTables: null,
      limit: null,
    });
    expect(nullOk["success"]).toBe(true);
    expect(Array.isArray(nullOk["tables"])).toBe(true);

    for (const badStorageArgs of [
      { limit: 0 },
      { limit: -0 },
      { limit: 501 },
      { limit: 2.5 },
      { limit: "5" },
      { limit: "'5'" },
      { limit: "" },
      { includeTableDetails: "false" },
      { includeTableDetails: 0 },
      { excludeSystemTables: "false" },
      { excludeSystemTables: 1 },
      { maxTables: 10 },
      { maxRows: 10 },
      { maxResults: 10 },
      { includeDetails: false },
      { tableDetails: false },
      { excludeSystem: false },
      { includeSystemTables: true },
      { include_table_details: false },
      { exclude_system_tables: true },
      { max_rows: 5 },
      { schema: "main" },
      { extraField: true },
    ]) {
      const err = await callMcp("sqlite_storage_analysis", badStorageArgs);
      expect(err["success"]).toBe(false);
      expect(err["code"]).toBe("VALIDATION_ERROR");
    }
  });

  it("rejects dirty objects/containers in Direct MCP while keeping Code Mode parity", async () => {
    const symObj: Record<PropertyKey, unknown> = {
      statements: ["VACUUM"],
      [Symbol("dirty")]: true,
    };
    const protoObj: Record<string, unknown> = { statements: ["VACUUM"] };
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const ctorObj: Record<string, unknown> = { statements: ["VACUUM"] };
    Object.defineProperty(ctorObj, "constructor", {
      value: "dirty",
      enumerable: false,
    });
    const prototypeObj: Record<string, unknown> = { statements: ["VACUUM"] };
    Object.defineProperty(prototypeObj, "prototype", {
      value: "dirty",
      enumerable: false,
    });
    const cyclicObj: Record<string, unknown> = { statements: ["VACUUM"] };
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = ["VACUUM"];
    cyclicArr.push(cyclicArr);
    const dirtyArr = ["VACUUM"];
    Object.defineProperty(dirtyArr, "constructor", {
      value: "dirty",
      enumerable: false,
    });

    for (const dirtyInput of [
      null,
      "VACUUM",
      ["VACUUM"],
      new Set(["VACUUM"]),
      new Map([["statements", ["VACUUM"]]]),
      new Date(),
      new RegExp("a"),
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2, 3]),
      new WeakSet(),
      { statements: new Set(["VACUUM"]) },
      { statements: ["VACUUM"], extra: 1n },
      { statements: cyclicArr },
      { statements: dirtyArr },
      cyclicObj,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
    ]) {
      const risksErr = (await directTools.get("sqlite_migration_risks")?.(
        dirtyInput,
      )) as Record<string, unknown>;
      expect(risksErr["success"]).toBe(false);
      expect(risksErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(risksErr["error"] ?? "")).not.toMatch(/received symbol/i);

      const storageErr = (await directTools.get("sqlite_storage_analysis")?.(
        dirtyInput,
      )) as Record<string, unknown>;
      expect(storageErr["success"]).toBe(false);
      expect(storageErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(storageErr["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const dirtyMap = new Map<string, unknown>([["statements", ["VACUUM"]]]);
    Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });
    for (const badCmInput of [new Date(), new URL("https://example.com"), dirtyMap]) {
      const cmRisksErr = (await codeModeTools.get("sqlite_migration_risks")?.(
        badCmInput,
      )) as Record<string, unknown>;
      expect(cmRisksErr["success"]).toBe(false);
      expect(cmRisksErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmRisksErr["error"] ?? "")).not.toMatch(/received symbol/i);

      const cmStorageErr = (await codeModeTools.get("sqlite_storage_analysis")?.(
        badCmInput,
      )) as Record<string, unknown>;
      expect(cmStorageErr["success"]).toBe(false);
      expect(cmStorageErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmStorageErr["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const cmMapRes = (await codeModeTools.get("sqlite_migration_risks")?.(
      new Map<string, unknown>([["ddl", new Set(["DROP TABLE departments"])]]),
    )) as Record<string, unknown>;
    expect(cmMapRes["success"]).toBe(true);
    expect(
      (cmMapRes["summary"] as Record<string, unknown>)["highestRisk"],
    ).toBe("critical");

    const cmStorageMap = (await codeModeTools.get("sqlite_storage_analysis")?.(
      new Map<string, unknown>([
        ["includeDetails", "'true'"],
        ["maxTables", "'1'"],
      ]),
    )) as Record<string, unknown>;
    expect(cmStorageMap["success"]).toBe(true);
    expect(Array.isArray(cmStorageMap["tables"])).toBe(true);
    expect((cmStorageMap["tables"] as unknown[]).length).toBe(1);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "introspection-part4-cm",
      scopes: ["read", "write", "admin"],
    });
    const apiRisks = (await api.introspection.migrationRisks(
      "DROP TABLE departments",
      "VACUUM",
    )) as Record<string, unknown>;
    expect(apiRisks["success"]).toBe(true);
    expect(
      (apiRisks["summary"] as Record<string, unknown>)["totalStatements"],
    ).toBe(2);

    const apiStorage = (await api.introspection.storageAnalysis(
      false,
      5,
    )) as Record<string, unknown>;
    expect(apiStorage["success"]).toBe(true);
    expect("tables" in apiStorage).toBe(false);
  });
});

describe("Introspection Part 4 MCP Contract (WASM SqliteAdapter)", () => {
  let wasmAdapter: SqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;

  beforeEach(async () => {
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT NOT NULL)",
    );
    await wasmAdapter.executeWriteQuery(
      "CREATE TABLE employees (id INTEGER PRIMARY KEY, name TEXT NOT NULL, dept_id INTEGER REFERENCES departments(id))",
    );
    await wasmAdapter.executeWriteQuery(
      "INSERT INTO departments (id, name) VALUES (1, 'Engineering')",
    );
    await wasmAdapter.executeWriteQuery(
      "INSERT INTO employees (id, name, dept_id) VALUES (1, 'Alice', 1)",
    );

    mcpServer = new McpServer({
      name: "test-introspection-part4-wasm",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    wasmAdapter.registerTools(mcpServer, {
      raw: "introspection",
      rules: [],
      enabledGroups: new Set(["introspection"]),
      excludedTools: new Set(),
      includedTools: new Set(),
    });

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-wasm-part4-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    clearToolScopes();
    await client.close();
    await mcpServer.close();
    await wasmAdapter.disconnect();
  });

  it("matches Native behavior for migration_risks and storage_analysis fallback over MCP", async () => {
    const risksRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_migration_risks",
        arguments: {
          statements: [
            "DROP TABLE departments",
            "ALTER TABLE employees ADD COLUMN email TEXT NOT NULL",
            "ALTER TABLE employees ADD COLUMN created_at TEXT DEFAULT(datetime('now'))",
            "ALTER TABLE'employees'DROP COLUMN name",
          ],
        },
      }),
    );
    expect(risksRes["success"]).toBe(true);
    const summary = isRecord(risksRes["summary"]) ? risksRes["summary"] : {};
    expect(summary["totalStatements"]).toBe(4);
    expect(summary["totalRisks"]).toBe(4);
    expect(summary["highestRisk"]).toBe("critical");
    const risks = Array.isArray(risksRes["risks"])
      ? (risksRes["risks"] as Array<Record<string, unknown>>)
      : [];
    expect(
      risks.some(
        (r) =>
          typeof r["description"] === "string" &&
          r["description"].includes("employees"),
      ),
    ).toBe(true);

    const emptyRisksErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_migration_risks",
        arguments: {},
      }),
    );
    expect(emptyRisksErr["success"]).toBe(false);
    expect(emptyRisksErr["code"]).toBe("VALIDATION_ERROR");

    const storageRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_storage_analysis",
        arguments: { limit: 10 },
      }),
    );
    expect(storageRes["success"]).toBe(true);
    expect(isRecord(storageRes["database"])).toBe(true);
    expect(Array.isArray(storageRes["tables"])).toBe(true);
    const tables = storageRes["tables"] as Array<Record<string, unknown>>;
    expect(
      tables.some((t) => t["name"] === "departments" && t["rowCount"] === 1),
    ).toBe(true);
    expect(
      tables.some((t) => t["name"] === "employees" && t["rowCount"] === 1),
    ).toBe(true);
  });
});
