import { describe, it, expect, vi } from "vitest";
import {
  validateConvenienceTableExists,
  preprocessTableParams
} from "../../../../../src/adapters/sqlite/tools/core/convenience-schemas.js";
import { createCountTool, createExistsTool, createTruncateTool } from "../../../../../src/adapters/sqlite/tools/core/convenience.js";
import { createListTablesTool } from "../../../../../src/adapters/sqlite/tools/schema/tables-list.js";
import { createGetIndexesTool } from "../../../../../src/adapters/sqlite/tools/schema/indexes-get.js";
import { createDropTableTool } from "../../../../../src/adapters/sqlite/tools/schema/tables-drop.js";
import {
  CountCodeModeValidationSchema,
  CountSchema,
  CountValidationSchema,
} from "../../../../../src/adapters/sqlite/schemas/core.js";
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
    it("should keep CountSchema and Direct CountValidationSchema literal while gating numeric 1/1n, string booleans, and omitted-table dotted column behind CountCodeModeValidationSchema", () => {
      expect(CountSchema.safeParse({ table: "test_orders", column: 1 }).success).toBe(false);
      expect(CountSchema.safeParse({ table: "test_orders", distinct: "yes" }).success).toBe(false);
      expect(CountValidationSchema.safeParse({ table: "test_orders", column: 1 }).success).toBe(false);
      expect(CountValidationSchema.safeParse({ table: "test_orders", column: 1n }).success).toBe(false);
      expect(CountValidationSchema.safeParse({ column: "test_orders.status", distinct: "yes" }).success).toBe(false);
      expect(CountValidationSchema.parse({ table: "test_orders", column: "1", distinct: null })).toEqual({
        table: "test_orders",
        column: "1",
      });
      expect(CountValidationSchema.parse({ table: "test_orders", column: null }).column).toBeUndefined();

      expect(CountCodeModeValidationSchema.parse({ table: "test_orders", column: 1 }).column).toBe("1");
      expect(CountCodeModeValidationSchema.parse({ table: "test_orders", column: 1n }).column).toBe("1");
      expect(CountCodeModeValidationSchema.parse({ table: "test_orders", column: null }).column).toBeUndefined();
      expect(CountCodeModeValidationSchema.parse({ column: "test_orders.status", distinct: "yes" })).toMatchObject({
        table: "test_orders",
        column: "status",
        distinct: true,
      });
      expect(CountCodeModeValidationSchema.parse({ targetColumn: "main.test_orders.status", distinct: "no" })).toMatchObject({
        table: "main.test_orders",
        column: "status",
        distinct: false,
      });
    });

    it("should gate swapped (table, schema) behind isCodeMode in createCountTool and createExistsTool", async () => {
      const mockAdapter = {
        executeReadQuery: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (sql.includes("PRAGMA database_list")) {
            return { rows: [{ name: "main" }, { name: "temp" }] };
          }
          if (sql.includes("pragma_table_list")) {
            if (!params || params.length === 0) {
              return {
                rows: [
                  { schema: "aux_db", name: "orders" },
                  { schema: "aux_db", name: "dot.aux" },
                ],
              };
            }
            const nameParam = String(params?.[0] ?? "").toLowerCase();
            const schemaParam = params?.[1] ? String(params[1]).toLowerCase() : undefined;
            if (nameParam === "test_orders" && (schemaParam === undefined || schemaParam === "main")) {
              return { rows: [{ schema: "main", name: "test_orders" }] };
            }
            return { rows: [] };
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
      const directCountErr = await countTool.handler(
        { table: "main", schema: "test_orders", column: "1" },
        {} as RequestContext,
      );
      expect(directCountErr).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      const countRes = await countTool.handler(
        { table: "main", schema: "test_orders", column: 1 },
        { isCodeMode: true } as RequestContext,
      );
      expect(countRes).toMatchObject({ success: true, count: 5 });

      const existsTool = createExistsTool(mockAdapter);
      const directExistsErr = await existsTool.handler(
        { table: "main", schema: "test_orders" },
        {} as RequestContext,
      );
      expect(directExistsErr).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      const existsRes = await existsTool.handler(
        { table: "main", schema: "test_orders" },
        { isCodeMode: true } as RequestContext,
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

      await countFn?.(new Map<string, unknown>([["table", "test_orders"], ["column", "status"], ["distinct", true]]));
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: "status",
          distinct: true,
        }),
        expect.anything(),
      );

      await existsFn?.(new Map<string, unknown>([["table", "test_orders"], ["conditions", { id: 1 }]]));
      expect(existsHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        }),
        expect.anything(),
      );

      await countFn?.("test_orders", new Set(["status"]));
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: new Set(["status"]),
        }),
        expect.anything(),
      );

      await countFn?.("test_orders", ["status"]);
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: ["status"],
        }),
        expect.anything(),
      );

      await countFn?.("test_orders", "status", new Set([{ column: "id", operator: "=", value: 1 }]));
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          table: "test_orders",
          column: "status",
          conditions: [{ column: "id", operator: "=", value: 1 }],
        }),
        expect.anything(),
      );

      await countFn?.("aux_db", "test_orders", true, "status");
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "aux_db",
          table: "test_orders",
          distinct: true,
          column: "status",
        }),
        expect.anything(),
      );

      await countFn?.("test_orders", "aux_db", true, "status");
      expect(countHandler).toHaveBeenLastCalledWith(
        expect.objectContaining({
          schema: "test_orders",
          table: "aux_db",
          distinct: true,
          column: "status",
        }),
        expect.anything(),
      );
    });

    it("should recover (attachedSchema, 'table.column') and preserve literal table-prefixed column on dotted tables in createCountTool", async () => {
      const mockAdapter = {
        executeReadQuery: vi.fn().mockImplementation(async (sql: string, params?: unknown[]) => {
          if (sql.includes("PRAGMA database_list")) {
            return { rows: [{ name: "main" }, { name: "aux_db" }] };
          }
          if (sql.includes("pragma_table_list")) {
            if (!params || params.length === 0) {
              return {
                rows: [
                  { schema: "aux_db", name: "orders" },
                  { schema: "aux_db", name: "dot.aux" },
                ],
              };
            }
            const nameParam = String(params?.[0] ?? "").toLowerCase();
            const schemaParam = params?.[1] ? String(params[1]).toLowerCase() : undefined;
            if (nameParam === "orders" && (schemaParam === undefined || schemaParam === "aux_db")) {
              return { rows: [{ schema: "aux_db", name: "orders" }] };
            }
            if (nameParam === "dot.aux" && (schemaParam === undefined || schemaParam === "aux_db")) {
              return { rows: [{ schema: "aux_db", name: "dot.aux" }] };
            }
            return { rows: [] };
          }
          if (sql.includes("pragma_table_xinfo")) {
            const tbl = String(params?.[0] ?? "").toLowerCase();
            const col = String(params?.[params.length - 1] ?? "").toLowerCase();
            if (tbl === "orders" && col === "status") {
              return { rows: [{ name: "status" }] };
            }
            if (tbl === "dot.aux" && (col === "dot.aux.col" || col === "col")) {
              return { rows: [{ name: col }] };
            }
            return { rows: [] };
          }
          if (sql.includes('SELECT COUNT(DISTINCT "status")')) {
            return { rows: [{ count: 3 }], executionTimeMs: 1 };
          }
          if (sql.includes('SELECT COUNT(DISTINCT "dot.aux.col")')) {
            return { rows: [{ count: 1 }], executionTimeMs: 1 };
          }
          return { rows: [] };
        }),
      } as unknown as SqliteAdapter;

      const countTool = createCountTool(mockAdapter);
      const directRes1 = await countTool.handler(
        { table: "aux_db", column: "orders.status", distinct: true },
        {} as RequestContext,
      );
      expect(directRes1).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      const res1 = await countTool.handler(
        { table: "aux_db", column: "orders.status", distinct: true },
        { isCodeMode: true } as RequestContext,
      );
      expect(res1).toMatchObject({ success: true, count: 3 });

      const res2 = await countTool.handler(
        { table: 'aux_db."dot.aux"', column: "dot.aux.col", distinct: true },
        {} as RequestContext,
      );
      expect(res2).toMatchObject({ success: true, count: 1 });

      const bogusColRes = await countTool.handler(
        { table: "orders.status", column: "bogus_col" },
        { isCodeMode: true } as RequestContext,
      );
      expect(bogusColRes).toMatchObject({ success: false, code: "TABLE_NOT_FOUND" });

      const recoveredDistinctRes = await countTool.handler(
        { table: "orders.status", column: "true" },
        { isCodeMode: true } as RequestContext,
      );
      expect(recoveredDistinctRes).toMatchObject({ success: true, count: 3 });
    });

    it("returns structured formatHandlerError instead of throwing on disconnected DB queries", async () => {
      const disconnectedAdapter = {
        executeReadQuery: vi.fn().mockRejectedValue(new Error("Not connected to database")),
        listTables: vi.fn().mockRejectedValue(new Error("Not connected to database")),
      } as unknown as SqliteAdapter;

      const ctx = {} as RequestContext;
      const results = await Promise.all([
        createCountTool(disconnectedAdapter).handler({ table: "users" }, ctx),
        createExistsTool(disconnectedAdapter).handler({ table: "users" }, ctx),
        createTruncateTool(disconnectedAdapter).handler({ table: "users" }, ctx),
        createListTablesTool(disconnectedAdapter).handler({}, ctx),
        createGetIndexesTool(disconnectedAdapter).handler({}, ctx),
        createDropTableTool(disconnectedAdapter).handler({ table: "users" }, ctx),
      ]);

      for (const res of results) {
        expect(res).toMatchObject({ success: false });
      }
    });
  });
});
