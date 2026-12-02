/**
 * Stats Part 5 Regression Tests
 *
 * Covers regressions discovered during Part 5 verification:
 * - Symbol-input shielding across all `sqlite_stats_frequency` schemas
 *   (`FrequencySchema`, `FrequencyDirectPostPreprocessSchema`, `FrequencyValidationSchema`,
 *   `FrequencyPostPreprocessSchema`, `FrequencyCodeModeValidationSchema`) and
 *   all `sqlite_stats_summary` schemas (`SummaryStatsSchema`,
 *   `SummaryDirectPostPreprocessSchema`, `SummaryStatsValidationSchema`,
 *   `SummaryPostPreprocessSchema`, `SummaryStatsCodeModeValidationSchema`) without
 *   leaking `"received symbol"`
 * - Canonical `columns` (`[]`, `[123]`) and blank `schema` (`"   "`) precedence in Direct
 *   `sqlite_stats_summary` (`extractDirectSummaryDottedContext`) over `cols`/`db` aliases
 * - Native + WASM parity for `STRICT` tables with `ANY` columns (mixed numeric+text,
 *   all-NULL, and text-only) over `McpServer` + `InMemoryTransport`
 */

import { describe, it, expect, afterEach } from "vitest";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import {
  SqliteAdapter as SqliteAdapterClass,
  type SqliteAdapter as SqliteAdapterType,
} from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import type { RequestContext } from "../../../../src/types/index.js";
import {
  FrequencyCodeModeValidationSchema,
  FrequencyDirectPostPreprocessSchema,
  FrequencyPostPreprocessSchema,
  FrequencySchema,
  FrequencyValidationSchema,
  SummaryDirectPostPreprocessSchema,
  SummaryPostPreprocessSchema,
  SummaryStatsCodeModeValidationSchema,
  SummaryStatsSchema,
  SummaryStatsValidationSchema,
} from "../../../../src/adapters/sqlite/schemas/stats.js";
import { extractDirectSummaryDottedContext } from "../../../../src/adapters/sqlite/schemas/stats/summary-direct-preprocess.js";
import { isRecord } from "../../../../src/utils/type-guards.js";

type BackendKind = "native" | "wasm";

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

async function createBackendAdapter(
  backend: BackendKind,
): Promise<{ adapter: SqliteAdapterType; cleanup: () => Promise<void> }> {
  const adapter =
    backend === "native"
      ? (new NativeSqliteAdapter() as unknown as SqliteAdapterType)
      : new SqliteAdapterClass();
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

describe("Stats Part 5 Regressions", () => {
  it("shields Symbol inputs across Frequency schemas and Summary validation/registration schemas without leaking 'received symbol'", () => {
    const sym = Symbol("bad");
    const frequencySchemas = [
      FrequencySchema,
      FrequencyDirectPostPreprocessSchema,
      FrequencyValidationSchema,
      FrequencyPostPreprocessSchema,
      FrequencyCodeModeValidationSchema,
    ] as const;

    const frequencyPayloads: readonly Record<string, unknown>[] = [
      { table: sym, column: "category" },
      { tableName: sym, column: "category" },
      { table: "sales", column: sym },
      { table: "sales", columnName: sym },
      { table: "sales", column: "category", schema: sym },
      { table: "sales", column: "category", db: sym },
      { table: "sales", column: "category", whereClause: sym },
      { table: "sales", column: "category", limit: sym },
      { table: "sales", column: "category", n: sym },
      { table: "sales", column: "category", maxResults: sym },
      { table: "sales", column: "category", conditions: sym },
      {
        table: "sales",
        column: "category",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        column: "category",
        conditions: [
          { column: "id", operator: "=", value: 1, isExpression: sym },
        ],
      },
    ];

    for (const schema of frequencySchemas) {
      for (const payload of frequencyPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const summarySchemas = [
      SummaryStatsSchema,
      SummaryDirectPostPreprocessSchema,
      SummaryStatsValidationSchema,
      SummaryPostPreprocessSchema,
      SummaryStatsCodeModeValidationSchema,
    ] as const;
    const summaryPayloads: readonly Record<string, unknown>[] = [
      { table: sym },
      { table: [sym] },
      { table: new Set([sym]) },
      { tableName: sym },
      { table: "sales", schema: sym },
      { table: "sales", db: sym },
      { table: "sales", whereClause: sym },
      { table: "sales", columns: sym },
      { table: "sales", columns: [sym] },
      { table: "sales", columns: new Set([sym]) },
      { table: "sales", cols: [sym] },
      { table: "sales", conditions: sym },
      { table: "sales", conditions: [sym] },
      { table: "sales", conditions: new Set([sym]) },
      {
        table: "sales",
        conditions: [{ column: sym, operator: "=", value: 1 }],
      },
      {
        table: "sales",
        conditions: [
          { column: "id", operator: "=", value: 1, isExpression: sym },
        ],
      },
    ];
    for (const schema of summarySchemas) {
      for (const payload of summaryPayloads) {
        const res = schema.safeParse(payload);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    for (const topSym of [sym, [sym]] as const) {
      for (const schema of [
        FrequencyValidationSchema,
        FrequencyCodeModeValidationSchema,
        SummaryStatsValidationSchema,
        SummaryStatsCodeModeValidationSchema,
      ] as const) {
        const res = schema.safeParse(topSym);
        expect(res.success).toBe(false);
        if (!res.success) {
          expect(
            res.error.issues.map((i) => i.message).join("; "),
          ).not.toMatch(/received symbol/i);
        }
      }
    }

    const colShapeErr = SummaryPostPreprocessSchema.shape.columns.safeParse([
      sym,
    ]);
    expect(colShapeErr.success).toBe(false);
    if (!colShapeErr.success) {
      expect(
        colShapeErr.error.issues.map((i) => i.message).join("; "),
      ).not.toMatch(/received symbol/i);
    }
  });

  it("enforces canonical schema and columns precedence in extractDirectSummaryDottedContext", () => {
    expect(
      extractDirectSummaryDottedContext({
        schema: "   ",
        db: "temp",
        columns: ["sales.price"],
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: undefined,
      firstDottedCol: "sales.price",
    });

    expect(
      extractDirectSummaryDottedContext({
        columns: [],
        cols: ["sales.price"],
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: undefined,
      firstDottedCol: undefined,
    });

    expect(
      extractDirectSummaryDottedContext({
        columns: [123],
        cols: ["sales.price"],
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: undefined,
      firstDottedCol: undefined,
    });

    expect(
      extractDirectSummaryDottedContext({
        columns: null,
        cols: ["sales.price"],
        schema: null,
        alias: "temp",
      }),
    ).toEqual({
      hasTable: false,
      schemaHint: "temp",
      firstDottedCol: "sales.price",
    });
  });

  describe.each<BackendKind>(["native", "wasm"])(
    "Direct MCP + STRICT ANY parity (%s)",
    (backend) => {
      afterEach(() => {
        clearToolScopes();
      });

      it("rejects canonical empty/invalid columns with cols fallback and handles STRICT ANY columns over MCP", async () => {
        const { adapter, cleanup } = await createBackendAdapter(backend);
        const mcpServer = new McpServer({
          name: `reg-stats-p5-${backend}`,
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
        const client = new Client({
          name: `reg-client-${backend}`,
          version: "1.0.0",
        });
        await mcpServer.connect(serverTransport);
        await client.connect(clientTransport);

        try {
          await adapter.executeWriteQuery(`
            CREATE TABLE strict_any_p5 (
              id INTEGER PRIMARY KEY,
              mixed ANY,
              only_null ANY,
              only_text ANY
            ) STRICT
          `);
          await adapter.executeWriteQuery(`
            INSERT INTO strict_any_p5 (id, mixed, only_null, only_text) VALUES
              (1, 10, NULL, 'alpha'),
              (2, 'skip', NULL, 'beta'),
              (3, 30, NULL, 'alpha')
          `);

          const summaryDef = adapter
            .getToolDefinitions()
            .find((t) => t.name === "sqlite_stats_summary");
          expect(summaryDef).toBeDefined();
          if (summaryDef !== undefined) {
            const ctx: RequestContext = {
              timestamp: new Date(),
              requestId: `reg-direct-${backend}`,
            };
            for (const badPayload of [
              { columns: [], cols: ["strict_any_p5.id"] },
              { columns: [123], cols: ["strict_any_p5.id"] },
            ]) {
              const errRes = await summaryDef.handler(badPayload, ctx);
              expect(isRecord(errRes) && errRes["success"]).toBe(false);
              expect(isRecord(errRes) ? errRes["code"] : "").toBe(
                "VALIDATION_ERROR",
              );
            }
          }

          const strictAuto = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_summary",
              arguments: { table: "strict_any_p5" },
            }),
          );
          expect(strictAuto).toEqual({
            success: true,
            table: "strict_any_p5",
            summaries: [
              { column: "id", count: 3, avg: 2, min: 1, max: 3 },
              { column: "mixed", count: 2, avg: 20, min: 10, max: 30 },
              { column: "only_null", count: 0, avg: null, min: null, max: null },
            ],
          });

          const strictExplicit = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_summary",
              arguments: {
                table: "strict_any_p5",
                columns: ["mixed", "only_null", "only_text"],
              },
            }),
          );
          expect(strictExplicit).toEqual({
            success: true,
            table: "strict_any_p5",
            summaries: [
              { column: "mixed", count: 2, avg: 20, min: 10, max: 30 },
              { column: "only_null", count: 0, avg: null, min: null, max: null },
              { column: "only_text", error: "Not numeric" },
            ],
          });

          const strictFreq = extractToolPayload(
            await client.callTool({
              name: "sqlite_stats_frequency",
              arguments: { table: "strict_any_p5", column: "mixed" },
            }),
          );
          expect(strictFreq["success"]).toBe(true);
          expect(strictFreq["distinctValues"]).toBe(3);
          expect(strictFreq["distribution"]).toHaveLength(3);
        } finally {
          await client.close();
          await mcpServer.close();
          await cleanup();
        }
      });
    },
  );
});
