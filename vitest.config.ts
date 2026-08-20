import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globals: true,
    isolate: true,
    pool: "forks",
    maxWorkers: 2,
    fileParallelism: true,
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.{idea,git,cache,output,temp,agents}/**",
      "**/{karma,rollup,webpack,vite,vitest,jest,ava,babel,nyc,cypress,tsup,build,eslint,prettier}.config.*",
      "**/tests/e2e/**",
    ],
    coverage: {
      provider: "v8",
      exclude: ["**/__tests__/**", "**/node_modules/**"],
      reporter: ["text", "html", "json-summary", "lcov"],
      reportsDirectory: ".test-output/coverage",
    },
    benchmark: {
      include: ["tests/benchmarks/**/*.bench.ts"],
    },
    testTimeout: 10000,
    hookTimeout: 30000,
  },
});
