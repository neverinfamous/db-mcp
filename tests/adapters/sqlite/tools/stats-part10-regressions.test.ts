/**
 * Stats Part 10 Regression & Symbol-Input Shielding Tests
 *
 * Verifies:
 * - Quoted-empty `orderBy` (`'""'`, `'``'`, `'[]'`) paired with sort `direction`
 *   aliases (`direction`, `dir`, `sortOrder`, `orderDirection`) is rejected cleanly
 *   with `VALIDATION_ERROR` instead of merging into `'"" DESC'` and leaking
 *   `INVALID_IDENTIFIER` downstream on `sqlite_window_ntile` / `sqlite_stats_windowNtile`.
 * - Raw `Symbol` inputs (direct fields, array elements, `Set` singletons,
 *   `conditions` fields, and top-level payloads) never leak `"received symbol"`
 *   across registration, post-preprocess, or validation schemas for
 *   `WindowNtile` and `StatsSample`.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { McpServer } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { asSqliteAdapter } from "../../../../src/adapters/sqlite-native/adapter-capabilities.js";
import { createWindowNtileTool } from "../../../../src/adapters/sqlite/tools/stats/window/ntile.js";
import {
  WindowNtileCodeModePostPreprocessSchema,
  WindowNtileCodeModeValidationSchema,
  WindowNtileDirectPostPreprocessSchema,
  WindowNtileSchema,
  WindowNtileValidationSchema,
  preprocessWindowNtileDirectBase,
  preprocessWindowNtileInput,
} from "../../../../src/adapters/sqlite/schemas/stats/window-ntile.js";
import {
  StatsSampleCodeModePostPreprocessSchema,
  StatsSampleCodeModeValidationSchema,
  StatsSampleDirectPostPreprocessSchema,
  StatsSampleSchema,
  StatsSampleValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats/sample.js";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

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

function expectRejectedWithoutSymbolLeak(
  label: string,
  res: { success: boolean; error?: { issues: readonly { message: string }[] } },
): void {
  expect(res.success, `Expected ${label} to reject`).toBe(false);
  if (!res.success && res.error !== undefined) {
    const msg = res.error.issues.map((i) => i.message).join("; ");
    expect(msg, `${label} leaked 'received symbol'`).not.toMatch(
      /received symbol/i,
    );
  }
}

describe("Stats Part 10 Regressions & Symbol Shielding", () => {
  const sym = Symbol("bad");

  describe("WindowNtile quoted-empty orderBy with direction merge guard", () => {
    let adapter: TestAdapter;
    let mcpServer: McpServer;
    let client: Client;

    beforeEach(async () => {
      adapter = createTestAdapter();
      await adapter.connect({ type: "sqlite", connectionString: ":memory:" });
      await adapter.executeWriteQuery(
        "CREATE TABLE items (id INTEGER PRIMARY KEY, price REAL)",
      );
      await adapter.executeWriteQuery(
        "INSERT INTO items VALUES (1, 10.5), (2, 20.5)",
      );

      mcpServer = new McpServer({
        name: "test-stats-part10-reg",
        version: "1.0.0",
      });
      applyErrorPatch(mcpServer);
      adapter.registerTools(mcpServer, {
        raw: "stats,-codemode",
        rules: [{ type: "exclude", target: "codemode", isGroup: true }],
        enabledGroups: new Set(["stats"]),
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

    it("rejects quoted-empty orderBy paired with direction in schemas, Native MCP, and WASM handler with VALIDATION_ERROR", async () => {
      for (const blankOrder of ['""', "``", "[]"]) {
        for (const dirKey of [
          "direction",
          "dir",
          "sortOrder",
          "orderDirection",
        ] as const) {
          const payload = {
            table: "items",
            orderBy: blankOrder,
            [dirKey]: "DESC",
            buckets: 4,
          };

          const pre = preprocessWindowNtileDirectBase(payload);
          expect(isRecord(pre) ? pre["orderBy"] : undefined).toBe(blankOrder);

          const codeModePre = preprocessWindowNtileInput(payload);
          expect(
            isRecord(codeModePre) ? codeModePre["orderBy"] : undefined,
          ).toBe(blankOrder);

          expect(WindowNtileValidationSchema.safeParse(payload).success).toBe(
            false,
          );
        }
      }

      const mcpRes = extractToolPayload(
        await client.callTool({
          name: "sqlite_window_ntile",
          arguments: {
            table: "items",
            orderBy: '""',
            direction: "DESC",
            buckets: 4,
          },
        }),
      );
      expect(mcpRes["success"]).toBe(false);
      expect(mcpRes["code"]).toBe("VALIDATION_ERROR");

      const wasmTool = createWindowNtileTool(asSqliteAdapter(adapter));
      const wasmRes = await wasmTool.handler(
        { table: "items", orderBy: '""', direction: "DESC", buckets: 4 },
        { timestamp: new Date(), requestId: "reg-wasm-ntile" },
      );
      expect(isRecord(wasmRes) ? wasmRes["success"] : true).toBe(false);
      expect(isRecord(wasmRes) ? wasmRes["code"] : "").toBe(
        "VALIDATION_ERROR",
      );
    });
  });

  describe("Symbol-Input Shielding", () => {
    it("shields Symbol inputs across all WindowNtile schemas without leaking 'received symbol'", () => {
      const schemas = [
        ["WindowNtileSchema", WindowNtileSchema],
        [
          "WindowNtileDirectPostPreprocessSchema",
          WindowNtileDirectPostPreprocessSchema,
        ],
        ["WindowNtileValidationSchema", WindowNtileValidationSchema],
        [
          "WindowNtileCodeModePostPreprocessSchema",
          WindowNtileCodeModePostPreprocessSchema,
        ],
        [
          "WindowNtileCodeModeValidationSchema",
          WindowNtileCodeModeValidationSchema,
        ],
      ] as const;

      const payloads: readonly Record<string, unknown>[] = [
        { table: sym, orderBy: "price", buckets: 4 },
        { tableName: sym, orderBy: "price", buckets: 4 },
        { table: "products", orderBy: sym, buckets: 4 },
        { table: "products", order: sym, orderBy: "price", buckets: 4 },
        { table: "products", orderBy: "price", buckets: sym },
        { table: "products", orderBy: "price", numBuckets: sym, buckets: 4 },
        { table: "products", orderBy: "price", n: sym, buckets: 4 },
        { table: "products", orderBy: "price", buckets: 4, direction: sym },
        { table: "products", orderBy: "price", buckets: 4, dir: sym },
        { table: "products", orderBy: "price", buckets: 4, partitionBy: sym },
        { table: "products", orderBy: "price", buckets: 4, selectColumns: sym },
        {
          table: "products",
          orderBy: "price",
          buckets: 4,
          selectColumns: [sym],
        },
        { table: "products", orderBy: "price", buckets: 4, cols: [sym] },
        { table: "products", orderBy: "price", buckets: 4, limit: sym },
        { table: "products", orderBy: "price", buckets: 4, offset: sym },
        { table: "products", orderBy: "price", buckets: 4, schema: sym },
        { table: "products", orderBy: "price", buckets: 4, whereClause: sym },
        { table: "products", orderBy: "price", buckets: 4, conditions: sym },
        { table: "products", orderBy: "price", buckets: 4, conditions: [sym] },
        {
          table: "products",
          orderBy: "price",
          buckets: 4,
          conditions: [{ column: sym, operator: "=", value: 1 }],
        },
        {
          table: "products",
          orderBy: "price",
          buckets: 4,
          conditions: [{ column: "id", operator: "=", value: 1, isExpression: sym }],
        },
      ];

      for (const [name, schema] of schemas) {
        for (const payload of payloads) {
          expectRejectedWithoutSymbolLeak(name, schema.safeParse(payload));
        }
      }

      const codeModePostPayloads: readonly Record<string, unknown>[] = [
        { table: [sym], orderBy: "price", buckets: 4 },
        { table: new Set([sym]), orderBy: "price", buckets: 4 },
        { table: "products", orderBy: new Set([sym]), buckets: 4 },
        { table: "products", orderBy: "price", buckets: [sym] },
        { table: "products", orderBy: "price", buckets: 4, limit: new Set([sym]) },
        { table: "products", orderBy: "price", buckets: 4, offset: [sym] },
        {
          table: "products",
          orderBy: "price",
          buckets: 4,
          selectColumns: new Set([sym]),
        },
        {
          table: "products",
          orderBy: "price",
          buckets: 4,
          conditions: new Set([sym]),
        },
      ];
      for (const payload of codeModePostPayloads) {
        expectRejectedWithoutSymbolLeak(
          "WindowNtileCodeModePostPreprocessSchema (container)",
          WindowNtileCodeModePostPreprocessSchema.safeParse(payload),
        );
      }
    });

    it("shields Symbol inputs across all StatsSample schemas without leaking 'received symbol'", () => {
      const schemas = [
        ["StatsSampleSchema", StatsSampleSchema],
        [
          "StatsSampleDirectPostPreprocessSchema",
          StatsSampleDirectPostPreprocessSchema,
        ],
        ["StatsSampleValidationSchema", StatsSampleValidationSchema],
        [
          "StatsSampleCodeModePostPreprocessSchema",
          StatsSampleCodeModePostPreprocessSchema,
        ],
        [
          "StatsSampleCodeModeValidationSchema",
          StatsSampleCodeModeValidationSchema,
        ],
      ] as const;

      const payloads: readonly Record<string, unknown>[] = [
        { table: sym },
        { tableName: sym },
        { table: "orders", sampleSize: sym },
        { table: "orders", n: sym },
        { table: "orders", method: sym },
        { table: "orders", type: sym },
        { table: "orders", fraction: sym },
        { table: "orders", ratio: sym },
        { table: "orders", percentage: sym },
        { table: "orders", pct: sym },
        { table: "orders", strataColumn: sym },
        { table: "orders", column: sym },
        { table: "orders", column: [sym] },
        { table: "orders", seed: sym },
        { table: "orders", randomSeed: sym },
        { table: "orders", selectColumns: sym },
        { table: "orders", selectColumns: [sym] },
        { table: "orders", cols: [sym] },
        { table: "orders", schema: sym },
        { table: "orders", whereClause: sym },
        { table: "orders", conditions: sym },
        { table: "orders", conditions: [sym] },
        {
          table: "orders",
          conditions: [{ column: sym, operator: "=", value: 1 }],
        },
        {
          table: "orders",
          conditions: [{ column: "id", operator: "=", value: 1, isExpression: sym }],
        },
      ];

      for (const [name, schema] of schemas) {
        for (const payload of payloads) {
          expectRejectedWithoutSymbolLeak(name, schema.safeParse(payload));
        }
      }

      const codeModePostPayloads: readonly Record<string, unknown>[] = [
        { table: [sym] },
        { table: new Set([sym]) },
        { table: "orders", sampleSize: new Set([sym]) },
        { table: "orders", method: new Set([sym]) },
        { table: "orders", fraction: [sym] },
        { table: "orders", percentage: [sym] },
        { table: "orders", strataColumn: new Set([sym]) },
        { table: "orders", seed: new Set([sym]) },
        { table: "orders", selectColumns: new Set([sym]) },
        { table: "orders", conditions: new Set([sym]) },
      ];
      for (const payload of codeModePostPayloads) {
        expectRejectedWithoutSymbolLeak(
          "StatsSampleCodeModePostPreprocessSchema (container)",
          StatsSampleCodeModePostPreprocessSchema.safeParse(payload),
        );
      }
    });
  });
});
