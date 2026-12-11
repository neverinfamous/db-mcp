/**
 * db-mcp - Tool Filtering & Registration Performance Benchmarks
 *
 * Measures filter parsing, tool registration, and definition caching.
 *
 * Run: npm run bench
 */

import { test, beforeAll } from "vitest";
import {
  parseToolFilter,
  isToolEnabled,
  filterTools,
  getAllToolNames,
  getToolGroup,
  getFilterSummary,
  TOOL_GROUPS,
  getMetaGroupInfo,
} from "../../src/filtering/tool-filter.js";
import { logger } from "../../src/utils/logger/index.js";

beforeAll(() => {
  logger.setLevel("emergency");
  return () => {
    logger.setLevel("info");
  };
});

// ---------------------------------------------------------------------------
// 1. Filter Parsing
// ---------------------------------------------------------------------------
test("parseToolFilter()", async ({ bench }) => {
  await bench.compare(
    bench("no filter (all tools)", () => {
      parseToolFilter(undefined);
    }),
    bench('simple shortcut ("starter")', () => {
      parseToolFilter("starter");
    }),
    bench("complex filter expression", () => {
      parseToolFilter(
        "starter,+text,+vector,-sqlite_drop_table,-sqlite_truncate",
      );
    }),
    bench('codemode-only filter ("codemode")', () => {
      parseToolFilter("codemode");
    }),
    bench("exclusion-mode filter (-vector,-geo,...)", () => {
      parseToolFilter("-vector,-geo,-fts5,-virtual");
    }),
    { iterations: 2000, warmupIterations: 20, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 2. Lookup Operations
// ---------------------------------------------------------------------------
test("Lookup Operations", async ({ bench }) => {
  // Prime caches before benchmarks
  getAllToolNames();
  getToolGroup("sqlite_read_query");

  await bench.compare(
    bench("getAllToolNames() (cached x100)", () => {
      for (let i = 0; i < 100; i++) getAllToolNames();
    }),
    bench("parseToolFilter(undefined) (cold x50)", () => {
      for (let i = 0; i < 50; i++) parseToolFilter(undefined);
    }),
    bench("isToolEnabled() + filterTools() (starter+exclusions x50)", () => {
      const cfg = parseToolFilter("starter,-sqlite_drop_table,-sqlite_truncate");
      const sampleTools = [
        { name: "sqlite_read_query", group: "core" as const },
        { name: "sqlite_drop_table", group: "schema" as const },
      ];
      for (let i = 0; i < 50; i++) {
        const filtered = filterTools(sampleTools, cfg);
        if (filtered.length !== 1 || !isToolEnabled(sampleTools[0], cfg)) {
          throw new Error("Expected starter+exclusions filter match");
        }
      }
    }),
    bench("getToolGroup() x400 lookups", () => {
      for (let i = 0; i < 100; i++) {
        getToolGroup("sqlite_read_query");
        getToolGroup("sqlite_json_extract");
        getToolGroup("sqlite_vec_search");
        getToolGroup("sqlite_execute_code");
      }
    }),
    { iterations: 500, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});

// ---------------------------------------------------------------------------
// 3. Filter Summary & Catalog
// ---------------------------------------------------------------------------
test("Filter Summary", async ({ bench }) => {
  const config = parseToolFilter("starter");

  await bench.compare(
    bench("getFilterSummary() for starter x50", () => {
      for (let i = 0; i < 50; i++) getFilterSummary(config);
    }),
    bench("TOOL_GROUPS + getAllToolNames() catalog x20", () => {
      for (let i = 0; i < 20; i++) {
        if (Object.keys(TOOL_GROUPS).length === 0 || getAllToolNames().length === 0) {
          throw new Error("Empty TOOL_GROUPS");
        }
      }
    }),
    bench("getMetaGroupInfo() catalog x20", () => {
      for (let i = 0; i < 20; i++) {
        const info = getMetaGroupInfo();
        if (info.length === 0) throw new Error("Empty meta groups");
      }
    }),
    { iterations: 500, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});
