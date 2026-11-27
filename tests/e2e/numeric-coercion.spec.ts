/**
 * Numeric Coercion Tests
 *
 * For tools with numeric params, pass non-numeric strings like "abc".
 * Assert the response is either a structured JSON handler response
 * (coerced default / structured validation error) or an SDK -32602 validation
 * error when strict Direct MCP registration schemas reject the type up front.
 *
 * Replaces the "Wrong-Type Numeric Parameter Coercion" items from test-tools.md.
 */

import { test, expect } from "@playwright/test";
import { createClient, getBaseURL, callToolRaw } from "./helpers.js";

test.describe.configure({ mode: "serial" });

/**
 * Call a tool with a string value for a numeric parameter.
 * Assert a non-empty error/result response: either structured JSON
 * (`typeof parsed.success === "boolean"`) or SDK Zod `-32602` validation error.
 */
async function assertNumericCoercion(
  baseURL: string,
  toolName: string,
  args: Record<string, unknown>,
) {
  const client = await createClient(baseURL);
  try {
    const response = await callToolRaw(client, toolName, args);
    const text = response.content[0]?.text;
    expect(text, `${toolName}: no response content`).toBeDefined();
    expect(text!.length, `${toolName}: empty response content`).toBeGreaterThan(0);

    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = JSON.parse(
        text!.replace(
          /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
          "$1",
        ),
      ) as Record<string, unknown>;
    } catch {
      // Strict Direct MCP registration schemas reject unparseable strings up front via SDK -32602
      expect(text!.toLowerCase()).toContain("error");
      return;
    }
    expect(
      typeof parsed.success,
      `${toolName}: missing success field. Got: ${JSON.stringify(parsed, null, 2)}`,
    ).toBe("boolean");
    if (!parsed.success) {
      expect(typeof parsed.error).toBe("string");
    }
  } finally {
    await client.close();
  }
}

test.describe("Numeric Coercion: Stats", () => {
  test("stats_histogram with buckets: 'abc' → handler error or SDK Zod error", async ({}, testInfo) => {
    const baseURL = getBaseURL(testInfo);
    const client = await createClient(baseURL);
    try {
      const response = await callToolRaw(client, "sqlite_stats_histogram", {
        table: "test_products",
        column: "price",
        buckets: "abc",
      });
      const text = response.content[0]?.text;
      expect(text).toBeDefined();

      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(
          text!.replace(
            /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
            "$1",
          ),
        ) as Record<string, unknown>;
      } catch {
        // Raw MCP -32602 is acceptable for incompatible type coercion
        expect(text!.toLowerCase()).toContain("error");
        return;
      }
      expect(typeof parsed.success).toBe("boolean");
      if (!parsed.success) {
        expect(typeof parsed.error).toBe("string");
      }
    } finally {
      await client.close();
    }
  });

  test("stats_top_n with n: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_stats_top_n", {
      table: "test_products",
      column: "price",
      n: "abc",
    });
  });

  test("stats_percentile with percentiles: 'abc' → error (handler or Zod)", async ({}, testInfo) => {
    const baseURL = getBaseURL(testInfo);
    const client = await createClient(baseURL);
    try {
      const response = await callToolRaw(client, "sqlite_stats_percentile", {
        table: "test_products",
        column: "price",
        percentiles: "abc",
      });
      const text = response.content[0]?.text;
      expect(text).toBeDefined();
      // Array params can't be coerced from string — accept either raw Zod or handler error
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(
          text!.replace(
            /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
            "$1",
          ),
        ) as Record<string, unknown>;
      } catch {
        // Raw MCP -32602 is acceptable for incompatible type coercion
        expect(text!.toLowerCase()).toContain("error");
        return;
      }
      expect(parsed.success).toBe(false);
      expect(typeof parsed.error).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("stats_outliers with maxOutliers: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_stats_outliers", {
      table: "test_measurements",
      column: "temperature",
      method: "iqr",
      maxOutliers: "abc",
    });
  });
});

test.describe("Numeric Coercion: Text", () => {
  test("fuzzy_match with maxDistance: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_fuzzy_match", {
      table: "test_products",
      column: "name",
      search: "laptop",
      maxDistance: "abc",
    });
  });

  test("text_substring with start: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_text_substring", {
      table: "test_users",
      column: "email",
      start: "abc",
      length: 5,
    });
  });
});

test.describe("Numeric Coercion: Geo", () => {
  test("geo_nearby with radius: 'abc' → error (handler or Zod)", async ({}, testInfo) => {
    const baseURL = getBaseURL(testInfo);
    const client = await createClient(baseURL);
    try {
      const response = await callToolRaw(client, "sqlite_geo_nearby", {
        table: "test_locations",
        latColumn: "latitude",
        lonColumn: "longitude",
        centerLat: 40.7,
        centerLon: -74.0,
        radius: "abc",
      });
      const text = response.content[0]?.text;
      expect(text).toBeDefined();
      // Accept either structured handler error or raw Zod error
      let parsed: Record<string, unknown> | undefined;
      try {
        parsed = JSON.parse(
          text!.replace(
            /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
            "$1",
          ),
        ) as Record<string, unknown>;
      } catch {
        expect(text!.toLowerCase()).toContain("error");
        return;
      }
      expect(parsed.success).toBe(false);
      expect(typeof parsed.error).toBe("string");
    } finally {
      await client.close();
    }
  });

  test("geo_cluster with gridSize: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_geo_cluster", {
      table: "test_locations",
      latColumn: "latitude",
      lonColumn: "longitude",
      gridSize: "abc",
    });
  });
});

test.describe("Numeric Coercion: Vector", () => {
  test("vector_search with limit: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_vector_search", {
      table: "test_embeddings",
      vectorColumn: "embedding",
      queryVector: [0.1, 0.2, 0.3],
      limit: "abc",
    });
  });
});

test.describe("Numeric Coercion: Admin", () => {
  test("generate_series with start: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(
      getBaseURL(testInfo),
      "sqlite_generate_series",
      {
        start: "abc",
        stop: 10,
      },
    );
  });
});

test.describe("Numeric Coercion: Code Mode", () => {
  test("execute_code with timeout: 'abc' → handler error", async ({}, testInfo) => {
    await assertNumericCoercion(getBaseURL(testInfo), "sqlite_execute_code", {
      code: "return 1;",
      timeout: "abc",
    });
  });
});
