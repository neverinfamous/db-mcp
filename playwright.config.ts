import { defineConfig } from "@playwright/test";
import * as fs from "node:fs";
import * as path from "node:path";

// Mutate process.env directly to strip variables injected by Antigravity
// to prevent the test webServer from configuring dual-databases which causes
// "Tool sqlite_read_query is already registered" errors.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("DB_MCP_") || key.startsWith("SQLITE_")) {
    delete process.env[key];
  }
}

// Write an empty config so we don't accidentally load db-mcp.config.json
const emptyConfigPath = path.join(".test-output", "empty-config.json");
if (!fs.existsSync(".test-output")) {
  fs.mkdirSync(".test-output", { recursive: true });
}
fs.writeFileSync(emptyConfigPath, JSON.stringify({}));

const WASM_PORT = Number(process.env["E2E_WASM_PORT"] ?? "3200");
const NATIVE_PORT = Number(process.env["E2E_NATIVE_PORT"] ?? "3201");
const AUTH_PORT = Number(process.env["E2E_AUTH_PORT"] ?? "3215");

export default defineConfig({
  testDir: "./tests/e2e",
  globalTeardown: "./tests/e2e/global-teardown.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  // MCP SDK McpServer only supports one active transport at a time.
  // Parallel workers create competing SSE connections that steal each other's transport.
  workers: 1,
  reporter: [["list"], ["json", { outputFile: ".test-output/playwright-results.json" }]],
  use: {
    trace: "on-first-retry",
    // 60s timeout — allows slow operations (vector stats, code mode ETL)
    // to complete without flaky timeouts from rate-limit backpressure
    actionTimeout: 0,
  },
  timeout: 60_000,
  projects: [
    {
      name: "wasm",
      use: {
        baseURL: `http://127.0.0.1:${String(WASM_PORT)}`,
      },
      testIgnore: [
        /native\./,
        /auth\./,
        /payloads-window\./,
        /payloads-fts\./,
        /payloads-transactions\./,
        /payloads-spatialite\./,
        /payloads-csv\./,
        /transactions-nested\./,
        /integration-workflows\./,
        /codemode-introspection\./,
      ],
    },
    {
      name: "native",
      use: {
        baseURL: `http://127.0.0.1:${String(NATIVE_PORT)}`,
      },
      testIgnore: [/wasm\./, /auth\./, /rate-limiting\./],
    },
    {
      name: "auth",
      use: {
        baseURL: `http://127.0.0.1:${String(AUTH_PORT)}`,
      },
      testMatch: /auth\.spec\.ts/,
    },
  ],
  webServer: [
    {
      command:
        `node dist/cli.js -q --transport http --port ${String(WASM_PORT)} --sqlite ./data/e2e-test.db --config .test-output/empty-config.json --tool-filter +all --no-auth-enforcement --audit-log ./logs/playwright-audit-wasm.db`,
      url: `http://127.0.0.1:${String(WASM_PORT)}/health`,
      reuseExistingServer: process.env.PW_REUSE_SERVER === "true",
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        DB_ENCRYPTION_KEY: "",
        MCP_RATE_LIMIT_MAX: "10000",
        MCP_CODEMODE_RATE_LIMIT: "10000",
        FORCE_IN_MEMORY_RATE_LIMIT: "true",
        NODE_ENV: "test",
        ALLOWED_IO_ROOTS: process.cwd(),
      },
    },
    {
      command:
        `node dist/cli.js -q --transport http --port ${String(NATIVE_PORT)} --sqlite-native ./data/e2e-native-test.db --csv --spatialite --config .test-output/empty-config.json --tool-filter +all --no-auth-enforcement --audit-log ./logs/playwright-audit-native.db`,
      url: `http://127.0.0.1:${String(NATIVE_PORT)}/health`,
      reuseExistingServer: process.env.PW_REUSE_SERVER === "true",
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        DB_ENCRYPTION_KEY: "",
        MCP_RATE_LIMIT_MAX: "10000",
        MCP_CODEMODE_RATE_LIMIT: "10000",
        FORCE_IN_MEMORY_RATE_LIMIT: "true",
        NODE_ENV: "test",
        ALLOWED_IO_ROOTS: process.cwd(),
        SPATIALITE_PATH:
          process.env["SPATIALITE_PATH"] ??
          "./extensions/mod_spatialite-5.1.0-win-amd64/mod_spatialite.dll",
        CSV_EXTENSION_PATH:
          process.env["CSV_EXTENSION_PATH"] ?? "./extensions/xsv0.dll",
      },
    },
    {
      command:
        `node dist/cli.js -q --transport http --port ${String(AUTH_PORT)} --sqlite ./data/e2e-auth-test.db --config .test-output/empty-config.json --tool-filter +all`,
      url: `http://127.0.0.1:${String(AUTH_PORT)}/health`,
      reuseExistingServer: process.env.PW_REUSE_SERVER === "true",
      timeout: 60_000,
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        DB_ENCRYPTION_KEY: "",
        MCP_AUTH_TOKEN: "test-secret-that-is-at-least-32-chars-long",
        MCP_RATE_LIMIT_MAX: "10000",
        MCP_CODEMODE_RATE_LIMIT: "10000",
        FORCE_IN_MEMORY_RATE_LIMIT: "true",
        NODE_ENV: "test",
        ALLOWED_IO_ROOTS: process.cwd(),
      },
    },
  ],
});
