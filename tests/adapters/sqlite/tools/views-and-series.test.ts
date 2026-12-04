/**
 * Advanced Edge-Case Tests for sqlite_generate_series and View Tools
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";
import { createSqliteApi } from "../../../../src/codemode/api.js";

describe("Generate Series and View Tools Edge Cases", () => {
  let adapter: TestAdapter;
  let tools: Map<string, (params: unknown) => Promise<unknown>>;

  beforeEach(async () => {
    adapter = createTestAdapter();
    await adapter.connect({
      type: "sqlite",
      connectionString: ":memory:",
    });

    await adapter.executeWriteQuery(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY,
        name TEXT,
        price REAL
      )
    `);

    await adapter.executeWriteQuery(`
      INSERT INTO items (id, name, price) VALUES 
      (1, 'Apple', 1.50),
      (2, 'Banana', 0.75),
      (3, 'Cherry', 2.00)
    `);

    tools = new Map();
    const toolDefs = adapter.getToolDefinitions();
    const context = { scopes: ["read", "write", "admin"] };

    for (const tool of toolDefs) {
      tools.set(tool.name, (params) => tool.handler(params, context as never));
    }
  });

  afterEach(async () => {
    await adapter.disconnect();
  });

  describe("sqlite_generate_series edge cases", () => {
    it("should preserve precision for large integers with fractional step", async () => {
      const result = (await tools.get("sqlite_generate_series")?.({
        start: 1000000000000,
        stop: 1000000000002,
        step: 0.5,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(5);
      expect(result.values).toEqual([
        1000000000000, 1000000000000.5, 1000000000001, 1000000000001.5,
        1000000000002,
      ]);
    });

    it("should return empty series without false precision error when range is already empty", async () => {
      const result = (await tools.get("sqlite_generate_series")?.({
        start: 10,
        stop: 1,
        step: 1e-16,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(0);
      expect(result.values).toEqual([]);
    });

    it("should return single value when start === stop even with tiny step", async () => {
      const result = (await tools.get("sqlite_generate_series")?.({
        start: 5,
        stop: 5,
        step: 1e-16,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };

      expect(result.success).toBe(true);
      expect(result.count).toBe(1);
      expect(result.values).toEqual([5]);
    });

    it("should reject non-integer limit and support parameter aliases", async () => {
      const badLimit = (await tools.get("sqlite_generate_series")?.({
        start: 1,
        stop: 10,
        limit: 2.5,
      })) as {
        success: boolean;
        code: string;
      };
      expect(badLimit.success).toBe(false);
      expect(badLimit.code).toBe("VALIDATION_ERROR");

      const aliased = (await tools.get("sqlite_generate_series")?.({
        from: 2,
        end: 6,
        increment: 2,
        maxResults: 2,
      })) as {
        success: boolean;
        count: number;
        values: number[];
      };
      expect(aliased.success).toBe(true);
      expect(aliased.count).toBe(2);
      expect(aliased.values).toEqual([2, 4]);
    });

    it("should reject hex/octal/binary string coercion, empty strings, and sub-ULP fractional steps", async () => {
      for (const badInput of [
        { start: "0x10", stop: 20 },
        { start: 1, stop: "0b1010" },
        { start: 1, stop: 10, step: "0o7" },
        { start: 1, stop: "" },
        { start: 9007199254740988, stop: 9007199254740991, step: 0.6 },
      ]) {
        const res = (await tools.get("sqlite_generate_series")?.(badInput)) as {
          success: boolean;
          code: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("sqlite_create_view edge cases", () => {
    it("should reject whitespace, empty-quoted, and trailing-dot view names", async () => {
      for (const badName of ["   ", '""', "''", "main.", ".   "]) {
        const res = (await tools.get("sqlite_create_view")?.({
          viewName: badName,
          selectQuery: "SELECT 1",
        })) as {
          success: boolean;
          code: string;
        };
        expect(res.success).toBe(false);
        expect(res.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should preserve leading dot in view names", async () => {
      const createRes = (await tools.get("sqlite_create_view")?.({
        viewName: ".temp_v_lead",
        selectQuery: "SELECT 1 AS a",
      })) as {
        success: boolean;
        sql: string;
      };
      expect(createRes.success).toBe(true);
      expect(createRes.sql).toContain('".temp_v_lead"');

      const listRes = (await tools.get("sqlite_list_views")?.({})) as {
        success: boolean;
        views: { name: string }[];
      };
      expect(listRes.views.some((v) => v.name === '".temp_v_lead"')).toBe(true);

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        viewName: ".temp_v_lead",
      })) as {
        success: boolean;
      };
      expect(dropRes.success).toBe(true);
    });

    it("should handle unquoted dotted view names on replace, ifNotExists, and dropView", async () => {
      const createRes = (await tools.get("sqlite_create_view")?.({
        viewName: '"temp_dot.view"',
        selectQuery: "SELECT 1 AS a",
      })) as {
        success: boolean;
      };
      expect(createRes.success).toBe(true);

      const idempRes = (await tools.get("sqlite_create_view")?.({
        viewName: "temp_dot.view",
        selectQuery: "SELECT 1 AS a",
        ifNotExists: true,
      })) as {
        success: boolean;
        message: string;
      };
      expect(idempRes.success).toBe(true);
      expect(idempRes.message).toContain("already exists");

      const replaceRes = (await tools.get("sqlite_create_view")?.({
        viewName: "temp_dot.view",
        selectQuery: "SELECT 2 AS b",
        replace: true,
      })) as {
        success: boolean;
      };
      expect(replaceRes.success).toBe(true);

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        viewName: "temp_dot.view",
      })) as {
        success: boolean;
      };
      expect(dropRes.success).toBe(true);
    });

    it("should fail with TABLE_ALREADY_EXISTS when colliding with an existing table under ifNotExists or replace", async () => {
      const ifNotExistsRes = (await tools.get("sqlite_create_view")?.({
        viewName: "items",
        selectQuery: "SELECT 1 AS x",
        ifNotExists: true,
      })) as {
        success: boolean;
        code: string;
        details?: { resourceName?: string };
      };
      expect(ifNotExistsRes.success).toBe(false);
      expect(ifNotExistsRes.code).toBe("TABLE_ALREADY_EXISTS");
      expect(ifNotExistsRes.details?.resourceName).toBe("items");

      const replaceRes = (await tools.get("sqlite_create_view")?.({
        viewName: "items",
        selectQuery: "SELECT 1 AS x",
        replace: true,
      })) as {
        success: boolean;
        code: string;
        details?: { resourceName?: string };
      };
      expect(replaceRes.success).toBe(false);
      expect(replaceRes.code).toBe("TABLE_ALREADY_EXISTS");
      expect(replaceRes.details?.resourceName).toBe("items");
    });

    it("should reject CTEs with write statements or bare SELECT as VALIDATION_ERROR", async () => {
      const cteDelete = (await tools.get("sqlite_create_view")?.({
        viewName: "v_bad_cte",
        selectQuery: "WITH cte AS (SELECT 1) DELETE FROM items",
      })) as {
        success: boolean;
        code: string;
      };
      expect(cteDelete.success).toBe(false);
      expect(cteDelete.code).toBe("VALIDATION_ERROR");

      const bareSelect = (await tools.get("sqlite_create_view")?.({
        viewName: "v_bare_select",
        selectQuery: "SELECT   ",
      })) as {
        success: boolean;
        code: string;
      };
      expect(bareSelect.success).toBe(false);
      expect(bareSelect.code).toBe("VALIDATION_ERROR");

      for (const badQuery of [
        "SELECT 1 /* unclosed comment",
        "SELECT 'unclosed string",
        "SELECT (1 + 2",
        "SELECT 'a\x00b'",
      ]) {
        const badRes = (await tools.get("sqlite_create_view")?.({
          viewName: "v_malformed_query",
          selectQuery: badQuery,
        })) as {
          success: boolean;
          code: string;
        };
        expect(badRes.success).toBe(false);
        expect(badRes.code).toBe("VALIDATION_ERROR");
      }
    });

    it("should return VALIDATION_ERROR when view definition contains bind parameters", async () => {
      const bindRes = (await tools.get("sqlite_create_view")?.({
        viewName: "v_bind",
        selectQuery: "SELECT * FROM items WHERE id = ?1",
      })) as {
        success: boolean;
        code: string;
        category: string;
      };
      expect(bindRes.success).toBe(false);
      expect(bindRes.code).toBe("VALIDATION_ERROR");
      expect(bindRes.category).toBe("validation");
    });

    it("should support schema parameter, database alias, dotted viewName with explicit schema, and schema error attribution", async () => {
      const createRes = (await tools.get("sqlite_create_view")?.({
        table: "dot.v_temp_schema",
        query: "SELECT 1 AS a",
        database: "temp",
      })) as {
        success: boolean;
      };
      expect(createRes.success).toBe(true);

      const replaceRes = (await tools.get("sqlite_create_view")?.({
        table: "dot.v_temp_schema",
        query: "SELECT 2 AS b",
        schema: "temp",
        orReplace: true,
      })) as {
        success: boolean;
      };
      expect(replaceRes.success).toBe(true);

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        table: "dot.v_temp_schema",
        schema: "temp",
      })) as {
        success: boolean;
      };
      expect(dropRes.success).toBe(true);

      const badSchemaRes = (await tools.get("sqlite_create_view")?.({
        viewName: "v_ok",
        schema: "   ",
        selectQuery: "SELECT 1",
      })) as {
        success: boolean;
        error: string;
      };
      expect(badSchemaRes.success).toBe(false);
      expect(badSchemaRes.error).toContain("Invalid schema name");
    });
  });

  describe("sqlite_list_views and sqlite_drop_view edge cases", () => {
    it("should match main. prefix in listViews pattern and support schema filter", async () => {
      await tools.get("sqlite_create_view")?.({
        viewName: "v_main_1",
        selectQuery: "SELECT 1 AS a",
      });
      await tools.get("sqlite_create_view")?.({
        viewName: "v_temp_1",
        selectQuery: "SELECT 2 AS b",
        temporary: true,
      });

      const mainExact = (await tools.get("sqlite_list_views")?.({
        pattern: "main.v_main_1",
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(mainExact.success).toBe(true);
      expect(mainExact.count).toBe(1);
      expect(mainExact.views[0]?.name).toBe("v_main_1");

      const mainWildcard = (await tools.get("sqlite_list_views")?.({
        pattern: "main.v_%",
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(mainWildcard.success).toBe(true);
      expect(mainWildcard.count).toBe(1);
      expect(mainWildcard.views[0]?.name).toBe("v_main_1");

      const tempOnly = (await tools.get("sqlite_list_views")?.({
        schema: "temp",
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(tempOnly.success).toBe(true);
      expect(tempOnly.count).toBe(1);
      expect(tempOnly.views[0]?.name).toBe("temp.v_temp_1");

      const badSchema = (await tools.get("sqlite_list_views")?.({
        schema: "nonexistent_db",
      })) as {
        success: boolean;
        code: string;
      };
      expect(badSchema.success).toBe(false);
      expect(badSchema.code).toBe("DATABASE_NOT_FOUND");
    });

    it("should reject hex/octal string limits and null-byte patterns in listViews", async () => {
      const hexLimit = (await tools.get("sqlite_list_views")?.({
        limit: "0x10",
      })) as {
        success: boolean;
        code: string;
      };
      expect(hexLimit.success).toBe(false);
      expect(hexLimit.code).toBe("VALIDATION_ERROR");

      const nullPattern = (await tools.get("sqlite_list_views")?.({
        pattern: "bad\x00pat",
      })) as {
        success: boolean;
        code: string;
      };
      expect(nullPattern.success).toBe(false);
      expect(nullPattern.code).toBe("VALIDATION_ERROR");
    });

    it("should drop literal dotted view when prefix matches existing schema and handle idempotent ifExists", async () => {
      await tools.get("sqlite_create_view")?.({
        viewName: '"temp.literal_in_main"',
        selectQuery: "SELECT 42 AS answer",
      });

      const dropLiteral = (await tools.get("sqlite_drop_view")?.({
        viewName: "temp.literal_in_main",
      })) as {
        success: boolean;
        message: string;
      };
      expect(dropLiteral.success).toBe(true);
      expect(dropLiteral.message).toContain("dropped");

      // ifExists only suppresses a missing view, never a missing database:
      // an unknown dotted prefix is DATABASE_NOT_FOUND (aligned with
      // drop_table / drop_index / drop_trigger).
      const dropUnknownDottedIfExists = (await tools.get("sqlite_drop_view")?.({
        viewName: "nonexistent_prefix.missing_view",
        ifExists: true,
      })) as {
        success: boolean;
        code: string;
      };
      expect(dropUnknownDottedIfExists.success).toBe(false);
      expect(dropUnknownDottedIfExists.code).toBe("DATABASE_NOT_FOUND");

      // A fully quoted dotted name is a literal identifier in main, so
      // ifExists still applies to it.
      const dropQuotedLiteralIfExists = (await tools.get("sqlite_drop_view")?.({
        viewName: '"nonexistent_prefix.missing_view"',
        ifExists: true,
      })) as {
        success: boolean;
        message: string;
      };
      expect(dropQuotedLiteralIfExists.success).toBe(true);
      expect(dropQuotedLiteralIfExists.message).toContain("did not exist");
    });

    it("should preserve filter alias and disambiguate positional arguments in Code Mode", async () => {
      const api = createSqliteApi(adapter.getToolDefinitions()).createSandboxBindings();
      const schemaApi = api["schema"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      await schemaApi["createView"]?.("cm_view_1", "SELECT 1 AS x");
      await schemaApi["createView"]?.("cm_view_2", "SELECT 2 AS y", "temp");
      await schemaApi["createView"]?.("cm_view_2", "SELECT 22 AS y", true, "temp");

      const filterRes = (await schemaApi["listViews"]?.({
        filter: "cm_view_1",
      })) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(filterRes.success).toBe(true);
      expect(filterRes.count).toBe(1);
      expect(filterRes.views[0]?.name).toBe("cm_view_1");

      const boolPosRes = (await schemaApi["listViews"]?.(false)) as {
        success: boolean;
        count: number;
      };
      expect(boolPosRes.success).toBe(true);
      expect(boolPosRes.count).toBe(2);

      const numPosRes = (await schemaApi["listViews"]?.(1, 1)) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(numPosRes.success).toBe(true);
      expect(numPosRes.count).toBe(2);
      expect(numPosRes.views.length).toBe(1);

      const dropSchemaPos = (await schemaApi["dropView"]?.(
        "cm_view_2",
        "temp",
      )) as {
        success: boolean;
      };
      expect(dropSchemaPos.success).toBe(true);

      await schemaApi["createView"]?.("cm_temp_v", "SELECT 3 AS z", "temp");
      const listSchemaSinglePos = (await schemaApi["listViews"]?.("temp")) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(listSchemaSinglePos.success).toBe(true);
      expect(listSchemaSinglePos.count).toBe(1);
      expect(listSchemaSinglePos.views[0]?.name).toBe("temp.cm_temp_v");

      const listSchemaFirstMultiPos = (await schemaApi["listViews"]?.(
        "temp",
        "%cm_temp%",
      )) as {
        success: boolean;
        count: number;
        views: { name: string }[];
      };
      expect(listSchemaFirstMultiPos.success).toBe(true);
      expect(listSchemaFirstMultiPos.count).toBe(1);

      const dropSchemaFirstPos = (await schemaApi["dropView"]?.(
        "temp",
        "cm_temp_v",
        true,
      )) as {
        success: boolean;
      };
      expect(dropSchemaFirstPos.success).toBe(true);
    });

    it("should handle cross-schema table shadowing in dropView without failing with TABLE_ALREADY_EXISTS", async () => {
      await adapter.executeWriteQuery(
        "CREATE TEMP TABLE temp_shadow_v (id INT)",
      );
      await tools.get("sqlite_create_view")?.({
        viewName: "temp_shadow_v",
        selectQuery: "SELECT 1 AS a",
        schema: "main",
      });

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        viewName: "temp_shadow_v",
      })) as {
        success: boolean;
        message: string;
      };
      expect(dropRes.success).toBe(true);
      expect(dropRes.message).toContain("dropped");

      await adapter.executeWriteQuery(
        'CREATE TEMP TABLE "dot.shadow_v" (id INT)',
      );
      await tools.get("sqlite_create_view")?.({
        viewName: '"dot.shadow_v"',
        selectQuery: "SELECT 1 AS a",
        schema: "main",
      });

      const dropDottedRes = (await tools.get("sqlite_drop_view")?.({
        viewName: "dot.shadow_v",
      })) as {
        success: boolean;
        message: string;
      };
      expect(dropDottedRes.success).toBe(true);
      expect(dropDottedRes.message).toContain("dropped");
    });

    it("should handle literal dotted views when explicit schema parameter is provided", async () => {
      await tools.get("sqlite_create_view")?.({
        viewName: '"main.dot_view"',
        selectQuery: "SELECT 1 AS a",
        schema: "main",
      });
      const replaceSameSchema = (await tools.get("sqlite_create_view")?.({
        viewName: "main.dot_view",
        selectQuery: "SELECT 2 AS a",
        schema: "main",
        replace: true,
      })) as {
        success: boolean;
      };
      expect(replaceSameSchema.success).toBe(true);

      const dropSameSchema = (await tools.get("sqlite_drop_view")?.({
        viewName: "main.dot_view",
        schema: "main",
      })) as {
        success: boolean;
      };
      expect(dropSameSchema.success).toBe(true);

      await tools.get("sqlite_create_view")?.({
        viewName: '"temp.literal_in_main"',
        selectQuery: "SELECT 1 AS a",
        schema: "main",
      });
      const replaceCrossSchemaLiteral = (await tools.get(
        "sqlite_create_view",
      )?.({
        viewName: "temp.literal_in_main",
        selectQuery: "SELECT 2 AS a",
        schema: "main",
        replace: true,
      })) as {
        success: boolean;
      };
      expect(replaceCrossSchemaLiteral.success).toBe(true);

      const dropCrossSchemaLiteral = (await tools.get("sqlite_drop_view")?.({
        viewName: "temp.literal_in_main",
        schema: "main",
      })) as {
        success: boolean;
      };
      expect(dropCrossSchemaLiteral.success).toBe(true);
    });

    it("should support outer-quoted patterns, glob wildcards (*), padded schemas, and ignoreMissing/includeSystemViews aliases", async () => {
      await tools.get("sqlite_create_view")?.({
        viewName: "v_quote_test",
        selectQuery: "SELECT 1 AS a",
        schema: " main ",
      });

      for (const pat of [
        '"v_quote_test"',
        "[v_quote_test]",
        "`v_quote_test`",
        '"%quote_test%"',
        "*quote_test*",
        '"main"."v_quote_test"',
      ]) {
        const res = (await tools.get("sqlite_list_views")?.({
          pattern: pat,
          schema: ' "main" ',
        })) as {
          success: boolean;
          count: number;
        };
        expect(res.success).toBe(true);
        expect(res.count).toBe(1);
      }

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        viewName: "v_quote_test",
        schema: " main ",
      })) as {
        success: boolean;
      };
      expect(dropRes.success).toBe(true);

      const ignoreMissingRes = (await tools.get("sqlite_drop_view")?.({
        viewName: "v_quote_test",
        ignoreMissing: true,
      })) as {
        success: boolean;
      };
      expect(ignoreMissingRes.success).toBe(true);
    });

    it("should handle null optional fields, BigInt inputs, -0 normalization, temp-shadow trigger preservation on replace, and schema-first createView in Code Mode", async () => {
      const api = createSqliteApi(
        adapter.getToolDefinitions(),
      ).createSandboxBindings();
      const schemaApi = api["schema"] as Record<
        string,
        (...args: unknown[]) => Promise<unknown>
      >;

      const seriesNullOpt = (await schemaApi["generateSeries"]?.(
        1,
        5,
        null,
        3,
      )) as {
        success: boolean;
        count: number;
        values: number[];
      };
      expect(seriesNullOpt.success).toBe(true);
      expect(seriesNullOpt.values).toEqual([1, 2, 3]);

      const seriesBigInt = (await schemaApi["generateSeries"]?.({
        start: 2n,
        stop: 6n,
        by: 2n,
        maxRows: 2n,
      })) as {
        success: boolean;
        values: number[];
      };
      expect(seriesBigInt.success).toBe(true);
      expect(seriesBigInt.values).toEqual([2, 4]);

      const seriesNegZero = (await schemaApi["generateSeries"]?.({
        start: -0,
        stop: -0,
        step: 1,
      })) as {
        success: boolean;
        values: number[];
      };
      expect(seriesNegZero.success).toBe(true);
      expect(Object.is(seriesNegZero.values[0], -0)).toBe(false);

      const dotTempView = (await tools.get("sqlite_create_view")?.({
        viewName: "dot.temp_v_only",
        selectQuery: "SELECT 1 AS a",
        temporary: true,
        schema: null,
        ifNotExists: null,
      })) as {
        success: boolean;
        sql: string;
      };
      expect(dotTempView.success).toBe(true);
      expect(dotTempView.sql).toContain('CREATE TEMP VIEW "dot.temp_v_only"');

      const badMainTempView = (await tools.get("sqlite_create_view")?.({
        viewName: "main.temp_v_bad",
        selectQuery: "SELECT 1 AS a",
        temporary: true,
      })) as {
        success: boolean;
        code: string;
      };
      expect(badMainTempView.success).toBe(false);
      expect(badMainTempView.code).toBe("VALIDATION_ERROR");

      const schemaFirstCm = (await schemaApi["createView"]?.(
        "temp",
        "cm_sf_view",
        "SELECT 99 AS val",
        true,
      )) as {
        success: boolean;
        sql: string;
      };
      expect(schemaFirstCm.success).toBe(true);
      expect(schemaFirstCm.sql).toContain('"temp"."cm_sf_view"');

      const schemaOptsCm = (await schemaApi["createView"]?.("temp", {
        viewName: "cm_sf_opts_view",
        selectQuery: "SELECT 100 AS val",
        replace: true,
      })) as {
        success: boolean;
        sql: string;
      };
      expect(schemaOptsCm.success).toBe(true);
      expect(schemaOptsCm.sql).toContain('"temp"."cm_sf_opts_view"');

      const schemaViewOptsCm = (await schemaApi["createView"]?.(
        "temp",
        "cm_sf_opts_view",
        {
          selectQuery: "SELECT 101 AS val",
          replace: true,
        },
      )) as {
        success: boolean;
        sql: string;
      };
      expect(schemaViewOptsCm.success).toBe(true);
      expect(schemaViewOptsCm.sql).toContain('"temp"."cm_sf_opts_view"');

      // Main view with INSTEAD OF trigger replaced while shadowed by temp view
      await tools.get("sqlite_create_view")?.({
        viewName: "shadow_trig_v",
        selectQuery: "SELECT 10 AS v",
      });
      await tools.get("sqlite_create_trigger")?.({
        name: "shadow_trig_v_ins",
        table: "shadow_trig_v",
        timing: "INSTEAD OF",
        event: "INSERT",
        body: "SELECT 1;",
      });
      await tools.get("sqlite_create_view")?.({
        viewName: "shadow_trig_v",
        selectQuery: "SELECT 20 AS v",
        temporary: true,
      });

      const replaceMainShadowed = (await tools.get("sqlite_create_view")?.({
        viewName: "shadow_trig_v",
        selectQuery: "SELECT 30 AS v",
        replace: true,
      })) as {
        success: boolean;
      };
      expect(replaceMainShadowed.success).toBe(true);

      const mainTrigs = (await tools.get("sqlite_list_triggers")?.({
        table: "shadow_trig_v",
        schema: "main",
      })) as {
        success: boolean;
        count: number;
      };
      const tempTrigs = (await tools.get("sqlite_list_triggers")?.({
        table: "shadow_trig_v",
        schema: "temp",
      })) as {
        success: boolean;
        count: number;
      };
      expect(mainTrigs.count).toBe(1);
      expect(tempTrigs.count).toBe(0);
    });
  });
});

