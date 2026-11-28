/**
 * E2E Tests: Tool Filter Runtime Behavior
 *
 * Spawns servers with different --tool-filter values and verifies
 * that tools/list returns the correct subset of tools.
 *
 * Each test uses a dedicated server on a unique port.
 */

import { test, expect } from "@playwright/test";
import { startServer, stopServer, createClient } from "./helpers.js";

// Force sequential execution to prevent parallel workers from colliding on manual ports/files
test.describe.configure({ mode: "serial" });

const FILTER_PORT_BASE = 3230;

test.describe("Tool Filter Runtime Behavior", () => {
  test.beforeAll(async () => {
    await Promise.all([
      startServer(FILTER_PORT_BASE, ["--tool-filter", "core"], "filter-core"),
      startServer(
        FILTER_PORT_BASE + 2,
        ["--tool-filter", "core,-codemode"],
        "filter-no-codemode",
      ),
      startServer(
        FILTER_PORT_BASE + 3,
        ["--tool-filter", "sqlite_read_query,sqlite_list_tables"],
        "filter-whitelist",
      ),
    ]);
  });

  test.afterAll(async () => {
    await Promise.all([
      stopServer(FILTER_PORT_BASE),
      stopServer(FILTER_PORT_BASE + 2),
      stopServer(FILTER_PORT_BASE + 3),
    ]);
  });

  test("--tool-filter core exposes only core + codemode tools", async () => {
    const client = await createClient(`http://127.0.0.1:${FILTER_PORT_BASE}`);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);

      // Core group has several tools + codemode has 1
      expect(names).toContain("sqlite_read_query");
      expect(names).toContain("sqlite_count");
      expect(names).toContain("sqlite_execute_code");

      // Should NOT contain tools from other groups like vector, text
      expect(names).not.toContain("sqlite_vector_search");
      expect(names).not.toContain("sqlite_fuzzy_match");
    } finally {
      await client.close();
    }
  });

  test("--tool-filter core,-codemode excludes sqlite_execute_code", async () => {
    const client = await createClient(`http://127.0.0.1:${FILTER_PORT_BASE + 2}`);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);

      expect(names).toContain("sqlite_read_query");
      expect(names).not.toContain("sqlite_execute_code");
    } finally {
      await client.close();
    }
  });

  test("--tool-filter with individual tools exposes exact whitelist", async () => {
    const client = await createClient(`http://127.0.0.1:${FILTER_PORT_BASE + 3}`);
    try {
      const list = await client.listTools();
      const names = list.tools.map((t) => t.name);

      expect(names).toContain("sqlite_read_query");
      expect(names).toContain("sqlite_list_tables");
      // codemode is always included alongside explicit tools unless explicitly excluded
      const adapterTools = names.filter(
        (n) => n.startsWith("sqlite_") && !n.startsWith("sqlite_audit_"),
      );
      expect(adapterTools.length).toBeLessThanOrEqual(3);
    } finally {
      await client.close();
    }
  });
});
