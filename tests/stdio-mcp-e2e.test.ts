/**
 * Stdio MCP E2E Integration Tests (Vitest)
 *
 * Migrated from standalone test-server/scripts/*.mjs scripts:
 * - Help resources + slim instructions under --tool-filter (test-help-resources.mjs)
 * - Deterministic stdio progress notifications & chunk streaming (test-progress.mjs)
 * - Stdio resource subscriptions & mutations (test-subscriptions-sdk.mjs / test-subscriptions-raw.mjs)
 */

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  CallToolResultSchema,
  ProgressNotificationSchema,
  ResourceUpdatedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const CLI_PATH = path.resolve(__dirname, "../dist/cli.js");
const SOURCE_DB_PATH = path.resolve(__dirname, "../data/test.db");

function buildCleanEnv(extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "DB_ENCRYPTION_KEY") {
      env[k] = v;
    }
  }
  if (extra) {
    Object.assign(env, extra);
  }
  return env;
}

async function createStdioClient(
  args: string[],
  envExtra?: Record<string, string>,
): Promise<{ client: Client; transport: StdioClientTransport }> {
  const transport = new StdioClientTransport({
    command: "node",
    args: [CLI_PATH, ...args],
    env: buildCleanEnv(envExtra),
    stderr: "pipe",
  });
  // Drain child stderr so OS pipe backpressure never blocks stdio logging/audit writes
  transport.stderr?.resume();
  const client = new Client(
    { name: "vitest-stdio-e2e", version: "1.0.0" },
    { capabilities: {} },
  );
  try {
    await client.connect(transport);
  } catch (err) {
    await transport.close().catch(() => {});
    throw err;
  }
  return { client, transport };
}

describe("Stdio MCP E2E Integration", { timeout: 60_000 }, () => {
  let tempDir: string;
  let tempDbPath: string;

  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      throw new Error(
        `CLI binary not found at ${CLI_PATH}. Did you run 'pnpm run build:js'?`,
      );
    }
    if (!fs.existsSync(SOURCE_DB_PATH)) {
      throw new Error(`Test database not found at ${SOURCE_DB_PATH}.`);
    }
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-mcp-stdio-e2e-"));
    tempDbPath = path.join(tempDir, "test.db");
    fs.copyFileSync(SOURCE_DB_PATH, tempDbPath);
  });

  afterAll(() => {
    if (tempDir && fs.existsSync(tempDir)) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  describe("Help Resources & Slim Instructions", () => {
    it("should return slim instructions (< 1000 chars) pointing to sqlite://help", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        ":memory:",
        "--log-level",
        "error",
      ]);
      try {
        const instructions = client.getInstructions() ?? "";
        expect(instructions.length).toBeGreaterThan(0);
        expect(instructions.length).toBeLessThan(1000);
        expect(instructions).toContain("sqlite://help");
        expect(instructions).not.toContain("Critical Gotchas");
      } finally {
        await client.close();
      }
    });

    it("should register only core help resources when --tool-filter core is set", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        ":memory:",
        "--tool-filter",
        "core",
        "--log-level",
        "error",
      ]);
      try {
        const { resources } = await client.listResources();
        const helpUris = resources
          .map((r) => r.uri)
          .filter((u) => u.startsWith("sqlite://help"));
        expect(helpUris).toContain("sqlite://help");
        expect(helpUris).toContain("sqlite://help/core");
        expect(helpUris).toHaveLength(2);
      } finally {
        await client.close();
      }
    });

    it("should register only stats help resources when --tool-filter stats is set", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        ":memory:",
        "--tool-filter",
        "stats",
        "--log-level",
        "error",
      ]);
      try {
        const { resources } = await client.listResources();
        const helpUris = resources
          .map((r) => r.uri)
          .filter((u) => u.startsWith("sqlite://help"));
        expect(helpUris).toContain("sqlite://help");
        expect(helpUris).toContain("sqlite://help/stats");
        expect(helpUris).not.toContain("sqlite://help/json");
      } finally {
        await client.close();
      }
    });

    it("should register multi-group help resources for --tool-filter core,json,text,stats", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        ":memory:",
        "--tool-filter",
        "core,json,text,stats",
        "--log-level",
        "error",
      ]);
      try {
        const { resources } = await client.listResources();
        const helpUris = resources
          .map((r) => r.uri)
          .filter((u) => u.startsWith("sqlite://help"));
        for (const expected of [
          "sqlite://help",
          "sqlite://help/core",
          "sqlite://help/json",
          "sqlite://help/text",
          "sqlite://help/stats",
        ]) {
          expect(helpUris).toContain(expected);
        }
        expect(helpUris).not.toContain("sqlite://help/vector");
        expect(helpUris).not.toContain("sqlite://help/geo");
      } finally {
        await client.close();
      }
    });

    it("should register all 14 help resources for --tool-filter full", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        ":memory:",
        "--tool-filter",
        "full",
        "--log-level",
        "error",
      ]);
      try {
        const { resources } = await client.listResources();
        const helpUris = resources
          .map((r) => r.uri)
          .filter((u) => u.startsWith("sqlite://help"));
        const expectedFull = [
          "sqlite://help",
          "sqlite://help/core",
          "sqlite://help/schema",
          "sqlite://help/json",
          "sqlite://help/text",
          "sqlite://help/stats",
          "sqlite://help/vector",
          "sqlite://help/geo",
          "sqlite://help/admin",
          "sqlite://help/transactions",
          "sqlite://help/introspection",
          "sqlite://help/migration",
          "sqlite://help/performance",
          "sqlite://help/monitoring",
        ];
        for (const uri of expectedFull) {
          expect(helpUris).toContain(uri);
        }
      } finally {
        await client.close();
      }
    });
  });

  describe("Progress Notifications & Chunk Streaming (Stdio)", () => {
    it("should emit deterministic progress notifications across 8 tools", async () => {
      const progressDb = path.join(tempDir, "progress.db");
      fs.copyFileSync(SOURCE_DB_PATH, progressDb);

      const { client } = await createStdioClient(
        ["--sqlite-native", progressDb, "--log-level", "error"],
        { ALLOWED_IO_ROOTS: tempDir },
      );

      // [INVARIANT] Register a direct ProgressNotificationSchema handler rather than relying solely on
      // callTool({ onprogress }), because MCP SDK's Protocol._onnotification dispatches notifications via
      // Promise.resolve().then(...) while _onresponse synchronously deletes _progressHandlers. When bursty
      // stdio tools (e.g. sqlite_read_query stream) coalesce notifications and response into one pipe chunk
      // under load, synchronous _onresponse deletion drops queued _onprogress callbacks.
      let activeEvents: Array<{ progress: number; total?: number }> = [];
      client.setNotificationHandler(ProgressNotificationSchema, (notif) => {
        const p = notif.params;
        activeEvents.push(
          p.total !== undefined
            ? { progress: p.progress, total: p.total }
            : { progress: p.progress },
        );
      });

      try {
        await client.callTool({ name: "sqlite_migration_init", arguments: {} });

        const backupPath = path.join(tempDir, "backup.db");
        const dumpPath = path.join(tempDir, "dump.sql");
        const ts = Date.now();

        const code = `
          function sleepMs(ms) {
            const start = Date.now();
            while (Date.now() - start < ms) {}
          }
          if (typeof sqlite.reportProgress === 'function') {
            for (let i = 1; i <= 5; i++) {
              await sqlite.reportProgress(i, 5, "Step " + i);
              sleepMs(50);
            }
            return "Success";
          }
          throw new Error("Missing reportProgress");
        `;

        const cases: Array<{
          name: string;
          args: Record<string, unknown>;
          minEvents: number;
        }> = [
          { name: "sqlite_vacuum", args: {}, minEvents: 1 },
          {
            name: "sqlite_backup",
            args: { targetPath: backupPath },
            minEvents: 1,
          },
          {
            name: "sqlite_restore",
            args: { sourcePath: backupPath },
            minEvents: 1,
          },
          {
            name: "sqlite_dump",
            args: { outputPath: dumpPath },
            minEvents: 1,
          },
          {
            name: "sqlite_optimize",
            args: { analyze: true, reindex: true },
            minEvents: 1,
          },
          {
            name: "sqlite_migration_apply",
            args: {
              version: `test-${ts}`,
              sql: `CREATE TABLE test_prog_${ts} (id INTEGER);`,
            },
            minEvents: 1,
          },
          { name: "sqlite_execute_code", args: { code }, minEvents: 5 },
          {
            name: "sqlite_read_query",
            args: {
              query: "SELECT * FROM test_measurements",
              stream: true,
              chunkSize: 5,
            },
            minEvents: 2,
          },
        ];

        for (const tc of cases) {
          const events: Array<{ progress: number; total?: number }> = [];
          activeEvents = events;
          const res = await client.callTool(
            { name: tc.name, arguments: tc.args },
            CallToolResultSchema,
            {
              // Keep onprogress defined so Protocol.request attaches _meta.progressToken on the wire.
              onprogress: () => {},
            },
          );
          expect(res.isError, `${tc.name} returned isError`).toBeFalsy();
          await vi.waitFor(
            () => {
              expect(
                events.length,
                `${tc.name} expected >= ${tc.minEvents} progress events, got ${events.length}`,
              ).toBeGreaterThanOrEqual(tc.minEvents);
            },
            { timeout: 2500 },
          );
        }
      } finally {
        await client.close();
      }
    });
  });

  describe("Resource Subscriptions (Stdio)", () => {
    it("should subscribe, notify on CREATE/ALTER/DROP, reject invalid URIs, and unsubscribe", async () => {
      const subDb = path.join(tempDir, "subscriptions.db");
      fs.copyFileSync(SOURCE_DB_PATH, subDb);

      const { client } = await createStdioClient(
        ["--transport=stdio", "--log-level", "error"],
        { SQLITE_DATABASE: subDb },
      );

      let notifications: string[] = [];
      client.setNotificationHandler(
        ResourceUpdatedNotificationSchema,
        (notif) => {
          if (notif.params.uri) {
            notifications.push(notif.params.uri);
          }
        },
      );

      const waitForNotifications = async (expected: string[]): Promise<void> => {
        await vi.waitFor(
          () => {
            expect([...notifications].sort()).toEqual([...expected].sort());
          },
          { timeout: 2500 },
        );
      };

      try {
        await client.subscribeResource({ uri: "sqlite://schema" });
        await client.subscribeResource({ uri: "sqlite://tables" });
        await client.subscribeResource({
          uri: "sqlite://table/test_products/schema",
        });
        await client.subscribeResource({ uri: "sqlite://health" });

        for (const badUri of [
          "sqlite://meta",
          "sqlite://help",
          "sqlite://invalid_uri",
        ]) {
          await expect(
            client.subscribeResource({ uri: badUri }),
          ).rejects.toThrow();
        }

        // CREATE
        notifications = [];
        await client.callTool({
          name: "sqlite_create_table",
          arguments: {
            table: "test_live_sub",
            columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
          },
        });
        await waitForNotifications([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]);

        // ALTER
        notifications = [];
        await client.callTool({
          name: "sqlite_alter_table",
          arguments: {
            table: "test_live_sub",
            operation: "add_column",
            column: "sub_test",
            type: "TEXT",
          },
        });
        await waitForNotifications([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]);

        // DROP
        notifications = [];
        await client.callTool({
          name: "sqlite_drop_table",
          arguments: { table: "test_live_sub" },
        });
        await waitForNotifications([
          "sqlite://schema",
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]);

        // UNSUBSCRIBE sqlite://schema
        await client.unsubscribeResource({ uri: "sqlite://schema" });
        notifications = [];
        await client.callTool({
          name: "sqlite_create_table",
          arguments: {
            table: "test_live_sub2",
            columns: [{ name: "id", type: "INTEGER", primaryKey: true }],
          },
        });
        await waitForNotifications([
          "sqlite://tables",
          "sqlite://table/test_products/schema",
        ]);
        expect(notifications).not.toContain("sqlite://schema");

        await client.callTool({
          name: "sqlite_drop_table",
          arguments: { table: "test_live_sub2" },
        });
      } finally {
        await client.close();
      }
    });
  });

  describe("Tool Annotations (Stdio Wire Protocol)", () => {
    it("should expose valid, consistent annotations and exact openWorldHint allowlist on tools/list", async () => {
      const { client } = await createStdioClient([
        "--sqlite-native",
        tempDbPath,
        "--tool-filter",
        "+all",
        "--audit-log",
        "stderr",
        "--audit-backup",
        "--log-level",
        "error",
      ]);

      const OPEN_WORLD_ALLOWLIST = new Set([
        "sqlite_create_csv_table",
        "sqlite_analyze_csv_schema",
        "sqlite_backup",
        "sqlite_restore",
        "sqlite_verify_backup",
        "sqlite_attach_database",
        "sqlite_vacuum_into",
        "sqlite_dump",
        "sqlite_execute_code",
        "sqlite_spatialite_import",
      ]);

      try {
        const { tools } = await client.listTools();
        expect(tools.length).toBeGreaterThan(150);

        const openWorldTrue: string[] = [];

        for (const tool of tools) {
          const a = tool.annotations;
          expect(a, `${tool.name} missing annotations`).toBeDefined();
          if (!a) continue;

          expect(
            typeof a.openWorldHint,
            `${tool.name} missing boolean openWorldHint`,
          ).toBe("boolean");
          expect(
            typeof a.readOnlyHint,
            `${tool.name} missing boolean readOnlyHint`,
          ).toBe("boolean");
          expect(
            typeof a.destructiveHint,
            `${tool.name} missing boolean destructiveHint`,
          ).toBe("boolean");

          expect(
            a.readOnlyHint === true && a.destructiveHint === true,
            `${tool.name} has contradictory readOnlyHint=true and destructiveHint=true`,
          ).toBe(false);

          const hasTitle =
            (typeof tool.title === "string" && tool.title.length > 0) ||
            (typeof a.title === "string" && a.title.length > 0);
          expect(hasTitle, `${tool.name} missing title`).toBe(true);

          if (a.openWorldHint === true) {
            openWorldTrue.push(tool.name);
          }
        }

        const unexpectedOpenWorld = openWorldTrue.filter(
          (n) => !OPEN_WORLD_ALLOWLIST.has(n),
        );
        const missingOpenWorld = [...OPEN_WORLD_ALLOWLIST].filter(
          (n) => !openWorldTrue.includes(n),
        );
        expect(unexpectedOpenWorld, "Unexpected openWorldHint=true").toEqual([]);
        expect(missingOpenWorld, "Missing expected openWorldHint=true").toEqual(
          [],
        );
      } finally {
        await client.close();
      }
    });
  });
});
