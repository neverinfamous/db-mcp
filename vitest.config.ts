import { defineConfig } from "vitest/config";

const BASE_EXCLUDE = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.{idea,git,cache,output,temp,agents}/**",
  "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
  "**/tests/e2e/**",
];

/**
 * Test files that use module-level `vi.mock(...)` and therefore require
 * dedicated module graph isolation (`isolate: true`).
 */
const ISOLATED_MOCK_TESTS = [
  "src/auth/tests/authorization-server-discovery.test.ts",
  "src/auth/tests/token-validator.test.ts",
  "src/cli/core/__tests__/config.test.ts",
  "src/utils/__tests__/security-utils.test.ts",
  "tests/adapters/database-adapter-base.test.ts",
  "tests/adapters/registration.test.ts",
  "tests/adapters/sqlite/tools/admin/backup/restore.test.ts",
  "tests/adapters/sqlite/tools/admin/csv-pass3-hardening.test.ts",
  "tests/adapters/sqlite/tools/admin/vacuum-into-dump-pass3-hardening.test.ts",
  "tests/adapters/sqlite/tools/admin/verify.test.ts",
  "tests/adapters/sqlite/tools/codemode.test.ts",
  "tests/adapters/sqlite/tools/virtual/extensions.test.ts",
  "tests/adapters/sqlite/tools/virtual/vtable.test.ts",
  "tests/audit/backup-manager.test.ts",
  "tests/auth/authorization-server-discovery.test.ts",
  "tests/auth/token-validator.test.ts",
  "tests/cli/config.test.ts",
  "tests/codemode/sandbox.test.ts",
  "tests/codemode/security.test.ts",
  "tests/observability/system-db.test.ts",
  "tests/transports/http/redis-store.test.ts",
  "tests/transports/http/sessions/stateful.test.ts",
  "tests/utils/stream-utils.test.ts",
  "tests/utils/validate-path.test.ts",
];

/**
 * Test files that spawn `node dist/cli.js` subprocesses and time out under
 * parallel worker CPU/I/O contention on Windows when mixed with unit suites.
 */
const CLI_SUBPROCESS_E2E_TESTS = [
  "tests/cli-e2e.test.ts",
  "tests/cli/commands.test.ts",
  "tests/stdio-mcp-e2e.test.ts",
];

export default defineConfig({
  test: {
    globals: true,
    pool: "forks",
    maxWorkers: 4,
    fileParallelism: true,
    exclude: BASE_EXCLUDE,
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          isolate: false,
          exclude: [
            ...BASE_EXCLUDE,
            ...ISOLATED_MOCK_TESTS,
            ...CLI_SUBPROCESS_E2E_TESTS,
          ],
          benchmark: {
            include: [],
            exclude: ["**/*"],
          },
        },
      },
      {
        extends: true,
        test: {
          name: "cli-e2e",
          isolate: true,
          fileParallelism: false,
          include: CLI_SUBPROCESS_E2E_TESTS,
          exclude: BASE_EXCLUDE,
          testTimeout: 60_000,
          hookTimeout: 30_000,
          benchmark: {
            include: [],
            exclude: ["**/*"],
          },
        },
      },
      {
        extends: true,
        test: {
          name: "isolated",
          isolate: true,
          include: ISOLATED_MOCK_TESTS,
          exclude: BASE_EXCLUDE,
          benchmark: {
            include: ["tests/benchmarks/**/*.bench.ts"],
            suppressExportGetterWarnings: true,
          },
        },
      },
    ],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "**/__tests__/**",
        "**/tests/**",
        "**/*.test.ts",
        "**/*.spec.ts",
        "**/*.d.ts",
        "**/node_modules/**",
      ],
      reporter: ["text", "html", "json-summary", "lcov"],
      reportsDirectory: ".test-output/coverage",
    },
    benchmark: {
      include: ["tests/benchmarks/**/*.bench.ts"],
      suppressExportGetterWarnings: true,
    },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
