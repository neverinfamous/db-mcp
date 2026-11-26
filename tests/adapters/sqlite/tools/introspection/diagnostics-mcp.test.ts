/**
 * Introspection Diagnostics MCP Contract & Dual-Schema Tests
 *
 * Verifies Dual-Schema registration hygiene (`tools/list` JSON Schema without
 * `.default()` injectors or top-level preprocessing), end-to-end MCP protocol
 * (`McpServer` + `InMemoryTransport` + `applyErrorPatch`), and Native/WASM parity
 * for `sqlite_index_audit` and `sqlite_query_plan`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  IndexAuditSchema,
  IndexAuditValidationSchema,
  QueryPlanSchema,
  QueryPlanValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/introspection.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../../utils/test-adapter.js";

function extractToolPayload(
  callResult: Awaited<ReturnType<Client["callTool"]>>,
): Record<string, unknown> {
  if (isRecord(callResult.structuredContent)) {
    return callResult.structuredContent;
  }
  const content = Array.isArray(callResult.content) ? callResult.content : [];
  const first = content[0];
  if (isRecord(first) && typeof first["text"] === "string") {
    const raw = first["text"];
    const match = /<database_output>\s*([\s\S]*?)\s*<\/database_output>/.exec(
      raw,
    );
    const jsonText = match?.[1] ?? raw;
    const parsed: unknown = JSON.parse(jsonText);
    if (isRecord(parsed)) {
      return parsed;
    }
  }
  return {};
}

async function runStatements(
  adapter: { executeWriteQuery: (sql: string) => Promise<unknown> },
  statements: readonly string[],
): Promise<void> {
  for (const stmt of statements) {
    await adapter.executeWriteQuery(stmt);
  }
}

async function seedDiagnosticsDatabase(adapter: {
  executeWriteQuery: (sql: string) => Promise<unknown>;
}): Promise<void> {
  await runStatements(adapter, [
    `CREATE TABLE customers (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    )`,
    `CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER REFERENCES customers(id),
      status TEXT NOT NULL,
      order_date TEXT NOT NULL,
      quantity TEXT NOT NULL,
      notes TEXT
    )`,
    `CREATE TABLE no_rowid_kv (
      k TEXT PRIMARY KEY,
      v TEXT
    ) WITHOUT ROWID`,
    `CREATE TABLE "dot.test" (
      id INTEGER PRIMARY KEY,
      label TEXT
    )`,
    "CREATE INDEX idx_orders_status ON orders(status)",
    "CREATE INDEX idx_orders_status_date ON orders(status, order_date)",
    "CREATE INDEX idx_orders_qty_expr ON orders(CAST(quantity AS INTEGER))",
    "CREATE UNIQUE INDEX idx_customers_active_email ON customers(email) WHERE active = 1",
    "CREATE VIEW orders_view AS SELECT id, status FROM orders",
    "INSERT INTO customers (id, email, active) VALUES (1, 'a@example.com', 1), (2, 'b@example.com', 0)",
    "INSERT INTO orders (id, customer_id, status, order_date, quantity, notes) VALUES (1, 1, 'completed', '2026-01-01', '5', 'ok'), (2, 2, 'pending', '2026-01-02', '10', 'hold')",
    "INSERT INTO no_rowid_kv (k, v) VALUES ('alpha', '1')",
    'INSERT INTO "dot.test" (id, label) VALUES (1, \'row1\')',
  ]);
}

function introspectionGroupFilter() {
  return {
    raw: "introspection,-codemode",
    rules: [{ type: "exclude" as const, target: "codemode", isGroup: true }],
    enabledGroups: new Set(["introspection"]),
    excludedTools: new Set<string>(),
    includedTools: new Set<string>(),
  };
}

describe("Introspection Diagnostics MCP Contract (Native)", () => {
  let adapter: TestAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({ type: "sqlite", database: ":memory:" });
    await seedDiagnosticsDatabase(adapter);
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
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
      name: "test-introspection-diagnostics",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, introspectionGroupFilter());

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client?.close();
    await mcpServer?.close();
    await adapter?.disconnect();
    clearToolScopes();
  });

  it("exposes clean Dual-Schema JSON Schema without .default() injectors or alias mutation", async () => {
    if (client === undefined) throw new Error("Client not initialized");
    expect(IndexAuditSchema._zod.def.type).toBe("object");
    expect(QueryPlanSchema._zod.def.type).toBe("object");

    const auditJson = z.toJSONSchema(IndexAuditSchema, { io: "input" });
    expect(auditJson.type).toBe("object");
    expect(auditJson.additionalProperties).toBe(false);
    expect(auditJson.required).toBeUndefined();
    expect(
      auditJson.properties !== undefined
        ? Object.keys(auditJson.properties).sort()
        : [],
    ).toEqual([
      "excludeSystemTables",
      "minSeverity",
      "queriesToAnalyze",
      "recommendComposite",
      "schema",
      "table",
    ]);

    const planJson = z.toJSONSchema(QueryPlanSchema, { io: "input" });
    expect(planJson.type).toBe("object");
    expect(planJson.additionalProperties).toBe(false);
    expect(planJson.required).toBeUndefined();
    expect(
      planJson.properties !== undefined
        ? Object.keys(planJson.properties).sort()
        : [],
    ).toEqual(["parameters", "query", "sql"]);

    // Verify zero `.default()` on any tools/list property
    const listed = await client.listTools();
    for (const toolName of ["sqlite_index_audit", "sqlite_query_plan"]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      const props = tool?.inputSchema.properties;
      expect(props).toBeDefined();
      if (isRecord(props)) {
        for (const propSchema of Object.values(props)) {
          if (isRecord(propSchema)) {
            expect("default" in propSchema).toBe(false);
          }
        }
      }
    }

    // Registration parse of legacy `{ query }` must NOT inject `sql: ""`
    const parsedAlias = QueryPlanSchema.parse({
      query: "SELECT * FROM orders WHERE id = :id",
      parameters: { id: 1 },
    });
    expect("sql" in parsedAlias).toBe(false);
    expect(parsedAlias.query).toBe("SELECT * FROM orders WHERE id = :id");

    // Handler validation schemas handle `undefined` and enforce `.strict()`
    expect(IndexAuditValidationSchema.parse(undefined)).toEqual({});
    expect(QueryPlanValidationSchema.parse(undefined)).toEqual({});
    expect(QueryPlanValidationSchema.parse({ sql: "SELECT 1" })).toEqual({
      sql: "SELECT 1",
    });
    expect(IndexAuditValidationSchema.parse({ table: "orders" })).toEqual({
      table: "orders",
    });
    expect(() =>
      QueryPlanValidationSchema.parse({ sql: "SELECT 1", extraFlag: true }),
    ).toThrow();
    expect(() =>
      IndexAuditValidationSchema.parse({ table: "orders", badKey: 1 }),
    ).toThrow();
  });

  it("audits indexes, temp/attached schemas, composite queries, and errors via MCP", async () => {
    if (client === undefined || adapter === undefined) {
      throw new Error("Harness not initialized");
    }
    const baseRes = await client.callTool({
      name: "sqlite_index_audit",
      arguments: {},
    });
    expect(baseRes.isError).toBeUndefined();
    const basePayload = extractToolPayload(baseRes);
    expect(basePayload["success"]).toBe(true);
    expect(basePayload["totalIndexes"]).toBe(4);
    expect(isRecord(basePayload["summary"])).toBe(true);
    if (isRecord(basePayload["summary"])) {
      expect(basePayload["summary"]["redundant"]).toBe(1);
      expect(basePayload["summary"]["missingFk"]).toBe(1);
    }

    // Composite analysis + invalid query + covering skip + deduplication
    const compRes = await client.callTool({
      name: "sqlite_index_audit",
      arguments: {
        recommendComposite: true,
        queriesToAnalyze: [
          "SELECT * FROM orders WHERE notes = 'ok'",
          {
            sql: "SELECT status, order_date FROM orders WHERE status = :s",
            parameters: { s: "completed" },
          },
          "SELECT * FROM missing_tbl_xyz",
        ],
      },
    });
    const compPayload = extractToolPayload(compRes);
    expect(compPayload["success"]).toBe(true);
    if (isRecord(compPayload["summary"])) {
      expect(compPayload["summary"]["missingComposite"]).toBe(1);
      expect(compPayload["summary"]["invalidQuery"]).toBe(1);
    }

    // Virtual table, view, dotted table, system catalog, nonexistent targets
    for (const [args, expectedSuccess, expectedCode] of [
      [{ table: "dot.test" }, true, undefined],
      [{ table: "no_rowid_kv" }, true, undefined],
      [{ table: "docs_fts" }, false, "VALIDATION_ERROR"],
      [{ table: "orders_view" }, false, "VALIDATION_ERROR"],
      [{ table: "sqlite_master" }, false, "VALIDATION_ERROR"],
      [{ table: "nonexistent_tbl" }, false, "TABLE_NOT_FOUND"],
      [{ schema: "nonexistent_db" }, false, "DATABASE_NOT_FOUND"],
    ] as const) {
      const res = await client.callTool({
        name: "sqlite_index_audit",
        arguments: args,
      });
      const payload = extractToolPayload(res);
      expect(payload["success"]).toBe(expectedSuccess);
      if (expectedCode !== undefined) {
        expect(payload["code"]).toBe(expectedCode);
      }
    }

    // temp & ATTACHed schemas
    await runStatements(adapter, [
      "CREATE TEMP TABLE temp_parent (id INTEGER PRIMARY KEY)",
      "CREATE TEMP TABLE temp_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES temp_parent(id))",
      "CREATE INDEX idx_temp_c ON temp_child(id, parent_id)",
    ]);
    await adapter.rawQuery("ATTACH DATABASE ':memory:' AS aux");
    await runStatements(adapter, [
      "CREATE TABLE aux.aux_parent (id INTEGER PRIMARY KEY)",
      "CREATE TABLE aux.aux_child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES aux_parent(id))",
      "CREATE INDEX aux.idx_aux_a ON aux_child(parent_id)",
      "CREATE INDEX aux.idx_aux_ab ON aux_child(parent_id, id)",
    ]);

    const tempAudit = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: { schema: "temp" },
      }),
    );
    expect(tempAudit["success"]).toBe(true);
    expect(tempAudit["totalIndexes"]).toBe(1);
    if (isRecord(tempAudit["summary"])) {
      expect(tempAudit["summary"]["missingFk"]).toBe(1);
    }

    const auxAudit = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: { schema: "aux", table: "aux_child" },
      }),
    );
    expect(auxAudit["success"]).toBe(true);
    expect(auxAudit["totalIndexes"]).toBe(2);
    if (isRecord(auxAudit["summary"])) {
      expect(auxAudit["summary"]["redundant"]).toBe(1);
      expect(auxAudit["summary"]["missingFk"]).toBe(0);
    }

    // Over maxItems (51 queries) & unknown property -> structured VALIDATION_ERROR via applyErrorPatch
    const tooMany = await client.callTool({
      name: "sqlite_index_audit",
      arguments: {
        recommendComposite: true,
        queriesToAnalyze: Array.from({ length: 51 }, (_, i) => `SELECT ${i}`),
      },
    });
    expect(tooMany.isError).toBe(true);
    const tooManyPayload = extractToolPayload(tooMany);
    expect(tooManyPayload["success"]).toBe(false);
    expect(tooManyPayload["code"]).toBe("VALIDATION_ERROR");

    const unknownKey = await client.callTool({
      name: "sqlite_index_audit",
      arguments: { unknownParam: true },
    });
    expect(unknownKey.isError).toBe(true);
    const unknownPayload = extractToolPayload(unknownKey);
    expect(unknownPayload["success"]).toBe(false);
    expect(unknownPayload["code"]).toBe("VALIDATION_ERROR");
  });

  it("plans queries across indexes, aliases, DML, temp/attached DBs, and errors via MCP", async () => {
    if (client === undefined || adapter === undefined) {
      throw new Error("Harness not initialized");
    }
    const queryAlias = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: {
          query: "SELECT * FROM orders WHERE customer_id = :cid",
          parameters: { cid: 1 },
        },
      }),
    );
    expect(queryAlias["success"]).toBe(true);
    if (isRecord(queryAlias["analysis"])) {
      expect(queryAlias["analysis"]["fullScans"]).toEqual(["orders"]);
    }

    const coveringPlan = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: {
          sql: "SELECT status, order_date FROM orders WHERE status = ?",
          parameters: ["completed"],
        },
      }),
    );
    expect(coveringPlan["success"]).toBe(true);
    if (isRecord(coveringPlan["analysis"])) {
      expect(coveringPlan["analysis"]["coveringIndexes"]).toEqual([
        "idx_orders_status_date",
      ]);
      expect(coveringPlan["analysis"]["estimatedEfficiency"]).toBe("good");
    }

    const dmlPlan = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: {
          sql: "UPDATE orders SET status = 'shipped' WHERE id = ?",
          parameters: [1],
        },
      }),
    );
    expect(dmlPlan["success"]).toBe(true);
    const checkRow = await adapter.executeReadQuery(
      "SELECT status FROM orders WHERE id = 1",
    );
    expect(checkRow.rows?.[0]?.["status"]).toBe("completed");

    // Empty sql alongside legacy query falls back to query; temp table plans cleanly
    const emptySqlFallback = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: {
          sql: "",
          query: "SELECT * FROM orders WHERE id = ?",
          parameters: [1],
        },
      }),
    );
    expect(emptySqlFallback["success"]).toBe(true);
    if (isRecord(emptySqlFallback["analysis"])) {
      expect(emptySqlFallback["analysis"]["indexScans"]).toEqual(["orders"]);
    }

    await runStatements(adapter, [
      "CREATE TEMP TABLE temp_events (id INTEGER PRIMARY KEY, kind TEXT)",
      "CREATE INDEX idx_temp_events_kind ON temp_events(kind)",
    ]);
    const tempPlan = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: { sql: "SELECT kind FROM temp.temp_events WHERE kind = 'a'" },
      }),
    );
    expect(tempPlan["success"]).toBe(true);
    if (isRecord(tempPlan["analysis"])) {
      expect(tempPlan["analysis"]["coveringIndexes"]).toEqual([
        "idx_temp_events_kind",
      ]);
    }

    // Bare `SEARCH <table>` without `USING` (e.g. unindexed MIN/MAX) must not fabricate indexScans
    const bareSearchPlan = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: { sql: "SELECT MAX(notes) FROM orders WHERE customer_id = 1" },
      }),
    );
    expect(bareSearchPlan["success"]).toBe(true);
    if (isRecord(bareSearchPlan["analysis"])) {
      expect(bareSearchPlan["analysis"]["indexScans"]).toEqual([]);
      expect(bareSearchPlan["analysis"]["coveringIndexes"]).toEqual([]);
    }

    // Empty `{}` passes registration schema and fails in handler with structured VALIDATION_ERROR
    const emptyRes = await client.callTool({
      name: "sqlite_query_plan",
      arguments: {},
    });
    const emptyPayload = extractToolPayload(emptyRes);
    expect(emptyPayload["success"]).toBe(false);
    expect(emptyPayload["code"]).toBe("VALIDATION_ERROR");

    // Domain errors
    for (const [args, expectedCode] of [
      [{ sql: "CREATE TABLE t (a INT)" }, "VALIDATION_ERROR"],
      [{ sql: "SELECT 1; DROP TABLE orders" }, "DB_DANGEROUS_PATTERN"],
      [{ sql: "SELECT * FROM missing_tbl" }, "TABLE_NOT_FOUND"],
      [{ sql: "SELECT missing_col FROM orders" }, "COLUMN_NOT_FOUND"],
      [{ sql: "SELECT * FROM orders WHERE id = ?", parameters: [1, 2] }, "PARAMETER_MISMATCH"],
    ] as const) {
      const payload = extractToolPayload(
        await client.callTool({
          name: "sqlite_query_plan",
          arguments: args,
        }),
      );
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe(expectedCode);
    }

    // Strict registration error via applyErrorPatch
    const badKey = await client.callTool({
      name: "sqlite_query_plan",
      arguments: { sql: "SELECT 1", bogus: 1 },
    });
    expect(badKey.isError).toBe(true);
    expect(extractToolPayload(badKey)["code"]).toBe("VALIDATION_ERROR");
  });

  it("rejects Code Mode aliases, coercions, and dirty objects in Direct MCP while keeping Code Mode parity", async () => {
    if (client === undefined || adapter === undefined) {
      throw new Error("Harness not initialized");
    }

    // Direct MCP rejects undocumented aliases and Code Mode coercions on sqlite_index_audit
    for (const badAuditArgs of [
      { table_name: "orders" },
      { tableName: "orders" },
      { database: "main" },
      { db: "main" },
      { excludeSystem: false },
      { exclude_system_tables: false },
      { includeSystemTables: true },
      { min_severity: "warning" },
      { severity: "warning" },
      { recommend_composite: true },
      { queries: ["SELECT 1"] },
      { queries_to_analyze: ["SELECT 1"] },
      { sql: "SELECT * FROM orders" },
      { query: "SELECT * FROM orders" },
      { excludeSystemTables: "false" },
      { excludeSystemTables: 0 },
      { recommendComposite: "true" },
      { recommendComposite: 1 },
      { minSeverity: "WARNING" },
      { minSeverity: "'warning'" },
      { table: ["orders"] },
      { schema: ["main"] },
      { table: "   " },
      { schema: "   " },
      { queriesToAnalyze: "SELECT * FROM orders" },
      { queriesToAnalyze: [{ query: "SELECT * FROM orders" }] },
      { queriesToAnalyze: [{ sql: "SELECT * FROM orders WHERE id = ?", parameters: "[1]" }] },
    ]) {
      const payload = extractToolPayload(
        await client.callTool({
          name: "sqlite_index_audit",
          arguments: badAuditArgs,
        }),
      );
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");
      expect(String(payload["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    const blankTableErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: { table: "   " },
      }),
    );
    expect(blankTableErr["success"]).toBe(false);
    expect(blankTableErr["error"]).toBe(
      "table: Invalid input: cannot be empty string",
    );

    const blankSchemaErr = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: { schema: "" },
      }),
    );
    expect(blankSchemaErr["success"]).toBe(false);
    expect(blankSchemaErr["error"]).toBe(
      "schema: Invalid input: cannot be empty string",
    );

    // Direct MCP rejects severity/schema/SQL-in-table fallbacks and swapped (schema, table)
    for (const [args, expectedCode] of [
      [{ table: "warning" }, "TABLE_NOT_FOUND"],
      [{ table: "main" }, "TABLE_NOT_FOUND"],
      [{ table: "SELECT * FROM orders" }, "TABLE_NOT_FOUND"],
      [{ schema: "orders", table: "main" }, "DATABASE_NOT_FOUND"],
      [{ schema: "warning" }, "DATABASE_NOT_FOUND"],
    ] as const) {
      const payload = extractToolPayload(
        await client.callTool({
          name: "sqlite_index_audit",
          arguments: args,
        }),
      );
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe(expectedCode);
    }

    // Direct MCP rejects undocumented aliases, coercions, and blank-quote overrides on sqlite_query_plan
    for (const badPlanArgs of [
      { statement: "SELECT 1" },
      { q: "SELECT 1" },
      { sqlQuery: "SELECT 1" },
      { sql_query: "SELECT 1" },
      { sql: "SELECT * FROM orders WHERE id = ?", params: [1] },
      { sql: "SELECT * FROM orders WHERE id = ?", values: [1] },
      { sql: ["SELECT 1"] },
      { query: ["SELECT 1"] },
      { sql: "SELECT * FROM orders WHERE id = ?", parameters: "[1]" },
      { sql: "   ", query: "SELECT 1" },
      { sql: '""', query: "SELECT 1" },
    ]) {
      const payload = extractToolPayload(
        await client.callTool({
          name: "sqlite_query_plan",
          arguments: badPlanArgs,
        }),
      );
      expect(payload["success"]).toBe(false);
      expect(payload["code"]).toBe("VALIDATION_ERROR");
    }

    // Direct MCP rejects dirty objects, containers, Symbols, __proto__, BigInt, and non-finite numbers without symbol leaks
    const symObj: Record<PropertyKey, unknown> = {
      sql: "SELECT 1",
      [Symbol("dirty")]: true,
    };
    const protoObj: Record<string, unknown> = { sql: "SELECT 1" };
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const ctorObj: Record<string, unknown> = { sql: "SELECT 1" };
    Object.defineProperty(ctorObj, "constructor", {
      value: "dirty",
      enumerable: false,
    });
    const prototypeObj: Record<string, unknown> = { sql: "SELECT 1" };
    Object.defineProperty(prototypeObj, "prototype", {
      value: "dirty",
      enumerable: false,
    });
    const dirtyArr: unknown[] = [1];
    Object.defineProperty(dirtyArr, "extra", { value: true, enumerable: true });
    const dirtyCtorArr: unknown[] = ["SELECT 1"];
    Object.defineProperty(dirtyCtorArr, "constructor", {
      value: "dirty",
      enumerable: false,
    });
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const selfCyclicPlan: Record<string, unknown> = { sql: "SELECT 1" };
    selfCyclicPlan["parameters"] = selfCyclicPlan;
    const selfCyclicAudit: Record<string, unknown> = { table: "orders" };
    selfCyclicAudit["extra"] = selfCyclicAudit;

    for (const dirtyPlanInput of [
      null,
      "SELECT 1",
      ["SELECT 1"],
      new Set(["SELECT 1"]),
      new Map([["sql", "SELECT 1"]]),
      new Date(),
      new RegExp("a"),
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2, 3]),
      new WeakSet(),
      { sql: "SELECT 1", parameters: new Set([1]) },
      { sql: "SELECT 1", parameters: new Map([["id", 1]]) },
      { sql: "SELECT 1", parameters: [new Date()] },
      { sql: "SELECT 1", parameters: [1n] },
      { sql: "SELECT 1", parameters: [Number.NaN] },
      { sql: "SELECT 1", parameters: [Number.POSITIVE_INFINITY] },
      { sql: "SELECT 1", parameters: dirtyArr },
      { sql: "SELECT 1", parameters: dirtyCtorArr },
      { sql: "SELECT 1", parameters: cyclicArr },
      selfCyclicPlan,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
    ]) {
      const err = (await directTools.get("sqlite_query_plan")?.(
        dirtyPlanInput,
      )) as Record<string, unknown>;
      expect(err["success"]).toBe(false);
      expect(err["code"]).toBe("VALIDATION_ERROR");
      expect(String(err["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    for (const dirtyAuditInput of [
      null,
      "orders",
      ["orders"],
      new Set(["orders"]),
      new Map([["table", "orders"]]),
      new Date(),
      new RegExp("a"),
      new Error("boom"),
      new URL("https://example.com"),
      new Uint8Array([1, 2, 3]),
      new WeakSet(),
      { queriesToAnalyze: { sql: "SELECT 1" } },
      { queriesToAnalyze: new Set(["SELECT 1"]) },
      { queriesToAnalyze: dirtyCtorArr },
      { queriesToAnalyze: [{ sql: "SELECT 1", parameters: new Set([1]) }] },
      { queriesToAnalyze: [{ sql: "SELECT 1", parameters: dirtyCtorArr }] },
      { queriesToAnalyze: [{ sql: "SELECT 1", parameters: [1n] }] },
      { queriesToAnalyze: [{ sql: "SELECT 1", parameters: [new Date()] }] },
      { table: "orders", extra: 1n },
      selfCyclicAudit,
      symObj,
      protoObj,
      ctorObj,
      prototypeObj,
    ]) {
      const err = (await directTools.get("sqlite_index_audit")?.(
        dirtyAuditInput,
      )) as Record<string, unknown>;
      expect(err["success"]).toBe(false);
      expect(err["code"]).toBe("VALIDATION_ERROR");
      expect(String(err["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Dirty containers rejected in Code Mode too without symbol leaks
    const dirtyMap = new Map<string, unknown>([["sql", "SELECT 1"]]);
    Object.defineProperty(dirtyMap, "extra", { value: 1, enumerable: true });
    const dirtyCtorMap = new Map<string, unknown>([["sql", "SELECT 1"]]);
    Object.defineProperty(dirtyCtorMap, "constructor", {
      value: "dirty",
      enumerable: false,
    });
    for (const badCmInput of [
      null,
      new Date(),
      new URL("https://example.com"),
      dirtyMap,
      dirtyCtorMap,
      { sql: "SELECT 1", parameters: new Date() },
      { queriesToAnalyze: [dirtyMap] },
      { queriesToAnalyze: dirtyCtorArr },
      { table: dirtyCtorArr },
    ]) {
      const cmAuditErr = (await codeModeTools.get("sqlite_index_audit")?.(
        badCmInput,
      )) as Record<string, unknown>;
      expect(cmAuditErr["success"]).toBe(false);
      expect(cmAuditErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmAuditErr["error"] ?? "")).not.toMatch(/received symbol/i);

      const cmPlanErr = (await codeModeTools.get("sqlite_query_plan")?.(
        badCmInput,
      )) as Record<string, unknown>;
      expect(cmPlanErr["success"]).toBe(false);
      expect(cmPlanErr["code"]).toBe("VALIDATION_ERROR");
      expect(String(cmPlanErr["error"] ?? "")).not.toMatch(/received symbol/i);
    }

    // Code Mode handler + createSqliteApi parity
    const cmAuditMap = (await codeModeTools.get("sqlite_index_audit")?.(
      new Map<string, unknown>([
        ["table_name", "orders"],
        ["severity", "'WARNING'"],
        ["recommend_composite", "true"],
        ["queries", new Set(["SELECT * FROM orders WHERE notes = 'ok'"])],
      ]),
    )) as Record<string, unknown>;
    expect(cmAuditMap["success"]).toBe(true);
    expect(
      (cmAuditMap["summary"] as Record<string, unknown>)["missingComposite"],
    ).toBe(1);

    const cmPlanMap = (await codeModeTools.get("sqlite_query_plan")?.(
      new Map<string, unknown>([
        ["sql", '""'],
        ["statement", "SELECT status, order_date FROM orders WHERE status = :s"],
        ["params", new Map([["s", "completed"]])],
      ]),
    )) as Record<string, unknown>;
    expect(cmPlanMap["success"]).toBe(true);
    expect(
      (cmPlanMap["analysis"] as Record<string, unknown>)["coveringIndexes"],
    ).toEqual(["idx_orders_status_date"]);

    const api = createSqliteApi(adapter.getToolDefinitions(), {
      timestamp: new Date(),
      requestId: "introspection-part5-cm",
      scopes: ["read", "write", "admin"],
    });
    const apiAudit = (await api.introspection.indexAudit(
      "orders",
      "warning",
    )) as Record<string, unknown>;
    expect(apiAudit["success"]).toBe(true);

    const apiPlan = (await api.introspection.queryPlan(
      "SELECT * FROM orders WHERE id = ?",
      1,
    )) as Record<string, unknown>;
    expect(apiPlan["success"]).toBe(true);
    expect(
      (apiPlan["analysis"] as Record<string, unknown>)["indexScans"],
    ).toEqual(["orders"]);

    await runStatements(adapter, [
      "CREATE VIRTUAL TABLE audit_docs_fts USING fts5(title, body)",
    ]);

    const shadowTargetAudit = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: { table: "audit_docs_fts_data" },
      }),
    );
    expect(shadowTargetAudit["success"]).toBe(false);
    expect(shadowTargetAudit["code"]).toBe("VALIDATION_ERROR");

    const upperShadowQueryAudit = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: {
          recommendComposite: true,
          queriesToAnalyze: [
            "SELECT * FROM AUDIT_DOCS_FTS_DATA d WHERE d.block = X'00'",
          ],
        },
      }),
    );
    expect(upperShadowQueryAudit["success"]).toBe(true);
    const findings = upperShadowQueryAudit["findings"];
    expect(Array.isArray(findings)).toBe(true);
    if (Array.isArray(findings)) {
      expect(
        findings.some(
          (f) => isRecord(f) && String(f["table"] ?? "").toUpperCase() === "AUDIT_DOCS_FTS_DATA",
        ),
      ).toBe(false);
    }
  });
});

describe("Introspection Diagnostics MCP Contract (WASM SqliteAdapter)", () => {
  let wasmAdapter: SqliteAdapter | undefined;
  let mcpServer: McpServer | undefined;
  let client: Client | undefined;

  beforeEach(async () => {
    wasmAdapter = new SqliteAdapter();
    await wasmAdapter.connect({ type: "sqlite", database: ":memory:" });
    await seedDiagnosticsDatabase(wasmAdapter);

    mcpServer = new McpServer({
      name: "test-introspection-wasm",
      version: "1.0.0",
    });
    applyErrorPatch(mcpServer);
    wasmAdapter.registerTools(mcpServer, introspectionGroupFilter());

    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    client = new Client({ name: "test-wasm-client", version: "1.0.0" });
    await mcpServer.connect(serverTransport);
    await client.connect(clientTransport);
  });

  afterEach(async () => {
    await client?.close();
    await mcpServer?.close();
    await wasmAdapter?.disconnect();
    clearToolScopes();
  });

  it("matches Native behavior for index_audit and query_plan over MCP", async () => {
    if (client === undefined) throw new Error("WASM client not initialized");
    const auditPayload = extractToolPayload(
      await client.callTool({
        name: "sqlite_index_audit",
        arguments: {
          recommendComposite: true,
          queriesToAnalyze: [
            "SELECT * FROM orders WHERE notes = 'ok'",
            "SELECT * FROM nonexistent_wasm_tbl",
          ],
        },
      }),
    );
    expect(auditPayload["success"]).toBe(true);
    expect(auditPayload["totalIndexes"]).toBe(4);
    if (isRecord(auditPayload["summary"])) {
      expect(auditPayload["summary"]["redundant"]).toBe(1);
      expect(auditPayload["summary"]["missingFk"]).toBe(1);
      expect(auditPayload["summary"]["missingComposite"]).toBe(1);
      expect(auditPayload["summary"]["invalidQuery"]).toBe(1);
    }

    const planPayload = extractToolPayload(
      await client.callTool({
        name: "sqlite_query_plan",
        arguments: {
          query: "SELECT status, order_date FROM orders WHERE status = :s",
          parameters: { s: "completed" },
        },
      }),
    );
    expect(planPayload["success"]).toBe(true);
    if (isRecord(planPayload["analysis"])) {
      expect(planPayload["analysis"]["coveringIndexes"]).toEqual([
        "idx_orders_status_date",
      ]);
      expect(planPayload["analysis"]["estimatedEfficiency"]).toBe("good");
    }
  });
});
