import { describe, it, expect, vi } from "vitest";
import {
  validateConvenienceTableExists,
  preprocessTableParams
} from "../../../../../src/adapters/sqlite/tools/core/convenience-schemas.js";
import { createCountTool, createExistsTool } from "../../../../../src/adapters/sqlite/tools/core/convenience.js";
import { CountSchema } from "../../../../../src/adapters/sqlite/schemas/core.js";
import { createSqliteApi } from "../../../../../src/codemode/api.js";
import type { SqliteAdapter } from "../../../../../src/adapters/sqlite/sqlite-adapter.js";
import type { RequestContext, ToolDefinition } from "../../../../../src/types/index.js";

describe("convenience-schemas", () => {
  describe("validateConvenienceTableExists", () => {
    it("should return null if the table exists", async () => {
      const mockAdapter = {
        executeReadQuery: vi.fn().mockResolvedValue({
          rows: [{ 1: 1 }]
        })
      } as unknown as SqliteAdapter;

      const result = await validateConvenienceTableExists(mockAdapter, "existing_table");
      expect(result).toBeNull();
      expect(mockAdapter.executeReadQuery).toHaveBeenCalledWith(
        expect.stringContaining("WHERE type IN ('table', 'view', 'virtual', 'shadow')"),
        ["existing_table"]
      );
    });

    it("should return an ErrorResponse if the table does not exist", async () => {
      const mockAdapter = {
        executeReadQuery: vi.fn().mockResolvedValue({
          rows: []
        })
      } as unknown as SqliteAdapter;

      const result = await validateConvenienceTableExists(mockAdapter, "missing_table");
      expect(result).not.toBeNull();
      expect(result?.success).toBe(false);
      expect(result?.code).toBe("TABLE_NOT_FOUND");
    });
  });

  describe("preprocessTableParams", () => {
    it("should map tableName or name to table", () => {
      expect(preprocessTableParams({ table: "t1" })).toEqual({ table: "t1" });
      expect(preprocessTableParams({ name: "t2" })).toEqual({ name: "t2", table: "t2" });
      expect(preprocessTableParams({ table: "t3", name: "t2" })).toEqual({ table: "t3", name: "t2" });
    });
    
    it("should return input if not an object", () => {
      expect(preprocessTableParams(null)).toBeNull();
      expect(preprocessTableParams("string")).toBe("string");
    });
  });

  describe("CountSchema and convenience count/exists edge cases", () => {
    it("should coerce numeric 1 and 1n to '1' in CountSchema.column and derive table from dotted column", () => {
      expect(CountSchema.parse({ table: "test_orders", column: 1 }).column).toBe("1");
      expect(CountSchema.parse({ table: "test_orders", column: 1n }).column).toBe("1");
      expect(CountSchema.parse({ table: "test_orders", column: null }).column).toBeUndefined();
      expect(CountSchema.parse({ column: "test_orders.status", distinct: "yes" })).toMatchObject({
        table: "test_orders",
        column: "status",
        distinct: true,
      });
      expect(CountSchema.parse({ targetColumn: "main.test_orders.status", distinct: "no" })).toMatchObject({
        table: "main.test_orders",
        column: "status",
        distinct: false,
      });
    });

    it("should resolve swapped (table, schema) in createCountTool and createExistsTool", async () => {
      const mockAdapter = {
        executeReadQuery: vi.fn().mockImplementation(async (sql: string) => {
          if (sql.includes("PRAGMA database_list")) {
            return { rows: [{ name: "main" }, { name: "temp" }] };
          }
          if (sql.includes("sqlite_master")) {
            return { rows: [{ name: "test_orders", type: "table" }] };
          }
          if (sql.includes("SELECT COUNT(")) {
            return { rows: [{ count: 5 }], executionTimeMs: 1 };
          }
          if (sql.includes("SELECT 1 FROM")) {
            return { rows: [{ 1: 1 }], executionTimeMs: 1 };
          }
          return { rows: [] };
        }),
      } as unknown as SqliteAdapter;

      const countTool = createCountTool(mockAdapter);
      const countRes = await countTool.handler(
        { table: "main", schema: "test_orders", column: 1 },
        {} as RequestContext,
      );
      expect(countRes).toMatchObject({ success: true, count: 5 });

      const existsTool = createExistsTool(mockAdapter);
      const existsRes = await existsTool.handler(
        { table: "main", schema: "test_orders" },
        {} as RequestContext,
      );
      expect(existsRes).toMatchObject({ success: true, exists: true });
    });

    it("should normalize positional swapped schema and trailing options for core.count and core.exists in SqliteApi", async () => {
      const countHandler = vi.fn().mockResolvedValue({ success: true, count: 10 });
      const existsHandler = vi.fn().mockResolvedValue({ success: true, exists: true });
      const tools: ToolDefinition[] = [
        {
          name: "sqlite_count",
          description: "count",
          group: "core",
          annotations: { readOnlyHint: true },
          handler: countHandler,
        },
        {
          name: "sqlite_exists",
          description: "exists",
          group: "core",
          annotations: { readOnlyHint: true },
          handler: existsHandler,
        },
      ];
      const api = createSqliteApi(tools);
      const countFn = api.core["count"];
      const existsFn = api.core["exists"];

      await countFn?.("test_orders", "main");
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ table: "main.test_orders" }),
        expect.anything(),
      );

      await countFn?.("test_orders", 1);
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ table: "test_orders", column: 1 }),
        expect.anything(),
      );

      await existsFn?.("test_orders", "main");
      expect(existsHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ table: "test_orders", schema: "main" }),
        expect.anything(),
      );

      await existsFn?.("test_orders", { where: "id > 0", schema: "main" });
      expect(existsHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ table: "test_orders", whereClause: "id > 0", schema: "main" }),
        expect.anything(),
      );

      await existsFn?.("test_orders", { schema: "main" });
      expect(existsHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({ table: "test_orders", schema: "main" }),
        expect.anything(),
      );

      await countFn?.("test_orders", "status", { distinct: true, where: "id <= 2" });
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: "status",
          distinct: true,
          whereClause: "id <= 2",
        }),
        expect.anything(),
      );

      await countFn?.("test_orders", "status", { schema: "main", distinct: true });
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: "status",
          schema: "main",
          distinct: true,
        }),
        expect.anything(),
      );

      await existsFn?.("test_orders", "id IN(1,2)", { schema: "main" });
      expect(existsHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          whereClause: "id IN(1,2)",
          schema: "main",
        }),
        expect.anything(),
      );
    });
  });
});
