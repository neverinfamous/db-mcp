/**
 * Performance Part 3 MCP Contract & Schema Strictness Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport`) and regression
 * tests for `sqlite_detect_bloat_risk` and `sqlite_detect_schema_risks`:
 * - Top-level ZodObject JSON Schema exposure (`additionalProperties: false`, all properties listed)
 * - Pre-parse alias idempotency (`maxTables`, `maxResults`, `maxRows`, `includeZero`, `includeSystemTables`, `includeSystem`, `excludeSystem`, `null` fallbacks)
 * - Strict rejection of unknown extra properties, out-of-range/non-int limits, invalid booleans, and non-plain objects (`Date`, `RegExp`, `Uint8Array`)
 * - Ground-truth verification for `WITHOUT ROWID` + `UNIQUE` + explicit index `dbstat` sizes, `STRICT` vs untyped columns, high-risk (`>=60`) scoring, and FTS5/R-Tree/view exclusion
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import {
  DetectBloatSchema,
  DetectBloatDirectPostPreprocessSchema,
  DetectBloatValidationSchema,
  DetectBloatCodeModePostPreprocessSchema,
  DetectBloatCodeModeValidationSchema,
  DetectSchemaRisksSchema,
  DetectSchemaRisksDirectPostPreprocessSchema,
  DetectSchemaRisksValidationSchema,
  DetectSchemaRisksCodeModePostPreprocessSchema,
  DetectSchemaRisksCodeModeValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/performance.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import type { SqliteAdapter as SqliteAdapterType } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { collectVirtualAndShadowTables } from "../../../../src/adapters/sqlite/tools/introspection/diagnostics/helpers.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

type BackendKind = "native" | "wasm";

async function createBackendAdapter(
  backend: BackendKind,
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      if (adapter.isConnected()) {
        await adapter.disconnect();
      }
    },
  };
}

function assertNoDefaultOrNullSchema(node: unknown, path = "root"): void {
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) {
      assertNoDefaultOrNullSchema(node[i], `${path}[${String(i)}]`);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  expect(
    "default" in node,
    `Unexpected "default" property at ${path}`,
  ).toBe(false);
  expect(
    node["type"] === "null",
    `Unexpected "null" type at ${path}`,
  ).toBe(false);
  if (Array.isArray(node["type"])) {
    expect(
      node["type"].includes("null"),
      `Unexpected nullable type array at ${path}`,
    ).toBe(false);
  }
  for (const [key, value] of Object.entries(node)) {
    assertNoDefaultOrNullSchema(value, `${path}.${key}`);
  }
}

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

describe("Performance Tools Part 3 (Detect Bloat Risk & Detect Schema Risks MCP Contract)", () => {
  let adapter: TestAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let codeModeTools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    const wideCols = Array.from(
      { length: 22 },
      (_, idx) => `col_${String(idx + 1)} TEXT`,
    ).join(", ");

    await adapter.executeWriteQuery(
      "CREATE TABLE parent_entities (id INTEGER PRIMARY KEY, code TEXT UNIQUE)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO parent_entities VALUES (1, 'P1'), (2, 'P2')",
    );

    await adapter.executeWriteQuery(
      `CREATE TABLE wide_fk_orders (
        id INTEGER PRIMARY KEY,
        fk_notnull_setnull INTEGER NOT NULL REFERENCES parent_entities(id) ON DELETE SET NULL,
        fk_nullable_setnull INTEGER REFERENCES parent_entities(id) ON DELETE SET NULL,
        fk_cascade INTEGER REFERENCES parent_entities(id) ON DELETE CASCADE,
        fk_indexed INTEGER REFERENCES parent_entities(id),
        ${wideCols}
      )`,
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wide_fk_indexed ON wide_fk_orders(fk_indexed)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wide_fk_dup ON wide_fk_orders(fk_indexed, id)",
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wide_fk_partial ON wide_fk_orders(fk_cascade) WHERE fk_cascade IS NOT NULL",
    );

    await adapter.executeWriteQuery(
      `CREATE TABLE high_risk_events (
        ref_a INTEGER REFERENCES parent_entities(id),
        ref_b INTEGER REFERENCES parent_entities(id),
        ref_c INTEGER REFERENCES parent_entities(id),
        payload TEXT
      )`,
    );
    await adapter.executeWriteQuery(
      `WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 1100)
       INSERT INTO high_risk_events (ref_a, ref_b, ref_c, payload)
       SELECT 1, 1, 1, 'event_' || x FROM seq`,
    );

    await adapter.executeWriteQuery(
      `CREATE TABLE wor_catalog (
        tenant_id TEXT NOT NULL,
        item_key TEXT NOT NULL,
        sku TEXT UNIQUE,
        note TEXT,
        PRIMARY KEY (tenant_id, item_key)
      ) WITHOUT ROWID`,
    );
    await adapter.executeWriteQuery(
      "CREATE INDEX idx_wor_catalog_note ON wor_catalog(note)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO wor_catalog VALUES ('t1', 'k1', 'SKU-1', 'alpha'), ('t1', 'k2', 'SKU-2', 'beta')",
    );

    await adapter.executeWriteQuery(
      "CREATE TABLE strict_metrics (id INTEGER PRIMARY KEY, label TEXT NOT NULL, flex_val ANY) STRICT",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO strict_metrics VALUES (1, 'ok', 42)",
    );

    await adapter.executeWriteQuery(
      "CREATE TABLE untyped_staging (id INTEGER PRIMARY KEY, raw_a, raw_b)",
    );

    await adapter.executeWriteQuery(
      "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_search_fts USING fts5(title, body)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO docs_search_fts VALUES ('hello', 'world')",
    );
    await adapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE geo_bounds_rtree USING rtree(id, minX, maxX, minY, maxY)",
    );
    await adapter.executeWriteQuery(
      "INSERT INTO geo_bounds_rtree VALUES (1, 0.0, 10.0, 0.0, 10.0)",
    );
    await adapter.executeWriteQuery(
      "CREATE VIEW v_strict_metrics AS SELECT id, label FROM strict_metrics",
    );

    directTools = new Map();
    codeModeTools = new Map();
    const context = { scopes: ["read", "write", "admin"] };
    const codeModeContext = { ...context, isCodeMode: true };
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, context as never));
      codeModeTools.set(def.name, (p) => def.handler(p, codeModeContext as never));
    }

    mcpServer = new McpServer({ name: "test-perf-part3", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "performance,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["performance"]),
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

  it("should expose full MCP JSON Schema properties and additionalProperties: false on both tools", async () => {
    expect(DetectBloatSchema._zod.def.type).toBe("object");
    expect(DetectSchemaRisksSchema._zod.def.type).toBe("object");

    const expectedProps = [
      "excludeSystem",
      "excludeSystemTables",
      "includeSystem",
      "includeSystemTables",
      "includeZero",
      "includeZeroRisk",
      "limit",
      "maxResults",
      "maxRows",
      "maxTables",
    ];

    for (const schema of [DetectBloatSchema, DetectSchemaRisksSchema]) {
      const jsonSchema = z.toJSONSchema(schema, { io: "input" });
      expect(jsonSchema.type).toBe("object");
      expect(jsonSchema.additionalProperties).toBe(false);
      expect(jsonSchema.required).toBeUndefined();
      expect(
        jsonSchema.properties !== undefined
          ? Object.keys(jsonSchema.properties).sort()
          : [],
      ).toEqual(expectedProps);
    }

    // Verify pre-parse idempotency so McpServer pre-parsing never clobbers aliases
    const preParsedBloat = DetectBloatSchema.parse({
      maxTables: 3,
      includeZero: true,
      includeSystemTables: true,
    });
    const finalBloat = DetectBloatValidationSchema.parse(preParsedBloat);
    expect(finalBloat.limit).toBe(3);
    expect(finalBloat.includeZeroRisk).toBe(true);
    expect(finalBloat.includeSystemTables).toBe(true);

    const preParsedRisks = DetectSchemaRisksSchema.parse({
      maxRows: 2,
      includeZero: true,
      excludeSystem: false,
    });
    const finalRisks = DetectSchemaRisksValidationSchema.parse(preParsedRisks);
    expect(finalRisks.limit).toBe(2);
    expect(finalRisks.includeZeroRisk).toBe(true);
    expect(finalRisks.excludeSystem).toBe(false);

    const listed = await client.listTools();
    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.required).toBeUndefined();
      expect(
        tool?.inputSchema.properties !== undefined
          ? Object.keys(tool.inputSchema.properties).sort()
          : [],
      ).toEqual(expectedProps);
    }
  });

  it("should preserve parameter aliases and null fallbacks over live MCP tools/call without clobbering", async () => {
    const bloatAliasRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_bloat_risk",
        arguments: {
          limit: null,
          maxTables: 2,
          includeZeroRisk: null,
          includeZero: true,
          excludeSystemTables: null,
          includeSystemTables: true,
        },
      }),
    );
    expect(bloatAliasRes["success"]).toBe(true);
    expect(bloatAliasRes["totalAnalyzed"]).toBe(7);
    const bloatTables = Array.isArray(bloatAliasRes["tables"])
      ? bloatAliasRes["tables"]
      : [];
    expect(bloatTables.length).toBe(2);

    const risksAliasRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_schema_risks",
        arguments: {
          limit: null,
          maxResults: 4,
          includeZeroRisk: null,
          includeZero: true,
          excludeSystemTables: null,
          includeSystem: true,
        },
      }),
    );
    expect(risksAliasRes["success"]).toBe(true);
    expect(risksAliasRes["totalAnalyzed"]).toBe(7);
    const riskTables = Array.isArray(risksAliasRes["tables"])
      ? risksAliasRes["tables"]
      : [];
    expect(riskTables.length).toBe(4);
    // Include zero-risk tables when includeZero: true is passed over MCP
    expect(
      riskTables.some((t) => isRecord(t) && t["riskScore"] === 0),
    ).toBe(true);
  });

  it("should verify WITHOUT ROWID dbstat accounting, STRICT/untyped tables, high-risk scoring, and virtual/shadow/view exclusion over MCP", async () => {
    const bloatRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_bloat_risk",
        arguments: { includeZeroRisk: true, limit: 50 },
      }),
    );
    expect(bloatRes["success"]).toBe(true);
    expect(bloatRes["totalAnalyzed"]).toBe(6);

    const bloatTables = Array.isArray(bloatRes["tables"])
      ? bloatRes["tables"].filter(isRecord)
      : [];
    const bloatNames = bloatTables.map((t) => t["name"]);
    expect(bloatNames).toContain("wor_catalog");
    expect(bloatNames).toContain("strict_metrics");
    expect(bloatNames).toContain("untyped_staging");
    expect(bloatNames).not.toContain("spatial_ref_sys");
    expect(bloatNames).not.toContain("docs_search_fts");
    expect(bloatNames).not.toContain("docs_search_fts_data");
    expect(bloatNames).not.toContain("geo_bounds_rtree");
    expect(bloatNames).not.toContain("geo_bounds_rtree_node");
    expect(bloatNames).not.toContain("v_strict_metrics");

    const worBloat = bloatTables.find((t) => t["name"] === "wor_catalog");
    // 1 PK B-tree page + 1 UNIQUE autoindex page + 1 explicit index page = 3 pages (12288 bytes)
    expect(worBloat?.["pageCount"]).toBe(3);
    expect(worBloat?.["sizeBytes"]).toBe(12288);
    expect(worBloat?.["rowCount"]).toBe(2);

    const risksRes = extractToolPayload(
      await client.callTool({
        name: "sqlite_detect_schema_risks",
        arguments: { includeZeroRisk: true, limit: 50 },
      }),
    );
    expect(risksRes["success"]).toBe(true);
    expect(risksRes["totalAnalyzed"]).toBe(6);
    expect(risksRes["highRiskCount"]).toBe(1);

    const riskTables = Array.isArray(risksRes["tables"])
      ? risksRes["tables"].filter(isRecord)
      : [];
    const highRisk = riskTables.find((t) => t["name"] === "high_risk_events");
    expect(highRisk?.["riskScore"]).toBe(70);
    expect(highRisk?.["riskLevel"]).toBe("high");
    expect(highRisk?.["hasPrimaryKey"]).toBe(false);
    expect(highRisk?.["foreignKeyCount"]).toBe(3);

    const wideFk = riskTables.find((t) => t["name"] === "wide_fk_orders");
    expect(wideFk?.["columnCount"]).toBe(27);
    expect(wideFk?.["indexCount"]).toBe(3);
    expect(wideFk?.["foreignKeyCount"]).toBe(4);
    expect(wideFk?.["riskScore"]).toBe(38);
    const unindexedFks = Array.isArray(wideFk?.["unindexedForeignKeys"])
      ? wideFk["unindexedForeignKeys"]
      : [];
    expect(unindexedFks).toContain("fk_notnull_setnull");
    expect(unindexedFks).toContain("fk_nullable_setnull");
    expect(unindexedFks).toContain("fk_cascade");
    expect(unindexedFks).not.toContain("fk_indexed");

    const strictTbl = riskTables.find((t) => t["name"] === "strict_metrics");
    expect(strictTbl?.["columnCount"]).toBe(3);
    expect(strictTbl?.["hasPrimaryKey"]).toBe(true);
    expect(strictTbl?.["riskScore"]).toBe(0);

    const untypedTbl = riskTables.find((t) => t["name"] === "untyped_staging");
    expect(untypedTbl?.["columnCount"]).toBe(3);
    expect(untypedTbl?.["rowCount"]).toBe(0);
    expect(untypedTbl?.["riskScore"]).toBe(0);
  });

  it("should return structured VALIDATION_ERROR on unknown keys, invalid bounds/types, and non-plain objects", async () => {
    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      for (const badArgs of [
        { unknownExtraParam: 123 },
        { table: "nonexistent_table" },
        { database: "nonexistent_db" },
        { limit: 0 },
        { limit: 501 },
        { limit: 2.5 },
        { limit: "invalid" },
        { includeZeroRisk: "not_a_bool" },
      ]) {
        const mcpRes = await client.callTool({
          name: toolName,
          arguments: badArgs,
        });
        expect(mcpRes.isError).toBe(true);
        const payload = extractToolPayload(mcpRes);
        expect(payload["success"]).toBe(false);
        expect(payload["code"]).toBe("VALIDATION_ERROR");

        const directRes = await directTools.get(toolName)?.(badArgs);
        expect(isRecord(directRes) && directRes["success"]).toBe(false);
        expect(isRecord(directRes) && directRes["code"]).toBe(
          "VALIDATION_ERROR",
        );
      }

      for (const nonPlain of [new Date(), /abc/, new Uint8Array([1, 2])]) {
        const directNonPlain = await directTools.get(toolName)?.(nonPlain);
        expect(isRecord(directNonPlain) && directNonPlain["success"]).toBe(
          false,
        );
        expect(isRecord(directNonPlain) && directNonPlain["code"]).toBe(
          "VALIDATION_ERROR",
        );
        expect(
          String(
            isRecord(directNonPlain) ? (directNonPlain["error"] ?? "") : "",
          ),
        ).not.toMatch(/received symbol/i);
      }

      const undefRes = await directTools.get(toolName)?.(undefined);
      expect(isRecord(undefRes) && undefRes["success"]).toBe(true);
    }
  });

  it("exposes zero defaults and zero null types on JSON Schemas and gates empty-string alias fallbacks behind Code Mode", async () => {
    expect(DetectBloatDirectPostPreprocessSchema._zod.def.type).toBe("object");
    expect(DetectBloatCodeModePostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(DetectSchemaRisksDirectPostPreprocessSchema._zod.def.type).toBe(
      "object",
    );
    expect(DetectSchemaRisksCodeModePostPreprocessSchema._zod.def.type).toBe(
      "object",
    );

    for (const schema of [DetectBloatSchema, DetectSchemaRisksSchema]) {
      const jsonSchema = z.toJSONSchema(schema);
      assertNoDefaultOrNullSchema(jsonSchema);

      // Registration schema must NOT coerce strings, arrays, Sets, or BigInt
      for (const nonLiteral of [
        { limit: "5" },
        { limit: '""' },
        { limit: [5] },
        { limit: new Set([5]) },
        { limit: 5n },
        { includeZeroRisk: "true" },
        { includeZeroRisk: "yes" },
        { includeZeroRisk: 1 },
        { includeZeroRisk: [true] },
        { excludeSystemTables: new Set([false]) },
      ]) {
        expect(() => schema.parse(nonLiteral)).toThrow();
      }
    }

    const listed = await client.listTools();
    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      const listedTool = listed.tools.find((t) => t.name === toolName);
      expect(listedTool).toBeDefined();
      assertNoDefaultOrNullSchema(listedTool?.inputSchema);
    }

    for (const directSchema of [
      DetectBloatValidationSchema,
      DetectSchemaRisksValidationSchema,
    ]) {
      expect(() =>
        directSchema.parse({
          maxTables: '""',
          maxResults: 2,
        }),
      ).toThrow();
    }

    for (const codeModeSchema of [
      DetectBloatCodeModeValidationSchema,
      DetectSchemaRisksCodeModeValidationSchema,
    ]) {
      const parsed = codeModeSchema.parse({
        maxTables: '""',
        maxResults: 2,
      });
      expect(parsed.limit).toBe(2);
    }

    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      const mcpEmptyStr = await client.callTool({
        name: toolName,
        arguments: {
          maxTables: '""' as unknown as number,
          maxResults: 2,
          includeZeroRisk: true,
        },
      });
      expect(mcpEmptyStr.isError).toBe(true);
      expect(extractToolPayload(mcpEmptyStr)["code"]).toBe("VALIDATION_ERROR");

      const directEmptyStr = await directTools.get(toolName)?.({
        maxTables: '""',
        maxResults: 2,
        includeZeroRisk: true,
      });
      expect(isRecord(directEmptyStr) && directEmptyStr["success"]).toBe(false);
      expect(isRecord(directEmptyStr) && directEmptyStr["code"]).toBe(
        "VALIDATION_ERROR",
      );

      const cmRes = await codeModeTools.get(toolName)?.({
        maxTables: '""',
        maxResults: 2,
        includeZeroRisk: true,
      });
      expect(isRecord(cmRes) && cmRes["success"]).toBe(true);
      if (isRecord(cmRes)) {
        const tables = Array.isArray(cmRes["tables"]) ? cmRes["tables"] : [];
        expect(tables.length).toBeLessThanOrEqual(2);
      }
    }
  });

  it("gates coercions, containers, snake_case aliases, and dirty/cyclic inputs properly", async () => {
    const symObj: Record<PropertyKey, unknown> = {
      limit: 2,
      [Symbol("dirty")]: true,
    };
    const protoObj: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(protoObj, "__proto__", {
      value: { polluted: true },
      enumerable: true,
    });
    const ctorObj: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(ctorObj, "constructor", {
      value: "bad",
      enumerable: true,
    });
    const dirtyArr: unknown[] = [2];
    Object.defineProperty(dirtyArr, "extra", { value: true, enumerable: true });
    const dirtySet = new Set([2]);
    Object.defineProperty(dirtySet, "extra", { value: true, enumerable: true });
    const dirtyMap = new Map<string, unknown>([["limit", 2]]);
    Object.defineProperty(dirtyMap, "extra", { value: true, enumerable: true });
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const cyclicObj: Record<string, unknown> = {};
    cyclicObj["self"] = cyclicObj;
    const cyclicSet = new Set<unknown>();
    cyclicSet.add(cyclicSet);
    const cyclicMap = new Map<string, unknown>();
    cyclicMap.set("a", cyclicMap);
    const fakeMapTag: Record<PropertyKey, unknown> = {
      [Symbol.toStringTag]: "Map",
    };
    const spoofedMap = Object.create({
      [Symbol.toStringTag]: "Map",
      *[Symbol.iterator]() {
        yield ["limit", 2];
      },
    }) as unknown;
    const spoofedSet = Object.create({
      [Symbol.toStringTag]: "Set",
      *[Symbol.iterator]() {
        yield 2;
      },
    }) as unknown;
    const sparseArr = new Array<unknown>(2);
    const rootSelfLimit: Record<string, unknown> = {};
    rootSelfLimit["limit"] = rootSelfLimit;
    const nonEnumCtor: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(nonEnumCtor, "constructor", { value: "bad" });
    const nonEnumProto: Record<string, unknown> = { limit: 2 };
    Object.defineProperty(nonEnumProto, "prototype", { value: "bad" });

    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      // Wire MCP rejects string coercions, containers, and undocumented snake_case aliases
      for (const badMcpArgs of [
        { limit: "2" },
        { limit: '""', maxTables: 2 },
        { includeZeroRisk: "true" },
        { includeZeroRisk: "yes" },
        { includeZeroRisk: 1 },
        { excludeSystemTables: [false] },
        { max_results: 2 },
        { include_zero_risk: true },
        { limit: 1, maxTables: "bad" },
      ]) {
        const res = await client.callTool({
          name: toolName,
          arguments: badMcpArgs,
        });
        expect(res.isError, `${toolName} wire: ${JSON.stringify(badMcpArgs)}`).toBe(
          true,
        );
        const payload = extractToolPayload(res);
        expect(payload["success"]).toBe(false);
        expect(payload["code"]).toBe("VALIDATION_ERROR");
      }

      // Direct canonical precedence & boundary values over wire
      const canonicalWins = extractToolPayload(
        await client.callTool({
          name: toolName,
          arguments: {
            limit: 1,
            maxTables: 10,
            includeZeroRisk: false,
            includeZero: true,
          },
        }),
      );
      expect(canonicalWins["success"]).toBe(true);
      const cwTables = Array.isArray(canonicalWins["tables"])
        ? canonicalWins["tables"].filter(isRecord)
        : [];
      expect(cwTables.length).toBeLessThanOrEqual(1);
      expect(cwTables.every((t) => Number(t["riskScore"]) > 0)).toBe(true);

      for (const boundLimit of [1, 500]) {
        const boundRes = await client.callTool({
          name: toolName,
          arguments: { limit: boundLimit, includeZeroRisk: true },
        });
        expect(boundRes.isError).toBeUndefined();
        expect(extractToolPayload(boundRes)["success"]).toBe(true);
      }

      // Direct handler rejects non-plain objects, containers, Symbols, __proto__, BigInt, NaN, sparse arrays, and cycles without leaking "received symbol"
      for (const badDirectInput of [
        null,
        "true",
        "5",
        '{"limit": 2}',
        [2],
        [2, true],
        new Set([2]),
        new Map([["limit", 2]]),
        new Error("boom"),
        new URL("https://example.com"),
        Object.create({ limit: 5 }),
        { limit: 2n },
        { limit: Number.NaN },
        { limit: Number.POSITIVE_INFINITY },
        { limit: Symbol("x") },
        { limit: () => 2 },
        { limit: new Date() },
        { limit: cyclicObj },
        { limit: sparseArr },
        { limit: { [Symbol("x")]: 1 } },
        { limit: [], maxTables: 2 },
        { limit: new Set(), maxTables: 2 },
        { unknownKey: dirtyArr },
        { unknownKey: cyclicArr },
        rootSelfLimit,
        symObj,
        protoObj,
        ctorObj,
        nonEnumCtor,
        nonEnumProto,
        dirtyArr,
        dirtySet,
        dirtyMap,
        sparseArr,
        cyclicArr,
        cyclicObj,
      ]) {
        const res = await directTools.get(toolName)?.(badDirectInput);
        expect(isRecord(res) && res["success"], `${toolName} direct bad`).toBe(
          false,
        );
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
        expect(isRecord(res) && res["category"]).toBe("validation");
        expect(
          String(isRecord(res) ? (res["error"] ?? "") : ""),
        ).not.toMatch(/received symbol/i);
      }

      // Code Mode rejects cycles, dirty/spoofed containers, sparse arrays, prototype pollution, Symbols, non-finite numbers, and non-plain objects without leaking "received symbol"
      for (const badCodeModeInput of [
        new Date(),
        /abc/,
        new Uint8Array([1, 2]),
        new Error("boom"),
        new URL("https://example.com"),
        Object.create({ limit: 5 }),
        { limit: Number.NaN },
        { limit: Number.POSITIVE_INFINITY },
        { to_string: 1 },
        symObj,
        protoObj,
        ctorObj,
        nonEnumCtor,
        nonEnumProto,
        dirtyArr,
        dirtySet,
        dirtyMap,
        sparseArr,
        cyclicArr,
        cyclicObj,
        cyclicSet,
        cyclicMap,
        fakeMapTag,
        spoofedMap,
        spoofedSet,
        new Map<string, unknown>([["__proto__", 2]]),
        new Map<unknown, unknown>([[Symbol("k"), 2]]),
        new Map<unknown, unknown>([[{ nested: 1 }, 2]]),
        '{"__proto__":{"polluted":true}}',
        { limit: '{"__proto__":{"x":1}}' },
      ]) {
        const res = await codeModeTools.get(toolName)?.(badCodeModeInput);
        expect(isRecord(res) && res["success"], `${toolName} cm dirty`).toBe(
          false,
        );
        expect(isRecord(res) && res["code"]).toBe("VALIDATION_ERROR");
        expect(isRecord(res) && res["category"]).toBe("validation");
        expect(
          String(isRecord(res) ? (res["error"] ?? "") : ""),
        ).not.toMatch(/received symbol/i);
      }

      // Code Mode accepts valid positional/container/snake_case/blank-override inputs
      for (const validCmInput of [
        undefined,
        null,
        "true",
        [2, "yes", "off"],
        new Set([2, "on", "off"]),
        new Map<string, unknown>([
          ["maxTables", 2],
          ["includeZeroRisk", "yes"],
          ["excludeSystemTables", "no"],
        ]),
        '{"max_results": 2, "include_zero_risk": "on", "exclude_system_tables": "off"}',
        { limit: '{"maxResults": 2}' },
        { limit: [], maxTables: 2 },
        { limit: new Set(), maxTables: 2 },
        { limit: 2n, includeZeroRisk: 1n },
      ]) {
        const res = await codeModeTools.get(toolName)?.(validCmInput);
        expect(isRecord(res) && res["success"], `${toolName} cm valid`).toBe(
          true,
        );
      }
    }
  });

  it("should return DB_NOT_CONNECTED when adapter is disconnected", async () => {
    await adapter.disconnect();
    for (const toolName of [
      "sqlite_detect_bloat_risk",
      "sqlite_detect_schema_risks",
    ]) {
      const res = await directTools.get(toolName)?.({});
      expect(isRecord(res) && res["success"]).toBe(false);
      expect(isRecord(res) && res["code"]).toBe("DB_NOT_CONNECTED");
      expect(isRecord(res) && res["category"]).toBe("connection");
    }
  });

  it("reports empty database cleanly with zero tables analyzed", async () => {
    const emptyAdapter = createTestAdapter();
    await emptyAdapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    try {
      const context = { scopes: ["read", "write", "admin"] };
      const tools = new Map<string, (params: unknown) => Promise<unknown>>();
      for (const def of emptyAdapter.getToolDefinitions()) {
        tools.set(def.name, (p) => def.handler(p, context as never));
      }

      for (const toolName of [
        "sqlite_detect_bloat_risk",
        "sqlite_detect_schema_risks",
      ]) {
        const res = await tools.get(toolName)?.({ includeZeroRisk: true });
        expect(isRecord(res) && res["success"]).toBe(true);
        if (isRecord(res)) {
          expect(res["totalAnalyzed"]).toBe(0);
          expect(res["highRiskCount"]).toBe(0);
          expect(res["tables"]).toEqual([]);
        }
      }
    } finally {
      await emptyAdapter.disconnect();
    }
  });

  it("scores critical schema risk (>= 80) accurately over MCP", async () => {
    const extraCols = Array.from(
      { length: 37 },
      (_, idx) => `c_${String(idx)} TEXT`,
    ).join(", ");
    await adapter.executeWriteQuery(
      `CREATE TABLE critical_unindexed (
        r1 INTEGER REFERENCES parent_entities(id),
        r2 INTEGER REFERENCES parent_entities(id),
        r3 INTEGER REFERENCES parent_entities(id),
        ${extraCols}
      )`,
    );
    await adapter.executeWriteQuery(
      `WITH RECURSIVE seq(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM seq WHERE x < 1001)
       INSERT INTO critical_unindexed (r1, r2, r3, c_0)
       SELECT 1, 1, 1, 'row_' || x FROM seq`,
    );

    const mcpRes = await client.callTool({
      name: "sqlite_detect_schema_risks",
      arguments: { limit: 10 },
    });
    expect(mcpRes.isError).not.toBe(true);
    const payload = extractToolPayload(mcpRes);
    expect(payload["success"]).toBe(true);
    const tables = Array.isArray(payload["tables"]) ? payload["tables"] : [];
    const critical = tables.find(
      (t) => isRecord(t) && t["name"] === "critical_unindexed",
    );
    expect(isRecord(critical)).toBe(true);
    if (isRecord(critical)) {
      expect(critical["riskScore"]).toBe(90);
      expect(critical["riskLevel"]).toBe("critical");
      expect(critical["columnCount"]).toBe(40);
      expect(critical["hasPrimaryKey"]).toBe(false);
    }
  });

  it("excludes geopoly shadow tables and comment-wrapped virtual table definitions", async () => {
    const stubAdapter = {
      executeReadQuery: () =>
        Promise.resolve({
          rows: [
          {
            name: "zone_geo",
            sql: "CREATE /* lead */ VIRTUAL TABLE zone_geo USING /* mod */ geopoly(name)",
          },
          {
            name: "zone_geo_node",
            sql: "CREATE TABLE zone_geo_node(nodeno INTEGER PRIMARY KEY, data BLOB)",
          },
          {
            name: "zone_geo_parent",
            sql: "CREATE TABLE zone_geo_parent(nodeno INTEGER PRIMARY KEY, parentnode INTEGER)",
          },
          {
            name: "zone_geo_rowid",
            sql: "CREATE TABLE zone_geo_rowid(rowid INTEGER PRIMARY KEY, nodeno)",
          },
          {
            name: "docs_comment",
            sql: "CREATE VIRTUAL TABLE docs_comment /* c */ USING /* c */ fts5(title)",
          },
          {
            name: "docs_comment_data",
            sql: "CREATE TABLE docs_comment_data(id INTEGER PRIMARY KEY, block BLOB)",
          },
        ],
      }),
    } as unknown as Parameters<typeof collectVirtualAndShadowTables>[0];

    const { virtualTables, shadowTables } =
      await collectVirtualAndShadowTables(stubAdapter);
    expect(virtualTables.has("zone_geo")).toBe(true);
    expect(virtualTables.has("docs_comment")).toBe(true);
    expect(shadowTables.has("zone_geo_node")).toBe(true);
    expect(shadowTables.has("zone_geo_parent")).toBe(true);
    expect(shadowTables.has("zone_geo_rowid")).toBe(true);
    expect(shadowTables.has("docs_comment_data")).toBe(true);

    const compileRes = await adapter.executeReadQuery("PRAGMA compile_options");
    const hasGeopoly = (compileRes.rows ?? []).some((r) =>
      String(Object.values(r)[0] ?? "").includes("ENABLE_GEOPOLY"),
    );
    if (hasGeopoly) {
      await adapter.executeWriteQuery(
        "CREATE VIRTUAL TABLE poly_zones USING geopoly(zone_name)",
      );
      for (const toolName of [
        "sqlite_detect_bloat_risk",
        "sqlite_detect_schema_risks",
      ]) {
        const mcpRes = await client.callTool({
          name: toolName,
          arguments: { includeZeroRisk: true, limit: 100 },
        });
        expect(mcpRes.isError).not.toBe(true);
        const payload = extractToolPayload(mcpRes);
        const tables = Array.isArray(payload["tables"])
          ? payload["tables"]
          : [];
        const names = tables
          .filter(isRecord)
          .map((t) => String(t["name"] ?? ""));
        expect(names).not.toContain("poly_zones");
        expect(names).not.toContain("poly_zones_node");
        expect(names).not.toContain("poly_zones_parent");
        expect(names).not.toContain("poly_zones_rowid");
      }
    }
  });

  it("shields Symbol inputs across all registration, post-preprocess, and validation schemas without leaking 'received symbol'", () => {
    const allFieldKeys = [
      "limit",
      "maxTables",
      "maxResults",
      "maxRows",
      "excludeSystemTables",
      "excludeSystem",
      "includeSystemTables",
      "includeSystem",
      "includeZeroRisk",
      "includeZero",
    ] as const;

    const schemas = [
      DetectBloatSchema,
      DetectBloatDirectPostPreprocessSchema,
      DetectBloatValidationSchema,
      DetectBloatCodeModePostPreprocessSchema,
      DetectBloatCodeModeValidationSchema,
      DetectSchemaRisksSchema,
      DetectSchemaRisksDirectPostPreprocessSchema,
      DetectSchemaRisksValidationSchema,
      DetectSchemaRisksCodeModePostPreprocessSchema,
      DetectSchemaRisksCodeModeValidationSchema,
    ] as const;

    for (const schema of schemas) {
      for (const key of allFieldKeys) {
        const res = schema.safeParse({ [key]: Symbol("bad") });
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const cmSchema of [
      DetectBloatCodeModePostPreprocessSchema,
      DetectSchemaRisksCodeModePostPreprocessSchema,
    ] as const) {
      for (const wrappedSym of [[Symbol("bad")], new Set([Symbol("bad")])]) {
        for (const key of ["limit", "includeZeroRisk", "excludeSystemTables"]) {
          const res = cmSchema.safeParse({ [key]: wrappedSym });
          expect(res.success).toBe(false);
          if (!res.success) {
            expect(
              res.error.issues.map((i) => i.message).join("; "),
            ).not.toMatch(/received symbol/i);
          }
        }
      }
    }
  });

  describe.each<BackendKind>(["native", "wasm"])(
    "E2E McpServer + InMemoryTransport (%s)",
    (backend) => {
      it("should execute bloat and schema risk detection accurately with strict Direct MCP validation", async () => {
        const { adapter: backendAdapter, cleanup } =
          await createBackendAdapter(backend);
        const server = new McpServer({
          name: `test-perf3-${backend}`,
          version: "1.0.0",
        });
        applyErrorPatch(server);
        backendAdapter.registerTools(server, {
          raw: "performance,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["performance"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });
        const [clientTransport, serverTransport] =
          InMemoryTransport.createLinkedPair();
        const backendClient = new Client({
          name: "test-client",
          version: "1.0.0",
        });
        await server.connect(serverTransport);
        await backendClient.connect(clientTransport);

        try {
          await backendAdapter.executeWriteQuery(
            "CREATE TABLE parent_ref (id INTEGER PRIMARY KEY, code TEXT)",
          );
          await backendAdapter.executeWriteQuery(
            "CREATE TABLE child_unindexed (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent_ref(id), note TEXT)",
          );
          await backendAdapter.executeWriteQuery(
            "INSERT INTO parent_ref VALUES (1, 'A')",
          );
          await backendAdapter.executeWriteQuery(
            "INSERT INTO child_unindexed VALUES (1, 1, 'hello'), (2, 1, 'world')",
          );
          await backendAdapter.executeWriteQuery(
            "CREATE TABLE wor_items (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
          );
          await backendAdapter.executeWriteQuery(
            "INSERT INTO wor_items VALUES ('a', '1')",
          );
          await backendAdapter.executeWriteQuery(
            'CREATE TABLE "dot.tbl" ("my.col" TEXT)',
          );
          await backendAdapter.executeWriteQuery(
            "CREATE TABLE child_partial_fk (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parent_ref(id))",
          );
          await backendAdapter.executeWriteQuery(
            "CREATE INDEX idx_partial_p ON child_partial_fk(parent_id) WHERE parent_id IS NOT NULL",
          );
          await backendAdapter.executeWriteQuery(
            "CREATE TABLE spatial_ref_sys (srid INTEGER PRIMARY KEY, auth_name TEXT)",
          );

          const bloatRes = extractToolPayload(
            await backendClient.callTool({
              name: "sqlite_detect_bloat_risk",
              arguments: { includeZeroRisk: true, limit: 50 },
            }),
          );
          expect(bloatRes["success"]).toBe(true);
          expect(bloatRes["totalAnalyzed"]).toBe(5);
          const bloatTables = Array.isArray(bloatRes["tables"])
            ? bloatRes["tables"].filter(isRecord)
            : [];
          const bloatChild = bloatTables.find(
            (t) => t["name"] === "child_unindexed",
          );
          expect(bloatChild?.["rowCount"]).toBe(2);
          expect(Number(bloatChild?.["sizeBytes"])).toBeGreaterThan(0);
          expect(bloatTables.some((t) => t["name"] === "dot.tbl")).toBe(true);

          const bloatWithSys = extractToolPayload(
            await backendClient.callTool({
              name: "sqlite_detect_bloat_risk",
              arguments: { includeSystem: true, includeZero: true, maxRows: 2 },
            }),
          );
          expect(bloatWithSys["success"]).toBe(true);
          expect(bloatWithSys["totalAnalyzed"]).toBe(6);
          expect(
            Array.isArray(bloatWithSys["tables"])
              ? bloatWithSys["tables"].length
              : 0,
          ).toBe(2);

          const risksRes = extractToolPayload(
            await backendClient.callTool({
              name: "sqlite_detect_schema_risks",
              arguments: { includeZeroRisk: true, limit: 50 },
            }),
          );
          expect(risksRes["success"]).toBe(true);
          expect(risksRes["totalAnalyzed"]).toBe(5);
          const riskTables = Array.isArray(risksRes["tables"])
            ? risksRes["tables"].filter(isRecord)
            : [];
          const riskChild = riskTables.find(
            (t) => t["name"] === "child_unindexed",
          );
          expect(riskChild?.["unindexedForeignKeys"]).toEqual(["parent_id"]);
          const riskPartial = riskTables.find(
            (t) => t["name"] === "child_partial_fk",
          );
          expect(riskPartial?.["unindexedForeignKeys"]).toEqual(["parent_id"]);
          const riskDot = riskTables.find((t) => t["name"] === "dot.tbl");
          expect(riskDot?.["hasPrimaryKey"]).toBe(false);

          const risksNonZeroOnly = extractToolPayload(
            await backendClient.callTool({
              name: "sqlite_detect_schema_risks",
              arguments: { includeZeroRisk: false },
            }),
          );
          const nonZeroTables = Array.isArray(risksNonZeroOnly["tables"])
            ? risksNonZeroOnly["tables"].filter(isRecord)
            : [];
          expect(
            nonZeroTables.every((t) => Number(t["riskScore"]) > 0),
          ).toBe(true);
          expect(
            nonZeroTables.some((t) => t["name"] === "parent_ref"),
          ).toBe(false);

          for (const toolName of [
            "sqlite_detect_bloat_risk",
            "sqlite_detect_schema_risks",
          ]) {
            for (const badArgs of [
              { limit: "2" },
              { includeZeroRisk: "true" },
              { max_results: 2 },
            ]) {
              const errRes = await backendClient.callTool({
                name: toolName,
                arguments: badArgs,
              });
              expect(errRes.isError).toBe(true);
              expect(extractToolPayload(errRes)["code"]).toBe(
                "VALIDATION_ERROR",
              );
            }
          }

          const api = createSqliteApi(backendAdapter.getToolDefinitions(), {
            scopes: ["read", "write", "admin"],
            timestamp: new Date(),
            requestId: `perf3-${backend}-cm`,
          });
          const cmBloat = await api.performance.detectBloatRisk(
            "2",
            "yes",
            "off",
          );
          expect(isRecord(cmBloat) && cmBloat["success"]).toBe(true);
          expect(isRecord(cmBloat) ? cmBloat["totalAnalyzed"] : undefined).toBe(
            6,
          );
          const cmRisks = await api.performance.detectSchemaRisks({
            max_results: "2",
            include_zero_risk: "on",
          });
          expect(isRecord(cmRisks) && cmRisks["success"]).toBe(true);
          expect(
            isRecord(cmRisks) && Array.isArray(cmRisks["tables"])
              ? cmRisks["tables"].length
              : 0,
          ).toBe(2);
        } finally {
          clearToolScopes();
          await backendClient.close();
          await server.close();
          await cleanup();
        }
      });
    },
  );
});
