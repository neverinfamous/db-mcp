/**
 * Advanced Stress Testing: Vector Part 5
 */

import { test, expect } from "@playwright/test";
import {
  createClient,
  getBaseURL,
  callToolAndParse,
  expectSuccess,
  hasIsolatedVm,
} from "./helpers.js";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  test.skip(
    !hasIsolatedVm(),
    "isolated-vm is not installed on this system, skipping Code Mode tests",
  );
});

test.describe("Advanced Vector Stress Tests", () => {
  test("dimensions tool", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      // Basic dimensions
      let p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.dimensions({ table: "test_embeddings", vectorColumn: "embedding" });`,
      });
      expectSuccess(p);
      expect(p.result.dimensions).toBe(8);

      // No vector column
      p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.dimensions({ table: "test_embeddings", vectorColumn: "invalid_col" });`,
      });
      expect(p.success).toBe(true);
      expect((p.result as any).success).toBe(false);
      expect((p.result as any).error.toLowerCase()).toContain("not found");

      // Empty table
      p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.dimensions({ table: "test_cycle_a", vectorColumn: "id" });`,
      });
      // Should handle empty tables gracefully depending on schema
      console.log(p);

    } finally {
      await client.close();
    }
  });

  test("normalize tool", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      // valid vector
      let p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.normalize({ vector: [1, 2, 3] });`,
      });
      expectSuccess(p);
      expect((p.result as any).normalized).toBeDefined();

      // zero vector
      p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.normalize({ vector: [0, 0, 0] });`,
      });
      expect(p.success).toBe(true);
      expect((p.result as any).success).toBe(false);

      // infinity vector
      p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.normalize({ vector: [Infinity, Infinity] });`,
      });
      expect(p.success).toBe(true);
      expect((p.result as any).success).toBe(false);
      expect((p.result as any).error.toLowerCase()).toContain("invalid");

      // empty array
      p = await callToolAndParse(client, "sqlite_execute_code", {
        code: `return await sqlite.vector.normalize({ vector: [] });`,
      });
      expect(p.success).toBe(true);
      expect((p.result as any).success).toBe(false);

    } finally {
      await client.close();
    }
  });
});
