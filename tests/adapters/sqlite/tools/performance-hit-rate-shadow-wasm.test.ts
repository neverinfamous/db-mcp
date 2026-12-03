/**
 * WASM vs Native Parity Regression Test for `sqlite_index_hit_rate`
 *
 * Ensures virtual-table shadow tables (e.g. FTS5 backing tables seeded in a
 * Native SQLite database) are excluded when `excludeSystemIndexes: true` (or
 * aliases) even on the WASM (`sql.js`) backend where FTS5 is not compiled in
 * and `pragma_table_list` reports shadow tables as `type = 'table'`.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, it, expect, afterEach } from "vitest";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import { NativeSqliteAdapter } from "../../../../src/adapters/sqlite-native/native-sqlite-adapter.js";
import { SqliteAdapter } from "../../../../src/adapters/sqlite/sqlite-adapter.js";
import { PerformanceIndexHitRateOutputSchema } from "../../../../src/adapters/sqlite/schemas/performance.js";
import { clearToolScopes } from "../../../../src/auth/scopes/enforcement.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";
import { applyErrorPatch } from "../../../../src/server/patches.js";
import { isRecord } from "../../../../src/utils/type-guards.js";
import type { RequestContext } from "../../../../src/types/index.js";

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

async function seedDatabaseWithFtsShadowTables(dbPath: string): Promise<void> {
  const nativeAdapter = new NativeSqliteAdapter();
  await nativeAdapter.connect({ type: "sqlite", connectionString: dbPath });
  try {
    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE sales (id INTEGER PRIMARY KEY, price REAL)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE INDEX idx_sales_price ON sales(price)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO sales VALUES (1, 10.0), (2, 20.0)",
    );

    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE audit_fts_logs (id INTEGER PRIMARY KEY, msg TEXT)",
    );
    await nativeAdapter.executeWriteQuery(
      "CREATE INDEX idx_audit_fts_msg ON audit_fts_logs(msg)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO audit_fts_logs VALUES (1, 'ok')",
    );

    await nativeAdapter.executeWriteQuery(
      "CREATE TABLE wor_metrics (k TEXT PRIMARY KEY, v INTEGER) WITHOUT ROWID",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO wor_metrics VALUES ('hits', 42)",
    );

    await nativeAdapter.executeWriteQuery(
      "CREATE VIRTUAL TABLE docs_fts USING fts5(title, body)",
    );
    await nativeAdapter.executeWriteQuery(
      "INSERT INTO docs_fts (title, body) VALUES ('sqlite guide', 'wal mode indexing')",
    );

    await nativeAdapter.executeWriteQuery(
      'CREATE VIRTUAL TABLE "weird "" fts name" USING fts5(body)',
    );
    await nativeAdapter.executeWriteQuery(
      'INSERT INTO "weird "" fts name" (body) VALUES (\'quoted virtual table\')',
    );

    await nativeAdapter.executeWriteQuery("ANALYZE");
  } finally {
    await nativeAdapter.disconnect();
  }
}

describe("sqlite_index_hit_rate WASM FTS5 shadow table exclusion", () => {
  afterEach(() => {
    clearToolScopes();
  });

  it("excludes FTS5 shadow tables on WASM backend across direct aliases, targeted shadow tables, and Code Mode", async () => {
    const tmpDir = mkdtempSync(path.join(tmpdir(), `db-mcp-hitrate-${randomUUID()}-`));
    const dbPath = path.join(tmpDir, "shadow-parity.db");

    try {
      await seedDatabaseWithFtsShadowTables(dbPath);

      const wasmAdapter = new SqliteAdapter();
      await wasmAdapter.connect({ type: "sqlite", connectionString: dbPath });
      try {
        const server = new McpServer({
          name: "wasm-hitrate-parity",
          version: "1.0.0",
        });
        applyErrorPatch(server);
        wasmAdapter.registerTools(server, {
          raw: "performance,-codemode",
          rules: [{ type: "exclude", target: "codemode", isGroup: true }],
          enabledGroups: new Set(["performance"]),
          excludedTools: new Set(),
          includedTools: new Set(),
        });

        const client = new Client({
          name: "wasm-hitrate-client",
          version: "1.0.0",
        });
        const [ct, st] = InMemoryTransport.createLinkedPair();
        await Promise.all([server.connect(st), client.connect(ct)]);

        try {
          const defaultParsed = PerformanceIndexHitRateOutputSchema.parse(
            extractToolPayload(
              await client.callTool({
                name: "sqlite_index_hit_rate",
                arguments: {},
              }),
            ),
          );
          expect(defaultParsed.success).toBe(true);
          expect(
            (defaultParsed.hitRates ?? []).some(
              (r) =>
                typeof r.table === "string" &&
                (r.table.startsWith("docs_fts_") ||
                  r.table.startsWith('weird " fts name_')),
            ),
          ).toBe(true);

          for (const args of [
            { excludeSystemIndexes: true },
            { excludeSystem: true },
            { includeSystemIndexes: false },
            { includeSystem: false },
          ]) {
            const filtered = PerformanceIndexHitRateOutputSchema.parse(
              extractToolPayload(
                await client.callTool({
                  name: "sqlite_index_hit_rate",
                  arguments: args,
                }),
              ),
            );
            expect(filtered.success).toBe(true);
            const rates = filtered.hitRates ?? [];
            const indexNames = rates.map((r) => r.index);
            const tableNames = rates.map((r) => r.table);

            expect(indexNames).toContain("idx_sales_price");
            expect(indexNames).toContain("idx_audit_fts_msg");
            expect(tableNames).toContain("wor_metrics");
            expect(
              rates.some(
                (r) =>
                  r.index === null ||
                  (typeof r.index === "string" &&
                    r.index.startsWith("sqlite_autoindex_")) ||
                  (typeof r.table === "string" &&
                    (r.table.startsWith("docs_fts_") ||
                      r.table.startsWith('weird " fts name_'))),
              ),
            ).toBe(false);
          }

          for (const shadowTable of ["docs_fts_idx", 'weird " fts name_config']) {
            const targeted = PerformanceIndexHitRateOutputSchema.parse(
              extractToolPayload(
                await client.callTool({
                  name: "sqlite_index_hit_rate",
                  arguments: { table: shadowTable, excludeSystemIndexes: true },
                }),
              ),
            );
            expect(targeted.success).toBe(true);
            expect(targeted.hitRates).toEqual([]);
          }

          const cmContext: RequestContext = {
            timestamp: new Date(),
            requestId: "wasm-shadow-cm-test",
            isCodeMode: true,
          };
          const api = createSqliteApi(
            wasmAdapter.getToolDefinitions(),
            cmContext,
          );
          const cmIndexHitRate = api.performance["indexHitRate"];
          expect(cmIndexHitRate).toBeDefined();
          const cmFiltered = PerformanceIndexHitRateOutputSchema.parse(
            await cmIndexHitRate?.(true),
          );
          expect(cmFiltered.success).toBe(true);
          expect(
            (cmFiltered.hitRates ?? []).some(
              (r) =>
                typeof r.table === "string" &&
                (r.table.startsWith("docs_fts_") ||
                  r.table.startsWith('weird " fts name_')),
            ),
          ).toBe(false);
        } finally {
          await client.close();
          await server.close();
        }
      } finally {
        await wasmAdapter.disconnect();
      }
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
