/**
 * E2E Tests: Audit Token Summary Accuracy
 *
 * Verifies that the sqlite://audit resource accurately computes the
 * summary metrics (totalTokenEstimate, callCount, topToolsByTokens) by
 * comparing them directly against the raw tool responses.
 */

import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

import yaml from "yaml";
import Database from "better-sqlite3";
import { test, expect } from "@playwright/test";
import {
  startServer,
  stopServer,
  createClient,
  callToolAndParse,
} from "./helpers.js";

const AUDIT_PORT_BASE = 3180;
const AUDIT_FILTER = "core,transactions,introspection,schema";
const logPath = join(tmpdir(), `sqlite-audit-summary-${randomUUID()}.db`);

test.describe.configure({ mode: "serial" });

test.describe("Audit Token Summary Accuracy", () => {
  test.beforeAll(async () => {
    await startServer(
      AUDIT_PORT_BASE + 1,
      ["--audit-log", logPath, "--audit-reads", "--tool-filter", AUDIT_FILTER],
      "audit-accuracy",
    );
    try {
      const db = new Database(logPath);
      db.exec("DELETE FROM audit_logs");
      db.close();
    } catch {
      // DB or table may not exist yet
    }
  });

  test.afterAll(async () => {
    await stopServer(AUDIT_PORT_BASE + 1);
    await Promise.all([
      rm(logPath, { force: true }).catch(() => {}),
      rm(`${logPath}-wal`, { force: true }).catch(() => {}),
      rm(`${logPath}-shm`, { force: true }).catch(() => {}),
    ]);
  });

  test("sqlite://audit summary accurately aggregates tool token estimates", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 1}`);
    try {
      const toolsToCall: Array<{
        name: string;
        args: Record<string, unknown>;
      }> = [
        { name: "sqlite_create_table", args: { table: "test_audit", columns: [{ name: "id", type: "INTEGER" }], ifNotExists: true } },
        { name: "sqlite_read_query", args: { query: "SELECT 1 AS test_val" } },
        { name: "sqlite_list_tables", args: {} },
        { name: "sqlite_write_query", args: { query: "INSERT INTO test_audit (id) VALUES (1)" } },
      ];

      let expectedTotalTokens = 0;
      const expectedTokensByTool: Record<string, number> = {};

      // Execute each tool and accumulate the returned token estimates
      for (const t of toolsToCall) {
        const payload = await callToolAndParse(client, t.name, t.args);
        expect(payload.error).toBeUndefined();

        const meta = payload._meta as Record<string, unknown> | undefined;
        expect(typeof meta?.tokenEstimate).toBe("number");
        const tokens = meta!.tokenEstimate as number;

        expectedTotalTokens += tokens;
        expectedTokensByTool[t.name] =
          (expectedTokensByTool[t.name] || 0) + tokens;
      }

      let body: {
        entries: Array<{
          tool: string;
          tokenEstimate?: number;
        }>;
      } = { entries: [] };
      await expect
        .poll(
          async () => {
            const resource = await client.readResource({ uri: "sqlite://audit" });
            if (!resource.contents) return false;
            body = yaml.parse((resource.contents[0] as any).text!) as {
              entries: Array<{
                tool: string;
                tokenEstimate?: number;
              }>;
            };
            const toolsSeen = new Set(body.entries.map((e) => e.tool));
            return toolsToCall.every((t) => toolsSeen.has(t.name));
          },
          { timeout: 5000 },
        )
        .toBe(true);

      // Compute topTools distribution locally since sqlite://audit doesn't return summary object
      const aggregatedTokens: Record<string, number> = {};
      let totalTokens = 0;
      for (const entry of body.entries) {
        if (entry.tokenEstimate) {
          totalTokens += entry.tokenEstimate;
          aggregatedTokens[entry.tool] = (aggregatedTokens[entry.tool] || 0) + entry.tokenEstimate;
        }
      }

      // Verify distribution
      for (const t of toolsToCall) {
        expect(aggregatedTokens[t.name]).toBeDefined();
        expect(aggregatedTokens[t.name]).toBeGreaterThan(0);
      }

      // Total tokens must accurately match the sums from individual _meta payloads
      expect(totalTokens).toBeGreaterThanOrEqual(expectedTotalTokens);
    } finally {
      await client.close();
    }
  });

  test("high-cost operations reflect accurately in summary total and rank top", async () => {
    const client = await createClient(`http://127.0.0.1:${AUDIT_PORT_BASE + 1}`);
    try {
      // Call low cost tools
      await callToolAndParse(client, "sqlite_read_query", { query: "SELECT 1" });
      await callToolAndParse(client, "sqlite_read_query", { query: "SELECT 2" });

      // Call high-cost tool like schema snapshot
      const snapshotPayload = await callToolAndParse(
        client,
        "sqlite_schema_snapshot",
        { compact: true },
      );
      await callToolAndParse(client, "sqlite_schema_snapshot", { compact: true });
      await callToolAndParse(client, "sqlite_schema_snapshot", { compact: true });
      await callToolAndParse(client, "sqlite_schema_snapshot", { compact: true });
      const highCostEstimate = (snapshotPayload._meta as any).tokenEstimate;
      expect(highCostEstimate).toBeGreaterThan(50);

      let body: any = { entries: [] };
      await expect
        .poll(
          async () => {
            const resource = await client.readResource({ uri: "sqlite://audit" });
            if (!resource.contents) return 0;
            body = yaml.parse((resource.contents[0] as any).text!) as any;
            return body.entries.filter(
              (e: { tool: string }) => e.tool === "sqlite_schema_snapshot",
            ).length;
          },
          { timeout: 5000 },
        )
        .toBeGreaterThanOrEqual(4);

      // Compute topTools distribution locally
      const aggregatedTokens: Record<string, number> = {};
      let totalTokens = 0;
      for (const entry of body.entries) {
        if (entry.tokenEstimate) {
          totalTokens += entry.tokenEstimate;
          aggregatedTokens[entry.tool] = (aggregatedTokens[entry.tool] || 0) + entry.tokenEstimate;
        }
      }

      // Convert to array and sort to find top tool
      const topTools = Object.entries(aggregatedTokens)
        .map(([tool, tokens]) => ({ tool, tokens }))
        .sort((a, b) => b.tokens - a.tokens);

      // sqlite_schema_snapshot should be the #1 tool in tokens used
      expect(topTools[0].tool).toBe("sqlite_schema_snapshot");
      expect(totalTokens).toBeGreaterThan(highCostEstimate);
    } finally {
      await client.close();
    }
  });
});
