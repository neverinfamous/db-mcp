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
  getAllToolNames,
  getToolGroup,
  getFilterSummary,
  TOOL_GROUPS,
  META_GROUPS,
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
    bench("getAllToolNames() (cached)", () => {
      getAllToolNames();
    }),
    bench("getAllToolNames() (cold, fresh parse)", () => {
      // Parse from scratch to simulate cold path
      parseToolFilter(undefined);
    }),
    bench("getToolGroup() x4 lookups", () => {
      getToolGroup("sqlite_read_query");
      getToolGroup("sqlite_json_extract");
      getToolGroup("sqlite_vec_search");
      getToolGroup("sqlite_execute_code");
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
    bench("getFilterSummary() for starter", () => {
      getFilterSummary(config);
    }),
    bench("getToolGroupInfo() catalog (inline)", () => {
      Object.entries(TOOL_GROUPS).map(([group, tools]) => ({
        group,
        count: tools.length,
        tools,
      }));
    }),
    bench("getMetaGroupInfo() catalog", () => {
      getMetaGroupInfo();
    }),
    bench("META_GROUPS catalog (inline)", () => {
      Object.entries(META_GROUPS).map(([metaGroup, groups]) => ({
        metaGroup,
        groups,
      }));
    }),
    { iterations: 1000, warmupIterations: 10, time: 100, warmupTime: 20 },
  );
});
