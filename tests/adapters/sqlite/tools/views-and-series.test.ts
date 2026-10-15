/**
 * Advanced Edge-Case Tests for sqlite_generate_series and View Tools
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  createTestAdapter,
  type TestAdapter,
} from "../../../utils/test-adapter.js";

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
        step: 2,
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

    it("should support schema parameter and orReplace alias", async () => {
      const createRes = (await tools.get("sqlite_create_view")?.({
        table: "v_temp_schema",
        query: "SELECT 1 AS a",
        schema: "temp",
      })) as {
        success: boolean;
      };
      expect(createRes.success).toBe(true);

      const replaceRes = (await tools.get("sqlite_create_view")?.({
        table: "v_temp_schema",
        query: "SELECT 2 AS b",
        schema: "temp",
        orReplace: true,
      })) as {
        success: boolean;
      };
      expect(replaceRes.success).toBe(true);

      const dropRes = (await tools.get("sqlite_drop_view")?.({
        table: "v_temp_schema",
        schema: "temp",
      })) as {
        success: boolean;
      };
      expect(dropRes.success).toBe(true);
    });
  });
});
