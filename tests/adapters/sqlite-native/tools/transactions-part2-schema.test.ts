/**
 * Transactions Part 2 MCP Contract, Dual-Schema & Code Mode Tests
 *
 * End-to-end MCP protocol (`McpServer` + `InMemoryTransport` + `applyErrorPatch`),
 * Code Mode normalization, schema-cache invalidation, and dual-schema strictness
 * tests for `sqlite_transaction_commit` and `sqlite_transaction_rollback`:
 * - Pure top-level `.strict()` registration schemas (`additionalProperties: false`,
 *   empty `properties`, omitted `required` in `tools/list`)
 * - OutputSchema parity (`TransactionCommitOutputSchema`, `TransactionRollbackOutputSchema`)
 * - Pre-parse + validation idempotency and zero-arg collection unwrapping
 * - Non-plain JS object, symbol-key, extra-property container, `__proto__` key,
 *   and `{ extra: undefined }` rejection across MCP, direct handler, and Code Mode
 * - Domain error handling: no active tx (`TRANSACTION_NOT_ACTIVE`), double commit,
 *   double rollback, commit-after-rollback, deferred FK commit failure (`CONSTRAINT_VIOLATION`
 *   preserving active transaction), and disconnected adapter (`DB_NOT_CONNECTED`)
 * - DDL commit & DDL rollback schema cache invalidation and `schemaChanged` emission
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  StatusTransactionCodeModeValidationSchema,
  StatusTransactionSchema,
  StatusTransactionValidationSchema,
} from "../../../../src/adapters/sqlite-native/tools/transaction-schemas.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import {
  TransactionCommitOutputSchema,
  TransactionRollbackOutputSchema,
} from "../../../../src/adapters/sqlite/schemas/native.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import type { RequestContext } from "../../../../src/types/index.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

class CustomTransactionParam {
  extra = true;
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

describe("Transactions Part 2 (Commit & Rollback MCP Contract, Dual Schemas & Code Mode)", () => {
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
      "CREATE TABLE tx_part2_audit (id INTEGER PRIMARY KEY, label TEXT NOT NULL) STRICT",
    );

    mockContext = {
      requestId: "test-req-tx-part2",
      timestamp: new Date(),
    };
    directTools = new Map();
    for (const def of adapter.getToolDefinitions()) {
      directTools.set(def.name, (p) => def.handler(p, mockContext));
    }

    mcpServer = new McpServer({ name: "test-tx-part2", version: "1.0.0" });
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

  it("should export strict tools/list schemas with additionalProperties: false for commit and rollback", async () => {
    expect(StatusTransactionSchema._zod.def.type).toBe("object");

    const jsonSchema = z.toJSONSchema(StatusTransactionSchema, { io: "input" });
    expect(jsonSchema.type).toBe("object");
    expect(jsonSchema.additionalProperties).toBe(false);
    expect(jsonSchema.properties).toEqual({});
    expect(jsonSchema.required).toBeUndefined();

    const listed = await client.listTools();
    for (const toolName of [
      "sqlite_transaction_commit",
      "sqlite_transaction_rollback",
    ]) {
      const tool = listed.tools.find((t) => t.name === toolName);
      expect(tool).toBeDefined();
      expect(tool?.inputSchema.type).toBe("object");
      expect(tool?.inputSchema.additionalProperties).toBe(false);
      expect(tool?.inputSchema.properties).toEqual({});
      expect(tool?.inputSchema.required).toBeUndefined();
    }
  });

  it("should preserve pre-parse + validation idempotency and zero-arg collection unwrapping", () => {
    const preParsed = StatusTransactionSchema.parse({});
    expect(StatusTransactionValidationSchema.parse(preParsed)).toEqual({});
    expect(StatusTransactionCodeModeValidationSchema.parse(preParsed)).toEqual(
      {},
    );

    const directValidInputs: unknown[] = [
      undefined,
      {},
      Object.create(null),
    ];
    for (const input of directValidInputs) {
      expect(StatusTransactionValidationSchema.parse(input)).toEqual({});
    }

    const codeModeContainerInputs: unknown[] = [
      [],
      [undefined],
      [null],
      [{}],
      [undefined, null, {}, new Map(), new Set()],
      new Map(),
      new Set(),
    ];

    for (const input of codeModeContainerInputs) {
      expect(StatusTransactionValidationSchema.safeParse(input).success).toBe(
        false,
      );
      expect(StatusTransactionCodeModeValidationSchema.parse(input)).toEqual(
        {},
      );
    }
  });

  it("should execute MCP commit/rollback happy paths and domain errors without unhandled throws", async () => {
    // 1. Verify inactive initial status
    const initialStatus = await callMcp("sqlite_transaction_status", {});
    expect(initialStatus.payload).toMatchObject({
      success: true,
      status: "none",
      active: false,
    });

    // 2. Commit with no active transaction -> structured TRANSACTION_NOT_ACTIVE error
    const noTxCommit = await callMcp("sqlite_transaction_commit", {});
    expect(noTxCommit.raw.isError).toBeUndefined();
    expect(noTxCommit.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_NOT_ACTIVE",
      category: "query",
      recoverable: false,
    });
    expect(typeof noTxCommit.payload["suggestion"]).toBe("string");
    expect(TransactionCommitOutputSchema.safeParse(noTxCommit.payload).success).toBe(
      true,
    );

    // 3. Rollback with no active transaction -> structured TRANSACTION_NOT_ACTIVE error
    const noTxRollback = await callMcp("sqlite_transaction_rollback", {});
    expect(noTxRollback.raw.isError).toBeUndefined();
    expect(noTxRollback.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_NOT_ACTIVE",
      category: "query",
      recoverable: false,
    });
    expect(
      TransactionRollbackOutputSchema.safeParse(noTxRollback.payload).success,
    ).toBe(true);

    // 4. Begin deferred -> write -> commit -> double-commit error -> status inactive
    const beginDeferred = await callMcp("sqlite_transaction_begin", {
      mode: "deferred",
    });
    expect(beginDeferred.raw.isError).toBeUndefined();
    expect(beginDeferred.payload).toMatchObject({
      success: true,
      mode: "deferred",
    });

    await adapter.executeWriteQuery(
      "INSERT INTO tx_part2_audit (id, label) VALUES (1, 'committed')",
    );
    expect(adapter.getDatabase().inTransaction).toBe(true);

    const commitRes = await callMcp("sqlite_transaction_commit", {});
    expect(commitRes.raw.isError).toBeUndefined();
    expect(commitRes.payload).toMatchObject({
      success: true,
      message: "Transaction committed",
    });
    expect(TransactionCommitOutputSchema.safeParse(commitRes.payload).success).toBe(
      true,
    );
    expect(adapter.getDatabase().inTransaction).toBe(false);

    const committedRows = await adapter.executeReadQuery(
      "SELECT label FROM tx_part2_audit WHERE id = 1",
    );
    expect(committedRows.rows).toEqual([{ label: "committed" }]);

    const doubleCommit = await callMcp("sqlite_transaction_commit", {});
    expect(doubleCommit.raw.isError).toBeUndefined();
    expect(doubleCommit.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_NOT_ACTIVE",
      category: "query",
      recoverable: false,
    });

    const postCommitStatus = await callMcp("sqlite_transaction_status", {});
    expect(postCommitStatus.payload).toMatchObject({
      success: true,
      status: "none",
      active: false,
    });

    // 5. Begin immediate -> write -> rollback -> commit-after-rollback & double-rollback errors -> status inactive
    const beginImmediate = await callMcp("sqlite_transaction_begin", {
      mode: "immediate",
    });
    expect(beginImmediate.payload).toMatchObject({
      success: true,
      mode: "immediate",
    });

    await adapter.executeWriteQuery(
      "INSERT INTO tx_part2_audit (id, label) VALUES (2, 'rolled_back')",
    );
    expect(adapter.getDatabase().inTransaction).toBe(true);

    const rollbackRes = await callMcp("sqlite_transaction_rollback", {});
    expect(rollbackRes.raw.isError).toBeUndefined();
    expect(rollbackRes.payload).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });
    expect(
      TransactionRollbackOutputSchema.safeParse(rollbackRes.payload).success,
    ).toBe(true);
    expect(adapter.getDatabase().inTransaction).toBe(false);

    const rolledBackRows = await adapter.executeReadQuery(
      "SELECT label FROM tx_part2_audit WHERE id = 2",
    );
    expect(rolledBackRows.rows).toEqual([]);

    const commitAfterRollback = await callMcp("sqlite_transaction_commit", {});
    expect(commitAfterRollback.raw.isError).toBeUndefined();
    expect(commitAfterRollback.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_NOT_ACTIVE",
      category: "query",
      recoverable: false,
    });

    const doubleRollback = await callMcp("sqlite_transaction_rollback", {});
    expect(doubleRollback.raw.isError).toBeUndefined();
    expect(doubleRollback.payload).toMatchObject({
      success: false,
      code: "TRANSACTION_NOT_ACTIVE",
      category: "query",
      recoverable: false,
    });

    // 6. Unknown keys via MCP return structured VALIDATION_ERROR (not raw -32602)
    for (const toolName of [
      "sqlite_transaction_commit",
      "sqlite_transaction_rollback",
    ]) {
      const unknownKeyRes = await callMcp(toolName, { extra: 1 });
      expect(unknownKeyRes.raw.isError).toBe(true);
      expect(unknownKeyRes.payload).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
    }

    const finalStatus = await callMcp("sqlite_transaction_status", {});
    expect(finalStatus.payload).toMatchObject({
      success: true,
      status: "none",
      active: false,
    });
  });

  it("should reject non-plain JS objects, extra keys (including undefined/__proto__/Symbol), and dirty containers via direct & Code Mode", async () => {
    const api = createSqliteApi(adapter.getToolDefinitions(), mockContext);
    const callCodeMode = async (
      methodName: string,
      ...args: unknown[]
    ): Promise<Record<string, unknown>> => {
      const fn = api.transactions[methodName];
      if (!fn) {
        throw new Error(`Missing Code Mode method: ${methodName}`);
      }
      const res = await fn(...args);
      if (!isRecord(res)) {
        throw new Error(`Expected object response from ${methodName}`);
      }
      return res;
    };

    const arrayWithExtra = Object.assign([], { extra: true });
    const nonEmptyArrayWithExtra = Object.assign([{}], { extra: true });
    const setWithExtra = Object.assign(new Set(), { extra: true });
    const mapWithExtra = Object.assign(new Map(), { extra: true });
    const objWithSymbol = Object.assign({}, { [Symbol("extra")]: 1 });
    const mapWithProto = new Map<unknown, unknown>([["__proto__", {}]]);
    const mapWithUndefined = new Map<unknown, unknown>([["extra", undefined]]);

    const invalidInputs: unknown[] = [
      null,
      123,
      "commit",
      true,
      { extra: true },
      { extra: undefined },
      objWithSymbol,
      [{ extra: true }],
      [{ extra: undefined }],
      arrayWithExtra,
      nonEmptyArrayWithExtra,
      setWithExtra,
      mapWithExtra,
      mapWithProto,
      mapWithUndefined,
      [mapWithProto],
      [mapWithUndefined],
      [1],
      new Set([1]),
      new Map<unknown, unknown>([[Symbol("extra"), 1]]),
      new Map<unknown, unknown>([[{ a: 1 }, "v"]]),
      new Date(),
      /commit/,
      new Uint8Array([1, 2, 3]),
      new Uint8Array(0),
      new Int32Array([1]),
      new DataView(new ArrayBuffer(4)),
      Buffer.from("rollback"),
      new ArrayBuffer(8),
      new SharedArrayBuffer(8),
      new CustomTransactionParam(),
      new EmptyCustomClass(),
      new Error("boom"),
      new URL("https://example.com"),
      [new Date()],
      [new EmptyCustomClass()],
      new Set([new EmptyCustomClass()]),
      new Map<unknown, unknown>([["a", new Date()]]),
    ];

    const commitHandler = directTools.get("sqlite_transaction_commit");
    const rollbackHandler = directTools.get("sqlite_transaction_rollback");
    if (!commitHandler || !rollbackHandler) {
      throw new Error("Transaction handlers not registered");
    }

    for (const bad of invalidInputs) {
      expect(StatusTransactionValidationSchema.safeParse(bad).success).toBe(
        false,
      );

      expect(await commitHandler(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });
      expect(await rollbackHandler(bad)).toMatchObject({
        success: false,
        code: "VALIDATION_ERROR",
        category: "validation",
      });

      // Code Mode validates null as zero-arg convenience while rejecting all other invalid shapes
      if (bad !== null) {
        for (const cmMethod of [
          "commit",
          "transactionCommit",
          "rollback",
          "abort",
          "transactionRollback",
        ]) {
          expect(await callCodeMode(cmMethod, bad)).toMatchObject({
            success: false,
            code: "VALIDATION_ERROR",
            category: "validation",
          });
        }
      }
    }

    // Multi-arg Code Mode rejection for extra keys / undefined values / dirty containers
    expect(
      await callCodeMode("commit", {}, { extra: undefined }),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callCodeMode("rollback", undefined, mapWithProto),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });
    expect(
      await callCodeMode("abort", {}, new EmptyCustomClass()),
    ).toMatchObject({
      success: false,
      code: "VALIDATION_ERROR",
      category: "validation",
    });

    // Code Mode happy zero-arg aliases & container unwrapping
    expect(await callCodeMode("begin", "deferred")).toMatchObject({
      success: true,
      mode: "deferred",
    });
    expect(await callCodeMode("commit")).toMatchObject({
      success: true,
      message: "Transaction committed",
    });

    expect(await callCodeMode("begin", "immediate")).toMatchObject({
      success: true,
      mode: "immediate",
    });
    expect(await callCodeMode("transactionCommit", null)).toMatchObject({
      success: true,
      message: "Transaction committed",
    });

    expect(await callCodeMode("begin", "deferred")).toMatchObject({
      success: true,
    });
    expect(await callCodeMode("rollback", [])).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });

    expect(await callCodeMode("begin", "deferred")).toMatchObject({
      success: true,
    });
    expect(await callCodeMode("abort", new Map())).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });

    expect(await callCodeMode("begin", "deferred")).toMatchObject({
      success: true,
    });
    expect(
      await callCodeMode("transactionRollback", undefined, new Set()),
    ).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });
  });

  it("should handle deferred FK commit failure without clearing active transaction or emitting schemaChanged, and handle disconnected DB", async () => {
    await adapter.executeWriteQuery(
      "CREATE TABLE tx_fk_parent (id INTEGER PRIMARY KEY) STRICT",
    );
    await adapter.executeWriteQuery(
      "CREATE TABLE tx_fk_child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES tx_fk_parent(id)) STRICT",
    );

    let schemaChangedCount = 0;
    adapter.on("schemaChanged", () => {
      schemaChangedCount += 1;
    });

    await callMcp("sqlite_transaction_begin", { mode: "immediate" });
    await adapter.executeWriteQuery("PRAGMA defer_foreign_keys = ON");
    await adapter.executeWriteQuery(
      "INSERT INTO tx_fk_child (id, parent_id) VALUES (1, 999)",
    );

    const fkCommitFail = await callMcp("sqlite_transaction_commit", {});
    expect(fkCommitFail.raw.isError).toBeUndefined();
    expect(fkCommitFail.payload).toMatchObject({
      success: false,
      code: "CONSTRAINT_VIOLATION",
      category: "query",
    });
    expect(adapter.getDatabase().inTransaction).toBe(true);
    expect(schemaChangedCount).toBe(0);

    const recoveryRollback = await callMcp("sqlite_transaction_rollback", {});
    expect(recoveryRollback.raw.isError).toBeUndefined();
    expect(recoveryRollback.payload).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });
    expect(adapter.getDatabase().inTransaction).toBe(false);
    expect(schemaChangedCount).toBe(1);

    // Disconnected adapter error handling
    const disconnected = new NativeSqliteAdapter();
    const disconnectedTools = new Map(
      disconnected.getToolDefinitions().map((d) => [d.name, d.handler]),
    );
    const dcCommit = disconnectedTools.get("sqlite_transaction_commit");
    const dcRollback = disconnectedTools.get("sqlite_transaction_rollback");
    if (!dcCommit || !dcRollback) {
      throw new Error("Missing disconnected handlers");
    }

    expect(await dcCommit({}, mockContext)).toMatchObject({
      success: false,
      code: "DB_NOT_CONNECTED",
      category: "connection",
    });
    expect(await dcRollback({}, mockContext)).toMatchObject({
      success: false,
      code: "DB_NOT_CONNECTED",
      category: "connection",
    });
  });

  it("should invalidate schema cache and emit schemaChanged on DDL commit and DDL rollback", async () => {
    let schemaChangedCount = 0;
    adapter.on("schemaChanged", () => {
      schemaChangedCount += 1;
    });

    // Warm schema cache
    const initialTables = await adapter.listTables();
    expect(initialTables.some((t) => t.name === "tx_ddl_commit")).toBe(false);

    // DDL inside committed transaction
    await callMcp("sqlite_transaction_begin", { mode: "immediate" });
    await adapter.executeWriteQuery(
      "CREATE TABLE tx_ddl_commit (id INTEGER PRIMARY KEY) STRICT",
    );
    const countAfterCreate = schemaChangedCount;

    const commitRes = await callMcp("sqlite_transaction_commit", {});
    expect(commitRes.payload).toMatchObject({
      success: true,
      message: "Transaction committed",
    });
    expect(schemaChangedCount).toBe(countAfterCreate + 1);

    const tablesAfterCommit = await adapter.listTables();
    expect(tablesAfterCommit.some((t) => t.name === "tx_ddl_commit")).toBe(
      true,
    );

    // DDL inside rolled-back transaction
    await callMcp("sqlite_transaction_begin", { mode: "immediate" });
    await adapter.executeWriteQuery(
      "CREATE TABLE tx_ddl_rollback (id INTEGER PRIMARY KEY) STRICT",
    );
    // Re-warm cache with uncommitted DDL visible inside tx
    const tablesMidTx = await adapter.listTables();
    expect(tablesMidTx.some((t) => t.name === "tx_ddl_rollback")).toBe(true);
    const countBeforeRollback = schemaChangedCount;

    const rollbackRes = await callMcp("sqlite_transaction_rollback", {});
    expect(rollbackRes.payload).toMatchObject({
      success: true,
      message: "Transaction rolled back",
    });
    expect(schemaChangedCount).toBe(countBeforeRollback + 1);

    const tablesAfterRollback = await adapter.listTables();
    expect(tablesAfterRollback.some((t) => t.name === "tx_ddl_rollback")).toBe(
      false,
    );
  });
});
