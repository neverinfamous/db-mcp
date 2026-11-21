/**
 * Transactions Part 1 MCP Contract & Dual-Schema Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport` + `applyErrorPatch`)
 * and schema strictness tests for `sqlite_transaction_begin` and
 * `sqlite_transaction_status`:
 * - Pure top-level `.strict()` registration schemas (`additionalProperties: false`,
 *   all mode aliases + descriptions exported in `tools/list`)
 * - Pre-parse + handler validation idempotency without default clobbering
 * - Non-plain JS object rejection (`Date`, `RegExp`, TypedArrays, `DataView`,
 *   `Buffer`, `ArrayBuffer`, `SharedArrayBuffer`, custom class instances)
 * - Structured `VALIDATION_ERROR` and `TRANSACTION_CONFLICT` domain error paths
 * - Read-only `sqlite_transaction_status` state verification across lifecycle
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  BeginTransactionCodeModeValidationSchema,
  BeginTransactionPostPreprocessSchema,
  BeginTransactionSchema,
  BeginTransactionValidationSchema,
  StatusTransactionCodeModeValidationSchema,
  StatusTransactionSchema,
  StatusTransactionValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/transaction-schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomTransactionParam {
  mode = "immediate";
}

class EmptyCustomClass {}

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

describe("Transactions Part 1 (Begin & Status MCP Contract & Dual Schemas)", () => {
  let adapter: NativeSqliteAdapter;
  let mcpServer: McpServer;
  let client: Client;
  let directTools: Map<string, (params: unknown) => Promise<unknown>>;
  let mockContext: RequestContext;

  const callMcp = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    raw: Awaited<ReturnType<Client["callTool"]>>;
    payload: Record<string, unknown>;
  }> => {
    const raw = await client.callTool({ name, arguments: args });
    return { raw, payload: extractToolPayload(raw) };
  };

  beforeEach(async () => {
    adapter = new NativeSqliteAdapter();
    await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
    await adapter.executeWriteQuery(
      "CREATE TABLE tx_audit (id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT",
    );

    mockContext = {
      requestId: "test-req-tx-part1",
      timestamp: new Date(),
    };
    directTools = new Map();
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, mockContext));
    }

    mcpServer = new McpServer({ name: "test-tx-part1", version: "1.0.0" });
    applyErrorPatch(mcpServer);
    adapter.registerTools(mcpServer, {
      raw: "transactions,-codemode",
      rules: [{ type: "exclude", target: "codemode", isGroup: true }],
      enabledGroups: new Set(["transactions"]),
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

  it("should export strict tools/list schemas with all properties, descriptions, and additionalProperties: false", async () => {
    expect(BeginTransactionSchema._zod.def.type).toBe("object");
    expect(StatusTransactionSchema._zod.def.type).toBe("object");

    const beginJson = z.toJSONSchema(BeginTransactionSchema, { io: "input" });
    expect(beginJson.type).toBe("object");
    expect(beginJson.additionalProperties).toBe(false);
    expect(beginJson.required).toBeUndefined();

    const statusJson = z.toJSONSchema(StatusTransactionSchema, { io: "input" });
    expect(statusJson.type).toBe("object");
    expect(statusJson.additionalProperties).toBe(false);
    expect(statusJson.properties).toEqual({});

    const listed = await client.listTools();
    const beginTool = listed.tools.find(
      (t) => t.name === "sqlite_transaction_begin",
    );
    const statusTool = listed.tools.find(
      (t) => t.name === "sqlite_transaction_status",
    );

    expect(beginTool).toBeDefined();
    expect(beginTool?.inputSchema.type).toBe("object");
    expect(beginTool?.inputSchema.additionalProperties).toBe(false);
    expect(beginTool?.inputSchema.required).toBeUndefined();

    const expectedBeginKeys = [
      "mode",
      "type",
      "transactionMode",
      "transaction_mode",
      "lockMode",
      "lock_mode",
      "isolation",
      "isolationLevel",
      "isolation_level",
    ];
    const beginProps = beginTool?.inputSchema.properties ?? {};
    expect(Object.keys(beginProps).sort()).toEqual(
      [...expectedBeginKeys].sort(),
    );
    for (const key of expectedBeginKeys) {
      const prop = beginProps[key] as Record<string, unknown> | undefined;
      expect(prop).toBeDefined();
      expect(prop?.["type"]).toBe("string");
      expect(prop?.["enum"]).toEqual(["deferred", "immediate", "exclusive"]);
      expect(typeof prop?.["description"]).toBe("string");
      expect((prop?.["description"] as string).length).toBeGreaterThan(0);
    }

    expect(statusTool).toBeDefined();
    expect(statusTool?.inputSchema.type).toBe("object");
    expect(statusTool?.inputSchema.additionalProperties).toBe(false);
    expect(statusTool?.inputSchema.properties).toEqual({});
  });

  it("should preserve pre-parse + validation idempotency across aliases without default clobbering", () => {
    const emptyPre = BeginTransactionSchema.parse({});
    expect(BeginTransactionValidationSchema.parse(emptyPre)).toEqual({
      mode: "deferred",
    });

    const nullModePre = BeginTransactionSchema.parse({ mode: null });
    expect(BeginTransactionValidationSchema.parse(nullModePre)).toEqual({
      mode: "deferred",
    });

    const aliasPayloads: [Record<string, unknown>, string][] = [
      [{ mode: "deferred" }, "deferred"],
      [{ mode: ' "IMMEDIATE" ' }, "immediate"],
      [{ type: "exclusive" }, "exclusive"],
      [{ transactionMode: "immediate" }, "immediate"],
      [{ transaction_mode: "exclusive" }, "exclusive"],
      [{ lockMode: "immediate" }, "immediate"],
      [{ lock_mode: "exclusive" }, "exclusive"],
      [{ isolation: "immediate" }, "immediate"],
      [{ isolationLevel: "exclusive" }, "exclusive"],
      [{ isolation_level: "immediate" }, "immediate"],
      [{ mode: null, type: "exclusive" }, "exclusive"],
    ];

    for (const [payload, expectedMode] of aliasPayloads) {
      const preParsed = BeginTransactionSchema.parse(payload);
      expect(BeginTransactionValidationSchema.parse(preParsed)).toEqual({
        mode: expectedMode,
      });
    }

    const statusPre = StatusTransactionSchema.parse({});
    expect(StatusTransactionValidationSchema.parse(statusPre)).toEqual({});
    expect(StatusTransactionValidationSchema.parse(undefined)).toEqual({});
    expect(StatusTransactionValidationSchema.parse(Object.create(null))).toEqual(
      {},
    );
  });

  it("should reject non-plain JS objects, invalid containers, and unknown keys", async () => {
    const nonPlainInputs: unknown[] = [
      new Date(),
      /immediate/,
      new Uint8Array([1, 2, 3]),
      new Uint8Array(0),
      new Int32Array([1]),
      new DataView(new ArrayBuffer(4)),
      Buffer.from("deferred"),
      new ArrayBuffer(8),
      new SharedArrayBuffer(8),
      new CustomTransactionParam(),
      new EmptyCustomClass(),
      new Error("boom"),
      new URL("https://example.com"),
    ];

    for (const bad of nonPlainInputs) {
      expect(BeginTransactionValidationSchema.safeParse(bad).success).toBe(
        false,
      );
      expect(StatusTransactionValidationSchema.safeParse(bad).success).toBe(
        false,
      );

      const beginRes = (await directTools.get("sqlite_transaction_begin")?.(
        bad,
      )) as Record<string, unknown>;
      expect(beginRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      const statusRes = (await directTools.get("sqlite_transaction_status")?.(
        bad,
      )) as Record<string, unknown>;
      expect(statusRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    }

    const nestedBadBegin: unknown[] = [
      { mode: new Date() },
      { type: new CustomTransactionParam() },
      { isolationLevel: new Uint8Array([1]) },
      [new Date()],
      new Set([new EmptyCustomClass()]),
      new Map<unknown, unknown>([["mode", new Date()]]),
      new Map<unknown, unknown>([[new Date(), "immediate"]]),
      [123, 456],
      new Set([123]),
      { mode: "serializable" },
      { mode: "" },
      { mode: "deferred", unknownKey: true },
    ];

    for (const bad of nestedBadBegin) {
      expect(BeginTransactionValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    const nestedBadStatus: unknown[] = [
      null,
      123,
      "none",
      [new Date()],
      ["status"],
      [],
      [{}],
      new Set(),
      new Set([1]),
      new Set([new Date()]),
      new Map(),
      new Map<unknown, unknown>([["extra", true]]),
      new Map<unknown, unknown>([["a", new Date()]]),
      { active: true },
      { extra: undefined },
      { [Symbol("s")]: 1 },
      JSON.parse('{"__proto__":{}}'),
    ];

    for (const bad of nestedBadStatus) {
      expect(StatusTransactionValidationSchema.safeParse(bad).success).toBe(
        false,
      );
    }

    const directOnlyRejectedBegin: unknown[] = [
      null,
      ["immediate"],
      ["", "exclusive"],
      [null, "immediate"],
      [],
      new Set(),
      new Set(["exclusive"]),
      new Map([["mode", "immediate"]]),
      { mode: ["immediate"] },
      { type: new Set(["exclusive"]) },
      { mode: { lockMode: "immediate" } },
      { mode: '""', type: "exclusive" },
      { mode: "deferred", extra: undefined },
      { [Symbol("s")]: 1 },
      JSON.parse('{"mode":"deferred","__proto__":{}}'),
    ];

    for (const badDirect of directOnlyRejectedBegin) {
      expect(
        BeginTransactionValidationSchema.safeParse(badDirect).success,
      ).toBe(false);
      const beginRes = (await directTools.get("sqlite_transaction_begin")?.(
        badDirect,
      )) as Record<string, unknown>;
      expect(beginRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    }

    expect(
      BeginTransactionPostPreprocessSchema.safeParse({
        mode: "deferred",
        type: "exclusive",
      }).success,
    ).toBe(false);
  });

  it("should gate Code Mode normalization behind context.isCodeMode === true and reject __proto__/undefined dirty tuples", async () => {
    const codeModeBeginCases: [unknown, string][] = [
      [null, "deferred"],
      [["immediate"], "immediate"],
      [new Set(["exclusive"]), "exclusive"],
      [new Map([["mode", "immediate"]]), "immediate"],
      [{ mode: ["immediate"] }, "immediate"],
      [{ type: new Set(["exclusive"]) }, "exclusive"],
      [{ mode: { lockMode: "immediate" } }, "immediate"],
      [{ mode: '""', type: "exclusive" }, "exclusive"],
    ];

    for (const [input, expectedMode] of codeModeBeginCases) {
      expect(BeginTransactionCodeModeValidationSchema.parse(input)).toEqual({
        mode: expectedMode,
      });
    }

    for (const validStatus of [
      undefined,
      {},
      [],
      [{}],
      new Set(),
      new Map(),
    ]) {
      expect(
        StatusTransactionCodeModeValidationSchema.parse(validStatus),
      ).toEqual({});
    }

    const dirtyCodeModeInputs: unknown[] = [
      [JSON.parse('{"__proto__":{}}'), "deferred"],
      [{ extra: undefined }, "deferred"],
      new Map<unknown, unknown>([
        ["__proto__", {}],
        ["mode", "deferred"],
      ]),
      Object.assign(["immediate"], { extra: 1 }),
    ];

    for (const dirty of dirtyCodeModeInputs) {
      expect(
        BeginTransactionCodeModeValidationSchema.safeParse(dirty).success,
      ).toBe(false);
    }

    const api = createSqliteApi(adapter.getToolDefinitions(), mockContext);
    const beginCm = api.transactions["begin"];
    const statusCm = api.transactions["status"];
    const rollbackCm = api.transactions["rollback"];
    if (!beginCm || !statusCm || !rollbackCm) {
      throw new Error("Missing transactions Code Mode methods");
    }

    expect(await beginCm(["immediate"])).toMatchObject({
      success: true,
      mode: "immediate",
    });
    expect(await statusCm([])).toMatchObject({
      success: true,
      status: "active",
      active: true,
    });
    expect(await rollbackCm(new Map())).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });

    // Disconnected adapter returns structured DB_NOT_CONNECTED errors for begin and status
    const disconnected = new NativeSqliteAdapter();
    const disconnectedTools = new Map(
      disconnected.getToolDefinitions().map((d) => [d.name, d.handler]),
    );
    expect(
      await disconnectedTools.get("sqlite_transaction_begin")?.({}, mockContext),
    ).toMatchObject({
      success: false,
      code: "DB_NOT_CONNECTED",
      category: "connection",
    });
    expect(
      await disconnectedTools.get("sqlite_transaction_status")?.({}, mockContext),
    ).toMatchObject({
      success: false,
      code: "DB_NOT_CONNECTED",
      category: "connection",
    });
  });

  it("should execute begin modes, aliases, status checks, double-begin domain error, and validation errors via MCP", async () => {
    const initialStatus = await callMcp("sqlite_transaction_status", {});
    expect(initialStatus.raw.isError).toBeUndefined();
    expect(initialStatus.payload).toMatchObject({
      success: true,
      status: "none",
      active: false,
    });

    // Begin default (deferred) and confirm active status twice (read-only)
    const beginDefault = await callMcp("sqlite_transaction_begin", {});
    expect(beginDefault.raw.isError).toBeUndefined();
    expect(beginDefault.payload).toMatchObject({
      success: true,
      mode: "deferred",
    });

    const activeStatus1 = await callMcp("sqlite_transaction_status", {});
    const activeStatus2 = await callMcp("sqlite_transaction_status", {});
    expect(activeStatus1.payload).toMatchObject({
      success: true,
      status: "active",
      active: true,
    });
    expect(activeStatus2.payload).toMatchObject({
      success: true,
      status: "active",
      active: true,
    });

    // Double-begin returns structured TRANSACTION_CONFLICT domain error without dropping transaction
    const doubleBegin = await callMcp("sqlite_transaction_begin", {
      mode: "immediate",
    });
    expect(doubleBegin.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_CONFLICT",
      category: "query",
      recoverable: false,
    });
    expect(typeof doubleBegin.payload["suggestion"]).toBe("string");

    const stillActive = await callMcp("sqlite_transaction_status", {});
    expect(stillActive.payload).toMatchObject({
      success: true,
      status: "active",
      active: true,
    });

    await callMcp("sqlite_transaction_rollback", {});

    // Explicit modes and aliases over MCP
    for (const [args, expectedMode] of [
      [{ mode: "deferred" }, "deferred"],
      [{ mode: "immediate" }, "immediate"],
      [{ mode: "exclusive" }, "exclusive"],
      [{ type: ' "IMMEDIATE" ' }, "immediate"],
      [{ isolation_level: "exclusive" }, "exclusive"],
      [{ mode: null }, "deferred"],
    ] as const) {
      const res = await callMcp("sqlite_transaction_begin", { ...args });
      expect(res.raw.isError).toBeUndefined();
      expect(res.payload).toMatchObject({
        success: true,
        mode: expectedMode,
      });
      await callMcp("sqlite_transaction_rollback", {});
    }

    // Invalid mode and unknown keys return structured VALIDATION_ERROR (not raw -32602)
    const invalidMode = await callMcp("sqlite_transaction_begin", {
      mode: "serializable",
    });
    expect(invalidMode.raw.isError).toBe(true);
    expect(invalidMode.payload).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    const unknownBeginKey = await callMcp("sqlite_transaction_begin", {
      mode: "deferred",
      extraFlag: true,
    });
    expect(unknownBeginKey.raw.isError).toBe(true);
    expect(unknownBeginKey.payload).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    const unknownStatusKey = await callMcp("sqlite_transaction_status", {
      active: true,
    });
    expect(unknownStatusKey.raw.isError).toBe(true);
    expect(unknownStatusKey.payload).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    const finalStatus = await callMcp("sqlite_transaction_status", {});
    expect(finalStatus.payload).toMatchObject({
      success: true,
      status: "none",
      active: false,
    });
  });

  it("should never leak sentinel symbols and should reject cycles, sparse arrays, and own constructor/prototype keys", async () => {
    const cyclicObj: Record<string, unknown> = { mode: "deferred" };
    cyclicObj["self"] = cyclicObj;
    const cyclicArr: unknown[] = [];
    cyclicArr.push(cyclicArr);
    const sparseArr: unknown[] = new Array(2);
    sparseArr[1] = "immediate";
    const nonEnumCtor = Object.defineProperty({}, "constructor", {
      value: {},
      enumerable: false,
    });
    const nonEnumProto = Object.defineProperty({}, "prototype", {
      value: {},
      enumerable: false,
    });

    const sentinelCases: unknown[] = [
      new Date(),
      null,
      Symbol("bad"),
      { [Symbol("s")]: 1 },
      JSON.parse('{"__proto__":{}}'),
      { constructor: {} },
      { prototype: {} },
      nonEnumCtor,
      nonEnumProto,
      cyclicObj,
      cyclicArr,
      sparseArr,
      new Map<unknown, unknown>([["constructor", {}]]),
      new Map<unknown, unknown>([["prototype", {}]]),
    ];

    for (const bad of sentinelCases) {
      const beginDirect = BeginTransactionValidationSchema.safeParse(bad);
      expect(beginDirect.success).toBe(false);
      if (!beginDirect.success) {
        expect(beginDirect.error.message).not.toMatch(/received symbol/i);
      }

      const statusDirect = StatusTransactionValidationSchema.safeParse(bad);
      expect(statusDirect.success).toBe(false);
      if (!statusDirect.success) {
        expect(statusDirect.error.message).not.toMatch(/received symbol/i);
      }

      const beginHandlerRes = (await directTools.get(
        "sqlite_transaction_begin",
      )?.(bad)) as Record<string, unknown>;
      expect(beginHandlerRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(String(beginHandlerRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );

      const statusHandlerRes = (await directTools.get(
        "sqlite_transaction_status",
      )?.(bad)) as Record<string, unknown>;
      expect(statusHandlerRes).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(String(statusHandlerRes["error"] ?? "")).not.toMatch(
        /received symbol/i,
      );
    }

    // Code Mode schemas must also reject cycles, sparse arrays, and forbidden own keys without leaking symbols
    const codeModeBadCases: unknown[] = [
      new Date(),
      cyclicObj,
      cyclicArr,
      sparseArr,
      { constructor: {} },
      { prototype: {} },
      nonEnumCtor,
      nonEnumProto,
      new Map<unknown, unknown>([["constructor", {}]]),
      new Map<unknown, unknown>([["prototype", {}]]),
    ];

    for (const bad of codeModeBadCases) {
      const beginCm = BeginTransactionCodeModeValidationSchema.safeParse(bad);
      expect(beginCm.success).toBe(false);
      if (!beginCm.success) {
        expect(beginCm.error.message).not.toMatch(/received symbol/i);
      }

      const statusCm = StatusTransactionCodeModeValidationSchema.safeParse(bad);
      expect(statusCm.success).toBe(false);
      if (!statusCm.success) {
        expect(statusCm.error.message).not.toMatch(/received symbol/i);
      }
    }

    // Blank canonical override in Direct MCP must not fall back to alias
    const blankSpaceOverride = (await directTools.get(
      "sqlite_transaction_begin",
    )?.({ mode: "   ", type: "exclusive" })) as Record<string, unknown>;
    expect(blankSpaceOverride).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
  });
});
