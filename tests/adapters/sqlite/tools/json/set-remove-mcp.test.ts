/**
 * Unit, Dual-Schema MCP registration, preprocessing, and E2E tests for
 * `sqlite_json_set` and `sqlite_json_remove` across native and WASM backends.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  INVALID_JSON_CORE_INPUT,
  JsonRemovePostPreprocessSchema,
  JsonRemoveSchema,
  JsonRemoveValidationSchema,
  JsonSetPostPreprocessSchema,
  JsonSetSchema,
  JsonSetValidationSchema,
  preprocessJsonRemoveInput,
  preprocessJsonSetInput,
} from "../../../../../src/adapters/sqlite/schemas/json.js";
import {
  JSON_REMOVE_PATHS_ALIASES,
  JSON_SET_PATH_ALIASES,
  JSON_SET_SETS_ALIASES,
  JSON_SET_VALUE_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/set-remove-preprocess.js";
import {
  JSON_MERGE_COLUMN_ALIASES,
  JSON_MERGE_CONDITIONS_ALIASES,
  JSON_MERGE_SCHEMA_ALIASES,
  JSON_MERGE_TABLE_ALIASES,
  JSON_MERGE_VERSION_ALIASES,
  JSON_MERGE_WHERE_ALIASES,
} from "../../../../../src/adapters/sqlite/schemas/json/validate-merge-preprocess.js";
import { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import { NativeSqliteAdapter } from "../../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { clearToolScopes } from "../../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import { parseToolFilter } from "../../../../../src/filtering/tool-filter.js";
import { applyErrorPatch } from "../../../../../src/server/patches.js";
import { isRecord } from "../../../../../src/utils/type-guards.js";

function parseToolResponse(result: unknown): Record<string, unknown> {
  if (!isRecord(result)) {
    throw new Error("Unexpected MCP tool response shape");
  }
  if (isRecord(result["structuredContent"])) {
    return result["structuredContent"];
  }
  if (!Array.isArray(result["content"])) {
    throw new Error("Missing content array in MCP tool response");
  }
  const textEntry = result["content"].find(
    (entry): entry is { type: "text"; text: string } =>
      isRecord(entry) &&
      entry["type"] === "text" &&
      typeof entry["text"] === "string",
  );
  if (!textEntry) {
    throw new Error("Missing text entry in MCP tool response");
  }
  const parsed: unknown = JSON.parse(textEntry.text);
  if (!isRecord(parsed)) {
    throw new Error("Tool response JSON did not parse to an object");
  }
  return parsed;
}

function collectSchemaKeys(
  node: unknown,
  targetKey: string,
  results: string[] = [],
  trail = "$",
): string[] {
  if (Array.isArray(node)) {
    node.forEach((item, idx) =>
      collectSchemaKeys(item, targetKey, results, `${trail}[${idx}]`),
    );
    return results;
  }
  if (!isRecord(node)) {
    return results;
  }
  for (const [k, v] of Object.entries(node)) {
    const nextTrail = `${trail}.${k}`;
    if (k === targetKey) {
      results.push(nextTrail);
    }
    collectSchemaKeys(v, targetKey, results, nextTrail);
  }
  return results;
}

function hasNullTypeNode(node: unknown): boolean {
  if (Array.isArray(node)) {
    return node.some((item) => hasNullTypeNode(item));
  }
  if (!isRecord(node)) {
    return false;
  }
  const typeVal = node["type"];
  if (
    typeVal === "null" ||
    (Array.isArray(typeVal) && typeVal.includes("null"))
  ) {
    return true;
  }
  return Object.values(node).some((val) => hasNullTypeNode(val));
}

async function createBackendAdapter(
  backend: "native" | "wasm",
): Promise<{
  adapter: SqliteAdapter | NativeSqliteAdapter;
  cleanup: () => Promise<void>;
}> {
  if (backend === "native") {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "db-mcp-set-remove-native-"),
    );
    const adapter = new NativeSqliteAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: path.join(tempDir, "test.db"),
    });
    return {
      adapter,
      cleanup: async () => {
        await adapter.disconnect();
        fs.rmSync(tempDir, { recursive: true, force: true });
      },
    };
  }
  const adapter = new SqliteAdapter();
  await adapter.connect({
    type: "sqlite",
    connectionString: ":memory:",
  });
  return {
    adapter,
    cleanup: async () => {
      await adapter.disconnect();
    },
  };
}

async function createMcpPair(
  adapter: SqliteAdapter | NativeSqliteAdapter,
): Promise<{
  mcpServer: McpServer;
  client: Client;
  close: () => Promise<void>;
}> {
  const mcpServer = new McpServer({
    name: "db-mcp-set-remove-test",
    version: "1.0.0",
  });
  applyErrorPatch(mcpServer);
  adapter.registerTools(mcpServer, parseToolFilter("json"));

  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({
    name: "set-remove-test-client",
    version: "1.0.0",
  });

  await Promise.all([
    mcpServer.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  return {
    mcpServer,
    client,
    close: async () => {
      await Promise.all([client.close(), mcpServer.close()]);
    },
  };
}

afterEach(() => {
  clearToolScopes();
});

describe("Dual-schema MCP registration contracts (set & remove)", () => {
  it("JsonSetSchema emits strict JSON Schema with zero defaults, zero null types, all descriptions, and all aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonSetSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(jsonSchema["required"]).toBeUndefined();
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) {
      throw new Error("Missing properties in JsonSetSchema");
    }

    const expectedKeys = [
      "table",
      ...JSON_MERGE_TABLE_ALIASES,
      "schema",
      ...JSON_MERGE_SCHEMA_ALIASES,
      "column",
      ...JSON_MERGE_COLUMN_ALIASES,
      "path",
      ...JSON_SET_PATH_ALIASES,
      "value",
      ...JSON_SET_VALUE_ALIASES,
      "sets",
      ...JSON_SET_SETS_ALIASES,
      "conditions",
      ...JSON_MERGE_CONDITIONS_ALIASES,
      "whereClause",
      ...JSON_MERGE_WHERE_ALIASES,
      "expectedVersion",
      ...JSON_MERGE_VERSION_ALIASES,
    ];
    for (const key of expectedKeys) {
      const prop = props[key];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
      }
    }

    const setsProp = props["sets"];
    expect(isRecord(setsProp)).toBe(true);
    if (isRecord(setsProp)) {
      expect(setsProp["type"]).toBe("array");
      const items = setsProp["items"];
      expect(isRecord(items)).toBe(true);
      if (isRecord(items) && isRecord(items["properties"])) {
        expect(items["additionalProperties"]).toBe(false);
        expect(items["required"]).toEqual(["path", "value"]);
        const itemPath = items["properties"]["path"];
        const itemVal = items["properties"]["value"];
        expect(isRecord(itemPath) && typeof itemPath["description"]).toBe(
          "string",
        );
        expect(isRecord(itemVal) && typeof itemVal["description"]).toBe(
          "string",
        );
      }
    }

    expect(
      JsonSetSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        value: 1,
        unknownParam: true,
      }).success,
    ).toBe(false);
    expect(JsonSetSchema.safeParse({}).success).toBe(true);
    expect(
      JsonSetSchema.safeParse({
        table: "docs.doc",
        path: "$.a",
        value: null,
        whereClause: null,
        expectedVersion: null,
      }).success,
    ).toBe(true);
  });

  it("JsonRemoveSchema emits strict JSON Schema with zero defaults, zero null types, all descriptions, and all aliases", () => {
    const jsonSchema = z.toJSONSchema(JsonRemoveSchema);
    expect(jsonSchema["additionalProperties"]).toBe(false);
    expect(jsonSchema["required"]).toBeUndefined();
    expect(collectSchemaKeys(jsonSchema, "default")).toEqual([]);
    expect(hasNullTypeNode(jsonSchema)).toBe(false);

    const props = jsonSchema["properties"];
    expect(isRecord(props)).toBe(true);
    if (!isRecord(props)) {
      throw new Error("Missing properties in JsonRemoveSchema");
    }

    const expectedKeys = [
      "table",
      ...JSON_MERGE_TABLE_ALIASES,
      "schema",
      ...JSON_MERGE_SCHEMA_ALIASES,
      "column",
      ...JSON_MERGE_COLUMN_ALIASES,
      "path",
      ...JSON_SET_PATH_ALIASES,
      "paths",
      ...JSON_REMOVE_PATHS_ALIASES,
      "conditions",
      ...JSON_MERGE_CONDITIONS_ALIASES,
      "whereClause",
      ...JSON_MERGE_WHERE_ALIASES,
      "expectedVersion",
      ...JSON_MERGE_VERSION_ALIASES,
    ];
    for (const key of expectedKeys) {
      const prop = props[key];
      expect(isRecord(prop)).toBe(true);
      if (isRecord(prop)) {
        expect(typeof prop["description"]).toBe("string");
        expect((prop["description"] as string).length).toBeGreaterThan(0);
      }
    }

    expect(
      JsonRemoveSchema.safeParse({
        table: "docs",
        column: "doc",
        path: "$.a",
        extraKey: 123,
      }).success,
    ).toBe(false);
    expect(JsonRemoveSchema.safeParse({}).success).toBe(true);
    expect(
      JsonRemoveSchema.safeParse({
        table: "docs.doc",
        paths: ["$.a", "$.b"],
        whereClause: null,
        expectedVersion: null,
      }).success,
    ).toBe(true);
  });

  it("preprocessors are idempotent, preserve value:null & _rawConditionMap, normalize aliases, and reject dirty containers", () => {
    const setRaw = {
      tableName: ["docs"],
      database: new Set(["main"]),
      col: ["doc"],
      json_path: "  $.title  ",
      newValue: null,
      filter: [{ column: "id", operator: "=", value: 1 }],
      expected_version: "2",
    };
    const setOnce = preprocessJsonSetInput(setRaw);
    expect(setOnce).not.toBe(INVALID_JSON_CORE_INPUT);
    expect(setOnce).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.title",
      value: null,
      conditions: [{ column: "id", operator: "=", value: 1 }],
      expectedVersion: 2,
    });
    expect(preprocessJsonSetInput(setOnce)).toEqual(setOnce);
    expect(JsonSetPostPreprocessSchema.safeParse(setOnce).success).toBe(true);

    // Non-enumerable _rawConditionMap survives preprocessing
    const condArr = [{ column: "id", operator: "=", value: 1 }];
    Object.defineProperty(condArr, "_rawConditionMap", {
      value: { id: 1 },
      enumerable: false,
    });
    const setWithRaw = preprocessJsonSetInput({
      table: "docs",
      column: "doc",
      path: "$.a",
      value: 1,
      conditions: condArr,
    });
    expect(isRecord(setWithRaw)).toBe(true);
    if (isRecord(setWithRaw) && Array.isArray(setWithRaw["conditions"])) {
      expect(
        Reflect.get(setWithRaw["conditions"], "_rawConditionMap"),
      ).toEqual({ id: 1 });
    }

    // Remove preprocessor handles CSV / JSON-string / Set / array path
    const remOnce = preprocessJsonRemoveInput({
      tbl: "docs",
      field: "doc",
      path: new Set(["  $.a  ", "$.b"]),
      where: "id > 0",
      version: 3n,
    });
    expect(remOnce).toEqual({
      table: "docs",
      column: "doc",
      paths: ["$.a", "$.b"],
      whereClause: "id > 0",
      expectedVersion: 3,
    });
    expect(preprocessJsonRemoveInput(remOnce)).toEqual(remOnce);
    expect(JsonRemovePostPreprocessSchema.safeParse(remOnce).success).toBe(
      true,
    );

    // Direct MCP (isCodeMode = false) preserves literal schema/table; Code Mode (true) allows main/temp swap
    expect(
      preprocessJsonSetInput({
        schema: "docs",
        table: "main",
        column: "doc",
        path: "$.a",
        value: 1,
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      path: "$.a",
      value: 1,
    });
    expect(
      preprocessJsonSetInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
          path: "$.a",
          value: 1,
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.a",
      value: 1,
    });
    expect(
      preprocessJsonRemoveInput({
        schema: "docs",
        table: "main",
        column: "doc",
        path: "$.a",
      }),
    ).toEqual({
      table: "docs.main",
      column: "doc",
      path: "$.a",
    });
    expect(
      preprocessJsonRemoveInput(
        {
          schema: "docs",
          table: "main",
          column: "doc",
          path: "$.a",
        },
        true,
      ),
    ).toEqual({
      table: "main.docs",
      column: "doc",
      path: "$.a",
    });

    // Dirty containers, own __proto__, Symbols, and non-plain top-level values rejected
    const sym = Symbol("extra");
    const dirtyArr = Object.assign(["docs"], { extra: 1 });
    const dirtySet = Object.assign(new Set(["$.a"]), { extra: 1 });
    const dirtyMap = Object.assign(new Map([["$.a", 1]]), { [sym]: 1 });
    const protoObj = JSON.parse('{"__proto__":{"polluted":true}}') as unknown;
    const protoEntry = JSON.parse(
      '{"__proto__":{"polluted":true},"path":"$.a","value":1}',
    ) as unknown;

    for (const bad of [
      null,
      [],
      "docs",
      new Date(),
      /rx/,
      { [sym]: 1 },
      protoObj,
      { table: dirtyArr, column: "doc", path: "$.a", value: 1 },
      { table: "docs", column: "doc", sets: dirtyMap },
      { table: "docs", column: "doc", sets: [protoEntry] },
      { table: "docs", column: "doc", sets: new Array(2) },
      { table: "docs", column: "doc", path: new Date(), value: 1 },
      { table: "docs", column: "doc", conditions: new Date(), path: "$.a", value: 1 },
    ]) {
      expect(preprocessJsonSetInput(bad)).toBe(INVALID_JSON_CORE_INPUT);
      expect(JsonSetValidationSchema.safeParse(bad).success).toBe(false);
    }

    for (const badRem of [
      null,
      [],
      new Date(),
      protoObj,
      { table: "docs", column: "doc", paths: dirtySet },
      { table: "docs", column: "doc", path: dirtyArr },
    ]) {
      expect(preprocessJsonRemoveInput(badRem)).toBe(INVALID_JSON_CORE_INPUT);
      expect(JsonRemoveValidationSchema.safeParse(badRem).success).toBe(false);
    }

    // sets item validation and expectedVersion edge rejections
    expect(
      JsonSetValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sets: [{ path: "$.a", value: 1, extraProp: true }],
      }).success,
    ).toBe(false);
    expect(
      JsonSetValidationSchema.safeParse({
        table: "docs",
        column: "doc",
        sets: [{ path: "$.a" }],
      }).success,
    ).toBe(false);

    for (const badVer of [
      0,
      -1,
      1.5,
      "",
      "   ",
      "0x10",
      true,
      {},
      Number.MAX_SAFE_INTEGER,
    ]) {
      expect(
        JsonSetValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          path: "$.a",
          value: 1,
          expectedVersion: badVer,
        }).success,
      ).toBe(false);
      expect(
        JsonRemoveValidationSchema.safeParse({
          table: "docs",
          column: "doc",
          path: "$.a",
          expectedVersion: badVer,
        }).success,
      ).toBe(false);
    }
  });
});

describe.each(["native", "wasm"] as const)(
  "E2E McpServer + InMemoryTransport + Code Mode (%s backend)",
  (backend) => {
    it("exposes strict tools/list schemas and handles happy paths, edge cases, domain errors, and Code Mode parity", async () => {
      const { adapter, cleanup } = await createBackendAdapter(backend);
      const pair = await createMcpPair(adapter);

      try {
        // 1. tools/list verification
        const listed = await pair.client.listTools();
        for (const name of ["sqlite_json_set", "sqlite_json_remove"] as const) {
          const tool = listed.tools.find((t) => t.name === name);
          expect(tool).toBeDefined();
          expect(tool?.inputSchema.additionalProperties).toBe(false);
          expect(tool?.inputSchema.required).toBeUndefined();
          expect(collectSchemaKeys(tool?.inputSchema, "default")).toEqual([]);
          expect(hasNullTypeNode(tool?.inputSchema)).toBe(false);
        }

        // 2. Seed fixtures
        await adapter.executeWriteQuery(
          "CREATE TABLE docs (id INTEGER PRIMARY KEY, doc TEXT, metadata TEXT, tags TEXT)",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO docs (id, doc, metadata, tags) VALUES
            (1, '{"title":"Intro","views":10,"nested":{"a":1}}', NULL, '["a","b"]'),
            (2, '', '{"version":1}', '[]')`,
        );
        await adapter.executeWriteQuery(
          "CREATE TABLE wr_docs (id TEXT PRIMARY KEY, data TEXT) WITHOUT ROWID",
        );
        await adapter.executeWriteQuery(
          `INSERT INTO wr_docs (id, data) VALUES ('k1', '{"ok":true}')`,
        );
        await adapter.executeWriteQuery(
          `CREATE TABLE strict_docs (
            id INTEGER PRIMARY KEY,
            num_col INT,
            any_col ANY,
            gen_col TEXT GENERATED ALWAYS AS (json_object('g', id)) VIRTUAL
          ) STRICT`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO strict_docs (id, num_col, any_col) VALUES (1, 5, '{"v":1}')`,
        );
        await adapter.executeWriteQuery(
          `CREATE TABLE ver_docs (id INTEGER PRIMARY KEY, doc TEXT, _version INTEGER DEFAULT 1)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO ver_docs (id, doc, _version) VALUES (1, '{"status":"draft"}', 1)`,
        );
        await adapter.executeWriteQuery(
          "CREATE VIEW v_docs AS SELECT id, doc FROM docs",
        );
        if (backend === "native") {
          await adapter.executeWriteQuery(
            "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
          );
          await adapter.executeWriteQuery(
            "INSERT INTO docs_fts (title, body) VALUES ('Hello', 'World')",
          );
        }
        const attachTool = adapter
          .getToolDefinitions()
          .find((t) => t.name === "sqlite_attach_database");
        if (attachTool === undefined) {
          throw new Error("Expected sqlite_attach_database tool");
        }
        const attachRes = await attachTool.handler(
          { path: ":memory:", alias: "auxdb" },
          {
            timestamp: new Date(),
            requestId: "attach-aux",
            scopes: ["read", "write", "admin"],
          },
        );
        expect(attachRes).toMatchObject({ success: true });
        await adapter.executeWriteQuery(
          `CREATE TABLE auxdb.aux_docs (id INTEGER PRIMARY KEY, doc TEXT)`,
        );
        await adapter.executeWriteQuery(
          `INSERT INTO auxdb.aux_docs (id, doc) VALUES (1, '{"env":"aux"}')`,
        );

        // 3. sqlite_json_set & sqlite_json_remove happy paths + aliases + null preservation + root & missingParent
        const setSingle = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              tableName: "docs",
              col: "doc",
              jsonPath: "$.missingParent.child",
              newValue: 42,
              filter: { id: 1 },
            },
          }),
        );
        expect(setSingle).toMatchObject({ success: true, rowsAffected: 1 });

        const setNull = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.nullable",
              newValue: null,
              whereClause: null,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setNull).toMatchObject({ success: true, rowsAffected: 1 });

        const setSetsObj = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              sets: { "$.f": false, "$.z": 0, "$.e": "" },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setSetsObj).toMatchObject({ success: true, rowsAffected: 1 });

        // NULL & empty string initialization
        const initNull = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$.init",
              value: true,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(initNull).toMatchObject({ success: true, rowsAffected: 1 });

        const initEmpty = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "doc",
              path: "$.emptyInit",
              value: "ok",
              conditions: [{ column: "id", operator: "=", value: 2 }],
            },
          }),
        );
        expect(initEmpty).toMatchObject({ success: true, rowsAffected: 1 });

        // Root '$' replace via remove then set
        const removeRoot = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$",
              whereClause: "id = 1",
            },
          }),
        );
        expect(removeRoot).toMatchObject({ success: true, rowsAffected: 1 });

        const verifyRootNull = await adapter.executeReadQuery(
          "SELECT metadata FROM docs WHERE id = 1",
        );
        expect(verifyRootNull.rows?.[0]?.["metadata"]).toBeNull();

        const setRoot = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "metadata",
              path: "$",
              value: { replaced: true },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(setRoot).toMatchObject({ success: true, rowsAffected: 1 });

        // Array append ([#]) and multi-path remove via CSV string
        const appendArr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "docs",
              column: "tags",
              path: "$[#]",
              value: "c",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(appendArr).toMatchObject({ success: true, rowsAffected: 1 });

        const removeMulti = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              tableName: "docs",
              col: "doc",
              paths: "$.missingParent, $.nullable, $.f, $.z, $.e",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(removeMulti).toMatchObject({ success: true, rowsAffected: 1 });

        // Attached DB schema + table + alias
        const auxSet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              database: "auxdb",
              tbl: "aux_docs",
              field: "doc",
              path: "$.updated",
              value: 1,
              where: "id = 1",
            },
          }),
        );
        expect(auxSet).toMatchObject({ success: true, rowsAffected: 1 });

        // OCC version checks
        const missingOcc = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              value: "live",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(missingOcc).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        const okOccSet = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              value: "live",
              expected_version: "1",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(okOccSet).toMatchObject({ success: true, rowsAffected: 1 });

        const okOccRem = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              version: 2,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(okOccRem).toMatchObject({ success: true, rowsAffected: 1 });

        const staleOcc = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "ver_docs",
              column: "doc",
              path: "$.status",
              expectedVersion: 2,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
          }),
        );
        expect(staleOcc).toMatchObject({
          success: false,
          code: "CONFLICT_ERROR",
        });

        // 4. Guards: WITHOUT ROWID, STRICT numeric, generated, view, virtual, shadow, invalid paths, unknown params
        const wrOk = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_set",
            arguments: {
              table: "wr_docs",
              column: "data",
              path: "$.extra",
              value: 2,
              conditions: [{ column: "id", operator: "=", value: "k1" }],
            },
          }),
        );
        expect(wrOk).toMatchObject({ success: true, rowsAffected: 1 });

        const wrRowidErr = parseToolResponse(
          await pair.client.callTool({
            name: "sqlite_json_remove",
            arguments: {
              table: "wr_docs",
              column: "data",
              path: "$.extra",
              conditions: [{ column: "rowid", operator: "=", value: 1 }],
            },
          }),
        );
        expect(wrRowidErr["success"]).toBe(false);
        expect(wrRowidErr["code"]).toBe("COLUMN_NOT_FOUND");

        for (const guardCase of [
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "strict_docs",
              column: "num_col",
              path: "$.a",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "strict_docs",
              column: "gen_col",
              path: "$.g",
              value: 2,
            },
            code: "VALIDATION_ERROR",
          },
          ...(backend === "native"
            ? [
                {
                  tool: "sqlite_json_set" as const,
                  args: {
                    table: "docs_fts",
                    column: "title",
                    path: "$.a",
                    value: 1,
                  },
                  code: "VALIDATION_ERROR",
                },
                {
                  tool: "sqlite_json_remove" as const,
                  args: {
                    table: "docs_fts",
                    column: "title",
                    path: "$.a",
                  },
                  code: "VALIDATION_ERROR",
                },
                {
                  tool: "sqlite_json_remove" as const,
                  args: {
                    table: "docs_fts_data",
                    column: "block",
                    path: "$.a",
                  },
                  code: "VALIDATION_ERROR",
                },
              ]
            : []),
          {
            tool: "sqlite_json_set" as const,
            args: { table: "v_docs", column: "doc", path: "$.a", value: 1 },
            code: "VIEW_MODIFICATION_FAILED",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "v_docs", column: "doc", path: "$.a" },
            code: "VIEW_MODIFICATION_FAILED",
          },
          {
            tool: "sqlite_json_set" as const,
            args: { table: "missing_tbl", column: "doc", path: "$.a", value: 1 },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "docs", column: "missing_col", path: "$.a" },
            code: "COLUMN_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: { table: "docs", column: "doc", path: "$.", value: 1 },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: { table: "docs", column: "doc", path: "$.tags[#]" },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: { ["bad\x00key"]: 1 },
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {},
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              bogusParam: true,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs",
              column: "doc",
              paths: [],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              whereClause: "   ",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              whereClause: "1=1; DROP TABLE docs",
            },
            code: "UNSAFE_WHERE_CLAUSE",
          },
          // Direct MCP must validate literal inputs strictly without Code Mode positional/swap heuristics
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.doc",
              path: "$.a",
              value: 1,
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              column: "docs.doc",
              path: "$.a",
              value: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.doc",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              schema: "docs",
              table: "main",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs.main",
              column: "doc",
              path: "$.a",
              value: 1,
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "auxdb",
              column: "aux_docs",
              path: "doc",
              value: "$.a",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: '[{"path":"$.a","value":1}]',
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              sets: [{ path: "$.a" }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              expectedVersion: 1,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_set" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a",
              value: 1,
              expectedVersion: 0,
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.doc",
              path: "$.a",
              conditions: [{ column: "id", operator: "=", value: 1 }],
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              column: "docs.doc",
              path: "$.a",
            },
            code: "VALIDATION_ERROR",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.doc",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              schema: "docs",
              table: "main",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs.main",
              column: "doc",
              path: "$.a",
            },
            code: "TABLE_NOT_FOUND",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "auxdb",
              column: "aux_docs",
              path: "doc",
            },
            code: "INVALID_JSON_PATH",
          },
          {
            tool: "sqlite_json_remove" as const,
            args: {
              table: "docs",
              column: "doc",
              path: "$.a, $.b",
            },
            code: "INVALID_JSON_PATH",
          },
        ]) {
          const res = parseToolResponse(
            await pair.client.callTool({
              name: guardCase.tool,
              arguments: guardCase.args,
            }),
          );
          expect(res["success"]).toBe(false);
          expect(res["code"]).toBe(guardCase.code);
        }

        // 5. Code Mode parity (positional, dotted, swapped schema, attached DB, & payload preservation)
        const api = createSqliteApi(adapter.getToolDefinitions());
        const cmSet = (await api.json.set(
          "docs",
          "doc",
          "$.meta",
          { value: 42, path: "/usr/local" },
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmDotSet = (await api.json.set({
          table: "docs.doc",
          path: "$.cm_dot",
          value: 7,
          conditions: { id: 1 },
        })) as Record<string, unknown>;
        expect(cmDotSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmSwappedSet = (await api.json.set(
          "docs",
          "main",
          "doc",
          "$.cm_swap",
          8,
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSwappedSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmAuxSet = (await api.json.set(
          "auxdb",
          "aux_docs",
          "doc",
          "$.cm_aux",
          9,
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmAuxSet).toMatchObject({ success: true, rowsAffected: 1 });

        const cmDel = (await api.json.delete(
          "docs",
          "doc",
          ["$.meta"],
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmDel).toMatchObject({ success: true, rowsAffected: 1 });

        const cmSwappedRem = (await api.json.remove(
          "docs",
          "main",
          "doc",
          "$.cm_dot, $.cm_swap",
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmSwappedRem).toMatchObject({ success: true, rowsAffected: 1 });

        const cmAuxRem = (await api.json.remove(
          "auxdb",
          "aux_docs",
          "doc",
          "$.cm_aux",
          { id: 1 },
        )) as Record<string, unknown>;
        expect(cmAuxRem).toMatchObject({ success: true, rowsAffected: 1 });
      } finally {
        await pair.close();
        await cleanup();
      }
    });
  },
);
