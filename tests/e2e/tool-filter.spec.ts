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

let FILTER_PORT_BASE = 3110;

test.describe("Tool Filter Runtime Behavior", () => {
  test.beforeAll(({}, testInfo) => {
    const isNative = testInfo.project.name === "native";
    FILTER_PORT_BASE = isNative ? 3210 : 3110;
  });

  test("--tool-filter core exposes only core + codemode tools", async () => {
    const port = FILTER_PORT_BASE;
    await startServer(port, ["--tool-filter", "core"], "filter-core");

    try {
      const client = await createClient(`http://127.0.0.1:${port}`);
      try {
        const list = await client.listTools();
        const names = list.tools.map((t) => t.name);

        // Core group has several tools + codemode has 1
        expect(names).toContain("sqlite_read_query");
        expect(names).toContain("sqlite_count");
        expect(names).toContain("sqlite_execute_code");

        // Should NOT contain tools from other groups like vector, text
        expect(names).not.toContain("sqlite_vector_search");
        expect(names).not.toContain("sqlite_text_search");
      } finally {
        await client.close();
      }
    } finally {
      stopServer(port);
    }
  });

  test("--tool-filter core,-codemode excludes sqlite_execute_code", async () => {
    const port = FILTER_PORT_BASE + 2;
    await startServer(
      port,
      ["--tool-filter", "core,-codemode"],
      "filter-no-codemode",
    );

    try {
      const client = await createClient(`http://127.0.0.1:${port}`);
      try {
        const list = await client.listTools();
        const names = list.tools.map((t) => t.name);

        expect(names).toContain("sqlite_read_query");
        expect(names).not.toContain("sqlite_execute_code");
      } finally {
        await client.close();
      }
    } finally {
      stopServer(port);
    }
  });

  test("--tool-filter with individual tools exposes exact whitelist", async () => {
    const port = FILTER_PORT_BASE + 3;
    await startServer(
      port,
      ["--tool-filter", "sqlite_read_query,sqlite_list_tables"],
      "filter-whitelist",
    );

    try {
      const client = await createClient(`http://127.0.0.1:${port}`);
      try {
        const list = await client.listTools();
        const names = list.tools.map((t) => t.name);

        expect(names).toContain("sqlite_read_query");
        expect(names).toContain("sqlite_list_tables");
        // codemode is always included alongside explicit tools unless explicitly excluded
        const adapterTools = names.filter(n => n.startsWith("sqlite_") && !n.startsWith("sqlite_audit_"));
        expect(adapterTools.length).toBeLessThanOrEqual(3);
      } finally {
        await client.close();
      }
    } finally {
      stopServer(port);
    }
  });
});
