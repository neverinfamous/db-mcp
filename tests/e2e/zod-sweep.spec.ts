/**
 * Zod Validation Sweep
 *
 * Calls every tool that has REQUIRED parameters with empty args ({}).
 * Asserts the response is a structured handler error ({ success: false, error: "..." })
 * and NOT a raw MCP error frame (isError: true with -32602 code).
 *
 * This replaces the "Zod validation sweep" sections from test-tool-groups/.
 * Tools with no required params (e.g., sqlite_list_tables) are excluded — they succeed on {}.
 */

import { test, expect } from "@playwright/test";
import { createClient, getBaseURL, callToolRaw } from "./helpers.js";

test.describe.configure({ mode: "serial" });

/**
 * Send {} to a tool and assert we get a structured handler error,
 * not a raw MCP error frame.
 */
async function assertZodHandlerError(baseURL: string, toolName: string) {
  const client = await createClient(baseURL);
  try {
    const response = await callToolRaw(client, toolName, {});

    // If the SDK returned isError: true, the response is a raw MCP error.
    // We still parse the text to check if it's structured.
    const text = response.content[0]?.text;
    expect(text, `${toolName}: no response content`).toBeDefined();

    // The response must be valid JSON (not a raw exception string)
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(text.replace(/[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/, '$1'));
    } catch {
      // If the response isn't JSON, it's a raw MCP error string
      throw new Error(
        `${toolName}: raw MCP error, not structured JSON. Got: ${text.slice(0, 200)}`,
      );
    }

    // Check: must be { success: false, error: "..." }
    expect(
      parsed['success'],
      `${toolName}: expected success: false, got: ${JSON.stringify(parsed, null, 2)}`,
    ).toBe(false);
    expect(
      typeof parsed['error'],
      `${toolName}: missing error string in: ${JSON.stringify(parsed, null, 2)}`,
    ).toBe("string");
  } finally {
    await client.close();
  }
}

// =============================================================================
// Core Group (13 tools with required params)
// =============================================================================

test.describe("Zod Sweep: Core", () => {
  const tools = [
    "sqlite_read_query",
    "sqlite_write_query",
    "sqlite_upsert",
    "sqlite_batch_insert",
    "sqlite_count",
    "sqlite_exists",
    "sqlite_truncate",
    "sqlite_date_add",
    "sqlite_date_diff",
    "sqlite_enable_versioning",
    "sqlite_disable_versioning",
    "sqlite_check_version",
    "sqlite_conditional_update",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Schema Group (tools with required params)
// =============================================================================

test.describe("Zod Sweep: Schema", () => {
  const tools = [
    "sqlite_create_table",
    "sqlite_describe_table",
    "sqlite_drop_table",
    "sqlite_alter_table",
    "sqlite_create_index",
    "sqlite_drop_index",
    "sqlite_generate_series",
    "sqlite_create_view",
    "sqlite_drop_view",
    "sqlite_create_trigger",
    "sqlite_drop_trigger",
    "sqlite_list_constraints",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// JSON Group (25 tools with required params)
// =============================================================================

test.describe("Zod Sweep: JSON", () => {
  const tools = [
    "sqlite_json_insert",
    "sqlite_json_update",
    "sqlite_json_select",
    "sqlite_json_query",
    "sqlite_json_validate_path",
    "sqlite_json_merge",
    "sqlite_json_analyze_schema",
    "sqlite_create_json_collection",
    "sqlite_json_valid",
    "sqlite_json_extract",
    "sqlite_json_set",
    "sqlite_json_remove",
    "sqlite_json_type",
    "sqlite_json_array_length",
    "sqlite_json_array_append",
    "sqlite_json_keys",
    "sqlite_json_each",
    "sqlite_json_group_array",
    "sqlite_json_group_object",
    "sqlite_json_pretty",
    "sqlite_jsonb_convert",
    "sqlite_json_storage_info",
    "sqlite_json_normalize_column",
    "sqlite_json_security_scan",
    "sqlite_json_diff",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Text Group (15 WASM tools with required params)
// =============================================================================

test.describe("Zod Sweep: Text", () => {
  const tools = [
    "sqlite_regex_extract",
    "sqlite_regex_match",
    "sqlite_text_split",
    "sqlite_text_concat",
    "sqlite_text_replace",
    "sqlite_text_trim",
    "sqlite_text_case",
    "sqlite_text_substring",
    "sqlite_fuzzy_match",
    "sqlite_phonetic_match",
    "sqlite_text_normalize",
    "sqlite_text_validate",
    "sqlite_advanced_search",
    "sqlite_hybrid_search",
    "sqlite_text_sentiment",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Stats Group (14 shared WASM/Native tools with required params)
// =============================================================================

test.describe("Zod Sweep: Stats", () => {
  const tools = [
    "sqlite_stats_basic",
    "sqlite_stats_count",
    "sqlite_stats_group_by",
    "sqlite_stats_histogram",
    "sqlite_stats_percentile",
    "sqlite_stats_correlation",
    "sqlite_stats_top_n",
    "sqlite_stats_distinct",
    "sqlite_stats_summary",
    "sqlite_stats_frequency",
    "sqlite_stats_outliers",
    "sqlite_stats_regression",
    "sqlite_stats_hypothesis",
    "sqlite_stats_sample",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Performance Group (3 tools with required params — others accept {})
// =============================================================================

test.describe("Zod Sweep: Performance", () => {
  const tools = [
    "sqlite_explain_query",
    "sqlite_query_cost",
    "sqlite_detect_query_anomalies",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Vector Group (11 tools with required params)
// =============================================================================

test.describe("Zod Sweep: Vector", () => {
  const tools = [
    "sqlite_vector_create_table",
    "sqlite_vector_store",
    "sqlite_vector_batch_store",
    "sqlite_vector_search",
    "sqlite_vector_get",
    "sqlite_vector_delete",
    "sqlite_vector_count",
    "sqlite_vector_stats",
    "sqlite_vector_dimensions",
    "sqlite_vector_normalize",
    "sqlite_vector_distance",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Admin Group (tools with required params — many accept {})
// =============================================================================

test.describe("Zod Sweep: Admin", () => {
  const tools = [
    "sqlite_backup",
    "sqlite_restore",
    "sqlite_verify_backup",
    "sqlite_pragma_settings",
    "sqlite_pragma_table_info",
    "sqlite_virtual_table_info",
    "sqlite_drop_virtual_table",
    "sqlite_create_csv_table",
    "sqlite_analyze_csv_schema",
    "sqlite_create_rtree_table",
    "sqlite_create_series_table",
    "sqlite_attach_database",
    "sqlite_detach_database",
    "sqlite_vacuum_into",
    "sqlite_dump",
    "sqlite_wal",
    "sqlite_server_config",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Geo Group (tools with required params)
// =============================================================================

test.describe("Zod Sweep: Geo", () => {
  const tools = [
    "sqlite_geo_distance",
    "sqlite_geo_nearby",
    "sqlite_geo_bounding_box",
    "sqlite_geo_cluster",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Introspection Group (tools with required params)
// =============================================================================

test.describe("Zod Sweep: Introspection", () => {
  const tools = [
    "sqlite_cascade_simulator",
    "sqlite_migration_risks",
    "sqlite_query_plan",
    "sqlite_schema_diff",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Migration Group (tools with required params)
// =============================================================================

test.describe("Zod Sweep: Migration", () => {
  const tools = [
    "sqlite_migration_record",
    "sqlite_migration_apply",
    "sqlite_migration_rollback",
  ];

  for (const tool of tools) {
    test(`${tool}({}) → handler error`, async ({}, testInfo) => {
      await assertZodHandlerError(getBaseURL(testInfo), tool);
    });
  }
});

// =============================================================================
// Code Mode
// =============================================================================

test.describe("Zod Sweep: Code Mode", () => {
  test("sqlite_execute_code({}) → handler error", async ({}, testInfo) => {
    await assertZodHandlerError(getBaseURL(testInfo), "sqlite_execute_code");
  });
});

// =============================================================================
// Dynamic Type-Mismatch & Unexpected-Field Sweep (migrated from test-zod-errors.mjs)
// =============================================================================

function generateBadValue(type: unknown): unknown {
  switch (type) {
    case "string":
      return 123;
    case "number":
      return "not-a-number";
    case "integer":
      return "not-an-int";
    case "boolean":
      return "not-a-bool";
    case "array":
      return false;
    case "object":
      return "not-an-object";
    default:
      return { completely: "wrong" };
  }
}

test.describe("Zod Sweep: Dynamic Type Mismatches", () => {
  test("all tools return structured error (not raw -32602) on type-mismatched or unexpected args", async ({}, testInfo) => {
    const client = await createClient(getBaseURL(testInfo));
    try {
      const { tools } = await client.listTools();
      expect(tools.length).toBeGreaterThan(0);

      const builtInTools = new Set([
        "server_info",
        "server_health",
        "list_adapters",
      ]);

      for (const tool of tools) {
        const schema = tool.inputSchema as {
          properties?: Record<string, { type?: unknown }>;
          required?: string[];
        };
        if (!schema || !schema.properties) continue;

        const props = Object.keys(schema.properties);
        const badArgs: Record<string, unknown> = {};

        if (props.length === 0) {
          badArgs["unexpected_field"] = "should_fail";
        } else {
          const propName = props[0];
          const propSchema = schema.properties[propName];
          if (Array.isArray(schema.required)) {
            for (const req of schema.required) {
              if (req !== propName && schema.properties[req]) {
                const t = schema.properties[req].type;
                if (t === "string") badArgs[req] = "valid";
                else if (t === "number" || t === "integer") badArgs[req] = 1;
                else if (t === "boolean") badArgs[req] = true;
                else if (t === "array") badArgs[req] = [];
                else if (t === "object") badArgs[req] = {};
              }
            }
          }
          badArgs[propName] = generateBadValue(propSchema?.type);
          if (propSchema?.type === undefined) {
            badArgs["__unexpected_strict_field__"] = "should_fail";
          }
        }

        const response = await callToolRaw(client, tool.name, badArgs);
        const text = response.content[0]?.text ?? "";
        expect(
          text.length,
          `${tool.name}: empty error response payload`,
        ).toBeGreaterThan(0);
        expect(
          text,
          `${tool.name}: leaked raw -32602 error: ${text.slice(0, 200)}`,
        ).not.toContain("-32602");
        const parsed: unknown = JSON.parse(
          text.replace(
            /[\s\S]*<database_output>\n([\s\S]*)\n<\/database_output>[\s\S]*/,
            "$1",
          ),
        );
        if (!builtInTools.has(tool.name)) {
          expect(
            parsed !== null &&
              typeof parsed === "object" &&
              !Array.isArray(parsed) &&
              Reflect.get(parsed, "success") === false &&
              typeof Reflect.get(parsed, "error") === "string",
            `${tool.name}: expected { success: false, error: string } in ${text.slice(0, 200)}`,
          ).toBe(true);
        }
      }
    } finally {
      await client.close();
    }
  });
});
